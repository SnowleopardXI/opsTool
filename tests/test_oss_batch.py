import asyncio
from contextlib import ExitStack, contextmanager, nullcontext
from dataclasses import replace
from datetime import datetime, timedelta, timezone
import io
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import AsyncMock, patch
import zipfile

from botocore.exceptions import ClientError, EndpointConnectionError
import httpx
from pydantic import ValidationError

from server import audit, config_store, main, oss_jobs, oss_pool
from server.models import OssBatchRequest, OssInstanceConfig
from tests.factories import make_site, make_user


def denied():
    return ClientError({"Error": {"Code": "AccessDenied", "Message": "private SDK details"}}, "GetObject")


class Storage:
    def __init__(self):
        self.content = {
            "root/reports/a.json": b"a", "root/reports/z.JSON": b"zz",
            "root/reports/sub/new.json": b"new", "root/reports/new.txt": b"text",
            "root/reports/": b"", "root/plain.txt": b"plain", "other.txt": b"other",
        }
        now = datetime(2026, 1, 1, tzinfo=timezone.utc)
        self.modified = {key: now for key in self.content}
        self.modified["root/reports/new.txt"] = now + timedelta(days=1)
        self.modified["root/reports/a.json"] = now - timedelta(days=1)
        self.calls = []
        self.fail_get = set()
        self.fail_delete = set()
        self.after_delete = lambda: None
        self.body_factory = io.BytesIO
        self.bodies = []

    def list_objects_v2(self, Bucket, Prefix, MaxKeys, **options):
        self.calls.append(("list", Prefix, {"MaxKeys": MaxKeys, **options}))
        keys = sorted(key for key in self.content if key.startswith(Prefix))
        start = int(options.get("ContinuationToken", "0"))
        end = start + min(MaxKeys, 2)
        return {
            "Contents": [{"Key": key, "Size": len(self.content[key]), "LastModified": self.modified[key]} for key in keys[start:end]],
            **({"NextContinuationToken": str(end)} if end < len(keys) else {}),
        }

    def head_object(self, Bucket, Key):
        self.calls.append(("head", Key))
        if Key not in self.content:
            raise ClientError({"Error": {"Code": "NoSuchKey"}}, "HeadObject")
        return {"ContentLength": len(self.content[Key])}

    def get_object(self, Bucket, Key):
        self.calls.append(("get", Key))
        if Key in self.fail_get:
            raise denied()
        body = self.body_factory(self.content[Key])
        self.bodies.append(body)
        return {"Body": body, "ContentLength": len(self.content[Key])}

    def delete_object(self, Bucket, Key):
        self.calls.append(("delete", Key))
        if Key in self.fail_delete:
            raise denied()
        self.content.pop(Key, None)
        self.after_delete()
        return {}

    def close(self):
        pass


class OssBatchOperationTests(unittest.TestCase):
    def setUp(self):
        self.storage = Storage()

    def job(self, keys, **options):
        payload = OssBatchRequest(bucket="fixture-bucket", action=options.pop("action", "query"), keys=keys, **options)
        job = oss_jobs.Job("owner", "lab", "one", payload)
        self.addCleanup(job.workspace.cleanup)
        return job

    def run_job(self, job):
        oss_jobs.run_operation(job, lambda: nullcontext(self.storage))

    def test_download_paths_latest_json_and_item_errors(self):
        job = self.job(["reports/", "/root/reports/", "fixture-bucket/root/reports/", "s3://fixture-bucket/root/reports/", "missing", "s3://other/root/plain.txt"], prefix="root/", action="download")
        self.run_job(job)
        self.assertEqual((job.success, job.failed, job.objects, job.bytes), (4, 2, 4, 8))
        self.assertEqual([item["key"] for item in job.results[:4]], ["root/reports/z.JSON"] * 4)
        self.assertIn("NoSuchKey", job.results[4]["message"])
        self.assertTrue(any(call[0] == "list" and call[2].get("ContinuationToken") for call in self.storage.calls))
        self.assertEqual(oss_jobs.normalize_key("s3://fixture-bucket/fixture-bucket/a", "fixture-bucket", ""), "fixture-bucket/a")

    def test_full_folder_download_excludes_markers_and_sums_recursive_files(self):
        job = self.job(["reports/", "/other.txt"], prefix="root/", latest_json=False, action="download")
        self.run_job(job)
        self.assertEqual((job.success, job.objects, job.bytes), (2, 5, 15))

    def test_bare_folder_name_resolves_only_under_current_directory(self):
        for key in ("reports/outside.json", "root/elsewhere/reports/outside.json"):
            self.storage.content[key] = b"outside"
            self.storage.modified[key] = datetime(2026, 2, 1, tzinfo=timezone.utc)
        job = self.job(["reports", "plain.txt", "missing"], prefix="root/")
        self.run_job(job)
        self.assertEqual((job.success, job.failed, job.objects, job.bytes), (2, 1, 2, 0))
        self.assertEqual(job.results[0]["key"], "root/reports/")
        self.assertTrue(job.results[0]["exists"])
        self.assertEqual(job.results[0]["kind"], "folder")
        self.assertEqual(job.results[1]["key"], "root/plain.txt")
        self.assertEqual(job.results[2]["status"], "failed")
        full = self.job(["reports"], prefix="root/", latest_json=False)
        self.run_job(full)
        self.assertEqual((full.success, full.objects, full.bytes), (1, 1, 0))
        self.assertFalse(any(call[0] == "list" and call[1].startswith("root/elsewhere/") for call in self.storage.calls))

    def test_query_checks_empty_and_non_json_folders_without_enumerating_contents(self):
        for key in ("root/empty/", "root/no-json/deep/file.txt"):
            self.storage.content[key] = b""
            self.storage.modified[key] = datetime.now(timezone.utc)
        job = self.job(["reports", "no-json", "empty", "empty/", "plain.txt", "missing/"], prefix="root/", latest_json=True)
        self.run_job(job)
        self.assertEqual((job.success, job.failed, job.objects, job.bytes), (5, 1, 5, 0))
        self.assertEqual([item["kind"] for item in job.results], ["folder"] * 4 + ["file", "folder"])
        self.assertEqual([item["exists"] for item in job.results], [True] * 5 + [False])
        self.assertEqual(job.results[1]["key"], "root/no-json/")
        self.assertEqual([call for call in self.storage.calls if call[0] == "head"], [("head", "root/plain.txt")])
        self.assertTrue(all(call[2] == {"MaxKeys": 1} for call in self.storage.calls if call[0] == "list"))
        self.assertFalse(any(call[0] == "get" for call in self.storage.calls))

    def test_query_distinguishes_missing_targets_from_denied_and_network_errors(self):
        original = self.storage.head_object

        def head(Bucket, Key):
            if Key == "denied":
                raise denied()
            if Key == "offline":
                raise EndpointConnectionError(endpoint_url="https://fixture.invalid")
            return original(Bucket, Key)

        job = self.job(["missing", "missing/", "denied", "offline"])
        with patch.object(self.storage, "head_object", side_effect=head):
            self.run_job(job)
        self.assertEqual(job.failed, 4)
        self.assertEqual([item["exists"] for item in job.results], [False, False, None, None])
        self.assertIn("AccessDenied", job.results[2]["message"])
        self.assertIn("EndpointConnectionError", job.results[3]["message"])
        self.assertNotIn("private SDK details", str(job.results))

    def test_query_runs_bounded_parallel_requests_and_preserves_input_order(self):
        barrier = threading.Barrier(oss_jobs.QUERY_WORKERS)
        lock = threading.Lock()
        active = 0
        peak = 0
        calls = 0
        validations = 0
        leases = 0

        def head(Bucket, Key):
            nonlocal active, peak, calls
            with lock:
                active += 1
                calls += 1
                number = calls
                peak = max(peak, active)
            try:
                if number <= oss_jobs.QUERY_WORKERS:
                    barrier.wait(timeout=5)
                return {"ContentLength": 1}
            finally:
                with lock:
                    active -= 1

        def validate():
            nonlocal validations
            with lock:
                validations += 1

        @contextmanager
        def lease():
            nonlocal leases
            leases += 1
            yield self.storage

        keys = [f"file-{index}.txt" for index in range(19)]
        job = self.job(keys, selection=True)
        with patch.object(self.storage, "head_object", side_effect=head):
            oss_jobs.run_operation(job, lease, validate)
        self.assertEqual(peak, oss_jobs.QUERY_WORKERS)
        self.assertEqual((calls, validations, leases), (19, 3, 3))
        self.assertEqual([item["input"] for item in job.results], keys)
        self.assertEqual((job.current, job.success, job.failed), (19, 19, 0))

    def test_cancelled_parallel_query_waits_for_inflight_calls_before_releasing_client(self):
        entered = threading.Event()
        release = threading.Event()
        lease_closed = threading.Event()
        lock = threading.Lock()
        active = 0
        heads = []
        job = self.job([f"folder-{index}" for index in range(16)])

        def list_objects_v2(**kwargs):
            nonlocal active
            with lock:
                active += 1
                if active == oss_jobs.QUERY_WORKERS:
                    entered.set()
            if not release.wait(5):
                raise TimeoutError("fixture release timeout")
            return {"Contents": []}

        @contextmanager
        def lease():
            try:
                yield self.storage
            finally:
                lease_closed.set()

        errors = []

        def run():
            try:
                oss_jobs.run_operation(job, lease)
            except oss_jobs.Cancelled as exc:
                errors.append(exc)

        with patch.object(self.storage, "list_objects_v2", side_effect=list_objects_v2), \
                patch.object(self.storage, "head_object", side_effect=lambda **kwargs: heads.append(kwargs)):
            thread = threading.Thread(target=run)
            thread.start()
            try:
                self.assertTrue(entered.wait(5))
                job.cancel.set()
                self.assertFalse(lease_closed.is_set())
            finally:
                release.set()
                thread.join(timeout=5)
            self.assertFalse(thread.is_alive())
        self.assertEqual(len(errors), 1)
        self.assertTrue(lease_closed.is_set())
        self.assertEqual(heads, [])
        self.assertEqual(job.results[-1]["status"], "cancelled")

    def test_batch_download_nested_zips_duplicates_and_failed_get(self):
        self.storage.fail_get.add("root/plain.txt")
        job = self.job(["reports/", "reports/", "plain.txt", "/../unsafe"], prefix="root/", latest_json=False, action="download")
        self.storage.content["../unsafe"] = b"unsafe"
        self.run_job(job)
        self.assertEqual((job.success, job.failed), (2, 2))
        with zipfile.ZipFile(job.artifact) as archive:
            self.assertEqual(archive.namelist(), ["root/reports.zip", "root/reports_1.zip"])
            with zipfile.ZipFile(io.BytesIO(archive.read("root/reports.zip"))) as inner:
                self.assertEqual(inner.read("root/reports/sub/new.json"), b"new")
                self.assertEqual(len(inner.namelist()), 4)
        self.assertTrue(all(body.closed for body in self.storage.bodies))
        self.assertNotIn("private SDK details", str(job.results))

    def test_selected_download_preserves_exact_unicode_keys_and_is_atomic_per_folder(self):
        key = "目录/a +%?.txt"
        self.storage.content[key] = b"unicode"
        self.storage.modified[key] = datetime.now(timezone.utc)
        self.storage.fail_get.add("root/reports/z.JSON")
        job = self.job([key, "root/reports/"], action="download", selection=True)
        self.run_job(job)
        with zipfile.ZipFile(job.artifact) as archive:
            self.assertEqual(archive.namelist(), [key])
            self.assertEqual(archive.read(key), b"unicode")
        self.assertEqual((job.success, job.failed, job.objects), (1, 1, 1))

    def test_selected_recursive_delete_retains_partial_failures_and_siblings(self):
        self.storage.fail_delete.add("root/reports/z.JSON")
        key = "目录/a +%?.txt"
        self.storage.content[key] = b"unicode"
        self.storage.modified[key] = datetime.now(timezone.utc)
        job = self.job(["root/reports/", key], action="delete", selection=True)
        self.run_job(job)
        self.assertEqual((job.success, job.failed, job.objects), (1, 1, 5))
        self.assertEqual(set(self.storage.content), {"root/reports/z.JSON", "root/plain.txt", "other.txt"})
        self.assertIn(("delete", key), self.storage.calls)
        self.assertEqual(job.results[0]["objects"], 4)
        self.assertIn("AccessDenied", job.results[0]["message"])

    def test_cancellation_retains_completed_deletions_and_reports_current_item(self):
        job = self.job(["root/reports/"], action="delete", selection=True)
        self.storage.after_delete = job.cancel.set
        with self.assertRaises(oss_jobs.Cancelled):
            self.run_job(job)
        self.assertEqual(job.objects, 1)
        self.assertEqual(job.results[-1]["status"], "cancelled")
        self.assertEqual(job.results[-1]["objects"], 1)
        self.assertEqual(len(self.storage.content), 6)

    def test_inputs_reject_empty_oversized_and_unconfirmed_deletion(self):
        for options in ({"keys": []}, {"keys": [" "]}, {"keys": ["界" * 342]}, {"keys": ["a"] * 10001},
                        {"keys": ["a"], "action": "delete"}):
            with self.subTest(options=options), self.assertRaises(ValidationError):
                OssBatchRequest(**({"bucket": "fixture-bucket", "action": "query"} | options))


class OssBatchApiTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.stack = ExitStack()
        self.tmp = self.stack.enter_context(tempfile.TemporaryDirectory())
        self.stack.enter_context(patch.object(config_store, "CONFIG_DIR", Path(self.tmp)))
        config = make_site()
        config.oss_instances = {"one": OssInstanceConfig(
            endpoint="https://fixture.invalid", bucket="fixture-bucket",
            access_key="fixture-access", secret_key="fixture-secret",
        )}
        config_store.save_config(config)
        self.user = make_user(is_dev=False, is_local_admin=False, all_sites=False,
                              sites=frozenset({"lab"}), oss_access_sites=frozenset({"lab"}))
        self.stack.enter_context(patch.object(audit, "get_session_user", AsyncMock(side_effect=lambda token: self.user if token else None)))
        self.stack.enter_context(patch.object(audit, "record_operation", AsyncMock()))
        self.storage = Storage()
        self.stack.enter_context(patch.object(oss_pool, "_new_client", side_effect=lambda config: self.storage))
        self.store = oss_jobs.JobStore()
        self.stack.enter_context(patch.object(oss_jobs, "store", self.store))
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://test",
                                       headers={"Authorization": "Bearer batch-session"})
        self.base = "/api/oss/lab/one"

    async def asyncTearDown(self):
        await self.store.close()
        await self.client.aclose()
        oss_pool.close_clients()
        self.stack.close()

    async def start(self, action="query", **options):
        return await self.client.post(self.base + "/batch/" + action, json={
            "action": action, "bucket": "fixture-bucket", "keys": ["root/plain.txt"],
            "selection": True, **options,
        })

    async def finish(self, response):
        self.assertEqual(response.status_code, 202, response.text)
        await asyncio.wait_for(asyncio.gather(*list(self.store.tasks)), timeout=5)
        response = await self.client.get(self.base + "/jobs/" + response.json()["id"])
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    async def test_real_task_routes_query_and_download_with_owner_isolation(self):
        value = await self.finish(await self.start("download"))
        self.assertEqual((value["state"], value["success"], value["download"]), ("completed", 1, True))
        path = self.base + "/jobs/" + value["id"]
        response = await self.client.get(path + "/download")
        self.assertEqual(response.headers["content-type"], "application/zip")
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            self.assertEqual(archive.read("root/plain.txt"), b"plain")
        current = await self.client.get(self.base + "/jobs")
        self.assertEqual(current.json()["job"]["id"], value["id"])
        for method, suffix in (("GET", ""), ("POST", "/stop"), ("GET", "/download")):
            other = await self.client.request(method, path + suffix, headers={"Authorization": "Bearer other-session"})
            self.assertEqual(other.status_code, 404, other.text)
        self.assertNotIn("batch-session", str(value))
        self.assertNotIn("fixture-secret", str(value))
        job = self.store.jobs[value["id"]]
        artifact = job.artifact
        self.assertTrue(artifact.exists())
        job.finished_at = -100000
        self.store.reap()
        self.assertFalse(artifact.exists())
        self.assertEqual((await self.client.get(path)).status_code, 404)

    async def test_readonly_and_unauthorized_requests_are_enforced_before_sdk_calls(self):
        for global_readonly in (True, False):
            self.user = replace(self.user, read_only=global_readonly,
                                oss_read_only_sites=frozenset() if global_readonly else frozenset({"lab"}))
            for action in ("query", "download"):
                result = await self.finish(await self.start(action))
                self.assertEqual(result["state"], "completed")
            response = await self.start("delete")
            self.assertEqual(response.status_code, 403, response.text)
            stopped = await self.client.post(self.base + "/jobs/" + result["id"] + "/stop")
            self.assertEqual(stopped.status_code, 200, stopped.text)
        # A read-only URL cannot be used to smuggle a delete payload.
        response = await self.client.post(self.base + "/batch/query", json={
            "action": "delete", "bucket": "fixture-bucket", "keys": ["other.txt"], "selection": True,
        })
        self.assertEqual(response.status_code, 400, response.text)
        self.user = replace(self.user, read_only=False, oss_access_sites=frozenset())
        response = await self.start()
        self.assertEqual(response.status_code, 403, response.text)
        response = await self.client.get(self.base + "/jobs", headers={"Authorization": ""})
        self.assertEqual(response.status_code, 401, response.text)
        self.assertFalse(any(call[0] == "delete" for call in self.storage.calls))

    async def test_delete_stops_after_permission_revocation_and_config_change(self):
        def revoke():
            self.user = replace(self.user, oss_read_only_sites=frozenset({"lab"}))
        self.storage.after_delete = revoke
        value = await self.finish(await self.start("delete", keys=["other.txt", "root/plain.txt"]))
        self.assertEqual(value["state"], "failed")
        self.assertIn("permission", value["error"])
        self.assertNotIn("other.txt", self.storage.content)
        self.assertIn("root/plain.txt", self.storage.content)
        self.user = replace(self.user, oss_read_only_sites=frozenset())

        def rotate():
            config = config_store.load_config("lab")
            config.oss_instances["one"].secret_key = "rotated-fixture"
            config_store.save_config(config)
        self.storage.after_delete = rotate
        value = await self.finish(await self.start("delete", keys=["root/plain.txt", "root/reports/a.json"]))
        self.assertEqual(value["state"], "failed")
        self.assertIn("instance changed", value["error"])
        self.assertIn("root/reports/a.json", self.storage.content)

    async def test_stop_conflict_and_expiry_cleanup(self):
        entered, release = threading.Event(), threading.Event()

        class BlockingBody(io.BytesIO):
            def read(self, size=-1):
                entered.set()
                if not release.wait(5):
                    raise TimeoutError("fixture release timeout")
                return super().read(size)

        self.storage.body_factory = BlockingBody
        response = await self.start("download")
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 5))
            conflict = await self.start()
            self.assertEqual(conflict.status_code, 409, conflict.text)
            path = self.base + "/jobs/" + response.json()["id"]
            unavailable = await self.client.get(path + "/download")
            self.assertEqual(unavailable.status_code, 409)
            stopped = await self.client.post(path + "/stop")
            self.assertEqual(stopped.status_code, 200, stopped.text)
        finally:
            release.set()
        value = await self.finish(response)
        self.assertEqual((value["state"], value["download"]), ("cancelled", False))
        self.assertTrue(all(body.closed for body in self.storage.bodies))
        job = self.store.jobs[value["id"]]
        job.finished_at = -100000
        self.store.reap()
        self.assertFalse(Path(job.workspace.name).exists())
        missing = await self.client.get(path)
        self.assertEqual(missing.status_code, 404)

    async def test_configured_bucket_and_input_validation(self):
        for options in ({"bucket": "another-bucket"}, {"keys": []}, {"selection": False, "action": "delete"}):
            response = await self.start(**options)
            self.assertIn(response.status_code, (400, 422), response.text)
        self.assertFalse(self.storage.calls)

    async def test_session_revocation_prevents_remaining_deletions_and_access(self):
        self.storage.after_delete = lambda: setattr(self, "user", None)
        response = await self.start("delete", keys=["other.txt", "root/plain.txt"])
        self.assertEqual(response.status_code, 202, response.text)
        await asyncio.wait_for(asyncio.gather(*list(self.store.tasks)), timeout=5)
        value = self.store.jobs[response.json()["id"]].snapshot()
        self.assertEqual(value["state"], "failed")
        self.assertIn("session", value["error"])
        self.assertIn("root/plain.txt", self.storage.content)
        self.assertEqual((await self.client.get(self.base + "/jobs")).status_code, 401)

    async def test_query_rechecks_session_at_each_bounded_batch_and_limits_inflight_requests(self):
        original = self.storage.list_objects_v2

        def revoke_after_probe(**kwargs):
            result = original(**kwargs)
            self.user = None
            return result

        with patch.object(self.storage, "list_objects_v2", side_effect=revoke_after_probe), \
                self.assertLogs("server.oss_jobs", level="ERROR"):
            response = await self.start("query", keys=[f"missing-{index}" for index in range(20)], selection=False)
            self.assertEqual(response.status_code, 202, response.text)
            await asyncio.wait_for(asyncio.gather(*list(self.store.tasks)), timeout=5)

        job = self.store.jobs[response.json()["id"]]
        self.assertEqual(job.state, "failed")
        self.assertIn("session", job.error)
        # Revocation can race requests already admitted to the current read-only batch,
        # but cannot admit the next batch; each item may issue a prefix probe and HEAD.
        self.assertLessEqual(sum(call[0] == "head" for call in self.storage.calls), oss_jobs.QUERY_WORKERS)
        self.assertLessEqual(len(self.storage.calls), oss_jobs.QUERY_WORKERS * 2)
        self.assertLess(job.current, 20)
        self.assertEqual((await self.client.get(self.base + "/jobs")).status_code, 401)

    async def test_query_overlaps_requests_through_the_real_session_client_lease(self):
        barrier = threading.Barrier(oss_jobs.QUERY_WORKERS)

        def head(**kwargs):
            barrier.wait(timeout=5)
            return {"ContentLength": 1}

        keys = [f"file-{index}.txt" for index in range(oss_jobs.QUERY_WORKERS)]
        with patch.object(self.storage, "head_object", side_effect=head):
            result = await self.finish(await self.start("query", keys=keys, selection=True))
        self.assertEqual((result["state"], result["current"], result["success"]), ("completed", len(keys), len(keys)))
        self.assertEqual([item["input"] for item in result["results"]], keys)

    async def test_cleanup_error_publishes_a_failed_terminal_state(self):
        payload = OssBatchRequest(action="query", bucket="fixture-bucket", keys=["other.txt"], selection=True)
        job = self.store.start("owner", "lab", "one", payload, lambda: nullcontext(self.storage))
        with patch.object(job.workspace, "cleanup", side_effect=PermissionError("fixture cleanup denied")):
            await asyncio.wait_for(asyncio.gather(*list(self.store.tasks)), timeout=5)
        self.assertEqual(job.state, "failed")
        self.assertIn("cleanup failed", job.error)
        self.assertIsNotNone(job.finished_at)

from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import AsyncMock, Mock, patch
from urllib.parse import unquote, urlsplit

from botocore.exceptions import ClientError, EndpointConnectionError
from fastapi.testclient import TestClient
from pydantic import ValidationError

from server import audit, config_store, main, oss_pool
from server.api.routers import oss
from server.models import OssInstanceConfig, SiteConfig
from tests.factories import make_site, make_user
from tests import test_sqlite_storage


def instance(**updates):
    return OssInstanceConfig(
        endpoint="http://127.0.0.1:19000", access_key="fixture-access",
        secret_key="fixture-secret", **updates,
    )


class OssPoolTests(unittest.TestCase):
    def tearDown(self):
        oss_pool.close_clients()

    def test_debug_listing_has_opaque_ids_owner_and_activity_without_credentials(self):
        with patch.object(oss_pool, "_new_client", side_effect=lambda config: Mock()):
            with oss_pool.lease_client("user:7:private-session", "lab", "one", instance(bucket="fixture-bucket")) as first:
                active = oss_pool.list_clients()[0]
                self.assertEqual(active["owner_user_id"], 7)
                self.assertEqual(active["state"], "running")
            idle = oss_pool.list_clients()[0]
            self.assertEqual(idle["state"], "idle")
            self.assertEqual(idle["instance"], "one")
            self.assertEqual(idle["bucket"], "fixture-bucket")
            for value in ("private-session", "fixture-access", "fixture-secret"):
                self.assertNotIn(value, str(idle))
            with oss_pool.lease_client("user:8:other-session", "lab", "one", instance()) as second:
                pass
            self.assertTrue(oss_pool.close_client(str(idle["id"])))
            first.close.assert_called_once()
            second.close.assert_not_called()
            self.assertFalse(oss_pool.close_client(str(idle["id"])))
            with oss_pool.lease_client("user:7:private-session", "lab", "one", instance()) as replacement:
                self.assertIsNot(replacement, first)
            self.assertEqual(len(oss_pool.list_clients()), 2)

    def test_connections_are_isolated_by_user_session_site_and_instance(self):
        with patch.object(oss_pool, "_new_client", side_effect=lambda config: Mock()) as factory:
            clients = []
            for owner, site, name in [
                ("user:1:session-a", "lab", "one"), ("user:2:session-b", "lab", "one"),
                ("user:1:session-c", "lab", "one"), ("user:1:session-a", "lab", "two"),
                ("user:1:session-a", "other", "one"),
            ]:
                with oss_pool.lease_client(owner, site, name, instance()) as client:
                    clients.append(client)
            self.assertEqual(len({id(client) for client in clients}), 5)
            with oss_pool.lease_client("user:1:session-a", "lab", "one", instance()) as client:
                self.assertIs(client, clients[0])
            self.assertEqual(factory.call_count, 5)
            self.assertEqual(oss_pool.close_clients(owner="user:1:session-a", site="lab", instance="one"), 1)
            clients[0].close.assert_called_once()
            for client in clients[1:]:
                client.close.assert_not_called()

    def test_config_rotation_and_idle_cleanup_do_not_reuse_old_client(self):
        with patch.object(oss_pool, "_new_client", side_effect=lambda config: Mock()):
            with oss_pool.lease_client("a", "lab", "one", instance()) as first:
                pass
            changed = instance().model_copy(update={"secret_key": "rotated"})
            with oss_pool.lease_client("a", "lab", "one", changed) as second:
                self.assertIsNot(first, second)
                first.close.assert_called_once()
                with patch.object(oss_pool.time, "monotonic", return_value=0):
                    oss_pool.close_idle_clients()
                second.close.assert_not_called()
            with patch.object(oss_pool.time, "monotonic", return_value=float("inf")):
                oss_pool.close_idle_clients()
            second.close.assert_called_once()

    def test_disconnect_waits_for_its_lease_but_other_users_continue(self):
        entered = threading.Event()
        release = threading.Event()

        def hold():
            with oss_pool.lease_client("a", "lab", "one", instance()):
                entered.set()
                self.assertTrue(release.wait(5))

        with patch.object(oss_pool, "_new_client", side_effect=lambda config: Mock()), ThreadPoolExecutor(max_workers=2) as pool:
            operation = pool.submit(hold)
            self.assertTrue(entered.wait(5))
            closing = pool.submit(oss_pool.close_clients, owner="a")
            try:
                with oss_pool.lease_client("b", "lab", "one", instance()) as other:
                    other.close.assert_not_called()
                self.assertFalse(closing.done())
            finally:
                release.set()
            operation.result(timeout=5)
            self.assertEqual(closing.result(timeout=5), 1)

    def test_debug_close_waits_for_a_request_and_does_not_close_a_replacement(self):
        entered = threading.Event()
        release = threading.Event()

        def hold():
            with oss_pool.lease_client("a", "lab", "one", instance()) as client:
                entered.set()
                self.assertTrue(release.wait(5))
                return client

        with patch.object(oss_pool, "_new_client", side_effect=lambda config: Mock()), ThreadPoolExecutor(max_workers=2) as pool:
            request = pool.submit(hold)
            self.assertTrue(entered.wait(5))
            connection_id = str(oss_pool.list_clients()[0]["id"])
            closing = pool.submit(oss_pool.close_client, connection_id)
            try:
                self.assertFalse(closing.done())
                with oss_pool.lease_client("b", "lab", "one", instance()) as other:
                    other.close.assert_not_called()
            finally:
                release.set()
            first = request.result(timeout=5)
            self.assertTrue(closing.result(timeout=5))
            first.close.assert_called_once()
            with oss_pool.lease_client("a", "lab", "one", instance()) as replacement:
                self.assertIsNot(first, replacement)
            self.assertFalse(oss_pool.close_client(connection_id))
            replacement.close.assert_not_called()

    def test_real_sdk_signs_and_transfers_against_an_isolated_http_fixture(self):
        stored = {}
        authorization = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def reply(self, body=b"", status=200):
                authorization.append(self.headers.get("Authorization", ""))
                self.send_response(status)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("ETag", '"fixture"')
                self.end_headers()
                if self.command != "HEAD":
                    self.wfile.write(body)

            def do_GET(self):
                key = unquote(urlsplit(self.path).path)
                if key == "/":
                    self.reply(b'<ListAllMyBucketsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Buckets><Bucket><Name>fixture-bucket</Name></Bucket></Buckets></ListAllMyBucketsResult>')
                else:
                    self.reply(stored[key])

            def do_HEAD(self):
                self.reply(stored[unquote(urlsplit(self.path).path)])

            def do_PUT(self):
                stored[unquote(urlsplit(self.path).path)] = self.rfile.read(int(self.headers["Content-Length"]))
                self.reply()

            def do_DELETE(self):
                del stored[unquote(urlsplit(self.path).path)]
                self.reply(status=204)

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            config = instance().model_copy(update={"endpoint": f"http://127.0.0.1:{server.server_port}"})
            with oss_pool.lease_client("wire-test", "lab", "one", config) as client:
                self.assertEqual(client.list_buckets()["Buckets"][0]["Name"], "fixture-bucket")
                client.upload_fileobj(io.BytesIO(b"wire fixture"), "fixture-bucket", "hello world.txt")
                target = io.BytesIO()
                client.download_fileobj("fixture-bucket", "hello world.txt", target)
                self.assertEqual(target.getvalue(), b"wire fixture")
                client.delete_object(Bucket="fixture-bucket", Key="hello world.txt")
                self.assertEqual(stored, {})
                self.assertTrue(all("Credential=fixture-access/" in value for value in authorization))
                self.assertTrue(all("fixture-secret" not in value for value in authorization))
        finally:
            oss_pool.close_clients(owner="wire-test")
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)


class OssConfigurationTests(unittest.TestCase):
    def test_region_can_be_omitted_or_blank_for_a_named_bucket(self):
        for region in ({}, {"region": ""}, {"region": "  "}):
            with self.subTest(region=region):
                config = instance(bucket="fixture-bucket", **region)
                self.assertEqual(config.bucket, "fixture-bucket")
                self.assertEqual(config.region, "us-east-1")

    def test_bucket_is_optional_for_legacy_configs_and_validated_when_provided(self):
        self.assertEqual(instance().bucket, "")
        for bucket in ("ab", "bad/bucket", "bad bucket", "BadBucket", "a" * 64):
            with self.subTest(bucket=bucket), self.assertRaises(ValidationError):
                instance(bucket=bucket)


class OssApiTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.enterContext(patch.object(config_store, "CONFIG_DIR", self.root))
        config = make_site()
        config.tag = "Keep"
        config.oss_instances = {"one": instance(), "two": instance(region="local")}
        config_store.save_config(config)
        config_store.save_config(make_site("other"))
        self.user = make_user(
            is_dev=False, is_local_admin=False, all_sites=False, sites=frozenset({"lab"}),
            oss_access_sites=frozenset({"lab"}),
        )
        self.session = self.enterContext(patch.object(audit, "get_session_user", new=AsyncMock(side_effect=lambda token: self.user)))
        self.enterContext(patch.object(audit, "record_operation", new=AsyncMock()))
        self.clients = []

        def new_client(config):
            client = Mock()
            client.meta.region_name = config.region
            client.list_buckets.return_value = {"Buckets": [{"Name": "bucket"}]}
            client.list_objects_v2.return_value = {
                "CommonPrefixes": [{"Prefix": "folder/"}],
                "Contents": [{"Key": "文件 +%.txt", "Size": 7, "LastModified": datetime(2026, 1, 1, tzinfo=timezone.utc)}],
                "NextContinuationToken": "opaque+token",
            }
            client.head_object.return_value = {
                "ContentLength": 7, "LastModified": datetime(2026, 1, 1, tzinfo=timezone.utc),
                "ContentType": "text/plain", "ETag": '"fixture-etag"',
                "Metadata": {"project": "fixture"},
            }
            client.download_fileobj.side_effect = lambda bucket, key, target: target.write(b"fixture")
            self.clients.append(client)
            return client

        self.factory = self.enterContext(patch.object(oss_pool, "_new_client", side_effect=new_client))
        self.addCleanup(oss_pool.close_clients)
        self.client = TestClient(main.app, headers={"Authorization": "Bearer session-a"})
        self.addCleanup(self.client.close)
        self.base = "/api/oss/lab/one"

    def test_metadata_is_redacted_and_legacy_sites_remain_compatible(self):
        response = self.client.get("/api/oss/lab/instances")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(set(response.json()["instances"]), {"one", "two"})
        self.assertFalse(response.json()["read_only"])
        self.assertNotIn("fixture-access", response.text)
        self.assertNotIn("fixture-secret", response.text)
        public = self.client.get("/api/configs/lab")
        self.assertNotIn("fixture-access", public.text)
        self.assertNotIn("fixture-secret", public.text)
        self.assertEqual(SiteConfig(site="old").oss_instances, {})

    def test_permission_matrix_denies_before_any_connection_or_write(self):
        for granted, oss_readonly, global_readonly in [
            (False, False, False), (True, True, False), (True, False, True), (True, False, False),
        ]:
            self.user = replace(
                self.user, oss_access_sites=frozenset({"lab"}) if granted else frozenset(),
                oss_read_only_sites=frozenset({"lab"}) if oss_readonly else frozenset(),
                read_only=global_readonly,
            )
            with self.subTest(granted=granted, oss_readonly=oss_readonly, global_readonly=global_readonly):
                read = self.client.get(self.base + "/buckets")
                self.assertEqual(read.status_code, 200 if granted else 403, read.text)
                for method, suffix, kwargs in [
                    ("post", "/buckets", {"json": {"bucket": "new-bucket"}}),
                    ("delete", "/buckets", {"params": {"bucket": "bucket"}}),
                    ("put", "/objects", {"params": {"bucket": "bucket", "key": "x"}, "content": b"x"}),
                    ("delete", "/objects", {"params": {"bucket": "bucket", "key": "x"}}),
                ]:
                    response = self.client.request(method, self.base + suffix, **kwargs)
                    self.assertEqual(response.status_code, 200 if granted and not oss_readonly and not global_readonly else 403, response.text)
                self.assertEqual(self.client.get(self.base + "/download", params={"bucket": "bucket", "key": "x"}).status_code, 200 if granted else 403)
                self.assertEqual(self.client.get(self.base + "/objects/metadata", params={"bucket": "bucket", "key": "x"}).status_code, 200 if granted else 403)
        self.assertEqual(self.clients[0].create_bucket.call_count, 1)
        self.assertEqual(self.clients[0].delete_bucket.call_count, 1)
        self.assertEqual(self.clients[0].delete_object.call_count, 1)
        self.assertEqual(self.clients[0].upload_fileobj.call_count, 1)

    def test_listing_upload_download_and_pagination_preserve_exact_keys(self):
        response = self.client.get(self.base + "/objects", params={"bucket": "bucket", "prefix": "目录/", "continuation": "next+"})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["continuation"], "opaque+token")
        self.clients[0].list_objects_v2.assert_called_once_with(
            Bucket="bucket", Prefix="目录/", Delimiter="/", MaxKeys=10, ContinuationToken="next+",
        )
        uploaded = []
        self.clients[0].upload_fileobj.side_effect = lambda source, bucket, key: uploaded.append((source.read(), bucket, key))
        key = "目录/a +%?.txt"
        response = self.client.put(self.base + "/objects", params={"bucket": "bucket", "key": key}, content=b"new-content")
        self.assertEqual(response.json(), {"key": key, "size": 11})
        self.assertEqual(uploaded, [(b"new-content", "bucket", key)])
        response = self.client.get(self.base + "/download", params={"bucket": "bucket", "key": key})
        self.assertEqual(response.content, b"fixture")
        self.assertEqual(response.headers["content-length"], "7")
        self.assertIn("a%20%2B%25%3F.txt", response.headers["content-disposition"])

    def test_listing_accepts_configurable_page_sizes(self):
        for size in (1, 25, 1000):
            with self.subTest(page_size=size):
                response = self.client.get(self.base + "/objects", params={"bucket": "bucket", "page_size": size})
                self.assertEqual(response.status_code, 200, response.text)
                self.clients[0].list_objects_v2.assert_called_with(
                    Bucket="bucket", Prefix="", Delimiter="/", MaxKeys=size,
                )

    def test_listing_rejects_invalid_page_sizes_before_sdk_calls(self):
        for size in (0, 1001, "invalid", "1.5"):
            with self.subTest(page_size=size):
                response = self.client.get(self.base + "/objects", params={"bucket": "bucket", "page_size": size})
                self.assertEqual(response.status_code, 422, response.text)
        self.factory.assert_not_called()

    def test_named_bucket_connects_without_listing_all_buckets_or_requiring_region(self):
        self.user = make_user()
        payload = {
            "endpoint": "https://s3.example.invalid", "access_key": "new-access",
            "secret_key": "new-secret", "bucket": "fixture-bucket", "region": "",
        }
        response = self.client.put("/api/configs/lab/oss/scoped", json=payload)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["bucket"], "fixture-bucket")
        self.assertNotIn("new-secret", response.text)
        saved = config_store.load_config("lab").oss_instances["scoped"]
        self.assertEqual(saved.bucket, "fixture-bucket")
        self.assertEqual(saved.region, "us-east-1")
        metadata = self.client.get("/api/oss/lab/instances").json()
        self.assertEqual(metadata["instances"]["scoped"]["bucket"], "fixture-bucket")
        response = self.client.get("/api/oss/lab/scoped/objects", params={"bucket": "fixture-bucket"})
        self.assertEqual(response.status_code, 200, response.text)
        self.clients[0].list_buckets.assert_not_called()
        self.clients[0].list_objects_v2.assert_called_once_with(
            Bucket="fixture-bucket", Prefix="", Delimiter="/", MaxKeys=10,
        )

    def test_object_metadata_preserves_exact_key_and_only_exposes_selected_fields(self):
        key = "目录/a +%?.txt"
        response = self.client.get(self.base + "/objects/metadata", params={"bucket": "bucket", "key": key})
        self.assertEqual(response.status_code, 200, response.text)
        self.clients[0].head_object.assert_called_once_with(Bucket="bucket", Key=key)
        self.assertEqual(response.json()["metadata"], {"project": "fixture"})
        self.assertEqual(response.json()["content_type"], "text/plain")
        self.assertEqual(response.json()["size"], 7)
        self.assertEqual(response.json()["key"], key)
        self.assertEqual(
            datetime.fromisoformat(response.json()["modified_at"].replace("Z", "+00:00")),
            datetime(2026, 1, 1, tzinfo=timezone.utc),
        )
        self.clients[0].head_object.return_value.update({
            "VersionId": "fixture-version", "CacheControl": "max-age=60",
            "ServerSideEncryption": "AES256",
            "ResponseMetadata": {"HTTPHeaders": {"authorization": "fixture-secret"}},
        })
        response = self.client.get(self.base + "/objects/metadata", params={"bucket": "bucket", "key": key})
        self.assertEqual(response.json()["version_id"], "fixture-version")
        self.assertEqual(response.json()["cache_control"], "max-age=60")
        self.assertEqual(response.json()["server_side_encryption"], "AES256")
        self.assertNotIn("ResponseMetadata", response.json())
        self.assertNotIn("fixture-secret", response.text)
        self.clients[0].download_fileobj.assert_not_called()

    def test_object_metadata_missing_optional_fields_and_missing_object(self):
        params = {"bucket": "bucket", "key": "empty"}
        self.client.get(self.base + "/objects/metadata", params=params)
        self.clients[0].head_object.return_value = {"ContentLength": 0}
        response = self.client.get(self.base + "/objects/metadata", params=params)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["metadata"], {})
        self.assertEqual(response.json()["size"], 0)
        self.assertIsNone(response.json()["modified_at"])
        self.assertIsNone(response.json()["expires"])
        for code, status in [("404", 404), ("AccessDenied", 502)]:
            with self.subTest(code=code):
                self.clients[0].head_object.side_effect = ClientError(
                    {"Error": {"Code": code, "Message": "fixture-secret"}}, "HeadObject",
                )
                with self.assertLogs(oss.logger, level="WARNING"):
                    response = self.client.get(self.base + "/objects/metadata", params=params)
                self.assertEqual(response.status_code, status)
                self.assertIn(code, response.json()["detail"])
                self.assertNotIn("fixture-secret", response.text)

    def test_users_sessions_instances_and_disconnect_are_isolated(self):
        self.client.get(self.base + "/buckets")
        self.user = replace(self.user, id=2)
        self.client.headers["Authorization"] = "Bearer session-b"
        self.client.get(self.base + "/buckets")
        self.user = replace(self.user, id=1)
        self.client.headers["Authorization"] = "Bearer session-c"
        self.client.get(self.base + "/buckets")
        self.client.get("/api/oss/lab/two/buckets")
        self.assertEqual(len(self.clients), 4)
        response = self.client.post("/api/oss/disconnect", json={"site": "lab", "instance": "one"})
        self.assertEqual(response.json(), {"closed": 1})
        self.clients[2].close.assert_called_once()
        for index in (0, 1, 3):
            self.clients[index].close.assert_not_called()
        self.user = replace(self.user, id=2)
        self.client.headers["Authorization"] = "Bearer session-b"
        self.assertEqual(self.client.get(self.base + "/buckets").status_code, 200)
        self.assertEqual(len(self.clients), 4)

    def test_cross_site_navigation_missing_and_unauthenticated_denials(self):
        self.assertEqual(self.client.get("/api/oss/other/instances").status_code, 403)
        self.assertEqual(self.client.get("/api/oss/lab/missing/buckets").status_code, 404)
        self.user = replace(self.user, sites=frozenset(), navigation_sites=frozenset({"lab"}))
        self.assertEqual(self.client.get(self.base + "/buckets").status_code, 403)
        self.user = None
        self.assertEqual(self.client.get(self.base + "/buckets").status_code, 401)
        self.factory.assert_not_called()

    def test_debug_lists_and_terminates_oss_clients_only_for_developers(self):
        self.assertEqual(self.client.get(self.base + "/buckets").status_code, 200)
        self.assertEqual(self.client.get("/api/debug/connections").status_code, 403)
        connection_id = str(oss_pool.list_clients()[0]["id"])
        close_path = f"/api/debug/connections/oss/{connection_id}/close"
        self.assertEqual(self.client.post(close_path).status_code, 403)
        self.clients[0].close.assert_not_called()
        self.user = make_user()
        response = self.client.get("/api/debug/connections")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["oss"][0]["id"], connection_id)
        self.assertEqual(response.json()["oss"][0]["instance"], "one")
        for value in ("fixture-access", "fixture-secret", "session-a"):
            self.assertNotIn(value, response.text)
        self.assertEqual(self.client.post(close_path).json(), {"closed": True})
        self.clients[0].close.assert_called_once()
        self.assertEqual(self.client.post(close_path).status_code, 404)

    def test_instance_config_crud_preserves_fields_and_reuses_blank_credentials(self):
        payload = {"endpoint": "https://s3.example.invalid", "access_key": "new-access", "secret_key": "new-secret"}
        path = "/api/configs/lab/oss/three"
        self.assertEqual(self.client.put(path, json=payload).status_code, 403)
        self.user = make_user()
        response = self.client.put(path, json=payload)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertNotIn("new-secret", response.text)
        self.assertEqual(self.client.put(path, json={"endpoint": payload["endpoint"], "region": "changed"}).status_code, 200)
        saved = config_store.load_config("lab")
        self.assertEqual(saved.tag, "Keep")
        self.assertIn("vm1", saved.vms)
        self.assertEqual(saved.oss_instances["three"].secret_key, "new-secret")
        self.assertEqual(saved.oss_instances["three"].region, "changed")
        self.assertEqual(self.client.delete(path).status_code, 200)
        self.assertEqual(set(config_store.load_config("lab").oss_instances), {"one", "two"})
        self.assertEqual(self.client.put("/api/configs/lab/oss/new", json={"endpoint": payload["endpoint"]}).status_code, 400)
        self.assertEqual(config_store.load_config("other").oss_instances, {})

    def test_provider_errors_are_explicit_and_do_not_disclose_credentials(self):
        self.client.get(self.base + "/buckets")
        self.clients[0].list_buckets.side_effect = ClientError(
            {"Error": {"Code": "AccessDenied", "Message": "fixture-secret"}}, "ListBuckets",
        )
        with self.assertLogs(oss.logger, level="WARNING"):
            response = self.client.get(self.base + "/buckets")
        self.assertEqual(response.status_code, 502)
        self.assertNotIn("fixture-secret", response.text)
        self.clients[0].list_buckets.side_effect = EndpointConnectionError(endpoint_url="http://example.invalid")
        with self.assertLogs(oss.logger, level="WARNING"):
            response = self.client.get(self.base + "/buckets")
        self.assertEqual(response.status_code, 502)
        self.assertIn("EndpointConnectionError", response.json()["detail"])
        self.assertNotIn("example.invalid", response.text)

    def test_endpoint_validation_and_instance_limit(self):
        for endpoint in ["file:///tmp", "https://user:secret@example.com", "https://example.com/path", "https://example.com?token=x", "https://example.com:bad"]:
            with self.subTest(endpoint=endpoint), self.assertRaises(ValidationError):
                OssInstanceConfig.model_validate({**instance().model_dump(), "endpoint": endpoint})
        self.user = make_user()
        for name in ("a\\b", " ", "a" * 101):
            response = self.client.put(f"/api/configs/lab/oss/{name}", json=instance().model_dump())
            self.assertEqual(response.status_code, 400, response.text)
        config = config_store.load_config("lab")
        config.oss_instances = {f"instance-{index}": instance() for index in range(100)}
        config_store.save_config(config)
        self.assertEqual(self.client.put("/api/configs/lab/oss/extra", json=instance().model_dump()).status_code, 400)
        self.assertEqual(len(config_store.load_config("lab").oss_instances), 100)


class OssPermissionStorageTests(unittest.IsolatedAsyncioTestCase):
    asyncSetUp = test_sqlite_storage.SQLiteStorageTests.asyncSetUp
    asyncTearDown = test_sqlite_storage.SQLiteStorageTests.asyncTearDown

    async def test_group_scope_readonly_precedence_restart_and_navigation(self):
        full = await audit.create_group(name="full", all_sites=True, sites=[], allow_remote_access=False, allow_oss_access=True)
        readonly = await audit.create_group(name="readonly", all_sites=False, sites=["lab"], allow_remote_access=False, allow_oss_access=True, oss_read_only=True)
        await audit.create_ad_user({"dc": "fixture", "sAMAccountName": "oss"}, False, [full["id"], readonly["id"]])
        with patch.object(audit, "authenticate_with_ad", return_value=True):
            user = await audit.authenticate_user("fixture", "oss", "fixture")
        self.assertTrue(user.can_oss_access("LAB"))
        self.assertFalse(user.can_oss_write("LAB"))
        self.assertTrue(user.can_oss_write("other"))
        _, token = await audit.create_session(user)
        await audit.close()
        await audit.initialize()
        refreshed = await audit.get_session_user(token)
        self.assertFalse(refreshed.can_oss_write("lab"))
        await audit.update_group(readonly["id"], name="readonly", all_sites=False, sites=["lab"], allow_remote_access=False, allow_oss_access=True, navigation_only=True, oss_read_only=True)
        refreshed = await audit.get_session_user(token)
        self.assertTrue(refreshed.can_oss_write("lab"))
        groups = await audit.list_groups()
        group = next(group for group in groups if group["id"] == readonly["id"])
        self.assertFalse(group["allow_oss_access"])
        self.assertFalse(group["oss_read_only"])
        await audit.update_group(full["id"], name="full", all_sites=True, sites=[], allow_remote_access=False)
        self.assertFalse((await audit.get_session_user(token)).can_oss_access("lab"))

    async def test_upgrade_defaults_to_no_oss_grants_and_is_repeatable(self):
        group = await audit.create_group(name="legacy", all_sites=True, sites=[], allow_remote_access=True, allow_file_access=True)
        await audit._require_pool().execute("ALTER TABLE maintain_tool_groups DROP COLUMN allow_oss_access")
        await audit._require_pool().execute("ALTER TABLE maintain_tool_groups DROP COLUMN oss_read_only")
        await audit.close()
        await audit.initialize()
        saved = next(item for item in await audit.list_groups() if item["id"] == group["id"])
        self.assertFalse(saved["allow_oss_access"])
        self.assertFalse(saved["oss_read_only"])

# code is far away from bugs with Hatsune Miku protecting
# With Miku's leek and song, bugs fade into silence.
#
# Miku Guardian in VsCode
#               39       39
#              ┏┓       ┏┓
#             ┏┛┻━━━━━━━┛┻┓
#         ♪━━━┫   ◕   ◕   ┣━━━♪
#             ┃     ▽     ┃
#             ┃  ネギ ミク ┃
#             ┗━┓       ┏━┛
#               ┃       ┗━━━━━┓
#               ┃  Sing Code  ┣━┓
#               ┃  Kill BUGs  ┏━┛
#               ┃  Build OK   ┃
#               ┗┓┓┏━━━━━━━┳┓┏┛
#                ┃┫┫       ┃┫┫
#                ┗┻┛       ┗┻┛
#
#         ♪ Miku Miku ni shite ageru ♪
"""Session-scoped bulk S3 operations and temporary download artifacts."""

from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor, wait
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
import logging
from pathlib import Path
import re
import tempfile
import threading
import time
from typing import Callable, ContextManager, Iterator
from uuid import uuid4
import zipfile

from botocore.client import BaseClient
from botocore.exceptions import BotoCoreError, ClientError
from boto3.exceptions import Boto3Error

from .models import OssBatchRequest


logger = logging.getLogger(__name__)


class Cancelled(Exception):
    pass


class AccessEnded(Exception):
    pass


class JobConflict(Exception):
    pass


def normalize_key(raw: str, bucket: str, prefix: str) -> str:
    value = raw.strip().replace("\\", "/")
    absolute = value.startswith(("/", bucket + "/")) or value.lower().startswith("s3://")
    uri = value.lower().startswith("s3://")
    if uri:
        uri_bucket, separator, value = value[5:].partition("/")
        if uri_bucket != bucket or not separator:
            raise ValueError("S3 path must name the configured Bucket and an object or folder.")
    value = value.lstrip("/")
    if not uri and value.startswith(bucket + "/"):
        value = value[len(bucket) + 1:]
    value = re.sub("/+", "/", value)
    if value and not absolute and prefix and not value.startswith(prefix):
        value = prefix + value
    if not value or len(value.encode("utf-8")) > 1024 or "\0" in value:
        raise ValueError("An object key or folder prefix of at most 1024 bytes is required.")
    return value


def archive_name(key: str) -> str:
    parts = key.split("/")
    if (not key or "\\" in key or any(part in {"", ".", ".."} or ":" in part for part in parts)
            or any(ord(char) < 32 for char in key)):
        raise ValueError("Object key cannot be safely represented in a ZIP archive.")
    return key


def error_message(exc: Exception) -> str:
    if isinstance(exc, ClientError):
        return f"Object storage request failed ({exc.response.get('Error', {}).get('Code', 'Unknown')})."
    if isinstance(exc, (BotoCoreError, Boto3Error, OSError)):
        return f"Object storage operation failed ({type(exc).__name__})."
    return str(exc)


@dataclass
class Job:
    owner: str = field(repr=False)
    site: str
    instance: str
    payload: OssBatchRequest
    id: str = field(default_factory=lambda: uuid4().hex)
    state: str = "running"
    current: int = 0
    message: str = "Preparing operation."
    success: int = 0
    failed: int = 0
    objects: int = 0
    bytes: int = 0
    results: list[dict] = field(default_factory=list)
    error: str = ""
    finished_at: float | None = None
    cancel: threading.Event = field(default_factory=threading.Event, repr=False)
    lock: threading.RLock = field(default_factory=threading.RLock, repr=False)
    workspace: tempfile.TemporaryDirectory = field(
        default_factory=lambda: tempfile.TemporaryDirectory(prefix="maintain-oss-"), repr=False,
    )
    artifact: Path | None = None

    def check(self) -> None:
        if self.cancel.is_set():
            raise Cancelled()

    def report(self, message: str) -> None:
        self.check()
        with self.lock:
            self.message = message

    def snapshot(self) -> dict:
        with self.lock:
            return {
                "id": self.id, "action": self.payload.action, "bucket": self.payload.bucket,
                "prefix": self.payload.prefix, "state": self.state, "current": self.current,
                "total": len(self.payload.keys), "message": self.message,
                "success": self.success, "failed": self.failed, "objects": self.objects,
                "bytes": self.bytes, "results": [dict(item) for item in self.results],
                "error": self.error, "download": self.state == "completed" and self.artifact is not None,
            }


ClientFactory = Callable[[], ContextManager[BaseClient]]
ITEM_ERRORS = (ClientError, BotoCoreError, Boto3Error, OSError, ValueError)
QUERY_WORKERS = 8


def folder_objects(job: Job, client_factory: ClientFactory, prefix: str) -> Iterator[dict]:
    continuation = ""
    while True:
        job.report(f"Listing {prefix}")
        with client_factory() as client:
            result = client.list_objects_v2(
                Bucket=job.payload.bucket, Prefix=prefix, MaxKeys=1000,
                **({"ContinuationToken": continuation} if continuation else {}),
            )
        for item in result.get("Contents", []):
            job.check()
            yield item
        token = result.get("NextContinuationToken", "")
        if not token:
            break
        if token == continuation:
            raise ValueError("Object listing returned a repeated continuation token.")
        continuation = token


def resolve(job: Job, client_factory: ClientFactory, key: str) -> tuple[bool, list[dict]]:
    folder = key.endswith("/")
    if not folder and not job.payload.selection:
        with client_factory() as client:
            probe = client.list_objects_v2(Bucket=job.payload.bucket, Prefix=key + "/", MaxKeys=1)
        folder = bool(probe.get("Contents"))
    if folder:
        prefix = key.rstrip("/") + "/"
        objects = [
            item for item in folder_objects(job, client_factory, prefix)
            if job.payload.action == "delete" or not item["Key"].endswith("/")
        ]
        if job.payload.latest_json and not job.payload.selection and job.payload.action == "download":
            candidates = [item for item in objects if item["Key"].lower().endswith(".json")]
            if not candidates:
                raise ValueError("No JSON file found in folder.")
            objects = [max(candidates, key=lambda item: (
                item.get("LastModified") or datetime.min.replace(tzinfo=timezone.utc), item["Key"],
            ))]
        if not objects:
            raise ValueError("Folder contains no objects.")
        return True, objects
    with client_factory() as client:
        info = client.head_object(Bucket=job.payload.bucket, Key=key)
    return False, [{"Key": key, "Size": info["ContentLength"], "LastModified": info.get("LastModified")}]


def query_existence(job: Job, client_factory: ClientFactory, key: str) -> dict:
    prefix = key.rstrip("/") + "/"
    if key.endswith("/") or not job.payload.selection:
        with client_factory() as client:
            result = client.list_objects_v2(Bucket=job.payload.bucket, Prefix=prefix, MaxKeys=1)
        if result.get("Contents"):
            return {"key": prefix, "exists": True, "kind": "folder"}
        if key.endswith("/"):
            return {"key": prefix, "exists": False, "kind": "folder"}
    with client_factory() as client:
        client.head_object(Bucket=job.payload.bucket, Key=key)
    return {"key": key, "exists": True, "kind": "file"}


def stage_download(job: Job, client_factory: ClientFactory, key: str, target: Path) -> None:
    job.report(f"Downloading {key}")
    with client_factory() as client:
        response = client.get_object(Bucket=job.payload.bucket, Key=key)
        body = response["Body"]
        try:
            received = 0
            with target.open("wb") as stream:
                while True:
                    job.check()
                    chunk = body.read(64 * 1024)
                    if not chunk:
                        break
                    stream.write(chunk)
                    received += len(chunk)
            if received != response["ContentLength"]:
                raise ValueError("Object download ended before the complete content was received.")
        finally:
            body.close()
    job.check()


def unique_name(name: str, used: set[str]) -> str:
    stem, suffix = str(Path(name).with_suffix("")), Path(name).suffix
    candidate, number = name, 1
    while candidate in used:
        candidate = f"{stem}_{number}{suffix}"
        number += 1
    used.add(candidate)
    return candidate


def run_query(job: Job, client_factory: ClientFactory, validate: Callable[[], None] | None = None) -> None:
    def run_item(raw: str, factory: ClientFactory) -> tuple[str, dict | Exception]:
        key = ""
        try:
            job.check()
            key = raw if job.payload.selection else normalize_key(raw, job.payload.bucket, job.payload.prefix)
            return key, query_existence(job, factory, key)
        except (Cancelled, AccessEnded, *ITEM_ERRORS) as exc:
            return key, exc

    with ThreadPoolExecutor(max_workers=QUERY_WORKERS, thread_name_prefix="oss-query") as executor:
        for offset in range(0, len(job.payload.keys), QUERY_WORKERS):
            job.check()
            batch = job.payload.keys[offset:offset + QUERY_WORKERS]
            if validate is not None:
                # Bound revocation latency to one read-only batch, rather than doing database
                # and config-file I/O for every listed object.
                validate()
            # Keep the session's client leased until every concurrent request has finished.
            with client_factory() as client:
                halted = threading.Event()

                @contextmanager
                def checked_client():
                    job.check()
                    if halted.is_set():
                        raise AccessEnded("The session or OSS permission is no longer valid.")
                    yield client

                futures = [executor.submit(run_item, raw, checked_client) for raw in batch]
                try:
                    for index, (raw, future) in enumerate(zip(batch, futures), offset):
                        key, result = future.result()
                        if isinstance(result, (Cancelled, AccessEnded)):
                            with job.lock:
                                if isinstance(result, AccessEnded):
                                    job.failed += 1
                                job.results.append({
                                    "input": raw, "key": key,
                                    "status": "cancelled" if isinstance(result, Cancelled) else "failed",
                                    "message": "Stopped; completed deletions were not rolled back." if isinstance(result, Cancelled) else str(result),
                                    "objects": 0, "bytes": 0,
                                })
                            raise result
                        if isinstance(result, Exception):
                            logger.warning("OSS bulk item failed: job=%s type=%s", job.id, type(result).__name__)
                            item = {
                                "input": raw, "key": key, "status": "failed", "message": error_message(result),
                                "objects": 0, "bytes": 0,
                                "exists": False if isinstance(result, ClientError) and str(result.response.get("Error", {}).get("Code")) in {"NoSuchKey", "NotFound", "404"} else None,
                                "kind": "folder" if key.endswith("/") else None,
                            }
                            success = False
                        else:
                            success = result["exists"]
                            item = {
                                "input": raw, **result,
                                "status": "success" if success else "failed",
                                "message": "" if success else "Directory not found.",
                                "objects": int(success), "bytes": 0,
                            }
                        with job.lock:
                            job.success += int(success)
                            job.failed += int(not success)
                            job.objects += int(success)
                            job.results.append(item)
                            job.current = index + 1
                            job.message = f"Processing {raw}"
                finally:
                    halted.set()
                    wait(futures)
    job.check()


def run_operation(job: Job, client_factory: ClientFactory, query_validate: Callable[[], None] | None = None) -> None:
    if job.payload.action == "query":
        run_query(job, client_factory, query_validate)
        return
    target = Path(job.workspace.name) / "batch.zip"
    staged = Path(job.workspace.name) / "staged"
    used: set[str] = set()
    deleted: set[str] = set()
    with ExitStack() as stack:
        archive = stack.enter_context(zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED, allowZip64=True)) if job.payload.action == "download" else None
        for index, raw in enumerate(job.payload.keys):
            job.report(f"Processing {raw}")
            count, size, key = 0, 0, ""
            try:
                key = raw if job.payload.selection else normalize_key(raw, job.payload.bucket, job.payload.prefix)
                folder, objects = resolve(job, client_factory, key)
                if job.payload.action == "delete":
                    errors = []
                    for item in objects:
                        source = item["Key"]
                        if source in deleted:
                            continue
                        job.report(f"Deleting {source}")
                        try:
                            with client_factory() as client:
                                client.delete_object(Bucket=job.payload.bucket, Key=source)
                        except ITEM_ERRORS as exc:
                            errors.append(f"{source}: {error_message(exc)}")
                        else:
                            deleted.add(source)
                            count += 1
                            size += item.get("Size", 0)
                            with job.lock:
                                job.objects += 1
                                job.bytes += item.get("Size", 0)
                    if errors:
                        raise ValueError("; ".join(errors))
                else:
                    count = len(objects)
                    size = sum(item.get("Size", 0) for item in objects)
                    if archive is not None:
                        nested = folder and not job.payload.selection and not job.payload.latest_json
                        if nested:
                            inner = Path(job.workspace.name) / "folder.zip"
                            try:
                                with zipfile.ZipFile(inner, "w", zipfile.ZIP_DEFLATED, allowZip64=True) as folder_archive:
                                    for item in objects:
                                        name = archive_name(item["Key"])
                                        stage_download(job, client_factory, item["Key"], staged)
                                        folder_archive.write(staged, name)
                                archive.write(inner, unique_name(archive_name(key.rstrip("/") + ".zip"), used))
                            finally:
                                inner.unlink(missing_ok=True)
                        else:
                            # Stage the whole input before publishing its members to the outer ZIP.
                            with tempfile.TemporaryDirectory(dir=job.workspace.name) as directory:
                                entries = []
                                for number, item in enumerate(objects):
                                    name = archive_name(item["Key"])
                                    source = Path(directory) / str(number)
                                    stage_download(job, client_factory, item["Key"], source)
                                    entries.append((source, name))
                                for source, name in entries:
                                    archive.write(source, unique_name(name, used))
                    with job.lock:
                        job.objects += count
                        job.bytes += size
                with job.lock:
                    job.success += 1
                    job.results.append({
                        "input": raw, "key": objects[0]["Key"] if len(objects) == 1 else key,
                        "status": "success", "message": "", "objects": count, "bytes": size,
                    })
            except (Cancelled, AccessEnded) as exc:
                with job.lock:
                    if isinstance(exc, AccessEnded):
                        job.failed += 1
                    job.results.append({
                        "input": raw, "key": key,
                        "status": "cancelled" if isinstance(exc, Cancelled) else "failed",
                        "message": "Stopped; completed deletions were not rolled back." if isinstance(exc, Cancelled) else str(exc),
                        "objects": count if job.payload.action == "delete" else 0,
                        "bytes": size if job.payload.action == "delete" else 0,
                    })
                raise
            except ITEM_ERRORS as exc:
                message = error_message(exc)
                logger.warning("OSS bulk item failed: job=%s type=%s", job.id, type(exc).__name__)
                with job.lock:
                    job.failed += 1
                    job.results.append({
                        "input": raw, "key": key, "status": "failed", "message": message,
                        "objects": count if job.payload.action == "delete" else 0,
                        "bytes": size if job.payload.action == "delete" else 0,
                    })
            finally:
                staged.unlink(missing_ok=True)
            with job.lock:
                job.current = index + 1
    job.check()
    if archive is not None and job.success:
        job.artifact = target


class JobStore:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.jobs: dict[str, Job] = {}
        self.tasks: set[asyncio.Task] = set()

    def start(self, owner: str, site: str, instance: str, payload: OssBatchRequest, client_factory: ClientFactory,
              query_validate: Callable[[], None] | None = None) -> Job:
        self.reap()
        with self.lock:
            if any(job.state == "running" and (job.owner, job.site, job.instance) == (owner, site, instance) for job in self.jobs.values()):
                raise JobConflict("An OSS bulk operation is already running for this instance.")
            if sum(job.state == "running" for job in self.jobs.values()) >= 4 or len(self.jobs) >= 128:
                raise JobConflict("OSS bulk task capacity reached. Retry after tasks finish or expire.")
            job = Job(owner, site, instance, payload)
            self.jobs[job.id] = job
            task = asyncio.create_task(self._run(job, client_factory, query_validate))
            self.tasks.add(task)
            task.add_done_callback(self.tasks.discard)
            return job

    async def _run(self, job: Job, client_factory: ClientFactory, query_validate: Callable[[], None] | None = None) -> None:
        def execute():
            state, message = "completed", "Operation completed."
            try:
                run_operation(job, client_factory, query_validate)
            except Cancelled:
                state, message = "cancelled", "Stopped. Completed deletions were not rolled back."
            except Exception as exc:
                state, message = "failed", "Operation failed."
                logger.exception("OSS bulk job failed: %s", job.id)
                with job.lock:
                    job.error = error_message(exc) if isinstance(exc, (AccessEnded, *ITEM_ERRORS)) else f"OSS operation failed ({type(exc).__name__})."
            finally:
                with job.lock:
                    if state != "completed" or job.artifact is None:
                        job.artifact = None
                        try:
                            job.workspace.cleanup()
                        except OSError as exc:
                            logger.exception("Failed to clean up OSS task files: %s", job.id)
                            state, message = "failed", "Failed to clean up temporary task files."
                            job.error = f"Temporary file cleanup failed ({type(exc).__name__})."
                    job.state, job.message = state, message
                    job.finished_at = time.monotonic()
        await asyncio.to_thread(execute)

    def find(self, owner: str, site: str, instance: str, job_id: str | None = None) -> Job | None:
        self.reap()
        with self.lock:
            return next((
                job for job in reversed(list(self.jobs.values()))
                if (job.owner, job.site, job.instance) == (owner, site, instance)
                and (job_id is None or job.id == job_id)
            ), None)

    def stop(self, *, owner: str | None = None, site: str | None = None, instance: str | None = None) -> None:
        with self.lock:
            for job in self.jobs.values():
                if ((owner is None or job.owner == owner) and (site is None or job.site == site)
                        and (instance is None or job.instance == instance) and job.state == "running"):
                    job.cancel.set()

    def reap(self) -> None:
        with self.lock:
            for job_id, job in list(self.jobs.items()):
                if job.finished_at is not None and time.monotonic() - job.finished_at >= 3600:
                    with job.lock:
                        job.workspace.cleanup()
                    del self.jobs[job_id]

    async def close(self) -> None:
        self.stop()
        if self.tasks:
            await asyncio.gather(*list(self.tasks))
        with self.lock:
            for job in self.jobs.values():
                job.workspace.cleanup()
            self.jobs.clear()


store = JobStore()

"""S3-compatible storage operations with credential-free operational responses."""

import asyncio
from contextlib import contextmanager
import hashlib
import logging
import posixpath
import tempfile
from typing import Annotated, Iterator
from urllib.parse import quote

from botocore.client import BaseClient
from botocore.exceptions import BotoCoreError, ClientError
from boto3.exceptions import Boto3Error
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import StreamingResponse

from ... import config_store, oss_pool
from ...models import OssBucketRequest, OssDisconnectRequest, OssInstanceInfo
from ..audit_context import set_audit_target
from ..dependencies import require_oss_access
from ..session_auth import session_token
from ..tags import OSS


logger = logging.getLogger(__name__)
router = APIRouter(tags=[OSS])
Bucket = Annotated[str, Query(min_length=3, max_length=63)]
ObjectKey = Annotated[str, Query(min_length=1, max_length=1024)]


def pool_owner(request: Request) -> str:
    token = session_token(request)
    if not token:
        raise HTTPException(status_code=401, detail="Authentication required.")
    user = request.state.audit_user
    return f"user:{user.id}:{hashlib.sha256(token.encode()).hexdigest()}"


@contextmanager
def _client(request: Request, site: str, instance: str, *, write: bool = False) -> Iterator[BaseClient]:
    require_oss_access(request, site, write=write)
    set_audit_target(request, resource_type="oss", site=site, target_action=instance)
    try:
        config = config_store.load_config(site)
        if instance not in config.oss_instances:
            raise HTTPException(status_code=404, detail="OSS instance not found.")
        with oss_pool.lease_client(pool_owner(request), site, instance, config.oss_instances[instance]) as client:
            yield client
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail="Site not found.") from exc
    except ClientError as exc:
        code = str(exc.response.get("Error", {}).get("Code", "Unknown"))
        logger.warning("OSS request failed: site=%s instance=%s code=%s", site, instance, code)
        status = 404 if code in {"NoSuchKey", "NoSuchBucket", "NotFound", "404"} else 502
        raise HTTPException(status_code=status, detail=f"Object storage request failed ({code}).") from exc
    except (BotoCoreError, Boto3Error) as exc:
        logger.warning("OSS connection failed: site=%s instance=%s type=%s", site, instance, type(exc).__name__)
        raise HTTPException(status_code=502, detail="Object storage connection failed.") from exc


@router.get("/api/oss/{site}/instances")
def list_instances(site: str, request: Request) -> dict:
    user = require_oss_access(request, site)
    try:
        config = config_store.load_config(site)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail="Site not found.") from exc
    return {
        "instances": {name: OssInstanceInfo(**value.model_dump()).model_dump() for name, value in config.oss_instances.items()},
        "read_only": not user.can_oss_write(site),
        "can_manage_instances": user.is_dev,
    }


@router.post("/api/oss/disconnect")
async def disconnect(payload: OssDisconnectRequest, request: Request) -> dict:
    require_oss_access(request, payload.site)
    set_audit_target(request, resource_type="oss", site=payload.site, target_action=payload.instance)
    count = await asyncio.to_thread(
        oss_pool.close_clients, owner=pool_owner(request), site=payload.site, instance=payload.instance,
    )
    return {"closed": count}


@router.get("/api/oss/{site}/{instance}/buckets")
def list_buckets(site: str, instance: str, request: Request) -> dict:
    with _client(request, site, instance) as client:
        return {"buckets": [item["Name"] for item in client.list_buckets().get("Buckets", [])]}


@router.post("/api/oss/{site}/{instance}/buckets")
def create_bucket(site: str, instance: str, payload: OssBucketRequest, request: Request) -> dict:
    set_audit_target(request, file_path=payload.bucket)
    with _client(request, site, instance, write=True) as client:
        region = client.meta.region_name
        options = {} if region == "us-east-1" else {"CreateBucketConfiguration": {"LocationConstraint": region}}
        client.create_bucket(Bucket=payload.bucket, **options)
    return {"bucket": payload.bucket}


@router.delete("/api/oss/{site}/{instance}/buckets")
def delete_bucket(site: str, instance: str, request: Request, bucket: Bucket) -> dict:
    set_audit_target(request, file_path=bucket)
    with _client(request, site, instance, write=True) as client:
        client.delete_bucket(Bucket=bucket)
    return {"deleted": bucket}


@router.get("/api/oss/{site}/{instance}/objects")
def list_objects(
    site: str, instance: str, request: Request, bucket: Bucket,
    prefix: Annotated[str, Query(max_length=1024)] = "",
    continuation: Annotated[str, Query(max_length=8192)] = "",
) -> dict:
    set_audit_target(request, file_path=f"{bucket}/{prefix}")
    with _client(request, site, instance) as client:
        options = {"ContinuationToken": continuation} if continuation else {}
        result = client.list_objects_v2(Bucket=bucket, Prefix=prefix, Delimiter="/", MaxKeys=1000, **options)
    return {
        "prefixes": [item["Prefix"] for item in result.get("CommonPrefixes", [])],
        "objects": [
            {"key": item["Key"], "size": item["Size"], "modified_at": item["LastModified"]}
            for item in result.get("Contents", [])
        ],
        "continuation": result.get("NextContinuationToken", ""),
    }


@router.put("/api/oss/{site}/{instance}/objects")
async def upload_object(site: str, instance: str, request: Request, bucket: Bucket, key: ObjectKey) -> dict:
    require_oss_access(request, site, write=True)
    set_audit_target(request, resource_type="oss", site=site, target_action=instance, file_path=f"{bucket}/{key}")
    with tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024) as source:
        async for chunk in request.stream():
            source.write(chunk)
        size = source.tell()
        source.seek(0)

        def upload():
            with _client(request, site, instance, write=True) as client:
                client.upload_fileobj(source, bucket, key)

        task = asyncio.create_task(asyncio.to_thread(upload))
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            await task
            raise
    return {"key": key, "size": size}


@router.get("/api/oss/{site}/{instance}/download")
def download_object(site: str, instance: str, request: Request, bucket: Bucket, key: ObjectKey) -> StreamingResponse:
    set_audit_target(request, file_path=f"{bucket}/{key}")
    source = tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024)
    try:
        with _client(request, site, instance) as client:
            client.download_fileobj(bucket, key, source)
        size = source.tell()
        source.seek(0)
    except BaseException:
        source.close()
        raise

    def chunks():
        try:
            while chunk := source.read(64 * 1024):
                yield chunk
        finally:
            source.close()

    filename = posixpath.basename(key.rstrip("/")) or "download"
    return StreamingResponse(chunks(), media_type="application/octet-stream", headers={
        "Content-Length": str(size),
        "Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename, safe='')}",
    })


@router.delete("/api/oss/{site}/{instance}/objects")
def delete_object(site: str, instance: str, request: Request, bucket: Bucket, key: ObjectKey) -> dict:
    set_audit_target(request, file_path=f"{bucket}/{key}")
    with _client(request, site, instance, write=True) as client:
        client.delete_object(Bucket=bucket, Key=key)
    return {"deleted": key}

"""
# code is far away from bugs with Hatsune Miku protecting
# With Miku's leek and song, bugs fade into silence.

Miku Guardian in VsCode
              39       39
             ┏┓       ┏┓
            ┏┛┻━━━━━━━┛┻┓
        ♪━━━┫   ◕   ◕   ┣━━━♪
            ┃     ▽     ┃
            ┃  ネギ ミク ┃
            ┗━┓       ┏━┛
              ┃       ┗━━━━━┓
              ┃  Sing Code  ┣━┓
              ┃  Kill BUGs  ┏━┛
              ┃  Build OK   ┃
              ┗┓┓┏━━━━━━━┳┓┏┛
               ┃┫┫       ┃┫┫
               ┗┻┛       ┗┻┛

        ♪ Miku Miku ni shite ageru ♪
"""
"""SFTP browsing and remote text-file endpoints."""

import asyncio
import hashlib
import logging
import posixpath
import tempfile
from typing import Dict, Union
from urllib.parse import quote

from typing_extensions import Annotated

from ..session_auth import session_token
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import StreamingResponse

from ... import audit
from ...config_store import load_config
from ...models import (
    RemoteFileContent,
    RemoteFileDiffContentRequest,
    RemoteFileDiffRequest,
    RemoteFileDiffResult,
    RemoteFileReadRequest,
    RemoteFileSaveRequest,
    RemoteFileSaveResult,
    SftpCreateRequest,
    SftpDeleteRequest,
    SftpDisconnectRequest,
    SftpDownloadRequest,
    SftpEntry,
    SftpListRequest,
    SftpRenameRequest,
)
from ...remote_files import (
    diff_remote_text_files,
    diff_remote_text_with_content,
    read_remote_text_file,
    save_remote_text_file,
)
from ...sftp import (
    create_remote_entry,
    delete_remote_path,
    list_remote_path,
    open_remote_file_download,
    rename_remote_path,
    upload_remote_file,
)
from ...sftp_pool import close_sftp_pool_target
from ..audit_context import set_audit_target
from ..dependencies import require_file_access
from ..tags import FILES


logger = logging.getLogger(__name__)


class DownloadResponse(StreamingResponse):
    """Record response failures, including disconnects after SFTP has closed."""

    async def __call__(self, scope, receive, send):
        sent = 0
        asgi_complete = False

        async def tracked_send(message):
            nonlocal sent, asgi_complete
            await send(message)
            if message["type"] == "http.response.body":
                sent += len(message.get("body", b""))
                asgi_complete = not message.get("more_body", False)

        try:
            await super().__call__(scope, receive, tracked_send)
        except asyncio.CancelledError:
            logger.warning("SFTP download HTTP cancelled: sent_bytes=%d", sent)
            raise
        except Exception:
            logger.exception("SFTP download HTTP failed: sent_bytes=%d", sent)
            raise
        else:
            logger.log(
                logging.INFO if asgi_complete else logging.WARNING,
                "SFTP download ASGI %s: handed_bytes=%d peer=%r",
                "complete" if asgi_complete else "interrupted", sent, scope.get("client"),
            )


router = APIRouter(tags=[FILES])


def _file_sudo(site: str, vm: str, service: Union[str, None], legacy: bool = False) -> bool:
    if service is None:
        return legacy
    try:
        return load_config(site).vms[vm].services[service].use_sudo
    except (KeyError, FileNotFoundError) as exc:
        raise KeyError("File operation service does not exist") from exc


def _sftp_pool_owner(request: Request, site: str) -> str:
    user = require_file_access(request, site)
    token = (session_token(request) or "")
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
    return f"user:{user.id}:{token_hash}"


@router.post(
    "/api/sftp/list",
    response_model=list[SftpEntry],
    summary="List files in a remote directory",
    responses={
        200: {
            "description": "Directory entries",
            "content": {
                "application/json": {
                    "example": [
                        {
                            "name": "nginx.conf",
                            "path": "/etc/nginx/nginx.conf",
                            "is_dir": False,
                            "size": 1291,
                            "modified_at": 1717996800,
                        },
                        {
                            "name": "sites-enabled",
                            "path": "/etc/nginx/sites-enabled",
                            "is_dir": True,
                            "size": 4096,
                            "modified_at": 1717996700,
                        },
                    ]
                }
            },
        }
    },
)
async def sftp_list(
    request: SftpListRequest,
    http_request: Request,
) -> list[SftpEntry]:
    set_audit_target(
        http_request,
        resource_type="remote_directory",
        site=request.site,
        vm=request.vm,
        file_path=request.path,
    )
    pool_owner = _sftp_pool_owner(http_request, request.site)
    try:
        return await asyncio.to_thread(list_remote_path, request.site, request.vm, request.path, pool_owner,
                                       use_sudo=_file_sudo(request.site, request.vm, request.service))
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/api/sftp/disconnect", summary="Close the pooled SFTP/SSH connection for one VM")
def sftp_disconnect(
    payload: SftpDisconnectRequest,
    request: Request,
) -> dict[str, bool]:
    set_audit_target(
        request,
        resource_type="connection",
        site=payload.site,
        vm=payload.vm,
    )
    pool_owner = _sftp_pool_owner(request, payload.site)
    return {"closed": close_sftp_pool_target(pool_owner, payload.site, payload.vm)}


@router.post(
    "/api/sftp/download",
    summary="Download one remote file",
    responses={
        200: {
            "description": "Binary file stream",
            "content": {
                "application/octet-stream": {
                    "schema": {"type": "string", "format": "binary"},
                }
            },
        }
    },
)
def sftp_download(
    request: SftpDownloadRequest,
    http_request: Request,
) -> StreamingResponse:
    set_audit_target(
        http_request,
        resource_type="remote_file",
        site=request.site,
        vm=request.vm,
        file_path=request.remote_path,
    )
    pool_owner = _sftp_pool_owner(http_request, request.site)
    try:
        normalized_path, filename, size, chunks = open_remote_file_download(
            request.site,
            request.vm,
            request.remote_path,
            request.local_name,
            pool_owner,
            use_sudo=_file_sudo(request.site, request.vm, request.service),
        )
        logger.info(
            "SFTP download prepared: site=%r vm=%r path=%r bytes=%d",
            request.site, request.vm, normalized_path, size,
        )
        set_audit_target(http_request, file_path=normalized_path)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception(
            "SFTP download preparation failed: site=%r vm=%r path=%r",
            request.site, request.vm, request.remote_path,
        )
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    headers = {
        "Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}",
        "Content-Length": str(size),
    }
    return DownloadResponse(chunks, media_type="application/octet-stream", headers=headers)


@router.post(
    "/api/sftp/upload",
    summary="Upload raw file bytes to remote directory",
    responses={
        200: {
            "description": "Uploaded file metadata",
            "content": {
                "application/json": {
                    "example": {"remote_path": "/etc/nginx/nginx.conf", "size": 1291},
                }
            },
        }
    },
)
async def sftp_upload(
    request: Request,
    site: Annotated[str, Query(min_length=1, description="Site name")],
    vm: Annotated[str, Query(min_length=1, description="VM name", examples=["vm-web-01"])],
    remote_dir: Annotated[str, Query(min_length=1, description="Target remote directory", examples=["/etc/nginx"])],
    filename: Annotated[str, Query(min_length=1, description="Target file name", examples=["nginx.conf"])],
    service: Annotated[Union[str, None], Query()] = None,
) -> Dict[str, Union[int, str]]:
    requested_path = posixpath.join(remote_dir.rstrip("/") or "/", filename)
    set_audit_target(
        request,
        resource_type="remote_file",
        site=site,
        vm=vm,
        file_path=requested_path,
    )
    pool_owner = _sftp_pool_owner(request, site)
    source = tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024)
    try:
        async for chunk in request.stream():
            source.write(chunk)
        source.seek(0)
        remote_path, size = await asyncio.to_thread(
            upload_remote_file,
            site,
            vm,
            remote_dir,
            filename,
            source,
            pool_owner,
            use_sudo=_file_sudo(site, vm, service),
        )
        set_audit_target(request, file_path=remote_path)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    finally:
        source.close()

    return {"remote_path": remote_path, "size": size}


@router.post("/api/sftp/create", summary="Create one remote file or directory")
async def sftp_create(
    payload: SftpCreateRequest,
    request: Request,
) -> dict[str, Union[bool, str]]:
    requested_path = posixpath.join(payload.parent_dir.rstrip("/") or "/", payload.name)
    set_audit_target(
        request,
        resource_type="remote_directory" if payload.kind == "directory" else "remote_file",
        site=payload.site,
        vm=payload.vm,
        file_path=requested_path,
    )
    pool_owner = _sftp_pool_owner(request, payload.site)
    try:
        remote_path, is_dir = await asyncio.to_thread(
            create_remote_entry,
            payload.site,
            payload.vm,
            payload.parent_dir,
            payload.name,
            payload.kind,
            pool_owner,
            use_sudo=_file_sudo(payload.site, payload.vm, payload.service),
        )
        set_audit_target(request, file_path=remote_path)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {"remote_path": remote_path, "is_dir": is_dir}


@router.post(
    "/api/sftp/rename",
    summary="Rename one remote path",
    responses={
        200: {
            "description": "Renamed path",
            "content": {
                "application/json": {
                    "example": {"remote_path": "/etc/nginx/nginx.backup.conf"},
                }
            },
        }
    },
)
def sftp_rename(
    request: SftpRenameRequest,
    http_request: Request,
) -> dict[str, str]:
    requested_new_path = posixpath.join(posixpath.dirname(request.remote_path), request.new_name)
    set_audit_target(
        http_request,
        resource_type="remote_file",
        site=request.site,
        vm=request.vm,
        file_path=request.remote_path,
        secondary_file_path=requested_new_path,
    )
    pool_owner = _sftp_pool_owner(http_request, request.site)
    try:
        new_path = rename_remote_path(request.site, request.vm, request.remote_path, request.new_name, pool_owner,
                                      use_sudo=_file_sudo(request.site, request.vm, request.service))
        set_audit_target(http_request, secondary_file_path=new_path)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return {"remote_path": new_path}


@router.post(
    "/api/sftp/delete",
    summary="Delete one remote file or empty directory",
    responses={
        200: {
            "description": "Deleted path",
            "content": {
                "application/json": {
                    "example": {"remote_path": "/etc/nginx/nginx.old.conf"},
                }
            },
        }
    },
)
def sftp_delete(
    request: SftpDeleteRequest,
    http_request: Request,
) -> dict[str, str]:
    set_audit_target(
        http_request,
        resource_type="remote_file",
        site=request.site,
        vm=request.vm,
        file_path=request.remote_path,
    )
    pool_owner = _sftp_pool_owner(http_request, request.site)
    try:
        deleted_path = delete_remote_path(request.site, request.vm, request.remote_path, pool_owner,
                                         use_sudo=_file_sudo(request.site, request.vm, request.service))
        set_audit_target(http_request, file_path=deleted_path)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return {"remote_path": deleted_path}


@router.post(
    "/api/remote-file/read",
    response_model=RemoteFileContent,
    summary="Read UTF-8 text from remote file",
    responses={
        200: {
            "description": "Remote file text content",
            "content": {
                "application/json": {
                    "example": {
                        "path": "/etc/nginx/nginx.conf",
                        "content": "user nginx;\nworker_processes auto;\n",
                        "size": 1291,
                        "modified_at": 1717996800,
                        "is_utf8": True,
                        "requires_confirmation": False,
                    },
                }
            },
        }
    },
)
async def remote_file_read(
    request: RemoteFileReadRequest,
    http_request: Request,
) -> RemoteFileContent:
    set_audit_target(
        http_request,
        resource_type="remote_file",
        site=request.site,
        vm=request.vm,
        file_path=request.remote_path,
    )
    pool_owner = _sftp_pool_owner(http_request, request.site)
    try:
        path, content, size, modified_at, is_utf8, requires_confirmation, preview_bytes_hex, preview_text = await asyncio.to_thread(
            read_remote_text_file,
            request.site,
            request.vm,
            request.remote_path,
            request.force_text,
            pool_owner,
            use_sudo=_file_sudo(request.site, request.vm, request.service),
        )
        set_audit_target(http_request, file_path=path)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return RemoteFileContent(
        path=path,
        content=content,
        size=size,
        modified_at=modified_at,
        is_utf8=is_utf8,
        requires_confirmation=requires_confirmation,
        preview_bytes_hex=preview_bytes_hex,
        preview_text=preview_text,
    )


@router.post(
    "/api/remote-file/save",
    response_model=RemoteFileSaveResult,
    summary="Save UTF-8 text to remote file",
    responses={
        200: {
            "description": "Save result with optional backup",
            "content": {
                "application/json": {
                    "example": {
                        "path": "/etc/nginx/nginx.conf",
                        "backup_path": "/etc/nginx/nginx.conf.bak.20260611_101530",
                        "size": 1310,
                    },
                }
            },
        }
    },
)
async def remote_file_save(
    request: RemoteFileSaveRequest,
    http_request: Request,
) -> RemoteFileSaveResult:
    set_audit_target(
        http_request,
        resource_type="remote_file",
        site=request.site,
        vm=request.vm,
        file_path=request.remote_path,
    )
    pool_owner = _sftp_pool_owner(http_request, request.site)
    try:
        path, backup_path, size = await asyncio.to_thread(
            save_remote_text_file,
            request.site,
            request.vm,
            request.remote_path,
            request.content,
            _file_sudo(request.site, request.vm, request.service, request.use_sudo),
            pool_owner,
        )
        set_audit_target(http_request, file_path=path, secondary_file_path=backup_path)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return RemoteFileSaveResult(path=path, backup_path=backup_path, size=size)


@router.post(
    "/api/remote-file/diff",
    response_model=RemoteFileDiffResult,
    summary="Diff two remote files",
    responses={
        200: {
            "description": "Unified diff text",
            "content": {
                "application/json": {
                    "example": {
                        "left_path": "/etc/nginx/nginx.conf.bak",
                        "right_path": "/etc/nginx/nginx.conf",
                        "diff": "@@ -1,2 +1,2 @@\n-user nginx;\n+user www-data;\n worker_processes auto;\n",
                    },
                }
            },
        }
    },
)
async def remote_file_diff(
    request: RemoteFileDiffRequest,
    http_request: Request,
) -> RemoteFileDiffResult:
    set_audit_target(
        http_request,
        resource_type="remote_file",
        site=request.site,
        vm=request.vm,
        file_path=request.left_path,
        secondary_file_path=request.right_path,
    )
    pool_owner = _sftp_pool_owner(http_request, request.site)
    try:
        left_path, right_path, diff = await asyncio.to_thread(
            diff_remote_text_files,
            request.site,
            request.vm,
            request.left_path,
            request.right_path,
            pool_owner,
            use_sudo=_file_sudo(request.site, request.vm, request.service),
        )
        set_audit_target(http_request, file_path=left_path, secondary_file_path=right_path)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return RemoteFileDiffResult(left_path=left_path, right_path=right_path, diff=diff)


@router.post(
    "/api/remote-file/diff-content",
    response_model=RemoteFileDiffResult,
    summary="Diff remote file against provided content",
    responses={
        200: {
            "description": "Unified diff text",
            "content": {
                "application/json": {
                    "example": {
                        "left_path": "/etc/nginx/nginx.conf",
                        "right_path": "browser content (browser)",
                        "diff": "@@ -1,2 +1,2 @@\n-user nginx;\n+user www-data;\n worker_processes auto;\n",
                    },
                }
            },
        }
    },
)
async def remote_file_diff_content(
    request: RemoteFileDiffContentRequest,
    http_request: Request,
) -> RemoteFileDiffResult:
    set_audit_target(
        http_request,
        resource_type="remote_file",
        site=request.site,
        vm=request.vm,
        file_path=request.left_path,
    )
    pool_owner = _sftp_pool_owner(http_request, request.site)
    try:
        left_path, right_path, diff = await asyncio.to_thread(
            diff_remote_text_with_content,
            request.site,
            request.vm,
            request.left_path,
            request.right_label,
            request.content,
            pool_owner,
            use_sudo=_file_sudo(request.site, request.vm, request.service),
        )
        set_audit_target(http_request, file_path=left_path)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return RemoteFileDiffResult(left_path=left_path, right_path=right_path, diff=diff)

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
from __future__ import annotations

import asyncio
import contextlib
import json
import os
import tempfile
from pathlib import Path
from typing import Annotated, Dict, Union
from urllib.parse import quote

from fastapi import Body, FastAPI, HTTPException, Path as ApiPath, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware

from . import config_store
from .connection_debug import close_all_connections, close_connection, list_connections
from .executor import stream_action, stream_service_shell, stream_vm_shell
from .health_checks import run_site_health_checks, run_vm_health_checks
from .models import (
    ActionConfig,
    CombinedConfigsResponse,
    ConfigSummary,
    HealthChecksResponse,
    HealthCheckConfig,
    RemoteFileContent,
    RemoteFileDiffContentRequest,
    RemoteFileDiffRequest,
    RemoteFileDiffResult,
    RemoteFileReadRequest,
    RemoteFileSaveRequest,
    RemoteFileSaveResult,
    ScriptsConfig,
    SftpCreateRequest,
    SftpDeleteRequest,
    SftpDownloadRequest,
    SftpEntry,
    SftpListRequest,
    SftpRenameRequest,
    ServiceConfig,
    SiteConfig,
    TunnelCreateRequest,
    TunnelInfo,
    VMConfig,
)
from .remote_files import diff_remote_text_files, diff_remote_text_with_content, read_remote_text_file, save_remote_text_file
from .sftp import create_remote_entry, delete_remote_path, list_remote_path, open_remote_file_download, rename_remote_path, upload_remote_file
from .sftp_pool import close_sftp_pool, close_sftp_pool_connection, list_sftp_pool_connections
from .tunnel_manager import TunnelError, close_all_tunnels, close_tunnel, create_tunnel, list_tunnels
from .version import get_version_info


ROOT_DIR = Path(__file__).resolve().parent.parent
DIST_DIR = ROOT_DIR / "dist"
DEV_MODE_ENV = "MAINTAIN_TOOL_DEV_MODE"


@contextlib.asynccontextmanager
async def lifespan(_app: FastAPI):
    config_store.ensure_config_dir()
    try:
        yield
    finally:
        close_all_tunnels()
        close_sftp_pool()


app = FastAPI(title="Ops Tool", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:5173", "http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition", "Content-Length"],
)

app.mount(
    "/assets",
    StaticFiles(directory=DIST_DIR / "assets", check_dir=False),
    name="assets",
)

SITE_CONFIG_EXAMPLE = {
    "site": "demo-site",
    "vms": {
        "vm-web-01": {
            "ip": "10.0.0.21",
            "user": "ubuntu",
            "port": 22,
            "password": "",
            "health_check": {
                "script": "echo true",
                "variables": {},
                "timeout_seconds": 10,
            },
            "services": {
                "nginx": {
                    "location": "/srv/nginx",
                    "use_sudo": True,
                    "health_check": {
                        "script": "systemctl is-active --quiet nginx",
                        "variables": {},
                        "timeout_seconds": 10,
                    },
                    "actions": {
                        "restart": "sudo systemctl restart nginx",
                        "status": {
                            "script": "sudo systemctl status nginx --no-pager",
                            "variables": {},
                        },
                    },
                }
            },
        }
    },
}

CONFIG_SUMMARY_LIST_EXAMPLE = [
    {
        "site": "demo-site",
        "vm_count": 1,
        "service_count": 1,
        "action_count": 2,
    }
]

COMBINED_CONFIGS_EXAMPLE = {
    "configs": {
        "demo-site": SITE_CONFIG_EXAMPLE,
    },
    "scripts": {
        "scripts": [
            {
                "id": "restart-nginx",
                "name": "Restart nginx",
                "body": "sudo systemctl restart nginx",
            }
        ]
    },
}


def is_dev_mode() -> bool:
    return os.getenv(DEV_MODE_ENV) == "1"


def current_mode() -> dict[str, object]:
    return {"dev": is_dev_mode(), "mode": "dev" if is_dev_mode() else "standard"}


def require_dev_mode() -> None:
    if not is_dev_mode():
        raise HTTPException(status_code=403, detail="This feature is only available in dev mode.")


def _action_variables(action: object) -> dict[str, str]:
    if isinstance(action, str):
        return {}
    return dict(getattr(action, "variables", {}) or {})


def public_config(config: SiteConfig) -> SiteConfig:
    return SiteConfig(
        site=config.site,
        vms={
            vm_name: VMConfig(
                ip="",
                user="",
                port=0,
                password=None,
                key=None,
                health_check=HealthCheckConfig(
                    script="",
                    variables=dict(vm.health_check.variables),
                    timeout_seconds=vm.health_check.timeout_seconds,
                )
                if vm.health_check
                else None,
                services={
                    service_name: ServiceConfig(
                        location="",
                        use_sudo=False,
                        health_check=HealthCheckConfig(
                            script="",
                            variables=dict(service.health_check.variables),
                            timeout_seconds=service.health_check.timeout_seconds,
                        )
                        if service.health_check
                        else None,
                        actions={
                            action_name: ActionConfig(script="", variables=_action_variables(action))
                            for action_name, action in service.actions.items()
                        },
                    )
                    for service_name, service in vm.services.items()
                },
            )
            for vm_name, vm in config.vms.items()
        },
    )


def visible_config(config: SiteConfig) -> SiteConfig:
    if is_dev_mode():
        return config
    return public_config(config)


async def _send_ws_error(websocket: WebSocket, message: str) -> None:
    with contextlib.suppress(RuntimeError, WebSocketDisconnect):
        await websocket.send_json({"type": "error", "message": message})


@app.get(
    "/api/health",
    summary="Health check",
    responses={
        200: {
            "description": "Service status",
            "content": {
                "application/json": {
                    "example": {"status": "ok"},
                }
            },
        }
    },
)
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get(
    "/api/mode",
    summary="Get runtime feature mode",
    responses={
        200: {
            "description": "Current runtime mode",
            "content": {
                "application/json": {
                    "example": {"dev": False, "mode": "standard"},
                }
            },
        }
    },
)
def get_mode() -> dict[str, object]:
    return current_mode()


@app.put(
    "/api/mode",
    summary="Switch runtime feature mode",
    responses={
        200: {
            "description": "Current runtime mode after switching",
            "content": {
                "application/json": {
                    "example": {"dev": True, "mode": "dev"},
                }
            },
        }
    },
)
def set_mode(
    dev: Annotated[
        bool,
        Query(
            description="true enables dev mode; false switches back to standard mode.",
            examples={
                "dev": {
                    "summary": "Enable dev mode",
                    "value": True,
                },
                "standard": {
                    "summary": "Enable standard mode",
                    "value": False,
                },
            },
        ),
    ]
) -> dict[str, object]:
    os.environ[DEV_MODE_ENV] = "1" if dev else "0"
    if not dev:
        close_all_tunnels()
        close_sftp_pool()
    return current_mode()


@app.get(
    "/api/version",
    summary="Get frontend and backend version hashes",
    responses={
        200: {
            "description": "Version metadata",
            "content": {
                "application/json": {
                    "example": {
                        "version": "20260611_103000-abc1234",
                        "frontend_hash": "abc1234",
                        "backend_hash": "abc1234",
                        "build_time": "2026-06-11T10:30:00+08:00",
                    },
                }
            },
        }
    },
)
def version() -> dict[str, str]:
    return get_version_info(ROOT_DIR)


@app.get("/api/debug/connections", summary="List active SSH and pooled SFTP connections")
def debug_connections() -> dict[str, list[dict[str, object]]]:
    require_dev_mode()
    return {
        "ssh": list_connections(),
        "sftp": list_sftp_pool_connections(),
    }


@app.post("/api/debug/connections/ssh/{connection_id}/close", summary="Close one active SSH/action connection")
def debug_close_ssh_connection(connection_id: str) -> dict[str, object]:
    require_dev_mode()
    return {"closed": close_connection(connection_id)}


@app.post("/api/debug/connections/sftp/{connection_id}/close", summary="Close one pooled SFTP connection")
def debug_close_sftp_connection(connection_id: str) -> dict[str, object]:
    require_dev_mode()
    return {"closed": close_sftp_pool_connection(connection_id)}


@app.post("/api/debug/connections/close-all", summary="Close all debug-managed SSH and SFTP connections")
def debug_close_all_connections() -> dict[str, object]:
    require_dev_mode()
    closed_ssh = close_all_connections()
    close_sftp_pool()
    return {"closed_ssh": closed_ssh, "closed_sftp_pool": True}


@app.get("/api/tunnels", response_model=list[TunnelInfo], summary="List active SSH tunnels")
def get_tunnels() -> list[TunnelInfo]:
    require_dev_mode()
    return [TunnelInfo(**tunnel) for tunnel in list_tunnels()]


@app.post(
    "/api/tunnels",
    response_model=TunnelInfo,
    summary="Create a local-forward SSH tunnel through a configured VM",
    responses={
        200: {
            "description": "Created tunnel",
            "content": {
                "application/json": {
                    "example": {
                        "id": "3f1c...",
                        "site": "demo-site",
                        "vm": "vm-web-01",
                        "user": "ubuntu",
                        "host": "10.0.0.21",
                        "port": 22,
                        "local_bind": "127.0.0.1",
                        "local_port": 15432,
                        "remote_host": "127.0.0.1",
                        "remote_port": 5432,
                        "state": "active",
                        "message": "listening on 127.0.0.1:15432",
                        "active_connections": 0,
                        "created_at": "2026-07-02T12:00:00Z",
                    },
                }
            },
        }
    },
)
def post_tunnel(
    request: Annotated[
        TunnelCreateRequest,
        Body(
            openapi_examples={
                "default": {
                    "summary": "Forward a local port to a remote database",
                    "value": {
                        "site": "demo-site",
                        "vm": "vm-web-01",
                        "remote_host": "127.0.0.1",
                        "remote_port": 5432,
                        "local_port": 15432,
                        "local_bind": "127.0.0.1",
                    },
                }
            }
        ),
    ]
) -> TunnelInfo:
    require_dev_mode()
    try:
        created = create_tunnel(
            site=request.site,
            vm_name=request.vm,
            remote_host=request.remote_host,
            remote_port=request.remote_port,
            local_port=request.local_port,
            local_bind=request.local_bind,
        )
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except TunnelError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return TunnelInfo(**created)


@app.delete("/api/tunnels/{tunnel_id}", summary="Close one active SSH tunnel")
def delete_tunnel(tunnel_id: str) -> dict[str, bool]:
    require_dev_mode()
    return {"closed": close_tunnel(tunnel_id)}


@app.get("/swagger", include_in_schema=False)
def swagger() -> RedirectResponse:
    return RedirectResponse(url="/docs")


@app.get(
    "/api/configs",
    response_model=list[ConfigSummary],
    summary="List config summaries",
    responses={
        200: {
            "description": "Config summary list",
            "content": {
                "application/json": {
                    "example": CONFIG_SUMMARY_LIST_EXAMPLE,
                }
            },
        }
    },
)
def list_configs() -> list[ConfigSummary]:
    return config_store.list_configs()


@app.get(
    "/api/configs/combined",
    response_model=CombinedConfigsResponse,
    summary="Get all config JSON as one combined document",
    responses={
        200: {
            "description": "Combined configuration map",
            "content": {
                "application/json": {
                    "example": COMBINED_CONFIGS_EXAMPLE,
                }
            },
        }
    },
)
def get_combined_configs() -> CombinedConfigsResponse:
    configs = config_store.load_all_configs()
    scripts = config_store.load_scripts()
    if not is_dev_mode():
        configs = {site: public_config(config) for site, config in configs.items()}
    return CombinedConfigsResponse(configs=configs, scripts=scripts)


@app.get(
    "/api/configs/{site}",
    response_model=SiteConfig,
    summary="Get one site config",
    responses={
        200: {
            "description": "Site config JSON",
            "content": {
                "application/json": {
                    "example": SITE_CONFIG_EXAMPLE,
                }
            },
        }
    },
)
def get_config(site: Annotated[str, ApiPath(min_length=1, description="Site name", examples=["demo-site"])]) -> SiteConfig:
    try:
        return visible_config(config_store.load_config(site))
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.get("/api/scripts", response_model=ScriptsConfig, summary="Get shared action scripts")
def get_scripts() -> ScriptsConfig:
    try:
        return config_store.load_scripts()
    except config_store.ConfigStoreError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/scripts", response_model=ScriptsConfig, summary="Replace shared action scripts")
def put_scripts(config: ScriptsConfig) -> ScriptsConfig:
    require_dev_mode()
    try:
        return config_store.save_scripts(config)
    except config_store.ConfigStoreError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post(
    "/api/configs/{site}/health-checks",
    response_model=HealthChecksResponse,
    summary="Run configured service health checks for one site",
    responses={
        200: {
            "description": "Service health check results",
            "content": {
                "application/json": {
                    "example": {
                        "vms": [
                            {
                                "site": "demo-site",
                                "vm": "vm-web-01",
                                "status": "healthy",
                                "checked_at": "2026-06-17T00:00:00+00:00",
                                "exit_code": 0,
                                "duration_seconds": 1,
                                "output": "true",
                                "error": "",
                            }
                        ],
                        "services": [
                            {
                                "site": "demo-site",
                                "vm": "vm-web-01",
                                "service": "nginx",
                                "status": "healthy",
                                "checked_at": "2026-06-17T00:00:00+00:00",
                                "exit_code": 0,
                                "duration_seconds": 1,
                                "output": "active",
                                "error": "",
                            }
                        ],
                    },
                }
            },
        }
    },
)
async def run_health_checks(
    site: Annotated[str, ApiPath(min_length=1, description="Site name", examples=["demo-site"])],
) -> HealthChecksResponse:
    try:
        return await asyncio.to_thread(run_site_health_checks, site)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post(
    "/api/configs/{site}/vms/{vm}/health-checks",
    response_model=HealthChecksResponse,
    summary="Run configured health checks for one VM and its services",
)
async def run_vm_health_check(
    site: Annotated[str, ApiPath(min_length=1, description="Site name", examples=["demo-site"])],
    vm: Annotated[str, ApiPath(min_length=1, description="VM name", examples=["vm-web-01"])],
) -> HealthChecksResponse:
    try:
        return await asyncio.to_thread(run_vm_health_checks, site, vm)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.put(
    "/api/configs/{site}",
    response_model=SiteConfig,
    summary="Replace one site config",
    responses={
        200: {
            "description": "Saved site config",
            "content": {
                "application/json": {
                    "example": SITE_CONFIG_EXAMPLE,
                }
            },
        }
    },
)
def put_config(
    site: Annotated[str, ApiPath(min_length=1, description="Site name", examples=["demo-site"])],
    config: Annotated[
        SiteConfig,
        Body(
            openapi_examples={
                "default": {
                    "summary": "Site config payload",
                    "value": SITE_CONFIG_EXAMPLE,
                }
            }
        ),
    ],
) -> SiteConfig:
    require_dev_mode()
    if site != config.site:
        raise HTTPException(status_code=400, detail="path site must match config.site")
    try:
        return config_store.save_config(config)
    except config_store.ConfigStoreError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post(
    "/api/configs",
    response_model=SiteConfig,
    summary="Create a site config",
    responses={
        200: {
            "description": "Created site config",
            "content": {
                "application/json": {
                    "example": SITE_CONFIG_EXAMPLE,
                }
            },
        }
    },
)
def create_config(
    config: Annotated[
        SiteConfig,
        Body(
            openapi_examples={
                "default": {
                    "summary": "Site config payload",
                    "value": SITE_CONFIG_EXAMPLE,
                }
            }
        ),
    ]
) -> SiteConfig:
    require_dev_mode()
    try:
        return config_store.save_config(config)
    except config_store.ConfigStoreError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete(
    "/api/configs/{site}",
    summary="Delete a site config",
    responses={
        200: {
            "description": "Delete result",
            "content": {
                "application/json": {
                    "example": {"status": "deleted"},
                }
            },
        }
    },
)
def delete_config(site: Annotated[str, ApiPath(min_length=1, description="Site name", examples=["demo-site"])]) -> dict[str, str]:
    require_dev_mode()
    try:
        config_store.delete_config(site)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"status": "deleted"}


@app.post(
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
    request: Annotated[
        SftpListRequest,
        Body(
            openapi_examples={
                "default": {
                    "summary": "List remote directory",
                    "value": {"site": "demo-site", "vm": "vm-web-01", "path": "/etc/nginx"},
                }
            }
        ),
    ]
) -> list[SftpEntry]:
    require_dev_mode()
    try:
        return await asyncio.to_thread(list_remote_path, request.site, request.vm, request.path)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.post(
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
    request: Annotated[
        SftpDownloadRequest,
        Body(
            openapi_examples={
                "default": {
                    "summary": "Download remote file",
                    "value": {
                        "site": "demo-site",
                        "vm": "vm-web-01",
                        "remote_path": "/etc/nginx/nginx.conf",
                        "local_name": "nginx.conf",
                    },
                }
            }
        ),
    ]
) -> StreamingResponse:
    require_dev_mode()
    try:
        filename, size, chunks = open_remote_file_download(
            request.site,
            request.vm,
            request.remote_path,
            request.local_name,
        )
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    headers = {
        "Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}",
        "Content-Length": str(size),
    }
    return StreamingResponse(chunks, media_type="application/octet-stream", headers=headers)


@app.post(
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
    site: Annotated[str, Query(min_length=1, description="Site name", examples=["demo-site"])],
    vm: Annotated[str, Query(min_length=1, description="VM name", examples=["vm-web-01"])],
    remote_dir: Annotated[str, Query(min_length=1, description="Target remote directory", examples=["/etc/nginx"])],
    filename: Annotated[str, Query(min_length=1, description="Target file name", examples=["nginx.conf"])],
) -> Dict[str, Union[int, str]]:
    require_dev_mode()
    source = tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024)
    try:
        async for chunk in request.stream():
            source.write(chunk)
        source.seek(0)
        remote_path, size = await asyncio.to_thread(upload_remote_file, site, vm, remote_dir, filename, source)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    finally:
        source.close()

    return {"remote_path": remote_path, "size": size}


@app.post(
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
    request: Annotated[
        SftpRenameRequest,
        Body(
            openapi_examples={
                "default": {
                    "summary": "Rename remote file",
                    "value": {
                        "site": "demo-site",
                        "vm": "vm-web-01",
                        "remote_path": "/etc/nginx/nginx.conf",
                        "new_name": "nginx.backup.conf",
                    },
                }
            }
        ),
    ]
) -> dict[str, str]:
    require_dev_mode()
    try:
        new_path = rename_remote_path(request.site, request.vm, request.remote_path, request.new_name)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return {"remote_path": new_path}


@app.post(
    "/api/sftp/create",
    summary="Create an empty remote file or directory",
    responses={
        200: {
            "description": "Created path",
            "content": {
                "application/json": {
                    "example": {"remote_path": "/etc/nginx/new.conf", "is_dir": False},
                }
            },
        }
    },
)
def sftp_create(
    request: Annotated[
        SftpCreateRequest,
        Body(
            openapi_examples={
                "default": {
                    "summary": "Create an empty file",
                    "value": {
                        "site": "demo-site",
                        "vm": "vm-web-01",
                        "parent_dir": "/etc/nginx",
                        "name": "new.conf",
                        "kind": "file",
                    },
                }
            }
        ),
    ]
) -> dict[str, object]:
    require_dev_mode()
    try:
        remote_path, is_dir = create_remote_entry(request.site, request.vm, request.parent_dir, request.name, request.kind)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return {"remote_path": remote_path, "is_dir": is_dir}


@app.post(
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
    request: Annotated[
        SftpDeleteRequest,
        Body(
            openapi_examples={
                "default": {
                    "summary": "Delete remote path",
                    "value": {
                        "site": "demo-site",
                        "vm": "vm-web-01",
                        "remote_path": "/etc/nginx/nginx.old.conf",
                    },
                }
            }
        ),
    ]
) -> dict[str, str]:
    require_dev_mode()
    try:
        deleted_path = delete_remote_path(request.site, request.vm, request.remote_path)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return {"remote_path": deleted_path}


@app.post(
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
    request: Annotated[
        RemoteFileReadRequest,
        Body(
            openapi_examples={
                "default": {
                    "summary": "Read remote file",
                    "value": {
                        "site": "demo-site",
                        "vm": "vm-web-01",
                        "remote_path": "/etc/nginx/nginx.conf",
                    },
                }
            }
        ),
    ]
) -> RemoteFileContent:
    require_dev_mode()
    try:
        path, content, size, modified_at, is_utf8, requires_confirmation, preview_bytes_hex, preview_text = await asyncio.to_thread(
            read_remote_text_file,
            request.site,
            request.vm,
            request.remote_path,
            request.force_text,
        )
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


@app.post(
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
    request: Annotated[
        RemoteFileSaveRequest,
        Body(
            openapi_examples={
                "default": {
                    "summary": "Save remote file",
                    "value": {
                        "site": "demo-site",
                        "vm": "vm-web-01",
                        "remote_path": "/etc/nginx/nginx.conf",
                        "content": "user nginx;\nworker_processes auto;\n",
                        "use_sudo": True,
                    },
                }
            }
        ),
    ]
) -> RemoteFileSaveResult:
    require_dev_mode()
    try:
        path, backup_path, size = await asyncio.to_thread(
            save_remote_text_file,
            request.site,
            request.vm,
            request.remote_path,
            request.content,
            request.use_sudo,
        )
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return RemoteFileSaveResult(path=path, backup_path=backup_path, size=size)


@app.post(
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
    request: Annotated[
        RemoteFileDiffRequest,
        Body(
            openapi_examples={
                "default": {
                    "summary": "Diff two remote files",
                    "value": {
                        "site": "demo-site",
                        "vm": "vm-web-01",
                        "left_path": "/etc/nginx/nginx.conf.bak",
                        "right_path": "/etc/nginx/nginx.conf",
                    },
                }
            }
        ),
    ]
) -> RemoteFileDiffResult:
    require_dev_mode()
    try:
        left_path, right_path, diff = await asyncio.to_thread(
            diff_remote_text_files,
            request.site,
            request.vm,
            request.left_path,
            request.right_path,
        )
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return RemoteFileDiffResult(left_path=left_path, right_path=right_path, diff=diff)


@app.post(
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
    request: Annotated[
        RemoteFileDiffContentRequest,
        Body(
            openapi_examples={
                "default": {
                    "summary": "Diff remote file with browser text",
                    "value": {
                        "site": "demo-site",
                        "vm": "vm-web-01",
                        "left_path": "/etc/nginx/nginx.conf",
                        "right_label": "browser content",
                        "content": "user www-data;\nworker_processes auto;\n",
                    },
                }
            }
        ),
    ]
) -> RemoteFileDiffResult:
    require_dev_mode()
    try:
        left_path, right_path, diff = await asyncio.to_thread(
            diff_remote_text_with_content,
            request.site,
            request.vm,
            request.left_path,
            request.right_label,
            request.content,
        )
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return RemoteFileDiffResult(left_path=left_path, right_path=right_path, diff=diff)


@app.websocket("/ws/execute/{site}/{vm}/{service}/{action}")
async def execute_ws(websocket: WebSocket, site: str, vm: str, service: str, action: str) -> None:
    await websocket.accept()
    try:
        raw_variables = websocket.query_params.get("variables", "{}")
        variables = json.loads(raw_variables)
        if not isinstance(variables, dict):
            variables = {}
        await stream_action(
            websocket,
            site,
            vm,
            service,
            action,
            {str(k): str(v) for k, v in variables.items()},
            reveal_command=is_dev_mode(),
        )
    except WebSocketDisconnect:
        return
    except json.JSONDecodeError as exc:
        await _send_ws_error(websocket, f"Invalid variables JSON: {exc}")
    except (FileNotFoundError, KeyError) as exc:
        await _send_ws_error(websocket, str(exc))
    except Exception as exc:
        await _send_ws_error(websocket, str(exc))
    finally:
        try:
            await websocket.close()
        except RuntimeError:
            pass


@app.websocket("/ws/shell/{site}/{vm}/{service}")
async def shell_ws(websocket: WebSocket, site: str, vm: str, service: str) -> None:
    await websocket.accept()
    if not is_dev_mode():
        await _send_ws_error(websocket, "SSH shell is only available in dev mode.")
        await websocket.close()
        return
    try:
        await stream_service_shell(websocket, site, vm, service)
    except WebSocketDisconnect:
        return
    except (FileNotFoundError, KeyError) as exc:
        await _send_ws_error(websocket, str(exc))
    except Exception as exc:
        await _send_ws_error(websocket, str(exc))
    finally:
        try:
            await websocket.close()
        except RuntimeError:
            pass


@app.websocket("/ws/shell/{site}/{vm}")
async def vm_shell_ws(websocket: WebSocket, site: str, vm: str) -> None:
    await websocket.accept()
    if not is_dev_mode():
        await _send_ws_error(websocket, "SSH shell is only available in dev mode.")
        await websocket.close()
        return
    try:
        await stream_vm_shell(websocket, site, vm)
    except WebSocketDisconnect:
        return
    except (FileNotFoundError, KeyError) as exc:
        await _send_ws_error(websocket, str(exc))
    except Exception as exc:
        await _send_ws_error(websocket, str(exc))
    finally:
        try:
            await websocket.close()
        except RuntimeError:
            pass


@app.get("/", include_in_schema=False)
def index():
    index_path = DIST_DIR / "index.html"
    if index_path.exists():
        return FileResponse(index_path)
    return HTMLResponse(
        """
        <h1>Ops Tool</h1>
        <p>Frontend assets are missing. Run <code>npm install</code> and
        <code>npm run build:web</code>, then restart <code>python3 run.py</code>.</p>
        """,
        status_code=503,
    )


@app.get("/{full_path:path}", include_in_schema=False)
def spa_fallback(full_path: str):
    if full_path.startswith(("api/", "ws/")):
        raise HTTPException(status_code=404, detail="not found")
    return index()

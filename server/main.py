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
import logging
import os
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Awaitable, Union
from typing_extensions import Annotated

from fastapi import FastAPI, HTTPException, Path as ApiPath, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware

from . import audit, config_store
from .api.audit_context import (
    client_ip as _client_ip,
    populate_ssh_audit_target as _populate_ssh_audit_target,
    set_audit_target as _set_audit_target,
)
from .api.dependencies import (
    public_config,
    request_user as _request_user,
    require_dev_user,
    require_site_access,
    visible_config,
)
from .api.middleware import AuthenticationAuditMiddleware
from .api.routers import auth, connections, files, users
from .api.tags import AUDIT, CONFIGS, HEALTH, OPENAPI_TAGS, SYSTEM
from .executor import StreamResult, stream_action, stream_service_shell, stream_vm_shell
from .health_checks import run_site_health_checks, run_vm_health_checks
from .models import (
    AuditLogEntry,
    CombinedConfigsResponse,
    ConfigSummary,
    HealthChecksResponse,
    ScriptsConfig,
    SiteConfig,
    SiteRenameRequest,
    UserActionVariableValues,
    VMConfig,
)
from .sftp_pool import close_idle_sftp_pool_connections, close_sftp_pool, close_sftp_pool_site, close_sftp_pool_vm
from .version import get_version_info


logger = logging.getLogger(__name__)
ROOT_DIR = Path(__file__).resolve().parent.parent
DIST_DIR = ROOT_DIR / "dist"
WEBSOCKET_SESSION_CHECK_SECONDS = 15
SFTP_POOL_REAPER_SECONDS = 15
DEFAULT_FRONTEND_ORIGINS = {
    "http://127.0.0.1:5173",
    "http://localhost:5173",
}
ALLOWED_FRONTEND_ORIGINS = DEFAULT_FRONTEND_ORIGINS | {
    origin.strip().rstrip("/")
    for origin in os.getenv("MAINTAIN_TOOL_ALLOWED_ORIGINS", "").split(",")
    if origin.strip()
}
_config_update_locks: dict[str, asyncio.Lock] = {}


@contextlib.asynccontextmanager
async def _lock_site_configs(*sites: str):
    keys = sorted({site.casefold() for site in sites})
    locks = [_config_update_locks.setdefault(key, asyncio.Lock()) for key in keys]
    for lock in locks:
        await lock.acquire()
    try:
        yield
    finally:
        for lock in reversed(locks):
            lock.release()


def _validate_vm_backend_auth(vm_name: str, vm: VMConfig) -> None:
    if not (vm.password and vm.password.strip()) and not (vm.key and vm.key.strip()):
        raise HTTPException(
            status_code=400,
            detail=f"VM '{vm_name}' must configure an SSH password or OpenSSH private key.",
        )


def _validate_config_vm_auth(config: SiteConfig) -> None:
    for vm_name, vm in config.vms.items():
        _validate_vm_backend_auth(vm_name, vm)


@contextlib.asynccontextmanager
async def lifespan(_app: FastAPI):
    config_store.ensure_config_dir()
    await audit.initialize()
    async def reap_idle_sftp_connections() -> None:
        while True:
            await asyncio.sleep(SFTP_POOL_REAPER_SECONDS)
            try:
                await asyncio.to_thread(close_idle_sftp_pool_connections)
            except Exception:
                logger.exception("Failed to reap idle SFTP connections.")

    reaper_task = asyncio.create_task(reap_idle_sftp_connections())
    try:
        yield
    finally:
        reaper_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await reaper_task
        close_sftp_pool()
        await audit.close()


app = FastAPI(
    title="Ops Tool",
    docs_url="/swagger",
    lifespan=lifespan,
    openapi_tags=OPENAPI_TAGS,
    swagger_ui_oauth2_redirect_url="/swagger/oauth2-redirect",
    swagger_ui_parameters={"withCredentials": True},
)

app.mount(
    "/assets",
    StaticFiles(directory=DIST_DIR / "assets", check_dir=False),
    name="assets",
)

OPENAPI_PUBLIC_PATHS = {
    "/login",
}
OPENAPI_SESSION_COOKIE_SCHEME = "SessionCookie"


def _openapi_with_session_cookie() -> dict:
    if app.openapi_schema is not None:
        return app.openapi_schema

    schema = _default_openapi()
    security_schemes = schema.setdefault("components", {}).setdefault("securitySchemes", {})
    security_schemes[OPENAPI_SESSION_COOKIE_SCHEME] = {
        "type": "apiKey",
        "in": "cookie",
        "name": audit.session_cookie_name(),
        "description": (
            "HttpOnly session cookie issued by POST /login. In Swagger UI, execute the login "
            "operation first; the browser stores and sends this cookie automatically."
        ),
    }

    for path, path_item in schema.get("paths", {}).items():
        if path in OPENAPI_PUBLIC_PATHS:
            continue
        for method in ("get", "put", "post", "delete", "options", "head", "patch", "trace"):
            operation = path_item.get(method)
            if not isinstance(operation, dict):
                continue
            operation["security"] = [{OPENAPI_SESSION_COOKIE_SCHEME: []}]
            operation.setdefault("responses", {}).setdefault(
                "401",
                {"description": "Missing, expired, revoked, or otherwise invalid session cookie"},
            )

    app.openapi_schema = schema
    return schema


_default_openapi = app.openapi
app.openapi = _openapi_with_session_cookie

app.add_middleware(AuthenticationAuditMiddleware)


app.add_middleware(
    CORSMiddleware,
    allow_origins=sorted(ALLOWED_FRONTEND_ORIGINS),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition", "Content-Length"],
)

app.include_router(connections.router)
app.include_router(files.router)
app.include_router(auth.router)
app.include_router(users.router)


async def _send_ws_error(websocket: WebSocket, message: str) -> None:
    with contextlib.suppress(RuntimeError, WebSocketDisconnect):
        await websocket.send_json({"type": "error", "message": message})


@app.get(
    "/api/health",
    summary="Health check",
    tags=[SYSTEM],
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
    "/api/audit/logs",
    response_model=list[AuditLogEntry],
    summary="List PostgreSQL operation audit logs",
    tags=[AUDIT],
)
async def get_audit_logs(
    request: Request,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
    ad_domain: Annotated[Union[str, None], Query(max_length=128)] = None,
    username: Annotated[Union[str, None], Query(max_length=256)] = None,
    file_path: Annotated[Union[str, None], Query(max_length=4000)] = None,
    resource_type: Annotated[Union[str, None], Query(max_length=100)] = None,
) -> list[AuditLogEntry]:
    require_dev_user(request)
    rows = await audit.list_operations(
        limit=limit,
        offset=offset,
        ad_domain=ad_domain.strip() if ad_domain else None,
        username=username.strip() if username else None,
        file_path=file_path.strip() if file_path else None,
        resource_type=resource_type.strip() if resource_type else None,
    )
    return [AuditLogEntry(**row) for row in rows]


@app.get("/api/mode", summary="Get the authenticated user's feature mode", tags=[SYSTEM])
def get_mode(request: Request) -> dict[str, object]:
    user = _request_user(request)
    return {"dev": user.is_dev, "mode": "dev" if user.is_dev else "standard"}


@app.get(
    "/api/version",
    summary="Get frontend and backend version hashes",
    tags=[SYSTEM],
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


@app.get(
    "/api/configs",
    response_model=list[ConfigSummary],
    summary="List config summaries",
    tags=[CONFIGS],
    responses={200: {"description": "Config summary list"}},
)
def list_configs(request: Request) -> list[ConfigSummary]:
    user = _request_user(request)
    return [summary for summary in config_store.list_configs() if user.can_access_site(summary.site)]


@app.get(
    "/api/configs/combined",
    response_model=CombinedConfigsResponse,
    summary="Get all config JSON as one combined document",
    tags=[CONFIGS],
    responses={200: {"description": "Combined configuration map"}},
)
def get_combined_configs(request: Request) -> CombinedConfigsResponse:
    user = _request_user(request)
    configs = config_store.load_all_configs()
    scripts = config_store.load_scripts()
    configs = {site: config for site, config in configs.items() if user.can_access_site(site)}
    if not user.is_dev:
        configs = {
            site: public_config(config, include_remote_details=user.can_remote_access(site))
            for site, config in configs.items()
        }
        scripts = ScriptsConfig()
    return CombinedConfigsResponse(configs=configs, scripts=scripts)


@app.get(
    "/api/configs/{site}",
    response_model=SiteConfig,
    summary="Get one site config",
    tags=[CONFIGS],
    responses={200: {"description": "Site config JSON"}},
)
def get_config(
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    request: Request,
) -> SiteConfig:
    _set_audit_target(request, resource_type="config", site=site, file_path=f"configs/sites/{site}.json")
    user = require_site_access(request, site)
    try:
        return visible_config(config_store.load_config(site), user)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.get(
    "/api/action-variable-values",
    response_model=list[UserActionVariableValues],
    summary="Get current user's saved action variable values",
    tags=[CONFIGS],
)
async def get_user_action_variable_values(request: Request) -> list[UserActionVariableValues]:
    user = _request_user(request)
    _set_audit_target(request, resource_type="action_variable_values")
    stored_values = await audit.list_user_action_variable_values(user.id)
    stored_by_target = {
        (item["site"], item["vm"], item["service"], item["action"]): item["variables"]
        for item in stored_values
    }
    response: list[UserActionVariableValues] = []

    for site in config_store.load_all_configs():
        if not user.can_access_site(site):
            continue
        async with _lock_site_configs(site):
            try:
                config = config_store.load_config(site)
            except FileNotFoundError:
                continue
            for vm_name, vm_config in config.vms.items():
                for service_name, service_config in vm_config.services.items():
                    for action_name, action_config in service_config.actions.items():
                        defaults = {} if isinstance(action_config, str) else dict(action_config.variables)
                        if not defaults:
                            continue
                        target = (site, vm_name, service_name, action_name)
                        personal_values = {**defaults, **stored_by_target.get(target, {})}
                        if stored_by_target.get(target) != personal_values:
                            await audit.save_user_action_variable_values(
                                user.id,
                                site,
                                vm_name,
                                service_name,
                                action_name,
                                personal_values,
                            )
                        response.append(
                            UserActionVariableValues(
                                site=site,
                                vm=vm_name,
                                service=service_name,
                                action=action_name,
                                variables=personal_values,
                            )
                        )

    return response


@app.get("/api/scripts", response_model=ScriptsConfig, summary="Get shared action scripts", tags=[CONFIGS])
def get_scripts(request: Request) -> ScriptsConfig:
    _set_audit_target(request, resource_type="script", file_path="configs/scripts.json")
    require_dev_user(request)
    try:
        return config_store.load_scripts()
    except config_store.ConfigStoreError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/scripts", response_model=ScriptsConfig, summary="Replace shared action scripts", tags=[CONFIGS])
def put_scripts(config: ScriptsConfig, request: Request) -> ScriptsConfig:
    _set_audit_target(request, resource_type="script", file_path="configs/scripts.json")
    require_dev_user(request)
    try:
        return config_store.save_scripts(config)
    except config_store.ConfigStoreError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post(
    "/api/configs/{site}/health-checks",
    response_model=HealthChecksResponse,
    summary="Run configured service health checks for one site",
    tags=[HEALTH],
    responses={200: {"description": "Service health check results"}},
)
async def run_health_checks(
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    request: Request,
) -> HealthChecksResponse:
    require_site_access(request, site)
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
    tags=[HEALTH],
)
async def run_vm_health_check(
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    vm: Annotated[str, ApiPath(min_length=1, description="VM name", examples=["vm-web-01"])],
    request: Request,
) -> HealthChecksResponse:
    require_site_access(request, site)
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
    tags=[CONFIGS],
    responses={200: {"description": "Saved site config"}},
)
async def put_config(
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    config: SiteConfig,
    request: Request,
) -> SiteConfig:
    _set_audit_target(request, resource_type="config", site=site, file_path=f"configs/sites/{site}.json")
    require_dev_user(request)
    require_site_access(request, site)
    if site != config.site:
        raise HTTPException(status_code=400, detail="path site must match config.site")
    _validate_config_vm_auth(config)
    async with _lock_site_configs(site):
        try:
            existing = config_store.load_config(site)
        except FileNotFoundError:
            existing = None
        try:
            saved = config_store.save_config(config)
        except config_store.ConfigStoreError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        removed_vms = [] if existing is None else [vm_name for vm_name in existing.vms if vm_name not in saved.vms]
        try:
            await audit.delete_vm_references(site, removed_vms)
        except Exception:
            if existing is not None:
                try:
                    config_store.save_config(existing)
                except Exception:
                    logger.exception("Failed to restore site config %s after VM reference cleanup failed.", site)
            raise

        connection_fields = ("ip", "user", "port", "password", "key", "putty_key")
        if existing is not None:
            for vm_name, old_vm in existing.vms.items():
                new_vm = saved.vms.get(vm_name)
                if new_vm is None or any(getattr(old_vm, field) != getattr(new_vm, field) for field in connection_fields):
                    close_sftp_pool_vm(site, vm_name)
        return saved


@app.post(
    "/api/configs/{site}/vms/{vm}",
    response_model=SiteConfig,
    summary="Create one VM in the latest site config",
    tags=[CONFIGS],
)
async def create_vm_config(
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    vm: Annotated[str, ApiPath(min_length=1, description="VM name")],
    vm_config: VMConfig,
    request: Request,
) -> SiteConfig:
    _set_audit_target(request, resource_type="config", site=site, vm=vm, file_path=f"configs/sites/{site}.json")
    require_dev_user(request)
    require_site_access(request, site)
    _validate_vm_backend_auth(vm, vm_config)
    async with _lock_site_configs(site):
        try:
            config = config_store.load_config(site)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        if vm in config.vms:
            raise HTTPException(status_code=409, detail=f"VM '{vm}' already exists.")
        return config_store.save_config(config.model_copy(update={"vms": {**config.vms, vm: vm_config}}))


@app.put(
    "/api/configs/{site}/vms/{vm}",
    response_model=SiteConfig,
    summary="Update one VM in the latest site config",
    tags=[CONFIGS],
)
async def update_vm_config(
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    vm: Annotated[str, ApiPath(min_length=1, description="VM name")],
    vm_config: VMConfig,
    request: Request,
) -> SiteConfig:
    _set_audit_target(request, resource_type="config", site=site, vm=vm, file_path=f"configs/sites/{site}.json")
    require_dev_user(request)
    require_site_access(request, site)
    _validate_vm_backend_auth(vm, vm_config)
    async with _lock_site_configs(site):
        try:
            config = config_store.load_config(site)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        old_vm = config.vms.get(vm)
        if old_vm is None:
            raise HTTPException(status_code=404, detail=f"VM '{vm}' does not exist.")
        updated_vm = vm_config.model_copy(update={"services": old_vm.services})
        saved = config_store.save_config(config.model_copy(update={"vms": {**config.vms, vm: updated_vm}}))
        connection_fields = ("ip", "user", "port", "password", "key", "putty_key")
        if any(getattr(old_vm, field) != getattr(updated_vm, field) for field in connection_fields):
            close_sftp_pool_vm(site, vm)
        return saved


@app.delete(
    "/api/configs/{site}/vms/{vm}",
    response_model=SiteConfig,
    summary="Delete one VM from the latest site config",
    tags=[CONFIGS],
)
async def delete_vm_config(
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    vm: Annotated[str, ApiPath(min_length=1, description="VM name")],
    request: Request,
) -> SiteConfig:
    _set_audit_target(request, resource_type="config", site=site, vm=vm, file_path=f"configs/sites/{site}.json")
    require_dev_user(request)
    require_site_access(request, site)
    async with _lock_site_configs(site):
        try:
            config = config_store.load_config(site)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        if vm not in config.vms:
            raise HTTPException(status_code=404, detail=f"VM '{vm}' does not exist.")
        vms = {name: value for name, value in config.vms.items() if name != vm}
        saved = config_store.save_config(config.model_copy(update={"vms": vms}))
        try:
            await audit.delete_vm_references(site, [vm])
        except Exception:
            try:
                config_store.save_config(config)
            except Exception:
                logger.exception("Failed to restore VM %s in site %s after reference cleanup failed.", vm, site)
            raise
        close_sftp_pool_vm(site, vm)
        return saved


@app.post(
    "/api/configs/{site}/rename",
    response_model=SiteConfig,
    summary="Rename one site config and its permission references",
    tags=[CONFIGS],
)
async def rename_config(
    site: Annotated[str, ApiPath(min_length=1, description="Current site name")],
    payload: SiteRenameRequest,
    request: Request,
) -> SiteConfig:
    new_site = payload.new_site.strip()
    _set_audit_target(
        request,
        resource_type="config",
        site=site,
        file_path=f"configs/sites/{site}.json",
        secondary_file_path=f"configs/sites/{new_site}.json",
    )
    require_dev_user(request)
    require_site_access(request, site)
    if new_site == site:
        return config_store.load_config(site)
    async with _lock_site_configs(site, new_site):
        try:
            renamed = config_store.rename_config(site, new_site)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except config_store.ConfigStoreError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        try:
            await audit.rename_site_references(site, new_site)
        except Exception:
            try:
                config_store.rename_config(new_site, site)
            except Exception:
                logger.exception("Failed to roll back site config rename from %s to %s.", new_site, site)
            raise

        close_sftp_pool_site(site)
        return renamed


@app.post(
    "/api/configs",
    response_model=SiteConfig,
    summary="Create a site config",
    tags=[CONFIGS],
    responses={200: {"description": "Created site config"}},
)
async def create_config(
    config: SiteConfig,
    request: Request,
) -> SiteConfig:
    _set_audit_target(
        request,
        resource_type="config",
        site=config.site,
        file_path=f"configs/sites/{config.site}.json",
    )
    user = require_dev_user(request)
    if not user.is_local_admin and not user.all_sites:
        raise HTTPException(status_code=403, detail="Creating sites requires all-sites access.")
    _validate_config_vm_auth(config)
    async with _lock_site_configs(config.site):
        try:
            return config_store.save_config(config)
        except config_store.ConfigStoreError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete(
    "/api/configs/{site}",
    summary="Delete a site config",
    tags=[CONFIGS],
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
async def delete_config(
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    request: Request,
) -> dict[str, str]:
    _set_audit_target(request, resource_type="config", site=site, file_path=f"configs/sites/{site}.json")
    require_dev_user(request)
    require_site_access(request, site)
    async with _lock_site_configs(site):
        try:
            deleted = config_store.load_config(site)
            config_store.delete_config(site)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        try:
            await audit.delete_site_references(site)
        except Exception:
            try:
                config_store.save_config(deleted)
            except Exception:
                logger.exception("Failed to restore site config %s after reference cleanup failed.", site)
            raise
        close_sftp_pool_site(site)
        return {"status": "deleted"}


class WebSocketSessionEnded(RuntimeError):
    pass


def _websocket_origin_allowed(websocket: WebSocket) -> bool:
    origin = websocket.headers.get("origin", "").rstrip("/")
    if not origin:
        return False
    if origin in ALLOWED_FRONTEND_ORIGINS:
        return True

    host = websocket.headers.get("host", "")
    if not host:
        return False
    forwarded_scheme = websocket.headers.get("x-forwarded-proto", "").split(",", 1)[0].strip()
    scheme = forwarded_scheme or ("https" if websocket.url.scheme == "wss" else "http")
    return origin == f"{scheme}://{host}".rstrip("/")


async def _authenticate_websocket(
    websocket: WebSocket,
    action: str,
    target: audit.AuditTarget,
    started_at: datetime,
) -> Union[tuple[audit.AuditUser, str], None]:
    if not _websocket_origin_allowed(websocket):
        await audit.record_operation(
            started_at=started_at,
            user=None,
            method="WEBSOCKET",
            path=websocket.url.path,
            route=websocket.url.path,
            status_code=403,
            success=False,
            client_ip=_client_ip(websocket),
            target=target,
            error_message="WebSocket origin is not allowed.",
        )
        await websocket.close(code=4403, reason="WebSocket origin is not allowed.")
        return None

    token = websocket.cookies.get(audit.session_cookie_name())
    user = await audit.get_session_user(token)
    if user is not None and token is not None:
        return user, token

    await audit.record_operation(
        started_at=started_at,
        user=None,
        method="WEBSOCKET",
        path=websocket.url.path,
        route=websocket.url.path,
        status_code=401,
        success=False,
        client_ip=_client_ip(websocket),
        target=target,
        error_message="Authentication required.",
    )
    await websocket.close(code=4401, reason="Authentication required.")
    return None


async def _authorize_websocket_site(
    websocket: WebSocket,
    user: audit.AuditUser,
    target: audit.AuditTarget,
    started_at: datetime,
    *,
    remote_access: bool,
) -> bool:
    site = target.site or ""
    allowed = user.can_remote_access(site) if remote_access else user.can_access_site(site)
    if allowed:
        return True
    message = (
        f"File browsing and standalone SSH are not enabled for site '{site}'."
        if remote_access
        else f"You do not have access to site '{site}'."
    )
    await audit.record_operation(
        started_at=started_at,
        user=user,
        method="WEBSOCKET",
        path=websocket.url.path,
        route=websocket.url.path,
        status_code=403,
        success=False,
        client_ip=_client_ip(websocket),
        target=target,
        error_message=message,
    )
    await websocket.close(code=4403, reason="Site access denied.")
    return False


async def _close_websocket(websocket: WebSocket) -> None:
    with contextlib.suppress(RuntimeError, WebSocketDisconnect):
        await websocket.close()


async def _run_websocket_with_session_guard(
    websocket: WebSocket,
    token: str,
    stop_event: threading.Event,
    operation: Awaitable[StreamResult],
) -> StreamResult:
    operation_task = asyncio.create_task(operation)

    async def watch_session() -> None:
        while True:
            await asyncio.sleep(WEBSOCKET_SESSION_CHECK_SECONDS)
            if await audit.get_session_user(token) is None:
                return

    session_task = asyncio.create_task(watch_session())

    async def stop_operation(close_code: int, reason: str) -> None:
        stop_event.set()
        with contextlib.suppress(RuntimeError, WebSocketDisconnect):
            await websocket.close(code=close_code, reason=reason)
        try:
            await asyncio.wait_for(operation_task, timeout=5)
        except (Exception, asyncio.CancelledError):
            if not operation_task.done():
                operation_task.cancel()
            await asyncio.gather(operation_task, return_exceptions=True)

    try:
        done, _pending = await asyncio.wait(
            {operation_task, session_task},
            return_when=asyncio.FIRST_COMPLETED,
        )
        if operation_task in done:
            return await operation_task

        session_error = session_task.exception()
        if session_error is not None:
            await stop_operation(1011, "Session validation failed.")
            raise session_error

        await _send_ws_error(websocket, "Your session has expired. Sign in again.")
        await stop_operation(4401, "Session expired.")
        raise WebSocketSessionEnded("Session expired or was revoked.")
    finally:
        session_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await session_task


@app.websocket("/ws/execute/{site}/{vm}/{service}/{action}")
async def execute_ws(websocket: WebSocket, site: str, vm: str, service: str, action: str) -> None:
    started_monotonic = time.monotonic()
    operation_started_at = datetime.now(timezone.utc)
    audit_target = audit.AuditTarget(
        resource_type="action",
        site=site,
        vm=vm,
        service=service,
        target_action=action,
    )
    _populate_ssh_audit_target(audit_target)
    authenticated = await _authenticate_websocket(
        websocket,
        "websocket.execute",
        audit_target,
        operation_started_at,
    )
    if authenticated is None:
        return
    user, session_token = authenticated
    if not await _authorize_websocket_site(
        websocket,
        user,
        audit_target,
        operation_started_at,
        remote_access=False,
    ):
        return

    status_code = 200
    success = True
    error_message = None
    await websocket.accept()
    try:
        raw_variables = websocket.query_params.get("variables", "{}")
        variables = json.loads(raw_variables)
        if not isinstance(variables, dict):
            variables = {}
        normalized_variables = {str(k): str(v) for k, v in variables.items()}
        audit_target.variable_names = sorted(f"{key}={value}" for key, value in normalized_variables.items())
        stop_event = threading.Event()
        result = await _run_websocket_with_session_guard(
            websocket,
            session_token,
            stop_event,
            stream_action(
                websocket,
                site,
                vm,
                service,
                action,
                normalized_variables,
                reveal_command=user.is_dev,
                stop_event=stop_event,
            ),
        )
        async with _lock_site_configs(site):
            try:
                current_config = config_store.load_config(site)
            except FileNotFoundError:
                current_config = None
            current_vm = current_config.vms.get(vm) if current_config is not None else None
            current_service = current_vm.services.get(service) if current_vm is not None else None
            if current_service is not None and action in current_service.actions:
                await audit.save_user_action_variable_values(
                    user.id,
                    site,
                    vm,
                    service,
                    action,
                    normalized_variables,
                )
        audit_target.exit_code = result.exit_code
        audit_target.client_disconnected = result.client_disconnected
        if result.client_disconnected or result.user_cancelled:
            status_code = 200
            success = True
            error_message = None
        elif not result.success:
            status_code = 500
            success = False
            error_message = result.error or "Remote action failed."
    except WebSocketSessionEnded as exc:
        status_code = 401
        success = False
        error_message = str(exc)
    except WebSocketDisconnect:
        status_code = 200
        success = True
        error_message = None
    except json.JSONDecodeError as exc:
        status_code = 400
        success = False
        error_message = f"Invalid variables JSON: {exc}"
        await _send_ws_error(websocket, error_message)
    except (FileNotFoundError, KeyError) as exc:
        status_code = 404
        success = False
        error_message = str(exc)
        await _send_ws_error(websocket, error_message)
    except Exception as exc:
        status_code = 500
        success = False
        error_message = str(exc)
        await _send_ws_error(websocket, error_message)
    finally:
        await _close_websocket(websocket)
        await audit.record_operation(
            started_at=operation_started_at,
            user=user,
            method="WEBSOCKET",
            path=websocket.url.path,
            route="/ws/execute/{site}/{vm}/{service}/{action}",
            status_code=status_code,
            success=success,
            client_ip=_client_ip(websocket),
            duration_ms=round((time.monotonic() - started_monotonic) * 1000),
            target=audit_target,
            error_message=error_message,
        )


@app.websocket("/ws/shell/{site}/{vm}/{service}")
async def shell_ws(websocket: WebSocket, site: str, vm: str, service: str) -> None:
    started_monotonic = time.monotonic()
    operation_started_at = datetime.now(timezone.utc)
    audit_target = audit.AuditTarget(resource_type="shell", site=site, vm=vm, service=service)
    _populate_ssh_audit_target(audit_target)
    authenticated = await _authenticate_websocket(
        websocket,
        "websocket.service_shell",
        audit_target,
        operation_started_at,
    )
    if authenticated is None:
        return
    user, session_token = authenticated
    if not await _authorize_websocket_site(
        websocket,
        user,
        audit_target,
        operation_started_at,
        remote_access=True,
    ):
        return

    status_code = 200
    success = True
    error_message = None
    await websocket.accept()
    try:
        stop_event = threading.Event()
        result = await _run_websocket_with_session_guard(
            websocket,
            session_token,
            stop_event,
            stream_service_shell(websocket, site, vm, service, stop_event=stop_event),
        )
        audit_target.client_disconnected = result.client_disconnected
        if result.client_disconnected:
            status_code = 499
            success = False
            error_message = "Client disconnected from the remote shell."
        elif not result.success:
            status_code = 500
            success = False
            error_message = result.error or "Remote shell failed."
    except WebSocketSessionEnded as exc:
        status_code = 401
        success = False
        error_message = str(exc)
    except WebSocketDisconnect:
        status_code = 499
        success = False
        error_message = "Client disconnected."
    except (FileNotFoundError, KeyError) as exc:
        status_code = 404
        success = False
        error_message = str(exc)
        await _send_ws_error(websocket, error_message)
    except Exception as exc:
        status_code = 500
        success = False
        error_message = str(exc)
        await _send_ws_error(websocket, error_message)
    finally:
        await _close_websocket(websocket)
        await audit.record_operation(
            started_at=operation_started_at,
            user=user,
            method="WEBSOCKET",
            path=websocket.url.path,
            route="/ws/shell/{site}/{vm}/{service}",
            status_code=status_code,
            success=success,
            client_ip=_client_ip(websocket),
            duration_ms=round((time.monotonic() - started_monotonic) * 1000),
            target=audit_target,
            error_message=error_message,
        )


@app.websocket("/ws/shell/{site}/{vm}")
async def vm_shell_ws(websocket: WebSocket, site: str, vm: str) -> None:
    started_monotonic = time.monotonic()
    operation_started_at = datetime.now(timezone.utc)
    audit_target = audit.AuditTarget(resource_type="shell", site=site, vm=vm)
    _populate_ssh_audit_target(audit_target)
    authenticated = await _authenticate_websocket(
        websocket,
        "websocket.vm_shell",
        audit_target,
        operation_started_at,
    )
    if authenticated is None:
        return
    user, session_token = authenticated
    if not await _authorize_websocket_site(
        websocket,
        user,
        audit_target,
        operation_started_at,
        remote_access=True,
    ):
        return

    status_code = 200
    success = True
    error_message = None
    await websocket.accept()
    try:
        stop_event = threading.Event()
        result = await _run_websocket_with_session_guard(
            websocket,
            session_token,
            stop_event,
            stream_vm_shell(websocket, site, vm, stop_event=stop_event),
        )
        audit_target.client_disconnected = result.client_disconnected
        if result.client_disconnected:
            status_code = 499
            success = False
            error_message = "Client disconnected from the remote shell."
        elif not result.success:
            status_code = 500
            success = False
            error_message = result.error or "Remote shell failed."
    except WebSocketSessionEnded as exc:
        status_code = 401
        success = False
        error_message = str(exc)
    except WebSocketDisconnect:
        status_code = 499
        success = False
        error_message = "Client disconnected."
    except (FileNotFoundError, KeyError) as exc:
        status_code = 404
        success = False
        error_message = str(exc)
        await _send_ws_error(websocket, error_message)
    except Exception as exc:
        status_code = 500
        success = False
        error_message = str(exc)
        await _send_ws_error(websocket, error_message)
    finally:
        await _close_websocket(websocket)
        await audit.record_operation(
            started_at=operation_started_at,
            user=user,
            method="WEBSOCKET",
            path=websocket.url.path,
            route="/ws/shell/{site}/{vm}",
            status_code=status_code,
            success=success,
            client_ip=_client_ip(websocket),
            duration_ms=round((time.monotonic() - started_monotonic) * 1000),
            target=audit_target,
            error_message=error_message,
        )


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

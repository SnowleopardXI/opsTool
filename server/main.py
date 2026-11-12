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

from .api.session_auth import session_token, websocket_token_protocol
from fastapi import Depends, FastAPI, HTTPException, Path as ApiPath, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware

from . import audit, config_store, oss_jobs, oss_pool
from .api.audit_context import (
    client_ip as _client_ip,
    populate_ssh_audit_target as _populate_ssh_audit_target,
    set_audit_target as _set_audit_target,
)
from .api.dependencies import (
    enforce_read_only,
    public_config,
    request_user as _request_user,
    require_dev_user,
    require_site_access,
    visible_config,
)
from .api.middleware import AuthenticationAuditMiddleware
from .api.routers import announcements, auth, connections, files, users, keys, oss
from .api.tags import AUDIT, CONFIGS, HEALTH, OPENAPI_TAGS, SYSTEM
from .executor import StreamResult, stream_action, stream_service_shell, stream_vm_shell
from .health_checks import run_site_health_checks, run_vm_health_checks
from .models import (
    ActionConfig,
    ActionRenameRequest,
    AuditLogEntry,
    CombinedConfigsResponse,
    ConfigSummary,
    ConsoleStateResponse,
    HealthChecksResponse,
    ScriptsConfig,
    ServiceConfig,
    ServiceRenameRequest,
    SiteConfig,
    SiteRenameRequest,
    SiteTagColorUpdateRequest,
    SiteTagUpdateRequest,
    SiteLinksUpdateRequest,
    OssInstanceConfig,
    OssInstanceInfo,
    OssInstanceUpdate,
    TagColorRequest,
    TagCreateRequest,
    TagInfo,
    TagNameRequest,
    TagRenameRequest,
    UserActionVariableValues,
    VMConfig,
    VMRenameRequest,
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
_config_catalog_lock = asyncio.Lock()


@contextlib.asynccontextmanager
async def _lock_site_configs(*sites: str):
    keys = sorted({site.casefold() for site in sites})
    locks = [_config_update_locks.setdefault(key, asyncio.Lock()) for key in keys]
    acquired: list[asyncio.Lock] = []
    await _config_catalog_lock.acquire()
    try:
        for lock in locks:
            await lock.acquire()
            acquired.append(lock)
        yield
    finally:
        for lock in reversed(acquired):
            lock.release()
        _config_catalog_lock.release()


def _validate_vm_backend_auth(vm_name: str, vm: VMConfig) -> None:
    for field in ("key", "putty_key"):
        if getattr(vm, field) and not getattr(vm, f"{field}_ref"):
            raise HTTPException(status_code=400, detail="Select an existing global key; inline VM keys are not allowed.")
    try:
        values = vm.model_dump(exclude_none=True)
        config_store._resolve_site_keys({"vms": {vm_name: values}})
        vm.key = values.get("key")
        vm.putty_key = values.get("putty_key")
    except config_store.ConfigStoreError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not (vm.password and vm.password.strip()) and not (vm.key and vm.key.strip()):
        raise HTTPException(
            status_code=400,
            detail=f"VM '{vm_name}' must configure an SSH password or OpenSSH private key.",
        )


def _validate_resource_name(name: str, resource: str) -> str:
    normalized = name.strip()
    if name != normalized or not normalized or "/" in normalized or normalized in {".", ".."}:
        raise HTTPException(
            status_code=400,
            detail=f"{resource} name cannot have surrounding whitespace and must be a non-empty URL path segment other than '.' or '..'.",
        )
    return name


def _validate_config_vm_auth(config: SiteConfig) -> None:
    for vm_name, vm in config.vms.items():
        _validate_resource_name(vm_name, "VM")
        _validate_vm_backend_auth(vm_name, vm)
        _validate_vm_nested_resource_names(vm)


def _validate_vm_jump_hosts(configs: dict[str, SiteConfig], changed_sites: set[str]) -> None:
    for site, config in configs.items():
        for vm_name, vm in config.vms.items():
            if not vm.jump_vm:
                continue
            jump_site = vm.jump_site or site
            if site not in changed_sites and jump_site not in changed_sites:
                continue
            if jump_site == site and vm.jump_vm == vm_name:
                raise HTTPException(status_code=400, detail=f"VM '{site}/{vm_name}' cannot use itself as an SSH jump VM.")
            jump_config = configs.get(jump_site)
            if jump_config is None:
                raise HTTPException(
                    status_code=400,
                    detail=f"SSH jump site '{jump_site}' does not exist.",
                )
            jump_vm = jump_config.vms.get(vm.jump_vm)
            if jump_vm is None:
                raise HTTPException(
                    status_code=400,
                    detail=f"SSH jump VM '{jump_site}/{vm.jump_vm}' does not exist.",
                )
            if jump_vm.jump_vm:
                raise HTTPException(
                    status_code=400,
                    detail=f"SSH jump VM '{jump_site}/{vm.jump_vm}' must be directly reachable.",
                )


def _require_jump_site_access(
    request: Request,
    site: str,
    vms: dict[str, VMConfig],
    existing_vms: Optional[dict[str, VMConfig]] = None,
) -> None:
    user = _request_user(request)
    inaccessible_sites = sorted({
        vm.jump_site
        for vm_name, vm in vms.items()
        if vm.jump_vm
        and vm.jump_site
        and vm.jump_site != site
        and (
            existing_vms is None
            or existing_vms.get(vm_name) is None
            or (
                existing_vms[vm_name].jump_site or site,
                existing_vms[vm_name].jump_vm,
            ) != (vm.jump_site, vm.jump_vm)
        )
        and (
            not user.can_access_site(vm.jump_site)
            or not user.can_remote_access(vm.jump_site)
        )
    })
    if inaccessible_sites:
        raise HTTPException(
            status_code=403,
            detail="Configuring a cross-site SSH jump VM requires site access and remote-access permission for every referenced jump site.",
        )


def _rename_jump_vm_references(
    configs: dict[str, SiteConfig],
    jump_site: str,
    old_vm: str,
    new_vm: str,
) -> dict[str, SiteConfig]:
    updated: dict[str, SiteConfig] = {}
    for site, config in configs.items():
        vms = {
            vm_name: (
                vm.model_copy(update={"jump_vm": new_vm})
                if vm.jump_vm == old_vm and (vm.jump_site or site) == jump_site
                else vm
            )
            for vm_name, vm in config.vms.items()
        }
        updated[site] = config.model_copy(update={"vms": vms}) if vms != config.vms else config
    return updated


def _rename_jump_site_references(
    configs: dict[str, SiteConfig],
    old_site: str,
    new_site: str,
) -> dict[str, SiteConfig]:
    updated: dict[str, SiteConfig] = {}
    for site, config in configs.items():
        vms = {
            vm_name: (
                vm.model_copy(update={"jump_site": new_site})
                if vm.jump_site == old_site
                else vm
            )
            for vm_name, vm in config.vms.items()
        }
        updated[site] = config.model_copy(update={"vms": vms}) if vms != config.vms else config
    return updated


def _close_sftp_vm_dependencies(site: str, vm_names: set[str], *configs: SiteConfig) -> None:
    affected = {(site, vm_name) for vm_name in vm_names}
    for config in configs:
        affected.update(
            (config.site, vm_name)
            for vm_name, vm in config.vms.items()
            if (vm.jump_site or config.site) == site and vm.jump_vm in vm_names
        )
    for affected_site, vm_name in sorted(affected):
        close_sftp_pool_vm(affected_site, vm_name)


def _validate_service_action_names(service: ServiceConfig) -> None:
    for action_name in service.actions:
        _validate_resource_name(action_name, "Action")


def _validate_vm_nested_resource_names(vm: VMConfig) -> None:
    for service_name, service in vm.services.items():
        _validate_resource_name(service_name, "Service")
        _validate_service_action_names(service)


def _visible_combined_configs(
    user: audit.AuditUser,
    configs: dict[str, SiteConfig],
    scripts: ScriptsConfig,
) -> CombinedConfigsResponse:
    visible = {site: config for site, config in configs.items() if user.can_navigate_site(site)}
    if not user.is_dev:
        visible = {
            site: visible_config(config, user)
            for site, config in visible.items()
        }
        scripts = ScriptsConfig()
    colors = config_store.load_tag_colors()
    visible_tags = {config.tag for config in visible.values()}
    counts: dict[str, int] = {}
    for config in visible.values():
        if config.tag:
            counts[config.tag] = counts.get(config.tag, 0) + 1
    names = (set(colors) | set(counts)) if user.is_dev else set(counts)
    return CombinedConfigsResponse(
        configs=visible,
        scripts=scripts,
        tag_colors={tag: color for tag, color in colors.items() if tag in visible_tags and color},
        tags=[TagInfo(name=tag, color=colors.get(tag, ""), site_count=counts.get(tag, 0))
              for tag in sorted(names)],
    )


async def _collect_user_action_variable_values(
    user: audit.AuditUser,
    configs: dict[str, SiteConfig],
) -> list[UserActionVariableValues]:
    stored_values = await audit.list_user_action_variable_values(user.id)
    stored_by_target = {
        (str(item["site"]).casefold(), item["vm"], item["service"], item["action"]): item["variables"]
        for item in stored_values
    }
    response: list[UserActionVariableValues] = []
    for site, config in configs.items():
        if not user.can_access_site(site):
            continue
        for vm_name, vm_config in config.vms.items():
            for service_name, service_config in vm_config.services.items():
                for action_name, action_config in service_config.actions.items():
                    defaults = {} if isinstance(action_config, str) else dict(action_config.variables)
                    if not defaults:
                        continue
                    target = (site.casefold(), vm_name, service_name, action_name)
                    stored = stored_by_target.get(target, {})
                    personal_values = {
                        name: stored.get(name, default_value)
                        for name, default_value in defaults.items()
                    }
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


@contextlib.asynccontextmanager
async def lifespan(_app: FastAPI):
    config_store.ensure_config_dir()
    await audit.initialize()
    async def reap_idle_sftp_connections() -> None:
        while True:
            await asyncio.sleep(SFTP_POOL_REAPER_SECONDS)
            try:
                await asyncio.to_thread(close_idle_sftp_pool_connections)
                await asyncio.to_thread(oss_pool.close_idle_clients)
                await asyncio.to_thread(oss_jobs.store.reap)
            except Exception:
                logger.exception("Failed to reap idle connections or expired OSS tasks.")

    reaper_task = asyncio.create_task(reap_idle_sftp_connections())
    try:
        yield
    finally:
        reaper_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await reaper_task
        await oss_jobs.store.close()
        close_sftp_pool()
        oss_pool.close_clients()
        await audit.close()


app = FastAPI(
    dependencies=[Depends(enforce_read_only)],
    title="Ops Tool",
    docs_url="/swagger",
    lifespan=lifespan,
    openapi_tags=OPENAPI_TAGS,
    swagger_ui_oauth2_redirect_url="/swagger/oauth2-redirect",
    swagger_ui_parameters={"withCredentials": False},
)

app.mount(
    "/assets",
    StaticFiles(directory=DIST_DIR / "assets", check_dir=False),
    name="assets",
)

OPENAPI_PUBLIC_PATHS = {
    "/login",
}
OPENAPI_BEARER_SCHEME = "SessionBearer"


def _openapi_with_bearer() -> dict:
    if app.openapi_schema is not None:
        return app.openapi_schema

    schema = _default_openapi()
    security_schemes = schema.setdefault("components", {}).setdefault("securitySchemes", {})
    security_schemes[OPENAPI_BEARER_SCHEME] = {
        "type": "http",
        "scheme": "bearer",
        "description": "Session token issued by POST /login. Enter access_token in Authorize.",
    }

    for path, path_item in schema.get("paths", {}).items():
        if path in OPENAPI_PUBLIC_PATHS:
            continue
        for method in ("get", "put", "post", "delete", "options", "head", "patch", "trace"):
            operation = path_item.get(method)
            if not isinstance(operation, dict):
                continue
            operation["security"] = [{OPENAPI_BEARER_SCHEME: []}]
            operation.setdefault("responses", {}).setdefault(
                "401",
                {"description": "Missing, expired, revoked, or otherwise invalid session token"},
            )

    app.openapi_schema = schema
    return schema


_default_openapi = app.openapi
app.openapi = _openapi_with_bearer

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
app.include_router(keys.router)
app.include_router(oss.router)
app.include_router(announcements.router)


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
    return [summary if user.can_access_site(summary.site) else summary.model_copy(update={"vm_count": 0, "service_count": 0, "action_count": 0})
            for summary in config_store.list_configs() if user.can_navigate_site(summary.site)]


@app.get(
    "/api/configs/combined",
    response_model=CombinedConfigsResponse,
    summary="Get all config JSON as one combined document",
    tags=[CONFIGS],
    responses={200: {"description": "Combined configuration map"}},
)
async def get_combined_configs(request: Request) -> CombinedConfigsResponse:
    user = _request_user(request)
    async with _lock_site_configs():
        return _visible_combined_configs(
            user,
            config_store.load_all_configs(),
            config_store.load_scripts(),
        )


@app.get(
    "/api/configs/console-state",
    response_model=ConsoleStateResponse,
    summary="Get one consistent console configuration and action-value snapshot",
    tags=[CONFIGS],
)
async def get_console_state(request: Request) -> ConsoleStateResponse:
    user = _request_user(request)
    _set_audit_target(request, resource_type="config")
    async with _lock_site_configs():
        configs = config_store.load_all_configs()
        return ConsoleStateResponse(
            combined=_visible_combined_configs(user, configs, config_store.load_scripts()),
            action_variable_values=await _collect_user_action_variable_values(user, configs),
        )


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
    user = _request_user(request)
    if not user.can_navigate_site(site):
        raise HTTPException(status_code=403, detail="Site access denied.")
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
    async with _lock_site_configs():
        return await _collect_user_action_variable_values(user, config_store.load_all_configs())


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
            configs = config_store.load_all_configs()
            existing = configs.get(site)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        if existing is None:
            raise HTTPException(status_code=404, detail=f"config for site '{site}' does not exist")
        _require_jump_site_access(request, site, config.vms, existing.vms)
        configs[site] = config
        _validate_vm_jump_hosts(configs, {site})
        try:
            saved = config_store.save_config(config)
        except config_store.ConfigStoreError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        removed_vms: list[str] = []
        removed_services: list[tuple[str, str]] = []
        removed_actions: list[tuple[str, str, str]] = []
        removed_vms = [vm_name for vm_name in existing.vms if vm_name not in saved.vms]
        for vm_name in existing.vms.keys() & saved.vms.keys():
            old_services = existing.vms[vm_name].services
            new_services = saved.vms[vm_name].services
            removed_services.extend(
                (vm_name, service_name)
                for service_name in old_services
                if service_name not in new_services
            )
            for service_name in old_services.keys() & new_services.keys():
                removed_actions.extend(
                    (vm_name, service_name, action_name)
                    for action_name in old_services[service_name].actions
                    if action_name not in new_services[service_name].actions
                )
        try:
            await audit.delete_config_resource_references(
                site,
                removed_vms,
                removed_services,
                removed_actions,
            )
        except BaseException:
            try:
                config_store.save_config(existing)
            except Exception:
                logger.exception("Failed to restore site config %s after VM reference cleanup failed.", site)
            raise

        connection_fields = ("ip", "user", "port", "password", "key", "putty_key", "key_ref", "putty_key_ref", "jump_site", "jump_vm")
        changed_vms: set[str] = set()
        for vm_name, old_vm in existing.vms.items():
            new_vm = saved.vms.get(vm_name)
            if new_vm is None or any(getattr(old_vm, field) != getattr(new_vm, field) for field in connection_fields):
                changed_vms.add(vm_name)
        _close_sftp_vm_dependencies(site, changed_vms, *configs.values(), existing)
        if existing.oss_instances != saved.oss_instances:
            oss_jobs.store.stop(site=site)
            await asyncio.to_thread(oss_pool.close_clients, site=site)
        return saved


@app.put("/api/configs/{site}/oss/{instance}", response_model=OssInstanceInfo, tags=[CONFIGS])
async def save_oss_instance(site: str, instance: str, payload: OssInstanceUpdate, request: Request) -> OssInstanceInfo:
    require_dev_user(request)
    require_site_access(request, site)
    _validate_resource_name(instance, "OSS instance")
    if len(instance) > 100 or "\\" in instance:
        raise HTTPException(status_code=400, detail="Invalid OSS instance name.")
    _set_audit_target(request, resource_type="oss", site=site, target_action=instance)
    async with _lock_site_configs(site):
        try:
            config = config_store.load_config(site)
            previous = config.oss_instances.get(instance)
            access_key = payload.access_key or (previous.access_key if previous else "")
            secret_key = payload.secret_key or (previous.secret_key if previous else "")
            if not access_key.strip() or not secret_key:
                raise HTTPException(status_code=400, detail="Access key and secret key are required for a new instance.")
            if previous is None and len(config.oss_instances) >= 100:
                raise HTTPException(status_code=400, detail="A site can contain at most 100 OSS instances.")
            value = OssInstanceConfig(**{
                **payload.model_dump(), "access_key": access_key, "secret_key": secret_key,
            })
            updated = {**config.oss_instances, instance: value}
            config_store.save_config(config.model_copy(update={"oss_instances": updated}))
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail="Site not found.") from exc
        except config_store.ConfigStoreError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    oss_jobs.store.stop(site=site, instance=instance)
    await asyncio.to_thread(oss_pool.close_clients, site=site, instance=instance)
    return OssInstanceInfo(**value.model_dump())


@app.delete("/api/configs/{site}/oss/{instance}", tags=[CONFIGS])
async def delete_oss_instance(site: str, instance: str, request: Request) -> dict:
    require_dev_user(request)
    require_site_access(request, site)
    _set_audit_target(request, resource_type="oss", site=site, target_action=instance)
    async with _lock_site_configs(site):
        try:
            config = config_store.load_config(site)
            if instance not in config.oss_instances:
                raise HTTPException(status_code=404, detail="OSS instance not found.")
            updated = {name: value for name, value in config.oss_instances.items() if name != instance}
            config_store.save_config(config.model_copy(update={"oss_instances": updated}))
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail="Site not found.") from exc
        except config_store.ConfigStoreError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    oss_jobs.store.stop(site=site, instance=instance)
    await asyncio.to_thread(oss_pool.close_clients, site=site, instance=instance)
    return {"deleted": instance}


@app.put("/api/configs/{site}/links", response_model=SiteLinksUpdateRequest, tags=[CONFIGS])
async def update_site_links(site: str, payload: SiteLinksUpdateRequest, request: Request) -> SiteLinksUpdateRequest:
    _set_audit_target(request, resource_type="config", site=site, file_path=f"configs/sites/{site}.json")
    require_dev_user(request)
    require_site_access(request, site)
    async with _lock_site_configs(site):
        try:
            config = config_store.load_config(site)
            config_store.save_config(config.model_copy(update={"link_groups": payload.link_groups}))
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except config_store.ConfigStoreError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    return payload


@app.put(
    "/api/configs/{site}/tag",
    response_model=SiteConfig,
    summary="Update one site category tag",
    tags=[CONFIGS],
)
async def update_site_tag(
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    payload: SiteTagUpdateRequest,
    request: Request,
) -> SiteConfig:
    _set_audit_target(request, resource_type="config", site=site, file_path=f"configs/sites/{site}.json")
    require_dev_user(request)
    require_site_access(request, site)
    async with _lock_site_configs(site):
        try:
            config = config_store.load_config(site)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        try:
            return config_store.save_config(config.model_copy(update={"tag": payload.tag}))
        except config_store.ConfigStoreError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put(
    "/api/configs/{site}/tag-color",
    response_model=dict[str, str],
    summary="Set the shared color for a site's category tag",
    tags=[CONFIGS],
)
async def update_site_tag_color(
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    payload: SiteTagColorUpdateRequest,
    request: Request,
) -> dict[str, str]:
    _set_audit_target(request, resource_type="config", site=site, file_path="configs/tag-colors.json")
    require_dev_user(request)
    require_site_access(request, site)
    async with _lock_site_configs(site):
        try:
            config = config_store.load_config(site)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        if not config.tag:
            raise HTTPException(status_code=400, detail="Set a site tag before configuring its color.")
        try:
            config_store.save_tag_color(config.tag, payload.color)
            return {"tag": config.tag, "color": payload.color}
        except config_store.ConfigStoreError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/configs/tags", response_model=TagInfo, status_code=201, tags=[CONFIGS])
async def create_tag(payload: TagCreateRequest, request: Request) -> TagInfo:
    _set_audit_target(request, resource_type="config", file_path="configs/tag-colors.json")
    require_dev_user(request)
    async with _lock_site_configs():
        configs = config_store.load_all_configs()
        if any(config.tag == payload.tag for config in configs.values()):
            raise HTTPException(status_code=409, detail=f"tag '{payload.tag}' already exists")
        try:
            config_store.create_tag(payload.tag, payload.color)
        except config_store.ConfigAlreadyExistsError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except config_store.ConfigStoreError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    return TagInfo(name=payload.tag, color=payload.color)


@app.post("/api/configs/tags/rename", response_model=TagInfo, tags=[CONFIGS])
async def rename_tag(payload: TagRenameRequest, request: Request) -> TagInfo:
    _set_audit_target(request, resource_type="config", file_path="configs/tag-colors.json")
    require_dev_user(request)
    async with _lock_site_configs():
        configs = config_store.load_all_configs()
        colors = config_store.load_tag_colors()
        if payload.tag not in colors and not any(cfg.tag == payload.tag for cfg in configs.values()):
            raise HTTPException(status_code=404, detail=f"tag '{payload.tag}' does not exist")
        if payload.new_tag == payload.tag:
            raise HTTPException(status_code=400, detail="new tag name must differ")
        if payload.new_tag in colors or any(cfg.tag == payload.new_tag for cfg in configs.values()):
            raise HTTPException(status_code=409, detail=f"tag '{payload.new_tag}' already exists")
        affected = [cfg for cfg in configs.values() if cfg.tag == payload.tag]
        saved: list[SiteConfig] = []
        try:
            for config in affected:
                config_store.save_config(config.model_copy(update={"tag": payload.new_tag}))
                saved.append(config)
            config_store.rename_tag_color(payload.tag, payload.new_tag)
        except BaseException as exc:
            for config in reversed(saved):
                try:
                    config_store.save_config(config)
                except Exception:
                    logger.exception("Failed to restore site %s after TAG rename failed", config.site)
            if isinstance(exc, config_store.ConfigAlreadyExistsError):
                raise HTTPException(status_code=409, detail=str(exc)) from exc
            raise
        return TagInfo(name=payload.new_tag, color=colors.get(payload.tag, ""), site_count=len(affected))


@app.post("/api/configs/tags/delete", tags=[CONFIGS])
async def delete_tag(payload: TagNameRequest, request: Request) -> dict[str, str]:
    _set_audit_target(request, resource_type="config", file_path="configs/tag-colors.json")
    require_dev_user(request)
    async with _lock_site_configs():
        if any(cfg.tag == payload.tag for cfg in config_store.load_all_configs().values()):
            raise HTTPException(status_code=409, detail="TAG is in use by sites and cannot be deleted.")
        if payload.tag not in config_store.load_tag_colors():
            raise HTTPException(status_code=404, detail=f"tag '{payload.tag}' does not exist")
        try:
            config_store.delete_tag_color(payload.tag)
        except config_store.ConfigStoreError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        return {"status": "deleted"}


@app.put("/api/configs/tags/color", response_model=TagInfo, tags=[CONFIGS])
async def update_tag_color(payload: TagColorRequest, request: Request) -> TagInfo:
    _set_audit_target(request, resource_type="config", file_path="configs/tag-colors.json")
    require_dev_user(request)
    async with _lock_site_configs():
        configs = config_store.load_all_configs()
        count = sum(cfg.tag == payload.tag for cfg in configs.values())
        if not count and payload.tag not in config_store.load_tag_colors():
            raise HTTPException(status_code=404, detail=f"tag '{payload.tag}' does not exist")
        try:
            config_store.save_tag_color(payload.tag, payload.color)
        except config_store.ConfigStoreError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return TagInfo(name=payload.tag, color=payload.color, site_count=count)


@app.post(
    "/api/configs/{site}/vms/{vm}",
    response_model=SiteConfig,
    status_code=201,
    summary="Create one VM in the latest site config",
    tags=[CONFIGS],
)
async def create_vm_config(
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    vm: Annotated[str, ApiPath(min_length=1, description="VM name")],
    vm_config: VMConfig,
    request: Request,
) -> SiteConfig:
    vm = _validate_resource_name(vm, "VM")
    _set_audit_target(request, resource_type="config", site=site, vm=vm, file_path=f"configs/sites/{site}.json")
    require_dev_user(request)
    require_site_access(request, site)
    _validate_vm_backend_auth(vm, vm_config)
    _validate_vm_nested_resource_names(vm_config)
    _require_jump_site_access(request, site, {vm: vm_config})
    async with _lock_site_configs(site):
        try:
            configs = config_store.load_all_configs()
            config = configs.get(site)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        if config is None:
            raise HTTPException(status_code=404, detail=f"config for site '{site}' does not exist")
        if vm in config.vms:
            raise HTTPException(status_code=409, detail=f"VM '{vm}' already exists.")
        vms = {**config.vms, vm: vm_config}
        candidate = config.model_copy(update={"vms": vms})
        configs[site] = candidate
        _validate_vm_jump_hosts(configs, {site})
        return config_store.save_config(candidate)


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
    vm = _validate_resource_name(vm, "VM")
    _set_audit_target(request, resource_type="config", site=site, vm=vm, file_path=f"configs/sites/{site}.json")
    require_dev_user(request)
    require_site_access(request, site)
    _validate_vm_backend_auth(vm, vm_config)
    async with _lock_site_configs(site):
        try:
            configs = config_store.load_all_configs()
            config = configs.get(site)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        if config is None:
            raise HTTPException(status_code=404, detail=f"config for site '{site}' does not exist")
        old_vm = config.vms.get(vm)
        if old_vm is None:
            raise HTTPException(status_code=404, detail=f"VM '{vm}' does not exist.")
        _require_jump_site_access(request, site, {vm: vm_config}, {vm: old_vm})
        updated_vm = vm_config.model_copy(update={"services": old_vm.services})
        vms = {**config.vms, vm: updated_vm}
        candidate = config.model_copy(update={"vms": vms})
        configs[site] = candidate
        _validate_vm_jump_hosts(configs, {site})
        saved = config_store.save_config(candidate)
        connection_fields = ("ip", "user", "port", "password", "key", "putty_key", "key_ref", "putty_key_ref", "jump_site", "jump_vm")
        if any(getattr(old_vm, field) != getattr(updated_vm, field) for field in connection_fields):
            _close_sftp_vm_dependencies(site, {vm}, *configs.values(), config)
        return saved


@app.post(
    "/api/configs/{site}/vms/{vm}/rename",
    response_model=SiteConfig,
    summary="Rename and update one VM in the latest site config",
    tags=[CONFIGS],
)
async def rename_vm_config(
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    vm: Annotated[str, ApiPath(min_length=1, description="Current VM name")],
    payload: VMRenameRequest,
    request: Request,
) -> SiteConfig:
    vm = _validate_resource_name(vm, "VM")
    new_vm = _validate_resource_name(payload.new_vm, "VM")
    _set_audit_target(request, resource_type="config", site=site, vm=vm, file_path=f"configs/sites/{site}.json")
    require_dev_user(request)
    require_site_access(request, site)
    _validate_vm_backend_auth(new_vm, payload.config)
    async with _lock_site_configs(site):
        try:
            original_configs = config_store.load_all_configs()
            config = original_configs.get(site)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        if config is None:
            raise HTTPException(status_code=404, detail=f"config for site '{site}' does not exist")
        old_vm = config.vms.get(vm)
        if old_vm is None:
            raise HTTPException(status_code=404, detail=f"VM '{vm}' does not exist.")
        if new_vm != vm and new_vm in config.vms:
            raise HTTPException(status_code=409, detail=f"VM '{new_vm}' already exists.")

        _require_jump_site_access(request, site, {new_vm: payload.config}, {new_vm: old_vm})
        updated_vm = payload.config.model_copy(update={"services": old_vm.services})
        vms = {
            (new_vm if name == vm else name): (updated_vm if name == vm else value)
            for name, value in config.vms.items()
        }
        configs = {
            **original_configs,
            site: config.model_copy(update={"vms": vms}),
        }
        if new_vm != vm:
            configs = _rename_jump_vm_references(configs, site, vm, new_vm)
        _validate_vm_jump_hosts(configs, {site})
        changed_sites = [
            config_site
            for config_site, candidate in configs.items()
            if candidate != original_configs[config_site]
        ]
        try:
            for config_site in changed_sites:
                config_store.save_config(configs[config_site])
        except BaseException:
            for config_site in changed_sites:
                try:
                    config_store.save_config(original_configs[config_site])
                except Exception:
                    logger.exception("Failed to restore site %s after VM rename save failed.", config_site)
            raise
        try:
            await audit.rename_vm_references(site, vm, new_vm)
        except BaseException:
            for config_site in changed_sites:
                try:
                    config_store.save_config(original_configs[config_site])
                except Exception:
                    logger.exception("Failed to restore site %s after VM rename cleanup failed.", config_site)
            raise
        _close_sftp_vm_dependencies(site, {vm}, *original_configs.values(), *configs.values())
        return configs[site]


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
    vm = _validate_resource_name(vm, "VM")
    _set_audit_target(request, resource_type="config", site=site, vm=vm, file_path=f"configs/sites/{site}.json")
    require_dev_user(request)
    require_site_access(request, site)
    async with _lock_site_configs(site):
        try:
            configs = config_store.load_all_configs()
            config = configs.get(site)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        if config is None:
            raise HTTPException(status_code=404, detail=f"config for site '{site}' does not exist")
        if vm not in config.vms:
            raise HTTPException(status_code=404, detail=f"VM '{vm}' does not exist.")
        dependent_vms = sorted(
            f"{owner_site}/{owner_vm}"
            for owner_site, owner_config in configs.items()
            for owner_vm, value in owner_config.vms.items()
            if value.jump_vm == vm and (value.jump_site or owner_site) == site
        )
        if dependent_vms:
            user = _request_user(request)
            visible_dependents = [
                dependency
                for dependency in dependent_vms
                if user.can_access_site(dependency.split("/", 1)[0])
            ]
            dependency_detail = (
                f": {', '.join(visible_dependents)}"
                if len(visible_dependents) == len(dependent_vms)
                else ""
            )
            raise HTTPException(
                status_code=409,
                detail=f"VM '{vm}' is used as an SSH jump VM{dependency_detail}.",
            )
        vms = {name: value for name, value in config.vms.items() if name != vm}
        saved = config_store.save_config(config.model_copy(update={"vms": vms}))
        try:
            await audit.delete_vm_references(site, [vm])
        except BaseException:
            try:
                config_store.save_config(config)
            except Exception:
                logger.exception("Failed to restore VM %s in site %s after reference cleanup failed.", vm, site)
            raise
        _close_sftp_vm_dependencies(site, {vm}, *configs.values())
        return saved


@app.post(
    "/api/configs/{site}/vms/{vm}/services/{service}",
    response_model=SiteConfig,
    status_code=201,
    summary="Create one service in the latest VM config",
    tags=[CONFIGS],
)
async def create_service_config(
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    vm: Annotated[str, ApiPath(min_length=1, description="VM name")],
    service: Annotated[str, ApiPath(min_length=1, description="Service name")],
    service_config: ServiceConfig,
    request: Request,
) -> SiteConfig:
    vm = _validate_resource_name(vm, "VM")
    service = _validate_resource_name(service, "Service")
    _set_audit_target(request, resource_type="config", site=site, vm=vm, service=service, file_path=f"configs/sites/{site}.json")
    require_dev_user(request)
    require_site_access(request, site)
    _validate_service_action_names(service_config)
    async with _lock_site_configs(site):
        try:
            config = config_store.load_config(site)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        vm_config = config.vms.get(vm)
        if vm_config is None:
            raise HTTPException(status_code=404, detail=f"VM '{vm}' does not exist.")
        if service in vm_config.services:
            raise HTTPException(status_code=409, detail=f"Service '{service}' already exists.")
        services = {**vm_config.services, service: service_config}
        vms = {**config.vms, vm: vm_config.model_copy(update={"services": services})}
        return config_store.save_config(config.model_copy(update={"vms": vms}))


@app.put(
    "/api/configs/{site}/vms/{vm}/services/{service}",
    response_model=SiteConfig,
    summary="Update one service in the latest VM config",
    tags=[CONFIGS],
)
async def update_service_config(
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    vm: Annotated[str, ApiPath(min_length=1, description="VM name")],
    service: Annotated[str, ApiPath(min_length=1, description="Service name")],
    service_config: ServiceConfig,
    request: Request,
) -> SiteConfig:
    vm = _validate_resource_name(vm, "VM")
    service = _validate_resource_name(service, "Service")
    _set_audit_target(request, resource_type="config", site=site, vm=vm, service=service, file_path=f"configs/sites/{site}.json")
    require_dev_user(request)
    require_site_access(request, site)
    async with _lock_site_configs(site):
        try:
            config = config_store.load_config(site)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        vm_config = config.vms.get(vm)
        if vm_config is None:
            raise HTTPException(status_code=404, detail=f"VM '{vm}' does not exist.")
        old_service = vm_config.services.get(service)
        if old_service is None:
            raise HTTPException(status_code=404, detail=f"Service '{service}' does not exist.")
        updated_service = service_config.model_copy(update={"actions": old_service.actions})
        services = {**vm_config.services, service: updated_service}
        vms = {**config.vms, vm: vm_config.model_copy(update={"services": services})}
        return config_store.save_config(config.model_copy(update={"vms": vms}))


@app.post(
    "/api/configs/{site}/vms/{vm}/services/{service}/rename",
    response_model=SiteConfig,
    summary="Rename and update one service in the latest VM config",
    tags=[CONFIGS],
)
async def rename_service_config(
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    vm: Annotated[str, ApiPath(min_length=1, description="VM name")],
    service: Annotated[str, ApiPath(min_length=1, description="Current service name")],
    payload: ServiceRenameRequest,
    request: Request,
) -> SiteConfig:
    vm = _validate_resource_name(vm, "VM")
    service = _validate_resource_name(service, "Service")
    new_service = _validate_resource_name(payload.new_service, "Service")
    _set_audit_target(request, resource_type="config", site=site, vm=vm, service=service, file_path=f"configs/sites/{site}.json")
    require_dev_user(request)
    require_site_access(request, site)
    async with _lock_site_configs(site):
        try:
            config = config_store.load_config(site)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        vm_config = config.vms.get(vm)
        if vm_config is None:
            raise HTTPException(status_code=404, detail=f"VM '{vm}' does not exist.")
        old_service = vm_config.services.get(service)
        if old_service is None:
            raise HTTPException(status_code=404, detail=f"Service '{service}' does not exist.")
        if new_service != service and new_service in vm_config.services:
            raise HTTPException(status_code=409, detail=f"Service '{new_service}' already exists.")

        updated_service = payload.config.model_copy(update={"actions": old_service.actions})
        services = {
            (new_service if name == service else name): (updated_service if name == service else value)
            for name, value in vm_config.services.items()
        }
        vms = {**config.vms, vm: vm_config.model_copy(update={"services": services})}
        saved = config_store.save_config(config.model_copy(update={"vms": vms}))
        try:
            await audit.rename_service_references(site, vm, service, new_service)
        except BaseException:
            try:
                config_store.save_config(config)
            except Exception:
                logger.exception("Failed to restore service %s on %s/%s after rename cleanup failed.", service, site, vm)
            raise
        return saved


@app.delete(
    "/api/configs/{site}/vms/{vm}/services/{service}",
    response_model=SiteConfig,
    summary="Delete one service from the latest VM config",
    tags=[CONFIGS],
)
async def delete_service_config(
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    vm: Annotated[str, ApiPath(min_length=1, description="VM name")],
    service: Annotated[str, ApiPath(min_length=1, description="Service name")],
    request: Request,
) -> SiteConfig:
    vm = _validate_resource_name(vm, "VM")
    service = _validate_resource_name(service, "Service")
    _set_audit_target(request, resource_type="config", site=site, vm=vm, service=service, file_path=f"configs/sites/{site}.json")
    require_dev_user(request)
    require_site_access(request, site)
    async with _lock_site_configs(site):
        try:
            config = config_store.load_config(site)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        vm_config = config.vms.get(vm)
        if vm_config is None:
            raise HTTPException(status_code=404, detail=f"VM '{vm}' does not exist.")
        if service not in vm_config.services:
            raise HTTPException(status_code=404, detail=f"Service '{service}' does not exist.")
        services = {name: value for name, value in vm_config.services.items() if name != service}
        vms = {**config.vms, vm: vm_config.model_copy(update={"services": services})}
        saved = config_store.save_config(config.model_copy(update={"vms": vms}))
        try:
            await audit.delete_service_references(site, vm, service)
        except BaseException:
            try:
                config_store.save_config(config)
            except Exception:
                logger.exception("Failed to restore service %s on %s/%s after reference cleanup failed.", service, site, vm)
            raise
        return saved


@app.put(
    "/api/configs/{site}/vms/{vm}/services/{service}/actions/{action}",
    response_model=SiteConfig,
    summary="Update one action in the latest service config",
    tags=[CONFIGS],
)
async def update_action_config(
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    vm: Annotated[str, ApiPath(min_length=1, description="VM name")],
    service: Annotated[str, ApiPath(min_length=1, description="Service name")],
    action: Annotated[str, ApiPath(min_length=1, description="Action name")],
    action_config: Union[str, ActionConfig],
    request: Request,
) -> SiteConfig:
    vm = _validate_resource_name(vm, "VM")
    service = _validate_resource_name(service, "Service")
    action = _validate_resource_name(action, "Action")
    _set_audit_target(
        request,
        resource_type="config",
        site=site,
        vm=vm,
        service=service,
        target_action=action,
        file_path=f"configs/sites/{site}.json",
    )
    require_dev_user(request)
    require_site_access(request, site)
    async with _lock_site_configs(site):
        try:
            config = config_store.load_config(site)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        vm_config = config.vms.get(vm)
        service_config = vm_config.services.get(service) if vm_config is not None else None
        if service_config is None or action not in service_config.actions:
            raise HTTPException(status_code=404, detail=f"Action '{action}' does not exist.")
        actions = {**service_config.actions, action: action_config}
        services = {**vm_config.services, service: service_config.model_copy(update={"actions": actions})}
        vms = {**config.vms, vm: vm_config.model_copy(update={"services": services})}
        return config_store.save_config(config.model_copy(update={"vms": vms}))


@app.post(
    "/api/configs/{site}/vms/{vm}/services/{service}/actions/{action}",
    response_model=SiteConfig,
    status_code=201,
    summary="Create one action in the latest service config",
    tags=[CONFIGS],
)
async def create_action_config(
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    vm: Annotated[str, ApiPath(min_length=1, description="VM name")],
    service: Annotated[str, ApiPath(min_length=1, description="Service name")],
    action: Annotated[str, ApiPath(min_length=1, description="Action name")],
    action_config: Union[str, ActionConfig],
    request: Request,
) -> SiteConfig:
    vm = _validate_resource_name(vm, "VM")
    service = _validate_resource_name(service, "Service")
    action = _validate_resource_name(action, "Action")
    _set_audit_target(
        request,
        resource_type="config",
        site=site,
        vm=vm,
        service=service,
        target_action=action,
        file_path=f"configs/sites/{site}.json",
    )
    require_dev_user(request)
    require_site_access(request, site)
    async with _lock_site_configs(site):
        try:
            config = config_store.load_config(site)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        vm_config = config.vms.get(vm)
        service_config = vm_config.services.get(service) if vm_config is not None else None
        if service_config is None:
            raise HTTPException(status_code=404, detail=f"Service '{service}' does not exist.")
        if action in service_config.actions:
            raise HTTPException(status_code=409, detail=f"Action '{action}' already exists.")
        actions = {**service_config.actions, action: action_config}
        services = {**vm_config.services, service: service_config.model_copy(update={"actions": actions})}
        vms = {**config.vms, vm: vm_config.model_copy(update={"services": services})}
        return config_store.save_config(config.model_copy(update={"vms": vms}))


@app.post(
    "/api/configs/{site}/vms/{vm}/services/{service}/actions/{action}/rename",
    response_model=SiteConfig,
    summary="Rename and update one action in the latest service config",
    tags=[CONFIGS],
)
async def rename_action_config(
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    vm: Annotated[str, ApiPath(min_length=1, description="VM name")],
    service: Annotated[str, ApiPath(min_length=1, description="Service name")],
    action: Annotated[str, ApiPath(min_length=1, description="Current action name")],
    payload: ActionRenameRequest,
    request: Request,
) -> SiteConfig:
    vm = _validate_resource_name(vm, "VM")
    service = _validate_resource_name(service, "Service")
    action = _validate_resource_name(action, "Action")
    new_action = _validate_resource_name(payload.new_action, "Action")
    _set_audit_target(
        request,
        resource_type="config",
        site=site,
        vm=vm,
        service=service,
        target_action=action,
        file_path=f"configs/sites/{site}.json",
    )
    require_dev_user(request)
    require_site_access(request, site)
    async with _lock_site_configs(site):
        try:
            config = config_store.load_config(site)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        vm_config = config.vms.get(vm)
        service_config = vm_config.services.get(service) if vm_config is not None else None
        if service_config is None or action not in service_config.actions:
            raise HTTPException(status_code=404, detail=f"Action '{action}' does not exist.")
        if new_action != action and new_action in service_config.actions:
            raise HTTPException(status_code=409, detail=f"Action '{new_action}' already exists.")
        actions = {
            (new_action if name == action else name): (payload.config if name == action else value)
            for name, value in service_config.actions.items()
        }
        services = {**vm_config.services, service: service_config.model_copy(update={"actions": actions})}
        vms = {**config.vms, vm: vm_config.model_copy(update={"services": services})}
        saved = config_store.save_config(config.model_copy(update={"vms": vms}))
        try:
            await audit.rename_action_references(site, vm, service, action, new_action)
        except BaseException:
            try:
                config_store.save_config(config)
            except Exception:
                logger.exception("Failed to restore action %s on %s/%s/%s after rename cleanup failed.", action, site, vm, service)
            raise
        return saved


@app.delete(
    "/api/configs/{site}/vms/{vm}/services/{service}/actions/{action}",
    response_model=SiteConfig,
    summary="Delete one action from the latest service config",
    tags=[CONFIGS],
)
async def delete_action_config(
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    vm: Annotated[str, ApiPath(min_length=1, description="VM name")],
    service: Annotated[str, ApiPath(min_length=1, description="Service name")],
    action: Annotated[str, ApiPath(min_length=1, description="Action name")],
    request: Request,
) -> SiteConfig:
    vm = _validate_resource_name(vm, "VM")
    service = _validate_resource_name(service, "Service")
    action = _validate_resource_name(action, "Action")
    _set_audit_target(
        request,
        resource_type="config",
        site=site,
        vm=vm,
        service=service,
        target_action=action,
        file_path=f"configs/sites/{site}.json",
    )
    require_dev_user(request)
    require_site_access(request, site)
    async with _lock_site_configs(site):
        try:
            config = config_store.load_config(site)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        vm_config = config.vms.get(vm)
        service_config = vm_config.services.get(service) if vm_config is not None else None
        if service_config is None or action not in service_config.actions:
            raise HTTPException(status_code=404, detail=f"Action '{action}' does not exist.")
        actions = {name: value for name, value in service_config.actions.items() if name != action}
        services = {**vm_config.services, service: service_config.model_copy(update={"actions": actions})}
        vms = {**config.vms, vm: vm_config.model_copy(update={"services": services})}
        saved = config_store.save_config(config.model_copy(update={"vms": vms}))
        try:
            await audit.delete_action_references(site, vm, service, action)
        except BaseException:
            try:
                config_store.save_config(config)
            except Exception:
                logger.exception("Failed to restore action %s on %s/%s/%s after reference cleanup failed.", action, site, vm, service)
            raise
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
        original_configs = config_store.load_all_configs()
        original = original_configs.get(site)
        if original is None:
            raise HTTPException(status_code=404, detail=f"config for site '{site}' does not exist")
        if any(config_site.casefold() == new_site.casefold() for config_site in original_configs):
            raise HTTPException(status_code=409, detail=f"config for site '{new_site}' already exists")
        configs = dict(original_configs)
        configs.pop(site)
        configs[new_site] = original.model_copy(update={"site": new_site})
        configs = _rename_jump_site_references(configs, site, new_site)
        _validate_vm_jump_hosts(configs, {site, new_site})
        changed_existing_sites = [
            config_site
            for config_site, candidate in configs.items()
            if config_site != new_site and candidate != original_configs.get(config_site)
        ]

        try:
            config_store.rename_config(site, new_site)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except config_store.ConfigAlreadyExistsError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except config_store.ConfigStoreError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        def rollback_site_rename() -> None:
            try:
                config_store.rename_config(new_site, site)
            except Exception:
                logger.exception("Failed to roll back site config rename from %s to %s.", new_site, site)
                return
            for config_site in [site, *changed_existing_sites]:
                try:
                    config_store.save_config(original_configs[config_site])
                except Exception:
                    logger.exception("Failed to restore site %s after site rename rollback.", config_site)

        try:
            config_store.save_config(configs[new_site])
            for config_site in changed_existing_sites:
                config_store.save_config(configs[config_site])
        except BaseException:
            rollback_site_rename()
            raise

        try:
            await audit.rename_site_references(site, new_site)
        except BaseException:
            rollback_site_rename()
            raise

        _close_sftp_vm_dependencies(site, set(original.vms), *original_configs.values())
        oss_jobs.store.stop(site=site)
        await asyncio.to_thread(oss_pool.close_clients, site=site)
        return configs[new_site]


@app.post(
    "/api/configs",
    response_model=SiteConfig,
    status_code=201,
    summary="Create a site config",
    tags=[CONFIGS],
    responses={201: {"description": "Created site config"}},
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
    if not (user.is_dev or user.is_local_admin or user.all_sites):
        raise HTTPException(status_code=403, detail="Creating sites requires all-sites access.")
    _validate_config_vm_auth(config)
    _require_jump_site_access(request, config.site, config.vms)
    async with _lock_site_configs(config.site):
        configs = config_store.load_all_configs()
        configs[config.site] = config
        _validate_vm_jump_hosts(configs, {config.site})
        try:
            return config_store.create_config(config)
        except config_store.ConfigAlreadyExistsError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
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
            configs = config_store.load_all_configs()
            deleted = configs.get(site)
            if deleted is None:
                raise FileNotFoundError(f"config for site '{site}' does not exist")
            dependent_vms = sorted(
                f"{owner_site}/{vm_name}"
                for owner_site, config in configs.items()
                if owner_site != site
                for vm_name, vm in config.vms.items()
                if vm.jump_vm and (vm.jump_site or owner_site) == site
            )
            if dependent_vms:
                user = _request_user(request)
                visible_dependents = [
                    dependency
                    for dependency in dependent_vms
                    if user.can_access_site(dependency.split("/", 1)[0])
                ]
                dependency_detail = (
                    f": {', '.join(visible_dependents)}"
                    if len(visible_dependents) == len(dependent_vms)
                    else ""
                )
                raise HTTPException(
                    status_code=409,
                    detail=f"Site '{site}' contains SSH jump VMs used by other sites{dependency_detail}.",
                )
            config_store.delete_config(site)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        try:
            await audit.delete_site_references(site)
        except BaseException:
            try:
                config_store.save_config(deleted)
            except Exception:
                logger.exception("Failed to restore site config %s after reference cleanup failed.", site)
            raise
        close_sftp_pool_site(site)
        oss_jobs.store.stop(site=site)
        await asyncio.to_thread(oss_pool.close_clients, site=site)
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


def _is_abnormal_websocket_close(error: WebSocketDisconnect) -> bool:
    return error.code not in {1000, 1001}


def _stream_result_status(
    result: StreamResult,
    failure_message: str,
    disconnect_message: str,
) -> tuple[int, bool, Union[str, None]]:
    if result.client_closed or result.user_cancelled:
        return 200, True, None
    if result.client_disconnected:
        return 499, False, disconnect_message
    if not result.success:
        return 500, False, result.error or failure_message
    return 200, True, None


async def _authenticate_websocket(
    websocket: WebSocket,
    action: str,
    target: audit.AuditTarget,
    started_at: datetime,
) -> Union[tuple[audit.AuditUser, str, Union[str, None]], None]:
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

    token = session_token(websocket)
    user = await audit.get_session_user(token)
    if user is not None and token is not None:
        return user, token, websocket_token_protocol(websocket)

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
    allowed = user.can_remote_access(site) if remote_access else user.can_execute(site)
    if allowed:
        return True
    message = (
        f"SSH are not enabled for site '{site}'."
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
            current_user = await audit.get_session_user(token)
            if current_user is None or current_user.is_read_only:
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
    user, session_token, websocket_protocol = authenticated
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
    await websocket.accept(subprotocol=websocket_protocol)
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
                owner_user_id=user.id,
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
        status_code, success, error_message = _stream_result_status(
            result,
            "Remote action failed.",
            "Client disconnected from the remote action.",
        )
    except WebSocketSessionEnded as exc:
        status_code = 401
        success = False
        error_message = str(exc)
    except WebSocketDisconnect as exc:
        if _is_abnormal_websocket_close(exc):
            status_code = 499
            success = False
            error_message = "Client disconnected."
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
    user, session_token, websocket_protocol = authenticated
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
    await websocket.accept(subprotocol=websocket_protocol)
    try:
        stop_event = threading.Event()
        result = await _run_websocket_with_session_guard(
            websocket,
            session_token,
            stop_event,
            stream_service_shell(
                websocket,
                site,
                vm,
                service,
                stop_event=stop_event,
                owner_user_id=user.id,
            ),
        )
        audit_target.client_disconnected = result.client_disconnected
        status_code, success, error_message = _stream_result_status(
            result,
            "Remote shell failed.",
            "Client disconnected from the remote shell.",
        )
    except WebSocketSessionEnded as exc:
        status_code = 401
        success = False
        error_message = str(exc)
    except WebSocketDisconnect as exc:
        if _is_abnormal_websocket_close(exc):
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
    user, session_token, websocket_protocol = authenticated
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
    await websocket.accept(subprotocol=websocket_protocol)
    try:
        stop_event = threading.Event()
        result = await _run_websocket_with_session_guard(
            websocket,
            session_token,
            stop_event,
            stream_vm_shell(websocket, site, vm, stop_event=stop_event, owner_user_id=user.id),
        )
        audit_target.client_disconnected = result.client_disconnected
        status_code, success, error_message = _stream_result_status(
            result,
            "Remote shell failed.",
            "Client disconnected from the remote shell.",
        )
    except WebSocketSessionEnded as exc:
        status_code = 401
        success = False
        error_message = str(exc)
    except WebSocketDisconnect as exc:
        if _is_abnormal_websocket_close(exc):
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

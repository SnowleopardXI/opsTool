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
import posixpath
import tempfile
import threading
import time
from pathlib import Path
from typing import Awaitable, Dict, Union
from typing_extensions import Annotated
from urllib.parse import quote

from fastapi import Body, FastAPI, HTTPException, Path as ApiPath, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware

from . import audit, config_store
from .connection_debug import close_connection, list_connections
from .connection_exports import ConnectionExportError, connection_info, connection_script, private_key_export, safe_export_stem
from .executor import StreamResult, stream_action, stream_service_shell, stream_vm_shell
from .health_checks import run_site_health_checks, run_vm_health_checks
from .models import (
    ActionConfig,
    AdApiConfig,
    AdUserProfile,
    AuditLogEntry,
    AuthUserResponse,
    CombinedConfigsResponse,
    ConfigSummary,
    GroupCreateRequest,
    GroupResponse,
    GroupUpdateRequest,
    HealthChecksResponse,
    HealthCheckConfig,
    LoginRequest,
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
    UserCreateRequest,
    UserResponse,
    UserUpdateRequest,
    VMConfig,
    VMConnectionInfo,
)
from .remote_files import diff_remote_text_files, diff_remote_text_with_content, read_remote_text_file, save_remote_text_file
from .sftp import create_remote_entry, delete_remote_path, list_remote_path, open_remote_file_download, rename_remote_path, upload_remote_file
from .sftp_pool import close_sftp_pool, close_sftp_pool_connection, list_sftp_pool_connections
from .version import get_version_info


ROOT_DIR = Path(__file__).resolve().parent.parent
DIST_DIR = ROOT_DIR / "dist"
WEBSOCKET_SESSION_CHECK_SECONDS = 15
DEFAULT_FRONTEND_ORIGINS = {
    "http://127.0.0.1:5173",
    "http://localhost:5173",
}
ALLOWED_FRONTEND_ORIGINS = DEFAULT_FRONTEND_ORIGINS | {
    origin.strip().rstrip("/")
    for origin in os.getenv("MAINTAIN_TOOL_ALLOWED_ORIGINS", "").split(",")
    if origin.strip()
}


@contextlib.asynccontextmanager
async def lifespan(_app: FastAPI):
    config_store.ensure_config_dir()
    await audit.initialize()
    try:
        yield
    finally:
        close_sftp_pool()
        await audit.close()


app = FastAPI(
    title="Ops Tool",
    lifespan=lifespan,
    swagger_ui_parameters={"withCredentials": True},
)

app.mount(
    "/assets",
    StaticFiles(directory=DIST_DIR / "assets", check_dir=False),
    name="assets",
)

PUBLIC_API_PATHS = {
    "/api/auth/login",
}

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


def _request_user(request: Request) -> audit.AuditUser:
    user = getattr(request.state, "audit_user", None)
    if not isinstance(user, audit.AuditUser):
        raise HTTPException(status_code=401, detail="Authentication required.")
    return user


def require_dev_user(request: Request) -> audit.AuditUser:
    user = _request_user(request)
    if not user.is_dev:
        raise HTTPException(status_code=403, detail="This feature requires dev permission.")
    return user


def require_site_access(request: Request, site: str) -> audit.AuditUser:
    user = _request_user(request)
    if not user.can_access_site(site):
        raise HTTPException(status_code=403, detail=f"You do not have access to site '{site}'.")
    return user


def require_remote_access(request: Request, site: str) -> audit.AuditUser:
    user = require_site_access(request, site)
    if not user.can_remote_access(site):
        raise HTTPException(
            status_code=403,
            detail=f"File browsing and standalone SSH are not enabled for site '{site}'.",
        )
    return user


def require_local_admin(request: Request) -> audit.AuditUser:
    user = _request_user(request)
    if not user.is_local_admin or user.ad_domain.casefold() != audit.LOCAL_DOMAIN:
        raise HTTPException(status_code=403, detail="Only the local administrator can manage users.")
    return user


def _action_variables(action: object) -> dict[str, str]:
    if isinstance(action, str):
        return {}
    return dict(getattr(action, "variables", {}) or {})


def public_config(config: SiteConfig, include_remote_details: bool = False) -> SiteConfig:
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
                        location=service.location if include_remote_details else "",
                        use_sudo=service.use_sudo if include_remote_details else False,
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


def visible_config(config: SiteConfig, user: audit.AuditUser) -> SiteConfig:
    if user.is_dev:
        return config
    return public_config(config, include_remote_details=user.can_remote_access(config.site))


def _client_ip(connection: Union[Request, WebSocket]) -> str:
    return connection.client.host if connection.client else ""


def _populate_ssh_audit_target(target: audit.AuditTarget) -> None:
    if target.site is None or target.vm is None:
        return
    try:
        vm = config_store.load_config(target.site).vms[target.vm]
    except (FileNotFoundError, KeyError):
        return
    target.ssh_user = vm.user
    target.ssh_host = vm.ip
    target.ssh_port = vm.port


def _auth_user_response(user: audit.AuditUser) -> AuthUserResponse:
    return AuthUserResponse(
        id=user.id,
        dc=user.ad_domain,
        name=user.username,
        display_name=user.display_name,
        is_dev=user.is_dev,
        is_local_admin=user.is_local_admin,
        all_sites=user.all_sites,
        remote_access_all_sites=user.remote_access_all_sites,
        sites=sorted(user.sites),
        remote_access_sites=sorted(user.remote_access_sites),
    )


def _canonical_group_sites(all_sites: bool, sites: list[str]) -> list[str]:
    if all_sites:
        return []
    configured_sites = config_store.load_all_configs()
    canonical_by_key = {site.casefold(): site for site in configured_sites}
    requested_keys = {site.strip().casefold() for site in sites if site.strip()}
    unknown = sorted(key for key in requested_keys if key not in canonical_by_key)
    if unknown:
        raise HTTPException(status_code=400, detail=f"Unknown site(s): {', '.join(unknown)}")
    return [canonical_by_key[key] for key in sorted(requested_keys)]


def _set_session_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        key=audit.session_cookie_name(),
        value=token,
        max_age=audit.session_ttl_seconds(),
        httponly=True,
        secure=audit.session_cookie_secure(),
        samesite="strict",
        path="/",
    )


def _delete_session_cookie(response: Response) -> None:
    response.delete_cookie(
        key=audit.session_cookie_name(),
        httponly=True,
        secure=audit.session_cookie_secure(),
        samesite="strict",
        path="/",
    )


def _resource_type_for_path(path: str) -> str:
    if path.startswith("/api/auth/"):
        return "authentication"
    if path.startswith("/api/users") or path.startswith("/api/groups"):
        return "user"
    if path.startswith("/api/sftp/") or path.startswith("/api/remote-file/"):
        return "remote_file"
    if path.startswith("/api/configs"):
        return "config"
    if path.startswith("/api/scripts"):
        return "script"
    if path.startswith("/api/debug/connections"):
        return "connection"
    if path.startswith("/api/audit/"):
        return "audit"
    return "request"


def _set_audit_target(request: Request, **values: object) -> audit.AuditTarget:
    target = getattr(request.state, "audit_target", None)
    if not isinstance(target, audit.AuditTarget):
        target = audit.AuditTarget(resource_type=_resource_type_for_path(request.url.path))
        request.state.audit_target = target
    for name, value in values.items():
        if value is not None:
            setattr(target, name, value)
    return target


class AuthenticationAuditMiddleware:
    def __init__(self, inner_app):
        self.app = inner_app

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        request = Request(scope, receive=receive)
        if (
            request.method == "OPTIONS"
            or not request.url.path.startswith("/api/")
            or request.url.path in PUBLIC_API_PATHS
        ):
            await self.app(scope, receive, send)
            return

        started_at = time.monotonic()
        user = await audit.get_session_user(request.cookies.get(audit.session_cookie_name()))
        if user is None:
            await audit.record_operation(
                user=None,
                method=request.method,
                path=request.url.path,
                route=request.url.path,
                status_code=401,
                success=False,
                client_ip=_client_ip(request),
                duration_ms=round((time.monotonic() - started_at) * 1000),
                target=audit.AuditTarget(resource_type=_resource_type_for_path(request.url.path)),
            )
            response = JSONResponse(status_code=401, content={"detail": "Authentication required."})
            await response(scope, receive, send)
            return

        state = scope.setdefault("state", {})
        state["audit_user"] = user
        state["audit_target"] = audit.AuditTarget(resource_type=_resource_type_for_path(request.url.path))
        status_code = 500
        response_started = False
        response_complete = False
        error_message = None

        async def audited_send(message) -> None:
            nonlocal status_code, response_started, response_complete, error_message
            if message["type"] == "http.response.start":
                status_code = int(message["status"])
                response_started = True
            elif message["type"] == "http.response.body" and not message.get("more_body", False):
                response_complete = True
            elif message["type"] == "http.response.pathsend":
                response_complete = True

            try:
                await send(message)
            except (Exception, asyncio.CancelledError) as exc:
                status_code = 499
                error_message = f"Client disconnected while sending the response: {exc}"
                raise

        try:
            await self.app(scope, receive, audited_send)
            if response_started and not response_complete:
                status_code = 499
                error_message = "Client disconnected before the response completed."
        except asyncio.CancelledError:
            status_code = 499
            error_message = "Client disconnected before the response completed."
            raise
        except Exception as exc:
            if status_code != 499:
                status_code = 500
                error_message = f"{exc.__class__.__name__}: {exc}"
            raise
        finally:
            route = scope.get("route")
            route_path = getattr(route, "path", request.url.path)
            target = state["audit_target"]
            path_params = scope.get("path_params", {})
            if target.site is None and path_params.get("site") is not None:
                target.site = str(path_params["site"])
            if target.vm is None and path_params.get("vm") is not None:
                target.vm = str(path_params["vm"])
            if target.service is None and path_params.get("service") is not None:
                target.service = str(path_params["service"])
            if target.target_action is None and path_params.get("action") is not None:
                target.target_action = str(path_params["action"])
            if target.connection_id is None and path_params.get("connection_id") is not None:
                target.connection_id = str(path_params["connection_id"])
            if target.target_user_id is None and path_params.get("user_id") is not None:
                with contextlib.suppress(TypeError, ValueError):
                    target.target_user_id = int(path_params["user_id"])
            await audit.record_operation(
                user=user,
                method=request.method,
                path=request.url.path,
                route=route_path,
                status_code=status_code,
                success=response_complete and status_code < 400,
                client_ip=_client_ip(request),
                duration_ms=round((time.monotonic() - started_at) * 1000),
                target=target,
                error_message=error_message,
            )


app.add_middleware(AuthenticationAuditMiddleware)


app.add_middleware(
    CORSMiddleware,
    allow_origins=sorted(ALLOWED_FRONTEND_ORIGINS),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition", "Content-Length"],
)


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


@app.post(
    "/api/auth/login",
    response_model=AuthUserResponse,
    include_in_schema=False,
)
@app.post(
    "/login",
    response_model=AuthUserResponse,
    summary="Log in and create the Swagger session cookie",
    responses={
        200: {
            "description": "Authenticated; the browser receives the HttpOnly session cookie",
            "headers": {
                "Set-Cookie": {
                    "description": "Session cookie used automatically by protected API and export requests",
                    "schema": {
                        "type": "string",
                        "example": (
                            f"{audit.session_cookie_name()}=<session-token>; "
                            "Path=/; HttpOnly; SameSite=Strict"
                        ),
                    },
                }
            },
        },
        401: {"description": "Invalid credentials or account is not authorized"},
        502: {"description": "The Active Directory authentication service is unavailable"},
    },
)
async def login(
    credentials: LoginRequest,
    request: Request,
    response: Response,
) -> AuthUserResponse:
    started_at = time.monotonic()
    login_path = request.url.path
    ad_domain = credentials.dc.strip()
    username = credentials.name.strip()
    if not ad_domain or not username:
        raise HTTPException(status_code=400, detail="AD domain and username are required.")

    try:
        user = await audit.authenticate_user(ad_domain, username, credentials.pwd)
    except audit.AuthenticationServiceError as exc:
        await audit.record_operation(
            user=None,
            ad_domain=ad_domain,
            username=username,
            method="POST",
            path=login_path,
            route=login_path,
            status_code=502,
            success=False,
            client_ip=_client_ip(request),
            duration_ms=round((time.monotonic() - started_at) * 1000),
            target=audit.AuditTarget(resource_type="authentication"),
            error_message=str(exc),
        )
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    if user is None:
        await audit.record_operation(
            user=None,
            ad_domain=ad_domain,
            username=username,
            method="POST",
            path=login_path,
            route=login_path,
            status_code=401,
            success=False,
            client_ip=_client_ip(request),
            duration_ms=round((time.monotonic() - started_at) * 1000),
            target=audit.AuditTarget(resource_type="authentication"),
            error_message="Invalid credentials or account is not authorized.",
        )
        raise HTTPException(status_code=401, detail="Invalid credentials or account is not authorized.")

    user, token = await audit.create_session(user)
    await audit.record_operation(
        user=user,
        method="POST",
        path=login_path,
        route=login_path,
        status_code=200,
        success=True,
        client_ip=_client_ip(request),
        duration_ms=round((time.monotonic() - started_at) * 1000),
        target=audit.AuditTarget(resource_type="authentication"),
    )
    _set_session_cookie(response, token)
    return _auth_user_response(user)


@app.get("/api/auth/me", response_model=AuthUserResponse, summary="Get the authenticated user")
def get_authenticated_user(request: Request) -> AuthUserResponse:
    return _auth_user_response(_request_user(request))


@app.post("/api/auth/logout", summary="End the current authenticated session")
async def logout(request: Request, response: Response) -> dict[str, str]:
    await audit.revoke_session(request.cookies.get(audit.session_cookie_name()))
    _delete_session_cookie(response)
    return {"status": "logged_out"}


@app.get("/api/ad-config", response_model=AdApiConfig, summary="Get the Active Directory API configuration")
def get_ad_config(request: Request) -> AdApiConfig:
    require_local_admin(request)
    _set_audit_target(request, resource_type="config", file_path="configs/ad.json")
    return config_store.load_ad_config()


@app.put("/api/ad-config", response_model=AdApiConfig, summary="Update the Active Directory API configuration")
def update_ad_config(config: AdApiConfig, request: Request) -> AdApiConfig:
    require_local_admin(request)
    _set_audit_target(request, resource_type="config", file_path="configs/ad.json")
    return config_store.save_ad_config(config)


@app.get("/api/groups", response_model=list[GroupResponse], summary="List access groups")
async def get_groups(request: Request) -> list[GroupResponse]:
    require_local_admin(request)
    return [GroupResponse(**group) for group in await audit.list_groups()]


@app.post("/api/groups", response_model=GroupResponse, status_code=201, summary="Create an access group")
async def create_access_group(payload: GroupCreateRequest, request: Request) -> GroupResponse:
    require_local_admin(request)
    try:
        group = await audit.create_group(
            name=payload.name,
            all_sites=payload.all_sites,
            sites=_canonical_group_sites(payload.all_sites, payload.sites),
            allow_remote_access=payload.allow_remote_access,
        )
    except audit.GroupAlreadyExistsError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return GroupResponse(**group)


@app.put("/api/groups/{group_id}", response_model=GroupResponse, summary="Update an access group")
async def update_access_group(
    group_id: int,
    payload: GroupUpdateRequest,
    request: Request,
) -> GroupResponse:
    require_local_admin(request)
    try:
        group = await audit.update_group(
            group_id,
            name=payload.name,
            all_sites=payload.all_sites,
            sites=_canonical_group_sites(payload.all_sites, payload.sites),
            allow_remote_access=payload.allow_remote_access,
        )
    except audit.GroupAlreadyExistsError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if group is None:
        raise HTTPException(status_code=404, detail="Group not found.")
    return GroupResponse(**group)


@app.delete("/api/groups/{group_id}", summary="Delete an access group")
async def delete_access_group(group_id: int, request: Request) -> dict[str, str]:
    require_local_admin(request)
    try:
        deleted = await audit.delete_group(group_id)
    except audit.GroupInUseError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if not deleted:
        raise HTTPException(status_code=404, detail="Group not found.")
    return {"status": "deleted"}


@app.get("/api/users", response_model=list[UserResponse], summary="List managed users")
async def get_users(request: Request) -> list[UserResponse]:
    require_local_admin(request)
    return [UserResponse(**user) for user in await audit.list_users()]


@app.get("/api/users/ad-profile", response_model=AdUserProfile, summary="Look up an Active Directory user")
async def get_user_ad_profile(
    request: Request,
    dc: Annotated[str, Query(min_length=1, max_length=128)],
    name: Annotated[str, Query(min_length=1, max_length=256)],
) -> AdUserProfile:
    require_local_admin(request)
    ad_domain = dc.strip()
    username = name.strip()
    if not ad_domain or not username:
        raise HTTPException(status_code=400, detail="AD domain and username are required.")
    if ad_domain.casefold() == audit.LOCAL_DOMAIN:
        raise HTTPException(status_code=400, detail="The local domain does not use Active Directory.")
    _set_audit_target(
        request,
        resource_type="user",
        target_domain=ad_domain,
        target_username=username,
    )
    try:
        return AdUserProfile(**await audit.get_ad_user_profile(ad_domain, username))
    except audit.DirectoryUserNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except audit.AuthenticationServiceError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.get("/api/users/{user_id}", response_model=UserResponse, summary="Get one managed user")
async def get_managed_user(user_id: int, request: Request) -> UserResponse:
    require_local_admin(request)
    user = await audit.get_user(user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found.")
    _set_audit_target(
        request,
        resource_type="user",
        target_user_id=user_id,
        target_domain=user["dc"],
        target_username=user["name"],
    )
    return UserResponse(**user)


@app.post("/api/users", response_model=UserResponse, status_code=201, summary="Authorize an Active Directory user")
async def create_managed_user(payload: UserCreateRequest, request: Request) -> UserResponse:
    require_local_admin(request)
    ad_domain = payload.dc.strip()
    username = payload.name.strip()
    if not ad_domain or not username:
        raise HTTPException(status_code=400, detail="AD domain and username are required.")
    if ad_domain.casefold() == audit.LOCAL_DOMAIN:
        raise HTTPException(status_code=400, detail="The local domain is reserved for the bootstrap administrator.")
    _set_audit_target(
        request,
        resource_type="user",
        target_domain=ad_domain,
        target_username=username,
    )
    try:
        profile = await audit.get_ad_user_profile(ad_domain, username)
        created = await audit.create_ad_user(profile, payload.is_dev, payload.group_ids)
        _set_audit_target(
            request,
            target_user_id=created["id"],
            target_domain=created["dc"],
            target_username=created["name"],
        )
        return UserResponse(**created)
    except audit.DirectoryUserNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except audit.UserAlreadyExistsError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except audit.AuthenticationServiceError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.put("/api/users/{user_id}", response_model=UserResponse, summary="Update a managed user")
async def update_managed_user(
    user_id: int,
    payload: UserUpdateRequest,
    request: Request,
) -> UserResponse:
    require_local_admin(request)
    _set_audit_target(request, resource_type="user", target_user_id=user_id)
    try:
        user = await audit.update_user(
            user_id,
            is_dev=payload.is_dev,
            enabled=payload.enabled,
            password=payload.password,
            group_ids=payload.group_ids,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if user is None:
        raise HTTPException(status_code=404, detail="User not found.")
    _set_audit_target(request, target_domain=user["dc"], target_username=user["name"])
    return UserResponse(**user)


@app.post("/api/users/{user_id}/refresh", response_model=UserResponse, summary="Refresh an Active Directory user profile")
async def refresh_managed_user(user_id: int, request: Request) -> UserResponse:
    require_local_admin(request)
    _set_audit_target(request, resource_type="user", target_user_id=user_id)
    try:
        user = await audit.refresh_ad_user(user_id)
    except audit.DirectoryUserNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except audit.AuthenticationServiceError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if user is None:
        raise HTTPException(status_code=404, detail="User not found.")
    _set_audit_target(request, target_domain=user["dc"], target_username=user["name"])
    return UserResponse(**user)


@app.delete("/api/users/{user_id}", summary="Delete a managed user")
async def delete_managed_user(user_id: int, request: Request) -> dict[str, str]:
    require_local_admin(request)
    _set_audit_target(request, resource_type="user", target_user_id=user_id)
    user = await audit.get_user(user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found.")
    _set_audit_target(
        request,
        target_domain=user["dc"],
        target_username=user["name"],
    )
    if user["is_local_admin"]:
        raise HTTPException(status_code=400, detail="The local administrator cannot be deleted.")
    await audit.delete_user(user_id)
    return {"status": "deleted"}


@app.get(
    "/api/audit/logs",
    response_model=list[AuditLogEntry],
    summary="List PostgreSQL operation audit logs",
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


@app.get("/api/mode", summary="Get the authenticated user's feature mode")
def get_mode(request: Request) -> dict[str, object]:
    user = _request_user(request)
    return {"dev": user.is_dev, "mode": "dev" if user.is_dev else "standard"}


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
def debug_connections(request: Request) -> dict[str, list[dict[str, object]]]:
    user = require_dev_user(request)
    return {
        "ssh": [connection for connection in list_connections() if user.can_remote_access(str(connection.get("site") or ""))],
        "sftp": [
            connection
            for connection in list_sftp_pool_connections()
            if user.can_remote_access(str(connection.get("site") or ""))
        ],
    }


@app.post("/api/debug/connections/ssh/{connection_id}/close", summary="Close one active SSH/action connection")
def debug_close_ssh_connection(connection_id: str, request: Request) -> dict[str, object]:
    user = require_dev_user(request)
    connection = next((item for item in list_connections() if item.get("id") == connection_id), None)
    if connection is None:
        raise HTTPException(status_code=404, detail="SSH connection not found.")
    if not user.can_remote_access(str(connection.get("site") or "")):
        raise HTTPException(status_code=403, detail="You do not have access to this connection.")
    return {"closed": close_connection(connection_id)}


@app.post("/api/debug/connections/sftp/{connection_id}/close", summary="Close one pooled SFTP connection")
def debug_close_sftp_connection(connection_id: str, request: Request) -> dict[str, object]:
    user = require_dev_user(request)
    connection = next((item for item in list_sftp_pool_connections() if item.get("id") == connection_id), None)
    if connection is None:
        raise HTTPException(status_code=404, detail="SFTP connection not found.")
    if not user.can_remote_access(str(connection.get("site") or "")):
        raise HTTPException(status_code=403, detail="You do not have access to this connection.")
    return {"closed": close_sftp_pool_connection(connection_id)}


@app.post("/api/debug/connections/close-all", summary="Close all debug-managed SSH and SFTP connections")
def debug_close_all_connections(request: Request) -> dict[str, object]:
    user = require_dev_user(request)
    ssh_ids = [
        str(connection["id"])
        for connection in list_connections()
        if connection.get("id") and user.can_remote_access(str(connection.get("site") or ""))
    ]
    sftp_ids = [
        str(connection["id"])
        for connection in list_sftp_pool_connections()
        if connection.get("id") and user.can_remote_access(str(connection.get("site") or ""))
    ]
    closed_ssh = sum(1 for connection_id in ssh_ids if close_connection(connection_id))
    closed_sftp = sum(1 for connection_id in sftp_ids if close_sftp_pool_connection(connection_id))
    return {"closed_ssh": closed_ssh, "closed_sftp_pool": closed_sftp > 0}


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
def list_configs(request: Request) -> list[ConfigSummary]:
    user = _request_user(request)
    return [summary for summary in config_store.list_configs() if user.can_access_site(summary.site)]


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
def get_config(
    site: Annotated[str, ApiPath(min_length=1, description="Site name", examples=["demo-site"])],
    request: Request,
) -> SiteConfig:
    _set_audit_target(request, resource_type="config", site=site, file_path=f"configs/sites/{site}.json")
    user = require_site_access(request, site)
    try:
        return visible_config(config_store.load_config(site), user)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


def _exportable_vm(site: str, vm_name: str, request: Request) -> VMConfig:
    require_dev_user(request)
    require_site_access(request, site)
    try:
        return config_store.load_config(site).vms[vm_name]
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"VM '{vm_name}' does not exist in site '{site}'.") from exc


@app.get(
    "/api/configs/{site}/vms/{vm}/connection",
    response_model=VMConnectionInfo,
    summary="Get VM connection methods and script links",
    responses={
        200: {
            "description": "VM connection metadata without the password or private-key contents",
            "content": {
                "application/json": {
                    "example": {
                        "site": "demo-site",
                        "vm": "vm-web-01",
                        "host": "10.0.0.21",
                        "port": 22,
                        "user": "ubuntu",
                        "uri": "ssh://ubuntu@10.0.0.21:22",
                        "authentication_methods": ["private_key", "password"],
                        "has_password": True,
                        "key_formats": ["openssh"],
                        "commands": {
                            "openssh": "ssh -i ./demo-site-vm-web-01.openssh.key -p 22 ubuntu@10.0.0.21",
                            "putty": 'putty.exe -ssh "ubuntu@10.0.0.21" -P 22 -i ".\\demo-site-vm-web-01.ppk"',
                        },
                        "downloads": {
                            "openssh_script": "/api/configs/demo-site/vms/vm-web-01/connection/script?client=openssh",
                            "putty_script": "/api/configs/demo-site/vms/vm-web-01/connection/script?client=putty",
                            "openssh_key": "/api/configs/demo-site/vms/vm-web-01/connection/key?format=openssh",
                            "putty_key": "/api/configs/demo-site/vms/vm-web-01/connection/key?format=putty",
                        },
                    }
                }
            },
        }
    },
)
def get_vm_connection(
    site: Annotated[str, ApiPath(min_length=1, description="Site name", examples=["demo-site"])],
    vm: Annotated[str, ApiPath(min_length=1, description="VM name", examples=["vm-web-01"])],
    request: Request,
) -> VMConnectionInfo:
    _set_audit_target(request, resource_type="vm_connection", site=site, vm=vm)
    target_vm = _exportable_vm(site, vm, request)
    try:
        return connection_info(site, vm, target_vm)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.get(
    "/api/configs/{site}/vms/{vm}/connection/script",
    summary="Dump a VM connection script for OpenSSH or PuTTY",
    response_class=Response,
)
def dump_vm_connection_script(
    site: Annotated[str, ApiPath(min_length=1, description="Site name", examples=["demo-site"])],
    vm: Annotated[str, ApiPath(min_length=1, description="VM name", examples=["vm-web-01"])],
    request: Request,
    client: Annotated[str, Query(pattern="^(openssh|putty)$", description="SSH client script format")] = "openssh",
) -> Response:
    _set_audit_target(request, resource_type="vm_connection_script", site=site, vm=vm)
    target_vm = _exportable_vm(site, vm, request)
    try:
        content = connection_script(site, vm, target_vm, client)
    except ConnectionExportError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    stem = safe_export_stem(site, vm)
    extension = "sh" if client == "openssh" else "cmd"
    media_type = "text/x-shellscript" if client == "openssh" else "text/plain"
    return Response(
        content=content,
        media_type=media_type,
        headers={
            "Content-Disposition": f'attachment; filename="{stem}.{client}.{extension}"',
            "Cache-Control": "no-store",
        },
    )


@app.get(
    "/api/configs/{site}/vms/{vm}/connection/key",
    summary="Dump a configured OpenSSH or PuTTY private key (local admin, opt-in)",
    response_class=Response,
    responses={
        403: {
            "description": "Private-key export is disabled or the caller is not the local administrator",
        },
        422: {
            "description": "The requested key format is not configured for this VM",
        },
    },
)
def dump_vm_private_key(
    site: Annotated[str, ApiPath(min_length=1, description="Site name", examples=["demo-site"])],
    vm: Annotated[str, ApiPath(min_length=1, description="VM name", examples=["vm-web-01"])],
    request: Request,
    key_format: Annotated[
        str,
        Query(alias="format", pattern="^(openssh|putty)$", description="Configured private-key format"),
    ] = "openssh",
) -> Response:
    _set_audit_target(request, resource_type="vm_private_key", site=site, vm=vm)
    require_local_admin(request)
    if not config_store.load_ssh_config().allow_private_key_export:
        raise HTTPException(
            status_code=403,
            detail="Private-key export is disabled in configs/ssh.json.",
        )
    target_vm = _exportable_vm(site, vm, request)
    try:
        content = private_key_export(target_vm, key_format)
    except ConnectionExportError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    stem = safe_export_stem(site, vm)
    filename = f"{stem}.openssh.key" if key_format == "openssh" else f"{stem}.ppk"
    return Response(
        content=content,
        media_type="application/octet-stream",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store, private",
            "Pragma": "no-cache",
        },
    )


@app.get("/api/scripts", response_model=ScriptsConfig, summary="Get shared action scripts")
def get_scripts(request: Request) -> ScriptsConfig:
    _set_audit_target(request, resource_type="script", file_path="configs/scripts.json")
    require_dev_user(request)
    try:
        return config_store.load_scripts()
    except config_store.ConfigStoreError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/scripts", response_model=ScriptsConfig, summary="Replace shared action scripts")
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
)
async def run_vm_health_check(
    site: Annotated[str, ApiPath(min_length=1, description="Site name", examples=["demo-site"])],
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
    request: Request,
) -> SiteConfig:
    _set_audit_target(request, resource_type="config", site=site, file_path=f"configs/sites/{site}.json")
    require_dev_user(request)
    require_site_access(request, site)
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
    ],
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
def delete_config(
    site: Annotated[str, ApiPath(min_length=1, description="Site name", examples=["demo-site"])],
    request: Request,
) -> dict[str, str]:
    _set_audit_target(request, resource_type="config", site=site, file_path=f"configs/sites/{site}.json")
    require_dev_user(request)
    require_site_access(request, site)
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
    ],
    http_request: Request,
) -> list[SftpEntry]:
    _set_audit_target(
        http_request,
        resource_type="remote_directory",
        site=request.site,
        vm=request.vm,
        file_path=request.path,
    )
    require_remote_access(http_request, request.site)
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
    ],
    http_request: Request,
) -> StreamingResponse:
    _set_audit_target(
        http_request,
        resource_type="remote_file",
        site=request.site,
        vm=request.vm,
        file_path=request.remote_path,
    )
    require_remote_access(http_request, request.site)
    try:
        normalized_path, filename, size, chunks = open_remote_file_download(
            request.site,
            request.vm,
            request.remote_path,
            request.local_name,
        )
        _set_audit_target(http_request, file_path=normalized_path)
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
    requested_path = posixpath.join(remote_dir.rstrip("/") or "/", filename)
    _set_audit_target(
        request,
        resource_type="remote_file",
        site=site,
        vm=vm,
        file_path=requested_path,
    )
    require_remote_access(request, site)
    source = tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024)
    try:
        async for chunk in request.stream():
            source.write(chunk)
        source.seek(0)
        remote_path, size = await asyncio.to_thread(upload_remote_file, site, vm, remote_dir, filename, source)
        _set_audit_target(request, file_path=remote_path)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    finally:
        source.close()

    return {"remote_path": remote_path, "size": size}


@app.post("/api/sftp/create", summary="Create one remote file or directory")
async def sftp_create(
    payload: SftpCreateRequest,
    request: Request,
) -> dict[str, Union[bool, str]]:
    requested_path = posixpath.join(payload.parent_dir.rstrip("/") or "/", payload.name)
    _set_audit_target(
        request,
        resource_type="remote_directory" if payload.kind == "directory" else "remote_file",
        site=payload.site,
        vm=payload.vm,
        file_path=requested_path,
    )
    require_remote_access(request, payload.site)
    try:
        remote_path, is_dir = await asyncio.to_thread(
            create_remote_entry,
            payload.site,
            payload.vm,
            payload.parent_dir,
            payload.name,
            payload.kind,
        )
        _set_audit_target(request, file_path=remote_path)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {"remote_path": remote_path, "is_dir": is_dir}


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
    ],
    http_request: Request,
) -> dict[str, str]:
    requested_new_path = posixpath.join(posixpath.dirname(request.remote_path), request.new_name)
    _set_audit_target(
        http_request,
        resource_type="remote_file",
        site=request.site,
        vm=request.vm,
        file_path=request.remote_path,
        secondary_file_path=requested_new_path,
    )
    require_remote_access(http_request, request.site)
    try:
        new_path = rename_remote_path(request.site, request.vm, request.remote_path, request.new_name)
        _set_audit_target(http_request, secondary_file_path=new_path)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return {"remote_path": new_path}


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
    ],
    http_request: Request,
) -> dict[str, str]:
    _set_audit_target(
        http_request,
        resource_type="remote_file",
        site=request.site,
        vm=request.vm,
        file_path=request.remote_path,
    )
    require_remote_access(http_request, request.site)
    try:
        deleted_path = delete_remote_path(request.site, request.vm, request.remote_path)
        _set_audit_target(http_request, file_path=deleted_path)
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
    ],
    http_request: Request,
) -> RemoteFileContent:
    _set_audit_target(
        http_request,
        resource_type="remote_file",
        site=request.site,
        vm=request.vm,
        file_path=request.remote_path,
    )
    require_remote_access(http_request, request.site)
    try:
        path, content, size, modified_at, is_utf8, requires_confirmation, preview_bytes_hex, preview_text = await asyncio.to_thread(
            read_remote_text_file,
            request.site,
            request.vm,
            request.remote_path,
            request.force_text,
        )
        _set_audit_target(http_request, file_path=path)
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
    ],
    http_request: Request,
) -> RemoteFileSaveResult:
    _set_audit_target(
        http_request,
        resource_type="remote_file",
        site=request.site,
        vm=request.vm,
        file_path=request.remote_path,
    )
    require_remote_access(http_request, request.site)
    try:
        path, backup_path, size = await asyncio.to_thread(
            save_remote_text_file,
            request.site,
            request.vm,
            request.remote_path,
            request.content,
            request.use_sudo,
        )
        _set_audit_target(http_request, file_path=path, secondary_file_path=backup_path)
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
    ],
    http_request: Request,
) -> RemoteFileDiffResult:
    _set_audit_target(
        http_request,
        resource_type="remote_file",
        site=request.site,
        vm=request.vm,
        file_path=request.left_path,
        secondary_file_path=request.right_path,
    )
    require_remote_access(http_request, request.site)
    try:
        left_path, right_path, diff = await asyncio.to_thread(
            diff_remote_text_files,
            request.site,
            request.vm,
            request.left_path,
            request.right_path,
        )
        _set_audit_target(http_request, file_path=left_path, secondary_file_path=right_path)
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
    ],
    http_request: Request,
) -> RemoteFileDiffResult:
    _set_audit_target(
        http_request,
        resource_type="remote_file",
        site=request.site,
        vm=request.vm,
        file_path=request.left_path,
    )
    require_remote_access(http_request, request.site)
    try:
        left_path, right_path, diff = await asyncio.to_thread(
            diff_remote_text_with_content,
            request.site,
            request.vm,
            request.left_path,
            request.right_label,
            request.content,
        )
        _set_audit_target(http_request, file_path=left_path)
    except (FileNotFoundError, KeyError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return RemoteFileDiffResult(left_path=left_path, right_path=right_path, diff=diff)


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
) -> Union[tuple[audit.AuditUser, str], None]:
    if not _websocket_origin_allowed(websocket):
        await audit.record_operation(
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
    audit_target = audit.AuditTarget(
        resource_type="action",
        site=site,
        vm=vm,
        service=service,
        target_action=action,
    )
    _populate_ssh_audit_target(audit_target)
    authenticated = await _authenticate_websocket(websocket, "websocket.execute", audit_target)
    if authenticated is None:
        return
    user, session_token = authenticated
    if not await _authorize_websocket_site(websocket, user, audit_target, remote_access=False):
        return

    started_at = time.monotonic()
    status_code = 200
    success = True
    error_message = None
    await websocket.accept()
    try:
        raw_variables = websocket.query_params.get("variables", "{}")
        variables = json.loads(raw_variables)
        if not isinstance(variables, dict):
            variables = {}
        audit_target.variable_names = sorted(str(key) for key in variables)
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
                {str(k): str(v) for k, v in variables.items()},
                reveal_command=user.is_dev,
                stop_event=stop_event,
            ),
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
            user=user,
            method="WEBSOCKET",
            path=websocket.url.path,
            route="/ws/execute/{site}/{vm}/{service}/{action}",
            status_code=status_code,
            success=success,
            client_ip=_client_ip(websocket),
            duration_ms=round((time.monotonic() - started_at) * 1000),
            target=audit_target,
            error_message=error_message,
        )


@app.websocket("/ws/shell/{site}/{vm}/{service}")
async def shell_ws(websocket: WebSocket, site: str, vm: str, service: str) -> None:
    audit_target = audit.AuditTarget(resource_type="shell", site=site, vm=vm, service=service)
    _populate_ssh_audit_target(audit_target)
    authenticated = await _authenticate_websocket(websocket, "websocket.service_shell", audit_target)
    if authenticated is None:
        return
    user, session_token = authenticated
    if not await _authorize_websocket_site(websocket, user, audit_target, remote_access=True):
        return

    started_at = time.monotonic()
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
            user=user,
            method="WEBSOCKET",
            path=websocket.url.path,
            route="/ws/shell/{site}/{vm}/{service}",
            status_code=status_code,
            success=success,
            client_ip=_client_ip(websocket),
            duration_ms=round((time.monotonic() - started_at) * 1000),
            target=audit_target,
            error_message=error_message,
        )


@app.websocket("/ws/shell/{site}/{vm}")
async def vm_shell_ws(websocket: WebSocket, site: str, vm: str) -> None:
    audit_target = audit.AuditTarget(resource_type="shell", site=site, vm=vm)
    _populate_ssh_audit_target(audit_target)
    authenticated = await _authenticate_websocket(websocket, "websocket.vm_shell", audit_target)
    if authenticated is None:
        return
    user, session_token = authenticated
    if not await _authorize_websocket_site(websocket, user, audit_target, remote_access=True):
        return

    started_at = time.monotonic()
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
            user=user,
            method="WEBSOCKET",
            path=websocket.url.path,
            route="/ws/shell/{site}/{vm}",
            status_code=status_code,
            success=success,
            client_ip=_client_ip(websocket),
            duration_ms=round((time.monotonic() - started_at) * 1000),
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

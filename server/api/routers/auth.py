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
"""Bearer-token authentication endpoints."""

import asyncio
import time
from datetime import datetime, timezone

from ..session_auth import session_token
from fastapi import APIRouter, HTTPException, Request, Response

from ... import audit, oss_jobs, oss_pool
from ...models import AuthUserResponse, LoginRequest, LoginResponse
from ..audit_context import client_ip
from ..dependencies import request_user
from ..tags import AUTH
from .oss import pool_owner


router = APIRouter(tags=[AUTH])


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
        read_only=user.is_read_only,
        file_access_all_sites=user.file_access_all_sites,
        file_access_sites=sorted(user.file_access_sites),
        oss_access_all_sites=user.oss_access_all_sites,
        oss_access_sites=sorted(user.oss_access_sites),
        oss_read_only_all_sites=user.oss_read_only_all_sites,
        oss_read_only_sites=sorted(user.oss_read_only_sites),
        sites=sorted(user.sites),
        navigation_all_sites=user.navigation_all_sites,
        navigation_sites=sorted(user.navigation_sites),
        remote_access_sites=sorted(user.remote_access_sites),
    )


@router.post("/api/auth/login", response_model=LoginResponse, include_in_schema=False)
@router.post(
    "/login", response_model=LoginResponse,
    summary="Log in and create a Bearer session token",
    description="Copy access_token from the response into Swagger Authorize. Send Authorization: Bearer <token> on subsequent requests.",
)
async def login(
    credentials: LoginRequest,
    request: Request,
    response: Response,
) -> LoginResponse:
    started_monotonic = time.monotonic()
    operation_started_at = datetime.now(timezone.utc)
    login_path = request.url.path
    ad_domain = credentials.dc.strip()
    username = credentials.name.strip()
    if not ad_domain or not username:
        raise HTTPException(status_code=400, detail="AD domain and username are required.")

    try:
        user = await audit.authenticate_user(ad_domain, username, credentials.pwd)
    except audit.AuthenticationServiceError as exc:
        await audit.record_operation(
            started_at=operation_started_at,
            user=None,
            ad_domain=ad_domain,
            username=username,
            method="POST",
            path=login_path,
            route=login_path,
            status_code=502,
            success=False,
            client_ip=client_ip(request),
            duration_ms=round((time.monotonic() - started_monotonic) * 1000),
            target=audit.AuditTarget(resource_type="authentication"),
            error_message=str(exc),
        )
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    if user is None:
        await audit.record_operation(
            started_at=operation_started_at,
            user=None,
            ad_domain=ad_domain,
            username=username,
            method="POST",
            path=login_path,
            route=login_path,
            status_code=401,
            success=False,
            client_ip=client_ip(request),
            duration_ms=round((time.monotonic() - started_monotonic) * 1000),
            target=audit.AuditTarget(resource_type="authentication"),
            error_message="Invalid credentials or account is not authorized.",
        )
        raise HTTPException(status_code=401, detail="Invalid credentials or account is not authorized.")

    user, token = await audit.create_session(user)
    await audit.record_operation(
        started_at=operation_started_at,
        user=user,
        method="POST",
        path=login_path,
        route=login_path,
        status_code=200,
        success=True,
        client_ip=client_ip(request),
        duration_ms=round((time.monotonic() - started_monotonic) * 1000),
        target=audit.AuditTarget(resource_type="authentication"),
    )
    response.headers["Cache-Control"] = "no-store"
    return LoginResponse(**_auth_user_response(user).model_dump(), access_token=token)


@router.get("/api/auth/me", response_model=AuthUserResponse, summary="Get the authenticated user")
def get_authenticated_user(request: Request) -> AuthUserResponse:
    return _auth_user_response(request_user(request))


@router.post("/api/auth/logout", summary="End the current authenticated session")
async def logout(request: Request, response: Response) -> dict[str, str]:
    owner = pool_owner(request)
    await audit.revoke_session(session_token(request))
    oss_jobs.store.stop(owner=owner)
    await asyncio.to_thread(oss_pool.close_clients, owner=owner)
    return {"status": "logged_out"}

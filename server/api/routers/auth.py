"""Session-cookie authentication endpoints."""

import time
from datetime import datetime, timezone

from fastapi import APIRouter, HTTPException, Request, Response

from ... import audit
from ...models import AuthUserResponse, LoginRequest
from ..audit_context import client_ip
from ..dependencies import request_user
from ..tags import AUTH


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
        sites=sorted(user.sites),
        remote_access_sites=sorted(user.remote_access_sites),
    )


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


@router.post(
    "/api/auth/login",
    response_model=AuthUserResponse,
    include_in_schema=False,
)
@router.post(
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
    _set_session_cookie(response, token)
    return _auth_user_response(user)


@router.get("/api/auth/me", response_model=AuthUserResponse, summary="Get the authenticated user")
def get_authenticated_user(request: Request) -> AuthUserResponse:
    return _auth_user_response(request_user(request))


@router.post("/api/auth/logout", summary="End the current authenticated session")
async def logout(request: Request, response: Response) -> dict[str, str]:
    await audit.revoke_session(request.cookies.get(audit.session_cookie_name()))
    _delete_session_cookie(response)
    return {"status": "logged_out"}

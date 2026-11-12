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
"""Authentication and operation-audit middleware."""

import asyncio
import contextlib
import time
from datetime import datetime, timezone

from .session_auth import session_token
from fastapi import Request
from fastapi.responses import JSONResponse

from .. import audit
from .audit_context import client_ip, resource_type_for_path


PUBLIC_API_PATHS = {
    "/api/auth/login",
}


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

        started_monotonic = time.monotonic()
        operation_started_at = datetime.now(timezone.utc)
        user = await audit.get_session_user(session_token(request))
        if user is None:
            await audit.record_operation(
                started_at=operation_started_at,
                user=None,
                method=request.method,
                path=request.url.path,
                route=request.url.path,
                status_code=401,
                success=False,
                client_ip=client_ip(request),
                duration_ms=round((time.monotonic() - started_monotonic) * 1000),
                target=audit.AuditTarget(resource_type=resource_type_for_path(request.url.path)),
            )
            response = JSONResponse(status_code=401, content={"detail": "Authentication required."})
            await response(scope, receive, send)
            return

        state = scope.setdefault("state", {})
        state["audit_user"] = user
        state["audit_target"] = audit.AuditTarget(resource_type=resource_type_for_path(request.url.path))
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
                started_at=operation_started_at,
                user=user,
                method=request.method,
                path=request.url.path,
                route=route_path,
                status_code=status_code,
                success=response_complete and status_code < 400,
                client_ip=client_ip(request),
                duration_ms=round((time.monotonic() - started_monotonic) * 1000),
                target=target,
                error_message=error_message,
            )

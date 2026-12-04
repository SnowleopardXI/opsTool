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
"""Shared authentication, authorization, and config-view dependencies."""

import re

from fastapi import HTTPException, Request
from starlette.requests import HTTPConnection

from .. import audit
from ..models import ActionConfig, HealthCheckConfig, ServiceConfig, SiteConfig, VMConfig


def request_user(request: Request) -> audit.AuditUser:
    user = getattr(request.state, "audit_user", None)
    if not isinstance(user, audit.AuditUser):
        raise HTTPException(status_code=401, detail="Authentication required.")
    return user


def require_dev_user(request: Request) -> audit.AuditUser:
    user = request_user(request)
    if not user.is_dev:
        raise HTTPException(status_code=403, detail="This feature requires dev permission.")
    return user


def require_site_access(request: Request, site: str) -> audit.AuditUser:
    user = request_user(request)
    if not user.can_access_site(site):
        raise HTTPException(status_code=403, detail=f"You do not have access to site '{site}'.")
    return user


def require_remote_access(request: Request, site: str) -> audit.AuditUser:
    user = require_site_access(request, site)
    if not user.can_remote_access(site):
        raise HTTPException(
            status_code=403,
            detail=f"SSH are not enabled for site '{site}'.",
        )
    return user


def require_file_access(request: Request, site: str) -> audit.AuditUser:
    user = require_site_access(request, site)
    if not user.can_file_access(site):
        raise HTTPException(status_code=403, detail=f"File management is not enabled for site '{site}'.")
    return user


def require_oss_access(request: Request, site: str, *, write: bool = False) -> audit.AuditUser:
    user = require_site_access(request, site)
    if not user.can_oss_access(site):
        raise HTTPException(status_code=403, detail=f"OSS access is not enabled for site '{site}'.")
    if write and not user.can_oss_write(site):
        raise HTTPException(status_code=403, detail="OSS read-only access: changes are disabled.")
    return user


def require_local_admin(request: Request) -> audit.AuditUser:
    user = request_user(request)
    if not (user.is_dev or (user.is_local_admin and user.ad_domain.casefold() == audit.LOCAL_DOMAIN)):
        raise HTTPException(status_code=403, detail="This feature requires administrator permission.")
    return user


def _action_variables(action: object) -> dict[str, str]:
    if isinstance(action, str):
        return {}
    return dict(getattr(action, "variables", {}) or {})


def public_config(config: SiteConfig, include_remote_details: bool = False) -> SiteConfig:
    return SiteConfig(
        site=config.site,
        link_groups=config.link_groups,
        tag=config.tag,
        vms={
            vm_name: VMConfig(
                ip=vm.ip,
                user="",
                port=0,
                password=None,
                key=None,
                jump_site=vm.jump_site,
                jump_vm=vm.jump_vm,
                health_check=HealthCheckConfig(
                    script="",
                    script_id=vm.health_check.script_id,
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
                            script_id=service.health_check.script_id,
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
    if not user.can_access_site(config.site):
        if not user.can_navigate_site(config.site):
            raise HTTPException(status_code=403, detail="Site access denied.")
        return SiteConfig(site=config.site, tag=config.tag, link_groups=config.link_groups)
    if user.is_dev:
        return config
    return public_config(config, include_remote_details=user.can_remote_access(config.site) or user.can_file_access(config.site))

# POST endpoints that only inspect remote content or release the caller's resources.
READ_ONLY_POST_PATHS = frozenset({
    "/api/auth/logout", "/api/sftp/list", "/api/sftp/download",
    "/api/sftp/disconnect", "/api/remote-file/read", "/api/remote-file/diff",
    "/api/remote-file/diff-content", "/api/connections/ssh/close-all",
    "/api/connections/sftp/close-all",
    "/api/oss/disconnect",
})

async def enforce_read_only(request: HTTPConnection) -> None:
    if request.scope["type"] != "http":
        return
    user = getattr(request.state, "audit_user", None)
    if not isinstance(user, audit.AuditUser) or not user.is_read_only:
        return
    if request.method in {"GET", "HEAD", "OPTIONS"}:
        return
    if request.method == "POST" and request.url.path in READ_ONLY_POST_PATHS:
        return
    if request.method == "POST" and re.fullmatch(r"/api/announcements/[1-9]\d*/read", request.url.path):
        return
    if request.method == "POST" and re.fullmatch(
        r"/api/oss/[^/]+/[^/]+/(?:batch/(?:query|download)|jobs/[^/]+/stop)", request.url.path,
    ):
        return
    raise HTTPException(status_code=403, detail="Read-only access: changes and execution are disabled.")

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
"""Helpers for attaching operation-specific details to audit records."""

from typing import Union

from fastapi import Request, WebSocket

from .. import audit, config_store


def client_ip(connection: Union[Request, WebSocket]) -> str:
    return connection.client.host if connection.client else ""


def populate_ssh_audit_target(target: audit.AuditTarget) -> None:
    if target.site is None or target.vm is None:
        return
    try:
        vm = config_store.load_config(target.site).vms[target.vm]
    except (FileNotFoundError, KeyError):
        return
    target.ssh_user = vm.user
    target.ssh_host = vm.ip
    target.ssh_port = vm.port


def resource_type_for_path(path: str) -> str:
    if path.startswith("/api/auth/"):
        return "authentication"
    if path.startswith("/api/users") or path.startswith("/api/groups"):
        return "user"
    if path.startswith("/api/sftp/") or path.startswith("/api/remote-file/"):
        return "remote_file"
    if path.startswith("/api/oss/"):
        return "oss"
    if path.startswith("/api/configs"):
        return "config"
    if path.startswith("/api/scripts"):
        return "script"
    if path.startswith("/api/debug/connections") or path.startswith("/api/connections/"):
        return "connection"
    if path.startswith("/api/audit/"):
        return "audit"
    return "request"


def set_audit_target(request: Request, **values: object) -> audit.AuditTarget:
    target = getattr(request.state, "audit_target", None)
    if not isinstance(target, audit.AuditTarget):
        target = audit.AuditTarget(resource_type=resource_type_for_path(request.url.path))
        request.state.audit_target = target
    for name, value in values.items():
        if value is not None:
            setattr(target, name, value)
    return target

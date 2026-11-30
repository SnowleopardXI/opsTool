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
"""SSH/SFTP connection inspection and connection-export endpoints."""

from typing_extensions import Annotated

from fastapi import APIRouter, HTTPException, Path as ApiPath, Query, Request
from fastapi.responses import Response

from ... import audit, config_store, oss_pool
from ...connection_debug import close_connection, close_connections_for_owner, list_connections
from ...connection_exports import (
    ConnectionExportError,
    connection_info,
    connection_script,
    private_key_export,
    safe_export_stem,
)
from ...models import VMConfig, VMConnectionInfo
from ...sftp_pool import close_sftp_pool_connection, close_sftp_pool_user, list_sftp_pool_connections
from ..audit_context import set_audit_target
from ..dependencies import require_dev_user, require_local_admin, require_site_access, request_user
from ..tags import CONNECTIONS


router = APIRouter(tags=[CONNECTIONS])


@router.get("/api/exports/sites.zip", summary="Export Site inventories, URLs, OSS credentials, actions, shared scripts and private keys", response_class=Response)
def export_sites_zip(request: Request) -> Response:
    from ...site_exports import inventory_zip

    set_audit_target(request, resource_type="site_inventory_export")
    user = require_local_admin(request)
    if not user.is_dev and not config_store.load_ssh_config().allow_private_key_export:
        raise HTTPException(403, "Private-key export is disabled in configs/ssh.json.")
    configs = config_store.load_all_configs()
    for site in configs:
        require_site_access(request, site)
    try:
        content = inventory_zip(configs, config_store.load_scripts())
    except ConnectionExportError as exc:
        raise HTTPException(422, str(exc)) from None
    return Response(content, media_type="application/zip", headers={
        "Content-Disposition": 'attachment; filename="site-inventory.zip"',
        "Cache-Control": "no-store, private",
        "Pragma": "no-cache",
    })


@router.get("/api/connections/ssh/session-policy", summary="Get browser SSH inactivity policy")
def ssh_session_policy(request: Request) -> dict[str, int]:
    request_user(request)
    settings = config_store.load_ssh_config()
    return {
        "idle_timeout_seconds": settings.ssh_page_idle_timeout_seconds,
        "prompt_timeout_seconds": settings.ssh_page_idle_prompt_timeout_seconds,
    }


@router.post("/api/connections/ssh/close-all", summary="Close all SSH connections owned by the current user")
def close_current_user_ssh_connections(request: Request) -> dict[str, int]:
    user = request_user(request)
    return {"closed_ssh": close_connections_for_owner(user.id)}


@router.post("/api/connections/sftp/close-all", summary="Close all SFTP connections owned by the current user")
def close_current_user_sftp_connections(request: Request) -> dict[str, int]:
    user = request_user(request)
    return {"closed_sftp": close_sftp_pool_user(user.id)}


@router.get("/api/debug/connections", summary="List SSH, pooled SFTP and MinIO/OSS clients")
async def debug_connections(request: Request) -> dict[str, list[dict[str, object]]]:
    user = require_dev_user(request)
    result = {
        "ssh": [connection for connection in list_connections() if user.can_remote_access(str(connection.get("site") or ""))],
        "sftp": [
            connection
            for connection in list_sftp_pool_connections()
            if user.can_remote_access(str(connection.get("site") or ""))
        ],
        "oss": [
            connection for connection in oss_pool.list_clients()
            if user.can_oss_access(str(connection.get("site") or ""))
        ],
    }
    owners = {}
    for connection in result["ssh"] + result["sftp"] + result["oss"]:
        owner_id = connection.get("owner_user_id")
        if isinstance(owner_id, int) and owner_id not in owners:
            if owner_id == user.id:
                owners[owner_id] = {"name": user.username, "dc": user.ad_domain, "display_name": user.display_name}
            else:
                owners[owner_id] = await audit.get_user(owner_id) or {}
        owner = owners.get(owner_id, {})
        connection["owner_username"] = "/".join(filter(None, [owner.get("dc"), owner.get("name")]))
        connection["owner_display_name"] = owner.get("display_name", "")
    return result


@router.post("/api/debug/connections/ssh/{connection_id}/close", summary="Close one active SSH/action connection")
def debug_close_ssh_connection(connection_id: str, request: Request) -> dict[str, object]:
    user = require_dev_user(request)
    connection = next((item for item in list_connections() if item.get("id") == connection_id), None)
    if connection is None:
        raise HTTPException(status_code=404, detail="SSH connection not found.")
    if not user.can_remote_access(str(connection.get("site") or "")):
        raise HTTPException(status_code=403, detail="You do not have access to this connection.")
    return {"closed": close_connection(connection_id)}


@router.post("/api/debug/connections/sftp/{connection_id}/close", summary="Close one pooled SFTP connection")
def debug_close_sftp_connection(connection_id: str, request: Request) -> dict[str, object]:
    user = require_dev_user(request)
    connection = next((item for item in list_sftp_pool_connections() if item.get("id") == connection_id), None)
    if connection is None:
        raise HTTPException(status_code=404, detail="SFTP connection not found.")
    if not user.can_remote_access(str(connection.get("site") or "")):
        raise HTTPException(status_code=403, detail="You do not have access to this connection.")
    return {"closed": close_sftp_pool_connection(connection_id)}


@router.post("/api/debug/connections/close-all", summary="Close all debug-managed SSH, SFTP and MinIO/OSS clients")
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
    oss_ids = [
        str(connection["id"]) for connection in oss_pool.list_clients()
        if user.can_oss_access(str(connection.get("site") or ""))
    ]
    closed_oss = sum(1 for connection_id in oss_ids if oss_pool.close_client(connection_id))
    return {"closed_ssh": closed_ssh, "closed_sftp_pool": closed_sftp > 0, "closed_oss": closed_oss}


@router.post("/api/debug/connections/oss/{connection_id}/close", summary="Close one pooled MinIO/OSS client")
def debug_close_oss_connection(connection_id: str, request: Request) -> dict[str, object]:
    user = require_dev_user(request)
    connection = next((item for item in oss_pool.list_clients() if item["id"] == connection_id), None)
    if connection is None:
        raise HTTPException(status_code=404, detail="OSS connection not found.")
    if not user.can_oss_access(str(connection["site"])):
        raise HTTPException(status_code=403, detail="You do not have access to this connection.")
    set_audit_target(request, resource_type="oss", site=str(connection["site"]), target_action=str(connection["instance"]))
    return {"closed": oss_pool.close_client(connection_id)}


def _exportable_vm(site: str, vm_name: str, request: Request) -> VMConfig:
    require_dev_user(request)
    require_site_access(request, site)
    try:
        return config_store.load_config(site).vms[vm_name]
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"VM '{vm_name}' does not exist in site '{site}'.") from exc


@router.get(
    "/api/configs/{site}/vms/{vm}/connection",
    response_model=VMConnectionInfo,
    summary="Get VM connection methods and script links",
    responses={
        200: {
            "description": "VM connection metadata without the password or private-key contents",
        }
    },
)
def get_vm_connection(
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    vm: Annotated[str, ApiPath(min_length=1, description="VM name", examples=["vm-web-01"])],
    request: Request,
) -> VMConnectionInfo:
    set_audit_target(request, resource_type="vm_connection", site=site, vm=vm)
    target_vm = _exportable_vm(site, vm, request)
    try:
        return connection_info(site, vm, target_vm)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.get(
    "/api/configs/{site}/vms/{vm}/connection/script",
    summary="Dump a VM connection script for OpenSSH or PuTTY",
    response_class=Response,
)
def dump_vm_connection_script(
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    vm: Annotated[str, ApiPath(min_length=1, description="VM name", examples=["vm-web-01"])],
    request: Request,
    client: Annotated[str, Query(pattern="^(openssh|putty)$", description="SSH client script format")] = "openssh",
) -> Response:
    set_audit_target(request, resource_type="vm_connection_script", site=site, vm=vm)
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


@router.get(
    "/api/configs/{site}/vms/{vm}/connection/key",
    summary="Dump a configured OpenSSH or PuTTY private key (administrator)",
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
    site: Annotated[str, ApiPath(min_length=1, description="Site name")],
    vm: Annotated[str, ApiPath(min_length=1, description="VM name", examples=["vm-web-01"])],
    request: Request,
    key_format: Annotated[
        str,
        Query(alias="format", pattern="^(openssh|putty)$", description="Configured private-key format"),
    ] = "openssh",
) -> Response:
    set_audit_target(request, resource_type="vm_private_key", site=site, vm=vm)
    user = require_local_admin(request)
    if not user.is_dev and not config_store.load_ssh_config().allow_private_key_export:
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

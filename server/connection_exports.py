# code is far away from bugs with Hatsune Miku protecting
# With Miku's leek and song, bugs fade into silence.
#
# Miku Guardian in VsCode
#               39       39
#              ┏┓       ┏┓
#             ┏┛┻━━━━━━━┛┻┓
#         ♪━━━┫   ◕   ◕   ┣━━━♪
#             ┃     ▽     ┃
#             ┃  ネギ ミク ┃
#             ┗━┓       ┏━┛
#               ┃       ┗━━━━━┓
#               ┃  Sing Code  ┣━┓
#               ┃  Kill BUGs  ┏━┛
#               ┃  Build OK   ┃
#               ┗┓┓┏━━━━━━━┳┓┏┛
#                ┃┫┫       ┃┫┫
#                ┗┻┛       ┗┻┛
#
#         ♪ Miku Miku ni shite ageru ♪
"""Generate VM connection metadata and helper scripts."""
from __future__ import annotations

import re
import shlex
from pathlib import Path
from urllib.parse import quote

from .models import VMConfig, VMConnectionInfo


class ConnectionExportError(ValueError):
    pass


def safe_export_stem(site: str, vm_name: str) -> str:
    value = re.sub(r"[^A-Za-z0-9_.-]+", "-", f"{site}-{vm_name}").strip("-.")
    return value or "vm"


def _ssh_target(vm: VMConfig) -> str:
    return f"{vm.user}@{vm.ip}"


def _download_urls(site: str, vm_name: str, has_openssh_key: bool, has_putty_key: bool) -> dict[str, str]:
    root = f"/api/configs/{quote(site, safe='')}/vms/{quote(vm_name, safe='')}/connection"
    downloads = {
        "openssh_script": f"{root}/script?client=openssh",
        "putty_script": f"{root}/script?client=putty",
    }
    if has_openssh_key:
        downloads["openssh_key"] = f"{root}/key?format=openssh"
    if has_putty_key:
        downloads["putty_key"] = f"{root}/key?format=putty"
    return downloads


def connection_info(site: str, vm_name: str, vm: VMConfig) -> VMConnectionInfo:
    stem = safe_export_stem(site, vm_name)
    target = _ssh_target(vm)
    has_key = bool(vm.key and vm.key.strip())
    has_putty_key = bool(vm.putty_key and vm.putty_key.strip())

    authentication_methods = []
    if has_key or has_putty_key:
        authentication_methods.append("private_key")
    if vm.password and vm.password.strip():
        authentication_methods.append("password")

    commands = {
        "openssh": f"ssh -i {shlex.quote(f'./{stem}.openssh.key')} -p {vm.port} {shlex.quote(target)}",
        "putty": f'putty.exe -ssh "{target}" -P {vm.port} -i ".\\{stem}.ppk"',
    }
    return VMConnectionInfo(
        site=site,
        vm=vm_name,
        host=vm.ip,
        port=vm.port,
        user=vm.user,
        uri=f"ssh://{quote(vm.user, safe='')}@{'[' + vm.ip + ']' if ':' in vm.ip else vm.ip}:{vm.port}",
        authentication_methods=authentication_methods,
        has_password=bool(vm.password and vm.password.strip()),
        key_formats=[name for name, available in (("openssh", has_key), ("putty", has_putty_key)) if available],
        commands=commands,
        downloads=_download_urls(site, vm_name, has_key, has_putty_key),
    )


def connection_script(site: str, vm_name: str, vm: VMConfig, client: str) -> str:
    stem = safe_export_stem(site, vm_name)
    target = _ssh_target(vm)
    if client == "openssh":
        key_name = f"{stem}.openssh.key"
        return (
            "#!/usr/bin/env sh\n"
            "set -eu\n"
            'SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\n'
            f'exec ssh -i "$SCRIPT_DIR/{key_name}" -p {vm.port} {shlex.quote(target)} "$@"\n'
        )
    if client == "putty":
        return (
            "@echo off\r\n"
            f'putty.exe -ssh "{target}" -P {vm.port} -i "%~dp0{stem}.ppk" %*\r\n'
        )
    raise ConnectionExportError("client must be 'openssh' or 'putty'")


def _key_text(value: str, marker: str) -> str:
    value = value.strip()
    if marker in value:
        return value.rstrip("\r\n") + "\n"

    compact = "".join(value.split())
    if compact:
        import base64
        import binascii

        try:
            decoded = base64.b64decode(compact + ("=" * (-len(compact) % 4)), validate=True).decode("utf-8")
        except (binascii.Error, UnicodeDecodeError, ValueError):
            decoded = ""
        if marker in decoded:
            return decoded.rstrip("\r\n") + "\n"

    path = Path(value).expanduser()
    if not path.is_absolute():
        path = Path(__file__).resolve().parent.parent / path
    try:
        content = path.read_text(encoding="utf-8")
    except (OSError, UnicodeError) as exc:
        raise ConnectionExportError(f"Unable to read configured private key: {exc}") from exc
    if marker not in content:
        raise ConnectionExportError("Configured key content does not match the requested format.")
    return content.rstrip("\r\n") + "\n"


def private_key_export(vm: VMConfig, key_format: str) -> str:
    if key_format == "openssh":
        if not vm.key:
            raise ConnectionExportError("This VM does not have an OpenSSH private key configured.")
        return _key_text(vm.key, "PRIVATE KEY")
    if key_format == "putty":
        if not vm.putty_key:
            raise ConnectionExportError("This VM does not have a PuTTY PPK private key configured.")
        return _key_text(vm.putty_key, "PuTTY-User-Key-File-")
    raise ConnectionExportError("format must be 'openssh' or 'putty'")

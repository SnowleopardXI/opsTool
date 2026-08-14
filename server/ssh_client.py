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

import base64
import binascii
import contextlib
from io import StringIO
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
from typing import Callable, Optional

import paramiko

from .config_store import load_ssh_config
from .models import SshRuntimeConfig, VMConfig


ROOT_DIR = Path(__file__).resolve().parent.parent
ProgressCallback = Callable[[str], None]


def _configure_client(client: paramiko.SSHClient, settings: SshRuntimeConfig) -> paramiko.SSHClient:
    transport = client.get_transport()
    if transport is not None and settings.keepalive_seconds > 0:
        transport.set_keepalive(settings.keepalive_seconds)
    return client


def _normalize_secret(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    value = value.strip()
    return value or None


def _normalize_key_text(key: str) -> str:
    key = key.strip()
    if "," in key and key.startswith("data:"):
        key = key.split(",", 1)[1]
    return key


def _looks_like_path(key: str) -> bool:
    if "\n" in key or "PRIVATE KEY" in key:
        return False
    if len(key) > 260:
        return False
    return key.startswith(("~", ".", "/")) or "/" in key or "\\" in key


def _resolve_key_path(key: Optional[str]) -> Optional[str]:
    if not key:
        return None
    key = key.strip()
    if not _looks_like_path(key):
        return None
    path = Path(key).expanduser()
    if not path.is_absolute():
        path = ROOT_DIR / path
    return str(path)


def _decode_embedded_key(key: str) -> Optional[str]:
    key = _normalize_key_text(key)
    if "PRIVATE KEY" in key:
        return key

    compact = "".join(key.split())
    if not compact:
        return None
    padded = compact + ("=" * (-len(compact) % 4))
    try:
        decoded = base64.b64decode(padded, validate=True).decode("utf-8")
    except (binascii.Error, UnicodeDecodeError, ValueError):
        return None
    if "PRIVATE KEY" not in decoded:
        return None
    return decoded


def _parse_private_key(decoded: str, passphrase: Optional[str]) -> tuple[Optional[paramiko.PKey], list[str]]:
    key_classes = [
        key_class
        for key_class in (
            getattr(paramiko, "RSAKey", None),
            getattr(paramiko, "ECDSAKey", None),
            getattr(paramiko, "Ed25519Key", None),
            getattr(paramiko, "DSSKey", None),
        )
        if key_class is not None
    ]

    errors = []
    for key_class in key_classes:
        try:
            return key_class.from_private_key(StringIO(decoded), password=passphrase), errors
        except Exception as exc:
            errors.append(str(exc))
    return None, errors


def _rewrite_private_key(
    decoded: str,
    passphrase: Optional[str],
    keygen_timeout_seconds: float,
) -> Optional[str]:
    ssh_keygen = shutil.which("ssh-keygen")
    if not ssh_keygen:
        return None

    with tempfile.NamedTemporaryFile(
        mode="w",
        encoding="utf-8",
        newline="\n",
        prefix="maintain-tool-key-",
        dir=ROOT_DIR,
        delete=False,
    ) as temp_file:
        temp_file.write(decoded)
        key_path = Path(temp_file.name)

    try:
        key_path.write_text(decoded, encoding="utf-8", newline="\n")
        os.chmod(key_path, stat.S_IRUSR | stat.S_IWUSR)
        result = subprocess.run(
            [ssh_keygen, "-p", "-P", passphrase or "", "-N", passphrase or "", "-m", "PEM", "-f", str(key_path)],
            capture_output=True,
            text=True,
            input="\n\n",
            timeout=keygen_timeout_seconds,
            check=False,
        )
        if result.returncode != 0:
            return None
        return key_path.read_text(encoding="utf-8")
    finally:
        with contextlib.suppress(OSError):
            key_path.unlink()


def _load_key_from_json(
    key: Optional[str],
    passphrase: Optional[str],
    keygen_timeout_seconds: Optional[float] = None,
) -> Optional[paramiko.PKey]:
    if not key:
        return None

    passphrase = _normalize_secret(passphrase)

    decoded = _decode_embedded_key(key)
    if decoded is None:
        return None

    if "PRIVATE KEY" not in decoded:
        return None

    parsed_key, errors = _parse_private_key(decoded, passphrase)
    if parsed_key is not None:
        return parsed_key

    if keygen_timeout_seconds is None:
        keygen_timeout_seconds = load_ssh_config().keygen_timeout_seconds
    rewritten = _rewrite_private_key(decoded, passphrase, keygen_timeout_seconds)
    if rewritten is not None:
        parsed_key, rewritten_errors = _parse_private_key(rewritten, passphrase)
        if parsed_key is not None:
            return parsed_key
        errors.extend(rewritten_errors)

    raise ValueError(f"Unable to parse embedded SSH private key: {'; '.join(errors)}")


def _connect_with_key(
    vm: VMConfig,
    settings: SshRuntimeConfig,
    progress: Optional[ProgressCallback] = None,
) -> Optional[paramiko.SSHClient]:
    password = _normalize_secret(vm.password)
    progress = progress or (lambda _message: None)
    progress("checking SSH key configuration")
    pkey = _load_key_from_json(vm.key, password, settings.keygen_timeout_seconds)
    key_filename = None if pkey else _resolve_key_path(vm.key)
    if not pkey and not key_filename:
        progress("no SSH key configured")
        return None

    progress("trying SSH key authentication")
    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    client.connect(
        hostname=vm.ip,
        port=vm.port,
        username=vm.user,
        password=None,
        passphrase=password,
        pkey=pkey,
        key_filename=key_filename,
        look_for_keys=False,
        allow_agent=False,
        timeout=settings.connect_timeout_seconds,
        banner_timeout=settings.banner_timeout_seconds,
        auth_timeout=settings.auth_timeout_seconds,
    )
    progress("SSH key authentication succeeded")
    return _configure_client(client, settings)


def _connect_with_password(
    vm: VMConfig,
    settings: SshRuntimeConfig,
    progress: Optional[ProgressCallback] = None,
) -> paramiko.SSHClient:
    password = _normalize_secret(vm.password)
    progress = progress or (lambda _message: None)
    if password is None:
        raise ValueError("SSH password is not configured and key authentication failed")

    progress("trying SSH password authentication")
    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    client.connect(
        hostname=vm.ip,
        port=vm.port,
        username=vm.user,
        password=password,
        look_for_keys=False,
        allow_agent=False,
        timeout=settings.connect_timeout_seconds,
        banner_timeout=settings.banner_timeout_seconds,
        auth_timeout=settings.auth_timeout_seconds,
    )
    progress("SSH password authentication succeeded")
    return _configure_client(client, settings)


def open_ssh_client(vm: VMConfig, progress: Optional[ProgressCallback] = None) -> paramiko.SSHClient:
    progress = progress or (lambda _message: None)
    settings = load_ssh_config()
    key_error: Optional[Exception] = None
    try:
        key_client = _connect_with_key(vm, settings, progress)
        if key_client is not None:
            return key_client
    except Exception as exc:
        progress(f"SSH key authentication failed: {exc}")
        key_error = exc

    try:
        return _connect_with_password(vm, settings, progress)
    except Exception as exc:
        progress(f"SSH password authentication failed: {exc}")
        if key_error is not None:
            raise key_error
        raise

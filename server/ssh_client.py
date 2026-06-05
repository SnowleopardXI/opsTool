from __future__ import annotations

import base64
import binascii
from io import StringIO
from pathlib import Path
from typing import Optional

import paramiko

from .models import VMConfig


ROOT_DIR = Path(__file__).resolve().parent.parent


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


def _load_key_from_json(key: Optional[str], passphrase: Optional[str]) -> Optional[paramiko.PKey]:
    if not key:
        return None

    decoded = _decode_embedded_key(key)
    if decoded is None:
        return None

    if "PRIVATE KEY" not in decoded:
        return None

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
            return key_class.from_private_key(StringIO(decoded), password=passphrase)
        except Exception as exc:
            errors.append(str(exc))

    raise ValueError(f"Unable to parse base64 SSH private key: {'; '.join(errors)}")


def _connect_with_key(vm: VMConfig) -> Optional[paramiko.SSHClient]:
    pkey = _load_key_from_json(vm.key, vm.password)
    key_filename = None if pkey else _resolve_key_path(vm.key)
    if not pkey and not key_filename:
        return None

    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    client.connect(
        hostname=vm.ip,
        port=vm.port,
        username=vm.user,
        password=None,
        passphrase=vm.password,
        pkey=pkey,
        key_filename=key_filename,
        look_for_keys=False,
        allow_agent=False,
        timeout=15,
        banner_timeout=15,
        auth_timeout=15,
    )
    return client


def _connect_with_password(vm: VMConfig) -> paramiko.SSHClient:
    if not vm.password:
        raise ValueError("SSH password is not configured and key authentication failed")

    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    client.connect(
        hostname=vm.ip,
        port=vm.port,
        username=vm.user,
        password=vm.password,
        look_for_keys=False,
        allow_agent=False,
        timeout=15,
        banner_timeout=15,
        auth_timeout=15,
    )
    return client


def open_ssh_client(vm: VMConfig) -> paramiko.SSHClient:
    key_error: Optional[Exception] = None
    try:
        key_client = _connect_with_key(vm)
        if key_client is not None:
            return key_client
    except Exception as exc:
        key_error = exc

    try:
        return _connect_with_password(vm)
    except Exception:
        if key_error is not None:
            raise key_error
        raise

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
"""Global key catalog. Uses the same permission as the VM JSON tab."""

import asyncio
import base64
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field, field_validator
from cryptography.exceptions import UnsupportedAlgorithm
from cryptography.hazmat.primitives import serialization

from ... import config_store
from ..dependencies import request_user

router = APIRouter(prefix="/api/keys", tags=["Configs"])


def require_key_management(request: Request):
    user = request_user(request)
    if not (user.is_local_admin or user.is_dev):
        raise HTTPException(403, "This feature requires VM JSON configuration permission.")
    return user


class KeyAlias(BaseModel):
    alias: str = Field(min_length=1, max_length=100)

    @field_validator("alias")
    @classmethod
    def validate_alias(cls, value):
        value = value.strip()
        if not value or any(ord(c) < 32 or c in "/\\" for c in value):
            raise ValueError("Enter a valid key alias without slashes or control characters")
        return value


class KeyUpload(KeyAlias):
    content: str = Field(min_length=1, max_length=131072)
    passphrase: str = Field(default="", max_length=1024)


def convert_key(content: str, passphrase: str) -> str:
    raw = content.strip().encode("utf-8")
    if b"PRIVATE KEY" not in raw:
        try:
            raw = base64.b64decode(raw, validate=True)
        except ValueError:
            raise ValueError("请上传 OpenSSH 或 PEM 私钥文件，不能上传公钥或服务器路径。") from None
    password = passphrase.encode() if passphrase else None
    try:
        loader = serialization.load_ssh_private_key if raw.startswith(b"-----BEGIN OPENSSH") else serialization.load_pem_private_key
        key = loader(raw, password=password)
        encryption = serialization.BestAvailableEncryption(password) if password else serialization.NoEncryption()
        normalized = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.OpenSSH, encryption)
        return base64.b64encode(normalized).decode("ascii")
    except (ValueError, TypeError, UnsupportedAlgorithm):
        # Never include parser details or uploaded key material in API errors.
        raise ValueError("无法转换私钥：请检查私钥格式和口令（支持 OpenSSH / PEM / Base64）。") from None


def key_format(value: str) -> str:
    try:
        decoded = base64.b64decode(value, validate=True).decode("utf-8")
    except (ValueError, UnicodeDecodeError):
        decoded = value
    return "putty" if "PuTTY-User-Key-File-" in decoded or value.lower().endswith(".ppk") else "openssh"


def catalog():
    with config_store._key_store_lock():
        return [{"alias": alias, "format": key_format(value)}
                for alias, value in config_store._load_keys().items()]


@router.get("")
async def list_keys(request: Request):
    require_key_management(request)
    return catalog()


@router.post("", status_code=201)
async def upload_key(payload: KeyUpload, request: Request):
    require_key_management(request)
    try:
        converted = await asyncio.to_thread(convert_key, payload.content, payload.passphrase)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    config_store.ensure_config_dir()
    with config_store._key_store_lock():
        keys = config_store._load_keys()
        if payload.alias in keys:
            raise HTTPException(409, "密钥别名已存在，请使用其他别名。")
        keys[payload.alias] = converted
        config_store._write_keys(keys)
    return {"alias": payload.alias, "format": "openssh"}


@router.get("/{alias}/references")
async def key_references(alias: str, request: Request):
    require_key_management(request)
    try:
        usages = config_store.get_global_key_usages(alias)
    except config_store.GlobalKeyNotFoundError:
        raise HTTPException(404, "密钥不存在。") from None
    return {"alias": alias, "usages": usages}


@router.patch("/{alias}")
async def rename_key(alias: str, payload: KeyAlias, request: Request):
    require_key_management(request)
    try:
        value = config_store.rename_global_key(alias, payload.alias)
    except config_store.GlobalKeyNotFoundError:
        raise HTTPException(404, "密钥不存在。") from None
    except config_store.ConfigAlreadyExistsError:
        raise HTTPException(409, "密钥别名已存在，请使用其他别名。") from None
    return {"alias": payload.alias, "format": key_format(value)}


@router.delete("/{alias}")
async def delete_key(alias: str, request: Request):
    require_key_management(request)
    try:
        config_store.delete_global_key(alias)
    except config_store.GlobalKeyNotFoundError:
        raise HTTPException(404, "密钥不存在。") from None
    except config_store.GlobalKeyInUseError as exc:
        references = "、".join(exc.references[:5])
        if len(exc.references) > 5:
            references += f" 等 {len(exc.references)} 个 VM"
        raise HTTPException(409, f"密钥仍被 VM 使用（{references}），请先修改这些 VM 的密钥配置。") from None
    return {"status": "deleted"}

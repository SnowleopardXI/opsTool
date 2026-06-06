from __future__ import annotations

import posixpath
import stat
from pathlib import PurePosixPath
from typing import BinaryIO, Iterator, Optional

from .config_store import load_config
from .models import SftpEntry
from .ssh_client import open_ssh_client


DOWNLOAD_CHUNK_SIZE = 1024 * 1024


def _remote_join(base: str, name: str) -> str:
    if base in ("", "."):
        return name
    return posixpath.join(base, name)


def _safe_local_name(remote_path: str, local_name: Optional[str]) -> str:
    candidate = local_name or PurePosixPath(remote_path).name
    if not candidate or candidate in (".", "..") or "/" in candidate or "\\" in candidate:
        raise ValueError("local_name must be a plain file name")
    return candidate


def list_remote_path(site: str, vm_name: str, remote_path: str) -> list[SftpEntry]:
    config = load_config(site)
    vm = config.vms[vm_name]
    client = open_ssh_client(vm)
    try:
        sftp = client.open_sftp()
        try:
            entries = []
            for attr in sftp.listdir_attr(remote_path):
                is_dir = str(attr.longname).startswith("d")
                name = attr.filename
                entries.append(
                    SftpEntry(
                        name=name,
                        path=_remote_join(remote_path, name),
                        is_dir=is_dir,
                        size=attr.st_size or 0,
                        modified_at=attr.st_mtime,
                    )
                )
            return sorted(entries, key=lambda item: (not item.is_dir, item.name.lower()))
        finally:
            sftp.close()
    finally:
        client.close()


def open_remote_file_download(
    site: str,
    vm_name: str,
    remote_path: str,
    local_name: Optional[str],
) -> tuple[str, int, Iterator[bytes]]:
    config = load_config(site)
    vm = config.vms[vm_name]
    filename = _safe_local_name(remote_path, local_name)

    client = open_ssh_client(vm)
    try:
        sftp = client.open_sftp()
        try:
            attrs = sftp.stat(remote_path)
            if attrs.st_mode is not None and stat.S_ISDIR(attrs.st_mode):
                raise ValueError("remote_path must be a file")
            remote_file = sftp.open(remote_path, "rb")
        except Exception:
            sftp.close()
            raise
    except Exception:
        client.close()
        raise

    def chunks() -> Iterator[bytes]:
        try:
            while True:
                data = remote_file.read(DOWNLOAD_CHUNK_SIZE)
                if not data:
                    break
                yield data
        finally:
            remote_file.close()
            sftp.close()
            client.close()

    return filename, attrs.st_size or 0, chunks()


def upload_remote_file(
    site: str,
    vm_name: str,
    remote_dir: str,
    filename: str,
    source: BinaryIO,
) -> tuple[str, int]:
    config = load_config(site)
    vm = config.vms[vm_name]
    safe_name = _safe_local_name(filename, filename)
    remote_path = _remote_join(remote_dir, safe_name)

    client = open_ssh_client(vm)
    size = 0
    try:
        sftp = client.open_sftp()
        try:
            with sftp.open(remote_path, "wb") as remote_file:
                while True:
                    data = source.read(DOWNLOAD_CHUNK_SIZE)
                    if not data:
                        break
                    remote_file.write(data)
                    size += len(data)
        finally:
            sftp.close()
    finally:
        client.close()

    return remote_path, size


def rename_remote_path(site: str, vm_name: str, remote_path: str, new_name: str) -> str:
    config = load_config(site)
    vm = config.vms[vm_name]
    safe_name = _safe_local_name(remote_path, new_name)
    parent = posixpath.dirname(remote_path)
    new_path = _remote_join(parent, safe_name)

    client = open_ssh_client(vm)
    try:
        sftp = client.open_sftp()
        try:
            sftp.rename(remote_path, new_path)
        finally:
            sftp.close()
    finally:
        client.close()

    return new_path

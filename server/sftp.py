from __future__ import annotations

import posixpath
from pathlib import Path, PurePosixPath
from typing import Optional

from .config_store import load_config
from .models import DownloadResult, SftpEntry
from .ssh_client import open_ssh_client


ROOT_DIR = Path(__file__).resolve().parent.parent
DOWNLOAD_DIR = ROOT_DIR / "downloads"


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


def download_remote_file(
    site: str,
    vm_name: str,
    remote_path: str,
    local_name: Optional[str],
) -> DownloadResult:
    config = load_config(site)
    vm = config.vms[vm_name]
    local_dir = DOWNLOAD_DIR / site / vm_name
    local_dir.mkdir(parents=True, exist_ok=True)
    local_path = local_dir / _safe_local_name(remote_path, local_name)

    client = open_ssh_client(vm)
    try:
        sftp = client.open_sftp()
        try:
            sftp.get(remote_path, str(local_path))
        finally:
            sftp.close()
    finally:
        client.close()

    return DownloadResult(local_path=str(local_path), size=local_path.stat().st_size)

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

import posixpath
import shlex
import stat
import tempfile
from pathlib import PurePosixPath
from typing import BinaryIO, Iterator, Optional

from .models import SftpEntry
from .sftp_pool import SftpCommandSession, lease_sftp_command_connection, lease_sftp_connection


DOWNLOAD_CHUNK_SIZE = 1024 * 1024
DIRECTORY_READ_AHEADS = 50
GNU_FIND_UNAVAILABLE = 125
GNU_FIND_FIELDS = 6


def _remote_join(base: str, name: str) -> str:
    if base in ("", "."):
        return name
    return posixpath.join(base, name)


def _safe_local_name(remote_path: str, local_name: Optional[str]) -> str:
    candidate = local_name or PurePosixPath(remote_path).name
    if not candidate or candidate in (".", "..") or "/" in candidate or "\\" in candidate:
        raise ValueError("local_name must be a plain file name")
    return candidate


def _shell_path(remote_path: str) -> str:
    path = remote_path or "."
    if path.startswith("-"):
        path = f"./{path}"
    return shlex.quote(path)


def _command_error(action: str, exit_code: int, stderr: bytes) -> OSError:
    detail = stderr.decode("utf-8", errors="replace").strip()
    return OSError(detail or f"Remote {action} command failed with exit code {exit_code}")


def _list_remote_path_sftp(sftp, remote_path: str) -> list[SftpEntry]:
    entries = []
    # Complete pipelined READDIR responses before issuing synchronous link
    # queries, otherwise the two response streams can consume each other.
    attributes = list(sftp.listdir_iter(remote_path, read_aheads=DIRECTORY_READ_AHEADS))
    for attr in attributes:
        name = attr.filename
        path = _remote_join(remote_path, name)
        mode = attr.st_mode or 0
        is_symlink = stat.S_ISLNK(mode)
        symlink_target = None
        is_dir = stat.S_ISDIR(mode)
        if is_symlink:
            try:
                symlink_target = sftp.readlink(path)
                target_attr = sftp.stat(path)
                is_dir = target_attr.st_mode is not None and stat.S_ISDIR(target_attr.st_mode)
            except Exception:
                is_dir = False
        entries.append(SftpEntry(
            name=name,
            path=path,
            is_dir=is_dir,
            size=attr.st_size or 0,
            modified_at=attr.st_mtime,
            is_symlink=is_symlink,
            symlink_target=symlink_target,
        ))
    return sorted(entries, key=lambda item: (not item.is_dir, item.name.lower()))


def _list_remote_path_command(commands: SftpCommandSession, remote_path: str) -> Optional[list[SftpEntry]]:
    # GNU find gathers the same metadata as SFTP in one remote process. NUL
    # separators preserve whitespace and newlines in names and link targets.
    record_format = r"%f\0%y\0%Y\0%s\0%T@\0%l\0"
    command = (
        "if ! find --version >/dev/null 2>&1; then exit 125; fi; "
        f"LC_ALL=C find -H {_shell_path(remote_path)} -mindepth 1 -maxdepth 1 "
        f"-printf {shlex.quote(record_format)}"
    )
    result = commands.run(command)
    if result.exit_code == GNU_FIND_UNAVAILABLE:
        return None
    if result.exit_code != 0:
        raise _command_error("directory listing", result.exit_code, result.stderr)

    fields = result.stdout.split(b"\0")
    if fields and fields[-1] == b"":
        fields.pop()
    if len(fields) % GNU_FIND_FIELDS:
        raise OSError("Remote directory listing returned malformed metadata")

    entries = []
    for offset in range(0, len(fields), GNU_FIND_FIELDS):
        name_raw, kind_raw, target_kind_raw, size_raw, modified_raw, target_raw = fields[offset:offset + GNU_FIND_FIELDS]
        name = name_raw.decode("utf-8", errors="replace")
        kind = kind_raw.decode("ascii", errors="replace")
        target_kind = target_kind_raw.decode("ascii", errors="replace")
        try:
            size = int(size_raw)
            modified_at = int(float(modified_raw))
        except ValueError as exc:
            raise OSError("Remote directory listing returned invalid file metadata") from exc
        is_symlink = kind == "l"
        entries.append(SftpEntry(
            name=name,
            path=_remote_join(remote_path, name),
            is_dir=kind == "d" or (is_symlink and target_kind == "d"),
            size=size,
            modified_at=modified_at,
            is_symlink=is_symlink,
            symlink_target=target_raw.decode("utf-8", errors="replace") if is_symlink else None,
        ))
    return sorted(entries, key=lambda item: (not item.is_dir, item.name.lower()))


def list_remote_path(site: str, vm_name: str, remote_path: str, pool_owner: object = "shared") -> list[SftpEntry]:
    with lease_sftp_command_connection(site, vm_name, pool_owner) as (sftp, commands):
        entries = _list_remote_path_command(commands, remote_path)
        return entries if entries is not None else _list_remote_path_sftp(sftp, remote_path)


def open_remote_file_download(
    site: str,
    vm_name: str,
    remote_path: str,
    local_name: Optional[str],
    pool_owner: object = "shared",
) -> tuple[str, str, int, Iterator[bytes]]:
    path = remote_path.strip()
    if not path:
        raise ValueError("remote_path is required")
    normalized_path = posixpath.normpath(path)
    filename = _safe_local_name(normalized_path, local_name)
    local_file = tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024)
    copied_size = 0
    try:
        with lease_sftp_connection(site, vm_name, pool_owner) as (_, sftp):
            attrs = sftp.stat(normalized_path)
            if attrs.st_mode is not None and stat.S_ISDIR(attrs.st_mode):
                raise ValueError("remote_path must be a file")
            with sftp.open(normalized_path, "rb") as remote_file:
                while True:
                    data = remote_file.read(DOWNLOAD_CHUNK_SIZE)
                    if not data:
                        break
                    local_file.write(data)
                    copied_size += len(data)
        local_file.seek(0)
    except Exception:
        local_file.close()
        raise

    def chunks() -> Iterator[bytes]:
        try:
            while True:
                data = local_file.read(DOWNLOAD_CHUNK_SIZE)
                if not data:
                    break
                yield data
        finally:
            local_file.close()

    return normalized_path, filename, copied_size, chunks()


def upload_remote_file(
    site: str,
    vm_name: str,
    remote_dir: str,
    filename: str,
    source: BinaryIO,
    pool_owner: object = "shared",
) -> tuple[str, int]:
    safe_name = _safe_local_name(filename, filename)
    remote_path = _remote_join(remote_dir, safe_name)

    size = 0
    with lease_sftp_connection(site, vm_name, pool_owner) as (_, sftp):
        with sftp.open(remote_path, "wb") as remote_file:
            while True:
                data = source.read(DOWNLOAD_CHUNK_SIZE)
                if not data:
                    break
                remote_file.write(data)
                size += len(data)

    return remote_path, size


def create_remote_entry(
    site: str,
    vm_name: str,
    parent_dir: str,
    name: str,
    kind: str,
    pool_owner: object = "shared",
) -> tuple[str, bool]:
    if kind not in ("file", "directory"):
        raise ValueError("kind must be 'file' or 'directory'")
    safe_name = _safe_local_name(name, name)
    parent = parent_dir.strip() or "."
    remote_path = _remote_join(parent, safe_name)

    with lease_sftp_command_connection(site, vm_name, pool_owner) as (_, commands):
        quoted_path = _shell_path(remote_path)
        create = f"mkdir -- {quoted_path}" if kind == "directory" else f"( set -C; : > {quoted_path} )"
        result = commands.run(
            f"if [ -e {quoted_path} ] || [ -L {quoted_path} ]; then exit 17; fi; {create}"
        )
        if result.exit_code == 17:
            raise ValueError(f"'{safe_name}' already exists")
        if result.exit_code != 0:
            raise _command_error(f"create {kind}", result.exit_code, result.stderr)

    return remote_path, kind == "directory"


def rename_remote_path(
    site: str,
    vm_name: str,
    remote_path: str,
    new_name: str,
    pool_owner: object = "shared",
) -> str:
    safe_name = _safe_local_name(remote_path, new_name)
    parent = posixpath.dirname(remote_path)
    new_path = _remote_join(parent, safe_name)

    with lease_sftp_command_connection(site, vm_name, pool_owner) as (_, commands):
        quoted_new_path = _shell_path(new_path)
        result = commands.run(
            f"if [ -e {quoted_new_path} ] || [ -L {quoted_new_path} ]; then exit 17; fi; "
            f"mv -- {_shell_path(remote_path)} {quoted_new_path}"
        )
        if result.exit_code == 17:
            raise ValueError(f"'{safe_name}' already exists")
        if result.exit_code != 0:
            raise _command_error("move", result.exit_code, result.stderr)

    return new_path


def delete_remote_path(
    site: str,
    vm_name: str,
    remote_path: str,
    pool_owner: object = "shared",
) -> str:
    path = remote_path.strip()
    if not path:
        raise ValueError("remote_path is required")
    path = posixpath.normpath(path)

    with lease_sftp_command_connection(site, vm_name, pool_owner) as (_, commands):
        quoted_path = _shell_path(path)
        result = commands.run(
            f"if [ -d {quoted_path} ] && [ ! -L {quoted_path} ]; "
            f"then rmdir -- {quoted_path}; else rm -- {quoted_path}; fi"
        )
        if result.exit_code != 0:
            raise _command_error("delete", result.exit_code, result.stderr)

    return path

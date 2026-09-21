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

import contextlib
import difflib
import posixpath
import shlex
import stat
from datetime import datetime
from typing import Optional

from .config_store import load_config, load_ssh_config
from .sftp_pool import SftpCommandSession, lease_sftp_command_connection, lease_sftp_connection
from .sftp import readable_remote_path, _transfer_staging, _shell_path


MAX_TEXT_FILE_BYTES = 1 * 1024 * 1024
PREVIEW_BYTES = 128
TEXT_ENCODING = "utf-8"


class SudoSaveError(ValueError):
    pass


def _ensure_plain_remote_path(remote_path: str) -> str:
    path = remote_path.strip()
    if not path:
        raise ValueError("remote_path is required")
    return path


def _decode_text(data: bytes, remote_path: str) -> str:
    try:
        return data.decode(TEXT_ENCODING)
    except UnicodeDecodeError as exc:
        raise ValueError(f"{remote_path} is not a UTF-8 text file") from exc


def _preview_bytes(data: bytes) -> tuple[str, str]:
    preview = data[:PREVIEW_BYTES]
    return " ".join(f"{byte:02x}" for byte in preview), preview.decode(TEXT_ENCODING, errors="replace")


def _read_file_bytes(sftp, remote_path: str) -> tuple[bytes, int, Optional[int]]:
    attrs = sftp.stat(remote_path)
    if attrs.st_mode is not None and stat.S_ISDIR(attrs.st_mode):
        raise ValueError("remote_path must be a file")
    size = attrs.st_size or 0
    if size > MAX_TEXT_FILE_BYTES:
        raise ValueError(f"remote file is larger than {MAX_TEXT_FILE_BYTES} bytes")
    with sftp.open(remote_path, "rb") as remote_file:
        return remote_file.read(), size, attrs.st_mtime


@contextlib.contextmanager
def _file_reader(site, vm_name, pool_owner, use_sudo):
    if use_sudo:
        with lease_sftp_command_connection(site, vm_name, pool_owner, use_sudo=True) as (sftp, commands):
            def read(path):
                with readable_remote_path(sftp, commands, path, MAX_TEXT_FILE_BYTES) as staged:
                    return _read_file_bytes(sftp, staged)
            yield read
    else:
        with lease_sftp_connection(site, vm_name, pool_owner) as (_, sftp):
            yield lambda path: _read_file_bytes(sftp, path)


def read_remote_text_file(
    site: str,
    vm_name: str,
    remote_path: str,
    force_text: bool = False,
    pool_owner: object = "shared",
    use_sudo: bool = False,
) -> tuple[str, str, int, Optional[int], bool, bool, Optional[str], Optional[str]]:
    path = _ensure_plain_remote_path(remote_path)
    with _file_reader(site, vm_name, pool_owner, use_sudo) as read:
        data, size, modified_at = read(path)
        try:
            content = data.decode(TEXT_ENCODING)
        except UnicodeDecodeError:
            preview_hex, preview_text = _preview_bytes(data)
            if not force_text:
                return path, "", size, modified_at, False, True, preview_hex, preview_text
            return path, data.decode(TEXT_ENCODING, errors="replace"), size, modified_at, False, False, preview_hex, preview_text
        return path, content, size, modified_at, True, False, None, None


def _backup_path(sftp, remote_path: str) -> str:
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    candidate = f"{remote_path}.{timestamp}.bak"
    index = 1
    while True:
        try:
            sftp.stat(candidate)
        except FileNotFoundError:
            return candidate
        candidate = f"{remote_path}.{timestamp}.{index}.bak"
        index += 1


def _manual_permission_message(reason: str) -> str:
    return f"Permission denied. {reason} Please update the file manually on the host."


def _run_sudo_script(client, password: Optional[str], script: str, check: bool = True) -> tuple[int, str, str]:
    if isinstance(client, SftpCommandSession):
        result = client.run(script)
        stdout_text = result.stdout.decode(errors="replace")
        stderr_text = result.stderr.decode(errors="replace")
        if check and result.exit_code:
            raise SudoSaveError(stderr_text or "Sudo save failed")
        return result.exit_code, stdout_text, stderr_text
    command = f"sudo -S -p '' -- sh -c {shlex.quote(script)}"
    timeout = load_ssh_config().remote_command_timeout_seconds
    stdin, stdout, stderr = client.exec_command(command, get_pty=True, timeout=timeout)
    try:
        if password:
            stdin.write(f"{password}\n")
            stdin.flush()
    finally:
        stdin.channel.shutdown_write()

    exit_code = stdout.channel.recv_exit_status()
    stdout_text = stdout.read().decode(errors="replace")
    stderr_text = stderr.read().decode(errors="replace")
    if check and exit_code != 0:
        raise SudoSaveError(_manual_permission_message("Sudo save failed."))
    return exit_code, stdout_text, stderr_text


def _sudo_path_exists(client, password: Optional[str], remote_path: str) -> bool:
    script = f"if [ -e {shlex.quote(remote_path)} ]; then exit 0; else exit 2; fi"
    exit_code, _, stderr_text = _run_sudo_script(client, password, script, check=False)
    if exit_code == 0:
        return True
    if exit_code == 2:
        return False
    raise SudoSaveError(_manual_permission_message("Sudo could not inspect the remote path.")) from RuntimeError(stderr_text)


def _sudo_backup_path(client, password: Optional[str], remote_path: str) -> str:
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    candidate = f"{remote_path}.{timestamp}.bak"
    index = 1
    while _sudo_path_exists(client, password, candidate):
        candidate = f"{remote_path}.{timestamp}.{index}.bak"
        index += 1
    return candidate


def _save_remote_text_file_sftp(
    sftp,
    path: str,
    payload: bytes,
    commands: Optional[SftpCommandSession] = None,
) -> tuple[str, Optional[str], int]:
    backup_path: Optional[str] = None

    try:
        current_data, _, _ = _read_file_bytes(sftp, path)
    except FileNotFoundError:
        current_data = None

    if current_data is not None:
        backup_path = _backup_path(sftp, path)
        if commands is None:
            with sftp.open(backup_path, "wb") as backup_file:
                backup_file.write(current_data)
        else:
            result = commands.run(f"cp -- {shlex.quote(path)} {shlex.quote(backup_path)}")
            if result.exit_code != 0:
                detail = result.stderr.decode("utf-8", errors="replace").strip()
                raise OSError(detail or f"Remote copy command failed with exit code {result.exit_code}")

    parent = posixpath.dirname(path)
    if parent and parent != ".":
        sftp.stat(parent)
    with sftp.open(path, "wb") as remote_file:
        remote_file.write(payload)

    return path, backup_path, len(payload)


def _save_remote_text_file_sudo(
    site: str,
    vm_name: str,
    vm_password: Optional[str],
    path: str,
    payload: bytes,
    pool_owner: object,
) -> tuple[str, Optional[str], int]:
    backup_path: Optional[str] = None

    try:
        with contextlib.ExitStack() as stack:
            sftp, client = stack.enter_context(lease_sftp_command_connection(site, vm_name, pool_owner, use_sudo=True))
            temp_path = stack.enter_context(_transfer_staging(sftp))
            with sftp.open(temp_path, "wb") as temp_file:
                temp_file.write(payload)
            parent = posixpath.dirname(path)
            if parent and parent != "." and not _sudo_path_exists(client, vm_password, parent):
                raise FileNotFoundError(parent)

            target_exists = _sudo_path_exists(client, vm_password, path)
            if target_exists:
                backup_path = _sudo_backup_path(client, vm_password, path)
                _run_sudo_script(
                    client,
                    vm_password,
                    f"cp -p -- {shlex.quote(path)} {shlex.quote(backup_path)}",
                )

            _run_sudo_script(
                client,
                vm_password,
                f"[ ! -d {_shell_path(path)} ] && cp -- {_shell_path(temp_path)} {_shell_path(path)}",
            )
    except SudoSaveError:
        raise
    except PermissionError as exc:
        raise SudoSaveError(_manual_permission_message("Sudo save failed.")) from exc

    return path, backup_path, len(payload)


def save_remote_text_file(
    site: str,
    vm_name: str,
    remote_path: str,
    content: str,
    use_sudo: bool = False,
    pool_owner: object = "shared",
) -> tuple[str, Optional[str], int]:
    path = _ensure_plain_remote_path(remote_path)
    payload = content.encode(TEXT_ENCODING)
    config = load_config(site)
    vm = config.vms[vm_name]

    if use_sudo:
        return _save_remote_text_file_sudo(site, vm_name, vm.password, path, payload, pool_owner)

    with lease_sftp_command_connection(site, vm_name, pool_owner) as (sftp, commands):
        return _save_remote_text_file_sftp(sftp, path, payload, commands)


def diff_remote_text_files(
    site: str,
    vm_name: str,
    left_path: str,
    right_path: str,
    pool_owner: object = "shared",
    use_sudo: bool = False,
) -> tuple[str, str, str]:
    left = _ensure_plain_remote_path(left_path)
    right = _ensure_plain_remote_path(right_path)

    with _file_reader(site, vm_name, pool_owner, use_sudo) as read:
        left_data, _, _ = read(left)
        right_data, _, _ = read(right)

    left_text = _decode_text(left_data, left)
    right_text = _decode_text(right_data, right)
    diff = _unified_diff_text(left_text, right_text, left, right)
    return left, right, diff


def diff_remote_text_with_content(
    site: str,
    vm_name: str,
    left_path: str,
    right_label: str,
    content: str,
    pool_owner: object = "shared",
    use_sudo: bool = False,
) -> tuple[str, str, str]:
    left = _ensure_plain_remote_path(left_path)
    label = right_label.strip() or "browser content"

    with _file_reader(site, vm_name, pool_owner, use_sudo) as read:
        left_data, _, _ = read(left)

    left_text = _decode_text(left_data, left)
    diff = _unified_diff_text(left_text, content, left, label)
    return left, label, diff


def _unified_diff_text(left_text: str, right_text: str, left_label: str, right_label: str) -> str:
    return "".join(
        difflib.unified_diff(
            left_text.splitlines(keepends=True),
            right_text.splitlines(keepends=True),
            fromfile=left_label,
            tofile=right_label,
            lineterm="\n",
        )
    )

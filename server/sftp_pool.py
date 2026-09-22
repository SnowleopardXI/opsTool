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

import socket
import shlex
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from time import monotonic
from typing import Callable, Iterator, Optional
from uuid import uuid4

import paramiko

from .config_store import load_config, load_ssh_config
from .models import VMConfig
from .ssh_client import open_ssh_client
from .jump_hosts import load_jump_vm


def _vm_signature(vm: VMConfig, jump_vm: Optional[VMConfig] = None) -> tuple[object, ...]:
    jump_signature = None if jump_vm is None else (
        jump_vm.ip,
        jump_vm.user,
        jump_vm.port,
        jump_vm.password,
        jump_vm.key,
    )
    return (vm.ip, vm.user, vm.port, vm.password, vm.key, vm.jump_site, vm.jump_vm, jump_signature)


@dataclass
class PooledSftpConnection:
    signature: tuple[object, ...]
    id: str = field(default_factory=lambda: uuid4().hex)
    client: Optional[paramiko.SSHClient] = None
    last_used: float = 0
    close_requested: bool = False
    started_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None

    def close(self) -> None:
        if self.client is not None:
            try:
                self.client.close()
            except Exception:
                pass
            self.client = None

    def ensure_open(self, vm: VMConfig, jump_vm: Optional[VMConfig] = None) -> paramiko.SSHClient:
        if self.client is not None:
            transport = self.client.get_transport()
            if transport is None or not transport.is_active():
                self.close()

        if self.client is None:
            self.client = open_ssh_client(vm, jump_vm=jump_vm)
            self.started_at = datetime.now(timezone.utc)

        self.last_used = monotonic()
        self.updated_at = datetime.now(timezone.utc)
        return self.client

    def open_sftp(
        self,
        vm: VMConfig,
        jump_vm: Optional[VMConfig] = None,
    ) -> tuple[paramiko.SSHClient, paramiko.SFTPClient]:
        client = self.ensure_open(vm, jump_vm)
        try:
            sftp = _open_timed_sftp(client)
            return client, sftp
        except (EOFError, OSError, socket.timeout, paramiko.SSHException):
            self.close()
            client = self.ensure_open(vm, jump_vm)
            sftp = _open_timed_sftp(client)
            return client, sftp


def _open_timed_sftp(client: paramiko.SSHClient) -> paramiko.SFTPClient:
    settings = load_ssh_config()
    transport = client.get_transport()
    if transport is None or not transport.is_active():
        raise paramiko.SSHException("SSH transport is not active")
    channel = transport.open_session(timeout=settings.sftp_channel_open_timeout_seconds)
    channel.settimeout(settings.sftp_channel_timeout_seconds)
    try:
        channel.invoke_subsystem("sftp")
        return paramiko.SFTPClient(channel)
    except Exception:
        channel.close()
        raise


@dataclass(frozen=True)
class SftpCommandResult:
    exit_code: int
    stdout: bytes
    stderr: bytes


class SftpCommandSession:
    """Open short-lived SSH exec channels tied to one SFTP lease."""

    def __init__(
        self,
        client: paramiko.SSHClient,
        sftp: Optional[paramiko.SFTPClient] = None,
        command_client_factory: Optional[Callable[[], paramiko.SSHClient]] = None,
    ) -> None:
        self._client = client
        self._command_client_factory = command_client_factory
        self._command_client: Optional[paramiko.SSHClient] = None
        self._sftp_channel = sftp.get_channel() if sftp is not None else None
        self._channel: Optional[paramiko.Channel] = None
        self._closed = False
        self.use_sudo = False
        self.sudo_password: Optional[str] = None

    def run(self, command: str) -> SftpCommandResult:
        if self._closed:
            raise RuntimeError("SFTP command session is closed")
        settings = load_ssh_config()
        transport = (self._command_client or self._client).get_transport()
        if transport is None or not transport.is_active():
            raise paramiko.SSHException("SSH transport is not active")

        try:
            channel = transport.open_session(timeout=settings.channel_open_timeout_seconds)
        except paramiko.ChannelException:
            # Some SSH servers permit only one session per connection. Retry
            # channel creation on a separate authenticated connection, before
            # sending any command (never replay a potentially completed write).
            if self._command_client is not None or self._command_client_factory is None:
                raise
            self._command_client = self._command_client_factory()
            transport = self._command_client.get_transport()
            if transport is None or not transport.is_active():
                raise paramiko.SSHException("SSH command transport is not active")
            channel = transport.open_session(timeout=settings.channel_open_timeout_seconds)
        self._channel = channel
        stdout = bytearray()
        stderr = bytearray()
        deadline = monotonic() + settings.remote_command_timeout_seconds
        prompt = f"maintain-sudo-{uuid4().hex}:".encode()
        password_sent = False
        if self.use_sudo:
            command = f"sudo -S -p {shlex.quote(prompt.decode())} -- sh -c {shlex.quote(command)}"
        try:
            channel.settimeout(settings.channel_request_timeout_seconds)
            channel.exec_command(command)
            channel.settimeout(settings.channel_io_timeout_seconds)
            while True:
                while channel.recv_ready():
                    stdout.extend(channel.recv(65536))
                while channel.recv_stderr_ready():
                    stderr.extend(channel.recv_stderr(65536))
                if self.use_sudo and prompt in stderr:
                    stderr[:] = stderr.replace(prompt, b"")
                    if password_sent or not self.sudo_password:
                        raise PermissionError("sudo authentication failed: configure the SSH user's sudo password or NOPASSWD policy")
                    channel.sendall((self.sudo_password + "\n").encode())
                    password_sent = True
                if channel.exit_status_ready():
                    while channel.recv_ready():
                        stdout.extend(channel.recv(65536))
                    while channel.recv_stderr_ready():
                        stderr.extend(channel.recv_stderr(65536))
                    return SftpCommandResult(channel.recv_exit_status(), bytes(stdout), bytes(stderr))
                if self._closed:
                    raise paramiko.SSHException("Paired SSH command channel was closed")
                if self._sftp_channel is not None and self._sftp_channel.closed:
                    raise paramiko.SSHException("Paired SFTP channel closed while the file command was running")
                if monotonic() >= deadline:
                    raise TimeoutError(
                        f"Remote file command timed out after {settings.remote_command_timeout_seconds:g} seconds"
                    )
                time.sleep(min(settings.poll_interval_seconds, 0.01))
        finally:
            channel.close()
            if self._channel is channel:
                self._channel = None

    def close(self) -> None:
        self._closed = True
        channel = self._channel
        self._channel = None
        if channel is not None:
            channel.close()
        if self._command_client is not None:
            self._command_client.close()
            self._command_client = None


_pool_lock = threading.RLock()
_connection_locks: dict[str, threading.Lock] = {}
_connections: dict[str, PooledSftpConnection] = {}


def _connection_key(pool_owner: object, site: str, vm_name: str) -> str:
    return f"{pool_owner}\0{site}\0{vm_name}"


def _acquire_connection(
    key: str,
    signature: tuple[str, str, int, Optional[str], Optional[str]],
) -> tuple[threading.Lock, PooledSftpConnection]:
    while True:
        with _pool_lock:
            connection_lock = _connection_locks.setdefault(key, threading.Lock())
            connection = _connections.get(key)
            if connection is None:
                connection = PooledSftpConnection(signature=signature)
                _connections[key] = connection

        connection_lock.acquire()
        should_retry = False
        should_close = False
        with _pool_lock:
            if (
                _connections.get(key) is not connection
                or _connection_locks.get(key) is not connection_lock
            ):
                should_retry = True
            elif connection.close_requested:
                _connections.pop(key, None)
                _connection_locks.pop(key, None)
                should_retry = True
                should_close = True
            elif connection.signature != signature:
                connection.close()
                connection.signature = signature

        if should_retry:
            if should_close:
                connection.close()
            connection_lock.release()
            continue
        return connection_lock, connection


def _release_connection(
    key: str,
    connection_lock: threading.Lock,
    connection: PooledSftpConnection,
) -> None:
    should_close = False
    try:
        connection.last_used = monotonic()
        connection.updated_at = datetime.now(timezone.utc)
        with _pool_lock:
            if connection.close_requested and _connections.get(key) is connection:
                _connections.pop(key, None)
                _connection_locks.pop(key, None)
                should_close = True
        if should_close:
            connection.close()
    finally:
        connection_lock.release()


@contextmanager
def lease_sftp_connection(
    site: str,
    vm_name: str,
    pool_owner: object = "shared",
) -> Iterator[tuple[paramiko.SSHClient, paramiko.SFTPClient]]:
    config = load_config(site)
    vm = config.vms[vm_name]
    jump_vm = load_jump_vm(site, vm, config)
    key = _connection_key(pool_owner, site, vm_name)
    signature = _vm_signature(vm, jump_vm)
    connection_lock, connection = _acquire_connection(key, signature)
    sftp: Optional[paramiko.SFTPClient] = None
    try:
        client, sftp = connection.open_sftp(vm, jump_vm)
        yield client, sftp
    except (EOFError, OSError, socket.timeout, paramiko.SSHException) as exc:
        transport = connection.client.get_transport() if connection.client is not None else None
        if (
            isinstance(exc, (EOFError, socket.timeout, paramiko.SSHException))
            or transport is None
            or not transport.is_active()
        ):
            connection.close()
        raise
    finally:
        if sftp is not None:
            try:
                sftp.close()
            except Exception:
                pass
        _release_connection(key, connection_lock, connection)


@contextmanager
def lease_sftp_command_connection(
    site: str,
    vm_name: str,
    pool_owner: object = "shared",
    use_sudo: bool = False,
) -> Iterator[tuple[paramiko.SFTPClient, SftpCommandSession]]:
    """Pair SFTP with exec channels, using a separate client if required."""
    with lease_sftp_connection(site, vm_name, pool_owner) as (client, sftp):
        def open_command_client():
            config = load_config(site)
            vm = config.vms[vm_name]
            return open_ssh_client(vm, jump_vm=load_jump_vm(site, vm, config))

        commands = SftpCommandSession(
            client,
            sftp,
            command_client_factory=open_command_client,
        )
        commands.use_sudo = use_sudo
        if use_sudo:
            commands.sudo_password = load_config(site).vms[vm_name].password
        try:
            yield sftp, commands
        finally:
            # Closing the SFTP lease also interrupts its paired command channel.
            commands.close()


@contextmanager
def lease_ssh_client(
    site: str,
    vm_name: str,
    pool_owner: object = "shared",
) -> Iterator[paramiko.SSHClient]:
    config = load_config(site)
    vm = config.vms[vm_name]
    jump_vm = load_jump_vm(site, vm, config)
    key = _connection_key(pool_owner, site, vm_name)
    signature = _vm_signature(vm, jump_vm)
    connection_lock, connection = _acquire_connection(key, signature)
    try:
        yield connection.ensure_open(vm, jump_vm)
    except (EOFError, OSError, socket.timeout, paramiko.SSHException) as exc:
        transport = connection.client.get_transport() if connection.client is not None else None
        if (
            isinstance(exc, (EOFError, socket.timeout, paramiko.SSHException))
            or transport is None
            or not transport.is_active()
        ):
            connection.close()
        raise
    finally:
        _release_connection(key, connection_lock, connection)


def close_sftp_pool() -> None:
    with _pool_lock:
        connections = list(_connections.values())
        _connections.clear()
        _connection_locks.clear()

    for connection in connections:
        connection.close()


def close_idle_sftp_pool_connections() -> int:
    max_idle_seconds = load_ssh_config().ssh_page_idle_timeout_seconds
    closed = 0
    with _pool_lock:
        items = list(_connections.items())
    for key, connection in items:
        with _pool_lock:
            connection_lock = _connection_locks.get(key)
        if connection_lock is None or not connection_lock.acquire(blocking=False):
            continue
        try:
            with _pool_lock:
                if (_connections.get(key) is not connection
                    or not connection.last_used
                    or monotonic() - connection.last_used < max_idle_seconds):
                    continue
                _connections.pop(key, None)
                _connection_locks.pop(key, None)
            connection.close()
            closed += 1
        finally:
            connection_lock.release()
    return closed


def list_sftp_pool_connections() -> list[dict[str, object]]:
    now = monotonic()
    with _pool_lock:
        items = list(_connections.items())

    result = []
    for key, connection in items:
        parts = key.split("\0", 2)
        if len(parts) == 3:
            _, site, vm_name = parts
        else:
            site, vm_name = parts[0], parts[-1]
        client = connection.client
        transport = client.get_transport() if client is not None else None
        connected = bool(transport and transport.is_active())
        host, user, port = connection.signature[:3]
        result.append(
            {
                "id": connection.id,
                "kind": "sftp-pool",
                "site": site,
                "vm": vm_name,
                "service": None,
                "action": None,
                "user": user,
                "host": host,
                "port": port,
                "state": "connected" if connected else "idle",
                "message": f"last used {max(0, int(now - connection.last_used))}s ago" if connection.last_used else "not used yet",
                "owner_user_id": int(parts[0].split(":")[1]) if parts[0].startswith("user:") and parts[0].split(":")[1].isdigit() else None,
                "started_at": connection.started_at.isoformat() if connection.started_at else None,
                "updated_at": connection.updated_at.isoformat() if connection.updated_at else None,
            }
        )
    return result


def close_sftp_pool_connection(pool_id: str) -> bool:
    with _pool_lock:
        key = next((key for key, connection in _connections.items() if connection.id == pool_id), "")
    if not key:
        return False
    return _close_sftp_pool_key(key)


def close_sftp_pool_target(pool_owner: object, site: str, vm_name: str) -> bool:
    return _close_sftp_pool_key(_connection_key(pool_owner, site, vm_name))


def close_sftp_pool_user(user_id: int) -> int:
    owner_prefix = f"user:{user_id}:"
    with _pool_lock:
        keys = [
            key
            for key in _connections
            if key.split("\0", 1)[0].startswith(owner_prefix)
        ]
    return sum(1 for key in keys if _close_sftp_pool_key(key))


def close_sftp_pool_site(site: str) -> int:
    with _pool_lock:
        keys = [
            key
            for key in _connections
            if len(parts := key.split("\0", 2)) == 3 and parts[1] == site
        ]
    return sum(1 for key in keys if _close_sftp_pool_key(key))


def close_sftp_pool_vm(site: str, vm_name: str) -> int:
    with _pool_lock:
        keys = [
            key
            for key in _connections
            if len(parts := key.split("\0", 2)) == 3
            and parts[1] == site
            and parts[2] == vm_name
        ]
    return sum(1 for key in keys if _close_sftp_pool_key(key))


def _close_sftp_pool_key(key: str) -> bool:
    with _pool_lock:
        connection = _connections.get(key)
        connection_lock = _connection_locks.get(key)
        if connection is not None:
            connection.close_requested = True

    if connection is None:
        return False

    if connection_lock is None:
        with _pool_lock:
            if _connections.get(key) is connection:
                _connections.pop(key, None)
                _connection_locks.pop(key, None)
        connection.close()
        return True

    if not connection_lock.acquire(blocking=False):
        return True

    try:
        with _pool_lock:
            if _connections.get(key) is connection:
                _connections.pop(key, None)
                _connection_locks.pop(key, None)
        connection.close()
    finally:
        connection_lock.release()
    return True

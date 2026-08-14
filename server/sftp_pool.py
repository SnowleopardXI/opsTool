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
import socket
from contextlib import contextmanager
from dataclasses import dataclass
from threading import RLock
from time import monotonic
from typing import Iterator, Optional

import paramiko

from .config_store import load_config, load_ssh_config
from .models import VMConfig
from .ssh_client import open_ssh_client


def _vm_signature(vm: VMConfig) -> tuple[str, str, int, Optional[str], Optional[str]]:
    return (vm.ip, vm.user, vm.port, vm.password, vm.key)


def _pool_id(key: str) -> str:
    return base64.urlsafe_b64encode(key.encode("utf-8")).decode("ascii").rstrip("=")


def _key_from_pool_id(pool_id: str) -> str:
    padded = pool_id + ("=" * (-len(pool_id) % 4))
    return base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8")


@dataclass
class PooledSftpConnection:
    signature: tuple[str, str, int, Optional[str], Optional[str]]
    client: Optional[paramiko.SSHClient] = None
    last_used: float = 0

    def close(self) -> None:
        if self.client is not None:
            try:
                self.client.close()
            except Exception:
                pass
            self.client = None

    def ensure_open(self, vm: VMConfig) -> paramiko.SSHClient:
        if self.client is not None:
            transport = self.client.get_transport()
            if transport is None or not transport.is_active():
                self.close()

        if self.client is None:
            self.client = open_ssh_client(vm)

        self.last_used = monotonic()
        return self.client

    def open_sftp(self, vm: VMConfig) -> tuple[paramiko.SSHClient, paramiko.SFTPClient]:
        client = self.ensure_open(vm)
        try:
            sftp = _open_timed_sftp(client)
            return client, sftp
        except (EOFError, OSError, socket.timeout, paramiko.SSHException):
            self.close()
            client = self.ensure_open(vm)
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


_pool_lock = RLock()
_connection_locks: dict[str, RLock] = {}
_connections: dict[str, PooledSftpConnection] = {}


@contextmanager
def lease_sftp_connection(site: str, vm_name: str) -> Iterator[tuple[paramiko.SSHClient, paramiko.SFTPClient]]:
    config = load_config(site)
    vm = config.vms[vm_name]
    key = f"{site}\0{vm_name}"
    signature = _vm_signature(vm)

    with _pool_lock:
        connection_lock = _connection_locks.setdefault(key, RLock())
        connection = _connections.get(key)
        if connection is None:
            connection = PooledSftpConnection(signature=signature)
            _connections[key] = connection
        elif connection.signature != signature:
            connection.close()
            connection.signature = signature

    with connection_lock:
        sftp: Optional[paramiko.SFTPClient] = None
        try:
            client, sftp = connection.open_sftp(vm)
            yield client, sftp
        except (EOFError, OSError, socket.timeout, paramiko.SSHException):
            connection.close()
            raise
        finally:
            if sftp is not None:
                try:
                    sftp.close()
                except Exception:
                    pass
            connection.last_used = monotonic()


@contextmanager
def lease_ssh_client(site: str, vm_name: str) -> Iterator[paramiko.SSHClient]:
    config = load_config(site)
    vm = config.vms[vm_name]
    key = f"{site}\0{vm_name}"
    signature = _vm_signature(vm)

    with _pool_lock:
        connection_lock = _connection_locks.setdefault(key, RLock())
        connection = _connections.get(key)
        if connection is None:
            connection = PooledSftpConnection(signature=signature)
            _connections[key] = connection
        elif connection.signature != signature:
            connection.close()
            connection.signature = signature

    with connection_lock:
        try:
            yield connection.ensure_open(vm)
        except (EOFError, OSError, socket.timeout, paramiko.SSHException):
            connection.close()
            raise
        finally:
            connection.last_used = monotonic()


def close_sftp_pool() -> None:
    with _pool_lock:
        connections = list(_connections.values())
        _connections.clear()
        _connection_locks.clear()

    for connection in connections:
        connection.close()


def list_sftp_pool_connections() -> list[dict[str, object]]:
    now = monotonic()
    with _pool_lock:
        items = list(_connections.items())

    result = []
    for key, connection in items:
        site, _, vm_name = key.partition("\0")
        transport = connection.client.get_transport() if connection.client is not None else None
        connected = bool(transport and transport.is_active())
        host, user, port, _, _ = connection.signature
        result.append(
            {
                "id": _pool_id(key),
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
                "started_at": None,
                "updated_at": None,
            }
        )
    return result


def close_sftp_pool_connection(pool_id: str) -> bool:
    try:
        key = _key_from_pool_id(pool_id)
    except Exception:
        return False

    with _pool_lock:
        connection = _connections.pop(key, None)
        _connection_locks.pop(key, None)

    if connection is None:
        return False

    connection.close()
    return True

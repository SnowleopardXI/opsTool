from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
from threading import RLock
from time import monotonic
from typing import Iterator, Optional

import paramiko

from .config_store import load_config
from .models import VMConfig
from .ssh_client import open_ssh_client


def _vm_signature(vm: VMConfig) -> tuple[str, str, int, Optional[str], Optional[str]]:
    return (vm.ip, vm.user, vm.port, vm.password, vm.key)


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
            return client, client.open_sftp()
        except (EOFError, OSError, paramiko.SSHException):
            self.close()
            client = self.ensure_open(vm)
            return client, client.open_sftp()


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
        except (EOFError, OSError, paramiko.SSHException):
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
        except (EOFError, OSError, paramiko.SSHException):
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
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
import select
import socket
import threading
from datetime import datetime, timezone
from typing import Optional
from uuid import uuid4

import paramiko

from .config_store import load_config
from .models import VMConfig
from .ssh_client import open_ssh_client


TUNNEL_CHANNEL_OPEN_TIMEOUT = 10
PUMP_BUFFER_SIZE = 32768


class TunnelError(RuntimeError):
    pass


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


class SshTunnel:
    """One local-forward SSH tunnel: local_bind:local_port -> (via site/vm SSH) -> remote_host:remote_port."""

    def __init__(
        self,
        *,
        tunnel_id: str,
        site: str,
        vm_name: str,
        vm: VMConfig,
        local_bind: str,
        local_port: int,
        remote_host: str,
        remote_port: int,
    ) -> None:
        self.id = tunnel_id
        self.site = site
        self.vm_name = vm_name
        self.vm = vm
        self.local_bind = local_bind
        self.local_port = local_port
        self.remote_host = remote_host
        self.remote_port = remote_port
        self.state = "starting"
        self.message = ""
        self.created_at = _now_iso()
        self._client: Optional[paramiko.SSHClient] = None
        self._server_socket: Optional[socket.socket] = None
        self._accept_thread: Optional[threading.Thread] = None
        self._closed = threading.Event()
        self._lock = threading.RLock()
        self._active_pairs: set[tuple[socket.socket, paramiko.Channel]] = set()

    @property
    def active_connections(self) -> int:
        with self._lock:
            return len(self._active_pairs)

    def start(self) -> None:
        try:
            self._client = open_ssh_client(self.vm)
        except Exception as exc:
            raise TunnelError(f"SSH connection failed: {exc}") from exc

        server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            server.bind((self.local_bind, self.local_port))
        except OSError as exc:
            server.close()
            self._close_client()
            raise TunnelError(f"cannot bind {self.local_bind}:{self.local_port}: {exc}") from exc
        server.listen(16)
        self.local_port = server.getsockname()[1]
        self._server_socket = server

        self._accept_thread = threading.Thread(
            target=self._accept_loop,
            name=f"ssh-tunnel-{self.id[:8]}",
            daemon=True,
        )
        self._accept_thread.start()
        self.state = "active"
        self.message = f"listening on {self.local_bind}:{self.local_port}"

    def close(self) -> None:
        self._closed.set()
        self.state = "closed"
        self.message = "tunnel closed"
        if self._server_socket is not None:
            with contextlib.suppress(Exception):
                self._server_socket.close()
        with self._lock:
            pairs = list(self._active_pairs)
        for sock, chan in pairs:
            with contextlib.suppress(Exception):
                sock.close()
            with contextlib.suppress(Exception):
                chan.close()
        self._close_client()

    def to_dict(self) -> dict[str, object]:
        return {
            "id": self.id,
            "site": self.site,
            "vm": self.vm_name,
            "user": self.vm.user,
            "host": self.vm.ip,
            "port": self.vm.port,
            "local_bind": self.local_bind,
            "local_port": self.local_port,
            "remote_host": self.remote_host,
            "remote_port": self.remote_port,
            "state": self.state,
            "message": self.message,
            "active_connections": self.active_connections,
            "created_at": self.created_at,
        }

    def _close_client(self) -> None:
        if self._client is not None:
            with contextlib.suppress(Exception):
                self._client.close()
            self._client = None

    def _ensure_transport(self) -> paramiko.Transport:
        client = self._client
        transport = client.get_transport() if client is not None else None
        if transport is not None and transport.is_active():
            return transport

        self._close_client()
        self._client = open_ssh_client(self.vm)
        transport = self._client.get_transport()
        if transport is None or not transport.is_active():
            raise TunnelError("SSH transport is not active after reconnect")
        return transport

    def _accept_loop(self) -> None:
        assert self._server_socket is not None
        while not self._closed.is_set():
            try:
                client_socket, peer_addr = self._server_socket.accept()
            except OSError:
                break

            try:
                transport = self._ensure_transport()
                channel = transport.open_channel(
                    "direct-tcpip",
                    (self.remote_host, self.remote_port),
                    peer_addr,
                    timeout=TUNNEL_CHANNEL_OPEN_TIMEOUT,
                )
            except Exception as exc:
                with contextlib.suppress(Exception):
                    client_socket.close()
                if not self._closed.is_set():
                    self.message = f"channel open failed: {exc}"
                continue

            self.message = f"listening on {self.local_bind}:{self.local_port}"
            pair = (client_socket, channel)
            with self._lock:
                self._active_pairs.add(pair)
            threading.Thread(
                target=self._pump,
                args=(pair,),
                name=f"ssh-tunnel-conn-{self.id[:8]}",
                daemon=True,
            ).start()

    def _pump(self, pair: tuple[socket.socket, paramiko.Channel]) -> None:
        sock, chan = pair
        try:
            while not self._closed.is_set():
                readable, _, _ = select.select([sock, chan], [], [], 60)
                if sock in readable:
                    data = sock.recv(PUMP_BUFFER_SIZE)
                    if not data:
                        break
                    chan.sendall(data)
                if chan in readable:
                    data = chan.recv(PUMP_BUFFER_SIZE)
                    if not data:
                        break
                    sock.sendall(data)
        except Exception:
            pass
        finally:
            with contextlib.suppress(Exception):
                sock.close()
            with contextlib.suppress(Exception):
                chan.close()
            with self._lock:
                self._active_pairs.discard(pair)


_registry_lock = threading.RLock()
_tunnels: dict[str, SshTunnel] = {}


def create_tunnel(
    *,
    site: str,
    vm_name: str,
    remote_host: str,
    remote_port: int,
    local_port: int = 0,
    local_bind: str = "127.0.0.1",
) -> dict[str, object]:
    config = load_config(site)
    vm = config.vms.get(vm_name)
    if vm is None:
        raise KeyError(f"VM '{vm_name}' does not exist in site '{site}'")

    tunnel = SshTunnel(
        tunnel_id=uuid4().hex,
        site=site,
        vm_name=vm_name,
        vm=vm,
        local_bind=local_bind,
        local_port=local_port,
        remote_host=remote_host,
        remote_port=remote_port,
    )
    tunnel.start()
    with _registry_lock:
        _tunnels[tunnel.id] = tunnel
    return tunnel.to_dict()


def list_tunnels() -> list[dict[str, object]]:
    with _registry_lock:
        return [tunnel.to_dict() for tunnel in _tunnels.values()]


def close_tunnel(tunnel_id: str) -> bool:
    with _registry_lock:
        tunnel = _tunnels.pop(tunnel_id, None)
    if tunnel is None:
        return False
    tunnel.close()
    return True


def close_all_tunnels() -> int:
    with _registry_lock:
        tunnels = list(_tunnels.values())
        _tunnels.clear()
    for tunnel in tunnels:
        tunnel.close()
    return len(tunnels)

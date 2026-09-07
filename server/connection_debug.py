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

from dataclasses import dataclass, field
from datetime import datetime, timezone
from threading import RLock
from typing import Callable, Optional
from uuid import uuid4


CloseCallback = Callable[[], None]


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(value: datetime) -> str:
    return value.isoformat().replace("+00:00", "Z")


@dataclass
class DebugConnection:
    id: str
    kind: str
    site: str
    vm: str
    user: str
    host: str
    port: int
    state: str
    owner_user_id: Optional[int] = None
    service: Optional[str] = None
    action: Optional[str] = None
    message: str = ""
    started_at: datetime = field(default_factory=_now)
    updated_at: datetime = field(default_factory=_now)
    close_callback: Optional[CloseCallback] = None

    def to_dict(self) -> dict[str, object]:
        return {
            "id": self.id,
            "kind": self.kind,
            "site": self.site,
            "vm": self.vm,
            "service": self.service,
            "action": self.action,
            "user": self.user,
            "owner_user_id": self.owner_user_id,
            "host": self.host,
            "port": self.port,
            "state": self.state,
            "message": self.message,
            "started_at": _iso(self.started_at),
            "updated_at": _iso(self.updated_at),
        }


_lock = RLock()
_connections: dict[str, DebugConnection] = {}


def register_connection(
    *,
    kind: str,
    site: str,
    vm_name: str,
    user: str,
    host: str,
    port: int,
    state: str,
    owner_user_id: Optional[int] = None,
    service: Optional[str] = None,
    action: Optional[str] = None,
    message: str = "",
    close_callback: Optional[CloseCallback] = None,
) -> str:
    connection_id = uuid4().hex
    with _lock:
        _connections[connection_id] = DebugConnection(
            id=connection_id,
            kind=kind,
            site=site,
            vm=vm_name,
            service=service,
            action=action,
            user=user,
            host=host,
            port=port,
            state=state,
            owner_user_id=owner_user_id,
            message=message,
            close_callback=close_callback,
        )
    return connection_id


def update_connection(connection_id: str, *, state: Optional[str] = None, message: Optional[str] = None) -> None:
    with _lock:
        connection = _connections.get(connection_id)
        if connection is None:
            return
        if state is not None:
            connection.state = state
        if message is not None:
            connection.message = message
        connection.updated_at = _now()


def unregister_connection(connection_id: str) -> None:
    with _lock:
        _connections.pop(connection_id, None)


def list_connections() -> list[dict[str, object]]:
    with _lock:
        return [connection.to_dict() for connection in _connections.values()]


def close_connection(connection_id: str) -> bool:
    with _lock:
        connection = _connections.get(connection_id)
        callback = connection.close_callback if connection else None
        if connection is not None:
            connection.state = "closing"
            connection.message = "close requested from debug window"
            connection.updated_at = _now()
    if callback is None:
        return connection_id in _connections
    callback()
    return True


def close_all_connections() -> int:
    with _lock:
        ids = list(_connections.keys())
    closed = 0
    for connection_id in ids:
        if close_connection(connection_id):
            closed += 1
    return closed


def close_connections_for_owner(owner_user_id: int) -> int:
    with _lock:
        ids = [
            connection_id
            for connection_id, connection in _connections.items()
            if connection.owner_user_id == owner_user_id
        ]
    return sum(1 for connection_id in ids if close_connection(connection_id))
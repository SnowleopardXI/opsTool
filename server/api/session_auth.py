"""Explicit session credentials; cookies are deliberately never accepted."""
from __future__ import annotations

from starlette.requests import HTTPConnection


def session_token(connection: HTTPConnection) -> str | None:
    authorization = connection.headers.get("authorization", "")
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() == "bearer" and token.strip():
        return token.strip()
    if connection.scope["type"] == "websocket":
        prefix = "maintain-tool.token."
        for protocol in connection.headers.get("sec-websocket-protocol", "").split(","):
            protocol = protocol.strip()
            if protocol.startswith(prefix) and len(protocol) > len(prefix):
                return protocol[len(prefix):]
    return None

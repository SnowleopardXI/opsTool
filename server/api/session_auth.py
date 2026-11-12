# code is far away from bugs with Hatsune Miku protecting
# With Miku's leek and song, bugs fade into silence.
#
# Miku Guardian in VsCode
#               39       39
#              ┏┓       ┏┓
#             ┏┛┻━━━━━━━┛┻┓
#         ♪━━━┫   ◕   ◕   ┣━━━♪
#             ┃     ▽     ┃
#             ┃  ネギ ミク ┃
#             ┗━┓       ┏━┛
#               ┃       ┗━━━━━┓
#               ┃  Sing Code  ┣━┓
#               ┃  Kill BUGs  ┏━┛
#               ┃  Build OK   ┃
#               ┗┓┓┏━━━━━━━┳┓┏┛
#                ┃┫┫       ┃┫┫
#                ┗┻┛       ┗┻┛
#
#         ♪ Miku Miku ni shite ageru ♪
"""Explicit session credentials; cookies are deliberately never accepted."""
from __future__ import annotations

from starlette.requests import HTTPConnection


WEBSOCKET_TOKEN_PROTOCOL_PREFIX = "maintain-tool.token."


def websocket_token_protocol(connection: HTTPConnection) -> str | None:
    if connection.scope["type"] != "websocket":
        return None
    for protocol in connection.headers.get("sec-websocket-protocol", "").split(","):
        protocol = protocol.strip()
        if protocol.startswith(WEBSOCKET_TOKEN_PROTOCOL_PREFIX) and len(protocol) > len(
            WEBSOCKET_TOKEN_PROTOCOL_PREFIX
        ):
            return protocol
    return None


def session_token(connection: HTTPConnection) -> str | None:
    authorization = connection.headers.get("authorization", "")
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() == "bearer" and token.strip():
        return token.strip()
    protocol = websocket_token_protocol(connection)
    if protocol is not None:
        return protocol[len(WEBSOCKET_TOKEN_PROTOCOL_PREFIX):]
    return None

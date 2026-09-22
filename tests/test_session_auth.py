from datetime import datetime, timezone
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI, WebSocket
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from server import audit, main
from tests.factories import make_user


class WebSocketTokenTests(unittest.TestCase):
    def test_websocket_protocol_authentication_ignores_cookie_and_checks_origin(self):
        app = FastAPI()

        @app.websocket('/ws')
        async def endpoint(socket: WebSocket):
            result = await main._authenticate_websocket(
                socket, 'test', audit.AuditTarget(resource_type='test'), datetime.now(timezone.utc))
            if result is not None:
                _user, _token, protocol = result
                await socket.accept(subprotocol=protocol)
                await socket.send_text('authenticated')
                await socket.close()

        user = make_user()
        async def lookup(token):
            return user if token == 'own-token' else None

        with patch.object(audit, 'get_session_user', AsyncMock(side_effect=lookup)), patch.object(
            audit, 'record_operation', AsyncMock()
        ), TestClient(app) as client:
            headers = {'origin': 'http://testserver', 'cookie': 'maintain_tool_session=own-token'}
            with self.assertRaises(WebSocketDisconnect):
                with client.websocket_connect('/ws', headers=headers):
                    pass
            with client.websocket_connect('/ws', headers=headers,
                                          subprotocols=['maintain-tool.token.own-token']) as socket:
                self.assertEqual(socket.accepted_subprotocol, 'maintain-tool.token.own-token')
                self.assertEqual(socket.receive_text(), 'authenticated')
            for origin, token in [('http://testserver:9999', 'own-token'), ('http://testserver', 'invalid')]:
                with self.assertRaises(WebSocketDisconnect):
                    with client.websocket_connect('/ws', headers={'origin': origin},
                                                  subprotocols=[f'maintain-tool.token.{token}']):
                        pass

from dataclasses import replace
from datetime import datetime, timezone
import unittest
from unittest.mock import AsyncMock, patch
from fastapi import FastAPI, WebSocket
from fastapi.testclient import TestClient
from server import audit, main
from server.api.middleware import AuthenticationAuditMiddleware
from tests.factories import make_user


class UserRwxTests(unittest.TestCase):
    def actor(self, permissions):
        return replace(make_user(), is_dev=False, is_local_admin=False,
                       all_sites=True, remote_access_all_sites=True, permissions=permissions)

    def test_http_permission_matrix(self):
        app = FastAPI()
        app.add_middleware(AuthenticationAuditMiddleware)
        paths = ['/api/configs', '/api/sftp/list', '/api/sftp/upload',
                 '/api/remote-file/read', '/api/remote-file/save',
                 '/api/configs/site/health-checks', '/api/auth/logout']
        for path in paths:
            app.add_api_route(path, lambda: {'ok': True}, methods=['GET', 'POST', 'PUT'])
        for mode in ['r', 'rw', 'rx', 'rwx']:
            with self.subTest(mode=mode), patch.object(audit, 'get_session_user', AsyncMock(return_value=self.actor(mode))), patch.object(audit, 'record_operation', AsyncMock()), TestClient(app) as client:
                self.assertEqual(client.get('/api/configs').status_code, 200)
                self.assertEqual(client.put('/api/configs').status_code, 200 if 'w' in mode else 403)
                for path in ['/api/sftp/list', '/api/remote-file/read', '/api/configs/site/health-checks']:
                    self.assertEqual(client.post(path).status_code, 200 if 'x' in mode else 403)
                for path in ['/api/sftp/upload', '/api/remote-file/save']:
                    self.assertEqual(client.post(path).status_code, 200 if mode == 'rwx' else 403)
                self.assertEqual(client.post('/api/auth/logout').status_code, 200)

    def test_websocket_execution_and_shell_policy(self):
        for mode in ['r', 'rw', 'rx', 'rwx']:
            for remote in [True, False]:
                user = self.actor(mode)
                self.assertEqual(user.can_remote_access('site'), 'x' in mode)
                socket = AsyncMock(spec=WebSocket)
                socket.url = type('URL', (), {'path': '/ws/test'})()
                socket.headers = {}
                socket.client = None
                with patch.object(audit, 'record_operation', AsyncMock()):
                    import asyncio
                    allowed = asyncio.run(main._authorize_websocket_site(socket, user,
                        audit.AuditTarget(site='site'), datetime.now(timezone.utc), remote_access=remote))
                self.assertEqual(allowed, 'x' in mode)

    def test_admin_override(self):
        self.assertTrue(replace(self.actor('r'), is_dev=True).allows('x'))
        self.assertTrue(replace(self.actor('r'), is_local_admin=True).allows('w'))

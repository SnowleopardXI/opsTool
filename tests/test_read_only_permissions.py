import unittest
from datetime import datetime, timezone
from unittest.mock import AsyncMock, patch

from fastapi import WebSocket
from fastapi.testclient import TestClient

from server import audit, main
from server.api.routers.auth import _auth_user_response
from tests import test_sqlite_storage
from tests.factories import make_user


class ReadOnlyHttpTests(unittest.TestCase):
    def actor(self, **overrides):
        return make_user(is_dev=False, is_local_admin=False, read_only=True,
                         file_access_all_sites=True, **overrides)

    def test_http_write_and_execution_rejected_before_handlers(self):
        with patch.object(audit, 'get_session_user', AsyncMock(return_value=self.actor())), patch.object(audit, 'record_operation', AsyncMock()):
            client = TestClient(main.app)
            for method, path in [
                ('post', '/api/sftp/upload'), ('post', '/api/sftp/create'),
                ('post', '/api/sftp/rename'), ('post', '/api/sftp/delete'),
                ('post', '/api/remote-file/save'),
                ('post', '/api/configs/lab/health-checks'),
                ('post', '/api/configs/lab/vms/vm/health-checks'),
                ('post', '/api/configs'), ('put', '/api/scripts'),
                ('put', '/api/configs/lab/links'), ('delete', '/api/configs/lab'),
                ('post', '/api/groups'), ('put', '/api/users/2'),
            ]:
                response = getattr(client, method)(path, json={}) if method != 'delete' else client.delete(path)
                self.assertEqual(response.status_code, 403, (path, response.text))
                self.assertIn('Read-only', response.json()['detail'])
            # Read operations reach request validation instead of the write blocker.
            for path in ['/api/sftp/list', '/api/sftp/download', '/api/remote-file/read', '/api/remote-file/diff', '/api/remote-file/diff-content']:
                self.assertEqual(client.post(path, json={}).status_code, 422, path)
            self.assertEqual(client.get('/api/auth/me').status_code, 200)
            self.assertTrue(client.get('/api/auth/me').json()['read_only'])

    def test_real_routes_allow_file_read_and_reject_websockets(self):
        from starlette.websockets import WebSocketDisconnect
        from server.api.routers import files
        with patch.object(audit, 'get_session_user', AsyncMock(return_value=self.actor())), patch.object(audit, 'record_operation', AsyncMock()), patch.object(files, 'list_remote_path', return_value=[]), patch.object(files, 'read_remote_text_file', return_value=('/test', 'hello', 5, None, True, False, None, None)):
            client = TestClient(main.app)
            self.assertEqual(client.post('/api/sftp/list', json={'site': 'lab', 'vm': 'vm', 'path': '/'}).status_code, 200)
            response = client.post('/api/remote-file/read', json={'site': 'lab', 'vm': 'vm', 'remote_path': '/test'})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()['content'], 'hello')
            for path in ['/ws/shell/lab/vm', '/ws/shell/lab/vm/service', '/ws/execute/lab/vm/service/action']:
                with self.assertRaises(WebSocketDisconnect) as error:
                    with client.websocket_connect(path, headers={'authorization': 'Bearer test'}):
                        pass
                self.assertEqual(error.exception.code, 4403)

    def test_read_only_preserves_files_but_blocks_actions_and_ssh(self):
        import asyncio
        user = self.actor()
        self.assertTrue(user.can_file_access('lab'))
        self.assertFalse(user.can_remote_access('lab'))
        self.assertFalse(user.can_execute('lab'))
        for remote in (True, False):
            socket = AsyncMock(spec=WebSocket)
            socket.url = type('URL', (), {'path': '/ws/test'})()
            socket.client = None
            socket.headers = {}
            with patch.object(audit, 'record_operation', AsyncMock()):
                allowed = asyncio.run(main._authorize_websocket_site(socket, user, audit.AuditTarget(site='lab'), datetime.now(timezone.utc), remote_access=remote))
            self.assertFalse(allowed)
        for override in ({'is_dev': True}, {'is_local_admin': True}):
            from dataclasses import replace
            admin = replace(user, **override)
            self.assertFalse(admin.is_read_only)
            self.assertFalse(_auth_user_response(admin).read_only)
            self.assertTrue(admin.can_execute('lab'))


class ReadOnlyStorageTests(unittest.IsolatedAsyncioTestCase):
    asyncSetUp = test_sqlite_storage.SQLiteStorageTests.asyncSetUp
    asyncTearDown = test_sqlite_storage.SQLiteStorageTests.asyncTearDown

    async def test_group_restriction_wins_and_existing_session_refreshes(self):
        normal = await audit.create_group(name='normal', all_sites=True, sites=[], allow_remote_access=True, allow_file_access=True)
        restricted = await audit.create_group(name='readonly', all_sites=False, sites=['lab'], allow_remote_access=True, allow_file_access=True, read_only=True)
        await audit.create_ad_user({'dc': 'example', 'sAMAccountName': 'viewer'}, False, [normal['id'], restricted['id']])
        with patch.object(audit, 'authenticate_with_ad', return_value=True):
            user = await audit.authenticate_user('example', 'viewer', 'secret')
        self.assertTrue(user.is_read_only)
        self.assertTrue(user.can_file_access('other'))
        self.assertFalse(user.can_execute('other'))
        _, token = await audit.create_session(user)
        await audit.close()
        await audit.initialize()
        self.assertTrue((await audit.get_session_user(token)).is_read_only)
        await audit.update_group(restricted['id'], name='readonly', all_sites=False, sites=['lab'], allow_remote_access=True, allow_file_access=True, read_only=False)
        self.assertFalse((await audit.get_session_user(token)).is_read_only)
        self.assertTrue((await audit.get_session_user(token)).can_remote_access('lab'))

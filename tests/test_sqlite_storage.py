from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from server import audit, config_store


class SQLiteStorageTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        (self.root / 'sqlite.json').write_text(json.dumps({
            'path': str(self.root / 'audit.sqlite3'),
            'local_admin': {'username': 'admin', 'password': 'test-password-123'},
        }))
        self.env = patch.dict(os.environ, {'MAINTAIN_TOOL_DB_BACKEND': 'sqlite'})
        self.config = patch.object(config_store, 'CONFIG_DIR', self.root)
        self.env.start()
        self.config.start()
        await audit.initialize()

    async def asyncTearDown(self):
        await audit.close()
        self.config.stop()
        self.env.stop()
        self.tmp.cleanup()

    async def test_auth_sessions_and_restart(self):
        self.assertIsNone(await audit.authenticate_user('local', 'admin', 'wrong'))
        user = await audit.authenticate_user('local', 'admin', 'test-password-123')
        self.assertTrue(user.is_local_admin)
        _, token = await audit.create_session(user)
        self.assertEqual((await audit.get_session_user(token)).id, user.id)
        await audit.close()
        await audit.initialize()
        self.assertEqual((await audit.get_session_user(token)).id, user.id)
        await audit.revoke_session(token)
        self.assertIsNone(await audit.get_session_user(token))
        self.assertIsNone(await audit.get_session_user('unknown'))
        self.assertEqual(len(await audit.list_users()), 1)

    async def test_users_groups_permissions_and_rollback(self):
        group = await audit.create_group(name='Ops', all_sites=False, sites=['SiteA'], allow_remote_access=True)
        with self.assertRaises(audit.GroupAlreadyExistsError):
            await audit.create_group(name='ops', all_sites=True, sites=[], allow_remote_access=False)
        user = await audit.create_ad_user({'dc': 'example', 'sAMAccountName': 'alice'}, False, [group['id']])
        self.assertEqual(user['group_ids'], [group['id']])
        with patch.object(audit, 'authenticate_with_ad', return_value=True):
            actor = await audit.authenticate_user('example', 'alice', 'secret')
        self.assertTrue(actor.can_access_site('sitea'))
        self.assertFalse(actor.can_access_site('other'))
        self.assertTrue(actor.can_remote_access('sitea'))
        _, token = await audit.create_session(actor)
        with self.assertRaises(audit.GroupInUseError):
            await audit.delete_group(group['id'])
        with self.assertRaises(ValueError):
            await audit.update_user(user['id'], is_dev=None, enabled=None, password=None, group_ids=[9999])
        self.assertEqual((await audit.get_user(user['id']))['group_ids'], [group['id']])
        await audit.update_group(group['id'], name='New', all_sites=True, sites=[], allow_remote_access=False)
        actor = await audit.get_session_user(token)
        self.assertTrue(actor.can_access_site('other'))
        self.assertFalse(actor.can_remote_access('other'))
        await audit.update_user(user['id'], is_dev=False, enabled=False, password=None, group_ids=None)
        self.assertIsNone(await audit.get_session_user(token))
        self.assertTrue(await audit.delete_user(user['id']))
        self.assertTrue(await audit.delete_group(group['id']))
        self.assertFalse(await audit.delete_group(group['id']))

    async def test_user_rwx_persistence_and_session_revocation(self):
        group = await audit.create_group(name='rwx', all_sites=True, sites=[], allow_remote_access=True)
        user = await audit.create_ad_user({'dc': 'example', 'sAMAccountName': 'reader'}, False, [group['id']])
        with patch.object(audit, 'authenticate_with_ad', return_value=True):
            actor = await audit.authenticate_user('example', 'reader', 'secret')
        _, token = await audit.create_session(actor)
        updated = await audit.update_user(user['id'], is_dev=None, enabled=None,
            password=None, group_ids=None, permissions='r')
        self.assertEqual(updated['permissions'], 'r')
        self.assertIsNone(await audit.get_session_user(token))
        await audit.close()
        await audit.initialize()
        with patch.object(audit, 'authenticate_with_ad', return_value=True):
            actor = await audit.authenticate_user('example', 'reader', 'secret')
        self.assertEqual(actor.permissions, 'r')
        self.assertTrue(actor.can_access_site('site'))
        self.assertFalse(actor.can_remote_access('site'))

    async def test_variables_audit_and_concurrency(self):
        user = await audit.authenticate_user('local', 'admin', 'test-password-123')
        await asyncio.gather(*(audit.save_user_action_variable_values(user.id, 'Site', f'vm{i}', 'svc', 'run', {'x': str(i)}) for i in range(12)))
        self.assertEqual(len(await audit.list_user_action_variable_values(user.id)), 12)
        await audit.delete_vm_references('Site', ['vm1', 'vm2'])
        await audit.rename_site_references('Site', 'New')
        self.assertEqual(len(await audit.list_user_action_variable_values(user.id)), 10)
        with patch.object(audit, 'log_operation'):
            await audit.record_operation(user=user, method='GET', path='/test', status_code=200, success=True, client_ip=None, target=audit.AuditTarget(variable_names=['x']))
        rows = await audit.list_operations(limit=10, offset=0, ad_domain='LOCAL', username=None, file_path=None, resource_type=None)
        self.assertEqual(rows[0]['variable_names'], ['x'])
        self.assertIs(rows[0]['success'], True)
        self.assertIsNotNone(rows[0]['created_at'].tzinfo)
        await audit.delete_site_references('New')
        self.assertEqual(await audit.list_user_action_variable_values(user.id), [])

    async def test_expiry_and_transaction_rollback(self):
        user = await audit.authenticate_user('local', 'admin', 'test-password-123')
        _, token = await audit.create_session(user)
        from datetime import datetime, timezone
        await audit._require_pool().execute(
            "UPDATE maintain_tool_sessions SET expires_at = $1", datetime(2000, 1, 1, tzinfo=timezone.utc))
        self.assertIsNone(await audit.get_session_user(token))
        with self.assertRaises(RuntimeError):
            async with audit._require_pool().acquire() as conn:
                async with conn.transaction():
                    await conn.execute("UPDATE maintain_tool_users SET display_name = 'rollback'")
                    raise RuntimeError('abort')
        self.assertNotEqual((await audit.get_user(user.id))['display_name'], 'rollback')

    async def test_resource_reference_cleanup(self):
        user = await audit.authenticate_user('local', 'admin', 'test-password-123')
        await audit.save_user_action_variable_values(user.id, 'Site', 'vm', 'svc', 'run', {'x': '1'})
        await audit.rename_vm_references('Site', 'vm', 'vm2')
        await audit.rename_service_references('Site', 'vm2', 'svc', 'svc2')
        await audit.rename_action_references('Site', 'vm2', 'svc2', 'run', 'run2')
        values = await audit.list_user_action_variable_values(user.id)
        self.assertEqual((values[0]['vm'], values[0]['service'], values[0]['action']), ('vm2', 'svc2', 'run2'))
        await audit.delete_config_resource_references('Site', [], [], [('vm2', 'svc2', 'run2')])
        self.assertEqual(await audit.list_user_action_variable_values(user.id), [])

    async def test_bootstrap_rejects_default_password(self):
        await audit.close()
        payload = {'path': str(self.root / 'empty.sqlite3'), 'local_admin': {'password': 'replace-with-a-strong-password'}}
        (self.root / 'sqlite.json').write_text(json.dumps(payload))
        with self.assertRaisesRegex(RuntimeError, 'at least 8'):
            await audit.initialize()
        self.assertIsNone(audit._pool)
        payload['local_admin']['password'] = 'test-password-123'
        (self.root / 'sqlite.json').write_text(json.dumps(payload))
        await audit.initialize()
        self.assertEqual(len(await audit.list_users()), 1)

    async def test_cancelled_transaction_rolls_back(self):
        ready = asyncio.Event()

        async def interrupted_write():
            async with audit._require_pool().acquire() as conn:
                async with conn.transaction():
                    await conn.execute("UPDATE maintain_tool_users SET display_name = 'cancelled'")
                    ready.set()
                    await asyncio.Future()

        task = asyncio.create_task(interrupted_write())
        await ready.wait()
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertNotEqual((await audit.list_users())[0]['display_name'], 'cancelled')

    async def test_invalid_backend_fails(self):
        await audit.close()
        with patch.dict(os.environ, {'MAINTAIN_TOOL_DB_BACKEND': 'typo'}):
            with self.assertRaisesRegex(RuntimeError, 'postgres or sqlite'):
                await audit.initialize()


class SQLiteHTTPTests(unittest.TestCase):
    def test_login_bearer_permissions_and_logout(self):
        from fastapi.testclient import TestClient
        from server.main import app
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'sqlite.json').write_text(json.dumps({
                'path': str(root / 'http.sqlite3'),
                'local_admin': {'password': 'test-password-123'},
            }))
            with patch.object(config_store, 'CONFIG_DIR', root), patch.dict(os.environ, {
                'MAINTAIN_TOOL_DB_BACKEND': 'sqlite', 'MAINTAIN_TOOL_SESSION_COOKIE_SECURE': 'false',
            }), patch.object(audit, 'log_operation'), TestClient(app) as client:
                self.assertEqual(client.get('/api/auth/me').status_code, 401)
                response = client.post('/api/auth/login', json={
                    'dc': 'local', 'name': 'admin', 'pwd': 'test-password-123'})
                self.assertEqual(response.status_code, 200, response.text)
                self.assertTrue(response.json()['is_local_admin'])
                self.assertNotIn('set-cookie', response.headers)
                self.assertEqual(response.headers['cache-control'], 'no-store')
                token = response.json()['access_token']
                client.cookies.set('maintain_tool_session', token)
                self.assertEqual(client.get('/api/auth/me').status_code, 401)
                client.headers['Authorization'] = f'Bearer {token}'

                self.assertEqual(client.get('/api/auth/me').status_code, 200)
                self.assertEqual(client.get('/api/users').status_code, 200)
                self.assertEqual(client.post('/api/auth/logout').status_code, 200)
                self.assertEqual(client.get('/api/auth/me').status_code, 401)

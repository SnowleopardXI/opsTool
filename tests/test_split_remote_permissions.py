import unittest
from unittest.mock import patch

from fastapi import HTTPException
from server import audit
from server.api.dependencies import require_file_access, require_remote_access
from server.api.routers.auth import _auth_user_response
from tests import test_sqlite_storage
from tests.test_resource_config_api import make_request


class SplitRemotePermissionsTests(unittest.IsolatedAsyncioTestCase):
    asyncSetUp = test_sqlite_storage.SQLiteStorageTests.asyncSetUp
    asyncTearDown = test_sqlite_storage.SQLiteStorageTests.asyncTearDown

    async def actor(self, groups):
        users = await audit.list_users()
        name = f'actor{len(users)}'
        await audit.create_ad_user({'dc': 'example', 'sAMAccountName': name}, False, [g['id'] for g in groups])
        with patch.object(audit, 'authenticate_with_ad', return_value=True):
            return await audit.authenticate_user('example', name, 'secret')

    async def test_independent_grants_and_backend_denials(self):
        for ssh, files in ((False, False), (True, False), (False, True), (True, True)):
            group = await audit.create_group(name=f'{ssh}-{files}', all_sites=False, sites=['lab'], allow_remote_access=ssh, allow_file_access=files)
            user = await self.actor([group])
            request = make_request()
            request.state.audit_user = user
            self.assertEqual(user.can_remote_access('LAB'), ssh)
            self.assertEqual(user.can_file_access('LAB'), files)
            self.assertFalse(user.can_file_access('other'))
            self.assertEqual(_auth_user_response(user).file_access_sites, ['lab'] if files else [])
            for check, allowed in ((require_remote_access, ssh), (require_file_access, files)):
                if allowed:
                    self.assertIs(check(request, 'lab'), user)
                else:
                    with self.assertRaises(HTTPException) as error:
                        check(request, 'lab')
                    self.assertEqual(error.exception.status_code, 403)
            # A restart must not re-copy SSH into the independently saved file grant.
            await audit.close()
            await audit.initialize()
            self.assertEqual((next(g for g in await audit.list_groups() if g['id'] == group['id']))['allow_file_access'], files)

    async def test_navigation_clears_both_and_group_grants_combine(self):
        ssh = await audit.create_group(name='ssh', all_sites=True, sites=[], allow_remote_access=True)
        files = await audit.create_group(name='files', all_sites=False, sites=['lab'], allow_remote_access=False, allow_file_access=True)
        user = await self.actor([ssh, files])
        self.assertTrue(user.can_remote_access('other'))
        self.assertTrue(user.can_file_access('lab'))
        self.assertFalse(user.can_file_access('other'))
        nav = await audit.update_group(files['id'], name='files', all_sites=False, sites=['lab'], allow_remote_access=True, allow_file_access=True, navigation_only=True)
        self.assertFalse(nav['allow_remote_access'])
        self.assertFalse(nav['allow_file_access'])

    async def test_legacy_migration_copies_grants_once(self):
        group = await audit.create_group(name='legacy', all_sites=True, sites=[], allow_remote_access=True)
        await audit._require_pool().execute('ALTER TABLE maintain_tool_groups DROP COLUMN allow_file_access')
        await audit.close()
        await audit.initialize()
        self.assertTrue((next(g for g in await audit.list_groups() if g['id'] == group['id']))['allow_file_access'])

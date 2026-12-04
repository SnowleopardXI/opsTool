import unittest
from unittest.mock import patch

from fastapi import HTTPException
from server import audit, config_store, main
from server.api.dependencies import require_site_access, require_remote_access, visible_config
from server.api.routers.auth import _auth_user_response
from server.models import SiteLinksUpdateRequest, ScriptsConfig
from tests.factories import make_site
from tests.test_resource_config_api import make_request
from tests import test_sqlite_storage


class NavigationPermissionTests(unittest.IsolatedAsyncioTestCase):
    asyncSetUp = test_sqlite_storage.SQLiteStorageTests.asyncSetUp
    asyncTearDown = test_sqlite_storage.SQLiteStorageTests.asyncTearDown

    async def actor(self, group):
        await audit.create_ad_user({'dc': 'example', 'sAMAccountName': 'navigator'}, False, [group['id']])
        with patch.object(audit, 'authenticate_with_ad', return_value=True):
            return await audit.authenticate_user('example', 'navigator', 'secret')

    async def test_navigation_visibility_and_denials(self):
        group = await audit.create_group(name='Navigation', all_sites=False, sites=['lab'], allow_remote_access=True, navigation_only=True)
        self.assertFalse(group['allow_remote_access'])
        user = await self.actor(group)
        self.assertTrue(user.can_navigate_site('LAB'))
        self.assertFalse(user.can_navigate_site('other'))
        self.assertFalse(user.can_access_site('lab'))
        self.assertFalse(user.can_remote_access('lab'))
        self.assertEqual(_auth_user_response(user).navigation_sites, ['lab'])
        config = make_site()
        config.link_groups = SiteLinksUpdateRequest(link_groups=[{'name': 'Docs', 'links': [{'name': 'Home', 'url': 'https://example.com'}]}]).link_groups
        config_store.save_config(config)
        config_store.save_config(make_site('other'))
        request = make_request()
        request.state.audit_user = user
        for check in (require_site_access, require_remote_access):
            with self.assertRaises(HTTPException) as error:
                check(request, 'lab')
            self.assertEqual(error.exception.status_code, 403)
        with self.assertRaises(HTTPException):
            await main.update_site_links('lab', SiteLinksUpdateRequest(), request)
        result = main.get_config('lab', request)
        self.assertEqual(result.vms, {})
        self.assertEqual(result.link_groups, config.link_groups)
        with self.assertRaises(HTTPException):
            main.get_config('other', request)
        combined = main._visible_combined_configs(user, {'lab': config, 'other': make_site('other')}, ScriptsConfig())
        self.assertEqual(set(combined.configs), {'lab'})
        self.assertEqual(combined.configs['lab'].vms, {})
        summaries = main.list_configs(request)
        self.assertEqual(len(summaries), 1)
        self.assertEqual((summaries[0].vm_count, summaries[0].service_count, summaries[0].action_count), (0, 0, 0))
        self.assertEqual(await main._collect_user_action_variable_values(user, {'lab': config}), [])
        _, token = await audit.create_session(user)
        await audit.close()
        await audit.initialize()
        reloaded = await audit.get_session_user(token)
        self.assertTrue(reloaded.can_navigate_site('lab'))
        self.assertFalse(reloaded.can_access_site('lab'))

    async def test_all_sites_and_additive_operations(self):
        group = await audit.create_group(name='Navigation', all_sites=True, sites=[], allow_remote_access=False, navigation_only=True)
        user = await self.actor(group)
        self.assertTrue(user.can_navigate_site('any-site'))
        self.assertFalse(user.can_access_site('any-site'))
        ops = await audit.create_group(name='Ops', all_sites=False, sites=['lab'], allow_remote_access=True)
        await audit.update_user(user.id, is_dev=None, enabled=None, password=None, group_ids=[group['id'], ops['id']])
        with patch.object(audit, 'authenticate_with_ad', return_value=True):
            user = await audit.authenticate_user('example', 'navigator', 'secret')
        self.assertTrue(user.can_access_site('lab'))
        self.assertTrue(user.can_remote_access('lab'))
        self.assertFalse(user.can_access_site('other'))
        self.assertTrue(visible_config(make_site(), user).vms)
        await audit.update_group(ops['id'], name='Ops', all_sites=False, sites=['lab'], allow_remote_access=True, navigation_only=True)
        with patch.object(audit, 'authenticate_with_ad', return_value=True):
            user = await audit.authenticate_user('example', 'navigator', 'secret')
        self.assertFalse(user.can_access_site('lab'))
        self.assertFalse(user.can_remote_access('lab'))


class NavigationHttpTests(unittest.TestCase):
    def test_vm_ip_is_visible_for_all_users_with_site_access(self):
        import tempfile
        from contextlib import closing
        from pathlib import Path
        from unittest.mock import AsyncMock
        from fastapi.testclient import TestClient
        from tests.factories import make_user

        base = dict(
            is_dev=False, is_local_admin=False, all_sites=False,
            sites=frozenset({"lab"}), remote_access_all_sites=False,
            remote_access_sites=frozenset(), file_access_all_sites=False,
            file_access_sites=frozenset(),
        )
        users = [
            ("standard", make_user(**base)),
            ("ssh", make_user(**{**base, "remote_access_sites": frozenset({"lab"})})),
            ("file", make_user(**{**base, "file_access_sites": frozenset({"lab"})})),
            ("read-only", make_user(**{**base, "read_only": True, "file_access_sites": frozenset({"lab"})})),
            ("local-admin", make_user(**{**base, "is_local_admin": True})),
        ]
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(config_store, "CONFIG_DIR", Path(directory)), \
                patch.object(audit, "get_session_user", new=AsyncMock()) as session, \
                patch.object(audit, "record_operation", new=AsyncMock()), \
                patch.object(audit, "list_user_action_variable_values", new=AsyncMock(return_value=[])):
            config_store.save_config(make_site("lab", ip="192.0.2.10"))
            config_store.save_config(make_site("other", ip="192.0.2.20"))
            with closing(TestClient(main.app, headers={"Authorization": "Bearer fixture-token"})) as client:
                for role, user in users:
                    session.return_value = user
                    with self.subTest(role=role):
                        for path in ("/api/configs/lab", "/api/configs/combined", "/api/configs/console-state"):
                            response = client.get(path)
                            self.assertEqual(response.status_code, 200, (role, path, response.text))
                            payload = response.json()
                            if path == "/api/configs/console-state":
                                payload = payload["combined"]
                            if path != "/api/configs/lab":
                                if not user.is_local_admin:
                                    self.assertNotIn("other", payload["configs"])
                                payload = payload["configs"]["lab"]
                            vm = payload["vms"]["vm1"]
                            self.assertEqual(vm["ip"], "192.0.2.10", (role, path))
                            self.assertEqual((vm["user"], vm["port"], vm["password"], vm["key"]), ("", 0, None, None))
                            self.assertEqual(vm["services"]["api"]["actions"]["restart"]["script"], "")
                            expected_location = "/srv/api" if user.can_remote_access("lab") or user.can_file_access("lab") else ""
                            self.assertEqual(vm["services"]["api"]["location"], expected_location)
                        if not user.is_local_admin:
                            self.assertEqual(client.get("/api/configs/other").status_code, 403)

    def test_navigation_http_cannot_read_or_operate_vms(self):
        import tempfile
        from pathlib import Path
        from unittest.mock import AsyncMock
        from fastapi.testclient import TestClient
        from tests.factories import make_user
        user = make_user(is_dev=False, is_local_admin=False, all_sites=False, sites=frozenset(), remote_access_all_sites=False, navigation_sites=frozenset({'lab'}))
        with tempfile.TemporaryDirectory() as directory, patch.object(config_store, 'CONFIG_DIR', Path(directory)), patch.object(audit, 'get_session_user', new=AsyncMock(return_value=user)), patch.object(audit, 'record_operation', new=AsyncMock()), patch.object(audit, 'list_user_action_variable_values', new=AsyncMock(return_value=[])):
            config_store.save_config(make_site())
            client = TestClient(main.app)
            self.assertEqual(client.get('/api/configs/lab').json()['vms'], {})
            self.assertEqual(client.get('/api/configs/console-state').json()['combined']['configs']['lab']['vms'], {})
            for method, path, body in [
                ('post', '/api/configs/lab/health-checks', None),
                ('post', '/api/configs/lab/vms/vm1/health-checks', None),
                ('put', '/api/configs/lab/links', {'link_groups': []}),
                ('delete', '/api/configs/lab/vms/vm1', None),
                ('get', '/api/configs/lab/vms/vm1/connection', None),
            ]:
                response = client.request(method, path, json=body)
                self.assertEqual(response.status_code, 403, (path, response.text))

from __future__ import annotations

import asyncio
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException, Request

from server import config_store, main
from server.models import (
    ActionConfig,
    ActionRenameRequest,
    ServiceConfig,
    ServiceRenameRequest,
    SiteConfig,
    SiteTagUpdateRequest,
    VMRenameRequest,
)
from tests.factories import make_site, make_user, make_vm


def make_request() -> Request:
    request = Request({"type": "http", "method": "POST", "path": "/", "headers": [], "query_string": b""})
    request.state.audit_user = make_user(is_dev=True, all_sites=True)
    return request


class ResourceConfigApiTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary_directory.cleanup)
        self.config_patch = patch.object(config_store, "CONFIG_DIR", Path(self.temporary_directory.name))
        self.config_patch.start()
        self.addCleanup(self.config_patch.stop)
        config_store.save_config(make_site("lab"))

    async def test_site_create_rejects_duplicate_without_overwriting(self) -> None:
        original = config_store.load_config("lab")
        with self.assertRaises(HTTPException) as error:
            await main.create_config(SiteConfig(site="lab", tag="replacement"), make_request())

        self.assertEqual(error.exception.status_code, 409)
        self.assertEqual(config_store.load_config("lab"), original)

    async def test_concurrent_vm_creates_keep_both_updates(self) -> None:
        await asyncio.gather(
            main.create_vm_config("lab", "vm2", make_vm(ip="10.0.0.2"), make_request()),
            main.create_vm_config("lab", "vm3", make_vm(ip="10.0.0.3"), make_request()),
        )

        saved = config_store.load_config("lab")
        self.assertEqual(saved.vms["vm2"].ip, "10.0.0.2")
        self.assertEqual(saved.vms["vm3"].ip, "10.0.0.3")

    async def test_concurrent_duplicate_vm_create_has_one_winner(self) -> None:
        results = await asyncio.gather(
            main.create_vm_config("lab", "vm2", make_vm(ip="10.0.0.2"), make_request()),
            main.create_vm_config("lab", "vm2", make_vm(ip="10.0.0.3"), make_request()),
            return_exceptions=True,
        )

        failures = [result for result in results if isinstance(result, HTTPException)]
        successes = [result for result in results if isinstance(result, SiteConfig)]
        self.assertEqual(len(successes), 1)
        self.assertEqual(len(failures), 1)
        self.assertEqual(failures[0].status_code, 409)
        self.assertIn(config_store.load_config("lab").vms["vm2"].ip, {"10.0.0.2", "10.0.0.3"})

    async def test_site_tag_can_be_updated_without_replacing_resources(self) -> None:
        saved = await main.update_site_tag("lab", SiteTagUpdateRequest(tag=" Production "), make_request())

        self.assertEqual(saved.tag, "Production")
        self.assertIn("vm1", saved.vms)

    async def test_vm_rename_updates_latest_config_and_references(self) -> None:
        payload = VMRenameRequest(new_vm="renamed", config=make_vm(ip="10.0.0.9"))
        with (
            patch.object(main.audit, "rename_vm_references", new=AsyncMock()) as migrate,
            patch.object(main, "close_sftp_pool_vm") as close_pool,
        ):
            saved = await main.rename_vm_config("lab", "vm1", payload, make_request())

        self.assertNotIn("vm1", saved.vms)
        self.assertEqual(saved.vms["renamed"].ip, "10.0.0.9")
        self.assertIn("api", saved.vms["renamed"].services)
        migrate.assert_awaited_once_with("lab", "vm1", "renamed")
        close_pool.assert_called_once_with("lab", "vm1")

    async def test_vm_rename_migrates_jump_references_and_delete_blocks_dependents(self) -> None:
        config_store.save_config(SiteConfig(site="lab", vms={
            "jump": make_vm(ip="10.0.0.1"),
            "target": make_vm(ip="10.0.0.2", jump_vm="jump"),
        }))
        payload = VMRenameRequest(new_vm="gateway", config=make_vm(ip="10.0.0.1"))
        with patch.object(main.audit, "rename_vm_references", new=AsyncMock()):
            saved = await main.rename_vm_config("lab", "jump", payload, make_request())
        self.assertEqual(saved.vms["target"].jump_vm, "gateway")

        with self.assertRaises(HTTPException) as error:
            await main.delete_vm_config("lab", "gateway", make_request())
        self.assertEqual(error.exception.status_code, 409)

    async def test_cross_site_jump_reference_is_validated_migrated_and_blocks_delete(self) -> None:
        config_store.save_config(SiteConfig(site="gateway", vms={
            "bastion": make_vm(ip="10.0.0.1"),
        }))
        config_store.save_config(SiteConfig(site="app", vms={
            "target": make_vm(ip="10.0.0.2", jump_site="gateway", jump_vm="bastion"),
        }))

        payload = VMRenameRequest(new_vm="edge", config=make_vm(ip="10.0.0.1"))
        with patch.object(main.audit, "rename_vm_references", new=AsyncMock()):
            await main.rename_vm_config("gateway", "bastion", payload, make_request())

        self.assertEqual(config_store.load_config("app").vms["target"].jump_vm, "edge")
        with self.assertRaises(HTTPException) as error:
            await main.delete_vm_config("gateway", "edge", make_request())
        self.assertEqual(error.exception.status_code, 409)
        self.assertIn("app/target", str(error.exception.detail))

    async def test_site_rename_migrates_cross_site_jump_reference(self) -> None:
        config_store.save_config(SiteConfig(site="gateway", vms={
            "bastion": make_vm(ip="10.0.0.1"),
        }))
        config_store.save_config(SiteConfig(site="app", vms={
            "target": make_vm(ip="10.0.0.2", jump_site="gateway", jump_vm="bastion"),
        }))

        with patch.object(main.audit, "rename_site_references", new=AsyncMock()):
            await main.rename_config("gateway", main.SiteRenameRequest(new_site="edge"), make_request())

        self.assertEqual(config_store.load_config("app").vms["target"].jump_site, "edge")

    async def test_cross_site_jump_requires_existing_direct_vm_and_blocks_site_delete(self) -> None:
        config_store.save_config(SiteConfig(site="gateway", vms={
            "bastion": make_vm(ip="10.0.0.1"),
        }))
        config_store.save_config(SiteConfig(site="app", vms={
            "target": make_vm(ip="10.0.0.2", jump_site="gateway", jump_vm="bastion"),
        }))

        with self.assertRaises(HTTPException) as delete_error:
            await main.delete_config("gateway", make_request())
        self.assertEqual(delete_error.exception.status_code, 409)
        self.assertIn("app/target", str(delete_error.exception.detail))

        with self.assertRaises(HTTPException) as missing_error:
            await main.create_vm_config(
                "lab",
                "broken",
                make_vm(jump_site="gateway", jump_vm="missing"),
                make_request(),
            )
        self.assertEqual(missing_error.exception.status_code, 400)

    async def test_cross_site_jump_requires_access_to_jump_site(self) -> None:
        config_store.save_config(SiteConfig(site="gateway", vms={
            "bastion": make_vm(ip="10.0.0.1"),
        }))
        request = make_request()
        request.state.audit_user = make_user(
            is_dev=False,
            is_local_admin=False,
            all_sites=False,
            sites=frozenset({"lab"}),
            remote_access_all_sites=False,
            remote_access_sites=frozenset({"lab"}),
        )

        with self.assertRaises(HTTPException) as error:
            await main.create_vm_config(
                "lab",
                "target",
                make_vm(jump_site="gateway", jump_vm="bastion"),
                request,
            )

        self.assertEqual(error.exception.status_code, 403)
        self.assertNotIn("gateway", str(error.exception.detail))

    async def test_scoped_developer_can_preserve_existing_cross_site_jump(self) -> None:
        config_store.save_config(SiteConfig(site="gateway", vms={
            "bastion": make_vm(ip="10.0.0.1"),
        }))
        target = make_vm(ip="10.0.0.2", jump_site="gateway", jump_vm="bastion")
        config_store.save_config(SiteConfig(site="lab", vms={"target": target}))
        request = make_request()
        request.state.audit_user = make_user(
            is_local_admin=False,
            all_sites=False,
            sites=frozenset({"lab"}),
            remote_access_all_sites=False,
            remote_access_sites=frozenset({"lab"}),
        )

        saved = await main.update_vm_config(
            "lab",
            "target",
            target.model_copy(update={"port": 2222}),
            request,
        )

        self.assertEqual(saved.vms["target"].port, 2222)
        self.assertEqual(saved.vms["target"].jump_site, "gateway")

    async def test_vm_and_service_create_update_and_delete(self) -> None:
        created_vm = await main.create_vm_config("lab", "vm2", make_vm(ip="10.0.0.20"), make_request())
        self.assertEqual(created_vm.vms["vm2"].ip, "10.0.0.20")
        with self.assertRaises(HTTPException) as duplicate_vm:
            await main.create_vm_config("lab", "vm2", make_vm(), make_request())
        self.assertEqual(duplicate_vm.exception.status_code, 409)

        updated_vm = await main.update_vm_config("lab", "vm2", make_vm(ip="10.0.0.21", services={}), make_request())
        self.assertEqual(updated_vm.vms["vm2"].ip, "10.0.0.21")
        self.assertIn("api", updated_vm.vms["vm2"].services)

        worker = ServiceConfig(location="/srv/worker", actions={"run": "true"})
        created_service = await main.create_service_config("lab", "vm2", "worker", worker, make_request())
        self.assertIn("worker", created_service.vms["vm2"].services)
        with self.assertRaises(HTTPException) as duplicate_service:
            await main.create_service_config("lab", "vm2", "worker", worker, make_request())
        self.assertEqual(duplicate_service.exception.status_code, 409)

        with patch.object(main.audit, "delete_service_references", new=AsyncMock()) as service_cleanup:
            deleted_service = await main.delete_service_config("lab", "vm2", "worker", make_request())
        self.assertNotIn("worker", deleted_service.vms["vm2"].services)
        service_cleanup.assert_awaited_once_with("lab", "vm2", "worker")

        with patch.object(main.audit, "delete_vm_references", new=AsyncMock()) as vm_cleanup:
            deleted_vm = await main.delete_vm_config("lab", "vm2", make_request())
        self.assertNotIn("vm2", deleted_vm.vms)
        vm_cleanup.assert_awaited_once_with("lab", ["vm2"])

    async def test_service_update_and_rename_preserve_actions(self) -> None:
        update = ServiceConfig(location="/srv/new", use_sudo=True, actions={"ignored": "false"})
        updated = await main.update_service_config("lab", "vm1", "api", update, make_request())
        self.assertEqual(updated.vms["vm1"].services["api"].location, "/srv/new")
        self.assertIn("restart", updated.vms["vm1"].services["api"].actions)
        self.assertNotIn("ignored", updated.vms["vm1"].services["api"].actions)

        payload = ServiceRenameRequest(new_service="backend", config=update)
        with patch.object(main.audit, "rename_service_references", new=AsyncMock()) as migrate:
            renamed = await main.rename_service_config("lab", "vm1", "api", payload, make_request())

        self.assertNotIn("api", renamed.vms["vm1"].services)
        self.assertIn("restart", renamed.vms["vm1"].services["backend"].actions)
        migrate.assert_awaited_once_with("lab", "vm1", "api", "backend")

    async def test_action_update_preserves_other_latest_services(self) -> None:
        config = config_store.load_config("lab")
        vm = config.vms["vm1"]
        services = {
            **vm.services,
            "worker": ServiceConfig(location="/srv/worker", actions={}),
        }
        config_store.save_config(config.model_copy(update={
            "vms": {**config.vms, "vm1": vm.model_copy(update={"services": services})},
        }))

        saved = await main.update_action_config(
            "lab",
            "vm1",
            "api",
            "restart",
            "echo updated",
            make_request(),
        )

        self.assertIn("worker", saved.vms["vm1"].services)
        self.assertEqual(saved.vms["vm1"].services["api"].actions["restart"], "echo updated")

    async def test_action_create_rename_and_delete_migrate_references(self) -> None:
        created = await main.create_action_config(
            "lab",
            "vm1",
            "api",
            "status",
            ActionConfig(script="systemctl status api", variables={"unit": "api"}),
            make_request(),
        )
        self.assertIn("status", created.vms["vm1"].services["api"].actions)
        with self.assertRaises(HTTPException) as duplicate_action:
            await main.create_action_config("lab", "vm1", "api", "status", "true", make_request())
        self.assertEqual(duplicate_action.exception.status_code, 409)

        with patch.object(main.audit, "rename_action_references", new=AsyncMock()) as migrate:
            renamed = await main.rename_action_config(
                "lab",
                "vm1",
                "api",
                "status",
                ActionRenameRequest(new_action="inspect", config="systemctl status api --no-pager"),
                make_request(),
            )
        self.assertNotIn("status", renamed.vms["vm1"].services["api"].actions)
        self.assertEqual(renamed.vms["vm1"].services["api"].actions["inspect"], "systemctl status api --no-pager")
        migrate.assert_awaited_once_with("lab", "vm1", "api", "status", "inspect")
        with self.assertRaises(HTTPException) as rename_collision:
            await main.rename_action_config(
                "lab",
                "vm1",
                "api",
                "inspect",
                ActionRenameRequest(new_action="restart", config="true"),
                make_request(),
            )
        self.assertEqual(rename_collision.exception.status_code, 409)

        with patch.object(main.audit, "delete_action_references", new=AsyncMock()) as cleanup:
            deleted = await main.delete_action_config("lab", "vm1", "api", "inspect", make_request())
        self.assertNotIn("inspect", deleted.vms["vm1"].services["api"].actions)
        cleanup.assert_awaited_once_with("lab", "vm1", "api", "inspect")
        with self.assertRaises(HTTPException) as missing_action:
            await main.delete_action_config("lab", "vm1", "api", "inspect", make_request())
        self.assertEqual(missing_action.exception.status_code, 404)

    async def test_whole_site_update_cleans_removed_nested_references(self) -> None:
        existing = config_store.load_config("lab")
        vm1 = existing.vms["vm1"]
        worker = ServiceConfig(location="/srv/worker", actions={"run": "true"})
        expanded_vm1 = vm1.model_copy(update={"services": {**vm1.services, "worker": worker}})
        existing = existing.model_copy(update={"vms": {"vm1": expanded_vm1, "vm2": make_vm()}})
        config_store.save_config(existing)

        api_without_actions = vm1.services["api"].model_copy(update={"actions": {}})
        replacement_vm1 = expanded_vm1.model_copy(update={"services": {"api": api_without_actions}})
        replacement = existing.model_copy(update={"vms": {"vm1": replacement_vm1}})
        with patch.object(main.audit, "delete_config_resource_references", new=AsyncMock()) as cleanup:
            await main.put_config("lab", replacement, make_request())

        cleanup.assert_awaited_once_with(
            "lab",
            ["vm2"],
            [("vm1", "worker")],
            [("vm1", "api", "restart")],
        )

    async def test_action_reference_failure_restores_config(self) -> None:
        original = config_store.load_config("lab")
        payload = ActionRenameRequest(new_action="reboot", config="systemctl reboot")
        with patch.object(
            main.audit,
            "rename_action_references",
            new=AsyncMock(side_effect=RuntimeError("database unavailable")),
        ):
            with self.assertRaisesRegex(RuntimeError, "database unavailable"):
                await main.rename_action_config("lab", "vm1", "api", "restart", payload, make_request())

        self.assertEqual(config_store.load_config("lab"), original)

    async def test_create_rejects_unaddressable_nested_resource_names(self) -> None:
        invalid_vm = make_vm().model_copy(update={
            "services": {"api/v2": ServiceConfig(location="/srv/api", actions={})},
        })
        with self.assertRaises(HTTPException) as vm_error:
            await main.create_vm_config("lab", "vm2", invalid_vm, make_request())
        self.assertEqual(vm_error.exception.status_code, 400)

        invalid_service = ServiceConfig(location="/srv/api", actions={"restart/now": "true"})
        with self.assertRaises(HTTPException) as service_error:
            await main.create_service_config("lab", "vm1", "worker", invalid_service, make_request())
        self.assertEqual(service_error.exception.status_code, 400)


if __name__ == "__main__":
    unittest.main()

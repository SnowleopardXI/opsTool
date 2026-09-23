from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from server import config_store, main
from server.models import ServiceConfig, SiteConfig
from tests.factories import make_user, make_vm


class ResourceConfigHttpTests(unittest.TestCase):
    def test_tag_management_creates_renames_and_rejects_in_use_deletion(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory, patch.object(
            config_store, "CONFIG_DIR", Path(temporary_directory)
        ), patch.object(
            main.audit, "get_session_user", new=AsyncMock(return_value=make_user())
        ) as current_user, patch.object(
            main.audit, "record_operation", new=AsyncMock()
        ), patch.object(
            main.audit, "list_user_action_variable_values", new=AsyncMock(return_value=[])
        ):
            client = TestClient(main.app)
            self.assertEqual(client.post("/api/configs", json={"site": "alpha", "tag": "Old", "vms": {}}).status_code, 201)
            self.assertEqual(client.post("/api/configs", json={"site": "beta", "tag": "Old", "vms": {}}).status_code, 201)
            self.assertEqual(client.post("/api/configs/tags", json={"tag": "Unused", "color": "#aabbcc"}).status_code, 201)
            self.assertEqual(client.post("/api/configs/tags", json={"tag": "Old", "color": "#123456"}).status_code, 409)
            self.assertEqual(client.post("/api/configs/tags", json={"tag": "Invalid", "color": "red"}).status_code, 422)
            self.assertEqual(client.get("/api/configs/combined").json()["tags"], [
                {"name": "Old", "color": "", "site_count": 2},
                {"name": "Unused", "color": "#aabbcc", "site_count": 0},
            ])
            renamed = client.post("/api/configs/tags/rename", json={"tag": "Old", "new_tag": "New"})
            self.assertEqual(renamed.json(), {"name": "New", "color": "", "site_count": 2})
            self.assertEqual([config_store.load_config(site).tag for site in ("alpha", "beta")], ["New", "New"])
            self.assertEqual(client.post("/api/configs/tags/delete", json={"tag": "New"}).status_code, 409)
            self.assertEqual(client.post("/api/configs/tags/rename", json={"tag": "New", "new_tag": "Unused"}).status_code, 409)
            self.assertEqual(client.put("/api/configs/tags/color", json={"tag": "New", "color": "#ffffff"}).status_code, 200)
            self.assertEqual(client.get("/api/configs/console-state").json()["combined"]["tag_colors"], {"New": "#ffffff"})
            self.assertEqual(client.put("/api/configs/tags/color", json={"tag": "Unused", "color": ""}).status_code, 200)
            self.assertEqual(config_store.load_tag_colors()["Unused"], "")
            self.assertEqual(client.post("/api/configs/tags/delete", json={"tag": "Unused"}).status_code, 200)
            self.assertNotIn("Unused", config_store.load_tag_colors())

            current_user.return_value = make_user(
                is_dev=False, is_local_admin=False, all_sites=False, sites=frozenset({"alpha"}),
                remote_access_all_sites=False, remote_access_sites=frozenset(),
            )
            self.assertEqual(client.get("/api/configs/combined").json()["tags"],
                             [{"name": "New", "color": "#ffffff", "site_count": 1}])
            self.assertEqual(client.post("/api/configs/tags", json={"tag": "Forbidden", "color": "#000000"}).status_code, 403)
            self.assertEqual(client.post("/api/configs/tags/rename", json={"tag": "New", "new_tag": "Other"}).status_code, 403)
            self.assertEqual(client.put("/api/configs/tags/color", json={"tag": "New", "color": ""}).status_code, 403)
            self.assertEqual(client.post("/api/configs/tags/delete", json={"tag": "New"}).status_code, 403)

    def test_tag_rename_restores_sites_when_catalog_write_fails(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory, patch.object(
            config_store, "CONFIG_DIR", Path(temporary_directory)
        ), patch.object(
            main.audit, "get_session_user", new=AsyncMock(return_value=make_user())
        ), patch.object(
            main.audit, "record_operation", new=AsyncMock()
        ):
            client = TestClient(main.app, raise_server_exceptions=False)
            self.assertEqual(client.post("/api/configs", json={"site": "alpha", "tag": "Old", "vms": {}}).status_code, 201)
            with patch.object(config_store, "rename_tag_color", side_effect=OSError("disk failure")):
                self.assertEqual(client.post("/api/configs/tags/rename", json={"tag": "Old", "new_tag": "New"}).status_code, 500)
            self.assertEqual(config_store.load_config("alpha").tag, "Old")

    def test_tag_color_is_shared_filtered_and_restricted(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory, patch.object(
            config_store, "CONFIG_DIR", Path(temporary_directory)
        ), patch.object(
            main.audit, "get_session_user", new=AsyncMock(return_value=make_user())
        ) as current_user, patch.object(
            main.audit, "record_operation", new=AsyncMock()
        ), patch.object(
            main.audit, "list_user_action_variable_values", new=AsyncMock(return_value=[])
        ):
            client = TestClient(main.app)
            for site, tag in [("alpha", "Production"), ("beta", "Production"), ("gamma", "Staging")]:
                self.assertEqual(client.post("/api/configs", json={"site": site, "tag": tag, "vms": {}}).status_code, 201)

            self.assertEqual(client.put("/api/configs/alpha/tag-color", json={"color": "red"}).status_code, 422)
            self.assertEqual(client.put("/api/configs/alpha/tag-color", json={"color": "#12abef"}).json(),
                             {"tag": "Production", "color": "#12abef"})
            self.assertEqual(client.put("/api/configs/gamma/tag-color", json={"color": "#998877"}).status_code, 200)
            combined = client.get("/api/configs/console-state").json()["combined"]
            self.assertEqual(combined["tag_colors"], {"Production": "#12abef", "Staging": "#998877"})
            self.assertEqual(combined["configs"]["beta"]["tag"], "Production")

            current_user.return_value = make_user(
                is_dev=False, is_local_admin=False, all_sites=False, sites=frozenset({"beta"}),
                remote_access_all_sites=False, remote_access_sites=frozenset(),
            )
            visible = client.get("/api/configs/combined").json()
            self.assertEqual(list(visible["configs"]), ["beta"])
            self.assertEqual(visible["tag_colors"], {"Production": "#12abef"})
            self.assertEqual(client.put("/api/configs/beta/tag-color", json={"color": "#000000"}).status_code, 403)

            current_user.return_value = make_user()
            self.assertEqual(client.put("/api/configs/alpha/tag-color", json={"color": ""}).status_code, 200)
            self.assertEqual(client.get("/api/configs/console-state").json()["combined"]["tag_colors"],
                             {"Staging": "#998877"})
            self.assertEqual(client.put("/api/configs/beta/tag", json={"tag": ""}).status_code, 200)
            self.assertEqual(client.put("/api/configs/beta/tag-color", json={"color": "#ffffff"}).status_code, 400)

    def test_authenticated_crud_routes_work_as_one_http_flow(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory, patch.object(
            config_store,
            "CONFIG_DIR",
            Path(temporary_directory),
        ), patch.object(
            main.audit,
            "get_session_user",
            new=AsyncMock(return_value=make_user()),
        ), patch.object(
            main.audit,
            "record_operation",
            new=AsyncMock(),
        ), patch.object(
            main.audit,
            "rename_site_references",
            new=AsyncMock(),
        ), patch.object(
            main.audit,
            "delete_site_references",
            new=AsyncMock(),
        ), patch.object(
            main.audit,
            "rename_vm_references",
            new=AsyncMock(),
        ), patch.object(
            main.audit,
            "delete_vm_references",
            new=AsyncMock(),
        ), patch.object(
            main.audit,
            "rename_service_references",
            new=AsyncMock(),
        ), patch.object(
            main.audit,
            "delete_service_references",
            new=AsyncMock(),
        ), patch.object(
            main.audit,
            "rename_action_references",
            new=AsyncMock(),
        ), patch.object(
            main.audit,
            "delete_action_references",
            new=AsyncMock(),
        ):
            client = TestClient(main.app)

            self.assertEqual(
                client.post("/api/configs", json=SiteConfig(site="lab").model_dump(mode="json")).status_code,
                201,
            )
            tagged = client.put("/api/configs/lab/tag", json={"tag": "Production"})
            self.assertEqual(tagged.status_code, 200)
            self.assertEqual(tagged.json()["tag"], "Production")

            created_vm = client.post(
                "/api/configs/lab/vms/vm1",
                json=make_vm().model_dump(mode="json", exclude_none=True),
            )
            self.assertEqual(created_vm.status_code, 201)
            updated_vm = client.put(
                "/api/configs/lab/vms/vm1",
                json=make_vm(ip="10.0.0.11", services={}).model_dump(mode="json", exclude_none=True),
            )
            self.assertEqual(updated_vm.status_code, 200)
            self.assertEqual(updated_vm.json()["vms"]["vm1"]["ip"], "10.0.0.11")
            self.assertIn("api", updated_vm.json()["vms"]["vm1"]["services"])

            worker = ServiceConfig(location="/srv/worker", actions={"run": "true"})
            created_service = client.post(
                "/api/configs/lab/vms/vm1/services/worker",
                json=worker.model_dump(mode="json"),
            )
            self.assertEqual(created_service.status_code, 201)
            renamed_service = client.post(
                "/api/configs/lab/vms/vm1/services/worker/rename",
                json={"new_service": "jobs", "config": worker.model_dump(mode="json")},
            )
            self.assertEqual(renamed_service.status_code, 200)
            self.assertIn("jobs", renamed_service.json()["vms"]["vm1"]["services"])

            action_path = "/api/configs/lab/vms/vm1/services/jobs/actions/status"
            self.assertEqual(client.post(action_path, json="systemctl status worker").status_code, 201)
            self.assertEqual(client.put(action_path, json="systemctl status worker --no-pager").status_code, 200)
            renamed_action = client.post(
                f"{action_path}/rename",
                json={"new_action": "inspect", "config": "systemctl status worker --no-pager"},
            )
            self.assertEqual(renamed_action.status_code, 200)
            self.assertEqual(
                client.delete("/api/configs/lab/vms/vm1/services/jobs/actions/inspect").status_code,
                200,
            )

            self.assertEqual(client.delete("/api/configs/lab/vms/vm1/services/jobs").status_code, 200)
            renamed_vm = client.post(
                "/api/configs/lab/vms/vm1/rename",
                json={
                    "new_vm": "app1",
                    "config": make_vm(ip="10.0.0.12", services={}).model_dump(mode="json", exclude_none=True),
                },
            )
            self.assertEqual(renamed_vm.status_code, 200)
            self.assertIn("app1", renamed_vm.json()["vms"])
            self.assertEqual(client.delete("/api/configs/lab/vms/app1").status_code, 200)

            renamed_site = client.post("/api/configs/lab/rename", json={"new_site": "prod"})
            self.assertEqual(renamed_site.status_code, 200)
            self.assertEqual(renamed_site.json()["site"], "prod")
            self.assertEqual(client.delete("/api/configs/prod").status_code, 200)
            self.assertEqual(client.get("/api/configs/prod").status_code, 404)

    def test_crud_routes_reject_missing_session(self) -> None:
        with patch.object(main.audit, "get_session_user", new=AsyncMock(return_value=None)), patch.object(
            main.audit,
            "record_operation",
            new=AsyncMock(),
        ):
            response = TestClient(main.app).post(
                "/api/configs",
                json=SiteConfig(site="lab").model_dump(mode="json"),
            )

        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.json(), {"detail": "Authentication required."})


if __name__ == "__main__":
    unittest.main()

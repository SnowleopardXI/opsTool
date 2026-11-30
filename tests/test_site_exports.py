import io
import unittest
import zipfile
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from openpyxl import load_workbook

from server.api.routers.connections import router
from tests.factories import make_user
from server.models import ActionConfig, OssInstanceConfig, ScriptsConfig, SharedScript, SiteConfig, VMConfig, ServiceConfig, SiteLinkGroup, SiteLink, SshRuntimeConfig
from server.connection_exports import ConnectionExportError
from server.site_exports import inventory_zip


KEY = "-----BEGIN PRIVATE KEY-----\nexample\n-----END PRIVATE KEY-----\n"


class SiteExportTests(unittest.TestCase):
    def test_archive_contents_and_references(self):
        vm = VMConfig(ip="host", user="ops", password="=handover-password", key=KEY, key_ref="shared", services={"=formula": ServiceConfig(location="/srv/app")}, jump_vm="empty")
        config = SiteConfig(site="Lab", vms={"app": vm, "empty": VMConfig(ip="jump", user="ops", key=KEY, key_ref="shared")}, link_groups=[SiteLinkGroup(name="门户", links=[SiteLink(name="首页", url="https://example.com")])])
        with zipfile.ZipFile(io.BytesIO(inventory_zip({"Lab": config, "lab": SiteConfig(site="lab"), "Key映射": SiteConfig(site="Key映射")}))) as archive:
            keys = [name for name in archive.namelist() if name.startswith("keys/")]
            self.assertEqual(len(keys), 1)
            self.assertEqual(archive.read(keys[0]).decode(), KEY)
            book = load_workbook(io.BytesIO(archive.read("sites.xlsx")))
            self.assertEqual(len(book.sheetnames), 4)
            self.assertEqual(book["Lab"]["L2"].value, "=formula")
            self.assertEqual(book["Lab"]["L2"].data_type, "s")
            self.assertEqual(book["Lab"]["H2"].value, "Lab")
            self.assertEqual(book["Lab"].max_row, 3)
            self.assertEqual(book["Key Config"].max_row, 3)
            self.assertEqual(book["Lab"]["O1"].value, "Password")
            self.assertEqual(book["Lab"]["O2"].value, "=handover-password")
            self.assertEqual(book["Lab"]["O2"].data_type, "s")
            self.assertIsNone(book["Lab"]["O3"].value)
            urls = load_workbook(io.BytesIO(archive.read("site-urls.xlsx")))
            self.assertEqual(urls.active["D2"].value, "https://example.com")

    def test_empty_inventory(self):
        with zipfile.ZipFile(io.BytesIO(inventory_zip({}))) as archive:
            self.assertEqual(set(archive.namelist()), {"sites.xlsx", "site-urls.xlsx", "oss-instances.xlsx", "actions.xlsx"})

    def test_oss_credentials_actions_and_shared_scripts_are_complete_text(self):
        body = "=echo fixture\n" + "x" * 40000
        config = SiteConfig(site="Lab", oss_instances={
            "primary": OssInstanceConfig(endpoint="https://s3.example.invalid", bucket="bucket",
                access_key="=access", secret_key="=secret", path_style=False, verify_ssl=True),
        }, vms={"app": VMConfig(ip="host", user="ops", services={
            "api": ServiceConfig(location="/srv/api", use_sudo=True, actions={
                "inline": "echo inline",
                "shared": ActionConfig(script_id="shared-1", variables={"=name": "=value"}),
            }),
        })})
        scripts = ScriptsConfig(scripts=[SharedScript(id="shared-1", name="=Shared", body=body)])
        with zipfile.ZipFile(io.BytesIO(inventory_zip({"Lab": config}, scripts))) as archive:
            book = load_workbook(io.BytesIO(archive.read("oss-instances.xlsx")))
            self.assertEqual(list(book.active.values)[1], ("Lab", "primary", "https://s3.example.invalid",
                "bucket", "us-east-1", False, True, "=access", "=secret"))
            self.assertEqual(book.active["I2"].data_type, "s")
            actions = load_workbook(io.BytesIO(archive.read("actions.xlsx")))
            self.assertEqual(list(actions["Actions"].values)[1][3:], ("inline", "/srv/api", True, None, "echo inline", 1))
            self.assertEqual(actions["Actions"]["G3"].value, "shared-1")
            self.assertEqual(list(actions["Action Variables"].values)[1], ("Lab", "app", "api", "shared", "=name", "=value", 1))
            self.assertEqual(actions["Action Variables"]["F2"].data_type, "s")
            self.assertEqual("".join(row[2] for row in list(actions["Shared Scripts"].values)[1:]), body)
            self.assertEqual(actions["Shared Scripts"]["B2"].data_type, "s")
            self.assertEqual(actions["Shared Scripts"]["C2"].data_type, "s")

    def test_http_includes_configured_shared_scripts(self):
        app = FastAPI()

        @app.middleware("http")
        async def auth(request, call_next):
            request.state.audit_user = make_user()
            return await call_next(request)

        app.include_router(router)
        scripts = ScriptsConfig(scripts=[SharedScript(id="shared", name="fixture", body="echo shared")])
        with patch("server.api.routers.connections.config_store.load_all_configs", return_value={}), \
                patch("server.api.routers.connections.config_store.load_scripts", return_value=scripts) as load, \
                TestClient(app) as client:
            response = client.get("/api/exports/sites.zip")
        load.assert_called_once()
        self.assertEqual(response.status_code, 200)
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            book = load_workbook(io.BytesIO(archive.read("actions.xlsx")))
            self.assertEqual(book["Shared Scripts"]["C2"].value, "echo shared")

    def test_missing_key_fails_without_exposing_server_path(self):
        config = SiteConfig(site="Lab", vms={"vm": VMConfig(ip="host", user="ops", key="/nonexistent/private-key")})
        with self.assertRaises(ConnectionExportError) as error:
            inventory_zip({"Lab": config})
        self.assertNotIn("/nonexistent", str(error.exception))

    def test_http_permission_and_download(self):
        app = FastAPI()
        user = None

        @app.middleware("http")
        async def auth(request, call_next):
            request.state.audit_user = user
            return await call_next(request)

        app.include_router(router)
        client = TestClient(app)
        with patch("server.api.routers.connections.config_store.load_all_configs", return_value={}) as load, \
                patch("server.api.routers.connections.config_store.load_scripts", return_value=ScriptsConfig()) as load_scripts:
            self.assertEqual(client.get("/api/exports/sites.zip").status_code, 401)
            user = make_user(is_dev=False, is_local_admin=False)
            self.assertEqual(client.get("/api/exports/sites.zip").status_code, 403)
            load.assert_not_called()
            load_scripts.assert_not_called()
            user = make_user(is_dev=True)
            response = client.get("/api/exports/sites.zip")
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.headers["content-type"], "application/zip")
            self.assertIn("no-store", response.headers["cache-control"])
            user = make_user(is_dev=False, is_local_admin=True)
            with patch("server.api.routers.connections.config_store.load_ssh_config", return_value=SshRuntimeConfig(allow_private_key_export=False)):
                self.assertEqual(client.get("/api/exports/sites.zip").status_code, 403)
            with patch("server.api.routers.connections.config_store.load_ssh_config", return_value=SshRuntimeConfig(allow_private_key_export=True)):
                self.assertEqual(client.get("/api/exports/sites.zip").status_code, 200)

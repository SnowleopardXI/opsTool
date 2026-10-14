import io
import unittest
import zipfile
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from openpyxl import load_workbook

from server.api.routers.connections import router
from tests.factories import make_user
from server.models import SiteConfig, VMConfig, ServiceConfig, SiteLinkGroup, SiteLink, SshRuntimeConfig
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
            self.assertEqual(book["Key映射"].max_row, 3)
            self.assertEqual(book["Lab"]["O1"].value, "明文密码")
            self.assertEqual(book["Lab"]["O2"].value, "=handover-password")
            self.assertEqual(book["Lab"]["O2"].data_type, "s")
            self.assertIsNone(book["Lab"]["O3"].value)
            urls = load_workbook(io.BytesIO(archive.read("site-urls.xlsx")))
            self.assertEqual(urls.active["D2"].value, "https://example.com")

    def test_empty_inventory(self):
        with zipfile.ZipFile(io.BytesIO(inventory_zip({}))) as archive:
            self.assertEqual(set(archive.namelist()), {"sites.xlsx", "site-urls.xlsx"})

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
        with patch("server.api.routers.connections.config_store.load_all_configs", return_value={}) as load:
            self.assertEqual(client.get("/api/exports/sites.zip").status_code, 401)
            user = make_user(is_dev=False, is_local_admin=False)
            self.assertEqual(client.get("/api/exports/sites.zip").status_code, 403)
            load.assert_not_called()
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

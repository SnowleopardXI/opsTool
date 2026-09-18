import base64
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch, AsyncMock

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ed25519

from server import config_store, main
from server.api.routers import keys
from server.models import VMConfig
from tests.factories import make_user, make_site


class GlobalKeysTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        patcher = patch.object(config_store, "CONFIG_DIR", Path(self.directory.name))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.user = make_user()
        app = FastAPI()

        @app.middleware("http")
        async def authenticate(request, call_next):
            request.state.audit_user = self.user
            return await call_next(request)

        app.include_router(keys.router)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.private = ed25519.Ed25519PrivateKey.generate()

    def encoded(self, encrypted=False):
        return self.private.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
            serialization.BestAvailableEncryption(b"phrase") if encrypted else serialization.NoEncryption(),
        ).decode()

    def test_upload_convert_alias_and_reference_without_exposing_content(self):
        result = self.client.post("/api/keys", json={"alias": "  运维密钥  ", "content": self.encoded()})
        self.assertEqual(result.status_code, 201)
        self.assertEqual(result.json(), {"alias": "运维密钥", "format": "openssh"})
        self.assertNotIn("PRIVATE KEY", self.client.get("/api/keys").text)
        stored = config_store._load_keys()["运维密钥"]
        self.assertNotIn("PRIVATE KEY", stored)
        decoded = base64.b64decode(stored, validate=True)
        self.assertIn(b"BEGIN OPENSSH PRIVATE KEY", decoded)
        converted = serialization.load_ssh_private_key(decoded, password=None)
        self.assertEqual(converted.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw),
                         self.private.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw))
        vm = VMConfig(ip="host", user="ops", key_ref="运维密钥")
        main._validate_vm_backend_auth("vm", vm)
        self.assertEqual(vm.key, stored)
        self.assertNotIn("key", vm.model_dump())
        duplicate = self.client.post("/api/keys", json={"alias": "运维密钥", "content": self.encoded()})
        self.assertEqual(duplicate.status_code, 409)

    def test_full_app_upload_select_save_and_reload(self):
        config_store.save_config(make_site("lab"))
        with patch.object(main.audit, "get_session_user", new=AsyncMock(return_value=make_user())), patch.object(
            main.audit, "record_operation", new=AsyncMock()
        ):
            client = TestClient(main.app)
            self.addCleanup(client.close)
            result = client.post("/api/keys", json={"alias": "shared", "content": self.encoded()})
            self.assertEqual(result.status_code, 201)
            result = client.put("/api/configs/lab/vms/vm1", json={"ip": "host", "user": "ops", "key_ref": "shared"})
            self.assertEqual(result.status_code, 200, result.text)
            self.assertEqual(result.json()["vms"]["vm1"]["key_ref"], "shared")
            self.assertNotIn("key", result.json()["vms"]["vm1"])
            raw_site = json.loads((config_store.CONFIG_DIR / "sites/lab.json").read_text())
            self.assertEqual(raw_site["vms"]["vm1"]["key_ref"], "shared")
            self.assertNotIn("key", raw_site["vms"]["vm1"])
            stored = config_store._load_keys()["shared"]
            self.assertIn(b"PRIVATE KEY", base64.b64decode(stored, validate=True))
            from server.ssh_client import _load_key_from_json
            self.assertIsNotNone(_load_key_from_json(config_store.load_config("lab").vms["vm1"].key, None))
            result = client.put("/api/configs/lab/vms/vm1", json={"ip": "host", "user": "ops", "key": self.encoded()})
            self.assertEqual(result.status_code, 400)

    def test_permissions_match_json_tab_for_admin_and_dev(self):
        for admin, dev, expected in [(True, False, 200), (False, True, 200), (False, False, 403)]:
            self.user = make_user(is_local_admin=admin, is_dev=dev)
            self.assertEqual(self.client.get("/api/keys").status_code, expected)
            response = self.client.post("/api/keys", json={"alias": f"key-{admin}-{dev}", "content": self.encoded()})
            self.assertEqual(response.status_code, 201 if expected == 200 else 403)

    def test_encrypted_base64_key_keeps_passphrase(self):
        response = self.client.post("/api/keys", json={"alias": "encrypted", "content": base64.b64encode(self.encoded(True).encode()).decode(), "passphrase": "phrase"})
        self.assertEqual(response.status_code, 201)
        raw = base64.b64decode(config_store._load_keys()["encrypted"], validate=True)
        serialization.load_ssh_private_key(raw, password=b"phrase")
        from server.ssh_client import _load_key_from_json
        self.assertIsNotNone(_load_key_from_json(config_store._load_keys()["encrypted"], "phrase"))
        with self.assertRaises((ValueError, TypeError)):
            serialization.load_ssh_private_key(raw, password=None)

    def test_bad_uploads_and_inline_or_missing_vm_keys_are_rejected(self):
        for content in ["/etc/secret", "ssh-ed25519 public", self.encoded(True)]:
            response = self.client.post("/api/keys", json={"alias": "invalid", "content": content})
            self.assertEqual(response.status_code, 422)
        self.assertEqual(self.client.post("/api/keys", json={"alias": " ", "content": self.encoded()}).status_code, 422)
        from fastapi import HTTPException
        for kwargs in [{"key": self.encoded()}, {"key_ref": "missing"}]:
            with self.assertRaises(HTTPException) as caught:
                main._validate_vm_backend_auth("vm", VMConfig(ip="host", user="ops", **kwargs))
            self.assertEqual(caught.exception.status_code, 400)

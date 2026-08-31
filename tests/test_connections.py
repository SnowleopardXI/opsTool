from __future__ import annotations

import base64
import unittest
from unittest.mock import Mock, patch

from server import connection_debug, connection_exports, sftp_pool
from server.models import VMConfig
from tests.factories import make_vm


class ConnectionExportTests(unittest.TestCase):
    def test_export_stem_removes_unsafe_filename_characters(self) -> None:
        self.assertEqual(connection_exports.safe_export_stem("Lab / East", "vm #1"), "Lab-East-vm-1")
        self.assertEqual(connection_exports.safe_export_stem("///", "###"), "vm")

    def test_connection_info_reports_methods_without_secret_values(self) -> None:
        vm = make_vm(ip="2001:db8::1", key="-----BEGIN PRIVATE KEY-----\nkey", putty_key=None)
        info = connection_exports.connection_info("Lab East", "vm 1", vm)
        self.assertEqual(info.uri, "ssh://ops@[2001:db8::1]:22")
        self.assertEqual(info.authentication_methods, ["private_key", "password"])
        self.assertEqual(info.key_formats, ["openssh"])
        self.assertNotIn("secret", info.model_dump_json())

    def test_connection_scripts_quote_target_and_forward_arguments(self) -> None:
        vm = make_vm(user="ops user", ip="host name")
        openssh = connection_exports.connection_script("lab", "vm", vm, "openssh")
        putty = connection_exports.connection_script("lab", "vm", vm, "putty")
        self.assertIn("exec ssh", openssh)
        self.assertIn('"$@"', openssh)
        self.assertIn("putty.exe -ssh", putty)
        with self.assertRaises(connection_exports.ConnectionExportError):
            connection_exports.connection_script("lab", "vm", vm, "unknown")

    def test_private_key_export_accepts_inline_and_base64_content(self) -> None:
        key = "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n"
        self.assertEqual(connection_exports.private_key_export(make_vm(key=key), "openssh"), key)
        encoded = base64.b64encode(key.encode()).decode()
        self.assertEqual(connection_exports.private_key_export(make_vm(key=encoded), "openssh"), key)
        with self.assertRaises(connection_exports.ConnectionExportError):
            connection_exports.private_key_export(make_vm(key=None), "openssh")


class ConnectionDebugTests(unittest.TestCase):
    def tearDown(self) -> None:
        with connection_debug._lock:
            connection_debug._connections.clear()

    def test_register_update_list_close_and_unregister(self) -> None:
        close_callback = Mock()
        connection_id = connection_debug.register_connection(
            kind="action",
            site="lab",
            vm_name="vm1",
            user="ops",
            host="10.0.0.1",
            port=22,
            state="connecting",
            close_callback=close_callback,
        )
        connection_debug.update_connection(connection_id, state="running", message="ready")
        item = connection_debug.list_connections()[0]
        self.assertEqual((item["state"], item["message"]), ("running", "ready"))
        self.assertTrue(connection_debug.close_connection(connection_id))
        close_callback.assert_called_once_with()
        connection_debug.unregister_connection(connection_id)
        self.assertEqual(connection_debug.list_connections(), [])

    def test_close_all_counts_connections_even_without_callbacks(self) -> None:
        for vm_name in ("vm1", "vm2"):
            connection_debug.register_connection(
                kind="shell", site="lab", vm_name=vm_name, user="ops", host="host", port=22, state="running"
            )
        self.assertEqual(connection_debug.close_all_connections(), 2)


class SftpPoolTests(unittest.TestCase):
    def tearDown(self) -> None:
        sftp_pool.close_sftp_pool()

    def test_pool_ids_round_trip_and_invalid_close_is_safe(self) -> None:
        key = "lab\0vm1"
        self.assertEqual(sftp_pool._key_from_pool_id(sftp_pool._pool_id(key)), key)
        self.assertFalse(sftp_pool.close_sftp_pool_connection("%%%"))

    def test_pooled_connection_reuses_active_client(self) -> None:
        transport = Mock()
        transport.is_active.return_value = True
        client = Mock()
        client.get_transport.return_value = transport
        pooled = sftp_pool.PooledSftpConnection(signature=sftp_pool._vm_signature(make_vm()), client=client)
        with patch("server.sftp_pool.open_ssh_client") as opener:
            self.assertIs(pooled.ensure_open(make_vm()), client)
        opener.assert_not_called()

    def test_pooled_connection_reopens_inactive_client(self) -> None:
        old_transport = Mock()
        old_transport.is_active.return_value = False
        old_client = Mock()
        old_client.get_transport.return_value = old_transport
        new_client = Mock()
        pooled = sftp_pool.PooledSftpConnection(signature=sftp_pool._vm_signature(make_vm()), client=old_client)
        with patch("server.sftp_pool.open_ssh_client", return_value=new_client):
            self.assertIs(pooled.ensure_open(make_vm()), new_client)
        old_client.close.assert_called_once_with()


if __name__ == "__main__":
    unittest.main()

from __future__ import annotations

import base64
import unittest
from unittest.mock import Mock, patch

from server import ssh_client
from tests.factories import make_vm


class SshClientTests(unittest.TestCase):
    def test_secret_and_data_url_normalization(self) -> None:
        self.assertIsNone(ssh_client._normalize_secret("   "))
        self.assertEqual(ssh_client._normalize_secret(" secret "), "secret")
        self.assertEqual(ssh_client._normalize_key_text("data:text/plain;base64,abc"), "abc")

    def test_path_detection_does_not_confuse_inline_keys(self) -> None:
        self.assertTrue(ssh_client._looks_like_path("./keys/id_rsa"))
        self.assertFalse(ssh_client._looks_like_path("-----BEGIN PRIVATE KEY-----\nabc"))
        self.assertFalse(ssh_client._looks_like_path("x" * 261))

    def test_embedded_private_key_decodes_plain_and_base64_values(self) -> None:
        key = "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----"
        self.assertEqual(ssh_client._decode_embedded_key(key), key)
        self.assertEqual(ssh_client._decode_embedded_key(base64.b64encode(key.encode()).decode()), key)
        self.assertIsNone(ssh_client._decode_embedded_key("not a key"))

    def test_configure_client_applies_keepalive_to_active_transport(self) -> None:
        transport = Mock()
        client = Mock()
        client.get_transport.return_value = transport
        settings = Mock(keepalive_seconds=30)
        self.assertIs(ssh_client._configure_client(client, settings), client)
        transport.set_keepalive.assert_called_once_with(30)

    def test_open_client_prefers_key_authentication(self) -> None:
        key_client = Mock()
        with patch("server.ssh_client.load_ssh_config", return_value=Mock()), patch(
            "server.ssh_client._connect_with_key", return_value=key_client
        ) as key_connect, patch("server.ssh_client._connect_with_password") as password_connect:
            self.assertIs(ssh_client.open_ssh_client(make_vm()), key_client)
        key_connect.assert_called_once()
        password_connect.assert_not_called()

    def test_open_client_falls_back_to_password(self) -> None:
        password_client = Mock()
        progress = Mock()
        with patch("server.ssh_client.load_ssh_config", return_value=Mock()), patch(
            "server.ssh_client._connect_with_key", side_effect=ValueError("bad key")
        ), patch("server.ssh_client._connect_with_password", return_value=password_client):
            self.assertIs(ssh_client.open_ssh_client(make_vm(), progress), password_client)
        self.assertIn("bad key", progress.call_args_list[0].args[0])

    def test_original_key_error_wins_when_both_authentication_methods_fail(self) -> None:
        with patch("server.ssh_client.load_ssh_config", return_value=Mock()), patch(
            "server.ssh_client._connect_with_key", side_effect=ValueError("key failed")
        ), patch("server.ssh_client._connect_with_password", side_effect=RuntimeError("password failed")):
            with self.assertRaisesRegex(ValueError, "key failed"):
                ssh_client.open_ssh_client(make_vm())


if __name__ == "__main__":
    unittest.main()

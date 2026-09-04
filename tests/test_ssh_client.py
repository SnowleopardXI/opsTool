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

    def test_open_client_uses_jump_vm_and_closes_both_clients(self) -> None:
        jump_vm = make_vm(ip="10.0.0.1")
        target_vm = make_vm(ip="10.0.1.1", jump_vm="jump")
        jump_client = Mock()
        jump_transport = Mock()
        jump_transport.is_active.return_value = True
        jump_client.get_transport.return_value = jump_transport
        target_client = Mock()
        relay_channel = Mock()
        jump_transport.open_channel.return_value = relay_channel

        with patch("server.ssh_client.load_ssh_config", return_value=Mock(channel_open_timeout_seconds=30)), patch(
            "server.ssh_client._open_direct_ssh_client",
            side_effect=[jump_client, target_client],
        ) as open_direct:
            client = ssh_client.open_ssh_client(target_vm, jump_vm=jump_vm)

        relay_factory = open_direct.call_args_list[1].args[3]
        self.assertIs(relay_factory(), relay_channel)
        jump_transport.open_channel.assert_called_once_with(
            "direct-tcpip",
            ("10.0.1.1", 22),
            ("127.0.0.1", 0),
            timeout=30,
        )
        self.assertIs(client.get_transport(), target_client.get_transport())
        client.close()
        target_client.close.assert_called_once_with()
        jump_client.close.assert_called_once_with()

    def test_direct_client_reopens_relay_channel_for_password_fallback(self) -> None:
        key_channel = Mock()
        password_channel = Mock()
        target_client = Mock()
        sock_factory = Mock(side_effect=[key_channel, password_channel])
        settings = Mock()

        with patch("server.ssh_client._connect_with_key", side_effect=ValueError("key failed")), patch(
            "server.ssh_client._connect_with_password",
            return_value=target_client,
        ) as password_connect:
            self.assertIs(
                ssh_client._open_direct_ssh_client(make_vm(key="configured-key"), settings, Mock(), sock_factory),
                target_client,
            )

        key_channel.close.assert_called_once_with()
        password_connect.assert_called_once_with(
            unittest.mock.ANY,
            settings,
            unittest.mock.ANY,
            password_channel,
        )


if __name__ == "__main__":
    unittest.main()

from __future__ import annotations

import unittest
from unittest.mock import Mock, patch

from server import executor
from server.models import ActionConfig, ScriptsConfig, SharedScript


class ExecutorTests(unittest.TestCase):
    def test_render_script_shell_quotes_values_and_applies_overrides(self) -> None:
        rendered = executor._render_script(
            "deploy {{ env }} {{message}} {{missing}}",
            {"env": "prod", "message": "hello"},
            {"message": "hello world"},
        )
        self.assertEqual(rendered, "deploy prod 'hello world' ''")

    def test_build_command_quotes_location_and_script(self) -> None:
        command = executor._build_command("/srv/my app", "echo 'ok'")
        self.assertIn("cd '/srv/my app'", command)
        self.assertIn("bash -lc", command)

    def test_build_command_wraps_location_and_action_in_sudo(self) -> None:
        command = executor._build_command("/srv/my app", "systemctl restart api", use_sudo=True)
        self.assertTrue(command.startswith("sudo -S -- sh -c "))
        self.assertIn("cd", command)
        self.assertIn("/srv/my app", command)
        self.assertIn("systemctl restart api", command)

    def test_shared_action_uses_saved_script_body(self) -> None:
        scripts = ScriptsConfig(scripts=[SharedScript(id="restart", name="Restart", body="systemctl restart api")])
        with patch("server.executor.load_scripts", return_value=scripts):
            self.assertEqual(
                executor._action_script(ActionConfig(script="ignored", script_id="restart")),
                "systemctl restart api",
            )
            with self.assertRaises(KeyError):
                executor._shared_script_body("missing")

    def test_remote_exit_error_extracts_last_error_info_and_strips_ansi(self) -> None:
        output = "\x1b[31mnoise\x1b[0m\n[ Error info ]\n  first\n[ Solution ]\nfix\n[ Error info ]\n  final\n"
        self.assertEqual(executor._remote_exit_error(2, output), "[ Error info ]\nfinal")
        self.assertEqual(executor._remote_exit_error(3, "plain failure"), "Remote command exited with code 3.")

    def test_sudo_prompt_sends_password_once_per_new_prompt(self) -> None:
        channel = Mock()
        publish = Mock()
        vm = Mock(password="secret")
        count = executor._maybe_send_sudo_password(channel, vm, "[sudo] password for ops:", 0, publish)
        self.assertEqual(count, 1)
        channel.send.assert_called_once_with("secret\n")
        self.assertEqual(executor._maybe_send_sudo_password(channel, vm, "[sudo] password for ops:", count, publish), 1)

    def test_missing_sudo_password_is_reported_without_sending(self) -> None:
        channel = Mock()
        publish = Mock()
        executor._maybe_send_sudo_password(channel, Mock(password=None), "password:", 0, publish)
        channel.send.assert_not_called()
        self.assertIn("not configured", publish.call_args.args[0]["message"])


    def test_interactive_poll_delay_uses_short_window_after_input(self) -> None:
        self.assertEqual(executor._interactive_poll_delay(0.2, responsive_until=10.0, now=9.9), 0.01)
        self.assertEqual(executor._interactive_poll_delay(0.005, responsive_until=10.0, now=9.9), 0.005)
        self.assertEqual(executor._interactive_poll_delay(0.2, responsive_until=10.0, now=10.0), 0.2)

    def test_only_abnormal_websocket_closes_are_disconnects(self) -> None:
        self.assertFalse(executor._is_abnormal_websocket_disconnect(executor.WebSocketDisconnect(code=1000)))
        self.assertFalse(executor._is_abnormal_websocket_disconnect(executor.WebSocketDisconnect(code=1001)))
        self.assertTrue(executor._is_abnormal_websocket_disconnect(executor.WebSocketDisconnect(code=1006)))


if __name__ == "__main__":
    unittest.main()

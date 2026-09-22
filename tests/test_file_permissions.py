from __future__ import annotations

import io
import unittest
from contextlib import contextmanager
from unittest.mock import Mock, patch

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from server import sftp, sftp_pool
from server.api.routers import files
from server.models import ServiceConfig, SshRuntimeConfig
from tests.factories import make_site, make_user
from tests.test_remote_files import MemorySftp


class FilePermissionApiTests(unittest.TestCase):
    def setUp(self):
        app = FastAPI()

        @app.middleware("http")
        async def authenticate(request: Request, call_next):
            request.state.audit_user = make_user()
            return await call_next(request)

        app.include_router(files.router)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        config = make_site()
        config.vms["vm1"].services = {
            "root-files": ServiceConfig(use_sudo=True),
            "user-files": ServiceConfig(use_sudo=False),
        }
        self.config_patch = patch.object(files, "load_config", return_value=config)
        self.config_patch.start()
        self.addCleanup(self.config_patch.stop)

    def test_all_json_file_routes_use_server_service_policy(self):
        cases = [
            ("/api/sftp/list", "list_remote_path", {"path": "/root"}, []),
            ("/api/sftp/create", "create_remote_entry", {"name": "a"}, ("/a", False)),
            ("/api/sftp/rename", "rename_remote_path", {"remote_path": "/a", "new_name": "b"}, "/b"),
            ("/api/sftp/delete", "delete_remote_path", {"remote_path": "/a"}, "/a"),
            ("/api/remote-file/read", "read_remote_text_file", {"remote_path": "/a"}, ("/a", "x", 1, 1, True, False, None, None)),
            ("/api/remote-file/diff", "diff_remote_text_files", {"left_path": "/a", "right_path": "/b"}, ("/a", "/b", "")),
            ("/api/remote-file/diff-content", "diff_remote_text_with_content", {"left_path": "/a", "right_label": "draft", "content": "x"}, ("/a", "draft", "")),
        ]
        for service, expected in [("root-files", True), ("user-files", False), (None, False)]:
            for route, function, payload, result in cases:
                with self.subTest(route=route, service=service), patch.object(files, function, return_value=result) as operation:
                    response = self.client.post(route, json={"site": "lab", "vm": "vm1", "service": service, "use_sudo": not expected, **payload})
                    self.assertEqual(response.status_code, 200, response.text)
                    self.assertEqual(operation.call_args.kwargs["use_sudo"], expected)

    def test_save_service_overrides_legacy_boolean(self):
        for service, expected in [("root-files", True), ("user-files", False)]:
            with patch.object(files, "save_remote_text_file", return_value=("/a", None, 1)) as operation:
                response = self.client.post("/api/remote-file/save", json={
                    "site": "lab", "vm": "vm1", "service": service,
                    "remote_path": "/a", "content": "x", "use_sudo": not expected,
                })
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(operation.call_args.args[4], expected)

    def test_transfer_routes_forward_service_policy(self):
        for service, expected in [("root-files", True), ("user-files", False)]:
            with patch.object(files, "upload_remote_file", return_value=("/a", 1)) as upload:
                response = self.client.post("/api/sftp/upload", params={
                    "site": "lab", "vm": "vm1", "service": service, "remote_dir": "/", "filename": "a",
                }, content=b"x")
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(upload.call_args.kwargs["use_sudo"], expected)
            with patch.object(files, "open_remote_file_download", return_value=("/a", "a", 1, iter([b"x"]))) as download:
                response = self.client.post("/api/sftp/download", json={
                    "site": "lab", "vm": "vm1", "service": service, "remote_path": "/a",
                })
                self.assertEqual(response.content, b"x")
                self.assertEqual(download.call_args.kwargs["use_sudo"], expected)

    def test_missing_service_never_executes_delete(self):
        with patch.object(files, "delete_remote_path") as operation:
            response = self.client.post("/api/sftp/delete", json={
                "site": "lab", "vm": "vm1", "service": "missing", "remote_path": "/a",
            })
            self.assertEqual(response.status_code, 404)
            operation.assert_not_called()

    def test_600kb_download_reads_local_copy_and_reports_exact_http_length(self):
        payload = bytes(range(256)) * 2400
        remote = MemorySftp({"/etc/中文 report.bin": payload})

        @contextmanager
        def lease(*args):
            yield Mock(), remote

        with patch.object(sftp, "lease_sftp_connection", lease), self.assertLogs(files.logger, level="INFO") as captured:
            response = self.client.post("/api/sftp/download", json={
                "site": "lab", "vm": "vm1", "remote_path": "/etc/中文 report.bin",
            })
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, payload)
        self.assertEqual(response.headers["content-length"], str(len(payload)))
        self.assertIn("%E4%B8%AD%E6%96%87%20report.bin", response.headers["content-disposition"])
        self.assertTrue(any("prepared:" in line for line in captured.output))
        self.assertTrue(any("ASGI complete: handed_bytes=614400" in line for line in captured.output))

    def test_download_preparation_failure_records_traceback_and_returns_502(self):
        with patch.object(files, "open_remote_file_download", side_effect=OSError("read failed")), self.assertLogs(files.logger, level="ERROR") as captured:
            response = self.client.post("/api/sftp/download", json={
                "site": "lab", "vm": "vm1", "remote_path": "/a",
            })
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json()["detail"], "read failed")
        self.assertIn("OSError: read failed", captured.output[0])


class SudoCommandTests(unittest.TestCase):
    def channel(self, prompt, password=None):
        channel = Mock()
        channel.recv_ready.return_value = False
        channel.recv_stderr_ready.side_effect = [True, False, False, False]
        channel.recv_stderr.return_value = prompt
        channel.exit_status_ready.side_effect = [False, True]
        channel.recv_exit_status.return_value = 0
        client = Mock()
        client.get_transport.return_value.open_session.return_value = channel
        commands = sftp_pool.SftpCommandSession(client)
        commands.use_sudo = True
        commands.sudo_password = password
        return commands, channel

    def test_sudo_password_is_sent_only_on_stderr_prompt_not_in_command(self):
        commands, channel = self.channel(b"maintain-sudo-test:", "private-password")
        with patch.object(sftp_pool, "uuid4", return_value=Mock(hex="test")), patch.object(sftp_pool, "load_ssh_config", return_value=SshRuntimeConfig()):
            result = commands.run("rm -- '/root/a b'")
        channel.sendall.assert_called_once_with(b"private-password\n")
        self.assertNotIn("private-password", channel.exec_command.call_args.args[0])
        self.assertEqual(result.stderr, b"")
        channel.close.assert_called_once()

    def test_missing_sudo_password_fails_promptly_and_closes_channel(self):
        commands, channel = self.channel(b"maintain-sudo-test:")
        with patch.object(sftp_pool, "uuid4", return_value=Mock(hex="test")), patch.object(sftp_pool, "load_ssh_config", return_value=SshRuntimeConfig()):
            with self.assertRaisesRegex(PermissionError, "NOPASSWD"):
                commands.run("rm -- /root/a")
        channel.close.assert_called_once()

    def test_nopasswd_does_not_send_password(self):
        commands, channel = self.channel(b"", "private-password")
        with patch.object(sftp_pool, "load_ssh_config", return_value=SshRuntimeConfig()):
            commands.run("true")
        channel.sendall.assert_not_called()

    def test_split_sudo_prompt_and_rejected_password_do_not_retry(self):
        commands, channel = self.channel(b"", "incorrect")
        channel.recv_stderr_ready.side_effect = [True, False, True, False, True, False]
        channel.recv_stderr.side_effect = [b"maintain-sudo-", b"test:", b"maintain-sudo-test:"]
        channel.exit_status_ready.side_effect = [False, False]
        with patch.object(sftp_pool, "uuid4", return_value=Mock(hex="test")), patch.object(sftp_pool, "load_ssh_config", return_value=SshRuntimeConfig()):
            with self.assertRaises(PermissionError):
                commands.run("true")
        channel.sendall.assert_called_once_with(b"incorrect\n")
        channel.close.assert_called_once()


class PrivilegedTransferTests(unittest.TestCase):
    def pair(self, remote, commands):
        @contextmanager
        def lease(*args, **kwargs):
            self.assertTrue(kwargs["use_sudo"])
            yield remote, commands
        return lease

    def test_sudo_upload_stages_privately_and_cleans_up_after_copy_failure(self):
        remote = Mock()
        remote.open.return_value.__enter__ = Mock(return_value=Mock())
        remote.open.return_value.__exit__ = Mock(return_value=False)
        commands = Mock()
        commands.run.return_value = sftp_pool.SftpCommandResult(1, b"", b"sudo denied")
        with patch.object(sftp, "lease_sftp_command_connection", self.pair(remote, commands)):
            with self.assertRaisesRegex(OSError, "sudo denied"):
                sftp.upload_remote_file("lab", "vm1", "/root", "a", io.BytesIO(b"data"), use_sudo=True)
        self.assertEqual(remote.mkdir.call_args.kwargs["mode"], 0o700)
        self.assertEqual(remote.chmod.call_args.args[1], 0o600)
        remote.remove.assert_called_once()
        remote.rmdir.assert_called_once()
        self.assertIn("cp --", commands.run.call_args.args[0])

    def test_privileged_reader_cleans_up_and_rejects_oversized_file(self):
        remote = Mock()
        remote.open.return_value.__enter__ = Mock(return_value=Mock())
        remote.open.return_value.__exit__ = Mock(return_value=False)
        commands = Mock()
        commands.run.return_value = sftp_pool.SftpCommandResult(27, b"", b"")
        with self.assertRaisesRegex(ValueError, "larger than 1024"):
            with sftp.readable_remote_path(remote, commands, "/root/a", 1024):
                self.fail("oversized files must not be opened")
        remote.remove.assert_called_once()
        remote.rmdir.assert_called_once()

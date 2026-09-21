from __future__ import annotations

import io
import stat
import unittest
from contextlib import contextmanager
from types import SimpleNamespace
from unittest.mock import Mock, patch

from server import sftp
from server.sftp_pool import SftpCommandResult


def leased(fake_sftp):
    @contextmanager
    def context(*_args):
        yield Mock(), fake_sftp

    return context


def paired(fake_sftp, commands):
    @contextmanager
    def context(*_args, **_kwargs):
        yield fake_sftp, commands

    return context


class SftpTests(unittest.TestCase):
    def test_safe_local_name_blocks_directory_escape(self) -> None:
        self.assertEqual(sftp._safe_local_name("/var/log/app.log", None), "app.log")
        for value in ("../secret", "folder/file", "folder\\file", ".."):
            with self.subTest(value=value), self.assertRaises(ValueError):
                sftp._safe_local_name("/remote/file", value)

    def test_remote_join_handles_current_directory(self) -> None:
        self.assertEqual(sftp._remote_join(".", "file"), "file")
        self.assertEqual(sftp._remote_join("/srv", "file"), "/srv/file")

    def test_list_uses_one_remote_command_and_preserves_metadata(self) -> None:
        commands = Mock()
        commands.run.return_value = SftpCommandResult(
            0,
            b"\0".join([
                b"z.txt", b"f", b"f", b"4", b"1717996800.1", b"",
                b"link", b"l", b"d", b"6", b"1717996700.2", b"/target",
                b"Dir", b"d", b"d", b"4096", b"1717996600.3", b"",
            ]) + b"\0",
            b"",
        )
        with patch("server.sftp.lease_sftp_command_connection", paired(Mock(), commands)):
            entries = sftp.list_remote_path("lab", "vm1", "/srv")
        self.assertEqual([entry.name for entry in entries], ["Dir", "link", "z.txt"])
        self.assertTrue(entries[1].is_symlink)
        self.assertTrue(entries[1].is_dir)
        self.assertEqual(entries[1].symlink_target, "/target")
        self.assertIn("LC_ALL=C find -H /srv", commands.run.call_args.args[0])

    def test_list_falls_back_to_pipelined_sftp_when_gnu_find_is_unavailable(self) -> None:
        fake = Mock()
        fake.listdir_iter.return_value = iter([
            SimpleNamespace(filename="z.txt", st_mode=stat.S_IFREG, st_size=4, st_mtime=1),
            SimpleNamespace(filename="link", st_mode=stat.S_IFLNK, st_size=0, st_mtime=2),
            SimpleNamespace(filename="Dir", st_mode=stat.S_IFDIR, st_size=0, st_mtime=3),
        ])
        fake.readlink.return_value = "/target"
        fake.stat.return_value = SimpleNamespace(st_mode=stat.S_IFDIR)
        commands = Mock()
        commands.run.return_value = SftpCommandResult(sftp.GNU_FIND_UNAVAILABLE, b"", b"")
        with patch("server.sftp.lease_sftp_command_connection", paired(fake, commands)):
            entries = sftp.list_remote_path("lab", "vm1", "/srv")
        self.assertEqual([entry.name for entry in entries], ["Dir", "link", "z.txt"])
        self.assertTrue(entries[1].is_symlink)
        self.assertEqual(entries[1].symlink_target, "/target")
        fake.listdir_iter.assert_called_once_with("/srv", read_aheads=sftp.DIRECTORY_READ_AHEADS)

    def test_upload_streams_content_and_reports_size(self) -> None:
        destination = io.BytesIO()
        destination.close = Mock()  # type: ignore[method-assign]
        fake = Mock()
        fake.open.return_value = destination
        with patch("server.sftp.lease_sftp_connection", leased(fake)):
            path, size = sftp.upload_remote_file("lab", "vm1", "/tmp", "data.bin", io.BytesIO(b"payload"))
        self.assertEqual((path, size), ("/tmp/data.bin", 7))
        self.assertEqual(destination.getvalue(), b"payload")

    def test_download_releases_remote_lease_before_streaming_local_copy(self) -> None:
        payload = b"download payload"
        remote_file = io.BytesIO(payload)
        remote_file.close = Mock()  # type: ignore[method-assign]
        fake = Mock()
        fake.stat.return_value = SimpleNamespace(st_mode=stat.S_IFREG, st_size=len(payload) + 10)
        fake.open.return_value.__enter__ = Mock(return_value=remote_file)
        fake.open.return_value.__exit__ = Mock(return_value=False)
        lease_active = False

        @contextmanager
        def tracked_lease(*_args):
            nonlocal lease_active
            lease_active = True
            try:
                yield Mock(), fake
            finally:
                lease_active = False

        with patch("server.sftp.lease_sftp_connection", tracked_lease):
            path, filename, size, chunks = sftp.open_remote_file_download(
                "lab",
                "vm1",
                "/tmp/data.bin",
                None,
            )

        self.assertFalse(lease_active)
        self.assertEqual((path, filename, size), ("/tmp/data.bin", "data.bin", len(payload)))
        self.assertEqual(b"".join(chunks), payload)

    def test_create_file_and_directory_use_remote_commands(self) -> None:
        commands = Mock()
        commands.run.return_value = SftpCommandResult(0, b"", b"")
        with patch("server.sftp.lease_sftp_command_connection", paired(Mock(), commands)):
            self.assertEqual(sftp.create_remote_entry("lab", "vm1", "/tmp", "new", "file"), ("/tmp/new", False))
            self.assertEqual(sftp.create_remote_entry("lab", "vm1", "/tmp", "dir", "directory"), ("/tmp/dir", True))
        self.assertIn("set -C", commands.run.call_args_list[0].args[0])
        self.assertIn("mkdir -- /tmp/dir", commands.run.call_args_list[1].args[0])

    def test_create_reports_existing_path(self) -> None:
        commands = Mock()
        commands.run.return_value = SftpCommandResult(17, b"", b"")
        with patch("server.sftp.lease_sftp_command_connection", paired(Mock(), commands)):
            with self.assertRaisesRegex(ValueError, "already exists"):
                sftp.create_remote_entry("lab", "vm1", "/tmp", "new", "file")

    def test_rename_keeps_the_original_parent_directory(self) -> None:
        commands = Mock()
        commands.run.return_value = SftpCommandResult(0, b"", b"")
        with patch("server.sftp.lease_sftp_command_connection", paired(Mock(), commands)):
            self.assertEqual(
                sftp.rename_remote_path("lab", "vm1", "/srv/old.txt", "new.txt"),
                "/srv/new.txt",
            )
        self.assertIn("mv -- /srv/old.txt /srv/new.txt", commands.run.call_args.args[0])

    def test_delete_symlink_uses_remove_while_directory_uses_rmdir(self) -> None:
        commands = Mock()
        commands.run.return_value = SftpCommandResult(0, b"", b"")
        with patch("server.sftp.lease_sftp_command_connection", paired(Mock(), commands)):
            sftp.delete_remote_path("lab", "vm1", "/link")
            sftp.delete_remote_path("lab", "vm1", "/dir")
        for call in commands.run.call_args_list:
            self.assertIn("rmdir --", call.args[0])
            self.assertIn("rm --", call.args[0])


if __name__ == "__main__":
    unittest.main()

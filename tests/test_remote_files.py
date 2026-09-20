from __future__ import annotations

import io
import stat
import unittest
from contextlib import contextmanager
from types import SimpleNamespace
from unittest.mock import Mock, patch

from server import remote_files
from server.sftp_pool import SftpCommandResult


class MemoryWriter(io.BytesIO):
    def __init__(self, files: dict[str, bytes], path: str) -> None:
        super().__init__()
        self.files = files
        self.path = path

    def close(self) -> None:
        if not self.closed:
            self.files[self.path] = self.getvalue()
        super().close()


class MemorySftp:
    def __init__(self, files: dict[str, bytes] | None = None, directories: set[str] | None = None) -> None:
        self.files = dict(files or {})
        self.directories = set(directories or {"/", "/etc"})

    def stat(self, path: str):
        if path in self.directories:
            return SimpleNamespace(st_mode=stat.S_IFDIR, st_size=0, st_mtime=1)
        if path not in self.files:
            raise FileNotFoundError(path)
        return SimpleNamespace(st_mode=stat.S_IFREG, st_size=len(self.files[path]), st_mtime=2)

    def open(self, path: str, mode: str):
        if mode == "rb":
            if path not in self.files:
                raise FileNotFoundError(path)
            return io.BytesIO(self.files[path])
        if mode == "wb":
            return MemoryWriter(self.files, path)
        raise AssertionError(mode)


def lease(sftp: MemorySftp):
    @contextmanager
    def context(*_args):
        yield Mock(), sftp

    return context


class RemoteFileTests(unittest.TestCase):
    def test_remote_path_and_utf8_validation(self) -> None:
        self.assertEqual(remote_files._ensure_plain_remote_path(" /etc/app.conf "), "/etc/app.conf")
        with self.assertRaises(ValueError):
            remote_files._ensure_plain_remote_path(" ")
        with self.assertRaisesRegex(ValueError, "UTF-8"):
            remote_files._decode_text(b"\xff", "/binary")

    def test_binary_read_requires_confirmation_then_supports_forced_text(self) -> None:
        sftp = MemorySftp({"/etc/data": b"a\xffb"})
        with patch("server.remote_files.lease_sftp_connection", lease(sftp)):
            normal = remote_files.read_remote_text_file("lab", "vm1", "/etc/data")
            forced = remote_files.read_remote_text_file("lab", "vm1", "/etc/data", force_text=True)
        self.assertTrue(normal[5])
        self.assertEqual(normal[6], "61 ff 62")
        self.assertFalse(forced[5])
        self.assertIn("�", forced[1])

    def test_large_or_directory_reads_are_rejected_before_open(self) -> None:
        directory = Mock()
        directory.stat.return_value = SimpleNamespace(st_mode=stat.S_IFDIR, st_size=0, st_mtime=0)
        with self.assertRaisesRegex(ValueError, "must be a file"):
            remote_files._read_file_bytes(directory, "/dir")
        large = Mock()
        large.stat.return_value = SimpleNamespace(st_mode=stat.S_IFREG, st_size=remote_files.MAX_TEXT_FILE_BYTES + 1, st_mtime=0)
        with self.assertRaisesRegex(ValueError, "larger"):
            remote_files._read_file_bytes(large, "/large")

    def test_sftp_save_creates_versioned_backup_before_overwriting(self) -> None:
        sftp = MemorySftp({"/etc/app.conf": b"old"})
        with patch("server.remote_files.datetime") as now:
            now.now.return_value.strftime.return_value = "20260831_120000"
            path, backup, size = remote_files._save_remote_text_file_sftp(sftp, "/etc/app.conf", b"new")
        self.assertEqual((path, backup, size), ("/etc/app.conf", "/etc/app.conf.20260831_120000.bak", 3))
        self.assertEqual(sftp.files[backup], b"old")
        self.assertEqual(sftp.files[path], b"new")

    def test_sftp_save_uses_paired_ssh_copy_for_remote_backup(self) -> None:
        sftp = MemorySftp({"/etc/app config": b"old"})
        commands = Mock()
        commands.run.return_value = SftpCommandResult(0, b"", b"")
        with patch("server.remote_files.datetime") as now:
            now.now.return_value.strftime.return_value = "20260831_120000"
            path, backup, size = remote_files._save_remote_text_file_sftp(
                sftp,
                "/etc/app config",
                b"new",
                commands,
            )
        self.assertEqual((path, backup, size), ("/etc/app config", "/etc/app config.20260831_120000.bak", 3))
        self.assertEqual(commands.run.call_args.args[0], "cp -- '/etc/app config' '/etc/app config.20260831_120000.bak'")
        self.assertEqual(sftp.files[path], b"new")

    def test_backup_name_increments_when_timestamp_name_exists(self) -> None:
        sftp = MemorySftp({"/file.20260831_120000.bak": b"old"})
        with patch("server.remote_files.datetime") as now:
            now.now.return_value.strftime.return_value = "20260831_120000"
            self.assertEqual(remote_files._backup_path(sftp, "/file"), "/file.20260831_120000.1.bak")

    def test_unified_diff_includes_both_labels_and_changed_lines(self) -> None:
        diff = remote_files._unified_diff_text("one\ntwo\n", "one\nthree\n", "old", "new")
        self.assertIn("--- old", diff)
        self.assertIn("+++ new", diff)
        self.assertIn("-two", diff)
        self.assertIn("+three", diff)


if __name__ == "__main__":
    unittest.main()

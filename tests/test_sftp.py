from __future__ import annotations

import io
import stat
import unittest
from contextlib import contextmanager
from types import SimpleNamespace
from unittest.mock import Mock, patch

from server import sftp


def leased(fake_sftp):
    @contextmanager
    def context(*_args):
        yield Mock(), fake_sftp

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

    def test_list_sorts_directories_first_and_resolves_symlink_type(self) -> None:
        fake = Mock()
        fake.listdir_attr.return_value = [
            SimpleNamespace(filename="z.txt", st_mode=stat.S_IFREG, st_size=4, st_mtime=1),
            SimpleNamespace(filename="link", st_mode=stat.S_IFLNK, st_size=0, st_mtime=2),
            SimpleNamespace(filename="Dir", st_mode=stat.S_IFDIR, st_size=0, st_mtime=3),
        ]
        fake.readlink.return_value = "/target"
        fake.stat.return_value = SimpleNamespace(st_mode=stat.S_IFDIR)
        with patch("server.sftp.lease_sftp_connection", leased(fake)):
            entries = sftp.list_remote_path("lab", "vm1", "/srv")
        self.assertEqual([entry.name for entry in entries], ["Dir", "link", "z.txt"])
        self.assertTrue(entries[1].is_symlink)
        self.assertEqual(entries[1].symlink_target, "/target")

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

    def test_create_file_and_directory_use_expected_sftp_operations(self) -> None:
        fake = Mock()
        fake.stat.side_effect = IOError
        fake.open.return_value.__enter__ = Mock(return_value=Mock())
        fake.open.return_value.__exit__ = Mock(return_value=False)
        with patch("server.sftp.lease_sftp_connection", leased(fake)):
            self.assertEqual(sftp.create_remote_entry("lab", "vm1", "/tmp", "new", "file"), ("/tmp/new", False))
            self.assertEqual(sftp.create_remote_entry("lab", "vm1", "/tmp", "dir", "directory"), ("/tmp/dir", True))
        fake.mkdir.assert_called_once_with("/tmp/dir")

    def test_rename_keeps_the_original_parent_directory(self) -> None:
        fake = Mock()
        with patch("server.sftp.lease_sftp_connection", leased(fake)):
            self.assertEqual(
                sftp.rename_remote_path("lab", "vm1", "/srv/old.txt", "new.txt"),
                "/srv/new.txt",
            )
        fake.rename.assert_called_once_with("/srv/old.txt", "/srv/new.txt")

    def test_delete_symlink_uses_remove_while_directory_uses_rmdir(self) -> None:
        fake = Mock()
        with patch("server.sftp.lease_sftp_connection", leased(fake)):
            fake.lstat.return_value = SimpleNamespace(st_mode=stat.S_IFLNK)
            sftp.delete_remote_path("lab", "vm1", "/link")
            fake.lstat.return_value = SimpleNamespace(st_mode=stat.S_IFDIR)
            sftp.delete_remote_path("lab", "vm1", "/dir")
        fake.remove.assert_called_once_with("/link")
        fake.rmdir.assert_called_once_with("/dir")


if __name__ == "__main__":
    unittest.main()

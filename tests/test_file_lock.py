import errno
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from server.file_lock import exclusive_file_lock
from server import config_store, migrate_keys


class FileLockTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / '.keys.lock'
        self.msvcrt = SimpleNamespace(LK_NBLCK=2, LK_UNLCK=0, locking=Mock())

    def test_windows_retries_contention_and_unlocks_on_exception(self):
        calls = []
        def locking(fd, mode, length):
            self.assertEqual(os.lseek(fd, 0, os.SEEK_CUR), 0)
            self.assertEqual(length, 1)
            calls.append(mode)
            if len(calls) == 1:
                raise OSError(errno.EACCES, 'busy')
        self.msvcrt.locking.side_effect = locking
        with patch('server.file_lock.sys.platform', 'win32'), patch.dict(sys.modules, {'msvcrt': self.msvcrt, 'fcntl': None}), patch('server.file_lock.time.sleep') as sleep:
            with self.assertRaisesRegex(ValueError, 'body failed'):
                with exclusive_file_lock(self.path):
                    raise ValueError('body failed')
            sleep.assert_called_once_with(0.05)
        self.assertEqual(calls, [2, 2, 0])
        self.assertEqual(self.path.read_bytes(), b'')

    def test_windows_unexpected_error_is_not_retried_or_unlocked(self):
        self.msvcrt.locking.side_effect = OSError(errno.EBADF, 'bad descriptor')
        with patch('server.file_lock.sys.platform', 'win32'), patch.dict(sys.modules, {'msvcrt': self.msvcrt, 'fcntl': None}), patch('server.file_lock.time.sleep') as sleep:
            with self.assertRaises(OSError):
                with exclusive_file_lock(self.path):
                    self.fail('must not enter unlocked body')
            sleep.assert_not_called()
        self.assertEqual(self.msvcrt.locking.call_count, 1)

    def test_config_and_migration_use_same_shared_lock(self):
        with patch.object(config_store, 'CONFIG_DIR', self.path.parent), patch.object(config_store, 'exclusive_file_lock') as factory:
            config_store._key_store_lock()
            factory.assert_called_once_with(self.path)
        self.assertIs(migrate_keys.exclusive_file_lock, exclusive_file_lock)

    def test_windows_migration_without_fcntl(self):
        import json
        root = self.path.parent
        (root / 'sites').mkdir()
        site = root / 'sites' / 'lab.json'
        site.write_text(json.dumps({'site': 'lab', 'vms': {'vm': {'ip': 'host', 'user': 'ops', 'key': '-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----'}}}))
        with patch('server.file_lock.sys.platform', 'win32'), patch.dict(sys.modules, {'msvcrt': self.msvcrt, 'fcntl': None}):
            backup = migrate_keys.migrate(root, root, ask=lambda _: 'alias', report=lambda _: None)
        self.assertTrue(backup.is_dir())
        self.assertEqual(json.loads(site.read_text())['vms']['vm']['key_ref'], 'alias')
        self.assertEqual([c.args[1] for c in self.msvcrt.locking.call_args_list], [2, 0])


if __name__ == '__main__':
    unittest.main()

import base64
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from server import migrate_keys

KEY = '-----BEGIN OPENSSH PRIVATE KEY-----\nexample-secret\n-----END OPENSSH PRIVATE KEY-----\n'
OTHER = KEY.replace('example-secret', 'another-secret')


class MigrateKeysTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        (self.root / 'sites').mkdir()
        self.messages = []

    def site(self, name, value, field='key'):
        data = {'site': name, 'extra_site': 'preserved', 'vms': {'vm': {
            'ip': 'host', 'user': 'ops', field: value, 'password': 'keep-password',
            'services': {}, 'extra_vm': {'nested': 1}}}}
        path = self.root / 'sites' / f'{name}.json'
        path.write_text(json.dumps(data))
        return path

    def run_migration(self, answers, **kwargs):
        iterator = iter(answers)
        return migrate_keys.migrate(self.root, self.root, ask=lambda _: next(iterator), report=self.messages.append, **kwargs)

    def test_group_text_base64_and_path_backup_and_preserve_fields(self):
        private = self.root / 'private.pem'
        private.write_text(KEY)
        paths = [self.site('one', KEY), self.site('two', base64.b64encode(KEY.encode()).decode()), self.site('three', './private.pem')]
        originals = {p: p.read_bytes() for p in paths}
        backup = self.run_migration(['共享运维'])
        keys = json.loads((self.root / 'keys.json').read_text())['keys']
        self.assertEqual(list(keys), ['共享运维'])
        self.assertEqual(base64.b64decode(keys['共享运维']).decode(), KEY)
        for path in paths:
            self.assertEqual((backup / 'sites' / path.name).read_bytes(), originals[path])
            data = json.loads(path.read_text())
            self.assertEqual(data['extra_site'], 'preserved')
            self.assertEqual(data['vms']['vm']['extra_vm'], {'nested': 1})
            self.assertEqual(data['vms']['vm']['password'], 'keep-password')
            self.assertEqual(data['vms']['vm']['key_ref'], '共享运维')
            self.assertNotIn('key', data['vms']['vm'])
        self.assertNotIn('example-secret', '\n'.join(self.messages))
        self.assertEqual((self.root / 'keys.json').stat().st_mode & 0o777, 0o600)

    def test_alias_collision_retries_and_existing_keys_are_backed_up(self):
        keys_path = self.root / 'keys.json'
        original = json.dumps({'keys': {'taken': OTHER}}).encode()
        keys_path.write_bytes(original)
        self.site('one', KEY)
        backup = self.run_migration(['', 'bad/name', 'taken', 'new'])
        self.assertEqual((backup / 'keys.json').read_bytes(), original)
        self.assertEqual(set(json.loads(keys_path.read_text())['keys']), {'taken', 'new'})

    def test_existing_references_can_be_renamed_and_repeat_is_noop(self):
        (self.root / 'keys.json').write_text(json.dumps({'keys': {'key-auto': KEY}}))
        self.site('one', 'key-auto', 'key_ref')
        self.run_migration(['friendly'])
        self.assertIsNone(self.run_migration(['']))
        self.assertEqual(len(list((self.root / 'backups').iterdir())), 1)

    def test_dry_run_and_cancellation_write_nothing(self):
        path = self.site('one', KEY)
        original = path.read_bytes()
        self.run_migration([], dry_run=True)
        with self.assertRaises(EOFError):
            migrate_keys.migrate(self.root, self.root, ask=lambda _: (_ for _ in ()).throw(EOFError()), report=self.messages.append)
        self.assertEqual(path.read_bytes(), original)
        self.assertFalse((self.root / 'keys.json').exists())
        self.assertFalse((self.root / 'backups').exists())

    def test_detect_concurrent_change_before_writing(self):
        path = self.site('one', KEY)
        def answer(_):
            path.write_text(path.read_text() + '\n')
            return 'alias'
        with self.assertRaisesRegex(migrate_keys.MigrationError, '配置发生变化'):
            migrate_keys.migrate(self.root, self.root, ask=answer, report=self.messages.append)
        self.assertFalse((self.root / 'keys.json').exists())
        self.assertFalse((self.root / 'backups').exists())

    def test_write_failure_restores_sites_and_new_key_file(self):
        paths = [self.site('one', KEY), self.site('two', OTHER)]
        originals = {p: p.read_bytes() for p in paths}
        write = migrate_keys.atomic_bytes
        def fail_second(path, content):
            if path == paths[1]:
                raise OSError('disk failure')
            write(path, content)
        with patch.object(migrate_keys, 'atomic_bytes', side_effect=fail_second):
            with self.assertRaises(OSError):
                self.run_migration(['first', 'second'])
        for path in paths:
            self.assertEqual(path.read_bytes(), originals[path])
        self.assertFalse((self.root / 'keys.json').exists())
        self.assertEqual(len(list((self.root / 'backups').iterdir())), 1)

    def test_invalid_reference_fails_before_prompt(self):
        self.site('one', 'missing', 'key_ref')
        with self.assertRaisesRegex(migrate_keys.MigrationError, '密钥引用不存在'):
            self.run_migration([])

    def test_putty_content_is_migrated_to_putty_reference(self):
        ppk = 'PuTTY-User-Key-File-3: ssh-ed25519\nEncryption: none\n'
        path = self.site('one', ppk, 'putty_key')
        self.run_migration(['putty'])
        vm = json.loads(path.read_text())['vms']['vm']
        self.assertEqual(vm['putty_key_ref'], 'putty')
        self.assertNotIn('putty_key', vm)


if __name__ == '__main__':
    unittest.main()

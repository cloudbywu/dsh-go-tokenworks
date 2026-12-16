"""No Android SDK needed. Use a synthetic archive and interrupt the manifest commit."""
from pathlib import Path
import hashlib
import io
import json
import runpy
import tarfile
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
MODULE = runpy.run_path(str(ROOT / 'scripts/update-bundled-runtime.py'))


class RuntimeUpdate(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        assets = self.root / 'runtime/out/arm64-v8a/assets/runtime'
        assets.mkdir(parents=True)
        native = self.root / 'runtime/bridge/dsh-go-bridge/lib/native'
        native.mkdir(parents=True)
        self.archive = assets / 'rootfs.tar.xz'
        self.manifest = assets / 'manifest.json'
        files = {'opt/dsh/node_modules/dsh-go-tokenworks/lib/' + f.name: b'old' for f in (ROOT / 'lib').glob('*.js')}
        for name in ('LICENSE', 'package.json', 'README.md', 'README.en.md', 'docs/THIRD-PARTY.md'):
            files['opt/dsh/node_modules/dsh-go-tokenworks/' + name] = b'old'
        files['opt/dsh/node_modules/dsh-go-tokenworks/vendor/channel-core/LICENSE'] = b'original third-party license'
        for name in ('core.js', 'routes.js'):
            (native / name).write_bytes(b'updated')
            files['opt/dsh-go/dsh-go-bridge/lib/native/' + name] = b'old'
        files['etc/dsh-app/runtime.json'] = b'{"runtimeVersion":"sample-tw1"}'
        with tarfile.open(self.archive, 'w:xz') as stream:
            for name, data in files.items():
                entry = tarfile.TarInfo(name)
                entry.size = len(data)
                stream.addfile(entry, io.BytesIO(data))
        self.manifest.write_text(json.dumps({
            'runtimeVersion': 'sample-tw1', 'rootfs': self.archive.name,
            'rootfsSha256': hashlib.sha256(self.archive.read_bytes()).hexdigest(),
        }), encoding='utf8')

    def check_pair(self, version):
        meta = json.loads(self.manifest.read_bytes())
        self.assertEqual(meta['rootfsSha256'], hashlib.sha256(self.archive.read_bytes()).hexdigest())
        self.assertEqual(meta['runtimeVersion'], version)
        with tarfile.open(self.archive) as tf:
            self.assertEqual(json.load(tf.extractfile('etc/dsh-app/runtime.json'))['runtimeVersion'], version)

    def test_refresh_keeps_own_and_third_party_licenses_separate(self):
        MODULE['update'](self.root, 'tw2')
        prefix = 'opt/dsh/node_modules/dsh-go-tokenworks/'
        with tarfile.open(self.archive) as tf:
            for name in ('LICENSE', 'package.json', 'README.md', 'README.en.md', 'docs/THIRD-PARTY.md'):
                self.assertEqual(tf.extractfile(prefix + name).read(), (ROOT / name).read_bytes())
            self.assertEqual(json.load(tf.extractfile(prefix + 'package.json'))['license'], 'AGPL-3.0-only')
            self.assertIn(b'GNU AFFERO GENERAL PUBLIC LICENSE', tf.extractfile(prefix + 'LICENSE').read())
            self.assertEqual(tf.extractfile(prefix + 'vendor/channel-core/LICENSE').read(),
                             b'original third-party license')

    def test_second_replace_rollback_and_retry(self):
        replace = Path.replace

        def interrupted(path, target):
            if target == self.manifest:
                raise PermissionError('fixture')
            return replace(path, target)

        with patch.object(Path, 'replace', interrupted), self.assertRaises(PermissionError):
            MODULE['update'](self.root, 'tw2')
        self.check_pair('sample-tw1')
        MODULE['update'](self.root, 'tw2')
        self.check_pair('sample-tw2')

    def test_unclean_exit_before_commit(self):
        backup = MODULE['recover'](self.archive, self.manifest)
        backup.write_bytes(self.archive.read_bytes())
        self.archive.write_bytes(b'incomplete')
        MODULE['update'](self.root, 'tw2')
        self.check_pair('sample-tw2')
        self.assertFalse(backup.exists())

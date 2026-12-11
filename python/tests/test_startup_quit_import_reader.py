"""Descriptor traversal never follows a replaced diagnostic ancestor."""
import base64
import importlib.util
from pathlib import Path
import os
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('startup_import_reader',
    ROOT / 'desktop/e2e/startup-quit-import-read.py')
reader = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reader)
IDENTITY = '11111111-2222-3333-4444-555555555555'


class StartupImportReaderTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='rieke-packaged-ui-e2e-startup-quit-reader-')
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.project = self.root / 'home/projects/synthetic'
        self.logs = self.project / 'logs/app-jobs'
        self.logs.mkdir(parents=True)
        self.file = self.logs / (IDENTITY + '.log')
        self.file.write_bytes(b'owned worker output')
        self.outside = self.root / 'outside'
        self.outside.mkdir()
        (self.outside / self.file.name).write_bytes(b'PRIVATE OUTSIDE CONTENT')
        self.request = dict(fixture_root=str(self.root), project_path=str(self.project),
                            relative_path='logs/app-jobs/' + self.file.name, tail=True)

    def swap(self):
        self.logs.rename(self.logs.with_name('original-app-jobs'))
        self.logs.symlink_to(self.outside, target_is_directory=True)

    def test_replacement_after_directory_open_reads_only_original_owned_inode(self):
        original = os.open
        changed = False
        def replacing(name, flags, *args, **kwargs):
            nonlocal changed
            handle = original(name, flags, *args, **kwargs)
            if name == 'app-jobs' and not changed:
                changed = True
                self.swap()
            return handle
        with patch.object(reader.os, 'open', side_effect=replacing):
            result = reader.read_snapshot(self.request)
        self.assertTrue(changed)
        self.assertEqual(result['status'], 'captured')
        self.assertEqual(base64.b64decode(result['content_base64']), b'owned worker output')

    def test_replacement_before_directory_open_is_refused_before_read(self):
        original = os.open
        def replacing(name, flags, *args, **kwargs):
            if name == 'app-jobs':
                self.swap()
            return original(name, flags, *args, **kwargs)
        with patch.object(reader.os, 'open', side_effect=replacing):
            result = reader.read_snapshot(self.request)
        self.assertEqual(result['status'], 'refused')
        self.assertNotIn('content_base64', result)

    def test_leaf_link_and_multiple_hard_links_are_refused(self):
        self.file.unlink()
        self.file.symlink_to(self.outside / self.file.name)
        self.assertEqual(reader.read_snapshot(self.request)['status'], 'refused')
        self.file.unlink()
        os.link(self.outside / self.file.name, self.file)
        self.assertEqual(reader.read_snapshot(self.request)['status'], 'refused')

    def test_missing_and_unrelated_paths_are_explicit(self):
        self.file.unlink()
        self.assertEqual(reader.read_snapshot(self.request)['status'], 'missing')
        for relative in ('../outside/' + self.file.name, 'database/native-credentials.json',
                         'logs/app-jobs/../../outside/' + self.file.name):
            self.assertEqual(reader.read_snapshot({**self.request, 'relative_path': relative})['status'], 'refused')

    def test_tail_is_bounded_and_unknown_platform_refuses(self):
        content = b'x' * 20000 + b'owned tail'
        self.file.write_bytes(content)
        result = reader.read_snapshot(self.request)
        self.assertTrue(result['truncated'])
        self.assertEqual(base64.b64decode(result['content_base64']), content[-16384:])
        with patch.object(reader.sys, 'platform', 'unsupported'):
            self.assertEqual(reader.read_snapshot(self.request)['status'], 'refused')


if __name__ == '__main__':
    unittest.main()

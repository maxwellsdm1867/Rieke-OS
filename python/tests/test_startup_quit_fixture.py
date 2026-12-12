"""The startup/quit seed refuses an unreviewed parser before native launch."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]


class StartupQuitFixtureTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='rieke-packaged-ui-e2e-startup-quit-preflight-')
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.home = self.root / 'home'
        self.home.mkdir()
        self.runtime = self.root / 'runtime'
        application = self.runtime / 'application/python'
        application.mkdir(parents=True)
        # Source-test-only project boundary; no database, application or service.
        (application / 'workspace_projects.py').write_text(
            "def create_project(root, name):\n"
            "    path = root / 'synthetic'\n"
            "    path.mkdir(parents=True)\n"
            "    return {'path': str(path), 'name': name, 'uuid': 'owned-test'}\n")
        self.parser = self.runtime / 'python/lib/python3.11/site-packages/retinanalysis/utils/parse_data.py'
        self.parser.parent.mkdir(parents=True)

    def run_seed(self):
        return subprocess.run([sys.executable, '-I', '-B',
            str(ROOT / 'desktop/e2e/startup-quit-fixture.py'), str(self.root), str(self.runtime)],
            env={**os.environ, 'HOME': str(self.home), 'MPLCONFIGDIR': str(self.root / 'matplotlib')},
            capture_output=True, text=True, timeout=30)

    def test_changed_parser_bytes_are_refused_without_executing_them(self):
        sentinel = self.root / 'unreviewed-code-ran'
        self.parser.write_text("from pathlib import Path\nPath(" + repr(str(sentinel)) + ").touch()\n")
        result = self.run_seed()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Unreviewed parser bytes', result.stderr)
        self.assertEqual(result.stdout, '')
        self.assertFalse(sentinel.exists())
        self.assertFalse((self.root / 'parsed-fixture.json').exists())

    def test_redirected_parser_is_refused(self):
        external = self.root / 'external-parser.py'
        external.write_text('raise RuntimeError("must not execute")\n')
        self.parser.symlink_to(external)
        result = self.run_seed()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Packaged parser must remain inside the owned runtime', result.stderr)
        self.assertEqual(result.stdout, '')


if __name__ == '__main__':
    unittest.main()

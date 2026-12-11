"""Exercise verification through real Git histories and subprocess outcomes."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
_imports = sys.path[:]
try:
    sys.path.insert(0, str(ROOT / 'tools'))
    import verify
finally:
    sys.path[:] = _imports


class VerificationTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='disco-verification-test-')
        self.addCleanup(temporary.cleanup)
        self.temp = Path(temporary.name).resolve()
        self.root = self.temp / 'source with spaces'
        self.root.mkdir()
        self.git('init', '-q')
        self.git('config', 'user.name', 'Verification fixture')
        self.git('config', 'user.email', 'fixture@example.invalid')
        for name in verify.INPUTS:
            original = ROOT / name
            self.write(name, original.read_text() if name.startswith('tools/') else '{}\n')
        self.write('tools/benchmark.py', (ROOT / 'tools/benchmark.py').read_text())
        self.write('AGENTS.md', '[Architecture](ARCHITECTURE.md)\n')
        self.write('ARCHITECTURE.md', '[Contract](docs/contract.md)\n')
        self.write('docs/contract.md', '# Contract\n\n## Public behavior\n')
        self.write('python/policy.py', 'def result(): return 3\n')
        self.write('python/tests/test_policy.py', 'import unittest\nclass Behavior(unittest.TestCase):\n def test_result(self): self.assertEqual(3, 3)\n')
        self.write('docs/architecture/adopted-port-checks.json', json.dumps({
            'format': 'disco-adopted-port-checks', 'version': 1,
            'discovery': [{'from': 'AGENTS.md', 'to': 'ARCHITECTURE.md'},
                          {'from': 'ARCHITECTURE.md', 'to': 'docs/contract.md'}],
            'shared_paths': ['AGENTS.md', 'ARCHITECTURE.md'],
            'contracts': [{'id': 'public-behavior',
                'contract': {'path': 'docs/contract.md', 'heading': 'Public behavior'},
                'affected_paths': ['python/**'],
                'rules': [{'language': 'python', 'file': 'python/policy.py', 'allow': []}],
                'tests': {'python': ['python/tests/test_policy.py'], 'javascript': []}}],
        }))
        self.base = self.commit()
        self.write('docs/change.md', 'A documentation-only change.\n')
        self.head = self.commit()

    def git(self, *args):
        return subprocess.check_output(['git', '-c', 'core.hooksPath=/dev/null', *args],
                                       cwd=self.root, text=True, stderr=subprocess.DEVNULL).strip()

    def write(self, name, contents):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(contents)

    def commit(self):
        self.git('add', '-A')
        self.git('commit', '-qm', 'Owned verification fixture')
        return self.git('rev-parse', 'HEAD')

    def cli(self, *args, code=0):
        result = subprocess.run([sys.executable, '-B', str(self.root / 'tools/verify.py'), *args],
                                cwd=self.root, capture_output=True, text=True)
        self.assertEqual(result.returncode, code, result.stdout + result.stderr)
        return json.loads(result.stdout)

    def test_documentation_plan_keeps_all_three_existing_selectors_visible(self):
        value = self.cli('plan', '--base', self.base)
        self.assertEqual(value['source']['head'], self.head)
        self.assertEqual(value['base'], self.base)
        self.assertTrue(value['architecture']['documentation_only'])
        self.assertEqual(value['integration'], {'native': False, 'install': False, 'pages': False})
        self.assertFalse(value['desktop_release']['build_required'])
        self.assertEqual([row['id'] for row in value['checks']], ['architecture-metadata'])
        self.assertIn('independent-current-head-review', value['pending_requirements'])

    def test_unknown_executable_change_keeps_full_regression_and_qualification(self):
        self.write('new-tool.py', 'print("unknown executable")\n')
        self.commit()
        value = self.cli('plan', '--base', self.base)
        ids = {row['id'] for row in value['checks']}
        self.assertTrue({'python-central', 'python-owners', 'frontend-tests', 'frontend-build'} <= ids)
        self.assertTrue(value['desktop_release']['packaging'])
        self.assertIn('matched-million-comparison', value['pending_requirements'])
        self.assertIn('native-scientific-baseline', value['pending_requirements'])

    def test_install_change_selects_existing_install_and_native_rules(self):
        self.write('python/workspace-runtime.lock', 'changed\n')
        self.commit()
        value = self.cli('plan', '--base', self.base)
        self.assertTrue(value['integration']['install'])
        self.assertTrue(value['integration']['native'])
        self.assertIn('integration-install', value['pending_requirements'])

    def test_unknown_zero_nonancestor_and_wrong_head_are_rejected(self):
        for base in ('missing-ref', '0' * 40):
            with self.subTest(base=base):
                self.assertEqual(self.cli('plan', '--base', base, code=1)['status'], 'failed')
        self.cli('plan', '--base', self.base, '--head', self.base, code=1)
        self.git('checkout', '-qb', 'other', self.base)
        self.write('other.txt', 'other')
        other = self.commit()
        self.git('checkout', '-q', self.head)
        self.cli('plan', '--base', other, code=1)

    def test_dirty_or_tampered_inputs_refuse_even_diagnostic_planning(self):
        self.write('untracked.py', 'changed')
        self.cli('plan', '--base', self.base, '--profile', 'diagnostic', code=1)
        (self.root / 'untracked.py').unlink()
        self.write('tools/integration_scope.py', '# changed after commit\n')
        self.cli('plan', '--base', self.base, code=1)

    def test_another_checkout_cannot_silently_supply_the_selection_policy(self):
        value = self.cli('--root', str(ROOT), 'plan', '--base', self.base, code=1)
        self.assertIn('--root must match', value['error'])

    def test_diagnostic_and_source_results_never_claim_pr_qualification(self):
        for profile, qualification in (('diagnostic', 'none'), ('source', 'source-only')):
            with self.subTest(profile=profile):
                output = self.temp / profile
                value = self.cli('run', '--base', self.base, '--profile', profile, '--output', str(output))
                self.assertEqual(value['status'], 'passed')
                self.assertEqual(value['qualification'], qualification)
                self.assertEqual(value['independent_review'], 'not-performed')
                self.assertEqual(value['source'], value['source_after'])
                self.assertEqual(value['plan_sha256'], hashlib.sha256((output / 'plan.json').read_bytes()).hexdigest())
                row = value['checks'][0]
                self.assertEqual(row['log_sha256'], hashlib.sha256((output / row['log']).read_bytes()).hexdigest())
                self.assertEqual(json.loads((output / 'receipt.json').read_text()), value)

    def test_pr_profile_stays_blocked_after_all_executed_checks_pass(self):
        value = self.cli('run', '--base', self.base, '--profile', 'pr',
                         '--output', str(self.temp / 'pr'), code=2)
        self.assertEqual(value['status'], 'blocked')
        self.assertTrue(all(row['status'] == 'passed' for row in value['checks']))
        self.assertEqual(value['pending_requirements'][0]['status'], 'blocked')
        self.assertEqual(value['qualification'], 'none')

    def test_existing_or_in_checkout_outputs_are_never_overwritten(self):
        output = self.temp / 'existing'
        output.mkdir()
        marker = output / 'keep.txt'
        marker.write_text('retain')
        self.cli('run', '--base', self.base, '--output', str(output), code=1)
        self.assertEqual(marker.read_text(), 'retain')
        self.cli('run', '--base', self.base, '--output', str(self.root / 'output'), code=1)
        self.assertFalse((self.root / 'output').exists())

    def test_real_command_failure_keeps_exit_code_and_raw_log(self):
        output = self.temp / 'failed-command'
        output.mkdir()
        row = verify.execute('failed', [sys.executable, '-B', '-c', 'print("observable failure"); raise SystemExit(7)'], self.root, output)
        self.assertEqual(row['status'], 'failed')
        self.assertEqual(row['exit_code'], 7)
        self.assertIn('observable failure', (output / row['log']).read_text())

    def test_unexpected_execution_failure_never_leaves_a_green_receipt(self):
        for error in (PermissionError('cannot open log'), KeyboardInterrupt()):
            with self.subTest(error=type(error).__name__):
                output = self.temp / type(error).__name__
                with patch.object(verify, 'ROOT', self.root), patch.object(verify, 'execute', side_effect=error):
                    with self.assertRaises(type(error)):
                        verify.run(self.root, self.base, 'HEAD', 'source', output)
                value = json.loads((output / 'receipt.json').read_text())
                self.assertEqual(value['status'], 'failed')
                self.assertEqual(value['qualification'], 'none')
                self.assertEqual(value['checks'][0]['status'], 'failed')
                self.assertEqual(value['checks'][0]['cleanup'], 'unconfirmed')

    def test_real_skipped_and_zero_test_runs_are_not_passes(self):
        for name, text in [('skipped', 'import unittest\n@unittest.skip("unavailable")\nclass T(unittest.TestCase):\n def test_case(self): pass\nunittest.main()'),
                           ('zero', 'import unittest\nunittest.main()')]:
            with self.subTest(name=name):
                output = self.temp / name
                output.mkdir()
                row = verify.execute(name, [sys.executable, '-B', '-c', text], self.root, output)
                self.assertEqual(row['exit_code'], 0)
                self.assertEqual(row['status'], 'blocked')

    def test_real_timeout_cannot_erase_partial_output_or_claim_cleanup(self):
        output = self.temp / 'timeout'
        output.mkdir()
        row = verify.execute('timeout', [sys.executable, '-B', '-u', '-c',
            'import time; print("started"); time.sleep(5)'], self.root, output, timeout=.1)
        self.assertEqual(row['status'], 'failed')
        self.assertEqual(row['cleanup'], 'unconfirmed')
        self.assertIn('started', (output / row['log']).read_text())

    def test_existing_core_comparator_rejects_a_forged_pass_receipt(self):
        baseline, candidate = self.temp / 'baseline.json', self.temp / 'candidate.json'
        baseline.write_text(json.dumps({'format': 'rieke-core-benchmark', 'status': 'passed'}))
        candidate.write_bytes(baseline.read_bytes())
        output = self.temp / 'comparison'
        result = self.cli('compare', '--kind', 'core', '--baseline', str(baseline),
                          '--candidate', str(candidate), '--output', str(output), code=1)
        self.assertEqual(result['status'], 'failed')
        self.assertEqual(result['qualification'], 'existing-comparator-only')
        self.assertFalse(json.loads((output / 'comparison.json').read_text())['comparable'])

    def test_doctor_does_not_modify_checkout_or_claim_environment_qualification(self):
        before = self.git('status', '--porcelain')
        value = self.cli('doctor', code=2)
        self.assertEqual(value['qualification'], 'none')
        self.assertIn('workspace-app/node_modules', value['missing_prerequisites'])
        self.assertEqual(self.git('status', '--porcelain'), before)


if __name__ == '__main__':
    unittest.main()

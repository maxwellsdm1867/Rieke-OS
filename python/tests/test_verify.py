"""Exercise verification through real Git histories and subprocess outcomes."""
import hashlib
import copy
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import time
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
        self.temp = Path(tempfile.mkdtemp(prefix='disco-verification-test-')).resolve()
        self.addCleanup(self.cleanup)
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

    def cleanup(self):
        for metadata in self.temp.rglob('.git'):
            rows = subprocess.check_output(['git', '-C', str(metadata.parent), 'worktree', 'list', '--porcelain'], text=True)
            worktrees = [Path(row.removeprefix('worktree ')).resolve() for row in rows.splitlines() if row.startswith('worktree ')]
            self.assertTrue(worktrees and all(path.is_relative_to(self.temp) for path in worktrees),
                            'External dependent worktree; retain fixture ' + str(self.temp))
        shutil.rmtree(self.temp)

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

    def test_epoch_source_check_is_selected_by_each_compiler_and_owner_input(self):
        driver = 'workspace-app/src/epoch-browser/epochBrowserTypes.test.js'
        policy = ('tools/epoch-types/package.json', 'tools/epoch-types/package-lock.json',
                  'workspace-app/type-fixtures/epoch-source.json', 'workspace-app/package.json',
                  'workspace-app/package-lock.json', 'workspace-app/runTests.mjs', driver)
        self.assertTrue(set(policy).issubset(verify.INPUTS))
        catalog = json.loads((ROOT / 'docs/architecture/adopted-port-checks.json').read_text())
        base = self.head
        for name in (*policy, 'workspace-app/type-fixtures/valid.ts',
                     'workspace-app/type-fixtures/missing-scope.ts',
                     'workspace-app/src/annotations/annotationReceipts.js',
                     'workspace-app/src/epoch-browser/epochBrowserSource.js',
                     'workspace-app/src/epoch-browser/frozenReadContext.js',
                     'workspace-app/src/epoch-browser/curationReceipts.js'):
            with self.subTest(name=name):
                self.write(name, 'changed fixture input\n')
                head = self.commit()
                selected = verify.architecture.affected_plan(self.root, catalog, base, head, False)
                self.assertEqual(selected['changed_paths'], [name])
                self.assertIn(driver, selected['tests']['javascript'])
                self.assertFalse(selected['documentation_only'])
                plan = {'base': base, 'architecture': selected, 'profile': 'pr',
                        'integration': {'pages': False}}
                checks = verify.command_steps(self.root, plan)
                self.assertIn(('frontend-tests', ['npm', 'test'], self.root / 'workspace-app', 'node'), checks)
                base = head

    def test_frontend_consumers_prepare_the_isolated_epoch_compiler(self):
        import yaml
        compiler = 'npm ci --prefix tools/epoch-types --ignore-scripts'
        for workflow, job in [('workspace-ci', 'frontend'), ('verify', 'macos'),
                              ('desktop-candidate', 'build'), ('workspace-release-candidate', 'candidate')]:
            path = f'.github/workflows/{workflow}.yml'
            self.assertIn(path, verify.INPUTS)
            steps = yaml.load((ROOT / path).read_text(), Loader=yaml.BaseLoader)['jobs'][job]['steps']
            setup, = [step for step in steps if compiler in step.get('run', '')]
            self.assertNotIn('if', setup)
            consumers = [step for step in steps if 'npm --prefix workspace-app test' in step.get('run', '')
                         or step.get('working-directory') == 'workspace-app' and 'npm test' in step.get('run', '')
                         or 'architecture_guard.py test' in step.get('run', '') and '--language javascript' in step['run']]
            self.assertEqual(len(consumers), 2 if workflow == 'workspace-ci' else 1)
            for step in consumers:
                self.assertLess(steps.index(setup), steps.index(step))
            if workflow in ('desktop-candidate', 'workspace-release-candidate'):
                self.assertNotIn('if', consumers[0])
                self.assertNotIn('working-directory', setup)
                self.check_tagged_compiler_setup(workflow, setup['run'])
            elif workflow == 'verify':
                self.assertEqual(setup['working-directory'], consumers[0]['working-directory'])
                self.assertTrue(setup['run'].endswith(compiler))
            else:
                self.assertNotIn('working-directory', setup)
                self.assertEqual(setup['run'], compiler)
        for package in ('workspace-app', 'desktop'):
            lock = json.loads((ROOT / package / 'package-lock.json').read_text())['packages']
            self.assertNotIn('typescript', lock[''].get('devDependencies', {}))

    def check_tagged_compiler_setup(self, workflow, script):
        # Execute the actual workflow shell on all eight marker combinations.
        # The empty case models old tags. Only complete modern tags may run npm.
        markers = ('workspace-app/src/epoch-browser/epochBrowserTypes.test.js',
                   'tools/epoch-types/package.json', 'tools/epoch-types/package-lock.json')
        for mask in range(8):
            with self.subTest(workflow=workflow, mask=mask):
                checkout = self.temp / f'{workflow} tag {mask}'
                checkout.mkdir()
                for index, marker in enumerate(markers):
                    if mask & (1 << index):
                        path = checkout / marker
                        path.parent.mkdir(parents=True, exist_ok=True)
                        path.touch()
                result = subprocess.run(['bash', '-ec', 'npm() { echo "npm $*"; }\n' + script],
                                        cwd=checkout, capture_output=True, text=True)
                self.assertEqual(result.returncode == 0, mask in (0, 7), result.stderr)
                self.assertEqual(result.stdout.strip(),
                                 'npm ci --prefix tools/epoch-types --ignore-scripts' if mask == 7 else '')

    def test_documentation_plan_keeps_all_three_existing_selectors_visible(self):
        value = self.cli('plan', '--base', self.base)
        self.assertEqual(value['source']['head'], self.head)
        self.assertEqual(value['base'], self.base)
        self.assertTrue(value['architecture']['documentation_only'])
        self.assertEqual(value['integration'], {'native': False, 'install': False, 'pages': False})
        self.assertFalse(value['desktop_release']['build_required'])
        self.assertEqual([row['id'] for row in value['checks']], ['architecture-metadata'])
        self.assertIn('independent-current-head-review', value['pending_requirements'])

    def test_saved_pr_plan_validates_without_qualifying_or_executing_checks(self):
        selected = self.cli('plan', '--base', self.base, '--profile', 'pr')
        saved = self.temp / 'plan.json'
        saved.write_text(json.dumps(selected))
        digest = hashlib.sha256(saved.read_bytes()).hexdigest()
        before = self.git('status', '--porcelain')
        result = self.cli('validate-plan', '--base', self.base, '--plan', str(saved), '--sha256', digest)
        self.assertEqual(result['status'], 'passed')
        self.assertEqual(result['mode'], 'validate-plan')
        self.assertEqual(result['plan_sha256'], digest)
        self.assertEqual(result['source'], selected['source'])
        self.assertEqual(result['pending_requirements'], ['independent-current-head-review'])
        self.assertEqual(result['qualification'], 'none')
        self.assertEqual(result['independent_review'], 'not-performed')
        self.assertFalse(result['checks_executed'])
        self.assertEqual(self.git('status', '--porcelain'), before)

    def test_saved_plan_exports_only_validated_selection_to_github_outputs(self):
        selected = self.cli('plan', '--base', self.base)
        saved = self.temp / 'plan.json'
        saved.write_text(json.dumps(selected))
        digest = hashlib.sha256(saved.read_bytes()).hexdigest()
        output = self.temp / 'github-output'
        output.write_text('existing=value\n')
        result = self.cli('validate-plan', '--base', self.base, '--plan', str(saved), '--sha256', digest,
                          '--github-output', str(output))
        outputs = dict(line.split('=', 1) for line in output.read_text().splitlines())
        self.assertEqual(outputs, {'existing': 'value', 'base': self.base, 'plan_sha256': digest,
            'plan_validated': 'true', 'documentation_only': 'true', 'source_changed': 'false',
            'javascript_required': 'false', 'python_required': 'false', 'desktop_required': 'false',
            'native': 'false', 'install': 'false', 'pages': 'false'})
        self.assertEqual(result['qualification'], 'none')
        self.assertEqual(result['pending_requirements'], ['independent-current-head-review'])
        before = output.read_bytes()
        self.cli('validate-plan', '--base', self.base, '--plan', str(saved), '--sha256', '0' * 64,
                 '--github-output', str(output), code=1)
        self.assertEqual(output.read_bytes(), before)

    def test_actual_ci_plan_steps_share_bytes_for_documentation_and_source_changes(self):
        import yaml
        workflows = {name: yaml.load((ROOT / '.github/workflows' / name).read_text(), Loader=yaml.BaseLoader)
                     for name in ('integration.yml', 'workspace-ci.yml', 'everyday-million.yml')}
        marker = self.temp / 'source-check-must-not-run'
        executable_dir = self.temp / 'executables'
        executable_dir.mkdir()
        (executable_dir / 'python3').symlink_to(sys.executable)
        counter = 0
        for stage in ('documentation', 'source', 'release-pages'):
            comparison_base = self.base
            if stage == 'source':
                self.write('python/policy.py', 'def result(): return 4\n')
                self.write('python/tests/test_policy.py', 'from pathlib import Path\nPath(' + repr(str(marker)) + ').write_text("executed")\n')
                self.commit()
            elif stage == 'release-pages':
                comparison_base = self.git('rev-parse', 'HEAD')
                self.write('README.md', 'Staged release-page update.\n')
                self.commit()
            pr_head = self.git('rev-parse', 'HEAD')
            merge = pr_head if stage == 'release-pages' else self.git(
                'commit-tree', 'HEAD^{tree}', '-p', comparison_base, '-p', pr_head, '-m', 'owned CI merge')
            self.git('checkout', '-q', merge)
            runner = self.temp / ('runner-' + stage)
            runner.mkdir()
            event = self.temp / ('event-' + stage + '.json')
            kind = 'workflow_dispatch' if stage == 'release-pages' else 'pull_request'
            ref = 'refs/heads/disco-release-pages-ci/' + merge if stage == 'release-pages' else 'refs/pull/7/merge'
            payload = {'inputs': {'base_sha': comparison_base}} if stage == 'release-pages' else {
                'pull_request': {'number': 7, 'base': {'sha': comparison_base}, 'head': {'sha': pr_head}}}
            event.write_text(json.dumps({'repository': {'full_name': 'example/Disco'}, **payload}))
            env = {**os.environ, 'PATH': str(executable_dir) + os.pathsep + os.environ['PATH'],
                   'GITHUB_REPOSITORY': 'example/Disco', 'GITHUB_WORKFLOW_REF': 'example/Disco/.github/workflows/integration.yml@' + ref,
                   'GITHUB_EVENT_NAME': kind, 'GITHUB_REF': ref, 'GITHUB_SHA': merge,
                   'GITHUB_EVENT_PATH': str(event), 'GITHUB_RUN_ID': '701', 'GITHUB_RUN_ATTEMPT': '2',
                   'RUNNER_TEMP': str(runner), 'BASE': comparison_base, 'BASE_REF': comparison_base, 'EVENT_NAME': kind}
            def run_step(workflow, job, step_id, *, expected_code=0, **extra):
                nonlocal counter
                counter += 1
                output = self.temp / ('step-outputs-' + str(counter))
                step = next(item for item in workflows[workflow]['jobs'][job]['steps'] if item.get('id') == step_id)
                result = subprocess.run(['bash', '-e', '-o', 'pipefail', '-c', step['run']], cwd=self.root,
                    env={**env, **extra, 'GITHUB_OUTPUT': str(output)}, capture_output=True, text=True, timeout=30)
                self.assertEqual(result.returncode, expected_code, result.stdout + result.stderr)
                return dict(line.split('=', 1) for line in output.read_text().splitlines()) if output.exists() else {}
            with self.subTest(stage=stage):
                producer_context = run_step('integration.yml', 'scope', 'context')
                produced = run_step('integration.yml', 'scope', 'plan')
                raw = (runner / 'plan.json').read_bytes()
                selected = json.loads(raw)
                self.assertEqual(produced['plan_sha256'], hashlib.sha256(raw).hexdigest())
                self.assertEqual(selected['source']['head'], merge)
                self.assertEqual(produced['documentation_only'], str(stage != 'source').lower())
                self.assertEqual(produced['pages'], str(stage == 'release-pages').lower())
                downloaded = runner / 'shared-verification-plan'
                downloaded.mkdir()
                (downloaded / 'plan.json').write_bytes(raw)
                for workflow, job, artifact in (('workspace-ci.yml', 'architecture', 'architecture-plan.json'),
                                                ('everyday-million.yml', 'scope', 'performance-scope.json')):
                    context = run_step(workflow, job, 'context', PLAN_SHA256=produced['plan_sha256'],
                                       PLAN_RUN_ID=producer_context['plan_run_id'], PLAN_RUN_ATTEMPT=producer_context['plan_run_attempt'])
                    observed = run_step(workflow, job, 'plan', PLAN_REQUIRED=context['plan_required'],
                                        PLAN_SHA256=context['plan_sha256'], FULL_CHECKS='true', DISCO_TIMING_POLICY='integration')
                    self.assertEqual(observed, produced)
                    guarded = json.loads((runner / artifact).read_text())
                    self.assertEqual({key: guarded[key] for key in selected['architecture']}, selected['architecture'])
                if stage == 'documentation':
                    (downloaded / 'plan.json').write_bytes(raw + b' ')
                    for workflow, job in (('workspace-ci.yml', 'architecture'), ('everyday-million.yml', 'scope')):
                        rejected = run_step(workflow, job, 'plan', expected_code=1, PLAN_REQUIRED='true',
                            PLAN_SHA256=produced['plan_sha256'], FULL_CHECKS='', DISCO_TIMING_POLICY='integration')
                        self.assertEqual(rejected, {}, 'Changed artifact bytes cannot publish selection outputs')
                    rejected = run_step('workspace-ci.yml', 'architecture', 'plan', expected_code=1,
                        PLAN_REQUIRED='', PLAN_SHA256='', FULL_CHECKS='true')
                    self.assertEqual(rejected, {}, 'Missing context mode cannot select standalone full checks')
                self.assertFalse(marker.exists(), 'Planning must never run the described source checks')
                self.assertEqual(self.git('status', '--porcelain'), '')
        # Direct qualification dispatch keeps its explicit all-check path. The
        # same event type through integration above still required the shared plan.
        for workflow, job, artifact in (('workspace-ci.yml', 'architecture', 'architecture-plan.json'),
                                        ('everyday-million.yml', 'scope', 'performance-scope.json')):
            env['GITHUB_WORKFLOW_REF'] = f'example/Disco/.github/workflows/{workflow}@{ref}'
            context = run_step(workflow, job, 'context', PLAN_SHA256='', PLAN_RUN_ID='', PLAN_RUN_ATTEMPT='')
            self.assertEqual(context['plan_required'], 'false')
            observed = run_step(workflow, job, 'plan', PLAN_REQUIRED='false', PLAN_SHA256='',
                                FULL_CHECKS='true', DISCO_TIMING_POLICY='qualification')
            self.assertEqual(observed['documentation_only'], 'false')
            self.assertNotIn('plan_validated', observed)
            self.assertEqual(json.loads((runner / artifact).read_text())['selection'], 'all')
        self.assertFalse(marker.exists())

    def test_saved_plan_accepts_an_identical_clone_and_another_python_location(self):
        self.write('new-tool.py', 'raise RuntimeError("must never run application code")\n')
        self.commit()
        selected = self.cli('plan', '--base', self.base)
        saved = self.temp / 'plan.json'
        saved.write_text(json.dumps(selected))
        clone = self.temp / 'different runner checkout'
        subprocess.run(['git', 'clone', '-q', str(self.root), str(clone)], check=True, capture_output=True)
        self.root.rename(self.temp / 'retired original source')  # Artifact paths are now absent and must never be followed.
        relocated_python = self.temp / 'python3'
        relocated_python.symlink_to(sys.executable)
        result = subprocess.run([str(relocated_python), '-B', str(clone / 'tools/verify.py'),
            'validate-plan', '--base', self.base, '--plan', str(saved),
            '--sha256', hashlib.sha256(saved.read_bytes()).hexdigest()], cwd=clone, capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        validated = json.loads(result.stdout)
        self.assertEqual(validated['source'], selected['source'])
        self.assertEqual(validated['pending_requirements'], selected['pending_requirements'])
        self.assertIn('native-scientific-baseline', validated['pending_requirements'])
        self.assertFalse(validated['checks_executed'])
        self.assertEqual(validated['qualification'], 'none')

    def test_saved_plan_rejects_rebound_policy_identity_and_command_changes(self):
        self.write('new-tool.py', '# code selection\n')
        self.commit()
        original = self.cli('plan', '--base', self.base)
        marker = self.temp / 'artifact-command-executed'
        changes = {
            'format': lambda p: p.update(format='another-plan'),
            'boolean-version': lambda p: p.update(version=True),
            'source-profile': lambda p: p.update(profile='source'),
            'diagnostic-profile': lambda p: p.update(profile='diagnostic'),
            'head': lambda p: p['source'].update(head=self.base),
            'tree': lambda p: p['source'].update(tree='a' * 40),
            'dirty': lambda p: p['source'].update(dirty=True),
            'base': lambda p: p.update(base='a' * 40),
            'policy-hash': lambda p: p['input_sha256'].update({'tools/integration_scope.py': 'a' * 64}),
            'harness-hash': lambda p: p['harness'].update(sha256='a' * 64),
            'architecture': lambda p: p['architecture'].update(python_required=False),
            'integration': lambda p: p['integration'].update(native=True),
            'release': lambda p: p['desktop_release'].update(build_required=False),
            'pending': lambda p: p.update(pending_requirements=[]),
            'missing-check': lambda p: p['checks'].pop(),
            'duplicate-check': lambda p: p['checks'].append(copy.deepcopy(p['checks'][0])),
            'check-id': lambda p: p['checks'][0].update(id='different-check'),
            'summary': lambda p: p['checks'][0].update(summary_kind='node'),
            'command': lambda p: p['checks'][0].update(command=[sys.executable, '-c',
                'from pathlib import Path; Path(' + repr(str(marker)) + ').write_text("ran")']),
            'cwd': lambda p: p['checks'][0].update(cwd=str(self.temp)),
            'python-shell': lambda p: p['checks'][0]['command'].__setitem__(0, '/bin/sh'),
            'inconsistent-python': lambda p: p['checks'][1]['command'].__setitem__(0, '/elsewhere/python3'),
            'relative-root': lambda p: p['harness'].update(root='source'),
            'noncanonical-root': lambda p: p['harness'].update(root='/runner/../source'),
            'unknown-field': lambda p: p.update(project_path=str(marker)),
            'qualification': lambda p: p.update(qualification='pr'),
            'independent-review': lambda p: p.update(independent_review='approved'),
        }
        saved = self.temp / 'changed-plan.json'
        for name, change in changes.items():
            with self.subTest(change=name):
                selected = copy.deepcopy(original)
                change(selected)
                saved.write_text(json.dumps(selected))
                result = self.cli('validate-plan', '--base', self.base, '--plan', str(saved),
                    '--sha256', hashlib.sha256(saved.read_bytes()).hexdigest(), code=1)
                self.assertEqual(result['status'], 'failed')
                self.assertFalse(marker.exists())

    def test_saved_plan_rejects_stale_or_dirty_checkout_wrong_root_and_mutable_base(self):
        selected = self.cli('plan', '--base', self.base)
        saved = self.temp / 'plan.json'
        saved.write_text(json.dumps(selected))
        args = ['validate-plan', '--base', self.base, '--plan', str(saved),
                '--sha256', hashlib.sha256(saved.read_bytes()).hexdigest()]
        self.cli('--root', str(ROOT), *args, code=1)
        for base in ('HEAD~1', self.base[:8], '0' * 40, self.head):
            self.cli('validate-plan', '--base', base, '--plan', str(saved), '--sha256', args[-1], code=1)
        self.write('uncommitted.txt', 'dirty')
        self.cli(*args, code=1)
        self.commit()
        self.cli(*args, code=1)

    def test_saved_plan_checks_raw_digest_json_shape_and_bounded_regular_file(self):
        selected = self.cli('plan', '--base', self.base)
        raw = json.dumps(selected).encode()
        saved = self.temp / 'plan.json'
        saved.write_bytes(raw)
        for digest in ('a' * 64, 'not-a-digest'):
            result = self.cli('validate-plan', '--base', self.base, '--plan', str(saved), '--sha256', digest, code=1)
            self.assertEqual(result['status'], 'failed')
        payloads = [b'', b'{', b'[]', b'null', b'"text"', b'\xff',
                    b'{"version":1,"version":1}', b'{"value":NaN}',
                    b'[' * 1100 + b']' * 1100, b' ' * (4 * 1024 * 1024 + 1)]
        for value in payloads:
            with self.subTest(length=len(value), prefix=value[:30]):
                saved.write_bytes(value)
                self.cli('validate-plan', '--base', self.base, '--plan', str(saved),
                         '--sha256', hashlib.sha256(value).hexdigest(), code=1)
        saved.write_bytes(raw)
        linked = self.temp / 'symlink-plan.json'
        linked.symlink_to(saved)
        fifo = self.temp / 'fifo-plan'
        os.mkfifo(fifo)
        for path in (linked, fifo, self.temp, self.temp / 'missing.json'):
            result = subprocess.run([sys.executable, '-B', str(self.root / 'tools/verify.py'),
                'validate-plan', '--base', self.base, '--plan', str(path),
                '--sha256', hashlib.sha256(raw).hexdigest()], capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
            self.assertEqual(json.loads(result.stdout)['status'], 'failed')

    def test_saved_plan_cyclic_links_return_json_failures(self):
        selected = self.cli('plan', '--base', self.base)
        raw = json.dumps(selected).encode()
        cyclic = self.temp / 'cyclic-plan.json'
        cyclic.symlink_to(cyclic.name)
        loop = self.temp / 'cyclic-directory'
        loop.symlink_to(loop.name, target_is_directory=True)
        for path in (cyclic, loop / 'plan.json'):
            result = subprocess.run([sys.executable, '-B', str(self.root / 'tools/verify.py'),
                'validate-plan', '--base', self.base, '--plan', str(path),
                '--sha256', hashlib.sha256(raw).hexdigest()], capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(json.loads(result.stdout)['status'], 'failed', result.stderr)
            self.assertNotIn('Traceback', result.stderr)

    def test_saved_plan_rejects_leaf_and_ancestor_replacement_before_open(self):
        raw = b'{"retained":"owned bytes"}'
        for target in ('leaf', 'ancestor'):
            with self.subTest(target=target):
                parent = self.temp / target
                parent.mkdir()
                saved = parent / 'plan.json'
                saved.write_bytes(raw)
                outside = self.temp / (target + '-outside')
                outside.mkdir()
                (outside / 'plan.json').write_bytes(raw)
                original_open = os.open
                swapped = False
                def replace(name, flags, *args, **kwargs):
                    nonlocal swapped
                    component = saved.name if target == 'leaf' else parent.name
                    if not swapped and str(name) in (str(saved), component):
                        if target == 'leaf':
                            saved.rename(parent / 'retained.json')
                            saved.symlink_to(outside / 'plan.json')
                        else:
                            parent.rename(self.temp / (target + '-retained'))
                            parent.symlink_to(outside, target_is_directory=True)
                        swapped = True
                    return original_open(name, flags, *args, **kwargs)
                with patch.object(os, 'open', side_effect=replace):
                    with self.assertRaises((ValueError, OSError)):
                        verify.read_saved_plan(saved, hashlib.sha256(raw).hexdigest())
                self.assertTrue(swapped, 'Control must replace the path at the actual file-opening boundary')

    def test_saved_plan_pins_opened_ancestor_before_a_late_replacement(self):
        parent = self.temp / 'pinned-parent'
        parent.mkdir()
        saved = parent / 'plan.json'
        raw = b'{"retained":"original bytes"}'
        saved.write_bytes(raw)
        outside = self.temp / 'outside-parent'
        outside.mkdir()
        (outside / 'plan.json').write_text('{"retained":"redirected bytes"}')
        original_open = os.open
        swapped = False
        def replace(name, flags, *args, **kwargs):
            nonlocal swapped
            if not swapped and str(name) in (str(saved), saved.name):
                parent.rename(self.temp / 'retained-parent')
                parent.symlink_to(outside, target_is_directory=True)
                swapped = True
            return original_open(name, flags, *args, **kwargs)
        with patch.object(os, 'open', side_effect=replace):
            value = verify.read_saved_plan(saved, hashlib.sha256(raw).hexdigest())
        self.assertTrue(swapped)
        self.assertEqual(value, {'retained': 'original bytes'})

    def test_saved_plan_preserves_existing_owners_for_normal_stacked_and_documentation_changes(self):
        base = self.base
        for stage in ('documentation', 'normal', 'stacked-documentation'):
            if stage == 'normal':
                self.write('python/workspace-runtime.lock', '# changed dependency policy\n')
                self.commit()
            elif stage == 'stacked-documentation':
                base = self.git('rev-parse', 'HEAD')
                self.git('checkout', '-qb', 'stacked-child')
                self.write('docs/next.md', 'A child PR documentation change.\n')
                self.commit()
            with self.subTest(stage=stage):
                selected = self.cli('plan', '--base', base)
                source_change = stage == 'normal'
                self.assertEqual(selected['architecture']['documentation_only'], not source_change)
                self.assertEqual(selected['integration'], {'native': source_change, 'install': source_change, 'pages': False})
                saved = self.temp / (stage + '.json')
                saved.write_text(json.dumps(selected))
                result = self.cli('validate-plan', '--base', base, '--plan', str(saved),
                                 '--sha256', hashlib.sha256(saved.read_bytes()).hexdigest())
                self.assertEqual(result['pending_requirements'], selected['pending_requirements'])
                guard = subprocess.check_output([sys.executable, '-B', str(self.root / 'tools/architecture_guard.py'),
                    'plan', '--base', base], cwd=self.root, text=True)
                guarded = json.loads(guard)
                self.assertEqual(guarded.pop('status'), 'planned')
                for receipt_field in ('source_sha256', 'guard_sha256', 'runtime'):
                    guarded.pop(receipt_field)
                self.assertEqual(selected['architecture'], guarded)
                scope = self.temp / (stage + '-scope.txt')
                subprocess.run([sys.executable, '-B', str(self.root / 'tools/integration_scope.py'),
                    '--base', base, '--github-output', str(scope)], cwd=self.root, check=True,
                    env={**os.environ, 'GITHUB_EVENT_NAME': 'push'})
                self.assertEqual(selected['integration'], {name: value == 'true' for name, value in
                    (line.split('=') for line in scope.read_text().splitlines())})
                release = subprocess.check_output([sys.executable, '-B', str(self.root / 'tools/desktop_release_plan.py'),
                    '--base', base, '--head', selected['source']['head'], '--output', str(self.temp / (stage + '-release.json'))],
                    cwd=self.root, text=True)
                self.assertEqual(selected['desktop_release'], json.loads(release))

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

    def test_git_environment_cannot_redirect_dirty_source_to_a_clean_decoy(self):
        decoy = self.temp / 'decoy'
        decoy.mkdir()
        commands = [('init', '-q'), ('config', 'user.name', 'Decoy fixture'),
                    ('config', 'user.email', 'fixture@example.invalid'),
                    ('commit', '--allow-empty', '-qm', 'Clean decoy')]
        for command in commands:
            subprocess.run(['git', '-c', 'core.hooksPath=/dev/null', *command], cwd=decoy,
                           check=True, capture_output=True)
        self.write('python/policy.py', 'def result(): return "dirty source"\n')
        with patch.dict(os.environ, {'GIT_DIR': str(decoy / '.git'), 'GIT_WORK_TREE': str(decoy)}):
            value = self.cli('plan', '--base', self.base, code=1)
            self.assertIn('GIT_* environment', value['error'])
            self.assertNotIn(str(decoy), value['error'])
        for name in ('GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS'):
            with self.subTest(name=name), patch.dict(os.environ, {name: 'redirection-must-not-be-used'}):
                value = self.cli('plan', '--base', self.base, code=1)
                self.assertIn('GIT_* environment', value['error'])
                self.assertNotIn('redirection-must-not-be-used', value['error'])

    def test_git_index_flags_cannot_hide_modified_tracked_source(self):
        for flag in ('assume-unchanged', 'skip-worktree'):
            with self.subTest(flag=flag):
                self.git('update-index', '--' + flag, 'python/policy.py')
                self.write('python/policy.py', 'def result(): return "hidden mutation"\n')
                self.assertEqual(self.git('status', '--porcelain'), '')
                value = self.cli('plan', '--base', self.base, code=1)
                self.assertIn('index flags', value['error'])
                self.git('update-index', '--no-' + flag, 'python/policy.py')
                self.git('checkout', '--', 'python/policy.py')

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

    def test_blocked_test_summary_keeps_later_checks_but_never_qualifies(self):
        output = self.temp / 'incomplete-source'
        skipped = 'import unittest\n@unittest.skip("native prerequisite")\nclass T(unittest.TestCase):\n def test_case(self): pass\nunittest.main()'
        commands = [
            ('native-unavailable', [sys.executable, '-B', '-c', skipped], self.root, 'python'),
            ('independent-check', [sys.executable, '-B', '-c', 'print("later check executed")'], self.root, None),
        ]
        with patch.object(verify, 'ROOT', self.root), patch.object(verify, 'command_steps', return_value=commands):
            value = verify.run(self.root, self.base, 'HEAD', 'source', output)
        self.assertEqual([row['status'] for row in value['checks']], ['blocked', 'passed'])
        self.assertEqual(value['status'], 'blocked')
        self.assertEqual(value['qualification'], 'none')
        self.assertIn('later check executed', (output / 'independent-check.log').read_text())
        self.assertEqual(value['checks'][0]['test_summary']['counts']['skipped'], 1)

    def test_failed_check_still_stops_remaining_execution(self):
        output = self.temp / 'failed-source'
        commands = [
            ('broken', [sys.executable, '-B', '-c', 'raise SystemExit(7)'], self.root, None),
            ('second', [sys.executable, '-B', '-c', 'print("must not execute")'], self.root, None),
            ('third', [sys.executable, '-B', '-c', 'print("must not execute")'], self.root, None),
        ]
        with patch.object(verify, 'ROOT', self.root), patch.object(verify, 'command_steps', return_value=commands):
            value = verify.run(self.root, self.base, 'HEAD', 'source', output)
        self.assertEqual([row['status'] for row in value['checks']], ['failed', 'not-run', 'not-run'])
        self.assertEqual(value['status'], 'failed')
        self.assertFalse((output / 'second.log').exists())
        self.assertFalse((output / 'third.log').exists())

    def test_doctor_reports_local_and_selected_parser_prerequisites(self):
        value = self.cli('doctor', code=2)
        expected = {'checkout-local parser settings', 'checkout-local parser initializer', 'checkout-local parser source', 'selected parser source'}
        self.assertTrue(expected <= set(value['missing_prerequisites']))
        for name in ('config/settings.py', '__init__.py', 'utils/parse_data.py'):
            self.write('.rieke-runtime/retinanalysis/src/retinanalysis/' + name, '# availability fixture\n')
        value = self.cli('doctor', code=2)  # Other dependencies remain unavailable.
        self.assertFalse(expected & set(value['missing_prerequisites']))
        with patch.dict(os.environ, {'RETINANALYSIS_DIR': str(self.temp / 'missing-parser')}):
            value = self.cli('doctor', code=2)
        self.assertIn('selected parser source', value['missing_prerequisites'])

    def test_external_parser_does_not_hide_required_local_algorithm_source(self):
        for name in ('config/settings.py', '__init__.py'):
            self.write('.rieke-runtime/retinanalysis/src/retinanalysis/' + name, '# fixture\n')
        self.write('external/src/retinanalysis/utils/parse_data.py', '# external fixture\n')
        with patch.dict(os.environ, {'RETINANALYSIS_DIR': str(self.root / 'external')}):
            value = self.cli('doctor', code=2)
        self.assertIn('checkout-local parser source', value['missing_prerequisites'])
        self.assertNotIn('selected parser source', value['missing_prerequisites'])

    def test_doctor_resolves_relative_parser_from_source_step_directory(self):
        relative = 'parser/src/retinanalysis/utils/parse_data.py'
        self.write(relative, '# source-relative fixture\n')
        command = [sys.executable, '-B', str(self.root / 'tools/verify.py'), 'doctor']
        with patch.dict(os.environ, {'RETINANALYSIS_DIR': 'parser'}):
            value = json.loads(subprocess.run(command, cwd=self.temp, capture_output=True,
                                              text=True, check=False).stdout)
            self.assertNotIn('selected parser source', value['missing_prerequisites'])
            (self.root / relative).unlink()
            caller_file = self.temp / relative
            caller_file.parent.mkdir(parents=True)
            caller_file.write_text('# caller-relative decoy\n')
            value = json.loads(subprocess.run(command, cwd=self.temp, capture_output=True,
                                              text=True, check=False).stdout)
        self.assertIn('selected parser source', value['missing_prerequisites'])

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
                row = verify.execute(name, [sys.executable, '-B', '-c', text], self.root, output, test_kind='python')
                self.assertEqual(row['exit_code'], 0)
                self.assertEqual(row['status'], 'blocked')

    def test_unittest_expected_failure_and_missing_summary_are_not_successes(self):
        scripts = {
            'expected': 'import unittest\nclass T(unittest.TestCase):\n @unittest.expectedFailure\n def test_case(self): self.assertEqual(1, 2)\nunittest.main()',
            'missing': 'print("OK")',
            'passing': 'import unittest\nclass T(unittest.TestCase):\n def test_case(self): self.assertEqual(1, 1)\nunittest.main()',
        }
        for name, script in scripts.items():
            with self.subTest(name=name):
                output = self.temp / name
                output.mkdir()
                row = verify.execute(name, [sys.executable, '-B', '-c', script], self.root, output, test_kind='python')
                self.assertEqual(row['exit_code'], 0)
                self.assertEqual(row['status'], 'passed' if name == 'passing' else 'blocked')
                if name == 'expected':
                    self.assertEqual(row['test_summary']['counts']['expected failures'], 1)

    def test_real_node_todo_skip_failure_and_cancelled_cases_are_not_successes(self):
        prefix = "import test from 'node:test'; import assert from 'node:assert/strict'; "
        scripts = {
            'todo': "test('todo', {todo:true}, () => assert.equal(1,2));",
            'skipped': "test('skip', {skip:true}, () => assert.fail());",
            'failed': "test('fail', () => assert.equal(1,2));",
            'cancelled': "const controller=new AbortController(); controller.abort(); test('cancel', {signal:controller.signal}, () => {});",
            'passing': "test('pass', () => assert.equal(1,1));",
            'missing': "console.log('done');",
        }
        for name, script in scripts.items():
            with self.subTest(name=name):
                output = self.temp / ('node-' + name)
                output.mkdir()
                row = verify.execute(name, ['node', '--test-reporter=tap', '--input-type=module',
                    '--eval', prefix + script], self.root, output, test_kind='node', timeout=5)
                if name == 'passing':
                    self.assertEqual(row['status'], 'passed')
                    self.assertEqual(row['test_summary']['counts']['pass'], 1)
                else:
                    self.assertNotEqual(row['status'], 'passed')
                if name == 'todo':
                    self.assertEqual(row['exit_code'], 0)
                    self.assertEqual(row['test_summary']['counts']['todo'], 1)

    def test_hidden_node_reporter_is_rejected_and_not_treated_as_a_complete_test_run(self):
        script = "import test from 'node:test'; test('skip', {skip:true}, () => {});"
        output = self.temp / 'dot'
        output.mkdir()
        row = verify.execute('dot', ['node', '--test-reporter=dot', '--input-type=module', '--eval', script],
                             self.root, output, test_kind='node')
        self.assertEqual(row['exit_code'], 0)
        self.assertEqual(row['status'], 'blocked')
        inherited = self.temp / 'inherited'
        inherited.mkdir()
        with patch.dict(os.environ, {'NODE_OPTIONS': '--test-reporter=dot'}):
            with self.assertRaisesRegex(ValueError, 'NODE_OPTIONS'):
                verify.execute('inherited', ['node', '--input-type=module', '--eval', script],
                               self.root, inherited, test_kind='node')
            value = self.cli('run', '--base', self.base, '--profile', 'source',
                             '--output', str(self.temp / 'inherited-run'), code=1)
        self.assertEqual(value['status'], 'failed')
        receipt = json.loads((self.temp / 'inherited-run/receipt.json').read_text())
        self.assertEqual(receipt['status'], 'failed')
        self.assertEqual(receipt['qualification'], 'none')

    def test_guard_wrapped_expected_failure_is_not_hidden_by_guard_success(self):
        self.write('python/tests/test_policy.py', 'import unittest\nclass T(unittest.TestCase):\n @unittest.expectedFailure\n def test_case(self): self.assertEqual(1, 2)\n')
        self.commit()
        output = self.temp / 'guard-tests'
        output.mkdir()
        row = verify.execute('python-contracts', [sys.executable, '-B', 'tools/architecture_guard.py',
            'test', '--base', self.base, '--language', 'python'], self.root, output, test_kind='guard-python')
        self.assertEqual(row['exit_code'], 0)
        self.assertEqual(row['status'], 'blocked')
        self.assertEqual(row['test_summary']['counts']['expected failures'], 1)

    def test_each_child_uses_fresh_preferences_instead_of_ambient_author_state(self):
        ambient = self.temp / 'ambient'
        ambient.mkdir()
        original = ambient / 'annotation-author.json'
        original.write_text('ambient preference must not be read or written')
        script = ('from disco.decisions.author_preferences import selected_author, preference_path; '
                  'assert selected_author() is None; preference_path().write_text("owned test state")')
        output = self.temp / 'isolated-preferences'
        output.mkdir()
        rows = []
        with patch.dict(os.environ, {'RIEKE_PREFERENCES_DIR': str(ambient)}):
            for name in ('first', 'second'):
                row = verify.execute(name, [sys.executable, '-B', '-c', script], ROOT, output)
                self.assertEqual(row['status'], 'passed')
                rows.append(row)
        self.assertEqual(original.read_text(), 'ambient preference must not be read or written')
        self.assertNotEqual(rows[0]['preferences_directory'], rows[1]['preferences_directory'])
        for row in rows:
            self.assertTrue(Path(row['preferences_directory']).is_relative_to(output))

    def test_group_exit_between_probe_and_signal_is_reaped_and_confirmed(self):
        child = subprocess.Popen([sys.executable, '-B', '-c', 'pass'], start_new_session=True)
        self.assertEqual(child.wait(timeout=5), 0)
        original = verify.group_alive
        observations = iter([True])
        def stale_first_probe(group):
            try:
                return next(observations)
            except StopIteration:
                return original(group)
        with patch.object(verify, 'group_alive', side_effect=stale_first_probe):
            self.assertTrue(verify.stop_source_group(child))
        self.assertFalse(original(child.pid))

    def test_timeout_reaps_before_probing_and_never_seals_on_permission_denial(self):
        for permanent in (False, True):
            with self.subTest(permanent=permanent):
                output = self.temp / f'probe-denied-{permanent}'
                output.mkdir()
                events = []
                def signal_group(pid, sig):
                    self.assertEqual(pid, 123)
                    if sig:
                        events.append(sig)
                    elif events:
                        events.append('probe')
                        if permanent or 'reaped' not in events:
                            raise PermissionError('cannot inspect group')
                        raise ProcessLookupError('group exited')

                def wait(timeout):
                    if not events:
                        raise subprocess.TimeoutExpired('owned', timeout)
                    self.assertGreaterEqual(timeout, 0)
                    self.assertLessEqual(timeout, 1)
                    events.append('reaped')
                    return -signal.SIGTERM

                with patch.object(verify.subprocess, 'Popen') as spawn, patch.object(
                        verify.os, 'killpg', side_effect=signal_group):
                    spawn.return_value.pid = 123
                    spawn.return_value.wait.side_effect = wait
                    row = verify.execute('owned', ['owned'], self.root, output)
                self.assertEqual(events, [signal.SIGTERM, 'reaped', 'probe'])
                self.assertEqual(row['status'], 'failed')
                if permanent:
                    self.assertEqual(row['cleanup'], 'unconfirmed')
                    self.assertTrue(row['log_unsealed'])
                    self.assertNotIn('log_sha256', row)
                else:
                    self.assertEqual(row['cleanup'], 'process-group-exited')
                    self.assertEqual(row['log_sha256'], hashlib.sha256(b'').hexdigest())

    def test_reaped_leader_does_not_hide_an_owned_group_member_ignoring_term(self):
        # Both children belong to this test so it can reap the survivor itself.
        command = [sys.executable, '-B', '-c', 'import time; time.sleep(10)']
        leader = subprocess.Popen(command, process_group=0)
        def finish(child):
            if child.poll() is None:
                child.kill()
            child.wait(timeout=5)
        self.addCleanup(finish, leader)
        ready = self.temp / 'ignoring-term'
        script = ('import pathlib, signal, sys, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); '
                  'pathlib.Path(sys.argv[1]).touch(); time.sleep(10)')
        survivor = subprocess.Popen([*command[:3], script, str(ready)], process_group=leader.pid)
        self.addCleanup(finish, survivor)
        deadline = time.monotonic() + 5
        while not ready.exists() and time.monotonic() < deadline:
            time.sleep(.01)
        self.assertTrue(ready.exists())
        signal_group = os.killpg
        def send(group, sig):
            self.assertEqual(group, leader.pid)
            signal_group(group, sig)
            if sig == signal.SIGKILL:
                self.assertEqual(survivor.wait(timeout=1), -signal.SIGKILL)
        with patch.object(verify.os, 'killpg', side_effect=send):
            self.assertTrue(verify.stop_source_group(leader))
        self.assertEqual(leader.returncode, -signal.SIGTERM)
        self.assertEqual(survivor.returncode, -signal.SIGKILL)
        self.assertFalse(verify.group_alive(leader.pid))

    def test_real_timeout_cannot_erase_partial_output_or_claim_cleanup(self):
        output = self.temp / 'timeout'
        output.mkdir()
        row = verify.execute('timeout', [sys.executable, '-B', '-u', '-c',
            'import time; print("started"); time.sleep(5)'], self.root, output, timeout=.1)
        self.assertEqual(row['status'], 'failed')
        self.assertEqual(row['cleanup'], 'process-group-exited')
        self.assertIn('started', (output / row['log']).read_text())

    def test_timeout_stops_owned_descendant_before_sealing_a_log(self):
        output = self.temp / 'descendant-timeout'
        output.mkdir()
        delayed = 'import time; time.sleep(.4); print("LATE CHILD OUTPUT", flush=True)'
        parent = ('import subprocess,sys,time; subprocess.Popen([sys.executable,"-B","-c",'
                  + repr(delayed) + ']); print("parent started",flush=True); time.sleep(5)')
        row = verify.execute('descendant', [sys.executable, '-B', '-u', '-c', parent],
                             self.root, output, timeout=.15)
        captured = (output / row['log']).read_bytes()
        time.sleep(.5)
        self.assertEqual((output / row['log']).read_bytes(), captured)
        self.assertNotIn(b'LATE CHILD OUTPUT', captured)
        self.assertEqual(row['status'], 'failed')
        if row['cleanup'] == 'unconfirmed':
            self.assertNotIn('log_sha256', row)
        else:
            self.assertEqual(row['log_sha256'], hashlib.sha256(captured).hexdigest())

    def test_zero_exit_with_a_live_descendant_is_failed_before_log_sealing(self):
        output = self.temp / 'descendant-normal-exit'
        output.mkdir()
        delayed = 'import time; time.sleep(.4); print("LATE CHILD OUTPUT", flush=True)'
        parent = ('import subprocess,sys; subprocess.Popen([sys.executable,"-B","-c",'
                  + repr(delayed) + ']); print("parent finished",flush=True)')
        row = verify.execute('descendant', [sys.executable, '-B', '-u', '-c', parent], self.root, output)
        captured = (output / row['log']).read_bytes()
        time.sleep(.5)
        self.assertEqual(row['exit_code'], 0)
        self.assertEqual(row['status'], 'failed')
        self.assertEqual((output / row['log']).read_bytes(), captured)
        self.assertNotIn(b'LATE CHILD OUTPUT', captured)
        if 'log_sha256' in row:
            self.assertEqual(row['log_sha256'], hashlib.sha256(captured).hexdigest())

    def test_unconfirmed_group_exit_does_not_seal_even_a_zero_exit_log(self):
        output = self.temp / 'unconfirmed-exit'
        output.mkdir()
        with patch.object(verify, 'group_alive', return_value=True), patch.object(verify, 'stop_source_group', return_value=False):
            row = verify.execute('unconfirmed', [sys.executable, '-B', '-c', 'print("partial")'], self.root, output)
        self.assertEqual(row['status'], 'failed')
        self.assertEqual(row['cleanup'], 'unconfirmed')
        self.assertNotIn('log_sha256', row)
        self.assertTrue(row['log_unsealed'])

    def test_existing_core_comparator_rejects_a_forged_pass_receipt(self):
        baseline, candidate = self.temp / 'baseline.json', self.temp / 'candidate.json'
        baseline.write_text(json.dumps({'format': 'rieke-core-benchmark', 'status': 'passed'}))
        candidate.write_bytes(baseline.read_bytes())
        output = self.temp / 'comparison'
        result = self.cli('compare', '--kind', 'core', '--baseline', str(baseline),
                          '--candidate', str(candidate), '--output', str(output), code=1)
        self.assertEqual(result['status'], 'failed')
        self.assertEqual(result['qualification'], 'none')
        self.assertFalse(json.loads((output / 'comparison.json').read_text())['comparable'])

    def test_interrupted_comparison_keeps_failed_receipt_provenance_and_partial_logs(self):
        baseline, candidate = self.temp / 'baseline.json', self.temp / 'candidate.json'
        baseline.write_text('{}')
        candidate.write_text('{}')
        for error in (PermissionError('cannot finish comparison'), KeyboardInterrupt()):
            with self.subTest(error=type(error).__name__):
                output = self.temp / ('comparison-' + type(error).__name__)
                def interrupted(*args, **kwargs):
                    (output / 'compare-core.log').write_text('partial comparison output\n')
                    raise error
                with patch.object(verify, 'ROOT', self.root), patch.object(verify, 'execute', side_effect=interrupted):
                    with self.assertRaises(type(error)):
                        verify.compare(self.root, 'core', baseline, candidate, output)
                receipt = json.loads((output / 'receipt.json').read_text())
                self.assertEqual(receipt['status'], 'failed')
                self.assertEqual(receipt['qualification'], 'none')
                self.assertEqual(receipt['source']['head'], self.head)
                self.assertEqual(receipt['input_sha256']['baseline'], hashlib.sha256(baseline.read_bytes()).hexdigest())
                self.assertEqual(receipt['check']['cleanup'], 'unconfirmed')
                self.assertEqual((output / 'compare-core.log').read_text(), 'partial comparison output\n')
                self.assertIn('compare-core.log', receipt['unsealed_artifacts'])
                self.assertNotIn('compare-core.log', receipt['artifacts'])

    def test_doctor_does_not_modify_checkout_or_claim_environment_qualification(self):
        before = self.git('status', '--porcelain')
        value = self.cli('doctor', code=2)
        self.assertEqual(value['qualification'], 'none')
        self.assertIn('workspace-app/node_modules', value['missing_prerequisites'])
        self.assertIn('tools/epoch-types/node_modules/typescript/lib/typescript.js', value['missing_prerequisites'])
        self.assertEqual(self.git('status', '--porcelain'), before)


if __name__ == '__main__':
    unittest.main()

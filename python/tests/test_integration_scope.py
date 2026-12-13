import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from tools import integration_incidents as inbox
from tools.integration_scope import select, verify_release_pages

ROOT = Path(__file__).resolve().parents[2]


class IntegrationPlanContextTests(unittest.TestCase):
    def setUp(self):
        self.temp = Path(tempfile.mkdtemp(prefix='disco-ci-plan-context-')).resolve()
        self.addCleanup(self.cleanup)
        self.root = self.temp / 'source'
        self.root.mkdir()
        self.git('init', '-q')
        self.git('config', 'user.name', 'CI plan fixture')
        self.git('config', 'user.email', 'fixture@example.invalid')
        (self.root / 'README.md').write_text('base\n')
        self.git('add', '.'); self.git('commit', '-qm', 'base')
        self.base = self.git('rev-parse', 'HEAD')
        (self.root / 'README.md').write_text('PR change\n')
        self.git('commit', '-qam', 'PR head')
        self.head = self.git('rev-parse', 'HEAD')
        self.merge = self.git('commit-tree', 'HEAD^{tree}', '-p', self.base, '-p', self.head, '-m', 'tested PR merge')
        self.git('checkout', '-q', self.merge)
        self.event = {'repository': {'full_name': 'example/Disco'},
                      'pull_request': {'number': 7, 'base': {'sha': self.base}, 'head': {'sha': self.head}}}
        self.env = {**os.environ, 'GITHUB_REPOSITORY': 'example/Disco',
                    'GITHUB_WORKFLOW_REF': 'example/Disco/.github/workflows/integration.yml@refs/pull/7/merge',
                    'GITHUB_EVENT_NAME': 'pull_request', 'GITHUB_REF': 'refs/pull/7/merge',
                    'GITHUB_SHA': self.merge, 'GITHUB_RUN_ID': '701', 'GITHUB_RUN_ATTEMPT': '2',
                    'GITHUB_EVENT_PATH': str(self.temp / 'event.json')}
        self.counter = 0

    def git(self, *args):
        return subprocess.check_output(['git', '-c', 'core.hooksPath=/dev/null', *args], cwd=self.root,
                                       text=True, stderr=subprocess.DEVNULL).strip()

    def cleanup(self):
        worktrees = [Path(row.removeprefix('worktree ')).resolve() for row in
                     self.git('worktree', 'list', '--porcelain').splitlines() if row.startswith('worktree ')]
        self.assertEqual(worktrees, [self.root], 'Unexpected dependent worktree; retain ' + str(self.temp))
        shutil.rmtree(self.temp)

    def cli(self, consumer='workspace-ci.yml', *, base=None, bindings=True, code=0, extra=()):
        self.counter += 1
        output = self.temp / ('output-' + str(self.counter))
        Path(self.env['GITHUB_EVENT_PATH']).write_text(json.dumps(self.event))
        command = [sys.executable, '-B', str(ROOT / 'tools/integration_scope.py'), '--consumer', consumer,
                   '--base', self.base if base is None else base, '--github-output', str(output)]
        if bindings:
            command += ['--plan-sha256', 'c' * 64, '--plan-run-id', '701', '--plan-run-attempt', '2']
        result = subprocess.run(command + list(extra), cwd=self.root, env=self.env,
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, code, result.stdout + result.stderr)
        value = json.loads(result.stdout)
        outputs = dict(line.split('=', 1) for line in output.read_text().splitlines()) if output.exists() else {}
        return value, outputs

    def test_integration_consumers_bind_the_tested_merge_and_current_attempt(self):
        for consumer in ('workspace-ci.yml', 'everyday-million.yml'):
            with self.subTest(consumer=consumer):
                value, outputs = self.cli(consumer)
                self.assertTrue(value['plan_required'])
                self.assertEqual(value['head'], self.merge)
                self.assertNotEqual(value['head'], self.head)
                self.assertEqual(outputs['plan_artifact'], 'disco-verification-plan-701-2')
                self.assertEqual(outputs['plan_sha256'], 'c' * 64)
                self.assertEqual(outputs['base'], self.base)
                self.assertEqual(outputs['plan_required'], 'true')

    def test_partial_rerun_old_scope_outputs_require_a_full_rerun(self):
        value, outputs = self.cli(extra=('--plan-run-attempt', '1'), code=1)
        self.assertIn('earlier attempt; rerun all jobs', value['error'])
        self.assertEqual(outputs, {})
        value, outputs = self.cli(extra=('--plan-run-attempt', '3'), code=1)
        self.assertIn('future', value['error'])
        self.assertEqual(outputs, {})

    def test_missing_partial_or_wrong_bindings_cannot_choose_standalone_mode(self):
        variants = [(), ('--plan-sha256', 'c' * 64),
                    ('--plan-sha256', 'c' * 64, '--plan-run-id', '701'),
                    ('--plan-sha256', 'c' * 64, '--plan-run-id', '700', '--plan-run-attempt', '2'),
                    ('--plan-sha256', 'bad', '--plan-run-id', '701', '--plan-run-attempt', '2'),
                    ('--plan-sha256', 'c' * 64, '--plan-run-id', '701', '--plan-run-attempt', '02')]
        for extra in variants:
            with self.subTest(extra=extra):
                value, outputs = self.cli(bindings=False, extra=extra, code=1)
                self.assertEqual(value['status'], 'failed')
                self.assertEqual(outputs, {})
        self.env['GITHUB_WORKFLOW_REF'] = 'example/Disco/.github/workflows/unrelated.yml@refs/heads/main'
        value, _ = self.cli(bindings=False, code=1)
        self.assertIn('integration.yml caller', value['error'])

    def test_fresh_integration_rejects_unbound_or_mismatched_source_identity(self):
        unrelated = self.git('commit-tree', 'HEAD^{tree}', '-m', 'unrelated history')
        for base in ('', '0' * 40, self.base[:8], 'HEAD~1', unrelated, self.head):
            with self.subTest(base=base):
                value, outputs = self.cli(base=base, code=1)
                self.assertEqual(value['status'], 'failed')
                self.assertEqual(outputs, {})
        original = self.event['pull_request']['head']['sha']
        self.event['pull_request']['head']['sha'] = self.base
        self.cli(code=1)
        self.event['pull_request']['head']['sha'] = original
        self.env['GITHUB_SHA'] = self.head
        self.cli(code=1)
        self.env['GITHUB_SHA'] = self.merge
        (self.root / 'README.md').write_text('dirty checkout\n')
        self.cli(code=1)

    def test_direct_standalone_workflows_keep_their_unbound_and_full_check_path(self):
        self.event = {'repository': {'full_name': 'example/Disco'}}
        for consumer, kind in (('workspace-ci.yml', 'push'), ('workspace-ci.yml', 'workflow_dispatch'),
                               ('everyday-million.yml', 'workflow_dispatch')):
            with self.subTest(consumer=consumer, kind=kind):
                self.env.update(GITHUB_WORKFLOW_REF=f'example/Disco/.github/workflows/{consumer}@refs/heads/main',
                                GITHUB_EVENT_NAME=kind, GITHUB_REF='refs/heads/main')
                value, outputs = self.cli(consumer, base='', bindings=False)
                self.assertFalse(value['plan_required'])
                self.assertEqual(outputs['plan_required'], 'false')
                self.assertNotIn('plan_artifact', outputs)
                self.cli(consumer, bindings=True, code=1)

    def test_manual_integration_keeps_staged_release_page_authorization(self):
        self.git('checkout', '-q', self.head)
        self.env.update(GITHUB_EVENT_NAME='workflow_dispatch', GITHUB_SHA=self.head,
                        GITHUB_REF='refs/heads/disco-release-pages-ci/' + self.head)
        self.event = {'repository': {'full_name': 'example/Disco'}, 'inputs': {'base_sha': self.base}}
        value, outputs = self.cli('integration.yml', bindings=False)
        self.assertTrue(value['plan_required'])
        self.assertEqual(outputs['plan_run_attempt'], '2')
        self.cli()  # Called source retains integration identity despite workflow_dispatch.
        self.cli(bindings=False, code=1)
        original = self.env['GITHUB_REF']
        self.env['GITHUB_REF'] = 'refs/heads/main'
        self.cli('integration.yml', bindings=False, code=1)
        self.env['GITHUB_REF'] = original
        (self.root / 'code.py').write_text('print("not a release-page dispatch")\n')
        self.git('add', '.'); self.git('commit', '-qm', 'code change')
        changed = self.git('rev-parse', 'HEAD')
        self.env.update(GITHUB_SHA=changed, GITHUB_REF='refs/heads/disco-release-pages-ci/' + changed)
        self.event['inputs']['base_sha'] = self.head
        self.cli('integration.yml', base=self.head, bindings=False, code=1)

    def test_fresh_push_producer_binds_event_before_and_after(self):
        self.env.update(GITHUB_EVENT_NAME='push', GITHUB_REF='refs/heads/main')
        self.event = {'repository': {'full_name': 'example/Disco'}, 'before': self.base,
                      'after': self.merge, 'ref': 'refs/heads/main'}
        value, outputs = self.cli('integration.yml', bindings=False)
        self.assertEqual(value['head'], self.merge)
        self.assertEqual(outputs['plan_artifact'], 'disco-verification-plan-701-2')
        self.event['after'] = self.head
        self.cli('integration.yml', bindings=False, code=1)


class IntegrationScopeTests(unittest.TestCase):
    def test_reusable_workflows_cannot_skip_shared_plan_binding_with_empty_inputs(self):
        import yaml
        integration = yaml.load((ROOT / '.github/workflows/integration.yml').read_text(), Loader=yaml.BaseLoader)
        for name, job, base_field, selection_job in (
                ('workspace-ci.yml', 'source', 'base_sha', 'architecture'),
                ('everyday-million.yml', 'performance', 'baseline_sha', 'scope')):
            with self.subTest(workflow=name):
                workflow = yaml.load((ROOT / '.github/workflows' / name).read_text(), Loader=yaml.BaseLoader)
                called = workflow['on']['workflow_call']
                for field in (base_field, 'plan_sha256', 'plan_run_id', 'plan_run_attempt'):
                    self.assertEqual(called['inputs'][field]['required'], 'true')
                    self.assertNotIn('default', called['inputs'][field])
                    expected = 'base' if field == base_field else field
                    self.assertEqual(integration['jobs'][job]['with'][field], '${{ needs.scope.outputs.' + expected + ' }}')
                for field in ('plan_validated', 'plan_sha256'):
                    self.assertEqual(called['outputs'][field]['value'], '${{ jobs.' + selection_job + '.outputs.' + field + ' }}')
                steps = workflow['jobs'][selection_job]['steps']
                context = next(step for step in steps if step.get('id') == 'context')
                self.assertNotIn('if', context)
                self.assertIn('--consumer ' + name, context['run'])
                download = next(step for step in steps if step.get('uses', '').startswith('actions/download-artifact@'))
                self.assertEqual(download['if'], "steps.context.outputs.plan_required == 'true'")
                self.assertEqual(download['with']['name'], '${{ steps.context.outputs.plan_artifact }}')
                selected = next(step for step in steps if step.get('id') == 'plan')
                self.assertIn('verify.py validate-plan', selected['run'])
                self.assertIn('"$PLAN_REQUIRED" = true', selected['run'])
                self.assertIn('--github-output "$GITHUB_OUTPUT"', selected['run'])

    def test_verdict_requires_both_consumers_to_validate_the_current_attempt_plan(self):
        import copy
        import yaml
        workflow = yaml.load((ROOT / '.github/workflows/integration.yml').read_text(), Loader=yaml.BaseLoader)
        script = workflow['jobs']['verdict']['steps'][0]['run'].split("python3 - <<'PY'\n", 1)[1].rsplit('\nPY', 1)[0]
        outputs = {'reused': 'false', 'native': 'false', 'install': 'false', 'pages': 'false',
                   'plan_validated': 'true', 'plan_sha256': 'c' * 64, 'plan_run_id': '701', 'plan_run_attempt': '2'}
        jobs = {'scope': {'result': 'success', 'outputs': outputs}}
        for name in ('source', 'performance'):
            jobs[name] = {'result': 'success', 'outputs': {'plan_validated': 'true', 'plan_sha256': 'c' * 64}}
        for name in ('native', 'install', 'pages'):
            jobs[name] = {'result': 'skipped'}
        variants = {
            'valid': lambda value: None,
            'wrong-source-digest': lambda value: value['source']['outputs'].update(plan_sha256='d' * 64),
            'missing-performance-validation': lambda value: value['performance'].update(outputs={}),
            'old-scope-attempt': lambda value: value['scope']['outputs'].update(plan_run_attempt='1'),
            'future-scope-attempt': lambda value: value['scope']['outputs'].update(plan_run_attempt='3'),
            'skipped-required-source': lambda value: value['source'].update(result='skipped'),
        }
        def reused(value):
            value['scope']['outputs'] = {'reused': 'true', 'run_url': 'https://example.invalid/pr-proof'}
            for name in ('source', 'performance'):
                value[name] = {'result': 'skipped', 'outputs': {}}
        variants['exact-tree-reused'] = reused
        with tempfile.TemporaryDirectory(prefix='disco-ci-verdict-') as directory:
            for name, mutate in variants.items():
                with self.subTest(case=name):
                    observed = copy.deepcopy(jobs); mutate(observed)
                    result = subprocess.run([sys.executable, '-B', '-c', script], capture_output=True, text=True,
                        env={**os.environ, 'RESULTS': json.dumps(observed), 'GITHUB_RUN_ID': '701', 'GITHUB_RUN_ATTEMPT': '2',
                             'GITHUB_STEP_SUMMARY': str(Path(directory) / (name + '.md'))})
                    self.assertEqual(result.returncode, 0 if name in ('valid', 'exact-tree-reused') else 1, result.stdout + result.stderr)

    def test_exact_tree_reuse_skips_new_plan_production_and_consumption(self):
        import yaml
        workflow = yaml.load((ROOT / '.github/workflows/integration.yml').read_text(), Loader=yaml.BaseLoader)
        steps = workflow['jobs']['scope']['steps']
        for step_id in ('context', 'plan'):
            step = next(row for row in steps if row.get('id') == step_id)
            self.assertEqual(step['if'], "steps.proof.outputs.reused == 'false'")
        artifact = next(row for row in steps if row.get('uses', '').startswith('actions/upload-artifact@'))
        self.assertEqual(artifact['if'], "always() && steps.proof.outputs.reused == 'false'")
        self.assertEqual(artifact['with']['name'], 'disco-verification-plan-${{ github.run_id }}-${{ github.run_attempt }}')
        for name in ('source', 'performance'):
            self.assertEqual(workflow['jobs'][name]['if'], "needs.scope.outputs.reused == 'false'")
        self.assertEqual(workflow['jobs']['verdict']['if'], 'always()')

    def test_stacked_pull_requests_receive_the_existing_integration_workflow(self):
        import yaml
        root = Path(__file__).resolve().parents[2]
        workflow = yaml.load((root / '.github/workflows/integration.yml').read_text(),
                             Loader=yaml.BaseLoader)
        events = workflow['on']
        self.assertIn('pull_request', events)
        request = events['pull_request'] or {}
        self.assertIsInstance(request, dict)
        self.assertFalse({'branches', 'branches-ignore', 'paths', 'paths-ignore'} & request.keys(),
                         'Dependent PRs and unknown changed paths must not disappear from integration')
        self.assertNotIn('pull_request_target', events)
        self.assertEqual(workflow['permissions'], {'contents': 'read'})

    def test_selects_user_workflows(self):
        self.assertEqual(select(['docs/dev/note.md']), dict(native=False, install=False, pages=False))
        self.assertEqual(select(['tools/desktop_release_pages.py']), dict(native=False, install=False, pages=True))
        self.assertTrue(select(['desktop/close/quit-coordinator.cjs'])['native'])
        self.assertFalse(select(['desktop/close/tests/quit-coordinator.test.cjs'])['native'])
        self.assertTrue(select(['tools/desktop_build_runtime.py'])['native'])
        self.assertTrue(select(['install.sh'])['install'])
        self.assertTrue(all(select(None).values()))
        self.assertTrue(all(select(['.github/workflows/integration.yml']).values()))

    def test_repair_only_current_completed_failures(self):
        run = dict(head_sha='a' * 40, head_branch='main', event='push', id=8, run_attempt=2,
                   status='completed', conclusion='failure', html_url='https://example.org/run/8',
                   repository={'full_name': inbox.REPOSITORY}, head_repository={'full_name': inbox.REPOSITORY}, path='.github/workflows/integration.yml')
        for changes, blocked in [({}, True), ({'status': 'in_progress'}, False), ({'conclusion': 'success'}, False),
                                 ({'conclusion': 'cancelled'}, False), ({'head_sha': 'b' * 40}, False),
                                 ({'event': 'workflow_dispatch'}, False), ({'head_repository': {'full_name':'other/disco'}}, False)]:
            with self.subTest(changes=changes), patch.object(inbox, 'get', return_value={'workflow_runs':[dict(run, **changes)]}):
                row = inbox.incident('main', 'a' * 40, 'push')
                self.assertEqual(row is not None, blocked)
                if blocked:
                    self.assertEqual(row['attempt'], 2)

    def test_pr_identity_and_superseded_failure(self):
        run = dict(head_sha='a' * 40, head_branch='feature', event='pull_request', id=8,
                   run_attempt=1, status='completed', conclusion='failure', html_url='link',
                   repository={'full_name': inbox.REPOSITORY}, head_repository={'full_name': inbox.REPOSITORY},
                   path='.github/workflows/integration.yml', referenced_workflows=[{'ref':'refs/pull/10/merge'}])
        other_pr = dict(run, id=9, referenced_workflows=[{'ref':'refs/pull/11/merge'}])
        with patch.object(inbox, 'get', return_value={'workflow_runs':[other_pr, run]}):
            self.assertEqual(inbox.incident('feature', run['head_sha'], 'pull_request', 10)['run_id'], 8)
        with patch.object(inbox, 'get', return_value={'workflow_runs':[dict(run, status='in_progress'), run]}):
            self.assertIsNone(inbox.incident('feature', run['head_sha'], 'pull_request', 10))

    def test_release_pages_requires_exact_staged_doc_commit(self):
        base, sha = 'a' * 40, 'b' * 40
        ref = 'refs/heads/disco-release-pages-ci/' + sha
        verify_release_pages(base, ref, sha, [base], ['README.md', 'CHANGELOG.md'])
        for bad_ref, parents, paths in [(ref, [base], ['README.md', 'desktop/main.cjs']),
                                        (ref, ['c' * 40], ['README.md']),
                                        ('refs/heads/main', [base], ['README.md']),
                                        (ref, [base], [])]:
            with self.assertRaises(ValueError):
                verify_release_pages(base, bad_ref, sha, parents, paths)

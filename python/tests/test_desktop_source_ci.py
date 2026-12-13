"""Exact-source publication refuses missing, stale, skipped and failed evidence."""
import contextlib
import copy
import hashlib
import io
import json
import os
from pathlib import Path
import shlex
import sys
import time
import tempfile
import unittest
import zipfile
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'tools'))
import desktop_source_ci as gate
import desktop_test_release as testing
sys.path.pop(0)

SHA = 'a' * 40
REPO = 'maxwellsdm1867/Rieke-OS'
ROOT = Path(__file__).resolve().parents[2]


@contextlib.contextmanager
def github_cli(raw, *, status=0, errors=b'', mode='complete'):
    """Exercise the real pipe/deadline code with an owned executable, never GitHub."""
    with tempfile.TemporaryDirectory(prefix='disco-ci-transport-') as directory:
        root = Path(directory)
        payloads = raw if isinstance(raw, dict) else {'*': raw}
        routes = {}
        for index, (endpoint, payload) in enumerate(payloads.items()):
            target = root / ('body-' + str(index))
            target.write_bytes(payload); routes[endpoint] = str(target)
        (root / 'errors').write_bytes(errors)
        invocation = root / 'invocations.jsonl'
        script = root / 'gh'
        payload = root / 'fake-gh.py'
        payload.write_text(
            'import json,os,sys,time\nfrom pathlib import Path\n' +
            f'with Path({str(invocation)!r}).open("a") as out: out.write(json.dumps({{"pid":os.getpid(),"executable":sys.executable,"args":sys.argv[1:]}})+"\\n")\n' +
            f'routes={routes!r}\nbody=Path(routes.get(sys.argv[-1],routes.get("*","missing"))).read_bytes()\n' +
            'sys.stdout.buffer.write(body);sys.stdout.buffer.flush()\n' +
            f'sys.stderr.buffer.write(Path({str(root / "errors")!r}).read_bytes());sys.stderr.buffer.flush()\n' +
            ('os.close(1);os.close(2)\n' if mode == 'closed-pipes' else '') +
            ('time.sleep(10)\n' if mode != 'complete' else '') +
            f'raise SystemExit({status!r})\n')
        # A kernel shebang cannot quote an interpreter path containing spaces.
        # exec preserves the tracked subprocess PID and forwards every argument.
        script.write_text('#!/bin/sh\nexec ' + shlex.quote(sys.executable) + ' ' +
                          shlex.quote(str(payload)) + ' "$@"\n')
        script.chmod(0o700)
        with patch.dict(os.environ, {'PATH': str(root) + os.pathsep + os.environ.get('PATH', '')}):
            yield invocation


class SourceCITests(unittest.TestCase):
    def setUp(self):
        module_path = patch.object(sys, 'path', [str(ROOT / 'tools'), str(ROOT), *sys.path])
        module_path.start(); self.addCleanup(module_path.stop)
        self.runs = {name: dict(id=index, run_attempt=2, path='.github/workflows/' + name,
            status='completed', conclusion='success', head_sha=SHA) for index, name in
            enumerate(['workspace-ci.yml', 'everyday-million.yml', 'desktop-candidate.yml'], 1)}
        self.plans = {
            'architecture-plan.json': dict(head=SHA, dirty=False, selection='all', source_changed=True),
            'release-plan.json': dict(head=SHA, build_required=True, updater=True, database=False,
                                      packaging=False, full_ui=False)}
        source = dict(commit=SHA, status='')
        self.benchmark = dict(status='passed', source_start=source, source_end=copy.deepcopy(source))
        self.comparison = dict(status='passed', review_required=[], candidate_commit=SHA,
                               candidate_receipt_sha256='c' * 64)
        trace_source = dict(commit=SHA, tree='b' * 40, dirty='', files={'app.py': 'd' * 64})
        from benchmark_workflow import DEPENDENCY_POLICY
        self.trace_candidate = dict(status='passed', dependency_policy=DEPENDENCY_POLICY, source_start=trace_source,
            source_end=copy.deepcopy(trace_source), harness={'fixture': 'same'},
            environment={'browser': 'same'}, dependencies={'lock': 'same'},
            fixture='prepared-geometry-v2', payload_sha256='e' * 64,
            cleanup={'server_closed': True, 'fixture_closed': True},
            samples=[{'exact': {key: True for key in ('all_emitted_point_bytes_match',
                'all_source_indices_match', 'whole_statistics_exact',
                'all_canvas_coordinates_exact', 'prepared_display_context_exact')},
                'cursor': {'all_tile_bytes_exact': True},
                'authority': {'foreground_extraction': {'requested': index + 1,
                    'entry_calls': index + 1, 'default_entry_calls': 0}},
                'total_ms': 30, 'observer': {'dispatch_protocol': 'raf-aligned-click-v1', 'dispatch_requested_at': 0, 'dispatch_frame_timestamp': 16, 'dispatch_wait_ms': 16, 'armed_at': 16, 'intent_at': 16, 'first_raf_at': 32, 'ready_at': 46, 'required_correct_raf_callbacks': 2, 'raf_callbacks': 2},
                'trace': {'first_visible_ms': 20, 'first_raf_ms': 25, 'complete_ms': 30}}
                for index in range(3)])
        self.trace_baseline = copy.deepcopy(self.trace_candidate)
        for key in ('source_start', 'source_end'):
            self.trace_baseline[key]['commit'] = '4de896f2e0b4ea966b5a428c3d2314f93fba935f'
        from benchmark_prepared_geometry import compare, source_binding, PAIRED_ORDER, PAIRED_PROTOCOL
        pair = dict(id='1' * 32, protocol=PAIRED_PROTOCOL, browser_version='pinned', browser_instances={'baseline': 100, 'candidate': 101},
                    sources={role: source_binding(value['source_start']) for role, value in
                             (('baseline', self.trace_baseline), ('candidate', self.trace_candidate))},
                    order=PAIRED_ORDER, completed=[dict(item, execution_index=i) for i, item in enumerate(PAIRED_ORDER)])
        for role, value in (('baseline', self.trace_baseline), ('candidate', self.trace_candidate)):
            value.update(pair=copy.deepcopy(pair), pair_role=role)
            value['environment']['browser'] = dict(click_dispatch_protocol='raf-aligned-click-v1', browser='pinned', sampling_protocol=PAIRED_PROTOCOL, timing_mode='ordinary', browser_launch=dict(distribution='playwright-chromium-headless-shell', playwright_version='1.61.1', executable_override=False))
            for index, row in enumerate(value['samples']):
                row.update(pair_id=pair['id'], protocol=PAIRED_PROTOCOL, source_role=role,
                           sample_index=index, browser_instance=pair['browser_instances'][role], execution_index=PAIRED_ORDER.index(dict(role=role, sample=index)),
                           sample_class='first_trace_after_setup_warm_OS' if index == 0 else 'subsequent_trace_fresh_renderer_warm_OS')
        self.trace_comparison = compare(self.trace_baseline, self.trace_candidate)
        self.jobs = {1: [dict(name=name, conclusion='success') for name in
            ['Adopted architecture contract discovery', 'frontend', 'python',
             'Scoped desktop lifecycle contracts', 'Apple Silicon native project lifecycle and transfer']],
            2: [dict(name=name, conclusion='success') for name in
                ['Backend million query regression', 'Browser million workflow regression',
                 'Actual million metadata query regression', 'macOS foreground trace regression']],
            3: [dict(name=name, conclusion='success') for name in ['build', 'Verify smoke', 'Verify updater']]}
        self.verification = dict(id=4, run_attempt=2, path='.github/workflows/desktop-candidate.yml',
            status='completed', conclusion='success', head_sha='d' * 40)
        self.verification_plan = copy.deepcopy(self.plans['release-plan.json'])
        self.jobs[4] = [dict(name='Verify ' + suite, conclusion='success')
                        for suite in ('smoke', 'updater', 'database', 'packaging', 'ui')]
        self.descriptor = dict(source_commit=SHA, source_dirty=False,
            archive=dict(filename='Disco-0.1.15-arm64.zip', sha256='e' * 64, size=12345))
        self.provenance = {suite: dict(format='rieke-desktop-verification', source_commit=SHA,
            candidate_run_id='3', suite=suite, harness_commit='d' * 40,
            artifacts={'Disco-0.1.15-arm64.zip': dict(sha256='e' * 64, size=12345)})
            for suite in ('smoke', 'updater', 'database', 'packaging', 'ui')}
        self.api_patch = patch.object(gate, 'api', side_effect=self.api)
        self.artifact_patch = patch.object(gate, 'artifact', side_effect=self.artifact)
        self.api_mock = self.api_patch.start(); self.addCleanup(self.api_patch.stop)
        self.artifact_mock = self.artifact_patch.start(); self.addCleanup(self.artifact_patch.stop)

    def api(self, path):
        if '/actions/workflows/' in path:
            name = path.split('/actions/workflows/')[1].split('/')[0]
            self.assertIn('head_sha=' + SHA, path)
            return {'workflow_runs': [self.runs[name]]}
        if '/attempts/' in path:
            identity = int(path.split('/actions/runs/')[1].split('/')[0])
            self.assertIn('/attempts/2/jobs?', path)
            return {'jobs': self.jobs[identity]}
        if path == f'repos/{REPO}/actions/runs/4': return self.verification
        self.assertEqual(path, f'repos/{REPO}/actions/runs/3')
        return self.runs['desktop-candidate.yml']

    def artifact(self, repository, run, name, filename, *, with_digest=False):
        self.assertEqual(repository, REPO)
        if name == 'desktop-release-metadata':
            self.assertEqual(run['id'], 3); self.assertEqual(filename, 'desktop-release.json')
            return self.descriptor
        if name.startswith('desktop-proof-'):
            self.assertEqual(run['id'], 4); self.assertEqual(filename, 'desktop-verification-provenance.json')
            suite = name.removeprefix('desktop-proof-')
            if suite not in self.provenance: raise ValueError('Missing or ambiguous CI artifact: ' + name)
            return self.provenance[suite]
        if run['id'] == 4 and filename == 'release-plan.json': return self.verification_plan
        if filename in self.plans: return self.plans[filename]
        if name.startswith('trace-macos-proof-'):
            self.assertEqual(name, 'trace-macos-proof-2-2')
            return {'baseline/receipt.json': self.trace_baseline,
                    'candidate/receipt.json': self.trace_candidate,
                    'comparison.json': self.trace_comparison}[filename]
        self.assertEqual(name, 'everyday-million-2-2')
        if with_digest: return self.benchmark, 'c' * 64
        return self.comparison if filename.endswith('comparison.json') else self.benchmark

    def check(self):
        return gate.require_source_ci(REPO, SHA, '3')

    def test_full_matching_evidence_passes(self):
        self.assertEqual(self.check(), dict(source_commit=SHA, regression_run=1, million_run=2, candidate_run=3))

    def test_package_import_uses_the_same_trace_gate(self):
        from tools import desktop_source_ci as package_gate
        with patch.object(package_gate, 'api', side_effect=self.api), \
             patch.object(package_gate, 'artifact', side_effect=self.artifact), \
             patch.object(sys, 'path', [path for path in sys.path if path != str(ROOT / 'tools')]):
            result = package_gate.require_source_ci(REPO, SHA, '3')
        self.assertEqual(result, self.check())

    def test_missing_or_wrong_attempt_trace_proof_blocks(self):
        def missing(repository, run, name, filename, **kwargs):
            if name.startswith('trace-macos-proof-'):
                raise ValueError('Missing or ambiguous CI artifact: ' + name)
            return self.artifact(repository, run, name, filename, **kwargs)
        with patch.object(gate, 'artifact', side_effect=missing):
            with self.assertRaisesRegex(ValueError, 'trace-macos-proof-2-2'): self.check()

    def test_trace_source_or_correctness_failure_blocks_publication(self):
        original = copy.deepcopy(self.trace_candidate)
        mutations = [lambda r: r.update(status='failed'),
            lambda r: r['source_start'].update(commit='f' * 40),
            lambda r: (r['source_start'].update(dirty=' M app.py'), r['source_end'].update(dirty=' M app.py')),
            lambda r: r['source_end'].update(tree='f' * 40),
            lambda r: r['samples'].pop(),
            lambda r: r['samples'][0]['authority']['foreground_extraction'].update(default_entry_calls=1),
            lambda r: r.update(environment={'browser': 'different'})]
        for mutation in mutations:
            self.trace_candidate = copy.deepcopy(original); mutation(self.trace_candidate)
            with self.assertRaises(ValueError): self.check()
        self.trace_candidate = original
        self.trace_baseline['source_start']['commit'] = 'f' * 40
        with self.assertRaisesRegex(ValueError, 'pinned baseline'): self.check()

    def test_matching_diagnostic_trace_pair_cannot_publish(self):
        for receipt in (self.trace_baseline, self.trace_candidate):
            receipt['environment']['browser']['timing_mode'] = 'diagnostic'
        with self.assertRaisesRegex(ValueError, 'Diagnostic geometry timing'):
            self.check()

    def test_trace_comparison_is_recomputed_not_trusted(self):
        original = copy.deepcopy(self.trace_comparison)
        for value in ({}, {**original, 'status': 'review_required'},
                      {**original, 'metrics': []}):
            self.trace_comparison = value
            with self.assertRaisesRegex(ValueError, 'foreground trace comparison'): self.check()
        self.trace_comparison = original
        self.trace_candidate['samples'][2]['total_ms'] = 130
        self.trace_candidate['samples'][2]['observer']['ready_at'] = 146
        self.trace_candidate['samples'][2]['trace'] = {
            'first_visible_ms': 120, 'first_raf_ms': 125, 'complete_ms': 130}
        with self.assertRaisesRegex(ValueError, 'foreground trace comparison'): self.check()

    def test_latest_required_run_must_finish_successfully(self):
        for workflow in self.runs:
            for status, conclusion in [('queued', None), ('in_progress', None), ('completed', 'failure'),
                                       ('completed', 'cancelled'), ('completed', 'timed_out'), ('completed', 'skipped')]:
                with self.subTest(workflow=workflow, status=status, conclusion=conclusion):
                    saved = self.runs[workflow].copy()
                    self.runs[workflow].update(status=status, conclusion=conclusion)
                    with self.assertRaises(ValueError): self.check()
                    self.runs[workflow] = saved

    def test_absent_or_wrong_source_run_is_not_a_green_substitute(self):
        with patch.object(gate, 'api', return_value={'workflow_runs': []}):
            with self.assertRaisesRegex(ValueError, 'Missing exact-source'): self.check()
        self.runs['workspace-ci.yml']['head_sha'] = 'b' * 40
        with self.assertRaises(ValueError): self.check()

    def test_pr_merge_docs_plan_or_skipped_native_job_cannot_qualify(self):
        original = self.plans['architecture-plan.json'].copy()
        for key, value in [('head', 'b' * 40), ('dirty', True), ('selection', 'changed'), ('source_changed', False)]:
            self.plans['architecture-plan.json'] = {**original, key: value}
            with self.assertRaisesRegex(ValueError, 'full_checks'): self.check()
        self.plans['architecture-plan.json'] = original
        self.jobs[1][-1]['conclusion'] = 'skipped'
        with self.assertRaisesRegex(ValueError, 'required successful job'): self.check()

    def test_wrong_dirty_changed_or_failed_benchmark_source_blocks(self):
        original = copy.deepcopy(self.benchmark)
        variants = [dict(status='failed'), dict(source_start=dict(commit='b' * 40, status='')),
                    dict(source_start=dict(commit=SHA, status=' M file')),
                    dict(source_end=dict(commit='b' * 40, status=''))]
        for change in variants:
            self.benchmark = {**original, **change}
            with self.assertRaisesRegex(ValueError, 'exact clean publication source'): self.check()

    def test_each_performance_family_and_aggregate_must_succeed_in_this_attempt(self):
        original = copy.deepcopy(self.jobs[2])
        for index, job in enumerate(original):
            for conclusion in (None, 'skipped', 'failure', 'cancelled', 'timed_out', 'neutral'):
                with self.subTest(job=job['name'], conclusion=conclusion):
                    self.jobs[2] = copy.deepcopy(original)
                    self.jobs[2][index]['conclusion'] = conclusion
                    with self.assertRaisesRegex(ValueError, 'required successful job'):
                        self.check()
            for duplicate in (False, True):
                with self.subTest(job=job['name'], duplicate=duplicate):
                    self.jobs[2] = copy.deepcopy(original)
                    if duplicate:
                        self.jobs[2].append(job.copy())
                    else:
                        self.jobs[2].pop(index)
                    with self.assertRaisesRegex(ValueError, 'required successful job'):
                        self.check()
        self.jobs[2] = original
        self.check()

    def test_review_trigger_blocks_even_if_workflow_claims_success(self):
        self.comparison.update(status='review_required', review_required=['selection/total_ms'])
        with self.assertRaisesRegex(ValueError, 'performance comparison'): self.check()

    def test_focused_candidate_or_missing_selected_check_cannot_qualify(self):
        self.jobs[3][0]['conclusion'] = 'skipped'
        with self.assertRaisesRegex(ValueError, 'build'): self.check()
        self.jobs[3][0]['conclusion'] = 'success'
        self.jobs[3].pop()
        with self.assertRaisesRegex(ValueError, 'Verify updater'): self.check()

    def test_each_comparison_must_bind_the_exact_candidate_receipt(self):
        for filename in ('pinned-comparison.json', 'previous-comparison.json',
                         'workflow-pinned-comparison.json', 'workflow-previous-comparison.json'):
            for change in ({'candidate_commit': 'b' * 40}, {'candidate_receipt_sha256': 'd' * 64}):
                with self.subTest(filename=filename, change=change):
                    def changed(repository, run, name, member, **kwargs):
                        result = self.artifact(repository, run, name, member, **kwargs)
                        return {**result, **change} if member == filename else result
                    with patch.object(gate, 'artifact', side_effect=changed):
                        with self.assertRaisesRegex(ValueError, 'exact candidate receipt'): self.check()

    def test_query_comparison_can_bind_source_through_receipt_hash(self):
        def query_schema(repository, run, name, filename, **kwargs):
            result = self.artifact(repository, run, name, filename, **kwargs)
            if filename in ('pinned-comparison.json', 'previous-comparison.json'):
                return {key: value for key, value in result.items() if key != 'candidate_commit'}
            return result
        with patch.object(gate, 'artifact', side_effect=query_schema):
            self.check()

    def test_incomplete_or_wrong_candidate_plan_blocks(self):
        self.plans['release-plan.json']['head'] = 'b' * 40
        with self.assertRaises(ValueError): self.check()
        self.plans['release-plan.json']['head'] = SHA
        del self.plans['release-plan.json']['packaging']
        with self.assertRaises(ValueError): self.check()

    def verify(self):
        return gate.require_source_ci(REPO, SHA, '3', verification_run_id='4')

    def all_suites(self):
        for flag in ('updater', 'database', 'packaging', 'full_ui'):
            self.plans['release-plan.json'][flag] = True
        self.verification_plan = copy.deepcopy(self.plans['release-plan.json'])

    def test_separate_full_verification_can_qualify_failed_original_smoke_only_with_original_build(self):
        self.all_suites()
        self.runs['desktop-candidate.yml']['conclusion'] = 'failure'
        self.jobs[3][1]['conclusion'] = 'failure'
        self.assertEqual(self.verify(), dict(source_commit=SHA, regression_run=1,
            million_run=2, candidate_run=3, verification_run=4))
        with self.assertRaises(ValueError): self.check()

    def test_original_candidate_must_complete_correct_workflow_and_successful_build(self):
        original = copy.deepcopy(self.runs['desktop-candidate.yml'])
        for change in ({'status':'in_progress'}, {'status':'queued'},
                       {'path':'.github/workflows/other.yml'}, {'id':5}):
            self.runs['desktop-candidate.yml'] = {**original, **change}
            with self.assertRaises(ValueError): self.verify()
        self.runs['desktop-candidate.yml'] = original
        for conclusion in ('failure', 'skipped', None, 'cancelled'):
            self.jobs[3][0]['conclusion'] = conclusion
            with self.assertRaisesRegex(ValueError, 'build'): self.verify()

    def test_verification_must_be_separate_completed_successful_exact_workflow_run(self):
        for identity in ('3', '', '0', '-1', '4x'):
            with self.assertRaises(ValueError): gate.require_source_ci(REPO, SHA, '3', identity)
        original = copy.deepcopy(self.verification)
        for change in ({'status':'in_progress'}, {'conclusion':'failure'}, {'conclusion':'cancelled'},
                       {'path':'.github/workflows/workspace-ci.yml'}, {'id':9}, {'head_sha':None},
                       {'head_sha':'short'}):
            self.verification = {**original, **change}
            with self.assertRaises(ValueError): self.verify()
        self.verification = original

    def test_verification_plan_requires_exact_source_flags_and_plan_not_focused_substitution(self):
        original = copy.deepcopy(self.verification_plan)
        for change in ({'head':'f'*40}, {'build_required':False}, {'updater':False},
                       {'updater':1}, {'packaging':None}, {'extra':'not original'}):
            self.verification_plan = {**original, **change}
            with self.assertRaisesRegex(ValueError, 'Verification plan'): self.verify()
        self.verification_plan = original
        self.all_suites()
        self.jobs[4] = [dict(name='Verify smoke', conclusion='success')]
        with self.assertRaisesRegex(ValueError, 'Verify updater'): self.verify()

    def test_extended_explanation_only_is_allowed_when_all_requirements_are_identical(self):
        self.all_suites()
        self.plans['release-plan.json']['risk_reasons'] = {'packaging': ['desktop/main.cjs']}
        self.verification_plan = copy.deepcopy(self.plans['release-plan.json'])
        self.verification_plan['risk_reasons']['extended'] = ['Explicit extended qualification requested']
        self.assertEqual(self.verify()['verification_run'], 4)
        self.assertIn('extended', self.verification_plan['risk_reasons'])
        self.assertNotIn('extended', self.plans['release-plan.json']['risk_reasons'])
        accepted = copy.deepcopy(self.verification_plan)
        for change in ({'head': 'f' * 40}, {'updater': False}, {'updater': 1},
                       {'base': 'f' * 40}, {'extra': 'changed'}):
            self.verification_plan = {**accepted, **change}
            with self.assertRaisesRegex(ValueError, 'Verification plan'): self.verify()
        for reasons in ({'extended': ['Explicit extended qualification requested']},
                        {'packaging': ['changed'], 'extended': ['Explicit extended qualification requested']},
                        {'packaging': ['desktop/main.cjs'], 'extended': ['other explanation']},
                        {'packaging': ['desktop/main.cjs'], 'extended': ['Explicit extended qualification requested'], 'other': []}):
            self.verification_plan = {**accepted, 'risk_reasons': reasons}
            with self.assertRaisesRegex(ValueError, 'Verification plan'): self.verify()
        self.verification_plan = accepted
        self.plans['release-plan.json']['database'] = False
        with self.assertRaisesRegex(ValueError, 'Verification plan'): self.verify()

    def test_each_original_required_verification_suite_and_compact_proof_is_required(self):
        self.all_suites(); original = copy.deepcopy(self.jobs[4])
        for i, job in enumerate(original):
            for conclusion in ('failure', 'skipped', None, 'cancelled'):
                self.jobs[4] = copy.deepcopy(original); self.jobs[4][i]['conclusion'] = conclusion
                with self.assertRaisesRegex(ValueError, 'required successful job'): self.verify()
            for duplicate in (False, True):
                self.jobs[4] = copy.deepcopy(original)
                if duplicate: self.jobs[4].append(job.copy())
                else: self.jobs[4].pop(i)
                with self.assertRaisesRegex(ValueError, 'required successful job'): self.verify()
        self.jobs[4] = original
        for suite in tuple(self.provenance):
            value = self.provenance.pop(suite)
            with self.assertRaisesRegex(ValueError, 'Missing or ambiguous'): self.verify()
            self.provenance[suite] = value

    def test_verification_provenance_binds_source_original_run_suite_harness_and_exact_archive(self):
        original = copy.deepcopy(self.provenance['smoke'])
        changes = [{'format':'other'}, {'source_commit':'f'*40}, {'candidate_run_id':'4'},
                   {'suite':'updater'}, {'harness_commit':SHA}, {'artifacts':{}},
                   {'artifacts':{'other.zip':dict(sha256='e'*64,size=12345)}},
                   {'artifacts':{'Disco-0.1.15-arm64.zip':dict(sha256='f'*64,size=12345)}},
                   {'artifacts':{'Disco-0.1.15-arm64.zip':dict(sha256='e'*64,size=12346)}},
                   {'artifacts':{'Disco-0.1.15-arm64.zip':dict(sha256='e'*64,size=12345.0)}}]
        for change in changes:
            self.provenance['smoke'] = {**original, **change}
            with self.assertRaisesRegex(ValueError, 'Verification provenance'): self.verify()
        self.provenance['smoke'] = original

    def test_original_metadata_and_latest_source_performance_remain_mandatory(self):
        original = copy.deepcopy(self.descriptor)
        for change in ({'source_commit':'f'*40}, {'source_dirty':True}, {'archive':{}},
                       {'archive':dict(filename='../other.zip',sha256='e'*64,size=12345)},
                       {'archive':dict(filename='Disco-0.1.15-arm64.zip',sha256='e'*64,size=True)}):
            self.descriptor = {**original, **change}
            with self.assertRaisesRegex(ValueError, 'Original candidate metadata'): self.verify()
        self.descriptor = original
        self.runs['everyday-million.yml']['status'] = 'in_progress'
        with self.assertRaises(ValueError): self.verify()
        self.runs['everyday-million.yml']['status'] = 'completed'
        self.comparison['status'] = 'failed'
        with self.assertRaisesRegex(ValueError, 'performance comparison'): self.verify()

    def test_immutable_tag_must_resolve_to_qualified_source(self):
        tag = 'desktop-test-v0.1.14'
        with patch.object(gate, 'api', return_value=[]):
            gate.require_tag(REPO, tag, SHA, allow_missing=True)
            with self.assertRaises(ValueError): gate.require_tag(REPO, tag, SHA)
        ref = dict(ref='refs/tags/' + tag, object=dict(type='commit', sha='b' * 40))
        with patch.object(gate, 'api', return_value=[ref]):
            with self.assertRaises(ValueError): gate.require_tag(REPO, tag, SHA)
            ref['object']['sha'] = SHA
            gate.require_tag(REPO, tag, SHA)


class ArtifactProofTests(unittest.TestCase):
    def archive(self, entries=None):
        output = io.BytesIO()
        with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
            for name, raw in entries or [('candidate/receipt.json', b'{ "status" : "passed" }\n')]:
                archive.writestr(name, raw)
        return output.getvalue()

    def ports(self, raw, *, name='proof', declared=None, digest=None, status=0):
        row = {'id': 7, 'name': name, 'expired': False,
               'size_in_bytes': len(raw) if declared is None else declared}
        if digest is not None: row['digest'] = digest
        @contextlib.contextmanager
        def transport():
            with github_cli(raw, status=status) as invocation, patch.object(gate, '_gh_get', wraps=gate._gh_get) as download:
                download.invocation = invocation
                yield download
        return patch.object(gate, 'api', return_value={'artifacts': [row]}), transport()


    def test_digest_binds_original_member_bytes_not_reserialized_json(self):
        raw = b'{ "status" : "passed" }\n'; archive = self.archive()
        api, process = self.ports(archive, digest='sha256:' + hashlib.sha256(archive).hexdigest())
        with api, process:
            parsed, digest = gate.artifact(REPO, {'id': 2}, 'proof', 'candidate/receipt.json', with_digest=True)
        self.assertEqual(parsed, {'status': 'passed'})
        self.assertEqual(digest, hashlib.sha256(raw).hexdigest())
        self.assertNotEqual(digest, hashlib.sha256(json.dumps(parsed).encode()).hexdigest())

    def test_only_exact_diagnostic_family_gets_larger_disk_budget(self):
        self.assertEqual(gate.SMALL_ARCHIVE_LIMIT, 16 * 1024 * 1024)
        self.assertEqual(gate.DIAGNOSTIC_ARCHIVE_LIMIT, 256 * 1024 * 1024)
        self.assertEqual(gate.MEMBER_LIMIT, 8 * 1024 * 1024)
        raw = self.archive()
        for name in ('proof', 'everyday-million-2-1', 'everyday-million-2-2'):
            api, process = self.ports(raw, name=name)
            with api, process as download, patch.object(gate, 'SMALL_ARCHIVE_LIMIT', len(raw) - 1):
                if name == 'everyday-million-2-1':
                    self.assertEqual(gate.artifact(REPO, {'id': 2, 'run_attempt': 1}, name,
                                                  'candidate/receipt.json')['status'], 'passed')
                else:
                    with self.assertRaisesRegex(ValueError, 'transport bound'):
                        gate.artifact(REPO, {'id': 2, 'run_attempt': 1}, name, 'candidate/receipt.json')
                    download.assert_not_called()

    def test_actual_oversize_size_mismatch_digest_and_transport_errors_refuse(self):
        raw = self.archive()
        for options, message in [({'declared': len(raw) - 1}, 'size differs'),
                ({'declared': len(raw) + 1}, 'size differs'),
                ({'digest': 'sha256:' + '0' * 64}, 'digest differs'),
                ({'digest': 'invalid'}, 'Malformed'), ({'status': 1}, 'download failed')]:
            api, process = self.ports(raw, **options)
            with api, process, self.assertRaisesRegex(ValueError, message):
                gate.artifact(REPO, {'id': 2}, 'proof', 'candidate/receipt.json')

    def test_actual_byte_limit_stops_running_download_and_cleans_partial_file(self):
        raw = self.archive()
        api, process = self.ports(raw, declared=1)
        with api, process as download, patch.object(gate, 'SMALL_ARCHIVE_LIMIT', len(raw) - 1):
            with self.assertRaisesRegex(ValueError, 'actual-byte transport bound'):
                with gate._artifact_scope():
                    folder = gate._ARTIFACT_CACHE.get()[0]
                    gate.artifact(REPO, {'id': 2}, 'proof', 'candidate/receipt.json')
            download.assert_called_once()
            process = json.loads(download.invocation.read_text().splitlines()[0])['pid']
            with self.assertRaises(ProcessLookupError): os.kill(process, 0)
            self.assertFalse(folder.exists())
        api, process = self.ports(raw, declared=1)
        with api, process, patch.object(gate, 'SMALL_ARCHIVE_LIMIT', len(raw) - 1):
            with self.assertRaisesRegex(ValueError, 'actual-byte transport bound'):
                gate.artifact(REPO, {'id': 2}, 'proof', 'candidate/receipt.json')

    def test_duplicate_missing_and_oversized_members_refuse_without_extracting(self):
        import warnings
        with warnings.catch_warnings():
            warnings.simplefilter('ignore', UserWarning)
            duplicate = self.archive([('candidate/receipt.json', b'{}'), ('candidate/receipt.json', b'{}')])
        for raw, member, error in [(duplicate, 'candidate/receipt.json', 'duplicate'),
                (self.archive(), 'missing.json', 'Missing'),
                (self.archive([('candidate/receipt.json', b' ' * (gate.MEMBER_LIMIT + 1))]),
                 'candidate/receipt.json', 'metadata bound')]:
            api, process = self.ports(raw)
            with api, process, patch.object(zipfile.ZipFile, 'extract') as extract, \
                 patch.object(zipfile.ZipFile, 'extractall') as extractall:
                with self.assertRaisesRegex(ValueError, error):
                    gate.artifact(REPO, {'id': 2}, 'proof', member)
                extract.assert_not_called(); extractall.assert_not_called()

    def test_cache_is_scoped_and_removed_on_success_or_failure(self):
        raw = self.archive()
        for fail in (False, True):
            api, process = self.ports(raw)
            with api, process as download:
                try:
                    with gate._artifact_scope():
                        folder = gate._ARTIFACT_CACHE.get()[0]
                        for _ in range(2):
                            gate.artifact(REPO, {'id': 2}, 'proof', 'candidate/receipt.json')
                        self.assertEqual(download.call_count, 1)
                        self.assertTrue(folder.exists())
                        if fail: raise ValueError('owned failure')
                except ValueError:
                    if not fail: raise
                self.assertFalse(folder.exists())
                self.assertIsNone(gate._ARTIFACT_CACHE.get())
            api, process = self.ports(raw)
            with api, process as fresh:
                gate.artifact(REPO, {'id': 2}, 'proof', 'candidate/receipt.json')
                fresh.assert_called_once()


class EvidenceTransportTests(unittest.TestCase):
    endpoint = f'repos/{REPO}/actions/runs/701'

    def test_fake_gh_executes_exact_interpreter_with_spaces_and_quotes(self):
        original_python = sys.executable
        raw = b'{ "id": 701 }\n'
        with tempfile.TemporaryDirectory(prefix='disco-ci-interpreter-') as directory:
            for name in ('Rieke Client', 'Rieke Client\'s "quoted" path'):
                with self.subTest(path=name):
                    parent = Path(directory).resolve() / name
                    parent.mkdir()
                    interpreter = parent / 'python'
                    interpreter.symlink_to(original_python)
                    processes = []
                    popen = gate.subprocess.Popen
                    def start(*args, **kwargs):
                        process = popen(*args, **kwargs)
                        processes.append(process)
                        return process
                    with patch.object(sys, 'executable', str(interpreter)), \
                            patch.object(tempfile, 'tempdir', str(parent)), github_cli(raw) as invocation, \
                            patch.dict(os.environ, {'PATH': str(invocation.parent)}), \
                            patch.object(gate.subprocess, 'Popen', side_effect=start):
                        output = io.BytesIO()
                        self.assertEqual(gate._gh_get(self.endpoint, output, limit=1024, timeout=5),
                                         (len(raw), hashlib.sha256(raw).hexdigest()))
                        self.assertEqual(output.getvalue(), raw)
                        call = json.loads(invocation.read_text())
                        self.assertEqual(call['executable'], str(interpreter))
                        self.assertEqual(call['args'], ['api', '--hostname', 'github.com', '--method', 'GET', self.endpoint])
                        self.assertEqual(len(processes), 1)
                        self.assertEqual(call['pid'], processes[0].pid, 'Shell must exec, not leave an untracked child')
                        self.assertEqual(processes[0].returncode, 0)
                        with self.assertRaises(ProcessLookupError): os.kill(call['pid'], 0)
                    self.assertFalse(invocation.parent.exists())

    def test_real_gh_shape_uses_only_explicit_github_get_and_original_json(self):
        with github_cli(b'{ "id": 701 }\n') as invocation:
            self.assertEqual(gate.api(self.endpoint), {'id': 701})
            call = json.loads(invocation.read_text())
            self.assertEqual(call['args'], ['api', '--hostname', 'github.com', '--method', 'GET', self.endpoint])
            with self.assertRaises(ProcessLookupError): os.kill(call['pid'], 0)

    def test_api_refuses_ambiguous_malformed_and_nonfinite_json(self):
        for raw in (b'{"id":1,"id":2}', b'{"value":NaN}', b'{"value":Infinity}', b'{"value":-Infinity}', b'{"value":1e999}', b'{', b''):
            with self.subTest(raw=raw), github_cli(raw), self.assertRaises(ValueError):
                gate.api(self.endpoint)

    def test_stdout_stderr_and_failed_requests_are_bounded_without_error_disclosure(self):
        for raw, errors, status, pattern in ((b' ' * 33, b'', 0, 'actual-byte'),
                (b'{}', b'x' * 33, 0, 'error output'), (b'{}', b'SENSITIVE ERROR', 1, 'request failed')):
            with self.subTest(pattern=pattern), github_cli(raw, errors=errors, status=status) as invocation, \
                    patch.object(gate, 'API_BYTE_LIMIT', 32), patch.object(gate, 'ERROR_BYTE_LIMIT', 32):
                with self.assertRaisesRegex(ValueError, pattern) as failure: gate.api(self.endpoint)
                self.assertNotIn('SENSITIVE ERROR', str(failure.exception))
                process = json.loads(invocation.read_text())['pid']
                with self.assertRaises(ProcessLookupError): os.kill(process, 0)

    def test_deadline_covers_open_pipes_and_wait_after_both_pipes_close(self):
        for mode in ('open-pipes', 'closed-pipes'):
            with self.subTest(mode=mode), github_cli(b'{}', mode=mode) as invocation:
                start = time.monotonic()
                with self.assertRaisesRegex(ValueError, 'timed out'): gate.api(self.endpoint, timeout=0.75)
                self.assertLess(time.monotonic() - start, 3)
                process = json.loads(invocation.read_text())['pid']
                with self.assertRaises(ProcessLookupError): os.kill(process, 0)

    def test_invalid_deadlines_do_not_start_a_process(self):
        for timeout in (0, -1, True, float('nan'), float('inf')):
            with self.subTest(timeout=timeout), patch.object(gate.subprocess, 'Popen') as process:
                with self.assertRaises(ValueError): gate.api(self.endpoint, timeout=timeout)
                process.assert_not_called()

    def test_untrusted_api_paths_are_refused_before_starting_a_process(self):
        for path in ('https://example.invalid/steal', '/repos/o/r/actions', 'repos/o/r/../secrets',
                     'repos/o/r/%2e%2e/secrets', 'repos/o/r/actions#fragment', 'repos/o/r/actions\nGET'):
            with self.subTest(path=path), patch.object(gate.subprocess, 'Popen') as process:
                with self.assertRaises(ValueError): gate.api(path)
                process.assert_not_called()

    def test_complete_collection_reads_every_page_with_a_single_total_deadline(self):
        all_rows = [{'id': index + 1} for index in range(201)]
        values = [{'total_count': 201, 'jobs': all_rows[start:start+100]} for start in (0, 100, 200)]
        with patch.object(gate, 'api', side_effect=values) as api:
            self.assertEqual(gate.api_pages(self.endpoint + '/attempts/2/jobs?filter=all', 'jobs'), all_rows)
        self.assertEqual([call.args[0] for call in api.call_args_list],
            [self.endpoint + f'/attempts/2/jobs?filter=all&per_page=100&page={page}' for page in (1, 2, 3)])
        self.assertTrue(all(0 < call.kwargs['timeout'] <= gate.API_TIMEOUT for call in api.call_args_list))

    def test_collection_refuses_truncation_duplicates_count_drift_and_shape_substitution(self):
        hundred = [{'id': value} for value in range(1, 101)]
        bad_pages = [
            [{'jobs': []}], [{'total_count': True, 'jobs': []}], [{'total_count': 0, 'jobs': {}}],
            [{'total_count': 1001, 'jobs': []}], [{'total_count': 1, 'jobs': hundred}],
            [{'total_count': 101, 'jobs': hundred[:1]}], [{'total_count': 1, 'jobs': [{'id': True}]}],
            [{'total_count': 2, 'jobs': [{'id': 1}, {'id': 1}]}],
            [{'total_count': 101, 'jobs': hundred}, {'total_count': 101, 'jobs': []}],
            [{'total_count': 101, 'jobs': hundred}, {'total_count': 101, 'jobs': [{'id': 1}]}],
            [{'total_count': 101, 'jobs': hundred}, {'total_count': 102, 'jobs': [{'id': 101}]}],
        ]
        for pages in bad_pages:
            with self.subTest(pages=pages), patch.object(gate, 'api', side_effect=pages), self.assertRaises(ValueError):
                gate.api_pages(self.endpoint + '/attempts/2/jobs', 'jobs')
        with patch.object(gate, 'api', return_value={'total_count': 0, 'jobs': []}), \
                patch.object(gate.time, 'monotonic', side_effect=[0, 0, 61]):
            with self.assertRaisesRegex(ValueError, 'timed out'):
                gate.api_pages(self.endpoint + '/attempts/2/jobs', 'jobs')
        for suffix, field in (('?page=2', 'jobs'), ('?per_page=1', 'jobs'), ('', 'reviews')):
            with patch.object(gate, 'api') as api, self.assertRaises(ValueError):
                gate.api_pages(self.endpoint + suffix, field)
            api.assert_not_called()


class ExactArtifactBytesTests(unittest.TestCase):
    def setUp(self):
        self.run = {'id': 701, 'run_attempt': 2, 'head_sha': SHA,
                    'repository': {'id': 10, 'full_name': REPO}, 'head_repository': {'id': 10}}
        self.name = 'disco-verification-plan-701-2'
        # These bytes deliberately need the caller's strict decoder. The raw
        # transport must not silently collapse duplicate fields or reserialize.
        self.raw = b'{ "same": 1, "same": 2, "value": NaN }\n'
        self.archive = ArtifactProofTests().archive([('plan.json', self.raw)])
        self.row = {'id': 17, 'name': self.name, 'expired': False, 'size_in_bytes': len(self.archive),
                    'digest': 'sha256:' + hashlib.sha256(self.archive).hexdigest(),
                    'workflow_run': {'id': 701, 'repository_id': 10, 'head_repository_id': 10, 'head_sha': SHA}}

    def test_actual_cli_api_and_zip_preserve_exact_original_member_bytes(self):
        endpoint = f'repos/{REPO}/actions/runs/701/artifacts?per_page=100&page=1'
        routes = {endpoint: json.dumps({'total_count': 1, 'artifacts': [self.row]}).encode(),
                  f'repos/{REPO}/actions/artifacts/17/zip': self.archive}
        with github_cli(routes) as invocation:
            raw, metadata = gate.artifact_bytes(REPO, self.run, self.name, 'plan.json')
            self.assertEqual(raw, self.raw); self.assertEqual(metadata, self.row)
            self.assertEqual(len(invocation.read_text().splitlines()), 2)
        self.assertIsNone(gate._ARTIFACT_CACHE.get())

    def test_origin_digest_and_attempt_name_must_match_before_download(self):
        variants = [dict(digest=None), dict(digest='bad'), dict(expired=True), dict(expired=0)]
        for key in self.row['workflow_run']:
            origin = {**self.row['workflow_run'], key: 'b' * 40 if key == 'head_sha' else 11}
            variants.append(dict(workflow_run=origin))
        variants += [dict(workflow_run=None), dict(workflow_run={**self.row['workflow_run'], 'id': True})]
        for change in variants:
            with self.subTest(change=change), patch.object(gate, 'api', return_value={
                    'total_count': 1, 'artifacts': [{**self.row, **change}]}), patch.object(gate, '_gh_get') as download:
                with self.assertRaises(ValueError): gate.artifact_bytes(REPO, self.run, self.name, 'plan.json')
                download.assert_not_called()
        for run, name in ((self.run, 'disco-verification-plan-701-1'), ({**self.run, 'id': True}, self.name),
                ({**self.run, 'repository': []}, self.name), ({**self.run, 'run_attempt': '2'}, self.name)):
            with patch.object(gate, 'api') as api, self.assertRaises(ValueError):
                gate.artifact_bytes(REPO, run, name, 'plan.json')
            api.assert_not_called()

    def test_malformed_rival_cannot_disappear_from_either_reader(self):
        for field in ('name', 'expired'):
            rival = {**self.row, 'id': 101}
            del rival[field]
            first = [self.row] + [dict(id=i, name='other', expired=False) for i in range(1, 101) if i != 17]
            for reader, pages in (
                    (gate.artifact, [{'artifacts': [self.row, rival]}]),
                    (gate.artifact_bytes, [{'total_count': 101, 'artifacts': first},
                                           {'total_count': 101, 'artifacts': [rival]}])):
                with self.subTest(field=field, reader=reader.__name__), patch.object(
                        gate, 'api', side_effect=pages), patch.object(gate, '_gh_get') as download:
                    with self.assertRaisesRegex(ValueError, 'Malformed CI artifact'):
                        reader(REPO, self.run, self.name, 'plan.json')
                    download.assert_not_called()

    def test_cache_hit_cannot_hide_invalid_size_type(self):
        pages = [{'total_count': 1, 'artifacts': [{**self.row, 'size_in_bytes': size}]}
                 for size in (len(self.archive), float(len(self.archive)))]
        with github_cli(self.archive), gate._artifact_scope(), patch.object(gate, 'api', side_effect=pages):
            gate.artifact_bytes(REPO, self.run, self.name, 'plan.json')
            with self.assertRaisesRegex(ValueError, 'valid size'):
                gate.artifact_bytes(REPO, self.run, self.name, 'plan.json')

    def test_exact_member_rejects_zip_name_truncated_by_zipfile(self):
        archive = ArtifactProofTests().archive([('plan.json-other', self.raw)])
        archive = archive.replace(b'plan.json-other', b'plan.json\x00other')
        row = {**self.row, 'size_in_bytes': len(archive),
               'digest': 'sha256:' + hashlib.sha256(archive).hexdigest()}
        with github_cli(archive), patch.object(gate, 'api', return_value={'total_count': 1, 'artifacts': [row]}):
            with self.assertRaisesRegex(ValueError, 'member'):
                gate.artifact_bytes(REPO, self.run, self.name, 'plan.json')

    def test_raw_reader_sees_duplicate_artifact_names_on_later_pages(self):
        first = [{**self.row, 'id': index, 'name': 'unrelated-' + str(index)} for index in range(1, 101)]
        first[0] = {**self.row, 'id': 1}
        pages = [{'total_count': 101, 'artifacts': first},
                 {'total_count': 101, 'artifacts': [{**self.row, 'id': 101}]}]
        with patch.object(gate, 'api', side_effect=pages), patch.object(gate, '_gh_get') as download:
            with self.assertRaisesRegex(ValueError, 'ambiguous'):
                gate.artifact_bytes(REPO, self.run, self.name, 'plan.json')
            download.assert_not_called()

    def test_raw_reader_rejects_digest_and_archive_timeout_and_discards_partial_cache(self):
        for mode, digest, pattern in (('complete', 'sha256:' + '0' * 64, 'digest differs'),
                                     ('open-pipes', self.row['digest'], 'timed out')):
            with self.subTest(mode=mode), github_cli(self.archive, mode=mode) as invocation, \
                    patch.object(gate, 'ARCHIVE_TIMEOUT', 0.75 if mode != 'complete' else 5), patch.object(gate, 'api', return_value={
                        'total_count': 1, 'artifacts': [{**self.row, 'digest': digest}]}):
                with self.assertRaisesRegex(ValueError, pattern):
                    with gate._artifact_scope():
                        folder = gate._ARTIFACT_CACHE.get()[0]
                        gate.artifact_bytes(REPO, self.run, self.name, 'plan.json')
                        self.fail('Unverified bytes cannot return')
                self.assertFalse(folder.exists()); self.assertIsNone(gate._ARTIFACT_CACHE.get())
                process = json.loads(invocation.read_text())['pid']
                with self.assertRaises(ProcessLookupError): os.kill(process, 0)


class PublicationBoundaryTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(); self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.archive = self.root / 'Disco-0.1.14-arm64.zip'; self.archive.write_bytes(b'owned fixture archive')
        self.notes = self.root / 'notes.md'; self.notes.write_text('Owned testing notes')
        self.output = self.root / 'desktop-release.json'
        self.descriptor = dict(source_commit=SHA, source_dirty=False, application_version='0.1.14')
        self.mutations = []
        def mutate(command, **kwargs): self.mutations.append(command)
        def remote(path):
            self.assertEqual(path, f'repos/{REPO}/releases/41')
            command = self.mutations[0]
            paths = [Path(name) for name in command[command.index('--notes-file') + 2:]]
            return {'id': 41, 'draft': True, 'tag_name': 'desktop-test-v0.1.14',
                    'target_commitish': SHA, 'assets': [dict(name=p.name, digest='sha256:' + hashlib.sha256(p.read_bytes()).hexdigest(),
                                   size=p.stat().st_size) for p in paths]}
        for owner, name, kwargs in [
            (testing, 'build_descriptor', dict(return_value=self.descriptor)),
            (gate, 'require_source_ci', dict(return_value={'candidate_run': 3})),
            (gate, 'artifact', dict(return_value=self.descriptor.copy())),
            (gate, 'require_tag', dict(return_value=None)),
            (gate, 'api', dict(side_effect=remote)),
            (testing.subprocess, 'run', dict(side_effect=mutate)),
            (testing.subprocess, 'check_output', dict(return_value=json.dumps({
                'databaseId': 41, 'tagName': 'desktop-test-v0.1.14',
                'isDraft': True, 'targetCommitish': SHA})))]:
            started = patch.object(owner, name, **kwargs); mock = started.start(); self.addCleanup(started.stop)
            setattr(self, name + '_mock', mock)

    def publish(self):
        return testing.publish(self.root / 'Disco.app', self.archive, self.output, self.notes, '3')

    def test_failed_source_ci_never_creates_release_or_descriptor(self):
        self.require_source_ci_mock.side_effect = ValueError('required CI failed')
        with self.assertRaisesRegex(ValueError, 'required CI failed'): self.publish()
        self.assertEqual(self.mutations, [])
        self.assertFalse(self.output.exists())

    def test_exact_candidate_bytes_must_match_before_mutation(self):
        self.artifact_mock.return_value = {**self.descriptor, 'source_commit': 'b' * 40}
        with self.assertRaisesRegex(ValueError, 'Local archive differs'): self.publish()
        self.assertEqual(self.mutations, [])

    def test_success_rechecks_ci_and_tag_before_public_visibility(self):
        self.publish()
        self.assertEqual([row[2] for row in self.mutations], ['create', 'edit'])
        self.assertIn('--draft', self.mutations[0]); self.assertIn('--draft=false', self.mutations[1])
        self.assertEqual(self.require_source_ci_mock.call_count, 2)
        self.assertEqual(self.require_tag_mock.call_count, 2)
        self.assertEqual(self.require_tag_mock.call_args_list[0].kwargs, {})
        self.assertEqual(self.check_output_mock.call_args.args[0][:3], ['gh', 'release', 'view'])

    def test_separate_verification_id_is_rechecked_before_draft_and_visibility(self):
        self.require_source_ci_mock.return_value = {'candidate_run':3,'verification_run':4}
        result = testing.publish(self.root/'Disco.app', self.archive, self.output,
                                 self.notes, '3', verification_run_id='4')
        self.assertEqual(result, {'candidate_run':3,'verification_run':4})
        self.assertEqual(self.require_source_ci_mock.call_count, 2)
        for call in self.require_source_ci_mock.call_args_list:
            self.assertEqual(call.args, (REPO, SHA, '3'))
            self.assertEqual(call.kwargs, {'verification_run_id':'4'})
        self.assertEqual(self.artifact_mock.call_args.args[1], {'id':3})

    def test_new_verification_failure_during_upload_keeps_release_draft(self):
        self.require_source_ci_mock.side_effect = [
            {'candidate_run':3,'verification_run':4}, ValueError('verification failed')]
        with self.assertRaisesRegex(ValueError, 'verification failed'):
            testing.publish(self.root/'Disco.app', self.archive, self.output,
                            self.notes, '3', verification_run_id='4')
        self.assertEqual([row[2] for row in self.mutations], ['create'])
        self.assertEqual(self.require_source_ci_mock.call_args.kwargs, {'verification_run_id':'4'})

    def test_missing_preexisting_tag_blocks_before_draft_creation(self):
        self.require_tag_mock.side_effect = ValueError('Missing publication tag')
        with self.assertRaisesRegex(ValueError, 'Missing publication tag'): self.publish()
        self.assertEqual(self.mutations, [])

    def test_draft_lookup_cannot_borrow_another_release_or_published_release(self):
        original = json.loads(self.check_output_mock.return_value)
        for key, value in [('databaseId', None), ('tagName', 'other'),
                           ('isDraft', False), ('targetCommitish', 'b' * 40)]:
            with self.subTest(key=key):
                self.mutations.clear()
                self.check_output_mock.return_value = json.dumps({**original, key: value})
                with self.assertRaisesRegex(ValueError, 'draft identity differs'): self.publish()
                self.assertEqual([row[2] for row in self.mutations], ['create'])

    def test_release_id_read_rechecks_draft_identity(self):
        self.api_mock.side_effect = None
        self.api_mock.return_value = {'id': 41, 'draft': False,
            'tag_name': 'desktop-test-v0.1.14', 'target_commitish': SHA, 'assets': []}
        with self.assertRaisesRegex(ValueError, 'draft identity differs'): self.publish()
        self.assertEqual([row[2] for row in self.mutations], ['create'])

    def test_new_failure_during_upload_keeps_release_draft(self):
        self.require_source_ci_mock.side_effect = [{'candidate_run': 3}, ValueError('new failing run')]
        with self.assertRaisesRegex(ValueError, 'new failing run'): self.publish()
        self.assertEqual([row[2] for row in self.mutations], ['create'])

    def test_remote_digest_mismatch_never_publishes(self):
        self.api_mock.return_value = {'id': 41, 'draft': True, 'tag_name': 'desktop-test-v0.1.14',
            'target_commitish': SHA, 'assets': []}; self.api_mock.side_effect = None
        with self.assertRaisesRegex(ValueError, 'Uploaded bytes differ'): self.publish()
        self.assertEqual([row[2] for row in self.mutations], ['create'])


if __name__ == '__main__': unittest.main()

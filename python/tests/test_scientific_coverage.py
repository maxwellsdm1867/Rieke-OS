"""Coverage validation against deliberately fabricated, unexecuted unit receipts.

These fixtures are schema/negative controls, never native scientific evidence.
"""
import copy
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
import uuid
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools'))
import desktop_source_ci as coverage
import verify
sys.path.pop(0)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


class UnexecutedReceipts:
    def __init__(self):
        self.manifest = (ROOT / 'desktop/scientific-scenarios.json').read_bytes()
        policy = json.loads(self.manifest)
        self.artifacts = {}
        self.expected = {'format': 'disco-scientific-expectation', 'version': 1,
            'candidate_commit': 'a' * 40, 'harness_commit': 'b' * 40,
            'manifest_sha256': digest(self.manifest),
            'validator_sha256': digest((ROOT / 'tools/desktop_source_ci.py').read_bytes()),
            'bundle_inventory_sha256': 'c' * 64, 'runs': []}
        self.expected['candidate_manifest'] = self.bind('candidate.json',
            {'source_commit': 'a' * 40, 'source_dirty': False})
        self.expected['source_artifacts'] = {name: self.bind('source/' + name,
            ('UNEXECUTED UNIT SOURCE: ' + name).encode()) for name in policy['organization']['source_artifacts']}
        self.expected['prerequisites'] = {name: self.bind('prerequisites/' + name + '.json',
            {'unexecuted_unit_fixture': name}) for name in policy['organization']['prerequisites']}
        oracle = {'format': 'disco-organization-oracle', 'version': 1, 'namespace': str(uuid.UUID(int=10)),
            'sample_count': 256, 'sample_rate': 10000, 'units': 'pA',
            'epochs': [{'uuid': str(uuid.UUID(int=i + 100)), 'ordinal': i} for i in range(63)]}
        oracle['selection_ids'] = [row['uuid'] for row in oracle['epochs'][59:61]]
        oracle['tag_ids'] = [row['uuid'] for row in oracle['epochs'][61:63]]
        self.expected['oracle'] = self.bind('fixture/oracle.json', oracle)
        self.expected['source_h5'] = self.bind('fixture/synthetic.h5', b'UNEXECUTED UNIT H5 PLACEHOLDER')
        fixture = {'format': 'disco-organization-fixture', 'version': 1, 'status': 'passed',
            'namespace': oracle['namespace'], 'parser_preflight': {'status': 'passed'},
            'oracle_sha256': self.expected['oracle']['sha256'], 'h5_sha256': self.expected['source_h5']['sha256'],
            'generator_sha256': self.expected['source_artifacts']['tools/organization_e2e_fixture.py']['sha256']}
        self.expected['fixture_receipt'] = self.bind('fixture/receipt.json', fixture)
        for index in (1, 2):
            project, library = str(uuid.UUID(int=200 + index)), str(uuid.UUID(int=300 + index))
            session_ids = [str(uuid.UUID(int=400 + index * 2 + n)) for n in (0, 1)]
            fixture_root = f'/unexecuted-unit-run-{index}'
            process_sessions = [self.session(value, fixture_root, index * 10 + n) for n, value in enumerate(session_ids)]
            gate = {'format': 'disco-organization-execution-gate', 'version': 2,
                'status': 'passed', 'parent_review': 'approved',
                **{key: self.expected[key] for key in ('candidate_commit', 'harness_commit', 'bundle_inventory_sha256')},
                'fixture_receipt_sha256': self.expected['fixture_receipt']['sha256'],
                'harness_files': {name: ref['sha256'] for name, ref in self.expected['source_artifacts'].items()},
                'evidence': {name: {'status': 'passed', 'candidate_commit': 'a' * 40, 'sha256': ref['sha256']}
                             for name, ref in self.expected['prerequisites'].items()}}
            run = {'gate': self.bind(f'run-{index}/gate.json', gate)}
            run['sqlite'] = self.bind(f'run-{index}/recordings.sqlite', f'UNEXECUTED UNIT SQLITE {index}'.encode())
            run['mat'] = self.bind(f'run-{index}/recordings.mat', f'UNEXECUTED UNIT MAT {index}'.encode())
            readback = {'status': 'passed', 'epochs': 63, 'project_uuid': project, 'managed_library_uuid': library,
                'managed_sources_checked': 1,
                'sqlite_sha256': run['sqlite']['sha256'], 'mat_sha256': run['mat']['sha256'],
                **dict.fromkeys(('all_samples_exact', 'sqlite_integrity', 'sqlite_group_tag_membership',
                    'mat_group_tag_membership', 'mat_plain_file', 'exported_identity_time_units_count_source_and_parameters_exact',
                    'complete_mat_hierarchy_exact', 'zero_stimuli', 'mat_chronological_sequence_exact'), True)}
            run['readback'] = self.bind(f'run-{index}/readback.json', readback)
            run['reopened_readback'] = self.bind(f'run-{index}/reopened-readback.json', readback)
            evidence = {name: {} for name in policy['organization']['steps']}
            evidence.update(preflight=dict.fromkeys(('source_clean', 'source_package_fixture_bound', 'prerequisite_evidence_verified'), True),
                clone=dict.fromkeys(('fresh_owned_home', 'clone_inventory_equal', 'managed_generation_prepared'), True),
                launch={'session_id': session_ids[0]}, project={'project_uuid': project, 'project_path': fixture_root + '/home/projects/synthetic-project'},
                **{'import': {'source_sha256': fixture['h5_sha256'], 'epochs': 63, 'managed_library_uuid': library},
                   'tree-selection': {'exact_ids': oracle['selection_ids'], 'first_page_selected': oracle['selection_ids'][:1],
                       'second_page_selected': oracle['selection_ids'][1:], 'branch_revision': 'unit-revision', 'off_page_rows_not_assumed_present': True},
                   'group-save': {'exact_targets': oracle['tag_ids'], 'profile_uuid': str(uuid.UUID(int=500 + index)),
                       'operation_uuid': str(uuid.UUID(int=600 + index)), 'tag': 'organization-unit',
                       'negative_control': oracle['epochs'][0]['uuid'], 'opaque_group_save_observed': True, 'actual_tree_editor': True}})
            evidence['trace'] = {'epoch_uuid': oracle['epochs'][60]['uuid'], 'rendered_canvas': True, 'analytic_exact': True,
                'observed_renderer_trace': {'session_id': session_ids[0], 'request_id': 3,
                    'url': f"http://127.0.0.1:{process_sessions[0]['records'][1]['ports'][0]}/api/epochs/{oracle['epochs'][60]['uuid']}/trace"},
                'supplemental_raw_window': {'start': 17, 'count': 127},
                'actual_cursor_readout': {'sample': 17, 'time_seconds': .0017, 'value': 60 + 17 / 256, 'units': 'pA'}}
            evidence['export'] = {'formats': {name: {'sha256': run[key]['sha256'], 'epoch_count': 63,
                'automatic_download': True} for name, key in (('wheeler-sqlite', 'sqlite'), ('matlab-mat', 'mat'))}}
            for name in ('readback', 'reopened-readback'):
                evidence[name] = copy.deepcopy(readback)
            for number, name in enumerate(('first-quit', 'final-quit')):
                owned = process_sessions[number]
                evidence[name] = {'recorded_processes': len(owned['records']),
                    'ports': [port for row in owned['records'] for port in row['ports']],
                    'listeners': [item for row in owned['records'] for item in row['listeners']],
                    'sockets_removed': 0, 'quit_transport_errors': [], 'exit_code': 0, **dict.fromkeys(('pid_creation_time_verified',
                    'actual_child_preferences_verified', 'runtime_admission_retired', 'root_service_record_removed'), True)}
            evidence['reopen'] = dict.fromkeys(('same_project_uuid', 'new_session', 'tags_and_exports_persisted', 'trace_exact'), True)
            evidence['immutability'] = {'bundle_and_sources_unchanged': True}
            receipt = {'format': 'disco-organization-acceptance', 'version': 1, 'status': 'passed', 'failures': [],
                'unexecuted_unit_fixture': True, 'execution_gate_version': 2, 'gate_sha256': run['gate']['sha256'],
                **{key: gate[key] for key in ('candidate_commit', 'harness_commit', 'bundle_inventory_sha256', 'fixture_receipt_sha256')},
                'fixture_root': fixture_root,
                'checks': [{'name': name, 'status': 'passed', 'evidence': evidence[name]} for name in policy['organization']['steps']],
                'process_sessions': process_sessions}
            run['receipt'] = self.bind(f'run-{index}/receipt.json', receipt)
            self.expected['runs'].append(run)

    @staticmethod
    def session(identity, root, serial):
        home = root + '/home';bundle = home + '/Applications/Disco.app'
        pid, created, port = 10000 + serial * 10, 1000.25 + serial, 50000 + serial * 10
        isolation = {'HOME': home, 'RIEKE_PREFERENCES_DIR': home + '/.rieke-os'}
        def row(number, parent, timestamp, executable, ports):
            return {'pid': number, 'ppid': parent, 'created': timestamp, 'executable': executable,
                'isolation': dict(isolation), 'ports': ports,
                'listeners': [{'host': '127.0.0.1', 'port': value} for value in ports], 'sockets': []}
        return {'session_id': identity, 'exit_code': 0,
            'records': [row(pid, 42, created, bundle + '/Contents/MacOS/Disco', [port, port + 1]),
                        row(pid + 1, pid, created + .01, bundle + '/Contents/Resources/runtime/python/bin/python3.11', [port + 2])],
            'launcher': {'pid': pid, 'anchored_created': created, 'errors': [],
                'quit_requested': True, 'quit_delivered': True, 'exit': {'code': 0, 'signal': None},
                'endpoint_hashes': {name: {'sha256': 'd' * 64, 'host': '127.0.0.1', 'port': port + n}
                                    for n, name in enumerate(('node', 'renderer'))},
                'socket_error_observations': [], 'provisional_quit_transport_errors': [],
                'main_attached': True, 'renderer_attached': True}}

    def bind(self, name, value):
        raw = value if isinstance(value, bytes) else json.dumps(value, sort_keys=True).encode()
        self.artifacts[name] = raw
        return {'path': name, 'sha256': digest(raw)}

    def document(self, reference):
        return json.loads(self.artifacts[reference['path']])

    def change_receipt(self, mutate, index=0):
        run = self.expected['runs'][index]
        value = self.document(run['receipt'])
        mutate(value)
        run['receipt'] = self.bind(run['receipt']['path'], value)

    def validate(self, profile='organization-baseline-v1'):
        return coverage.validate_scientific_coverage(self.manifest, self.expected, self.artifacts,
            validator_sha256=digest((ROOT / 'tools/desktop_source_ci.py').read_bytes()), profile=profile)


class ScientificCoverageTests(unittest.TestCase):
    def test_complete_unit_pair_reports_coverage_only_and_keeps_full_gaps(self):
        result = UnexecutedReceipts().validate()
        self.assertEqual(result['status'], 'passed')
        self.assertEqual(len(result['scenarios']), 7)
        self.assertEqual(len(result['full_scientific_gaps']), 4)
        self.assertEqual(result['qualification'], 'none')
        self.assertEqual(result['independent_review'], 'not-performed')

    def test_organization_pair_cannot_satisfy_full_scientific_profile(self):
        result = UnexecutedReceipts().validate('scientific-qualification-v1')
        self.assertEqual(result['status'], 'blocked')
        self.assertEqual({row['id'] for row in result['scenarios'] if row['status'] == 'blocked'},
            {'mask.json-roundtrip', 'mask.export-membership', 'recovery.interrupted-import', 'lifecycle.active-writer-drain'})

    def test_missing_extra_or_reused_run_inputs_refuse(self):
        fixture = UnexecutedReceipts();fixture.expected['runs'].pop()
        with self.assertRaisesRegex(ValueError, 'exactly two'):fixture.validate()
        fixture = UnexecutedReceipts();fixture.expected['runs'].append(copy.deepcopy(fixture.expected['runs'][0]))
        with self.assertRaisesRegex(ValueError, 'exactly two'):fixture.validate()
        fixture = UnexecutedReceipts();fixture.expected['runs'][1] = copy.deepcopy(fixture.expected['runs'][0])
        with self.assertRaisesRegex(ValueError, 'paths must not be reused'):fixture.validate()

    def test_duplicate_scenario_ids_or_removed_full_gaps_refuse_even_if_rebound(self):
        for mutate in (lambda p: p['profiles']['organization-baseline-v1']['scenarios'][1].update(id='import.identity-membership'),
                       lambda p: p['profiles']['scientific-qualification-v1']['unsupported_scenarios'].pop()):
            fixture = UnexecutedReceipts();policy = json.loads(fixture.manifest);mutate(policy)
            fixture.manifest = json.dumps(policy).encode();fixture.expected['manifest_sha256'] = digest(fixture.manifest)
            with self.assertRaises(ValueError):fixture.validate()

    def test_missing_duplicate_reordered_or_nonpassing_steps_refuse(self):
        variants = [lambda r: r['checks'].pop(), lambda r: r['checks'].append(copy.deepcopy(r['checks'][0])),
                    lambda r: r['checks'].reverse(), lambda r: r.update(checks=[])]
        variants += [lambda r, status=status: r['checks'][8].update(status=status)
                     for status in ('skipped', 'unrun', 'blocked', 'failed', 'running')]
        for mutate in variants:
            with self.subTest(mutate=mutate):
                fixture = UnexecutedReceipts();fixture.change_receipt(mutate)
                with self.assertRaises(ValueError):fixture.validate()

    def test_wrong_candidate_harness_bundle_manifest_validator_and_fixture_refuse(self):
        for key, value in (('candidate_commit', 'd' * 40), ('harness_commit', 'd' * 40),
                           ('bundle_inventory_sha256', 'd' * 64), ('fixture_receipt_sha256', 'd' * 64)):
            with self.subTest(key=key):
                fixture = UnexecutedReceipts();fixture.change_receipt(lambda r: r.update({key: value}))
                with self.assertRaises(ValueError):fixture.validate()
        for key in ('manifest_sha256', 'validator_sha256'):
            fixture = UnexecutedReceipts();fixture.expected[key] = 'd' * 64
            with self.assertRaises(ValueError):fixture.validate()

    def test_boolean_versions_and_exit_codes_cannot_substitute_for_numeric_identity(self):
        for mutate in (lambda r: r.update(version=True), lambda r: r['process_sessions'][0].update(exit_code=False),
                       lambda r: next(row for row in r['checks'] if row['name'] == 'final-quit')['evidence'].update(exit_code=False)):
            fixture = UnexecutedReceipts();fixture.change_receipt(mutate)
            with self.assertRaises(ValueError):fixture.validate()

    def test_runtime_manifest_above_eight_megabytes_fits_the_explicit_bound(self):
        fixture = UnexecutedReceipts();ref = fixture.expected['candidate_manifest']
        candidate = fixture.document(ref);candidate['unexecuted_unit_padding'] = 'x' * (9 * 1024 * 1024)
        fixture.expected['candidate_manifest'] = fixture.bind(ref['path'], candidate)
        self.assertEqual(fixture.validate()['status'], 'passed')
        fixture.artifacts[ref['path']] = b'x' * (coverage.SCIENTIFIC_ARTIFACT_LIMIT + 1)
        fixture.expected['candidate_manifest']['sha256'] = digest(fixture.artifacts[ref['path']])
        with self.assertRaisesRegex(ValueError, 'oversized'):fixture.validate()

    def test_each_actual_artifact_is_hash_checked(self):
        original = UnexecutedReceipts()
        for name in original.artifacts:
            with self.subTest(name=name):
                fixture = copy.deepcopy(original);fixture.artifacts[name] += b' changed'
                with self.assertRaisesRegex(ValueError, 'artifact hash differs'):fixture.validate()

    def test_rebound_source_artifact_cannot_bypass_gate_source_witness(self):
        fixture = UnexecutedReceipts();name = 'tools/organization_e2e_readback.py'
        ref = fixture.expected['source_artifacts'][name]
        fixture.expected['source_artifacts'][name] = fixture.bind(ref['path'], b'different unexecuted reader')
        with self.assertRaisesRegex(ValueError, 'harness source artifacts differ'):fixture.validate()

    def test_same_receipt_root_project_or_session_cannot_count_twice(self):
        fixture = UnexecutedReceipts();run1, run2 = fixture.expected['runs']
        run2['receipt'] = fixture.bind(run2['receipt']['path'], fixture.artifacts[run1['receipt']['path']])
        with self.assertRaisesRegex(ValueError, 'one receipt'):fixture.validate()
        for key in ('fixture_root', 'process_sessions'):
            fixture = UnexecutedReceipts();first = fixture.document(fixture.expected['runs'][0]['receipt'])
            fixture.change_receipt(lambda r: r.update({key: first[key]}), index=1)
            with self.assertRaises(ValueError):fixture.validate()
        fixture = UnexecutedReceipts();first = fixture.document(fixture.expected['runs'][0]['receipt'])
        project = next(row for row in first['checks'] if row['name'] == 'project')['evidence']['project_uuid']
        fixture.change_receipt(lambda r: next(row for row in r['checks'] if row['name'] == 'project')['evidence'].update(project_uuid=project), index=1)
        with self.assertRaisesRegex(ValueError, 'distinct project'):fixture.validate()

    def test_failed_cleanup_failure_history_and_changed_resources_refuse(self):
        variants = [lambda r: r.update(failure_cleanup={'status': 'passed'}),
                    lambda r: r['failures'].append({'kind': 'workflow'}),
                    lambda r: r['process_sessions'][0].update(exit_code=7)]
        for step, key in (('first-quit', 'runtime_admission_retired'), ('final-quit', 'root_service_record_removed'),
                          ('immutability', 'bundle_and_sources_unchanged')):
            variants.append(lambda r, step=step, key=key: next(row for row in r['checks'] if row['name'] == step)['evidence'].update({key: False}))
        for mutate in variants:
            fixture = UnexecutedReceipts();fixture.change_receipt(mutate)
            with self.assertRaises(ValueError):fixture.validate()

    def test_numeric_units_membership_and_download_corruption_refuse(self):
        for step, mutate in (
            ('trace', lambda e: e['actual_cursor_readout'].update(value=0)),
            ('trace', lambda e: e['actual_cursor_readout'].update(units='mV')),
            ('group-save', lambda e: e.update(exact_targets=[])),
            ('tree-selection', lambda e: e.update(exact_ids=[])),
            ('import', lambda e: e.update(epochs=62)),
            ('export', lambda e: e['formats']['matlab-mat'].update(epoch_count=62)),
            ('export', lambda e: e['formats']['wheeler-sqlite'].update(sha256='d' * 64))):
            fixture = UnexecutedReceipts()
            fixture.change_receipt(lambda r: mutate(next(row for row in r['checks'] if row['name'] == step)['evidence']))
            with self.assertRaises(ValueError):fixture.validate()

    def test_missing_or_disagreeing_independent_readback_refuses(self):
        fixture = UnexecutedReceipts();ref = fixture.expected['runs'][0]['readback']
        del fixture.artifacts[ref['path']]
        with self.assertRaisesRegex(ValueError, 'input set differs'):fixture.validate()
        fixture = UnexecutedReceipts();run = fixture.expected['runs'][0]
        value = fixture.document(run['readback']);value['all_samples_exact'] = False
        run['readback'] = fixture.bind(run['readback']['path'], value)
        with self.assertRaisesRegex(ValueError, 'readback differs'):fixture.validate()
        fixture.change_receipt(lambda r: next(row for row in r['checks'] if row['name'] == 'readback').update(evidence=value))
        with self.assertRaisesRegex(ValueError, 'incomplete scientific checks'):fixture.validate()

    def test_unknown_profile_duplicate_json_and_escaping_reference_refuse(self):
        with self.assertRaisesRegex(ValueError, 'unknown coverage profile'):UnexecutedReceipts().validate('lifecycle-only')
        fixture = UnexecutedReceipts();fixture.manifest = b'{"version":1,"version":1}'
        fixture.expected['manifest_sha256'] = digest(fixture.manifest)
        with self.assertRaisesRegex(ValueError, 'duplicate JSON'):fixture.validate()
        for name in ('../outside.json', '/outside.json', './artifact', 'a//b', 'a\\b'):
            fixture = UnexecutedReceipts();fixture.expected['oracle']['path'] = name
            with self.assertRaisesRegex(ValueError, 'canonical relative'):fixture.validate()


class ScientificCoverageReviewControls(unittest.TestCase):
    def test_malformed_ownership_records_and_false_launcher_shutdown_are_rejected(self):
        mutations = [lambda r, value=value: r['process_sessions'][0].update(records=value)
                     for value in ('not process records', [None], [{}])]
        mutations += [
            lambda r: r['process_sessions'][0]['records'][0].update(pid=True),
            lambda r: r['process_sessions'][0]['records'][0].update(created=-1),
            lambda r: r['process_sessions'][0]['records'][0]['isolation'].update(HOME='/outside'),
            lambda r: r['process_sessions'][0]['launcher'].update(pid=999999),
            lambda r: r['process_sessions'][0]['launcher'].update(anchored_created=1),
            lambda r: r['process_sessions'][0]['launcher'].update(exit={'code': None, 'signal': 'SIGKILL'}),
            lambda r: r['process_sessions'][0]['launcher'].update(quit_requested=False),
            lambda r: r['process_sessions'][0]['launcher'].update(quit_delivered=False),
            lambda r: r['process_sessions'][0]['launcher'].update(socket_error_observations=[
                {'channel': 'node', 'phase': 'work', 'controller_close_requested': True}]),
            lambda r: next(row for row in r['checks'] if row['name'] == 'first-quit')['evidence'].update(recorded_processes=99),
        ]
        for mutate in mutations:
            fixture = UnexecutedReceipts();fixture.change_receipt(mutate)
            with self.subTest(mutate=mutate), self.assertRaises(ValueError):fixture.validate()

    def test_actual_tree_group_and_trace_witnesses_cannot_be_missing_or_failed(self):
        variants = [('tree-selection', 'first_page_selected', []), ('tree-selection', 'second_page_selected', []),
            ('tree-selection', 'off_page_rows_not_assumed_present', False), ('tree-selection', 'branch_revision', ''),
            ('group-save', 'opaque_group_save_observed', False), ('group-save', 'actual_tree_editor', False),
            ('group-save', 'operation_uuid', ''), ('group-save', 'profile_uuid', ''), ('group-save', 'tag', ''),
            ('group-save', 'negative_control', 'wrong'), ('trace', 'supplemental_raw_window', {'start': 0, 'count': 0}),
            ('trace', 'observed_renderer_trace', {'session_id': str(uuid.UUID(int=420)), 'request_id': 0, 'url': 'https://outside/trace'})]
        for step, key, value in variants:
            fixture = UnexecutedReceipts()
            fixture.change_receipt(lambda r: next(row for row in r['checks'] if row['name'] == step)['evidence'].update({key: value}))
            with self.subTest(step=step, key=key), self.assertRaises(ValueError):fixture.validate()

    def test_requested_quit_transport_observations_remain_valid(self):
        fixture = UnexecutedReceipts()
        def mutate(receipt):
            launcher = receipt['process_sessions'][0]['launcher']
            provisional = [{'channel': 'renderer', 'message': 'Owned socket transport failed', 'phase': 'requested'}]
            launcher['provisional_quit_transport_errors'] = provisional
            launcher['socket_error_observations'] = [
                {'channel': 'renderer', 'phase': 'requested', 'controller_close_requested': False},
                {'channel': 'node', 'phase': 'delivered', 'controller_close_requested': True}]
            shutdown = next(row['evidence'] for row in receipt['checks'] if row['name'] == 'first-quit')
            shutdown['quit_transport_errors'] = copy.deepcopy(provisional)
        fixture.change_receipt(mutate)
        self.assertEqual(fixture.validate()['status'], 'passed')
        fixture.change_receipt(lambda receipt: next(row['evidence'] for row in receipt['checks']
            if row['name'] == 'first-quit').update(quit_transport_errors=[]))
        with self.assertRaisesRegex(ValueError, 'shutdown ownership'):fixture.validate()

    def test_nesting_error_is_normalized_to_a_validation_failure(self):
        with self.assertRaises(ValueError):coverage._scientific_json(b'[' * 2048 + b'0' + b']' * 2048)


class ScientificCoverageCLITests(unittest.TestCase):
    def setUp(self):
        self.temp = Path(tempfile.mkdtemp(prefix='disco-scientific-coverage-unit-')).resolve()
        self.root = self.temp / 'validator';self.root.mkdir()
        self.addCleanup(self.cleanup)
        for name in verify.INPUTS:
            path = self.root / name;path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes((ROOT / name).read_bytes())
        self.git('init', '-q');self.git('config', 'user.name', 'Unexecuted coverage fixture')
        self.git('config', 'user.email', 'fixture@example.invalid');self.git('add', '-A')
        self.git('commit', '-qm', 'Unexecuted coverage validator fixture')
        self.fixture = UnexecutedReceipts();self.evidence = self.temp / 'evidence';self.evidence.mkdir()
        self.expected = self.evidence / 'expected.json';self.counter = 0;self.save()

    def cleanup(self):
        if (self.root / '.git').exists():
            worktrees = [line.removeprefix('worktree ') for line in self.git('worktree', 'list', '--porcelain').splitlines()
                         if line.startswith('worktree ')]
            self.assertEqual(worktrees, [str(self.root)], 'Unexpected dependent worktree; retain ' + str(self.temp))
        shutil.rmtree(self.temp)

    def git(self, *args):
        return subprocess.check_output(['git', '-c', 'core.hooksPath=/dev/null', *args], cwd=self.root,
                                       text=True, stderr=subprocess.DEVNULL)

    def save(self):
        for name, raw in self.fixture.artifacts.items():
            path = self.evidence / name;path.parent.mkdir(parents=True, exist_ok=True);path.write_bytes(raw)
        self.expected.write_text(json.dumps(self.fixture.expected))

    def cli(self, profile='organization-baseline-v1', code=0):
        self.counter += 1;output = self.temp / f'output-{self.counter}'
        result = subprocess.run([sys.executable, '-B', str(self.root / 'tools/verify.py'), 'scientific',
            '--profile', profile, '--expected', str(self.expected), '--output', str(output)],
            cwd=self.root, capture_output=True, text=True, timeout=20,
            env={**os.environ, 'PYTHONDONTWRITEBYTECODE': '1'})
        self.assertEqual(result.returncode, code, result.stdout + result.stderr)
        value = json.loads(result.stdout)
        if (output / 'receipt.json').exists():self.assertEqual(json.loads((output / 'receipt.json').read_text()), value)
        return value, output

    def test_cli_explicit_profiles_never_claim_qualification_or_launch_native(self):
        value, _ = self.cli()
        self.assertEqual(value['status'], 'passed');self.assertEqual(value['qualification'], 'none')
        self.assertFalse(value['native_execution']);self.assertTrue(value['source_unchanged'])
        value, _ = self.cli('scientific-qualification-v1', code=2)
        self.assertEqual(value['status'], 'blocked');self.assertEqual(len(value['full_scientific_gaps']), 4)
        selected = {'architecture': {'documentation_only': False}, 'integration': {}}
        self.assertIn('native-scientific-baseline', verify.pending_requirements(selected))

    def test_cli_missing_fixture_and_rebound_failed_step_save_failed_receipts(self):
        source = self.evidence / self.fixture.expected['source_h5']['path'];source.unlink()
        value, output = self.cli(code=1)
        self.assertEqual(value['status'], 'failed');self.assertTrue((output / 'receipt.json').exists())
        self.fixture.change_receipt(lambda r: r['checks'][4].update(status='skipped'));self.save()
        value, _ = self.cli(code=1)
        self.assertIn('step did not pass', value['error'])

    def test_cli_refuses_symlinked_evidence_and_dirty_validator(self):
        source = self.evidence / self.fixture.expected['source_h5']['path'];source.unlink()
        outside = self.temp / 'outside';outside.write_bytes(b'UNREAD PRIVATE SENTINEL')
        source.symlink_to(outside)
        value, _ = self.cli(code=1);self.assertIn('canonical regular', value['error'])
        self.assertNotIn('UNREAD PRIVATE SENTINEL', json.dumps(value))
        (self.root / 'untracked-change').write_text('dirty')
        value, output = self.cli(code=1);self.assertIn('must be clean', value['error'])
        self.assertFalse(output.exists())

    def test_huge_process_timestamp_is_retained_as_a_failed_receipt(self):
        self.fixture.change_receipt(lambda receipt: receipt['process_sessions'][0]['records'][0].update(created=10**400))
        self.save()
        value, output = self.cli(code=1)
        self.assertEqual(value['status'], 'failed')
        self.assertIn('invalid owned process identity', value['error'])
        self.assertTrue((output / 'receipt.json').exists())

    def test_cyclic_expectation_link_is_retained_as_a_failed_receipt(self):
        self.expected.unlink();self.expected.symlink_to(self.expected.name)
        value, output = self.cli(code=1)
        self.assertIn('canonical regular files', value['error'])
        self.assertTrue((output / 'receipt.json').exists())

    def test_deep_json_is_retained_as_a_failed_receipt(self):
        self.expected.write_bytes(b'[' * 2048 + b'0' + b']' * 2048)
        value, output = self.cli(code=1)
        self.assertEqual(value['status'], 'failed');self.assertTrue((output / 'receipt.json').exists())
        self.assertIn('nesting', value['error'])

    def test_committed_expectation_inside_validator_checkout_is_refused(self):
        inside = self.root / 'retained'
        shutil.copytree(self.evidence, inside);self.expected = inside / 'expected.json'
        self.git('add', '-A');self.git('commit', '-qm', 'Unexecuted internal expectation')
        value, output = self.cli(code=1)
        self.assertIn('outside the validator checkout', value['error'])
        self.assertTrue((output / 'receipt.json').exists())

    def test_fifo_evidence_fails_without_waiting_for_a_writer(self):
        source = self.evidence / self.fixture.expected['source_h5']['path']
        source.unlink();os.mkfifo(source)
        value, output = self.cli(code=1)
        self.assertIn('canonical regular files', value['error'])
        self.assertTrue((output / 'receipt.json').exists())

    def reader_replacement(self, ancestor):
        self.save()
        source = self.evidence / self.fixture.expected['source_h5']['path']
        outside = self.temp / ('outside-directory' if ancestor else 'outside-file')
        if ancestor:shutil.copytree(source.parent, outside)
        else:outside.write_bytes(source.read_bytes())
        original_path_open, original_os_open = Path.open, os.open
        swapped = False
        def swap():
            nonlocal swapped
            if swapped:return
            swapped = True
            if ancestor:
                source.parent.rename(source.parent.with_name('original-fixture'))
                source.parent.symlink_to(outside, target_is_directory=True)
            else:source.unlink();source.symlink_to(outside)
        def path_open(path, *args, **kwargs):
            if path == source:swap()
            return original_path_open(path, *args, **kwargs)
        def descriptor_open(name, flags, *args, **kwargs):
            if (ancestor and name == 'fixture') or (not ancestor and name == source.name):swap()
            return original_os_open(name, flags, *args, **kwargs)
        with patch.object(Path, 'open', path_open), patch.object(os, 'open', descriptor_open):
            with self.assertRaises(ValueError):
                coverage.read_scientific_coverage(self.root / 'desktop/scientific-scenarios.json', self.expected,
                    validator_sha256=digest((self.root / 'tools/desktop_source_ci.py').read_bytes()), profile='organization-baseline-v1')
        self.assertTrue(swapped)
        if ancestor:
            source.parent.unlink();source.parent.with_name('original-fixture').rename(source.parent);shutil.rmtree(outside)
        else:source.unlink();outside.unlink()

    def test_reader_refuses_leaf_replacement_before_open(self):
        self.reader_replacement(False)

    def test_reader_refuses_ancestor_replacement_before_open(self):
        self.reader_replacement(True)

    def test_cli_failure_does_not_call_the_source_process_executor(self):
        with patch.object(verify, 'ROOT', self.root), patch.object(verify, 'execute') as execute:
            with patch.object(verify, '__file__', str(self.root / 'tools/verify.py')):
                value = verify.scientific(self.root, 'scientific-qualification-v1', self.expected, self.temp / 'direct-output')
        execute.assert_not_called();self.assertEqual(value['status'], 'blocked')


if __name__ == '__main__':
    unittest.main()

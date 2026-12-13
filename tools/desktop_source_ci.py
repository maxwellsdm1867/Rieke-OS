"""Read-only publication gate for exact-source GitHub regression evidence."""
from __future__ import annotations

import contextlib
import contextvars
import hashlib
import io
import json
import math
import os
import re
import selectors
import stat
import subprocess
import zipfile
import tempfile
import time
from urllib.parse import parse_qsl, unquote, urlencode, urlsplit
from pathlib import Path


SCIENTIFIC_PROFILES = ('organization-baseline-v1', 'scientific-qualification-v1')
SCIENTIFIC_ARTIFACT_LIMIT = 16 * 1024 * 1024  # The current runtime manifest is about 9 MB.
SCIENTIFIC_INPUT_LIMIT = 32 * 1024 * 1024


def _scientific_require(condition, message):
    if not condition:
        raise ValueError('Scientific coverage: ' + message)


def _scientific_json(raw):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            _scientific_require(key not in result, 'duplicate JSON key')
            result[key] = value
        return result
    def nonfinite(_value):
        raise ValueError('Scientific coverage: nonfinite JSON number')
    try:
        return json.loads(raw, object_pairs_hook=unique, parse_constant=nonfinite)
    except RecursionError as error:
        raise ValueError("Scientific coverage: JSON nesting exceeds decoder limit") from error


def _scientific_keys(value, names):
    _scientific_require(isinstance(value, dict) and set(value) == set(names), 'missing or unknown fields')


def _scientific_hash(value, length=64):
    _scientific_require(isinstance(value, str) and re.fullmatch('[0-9a-f]{' + str(length) + '}', value),
                        'invalid expected identity')
    return value


def _scientific_uuid(value):
    return isinstance(value, str) and re.fullmatch('[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', value)



def _scientific_process_session(session, shutdown, root):
    """Cross-check retained ownership and Quit witnesses without probing processes."""
    _scientific_require(isinstance(session, dict), 'process session must be an object')
    records, launcher = session.get('records'), session.get('launcher')
    _scientific_require(isinstance(records, list) and records and isinstance(launcher, dict),
                        'process ownership records and launcher required')
    positive_int = lambda value: type(value) is int and value > 0
    timestamp = lambda value: type(value) in (int, float) and 0 < value < 1e12
    canonical = lambda value: isinstance(value, str) and Path(value).is_absolute() and os.path.normpath(value) == value
    home = root + '/home'
    identities, ports, listeners, sockets = set(), set(), set(), set()
    helpers = {'front-door-generation-protocol': '/usr/libexec/PlistBuddy',
               'read-dock-references': '/usr/bin/defaults', 'read-generation-processes': '/bin/ps'}
    def port_list(values):
        _scientific_require(isinstance(values, list) and all(positive_int(v) and v < 65536 for v in values)
                            and len(set(values)) == len(values), 'invalid owned ports')
        return set(values)
    def listener_list(values):
        _scientific_require(isinstance(values, list), 'invalid owned listeners')
        result = set()
        for value in values:
            _scientific_keys(value, ('host', 'port'))
            _scientific_require(value['host'] in ('127.0.0.1', '::1')
                                and positive_int(value['port']) and value['port'] < 65536, 'invalid owned listener')
            result.add((value['host'], value['port']))
        return result
    for row in records:
        _scientific_require(isinstance(row, dict) and positive_int(row.get('pid')) and positive_int(row.get('ppid'))
                            and timestamp(row.get('created')) and canonical(row.get('executable')), 'invalid owned process identity')
        identity = (row['pid'], row['created'])
        _scientific_require(identity not in identities, 'duplicate owned process identity')
        identities.add(identity)
        isolation = row.get('isolation')
        _scientific_require(isinstance(isolation, dict) and isolation.get('HOME') == home
                            and isolation.get('RIEKE_PREFERENCES_DIR', home + '/.rieke-os') in (None, home + '/.rieke-os'),
                            'owned child isolation differs')
        if 'maintenance_operation' in row:
            _scientific_require(helpers.get(row['maintenance_operation']) == row['executable'], 'unreviewed maintenance process')
        else:
            _scientific_require(row['executable'].startswith(home + '/') and '/Disco.app/Contents/' in row['executable'],
                                'owned executable escaped fixture bundle')
        row_ports, row_listeners = port_list(row.get('ports')), listener_list(row.get('listeners'))
        _scientific_require({p for _, p in row_listeners} == row_ports, 'owned port/listener records differ')
        ports.update(row_ports); listeners.update(row_listeners)
        _scientific_require(isinstance(row.get('sockets'), list) and all(canonical(v) for v in row['sockets']), 'invalid owned sockets')
        sockets.update(row['sockets'])
    _scientific_require(positive_int(launcher.get('pid')) and timestamp(launcher.get('anchored_created'))
                        and (launcher['pid'], launcher['anchored_created']) in identities, 'launcher ownership identity differs')
    anchor = next(row for row in records if (row['pid'], row['created']) == (launcher['pid'], launcher['anchored_created']))
    _scientific_require(anchor['executable'].endswith('/Disco.app/Contents/MacOS/Disco'), 'launcher executable differs')
    bundle = anchor['executable'][:-len('/Contents/MacOS/Disco')]
    _scientific_require(all('maintenance_operation' in row or row['executable'].startswith(bundle + '/') for row in records),
                        'owned process bundles differ')
    exit_value = launcher.get('exit')
    _scientific_require(type(session.get('exit_code')) is int and session['exit_code'] == 0
                        and isinstance(exit_value, dict) and type(exit_value.get('code')) is int and exit_value['code'] == 0
                        and 'signal' in exit_value and exit_value['signal'] is None and launcher.get('errors') == []
                        and all(launcher.get(key) is True for key in ('quit_requested', 'quit_delivered', 'main_attached', 'renderer_attached')),
                        'ordinary launcher Quit failed or incomplete')
    endpoints = launcher.get('endpoint_hashes')
    _scientific_keys(endpoints, ('node', 'renderer'))
    endpoint_listeners = set()
    for value in endpoints.values():
        _scientific_keys(value, ('sha256', 'host', 'port'))
        _scientific_hash(value['sha256'])
        endpoint_listeners.update(listener_list([{'host': value['host'], 'port': value['port']}]))
    _scientific_require(len({p for _, p in endpoint_listeners}) == 2, 'launcher endpoints must be distinct')
    provisional = launcher.get('provisional_quit_transport_errors')
    observations = launcher.get('socket_error_observations')
    _scientific_require(isinstance(provisional, list) and len(provisional) <= 20
                        and isinstance(observations, list) and len(observations) <= 20, 'missing bounded transport observations')
    for value in provisional:
        _scientific_keys(value, ('channel', 'message', 'phase'))
        _scientific_require(value['channel'] in ('node', 'renderer') and value['phase'] in ('requested', 'delivered')
                            and value['message'] == 'Owned socket transport failed', 'unexpected Quit transport error')
    for value in observations:
        _scientific_keys(value, ('channel', 'phase', 'controller_close_requested'))
        _scientific_require(value['channel'] in ('node', 'renderer') and value['phase'] in ('requested', 'delivered')
                            and type(value['controller_close_requested']) is bool, 'unexpected socket failure before Quit')
    shutdown_ports, shutdown_listeners = port_list(shutdown.get('ports')), listener_list(shutdown.get('listeners'))
    _scientific_require(type(shutdown.get('recorded_processes')) is int and shutdown['recorded_processes'] == len(records)
                        and ports <= shutdown_ports and listeners | endpoint_listeners <= shutdown_listeners
                        and shutdown_ports == {p for _, p in shutdown_listeners}
                        and type(shutdown.get('sockets_removed')) is int and shutdown['sockets_removed'] >= len(sockets)
                        and shutdown.get('quit_transport_errors') == provisional,
                        'shutdown ownership witnesses differ')

def scientific_references(expected):
    """Enumerate only the caller's explicit, hash-bound local evidence inputs."""
    _scientific_keys(expected, ('format', 'version', 'candidate_commit', 'harness_commit',
        'manifest_sha256', 'validator_sha256', 'bundle_inventory_sha256', 'candidate_manifest',
        'fixture_receipt', 'oracle', 'source_h5', 'source_artifacts', 'prerequisites', 'runs'))
    _scientific_require(expected['format'] == 'disco-scientific-expectation'
                        and type(expected['version']) is int and expected['version'] == 1, 'unknown expectation format')
    _scientific_require(isinstance(expected['runs'], list) and len(expected['runs']) == 2,
                        'exactly two organization runs are required')
    _scientific_require(isinstance(expected['source_artifacts'], dict)
                        and isinstance(expected['prerequisites'], dict), 'source bindings must be mappings')
    refs = [expected[name] for name in ('candidate_manifest', 'fixture_receipt', 'oracle', 'source_h5')]
    refs += list(expected['source_artifacts'].values()) + list(expected['prerequisites'].values())
    for run in expected['runs']:
        _scientific_keys(run, ('receipt', 'gate', 'readback', 'reopened_readback', 'sqlite', 'mat'))
        refs += list(run.values())
    _scientific_require(len(refs) <= 64, 'too many evidence inputs')
    result = {}
    for ref in refs:
        _scientific_keys(ref, ('path', 'sha256'))
        name = ref['path']
        _scientific_require(isinstance(name, str) and name and not Path(name).is_absolute()
                            and '\\' not in name and all(part not in ('', '.', '..') for part in name.split('/')),
                            'evidence paths must be canonical relative paths')
        digest = _scientific_hash(ref['sha256'])
        _scientific_require(name not in result, 'evidence paths must not be reused')
        result[name] = digest
    return result


def validate_scientific_coverage(manifest_raw, expected, artifacts, *, validator_sha256, profile):
    """Pure coverage/provenance validation; never runs a harness or grants release approval.

    Expected identities must come from the reviewer, not from the candidate's
    receipt. Hashes bind evidence bytes; they do not authenticate its author or
    prove that arbitrary candidate-controlled JSON describes a real execution.
    """
    _scientific_require(profile in SCIENTIFIC_PROFILES, 'unknown coverage profile')
    refs = scientific_references(expected)
    for field in ('candidate_commit', 'harness_commit'):
        _scientific_hash(expected[field], 40)
    for field in ('manifest_sha256', 'validator_sha256', 'bundle_inventory_sha256'):
        _scientific_hash(expected[field])
    _scientific_require(hashlib.sha256(manifest_raw).hexdigest() == expected['manifest_sha256'], 'manifest hash differs')
    _scientific_require(validator_sha256 == expected['validator_sha256'], 'validator hash differs')
    _scientific_require(isinstance(artifacts, dict) and set(artifacts) == set(refs), 'evidence input set differs')
    _scientific_require(all(isinstance(raw, bytes) for raw in artifacts.values())
                        and sum(map(len, artifacts.values())) <= SCIENTIFIC_INPUT_LIMIT, 'evidence input byte budget exceeded')
    for name, digest in refs.items():
        raw = artifacts[name]
        _scientific_require(isinstance(raw, bytes) and 0 < len(raw) <= SCIENTIFIC_ARTIFACT_LIMIT,
                            'missing or oversized evidence artifact')
        _scientific_require(hashlib.sha256(raw).hexdigest() == digest, 'evidence artifact hash differs')
    def document(ref):
        value = _scientific_json(artifacts[ref['path']])
        _scientific_require(isinstance(value, dict), 'evidence document must be an object')
        return value
    manifest = _scientific_json(manifest_raw)
    _scientific_keys(manifest, ('format', 'version', 'organization', 'profiles'))
    _scientific_require(manifest['format'] == 'disco-scientific-scenarios'
                        and type(manifest['version']) is int and manifest['version'] == 1, 'unknown scenario manifest')
    organization = manifest['organization']
    _scientific_keys(organization, ('receipt_format', 'receipt_version', 'required_runs', 'steps', 'source_artifacts', 'prerequisites'))
    _scientific_require(organization['required_runs'] == 2 and type(organization['required_runs']) is int,
                        'organization baseline requires two runs')
    steps = organization['steps']
    _scientific_require(isinstance(steps, list) and len(steps) == 16 and len(set(steps)) == 16, 'complete organization step set required')
    _scientific_keys(manifest['profiles'], SCIENTIFIC_PROFILES)
    baseline = manifest['profiles']['organization-baseline-v1']
    extended = manifest['profiles']['scientific-qualification-v1']
    _scientific_keys(baseline, ('scenarios',))
    _scientific_keys(extended, ('extends', 'unsupported_scenarios'))
    _scientific_require(extended['extends'] == 'organization-baseline-v1'
                        and isinstance(extended['unsupported_scenarios'], list)
                        and len(extended['unsupported_scenarios']) == 4, 'full scientific gaps must remain explicit')
    ids = set()
    _scientific_require(isinstance(baseline['scenarios'], list), 'organization scenarios must be a list')
    for scenario in baseline['scenarios']:
        _scientific_keys(scenario, ('id', 'steps'))
        _scientific_require(isinstance(scenario['steps'], list) and scenario['steps']
                            and set(scenario['steps']) <= set(steps), 'scenario has no supported steps')
        _scientific_require(isinstance(scenario['id'], str) and scenario['id'] and scenario['id'] not in ids, 'invalid or duplicate scenario ID')
        ids.add(scenario['id'])
    _scientific_require(len(ids) == 7, 'complete organization scenario set required')
    for scenario in extended['unsupported_scenarios']:
        _scientific_keys(scenario, ('id', 'reason'))
        _scientific_require(isinstance(scenario['id'], str) and scenario['id'] and scenario['id'] not in ids and isinstance(scenario['reason'], str)
                            and scenario['reason'], 'invalid unsupported scenario')
        ids.add(scenario['id'])
    _scientific_keys(expected['source_artifacts'], organization['source_artifacts'])
    _scientific_keys(expected['prerequisites'], organization['prerequisites'])
    candidate = document(expected['candidate_manifest'])
    _scientific_require(candidate.get('source_commit') == expected['candidate_commit']
                        and candidate.get('source_dirty') is False, 'candidate manifest identity differs')
    fixture, oracle = document(expected['fixture_receipt']), document(expected['oracle'])
    _scientific_require(fixture.get('format') == 'disco-organization-fixture' and type(fixture.get('version')) is int and fixture.get('version') == 1
                        and fixture.get('status') == 'passed' and fixture.get('parser_preflight', {}).get('status') == 'passed',
                        'fixture or parser preflight did not pass')
    _scientific_require(fixture.get('h5_sha256') == expected['source_h5']['sha256']
                        and fixture.get('oracle_sha256') == expected['oracle']['sha256']
                        and fixture.get('generator_sha256') == expected['source_artifacts']['tools/organization_e2e_fixture.py']['sha256'],
                        'fixture bytes, oracle or generator differ')
    _scientific_require(oracle.get('format') == 'disco-organization-oracle' and type(oracle.get('version')) is int and oracle.get('version') == 1
                        and oracle.get('namespace') == fixture.get('namespace')
                        and oracle.get('sample_count') == 256 and oracle.get('sample_rate') == 10000
                        and oracle.get('units') == 'pA' and len(oracle.get('epochs', [])) == 63,
                        'unsupported organization oracle')
    receipt_hashes, roots, projects, sessions = set(), set(), set(), set()
    for run in expected['runs']:
        receipt, gate = document(run['receipt']), document(run['gate'])
        _scientific_require(run['receipt']['sha256'] not in receipt_hashes, 'one receipt cannot count as two runs')
        receipt_hashes.add(run['receipt']['sha256'])
        _scientific_require(receipt.get('format') == organization['receipt_format']
                            and type(receipt.get('version')) is int and receipt.get('version') == organization['receipt_version']
                            and receipt.get('status') == 'passed' and receipt.get('failures') == []
                            and 'failure_cleanup' not in receipt, 'native run failed, incomplete or has failure cleanup')
        _scientific_require(receipt.get('execution_gate_version') == 2
                            and gate.get('format') == 'disco-organization-execution-gate' and type(gate.get('version')) is int and gate.get('version') == 2
                            and gate.get('status') == 'passed' and gate.get('parent_review') == 'approved', 'reviewed execution gate is missing')
        for field in ('candidate_commit', 'harness_commit', 'bundle_inventory_sha256'):
            _scientific_require(receipt.get(field) == gate.get(field) == expected[field], field + ' differs')
        _scientific_require(receipt.get('gate_sha256') == run['gate']['sha256']
                            and receipt.get('fixture_receipt_sha256') == gate.get('fixture_receipt_sha256')
                            == expected['fixture_receipt']['sha256'], 'gate or fixture receipt differs')
        _scientific_require(gate.get('harness_files') == {name: ref['sha256'] for name, ref in expected['source_artifacts'].items()},
                            'reviewed harness source artifacts differ')
        _scientific_keys(gate.get('evidence'), organization['prerequisites'])
        for name, ref in expected['prerequisites'].items():
            proof = gate['evidence'][name]
            _scientific_require(proof.get('sha256') == ref['sha256'] and proof.get('status') == 'passed'
                                and proof.get('candidate_commit') == expected['candidate_commit'], 'prerequisite binding differs')
        checks = receipt.get('checks')
        _scientific_require(isinstance(checks, list) and [row.get('name') for row in checks] == steps,
                            'missing, duplicate, unexpected or reordered organization steps')
        _scientific_require(all(row.get('status') == 'passed' and isinstance(row.get('evidence'), dict) for row in checks),
                            'required organization step did not pass')
        evidence = {row['name']: row['evidence'] for row in checks}
        root, project = receipt.get('fixture_root'), evidence['project'].get('project_uuid')
        _scientific_require(isinstance(root, str) and Path(root).is_absolute()
                            and os.path.normpath(root) == root and root not in roots,
                            'fresh distinct fixture roots required')
        _scientific_require(_scientific_uuid(project) and project not in projects,
                            'fresh distinct project identities required')
        roots.add(root); projects.add(project)
        process_sessions = receipt.get('process_sessions')
        _scientific_require(isinstance(process_sessions, list) and len(process_sessions) == 2, 'two exited process sessions required')
        for session, quit_name in zip(process_sessions, ('first-quit', 'final-quit')):
            _scientific_process_session(session, evidence[quit_name], root)
            identity = session.get('session_id')
            _scientific_require(_scientific_uuid(identity)
                                and identity not in sessions and type(session.get('exit_code')) is int and session.get('exit_code') == 0
                                and session.get('records') and session.get('launcher', {}).get('errors') == [],
                                'process sessions are reused, failed or missing ownership records')
            sessions.add(identity)
        _scientific_require(evidence['launch'].get('session_id') == process_sessions[0]['session_id'], 'launch session differs')
        for name in ('first-quit', 'final-quit'):
            shutdown = evidence[name]
            _scientific_require(type(shutdown.get('exit_code')) is int and shutdown.get('exit_code') == 0 and all(shutdown.get(key) is True for key in
                ('pid_creation_time_verified', 'actual_child_preferences_verified', 'runtime_admission_retired', 'root_service_record_removed')),
                'ordinary cleanup is not proven')
        _scientific_require(evidence['immutability'].get('bundle_and_sources_unchanged') is True, 'resources changed')
        _scientific_require(all(evidence['clone'].get(key) is True for key in
            ('fresh_owned_home', 'clone_inventory_equal', 'managed_generation_prepared'))
            and all(evidence['preflight'].get(key) is True for key in
            ('source_clean', 'source_package_fixture_bound', 'prerequisite_evidence_verified')),
            'clean isolated execution missing')
        imported = evidence['import']
        _scientific_require(imported.get('source_sha256') == expected['source_h5']['sha256'] and imported.get('epochs') == 63
                            and _scientific_uuid(imported.get('managed_library_uuid')),
                            'import identity or membership differs')
        _scientific_require(evidence['tree-selection'].get('exact_ids') == oracle['selection_ids']
                            and evidence['group-save'].get('exact_targets') == oracle['tag_ids'], 'selection or group membership differs')
        tree, group = evidence['tree-selection'], evidence['group-save']
        _scientific_require(tree.get('first_page_selected') == oracle['selection_ids'][:1]
                            and tree.get('second_page_selected') == oracle['selection_ids'][1:]
                            and isinstance(tree.get('branch_revision'), str) and tree['branch_revision']
                            and tree.get('off_page_rows_not_assumed_present') is True, 'paged tree selection evidence differs')
        _scientific_require(group.get('opaque_group_save_observed') is True and group.get('actual_tree_editor') is True
                            and _scientific_uuid(group.get('operation_uuid')) and _scientific_uuid(group.get('profile_uuid'))
                            and isinstance(group.get('tag'), str) and group['tag']
                            and group.get('negative_control') == oracle['epochs'][0]['uuid'], 'actual group editor evidence differs')
        trace = evidence['trace']; epoch = oracle['epochs'][60]
        observed = trace.get('observed_renderer_trace')
        _scientific_require(isinstance(observed, dict) and type(observed.get('request_id')) is int and observed['request_id'] > 0
                            and isinstance(observed.get('url'), str), 'renderer trace request is missing')
        url = urlsplit(observed['url'])
        owned_listeners = {(row['host'], row['port']) for row in evidence['first-quit']['listeners']}
        _scientific_require(url.scheme == 'http' and (url.hostname, url.port) in owned_listeners
                            and url.username is None and url.password is None and not url.fragment
                            and url.path == '/api/epochs/' + epoch['uuid'] + '/trace'
                            and trace.get('supplemental_raw_window') == {'start': 17, 'count': 127},
                            'renderer trace endpoint or raw sample window differs')
        _scientific_require(trace.get('epoch_uuid') == epoch['uuid'] and trace.get('rendered_canvas') is True
                            and trace.get('analytic_exact') is True
                            and trace.get('observed_renderer_trace', {}).get('session_id') == process_sessions[0]['session_id']
                            and trace.get('actual_cursor_readout') == {'sample': 17, 'time_seconds': .0017,
                                'value': epoch['ordinal'] + 17 / 256, 'units': 'pA'}, 'rendered trace evidence differs')
        _scientific_require(all(evidence['reopen'].get(key) is True for key in
            ('same_project_uuid', 'new_session', 'tags_and_exports_persisted', 'trace_exact')), 'cold reopen evidence missing')
        exports = evidence['export'].get('formats')
        _scientific_keys(exports, ('wheeler-sqlite', 'matlab-mat'))
        for format_name, artifact_name in (('wheeler-sqlite', 'sqlite'), ('matlab-mat', 'mat')):
            exported = exports[format_name]
            _scientific_require(exported.get('sha256') == run[artifact_name]['sha256']
                                and exported.get('epoch_count') == 63 and exported.get('automatic_download') is True,
                                'downloaded export identity or membership differs')
        for step, reference in (('readback', 'readback'), ('reopened-readback', 'reopened_readback')):
            readback = document(run[reference])
            _scientific_require(evidence[step] == readback and readback.get('status') == 'passed'
                                and readback.get('epochs') == 63 and readback.get('project_uuid') == project
                                and readback.get('managed_sources_checked') == 1
                                and readback.get('managed_library_uuid') == imported.get('managed_library_uuid'), 'independent readback differs')
            _scientific_require(all(readback.get(key) is True for key in ('all_samples_exact', 'sqlite_integrity',
                'sqlite_group_tag_membership', 'mat_group_tag_membership', 'mat_plain_file',
                'exported_identity_time_units_count_source_and_parameters_exact', 'complete_mat_hierarchy_exact',
                'zero_stimuli', 'mat_chronological_sequence_exact')), 'readback contains incomplete scientific checks')
            _scientific_require(readback.get('sqlite_sha256') == run['sqlite']['sha256']
                                and readback.get('mat_sha256') == run['mat']['sha256'], 'readback export bytes differ')
    rows = [{'id': row['id'], 'status': 'passed', 'runs': 2} for row in baseline['scenarios']]
    gaps = [{'id': row['id'], 'status': 'blocked', 'reason': row['reason']} for row in extended['unsupported_scenarios']]
    return {'format': 'disco-scientific-coverage', 'version': 1, 'profile': profile,
            'status': 'passed' if profile == 'organization-baseline-v1' else 'blocked',
            'candidate_commit': expected['candidate_commit'], 'harness_commit': expected['harness_commit'],
            'manifest_sha256': expected['manifest_sha256'], 'validator_sha256': validator_sha256,
            'run_receipt_sha256': sorted(receipt_hashes), 'scenarios': rows + (gaps if profile == 'scientific-qualification-v1' else []),
            'full_scientific_gaps': gaps, 'qualification': 'none', 'independent_review': 'not-performed',
            'limits': ['Coverage and hash bindings only; no native execution or numerical replay.',
                       'Expected identities and execution provenance require independent review; candidate-controlled JSON is not approval.',
                       'Orderly reopen is not crash recovery. Existing PR, performance and release gates remain unchanged.']}


def read_scientific_coverage(manifest_path, expected_path, *, validator_sha256, profile):
    """Read bounded retained evidence; never follow its native project pointers."""
    def read(path):
        path = Path(path).absolute()
        _scientific_require(os.path.normpath(path) == str(path), 'evidence must be canonical regular files')
        # Bind every path component to a descriptor: checking resolve()/is_file()
        # before opening leaves both the leaf and its ancestors replaceable.
        descriptor = None
        try:
            descriptor = os.open(path.anchor, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            for component in path.parts[1:-1]:
                child = os.open(component, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=descriptor)
                os.close(descriptor); descriptor = child
            child = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=descriptor)
            os.close(descriptor); descriptor = child
            _scientific_require(stat.S_ISREG(os.fstat(descriptor).st_mode), 'evidence must be canonical regular files')
            with os.fdopen(descriptor, 'rb') as stream:
                descriptor = None
                raw = stream.read(SCIENTIFIC_ARTIFACT_LIMIT + 1)
        except OSError as error:
            raise ValueError('Scientific coverage: evidence must be canonical regular files') from error
        finally:
            if descriptor is not None:
                os.close(descriptor)
        _scientific_require(0 < len(raw) <= SCIENTIFIC_ARTIFACT_LIMIT, 'empty or oversized evidence artifact')
        return raw
    expected_path = Path(expected_path).absolute()
    expected_raw = read(expected_path)
    expected = _scientific_json(expected_raw)
    refs = scientific_references(expected)
    artifacts, total = {}, 0
    for name in refs:
        raw = read(expected_path.parent / name)
        total += len(raw)
        _scientific_require(total <= SCIENTIFIC_INPUT_LIMIT, 'evidence input byte budget exceeded')
        artifacts[name] = raw
    result = validate_scientific_coverage(read(manifest_path), expected, artifacts,
                                         validator_sha256=validator_sha256, profile=profile)
    result['expectation_sha256'] = hashlib.sha256(expected_raw).hexdigest()
    return result


def matching_verification_plan(original, verified):
    if verified == original:
        return True
    # Explicit extended qualification adds an explanation even when source
    # changes already require every suite. It must not change any requirement.
    flags = ('build_required', 'updater', 'database', 'packaging', 'full_ui')
    if not all(original.get(flag) is True and verified.get(flag) is True for flag in flags):
        return False
    reasons = verified.get('risk_reasons')
    original_reasons = original.get('risk_reasons')
    if (not isinstance(reasons, dict) or not isinstance(original_reasons, dict)
            or 'extended' in original_reasons
            or reasons.get('extended') != ['Explicit extended qualification requested']):
        return False
    normalized = {**verified, 'risk_reasons': {key: value for key, value in reasons.items() if key != 'extended'}}
    return normalized == original


SMALL_ARCHIVE_LIMIT = 16 * 1024 * 1024
DIAGNOSTIC_ARCHIVE_LIMIT = 256 * 1024 * 1024
MEMBER_LIMIT = 8 * 1024 * 1024
API_BYTE_LIMIT = 4 * 1024 * 1024
ERROR_BYTE_LIMIT = 64 * 1024
API_TIMEOUT = 30
ARCHIVE_TIMEOUT = 120
COLLECTION_TIMEOUT = 60
COLLECTION_PAGE_LIMIT = 10
_ARTIFACT_CACHE = contextvars.ContextVar('publication_artifact_cache', default=None)


def _api_path(path):
    if not isinstance(path, str) or any(char.isspace() or ord(char) < 32 for char in path):
        raise ValueError('Expected a repository-relative GitHub API path')
    parsed = urlsplit(path)
    if (parsed.scheme or parsed.netloc or parsed.fragment
            or not re.fullmatch(r'repos/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/[^?]+', parsed.path)
            or any(part in ('.', '..') for part in unquote(parsed.path).split('/'))):
        raise ValueError('Expected a repository-relative GitHub API path')
    return parsed


def _gh_get(path, output, *, limit, timeout, label='CI evidence request'):
    """Bound one GET's wall time and both pipes; never emit credential/error text."""
    _api_path(path)
    if (type(limit) is not int or limit <= 0 or type(timeout) not in (int, float)
            or not math.isfinite(timeout) or timeout <= 0):
        raise ValueError('CI transport requires positive finite byte and time bounds')
    deadline = time.monotonic() + timeout
    process = subprocess.Popen(['gh', 'api', '--hostname', 'github.com', '--method', 'GET', path],
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    size, errors, digest = 0, 0, hashlib.sha256()
    try:
        with selectors.DefaultSelector() as pending:
            pending.register(process.stdout, selectors.EVENT_READ, 'stdout')
            pending.register(process.stderr, selectors.EVENT_READ, 'stderr')
            while pending.get_map():
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise ValueError(label + ' timed out')
                for key, _ in pending.select(remaining):
                    block = os.read(key.fd, 64 * 1024)
                    if not block:
                        pending.unregister(key.fileobj)
                    elif key.data == 'stdout':
                        size += len(block)
                        if size > limit:
                            raise ValueError('CI evidence response exceeds its actual-byte transport bound')
                        output.write(block)
                        digest.update(block)
                    else:
                        errors += len(block)
                        if errors > ERROR_BYTE_LIMIT:
                            raise ValueError('CI evidence error output exceeds its transport bound')
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise ValueError(label + ' timed out')
            try:
                status = process.wait(timeout=remaining)
            except subprocess.TimeoutExpired as error:
                raise ValueError(label + ' timed out') from error
            if status != 0:
                raise ValueError(label + ' failed')
    finally:
        try:
            if process.poll() is None:
                process.kill()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired as error:
                    raise ValueError('CI evidence transport cleanup unconfirmed') from error
        finally:
            process.stdout.close()
            process.stderr.close()
    return size, digest.hexdigest()


def api(path, *, timeout=None):
    output = io.BytesIO()
    _gh_get(path, output, limit=API_BYTE_LIMIT, timeout=API_TIMEOUT if timeout is None else timeout)
    def unique(pairs):
        value = {}
        for key, item in pairs:
            if key in value:
                raise ValueError('GitHub response contains duplicate JSON fields')
            value[key] = item
        return value
    def nonfinite(_value):
        raise ValueError('GitHub response contains a nonfinite number')
    def finite_float(value):
        number = float(value)
        if not math.isfinite(number):
            nonfinite(value)
        return number
    try:
        return json.loads(output.getvalue(), object_pairs_hook=unique,
                          parse_constant=nonfinite, parse_float=finite_float)
    except RecursionError as error:
        raise ValueError('GitHub response nesting exceeds the parser limit') from error


def api_pages(path, field):
    """Read a complete bounded GitHub collection with total_count and stable IDs."""
    parsed = _api_path(path)
    query = parse_qsl(parsed.query, keep_blank_values=True)
    if (any(key in ('page', 'per_page') for key, _ in query)
            or field not in ('artifacts', 'jobs', 'workflow_runs')):
        raise ValueError('Collection reader requires an unpaged supported endpoint')
    deadline = time.monotonic() + COLLECTION_TIMEOUT
    rows, seen, total = [], set(), None
    for page in range(1, COLLECTION_PAGE_LIMIT + 1):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise ValueError('GitHub collection timed out')
        suffix = urlencode([*query, ('per_page', 100), ('page', page)])
        value = api(parsed.path + '?' + suffix, timeout=min(API_TIMEOUT, remaining))
        count = value.get('total_count') if isinstance(value, dict) else None
        batch = value.get(field) if isinstance(value, dict) else None
        if (type(count) is not int or not 0 <= count <= COLLECTION_PAGE_LIMIT * 100
                or not isinstance(batch, list) or len(batch) > 100):
            raise ValueError('Malformed or oversized GitHub collection')
        if total is not None and count != total:
            raise ValueError('GitHub collection changed during pagination')
        total = count
        for row in batch:
            identity = row.get('id') if isinstance(row, dict) else None
            if type(identity) is not int or identity <= 0 or identity in seen:
                raise ValueError('Missing or duplicate GitHub collection identity')
            seen.add(identity)
        rows.extend(batch)
        if len(rows) == total:
            if time.monotonic() >= deadline:
                raise ValueError('GitHub collection timed out')
            return rows
        if len(rows) > total or len(batch) < 100:
            raise ValueError('GitHub collection is truncated or inconsistent')
    raise ValueError('GitHub collection exceeds its page bound')


@contextlib.contextmanager
def _artifact_scope():
    # Each publication check obtains fresh evidence; no cache survives a recheck.
    with tempfile.TemporaryDirectory(prefix='disco-ci-proof-') as folder:
        token = _ARTIFACT_CACHE.set((Path(folder), {}))
        try:
            yield
        finally:
            _ARTIFACT_CACHE.reset(token)


def _archive_metadata(row, limit):
    declared = row.get('size_in_bytes')
    expected = row.get('digest')
    if type(declared) is not int or not 0 < declared <= limit:
        raise ValueError('CI proof artifact exceeds its transport bound or lacks a valid size')
    if expected is not None and (not isinstance(expected, str) or
            not re.fullmatch(r'sha256:[0-9a-f]{64}', expected)):
        raise ValueError('Malformed CI artifact digest')
    return declared, expected


def _download_archive(repository, row, target, limit):
    declared, expected = _archive_metadata(row, limit)
    with target.open('wb') as output:
        size, digest = _gh_get(f'repos/{repository}/actions/artifacts/{row["id"]}/zip', output,
                              limit=limit, timeout=ARCHIVE_TIMEOUT, label='CI proof artifact download')
    if size != declared:
        raise ValueError('CI proof artifact size differs from its declared bytes')
    if expected is not None and expected != 'sha256:' + digest:
        raise ValueError('CI proof artifact digest differs')


def _expected_artifact_origin(repository, run, name):
    if not isinstance(run, dict) or not all(isinstance(run.get(key), dict) for key in ('repository', 'head_repository')):
        raise ValueError('Exact artifact reading requires complete expected run identity')
    expected = {'id': run.get('id'), 'repository_id': run['repository'].get('id'),
                'head_repository_id': run['head_repository'].get('id'), 'head_sha': run.get('head_sha')}
    if (any(type(expected[key]) is not int or expected[key] <= 0
            for key in ('id', 'repository_id', 'head_repository_id'))
            or type(run.get('run_attempt')) is not int or run['run_attempt'] <= 0
            or not isinstance(expected['head_sha'], str) or not re.fullmatch('[0-9a-f]{40}', expected['head_sha'])
            or run['repository'].get('full_name') != repository
            or not isinstance(name, str) or not re.fullmatch('[A-Za-z0-9][A-Za-z0-9_.-]{0,199}', name)
            or not name.endswith(f'-{run["id"]}-{run["run_attempt"]}')):
        raise ValueError('Exact artifact reading requires complete expected run identity and attempt name')
    return expected


def _artifact_member(repository, run, name, filename, *, exact):
    expected = _expected_artifact_origin(repository, run, name) if exact else None
    if _ARTIFACT_CACHE.get() is None:
        with _artifact_scope():
            return _artifact_member(repository, run, name, filename, exact=exact)
    endpoint = f'repos/{repository}/actions/runs/{run["id"]}/artifacts'
    rows = api_pages(endpoint, 'artifacts') if exact else api(endpoint + '?per_page=100')['artifacts']
    found = []
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get('name'), str) or not row['name']:
            raise ValueError('Malformed CI artifact name')
        if row['name'] == name:
            if type(row.get('expired')) is not bool:
                raise ValueError('Malformed CI artifact expiry')
            if not row['expired']:
                found.append(row)
    if len(found) != 1:
        raise ValueError(f'Missing or ambiguous CI artifact: {name}')
    row = found[0]
    if exact:
        origin = row.get('workflow_run')
        if (not isinstance(origin, dict)
                or any(type(origin.get(key)) is not type(value) or origin.get(key) != value for key, value in expected.items())
                or not isinstance(row.get('digest'), str) or not re.fullmatch('sha256:[0-9a-f]{64}', row['digest'])):
            raise ValueError('CI artifact does not bind the exact expected run, repository, head and digest')
    # Only the exact aggregate diagnostic family receives the larger disk budget.
    diagnostic = name == f'everyday-million-{run["id"]}-{run.get("run_attempt")}'
    limit = DIAGNOSTIC_ARCHIVE_LIMIT if diagnostic else SMALL_ARCHIVE_LIMIT
    folder, cache = _ARTIFACT_CACHE.get()
    # Validate each observation before lookup: integer and float keys can compare equal.
    declared, digest = _archive_metadata(row, limit)
    key = (repository, row['id'], declared, digest, limit)
    if key not in cache:
        target = folder / f'archive-{len(cache)}.zip'
        _download_archive(repository, row, target, limit)
        cache[key] = target
    # Read only one unique explicitly named member; never extract remote paths.
    with zipfile.ZipFile(cache[key]) as archive:
        members = [member for member in archive.infolist() if member.filename == filename]
        if len(members) != 1 or (exact and members[0].orig_filename != filename):
            raise ValueError('Missing or duplicate CI proof member')
        if members[0].file_size > MEMBER_LIMIT:
            raise ValueError('CI proof member exceeds its metadata bound')
        with archive.open(members[0]) as stream:
            raw = stream.read(MEMBER_LIMIT + 1)
        if len(raw) > MEMBER_LIMIT:
            raise ValueError('CI proof member exceeds its actual-byte metadata bound')
        return raw, row


def artifact_bytes(repository, run, name, filename):
    """Return exact member bytes and authenticated metadata, without decoding JSON.

    The caller still owns current-PR/attempt selection and strict payload validation.
    An attempt-suffixed artifact name is not independent proof of its producer job.
    """
    return _artifact_member(repository, run, name, filename, exact=True)


def artifact(repository, run, name, filename, *, with_digest=False):
    # Preserve the existing publication/reuse reader's parsed return contract.
    raw, _ = _artifact_member(repository, run, name, filename, exact=False)
    parsed = json.loads(raw)
    return (parsed, hashlib.sha256(raw).hexdigest()) if with_digest else parsed


def successful(run, path, source=None):
    if (run.get('path') != '.github/workflows/' + path
            or run.get('status') != 'completed' or run.get('conclusion') != 'success'
            or source is not None and run.get('head_sha') != source):
        raise ValueError(f'Required exact-source CI is missing, pending or failed: {path}')


def require_jobs(repository, run, names):
    jobs = api(f'repos/{repository}/actions/runs/{run["id"]}/attempts/{run["run_attempt"]}/jobs?per_page=100')['jobs']
    for name in names:
        matches = [job for job in jobs if job['name'] == name]
        if len(matches) != 1 or matches[0]['conclusion'] != 'success':
            raise ValueError(f'CI lacks required successful job: {name}')


def require_tag(repository, tag, source, *, allow_missing=False):
    refs = api(f'repos/{repository}/git/matching-refs/tags/{tag}')
    exact = [ref for ref in refs if ref['ref'] == 'refs/tags/' + tag]
    if not exact and allow_missing:
        return
    if len(exact) != 1:
        raise ValueError('Missing or ambiguous publication tag')
    target = exact[0]['object']
    if target['type'] == 'tag':
        target = api(f'repos/{repository}/git/tags/{target["sha"]}')['object']
    if target.get('type') != 'commit' or target.get('sha') != source:
        raise ValueError('Publication tag differs from the qualified source')


def require_source_ci(repository, source, candidate_run_id, verification_run_id=None):
    with _artifact_scope():
        return _require_source_ci(repository, source, candidate_run_id, verification_run_id)


def _require_source_ci(repository, source, candidate_run_id, verification_run_id=None):
    if repository not in {'maxwellsdm1867/Rieke-OS', 'maxwellsdm1867/disco'}:
        raise ValueError('Unexpected publication repository')
    if not isinstance(source, str) or not re.fullmatch('[0-9a-f]{40}', source):
        raise ValueError('Publication requires a full source commit')
    if not re.fullmatch('[1-9][0-9]*', str(candidate_run_id)):
        raise ValueError('Publication requires a successful desktop candidate run ID')
    if verification_run_id is not None and (not re.fullmatch('[1-9][0-9]*', str(verification_run_id))
            or str(verification_run_id) == str(candidate_run_id)):
        raise ValueError('Publication requires a separate desktop verification run ID')
    receipts = {}
    for workflow in ('workspace-ci.yml', 'everyday-million.yml'):
        rows = api(f'repos/{repository}/actions/workflows/{workflow}/runs?head_sha={source}&per_page=1')['workflow_runs']
        if not rows:
            raise ValueError(f'Missing exact-source CI: {workflow}')
        run = rows[0]  # The latest run must pass; never pick an older green run.
        successful(run, workflow, source)
        receipts[workflow] = run
    regression = artifact(repository, receipts['workspace-ci.yml'], 'adopted-architecture-plan', 'architecture-plan.json')
    if (regression.get('head') != source or regression.get('dirty') is not False
            or regression.get('selection') != 'all' or regression.get('source_changed') is not True):
        raise ValueError('Publication requires full_checks on the exact clean source, not a PR merge or documentation-only plan')
    require_jobs(repository, receipts['workspace-ci.yml'],
        ['Adopted architecture contract discovery', 'frontend', 'python',
         'Scoped desktop lifecycle contracts', 'Apple Silicon native project lifecycle and transfer'])
    run = receipts['everyday-million.yml']
    require_jobs(repository, run,
        ['Backend million query regression', 'Browser million workflow regression',
         'Actual million metadata query regression', 'macOS foreground trace regression'])
    # Read the bounded proof, never the full browser/native diagnostic archive.
    # Recompute the existing policy so a stale green comparison cannot qualify
    # changed, incomplete or incomparable trace observations.
    if __package__:
        from tools.benchmark_prepared_geometry import compare as compare_trace
    else:
        from benchmark_prepared_geometry import compare as compare_trace
    trace_name = f'trace-macos-proof-{run["id"]}-{run["run_attempt"]}'
    trace_before = artifact(repository, run, trace_name, 'baseline/receipt.json')
    trace_after = artifact(repository, run, trace_name, 'candidate/receipt.json')
    trace_comparison = artifact(repository, run, trace_name, 'comparison.json')
    if (trace_before.get('source_start', {}).get('commit') != '4de896f2e0b4ea966b5a428c3d2314f93fba935f'
            or trace_after.get('source_start', {}).get('commit') != source):
        raise ValueError('Foreground trace proof differs from the pinned baseline or publication source')
    expected_trace = compare_trace(trace_before, trace_after)
    if expected_trace.get('status') != 'passed' or trace_comparison != expected_trace:
        raise ValueError('Missing, failed or mismatched foreground trace comparison')
    name = f'everyday-million-{run["id"]}-{run["run_attempt"]}'
    candidate_digests = {}
    for filename in ('candidate/receipt.json', 'workflow-candidate/receipt.json'):
        receipt, candidate_digests[filename] = artifact(repository, run, name, filename, with_digest=True)
        start = receipt.get('source_start', {})
        if (receipt.get('status') != 'passed' or start.get('commit') != source
                or start.get('status') != '' or receipt.get('source_end') != start):
            raise ValueError('Benchmark evidence does not measure the exact clean publication source')
    for filename in ('pinned-comparison.json', 'previous-comparison.json',
                     'workflow-pinned-comparison.json', 'workflow-previous-comparison.json'):
        comparison = artifact(repository, run, name, filename)
        if comparison.get('status') != 'passed' or comparison.get('review_required') != []:
            raise ValueError('Publication is blocked by a missing or failed performance comparison')
        receipt_name = 'workflow-candidate/receipt.json' if filename.startswith('workflow-') else 'candidate/receipt.json'
        # Query comparisons identify the source through the exact receipt hash;
        # browser comparisons additionally declare its commit explicitly.
        if (comparison.get('candidate_commit', source) != source
                or filename.startswith('workflow-') and comparison.get('candidate_commit') != source
                or comparison.get('candidate_receipt_sha256') != candidate_digests[receipt_name]):
            raise ValueError('Performance comparison differs from the exact candidate receipt')
    candidate = api(f'repos/{repository}/actions/runs/{candidate_run_id}')
    if verification_run_id is None:
        successful(candidate, 'desktop-candidate.yml')
    elif (candidate.get('path') != '.github/workflows/desktop-candidate.yml'
            or candidate.get('status') != 'completed'):
        raise ValueError('Original desktop candidate must be completed in the required workflow')
    plan = artifact(repository, candidate, 'desktop-release-plan', 'release-plan.json')
    flags = ('updater', 'database', 'packaging', 'full_ui')
    if (plan.get('head') != source or plan.get('build_required') is not True
            or any(type(plan.get(flag)) is not bool for flag in flags)):
        raise ValueError('Candidate plan does not build the publication source')
    suites = ['smoke'] + [suite for flag, suite in
        [('updater', 'updater'), ('database', 'database'), ('packaging', 'packaging'), ('full_ui', 'ui')]
        if plan[flag]]
    proof = {'source_commit': source, 'regression_run': receipts['workspace-ci.yml']['id'],
             'million_run': run['id'], 'candidate_run': candidate['id']}
    if verification_run_id is None:
        require_jobs(repository, candidate, ['build', *[f'Verify {suite}' for suite in suites]])
        return proof
    # A repaired test harness may verify immutable original build bytes. It does
    # not replace the original build or relax exact-source/performance gates.
    if candidate.get('id') != int(candidate_run_id):
        raise ValueError('Original candidate run identity differs')
    require_jobs(repository, candidate, ['build'])
    verification = api(f'repos/{repository}/actions/runs/{verification_run_id}')
    successful(verification, 'desktop-candidate.yml')
    if verification.get('id') != int(verification_run_id):
        raise ValueError('Verification run identity differs')
    harness = verification.get('head_sha')
    if not isinstance(harness, str) or not re.fullmatch('[0-9a-f]{40}', harness):
        raise ValueError('Verification requires an exact harness commit')
    verified_plan = artifact(repository, verification, 'desktop-release-plan', 'release-plan.json')
    if (not matching_verification_plan(plan, verified_plan) or verified_plan.get('build_required') is not True
            or any(type(verified_plan.get(flag)) is not bool for flag in flags)):
        raise ValueError('Verification plan differs from the original exact-source candidate plan')
    require_jobs(repository, verification, [f'Verify {suite}' for suite in suites])
    descriptor = artifact(repository, candidate, 'desktop-release-metadata', 'desktop-release.json')
    archive = descriptor.get('archive', {})
    if (descriptor.get('source_commit') != source or descriptor.get('source_dirty') is not False
            or not isinstance(archive, dict) or not isinstance(archive.get('filename'), str)
            or not re.fullmatch(r'Disco-[0-9]+\.[0-9]+\.[0-9]+-arm64\.zip', archive['filename'])
            or not isinstance(archive.get('sha256'), str)
            or not re.fullmatch('[0-9a-f]{64}', archive['sha256'])
            or type(archive.get('size')) is not int or archive['size'] <= 0):
        raise ValueError('Original candidate metadata lacks an exact clean archive identity')
    for suite in suites:
        provenance = artifact(repository, verification, f'desktop-proof-{suite}',
                              'desktop-verification-provenance.json')
        inventory = provenance.get('artifacts')
        measured = inventory.get(archive['filename']) if isinstance(inventory, dict) else None
        if (provenance.get('format') != 'rieke-desktop-verification'
                or provenance.get('source_commit') != source
                or str(provenance.get('candidate_run_id')) != str(candidate_run_id)
                or provenance.get('suite') != suite or provenance.get('harness_commit') != harness
                or not isinstance(measured, dict) or measured.get('sha256') != archive['sha256']
                or type(measured.get('size')) is not int or measured['size'] != archive['size']):
            raise ValueError(f'Verification provenance does not bind the original archive and harness: {suite}')
    return {**proof, 'verification_run': verification['id']}

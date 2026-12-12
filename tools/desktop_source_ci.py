"""Read-only publication gate for exact-source GitHub regression evidence."""
from __future__ import annotations

import contextlib
import contextvars
import hashlib
import json
import os
import re
import subprocess
import zipfile
import tempfile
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
    return json.loads(raw, object_pairs_hook=unique, parse_constant=nonfinite)


def _scientific_keys(value, names):
    _scientific_require(isinstance(value, dict) and set(value) == set(names), 'missing or unknown fields')


def _scientific_hash(value, length=64):
    _scientific_require(isinstance(value, str) and re.fullmatch('[0-9a-f]{' + str(length) + '}', value),
                        'invalid expected identity')
    return value


def _scientific_uuid(value):
    return isinstance(value, str) and re.fullmatch('[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', value)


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
        for session in process_sessions:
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
        trace = evidence['trace']; epoch = oracle['epochs'][60]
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
        _scientific_require(path.resolve(strict=True) == path and not path.is_symlink() and path.is_file(),
                            'evidence must be canonical regular files')
        with path.open('rb') as stream:
            raw = stream.read(SCIENTIFIC_ARTIFACT_LIMIT + 1)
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


def api(path):
    return json.loads(subprocess.check_output(['gh', 'api', path], text=True))


SMALL_ARCHIVE_LIMIT = 16 * 1024 * 1024
DIAGNOSTIC_ARCHIVE_LIMIT = 256 * 1024 * 1024
MEMBER_LIMIT = 8 * 1024 * 1024
_ARTIFACT_CACHE = contextvars.ContextVar('publication_artifact_cache', default=None)


@contextlib.contextmanager
def _artifact_scope():
    # Each publication check obtains fresh evidence; no cache survives a recheck.
    with tempfile.TemporaryDirectory(prefix='disco-ci-proof-') as folder:
        token = _ARTIFACT_CACHE.set((Path(folder), {}))
        try:
            yield
        finally:
            _ARTIFACT_CACHE.reset(token)


def _download_archive(repository, row, target, limit):
    declared = row.get('size_in_bytes')
    expected = row.get('digest')
    if type(declared) is not int or not 0 < declared <= limit:
        raise ValueError('CI proof artifact exceeds its transport bound or lacks a valid size')
    if expected is not None and (not isinstance(expected, str) or
            not re.fullmatch(r'sha256:[0-9a-f]{64}', expected)):
        raise ValueError('Malformed CI artifact digest')
    size, digest = 0, hashlib.sha256()
    with tempfile.TemporaryFile() as errors, target.open('wb') as output:
        process = subprocess.Popen(['gh', 'api',
            f'repos/{repository}/actions/artifacts/{row["id"]}/zip'],
            stdout=subprocess.PIPE, stderr=errors)
        try:
            while True:
                block = process.stdout.read(1024 * 1024)
                if not block:
                    break
                size += len(block)
                if size > limit:
                    raise ValueError('CI proof artifact exceeds its actual-byte transport bound')
                digest.update(block)
                output.write(block)
            if process.wait() != 0:
                raise ValueError('CI proof artifact download failed')
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
            process.stdout.close()
    if size != declared:
        raise ValueError('CI proof artifact size differs from its declared bytes')
    if expected is not None and expected != 'sha256:' + digest.hexdigest():
        raise ValueError('CI proof artifact digest differs')


def artifact(repository, run, name, filename, *, with_digest=False):
    if _ARTIFACT_CACHE.get() is None:
        with _artifact_scope():
            return artifact(repository, run, name, filename, with_digest=with_digest)
    rows = api(f'repos/{repository}/actions/runs/{run["id"]}/artifacts?per_page=100')['artifacts']
    found = [row for row in rows if row['name'] == name and not row['expired']]
    if len(found) != 1:
        raise ValueError(f'Missing or ambiguous CI artifact: {name}')
    # Only the exact aggregate diagnostic family receives the larger disk budget.
    diagnostic = name == f'everyday-million-{run["id"]}-{run.get("run_attempt")}'
    limit = DIAGNOSTIC_ARCHIVE_LIMIT if diagnostic else SMALL_ARCHIVE_LIMIT
    row = found[0]
    folder, cache = _ARTIFACT_CACHE.get()
    key = (repository, row['id'], row.get('size_in_bytes'), row.get('digest'), limit)
    if key not in cache:
        target = folder / f'archive-{len(cache)}.zip'
        _download_archive(repository, row, target, limit)
        cache[key] = target
    # Read only one unique explicitly named member; never extract remote paths.
    with zipfile.ZipFile(cache[key]) as archive:
        members = [member for member in archive.infolist() if member.filename == filename]
        if len(members) != 1:
            raise ValueError('Missing or duplicate CI proof member')
        if members[0].file_size > MEMBER_LIMIT:
            raise ValueError('CI proof member exceeds its metadata bound')
        with archive.open(members[0]) as stream:
            raw = stream.read(MEMBER_LIMIT + 1)
        if len(raw) > MEMBER_LIMIT:
            raise ValueError('CI proof member exceeds its actual-byte metadata bound')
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

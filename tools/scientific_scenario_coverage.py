"""Validate a frozen, independently selected cohort of retained native evidence."""
from datetime import datetime
import hashlib
import json
import math
import os
from pathlib import Path
import stat

import scientific_scenario_readbacks as readbacks
import scientific_scenario_recovery as recovery
import scientific_scenario_runs as runs

PROFILES = {'agent-native-feasibility-v2': 2, 'scientific-qualification-v2': 2,
            'scientific-qualification-v3': 3}
MODULES = ('coverage', 'readbacks', 'recovery', 'runs')
TASK = 'Task05.live-selection-frozen-browse'
FAULT = 'D2.interrupted-monitor-recovery'
LIMIT = 16 * 1024 * 1024


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def digest(value):
    return sha(json.dumps(value, sort_keys=True, separators=(',', ':')).encode())


def decode(raw):
    def unique(pairs):
        require(len(pairs) <= 4096 and len(dict(pairs)) == len(pairs), 'duplicate or excessive keys')
        return dict(pairs)

    def check(value, depth):
        require(depth <= 48, 'JSON depth')
        if isinstance(value, float):
            require(math.isfinite(value), 'nonfinite number')
        if isinstance(value, (list, dict)):
            require(len(value) <= 65536, 'oversize collection')
            for child in (value.values() if isinstance(value, dict) else value):
                check(child, depth + 1)

    result = json.loads(raw.decode('utf8'), object_pairs_hook=unique)
    check(result, 0)
    return result


class Evidence:
    """Read only canonical, non-linked ordinary files below the expectation."""
    def __init__(self, root):
        self.root = root.absolute()
        self.paths = set()
        self.files = set()
        self.total = 0

    @staticmethod
    def open_regular(path):
        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
        directory = os.open(path.anchor, flags)
        try:
            for part in path.parts[1:-1]:
                next_dir = os.open(part, flags, dir_fd=directory)
                os.close(directory)
                directory = next_dir
            return os.fdopen(os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK,
                                     dir_fd=directory), 'rb')
        finally:
            os.close(directory)

    def read(self, name):
        p = self.root / name
        require(isinstance(name, str) and name and '\\' not in name and
                not Path(name).is_absolute() and '..' not in Path(name).parts and
                str(Path(name)) == name and p.resolve(strict=True) == p, 'unsafe path')
        require(name not in self.paths and len(self.paths) < 513, 'duplicate or excessive references')
        self.paths.add(name)
        with self.open_regular(p) as f:
            before = os.fstat(f.fileno())
            require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and
                    0 < before.st_size <= LIMIT, 'invalid artifact')
            identity = (before.st_dev, before.st_ino)
            require(identity not in self.files, 'artifact inode already referenced')
            self.files.add(identity)
            self.total += before.st_size
            require(self.total <= 128 * 1024 * 1024, 'cohort exceeds byte limit')
            raw = f.read(before.st_size + 1)
            after = p.lstat()
            require(len(raw) == before.st_size == after.st_size and os.path.samestat(before, after)
                    and before.st_ctime_ns == after.st_ctime_ns and p.resolve(strict=True) == p,
                    'artifact changed')
        return raw

    def group(self, refs, pin):
        require(digest({k: v['sha256'] for k, v in refs.items()}) == pin, 'artifact set differs')
        data = {}
        for k, ref in refs.items():
            require(set(ref) == {'path', 'sha256'}, 'invalid reference')
            raw = self.read(ref['path'])
            require(sha(raw) == ref['sha256'], 'artifact digest differs')
            data[k] = raw
        return data


def cohort(data, manifest):
    inv = decode(data['inventory'])
    bundle = manifest['bundle_inventory_sha256']
    require(inv['sha256'] == bundle == sha(json.dumps(inv['entries'], ensure_ascii=False,
            separators=(',', ':')).encode()), 'package inventory')
    runtime, = [x for x in inv['entries'] if x['path'] == 'Contents/Resources/runtime/runtime-manifest.json']
    pair = decode(data['pair'])
    require(pair['status'] == 'passed' and pair['disjoint_scientific_identities'] is True, 'pair audit')
    oracles = []
    for side in ('first', 'second'):
        fixture = decode(data[side+'-fixture-receipt.json'])
        oracle = decode(data[side+'-oracle.json'])
        require(pair[side]['fixture_receipt_sha256'] == sha(data[side+'-fixture-receipt.json']) and
                pair[side]['oracle_sha256'] == fixture['oracle_sha256'] == sha(data[side+'-oracle.json']) and
                pair[side]['h5_sha256'] == fixture['h5_sha256'] == sha(data[side+'-synthetic.h5']) and
                fixture['status'] == fixture['parser_preflight']['status'] == 'passed' and
                fixture['parser_preflight']['parser_sha256'] == pair['parser_sha256'] and
                fixture['generator_sha256'] == pair['generator_sha256'] and
                oracle['namespace'] == fixture['namespace'] and len(oracle['epochs']) == 63, 'fixture')
        oracles.append(oracle)
    for label in ('uuid', 'stream_uuid'):
        require(len({e[label] for oracle in oracles for e in oracle['epochs']}) == 126, 'identity collision')
    for prefix, gate_version in [('C.', 4), ('D1.', 7)]:
        for i in (1,2):
            prior = decode(data[prefix+str(i)])
            require(prior['execution_gate_version'] == gate_version and prior['status'] == 'passed'
                    and prior['failures'] == [] and prior['candidate_commit'] == manifest['candidate_commit']
                    and prior['bundle_inventory_sha256'] == bundle, 'historical prerequisite')
    return pair, oracles, runtime['sha256']


def boundary(receipt, artifacts, pair, oracles):
    checks = {c['name']: c['evidence'] for c in receipt['checks']}
    pin = checks['pin-main']
    second = checks['second-import']
    ids = [{e['uuid']: e['stream_uuid'] for e in o['epochs']} for o in oracles]
    require(second['catalog_epochs'] == 126 and second['catalog_cells'] == 4 and
            second['source_sha256'] == pair['second']['h5_sha256'] and
            checks['unchanged-main']['epoch_ids'] == pin['epoch_ids'] and
            set(pin['epoch_ids']) == ids[0].keys(), 'pinned Main')
    sessions = [s['session_id'] for s in receipt['process_sessions']]
    reopened = checks['boundary-reopen']
    for index, (label, live, frozen) in enumerate((
            ('live-first', checks['live-selection'], checks['frozen-browse']),
            ('main-return', checks['main-return'], checks['frozen-return']),
            ('reopened-main', reopened['main'], reopened['frozen']))):
        sid = sessions[int(index == 2)]
        dom = decode(artifacts[label+'-selected-dom.json'])
        pages = dom['pages']
        selection = live['complete_selection']
        # Two API pages (60 + 3) render in three branch groups (60 + 1 + 2).
        require([len(page) for page in pages] == [60, 1, 2] and dom['selected_epoch_uuids'] == selection['epoch_ids'] and
                all(row['selected'] is True and row['aria_selected'] is True for page in pages for row in page)
                and {row['uuid'] for page in pages for row in page} == ids[0].keys()
                and len(set(selection['request_ids'])) == 2 and all(dom[k] == v for k, v in selection.items())
                and set(selection['epoch_ids']) == set(live['visible_selected_epoch_ids']) == ids[0].keys(),
                'live selection')
        prefix = ('frozen-first', 'frozen-return', 'reopened-frozen')[index]
        boot = frozen['initial_bootstrap']
        root = '/protocols/'+pin['protocol_uuid']+'/workbench/candidates/'+frozen['candidate_revision_uuid']
        require(decode(artifacts[prefix+'-frozen.json']) == frozen and boot['root'] == root and
                boot['total'] == 63 and boot['epoch_ids'] == frozen['visible_epoch_ids'][:60] and set(frozen['visible_epoch_ids']) == ids[1].keys()
                and boot['session_id'] == frozen['context_session_id'] == sid and
                all(boot[k] == frozen[k] for k in ('candidate_scope_revision', 'candidate_recipe_sha256',
                                                  'candidate_revision_uuid')) and
                frozen['candidate_read_requests'] and all(x['path'].startswith('/api'+root+'/')
                    for x in frozen['candidate_read_requests']), 'frozen binding')
        for side, view in enumerate((live, frozen)):
            trace = view['trace']
            require(trace['analytic_exact'] is True and trace['unique_visible_viewer'] is True and
                    trace['stream_uuid'] == ids[side][trace['epoch_uuid']] and trace['session_id'] == sid
                    and trace['source_sha256'] == pair[('first','second')[side]]['h5_sha256']
                    and trace['samples'] == 256 and trace['cursor_sample'] == 17 and
                    trace['cursor_value'] == 60 + 17/256 and trace['cursor_time_seconds'] == 0.0017
                    and len(trace['response_sha256']) == 64, 'trace identity')


def when(value):
    dt = datetime.fromisoformat(value.replace('Z', '+00:00'))
    require(dt.tzinfo is not None, 'naive time')
    return dt


def provenance(data, gate, receipt, approval):
    task = gate['version'] == 5
    key = 'approved_at' if task else 'at'
    gate_hash = sha(data['gate'])
    run_hash = sha(data['receipt'])
    proposal = approval['proposal']['sha256'] if task else approval['proposal_sha256']
    require(gate_hash == receipt['gate_sha256'] ==
            (approval['gate']['sha256'] if task else approval['gate_sha256']), 'gate binding')
    invocation = sha(data['invocation'])
    require(invocation == (approval['invocation']['sha256'] if task else approval['invocation_sha256']),
            'invocation')
    for axis in ('spec', 'standards'):
        raw = data[axis+'-review']
        review = decode(raw)
        ref = approval['reviews'][axis]
        require(sha(raw) == (ref['sha256'] if task else ref) and review['status'] == 'passed'
                and review['findings'] == [] and review['gate_sha256'] == proposal
                and review['invocation_sha256'] == invocation, 'gate review')
    science = decode(data['scientific-review'])
    require(science['receipt_sha256'] == run_hash and science['gate_sha256'] == gate_hash
            and science['status'] == 'passed' and science['findings'] == [], 'scientific review')
    controller = decode(data['controller-exit'])
    require(controller['returncode'] == 0 and when(approval[key]) <= when(receipt['started_at'])
            <= when(controller['at']) <= when(gate['valid_until']), 'historical execution window')
    audit = decode(data['postexit-audit'])
    cleanup = decode(data['cleanup-result'])
    require(audit['original_receipt_unchanged_sha256'] == run_hash == cleanup['receipt_sha256']
            and cleanup['audit_sha256'] == sha(data['postexit-audit'])
            and audit['status'] == 'current-absence-and-compact-retention-verified'
            and audit['original_native_status'] == 'passed' and audit['inspection_errors'] == []
            and receipt['fixture_root'] == audit['fixture_root'] in cleanup['removed'], 'exit evidence')


def check_run(unit, data, selected, manifest, common, pair, oracles, identities):
    gate, receipt, approval = (decode(data[k]) for k in ('gate', 'receipt', 'parent-approval'))
    require(selected['gate'] == sha(data['gate']) and selected['receipt'] == sha(data['receipt'])
            and selected['harness'] == gate['harness_commit'] == receipt['harness_commit']
            and gate['candidate_commit'] == receipt['candidate_commit'] == manifest['candidate_commit']
            and gate['bundle_inventory_sha256'] == receipt['bundle_inventory_sha256'] == manifest['bundle_inventory_sha256']
            and gate['fixture_receipt_sha256'] == receipt['fixture_receipt_sha256'] == pair['first']['fixture_receipt_sha256']
            and gate['launcher_dependencies'] == receipt['launcher_dependency_hashes'], 'cohort mismatch')
    for k in ('mapped_checks', 'source_closure', 'assembled_closure', 'native_audit', 'relocated_imports'):
        raw = common[k+'.json']
        evidence = decode(raw)
        ref = gate['evidence'][k]
        require(ref['sha256'] == sha(raw) and ref['status'] == evidence['status'] == 'passed'
                and ref['candidate_commit'] == manifest['candidate_commit'] == evidence['candidate_commit'],
                'package prerequisite')
    provenance(data, gate, receipt, approval)
    runs.validate_run(unit, receipt, gate, approval)
    unique = [receipt['fixture_root'], receipt['checks'][3]['evidence']['project_uuid'],
              *[s['session_id'] for s in receipt['process_sessions']]]
    require(len(set(unique)) == 4 and identities.isdisjoint(unique), 'reused session or project')
    identities.update(unique)
    artifacts = {k[7:]: v for k, v in data.items() if k.startswith('native/')}
    for name, raw in artifacts.items():
        if name.endswith('.json') and not Path(name).name.startswith('negative-'):
            decode(raw)
    for check in receipt['checks']:
        source = check['evidence'].get('source_sha256')
        if source is not None:
            side = 'second' if check['name'] == 'second-import' else 'first'
            require(source == pair[side]['h5_sha256'], 'recording hash')
    if unit == TASK:
        boundary(receipt, artifacts, pair, oracles)
    else:
        outputs = {k:v for k,v in artifacts.items() if k != 'consumed.json'}
        readbacks.validate_readbacks(unit, receipt, gate, outputs, oracles[0], None)
    if unit.startswith(('C.', 'D1.', 'D2.')):
        recovery.validate_recovery(unit, receipt, gate, artifacts)

    def previous(prefix, refs):
        if prefix == 'A.':
            group = manifest['units']['A.mask-json-roundtrip']
            pins = [x['receipt'] for x in group]
        else:
            # The approved gates cite the original feasibility pair. Fresh
            # export repetitions never replace those historical references.
            pins = [sha(common[prefix+str(i)]) for i in (1,2)]
        require(pins == [x['sha256'] for x in refs], 'prerequisite pair')

    if unit.startswith('B.'):
        previous('A.', receipt['mask_prerequisites'])
    if unit.startswith(('D1.', 'D2.')):
        previous('A.', gate['feasibility_prerequisites']['mask'])
        previous('C.', gate['feasibility_prerequisites']['writer'])
    if unit == FAULT:
        previous('D1.', gate['recovery_prerequisites'])
    return {'receipt_sha256': selected['receipt'], 'gate_sha256': selected['gate'],
            'harness_commit': selected['harness'], 'status': receipt['status'], 'project_uuid': unique[1],
            'sessions': unique[2:], 'sources': {k: sha(v) for k, v in data.items()}}


def validate(manifest_path, expected, *, validator_sha256, profile):
    version = PROFILES[profile]
    store = Evidence(expected.parent)
    raw = store.read(expected.name)
    target = decode(raw)
    policy = Evidence(manifest_path.parent).read(manifest_path.name)
    manifest = decode(policy)
    require(set(target) == {'format','version','profile','manifest_sha256','validator_sha256','common','units'}
            and target['format'] == 'disco-scientific-scenario-expectation'
            and type(target['version']) is int and type(manifest['version']) is int
            and target['version'] == version == manifest['version'] and target['profile'] == profile
            and profile in manifest['profiles'] and target['manifest_sha256'] == sha(policy)
            and target['validator_sha256'] == validator_sha256 and set(target['units']) == set(manifest['units']),
            'expectation and policy mismatch')
    common = store.group(target['common'], manifest['common'])
    pair, oracles, runtime_hash = cohort(common, manifest)
    identities = set()
    rows = {}
    for unit, pins in manifest['units'].items():
        supplied = target['units'][unit]
        if isinstance(supplied, dict):
            require(set(supplied) == {'missing'} and isinstance(supplied['missing'], str)
                    and 0 < len(supplied['missing'].strip()) <= 256, 'invalid absence reason')
            rows[unit] = {'status':'blocked', 'runs':[], 'reason':supplied['missing']}
            continue
        require(type(supplied) is list and len(supplied) <= 2, 'invalid unit evidence')
        seen = set()
        results = []
        for refs in supplied:
            wanted = refs['receipt']['sha256']
            require(wanted not in seen, 'reused receipt')
            seen.add(wanted)
            selected, = [pin for pin in pins if pin['receipt'] == wanted]
            data = store.group(refs, selected['artifacts'])
            results.append(check_run(unit, data, selected, manifest, common, pair, oracles, identities))
        rows[unit] = {'status': 'passed' if len(results) == 2 else 'blocked', 'runs': results}
    blocked = any(row['status'] != 'passed' for row in rows.values()) or profile == 'scientific-qualification-v2'
    if version == 2:
        rows[FAULT] = {'status': 'unsupported', 'reason': 'Requires the separate v3 recovery contract'}
    return dict(format='disco-scientific-coverage', version=version, profile=profile,
                status='blocked' if blocked else 'passed', units=rows, qualification='none',
                candidate_commit=manifest['candidate_commit'], bundle_inventory_sha256=manifest['bundle_inventory_sha256'],
                runtime_manifest_sha256=runtime_hash, expectation_sha256=sha(raw), bytes_read=store.total,
                artifact_count=len(store.paths)-1, native_execution=False,
                common_sha256={key:sha(value) for key,value in common.items()},
                independent_review='not-performed', limits=[
                    'Validates retained assertions and hashes only. No numerical replay or release approval.',
                    'Raw SQLite and MAT files are hashed against checker results. No database or MATLAB loader is invoked.',
                    'Interrupted recovery preserves the previous view. Latest view save and import follow-up remain unconfirmed.'
                ])

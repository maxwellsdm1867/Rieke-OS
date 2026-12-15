"""Verify retained scenario readbacks without opening any recorded filesystem path.

Full63 and included-only exports require retained SQLite/MAT bytes bound to
the recorded independent checker results. Numerical checks are not re-executed.
"""
import hashlib
import json
import re

A = 'A.mask-json-roundtrip'
B = 'B.inclusion-export'
D2 = 'D2.interrupted-monitor-recovery'
IMPORTS = {'organization-baseline': 'import', A: 'import', B: 'import',
           'C.active-writer-drain': 'writer-drain-import',
           'D1.import-barrier-feasibility': 'import-barrier-feasibility', D2: 'recovery-reopen'}
FORMATS = {'wheeler-sqlite': 'sqlite', 'matlab-mat': 'mat'}
NEGATIVE = ('truncated', 'protocol', 'foreign', 'missing', 'duplicate', 'boolean', 'source')
MEMBERSHIP = 'Mask must match exactly the current query membership; no partial import was applied'
REFUSALS = ('The selected file is not valid JSON. Choose a Recording Selection Mask v1 file.',
            'This mask belongs to a different protocol. Open that protocol before importing it.',
            MEMBERSHIP, MEMBERSHIP, 'Mask has a noncanonical or duplicate epoch UUID',
            'Mask epochs require exactly epoch_uuid and a Boolean included value',
            'Mask source revisions differ from the current main database query')
FOREIGN = '00000000-0000-4000-8000-000000000000'
DOWNLOADS = ['mixed-' + x + '.json' for x in ('before', 'after', 'final', 'reopened')]
MASK = 'mask-json-roundtrip-v1'
INCLUSION = 'inclusion-mask-export-v1'


def require(ok):
    if not ok:
        raise ValueError('invalid_scenario_readback')


def same(actual, expected):
    # Python's ordinary equality accepts booleans as integers.
    require(json.dumps(actual, sort_keys=True, allow_nan=False) ==
            json.dumps(expected, sort_keys=True, allow_nan=False))


def decode(raw):
    def unique(rows):
        obj = dict(rows)
        require(len(obj) == len(rows))
        return obj
    return json.loads(raw.decode('utf8'), object_pairs_hook=unique)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def uuid(value):
    require(re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', value))
    return value


def digest(value):
    require(re.fullmatch('[a-f0-9]{64}', value))
    return value


def positive(n):
    require(type(n) is int and n > 0)
    return n


def revision(value):
    require(re.fullmatch(r'protocol-state-v[45]:[a-f0-9]{64}', value))
    return value


def common(check, unit, oracle, session):
    imp = check[IMPORTS[unit]]
    require(imp['epochs'] == 63 and imp['cells'] == 2 and imp['protocols'] == 1)
    digest(imp['source_sha256'])
    uuid(imp['managed_library_uuid'])
    same(imp['expected_restoration_warning'], [dict(code='experiment_identity_restored',
         parser_uuid=oracle['animal_uuid'], source_uuid=oracle['experiment_uuid'])])
    same(check['pages']['actual_pages'], ['Project overview', 'Data stores', 'Logs', 'protocol inspection'])
    sel = check['tree-selection']
    first, last = oracle['selection_ids']
    same(sel, dict(exact_ids=[first, last], first_page_selected=[first], second_page_selected=[last],
                   branch_revision=digest(sel['branch_revision']), off_page_rows_not_assumed_present=True))
    tr = check['trace']
    epoch = oracle['epochs'][60]
    require(last == epoch['uuid'] == tr['epoch_uuid'] and tr['analytic_exact'] is True and tr['rendered_canvas'] is True)
    same(tr['actual_cursor_readout'], dict(sample=17, time_seconds=0.0017, value=60 + 17/256, units='pA'))
    same(tr['supplemental_raw_window'], dict(start=17, count=127))
    obs = tr['observed_renderer_trace']
    positive(obs['request_id'])
    target = f"/api/epochs/{last}/trace?stream_uuid={epoch['stream_uuid']}&start=0&count=256"
    require(obs['session_id'] == session and re.fullmatch(r'http://127\.0\.0\.1:[1-9][0-9]{0,4}' + re.escape(target), obs['url']))
    group = check['group-save']
    uuid(group['operation_uuid'])
    uuid(group['profile_uuid'])
    require(group['tag'].startswith('organization-'))
    uuid(group['tag'][13:])
    same(group['exact_targets'], oracle['tag_ids'])
    require(group['negative_control'] == oracle['epochs'][0]['uuid'])
    require(group['opaque_group_save_observed'] is True and group['actual_tree_editor'] is True)
    return imp


def exports(check, included):
    exp = check['included-export' if included else 'export']
    formats = exp['formats']
    require(set(formats) == set(FORMATS))
    ids = set()
    for fmt, suffix in FORMATS.items():
        item = formats[fmt]
        positive(item['size'])
        digest(item['sha256'])
        require(item['automatic_download'] is True and item['epoch_count'] == (61 if included else 63))
        ids.update(uuid(item[k]) for k in ('dataset_uuid', 'event_uuid'))
        if included:
            require(item['filename'] == 'included-recordings.' + suffix and item['format'] == fmt)
    require(len(ids) == 4 and len({i['sha256'] for i in formats.values()}) == 2)
    if included:
        require(exp['source_epochs'] == 63 and exp['included_epochs'] == 61 and exp['samples_per_format'] == 15616)
    else:
        require(exp['all_protocol_epochs'] == 63)
    return {suffix + '_sha256': formats[fmt]['sha256'] for fmt, suffix in FORMATS.items()}


def verify_export_bytes(raw, item, ext):
    require(len(raw) == item['size'] and sha(raw) == item['sha256'])
    require(raw.startswith(b'SQLite format 3\x00' if ext == 'sqlite' else b'MATLAB 5.0 MAT-file'))


def full(check, artifacts, imp, recovered):
    expected = dict(status='passed', epochs=63, all_samples_exact=True, sqlite_integrity=True,
                    sqlite_group_tag_membership=True, mat_group_tag_membership=True, mat_plain_file=True,
                    exported_identity_time_units_count_source_and_parameters_exact=True,
                    complete_mat_hierarchy_exact=True, zero_stimuli=True, mat_chronological_sequence_exact=True,
                    managed_sources_checked=1, managed_library_uuid=imp['managed_library_uuid'],
                    project_uuid=check['project']['project_uuid'], **exports(check, False))
    names = ['readback']
    if recovered:
        require(check['verify-tags']['verified'] is True)
    else:
        names.append('reopened-readback')
        row = check['reopen']
        for key in ('same_project_uuid', 'new_session', 'tags_and_exports_persisted', 'trace_exact'):
            require(row[key] is True)
        page = row['reopened_epoch_page']
        require(page['epoch_uuid'] == check['trace']['epoch_uuid'] and page['offset'] == 60)
        same(page['epoch_ids'], [page['epoch_uuid']])
        positive(page['renderer_request_id'])
        digest(page['revision'])
    require(set(artifacts) == {'full.sqlite', 'full.mat'} | {n + '.json' for n in names})
    for fmt, ext in FORMATS.items():
        verify_export_bytes(artifacts['full.' + ext], check['export']['formats'][fmt], ext)
    for name in names:
        same(check[name], expected)
        same(decode(artifacts[name + '.json']), expected)


def mask_files(files, binding, ids, source):
    base = dict(format='recording-selection-mask', version=1, protocol_uuid=binding['protocol_uuid'],
                source_revisions=[source])
    for filename, raw in files.items():
        if filename == 'snapshots.json':
            continue
        rows = [dict(epoch_uuid=x, included=n not in (59, 61)) for n, x in enumerate(ids)]
        wanted = dict(base, epochs=rows)
        if filename in DOWNLOADS:
            rows.sort(key=lambda r: r['epoch_uuid'])
        elif filename == 'negative-truncated.json':
            raw += b'}'
        elif filename == 'negative-protocol.json':
            wanted['protocol_uuid'] = FOREIGN
        elif filename == 'negative-foreign.json':
            rows[0]['epoch_uuid'] = FOREIGN
        elif filename == 'negative-duplicate.json':
            rows[1]['epoch_uuid'] = ids[0]
        elif filename == 'negative-missing.json':
            rows.pop()
        elif filename == 'negative-boolean.json':
            rows[0]['included'] = 1
        elif filename == 'negative-source.json':
            wanted['source_revisions'] = ['0'*64]
        same(decode(raw), wanted)


def snapshots(data, binding, ids, group, reopened):
    transitions = dict(initial=0, reviewed=0, before=1, restored=2, after=3)
    require(set(data) == set(transitions).union(NEGATIVE, {'reopened'} if reopened else set()))
    for reason in NEGATIVE:
        same(data[reason], data['after'])
    require(len({revision(data[k]['query_revision']) for k in transitions}) == 5)
    if reopened:
        transitions['reopened'] = 3
    fingerprints = [digest(row['metadata_fingerprint']) for row in data['initial']['epochs']]
    for name, changes in transitions.items():
        rows = []
        for idx, key in enumerate(ids):
            reviewed = idx == 0 and name != 'initial'
            edits = changes if idx in (59, 61) else 0
            rows.append(dict(epoch_uuid=key, included=edits % 2 == 0, approval_stale=False,
                             metadata_fingerprint=fingerprints[idx], reviewed=reviewed,
                             review_state='approved' if reviewed else 'unreviewed',
                             revision=edits + int(reviewed), tags=[],
                             shared_tags=[dict(tag=group['tag'], profile_uuid=group['profile_uuid'])]
                             if key in group['exact_targets'] else []))
        same(data[name], dict(binding, query_revision=revision(data[name]['query_revision']), epochs=rows))


def renderer(receipt, action, states, binding, mask_hash, included):
    sessions = [x['session_id'] for x in receipt['process_sessions']]
    first = sessions[0]
    same(action['excluded_ordinals'], [59, 61])
    same(action['reviewed_ordinals'], [0])
    writes = action['writes']
    require(len(writes) == 11 and len(action['refusals']) == 7)
    positions = {0: 'reviewed', 2: 'before', 4: 'restored', 5: 'after'}
    for index, write in enumerate(writes):
        require(write['session_id'] == first and write['status'] == (200 if index < 6 else 400))
        require(write['endpoint'] == ('/curation' if index < 5 else '/masks/import'))
        if index < 6:
            revision(write['query_revision'])
        if index in positions:
            require(write['query_revision'] == states[positions[index]]['query_revision'])
    for i, refusal in enumerate(action['refusals']):
        require(refusal['reason'] == NEGATIVE[i] and refusal['error'] == REFUSALS[i])
        require(refusal['status'] == ('local' if i < 2 else 400))
        require(refusal['request_id'] == (None if i < 2 else writes[i+4]['request_id']))
    require(receipt['restricted_page']['total'] == 61)
    require(receipt['import_page']['query_revision'] == states['restored']['query_revision'])
    require(receipt['restricted_page']['session_id'] == receipt['import_page']['session_id'] == first)
    download = receipt['mask_downloads']
    require(len(download) == 4)
    for index, entry in enumerate(download):
        positive(entry['owner'])
        require(entry['state'] == 'completed' and entry['session_id'] == sessions[int(index == 3)])
        require(entry['path'] == receipt['fixture_root'] + '/home/downloads/' + DOWNLOADS[index])
        require(entry['sha256'] == mask_hash)
        require(re.fullmatch(r'http://127\.0\.0\.1:[1-9][0-9]{0,4}/api/protocols/' +
                             binding['protocol_uuid'] + '/masks/export', entry['url']))
    sequence = [*writes[:3], receipt['restricted_page'], download[0], *writes[3:5],
                receipt['import_page'], writes[5], download[1], *writes[6:], download[2]]
    if included:
        requests = receipt['included_export_requests']
        require(len(requests) == 2)
        for fmt, row in zip(FORMATS, requests):
            same(row, dict(request_id=row['request_id'], session_id=first, format=fmt, status=201,
                           query_revision=states['after']['query_revision'], filters={},
                           review_policy='include_unreviewed', split_order='cell type, metadata/cell/start_time'))
        sequence.extend(requests)
    seq = [positive(row['request_id']) for row in sequence + [download[3]]]
    require(seq == sorted(set(seq)))
    fences = receipt['mask_observation_fences']
    digest(receipt['shared_targets_sha256'])
    last_id = 0
    for fence in fences:
        current = fence['through_request_id']
        require(type(current) is int and current >= last_id)
        last_id = current
        awaited = fence['awaited_request_ids']
        require(len(set(awaited)) == len(awaited) and all(positive(x) <= current for x in awaited))
    if included:
        starts = [f for f in fences if f['label'] == 'before-included-export-write']
        finishes = [f for f in fences if f['label'] == 'included-export-state-verified']
        require(len(starts) == len(finishes) == 2)
        for start, post, finish in zip(starts, requests, finishes):
            require(start['session_id'] == first == finish['session_id'])
            require(start['owner_token'] == finish['owner_token'])
            require(start['through_request_id'] < post['request_id'] <= finish['through_request_id'])
    end = [f for f in fences if f['label'] == 'successful-quit']
    require([f['session_id'] for f in end] == sessions)
    require(end[0]['through_request_id'] >= seq[-2] and end[1]['through_request_id'] >= seq[-1])
    for n, f in enumerate(fences, 1):
        require(f['action_sequence'] == n and f['completed'] == len(f['awaited_request_ids']))
        require(f['session_id'] == sessions[int(n > end[0]['action_sequence'])])
        require(0 < positive(f['budget_ms']) <= 5000 and f['label'])
        positive(f['owner_token'])


def inclusion(take, receipt, gate, check, imp, phase, files, expected, result, info, binding, ids):
    def get(name):
        return take('inclusion-' + phase + '/' + name)

    final = DOWNLOADS[2 if phase == 'first' else 3]
    for filename, raw in [('mask-expected.json', expected), ('mask-result.json', result),
                          ('snapshots.json', files['snapshots.json']), (final, files[final])]:
        require(get(filename) == raw)
    fixture = get('fixture-receipt.json')
    require(sha(fixture) == receipt['fixture_receipt_sha256'])
    require(decode(fixture)['oracle_sha256'] == info['oracle_sha256'])
    require(decode(fixture)['h5_sha256'] == imp['source_sha256'])
    gate_file = get('gate.json')
    require(sha(gate_file) == receipt['gate_sha256'])
    same(decode(gate_file), gate)
    shared = get('shared-targets.json')
    require(sha(shared) == receipt['shared_targets_sha256'])
    rows = decode(shared)
    require(len(rows) == 63)
    profile = binding['profile_uuid']
    for idx, item in enumerate(rows):
        require(item['target_uuid'] == ids[idx] and item['target_kind'] == 'epoch')
        same(item['revisions'], {profile: 1} if idx >= 61 else {})
        require(len(item['tags']) == int(idx >= 61))
        for tag in item['tags']:
            require(tag['target_kind'] == 'epoch' and tag['target_uuid'] == ids[idx])
            require(tag['profile_uuid'] == profile and tag['tag'] == info['tag'] and positive(tag['revision']) == 1)
    hashes = exports(check, True)
    formats = {}
    for fmt, ext in FORMATS.items():
        item = check['included-export']['formats'][fmt]
        verify_export_bytes(get(item['filename']), item, ext)
        formats[fmt] = dict(format=fmt, dataset_uuid=item['dataset_uuid'], event_uuid=item['event_uuid'],
                            epoch_count=61, artifact_sha256=item['sha256'], filename=item['filename'])
    checker = gate['harness_files']['tools/organization_e2e_readback.py']
    expectation = get('expectation.json')
    same(decode(expectation), dict(info, format='disco-organization-inclusion-expectation', version=1,
         scenario=INCLUSION, phase=phase, candidate_commit=receipt['candidate_commit'],
         harness_commit=receipt['harness_commit'], gate_sha256=sha(gate_file),
         bundle_inventory_sha256=receipt['bundle_inventory_sha256'], checker_sha256=checker,
         fixture_receipt_sha256=sha(fixture), mask_expected_sha256=sha(expected),
         mask_result_sha256=sha(result), final_mask_sha256=sha(files[final]),
         shared_targets_sha256=sha(shared), exports=formats))
    value = dict(status='passed', scenario=INCLUSION, phase=phase, qualification='none',
                 expected_sha256=sha(expectation), oracle_sha256=info['oracle_sha256'], checker_sha256=checker,
                 source_sha256=imp['source_sha256'], source_epochs=63, source_samples=16128, epochs=61,
                 excluded=2, cells=2, streams=61, samples_per_format=15616, all_samples_exact=True,
                 complete_hierarchy_annotations_recipe_curation_exact=True,
                 managed_library_uuid=imp['managed_library_uuid'], project_uuid=binding['project_uuid'], **hashes)
    same(decode(get('result.json')), value)
    same(check[('' if phase == 'first' else 'reopened-') + 'included-readback'], value)


def masks(receipt, gate, artifacts, check, imp, oracle, included):
    used = set()

    def take(name):
        used.add(name)
        return artifacts[name]

    ids = [row['uuid'] for row in oracle['epochs']]
    group = check['group-save']
    binding = dict(project_uuid=check['project']['project_uuid'], profile_uuid=group['profile_uuid'],
                   protocol_uuid=uuid(check['mask-readback']['protocol_uuid']))
    info = dict(binding, tag=group['tag'], h5_sha256=imp['source_sha256'],
                oracle_sha256=sha((json.dumps(oracle, sort_keys=True, indent=2) + '\n').encode()),
                source_revisions=[imp['source_sha256']], excluded_ordinals=[59, 61], reviewed_ordinals=[0])
    first = None
    for phase in ['first', 'reopened']:
        prefix = 'mask-' + phase
        names = DOWNLOADS[:3 if phase == 'first' else 4] + ['snapshots.json']
        files = {name: take(prefix + '/' + name) for name in names + ['negative-' + x + '.json' for x in NEGATIVE]}
        hashes = {name: sha(raw) for name, raw in files.items()}
        expected, result = take(prefix + '-expected.json'), take(prefix + '-result.json')
        same(decode(expected), dict(info, scenario=MASK, phase=phase, artifact_sha256=hashes,
                                   checker_sha256=gate['harness_files']['tools/organization_mask_readback.py']))
        value = dict(binding, status='passed', scenario=MASK, phase=phase, artifact_sha256=hashes,
                     expected_sha256=sha(expected), epochs=63, included=61)
        same(decode(result), value)
        same(check[('' if phase == 'first' else 'reopened-') + 'mask-readback'], value)
        mask_files(files, binding, ids, imp['source_sha256'])
        states = decode(files['snapshots.json'])
        snapshots(states, binding, ids, group, phase == 'reopened')
        require(len({hashes[name] for name in names[:-1]}) == 1)
        if first is None:
            first = files
            action = check['inclusion-mask-state' if included else 'mask-roundtrip']
            renderer(receipt, action, states, binding, hashes[DOWNLOADS[0]], included)
        else:
            for name, raw in first.items():
                if name != 'snapshots.json':
                    require(raw == files[name])
            same({k: v for k, v in states.items() if k != 'reopened'}, decode(first['snapshots.json']))
        if included:
            inclusion(take, receipt, gate, check, imp, phase, files, expected, result, info, binding, ids)
    reopen = dict(same_project_uuid=True, new_session=True, included=61, reviewed=1)
    if included:
        reopen.update(same_two_export_artifacts=True, exported_epochs=61)
    same(check['inclusion-reopen' if included else 'mask-reopen'], reopen)
    require(used == set(artifacts))


def validate_readbacks(unit, receipt, gate, artifacts, oracle, second_oracle):
    """Validate retained readback assertions. Never open paths named by a receipt."""
    try:
        require(second_oracle is None)
        check = {row['name']: row['evidence'] for row in receipt['checks']}
        session = receipt['process_sessions'][int(unit == D2)]['session_id']
        imp = common(check, unit, oracle, session)
        if unit in (A, B):
            masks(receipt, gate, artifacts, check, imp, oracle, unit == B)
        else:
            full(check, artifacts, imp, unit == D2)
    except (TypeError, ValueError, LookupError, AttributeError, OverflowError, RecursionError):
        raise ValueError('invalid_scenario_readback') from None

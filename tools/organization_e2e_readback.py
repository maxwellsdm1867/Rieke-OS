#!/usr/bin/env python3
"""Read-only synthetic export oracle. No app imports, SQL server or mutations."""
from __future__ import annotations
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import zipfile
import zlib

INCLUSION = 'inclusion-mask-export-v1'
EXCLUDED = (59, 61)
FORMATS = ('wheeler-sqlite', 'matlab-mat')
INCLUSION_RULE = dict(schema_version=1, excluded_ordinals=[59, 61], reviewed_ordinals=[0], formats=list(FORMATS),
                      source_epochs=63, included_epochs=61, samples_per_response=256, samples_per_format=15616)


def strict_json(raw):
    def pairs(values):
        result = dict(values)
        assert len(result) == len(values), 'Duplicate JSON field'
        return result
    def finite(value):
        value = float(value)
        assert math.isfinite(value), 'Nonfinite JSON number'
        return value
    if isinstance(raw, (bytes, bytearray)):
        raw = raw.decode('utf-8', errors='strict')
    return json.loads(raw, object_pairs_hook=pairs, parse_float=finite, parse_constant=finite)


def bounded_file(path, limit=2 * 1024 * 1024):
    path = Path(path)
    assert path.is_absolute() and path.resolve(strict=True) == path and path.is_file(), 'Canonical regular input required'
    assert path.stat().st_nlink == 1 and 0 < path.stat().st_size <= limit, 'Bounded unlinked input required'
    with path.open('rb') as handle:
        raw = handle.read(limit + 1)
    assert 0 < len(raw) <= limit
    return raw


def exact(actual, expected):
    assert json.dumps(actual, sort_keys=True) == json.dumps(expected, sort_keys=True), 'Exact typed value differs'


def membership(actual, expected):
    assert len(actual) == len(expected) and len(set(actual)) == len(actual) and set(actual) == set(expected), 'Exact membership differs'


def analytic_samples(values, ordinal):
    import numpy as np
    assert len(values) == 256 and np.array_equal(values['quantity'], ordinal + np.arange(256) / 256), 'Analytic samples differ'
    assert all(item == b'pA' for item in values['units']), 'Sample units differ'


class InclusionEvidence:
    """One closed subset; retained export output never supplies expected membership."""
    def __init__(self, args, oracle):
        raw = bounded_file(args.expectation)
        self.expected_sha256 = hashlib.sha256(raw).hexdigest()
        self.spec = spec = strict_json(raw)
        fields = ('format version scenario phase candidate_commit harness_commit gate_sha256 bundle_inventory_sha256 '
                  'checker_sha256 oracle_sha256 fixture_receipt_sha256 h5_sha256 project_uuid protocol_uuid profile_uuid tag '
                  'excluded_ordinals reviewed_ordinals source_revisions mask_expected_sha256 mask_result_sha256 '
                  'final_mask_sha256 shared_targets_sha256 exports').split()
        assert set(spec) == set(fields), 'Closed inclusion expectation required'
        assert spec['format'] == 'disco-organization-inclusion-expectation'
        exact(spec['version'], 1)
        assert spec['scenario'] == INCLUSION and spec['phase'] in ('first', 'reopened')
        exact(spec['excluded_ordinals'], [59, 61]); exact(spec['reviewed_ordinals'], [0])
        for name in ('project_uuid', 'protocol_uuid', 'profile_uuid'):
            assert re.fullmatch(r'[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}', spec[name])
        for name in fields:
            if name.endswith('_sha256'):
                assert isinstance(spec[name], str) and re.fullmatch('[0-9a-f]{64}', spec[name]), name
        for name in ('candidate_commit', 'harness_commit'):
            assert re.fullmatch('[0-9a-f]{40}', spec[name])
        exact([spec['project_uuid'], spec['profile_uuid'], spec['tag'], spec['h5_sha256']],
              [args.project_uuid, args.profile_uuid, args.tag, args.source_sha256])
        exact(spec['source_revisions'], [args.source_sha256])
        assert digest(args.oracle) == spec['oracle_sha256'] and digest(Path(__file__)) == spec['checker_sha256']
        self.directory = args.expectation.parent
        def saved(name, checksum, limit=2 * 1024 * 1024):
            data = bounded_file(self.directory / name, limit)
            assert hashlib.sha256(data).hexdigest() == checksum, 'Retained evidence hash differs: ' + name
            return strict_json(data)
        gate = saved('gate.json', spec['gate_sha256'])
        assert gate['format'] == 'disco-organization-execution-gate' and gate['version'] == 6 and gate['scenario'] == INCLUSION
        assert gate['status'] == 'passed' and gate['parent_review'] == 'approved'
        exact(gate['control_authority'], ['ordinary-ui-mask-roundtrip', 'ordinary-ui-included-export'])
        exact(gate['inclusion_export'], INCLUSION_RULE)
        for name in ('candidate_commit', 'harness_commit', 'bundle_inventory_sha256', 'fixture_receipt_sha256'):
            exact(gate[name], spec[name])
        assert gate['harness_files']['tools/organization_e2e_readback.py'] == spec['checker_sha256']
        fixture = saved('fixture-receipt.json', spec['fixture_receipt_sha256'])
        assert fixture['status'] == 'passed' and fixture['parser_preflight']['status'] == 'passed'
        exact([fixture['oracle_sha256'], fixture['h5_sha256']], [spec['oracle_sha256'], spec['h5_sha256']])
        assert len(oracle['epochs']) == 63 and len(oracle['cells']) == 2
        exact([row['ordinal'] for row in oracle['epochs']], list(range(63)))
        exact([oracle['sample_count'], oracle['units'], oracle['formula']],
              [256, 'pA', 'global_epoch_ordinal + sample_index / 256'])
        assert type(oracle['sample_rate']) in (float, int) and oracle['sample_rate'] == 10000
        self.all_ids = [row['uuid'] for row in oracle['epochs']]
        membership(self.all_ids, self.all_ids)
        exact([cell['epoch_ids'] for cell in oracle['cells']], [self.all_ids[:61], self.all_ids[61:]])
        exact(oracle['tag_ids'], self.all_ids[61:])
        self.rows = [row for row in oracle['epochs'] if row['ordinal'] not in EXCLUDED]
        self.ids = [row['uuid'] for row in self.rows]
        self.excluded = [self.all_ids[n] for n in EXCLUDED]
        self.tagged = self.all_ids[62]
        targets = saved('shared-targets.json', spec['shared_targets_sha256'])
        membership([row['target_uuid'] for row in targets], self.all_ids)
        authors = set()
        for target in targets:
            assert target['target_kind'] == 'epoch'
            tagged = target['target_uuid'] in oracle['tag_ids']
            exact(target['revisions'], {spec['profile_uuid']: 1} if tagged else {})
            assert len(target['tags']) == int(tagged)
            for chip in target['tags']:
                for key, expected in dict(target_kind='epoch', target_uuid=target['target_uuid'], profile_uuid=spec['profile_uuid'], tag=spec['tag'], revision=1).items():
                    exact(chip[key], expected)
                assert isinstance(chip['author_name'], str) and chip['author_name']; authors.add(chip['author_name'])
        assert len(authors) == 1
        self.author = next(iter(authors))
        mask_expected = saved('mask-expected.json', spec['mask_expected_sha256'])
        mask_result = saved('mask-result.json', spec['mask_result_sha256'])
        assert mask_expected['scenario'] == mask_result['scenario'] == 'mask-json-roundtrip-v1'
        assert mask_result['status'] == 'passed' and mask_result['epochs'] == 63 and mask_result['included'] == 61
        assert mask_result['expected_sha256'] == spec['mask_expected_sha256']
        exact(mask_result['artifact_sha256'], mask_expected['artifact_sha256'])
        for name in ('phase', 'project_uuid', 'protocol_uuid', 'profile_uuid'):
            exact(mask_expected[name], spec[name]); exact(mask_result[name], spec[name])
        exact(mask_expected['oracle_sha256'], spec['oracle_sha256']); exact(mask_expected['h5_sha256'], spec['h5_sha256'])
        assert mask_expected['checker_sha256'] == gate['harness_files']['tools/organization_mask_readback.py']
        final_name = 'mixed-reopened.json' if spec['phase'] == 'reopened' else 'mixed-final.json'
        assert mask_expected['artifact_sha256'][final_name] == spec['final_mask_sha256']
        final = saved(final_name, spec['final_mask_sha256'])
        assert set(final) == {'format', 'version', 'protocol_uuid', 'source_revisions', 'epochs'}
        exact({key: final[key] for key in ('format', 'version', 'protocol_uuid', 'source_revisions')},
              dict(format='recording-selection-mask', version=1, protocol_uuid=spec['protocol_uuid'], source_revisions=spec['source_revisions']))
        membership([row['epoch_uuid'] for row in final['epochs']], self.all_ids)
        by_id = {row['epoch_uuid']: row for row in final['epochs']}
        for n, key in enumerate(self.all_ids):
            exact(by_id[key], {'epoch_uuid': key, 'included': n not in EXCLUDED})
        snapshots = saved('snapshots.json', mask_expected['artifact_sha256']['snapshots.json'])
        state = snapshots['reopened' if spec['phase'] == 'reopened' else 'after']
        for name in ('project_uuid', 'protocol_uuid', 'profile_uuid'):
            exact(state[name], spec[name])
        membership([row['epoch_uuid'] for row in state['epochs']], self.all_ids)
        self.curation = {}
        for n, key in enumerate(self.all_ids):
            row = next(row for row in state['epochs'] if row['epoch_uuid'] == key)
            assert re.fullmatch('[0-9a-f]{64}', row['metadata_fingerprint'])
            expected = dict(epoch_uuid=key, included=n not in EXCLUDED, reviewed=n == 0,
                review_state='approved' if n == 0 else 'unreviewed', tags=[], metadata_fingerprint=row['metadata_fingerprint'],
                revision=3 if n in EXCLUDED else int(n == 0), approval_stale=False,
                shared_tags=[dict(tag=args.tag, profile_uuid=args.profile_uuid)] if n >= 61 else [])
            exact(row, expected)
            self.curation[key] = {k: v for k, v in row.items() if k not in ('epoch_uuid', 'shared_tags')}
        assert set(spec['exports']) == set(FORMATS)
        for format, filename, supplied in zip(FORMATS, ('included-recordings.sqlite', 'included-recordings.mat'), (args.sqlite, args.mat)):
            export = spec['exports'][format]
            assert set(export) == {'format', 'dataset_uuid', 'event_uuid', 'epoch_count', 'artifact_sha256', 'filename'}
            assert export['format'] == format and export['filename'] == filename and supplied == self.directory / filename
            exact(export['epoch_count'], 61)
            for name in ('dataset_uuid', 'event_uuid'):
                assert re.fullmatch(r'[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}', export[name])
            bounded_file(supplied, 64 * 1024 * 1024)
            assert digest(supplied) == export['artifact_sha256'], 'Artifact hash differs'
        assert len({row['dataset_uuid'] for row in spec['exports'].values()}) == 2

    def recipe(self, value, format):
        def sealed(item):
            payload = dict(item); checksum = payload.pop('content_sha256')
            assert hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()).hexdigest() == checksum
            exact(item['version'], 1)
        sealed(value); snapshot = value['query_snapshot']; sealed(snapshot)
        self.fingerprint_version = snapshot.get('metadata_fingerprint_version', 1)
        assert self.fingerprint_version in (1, 2)
        assert value['format'] == 'recording-export-recipe' and snapshot['format'] == 'recording-query-snapshot'
        assert value['export_uuid'] == self.spec['exports'][format]['dataset_uuid'] and value['destination'] == format
        for item, ids in ((value, self.ids), (snapshot, self.all_ids)):
            for name in ('project_uuid', 'protocol_uuid', 'source_revisions'):
                exact(item[name], self.spec[name])
            membership([row['uuid'] for row in item['epochs']], ids)
            for row in item['epochs']:
                exact(row, {'uuid': row['uuid'], 'metadata_hash': self.curation[row['uuid']]['metadata_fingerprint']})
        exact(value['selection'], {'included': sorted(self.ids), 'excluded': sorted(self.excluded), 'held_by_review': []})
        exact(value['review'], {'policy': 'include_unreviewed', 'approved_epoch_ids': [self.all_ids[0]]})
        for name in ('query', 'query_sha256', 'catalog_ref'):
            exact(value[name], snapshot[name])

    def annotations(self, value, row):
        assert set(value) == {'epoch_uuid', 'cell_uuid', 'cell_tags', 'epoch_tags', 'effective_tags', 'revisions'}
        assert set(value['revisions']) == {'cell', 'epoch'}
        assert value['epoch_uuid'] == row['uuid'] and value['cell_uuid'] == row['cell_uuid']
        exact(value['cell_tags'], []); exact(value['revisions']['cell'], {})
        chips = value['epoch_tags']
        assert len(chips) == int(row['uuid'] == self.tagged)
        expected_revision = {self.spec['profile_uuid']: 1} if chips else {}
        exact(value['revisions']['epoch'], expected_revision)
        for chip in chips:
            for key, expected in dict(target_kind='epoch', target_uuid=row['uuid'], tag=self.spec['tag'],
                                      profile_uuid=self.spec['profile_uuid'], revision=1).items():
                exact(chip[key], expected)
            assert chip['author_name'] == self.author
        exact(value['effective_tags'], chips)

    def frozen(self, db, detail_check, stream_check):
        records = db.execute('SELECT epoch_uuid,codec,raw_size,record_sha256,payload FROM frozen_records').fetchall()
        membership([row[0] for row in records], self.ids)
        expected = {row['uuid']: row for row in self.rows}
        for identity, codec, size, checksum, payload in records:
            assert codec == 'zlib-json' and type(size) is int and 0 < size <= 2 * 1024 * 1024
            decoder = zlib.decompressobj(); raw = decoder.decompress(payload, size + 1)
            assert len(raw) == size and decoder.eof and not decoder.unused_data and not decoder.unconsumed_tail
            assert hashlib.sha256(raw).hexdigest() == checksum, 'Frozen record hash differs'
            record = strict_json(raw); row = expected[identity]
            assert record['epoch_uuid'] == identity and record['source_sha256'] == self.spec['h5_sha256']
            detail_check(record, row); exact(record['curation'], self.curation[identity]); self.annotations(record['annotations'], row)
            details = {key: record[key] for key in ('parameters', 'properties', 'attributes', 'metadata')}
            fingerprint = {'epoch': details, 'source_sha256': record['source_sha256']} if self.fingerprint_version == 2 else details['metadata']['epoch']
            assert hashlib.sha256(json.dumps(fingerprint, sort_keys=True, allow_nan=False).encode()).hexdigest() == self.curation[identity]['metadata_fingerprint']
            streams = record['streams']; assert len(streams) == 1 and streams[0]['kind'] == 'responses'
            stream = streams[0]; assert stream['uuid'] == row['stream_uuid']
            exact([stream['sample_rate_units'], stream['sample_count'], stream['data_path']], ['Hz', 256, row['stream_path'] + '/data'])
            exact(record['source_reference']['sha256'], self.spec['h5_sha256'])
            stream_check(record['source_reference']['path'], stream['h5_path'], stream['sample_rate'], stream['units'], row)


def digest(path):
    with Path(path).open('rb') as handle:
        return hashlib.file_digest(handle, 'sha256').hexdigest()


def verify_library_source(projects_root, project_root, project_uuid, source_sha256):
    """Independently admit this fixture's sibling library, never a parent prefix."""
    uuid = r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
    assert isinstance(project_uuid, str) and re.fullmatch(uuid, project_uuid), 'Exact project UUID required'
    assert isinstance(source_sha256, str) and re.fullmatch(r'[0-9a-f]{64}', source_sha256), 'Exact source hash required'

    def canonical(value, directory=False):
        value = Path(value)
        assert value.is_absolute() and str(value) == os.path.normpath(str(value)), 'Canonical absolute path required'
        assert value.resolve(strict=True) == value and not value.is_symlink(), 'Linked library path refused'
        assert value.is_dir() if directory else value.is_file(), 'Expected regular directory or file'
        return value

    projects_root = canonical(projects_root, True)
    project_root = canonical(project_root, True)
    assert project_root.parent == projects_root, 'Project must be an immediate owned child'
    library = canonical(projects_root / 'recordings', True)
    directory = canonical(library / source_sha256, True)
    source = canonical(directory / 'synthetic.h5')
    assert source.stat().st_nlink == 1, 'Synthetic source must not be hard-linked'

    def read(filename):
        filename = canonical(filename)
        assert filename.stat().st_size <= 1024 * 1024, 'Bounded library metadata required'
        return json.loads(filename.read_text())

    project = read(project_root / 'project.json')
    assert project['format'] == 'recording-project' and type(project['version']) is int and project['version'] == 1
    assert project['project_uuid'] == project_uuid, 'Project manifest identity differs'
    marker = read(library / '.disco-library.json')
    assert marker['format'] == 'disco-recording-library' and type(marker['version']) is int and marker['version'] == 1
    assert isinstance(marker['library_uuid'], str) and re.fullmatch(uuid, marker['library_uuid'])
    registry = read(projects_root / '.disco-recordings.json')
    assert registry['format'] == 'disco-managed-recordings' and type(registry['version']) is int and registry['version'] == 2
    assert list(registry['recordings']) == [source_sha256], 'Only the synthetic recording may be registered'
    entry = registry['recordings'][source_sha256]
    assert entry['path'] == 'recordings/' + source_sha256 + '/synthetic.h5', 'Library locator differs'
    assert entry['owner_kind'] == 'library' and entry['owner_library_uuid'] == marker['library_uuid'], 'Library owner differs'
    assert entry['consumers'] == [{'project_uuid': project_uuid, 'project_directory': project_root.name}], 'Library consumer differs'
    assert digest(source) == source_sha256, 'Managed source differs from sealed input'
    return source, marker['library_uuid']


def check(args):
    import numpy as np
    import scipy.io
    import h5py
    oracle = strict_json(bounded_file(args.oracle)) if getattr(args, 'scenario', None) else json.loads(args.oracle.read_text())
    assert oracle['format'] == 'disco-organization-oracle' and oracle['version'] == 1
    assert len({e['uuid'] for e in oracle['epochs']}) == 63
    scenario = getattr(args, 'scenario', None)
    assert scenario in (None, INCLUSION), 'Unsupported readback scenario'
    assert bool(getattr(args, 'expectation', None)) == bool(scenario), 'Scenario and expectation must be paired'
    inclusion = InclusionEvidence(args, oracle) if scenario else None
    decode = strict_json if inclusion else json.loads
    rows = inclusion.rows if inclusion else oracle['epochs']
    expected = {e['uuid']: e for e in rows}
    count = 61 if inclusion else 63
    managed_source, library_uuid = verify_library_source(args.projects_root, args.project_root,
                                                       args.project_uuid, args.source_sha256)
    checked = set()

    def root_check(meta):
        assert meta['uuid']==oracle['experiment_uuid'] and meta['label']==oracle['root_label']
        assert meta['properties']==oracle['root_properties'] and meta['rig_type']=='PATCH'

    def detail_check(detail,row):
        assert detail['parameters']==row['parameters']
        meta=detail['metadata']
        for level in ('cell','group','block'):
            assert meta[level]['uuid']==row[level+'_uuid']
        assert meta['epoch']['uuid']==row['uuid']
        assert meta['epoch']['start_time']==row['start_time'] and meta['epoch']['end_time']==row['end_time']
        assert meta['epoch']['attributes']['startTimeDotNetDateTimeOffsetTicks']==row['start_ticks']
        assert meta['epoch']['attributes']['endTimeDotNetDateTimeOffsetTicks']==row['end_ticks']

    def stream_check(source, pointer, rate, units, row):
        assert source == str(managed_source), 'Export H5 pointer differs from owned library source'
        source = Path(source)
        assert pointer == row['stream_path'] and float(rate) == oracle['sample_rate'] and units == oracle['units']
        if source not in checked:
            assert digest(source) == args.source_sha256, 'Managed source differs from sealed input'
            checked.add(source)
        with h5py.File(source, 'r') as h5:
            values = h5[pointer + '/data'][:]
            analytic_samples(values, row['ordinal'])

    if inclusion:
        original = args.oracle.parent / 'synthetic.h5'
        bounded_file(original, 16 * 1024 * 1024)
        assert digest(original) == args.source_sha256
        for source in (original, managed_source):
            with h5py.File(source, 'r') as h5:
                for row in oracle['epochs']:
                    analytic_samples(h5[row['stream_path'] + '/data'][:], row['ordinal'])

    with sqlite3.connect(args.sqlite.resolve(strict=True).as_uri() + '?mode=ro', uri=True) as db:
        assert db.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
        assert db.execute('PRAGMA foreign_key_check').fetchall() == []
        ids = [r[0] for r in db.execute('SELECT epoch_uuid FROM epochs')]
        assert len(ids) == count and set(ids) == set(expected)
        assert db.execute('SELECT source_sha256 FROM sources').fetchall()==[(args.source_sha256,)]
        cells={c['uuid']:c for c in oracle['cells']}
        assert set(db.execute('SELECT cell_uuid,source_sha256,cell_label FROM cells'))=={(c['uuid'],args.source_sha256,c['label']) for c in cells.values()}
        assert set(db.execute('SELECT group_uuid,cell_uuid FROM epoch_groups'))=={(c['group_uuid'],c['uuid']) for c in cells.values()}
        assert set(db.execute('SELECT block_uuid,group_uuid,acquisition_protocol FROM epoch_blocks'))=={(c['block_uuid'],c['group_uuid'],oracle['protocol']) for c in cells.values()}
        epoch_rows=db.execute('SELECT epoch_uuid,block_uuid,source_sha256,start_time,end_time,metadata_json FROM epochs').fetchall()
        for identity,block,source_sha,start,end,metadata_json in epoch_rows:
            row=expected[identity]
            assert block==row['block_uuid'] and source_sha==args.source_sha256
            assert start==row['start_time'] and end==row['end_time']
            detail_check(decode(metadata_json),row)
        records = db.execute('SELECT st.epoch_uuid,st.stream_uuid,s.source_path,st.h5_path,st.sample_rate,st.units,st.sample_rate_units,st.sample_count,e.source_sha256 '
                             'FROM streams st JOIN epochs e USING(epoch_uuid) JOIN sources s USING(source_sha256) '
                             "WHERE st.kind='responses'").fetchall()
        assert len(records) == count
        assert {record[1] for record in records}=={row['stream_uuid'] for row in expected.values()}
        for identity, stream, source, pointer, rate, units, rate_units, sample_count, source_sha in records:
            row = expected[identity]
            assert stream == row['stream_uuid'] and rate_units=='Hz' and sample_count==256 and source_sha==args.source_sha256
            stream_check(source, pointer, rate, units, row)
        assert db.execute("SELECT count(*) FROM streams WHERE kind='stimuli'").fetchone()[0] == 0
        if inclusion:
            assert db.execute('SELECT count(*) FROM streams').fetchone()[0] == 61
            for identity, data_path in db.execute('SELECT epoch_uuid,data_path FROM streams'):
                assert data_path == expected[identity]['stream_path'] + '/data'
            metadata = db.execute('SELECT export_uuid,project_uuid,protocol_uuid,format,schema_version,recipe_json,recipe_sha256 FROM export_metadata').fetchall()
            assert len(metadata) == 1
            export_id, project, protocol, format, version, raw_recipe, recipe_hash = metadata[0]
            exact([export_id, project, protocol, format, version], [inclusion.spec['exports']['wheeler-sqlite']['dataset_uuid'],
                  args.project_uuid, inclusion.spec['protocol_uuid'], 'recording-workspace-sqlite', 2])
            recipe = strict_json(raw_recipe); inclusion.recipe(recipe, 'wheeler-sqlite'); assert recipe['content_sha256'] == recipe_hash
            for identity, included, review_state, revision, raw in db.execute('SELECT epoch_uuid,included,review_state,curation_revision,curation_json FROM epochs'):
                exact(strict_json(raw), inclusion.curation[identity])
                exact([included, review_state, revision], [1, inclusion.curation[identity]['review_state'], inclusion.curation[identity]['revision']])
            assert db.execute('SELECT * FROM epoch_tags').fetchall() == []
            assert db.execute('SELECT count(*) FROM stimulus_settings').fetchone()[0] == 0
            assert db.execute('SELECT count(*) FROM epoch_parameters').fetchone()[0] == sum(len(row['parameters']) for row in expected.values())
            tags = db.execute('SELECT target_kind,target_uuid,profile_uuid,tag,revision FROM shared_annotations').fetchall()
            assert tags == [('epoch', inclusion.tagged, args.profile_uuid, args.tag, 1)], 'Exact exported shared tags differ'
            assert db.execute('SELECT author_name FROM shared_annotations').fetchall() == [(inclusion.author,)]
            assert db.execute('SELECT target_kind,target_uuid,profile_uuid,revision FROM annotation_revisions').fetchall() == [('epoch', inclusion.tagged, args.profile_uuid, 1)]
            inclusion.frozen(db, detail_check, stream_check)
            # Native SQLite includes a physical H5 inventory. If supplied, every
            # included epoch must be represented, with no excluded/orphan target.
            inventories = db.execute('SELECT source_sha256 FROM h5_attribute_inventories').fetchall()
            if inventories:
                assert inventories == [(args.source_sha256,)]
                membership([row[0] for row in db.execute('SELECT DISTINCT epoch_uuid FROM h5_attribute_membership')], list(expected))
            else:
                assert db.execute('SELECT count(*) FROM h5_attribute_membership').fetchone()[0] == 0
        for identity, row in expected.items():
            parameters = {key: decode(value) for key,value in db.execute(
                'SELECT field_id,value_json FROM epoch_parameters WHERE epoch_uuid=?', (identity,))}
            if inclusion:
                exact(parameters, {'parameters/' + key: value for key, value in row['parameters'].items()})
                projections = db.execute('SELECT field_id,json_type,value_json,numeric_value,text_value FROM epoch_parameters WHERE epoch_uuid=?', (identity,)).fetchall()
                assert len(projections) == len(row['parameters'])
                for field, kind, raw, numeric, text in projections:
                    value = row['parameters'][field.removeprefix('parameters/')]
                    # The sealed fixture has scalar numeric parameters only.
                    assert type(value) in (int, float)
                    assert kind == 'number' and numeric == value and text is None
                    exact(decode(raw), value)
            for key, value in row['parameters'].items():
                assert parameters['parameters/' + key] == value
        tags = db.execute('SELECT target_uuid,profile_uuid FROM shared_annotations WHERE target_kind=? AND tag=?',
                          ('epoch', args.tag)).fetchall()
        expected_tags = [inclusion.tagged] if inclusion else oracle['tag_ids']
        assert len(tags) == len(expected_tags) and set(tags) == {(identity,args.profile_uuid) for identity in expected_tags}

    assert not zipfile.is_zipfile(args.mat), 'Expected plain MAT, not a legacy archive'
    mat = scipy.io.loadmat(args.mat, simplify_cells=True)
    assert decode(mat['metadata']['epoch_sequence_json']) == [e['uuid'] for e in rows]
    annotations = decode(mat['metadata']['workspace_tags_json'])['entries']
    tagged = [(entry['target_uuid'], tag['profile_uuid']) for entry in annotations
              if entry['target_kind'] == 'epoch' for tag in entry['tags'] if tag['tag'] == args.tag]
    assert len(tagged) == len(expected_tags) and set(tagged) == {(identity, args.profile_uuid) for identity in expected_tags}
    if inclusion:
        assert mat['metadata']['dataset_uuid'] == inclusion.spec['exports']['matlab-mat']['dataset_uuid']
        inclusion.recipe(strict_json(mat['metadata']['recipe_json']), 'matlab-mat')
        document = strict_json(mat['metadata']['workspace_tags_json'])
        assert set(document) == {'format', 'version', 'project_uuid', 'entries'}
        exact([document['format'], document['version'], document['project_uuid']], ['rieke-tag-exchange', 1, args.project_uuid])
        expected_targets = [('epoch', key) for key in expected] + [('cell', key) for key in cells]
        actual_targets = [(entry['target_kind'], entry['target_uuid']) for entry in document['entries']]
        assert len(actual_targets) == len(expected_targets) and set(actual_targets) == set(expected_targets)
        for entry in document['entries']:
            assert entry['source_sha256'] == args.source_sha256
            chips = entry['tags']; assert len(chips) == int(entry['target_kind'] == 'epoch' and entry['target_uuid'] == inclusion.tagged)
            for chip in chips:
                assert chip['tag'] == args.tag and chip['profile_uuid'] == args.profile_uuid and chip['author_name'] == inclusion.author
    def structs(value):
        values=[value] if isinstance(value,dict) else list(np.asarray(value,dtype=object).reshape(-1))
        assert all(isinstance(item,dict) for item in values), 'Malformed MAT structure list'
        return values
    # Enumerate the actual declared hierarchy before comparing any expected IDs.
    # Unknown and duplicate members must fail, not disappear through an oracle filter.
    experiments=structs(mat['experiments'])
    assert len(experiments)==1
    experiment=experiments[0]
    assert experiment['h5_uuid']==oracle['experiment_uuid'] and experiment['label']==oracle['root_label']
    assert experiment['source_sha256']==args.source_sha256
    assert experiment['h5_file']==str(managed_source), 'MAT experiment source differs from owned library'
    root_check(decode(experiment['source_metadata_json']))
    if inclusion:
        assert structs(experiment['tags']) == []
    observed={kind:[] for kind in ('cells','groups','blocks','epochs','responses')}
    for cell in structs(experiment['cells']):
        cell_id=cell['h5_uuid'];observed['cells'].append(cell_id)
        assert cell_id in cells and cell['label']==cells[cell_id]['label']
        if inclusion:
            assert structs(cell['tags']) == []
        for group in structs(cell['epoch_groups']):
            group_id=group['h5_uuid'];observed['groups'].append(group_id)
            assert group_id==cells[cell_id]['group_uuid']
            if inclusion:
                assert structs(group['tags']) == []
            for block in structs(group['epoch_blocks']):
                block_id=block['h5_uuid'];observed['blocks'].append(block_id)
                assert block_id==cells[cell_id]['block_uuid'] and block['protocol_id']==oracle['protocol']
                if inclusion:
                    assert structs(block['tags']) == []
                for epoch in structs(block['epochs']):
                    identity=epoch['h5_uuid'];observed['epochs'].append(identity)
                    assert identity in expected, 'Foreign exported MAT epoch'
                    row=expected[identity]
                    assert (cell_id,group_id,block_id)==(row['cell_uuid'],row['group_uuid'],row['block_uuid'])
                    assert epoch['source_sha256']==args.source_sha256
                    assert epoch['start_time']==row['start_time'] and epoch['end_time']==row['end_time']
                    assert epoch['h5_file']==str(managed_source), 'MAT epoch source differs from owned library'
                    detail_check(decode(epoch['source_metadata_json']),row)
                    if inclusion:
                        assert set(epoch['parameters']) == set(row['parameters'])
                        for key, expected_parameter in row['parameters'].items():
                            assert np.array_equal(epoch['parameters'][key], expected_parameter), 'MAT parameter projection differs'
                        exact(strict_json(epoch['curation_json']), inclusion.curation[identity])
                        inclusion.annotations(strict_json(epoch['workspace_annotations_json']), row)
                        chips = structs(epoch['tags']); assert len(chips) == int(identity == inclusion.tagged)
                        for chip in chips:
                            assert chip['tag'] == args.tag and chip['profile_uuid'] == args.profile_uuid and chip['scope'] == 'epoch' and chip['user'] == inclusion.author
                    assert structs(epoch['stimuli'])==[], 'Unexpected MAT stimuli'
                    responses=structs(epoch['responses']);assert len(responses)==1
                    response=responses[0];observed['responses'].append(response['h5_uuid'])
                    assert response['h5_uuid']==row['stream_uuid']
                    assert response['sample_rate_units']=='Hz' and response['sample_count']==256
                    assert response['source_sha256']==args.source_sha256
                    stream_check(response['h5_file'],response['h5_path'],response['sample_rate'],response['units'],row)
    expected_sets={'cells':set(cells),'groups':{c['group_uuid'] for c in cells.values()},
        'blocks':{c['block_uuid'] for c in cells.values()},'epochs':set(expected),
        'responses':{row['stream_uuid'] for row in expected.values()}}
    for kind,ids in observed.items():
        assert len(ids)==len(expected_sets[kind]) and set(ids)==expected_sets[kind], 'MAT hierarchy membership differs: '+kind
    if inclusion:
        return {'status': 'passed', 'scenario': INCLUSION, 'phase': inclusion.spec['phase'], 'qualification': 'none',
                'expected_sha256': inclusion.expected_sha256, 'oracle_sha256': digest(args.oracle), 'checker_sha256': digest(Path(__file__)),
                'source_sha256': args.source_sha256, 'source_epochs': 63, 'source_samples': 16128, 'epochs': 61,
                'excluded': 2, 'cells': 2, 'streams': 61, 'samples_per_format': 15616,
                'all_samples_exact': True, 'complete_hierarchy_annotations_recipe_curation_exact': True,
                'managed_library_uuid': library_uuid, 'project_uuid': args.project_uuid,
                'sqlite_sha256': digest(args.sqlite), 'mat_sha256': digest(args.mat)}
    return {'status':'passed','epochs':63,'all_samples_exact':True,'sqlite_integrity':True,
            'sqlite_group_tag_membership':True,'mat_group_tag_membership':True,
            'mat_plain_file':True,'exported_identity_time_units_count_source_and_parameters_exact':True,
            'complete_mat_hierarchy_exact':True,'zero_stimuli':True,'mat_chronological_sequence_exact':True,
            'managed_sources_checked':len(checked), 'managed_library_uuid':library_uuid,
            'project_uuid':args.project_uuid, 'sqlite_sha256':digest(args.sqlite), 'mat_sha256':digest(args.mat)}


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('--scenario', choices=[INCLUSION])
    parser.add_argument('--expectation', type=Path)
    for name in ('oracle','sqlite','mat','project-root','projects-root','output'):
        parser.add_argument('--'+name,type=Path,required=True)
    for name in ('source-sha256','project-uuid','tag','profile-uuid'):
        parser.add_argument('--'+name,required=True)
    args = parser.parse_args()
    assert not args.output.exists() and not args.output.is_symlink(), 'Refuse receipt overwrite'
    result = {'status':'unrun'}
    try: result = check(args)
    except BaseException as error:
        result = {'status':'failed','error_type':type(error).__name__,'message':str(error)}
        raise
    finally:
        with args.output.open('x') as handle: json.dump(result,handle,indent=2); handle.write('\n')


if __name__ == '__main__':
    main()

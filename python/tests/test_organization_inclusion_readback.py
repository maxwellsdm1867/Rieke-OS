"""Independent owned artifact shapes; never call application export materializers."""
import copy
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
import uuid
import zlib

import h5py
import numpy as np
import scipy.io

from tools import organization_e2e_readback as reader


def uid(number):
    return str(uuid.UUID(int=number + 1))


def checksum(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()).hexdigest()


def seal(value):
    return {**value, 'content_sha256': checksum(value)}


def write(path, value):
    path.write_text(json.dumps(value), encoding='utf-8')
    return reader.digest(path)


class Artifacts:
    def __init__(self, root, *, full=False):
        self.root = root
        self.fixture = root / 'fixture'; self.fixture.mkdir()
        self.evidence = root / 'inclusion-first'; self.evidence.mkdir()
        self.projects = root / 'projects'; self.project = self.projects / 'synthetic-project'; self.project.mkdir(parents=True)
        self.project_uuid, self.protocol, self.profile, self.library_uuid = map(uid, (8000, 8001, 8002, 8003))
        self.tag = 'organization-' + uid(8004)
        self.oracle = dict(format='disco-organization-oracle', version=1, sample_count=256, sample_rate=10000.0,
            units='pA', formula='global_epoch_ordinal + sample_index / 256', experiment_uuid=uid(8005),
            root_label='Independent synthetic source', root_properties={'fixture': True}, protocol='Synthetic.Protocol', cells=[], epochs=[])
        for index, count in enumerate((61, 2)):
            cell = dict(uuid=uid(100 + index), group_uuid=uid(200 + index), block_uuid=uid(300 + index), label='Cell '+str(index), epoch_ids=[])
            for _ in range(count):
                ordinal = len(self.oracle['epochs']); key = uid(1000 + ordinal)
                row = dict(uuid=key, ordinal=ordinal, cell_uuid=cell['uuid'], group_uuid=cell['group_uuid'], block_uuid=cell['block_uuid'],
                    stream_uuid=uid(2000 + ordinal), stream_path='/epochs/e'+str(ordinal)+'/response',
                    start_time='01/01/2026 00:00:%02d:000000' % ordinal, end_time='01/01/2026 00:00:%02d:025600' % ordinal,
                    start_ticks=638000000000000000+ordinal*10000000, end_ticks=638000000000256000+ordinal*10000000,
                    parameters={'sampleRate': 10000.0, 'fixtureOrdinal': ordinal})
                self.oracle['epochs'].append(row); cell['epoch_ids'].append(key)
            self.oracle['cells'].append(cell)
        self.oracle['tag_ids'] = [row['uuid'] for row in self.oracle['epochs'][61:]]
        self.original = self.fixture / 'synthetic.h5'
        with h5py.File(self.original, 'w') as h5:
            for row in self.oracle['epochs']:
                values = np.empty(256, dtype=[('quantity', '<f8'), ('units', 'S2')])
                values['quantity'] = row['ordinal'] + np.arange(256)/256; values['units'] = b'pA'
                h5.create_dataset(row['stream_path'] + '/data', data=values)
        self.source_hash = reader.digest(self.original)
        self.library = self.projects / 'recordings'; directory = self.library / self.source_hash; directory.mkdir(parents=True)
        self.source = directory / 'synthetic.h5'; shutil.copyfile(self.original, self.source)
        write(self.project / 'project.json', dict(format='recording-project', version=1, project_uuid=self.project_uuid))
        write(self.library / '.disco-library.json', dict(format='disco-recording-library', version=1, library_uuid=self.library_uuid))
        write(self.projects / '.disco-recordings.json', dict(format='disco-managed-recordings', version=2,
            recordings={self.source_hash: dict(path='recordings/'+self.source_hash+'/synthetic.h5', owner_kind='library',
                owner_library_uuid=self.library_uuid, consumers=[dict(project_uuid=self.project_uuid, project_directory='synthetic-project')])}))
        self.oracle_path = self.fixture / 'oracle.json'; self.oracle_hash = write(self.oracle_path, self.oracle)
        self.rows = self.oracle['epochs'] if full else [row for row in self.oracle['epochs'] if row['ordinal'] not in (59, 61)]
        self.curations = {}; self.details = {}
        for row in self.oracle['epochs']:
            detail = dict(parameters=row['parameters'], properties={}, attributes={}, metadata={
                **{level: {'uuid': row[level+'_uuid']} for level in ('cell', 'group', 'block')},
                'epoch': dict(uuid=row['uuid'], start_time=row['start_time'], end_time=row['end_time'],
                    attributes=dict(startTimeDotNetDateTimeOffsetTicks=row['start_ticks'], endTimeDotNetDateTimeOffsetTicks=row['end_ticks']))})
            self.details[row['uuid']] = detail
            fingerprint = hashlib.sha256(json.dumps({'epoch': detail, 'source_sha256': self.source_hash}, sort_keys=True).encode()).hexdigest()
            n = row['ordinal']; self.curations[row['uuid']] = dict(included=n not in (59, 61), reviewed=n == 0,
                review_state='approved' if n == 0 else 'unreviewed', tags=[], metadata_fingerprint=fingerprint,
                revision=3 if n in (59, 61) else int(n == 0), approval_stale=False)
        self.sqlite = self.evidence / 'included-recordings.sqlite'; self.mat = self.evidence / 'included-recordings.mat'
        self.sqlite_recipe = self.recipe('wheeler-sqlite'); self.mat_recipe = self.recipe('matlab-mat')
        self.make_sqlite(); self.mat_value = self.make_mat(); self.save_mat()
        self.expected = self.evidence / 'expectation.json'; self.spec = self.expectation(); self.reseal()
        self.args = SimpleNamespace(scenario=reader.INCLUSION, expectation=self.expected, oracle=self.oracle_path, sqlite=self.sqlite, mat=self.mat,
            project_root=self.project, projects_root=self.projects, project_uuid=self.project_uuid, source_sha256=self.source_hash,
            tag=self.tag, profile_uuid=self.profile)

    def recipe(self, format):
        members = lambda rows: [dict(uuid=row['uuid'], metadata_hash=self.curations[row['uuid']]['metadata_fingerprint']) for row in rows]
        common = dict(project_uuid=self.project_uuid, protocol_uuid=self.protocol, source_revisions=[self.source_hash],
            query={'all': []}, query_sha256=checksum({'all': []}), catalog_ref='owned:synthetic')
        snapshot = seal(dict(format='recording-query-snapshot', version=1, metadata_fingerprint_version=2,
            epochs=members(self.oracle['epochs']), **common))
        return seal(dict(format='recording-export-recipe', version=1, export_uuid=uid(8100 if format=='wheeler-sqlite' else 8101), destination=format,
            query_snapshot=snapshot, epochs=members(self.rows), selection=dict(included=sorted(row['uuid'] for row in self.rows),
                excluded=sorted(row['uuid'] for row in self.oracle['epochs'] if row not in self.rows), held_by_review=[]),
            review=dict(policy='include_unreviewed', approved_epoch_ids=[self.oracle['epochs'][0]['uuid']]), **common))

    def annotations(self, row):
        chips = [dict(target_kind='epoch', target_uuid=row['uuid'], profile_uuid=self.profile, tag=self.tag, revision=1, author_name='Test author')]
        if row['ordinal'] not in (61, 62): chips = []
        return dict(epoch_uuid=row['uuid'], cell_uuid=row['cell_uuid'], cell_tags=[], epoch_tags=chips, effective_tags=chips,
            revisions=dict(cell={}, epoch={self.profile: 1} if chips else {}))

    def record(self, row):
        return dict(**self.details[row['uuid']], epoch_uuid=row['uuid'], cell_uuid=row['cell_uuid'], group_uuid=row['group_uuid'],
            block_uuid=row['block_uuid'], source_sha256=self.source_hash, source_reference=dict(path=str(self.source), sha256=self.source_hash),
            curation=self.curations[row['uuid']], annotations=self.annotations(row), streams=[dict(uuid=row['stream_uuid'], kind='responses',
                h5_path=row['stream_path'], data_path=row['stream_path']+'/data', sample_rate=10000.0, sample_rate_units='Hz', sample_count=256, units='pA')])

    def make_sqlite(self):
        with sqlite3.connect(self.sqlite) as db:
            db.executescript('''
CREATE TABLE sources(source_sha256 TEXT PRIMARY KEY,source_path TEXT);
CREATE TABLE cells(cell_uuid TEXT PRIMARY KEY,source_sha256 TEXT,cell_label TEXT);
CREATE TABLE epoch_groups(group_uuid TEXT PRIMARY KEY,cell_uuid TEXT);
CREATE TABLE epoch_blocks(block_uuid TEXT PRIMARY KEY,group_uuid TEXT,acquisition_protocol TEXT);
CREATE TABLE epochs(epoch_uuid TEXT PRIMARY KEY,block_uuid TEXT,source_sha256 TEXT,start_time TEXT,end_time TEXT,metadata_json TEXT,included INTEGER,review_state TEXT,curation_revision INTEGER,curation_json TEXT);
CREATE TABLE streams(epoch_uuid TEXT REFERENCES epochs,stream_uuid TEXT,kind TEXT,h5_path TEXT,sample_rate REAL,units TEXT,sample_rate_units TEXT,sample_count INTEGER,data_path TEXT);
CREATE TABLE epoch_parameters(epoch_uuid TEXT REFERENCES epochs,field_id TEXT,value_json TEXT,json_type TEXT,numeric_value REAL,text_value TEXT);
CREATE TABLE stimulus_settings(epoch_uuid TEXT REFERENCES epochs,field_id TEXT,value_json TEXT);
CREATE TABLE shared_annotations(target_kind TEXT,target_uuid TEXT,profile_uuid TEXT,tag TEXT,revision INTEGER,author_name TEXT);
CREATE TABLE annotation_revisions(target_kind TEXT,target_uuid TEXT,profile_uuid TEXT,revision INTEGER);
CREATE TABLE epoch_tags(epoch_uuid TEXT REFERENCES epochs,tag TEXT);
CREATE TABLE export_metadata(export_uuid TEXT,project_uuid TEXT,protocol_uuid TEXT,format TEXT,schema_version INTEGER,recipe_json TEXT,recipe_sha256 TEXT);
CREATE TABLE frozen_records(epoch_uuid TEXT REFERENCES epochs,codec TEXT,raw_size INTEGER,record_sha256 TEXT,payload BLOB);
CREATE TABLE h5_attribute_inventories(source_sha256 TEXT);
CREATE TABLE h5_attribute_membership(epoch_uuid TEXT REFERENCES epochs,field_id TEXT);
''')
            db.execute('INSERT INTO sources VALUES (?,?)', (self.source_hash, str(self.source)))
            for cell in self.oracle['cells']:
                db.execute('INSERT INTO cells VALUES (?,?,?)', (cell['uuid'], self.source_hash, cell['label']))
                db.execute('INSERT INTO epoch_groups VALUES (?,?)', (cell['group_uuid'], cell['uuid']))
                db.execute('INSERT INTO epoch_blocks VALUES (?,?,?)', (cell['block_uuid'], cell['group_uuid'], self.oracle['protocol']))
            recipe = self.sqlite_recipe
            db.execute('INSERT INTO export_metadata VALUES (?,?,?,?,?,?,?)', (recipe['export_uuid'], self.project_uuid, self.protocol,
                'recording-workspace-sqlite', 2, json.dumps(recipe), recipe['content_sha256']))
            db.execute('INSERT INTO h5_attribute_inventories VALUES (?)', (self.source_hash,))
            for row in self.rows:
                identity = row['uuid']; curation = self.curations[identity]
                db.execute('INSERT INTO epochs VALUES (?,?,?,?,?,?,?,?,?,?)', (identity, row['block_uuid'], self.source_hash, row['start_time'], row['end_time'],
                    json.dumps(self.details[identity]), 1, curation['review_state'], curation['revision'], json.dumps(curation)))
                db.execute('INSERT INTO streams VALUES (?,?,?,?,?,?,?,?,?)', (identity, row['stream_uuid'], 'responses', row['stream_path'], 10000.0, 'pA', 'Hz', 256, row['stream_path']+'/data'))
                for key, value in row['parameters'].items(): db.execute('INSERT INTO epoch_parameters VALUES (?,?,?,?,?,?)', (identity, 'parameters/'+key, json.dumps(value), 'number', value, None))
                db.execute('INSERT INTO h5_attribute_membership VALUES (?,?)', (identity, 'fixture'))
                raw = json.dumps(self.record(row)).encode()
                db.execute('INSERT INTO frozen_records VALUES (?,?,?,?,?)', (identity, 'zlib-json', len(raw), hashlib.sha256(raw).hexdigest(), zlib.compress(raw)))
                if row['ordinal'] in (61, 62):
                    db.execute('INSERT INTO shared_annotations VALUES (?,?,?,?,?,?)', ('epoch', identity, self.profile, self.tag, 1, 'Test author'))
                    db.execute('INSERT INTO annotation_revisions VALUES (?,?,?,?)', ('epoch', identity, self.profile, 1))

    def make_mat(self):
        cells = []
        for cell in self.oracle['cells']:
            epochs = []
            for row in self.rows:
                if row['cell_uuid'] != cell['uuid']: continue
                chips = [dict(user='Test author', tag=self.tag, profile_uuid=self.profile, scope='epoch')] if row['ordinal'] in (61, 62) else []
                epochs.append(dict(h5_uuid=row['uuid'], source_sha256=self.source_hash, start_time=row['start_time'], end_time=row['end_time'], h5_file=str(self.source),
                    parameters=row['parameters'].copy(),
                    source_metadata_json=json.dumps(self.details[row['uuid']]), curation_json=json.dumps(self.curations[row['uuid']]),
                    workspace_annotations_json=json.dumps(self.annotations(row)), tags=chips, stimuli=[], responses=[dict(h5_uuid=row['stream_uuid'],
                        h5_file=str(self.source), h5_path=row['stream_path'], sample_rate=10000.0, sample_rate_units='Hz', sample_count=256, source_sha256=self.source_hash, units='pA')]))
            cells.append(dict(h5_uuid=cell['uuid'], label=cell['label'], tags=[], epoch_groups=[dict(h5_uuid=cell['group_uuid'], tags=[], epoch_blocks=[dict(
                h5_uuid=cell['block_uuid'], protocol_id=self.oracle['protocol'], tags=[], epochs=epochs)])]))
        entries = []
        for kind, ids in (('cell', [row['uuid'] for row in self.oracle['cells']]), ('epoch', [row['uuid'] for row in self.rows])):
            for key in ids:
                tags = [dict(tag=self.tag, profile_uuid=self.profile, author_name='Test author')] if kind == 'epoch' and key in self.oracle['tag_ids'] else []
                entries.append(dict(target_kind=kind, target_uuid=key, source_sha256=self.source_hash, tags=tags))
        return dict(metadata=dict(dataset_uuid=self.mat_recipe['export_uuid'], recipe_json=json.dumps(self.mat_recipe),
            epoch_sequence_json=json.dumps([row['uuid'] for row in self.rows]), workspace_tags_json=json.dumps(dict(format='rieke-tag-exchange', version=1, project_uuid=self.project_uuid, entries=entries))),
            experiments=[dict(h5_uuid=self.oracle['experiment_uuid'], label=self.oracle['root_label'], source_sha256=self.source_hash, h5_file=str(self.source), tags=[],
                source_metadata_json=json.dumps(dict(uuid=self.oracle['experiment_uuid'], label=self.oracle['root_label'], properties=self.oracle['root_properties'], rig_type='PATCH')), cells=cells)])

    def save_mat(self):
        scipy.io.savemat(self.mat, self.mat_value, long_field_names=True)

    def expectation(self):
        fixture = dict(status='passed', parser_preflight={'status': 'passed'}, oracle_sha256=self.oracle_hash, h5_sha256=self.source_hash)
        fixture_hash = write(self.evidence / 'fixture-receipt.json', fixture)
        mask = dict(format='recording-selection-mask', version=1, protocol_uuid=self.protocol, source_revisions=[self.source_hash],
            epochs=[dict(epoch_uuid=row['uuid'], included=row['ordinal'] not in (59, 61)) for row in self.oracle['epochs']])
        mask_hash = write(self.evidence / 'mixed-final.json', mask)
        state = dict(project_uuid=self.project_uuid, protocol_uuid=self.protocol, profile_uuid=self.profile, query_revision='a'*64,
            epochs=[dict(epoch_uuid=row['uuid'], **self.curations[row['uuid']], shared_tags=[dict(tag=self.tag, profile_uuid=self.profile)] if row['ordinal'] in (61, 62) else []) for row in self.oracle['epochs']])
        snapshots_hash = write(self.evidence / 'snapshots.json', {'after': state})
        targets = [dict(target_kind='epoch', target_uuid=row['uuid'], tags=self.annotations(row)['epoch_tags'],
            revisions=self.annotations(row)['revisions']['epoch']) for row in self.oracle['epochs']]
        shared_hash = write(self.evidence / 'shared-targets.json', targets)
        hashes = {'snapshots.json': snapshots_hash, 'mixed-final.json': mask_hash}
        mask_expected = dict(scenario='mask-json-roundtrip-v1', phase='first', project_uuid=self.project_uuid, protocol_uuid=self.protocol, profile_uuid=self.profile,
            oracle_sha256=self.oracle_hash, h5_sha256=self.source_hash, checker_sha256='c'*64, artifact_sha256=hashes)
        mask_expected_hash = write(self.evidence / 'mask-expected.json', mask_expected)
        mask_result_hash = write(self.evidence / 'mask-result.json', dict(status='passed', scenario='mask-json-roundtrip-v1', phase='first',
            epochs=63, included=61, project_uuid=self.project_uuid, protocol_uuid=self.protocol, profile_uuid=self.profile,
            expected_sha256=mask_expected_hash, artifact_sha256=hashes))
        gate = dict(format='disco-organization-execution-gate', version=6, scenario=reader.INCLUSION, status='passed', parent_review='approved',
            inclusion_export=reader.INCLUSION_RULE,
            control_authority=['ordinary-ui-mask-roundtrip', 'ordinary-ui-included-export'], candidate_commit='a'*40, harness_commit='b'*40,
            bundle_inventory_sha256='c'*64, fixture_receipt_sha256=fixture_hash,
            harness_files={'tools/organization_e2e_readback.py': reader.digest(Path(reader.__file__)), 'tools/organization_mask_readback.py': 'c'*64})
        gate_hash = write(self.evidence / 'gate.json', gate)
        return dict(format='disco-organization-inclusion-expectation', version=1, scenario=reader.INCLUSION, phase='first',
            candidate_commit=gate['candidate_commit'], harness_commit=gate['harness_commit'], gate_sha256=gate_hash, bundle_inventory_sha256='c'*64,
            checker_sha256=reader.digest(Path(reader.__file__)), oracle_sha256=self.oracle_hash, fixture_receipt_sha256=fixture_hash, h5_sha256=self.source_hash,
            project_uuid=self.project_uuid, protocol_uuid=self.protocol, profile_uuid=self.profile, tag=self.tag, excluded_ordinals=[59, 61], reviewed_ordinals=[0],
            source_revisions=[self.source_hash], mask_expected_sha256=mask_expected_hash, mask_result_sha256=mask_result_hash,
            final_mask_sha256=mask_hash, shared_targets_sha256=shared_hash, exports={format: dict(format=format, dataset_uuid=uid(8100+index), event_uuid=uid(8200+index),
                epoch_count=61, artifact_sha256=reader.digest(file), filename=file.name) for index, (format, file) in enumerate(zip(reader.FORMATS, (self.sqlite, self.mat)))})

    def reseal(self):
        # Only the transport digest changes in mutation controls. All scientific
        # expectations remain the original oracle and fixed exclusion rule.
        for format, file in zip(reader.FORMATS, (self.sqlite, self.mat)):
            self.spec['exports'][format]['artifact_sha256'] = reader.digest(file)
        write(self.expected, self.spec)

    def sql(self, sql, parameters=()):
        with sqlite3.connect(self.sqlite) as db:
            db.execute(sql, parameters)
        self.reseal()


class InclusionReadbackTests(unittest.TestCase):
    def fixture(self, **options):
        temporary = tempfile.TemporaryDirectory(prefix='disco-inclusion-readback-')
        self.addCleanup(temporary.cleanup)
        return Artifacts(Path(temporary.name).resolve(), **options)

    def test_real_independent_61_artifacts_and_default_63_boundary(self):
        value = self.fixture(); result = reader.check(value.args)
        self.assertEqual((result['epochs'], result['samples_per_format'], result['source_samples']), (61, 15616, 16128))
        with self.assertRaises(AssertionError): reader.check(SimpleNamespace(**{**vars(value.args), 'scenario': None, 'expectation': None}))
        full = self.fixture(full=True)
        self.assertEqual(reader.check(SimpleNamespace(**{**vars(full.args), 'scenario': None, 'expectation': None}))['epochs'], 63)
        with self.assertRaises(AssertionError): reader.check(full.args)

    def test_actual_cli_pass_and_exclusive_failure_receipt(self):
        value = self.fixture(); output = value.root / 'result.json'
        command = [sys.executable, '-I', '-B', str(Path(reader.__file__).resolve()), '--output', str(output)]
        for name, item in vars(value.args).items(): command += ['--'+name.replace('_', '-'), str(item)]
        good = subprocess.run(command, capture_output=True, text=True, timeout=30)
        self.assertEqual(good.returncode, 0, good.stderr); self.assertEqual(json.loads(output.read_text())['epochs'], 61)
        before = output.read_bytes(); repeated = subprocess.run(command, capture_output=True, timeout=30)
        self.assertNotEqual(repeated.returncode, 0); self.assertEqual(output.read_bytes(), before)
        failed = value.root / 'failed.json'; command[command.index('--output')+1] = str(failed)
        value.sql('UPDATE streams SET units=? WHERE epoch_uuid=?', ('mV', value.rows[0]['uuid']))
        result = subprocess.run(command, capture_output=True, timeout=30)
        self.assertNotEqual(result.returncode, 0); self.assertEqual(json.loads(failed.read_text())['status'], 'failed')

    def test_closed_expectation_hash_and_link_refusals(self):
        value = self.fixture()
        for key, replacement in [('excluded_ordinals', [0, 1]), ('scenario', 'other'), ('checker_sha256', '0'*64),
            ('gate_sha256', '0'*64), ('oracle_sha256', '0'*64), ('h5_sha256', '0'*64), ('version', True), ('extra', True)]:
            old = copy.deepcopy(value.spec); value.spec[key] = replacement; value.reseal()
            with self.subTest(key=key), self.assertRaises((AssertionError, KeyError)): reader.check(value.args)
            value.spec = old; value.reseal()
        target = value.evidence / 'actual.sqlite'; value.sqlite.rename(target); value.sqlite.symlink_to(target)
        with self.assertRaises(AssertionError): reader.check(value.args)

    def test_strict_expectation_json_refuses_duplicate_nonfinite_utf16_and_unknown_fields(self):
        value = self.fixture(); raw = value.expected.read_bytes()
        for altered in (raw.replace(b'"version": 1', b'"version": 1, "version": 1'),
                        raw.replace(b'"version": 1', b'"version": NaN'), raw.decode().encode('utf-16')):
            value.expected.write_bytes(altered)
            with self.assertRaises((AssertionError, ValueError, UnicodeError)): reader.check(value.args)
        value.expected.write_bytes(raw)
        self.assertEqual(reader.check(value.args)['epochs'], 61)

    def test_sqlite_membership_streams_annotations_and_frozen_controls(self):
        mutations = [
            ('DELETE FROM epochs WHERE epoch_uuid=?', lambda f: (f.oracle['epochs'][60]['uuid'],)),
            ('INSERT INTO streams SELECT * FROM streams LIMIT 1', lambda f: ()),
            ('UPDATE streams SET epoch_uuid=? WHERE epoch_uuid=?', lambda f: (f.oracle['epochs'][61]['uuid'], f.rows[0]['uuid'])),
            ('UPDATE streams SET kind=? WHERE epoch_uuid=?', lambda f: ('foreign', f.rows[0]['uuid'])),
            ('UPDATE streams SET h5_path=? WHERE epoch_uuid=?', lambda f: ('/wrong', f.rows[0]['uuid'])),
            ('UPDATE streams SET sample_count=? WHERE epoch_uuid=?', lambda f: (255, f.rows[0]['uuid'])),
            ('UPDATE streams SET sample_rate=? WHERE epoch_uuid=?', lambda f: (9999, f.rows[0]['uuid'])),
            ('UPDATE streams SET sample_rate_units=? WHERE epoch_uuid=?', lambda f: ('kHz', f.rows[0]['uuid'])),
            ('UPDATE streams SET data_path=? WHERE epoch_uuid=?', lambda f: ('/wrong/data', f.rows[0]['uuid'])),
            ('UPDATE epochs SET start_time=? WHERE epoch_uuid=?', lambda f: ('wrong', f.rows[0]['uuid'])),
            ('UPDATE epoch_parameters SET numeric_value=numeric_value+1', lambda f: ()),
            ('UPDATE epoch_parameters SET text_value=?', lambda f: ('invented',)),
            ('UPDATE epoch_parameters SET json_type=?', lambda f: ('string',)),
            ('INSERT INTO epoch_parameters SELECT * FROM epoch_parameters LIMIT 1', lambda f: ()),
            ('INSERT INTO shared_annotations VALUES (?,?,?,?,?,?)', lambda f: ('epoch', f.oracle['epochs'][61]['uuid'], f.profile, f.tag, 1, 'Test author')),
            ('DELETE FROM shared_annotations', lambda f: ()),
            ('UPDATE annotation_revisions SET revision=2', lambda f: ()),
            ('INSERT INTO shared_annotations VALUES (?,?,?,?,?,?)', lambda f: ('cell', f.oracle['cells'][0]['uuid'], f.profile, f.tag, 1, 'Test author')),
            ('UPDATE frozen_records SET record_sha256=?', lambda f: ('0'*64,)),
            ('UPDATE frozen_records SET raw_size=raw_size+1', lambda f: ()),
            ('DELETE FROM h5_attribute_membership WHERE epoch_uuid=?', lambda f: (f.rows[0]['uuid'],)),
        ]
        for sql, parameters in mutations:
            with self.subTest(sql=sql):
                value = self.fixture(); value.sql(sql, parameters(value))
                with self.assertRaises((AssertionError, KeyError)): reader.check(value.args)

    def test_frozen_annotation_payload_cannot_hide_excluded_target(self):
        value = self.fixture(); key = value.rows[0]['uuid']
        with sqlite3.connect(value.sqlite) as db:
            raw = zlib.decompress(db.execute('SELECT payload FROM frozen_records WHERE epoch_uuid=?', (key,)).fetchone()[0])
            record = json.loads(raw); record['annotations']['epoch_uuid'] = value.oracle['epochs'][61]['uuid']; altered = json.dumps(record).encode()
            db.execute('UPDATE frozen_records SET raw_size=?,record_sha256=?,payload=? WHERE epoch_uuid=?', (len(altered), hashlib.sha256(altered).hexdigest(), zlib.compress(altered), key))
        value.reseal()
        with self.assertRaises(AssertionError): reader.check(value.args)

    def test_mat_declared_membership_sequence_annotations_and_empty_ancestors(self):
        for mutation in ('sequence', 'duplicate', 'empty-cell', 'empty-group', 'empty-block', 'annotation', 'curation', 'stimulus', 'response', 'tag', 'parameter'):
            with self.subTest(mutation=mutation):
                value = self.fixture(); experiment = value.mat_value['experiments'][0]; cell = experiment['cells'][0]
                group = cell['epoch_groups'][0]; block = group['epoch_blocks'][0]; epoch = block['epochs'][0]
                if mutation == 'sequence': value.mat_value['metadata']['epoch_sequence_json'] = json.dumps(list(reversed([row['uuid'] for row in value.rows])))
                elif mutation == 'duplicate': block['epochs'].append(copy.deepcopy(epoch))
                elif mutation == 'empty-cell': experiment['cells'].append(dict(h5_uuid=uid(9999), label='foreign', tags=[], epoch_groups=[]))
                elif mutation == 'empty-group': cell['epoch_groups'].append(dict(h5_uuid=uid(9998), epoch_blocks=[]))
                elif mutation == 'empty-block': group['epoch_blocks'].append(dict(h5_uuid=uid(9997), protocol_id=value.oracle['protocol'], epochs=[]))
                elif mutation == 'annotation':
                    data = json.loads(epoch['workspace_annotations_json']); data['epoch_uuid'] = value.oracle['epochs'][61]['uuid']; epoch['workspace_annotations_json'] = json.dumps(data)
                elif mutation == 'curation':
                    data = json.loads(epoch['curation_json']); data['included'] = False; epoch['curation_json'] = json.dumps(data)
                elif mutation == 'stimulus': epoch['stimuli'] = [copy.deepcopy(epoch['responses'][0])]
                elif mutation == 'response': epoch['responses'].append(copy.deepcopy(epoch['responses'][0]))
                elif mutation == 'tag': epoch['tags'] = [dict(tag=value.tag, profile_uuid=value.profile, scope='epoch', user='Test')]
                elif mutation == 'parameter': epoch['parameters']['fixtureOrdinal'] += 1
                value.save_mat(); value.reseal()
                with self.assertRaises((AssertionError, KeyError)): reader.check(value.args)

    def test_source_hash_and_direct_analytic_sample_refusal(self):
        value = self.fixture()
        with h5py.File(value.source, 'r+') as h5:
            dataset = h5[value.rows[0]['stream_path']+'/data']; samples = dataset[:]; samples['quantity'][0] += .5; dataset[:] = samples
        with self.assertRaises(AssertionError): reader.check(value.args)
        with self.assertRaisesRegex(AssertionError, 'Analytic samples'): reader.analytic_samples(samples, value.rows[0]['ordinal'])


if __name__ == '__main__':
    unittest.main()

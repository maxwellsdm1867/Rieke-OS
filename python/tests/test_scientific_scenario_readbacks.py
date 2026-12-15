"""Inert retained-evidence controls. No native, database or path access."""
import copy
import json
import unittest
import uuid

from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'tools'))
try:
    import scientific_scenario_readbacks as reader
finally:
    sys.path.pop(0)


def uid(n):
    return str(uuid.UUID(int=n + 1))


def encoded(value):
    return json.dumps(value).encode()


class RetainedReadbacks(unittest.TestCase):
    def setUp(self):
        self.ids = [uid(i) for i in range(63)]
        self.binding = dict(protocol_uuid=uid(70), profile_uuid=uid(71), project_uuid=uid(72))
        self.source = '1' * 64
        self.group = dict(tag='organization-' + uid(73), exact_targets=self.ids[61:], profile_uuid=uid(71))
        self.mask = dict(format='recording-selection-mask', version=1, source_revisions=[self.source],
                         protocol_uuid=uid(70), epochs=[dict(epoch_uuid=x, included=n not in (59, 61))
                                                      for n, x in enumerate(self.ids)])

    def test_exact_mask_rejects_partial_duplicate_foreign_and_non_boolean(self):
        def validate(value):
            reader.mask_files({'mixed-before.json': encoded(value)}, self.binding, self.ids, self.source)
        validate(self.mask)
        for mutate in (lambda rows: rows.pop(), lambda rows: rows[0].update(included=1),
                       lambda rows: rows[1].update(epoch_uuid=uid(0)),
                       lambda rows: rows[0].update(epoch_uuid=uid(100)), lambda rows: rows[61].update(included=True)):
            value = copy.deepcopy(self.mask)
            mutate(value['epochs'])
            with self.assertRaises(ValueError):
                validate(value)

    def test_negative_inputs_are_exact_single_defects(self):
        for reason in reader.NEGATIVE:
            name = 'negative-' + reason + '.json'
            with self.subTest(reason=reason), self.assertRaises(ValueError):
                reader.mask_files({name: encoded(self.mask)}, self.binding, self.ids, self.source)
        reader.mask_files({'negative-truncated.json': encoded(self.mask)[:-1]}, self.binding, self.ids, self.source)
        self.mask['epochs'][0]['included'] = 1
        reader.mask_files({'negative-boolean.json': encoded(self.mask)}, self.binding, self.ids, self.source)
        with self.assertRaises(ValueError):
            reader.decode(b'{"included":false,"included":true}')

    def test_every_refusal_preserves_curation_and_both_shared_targets(self):
        states = {}
        for step, name in enumerate(('initial', 'reviewed', 'before', 'restored', 'after', 'reopened')):
            rows = []
            for n, x in enumerate(self.ids):
                marked = n == 0 and step > 0
                rev = [0, 0, 1, 2, 3, 3][step] if n in (59, 61) else int(marked)
                shared = [dict(tag=self.group['tag'], profile_uuid=uid(71))] if n in (61, 62) else []
                rows.append(dict(epoch_uuid=x, included=marked or rev % 2 == 0, reviewed=marked, revision=rev,
                                 review_state='approved' if marked else 'unreviewed', tags=[], shared_tags=shared,
                                 metadata_fingerprint='b'*64, approval_stale=False))
            states[name] = dict(self.binding, query_revision='protocol-state-v4:' + str(step)*64, epochs=rows)
        for reason in reader.NEGATIVE:
            states[reason] = copy.deepcopy(states['after'])
        reader.snapshots(states, self.binding, self.ids, self.group, True)
        for name, n, change in [('before', 59, dict(included=True)), ('reopened', 62, dict(shared_tags=[])),
                                ('reviewed', 0, dict(reviewed=False)), ('foreign', 61, dict(revision=4)),
                                ('restored', 12, dict(metadata_fingerprint='c'*64))]:
            changed = copy.deepcopy(states)
            changed[name]['epochs'][n].update(change)
            with self.subTest(name=name), self.assertRaises(ValueError):
                reader.snapshots(changed, self.binding, self.ids, self.group, True)

    def test_export_pair_binds_count_format_and_event_identities(self):
        formats = {fmt: dict(format=fmt, filename='included-recordings.' + suffix, epoch_count=61,
                             size=100, automatic_download=True, dataset_uuid=uid(10+i), event_uuid=uid(20+i),
                             sha256=str(i)*64)
                   for i, (fmt, suffix) in enumerate([('wheeler-sqlite', 'sqlite'), ('matlab-mat', 'mat')])}
        record = {'included-export': dict(formats=formats, included_epochs=61, source_epochs=63, samples_per_format=15616)}
        reader.exports(record, True)
        for change in [dict(size=True), dict(epoch_count=63), dict(dataset_uuid=uid(10)),
                       dict(automatic_download=False), dict(sha256='0'*64), dict(filename='../file')]:
            changed = copy.deepcopy(record)
            changed['included-export']['formats']['matlab-mat'].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                reader.exports(changed, True)

    def test_cold_result_must_repeat_initial_export_proof(self):
        files = {'full.sqlite': b'SQLite format 3\x00content', 'full.mat': b'MATLAB 5.0 MAT-file content'}
        formats = {}
        for i, (fmt, ext) in enumerate(reader.FORMATS.items()):
            raw = files['full.' + ext]
            formats[fmt] = dict(epoch_count=63, size=len(raw), automatic_download=True,
                                dataset_uuid=uid(10+2*i), event_uuid=uid(11+2*i), sha256=reader.sha(raw))
        result = dict(status='passed', epochs=63, all_samples_exact=True, sqlite_integrity=True,
                      sqlite_group_tag_membership=True, mat_group_tag_membership=True, mat_plain_file=True,
                      exported_identity_time_units_count_source_and_parameters_exact=True,
                      complete_mat_hierarchy_exact=True, zero_stimuli=True, mat_chronological_sequence_exact=True,
                      managed_sources_checked=1, managed_library_uuid=uid(50), project_uuid=uid(51),
                      sqlite_sha256=reader.sha(files['full.sqlite']), mat_sha256=reader.sha(files['full.mat']))
        imp = dict(managed_library_uuid=uid(50))
        check = {'project': dict(project_uuid=uid(51)), 'readback': result, 'reopened-readback': result,
                 'export': dict(all_protocol_epochs=63, formats=formats), 'trace': dict(epoch_uuid=uid(60)),
                 'reopen': dict(same_project_uuid=True, new_session=True, tags_and_exports_persisted=True,
                                trace_exact=True, reopened_epoch_page=dict(epoch_uuid=uid(60), offset=60,
                                epoch_ids=[uid(60)], renderer_request_id=9, revision='b'*64))}
        artifacts = {**files, 'readback.json': encoded(result), 'reopened-readback.json': encoded(result)}
        check['verify-tags'] = dict(verified=True)
        for recovered in (False, True):
            retained = artifacts.copy()
            if recovered:
                del retained['reopened-readback.json']
            reader.full(check, retained, imp, recovered)
            for fmt, ext in reader.FORMATS.items():
                name = 'full.' + ext
                for fault in ('missing', 'changed', 'size', 'header'):
                    bad = retained.copy()
                    record = copy.deepcopy(check)
                    item = record['export']['formats'][fmt]
                    if fault == 'missing':
                        del bad[name]
                    elif fault == 'changed':
                        bad[name] = bad[name][:-1] + b'!'
                    elif fault == 'size':
                        item['size'] += 1
                    else:
                        # Rebind every digest to prove the header is independently required.
                        bad[name] = b'!' + bad[name][1:]
                        item['sha256'] = reader.sha(bad[name])
                        for key in ('readback', 'reopened-readback'):
                            if key + '.json' in bad:
                                record[key][ext + '_sha256'] = item['sha256']
                                bad[key + '.json'] = encoded(record[key])
                    with self.subTest(recovered=recovered, name=name, fault=fault), self.assertRaises(ValueError):
                        reader.full(record, bad, imp, recovered)
        for change in [dict(all_samples_exact=1), dict(epochs=61), dict(project_uuid=uid(40)),
                       dict(sqlite_sha256='2'*64), dict(mat_group_tag_membership=False)]:
            artifacts['reopened-readback.json'] = encoded(dict(result, **change))
            with self.subTest(change=change), self.assertRaises(ValueError):
                reader.full(check, artifacts, imp, False)
        del artifacts['reopened-readback.json']
        check['verify-tags']['verified'] = False
        with self.assertRaises(ValueError):
            reader.full(check, artifacts, imp, True)

    def test_closed_safe_failure(self):
        for unit in [*reader.IMPORTS, 'unknown']:
            with self.assertRaisesRegex(ValueError, '^invalid_scenario_readback$'):
                reader.validate_readbacks(unit, {'checks': []}, {}, {'../../private': b'no'}, {}, None)

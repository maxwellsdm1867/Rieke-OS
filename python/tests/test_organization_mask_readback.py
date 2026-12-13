"""Synthetic artifact controls for the independent JSON checker. No native run."""
import copy
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import uuid

from tools import organization_e2e_fixture as fixture
from tools import organization_mask_readback as reader


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encode(value):
    return json.dumps(value, separators=(',', ':')).encode()


class MaskReadbackTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.artifacts = self.root / 'files'
        self.artifacts.mkdir()
        self.expected = self.root / 'expected.json'
        self.oracle = self.root / 'oracle.json'
        truth = fixture.specification('7d0b2031-230f-4d74-9ee2-2064df325fdc')
        self.oracle.write_bytes(encode(truth))
        self.ids = [row['uuid'] for row in truth['epochs']]
        self.source = digest(b'synthetic source')
        self.checker = Path(reader.__file__).resolve()
        self.bindings = {key: str(uuid.uuid4()) for key in ('project_uuid', 'protocol_uuid', 'profile_uuid')}
        self.tag = 'organization-' + str(uuid.uuid4())
        self.spec = {**self.bindings, 'scenario': 'mask-json-roundtrip-v1', 'phase': 'first',
                     'oracle_sha256': digest(self.oracle.read_bytes()), 'checker_sha256': digest(self.checker.read_bytes()),
                     'h5_sha256': self.source, 'source_revisions': [self.source], 'tag': self.tag,
                     'excluded_ordinals': [59, 61], 'reviewed_ordinals': [0], 'artifact_sha256': {}}
        self.mask = {'format': 'recording-selection-mask', 'version': 1,
                     'protocol_uuid': self.bindings['protocol_uuid'], 'source_revisions': [self.source],
                     'epochs': [{'epoch_uuid': key, 'included': i not in (59, 61)}
                                for i, key in enumerate(self.ids)]}
        for stage in ('before', 'after', 'final'):
            self.save(f'mixed-{stage}.json', encode(self.mask))
        self.snapshots = {}
        rows = [{'epoch_uuid': key, 'included': True, 'review_state': 'unreviewed', 'reviewed': False,
                 'tags': [], 'metadata_fingerprint': digest(key.encode()), 'revision': 0, 'approval_stale': False,
                 'shared_tags': [{'tag': self.tag, 'profile_uuid': self.bindings['profile_uuid']}]
                 if key in truth['tag_ids'] else []} for key in self.ids]

        def capture(stage):
            self.snapshots[stage] = {**self.bindings, 'query_revision': 'protocol-state-v5:' + digest(stage.encode()),
                                     'epochs': copy.deepcopy(rows)}

        capture('initial')
        rows[0].update(review_state='approved', reviewed=True, revision=1)
        capture('reviewed')
        for stage in ('before', 'restored', 'after'):
            for i in (59, 61):
                rows[i]['included'] = not rows[i]['included']
                rows[i]['revision'] += 1
            capture(stage)
        foreign = '00000000-0000-4000-8000-000000000000'
        for reason, mutate in {
            'truncated': lambda m: None,
            'protocol': lambda m: m.update(protocol_uuid=foreign),
            'foreign': lambda m: m['epochs'][0].update(epoch_uuid=foreign),
            'missing': lambda m: m['epochs'].pop(),
            'duplicate': lambda m: m['epochs'][1].update(epoch_uuid=self.ids[0]),
            'boolean': lambda m: m['epochs'][0].update(included=1),
            'source': lambda m: m.update(source_revisions=['0' * 64])
        }.items():
            submission = copy.deepcopy(self.mask)
            mutate(submission)
            data = encode(submission)
            self.save(f'negative-{reason}.json', data[:-1] if reason == 'truncated' else data)
            self.snapshots[reason] = copy.deepcopy(self.snapshots['after'])
        self.save('snapshots.json', encode(self.snapshots))

    def save(self, name, data):
        (self.artifacts / name).write_bytes(data)
        self.spec['artifact_sha256'][name] = digest(data)
        self.expected.write_bytes(encode(self.spec))

    def check(self):
        return reader.check(self.oracle, self.expected, self.artifacts)

    def test_real_cli_semantic_order_and_exclusive_output(self):
        self.mask['epochs'].reverse()
        self.save('mixed-after.json', json.dumps(self.mask, indent=2, sort_keys=True).encode())
        output = self.root / 'result.json'
        command = [sys.executable, '-I', '-B', self.checker, '--expected', self.expected,
                   '--oracle', self.oracle, '--artifacts', self.artifacts, '--output', output]
        subprocess.run(command, check=True, capture_output=True, timeout=10)
        result = json.loads(output.read_text())
        self.assertEqual(result, {**self.bindings, 'status': 'passed', 'scenario': self.spec['scenario'],
                                  'phase': 'first', 'epochs': 63, 'included': 61,
                                  'artifact_sha256': self.spec['artifact_sha256'],
                                  'expected_sha256': digest(self.expected.read_bytes())})
        output.write_bytes(b'preserve')
        self.assertNotEqual(subprocess.run(command, capture_output=True, timeout=10).returncode, 0)
        self.assertEqual(output.read_bytes(), b'preserve')

    def test_reopen_requires_fresh_download_and_complete_persistent_state(self):
        self.spec['phase'] = 'reopened'
        self.expected.write_bytes(encode(self.spec))
        with self.assertRaises(ValueError):
            self.check()
        self.save('mixed-reopened.json', encode(self.mask))
        with self.assertRaises(ValueError):
            self.check()
        self.snapshots['reopened'] = copy.deepcopy(self.snapshots['after'])
        self.snapshots['reopened']['query_revision'] = digest(b'other process')
        self.save('snapshots.json', encode(self.snapshots))
        self.assertEqual(self.check()['phase'], 'reopened')
        self.snapshots['reopened']['epochs'][61]['revision'] -= 1
        self.save('snapshots.json', encode(self.snapshots))
        with self.assertRaises(ValueError):
            self.check()

    def test_wrong_mask_rejected_even_with_matching_digest(self):
        for change in (
            lambda m: m.update(version=True), lambda m: m.update(version=1.0),
            lambda m: m.update(extra=True), lambda m: m.pop('version'),
            lambda m: m.update(protocol_uuid=str(uuid.uuid4())),
            lambda m: m.update(source_revisions=['f' * 64]),
            lambda m: m['epochs'][0].update(included=1),
            lambda m: m['epochs'][0].update(extra=True),
            lambda m: m['epochs'][0].update(epoch_uuid=str(uuid.uuid4())),
            lambda m: m['epochs'][0].update(epoch_uuid=self.ids[1]),
            lambda m: m['epochs'].pop(),
            lambda m: m['epochs'][59].update(included=True),
            lambda m: m['epochs'][61].update(included=True),
        ):
            with self.subTest(change=change), self.assertRaises(ValueError):
                value = copy.deepcopy(self.mask)
                change(value)
                self.save('mixed-final.json', encode(value))
                self.check()

    def test_ill_formed_json_and_bound(self):
        data = encode(self.mask)
        for bad in (b'{"version":1,' + data[1:], data.replace(b'"included":', b'"included":true,"included":', 1),
                    data + b' ' * 65536, data[:-1], data + b'\xff', data.replace(b'true', b'NaN'),
                    data.replace(b'true', b'1e999')):
            with self.subTest(length=len(bad)), self.assertRaises(ValueError):
                self.save('mixed-before.json', bad)
                self.check()

    def test_every_refusal_has_the_intended_negative_file(self):
        for name in self.spec['artifact_sha256']:
            if name.startswith('negative-'):
                data = (self.artifacts / name).read_bytes()
                with self.subTest(name=name), self.assertRaises(ValueError):
                    self.save(name, encode(self.mask))
                    self.check()
                self.save(name, data)

    def test_preservation_and_atomicity_are_checked_independently(self):
        for stage, change in (
            ('initial', lambda s: s['epochs'][0].update(included=False)),
            ('reviewed', lambda s: s['epochs'][0].update(reviewed=False)),
            ('before', lambda s: s['epochs'][61].update(shared_tags=[])),
            ('restored', lambda s: s['epochs'][59].update(included=False)),
            ('after', lambda s: s.update(query_revision=self.snapshots['restored']['query_revision'])),
            ('truncated', lambda s: s.update(query_revision=digest(b'new'))),
            ('protocol', lambda s: s.update(project_uuid=str(uuid.uuid4()))),
            ('foreign', lambda s: s.update(profile_uuid=str(uuid.uuid4()))),
            ('missing', lambda s: s['epochs'][0].update(tags=['unexpected'])),
            ('duplicate', lambda s: s['epochs'][0].update(revision=True)),
            ('boolean', lambda s: s['epochs'][61].update(metadata_fingerprint='a' * 64)),
            ('source', lambda s: s['epochs'][0].update(approval_stale=True)),
        ):
            with self.subTest(stage=stage), self.assertRaises(ValueError):
                snapshots = copy.deepcopy(self.snapshots)
                change(snapshots[stage])
                self.save('snapshots.json', encode(snapshots))
                self.check()

    def test_expectation_cannot_delegate_truth_or_omit_evidence(self):
        for key, value in [('scenario', 'other'), ('phase', 'unknown'), ('h5_sha256', 'e' * 64),
                           ('checker_sha256', '1' * 64), ('source_revisions', []),
                           ('reviewed_ordinals', [False]), ('excluded_ordinals', [59, 60]),
                           ('unexpected', 1), ('artifact_sha256', {})]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.expected.write_bytes(encode({**self.spec, key: value}))
                self.check()

    def test_drift_and_linked_input(self):
        for path in [self.oracle, *self.artifacts.iterdir()]:
            data = path.read_bytes()
            with self.subTest(name=path.name), self.assertRaises(ValueError):
                path.write_bytes(data + b' ')
                self.check()
            path.write_bytes(data)
        name = self.artifacts / 'mixed-final.json'
        name.unlink()
        name.symlink_to(self.artifacts / 'mixed-before.json')
        with self.assertRaises(ValueError):
            self.check()

    def test_oracle_identity_checks(self):
        truth = json.loads(self.oracle.read_bytes())
        for change in (lambda o: o['epochs'][0].update(ordinal=False),
                       lambda o: o['epochs'][0].update(uuid=self.ids[1]),
                       lambda o: o['tag_ids'].pop(), lambda o: o['cells'].reverse()):
            with self.subTest(change=change), self.assertRaises(ValueError):
                value = copy.deepcopy(truth)
                change(value)
                self.oracle.write_bytes(encode(value))
                self.expected.write_bytes(encode({**self.spec, 'oracle_sha256': digest(self.oracle.read_bytes())}))
                self.check()


if __name__ == '__main__':
    unittest.main()

"""Inert controls for versioned offline evidence admission."""
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'tools'))
try:
    import scientific_scenario_coverage as coverage
finally:
    sys.path.pop(0)


class Admission(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.raw = b'{"record":"original"}'
        self.file = self.root/'sample'
        self.file.write_bytes(self.raw)
        self.refs = {'sample': {'path': 'sample', 'sha256': coverage.sha(self.raw)}}
        self.pin = coverage.digest({'sample': coverage.sha(self.raw)})

    def test_read_once_and_digest(self):
        files = coverage.Evidence(self.root)
        self.assertEqual(files.group(self.refs, self.pin), {'sample': self.raw})
        with self.assertRaises(ValueError):
            files.group(self.refs, self.pin)
        self.file.write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'digest'):
            coverage.Evidence(self.root).group(self.refs, self.pin)
        with self.assertRaisesRegex(ValueError, 'set differs'):
            coverage.Evidence(self.root).group({}, self.pin)

    def test_no_paths_outside_or_aliases(self):
        (self.root/'link').symlink_to(self.file)
        for path in (str(self.file), '../sample', './sample', 'link', 'sample/'):
            with self.subTest(path=path), self.assertRaises(ValueError):
                coverage.Evidence(self.root).read(path)
        (self.root/'alias').hardlink_to(self.file)
        with self.assertRaises(ValueError):
            coverage.Evidence(self.root).read('alias')

    def test_duplicate_inode_and_bounds(self):
        store = coverage.Evidence(self.root)
        store.read('sample')
        other = self.root/'other'
        other.write_bytes(self.raw)
        with patch.object(store, 'open_regular', return_value=self.file.open('rb')):
            with self.assertRaisesRegex(ValueError,'inode'):
                store.read('other')
        store = coverage.Evidence(self.root)
        store.total = 128 * 1024 * 1024
        with self.assertRaisesRegex(ValueError,'byte limit'):
            store.read('sample')
        store = coverage.Evidence(self.root)
        store.paths.update(str(i) for i in range(513))
        with self.assertRaisesRegex(ValueError,'excessive'):
            store.read('sample')
        with patch.object(coverage,'LIMIT',2), self.assertRaisesRegex(ValueError,'artifact'):
            coverage.Evidence(self.root).read('sample')

    def test_fifo_and_ancestor(self):
        os.mkfifo(self.root/'pipe')
        with self.assertRaises((OSError, ValueError)):
            coverage.Evidence(self.root).read('pipe')
        (self.root/'alias').symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(ValueError):
            coverage.Evidence(self.root).read('alias/sample')
        with self.assertRaises(OSError):
            coverage.Evidence.open_regular(self.root/'alias/sample')
        (self.root/'leaf').symlink_to(self.file)
        with self.assertRaises(OSError):
            coverage.Evidence.open_regular(self.root/'leaf')

    def test_json_controls(self):
        for value in (b'{"x":2,"x":3}', b'1e999', b'NaN', b'['*55+b']'*55, b'\xff'):
            with self.assertRaises(ValueError):
                coverage.decode(value)

    def test_versioned_missing_and_duplicate(self):
        for version in (2,3):
            profile = f'scientific-qualification-v{version}'
            policy = self.root/'manifest'
            target = self.root/'target'
            pin = {'receipt': coverage.sha(self.raw), 'artifacts': self.pin}
            policy.write_text(json.dumps(dict(version=version,profiles=[profile],common=self.pin,
                candidate_commit='a',bundle_inventory_sha256='b',units={'unit':[pin,pin]})))
            doc = dict(format='disco-scientific-scenario-expectation',version=version,profile=profile,
                       manifest_sha256=coverage.sha(policy.read_bytes()),validator_sha256='validator',
                       common=self.refs,units={'unit':[]})
            def run():
                target.write_text(json.dumps(doc))
                return coverage.validate(policy,target,validator_sha256='validator',profile=profile)
            with patch.object(coverage,'cohort',return_value=({},[],'')):
                self.assertEqual(run()['status'],'blocked')
                doc['version'] = float(version)
                with self.assertRaisesRegex(ValueError,'policy'):
                    run()
                doc['version'] = version
                doc['units']['unit'] = [self.refs]
                with self.assertRaises(KeyError):
                    run()
                doc['units']['unit'] = [self.refs]*3
                with self.assertRaises(ValueError):
                    run()
                doc['version'] = 1
                with self.assertRaisesRegex(ValueError,'policy'):
                    run()

    def test_manifests_do_not_promote_older_profiles(self):
        root = Path(__file__).resolve().parents[2]/'desktop'
        v2, v3 = [coverage.decode((root/f'scientific-scenarios-v{v}.json').read_bytes()) for v in (2,3)]
        self.assertEqual(v2['unsupported'], [coverage.FAULT])
        self.assertNotIn(coverage.FAULT, v2['units'])
        self.assertEqual(v2['units'], {u:r for u,r in v3['units'].items() if u != coverage.FAULT})
        all_runs = [r for pair in v3['units'].values() for r in pair]
        for key in ('gate','receipt','artifacts'):
            self.assertEqual(len({r[key] for r in all_runs}),14)
        for pair in v3['units'].values():
            self.assertEqual(len(pair),2)
            self.assertEqual(pair[0]['harness'],pair[1]['harness'])

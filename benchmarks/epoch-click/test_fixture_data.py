"""Synthetic-only input controls. No application, browser or native helper."""
import hashlib
from pathlib import Path
import sys
import tempfile
import unittest

import h5py
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fixture_data import fingerprint, select


class SelectionTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.path = Path(scratch.name) / 'synthetic.h5'

    def write(self, records):
        with h5py.File(self.path, 'x') as f:
            for i, (value, units, rate) in enumerate(records):
                group = f.create_group(f'epochs/{i}/responses/stream')
                group.attrs['sampleRate'] = rate
                data = np.zeros(128, dtype=[('quantity', '<f8'), ('units', 'S10')])
                data['quantity'] = value
                data['units'] = units
                group.create_dataset('data', data=data, chunks=(64,), compression='gzip')

    def test_distinct_values_only_and_exact_input_preservation(self):
        self.write([(0., 'mV', 10000), (0., 'mV', 10000), (1., 'mV', 10000),
                    (2., 'pA', 10000), (3., 'mV', 20000)])
        before = fingerprint(self.path), self.path.read_bytes()
        records = select(self.path, 128)
        self.assertEqual(len(records), 2)
        for i, (data, _, digest) in enumerate(records):
            bits = np.full(128, i, dtype='<f8').tobytes()
            self.assertEqual(data['quantity'].tobytes(), bits)
            self.assertEqual(digest, hashlib.sha256(bits).hexdigest())
        self.assertEqual(before, (fingerprint(self.path), self.path.read_bytes()))

    def test_duplicate_only_or_missing_length_refused(self):
        self.write([(1., 'mV', 10000)] * 2)
        for length in (128, 129):
            with self.assertRaisesRegex(ValueError, 'two distinct'):
                select(self.path, length)

    def test_nonfinite_refused(self):
        self.write([(1., 'mV', 10000), (float('nan'), 'mV', 10000)])
        with self.assertRaisesRegex(ValueError, 'nonfinite'):
            select(self.path, 128)


if __name__ == '__main__':
    unittest.main()

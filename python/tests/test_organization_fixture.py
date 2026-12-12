"""The donor-free H5 supplies complete PATCH metadata and detects altered inputs."""
from pathlib import Path
import tempfile
import unittest

import h5py
import numpy as np

from tools import organization_e2e_fixture as fixture


class OrganizationFixtureTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.path = Path(temporary.name) / 'synthetic.h5'
        self.oracle = fixture.specification('7d0b2031-230f-4d74-9ee2-2064df325fdc')
        fixture.generate(self.path, self.oracle, np, h5py)

    def test_patch_blocks_record_data_file_names_without_external_files(self):
        with h5py.File(self.path, 'r') as recording:
            observed = [dict(recording[cell['block_path'] + '/properties'].attrs)
                        for cell in self.oracle['cells']]
        self.assertEqual(observed, [{'dataFileName': b'synthetic\\cell-A.bin'},
                                    {'dataFileName': b'synthetic\\cell-B.bin'}])
        self.assertEqual(list(self.path.parent.iterdir()), [self.path])
        fixture.verify_raw(self.path, self.oracle, np, h5py)

    def test_missing_recorded_data_file_name_is_not_a_valid_fixture(self):
        with h5py.File(self.path, 'r+') as recording:
            del recording[self.oracle['cells'][0]['block_path'] + '/properties'].attrs['dataFileName']
        with self.assertRaises(AssertionError):
            fixture.verify_raw(self.path, self.oracle, np, h5py)

    def test_changed_recorded_data_file_name_is_not_a_valid_fixture(self):
        with h5py.File(self.path, 'r+') as recording:
            recording[self.oracle['cells'][1]['block_path'] + '/properties'].attrs['dataFileName'] = np.bytes_('other\\cell-B.bin')
        with self.assertRaises(AssertionError):
            fixture.verify_raw(self.path, self.oracle, np, h5py)

    def test_changed_sample_is_not_a_valid_fixture(self):
        with h5py.File(self.path, 'r+') as recording:
            data = recording[self.oracle['epochs'][60]['stream_path'] + '/data']
            sample = data[17]
            sample['quantity'] += 1
            data[17] = sample
        with self.assertRaises(AssertionError):
            fixture.verify_raw(self.path, self.oracle, np, h5py)

    def test_parser_locators_retain_exact_recorded_stream_and_epoch(self):
        with h5py.File(self.path, 'r') as recording:
            for epoch in self.oracle['epochs']:
                with self.subTest(epoch=epoch['uuid']):
                    stream = recording[epoch['stream_path']]
                    direct = recording[epoch['path'] + '/responses/Amp1-' + epoch['stream_uuid']]
                    self.assertEqual(stream.id, direct.id)
                    self.assertEqual(stream.attrs['uuid'], epoch['stream_uuid'].encode())
                    self.assertEqual(stream.parent.parent.attrs['uuid'], epoch['uuid'].encode())
                    self.assertTrue(stream.name.startswith(self.oracle['animal_path'] + '/experiment/'))


if __name__ == '__main__':
    unittest.main()

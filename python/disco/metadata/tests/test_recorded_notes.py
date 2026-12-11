"""Exact recorded-note membership, inherited ownership and bounded choices."""
import copy
import tempfile
import unittest
import uuid
from pathlib import Path

from disco.metadata.disk_index import DiskMetadataIndex
from disco.metadata.typed_index import TypedMetadataIndex, build
from disco.navigation.tree import catalog
from workspace_service import _recorded_notes


def identity(value):
    return str(uuid.UUID(int=value))


class RecordedNotesTests(unittest.TestCase):
    def fixture(self):
        rows, details = {}, {}
        cells = []
        for number in range(1, 4):
            epoch = {'uuid': identity(number), 'notes': [{'text': 'epoch note'}] if number == 1 else []}
            block = {'uuid': identity(10 + number), 'notes': [], 'epochs': [epoch]}
            group = {'uuid': identity(20 + number), 'notes': [], 'epoch_blocks': [block]}
            cell = {'uuid': identity(30 + number), 'label': 'Same label', 'notes': [], 'epoch_groups': [group]}
            cells.append(cell)
            rows[epoch['uuid']] = dict(epoch_uuid=epoch['uuid'], cell_uuid=cell['uuid'],
                group_uuid=group['uuid'], block_uuid=block['uuid'], source_sha256='a'*64,
                date='2026-12-01', start_time=f'12:00:0{number}')
            details[epoch['uuid']] = {'parameters': {}, 'metadata': {}}
        texts = ['damaged', 'damaged edge', '', '雪\nsecond line', 'damaged'] + [f'entry {n}: ' + 'x'*40 for n in range(40)]
        cells[0]['notes'] = [{'text': text, 'time_ticks': n} for n, text in enumerate(texts)]
        cells[1]['notes'] = [{'text': 'damaged edge', 'time_ticks': 100}]
        document = {'uuid': identity(100), 'notes': [{'text': 'experiment note'}], 'animals': [
            {'uuid': identity(101), 'notes': [{'text': 'animal note'}], 'preparations': [
                {'uuid': identity(102), 'notes': [{'text': 'prep note'}], 'cells': cells}]}]}
        original = copy.deepcopy(document)
        projection = _recorded_notes(document)
        self.assertEqual(document, original)
        self.assertEqual(projection['cell'][cells[0]['uuid']], texts)
        source = {'source_sha256': 'a'*64, 'experiment_uuid': document['uuid'], 'recorded_notes': projection}
        return rows, details, source

    def test_exact_notes_inherit_owners_and_have_native_typed_parity(self):
        rows, details, source = self.fixture()
        ids = list(rows)
        _, values = catalog(list(rows.values()), details, sources=[source])
        self.assertEqual(values[ids[0]]['notes/preparation'], ['prep note'])
        self.assertNotIn('notes/cell', values[ids[2]])
        self.assertNotIn('notes/epoch', values[ids[1]])
        original_details = copy.deepcopy(details)
        with tempfile.TemporaryDirectory() as temporary:
            native = DiskMetadataIndex.build(Path(temporary)/'native.sqlite', rows, details, [source], 'g', 'p')
            baseline = DiskMetadataIndex.build(Path(temporary)/'baseline.sqlite', rows, details,
                [{k: v for k, v in source.items() if k != 'recorded_notes'}], 'old', 'p')
            self.addCleanup(native.close)
            self.addCleanup(baseline.close)
            self.assertEqual(native.fingerprints(), baseline.fingerprints())
            self.assertEqual(details, original_details)
            with native.scalar_value_rows('notes/cell', ['a'*64], [ids[1]]) as options:
                self.assertEqual(list(options), ['damaged edge'])
            with native.scalar_value_rows('notes/cell', ['b'*64]) as options:
                self.assertEqual(list(options), [])
            with native.scalar_value_rows('notes/cell', ['a'*64], []) as options:
                self.assertEqual(list(options), [])
            with native.scalar_value_rows('notes/cell', ['a'*64]) as options:
                options = list(options)
                self.assertEqual(options.count('damaged'), 1)
                self.assertIn('雪\nsecond line', options)
                self.assertIn('', options)
                self.assertIn('entry 39: ' + 'x'*40, options)
            side = Path(temporary)/'typed.sqlite'
            build(native.path, side, expected_generation='g', expected_project_uuid='p', min_free_gib=0)
            with TypedMetadataIndex(side, native.path) as typed:
                cases = [
                    ('notes/cell', 'contains', 'damaged', ids[:1]),
                    ('notes/cell', 'contains', 'damaged edge', ids[:2]),
                    ('notes/cell', 'contains', 'damage', []),
                    ('notes/cell', 'contains', '', ids[:1]),
                    ('notes/cell', 'missing', None, ids[2:]),
                    ('notes/preparation', 'contains', 'prep note', ids),
                    ('notes/animal', 'contains', 'animal note', ids),
                    ('notes/experiment', 'contains', 'experiment note', ids),
                    ('notes/epoch', 'contains', 'epoch note', ids[:1]),
                ]
                for field, operator, value, expected in cases:
                    query = {'field': field, 'operator': operator}
                    if operator == 'contains':
                        query['value'] = value
                    with self.subTest(query=query):
                        self.assertEqual(native.match(query)[1], expected)
                        self.assertEqual(list(typed.iter_membership(query)), expected)


if __name__ == '__main__':
    unittest.main()

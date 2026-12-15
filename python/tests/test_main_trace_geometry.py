"""Main display over an owned recording, native reader classes and SQL doubles."""
import hashlib
from pathlib import Path
import unittest
from unittest.mock import patch
import uuid

import h5py
import numpy as np

from disco.metadata.disk_index import DiskMetadataIndex
import test_workspace_api
from test_trace_geometry import decode, reference_indices
from workspace_service import WorkspaceService
from workspace_trace_geometry import (ALGORITHM, CONTENT_TYPE, prepare_display_geometry,
    encode_display_geometry, encode_main_display_geometry)


class MainDisplayTests(unittest.TestCase):
    def setUp(self):
        case = test_workspace_api.WorkspaceAPITests()
        self.addCleanup(case.doCleanups)
        case.setUp()
        self.case = case
        self.service = service = case.service
        self.epoch, self.stream = service.ids[0], str(uuid.uuid4())
        self.short_stream = str(uuid.uuid4())
        self.path = Path(case.temp.name) / 'owned.h5'
        self.values = np.sin(np.arange(100001) / 7)
        self.values[1234], self.values[-1] = -99., 42.
        data = np.empty(len(self.values), dtype=[('quantity', '<f8'), ('units', 'S10')])
        data['quantity'], data['units'] = self.values, b'pA'
        with h5py.File(self.path, 'x') as h5:
            h5.create_group('epoch').attrs['uuid'] = self.epoch
            group = h5.create_group('epoch/responses/stream')
            group.attrs['uuid'], group.attrs['sampleRate'] = self.stream, 10000.
            group.create_dataset('data', data=data, chunks=(64,), compression='gzip')
            short = h5.create_group('epoch/responses/short')
            short.attrs['uuid'], short.attrs['sampleRate'] = self.short_stream, 10000.
            short.create_dataset('data', data=data[:200], chunks=(64,), compression='gzip')
        self.sha = hashlib.sha256(self.path.read_bytes()).hexdigest()
        service.rows[self.epoch]['streams'] = [dict(uuid=self.stream, kind='responses',
            h5_path='/epoch/responses/stream', sample_rate=10000., units='pA', sample_count=len(data))]
        service.rows[self.epoch]['streams'].append(dict(uuid=self.short_stream, kind='responses',
            h5_path='/epoch/responses/short', sample_rate=10000., units='pA', sample_count=200))
        service.sources[0].update(source_sha256=self.sha, source_path=str(self.path))
        service.manifests = {self.sha: dict(source_path=str(self.path), source_sha256=self.sha,
                                           source_size=self.path.stat().st_size)}
        service.protocols[service.protocol_id]['result']['source_revisions'] = [self.sha]
        case.sources.rows[0]['source_sha256'] = self.sha
        for row in service.rows.values():
            row['source_sha256'] = self.sha
        service.__class__ = WorkspaceService
        service._source_signatures = {}
        service._explore_publication = str(uuid.uuid4())
        service.disk_index = DiskMetadataIndex.build(self.path.with_suffix('.sqlite'), service.rows,
            service.details, service.sources, 'owned', service.project['project_uuid'])
        self.addCleanup(service.disk_index.close)
        service._fingerprints = dict(service.disk_index.fingerprints())
        self.route = f'/api/epochs/{self.epoch}/display'
        self.query = dict(stream_uuid=self.stream, source_sha256=self.sha, count=len(data),
                          physical_width=67.125, algorithm=ALGORITHM)

    def display(self, **kwargs):
        kwargs.setdefault('query_string', self.query)
        kwargs.setdefault('headers', {'Accept': CONTENT_TYPE})
        return self.case.client.get(self.route, **kwargs)

    def page(self):
        response = self.case.client.get(self.case.base + '/epochs')
        self.assertEqual(response.status_code, 200, response.get_json())
        return response.get_json()

    def test_preverification_override_cannot_opt_in(self):
        for name in ('preverify_epoch_source', 'preverify_sources'):
            for target in (self.service, WorkspaceService):
                with self.subTest(name=name, target=target), patch.object(target, name, lambda *args: 0):
                    self.assertNotIn('main_trace_display', self.page())
                    self.assertEqual(self.display().status_code, 400)

    def test_explicit_main_capability_and_original_samples(self):
        self.assertIs(self.page()['main_trace_display'], True)
        response = self.display()
        self.assertEqual(response.status_code, 200, response.get_json())
        self.assertEqual(response.mimetype, CONTENT_TYPE)
        self.assertIn('Accept', response.vary)
        header, indices, values = decode(response.data)
        self.assertNotIn('read_context', header)
        self.assertNotIn('candidate_scope_revision', header)
        self.assertEqual(header['source_sha256'], self.sha)
        self.assertEqual(header['epoch_uuid'], self.epoch)
        self.assertEqual(header['stream_uuid'], self.stream)
        self.assertEqual(indices.tolist(), reference_indices(self.values, 67.125))
        self.assertEqual(values.tobytes(), self.values[indices].tobytes())
        raw = self.case.client.get(f'/api/epochs/{self.epoch}/trace',
            query_string=dict(stream_uuid=self.stream, start=0, count=4))
        self.assertEqual(raw.get_json()['values'], self.values[:4].tolist())

    def test_reader_replacement_revokes_capability(self):
        for method in ('trace', 'trace_batch', '_verified_source', 'capture_trace_read', 'validate_trace_read'):
            with self.subTest(method=method), patch.object(self.service, method) as custom:
                self.assertNotIn('main_trace_display', self.page())
                self.assertEqual(self.display().status_code, 400)
                custom.assert_not_called()
        self.service.__class__ = test_workspace_api.FixtureService
        self.assertNotIn('main_trace_display', self.page())
        self.assertEqual(self.display().status_code, 400)

    def test_only_admitted_main_display_opts_into_foreground_extraction(self):
        with patch('workspace_trace_native.read_native_values', return_value=None) as read:
            denied = self.display(headers={'Accept': CONTENT_TYPE, 'X-Disco-Trace-Priority': 'background'})
            self.assertEqual(denied.status_code, 400)
            self.assertEqual(self.display(query_string=dict(self.query, source_sha256='0'*64)).status_code, 400)
            read.assert_not_called()
            self.assertEqual(self.display().status_code, 200)
            self.assertEqual(read.call_count, 1)
            self.assertEqual(read.call_args.kwargs, {'foreground': True})
            read.reset_mock()
            raw = self.case.client.get(f'/api/epochs/{self.epoch}/trace',
                query_string=dict(stream_uuid=self.stream, start=0, count=100000, chunks=2),
                headers={'Accept': 'application/vnd.disco.trace-f64le.v1'})
            self.assertEqual(raw.status_code, 200)
            self.assertNotIn('foreground', read.call_args.kwargs)

    def test_source_key_does_not_authorize_a_different_manifest(self):
        self.service.manifests[self.sha]['source_sha256'] = 'f' * 64
        self.assertEqual(self.display().status_code, 400)

    def test_strict_foreground_and_exact_descriptor(self):
        for headers in ({}, {'Accept':'*/*'}, {'Accept':CONTENT_TYPE+';q=0'},
                        {'Accept':CONTENT_TYPE, 'X-Disco-Trace-Priority':'background'}):
            self.assertEqual(self.display(headers=headers).status_code, 400)
        for changes in (dict(count=99999), dict(count=1000001), dict(count=0), dict(count='1_000'),
                        dict(source_sha256='c'*64), dict(stream_uuid=str(uuid.uuid4())),
                        dict(algorithm='other'), dict(candidate_scope_revision='scope'), dict(chunks=1),
                        dict(physical_width='NaN'), dict(physical_width=16385), dict(physical_width=0)):
            with self.subTest(changes=changes):
                self.assertEqual(self.display(query_string=dict(self.query, **changes)).status_code, 400)
        for key in self.query:
            self.assertEqual(self.display(query_string=[*self.query.items(), (key, self.query[key])]).status_code, 400)

    def test_only_a_verified_nonreducing_window_offers_raw_fallback(self):
        query = dict(self.query, stream_uuid=self.short_stream, count=200, physical_width=50)
        result = self.display(query_string=query)
        self.assertEqual(result.status_code, 409)
        self.assertEqual(result.get_json()['code'], 'trace_geometry_unavailable')
        for changes in (dict(source_sha256='0'*64), dict(count=199)):
            rejected = self.display(query_string=dict(query, **changes))
            self.assertEqual(rejected.status_code, 400)
            self.assertNotIn('code', rejected.get_json())

    def test_after_reduction_file_change_discards_frame(self):
        def changed(*args):
            geometry = prepare_display_geometry(*args)
            with self.path.open('ab') as f:
                f.write(b'changed')
            return geometry
        with patch('workspace_trace_geometry.prepare_display_geometry', side_effect=changed):
            response = self.display()
        self.assertEqual(response.status_code, 400)
        self.assertIn('Source recording changed', response.get_json()['error'])

    def test_after_reduction_publication_change_discards_frame(self):
        def stale(*args):
            geometry = prepare_display_geometry(*args)
            self.service._explore_publication = str(uuid.uuid4())
            return geometry
        with patch('workspace_trace_geometry.prepare_display_geometry', side_effect=stale):
            response = self.display()
        self.assertEqual(response.status_code, 400)
        self.assertIn('generation changed', response.get_json()['error'])

    def test_prepared_and_main_encoders_do_not_interchange_authority(self):
        batch = self.service.trace_batch(self.epoch, self.stream, 0, 100000, 2, array_windows=True)
        geometry = prepare_display_geometry(batch, 20)
        with self.assertRaises(ValueError):
            encode_display_geometry(geometry)
        with self.assertRaises(ValueError):
            encode_main_display_geometry(dict(geometry, read_context=None))

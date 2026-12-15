"""Read only selected waveforms. All product reads target ephemeral registrations."""
import hashlib
from unittest.mock import patch

import h5py
import numpy as np


def require(ok, message):
    if not ok:
        raise ValueError(message)


def fingerprint(path):
    s = path.stat()
    return (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)


def select(path, samples):
    """Only ordinary local compound response datasets from one explicit H5."""
    recordings = []
    digests = set()
    with h5py.File(path, 'r') as h5:
        def visit(name, obj):
            if not (name.endswith('/data') and '/responses/' in name and
                    isinstance(obj, h5py.Dataset) and obj.shape == (samples,)):
                return
            # Avoid following a VDS, external storage or arbitrary plugin codecs.
            if (obj.is_virtual or obj.external or obj.dtype.names != ('quantity', 'units')
                    or obj.dtype.hasobject or obj.dtype['quantity'] != np.dtype('<f8')
                    or obj.dtype['units'].kind != 'S' or obj.chunks != (64,)
                    or obj.compression != 'gzip' or obj.id.get_create_plist().get_nfilters() != 1
                    or obj.parent.attrs.get('sampleRate') != 10000):
                return
            data = obj[()]
            if not (data['units'] == b'mV').all():
                return
            values = data['quantity']
            require(np.isfinite(values).all(), 'nonfinite trace')
            digest = hashlib.sha256(values.tobytes()).hexdigest()
            if digest not in digests:
                digests.add(digest)
                recordings.append((data, obj.compression_opts, digest))
            if len(recordings) == 10:
                return True

        h5.visititems(visit)
    require(len(recordings) >= 2, 'need two distinct packed gzip64 10kHz mV responses')
    return recordings


def build(root, work, epochs, recordings):
    from benchmarks.prepared_geometry import fixture
    from benchmarks.workflow.server import uid
    # With only two distinct traces we need a third synthetic row so the
    # second row can be selected cold and the third warmed by that selection.
    n = max(3, len(recordings))
    samples = len(recordings[0][0])
    offsets = [0, epochs - 100]
    slots = {uid(base + i): i % len(recordings) for base in offsets for i in range(n)}
    ids = {}
    original_fingerprints = fixture.fingerprints

    def sources(owner, service, tracefile, stream, incoming_start):
        require(incoming_start == offsets[1], 'unexpected active protocol')
        for surface, path, base in zip(('Main', 'Workbench'),
                                      (tracefile.with_name('main-source.h5'), tracefile), offsets):
            with h5py.File(path, 'x') as h5:
                for i in range(n):
                    key = uid(base + i)
                    data, level, _ = recordings[slots[key]]
                    group = h5.create_group('/epochs/' + key)
                    group.attrs['uuid'] = key
                    response = group.create_group('responses/' + stream)
                    response.attrs['uuid'] = stream
                    response.attrs['sampleRate'] = 10000.
                    response.create_dataset('data', data=data, chunks=(64,), compression='gzip',
                                            compression_opts=level)
            ids[surface] = hashlib.sha256(path.read_bytes()).hexdigest()
        owner.source, owner.source_sha = tracefile, ids['Workbench']
        main = tracefile.with_name('main-source.h5')
        service._source_signatures = {}
        service.sources = [dict(source_sha256=ids['Main'], source_path=str(main),
                                filename=main.name, counts={'epochs': incoming_start})]
        service.manifests = {ids['Main']: dict(source_sha256=ids['Main'], source_path=str(main),
                                               source_size=main.stat().st_size)}
        return ids['Main']

    def describe(service, identities):
        # Adapt only the fixture's input rows before fingerprinting, sealing
        # or serving any requests. No application method or admission override.
        for key in slots:
            if key in identities:
                service.rows[key]['streams'] = [dict(
                    uuid=uid(5_000_000), kind='responses', sample_count=samples, sample_rate=10000.,
                    units='mV', h5_path=f'/epochs/{key}/responses/{uid(5_000_000)}')]
        return original_fingerprints(service, identities)

    with patch.object(fixture, 'owned_sources', sources), patch.object(fixture, 'fingerprints', describe):
        owner, app, meta = fixture.build(root, work, epochs)
    keep = ('project', 'protocol', 'candidate', 'date_label', 'cell_label', 'incoming_cell_label',
            'first_cell_epochs', 'incoming_epochs', 'trace_streams', 'trace_stream')
    return owner, app, {**{k: meta[k] for k in keep}, 'sources': ids, 'slots': slots,
                        'samples': samples, 'rows': n, 'distinct': len(recordings)}

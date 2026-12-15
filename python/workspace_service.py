"""Read model for the local React workspace, backed by existing RetinAnalysis.

Metadata is checked against the database's recorded source manifest. Waveforms
are read only on request as bounded, full-rate slices from verified H5 sources.
Callers serialize calls because the underlying DataJoint connection is shared.
"""
from __future__ import annotations

import copy
import contextlib
import datetime as dt
import hashlib
import json
import sys
import time
from pathlib import Path
import uuid
from collections.abc import Mapping, Sequence

from recording_workspace import (connect, digest, epochs, evaluate_protocol_file,
                                 validate_protocol_definition, workspace_tables)
from disco.workbench.recipes import build_tree, parse_splits, checksum
from disco.navigation.tree import catalog as tree_catalog, value_label, humanize as field_label
from disco.navigation.predicates import validate as validate_predicate, matches as predicate_matches, predicate_catalog

TREE_CACHE_VALUE_BUDGET = 2_000_000
TREE_CACHE_MAX_SCOPES = 8
EPOCH_PAGE_CACHE_BYTES = 64 * 1024 * 1024


class WorkspaceNotReady(RuntimeError):
    """Validation did not complete; reads stay refused until a refresh succeeds."""
    code = 'workspace_not_ready'


class LockBusy(RuntimeError):
    """Another exclusive workspace operation holds the lock; retry later."""
    code = 'lock_busy'


def _immutable(name):
    def refuse(self, *args, **kwargs):
        raise TypeError(f'Published workspace read model is immutable ({type(self).__name__}.{name}); republish instead')
    return refuse


class FrozenDict(dict):
    """Deep-frozen published mapping; only ``freeze`` constructs trusted values.

    Copies (``copy``, ``deepcopy``, ``dict(...)``, ``{**value}``) are ordinary
    mutable dicts. JSON, equality and ``isinstance(value, dict)`` are unchanged.
    """
    __slots__ = ()
    for _name in ('__setitem__', '__delitem__', 'clear', 'pop', 'popitem', 'setdefault', 'update', '__ior__'):
        locals()[_name] = _immutable(_name)
    del _name

    def __copy__(self):
        return dict(self)

    def __deepcopy__(self, memo):
        return {copy.deepcopy(key, memo): copy.deepcopy(value, memo) for key, value in dict.items(self)}

    def __reduce__(self):
        return (dict, (dict(self),))


class FrozenList(list):
    __slots__ = ()
    for _name in ('__setitem__', '__delitem__', 'append', 'extend', 'insert', 'pop', 'remove', 'clear',
                  'sort', 'reverse', '__iadd__', '__imul__'):
        locals()[_name] = _immutable(_name)
    del _name

    def __copy__(self):
        return list(self)

    def __deepcopy__(self, memo):
        return [copy.deepcopy(value, memo) for value in list.__iter__(self)]

    def __reduce__(self):
        return (list, (list(self),))


class _EligibleRows(Sequence):
    """Ordered rows of one captured immutable publication, without row references.

    The ID tuple is shared with predicate scope admission. Keeping a reference
    to its frozen row map preserves an older reader when the service republishes.
    """
    __slots__ = ('_ids', '_rows')

    def __init__(self, identities, rows):
        self._ids, self._rows = identities, rows

    def __len__(self):
        return len(self._ids)

    def __iter__(self):
        return (self._rows[identity] for identity in self._ids)

    def __getitem__(self, index):
        identities = self._ids[index]
        if isinstance(index, slice):
            return tuple(self._rows[identity] for identity in identities)
        return self._rows[identities]


class Unfreezable(TypeError):
    pass


_IMMUTABLE_LEAVES = (str, int, float, bool, type(None), bytes, dt.date, dt.time, dt.timedelta)


def freeze(value):
    """Return a deep-frozen copy of a JSON-like value (dict/list/tuple/scalars).

    Already frozen subtrees are reused. Unknown leaf types raise Unfreezable so
    a caller can keep the exact (content-comparing) path instead.
    """
    kind = type(value)
    if kind is FrozenDict or kind is FrozenList or kind in _IMMUTABLE_LEAVES or isinstance(value, Path):
        return value
    if kind is dict:
        return FrozenDict({key if type(key) is str else freeze(key): freeze(item) for key, item in value.items()})
    if kind is list:
        return FrozenList([freeze(item) for item in value])
    if kind is tuple:
        return tuple(freeze(item) for item in value)
    if kind is frozenset:
        return frozenset(freeze(item) for item in value)
    raise Unfreezable(f'Cannot freeze published value of type {kind.__name__}')


def _freeze_flat(value):
    """Fast path for the common flat dict/list-of-flat-dicts shapes."""
    kind = type(value)
    if kind in _IMMUTABLE_LEAVES:
        return value
    if kind is list:
        items = []
        for item in value:
            if type(item) is dict:
                for leaf in item.values():
                    if type(leaf) not in _IMMUTABLE_LEAVES:
                        items.append(freeze(item))
                        break
                else:
                    items.append(FrozenDict(item))
            else:
                items.append(_freeze_flat(item) if type(item) in (list, dict) else freeze(item))
        return FrozenList(items)
    return freeze(value)


def _freeze_rows(rows, *, in_place=False):
    """Freeze row mappings with one C-level copy per flat value.

    ``in_place`` replaces each plain row in the caller's (owned) dict as it is
    frozen, so the plain row is released immediately: publication never holds
    two copies of every row. Only the top-level map is copied (references).
    """
    if any(type(row) not in (dict, FrozenDict) for row in rows.values()):
        raise Unfreezable('Published row is not a plain mapping')
    target = rows if in_place else {}
    leaves = _IMMUTABLE_LEAVES
    for key, row in rows.items():
        if type(row) is FrozenDict:
            frozen = row
        else:
            nested = [name for name, value in row.items() if type(value) not in leaves]
            if not nested:
                frozen = FrozenDict(row)
            else:
                copy_ = dict(row)
                for name in nested:
                    copy_[name] = _freeze_flat(row[name])
                frozen = FrozenDict(copy_)
        target[key] = frozen  # Assigning an existing key keeps iteration valid.
    return FrozenDict(target)


def publish_frozen(value, *, rows=False, in_place=False):
    """Freeze a read-model map for publication; None when it cannot be proven.

    ``in_place`` (rows only) is for a caller that owns ``value`` and discards it.
    """
    try:
        return _freeze_rows(value, in_place=in_place) if rows else freeze(value)
    except Unfreezable:
        return None


_PUBLICATIONS = __import__('itertools').count(1)


# Read-model attributes whose every assignment advances the publication serial.
# The serial is process-monotonic and never reused, so equal serials prove the
# same published objects; with FrozenDict contents (which cannot be mutated in
# place) an unchanged serial proves unchanged read-model content. Assignment is
# intercepted in WorkspaceService.__setattr__ so reads stay plain attribute loads.
# The explore publication token is not a proof map (it may be initialized lazily).
PUBLISHED_ATTRIBUTES = frozenset(('rows', 'cells', 'protocols', '_fingerprints', 'details', 'disk_index',
                                  'sources', 'manifests'))


PUBLISHED_MAPS = ('rows', 'cells', 'protocols', '_fingerprints')


def publication_serial(service):
    """Monotonic serial of the current read-model publication, or None.

    None unless every proof map (rows, cells, protocols, fingerprints) is a
    deep-frozen FrozenDict. Callers must then fall back to comparing contents.
    """
    serial = getattr(service, '_publication_serial', None)
    if serial is None:
        return None
    for name in PUBLISHED_MAPS:
        if type(service.__dict__.get(name)) is not FrozenDict:
            return None
    return serial


class _FrozenProtocolBinding:
    """Owned frozen read input; unrelated protocols retain the caller's policy."""
    def __init__(self, protocol, binding, fallback, *, read_scope_revision=None):
        self.protocol = protocol
        self._binding = copy.deepcopy(binding)
        self.fallback = fallback
        self.read_scope_revision = read_scope_revision
        self._epoch_page_cache = None
        self._tree_page_scope_cache = None

    def __call__(self, protocol):
        return copy.deepcopy(self._binding) if protocol == self.protocol else self.fallback(protocol)

    def header(self, protocol):
        if protocol != self.protocol:
            raise ValueError('Frozen read header requested for another protocol')
        return {key: self._binding.get(key) for key in ('version', 'revision_uuid')} | {
            'read_scope_revision': self.read_scope_revision}


_FROZEN_BINDING_READ = _FrozenProtocolBinding.__call__
_FROZEN_BINDING_HEADER = _FrozenProtocolBinding.header


def _frozen_navigation_owner(service, protocol):
    """Owned projection storage only; never a native binding authority shortcut."""
    provider = getattr(service, 'binding_provider', None)
    header = getattr(service, 'binding_header_provider', None)
    if (type(provider) is _FrozenProtocolBinding and provider.protocol == protocol
            and provider.read_scope_revision is not None
            and type(provider).__call__ is _FROZEN_BINDING_READ
            and getattr(header, '__self__', None) is provider
            and getattr(header, '__func__', None) is _FROZEN_BINDING_HEADER):
        return provider
    return None


def _readonly_binding_reader(service, protocol):
    """Only known readers may run before the original-result snapshot."""
    if getattr(service.binding, '__func__', None) is not _CANONICAL_BINDING_READ:
        return False
    provider = getattr(service, 'binding_provider', None)
    if type(provider) is _FrozenProtocolBinding:
        return provider.protocol == protocol and type(provider).__call__ is _FROZEN_BINDING_READ
    from disco.decisions.explorer import is_canonical_binding_reader
    return is_canonical_binding_reader(provider)


def _protocol_summary_can_share(service, filters):
    """Reuse only pure canonical reads within this one summary response."""
    return (getattr(service, 'curation_provider', False) is None
        and all(type(getattr(service, name, None)) in (dict, FrozenDict) for name in ('rows', 'cells', 'protocols'))
        and (filters is None or (type(filters) is dict and not set(filters) - {
            'epoch_uuid', 'cell_uuid', 'cell_type', 'group_label'}))
        and all(getattr(getattr(service, name, None), '__func__', getattr(service, name, None)) is method
                for name, method in _PROTOCOL_SUMMARY_READS.items())
        and (getattr(service, 'binding_provider', None) is None
             or all(_readonly_binding_reader(service, key) for key in service.protocols)))


def _summarize_cells(service, rows, *, current_protocol=None, current_query=None, cross_protocols=True):
    # Bin before invoking membership readers, preserving the public reader order.
    bins = {}
    for row in rows:
        bins.setdefault(row['cell_uuid'], []).append(row)
    result = []
    memberships = {key: {member['uuid'] for member in (
        current_query if current_query is not None and key == current_protocol else service.query_view(key))['epochs']}
        for key in service.protocols} if cross_protocols else {}
    for identity, items in bins.items():
        epoch_ids = {row['epoch_uuid'] for row in items}
        result.append({**service.cells[identity], 'epochs': len(items),
            'duration_seconds': sum(r['duration_seconds'] for r in items),
            'reviewed': sum(bool(r['curation']['reviewed']) for r in items),
            'included': sum(bool(r['curation']['included']) for r in items),
            **({'protocol_uuids': [key for key, membership in memberships.items() if membership & epoch_ids]}
               if cross_protocols else {}),
            'group_labels': sorted({r['group_label'] for r in items}, key=str)})
    return sorted(result, key=lambda c: (c['cell_type'] or '', c['date'], c['label']))


class _SourceDetails(Mapping):
    """Dispatch lazy details through the already validated owning source.

    Membership iteration never opens a source or decompresses details. Looking
    up an epoch touches exactly its own source mapping, independent of the
    number of recordings in a project.
    """
    def __init__(self, rows, sources):
        self.rows, self.sources = rows, sources

    def __len__(self):
        return len(self.rows)

    def __iter__(self):
        return iter(self.rows)

    def __getitem__(self, identity):
        return self.sources[self.rows[identity]['source_sha256']][identity]


def _date(value):
    raw = str(value or '')[:10]
    for fmt in ('%m/%d/%Y', '%Y-%m-%d'):
        try:
            return dt.datetime.strptime(raw, fmt).date().isoformat()
        except ValueError:
            pass
    raise ValueError('Unrecognized source timestamp')


def _text(value):
    return value.decode('utf-8') if isinstance(value, bytes) else str(value)


def _uuid(value):
    return str(uuid.UUID(_text(value)))


def _fingerprint(epoch):
    return hashlib.sha256(json.dumps({k: epoch[k] for k in
        ('parameters', 'properties', 'attributes')}, sort_keys=True,
        allow_nan=False).encode()).hexdigest()


def validate_filters(filters):
    filters = {} if filters is None else filters
    if not isinstance(filters, dict) or set(filters) - {'epoch_uuid', 'cell_uuid', 'cell_type', 'group_label', 'tag', 'tagged', 'tag_predicate', 'metadata_predicate'}:
        raise ValueError('Unsupported filter; use epoch_uuid, cell_uuid, cell_type, group_label, tag, tagged, tag_predicate, or metadata_predicate')
    if any(not isinstance(value, str) for value in filters.values()):
        raise ValueError('Filter values must be text')
    if 'tag' in filters:
        from disco.decisions.annotations import text
        text(filters['tag'])
    if 'tagged' in filters and filters['tagged'] != 'true':
        raise ValueError('The tagged filter must be the text true')
    if 'tag_predicate' in filters:
        predicate = validate_tag_filter_predicate(filters['tag_predicate'])
        filters = {**filters, 'tag_predicate': json.dumps(predicate, sort_keys=True, separators=(',', ':'), allow_nan=False)}
    if 'metadata_predicate' in filters:
        predicate = metadata_filter_predicate(filters['metadata_predicate'])
        filters = {**filters, 'metadata_predicate': json.dumps(predicate, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False)}
    cleaned = {k: v for k, v in filters.items() if v}
    if 'epoch_uuid' in cleaned:
        cleaned['epoch_uuid'] = _uuid(cleaned['epoch_uuid'])
    if 'cell_uuid' in cleaned:
        cleaned['cell_uuid'] = _uuid(cleaned['cell_uuid'])
    return cleaned


def metadata_filter_predicate(value):
    if not isinstance(value, str) or len(value.encode('utf-8')) > 65536:
        raise ValueError('Metadata predicate must be JSON text up to 65536 UTF-8 bytes')
    try:
        return json.loads(value)
    except (ValueError, RecursionError) as error:
        raise ValueError('Malformed metadata predicate JSON') from error


TAG_FILTER_FIELDS = ('annotations/cell/tags', 'annotations/epoch/tags', 'annotations/effective/tags')


def validate_tag_filter_predicate(value):
    """Use the regular bounded predicate grammar, limited to shared tag arrays."""
    if not isinstance(value, str) or len(value) > 65536:
        raise ValueError('Tag predicate must be JSON text up to 65536 characters')
    try:
        predicate = json.loads(value)
    except (ValueError, RecursionError) as error:
        raise ValueError('Malformed tag predicate JSON') from error
    from disco.navigation.predicates import validate
    from disco.navigation.tag_time_filter import TIME_FIELDS, SAMPLE, check_time_nodes
    fields = (*TAG_FILTER_FIELDS, *TIME_FIELDS)
    return check_time_nodes(validate(predicate, {'fields': [{'id': key} for key in fields]},
        {'tag_schema': {key: SAMPLE if key in TIME_FIELDS else ['example tag'] for key in fields}}))


def bounded_window(start, count, total, maximum=100000):
    if isinstance(start, bool) or isinstance(count, bool) or not isinstance(start, int) or not isinstance(count, int):
        raise ValueError('Sample offset and count must be integers')
    if start < 0 or start > total or count < 1 or count > maximum:
        raise ValueError(f'Invalid sample window; count must be 1–{maximum}')
    return start, min(total, start + count)


def _metadata(obj, exclude):
    return {k: v for k, v in obj.items() if k not in exclude}


def _recorded_notes(document):
    """Project exact note text by source owner without changing scientific DTOs.

    Original timestamped records remain in the verified metadata document. The
    separate discovery projection makes one note selectable even when its owner
    has many notes, or the same text was recorded at different times.
    """
    result = {'cell_ancestors': {}}

    def collect(level, owner):
        texts = []
        for note in owner.get('notes', []):
            if isinstance(note, dict) and isinstance(note.get('text'), str):
                texts.append(note['text'])
        if texts:
            result.setdefault(level, {})[owner['uuid']] = texts

    collect('experiment', document)
    for animal in document['animals']:
        collect('animal', animal)
        for preparation in animal['preparations']:
            collect('preparation', preparation)
            for cell in preparation['cells']:
                collect('cell', cell)
                result['cell_ancestors'][cell['uuid']] = {
                    'animal': animal['uuid'], 'preparation': preparation['uuid']}
                for group in cell['epoch_groups']:
                    collect('group', group)
                    for block in group['epoch_blocks']:
                        collect('block', block)
                        for epoch in block['epochs']:
                            collect('epoch', epoch)
    return result if len(result) > 1 else {}


def number_block_epochs(rows):
    """Readable ordinals within immutable source blocks, independent of filters."""
    blocks = {}
    for row in rows.values():
        blocks.setdefault(row['block_uuid'], []).append(row)
    for items in blocks.values():
        items.sort(key=lambda row: (row['date'], row['start_time'][11:], row['epoch_uuid']))
        for number, row in enumerate(items, 1):
            row['epoch_number'] = number


def _check_trace_signature(path, signature):
    after = path.stat()
    current = ((str(path), after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns)
               if len(signature) == 6 else (str(path), after.st_size, after.st_mtime_ns, after.st_ctime_ns))
    if signature != current:
        raise ValueError('Source recording changed while reading trace')


def _trace_units_match(units, expected):
    import numpy as np
    # Compare every value without sorting the repeated fixed-width unit field.
    if units.dtype.kind == 'S':
        return bool(np.all(units == expected.encode('utf-8')))
    if units.dtype.kind == 'U':
        return bool(np.all(units == expected))
    return all(_text(unit) == expected for unit in np.unique(units))


@contextlib.contextmanager
def _response_window_reader(path, signature, row, stream, *, native_range=None, foreground=False):
    """One source-checked H5 handle; all returned arrays own their samples."""
    import h5py
    import numpy as np
    from recording_workspace import resolve_sealed_h5_path
    path = Path(path)
    with h5py.File(path, 'r') as h5:
        obj = resolve_sealed_h5_path(h5, stream['h5_path'])
        if _uuid(obj.attrs['uuid']) != stream['uuid'] or _uuid(obj.parent.parent.attrs['uuid']) != row['epoch_uuid']:
            raise ValueError('Trace source identity changed')
        if float(obj.attrs['sampleRate']) != stream['sample_rate']:
            raise ValueError('Trace source sample rate changed')
        data = resolve_sealed_h5_path(h5, stream['h5_path'].rstrip('/') + '/data')
        if not isinstance(data, h5py.Dataset) or not data.dtype.names or not {'quantity', 'units'} <= set(data.dtype.names):
            raise ValueError('Unsupported response representation')
        prepared = None
        if native_range is not None:
            if len(data) != stream['sample_count']:
                raise ValueError('Trace sample count changed')
            from workspace_trace_native import read_native_values
            prepared = read_native_values(data, signature, *native_range, stream['units'],
                **({'foreground': True} if foreground is True else {}))

        def read(start, count, *, array_values=False):
            if len(data) != stream['sample_count']:
                raise ValueError('Trace sample count changed')
            begin, end = bounded_window(start, count, len(data))
            if prepared is not None and native_range[0] <= begin <= end <= native_range[1]:
                # Detached, unit-checked finite f64 storage; slices never borrow H5 buffers.
                values = prepared[begin - native_range[0]:end - native_range[0]]
            else:
                samples = data[begin:end]
                if not _trace_units_match(samples['units'], stream['units']):
                    raise ValueError('Trace sample units are inconsistent')
                values = samples['quantity'].astype(float)
                if not np.isfinite(values).all():
                    raise ValueError('Trace contains nonfinite samples; explicit handling required')
            _check_trace_signature(path, signature)
            return {'epoch_uuid': row['epoch_uuid'], 'stream_uuid': stream['uuid'],
                    'values': values if array_values else values.tolist(),
                    'sample_rate': stream['sample_rate'], 'units': stream['units'],
                    'total_samples': stream['sample_count'], 'start': begin, 'count': end - begin,
                    'source_sha256': row['source_sha256'], 'decimated': False}
        yield read
    _check_trace_signature(path, signature)


def read_response_window(path, signature, row, stream, start=0, count=20000):
    """Read bounded samples after the caller verifies the source SHA-256.

    Shared by the live catalog and standalone SQLite handoff consumer. This
    function never opens a database; identity, units and source stat checks are
    identical for both workflows.
    """
    with _response_window_reader(path, signature, row, stream) as read:
        return read(start, count)


_CANONICAL_RESPONSE_WINDOW = read_response_window


from disco.navigation.tree import materialize_combinations, predicate_scope, component_display
from disco.operation_timing import elapsed


class WorkspaceService:
    def __setattr__(self, name, value):
        # Every assignment of a published read-model attribute advances the
        # process-monotonic publication serial (see publication_serial()).
        object.__setattr__(self, name, value)
        if name in PUBLISHED_ATTRIBUTES:
            object.__setattr__(self, '_publication_serial', next(_PUBLICATIONS))

    def __delattr__(self, name):
        object.__delattr__(self, name)
        if name in PUBLISHED_ATTRIBUTES:
            object.__setattr__(self, '_publication_serial', next(_PUBLICATIONS))

    def __init__(self, project_dir, curation_provider=None):
        self.project_dir = Path(project_dir).resolve()
        if (self.project_dir / '.portable-restore.pending').exists():
            raise ValueError('Project transfer restore is incomplete; finish recovery before opening it')
        config = json.loads((self.project_dir / 'catalog.json').read_text())
        if config.get('connection', {}).get('credential_provider', {}).get('kind') == 'native-project':
            from workspace_portability import rebase_project_paths, register_empty_project
            register_empty_project(self.project_dir)
            rebase_project_paths(self.project_dir)
        self.curation_provider = curation_provider
        self._loaded = False
        self._source_signatures = {}
        from disco.metadata.projection_cache import ProjectionCache
        import disco.metadata.projection_cache as workspace_projection_cache, disco.metadata.metadata_objects as workspace_metadata_objects
        self._projection_store = ProjectionCache(self.project_dir / 'cache' / 'source-projections')
        import recording_workspace
        from disco.metadata.projection_contract import resolve_projection_contract
        self._projection_contract = resolve_projection_contract([digest(Path(module.__file__)) for module in
            (recording_workspace, workspace_projection_cache, workspace_metadata_objects)] + [digest(Path(__file__))])
        try:
            self.refresh()
        except (OSError, ValueError) as error:
            if not hasattr(self, 'dj'):
                raise
            self.manager_recovery(error)

    def manager_recovery(self, error):
        """Expose registrations for repair; all scientific reads remain blocked."""
        from disco.projects.recording_files import recording_display_name
        _, Source, _, _ = workspace_tables(self.dj)
        records = (Source & {'project_uuid': self.project['project_uuid']}).to_dicts()
        self.sources = [{'source_sha256': row['source_sha256'], 'source_path': row['manifest']['source_path'],
            'filename': recording_display_name(row['manifest']), 'counts': row['manifest'].get('counts', {})} for row in records]
        self.manifests = {row['source_sha256']: row['manifest'] for row in records}
        self.rows, self.details, self.cells, self.protocols, self._fingerprints = {}, {}, {}, {}, {}
        self.disk_index = None
        self._source_metadata_cache = {}
        self._loaded = False
        self.manager_error = str(error)

    def set_curation_provider(self, provider):
        self.curation_provider = provider

    def set_annotation_provider(self, provider):
        """Read protocol-scoped annotations independently of working membership."""
        self.annotation_provider = provider

    def _with_annotation_fields(self, data):
        if not getattr(self, 'annotation_provider', None) and not getattr(self, 'shared_annotations', None):
            return data
        from disco.navigation.tag_predicates import TagPredicates
        catalog_generation = getattr(self, '_annotation_catalog_generation', None)
        # Memoized per field and verified generation: a hit costs O(protocols)
        # token reads, independent of epoch count, and a write recomputes only
        # the scope it advanced. Entries are stored only when the witness is
        # unchanged after the build; any unverifiable input recomputes all.
        source = data.get('source_scope')
        witness = catalog_generation(source['revision']) if catalog_generation and isinstance(source, dict) else None
        # Tag-time fields are filter-only; catalog_fields omits them.
        definitions = [field['id'] for field in TagPredicates(self).definitions() if field.get('value_shape') != 'tag_time']
        memo = getattr(self, '_annotation_catalog_memo', None)
        if witness is not None and witness[1].keys() != set(definitions):
            witness = None
        if witness is None or memo is None or memo[0] != witness[0]:
            memo = None
        cached = {key: entry[1] for key, entry in memo[1].items() if witness[1].get(key) == entry[0]} if memo else {}
        missing = [key for key in definitions if key not in cached]
        built = {}
        if missing:
            # The cached eligible tuple lets tag fields reuse its universe and order.
            ids = self._eligible()[1]
            built = {field['id']: field for field in TagPredicates(self).catalog_fields(ids, only=set(missing))}
            if built.keys() != set(missing):
                raise ValueError('Annotation catalog fields changed while loading')
        if witness is not None:
            after = catalog_generation(self.source_scope()['revision']) if built else witness
            if after == witness:
                self._annotation_catalog_memo = (witness[0], {key: (witness[1][key], cached[key] if key in cached
                    else copy.deepcopy(built[key])) for key in definitions})
        fields = [copy.deepcopy(cached[key]) if key in cached else built[key] for key in definitions]
        return {**data, 'fields': [*data['fields'], *fields]}

    def _match_metadata_predicate(self, predicate, ids):
        index = getattr(self, 'disk_index', None)
        typed = getattr(self, 'typed_index', None)
        from disco.metadata.disk_index import DiskMetadataIndex
        # The cached eligible ID tuple proves the scope is every active-source
        # epoch of this publication: select by source instead of admitting
        # each identity into a scratch table (B9), then keep eligible order.
        cached = getattr(self, '_eligible_cache', None)
        whole = cached is not None and ids is cached[1][1]
        if typed is not None and type(index) is DiskMetadataIndex and isinstance(ids, (list, tuple)):
            from disco.metadata.explore_queries import typed_reader
            with typed_reader(self) as reader:
                validated = reader._validate(predicate)
                scope = ({'sources': list(cached[1][2]['active_source_revisions'])} if whole
                         else {'epoch_ids': iter(ids)})
                matched = set(reader.iter_membership(validated, scope))
            # The native contract keeps first-occurrence order and deduplicates IDs.
            return validated, [identity for identity in (ids if whole else dict.fromkeys(ids)) if identity in matched]
        if index:
            if (whole and type(index) is DiskMetadataIndex and not cached[1][2]['excluded_source_revisions']
                    and len(ids) == len(self.rows)):
                validated, found = index.match(predicate)
                matched = set(found)
                return validated, [identity for identity in ids if identity in matched]
            return index.match(predicate, ids=ids)
        catalog, values = predicate_scope(*self._registered_tree_fields())
        validated = validate_predicate(predicate, catalog, values)
        return validated, [identity for identity in ids if predicate_matches(validated, values[identity])]

    def match_predicate(self, predicate, ids=None):
        """Return validated predicate, exact IDs and optional tag provenance."""
        self._ready()
        from disco.navigation.tag_predicates import TagPredicates
        if ids is None:
            # Drawn from the published rows by construction; no membership recheck.
            _, eligible, _, universe = self._eligible()
            rows = self.rows
            # Eligible order is exactly this unique tree key, so a sparse match is
            # ordered by sorting it instead of scanning every eligible ID.
            order = lambda found: sorted(found, key=lambda key: (rows[key]['date'], rows[key]['start_time'], key))
            if getattr(self._filter_rows, '__func__', None) is not WorkspaceService._filter_rows:
                order = None
            return TagPredicates(self).match(predicate, eligible, universe=universe, order=order)
        else:
            eligible = list(ids)
            if set(eligible) - self.rows.keys():
                raise ValueError('Predicate scope contains unavailable epochs')
        return TagPredicates(self).match(predicate, eligible)

    def set_source_state_provider(self, provider):
        self.source_state_provider = provider
        self._predicate_catalog_cache = None
        self._tree_catalog_cache = {}

    def source_scope(self):
        """Eligibility for NEW source queries; frozen working sets stay intact."""
        self._ready()
        provider = getattr(self, 'source_state_provider', None)
        states = provider() if provider else {}
        registrations = []
        for source in self.sources:
            identity = source['source_sha256']
            state = states.get(identity, {})
            archived, version = state.get('archived', False), state.get('version', 0)
            excluded = state.get('query_excluded', archived)
            if type(archived) is not bool or type(excluded) is not bool or type(version) is not int or version < 0:
                raise ValueError('Invalid source registration eligibility state')
            registrations.append({'source_sha256': identity, 'archived': archived, 'query_excluded': excluded, 'version': version})
        registrations.sort(key=lambda item: item['source_sha256'])
        # Freeze/archive change registration state but not query eligibility.
        revision = checksum([{'source_sha256': row['source_sha256'], 'query_excluded': row['query_excluded']}
                             for row in registrations])
        return {'revision': revision, 'registrations': registrations,
                'active_source_revisions': [row['source_sha256'] for row in registrations if not row['query_excluded']],
                'excluded_source_revisions': [row['source_sha256'] for row in registrations if row['query_excluded']],
                'archived_source_revisions': [row['source_sha256'] for row in registrations if row['archived']]}

    def _registered_tree_fields(self):
        """Keep the registered schema even when its last source is query-excluded."""
        self._ready()
        key = (id(self.rows), len(self.rows), id(self.details), len(self.details))
        cached = getattr(self, '_registered_tree_cache', None)
        if cached is None or cached[0] != key:
            index = getattr(self, 'disk_index', None)
            catalog = (index.catalog(), index.values()) if index else tree_catalog(list(self.rows.values()), self.details, sources=self.sources)
            cached = self._registered_tree_cache = (key, catalog)
            self._registered_predicate_cache = None
        return cached[1]

    def preverify_sources(self, identities=None):
        """Hash registered recordings outside any database lock (memory only).

        For each source whose current stat signature is not yet verified, the
        whole-file SHA-256 is computed and kept only if it equals the registered
        identity and the stat signature (path, device, inode, size, mtime, ctime)
        is identical before and after hashing. ``_verified_source`` accepts such a
        result only when a fresh stat taken under its caller's lock still equals
        that signature. Nothing is persisted; a restart starts unverified.
        Returns the number of sources newly verified.
        """
        manifests = getattr(self, 'manifests', None) or {}
        pending = self.__dict__.setdefault('_preverified_sources', {})
        verified = 0
        for identity in (list(manifests) if identities is None else list(identities)):
            manifest = manifests.get(identity)
            if manifest is None or manifest.get('source_sha256') != identity:
                continue
            try:
                path = Path(manifest['source_path']).resolve()
                stat = path.stat()
                signature = (str(path), stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)
                if (getattr(self, '_source_signatures', {}).get(identity) == signature
                        or pending.get(identity) == signature or stat.st_size != manifest['source_size']):
                    continue
                if digest(path) != identity:
                    continue  # Never trusted; the locked path refuses it with its own error.
                after = path.stat()
                if signature == (str(path), after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns):
                    pending[identity] = signature
                    verified += 1
            except (OSError, KeyError, TypeError, ValueError):
                continue
        return verified

    def preverify_epoch_source(self, epoch_uuid):
        """Outside-lock first-access hash for the source owning one epoch, if needed."""
        try:
            row = getattr(self, 'rows', {}).get(_uuid(epoch_uuid))
        except (TypeError, ValueError, AttributeError):
            return 0
        return self.preverify_sources([row['source_sha256']]) if row is not None and self._loaded else 0

    def _verified_source(self, manifest, signature_cache=None):
        signatures = self._source_signatures if signature_cache is None else signature_cache
        path = Path(manifest['source_path']).resolve()
        stat = path.stat()
        signature = (str(path), stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)
        expected = manifest['source_sha256']
        if stat.st_size != manifest['source_size']:
            raise ValueError('Source recording size changed; import a new revision')
        if signatures.get(expected) != signature and self.__dict__.get('_preverified_sources', {}).get(expected) == signature:
            # Hashed outside the lock with an identical stat before/after; this
            # fresh stat (taken under the caller's lock) still matches it.
            signatures[expected] = signature
        if signatures.get(expected) != signature:
            if digest(path) != expected:
                raise ValueError('Source recording checksum changed; refusing trace access')
            after = path.stat()
            if signature != (str(path), after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns):
                raise ValueError('Source recording changed during verification')
            signatures[expected] = signature
        return path, signature

    def _read_source_metadata(self, source, document, path, signature):
        """Build one verified source projection without touching published state."""
        import h5py
        manifest = source['manifest']
        rows, details, cells = {}, {}, {}
        source_epoch_count = 0
        source_cells = set()
        from recording_workspace import stimulus_settings, validate_source_identity, validate_manifest_cell_count
        from workspace_h5_attributes import ensure_inventory
        with h5py.File(path, 'r') as h5:
            physical_identity = validate_source_identity(h5, document)
            for animal in document['animals']:
                for preparation in animal['preparations']:
                    for cell in preparation['cells']:
                        cells[cell['uuid']] = {'cell_uuid': cell['uuid'], 'label': cell['label'],
                            'cell_type': cell.get('type'), 'date': _date(cell['start_time']), 'start_time': cell['start_time']}
            for cell, group, block, epoch in epochs(document):
                identity = _uuid(epoch['uuid'])
                if identity in rows:
                    raise ValueError('Duplicate epoch UUID across source recordings')
                source_epoch_count += 1
                source_cells.add(cell['uuid'])
                streams = []
                stimulus = {}
                for kind in ('responses', 'stimuli'):
                    for device, stream in epoch.get(kind, {}).items():
                        obj = h5[stream['h5path']]
                        if _uuid(obj.attrs['uuid']) != stream['uuid'] or _uuid(obj.parent.parent.attrs['uuid']) != identity:
                            raise ValueError('Stream pointer identity disagrees with source')
                        if _uuid(obj.parent.parent.parent.parent.attrs['uuid']) != block['uuid']:
                            raise ValueError('Stream block pointer disagrees with source')
                        data = obj.get('data')
                        rate = stream.get('sampleRate')
                        units = None
                        if kind == 'stimuli':
                            settings = stimulus_settings(obj, device)
                            if settings:
                                stimulus[device] = settings
                        if kind == 'responses':
                            if data is None or not data.dtype.names or not {'quantity', 'units'} <= set(data.dtype.names):
                                raise ValueError('Unsupported response representation')
                            if rate != float(obj.attrs['sampleRate']) or stream.get('sampleRateUnits') != 'Hz' or rate <= 0:
                                raise ValueError('Source response sample rate disagrees with metadata')
                            units = _text(data[0]['units']) if len(data) else None
                        streams.append({'uuid': stream['uuid'], 'device': device, 'kind': kind,
                            'sample_rate': rate, 'sample_rate_units': stream.get('sampleRateUnits'),
                            'sample_count': len(data) if data is not None else None,
                            'units': units, 'h5_path': stream['h5path'],
                            'data_path': data.name if data is not None else None})
                if manifest.get('adapter_version', 1) >= 2:
                    if json.dumps(epoch.get('stimulus', {}), sort_keys=True, allow_nan=False) != json.dumps(stimulus, sort_keys=True, allow_nan=False):
                        raise ValueError('Parsed stimulus settings disagree with source H5')
                durations = [s['sample_count'] / s['sample_rate'] for s in streams
                             if s['kind'] == 'responses' and s['sample_rate'] and s['sample_count'] is not None]
                rows[identity] = {'epoch_uuid': identity, 'cell_uuid': cell['uuid'],
                    'cell_label': cell['label'], 'cell_type': cell.get('type'),
                    'date': _date(epoch['start_time']), 'start_time': epoch['start_time'],
                    'group_uuid': group['uuid'], 'group_label': group.get('label'),
                    'block_uuid': block['uuid'], 'block_start_time': block.get('start_time'),
                    'block_end_time': block.get('end_time'), 'protocol_name': block['protocolID'],
                    'duration_seconds': max(durations, default=0), 'streams': streams,
                    'source_sha256': source['source_sha256'], 'metadata_hash': _fingerprint(epoch)}
                if stimulus:
                    rows[identity]['stimulus'] = stimulus
                details[identity] = {'parameters': epoch.get('parameters', {}),
                    'properties': epoch.get('properties', {}), 'attributes': epoch.get('attributes', {}),
                    'metadata': {'cell': _metadata(cell, {'epoch_groups'}),
                        'group': _metadata(group, {'epoch_blocks'}),
                        'block': _metadata(block, {'epochs'}), 'epoch': epoch}}
                cells[cell['uuid']] = {'cell_uuid': cell['uuid'], 'label': cell['label'],
                    'cell_type': cell.get('type'), 'date': _date(cell['start_time']), 'start_time': cell['start_time']}
            inventory = ensure_inventory(h5, physical_identity, self.project_dir, source['source_sha256'],
                expected=manifest.get('h5_attribute_inventory'), source_signature=signature)
        validate_manifest_cell_count(manifest, cells, source_cells)
        if source_epoch_count != manifest['counts']['epochs']:
            raise ValueError('Source count differs from validated manifest')
        after = path.stat()
        if signature != (str(path), after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns):
            raise ValueError('Source recording changed while reading metadata')
        from disco.projects.recording_files import recording_display_name
        summary = {'source_sha256': source['source_sha256'], 'filename': recording_display_name(manifest),
            'h5_attribute_inventory': inventory,
            'recorded_notes': _recorded_notes(document),
            'source_path': str(path), 'imported_at': manifest.get('imported_at', manifest['validated_at']),
            'counts': manifest['counts'], 'warnings': manifest.get('warnings', []),
            'experiment_uuid': document['uuid'], 'metadata': _metadata(document, {'animals'})}
        fingerprints = {identity: hashlib.sha256(json.dumps({
            'epoch': details[identity], 'source_sha256': row['source_sha256']},
            sort_keys=True, allow_nan=False).encode()).hexdigest()
            for identity, row in rows.items()}
        return {'rows': rows, 'details': details, 'cells': cells,
                'source': summary, 'fingerprints': fingerprints}

    @staticmethod
    def _input_signature(path):
        path = Path(path).resolve(strict=True)
        stat = path.stat()
        if not path.is_file():
            raise ValueError('Recorded input is not a regular file')
        return (str(path), stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)

    def refresh(self):
        """Incrementally rebuild verified projections; publish only whole successes."""
        heap = getattr(self, '_project_heap', None)
        started = time.perf_counter()
        metrics = {'source_cache_hits': 0, 'source_cache_rebuilt': 0,
                   'timing_ms': {'metadata_check': 0., 'source_rebuild': 0., 'sql_queries': 0.}}
        self._loaded = False
        try:
            with heap.refresh() if heap is not None else contextlib.nullcontext():
                result = self._refresh_verified_sources(metrics)
        except Exception as error:
            if 'attribute_coverage' in metrics:
                metrics['attribute_coverage']['status'] = 'incomplete'
            metrics['timing_ms']['total'] = (time.perf_counter() - started) * 1000
            self.last_refresh = {**metrics, 'status': 'failed', 'error_type': type(error).__name__, 'error': str(error),
                'reused_sources': metrics['source_cache_hits'], 'rebuilt_sources': metrics['source_cache_rebuilt'],
                'elapsed_seconds': metrics['timing_ms']['total']/1000,
                'completed_at': dt.datetime.now(dt.timezone.utc).isoformat()}
            raise
        metrics['timing_ms']['total'] = (time.perf_counter() - started) * 1000
        self.last_refresh = {**result, **metrics, 'status': 'complete',
            'reused_sources': metrics['source_cache_hits'], 'rebuilt_sources': metrics['source_cache_rebuilt'],
            'elapsed_seconds': metrics['timing_ms']['total']/1000,
            'completed_at': dt.datetime.now(dt.timezone.utc).isoformat()}
        self.last_successful_refresh = copy.deepcopy(self.last_refresh)
        return copy.deepcopy(self.last_refresh)

    def _rebuild_source_projection(self, source, metadata_path, signatures, metrics):
        started = time.perf_counter()
        document = json.loads(metadata_path.read_text())
        if document['uuid'] != source['experiment_uuid']:
            raise ValueError('Imported experiment identity disagrees with catalog')
        path, signature = self._verified_source(source['manifest'], signatures)
        projection = self._read_source_metadata(source, document, path, signature)
        metrics['source_cache_rebuilt'] += 1
        metrics['timing_ms']['source_rebuild'] += (time.perf_counter() - started) * 1000
        return projection

    def _refresh_verified_sources(self, metrics):
        from workspace_h5_attributes import verified_inventory
        project = json.loads((self.project_dir / 'project.json').read_text())
        config = json.loads((self.project_dir / 'catalog.json').read_text())
        if config.get('adapter') != 'datajoint' or config.get('database') != 'schema':
            raise ValueError('Unsupported main catalog')
        if config['project_uuid'] != project['project_uuid']:
            raise ValueError('Project and catalog identities disagree')
        if hasattr(self, 'project') and self.project['project_uuid'] != project['project_uuid']:
            raise ValueError('Project identity changed; open that project in a separate workspace session')
        provider = config['connection']['credential_provider']
        if provider['kind'] not in {'docker-container-env', 'native-project'}:
            raise ValueError('Unsupported credential provider')
        dj = (connect(provider, project_dir=self.project_dir) if provider['kind'] == 'native-project'
              else connect(provider['container']))
        _, Source, Event, _ = workspace_tables(dj)
        self.project, self.config, self.dj, self.Event = project, config, dj, Event
        source_records = (Source & {'project_uuid': project['project_uuid']}).to_dicts()
        rows, cells, sources, manifests, fingerprints = {}, {}, [], {}, {}
        detail_maps = {}
        old_cache = getattr(self, '_source_metadata_cache', {})
        projection_store = getattr(self, '_projection_store', None)
        pending_projections = []
        next_cache, final_checks, prepared = {}, [], []
        verified_signatures = dict(getattr(self, '_source_signatures', {}))
        verified_metadata, inputs = {}, {}
        inventories, recovered = {}, {}
        coverage = {'status': 'checking', 'checked_sources': 0, 'inventories_recovered': 0,
                    'recorded_attributes': 0, 'inventoried_attributes': 0, 'source_fields': 0}
        metrics['attribute_coverage'] = coverage
        # Establish the entire verified input generation before decoding any
        # source projection. A matching sealed index is already the projection.
        for source in source_records:
            check_started = time.perf_counter()
            manifest = source['manifest']
            identity = source['source_sha256']
            if identity in inputs:
                raise ValueError('Duplicate source identity in the main catalog')
            if manifest['source_sha256'] != identity:
                raise ValueError('Database source identity and manifest disagree')
            metadata_path = Path(manifest['metadata_path']).resolve()
            if not metadata_path.is_relative_to(self.project_dir / 'imports'):
                raise ValueError('Metadata reference escapes project imports')
            metadata_signature = self._input_signature(metadata_path)
            # Like recordings, an unchanged verified file (same inode, size,
            # mtime and ctime) is not re-hashed on every refresh.
            metadata_digests = getattr(self, '_metadata_digests', {})
            metadata_sha = metadata_digests.get(metadata_signature)
            if metadata_sha is None:
                metadata_sha = digest(metadata_path)
                if metadata_signature != self._input_signature(metadata_path):
                    raise ValueError('Imported metadata changed during verification')
            if metadata_sha != manifest['metadata_sha256']:
                raise ValueError('Imported metadata checksum changed; refusing the read model')
            verified_metadata[metadata_signature] = metadata_sha
            source_path = Path(manifest['source_path']).resolve()
            source_signature = self._input_signature(source_path)
            inputs[identity] = (source, metadata_path, metadata_signature, metadata_sha, source_signature)
            final_checks.extend([(metadata_path, metadata_signature), (source_path, source_signature)])
            metrics['timing_ms']['metadata_check'] += (time.perf_counter() - check_started) * 1000
        for identity, (source, metadata_path, metadata_signature, metadata_sha, source_signature) in inputs.items():
            check_started = time.perf_counter()
            expected = source['manifest'].get('h5_attribute_inventory')
            try:
                inventory = verified_inventory(self.project_dir, identity, expected=expected)
            except (FileNotFoundError, ValueError):
                # The original source is the recovery authority. Reuse the projection
                # produced by this walk if the project index also needs rebuilding.
                metrics['timing_ms']['metadata_check'] += (time.perf_counter() - check_started) * 1000
                projection = self._rebuild_source_projection(source, metadata_path, verified_signatures, metrics)
                check_started = time.perf_counter()
                recovered[identity] = projection
                inventory = projection['source']['h5_attribute_inventory']
                coverage['inventories_recovered'] += 1
            inventories[identity] = inventory
            coverage['checked_sources'] += 1
            coverage['recorded_attributes'] += inventory['physical_attribute_count']
            coverage['inventoried_attributes'] += inventory['attribute_count']
            coverage['source_fields'] += inventory['field_count']
            key = (checksum(source), metadata_signature, metadata_sha, source_signature,
                   getattr(self, '_projection_contract', None), inventory['contract'],
                   inventory['logical_sha256'], inventory['sha256'])
            next_cache[identity] = {'key':key, 'disk':True}
            prepared.append((source, metadata_path, key))
            metrics['timing_ms']['metadata_check'] += (time.perf_counter() - check_started) * 1000
        # Prepared source projections remain leased until this refresh either
        # publishes its complete generation or releases them after failure.
        projection_leases=projection_store.hold(entry['key'] for entry in next_cache.values()) if projection_store else None
        disk_index, previous_index, location, generation = None, getattr(self, 'disk_index', None), None, None
        if projection_store:
            from disco.metadata.disk_index import DiskMetadataIndex
            import disco.metadata.disk_index as workspace_disk_index, disco.navigation.tree as workspace_tree, disco.navigation.predicates as workspace_predicates, disco.metadata.metadata_objects as workspace_metadata_objects
            import sqlite3
            generation = checksum({'project_uuid':project['project_uuid'],
                'sources':{identity:entry['key'] for identity,entry in next_cache.items()},
                'index_contract':[digest(Path(module.__file__)) for module in
                                  (workspace_disk_index,workspace_tree,workspace_predicates,workspace_metadata_objects)]})
            index_started = time.perf_counter()
            location = self.project_dir / 'cache' / 'metadata' / (generation + '.sqlite')
            if previous_index is not None:
                try:
                    previous_index._check()
                    old_seal = self._input_signature(str(previous_index.path) + '.sha256.json')
                    if old_seal != getattr(self, '_metadata_seal_signature', None):
                        previous_index = None
                except (OSError, ValueError, sqlite3.DatabaseError):
                    # A damaged old generation cannot supply projections for a
                    # new generation, even if only one recording changed.
                    previous_index = None
            if previous_index is not None and previous_index.generation == generation:
                disk_index = previous_index
                metrics['metadata_index'] = 'reused'
            else:
                try:
                    disk_index = DiskMetadataIndex.open(location,generation,project['project_uuid'])
                    metrics['metadata_index'] = 'reopened'
                except (OSError,ValueError,sqlite3.DatabaseError):
                    pass  # An absent/invalid disposable index is rebuilt below.
            metrics['metadata_index_seconds'] = time.perf_counter() - index_started
            metrics['metadata_index_generation'] = generation
        # Unchanged published generation: every source key (DB record incl.
        # manifest, metadata and recording stat signatures, projection contract)
        # and the sealed index generation equal the last successful publication.
        # The published frozen rows ARE that projection; skip decoding them.
        # SQL protocol validation and the all-source final stat checks still run.
        reuse_published = (projection_store is not None and disk_index is not None and disk_index is previous_index
            and getattr(self, '_published_generation', None) == generation
            and getattr(self, 'manager_error', None) is None
            and publication_serial(self) is not None
            and {key: entry['key'] for key, entry in old_cache.items()} == {key: entry['key'] for key, entry in next_cache.items()})
        if reuse_published:
            rows, cells, fingerprints = self.rows, self.cells, self._fingerprints
            sources, manifests, details = self.sources, self.manifests, self.details
            metrics['source_cache_hits'] += len(prepared) - len(recovered)
            recovered.clear()
            metrics['published_read_model'] = 'reused'
        else:
            for source, metadata_path, key in prepared:
                manifest, identity = source['manifest'], source['source_sha256']
                cached = old_cache.get(identity)
                # Even when one new source requires a new generation, unchanged
                # sources can retain lazy detail views from the previous index.
                reusable_index = disk_index or (previous_index if projection_store and cached is not None and cached['key'] == key else None)
                if identity in recovered:
                    projection = recovered.pop(identity)
                    if projection_store:
                        pending_projections.append((key, projection))
                elif reusable_index is not None:
                    projection = reusable_index.source_projection(identity, lazy_details=True)
                    metrics['source_cache_hits'] += 1
                else:
                    disk_projection = projection_store.read(key) if projection_store else None
                    if disk_projection is not None:
                        projection = disk_projection
                        metrics['source_cache_hits'] += 1
                    elif not projection_store and cached is not None and cached['key'] == key:
                        projection = cached['projection']
                        metrics['source_cache_hits'] += 1
                    else:
                        projection = self._rebuild_source_projection(source, metadata_path, verified_signatures, metrics)
                        if projection_store:
                            pending_projections.append((key, projection))
                        else:
                            projection = copy.deepcopy(projection)
                if rows.keys() & projection['rows'].keys():
                    raise ValueError('Duplicate epoch UUID across source recordings')
                snapshot = projection if projection_store else copy.deepcopy(projection)
                rows.update(snapshot['rows'])
                # Retain lazy details and dispatch by the independently validated
                # source owner, without probing every preceding source mapping.
                detail_maps[identity] = snapshot['details']
                cells.update(snapshot['cells'])
                fingerprints.update(snapshot['fingerprints'])
                sources.append(snapshot['source'])
                manifests[identity] = copy.deepcopy(manifest)
                next_cache[identity] = {'key':key,'disk':True} if projection_store else {'key':key,'projection':projection}
            details = _SourceDetails(rows, detail_maps)
            number_block_epochs(rows)
        query_started = time.perf_counter()
        protocols = {}
        for file in sorted((self.project_dir / 'protocols').glob('*.protocol.json')):
            definition = json.loads(file.read_text())
            acquisition_ids = validate_protocol_definition(definition)
            acquisition_ids = acquisition_ids if isinstance(acquisition_ids, list) else [acquisition_ids]
            if definition['project_uuid'] != project['project_uuid']:
                raise ValueError('Protocol points to another project')
            result = evaluate_protocol_file(file,
                catalog_connection=(self.project_dir / 'catalog.json', config, dj),
                verified_source_metadata=(rows, details))
            result.setdefault('project_uuid', project['project_uuid'])
            result.setdefault('protocol_name', ' + '.join(acquisition_ids))
            result.setdefault('source_revisions', [s['source_sha256'] for s in sources])
            query_ids = [e['uuid'] for e in result['epochs']]
            if len(set(query_ids)) != len(query_ids):
                raise ValueError('Query returned duplicate epoch identities')
            expected_ids = {key for key, row in rows.items() if row['protocol_name'] in acquisition_ids}
            if set(query_ids) != expected_ids:
                raise ValueError('Main database query disagrees with verified source membership')
            for member in result['epochs']:
                if rows[member['uuid']]['metadata_hash'] != member['metadata_hash']:
                    raise ValueError('Database epoch metadata differs from verified import')
            expected_cells = {rows[key]['cell_uuid'] for key in query_ids}
            if {c['uuid'] for c in result['cells']} != expected_cells:
                raise ValueError('Database query cell identities disagree with source')
            if definition['protocol_uuid'] in protocols:
                raise ValueError('Duplicate protocol workspace identity')
            protocols[definition['protocol_uuid']] = {'definition': definition, 'file': file, 'result': result}
        metrics['timing_ms']['sql_queries'] = (time.perf_counter() - query_started) * 1000
        # SQL validation can take time. Recheck every input before publishing,
        # including warm hits whose files disappeared or changed mid-refresh.
        for path, signature in final_checks:
            if self._input_signature(path) != signature:
                raise ValueError('Recorded input changed before refresh completed')
        preserve_indexes = (hasattr(self, 'rows')
            and {key: entry['key'] for key, entry in old_cache.items()} == {key: entry['key'] for key, entry in next_cache.items()}
            and getattr(self, 'protocols', None) == protocols)
        registered_cache = getattr(self, '_registered_tree_cache', None)
        for key, projection in pending_projections:
            try:
                projection_store.write(key, projection)
            except OSError as error:
                metrics.setdefault('cache_warnings', []).append('Source projection cache could not be saved: ' + str(error))
        # Release written projections so publication can free each plain row
        # as it is frozen in place (no second full copy of the rows).
        pending_projections.clear()
        projection = snapshot = None
        if projection_store:
            if disk_index is None:
                self.last_refresh = {'status':'indexing', 'started_at':dt.datetime.now(dt.timezone.utc).isoformat()}
                index_started = time.perf_counter()
                disk_index = DiskMetadataIndex.build(location, rows, details, sources, generation, project['project_uuid'])
                metrics['metadata_index'] = 'built'
                metrics['metadata_index_seconds'] += time.perf_counter() - index_started
            for path, signature in final_checks:
                if self._input_signature(path) != signature:
                    raise ValueError('Recorded input changed while building metadata index')
        for identity, inventory in inventories.items():
            current = verified_inventory(self.project_dir, identity, expected=inventory)
            if (current['contract'], current['logical_sha256']) != (inventory['contract'], inventory['logical_sha256']):
                raise ValueError('Recorded attribute inventory changed during refresh')
        if disk_index is not None:
            registered = disk_index.h5_attribute_coverage()
            if registered.keys() != inventories.keys():
                raise ValueError('Search coverage does not match the registered H5 sources')
            for identity, inventory in inventories.items():
                receipt = registered[identity]
                if (receipt['contract'] != inventory['contract'] or receipt['logical_sha256'] != inventory['logical_sha256']
                        or receipt['registered_field_count'] != inventory['field_count']
                        or inventory['attribute_count'] != inventory['physical_attribute_count']):
                    raise ValueError(f'Incomplete search coverage for recording {identity}')
            coverage['searchable_source_fields'] = sum(item['registered_field_count'] for item in registered.values())
            coverage['fields_without_epochs'] = sum(item['unassociated_field_count'] for item in registered.values())
            coverage['status'] = 'complete'
            seal_signature = self._input_signature(str(disk_index.path) + '.sha256.json')
        else:
            coverage['status'] = 'inventoried'
        typed_index = None
        if disk_index is not None:
            from disco.metadata.typed_lifecycle import prepare as prepare_typed
            typed_started = time.perf_counter()
            try:
                typed_index, metrics['typed_metadata_index'] = prepare_typed(disk_index, getattr(self, 'typed_index', None))
            except Exception as error:
                # The typed sidecar only accelerates reads of this verified
                # native generation. Without it, queries use the native index;
                # refresh still publishes and health reports the reason.
                typed_index, metrics['typed_metadata_index'] = None, 'unavailable'
                metrics['typed_metadata_index_error'] = f'{type(error).__name__}: {error}'
            metrics['typed_metadata_index_seconds'] = time.perf_counter() - typed_started
            for path, signature in final_checks:
                if self._input_signature(path) != signature:
                    raise ValueError('Recorded input changed while building typed metadata index')
        metrics['discovery_indexes_preserved'] = preserve_indexes
        if reuse_published:
            # Keep the previous published objects and publication serial so
            # identity-keyed caches stay warm. Only a changed SQL protocol result
            # is republished (which advances the serial).
            if protocols != self.protocols:
                frozen_protocols = publish_frozen(protocols)
                self.protocols = frozen_protocols if frozen_protocols is not None else protocols
                self._tree_page_scope_cache = None
                self._tree_catalog_cache = {}
                self._explore_publication = str(uuid.uuid4())
                metrics['published_read_model'] = 'protocols-republished'
            if typed_index is not getattr(self, 'typed_index', None):
                # A reopened/rebuilt typed generation is always published; its
                # token changes the explore publication like any republication.
                self.typed_index = typed_index
                self._explore_publication = str(uuid.uuid4())
                metrics['published_read_model'] = 'typed-republished'
                if typed_index is not None:
                    try:
                        metrics['cache_cleanup'] = {'typed_metadata': typed_index.publish()}
                    except (OSError, ValueError) as error:
                        metrics.setdefault('cache_warnings', []).append('Derived cache cleanup was deferred: ' + str(error))
            self.project, self.config, self.dj, self.Event = project, config, dj, Event
            self._source_metadata_cache = next_cache
            self._source_signatures = verified_signatures
            self._metadata_digests = verified_metadata
            self._metadata_seal_signature = seal_signature if disk_index is not None else None
            self._loaded = True
            self.manager_error = None
            if projection_leases is not None:projection_leases.close()
            return {'sources': len(sources), 'epochs': len(rows), 'protocols': len(protocols)}
        # Publish deep-frozen maps so the publication serial is a complete
        # freshness proof. Unfreezable content keeps the content-comparing path.
        freeze_started = time.perf_counter()
        frozen = (publish_frozen(rows, rows=True, in_place=True), publish_frozen(cells), publish_frozen(protocols),
                  publish_frozen(fingerprints))
        if all(value is not None for value in frozen):
            rows, cells, protocols, fingerprints = frozen
        metrics['timing_ms']['publish_freeze'] = (time.perf_counter() - freeze_started) * 1000
        self.project, self.config, self.dj, self.Event = project, config, dj, Event
        self.rows, self.details, self.cells, self.sources = rows, disk_index.details if disk_index else details, cells, sources
        # Published rows/details changed even when the verified index was reused.
        self._tree_page_scope_cache = None
        self._explore_publication = str(uuid.uuid4())
        self.disk_index, self.typed_index = disk_index, typed_index
        self.manifests, self.protocols = manifests, protocols
        if not preserve_indexes:
            self._tree_catalog_cache = {}
        self._fingerprints = fingerprints
        self._source_metadata_cache = next_cache
        self._source_signatures = verified_signatures
        self._metadata_digests = verified_metadata
        self._metadata_seal_signature = seal_signature if disk_index is not None else None
        if not preserve_indexes:
            self._predicate_catalog_cache = None
            self._registered_tree_cache = None
            self._registered_predicate_cache = None
        elif registered_cache is not None:
            self._registered_tree_cache = ((id(rows), len(rows), id(self.details), len(self.details)), registered_cache[1])
        self._published_generation = generation
        from disco.navigation.tag_predicates import prepare_publication
        prepare_started = time.perf_counter()
        prepare_publication(self)
        metrics['timing_ms']['prepare_tag_publication'] = (time.perf_counter() - prepare_started) * 1000
        self._loaded = True
        self.manager_error = None
        if projection_store and disk_index is not None:
            try:
                metrics['cache_cleanup']={'typed_metadata':typed_index.publish() if typed_index else None,
                    'metadata':disk_index.publish(),
                    'projections':projection_store.publish(entry['key'] for entry in next_cache.values())}
            except (OSError,ValueError) as error:
                metrics.setdefault('cache_warnings',[]).append('Derived cache cleanup was deferred: '+str(error))
        if projection_leases is not None:projection_leases.close()
        return {'sources': len(sources), 'epochs': len(rows), 'protocols': len(protocols)}

    def verify_sources(self):
        """Pre-write source recheck without decoding or republishing the read model.

        Compares every registered source's database record (including its
        manifest) and the stat signatures of its recording and imported metadata
        with the witnesses of the last successful refresh: O(sources), not
        O(epochs). Any difference, or an unready/unfrozen read model, runs the
        complete refresh (which revalidates or fails closed). Returns whether the
        published read model was kept.
        """
        cache = getattr(self, '_source_metadata_cache', None)
        if (not self._loaded or publication_serial(self) is None or not cache
                or getattr(self, 'manager_error', None) is not None):
            self.refresh()
            return False
        _, Source, _, _ = workspace_tables(self.dj)
        records = {row['source_sha256']: row for row in (Source & {'project_uuid': self.project['project_uuid']}).to_dicts()}
        try:
            current = records.keys() == cache.keys() and all(
                checksum(record) == cache[identity]['key'][0]
                and self._input_signature(Path(record['manifest']['metadata_path']).resolve()) == cache[identity]['key'][1]
                and self._input_signature(Path(record['manifest']['source_path']).resolve()) == cache[identity]['key'][3]
                for identity, record in records.items())
        except (OSError, ValueError, KeyError, TypeError):
            current = False
        if not current:
            self.refresh()
            return False
        return True

    def _ready(self):
        if not self._loaded:
            raise WorkspaceNotReady('Workspace validation did not complete; refresh required')

    def cell_rows(self, cell_uuid):
        """Registered cell rows, independent of protocol or source exclusions.

        The immutable published index owns membership. Legacy/custom index
        adapters retain the current row-mapping policy without a second cache.
        """
        self._ready()
        identity = _uuid(cell_uuid)
        from disco.metadata.disk_index import DiskMetadataIndex
        index = getattr(self, 'disk_index', None)
        if type(index) is DiskMetadataIndex:
            identities = index.cell_epoch_ids(identity)
            rows = [self.rows[key] for key in identities]
            if any(row['cell_uuid'] != identity for row in rows):
                raise ValueError('Cell membership changed; refresh the metadata generation')
            return rows
        return [row for row in self.rows.values() if row['cell_uuid'] == identity]

    def cell_epoch_count(self, cell_uuid):
        self._ready()
        identity = _uuid(cell_uuid)
        from disco.metadata.disk_index import DiskMetadataIndex
        index = getattr(self, 'disk_index', None)
        if type(index) is DiskMetadataIndex:
            return index.cell_epoch_count(identity)
        return sum(row['cell_uuid'] == identity for row in self.rows.values())

    def _curation(self, protocol_uuid=None):
        if self.curation_provider and protocol_uuid:
            return self.curation_provider(protocol_uuid, self.fingerprints(protocol_uuid))
        return {}

    def fingerprints(self, protocol_uuid):
        result = self.query_view(protocol_uuid)
        return {member['uuid']: self._fingerprints[member['uuid']] for member in result['epochs']}

    @staticmethod
    def _decorate(row, curation):
        state = {'included': True, 'reviewed': False, 'review_state': 'unreviewed',
                 'tags': [], 'revision': 0, **curation.get(row['epoch_uuid'], {})}
        state['reviewed'] = state['review_state'] == 'approved'
        return {**row, 'curation': state}

    def protocol_file(self, protocol_uuid):
        self._ready()
        return self.protocols[_uuid(protocol_uuid)]['file']

    def set_binding_provider(self, provider, *, header_provider=None):
        self.binding_provider = provider
        self.binding_header_provider = header_provider
        self._epoch_page_cache = None

    def binding(self, protocol_uuid):
        provider = getattr(self, 'binding_provider', None)
        return provider(_uuid(protocol_uuid)) if provider else None

    def query_result(self, protocol_uuid):
        with elapsed("workspace_service", "query_result"):
            self._ready()
            protocol_uuid = _uuid(protocol_uuid)
            source = self.protocols[protocol_uuid]['result']
            if _readonly_binding_reader(self, protocol_uuid):
                binding = self.binding(protocol_uuid)
                # Bound membership replaces these fields in full. Copy only
                # retained original fields, even when the frozen scope is tiny.
                replaced = {'epochs', 'cells', 'source_revisions', 'effective_query',
                            'effective_view', 'dataset_binding'} if binding is not None else set()
                original = copy.deepcopy({key: value for key, value in source.items() if key not in replaced})
            else:
                # Custom providers may mutate source inputs or raise. Preserve
                # their existing snapshot-before-provider behavior exactly.
                original = copy.deepcopy(source)
                binding = self.binding(protocol_uuid)
            if binding is None:
                if self.protocols[protocol_uuid]['definition'].get('initial_revision_uuid'):
                    raise ValueError('Pinned protocol creation was interrupted. Retry creating it from the same saved selection and name.')
                return original
            recipe = binding['recipe']
            identities = [member['uuid'] for member in recipe['epochs']]
            if any(key not in self.rows for key in identities):
                raise ValueError('Bound dataset contains unavailable epochs; explicit reconciliation is required')
            cells = {self.rows[key]['cell_uuid'] for key in identities}
            original.update(
                epochs=[{'uuid': key, 'metadata_hash': self.rows[key]['metadata_hash']} for key in identities],
                cells=[{'uuid': key, 'label': self.cells[key]['label'], 'type': self.cells[key]['cell_type']} for key in sorted(cells)],
                source_revisions=recipe['source_revisions'],
                effective_query={'version': 2, 'kind': 'source_predicate', 'predicate': recipe['predicate']},
                effective_view={'group_by': recipe['tree_view']['fields'], 'layout': 'landscape'},
                dataset_binding={'revision_uuid': binding['revision_uuid'], 'version': binding['version'],
                    'name': recipe['name'], 'source_revisions': recipe['source_revisions'],
                    'predicate': recipe['predicate'], 'splits': recipe['splits'], 'tree_view': recipe['tree_view'],
                    **({'annotation_scope': copy.deepcopy(recipe['annotation_scope'])} if recipe.get('annotation_scope') else {}),
                    'changed_epoch_uuids': [member['uuid'] for member in recipe['epochs']
                        if self._fingerprints[member['uuid']] != member['metadata_hash']]})
            return original

    def query_view(self, protocol_uuid):
        """Read-only effective query result shared by every reader of one publication.

        Equivalent to ``query_result`` but returns a deep-frozen value cached per
        (publication serial, protocol, binding revision, binding version); a hit
        costs one binding-header read and no copy. Custom service readers,
        non-canonical binding providers and unfrozen read models return the
        ordinary fresh ``query_result`` copy instead.
        """
        serial = publication_serial(self)
        provider = getattr(self, 'binding_provider', None)
        header_provider = getattr(self, 'binding_header_provider', None)
        if (serial is None or getattr(self.query_result, '__func__', None) is not WorkspaceService.query_result
                or getattr(self.binding, '__func__', None) is not _CANONICAL_BINDING_READ):
            return self.query_result(protocol_uuid)
        if provider is not None:
            from disco.decisions.explorer import is_canonical_binding_reader, ExplorerHistory
            owner = getattr(provider, '__self__', None)
            if (not is_canonical_binding_reader(provider) or type(owner) is not ExplorerHistory
                    or getattr(header_provider, '__self__', None) is not owner
                    or getattr(header_provider, '__func__', None) is not ExplorerHistory.protocol_binding_header):
                return self.query_result(protocol_uuid)
        self._ready()
        protocol_uuid = _uuid(protocol_uuid)
        header = header_provider(protocol_uuid) if provider is not None else None
        if header is None:
            entry = self.protocols[protocol_uuid]
            if entry['definition'].get('initial_revision_uuid'):
                return self.query_result(protocol_uuid)  # Raises the interrupted-creation error.
            return entry['result']
        key = (serial, protocol_uuid, header.get('revision_uuid') if header else None,
               header.get('version') if header else None)
        cache = getattr(self, '_query_view_cache', None)
        if cache is None or cache[0] != serial:
            cache = self._query_view_cache = (serial, {})
        hit = cache[1].get(protocol_uuid)
        if hit is not None and hit[0] == key:
            return hit[1]
        result = self.query_result(protocol_uuid)
        binding = result.get('dataset_binding')
        observed = (serial, protocol_uuid, binding.get('revision_uuid') if binding else None,
                    binding.get('version') if binding else None)
        try:
            view = freeze(result)
        except Unfreezable:
            return result
        if observed == key and publication_serial(self) == serial:
            cache[1][protocol_uuid] = (key, view)
        return view

    def query_members(self, protocol_uuid):
        """Read-only effective member UUID set of ``query_view``, or None.

        Shared per cached query view (same publication serial, binding revision
        and version), so a repeated read costs one binding-header read. None
        when the view is not a cached frozen publication value (custom readers,
        unfrozen read models): callers keep their ``query_result`` path.
        """
        if publication_serial(self) is None:
            return None
        view = self.query_view(protocol_uuid)
        if type(view) is not FrozenDict:
            return None
        cache = getattr(self, '_query_member_sets', None)
        if cache is None:
            cache = self._query_member_sets = {}
        protocol_uuid = _uuid(protocol_uuid)
        entry = cache.get(protocol_uuid)
        if entry is not None and entry[0] is view:  # Holds the view: identity cannot be reused.
            return entry[1]
        members = frozenset(member['uuid'] for member in view['epochs'])
        cache[protocol_uuid] = (view, members)
        return members

    def filtered_rows(self, protocol_uuid, filters=None):
        filters = validate_filters(filters)
        result = self.query_view(protocol_uuid)
        curation = self._curation(protocol_uuid)
        rows = [self._decorate(self.rows[member['uuid']], curation) for member in result['epochs']]
        return self._filter_rows(rows, filters, protocol_uuid)

    def validate_metadata_filters(self, filters, protocol_uuid=None):
        """Validate against registered definitions even when the cohort is empty."""
        filters = validate_filters(filters)
        if 'metadata_predicate' in filters:
            predicate = metadata_filter_predicate(filters['metadata_predicate'])
            from disco.navigation.tag_predicates import referenced_fields
            foreign = {field for field in referenced_fields(predicate)
                       if field.startswith('curation/') and field.split('/')[1] != protocol_uuid}
            if foreign:
                raise ValueError('Scoped filters support only this protocol\'s curation tags; foreign protocol curation fields are unavailable')
            # Validation never reads saved annotation rows. Native leaf validators
            # retain complete registered types; shared/curation arrays are strings.
            from disco.navigation.tag_predicates import TagPredicates
            tags = TagPredicates(self).definitions()
            registered = [field for field in self._registered_tree_fields()[0]['fields']
                          if not field['id'].startswith('joint/')]
            from disco.navigation.tag_time_filter import samples, check_time_nodes
            validated = check_time_nodes(validate_predicate(predicate, {'fields': registered + tags},
                samples([field['id'] for field in tags], [''])))
            pending = [validated]
            while pending:
                node = pending.pop()
                if 'not' in node:
                    pending.append(node['not'])
                elif 'all' in node or 'any' in node:
                    pending.extend(node.get('all', node.get('any', [])))
                elif not referenced_fields(node):
                    self._match_metadata_predicate(node, [])
        return filters

    def _filter_rows(self, rows, filters, protocol_uuid=None):
        """Narrow the current dataset without changing membership or annotations.

        Shared cell tags inherit to epochs. Protocol curation tags are a distinct
        scope and do not satisfy these shared annotation filters.
        """
        filters = self.validate_metadata_filters(filters, protocol_uuid)
        ordinary = {key: value for key, value in filters.items() if key not in {'tag', 'tagged', 'tag_predicate', 'metadata_predicate'}}
        rows = [row for row in rows if all(row.get(key) == value for key, value in ordinary.items())]
        if any(key in filters for key in ('tag', 'tagged', 'tag_predicate')):
            shared = getattr(self, 'shared_annotations', None)
            indexed=shared.filter_epoch_ids(rows,filters) if hasattr(shared,'filter_epoch_ids') else None
            if indexed is not None:
                selected=set(indexed[0])
                rows = [row for row in rows if row['epoch_uuid'] in selected]
            else:
                annotations = shared.for_epochs(rows) if shared else {}
                from disco.navigation.predicates import matches
                predicate = validate_tag_filter_predicate(filters['tag_predicate']) if 'tag_predicate' in filters else None
                from disco.navigation.tag_time_filter import has_time_fields, matches_with_chips
                timed = predicate is not None and has_time_fields(predicate)
                selected = []
                for row in rows:
                    tags = {chip['tag'] for chip in annotations.get(row['epoch_uuid'], {}).get('effective_tags', [])}
                    if ('tag' not in filters or filters['tag'] in tags) and ('tagged' not in filters or tags):
                        annotation = annotations.get(row['epoch_uuid'], {})
                        current = {field: sorted({chip['tag'] for chip in annotation.get(scope, [])})
                                   for field, scope in zip(TAG_FILTER_FIELDS, ('cell_tags', 'epoch_tags', 'effective_tags'))}
                        if predicate is None or (matches_with_chips(predicate, current, annotation)
                                                 if timed else matches(predicate, current)):
                            selected.append(row)
                rows = selected
        if 'metadata_predicate' in filters:
            _, identities, _ = self.match_predicate(metadata_filter_predicate(filters['metadata_predicate']), ids=[row['epoch_uuid'] for row in rows])
            selected = set(identities)
            rows = [row for row in rows if row['epoch_uuid'] in selected]
        return sorted(rows, key=lambda row: (row['date'], row['start_time'], row['epoch_uuid']))

    @staticmethod
    def _counts(rows):
        return {'cells': len({r['cell_uuid'] for r in rows}), 'epochs': len(rows),
                'reviewed': sum(bool(r['curation']['reviewed']) for r in rows),
                'included': sum(bool(r['curation']['included']) for r in rows),
                'duration_seconds': sum(r['duration_seconds'] for r in rows)}

    def _cell_summary(self, rows):
        return _summarize_cells(self, rows)

    def overview(self):
        self._ready()
        curation = self._curation()
        rows = [self._decorate(row, curation) for row in self.rows.values()]
        protocols = []
        for key, value in self.protocols.items():
            definition = value['definition']
            members = self.filtered_rows(key)
            query = self.query_view(key)
            protocols.append({'protocol_uuid': key, 'name': definition['name'],
                'acquisition_protocol': value['result']['protocol_name'], 'counts': self._counts(members),
                'query': query.get('effective_query', definition['query']), 'starter_query': definition['query'],
                'binding': query.get('dataset_binding'), 'view': query.get('effective_view', definition.get('view', {}))})
        active_rows = self._tree_rows(None)
        active_counts = {'cells': len({row['cell_uuid'] for row in active_rows}), 'epochs': len(active_rows),
                         'sources': len(self.source_scope()['active_source_revisions'])}
        return {'active_source_counts': active_counts, 'source_scope': self.source_scope(),
                'project': self.project, 'catalog': {k: v for k, v in self.config.items() if k != 'connection'},
                'counts': {**self._counts(rows), 'protocols': len(protocols), 'sources': len(self.sources)},
                'protocols': protocols, 'cells': self._cell_summary(rows), 'sources': self.sources,
                'events': self.events(25)}

    def protocol(self, protocol_uuid, filters=None, *, cross_protocols=True):
        if type(cross_protocols) is not bool:
            raise ValueError('Protocol coverage option must be boolean')
        shared = _protocol_summary_can_share(self, filters)
        if shared:
            filters = validate_filters(filters)
            query = self.query_view(protocol_uuid)
            all_rows = self._filter_rows([
                self._decorate(self.rows[member['uuid']], {}) for member in query['epochs']
            ], {}, protocol_uuid)
            rows = self._filter_rows(all_rows, filters, protocol_uuid) if filters else all_rows
        else:
            rows = self.filtered_rows(protocol_uuid, filters)
            all_rows = self.filtered_rows(protocol_uuid)
            query = self.query_view(protocol_uuid)
        definition = self.protocols[_uuid(protocol_uuid)]['definition']
        return {'definition': definition, 'starter_query': definition['query'],
                'effective_query': query.get('effective_query', definition['query']),
                'binding': query.get('dataset_binding'),
                'counts': self._counts(rows), 'total_counts': self._counts(all_rows),
                'selection_options': {'cell_types': sorted({r['cell_type'] for r in all_rows if r.get('cell_type')})},
                'cells': (_summarize_cells(self, rows, current_protocol=_uuid(protocol_uuid), current_query=query,
                                          cross_protocols=cross_protocols)
                          if shared or not cross_protocols else self._cell_summary(rows)),
                'groups': sorted({r['group_label'] for r in all_rows}, key=str),
                'filters': validate_filters(filters)}

    def protocol_browse(self, protocol_uuid):
        """Small unfiltered entry; page receipts still own scientific actions.

        Custom readers keep the full public protocol path. This projection only
        skips display aggregates for the captured canonical membership readers;
        it does not cache membership, details or an authority token.
        """
        if (any(getattr(getattr(self, name, None), '__func__', getattr(self, name, None)) is not method
                for name, method in _PROTOCOL_BROWSE_READS.items())
                or not _readonly_binding_reader(self, protocol_uuid)):
            return None
        result = self.query_view(protocol_uuid)
        definition = self.protocols[_uuid(protocol_uuid)]['definition']
        scope = self.source_scope()
        # The aggregates depend only on the (frozen) member view and the source
        # scope: reuse them for the same view object and scope revision.
        serial = publication_serial(self)
        memo = self.__dict__.get('_browse_aggregates')
        if (serial is not None and memo is not None and memo[0] is result
                and memo[1] == scope['revision'] and memo[2] == serial):
            aggregates = memo[3]
        else:
            rows = [self.rows[member['uuid']] for member in result['epochs']]
            excluded = set(scope['excluded_source_revisions'])
            affected = [row for row in rows if row['source_sha256'] in excluded]
            aggregates = {'cell_types': sorted({row['cell_type'] for row in rows if row.get('cell_type')}),
                          'groups': sorted({row['group_label'] for row in rows}, key=str),
                          'excluded_epoch_count': len(affected),
                          'excluded_sources': sorted({row['source_sha256'] for row in affected})}
            if serial is not None:
                self.__dict__['_browse_aggregates'] = (result, scope['revision'], serial, aggregates)
        return {'definition': copy.deepcopy(definition), 'starter_query': copy.deepcopy(definition['query']),
                'effective_query': copy.deepcopy(result.get('effective_query', definition['query'])),
                'binding': copy.deepcopy(result.get('dataset_binding')),
                'selection_options': {'cell_types': list(aggregates['cell_types'])},
                'groups': list(aggregates['groups']),
                'source_eligibility': {'excluded_epoch_count': aggregates['excluded_epoch_count'],
                    'excluded_sources': list(aggregates['excluded_sources']),
                    'propagation_required': bool(aggregates['excluded_epoch_count']),
                    'source_scope_revision': scope['revision']}}

    def epoch_page(self, protocol_uuid, filters=None, offset=0, limit=100, anchor_uuid=None, *, include_curation=True, include_cells=False,
                   cells_page=None):
        with elapsed("workspace_service", "epoch_page"):
            if isinstance(offset, bool) or isinstance(limit, bool) or not isinstance(offset, int) or not isinstance(limit, int) or offset < 0 or not 1 <= limit <= 250:
                raise ValueError('Epoch page requires nonnegative offset and limit 1–250')
            if type(include_curation) is not bool or type(include_cells) is not bool:
                raise ValueError('Epoch page projection options must be boolean')
            identities,shared_generation = self._epoch_page_identities(protocol_uuid, filters)
            anchor_index = None
            if anchor_uuid is not None:
                identity = _uuid(anchor_uuid)
                try:
                    anchor_index = identities.index(identity)
                except ValueError:
                    raise ValueError('Focused epoch is outside this protocol and filter scope')
                offset = anchor_index // limit * limit
            shown = identities[offset:offset + limit]
            provider = self.curation_provider
            curation = provider(_uuid(protocol_uuid), {key:self._fingerprints[key] for key in shown}) if include_curation and provider and shown else {}
            rows = [self._decorate(self.rows[key], curation) for key in shown]
            result={'total': len(identities), 'offset': offset, 'limit': limit, 'epochs': rows,
                    **({'_shared_annotation_generation':shared_generation} if shared_generation is not None else {}),
                    **({'anchor_index': anchor_index, 'anchor_uuid': identity} if anchor_index is not None else {})}
            if include_cells:
                # Cell counts depend only on the identity tuple, which the
                # serial-keyed page cache returns as the same object.
                memo = self.__dict__.get('_page_cell_counts')
                serial = publication_serial(self)
                if serial is not None and memo is not None and memo[0] is identities and memo[1] == serial:
                    counts, ordered = memo[2], memo[3]
                else:
                    counts={}
                    for identity in identities:
                        cell=self.rows[identity]['cell_uuid']
                        counts[cell]=counts.get(cell,0)+1
                    # First-appearance order in this page order (dict order).
                    ordered=tuple(counts.items())
                    if publication_serial(self) is not None:
                        self.__dict__['_page_cell_counts'] = (identities, publication_serial(self), counts, ordered)
                if cells_page is None:
                    result['cells']=sorted(({**self.cells[cell],'epochs':count} for cell,count in counts.items()),
                        key=lambda row:(row['cell_type'] or '',row['date'],row['label']))
                else:
                    # A window of cells in first appearance along the epoch
                    # order (the search contract); O(window) on a memo hit.
                    cells_limit, cells_after = cells_page
                    if (type(cells_limit) is not int or not 1 <= cells_limit <= 1000
                            or type(cells_after) is not int or cells_after < 0):
                        raise ValueError('cells_limit must be 1–1000 and cells_after a nonnegative position')
                    window = ordered[cells_after:cells_after + cells_limit]
                    result['cells']=[{**self.cells[cell],'epochs':count} for cell,count in window]
                    result['cells_total']=len(ordered)
                    result['cells_next']=(cells_after+len(window) if cells_after+len(window)<len(ordered) else None)
            return result

    def _epoch_page_identities(self, protocol_uuid, filters=None):
        """Order raw membership once; read current curation only after slicing.

        Frozen binding headers are safe cache keys because saved recipes are
        immutable. Unbound/provider-only memberships are compared explicitly to
        detect in-place changes. Shared-tag membership is always read live.
        """
        self._ready()
        protocol_uuid = _uuid(protocol_uuid)
        protocol = self.protocols[protocol_uuid]
        filters = self.validate_metadata_filters(filters, protocol_uuid)
        tag_filters = {key:value for key,value in filters.items() if key in {'tag','tagged','tag_predicate','metadata_predicate'}}
        ordinary = {key:value for key,value in filters.items() if key not in tag_filters}
        header_provider = getattr(self, 'binding_header_provider', None)
        binding = None if header_provider else self.binding(protocol_uuid)
        header = header_provider(protocol_uuid) if header_provider else binding
        if header is None and protocol['definition'].get('initial_revision_uuid'):
            raise ValueError('Pinned protocol creation was interrupted. Retry creating it from the same saved selection and name.')
        members = (binding['recipe']['epochs'] if binding else protocol['result']['epochs'])
        # A frozen publication's serial proves unbound membership and every
        # fingerprint, so hits need no per-member comparison.
        serial = publication_serial(self)
        signature = (None if (header_provider and header is not None) or serial is not None
                     else tuple(member['uuid'] for member in members))
        key = (protocol_uuid, header and header['version'], header and header.get('revision_uuid'), tuple(sorted(ordinary.items())))
        from disco.metadata.disk_index import DiskMetadataIndex
        index = getattr(self, 'disk_index', None)
        cache_owner = _frozen_navigation_owner(self, protocol_uuid) or self
        cache = None
        overhead = 16 * 1024
        if isinstance(index, DiskMetadataIndex):
            index._check()
            generation = (('publication', serial, index.generation) if serial is not None else
                          (id(index),index.generation,id(self.rows),id(self.protocols),id(self._fingerprints)))
            previous = getattr(cache_owner, '_epoch_page_cache', None)
            if overhead < EPOCH_PAGE_CACHE_BYTES:
                if previous is None or previous[0] != generation:
                    previous = cache_owner._epoch_page_cache = (generation,{})
                cache = previous[1]
            else:
                cache_owner._epoch_page_cache = None
        entry = cache.get(key) if cache is not None else None
        if (entry is not None and (serial is not None or (
                (signature is None or signature == entry[0])
                and all(self._fingerprints.get(identity)==fingerprint for identity,fingerprint in entry[3].items())))):
            cache.pop(key)
            cache[key] = entry
            identities = entry[1]
        else:
            if cache is not None:
                cache.pop(key,None)
            if serial is not None and (header is None or header_provider):
                # Frozen publication: the shared read-only query view already
                # holds the bound (or original) membership; no recipe copy.
                view = self.query_view(protocol_uuid)
                members = view['epochs']
                bound = view.get('dataset_binding')
                key = (protocol_uuid, bound and bound['version'], bound and bound.get('revision_uuid'), tuple(sorted(ordinary.items())))
                binding = None
            elif header_provider and header is not None:
                # Re-read the binding together with its recipe on a cold scope.
                # A concurrent bind may have changed since the header lookup.
                binding = self.binding(protocol_uuid)
                if binding is None and protocol['definition'].get('initial_revision_uuid'):
                    raise ValueError('Pinned protocol creation was interrupted. Retry creating it from the same saved selection and name.')
                members = binding['recipe']['epochs'] if binding else protocol['result']['epochs']
                key = (protocol_uuid, binding and binding['version'], binding and binding.get('revision_uuid'), tuple(sorted(ordinary.items())))
            signature = tuple(member['uuid'] for member in members)
            if binding is not None and any(identity not in self.rows for identity in signature):
                raise ValueError('Bound dataset contains unavailable epochs; explicit reconciliation is required')
            rows = self._filter_rows([self.rows[identity] for identity in signature], ordinary)
            identities = tuple(row['epoch_uuid'] for row in rows)
            if cache is not None and serial is not None:
                # The serial proves membership and fingerprints: retain only the
                # ordered identity tuple (its strings are the published keys).
                size = sys.getsizeof(identities)
                if size + overhead <= EPOCH_PAGE_CACHE_BYTES:
                    cache.pop(key,None)
                    cache[key] = (None,identities,size,None)
                    while len(cache) > 8 or overhead + sum(item[2] for item in cache.values()) > EPOCH_PAGE_CACHE_BYTES:
                        cache.pop(next(iter(cache)))
            elif cache is not None:
                # Only UUID tuples are retained. Conservatively count their
                # strings twice even if borrowed/shared, keeping admission cheap.
                size = sum(sys.getsizeof(values) + sum(sys.getsizeof(value) for value in values)
                           for values in (signature,identities))
                fingerprints={identity:self._fingerprints[identity] for identity in signature}
                size+=sys.getsizeof(fingerprints)+sum(sys.getsizeof(key)+sys.getsizeof(value)
                                                    for key,value in fingerprints.items())
                if size + overhead <= EPOCH_PAGE_CACHE_BYTES:
                    cache.pop(key,None)
                    cache[key] = (signature,identities,size,fingerprints)
                    while len(cache) > 8 or overhead + sum(item[2] for item in cache.values()) > EPOCH_PAGE_CACHE_BYTES:
                        cache.pop(next(iter(cache)))
        if tag_filters:
            rows = [self.rows[identity] for identity in identities]
            shared = getattr(self, 'shared_annotations', None)
            indexed = shared.filter_epoch_ids(rows,tag_filters) if 'metadata_predicate' not in tag_filters and hasattr(shared,'filter_epoch_ids') else None
            if indexed is not None and 'metadata_predicate' not in tag_filters:
                return indexed
            rows = self._filter_rows(rows, tag_filters, protocol_uuid)
            identities = tuple(row['epoch_uuid'] for row in rows)
        return identities,None

    def _remember_tree_catalog(self, key, result):
        cache = self._tree_catalog_cache
        cache.pop(key, None)
        cache[key] = result
        registered = getattr(self, '_registered_tree_cache', None)
        shared = registered[1] if registered else None
        def weight(entry):
            return 0 if entry is shared else len(entry[1]) * len(entry[0]['fields'])
        total = sum(weight(entry) for entry in cache.values())
        while len(cache) > TREE_CACHE_MAX_SCOPES or total > TREE_CACHE_VALUE_BUDGET:
            oldest = next((identity for identity in cache if identity != key), None)
            if oldest is None:
                break  # The currently requested single scope may exceed budget.
            total -= weight(cache.pop(oldest))
        return result

    def _tree_fields(self, protocol_uuid, filters=None):
        self._ready()
        protocol_uuid = _uuid(protocol_uuid) if protocol_uuid is not None else None
        filters = validate_filters(filters)
        cache = getattr(self, '_tree_catalog_cache', None)
        if cache is None:
            cache = self._tree_catalog_cache = {}
        binding = self.binding(protocol_uuid) if protocol_uuid else None
        scope = self.source_scope() if protocol_uuid is None else None
        scope_revision = scope['revision'] if scope else None
        shared = getattr(self, 'shared_annotations', None)
        uses_tags=shared and any(key in filters for key in ('tag', 'tagged', 'tag_predicate'))
        tag_generation=shared.generation_token() if uses_tags and hasattr(shared,'generation_token') else None
        tag_revision=tag_generation if tag_generation is not None else shared.snapshot()['revision'] if uses_tags else None
        key = (protocol_uuid, binding['version'] if binding else 0, scope_revision, tuple(sorted(filters.items())), tag_revision)
        if key in cache and 'metadata_predicate' not in filters:
            result = cache.pop(key)
            cache[key] = result  # Most recently used, without recomputation.
            return result
        if protocol_uuid is None and not filters and not scope['excluded_source_revisions']:
            result = self._registered_tree_fields()
        else:
            known = (self._tree_fields(protocol_uuid)[0]['fields'] if filters else
                     self._registered_tree_fields()[0]['fields'] if binding or protocol_uuid is None else None)
            rows = self._navigation_rows(protocol_uuid, filters)
            index = getattr(self, 'disk_index', None)
            if index:
                ids = [row['epoch_uuid'] for row in rows]
                result = index.catalog(ids=ids, known_fields=known), index.values(ids=ids)
            else:
                result = tree_catalog(rows, self.details, known, sources=self.sources)
        if tag_generation is not None and shared.generation_token()!=tag_generation:
            from disco.decisions.shared_tag_index import SharedTagsChanged
            raise SharedTagsChanged('Shared tags changed while loading this tree. Refresh and try again.')
        return result if 'metadata_predicate' in filters else self._remember_tree_catalog(key, result)

    def tree_fields(self, protocol_uuid, filters=None, *, splits=None):
        filters = self.validate_metadata_filters(filters, protocol_uuid)
        from disco.metadata.explore_queries import generation, StaleQuery
        context = {'protocol_uuid': protocol_uuid, 'filters': filters}
        before = generation(self, context) if 'metadata_predicate' in filters else None
        catalog, values = self._tree_fields(protocol_uuid, filters)
        if splits is not None:
            order = parse_splits(splits, {field['id'] for field in catalog['fields']})
            catalog, _ = materialize_combinations(catalog, values, order)
        if before is not None and before != generation(self, context):
            raise StaleQuery('Scoped annotations changed while loading fields; retry')
        return catalog

    def metadata_fields(self):
        """Registered field definitions for inspecting one epoch's metadata.

        The sealed index stores its complete catalog at publication, so this
        projection never materializes filtered epoch values or saved decisions.
        """
        self._ready()
        index=getattr(self,'disk_index',None)
        if index is not None:
            index._check()
            catalog=index.catalog()
        else:
            catalog=self._registered_tree_fields()[0]
        names=('id','label','category','path','components','grouping_role','grouping_priority','grouping_hint')
        return {'fields':[{key:copy.deepcopy(field[key]) for key in names if key in field}
            for field in catalog['fields']]}

    def _navigation_rows(self, protocol_uuid, filters=None):
        """Scope rows for navigation/explore readers, which never read curation.

        A replaced ``_tree_rows`` policy stays authoritative and is called with
        its original signature.
        """
        if getattr(self._tree_rows, '__func__', None) is WorkspaceService._tree_rows:
            return self._tree_rows(protocol_uuid, filters, curation=False)
        return self._tree_rows(protocol_uuid, filters)

    def _tree_rows(self, protocol_uuid, filters=None, *, curation=True):
        if protocol_uuid is not None:
            if curation or getattr(self.filtered_rows, '__func__', None) is not WorkspaceService.filtered_rows:
                return self.filtered_rows(protocol_uuid, filters)
            # Navigation/explore scopes never read curation state: borrow the
            # published rows of the cached member view (no recipe copy, no
            # whole-protocol curation read or per-member decoration).
            filters = validate_filters(filters)
            result = self.query_view(protocol_uuid)
            return self._filter_rows([self.rows[member['uuid']] for member in result['epochs']], filters, protocol_uuid)
        self._ready()
        filters = validate_filters(filters)
        scope = self.source_scope()
        if not filters:
            return list(self._eligible(scope)[0])
        active = set(scope['active_source_revisions'])
        return self._filter_rows([row for row in self.rows.values() if row['source_sha256'] in active], filters)

    def _eligible_total(self, scope):
        """Exact active-source cardinality without constructing ordered rows."""
        prepared = getattr(self, '_prepared_tag_publication', None)
        if (getattr(self._filter_rows, '__func__', None) is WorkspaceService._filter_rows
                and publication_serial(self) is not None):
            if not scope['excluded_source_revisions']:
                return len(self.rows)
            if prepared is not None and prepared.rows is self.rows and prepared.source_counts is not None:
                return sum(prepared.source_counts.get(source, 0) for source in scope['active_source_revisions'])
        return len(self._eligible(scope)[1])

    def _eligible(self, scope=None):
        """Active-source rows and IDs in tree order, kept per publication and source scope.

        Exactly the unfiltered `_tree_rows(None)` result. The tuple of IDs is also
        the proof object that a predicate scope is the whole eligible catalog.
        """
        scope = scope or self.source_scope()
        active = set(scope['active_source_revisions'])
        # A replaced filter policy keeps deciding unfiltered eligibility itself.
        if getattr(self._filter_rows, '__func__', None) is not WorkspaceService._filter_rows:
            rows = tuple(self._filter_rows([row for row in self.rows.values() if row['source_sha256'] in active], {}))
            ids = tuple(row['epoch_uuid'] for row in rows)
            return rows, ids, scope, frozenset(ids)
        publication = getattr(self, '_explore_publication', None)
        key = (publication, id(self.rows), len(self.rows), scope['revision'])
        cached = getattr(self, '_eligible_cache', None)
        if publication is not None and cached is not None and cached[0] == key:
            return cached[1]
        rows = tuple(sorted((row for row in self.rows.values() if row['source_sha256'] in active),
                            key=lambda row: (row['date'], row['start_time'], row['epoch_uuid'])))
        ids = tuple(row['epoch_uuid'] for row in rows)
        # A private atomic-key dict retains the identical membership snapshot
        # without a GC-traversed set table. Its read-only keys view supports the
        # same membership and set operations; no owner can mutate the backing
        # dict. Non-string custom identities retain their previous representation.
        universe = dict.fromkeys(ids).keys() if all(type(identity) is str for identity in ids) else frozenset(ids)
        if publication_serial(self) is not None:
            rows = _EligibleRows(ids, self.rows)
        value = (rows, ids, scope, universe)
        if publication is not None:
            self._eligible_cache = (key, value)
        return value

    def validate_tree_splits(self, protocol_uuid, splits):
        fields = self.tree_fields(protocol_uuid)['fields']
        return parse_splits(splits, {field['id'] for field in fields})

    def tree(self, protocol_uuid, filters=None, splits='date, cell, block'):
        filters = self.validate_metadata_filters(filters, protocol_uuid)
        from disco.metadata.explore_queries import generation, StaleQuery
        context = {'protocol_uuid': protocol_uuid, 'filters': filters}
        before = generation(self, context) if 'metadata_predicate' in filters else None
        rows = self._tree_rows(protocol_uuid, filters)
        catalog, values = self._tree_fields(protocol_uuid, filters)
        result = self._render_tree(rows, catalog, values, splits)
        if before is not None and before != generation(self, context):
            raise StaleQuery('Scoped annotations changed while loading the tree; retry')
        return result

    def predicate_fields(self):
        self._ready()
        scope = self.source_scope()
        cached = getattr(self, '_predicate_catalog_cache', None)
        index = getattr(self, 'disk_index', None)
        if index:
            if cached is None or cached[0] != scope['revision']:
                registered = index.predicate_catalog()
                ids = None if not scope['excluded_source_revisions'] else [row['epoch_uuid'] for row in self._tree_rows(None)]
                data = index.predicate_catalog(ids=ids)
                types = {field['id']: field['types'] for field in registered['fields']}
                data['fields'] = [field for field in data['fields'] if not field['id'].startswith('joint/')]
                for field in data['fields']:
                    field['active_types'], field['types'], field['types_scope'] = field['types'], types[field['id']], 'registered_sources'
                cached = self._predicate_catalog_cache = (scope['revision'], data)
            return self._with_annotation_fields({**cached[1], 'source_scope': scope, 'total_catalog': len(self.rows)})
        if cached is None or cached[0] != scope['revision']:
            active = self._tree_fields(None)
            registered = self._registered_tree_fields()
            registered_catalog, registered_values = predicate_scope(*registered)
            if getattr(self, '_registered_predicate_cache', None) is None:
                self._registered_predicate_cache = predicate_catalog(registered_catalog, registered_values)
            schema = {field['id']: field for field in self._registered_predicate_cache['fields']}
            if active is registered:
                data = copy.deepcopy(self._registered_predicate_cache)
            else:
                catalog, values = predicate_scope(*active)
                data = predicate_catalog(catalog, values)
            for field in data['fields']:
                field['active_types'] = field['types']
                field['types'] = schema[field['id']]['types']
                field['types_scope'] = 'registered_sources'
            cached = self._predicate_catalog_cache = (scope['revision'], data)
        return self._with_annotation_fields({**cached[1], 'source_scope': scope, 'total_catalog': len(self.rows)})

    def explore_field_registry(self):
        from disco.metadata.explore_queries import field_registry
        return field_registry(self)

    def explore_page(self, predicate, **options):
        with elapsed("workspace_service", "explore_page"):
            from disco.metadata.explore_queries import explore_page
            return explore_page(self, predicate, **options)

    def explore_preview(self, predicate, splits='date,protocol,cell', *, include_tree=True, include_catalog_summary=True,
                        include_membership=True):
        with elapsed("workspace_service", "explore_preview"):
            if type(include_catalog_summary) is not bool or (include_tree and not include_catalog_summary):
                raise ValueError('A rendered tree requires catalog summaries; include_catalog_summary must be boolean')
            if not (include_tree or include_catalog_summary or include_membership):
                counted = self._counted_preview(predicate, splits)
                if counted is not None:
                    return counted
            scope = self.source_scope()
            self._ready()
            eligible = self._eligible(scope)[1]
            validated, identities, annotation_scope = self.match_predicate(predicate)
            index = getattr(self, 'disk_index', None)
            if not include_catalog_summary:
                # Search-result navigation needs field identities, exact frozen
                # membership and a revision, not every field's scoped statistics.
                # Never label global counts or suggestions as matched-scope data.
                registered = index.catalog() if index else self._registered_tree_fields()[0]
                fields = [{key: field[key] for key in ('id', 'label', 'category', 'path', 'components') if key in field}
                          for field in registered['fields']]
                definitions = {field['id']: field for field in fields}
                order = parse_splits(splits, definitions)
                from disco.navigation.tree import joint_definition
                fields.extend(joint_definition(field, definitions) for field in order if field not in definitions)
                rows = [self.rows[key] for key in identities]
                scoped_catalog = {'fields': fields, 'total': len(rows), 'summary_available': False}
                scoped_values = None
                total_source = len(eligible)
            elif index:
                rows = [self.rows[key] for key in identities]
                scoped_catalog = index.catalog(ids=identities, known_fields=index.catalog()['fields'])
                scoped_values = index.values(ids=identities)
                total_source = len(eligible)
            else:
                catalog, values = self._tree_fields(None)
                rows = [self.rows[key] for key in identities]
                scoped_catalog, scoped_values = tree_catalog(rows, self.details, catalog['fields'], sources=self.sources)
                total_source = len(values)
            order = parse_splits(splits, {field['id'] for field in scoped_catalog['fields']})
            if include_catalog_summary:
                scoped_catalog, scoped_values = materialize_combinations(scoped_catalog, scoped_values, order)
            tree = self._render_tree(rows, scoped_catalog, scoped_values, splits) if include_tree else {
                'count': len(rows), 'split_order': order}
            from disco.navigation.tree_pages import selection_revision
            return {'predicate': validated, 'splits': splits, 'tree': tree, 'catalog': scoped_catalog,
                    **({'catalog_summary': False} if not include_catalog_summary else {}),
                    'tree_revision': selection_revision(self, None, validated, {}, order, rows, annotation_scope=annotation_scope),
                    'total_source': total_source, 'total_catalog': len(self.rows), 'matched_count': len(rows),
                    'source_scope': scope, 'source_revisions': scope['active_source_revisions'],
                    'metadata_fingerprint_version': 2,
                    **({'annotation_scope': annotation_scope} if annotation_scope else {}),
                    'membership': [{'uuid': key, 'metadata_hash': self._fingerprints[key]} for key in sorted(identities)]}

    def _counted_preview(self, predicate, splits, *, defer_counts=False):
        """Summary-only preview counted on the typed index, or None.

        No IDs are collected and no membership is hashed: the count is one
        typed COUNT over the active sources, and the revision is the frozen
        publication identity (see tree_pages.predicate_publication). Results
        that freeze membership (run, save, export) keep the exact path.
        """
        from disco.navigation.tag_predicates import referenced_fields
        from disco.navigation.tree_pages import predicate_publication, selection_revision
        from disco.metadata.explore_queries import typed_reader
        if (referenced_fields(predicate) or getattr(self, 'typed_index', None) is None
                or predicate_publication(self) is None):
            return None
        self._ready()
        scope = self.source_scope()
        # With no excluded source every typed epoch is eligible: count the whole
        # typed table instead of joining each epoch to its source.
        sources = {'sources': list(scope['active_source_revisions'])} if scope['excluded_source_revisions'] else None
        serial = publication_serial(self)
        with typed_reader(self) as reader:
            validated = reader._validate(predicate)
            matched = reader.single_field_count(validated) if sources is None else None
            if matched is None and not defer_counts:
                matched = reader.count(validated, sources)
            cached = getattr(self, '_eligible_count', None)
            key = (serial, scope['revision'])
            if cached is None or cached[0] != key:
                # Without an excluded source every published epoch is eligible.
                cached = self._eligible_count = (key, len(self.rows) if sources is None else reader.count(None, sources))
        registered = self.disk_index.catalog()
        fields = [{key: field[key] for key in ('id', 'label', 'category', 'path', 'components') if key in field}
                  for field in registered['fields']]
        definitions = {field['id']: field for field in fields}
        order = parse_splits(splits, definitions)
        from disco.navigation.tree import joint_definition
        fields.extend(joint_definition(field, definitions) for field in order if field not in definitions)
        if publication_serial(self) != serial:
            return None
        return {'predicate': validated, 'splits': splits, 'tree': {'count': matched, 'split_order': order},
                'catalog': {'fields': fields, 'total': matched, 'summary_available': False}, 'catalog_summary': False,
                'tree_revision': selection_revision(self, None, validated, {}, order, None),
                'total_source': cached[1], 'total_catalog': len(self.rows), 'matched_count': matched,
                'source_scope': scope, 'source_revisions': scope['active_source_revisions'],
                'metadata_fingerprint_version': 2}

    def _tag_result(self, predicate, splits):
        """Counted result of a predicate with annotation leaves, or None.

        The match comes from the generation's tag states (TagPredicates over the
        cached eligible universe); its tree revision binds the annotation
        evidence revision and the frozen publication. Per revision the matches
        are kept once in inspection chronology with their cell list, so pages
        are slices and counts are sizes. Returns a dict with the preview fields,
        `ids` (chronology order) and `cells`.
        """
        from disco.navigation.tag_predicates import referenced_fields
        from disco.navigation.tree_pages import predicate_publication, selection_revision
        if (not referenced_fields(predicate) or predicate_publication(self) is None
                or getattr(self._filter_rows, '__func__', None) is not WorkspaceService._filter_rows):
            return None
        self._ready()
        serial = publication_serial(self)
        scope = self.source_scope()
        # A repeated read of the same query is answered from the last result
        # while every tag scope it reads, the publication and the source scope
        # are unchanged (the tag-state witness; None always recomputes).
        from disco.navigation.tag_predicates import TagPredicates
        from disco.workbench.recipes import checksum
        witness = TagPredicates(self)._witness(referenced_fields(predicate))
        fast_key = (checksum(predicate), splits, serial, scope['revision'], witness) if witness is not None else None
        fast = getattr(self, '_tag_result_fast', None)
        if fast is None:
            fast = self._tag_result_fast = {}
        if fast_key is not None and fast_key in fast:
            fast[fast_key] = fast.pop(fast_key)
            return fast[fast_key]
        validated, identities, annotation_scope = self.match_predicate(predicate)
        registered = self.disk_index.catalog()
        fields = [{key: field[key] for key in ('id', 'label', 'category', 'path', 'components') if key in field}
                  for field in registered['fields']]
        definitions = {field['id']: field for field in fields}
        order = parse_splits(splits, definitions)
        from disco.navigation.tree import joint_definition
        fields.extend(joint_definition(field, definitions) for field in order if field not in definitions)
        revision = selection_revision(self, None, validated, {}, order, None, annotation_scope=annotation_scope)
        memo = getattr(self, '_tag_result_memo', None)
        if memo is None:
            memo = self._tag_result_memo = {}
        entry = memo.pop(revision, None)
        if entry is None:
            rows = self.rows
            ids = sorted(identities, key=lambda key: (rows[key]['date'], rows[key]['start_time'][11:], key))
            cells = {}
            for key in ids:
                cell = rows[key]['cell_uuid']
                found = cells.get(cell)
                cells[cell] = (found[0] + 1, found[1]) if found else (1, key)
            entry = {'ids': ids, 'cells': [(cell, amount, first) for cell, (amount, first) in cells.items()], 'positions': None}
        memo[revision] = entry
        while len(memo) > 8:
            memo.pop(next(iter(memo)))
        if publication_serial(self) != serial:
            return None
        matched = len(entry['ids'])
        result = {'preview': {'predicate': validated, 'splits': splits, 'tree': {'count': matched, 'split_order': order},
                            'catalog': {'fields': fields, 'total': matched, 'summary_available': False}, 'catalog_summary': False,
                            'tree_revision': revision, 'total_source': self._eligible_total(scope),
                            'total_catalog': len(self.rows), 'matched_count': matched, 'source_scope': scope,
                            'source_revisions': scope['active_source_revisions'], 'metadata_fingerprint_version': 2,
                            **({'annotation_scope': annotation_scope} if annotation_scope else {})},
                'entry': entry, 'revision': revision}
        if fast_key is not None and TagPredicates(self)._witness(referenced_fields(predicate)) == witness:
            fast[fast_key] = result
            while len(fast) > 8:
                fast.pop(next(iter(fast)))
        return result

    @staticmethod
    def _mixed_predicate(predicate):
        """True when a predicate has both annotation leaves and recorded-metadata leaves."""
        tags = metadata = False
        pending = [predicate]
        while pending:
            node = pending.pop()
            if 'field' in node:
                if node['field'].startswith(('annotations/', 'curation/')):
                    tags = True
                else:
                    metadata = True
            pending.extend(node.get('all', []) + node.get('any', []) + ([node['not']] if 'not' in node else []))
        return tags and metadata

    def _chronology_ids(self, scope):
        """Eligible IDs in inspection chronology, kept per publication and source scope."""
        key = (publication_serial(self), scope['revision'])
        cached = getattr(self, '_chronology_cache', None)
        if cached is not None and cached[0] == key and key[0] is not None:
            return cached[1]
        rows = self.rows
        ids = tuple(sorted(self._eligible(scope)[1], key=lambda item: (rows[item]['date'], rows[item]['start_time'][11:], item)))
        self._chronology_cache = (key, ids)
        return ids

    def _mixed_context(self, predicate, splits):
        """(validated, revision, scope, order) for a tag-plus-metadata predicate, without matching."""
        from disco.navigation.tag_predicates import TagPredicates
        from disco.navigation.tree_pages import predicate_publication, selection_revision
        if (not self._mixed_predicate(predicate) or predicate_publication(self) is None
                or getattr(self._filter_rows, '__func__', None) is not WorkspaceService._filter_rows
                or getattr(self, 'typed_index', None) is None):
            return None
        self._ready()
        scope = self.source_scope()
        # Matching no epochs validates the whole AST and yields the generation's
        # annotation evidence, exactly as a full match would.
        validated, _, annotation_scope = TagPredicates(self).match(predicate, [])
        definitions = {field['id']: field for field in self.disk_index.catalog()['fields']}
        order = parse_splits(splits, definitions)
        revision = selection_revision(self, None, validated, {}, order, None, annotation_scope=annotation_scope)
        return validated, revision, scope, order, annotation_scope

    def _mixed_counts(self, predicate, validated, revision, scope):
        """Exact total and cell list of a tag-plus-metadata result from a counts job, or pending."""
        from disco.workbench.recipes import checksum
        jobs = getattr(self, '_summary_jobs', None)
        memo = getattr(self, '_result_counts_memo', None)
        if memo is None:
            memo = self._result_counts_memo = {}
        key = (revision, checksum(validated))
        entry = memo.get(key)
        status, result = jobs.job_result(entry['request_id']) if entry else ('missing', None)
        if status == 'ready' and 'cells' in entry['holder']:
            return {'total': result['matched_count'], 'cells': entry['holder']['cells'],
                    'job': {'status': 'ready', 'request_id': entry['request_id']}}
        if status != 'pending':
            holder = {}

            def compute(cancelled, predicate=predicate, holder=holder):
                from disco.navigation.tag_predicates import TagPredicates
                # Capture live annotation inputs only. Retaining the typed owner
                # pins its native/derived leases; rows and tag entries are frozen.
                # SummaryJobs fences this capture/calculation before and after.
                with jobs.db_lock:
                    rows, owner = self.rows, self.typed_index
                    matcher = TagPredicates(self).snapshot_matcher(validated, rows, scope['active_source_revisions'])
                    if matcher is None:
                        # Custom/legacy time stores retain their canonical reader.
                        _, identities, _ = self.match_predicate(predicate)
                if matcher is not None:
                    with owner.clone() as reader:
                        reader.set_cancel_callback(cancelled)
                        identities = matcher(reader, cancelled)
                if cancelled():
                    raise RuntimeError('Predicate count cancelled')
                ordered = sorted(identities, key=lambda item: (rows[item]['date'], rows[item]['start_time'][11:], item))
                cells = {}
                for index, item in enumerate(ordered):
                    if index % 2048 == 0 and cancelled():
                        raise RuntimeError('Predicate count cancelled')
                    cell = rows[item]['cell_uuid']
                    found = cells.get(cell)
                    cells[cell] = (found[0] + 1, found[1]) if found else (1, item)
                holder['cells'] = [(cell, amount, first) for cell, (amount, first) in cells.items()]
                return {'matched_count': len(ordered), 'cell_count': len(cells)}
            context = {'predicate': validated, 'scope': {}, 'protocol_uuid': None, 'filters': {}}
            entry = memo[key] = {'request_id': jobs.submit_counts(context, compute), 'holder': holder}
            while len(memo) > 32:
                memo.pop(next(iter(memo)))
        return {'total': None, 'cells': None, 'job': {'status': 'pending', 'request_id': entry['request_id']}}

    def _mixed_epoch_page(self, predicate, splits, expected_revision, offset, limit, anchor_uuid, cell_uuid, include_cells):
        """First and later pages of a tag-plus-metadata predicate without matching every epoch.

        Walks the eligible inspection chronology in bounded chunks, matching each
        chunk with the canonical matcher (tag leaves from the tag states, metadata
        leaves from the typed index over the chunk), until the page is full.
        Each page boundary's chronology position is kept, so later pages resume
        there. Totals and the cell list come from a counts job (pending first).
        """
        from disco.navigation.tag_predicates import TagPredicates
        from disco.workbench.recipes import checksum
        context = self._mixed_context(predicate, splits)
        if context is None or getattr(self, '_summary_jobs', None) is None:
            return None
        validated, revision, scope, order, _ = context
        if revision != expected_revision:
            return {'stale': True, 'revision': revision}
        serial = publication_serial(self)
        counts = self._mixed_counts(predicate, validated, revision, scope)
        cells = counts['cells']
        active = frozenset(scope['active_source_revisions'])
        # Inspection ranks are already sealed in the typed index. Seek bounded
        # windows rather than constructing/sorting a whole-project UUID tuple.
        # A direct cell scope restricts work to that cell even while counts run.
        query_scope = {'cell': cell_uuid} if cell_uuid is not None else None
        memo = getattr(self, '_mixed_page_memo', None)
        if memo is None:
            memo = self._mixed_page_memo = {}
        key = (revision, checksum(validated), cell_uuid)
        positions = memo.pop(key, None) or {0: 0}
        memo[key] = positions
        while len(memo) > 32:
            memo.pop(next(iter(memo)))
        matcher = TagPredicates(self)

        def matches(start, wanted, stop=None):
            """Matches after a sealed chronology rank: [(UUID, rank)]."""
            from disco.metadata.explore_queries import typed_reader
            if not active:
                return []
            chunk, position, out = 256, start, []
            with typed_reader(self) as reader:
                while len(out) < wanted:
                    window = reader.chronology_page(scope=query_scope, after_rank=position, limit=chunk)
                    if not window:
                        break
                    # Filter source eligibility inside the bounded window; an
                    # all-source SQL membership subquery would scan the project.
                    eligible = [item for item, _ in window if self.rows[item]['source_sha256'] in active]
                    matched = set(matcher.match(predicate, eligible)[1])
                    for item, rank in window:
                        if item in matched:
                            out.append((item, rank))
                            if len(out) >= wanted or (stop is not None and item == stop):
                                break
                    if stop is not None and out and out[-1][0] == stop:
                        break
                    position = window[-1][1]
                    chunk = min(chunk * 2, 8192)
            return out
        anchor_index = None
        if anchor_uuid is not None:
            walked = matches(0, len(self.rows), stop=anchor_uuid)
            if not walked or walked[-1][0] != anchor_uuid:
                raise ValueError('Epoch is outside this predicate')
            anchor_index = len(walked) - 1
            offset = anchor_index // limit * limit
        start = positions.get(offset)
        skip = 0
        if start is None:
            start, skip = 0, offset
        window = matches(start, skip + limit + 1)[skip:]
        more = len(window) > limit
        window = window[:limit]
        if window:
            positions[offset + len(window)] = window[-1][1]
        if publication_serial(self) != serial:
            return None
        total = counts['total']
        if cell_uuid is not None:
            total = None if cells is None else next((amount for cell, amount, _ in cells if cell == cell_uuid), 0)
        listed = None
        if include_cells and cells is not None:
            listed = []
            for cell, amount, first in cells:
                row = self.rows[first]
                listed.append({'cell_uuid': cell, 'label': row['cell_label'], 'date': row['date'],
                               'cell_type': row.get('cell_type'), 'epochs': amount})
        return {'rows': [self.rows[item] for item, _ in window], 'total': total, 'has_more': more, 'offset': offset,
                'anchor_index': anchor_index, 'cells': listed, 'cells_pending': include_cells and cells is None,
                'counts': counts['job'], 'revision': revision}

    def _tag_epoch_page(self, predicate, splits, expected_revision, offset, limit, anchor_uuid, cell_uuid, include_cells):
        if self._mixed_predicate(predicate):
            return self._mixed_epoch_page(predicate, splits, expected_revision, offset, limit, anchor_uuid, cell_uuid, include_cells)
        result = self._tag_result(predicate, splits)
        if result is None:
            return None
        if result['revision'] != expected_revision:
            return {'stale': True, 'revision': result['revision']}
        entry = result['entry']
        ids = entry['ids']
        if cell_uuid is not None:
            ids = entry.setdefault('by_cell', {}).get(cell_uuid)
            if ids is None:
                ids = entry['by_cell'][cell_uuid] = [key for key in entry['ids'] if self.rows[key]['cell_uuid'] == cell_uuid]
        anchor_index = None
        if anchor_uuid is not None:
            positions = {key: index for index, key in enumerate(ids)}
            anchor_index = positions.get(anchor_uuid)
            if anchor_index is None:
                raise ValueError('Epoch is outside this predicate')
            offset = anchor_index // limit * limit
        listed = None
        if include_cells:
            listed = []
            for cell, amount, first in entry['cells']:
                row = self.rows[first]
                listed.append({'cell_uuid': cell, 'label': row['cell_label'], 'date': row['date'],
                               'cell_type': row.get('cell_type'), 'epochs': amount})
        window = ids[offset:offset + limit]
        return {'rows': [self.rows[key] for key in window], 'total': len(ids), 'has_more': offset + limit < len(ids),
                'offset': offset, 'anchor_index': anchor_index, 'cells': listed, 'cells_pending': False,
                'counts': None, 'revision': result['revision']}

    def _typed_query_context(self, predicate, splits):
        """(validated, typed scope, order, revision) for a counted typed read, or None."""
        from disco.navigation.tag_predicates import referenced_fields
        from disco.navigation.tree_pages import predicate_publication, selection_revision
        if (referenced_fields(predicate) or getattr(self, 'typed_index', None) is None
                or predicate_publication(self) is None):
            return None
        scope = self.source_scope()
        sources = {'sources': list(scope['active_source_revisions'])} if scope['excluded_source_revisions'] else None
        definitions = {field['id']: field for field in self.disk_index.catalog()['fields']}
        order = parse_splits(splits, definitions)
        return scope, sources, order

    def _result_counts(self, reader, validated, sources, revision):
        """Exact total and ordered cell list of a query result, or a pending counts job.

        A single-field predicate (no excluded source) is answered from the sealed
        aggregates at once. Anything else is counted once per (revision,
        predicate) by a server-owned job on the summary worker, with the same
        generation fence; until it is ready the counts are pending.
        Returns {'total', 'cells', 'job'}: total/cells are None while pending.
        """
        from disco.workbench.recipes import checksum
        memo = getattr(self, '_result_counts_memo', None)
        if memo is None:
            memo = self._result_counts_memo = {}
        key = (revision, checksum(validated))
        entry = memo.get(key)
        if entry is not None and 'aggregate' in entry:
            return entry['aggregate']
        cells = reader.single_field_cells(validated) if sources is None else None
        if cells is not None:
            result = {'total': sum(amount for _, amount, _ in cells), 'cells': cells, 'job': None}
            memo[key] = {'aggregate': result}
            while len(memo) > 32:
                memo.pop(next(iter(memo)))
            return result
        jobs = getattr(self, '_summary_jobs', None)
        if jobs is None:
            return {'total': reader.count(validated, sources), 'cells': reader.chronology_cells(validated, sources), 'job': None}
        status, result = jobs.job_result(entry['request_id']) if entry else ('missing', None)
        if status == 'ready' and 'cells' in entry['holder']:
            return {'total': result['matched_count'], 'cells': entry['holder']['cells'],
                    'job': {'status': 'ready', 'request_id': entry['request_id']}}
        if status != 'pending':
            from disco.metadata.explore_queries import typed_reader
            holder = {}

            def compute(cancelled, validated=validated, sources=sources, holder=holder):
                with typed_reader(self) as counter:
                    total = counter.count(validated, sources)
                    counted = counter.chronology_cells(validated, sources)
                holder['cells'] = counted
                return {'matched_count': total, 'cell_count': len(counted)}
            context = {'predicate': validated, 'scope': {}, 'protocol_uuid': None, 'filters': {}}
            entry = memo[key] = {'request_id': jobs.submit_counts(context, compute), 'holder': holder}
            while len(memo) > 32:
                memo.pop(next(iter(memo)))
        return {'total': None, 'cells': None, 'job': {'status': 'pending', 'request_id': entry['request_id']}}

    def counted_epoch_page(self, predicate, splits, expected_revision, *, offset=0, limit=60, anchor_uuid=None,
                           cell_uuid=None, include_cells=False):
        """One inspection page of a predicate's matches from the typed index, or None.

        Same rows, order (date, start-time of day, UUID), totals, anchor and
        cell list as the exact scope reader, without listing every match.
        Single-field totals and cell lists come from sealed aggregates; other
        predicates' totals and cell lists come from a counts job and are
        reported pending (None) until it is ready. Pages are keyset seeks from
        the previous page's last inspection rank. None means use the exact path.
        """
        from disco.metadata.explore_queries import typed_reader
        from disco.navigation.tree_pages import selection_revision
        from disco.workbench.recipes import checksum
        self._ready()
        context = self._typed_query_context(predicate, splits)
        if context is None:
            return self._tag_epoch_page(predicate, splits, expected_revision, offset, limit, anchor_uuid, cell_uuid, include_cells)
        scope, sources, order = context
        serial = publication_serial(self)
        with typed_reader(self) as reader:
            validated = reader._validate(predicate)
            revision = selection_revision(self, None, validated, {}, order, None)
            if revision != expected_revision:
                return {'stale': True, 'revision': revision}
            narrowed = {**(sources or {}), 'cell': cell_uuid} if cell_uuid is not None else sources
            counts = self._result_counts(reader, validated, sources, revision)
            cells = counts['cells']
            if cell_uuid is None:
                total = counts['total']
            else:
                total = None if cells is None else next((amount for cell, amount, _ in cells if cell == cell_uuid), 0)
            memo = getattr(self, '_epoch_page_memo', None)
            if memo is None:
                memo = self._epoch_page_memo = {}
            key = (revision, checksum(validated), cell_uuid)
            ranks = memo.pop(key, None) or {0: 0}
            memo[key] = ranks
            while len(memo) > 32:
                memo.pop(next(iter(memo)))
            anchor_index = None
            if anchor_uuid is not None:
                anchor_index = reader.chronology_position(anchor_uuid, validated, narrowed)
                if anchor_index is None:
                    raise ValueError('Epoch is outside this predicate')
                offset = anchor_index // limit * limit
            # Dense results walk the chronology index; sparse ones gather their
            # matches first. Either way the window seeks from a known rank.
            dense = total is None or total * 20 >= len(self.rows)
            window = reader.chronology_page(validated, narrowed, offset, limit + 1, after_rank=ranks.get(offset), local=dense)
            more = len(window) > limit
            window = window[:limit]
            if window:
                ranks[offset + len(window)] = window[-1][1]
                while len(ranks) > 4096:
                    ranks.pop(next(iter(ranks)))
        if publication_serial(self) != serial:
            return None
        listed = None
        if include_cells and cells is not None:
            listed = []
            for cell, amount, first in cells:
                row = self.rows[first]
                listed.append({'cell_uuid': cell, 'label': row['cell_label'], 'date': row['date'],
                               'cell_type': row.get('cell_type'), 'epochs': amount})
        return {'rows': [self.rows[key] for key, _ in window], 'total': total, 'has_more': more, 'offset': offset,
                'anchor_index': anchor_index, 'cells': listed, 'cells_pending': include_cells and cells is None,
                'counts': counts['job'], 'revision': revision}

    def run_summary(self, predicate, splits):
        """Counted run result, or None for the exact path.

        Single-field predicates carry their exact count and distinct-cell count
        at once. Other predicates return matched_count/cell_count None with a
        pending counts job (`counts`); the job's result carries both.
        """
        mixed = self._mixed_context(predicate, splits) if self._mixed_predicate(predicate) else None
        if mixed is not None and getattr(self, '_summary_jobs', None) is not None:
            # Tag plus metadata: answer at once; exact counts follow from a job.
            validated, revision, scope, order, annotation_scope = mixed
            counts = self._mixed_counts(predicate, validated, revision, scope)
            registered = self.disk_index.catalog()
            fields = [{key: field[key] for key in ('id', 'label', 'category', 'path', 'components') if key in field}
                      for field in registered['fields']]
            definitions = {field['id']: field for field in fields}
            from disco.navigation.tree import joint_definition
            fields.extend(joint_definition(field, definitions) for field in order if field not in definitions)
            total = counts['total']
            preview = {'predicate': validated, 'splits': splits, 'tree': {'count': total, 'split_order': order},
                       'catalog': {'fields': fields, 'total': total, 'summary_available': False}, 'catalog_summary': False,
                       'tree_revision': revision, 'total_source': self._eligible_total(scope),
                       'total_catalog': len(self.rows), 'matched_count': total, 'source_scope': scope,
                       'source_revisions': scope['active_source_revisions'], 'metadata_fingerprint_version': 2,
                       **({'annotation_scope': annotation_scope} if annotation_scope else {}),
                       'cell_count': None if counts['cells'] is None else len(counts['cells'])}
            if counts['job'] is not None:
                preview['counts'] = counts['job']
            return preview
        tagged = self._tag_result(predicate, splits)
        if tagged is not None:
            return {**tagged['preview'], 'cell_count': len(tagged['entry']['cells'])}
        preview = self._counted_preview(predicate, splits, defer_counts=True)
        if preview is None:
            return None
        from disco.metadata.explore_queries import typed_reader
        serial = publication_serial(self)
        _, sources, _ = self._typed_query_context(predicate, splits)
        with typed_reader(self) as reader:
            validated = reader._validate(predicate)
            counts = self._result_counts(reader, validated, sources, preview['tree_revision'])
        preview['matched_count'] = preview['tree']['count'] = preview['catalog']['total'] = counts['total']
        preview['cell_count'] = None if counts['cells'] is None else len(counts['cells'])
        if counts['job'] is not None:
            preview['counts'] = counts['job']
        return preview if publication_serial(self) == serial else None

    def _render_tree(self, rows, catalog, values, splits):
        definitions = {field['id']: field for field in catalog['fields']}
        order = parse_splits(splits, definitions)
        catalog, values = materialize_combinations(catalog, values, order)
        definitions = {field['id']: field for field in catalog['fields']}
        result = build_tree(rows, splits, values, definitions)
        levels = [{'field': field, 'label': definitions[field]['label'], 'groups': 0,
                   'missing_epochs': 0, **({'components': definitions[field]['components']} if 'components' in definitions[field] else {})} for field in order]
        labels = {}
        block_times = {}
        cell_types = {}
        for row in rows:
            cell_date = getattr(self, 'cells', {}).get(row['cell_uuid'], {}).get('date') or row['date']
            labels[row['cell_uuid']] = f"{cell_date} · {row['cell_label']}"
            cell_types[row['cell_uuid']] = row.get('cell_type')
            labels[row['group_uuid']] = row['group_label'] or 'Unlabeled group'
            block_time = row.get('block_start_time')
            block_times[row['block_uuid']] = block_time
            labels[row['block_uuid']] = f"Block · {block_time}" if block_time else 'Block · time not recorded'
        def display_component(field, part):
            value = part.get('value')
            if part['present'] and value is not None:
                if field in {'cell','group','block'}:
                    return labels.get(value,str(value))
                if field in {'date','block time','cell type','group label'}:
                    return str(value)
            return component_display(field,value,not part['present'])

        def annotate(node, depth=0, parent_field=None):
            if 'value' in node:
                value = node['value']
                if parent_field and definitions[parent_field].get('components'):
                    components = definitions[parent_field]['components']
                    node['components'] = [{'field':field, 'label':definitions[field]['label'],
                        'value':part.get('value'), 'missing':not part['present'],
                        'display_value':display_component(field,part)}
                        for field,part in zip(components,value)]
                    node['has_missing_components'] = any(part['missing'] for part in node['components'])
                    node['label'] = ' · '.join(part['label'] + ': ' + part['display_value'] for part in node['components'])
                elif node.get('missing'):
                    node['label'] = 'Not recorded'
                elif parent_field in {'cell', 'group', 'block'}:
                    node['label'] = labels.get(value, value)
                elif catalog.get('protocol_family') == 'history-noise' and parent_field == 'parameters/isControl' and type(value) in (int, float) and value in (0, 1):
                    node['label'] = '1 · Target-only control' if value == 1 else '0 · History sequence'
                elif catalog.get('protocol_family') == 'history-noise' and parent_field in {'parameters/history1', 'parameters/history2', 'parameters/target'} and isinstance(value, list) and len(value) == 2 and all(type(part) in (int, float) for part in value):
                    node['label'] = f'Mean {value_label(value[0])} · SD {value_label(value[1])}'
                elif parent_field == 'protocol' and isinstance(value, str):
                    # Keep the original class identifier as value; the visible
                    # label need not expose its Python/Java package namespace.
                    node['label'] = field_label(value.rsplit('.', 1)[-1]).replace('cur inject', 'current injection')
                elif parent_field in {'date', 'block time', 'cell type', 'group label', 'protocol'}:
                    node['label'] = str(value) if value is not None else 'Not recorded'
                else:
                    node['label'] = 'null (recorded)' if value is None else value_label(value)
                if parent_field == 'cell' and not node.get('missing'):
                    node['cell_type'] = cell_types.get(value)
                if parent_field == 'block' and value in block_times:
                    node['start_time'] = block_times[node['value']]
            if 'field' in node:
                node['field_label'] = definitions[node['field']]['label']
                levels[depth]['groups'] += len(node.get('children', []))
                levels[depth]['missing_epochs'] += sum(child['count'] for child in node.get('children', []) if child.get('missing') or (definitions[node['field']].get('components') and any(not part['present'] for part in child['value'])))
            for child in node.get('children', []):
                annotate(child, depth + 1, node.get('field'))
            if node.get('field') == 'block':
                node['children'].sort(key=lambda child: (
                    _date(child['start_time']) + child['start_time'][11:] if child.get('start_time') else '',
                    str(child.get('value'))))
            if 'epoch_uuids' in node:
                identities = sorted(node['epoch_uuids'], key=lambda key: (
                    self.rows[key]['date'], self.rows[key]['start_time'][11:], key))
                node['epoch_uuids'] = identities
                node['epochs'] = [{'epoch_uuid': key,
                    'label': f"Epoch {self.rows[key]['epoch_number']} · {self.rows[key]['start_time'][11:]}",
                    'start_time': self.rows[key]['start_time'],
                    'cell_uuid': self.rows[key]['cell_uuid'], 'cell_label': self.rows[key]['cell_label'],
                    'date': self.rows[key]['date'], 'block_uuid': self.rows[key]['block_uuid'],
                    'epoch_number': self.rows[key]['epoch_number']} for key in identities]
        annotate(result)
        result['levels'] = levels
        result['split_order'] = order
        return result

    def epoch(self, epoch_uuid, protocol_uuid=None):
        with elapsed("workspace_service", "epoch"):
            self._ready()
            identity = _uuid(epoch_uuid)
            if protocol_uuid and identity not in {m['uuid'] for m in self.query_view(protocol_uuid)['epochs']}:
                raise ValueError('Epoch is outside this protocol query')
            row = self.rows[identity]
            manifest = self.manifests[row['source_sha256']]
            if getattr(self._curation, '__func__', None) is _CANONICAL_CURATION_READ:
                provider = self.curation_provider
                curation = (provider(protocol_uuid, {identity: self._fingerprints[identity]})
                            if protocol_uuid and provider else {})
            else:
                curation = self._curation(protocol_uuid)
            return {**self._decorate(row, curation), **self.details[identity],
                    'source_filename': Path(manifest['source_path']).name,
                    'source_reference': {'sha256': row['source_sha256'], 'path': manifest['source_path']}}

    def capture_trace_read(self, epoch_uuid, stream_uuid, start=0, count=20000):
        """Capture a detached read plan under the caller's shared DB lock.

        The opaque parent witness must stay with this service; only plan goes to
        a worker. No SQL/native/session object is serialized into the plan.
        """
        with elapsed("workspace_service", "capture_trace_read"):
            self._ready()
            row = self.rows[_uuid(epoch_uuid)]
            stream = next((item for item in row['streams'] if item['uuid'] == _uuid(stream_uuid)), None)
            if not stream or stream['kind'] != 'responses':
                raise ValueError('Choose a recorded response stream belonging to this epoch')
            bounded_window(start, count, stream['sample_count'])
            manifest = self.manifests[row['source_sha256']]
            path, signature = self._verified_source(manifest)
            plan = {'path': str(path), 'signature': signature,
                    'row': {key: row[key] for key in ('epoch_uuid', 'source_sha256')},
                    'stream': copy.deepcopy(stream), 'start': start, 'count': count}
            witness = {'service': self, 'project': self.project['project_uuid'],
                       'generation': getattr(self, '_explore_publication', None),
                       'readiness': getattr(self, '_metadata_readiness', None),
                       'rows': self.rows, 'manifests': self.manifests,
                       'row': checksum(row), 'manifest': checksum(manifest),
                       'plan': copy.deepcopy(plan)}
            return plan, witness

    def validate_trace_read(self, witness):
        """Fence a completed detached read before publication, under DB lock."""
        with elapsed("workspace_service", "validate_trace_read"):
            self._ready()
            plan = witness['plan']
            if (witness['service'] is not self or self.project['project_uuid'] != witness['project'] or
                    getattr(self, '_explore_publication', None) != witness['generation'] or
                    getattr(self, '_metadata_readiness', None) is not witness['readiness'] or
                    self.rows is not witness['rows'] or self.manifests is not witness['manifests']):
                raise ValueError('Trace workspace generation changed; select the window again')
            row = self.rows.get(plan['row']['epoch_uuid'])
            manifest = self.manifests.get(plan['row']['source_sha256'])
            if row is None or manifest is None or checksum(row) != witness['row'] or checksum(manifest) != witness['manifest']:
                raise ValueError('Trace source authority changed while reading')
            if self._input_signature(plan['path']) != tuple(plan['signature']):
                raise ValueError('Source recording changed while reading trace')

    def trace(self, epoch_uuid, stream_uuid, start=0, count=20000):
        with elapsed("workspace_service", "trace"):
            self._ready()
            row = self.rows[_uuid(epoch_uuid)]
            stream = next((s for s in row['streams'] if s['uuid'] == _uuid(stream_uuid)), None)
            if not stream or stream['kind'] != 'responses':
                raise ValueError('Choose a recorded response stream belonging to this epoch')
            manifest = self.manifests[row['source_sha256']]
            path, signature = self._verified_source(manifest)
            return read_response_window(path, signature, row, stream, start, count)

    def trace_batch(self, epoch_uuid, stream_uuid, start=0, count=100000, chunks=1, *, array_windows=False, timing=None, foreground=False):
        """Read bounded exact windows under one caller-owned read scope.

        One immutable source plan covers every window. No partial batch escapes
        if a later read or closing source/publication witness fails.
        """
        if getattr(self.trace, '__func__', None) is not _CANONICAL_TRACE_READER:
            raise ValueError('Trace batches are unavailable for a custom trace reader')
        maximum_chunks = 10 if array_windows and read_response_window is _CANONICAL_RESPONSE_WINDOW else 5
        if type(chunks) is not int or not 1 <= chunks <= maximum_chunks:
            raise ValueError(f'Trace batch requires 1–{maximum_chunks} chunks')
        stage_started = time.perf_counter() if timing is not None else None
        plan, witness = self.capture_trace_read(epoch_uuid, stream_uuid, start, count)
        if timing is not None:
            stage_finished = time.perf_counter()
            timing['capture'] = (stage_finished - stage_started) * 1000
            stage_started = stage_finished
        windows, offset = [], start
        # Explicit binary requests can retain detached arrays and share one H5
        # handle. Custom sample readers and legacy JSON keep their public path.
        direct = (array_windows and read_response_window is _CANONICAL_RESPONSE_WINDOW
                  and start < plan['stream']['sample_count'])
        reader = (_response_window_reader(plan['path'], tuple(plan['signature']),
                    plan['row'], plan['stream'], native_range=(start, min(
                        plan['stream']['sample_count'], start + count * chunks)),
                    **({'foreground': True} if foreground is True else {}))
                  if direct else contextlib.nullcontext(None))
        with reader as read:
            for _ in range(chunks):
                window = (read(offset, count, array_values=True) if direct else
                    read_response_window(plan['path'], tuple(plan['signature']),
                        plan['row'], plan['stream'], offset, count))
                windows.append(window)
                offset += window['count']
                if offset >= window['total_samples']:
                    break
        if timing is not None:
            stage_finished = time.perf_counter()
            timing['samples'] = (stage_finished - stage_started) * 1000
            stage_started = stage_finished
        self.validate_trace_read(witness)
        if timing is not None:
            timing['validate'] = (time.perf_counter() - stage_started) * 1000
        return {key: windows[0][key] for key in ('epoch_uuid', 'stream_uuid',
                    'total_samples', 'source_sha256', 'sample_rate', 'units', 'decimated')} | {
                'start': start, 'count': offset - start, 'windows': windows}

    def events(self, limit=100):
        self._ready()
        if not isinstance(limit, int) or not 1 <= limit <= 1000:
            raise ValueError('Event limit must be 1–1000')
        rows = (self.Event & {'project_uuid': self.project['project_uuid']}).proj(
            'project_uuid', 'occurred_at', 'actor', 'action').fetch(
            as_dict=True, order_by='occurred_at DESC, event_uuid DESC', limit=limit)
        return [{**row, 'occurred_at': row['occurred_at'].replace(tzinfo=dt.timezone.utc).isoformat()} for row in rows]

    def event_page(self, limit=50, offset=0, action=None):
        self._ready()
        if type(limit) is not int or not 1 <= limit <= 100 or type(offset) is not int or offset < 0:
            raise ValueError('Event page requires limit 1–100 and a nonnegative offset')
        restriction = {'project_uuid': self.project['project_uuid']}
        if action is not None:
            if not isinstance(action, str) or not action or len(action) > 63:
                raise ValueError('Invalid action filter')
            restriction['action'] = action
        relation = self.Event & restriction
        summaries = relation.proj('project_uuid', 'occurred_at', 'actor', 'action').fetch(as_dict=True,
            order_by='occurred_at DESC, event_uuid DESC', limit=limit + 1, offset=offset)
        page = summaries[:limit]
        details = ((relation & [{'event_uuid': row['event_uuid']} for row in page]).fetch(as_dict=True)
                   if page else [])
        by_identity = {row['event_uuid']: row for row in details}
        rows = [by_identity[row['event_uuid']] for row in page]
        return {'events': [{**row, 'occurred_at': row['occurred_at'].replace(
            tzinfo=dt.timezone.utc).isoformat()} for row in rows],
            'offset': offset, 'limit': limit, 'has_more': len(summaries) > limit}

    def event_detail(self, event_uuid):
        self._ready()
        rows = (self.Event & {'project_uuid': self.project['project_uuid'],
                             'event_uuid': _uuid(event_uuid)}).fetch(as_dict=True)
        if not rows:
            raise KeyError('Event not found in this project')
        row = rows[0]
        return {**row, 'occurred_at': row['occurred_at'].replace(tzinfo=dt.timezone.utc).isoformat()}


# Capture source identities once; class-level overrides retain custom-read ordering.
_CANONICAL_BINDING_READ = WorkspaceService.binding
_CANONICAL_CURATION_READ = WorkspaceService._curation
_PROTOCOL_BROWSE_READS = {name: getattr(WorkspaceService, name) for name in
    ('protocol', 'query_result', 'filtered_rows', '_filter_rows', '_decorate', '_curation',
     'validate_metadata_filters', '_epoch_page_identities', 'source_scope', 'binding')}
_PROTOCOL_SUMMARY_READS = {name: getattr(WorkspaceService, name) for name in
    ('protocol', 'query_result', 'filtered_rows', '_filter_rows', '_decorate', '_curation',
     '_counts', '_cell_summary', '_ready', 'validate_metadata_filters', 'binding')}


# Batch admission must never bypass a custom trace policy.
_CANONICAL_TRACE_READER = WorkspaceService.trace

_CANONICAL_TRACE_BATCH = WorkspaceService.trace_batch

_CANONICAL_SOURCE_CHECKS = (('preverify_epoch_source', WorkspaceService.preverify_epoch_source),
                            ('preverify_sources', WorkspaceService.preverify_sources))

"""Generation-fenced requested aggregates over immutable metadata readers.

One worker and bounded retained responses keep broad aggregates off the native
connection and ordinary navigation lock. No request accepts epoch ID lists.
"""
from __future__ import annotations
import copy
import json
import threading
import uuid
from collections import OrderedDict
from contextlib import contextmanager, nullcontext, ExitStack
from dataclasses import asdict, is_dataclass

from disco.navigation.predicates import OPERATORS, equality_key, kind
from disco.workbench.recipes import checksum
from workspace_service import validate_filters, metadata_filter_predicate
from disco.navigation.tag_predicates import TagPredicates, referenced_fields, annotation_locks
from disco.navigation.tree import predicate_scope, StreamingValueView, NOTE_FIELDS, recorded_note_values
from disco.operation_timing import elapsed

MAX_JOBS = 8
MAX_RESULT_BYTES = 2 * 1024 * 1024


class StaleQuery(ValueError):
    pass


class SummaryCapacity(RuntimeError):
    pass


def query_context(service, body):
    scope = body.get('scope', {})
    if not isinstance(scope, dict) or set(scope) - {'cell_uuid', 'block_uuid', 'group_uuid'}:
        raise ValueError('Scope requires recorded cell_uuid, block_uuid or group_uuid')
    scope = {key: str(uuid.UUID(value)) for key, value in scope.items() if isinstance(value, str)}
    if len(scope) != len(body.get('scope', {})):
        raise ValueError('Scope identities must be UUID strings')
    protocol = body.get('protocol_uuid')
    if protocol is not None:
        if not isinstance(protocol, str):
            raise ValueError('protocol_uuid must be a UUID string')
        protocol = str(uuid.UUID(protocol))
        if protocol not in service.protocols:
            raise ValueError('Protocol workspace is unavailable')
    filters = service.validate_metadata_filters(body.get('filters'), protocol)
    return {'predicate': copy.deepcopy(body['predicate']), 'scope': scope,
            'protocol_uuid': protocol, 'filters': filters}


def context_predicate(context):
    filters = context.get('filters') or {}
    predicate = context.get('predicate', {'all': []})
    return {'all': [predicate, metadata_filter_predicate(filters['metadata_predicate'])]} if 'metadata_predicate' in filters else predicate


def context_annotation_fields(context):
    # Each caller AST has an independent grammar budget. Never discover from a
    # synthetic AND whose traversal limit could hide a later annotation owner.
    fields = referenced_fields(context.get('predicate', {}))
    filters = context.get('filters') or {}
    if 'metadata_predicate' in filters:
        fields.update(referenced_fields(metadata_filter_predicate(filters['metadata_predicate'])))
    fields.update(field for field in context.get('summary_fields', [])
                  if field.startswith(('annotations/', 'curation/')))
    return fields


@contextmanager
def context_annotation_locks(service, context):
    fields = context_annotation_fields(context)
    definitions = {field['id'] for field in TagPredicates(service).definitions()}
    if fields - definitions:
        raise ValueError('Choose annotations from a protocol workspace in this project')
    protocols = {field.split('/')[1] for field in fields if field.startswith('curation/')}
    if context.get('protocol_uuid'):
        protocols.add(context['protocol_uuid'])
    # annotation_locks always covers shared tags; explicit protocols avoid
    # rediscovering the union through a second bounded synthetic AST.
    with annotation_locks(service, {'all': []}, protocols):
        yield


def generation(service, context=None):
    service._ready()
    index = getattr(service, 'disk_index', None)
    if index is not None:
        index._check()
    typed = getattr(service, 'typed_index', None)
    if typed is not None:
        typed._check()
    context = context or {}
    annotation_fields = context_annotation_fields(context)
    tracker = getattr(service, '_explore_state_generation', None)
    if tracker is not None:
        protocols = {field.split('/')[1] for field in annotation_fields if field.startswith('curation/')}
        if context.get('protocol_uuid'):
            protocols.add(context['protocol_uuid'])
        tokens = []
        for protocol in [None, *sorted(protocols)]:
            token = tracker.token(protocol)
            if token is None:
                raise StaleQuery('Annotation generation is unavailable; retry after recovery')
            tokens.append(asdict(token) if is_dataclass(token) else token)
        annotation = checksum(tokens)
    else:
        shared = getattr(service, 'shared_annotations', None)
        shared_revision = shared.change_revision() if shared and hasattr(shared, 'change_revision') else (
            shared.snapshot()['revision'] if shared else None)
        annotation = checksum({'shared': shared_revision,
            'protocols': TagPredicates(service).snapshot(annotation_fields)[1]['revision'] if annotation_fields else None})
    publication = getattr(service, '_explore_publication', None)
    if publication is None:
        publication = service._explore_publication = str(uuid.uuid4())
    header_provider = getattr(service, 'binding_header_provider', None)
    binding_header = (header_provider(context['protocol_uuid']) if header_provider else
                      service.binding(context['protocol_uuid'])) if context.get('protocol_uuid') else None
    # Native headers also contain bound_at datetimes/audit columns. Only
    # immutable binding identity and monotonic version confer read authority.
    binding_authority = ({
        'project_uuid': binding_header.get('project_uuid', service.project['project_uuid']),
        'protocol_uuid': binding_header.get('protocol_uuid', context.get('protocol_uuid')),
        'revision_uuid': binding_header.get('revision_uuid'),
        'version': binding_header.get('version'),
    } if binding_header is not None else None)
    return {'metadata': index.generation if index else checksum(service._fingerprints),
            'typed': typed.generation_token if typed else None,
            'source': service.source_scope()['revision'], 'annotation': annotation,
            'publication': publication,
            'binding': checksum(binding_authority) if context.get('protocol_uuid') else None}


def typed_policy(service):
    # Share the native reader/binding proof used by structural navigation.
    from disco.navigation.tree_pages import _structural_contract
    return _structural_contract(service)


def field_operators(types):
    observed = set(types) - {'null'}
    return [operator for operator in OPERATORS if
            (operator not in {'gt', 'gte', 'lt', 'lte', 'contains'} or
             operator == 'contains' and (not observed or bool(observed & {'array', 'string'})) or
             operator in {'gt', 'gte', 'lt', 'lte'} and (not observed or 'number' in observed))]


def field_registry(service):
    before = generation(service)
    index = getattr(service, 'disk_index', None)
    typed = getattr(service, 'typed_index', None)
    if typed is not None:
        data = typed.field_registry()
        catalog = index.catalog()
    elif index is not None:
        # Publication already stored the complete native schema/type proof.
        # Reading it never requests scoped distributions.
        data, catalog = index.predicate_catalog(), index.catalog()
    else:
        catalog, values = predicate_scope(*service._registered_tree_fields())
        observed = {field['id']: set() for field in catalog['fields']}
        for current in values.values():
            for key, value in current.items():
                if key in observed:
                    observed[key].add(kind(value))
        data = {'fields': [{**field, 'types': sorted(observed[field['id']])} for field in catalog['fields']]}
    names = ('id', 'label', 'category', 'path', 'components', 'grouping_role',
             'grouping_priority', 'grouping_hint', 'description', 'annotation_scope')
    tree_fields = [{key: copy.deepcopy(field[key]) for key in names if key in field}
                   for field in catalog['fields']]
    hints = {field['id']: field for field in tree_fields}
    fields = []
    for field in data['fields']:
        if field['id'].startswith('joint/'):
            continue
        definition = {**hints.get(field['id'], {}),
            **{key: copy.deepcopy(field[key]) for key in names if key in field},
            'types': list(field.get('types', [])), 'types_scope': 'registered_sources',
            'operators': field_operators(field.get('types', []))}
        if field['id'] in NOTE_FIELDS:
            definition.update(operators=['contains', 'exists', 'missing'], element_types=['string'])
        fields.append(definition)
    for field in TagPredicates(service).definitions():
        if field.get('value_shape') == 'tag_time':
            continue  # Composed by the tag filter's time window, not the field editor.
        fields.append({**field, 'types': ['array'], 'element_types': ['string'],
                       'types_scope': 'project_annotations', 'operators': field_operators(['array'])})
    if before != generation(service):
        raise StaleQuery('Metadata generation changed while reading field definitions')
    return {'fields': fields, 'tree_fields': tree_fields, 'operators': list(OPERATORS),
            'predicate_version': 2, 'generation': before, 'source_scope': service.source_scope(),
            'summary_available': False, 'field_values_available': True, 'frozen_note_values_available': True}


def field_value_options(service, field, protocol_uuid, filters, text, limit, *, retained_scope=False):
    if not isinstance(field, str) or not 1 <= len(field) <= 4096 or field.startswith(('joint/', 'annotations/', 'curation/')):
        raise ValueError('Choose a recorded scalar field')
    if not 1 <= limit <= 60 or len(text) > 240:
        raise ValueError('Choose at most 60 values and a search of at most 240 characters')
    context = query_context(service, {'predicate': {'all': []}, 'protocol_uuid': protocol_uuid, 'filters': filters})
    before = generation(service, context)
    index = getattr(service, 'disk_index', None)
    ids = None
    if retained_scope:
        if not protocol_uuid or field not in NOTE_FIELDS:
            raise ValueError('Retained note choices require a frozen protocol')
        ids, active = [], set()
        for row in service._navigation_rows(protocol_uuid, context['filters']):
            ids.append(row['epoch_uuid'])
            active.add(row['source_sha256'])
    else:
        active = set(service.source_scope()['active_source_revisions'])
        if protocol_uuid or context['filters'] or not index or not _whole_catalog(service, context):
            ids = (row['epoch_uuid'] for row in service._navigation_rows(context['protocol_uuid'], context['filters'])
                   if row['source_sha256'] in active)
    if index:
        candidates = index.scalar_value_rows(field, active, ids)
    elif field in NOTE_FIELDS:
        sources = {source['source_sha256']: source for source in service.sources}
        candidates = nullcontext(text for identity in ids
            for text in recorded_note_values(service.rows[identity], sources[service.rows[identity]['source_sha256']]).get(field, []))
    else:
        # In-memory adapters publish their value maps with the field registry.
        # Never build an all-field distribution to open a one-field menu.
        cache = getattr(service, '_registered_tree_cache', None)
        signature = (id(service.rows), len(service.rows), id(service.details), len(service.details))
        if not cache or cache[0] != signature:
            raise StaleQuery('Reopen the recorded field list to load its current metadata')
        catalog, by_epoch = cache[1]
        if not any(item['id'] == field for item in catalog['fields']):
            raise ValueError('Choose a recorded field from the predicate catalog')
        def recorded_values():
            for identity in ids:
                if field in (current := by_epoch[identity]):
                    yield current[field]
        candidates = nullcontext(recorded_values())
    options, seen = [], set()
    needle = text.casefold()
    truncated = False
    with candidates as values:
        for value in values:
            if type(value) not in (str, int, float, bool):
                continue
            encoded = json.dumps(value, ensure_ascii=False, allow_nan=False)
            label = value if isinstance(value, str) else encoded
            if len(encoded.encode('utf-8')) > 4096 or needle not in label.casefold():
                continue
            key = equality_key(value)
            if key in seen:
                continue
            if len(options) == limit:
                truncated = True
                break
            seen.add(key)
            options.append({'type': kind(value), 'value_json': encoded})
    if before != generation(service, context):
        raise StaleQuery('Metadata or protocol membership changed during the value lookup')
    return {'field': field, 'generation': before, 'values': options, 'truncated': truncated}


def _whole_catalog(service, context):
    from workspace_service import WorkspaceService
    return (context['protocol_uuid'] is None and not context['filters'] and not context['scope']
            and getattr(service._tree_rows, '__func__', None) is WorkspaceService._tree_rows)


def _native_rows(service, context):
    rows = service._navigation_rows(context['protocol_uuid'], context['filters'])
    return [row for row in rows if all(row.get(key) == value for key, value in context['scope'].items())]


def _native_summaries(service, context, cancelled):
    if _whole_catalog(service, context):
        _, identities, _ = service.match_predicate(context['predicate'])
    else:
        rows = _native_rows(service, context)
        _, identities, _ = service.match_predicate(context['predicate'], (row['epoch_uuid'] for row in rows))
    catalog, values = predicate_scope(*service._registered_tree_fields())
    definitions = {field['id'] for field in catalog['fields']}
    annotation_fields = {field for field in context['summary_fields'] if field.startswith(('annotations/', 'curation/'))}
    tags = TagPredicates(service)
    entry = tags._entry(annotation_fields) if annotation_fields else None
    annotations = entry.states if entry is not None else {}
    summaries, seen = {}, {}
    for field in context['summary_fields']:
        if field not in definitions and field not in annotations:
            raise ValueError('Unknown native summary field')
        summaries[field] = {'values': [], 'present_count': 0,
            'missing_count': len(identities), 'values_truncated': False}
        seen[field] = {}
    if entry is not None and summaries:
        # Every matched epoch has an annotation array (empty when untagged).
        # Buckets come from the generation's distinct arrays in first-match
        # order instead of one lookup per matched epoch.
        universe = set(identities)
        positions = {identity: position for position, identity in enumerate(identities)}
        for field in annotations.keys() & summaries.keys():
            if cancelled():
                raise InterruptedError('Summary cancelled')
            buckets = entry.buckets(field, identities, universe, positions.__getitem__)
            summary = summaries[field]
            summary.update(present_count=len(identities), missing_count=0, values_truncated=len(buckets) > 60,
                           values=[{'value': copy.deepcopy(value), 'type': kind(value), 'count': amount}
                                   for value, amount in buckets[:60]])
    metadata_fields = definitions.intersection(summaries) - annotations.keys()
    # The disk mapping has a small row LRU. Walking the entire identity scope
    # once per field evicts every row before its next use. Borrow one full native
    # value row at a time; keep only the first 60 buckets for each requested field.
    # A native mapping streams exactly these identities in order from one read,
    # instead of one SQLite lookup per epoch; a missing identity still raises.
    stream = None
    if (summaries and metadata_fields and isinstance(values, StreamingValueView) and hasattr(values.base, 'subset')
            and len(set(identities)) == len(identities)):
        # Limit SQLite reads to the requested fields. An ordinary result summary
        # must not decode unrelated acquisition arrays for every matching epoch.
        combinations = {key: parts for key,parts in values.combinations.items() if key in metadata_fields}
        needed = metadata_fields.union(*(set(parts) for parts in combinations.values()))
        stream = StreamingValueView(values.base.subset(identities, fields=needed), allowed=values.allowed,
                                    combinations=combinations).items()
    for identity in identities if metadata_fields else ():
        if cancelled():
            raise InterruptedError('Summary cancelled')
        if stream is not None:
            found, current = next(stream, (None, None))
            if found != identity:
                raise KeyError(identity)
        else:
            current = values[identity] if metadata_fields else {}
        for field, summary in summaries.items():
            if cancelled():
                raise InterruptedError('Summary cancelled')
            if field in annotations:
                continue
            elif field in current:
                value = current[field]
            else:
                continue
            summary['present_count'] += 1
            summary['missing_count'] -= 1
            key = equality_key(value)
            bucket = seen[field].get(key)
            if bucket is None:
                if len(summary['values']) >= 60:
                    summary['values_truncated'] = True
                    continue
                bucket = {'value': copy.deepcopy(value), 'type': kind(value), 'count': 0}
                seen[field][key] = bucket
                summary['values'].append(bucket)
            bucket['count'] += 1
    return {'matched_count': len(identities), 'summaries': summaries}


@contextmanager
def typed_reader(service):
    owner = getattr(service, 'typed_index', None)
    if owner is None:
        yield None
        return
    # Retaining the published owner pins both derived and native generations.
    reader = owner.clone()
    try:
        yield reader
    finally:
        reader.close()


def typed_combination_over_budget(context):
    # Each caller AST has already been admitted with its own grammar budget.
    # Internal conjunctions may exceed that budget; use the native independent
    # intersection instead of rejecting an otherwise valid request later.
    from disco.navigation.predicates import MAX_DEPTH, MAX_NODES
    field_map = {'epoch_uuid', 'cell_uuid', 'cell_type', 'group_label'}
    root = {'all': [context_predicate(context), *({'field': key} for key in context['filters'] if key in field_map)]}
    stack = [(root, 0)]; nodes = 0
    while stack:
        node, depth = stack.pop(); nodes += 1
        if depth > MAX_DEPTH or nodes > MAX_NODES:
            return True
        if 'not' in node: stack.append((node['not'], depth + 1))
        for key in ('all', 'any'):
            stack.extend((child, depth + 1) for child in node.get(key, []))
    return False


def typed_scope(service, context):
    scope = {key.removesuffix('_uuid'): value for key, value in context['scope'].items()}
    scope['sources'] = ([source['source_sha256'] for source in service.sources]
                        if context['protocol_uuid'] else service.source_scope()['active_source_revisions'])
    filters = context['filters']
    field_map = {'epoch_uuid': 'epoch', 'cell_uuid': 'cell', 'cell_type': 'cell type', 'group_label': 'group label'}
    predicates = [context_predicate(context)]
    predicates.extend({'field': field_map[key], 'operator': 'eq', 'value': value}
                      for key, value in filters.items() if key in field_map)
    if context['protocol_uuid'] is not None:
        protocol = context['protocol_uuid']
        owner = getattr(service, 'typed_index', None)
        headers = getattr(service, 'binding_header_provider', None)
        header = headers(protocol) if headers and typed_policy(service) else None
        cache = getattr(owner, 'memberships', None)
        if cache is not None and header is not None:
            authority = {key: header.get(key) for key in
                         ('project_uuid', 'protocol_uuid', 'revision_uuid', 'version')}
            def identities():
                binding = service.binding(protocol)
                if binding is None or any(binding.get(key) != value for key, value in authority.items()):
                    raise StaleQuery('Protocol binding changed while preparing membership')
                return (member['uuid'] for member in binding['recipe']['epochs'])
            scope['epoch_ids'] = cache.get(authority, scope['sources'], identities)
            # The existing response/job closing generation fence rechecks this
            # binding; avoid a redundant database request on every cache hit.
        else:
            binding = service.binding(protocol)
            members = binding['recipe']['epochs'] if binding else service.protocols[protocol]['result']['epochs']
            scope['epoch_ids'] = (member['uuid'] for member in members)
    return {'all': predicates}, scope


class SummaryJobs:
    def __init__(self, service, db_lock, registration_locks):
        self.service, self.db_lock, self.registration_locks = service, db_lock, registration_locks
        self.lock = threading.RLock()
        self.jobs = OrderedDict()
        self.worker = None
        self.autostart = True

    def drive_worker(self):
        # Deterministic isolated-test seam; no second worker may run concurrently.
        with self.lock:
            if self.worker is not None and self.worker.is_alive():
                raise RuntimeError('A summary worker is already running')
        self._run()

    def _calculate(self, job, reader, predicate, scope, native):
        if 'compute' in job:
            # Server-owned exact counts for a query result (see submit_counts).
            return job['compute'](job['cancel'].is_set)
        context = job['context']
        if reader is not None and not native:
            reader.set_cancel_callback(job['cancel'].is_set)
            result = reader.summaries(predicate, scope, facet_fields=context['summary_fields'])
            return {'matched_count': result['count'], 'summaries': result['facets']}
        # Authoritative fallback retains annotation and custom-policy behavior.
        with self.db_lock, self.registration_locks(), context_annotation_locks(self.service, context):
            return _native_summaries(self.service, context, job['cancel'].is_set)

    def submit(self, body):
        context = query_context(self.service, body)
        fields = body['summary_fields']
        if (not isinstance(fields, list) or any(not isinstance(field, str) for field in fields)
                or len(set(fields)) != len(fields)):
            raise ValueError('summary_fields must be an array of unique field IDs')
        if not fields:
            # Counts come with every result; a job summarizes requested fields.
            raise ValueError('Choose at least one summary field')
        context['summary_fields'] = list(fields)
        catalog = field_registry(self.service)
        if set(fields) - {field['id'] for field in catalog['fields']}:
            raise ValueError('Unknown native summary field')
        current = generation(self.service, context)
        # Registry tokens describe metadata/shared annotations. Protocol/tag
        # scope obtains its own full fence here; compare the common witnesses.
        expected = body.get('generation')
        if expected is not None and expected != generation(self.service):
            raise StaleQuery('Metadata generation changed; refresh field definitions')
        with self.lock:
            if sum(job['status'] == 'pending' for job in self.jobs.values()) >= MAX_JOBS:
                raise SummaryCapacity('Too many pending summaries; cancel one before retrying')
            while len(self.jobs) >= MAX_JOBS:
                terminal = next((key for key, job in self.jobs.items() if job['status'] != 'pending' and not job.get('running')), None)
                if terminal is None:
                    raise SummaryCapacity('Too many pending summaries; cancel one before retrying')
                del self.jobs[terminal]
            request_id = str(uuid.uuid4())
            job = {'request_id': request_id, 'status': 'pending', 'generation': current,
                   'summary_fields': fields, 'context': context, 'cancel': threading.Event(), 'running': False}
            self.jobs[request_id] = job
            # Capture the acknowledgement before starting the worker.
            acknowledgement = self._payload(job)
            if self.autostart and (self.worker is None or not self.worker.is_alive()):
                self.worker = threading.Thread(target=self._run, daemon=True, name='metadata-summaries')
                self.worker.start()
            return acknowledgement

    def submit_counts(self, context, compute):
        """Queue server-owned exact counts for a query result; returns the request ID.

        `compute(cancelled)` returns a JSON-safe result. The job carries the same
        generation fence as requested summaries: a stale result is refused.
        """
        context = {**context, 'summary_fields': []}
        current = generation(self.service, context)
        with self.lock:
            while len(self.jobs) >= MAX_JOBS:
                terminal = next((key for key, job in self.jobs.items() if job['status'] != 'pending' and not job.get('running')), None)
                if terminal is None:
                    raise SummaryCapacity('Too many pending summaries; cancel one before retrying')
                del self.jobs[terminal]
            request_id = str(uuid.uuid4())
            self.jobs[request_id] = {'request_id': request_id, 'status': 'pending', 'generation': current,
                                     'summary_fields': [], 'context': context, 'cancel': threading.Event(),
                                     'running': False, 'compute': compute}
            if self.autostart and (self.worker is None or not self.worker.is_alive()):
                self.worker = threading.Thread(target=self._run, daemon=True, name='metadata-summaries')
                self.worker.start()
            return request_id

    def job_result(self, request_id):
        """Server-side read of a counts job: (status, result or None); never waits."""
        with self.lock:
            job = self.jobs.get(request_id)
            if job is None:
                return 'missing', None
            return job['status'], job.get('result')

    def _fence(self, job):
        with self.db_lock, self.registration_locks():
            try:
                current = generation(self.service, job['context'])
            except Exception as error:
                raise StaleQuery('Published metadata or annotation validation is unavailable: ' + str(error)) from error
            if job['generation'] != current:
                raise StaleQuery('Metadata or annotation generation changed')

    def _run(self):
        while True:
            with self.lock:
                job = next((item for item in self.jobs.values() if item['status'] == 'pending' and not item['running']), None)
                if job is None:
                    self.worker = None
                    return
                job['running'] = True
            try:
                self._fence(job)
                context = job['context']
                native = (typed_combination_over_budget(context) or not typed_policy(self.service) or context_annotation_fields(context) or
                    any(field.startswith(('annotations/', 'curation/')) for field in context['summary_fields']) or
                    any(key in context['filters'] for key in ('tag', 'tagged', 'tag_predicate')))
                with ExitStack() as readers:
                    with self.db_lock, self.registration_locks():
                        if job['generation'] != generation(self.service, context):
                            raise StaleQuery('Metadata or annotation generation changed')
                        reader = readers.enter_context(typed_reader(self.service))
                        predicate, scope = typed_scope(self.service, context) if reader and not native else (None, None)
                    result = self._calculate(job, reader, predicate, scope, native)
                self._fence(job)
                if len(json.dumps(result, ensure_ascii=False).encode('utf-8')) > MAX_RESULT_BYTES:
                    raise ValueError('Requested summaries exceed the response budget; request fewer fields')
                with self.lock:
                    if job['status'] == 'pending':
                        job.update(status='ready', result=result)
            except Exception as error:
                with self.lock:
                    if job['status'] == 'pending':
                        job.update(status='cancelled' if job['cancel'].is_set() else
                                   'stale' if isinstance(error, StaleQuery) else 'failed', error=str(error))
            finally:
                with self.lock:
                    job['running'] = False

    @staticmethod
    def _payload(job):
        return copy.deepcopy({key: job[key] for key in
            ('request_id', 'status', 'generation', 'summary_fields', 'result', 'error') if key in job})

    def poll(self, request_id):
        with self.lock:
            job = self.jobs[str(uuid.UUID(request_id))]
        status = job['status']
        # Ready results are always fenced. A pending job is fenced by its worker
        # before and after calculation, so a poll is a status read and never
        # waits behind that worker; it fences early only when the lock is free.
        if status in ('pending', 'ready') and self.db_lock.acquire(blocking=status == 'ready'):
            try:
                self._fence(job)
            except Exception as error:
                with self.lock:
                    job['cancel'].set()
                    job.pop('result', None)
                    job.update(status='stale', error=str(error))
            finally:
                self.db_lock.release()
        with self.lock:
            return self._payload(job)

    def cancel(self, request_id):
        with self.lock:
            job = self.jobs[str(uuid.UUID(request_id))]
            job['cancel'].set()
            job.pop('result', None)
            job.update(status='cancelled')
            return self._payload(job)


def explore_page(service, predicate, *, scope=None, protocol_uuid=None, filters=None, limit=60, cursor=None):
    """Bounded native row DTOs; the public continuation binds query and generation."""
    with elapsed("disco.metadata.explore_queries", "explore_page"):
        import base64
        import hashlib
        import hmac
        if type(limit) is not int or not 1 <= limit <= 100:
            raise ValueError('Page limit must be 1–100')
        context = query_context(service, {'predicate': predicate, 'scope': {} if scope is None else scope,
                                         'protocol_uuid': protocol_uuid, 'filters': filters})
        before = generation(service, context)
        query = checksum(context)
        secret = getattr(service, '_explore_cursor_secret', None)
        if secret is None:
            secret = service._explore_cursor_secret = uuid.uuid4().bytes
        rank, token, membership = None, None, None
        if cursor is not None:
            if not isinstance(cursor, str) or len(cursor) > 4096:
                raise ValueError('Cursor must be a bounded opaque continuation')
            try:
                encoded, signature = cursor.split('.')
                if not hmac.compare_digest(signature, hmac.new(secret, encoded.encode(), hashlib.sha256).hexdigest()):
                    raise ValueError('Cursor signature mismatch')
                token = json.loads(base64.urlsafe_b64decode(encoded + '=' * (-len(encoded) % 4)))
                if token['generation'] != before or token['query'] != query:
                    raise StaleQuery('Cursor belongs to a different metadata generation or query')
                rank = token['rank']
                if type(rank) is not int or rank < 1:
                    raise ValueError('Invalid cursor rank')
            except StaleQuery:
                raise
            except (ValueError, KeyError, TypeError) as error:
                raise ValueError('Malformed metadata cursor') from error
        native = (typed_combination_over_budget(context) or not typed_policy(service) or context_annotation_fields(context) or
                  any(key in context['filters'] for key in ('tag', 'tagged', 'tag_predicate')))
        with typed_reader(service) as reader:
            if reader is not None and not native:
                combined, typed = typed_scope(service, context)
                result = reader.page(combined, typed, limit=limit, cursor=rank)
            else:
                if _whole_catalog(service, context):
                    # The unfiltered project scope is the service's cached eligible
                    # catalog; match it directly instead of re-listing every row.
                    _, identities, _ = service.match_predicate(predicate)
                    rows = [service.rows[key] for key in identities]
                else:
                    rows = _native_rows(service, context)
                    _, identities, _ = service.match_predicate(predicate, (row['epoch_uuid'] for row in rows))
                    members = set(identities)
                    rows = [row for row in rows if row['epoch_uuid'] in members]
                rows.sort(key=lambda row: (row['date'], row['start_time'][11:], row['epoch_uuid']))
                offset = rank or 0
                # The membership witness binds continuations; a single complete
                # page without a cursor has nothing to bind.
                if token is not None or offset + limit < len(rows):
                    membership = checksum(rows)
                if token is not None and token.get('membership') != membership:
                    raise StaleQuery('Authoritative filtered membership changed during paging')
                result = {'rows': copy.deepcopy(rows[offset:offset+limit]),
                          'cursor': offset+limit if offset+limit < len(rows) else None}
        if before != generation(service, context):
            raise StaleQuery('Metadata or annotation generation changed during the page')
        if result['cursor'] is not None:
            token = {'rank': result['cursor'], 'generation': before, 'query': query, 'membership': membership}
            encoded = base64.urlsafe_b64encode(json.dumps(token, separators=(',', ':')).encode()).decode().rstrip('=')
            result['cursor'] = encoded + '.' + hmac.new(secret, encoded.encode(), hashlib.sha256).hexdigest()
        return {**result, 'generation': before, 'limit': limit}


def register_explore_query_routes(app, service, db_lock, registration_locks, read_request):
    from flask import jsonify, request
    jobs = SummaryJobs(service, db_lock, registration_locks)
    service._summary_jobs = jobs
    app.extensions['metadata_summary_jobs'] = jobs

    @app.get('/api/explore/field-registry')
    def explorer_field_registry():
        if request.args:
            raise ValueError('Field registry describes the registered catalog')
        with db_lock, registration_locks():
            from workspace_state_generation import StateGenerationAuthority
            tracker = getattr(service, '_explore_state_generation', None)
            contract = (tracker.response_contract() if type(tracker) is StateGenerationAuthority
                        else nullcontext())
            # Only schema/DDL attestation is reused within this response. Both
            # generation reads stay live, and closing failure discards the reply.
            with contract:
                return jsonify(field_registry(service))

    @app.get('/api/explore/field-values')
    def explorer_field_values():
        args = request.args
        allowed = {'field', 'protocol_uuid', 'filters', 'q', 'limit'}
        if set(args) - allowed or any(len(args.getlist(key)) != 1 for key in args):
            raise ValueError('Unsupported or repeated field value option')
        raw_filters = args.get('filters', '{}')
        if len(raw_filters.encode('utf-8')) > 32768:
            raise ValueError('Field value filters exceed the size limit')
        filters = json.loads(raw_filters)
        if not isinstance(filters, dict):
            raise ValueError('Field value filters require an object')
        protocol = args.get('protocol_uuid')
        context = {'protocol_uuid': protocol, 'filters': filters}
        with db_lock, registration_locks(), context_annotation_locks(service, context):
            try:
                return jsonify(field_value_options(service, args.get('field'), protocol, filters,
                                                   args.get('q', ''), int(args.get('limit', '30'))))
            except StaleQuery as error:
                return jsonify(status='stale', error=str(error)), 409

    @app.post('/api/explore/page')
    def explorer_query_page():
        body = read_request({'predicate', 'protocol_uuid', 'filters', 'scope', 'limit', 'cursor'}, {'predicate'})
        with db_lock, registration_locks(), context_annotation_locks(service, body):
            try:
                return jsonify(explore_page(service, **body))
            except StaleQuery as error:
                return jsonify(status='stale', error=str(error), generation=generation(service)), 409

    @app.post('/api/explore/summaries')
    def explorer_summaries():
        body = read_request({'predicate', 'summary_fields', 'protocol_uuid', 'filters', 'scope', 'generation'}, {'predicate', 'summary_fields'})
        if 'generation' in body and not isinstance(body['generation'], dict):
            raise ValueError('generation must be the field registry token')
        with db_lock, registration_locks():
            try:
                return jsonify(jobs.submit(body)), 202
            except StaleQuery as error:
                return jsonify(status='stale', error=str(error), generation=generation(service)), 409
            except SummaryCapacity as error:
                return jsonify(error=str(error)), 429

    @app.get('/api/explore/summaries/<request_id>')
    def explorer_summary_poll(request_id):
        if request.args:
            raise ValueError('Summary polls do not accept filters')
        return jsonify(jobs.poll(request_id))

    @app.post('/api/explore/summaries/<request_id>/cancel')
    def explorer_summary_cancel(request_id):
        read_request(set(), set())
        return jsonify(jobs.cancel(request_id))

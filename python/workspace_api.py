"""Loopback-only HTTP adapter for the integrated local React workspace.

Start with the RetinAnalysis environment. Scientific parsing and query evaluation
remain in recording_workspace / RetinAnalysis; this module owns HTTP and jobs.
"""
from __future__ import annotations

import argparse
import contextlib
import copy
import datetime as dt
import gzip
import json
import logging
from logging.handlers import RotatingFileHandler
import os
from pathlib import Path
import re
import subprocess
import sys
import threading
import time
import traceback
import uuid

from flask import Flask, jsonify, request, send_file, send_from_directory
from flask.json.provider import DefaultJSONProvider
from werkzeug.exceptions import HTTPException
from werkzeug.utils import secure_filename

from recording_workspace import digest, now, write_json
from disco.workbench.recipes import capture_query, checksum, compare_query, parse_splits, prepare_export, save_snapshot
from disco.projects.storage import ManagedStorage, log_dir, managed_directory
from disco.workbench.diff import summarize_diff
from workspace_protocol_identity import selection_protocols, protocol_compatibility, require_protocol_compatibility
from workspace_import_check import classify_source
from workspace_audit import build_audit_payload, normalize_event, normalize_events, repeat_suggestions
from workspace_export_artifacts import stage_export


class _ReadLeaseLock:
    """The workspace RLock; GET/HEAD responses also hold the native read lease.

    The outermost ``with db_lock`` of a GET/HEAD request opens the schema
    response contract (lazily attested at its first native token read and
    re-attested at close). A closing failure raises and discards the response.
    Other methods, nested entries and plain acquire/release are unchanged.
    """
    def __init__(self, lock, contract):
        self._lock, self._contract, self._local = lock, contract, threading.local()

    def acquire(self, *args, **kwargs):
        return self._lock.acquire(*args, **kwargs)

    def release(self):
        self._lock.release()

    def _is_owned(self):
        return self._lock._is_owned()

    def __enter__(self):
        self._lock.acquire()
        depth = getattr(self._local, 'depth', 0)
        self._local.depth = depth + 1
        if depth == 0:
            from flask import has_request_context
            if has_request_context() and request.method in ('GET', 'HEAD'):
                try:
                    manager = self._contract()
                    manager.__enter__()
                except BaseException:
                    self._local.depth = depth
                    self._lock.release()
                    raise
                self._local.manager = manager
        return self

    def __exit__(self, *exc):
        manager = None
        if self._local.depth == 1:
            manager, self._local.manager = getattr(self._local, 'manager', None), None
        try:
            if manager is not None:
                manager.__exit__(*exc)
        finally:
            self._local.depth -= 1
            self._lock.release()
        return False


class StaleWorkspace(ValueError):
    pass


def recorded_source_rig(source):
    """Display the recorded rig name, never the PATCH/MEA acquisition type."""
    metadata = source.get('metadata') or {}
    value = metadata.get('rig')
    if 'rig' not in metadata:
        value = (metadata.get('properties') or {}).get('rig')
    if isinstance(value, str) and value.strip():
        return value
    # Acquisition convention: a date followed by the rig code, e.g.
    # 2026-10-07_E.h5 or 20261007E.h5. This is display-only provenance;
    # never rewrite recorded metadata or use the PATCH/MEA acquisition type.
    filename = source.get('filename')
    if not isinstance(filename, str):
        return None
    match = re.fullmatch(r'(\d{4}-\d{2}-\d{2})_([A-Za-z0-9]+)\.h5', filename, re.IGNORECASE)
    if not match:
        match = re.fullmatch(r'(\d{8})([A-Za-z][A-Za-z0-9]*)\.h5', filename, re.IGNORECASE)
    if not match:
        return None
    try:
        dt.datetime.strptime(match[1], '%Y-%m-%d' if '-' in match[1] else '%Y%m%d')
    except ValueError:
        return None
    return match[2]


def recording_rig_summary(source_ids, source_metadata):
    values = [recorded_source_rig(source_metadata.get(identity, {})) for identity in source_ids]
    return {'recording_rigs': sorted({value for value in values if value is not None}),
            'recording_rig_missing': not values or any(value is None for value in values)}


def summarize_cell_membership(rows, approved, exported, included=None, *, source_metadata=None):
    """One pass over epochs, rather than one complete scan per cell."""
    summaries = {}
    for row in rows:
        current = summaries.setdefault(row['cell_uuid'], {'reviewed': 0, 'unreviewed': 0, 'exported': 0})
        if source_metadata is not None:
            current.setdefault('_recording_sources', set()).add(row['source_sha256'])
        identity = row['epoch_uuid']
        reviewed = identity in approved
        current['reviewed'] += reviewed
        current['unreviewed'] += not reviewed
        current['exported'] += identity in exported
        if included is not None:
            current['included'] = current.get('included', 0) + (identity in included)
    if source_metadata is not None:
        for current in summaries.values():
            current.update(recording_rig_summary(current.pop('_recording_sources'), source_metadata))
    return summaries


class ExactMetadataJSON(DefaultJSONProvider):
    """Preserve source tick integers beyond JavaScript's exact Number range."""
    def dumps(self, obj, **kwargs):
        def browser_safe(value):
            if type(value) is int and abs(value) > 2**53 - 1:
                return str(value)
            if isinstance(value, dict):
                return {key: browser_safe(item) for key, item in value.items()}
            if isinstance(value, (list, tuple)):
                return [browser_safe(item) for item in value]
            return value
        return super().dumps(browser_safe(obj), **kwargs)


def import_worker_process(command, log, app):
    """Keep desktop project ownership alive if its backend crashes mid-import.

    POSIX descriptor inheritance shares the existing flock lease with the
    writer. The worker closes its reference only when it exits. Source/browser
    launches retain their original subprocess behavior.
    """
    options = {}
    if os.environ.get('RIEKE_DESKTOP_MODE') == '1':
        lease = app.extensions.get('app_state_session_lock')
        if lease is None or lease.closed:
            raise ValueError('Desktop recording import requires an active project lease')
        options['pass_fds'] = (lease.fileno(),)
    return subprocess.run(command, stdout=log, stderr=subprocess.STDOUT, **options)


def create_app(project_dir, retinanalysis_dir, *, service=None, store=None, explorer_history=None, data_stores=None, protocol_suggestions=None, shared_annotations=None, desktop_session_lock=None, on_created=None):
    from workspace_service import WorkspaceService
    from disco.decisions.curation import CurationStore, RevisionConflict
    from disco.decisions.explorer import ExplorerHistory
    from disco.projects.datastores import DataStores
    from disco.workbench.suggestions import ProtocolSuggestions
    from disco.navigation.tag_predicates import annotation_locks

    project_dir, retinanalysis_dir = Path(project_dir).resolve(), Path(retinanalysis_dir).resolve()
    if (project_dir / '.app-state-restore.pending').exists():
        raise ValueError('An app-state restore was interrupted. Complete offline recovery before opening this project.')
    export_root = project_dir / 'exports'
    app = Flask(__name__, static_folder=None)
    if on_created is not None:
        on_created(app)
    app.json = ExactMetadataJSON(app)
    app.config.update(MAX_CONTENT_LENGTH=16 * 1024**3, MAX_FORM_MEMORY_SIZE=1024**2)
    if service is None or hasattr(service.dj, 'Schema'):
        import fcntl
        state_lock_path = project_dir / '.app-state-session.lock'
        if state_lock_path.is_symlink():
            raise ValueError('App state lock cannot be a symbolic link')
        session_lock = desktop_session_lock or state_lock_path.open('a')
        if desktop_session_lock is None:
            try:
                operation = fcntl.LOCK_EX if os.environ.get('RIEKE_DESKTOP_MODE') == '1' else fcntl.LOCK_SH
                fcntl.flock(session_lock, operation | fcntl.LOCK_NB)
            except BlockingIOError:
                session_lock.close()
                raise ValueError('Another app or state recovery owns this project; close it before opening') from None
        app.extensions['app_state_session_lock'] = session_lock
    db_lock = _ReadLeaseLock(threading.RLock(), lambda: read_contract())
    app.extensions['workspace_db_lock'] = db_lock  # Ownership checks only (tests, diagnostics).
    importing = threading.Lock()
    from workspace_import_progress import ProgressReporter, read_job, read_jobs, recover_jobs, progress_for, load_json
    owner_run_id = str(uuid.uuid4())
    active_jobs = set()
    app.extensions['project_active_writers'] = lambda: bool(active_jobs) or importing.locked()
    recover_jobs(log_dir(project_dir, 'app-jobs'), owner_run_id)
    try:
        # Crashed library copies leave unpublished staging folders. Only an
        # uncontended recording lock proves no copy is running; never blocks.
        from disco.projects.recording_files import sweep_incoming_staging
        swept = sweep_incoming_staging(project_dir)
        if swept:
            app.logger.warning('Removed %d unpublished recording staging folder(s) left by an interrupted copy', len(swept))
    except (OSError, ValueError):
        app.logger.exception('Recording staging sweep was skipped')
    service = service or WorkspaceService(project_dir)
    # Index source descriptors once per published source list, not per protocol.
    # Values retain their recorded metadata; this index grants no read authority.
    rig_source_owner = service.sources
    rig_source_index = {source['source_sha256']: source for source in rig_source_owner}

    def recording_sources():
        nonlocal rig_source_owner, rig_source_index
        if service.sources is not rig_source_owner or len(service.sources) != len(rig_source_index):
            rig_source_owner = service.sources
            rig_source_index = {source['source_sha256']: source for source in rig_source_owner}
        return rig_source_index

    member_sources = {}

    def recording_rig_token(members):
        # The member->source set is cached per immutable proof tuple and the
        # published rows object; source rig metadata is read live (O(sources)).
        cached = member_sources.get('value')
        if cached is not None and cached[0] is members and cached[1] is service.rows:
            identities = cached[2]
        else:
            identities = sorted({service.rows[identity]['source_sha256'] for identity in members})
            from workspace_service import publication_serial
            if isinstance(members, tuple) and publication_serial(service) is not None:
                member_sources['value'] = (members, service.rows, identities)
        sources = recording_sources()
        return [(identity, recorded_source_rig(sources.get(identity, {}))) for identity in identities]
    store = store or CurationStore(service.dj, service.project["project_uuid"])
    storage = ManagedStorage(project_dir, service.project['project_uuid'], Path(__file__).resolve().parents[1])
    explorer_history = explorer_history or ExplorerHistory(service.dj, service.project['project_uuid'])
    app.extensions['explorer_history'] = explorer_history
    protocol_suggestions = protocol_suggestions or ProtocolSuggestions(service, explorer_history)
    if type(protocol_suggestions) is ProtocolSuggestions:
        from disco.navigation.predicates import reinterpretation_required as _suggestion_contract_check
        protocol_suggestions.reinterpretation_required = _suggestion_contract_check
    app.extensions['protocol_suggestions'] = protocol_suggestions
    service.set_binding_provider(explorer_history.protocol_binding,
        header_provider=explorer_history.protocol_binding_header)
    store.binding_provider = explorer_history.protocol_binding
    # Writes check only the binding version: never hydrate the frozen recipe.
    store.binding_header_provider = explorer_history.protocol_binding_header
    data_stores = data_stores or DataStores(service, store, explorer_history)
    app.extensions["data_stores"] = data_stores
    if hasattr(service.dj, 'Schema'):
        from disco.projects.datastore_deletion import DataStoreDeletion
        with db_lock:
            deletion = DataStoreDeletion(data_stores)
            with deletion._locks():
                deletion.recover_pending()
            if not service._loaded:
                try:
                    service.refresh()
                except (OSError, ValueError) as error:
                    service.manager_recovery(error)
    service.set_source_state_provider(data_stores.source_states)
    # Old-contract saved selections are skipped (visible reason), never re-run
    # under predicate contract v2, by eligibility propagation and suggestions.
    from disco.navigation.predicates import reinterpretation_required as _reinterpretation_required
    data_stores.reinterpretation_required = _reinterpretation_required
    annotation_provider = None
    if hasattr(service, 'set_annotation_provider'):
        def annotation_provider(protocol_uuid, fingerprints):
            return store.read(protocol_uuid, list(fingerprints), fingerprints)
        # Saved decisions only; absent epochs have read()'s default state.
        annotation_provider.saved_states = lambda protocol_uuid, fingerprints: store.saved_states(protocol_uuid, fingerprints)
        service.set_annotation_provider(annotation_provider)
    page_curation_provider=service.curation_provider
    if shared_annotations is None and hasattr(service.dj,'Schema'):
        from disco.decisions.annotations import SharedAnnotations
        shared_annotations=SharedAnnotations(service)
    service.shared_annotations=shared_annotations
    app.extensions['shared_annotations']=shared_annotations
    if shared_annotations is not None and hasattr(service.dj,'Schema') and hasattr(shared_annotations,'TagTime'):
        # One-time per-tag time backfill from audit events, before generation
        # bootstrap; later startups only probe for an existing time row.
        # A failed backfill must not block opening the project: chips without a
        # valid time row are reported as approximate and filters skip them.
        from disco.decisions.tag_times import reconcile as reconcile_tag_times
        with db_lock:
            try:
                app.extensions['tag_time_backfill']=reconcile_tag_times(shared_annotations)
            except Exception as error:  # noqa: BLE001 - recorded, never silently passed
                app.logger.exception('Per-tag time backfill failed')
                app.extensions['tag_time_backfill']={'status':'failed','error':str(error)}
    # Declare the durable whole-group operation table before generation and
    # recovery bootstrap, outside any data transaction. Registration below
    # reuses this exact table rather than lazily introducing unwatched writes.
    from disco.decisions.annotation_groups import group_receipt_table
    annotation_group_receipts = group_receipt_table(service.dj) if hasattr(service.dj, 'Schema') else None
    frontend = (Path(os.environ['RIEKE_DESKTOP_FRONTEND']) if os.environ.get('RIEKE_DESKTOP_MODE') == '1'
                else Path(__file__).resolve().parents[1] / "workspace-app/dist")
    app.extensions["workspace_service"] = service
    # Only the exact legacy service opts into this source-admission contract.
    # Supplied/custom and imported-snapshot owners retain their own read path.
    from workspace_trace_workers import TraceWorkers, TraceWorkerUnavailable
    trace_workers = (TraceWorkers() if type(service) is WorkspaceService and
                     getattr(service.trace, '__func__', None) is WorkspaceService.trace else None)
    if trace_workers is not None:
        app.extensions['trace_workers'] = trace_workers
        app.extensions['close_trace_workers'] = trace_workers.close
    app.extensions["curation_store"] = store
    from disco.projects.project_preferences import register_project_preference_routes
    register_project_preference_routes(app, project_dir, service.project['project_uuid'], db_lock)

    def filters(allowed=()):
        if any(len(request.args.getlist(key)) != 1 for key in ('tag', 'tagged', 'tag_predicate', 'metadata_predicate') if key in request.args):
            raise ValueError('Predicate and tag filters must be specified once')
        if set(request.args) - {"epoch_uuid", "cell_uuid", "cell_type", "group_label", "tag", "tagged", "tag_predicate", "metadata_predicate", "offset", "limit", "splits"} - set(allowed):
            raise ValueError("Unknown query filter; no unrestricted fallback was applied")
        values = {key: request.args[key] for key in ("epoch_uuid", "cell_uuid", "cell_type", "group_label", "tag", "tagged", "tag_predicate", "metadata_predicate")
                if key in request.args}

        return service.validate_metadata_filters(values, (request.view_args or {}).get('protocol_uuid'))

    def cell_page():
        """Optional cell-list window (same contract as POST /api/explore/epochs).

        ``cells_limit`` (1–1000) and ``cells_after`` (cells already received,
        default 0) return ``cells`` (that window), ``cells_total`` and
        ``cells_next`` (the next ``cells_after``, or null at the end). Absent
        parameters keep the full list for older clients.
        """
        if any(len(request.args.getlist(key))>1 for key in ('cells_limit','cells_after')):
            raise ValueError('cells_limit and cells_after may be specified once')
        if 'cells_limit' not in request.args:
            if 'cells_after' in request.args:
                raise ValueError('cells_after requires cells_limit and must be a nonnegative position')
            return None
        raw_limit=request.args['cells_limit'];raw_after=request.args.get('cells_after','0')
        if not raw_limit.isascii() or not raw_limit.isdecimal() or len(raw_limit)>4 or not 1<=int(raw_limit)<=1000:
            raise ValueError('cells_limit must be 1–1000')
        if not raw_after.isascii() or not raw_after.isdecimal() or len(raw_after)>12:
            raise ValueError('cells_after requires cells_limit and must be a nonnegative position')
        return int(raw_limit),int(raw_after)

    def window_cells(payload,page):
        """Shallow copy of ``payload`` with its ``cells`` list windowed."""
        if page is None:return payload
        limit,after=page;cells=payload.get('cells') or []
        window=cells[after:after+limit]
        return {**payload,'cells':window,'cells_total':len(cells),
                'cells_next':after+len(window) if after+len(window)<len(cells) else None}

    def legacy_state(protocol_uuid):
        result = service.query_result(protocol_uuid)
        fingerprints = service.fingerprints(protocol_uuid)
        for row in result["epochs"]:
            row["metadata_hash"] = fingerprints[row["uuid"]]
        result["metadata_fingerprint_version"] = 2
        result["source_scope"] = service.source_scope()
        if shared_annotations:
            result['shared_annotations_revision']=shared_annotations.snapshot()['revision']
        curation = store.read(protocol_uuid, list(fingerprints), fingerprints)
        revision = checksum({"query": {**result, "source_scope": {"revision": result["source_scope"]["revision"]}}, "curation": curation})
        return result, curation, revision

    from workspace_protocol_state import PROTOCOL_STATE_CONTRACT, ProtocolStateReader, same_protocol_state, native_state_contract
    selected_state = ProtocolStateReader(service, store, shared_annotations, legacy_state)

    def annotation_generation(token=None):
        """Shared-tag witness for tag-dependent work; v4 revisions omit shared tags."""
        if token is None:
            tracker = getattr(store, 'state_generation', None)
            token = tracker.token() if tracker is not None else None
        return None if token is None else f'{token.shared_epoch}:{token.shared_generation}'

    def annotation_dependent(query_filters):
        if any(key in query_filters for key in ('tag', 'tagged', 'tag_predicate')):
            return True
        if 'metadata_predicate' not in query_filters:
            return False
        try:
            def walk(node):
                return isinstance(node, dict) and (str(node.get('field', '')).startswith(('annotations/', 'curation/'))
                    or walk(node.get('not')) or any(walk(item) for item in node.get('all', []) + node.get('any', [])))
            return walk(json.loads(query_filters['metadata_predicate']))
        except (TypeError, ValueError, AttributeError):
            return True
    app.extensions['protocol_state_reader'] = selected_state

    def prepare_annotations(*,reuse=False,progress=None):
        if not hasattr(service.dj,'Schema'):return {'status':'unavailable','reason':'Native SQL is unavailable'}
        from disco.decisions.annotation_preparation import prepare_project_annotations
        return prepare_project_annotations(service,store,shared_annotations,
            protocol_state=selected_state,reuse=reuse,progress=progress)


    if hasattr(service.dj,'Schema'):
        from workspace_state_generation import bootstrap
        generation=bootstrap(service.dj.conn(),service.project['project_uuid'])
        store.state_generation=generation
        if shared_annotations is not None:shared_annotations.state_generation=generation
        app.extensions['state_generation']=generation
        service._explore_state_generation=generation

    def native_method(owner, cls, name):
        method=getattr(owner,name,None)
        return getattr(method,'__func__',method) is getattr(cls,name)

    def annotation_catalog_generation(scope_revision):
        """Witness for memoized annotation catalog fields; None means recompute.

        Valid only for this app's store-backed curation reader and shared
        annotations under one verified StateGenerationAuthority, whose SQL
        triggers advance the shared scope and each protocol's curation scope in
        the writing transaction. Publication, index generation and source scope
        cover metadata, as for the registered predicate catalog. Replaced or
        patched readers and unavailable authority always recompute.
        """
        from workspace_state_generation import StateGenerationAuthority
        from disco.decisions.annotations import SharedAnnotations
        from disco.navigation.tag_predicates import SHARED_FIELDS
        tracker=getattr(service,'_explore_state_generation',None)
        if type(tracker) is not StateGenerationAuthority:return None
        provider=getattr(service,'annotation_provider',None)
        shared=getattr(service,'shared_annotations',None)
        if provider is not None and (provider is not annotation_provider or type(store) is not CurationStore
                or getattr(store,'state_generation',None) is not tracker
                or not all(native_method(store,CurationStore,name) for name in ('read','_rows','_state','saved_states'))):
            return None
        if shared is not None and (shared is not shared_annotations or type(shared) is not SharedAnnotations
                or getattr(shared,'state_generation',None) is not tracker
                or not all(native_method(shared,SharedAnnotations,name)
                           for name in ('catalog_fields','_membership_index','snapshot','_rows','_validated_tags'))):
            return None
        index=getattr(service,'disk_index',None)
        typed=getattr(service,'typed_index',None)
        publication=getattr(service,'_explore_publication',None)
        if publication is None:
            publication=service._explore_publication=str(uuid.uuid4())
        # Each field depends on one scope: shared fields on the shared
        # generation, a protocol tag field on that protocol's curation generation.
        shared_token=tracker.token(None)
        if shared_token is None:return None
        common=(publication,scope_revision,shared_token.authority,shared_token.project_uuid,
            (id(index),getattr(index,'generation',None)) if index is not None else None,
            getattr(typed,'generation_token',None) if typed is not None else None,
            (id(service.rows),len(service.rows)),(id(service._fingerprints),len(service._fingerprints)),
            (id(service.cells),len(service.cells)),
            tuple((key,entry['definition']['name']) for key,entry in sorted(service.protocols.items())))
        fields={}
        if shared is not None:
            fields.update(dict.fromkeys(SHARED_FIELDS,(shared_token.shared_epoch,shared_token.shared_generation)))
        for protocol in (sorted(service.protocols) if provider is not None else ()):
            token=tracker.token(protocol)
            if token is None or (token.authority,token.project_uuid)!=(shared_token.authority,shared_token.project_uuid):
                return None
            fields[f'curation/{protocol}/tags']=(token.protocol_uuid,token.protocol_epoch,token.protocol_generation)
        return common,fields
    service._annotation_catalog_generation=annotation_catalog_generation

    def refuse_reinterpretation(recipe):
        """Refuse silently re-running a saved predicate whose meaning changed (v1 → v2)."""
        from disco.navigation.predicates import reinterpretation_required
        if recipe is not None and reinterpretation_required(recipe.get('predicate', {}), recipe.get('predicate_version', 1)):
            raise StaleWorkspace('This saved selection was made when built-in values recorded as empty counted as '
                                 'recorded. Re-run its search to create a new revision; it is never reinterpreted.')

    def refresh_service():
        """Route-level refresh. A failure leaves the service not ready (manager
        recovery exposes registrations only); the previous publication is never
        served as current. The original error propagates to the caller."""
        try:
            return service.refresh()
        except (OSError, ValueError) as error:
            with contextlib.suppress(Exception):
                service.manager_recovery(error)
            raise

    def verify_service_sources(protocol_uuid=None):
        """Pre-write source recheck for targeted writes (approve, explorer save,
        bindings, masks, exports): O(sources) stat/registration witnesses; any change runs
        the complete refresh, whose failure leaves the service not ready."""
        try:
            if not hasattr(service, 'verify_sources'):
                return service.refresh()
            result = service.verify_sources()
            if protocol_uuid is not None:
                # A targeted binding write formerly reread protocol manifests
                # through full refresh. Keep that external-edit fence without
                # republishing the unchanged native query witness.
                entry = service.protocols.get(protocol_uuid)
                if entry is None:
                    raise StaleWorkspace('Protocol definition changed. Refresh before applying this selection.')
                path = entry['file']
                try:
                    if (path.is_symlink() or not path.is_file() or
                            path.parent.resolve() != (project_dir / 'protocols').resolve() or
                            json.loads(path.read_text()) != entry['definition']):
                        raise ValueError('Protocol manifest changed')
                except (OSError, ValueError, TypeError) as error:
                    raise StaleWorkspace('Protocol definition changed. Refresh before applying this selection.') from error
            return result
        except (OSError, ValueError) as error:
            with contextlib.suppress(Exception):
                service.manager_recovery(error)
            raise

    def read_contract():
        """Attest the native schema once at each end of a complete read response.

        Scope generations still read live for every token; a closing attestation
        failure discards the response. Unsupported trackers keep fresh tokens.
        """
        from workspace_state_generation import StateGenerationAuthority
        tracker=getattr(store,'state_generation',None)
        return tracker.response_contract() if type(tracker) is StateGenerationAuthority else contextlib.nullcontext()
    app.extensions['read_contract']=read_contract

    def state(protocol_uuid):
        return selected_state.materialized_state(protocol_uuid)

    def workbench_read_revision(protocol_uuid):
        # Fresh native proof or the unchanged full-state fallback, once.
        # Workbench still owns its independent opening and closing contexts.
        return selected_state.read_revision(protocol_uuid)

    def revision_guard(protocol_uuid):
        # Bind invokes this callback inside its transaction. Native scope locks
        # validate the outside-transaction v3 receipt without silently switching
        # to a legacy checksum or pairing an old SQL snapshot with a new token.
        context=selected_state.native_context(protocol_uuid)
        return ((lambda:selected_state.assert_context_locked(protocol_uuid,context)) if context is not None
                else (lambda:state(protocol_uuid)[2]))

    def status(value):
        return {**value, "reviewed": value["review_state"] == "approved"}

    def enrich_protocol(payload, protocol_uuid, query_filters, export_memberships=None):
        result, curation, revision = state(protocol_uuid)
        rows = service.filtered_rows(protocol_uuid, query_filters)
        ids = [r["epoch_uuid"] for r in rows]
        retained=[member['uuid'] for member in result['epochs']]
        payload['total_counts']={'cells':len({service.rows[key]['cell_uuid'] for key in retained}),
            'epochs':len(retained),'reviewed':sum(curation[key]['review_state']=='approved' for key in retained),
            'included':sum(curation[key]['included'] for key in retained),
            'duration_seconds':sum(service.rows[key]['duration_seconds'] for key in retained)}
        payload["source_sha256s"] = sorted({row["source_sha256"] for row in rows})
        export_memberships = store.export_memberships() if export_memberships is None else export_memberships
        exported_ids = {key for key, links in export_memberships.items()
                        if any(link["protocol_uuid"] == protocol_uuid for link in links)}
        archived = set(result['source_scope']['excluded_source_revisions'])
        affected = [service.rows[row['uuid']] for row in result['epochs']
                    if service.rows[row['uuid']]['source_sha256'] in archived]
        payload['source_eligibility'] = {'excluded_epoch_count': len(affected),
            'excluded_sources': sorted({row['source_sha256'] for row in affected}),
            'propagation_required': bool(affected),
            'source_scope_revision': result['source_scope']['revision']}
        payload["query_revision"] = revision
        if native_state_contract(revision):
            payload['query_revision_contract']=native_state_contract(revision)
            payload['annotation_generation']=annotation_generation()
        payload["expected_query_revision"] = revision
        payload["binding"] = compact_binding(result.get('dataset_binding'))
        payload["expected_binding_version"] = result.get('dataset_binding', {}).get('version', 0)
        starter = service.protocols[protocol_uuid]['definition']['query']
        payload["starter_query"] = starter
        payload["effective_query"] = result.get('effective_query', starter)
        payload["counts"].update(
            included=sum(curation[k]["included"] for k in ids),
            reviewed=sum(curation[k]["review_state"] == "approved" for k in ids),
            unreviewed=sum(curation[k]["review_state"] != "approved" for k in ids),
            exported=sum(key in exported_ids for key in ids),
            exportable=sum(curation[k]["included"] for k in ids),
            approved_exportable=sum(curation[k]["included"] and curation[k]["review_state"] == "approved" for k in ids))
        payload["counts"].update(approved=payload["counts"]["reviewed"],
                                 excluded=len(ids) - payload["counts"]["included"])
        if payload.get('cells'):
            cell_counts = summarize_cell_membership(rows,
                {key for key in ids if curation[key]['review_state'] == 'approved'}, exported_ids,
                {key for key in ids if curation[key]['included']}, source_metadata=recording_sources())
            for cell in payload['cells']:
                cell.update(cell_counts[cell['cell_uuid']])
        if shared_annotations:
            summary=shared_annotations.summary(rows)
            payload['counts'].update({key:summary[key] for key in ('shared_tagged_cells','shared_tagged_epochs')})
            payload['annotation_summary']={key:summary[key] for key in ('tags','total_tags','truncated')}
            add_cell_annotations(payload.get('cells',[]))
        return payload

    def native_protocol_summary(protocol_uuid, query_filters, *, overview_context=False, export_memberships=None,
                                cross_protocols=True, exported_ids=None, tag_counts=True):
        """Protocol UI summary without loading whole-dataset saved tag JSON.

        ``tag_counts=False`` (incremental overview) omits shared-tag counts, which
        the caller derives separately under the shared-tag generation.
        """
        from workspace_service import validate_filters
        query_filters=validate_filters(query_filters)
        context=selected_state.native_context(protocol_uuid)
        if context is None:return None
        result=service.query_view(protocol_uuid)
        identities=[row['uuid'] for row in result['epochs']]
        selected,shared_receipt=service._epoch_page_identities(protocol_uuid,query_filters)
        selected_set=set(selected)
        # Preserve canonical query order for floating-point duration sums.
        rows=[service.rows[key] for key in identities if key in selected_set]
        ids={row['epoch_uuid'] for row in rows}
        excluded,approved=store.summary_decisions(protocol_uuid,identities,service._fingerprints)
        retained_counts={'cells':len({service.rows[key]['cell_uuid'] for key in identities}),
            'epochs':len(identities),'reviewed':len(approved),'included':len(identities)-len(excluded),
            'duration_seconds':sum(service.rows[key]['duration_seconds'] for key in identities)}
        excluded &= ids;approved &= ids
        included=ids-excluded
        if exported_ids is None:
            export_memberships=store.export_memberships() if export_memberships is None else export_memberships
            exported={key for key,links in export_memberships.items()
                      if any(link['protocol_uuid']==protocol_uuid for link in links)}
        else:
            exported=exported_ids
        memberships=({key:set(identities if key==protocol_uuid else
            [member['uuid'] for member in service.query_view(key)['epochs']]) for key in service.protocols}
            if not overview_context and cross_protocols else {})
        bins={}
        duration=0
        for row in rows:
            duration+=row['duration_seconds']
            cell=bins.setdefault(row['cell_uuid'],{'ids':set(),'duration_seconds':0,'group_labels':set()})
            cell['ids'].add(row['epoch_uuid']);cell['duration_seconds']+=row['duration_seconds']
            cell['group_labels'].add(row['group_label'])
        cells=[]
        for key,group in (bins.items() if not overview_context else ()):
            members=group['ids']
            cells.append({**service.cells[key],'epochs':len(members),'duration_seconds':group['duration_seconds'],
                'reviewed':len(members & approved),'included':len(members & included),
                **({'protocol_uuids':[identity for identity,scope in memberships.items() if members & scope]}
                   if cross_protocols else {}),
                'group_labels':sorted(group['group_labels'],key=str)})
        cells.sort(key=lambda row:(row['cell_type'] or '',row['date'],row['label']))
        cell_counts=summarize_cell_membership(rows,approved,exported,included,source_metadata=recording_sources())
        for cell in cells:cell.update(cell_counts[cell['cell_uuid']])
        scope=service.source_scope()
        archived=set(scope['excluded_source_revisions'])
        affected=[service.rows[key] for key in identities if service.rows[key]['source_sha256'] in archived]
        definition=service.protocols[protocol_uuid]['definition']
        starter=definition['query']
        counts={'cells':len(bins),'epochs':len(rows),'duration_seconds':duration,
            'included':len(included),'reviewed':len(approved),'unreviewed':len(ids-approved),
            'exported':len(ids & exported),'exportable':len(included),
            'approved_exportable':len(included & approved),'approved':len(approved),'excluded':len(excluded)}
        payload={'definition':definition,'starter_query':starter,
            'effective_query':result.get('effective_query',starter),
            'binding':compact_binding(result.get('dataset_binding')),
            'counts':counts,'total_counts':retained_counts,
            'selection_options':{'cell_types':sorted({service.rows[key]['cell_type'] for key in identities if service.rows[key].get('cell_type')})},
            'cells':cells,'groups':sorted({service.rows[key]['group_label'] for key in identities},key=str),
            'filters':dict(query_filters),'source_sha256s':sorted({row['source_sha256'] for row in rows}),
            'source_eligibility':{'excluded_epoch_count':len(affected),
                'excluded_sources':sorted({row['source_sha256'] for row in affected}),
                'propagation_required':bool(affected),'source_scope_revision':scope['revision']},
            'query_revision':context['query_revision'],'expected_query_revision':context['query_revision'],
            'query_revision_contract':context['query_revision_contract'],'expected_binding_version':context['binding_version'],
            'annotation_generation':annotation_generation(context['generation'])}
        if shared_annotations and tag_counts:
            summary=shared_annotations.summary(rows)
            counts.update({key:summary[key] for key in ('shared_tagged_cells','shared_tagged_epochs')})
            payload['annotation_summary']={key:summary[key] for key in ('tags','total_tags','truncated')}
            if not overview_context:add_cell_annotations(cells)
        after=selected_state.native_context(protocol_uuid)
        if not same_protocol_state(after,context):
            raise StaleWorkspace('Saved decisions changed while reading this protocol. Refresh and retry.')
        if shared_receipt is not None and shared_annotations.state_generation.token()!=shared_receipt:
            raise StaleWorkspace('Shared annotations changed while reading this protocol. Refresh and retry.')
        if overview_context:
            return payload,{'ids':ids,'approved':approved,'context':context,
                'cells':frozenset(row['cell_uuid'] for row in rows),
                'view':result.get('effective_view',definition.get('view',{}))}
        return payload

    overview_memo={}

    def overview_guard():
        """The verified native tracker when overview memos may apply, else None."""
        from workspace_state_generation import StateGenerationAuthority
        from disco.metadata.disk_index import DiskMetadataIndex
        tracker=getattr(store,'state_generation',None)
        if (type(tracker) is not StateGenerationAuthority or type(store) is not CurationStore
                or getattr(store.export_signature,'__func__',None) is not CurationStore.export_signature
                or getattr(store.export_memberships,'__func__',None) is not CurationStore.export_memberships
                or not selected_state._native_contract()):
            return None
        if shared_annotations is not None and getattr(shared_annotations,'state_generation',None) is not tracker:
            return None
        index=getattr(service,'disk_index',None)
        if not isinstance(index,DiskMetadataIndex):return None
        index._check()
        return tracker

    def overview_witness():
        """Generation key for the derived project overview, or None to rebuild.

        Native SQL triggers advance every protocol's curation scope and the
        shared-tag scope; binding headers, export headers and source scope are
        read live. Published metadata is identified by the index generation,
        publication and object identities that refresh replaces; small project,
        source and cell descriptors are compared by content. Event and export
        lists are always read live and never memoized.
        """
        tracker=overview_guard()
        if tracker is None:return None
        index=service.disk_index
        header_provider=getattr(service,'binding_header_provider',None)
        protocols=[]
        for identity,entry in sorted(service.protocols.items()):
            token=tracker.token(identity)
            if token is None:return None
            header=header_provider(identity) if header_provider else None
            protocols.append((identity,id(entry),id(entry['definition']),id(entry['result']),
                token.protocol_epoch,token.protocol_generation,
                (header['revision_uuid'],header['version']) if header is not None else None))
        shared=tracker.token()
        if shared is None:return None
        publication=getattr(service,'_explore_publication',None)
        if publication is None:
            publication=service._explore_publication=str(uuid.uuid4())
        try:
            descriptors=checksum({'project':service.project,'sources':service.sources,'cells':service.cells,
                'catalog':{key:value for key,value in service.config.items() if key!='connection'},
                'source_scope':service.source_scope()})
        except (TypeError,ValueError):
            return None
        return (publication,(id(index),index.generation),(id(service.rows),len(service.rows)),
            (id(service._fingerprints),len(service._fingerprints)),id(service.protocols),tuple(protocols),
            (shared.authority,shared.shared_epoch,shared.shared_generation),descriptors,store.export_signature())

    app.extensions['overview_memo']=overview_memo
    app.extensions['overview_memo_witness']=overview_witness

    overview_parts={}
    app.extensions['overview_parts']=overview_parts

    def overview_part_keys():
        """Per-component generation keys for a frozen publication, or None.

        The publication serial proves rows, cells, protocols and fingerprints;
        each protocol's own curation token and binding header key its summary;
        the shared-tag token keys tag counts; the export signature keys export
        counts. A write therefore recomputes only the components it advanced.
        """
        from workspace_service import publication_serial
        serial=publication_serial(service)
        if serial is None:return None
        tracker=overview_guard()
        if tracker is None:return None
        index=service.disk_index
        header_provider=getattr(service,'binding_header_provider',None)
        try:
            descriptors=checksum({'project':service.project,'sources':service.sources,
                'catalog':{key:value for key,value in service.config.items() if key!='connection'}})
        except (TypeError,ValueError):
            return None
        scope=service.source_scope()
        base=(serial,index.generation,descriptors,scope['revision'])
        exports=store.export_signature()
        protocols={}
        for identity in service.protocols:  # Published protocol order, as the full overview.
            token=tracker.token(identity)
            if token is None:return None
            header=header_provider(identity) if header_provider else None
            protocols[identity]=(base,token.protocol_epoch,token.protocol_generation,
                (header['revision_uuid'],header['version']) if header is not None else None,exports)
        shared=tracker.token()
        if shared is None:return None
        return {'base':base,'scope':scope,'exports':(base,exports),'protocols':protocols,
                'shared':(shared.authority,shared.shared_epoch,shared.shared_generation),'shared_token':shared}

    def overview_cell_annotations(keys,base):
        """Per-cell shared tag chips, re-reading only cells the change feed names.

        Entries are immutable once cached (later responses share them). A tag
        write on one target re-reads only that cell (an epoch write re-reads
        none); an unavailable/overflowing feed or new publication reads all.
        """
        def read(ids,into):
            for start in range(0,len(ids),1000):
                records=shared_annotations.read_targets('cell',ids[start:start+1000])
                for identity in ids[start:start+1000]:
                    into[identity]={'cell_tags':records[identity]['tags'],'revisions':records[identity]['revisions']}
            return into
        cached=overview_parts.get('tag_cells')
        if cached is not None and cached[0]==keys['base']:
            if cached[1]==keys['shared_token']:return cached[2]
            tracker=overview_guard()
            change=tracker.shared_changes(cached[1]) if tracker is not None else None
            if change is not None and change[1]==keys['shared_token']:
                changed=sorted({row['target_uuid'] for row in change[0]
                                if row['target_kind']=='cell' and row['target_uuid'] in base['cells']})
                annotations=read(changed,dict(cached[2]))
                overview_parts['tag_cells']=(keys['base'],keys['shared_token'],annotations)
                return annotations
        annotations=read(list(base['order']),{})
        overview_parts['tag_cells']=(keys['base'],keys['shared_token'],annotations)
        return annotations

    def overview_base(keys):
        cached=overview_parts.get('base')
        if cached is not None and cached[0]==keys['base']:return cached[1]
        bins={};duration=0
        for row in service.rows.values():
            duration+=row['duration_seconds']
            cell=bins.setdefault(row['cell_uuid'],{'ids':set(),'duration_seconds':0,'groups':set(),'sources':set()})
            cell['ids'].add(row['epoch_uuid']);cell['duration_seconds']+=row['duration_seconds']
            cell['groups'].add(row['group_label']);cell['sources'].add(row['source_sha256'])
        scope=keys['scope'];active=set(scope['active_source_revisions'])
        active_rows=[row for row in service.rows.values() if row['source_sha256'] in active]
        cells={identity:{'static':{**service.cells[identity],**recording_rig_summary(group['sources'],recording_sources())},
                         'ids':frozenset(group['ids']),'duration_seconds':group['duration_seconds'],
                         'group_labels':sorted(group['groups'],key=str)} for identity,group in bins.items()}
        order=sorted(cells,key=lambda key:(cells[key]['static']['cell_type'] or '',cells[key]['static']['date'],
                                            cells[key]['static']['label']))
        base={'cells':cells,'order':order,'duration_seconds':duration,'epochs':len(service.rows),
              'active_source_counts':{'cells':len({row['cell_uuid'] for row in active_rows}),
                                      'epochs':len(active_rows),'sources':len(active)}}
        overview_parts['base']=(keys['base'],base)
        return base

    def overview_protocol(identity,key,export_memberships):
        cached=overview_parts.setdefault('protocols',{}).get(identity)
        if cached is not None and cached[0]==key:return cached[1]
        summary=native_protocol_summary(identity,{},overview_context=True,export_memberships=export_memberships(),
                                        tag_counts=False)
        if summary is None:return None
        payload,proof=summary
        entry=service.protocols[identity];definition=entry['definition']
        value={'entry':{'protocol_uuid':identity,'name':definition['name'],
                'acquisition_protocol':entry['result']['protocol_name'],'counts':payload['counts'],
                'query':payload['effective_query'],'starter_query':definition['query'],
                'binding':payload['binding'],'view':proof['view'],'query_revision':payload['query_revision']},
               'ids':frozenset(proof['ids']),'not_approved':frozenset(proof['ids']-proof['approved']),
               'cells':proof['cells']}
        overview_parts['protocols'][identity]=(key,value)
        return value

    def incremental_overview(page=None):
        """Overview assembled from separately keyed components (frozen publications).

        With a cell ``page`` only that window of cells is assembled (O(window)
        once components are current); the display cache is then refreshed only
        when its cell or count inputs change (see ``paged_overview_display``).
        """
        keys=overview_part_keys()
        if keys is None:return None
        base=overview_base(keys)
        memberships={}
        def export_memberships():
            if 'value' not in memberships:memberships['value']=store.export_memberships()
            return memberships['value']
        overview_parts['protocols']={identity:value for identity,value in overview_parts.get('protocols',{}).items()
                                     if identity in keys['protocols']}
        protocols={}
        for identity,key in keys['protocols'].items():
            value=overview_protocol(identity,key,export_memberships)
            if value is None:return None
            protocols[identity]=value
        approval_key=(keys['base'],tuple(keys['protocols'][identity][1:4] for identity in sorted(protocols)))
        cached=overview_parts.get('approval')
        if cached is None or cached[0]!=approval_key:
            covered=frozenset().union(*(value['ids'] for value in protocols.values()))
            blocked=frozenset().union(*(value['not_approved'] for value in protocols.values()))
            approved=covered-blocked
            per_cell={identity:(len(cell['ids'] & approved),
                                [key for key,value in protocols.items() if cell['ids'] & value['ids']])
                      for identity,cell in base['cells'].items()}
            cached=overview_parts['approval']=(approval_key,{'approved':approved,'per_cell':per_cell})
        approval=cached[1]
        cached=overview_parts.get('exports')
        if cached is None or cached[0]!=keys['exports']:
            exported=frozenset(export_memberships())&service.rows.keys()
            cached=overview_parts['exports']=(keys['exports'],{'exported':exported,
                'per_cell':{identity:len(cell['ids'] & exported) for identity,cell in base['cells'].items()}})
        exports=cached[1]
        assembled_key=(approval_key,keys['exports'],keys['shared'],tuple(keys['protocols'].items()))
        display_key=(keys['base'],approval_key,keys['exports'])
        cached=overview_parts.get('assembled')
        if cached is not None and cached[0]==assembled_key:
            payload={**cached[1],'events':service.events(25),'exports':store.list_dataset_revisions()}
            if overview_part_keys()!=keys:
                raise StaleWorkspace('Saved decisions changed while reading this project. Refresh and retry.')
            if page is not None:
                paged_overview_display(display_key,payload,lambda:payload['cells'])
                payload=window_cells(payload,page)
            return payload
        tags=None
        if shared_annotations:
            tag_key=(keys['base'],keys['shared'],tuple(sorted((identity,keys['protocols'][identity][1:4]) for identity in protocols)))
            cached=overview_parts.get('tags')
            if cached is None or cached[0]!=tag_key:
                scope_token=('overview-project-rows',keys['base'][0])
                summary=shared_annotations.summary(lambda:list(service.rows.values()),scope_token=scope_token)
                targets=shared_annotations.tagged_targets()
                per_protocol={}
                if targets is not None:
                    tagged_cells=targets.get('cell',set())&base['cells'].keys()
                    tagged=set(targets.get('epoch',set()))&service.rows.keys()
                    for cell in tagged_cells:tagged|=base['cells'][cell]['ids']
                    for identity,value in protocols.items():
                        per_protocol[identity]={'shared_tagged_cells':len(tagged_cells & value['cells']),
                                                'shared_tagged_epochs':len(value['ids'] & tagged)}
                else:
                    for identity,value in protocols.items():
                        own=shared_annotations.summary([service.rows[key] for key in value['ids']])
                        per_protocol[identity]={key:own[key] for key in ('shared_tagged_cells','shared_tagged_epochs')}
                annotations=overview_cell_annotations(keys,base)
                cached=overview_parts['tags']=(tag_key,{'summary':summary,'per_protocol':per_protocol,'cells':annotations})
            tags=cached[1]
        protocol_list=[]
        for identity,value in protocols.items():
            entry={**value['entry'],'counts':{**value['entry']['counts'],**(tags['per_protocol'][identity] if tags else {})}}
            protocol_list.append(copy.deepcopy(entry))
        cells=[]
        order=base['order'] if page is None else base['order'][page[1]:page[1]+page[0]]
        for identity in order:
            cell=base['cells'][identity];reviewed,members_of=approval['per_cell'][identity]
            item={**cell['static'],'epochs':len(cell['ids']),'duration_seconds':cell['duration_seconds'],
                  'included':len(cell['ids']),'reviewed':reviewed,'unreviewed':len(cell['ids'])-reviewed,
                  'exported':exports['per_cell'][identity],'protocol_uuids':list(members_of),
                  'group_labels':list(cell['group_labels'])}
            if tags is not None:item['annotations']=tags['cells'][identity]
            cells.append(item)
        approved=approval['approved'];exported=exports['exported']
        counts={'cells':len(base['order']),'epochs':base['epochs'],'reviewed':len(approved),'included':base['epochs'],
            'duration_seconds':base['duration_seconds'],'protocols':len(protocol_list),'sources':len(service.sources),
            'exported':len(exported),'approved':len(approved),'unreviewed':base['epochs']-len(approved)}
        payload={'active_source_counts':dict(base['active_source_counts']),'source_scope':copy.deepcopy(keys['scope']),
            'project':copy.deepcopy(service.project),
            'catalog':copy.deepcopy({key:value for key,value in service.config.items() if key!='connection'}),
            'counts':counts,'protocols':protocol_list,'cells':cells,'sources':copy.deepcopy(service.sources)}
        if tags is not None:
            counts.update({key:tags['summary'][key] for key in ('shared_tagged_cells','shared_tagged_epochs')})
            payload['annotation_summary']=copy.deepcopy({key:tags['summary'][key] for key in ('tags','total_tags','truncated')})
        if page is not None:
            # A window is never cached as the assembled (full) overview.
            limit,after=page;total=len(base['order'])
            payload.update(cells_total=total,cells_next=after+len(cells) if after+len(cells)<total else None,
                           events=service.events(25),exports=store.list_dataset_revisions())
            if overview_part_keys()!=keys:
                raise StaleWorkspace('Saved decisions changed while reading this project. Refresh and retry.')
            def display_cells():
                rows=[]
                for identity in base['order']:
                    cell=base['cells'][identity]
                    rows.append({**cell['static'],'epochs':len(cell['ids']),'duration_seconds':cell['duration_seconds'],
                                 'protocol_uuids':list(approval['per_cell'][identity][1])})
                return rows
            paged_overview_display(display_key,payload,display_cells)
            return payload
        # The assembled payload is shared read-only by later identical requests
        # (serialization and the presentation cache only read it).
        overview_parts['assembled']=(assembled_key,payload)
        payload={**payload}
        payload['events']=service.events(25)
        payload['exports']=store.list_dataset_revisions()
        if overview_part_keys()!=keys:
            raise StaleWorkspace('Saved decisions changed while reading this project. Refresh and retry.')
        return payload

    def paged_overview_display(display_key,payload,cells):
        """Keep the startup display cache current from paged overview reads.

        Its cells and counts depend only on the publication base, protocol and
        approval components and exports, so it is rebuilt (O(cells)) only when
        those change; the event list in that presentation-only cache may lag
        until then or until a full overview read.
        """
        if overview_parts.get('display_key')==display_key:return
        from disco.projects.presentation_cache import save_overview, display_overview
        full={**payload,'cells':cells()}
        for key in ('cells_total','cells_next'):full.pop(key,None)
        try:
            display=display_overview(full)
        except (ValueError, TypeError, KeyError, AttributeError):
            display=None
        if display is None or display!=saved_overview.get('display'):
            saved_overview['display']=display if save_overview(project_dir,full) else None
        overview_parts['display_key']=display_key

    # Exact Overview reads have an explicit publication phase. No GET prepares
    # a missing projection or replays a whole cohort after a one-target write.
    from disco.navigation.overview_durations import DurationPreparation
    overview_durations=DurationPreparation()
    app.extensions['overview_durations']=overview_durations
    prepared_overview={}
    app.extensions['prepared_overview']=prepared_overview

    def overview_preparing(reason):
        return jsonify(status='preparing',preparation={'status':'pending','resource':'overview','reason':reason}),202

    def overview_publication_key(keys):
        return (keys['base'],tuple(keys['protocols']),keys['exports'])

    def prepare_overview_publication():
        from disco.navigation.overview_projection import OverviewProjection
        from disco.navigation.overview_tag_vocabulary import TagVocabulary
        import sqlite3
        started=time.perf_counter()
        with db_lock:
            keys=overview_part_keys();tracker=getattr(service,'_recovery_tracker',None)
            if keys is None or tracker is None:
                return {'status':'unavailable','reason':'Native publication and recovery authority are required'}
            # Canonical payload construction is confined to this named, timed
            # publication phase. The independent aggregate owner, not these
            # payloads, supplies every changing count on subsequent reads.
            protocol_payloads={};memberships={};headers={}
            for protocol in service.protocols:
                payload=native_protocol_summary(protocol,{},cross_protocols=False,tag_counts=False)
                if payload is None:raise ValueError('Protocol publication cannot be prepared')
                protocol_payloads[protocol]=payload
                memberships[protocol]=[row['uuid'] for row in service.query_view(protocol)['epochs']]
                binding=explorer_history.protocol_binding_header(protocol)
                headers[protocol]=(binding,explorer_history.header(binding['revision_uuid']) if binding else None)
            project_payload=build_native_overview()
            if project_payload is None:raise ValueError('Project publication cannot be prepared')
            with tracker.capture() as plan:
                if plan is None:raise ValueError('Recovery authority is unavailable for preparation')
                decisions=(store.Curation & {'project_uuid':store.project_uuid}).proj(
                    'included','review_state','metadata_fingerprint').to_dicts()
                records=[] if shared_annotations is None else list(shared_annotations._index_records(None))
                exports=store.export_memberships()
                plan.verify();watermark=plan.watermark
            tag_values={}
            for row in records:
                key=(row['target_kind'],row['target_uuid'])
                tag_values.setdefault(key,set()).update(row['tags'])
            model=OverviewProjection.prepare(rows=service.rows,memberships=memberships,
                fingerprints=service._fingerprints,decisions=decisions,
                publication=overview_publication_key(keys),watermark=watermark,exports=exports,
                tagged_cells=[key for (kind,key),tags in tag_values.items() if kind=='cell' and tags],
                tagged_epochs=[key for (kind,key),tags in tag_values.items() if kind=='epoch' and tags])
            vocab=TagVocabulary({key:(value[0],value[2]) for key,value in model.epochs.items()},
                {None:{key:value['epochs'] for key,value in model.cells.items()},
                 **{protocol:{key:value['epochs'] for key,value in cells.items()} for protocol,cells in model.protocol_cells.items()}})
            pages=sqlite3.connect(':memory:',check_same_thread=False)
            try:
                for (kind,key),tags in tag_values.items():vocab.update(kind,key,tags)
                pages.execute('CREATE TABLE cells(scope TEXT,cell TEXT,kind TEXT,date TEXT,label TEXT,ordinal INTEGER,first TEXT,PRIMARY KEY(scope,cell)) WITHOUT ROWID')
                pages.execute('CREATE TABLE members(scope TEXT,cell TEXT,epoch TEXT,PRIMARY KEY(scope,cell,epoch)) WITHOUT ROWID')
                pages.executemany('INSERT INTO members VALUES (?,?,?)',[(protocol,model.epochs[key][0],key) for protocol,ids in memberships.items() for key in ids])
                pages.execute('CREATE INDEX cell_order ON cells(scope,kind,date,label,ordinal)')
                pages.execute('CREATE INDEX canonical_cell_order ON cells(scope,kind,date,label,first)')
                for protocol,cells in [(None,model.cells),*model.protocol_cells.items()]:
                    pages.executemany('INSERT INTO cells VALUES (?,?,?,?,?,?,?)',
                        [('' if protocol is None else protocol,key,service.cells[key]['cell_type'] or '',service.cells[key]['date'],service.cells[key]['label'],ordinal,
                          '' if protocol is None else pages.execute('SELECT MIN(epoch) FROM members WHERE scope=? AND cell=?',(protocol,key)).fetchone()[0]) for ordinal,key in enumerate(cells)])
                pages.commit()
                if tracker.token()!=watermark or overview_part_keys()!=keys:
                    raise StaleWorkspace('Overview changed during preparation. Prepare again.')
            except BaseException:
                pages.close();vocab.close();raise
            old=dict(prepared_overview)
            prepared_overview.clear();prepared_overview.update(model=model,vocab=vocab,pages=pages,tracker=tracker,
                project=project_payload,protocols=protocol_payloads,headers=headers,protocol_order={key:index for index,key in enumerate(service.protocols)},
                project_cells={row['cell_uuid']:row for row in project_payload['cells']},reason=None,
                duration_orders={binding['revision_uuid']:model.duration_orders[protocol] for protocol,(binding,_) in headers.items() if binding},
                initial_duration_orders=dict(model.duration_orders),
                changed_epochs={protocol:set((payload.get('binding') or {}).get('changed_epoch_uuids',())) for protocol,payload in protocol_payloads.items()},
                initial_bindings={protocol:(binding or {}).get('revision_uuid') for protocol,(binding,_) in headers.items()},
                cell_ordinals={protocol:{key:index for index,key in enumerate(cells)} for protocol,cells in model.protocol_cells.items()})
            if old:
                old['pages'].close();old['vocab'].close()
            # This full display-only checkpoint belongs to explicit preparation,
            # never to page reads or target-delta catch-up. Cache failure cannot
            # invalidate or roll back the separately witnessed canonical model.
            from disco.projects.presentation_cache import save_overview,display_overview
            display_payload={**project_payload,'events':service.events(25)}
            try:
                display=display_overview(display_payload)
            except (ValueError,TypeError,KeyError,AttributeError):
                display=None
            if display is None or display!=saved_overview.get('display'):
                saved_overview['display']=display if save_overview(project_dir,display_payload) else None
            receipt={'status':'ready','publication_serial':keys['base'][0],
                'elapsed_ms':(time.perf_counter()-started)*1000,'epochs':len(model.epochs),
                'protocol_memberships':sum(map(len,model.memberships.values()))}
            app.extensions['overview_preparation_receipt']=receipt
            return receipt

    app.extensions['prepare_overview_publication']=prepare_overview_publication

    def prepare_published_views():
        receipts={}
        for name in ('overview','tree','workbench'):
            prepare=app.extensions.get('prepare_'+name+'_publication')
            if prepare is not None:receipts[name]=prepare()
        app.extensions['publication_preparation_receipts']=receipts
        return receipts

    app.extensions['prepare_published_views']=prepare_published_views

    def close_overview_publication():
        # Drain callbacks before acquiring the lock they use to publish.
        overview_durations.close()
        with db_lock:
            if prepared_overview:
                prepared_overview['model'].invalidate()
                prepared_overview['pages'].close();prepared_overview['vocab'].close()
                prepared_overview.clear()

    app.extensions['close_overview_publication']=close_overview_publication

    def overview_capture_rows(plan):
        from disco.navigation.publication_changes import PreparationRequired
        if any(plan.keys.get(name) for name in ('source','dataset_revision','protocol_workspace','data_store_state')):
            raise PreparationRequired('publication_changed')
        changes=[];tag_changes=[];bindings=[]
        expected=['project_uuid','protocol_uuid','epoch_uuid']
        if plan.primary_keys.get('curation')!=expected:raise PreparationRequired('curation_identity_changed')
        by_protocol={}
        for project,protocol,identity in plan.keys.get('curation',[]):
            if project!=store.project_uuid:raise PreparationRequired('curation_project_changed')
            by_protocol.setdefault(protocol,[]).append(identity)
        for protocol,ids in by_protocol.items():
            rows=store._rows(protocol,ids,selected_only=True)
            changes.extend((protocol,key,rows.get(key)) for key in ids)
        if plan.keys.get('annotation_profile'):
            # Author labels may change; page chips are read afresh. No tag
            # membership or effective tag text changes with this identity row.
            pass
        shared_keys=plan.primary_keys.get('shared_annotation',[])
        targets={}
        for key in plan.keys.get('shared_annotation',[]):
            row=dict(zip(shared_keys,key))
            if row.get('project_uuid')!=store.project_uuid:raise PreparationRequired('annotation_project_changed')
            targets.setdefault(row['target_kind'],set()).add(row['target_uuid'])
        for kind,ids in targets.items():
            records=shared_annotations.read_targets(kind,sorted(ids))
            tag_changes.extend((kind,key,{chip['tag'] for chip in records[key]['tags']}) for key in ids)
        model=prepared_overview['model']
        for key in plan.keys.get('protocol_binding',[]):
            row=dict(zip(plan.primary_keys['protocol_binding'],key));protocol=row['protocol_uuid']
            old_binding,old_header=prepared_overview['headers'].get(protocol,(None,None))
            binding=explorer_history.protocol_binding_header(protocol)
            if binding==old_binding:continue
            if binding is None or old_binding is None:raise PreparationRequired('binding_changed')
            if binding['revision_uuid']==old_binding['revision_uuid']:
                bindings.append((protocol,{},[],binding,old_header,set(),set(),model.duration_orders[protocol]))
                continue
            delta=explorer_history.prepared_delta(old_binding['revision_uuid'],binding['revision_uuid'])
            if delta is None:raise PreparationRequired('binding_changed')
            order=prepared_overview['duration_orders'].get(binding['revision_uuid'])
            if binding['revision_uuid']==prepared_overview['initial_bindings'][protocol]:
                order=prepared_overview['initial_duration_orders'][protocol]
            if delta['order_kind']=='recipe' and order is None:
                raise PreparationRequired('Canonical full-recipe duration order requires preparation')
            added=delta['added'];removed=delta['removed']
            states=store._rows(protocol,list(added),selected_only=True) if added else {}
            changed={key for key,fingerprint in added.items() if fingerprint!=service._fingerprints[key]}
            touched=set(added)|set(removed)
            bindings.append((protocol,{key:states.get(key) for key in added},list(removed),
                             binding,delta['metadata'],changed,touched,order))
        return changes,tag_changes,bindings

    def prepared_binding_witness(keys):
        if keys is None:return False
        return all(keys['protocols'][protocol][3]==((binding['revision_uuid'],binding['version']) if binding else None)
                   for protocol,(binding,_) in prepared_overview['headers'].items())

    def current_prepared_overview():
        from disco.navigation.publication_changes import capture_changes,PreparationRequired
        if not prepared_overview:return None,'not_prepared'
        model=prepared_overview['model'];tracker=prepared_overview['tracker']
        keys=overview_part_keys()
        if keys is None or overview_publication_key(keys)!=model.publication:
            model.invalidate();return None,'publication_changed'
        if not model.ready:return None,prepared_overview.get('reason') or 'publication_changed'
        try:
            if tracker.token()!=model.watermark:
                watermark,(changes,tags,bindings)=capture_changes(tracker,model.watermark,overview_capture_rows)
                # All source reads and capture verification have completed. No
                # owner is changed until the snapshot can be published.
                duration_jobs=[]
                for protocol,added,removed,binding,header,changed,touched,order in bindings:
                    previous=prepared_overview['headers'][protocol][0]
                    if not added and not removed and previous['revision_uuid']==binding['revision_uuid']:
                        prepared_overview['headers'][protocol]=(binding,header)
                        continue
                    duration_jobs.append(protocol)
                    model.apply_membership(protocol,added=added,removed=removed)
                    prepared_overview['changed_epochs'][protocol].difference_update(touched)
                    prepared_overview['changed_epochs'][protocol].update(changed)
                    vocab=prepared_overview['vocab']
                    for identity in removed:vocab.membership(protocol,identity,False)
                    for identity in added:vocab.membership(protocol,identity,True)
                    pages=prepared_overview['pages']
                    pages.executemany('DELETE FROM members WHERE scope=? AND cell=? AND epoch=?',[(protocol,model.epochs[key][0],key) for key in removed])
                    pages.executemany('INSERT INTO members VALUES (?,?,?)',[(protocol,model.epochs[key][0],key) for key in added])
                    for cell in {model.epochs[key][0] for key in [*added,*removed]}:
                        if cell in model.protocol_cells[protocol]:
                            row=service.cells[cell]
                            first=pages.execute('SELECT MIN(epoch) FROM members WHERE scope=? AND cell=?',(protocol,cell)).fetchone()[0]
                            ordinal=prepared_overview['cell_ordinals'][protocol].get(cell,0)
                            pages.execute('INSERT OR REPLACE INTO cells VALUES (?,?,?,?,?,?,?)',(protocol,cell,row['cell_type'] or '',row['date'],row['label'],ordinal,first))
                        else:pages.execute('DELETE FROM cells WHERE scope=? AND cell=?',(protocol,cell))
                    pages.commit();prepared_overview['headers'][protocol]=(binding,header)
                    orders=prepared_overview['duration_orders'];revision=binding['revision_uuid']
                    if order is not None:model.duration_orders[protocol]=order
                    orders[revision]=model.duration_orders[protocol]
                    while len(orders)>32:orders.pop(next(iter(orders)))
                model.apply_decisions(changes,model.watermark,watermark)
                model.apply_tags([(kind,key,bool(values)) for kind,key,values in tags])
                for kind,key,values in tags:prepared_overview['vocab'].update(kind,key,values)
                for protocol in duration_jobs:
                    version=model.duration_versions[protocol]
                    def publish(value,protocol=protocol,version=version,model=model):
                        with db_lock:
                            if prepared_overview.get('model') is model:model.publish_duration(protocol,version,value)
                    def failed(error,protocol=protocol,version=version,model=model):
                        app.logger.error('Overview duration preparation failed',exc_info=(type(error),error,error.__traceback__))
                        with db_lock:
                            if prepared_overview.get('model') is model:model.fail_duration(protocol,version)
                    overview_durations.submit(model.duration_orders[protocol],model.rows,publish,key=protocol,on_error=failed)
            if tracker.token()!=model.watermark or not prepared_binding_witness(overview_part_keys()):
                raise PreparationRequired('state_changed')
        except Exception as error:
            model.invalidate();prepared_overview['reason']=str(error);return None,str(error)
        return model,None

    def prepared_cell_rows(model,protocol,page):
        scope='' if protocol is None else protocol
        total=len(model.cells if protocol is None else model.protocol_cells[protocol])
        limit,after=page if page is not None else (total,0)
        binding=prepared_overview['headers'].get(protocol,(None,None))[0]
        canonical=protocol is not None and (binding or {}).get('revision_uuid')!=prepared_overview['initial_bindings'][protocol]
        order='first' if canonical else 'ordinal'
        identities=[row[0] for row in prepared_overview['pages'].execute(
            'SELECT cell FROM cells WHERE scope=? ORDER BY kind,date,label,'+order+' LIMIT ? OFFSET ?',(scope,limit,after))]
        result=[]
        for identity in identities:
            counts=model.cell_counts(identity,protocol)
            if protocol is None:
                row={**prepared_overview['project_cells'][identity],
                     'protocol_uuids':sorted(model.cell_protocols.get(identity,()),key=prepared_overview['protocol_order'].__getitem__)}
                fields=('epochs','duration_seconds','included','reviewed','unreviewed','exported')
            else:
                row={**service.cells[identity],
                    **recording_rig_summary(model.cell_values(protocol,identity,'source_sha256'),recording_sources()),
                    'group_labels':sorted(model.cell_values(protocol,identity,'group_label'),key=str)}
                fields=('epochs','duration_seconds','included','reviewed','unreviewed','exported')
            row.update({key:counts[key] for key in fields})
            if counts.get('duration_status'):row['duration_status']=counts['duration_status']
            result.append(row)
        add_cell_annotations(result)
        return result,{'cells_total':total,'cells_next':after+len(result) if after+len(result)<total else None} if page is not None else {}

    def prepared_binding(protocol):
        binding,header=prepared_overview['headers'][protocol]
        if binding is None:return None
        return {'revision_uuid':binding['revision_uuid'],'version':binding['version'],
            **{key:header[key] for key in ('name','source_revisions','predicate','splits','tree_view')},
            **({'annotation_scope':compact_annotations(header['annotation_scope'])} if header.get('annotation_scope') else {}),
            'changed_epoch_uuids':sorted(prepared_overview['changed_epochs'][protocol])}

    def prepared_overview_payload(protocol,page):
        model,reason=current_prepared_overview()
        if model is None:return None,reason
        keys=overview_part_keys()
        if not prepared_binding_witness(keys):return None,'binding_changed'
        cells,paging=prepared_cell_rows(model,protocol,page)
        if protocol is None:
            payload={key:value for key,value in prepared_overview['project'].items() if key not in ('cells','protocols','counts')}
            counts={**prepared_overview['project']['counts']}
            current=model.project_counts()
            counts.update({key:current[key] for key in counts if key in current})
            protocols=[]
            for entry in prepared_overview['project']['protocols']:
                identity=entry['protocol_uuid'];context=selected_state.native_context(identity)
                if context is None:return None,'protocol_authority_changed'
                own=model.protocol_counts(identity)
                protocols.append({**entry,'counts':{key:own.get(key,value) for key,value in entry['counts'].items()},
                    'query_revision':context['query_revision'],'binding':prepared_binding(identity)})
                binding=prepared_binding(identity)
                if binding is not None:
                    protocols[-1]['query']={'version':2,'kind':'source_predicate','predicate':binding['predicate']}
                    protocols[-1]['view']={'group_by':binding['tree_view']['fields'],'layout':'landscape'}
                if own.get('duration_status'):protocols[-1]['counts']['duration_status']=own['duration_status']
            payload.update(counts=counts,protocols=protocols,events=service.events(25),exports=store.list_dataset_revisions())
        else:
            context=selected_state.native_context(protocol)
            if context is None:return None,'protocol_authority_changed'
            template=prepared_overview['protocols'][protocol]
            current=model.protocol_counts(protocol)
            payload={key:value for key,value in template.items() if key not in ('cells','counts','annotation_summary')}
            payload['counts']={key:current.get(key,value) for key,value in template['counts'].items()}
            if shared_annotations:
                payload['counts'].update({key:current[key] for key in ('shared_tagged_cells','shared_tagged_epochs')})
            if current.get('duration_status'):payload['counts']['duration_status']=current['duration_status']
            retained=model.retained_counts(protocol)
            payload['total_counts']={key:retained.get(key,value) for key,value in template['total_counts'].items()}
            payload.update(query_revision=context['query_revision'],expected_query_revision=context['query_revision'],
                query_revision_contract=context['query_revision_contract'],expected_binding_version=context['binding_version'],
                annotation_generation=annotation_generation(context['generation']),binding=prepared_binding(protocol))
            binding=prepared_binding(protocol)
            if binding is not None:payload['effective_query']={'version':2,'kind':'source_predicate','predicate':binding['predicate']}
            payload['selection_options']={'cell_types':sorted(value for value in model.protocol_values(protocol,'cell_type') if value)}
            payload['groups']=sorted(model.protocol_values(protocol,'group_label'),key=str)
            payload['source_sha256s']=sorted(model.protocol_values(protocol,'source_sha256'))
            excluded=set(service.source_scope()['excluded_source_revisions'])
            affected={key:count for key,count in model.attributes[protocol]['source_sha256'].items() if key in excluded}
            payload['source_eligibility']={**template['source_eligibility'],'excluded_epoch_count':sum(affected.values()),
                'excluded_sources':sorted(affected),'propagation_required':bool(affected)}
        if shared_annotations:payload['annotation_summary']=prepared_overview['vocab'].summary(protocol)
        payload.update(cells=cells,**paging)
        if (protocol in model.duration_failures if protocol is not None else bool(model.duration_failures)):
            payload['preparation']={'status':'failed','resource':'overview','reason':'duration_failed'}
        if prepared_overview['tracker'].token()!=model.watermark or overview_part_keys()!=keys:
            raise StaleWorkspace('Overview changed during the read. Refresh and retry.')
        return payload,None

    def prepared_search_memberships(identities):
        """Reuse prepared reverse membership under the search response's read lease."""
        from disco.navigation.publication_changes import PreparationRequired
        # Custom and legacy readers keep their exact existing query_result path.
        # A prepared native owner that loses authority must not turn into a scan.
        if (not selected_state._native_contract()
                or getattr(service.query_members,'__func__',None) is not WorkspaceService.query_members):
            return None
        if not prepared_overview and getattr(service,'_recovery_tracker',None) is None:
            return None
        model,reason=current_prepared_overview()
        if model is None:raise PreparationRequired(reason)
        keys=overview_part_keys()
        if keys is None or not prepared_binding_witness(keys):raise PreparationRequired('state_changed')
        result=model.protocols_for_epochs(identities)
        if (prepared_overview['tracker'].token()!=model.watermark or overview_part_keys()!=keys
                or not prepared_binding_witness(keys)):
            raise StaleWorkspace('Search membership changed during the read. Refresh and retry.')
        return result

    def prepared_queue_new_cells(protocol, state, cells):
        from disco.navigation.publication_changes import PreparationRequired
        # Main's independent frozen fingerprint/source proof is checked before
        # this display-only membership lookup. Blocked pools contain no epochs.
        if not cells:return 0
        model,reason=current_prepared_overview()
        if model is None:raise PreparationRequired(reason)
        keys=overview_part_keys()
        binding=explorer_history.protocol_binding_header(protocol)
        if (keys is None or not prepared_binding_witness(keys) or binding!=state['binding']
                or prepared_overview['headers'][protocol][0]!=binding):
            raise StaleWorkspace('Workbench membership changed. Refresh and retry.')
        members=model.protocol_cells[protocol]
        result=sum(identity not in members for identity in cells)
        if (prepared_overview['tracker'].token()!=model.watermark or overview_part_keys()!=keys
                or explorer_history.protocol_binding_header(protocol)!=binding):
            raise StaleWorkspace('Workbench membership changed during the read. Refresh and retry.')
        return result

    @app.post('/api/overview/prepare')
    def prepare_overview_route():
        if request.args or request.get_json(silent=True) not in (None,{}):raise ValueError('Overview preparation takes no options')
        return jsonify(prepare_overview_publication())


    def native_overview(page=None):
        """Project counts from exact decision projections, memoized per generation.

        Only the incremental path windows cells itself (``page``); the memoized
        fallback returns the full payload and the route windows it.
        """
        if not service.protocols:return None
        incremental=incremental_overview(page)
        if incremental is not None:return incremental
        witness=overview_witness()
        if witness is not None and overview_memo.get('key')==witness:
            payload=copy.deepcopy(overview_memo['payload'])
        else:
            payload=build_native_overview()
            if payload is None:return None
            if witness is not None and overview_witness()==witness:
                overview_memo.update(key=witness,payload=copy.deepcopy(payload))
        payload['events']=service.events(25)
        payload['exports']=store.list_dataset_revisions()
        if witness is not None and overview_witness()!=witness:
            raise StaleWorkspace('Saved decisions changed while reading this project. Refresh and retry.')
        return payload

    def build_native_overview():
        export_memberships=store.export_memberships()
        protocols=[];proofs={};covered=set();not_approved=set()
        for identity,entry in service.protocols.items():
            summary=native_protocol_summary(identity,{},overview_context=True,export_memberships=export_memberships)
            if summary is None:return None
            payload,proof=summary;proofs[identity]=proof
            covered.update(proof['ids']);not_approved.update(proof['ids']-proof['approved'])
            definition=entry['definition']
            protocols.append({'protocol_uuid':identity,'name':definition['name'],
                'acquisition_protocol':entry['result']['protocol_name'],'counts':payload['counts'],
                'query':payload['effective_query'],'starter_query':definition['query'],
                'binding':payload['binding'],'view':proof['view'],'query_revision':payload['query_revision']})
        approved=covered-not_approved
        rows=list(service.rows.values());exported=set(export_memberships)&service.rows.keys()
        bins={};duration=0
        for row in rows:
            duration+=row['duration_seconds']
            cell=bins.setdefault(row['cell_uuid'],{'ids':set(),'duration_seconds':0,'groups':set(),'sources':set()})
            cell['ids'].add(row['epoch_uuid']);cell['duration_seconds']+=row['duration_seconds']
            cell['groups'].add(row['group_label']);cell['sources'].add(row['source_sha256'])
        cells=[]
        for identity,group in bins.items():
            members=group['ids']
            cells.append({**service.cells[identity],**recording_rig_summary(group['sources'],recording_sources()),'epochs':len(members),'duration_seconds':group['duration_seconds'],
                'included':len(members),'reviewed':len(members & approved),'unreviewed':len(members-approved),
                'exported':len(members & exported),
                'protocol_uuids':[key for key,proof in proofs.items() if members & proof['ids']],
                'group_labels':sorted(group['groups'],key=str)})
        cells.sort(key=lambda row:(row['cell_type'] or '',row['date'],row['label']))
        scope=service.source_scope();active=set(scope['active_source_revisions'])
        active_rows=[row for row in rows if row['source_sha256'] in active]
        counts={'cells':len(cells),'epochs':len(rows),'reviewed':len(approved),'included':len(rows),
            'duration_seconds':duration,'protocols':len(protocols),'sources':len(service.sources),
            'exported':len(exported),'approved':len(approved),'unreviewed':len(rows)-len(approved)}
        payload={'active_source_counts':{'cells':len({row['cell_uuid'] for row in active_rows}),
                'epochs':len(active_rows),'sources':len(active)},'source_scope':scope,
            'project':service.project,'catalog':{key:value for key,value in service.config.items() if key!='connection'},
            'counts':counts,'protocols':protocols,'cells':cells,'sources':service.sources}
        add_cell_annotations(cells)
        if shared_annotations:
            summary=shared_annotations.summary(rows)
            counts.update({key:summary[key] for key in ('shared_tagged_cells','shared_tagged_epochs')})
            payload['annotation_summary']={key:summary[key] for key in ('tags','total_tags','truncated')}
        for identity,proof in proofs.items():
            after=selected_state.native_context(identity)
            if not same_protocol_state(after,proof['context']):
                raise StaleWorkspace('Saved decisions changed while reading this project. Refresh and retry.')
        return payload

    def add_cell_annotations(cells):
        if not shared_annotations or not cells:return
        records={}
        for start in range(0,len(cells),1000):
            records.update(shared_annotations.read_targets('cell',[cell['cell_uuid'] for cell in cells[start:start+1000]]))
        for cell in cells:
            record=records[cell['cell_uuid']]
            cell['annotations']={'cell_tags':record['tags'],'revisions':record['revisions']}

    @app.before_request
    def local_boundary():
        if request.host.split(":")[0] not in {"127.0.0.1", "localhost"}:
            return jsonify(error="This workspace accepts local connections only."), 403
        if request.method not in {"GET", "HEAD", "OPTIONS"}:
            if request.headers.get("X-Workspace-Request") != "1":
                return jsonify(error="Missing workspace request header."), 403
            origin = request.headers.get("Origin")
            if origin and origin not in {"http://127.0.0.1:5173", "http://localhost:5173",
                                         "http://127.0.0.1:8766", "http://localhost:8766", request.host_url.rstrip("/")}:
                return jsonify(error="Unrecognized request origin."), 403

    @app.after_request
    def headers(response):
        if request.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
            if response.mimetype == 'application/json' and not response.direct_passthrough:
                response.vary.add('Accept-Encoding')
                if (request.method != 'HEAD' and not response.headers.get('Content-Encoding')
                        and request.accept_encodings['gzip'] > 0):
                    payload = response.get_data()
                    if len(payload) >= 4096:
                        compressed = gzip.compress(payload, compresslevel=1, mtime=0)
                        if len(compressed) < len(payload):
                            response.set_data(compressed)
                            response.headers['Content-Encoding'] = 'gzip'
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        return response

    @app.errorhandler(Exception)
    def failure(error):
        if isinstance(error, HTTPException):
            return jsonify(error=error.description), error.code
        if os.environ.get('RIEKE_DESKTOP_MODE') == '1':
            from workspace_desktop import DesktopProjectCompatibilityError
            if isinstance(error, DesktopProjectCompatibilityError):
                return jsonify(error=str(error), code=error.code, requires_migration=True,
                               migration_endpoint='/api/projects/migrate-source'), 409
        from workspace_frontend import ProjectHandoffUnavailable
        if isinstance(error, ProjectHandoffUnavailable):
            return jsonify(error=str(error), code='project_handoff_unavailable'), 409
        from disco.decisions.shared_tag_index import SharedTagsChanged
        if isinstance(error, (RevisionConflict, StaleWorkspace, SharedTagsChanged)):
            return jsonify(error=str(error), code="stale_workspace"), 409
        if isinstance(error, TraceWorkerUnavailable):
            return jsonify(error=str(error), code='trace_worker_unavailable', retryable=True), 503
        from workspace_service import WorkspaceNotReady, LockBusy
        if isinstance(error, WorkspaceNotReady):
            # Never served from the previous publication: reads stay refused.
            return jsonify(error=str(error), code=error.code, retryable=True), 503
        if isinstance(error, LockBusy) or (isinstance(error, RuntimeError) and getattr(type(error), 'code', None) == 'lock_busy'):
            return jsonify(error=str(error), code=error.code, retryable=True), 409
        if isinstance(error, (ValueError, KeyError, FileNotFoundError)):
            return jsonify(error=str(error)), 400
        incident = str(uuid.uuid4())
        folder = log_dir(project_dir, 'errors')
        (folder / (incident + ".txt")).write_text(traceback.format_exc())
        app.logger.exception("Workspace error %s", incident)
        return jsonify(error="Operation failed. No success was recorded. See the local error log.",
                       incident=incident), 500

    @app.get("/api/health")
    def health():
        from workspace_updates import release_metadata
        return jsonify(status="ready", project_uuid=service.project["project_uuid"],
                       app_release=release_metadata()['version'], project_path=str(project_dir),
                       backup=backup_status(), typed_index=typed_index_status())

    def typed_index_status():
        """Whether the typed metadata sidecar serves reads; the fallback is the native index."""
        if getattr(service, 'typed_index', None) is not None:
            return {'status': 'available'}
        refresh = getattr(service, 'last_successful_refresh', None) or {}
        return {'status': 'unavailable', 'reason': refresh.get('typed_metadata_index_error') or 'not built'}

    def backup_status():
        scheduler=app.extensions.get('backup_scheduler')
        return scheduler.status() if scheduler is not None else {'status':'unavailable'}

    @app.get('/api/backup/status')
    def backup_health():
        return jsonify(backup_status())

    @app.get('/api/metadata/status')
    def metadata_status():
        return jsonify(status='ready' if service._loaded else 'needs_refresh',
                       last_refresh=getattr(service, 'last_successful_refresh', None),
                       latest_attempt=getattr(service, 'last_refresh', None),
                       annotation_preparation=getattr(service,'annotation_preparation',None),
                       typed_index=typed_index_status())

    @app.get('/api/metadata/fields')
    def metadata_fields():
        if request.args:
            raise ValueError('Registered metadata fields do not accept display filters')
        with db_lock:
            return jsonify(service.metadata_fields())

    @app.post('/api/metadata/refresh')
    def refresh_metadata():
        if request.args or request.get_json(silent=True) != {}:
            raise ValueError('Metadata refresh accepts an empty JSON object')
        if not importing.acquire(blocking=False):
            raise StaleWorkspace('An import or metadata refresh is already running. Wait for it to finish.')
        started = time.perf_counter()
        try:
            with db_lock, data_stores.registration_locks():
                result = refresh_service()
                result = {**result, 'completed_at': now(),
                          'elapsed_seconds': round(time.perf_counter() - started, 3)}
                service.last_refresh = result
                service.last_successful_refresh = result
                warnings = []
                try:
                    record_event('metadata_refreshed', result)
                except Exception as error:
                    warnings.append('Metadata refreshed, but its SQL audit record could not be saved: ' + str(error))
                    app.logger.exception('Metadata refresh audit failed')
                voltage_preparation=app.extensions['cell_qc'].prepare_baselines()
                if voltage_preparation['status']=='failed':warnings.append('Supporting voltage preparation failed; retry from Cell QC.')
                preparation=prepare_annotations()
                if preparation['status']=='failed':warnings.append('Annotation preparation failed: '+preparation.get('reason',''))
                views=prepare_published_views()
                return jsonify(refresh=result, warnings=warnings, annotation_preparation=preparation,view_preparation=views)
        except Exception as error:
            with db_lock:
                try:
                    record_event('metadata_refresh_failed', {'error': str(error),
                        'elapsed_seconds': round(time.perf_counter() - started, 3)}, outcome='failed')
                except Exception:
                    app.logger.exception('Failed metadata refresh could not be added to SQL history')
            raise
        finally:
            importing.release()

    from workspace_launcher import register_project_routes
    register_project_routes(app, retinanalysis_dir=retinanalysis_dir, project_dir=project_dir)

    @app.post('/api/project/display-name')
    def project_display_name():
        body = request.get_json()
        name = body.get('display_name') if isinstance(body, dict) else None
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 200:
            raise ValueError('Project display name must contain 1–200 characters')
        with db_lock:
            path = project_dir / 'project.json'
            before = json.loads(path.read_text())
            if before.get('project_uuid') != service.project['project_uuid']:
                raise StaleWorkspace('Project identity changed; restart the workspace')
            after = {**before, 'display_name': name.strip()}
            if before != after:
                write_json(path, after)
                try:
                    record_event('project_display_name_changed', {'before': before.get('display_name', before.get('name')),
                        'after': name.strip()})
                except Exception:
                    write_json(path, before)
                    raise
                service.project = after
            return jsonify(project=after)

    @app.post('/api/protocols/<protocol_uuid>/display-name')
    def protocol_display_name(protocol_uuid):
        body = explorer_request({'name', 'expected_name'}, {'name', 'expected_name'})
        name = body['name']
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 120 or any(ord(c) < 32 for c in name):
            raise ValueError('Protocol name must contain 1–120 characters without control characters')
        with db_lock:
            entry = service.protocols[protocol_uuid]
            path = entry['file']
            if path.is_symlink() or path.parent.resolve() != (project_dir / 'protocols').resolve():
                raise ValueError('Protocol manifest must be a regular managed file')
            before = json.loads(path.read_text())
            if before != entry['definition'] or (before['name'] != body['expected_name'] and before['name'] != name.strip()):
                raise StaleWorkspace('Protocol changed. Refresh before renaming.')
            after = {**before, 'name': name.strip()}
            if before != after:
                from workspace_service import publish_frozen
                protocols = {**service.protocols, protocol_uuid: {**entry, 'definition': after}}
                frozen_protocols = publish_frozen(protocols)
                write_json(path, after)
                try:
                    record_event('protocol_display_name_changed', {'protocol_uuid': protocol_uuid,
                        'before': before['name'], 'after': after['name']})
                except Exception:
                    write_json(path, before)
                    raise
                # Native protocol entries are immutable publication snapshots.
                # Replace the map only after persistence/audit succeeds so the
                # publication serial retires prepared summaries and search labels.
                service.protocols = frozen_protocols if frozen_protocols is not None else protocols
            return jsonify(protocol_uuid=protocol_uuid, name=after['name'])

    @app.get('/api/storage')
    def storage_overview():
        return jsonify(storage.describe(service.config, service.sources))

    @app.get('/api/files')
    def project_files():
        if set(request.args) - {'path', 'offset', 'limit'}:
            raise ValueError('Unknown file inventory option')
        return jsonify(storage.files(request.args.get('path', ''),
                        int(request.args.get('offset', 0)), int(request.args.get('limit', 100))))

    @app.get('/api/data-stores')
    def data_store_inventory():
        if request.args:
            raise ValueError('Unknown data store inventory option')
        with db_lock, data_stores.registration_locks():
            return jsonify(data_stores.inventory())

    @app.get('/api/data-stores/<source_sha256>')
    def data_store_detail(source_sha256):
        if request.args:
            raise ValueError('Unknown data store detail option')
        with db_lock, data_stores.registration_locks():
            return jsonify(data_stores.detail(source_sha256))

    @app.get('/api/data-stores/<source_sha256>/events')
    def data_store_events(source_sha256):
        if set(request.args) - {'limit', 'offset'}:
            raise ValueError('Unknown source history pagination option')
        with db_lock, data_stores.registration_locks():
            return jsonify(data_stores.events(source_sha256, int(request.args.get('limit', 50)),
                                              int(request.args.get('offset', 0))))

    @app.post('/api/data-stores/<source_sha256>/state')
    def data_store_state(source_sha256):
        body = request.get_json()
        if request.args or not isinstance(body, dict) or set(body) - {'action', 'expected_version', 'actor', 'reason'} or isinstance(body, dict) and not {'action', 'expected_version', 'reason'} <= set(body):
            raise ValueError('Lifecycle changes require action, expected_version and reason; actor is an optional client claim')
        with db_lock:
            return jsonify(data_stores.transition(source_sha256, **body))

    @app.get('/api/data-stores/<source_sha256>/deletion')
    def describe_data_store_deletion(source_sha256):
        if request.args:
            raise ValueError('Deletion confirmation takes no query options')
        from disco.projects.datastore_deletion import DataStoreDeletion
        with db_lock, data_stores.registration_locks():
            return jsonify(DataStoreDeletion(data_stores).describe(source_sha256))

    @app.post('/api/data-stores/<source_sha256>/delete')
    def delete_data_store(source_sha256):
        body = request.get_json()
        if request.args or not isinstance(body, dict) or set(body) != {'confirmed', 'expected_revision'}:
            raise ValueError('Deletion requires confirmed and expected_revision')
        if not importing.acquire(blocking=False):
            raise StaleWorkspace('An import or metadata refresh is running; wait before deleting')
        try:
            from disco.projects.datastore_deletion import DataStoreDeletion
            with db_lock:
                try:
                    result = DataStoreDeletion(data_stores).delete(source_sha256, body['expected_revision'], confirmed=body['confirmed'])
                except Exception:
                    # Cleanup may fail after SQL committed. Invalidate live read
                    # models before returning the visible, retryable failure.
                    with contextlib.suppress(Exception):
                        try:
                            service.refresh()
                        except (OSError, ValueError) as error:
                            service.manager_recovery(error)
                    raise
                try:
                    service.refresh()
                    prepare_annotations()
                    result['view_preparation']=prepare_published_views()
                except (OSError, ValueError) as error:
                    service.manager_recovery(error)
                    result['workspace_validation_error'] = str(error)
                return jsonify(result)
        finally:
            importing.release()

    def propagation_plan(source_sha256):
        plan = data_stores.propagation_preview(source_sha256)
        for item in plan['protocols']:
            _, _, query_revision = state(item['protocol_uuid'])
            if item.get('view_adaptation'):
                item['preview']['view_adaptation'] = copy.deepcopy(item['view_adaptation'])
            item['expected_query_revision'] = query_revision
            item['diff_counts'] = {key: len(value) for key, value in item['diff'].items()}
            item['next_count'] = item['preview']['matched_count']
            item['previous_count'] = item['next_count'] - item['diff_counts']['added'] + item['diff_counts']['removed']
            item['can_apply'] = any(item['diff_counts'].values())
            item['expected_preview_revision'] = checksum({
                'source_sha256': source_sha256, 'source_scope_revision': plan['source_scope']['revision'],
                'protocol_uuid': item['protocol_uuid'], 'query_revision': query_revision,
                'binding_version': item['binding_version'], 'predicate': item['predicate'],
                'splits': item['splits'], 'view_adaptation': item.get('view_adaptation'), 'membership': item['preview']['membership'], 'diff': item['diff']})
        return plan

    @app.post('/api/data-stores/<source_sha256>/propagation-preview')
    def preview_source_propagation(source_sha256):
        body = request.get_json()
        if request.args or body != {}:
            raise ValueError('Propagation preview takes an empty JSON object')
        with db_lock, data_stores.registration_locks():
            plan = propagation_plan(source_sha256)
            return jsonify({**plan, 'protocols': [{key: value for key, value in item.items()
                if key not in {'preview', 'expected_query_revision'}} for item in plan['protocols']]})

    @app.post('/api/data-stores/<source_sha256>/propagate')
    def apply_source_propagation(source_sha256):
        body = request.get_json()
        if (request.args or not isinstance(body, dict) or
                set(body) != {'protocol_uuid', 'expected_preview_revision'} or
                not isinstance(body['protocol_uuid'], str) or not isinstance(body['expected_preview_revision'], str)):
            raise ValueError('Propagation requires a protocol UUID and the exact preview revision')
        with db_lock, data_stores.registration_locks():
            refresh_service()
            plan = propagation_plan(source_sha256)
            item = next((item for item in plan['protocols'] if item['protocol_uuid'] == body['protocol_uuid']), None)
            if item is None or item['expected_preview_revision'] != body['expected_preview_revision']:
                raise StaleWorkspace('Source eligibility, data or curation changed. Preview propagation again before applying.')
            if not item['can_apply']:
                raise ValueError('This protocol is already up to date')
            record, saved = explorer_history.create_and_bind(item['preview'], service.sources,
                project_dir / 'catalog.json', os.environ.get('USER', 'local-user'),
                protocol_uuid=item['protocol_uuid'], expected_version=item['binding_version'],
                expected_query_revision=item['expected_query_revision'],
                current_query_revision=revision_guard(item['protocol_uuid']),
                diff=item['diff'], previous_count=item['previous_count'], diff_summary=item['diff_summary'],
                name=item['name'], parent_revision_uuid=item['current_revision_uuid'])
            return jsonify(protocol_uuid=item['protocol_uuid'], revision_uuid=record['revision_uuid'],
                binding_version=saved['version'], event_uuid=saved['event_uuid'], diff_counts=item['diff_counts'],
                previous_count=item['previous_count'], next_count=item['next_count'])

    @app.get('/api/project/presentation')
    def project_presentation():
        from disco.projects.presentation_cache import load_overview
        if request.args:
            raise ValueError('Project presentation accepts no parameters')
        return jsonify(load_overview(project_dir, expected_uuid=service.project['project_uuid']))

    saved_overview = {}

    overview_bytes = {}

    def overview_response(payload):
        # An incremental overview shares its assembled cells list until any
        # component changes; with identical live events/exports, the encoded
        # response (and display projection) are identical too.
        cached = overview_bytes.get('value')
        if (cached is not None and payload.get('cells') is cached[0]
                and payload.get('events') == cached[1] and payload.get('exports') == cached[2]):
            return app.response_class(cached[3], mimetype=app.json.mimetype)
        response = _overview_response(payload)
        if isinstance(payload.get('cells'), list) and overview_parts.get('assembled') is not None \
                and payload['cells'] is overview_parts['assembled'][1].get('cells'):
            overview_bytes['value'] = (payload['cells'], copy.deepcopy(payload.get('events')),
                                       copy.deepcopy(payload.get('exports')), response.get_data())
        return response

    def _overview_response(payload):
        # The display cache is rewritten only when its projection changes.
        from disco.projects.presentation_cache import save_overview, display_overview
        try:
            display = display_overview(payload)
        except (ValueError, TypeError, KeyError, AttributeError):
            display = None
        if display is None or display != saved_overview.get('display'):
            saved_overview['display'] = display if save_overview(project_dir, payload) else None
        return jsonify(payload)

    @app.get("/api/overview")
    def overview():
        cells_window=cell_page()
        with db_lock, read_contract():
            if overview_guard() is not None and getattr(service,'_recovery_tracker',None) is not None:
                payload,reason=prepared_overview_payload(None,cells_window)
                return overview_preparing(reason) if payload is None else jsonify(payload)
            native=native_overview(cells_window)
            if native is not None:
                if cells_window is None:return overview_response(native)
                if 'cells_total' in native:return jsonify(native)
                # Memoized fallback: full payload (display cache as before), then a window.
                overview_response(native)
                return jsonify(window_cells(native,cells_window))
            payload = copy.deepcopy(service.overview())
            memberships = {}
            export_memberships = store.export_memberships()
            for protocol in payload["protocols"]:
                details = enrich_protocol({"counts": protocol["counts"]}, protocol["protocol_uuid"], {}, export_memberships)
                protocol.update(counts=details["counts"], query_revision=details["query_revision"], binding=details["binding"])
                _, decisions, _ = state(protocol["protocol_uuid"])
                for key, decision in decisions.items():
                    memberships.setdefault(key, []).append(decision)
            approved = {key for key, decisions in memberships.items()
                        if all(d["review_state"] == "approved" for d in decisions)}
            exported_ids = set(export_memberships) & set(service.rows)
            payload["counts"].update(exported=len(exported_ids), reviewed=len(approved), approved=len(approved),
                                     unreviewed=payload["counts"]["epochs"] - len(approved))
            cell_counts = summarize_cell_membership(service.rows.values(), approved, exported_ids, source_metadata=recording_sources())
            for cell in payload['cells']:
                cell.update(cell_counts[cell['cell_uuid']])
            add_cell_annotations(payload.get('cells',[]))
            if shared_annotations:
                summary=shared_annotations.summary(service.rows.values())
                payload['counts'].update({key:summary[key] for key in ('shared_tagged_cells','shared_tagged_epochs')})
                payload['annotation_summary']={key:summary[key] for key in ('tags','total_tags','truncated')}
            payload["exports"] = store.list_dataset_revisions()
            if cells_window is None:return overview_response(payload)
            overview_response(payload)
            return jsonify(window_cells(payload,cells_window))

    @app.get('/api/tags')
    def tags():
        if set(request.args) - {'q','limit'} or any(len(request.args.getlist(key)) != 1 for key in request.args):
            raise ValueError('Tag suggestions accept one q and one limit parameter only')
        raw_limit = request.args.get('limit','30')
        if not raw_limit.isascii() or not raw_limit.isdecimal() or len(raw_limit)>3:
            raise ValueError('Tag suggestion limit must be an integer from 1 to 100')
        with db_lock:
            tracker=getattr(service,'_recovery_tracker',None)
            if tracker is not None:store.recovery_tracker=tracker
            return jsonify(store.tag_suggestions(request.args.get('q',''),int(raw_limit)))

    @app.get('/api/protocols/<protocol_uuid>/recording-sizes')
    def protocol_recording_sizes(protocol_uuid):
        if request.args:raise ValueError('Unknown recording size option')
        with db_lock:
            result=service.query_result(protocol_uuid)
            identities=sorted({service.rows[item['uuid']]['source_sha256'] for item in result['epochs']})
            with data_stores.registration_locks(identities):
                return jsonify(data_stores.recording_sizes(identities))

    protocol_overview_memo={}
    app.extensions['protocol_overview_memo']=protocol_overview_memo

    @app.get('/api/protocols/<protocol_uuid>/overview')
    def protocol_overview(protocol_uuid):
        """Cohort-only summary, conditionally reused after exact freshness checks.

        Cross-protocol cell links belong to project navigation. They are absent
        here, not replaced by a falsely complete list. Legacy/custom readers
        keep their full policy and never issue a conditional reuse receipt.
        """
        protocol_uuid=str(uuid.UUID(protocol_uuid))
        cells_window=cell_page()
        with db_lock:
            query_filters=filters({'cells_limit','cells_after'})
            if not query_filters and overview_guard() is not None and getattr(service,'_recovery_tracker',None) is not None:
                payload,reason=prepared_overview_payload(protocol_uuid,cells_window)
                if payload is None:return overview_preparing(reason)
                etag=checksum({'projection':'prepared-overview-v1','protocol':protocol_uuid,
                    'query':payload['query_revision'],'watermark':prepared_overview['model'].watermark,'duration':prepared_overview['model'].duration_serial,'page':cells_window})
                response=app.response_class(status=304) if request.headers.get('If-None-Match')=='"'+etag+'"' else jsonify(payload)
                response.set_etag(etag);response.headers['Cache-Control']='no-store';return response
            native_exports=(type(store) is CurationStore
                and getattr(store.export_memberships,'__func__',None) is CurationStore.export_memberships
                and getattr(store.protocol_export_status,'__func__',None) is CurationStore.protocol_export_status)
            context=selected_state.native_context(protocol_uuid) if native_exports else None
            proof=selected_state.native_cache.get(protocol_uuid) if context is not None else None
            if proof is None:context=None
            etag=None
            if context is not None:
                from workspace_protocol_state import proof_members
                members=proof_members(proof)
                # The export signature keys the ETag; the protocol's exported
                # set (O(members)) is built only when the memo misses.
                _,signature=store.protocol_export_status(protocol_uuid,())
                rig_token=recording_rig_token(members)
                # The summary shows tag counts; v4 revisions omit shared tags.
                etag=checksum({'projection':'protocol-overview-v2','query':context['query_revision'],'recording_rigs':rig_token,
                               'exports':signature,'filters':query_filters,'annotations':annotation_generation(context['generation'])})
                # Each cell window has its own validator; the memo keeps the full payload.
                response_etag=etag if cells_window is None else checksum({'overview':etag,'cells_limit':cells_window[0],
                                                                          'cells_after':cells_window[1]})
                unchanged=request.headers.get('If-None-Match')=='"'+response_etag+'"'
                # The ETag names every input of this payload (protocol revision,
                # shared-tag generation, exports, rigs, filters): reuse it per tag.
                memo=protocol_overview_memo.get(protocol_uuid)
                payload=None if unchanged else memo[1] if memo is not None and memo[0]==etag else None
                if payload is None and not unchanged:
                    exported,current=store.protocol_export_status(protocol_uuid,members)
                    if current!=signature:
                        raise StaleWorkspace('Protocol summary changed while reading. Refresh and retry.')
                    payload=native_protocol_summary(protocol_uuid,query_filters,cross_protocols=False,exported_ids=exported)
                after=selected_state.native_context(protocol_uuid)
                _,after_signature=store.protocol_export_status(protocol_uuid,())
                if (not same_protocol_state(after,context) or after_signature!=signature or recording_rig_token(members)!=rig_token):
                    raise StaleWorkspace('Protocol summary changed while reading. Refresh and retry.')
                if payload is not None:
                    protocol_overview_memo.pop(protocol_uuid,None)
                    protocol_overview_memo[protocol_uuid]=(etag,payload)
                    while len(protocol_overview_memo)>8:
                        protocol_overview_memo.pop(next(iter(protocol_overview_memo)))
                response=app.response_class(status=304) if unchanged else jsonify(window_cells(payload,cells_window))
                response.set_etag(response_etag)
            else:
                payload=enrich_protocol(copy.deepcopy(service.protocol(protocol_uuid,query_filters)),protocol_uuid,query_filters)
                for cell in payload.get('cells',[]):cell.pop('protocol_uuids',None)
                response=jsonify(window_cells(payload,cells_window))
            response.headers['Cache-Control']='no-store'
            return response

    @app.get("/api/protocols/<protocol_uuid>")
    def protocol(protocol_uuid):
        projection=request.args.get('projection')
        if projection is not None:
            if projection!='browse' or len(request.args.getlist('projection'))!=1 or set(request.args)!={'projection'}:
                raise ValueError('Browse projection requires one projection=browse option and no filters')
            # The descriptor never replaces a fresh bounded page or its action
            # receipt. Native reads retain opening/closing authority checks;
            # custom and legacy adapters keep their exact full-state oracle.
            with db_lock, selected_state.native_read(protocol_uuid,provider=page_curation_provider) as native:
                before=(native.context['query_revision'],native.context['binding_version']) if native is not None else selected_state.read_selected(protocol_uuid,[])[1:]
                browse=getattr(service,'protocol_browse',None)
                payload=browse(protocol_uuid) if callable(browse) else None
                if payload is None:
                    payload=enrich_protocol(copy.deepcopy(service.protocol(protocol_uuid,{})),protocol_uuid,{})
                binding=payload.get('binding')
                if (binding or {}).get('version',0)!=before[1]:
                    raise StaleWorkspace('Protocol binding changed while opening this view. Refresh and retry.')
                allowed=('definition','starter_query','effective_query','binding','selection_options','groups','source_eligibility')
                payload={key:payload[key] for key in allowed if key in payload}
                payload['binding']=compact_binding(binding)
                payload.update(query_revision=before[0],expected_query_revision=before[0],expected_binding_version=before[1])
                if native_state_contract(before[0]):payload['query_revision_contract']=native_state_contract(before[0])
                if native is None and selected_state.read_selected(protocol_uuid,[])[1:]!=before:
                    raise StaleWorkspace('Protocol changed while opening this view. Refresh and retry.')
                return jsonify(payload)
        with db_lock, read_contract():
            query_filters=filters()
            from disco.metadata.explore_queries import generation
            context={'protocol_uuid':protocol_uuid,'filters':query_filters}
            before=generation(service,context) if 'metadata_predicate' in query_filters else None
            native=native_protocol_summary(protocol_uuid,query_filters)
            payload=native if native is not None else enrich_protocol(copy.deepcopy(service.protocol(protocol_uuid,query_filters)),protocol_uuid,query_filters)
            if before is not None and before!=generation(service,context):
                raise StaleWorkspace('Scoped annotations changed while reading this summary. Refresh and retry.')
            return jsonify(payload)

    def tree_layout_store():
        if 'tree_layouts' not in app.extensions:
            from disco.navigation.tree_layouts import TreeLayouts
            app.extensions['tree_layouts'] = TreeLayouts(store)
        return app.extensions['tree_layouts']

    @app.route("/api/protocols/<protocol_uuid>/tree-layout", methods=["GET", "PUT"])
    def protocol_tree_layout(protocol_uuid):
        with db_lock:
            result = service.query_result(protocol_uuid)  # Validate project membership first.
            layouts = tree_layout_store()
            if request.args:
                raise ValueError('Tree layouts belong to the complete protocol, not a filtered cell')
            if request.method == 'GET':
                saved = layouts.read(protocol_uuid)
                if saved:
                    return jsonify(saved)
                definition = service.protocols[protocol_uuid]['definition']
                fallback = result.get('dataset_binding', {}).get('splits')
                fields = fallback.split(',') if fallback is not None else definition.get('view', {}).get('group_by', ['date', 'cell', 'block'])
                fields = service.validate_tree_splits(protocol_uuid, ','.join(fields))
                return jsonify(project_uuid=service.project['project_uuid'], protocol_uuid=protocol_uuid,
                               split_order=[field.strip() for field in fields if field.strip()], version=0)
            body = request.get_json()
            if not isinstance(body, dict) or set(body) != {'split_order', 'expected_version'}:
                raise ValueError('Tree layout requires split_order and expected_version')
            fields = body['split_order']
            if not isinstance(fields, list) or any(not isinstance(field, str) for field in fields):
                raise ValueError('Tree split order must be an array of field IDs')
            validated = service.validate_tree_splits(protocol_uuid, ','.join(fields))
            if validated != fields:
                raise ValueError('Tree fields must use their exact registered identifiers')
            return jsonify(layouts.save(protocol_uuid, fields, body['expected_version'],
                                        os.environ.get('USER', 'local-user')))

    def main_trace_display_available():
        # Consult the current sealed reader identities at use time. A custom
        # page, serializer, recording reader or source policy cannot opt in.
        return (type(service) is WorkspaceService and type(app.json) is ExactMetadataJSON
                and selected_state._native_contract() and app.extensions['trace_views'].canonical_main_reader())

    @app.get("/api/protocols/<protocol_uuid>/epochs")
    def epoch_page(protocol_uuid):
        include_cells=request.args.get('include_cells','false')
        if len(request.args.getlist('include_cells'))>1 or include_cells not in ('true','false'):
            raise ValueError('include_cells must be true or false')
        selection_receipt=request.args.get('selection_receipt','false')
        if len(request.args.getlist('selection_receipt'))>1 or selection_receipt not in ('true','false'):
            raise ValueError('selection_receipt must be true or false')
        cells_window=cell_page()
        if cells_window is not None and include_cells!='true':
            raise ValueError('cells_limit requires include_cells=true')
        with db_lock, selected_state.native_read(protocol_uuid,provider=page_curation_provider) as native:
            tracker=getattr(store,'state_generation',None)
            page_generation=tracker.token(protocol_uuid) if tracker and native is None else None
            arguments={'anchor_uuid':request.args.get('anchor_uuid')}
            if native is not None:arguments['include_curation']=False
            if include_cells=='true':arguments['include_cells']=True
            if cells_window is not None:arguments['cells_page']=cells_window
            query_filters=filters({'anchor_uuid','include_cells','cells_limit','cells_after','selection_receipt'})
            from disco.metadata.explore_queries import generation
            scoped_context={'protocol_uuid':protocol_uuid,'filters':query_filters}
            scoped_generation=generation(service,scoped_context) if 'metadata_predicate' in query_filters or selection_receipt=='true' else None
            page = service.epoch_page(protocol_uuid, query_filters, int(request.args.get("offset", 0)),
                                      int(request.args.get("limit", 80)), **arguments)
            shared_receipt=page.pop('_shared_annotation_generation',None)
            identities=[row['epoch_uuid'] for row in page['epochs']]
            if native is None:
                curation, revision, binding_version = selected_state.read_selected(protocol_uuid,identities)
            else:
                curation=native.selected(identities);revision=native.context['query_revision']
                binding_version=native.context['binding_version']
            page = copy.deepcopy(page)
            page.pop('main_trace_display', None)
            if main_trace_display_available():
                page['main_trace_display'] = True
            memberships = store.export_memberships
            count_reader = getattr(store, 'export_link_counts', None)
            if (getattr(memberships, '__func__', None) is CurationStore.export_memberships
                    and callable(count_reader)):
                export_counts = count_reader(identities)
            else:
                # Injected stores may narrow visible export links. Preserve their
                # existing snapshot policy instead of reading the native index.
                export_memberships = memberships()
                export_counts = {key: len(export_memberships.get(key, ())) for key in identities}
            shared=shared_annotations.for_epochs([service.rows[row['epoch_uuid']] for row in page['epochs']]) if shared_annotations else {}
            for row in page["epochs"]:
                if shared:row['annotations']=shared[row['epoch_uuid']]
                row["curation"] = status(curation[row["epoch_uuid"]])
                row["export_count"] = export_counts[row["epoch_uuid"]]
            page["query_revision"] = revision
            page['expected_binding_version']=binding_version
            if native_state_contract(revision):page['query_revision_contract']=native_state_contract(revision)
            if page_generation is not None and tracker.token(protocol_uuid)!=page_generation:
                raise StaleWorkspace('Saved annotations changed while reading this page. Refresh and retry.')
            if shared_receipt is not None and (not native.accepts_shared(shared_receipt) if native is not None
                    else shared_annotations.state_generation.token()!=shared_receipt):
                raise StaleWorkspace('Shared annotations changed while reading this page. Refresh and retry.')
            if scoped_generation is not None and scoped_generation!=generation(service,scoped_context):
                raise StaleWorkspace('Scoped annotations changed while reading this page. Refresh and retry.')
            if selection_receipt=='true':
                # Curation revisions deliberately omit shared-tag generations.
                # Complete selection needs a separate cross-page scope witness.
                page['selection_revision']=checksum({'protocol_uuid':protocol_uuid,'filters':query_filters,
                    'generation':scoped_generation,'query_revision':revision,'binding_version':binding_version})
            return jsonify(page)

    @app.get("/api/protocols/<protocol_uuid>/tree")
    def tree(protocol_uuid):
        with db_lock:
            return jsonify(service.tree(protocol_uuid, filters(), request.args.get("splits", service.query_result(protocol_uuid).get("dataset_binding", {}).get("splits", "date, cell, block"))))

    @app.get("/api/protocols/<protocol_uuid>/tree-fields")
    def tree_fields(protocol_uuid):
        with db_lock:
            return jsonify(service.tree_fields(protocol_uuid, filters(), splits=request.args.get('splits')))

    @app.get("/api/explore/tree-fields")
    def explore_fields():
        with db_lock, data_stores.registration_locks():
            return jsonify(service.tree_fields(None, filters(), splits=request.args.get('splits')))

    @app.get("/api/explore/tree")
    def explore_tree():
        with db_lock, data_stores.registration_locks():
            return jsonify(service.tree(None, filters(), request.args.get("splits", "date,protocol,cell")))

    def explorer_request(allowed, required):
        if request.args:
            raise ValueError('Explorer predicate requests do not accept URL filters')
        if request.content_length is not None and request.content_length > 65536:
            raise ValueError('Predicate request exceeds 64 KiB')
        try:
            body = request.get_json()
        except (RecursionError, OverflowError) as error:
            raise ValueError('Predicate JSON nesting or numeric value exceeds limits') from error
        if not isinstance(body, dict) or set(body) - allowed or required - set(body):
            raise ValueError('Malformed explorer predicate request or unsupported fields')
        return body

    from disco.metadata.explore_queries import register_explore_query_routes
    register_explore_query_routes(app, service, db_lock, data_stores.registration_locks, explorer_request)

    @app.get('/api/explore/predicate-fields')
    def explorer_predicate_fields():
        if request.args:
            raise ValueError('Predicate fields describe the whole main catalog')
        with db_lock, data_stores.registration_locks(), read_contract():
            return jsonify(service.predicate_fields())

    @app.post('/api/explore/preview')
    def explorer_preview():
        body = explorer_request({'predicate', 'splits', 'summary_only', 'catalog_summary', 'baseline_revision_uuid', 'focused_uuid'}, {'predicate', 'splits'})
        if type(body.get('summary_only', False)) is not bool:
            raise ValueError('summary_only must be a boolean')
        for key in ('baseline_revision_uuid', 'focused_uuid'):
            if key in body:
                if not isinstance(body[key], str):
                    raise ValueError(key + ' must be a UUID string')
                body[key] = str(uuid.UUID(body[key]))
        with db_lock, data_stores.registration_locks(), annotation_locks(service, body['predicate']):
            # A plain summary-only preview needs no membership: it is counted.
            membership = not body.get('summary_only', False) or 'baseline_revision_uuid' in body or 'focused_uuid' in body
            preview = service.explore_preview(body['predicate'], body['splits'], include_tree=not body.get('summary_only', False),
                include_catalog_summary=inline_catalog(body), include_membership=membership)
            if 'baseline_revision_uuid' in body:
                baseline = explorer_history.get(body['baseline_revision_uuid'])['recipe']
                before = {item['uuid']: item['metadata_hash'] for item in baseline['epochs']}
                after = {item['uuid']: item['metadata_hash'] for item in preview['membership']}
                preview['baseline_diff'] = {'added': len(after.keys() - before.keys()), 'removed': len(before.keys() - after.keys()),
                    'changed': sum(before[key] != after[key] for key in before.keys() & after.keys())}
                if preview.get('annotation_scope') or baseline.get('annotation_scope'):
                    preview['baseline_diff']['annotation_changed'] = (preview.get('annotation_scope', {}).get('revision') != baseline.get('annotation_scope', {}).get('revision'))
            if 'focused_uuid' in body:
                focused = str(uuid.UUID(body['focused_uuid']))
                preview['focused_in_scope'] = any(item['uuid'] == focused for item in preview['membership'])
                preview['focused_uuid'] = focused
            return jsonify(compact_preview(preview) if body.get('summary_only') else preview)

    def inline_catalog(body):
        """Scoped catalog statistics only for rendered trees (summary_only false).

        Summary-only results never compute statistics; one summary job follows
        the query. ``catalog_summary`` is accepted as a deprecated boolean and
        no longer changes a summary-only response.
        """
        if 'catalog_summary' in body and type(body['catalog_summary']) is not bool:
            raise ValueError('catalog_summary must be a boolean')
        return False if body.get('summary_only', False) else body.get('catalog_summary', True)

    def compact_annotations(scope):
        result={**scope, 'protocols': [{**{key:value for key,value in protocol.items() if key != 'records'},
                                      'record_count': len(protocol['records']) if 'records' in protocol else protocol.get('record_count', 0)}
                                     for protocol in scope.get('protocols', [])]}
        if 'shared' in result:
            result['shared']={key:value for key,value in scope['shared'].items() if key!='records'}
            result['shared']['record_count']=len(scope['shared'].get('records',[]))
        return result

    def compact_binding(binding):
        if binding is None:
            return None
        return {**binding, **({'annotation_scope': compact_annotations(binding['annotation_scope'])}
                            if binding.get('annotation_scope') else {})}

    def compact_preview(preview):
        result = {key: value for key, value in preview.items() if key != 'membership'}
        if result.get('annotation_scope'):
            result['annotation_scope'] = compact_annotations(result['annotation_scope'])
        return result

    def compact_revision(result):
        recipe = result['recipe']
        compact = {**result, 'recipe': {**{key: value for key, value in recipe.items() if key not in {'epochs', 'diff', 'content_sha256'}},
                                    'summary_only': True, 'full_recipe_sha256': recipe.get('content_sha256'),
                                    'epoch_count': len(recipe['epochs'])}}
        if compact['recipe'].get('annotation_scope'):
            compact['recipe']['annotation_scope'] = compact_annotations(compact['recipe']['annotation_scope'])
        return compact

    @app.post('/api/explore/revisions')
    def explorer_apply():
        body = explorer_request({'predicate', 'splits', 'name', 'parent_revision_uuid', 'summary_only', 'catalog_summary'}, {'predicate', 'splits'})
        if type(body.get('summary_only', False)) is not bool:
            raise ValueError('summary_only must be a boolean')
        with db_lock, data_stores.registration_locks(), annotation_locks(service, body['predicate']):
            verify_service_sources()
            preview = service.explore_preview(body['predicate'], body['splits'], include_tree=not body.get('summary_only', False), include_catalog_summary=inline_catalog(body))
            result = explorer_history.create(preview, service.sources, project_dir / 'catalog.json',
                os.environ.get('USER', 'local-user'), name=body.get('name'),
                parent_revision_uuid=body.get('parent_revision_uuid'))
            if body.get('summary_only'):
                preview['baseline_diff'] = {'added': 0, 'removed': 0, 'changed': 0}
            return jsonify(**(compact_revision(result) if body.get('summary_only') else result),
                           preview=compact_preview(preview) if body.get('summary_only') else preview), 201

    def search_preset_store():
        if 'search_presets' not in app.extensions:
            from disco.navigation.search_presets import SearchPresets
            from disco.navigation.predicates import reinterpretation_required
            app.extensions['search_presets'] = SearchPresets(store, superseded=reinterpretation_required)
        return app.extensions['search_presets']

    @app.post('/api/search-presets/resolve')
    def resolve_search_preset():
        body = explorer_request({'predicate'}, {'predicate'})
        with db_lock:
            validated, _, _ = service.match_predicate(body['predicate'], [])
            return jsonify(preset=search_preset_store().resolve(validated))

    @app.get('/api/search-presets/<preset_uuid>/versions')
    def search_preset_versions(preset_uuid):
        if set(request.args) - {'limit', 'offset'}:
            raise ValueError('Unsupported version pagination option')
        with db_lock:
            return jsonify(search_preset_store().versions(str(uuid.UUID(preset_uuid)),
                int(request.args.get('limit',20)), int(request.args.get('offset',0))))

    @app.post('/api/explore/run')
    def run_search_query():
        body = explorer_request({'predicate', 'splits', 'catalog_summary'}, {'predicate', 'splits'})
        with db_lock, data_stores.registration_locks(), annotation_locks(service, body['predicate']):
            # A run records counts and the tree revision, not membership: count it
            # on the typed index when it can be proven, else take the exact path.
            counted = getattr(service, 'run_summary', None)
            inline_catalog(body)  # validates the deprecated flag; runs never compute statistics
            preview = counted(body['predicate'], body['splits']) if counted is not None else None
            if preview is None:
                preview = service.explore_preview(body['predicate'], body['splits'], include_tree=False, include_catalog_summary=False)
            result = search_preset_store().record_run(preview, service.rows, os.environ.get('USER', 'local-user'))
            return jsonify(**{key: value for key, value in compact_preview(preview).items() if key != 'cell_count'}, last_run=result)

    @app.route('/api/search-presets', methods=['GET', 'POST'])
    @app.route('/api/search-presets/<preset_uuid>', methods=['GET', 'PUT'])
    def search_presets(preset_uuid=None):
        body = None
        if request.method != 'GET':
            if not request.is_json:
                raise ValueError('Saved query requests require JSON')
            raw = request.stream.read(65537)
            if len(raw) > 65536:
                raise ValueError('Saved query request exceeds 64 KiB')
            try:
                body = json.loads(raw)
            except (ValueError, RecursionError, OverflowError) as error:
                raise ValueError('Saved query JSON is invalid or exceeds nesting limits') from error
        with db_lock:
            presets = search_preset_store()
            if request.method == 'GET':
                if preset_uuid:
                    if request.args:
                        raise ValueError('Preset detail does not accept query options')
                    return jsonify(presets.read(preset_uuid))
                if set(request.args) - {'limit', 'offset'}:
                    raise ValueError('Unsupported preset pagination option')
                return jsonify(presets.list(int(request.args.get('limit', 100)), int(request.args.get('offset', 0))))
            if request.args:
                raise ValueError('Preset writes do not accept query options')
            presets.validate(body, update=preset_uuid is not None)
            # Validate query methods against the catalog without loading traces or
            # materializing any selection. Membership is always determined at run time.
            validated, _, _ = service.match_predicate(body['predicate'], [])
            fields = service.validate_tree_splits(None, body['splits'])
            body = {**body, 'predicate': validated, 'splits': ','.join(fields)}
            result = presets.save(body, os.environ.get('USER', 'local-user'), preset_uuid)
            return jsonify(result), 200 if preset_uuid or result.get('reused') else 201

    @app.get('/api/search-presets/<preset_uuid>/download')
    def download_search_preset(preset_uuid):
        if set(request.args) != {'version'} or len(request.args.getlist('version')) != 1:
            raise ValueError('Choose an exact saved query version to download')
        version = int(request.args['version'])
        with db_lock:
            presets = search_preset_store()
            presets.read(preset_uuid)
            rows = (presets.Version & dict(project_uuid=store.project_uuid,
                       preset_uuid=str(uuid.UUID(preset_uuid)), version=version)).to_dicts()
            if not rows:
                raise KeyError('Saved query version not found')
            response = jsonify(rows[0]['recipe'])
            response.headers['Content-Disposition'] = f'attachment; filename="query-{preset_uuid}-v{version}.json"'
            response.headers['Cache-Control'] = 'no-store'
            return response

    @app.get('/api/search-presets/<preset_uuid>/versions/<int:version>')
    def search_preset_version(preset_uuid, version):
        if request.args:
            raise ValueError('Preset versions do not accept query options')
        with db_lock:
            presets = search_preset_store()
            presets.read(preset_uuid)
            rows = (presets.Version & dict(project_uuid=store.project_uuid,
                       preset_uuid=str(uuid.UUID(preset_uuid)), version=version)).to_dicts()
            if not rows:
                raise KeyError('Saved query version not found')
            return jsonify(rows[0]['recipe'])

    @app.get('/api/explore/revisions')
    def explorer_revisions():
        if set(request.args) - {'limit', 'offset'}:
            raise ValueError('Unsupported revision pagination option')
        with db_lock:
            return jsonify(explorer_history.list(int(request.args.get('limit', 20)), int(request.args.get('offset', 0))))

    @app.get('/api/explore/revisions/<revision_uuid>')
    def explorer_revision(revision_uuid):
        if request.args and (set(request.args) != {'summary'} or request.args['summary'] != '1'):
            raise ValueError('Stored revisions do not accept evaluation options')
        with db_lock:
            result = explorer_history.get(revision_uuid)
            return jsonify(compact_revision(result) if request.args.get('summary') == '1' else result)

    def candidate_annotation_guard(revision_uuid, protocol_uuid):
        recipe = explorer_history.get(revision_uuid)['recipe']
        return annotation_locks(service, recipe['predicate'], extra_protocols=(protocol_uuid,))

    def validated_candidate(revision_uuid):
        record = explorer_history.get(revision_uuid)
        recipe = record['recipe']
        preview = service.explore_preview(recipe['predicate'], recipe['splits'])
        candidate = {row['uuid']: row['metadata_hash'] for row in recipe['epochs']}
        current_candidate = {row['uuid']: row['metadata_hash'] for row in preview['membership']}
        scope = preview['source_scope']
        if (recipe.get('annotation_scope', {}).get('revision') != preview.get('annotation_scope', {}).get('revision') or
                candidate != current_candidate or set(recipe['source_revisions']) !=
                set(scope['active_source_revisions']) or
                (recipe.get('source_scope', {}).get('revision') != scope['revision']
                 if recipe.get('source_scope') else bool(scope['excluded_source_revisions']))):
            raise StaleWorkspace('This saved source query is stale. Rerun it and save a new revision before applying.')
        return record, candidate

    def compare_protocol_candidate(revision_uuid, protocol_uuid):
        record, candidate = validated_candidate(revision_uuid)
        result, _, query_revision = state(protocol_uuid)
        compatibility = protocol_compatibility(service, protocol_uuid, candidate)
        binding = explorer_history.protocol_binding(protocol_uuid)
        previous = ({row['uuid']: row['metadata_hash'] for row in binding['recipe']['epochs']} if binding else
                    {row['uuid']: row['metadata_hash'] for row in result['epochs']})
        delta = {'added': sorted(candidate.keys() - previous.keys()),
                 'removed': sorted(previous.keys() - candidate.keys()),
                 'changed': sorted(key for key in candidate.keys() & previous.keys() if candidate[key] != previous[key])}
        return {'protocol_uuid': protocol_uuid, 'revision_uuid': revision_uuid,
                'previous_count': len(previous), 'next_count': len(candidate), 'diff': delta,
                'compatibility': compatibility,
                'diff_summary': summarize_diff(service.rows, previous, candidate),
                'diff_counts': {key: len(value) for key, value in delta.items()},
                'expected_binding_version': binding['version'] if binding else 0,
                'expected_query_revision': query_revision, 'binding': compact_binding(result.get('dataset_binding'))}

    @app.get('/api/explore/revisions/<revision_uuid>/protocol-options')
    def protocol_options(revision_uuid):
        if request.args:
            raise ValueError('Protocol choices do not accept query options')
        with db_lock:
            recipe = explorer_history.get(revision_uuid)['recipe']
            with data_stores.registration_locks(), annotation_locks(service, recipe['predicate']):
                record, candidate = validated_candidate(revision_uuid)
                return jsonify(**selection_protocols(service, candidate),
                    expected_recipe_sha256=record['recipe']['content_sha256'])

    @app.post('/api/explore/revisions/<revision_uuid>/create-protocol')
    def create_protocol_from_candidate(revision_uuid):
        from workspace_protocol_identity import create_pinned_protocol
        body = explorer_request({'name', 'protocol_id', 'protocol_ids', 'expected_recipe_sha256'},
                                {'name', 'expected_recipe_sha256'})
        if ('protocol_id' in body) == ('protocol_ids' in body):
            raise ValueError('Provide one exact Protocol ID or a reviewed list of Protocol IDs')
        if 'protocol_ids' in body and not isinstance(body['protocol_ids'], list):
            raise ValueError('Protocol IDs must be a list')
        with db_lock:
            recipe = explorer_history.get(revision_uuid)['recipe']
            with data_stores.registration_locks(), annotation_locks(service, recipe['predicate']):
                refresh_service()
                record, candidate = validated_candidate(revision_uuid)
                if body['expected_recipe_sha256'] != record['recipe']['content_sha256']:
                    raise StaleWorkspace('The saved selection changed. Review it again before creating a protocol.')
                result = create_pinned_protocol(service, explorer_history, record, body['name'],
                                                body.get('protocol_ids', body.get('protocol_id')), os.environ.get('USER', 'local-user'))
                return jsonify(result), 201 if result['created'] else 200

    @app.post('/api/explore/revisions/<revision_uuid>/compare-to-protocol')
    def compare_protocol_revision(revision_uuid):
        body = explorer_request({'protocol_uuid'}, {'protocol_uuid'})
        if not isinstance(body['protocol_uuid'], str):
            raise ValueError('Protocol identity must be a UUID string')
        with db_lock, data_stores.registration_locks(), candidate_annotation_guard(revision_uuid, body['protocol_uuid']):
            return jsonify(compare_protocol_candidate(revision_uuid, body['protocol_uuid']))

    @app.post('/api/explore/revisions/<revision_uuid>/apply-to-protocol')
    def apply_protocol_revision(revision_uuid):
        body = explorer_request({'protocol_uuid', 'expected_binding_version', 'expected_query_revision'},
                                {'protocol_uuid', 'expected_binding_version', 'expected_query_revision'})
        if not isinstance(body['protocol_uuid'], str) or type(body['expected_binding_version']) is not int:
            raise ValueError('Protocol UUID and integer expected binding version are required')
        with db_lock, data_stores.registration_locks(), candidate_annotation_guard(revision_uuid, body['protocol_uuid']):
            # Recheck sources without retiring an unchanged publication: v5
            # comparison authority is tied to that exact frozen publication.
            # Changed sources still trigger full refresh and stale refusal.
            verify_service_sources(body['protocol_uuid'])
            comparison = compare_protocol_candidate(revision_uuid, body['protocol_uuid'])
            if (body['expected_binding_version'] != comparison['expected_binding_version'] or
                    body['expected_query_revision'] != comparison['expected_query_revision']):
                raise StaleWorkspace('The protocol working dataset or curation changed. Compare again before applying.')
            require_protocol_compatibility(service, body['protocol_uuid'],
                [row['uuid'] for row in explorer_history.get(revision_uuid)['recipe']['epochs']])
            saved = explorer_history.bind(revision_uuid, body['protocol_uuid'], body['expected_binding_version'],
                os.environ.get('USER', 'local-user'), comparison['diff'], comparison['previous_count'],
                expected_query_revision=body['expected_query_revision'],
                current_query_revision=revision_guard(body['protocol_uuid']),
                diff_summary=comparison['diff_summary'])
            protocol = enrich_protocol(copy.deepcopy(service.protocol(body['protocol_uuid'])), body['protocol_uuid'], {})
            return jsonify(binding=protocol['binding'], event_uuid=saved['event_uuid'], diff=comparison['diff'],
                           diff_counts=comparison['diff_counts'], previous_count=comparison['previous_count'],
                           next_count=comparison['next_count'], diff_summary=comparison['diff_summary'], protocol=protocol)

    @app.get("/api/epochs/<epoch_uuid>")
    def epoch(epoch_uuid):
        with db_lock, read_contract():
            row = copy.deepcopy(service.epoch(epoch_uuid))
            protocol_uuid = request.args.get("protocol_uuid")
            if protocol_uuid:
                curation, _, _ = selected_state.read_selected(protocol_uuid,[epoch_uuid])
                row["curation"] = status(curation[epoch_uuid])
            row["catalog_ref"] = {"database": service.config["database"],
                "project_uuid": service.project["project_uuid"], "protocol_uuid": protocol_uuid}
            links = store.epoch_exports(epoch_uuid)
            fingerprint_maps = {}
            for link in links:
                scope = (link["protocol_uuid"], link["metadata_fingerprint_version"])
                if scope not in fingerprint_maps:
                    try:
                        if scope[1] == 2:
                            fingerprint_maps[scope] = service.fingerprints(scope[0])
                        elif scope[1] == 1:
                            fingerprint_maps[scope] = {member["uuid"]: member["metadata_hash"]
                                for member in service.query_result(scope[0])["epochs"]}
                        else:
                            fingerprint_maps[scope] = {}
                    except KeyError:
                        fingerprint_maps[scope] = {}  # The historical protocol may no longer be loaded.
                current_hash = fingerprint_maps[scope].get(epoch_uuid)
                link["metadata_matches"] = current_hash == link["metadata_hash"] if current_hash else None
                link["download_url"] = "/api/exports/" + link["dataset_uuid"] + "/download"
            row["exports"] = links
            if shared_annotations:
                row['annotations']=shared_annotations.for_epochs([service.rows[epoch_uuid]])[epoch_uuid]
                row['annotations']['cell_epoch_count']=service.cell_epoch_count(row['cell_uuid'])
            return jsonify(row)

    def prewarm_source_signatures():
        """Hash every registered recording in a background thread, off db_lock."""
        if not hasattr(service, 'preverify_sources'):
            return None
        worker = threading.Thread(target=lambda: service.preverify_sources(), name='disco-source-prewarm', daemon=True)
        worker.start()
        return worker
    app.extensions['prewarm_source_signatures'] = prewarm_source_signatures

    @app.get("/api/epochs/<epoch_uuid>/display")
    def main_trace_display(epoch_uuid):
        from workspace_trace_binary import read_trace_batch
        from workspace_trace_geometry import (ALGORITHM, CONTENT_TYPE, GeometryUnavailable,
            MAX_SAMPLES, MAX_WIDTH, prepare_display_geometry, encode_main_display_geometry)
        args = request.args
        if (request.method != 'GET' or set(args) != {'stream_uuid', 'source_sha256', 'count', 'physical_width', 'algorithm'}
                or any(len(args.getlist(k)) != 1 for k in args) or args['algorithm'] != ALGORITHM
                or request.headers.get('X-Disco-Trace-Priority', 'foreground') != 'foreground'
                or not any(media == CONTENT_TYPE and quality > 0 for media, quality in request.accept_mimetypes)
                or not re.fullmatch('[1-9][0-9]{0,6}', args['count'])
                or not re.fullmatch(r'[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?', args['physical_width'])
                or not re.fullmatch('[a-f0-9]{64}', args['source_sha256'])):
            raise ValueError('Main display requires explicit foreground whole-view options')
        stream, source = args['stream_uuid'], args['source_sha256']
        count, width = int(args['count']), float(args['physical_width'])
        if (str(uuid.UUID(epoch_uuid)) != epoch_uuid or str(uuid.UUID(stream)) != stream
                or count > MAX_SAMPLES or not 0 < width <= MAX_WIDTH or not main_trace_display_available()):
            raise ValueError('Invalid Main display identity, reader or extent')

        # As on the global raw route, the first source hash runs off the DB lock.
        # The outer witness remains live through reduction and serialization.
        service.preverify_epoch_source(epoch_uuid)
        with db_lock:
            if not main_trace_display_available():
                raise ValueError('Main display reader changed')
            size = min(count, 100000)
            plan, witness = service.capture_trace_read(epoch_uuid, stream, 0, size)
            if (plan['row']['epoch_uuid'] != epoch_uuid or plan['row']['source_sha256'] != source
                    or service.manifests[source]['source_sha256'] != source
                    or plan['stream']['uuid'] != stream or plan['stream']['sample_count'] != count):
                raise ValueError('Main display recording identity changed')
            batch = read_trace_batch(service, epoch_uuid, stream, 0, size,
                                     (count + 99999) // 100000, binary=True, foreground=True)
            if (batch['epoch_uuid'] != epoch_uuid or batch['stream_uuid'] != stream
                    or batch['source_sha256'] != source or batch['total_samples'] != count
                    or any(batch[k] != plan['stream'][k] for k in ('sample_rate', 'units'))):
                raise ValueError('Main display sample identity changed')
            try:
                geometry = prepare_display_geometry(batch, width)
            except GeometryUnavailable as error:
                response = jsonify(error=str(error), code='trace_geometry_unavailable'), 409
            else:
                body = encode_main_display_geometry(geometry, dumps=app.json.dumps)
                response = app.response_class(body, mimetype=CONTENT_TYPE)
                response.vary.add('Accept')
            if not main_trace_display_available():
                raise ValueError('Main display reader changed')
            service.validate_trace_read(witness)
            return response

    @app.get("/api/epochs/<epoch_uuid>/trace")
    def trace(epoch_uuid):
        stream = request.args["stream_uuid"]
        if hasattr(service, 'preverify_epoch_source'):
            # A first access after start-up hashes the whole recording here,
            # outside db_lock; the locked read re-checks its stat signature.
            service.preverify_epoch_source(epoch_uuid)
        start, count = int(request.args.get("start", 0)), int(request.args.get("count", 20000))
        if 'chunks' in request.args:
            if (request.args.keys() - {'stream_uuid', 'start', 'count', 'chunks'} or
                    any(len(request.args.getlist(key)) != 1 for key in request.args) or
                    request.headers.get('X-Disco-Trace-Priority') == 'background'):
                raise ValueError('Trace batches require a foreground request with unique window options')
            # Batches exceed the worker response budget and stay foreground.
            from workspace_trace_binary import (begin_trace_timing, mark_trace_timing, trace_batch_response,
            wants_binary_trace, read_trace_batch)
            binary = wants_binary_trace()
            timing = begin_trace_timing()
            with db_lock:
                mark_trace_timing(timing, 'open')
                result = read_trace_batch(service, epoch_uuid, stream, start, count, int(request.args['chunks']), binary=binary, timing=timing)
                mark_trace_timing(timing, 'read')
            mark_trace_timing(timing, 'close')
            return trace_batch_response(app, result, timing, binary=binary)
        # A custom serializer must retain its own response behavior.
        def background_reader():
            views = app.extensions.get('trace_views')
            return (type(app.json) is ExactMetadataJSON and views is not None and
                    views.canonical_background_reader(service))

        eligible = (trace_workers is not None and
                    request.headers.get('X-Disco-Trace-Priority') == 'background')
        with db_lock:
            if not eligible or not background_reader():
                result = service.trace(epoch_uuid, stream, start, count)
                detached = False
            else:
                plan, witness = service.capture_trace_read(epoch_uuid, stream, start, count)
                detached = True
        if detached:
            encoding = {'ensure_ascii': app.json.ensure_ascii, 'sort_keys': app.json.sort_keys,
                        'compact': app.json.compact if app.json.compact is not None else not app.debug}
            # A canceled preload can still be running on the server. Never
            # read or serialize it inline while the pool is starting.
            trace_workers.ensure_background_ready()
            with db_lock:
                if not background_reader():
                    raise ValueError('Background trace reader changed before dispatch')
                service.validate_trace_read(witness)
            body = trace_workers.execute(plan, encoding, background=True)
            with db_lock:
                if not background_reader():
                    raise ValueError('Background trace reader changed before publication')
                service.validate_trace_read(witness)
            return app.response_class(body, mimetype=app.json.mimetype)
        # Samples are detached; encoding does not need the shared DB connection.
        return jsonify(result)

    def curation_selection_scope(ids, scope, protocol_uuid=None):
        """Validate only the selected rows; never load their detail metadata."""
        from workspace_service import validate_filters
        if not isinstance(scope, dict) or set(scope) - {'filters', 'cell_uuid'}:
            raise ValueError('Curation selection scope accepts only filters and cell_uuid')
        query_filters = validate_filters(scope.get('filters', {}))
        cell = scope.get('cell_uuid')
        if cell is not None and (not isinstance(cell, str) or str(uuid.UUID(cell)) != cell):
            raise ValueError('Curation cell focus must be an exact cell UUID')
        rows = [service.rows[key] for key in ids]
        if cell is not None and any(row['cell_uuid'] != cell for row in rows):
            raise ValueError('Curation includes epochs outside the current cell focus')
        if len(service._filter_rows(rows, query_filters, protocol_uuid)) != len(ids):
            raise ValueError('Curation includes epochs outside the current view filters')
        return rows

    @app.post("/api/protocols/<protocol_uuid>/curation/read")
    def curation_batch_read(protocol_uuid):
        body = request.get_json()
        if (request.args or not isinstance(body, dict) or set(body) != {
                'epoch_uuids', 'query_revision', 'expected_binding_version', 'selection_scope'} | ({'undo_read'} if isinstance(body,dict) and body.get('undo_read') is True else set())):
            raise ValueError('Curation read requires epoch_uuids, query_revision, expected_binding_version and selection_scope')
        ids = body['epoch_uuids']
        if (not isinstance(ids, list) or not 1 <= len(ids) <= 1000
                or any(not isinstance(key, str) for key in ids)
                or len(set(ids)) != len(ids)):
            raise ValueError('Choose a unique list of 1–1,000 epoch UUIDs')
        if any(str(uuid.UUID(key)) != key for key in ids):
            raise ValueError('Curation read requires exact epoch UUIDs')
        undo_read=body.get('undo_read') is True
        binding_version = body['expected_binding_version']
        if not undo_read and (type(binding_version) is not int or binding_version < 0):
            raise ValueError('Expected binding version must be a nonnegative integer')
        if undo_read and (body['query_revision'] is not None or binding_version is not None or body['selection_scope']!={'filters':{},'cell_uuid':None}):
            raise ValueError('Undo reads require explicit original targets and no view filters')
        with db_lock:
            current, revision, current_binding_version = selected_state.read_selected(protocol_uuid,ids)
            if not undo_read and (body['query_revision'] != revision or
                    binding_version != current_binding_version):
                raise StaleWorkspace('The inspected query or dataset binding changed. Refresh before saving.')
            if set(ids) - current.keys():
                raise ValueError('Curation includes epochs outside this protocol query')
            rows = curation_selection_scope(ids, body['selection_scope'], protocol_uuid)
            return jsonify(protocol_uuid=protocol_uuid, query_revision=revision,
                expected_binding_version=current_binding_version,
                epochs=[{'epoch_uuid': row['epoch_uuid'], 'cell_uuid': row['cell_uuid'],
                         'curation_revision': current[row['epoch_uuid']]['revision']} for row in rows])

    def change_pinned_membership(protocol_uuid, body, *, restore=False):
        """Publish a bounded explicit membership edit; recordings stay immutable."""
        with db_lock, data_stores.registration_locks():
            verify_service_sources(protocol_uuid)
            definition = service.protocols[protocol_uuid]['definition']
            if not definition.get('initial_revision_uuid'):
                raise ValueError('Membership removal is available only for a pinned protocol')
            binding = explorer_history.protocol_binding_header(protocol_uuid)
            if binding is None:
                raise StaleWorkspace('The pinned protocol has no current saved membership')
            header = explorer_history.header(binding['revision_uuid'])
            with annotation_locks(service, header['predicate'], extra_protocols=(protocol_uuid,)):
                binding = explorer_history.protocol_binding_header(protocol_uuid)
                if (binding is None or type(body['expected_binding_version']) is not int
                        or body['expected_binding_version'] != binding['version']):
                    raise StaleWorkspace('Protocol membership changed. Refresh before editing it.')
                header = explorer_history.header(binding['revision_uuid'])
                members = explorer_history.members(binding['revision_uuid'])
                revision = workbench_read_revision(protocol_uuid)
                guard = revision_guard(protocol_uuid)
                added, removed = {}, []
                if restore:
                    removal = explorer_history.latest_membership_removal(binding['revision_uuid'], protocol_uuid)
                    if (removal is None or body['removal_revision_uuid'] != removal['revision_uuid']
                            or removal.get('delta', {}).get('added')):
                        raise StaleWorkspace('Only the latest unchanged membership removal can be undone')
                    removed_ids = removal['delta']['removed']
                    if not 1 <= len(removed_ids) <= 1000:
                        raise ValueError('This removal exceeds the supported Undo size')
                    original = explorer_history.members(removal['parent_revision_uuid'])
                    added = {key: original[key] for key in removed_ids}
                    if any(key in members for key in added):
                        raise StaleWorkspace('The removed epochs are already present; Undo was refused')
                else:
                    removed = body['epoch_uuids']
                    if (not isinstance(removed, list) or not 1 <= len(removed) <= 1000
                            or any(not isinstance(key, str) or str(uuid.UUID(key)) != key for key in removed)
                            or len(set(removed)) != len(removed)):
                        raise ValueError('Choose a unique list of 1–1,000 epoch UUIDs')
                    if body['query_revision'] != revision:
                        raise StaleWorkspace('The inspected dataset changed. Refresh before removing epochs.')
                    if any(key not in members for key in removed):
                        raise ValueError('Removal includes an epoch outside this pinned protocol')
                    curation_selection_scope(removed, body['selection_scope'], protocol_uuid)
                    removed = sorted(removed)

                def verify_restored():
                    if not added:
                        return
                    active = set(service.source_scope()['active_source_revisions'])
                    sources = set()
                    for key, fingerprint in added.items():
                        row = service.rows.get(key)
                        if (row is None or service._fingerprints.get(key) != fingerprint
                                or row['source_sha256'] not in active):
                            raise StaleWorkspace('A removed recording changed or became unavailable; Undo was refused')
                        sources.add(row['source_sha256'])
                    for source in sorted(sources):
                        service._verified_source(service.manifests[source])

                verify_restored()
                # Declare the optional lineage index before entering a data transaction.
                _ = explorer_history.Membership
                provenance = {'kind': 'undo_remove' if restore else 'remove',
                    'protocol_uuid': protocol_uuid, 'previous_revision_uuid': binding['revision_uuid']}
                if restore:
                    provenance['removal_revision_uuid'] = removal['revision_uuid']
                actor = os.environ.get('USER', 'local-user')
                diff = {'added': sorted(added), 'removed': removed, 'changed': []}
                with service.dj.conn().transaction:
                    if guard() != revision:
                        raise StaleWorkspace('The pinned protocol changed before membership publication')
                    verify_restored()
                    record = explorer_history.create_delta(binding['revision_uuid'], added, removed, actor,
                        name=header['name'], fields={'membership_edit': provenance}, _in_transaction=True)
                    saved = explorer_history.bind(record['revision_uuid'], protocol_uuid, binding['version'], actor,
                        diff, len(members), expected_query_revision=revision, current_query_revision=guard,
                        _in_transaction=True, _lock_held=True)
                    verify_restored()
                result = {'protocol_uuid': protocol_uuid, 'binding': saved,
                    'previous_count': len(members), 'next_count': record['recipe']['epoch_count'],
                    'removed_epoch_uuids': removed, 'restored_epoch_uuids': sorted(added)}
                if not restore:
                    result['undo'] = {'kind': 'protocol-membership', 'protocol_uuid': protocol_uuid,
                        'removal_revision_uuid': record['revision_uuid'],
                        'expected_binding_version': saved['version'], 'count': len(removed)}
                else:
                    preceding = explorer_history.latest_membership_removal(record['revision_uuid'], protocol_uuid)
                    result['next_undo'] = ({'removal_revision_uuid': preceding['revision_uuid'],
                        'expected_binding_version': saved['version']} if preceding else None)
                return jsonify(result)

    @app.post('/api/protocols/<protocol_uuid>/membership/remove')
    def remove_pinned_membership(protocol_uuid):
        fields = {'epoch_uuids', 'query_revision', 'expected_binding_version', 'selection_scope'}
        return change_pinned_membership(protocol_uuid, explorer_request(fields, fields))

    @app.post('/api/protocols/<protocol_uuid>/membership/undo-remove')
    def undo_pinned_membership_removal(protocol_uuid):
        fields = {'removal_revision_uuid', 'expected_binding_version'}
        return change_pinned_membership(protocol_uuid, explorer_request(fields, fields), restore=True)

    @app.post("/api/protocols/<protocol_uuid>/curation")
    def curate(protocol_uuid):
        body = request.get_json()
        ids = body["epoch_uuids"]
        # No size cap: per-epoch expected revisions, query_revision and binding
        # version are still exact, and CurationStore writes in batches.
        if not isinstance(ids, list) or not ids or len(set(ids)) != len(ids):
            raise ValueError("Choose a nonempty, unique list of epochs.")
        with db_lock:
            if body.get("changes", {}).get("review_state") == "approved":
                verify_service_sources()
            context=selected_state.native_context(protocol_uuid,ids)
            if context is None:
                result, _, revision = state(protocol_uuid)
                fingerprints = {r["uuid"]: r["metadata_hash"] for r in result["epochs"]}
            else:
                revision=context['query_revision'];fingerprints=context['fingerprints']
                result={'source_revisions':context['source_revisions'],
                    'dataset_binding':{'version':context['binding_version']}}
            if body.get("query_revision") != revision:
                raise StaleWorkspace("The inspected query or metadata changed. Refresh before saving.")
            if set(ids) - fingerprints.keys():
                raise ValueError("Curation includes epochs outside this protocol query")
            if 'expected_binding_version' in body:
                expected_binding = body['expected_binding_version']
                if type(expected_binding) is not int or expected_binding < 0:
                    raise ValueError('Expected binding version must be a nonnegative integer')
                if expected_binding != result.get('dataset_binding', {}).get('version', 0):
                    raise StaleWorkspace('The dataset binding changed. Refresh before saving.')
            if 'selection_scope' in body:
                curation_selection_scope(ids, body['selection_scope'], protocol_uuid)
            changed = store.update(protocol_uuid, ids, body["changes"], body["expected_revisions"],
                                   {key: fingerprints[key] for key in ids}, os.environ.get("USER", "local-user"),
                                   per_epoch_changes=body.get("per_epoch_changes"),include_undo=request.headers.get('X-Rieke-Undo-Receipt')=='1',
                                   audit_context={"query_revision": revision, "source_revisions": result["source_revisions"]},
                                   expected_binding_version=result.get("dataset_binding", {}).get("version", 0),
                                   generation_preflight=(lambda:selected_state.assert_context_locked(protocol_uuid,context)) if context else None)
            # Receipt read after commit under the same db_lock: the exact
            # tokens the next write must present (checks stay server-side).
            current, new_revision, new_binding_version = selected_state.read_selected(protocol_uuid, ids)
            expected = body["expected_revisions"]
            return jsonify(**changed, query_revision=new_revision,
                           expected_binding_version=new_binding_version,
                           curation_revisions={key: current[key]["revision"] for key in ids
                                               if current[key]["revision"] != expected[key]})

    @app.get("/api/protocols/<protocol_uuid>/masks/export")
    def export_mask(protocol_uuid):
        if request.args:
            raise ValueError("Masks cover the entire protocol query; filtered mask exports are unsupported")
        with db_lock:
            verify_service_sources()
            result, curation, _ = state(protocol_uuid)
            response = jsonify(format="recording-selection-mask", version=1,
                           protocol_uuid=protocol_uuid,
                           source_revisions=sorted(set(result["source_revisions"])),
                           epochs=[{"epoch_uuid": key, "included": curation[key]["included"]}
                                   for key in sorted(curation)])
            response.headers['Content-Disposition'] = 'attachment; filename="recording-mask-' + str(uuid.UUID(protocol_uuid)) + '.json"'
            return response

    @app.post("/api/protocols/<protocol_uuid>/masks/import")
    def import_mask(protocol_uuid):
        if request.args:
            raise ValueError("Masks must cover the entire protocol query")
        body = request.get_json()
        if not isinstance(body, dict) or set(body) != {"mask", "query_revision"}:
            raise ValueError("Mask import requires exactly mask and query_revision")
        mask = body["mask"]
        if not isinstance(mask, dict) or set(mask) != {"format", "version", "protocol_uuid", "source_revisions", "epochs"}:
            raise ValueError("Malformed selection mask or unsupported fields")
        if (mask["format"] != "recording-selection-mask" or type(mask["version"]) is not int
                or mask["version"] != 1 or mask["protocol_uuid"] != protocol_uuid):
            raise ValueError("Unsupported mask format/version or different protocol")
        sources = mask["source_revisions"]
        if (not isinstance(sources, list) or any(not isinstance(value, str) or len(value) != 64
                or any(c not in "0123456789abcdef" for c in value) for value in sources)
                or len(sources) != len(set(sources))):
            raise ValueError("Mask source revisions must be unique SHA256 strings")
        members = mask["epochs"]
        # No size cap: export is unbounded, membership must equal the query
        # exactly below, and CurationStore writes changed epochs in batches.
        if not isinstance(members, list) or not members:
            raise ValueError("A mask must contain at least one epoch and cover the complete protocol query")
        inclusion = {}
        for member in members:
            if (not isinstance(member, dict) or set(member) != {"epoch_uuid", "included"}
                    or not isinstance(member["epoch_uuid"], str) or type(member["included"]) is not bool):
                raise ValueError("Mask epochs require exactly epoch_uuid and a Boolean included value")
            identity = str(uuid.UUID(member["epoch_uuid"]))
            if identity != member["epoch_uuid"] or identity in inclusion:
                raise ValueError("Mask has a noncanonical or duplicate epoch UUID")
            inclusion[identity] = member["included"]
        with db_lock:
            verify_service_sources()
            result, current, revision = state(protocol_uuid)
            if body["query_revision"] != revision:
                raise StaleWorkspace("The query, source metadata, or curation changed. Refresh before importing the mask.")
            if set(sources) != set(result["source_revisions"]):
                raise ValueError("Mask source revisions differ from the current main database query")
            if set(inclusion) != set(current):
                raise ValueError("Mask must match exactly the current query membership; no partial import was applied")
            changed = store.update(protocol_uuid, sorted(inclusion), {},
                {key: current[key]["revision"] for key in inclusion},
                {row["uuid"]: row["metadata_hash"] for row in result["epochs"]},
                os.environ.get("USER", "local-user"), inclusion_by_epoch=inclusion,
                audit_context={"query_revision": revision, "source_revisions": result["source_revisions"],
                               "input_format": "recording-selection-mask", "input_version": 1},
                expected_binding_version=result.get("dataset_binding", {}).get("version", 0))
            _, _, new_revision = state(protocol_uuid)
            return jsonify(**changed, query_revision=new_revision,
                           imported_count=len(inclusion), included_count=sum(inclusion.values()))

    @app.post("/api/protocols/<protocol_uuid>/refresh")
    def refresh(protocol_uuid):
        with db_lock, data_stores.registration_locks():
            refresh_service()
            binding = explorer_history.protocol_binding(protocol_uuid)
            if binding:
                recipe = binding['recipe']
                refuse_reinterpretation(recipe)
                # Membership first, without a tree. An unchanged rerun (same
                # members, fingerprints and sources) persists no revision.
                summary = service.explore_preview(recipe['predicate'], recipe['splits'], include_tree=False,
                                                  include_catalog_summary=False)
                saved = {member['uuid']: member['metadata_hash'] for member in recipe['epochs']}
                rerun = {member['uuid']: member['metadata_hash'] for member in summary['membership']}
                if (rerun == saved and len(summary['membership']) == len(recipe['epochs'])
                        and sorted(summary.get('source_revisions', recipe['source_revisions'])) == sorted(recipe['source_revisions'])):
                    _, _, working_revision = state(protocol_uuid)
                    return jsonify(candidate_revision_uuid=None, diff={'added': [], 'removed': [], 'changed': []},
                        diff_counts={'added': 0, 'removed': 0, 'changed': 0}, query_revision=working_revision,
                        working_dataset_unchanged=True, up_to_date=True,
                        message='Up to date. This protocol contains all matching recordings.')
                preview = service.explore_preview(recipe['predicate'], recipe['splits'])
                candidate = explorer_history.create(preview, service.sources, project_dir / 'catalog.json',
                    os.environ.get('USER', 'local-user'), name=recipe['name'],
                    parent_revision_uuid=binding['revision_uuid'])
                _, _, working_revision = state(protocol_uuid)
                return jsonify(candidate_revision_uuid=candidate['revision_uuid'],
                    diff=candidate['recipe']['diff'], diff_counts=candidate['summary']['diff_counts'],
                    diff_summary=summarize_diff(service.rows,
                        {member['uuid']: member['metadata_hash'] for member in recipe['epochs']},
                        {member['uuid']: member['metadata_hash'] for member in candidate['recipe']['epochs']}),
                    query_revision=working_revision, working_dataset_unchanged=True,
                    candidate=candidate, preview=preview,
                    message='Saved source query rerun. Compare and apply the candidate to update this protocol.')
            definition = service.protocol(protocol_uuid)["definition"]
            result, _, revision = state(protocol_uuid)
            archived = set(result['source_scope']['excluded_source_revisions'])
            affected_source = next((service.rows[row['uuid']]['source_sha256'] for row in result['epochs']
                                    if service.rows[row['uuid']]['source_sha256'] in archived), None)
            if affected_source:
                item = next(item for item in propagation_plan(affected_source)['protocols']
                            if item['protocol_uuid'] == protocol_uuid)
                candidate = explorer_history.create(item['preview'], service.sources, project_dir / 'catalog.json',
                    os.environ.get('USER', 'local-user'), name=item['name'])
                return jsonify(candidate_revision_uuid=candidate['revision_uuid'], diff=item['diff'],
                    diff_counts=item['diff_counts'], diff_summary=item['diff_summary'], query_revision=revision,
                    working_dataset_unchanged=True, candidate=candidate, preview=item['preview'],
                    message='Source eligibility changed. Review the proposed dataset update before applying.')
            snapshot = capture_query(definition, result, str(project_dir / "catalog.json"))
            folder = project_dir / "query-snapshots" / protocol_uuid
            previous_files = sorted(folder.glob("*.json"), key=lambda p: p.stat().st_mtime_ns)
            previous = json.loads(previous_files[-1].read_text()) if previous_files else None
            baseline_created = previous is None or previous.get("metadata_fingerprint_version", 1) != 2
            delta = {"added": [], "changed": [], "removed": []} if baseline_created else compare_query(previous, snapshot)
            save_snapshot(folder / (snapshot["snapshot_uuid"] + ".json"), snapshot)
            record_event("query_refreshed", {"protocol_uuid": protocol_uuid,
                         "snapshot_uuid": snapshot["snapshot_uuid"], "query_revision": revision,
                         "query_sha256": snapshot["query_sha256"], "source_revisions": snapshot["source_revisions"], "counts": {k: len(v) for k, v in delta.items()}})
            return jsonify(diff=delta, query_revision=revision, snapshot_uuid=snapshot["snapshot_uuid"],
                           baseline_created=baseline_created,
                           message="Comparison baseline created for source and ancestor metadata." if baseline_created else "Query refreshed.")

    def record_event(action, payload, *, operation_uuid=None, outcome="completed"):
        from recording_workspace import workspace_tables
        _, _, Event, _ = workspace_tables(service.dj)
        identity = str(uuid.uuid4())
        Event.insert1({"event_uuid": identity, "project_uuid": service.project["project_uuid"],
                       "occurred_at": dt.datetime.now(dt.timezone.utc).replace(tzinfo=None),
                       "actor": os.environ.get("USER", "local-user"), "action": action,
                       "payload": build_audit_payload(action, os.environ.get("USER", "local-user"), payload,
                           operation_uuid=operation_uuid, outcome=outcome,
                           context={"project_uuid": service.project["project_uuid"]})})
        return identity

    @app.post("/api/protocols/<protocol_uuid>/exports")
    def export(protocol_uuid):
        body = request.get_json()
        if not isinstance(body, dict):
            raise ValueError('Export requires an options object')
        export_format = body.get('format', 'reference-json')
        if not isinstance(export_format, str) or export_format not in {'reference-json', 'matlab-mat', 'wheeler-sqlite', 'linked-sqlite'}:
            raise ValueError('Unsupported export format')
        managed_directory(project_dir, 'exports')  # Recheck live links before any query/publication work.
        with db_lock, data_stores.registration_locks(), (shared_annotations.lock() if shared_annotations else contextlib.nullcontext()):
            verify_service_sources()  # Recheck source identity (stat + registration) before publication.
            result, curation, revision = state(protocol_uuid)
            if body.get("query_revision") != revision:
                raise StaleWorkspace("The query or curation changed. Refresh before exporting.")
            bound = explorer_history.protocol_binding_header(protocol_uuid)
            if bound and callable(getattr(explorer_history, 'verify_membership', None)):
                # Membership becomes scientific truth here: re-hash it in full
                # against the bound revision's sealed multiset hash and index.
                explorer_history.verify_membership(bound['revision_uuid'],
                    [(row['uuid'], row['metadata_hash']) for row in result['epochs']])
            require_protocol_compatibility(service, protocol_uuid, [row['uuid'] for row in result['epochs']])
            archived = set(result['source_scope']['excluded_source_revisions'])
            if any(service.rows[row['uuid']]['source_sha256'] in archived for row in result['epochs']):
                raise StaleWorkspace('This working dataset contains sources excluded from new queries. Propagate source changes before creating a new export. Saved exports are unchanged.')
            definition = service.protocol(protocol_uuid)["definition"]
            snapshot = capture_query(definition, {**result, 'source_revisions': result['source_scope']['active_source_revisions']}, str(project_dir / "catalog.json"))
            query_filters = service.validate_metadata_filters(body.get("filters", {}), protocol_uuid)
            if not isinstance(query_filters, dict):
                raise ValueError("Export filters must be an object")
            if (native_state_contract(revision) and annotation_dependent(query_filters)
                    and body.get('annotation_generation') != annotation_generation()):
                # Tag-filtered membership must match the previewed tags exactly.
                raise StaleWorkspace("Tags changed since this export was previewed. Refresh before exporting.")
            split_order = body.get("split_order", result.get("dataset_binding", {}).get("splits", "date, cell, block"))
            if not isinstance(split_order, str):
                raise ValueError("Tree split order must be text")
            grouping = service.validate_tree_splits(protocol_uuid, split_order)
            split_order = ', '.join(grouping)
            field_catalog = {field["id"]: field for field in service.tree_fields(protocol_uuid, splits=split_order)["fields"]}
            rows = service.filtered_rows(protocol_uuid, query_filters)
            included = [r["epoch_uuid"] for r in rows if curation[r["epoch_uuid"]]["included"]]
            if 'epoch_uuid' in query_filters and included != [str(uuid.UUID(query_filters['epoch_uuid']))]:
                raise ValueError('The focused epoch is excluded or no longer matches this protocol view')
            approved = [key for key, value in curation.items() if value["review_state"] == "approved"]
            name = str(body.get("name") or definition["name"]).strip()[:120]
            recipe = prepare_export(snapshot, included, destination=export_format,
                       review_policy=body.get("review_policy", "include_unreviewed"), approved_ids=approved,
                       actor=os.environ.get("USER", "local-user"),
                       options={"name": name, "filters": query_filters,
                                **({"metadata_predicate_contract": {"version": 1, "scope": "frozen-protocol-intersection"}} if "metadata_predicate" in query_filters else {}),
                                "split_order": split_order,
                                "tree_view": {"format": "recording-tree-view", "version": 1,
                                    "fields": [{key: field_catalog[field][key] for key in ("id", "label", "path", "category", "components") if key in field_catalog[field]}
                                               for field in grouping]}})
            from workspace_export_folder import prepare_export_root
            prepare_export_root(project_dir)
            output = managed_directory(project_dir, 'exports') / recipe["export_uuid"]
            eligible = {r["uuid"] for r in recipe["epochs"]}
            def build_package():
                package = {"format": "recording-reference-package", "version": 1,
                           "recipe": recipe, "epochs": [{**service.epoch(r["epoch_uuid"]),
                                        "curation": status(curation[r["epoch_uuid"]])} for r in rows
                                        if r["epoch_uuid"] in eligible],
                           "sources": [{"source_sha256": s["source_sha256"], "source_path": s["source_path"]}
                                       for s in service.sources if s['source_sha256'] in snapshot['source_revisions']],
                           "waveforms": "references-only; original H5 files must remain accessible"}
                if shared_annotations:
                    annotations=shared_annotations.for_epochs([service.rows[item['epoch_uuid']] for item in package['epochs']])
                    for item in package['epochs']:item['annotations']=annotations[item['epoch_uuid']]
                return package
            def matlab_writer(recipe, output_dir, *, epoch_records):
                from workspace_matlab import build_matlab_export
                return build_matlab_export(service, recipe, output_dir, epoch_records=epoch_records)
            def publish(artifact):
                return store.record_dataset_revision(recipe, actor=os.environ.get("USER", "local-user"),
                    expected_revisions={k: v["revision"] for k, v in curation.items()},
                    artifact_path=str(artifact), artifact_sha256=digest(artifact))
            saved = stage_export(output, recipe, format=export_format, build_package=build_package,
                publish=publish, matlab_writer=matlab_writer, write_json=write_json,
                save_snapshot=save_snapshot, now=now,
                linked_sources=(service.manifests, service.project_dir, service.sources))
            saved["format"] = export_format
            saved["download_url"] = "/api/exports/" + saved["dataset_uuid"] + "/download"
            return jsonify(saved), 201

    @app.get("/api/exports")
    def exports():
        with db_lock:
            active = {row['source_sha256'] for row in service.sources}
            return jsonify(export_directory=str(export_root), exports=[{**row, "download_url": "/api/exports/" + row["dataset_uuid"] + "/download",
                "unavailable_source_revisions": [sha for sha in row.get('source_revisions', []) if sha not in active]}
                for row in store.list_dataset_revisions(request.args.get("protocol_uuid"))])

    @app.get("/api/exports/<dataset_uuid>/download")
    def download(dataset_uuid):
        with db_lock:
            record = store.get_dataset_revision(dataset_uuid)
        path = Path(record["artifact_path"]).resolve()
        if not path.is_relative_to(project_dir / "exports") or digest(path) != record["artifact_sha256"]:
            raise ValueError("Export artifact changed or is outside this project's exports")
        return send_file(path, as_attachment=True, download_name="recordings-" + dataset_uuid[:8] + path.suffix)

    @app.get("/api/exports/<dataset_uuid>/reuse")
    def reuse_export(dataset_uuid):
        with db_lock:
            record = store.get_dataset_revision(dataset_uuid)
            recipe = record["recipe"]
            scope = recipe.get('options', {}).get('export_scope')
            if scope and scope.get('kind') == 'workbench_incoming':
                saved = explorer_history.get(scope['candidate_revision_uuid'])['recipe']
                if (saved['content_sha256'] != scope['candidate_recipe_sha256']
                        or recipe['query_snapshot'].get('export_scope') != scope
                        or recipe['protocol_uuid'] != scope['export_only_scope_uuid']):
                    raise ValueError('Saved incoming export scope failed integrity validation')
                return jsonify(kind='workbench_incoming', target_protocol_uuid=scope['target_protocol_uuid'],
                    candidate_revision_uuid=scope['candidate_revision_uuid'], accept_operation_uuid=scope.get('accept_operation_uuid'),
                    export_scope=scope, export_intent={'name': recipe['options']['name'], 'format': recipe['destination']},
                    source_export_uuid=dataset_uuid, review_required=True)
            snapshot_contract = recipe.get('query_snapshot', {}).get('predicate_contract_version', 1)
            if scope and scope.get('kind') == 'explorer_candidate':
                from disco.workbench.candidate_exports import candidate_scope_uuid
                saved = explorer_history.get(scope['revision_uuid'])['recipe']
                refuse_reinterpretation({'predicate': saved['predicate'], 'predicate_version': snapshot_contract})
                expected_scope = candidate_scope_uuid(service.project['project_uuid'], scope['revision_uuid'])
                if (recipe['protocol_uuid'] != expected_scope or scope.get('export_only_scope_uuid') != expected_scope
                        or saved['content_sha256'] != scope.get('candidate_recipe_sha256')
                        or recipe['query_snapshot'].get('export_scope') != scope
                        or recipe['query'].get('predicate') != saved['predicate']):
                    raise ValueError('Saved candidate export scope failed integrity validation')
                return jsonify(kind='explorer_candidate', candidate_revision_uuid=scope['revision_uuid'],
                    export_scope=scope, query=recipe['query'],
                    split_order=recipe['options']['split_order'],
                    export_intent={'name': recipe['options']['name'], 'format':recipe['destination']},
                    source_export_uuid=dataset_uuid, review_required=True)
            definition = service.protocol(recipe["protocol_uuid"])["definition"]
            if recipe.get('query', {}).get('kind') == 'source_predicate':
                # The frozen export records its predicate contract explicitly.
                refuse_reinterpretation({'predicate': recipe['query'].get('predicate', {}),
                                         'predicate_version': snapshot_contract})
            effective = service.query_result(recipe["protocol_uuid"]).get("effective_query", definition["query"])
            if checksum(effective) != recipe["query_sha256"]:
                raise StaleWorkspace("This protocol's query definition changed. The saved export retains its original query; it cannot be silently replaced.")
            options = recipe.get("options", {})
            return jsonify(protocol_uuid=recipe["protocol_uuid"], format=recipe.get("destination", "reference-json"), query=recipe["query"],
                           filters=options.get("filters", {}), review_policy=recipe["review"]["policy"],
                           split_order=options.get("split_order", "date, cell, block"),
                           name=options.get("name", definition["name"]), source_export_uuid=dataset_uuid)

    @app.get("/api/events")
    def events():
        if set(request.args) - {"limit", "offset", "action"}:
            raise ValueError("Unknown history filter")
        with db_lock:
            page = service.event_page(int(request.args.get("limit", 50)), int(request.args.get("offset", 0)),
                                      request.args.get("action"))
            page["suggestions"] = repeat_suggestions(page["events"])
            page["events"] = [{key: value for key, value in row.items() if key not in {"payload", "provenance"}}
                              for row in normalize_events(page["events"])]
            return jsonify(page)

    @app.get("/api/events/<event_uuid>")
    def event_details(event_uuid):
        with db_lock:
            return jsonify(event=normalize_event(service.event_detail(event_uuid)))

    @app.get('/api/protocol-suggestions')
    def pending_protocol_suggestions():
        if request.args:
            raise ValueError('Protocol suggestions do not accept query filters')
        with db_lock:
            return jsonify(protocol_suggestions.list())

    @app.get("/api/jobs")
    def jobs():
        # No SQL or global database lock: polling remains responsive while the
        # parser/importer works. Heartbeat means monitor connectivity only.
        return jsonify(jobs=read_jobs(log_dir(project_dir, 'app-jobs'), owner_run_id, active_jobs))

    def import_job(source, job_file):
        progress_file = job_file.parent / 'progress' / (job_file.stem + '.json')
        reporter = ProgressReporter(progress_file)
        job = {'source': str(source), 'owner_run_id': owner_run_id, 'catalog_committed': False}
        try:
            job.update(load_json(job_file))
            job.update(status="checking_duplicates", started_at=now(), catalog_committed=False,
                       progress_path=str(progress_file))
            write_json(job_file, job)
            if job.get('origin') == 'h5-inbox':
                upload_root = managed_directory(project_dir, 'raw-uploads')
                if source.is_symlink() or source.parent != upload_root:
                    raise ValueError('Folder imports must be regular files inside the managed H5 folder')
            if job.get('managed_upload'):
                upload_uuid = str(uuid.UUID(job['upload_directory_uuid']))
                folder = managed_directory(project_dir, 'raw-uploads/' + upload_uuid)
                if source.is_symlink() or source.parent != folder:
                    raise ValueError('Staged uploads must remain regular files in their managed upload folder')
            reporter.emit('checking_duplicates', completed=0, total=source.stat().st_size, unit='bytes')
            def registered_sources():
                with db_lock:
                    return data_stores.Source.to_dicts()
            check = classify_source(source, registered_sources, reporter.emit)
            job.update(source_sha256=check['source_sha256'], source_size=check['source_size'],
                       duplicate_check={'algorithm': 'sha256', 'same_name_warnings': check['same_name_warnings']})
            from disco.projects.recording_registry import is_managed_source
            removable_input = (job.get('origin') != 'h5-inbox' and
                               (bool(job.get('managed_upload')) or not is_managed_source(source)))
            if check['duplicate']:
                duplicate = check['duplicate']
                if duplicate.get('project_uuid') != service.project['project_uuid']:
                    raise ValueError('This exact file is already registered to another project; explicit linking is required.')
                job.update(status='duplicate', finished_at=now(), existing_source=duplicate,
                           catalog_delta={key + '_added': 0 for key in ('sources', 'cells', 'epochs', 'responses', 'stimuli', 'protocol_types')},
                           message='Already imported. No parsing or new catalog records; registration and query participation are unchanged.')
                from disco.projects.recording_files import verified_duplicate_storage
                storage = verified_duplicate_storage(project_dir, duplicate['source_path'], check['source_sha256'])
                if storage is not None:
                    storage['original_removal_safe'] = bool(removable_input and
                        (job.get('managed_upload') or Path(storage['path']) != source.resolve()))
                    job['recording_storage'] = storage
                reporter.emit('duplicate', outcome='completed', catalog_committed=False)
                if job.get('managed_upload'):
                    upload_root = managed_directory(project_dir, 'raw-uploads')
                    managed_directory(project_dir, 'raw-uploads/' + str(uuid.UUID(job['upload_directory_uuid'])))
                    if source.parent.parent != upload_root or source.parent.name != job.get('upload_directory_uuid'):
                        raise ValueError('Duplicate staging cleanup path failed validation')
                    try:
                        source.unlink()
                        source.parent.rmdir()
                        job['duplicate_staging_removed'] = True
                    except OSError as cleanup_error:
                        job['duplicate_staging_removed'] = False
                        job['staging_cleanup_error'] = str(cleanup_error)
                return
            from disco.projects.recording_files import retain_recording
            original_source = source
            source = retain_recording(project_dir, source, check['source_sha256'])
            from disco.projects.recording_files import recording_storage_receipt
            storage = recording_storage_receipt(project_dir, source, check['source_sha256'])
            job.update(source=str(source),
                retained_in_project=source.is_relative_to(Path(project_dir).resolve()),
                retained_in_library=storage['kind'] == 'managed_library', recording_storage=storage)
            if source != original_source:
                job['original_source'] = str(original_source)
                if job.get('managed_upload'):
                    upload_root = managed_directory(project_dir, 'raw-uploads')
                    expected_folder = upload_root / str(uuid.UUID(job['upload_directory_uuid']))
                    if original_source.is_symlink() or original_source.parent != expected_folder:
                        raise ValueError('Reused recording staging cleanup path failed validation')
                    original_source.unlink()
                    original_source.parent.rmdir()
                    job['duplicate_staging_removed'] = True
            write_json(job_file, job)
            job.update(status='freezing_baselines')
            reporter.emit('freezing_baselines')
            write_json(job_file, job)
            with db_lock, data_stores.registration_locks():
                service.refresh()
                baselines = protocol_suggestions.freeze_baselines(os.environ.get('USER', 'local-user'), state,
                    revision_guard=revision_guard)
            job['protocol_baselines'] = [{key: baseline[key] for key in
                ('protocol_uuid', 'revision_uuid', 'binding_version')} for baseline in baselines]
            job.update(status='validating')
            write_json(job_file, job)
            log_file = job_file.with_suffix(".log")
            job['log_path'] = str(log_file)
            command = [sys.executable, str(Path(__file__).with_name("recording_workspace.py")), str(source),
                       "--project-dir", str(project_dir), "--retinanalysis", str(retinanalysis_dir),
                       "--progress-file", str(progress_file), "--expected-sha256", check['source_sha256']]
            provider = service.config['connection']['credential_provider']
            if provider.get('container'):
                command.extend(['--container', provider['container']])
            with log_file.open("w") as log:
                job['catalog_committed'] = None
                completed = import_worker_process(command, log, app)
            child, progress_error = progress_for(job_file, job)
            if child:
                reporter.current = child
                if child.get('commit_state') == 'committed' and isinstance(child.get('catalog_delta'), dict):
                    job['catalog_delta'] = child['catalog_delta']
            if completed.returncode:
                with log_file.open('rb') as log:
                    log.seek(0, 2)
                    log.seek(max(0, log.tell() - 8192))
                    tail = log.read().decode('utf-8', errors='replace')
                reason = (child or {}).get('error') or next((line for line in reversed(tail.splitlines()) if line.startswith('Import stopped: ')), None)
                reason = reason or ('Import process stopped. Details: ' + str(log_file))
                known_failure = child and child.get('stage') == 'failed' and child.get('outcome') == 'failed'
                committed = True if child and child.get('commit_state') == 'committed' else child.get('catalog_committed') if known_failure else None
                job.update(catalog_committed=committed,
                    diagnostics={'stage': (child or {}).get('workflow_stage', (child or {}).get('stage', 'subprocess')),
                        'error_type': (child or {}).get('error_type', 'ImportProcessStopped'), 'message': reason,
                        'traceback_path': (child or {}).get('traceback_path')})
                if committed is True:
                    job.update(status='complete_with_warnings', requires_reconciliation=True,
                        warnings=[{'stage': 'workspace_finalization', 'message': reason}], finished_at=now(),
                        message='Catalog committed, but workspace finalization needs attention. Check Data stores and diagnostics; do not assume the source rolled back.')
                    return
                if committed is not False:
                    job.update(status='interrupted', error=reason, requires_reconciliation=True, finished_at=now())
                    return
                raise ValueError(reason)
            job.update(status='refreshing_workspace', catalog_committed=True, warnings=[])
            reporter.emit('refreshing_workspace', commit_state='committed', catalog_committed=True)
            write_json(job_file, job)
            try:
                with db_lock, data_stores.registration_locks():
                    service.refresh()
                    job['status'] = 'rerunning_protocols'
                    reporter.emit('rerunning_protocols')
                    write_json(job_file, job)
                    proposals = protocol_suggestions.rerun(baselines, check['source_sha256'],
                        source.name, os.environ.get('USER', 'local-user'))
                    reporter.emit('preparing_supporting_voltage')
                    job['voltage_preparation']=app.extensions['cell_qc'].prepare_baselines(check['source_sha256'])
                    if job['voltage_preparation']['status']=='failed':
                        job['warnings'].append({'stage':'supporting_voltage_preparation','message':'Supporting voltage preparation failed; retry from Cell QC.',
                            'failures':job['voltage_preparation']['failures']})
                    preparation=prepare_annotations(progress=lambda phase:reporter.emit(phase))
                    job['annotation_preparation']=preparation
                    job['view_preparation']=prepare_published_views()
                    if preparation['status']=='failed':
                        job['warnings'].append({'stage':'annotation_preparation','message':preparation.get('reason','Preparation failed')})
                job['protocol_suggestions'] = proposals['counts']
                job['warnings'].extend(proposals['warnings'])
            except Exception as query_error:
                job['warnings'].append({'stage': 'post_import_refresh', 'message': str(query_error)})
                app.logger.exception('Import succeeded; post-import query suggestions could not complete')
            if job.get('origin') == 'h5-inbox' and source != original_source:
                # The watched inbox is staging for new library imports. Preserve
                # any older file still referenced by a sibling project.
                from disco.projects.datastore_deletion import managed_recording
                from disco.projects.recording_registry import recording_lock
                try:
                    with recording_lock(project_dir):
                        removable = managed_recording(project_dir, original_source)
                        if removable is not None:
                            staged = classify_source(removable, [])
                            if staged['source_sha256'] != check['source_sha256']:
                                raise ValueError('The inbox file changed after retention; it was not removed')
                            removable.unlink()
                            job['inbox_staging_removed'] = True
                except (OSError, ValueError) as cleanup_error:
                    job['warnings'].append({'stage': 'inbox_cleanup', 'message':
                        'The managed library copy is ready, but the inbox copy was kept: ' + str(cleanup_error)})
            job['recording_storage']['original_removal_safe'] = bool(removable_input and
                (job.get('managed_upload') or source != original_source))
            job.update(status='complete_with_warnings' if job['warnings'] else 'complete', finished_at=now())
            reporter.emit('complete', outcome='completed', commit_state='committed', catalog_committed=True)
        except Exception as error:
            error_message = str(error) or f'{type(error).__name__} during {reporter.current.get("stage", "job setup")}; inspect import diagnostics.'
            committed = job.get('catalog_committed')
            job.update(status='complete_with_warnings' if committed is True else 'interrupted' if committed is None else 'failed',
                       error=error_message, finished_at=now(),
                       diagnostics={'stage': reporter.current.get('stage', 'job_log'),
                           'error_type': type(error).__name__, 'message': error_message})
            if committed is True:
                job.setdefault('warnings', []).append({'stage': 'post_commit', 'message': error_message})
            elif committed is None:
                job['requires_reconciliation'] = True
            reporter.emit('failed', outcome='failed', error=error_message, error_type=type(error).__name__,
                catalog_committed=committed, commit_state='committed' if committed is True else 'unknown' if committed is None else 'not_started')
        finally:
            try:
                with db_lock:
                    record_event("import_job_" + job.get("status", 'interrupted'), {"job_file": str(job_file), **job},
                                 operation_uuid=job_file.stem,
                                 outcome="completed" if job.get("status") in {"complete", "complete_with_warnings", "duplicate"} else "failed")
            except Exception as audit_error:
                job["audit_write_error"] = str(audit_error)
                app.logger.exception("Import job could not be added to SQL action history")
            try:
                write_json(job_file, job)
            except Exception as persistence_error:
                app.logger.exception('Could not persist terminal import job; durable child progress may require reconciliation')
                reporter.emit('failed', outcome='failed', error='Terminal job log could not be saved: ' + str(persistence_error),
                    catalog_committed=job.get('catalog_committed'),
                    commit_state='committed' if job.get('catalog_committed') is True else 'unknown')
            finally:
                active_jobs.discard(job_file.stem)
                importing.release()

    def earlier_import_worker_alive():
        # An interrupted parser may still own a catalog transaction. PID plus
        # recorded creation time proves identity; a recycled PID does not block.
        from disco.projects.runtime_state import import_worker_alive
        return any(job.get('status') == 'interrupted' and import_worker_alive(job.get('progress'))
                   for job in read_jobs(log_dir(project_dir, 'app-jobs'), owner_run_id, active_jobs))

    @app.post('/api/jobs/<job_id>/acknowledge')
    def acknowledge_interrupted_job(job_id):
        # Dismisses an interrupted import from attention lists. It never
        # changes catalog evidence and is refused while its worker may run.
        if request.args or request.get_json(silent=True) != {}:
            raise ValueError('Acknowledge accepts an empty object')
        if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,127}', job_id):
            raise ValueError('Unknown import job')
        job_file = log_dir(project_dir, 'app-jobs') / (job_id + '.json')
        if job_file.is_symlink() or not job_file.is_file():
            return jsonify(error='Unknown import job'), 404
        from disco.projects.runtime_state import import_worker_alive
        current = read_job(job_file, owner_run_id, active_jobs)
        if current.get('status') != 'interrupted' or (current.get('diagnostics') or {}).get('stage') == 'job_log':
            return jsonify(error='Only a readable interrupted import job can be acknowledged'), 409
        if import_worker_alive(current.get('progress')):
            return jsonify(error='This import worker may still be running; it cannot be acknowledged yet'), 409
        for key in ('heartbeat_at', 'monitor_alive', 'elapsed_seconds', 'stage_elapsed_seconds', 'progress_age_seconds', 'job_uuid'):
            current.pop(key, None)
        current.update(acknowledged=True, acknowledged_at=now())
        write_json(job_file, current)
        return jsonify(job=read_job(job_file, owner_run_id, active_jobs))

    def submit_inbox(source, identity):
        if not importing.acquire(blocking=False):
            return False
        try:
            # An interrupted parser may still own a catalog transaction. Apply
            # the same conservative block as manual import admission.
            if earlier_import_worker_alive():
                importing.release()
                return False
            job_file = log_dir(project_dir, 'app-jobs') / (identity + '.json')
            write_json(job_file, {'status': 'queued', 'source': str(source), 'created_at': now(),
                                 'origin': 'h5-inbox', 'managed_upload': False,
                                 'owner_run_id': owner_run_id, 'catalog_committed': False})
            active_jobs.add(identity)
            threading.Thread(target=import_job, args=(source, job_file), daemon=True).start()
            return True
        except Exception:
            active_jobs.discard(identity)
            if importing.locked():
                importing.release()
            raise

    from workspace_h5_inbox import H5Inbox
    inbox = H5Inbox(project_dir, submit_inbox)
    app.extensions['h5_inbox'] = inbox

    @app.get('/api/import-inbox')
    def import_inbox_status():
        return jsonify(inbox.status())

    @app.post('/api/import-inbox/open-folder')
    def import_inbox_open_folder():
        if request.args or request.get_json(silent=True) != {}:
            raise ValueError('Open inbox accepts an empty object')
        inbox.open_folder()
        return jsonify(inbox.status())

    @app.post("/api/imports")
    def import_recording():
        if not importing.acquire(blocking=False):
            raise StaleWorkspace("An import is already running. Its progress is shown in Imports.")
        try:
            if earlier_import_worker_alive():
                raise StaleWorkspace('An earlier import child may still be running. Check Data stores and the interrupted job diagnostics before starting another import.')
            managed_upload, upload_directory_uuid = False, None
            if request.files:
                if set(request.files) != {'file'} or len(request.files.getlist('file')) != 1 or request.form:
                    raise ValueError('Upload exactly one recording file without additional fields')
                upload = request.files["file"]
                name = secure_filename(upload.filename or "")
                if Path(name).suffix.lower() not in {".h5", ".hdf5"}:
                    raise ValueError("Select a Symphony .h5 recording")
                managed_upload, upload_directory_uuid = True, str(uuid.uuid4())
                folder = managed_directory(project_dir, 'raw-uploads') / upload_directory_uuid
                folder.mkdir(parents=True)
                source = folder / name
                upload.save(source)
            else:
                body = request.get_json(silent=True)
                if not isinstance(body, dict) or set(body) != {'source_path'} or not isinstance(body['source_path'], str) or not body['source_path'].strip():
                    raise ValueError('Provide exactly one nonempty source_path string or upload one recording')
                candidate = Path(body["source_path"]).expanduser()
                if not candidate.is_absolute():
                    raise ValueError('Choose an absolute recording file path')
                source = candidate.resolve()
            if not source.is_file() or source.suffix.lower() not in {".h5", ".hdf5"}:
                raise ValueError("Choose an existing .h5 recording file")
            identity = str(uuid.uuid4())
            job_file = log_dir(project_dir, 'app-jobs') / (identity + ".json")
            write_json(job_file, {"status": "queued", "source": str(source), "created_at": now(),
                                  "managed_upload": managed_upload, "upload_directory_uuid": upload_directory_uuid,
                                  "owner_run_id": owner_run_id, "catalog_committed": False})
            active_jobs.add(identity)
            threading.Thread(target=import_job, args=(source, job_file), daemon=True).start()
            return jsonify(job_uuid=identity, status="queued"), 202
        except Exception:
            if 'identity' in locals():
                active_jobs.discard(identity)
            if importing.locked():
                importing.release()
            raise

    @app.get("/")
    @app.get("/<path:path>")
    def ui(path="index.html"):
        if path.startswith("api/"):
            return jsonify(error="Unknown API endpoint"), 404
        if not frontend.exists():
            return "Build workspace-app first with npm run build.", 503
        from workspace_frontend import project_frontend_response
        from disco.projects.project_inventory import project_inventory
        return project_frontend_response(frontend, path, lambda: project_inventory(app).current(project_dir),
            unavailable={'projects': [], 'current_project_uuid': service.project['project_uuid'], 'launcher': False})

    if shared_annotations:
        from disco.decisions.external_tags import register_external_tag_routes
        register_external_tag_routes(app,service,store,shared_annotations,db_lock)
        from disco.decisions.annotations import register_annotation_routes
        register_annotation_routes(app,service,shared_annotations,db_lock)
        from disco.decisions.tag_exchange import register_tag_exchange_routes
        register_tag_exchange_routes(app,service,shared_annotations,db_lock)
    from workspace_qc import register_qc_routes
    register_qc_routes(app, service, db_lock)
    # Selected-cell preparation and import own QC work; opening never reads all cells.
    from disco.metadata.search import register_search_routes
    register_search_routes(app, service, db_lock, membership_lookup=prepared_search_memberships)

    from disco.navigation.tree_pages import register_tree_page_routes
    register_tree_page_routes(app, service, db_lock, data_stores.registration_locks)
    from disco.navigation.matching_epochs import register_matching_epoch_routes
    register_matching_epoch_routes(app, service, db_lock, data_stores.registration_locks, explorer_request)
    from disco.workbench.candidate_exports import register_candidate_export_routes
    register_candidate_export_routes(app, service, store, explorer_history, db_lock, data_stores.registration_locks)
    from disco.workbench.workbench import register_workbench_routes
    register_workbench_routes(app, service, explorer_history, protocol_suggestions, state, revision_guard,
                              db_lock, data_stores.registration_locks, read_revision=workbench_read_revision)
    queue_manager=app.extensions['protocol_workbench']
    queue_manager.queue_prepared_policy=lambda: (selected_state._native_contract()
        and queue_manager._delta_reads()
        and (getattr(service,'_recovery_tracker',None) is not None or bool(queue_manager._prepared_queue)))
    queue_manager.queue_new_cells=prepared_queue_new_cells
    from disco.decisions.annotation_groups import register_group_annotation_routes
    register_group_annotation_routes(app, service, shared_annotations, db_lock, data_stores.registration_locks,
                                    revision_guard=revision_guard, receipt_table=annotation_group_receipts)
    # Current-state recovery is independent of the action log. Fake services in
    # route tests have no SQL schema; real servers always enable these backups.
    if hasattr(service.dj, 'Schema'):
        from workspace_state_snapshot import save as save_app_state
        from disco.backup.backup_scheduler import BackupScheduler
        with db_lock:
            # Declare layout storage before recovery installs its triggers and
            # before any query authority reaches a renderer. Lazy DDL on the
            # first tree read otherwise invalidates a freshly prepared view.
            tree_layout_store()
            save_app_state(project_dir, service.dj.conn(), service=service)
            if service._loaded:
                prepare_annotations(reuse=True)
                prepare_published_views()
        # The mirror is incremental (only rows changed since its watermark), so
        # each committed write updates it synchronously at its commit point;
        # there is no timer or background capture competing with requests.
        scheduler=BackupScheduler(lambda:save_app_state(project_dir,service.dj.conn(),service=service),
            db_lock,logger=app.logger)
        app.extensions['backup_scheduler']=scheduler
        if shared_annotations is not None:shared_annotations.on_commit=scheduler.request

        from disco.recovery import register_mutation_recovery
        register_mutation_recovery(app, scheduler,
            desktop_mode=lambda: os.environ.get('RIEKE_DESKTOP_MODE') == '1')

    if service.config.get('connection', {}).get('credential_provider', {}).get('kind') == 'native-project':
        from workspace_lifecycle import register_project_lifecycle
        close_prepared = False
        def stop_project_database():
            nonlocal close_prepared
            from disco.projects.runtime_state import project_runtime_state, STOPPED_CLEAN
            already_closed = close_prepared and project_runtime_state(project_dir)['state'] == STOPPED_CLEAN
            inbox.stop()
            if importing.locked() or active_jobs:
                inbox.start()
                raise ValueError('An inbox import started while closing; wait for it to finish')
            # A failed recovery flush is a retryable close. Keep every read
            # owner alive until this fallible preparation has succeeded.
            with db_lock:
                scheduler=app.extensions.get('backup_scheduler')
                try:
                    if not already_closed:
                        if scheduler is not None:scheduler.flush()
                        prepare_annotations()
                        close_prepared = True
                except Exception as error:
                    error.desktop_shutdown_stage = 'recovery_snapshot'
                    inbox.start()
                    raise
            # Completion callbacks take db_lock: never drain workers while
            # holding it. The lifecycle boundary has already drained requests.
            if trace_workers is not None:
                try:
                    trace_workers.close()
                except Exception as error:
                    error.desktop_shutdown_stage = 'trace_workers'
                    inbox.start()
                    raise
            navigation=app.extensions.get('disco.navigation.prepared')
            if navigation is not None:navigation.close()
            close_overview_publication()
            with db_lock:
                if not already_closed:
                    with contextlib.suppress(Exception):
                        service.dj.conn().close()
                from workspace_native_mysql import stop_native_database
                stop_native_database(project_dir)
                owner = json.loads((project_dir / 'database/native-owner.json').read_text())
                if owner.get('clean_shutdown') is not True:
                    raise ValueError('A clean database shutdown could not be verified')
                if scheduler is not None:scheduler.close(flush=False)
        if os.environ.get('RIEKE_DESKTOP_MODE') != '1':
            register_project_lifecycle(app, busy=lambda: bool(active_jobs) or importing.locked(),
                                       stop_database=stop_project_database)
        app.extensions['desktop_stop_database'] = stop_project_database
    return app


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project-dir", type=Path, required=True)
    parser.add_argument("--retinanalysis", type=Path, required=True)
    parser.add_argument("--port", type=int, default=8766)
    args = parser.parse_args()
    try:
        app = create_app(args.project_dir, args.retinanalysis)
    except Exception:
        failure = log_dir(args.project_dir, 'errors') / ('startup-' + str(uuid.uuid4()) + '.txt')
        failure.write_text(traceback.format_exc())
        raise
    handler = RotatingFileHandler(log_dir(args.project_dir, 'app-jobs') / 'server.log',
                                  maxBytes=5 * 1024 * 1024, backupCount=3)
    handler.setFormatter(logging.Formatter('%(asctime)s %(levelname)s %(message)s'))
    app.logger.addHandler(handler)
    logging.getLogger('werkzeug').addHandler(handler)
    app.logger.setLevel(logging.INFO)
    app.logger.info('Workspace started; managed project directory: %s', args.project_dir.resolve())
    from workspace_project_servers import release_server_record, write_server_record
    write_server_record(args.project_dir, app.extensions["workspace_service"].project["project_uuid"], args.port)
    from werkzeug.serving import make_server
    server = make_server('127.0.0.1', args.port, app, threaded=True)
    app.extensions['shutdown_project_server'] = server.shutdown
    app.extensions['h5_inbox'].start()
    try:
        server.serve_forever()
    finally:
        app.extensions['h5_inbox'].stop()
        navigation=app.extensions.get('disco.navigation.prepared')
        if navigation is not None:navigation.close()
        close_overview=app.extensions.get('close_overview_publication')
        if close_overview is not None:close_overview()
        try:
            close_traces = app.extensions.get('close_trace_workers')
            if close_traces is not None:
                close_traces()
        finally:
            server.server_close()
            release_server_record(args.project_dir)


if __name__ == "__main__":
    main()

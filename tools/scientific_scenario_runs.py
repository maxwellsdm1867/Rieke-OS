"""Pure historical checks for the seven retained managed desktop scenarios.

No paths are opened. File hashes, deadlines and cross-run independence belong
to the enclosing evidence reader. Specialized adapters check scientific content.
"""
from datetime import datetime
import math
import re

_PREFIX = 'preflight clone launch project '
_MAIN = 'pages tree-selection trace group-save '
_STANDARD = _MAIN + 'export readback first-quit reopen reopened-readback'
_END = ' final-quit immutability'
_MASK = 'mask_downloads shared_targets_sha256 mask_observation_fences restricted_page import_page mask_service_bindings'
_BARRIER = 'barrier_source_runtime barrier_prerequisites import_barrier barrier_accepted barrier_witness'
_WAIT = 'owned-import-advisory-lock scoped-import-wait-observation'
_UNITS = {
    'organization-baseline': (2, 'acceptance', None, '', 'import ' + _STANDARD, ''),
    'A.mask-json-roundtrip': (3, 'mask-roundtrip', 'mask-json-roundtrip-v1', 'ordinary-ui-mask-roundtrip',
        'import ' + _MAIN + 'mask-roundtrip mask-readback first-quit mask-reopen reopened-mask-readback', _MASK),
    'B.inclusion-export': (6, 'inclusion-export', 'inclusion-mask-export-v1',
        'ordinary-ui-mask-roundtrip ordinary-ui-included-export',
        'import ' + _MAIN + 'inclusion-mask-state mask-readback included-export included-readback first-quit '
        'inclusion-reopen reopened-mask-readback reopened-included-readback',
        _MASK + ' mask_prerequisites inclusion_launcher_verified included_export_requests'),
    'C.active-writer-drain': (4, 'writer-drain', 'writer-drain-v1',
        'owned-recording-flock strict-root-drain-once', 'writer-drain-import ' + _STANDARD,
        'writer_source_runtime writer_control writer_accepted writer_refusal'),
    'D1.import-barrier-feasibility': (7, 'import-barrier-feasibility', 'import-barrier-feasibility-v1',
        _WAIT, 'import-barrier-feasibility ' + _STANDARD, _BARRIER + ' barrier_terminal'),
    'Task05.live-selection-frozen-browse': (5, 'source-boundary', 'live-complete-selection-frozen-browse-v1',
        'ordinary-ui-pinned-selection-frozen-browse',
        'import pin-main live-selection second-import unchanged-main frozen-browse main-return frozen-return '
        'first-quit boundary-reopen', 'fixture_pair boundary_service_bindings'),
    'D2.interrupted-monitor-recovery': (8, 'interrupted-recovery', 'interrupted-import-recovery-v1',
        _WAIT + ' single-owned-project-monitor-sigterm recovery-health-and-drain owned-native-database-retirement',
        'interrupted-import first-quit recovery-reopen ' + _MAIN + 'export readback verify-tags',
        _BARRIER + ' recovery_prerequisites recovery_service_bindings initial_view_sha256 recovery_job '
        'recovery_result recovery_control recovery_scans'),
}
_COMMON = ('format version status started_at checks failures limits launcher_dependency_hashes harness_commit '
           'candidate_commit harness_source_root candidate_source_root execution_gate_version gate_sha256 '
           'bundle_inventory_sha256 fixture_receipt_sha256 runtime_generation fixture_root process_sessions')
_APP = '/Contents/MacOS/Disco'
_PY = '/Contents/Resources/runtime/python/bin/python3.11'
_DB = '/Contents/Resources/runtime/mysql/bin/mysqld'
_HELPERS = {f'/Contents/Frameworks/{name}.app/Contents/MacOS/{name}'
            for name in ('Disco Helper', 'Disco Helper (Renderer)')}
_CHANNELS = {'node', 'renderer'}


def _need(condition, code='invalid_run'):
    if not condition:
        raise ValueError(code)


def _keys(obj, names):
    _need(type(obj) is dict and obj.keys() == set(names.split()), 'run_fields')


def _integer(value, low=1, high=2**31 - 1):
    return type(value) is int and low <= value <= high


def _birth(value):
    return type(value) in (float, int) and math.isfinite(value) and 0 < value < 253402300800


def _digest(value):
    _need(re.fullmatch('[0-9a-f]{64}', value), 'run_digest')


def _uuid(value):
    _need(re.fullmatch('[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}', value), 'run_uuid')


def _true(obj, names):
    _need(all(obj[k] is True for k in names.split()), 'run_confirmation')


def _ports(obj):
    ports, listeners = obj['ports'], obj['listeners']
    _need(type(ports) is list and type(listeners) is list and len(ports) == len(set(ports)) == len(listeners))
    _need(all(_integer(port, 1024, 65535) for port in ports), 'run_port')
    for row in listeners:
        _keys(row, 'host port')
        _need(row['host'] == '127.0.0.1' and _integer(row['port']), 'run_listener')
    _need(set(ports) == {row['port'] for row in listeners}, 'run_listeners')
    return set(ports)


def _launcher(launcher, shutdown, root):
    _keys(launcher, 'pid anchored_created endpoint_hashes errors quit_requested quit_delivered '
          'provisional_quit_transport_errors socket_error_observations output_lines output_bytes exit '
          'first_instrumentation_disconnect instrumentation_socket_states main_attached renderer_attached waiting_for_debugger')
    _true(launcher, 'quit_requested quit_delivered main_attached renderer_attached')
    _need(launcher['errors'] == [] and launcher['waiting_for_debugger'] is False)
    _need(launcher['exit'] == {'code': 0, 'signal': None} and type(launcher['exit']['code']) is int)
    _need(_integer(launcher['pid']) and launcher['anchored_created'] == root['created'])
    endpoints = launcher['endpoint_hashes']
    disconnect = launcher['first_instrumentation_disconnect']
    _keys(disconnect, 'instrumentation_sockets_closed application_exit_not_implied channels')
    _true(disconnect, 'instrumentation_sockets_closed application_exit_not_implied')
    states = launcher['instrumentation_socket_states']
    _need(endpoints.keys() == states.keys() == disconnect['channels'].keys() == _CHANNELS)
    for channel, endpoint in endpoints.items():
        _keys(endpoint, 'host port sha256')
        _digest(endpoint['sha256'])
        _need(endpoint['host'] == '127.0.0.1' and _integer(endpoint['port']))
        state = states[channel]
        _keys(state, 'socket_present ready_state controller_close_requested close_event_observed')
        _true(state, 'socket_present controller_close_requested close_event_observed')
        _need(state['ready_state'] in ('CLOSED', 'CLOSING'))
        initial = disconnect['channels'][channel]
        _true(initial, 'settled_closed socket_present controller_close_requested close_event_observed')
        _need(initial == dict(state, settled_closed=True), 'run_disconnect')
    _need(len(root['ports']) == 2 and set(root['ports']) == {v['port'] for v in endpoints.values()})
    _need(len({v['sha256'] for v in endpoints.values()}) == 2)
    observations = launcher['socket_error_observations']
    provisional = launcher['provisional_quit_transport_errors']
    _need(provisional == shutdown['quit_transport_errors'])
    for rows in (observations, provisional):
        _need(type(rows) is list and len(rows) <= 20)
        for row in rows:
            _need(row['phase'] in ('requested', 'delivered') and row['channel'] in _CHANNELS)
            if rows is observations:
                _keys(row, 'channel phase controller_close_requested')
                _need(type(row['controller_close_requested']) is bool)
            else:
                _keys(row, 'channel phase message')
                _need(row['message'] == 'Owned socket transport failed')
    lines = launcher['output_lines']
    _need(type(lines) is list and lines and _integer(launcher['output_bytes']))
    for line in lines:
        _keys(line, 'bytes content stream')
        _need(line['stream'] in ('stdout', 'stderr') and line['content'] == '[owned app output withheld]'
              and _integer(line['bytes'], 0))
    _need(sum(line['bytes'] for line in lines) == launcher['output_bytes'])


def _shutdown(q, by_pid, ports, monitor, fault, root, barrier):
    _keys(q, 'recorded_processes ports listeners sockets_removed pid_creation_time_verified '
          'actual_child_preferences_verified singleton_refreshes maintenance_absences runtime_admission_retired '
          'exit_code root_service_record_removed quit_transport_errors' + (' fault_exit' if fault else '')
          + (' project_absences' if 'project_absences' in q else '')
          + (' mysql_absences' if 'mysql_absences' in q else ''))
    _true(q, 'pid_creation_time_verified actual_child_preferences_verified runtime_admission_retired')
    _need(q['root_service_record_removed'] is (not fault) and _integer(q['exit_code'], 0, 0))
    _need(_integer(q['recorded_processes']) and q['recorded_processes'] == len(by_pid))
    # Aggregate inventories retain the MySQL endpoint after a live row drains.
    # Chromium and MySQL each retain their short and canonical socket paths.
    aggregate = _ports(q)
    _need(len(aggregate) == 5 and ports <= aggregate and _integer(q['sockets_removed'], 4, 4))
    _need(q['maintenance_absences'] == [] and type(q['singleton_refreshes']) is list)
    if q['singleton_refreshes']:
        event, = q['singleton_refreshes']
        _keys(event, 'pid created ppid executable profile_link session prior_singleton historical_endpoints '
                     'refresh_count exit_notification refresh_endpoints status' +
              (' settle_ms elapsed_ms' if barrier else ''))
        if barrier:
            _need(_integer(event['settle_ms'], 15, 15) and _integer(event['elapsed_ms'],15,249),
                  'singleton settle')
        _uuid(event['session'])
        proof, = root['chromium_singleton_sockets']
        expected = dict(proof, session=event['session'], **{k:root[k] for k in ('pid','created','ppid','executable')})
        _need(event['prior_singleton'] == expected and all(event[k] == expected[k] for k in
              ('pid','created','ppid','executable','profile_link')), 'singleton identity')
        _need(event['status'] == 'fresh-root-absent' and event['refresh_endpoints'] is None
              and event['exit_notification'] == dict(result='exit-notified',timeout_ms=180 if barrier else 100)
              and _integer(event['refresh_count'],1,1), 'singleton exit')
        endpoints = event['historical_endpoints']
        _keys(endpoints, 'ports listeners sockets')
        _need(_ports(endpoints) <= aggregate and endpoints['sockets'] == [proof['socket']])
    if 'project_absences' in q:
        _need(not fault and type(q['project_absences']) is list)
        event, = q['project_absences']
        _keys(event, 'session pid ppid created parent_created verified_missing timeout_ms elapsed_ms '
                     'registry_timing database_pid database_created database_verified_missing')
        _uuid(event['session'])
        _true(event,'verified_missing database_verified_missing')
        db = by_pid[event['database_pid']]
        _need(event['pid'] == monitor['pid'] == db['ppid'] and event['created'] == monitor['created']
              and event['ppid'] == monitor['ppid'] and event['parent_created'] == by_pid[monitor['ppid']]['created']
              and db['created'] == event['database_created'] and db['executable'].endswith(_DB)
              and 'version_probe' not in db and _integer(event['elapsed_ms'],0,249)
              and (event['registry_timing'],event['timeout_ms']) in
              (('replacement-notified',200),('already-empty',0),('replaced-at-registration',0)), 'project exit')
    if 'mysql_absences' in q:
        _need(not fault and type(q['mysql_absences']) is list)
        event, = q['mysql_absences']
        _keys(event, 'session pid ppid created parent_created verified_missing timeout_ms elapsed_ms runtime_timing')
        _uuid(event['session'])
        _true(event, 'verified_missing')
        child = by_pid[event['pid']]
        _need(child['executable'].endswith(_DB) and child['created'] == event['created'])
        _need(child['ppid'] == event['ppid'] == monitor['pid'] and event['parent_created'] == monitor['created'])
        _need(_integer(event['elapsed_ms'], 0, 250) and _integer(event['timeout_ms'], 0, 200))
        _need((event['runtime_timing'], event['timeout_ms']) in (('already-unlinked', 0), ('unlink-notified', 200)))


def _session(r, s, q, index, binding, fault):
    _keys(s, 'session_id records launcher exit_code')
    _uuid(s['session_id'])
    _need(_integer(s['exit_code'], 0, 0) and type(s['records']) is list and s['records'])
    rows = s['records']
    by_pid = {row['pid']: row for row in rows}
    _need(len(rows) == len(by_pid), 'run_duplicate_pid')
    root = by_pid[s['launcher']['pid']]
    controller = root['ppid']
    _need(controller not in by_pid and controller > 1)
    bundle = r['runtime_generation']['bundle']
    home = r['fixture_root'] + '/home'
    ports, roles = set(), {}
    probes = set()
    for row in rows:
        _keys(row, 'pid ppid created executable isolation ports listeners sockets'
              + (' chromium_singleton_sockets' if row is root else '')
              + (' version_probe' if 'version_probe' in row else ''))
        _need(_integer(row['pid'], 2) and _integer(row['ppid']) and _birth(row['created']))
        _keys(row['isolation'], 'HOME RIEKE_PREFERENCES_DIR')
        _need(row['isolation']['HOME'] == home and
              row['isolation']['RIEKE_PREFERENCES_DIR'] in (None, home + '/.rieke-os'), 'run_isolation')
        _need(row['executable'].startswith(bundle))
        role = row['executable'][len(bundle):]
        if 'version_probe' in row:
            _need(row['version_probe'] is True and role in {_DB, _DB.removesuffix('d'), _DB.removesuffix('d')+'dump'}
                  and row['ports'] == row['listeners'] == row['sockets'] == [], 'version probe')
            probes.add(row['pid'])
            role = 'version'
        _need(role in _HELPERS | {_APP, _PY, _DB, 'version'} and (role == _APP) == (row is root), 'run_image')
        roles[row['pid']] = role
        current = _ports(row)
        _need(not current.intersection(ports) and (not current or role in (_APP, _PY, _DB)))
        ports.update(current)
        if role == _APP:
            proof, = row['chromium_singleton_sockets']
            _keys(proof, 'socket canonical_socket profile_link')
            _need(row['isolation']['RIEKE_PREFERENCES_DIR'] == home + '/.rieke-os')
            socket = proof['socket']
            _need(row['sockets'] == [socket] and proof['canonical_socket'] == '/private' + socket)
            _need(proof['profile_link'] == home + '/state/SingletonSocket' and
                  re.fullmatch('/var/folders/[a-zA-Z0-9_/]+/T/scoped_dir[a-zA-Z0-9]+/SingletonSocket', socket))
        elif role == _DB and row['sockets']:
            socket, = row['sockets']
            _need(re.fullmatch('/tmp/rieke-mysql-[0-9]+-[a-f0-9]{24}/mysql[.]sock', socket))
        else:
            _need(row['sockets'] == [])
    _launcher(s['launcher'], q, root)
    # The final monitor row can already have drained its listener. Require
    # unique project lineage through the database, even when the port is gone.
    services = [row for row in rows if roles[row['pid']] == _PY and row['ports']]
    service, = [row for row in services if row['ppid'] == root['pid']]
    if fault:
        monitor = by_pid[r['recovery_result']['fault']['monitor_pid']]
    else:
        monitor_pid, = {row['ppid'] for row in rows if roles[row['pid']] == _DB}
        monitor = by_pid[monitor_pid]
    _need(roles[monitor['pid']] == _PY and monitor['ppid'] == service['pid']
          and len(service['ports']) == 1 and len(monitor['ports']) <= 1 and
          all(row in (service,monitor) for row in services))
    _need(_HELPERS | {_DB} <= set(roles.values()))
    _need(sum(bool(row['ports']) for row in rows if roles[row['pid']] == _DB) <= 1)
    orphan = {r['recovery_result']['fault']['child_pid']: _PY,
              r['recovery_result']['fault']['database_pid']: _DB} if fault else {}
    # The inventory keeps each process's last sampled row. A fast child
    # may already be gone by the first periodic poll after monitor exit.
    # The synchronous witness must still prove adoption before lock release.
    if fault:
        proof = r['recovery_result']['fault']
        _true(proof, 'monitor_absent child_reparented database_reparented descriptor_verified')
        child = by_pid[proof['child_pid']]
        _need(roles[child['pid']] == _PY and not child['ports'] and not child['sockets'])
        if child['ppid'] == monitor['pid']:
            del orphan[child['pid']]
    _need({row['pid']: roles[row['pid']] for row in rows if row['ppid'] == 1} == orphan)
    for row in rows:
        parent, role = row['ppid'], roles[row['pid']]
        if parent in by_pid:
            _need(by_pid[parent]['created'] <= row['created'])
        _need(parent not in probes, 'version probe descendant')
        if row['pid'] in probes:
            lineage = set()
            while parent != root['pid']:
                _need(parent in by_pid and parent not in lineage and roles[parent] == _PY, 'probe lineage')
                lineage.add(parent)
                parent = by_pid[parent]['ppid']
            _need(lineage, 'version probe supervisor')
            continue
        if row['pid'] in orphan or row is root:
            continue
        allowed = {root['pid']} if role in _HELPERS else {monitor['pid']} if role == _DB else {
            controller, root['pid'], service['pid'], monitor['pid']}
        _need(parent in allowed, 'run_lineage')
    if binding:
        _need(r[binding][index] == dict(session_id=s['session_id'], pid=service['pid'], created=service['created'],
              root_pid=root['pid'], root_created=root['created'], source_commit=r['candidate_commit'],
              application_version='0.2.17', port=service['ports'][0], owned_loopback_listener=True))
        _true(r[binding][index], 'owned_loopback_listener')
    _shutdown(q, by_pid, ports, monitor, fault, root, r["execution_gate_version"] in (7,8))
    if fault:
        _retirement(r, q, monitor, by_pid)
    return controller, set(by_pid)

def _retirement(r, q, monitor, by_pid):
    result, control = r['recovery_result'], r['recovery_control']
    f, t = result['fault'], result['retirement']
    _need(result['state'] == 'recovered' and control['events'][-1] == result)
    _true(control, 'released recovery_attempted')
    _need(control['exit'] == {'code': 0, 'signal': None} and type(control['exit']['code']) is int
          and control['errors'] == [] and control['inspector_exit_unconfirmed'] is False)
    _true(result['release'], 'lock_release_confirmed connection_closed acquisition_attempted')
    _need(result['release']['deadline_expired'] is False and result['release']['reason'] == 'commanded')
    _true(f, 'monitor_absent recovery_required child_reparented database_reparented descriptor_verified '
          'exclusive_probe_denied sole_owned_holder')
    _keys(t, 'job_uuid progress_sha256 monitor_job_sha256 child_absent lease_acquired authorization_status '
          'drain_status database_pid clean_shutdown database_absent stale_service_removed project_uuid session_id')
    _true(t, 'child_absent lease_acquired clean_shutdown database_absent stale_service_removed')
    _need(all(_integer(t[k], 409, 409) for k in ('authorization_status', 'drain_status')))
    _digest(t['progress_sha256'])
    _digest(t['monitor_job_sha256'])
    _need(t['progress_sha256'] != t['monitor_job_sha256'])
    _need(t['job_uuid'] == f['job_uuid'] == r['recovery_job']['job_uuid'])
    _uuid(t['job_uuid'])
    _need(t['session_id'] == f['session_id'] == r['process_sessions'][0]['session_id'])
    _need(t['project_uuid'] == f['project_uuid'] == r['checks'][3]['evidence']['project_uuid'])
    _need(t['database_pid'] == f['database_pid'] and f['monitor_pid'] == monitor['pid'])
    for key in ('database_pid', 'child_pid'):
        _need(_integer(f[key]) and by_pid[f[key]]['created'] >= monitor['created'])
    _need(f['child_pid'] == control['child']['pid'] and by_pid[f['child_pid']]['created'] == control['child']['created'])
    item = r['checks'][4]['evidence']
    _true(item, 'monitor_interrupted child_commit_verified')
    _need(item['monitor_pid'] == monitor['pid'] and item['progress_sha256'] == t['progress_sha256'])
    scan = r['recovery_scans']
    _keys(scan, 'observed idle refused failed pending')
    _need(all(_integer(v, 0, 64) for v in scan.values()) and scan['failed'] == scan['pending'] == 0
          and scan['observed'] == scan['idle'] + scan['refused'])
    exit_info = q['fault_exit']
    _keys(exit_info, 'clean root_service_record_removed services_closed drafts_saved reason requested_at '
          'registry_sha256 preserved_view_sha256')
    _need(exit_info['services_closed'] is True and exit_info['clean'] is exit_info['drafts_saved']
          is exit_info['root_service_record_removed'] is False)
    _need(exit_info['reason'] == 'The latest view could not be saved. The last saved view is retained.')
    _need(exit_info['preserved_view_sha256'] == r['initial_view_sha256'])
    _digest(exit_info['registry_sha256'])
    _digest(r['initial_view_sha256'])
    datetime.strptime(exit_info['requested_at'], '%Y-%m-%dT%H:%M:%S.%fZ')


def _reopen(version, r, evidence, session, project):
    if version == 8:
        row = evidence['recovery-reopen']
        _need(row['job_uuid'] == r['recovery_job']['job_uuid'])
        _need(row['replaced_fault_registry_sha256'] == evidence['first-quit']['fault_exit']['registry_sha256'])
        _need(row['hashes']['progress'] == r['recovery_result']['retirement']['progress_sha256'])
        _need(row['status'] == 'interrupted' and row['monitor_alive'] is False)
        _true(row, 'catalog_committed requires_reconciliation diagnostics_verified')
    elif version == 5:
        row = evidence['boundary-reopen']['main']['cold_main_entry']
    else:
        name = {3: 'mask-reopen', 6: 'inclusion-reopen'}.get(version, 'reopen')
        _true(evidence[name], 'same_project_uuid new_session')
        actions = ['overview', 'protocol', 'inspect', 'split-tree']
        actions += (['before-mask-focus', 'before-mask-leaf-click', 'mask-focus-ready'] * 3
                    if version in (3, 6) else ['next', 'focus', 'painted'])
        fences = r['reopen_trace_fences']
        _need([f['action'] for f in fences] == actions and len({f['owner_token'] for f in fences}) == 1)
        previous = 0
        for fence in fences:
            _keys(fence, 'action session_id owner_token through quiet_ms')
            _need(fence['session_id'] == session and _integer(fence['owner_token'])
                  and _integer(fence['through'], previous) and _integer(fence['quiet_ms'], 400, 400))
            previous = fence['through']
        return
    _need(row['session_id'] == session and row['project_uuid'] == project)


def _run(unit, r, g, approval):
    version, suffix, scenario, authority, middle, extras = _UNITS[unit]
    _keys(r, _COMMON + ' ' + extras + (' scenario' if scenario else '') +
          (' reopen_trace_fences' if version not in (5, 8) else ''))
    _need(r['format'] == 'disco-organization-' + suffix and _integer(r['version'], 1, 1))
    _need(g['format'] == 'disco-organization-execution-gate' and _integer(g['version'], version, version))
    _need(_integer(r['execution_gate_version'], version, version))
    if scenario:
        _need(g['scenario'] == r['scenario'] == scenario and g['control_authority'] == authority.split())
    else:
        _need('scenario' not in g and 'control_authority' not in g)
    _need(r['status'] == g['status'] == 'passed' and r['failures'] == [])
    limits = ['Synthetic correctness only; no performance or release qualification.',
              'Only owned native project-folder chooser return is substituted; no HTTP or scientific mocks.',
              'No paused legacy/Ovation/newH5port/nativeexport experiment.']
    if version == 5:
        limits.append('Positive native browse/complete-selection/frozen reads only; no induced stale or partial-response fault coverage.')
    _need(r['limits'] == limits)
    _need(g['parent_review'] == approval['status'] == 'approved' and approval['approver'] == '/root')
    _need(g['extra_environment_keys'] == [] and g['quiet_window_reference'])
    _need(approval['immediate_quiet'] if version == 5 else approval['immediate_quiet'] is True)
    gate_hash = approval['gate']['sha256'] if version == 5 else approval['gate_sha256']
    _digest(gate_hash)
    _need(r['gate_sha256'] == gate_hash and approval['reviews'].keys() == {'spec', 'standards'})
    reviews = [v['sha256'] if version == 5 else v for v in approval['reviews'].values()]
    for review in reviews:
        _digest(review)
    _need(len(set(reviews)) == 2)
    for field in ('candidate_commit', 'harness_commit', 'candidate_source_root', 'bundle_inventory_sha256', 'fixture_receipt_sha256'):
        _need(r[field] == g[field], 'run_binding')
    _need(all(re.fullmatch('[a-f0-9]{40}', r[k]) for k in ('candidate_commit', 'harness_commit')))
    _digest(r['bundle_inventory_sha256'])
    _digest(r['fixture_receipt_sha256'])
    _need(r['launcher_dependency_hashes'] == g['launcher_dependencies'])
    _need(g['launcher_dependencies'].keys() == {'lib/coreBundle.js', 'types/types.d.ts'})
    for value in g['launcher_dependencies'].values():
        _digest(value)
    _need(re.fullmatch('/private/var/folders/[a-zA-Z0-9_/]+/T/disco-organization-acceptance-[a-zA-Z0-9]+', r['fixture_root']))
    home = r['fixture_root'] + '/home'
    generation = r['runtime_generation']
    _digest(generation['id'])
    bundle = home + '/Library/Application Support/Rieke OS/application-versions/unsigned-testing/darwin-arm64/generations/'
    _need(generation == dict(id=generation['id'], bundle=bundle + generation['id'] + '/Disco.app',
                            source_commit=r['candidate_commit'], inventory_sha256=r['bundle_inventory_sha256']))
    steps = (_PREFIX + middle + _END).split()
    _need(type(r['checks']) is list and [row['name'] for row in r['checks']] == steps, 'run_order')
    evidence = {}
    for row in r['checks']:
        _keys(row, 'name status evidence')
        _need(row['status'] == 'passed' and type(row['evidence']) is dict and row['evidence'], 'run_step')
        evidence[row['name']] = row['evidence']
    common = {'preflight': 'source_clean source_package_fixture_bound prerequisite_evidence_verified',
              'clone': 'fresh_owned_home clone_inventory_equal managed_generation_prepared',
              'immutability': 'bundle_and_sources_unchanged'}
    if version == 5:
        common['immutability'] += ' second_fixture_and_managed_source_unchanged staged_second_input_unchanged'
    for name, flags in common.items():
        _keys(evidence[name], flags)
        _true(evidence[name], flags)
    project, launch = evidence['project'], evidence['launch']
    _keys(project, 'project_uuid project_path existing_default_author_selected')
    _uuid(project['project_uuid'])
    _need(project['project_path'] == home + '/projects/synthetic-project' and project['existing_default_author_selected'] is True)
    _keys(launch, 'packaged version session_id isolation_verified runtime_admission_verified')
    _true(launch, 'packaged isolation_verified runtime_admission_verified')
    _need(type(r['process_sessions']) is list)
    first, second = r['process_sessions']
    _need(launch['version'] == '0.2.17' and launch['session_id'] == first['session_id'] != second['session_id'])
    _reopen(version, r, evidence, second['session_id'], project['project_uuid'])
    binding = {3: 'mask', 6: 'mask', 5: 'boundary', 8: 'recovery'}.get(version)
    if binding:
        binding += '_service_bindings'
        _need(type(r[binding]) is list and len(r[binding]) == 2)
    controller, first_pids = _session(r, first, evidence['first-quit'], 0, binding, version == 8)
    other, second_pids = _session(r, second, evidence['final-quit'], 1, binding, False)
    _need(controller == other and first_pids.isdisjoint(second_pids), 'run_sessions')


def validate_run(unit, receipt, gate, approval):
    """Validate a decoded retained run or raise a fixed, non-sensitive code."""
    try:
        _run(unit, receipt, gate, approval)
    except (KeyError, IndexError, TypeError, AttributeError, ArithmeticError, RecursionError, ValueError):
        raise ValueError('invalid_scenario_run') from None

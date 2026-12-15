"""Fabricated lifecycle inputs only. No original evidence or process access."""
from copy import deepcopy
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'tools'))
import scientific_scenario_runs as runs
sys.path.pop(0)


def _id(n):
    return f'00000000-0000-4000-8000-{n:012d}'


def _listeners(ports):
    return [dict(host='127.0.0.1', port=p) for p in ports]


def _session(home, bundle, base):
    ports = list(range(base, base + 5))
    records = []
    for offset, parent, image, listeners in [
        (0, 8, runs._APP, ports[:2]), (1, base, runs._PY, ports[2:3]),
        (2, base + 1, runs._PY, ports[3:4]), (3, base + 2, runs._DB, []),
        *((4 + i, base, name, []) for i, name in enumerate(sorted(runs._HELPERS))),
    ]:
        records.append(dict(pid=base + offset, ppid=parent, created=base + offset, executable=bundle + image,
                            isolation=dict(HOME=home, RIEKE_PREFERENCES_DIR=home + '/.rieke-os'),
                            ports=listeners, listeners=_listeners(listeners), sockets=[]))
    socket = '/var/folders/x/y/T/scoped_dirabc/SingletonSocket'
    records[0].update(sockets=[socket], chromium_singleton_sockets=[dict(
        socket=socket, canonical_socket='/private' + socket, profile_link=home + '/state/SingletonSocket')])
    states = {key: dict(socket_present=True, controller_close_requested=True, close_event_observed=True,
                        ready_state='CLOSED') for key in ('node', 'renderer')}
    disconnect = dict(instrumentation_sockets_closed=True, application_exit_not_implied=True,
                      channels={k: dict(v, settled_closed=True) for k, v in states.items()})
    launcher = dict(pid=base, anchored_created=base, errors=[], quit_requested=True, quit_delivered=True,
                    main_attached=True, renderer_attached=True, waiting_for_debugger=False, output_bytes=7,
                    output_lines=[dict(stream='stderr', bytes=7, content='[owned app output withheld]')],
                    provisional_quit_transport_errors=[], socket_error_observations=[], exit=dict(code=0, signal=None),
                    first_instrumentation_disconnect=disconnect, instrumentation_socket_states=states,
                    endpoint_hashes={k: dict(_listeners(ports)[i], sha256=str(i)*64)
                                     for i, k in enumerate(states)})
    quit_row = dict(recorded_processes=len(records), ports=ports, listeners=_listeners(ports), sockets_removed=4,
                    pid_creation_time_verified=True, actual_child_preferences_verified=True, singleton_refreshes=[],
                    maintenance_absences=[], runtime_admission_retired=True, exit_code=0,
                    root_service_record_removed=True, quit_transport_errors=[])
    return dict(session_id=_id(base), records=records, launcher=launcher, exit_code=0), quit_row


def _fixture():
    root = '/private/var/folders/x/y/T/disco-organization-acceptance-example'
    home = root + '/home'
    generation = 'a'*64
    bundle = home + '/Library/Application Support/Rieke OS/application-versions/unsigned-testing/darwin-arm64/generations/' + generation + '/Disco.app'
    first, quit1 = _session(home, bundle, 2000)
    second, quit2 = _session(home, bundle, 3000)
    names = ('preflight clone launch project import pages tree-selection trace group-save export readback '
             'first-quit reopen reopened-readback final-quit immutability').split()
    steps = {name: dict(specialized=True) for name in names}
    steps.update(preflight=dict(source_clean=True, source_package_fixture_bound=True, prerequisite_evidence_verified=True),
                 clone=dict(fresh_owned_home=True, clone_inventory_equal=True, managed_generation_prepared=True),
                 launch=dict(packaged=True, version='0.2.17', session_id=first['session_id'],
                             isolation_verified=True, runtime_admission_verified=True),
                 project=dict(project_uuid=_id(4), project_path=home + '/projects/synthetic-project',
                              existing_default_author_selected=True),
                 reopen=dict(new_session=True, same_project_uuid=True), immutability=dict(bundle_and_sources_unchanged=True))
    steps['first-quit'], steps['final-quit'] = quit1, quit2
    deps = {'lib/coreBundle.js': 'a'*64, 'types/types.d.ts': 'b'*64}
    common = dict(status='passed', candidate_commit='c'*40, harness_commit='d'*40, candidate_source_root='/candidate',
                  bundle_inventory_sha256='e'*64, fixture_receipt_sha256='f'*64)
    gate = dict(common, format='disco-organization-execution-gate', version=2, parent_review='approved',
                quiet_window_reference='/quiet', extra_environment_keys=[], launcher_dependencies=deps)
    approval = dict(status='approved', approver='/root', reviews=dict(spec='4'*64, standards='5'*64),
                    immediate_quiet=True, gate_sha256='3'*64)
    limits = ['Synthetic correctness only; no performance or release qualification.',
              'Only owned native project-folder chooser return is substituted; no HTTP or scientific mocks.',
              'No paused legacy/Ovation/newH5port/nativeexport experiment.']
    receipt = dict(common, format='disco-organization-acceptance', version=1, started_at='2026-12-15T01:00:00Z',
                   limits=limits, harness_source_root='/test', execution_gate_version=2, launcher_dependency_hashes=deps,
                   checks=[dict(name=k, status='passed', evidence=steps[k]) for k in names], failures=[],
                   runtime_generation=dict(id=generation, bundle=bundle, source_commit='c'*40, inventory_sha256='e'*64),
                   gate_sha256='3'*64, fixture_root=root, process_sessions=[first, second],
                   reopen_trace_fences=[dict(action=x, owner_token=4, session_id=second['session_id'], through=i, quiet_ms=400)
                                        for i, x in enumerate('overview protocol inspect split-tree next focus painted'.split())])
    return receipt, gate, approval


class ScenarioRuns(unittest.TestCase):
    def test_baseline_and_adverse_mutations(self):
        sample = _fixture()
        self.assertIsNone(runs.validate_run('organization-baseline', *sample))
        for changes in (
            ('0.failures', ['secret']), ('0.failure_cleanup', {}), ('1.control_authority', []),
            ('1.version', True), ('0.checks.1.status', 'skipped'), ('0.checks.1.name', 'launch'),
            ('0.checks.3.evidence', {}), ('0.checks.15.evidence.bundle_and_sources_unchanged', 1),
            ('0.process_sessions.0.records.2.ppid', 8), ('0.process_sessions.1.records.3.ppid', 1),
            ('0.process_sessions.0.records.0.created', float('inf')),
            ('0.process_sessions.0.records.1.isolation.HOME', '/secret'),
            ('0.process_sessions.1.records.0.listeners.0.host', '0.0.0.0'),
            ('0.process_sessions.0.launcher.exit.code', False),
            ('0.process_sessions.0.launcher.exit.signal', 'SIGTERM'),
            ('0.process_sessions.0.launcher.first_instrumentation_disconnect.channels.node.settled_closed', False),
            ('0.process_sessions.0.launcher.quit_delivered', False),
            ('0.process_sessions.1.launcher.errors', ['secret']),
            ('0.process_sessions.1.launcher.socket_error_observations', [dict(channel='node', phase='work')]),
            ('0.checks.11.evidence.runtime_admission_retired', False),
            ('0.checks.11.evidence.root_service_record_removed', False),
            ('0.checks.14.evidence.ports', []), ('0.checks.14.evidence.sockets_removed', 3),
            ('0.reopen_trace_fences.0.quiet_ms', 0), ('0.runtime_generation.source_commit', 'a'*40),
            ('2.gate_sha256', 'e'*64), ('2.immediate_quiet', False), ('2.reviews.standards', '4'*64),
        ):
            path, value = changes
            with self.subTest(path=path):
                args = deepcopy(sample)
                *prefix, name = path.split('.')
                target = args
                for part in prefix:
                    target = target[int(part) if part.isdecimal() else part]
                target[name] = value
                with self.assertRaisesRegex(ValueError, '^invalid_scenario_run$'):
                    runs.validate_run('organization-baseline', *args)

    def test_version_probe_needs_distinct_owned_supervisor(self):
        sample = _fixture()
        r = sample[0]
        rows = r['process_sessions'][0]['records']
        extra = dict(rows[3], pid=2400, created=2400, version_probe=True,
                     executable=r['runtime_generation']['bundle']+runs._DB, ports=[], sockets=[], listeners=[])
        rows.append(extra)
        r['checks'][11]['evidence']['recorded_processes'] += 1
        runs.validate_run('organization-baseline', *sample)
        for change in (dict(ppid=2000),dict(ppid=2400),dict(version_probe=1),dict(sockets=['unexpected'])):
            rows[-1] = dict(extra, **change)
            with self.assertRaises(ValueError):
                runs.validate_run('organization-baseline', *sample)

    def test_exit_witnesses_require_exact_root_project_and_child(self):
        sample = _fixture()
        rows = sample[0]['process_sessions'][0]['records']
        q = sample[0]['checks'][11]['evidence']
        root,service,monitor,db = rows[:4]
        session = _id(777)
        event = dict(session=session, pid=monitor['pid'], ppid=service['pid'], created=monitor['created'],
                     parent_created=service['created'], verified_missing=True, timeout_ms=200, elapsed_ms=22,
                     registry_timing='replacement-notified',database_pid=db['pid'],database_created=db['created'],
                     database_verified_missing=True)
        q['project_absences'] = [event]
        runs.validate_run('organization-baseline', *sample)
        for key,value in [('database_pid',root['pid']),('database_verified_missing',False),('elapsed_ms',250)]:
            q['project_absences'] = [{**event,key:value}]
            with self.assertRaises(ValueError):
                runs.validate_run('organization-baseline', *sample)
        del q['project_absences']
        proof = root['chromium_singleton_sockets'][0]
        identity = {k:root[k] for k in ('pid','ppid','created','executable')}
        prior = dict(proof,**identity,session=session)
        q['singleton_refreshes'] = [dict(identity,profile_link=proof['profile_link'],session=session,
            prior_singleton=prior,refresh_count=1,exit_notification=dict(result='exit-notified',timeout_ms=100),
            historical_endpoints={k:root[k] for k in ('ports','listeners','sockets')},
            refresh_endpoints=None,status='fresh-root-absent')]
        runs.validate_run('organization-baseline', *sample)
        q['singleton_refreshes'][0]['exit_notification']['result']='timeout'
        with self.assertRaises(ValueError):
            runs.validate_run('organization-baseline', *sample)

    def test_other_unit_cannot_relabel_baseline(self):
        for unit in list(runs._UNITS)[1:] + ['unknown']:
            with self.assertRaises(ValueError):
                runs.validate_run(unit, *_fixture())

    def test_fault_exit_cannot_be_clean_or_ordinary(self):
        r, _, _ = _fixture()
        q = r['checks'][11]['evidence']
        by_pid = {x['pid']: x for x in r['process_sessions'][0]['records']}
        with self.assertRaises(ValueError):
            runs._shutdown(q, by_pid, set(q['ports']), by_pid[2002], True, by_pid[2000], True)
        q.update(fault_exit={}, root_service_record_removed=False)
        with self.assertRaises(ValueError):
            runs._shutdown(q, by_pid, set(q['ports']), by_pid[2002], False, by_pid[2000], False)
        q['root_service_record_removed'] = True
        with self.assertRaises(ValueError):
            runs._shutdown(q, by_pid, set(q['ports']), by_pid[2002], True, by_pid[2000], True)

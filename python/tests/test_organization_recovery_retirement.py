"""D2 retirement controls. No signals, real process targets, SQL or app launches."""
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import socket
import tempfile
import time
from types import SimpleNamespace as NS
import unittest
from unittest.mock import Mock, patch
import uuid

from tools import organization_recovery_retirement as retire

barrier = retire.barrier


def put(path, data):
    path.parent.mkdir(exist_ok=True, parents=True)
    path.write_bytes(json.dumps(data).encode())


class RetirementTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix='disco-organization-acceptance-')
        self.addCleanup(tmp.cleanup)
        w = self.w = barrier.World.__new__(barrier.World)
        w.fixture = Path(tmp.name).resolve()
        w.bundle = w.fixture/'home/copy/Disco.app'
        w.project = w.fixture/'home/projects/synthetic-project'
        w.user_data = w.fixture/'home/state'
        w.uuid = str(uuid.uuid4())
        self.job = dict(job_uuid=str(uuid.uuid4()), owner_run_id=str(uuid.uuid4()),
                        source_sha256=barrier.sha(b'inert'))
        w.gate = dict(candidate_commit='bb69c7ecc26a7db78d6192bedef2009fa41c051d',
                      import_barrier=dict(source_sha256=self.job['source_sha256']))
        w.binding = dict(session_id=str(uuid.uuid4()), root=dict(pid=10, port=41000),
                         monitor=dict(pid=12, port=41001, executable='isolated-python'))
        w.runtime = dict(pid=13, port=41002, socket=str(w.fixture/'unused.sock'), machine_id='m')
        w.descriptor = dict(instance_uuid=str(uuid.uuid4()))
        self.child = w.last_child = dict(pid=14, created=123.5, kernel_created=123.5,
                                        executable_path_sha256=barrier.sha(b'isolated-python'))
        w.psutil = NS(pids=Mock(return_value=[10, 13]), STATUS_DEAD='dead', CONN_ESTABLISHED='ESTABLISHED')
        w.d2_exit_notified = True
        self.service = dict(w.binding['monitor'], created_at=2, project_uuid=w.uuid, bound=True)
        self.db = db = w.project/'database'
        db.mkdir(parents=True)
        w.lease = w.project/'.app-state-session.lock'
        w.lease.touch()
        w.lease.chmod(0o600)
        w.lease_identity = w.lease_stat()
        (db/'native.lock').touch()
        (db/'native-runtime.json').write_bytes(b'{}')
        self.owner = dict(clean_shutdown=True, project_uuid=w.uuid, instance_uuid=w.descriptor['instance_uuid'],
                          machine_id='m', last_project_path=str(w.project))
        w._d2_retirement = dict(phase='prepared', service=self.service, native_lock=retire._file_id(db/'native.lock'))
        self.registry = w.user_data/'backend/desktop-services.json'
        put(self.registry, dict(version=1, services=[self.service], database_operations=[]))
        source = w.project.parent/'recordings'/self.job['source_sha256']/'synthetic.h5'
        source.parent.mkdir(parents=True)
        source.write_bytes(b'inert')
        self.job_file = w.project/'logs/app-jobs'/(self.job['job_uuid']+'.json')
        put(self.job_file, dict(self.job, source=str(source), status='validating', managed_upload=True))
        self.progress = self.job_file.parent/'progress'/self.job_file.name
        put(self.progress, dict(pid=14, process_created=123.5, version=1, stage='complete',
                                outcome='completed', catalog_committed=True, commit_state='committed'))
        self.deadline = time.monotonic()+105
        self.events = []
        self.root = self.enterContext(patch.object(retire, '_root'))
        self.database = self.enterContext(patch.object(retire, '_database'))
        self.request = self.enterContext(patch.object(retire, '_request', side_effect=self.answer))
        self.probe = self.enterContext(patch.object(retire.socket, 'socket')).return_value.__enter__.return_value
        self.probe.connect_ex.return_value = retire.errno.ECONNREFUSED
        self.stop = Mock(side_effect=self.shut)

        @contextmanager
        def fake_stop(_):
            yield self.stop
        self.enterContext(patch.object(retire, '_production_stop', fake_stop))

    def answer(self, w, kind, deadline):
        self.events.append(kind)
        if kind == 'health':
            return 200, dict(pid=10, session_id=w.binding['session_id'], source_commit=w.gate['candidate_commit'],
                             project_uuid=None, project_path=None, application_version='0.2.17',
                             recovery_projects=[], ready=True, draining=False,
                             services=[] if self.stop.called else [dict(self.service, recovery_required=True)])
        if kind == 'stale':
            return 409, dict(error='Project service ownership is unavailable')
        self.assertEqual(kind, 'drain')
        return 409, dict(ready=False, busy=True, error='Scientific operations are still active')

    def shut(self, project):
        self.assertEqual(project, self.w.project)
        self.events.append('stop')
        with self.w.lease.open() as fp, self.assertRaises(BlockingIOError):
            fcntl.flock(fp, fcntl.LOCK_EX|fcntl.LOCK_NB)
        (self.db/'native-runtime.json').unlink()
        put(self.db/'native-owner.json', self.owner)
        put(self.registry, dict(version=1, services=[], database_operations=[]))
        self.w.psutil.pids.return_value = [10]
        return True

    def notice(self):
        value = retire.health_after_notice(self.w, self.deadline)
        self.assertEqual(self.events, ['health'])
        self.assertTrue(value['recovery_required'] and value['monitor_absent'])
        self.w.d2_release_confirmed = True

    def finish(self):
        return retire.retire(self.w, self.job, self.child, self.deadline, lambda: None)

    def test_controller_gone_before_shutdown(self):
        self.notice()
        check = Mock(side_effect=[None, barrier.Refused('controller_channel')])
        with self.assertRaisesRegex(barrier.Refused, 'retirement_database'):
            retire.retire(self.w, self.job, self.child, self.deadline, check)
        self.stop.assert_not_called()
        self.assertEqual(check.call_count, 2)

    def test_ordered_retirement(self):
        self.notice()
        result = self.finish()
        self.assertEqual(self.events, ['health','health','stale','health','drain','health','health','stop','health'])
        self.assertEqual(result['progress_sha256'], barrier.sha(self.progress.read_bytes()))
        self.assertEqual(result['monitor_job_sha256'], barrier.sha(self.job_file.read_bytes()))
        self.assertTrue(result['stale_service_removed'] and result['child_absent'] and result['clean_shutdown'])
        with self.assertRaises(barrier.Refused):
            self.finish()
        self.stop.assert_called_once()

    def test_absent_notice_or_unapproved_gate(self):
        self.w.d2_exit_notified = False
        with self.assertRaises(barrier.Refused):
            retire.health_after_notice(self.w, self.deadline)
        self.request.assert_not_called()
        self.w.gate.update(version=7)
        with self.assertRaises(barrier.Refused):
            retire.prepare_retirement(self.w)

    def test_no_replay_or_early_release(self):
        self.notice()
        with self.assertRaises(barrier.Refused):
            retire.health_after_notice(self.w, self.deadline)
        self.w.d2_release_confirmed = False
        with self.assertRaises(barrier.Refused):
            self.finish()
        self.request.assert_called_once()

    def test_no_absence_from_stale_record(self):
        self.w.psutil.pids.return_value = [10,12,13]
        with self.assertRaises(barrier.Refused):
            self.notice()

    def test_no_recovery_from_busy_alone(self):
        status, health = self.answer(self.w, 'health', self.deadline)
        health['services'][0].pop('recovery_required')
        self.request.side_effect = [(status, health)]
        with self.assertRaises(barrier.Refused):
            self.notice()

    def test_different_registry_or_operation_rejected(self):
        put(self.registry, dict(version=1, services=[self.service], database_operations=[{}]))
        with self.assertRaises(barrier.Refused):
            self.notice()

    def test_rebound_listener(self):
        self.notice()
        self.database.side_effect = RuntimeError('sensitive value')
        with self.assertRaisesRegex(barrier.Refused, '^retirement_release$'):
            self.finish()
        self.stop.assert_not_called()

    def test_stale_port_not_accepted(self):
        self.notice()
        self.request.side_effect = [self.answer(self.w, 'health', self.deadline), (200, {})]
        with self.assertRaises(barrier.Refused):
            self.finish()
        self.stop.assert_not_called()

    def test_busy_wrong_error(self):
        self.notice()
        self.request.side_effect = [self.answer(self.w,k,self.deadline) for k in ['health','stale','health']] + [
            (409, dict(error='Other',busy=True,ready=False))]
        with self.assertRaises(barrier.Refused):
            self.finish()
        self.stop.assert_not_called()

    def test_unconfirmed_birth_refuses_stop(self):
        self.notice()
        self.w.psutil.pids.return_value = [10,13,14]
        self.w.process = Mock(side_effect=RuntimeError('PID recycled'))
        with self.assertRaisesRegex(barrier.Refused, '^retirement_completion$'):
            self.finish()
        self.stop.assert_not_called()

    def test_lease_busy(self):
        self.notice()
        with self.w.lease.open() as f:
            fcntl.flock(f, fcntl.LOCK_EX|fcntl.LOCK_NB)
            with self.assertRaises(barrier.Refused):
                self.finish()
        self.stop.assert_not_called()

    def test_native_lock_busy(self):
        self.notice()
        with (self.db/'native.lock').open() as f:
            fcntl.flock(f, fcntl.LOCK_EX|fcntl.LOCK_NB)
            with self.assertRaises(barrier.Refused):
                self.finish()
        self.stop.assert_not_called()

    def test_progress_stale(self):
        self.notice()
        put(self.progress, dict(self.w.read(self.progress), process_created=1))
        with self.assertRaises(barrier.Refused):
            self.finish()
        self.stop.assert_not_called()

    def test_changed_job(self):
        self.notice()
        put(self.job_file, dict(self.w.read(self.job_file), extra=True))
        with self.assertRaises(barrier.Refused):
            self.finish()
        self.stop.assert_not_called()

    def test_wrong_deadline(self):
        self.notice()
        self.deadline = time.monotonic()+1
        with self.assertRaises(barrier.Refused):
            self.finish()
        self.stop.assert_not_called()

    def test_stop_false_never_retried(self):
        self.notice()
        self.stop.side_effect = None
        self.stop.return_value = False
        for _ in range(2):
            with self.assertRaises(barrier.Refused):
                self.finish()
        self.stop.assert_called_once()

    def test_owner_mismatch(self):
        self.notice()
        self.owner['project_uuid'] = str(uuid.uuid4())
        with self.assertRaises(barrier.Refused):
            self.finish()

    def test_port_active(self):
        self.notice()
        self.probe.connect_ex.return_value = 0
        with self.assertRaises(barrier.Refused):
            self.finish()


class TransportTests(unittest.TestCase):
    def test_bounded_response(self):
        with patch.object(retire.select,'select',return_value=([1], [], [])):
            for shape in [b'{}', b'{"a":1,"a":2}', b'{}xyz', b'{}']:
                response = Mock()
                response.recv.side_effect = [b'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n', shape]
                if shape == b'{}':
                    self.assertEqual(retire._response(response, time.monotonic()+1), (200, {}))
                else:
                    with self.assertRaises(barrier.Refused):
                        retire._response(response, time.monotonic()+1)

    def test_reject_redirect_duplicate_headers_and_transfer(self):
        with patch.object(retire.select,'select',return_value=([1], [], [])):
            for header in [b'Location: /x',b'Transfer-Encoding: chunked',b'Content-Length: 2']:
                response = Mock()
                response.recv.return_value = (b'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n'
                    b'Content-Length: 2\r\n'+header+b'\r\n\r\n{}')
                with self.assertRaises(barrier.Refused):
                    retire._response(response, time.monotonic()+1)

    def test_rebound_root_cannot_receive_capability(self):
        token = 'a'*64
        world = NS(binding={'monitor':{'port':1234},'root':{'port':2345}}, psutil=NS(CONN_ESTABLISHED='ESTABLISHED'))
        with patch.object(retire, '_root') as root, patch.object(socket, 'socket') as create:
            peer = create.return_value.__enter__.return_value
            peer.getpeername.return_value = ('127.0.0.1', 2345)
            root.return_value.environ.return_value = {'RIEKE_DESKTOP_CAPABILITY':token}
            root.return_value.net_connections.return_value = []
            with self.assertRaises(barrier.Refused):
                retire._request(world, 'health', time.monotonic()+1)
            peer.sendall.assert_not_called()
            root.return_value.environ.assert_not_called()



class BindingTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix='disco-organization-acceptance-')
        self.addCleanup(tmp.cleanup)
        w = self.w = barrier.World.__new__(barrier.World)
        w.fixture = Path(tmp.name).resolve()
        w.bundle = w.fixture/'home/copy/Disco.app'
        w.project = w.fixture/'home/projects/synthetic-project'
        w.user_data = w.fixture/'home/state'
        w.uuid = str(uuid.uuid4())
        self.runtime = w.bundle/'Contents/Resources/runtime'
        self.runtime.mkdir(parents=True)
        self.db = db = w.project/'database'
        db.mkdir(parents=True)
        w.descriptor = dict(credentials_ref='database/native-credentials.json')
        w.runtime = dict(pid=30, process_created=1.2, port=44321, argv=['inert'])
        w.runtime_bytes = json.dumps(w.runtime).encode()
        w.binding = dict(database=dict(executable=str(self.runtime/'mysql/bin/mysqld')))
        w.psutil = NS(CONN_LISTEN='LISTEN', STATUS_DEAD='dead')
        put(db/'service.json', w.descriptor)
        put(w.project/'project.json',dict(project_uuid=w.uuid))
        put(w.project/'catalog.json',dict(project_uuid=w.uuid,managed_database=w.descriptor,
            connection=dict(credential_provider=dict(kind='native-project', **w.descriptor))))
        put(db/'native-owner.json',dict(clean_shutdown=False))
        put(db/'native-runtime.json',w.runtime)
        put(db/'native-credentials.json',{})
        (db/'native-credentials.json').chmod(0o600)
        (db/'native.lock').touch()
        w._d2_retirement = dict(native_lock=retire._file_id(db/'native.lock'), owner=dict(clean_shutdown=False),
                                socket=(1,2,3,4),service={},credential_hash=barrier.sha(b'{}'))
        self.enterContext(patch.object(retire,'_registry',return_value={}))
        self.enterContext(patch.object(retire,'_socket_identity',return_value=(1,2,3,4)))
        self.birth = self.enterContext(patch.object(barrier,'kernel_birth',return_value=1.2))
        w.process = Mock()
        proc = self.proc = w.process.return_value
        proc.pid=30
        proc.status.return_value='sleeping'
        proc.cmdline.return_value=['inert']
        proc.net_connections.return_value=[NS(status='LISTEN',laddr=NS(ip='127.0.0.1',port=44321))]

    def test_fresh_orphan_required(self):
        retire._database(self.w)
        self.w.process.assert_called_once_with(self.w.binding['database'], 1)
        self.birth.return_value=1.3
        with self.assertRaises(barrier.Refused):
            retire._database(self.w)

    def test_argv_drift(self):
        self.proc.cmdline.return_value=['changed']
        with self.assertRaises(barrier.Refused):
            retire._database(self.w)

    def test_extra_listener(self):
        self.proc.net_connections.return_value.append(NS(status='LISTEN',laddr=NS(ip='0.0.0.0',port=44321)))
        with self.assertRaises(barrier.Refused):
            retire._database(self.w)

    def test_changed_runtime_bytes(self):
        (self.db/'native-runtime.json').write_bytes(self.w.runtime_bytes+b' ')
        with self.assertRaises(barrier.Refused):
            retire._database(self.w)

    def test_credentials_mode(self):
        (self.db/'native-credentials.json').chmod(0o644)
        with self.assertRaises(barrier.Refused):
            retire._database(self.w)

    def test_foreign_runtime_pins(self):
        self.w.gate=dict(recovery_files={name:'f'*64 for name in retire._FILES})
        with patch.object(barrier,'file_bytes') as read:
            with self.assertRaises(barrier.Refused):
                retire._pinned(self.w)
            read.assert_not_called()

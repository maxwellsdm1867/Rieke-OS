"""Owned flock, pipe and loopback controls; no app, database or scientific imports."""
import argparse
import contextlib
import datetime
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import select
import socket
import subprocess
import sys
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import uuid

from tools import organization_fault_controls as control


@contextlib.contextmanager
def response_server(response, *, drip=False):
    listener = socket.socket()
    listener.bind(('127.0.0.1', 0)); listener.listen(1); listener.settimeout(2)
    observed = []
    def serve():
        try:
            connection, _ = listener.accept()
            with connection:
                connection.settimeout(2)
                request = bytearray()
                while b'\r\n\r\n' not in request:
                    request.extend(connection.recv(4096))
                observed.append(bytes(request))
                if drip:
                    for byte in response:
                        connection.sendall(bytes([byte])); time.sleep(.02)
                else:
                    connection.sendall(response)
        except (OSError, TimeoutError):
            pass
    worker = threading.Thread(target=serve)
    worker.start()
    try:
        yield listener.getsockname()[1], observed
    finally:
        listener.close(); worker.join(timeout=3)
        if worker.is_alive():
            raise AssertionError('Owned HTTP worker did not stop')


def http_response(body, status=200, headers=b''):
    return (f'HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\nContent-Length: {len(body)}\r\n'.encode()
            + headers + b'\r\n' + body)


class FaultControlTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='disco-writer-control-')
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.project = self.root / 'home/projects/synthetic-project'
        self.project.mkdir(parents=True)
        self.uuid = str(uuid.uuid4())
        self.manifest = {'format': 'recording-project', 'version': 1, 'project_uuid': self.uuid}
        (self.project / 'project.json').write_text(json.dumps(self.manifest))
        self.lock_path = self.project.parent / '.disco-recordings.lock'

    def hold(self, timeout=5):
        hold = control.RecordingHold(self.root, self.project, self.uuid, deadline=time.monotonic() + timeout)
        self.addCleanup(hold.release)
        return hold

    def test_real_lock_is_causally_held_then_released_without_path_deletion(self):
        hold = self.hold(); first = hold.acquire()
        self.assertTrue(first['held'])
        self.assertEqual(first['lock'], hold.check()['lock'])
        with self.lock_path.open('r+') as independent:
            with self.assertRaises(BlockingIOError):
                fcntl.flock(independent, fcntl.LOCK_EX | fcntl.LOCK_NB)
        inode = self.lock_path.stat().st_ino
        self.assertTrue(hold.release()['lock_released'])
        with self.lock_path.open('r+') as independent:
            fcntl.flock(independent, fcntl.LOCK_EX | fcntl.LOCK_NB)
            fcntl.flock(independent, fcntl.LOCK_UN)
        self.assertEqual(self.lock_path.stat().st_ino, inode)
        self.assertEqual(self.lock_path.read_bytes(), b'')

    def test_wrong_project_or_linked_lock_never_acquires(self):
        with self.assertRaises(control.Refused):
            control.RecordingHold(self.root, self.project, str(uuid.uuid4()), deadline=time.monotonic() + 1)
        foreign = self.root / 'foreign'; foreign.write_text('preserve')
        self.lock_path.symlink_to(foreign)
        with self.assertRaises(OSError):
            self.hold().acquire()
        self.lock_path.unlink(); os.link(foreign, self.lock_path)
        with self.assertRaisesRegex(control.Refused, 'invalid_lock_file'):
            self.hold().acquire()
        self.assertEqual(foreign.read_text(), 'preserve')

    def test_replaced_lock_or_project_cannot_reuse_held_identity(self):
        hold = self.hold(); hold.acquire()
        displaced = self.lock_path.with_name('old-lock')
        self.lock_path.rename(displaced); self.lock_path.touch(mode=0o600)
        with self.assertRaisesRegex(control.Refused, 'lock_path_replaced'):
            hold.check()
        self.lock_path.unlink(); displaced.rename(self.lock_path)
        previous = self.project.with_name('previous-project')
        self.project.rename(previous); self.project.mkdir()
        (self.project / 'project.json').write_text(json.dumps(self.manifest))
        with self.assertRaisesRegex(control.Refused, 'project_directory_changed'):
            hold.check()
        hold.release()

    def test_replaced_ancestor_and_manifest_fail_closed(self):
        hold = self.hold(); hold.acquire()
        (self.project / 'project.json').write_text(json.dumps({**self.manifest, 'project_uuid': str(uuid.uuid4())}))
        with self.assertRaisesRegex(control.Refused, 'project_manifest_changed'):
            hold.check()
        (self.project / 'project.json').write_text(json.dumps(self.manifest))
        old = self.root / 'old-projects'; self.project.parent.rename(old)
        self.project.parent.mkdir()
        with self.assertRaisesRegex(control.Refused, 'lock_parent_changed'):
            hold.check()

    def test_byte_identical_manifest_replacement_is_not_original_identity(self):
        hold = self.hold(); hold.acquire()
        manifest = self.project / 'project.json'
        replacement = self.project / 'replacement.json'
        replacement.write_bytes(manifest.read_bytes())
        replacement.replace(manifest)
        with self.assertRaisesRegex(control.Refused, 'file_identity_changed'):
            hold.check()

    def test_manifest_and_staged_file_reject_foreign_uid_and_hardlinks(self):
        manifest = self.project / 'project.json'
        os.link(manifest, self.project / 'alias.json')
        with self.assertRaisesRegex(control.Refused, 'file_ownership_changed'):
            self.hold()
        (self.project / 'alias.json').unlink()
        actual = os.fstat
        def foreign(fd):
            info = actual(fd)
            return SimpleNamespace(**{name: getattr(info, name) for name in
                ('st_mode', 'st_size', 'st_dev', 'st_ino', 'st_nlink')}, st_uid=os.getuid() + 1)
        with patch.object(control.os, 'fstat', side_effect=foreign):
            with self.assertRaisesRegex(control.Refused, 'file_ownership_changed'):
                control.file_bytes(manifest)
        source = self.project / 'synthetic.h5'; source.write_bytes(b'owned bytes')
        os.link(source, self.project / 'source-alias.h5')
        with self.assertRaisesRegex(control.Refused, 'file_ownership_changed'):
            control.file_bytes(source)

    def test_owned_parent_uid_is_required_at_admission_and_while_held(self):
        actual = Path.stat
        target = self.project.parent
        def foreign(path, *args, **kwargs):
            info = actual(path, *args, **kwargs)
            if path == target:
                return SimpleNamespace(st_mode=info.st_mode, st_dev=info.st_dev,
                    st_ino=info.st_ino, st_uid=os.getuid() + 1)
            return info
        with patch.object(Path, 'stat', foreign):
            with self.assertRaisesRegex(control.Refused, 'directory_ownership_changed'):
                self.hold()
        hold = self.hold(); hold.acquire()
        with patch.object(Path, 'stat', foreign):
            with self.assertRaisesRegex(control.Refused, 'directory_ownership_changed'):
                hold.check()

    def test_contention_probe_and_expiry_cannot_be_faked(self):
        hold = self.hold(); hold.acquire()
        fcntl.flock(hold.lock_fd, fcntl.LOCK_UN)
        with self.assertRaisesRegex(control.Refused, 'lock_contention_not_observed'):
            hold.check()
        hold.deadline = time.monotonic() - 1
        with self.assertRaisesRegex(control.Refused, 'lock_not_held'):
            hold.check()
        self.assertTrue(hold.release()['lock_released'])

    def test_absolute_hold_deadline_releases_without_waiting_for_another_command(self):
        hold = self.hold(timeout=.08); hold.acquire()
        time.sleep(.12)
        with self.lock_path.open('r+') as probe:
            fcntl.flock(probe, fcntl.LOCK_EX | fcntl.LOCK_NB)
            fcntl.flock(probe, fcntl.LOCK_UN)
        self.assertTrue(hold.expired)
        with self.assertRaisesRegex(control.Refused, 'lock_not_held'):
            hold.check()
        self.assertTrue(hold.release()['lock_released'])

    def test_strict_json_rejects_duplicate_nonfinite_and_malformed_data(self):
        for raw in (b'{"op":1,"op":2}', b'{"x":NaN}', b'{"x":1e999}', b'\xff', b'{'):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                control.strict_json(raw)

    def test_protocol_rejects_utf16_and_utf32_commands_before_binding(self):
        command = json.dumps({'op': 'bind', 'sequence': 1, 'nonce': 'a' * 64})
        for encoding in ('utf-16', 'utf-16-le', 'utf-16-be', 'utf-32', 'utf-32-le', 'utf-32-be'):
            with self.subTest(encoding=encoding):
                raw = command.encode(encoding)
                with self.assertRaises(control.Refused):
                    control.strict_json(raw)
                read_fd, write_fd = os.pipe()
                with os.fdopen(read_fd, 'rb', buffering=0) as reader, os.fdopen(write_fd, 'wb', buffering=0) as writer:
                    protocol = control.Protocol(reader, io.BytesIO(), deadline=time.monotonic() + 2)
                    try:
                        writer.write(raw + b'\n')
                        with self.assertRaises(control.Refused):
                            protocol.receive()
                        self.assertIsNone(protocol.nonce)
                        self.assertEqual(protocol.sequence, 0)
                    finally:
                        protocol.close()

    def test_protocol_binds_nonce_sequence_and_byte_limit(self):
        read_fd, write_fd = os.pipe()
        with os.fdopen(read_fd, 'rb', buffering=0) as reader, os.fdopen(write_fd, 'wb', buffering=0) as writer:
            output_read, output_write = os.pipe()
            with os.fdopen(output_read, 'rb', buffering=0) as output, os.fdopen(output_write, 'wb', buffering=0) as sender:
                protocol = control.Protocol(reader, sender, deadline=time.monotonic() + 2)
                self.addCleanup(protocol.close)
                nonce = 'a' * 64
                writer.write(json.dumps({'op': 'bind', 'sequence': 1, 'nonce': nonce}).encode() + b'\n')
                self.assertEqual(protocol.receive()['op'], 'bind')
                protocol.send('held', held=True)
                response = json.loads(output.readline())
                self.assertNotIn(nonce.encode(), json.dumps(response).encode())
                self.assertEqual(response['nonce_sha256'], hashlib.sha256(nonce.encode()).hexdigest())
                writer.write(json.dumps({'op': 'status', 'sequence': 2, 'nonce': 'b' * 64}).encode() + b'\n')
                with self.assertRaisesRegex(control.Refused, 'protocol_nonce'):
                    protocol.receive()
        read_fd, write_fd = os.pipe()
        with os.fdopen(read_fd, 'rb', buffering=0) as reader, os.fdopen(write_fd, 'wb', buffering=0) as writer:
            protocol = control.Protocol(reader, io.BytesIO(), deadline=time.monotonic() + 2)
            self.addCleanup(protocol.close)
            writer.write(b'x' * 4097)
            with self.assertRaisesRegex(control.Refused, 'protocol_message_bound'):
                protocol.receive()

    def test_cli_old_or_pending_gate_refuses_without_creating_lock(self):
        gate = self.root / 'gate.json'
        script = Path(control.__file__).resolve()
        for version, status in ((3, 'passed'), (4, 'pending')):
            gate.write_text(json.dumps({'format': 'disco-organization-execution-gate', 'version': version,
                'status': status, 'parent_review': 'approved', 'scenario': control.SCENARIO,
                'control_authority': control.AUTHORITY}))
            deadline = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=40)
            result = subprocess.run([sys.executable, '-I', '-B', str(script), 'hold-recording-lock',
                '--gate', str(gate), '--fixture-root', str(self.root), '--project-root', str(self.project),
                '--project-uuid', self.uuid, '--deadline-utc', deadline.isoformat()],
                capture_output=True, timeout=5)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(json.loads(result.stdout)['code'], 'unapproved_writer_gate')
            self.assertFalse(self.lock_path.exists())

    def test_owned_helper_process_releases_on_eof_deadline_and_invalid_release(self):
        # Mock only actual-app identity admission in this owned subprocess. The
        # production pipe reader, flock, deadline and release finally all run.
        import psutil
        script = self.root / 'owned-helper.py'
        script.write_text('import argparse,importlib.util,sys,psutil\n' +
            'spec=importlib.util.spec_from_file_location("control",sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)\n' +
            'm.verify_runtime=lambda pin,root:psutil\n' +
            'm.RootControl.identities=lambda self:None\n' +
            'args=argparse.Namespace(gate=sys.argv[2],fixture_root=sys.argv[3],project_root=sys.argv[4],project_uuid=sys.argv[5],deadline_utc=sys.argv[6])\n' +
            'raise SystemExit(m.execute(args,sys.stdin.buffer,sys.stdout.buffer))\n')
        bundle = self.root / 'home/test-bundle/Disco.app'; bundle.mkdir(parents=True)
        user_data = self.root / 'home/state'; user_data.mkdir()
        gate = self.root / 'owned-gate.json'
        helper = Path(control.__file__).resolve()
        gate.write_text(json.dumps({'format': 'disco-organization-execution-gate', 'version': 4,
            'scenario': control.SCENARIO, 'control_authority': control.AUTHORITY,
            'status': 'passed', 'parent_review': 'approved', 'candidate_commit': 'a' * 40,
            'quiet_window_reference': 'owned source test, never a native execution gate',
            'valid_until': (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=1)).isoformat(),
            'harness_files': {control.HELPER: hashlib.sha256(helper.read_bytes()).hexdigest()},
            'writer_control': {'source_runtime': {}, 'source_sha256': 'b' * 64}}))
        for mode in ('eof', 'deadline', 'invalid-release'):
            with self.subTest(mode=mode):
                deadline = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=.8 if mode == 'deadline' else 3)
                child = subprocess.Popen([sys.executable, '-I', '-B', str(script), str(helper), str(gate),
                    str(self.root), str(self.project), self.uuid, deadline.isoformat()],
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                try:
                    nonce = 'a' * 64
                    binding = {'app': {}, 'root': {}, 'child': {}, 'bundle': str(bundle),
                               'user_data': str(user_data), 'session_id': str(uuid.uuid4())}
                    child.stdin.write(json.dumps({'op': 'bind', 'sequence': 1, 'nonce': nonce,
                        'controller_pid': os.getpid(), 'binding': binding}).encode() + b'\n'); child.stdin.flush()
                    self.assertTrue(select.select([child.stdout], [], [], 3)[0], 'No held acknowledgement')
                    held = json.loads(child.stdout.readline())
                    self.assertEqual(held['state'], 'held'); self.assertEqual(held['helper']['pid'], child.pid)
                    observed = psutil.Process(child.pid)
                    self.assertEqual(observed.create_time(), held['helper']['created'])
                    self.assertEqual(observed.ppid(), os.getpid())
                    with self.lock_path.open('r+') as probe, self.assertRaises(BlockingIOError):
                        fcntl.flock(probe, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    if mode == 'eof':
                        child.stdin.close()
                    elif mode == 'invalid-release':
                        child.stdin.write(json.dumps({'op': 'release', 'sequence': 2, 'nonce': nonce}).encode() + b'\n'); child.stdin.flush()
                    self.assertTrue(select.select([child.stdout], [], [], 4)[0], 'No failure/release witness')
                    failed = json.loads(child.stdout.readline())
                    self.assertEqual(failed['state'], 'failed'); self.assertTrue(failed['lock_released'])
                    self.assertEqual(failed['code'], {'eof': 'controller_eof', 'deadline': 'hold_deadline',
                        'invalid-release': 'release_before_refusal'}[mode])
                    self.assertEqual(child.wait(timeout=3), 1)
                    self.assertEqual(child.stderr.read(), b'')
                    with self.lock_path.open('r+') as probe:
                        fcntl.flock(probe, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        fcntl.flock(probe, fcntl.LOCK_UN)
                finally:
                    if child.stdin and not child.stdin.closed: child.stdin.close()
                    # EOF/deadline is the only test shutdown; no signals.
                    child.wait(timeout=5)
                    child.stdout.close(); child.stderr.close()

    def test_parent_anchor_reads_actual_owned_helper_home(self):
        import psutil
        controller = Path(__file__).resolve().parents[2] / 'desktop/e2e/organization-writer-control.cjs'
        anchor = controller.read_text().split('const ANCHOR = String.raw`', 1)[1].split('`;', 1)[0]
        home = str(self.root / 'home')
        child = subprocess.Popen([sys.executable, '-I', '-B', '-c',
            'import sys;print("ready",flush=True);sys.stdin.buffer.read()'],
            env={**os.environ, 'HOME': home}, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            self.assertTrue(select.select([child.stdout], [], [], 3)[0])
            self.assertEqual(child.stdout.readline(), b'ready\n')
            observed = psutil.Process(child.pid)
            arguments = [str(child.pid), str(os.getpid()), str(Path(observed.exe()).resolve()), str(observed.create_time())]
            for expected_home, valid in ((home, True), (str(self.root / 'foreign-home'), False)):
                result = subprocess.run([sys.executable, '-I', '-B', '-c', anchor, *arguments, expected_home],
                    capture_output=True, timeout=3)
                self.assertEqual(result.returncode == 0, valid)
                if valid: self.assertEqual(json.loads(result.stdout)['home'], home)
                else: self.assertEqual(result.stdout, b'')
        finally:
            child.stdin.close(); self.assertEqual(child.wait(timeout=3), 0)
            child.stdout.close(); child.stderr.close()

    def root_control(self, port):
        root = object.__new__(control.RootControl)
        root.binding = {'root': {'port': port}, 'child': {'port': port}}
        root.hold = SimpleNamespace(deadline=time.monotonic() + 5)
        root.capability = 'a' * 64
        root.identities = lambda: None
        return root

    def test_http_retains_exact_409_with_private_header_and_no_redirects(self):
        body = b'{"ready":false,"busy":true,"error":"Scientific operations are still active"}'
        with response_server(http_response(body, 409)) as (port, observed):
            root = self.root_control(port)
            status, response = root.http('root', '/api/desktop/drain', method='POST', timeout=1)
        self.assertEqual(status, 409); self.assertIs(response['busy'], True)
        self.assertTrue(observed[0].startswith(b'POST /api/desktop/drain HTTP/1.1\r\n'))
        self.assertIn(b'X-Rieke-Desktop-Capability: ' + b'a' * 64, observed[0])
        self.assertIn(b'Content-Length: 2', observed[0])
        with response_server(http_response(b'{}', 302, b'Location: http://example.invalid/\r\n')) as (port, _):
            with self.assertRaisesRegex(control.Refused, 'control_http_status'):
                self.root_control(port).http('root', '/api/desktop/health', timeout=1)
        with self.assertRaisesRegex(control.Refused, 'unadmitted_control'):
            self.root_control(1).http('child', '/api/desktop/drain', method='POST')

    def test_http_absolute_deadline_covers_dripping_headers(self):
        with response_server(http_response(b'{}'), drip=True) as (port, _):
            started = time.monotonic()
            with self.assertRaisesRegex(control.Refused, 'control_deadline'):
                self.root_control(port).http('root', '/api/desktop/health', timeout=.12)
            self.assertLess(time.monotonic() - started, .8)

    def test_http_rejects_ambiguous_json_framing_and_oversize(self):
        for raw in (http_response(b'{"ready":true,"ready":false}'),
                    http_response(b'{}', headers=b'Content-Length: 2\r\n'),
                    http_response(b'{}', headers=b'Transfer-Encoding: chunked\r\n'),
                    b'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 65537\r\n\r\n{}'):
            with self.subTest(raw=raw[:100]), response_server(raw) as (port, _), self.assertRaises(control.Refused):
                self.root_control(port).http('root', '/api/desktop/health', timeout=1)

    def test_http_rejects_utf16_and_utf32_json_bodies(self):
        body = '{"ready":false,"busy":true,"error":"Scientific operations are still active"}'
        for encoding in ('utf-16', 'utf-16-le', 'utf-16-be', 'utf-32', 'utf-32-le', 'utf-32-be'):
            with self.subTest(encoding=encoding), response_server(http_response(body.encode(encoding), 409)) as (port, observed):
                with self.assertRaises(control.Refused):
                    self.root_control(port).http('root', '/api/desktop/drain', method='POST', timeout=1)
                self.assertEqual(len(observed), 1)

    def test_busy_refusal_requires_held_pre_and_post_witness_and_no_retry(self):
        hold = self.hold(timeout=40); hold.acquire()
        root = object.__new__(control.RootControl)
        root.hold = hold; root.capability = 'a' * 64
        root.attempted = root.uncertain = root.refused = False
        root.health = lambda: {'root': {'project_uuid': None}, 'child': {'project_uuid': self.uuid}}
        root.job = lambda expected: expected
        calls = []
        def http(role, route, **kwargs):
            calls.append((role, route, kwargs))
            return 409, {'ready': False, 'busy': True, 'error': 'Scientific operations are still active'}
        root.http = http
        result = root.drain_once({'job_uuid': 'held-job'})
        self.assertEqual(result['status'], 409); self.assertFalse(result['delivery_uncertain'])
        self.assertEqual(result['before']['hold']['lock'], result['after']['hold']['lock'])
        with self.assertRaisesRegex(control.Refused, 'drain_already_attempted'):
            root.drain_once({'job_uuid': 'held-job'})
        self.assertEqual(len(calls), 1)

    def test_source_runtime_pin_rejects_drift_before_psutil_admission(self):
        prefix = self.root / 'source-venv'; package = prefix / 'lib/psutil'
        package.mkdir(parents=True); (prefix / 'bin').mkdir()
        executable = self.root / 'source-python'; executable.write_bytes(b'owned fake executable')
        invocation = prefix / 'bin/python'; invocation.symlink_to(executable)
        (prefix / 'pyvenv.cfg').write_bytes(b'owned fake environment')
        (package / '__init__.py').write_bytes(b'# owned fake package')
        bytecode = self.root / 'never-created-bytecode'
        sha = lambda path: hashlib.sha256(path.read_bytes()).hexdigest()
        pin = {'python': str(invocation), 'python_realpath': str(executable), 'python_sha256': sha(executable),
            'prefix': str(prefix), 'pyvenv_sha256': sha(prefix / 'pyvenv.cfg'), 'version': '3.11.13',
            'psutil_root': str(package), 'psutil_version': '7.2.2',
            'psutil_files': {'__init__.py': sha(package / '__init__.py')}}
        admitted = SimpleNamespace(__version__='7.2.2')
        with patch.multiple(control.sys, executable=str(invocation), prefix=str(prefix), version='3.11.13 fixture',
                flags=SimpleNamespace(isolated=1), dont_write_bytecode=True, pycache_prefix=str(bytecode)), \
                patch.object(control.importlib.util, 'find_spec', return_value=SimpleNamespace(origin=str(package / '__init__.py'))), \
                patch.dict(sys.modules, {'psutil': admitted}):
            self.assertIs(control.verify_runtime(pin, bytecode), admitted)
            for key, value in [('version', '3.12.0'), ('python_sha256', '0' * 64), ('pyvenv_sha256', '0' * 64),
                               ('psutil_files', {}), ('psutil_version', 'different')]:
                with self.subTest(key=key), self.assertRaises(control.Refused):
                    control.verify_runtime({**pin, key: value}, bytecode)
            bytecode.mkdir()
            with self.assertRaisesRegex(control.Refused, 'source_bytecode_isolation'):
                control.verify_runtime(pin, bytecode)

    def test_timeout_generic_409_and_early_release_remain_uncertain(self):
        for failure in ('timeout', 'generic', 'released'):
            with self.subTest(failure=failure):
                hold = self.hold(timeout=40); hold.acquire()
                root = object.__new__(control.RootControl)
                root.hold = hold; root.capability = 'a' * 64
                root.attempted = root.uncertain = root.refused = False
                root.health = lambda: {}; root.job = lambda expected: expected
                def http(*args, **kwargs):
                    if failure == 'timeout':
                        raise control.Refused('control_deadline')
                    if failure == 'released':
                        hold.release()
                        return 409, {'ready': False, 'busy': True, 'error': 'Scientific operations are still active'}
                    return 409, {'ready': False, 'error': 'Service drain could not be verified'}
                root.http = http
                with self.assertRaises(control.Refused):
                    root.drain_once({})
                self.assertTrue(root.attempted); self.assertTrue(root.uncertain); self.assertFalse(root.refused)
                hold.release()

    def test_insufficient_budget_never_sends_drain(self):
        hold = self.hold(timeout=20); hold.acquire()
        root = object.__new__(control.RootControl)
        root.hold = hold; root.capability = 'a' * 64
        root.attempted = root.uncertain = root.refused = False
        root.health = lambda: {}; root.job = lambda expected: expected
        with patch.object(root, 'http', create=True) as request:
            with self.assertRaisesRegex(control.Refused, 'insufficient_drain_reserve'):
                root.drain_once({})
        request.assert_not_called(); self.assertFalse(root.attempted)

    def test_capability_is_read_only_after_identity_and_not_returned(self):
        root = object.__new__(control.RootControl)
        root.capability = None
        events = []
        class Process:
            def environ(self):
                events.append('private-read')
                return {'RIEKE_DESKTOP_CAPABILITY': 'f' * 64, 'OTHER_PRIVATE': 'never emit'}
        def identities():
            events.append('identity'); return Process()
        root.identities = identities
        self.assertIsNone(root.authorize())
        self.assertEqual(events, ['identity', 'private-read', 'identity'])
        events.clear()
        def denied():
            raise control.Refused('process_identity_changed')
        root.identities = denied
        with self.assertRaises(control.Refused):
            root.authorize()
        self.assertEqual(events, [])

    def test_exact_process_birth_listener_arguments_and_registry_precede_capability(self):
        bundle = self.root / 'home/owned/Disco.app'
        user_data = self.root / 'home/state'
        executable = bundle / 'Contents/Resources/runtime/python/bin/python3.11'
        executable.parent.mkdir(parents=True); executable.touch()
        app_executable = bundle / 'Contents/MacOS/Disco'
        app_executable.parent.mkdir(parents=True); app_executable.touch()
        (user_data / 'backend').mkdir(parents=True)
        session = str(uuid.uuid4()); candidate = 'c' * 40
        processes = {}
        self_root = self.root
        class Process:
            def __init__(self, pid, parent, executable, port=None, project=None):
                self.pid, self.parent, self.executable, self.birth = pid, parent, str(executable), float(pid)
                self.listen = [SimpleNamespace(status='LISTEN', laddr=SimpleNamespace(ip='127.0.0.1', port=port))] if port else []
                self.arguments = [str(executable), str(bundle / 'Contents/Resources/runtime/application/python/workspace_desktop.py'),
                    '--resources', str(bundle / 'Contents/Resources'),
                    '--manifest', str(bundle / 'Contents/Resources/runtime/runtime-manifest.json'),
                    '--user-state', str(user_data / 'backend'), '--session-id', session, '--port', str(port)]
                if project: self.arguments += ['--project-dir', str(project)]
                self.private_reads = 0
                self.environment = {'HOME': str(self_root / 'home'), 'RIEKE_DESKTOP_CAPABILITY': 'f' * 64, 'UNRELATED': 'never log'}
            def create_time(self): return self.birth
            def ppid(self): return self.parent
            def uids(self): return SimpleNamespace(real=os.getuid())
            def status(self): return 'running'
            def exe(self): return self.executable
            def net_connections(self, **kwargs): return self.listen
            def cmdline(self): return self.arguments
            def environ(self):
                self.private_reads += 1
                return dict(self.environment)
        processes[10] = Process(10, os.getpid(), app_executable)
        processes[11] = Process(11, 10, executable, 4199)
        processes[12] = Process(12, 11, executable, 4200, self.project)
        record = lambda pid, port: {'pid': pid, 'created': float(pid), 'executable': str(executable), 'port': port}
        binding = {'app': {'pid': 10, 'created': 10.0, 'executable': str(app_executable)},
            'root': record(11, 4199), 'child': record(12, 4200), 'bundle': str(bundle),
            'user_data': str(user_data), 'session_id': session}
        (user_data / 'desktop-service.json').write_text(json.dumps({
            **{key: value for key, value in binding['root'].items() if key != 'created'},
            'session_id': session, 'source_commit': candidate, 'application_version': '0.2.17'}))
        child = {**{key: value for key, value in binding['child'].items() if key != 'created'},
            'created_at': 12.0, 'bound': True, 'project_uuid': self.uuid, 'project_path': str(self.project),
            'session_id': session, 'source_commit': candidate, 'application_version': '0.2.17'}
        (user_data / 'backend/desktop-services.json').write_text(json.dumps({'services': [child]}))
        psutil = SimpleNamespace(Process=lambda pid: processes[pid], CONN_LISTEN='LISTEN', STATUS_ZOMBIE='zombie')
        hold = SimpleNamespace(fixture=self.root, project=self.project, uuid=self.uuid)
        root = control.RootControl(psutil, binding, hold, 'a' * 64, candidate)
        root.authorize(); self.assertEqual(processes[11].private_reads, 3)
        for attribute, value in [('birth', 99.0), ('parent', 9), ('listen', []),
                                 ('arguments', ['foreign command']), ('executable', str(app_executable))]:
            process = processes[11]; original = getattr(process, attribute); setattr(process, attribute, value)
            with self.subTest(attribute=attribute), self.assertRaises(control.Refused):
                root.authorize()
            self.assertEqual(process.private_reads, 3)
            setattr(process, attribute, original)
        for role in (11, 12):
            process = processes[role]
            for extra in [('127.0.0.1', 4999), ('0.0.0.0', 4999), ('::1', 4999)]:
                process.listen.append(SimpleNamespace(status='LISTEN', laddr=SimpleNamespace(ip=extra[0], port=extra[1])))
                with self.assertRaisesRegex(control.Refused, 'root_listener_unowned'):
                    root.authorize()
                process.listen.pop()
            for field, value in [('HOME', '/foreign'), ('RIEKE_PREFERENCES_DIR', '/foreign'), ('RIEKE_PREFERENCES_DIR', '')]:
                original = dict(process.environment); process.environment[field] = value
                with self.assertRaisesRegex(control.Refused, 'service_(home|preferences)_changed'):
                    root.authorize()
                process.environment = original
            process.environment['RIEKE_PREFERENCES_DIR'] = str(self.root / 'home/.rieke-os')
            root.identities()
        processes[12].arguments[-1] = str(self.root / 'foreign-project')
        with self.assertRaisesRegex(control.Refused, 'child_project_changed'):
            root.authorize()
        self.assertNotIn('f' * 64, str(binding))

    def test_project_health_binds_child_not_root(self):
        root = object.__new__(control.RootControl)
        root.binding = {'root': {'pid': 11}, 'child': {'pid': 12, 'created': 1.5}, 'session_id': 'session'}
        root.candidate = 'a' * 40; root.hold = SimpleNamespace(uuid=self.uuid, project=self.project)
        root.identities = lambda: None
        child = {'pid': 12, 'created_at': 1.5, 'bound': True, 'session_id': 'session',
                 'project_uuid': self.uuid, 'project_path': str(self.project)}
        wrong = False
        def http(role, route):
            return 200, {'pid': 11 if role == 'root' else 12, 'session_id': 'session',
                'source_commit': root.candidate, 'application_version': '0.2.17', 'ready': True, 'draining': False,
                'project_uuid': None if role == 'root' else 'wrong' if wrong else self.uuid,
                'project_path': None if role == 'root' else str(self.project), 'services': [child] if role == 'root' else []}
        root.http = http
        self.assertEqual(root.health()['child']['project_uuid'], self.uuid)
        wrong = True
        with self.assertRaisesRegex(control.Refused, 'service_health_changed'):
            root.health()

    def test_held_job_binds_staged_bytes_without_requiring_unpublished_hash(self):
        root = object.__new__(control.RootControl)
        root.hold = SimpleNamespace(project=self.project)
        upload = str(uuid.uuid4()); staged = self.project / 'raw-uploads' / upload / 'synthetic.h5'
        staged.parent.mkdir(parents=True); staged.write_bytes(b'donor-free test bytes')
        root.source_sha256 = hashlib.sha256(staged.read_bytes()).hexdigest()
        expected = {'job_uuid': str(uuid.uuid4()), 'owner_run_id': str(uuid.uuid4()), 'upload_directory_uuid': upload,
                    'source': str(staged), 'source_sha256': root.source_sha256}
        job = {key: value for key, value in expected.items() if key != 'source_sha256'}
        job.update(managed_upload=True, monitor_alive=True, status='checking_duplicates', catalog_committed=False)
        root.http = lambda *args: (200, {'jobs': [job]})
        self.assertEqual(root.job(expected)['source_sha256'], root.source_sha256)
        for key, value in [('warnings', [{'code': 'experiment_identity_restored'}]), ('monitor_alive', False),
                           ('catalog_committed', True), ('status', 'complete')]:
            original = dict(job); job[key] = value
            with self.subTest(key=key), self.assertRaisesRegex(control.Refused, 'held_job_not_active'):
                root.job(expected)
            job.clear(); job.update(original)
        staged.write_bytes(b'changed')
        with self.assertRaisesRegex(control.Refused, 'staged_source_changed'):
            root.job(expected)


if __name__ == '__main__':
    unittest.main()

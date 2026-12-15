"""Inert D2 post-loss checks. Called only by the separately gated helper.

No standalone entry point. After any error retain the isolated fixture. A failed
or ambiguous transition cannot be retried. The controller owns the outer limit,
including the synchronous production stop, and must never force an exit.
"""
from __future__ import annotations

from contextlib import contextmanager
from copy import deepcopy
import errno
import fcntl
import json
import os
from pathlib import Path
import re
import select
import socket
import stat
import sys
import time
import types

if __package__:
    import tools.organization_import_barrier as barrier
else:
    import organization_import_barrier as barrier


_AUTHORITY = ['owned-import-advisory-lock', 'scoped-import-wait-observation',
              'single-owned-project-monitor-sigterm', 'recovery-health-and-drain',
              'owned-native-database-retirement']
_MODULES = ('workspace_mysql_profile', 'workspace_startup_failure', 'lifecycle_diagnostic',
            'workspace_mysql_runtime', 'disco', 'disco.projects', 'disco.projects.runtime_state',
            'workspace_native_mysql')
_PYTHON = {name: 'application/python/' + name.replace('.', '/') +
           ('/__init__.py' if name in ('disco', 'disco.projects') else '.py') for name in _MODULES}
_FILES = {*_PYTHON.values(), 'application/python/workspace-mysql-runtime.json', 'mysql-lock.json',
          'runtime-manifest.json', 'mysql/bin/mysqld', 'mysql/bin/mysql', 'mysql/bin/mysqldump'}


def _check(ok):
    if not ok:
        raise barrier.Refused('retirement_evidence')


@contextmanager
def _stage(name):
    # No transport, credential, local-path or database error details on the pipe.
    try:
        yield
    except Exception:
        raise barrier.Refused('retirement_' + name) from None


def _remaining(deadline):
    delta = barrier.positive(deadline) - time.monotonic()
    _check(delta > 0)
    return delta


def _admit(w):
    gate = w.gate
    _check(isinstance(w, barrier.World) and gate['version'] == 8
           and gate['format'] == 'disco-organization-execution-gate'
           and gate['scenario'] == 'interrupted-import-recovery-v1'
           and gate['control_authority'] == _AUTHORITY
           and gate['parent_review'] == 'approved' and gate['status'] == 'passed'
           and gate['candidate_commit'] == 'bb69c7ecc26a7db78d6192bedef2009fa41c051d'
           and gate['bundle_inventory_sha256'] == '216c1b01f2d79ed7adec7642cbf7979707ca3c67c6eb4918948b50e3273a5a4d'
           and gate['import_barrier']['source_sha256'] == '14db92bf5470552e2ccd0a1f1125d89ca1ff38a2943934dc84718549054233e9')
    _check(w.fixture.name.startswith('disco-organization-acceptance-') and
           w.project == w.fixture / 'home/projects/synthetic-project'
           and w.user_data == w.fixture / 'home/state' and w.bundle.is_relative_to(w.fixture / 'home')
           and w.bundle.name == 'Disco.app')
    _check(sys.flags.isolated and sys.dont_write_bytecode and sys.flags.optimize == 0
           and not any(name.endswith('.app') for name in Path(sys.executable).resolve().parts)
           and sys.executable == gate['import_barrier']['source_runtime']['python'])


def _pinned(w):
    runtime = barrier.directory(w.bundle / 'Contents/Resources/runtime')
    pins = w.gate['recovery_files']
    # Independently bind the exact 14 bb69 inventory entries, including
    # the source bytes loaded below. A self-consistent foreign pin set fails.
    _check(set(pins) == _FILES and barrier.sha(json.dumps(pins, sort_keys=True, separators=(',', ':')).encode())
           == '3610bf9ec14ef9d9e37ea8bb8b060d506807e9dfa1ef4a0003c07ca423a7c88c')
    loaded = {}
    for relative in sorted(_FILES):
        value = barrier.file_bytes(runtime / relative, 128 * 1024 * 1024)
        _check(barrier.sha(value) == pins[relative])
        if relative.endswith('.py'):
            loaded[relative] = value
    return runtime, loaded


def _registry(w, retired=False):
    registry = w.read(w.user_data / 'backend/desktop-services.json')
    _check(registry['version'] == 1 and registry['database_operations'] == []
           and registry.get('recovery_required', []) == [])
    if retired:
        _check(registry['services'] == [])
        return
    service, = registry['services']
    _check(service.get('bound') is True and 'recovery_required' not in service)
    return service


def _root(w):
    _admit(w)
    state = w._d2_retirement
    _check(w.binding == state['binding'] and w.gate == state['gate'])
    for path, expected in w.paths.items():
        st = barrier.directory(path).stat()
        _check((st.st_dev, st.st_ino, st.st_uid) == expected)
    app = w.process(w.binding['app'], w.controller)
    root = w.service('root', app.pid)
    _check(barrier.kernel_birth(root) == state['root_birth'] and barrier.kernel_birth(app) == state['app_birth'])
    reg = w.read(w.user_data / 'desktop-service.json')
    _check(all(reg[key] == w.binding['root'][key] for key in ('pid', 'port', 'executable'))
           and reg['session_id'] == w.binding['session_id'] and reg.get('bound', True) is True
           and reg['source_commit'] == w.gate['candidate_commit'] and reg['application_version'] == '0.2.17'
           and 'quit' not in reg)
    _check(w.lease_stat() == w.lease_identity)
    return root


def _file_id(path):
    st = path.lstat()
    _check(st.st_uid == os.getuid() and st.st_nlink == 1 and stat.S_ISREG(st.st_mode))
    return st.st_dev, st.st_ino


def _database(w):
    state = w._d2_retirement
    dbdir = w.project / 'database'
    _check(w.read(dbdir / 'service.json') == w.descriptor and
           w.read(w.project / 'project.json')['project_uuid'] == w.uuid)
    catalog = w.read(w.project / 'catalog.json')
    _check(catalog['project_uuid'] == w.uuid and catalog['managed_database'] == w.descriptor
           and catalog['connection']['credential_provider'] ==
           {'kind': 'native-project', 'credentials_ref': w.descriptor['credentials_ref']})
    _check(barrier.file_bytes(dbdir / 'native-runtime.json') == w.runtime_bytes
           and barrier.decode(w.runtime_bytes) == w.runtime and 'shutdown_requested' not in w.runtime)
    _check(w.read(dbdir / 'native-owner.json') == state['owner'] and state['owner']['clean_shutdown'] is False)
    _check(_file_id(dbdir / 'native.lock') == state['native_lock'])
    _check(barrier.sha(barrier.file_bytes(dbdir / 'native-credentials.json', private=True)) == state['credential_hash'])
    record = w.binding['database']
    proc = w.process(record, 1)
    _check(proc.pid == w.runtime['pid'] and barrier.kernel_birth(proc) == w.runtime['process_created']
           and proc.cmdline() == w.runtime['argv'] and proc.status() != w.psutil.STATUS_DEAD
           and record['executable'] == str(w.bundle / 'Contents/Resources/runtime/mysql/bin/mysqld'))
    listeners = [(row.laddr.ip, row.laddr.port) for row in proc.net_connections(kind='tcp')
                 if row.status == w.psutil.CONN_LISTEN]
    _check(listeners == [('127.0.0.1', w.runtime['port'])])
    _check(_socket_identity(w) == state['socket'])
    _check(_registry(w) == state['service'])


def _socket_identity(w):
    path = Path(w.runtime['socket'])
    folder = path.parent.lstat()
    sock = path.lstat()
    _check(stat.S_ISDIR(folder.st_mode) and stat.S_IMODE(folder.st_mode) == 0o700
           and stat.S_ISSOCK(sock.st_mode) and sock.st_uid == folder.st_uid == os.getuid())
    return folder.st_dev, folder.st_ino, sock.st_dev, sock.st_ino


def prepare_retirement(world):
    """Seal the verified live identities once before the advisory lock."""
    w = world
    with _stage('prepare'):
        _admit(w)
        _check(not hasattr(w, '_d2_retirement'))
        _pinned(w)
        monitor, _ = w.identities()
        app = w.process(w.binding['app'], w.controller)
        root = w.service('root', app.pid)
        service = _registry(w)
        _check(service['created_at'] == barrier.kernel_birth(monitor))
        w._d2_retirement = dict(binding=deepcopy(w.binding), gate=deepcopy(w.gate),
                                root_birth=barrier.kernel_birth(root), app_birth=barrier.kernel_birth(app),
                                service=service, owner=w.read(w.project / 'database/native-owner.json'),
                                credential_hash=barrier.sha(barrier.file_bytes(
                                    w.project / 'database/native-credentials.json', private=True)),
                                socket=_socket_identity(w), native_lock=_file_id(w.project / 'database/native.lock'),
                                phase='prepared')
        _root(w)


def _response(sock, end):
    raw = bytearray()
    length = None
    while True:
        _check(select.select([sock], [], [], _remaining(end))[0])
        data = sock.recv(4096)
        _check(data)
        raw.extend(data)
        if length is None:
            i = raw.find(b'\r\n\r\n')
            if i == -1:
                _check(len(raw) <= 16384)
                continue
            _check(i <= 16384)
            first, *lines = raw[:i].decode('ascii').split('\r\n')
            status = re.fullmatch(r'HTTP/1\.[01] (200|409) [^\r\n]*', first)
            _check(status)
            headers = {}
            for line in lines:
                name, sep, value = line.partition(':')
                name = name.lower()
                _check(sep and re.fullmatch('[a-z0-9-]+', name) and name not in headers)
                headers[name] = value.strip()
            _check(not {'transfer-encoding', 'location'} & set(headers)
                   and headers['content-type'].split(';')[0] == 'application/json'
                   and re.fullmatch('[0-9]{1,5}', headers['content-length']))
            length = int(headers['content-length'])
            _check(0 < length <= 65536)
            del raw[:i+4]
        _check(len(raw) <= length)
        if len(raw) == length:
            _remaining(end)
            return int(status[1]), barrier.decode(bytes(raw))


def _request(w, kind, deadline):
    # The only destination is the already bound root listener.
    route, body = {
        'health': ('health', None),
        'stale': ('authorize-project', {'port': w.binding['monitor']['port']}),
        'drain': ('drain', {}),
    }[kind]
    end = min(deadline, time.monotonic() + 3)
    root = _root(w)
    port = w.binding['root']['port']
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as conn:
        conn.settimeout(_remaining(end))
        conn.connect(('127.0.0.1', port))
        _check(conn.getpeername() == ('127.0.0.1', port))
        root = _root(w)
        matches = [c for c in root.net_connections(kind='tcp') if c.status == w.psutil.CONN_ESTABLISHED
                   and c.laddr == conn.getpeername() and c.raddr == conn.getsockname()]
        _check(len(matches) == 1)
        token = root.environ().get('RIEKE_DESKTOP_CAPABILITY')
        _check(isinstance(token, str) and re.fullmatch('[0-9a-f]{64}', token))
        payload = '' if body is None else json.dumps(body, separators=(',', ':'))
        method = 'GET' if body is None else 'POST'
        req = (f'{method} /api/desktop/{route} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n'
               f'X-Rieke-Desktop-Capability: {token}\r\nX-Workspace-Request: 1\r\nContent-Type: application/json\r\n'
               f'Content-Length: {len(payload)}\r\nConnection: close\r\n\r\n{payload}')
        conn.settimeout(_remaining(end))
        conn.sendall(req.encode('ascii'))
        del req, token
        conn.setblocking(False)
        result = _response(conn, end)
    _root(w)
    _remaining(end)
    return result


def _health(w, deadline, *, retired=False):
    status, body = _request(w, 'health', deadline)
    expected = dict(pid=w.binding['root']['pid'], session_id=w.binding['session_id'],
                    source_commit=w.gate['candidate_commit'], project_uuid=None,
                    project_path=None, application_version='0.2.17')
    _check(status == 200 and all(body[k] == v for k, v in expected.items())
           and body['draining'] is False and body['ready'] is True and body['recovery_projects'] == [])
    previous = w._d2_retirement['service']
    _check(body['services'] == ([] if retired else [dict(previous, recovery_required=True)]))
    if not retired:
        _check(body['services'][0]['recovery_required'] is True and body['services'][0]['bound'] is True)
    _check(_registry(w, retired) == (None if retired else previous))
    _check(w.binding['monitor']['pid'] not in w.psutil.pids())


def _job_snapshot(w):
    folder = barrier.directory(w.project / 'logs/app-jobs')
    path, = folder.glob('*.json')
    identity = barrier.identifier(path.stem)
    data = barrier.file_bytes(path)
    saved = barrier.decode(data)
    digest = w.gate['import_barrier']['source_sha256']
    source = w.project.parent / 'recordings' / digest / 'synthetic.h5'
    _check(saved['status'] == 'validating' and saved.get('catalog_committed') is not True
           and not saved.get('warnings') and not saved.get('requires_reconciliation')
           and saved['source'] == str(source) and saved['source_sha256'] == digest
           and saved['managed_upload'] is True)
    return (dict(job_uuid=identity, owner_run_id=barrier.identifier(saved['owner_run_id']),
                 source_sha256=digest), barrier.sha(data))


def health_after_notice(world, deadline):
    """Exactly one authenticated health observation after passive monitor exit."""
    w = world
    with _stage('health'):
        state = w._d2_retirement
        _check(state['phase'] == 'prepared')
        state['phase'] = 'observing'
        _remaining(deadline)
        _check(w.d2_exit_notified is True and not getattr(w, 'd2_release_confirmed', False))
        _check(w.last_child and w.last_child['pid'] != w.binding['monitor']['pid'])
        _root(w)
        _database(w)
        _health(w, deadline)
        state['job'], state['job_hash'] = _job_snapshot(w)
        state['child'] = deepcopy(w.last_child)
        _remaining(deadline)
        state['phase'] = 'recovery'
        return dict(monitor_pid=state['service']['pid'], monitor_kernel_created=state['service']['created_at'],
                    service_port=state['service']['port'], recovery_required=True, monitor_absent=True,
                    project_uuid=w.uuid, session_id=w.binding['session_id'])


def _refusals(w, deadline):
    _health(w, deadline)
    _database(w)
    _check(_request(w, 'stale', deadline) ==
           (409, dict(error='Project service ownership is unavailable')))
    _health(w, deadline)
    _database(w)
    status, refusal = _request(w, 'drain', deadline)
    _check(status == 409 and refusal['ready'] is False and refusal['busy'] is True
           and refusal == dict(ready=False, busy=True, error='Scientific operations are still active'))
    _health(w, deadline)
    _database(w)


def _await_child(w, child, deadline):
    end = min(deadline - 45, time.monotonic() + 45)
    while True:
        _remaining(end)
        if child['pid'] not in w.psutil.pids():
            return
        # Do not classify disappearance mid-observation as proof of exit.
        record = dict(pid=child['pid'], created=child['created'], executable=w.binding['monitor']['executable'])
        proc = w.process(record, 1)
        _check(barrier.kernel_birth(proc) == child['kernel_created']
               and barrier.sha(record['executable'].encode()) == child['executable_path_sha256'])
        time.sleep(min(.1, _remaining(end)))


def _completion(w, job, child):
    _check(_job_snapshot(w) == (job, w._d2_retirement['job_hash']))
    folder = barrier.directory(w.project / 'logs/app-jobs/progress')
    path, = folder.glob('*.json')
    _check(path.stem == job['job_uuid'])
    raw = barrier.file_bytes(path)
    value = barrier.decode(raw)
    _check(value['version'] == 1 and value['pid'] == child['pid']
           and value['process_created'] == child['created']
           and value['catalog_committed'] is True and value['commit_state'] == 'committed'
           and not value.get('progress_write_error') and not value.get('error')
           and value['stage'] == 'complete' and value['outcome'] == 'completed')
    source = w.project.parent / 'recordings' / job['source_sha256'] / 'synthetic.h5'
    _check(barrier.sha(barrier.file_bytes(source, 16 * 1024 * 1024)) == job['source_sha256'])
    _check(not {child['pid'], w.binding['monitor']['pid']}.intersection(w.psutil.pids()))
    return barrier.sha(raw)


@contextmanager
def _exclusive(path, expected):
    fd = os.open(path, os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        st = os.fstat(fd)
        _check((st.st_dev, st.st_ino) == _file_id(path) == expected)
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        _check(_file_id(path) == expected)
        yield
        _check(_file_id(path) == expected)
    finally:
        os.close(fd)


@contextmanager
def _production_stop(w):
    runtime, sources = _pinned(w)
    _check('RIEKE_DESKTOP_RUNTIME' not in os.environ and 'DISCO_LIFECYCLE_DIAGNOSTIC_DIR' not in os.environ)
    _check(not set(_MODULES).intersection(sys.modules))
    # Only the exact sealed package files. No application import path, bytecode
    # cache, fallback runtime search or injection into the installed interpreter.
    installed = []
    os.environ['RIEKE_DESKTOP_RUNTIME'] = str(runtime)
    try:
        for name, relative in _PYTHON.items():
            module = types.ModuleType(name)
            module.__file__ = str(runtime / relative)
            module.__package__ = name.rpartition('.')[0]
            if relative.endswith('/__init__.py'):
                module.__path__ = []
                module.__package__ = name
            sys.modules[name] = module
            installed.append(name)
            if '.' in name:
                parent, _, leaf = name.rpartition('.')
                setattr(sys.modules[parent], leaf, module)
            exec(compile(sources[relative], module.__file__, 'exec', dont_inherit=True), module.__dict__)
        yield sys.modules['workspace_native_mysql'].stop_native_database
    finally:
        for name in reversed(installed):
            del sys.modules[name]
        del os.environ['RIEKE_DESKTOP_RUNTIME']


def _retire_database(w, job, child, digest, deadline, parent_still_owned):
    state = w._d2_retirement
    dbdir = w.project / 'database'
    expected = int(w.lease_identity['device']), int(w.lease_identity['inode'])
    with _exclusive(w.lease, expected):
        with _production_stop(w) as stop:
            _health(w, deadline)
            _root(w)
            _database(w)
            _check(_completion(w, job, child) == digest)
            # Keep the project lease until the owned stop and fresh exit proof.
            # Production takes its own native.lock. Never wait on a known owner.
            with _exclusive(dbdir / 'native.lock', state['native_lock']):
                _check(w.lease_stat() == w.lease_identity)
            _check(_remaining(deadline) > 40)
            parent_still_owned()
            _check(stop(w.project) is True)
        _root(w)
        owner = w.read(dbdir / 'native-owner.json')
        _check(owner['clean_shutdown'] is True and owner['project_uuid'] == w.uuid
               and owner['instance_uuid'] == w.descriptor['instance_uuid']
               and owner['last_project_path'] == str(w.project)
               and owner['machine_id'] and owner['machine_id'] == w.runtime['machine_id'])
        _check(not os.path.lexists(dbdir / 'native-runtime.json') and not os.path.lexists(w.runtime['socket']))
        _check(w.runtime['pid'] not in w.psutil.pids())
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.settimeout(min(1, _remaining(deadline)))
            _check(probe.connect_ex(('127.0.0.1', w.runtime['port'])) == errno.ECONNREFUSED)
    _health(w, deadline, retired=True)
    _check(_completion(w, job, child) == digest and w.runtime['pid'] not in w.psutil.pids())
    _remaining(deadline)


def retire(world, job, child, deadline, parent_still_owned):
    """One post-release refusal, terminal and database sequence. Fail closed."""
    w = world
    with _stage('release'):
        state = w._d2_retirement
        _check(state['phase'] == 'recovery')
        state['phase'] = 'retiring'
        _remaining(deadline)
        _check(w.d2_release_confirmed is True and w.d2_exit_notified is True)
        _check(state['job'] == job and state['child'] == child == w.last_child)
        _root(w)
        _database(w)
    with _stage('refusals'):
        parent_still_owned()
        _refusals(w, deadline)
    with _stage('completion'):
        _await_child(w, child, deadline)
        digest = _completion(w, job, child)
    with _stage('database'):
        _retire_database(w, job, child, digest, deadline, parent_still_owned)
        state['phase'] = 'retired'
        return dict(job_uuid=job['job_uuid'], progress_sha256=digest, monitor_job_sha256=state['job_hash'],
                    child_absent=True, lease_acquired=True, authorization_status=409, drain_status=409,
                    database_pid=w.runtime['pid'], clean_shutdown=True, database_absent=True,
                    stale_service_removed=True, project_uuid=w.uuid, session_id=w.binding['session_id'])

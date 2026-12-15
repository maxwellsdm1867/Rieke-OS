#!/usr/bin/env python3
"""One owned recording lock and one strict root-drain observation.

Inert on import. No application/scientific imports, process signals, database
connection, generic HTTP operation, or capability output. See the acceptance
contract before using the independently gated native scenario.
"""
from __future__ import annotations

import argparse
import datetime
import fcntl
import hashlib
import socket
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import selectors
import stat
import sys
import threading
import time
import uuid


SCENARIO = 'writer-drain-v1'
AUTHORITY = ['owned-recording-flock', 'strict-root-drain-once']
MAX_HOLD = 45
HTTP_TIMEOUT = 10
DRAIN_RESERVE = 25
POST_RESERVE = 10
MESSAGE_LIMIT = 4096
OUTPUT_LIMIT = 65536
HELPER = 'tools/organization_fault_controls.py'


class Refused(ValueError):
    pass


def require(value, code):
    if not value:
        raise Refused(code)


def strict_json(raw):
    def unique(pairs):
        result = dict(pairs)
        require(len(result) == len(pairs), 'duplicate_json_field')
        return result
    def finite(value):
        number = float(value)
        require(math.isfinite(number), 'nonfinite_json_number')
        return number
    try:
        # json.loads(bytes) auto-detects UTF-16/32. Both private protocol and
        # HTTP response bodies must instead be strict UTF-8 before parsing.
        if isinstance(raw, (bytes, bytearray)):
            raw = raw.decode('utf-8', errors='strict')
        return json.loads(raw, object_pairs_hook=unique, parse_float=finite,
                          parse_constant=finite)
    except (UnicodeError, RecursionError, json.JSONDecodeError) as error:
        raise Refused('invalid_json') from error


def fields(value, names):
    require(isinstance(value, dict) and set(value) == set(names), 'unexpected_fields')


def identifier(value):
    try:
        require(isinstance(value, str) and str(uuid.UUID(value)) == value, 'invalid_uuid')
    except (ValueError, AttributeError) as error:
        raise Refused('invalid_uuid') from error
    return value


def sha(value):
    return hashlib.sha256(value).hexdigest()


def digest(value):
    require(isinstance(value, str) and re.fullmatch('[0-9a-f]{64}', value), 'invalid_digest')
    return value


def file_bytes(path, limit=65536, *, expected_identity=None, with_identity=False):
    path = Path(path)
    require(path.is_absolute() and path.resolve(strict=True) == path, 'noncanonical_file')
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        info = os.fstat(descriptor)
        require(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= limit, 'invalid_file')
        require(info.st_uid == os.getuid() and info.st_nlink == 1, 'file_ownership_changed')
        identity = (info.st_dev, info.st_ino, info.st_uid, info.st_nlink)
        require(expected_identity is None or identity == expected_identity, 'file_identity_changed')
        with os.fdopen(descriptor, 'rb', closefd=False) as source:
            data = source.read(limit + 1)
        require(0 < len(data) <= limit, 'oversized_file')
        current = path.stat(follow_symlinks=False)
        require((current.st_dev, current.st_ino, current.st_uid, current.st_nlink) == identity, 'file_identity_changed')
        return (data, identity) if with_identity else data
    finally:
        os.close(descriptor)


def canonical_directory(path):
    path = Path(path)
    require(path.is_absolute() and path.resolve(strict=True) == path and path.is_dir(), 'noncanonical_directory')
    return path


def owned_directory(path):
    path = canonical_directory(path)
    require(path.stat().st_uid == os.getuid(), 'directory_ownership_changed')
    return path


def regular_hash(path):
    # Used only for explicitly pinned source-runtime files, never recordings.
    path = Path(path)
    require(path.resolve(strict=True) == path and path.is_file(), 'noncanonical_runtime_file')
    result = hashlib.sha256()
    with path.open('rb') as source:
        for block in iter(lambda: source.read(1024 * 1024), b''):
            result.update(block)
    return result.hexdigest()


def verify_runtime(pin, bytecode_root):
    fields(pin, ('python', 'python_realpath', 'python_sha256', 'prefix', 'pyvenv_sha256',
                 'version', 'psutil_root', 'psutil_version', 'psutil_files'))
    require(pin['version'] == '3.11.13' and sys.version.split()[0] == pin['version'], 'source_python_version')
    require(sys.executable == pin['python'] and str(Path(sys.executable).resolve()) == pin['python_realpath'],
            'source_python_identity')
    require(sys.prefix == pin['prefix'] and Path(sys.prefix).resolve() == Path(sys.prefix), 'source_python_prefix')
    require(regular_hash(pin['python_realpath']) == digest(pin['python_sha256']), 'source_python_hash')
    require(regular_hash(Path(sys.prefix) / 'pyvenv.cfg') == digest(pin['pyvenv_sha256']), 'source_venv_hash')
    require(sys.flags.isolated and sys.dont_write_bytecode and sys.pycache_prefix == str(bytecode_root)
            and not bytecode_root.exists(), 'source_bytecode_isolation')
    package = canonical_directory(pin['psutil_root'])
    require(package.is_relative_to(Path(sys.prefix)), 'source_psutil_location')
    spec = importlib.util.find_spec('psutil')
    require(spec is not None and spec.origin == str(package / '__init__.py'), 'source_psutil_resolution')
    actual = {}
    for path in package.rglob('*'):
        require(not path.is_symlink(), 'linked_psutil_input')
        if path.is_file() and (path.suffix in ('.py', '.so', '.dylib')):
            actual[str(path.relative_to(package))] = regular_hash(path)
    require(actual == pin['psutil_files'] and actual, 'source_psutil_hashes')
    import psutil
    require(psutil.__version__ == pin['psutil_version'], 'source_psutil_version')
    return psutil


class RecordingHold:
    """Descriptor-bound flock on one fresh project's existing registry lock."""
    def __init__(self, fixture, project, project_uuid, *, deadline):
        self.fixture = owned_directory(fixture)
        self.project = owned_directory(project)
        owned_directory(self.fixture / 'home')
        owned_directory(self.project.parent)
        self.uuid = identifier(project_uuid)
        require(self.project.parent == self.fixture / 'home' / 'projects', 'foreign_project_parent')
        require(self.project.name == 'synthetic-project', 'foreign_project_name')
        self.deadline = min(deadline, time.monotonic() + MAX_HOLD)
        self.parents = []
        self.parent_fd = self.project_fd = self.lock_fd = None
        self.held = False
        self.created = False
        self.identity = None
        self.expired = False
        self.release_error = None
        self.timer_stop = threading.Event()
        self.timer = None
        self.manifest, self.manifest_identity = file_bytes(self.project / 'project.json', with_identity=True)
        value = strict_json(self.manifest)
        require(value.get('format') == 'recording-project' and type(value.get('version')) is int
                and value['version'] == 1 and value.get('project_uuid') == self.uuid, 'project_manifest_identity')

    def remaining(self):
        return self.deadline - time.monotonic()

    def acquire(self):
        require(self.remaining() > 0, 'hold_deadline')
        # Bind all ancestors with directory descriptors; no path-following open.
        descriptor = os.open('/', os.O_RDONLY | os.O_DIRECTORY)
        self.parents.append((Path('/'), descriptor, os.fstat(descriptor)))
        try:
            current = Path('/')
            for part in self.project.parent.parts[1:]:
                child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=descriptor)
                current /= part
                self.parents.append((current, child, os.fstat(child)))
                descriptor = child
            self.parent_fd = descriptor
            self.project_fd = os.open(self.project.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=descriptor)
            self.project_identity = os.fstat(self.project_fd)
            flags = os.O_RDWR | os.O_NOFOLLOW
            try:
                self.lock_fd = os.open('.disco-recordings.lock', flags | os.O_CREAT | os.O_EXCL,
                                       0o600, dir_fd=descriptor)
                self.created = True
            except FileExistsError:
                self.lock_fd = os.open('.disco-recordings.lock', flags, dir_fd=descriptor)
            self._check_file()
            while True:
                require(self.remaining() > 0, 'hold_deadline')
                try:
                    fcntl.flock(self.lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    self.held = True
                    break
                except BlockingIOError:
                    time.sleep(min(.02, max(0, self.remaining())))
            self.timer = threading.Thread(target=self._expire, daemon=True)
            self.timer.start()
            return self.check()
        except BaseException:
            self.release()
            raise

    def _expire(self):
        # Independently release our flock even if a local identity/read call
        # stalls. This never signals a process or closes a descriptor another
        # operation might reuse; release() joins this thread before closing it.
        if not self.timer_stop.wait(max(0, self.remaining())):
            self.expired = True
            try:
                fcntl.flock(self.lock_fd, fcntl.LOCK_UN)
                self.held = False
            except OSError:
                self.release_error = 'lock_release_unconfirmed'

    def _check_file(self):
        info = os.fstat(self.lock_fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid()
                and info.st_nlink == 1 and not info.st_mode & 0o022, 'invalid_lock_file')
        identity = {'device': info.st_dev, 'inode': info.st_ino, 'uid': info.st_uid,
                    'mode': stat.S_IMODE(info.st_mode), 'links': info.st_nlink}
        if self.identity is not None:
            require(identity == self.identity, 'lock_identity_changed')
        self.identity = identity
        current = os.stat('.disco-recordings.lock', dir_fd=self.parent_fd, follow_symlinks=False)
        require((current.st_dev, current.st_ino) == (info.st_dev, info.st_ino)
                and stat.S_ISREG(current.st_mode), 'lock_path_replaced')

    def check(self):
        require(self.held and not self.expired and self.release_error is None and self.remaining() > 0, 'lock_not_held')
        for path, descriptor, original in self.parents:
            current, opened = path.stat(follow_symlinks=False), os.fstat(descriptor)
            require(stat.S_ISDIR(current.st_mode) and (current.st_dev, current.st_ino)
                    == (opened.st_dev, opened.st_ino) == (original.st_dev, original.st_ino), 'lock_parent_changed')
            if path == self.fixture or path.is_relative_to(self.fixture):
                require(current.st_uid == opened.st_uid == original.st_uid == os.getuid(), 'directory_ownership_changed')
        current = self.project.stat(follow_symlinks=False)
        require(stat.S_ISDIR(current.st_mode) and (current.st_dev, current.st_ino)
                == (self.project_identity.st_dev, self.project_identity.st_ino), 'project_directory_changed')
        require(current.st_uid == self.project_identity.st_uid == os.getuid(), 'directory_ownership_changed')
        require(file_bytes(self.project / 'project.json', expected_identity=self.manifest_identity)
                == self.manifest, 'project_manifest_changed')
        self._check_file()
        other = os.open('.disco-recordings.lock', os.O_RDWR | os.O_NOFOLLOW, dir_fd=self.parent_fd)
        try:
            require(os.fstat(other).st_ino == self.identity['inode'], 'lock_probe_identity')
            try:
                fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                pass
            else:
                fcntl.flock(other, fcntl.LOCK_UN)
                raise Refused('lock_contention_not_observed')
        finally:
            os.close(other)
        return {'held': True, 'lock': self.identity, 'remaining_seconds': self.remaining()}

    def release(self):
        # Closing only our descriptor releases our lock; never remove its path.
        self.timer_stop.set()
        if self.timer is not None:
            self.timer.join(timeout=1)
            require(not self.timer.is_alive(), 'lock_release_unconfirmed')
        if self.lock_fd is not None:
            try:
                if self.held:
                    fcntl.flock(self.lock_fd, fcntl.LOCK_UN)
            finally:
                os.close(self.lock_fd)
                self.lock_fd = None
                self.held = False
        if self.project_fd is not None:
            os.close(self.project_fd)
            self.project_fd = None
        for _, descriptor, _ in reversed(self.parents):
            os.close(descriptor)
        self.parents.clear()
        return {'lock_released': True, 'lock': self.identity}


class RootControl:
    def __init__(self, psutil, binding, hold, source_sha256, candidate):
        fields(binding, ('app', 'root', 'child', 'bundle', 'user_data', 'session_id'))
        self.psutil, self.binding, self.hold = psutil, binding, hold
        self.source_sha256, self.candidate = digest(source_sha256), candidate
        self.bundle = canonical_directory(binding['bundle'])
        self.user_data = canonical_directory(binding['user_data'])
        require(self.bundle.is_relative_to(hold.fixture / 'home')
                and self.bundle.name == 'Disco.app', 'foreign_bundle')
        require(self.user_data == hold.fixture / 'home' / 'state', 'foreign_user_data')
        identifier(binding['session_id'])
        self.attempted = False
        self.uncertain = False
        self.refused = False
        self.capability = None

    def _process(self, record, parent):
        fields(record, ('pid', 'created', 'executable', 'port'))
        require(type(record['pid']) is int and record['pid'] > 0
                and type(record['created']) in (int, float) and math.isfinite(record['created']) and record['created'] > 0
                and type(record['port']) is int and 0 < record['port'] < 65536, 'invalid_process_binding')
        executable = Path(record['executable'])
        require(executable.resolve(strict=True) == executable and executable.is_relative_to(self.bundle), 'foreign_executable')
        process = self.psutil.Process(record['pid'])
        require(process.create_time() == record['created'] and process.ppid() == parent
                and process.uids().real == os.getuid() and process.status() != self.psutil.STATUS_ZOMBIE
                and Path(process.exe()).resolve() == executable, 'process_identity_changed')
        listeners = {(item.laddr.ip, item.laddr.port) for item in process.net_connections(kind='tcp')
                     if item.status == self.psutil.CONN_LISTEN}
        require(listeners == {('127.0.0.1', record['port'])}, 'root_listener_unowned')
        args = process.cmdline()
        def argument(flag):
            require(args.count(flag) == 1 and args.index(flag) + 1 < len(args), 'invalid_service_arguments')
            return args[args.index(flag) + 1]
        require(argument('--session-id') == self.binding['session_id']
                and argument('--port') == str(record['port'])
                and Path(argument('--user-state')).resolve() == self.user_data / 'backend'
                and Path(argument('--resources')).resolve() == self.bundle / 'Contents/Resources'
                and Path(argument('--manifest')).resolve() == self.bundle / 'Contents/Resources/runtime/runtime-manifest.json',
                'service_arguments_changed')
        entry = self.bundle / 'Contents/Resources/runtime/application/python/workspace_desktop.py'
        require(str(entry) in args[1:3] and '-c' not in args[1:3], 'service_entry_changed')
        if record is self.binding['child']:
            require(Path(argument('--project-dir')).resolve() == self.hold.project, 'child_project_changed')
        else:
            require('--project-dir' not in args, 'root_is_project_child')
        # psutil materializes an environment mapping. Retain only these two
        # isolation fields, discard the mapping, and never emit its contents.
        environment = process.environ()
        home = environment.get('HOME')
        preferences = environment.get('RIEKE_PREFERENCES_DIR')
        del environment
        require(home == str(self.hold.fixture / 'home'), 'service_home_changed')
        effective = preferences if preferences is not None else str(Path(home) / '.rieke-os')
        require(effective == str(self.hold.fixture / 'home/.rieke-os'), 'service_preferences_changed')
        return process

    def identities(self):
        app = self.binding['app']
        fields(app, ('pid', 'created', 'executable'))
        require(type(app['pid']) is int and app['pid'] > 0
                and type(app['created']) in (int, float) and math.isfinite(app['created']) and app['created'] > 0,
                'invalid_app_binding')
        process = self.psutil.Process(app['pid'])
        require(process.create_time() == app['created'] and process.uids().real == os.getuid()
                and process.status() != self.psutil.STATUS_ZOMBIE
                and str(Path(process.exe()).resolve()) == app['executable']
                and Path(app['executable']) == self.bundle / 'Contents/MacOS/Disco', 'app_identity_changed')
        root = self._process(self.binding['root'], app['pid'])
        self._process(self.binding['child'], root.pid)
        registered = strict_json(file_bytes(self.user_data / 'desktop-service.json'))
        for key, value in self.binding['root'].items():
            if key != 'created':
                require(registered.get(key) == value, 'root_registry_changed')
        require(registered.get('session_id') == self.binding['session_id']
                and registered.get('source_commit') == self.candidate
                and registered.get('application_version') == '0.2.17', 'root_registry_changed')
        services = strict_json(file_bytes(self.user_data / 'backend/desktop-services.json'))['services']
        require(len(services) == 1, 'ambiguous_project_service')
        child = services[0]
        expected = self.binding['child']
        require(child.get('bound') is True and child.get('project_uuid') == self.hold.uuid
                and child.get('project_path') == str(self.hold.project)
                and child.get('session_id') == self.binding['session_id']
                and child.get('source_commit') == self.candidate
                and child.get('application_version') == '0.2.17', 'child_registry_changed')
        require(all(child.get('created_at' if key == 'created' else key) == value
                    for key, value in expected.items()), 'child_registry_changed')
        return root

    def authorize(self):
        root = self.identities()
        # Read this one entry only after exact owned identity proof. Do not keep
        # or iterate the transient environment mapping, and never emit the token.
        self.capability = root.environ().get('RIEKE_DESKTOP_CAPABILITY')
        require(isinstance(self.capability, str) and re.fullmatch('[0-9a-f]{64}', self.capability), 'root_capability_unavailable')
        self.identities()

    def http(self, role, route, *, method='GET', timeout=3):
        allowed = {('root', '/api/desktop/health', 'GET'), ('child', '/api/desktop/health', 'GET'),
                   ('child', '/api/jobs', 'GET'), ('root', '/api/desktop/drain', 'POST')}
        require((role, route, method) in allowed and self.capability is not None, 'unadmitted_control')
        require(type(timeout) in (int, float) and math.isfinite(timeout) and 0 < timeout <= HTTP_TIMEOUT, 'invalid_http_deadline')
        end = min(time.monotonic() + timeout, self.hold.deadline)
        require(end > time.monotonic(), 'control_deadline')
        port = self.binding[role]['port']
        payload = b'{}' if method == 'POST' else b''
        request = (f'{method} {route} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n'
                   f'X-Rieke-Desktop-Capability: {self.capability}\r\n'
                   'X-Workspace-Request: 1\r\nContent-Type: application/json\r\n'
                   f'Content-Length: {len(payload)}\r\nConnection: close\r\n\r\n').encode() + payload
        # These fixed Flask JSON routes return Content-Length. Read directly
        # under one absolute deadline: per-socket timeouts alone allow a peer
        # dripping header bytes to extend the request indefinitely.
        connection = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        connection.setblocking(False)
        pending = selectors.DefaultSelector()
        try:
            connection.connect_ex(('127.0.0.1', port))
            pending.register(connection, selectors.EVENT_WRITE)
            def wait(event):
                remaining = end - time.monotonic()
                require(remaining > 0, 'control_deadline')
                pending.modify(connection, event)
                require(pending.select(remaining), 'control_deadline')
                require(time.monotonic() < end, 'control_deadline')
            sent = 0
            admitted = False
            while sent < len(request):
                wait(selectors.EVENT_WRITE)
                require(connection.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR) == 0, 'control_connection_failed')
                if not admitted:
                    # Bind the already connected socket before transmitting a
                    # capability; a rebound listener cannot inherit this TCP link.
                    self.identities()
                    require(time.monotonic() < end, 'control_deadline')
                    admitted = True
                sent += connection.send(request[sent:])
            response = bytearray()
            header_end = length = status = None
            while True:
                wait(selectors.EVENT_READ)
                block = connection.recv(4096)
                require(block, 'incomplete_control_response')
                response.extend(block)
                require(len(response) <= OUTPUT_LIMIT + 16384, 'control_body_bound')
                if header_end is None:
                    marker = response.find(b'\r\n\r\n')
                    require(marker >= 0 or len(response) <= 16384, 'control_header_bound')
                    if marker < 0:
                        continue
                    require(marker <= 16384, 'control_header_bound')
                    lines = bytes(response[:marker]).decode('ascii').split('\r\n')
                    match = re.fullmatch(r'HTTP/1\.[01] (200|409) [^\r\n]*', lines[0])
                    require(match is not None, 'control_http_status')
                    status = int(match[1])
                    headers = {}
                    for line in lines[1:]:
                        key, separator, value = line.partition(':')
                        key = key.lower()
                        require(separator and key not in headers and re.fullmatch('[a-z0-9-]+', key), 'invalid_control_headers')
                        headers[key] = value.strip()
                    require('transfer-encoding' not in headers and 'location' not in headers
                            and re.fullmatch('[0-9]+', headers.get('content-length', '')), 'invalid_control_framing')
                    length = int(headers['content-length'])
                    require(0 < length <= OUTPUT_LIMIT and headers.get('content-type', '').startswith('application/json'), 'control_body_bound')
                    header_end = marker + 4
                require(len(response) <= header_end + length, 'extra_control_bytes')
                if len(response) == header_end + length:
                    require(time.monotonic() < end, 'control_deadline')
                    return status, strict_json(response[header_end:])
        finally:
            pending.close()
            connection.close()

    def health(self):
        self.identities()
        result = {}
        for role in ('root', 'child'):
            status, health = self.http(role, '/api/desktop/health')
            expected = {'pid': self.binding[role]['pid'], 'session_id': self.binding['session_id'],
                        'source_commit': self.candidate, 'application_version': '0.2.17',
                        'project_uuid': None if role == 'root' else self.hold.uuid,
                        'project_path': None if role == 'root' else str(self.hold.project)}
            require(status == 200 and all(health.get(key) == value for key, value in expected.items())
                    and health.get('ready') is True and health.get('draining') is False, 'service_health_changed')
            if role == 'root':
                records = health.get('services')
                require(isinstance(records, list) and len(records) == 1, 'root_services_changed')
                record = records[0]
                require(record.get('pid') == self.binding['child']['pid'] and record.get('bound') is True
                        and record.get('created_at') == self.binding['child']['created']
                        and record.get('project_uuid') == self.hold.uuid and record.get('project_path') == str(self.hold.project)
                        and record.get('session_id') == self.binding['session_id'], 'root_services_changed')
            result[role] = expected
        self.identities()
        return result

    def job(self, expected):
        fields(expected, ('job_uuid', 'owner_run_id', 'upload_directory_uuid', 'source', 'source_sha256'))
        identifier(expected['job_uuid']); identifier(expected['upload_directory_uuid']); identifier(expected['owner_run_id'])
        require(expected['source_sha256'] == self.source_sha256, 'source_expectation_changed')
        status, value = self.http('child', '/api/jobs')
        require(status == 200 and isinstance(value.get('jobs'), list) and len(value['jobs']) == 1, 'unexpected_jobs')
        row = value['jobs'][0]
        require(row.get('job_uuid') == expected['job_uuid'] and row.get('owner_run_id') == expected['owner_run_id']
                and row.get('managed_upload') is True and row.get('upload_directory_uuid') == expected['upload_directory_uuid']
                and row.get('source') == expected['source'] and row.get('monitor_alive') is True
                and row.get('status') == 'checking_duplicates' and row.get('catalog_committed') is False
                and row.get('warnings', []) == [] and not row.get('requires_reconciliation'), 'held_job_not_active')
        source = self.hold.project / 'raw-uploads' / expected['upload_directory_uuid'] / 'synthetic.h5'
        require(str(source) == expected['source'], 'foreign_staged_source')
        # Hash the bounded original staged bytes, not an unavailable held-job
        # source_sha256. The terminal job must later bind this same digest.
        owned_directory(source.parent.parent)
        owned_directory(source.parent)
        require(sha(file_bytes(source, 16 * 1024 * 1024)) == self.source_sha256, 'staged_source_changed')
        return {'job_uuid': expected['job_uuid'], 'owner_run_id': expected['owner_run_id'],
                'source_sha256': self.source_sha256, 'status': row['status'], 'monitor_alive': True,
                'catalog_committed': False, 'job_warnings': []}

    def drain_once(self, expected):
        require(not self.attempted, 'drain_already_attempted')
        self.hold.check()
        if self.capability is None:
            self.authorize()
        before = {'health': self.health(), 'job': self.job(expected), 'hold': self.hold.check()}
        require(self.hold.remaining() >= DRAIN_RESERVE, 'insufficient_drain_reserve')
        self.attempted = self.uncertain = True
        status, body = self.http('root', '/api/desktop/drain', method='POST', timeout=HTTP_TIMEOUT)
        require(status == 409 and body == {'ready': False, 'busy': True,
                'error': 'Scientific operations are still active'}, 'strict_busy_refusal_missing')
        require(self.hold.remaining() >= POST_RESERVE, 'insufficient_postproof_reserve')
        after = {'health': self.health(), 'job': self.job(expected), 'hold': self.hold.check()}
        require(before['health'] == after['health'] and before['job'] == after['job']
                and before['hold']['lock'] == after['hold']['lock'], 'held_witness_changed')
        self.refused, self.uncertain = True, False
        return {'status': status, 'ready': False, 'busy': True, 'before': before, 'after': after,
                'drain_attempts': 1, 'delivery_uncertain': False}


class Protocol:
    def __init__(self, reader, writer, *, deadline):
        self.reader, self.writer, self.deadline = reader, writer, deadline
        self.buffer = bytearray()
        self.sequence = 0
        self.nonce = None
        self.written = 0
        self.selector = selectors.DefaultSelector()
        self.selector.register(reader, selectors.EVENT_READ)

    def receive(self):
        require(time.monotonic() < self.deadline, 'hold_deadline')
        while b'\n' not in self.buffer:
            remaining = self.deadline - time.monotonic()
            require(remaining > 0, 'hold_deadline')
            require(self.selector.select(remaining), 'hold_deadline')
            block = os.read(self.reader.fileno(), MESSAGE_LIMIT + 1 - len(self.buffer))
            require(block, 'controller_eof')
            self.buffer.extend(block)
            require(len(self.buffer) <= MESSAGE_LIMIT, 'protocol_message_bound')
        line, _, rest = self.buffer.partition(b'\n')
        self.buffer = bytearray(rest)
        require(time.monotonic() < self.deadline, 'hold_deadline')
        value = strict_json(line)
        require(isinstance(value, dict), 'invalid_command')
        sequence = value.get('sequence')
        require(type(sequence) is int and sequence == self.sequence + 1 and sequence <= 16, 'protocol_sequence')
        nonce = value.get('nonce')
        require(isinstance(nonce, str) and re.fullmatch('[0-9a-f]{64}', nonce)
                and (self.nonce is None or nonce == self.nonce), 'protocol_nonce')
        self.sequence, self.nonce = sequence, nonce
        return value

    def send(self, state, **extra):
        value = {'version': 1, 'state': state, 'sequence': self.sequence,
                 'nonce_sha256': sha(self.nonce.encode()) if self.nonce else None, **extra}
        raw = (json.dumps(value, allow_nan=False, separators=(',', ':')) + '\n').encode()
        self.written += len(raw)
        require(self.written <= OUTPUT_LIMIT, 'protocol_output_bound')
        # Parent continuously drains this bounded pipe; no secrets are emitted.
        write_deadline = max(self.deadline, time.monotonic() + 1) if extra.get('lock_released') is True else self.deadline
        descriptor = self.writer.fileno()
        os.set_blocking(descriptor, False)
        with selectors.DefaultSelector() as writable:
            writable.register(descriptor, selectors.EVENT_WRITE)
            sent = 0
            while sent < len(raw):
                remaining = write_deadline - time.monotonic()
                require(remaining > 0 and writable.select(remaining), 'protocol_write_deadline')
                sent += os.write(descriptor, raw[sent:])

    def close(self):
        self.selector.close()


def execute(args, reader, writer):
    deadline_time = datetime.datetime.fromisoformat(args.deadline_utc.replace('Z', '+00:00'))
    require(deadline_time.tzinfo is not None, 'deadline_timezone')
    remaining = deadline_time.timestamp() - time.time()
    require(0 < remaining <= MAX_HOLD, 'invalid_hold_deadline')
    deadline = time.monotonic() + remaining
    gate = strict_json(file_bytes(args.gate, 65536))
    require(gate.get('format') == 'disco-organization-execution-gate' and gate.get('version') == 4
            and gate.get('scenario') == SCENARIO and gate.get('control_authority') == AUTHORITY
            and gate.get('status') == 'passed' and gate.get('parent_review') == 'approved', 'unapproved_writer_gate')
    expiry_value = datetime.datetime.fromisoformat(gate['valid_until'].replace('Z', '+00:00'))
    require(expiry_value.tzinfo is not None and isinstance(gate.get('quiet_window_reference'), str)
            and gate['quiet_window_reference'].strip(), 'gate_quiet_window')
    require(expiry_value.timestamp() >= deadline_time.timestamp(), 'gate_deadline')
    require(regular_hash(Path(__file__).resolve()) == gate['harness_files'][HELPER], 'helper_source_hash')
    control = gate['writer_control']
    fields(control, ('source_runtime', 'source_sha256'))
    fixture = canonical_directory(args.fixture_root)
    psutil = verify_runtime(control['source_runtime'], fixture / 'writer-helper-bytecode')
    require(not Path(sys.prefix).is_relative_to(fixture)
            and 'Disco.app' not in Path(sys.executable).parts, 'bundled_helper_forbidden')
    protocol = Protocol(reader, writer, deadline=deadline)
    hold = root = None
    release = {'lock_released': True, 'lock': None}
    try:
        bind = protocol.receive()
        fields(bind, ('op', 'sequence', 'nonce', 'controller_pid', 'binding'))
        require(bind['op'] == 'bind' and bind['controller_pid'] == os.getppid(), 'controller_identity')
        hold = RecordingHold(fixture, args.project_root, args.project_uuid, deadline=deadline)
        root = RootControl(psutil, bind['binding'], hold, control['source_sha256'], gate['candidate_commit'])
        # No HTTP/capability access until the exact process records are proven.
        root.identities()
        proof = hold.acquire()
        me = psutil.Process()
        identity = {'pid': os.getpid(), 'created': me.create_time(), 'parent': os.getppid(),
                    'executable': str(Path(sys.executable).resolve()), 'version': sys.version.split()[0],
                    'psutil_version': psutil.__version__}
        protocol.send('held', helper=identity, **proof)
        while True:
            command = protocol.receive()
            operation = command.get('op')
            if operation == 'root-drain-once':
                fields(command, ('op', 'sequence', 'nonce', 'job'))
                protocol.send('refused', evidence=root.drain_once(command['job']))
            elif operation == 'status':
                fields(command, ('op', 'sequence', 'nonce'))
                protocol.send('held', **hold.check())
            elif operation in ('release', 'abort'):
                fields(command, ('op', 'sequence', 'nonce'))
                require(operation == 'abort' or root.refused, 'release_before_refusal')
                if operation == 'release':
                    hold.check()
                release = hold.release()
                require(operation == 'abort' or (not hold.expired and hold.remaining() > 0), 'release_after_deadline')
                protocol.send('released', reason='commanded' if operation == 'release' else 'aborted',
                              drain_attempts=int(root.attempted), delivery_uncertain=root.uncertain, **release)
                return 0 if operation == 'release' else 1
            else:
                raise Refused('unknown_operation')
    except Exception as error:
        if hold is not None:
            release = hold.release()
        protocol.send('failed', code=str(error) if isinstance(error, Refused) else 'writer_control_unconfirmed',
                      drain_attempts=int(root.attempted) if root else 0,
                      delivery_uncertain=root.uncertain if root else False, **release)
        return 1
    finally:
        if hold is not None:
            hold.release()
        protocol.close()
        if root is not None:
            root.capability = None


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('operation', choices=('hold-recording-lock',))
    for name in ('gate', 'fixture-root', 'project-root'):
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--project-uuid', required=True)
    parser.add_argument('--deadline-utc', required=True)
    args = parser.parse_args()
    try:
        return execute(args, sys.stdin.buffer, sys.stdout.buffer)
    except Exception as error:
        # Admission failed before a lock was acquired. No raw traceback, local
        # environment or capability may leak through the helper transport.
        print(json.dumps({'version': 1, 'state': 'helper-failed',
                          'code': str(error) if isinstance(error, Refused) else 'writer_admission_failed'}))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())

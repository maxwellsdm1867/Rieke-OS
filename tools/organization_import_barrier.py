#!/usr/bin/env python3
"""No-signal observation of one owned import waiting on our advisory lock.

No application imports, HTTP control, data/schema writes or process signals.
The private protocol never accepts SQL, a credential, or an arbitrary target.
"""
from __future__ import annotations

import argparse
import datetime as dt
import fcntl
import hashlib
import importlib.metadata
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import selectors
import socket
import stat
import sys
import threading
import time
import uuid

SCENARIO = 'import-barrier-feasibility-v1'
AUTHORITY = ['owned-import-advisory-lock', 'scoped-import-wait-observation']
HELPER = 'tools/organization_import_barrier.py'
HOLD_SECONDS = 20
WITNESS_SECONDS = 10
LOCK = 'recording_workspace_import'
WAIT_QUERY = "SELECT GET_LOCK('recording_workspace_import', 30)"
WAIT_STATE = 'User lock'
SQL = {
    'server': 'SELECT @@datadir, @@port, @@socket, CONNECTION_ID()',
    'acquire': "SELECT GET_LOCK('recording_workspace_import', 0)",
    'owner': "SELECT IS_USED_LOCK('recording_workspace_import')",
    'release': "SELECT RELEASE_LOCK('recording_workspace_import')",
    'wait': 'SELECT ID, HOST, USER, COMMAND, STATE, LEFT(INFO, 256) FROM information_schema.PROCESSLIST WHERE HOST = %s LIMIT 2',
}


class Refused(ValueError):
    pass


class Pending(Exception):
    pass


def require(value, code):
    if not value:
        raise Refused(code)


def fields(value, names):
    require(isinstance(value, dict) and set(value) == set(names), 'unexpected_fields')


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def decode(raw):
    def unique(pairs):
        value = dict(pairs)
        require(len(value) == len(pairs), 'duplicate_json_field')
        return value
    def finite(value):
        value = float(value); require(math.isfinite(value), 'nonfinite_json_number'); return value
    try:
        return json.loads(raw.decode('utf-8', errors='strict') if isinstance(raw, (bytes, bytearray)) else raw,
                          object_pairs_hook=unique, parse_float=finite, parse_constant=finite)
    except (UnicodeError, RecursionError, json.JSONDecodeError) as error:
        raise Refused('invalid_json') from error


def identifier(value):
    try:
        require(isinstance(value, str) and str(uuid.UUID(value)) == value, 'invalid_uuid')
    except (ValueError, AttributeError) as error:
        raise Refused('invalid_uuid') from error
    return value


def positive(value):
    require(type(value) in (int, float) and math.isfinite(value) and value > 0, 'invalid_positive_number')
    return value


def directory(value):
    value = Path(value)
    require(value.is_absolute() and value.resolve(strict=True) == value and value.is_dir(), 'noncanonical_directory')
    require(value.stat().st_uid == os.getuid(), 'foreign_directory_owner')
    return value


def file_bytes(value, limit=65536, *, private=False):
    value = Path(value)
    # Neither paths nor arbitrary filenames may enter the helper protocol.
    role = {'project.json': 'project', 'catalog.json': 'catalog', 'service.json': 'descriptor',
            'native-runtime.json': 'runtime', 'native-owner.json': 'owner', 'native-credentials.json': 'credentials',
            'desktop-service.json': 'root', 'desktop-services.json': 'services', 'synthetic.h5': 'source'}.get(
                value.name, {'app-jobs': 'job', 'progress': 'progress'}.get(value.parent.name, 'other'))
    code = 'file_' + role + '_'
    try:
        return _owned_bytes(value, limit, private, code)
    except FileNotFoundError:
        raise Refused(code + 'missing') from None
    except PermissionError:
        raise Refused(code + 'denied') from None
    except OSError:
        raise Refused(code + 'io') from None


def _owned_bytes(value, limit, private, code):
    require(value.is_absolute() and value.resolve(strict=True) == value, code + 'noncanonical')
    fd = os.open(value, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode), code + 'type')
        require(info.st_uid == os.getuid(), code + 'uid')
        require(info.st_nlink == 1, code + ('unlinked' if info.st_nlink == 0 else 'links'))
        require(0 < info.st_size <= limit, code + ('empty' if info.st_size == 0 else 'oversized'))
        if private:
            require(stat.S_IMODE(info.st_mode) == 0o600, code + 'mode')
        with os.fdopen(fd, 'rb', closefd=False) as handle:
            raw = handle.read(limit + 1)
        require(0 < len(raw) <= limit, code + 'read_size')
        current = value.stat(follow_symlinks=False)
        require((current.st_dev, current.st_ino, current.st_uid, current.st_nlink)
                == (info.st_dev, info.st_ino, info.st_uid, info.st_nlink), code + 'replaced')
        return raw
    finally:
        os.close(fd)


def digest_file(value):
    value = Path(value)
    require(value.resolve(strict=True) == value and value.is_file(), 'noncanonical_runtime_file')
    with value.open('rb') as handle:
        return hashlib.file_digest(handle, 'sha256').hexdigest()


def package_files(root):
    root = directory(root); result = {}
    for file in root.rglob('*'):
        require(not file.is_symlink(), 'linked_runtime_package')
        if file.is_file() and file.suffix in ('.py', '.so', '.dylib'):
            result[str(file.relative_to(root))] = digest_file(file)
    require(0 < len(result) <= 256, 'package_file_bound')
    return result


def source_runtime(pin, driver_pin, scratch):
    fields(pin, ('python', 'python_realpath', 'python_sha256', 'prefix', 'pyvenv_sha256',
                 'version', 'psutil_root', 'psutil_version', 'psutil_files'))
    require(sys.version.split()[0] == pin['version'] == '3.11.13', 'source_python_version')
    require(sys.executable == pin['python'] and str(Path(sys.executable).resolve()) == pin['python_realpath'], 'source_python_identity')
    require(sys.prefix == pin['prefix'] and str(directory(sys.prefix)) == sys.prefix, 'source_python_prefix')
    require(digest_file(pin['python_realpath']) == pin['python_sha256']
            and digest_file(Path(sys.prefix) / 'pyvenv.cfg') == pin['pyvenv_sha256'], 'source_python_hash')
    require(sys.flags.isolated and sys.dont_write_bytecode and sys.pycache_prefix == str(scratch)
            and not scratch.exists(), 'source_bytecode_isolation')
    for value in (sys.executable, sys.prefix, pin['python_realpath']):
        require(not any(part.endswith('.app') for part in Path(value).parts), 'app_runtime_forbidden')
    psutil_root = directory(pin['psutil_root'])
    require(psutil_root.is_relative_to(Path(sys.prefix)), 'psutil_prefix')
    require(importlib.util.find_spec('psutil').origin == str(psutil_root / '__init__.py'), 'psutil_resolution')
    require(package_files(psutil_root) == pin['psutil_files'], 'psutil_hashes')
    fields(driver_pin, ('name', 'version', 'root', 'files', 'metadata', 'metadata_sha256', 'absent_optional_modules'))
    require(driver_pin['name'] == 'pymysql' and driver_pin['version'] == '1.2.3', 'driver_version_pin')
    driver_root = directory(driver_pin['root'])
    require(driver_root.is_relative_to(Path(sys.prefix)), 'driver_prefix')
    require(importlib.util.find_spec('pymysql').origin == str(driver_root / '__init__.py'), 'driver_resolution')
    require(package_files(driver_root) == driver_pin['files'], 'driver_hashes')
    metadata = Path(driver_pin['metadata'])
    require(metadata.parent.parent == driver_root.parent and metadata.parent.name == 'pymysql-1.2.3.dist-info'
            and metadata.name == 'METADATA' and digest_file(metadata) == driver_pin['metadata_sha256'], 'driver_metadata')
    require(driver_pin['absent_optional_modules'] == ['cryptography', 'nacl'], 'optional_auth_contract')
    require(all(importlib.util.find_spec(name) is None for name in driver_pin['absent_optional_modules']), 'unbound_auth_dependency')
    import psutil
    import pymysql
    require(psutil.__version__ == pin['psutil_version'] == '7.2.2', 'psutil_version')
    require(pymysql.VERSION_STRING == importlib.metadata.version('PyMySQL') == driver_pin['version'], 'driver_version')
    return psutil, pymysql


def kernel_birth(process):
    try:
        value = process._proc.create_time(monotonic=True) if sys.platform == 'darwin' else process.create_time()
    except (AttributeError, TypeError) as error:
        raise Refused('kernel_birth_unavailable') from error
    return positive(value)


class World:
    """Read-only process, source, descriptor and project witness."""
    def __init__(self, fixture, project, project_uuid, binding, gate, psutil, controller):
        fields(binding, ('app', 'root', 'monitor', 'database', 'bundle', 'user_data', 'session_id'))
        self.fixture, self.project = directory(fixture), directory(project)
        self.uuid = identifier(project_uuid); self.binding = binding; self.gate = gate; self.psutil = psutil; self.controller = controller
        require(self.project == self.fixture / 'home/projects/synthetic-project', 'foreign_project')
        self.bundle, self.user_data = directory(binding['bundle']), directory(binding['user_data'])
        require(self.bundle.is_relative_to(self.fixture / 'home') and self.bundle.name == 'Disco.app', 'foreign_bundle')
        require(self.user_data == self.fixture / 'home/state', 'foreign_user_data')
        identifier(binding['session_id'])
        self.paths = {}
        for path in (self.fixture, self.fixture / 'home', self.project.parent, self.project, self.project / 'database',
                     self.user_data, self.user_data / 'backend', self.bundle):
            info = directory(path).stat(); self.paths[path] = (info.st_dev, info.st_ino, info.st_uid)
        self.descriptor = self.read(self.project / 'database/service.json')
        instance = identifier(self.descriptor.get('instance_uuid'))
        require(self.descriptor == dict(version=1, kind='native-mysql', project_uuid=self.uuid, instance_uuid=instance,
            storage_ref='database/mysql', runtime_ref='database/native-runtime.json', credentials_ref='database/native-credentials.json'), 'native_descriptor')
        self.runtime_bytes = file_bytes(self.project / 'database/native-runtime.json')
        self.runtime = decode(self.runtime_bytes)
        self.lease = self.project / '.app-state-session.lock'
        self.lease_identity = self.lease_stat()
        self.last_child = None

    def read(self, path):
        return decode(file_bytes(path))

    def lease_stat(self):
        info = self.lease.stat(follow_symlinks=False)
        require(self.lease.resolve(strict=True) == self.lease and stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid()
                and info.st_nlink == 1 and not info.st_mode & 0o022, 'invalid_lease_file')
        return {'device': str(info.st_dev), 'inode': str(info.st_ino), 'uid': info.st_uid, 'mode': stat.S_IMODE(info.st_mode)}

    def process(self, record, parent=None):
        require(type(record.get('pid')) is int and record['pid'] > 1, 'invalid_pid')
        process = self.psutil.Process(record['pid'])
        require(process.status() != self.psutil.STATUS_ZOMBIE and process.uids().real == os.getuid(), 'process_not_owned_live')
        require(process.create_time() == positive(record['created']), 'process_birth_changed')
        require(str(Path(process.exe()).resolve()) == record['executable'] and Path(record['executable']).is_relative_to(self.bundle), 'process_executable_changed')
        if parent is not None:
            require(process.ppid() == parent, 'process_parent_changed')
        environment = process.environ()
        home, preferences = environment.get('HOME'), environment.get('RIEKE_PREFERENCES_DIR')
        explicit_preferences = 'RIEKE_PREFERENCES_DIR' in environment
        del environment
        require(home == str(self.fixture / 'home'), 'process_isolation_changed')
        # The root supervisor curates HOME but omits this optional override.
        # Resolve the production default from this process's observed HOME only.
        effective_preferences = preferences if explicit_preferences else str(Path(home) / '.rieke-os')
        require(effective_preferences == str(self.fixture / 'home/.rieke-os'), 'process_isolation_changed')
        return process

    def service(self, role, parent):
        require(role in ('root', 'monitor'), 'unknown_service_role')
        record = self.binding[role]; fields(record, ('pid', 'created', 'executable', 'port'))
        process = self.process(record, parent)
        listeners = {(row.laddr.ip, row.laddr.port) for row in process.net_connections(kind='tcp') if row.status == self.psutil.CONN_LISTEN}
        require(listeners == {('127.0.0.1', record['port'])}, 'service_listener_changed')
        args = process.cmdline(); entry = self.bundle / 'Contents/Resources/runtime/application/python/workspace_desktop.py'
        # ServiceSupervisor starts the root with -B and an explicit loopback
        # host. DesktopServices.open starts its monitor without either flag.
        prefix = ['-B', str(entry)] if role == 'root' else [str(entry)]
        require(len(args) >= len(prefix) + 1 and Path(args[0]).resolve() == Path(record['executable'])
                and args[1:1 + len(prefix)] == prefix, 'service_entry_changed')
        values = args[1 + len(prefix):]; require(len(values) % 2 == 0, 'service_arguments_changed')
        options = dict(zip(values[::2], values[1::2])); require(len(options) * 2 == len(values), 'service_duplicate_argument')
        expected = {'--resources': str(self.bundle / 'Contents/Resources'), '--manifest': str(self.bundle / 'Contents/Resources/runtime/runtime-manifest.json'),
                    '--user-state': str(self.user_data / 'backend'), '--session-id': self.binding['session_id'], '--port': str(record['port'])}
        if role == 'root':
            expected['--host'] = '127.0.0.1'
        else:
            expected['--project-dir'] = str(self.project)
            ready_fd = options.get('--ready-fd')
            require(isinstance(ready_fd, str) and ready_fd.isdigit() and int(ready_fd) > 2, 'invalid_ready_descriptor')
            expected['--ready-fd'] = ready_fd
        require(options == expected, 'service_arguments_changed')
        return process

    def identities(self):
        for path, expected in self.paths.items():
            info = directory(path).stat(); require((info.st_dev, info.st_ino, info.st_uid) == expected, 'owned_directory_replaced')
        project = self.read(self.project / 'project.json')
        # import_catalog atomically rewrites this same manifest before GET_LOCK;
        # pin semantic project identity and its directory, not a prior file inode.
        require(project.get('format') == 'recording-project' and project.get('version') == 1 and project.get('project_uuid') == self.uuid, 'project_identity_changed')
        require(self.read(self.project / 'database/service.json') == self.descriptor, 'native_descriptor_changed')
        require(file_bytes(self.project / 'database/native-runtime.json') == self.runtime_bytes, 'native_runtime_changed')
        catalog = self.read(self.project / 'catalog.json')
        require(catalog.get('project_uuid') == self.uuid and catalog.get('managed_database') == self.descriptor
                and catalog.get('connection', {}).get('credential_provider') == {'kind': 'native-project', 'credentials_ref': self.descriptor['credentials_ref']}, 'native_catalog_changed')
        app_record = self.binding['app']; fields(app_record, ('pid', 'created', 'executable'))
        app = self.process(app_record, self.controller)
        require(app_record['executable'] == str(self.bundle / 'Contents/MacOS/Disco'), 'app_executable_changed')
        root = self.service('root', app.pid); monitor = self.service('monitor', root.pid)
        registered = self.read(self.user_data / 'desktop-service.json')
        for name in ('pid', 'port', 'executable'):
            require(registered.get(name) == self.binding['root'][name], 'root_registry_changed')
        require(registered.get('session_id') == self.binding['session_id'] and registered.get('source_commit') == self.gate['candidate_commit'], 'root_registry_changed')
        require(registered.get('application_version') == '0.2.17', 'root_version_changed')
        services = self.read(self.user_data / 'backend/desktop-services.json')['services']
        require(len(services) == 1, 'ambiguous_project_monitor')
        service = services[0]
        require(service.get('bound') is True and service.get('project_uuid') == self.uuid and service.get('project_path') == str(self.project)
                and service.get('session_id') == self.binding['session_id'] and service.get('source_commit') == self.gate['candidate_commit'], 'monitor_registry_changed')
        require(service.get('application_version') == '0.2.17', 'monitor_version_changed')
        for name in ('pid', 'port', 'executable'):
            require(service.get(name) == self.binding['monitor'][name], 'monitor_registry_changed')
        require(service.get('created_at') == kernel_birth(monitor), 'monitor_kernel_birth_changed')
        record = self.binding['database']; fields(record, ('pid', 'created', 'executable', 'port'))
        database = self.process(record, monitor.pid); runtime = self.runtime
        require(runtime.get('bootstrap') is False and runtime.get('project_uuid') == self.uuid
                and runtime.get('instance_uuid') == self.descriptor['instance_uuid'] and runtime.get('project_path') == str(self.project), 'database_runtime_identity')
        require(runtime.get('pid') == database.pid and runtime.get('process_created') == kernel_birth(database)
                and runtime.get('executable') == record['executable'] and runtime.get('port') == record['port'], 'database_runtime_process')
        require(Path(record['executable']).name == 'mysqld' and database.cmdline() == runtime['argv'], 'database_command_changed')
        required = ['--no-defaults', '--bind-address=127.0.0.1', '--mysqlx=OFF', '--skip-name-resolve',
                    '--datadir='+str(self.project / 'database/mysql'), '--port='+str(record['port']), '--socket='+runtime['socket']]
        require(all(runtime['argv'].count(value) == 1 for value in required), 'database_arguments_changed')
        listeners = {(row.laddr.ip, row.laddr.port) for row in database.net_connections(kind='tcp') if row.status == self.psutil.CONN_LISTEN}
        require(listeners == {('127.0.0.1', record['port'])}, 'database_listener_changed')
        token = sha((str(self.project) + self.descriptor['instance_uuid']).encode())[:24]
        socket_dir = Path('/tmp') / ('rieke-mysql-' + str(os.getuid()) + '-' + token)
        require(runtime['socket'] == str(socket_dir / 'mysql.sock'), 'database_socket_changed')
        info = socket_dir.stat(follow_symlinks=False)
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o700, 'database_socket_parent_changed')
        info = Path(runtime['socket']).stat(follow_symlinks=False)
        require(stat.S_ISSOCK(info.st_mode) and info.st_uid == os.getuid(), 'database_socket_not_owned')
        owner = self.read(self.project / 'database/native-owner.json')
        require(owner.get('project_uuid') == self.uuid and owner.get('instance_uuid') == self.descriptor['instance_uuid'] and owner.get('clean_shutdown') is False, 'database_owner_changed')
        require(self.lease_stat() == self.lease_identity, 'lease_path_replaced')
        return monitor, database

    def credentials(self):
        self.identities()
        value = decode(file_bytes(self.project / self.descriptor['credentials_ref'], private=True))
        require(value.get('project_uuid') == self.uuid and value.get('instance_uuid') == self.descriptor['instance_uuid']
                and isinstance(value.get('password'), str) and len(value['password']) >= 32, 'credential_identity')
        password = value['password']; del value
        self.identities(); return password

    def child(self, job):
        fields(job, ('job_uuid', 'owner_run_id', 'source_sha256'))
        identifier(job['job_uuid']); identifier(job['owner_run_id'])
        require(job['source_sha256'] == self.gate['import_barrier']['source_sha256'], 'job_source_changed')
        folder = directory(self.project / 'logs/app-jobs')
        saved = self.read(folder / (job['job_uuid'] + '.json'))
        require(saved.get('owner_run_id') == job['owner_run_id'] and saved.get('managed_upload') is True, 'job_identity_changed')
        require(saved.get('status') in ('queued', 'checking_duplicates', 'freezing_baselines', 'validating'), 'job_no_longer_precommit')
        require(saved.get('catalog_committed') is not True and saved.get('warnings', []) == [] and not saved.get('requires_reconciliation'), 'job_terminal_or_warning')
        if saved['status'] != 'validating': raise Pending('scientific_child_not_started')
        progress_path = folder / 'progress' / (job['job_uuid'] + '.json')
        if not progress_path.exists(): raise Pending('progress_not_started')
        progress = self.read(progress_path)
        # The asynchronous monitor writes to the same progress file before it
        # launches the scientific importer. That known prior writer is not the
        # child witness, and must not be mistaken for a failed importer either.
        if progress.get('pid') == self.binding['monitor']['pid']:
            require(progress.get('process_created') == self.binding['monitor']['created']
                    and progress.get('stage') in ('checking_duplicates', 'freezing_baselines'), 'foreign_prior_progress')
            raise Pending('scientific_child_progress_not_started')
        require(progress.get('version') == 1 and progress.get('commit_state') == 'not_started'
                and progress.get('stage') in ('source_hashing', 'parsing', 'validating_metadata', 'verifying_source_hash')
                and progress.get('catalog_committed') is not True and not progress.get('outcome'), 'child_advanced_or_failed')
        stamp = dt.datetime.fromisoformat(progress['updated_at'])
        require(stamp.tzinfo is not None and 0 <= time.time() - stamp.timestamp() <= WITNESS_SECONDS, 'stale_child_progress')
        source = self.project.parent / 'recordings' / job['source_sha256'] / 'synthetic.h5'
        require(saved.get('source') == str(source) and saved.get('source_sha256') == job['source_sha256'], 'managed_source_changed')
        require(sha(file_bytes(source, 16 * 1024 * 1024)) == job['source_sha256'], 'managed_source_hash')
        record = {'pid': progress.get('pid'), 'created': progress.get('process_created'), 'executable': self.binding['monitor']['executable']}
        child = self.process(record, self.binding['monitor']['pid'])
        args = child.cmdline()
        expected = [str(self.bundle / 'Contents/Resources/runtime/application/python/recording_workspace.py'), str(source),
                    '--project-dir', str(self.project), '--retinanalysis', str(self.bundle / 'Contents/Resources/runtime/parser'),
                    '--progress-file', str(progress_path), '--expected-sha256', job['source_sha256']]
        require(len(args) == len(expected) + 1 and Path(args[0]).resolve() == Path(record['executable']) and args[1:] == expected, 'child_command_changed')
        directory(progress_path.parent)
        endpoints = [(row.laddr.ip, row.laddr.port, row.raddr.ip, row.raddr.port) for row in child.net_connections(kind='tcp')
                     if row.status == self.psutil.CONN_ESTABLISHED and row.raddr and row.raddr.port == self.runtime['port']]
        if not endpoints: raise Pending('child_database_connection_not_started')
        require(len(endpoints) == 1 and endpoints[0][0] == endpoints[0][2] == '127.0.0.1', 'ambiguous_child_connection')
        identity = dict(pid=child.pid, created=record['created'], kernel_created=kernel_birth(child),
                        executable_path_sha256=sha(record['executable'].encode()))
        if self.last_child is not None: require(identity == self.last_child, 'child_identity_changed')
        self.last_child = identity
        return child, identity, endpoints[0]

    def lease_witness(self, child, monitor):
        require(self.lease_stat() == self.lease_identity, 'lease_path_replaced')
        fds = []
        for process in (monitor, child):
            matches = [row.fd for row in process.open_files() if row.path == str(self.lease)]
            require(len(matches) == 1 and type(matches[0]) is int and matches[0] >= 0, 'lease_descriptor_unconfirmed')
            fds.append(matches[0])
        fd = os.open(self.lease, os.O_RDWR | os.O_NOFOLLOW)
        try:
            info = os.fstat(fd)
            require(str(info.st_dev) == self.lease_identity['device'] and str(info.st_ino) == self.lease_identity['inode'], 'lease_probe_replaced')
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                pass
            else:
                fcntl.flock(fd, fcntl.LOCK_UN); raise Refused('lease_not_denied')
        finally:
            os.close(fd)
        require(self.lease_stat() == self.lease_identity, 'lease_path_replaced')
        return {**self.lease_identity, 'path_sha256': sha(str(self.lease).encode()), 'monitor_fd': fds[0], 'child_fd': fds[1],
                'exclusive_probe_denied': True, 'child_kernel_lock_ownership_proven': False}


class Barrier:
    """One private connection, one advisory-lock acquisition, no application control."""
    def __init__(self, world, driver, *, deadline):
        self.world, self.driver = world, driver
        self.limit = deadline
        self.connection = None; self.connection_id = None; self.socket = None
        self.acquired = False; self.attempted = False; self.witnessed = False; self.closed = False
        self.release_confirmed = False; self.expired = False; self.started = self.deadline = None
        self.released_elapsed = None
        self.timer_stop = threading.Event(); self.timer = None

    def remaining(self):
        return self.deadline - time.monotonic() if self.deadline is not None else 0

    def elapsed(self):
        return time.monotonic() - self.started if self.started is not None else 0

    def query(self, role, params=None, *, release=False):
        require(role in SQL and (params is None or role == 'wait'), 'unadmitted_sql')
        if role == 'wait':
            require(isinstance(params, tuple) and len(params) == 1 and re.fullmatch(r'127\.0\.0\.1:[0-9]{1,5}', params[0]), 'invalid_wait_endpoint')
        if self.started is not None:
            require(not self.expired and self.remaining() > 0, 'hold_deadline')
            self.connection._read_timeout = self.connection._write_timeout = min(1, self.remaining())
        with self.connection.cursor() as cursor:
            cursor.execute(SQL[role], params)
            rows = cursor.fetchmany(3)
        require(len(rows) <= (2 if role == 'wait' else 1), 'unexpected_sql_rows')
        if self.started is not None: require(not self.expired and self.remaining() > 0, 'hold_deadline')
        return rows

    def owner(self):
        require(self.query('owner') == ((self.connection_id,),), 'helper_lock_ownership_changed')

    def _deadline_close(self):
        if not self.timer_stop.wait(max(0, self.remaining())):
            self.expired = True
            # Only our already-bound TCP socket; no server/process shutdown API.
            # A deadline close is FAILED and never claims confirmed SQL release.
            try: self.socket.shutdown(socket.SHUT_RDWR)
            except OSError: pass
            try: self.socket.close()
            except OSError: pass

    def acquire(self):
        require(not self.attempted, 'single_connection_only'); self.attempted = True
        password = self.world.credentials()
        try:
            # Pinned driver emits exactly SET NAMES utf8mb4 once. No other SET,
            # init command, default file, database selection or autocommit change.
            self.connection = self.driver.connect(host='127.0.0.1', port=self.world.runtime['port'], user='root', password=password,
                database=None, charset='utf8mb4', collation=None, autocommit=None, sql_mode=None, init_command=None,
                read_default_file=None, local_infile=False, connect_timeout=2, read_timeout=1, write_timeout=1)
        finally:
            password = None
        self.socket = self.connection._sock
        require(self.socket.getpeername() == ('127.0.0.1', self.world.runtime['port']), 'helper_peer_changed')
        require(self.socket.getsockname()[0] == '127.0.0.1', 'helper_local_endpoint_changed')
        self.world.identities()
        rows = self.query('server'); require(len(rows) == 1 and len(rows[0]) == 4, 'server_identity_unavailable')
        datadir, port, unix_socket, connection_id = rows[0]
        require(Path(datadir).resolve() == self.world.project / 'database/mysql' and port == self.world.runtime['port']
                and unix_socket == self.world.runtime['socket'], 'server_identity_changed')
        require(type(connection_id) is int and connection_id > 0 and self.connection.thread_id() == connection_id, 'helper_connection_identity')
        self.connection_id = connection_id
        # Start conservatively before the acquisition roundtrip, never later
        # than the server can own this lock. Scheduling is not guaranteed.
        require(self.limit - time.monotonic() >= HOLD_SECONDS, 'insufficient_hold_window')
        self.started = time.monotonic(); self.deadline = min(self.started + HOLD_SECONDS, self.limit)
        self.timer = threading.Thread(target=self._deadline_close, daemon=True); self.timer.start()
        require(self.query('acquire') == ((1,),), 'advisory_lock_unavailable'); self.acquired = True
        self.owner(); self.world.identities()
        return {'connection_id': self.connection_id, 'instance_uuid': self.world.descriptor['instance_uuid'],
                'database_pid': self.world.runtime['pid'], 'port': self.world.runtime['port'], 'remaining_seconds': self.remaining()}

    def witness(self, job):
        require(self.acquired and not self.witnessed, 'witness_order')
        while True:
            require(self.elapsed() < WITNESS_SECONDS, 'witness_cutoff')
            monitor, database = self.world.identities(); self.owner()
            try:
                child, identity, endpoint = self.world.child(job)
            except Pending:
                time.sleep(min(.02, max(0, WITNESS_SECONDS - self.elapsed()))); continue
            host = endpoint[0] + ':' + str(endpoint[1])
            rows = self.query('wait', (host,))
            require(len(rows) <= 1, 'ambiguous_wait_rows')
            if not rows:
                time.sleep(min(.02, max(0, WITNESS_SECONDS - self.elapsed()))); continue
            connection, actual_host, user, command, state, info = rows[0]
            require(type(connection) is int and connection > 0 and connection != self.connection_id and actual_host == host
                    and user == 'root', 'child_connection_identity')
            if info != WAIT_QUERY:
                require(not isinstance(info, str) or 'GET_LOCK' not in info.upper(), 'wrong_advisory_query')
                time.sleep(min(.02, max(0, WITNESS_SECONDS - self.elapsed()))); continue
            require(command == 'Query' and state == WAIT_STATE, 'unreviewed_lock_wait_state')
            self.owner(); lease = self.world.lease_witness(child, monitor)
            child_after, identity_after, endpoint_after = self.world.child(job)
            require(identity_after == identity and endpoint_after == endpoint, 'child_wait_identity_changed')
            self.world.identities(); self.owner()
            require(self.elapsed() < WITNESS_SECONDS and not self.expired, 'witness_cutoff')
            self.witnessed = True
            return {'job_uuid': job['job_uuid'], 'source_sha256': job['source_sha256'], 'session_id': self.world.binding['session_id'],
                'project_uuid': self.world.uuid, 'child': identity, 'monitor_pid': monitor.pid, 'database_pid': database.pid,
                'helper_connection_id': self.connection_id, 'child_connection_id': connection,
                'child_endpoint': list(endpoint), 'wait_state': WAIT_STATE, 'wait_query_sha256': sha(WAIT_QUERY.encode()),
                'lease': lease, 'elapsed_seconds': self.elapsed(), 'remaining_seconds': self.remaining()}

    def release(self, reason):
        if self.closed:
            return {'lock_release_confirmed': self.release_confirmed, 'connection_closed': True, 'reason': reason,
                    'deadline_expired': self.expired, 'acquisition_attempted': self.attempted, 'release_elapsed_seconds': self.released_elapsed}
        try:
            if self.acquired and not self.expired:
                self.release_confirmed = self.query('release', release=True) == ((1,),)
                if self.release_confirmed: self.released_elapsed = self.elapsed()
            elif not self.acquired and self.connection is None:
                self.release_confirmed = True
        except Exception:
            self.release_confirmed = False
        finally:
            if self.connection is not None:
                try: self.connection.close()
                except Exception: pass
                self.closed = self.connection._sock is None
            else: self.closed = True
            # Keep the independent socket deadline active through connection
            # closure, including a delayed driver's COM_QUIT write.
            self.timer_stop.set()
            if self.timer is not None: self.timer.join(timeout=1)
        return {'lock_release_confirmed': self.release_confirmed, 'connection_closed': self.closed, 'reason': reason,
                'deadline_expired': self.expired, 'acquisition_attempted': self.attempted, 'release_elapsed_seconds': self.released_elapsed}


class Pipe:
    def __init__(self, reader, writer, deadline):
        self.reader, self.writer, self.deadline = reader, writer, deadline
        self.nonce = None; self.sequence = 0; self.buffer = bytearray(); self.output_bytes = 0
        self.selector = selectors.DefaultSelector(); self.selector.register(reader, selectors.EVENT_READ)

    def receive(self):
        while b'\n' not in self.buffer:
            remaining = self.deadline - time.monotonic(); require(remaining > 0, 'protocol_deadline')
            require(self.selector.select(remaining), 'protocol_deadline')
            raw = os.read(self.reader.fileno(), 4097 - len(self.buffer)); require(raw, 'controller_eof')
            self.buffer.extend(raw); require(len(self.buffer) <= 4096, 'protocol_line_bound')
        raw, _, self.buffer = self.buffer.partition(b'\n'); value = decode(raw)
        require(time.monotonic() < self.deadline, 'protocol_deadline')
        require(isinstance(value, dict) and type(value.get('sequence')) is int and value['sequence'] == self.sequence + 1 and value['sequence'] <= 16, 'protocol_sequence')
        nonce = value.get('nonce'); require(isinstance(nonce, str) and re.fullmatch('[0-9a-f]{64}', nonce)
            and (self.nonce is None or nonce == self.nonce), 'protocol_nonce')
        self.nonce, self.sequence = nonce, value['sequence']; return value

    def send(self, state, **value):
        raw = (json.dumps(dict(version=1, state=state, sequence=self.sequence, nonce_sha256=sha(self.nonce.encode()) if self.nonce else None,
                               **value), allow_nan=False, separators=(',', ':')) + '\n').encode()
        self.output_bytes += len(raw); require(len(raw) <= 4096 and self.output_bytes <= 65536, 'protocol_output_bound')
        fd = self.writer.fileno(); os.set_blocking(fd, False); until = time.monotonic() + 1
        with selectors.DefaultSelector() as ready:
            ready.register(fd, selectors.EVENT_WRITE); sent = 0
            while sent < len(raw):
                remaining = until - time.monotonic(); require(remaining > 0 and ready.select(remaining), 'protocol_output_deadline')
                sent += os.write(fd, raw[sent:])


def execute(args, reader, writer):
    gate = decode(file_bytes(args.gate))
    require(gate.get('format') == 'disco-organization-execution-gate' and gate.get('version') == 7 and gate.get('scenario') == SCENARIO
            and gate.get('control_authority') == AUTHORITY and gate.get('parent_review') == 'approved' and gate.get('status') == 'passed', 'unapproved_barrier_gate')
    require(digest_file(Path(__file__).resolve()) == gate['harness_files'][HELPER], 'helper_source_hash')
    policy = gate['import_barrier']
    fields(policy, ('schema_version', 'source_runtime', 'driver', 'source_sha256', 'hold_seconds', 'witness_seconds', 'lock_name', 'wait_query', 'wait_state', 'driver_init_sql'))
    require(policy['schema_version'] == 1 and policy['hold_seconds'] == HOLD_SECONDS and policy['witness_seconds'] == WITNESS_SECONDS
            and policy['lock_name'] == LOCK and policy['wait_query'] == WAIT_QUERY and policy['wait_state'] == WAIT_STATE
            and policy['driver_init_sql'] == ['SET NAMES utf8mb4'], 'barrier_policy_changed')
    require(re.fullmatch('[0-9a-f]{64}', policy['source_sha256']), 'source_hash')
    expiry = dt.datetime.fromisoformat(gate['valid_until'].replace('Z', '+00:00'))
    require(expiry.tzinfo is not None and expiry.timestamp() - time.time() >= 25 and gate.get('quiet_window_reference'), 'gate_expiry')
    end = dt.datetime.fromisoformat(args.deadline_utc.replace('Z', '+00:00'))
    require(end.tzinfo is not None and 20 <= end.timestamp() - time.time() <= 35 and end <= expiry, 'controller_deadline')
    deadline = time.monotonic() + end.timestamp() - time.time()
    fixture = directory(args.fixture_root)
    psutil, driver = source_runtime(policy['source_runtime'], policy['driver'], fixture / 'barrier-bytecode')
    require(not Path(sys.prefix).is_relative_to(fixture), 'fixture_runtime_forbidden')
    pipe = Pipe(reader, writer, deadline)
    barrier = None
    try:
        command = pipe.receive(); fields(command, ('op', 'sequence', 'nonce', 'controller', 'binding'))
        controller = command['controller']; fields(controller, ('pid', 'created', 'executable'))
        require(command['op'] == 'bind' and controller['pid'] == os.getppid(), 'controller_identity')
        parent = psutil.Process(controller['pid'])
        require(parent.create_time() == controller['created'] and str(Path(parent.exe()).resolve()) == controller['executable']
                and parent.uids().real == os.getuid() and parent.status() != psutil.STATUS_ZOMBIE, 'controller_identity')
        require(os.getcwd() == str(fixture) and os.environ.get('HOME') == str(fixture / 'home'), 'helper_isolation')
        def parent_still_owned():
            current = psutil.Process(controller['pid'])
            require(os.getppid() == controller['pid'] and current.create_time() == controller['created']
                    and str(Path(current.exe()).resolve()) == controller['executable'] and current.uids().real == os.getuid()
                    and current.status() != psutil.STATUS_ZOMBIE, 'controller_identity_changed')
        world = World(fixture, args.project_root, args.project_uuid, command['binding'], gate, psutil, parent.pid)
        barrier = Barrier(world, driver, deadline=deadline); held = barrier.acquire(); pipe.deadline = barrier.deadline
        me = psutil.Process()
        helper = dict(pid=me.pid, created=me.create_time(), parent=me.ppid(), uid=os.getuid(), executable=policy['source_runtime']['python_realpath'],
                      python_version=sys.version.split()[0], psutil_version=psutil.__version__, driver_version=driver.VERSION_STRING)
        pipe.send('held', helper=helper, hold=held)
        command = pipe.receive(); fields(command, ('op', 'sequence', 'nonce', 'job'))
        parent_still_owned()
        require(command['op'] == 'witness', 'witness_order')
        proof = barrier.witness(command['job']); pipe.send('witnessed', witness=proof)
        command = pipe.receive(); fields(command, ('op', 'sequence', 'nonce'))
        parent_still_owned()
        require(command['op'] == 'release', 'release_order')
        result = barrier.release('commanded')
        require(result['lock_release_confirmed'] and result['connection_closed'] and not result['deadline_expired'], 'release_unconfirmed')
        pipe.send('released', release=result); return 0
    except Exception as error:
        release = barrier.release('failure') if barrier else {'lock_release_confirmed': True, 'connection_closed': True,
            'reason': 'not-acquired', 'deadline_expired': False, 'acquisition_attempted': False, 'release_elapsed_seconds': None}
        pipe.send('failed', code=str(error) if isinstance(error, Refused) else 'barrier_observation_unconfirmed', release=release,
                  child=barrier.world.last_child if barrier else None)
        return 1
    finally:
        if barrier: barrier.release('finalization')
        pipe.selector.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('operation', choices=['hold-import-advisory-lock'])
    for name in ('gate', 'fixture-root', 'project-root'):
        parser.add_argument('--'+name, type=Path, required=True)
    parser.add_argument('--project-uuid', required=True)
    parser.add_argument('--deadline-utc', required=True)
    args = parser.parse_args()
    try: return execute(args, sys.stdin.buffer, sys.stdout.buffer)
    except Exception:
        print('{"version":1,"state":"admission-failed"}')
        return 1


if __name__ == '__main__':
    raise SystemExit(main())

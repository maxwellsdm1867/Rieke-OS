"""No-signal source controls: SQL/process doubles only, no MySQL or app launch."""
import ast
from contextlib import contextmanager
import datetime as dt
import fcntl
import io
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import uuid

from tools import organization_import_barrier as control


ROOT = Path(__file__).resolve().parents[2]
SUPERVISOR_CONTRACT = r"""
const fs=require('node:fs'),path=require('node:path'),{compileFunction}=require('node:vm');
const {EventEmitter}=require('node:events');
const filename=process.argv[1],fixture=process.argv[2];
// Execute the real start() with in-memory filesystem/network/process surfaces.
// No listener, application, database or interpreter is started by this driver.
const files={mkdir:async()=>{},rename:async()=>{},rm:async()=>{},
  open:async()=>({writeFile:async()=>{},sync:async()=>{},close:async()=>{}})};
const net={createServer:()=>({once(){return this;},listen(_port,_host,ready){ready();return this;},
  address:()=>({port:39999}),close:ready=>ready()})};
const load=name=>name==='node:fs/promises'?files:name==='node:net'?net:require(name);
const moduleValue={exports:{}};
const parent={env:{HOME:fixture+'/home',TMPDIR:fixture+'/tmp',RIEKE_PREFERENCES_DIR:'/foreign-parent-override'}};
compileFunction(fs.readFileSync(filename,'utf8'),['require','module','process'])(load,moduleValue,parent);
const {ServiceSupervisor}=moduleValue.exports;
const bundle=fixture+'/home/Disco.app',resources=bundle+'/Contents/Resources';
const executable=resources+'/runtime/python/bin/python3.11';
const child=new EventEmitter();child.pid=44;child.stdout=new EventEmitter();child.stdout.resume=()=>{};
let observed;
const supervisor=new ServiceSupervisor({resourcesPath:resources,userData:fixture+'/home/state',appVersion:'0.2.17',
  spawnProcess:(binary,args,options)=>{
    const environment={};
    for(const key of ['HOME','RIEKE_PREFERENCES_DIR','PYTHONDONTWRITEBYTECODE'])
      if(Object.hasOwn(options.env,key))environment[key]=options.env[key];
    observed={argv:[binary,...args],environment};
    queueMicrotask(()=>child.stdout.emit('data',Buffer.from('RIEKE_DESKTOP_BOUND='+JSON.stringify({pid:child.pid,
      session_id:supervisor.sessionId,port:39999,application_version:'0.2.17',source_commit:'owned-source'})+'\n')));
    return child;
  },request:async()=>({ok:true,json:async()=>({...supervisor.expectedHealth(),ready:true})})});
supervisor.loadManifest=async()=>{supervisor.executable=executable;
  supervisor.entry=resources+'/runtime/application/python/workspace_desktop.py';
  supervisor.manifest={source_commit:'owned-source'};};
supervisor.reconcilePrevious=async()=>{};
supervisor.start().then(()=>console.log(JSON.stringify({...observed,session_id:supervisor.sessionId})))
  .catch(error=>{console.error(error.message);process.exitCode=1;});
"""


class ProductionAdmissionTests(unittest.TestCase):
    """Admission examples come from the actual root/monitor constructors."""
    @classmethod
    def setUpClass(cls):
        result = subprocess.run(['node', '-e', SUPERVISOR_CONTRACT, str(ROOT / 'desktop/supervisor.cjs'), '/owned'],
                                check=True, capture_output=True, text=True, timeout=5)
        cls.root_contract = json.loads(result.stdout)

    def setUp(self):
        self.world = control.World.__new__(control.World)
        self.world.fixture = Path('/owned'); self.world.bundle = Path('/owned/home/Disco.app')
        self.world.user_data = Path('/owned/home/state'); self.world.project = Path('/owned/home/projects/synthetic-project')
        self.executable = str(self.world.bundle / 'Contents/Resources/runtime/python/bin/python3.11')
        self.world.binding = {'session_id': self.root_contract['session_id'],
            **{role: {'pid': pid, 'created': 12, 'executable': self.executable, 'port': port}
               for role, pid, port in [('root', 44, 39999), ('monitor', 45, 39998)]}}
        self.processes = {}
        for role, parent in [('root', 22), ('monitor', 44)]:
            record = self.world.binding[role]; process = Mock()
            process.status.return_value = 'running'; process.uids.return_value = SimpleNamespace(real=os.getuid())
            process.create_time.return_value = 12; process.exe.return_value = self.executable; process.ppid.return_value = parent
            process.environ.return_value = dict(self.root_contract['environment'])
            process.net_connections.return_value = [SimpleNamespace(status='LISTEN',
                laddr=SimpleNamespace(ip='127.0.0.1', port=record['port']))]
            self.processes[record['pid']] = process
        self.world.psutil = SimpleNamespace(Process=lambda pid: self.processes[pid], STATUS_ZOMBIE='zombie', CONN_LISTEN='LISTEN')
        self.processes[44].cmdline.return_value = list(self.root_contract['argv'])
        self.processes[45].cmdline.return_value = self.monitor_command()

    def monitor_command(self):
        # Evaluate only the production command expression and ready-fd append.
        # The actual DesktopServices.open method and its Popen are never run.
        source = ROOT / 'python/workspace_desktop.py'
        tree = ast.parse(source.read_text())
        owner = next(node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == 'DesktopServices')
        method = next(node for node in owner.body if isinstance(node, ast.FunctionDef) and node.name == 'open')
        assignments = [node for node in ast.walk(method) if isinstance(node, ast.Assign)
                       and any(isinstance(target, ast.Name) and target.id == 'command' for target in node.targets)]
        self.assertEqual(len(assignments), 1)
        appends = [node for node in ast.walk(method) if isinstance(node, ast.Expr) and isinstance(node.value, ast.Call)
                   and isinstance(node.value.func, ast.Attribute) and isinstance(node.value.func.value, ast.Name)
                   and node.value.func.value.id == 'command' and node.value.func.attr == 'extend']
        self.assertEqual(len(appends), 1)
        popen = [node for node in ast.walk(method) if isinstance(node, ast.Call)
                 and isinstance(node.func, ast.Attribute) and isinstance(node.func.value, ast.Name)
                 and node.func.value.id == 'subprocess' and node.func.attr == 'Popen']
        self.assertEqual(len(popen), 1)
        self.assertNotIn('env', [item.arg for item in popen[0].keywords], 'Monitor inherits the actual curated root environment')
        runtime = self.world.bundle / 'Contents/Resources/runtime'
        namespace = {'__file__': str(runtime / 'application/python/workspace_desktop.py'),
            ('sys', 'executable'): self.executable,
            ('self', 'resources'): self.world.bundle / 'Contents/Resources',
            ('self', 'manifest'): runtime / 'runtime-manifest.json',
            ('self', 'user_state'): self.world.user_data / 'backend',
            ('self', 'session_id'): self.world.binding['session_id'],
            'port': 39998, 'directory': self.world.project, 'ready_fd': 9}
        def value(node):
            if isinstance(node, ast.Constant) and isinstance(node.value, str): return node.value
            if isinstance(node, ast.List): return [value(item) for item in node.elts]
            if isinstance(node, ast.Name): return namespace[node.id]
            if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name):
                return namespace[(node.value.id, node.attr)]
            if isinstance(node, ast.Call) and not node.keywords:
                if isinstance(node.func, ast.Name) and len(node.args) == 1:
                    if node.func.id == 'str': return str(value(node.args[0]))
                    if node.func.id == 'Path': return Path(value(node.args[0]))
                if isinstance(node.func, ast.Attribute) and node.func.attr == 'resolve' and not node.args:
                    item = value(node.func.value)
                    self.assertIsInstance(item, Path)
                    return item.resolve()
            self.fail('Unreviewed production command expression: ' + ast.dump(node))
        command = value(assignments[0].value)
        self.assertEqual(len(appends[0].value.args), 1)
        command.extend(value(appends[0].value.args[0]))
        return command

    def test_actual_root_and_monitor_commands_and_curated_environment_are_admitted(self):
        self.assertNotIn('RIEKE_PREFERENCES_DIR', self.root_contract['environment'])
        self.assertEqual(self.root_contract['environment']['PYTHONDONTWRITEBYTECODE'], '1')
        for role, parent in [('root', 22), ('monitor', 44)]:
            self.assertIs(self.world.service(role, parent), self.processes[self.world.binding[role]['pid']])

    def test_role_specific_prefix_and_closed_options_reject_wrong_commands(self):
        for role, parent in [('root', 22), ('monitor', 44)]:
            process = self.processes[self.world.binding[role]['pid']]; original = list(process.cmdline.return_value)
            script_index = 2 if role == 'root' else 1
            wrong_script = list(original); wrong_script[script_index] = '/foreign/workspace_desktop.py'
            wrong_executable = list(original); wrong_executable[0] = '/foreign/python'
            changes = [wrong_script, wrong_executable, original + ['--extra', 'unapproved'], original + ['--port', '39999'],
                       original + ['--host', '0.0.0.0']]
            for option in ['--resources', '--manifest', '--user-state', '--session-id', '--port']:
                changed = list(original); changed[changed.index(option) + 1] = 'foreign-value'
                changes.append(changed)
            if role == 'root':
                wrong_host = list(original); wrong_host[wrong_host.index('--host') + 1] = '0.0.0.0'
                missing_host = list(original); index = missing_host.index('--host'); del missing_host[index:index + 2]
                changes += [original[:1] + original[2:], wrong_host, missing_host, original + ['--ready-fd', '9']]
            else:
                changes += [original[:1] + ['-B'] + original[1:], original[:-2], original[:-1] + ['2'], original[:-1] + ['not-an-fd']]
            for command in changes:
                with self.subTest(role=role, command=command):
                    process.cmdline.return_value = command
                    with self.assertRaises(control.Refused): self.world.service(role, parent)
            process.cmdline.return_value = original

    def test_effective_preferences_use_only_the_inspected_process_environment(self):
        process = self.processes[44]; record = self.world.binding['root']
        # A controller environment is deliberately foreign; it cannot supply the default.
        with patch.dict(os.environ, {'HOME': '/foreign-controller', 'RIEKE_PREFERENCES_DIR': '/foreign-controller/prefs'}):
            self.assertIs(self.world.process(record, 22), process)
            process.environ.return_value = {'HOME': '/owned/home', 'RIEKE_PREFERENCES_DIR': '/owned/home/.rieke-os'}
            self.assertIs(self.world.process(record, 22), process)
            for environment in [{'HOME': '/foreign'}, {}, {'RIEKE_PREFERENCES_DIR': '/owned/home/.rieke-os'},
                *[{'HOME': '/owned/home', 'RIEKE_PREFERENCES_DIR': value} for value in ['', None, '.rieke-os', '/foreign', '/owned/home/.rieke-os/../foreign']]]:
                process.environ.return_value = environment
                with self.subTest(environment=environment), self.assertRaises(control.Refused): self.world.process(record, 22)

    def test_unavailable_or_foreign_process_metadata_never_uses_a_fallback(self):
        process = self.processes[44]; record = self.world.binding['root']
        for method in ['environ', 'cmdline', 'net_connections', 'uids', 'create_time', 'ppid', 'exe']:
            target = getattr(process, method); target.side_effect = PermissionError('metadata unavailable')
            with self.subTest(method=method), self.assertRaises(PermissionError): self.world.service('root', 22)
            target.side_effect = None
        process.uids.return_value = SimpleNamespace(real=os.getuid() + 1)
        with self.assertRaises(control.Refused): self.world.process(record, 22)


class Cursor:
    def __init__(self, connection): self.connection = connection
    def __enter__(self): return self
    def __exit__(self, *_): pass
    def execute(self, query, params):
        self.connection.queries.append((query, params))
        self.rows = self.connection.results[query]
        if isinstance(self.rows, Exception): raise self.rows
    def fetchmany(self, count): return self.rows[:count]


class Connection:
    def __init__(self):
        self._sock = Mock()
        self._sock.getpeername.return_value = ('127.0.0.1', 39999)
        self._sock.getsockname.return_value = ('127.0.0.1', 40000)
        self.results = {
            control.SQL['server']: (('/owned/project/database/mysql/', 39999, '/owned/mysql.sock', 7),),
            control.SQL['acquire']: ((1,),), control.SQL['owner']: ((7,),), control.SQL['release']: ((1,),),
            control.SQL['wait']: ((8, '127.0.0.1:40001', 'root', 'Query', 'User lock', control.WAIT_QUERY),),
        }
        self.queries = []
    def cursor(self): return Cursor(self)
    def thread_id(self): return 7
    def close(self): self._sock = None


class BarrierTests(unittest.TestCase):
    def make(self):
        connection = Connection()
        driver = SimpleNamespace(connect=Mock(return_value=connection))
        identity = {'pid': 44, 'created': 12, 'kernel_created': 10, 'executable_path_sha256': 'a'*64}
        world = SimpleNamespace(project=Path('/owned/project'), runtime={'port': 39999, 'socket': '/owned/mysql.sock', 'pid': 33},
            descriptor={'instance_uuid': 'instance'}, binding={'session_id': 'session'}, uuid='project',
            identities=Mock(return_value=(SimpleNamespace(pid=22), SimpleNamespace(pid=33))),
            credentials=Mock(return_value='private-password-never-output'),
            child=Mock(return_value=(SimpleNamespace(pid=44), identity, ('127.0.0.1', 40001, '127.0.0.1', 39999))),
            lease_witness=Mock(return_value={'child_kernel_lock_ownership_proven': False}))
        barrier = control.Barrier(world, driver, deadline=time.monotonic()+35)
        self.addCleanup(barrier.release, 'failure')
        return barrier, connection, driver, world

    def test_causal_lock_wait_release_uses_only_fixed_allowlist(self):
        barrier, connection, driver, world = self.make()
        held = barrier.acquire()
        self.assertEqual(held['connection_id'], 7)
        self.assertEqual(connection.queries[:3], [(control.SQL[key], None) for key in ('server','acquire','owner')])
        args = driver.connect.call_args.kwargs
        self.assertEqual({key: args[key] for key in ('database','autocommit','sql_mode','init_command','read_default_file')},
                         dict.fromkeys(('database','autocommit','sql_mode','init_command','read_default_file')))
        self.assertEqual(args['charset'], 'utf8mb4')
        self.assertFalse(args['local_infile'])
        witness = barrier.witness({'job_uuid':'job','source_sha256':'source'})
        self.assertEqual(witness['child_connection_id'], 8)
        self.assertFalse(witness['lease']['child_kernel_lock_ownership_proven'])
        self.assertGreaterEqual(world.child.call_count, 2)
        self.assertIn((control.SQL['wait'], ('127.0.0.1:40001',)), connection.queries)
        released = barrier.release('commanded')
        self.assertTrue(released['lock_release_confirmed'])
        self.assertTrue(released['connection_closed'])
        self.assertLess(released['release_elapsed_seconds'], 20)
        with self.assertRaises(control.Refused): barrier.acquire()
        self.assertEqual(driver.connect.call_count, 1)

    def test_foreign_server_endpoint_or_connection_never_acknowledges_hold(self):
        for replacement in [('/foreign',39999,'/owned/mysql.sock',7),
                            ('/owned/project/database/mysql/',39998,'/owned/mysql.sock',7),
                            ('/owned/project/database/mysql/',39999,'/foreign',7),
                            ('/owned/project/database/mysql/',39999,'/owned/mysql.sock',8)]:
            with self.subTest(replacement=replacement):
                barrier, connection, _, _ = self.make()
                connection.results[control.SQL['server']] = (replacement,)
                with self.assertRaises(control.Refused): barrier.acquire()
                self.assertNotIn((control.SQL['acquire'],None),connection.queries)
        barrier, connection, _, _ = self.make()
        connection._sock.getpeername.return_value=('127.0.0.2',39999)
        with self.assertRaises(control.Refused): barrier.acquire()
        self.assertEqual(connection.queries, [])

    def test_ownership_and_wrong_query_state_identity_are_refused(self):
        changes = [{0:7}, {1:'localhost:40001'}, {2:'foreign'}, {3:'Sleep'}, {4:'Waiting for user lock'},
                   {5:"SELECT GET_LOCK('wrong',30)"}]
        for change in changes:
            with self.subTest(change=change):
                barrier, connection, _, _ = self.make(); barrier.acquire()
                row=list(connection.results[control.SQL['wait']][0])
                for index,value in change.items(): row[index]=value
                connection.results[control.SQL['wait']] = (tuple(row),)
                with self.assertRaises(control.Refused): barrier.witness({'job_uuid':'job','source_sha256':'source'})
                self.assertFalse(barrier.witnessed)
                barrier.release('failure')
        barrier, connection, _, _ = self.make(); barrier.acquire()
        connection.results[control.SQL['owner']] = ((99,),)
        with self.assertRaises(control.Refused): barrier.witness({'job_uuid':'job','source_sha256':'source'})

    def test_duplicate_rows_and_changed_child_cannot_be_a_witness(self):
        barrier, connection, _, _ = self.make(); barrier.acquire()
        connection.results[control.SQL['wait']] *= 2
        with self.assertRaises(control.Refused): barrier.witness({'job_uuid':'job','source_sha256':'source'})
        barrier, _, _, world = self.make(); barrier.acquire()
        original=world.child.return_value
        world.child.side_effect=[original,(original[0],{**original[1],'created':13},original[2])]
        with self.assertRaises(control.Refused): barrier.witness({'job_uuid':'job','source_sha256':'source'})

    def test_failure_closes_only_owned_connection_and_never_fakes_release(self):
        for result in [((0,),),((None,),),OSError('lost connection')]:
            with self.subTest(result=repr(result)):
                barrier, connection, _, _=self.make();barrier.acquire()
                connection.results[control.SQL['release']]=result
                release=barrier.release('failure')
                self.assertFalse(release['lock_release_confirmed']);self.assertTrue(release['connection_closed'])
                self.assertIsNone(release['release_elapsed_seconds'])

    def test_cutoff_and_watchdog_fail_closed_with_no_signal(self):
        barrier, connection, _, _=self.make();barrier.acquire()
        barrier.started=time.monotonic()-10.1
        with self.assertRaises(control.Refused): barrier.witness({'job_uuid':'job','source_sha256':'source'})
        own_socket=connection._sock
        barrier.timer_stop.set();barrier.timer.join(timeout=1)
        barrier.timer_stop=Mock();barrier.timer_stop.wait.return_value=False
        barrier._deadline_close()
        own_socket.shutdown.assert_called_once_with(socket.SHUT_RDWR);own_socket.close.assert_called_once_with()
        self.assertTrue(barrier.expired)
        self.assertFalse(barrier.release('failure')['lock_release_confirmed'])

    def test_unadmitted_sql_and_endpoint_parameters_never_reach_driver(self):
        barrier, connection, _, _=self.make();barrier.acquire();count=len(connection.queries)
        for role,params in [('KILL',None),('server',('x',)),('wait',('localhost:123',)),('wait',('127.0.0.1:1 OR 1',))]:
            with self.assertRaises(control.Refused):barrier.query(role,params)
        self.assertEqual(len(connection.queries),count)

    def test_authentication_failure_is_not_retried_or_replaced(self):
        barrier, connection, driver, _=self.make();driver.connect.side_effect=RuntimeError('missing cryptography')
        with self.assertRaises(RuntimeError):barrier.acquire()
        self.assertEqual(driver.connect.call_count,1);self.assertEqual(connection.queries,[])
        with self.assertRaises(control.Refused):barrier.acquire()

    def test_process_birth_parent_executable_and_home_must_all_match(self):
        world=control.World.__new__(control.World);world.fixture=Path('/owned');world.bundle=Path('/owned/home/Disco.app')
        process=Mock();process.status.return_value='running';process.uids.return_value=SimpleNamespace(real=os.getuid())
        process.create_time.return_value=12;process.exe.return_value='/owned/home/Disco.app/python';process.ppid.return_value=22
        process.environ.return_value={'HOME':'/owned/home','RIEKE_PREFERENCES_DIR':'/owned/home/.rieke-os'}
        world.psutil=SimpleNamespace(Process=Mock(return_value=process),STATUS_ZOMBIE='zombie')
        record={'pid':44,'created':12,'executable':'/owned/home/Disco.app/python'}
        self.assertIs(world.process(record,22),process)
        for method,value in [('create_time',13),('exe','/foreign/python'),('ppid',23),('status','zombie'),
                             ('environ',{'HOME':'/foreign','RIEKE_PREFERENCES_DIR':'/owned/home/.rieke-os'})]:
            with self.subTest(method=method):
                original=getattr(process,method).return_value;getattr(process,method).return_value=value
                with self.assertRaises(control.Refused):world.process(record,22)
                getattr(process,method).return_value=original

    def test_json_and_private_credentials_reject_ambiguous_or_exposed_inputs(self):
        for raw in [b'{"a":1,"a":2}',b'{"x":1e999}',b'{"x":NaN}',b'\xff']:
            with self.assertRaises((control.Refused,ValueError)):control.decode(raw)
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder).resolve();credential=root/'credential';credential.write_text('private');credential.chmod(0o644)
            with self.assertRaises(control.Refused):control.file_bytes(credential,private=True)
            credential.chmod(0o600);self.assertEqual(control.file_bytes(credential,private=True),b'private')
            linked=root/'linked';linked.symlink_to(credential)
            with self.assertRaises(control.Refused):control.file_bytes(linked,private=True)

    def test_file_refusals_keep_only_class_and_predicate(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder=Path(tmp).resolve()/'progress'
            folder.mkdir()
            target=folder/'sensitive-name.json'
            with self.assertRaisesRegex(control.Refused, '^file_progress_missing$'):
                control.file_bytes(target)
            target.write_bytes(b'')
            with self.assertRaisesRegex(control.Refused, '^file_progress_empty$'):
                control.file_bytes(target)
            target.write_bytes(b'secret')
            with self.assertRaisesRegex(control.Refused, '^file_progress_oversized$'):
                control.file_bytes(target, 2)
            with patch.object(control.os, 'getuid', return_value=-1), self.assertRaisesRegex(control.Refused, '^file_progress_uid$'):
                control.file_bytes(target)
            alias=folder/'project.json'
            os.link(target,alias)
            with self.assertRaisesRegex(control.Refused, '^file_project_links$'):
                control.file_bytes(alias)
            alias.unlink()
            real_open=os.open
            def unlink_after_open(path, flags):
                fd=real_open(path, flags)
                target.unlink()
                return fd
            with patch.object(control.os,'open',unlink_after_open), self.assertRaisesRegex(control.Refused, '^file_progress_unlinked$'):
                control.file_bytes(target)

    def test_pipe_replay_nonce_and_eof_are_failures(self):
        reader,writer=os.pipe()
        with os.fdopen(reader,'rb') as incoming,os.fdopen(writer,'wb') as outgoing:
            pipe=control.Pipe(incoming,io.BytesIO(),time.monotonic()+1)
            self.addCleanup(pipe.selector.close)
            command={'op':'bind','sequence':1,'nonce':'a'*64}
            outgoing.write((json.dumps(command)+'\n'+json.dumps(command)+'\n').encode());outgoing.flush()
            self.assertEqual(pipe.receive()['sequence'],1)
            with self.assertRaises(control.Refused):pipe.receive()


class WorldWitnessTests(unittest.TestCase):
    """Real World methods over owned plain files and recorded process/SQL facts.

    The source named synthetic.h5 contains inert text, not a scientific fixture.
    A bound-but-never-listening Unix socket supplies an owned socket inode only.
    No application, importer, MySQL server or host process observer runs.
    """
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='disco-barrier-world-')
        self.addCleanup(temporary.cleanup)
        self.fixture = Path(temporary.name).resolve()
        self.project = self.fixture / 'home/projects/synthetic-project'
        self.bundle = self.fixture / 'home/Disco.app'; self.user_data = self.fixture / 'home/state'
        self.runtime = self.bundle / 'Contents/Resources/runtime'
        for directory in [self.project / 'database/mysql', self.user_data / 'backend',
                          self.runtime / 'application/python', self.runtime / 'python/bin', self.runtime / 'mysql/bin',
                          self.project / 'logs/app-jobs/progress']:
            directory.mkdir(parents=True, exist_ok=True)
        self.executable = str(self.runtime / 'python/bin/python3.11')
        self.project_uuid, self.instance_uuid, self.job_uuid, self.owner_run_id = [str(uuid.uuid4()) for _ in range(4)]
        self.source_bytes = b'inert source-control bytes; never parsed as H5'
        self.source_sha256 = control.sha(self.source_bytes)
        self.source = self.project.parent / 'recordings' / self.source_sha256 / 'synthetic.h5'
        self.source.parent.mkdir(parents=True); self.source.write_bytes(self.source_bytes)
        self.lease = self.project / '.app-state-session.lock'; self.lease.write_bytes(b'')
        self.lease.chmod(0o600); self.lease_owner = self.lease.open('r+b')
        self.addCleanup(self.lease_owner.close)
        fcntl.flock(self.lease_owner, fcntl.LOCK_EX | fcntl.LOCK_NB)
        token = control.sha((str(self.project) + self.instance_uuid).encode())[:24]
        self.socket_dir = Path('/tmp') / ('rieke-mysql-' + str(os.getuid()) + '-' + token)
        self.socket_dir.mkdir(mode=0o700); self.addCleanup(self.socket_dir.rmdir)
        self.socket_path = self.socket_dir / 'mysql.sock'
        with socket.socket(socket.AF_UNIX) as inode:
            inode.bind(str(self.socket_path))  # never listen/connect; normal descriptor close
        self.addCleanup(self.socket_path.unlink)

        root_contract = json.loads(subprocess.run(['node', '-e', SUPERVISOR_CONTRACT,
            str(ROOT / 'desktop/supervisor.cjs'), str(self.fixture)], check=True, capture_output=True, text=True).stdout)
        self.controller = 9000
        self.binding = {'bundle': str(self.bundle), 'user_data': str(self.user_data), 'session_id': root_contract['session_id'],
            'app': {'pid': 9001, 'created': 10., 'executable': str(self.bundle / 'Contents/MacOS/Disco')},
            'root': {'pid': 9002, 'created': 11., 'executable': self.executable, 'port': 39999},
            'monitor': {'pid': 9003, 'created': 12., 'executable': self.executable, 'port': 39998},
            'database': {'pid': 9004, 'created': 13., 'executable': str(self.runtime / 'mysql/bin/mysqld'), 'port': 39997}}
        self.child_record = {'pid': 9005, 'created': 14., 'executable': self.executable}
        self.processes = {}
        for role, parent in [('app', 9000), ('root', 9001), ('monitor', 9002), ('database', 9003), ('child', 9003)]:
            record = self.child_record if role == 'child' else self.binding[role]
            process = Mock(); process.pid = record['pid']
            process.status.return_value = 'running'; process.uids.return_value = SimpleNamespace(real=os.getuid())
            process.create_time.return_value = record['created']; process.exe.return_value = record['executable']
            process._proc.create_time.return_value = record['created'] - 2
            process.ppid.return_value = parent; process.environ.return_value = dict(root_contract['environment'])
            process.net_connections.return_value = [] if 'port' not in record else [self.listener(record['port'])]
            process.open_files.return_value = [SimpleNamespace(path=str(self.lease), fd=self.lease_owner.fileno())]
            self.processes[record['pid']] = process
        self.psutil = SimpleNamespace(Process=lambda pid: self.processes[pid], STATUS_ZOMBIE='zombie',
                                      CONN_LISTEN='LISTEN', CONN_ESTABLISHED='ESTABLISHED')
        self.processes[9002].cmdline.return_value = root_contract['argv']
        # Reuse the real monitor constructor expression reader, not World methods.
        self.world = SimpleNamespace(bundle=self.bundle, user_data=self.user_data, project=self.project, binding=self.binding)
        self.processes[9003].cmdline.return_value = ProductionAdmissionTests.monitor_command(self)
        database_args = [self.binding['database']['executable'], '--no-defaults', '--bind-address=127.0.0.1',
            '--mysqlx=OFF', '--skip-name-resolve', '--datadir=' + str(self.project / 'database/mysql'),
            '--port=39997', '--socket=' + str(self.socket_path)]
        self.processes[9004].cmdline.return_value = database_args
        self.descriptor = dict(version=1, kind='native-mysql', project_uuid=self.project_uuid, instance_uuid=self.instance_uuid,
            storage_ref='database/mysql', runtime_ref='database/native-runtime.json', credentials_ref='database/native-credentials.json')
        self.gate = {'candidate_commit': '892a0b2f9dc5576ffc7c526bad18ec90819eabde',
                     'import_barrier': {'source_sha256': self.source_sha256}}
        self.write(self.project / 'project.json', dict(format='recording-project', version=1, project_uuid=self.project_uuid))
        self.write(self.project / 'database/service.json', self.descriptor)
        self.write(self.project / 'database/native-runtime.json', dict(version=1, bootstrap=False, project_uuid=self.project_uuid,
            instance_uuid=self.instance_uuid, project_path=str(self.project), pid=9004,
            process_created=control.kernel_birth(self.processes[9004]), executable=self.binding['database']['executable'],
            argv=database_args, port=39997, socket=str(self.socket_path)))
        self.write(self.project / 'database/native-owner.json', dict(project_uuid=self.project_uuid, instance_uuid=self.instance_uuid, clean_shutdown=False))
        self.write(self.project / 'catalog.json', dict(project_uuid=self.project_uuid, managed_database=self.descriptor,
            connection={'credential_provider': {'kind': 'native-project', 'credentials_ref': 'database/native-credentials.json'}}))
        self.password = 'inert-private-test-password-never-used-for-network'
        self.credentials_path = self.project / 'database/native-credentials.json'
        self.write(self.credentials_path, dict(project_uuid=self.project_uuid, instance_uuid=self.instance_uuid, password=self.password))
        self.credentials_path.chmod(0o600)
        self.write(self.user_data / 'desktop-service.json', {key: self.binding['root'][key] for key in ['pid', 'port', 'executable']} |
            dict(session_id=self.binding['session_id'], source_commit=self.gate['candidate_commit'], application_version='0.2.17'))
        self.write(self.user_data / 'backend/desktop-services.json', {'services': [{key: self.binding['monitor'][key]
            for key in ['pid', 'port', 'executable']} |
            dict(project_uuid=self.project_uuid, project_path=str(self.project), session_id=self.binding['session_id'],
                 source_commit=self.gate['candidate_commit'], application_version='0.2.17', bound=True,
                 created_at=control.kernel_birth(self.processes[9003]))]})
        self.job = dict(job_uuid=self.job_uuid, owner_run_id=self.owner_run_id, source_sha256=self.source_sha256)
        self.job_path = self.project / 'logs/app-jobs' / (self.job_uuid + '.json')
        self.progress_path = self.job_path.parent / 'progress' / self.job_path.name
        self.write(self.job_path, self.job | dict(status='validating', managed_upload=True, catalog_committed=False,
            warnings=[], source=str(self.source), requires_reconciliation=False))
        self.write(self.progress_path, dict(version=1, commit_state='not_started', stage='parsing', catalog_committed=False,
            pid=9005, process_created=14., updated_at=dt.datetime.now(dt.timezone.utc).isoformat()))
        self.child_args = self.scientific_child_command()
        self.processes[9005].cmdline.return_value = list(self.child_args)
        self.processes[9005].net_connections.return_value = [self.endpoint()]
        self.world = self.make_world()

    @staticmethod
    def listener(port):
        return SimpleNamespace(status='LISTEN', laddr=SimpleNamespace(ip='127.0.0.1', port=port))

    @staticmethod
    def endpoint(local='127.0.0.1', remote='127.0.0.1', port=39997):
        return SimpleNamespace(status='ESTABLISHED', laddr=SimpleNamespace(ip=local, port=40001),
                               raddr=SimpleNamespace(ip=remote, port=port))

    def make_world(self):
        return control.World(self.fixture, self.project, self.project_uuid, self.binding, self.gate, self.psutil, self.controller)

    def scientific_child_command(self):
        # Read the actual importer command expression without loading workspace_api.
        tree = ast.parse((ROOT / 'python/workspace_api.py').read_text())
        commands = [node.value for node in ast.walk(tree) if isinstance(node, ast.Assign) and isinstance(node.value, ast.List)
            and any(isinstance(target, ast.Name) and target.id == 'command' for target in node.targets)
            and any(isinstance(item, ast.Constant) and item.value == '--expected-sha256' for item in node.value.elts)]
        self.assertEqual(len(commands), 1)
        expressions = {
            'sys.executable': self.executable,
            'str(Path(__file__).with_name("recording_workspace.py"))': str(self.runtime / 'application/python/recording_workspace.py'),
            'str(source)': str(self.source), 'str(project_dir)': str(self.project),
            'str(retinanalysis_dir)': str(self.runtime / 'parser'), 'str(progress_file)': str(self.progress_path),
            "check['source_sha256']": self.source_sha256}
        values = {ast.dump(ast.parse(expression, mode='eval').body): value for expression, value in expressions.items()}
        return [item.value if isinstance(item, ast.Constant) and isinstance(item.value, str)
                else values[ast.dump(item)] for item in commands[0].elts]

    @staticmethod
    def write(path, value):
        path.write_text(json.dumps(value))

    @contextmanager
    def changed(self, path, **updates):
        original = path.read_bytes()
        self.write(path, json.loads(original) | updates)
        try: yield
        finally: path.write_bytes(original)

    def barrier(self):
        connection = Connection()
        connection._sock.getpeername.return_value = ('127.0.0.1', 39997)
        connection.results[control.SQL['server']] = ((str(self.project / 'database/mysql'), 39997, str(self.socket_path), 7),)
        driver = SimpleNamespace(connect=Mock(return_value=connection))
        barrier = control.Barrier(self.world, driver, deadline=time.monotonic() + 35)
        self.addCleanup(barrier.release, 'failure')
        return barrier, connection

    def test_real_world_positive_identity_credentials_child_lease_and_sql_witness(self):
        monitor, database = self.world.identities()
        self.assertEqual((monitor.pid, database.pid), (9003, 9004))
        self.assertEqual(self.world.credentials(), self.password)
        child, identity, endpoint = self.world.child(self.job)
        self.assertEqual((child.pid, identity['created'], endpoint), (9005, 14., ('127.0.0.1', 40001, '127.0.0.1', 39997)))
        lease = self.world.lease_witness(child, monitor)
        self.assertTrue(lease['exclusive_probe_denied']); self.assertFalse(lease['child_kernel_lock_ownership_proven'])
        barrier, connection = self.barrier(); barrier.acquire(); witness = barrier.witness(self.job)
        self.assertEqual(witness['child'], identity); self.assertEqual(witness['child_connection_id'], 8)
        self.assertIn((control.SQL['wait'], ('127.0.0.1:40001',)), connection.queries)
        self.assertTrue(barrier.release('commanded')['lock_release_confirmed'])

    def test_wrong_project_database_instance_registry_and_source_bindings_are_refused(self):
        foreign = str(uuid.uuid4())
        cases = [(self.project / 'project.json', {'project_uuid': foreign}),
            (self.project / 'database/service.json', {'instance_uuid': foreign}),
            (self.project / 'database/native-runtime.json', {'port': 39996}),
            (self.project / 'database/native-runtime.json', {'socket': '/tmp/foreign/mysql.sock'}),
            (self.project / 'database/native-runtime.json', {'argv': ['foreign', '--datadir=/foreign']}),
            (self.project / 'database/native-owner.json', {'instance_uuid': foreign}),
            (self.project / 'catalog.json', {'project_uuid': foreign}),
            (self.user_data / 'desktop-service.json', {'source_commit': 'f' * 40}),
            (self.user_data / 'desktop-service.json', {'session_id': foreign})]
        for path, updates in cases:
            with self.subTest(path=path.name, updates=updates), self.changed(path, **updates), self.assertRaises(control.Refused):
                self.world.identities()
        with self.changed(self.project / 'database/service.json', project_uuid=foreign), self.assertRaises(control.Refused):
            self.make_world()
        with self.changed(self.project / 'database/native-runtime.json', project_uuid=foreign):
            with self.assertRaises(control.Refused): self.make_world().identities()

    def test_initial_runtime_and_actual_server_identity_cannot_name_another_database(self):
        runtime = self.project / 'database/native-runtime.json'
        for updates in [{'instance_uuid': str(uuid.uuid4())}, {'port': 39996}, {'socket': '/tmp/foreign/mysql.sock'},
                        {'project_path': '/foreign'}, {'process_created': 99.}]:
            with self.subTest(updates=updates), self.changed(runtime, **updates), self.assertRaises(control.Refused):
                self.make_world().identities()
        for row in [('/foreign', 39997, str(self.socket_path), 7),
                    (str(self.project / 'database/mysql'), 39996, str(self.socket_path), 7),
                    (str(self.project / 'database/mysql'), 39997, '/tmp/foreign/mysql.sock', 7)]:
            barrier, connection = self.barrier(); connection.results[control.SQL['server']] = (row,)
            with self.subTest(row=row), self.assertRaises(control.Refused): barrier.acquire()
            self.assertNotIn((control.SQL['acquire'], None), connection.queries)
            barrier.release('failure')

    def test_private_credentials_need_same_project_instance_and_exact_private_mode(self):
        for updates in [{'project_uuid': str(uuid.uuid4())}, {'instance_uuid': str(uuid.uuid4())}, {'password': 'short'}]:
            with self.subTest(updates=updates), self.changed(self.credentials_path, **updates), self.assertRaises(control.Refused):
                self.world.credentials()
        self.credentials_path.chmod(0o644)
        with self.assertRaises(control.Refused): self.world.credentials()
        self.credentials_path.chmod(0o600)
        with self.changed(self.project / 'project.json', project_uuid=str(uuid.uuid4())):
            with patch.object(control, 'file_bytes', wraps=control.file_bytes) as reads, self.assertRaises(control.Refused):
                self.world.credentials()
            self.assertNotIn(self.credentials_path, [call.args[0] for call in reads.call_args_list])

    def test_progress_source_command_and_age_must_prove_this_nonterminal_child(self):
        cases = [(self.job_path, {'owner_run_id': str(uuid.uuid4())}), (self.job_path, {'source': '/foreign/synthetic.h5'}),
            (self.job_path, {'source_sha256': 'f' * 64}), (self.job_path, {'catalog_committed': True}),
            (self.progress_path, {'process_created': 15.}), (self.progress_path, {'commit_state': 'committed'}),
            (self.progress_path, {'stage': 'writing_catalog'}),
            (self.progress_path, {'updated_at': (dt.datetime.now(dt.timezone.utc) - dt.timedelta(seconds=11)).isoformat()})]
        for path, updates in cases:
            with self.subTest(updates=updates), self.changed(path, **updates), self.assertRaises(control.Refused):
                self.world.child(self.job)
        self.source.write_bytes(b'changed inert source')
        with self.assertRaises(control.Refused): self.world.child(self.job)
        self.source.write_bytes(self.source_bytes)
        for option, value in [('--progress-file', '/foreign/progress.json'), ('--project-dir', '/foreign'),
                              ('--expected-sha256', 'f' * 64)]:
            command = list(self.child_args); command[command.index(option) + 1] = value
            self.processes[9005].cmdline.return_value = command
            with self.subTest(option=option), self.assertRaises(control.Refused): self.world.child(self.job)

    def test_pending_monitor_progress_or_missing_child_endpoint_is_never_a_child_witness(self):
        with self.changed(self.progress_path, pid=9003, process_created=12., stage='freezing_baselines'), self.assertRaises(control.Pending):
            self.world.child(self.job)
        self.processes[9005].net_connections.return_value = []
        with self.assertRaises(control.Pending): self.world.child(self.job)

    def test_ambiguous_foreign_tcp_or_reused_child_and_parent_identity_is_refused(self):
        child = self.processes[9005]
        for endpoints in [[self.endpoint(), self.endpoint()], [self.endpoint(local='127.0.0.2')], [self.endpoint(remote='127.0.0.2')]]:
            child.net_connections.return_value = endpoints
            with self.subTest(endpoints=endpoints), self.assertRaises(control.Refused): self.world.child(self.job)
        child.net_connections.return_value = [self.endpoint(port=39996)]
        with self.assertRaises(control.Pending): self.world.child(self.job)
        child.net_connections.return_value = [self.endpoint()]
        self.world.child(self.job)
        for method, replacement in [('create_time', 15.), ('ppid', 9999), ('exe', '/foreign/python'),
                                    ('uids', SimpleNamespace(real=os.getuid() + 1))]:
            target = getattr(child, method); original = target.return_value; target.return_value = replacement
            with self.subTest(method=method), self.assertRaises(control.Refused): self.world.child(self.job)
            target.return_value = original
        self.processes[9003].create_time.return_value = 13.
        with self.assertRaises(control.Refused): self.world.identities()

    def test_lease_descriptor_missing_foreign_or_duplicate_is_refused(self):
        for process in [self.processes[9003], self.processes[9005]]:
            for records in [[], [SimpleNamespace(path='/foreign/lease', fd=9)],
                            [SimpleNamespace(path=str(self.lease), fd=9), SimpleNamespace(path=str(self.lease), fd=10)]]:
                process.open_files.return_value = records
                with self.subTest(pid=process.pid, records=records), self.assertRaises(control.Refused):
                    self.world.lease_witness(self.processes[9005], self.processes[9003])
            process.open_files.return_value = [SimpleNamespace(path=str(self.lease), fd=self.lease_owner.fileno())]

    def test_absent_or_replaced_lease_inode_is_refused_by_real_world_checks(self):
        old = self.lease.with_name('original-lease'); self.lease.rename(old)
        with self.assertRaises(FileNotFoundError): self.world.lease_witness(self.processes[9005], self.processes[9003])
        self.lease.write_bytes(b''); self.lease.chmod(0o600)
        with self.assertRaises(control.Refused): self.world.lease_witness(self.processes[9005], self.processes[9003])
        with self.assertRaises(control.Refused): self.world.identities()

    def test_foreign_or_writable_lease_and_successful_exclusive_probe_are_refused(self):
        original_stat = Path.stat
        def foreign(path, *args, **kwargs):
            info = original_stat(path, *args, **kwargs)
            if path == self.lease:
                values = list(info); values[4] = os.getuid() + 1
                return os.stat_result(values)
            return info
        with patch.object(Path, 'stat', foreign), self.assertRaises(control.Refused): self.world.lease_stat()
        self.lease.chmod(0o666)
        with self.assertRaises(control.Refused): self.world.lease_witness(self.processes[9005], self.processes[9003])
        self.lease.chmod(0o600)
        fcntl.flock(self.lease_owner, fcntl.LOCK_UN)
        with self.assertRaisesRegex(control.Refused, 'lease_not_denied'):
            self.world.lease_witness(self.processes[9005], self.processes[9003])

    def test_lease_inode_replacement_during_the_denied_probe_is_not_a_witness(self):
        original_flock = fcntl.flock
        def replaced(fd, operation):
            try: return original_flock(fd, operation)
            except BlockingIOError:
                replacement = self.lease.with_name('replacement-lease')
                replacement.write_bytes(b''); replacement.chmod(0o600)
                os.replace(replacement, self.lease)
                raise
        with patch.object(control.fcntl, 'flock', replaced), self.assertRaisesRegex(control.Refused, 'lease_path_replaced'):
            self.world.lease_witness(self.processes[9005], self.processes[9003])

    def terminal(self, mode='good', wait=None):
        source = (ROOT / 'desktop/e2e/organization-import-barrier.cjs').read_text()
        marker = 'const TERMINAL = String.raw`'
        self.assertEqual(source.count(marker), 1)
        script, end = source.split(marker, 1)[1].split('`;', 1)
        self.assertTrue(end.startswith('\n'))
        # The production fixed script runs in an inert source-Python child.
        # Only psutil is replaced; canonical sidecar reads use our real files.
        prefix = r'''
import json,os,sys,types
records=json.loads(sys.argv[1]);mode=sys.argv.pop(7)
if mode=='publish':
    import pathlib,time
    def publish(seconds):
        assert 0<seconds<=.1
        path=pathlib.Path(sys.argv[3])/'logs/app-jobs'/(sys.argv[4]+'.json')
        job=json.loads(path.read_text())
        assert job['status']=='validating'
        job.update(status='complete',catalog_committed=True)
        path.write_text(json.dumps(job))
    time.sleep=publish
class Process:
    def __init__(self,pid):
        self.role=next(role for role in ('app','root','monitor') if records[role]['pid']==pid)
        self.record=records[self.role]
    def create_time(self):return self.record['created']+(1 if mode=='monitor-reused' and self.role=='monitor' else 0)
    def ppid(self):
        if mode=='monitor-reparented' and self.role=='monitor':return 99999
        return int(sys.argv[5]) if self.role=='app' else records['app' if self.role=='root' else 'root']['pid']
    def uids(self):return types.SimpleNamespace(real=os.getuid())
    def status(self):return 'running'
    def exe(self):return self.record['executable']
sys.modules['psutil']=types.SimpleNamespace(Process=Process,STATUS_ZOMBIE='zombie',
    pid_exists=lambda pid: mode in ('child-live','child-pid-reused'))
'''
        result = subprocess.run([sys.executable, '-I', '-B', '-c', prefix + script,
            json.dumps(self.binding), json.dumps(self.world.last_child), str(self.project), self.job_uuid,
            str(self.controller), self.source_sha256, mode,
            *([] if wait is None else [self.owner_run_id,str(wait)])], capture_output=True, text=True)
        self.assertGreaterEqual(result.returncode, 0, 'Inert terminal checker must exit normally, without signals')
        return result

    def test_failure_only_wait_requires_same_job_and_complete_publication(self):
        self.world.child(self.job)
        with self.changed(self.progress_path,stage='complete',commit_state='committed',catalog_committed=True,outcome='completed'):
            self.assertNotEqual(self.terminal(wait=5).returncode,0)
            for fields in [dict(status='failed'),dict(owner_run_id=str(uuid.uuid4())),dict(warnings=['warning']),
                           dict(source_sha256='f'*64),dict(requires_reconciliation=True)]:
                with self.changed(self.job_path,**fields):
                    self.assertNotEqual(self.terminal('publish',wait=500).returncode,0)
            result=self.terminal('publish',wait=500)
            self.assertEqual(result.returncode,0,result.stderr)
            for mode in ['child-live','child-pid-reused','monitor-reused']:
                self.assertNotEqual(self.terminal(mode,wait=500).returncode,0)
            self.assertNotEqual(self.terminal(wait=15001).returncode,0)

    def test_real_terminal_script_requires_child_absence_and_matching_committed_sidecars(self):
        self.world.child(self.job)
        with self.changed(self.job_path, status='complete', catalog_committed=True), self.changed(self.progress_path,
                stage='complete', commit_state='committed', catalog_committed=True, outcome='completed'):
            positive = self.terminal(); self.assertEqual(positive.returncode, 0, positive.stderr)
            self.assertEqual(json.loads(positive.stdout), dict(terminal_complete=True, child_absent=True,
                monitor_alive=True, lease_acquirability_required=False))
            for mode in ['child-live', 'child-pid-reused', 'monitor-reused', 'monitor-reparented']:
                with self.subTest(mode=mode): self.assertNotEqual(self.terminal(mode).returncode, 0)
            for path, updates in [(self.job_path, {'status': 'validating'}), (self.job_path, {'source_sha256': 'f' * 64}),
                (self.job_path, {'warnings': ['unexpected']}), (self.progress_path, {'pid': 9006}),
                (self.progress_path, {'process_created': 15.}), (self.progress_path, {'stage': 'parsing'}),
                (self.progress_path, {'commit_state': 'not_started'}), (self.progress_path, {'outcome': 'failed'})]:
                with self.subTest(updates=updates), self.changed(path, **updates):
                    self.assertNotEqual(self.terminal().returncode, 0)


if __name__=='__main__':unittest.main()

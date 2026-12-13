'use strict';
// Read-only process evidence. No signal, kill, stop-service or cleanup primitive.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {createHash} = require('node:crypto');
function run(file,args,options={}) {
  const {timeout=10000,maxBuffer=1024*1024,input='',...safeOptions}=options;
  return new Promise((resolve,reject)=>{
    // A fast helper such as git may exit before even a zero-byte write.
    const hasInput=input!=='';
    const child=spawn(file,args,{...safeOptions,stdio:[hasInput?'pipe':'ignore','pipe','pipe']});
    let stdout='',stderr='',bytes=0,failed=false;
    const fail=error=>{if(!failed){failed=true;clearTimeout(timer);reject(error);}};
    const timer=setTimeout(()=>fail(Error('Owned helper deadline; process not signalled, retain evidence')),timeout);
    const receive=(chunk,isError)=>{
      if(failed)return; // Continue draining streams, without storing more output.
      bytes+=chunk.length;
      if(bytes>maxBuffer)return fail(Error('Owned helper output bound; process not signalled'));
      if(isError)stderr+=chunk.toString();else stdout+=chunk.toString();
    };
    child.stdout.on('data',chunk=>receive(chunk,false));child.stderr.on('data',chunk=>receive(chunk,true));
    child.on('error',fail);
    child.on('close',code=>{
      clearTimeout(timer);if(failed)return;
      if(code!==0)return fail(Error(`Owned helper exited ${code}: ${stderr.slice(-2000)}`));
      resolve({stdout,stderr});
    });
    if(hasInput){child.stdin.on('error',fail);child.stdin.end(input);}
  });
}

const ANCHOR = String.raw`
import json, os, sys, psutil
pid, parent, executable = sys.argv[1:]
p = psutil.Process(int(pid))
assert p.ppid() == int(parent) and p.uids().real == os.getuid()
assert os.path.realpath(p.exe()) == os.path.realpath(executable)
print(json.dumps({'pid':p.pid,'created':p.create_time()}))
`;
const PROBE = String.raw`
import hashlib, json, os, re, stat, sys, time, psutil
bundle, home, preferences, root_pid, root_created, policy_json, user_data = sys.argv[1:]
root_pid, root_created = int(root_pid), float(root_created)
bundle = os.path.realpath(bundle)
policy = json.loads(policy_json)
if policy is not None:
    assert set(policy) == {'runtime_store_sha256'}
    digest = policy['runtime_store_sha256']
    assert isinstance(digest, str) and len(digest) == 64 and all(c in '0123456789abcdef' for c in digest)

def stable(process, item, executable):
    assert process.create_time() == item['create_time'], 'Process PID identity changed'
    assert process.ppid() == item['ppid'], 'Process parent changed'
    assert process.uids().real == os.getuid(), 'Process user changed'
    assert os.path.realpath(process.exe()) == executable, 'Process executable changed'

def observed_environment(process, item, executable):
    # Darwin can report KERN_PROCARGS2 EINVAL as AccessDenied as a process
    # exits. An error is never proof of exit or of inherited isolation.
    attempts = 0
    def fail(stage, error):
        detail = dict(stage=stage, pid=process.pid, created=item['create_time'],
            ppid=item['ppid'], uid=os.getuid(), executable_sha256=hashlib.sha256(executable.encode()).hexdigest(),
            error_type=type(error).__name__, attempts=attempts)
        raise RuntimeError('Owned environment observation unconfirmed: ' + json.dumps(detail, sort_keys=True)) from None
    def fresh(stage):
        try:
            current = psutil.Process(process.pid)
            assert current.pid == process.pid, 'Process PID changed'
            stable(current, item, executable)
            return current
        except psutil.ZombieProcess as error:
            fail(stage, error)
        except psutil.NoSuchProcess:
            if time.monotonic() >= deadline:
                fail('environment-deadline', denied)
            raise  # Only this fresh inspection proves the observed PID absent.
        except (psutil.AccessDenied, OSError, AssertionError, ValueError) as error:
            fail(stage, error)
    try:
        return process.environ()
    except psutil.ZombieProcess as error:
        fail('environment', error)
    except (psutil.AccessDenied, PermissionError) as error:
        denied = error
    deadline = time.monotonic() + .25
    while True:
        if time.monotonic() >= deadline:
            fail('environment-deadline', denied)
        current = fresh('identity-before-environment')
        if time.monotonic() >= deadline:
            fail('environment-deadline', denied)
        attempts += 1
        try:
            environment = current.environ()
        except psutil.ZombieProcess as error:
            fail('environment', error)
        except psutil.NoSuchProcess as error:
            # A failed environment syscall alone cannot use the vanished path.
            fresh('identity-after-unavailable-environment')
            fail('environment-unavailable', error)
        except (psutil.AccessDenied, PermissionError) as error:
            denied = error
            fresh('identity-after-denied-environment')
        else:
            fresh('identity-after-environment')
            if time.monotonic() >= deadline:
                fail('environment-deadline', denied)
            return environment
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            fail('environment-deadline', denied)
        time.sleep(min(.01, remaining))

def isolated(process, item, executable):
    env = observed_environment(process, item, executable)
    result = {key: env.get(key) for key in ('HOME', 'RIEKE_PREFERENCES_DIR')}
    assert result['HOME'] == home, 'Owned helper HOME differs'
    effective = result['RIEKE_PREFERENCES_DIR']
    if effective is None:
        effective = os.path.join(result['HOME'], '.rieke-os')
    assert effective == preferences, 'Owned helper preferences differ'
    return result

def darwin_user_temp_root():
    assert sys.platform == 'darwin', 'Chromium external singleton proof requires Darwin'
    # Darwin unistd.h defines _CS_DARWIN_USER_TEMP_DIR as 65537. CPython 3.11
    # accepts its numeric selector but does not expose the symbolic name.
    value = os.confstr(65537)
    assert value and os.path.isabs(value), 'OS per-user temp root is unavailable'
    return value

def chromium_singleton(process, item, executable, observed):
    # Chromium uses the OS per-user temporary root rather than TMPDIR on macOS.
    # Prove this one live socket from the owned profile and anchored root; this
    # is never a general admission of external sockets or scoped directories.
    expected_executable = os.path.realpath(os.path.join(bundle, 'Contents/MacOS/Disco'))
    assert process.pid == root_pid and item['create_time'] == root_created, 'Singleton socket is not the anchored root'
    assert executable == expected_executable, 'Singleton root executable differs'
    stable(process, item, executable)
    isolated(process, item, executable)
    assert user_data and os.path.realpath(user_data) == user_data and user_data.startswith(home + os.sep), 'Singleton profile escaped owned home'
    profile_stat = os.lstat(user_data)
    assert stat.S_ISDIR(profile_stat.st_mode) and profile_stat.st_uid == os.getuid(), 'Singleton profile ownership differs'
    link = os.path.join(user_data, 'SingletonSocket')
    link_stat = os.lstat(link)
    assert stat.S_ISLNK(link_stat.st_mode) and link_stat.st_uid == os.getuid(), 'Singleton profile link is not owned'
    target = os.readlink(link)
    assert os.path.isabs(target) and os.path.basename(target) == 'SingletonSocket', 'Unexpected singleton link target'
    canonical = os.path.realpath(target)
    assert os.path.isabs(observed) and os.path.realpath(observed) == canonical, 'Root socket differs from profile link'
    directory = os.path.dirname(target)
    assert re.fullmatch(r'scoped_dir[A-Za-z0-9]+', os.path.basename(directory)), 'Unexpected singleton temporary directory'
    temp_root = darwin_user_temp_root()
    assert temp_root and os.path.realpath(os.path.dirname(directory)) == os.path.realpath(temp_root), 'Singleton directory is outside OS per-user temp root'
    directory_stat, socket_stat = os.lstat(directory), os.lstat(target)
    assert stat.S_ISDIR(directory_stat.st_mode) and directory_stat.st_uid == os.getuid() and stat.S_IMODE(directory_stat.st_mode) == 0o700, 'Singleton directory is not private and owned'
    assert stat.S_ISSOCK(socket_stat.st_mode) and socket_stat.st_uid == os.getuid(), 'Singleton target is not an owned socket'
    def same_stat(left, right):
        return all(getattr(left, key) == getattr(right, key) for key in ('st_dev', 'st_ino', 'st_mode', 'st_uid', 'st_mtime_ns'))
    actual = [c.laddr for c in process.net_connections(kind='unix') if isinstance(c.laddr, str) and c.laddr]
    assert any(os.path.realpath(value) == canonical for value in actual), 'Singleton socket no longer belongs to root'
    assert os.readlink(link) == target and same_stat(os.lstat(link), link_stat), 'Singleton profile link changed'
    assert same_stat(os.lstat(directory), directory_stat) and same_stat(os.lstat(target), socket_stat), 'Singleton filesystem identity changed'
    isolated(process, item, executable)
    stable(process, item, executable)
    return {'socket': observed, 'canonical_socket': canonical, 'profile_link': link}

def maintenance_helper(process, item, executable, owned):
    # Read exact argv only after PID/UID/executable lineage checks. Never return
    # argv, the runtime script, or environment values beyond isolation paths.
    if policy is None or item['ppid'] not in owned:
        return None
    parent, parent_item, parent_executable, _ = owned[item['ppid']]
    root = psutil.Process(root_pid)
    root_item = {'create_time': root_created, 'ppid': root.ppid()}
    root_executable = os.path.realpath(os.path.join(bundle, 'Contents/MacOS/Disco'))
    stable(root, root_item, root_executable)
    stable(parent, parent_item, parent_executable)
    stable(process, item, executable)
    parent_is_root = parent.pid == root_pid and parent_item['create_time'] == root_created
    python_executable = os.path.realpath(os.path.join(bundle, 'Contents/Resources/runtime/python/bin/python3.11'))
    parent_is_store = parent_executable == python_executable and parent_item['ppid'] == root_pid
    if not parent_is_root and not parent_is_store:
        return None
    operation = None
    args = process.cmdline()
    if parent_is_root and executable == os.path.realpath('/usr/libexec/PlistBuddy'):
        plist = os.path.join(home, 'Applications/Disco.app/Contents/Info.plist')
        if args == ['/usr/libexec/PlistBuddy', '-c', 'Print :DiscoRuntimeGenerationProtocol', plist]:
            assert os.path.realpath(plist) == plist and stat.S_ISREG(os.lstat(plist).st_mode), 'Front-door plist is not canonical'
            operation = 'front-door-generation-protocol'
    elif parent_is_store:
        parent_args = parent.cmdline()
        assert (len(parent_args) == 5 and os.path.realpath(parent_args[0]) == python_executable
                and parent_args[1:4] == ['-I', '-B', '-c']
                and hashlib.sha256(parent_args[4].encode('utf-8')).hexdigest() == policy['runtime_store_sha256']), 'Unreviewed runtime-store parent'
        if executable == os.path.realpath('/usr/bin/defaults') and args == ['/usr/bin/defaults', 'export', 'com.apple.dock', '-']:
            operation = 'read-dock-references'
        elif executable == os.path.realpath('/bin/ps') and args == ['/bin/ps', '-axww', '-o', 'pid=,command=']:
            operation = 'read-generation-processes'
    if operation is None:
        return None
    isolated(root, root_item, root_executable)
    isolated(parent, parent_item, parent_executable)
    isolated(process, item, executable)
    stable(root, root_item, root_executable)
    stable(parent, parent_item, parent_executable)
    stable(process, item, executable)
    return operation

if root_pid:
    try:
        root = psutil.Process(root_pid)
        assert root.create_time() == root_created, 'Root PID identity changed'
        assert root.uids().real == os.getuid() and os.path.realpath(root.exe()).startswith(bundle + os.sep)
    except psutil.NoSuchProcess:
        pass
rows = []
for process in psutil.process_iter(['pid', 'ppid', 'create_time', 'exe']):
    try:
        item = process.info
        exe = os.path.realpath(item['exe'] or '')
        if item['pid'] != os.getpid() and exe.startswith(bundle + os.sep):
            rows.append((process, item, exe, None))
    except psutil.NoSuchProcess:
        pass
owned = {item['pid']: (process, item, exe, operation) for process, item, exe, operation in rows}
# Discover children without exporting unrelated process metadata.
changed = True
while changed:
    changed = False
    for process in psutil.process_iter(['pid', 'ppid', 'create_time', 'exe']):
        try:
            item = process.info
            if item['pid'] != os.getpid() and item['ppid'] in owned and item['pid'] not in owned:
                exe = os.path.realpath(item['exe'] or '')
                operation = None
                if not exe.startswith(bundle + os.sep):
                    operation = maintenance_helper(process, item, exe, owned)
                    assert operation is not None, 'Unexpected descendant executable or operation; environment not retained'
                row = (process, item, exe, operation)
                rows.append(row); owned[item['pid']] = row; changed = True
        except psutil.NoSuchProcess:
            pass
result = []
for process, item, exe, operation in rows:
    try:
        stable(process, item, exe)
        env = observed_environment(process, item, exe)
        isolation = {key: env.get(key) for key in ('HOME', 'RIEKE_PREFERENCES_DIR')}
        ports, sockets, listeners = [], [], []
        for connection in process.net_connections(kind='all'):
            if connection.status == psutil.CONN_LISTEN and connection.laddr:
                if isinstance(connection.laddr, str): sockets.append(connection.laddr)
                else:
                    ports.append(connection.laddr.port)
                    listeners.append({'host':connection.laddr.ip,'port':connection.laddr.port})
            elif isinstance(connection.laddr, str) and connection.laddr:
                sockets.append(connection.laddr)
        singleton_proofs = []
        for socket in sorted(set(sockets)):
            if item['pid'] == root_pid and os.path.basename(socket) == 'SingletonSocket':
                singleton_proofs.append(chromium_singleton(process, item, exe, socket))
        if operation:
            assert maintenance_helper(process, item, exe, owned) == operation, 'Helper provenance changed during observation'
        stable(process, item, exe)
        row = dict(pid=item['pid'], ppid=item['ppid'], created=item['create_time'],
            executable=exe, isolation=isolation, ports=sorted(set(ports)), listeners=listeners, sockets=sorted(set(sockets)))
        if singleton_proofs:
            row['chromium_singleton_sockets'] = singleton_proofs
        if operation:
            row['maintenance_operation'] = operation
        result.append(row)
    except psutil.NoSuchProcess:
        pass
print(json.dumps(result))
`;

const DEBUG_LISTENERS = String.raw`
import json, os, sys, psutil
pid, created, executable, encoded = sys.argv[1:]
p = psutil.Process(int(pid))
assert p.create_time() == float(created) and p.uids().real == os.getuid()
assert os.path.realpath(p.exe()) == os.path.realpath(executable)
expected = json.loads(encoded)
assert len(expected) == 2 and len({row['port'] for row in expected}) == 2
assert all(row['host'] in ('127.0.0.1','::1') and 0 < row['port'] < 65536 for row in expected)
ports = {row['port'] for row in expected}
listeners = [c for c in p.net_connections(kind='tcp') if c.status == psutil.CONN_LISTEN and c.laddr.port in ports]
assert all(c.laddr.ip in ('127.0.0.1','::1') for c in listeners), 'Debug listener is not loopback'
actual = {(c.laddr.ip,c.laddr.port) for c in listeners}
assert all((row['host'],row['port']) in actual for row in expected), 'Exact endpoint address must belong to owned root'
assert p.create_time() == float(created) and p.uids().real == os.getuid()
assert os.path.realpath(p.exe()) == os.path.realpath(executable)
print(json.dumps({'pid':p.pid,'created':p.create_time(),'listeners':expected,'loopback_only':True}))
`;
const EXIT_PROBE = String.raw`
import json, sys, psutil
records = json.load(sys.stdin)
alive = []
for row in records:
    try:
        p = psutil.Process(row['pid'])
        if p.create_time() == row['created']:
            alive.append({'pid': row['pid'], 'created': row['created']})
    except psutil.NoSuchProcess:
        pass
print(json.dumps(alive))
`;

function within(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

class OwnedProcesses {
  constructor({python, bundle, home, preferences, userData, env, maintenance=null}) {
    Object.assign(this, {python, bundle, home, preferences, userData, env, maintenance});
    if(maintenance!==null) {
      assert.deepEqual(Object.keys(maintenance),['runtime_store_sha256']);
      assert.match(maintenance.runtime_store_sha256,/^[a-f0-9]{64}$/);
    }
    this.records = new Map(); this.ports = new Set(); this.listeners=new Map(); this.sockets = new Set();
    this.verifiedExternalSockets = new Set();
    this.rootPid = 0; this.rootCreated=0; this.errors = []; this.timer = null; this.pending = null;
  }
  async capture() {
    if(this.pending)return this.pending;
    this.pending=this.captureOnce();
    try{return await this.pending;}finally{this.pending=null;}
  }
  async captureOnce() {
    const {stdout} = await run(this.python, ['-I', '-B', '-c', PROBE, this.bundle, this.home,
      this.preferences, String(this.rootPid),String(this.rootCreated),JSON.stringify(this.maintenance),this.userData||''], {env:this.env, timeout:10000, maxBuffer:4*1024*1024});
    const rows = JSON.parse(stdout);
    for (const row of rows) {
      assert.ok(row.created > 0 && Number.isInteger(row.pid));
      const helperExecutables={'front-door-generation-protocol':'/usr/libexec/PlistBuddy',
        'read-dock-references':'/usr/bin/defaults','read-generation-processes':'/bin/ps'};
      if(row.maintenance_operation) {
        assert.ok(this.maintenance&&Object.hasOwn(helperExecutables,row.maintenance_operation),'Unreviewed external helper operation');
        assert.equal(row.executable,await fs.realpath(helperExecutables[row.maintenance_operation]),'External helper executable differs');
      } else assert.ok(within(this.bundle, row.executable), 'Owned descendant executable escaped bundle');
      assert.equal(row.isolation.HOME, this.home, 'Actual owned child HOME escaped fixture');
      const effective=row.isolation.RIEKE_PREFERENCES_DIR??path.join(row.isolation.HOME,'.rieke-os');
      assert.equal(effective,this.preferences,'Actual effective child preferences escaped fixture');
      for(const proof of row.chromium_singleton_sockets||[]) {
        assert.equal(row.pid,this.rootPid);assert.equal(row.created,this.rootCreated);
        assert.equal(row.executable,await fs.realpath(path.join(this.bundle,'Contents/MacOS/Disco')));
        assert.equal(proof.profile_link,path.join(this.userData,'SingletonSocket'));
        assert.ok(row.sockets.includes(proof.socket)&&path.isAbsolute(proof.canonical_socket));
        assert.equal(path.basename(proof.canonical_socket),'SingletonSocket');
        for(const socket of [proof.socket,proof.canonical_socket]) {
          this.verifiedExternalSockets.add(socket);this.sockets.add(socket);
        }
      }
      this.records.set(`${row.pid}:${row.created}`, row);
      for (const port of row.ports) this.ports.add(port);
      for(const listener of row.listeners)this.listeners.set(JSON.stringify(listener),listener);
      for (const socket of row.sockets) if (path.isAbsolute(socket)) {
        this.sockets.add(socket);
      }
    }
    return rows;
  }
  async verifyNativeSocket(project, projectUuid) {
    // macOS native MySQL uses a short /tmp path. Prove the exact binding;
    // never allow arbitrary /tmp sockets or read database credentials.
    const read=async name=>{
      const filename=path.join(project,'database',name),stat=await fs.lstat(filename);
      assert.ok(stat.isFile()&&!stat.isSymbolicLink()&&stat.uid===process.getuid());
      return JSON.parse(await fs.readFile(filename,'utf8'));
    };
    const descriptor=await read('service.json'),runtime=await read('native-runtime.json');
    assert.equal(descriptor.project_uuid,projectUuid);assert.equal(runtime.project_uuid,projectUuid);
    assert.equal(runtime.instance_uuid,descriptor.instance_uuid);assert.equal(runtime.project_path,project);
    const token=createHash('sha256').update(project+descriptor.instance_uuid).digest('hex').slice(0,24);
    const directory=`/tmp/rieke-mysql-${process.getuid()}-${token}`;
    assert.equal(runtime.socket,path.join(directory,'mysql.sock'));
    const stat=await fs.lstat(directory);
    assert.ok(stat.isDirectory()&&!stat.isSymbolicLink()&&stat.uid===process.getuid()&&(stat.mode&0o777)===0o700);
    assert.ok([...this.records.values()].some(row=>row.pid===runtime.pid&&row.created===runtime.process_created&&row.executable===runtime.executable));
    for(const filename of [runtime.socket,path.join(await fs.realpath(directory),'mysql.sock')]) {
      this.verifiedExternalSockets.add(filename);this.sockets.add(filename);
    }
  }
  async start(pid,{timeout}={}) {
    assert.ok(Number.isFinite(timeout)&&timeout>0&&timeout<=45000,'Bounded process anchor timeout required');
    const {stdout}=await run(this.python,['-I','-B','-c',ANCHOR,String(pid),String(process.pid),path.join(this.bundle,'Contents/MacOS/Disco')],{env:this.env,timeout});
    const anchor=JSON.parse(stdout);this.rootPid=anchor.pid;this.rootCreated=anchor.created;
    this.timer = setInterval(() => {
      if(this.pending)return; // Skip overlapping samples; never queue behind probes.
      void this.capture().catch(error => {clearInterval(this.timer);this.errors.push(error.message);});
    }, 1000);
    this.timer.unref();
  }
  async verifyDebugListeners(listeners) {
    assert.equal(listeners.length,2);assert.equal(new Set(listeners.map(row=>row.port)).size,2);
    const {stdout}=await run(this.python,['-I','-B','-c',DEBUG_LISTENERS,String(this.rootPid),String(this.rootCreated),
      path.join(this.bundle,'Contents/MacOS/Disco'),JSON.stringify(listeners)],{env:this.env});
    const proof=JSON.parse(stdout);assert.equal(proof.pid,this.rootPid);assert.equal(proof.created,this.rootCreated);
    assert.equal(proof.loopback_only,true);assert.deepEqual(proof.listeners,listeners);
    for(const listener of listeners){this.ports.add(listener.port);this.listeners.set(JSON.stringify(listener),listener);}
    return proof;
  }
  async stopObservation() {clearInterval(this.timer);if(this.pending)await this.pending;}
  async assertExited() {
    await this.stopObservation();
    assert.deepEqual(this.errors, [], 'Process observation incomplete');
    // Pass only PID/creation identities as a file-free stdin payload.
    const input = JSON.stringify([...this.records.values()].map(({pid,created}) => ({pid,created})));
    const {stdout}=await run(this.python,['-I','-B','-c',EXIT_PROBE],{env:this.env,input});
    const alive=JSON.parse(stdout);
    assert.deepEqual(alive, [], 'Recorded owned processes survived normal Quit');
    this.rootPid = 0;this.rootCreated=0;
    assert.deepEqual(await this.capture(), [], 'Unrecorded bundle processes survived normal Quit');
    for (const {host,port} of this.listeners.values()) {
      assert.ok(['127.0.0.1','::1'].includes(host),'Non-loopback owned listener; cleanup unproven');
      // Connection checks are read-only and never bind a port or send a request.
      const net = require('node:net');
      const listening = await new Promise((resolve,reject) => {
        const socket = net.createConnection({host,port});
        socket.once('connect',()=>{socket.destroy();resolve(true);});
        socket.once('error',error=>{socket.destroy();if(error.code==='ECONNREFUSED')resolve(false);else reject(error);});
        socket.setTimeout(1000,()=>{socket.destroy();reject(new Error('Owned port exit check timed out'));});
      });
      assert.equal(listening,false,'Previously owned port remains listening; no cleanup claim');
    }
    for (const socket of this.sockets) {
      assert.ok(within(path.dirname(this.home),socket)||this.verifiedExternalSockets.has(socket),'Unverified external socket; cleanup unproven');
      await assert.rejects(fs.lstat(socket), {code:'ENOENT'});
    }
    return {recorded_processes:this.records.size, ports:[...this.ports], listeners:[...this.listeners.values()], sockets_removed:this.sockets.size,
      pid_creation_time_verified:true, actual_child_preferences_verified:true};
  }
  snapshot() {return [...this.records.values()];}
}
module.exports = {OwnedProcesses, within, run};

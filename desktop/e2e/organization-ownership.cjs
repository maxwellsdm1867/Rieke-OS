'use strict';
// Read-only process evidence. No signal, kill, stop-service or cleanup primitive.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {createHash, randomUUID} = require('node:crypto');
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
import errno, hashlib, json, os, re, stat, sys, time, psutil
bundle, home, preferences, root_pid, root_created, policy_json, user_data, observation_json = sys.argv[1:]
root_pid, root_created = int(root_pid), float(root_created)
bundle = os.path.realpath(bundle)
policy = json.loads(policy_json)
observation = json.loads(observation_json)
assert set(observation) == {'phase', 'session', 'singletons'}
assert observation['phase'] in ('work', 'quitting')
assert isinstance(observation['session'], str) and re.fullmatch(r'[0-9a-f-]{36}', observation['session'])
assert isinstance(observation['singletons'], list) and len(observation['singletons']) <= 8
singleton_refreshes = []
maintenance_absences = []
maintenance_budgets = {}
class MaintenanceChildAbsent(Exception): pass
if policy is not None:
    assert set(policy) == {'runtime_store_sha256'}
    digest = policy['runtime_store_sha256']
    assert isinstance(digest, str) and len(digest) == 64 and all(c in '0123456789abcdef' for c in digest)

def stable(process, item, executable):
    assert process.create_time() == item['create_time'], 'Process PID identity changed'
    assert process.ppid() == item['ppid'], 'Process parent changed'
    assert process.uids().real == os.getuid(), 'Process user changed'
    assert os.path.realpath(process.exe()) == executable, 'Process executable changed'

def observed_environment(process, item, executable, deadline=None):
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
    deadline = min(deadline, time.monotonic() + .25) if deadline is not None else time.monotonic() + .25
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

def isolated(process, item, executable, deadline=None):
    env = observed_environment(process, item, executable, deadline)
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

class SingletonLinkMissing(Exception):
    def __init__(self, observed):
        self.observed = observed

def chromium_singleton(process, item, executable, observed, deadline=None):
    # Chromium uses the OS per-user temporary root rather than TMPDIR on macOS.
    # Prove this one live socket from the owned profile and anchored root; this
    # is never a general admission of external sockets or scoped directories.
    expected_executable = os.path.realpath(os.path.join(bundle, 'Contents/MacOS/Disco'))
    assert process.pid == root_pid and item['create_time'] == root_created, 'Singleton socket is not the anchored root'
    assert executable == expected_executable, 'Singleton root executable differs'
    stable(process, item, executable)
    isolated(process, item, executable, deadline)
    assert user_data and os.path.realpath(user_data) == user_data and user_data.startswith(home + os.sep), 'Singleton profile escaped owned home'
    profile_stat = os.lstat(user_data)
    assert stat.S_ISDIR(profile_stat.st_mode) and profile_stat.st_uid == os.getuid(), 'Singleton profile ownership differs'
    link = os.path.join(user_data, 'SingletonSocket')
    try:
        link_stat = os.lstat(link)
    except FileNotFoundError as error:
        if error.errno == errno.ENOENT and error.filename == link:
            raise SingletonLinkMissing(observed) from None
        raise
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
    isolated(process, item, executable, deadline)
    stable(process, item, executable)
    return {'socket': observed, 'canonical_socket': canonical, 'profile_link': link}

def endpoints(process):
    ports, sockets, listeners = [], [], []
    for connection in process.net_connections(kind='all'):
        if connection.status == psutil.CONN_LISTEN and connection.laddr:
            if isinstance(connection.laddr, str): sockets.append(connection.laddr)
            else:
                ports.append(connection.laddr.port)
                listeners.append({'host':connection.laddr.ip, 'port':connection.laddr.port})
        elif isinstance(connection.laddr, str) and connection.laddr:
            sockets.append(connection.laddr)
    return dict(ports=sorted(set(ports)), listeners=listeners, sockets=sorted(set(sockets)))

def singleton_proofs(process, item, executable, network, deadline=None):
    return [chromium_singleton(process, item, executable, socket, deadline)
        for socket in network['sockets']
        if item['pid'] == root_pid and os.path.basename(socket) == 'SingletonSocket']

def owned_root_endpoints(network, proofs):
    # A discarded first snapshot must not hide an unproved external socket.
    allowed = {value for proof in proofs for value in (proof['socket'], proof['canonical_socket'])}
    for socket in network['sockets']:
        assert os.path.isabs(socket), 'Root socket path is not absolute'
        assert os.path.commonpath([os.path.dirname(home), socket]) == os.path.dirname(home) or socket in allowed, 'Unproved external root socket'
    assert all(row['host'] in ('127.0.0.1', '::1') for row in network['listeners']), 'Root listener is not loopback'

def refresh_singleton(item, executable, initial_network, missing):
    deadline = time.monotonic() + .25
    class Unconfirmed(RuntimeError): pass
    def fail(stage, error):
        detail = dict(stage=stage, pid=item['pid'], created=item['create_time'],
            ppid=item['ppid'], error_type=type(error).__name__, refreshes=1)
        raise Unconfirmed('Owned singleton observation unconfirmed: ' + json.dumps(detail, sort_keys=True)) from None
    def bounded():
        if time.monotonic() >= deadline:
            fail('singleton-deadline', TimeoutError())
    assert observation['phase'] == 'quitting', 'Missing singleton link outside requested Quit'
    assert item['pid'] == root_pid and item['create_time'] == root_created
    expected = dict(pid=root_pid, created=root_created, ppid=item['ppid'], executable=executable,
        profile_link=os.path.join(user_data, 'SingletonSocket'), session=observation['session'])
    prior = []
    for proof in observation['singletons']:
        assert set(proof) == set(expected) | {'socket', 'canonical_socket'}, 'Malformed prior singleton proof'
        assert all(proof[key] == value for key, value in expected.items()), 'Prior singleton identity differs'
        if missing.observed in (proof['socket'], proof['canonical_socket']): prior.append(proof)
    assert len(prior) == 1, 'No exact prior singleton ownership proof'
    prior = prior[0]
    owned_root_endpoints(initial_network, [prior])
    event = dict(**expected, prior_singleton=prior, historical_endpoints=initial_network, refresh_count=1)
    class FreshGone(Exception): pass
    def fresh():
        bounded()
        try:
            process = psutil.Process(root_pid)
            assert process.pid == root_pid, 'Root PID changed'
            assert process.status() not in (psutil.STATUS_ZOMBIE, psutil.STATUS_DEAD), 'Root is zombie or dead without fresh absence'
            stable(process, item, executable)
        except psutil.ZombieProcess as error:
            fail('fresh-identity', error)
        except psutil.NoSuchProcess:
            bounded()
            raise FreshGone() from None
        except (psutil.AccessDenied, OSError, AssertionError, ValueError) as error:
            fail('fresh-identity', error)
        bounded()
        return process
    try:
        process = fresh()
        try:
            isolation = isolated(process, item, executable, deadline)
            fresh()
            network = endpoints(process)
            fresh()
            proofs = singleton_proofs(process, item, executable, network, deadline)
            fresh()
            owned_root_endpoints(network, proofs)
            bounded()
        except psutil.ZombieProcess as error:
            fail('fresh-snapshot', error)
        except psutil.NoSuchProcess as error:
            fresh()  # A socket/environment error alone never proves absence.
            fail('fresh-snapshot', error)
        except FreshGone:
            raise
        except Unconfirmed:
            raise
        except Exception as error:
            fail('fresh-snapshot', error)
        event['status'] = 'socket-reproved' if missing.observed in network['sockets'] else 'socket-removed'
        singleton_refreshes.append(event)
        return isolation, network, proofs
    except FreshGone:
        event['status'] = 'fresh-root-absent'
        singleton_refreshes.append(event)
        return None

def maintenance_helper(item, executable, owned, prior_operation=None, missing_row=False):
    # Candidate executable/parent roles are closed before any argv retry. Missing
    # argv is never operation/isolation evidence; only a fresh CHILD absence can
    # end this candidate without admission. Root/parent disappearance is distinct.
    if policy is None or item['ppid'] not in owned:
        return None
    parent, parent_item, parent_executable, _ = owned[item['ppid']]
    python_executable = os.path.realpath(os.path.join(bundle, 'Contents/Resources/runtime/python/bin/python3.11'))
    parent_is_root = parent.pid == root_pid and parent_item['create_time'] == root_created
    parent_is_store = parent_executable == python_executable and parent_item['ppid'] == root_pid
    allowed = ((parent_is_root and executable == os.path.realpath('/usr/libexec/PlistBuddy')) or
               (parent_is_store and executable in (os.path.realpath('/usr/bin/defaults'), os.path.realpath('/bin/ps'))))
    if not allowed:
        return None
    assert root_pid in owned, 'Maintenance root identity unavailable'
    _, root_item, root_executable, _ = owned[root_pid]
    assert root_item['create_time'] == root_created
    assert root_executable == os.path.realpath(os.path.join(bundle, 'Contents/MacOS/Disco'))
    identity = (item['pid'], item['create_time'])
    remaining, attempts = maintenance_budgets.get(identity, (.25, 0))
    deadline = time.monotonic() + remaining
    child_verified = prior_operation is not None
    prior_allowed = {'/usr/libexec/PlistBuddy':'front-door-generation-protocol',
        '/usr/bin/defaults':'read-dock-references', '/bin/ps':'read-generation-processes'}
    if prior_operation is not None:
        assert any(executable == os.path.realpath(name) and prior_operation == value for name, value in prior_allowed.items())
    parent_reviewed = parent_is_root or prior_operation is not None
    def fail(stage, error):
        detail = dict(stage=stage, pid=item['pid'], created=item['create_time'], ppid=item['ppid'],
            executable_sha256=hashlib.sha256(executable.encode()).hexdigest(), attempts=attempts,
            error_type=type(error).__name__)
        raise RuntimeError('Owned maintenance argv observation unconfirmed: ' + json.dumps(detail, sort_keys=True)) from None
    def timely(stage):
        if time.monotonic() >= deadline:
            fail(stage, TimeoutError())
    def live(current, expected, path):
        assert current.pid == expected['pid']
        assert current.status() not in (psutil.STATUS_ZOMBIE, psutil.STATUS_DEAD)
        stable(current, expected, path)
    def child_now(stage):
        nonlocal child_verified
        timely('argv-deadline')
        try:
            child = psutil.Process(item['pid'])
            live(child, item, executable)
            child_verified = True
            timely('argv-deadline')
            return child
        except psutil.ZombieProcess as error:
            fail(stage, error)
        except psutil.NoSuchProcess:
            # A NoSuchProcess from an identity syscall is not fresh PID absence.
            try:
                child = psutil.Process(item['pid'])
            except psutil.ZombieProcess as error:
                fail(stage, error)
            except psutil.NoSuchProcess:
                timely('argv-deadline')
                if not child_verified:
                    fail('unverified-child-missing', RuntimeError())
                if not parent_reviewed:
                    fail('unreviewed-parent-child-missing', RuntimeError())
                event = dict(pid=item['pid'], created=item['create_time'], ppid=item['ppid'],
                    executable_sha256=hashlib.sha256(executable.encode()).hexdigest(), stage=stage,
                    attempts=attempts, verified_missing=True, session=observation['session'])
                if not any(row['pid'] == event['pid'] and row['created'] == event['created'] for row in maintenance_absences):
                    if len(maintenance_absences) >= 16:
                        raise RuntimeError('Maintenance absence record bound exceeded') from None
                    maintenance_absences.append(event)
                raise MaintenanceChildAbsent() from None
            except (psutil.AccessDenied, OSError, AssertionError, ValueError) as error:
                fail(stage, error)
            fail(stage, RuntimeError('Child identity syscall unavailable'))
        except (psutil.AccessDenied, OSError, AssertionError, ValueError) as error:
            fail(stage, error)
    def lineage(stage):
        # Validate the anchors first, even on the child-absent path.
        timely('argv-deadline')
        try:
            root = psutil.Process(root_pid)
            live(root, root_item, root_executable)
            current_parent = psutil.Process(item['ppid'])
            live(current_parent, parent_item, parent_executable)
        except (psutil.NoSuchProcess, psutil.AccessDenied, OSError, AssertionError, ValueError) as error:
            fail(stage, error)
        return child_now(stage), root, current_parent
    if missing_row:
        lineage('missing-row')
        fail('missing-row-live-child', RuntimeError())
    def read_argv(target, validate):
        nonlocal attempts
        while True:
            child, root, current_parent = lineage('before-' + target + '-argv')
            attempts += 1
            if attempts > 32:
                fail('argv-attempt-bound', TimeoutError())
            try:
                args = (child if target == 'child' else current_parent).cmdline()
            except psutil.ZombieProcess as error:
                fail(target + '-argv', error)
            except psutil.NoSuchProcess as error:
                lineage('after-' + target + '-argv-unavailable')
                fail(target + '-argv-unavailable', error)
            except (psutil.AccessDenied, PermissionError):
                lineage('after-' + target + '-argv-denied')
            except Exception as error:
                fail(target + '-argv', error)
            else:
                timely('argv-deadline')
                try:
                    validate(args)
                except Exception as error:
                    fail(target + '-argv-invalid', error)
                lineage('after-' + target + '-argv')
                return args
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                fail('argv-deadline', TimeoutError())
            time.sleep(min(.01, remaining))
    def review_parent(args):
        nonlocal parent_reviewed
        assert (len(args) == 5 and os.path.realpath(args[0]) == python_executable
                and args[1:4] == ['-I', '-B', '-c']
                and hashlib.sha256(args[4].encode('utf-8')).hexdigest() == policy['runtime_store_sha256']), 'Unreviewed runtime-store parent'
        parent_reviewed = True
    if parent_is_store:
        read_argv('parent', review_parent)
    operation = None
    def review_child(args):
        nonlocal operation
        if parent_is_root:
            plist = os.path.join(home, 'Applications/Disco.app/Contents/Info.plist')
            if args == ['/usr/libexec/PlistBuddy', '-c', 'Print :DiscoRuntimeGenerationProtocol', plist]:
                assert os.path.realpath(plist) == plist and stat.S_ISREG(os.lstat(plist).st_mode), 'Front-door plist is not canonical'
                operation = 'front-door-generation-protocol'
        elif executable == os.path.realpath('/usr/bin/defaults') and args == ['/usr/bin/defaults', 'export', 'com.apple.dock', '-']:
            operation = 'read-dock-references'
        elif executable == os.path.realpath('/bin/ps') and args == ['/bin/ps', '-axww', '-o', 'pid=,command=']:
            operation = 'read-generation-processes'
        assert operation is not None, 'Unexpected maintenance operation'
    read_argv('child', review_child)
    child, root, current_parent = lineage('before-isolation')
    try:
        isolated(root, root_item, root_executable, deadline)
        isolated(current_parent, parent_item, parent_executable, deadline)
        isolated(child, item, executable, deadline)
    except psutil.ZombieProcess as error:
        fail('isolation', error)
    except psutil.NoSuchProcess as error:
        lineage('after-isolation-unavailable')
        fail('isolation', error)
    except Exception as error:
        fail('isolation', error)
    lineage('after-isolation')
    maintenance_budgets[identity] = (deadline - time.monotonic(), attempts)
    return operation

def descendant_refusal(item, executable, parent_row):
    # Diagnostic only. Format the discovery snapshot without inspecting the
    # process again. A missing exe must never produce a digest of the cwd.
    def pid(value):
        return value if type(value) is int and 0 < value < 2**31 else None
    def birth(value):
        return value if type(value) in (int, float) and 0 < value < 253402300800 else None
    def path_digest(facts, canonical):
        reported = facts.get('exe')
        if type(reported) is not str or not os.path.isabs(reported):
            return None
        return hashlib.sha256(canonical.encode('utf-8', 'surrogatepass')).hexdigest()
    _, parent, parent_executable, _ = parent_row
    child_hash = path_digest(item, executable)
    detail = dict(pid=pid(item.get('pid')), created=birth(item.get('create_time')),
        ppid=pid(item.get('ppid')), parent_created=birth(parent.get('create_time')),
        executable_availability='reported' if child_hash else 'unavailable',
        executable_sha256=child_hash, parent_executable_sha256=path_digest(parent, parent_executable))
    return 'Unexpected descendant executable or operation; environment not retained ' + json.dumps(
        detail, sort_keys=True, separators=(',', ':'), allow_nan=False)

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
                    operation = maintenance_helper(item, exe, owned)
                    assert operation is not None, descendant_refusal(item, exe, owned[item['ppid']])
                row = (process, item, exe, operation)
                rows.append(row); owned[item['pid']] = row; changed = True
        except MaintenanceChildAbsent:
            pass
        except psutil.NoSuchProcess:
            pass
result = []
for process, item, exe, operation in rows:
    try:
        stable(process, item, exe)
        env = observed_environment(process, item, exe)
        isolation = {key: env.get(key) for key in ('HOME', 'RIEKE_PREFERENCES_DIR')}
        network = endpoints(process)
        refreshed = None
        try:
            proofs = singleton_proofs(process, item, exe, network)
        except SingletonLinkMissing as missing:
            refreshed = refresh_singleton(item, exe, network, missing)
            if refreshed is None: continue
            isolation, network, proofs = refreshed
        if operation:
            assert maintenance_helper(item, exe, owned, prior_operation=operation) == operation, 'Helper provenance changed during observation'
        if refreshed is None: stable(process, item, exe)
        row = dict(pid=item['pid'], ppid=item['ppid'], created=item['create_time'],
            executable=exe, isolation=isolation, **network)
        if proofs:
            row['chromium_singleton_sockets'] = proofs
        if operation:
            row['maintenance_operation'] = operation
        result.append(row)
    except MaintenanceChildAbsent:
        pass
    except psutil.NoSuchProcess as error:
        if operation:
            if isinstance(error, psutil.ZombieProcess):
                raise RuntimeError('Maintenance row zombie') from None
            try:
                maintenance_helper(item, exe, owned, prior_operation=operation, missing_row=True)
            except MaintenanceChildAbsent:
                pass
            else:
                raise RuntimeError('Maintenance identity unavailable but fresh child remains live') from None
print(json.dumps(dict(rows=result, singleton_refreshes=singleton_refreshes, maintenance_absences=maintenance_absences)))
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
    this.singletonProofs = new Map();this.singletonRefreshes=[];this.maintenanceAbsences=[];
    this.observationSession=randomUUID();this.observationPhase='work';
    this.rootPid = 0; this.rootCreated=0; this.errors = []; this.timer = null; this.pending = null;
  }
  async capture() {
    if(this.pending)return this.pending;
    this.pending=this.captureOnce();
    try{return await this.pending;}finally{this.pending=null;}
  }
  async captureOnce() {
    // Freeze phase and prior proofs at invocation: an in-flight work probe
    // cannot retrospectively acquire shutdown observation permission.
    const observation={phase:this.observationPhase,session:this.observationSession,
      singletons:[...this.singletonProofs.values()].filter(row=>row.pid===this.rootPid&&row.created===this.rootCreated)};
    const {stdout} = await run(this.python, ['-I', '-B', '-c', PROBE, this.bundle, this.home,
      this.preferences, String(this.rootPid),String(this.rootCreated),JSON.stringify(this.maintenance),this.userData||'',
      JSON.stringify(observation)], {env:this.env, timeout:10000, maxBuffer:4*1024*1024});
    const result = JSON.parse(stdout);
    assert.deepEqual(Object.keys(result).sort(),['maintenance_absences','rows','singleton_refreshes']);
    assert.ok(Array.isArray(result.maintenance_absences)&&result.maintenance_absences.length<=16,'Bounded maintenance absence records required');
    const rows=result.rows;assert.ok(Array.isArray(rows)&&Array.isArray(result.singleton_refreshes));
    const helperExecutables={'front-door-generation-protocol':'/usr/libexec/PlistBuddy',
      'read-dock-references':'/usr/bin/defaults','read-generation-processes':'/bin/ps'};
    const missing=new Set();
    assert.ok(this.maintenanceAbsences.length+result.maintenance_absences.length<=256,'Maintenance absence history bound exceeded');
    for(const event of result.maintenance_absences){
      assert.ok(this.maintenance,'Maintenance absence requires reviewed policy');
      assert.deepEqual(Object.keys(event).sort(),['attempts','created','executable_sha256','pid','ppid','session','stage','verified_missing']);
      assert.equal(event.session,observation.session);assert.equal(event.verified_missing,true);
      assert.ok(Number.isInteger(event.pid)&&event.pid>0&&Number.isFinite(event.created)&&event.created>0&&Number.isInteger(event.ppid)&&event.ppid>0);
      assert.ok(Number.isInteger(event.attempts)&&event.attempts>=0&&event.attempts<=32);
      assert.ok(this.rootPid>0&&event.pid!==this.rootPid&&event.pid!==event.ppid);
      const names=Object.values(helperExecutables).filter(name=>(event.ppid===this.rootPid)===(name==='/usr/libexec/PlistBuddy'));
      const hashes=await Promise.all(names.map(async name=>createHash('sha256').update(await fs.realpath(name)).digest('hex')));
      assert.ok(hashes.includes(event.executable_sha256),'Unreviewed absent helper executable');
      assert.match(event.stage,/^(?:missing-row|before-(?:isolation|(?:child|parent)-argv)|after-(?:isolation(?:-unavailable)?|(?:child|parent)-argv(?:-unavailable|-denied)?))$/);
      assert.ok(!missing.has(event.pid)&&!rows.some(row=>row.pid===event.pid),'Conflicting maintenance absence');
      missing.add(event.pid);
    }
    assert.ok(result.singleton_refreshes.length<=1,'One root singleton refresh per probe');
    for(const event of result.singleton_refreshes) {
      assert.equal(observation.phase,'quitting');assert.equal(event.session,this.observationSession);
      assert.equal(event.pid,this.rootPid);assert.equal(event.created,this.rootCreated);
      assert.equal(event.profile_link,path.join(this.userData,'SingletonSocket'));
      assert.equal(event.refresh_count,1);assert.ok(['socket-removed','socket-reproved','fresh-root-absent'].includes(event.status));
      const prior=this.singletonProofs.get(event.prior_singleton?.socket);
      assert.ok(prior&&observation.singletons.some(row=>row===prior),'Refresh requires this invocation\'s prior proof');
      assert.deepEqual(event.prior_singleton,prior);
      for(const key of ['pid','created','ppid','executable','profile_link','session'])assert.equal(event[key],prior[key]);
      for(const socket of event.historical_endpoints.sockets) {
        assert.ok(within(path.dirname(this.home),socket)||socket===prior.socket||socket===prior.canonical_socket,
          'Refresh cannot discard an unproved external socket');
      }
      this.retainEndpoints(event.historical_endpoints);
      this.singletonRefreshes.push(event);
    }
    for (const row of rows) {
      assert.ok(row.created > 0 && Number.isInteger(row.pid));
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
        this.singletonProofs.set(proof.socket,{...proof,pid:row.pid,created:row.created,ppid:row.ppid,
          executable:row.executable,session:this.observationSession});
      }
      this.records.set(`${row.pid}:${row.created}`, row);
      this.retainEndpoints(row);
    }
    this.maintenanceAbsences.push(...result.maintenance_absences);
    return rows;
  }
  retainEndpoints(row) {
    for(const port of row.ports)this.ports.add(port);
    for(const listener of row.listeners)this.listeners.set(JSON.stringify(listener),listener);
    for(const socket of row.sockets)if(path.isAbsolute(socket))this.sockets.add(socket);
  }
  observationFailed(error) {
    if(!this.errors.includes(error.message))this.errors.push(error.message);
  }
  async beginQuitObservation() {
    // Keep the timer running. A failed pre-Quit capture is permanent evidence,
    // but must never block the caller's ordinary Quit delivery.
    if(this.pending)try{await this.pending;}catch(error){this.observationFailed(error);}
    this.observationPhase='quitting';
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
      void this.capture().catch(error => this.observationFailed(error));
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
      pid_creation_time_verified:true, actual_child_preferences_verified:true,singleton_refreshes:[...this.singletonRefreshes],maintenance_absences:[...this.maintenanceAbsences]};
  }
  snapshot() {return [...this.records.values()];}
}
module.exports = {OwnedProcesses, within, run};

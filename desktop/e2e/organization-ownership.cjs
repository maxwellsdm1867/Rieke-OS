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
const TRACE_SOURCE = Object.freeze({
  generation:'a49178106ce78abe6038012ed42971a5e4fb0c7ef2ae2eec7d2e96f10a652349',
  python_sha256:'632fc848edf9f60bf6a44d2a2475990539e52e00eedac260f9db604dab56a63d',
  source_sha256:'db7ded2f08dd83c714b8a18b81b8e14eb2ca5f5df78a396c674d20a51aa9d253',
  script_sha256:'d204c70b76a9bb4be8617ce03318d9239d557ecbd64563c4a6dcd3c68677af5b',
  library_sha256:'2e6c9573cefbcb357ae13f4b8e92a203f4b1179dd68ed6515f4c8b38e15aef76',
});
const PROBE = String.raw`
import errno, hashlib, json, os, re, stat, sys, time, psutil
bundle, home, preferences, root_pid, root_created, policy_json, user_data, observation_json = sys.argv[1:]
root_pid, root_created = int(root_pid), float(root_created)
bundle = os.path.realpath(bundle)
policy = json.loads(policy_json)
observation = json.loads(observation_json)
database = observation.pop('database_identity', None)
mysql = observation.pop('mysql_quit', None)
trace_source = ${JSON.stringify(TRACE_SOURCE)}
barrier_quit = observation.pop('barrier_quit', False)
assert type(barrier_quit) is bool
if barrier_quit:
    assert database and policy and root_pid > 0 and observation['phase'] == 'quitting' and observation['singletons']
recovery = observation.pop('recovery', None)
trace_enabled = observation.pop('trace_enabled', False)
assert type(trace_enabled) is bool
prior_pids = observation.pop('prior_pids', []) if trace_enabled else []
assert type(prior_pids) is list and all(type(pid) is int and 0 < pid < 2**31 for pid in prior_pids)
if trace_enabled:
    assert database and policy and root_pid > 0 and observation['phase'] == 'work'
if recovery is not None:
    assert trace_enabled and mysql is None
if mysql is not None:
    assert database and observation['phase'] == 'quitting' and root_pid > 0
if database is not None:
    assert set(database) == {'source_commit', 'desktop_sha256', 'mysql_sha256'}
    assert database['source_commit'] == 'bb69c7ecc26a7db78d6192bedef2009fa41c051d'
    assert all(re.fullmatch('[0-9a-f]{64}', database[key]) for key in ('desktop_sha256', 'mysql_sha256'))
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

def observed_environment(process, item, executable, deadline=None, verify=stable, failure=None, first_only_empty=False):
    # Darwin can report KERN_PROCARGS2 EINVAL as AccessDenied as a process
    # exits. An error is never proof of exit or of inherited isolation.
    attempts = 0
    def fail(stage, error):
        if failure is not None:
            failure(stage, error)
        detail = dict(stage=stage, pid=process.pid, created=item['create_time'],
            ppid=item['ppid'], uid=os.getuid(), executable_sha256=hashlib.sha256(executable.encode()).hexdigest(),
            error_type=type(error).__name__, attempts=attempts)
        raise RuntimeError('Owned environment observation unconfirmed: ' + json.dumps(detail, sort_keys=True)) from None
    def fresh(stage):
        try:
            current = psutil.Process(process.pid)
            assert current.pid == process.pid, 'Process PID changed'
            verify(current, item, executable)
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
            if first_only_empty and type(environment) is dict and not environment:
                fail('environment-after-denial', denied)
            return environment
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            fail('environment-deadline', denied)
        time.sleep(min(.01, remaining))

def isolated(process, item, executable, deadline=None, verify=stable, failure=None):
    env = observed_environment(process, item, executable, deadline, verify, failure)
    return checked_isolation(env, failure)

def checked_isolation(env, failure=None):
    if failure is not None and env is None:
        failure('environment-unavailable')
    result = {key: env.get(key) for key in ('HOME', 'RIEKE_PREFERENCES_DIR')}
    if failure is not None and result['HOME'] != home:
        failure('home-missing' if 'HOME' not in env else 'home-null' if result['HOME'] is None
                else 'home-empty' if result['HOME'] == '' else 'home-different')
    assert result['HOME'] == home, 'Owned helper HOME differs'
    effective = result['RIEKE_PREFERENCES_DIR']
    if effective is None:
        effective = os.path.join(result['HOME'], '.rieke-os')
    if failure is not None and effective != preferences:
        failure('preferences-different')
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

def chromium_singleton(process, item, executable, observed, deadline=None, retain_unix=None):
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
    if retain_unix is not None: retain_unix(actual)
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

def singleton_proofs(process, item, executable, network, deadline=None, retain_unix=None):
    return [chromium_singleton(process, item, executable, socket, deadline, retain_unix)
        for socket in network['sockets']
        if item['pid'] == root_pid and os.path.basename(socket) == 'SingletonSocket']

def owned_root_endpoints(network, proofs):
    # A discarded first snapshot must not hide an unproved external socket.
    allowed = {value for proof in proofs for value in (proof['socket'], proof['canonical_socket'])}
    for socket in network['sockets']:
        assert os.path.isabs(socket) and os.path.normpath(socket) == socket, 'Root socket path is not normalized'
        assert os.path.commonpath([os.path.dirname(home), socket]) == os.path.dirname(home) or socket in allowed, 'Unproved external root socket'
    assert all(row['host'] in ('127.0.0.1', '::1') for row in network['listeners']), 'Root listener is not loopback'

def refresh_singleton(item, executable, initial_network, missing):
    started = time.monotonic()
    deadline = started + .25
    class Unconfirmed(RuntimeError): pass
    def fail(stage, error):
        detail = dict(stage=stage, pid=item['pid'], created=item['create_time'],
            ppid=item['ppid'], error_type=type(error).__name__, refreshes=1,
            exit_notification=event['exit_notification'],
            elapsed_ms=min(9999, max(0, int((time.monotonic() - started) * 1000))))
        if barrier_quit:
            detail['settle_ms'] = event.get('settle_ms', 0)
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
    event = dict(**expected, prior_singleton=prior, historical_endpoints=initial_network, refresh_count=1,
        exit_notification=dict(result='not-started', timeout_ms=0), refresh_endpoints=None)
    class FreshGone(Exception): pass
    def fresh():
        bounded()
        process = None
        try:
            process = psutil.Process(root_pid)
            assert process.pid == root_pid, 'Root PID changed'
            assert process.status() not in (psutil.STATUS_ZOMBIE, psutil.STATUS_DEAD), 'Root is zombie or dead without fresh absence'
            stable(process, item, executable)
        except psutil.ZombieProcess as error:
            fail('fresh-identity', error)
        except psutil.NoSuchProcess as error:
            if process is not None:
                fail('fresh-identity', error)
            bounded()
            raise FreshGone() from None
        except (psutil.AccessDenied, OSError, AssertionError, ValueError) as error:
            fail('fresh-identity', error)
        bounded()
        return process
    def observe_exit():
        # Wait on precisely this root once. Notification is never proof of
        # absence. No polling, process control, or extension of the deadline.
        bounded()
        stage = 'exit-notification-registration'
        try:
            import select
            from contextlib import closing
            assert sys.platform == 'darwin'
            watch = select.kevent(root_pid, filter=select.KQ_FILTER_PROC,
                flags=select.KQ_EV_ADD | select.KQ_EV_ONESHOT, fflags=select.KQ_NOTE_EXIT)
            with closing(select.kqueue()) as queue:
                limit = min(180 if barrier_quit else 100, int((deadline - time.monotonic()) * 1000))
                assert limit > 0
                event['exit_notification'] = dict(result='unconfirmed', timeout_ms=limit)
                notices = queue.control([watch], 1, limit / 1000)
                if notices: assert not notices[0].flags & select.KQ_EV_ERROR
                stage = 'exit-notification-event'
                assert len(notices) <= 1
                if notices:
                    notice = notices[0]
                    assert notice.ident == root_pid and notice.filter == select.KQ_FILTER_PROC
                    allowed = select.KQ_EV_ADD | select.KQ_EV_ONESHOT | select.KQ_EV_CLEAR | select.KQ_EV_EOF
                    assert not notice.flags & ~allowed and notice.fflags == select.KQ_NOTE_EXIT
                event['exit_notification'] = dict(result='exit-notified' if notices else 'timeout', timeout_ms=limit)
                stage = 'exit-notification-close'
            if barrier_quit and notices:
                # Darwin may notify before the OS has removed the PID. Give
                # scheduling one bounded interval, never a second inspection.
                stage = 'exit-notification-settle'
                assert time.monotonic() + .015 < deadline
                event['settle_ms'] = 15
                time.sleep(.015)
        except Exception as error:
            fail(stage, error)
        bounded()
    def record_refresh():
        if barrier_quit:
            elapsed = time.monotonic() - started
            if not 0 <= elapsed < .25:
                fail('singleton-deadline', TimeoutError())
            event.setdefault('settle_ms', 0)
            event['elapsed_ms'] = int(elapsed * 1000)
        singleton_refreshes.append(event)
    def retain_unix(sockets):
        # A link reproof checks actual UNIX sockets independently. Retain any
        # additional names even if the next fresh identity lookup finds no PID.
        history = event['refresh_endpoints']
        history['sockets'] = sorted(set(history['sockets']).union(sockets))
        owned_root_endpoints(history, [prior])
    try:
        process = fresh()
        try:
            isolated(process, item, executable, deadline)
            fresh()
            observe_exit()
            process = fresh()
            if event['exit_notification']['result'] == 'exit-notified':
                fail('live-after-exit-notification', RuntimeError())
            isolation = isolated(process, item, executable, deadline)
            process = fresh()
            network = endpoints(process)
            event['refresh_endpoints'] = dict(network)
            owned_root_endpoints(network, [prior])
            fresh()
            proofs = singleton_proofs(process, item, executable, network, deadline, retain_unix)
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
        record_refresh()
        return isolation, network, proofs
    except FreshGone:
        event['status'] = 'fresh-root-absent'
        record_refresh()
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

def database_identity_snapshot(item, owned):
    # Separate from maintenance. No argv retries, absence or zombie exceptions.
    # Never persist argv, the service capability or the command's output.
    started = time.monotonic()
    parent = service = root = None
    stage, subject = 'helper-executable', item
    def mark(step, facts):
        nonlocal stage, subject
        stage, subject = step, facts
    try:
        command = '/usr/sbin/ioreg'
        assert database and root_pid and item['exe'] == command and os.path.realpath(command) == command
        mark('runtime-paths', item)
        resources = os.path.join(bundle, 'Contents/Resources')
        runtime = os.path.join(resources, 'runtime')
        python = os.path.realpath(os.path.join(runtime, 'python/bin/python3.11'))
        entry = os.path.join(runtime, 'application/python/workspace_desktop.py')
        manifest = os.path.join(runtime, 'runtime-manifest.json')
        project = os.path.join(home, 'projects/synthetic-project')
        backend = os.path.join(user_data, 'backend')
        assert os.path.commonpath([home, bundle]) == home and os.path.commonpath([runtime, python]) == runtime
        assert user_data == os.path.join(home, 'state') and preferences == os.path.join(home, '.rieke-os')
        mark('root-anchor', item)
        assert root_pid in owned
        mark('project-lookup', item)
        _, parent, parent_exe, parent_role = owned[item['ppid']]
        mark('service-lookup', parent)
        _, service, service_exe, service_role = owned[parent['ppid']]
        mark('root-lookup', service)
        _, root, root_exe, root_role = owned[root_pid]
        mark('lineage-roles', parent)
        assert parent_role is service_role is root_role is None
        mark('project-executable', parent)
        assert parent_exe == python
        mark('service-lineage', service)
        assert service_exe == python and service['ppid'] == root_pid
        mark('root-executable', root)
        assert root_exe == os.path.join(bundle, 'Contents/MacOS/Disco') and root['create_time'] == root_created
        chain = [(item, command), (parent, python), (service, python), (root, root_exe)]
        mark('distinct-pids', item)
        assert len({facts['pid'] for facts, _ in chain}) == 4
        def verify(facts, exe, step):
            mark(step + '-metadata', facts)
            assert type(facts['pid']) is int and 0 < facts['pid'] < 2**31
            assert type(facts['ppid']) is int and 0 < facts['ppid'] < 2**31
            assert type(facts['create_time']) in (int, float) and 0 < facts['create_time'] < 253402300800
            mark(step + '-lookup', facts)
            current = psutil.Process(facts['pid'])
            mark(step + '-status', facts)
            assert current.pid == facts['pid'] and current.status() not in (psutil.STATUS_ZOMBIE, psutil.STATUS_DEAD)
            mark(step + '-identity', facts)
            stable(current, facts, exe)
            return current
        def inspect(facts, exe):
            proc = verify(facts, exe, 'initial')
            mark('argv-read', facts)
            args = proc.cmdline()
            mark('isolation', facts)
            env = isolated(proc, facts, exe)
            verify(facts, exe, 'after-isolation')
            return args, env
        args, isolation = inspect(item, command)
        mark('helper-argv', item)
        assert args == [command, '-rd1', '-c', 'IOPlatformExpertDevice']
        helper = verify(item, command, 'before-endpoints')
        mark('endpoints', item)
        network = endpoints(helper)
        assert not any(network.values())
        mark('birth-order', item)
        assert item['create_time'] >= parent['create_time'] >= service['create_time'] >= root_created
        parent_args, _ = inspect(parent, python)
        service_args, _ = inspect(service, python)
        electron = verify(root, root_exe, 'initial')
        mark('isolation', root)
        isolated(electron, root, root_exe)
        for directory, step, facts in ((home, 'home-directory', root), (project, 'project-directory', parent),
                                       (backend, 'backend-directory', service)):
            mark(step, facts)
            info = os.lstat(directory)
            assert os.path.realpath(directory) == directory and stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid()
        def read(filename, limit):
            assert os.path.realpath(filename) == filename
            with os.fdopen(os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
                info = os.fstat(stream.fileno())
                assert stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and 0 < info.st_size <= limit
                data = stream.read(limit + 1)
                assert len(data) == info.st_size
                return data
        for filename, key in [(entry, 'desktop_sha256'), (os.path.join(runtime, 'application/python/workspace_native_mysql.py'), 'mysql_sha256')]:
            mark('desktop-source' if key == 'desktop_sha256' else 'database-source', parent)
            assert hashlib.sha256(read(filename, 1024*1024)).hexdigest() == database[key]
        # The registry uses disco.projects.runtime_state.process_birth_time,
        # not the potentially clock-adjusted psutil display time used by stable().
        def project_birth(step):
            mark('birth-adapter', parent)
            assert sys.platform == 'darwin' and psutil.__version__ == '7.2.2'
            process = verify(parent, python, step)
            mark(step + '-kernel', parent)
            birth = process._proc.create_time(monotonic=True)
            assert type(birth) in (int, float) and 0 < birth < 253402300800
            return birth
        def unique(pairs):
            result = dict(pairs)
            assert len(result) == len(pairs)
            return result
        def read_json(filename, limit=65536):
            return json.loads(read(filename, limit), object_pairs_hook=unique)
        def exact_json(actual, expected):
            # Python equality alone would treat True as 1.
            assert json.dumps(actual, sort_keys=True, allow_nan=False) == json.dumps(expected, sort_keys=True, allow_nan=False)
        mark('work-phase', item)
        assert observation['phase'] == 'work'
        birth = project_birth('before-registry')
        mark('service-registry-read', service)
        registry = read_json(os.path.join(user_data, 'desktop-service.json'))
        mark('project-registry-read', parent)
        children = read_json(os.path.join(backend, 'desktop-services.json'))
        mark('manifest-read', parent)
        identity = read_json(os.path.join(project, 'project.json'), 1024*1024)
        mark('manifest-format', parent)
        assert identity['format'] == 'recording-project' and type(identity['version']) is int and identity['version'] == 1
        mark('registry-fields', service)
        session, port = registry['session_id'], registry['port']
        mark('manifest-uuid', parent)
        project_uuid = identity['project_uuid']
        for value, facts in ((session, service), (project_uuid, parent)):
            mark('registry-uuid', facts)
            assert re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}', value)
        assert project_uuid != session
        mark('service-port', service)
        assert type(port) is int and 1024 <= port <= 65535
        mark('service-argv', service)
        assert service_args == [python, '-B', entry, '--host', '127.0.0.1', '--port', str(port),
            '--resources', resources, '--user-state', backend, '--manifest', manifest, '--session-id', session]
        mark('project-argv-layout', parent)
        project_port, ready_fd = parent_args[11], parent_args[15]
        mark('project-port', parent)
        assert re.fullmatch(r'[1-9][0-9]{0,4}', project_port) and 1024 <= int(project_port) <= 65535 and int(project_port) != port
        mark('project-ready-fd', parent)
        assert re.fullmatch(r'[1-9][0-9]{0,5}', ready_fd) and 3 <= int(ready_fd) <= 65535
        mark('project-argv', parent)
        assert parent_args == [python, entry, '--resources', resources, '--manifest', manifest, '--user-state', backend,
            '--session-id', session, '--port', project_port, '--project-dir', project, '--ready-fd', ready_fd]
        # authorizeProjectURL publishes this exact bound child before
        # project activation can initialize the native database.
        mark('service-record', parent)
        services = [dict(pid=parent['pid'], port=int(project_port), executable=python, session_id=session,
            application_version='0.2.17', source_commit=database['source_commit'], workspace_formats=[1],
            database_compatibility=1, project_uuid=project_uuid, project_path=project, created_at=birth,
            bound=True, data_deferred=True)]
        mark('service-registry-match', service)
        exact_json(registry, dict(pid=service['pid'], executable=python, entry=entry, session_id=session,
            port=port, source_commit=database['source_commit'], application_version='0.2.17', services=services))
        mark('project-registry-match', parent)
        exact_json(children, dict(version=1, services=services, database_operations=[]))
        assert project_birth('after-registry') == birth
        for facts, exe in reversed(chain):
            current = verify(facts, exe, 'final')
            if facts is not root:
                expected = args if facts is item else parent_args if facts is parent else service_args
                mark('final-argv', facts)
                assert current.cmdline() == expected
                verify(facts, exe, 'after-final-argv')
        mark('proof', item)
        proof = dict(operation='database-machine-identity', session=observation['session'], source_commit=database['source_commit'],
            service_pid=service['pid'], service_created=service['create_time'], project_created=parent['create_time'])
        return dict(pid=item['pid'], ppid=item['ppid'], created=item['create_time'], executable=command,
            isolation=isolation, database_identity=proof, **network)
    except Exception as error:
        # Emit only code-owned labels and bounded discovery facts. Never
        # stringify the exception, its class name or any process arguments.
        classes = ((psutil.ZombieProcess, 'zombie'), (psutil.NoSuchProcess, 'missing'),
                   (psutil.AccessDenied, 'denied'), (PermissionError, 'denied'),
                   (FileNotFoundError, 'file-missing'), (OSError, 'os-error'),
                   (AssertionError, 'mismatch'), (json.JSONDecodeError, 'invalid-json'),
                   (LookupError, 'missing-field'), (ValueError, 'invalid-value'),
                   (TypeError, 'invalid-type'), (RuntimeError, 'unconfirmed'))
        category = next((name for kind, name in classes if isinstance(error, kind)), 'other')
        role = 'helper' if subject is item else 'project' if subject is parent else 'service' if subject is service else 'electron'
        def pid(value):
            return value if type(value) is int and 0 < value < 2**31 else None
        birth = subject.get('create_time')
        detail = dict(stage=stage, role=role, error_class=category, pid=pid(subject.get('pid')),
            elapsed_ms=min(9999, max(0, int((time.monotonic() - started) * 1000))),
            ppid=pid(subject.get('ppid')), created=birth if type(birth) in (int, float) and 0 < birth < 253402300800 else None)
        raise RuntimeError('Database identity helper ownership unconfirmed: ' + json.dumps(
            detail, separators=(',', ':'), sort_keys=True, allow_nan=False)) from None

# This permit describes a previous complete work-phase observation. It can
# never admit a process or infer the missing executable in the current sweep.
mysql_absences, project_absences = [], []
def quit_snapshot(item):
    try:
        assert database and observation['phase'] == 'quitting' and root_pid > 0
        assert set(mysql) == {'shutdown_sha256','clean_sha256','session','source_commit','registry_sha256','service_session_sha256','root','service','project','child'}
        assert mysql['session'] == observation['session'] and mysql['source_commit'] == database['source_commit']
        assert re.fullmatch('[0-9a-f]{64}', mysql['service_session_sha256'])
        assert all(re.fullmatch('[0-9a-f]{64}', mysql[key]) for key in ('registry_sha256','shutdown_sha256','clean_sha256'))
        root, service, project, child = [mysql[key] for key in ('root','service','project','child')]
        chain = [root, service, project, child]
        for index, facts in enumerate(chain):
            assert set(facts) == ({'pid','ppid','created','port'} if index else {'pid','ppid','created'})
            for key in ('pid','ppid'):
                assert type(facts[key]) is int and 0 < facts[key] < 2**31
            assert type(facts['created']) in (int,float) and 0 < facts['created'] < 253402300800
            if index:
                assert facts['ppid'] == chain[index-1]['pid'] and facts['created'] >= chain[index-1]['created']
                assert type(facts['port']) is int and 1024 <= facts['port'] <= 65535
        assert len({role['pid'] for role in chain}) == 4 and len({role['port'] for role in chain[1:]}) == 3
        assert root['pid'] == root_pid and root['created'] == root_created
        assert type(item['pid']) is int and type(item['ppid']) is int and type(item['create_time']) in (int,float)
        target = project if item['pid'] == project['pid'] else child
        assert (item['pid'], item['ppid'], item['create_time']) == (target['pid'], target['ppid'], target['created'])
        assert not project_absences and (not mysql_absences or target is project)
        if item['exe'] is not None and item['exe'] != '':
            binary = 'python/bin/python3.11' if target is project else 'mysql/bin/mysqld'
            assert item['exe'] == os.path.join(bundle, 'Contents/Resources/runtime', binary)
            return False
        return True
    except Exception:
        raise RuntimeError('MySQL Quit discovery or prior proof changed') from None

def project_drain(backend, deadline):
    # records() publishes this exact empty registry only after reaping.
    # The notification is a timing hint. PID absence is independently required.
    import select
    from contextlib import closing
    assert sys.platform == 'darwin' and backend == os.path.join(user_data, 'backend')
    filename = os.path.join(backend, 'desktop-services.json')
    empty = json.dumps(dict(version=1, services=[], database_operations=[])).encode()
    def opened():
        assert os.path.realpath(filename) == filename
        directory = os.lstat(backend)
        assert stat.S_ISDIR(directory.st_mode) and directory.st_uid == os.getuid()
        return os.fdopen(os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb')
    def read(stream):
        info = os.fstat(stream.fileno())
        assert stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o600
        assert 0 < info.st_size <= 65536
        data = stream.read(65537)
        assert len(data) == info.st_size and time.monotonic() < deadline
        return info, data
    with opened() as prior:
        old, data = read(prior)
        if data == empty:
            assert old.st_nlink == 1 and os.path.samestat(old, os.lstat(filename))
            return 'already-empty', 0
        assert old.st_nlink in (0,1) and hashlib.sha256(data).hexdigest() == mysql['registry_sha256']
        mask = select.KQ_NOTE_DELETE | select.KQ_NOTE_RENAME
        flags = select.KQ_EV_ADD | select.KQ_EV_ONESHOT
        watch = select.kevent(prior.fileno(), filter=select.KQ_FILTER_VNODE, flags=flags, fflags=mask)
        result, timeout_ms = 'replaced-at-registration', 0
        with closing(select.kqueue()) as queue:
            assert not queue.control([watch], 0, 0)
            if os.path.samestat(old, os.lstat(filename)):
                timeout_ms = min(200, int((deadline - time.monotonic()) * 1000))
                assert timeout_ms > 0
                notice, = queue.control([], 1, timeout_ms / 1000)
                assert notice.ident == prior.fileno() and notice.filter == select.KQ_FILTER_VNODE
                assert not notice.flags & ~(flags | select.KQ_EV_CLEAR | select.KQ_EV_EOF)
                assert notice.fflags and not notice.fflags & ~mask
                result = 'replacement-notified'
        with opened() as current:
            new, data = read(current)
            assert new.st_nlink == 1 and os.path.samestat(new, os.lstat(filename))
            assert not os.path.samestat(old, new) and data == empty
        return result, timeout_ms

def database_drain(project, deadline):
    # _await_shutdown publishes the clean owner before unlinking the exact
    # shutdown-requested file. Only the following PID check proves absence.
    import select
    from contextlib import closing
    directory = os.path.join(project, 'database')
    path = os.path.join(directory, 'native-runtime.json')
    owner = os.path.join(directory, 'native-owner.json')
    assert sys.platform == 'darwin' and os.path.realpath(directory) == directory
    parent = os.lstat(directory)
    assert stat.S_ISDIR(parent.st_mode) and parent.st_uid == os.getuid()
    def opened(filename):
        return os.fdopen(os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb')
    def verify(stream, digest):
        info = os.fstat(stream.fileno())
        assert stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o600
        assert 0 < info.st_size <= 65536 and info.st_nlink in (0,1)
        data = stream.read(65537)
        assert len(data) == info.st_size and hashlib.sha256(data).hexdigest() == mysql[digest]
        assert time.monotonic() < deadline
        return info
    def runtime_info():
        try:
            return os.lstat(path)
        except FileNotFoundError:
            return None
    result, timeout_ms = 'already-unlinked', 0
    try:
        prior = opened(path)
    except FileNotFoundError:
        prior = None
    if prior is not None:
        with prior:
            old = verify(prior, 'shutdown_sha256')
            result = 'unlinked-at-registration'
            if runtime_info() is not None:
                flags = select.KQ_EV_ADD | select.KQ_EV_ONESHOT
                watch = select.kevent(prior.fileno(), filter=select.KQ_FILTER_VNODE, flags=flags, fflags=select.KQ_NOTE_DELETE)
                with closing(select.kqueue()) as queue:
                    assert not queue.control([watch], 0, 0)
                    current = runtime_info()
                    if current is not None:
                        assert os.path.samestat(old, current)
                        timeout_ms = min(200, int((deadline - time.monotonic()) * 1000))
                        assert timeout_ms > 0
                        notice, = queue.control([], 1, timeout_ms / 1000)
                        assert notice.ident == prior.fileno() and notice.filter == select.KQ_FILTER_VNODE
                        assert not notice.flags & ~(flags | select.KQ_EV_CLEAR | select.KQ_EV_EOF)
                        # Darwin can report the link count change with deletion.
                        delete = select.KQ_NOTE_DELETE
                        assert notice.fflags in (delete, delete | select.KQ_NOTE_LINK)
                        result = 'unlink-notified'
            assert os.fstat(prior.fileno()).st_nlink == 0
    assert runtime_info() is None
    with opened(owner) as stream:
        current = verify(stream, 'clean_sha256')
        assert current.st_nlink == 1 and os.path.samestat(current, os.lstat(owner))
    assert runtime_info() is None and os.path.realpath(directory) == directory and os.path.samestat(parent, os.lstat(directory))
    return result, timeout_ms

def quit_disappearance(item, owned):
    stage = 'conflicting-inventory'
    deadline = time.monotonic() + .25
    project_missing = item['pid'] == mysql['project']['pid']
    try:
        assert quit_snapshot(item) and item['pid'] not in owned
        assert not mysql_absences and not project_absences
        if project_missing:
            assert mysql['child']['pid'] not in owned and not project_child_seen
        root, service, project = [mysql[key] for key in ('root','service','project')]
        resources = os.path.join(bundle, 'Contents/Resources')
        runtime = os.path.join(resources, 'runtime')
        python = os.path.join(runtime, 'python/bin/python3.11')
        entry = os.path.join(runtime, 'application/python/workspace_desktop.py')
        manifest = os.path.join(runtime, 'runtime-manifest.json')
        backend = os.path.join(home, 'state/backend')
        directory = os.path.join(home, 'projects/synthetic-project')
        def anchor(facts, executable, step):
            nonlocal stage
            stage = step + '-discovery'
            _, observed, exe, role = owned[facts['pid']]
            assert role is None and exe == executable and observed['exe'] == exe
            assert (observed['pid'], observed['ppid'], observed['create_time']) == (facts['pid'], facts['ppid'], facts['created'])
            stage = step + '-identity'
            current = psutil.Process(facts['pid'])
            assert current.pid == facts['pid'] and current.status() not in (psutil.STATUS_ZOMBIE, psutil.STATUS_DEAD)
            stable(current, observed, exe)
            if facts is project:
                stage = step + '-kernel-birth'
                assert current._proc.create_time(monotonic=True) == facts['created']
            stage = step + '-isolation'
            env = current.environ()
            assert env.get('HOME') == home and env.get('RIEKE_PREFERENCES_DIR', os.path.join(home,'.rieke-os')) == preferences
            stage = step + '-command'
            args = current.cmdline() if executable == python else None
            stable(current, observed, exe)
            return args
        def lineage(when):
            anchor(root, os.path.join(bundle, 'Contents/MacOS/Disco'), when + '-electron')
            service_args = anchor(service, python, when + '-service')
            session = service_args[-1]
            assert hashlib.sha256(session.encode()).hexdigest() == mysql['service_session_sha256']
            assert service_args == [python, '-B', entry, '--host', '127.0.0.1', '--port', str(service['port']),
                '--resources', resources, '--user-state', backend, '--manifest', manifest, '--session-id', session]
            if project_missing:
                return
            args = anchor(project, python, when + '-project')
            fd = args[-1]
            assert re.fullmatch(r'[1-9][0-9]{0,5}', fd) and 3 <= int(fd) <= 65535
            assert args == [python, entry, '--resources', resources, '--manifest', manifest, '--user-state', backend,
                '--session-id', session, '--port', str(project['port']), '--project-dir', directory, '--ready-fd', fd]
            return fd
        def require_absent(pid, label):
            nonlocal stage
            stage = label + '-lookup'
            try:
                psutil.Process(pid)
            except psutil.ZombieProcess:
                stage = label + '-zombie'
                raise
            except psutil.NoSuchProcess as error:
                assert type(error) is psutil.NoSuchProcess
            else:
                stage = label + '-live-or-reused'
                raise RuntimeError()
        fd = lineage('before')
        if project_missing:
            require_absent(mysql['child']['pid'], 'database')
            stage = 'project-drain'
            drain, timeout_ms = project_drain(backend, deadline)
        else:
            stage = 'database-drain'
            drain, timeout_ms = database_drain(directory, deadline)
        assert time.monotonic() < deadline
        require_absent(item['pid'], 'project' if project_missing else 'child')
        assert lineage('after') == fd
        event = dict(session=observation['session'], pid=item['pid'], ppid=item['ppid'],
            created=item['create_time'], parent_created=service['created'] if project_missing else project['created'],
            verified_missing=True)
        stage = 'project-drain-deadline' if project_missing else 'database-drain-deadline'
        remaining = deadline - time.monotonic()
        assert 0 < remaining <= .25
        event.update(timeout_ms=timeout_ms, elapsed_ms=int((.25 - remaining)*1000))
        if project_missing:
            project_absences.append(dict(event, registry_timing=drain, database_pid=mysql['child']['pid'],
                database_created=mysql['child']['created'], database_verified_missing=True))
        else:
            mysql_absences.append(dict(event, runtime_timing=drain))
    except Exception:
        # Never let an ancestor failure reach the outer process-iteration catch.
        role = 'Project' if project_missing else 'MySQL'
        raise RuntimeError(role + ' Quit disappearance unconfirmed: ' + stage) from None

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
# Capture only canonical managed work-phase Python rows while the discovery
# handle is current. A completed row remains a graph node and exit obligation.
python_path = (os.path.join(bundle, 'Contents/Resources/runtime/python/bin/python3.11')
               if database and root_pid > 0 and observation['phase'] == 'work' else None)
python_snapshots = {}
def python_verifier(discovery, identity):
    # psutil 7.2.2 process_iter reuses handles. A fresh constructor obtains
    # Darwin kernel birth in _ident. The public exe() may guess from argv.
    def verify(current, item, executable):
        assert sys.platform == 'darwin' and psutil.__version__ == '7.2.2'
        assert current is not discovery and current.pid == item['pid']
        assert type(identity) is tuple and len(identity) == 2 and identity[0] == item['pid']
        assert type(identity[1]) in (int, float) and 0 < identity[1] < 253402300800
        assert current._ident == identity and current.create_time() == item['create_time']
        assert current.ppid() == item['ppid'] and current.uids().real == os.getuid()
        assert current.status() in ('running', 'sleeping', 'idle', 'stopped')
        assert current._proc.exe() == executable == python_path
    return verify

# Only this exact managed generation can observe the no-sample ABI child.
# Its private launch and the live supervisor precede renderer registry binding.
trace_pids = set()

def trace_startup(current, item, verify):
    stage = 'layout'
    try:
        assert trace_enabled and policy and database and observation['phase'] == 'work'
        assert bundle == os.path.join(home, 'Library/Application Support/Rieke OS/application-versions',
            'unsigned-testing/darwin-arm64/generations', trace_source['generation'], 'Disco.app')
        assert user_data == os.path.join(home, 'state') and preferences == os.path.join(home, '.rieke-os')
        backend = os.path.join(user_data, 'backend')
        resources = os.path.join(bundle, 'Contents/Resources')
        runtime = os.path.join(resources, 'runtime')
        entry = os.path.join(runtime, 'application/python/workspace_desktop.py')
        library = os.path.join(runtime, 'native/libdisco_trace_inflate.dylib')
        manifest = os.path.join(runtime, 'runtime-manifest.json')
        project = os.path.join(home, 'projects/synthetic-project')
        stage = 'child-environment'
        raw = psutil._psplatform.cext.proc_environ(item['pid'])
        assert type(raw) is str and raw == ''
        stage = 'child-argv'
        argv = current.cmdline()
        assert len(argv) == 7 and argv[:5] == [python_path, '-I', '-S', '-B', '-c'] and argv[6] == library
        assert hashlib.sha256(argv[5].encode()).hexdigest() == trace_source['script_sha256']
        stage = 'child-cwd'
        assert current.cwd() == runtime
        stage = 'child-endpoints'
        assert current.net_connections(kind='all') == []
        stage = 'child-descendants'
        assert current.children() == []
        stage = 'child-final'
        final = psutil.Process(item['pid'])
        assert final is not current
        verify(final, item, python_path)
        assert item['pid'] not in trace_pids and len(trace_pids) < 2
        trace_pids.add(item['pid'])

        # Verify each ancestor directly even if discovery has not reached
        # it yet. The consumer separately requires a matching inventory row.
        stage = 'lineage'
        chain = {}
        def ancestor(pid):
            assert type(pid) is int and 0 < pid < 2**31 and pid not in chain and pid != item['pid']
            proc = psutil.Process(pid)
            exe = os.path.join(bundle, 'Contents/MacOS/Disco') if pid == root_pid else python_path
            facts = (proc._ident, proc.create_time(), proc.ppid())
            assert proc.pid == pid and facts[0][0] == pid and type(facts[0]) is tuple and len(facts[0]) == 2
            assert all(type(n) in (int, float) and 0 < n < 253402300800 for n in (facts[0][1],facts[1]))
            assert type(facts[2]) is int and 0 < facts[2] < 2**31
            assert proc.uids().real == os.getuid() and proc.status() in ('running','sleeping','idle','stopped')
            assert proc._proc.exe() == exe
            env = proc.environ()
            assert type(env) is dict and env.get('HOME') == home
            assert env.get('RIEKE_PREFERENCES_DIR', os.path.join(home,'.rieke-os')) == preferences
            args = None if pid == root_pid else proc.cmdline()
            if args is not None:
                assert proc.cwd() == backend
            chain[pid] = (proc, facts, exe, args)
            return facts[2]
        parent_pid = item['ppid']
        above = ancestor(parent_pid)
        is_project = above != root_pid
        service_pid = above if is_project else parent_pid
        if is_project:
            assert ancestor(service_pid) == root_pid
        assert ancestor(root_pid) == os.getppid() and chain[root_pid][1][1] == root_created
        assert root_created <= chain[service_pid][1][1] <= chain[parent_pid][1][1] <= item['create_time']
        assert chain[root_pid][1][0][1] <= chain[service_pid][1][0][1] <= chain[parent_pid][1][0][1] <= current._ident[1]
        stage = 'service-argv'
        service = chain[service_pid][3]
        session, port = service[-1], service[6]
        def uuid(value):
            return re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}', value)
        def number(value, low):
            return re.fullmatch('[1-9][0-9]{0,4}',value) and low <= int(value) <= 65535
        assert uuid(session) and number(port,1024)
        assert service == [python_path, '-B', entry, '--host', '127.0.0.1', '--port', port,
            '--resources', resources, '--user-state', backend, '--manifest', manifest, '--session-id', session]
        if is_project:
            stage = 'project-argv'
            args = chain[parent_pid][3]
            assert number(args[11],1024) and args[11] != port and number(args[15],3)
            assert args == [python_path, entry, '--resources', resources, '--manifest', manifest, '--user-state', backend,
                '--session-id', session, '--port', args[11], '--project-dir', project, '--ready-fd', args[15]]
        stage = 'sealed-source'
        def read(filename, limit=1024*1024):
            assert os.path.realpath(filename) == filename
            with os.fdopen(os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
                info = os.fstat(stream.fileno())
                assert stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and 0 < info.st_size <= limit
                data = stream.read(limit+1)
                assert len(data) == info.st_size
                return data
        for filename, digest in [(python_path, trace_source['python_sha256']), (entry, database['desktop_sha256']),
                (os.path.join(runtime,'application/python/workspace_trace_native.py'), trace_source['source_sha256']),
                (library, trace_source['library_sha256'])]:
            assert hashlib.sha256(read(filename)).hexdigest() == digest
        stage = 'registry'
        def unique(pairs):
            result = dict(pairs)
            assert len(result) == len(pairs)
            return result
        def record(filename, optional=False):
            try:
                data = read(filename,65536)
            except FileNotFoundError:
                if optional: return None
                raise
            value = json.loads(data, object_pairs_hook=unique)
            assert type(value) is dict
            return value
        def exact(actual, expected):
            assert json.dumps(actual,sort_keys=True,allow_nan=False) == json.dumps(expected,sort_keys=True,allow_nan=False)
        for directory in [home, user_data, backend] + ([project] if is_project else []):
            info = os.lstat(directory)
            assert os.path.realpath(directory) == directory and stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid()
        registry = record(os.path.join(user_data,'desktop-service.json'), optional=not is_project)
        children = record(os.path.join(backend,'desktop-services.json'), optional=not is_project)
        expected = dict(pid=service_pid, port=int(port), executable=python_path, entry=entry, session_id=session,
            application_version='0.2.17', source_commit=database['source_commit'])
        services = []
        if is_project:
            identity = record(os.path.join(project,'project.json'))
            assert identity['format']=='recording-project' and type(identity['version']) is int and identity['version']==1
            assert uuid(identity['project_uuid']) and identity['project_uuid'] != session
            service_row = dict(pid=parent_pid,port=int(args[11]),executable=python_path,session_id=session,
                application_version='0.2.17',source_commit=database['source_commit'],workspace_formats=[1],
                database_compatibility=1,project_uuid=identity['project_uuid'],project_path=project,
                created_at=chain[parent_pid][1][0][1],bound=False)
            if children['services'][0]['bound'] is True:
                assert children['services'][0]['data_deferred'] is True
                service_row.update(bound=True,data_deferred=True)
            services.append(service_row)
            if 'services' in registry:
                assert service_row['bound']
                expected['services'] = services
        if registry is None:
            assert children is None
        else:
            exact(registry,expected)
        if children is not None:
            exact(children,dict(version=1,services=services,database_operations=[]))
        stage = 'lineage-final'
        for pid, (before,facts,exe,args) in chain.items():
            after = psutil.Process(pid)
            assert after is not before and after.pid == pid and (after._ident,after.create_time(),after.ppid()) == facts
            assert after.uids().real == os.getuid() and after.status() in ('running','sleeping','idle','stopped')
            assert after._proc.exe() == exe
            if args is not None:
                assert after.cmdline() == args and after.cwd() == backend
        return dict(operation='trace-abi-check', session=observation['session'], source_commit=database['source_commit'],
            parent_role='project' if is_project else 'service', parent_created=chain[parent_pid][1][1],
            service_pid=service_pid, service_created=chain[service_pid][1][1], empty_environment=True,
            registry_present=registry is not None, **trace_source)
    except Exception:
        raise RuntimeError('Bundled trace ABI proof unconfirmed: ' + stage) from None

class PythonIsolationError(RuntimeError):
    pass

def python_isolation(process, item, exe, verify):
    # Only entered after validating the discovery numbers and fresh image.
    # Never include environment values, exception text or dynamic type names.
    def failure(reason, error=None):
        if error is None:
            category = 'unavailable' if reason == 'environment-unavailable' else 'mismatch'
        elif isinstance(error, psutil.ZombieProcess):
            category = 'zombie'
        elif isinstance(error, psutil.NoSuchProcess):
            category = 'missing'
        elif isinstance(error, (psutil.AccessDenied, PermissionError)):
            category = 'denied'
        elif isinstance(error, OSError):
            category = 'os-error'
        elif isinstance(error, AssertionError):
            category = 'assertion'
        else:
            category = 'exception'
        detail = dict(stage='isolation', reason=reason, category=category,
                      pid=item['pid'], ppid=item['ppid'], created=item['create_time'])
        raise PythonIsolationError('Bundled Python snapshot unconfirmed: ' +
            json.dumps(detail, sort_keys=True, allow_nan=False)) from None
    try:
        env = observed_environment(process, item, exe, verify=verify, failure=failure, first_only_empty=trace_enabled)
        if trace_enabled and type(env) is dict and not env:
            return {}
        return checked_isolation(env, failure)
    except PythonIsolationError:
        raise
    except Exception as error:
        failure('environment-exception', error)

def discovered_row(process, item, exe, operation=None):
    assert item['pid'] not in python_snapshots, 'Bundled Python snapshot duplicated'
    if python_path is not None and exe == python_path == item['exe'] and operation is None:
        stage = 'identity'
        try:
            pid, ppid, created = item['pid'], item['ppid'], item['create_time']
            assert type(pid) is int and 0 < pid < 2**31 and pid == process.pid and pid != root_pid
            assert type(ppid) is int and 0 < ppid < 2**31
            assert type(created) in (int, float) and 0 < created < 253402300800
            assert pid not in python_snapshots
            identity = process._ident
            verify = python_verifier(process, identity)
            current = psutil.Process(pid)
            verify(current, item, exe)
            stage = 'isolation'
            isolation = python_isolation(current, item, exe, verify)
            if trace_enabled and isolation == {}:
                proof = trace_startup(current, item, verify)
                item = item.copy()
                python_snapshots[pid] = (identity, dict(pid=pid, ppid=ppid, created=created, executable=exe,
                    isolation={}, trace_startup=proof, ports=[], sockets=[], listeners=[]))
                return (process, item, exe, operation)
            stage = 'endpoints'
            network = endpoints(current)
            stage = 'singleton-proofs'
            assert not singleton_proofs(current, item, exe, network)
            stage = 'final-identity'
            final = psutil.Process(pid)
            assert final is not current
            verify(final, item, exe)
            item = item.copy()
            python_snapshots[pid] = (identity, dict(pid=pid, ppid=ppid, created=created,
                executable=exe, isolation=isolation, **network))
        except psutil.ZombieProcess:
            raise RuntimeError('Bundled Python snapshot zombie: ' + stage) from None
        except psutil.NoSuchProcess:
            raise RuntimeError('Bundled Python snapshot missing: ' + stage) from None
        except (psutil.AccessDenied, OSError, AssertionError, ValueError, AttributeError, TypeError, LookupError):
            raise RuntimeError('Bundled Python snapshot unconfirmed: ' + stage) from None
    return (process, item, exe, operation)

# The managed work probe inventories a single iterator. Keep the immutable
# discovery facts local even for rows whose parent has not appeared yet.
from types import MappingProxyType
census = {} if trace_enabled else None
def scan():
    for process in psutil.process_iter(['pid','ppid','create_time','exe']):
        item = process.info
        if census is not None:
            item = MappingProxyType({key:item.get(key) for key in ('pid','ppid','create_time','exe')})
            assert process.pid not in census, 'Duplicate PID in process census'
            census[process.pid] = (process, item)
        yield process, item

def census_image(exe):
    images = {'Contents/MacOS/Disco':'electron', 'Contents/Resources/runtime/mysql/bin/mysqld':'mysql',
              'Contents/Resources/runtime/python/bin/python3.11':'python'}
    for suffix, role in [('', 'helper'), (' (Renderer)', 'renderer'), (' (GPU)', 'gpu'), (' (Plugin)', 'plugin')]:
        name = 'Disco Helper' + suffix
        images['Contents/Frameworks/' + name + '.app/Contents/MacOS/' + name] = role
    return images.get(exe[len(bundle)+1:], 'other') if exe.startswith(bundle + os.sep) else 'other'

def require_metadata(process, item, ancestors=None):
    assert type(item['pid']) is int and 0 < item['pid'] < 2**31 and item['pid'] == process.pid
    assert type(item['ppid']) is int and 0 < item['ppid'] < 2**31 and item['pid'] != item['ppid']
    assert type(item['create_time']) in (int,float) and 0 < item['create_time'] < 253402300800
    image = item['exe']
    if type(image) is not str or not os.path.isabs(image):
        parent = ancestors[item['ppid']] if ancestors is not None else None
        detail = dict(stage='descendant' if parent else 'bundle',
            image='missing' if image is None else 'invalid' if type(image) is not str else 'empty' if not image else 'relative',
            parent_image=census_image(parent[2]) if parent else 'unknown',
            parent_is_root=item['ppid'] == root_pid, parent_is_root_child=bool(parent and parent[1]['ppid'] == root_pid),
            prior_pid=item['pid'] in prior_pids, prior_parent_pid=item['ppid'] in prior_pids)
        raise AssertionError('Missing owned executable: ' + json.dumps(detail, sort_keys=True, separators=(',', ':')))

# Capture the short-lived bundled version query immediately. It is only a
# candidate until the same census proves supervised or D2 retirement lineage.
def version_snapshot(discovery, item, exe, managed=False):
    assert item['exe'] == exe
    if managed:
        assert census is not None and trace_enabled and python_path
        assert discovery._ident[0] == item['pid'] and 0 < discovery._ident[1] < 253402300800
    else:
        helper = recovery['helper']
        assert recovery.get('seals') and item['create_time'] >= helper['created'] and item['ppid'] == helper['pid']
    runtime = os.path.join(bundle, 'Contents/Resources/runtime')
    assert exe in [os.path.join(runtime, 'mysql/bin', name) for name in ('mysqld', 'mysql', 'mysqldump')]
    def fresh():
        proc = psutil.Process(item['pid'])
        assert proc._ident == discovery._ident and proc.create_time() == item['create_time']
        assert proc.ppid() == item['ppid'] and proc._proc.exe() == exe
        assert proc.uids().real == proc.uids().effective == os.getuid()
        assert proc.status() in ('running','sleeping','idle')
        assert proc.cmdline() == [exe, '--no-defaults', '--version']
        return proc
    current = fresh()
    env = current.environ()
    if managed:
        isolation = checked_isolation(env)
    else:
        assert env.get('HOME') == home and env.get('RIEKE_PREFERENCES_DIR') == preferences
        isolation = dict(HOME=home, RIEKE_PREFERENCES_DIR=preferences)
    assert env.get('RIEKE_DESKTOP_RUNTIME') == runtime
    # subprocess.run inherits the source helper's anonymous stdin socketpair.
    import socket
    for connection in current.net_connections(kind='all'):
        assert connection.family == socket.AF_UNIX and not connection.laddr and not connection.raddr
        assert connection.status != psutil.CONN_LISTEN
    final = fresh()
    row = dict(pid=item['pid'], ppid=item['ppid'], created=item['create_time'], executable=exe,
        isolation=isolation, ports=[], listeners=[], sockets=[])
    if managed:
        assert final is not current and final is not discovery and current is not discovery
        again = final.environ()
        assert checked_isolation(again) == isolation and again.get('RIEKE_DESKTOP_RUNTIME') == runtime
        row['version_probe'] = True
    return row

def managed_mysql_snapshot(process, item, exe):
    # A real server or initialization command stays on the original full
    # observation path. Failure to read a candidate is never a classification.
    stage = 'environment'
    try:
        env = process.environ()
        stage = 'mysql-command'
        argv = process.cmdline()
        assert type(argv) is list and argv
        if argv != [exe, '--no-defaults', '--version']:
            return
        stage = 'mysql-version'
        row = version_snapshot(process, item, exe, managed=True)
        assert checked_isolation(env) == row['isolation']
        assert env.get('RIEKE_DESKTOP_RUNTIME') == os.path.join(bundle, 'Contents/Resources/runtime')
        mysql_versions[item['pid']] = row
    except Exception as error:
        # Retain only the fixed diagnostic category until parent discovery.
        mysql_failures.append((item, exe, stage, type(error)))

def verify_mysql_versions(live):
    for pid, row in mysql_versions.items():
        assert live[pid] == row and not any(item['ppid'] == pid for _, item in census.values()), 'MySQL version descendant'
        assert pid != root_pid and census[pid][1]['ppid'] == row['ppid']
        child = pid
        seen = set()
        while child != root_pid:
            parent = live[child]['ppid']
            if parent == root_pid:
                assert seen, 'MySQL version missing Python supervisor'
                break
            assert parent in live and parent not in seen, 'MySQL version lineage'
            seen.add(parent)
            ancestor = live[parent]
            assert ancestor['executable'] == census[parent][1]['exe'] == python_path and 'trace_startup' not in ancestor
            assert ancestor['created'] == census[parent][1]['create_time'] <= live[child]['created']
            assert ancestor['ppid'] == census[parent][1]['ppid']
            assert census[parent][0]._ident[1] <= census[child][0]._ident[1]
            child = parent

mysql_versions = {}
mysql_failures = []
version_row = None
mysql_images = {os.path.join(bundle, 'Contents/Resources/runtime/mysql/bin', name)
                for name in ('mysqld','mysql','mysqldump')}
rows = []
missing_quit_row = None
project_child_seen = False
for process, item in scan():
    try:
        if mysql and item['ppid'] == mysql['project']['pid']:
            project_child_seen = True
        if mysql and item['pid'] in (mysql['child']['pid'], mysql['project']['pid']) and quit_snapshot(item):
            assert missing_quit_row is None
            missing_quit_row = item.copy()
            continue
        if recovery and item['ppid'] == recovery['helper']['pid']:
            require_metadata(process, item)
        exe = os.path.realpath(item['exe'] or '')
        if item['pid'] != os.getpid() and exe.startswith(bundle + os.sep):
            if census is not None:
                require_metadata(process, item)
            if recovery and item['ppid'] == recovery['helper']['pid']:
                assert version_row is None
                version_row = version_snapshot(process, item, exe)
            elif census is not None and exe in mysql_images:
                managed_mysql_snapshot(process, item, exe)
            rows.append(discovered_row(process, item, exe))
    except psutil.NoSuchProcess:
        if census is not None:
            raise RuntimeError('Incomplete bundle census') from None
owned = {item['pid']: (process, item, exe, operation) for process, item, exe, operation in rows}
if census is not None:
    assert root_pid in owned and owned[root_pid][1]['create_time'] == root_created
if missing_quit_row is not None:
    quit_disappearance(missing_quit_row, owned)
# Discover children without exporting unrelated process metadata.
database_rows = []
absent_helpers = set()
changed = True
while changed:
    changed = False
    for process, item in (census.values() if census is not None else scan()):
        try:
            assert item['ppid'] not in trace_pids, 'Unexpected trace helper descendant'
            if census is None and item['pid'] in python_snapshots:
                try:
                    identity, prior = python_snapshots[item['pid']]
                    assert (item['exe'], item['ppid'], item['create_time']) == (prior['executable'], prior['ppid'], prior['created'])
                    assert process.pid == prior['pid'] and process._ident == identity
                    python_verifier(process, identity)(psutil.Process(prior['pid']), item, prior['executable'])
                except Exception:
                    raise RuntimeError('Bundled Python snapshot rediscovery unconfirmed') from None
            if mysql and item['ppid'] == mysql['project']['pid']:
                assert not project_absences, 'Child after project absence'
                project_child_seen = True
            if mysql and item['pid'] in (mysql['child']['pid'], mysql['project']['pid']) and quit_snapshot(item):
                quit_disappearance(item, owned)
                continue
            if process.pid in absent_helpers:
                continue
            if census is not None and item['ppid'] in owned:
                require_metadata(process, item, owned)
            if item['pid'] != os.getpid() and item['ppid'] in owned and item['pid'] not in owned:
                exe = os.path.realpath(item['exe'] or '')
                operation = None
                if not exe.startswith(bundle + os.sep):
                    if database and exe == '/usr/sbin/ioreg':
                        # Complete the short-lived helper's entire inventory
                        # immediately. Its PID/birth still goes to EXIT_PROBE.
                        assert len(database_rows) < 16, 'Database identity observation bound'
                        snapshot = database_identity_snapshot(item, owned)
                        database_rows.append(snapshot)
                        owned[item['pid']] = (process, item, exe, snapshot['database_identity'])
                        changed = True
                        continue
                    operation = maintenance_helper(item, exe, owned)
                    assert operation is not None, descendant_refusal(item, exe, owned[item['ppid']])
                row = discovered_row(process, item, exe, operation)
                rows.append(row); owned[item['pid']] = row; changed = True
        except MaintenanceChildAbsent:
            if census is not None:
                absent_helpers.add(process.pid)
        except psutil.NoSuchProcess:
            if census is not None:
                raise RuntimeError('Incomplete descendant census') from None
def census_refusal(item, exe, stage, error):
    # Discovery labels only. Never consult a disappearing process again or
    # treat a prior PID match as identity, lineage or proof of absence.
    pid, parent = item['pid'], item['ppid']
    detail = dict(image='mysql' if exe in mysql_images else census_image(exe), stage=stage,
        error='zombie' if issubclass(error, psutil.ZombieProcess) else 'missing' if error is psutil.NoSuchProcess else 'other',
        relationship='root' if pid == root_pid else 'root-child' if parent == root_pid else
            'owned-parent' if parent in owned else 'unanchored',
        prior_pid=pid in prior_pids, prior_parent_pid=parent in prior_pids)
    return 'Incomplete owned process census: ' + json.dumps(detail, sort_keys=True, separators=(',', ':'))

# D2 only. The separate witness checks the exact application commands.
# Retain digests inside the observer so no argument or credential is exported.
def recovery_shutdown_marker():
    # Production publishes this exact replacement after SQL SHUTDOWN.
    # A missing, incomplete or already unlinked runtime proves nothing.
    directory = os.path.join(home, 'projects/synthetic-project/database')
    filename = os.path.join(directory, 'native-runtime.json')
    try:
        parent = os.lstat(directory)
        assert os.path.realpath(directory) == directory and stat.S_ISDIR(parent.st_mode) and parent.st_uid == os.getuid()
        with os.fdopen(os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
            info = os.fstat(stream.fileno())
            assert stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o600
            assert info.st_nlink == 1 and 0 < info.st_size <= 65536
            data = stream.read(65537)
            assert len(data) == info.st_size and hashlib.sha256(data).hexdigest() == recovery['shutdown_sha256']
            final = os.fstat(stream.fileno())
            assert final.st_nlink == 1 and final.st_size == info.st_size and final.st_ctime_ns == info.st_ctime_ns
            assert os.path.samestat(info, os.lstat(filename)) and os.path.samestat(parent, os.lstat(directory))
            assert os.path.realpath(filename) == filename
    except (OSError, AssertionError):
        raise AssertionError('D2 database shutdown marker unconfirmed') from None

def recovery_inventory(live, anchors):
    assert sys.platform == 'darwin' and psutil.__version__ == '7.2.2'
    prior = recovery.get('seals')
    seals = {}
    reaper = psutil.Process(1)
    with reaper.oneshot():
        assert reaper.ppid() == 0 and reaper.name() == 'launchd'
        assert reaper.uids().real == reaper.uids().effective == 0
        assert reaper.status() in ('running', 'sleeping', 'idle')
        seals['reaper'] = reaper._proc.create_time(monotonic=True)
        assert seals['reaper'] == reaper._ident[1] > 0
    if prior:
        assert prior['reaper'] == seals['reaper']
    monitor = recovery['monitor']['pid']
    orphaned = monitor not in live
    assert prior or not orphaned
    for role in ('app', 'root', 'monitor', 'child', 'database'):
        facts = recovery[role]
        pid = facts['pid']
        if pid not in live:
            assert orphaned and role in ('monitor', 'database', 'child')
            assert pid not in census and not any(item['ppid'] == pid for _, item in census.values())
            try:
                psutil.Process(pid)
            except psutil.NoSuchProcess as error:
                assert type(error) is psutil.NoSuchProcess
            else:
                raise AssertionError('Unconfirmed recovery process absence')
            continue
        row = live[pid]
        adopted = orphaned and role in ('database', 'child')
        parent = 1 if adopted else facts['ppid']
        assert row['ppid'] == parent and row['created'] == facts['created'] and row['executable'] == facts['executable']
        assert row['isolation']['HOME'] == home and (row['isolation'].get('RIEKE_PREFERENCES_DIR') or os.path.join(home,'.rieke-os')) == preferences
        closing = role == 'database' and row['ports'] == [] and row['listeners'] == []
        if closing:
            assert prior and adopted and 'child' not in seals and 'database' in prior and not version_row, 'D2 database premature listener loss'
            original = prior['database']
            assert original[3] == [facts['port']] and original[4]
            remaining = prior.get('closing', original[4])
            assert set(row['sockets']) <= set(remaining), 'D2 database socket changed'
            recovery_shutdown_marker()
            seals['closing'] = row['sockets']
        elif 'port' in facts:
            assert role != 'database' or not prior or 'closing' not in prior, 'D2 database listener returned'
            exact = row['ports'] == [facts['port']] and row['listeners'] == [dict(host='127.0.0.1',port=facts['port'])]
            assert exact, 'D2 ' + role + (' listener changed' if row['ports'] or row['listeners'] else ' listener missing')
        if role == 'child':
            assert not row['ports'] and not row['listeners']
        if role in ('child', 'database'):
            assert not any(item['ppid'] == pid for _, item in census.values())
        current = psutil.Process(pid)
        assert current._ident == census[pid][0]._ident
        assert current.status() in ('running', 'sleeping', 'idle')
        assert current.uids().real == current.uids().effective == os.getuid()
        assert current._proc.exe() == facts['executable'] and current.ppid() == parent
        assert current.create_time() == facts['created']
        argv = current.cmdline()
        assert argv and all(type(arg) is str for arg in argv)
        birth = current._proc.create_time(monotonic=True)
        assert birth == current._ident[1] > 0
        if role == 'child':
            assert birth == facts['kernel_created']
        seals[role] = [birth, hashlib.sha256(json.dumps(argv).encode()).hexdigest(), row['isolation'], row['ports']]
        if role in ('child', 'database'):
            seals[role].append(row['sockets'])
        if closing:
            # Keep the original identity seal. Actual reduced endpoints stay
            # in the live row and cannot be restored in a later sample.
            assert seals[role][:3] == original[:3], 'D2 closing database identity changed'
            seals[role] = original
        if prior:
            assert prior[role] == seals[role]
        if adopted:
            anchors.add(pid)
    # Only the witnessed source helper may own the three sequential checks
    # in workspace_mysql_runtime._probe. It never anchors other descendants.
    helper = recovery['helper']
    pid = helper['pid']
    if not prior or version_row or 'closing' in seals:
        current = psutil.Process(pid)
        discovery, item = census[pid]
        assert current._ident == discovery._ident and current._ident[1] > 0
        assert current.create_time() == item['create_time'] == helper['created']
        assert current.ppid() == item['ppid'] == os.getppid() == helper['parent']
        assert current._proc.exe() == item['exe'] == helper['executable']
        assert current.status() in ('running','sleeping','idle')
        assert current.uids().real == current.uids().effective == os.getuid()
        assert current.cmdline() == helper['argv'] and current.cwd() == os.path.dirname(home)
        env = current.environ()
        assert env.get('HOME') == home and env.get('RIEKE_PREFERENCES_DIR') == preferences
        seals['helper'] = current._ident[1]
    else:
        seals['helper'] = prior['helper']
    if prior:
        assert prior['helper'] == seals['helper']
    if version_row:
        assert prior and orphaned and 'child' not in seals and 'database' in seals
        probe = version_row['pid']
        assert live[probe] == version_row and version_row['ppid'] == pid
        assert not any(item['ppid'] == probe for _, item in census.values())
        anchors.add(probe)
    return seals

if mysql_failures:
    raise RuntimeError(census_refusal(*mysql_failures[0])) from None
result = []
for process, item, exe, operation in rows:
    if item['pid'] in mysql_versions:
        assert not operation
        result.append(mysql_versions[item['pid']])
        continue
    if version_row and item['pid'] == version_row['pid']:
        assert not operation
        result.append(version_row)
        continue
    if item['pid'] in python_snapshots:
        result.append(python_snapshots.pop(item['pid'])[1])
        continue
    try:
        if census is not None and not operation:
            census_stage = 'initial-lookup'
            process = psutil.Process(item['pid'])
            census_stage = 'initial-status'
            assert process.status() not in (psutil.STATUS_ZOMBIE, psutil.STATUS_DEAD)
        census_stage = 'initial-identity'
        stable(process, item, exe)
        census_stage = 'environment'
        env = observed_environment(process, item, exe)
        isolation = {key: env.get(key) for key in ('HOME', 'RIEKE_PREFERENCES_DIR')}
        census_stage = 'endpoints'
        network = endpoints(process)
        refreshed = None
        try:
            census_stage = 'singleton-proofs'
            proofs = singleton_proofs(process, item, exe, network)
        except SingletonLinkMissing as missing:
            census_stage = 'singleton-refresh'
            refreshed = refresh_singleton(item, exe, network, missing)
            if refreshed is None: continue
            isolation, network, proofs = refreshed
        if operation:
            assert maintenance_helper(item, exe, owned, prior_operation=operation) == operation, 'Helper provenance changed during observation'
        if census is not None and not operation:
            census_stage = 'final-lookup'
            process = psutil.Process(item['pid'])
            census_stage = 'final-status'
            assert process.status() not in (psutil.STATUS_ZOMBIE, psutil.STATUS_DEAD)
        census_stage = 'final-identity'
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
        if census is not None and not operation:
            raise RuntimeError(census_refusal(item, exe, census_stage, type(error))) from None
        if operation:
            if isinstance(error, psutil.ZombieProcess):
                raise RuntimeError('Maintenance row zombie') from None
            try:
                maintenance_helper(item, exe, owned, prior_operation=operation, missing_row=True)
            except MaintenanceChildAbsent:
                pass
            else:
                raise RuntimeError('Maintenance identity unavailable but fresh child remains live') from None
if census is not None:
    # Every retained node must reach the same root, including rows discovered
    # before their parents. An absent maintenance child cannot own a subtree.
    live = {row['pid']:row for row in result + database_rows}
    missing = {event['pid'] for event in maintenance_absences}
    assert not any(item['ppid'] in missing for _, item in census.values()), 'Unverified maintenance descendant'
    assert set(prior_pids).intersection(census) <= live.keys() | missing, 'Previously owned PID escaped census'
    controller = os.getppid()
    assert controller > 1 and root_pid in live and live[root_pid]['ppid'] == controller
    # The same controller can concurrently own isolated bundled Python
    # readbacks alongside Electron. Only ordinary immediate Python rows qualify.
    anchors = {root_pid}
    verify_mysql_versions(live)
    if recovery is not None:
        recovery_seals = recovery_inventory(live, anchors)
    for pid, row in live.items():
        if row['ppid'] == controller and pid != root_pid:
            assert row['executable'] == python_path == census[pid][1]['exe'] and 'trace_startup' not in row
            anchors.add(pid)
    for pid in live:
        seen = set()
        while pid not in anchors:
            assert pid in live and pid not in seen, 'Unanchored owned process'
            seen.add(pid)
            pid = live[pid]['ppid']
assert not python_snapshots
assert all(row['ppid'] not in trace_pids for row in result + database_rows)
output = dict(rows=result + database_rows, singleton_refreshes=singleton_refreshes, maintenance_absences=maintenance_absences)
if recovery is not None:
    output['recovery'] = recovery_seals
if mysql_absences:
    output['mysql_absences'] = mysql_absences
if project_absences:
    output['project_absences'] = project_absences
print(json.dumps(output))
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
    if row.get('trace_startup') or row.get('version_probe'):
        try:
            psutil.Process(row['pid'])
        except Exception as error:
            if type(error) is psutil.NoSuchProcess:
                continue
            raise RuntimeError('MySQL version exit unconfirmed' if row.get('version_probe') else 'Trace ABI helper exit unconfirmed') from None
        raise RuntimeError('Recorded version probe PID remains or was reused' if row.get('version_probe') else 'Recorded trace ABI PID remains or was reused')
    try:
        p = psutil.Process(row['pid'])
        if row.get('mysql_quit') or row.get('project_quit') or row.get('recovery_child'):
            raise RuntimeError('Recorded database or project PID remains or was reused')
        if p.create_time() == row['created']:
            alive.append({'pid': row['pid'], 'created': row['created']})
    except psutil.NoSuchProcess as error:
        if (row.get('mysql_quit') or row.get('project_quit') or row.get('recovery_child')) and type(error) is not psutil.NoSuchProcess:
            raise RuntimeError('Recorded database or project PID exit unconfirmed') from None
        if row.get('database_identity') and isinstance(error, psutil.ZombieProcess):
            raise RuntimeError('Database identity helper exit unconfirmed') from None
print(json.dumps(alive))
`;

function within(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

// The reviewed ASAR contains supervisor.cjs byte-identical to the candidate.
// Keep admission opt-in separate from the runtime-store maintenance policy.
const DATABASE_SOURCE=Object.freeze({
  source_commit:'bb69c7ecc26a7db78d6192bedef2009fa41c051d',
  desktop_sha256:'eb49acd4ddf789c8ce3a5ccc860278724a97ef83c178201ca74481e128d1c5ab',
  mysql_sha256:'8ce6c92193bcb455ed8c2b87b4b24a58eff5256714cd34331abeafcdd9509d0e',
});
// Distinct by reference only. Identical discovery and isolation rules.
const RECOVERY_DATABASE_SOURCE=Object.freeze({...DATABASE_SOURCE});
const BARRIER_DATABASE_SOURCE=Object.freeze({...DATABASE_SOURCE});
async function databaseIdentityPolicy(gate,bundle,maskPrerequisites,verifiedRuntime) {
  const recovery=gate.version===8,barrier=gate.version===7||recovery;
  if(barrier){
    const {source_runtime:pin,driver}=gate.import_barrier||{};
    if(gate.format!=='disco-organization-execution-gate'||gate.scenario!==(recovery?'interrupted-import-recovery-v1':'import-barrier-feasibility-v1')||
       gate.parent_review!=='approved'||gate.status!=='passed'||!gate.quiet_window_reference||
       !(Date.parse(gate.valid_until)>Date.now())||!verifiedRuntime||pin?.version!=='3.11.13'||
       pin.psutil_version!=='7.2.2'||driver?.name!=='pymysql'||driver.version!=='1.2.3')return null;
    const authority=['owned-import-advisory-lock','scoped-import-wait-observation'];
    if(recovery){
      authority.push('single-owned-project-monitor-sigterm','recovery-health-and-drain','owned-native-database-retirement');
      const refs=gate.recovery_prerequisites;
      assert.ok(Array.isArray(refs)&&refs.length===2&&refs[0].path!==refs[1].path&&refs[0].sha256!==refs[1].sha256);
      for(const ref of refs){
        assert.deepEqual(Object.keys(ref).sort(),['path','sha256']);
        assert.ok(path.isAbsolute(ref.path));assert.match(ref.sha256,/^[a-f0-9]{64}$/);
      }
    }
    assert.deepEqual(gate.control_authority,authority);
    assert.deepEqual(verifiedRuntime,{python_sha256:pin.python_sha256,driver_version:driver.version,driver_files:driver.files});
  }
  if(gate.version===4){
    const pin=gate.writer_control?.source_runtime;
    if(gate.format!=='disco-organization-execution-gate'||gate.scenario!=='writer-drain-v1'||
       gate.parent_review!=='approved'||gate.status!=='passed'||!gate.quiet_window_reference||
       !(Date.parse(gate.valid_until)>Date.now())||!verifiedRuntime||pin?.version!=='3.11.13')return null;
    assert.deepEqual(gate.control_authority,['owned-recording-flock','strict-root-drain-once']);
    assert.deepEqual(verifiedRuntime,{version:pin.version,python_sha256:pin.python_sha256,
      psutil_version:pin.psutil_version,psutil_files:pin.psutil_files});
  }
  if(gate.version===6){
    if(gate.scenario!=='inclusion-mask-export-v1'||gate.parent_review!=='approved'||gate.status!=='passed'||
       !(Date.parse(gate.valid_until)>Date.now())||!Array.isArray(maskPrerequisites)||maskPrerequisites.length!==2)return null;
    assert.deepEqual(gate.control_authority,['ordinary-ui-mask-roundtrip','ordinary-ui-included-export']);
    assert.deepEqual(maskPrerequisites,gate.evidence.mask_roundtrip_pair);
  }
  if(![2,3,4,5,6,7,8].includes(gate.version)||gate.candidate_commit!==DATABASE_SOURCE.source_commit||
    gate.bundle_inventory_sha256!=='216c1b01f2d79ed7adec7642cbf7979707ca3c67c6eb4918948b50e3273a5a4d')return null;
  const resources=path.join(bundle,'Contents/Resources');
  const check=async(file,hash)=>{
    assert.equal(await fs.realpath(file),file);
    assert.ok((await fs.lstat(file)).isFile());
    assert.equal(createHash('sha256').update(await fs.readFile(file)).digest('hex'),hash,'Database identity source changed');
  };
  await check(path.join(gate.candidate_source_root,'desktop/supervisor.cjs'),'b61d6c1ead9d79e536b8119623108698012d8effef4d94208711b1c19a78e141');
  await check(path.join(resources,'app.asar'),'4f8c6dad1b174f6761887542d4f395c03226295499845466b87bcb4612f00822');
  for(const [name,hash] of [['workspace_desktop.py',DATABASE_SOURCE.desktop_sha256],['workspace_native_mysql.py',DATABASE_SOURCE.mysql_sha256],
    ['workspace_trace_native.py',TRACE_SOURCE.source_sha256]]){
    await check(path.join(gate.candidate_source_root,'python',name),hash);
    await check(path.join(resources,'runtime/application/python',name),hash);
  }
  await check(path.join(resources,'runtime/python/bin/python3.11'),TRACE_SOURCE.python_sha256);
  await check(path.join(resources,'runtime/native/libdisco_trace_inflate.dylib'),TRACE_SOURCE.library_sha256);
  return recovery?RECOVERY_DATABASE_SOURCE:barrier?BARRIER_DATABASE_SOURCE:DATABASE_SOURCE;
}
async function verifyDatabaseIdentity(row,rows,owner,observation){
  const proof=row.database_identity;
  assert.ok(owner.databaseIdentity===DATABASE_SOURCE&&proof&&!row.maintenance_operation);
  assert.deepEqual(Object.keys(row).sort(),['created','database_identity','executable','isolation','listeners','pid','ports','ppid','sockets']);
  assert.deepEqual(Object.keys(row.isolation).sort(),['HOME','RIEKE_PREFERENCES_DIR']);
  assert.equal(rows.filter(item=>item.pid===row.pid).length,1);
  assert.ok(Number.isFinite(row.created)&&row.created>0&&row.pid>0);
  assert.deepEqual(Object.keys(proof).sort(),['operation','project_created','service_created','service_pid','session','source_commit']);
  assert.equal(proof.operation,'database-machine-identity');assert.equal(proof.session,observation.session);
  assert.equal(proof.source_commit,DATABASE_SOURCE.source_commit);
  assert.equal(row.executable,'/usr/sbin/ioreg');
  assert.ok([row.ports,row.sockets,row.listeners].every(items=>Array.isArray(items)&&!items.length));
  const python=await fs.realpath(path.join(owner.bundle,'Contents/Resources/runtime/python/bin/python3.11'));
  const ancestor=(pid,created,exe)=>{
    const matches=rows.filter(item=>item.pid===pid);
    assert.equal(matches.length,1);const parent=matches[0];
    assert.ok(Number.isFinite(created)&&created>0&&parent.created===created&&parent.executable===exe);
    assert.ok(!parent.maintenance_operation&&!parent.database_identity);return parent;
  };
  const project=ancestor(row.ppid,proof.project_created,python);
  const service=ancestor(proof.service_pid,proof.service_created,python);
  const root=ancestor(owner.rootPid,owner.rootCreated,path.join(owner.bundle,'Contents/MacOS/Disco'));
  assert.ok(project.ppid===service.pid&&service.ppid===root.pid);
  assert.equal(new Set([row.pid,project.pid,service.pid,root.pid]).size,4);
  assert.ok(row.created>=project.created&&project.created>=service.created&&service.created>=root.created);
}

function verifyTraceStartup(row,rows,owner,observation) {
  const proof=row.trace_startup;
  const keys=(value,expected)=>assert.ok(value&&require('node:util').isDeepStrictEqual(Object.keys(value).sort(),expected.split(' ')),'Unexpected trace observation shape');
  const pid=n=>Number.isInteger(n)&&n>0&&n<2**31;
  const birth=n=>Number.isFinite(n)&&n>0&&n<253402300800;
  assert.ok(owner.databaseIdentity===DATABASE_SOURCE&&owner.maintenance&&observation.trace_enabled===true&&observation.phase==='work');
  assert.ok(owner.bundle===path.join(owner.home,'Library/Application Support/Rieke OS/application-versions',
    'unsigned-testing/darwin-arm64/generations',TRACE_SOURCE.generation,'Disco.app'));
  assert.ok(owner.userData===path.join(owner.home,'state')&&owner.preferences===path.join(owner.home,'.rieke-os'));
  keys(row,'created executable isolation listeners pid ports ppid sockets trace_startup');
  keys(proof,'empty_environment generation library_sha256 operation parent_created parent_role python_sha256 registry_present script_sha256 service_created service_pid session source_commit source_sha256');
  assert.ok(proof.operation==='trace-abi-check'&&proof.session===observation.session&&proof.source_commit===DATABASE_SOURCE.source_commit);
  assert.ok(Object.entries(TRACE_SOURCE).every(([key,value])=>proof[key]===value));
  assert.ok(proof.empty_environment===true&&row.isolation&&typeof row.isolation==='object'&&!Array.isArray(row.isolation)&&!Object.keys(row.isolation).length);
  assert.ok(['service','project'].includes(proof.parent_role)&&typeof proof.registry_present==='boolean');
  assert.ok(proof.parent_role==='service'||proof.registry_present);
  assert.ok([row.ports,row.listeners,row.sockets].every(list=>Array.isArray(list)&&!list.length));
  const python=path.join(owner.bundle,'Contents/Resources/runtime/python/bin/python3.11');
  assert.ok(row.executable===python&&pid(row.pid)&&birth(row.created));
  assert.ok(rows.filter(r=>r.pid===row.pid).length===1&&!rows.some(r=>r.ppid===row.pid));
  const ancestor=(id,created,exe)=>{
    const matches=rows.filter(r=>r.pid===id);
    assert.ok(matches.length===1&&pid(id)&&birth(created));
    const a=matches[0];
    assert.ok(a.created===created&&a.executable===exe&&!a.trace_startup&&!a.database_identity&&!a.maintenance_operation);
    assert.ok(a.isolation.HOME===owner.home&&(a.isolation.RIEKE_PREFERENCES_DIR??path.join(owner.home,'.rieke-os'))===owner.preferences);
    return a;
  };
  const root=ancestor(owner.rootPid,owner.rootCreated,path.join(owner.bundle,'Contents/MacOS/Disco'));
  const service=ancestor(proof.service_pid,proof.service_created,python);
  const parent=ancestor(row.ppid,proof.parent_created,python);
  assert.ok(root.ppid===process.pid&&service.ppid===root.pid);
  assert.ok(proof.parent_role==='project'?parent.ppid===service.pid&&parent!==service:parent===service);
  assert.ok(row.created>=parent.created&&parent.created>=service.created&&service.created>=root.created);
  assert.equal(new Set([root.pid,service.pid,parent.pid,row.pid]).size,proof.parent_role==='project'?4:3);
  assert.ok(rows.filter(r=>r.trace_startup&&r.ppid===row.ppid).length===1);
  for(const prior of owner.records.values()) {
    assert.ok(prior.ppid!==row.pid,'Trace child contradicts earlier inventory');
    if(prior.pid===row.pid)assert.ok(require('node:util').isDeepStrictEqual(prior,row),'Trace helper identity changed');
    if(prior.trace_startup&&prior.ppid===row.ppid)assert.ok(prior.pid===row.pid,'Repeated trace helper');
  }
}

function verifyMysqlVersion(row,rows,owner,observation) {
  assert.ok(observation.trace_enabled&&observation.phase==='work'&&row.version_probe===true);
  assert.deepEqual(Object.keys(row).sort(),['created','executable','isolation','listeners','pid','ports','ppid','sockets','version_probe']);
  const runtime=path.join(owner.bundle,'Contents/Resources/runtime');
  assert.ok(['mysql','mysqld','mysqldump'].some(name=>row.executable===path.join(runtime,'mysql/bin',name)));
  assert.ok(Number.isFinite(row.created)&&row.created>0&&Number.isInteger(row.pid)&&row.pid>1);
  for(const key of ['ports','listeners','sockets'])assert.deepEqual(row[key],[]);
  assert.ok(!rows.some(r=>r.ppid===row.pid)&&row.ppid!==owner.rootPid);
  const seen=new Set([row.pid]);
  let child=row;
  while(child.ppid!==owner.rootPid){
    const parent=rows.find(r=>r.pid===child.ppid);
    assert.ok(parent&&!seen.has(parent.pid)&&parent.executable===path.join(runtime,'python/bin/python3.11')&&
      !parent.trace_startup&&parent.created<=child.created,'MySQL version supervisor unconfirmed');
    seen.add(parent.pid);child=parent;
  }
  assert.ok(rows.some(r=>r.pid===owner.rootPid&&r.created===owner.rootCreated&&r.created<=child.created&&
    r.executable===path.join(owner.bundle,'Contents/MacOS/Disco')&&r.ppid===process.pid));
}

class OwnedProcesses {
  #barrierTiming;
  #recoveryEnabled;
  #recovery;
  #retired=false;
  constructor({python, bundle, home, preferences, userData, env, maintenance=null, databaseIdentity=null}) {
    this.#recoveryEnabled=databaseIdentity===RECOVERY_DATABASE_SOURCE;
    this.#barrierTiming=databaseIdentity===BARRIER_DATABASE_SOURCE||this.#recoveryEnabled;
    if(this.#barrierTiming)databaseIdentity=DATABASE_SOURCE;
    assert.ok(databaseIdentity===null||databaseIdentity===DATABASE_SOURCE);this.databaseIdentity=databaseIdentity;
    Object.assign(this, {python, bundle, home, preferences, userData, env, maintenance});
    if(maintenance!==null) {
      assert.deepEqual(Object.keys(maintenance),['runtime_store_sha256']);
      assert.match(maintenance.runtime_store_sha256,/^[a-f0-9]{64}$/);
    }
    this.records = new Map(); this.ports = new Set(); this.listeners=new Map(); this.sockets = new Set();
    this.verifiedExternalSockets = new Set();
    this.singletonProofs = new Map();this.singletonRefreshes=[];this.maintenanceAbsences=[];this.mysqlAbsences=[];this.projectAbsences=[];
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
    if(this.databaseIdentity)observation.database_identity=this.databaseIdentity;
    if(this.rootPid&&this.maintenance&&this.databaseIdentity&&observation.phase==='work'){
      observation.trace_enabled=true;
      if(this.#recovery)observation.recovery=this.#recovery;
      observation.prior_pids=[...this.records.values()].map(row=>row.pid);
    }
    if(this.#barrierTiming&&this.maintenance&&this.rootPid&&observation.phase==='quitting'&&observation.singletons.length)
      observation.barrier_quit=true;
    if(this.rootPid&&this.mysqlInventory&&!this.#retired&&observation.phase==='quitting')observation.mysql_quit=this.mysqlPermit();
    const {stdout} = await run(this.python, ['-I', '-B', '-c', PROBE, this.bundle, this.home,
      this.preferences, String(this.rootPid),String(this.rootCreated),JSON.stringify(this.maintenance),this.userData||'',
      JSON.stringify(observation)], {env:this.env, timeout:10000, maxBuffer:4*1024*1024});
    const result = JSON.parse(stdout);
    const recovery=result.recovery;
    if(observation.recovery){
      assert.ok(recovery&&recovery.app&&recovery.root);
      delete result.recovery;
    }
    let disappearance=null;
    const projectMissing=Object.hasOwn(result,'project_absences');
    if(projectMissing||Object.hasOwn(result,'mysql_absences')){
      const key=projectMissing?'project_absences':'mysql_absences';
      const proof=observation.mysql_quit;
      assert.ok(proof&&this.projectAbsences.length===0&&this.mysqlPermit()===proof);
      assert.ok(projectMissing?!Object.hasOwn(result,'mysql_absences'):this.mysqlAbsences.length===0);
      const {pid,ppid,created}=projectMissing?proof.project:proof.child;
      const absent=new Set([pid,proof.child.pid]);
      const expected={session:observation.session,pid,ppid,created,verified_missing:true,
        parent_created:projectMissing?proof.service.created:proof.project.created};
      const field=projectMissing?'registry_timing':'runtime_timing';
      const labels=projectMissing?['already-empty','replaced-at-registration','replacement-notified']:
        ['already-unlinked','unlinked-at-registration','unlink-notified'];
      const timing=result[key]?.[0]?.[field];
      assert.ok(labels.includes(timing));
      const {timeout_ms,elapsed_ms}=result[key][0];
      assert.ok(Number.isInteger(timeout_ms)&&timeout_ms>=0&&timeout_ms<=200);
      assert.equal(timeout_ms>0,timing===labels[2]);
      assert.ok(Number.isInteger(elapsed_ms)&&elapsed_ms>=0&&elapsed_ms<250);
      Object.assign(expected,{[field]:timing,timeout_ms,elapsed_ms});
      if(projectMissing)Object.assign(expected,{database_pid:proof.child.pid,database_created:proof.child.created,database_verified_missing:true});
      assert.ok(require('node:util').isDeepStrictEqual(result[key],[expected]),'Invalid Quit disappearance evidence');
      assert.ok(![...result.rows,...result.maintenance_absences].some(row=>absent.has(row.pid)||absent.has(row.ppid)));
      for(const prior of projectMissing?[proof.root,proof.service]:[proof.root,proof.service,proof.project]){
        const matches=result.rows.filter(row=>row.pid===prior.pid);
        assert.equal(matches.length,1);
        const current=matches[0],old=this.records.get(prior.pid+':'+prior.created);
        assert.ok(current.created===prior.created&&current.ppid===prior.ppid&&current.executable===old.executable);
      }
      disappearance=result[key][0];
      delete result[key];
    }
    assert.deepEqual(Object.keys(result).sort(),['maintenance_absences','rows','singleton_refreshes']);
    assert.ok(Array.isArray(result.maintenance_absences)&&result.maintenance_absences.length<=16,'Bounded maintenance absence records required');
    const rows=result.rows;assert.ok(Array.isArray(rows)&&Array.isArray(result.singleton_refreshes));
    if(this.#retired){
      const gone=[this.#recovery.monitor.pid,this.#recovery.child.pid,this.#recovery.database.pid];
      assert.ok(![...rows,...result.maintenance_absences].some(row=>gone.includes(row.pid)||gone.includes(row.ppid)),
        'Retired recovery PID reappeared');
    }
    if(this.projectAbsences.length){
      const event=this.projectAbsences[0],gone=new Set([event.pid,event.database_pid]);
      assert.ok(![...rows,...result.maintenance_absences].some(row=>gone.has(row.pid)||gone.has(row.ppid)),'Project or database PID reappeared');
    }
    if(this.mysqlAbsences.length)assert.ok(!rows.some(row=>row.pid===this.mysqlAbsences[0].pid),'MySQL PID reappeared');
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
      const notice=event.exit_notification;
      assert.deepEqual(Object.keys(notice).sort(),['result','timeout_ms']);
      assert.ok(['not-started','exit-notified','timeout'].includes(notice.result));
      if(observation.barrier_quit){
        assert.equal(event.settle_ms,notice.result==='exit-notified'?15:0);
        assert.ok(Number.isInteger(event.elapsed_ms)&&event.elapsed_ms>=event.settle_ms&&event.elapsed_ms<250);
      }else assert.ok(!Object.hasOwn(event,'settle_ms')&&!Object.hasOwn(event,'elapsed_ms'));
      assert.ok(Number.isInteger(notice.timeout_ms)&&notice.timeout_ms<=(observation.barrier_quit?180:100)&&
        (notice.result==='not-started'?notice.timeout_ms===0:notice.timeout_ms>0));
      const absent=event.status==='fresh-root-absent';
      assert.equal(rows.some(row=>row.pid===event.pid),!absent);
      if(notice.result!=='timeout')assert.ok(absent&&event.refresh_endpoints===null);
      if(!absent)assert.ok(event.refresh_endpoints);
      for(const history of [event.historical_endpoints,...(event.refresh_endpoints===null?[]:[event.refresh_endpoints])]){
        for(const socket of history.sockets) {
          assert.ok(path.isAbsolute(socket)&&(within(path.dirname(this.home),socket)||socket===prior.socket||socket===prior.canonical_socket),
            'Refresh cannot discard an unproved external socket');
        }
        assert.ok(history.listeners.every(row=>['127.0.0.1','::1'].includes(row.host)&&Number.isInteger(row.port)&&row.port>0&&row.port<=65535));
        assert.deepEqual(history.ports,[...new Set(history.listeners.map(row=>row.port))].sort((a,b)=>a-b));
        this.retainEndpoints(history);
      }
      this.singletonRefreshes.push(event);
    }
    if(observation.trace_enabled){
      const prior=new Map([...this.records.values()].map(row=>[row.pid,row]));
      assert.equal(new Set(rows.map(row=>row.pid)).size,rows.length,'Duplicate owned PID');
      for(const event of result.maintenance_absences){
        const previous=prior.get(event.pid);
        if(previous)assert.ok(previous.created===event.created&&previous.ppid===event.ppid&&
          previous.maintenance_operation&&createHash('sha256').update(previous.executable).digest('hex')===event.executable_sha256,
          'Absent helper identity changed');
      }
      for(const row of rows){
        const previous=prior.get(row.pid);
        if(!previous)continue;
        const permit=observation.recovery;
        const adopted=permit?.seals&&!this.#retired&&previous.ppid===permit.monitor.pid&&row.ppid===1&&
          [permit.child.pid,permit.database.pid].includes(row.pid)&&!rows.some(r=>r.pid===permit.monitor.pid);
        assert.ok(previous.created===row.created&&(previous.ppid===row.ppid||adopted)&&previous.executable===row.executable&&
          previous.maintenance_operation===row.maintenance_operation&&previous.version_probe===row.version_probe&&!!previous.trace_startup===!!row.trace_startup&&
          !!previous.database_identity===!!row.database_identity,'Owned process identity or role changed');
      }
    }
    for(const prior of this.records.values())if(prior.version_probe)
      assert.ok(!rows.some(row=>row.ppid===prior.pid||(row.pid===prior.pid&&!row.version_probe)),
        'Prior MySQL version probe reclassified or acquired child');
    // Validate special rows against the entire same-sample graph before
    // recording anything. A later ordinary Python row cannot erase a proof.
    for(const row of rows) {
      if(Object.hasOwn(row,'version_probe'))verifyMysqlVersion(row,rows,this,observation);
      if(Object.hasOwn(row,'trace_startup'))verifyTraceStartup(row,rows,this,observation);
      else for(const prior of this.records.values())if(prior.trace_startup)
        assert.ok(prior.pid!==row.pid&&prior.pid!==row.ppid,'Prior trace helper reclassified or acquired child');
    }
    for (const row of rows) {
      if(row.trace_startup){
        this.records.set(row.pid+':'+row.created,row);
        continue;
      }
      if(this.records.get(row.pid+':'+row.created)?.database_identity)
        assert.deepEqual(row.database_identity,this.records.get(row.pid+':'+row.created).database_identity);
      assert.ok(row.created > 0 && Number.isInteger(row.pid));
      if(Object.hasOwn(row,'database_identity'))await verifyDatabaseIdentity(row,rows,this,observation);
      else if(row.maintenance_operation) {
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
    if(observation.recovery){
      const permit=observation.recovery;
      for(const role of ['app','root','monitor','child','database']){
        const row=rows.find(r=>r.pid===permit[role].pid);
        assert.equal(!!row,!!recovery[role]);
        if(!permit.seals)assert.ok(row);
        else if(row)assert.deepEqual(recovery[role],permit.seals[role]);
      }
      assert.ok(Number.isFinite(recovery.helper)&&recovery.helper>0);
      if(permit.seals){
        assert.equal(recovery.helper,permit.seals.helper);
        assert.equal(recovery.reaper,permit.seals.reaper);
      }
      const db=rows.find(r=>r.pid===permit.database.pid);
      if(Object.hasOwn(recovery,'closing')){
        assert.ok(permit.seals?.database&&db&&db.ppid===1&&!recovery.monitor&&!recovery.child&&!this.#retired);
        assert.ok(!db.ports.length&&!db.listeners.length&&!rows.some(r=>r.ppid===permit.helper.pid));
        assert.deepEqual(db.sockets,recovery.closing);
        const remaining=permit.seals.closing??permit.seals.database[4];
        assert.ok(db.sockets.every(socket=>remaining.includes(socket)));
      }else if(db){
        assert.ok(!permit.seals?.closing&&db.ports.length===1&&db.ports[0]===permit.database.port);
        assert.deepEqual(db.listeners,[{host:'127.0.0.1',port:permit.database.port}]);
      }
      const versions=rows.filter(r=>r.ppid===permit.helper.pid);
      assert.ok(versions.length<=1);
      for(const row of versions){
        assert.ok(permit.seals&&!recovery.monitor&&!recovery.child&&recovery.database&&!this.#retired);
        const names=['mysqld','mysql','mysqldump'];
        assert.equal(path.dirname(row.executable),path.dirname(permit.database.executable));
        const index=names.indexOf(path.basename(row.executable));
        assert.ok(index>=0&&(!permit.lastVersion||index>permit.lastVersion.index||
          (index===permit.lastVersion.index&&permit.lastVersion.pid===row.pid)));
        assert.ok(!row.ports.length&&!row.sockets.length&&!row.listeners.length&&!rows.some(r=>r.ppid===row.pid));
        permit.lastVersion={index,pid:row.pid};
      }
      permit.seals=recovery; // A missing role can never return.
    }
    this.maintenanceAbsences.push(...result.maintenance_absences);
    if(disappearance)(projectMissing?this.projectAbsences:this.mysqlAbsences).push(disappearance);
    if(this.databaseIdentity&&observation.phase==='work')this.lastInventory=rows;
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
    const sockets=[runtime.socket,path.join(await fs.realpath(directory),'mysql.sock')];
    if(this.databaseIdentity){
      try{await this.sealMysqlInventory(project,projectUuid,runtime,sockets);}
      catch{throw Error('Prior MySQL process inventory unconfirmed');}
    }
    for(const filename of sockets) {
      this.verifiedExternalSockets.add(filename);this.sockets.add(filename);
    }
  }
  async sealMysqlInventory(project,projectUuid,runtime,sockets) {
    assert.equal(this.observationPhase,'work');
    assert.equal(project,path.join(this.home,'projects/synthetic-project'));
    assert.equal(await fs.realpath(project),project);
    assert.equal(this.userData,path.join(this.home,'state'));
    assert.equal(this.preferences,path.join(this.home,'.rieke-os'));
    const read=async file=>{
      const stat=await fs.lstat(file);
      assert.ok(stat.isFile()&&stat.uid===process.getuid()&&stat.size<=65536);
      assert.equal(await fs.realpath(file),file);
      const {O_RDONLY,O_NOFOLLOW,O_NONBLOCK}=require('node:fs').constants;
      return fs.readFile(file,{flag:O_RDONLY|O_NOFOLLOW|O_NONBLOCK});
    };
    const rows=this.lastInventory;
    const registry=JSON.parse(await read(path.join(this.userData,'desktop-service.json')));
    const backendBytes=await read(path.join(this.userData,'backend/desktop-services.json'));
    const backend=JSON.parse(backendBytes);
    const resources=path.join(this.bundle,'Contents/Resources/runtime');
    const python=path.join(resources,'python/bin/python3.11'),mysqld=path.join(resources,'mysql/bin/mysqld');
    assert.equal(runtime.executable,mysqld);assert.equal(runtime.version,1);assert.equal(runtime.bootstrap,false);
    assert.equal(sockets[1],'/private'+sockets[0]);
    assert.ok(Number.isInteger(runtime.port)&&Number.isInteger(registry.port)&&Number.isInteger(backend.services[0].port));
    assert.equal(await fs.realpath(mysqld),mysqld);
    assert.match(registry.session_id,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const identity=(pid,exe,port)=>{
      assert.ok(Number.isInteger(pid)&&pid>0&&pid<2**31);
      const matches=rows.filter(r=>r.pid===pid);
      assert.equal(matches.length,1);
      const row=matches[0];
      assert.ok(Number.isInteger(row.ppid)&&row.ppid>0&&row.ppid<2**31&&Number.isFinite(row.created)&&row.created>0);
      assert.ok(row.executable===exe&&!row.maintenance_operation&&!row.database_identity);
      assert.ok(row.isolation.HOME===this.home&&(row.isolation.RIEKE_PREFERENCES_DIR??path.join(this.home,'.rieke-os'))===this.preferences);
      if(port!==undefined){
        assert.ok(Number.isInteger(port)&&port>=1024&&port<=65535);
        assert.deepEqual(row.ports,[port]);assert.deepEqual(row.listeners,[{host:'127.0.0.1',port}]);
      }
      return {pid,ppid:row.ppid,created:row.created,...(port!==undefined?{port}:{})};
    };
    const child=identity(runtime.pid,mysqld,runtime.port);
    assert.equal(child.created,runtime.process_created);
    const observed=rows.find(r=>r.pid===child.pid).sockets;
    assert.ok(observed.length&&observed.every(socket=>sockets.includes(socket)));
    const root=identity(this.rootPid,path.join(this.bundle,'Contents/MacOS/Disco'));
    assert.equal(root.created,this.rootCreated);
    const service=identity(registry.pid,python,registry.port);
    const parent=identity(child.ppid,python,backend.services[0].port);
    assert.ok(service.ppid===root.pid&&parent.ppid===service.pid);
    assert.equal(new Set([service.port,parent.port,child.port]).size,3);
    assert.ok(root.created<=service.created&&service.created<=parent.created&&parent.created<=child.created);
    const common={executable:python,session_id:registry.session_id,application_version:'0.2.17',source_commit:DATABASE_SOURCE.source_commit};
    const services=[{...common,pid:parent.pid,port:parent.port,project_uuid:projectUuid,project_path:project,
      created_at:parent.created,workspace_formats:[1],database_compatibility:1,bound:true,data_deferred:true}];
    // Compare without serializing unrelated service contents into failures.
    const same=require('node:util').isDeepStrictEqual;
    assert.ok(same(registry,{...common,pid:service.pid,port:service.port,entry:path.join(resources,'application/python/workspace_desktop.py'),services}));
    assert.ok(same(backend,{version:1,services,database_operations:[]}));
    // Bind the exact changes made by workspace_native_mysql._write. Keep
    // private record contents out of the process observer and its receipts.
    const native=async name=>{
      const file=path.join(project,'database',name),stat=await fs.lstat(file);
      assert.ok(stat.nlink===1&&(stat.mode&0o7777)===0o600);
      return (await read(file)).toString('utf8');
    };
    const live=await native('native-runtime.json'),dirty=await native('native-owner.json');
    assert.match(runtime.instance_uuid,/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.ok(typeof runtime.machine_id==='string'&&/^[0-9a-f]{64}$/.test(runtime.machine_id));
    assert.ok(same(Object.keys(runtime).sort(),['argv','bootstrap','executable','instance_uuid','machine_id','pid','port',
      'process_created','project_path','project_uuid','socket','version']));
    assert.ok(Array.isArray(runtime.argv)&&runtime.argv[0]===mysqld);
    assert.ok(same(JSON.parse(live),runtime)&&live.endsWith('}\n'));
    assert.ok(same(JSON.parse(dirty),{version:1,project_uuid:projectUuid,instance_uuid:runtime.instance_uuid,
      mysql_series:'8.4',clean_shutdown:false,last_project_path:project,machine_id:runtime.machine_id}));
    const clean=dirty.replace('"clean_shutdown": false','"clean_shutdown": true');
    assert.ok(clean!==dirty&&JSON.parse(clean).clean_shutdown===true);
    const proof={session:this.observationSession,source_commit:DATABASE_SOURCE.source_commit,root,service,project:parent,child,
      shutdown_sha256:createHash('sha256').update(live.slice(0,-2)+', "shutdown_requested": true}\n').digest('hex'),
      clean_sha256:createHash('sha256').update(clean).digest('hex'),
      registry_sha256:createHash('sha256').update(backendBytes).digest('hex'),
      service_session_sha256:createHash('sha256').update(registry.session_id).digest('hex')};
    const sealed={proof,sockets,project,projectUuid,projectSockets:[...rows.find(row=>row.pid===parent.pid).sockets]};
    if(this.mysqlInventory)assert.deepEqual(this.mysqlInventory,sealed);
    this.mysqlInventory=sealed;
  }
  async armRecovery(binding,child,jobUuid,control){
    if(this.pending)await this.pending;
    assert.ok(this.#recoveryEnabled&&!this.#recovery&&this.maintenance&&this.observationPhase==='work');
    assert.deepEqual(this.errors,[]);
    const {proof}=this.mysqlInventory;
    assert.equal(proof.session,this.observationSession);
    assert.equal(proof.root.pid,this.rootPid);assert.equal(proof.root.created,this.rootCreated);
    assert.equal(binding.bundle,this.bundle);assert.equal(binding.user_data,this.userData);
    const digest=value=>createHash('sha256').update(value).digest('hex');
    assert.equal(digest(binding.session_id),proof.service_session_sha256);
    assert.match(jobUuid,/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
    const python=path.join(this.bundle,'Contents/Resources/runtime/python/bin/python3.11');
    assert.match(proof.shutdown_sha256,/^[a-f0-9]{64}$/);
    const permit={jobUuid,session:binding.session_id,shutdown_sha256:proof.shutdown_sha256};
    for(const [role,facts,executable] of [['app',proof.root,path.join(this.bundle,'Contents/MacOS/Disco')],
      ['root',proof.service,python],['monitor',proof.project,python],
      ['database',proof.child,path.join(this.bundle,'Contents/Resources/runtime/mysql/bin/mysqld')]]){
      const {ppid,...identity}=facts;
      assert.deepEqual(binding[role],{...identity,executable});
      permit[role]={...facts,executable};
    }
    assert.equal(permit.app.ppid,process.pid);
    assert.equal(permit.root.ppid,permit.app.pid);assert.equal(permit.monitor.ppid,permit.root.pid);
    assert.equal(permit.database.ppid,permit.monitor.pid);
    assert.equal(child.executable_path_sha256,digest(python));
    assert.ok(Number.isInteger(child.pid)&&child.pid>1&&child.pid<2**31&&Number.isFinite(child.created)&&
      child.created>=permit.database.created&&Number.isFinite(child.kernel_created)&&child.kernel_created>0);
    permit.child={pid:child.pid,created:child.created,kernel_created:child.kernel_created,ppid:permit.monitor.pid,executable:python};
    assert.equal(new Set([permit.app,permit.root,permit.monitor,permit.child,permit.database].map(r=>r.pid)).size,5);
    const {identity,helperAnchor,pin,fixtureRoot,projectPath,projectUuid}=control;
    assert.equal(control.gate.version,8);assert.equal(control.gate.scenario,'interrupted-import-recovery-v1');
    assert.deepEqual(control.binding,binding);assert.deepEqual(control.scientificChild,child);
    assert.equal(control.job.job_uuid,jobUuid);assert.equal(control.closed,false);
    assert.equal(fixtureRoot,path.dirname(this.home));assert.equal(projectPath,this.mysqlInventory.project);
    assert.equal(projectUuid,this.mysqlInventory.projectUuid);
    assert.equal(identity.pid,control.child.pid);assert.equal(identity.uid,process.getuid());
    assert.equal(identity.parent,process.pid);assert.equal(identity.executable,pin.python_realpath);
    assert.deepEqual(helperAnchor,{pid:identity.pid,created:identity.created,parent:process.pid,identity_verified:true});
    assert.ok(Number.isInteger(identity.pid)&&identity.pid>1&&identity.created>0&&identity.created<=child.created);
    assert.ok(![permit.app,permit.root,permit.monitor,permit.child,permit.database].some(r=>r.pid===identity.pid));
    const argv=[pin.python,'-I','-B','-X','pycache_prefix='+path.join(fixtureRoot,'barrier-bytecode'),
      path.join(control.harnessRoot,'tools/organization_interrupted_recovery.py'),'recover-interrupted-import',
      '--gate',control.gatePath,'--fixture-root',fixtureRoot,'--project-root',projectPath,
      '--project-uuid',projectUuid,'--deadline-utc',new Date(control.deadline).toISOString()];
    assert.deepEqual(control.child.spawnargs,argv);
    permit.helper={pid:identity.pid,created:identity.created,parent:identity.parent,executable:identity.executable,argv};
    this.#recovery=permit;
    try{
      await this.capture();
      assert.ok(permit.seals);
      assert.deepEqual(this.errors,[]);
    }catch(error){this.observationFailed(error);throw error;}
  }
  async completeRecovery(retirement){
    if(this.pending)await this.pending;
    const permit=this.#recovery;
    assert.ok(permit?.seals&&!this.#retired&&this.observationPhase==='work');
    assert.deepEqual(this.errors,[]);
    const {progress_sha256,monitor_job_sha256}=retirement;
    for(const digest of [progress_sha256,monitor_job_sha256])assert.match(digest,/^[a-f0-9]{64}$/);
    assert.deepEqual(retirement,{job_uuid:permit.jobUuid,progress_sha256,monitor_job_sha256,
      child_absent:true,lease_acquired:true,authorization_status:409,drain_status:409,
      database_pid:permit.database.pid,clean_shutdown:true,database_absent:true,stale_service_removed:true,
      project_uuid:this.mysqlInventory.projectUuid,session_id:permit.session});
    try{
      const rows=await this.capture();
      const gone=[permit.monitor.pid,permit.child.pid,permit.database.pid];
      assert.ok(!rows.some(row=>gone.includes(row.pid)||gone.includes(row.ppid)));
      assert.deepEqual(this.errors,[]);
      this.#retired=true;
    }catch(error){this.observationFailed(error);throw error;}
  }
  mysqlPermit(){
    const {proof,sockets,project,projectUuid,projectSockets}=this.mysqlInventory;
    assert.ok(project===path.join(this.home,'projects/synthetic-project')&&typeof projectUuid==='string'&&projectUuid.length===36);
    assert.ok(projectSockets.every(socket=>this.sockets.has(socket)));
    assert.ok(this.databaseIdentity===DATABASE_SOURCE&&this.observationPhase==='quitting'&&proof.session===this.observationSession);
    assert.ok(this.rootPid===proof.root.pid&&this.rootCreated===proof.root.created);
    assert.ok(sockets.every(socket=>this.verifiedExternalSockets.has(socket)&&this.sockets.has(socket)));
    const python=path.join(this.bundle,'Contents/Resources/runtime/python/bin/python3.11');
    for(const [facts,exe] of [[proof.root,path.join(this.bundle,'Contents/MacOS/Disco')],[proof.service,python],
      [proof.project,python],[proof.child,path.join(this.bundle,'Contents/Resources/runtime/mysql/bin/mysqld')]]){
      const row=this.records.get(facts.pid+':'+facts.created);
      assert.ok(row&&row.executable===exe&&row.pid===facts.pid&&row.created===facts.created&&row.ppid===facts.ppid&&row.isolation.HOME===this.home&&
        (row.isolation.RIEKE_PREFERENCES_DIR??path.join(this.home,'.rieke-os'))===this.preferences);
      if(facts.port)assert.ok(this.ports.has(facts.port)&&[...this.listeners.values()].some(l=>l.port===facts.port&&l.host==='127.0.0.1'));
    }
    return proof;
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
    assert.ok(!this.#recovery||this.#retired,'Recovery retirement unconfirmed');
    // Pass PID/creation identities and only the stricter exit flag by stdin.
    const input = JSON.stringify([...this.records.values()].map(({pid,created,database_identity,trace_startup,version_probe}) =>
      ({pid,created,...(version_probe?{version_probe:true}:{}),...(trace_startup?{trace_startup:true}:{}),...(database_identity?{database_identity:true}:{}),
        ...(this.#recovery?.child.pid===pid?{recovery_child:true}:{}),
        ...(this.mysqlInventory?.proof.child.pid===pid?{mysql_quit:true}:{}),
        ...(this.mysqlInventory?.proof.project.pid===pid?{project_quit:true}:{})})));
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
      pid_creation_time_verified:true, actual_child_preferences_verified:true,singleton_refreshes:[...this.singletonRefreshes],maintenance_absences:[...this.maintenanceAbsences],
      ...([...this.records.values()].some(r=>r.trace_startup)?{empty_environment_trace_exits:
        [...this.records.values()].filter(r=>r.trace_startup).map(({pid,created})=>({pid,created,verified_absent:true}))}:{}),
      ...(this.mysqlAbsences.length?{mysql_absences:[...this.mysqlAbsences]}:{}),
      ...(this.projectAbsences.length?{project_absences:[...this.projectAbsences]}:{})};
  }
  snapshot() {return [...this.records.values()];}
}
module.exports = {OwnedProcesses, within, run, databaseIdentityPolicy};

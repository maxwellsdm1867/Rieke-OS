"""One gated Darwin monitor interruption, never a general process control."""
import argparse
import ctypes as ct
import datetime as dt
import fcntl
import json
import os
from pathlib import Path
import re
import select
import signal
import struct
import sys
import time
from contextlib import closing

if __name__ == '__main__':
    if not (sys.flags.isolated and sys.dont_write_bytecode and __debug__):
        raise SystemExit(1)
    sys.path.insert(0, str(Path(__file__).resolve().parent))

if __package__:
    import tools.organization_import_barrier as base
    import tools.organization_recovery_retirement as retirement
else:
    import organization_import_barrier as base
    import organization_recovery_retirement as retirement

require = base.require
AUTHORITY = ["owned-import-advisory-lock","scoped-import-wait-observation","single-owned-project-monitor-sigterm","recovery-health-and-drain","owned-native-database-retirement"]
SCENARIO = 'interrupted-import-recovery-v1'
CANDIDATE = 'bb69c7ecc26a7db78d6192bedef2009fa41c051d'
BUNDLE = '216c1b01f2d79ed7adec7642cbf7979707ca3c67c6eb4918948b50e3273a5a4d'
GENERATION = 'a49178106ce78abe6038012ed42971a5e4fb0c7ef2ae2eec7d2e96f10a652349'
SOURCE = '14db92bf5470552e2ccd0a1f1125d89ca1ff38a2943934dc84718549054233e9'
PAIR = ['957320f718ee4130216f08f5c2b817cb1138567f91af06337e58e4f3b181016a',
        '32292860658b7451c1c5a9e1f57b41d882a7be6f2fc46a230267124ec45db43b']


def admit(gate, path):
    require(gate.get('format') == 'disco-organization-execution-gate' and gate.get('version') == 8
            and gate.get('scenario') == SCENARIO and gate.get('control_authority') == AUTHORITY
            and gate.get('status') == 'passed' and gate.get('parent_review') == 'approved', 'recovery_gate')
    require(gate.get('candidate_commit') == CANDIDATE and gate.get('bundle_inventory_sha256') == BUNDLE
            and gate.get('extra_environment_keys') == [] and gate.get('quiet_window_reference'), 'recovery_candidate')
    require(path.name == 'approved.json' and path.resolve(strict=True) == path, 'gate_location')
    approval = base.decode(base.file_bytes(path.parent / 'parent-approval.json'))
    require(approval['gate_sha256'] == base.digest_file(path) and approval['status'] == 'approved'
            and approval['approver'] == '/root' and approval['scope'] == SCENARIO
            and set(approval['reviews']) == {'spec', 'standards'}, 'parent_review')
    for axis, digest in approval['reviews'].items():
        raw = base.file_bytes(path.parent / (axis+'-review.json'))
        review = base.decode(raw)
        require(base.sha(raw) == digest and review['status'] == 'passed' and review['findings'] == []
                and review['gate_sha256'] == approval['proposal_sha256'], 'review_mismatch')
    for module in (base, retirement, sys.modules[__name__]):
        source = Path(module.__file__).resolve()
        require(source.parent == Path(__file__).resolve().parent and
                base.digest_file(source) == gate['harness_files']['tools/'+source.name], 'recovery_source')
    refs = gate['recovery_prerequisites']
    require([r['sha256'] for r in refs] == PAIR, 'recovery_pair')
    for ref in refs:
        require(base.digest_file(ref['path']) == ref['sha256'], 'prerequisite_changed')
    policy = gate['import_barrier']
    require(policy['schema_version'] == 1 and policy['hold_seconds'] == 20 and policy['witness_seconds'] == 10
            and policy['source_sha256'] == SOURCE and policy['lock_name'] == base.LOCK
            and policy['wait_query'] == base.WAIT_QUERY and policy['wait_state'] == base.WAIT_STATE
            and policy['driver_init_sql'] == ['SET NAMES utf8mb4'], 'barrier_changed')
    return policy


class AuditToken(ct.Structure):
    _fields_ = [('opaque', ct.c_uint32 * 8)]


def _token_for_monitor(world):
    require(sys.platform == 'darwin' and os.getuid() == os.geteuid() > 0, 'darwin_only')
    pid = world.binding['monitor']['pid']
    require(pid > 1 and pid not in (os.getpid(), os.getppid()), 'monitor_identity')
    lib = ct.CDLL('/usr/lib/libSystem.B.dylib')
    bsm = ct.CDLL('/usr/lib/libbsm.dylib')
    port = ct.c_uint32()
    own = ct.c_uint32.in_dll(lib, 'mach_task_self_')
    token = AuditToken()
    count = ct.c_uint32(8)
    require(lib.task_name_for_pid(own, pid, ct.byref(port)) == 0 and port.value, 'monitor_name')
    try:
        require(lib.task_info(port, 15, ct.byref(token), ct.byref(count)) == 0 and count.value == 8,
                'monitor_token')
    finally:
        require(lib.mach_port_deallocate(own, port) == 0, 'monitor_right')
    for name, value in [('pid',pid), ('ruid',os.getuid()), ('euid',os.geteuid()), ('pidversion',None)]:
        fn = getattr(bsm, 'audit_token_to_'+name)
        fn.argtypes = [AuditToken]
        actual = fn(token)
        require(actual == value if value is not None else actual > 0, 'monitor_token_identity')
    return token


def claim(path, world, job):
    data = json.dumps(dict(gate=base.digest_file(path), session=world.binding['session_id'],
                           project=world.uuid, monitor=world.binding['monitor']['pid'],
                           birth=world.binding['monitor']['created'], job=job['job_uuid'])).encode()
    target = path.parent / 'consumed.json'
    fd = os.open(target, os.O_WRONLY | os.O_EXCL | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as f:
        f.write(data)
        f.flush()
        os.fsync(fd)
    require(base.file_bytes(target, private=True) == data, 'claim_changed')
    return base.sha(data)


def _check_wait(barrier, witness):
    barrier.owner()
    host = '127.0.0.1:' + str(witness['child_endpoint'][1])
    require(barrier.query('wait', (host,)) == ((witness['child_connection_id'], host, 'root', 'Query',
                                               base.WAIT_STATE, base.WAIT_QUERY),), 'child_wait_changed')


def _descriptor(world, child, proof, expected):
    """Darwin arm64 SDK sys/proc_info.h, vnode_fdinfo.pvi.vi_stat."""
    require(sys.platform == 'darwin' and world.lease_stat() == world.lease_identity, 'lease_changed')
    lib = ct.CDLL('/usr/lib/libproc.dylib')
    vnode = ct.create_string_buffer(176)
    size = lib.proc_pidfdinfo(child.pid, proof['child_fd'], 1, vnode, ct.sizeof(vnode))
    require(size == ct.sizeof(vnode), 'lease_descriptor_incomplete')
    dev, mode, links, ino, uid = struct.unpack_from('=IHHQI', vnode, 24)
    require((str(dev), str(ino), mode, links, uid) ==
            (proof['device'], proof['inode'], 0o100000 | proof['mode'], 1, os.getuid()), 'lease_vnode')
    # PROC_ALL_PIDS, exact path. Never infer absence from a partial buffer.
    holders = (ct.c_int * 128)()
    count = lib.proc_listpidspath(1, 0, os.fsencode(world.lease), 0, holders, ct.sizeof(holders))
    require(0 < count < ct.sizeof(holders) and count == len(expected)*ct.sizeof(ct.c_int)
            and set(holders[:len(expected)]) == expected, 'lease_census')
    require(world.lease_stat() == world.lease_identity and child.is_running()
            and child.pid == world.last_child['pid']
            and base.kernel_birth(child) == world.last_child['kernel_created'], 'lease_child_changed')


def _channel(pipe):
    require(not pipe.buffer and not pipe.selector.select(0), 'controller_channel')


def _endpoint(child, world, witness):
    sockets = [(c.laddr.ip, c.laddr.port, c.raddr.ip, c.raddr.port)
               for c in child.net_connections(kind='tcp') if c.raddr
               and c.raddr.port == witness['child_endpoint'][3] and c.status == world.psutil.CONN_ESTABLISHED]
    require(sockets == [tuple(witness['child_endpoint'])], 'child_endpoint_changed')


def _sole_holder(world, app, child, db, proof):
    lease = world.lease
    require(world.lease_stat() == world.lease_identity, 'lease_changed')
    holders = []
    owned = {p.pid:p for p in [app, child, db, *app.children(recursive=True),
                               *child.children(recursive=True), *db.children(recursive=True)]}
    require(len(owned) <= 64 and world.binding['root']['pid'] in owned, 'owned_process_bound')
    for proc in owned.values():
        require(proc.uids().real == os.getuid() and Path(proc.exe()).resolve().is_relative_to(world.bundle),
                'unverified_lease_candidate')
        holders.extend((proc.pid, row.fd) for row in proc.open_files() if row.path == str(lease))
    require(holders == [(child.pid, proof['child_fd'])], 'lease_holders')
    fd = os.open(lease, os.O_RDWR | os.O_NOFOLLOW)
    try:
        require(os.path.samestat(os.fstat(fd), lease.lstat()), 'lease_replaced')
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            pass
        else:
            fcntl.flock(fd, fcntl.LOCK_UN)
            raise base.Refused('lease_available')
    finally:
        os.close(fd)
    require(world.lease_stat() == world.lease_identity and child.is_running()
            and child.status() != world.psutil.STATUS_ZOMBIE and child.ppid() == 1, 'lease_child_changed')


def _after_exit(barrier, witness, job, deadline):
    world = barrier.world
    binding = world.binding
    stale = retirement.health_after_notice(world, deadline)
    require(stale['monitor_absent'] and stale['recovery_required'] and stale['monitor_pid'] == witness['monitor_pid']
            and not world.psutil.pid_exists(witness['monitor_pid']), 'monitor_present')
    app = world.process(binding['app'], world.controller)
    world.service('root', app.pid)
    child = world.process({**witness['child'], 'executable':binding['monitor']['executable']}, 1)
    db = world.process(binding['database'], 1)
    require(base.kernel_birth(child) == witness['child']['kernel_created']
            and base.kernel_birth(db) == world.runtime['process_created'] and db.cmdline() == world.runtime['argv'],
            'orphan_identity')
    require(base.file_bytes(world.project/'database/native-runtime.json') == world.runtime_bytes, 'database_changed')
    _endpoint(child, world, witness)
    _check_wait(barrier, witness)
    _descriptor(world, child, witness['lease'], {child.pid})
    _sole_holder(world, app, child, db, witness['lease'])
    child = world.process({**witness['child'], 'executable':binding['monitor']['executable']}, 1)
    _descriptor(world, child, witness['lease'], {child.pid})
    _endpoint(child, world, witness)
    _check_wait(barrier, witness)
    require(time.monotonic() < deadline, 'post_deadline')
    return dict(monitor_pid=witness['monitor_pid'], child_pid=child.pid, database_pid=db.pid,
                project_uuid=world.uuid, session_id=binding['session_id'], job_uuid=job['job_uuid'],
                child_connection_id=witness['child_connection_id'], child_fd=witness['lease']['child_fd'],
                post_seconds=barrier.elapsed(), monitor_absent=True, recovery_required=True,
                child_reparented=True, database_reparented=True, exclusive_probe_denied=True,
                sole_owned_holder=True, descriptor_verified=True, wait_state=base.WAIT_STATE)


def _interrupt(barrier, path, proof, job, original, parent_still_owned):
    """Exactly one decision after an independent second wait and lease check."""
    world = barrier.world
    monitor, db = world.identities()
    require(barrier.witnessed and barrier.acquired and not barrier.expired and barrier.elapsed() < 10,
            'fault_window')
    require(monitor.pid == proof['monitor_pid'] and db.pid == proof['database_pid']
            and job['job_uuid'] == proof['job_uuid'] and world.last_child == proof['child'], 'target_mismatch')
    require(bytes(_token_for_monitor(world)) == bytes(original), 'monitor_changed')
    lib = ct.CDLL('/usr/lib/libSystem.B.dylib')
    deliver = lib.proc_signal_with_audittoken
    deliver.argtypes = [ct.POINTER(AuditToken), ct.c_int]
    deliver.restype = ct.c_int
    with closing(select.kqueue()) as q:
        event = select.kevent(monitor.pid, filter=select.KQ_FILTER_PROC,
                              flags=select.KQ_EV_ADD | select.KQ_EV_ONESHOT, fflags=select.KQ_NOTE_EXIT)
        require(not q.control([event], 0, 0), 'exit_watch')
        require(base.decode(base.file_bytes(path)) == world.gate, 'gate_changed')
        admit(world.gate, path)
        marker = claim(path, world, job)
        parent_still_owned()
        child, identity, endpoint = world.child(job)
        require(identity == proof['child'] and list(endpoint) == proof['child_endpoint'], 'renew_child')
        require(world.lease_witness(child, monitor) == proof['lease'], 'renew_lease')
        require({p.pid for p in monitor.children()} == {db.pid, child.pid}, 'unexpected_monitor_children')
        _descriptor(world, child, proof['lease'], {child.pid, monitor.pid})
        _endpoint(child, world, proof)
        world.identities()
        _check_wait(barrier, proof)
        token = _token_for_monitor(world)
        require(bytes(original) == bytes(token), 'monitor_changed')
        parent_still_owned()
        decision = barrier.elapsed()
        require(0 < decision < 10 and not barrier.expired and barrier.remaining() > 10, 'decision_deadline')
        # This is the only delivery site. Never fall back to a numeric PID.
        require(deliver(ct.byref(token), signal.SIGTERM) == 0, 'delivery_unconfirmed')
        notices = q.control([], 1, 2)
        require(len(notices) == 1 and notices[0].ident == monitor.pid
                and notices[0].filter == select.KQ_FILTER_PROC and not notices[0].flags & select.KQ_EV_ERROR
                and notices[0].fflags == select.KQ_NOTE_EXIT, 'exit_notice')
    world.d2_exit_notified = True
    result = _after_exit(barrier, proof, job, barrier.started + 18)
    return dict(result, decision_seconds=decision, claim_sha256=marker)


def recover(barrier, path, witness, job, token, parent_still_owned):
    fault = _interrupt(barrier, path, witness, job, token, parent_still_owned)
    released = barrier.release('commanded')
    require(released['lock_release_confirmed'] and released['connection_closed'] and
            not released['deadline_expired'] and released['release_elapsed_seconds'] < 20, 'release_unconfirmed')
    barrier.world.d2_release_confirmed = True
    parent_still_owned()
    retired = retirement.retire(barrier.world, job, witness['child'], time.monotonic()+105, parent_still_owned)
    return dict(release=released, fault=fault, retirement=retired)


def execute(args, reader, writer):
    gate = base.decode(base.file_bytes(args.gate))
    policy = admit(gate, args.gate)
    expiry = dt.datetime.fromisoformat(gate['valid_until'].replace('Z', '+00:00'))
    require(expiry.tzinfo is not None and expiry.timestamp() - time.time()  >= 150 and gate.get('quiet_window_reference'), 'gate_expiry')
    end = dt.datetime.fromisoformat(args.deadline_utc.replace('Z', '+00:00'))
    require(end.tzinfo is not None and 20 <= end.timestamp() - time.time() <= 35 and end <= expiry, 'controller_deadline')
    deadline = time.monotonic() + end.timestamp() - time.time()
    fixture = base.directory(args.fixture_root)
    require(re.fullmatch(r'disco-organization-acceptance-[a-zA-Z0-9]{6}', fixture.name) and fixture.stat().st_mode & 0o077 == 0, 'root_identity')
    psutil, driver = base.source_runtime(policy['source_runtime'], policy['driver'], fixture / 'barrier-bytecode')
    require(not Path(sys.prefix).is_relative_to(fixture), 'fixture_runtime_forbidden')
    pipe = base.Pipe(reader, writer, deadline)
    barrier = None
    try:
        command = pipe.receive(); base.fields(command, ('op', 'sequence', 'nonce', 'controller', 'binding'))
        controller = command['controller']; base.fields(controller, ('pid', 'created', 'executable'))
        require(command['op'] == 'bind' and controller['pid'] == os.getppid(), 'controller_identity')
        parent = psutil.Process(controller['pid'])
        require(parent.create_time() == controller['created'] and str(Path(parent.exe()).resolve()) == controller['executable']
                and parent.uids().real == os.getuid() and parent.status() != psutil.STATUS_ZOMBIE, 'controller_identity')
        require(os.getcwd() == str(fixture) and os.environ.get('HOME') == str(fixture / 'home'), 'helper_isolation')
        def parent_still_owned():
            _channel(pipe)
            current = psutil.Process(controller['pid'])
            require(os.getppid() == controller['pid'] and current.create_time() == controller['created']
                    and str(Path(current.exe()).resolve()) == controller['executable'] and current.uids().real == os.getuid()
                    and current.status() != psutil.STATUS_ZOMBIE, 'controller_identity_changed')
        world = base.World(fixture, args.project_root, args.project_uuid, command['binding'], gate, psutil, parent.pid)
        expected = fixture / 'home/Library/Application Support/Rieke OS/application-versions/unsigned-testing/darwin-arm64/generations' / GENERATION / 'Disco.app'
        require(world.bundle == expected and world.project.parent == fixture/'home/projects', 'isolated_generation')
        retirement.prepare_retirement(world)
        # Require a usable symbol before allowing any import submission.
        require(callable(ct.CDLL('/usr/lib/libSystem.B.dylib').proc_signal_with_audittoken), 'missing_delivery')
        original = _token_for_monitor(world)
        world.identities()
        barrier = base.Barrier(world, driver, deadline=deadline); held = barrier.acquire(); pipe.deadline = barrier.deadline
        me = psutil.Process()
        helper = dict(pid=me.pid, created=me.create_time(), parent=me.ppid(), uid=os.getuid(), executable=policy['source_runtime']['python_realpath'],
                      python_version=sys.version.split()[0], psutil_version=psutil.__version__, driver_version=driver.VERSION_STRING)
        pipe.send('held', helper=helper, hold=held)
        command = pipe.receive(); base.fields(command, ('op', 'sequence', 'nonce', 'job'))
        parent_still_owned()
        require(command['op'] == 'witness', 'witness_order')
        job = command['job']
        proof = barrier.witness(job); pipe.send('witnessed', witness=proof)
        command = pipe.receive(); base.fields(command, ('op', 'sequence', 'nonce'))
        parent_still_owned()
        require(command['op'] == 'recover', 'operation_order')
        result = recover(barrier, args.gate, proof, job, original, parent_still_owned)
        pipe.send('recovered', **result)
        return 0
    except Exception as error:
        release = barrier.release('failure') if barrier else {'lock_release_confirmed': True, 'connection_closed': True,
            'reason': 'not-acquired', 'deadline_expired': False, 'acquisition_attempted': False, 'release_elapsed_seconds': None}
        pipe.send('failed', code=str(error) if isinstance(error, base.Refused) else 'barrier_observation_unconfirmed', release=release,
                  child=barrier.world.last_child if barrier else None)
        return 1
    finally:
        if barrier: barrier.release('finalization')
        pipe.selector.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('operation', choices=['recover-interrupted-import'])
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

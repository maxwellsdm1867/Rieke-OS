"""No native actions. All delivery, process, time and SQL seams are inert."""
from pathlib import Path
import os
import sys
import tempfile
from types import SimpleNamespace as NS
import unittest
from unittest.mock import Mock, patch
from contextlib import ExitStack

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
try:
    from tools import organization_interrupted_recovery as d
finally:
    sys.path.pop(0)


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.path = Path(self.stack.enter_context(tempfile.TemporaryDirectory())).resolve()/'approved.json'
        self.path.write_text('{}')
        self.job = dict(job_uuid='j')
        self.monitor = Mock(pid=81)
        self.monitor.children.return_value = [NS(pid=82), NS(pid=83)]
        self.db = NS(pid=82)
        self.proof = dict(monitor_pid=81,database_pid=82,job_uuid='j',child=dict(pid=83),
                          lease={'s':1},child_endpoint=[1,2,3,4])
        self.w = Mock(gate={}, uuid='p', last_child=self.proof['child'],
                      binding=dict(session_id='s',monitor=dict(pid=81,created=1.2)))
        self.w.identities.return_value = self.monitor, self.db
        self.w.child.return_value = NS(pid=83), self.proof['child'], [1,2,3,4]
        self.w.lease_witness.return_value = self.proof['lease']
        self.b = Mock(world=self.w, witnessed=True, acquired=True, expired=False, started=12)
        self.b.elapsed.return_value = 5.2
        self.b.remaining.return_value = 14
        self.token = d.AuditToken()
        self.notice = NS(ident=81, filter=-5, flags=0, fflags=2)
        self.q = Mock()
        self.q.control.side_effect = [[], [self.notice], []]
        self.fake = NS(kqueue=lambda:self.q,kevent=Mock(),KQ_FILTER_PROC=-5,KQ_EV_ADD=1,
                       KQ_EV_ONESHOT=4,KQ_NOTE_EXIT=2,KQ_EV_ERROR=8)
        self.send = Mock(return_value=0)
        self.owned = Mock()
        self.after = Mock(return_value={'ok':True})
        self.token_check = Mock(return_value=self.token)
        fake_ct = NS(CDLL=lambda _:NS(proc_signal_with_audittoken=self.send), POINTER=d.ct.POINTER,
                     c_int=d.ct.c_int, byref=d.ct.byref)
        self.admit=d.admit
        self.stack.enter_context(patch.multiple(d, select=self.fake, ct=fake_ct, _token_for_monitor=self.token_check,
                                  _after_exit=self.after, _descriptor=Mock(), _endpoint=Mock(), admit=Mock(), _check_wait=Mock()))

    def act(self):
        return d._interrupt(self.b, self.path, self.proof, self.job, self.token, self.owned)

    def test_exclusive(self):
        self.assertTrue(self.act()['ok'])
        with self.assertRaises(FileExistsError): self.act()
        self.assertEqual(self.send.call_count,1)
        self.assertEqual(self.send.call_args.args[1],d.signal.SIGTERM)
        self.assertEqual(self.q.close.call_count,2)

    def test_ambiguous_delivery(self):
        self.send.return_value=3
        with self.assertRaisesRegex(d.base.Refused,'delivery'): self.act()
        self.assertTrue((self.path.parent/'consumed.json').exists())
        self.after.assert_not_called()
        self.send.assert_called_once()

    def test_version_drift(self):
        other=d.AuditToken()
        other.opaque[7]=8
        self.token_check.side_effect=[self.token,other]
        with self.assertRaisesRegex(d.base.Refused,'monitor_changed'): self.act()
        self.send.assert_not_called()

    def test_no_notice(self):
        self.q.control.side_effect=[[],[]]
        with self.assertRaisesRegex(d.base.Refused,'exit_notice'): self.act()
        self.after.assert_not_called()
        self.send.assert_called_once()

    def test_late(self):
        self.b.elapsed.side_effect=[5,10]
        with self.assertRaisesRegex(d.base.Refused,'decision_deadline'): self.act()
        self.send.assert_not_called()

    def test_fresh_lease(self):
        self.w.lease_witness.return_value={}
        with self.assertRaisesRegex(d.base.Refused,'renew_lease'): self.act()
        self.send.assert_not_called()

    def test_wrong_child(self):
        self.w.child.return_value=NS(pid=84),dict(pid=84),[1,2,3,4]
        with self.assertRaisesRegex(d.base.Refused,'renew_child'): self.act()
        self.send.assert_not_called()

    def test_exit_must_be_bound(self):
        self.notice.ident=82
        with self.assertRaisesRegex(d.base.Refused,'exit_notice'): self.act()
        self.after.assert_not_called()

    def test_closed_or_extra_input_before_delivery(self):
        with tempfile.TemporaryFile() as writer:
            reader, sender = os.pipe()
            with os.fdopen(reader, 'rb') as incoming:
                pipe = d.base.Pipe(incoming, writer, d.time.monotonic()+1)
                self.addCleanup(pipe.selector.close)
                with os.fdopen(sender,'wb'):
                    d._channel(pipe)
                    pipe.buffer.extend(b'extra')
                    with self.assertRaisesRegex(d.base.Refused,'controller_channel'): d._channel(pipe)
                    pipe.buffer.clear()
                count = 0
                def still_alive():
                    nonlocal count
                    count += 1
                    if count == 2: d._channel(pipe)
                self.owned.side_effect=still_alive
                with self.assertRaisesRegex(d.base.Refused,'controller_channel'): self.act()
                self.assertEqual(count,2)
                self.send.assert_not_called()

    def test_parent_failure(self):
        self.owned.side_effect=ValueError
        with self.assertRaises(ValueError): self.act()
        self.send.assert_not_called()

    def test_controlled_gate_only(self):
        for version in [7,6,4,8]:
            with self.assertRaises(d.base.Refused):self.admit(dict(version=version),self.path)

    def test_release_before_retirement(self):
        self.b.release.return_value=dict(lock_release_confirmed=True,connection_closed=False)
        with patch.object(d.retirement,'retire') as stop:
            with self.assertRaises(d.base.Refused):
                d.recover(self.b,self.path,self.proof,self.job,self.token,self.owned)
            stop.assert_not_called()


class PostExitTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        folder = Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
        lease = folder / 'lease'
        lease.touch()
        self.app, self.child, self.db = [Mock(pid=i) for i in (80,83,82)]
        for proc in (self.app, self.child, self.db):
            proc.uids.return_value = NS(real=os.getuid())
            proc.children.return_value = []
            proc.exe.return_value = str(folder / 'program')
            proc.open_files.return_value = []
        self.child.ppid.return_value = 1
        self.child.open_files.return_value = [NS(fd=7,path=str(lease))]
        self.db.cmdline.return_value = ['db']
        self.child.net_connections.return_value = [NS(laddr=NS(ip='a',port=3),raddr=NS(ip='b',port=4),status='ok')]
        w = Mock(binding=dict(app={},monitor=dict(executable='x'),root=dict(pid=80),database={},session_id='s'),
                 runtime=dict(process_created=42,argv=['db']),runtime_bytes=b'{}',project=folder,uuid='p',
                 bundle=folder,lease=lease,lease_identity={})
        w.lease_stat.return_value = {}
        w.psutil.pid_exists.return_value=False
        w.psutil.CONN_ESTABLISHED='ok'
        w.process.side_effect = [self.app,self.child,self.db,self.child]
        self.b=Mock(world=w)
        self.b.query.return_value=((9,'127.0.0.1:3','root','Query',d.base.WAIT_STATE,d.base.WAIT_QUERY),)
        self.proof=dict(monitor_pid=81,child=dict(kernel_created=43),child_endpoint=['a',3,'b',4],
                        child_connection_id=9,lease=dict(child_fd=7))
        stack.enter_context(patch.object(d.retirement,'health_after_notice',return_value=dict(
            monitor_absent=True, recovery_required=True,monitor_pid=81)))
        stack.enter_context(patch.object(d.base,'file_bytes',return_value=b'{}'))
        stack.enter_context(patch.object(d.base,'kernel_birth',side_effect=[43,42]))
        self.descriptor=stack.enter_context(patch.object(d,'_descriptor'))
        self.lock=stack.enter_context(patch.object(d.fcntl,'flock',side_effect=BlockingIOError))

    def observe(self):
        return d._after_exit(self.b,self.proof,dict(job_uuid='j'),d.time.monotonic()+5)

    def test_confirmed(self):
        self.assertTrue(self.observe()['sole_owned_holder'])
        self.assertEqual(self.b.query.call_count,2)

    def test_unlocked(self):
        self.lock.side_effect=None
        with self.assertRaisesRegex(d.base.Refused,'lease_available'): self.observe()

    def test_other_holder(self):
        self.app.open_files.return_value=self.child.open_files.return_value
        with self.assertRaisesRegex(d.base.Refused,'lease_holders'): self.observe()

    def test_lost_wait(self):
        self.b.query.side_effect=[self.b.query.return_value,()]
        with self.assertRaisesRegex(d.base.Refused,'child_wait_changed'): self.observe()

    def test_live_monitor(self):
        self.b.world.psutil.pid_exists.return_value=True
        with self.assertRaisesRegex(d.base.Refused,'monitor_present'): self.observe()
        self.lock.assert_not_called()


class DescriptorTests(unittest.TestCase):
    def test_vnode_and_census(self):
        child=Mock(pid=83)
        w=Mock(last_child=dict(pid=83,kernel_created=43),lease=Path('/toy'),lease_identity={})
        w.lease_stat.return_value={}
        proof=dict(device='4',inode='11',mode=0o600,child_fd=7)
        lib=Mock()
        def inspect(pid,fd,flavor,buf,size):
            self.assertEqual((pid,fd,flavor,size),(83,7,1,176))
            d.struct.pack_into('=IHHQI',buf,24,4,0o100600,1,11,os.getuid())
            return 176
        def holders(kind,info,path,flags,rows,size):
            rows[0]=83
            return 4
        lib.proc_pidfdinfo.side_effect=inspect
        lib.proc_listpidspath.side_effect=holders
        with patch.object(d.sys,'platform','darwin'),patch.object(d.ct,'CDLL',return_value=lib),patch.object(d.base,'kernel_birth',return_value=43):
            d._descriptor(w,child,proof,{83})
            with self.assertRaisesRegex(d.base.Refused,'lease_vnode'):
                d._descriptor(w,child,dict(proof,inode='12'),{83})
            with self.assertRaisesRegex(d.base.Refused,'lease_census'):
                d._descriptor(w,child,proof,{81,83})
            lib.proc_pidfdinfo.side_effect=None
            for n in [0,-1,175]:
                lib.proc_pidfdinfo.return_value=n
                with self.assertRaisesRegex(d.base.Refused,'incomplete'):
                    d._descriptor(w,child,proof,{83})

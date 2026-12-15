'use strict';
// Actual Python policy over inert process/filesystem facts, never a native launch.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {spawnSync}=require('node:child_process'),{createRequire}=require('node:module'),{EventEmitter}=require('node:events'),{test}=require('node:test');
const filename=path.resolve(__dirname,'../e2e/organization-ownership.cjs'),source=fs.readFileSync(filename,'utf8');
const exported={exports:{}};
new vm.Script(source+'\nmodule.exports.TestProbe=PROBE;',{filename}).runInNewContext({require:createRequire(filename),module:exported,process,Buffer,setTimeout,clearTimeout,setInterval,clearInterval});
function probe(failure='none') {
  const mock=String.raw`
import json, os, stat, sys, types
failure=sys.argv[1]
sys.platform='linux' if failure=='non-darwin' else 'darwin'
home='/owned/home'; profile=home+'/state'; bundle=home+'/Disco.app'; exe=bundle+'/Contents/MacOS/Disco'
base='/private/var/folders/owned/T'; directory=base+'/scoped_dirABC123'; target=directory+'/SingletonSocket'
observed=target.replace('/private/var/','/var/'); link=profile+'/SingletonSocket'; uid=os.getuid()
if failure=='outside-temp':directory='/external/scoped_dirABC123';target=directory+'/SingletonSocket';observed=target
if failure=='wrong-directory-name':directory=base+'/arbitrary';target=directory+'/SingletonSocket';observed=target
if failure=='other-link': target=base+'/scoped_dirOTHER/SingletonSocket'
class Gone(Exception):pass
class Proc:
    pid=100
    info={'pid':100,'ppid':50,'create_time':1000,'exe':exe}
    reads=0
    def create_time(self):
        self.reads+=1
        return 1001 if failure=='pid-reuse' and self.reads>3 else 1000
    def ppid(self):return 50
    def uids(self):return types.SimpleNamespace(real=uid+(1 if failure=='foreign-process' else 0))
    def exe(self):return exe
    def environ(self):return {'HOME':home if failure!='wrong-home' else '/other','RIEKE_PREFERENCES_DIR':home+'/.rieke-os'}
    def net_connections(self,kind):
        values=[] if failure=='lost-socket' and kind=='unix' else [types.SimpleNamespace(laddr=observed,status='NONE')]
        return values
p=Proc();psutil=types.ModuleType('psutil');psutil.NoSuchProcess=Gone;psutil.CONN_LISTEN='LISTEN'
psutil.Process=lambda pid:p;psutil.process_iter=lambda fields:[p];sys.modules['psutil']=psutil
os.path.realpath=lambda value:os.path.normpath(value).replace('/var/folders/','/private/var/folders/') if not value.startswith('/private/') else os.path.normpath(value)
def confstr(name):
    assert name == 65537, 'Use the Darwin numeric selector even without a symbolic name'
    return base
os.confstr=confstr
facts={profile:(stat.S_IFDIR|0o700,uid,1),link:(stat.S_IFLNK|0o777,uid,2),directory:(stat.S_IFDIR|0o700,uid,3),target:(stat.S_IFSOCK|0o600,uid,4)}
if failure=='public-directory':facts[directory]=(stat.S_IFDIR|0o755,uid,3)
if failure=='foreign-directory':facts[directory]=(stat.S_IFDIR|0o700,uid+1,3)
if failure=='symlink-directory':facts[directory]=(stat.S_IFLNK|0o700,uid,3)
if failure=='not-socket':facts[target]=(stat.S_IFREG|0o600,uid,4)
if failure=='foreign-socket':facts[target]=(stat.S_IFSOCK|0o600,uid+1,4)
if failure=='not-link':facts[link]=(stat.S_IFREG|0o600,uid,2)
if failure=='foreign-link':facts[link]=(stat.S_IFLNK|0o777,uid+1,2)
if failure=='foreign-profile':facts[profile]=(stat.S_IFDIR|0o700,uid+1,1)
counts={}
def lstat(name):
    counts[name]=counts.get(name,0)+1
    mode,owner,inode=facts[name]
    if failure=='changed-socket' and name==target and counts[name]>1:inode+=1
    return types.SimpleNamespace(st_mode=mode,st_uid=owner,st_ino=inode,st_dev=1,st_mtime_ns=1)
os.lstat=lstat
links=0
def readlink(name):
    global links
    links+=1
    return target+'changed' if failure=='changed-link' and links>1 else target
os.readlink=readlink
sys.argv=['probe',bundle,home,home+'/.rieke-os','100','1000','null',profile if failure!='wrong-profile' else '/other/state',json.dumps({'phase':'work','session':'00000000-0000-4000-8000-000000000001','singletons':[]})]
`;
  const result=spawnSync(process.env.DISCO_TEST_PYTHON||'python3',['-I','-B','-c',mock+'\n'+exported.exports.TestProbe,failure],{encoding:'utf8',timeout:10000});
  assert.ifError(result.error);return result;
}
test('live root proof binds profile link, private OS temp directory and exact socket aliases',()=>{
  const result=probe();assert.equal(result.status,0,result.stderr);
  const {rows,singleton_refreshes}=JSON.parse(result.stdout);assert.deepEqual(singleton_refreshes,[]);assert.equal(rows.length,1);
  assert.deepEqual(rows[0].chromium_singleton_sockets,[{socket:'/var/folders/owned/T/scoped_dirABC123/SingletonSocket',canonical_socket:'/private/var/folders/owned/T/scoped_dirABC123/SingletonSocket',profile_link:'/owned/home/state/SingletonSocket'}]);
});
for(const failure of ['non-darwin','outside-temp','wrong-directory-name','other-link','pid-reuse','foreign-process','wrong-home','lost-socket','public-directory','foreign-directory','symlink-directory','not-socket','foreign-socket','not-link','foreign-link','foreign-profile','changed-socket','changed-link','wrong-profile'])test('singleton proof refuses '+failure,()=>{
  const result=probe(failure);assert.notEqual(result.status,0);assert.match(result.stderr,/AssertionError/);assert.equal(result.stdout,'');
});
function exitFixture({verified,exists=false}) {
  const moduleObject={exports:{}},realRequire=createRequire(filename),socket='/external/scoped_dirABC123/SingletonSocket';let reads=0;
  function requireMock(name) {
    if(name==='node:fs/promises')return {lstat:async name=>{assert.equal(name,socket);reads++;if(exists)return {};throw Object.assign(Error('absent'),{code:'ENOENT'});}};
    if(name==='node:child_process')return {spawn:(_file,_args,{stdio})=>{
      const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.stdin=new EventEmitter();
      const complete=()=>queueMicrotask(()=>{child.stdout.emit('data',Buffer.from(_args.includes(exported.exports.TestProbe)?'{"rows":[],"singleton_refreshes":[],"maintenance_absences":[]}':'[]'));child.emit('close',0);});
      if(stdio[0]==='ignore'){child.stdin=null;complete();}
      else child.stdin.end=complete;
      return child;
    }};
    return realRequire(name);
  }
  new vm.Script(source,{filename}).runInNewContext({require:requireMock,module:moduleObject,process,Buffer,setTimeout,clearTimeout,setInterval,clearInterval});
  const owner=new moduleObject.exports.OwnedProcesses({python:'/inert',bundle:'/owned/home/Disco.app',home:'/owned/home',preferences:'/owned/home/.rieke-os',userData:'/owned/home/state',env:{}});
  owner.sockets.add(socket);if(verified)owner.verifiedExternalSockets.add(socket);
  return {owner,reads:()=>reads};
}
test('external socket absence cannot substitute for earlier live ownership proof',async()=>{
  const f=exitFixture({verified:false});await assert.rejects(f.owner.assertExited(),/Unverified external socket/);assert.equal(f.reads(),0);
});
test('verified external socket must still disappear after normal quit',async()=>{
  const absent=exitFixture({verified:true});assert.equal((await absent.owner.assertExited()).sockets_removed,1);
  const present=exitFixture({verified:true,exists:true});await assert.rejects(present.owner.assertExited(),/Missing expected rejection/);
});

function refreshProbe(mode,barrier=false) {
  const mock=String.raw`
import errno, json, os, stat, sys, time, types
mode=sys.argv[1]; sys.platform='darwin'; uid=os.getuid(); clock=0.; refreshing=False; fresh_count=0; link_reads=0
home='/owned/home'; profile=home+'/state'; bundle=home+'/Disco.app'; exe=bundle+'/Contents/MacOS/Disco'
base='/private/var/folders/owned/T'; directory=base+'/scoped_dirABC123'; target=directory+'/SingletonSocket'
observed=target.replace('/private/var/','/var/'); link=profile+'/SingletonSocket'
session='00000000-0000-4000-8000-000000000001'
class Gone(Exception):pass
class Zombie(Gone):pass
class Denied(Exception):pass
def advance(seconds):
    global clock
    clock+=seconds
barrier=sys.argv[2]=='barrier'
settles=0
def sleep(seconds):
    global settles
    if barrier:
        assert mode.startswith('notice-') and waits==closed==1 and seconds==.015 and settles==0
        settles+=1
        if mode=='notice-overrun':advance(.25)
    advance(seconds)
time.monotonic=lambda:clock; time.sleep=sleep
waits=0; opened=0; closed=0; snapshots=0; isolated_count=0
def watch(pid,*,filter,flags,fflags):
    assert (pid,filter,flags,fflags)==(100,-5,17,2147483648)
    return (pid,filter,flags,fflags)
class Queue:
    def __init__(self):
        global opened
        assert opened==0 and refreshing and isolated_count and fresh_count>=2
        opened+=1
        if mode=='open-error':raise OSError('secret')
    def control(self,changes,count,timeout):
        global waits
        assert changes==[(100,-5,17,2147483648)] and count==1 and 0<timeout<=(.18 if barrier else .1) and waits==0
        waits+=1
        if mode=='registration-denied':raise PermissionError('secret')
        if mode=='registration-gone':raise ProcessLookupError('secret')
        if mode=='deadline-wait':advance(.251)
        if mode.startswith('notice-'):
            advance(.240 if mode=='notice-insufficient' else .135 if mode=='notice-later' else .001)
            notice=types.SimpleNamespace(ident=100,filter=-5,fflags=2147483648,flags=32768|16)
            if mode=='notice-error':notice.flags|=16384
            if mode=='notice-unexpected':notice.flags|=8
            if mode=='notice-wrong-pid':notice.ident=101
            if mode=='notice-wrong-filter':notice.filter=-2
            if mode=='notice-wrong-fflags':notice.fflags|=2
            return [notice,notice] if mode=='notice-extra' else [notice]
        advance(timeout)
        return []
    def close(self):
        global closed
        closed+=1
        if mode=='close-error':raise OSError('secret')
sys.modules['select']=types.SimpleNamespace(kevent=watch,kqueue=Queue,KQ_FILTER_PROC=-5,KQ_EV_ADD=1,KQ_EV_ONESHOT=16,
    KQ_EV_CLEAR=32,KQ_EV_EOF=32768,KQ_EV_ERROR=16384,KQ_NOTE_EXIT=2147483648)
class Proc:
    pid=100
    info={'pid':100,'ppid':50,'create_time':1000,'exe':exe}
    def __init__(self, fresh=False):self.fresh=fresh
    def status(self):
        if waits and mode=='notice-zombie':return 'zombie'
        if waits and mode in ('status-unavailable','notice-mid-proof'):raise Gone('secret')
        if self.fresh and mode=='status-denied':raise Denied('secret')
        if self.fresh and mode=='status-zombie':return 'zombie'
        if self.fresh and mode=='status-dead':return 'dead'
        return 'running'
    def create_time(self):return 1001 if self.fresh and (mode=='pid-reuse' or waits and mode=='reuse-after-wait') else 1000
    def ppid(self):return 51 if self.fresh and mode=='parent-changed' else 50
    def uids(self):
        if self.fresh and mode=='identity-denied':raise Denied('secret')
        return types.SimpleNamespace(real=uid+(1 if self.fresh and mode=='uid-changed' else 0))
    def exe(self):return '/foreign' if self.fresh and mode=='exe-changed' else exe
    def environ(self):
        global isolated_count
        if self.fresh:isolated_count+=1
        if mode=='notice-short-budget' and self.fresh and not waits:advance(.1834)
        if waits and mode=='environment-changed':return {'HOME':'/foreign'}
        if self.fresh and mode=='environment-gone-alive':raise Gone('secret')
        if self.fresh and mode=='environment-denied':
            if clock==0:advance(.2)
            raise Denied('secret')
        return {'HOME':home,'RIEKE_PREFERENCES_DIR':home+'/.rieke-os'}
    def net_connections(self,kind):
        global snapshots
        if self.fresh:
            assert waits==closed==1 and isolated_count>=2
            if kind=='all':snapshots+=1;assert snapshots==1
            if mode in ('socket-gone-alive','socket-gone-absent'):raise Gone('secret')
            if mode=='socket-denied':raise Denied('secret')
            if mode=='late-snapshot':advance(.251)
            sockets=[observed] if mode.startswith('restored') or mode=='persistent' else []
            if mode=='foreign-fresh-socket':sockets.append('/foreign/new.sock')
            if mode=='snapshot-gone':sockets.append(home+'/fresh.sock')
            if mode=='restored-extra-unix' and kind=='unix':sockets.append(home+'/observed.sock')
            if mode=='restored-foreign-unix' and kind=='unix':sockets.append('/foreign/observed.sock')
            if mode=='foreign-fresh-singleton':sockets.append(base+'/scoped_dirOTHER/SingletonSocket')
        else:
            sockets=[observed]
            if mode=='foreign-initial-socket':sockets.append('/foreign/old.sock')
            if mode=='historical-owned-socket':sockets.append(home+'/old.sock')
        values=[types.SimpleNamespace(laddr=value,status='NONE') for value in sockets]
        if kind=='all':values.append(types.SimpleNamespace(laddr=types.SimpleNamespace(ip='127.0.0.1',port=4321 if self.fresh else 4320),status='LISTEN'))
        return values
old=Proc()
def process(pid):
    global fresh_count
    assert pid==100
    if not refreshing:return old
    fresh_count+=1
    if mode=='fresh-gone' or mode=='socket-gone-absent' and snapshots:raise Gone('secret')
    if barrier and waits and mode.startswith('notice-'):assert settles==1
    if waits and mode in ('notice-gone','timeout-gone','notice-short-budget','notice-later'):raise Gone('secret')
    if waits and mode=='notice-denied':raise Denied('secret')
    if snapshots and mode=='snapshot-gone':raise Gone('secret')
    if mode=='fresh-zombie':raise Zombie('secret')
    if mode=='late-gone':advance(.251);raise Gone('secret')
    return Proc(True)
psutil=types.ModuleType('psutil');psutil.NoSuchProcess=Gone;psutil.ZombieProcess=Zombie;psutil.AccessDenied=Denied;psutil.CONN_LISTEN='LISTEN';psutil.STATUS_ZOMBIE='zombie';psutil.STATUS_DEAD='dead'
psutil.Process=process;psutil.process_iter=lambda fields:[old];sys.modules['psutil']=psutil
os.path.realpath=lambda value:os.path.normpath(value).replace('/var/folders/','/private/var/folders/') if not value.startswith('/private/') else os.path.normpath(value)
os.confstr=lambda name:base
facts={profile:(stat.S_IFDIR|0o700,uid,1),link:(stat.S_IFLNK|0o777,uid,2),directory:(stat.S_IFDIR|0o700,uid,3),target:(stat.S_IFSOCK|0o600,uid,4)}
def lstat(name):
    global refreshing, link_reads
    if name==link:
        link_reads+=1
        if mode=='permission':raise PermissionError(errno.EACCES,'secret',link)
        if mode=='other-errno':raise OSError(errno.EIO,'secret',link)
        if mode=='wrong-error-path':raise FileNotFoundError(errno.ENOENT,'secret','/foreign/link')
        if mode not in ('target-missing','directory-missing','readlink-missing') and (link_reads==1 or not mode.startswith('restored')):
            refreshing=True
            raise FileNotFoundError(errno.ENOENT,'secret',link)
    if mode=='target-missing' and name==target or mode=='directory-missing' and name==directory:
        raise FileNotFoundError(errno.ENOENT,'secret',name)
    mode_bits,owner,inode=facts[name]
    if mode=='restored-bad-mode' and name==directory:mode_bits=stat.S_IFDIR|0o755
    return types.SimpleNamespace(st_mode=mode_bits,st_uid=owner,st_ino=inode,st_dev=1,st_mtime_ns=1)
os.lstat=lstat
def readlink(name):
    if mode=='readlink-missing':raise FileNotFoundError(errno.ENOENT,'secret',name)
    return target+'foreign' if mode=='restored-foreign-target' else target
os.readlink=readlink
prior={'pid':100,'created':1000,'ppid':50,'executable':exe,'session':session,'profile_link':link,'socket':observed,'canonical_socket':target}
if mode=='prior-session':prior['session']='00000000-0000-4000-8000-000000000002'
if mode=='prior-birth':prior['created']=999
if mode=='prior-profile':prior['profile_link']='/other/SingletonSocket'
if mode=='prior-pid':prior['pid']=101
observation={'phase':'work' if mode=='work-phase' else 'quitting','session':session,'singletons':[] if mode=='no-prior' else [prior]}
if barrier:
    observation['barrier_quit']=True
    observation['database_identity']=dict(source_commit='bb69c7ecc26a7db78d6192bedef2009fa41c051d',
        desktop_sha256='a'*64,mysql_sha256='b'*64)
policy=dict(runtime_store_sha256='c'*64) if barrier else None
sys.argv=['probe',bundle,home,home+'/.rieke-os','100','1000',json.dumps(policy),profile,json.dumps(observation)]
`;
  const program=mock+'\ntry:\n    exec('+JSON.stringify(exported.exports.TestProbe)+')\nexcept Exception:\n    sys.stderr.write("TEST_REFRESH_METRICS="+json.dumps(dict(elapsed=clock,settles=settles,fresh=fresh_count,waits=waits,closed=closed,snapshots=snapshots))+"\\n")\n    raise\n';
  const result=spawnSync(process.env.DISCO_TEST_PYTHON||'python3',['-I','-B','-c',program,mode,barrier?'barrier':'ordinary'],{encoding:'utf8',timeout:10000});
  assert.ifError(result.error);return result;
}
for(const mode of ['removed','historical-owned-socket','restored','fresh-gone','socket-gone-absent'])test('bounded singleton refresh preserves full snapshot and history: '+mode,()=>{
  const result=refreshProbe(mode);assert.equal(result.status,0,result.stderr);
  const {rows,singleton_refreshes:events}=JSON.parse(result.stdout);assert.equal(events.length,1);
  const event=events[0];assert.equal(event.refresh_count,1);assert.equal(event.historical_endpoints.ports[0],4320);
  assert.ok(event.historical_endpoints.sockets.includes('/var/folders/owned/T/scoped_dirABC123/SingletonSocket'));
  if(mode==='historical-owned-socket')assert.ok(event.historical_endpoints.sockets.includes('/owned/home/old.sock'));
  if(mode.includes('gone')){assert.equal(rows.length,0);assert.equal(event.status,'fresh-root-absent');}
  else {
    assert.equal(rows.length,1);assert.deepEqual(rows[0].ports,[4321]);
    assert.equal(event.status,mode==='restored'?'socket-reproved':'socket-removed');
    if(mode==='restored')assert.equal(rows[0].chromium_singleton_sockets.length,1);
    else {assert.deepEqual(rows[0].sockets,[]);assert.equal(rows[0].chromium_singleton_sockets,undefined);}
  }
});
test('prior isolation time reduces the single notification timeout',()=>{
  const result=refreshProbe('notice-short-budget');assert.equal(result.status,0,result.stderr);
  const {rows,singleton_refreshes:[event]}=JSON.parse(result.stdout);
  assert.deepEqual(rows,[]);assert.deepEqual(event.exit_notification,{result:'exit-notified',timeout_ms:66});
});
for(const mode of ['notice-gone','timeout-gone','snapshot-gone','restored-extra-unix'])test('one quit notification preserves observations: '+mode,()=>{
  const result=refreshProbe(mode);assert.equal(result.status,0,result.stderr);
  const {rows,singleton_refreshes:[event]}=JSON.parse(result.stdout);
  assert.deepEqual(event.exit_notification,{result:mode==='notice-gone'?'exit-notified':'timeout',timeout_ms:100});
  if(mode.endsWith('gone')){assert.deepEqual(rows,[]);assert.equal(event.status,'fresh-root-absent');}
  if(mode==='snapshot-gone'){
    assert.deepEqual(event.refresh_endpoints.ports,[4321]);assert.deepEqual(event.refresh_endpoints.sockets,['/owned/home/fresh.sock']);
  }else if(mode==='restored-extra-unix'){
    assert.ok(event.refresh_endpoints.sockets.includes('/owned/home/observed.sock'));
    assert.equal(rows.length,1);
  }else assert.equal(event.refresh_endpoints,null);
});
for(const mode of ['notice-error','notice-unexpected','notice-wrong-pid','notice-wrong-filter','notice-wrong-fflags','notice-extra',
  'notice-live','notice-zombie','notice-denied','registration-denied','registration-gone','open-error','close-error','deadline-wait',
  'reuse-after-wait','status-unavailable','environment-changed','restored-foreign-unix','persistent','restored-bad-mode','restored-foreign-target','no-prior','prior-session','prior-birth','prior-profile','prior-pid','work-phase','pid-reuse',
  'parent-changed','uid-changed','exe-changed','identity-denied','fresh-zombie','status-zombie','status-dead','status-denied','environment-gone-alive','environment-denied',
  'socket-gone-alive','socket-denied','late-snapshot','late-gone','foreign-initial-socket','foreign-fresh-socket','foreign-fresh-singleton',
  'permission','other-errno','wrong-error-path','target-missing','directory-missing','readlink-missing'])
  test('singleton refresh fails closed: '+mode,()=>{
    const result=refreshProbe(mode);assert.notEqual(result.status,0);assert.equal(result.stdout,'');
    const metrics=JSON.parse(result.stderr.match(/TEST_REFRESH_METRICS=(.+)/)[1]);
    assert.ok(metrics.waits<=1&&metrics.snapshots<=1);
    if(['registration-denied','registration-gone','notice-error','notice-zombie','notice-live','close-error','persistent'].includes(mode)){
      const detail=JSON.parse(result.stderr.match(/Owned singleton observation unconfirmed: (\{.+\})/)[1]);
      assert.equal(detail.elapsed_ms,Math.trunc(metrics.elapsed*1000));
      assert.ok(!JSON.stringify(detail).includes('secret'));
      if(mode.startsWith('registration-')||mode==='notice-error')assert.equal(detail.stage,'exit-notification-registration');
      if(mode==='close-error')assert.equal(detail.stage,'exit-notification-close');
      if(mode==='notice-zombie'||mode==='notice-live')assert.equal(detail.exit_notification.result,'exit-notified');
    }
    if(mode==='persistent'){assert.equal(metrics.waits,1);assert.equal(metrics.snapshots,1);assert.match(result.stderr,/"result": "timeout"/);}
    if(mode.startsWith('notice-')||mode.startsWith('registration-')){assert.equal(metrics.waits,1);assert.equal(metrics.closed,1);assert.equal(metrics.snapshots,0);}
    if(['work-phase','no-prior','prior-pid','prior-session','prior-profile','prior-birth','foreign-initial-socket','environment-denied'].includes(mode))assert.equal(metrics.waits,0);
    if(mode==='environment-denied')assert.ok(metrics.elapsed>=.25&&metrics.elapsed<=.250001,'Nested environment retry must share the original budget');
    if(['target-missing','directory-missing','readlink-missing','permission','other-errno','wrong-error-path','work-phase','no-prior'].includes(mode))assert.equal(metrics.fresh,0);
  });

test('Quit phase waits for work capture and retains failure without preventing delivery',async()=>{
  const owner=new exported.exports.OwnedProcesses({python:'/inert',bundle:'/owned/app',home:'/owned/home',env:{}});
  let reject;owner.pending=new Promise((_resolve,no)=>{reject=no;});
  let delivered=false;const transition=owner.beginQuitObservation().then(()=>{delivered=true;});
  await Promise.resolve();assert.equal(owner.observationPhase,'work');assert.equal(delivered,false);
  reject(Error('Permanent work-phase failure'));await transition;
  assert.equal(delivered,true);assert.equal(owner.observationPhase,'quitting');
  assert.deepEqual([...owner.errors],['Permanent work-phase failure']);
  owner.pending=null;await assert.rejects(owner.assertExited(),/Process observation incomplete/);
});

function refreshOwnerFixture({fault,remainingSocket=false,gone=false,barrier=false}={}) {
  const moduleObject={exports:{}},realRequire=createRequire(filename),phases=[],socketReads=[],ports=[];
  const home='/owned/home',bundle=home+'/Disco.app',executable=bundle+'/Contents/MacOS/Disco';
  const socket='/var/folders/owned/T/scoped_dirABC123/SingletonSocket',canonical_socket='/private/var/folders/owned/T/scoped_dirABC123/SingletonSocket';
  const proof={socket,canonical_socket,profile_link:home+'/state/SingletonSocket'};let captures=0;
  const row=network=>({pid:100,created:1000,ppid:50,executable,isolation:{HOME:home,RIEKE_PREFERENCES_DIR:home+'/.rieke-os'},...network});
  function requireMock(name) {
    if(name==='node:fs/promises')return {realpath:async value=>value,lstat:async value=>{
      socketReads.push(value);if(remainingSocket&&value===canonical_socket)return {};
      throw Object.assign(Error('absent'),{code:'ENOENT'});
    }};
    if(name==='node:net')return {createConnection:({port})=>{ports.push(port);const stream=new EventEmitter();stream.destroy=()=>{};stream.setTimeout=()=>{};
      queueMicrotask(()=>stream.emit('error',{code:'ECONNREFUSED'}));return stream;}};
    if(name==='node:child_process')return {spawn:(_file,args,{stdio})=>{
      const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.stdin=new EventEmitter();
      let value=[];
      if(args.includes(exported.exports.TestProbe)) {
        const observation=JSON.parse(args.at(-1));phases.push(observation.phase);captures++;
        assert.equal(observation.barrier_quit,barrier&&captures===2?true:undefined);
        value={rows:[],singleton_refreshes:[],maintenance_absences:[]};
        if(captures===1)value.rows=[{...row({ports:[4319],listeners:[{host:'127.0.0.1',port:4319}],sockets:[socket]}),chromium_singleton_sockets:[proof]}];
        if(captures===2) {
          const prior=observation.singletons[0];assert.ok(prior);
          const event={...prior,prior_singleton:prior,historical_endpoints:{ports:[4320],listeners:[{host:'127.0.0.1',port:4320}],sockets:[socket,home+'/old.sock']},refresh_count:1,status:'socket-removed'};
          delete event.socket;delete event.canonical_socket;
          event.exit_notification={result:'timeout',timeout_ms:100};
          event.refresh_endpoints={ports:[4321],listeners:[{host:'127.0.0.1',port:4321}],sockets:[]};
          if(barrier){
            event.exit_notification.timeout_ms=180;event.elapsed_ms=181;event.settle_ms=0;
            if(fault==='too-long')event.exit_notification.timeout_ms++;
            if(fault==='late')event.elapsed_ms=250;
            if(fault==='wrong-settle')event.settle_ms=15;
          }
          if(fault==='foreign-refresh')event.refresh_endpoints.sockets.push('/foreign/other');
          if(fault==='bad-notice')event.exit_notification.result='unconfirmed';
          if(fault==='long-wait')event.exit_notification.timeout_ms=101;
          if(fault==='live-notice')event.exit_notification.result='exit-notified';
          if(fault==='old-session')event.session='00000000-0000-4000-8000-000000000000';
          if(fault==='foreign-history')event.historical_endpoints.sockets.push('/foreign/socket');
          if(fault==='changed-proof')event.prior_singleton={...prior,created:999};
          value={rows:[row({ports:[4321],listeners:[{host:'127.0.0.1',port:4321}],sockets:[]})],singleton_refreshes:[event],maintenance_absences:[]};
          if(gone){value.rows=[];event.status='fresh-root-absent';event.refresh_endpoints.sockets.push(home+'/fresh.sock');}
          if(barrier&&gone){
            event.refresh_endpoints=null;event.exit_notification.result='exit-notified';
            event.settle_ms=fault==='no-settle'?0:15;
            if(fault==='early')event.elapsed_ms=14;
          }
        }
      }
      const complete=()=>queueMicrotask(()=>{child.stdout.emit('data',Buffer.from(JSON.stringify(value)));child.emit('close',0);});
      if(stdio[0]==='ignore'){child.stdin=null;complete();}else child.stdin.end=complete;
      return child;
    }};
    return realRequire(name);
  }
  new vm.Script(source+'\nmodule.exports.barrier=BARRIER_DATABASE_SOURCE;',{filename}).runInNewContext({require:requireMock,module:moduleObject,process,Buffer,setTimeout,clearTimeout,setInterval,clearInterval});
  const owner=new moduleObject.exports.OwnedProcesses({python:'/inert',bundle,home,preferences:home+'/.rieke-os',userData:home+'/state',env:{},
    ...(barrier?{databaseIdentity:moduleObject.exports.barrier,maintenance:{runtime_store_sha256:'c'.repeat(64)}}:{})});
  owner.rootPid=100;owner.rootCreated=1000;
  return {owner,phases,socketReads,ports,socket,canonical_socket};
}
test('fresh snapshot preserves all historical endpoints without granting new external admission',async()=>{
  const f=refreshOwnerFixture();await f.owner.capture();await f.owner.beginQuitObservation();
  const rows=await f.owner.capture();assert.deepEqual([...rows[0].ports],[4321]);assert.deepEqual([...rows[0].sockets],[]);
  assert.deepEqual([...f.owner.ports],[4319,4320,4321]);
  assert.deepEqual([...f.owner.verifiedExternalSockets],[f.socket,f.canonical_socket]);
  const proof=await f.owner.assertExited();assert.equal(proof.singleton_refreshes.length,1);assert.equal(proof.sockets_removed,3);
  assert.deepEqual(f.ports,[4319,4320,4321]);assert.ok(f.socketReads.includes(f.socket)&&f.socketReads.includes(f.canonical_socket)&&f.socketReads.includes('/owned/home/old.sock'));
  assert.deepEqual(f.phases,['work','quitting','quitting']);
});
for(const fault of ['old-session','foreign-history','changed-proof','foreign-refresh','bad-notice','long-wait','live-notice'])test('capture refuses broadened refresh evidence: '+fault,async()=>{
  const {owner}=refreshOwnerFixture({fault});await owner.capture();await owner.beginQuitObservation();await assert.rejects(owner.capture());
});
test('fresh absence still verifies every observed socket and listener at exit',async()=>{
  const f=refreshOwnerFixture({gone:true});await f.owner.capture();await f.owner.beginQuitObservation();
  assert.equal((await f.owner.capture()).length,0);
  const receipt=await f.owner.assertExited();assert.equal(receipt.sockets_removed,4);
  assert.deepEqual(f.ports,[4319,4320,4321]);assert.ok(f.socketReads.includes('/owned/home/fresh.sock'));
});
test('snapshot removal does not excuse a surviving previously verified singleton file',async()=>{
  const {owner}=refreshOwnerFixture({remainingSocket:true});await owner.capture();await owner.beginQuitObservation();await owner.capture();
  await assert.rejects(owner.assertExited(),/Missing expected rejection/);
});

test('real interpreter resolves Darwin temp root even when CPython omits its symbolic confstr name',()=>{
  // Extract and execute the actual helper with unmodified platform/os modules.
  // No psutil import, process scan, application, filesystem mutation or socket.
  const script=String.raw`
import ast, json, os, sys
# Use the same bounded argument transport as the real probe. The public
# source exceeds 64 KiB and can stall spawnSync's synchronous stdin pipe.
source=ast.parse(sys.argv[1])
node=next(node for node in source.body if isinstance(node,ast.FunctionDef) and node.name=='darwin_user_temp_root')
exec(compile(ast.Module(body=[node],type_ignores=[]),'owned-observer-helper','exec'))
if sys.platform != 'darwin':
    try:darwin_user_temp_root()
    except AssertionError:print(json.dumps({'non_darwin_refused':True}))
    else:raise AssertionError('Non-Darwin must remain refused')
else:
    missing='CS_DARWIN_USER_TEMP_DIR' not in os.confstr_names
    if missing:
        try:os.confstr('CS_DARWIN_USER_TEMP_DIR')
        except ValueError:pass
        else:raise AssertionError('Expected the actual missing-name failure')
    value=darwin_user_temp_root()
    assert value == os.confstr(65537) and os.path.isdir(value)
    assert os.stat(value).st_uid == os.getuid()
    print(json.dumps({'numeric_selector':65537,'symbolic_name_missing':missing,'root':value}))
`;
  const result=spawnSync(process.env.DISCO_TEST_PYTHON||'python3',['-I','-B','-c',script,exported.exports.TestProbe],{encoding:'utf8',timeout:10000});
  assert.ifError(result.error);assert.equal(result.status,0,result.stderr);
  const value=JSON.parse(result.stdout);
  if(process.platform==='darwin'){assert.equal(value.numeric_selector,65537);assert.ok(path.isAbsolute(value.root));}
  else assert.equal(value.non_darwin_refused,true);
});


for(const mode of ['notice-gone','notice-later','notice-short-budget','timeout-gone','removed','fresh-gone'])
  test('v7 spends one shared singleton budget '+mode,()=>{
    const result=refreshProbe(mode,true);assert.equal(result.status,0,result.stderr);
    const [event]=JSON.parse(result.stdout).singleton_refreshes;
    assert.equal(event.refresh_count,1);
    assert.equal(event.exit_notification.timeout_ms,mode==='fresh-gone'?0:mode==='notice-short-budget'?66:180);
    assert.equal(event.settle_ms,mode.startsWith('notice-')?15:0);
    assert.ok(event.elapsed_ms>=event.settle_ms&&event.elapsed_ms<250);
    if(mode==='notice-later')assert.ok(event.elapsed_ms>=150);
  });
for(const mode of ['notice-mid-proof','notice-insufficient','notice-overrun','notice-live','notice-zombie','notice-denied',
  'notice-error','notice-wrong-pid','notice-extra','registration-denied','close-error','persistent','work-phase','no-prior',
  'prior-session','foreign-initial-socket','late-snapshot','reuse-after-wait','status-unavailable'])
  test('v7 preserves singleton refusal '+mode,()=>{
    const result=refreshProbe(mode,true);assert.notEqual(result.status,0);assert.equal(result.stdout,'');
    const metrics=JSON.parse(result.stderr.match(/TEST_REFRESH_METRICS=(.+)/)[1]);
    assert.equal(metrics.settles,['notice-mid-proof','notice-overrun','notice-live','notice-zombie','notice-denied'].includes(mode)?1:0);
    assert.ok(metrics.waits<=1&&metrics.snapshots<=1);
    if(mode==='notice-mid-proof'){assert.equal(metrics.fresh,3);assert.match(result.stderr,/fresh-identity/);}
    if(mode==='persistent')assert.equal(metrics.snapshots,1);
    if(mode==='notice-overrun'||mode==='notice-insufficient')assert.equal(metrics.fresh,2);
  });
for(const fault of [undefined,'too-long','late','wrong-settle','no-settle','early'])
  test('v7 singleton timing applies only to qualifying Quit '+(fault||'success'),async()=>{
    const {owner}=refreshOwnerFixture({fault,barrier:true,gone:!fault||fault==='no-settle'||fault==='early'});
    await owner.capture();await owner.beginQuitObservation();
    if(fault)await assert.rejects(owner.capture());
    else {await owner.capture();await owner.assertExited();}
  });

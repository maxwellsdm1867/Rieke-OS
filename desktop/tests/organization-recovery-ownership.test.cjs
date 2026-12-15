'use strict';
// Execute both production policy layers against synthetic immutable process facts.
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {readFileSync}=require('node:fs');
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {compileFunction}=require('node:vm');
const source=readFileSync(require.resolve('../e2e/organization-ownership.cjs'),'utf8');
const sha=s=>createHash('sha256').update(s).digest('hex');
const uuid='12345678-1234-4123-8123-123456789012';
function fixture(enabled=true){
  let rows,checks=0;
  const fake=async(_,args)=>{
    const {recovery}=JSON.parse(args.at(-1));
    checks++;
    const seals={reaper:1,helper:3};
    for(const role of ['app','root','monitor','child','database'])
      if(rows.some(row=>row.pid===recovery[role].pid))seals[role]=[role];
    const db=rows.find(r=>r.pid===recovery.database.pid);
    if(db){
      seals.database=['database',1,{},[recovery.database.port],['/mysql.sock']];
      if(!db.ports.length)seals.closing=db.sockets;
    }
    return {stdout:JSON.stringify({rows,recovery:seals,singleton_refreshes:[],maintenance_absences:[]})};
  };
  const {OwnedProcesses,policy}=compileFunction(source+
    '\nrun=fake;return {OwnedProcesses,policy:RECOVERY_DATABASE_SOURCE}', ['require','module','fake'])(require,{},fake);
  const bundle='/fake.app',home='/fixture',user_data=home+'/state',preferences=home+'/.rieke-os';
  const python=bundle+'/Contents/Resources/runtime/python/bin/python3.11';
  const owner=new OwnedProcesses({home,bundle,userData:user_data,preferences,maintenance:{runtime_store_sha256:sha('test')},
    databaseIdentity:enabled?policy:null});
  const proof={session:owner.observationSession,shutdown_sha256:sha('shutdown'),service_session_sha256:sha(uuid)};
  const binding={session_id:uuid,user_data,bundle};
  rows=[];
  let pid=process.pid+10;
  for(const [role,key,parent,executable,port] of [
    ['app','root',null,bundle+'/Contents/MacOS/Disco'],
    ['root','service','app',python,8111],['monitor','project','root',python,8112],
    ['database','child','monitor',bundle+'/Contents/Resources/runtime/mysql/bin/mysqld',8113],
    ['child',null,'monitor',python]]){
    pid++;
    const ppid=parent?binding[parent].pid:process.pid;
    const facts={pid,created:pid,...(port?{port}:{})};
    binding[role]={...facts,executable};
    if(key)proof[key]={...facts,ppid};
    rows.push({pid,created:pid,ppid,executable,isolation:{HOME:home},ports:port?[port]:[],
      listeners:port?[{host:'127.0.0.1',port}]:[],sockets:[]});
  }
  owner.rootPid=proof.root.pid;owner.rootCreated=proof.root.created;
  owner.mysqlInventory={proof,projectUuid:uuid,project:'/fixture/projects/synthetic-project'};
  const child={pid,created:pid,kernel_created:pid,executable_path_sha256:sha(python)};
  const retirement={job_uuid:uuid,progress_sha256:sha('progress'),monitor_job_sha256:sha('job'),
    child_absent:true,lease_acquired:true,authorization_status:409,drain_status:409,database_pid:proof.child.pid,
    clean_shutdown:true,database_absent:true,stale_service_removed:true,project_uuid:uuid,session_id:uuid};
  const control={gate:{version:8,scenario:'interrupted-import-recovery-v1'},job:{job_uuid:uuid},binding,scientificChild:child,
    closed:false,fixtureRoot:'/',projectPath:owner.mysqlInventory.project,projectUuid:uuid,
    harnessRoot:'/source',gatePath:'/gate',deadline:123,pin:{python:'/python',python_realpath:'/python'},
    identity:{pid:pid+1,parent:process.pid,created:1,executable:'/python',uid:process.getuid()},
    helperAnchor:{pid:pid+1,parent:process.pid,created:1,identity_verified:true},
    child:{pid:pid+1,spawnargs:['/python','-I','-B','-X','pycache_prefix=/barrier-bytecode',
      '/source/tools/organization_interrupted_recovery.py','recover-interrupted-import','--gate','/gate',
      '--fixture-root','/','--project-root',owner.mysqlInventory.project,'--project-uuid',uuid,
      '--deadline-utc',new Date(123).toISOString()]}};
  return {owner,rows,child,binding,retirement,control,checks:()=>checks,arm:()=>owner.armRecovery(binding,child,uuid,control)};
}
test('only D2 can arm once with the sealed session, monitor and witnessed child',async()=>{
  await assert.rejects(fixture(false).arm());
  for(const change of [f=>f.binding.session_id='wrong',f=>f.child.pid=f.binding.monitor.pid,
    f=>f.control.child.spawnargs.push('extra'),f=>f.control.helperAnchor.created++,
    f=>f.control.identity.uid++,f=>f.control.identity.parent++,f=>f.control.identity.executable='/other',
    f=>f.control.job.job_uuid='other',f=>f.control.gate.version=7,f=>f.control.closed=true,
    f=>f.binding.database.created++,f=>f.child.kernel_created=0,f=>f.child.executable_path_sha256=sha('other')]){
    const f=fixture();change(f);await assert.rejects(f.arm());assert.equal(f.checks(),0);
  }
  const f=fixture();await f.arm();await assert.rejects(f.arm());
  f.rows[4].ppid=1;await assert.rejects(f.owner.capture(),/identity or role/);
});
test('allow only sealed adoption and require full irreversible retirement with retained endpoint inventory',async()=>{
  const f=fixture();await f.arm();
  const [monitor]=f.rows.splice(2,1);
  f.rows[2].ppid=f.rows[3].ppid=1;await f.owner.capture();
  const gone=f.rows.splice(2);
  for(const key of Object.keys(f.retirement)){
    const record={...f.retirement};delete record[key];await assert.rejects(f.owner.completeRecovery(record));
  }
  await f.owner.completeRecovery(f.retirement);assert.equal(f.checks(),3);
  assert.equal(f.owner.snapshot().length,5);assert.equal(f.owner.ports.size,3);
  assert.equal(f.owner.mysqlInventory.proof.project.pid,monitor.pid);
  await assert.rejects(f.owner.completeRecovery(f.retirement));
  f.rows.push(gone[0]);await assert.rejects(f.owner.capture());
});
test('live database drain is monotone, preserves exit inventory and never proves retirement',async()=>{
  const f=fixture();const db=f.rows[3];db.sockets=['/mysql.sock'];await f.arm();
  db.ports=[];db.listeners=[];
  await assert.rejects(f.owner.capture());
  f.rows.splice(2,1);db.ppid=f.rows[3].ppid=1;
  await assert.rejects(f.owner.capture());
  f.rows.pop();await f.owner.capture();
  db.sockets=[];await f.owner.capture();
  assert.ok(f.owner.sockets.has('/mysql.sock')&&f.owner.ports.has(8113));
  db.sockets=['/mysql.sock'];await assert.rejects(f.owner.capture());
  db.sockets=[];db.ports=[8113];db.listeners=[{host:'127.0.0.1',port:8113}];
  await assert.rejects(f.owner.capture());
  db.ports=[];db.listeners=[];
  await assert.rejects(f.owner.completeRecovery(f.retirement));
});
test('only ordered version probes after monitor and importer absence qualify',async()=>{
  const f=fixture();await f.arm();
  const probe={...f.rows[3],ppid:f.control.identity.pid,pid:f.child.pid+10,ports:[],listeners:[]};
  f.rows.push(probe);await assert.rejects(f.owner.capture());
  f.rows.splice(2,1);f.rows[2].ppid=f.rows[3].ppid=1;
  await assert.rejects(f.owner.capture());
  f.rows.splice(3,1);
  for(const name of ['mysqld','mysql','mysqldump']){
    probe.pid++;probe.executable=f.binding.database.executable.replace(/mysqld$/,name);
    await f.owner.capture();
  }
  probe.pid++;await assert.rejects(f.owner.capture());
});
test('production Darwin proof with controlled kinfo rejects changed roles, nonabsence and reaper drift',()=>{
  const proof=source.slice(source.indexOf('def version_snapshot('),source.indexOf('version_row = None'))+
    source.slice(source.indexOf('def recovery_shutdown_marker('),source.indexOf('result = []\nfor process, item, exe, operation'));
  const result=spawnSync(process.env.DISCO_TEST_PYTHON||'python3',['-I','-B','-c',String.raw`
from types import SimpleNamespace as NS
from contextlib import nullcontext
import hashlib, json, posixpath, socket, stat, io
sys=NS(platform='darwin')
os=NS(getuid=lambda:501,getppid=lambda:99,path=posixpath)
home=preferences='/fixture'
class Missing(Exception): pass
class Zombie(Missing): pass
class Process:
    def __init__(self,pid):
        if pid in missing: raise missing[pid]()
        self.pid=pid
        self._proc=self
        self._ident=(pid,pid)
    def oneshot(self):return nullcontext()
    def name(self):return name
    def ppid(self):return census[self.pid][1]['ppid'] if self.pid!=1 else 0
    def cwd(self):return '/'
    def environ(self):return dict(HOME=home,RIEKE_PREFERENCES_DIR=preferences,RIEKE_DESKTOP_RUNTIME=runtime)
    def net_connections(self,kind):return connections
    def uids(self):return NS(real=0 if self.pid==1 else 501,effective=0 if self.pid==1 else 501)
    def create_time(self,monotonic=False):return self.pid
    def status(self):return 'running'
    def exe(self):return probe_exe if self.pid==8 else '/exact'
    def cmdline(self):return query if self.pid==8 else [argv]
missing={}
name='launchd'
argv='original'
psutil=NS(__version__='7.2.2',CONN_LISTEN='LISTEN',Process=Process,NoSuchProcess=Missing)
${proof}
live={}
version_row=None
bundle='/app'
runtime=bundle+'/Contents/Resources/runtime'
helper=dict(pid=7,created=7,parent=99,executable='/exact',argv=['original'])
marker=b'approved'
directory=NS(st_mode=stat.S_IFDIR,st_uid=501,st_ino=1,st_dev=1)
record=NS(st_mode=stat.S_IFREG|0o600,st_uid=501,st_ino=2,st_dev=1,st_ctime_ns=1,st_nlink=1,st_size=len(marker))
os.lstat=lambda p:record if p.endswith('.json') else directory
os.path=NS(dirname=posixpath.dirname,join=posixpath.join,realpath=lambda p:p,samestat=posixpath.samestat)
os.O_RDONLY,os.O_NOFOLLOW,os.O_NONBLOCK=1,2,4
os.fstat=lambda fd:record
os.open=lambda p,flags:7 if flags==7 else None
class Marker(io.BytesIO):
    def fileno(self):return 7
os.fdopen=lambda fd,mode:Marker(marker)
recovery={'helper':helper,'shutdown_sha256':hashlib.sha256(marker).hexdigest()}
for pid,role,parent in [(2,'app',99),(3,'root',2),(4,'monitor',3),(5,'database',4),(6,'child',4)]:
    recovery[role]=dict(pid=pid,ppid=parent,created=pid,kernel_created=pid,executable='/exact')
    live[pid]=dict(**recovery[role],ports=[],listeners=[],sockets=[],isolation=dict(HOME=home,RIEKE_PREFERENCES_DIR=preferences))
def listen(pid):
    recovery[next(role for role in ('root','monitor','database') if recovery[role]['pid']==pid)]['port']=8000+pid
    live[pid].update(ports=[8000+pid],listeners=[dict(host='127.0.0.1',port=8000+pid)])
def close(pid):live[pid].update(ports=[],listeners=[])
for pid in (3,4,5):listen(pid)
live[5]['sockets']=['/original']
def check():
    global census
    census={pid:(NS(_ident=(pid,pid)),row) for pid,row in live.items()}
    census[7]=(NS(_ident=(7,7)),dict(ppid=99,exe='/exact',create_time=7))
    anchors=set()
    seals=recovery_inventory(live,anchors)
    return seals,anchors
def refuse():
    try:check()
    except AssertionError:return
    raise Exception('unexpected permit')
recovery['seals'],anchors=check()
assert not anchors
for pid in (3,4,5):
    close(pid)
    refuse()
    listen(pid)
live[5]['ppid']=1
refuse()
del live[4]
live[6]['ppid']=1
refuse()
missing[4]=Zombie
refuse()
missing[4]=Missing
assert check()[1]=={5,6}
close(5)
refuse()
listen(5)
name='other'
refuse()
name='launchd'
argv='changed'
refuse()
argv='original'
live[6]['ppid']=2
refuse()
live[6]['ppid']=1
live[6]['created']=9
refuse()
del live[6]
missing[6]=Missing
connections=[]
for name_ in ('mysqld','mysql','mysqldump'):
    probe_exe=runtime+'/mysql/bin/'+name_
    query=[probe_exe,'--no-defaults','--version']
    item=dict(pid=8,ppid=7,create_time=8,exe=probe_exe)
    census[8]=(NS(_ident=(8,8)),item)
    connections=[NS(family=socket.AF_UNIX,laddr='',raddr='',status='NONE')]
    version_row=live[8]=version_snapshot(*census[8],probe_exe)
    assert check()[1]=={5,8}
    for query,connections in (([probe_exe,'--version'],[]),
            (query,[NS(family=socket.AF_INET)]),(query,[NS(family=socket.AF_UNIX,laddr='/named')]),
            (query,[NS(family=socket.AF_UNIX,laddr='',raddr='',status='LISTEN')])):
        try:version_snapshot(NS(_ident=(8,8)),item,probe_exe)
        except AssertionError:pass
        else:raise Exception('bad probe')
    connections=[]
live[9]=dict(ppid=8)
refuse()
del live[9]
helper['argv']=['changed']
refuse()
helper['argv']=['original']
close(5)
refuse()
del live[8]
version_row=None
marker=b'forged!!'
refuse()
marker=b'approved'
for field,value in [('st_uid',0),('st_mode',stat.S_IFREG|0o644),('st_nlink',2),('st_size',0)]:
    original=getattr(record,field)
    setattr(record,field,value)
    refuse()
    setattr(record,field,original)
live[5]['sockets']=['/foreign']
refuse()
live[5]['sockets']=['/original']
live[5]['listeners']=[dict(host='0.0.0.0',port=8005)]
refuse()
close(5)
helper['argv']=['changed']
refuse()
helper['argv']=['original']
recovery['seals'],anchors=check()
assert anchors=={5} and recovery['seals']['closing']==['/original']
live[5]['sockets']=[]
recovery['seals'],anchors=check()
assert recovery['seals']['closing']==[] and recovery['seals']['database'][3]==[8005]
live[5]['sockets']=['/original']
refuse()
listen(5)
refuse()
del live[5]
missing[5]=Missing
assert 'database' not in check()[0]
`],{encoding:'utf8',timeout:5000});
  assert.equal(result.status,0,result.stderr);
});

// Feed the complete observer a single child-first census. A version query is
// inaccessible as soon as iteration advances, even to an earlier handle.
function mysqlSweep(mode){
  const probe=compileFunction(source+'\nreturn PROBE',['require','module'])(require,{});
  const mock=String.raw`
import json,os,sys,socket,types
mode=sys.argv[1]
home='/isolated/home'
bundle=home+'/Disco.app'
runtime=bundle+'/Contents/Resources/runtime'
binary='mysql' if mode=='client' else mode if mode in ('mysql','mysqldump') else 'mysqld'
images={100:bundle+'/Contents/MacOS/Disco',200:runtime+'/python/bin/python3.11',300:runtime+'/mysql/bin/'+binary,400:runtime+'/other'}
parents={100:50,200:50 if mode=='controller' else 100,300:100 if mode=='root' else 200,400:300}
class Gone(Exception):pass
class Zombie(Gone):pass
class Denied(Exception):pass
past=False
lookups=0
class Proc:
    def __init__(self,pid,fresh=False):
        global lookups
        self.pid=pid
        if fresh and pid==300:
            lookups+=1
            if (past and mode not in ('ordinary','client')) or mode=='gone':raise Gone('secret')
            if mode=='zombie':raise Zombie('secret')
        self.last=pid==300 and lookups==2
        self._ident=(pid,pid+int(self.last and mode=='reuse'))
        self._proc=self
        self.info=dict(pid=pid,ppid=parents[pid],create_time=pid,exe=images[pid])
    def ppid(self):return 1 if self.last and mode=='changed-parent' else parents[self.pid]
    def create_time(self):return self.pid
    def exe(self):return 'secret' if self.last and mode=='changed-image' else images[self.pid]
    def status(self):return 'running'
    def uids(self):return types.SimpleNamespace(real=os.getuid(),effective=os.getuid()+int(self.last and mode=='uid'))
    def cmdline(self):
        if mode=='denied':raise Denied('secret')
        if mode=='client':return [self.exe(),'--no-defaults','--help']
        if mode in ('ordinary','ordinary-gone'):return [self.exe(),'--no-defaults','--basedir='+runtime+'/mysql','--datadir=/db']
        return [self.exe(),'--no-defaults','secret' if mode=='unknown' or self.last and mode=='changed-argv' else '--version']
    def environ(self):
        return dict(HOME='secret' if self.last and mode=='home' else home,
            RIEKE_DESKTOP_RUNTIME='secret' if mode=='runtime' else runtime)
    def net_connections(self,kind):
        if self.pid==300 and mode=='socket':return [types.SimpleNamespace(family=socket.AF_UNIX,laddr='/named')]
        if self.pid==300 and mode=='tcp':return [types.SimpleNamespace(family=socket.AF_INET)]
        return []
def scan_mock(attrs):
    global past
    yield Proc(300)
    past=True
    yield Proc(200)
    yield Proc(100)
    if mode=='descendant':yield Proc(400)
sys.modules['psutil']=types.SimpleNamespace(__version__='7.2.2',NoSuchProcess=Gone,ZombieProcess=Zombie,AccessDenied=Denied,
    STATUS_DEAD='dead',STATUS_ZOMBIE='zombie',CONN_LISTEN='LISTEN',Process=lambda pid:Proc(pid,True),process_iter=scan_mock)
os.getppid=lambda:50
sys.platform='darwin'
observation=dict(phase='work',session='00000000-0000-4000-8000-000000000000',singletons=[],trace_enabled=True,
    database_identity=dict(source_commit='bb69c7ecc26a7db78d6192bedef2009fa41c051d',desktop_sha256='1'*64,mysql_sha256='2'*64))
sys.argv=['probe',bundle,home,home+'/.rieke-os','100','100',json.dumps(dict(runtime_store_sha256='1'*64)),home+'/state',json.dumps(observation)]
`;
  return spawnSync(process.env.DISCO_TEST_PYTHON||'python3',['-I','-B','-c',mock+'\n'+probe+'\nassert lookups==2',mode],
    {timeout:5000,encoding:'utf8'});
}
test('managed MySQL queries must finish verification during discovery and retain their own role',()=>{
  for(const mode of ['mysql','mysqld','mysqldump','ordinary','client']){
    const result=mysqlSweep(mode);
    assert.equal(result.status,0,result.stderr);
    const row=JSON.parse(result.stdout).rows.find(r=>r.pid===300);
    assert.equal(row.version_probe,['ordinary','client'].includes(mode)?undefined:true);
    assert.deepEqual(row.isolation,{HOME:'/isolated/home',RIEKE_PREFERENCES_DIR:null});
    assert.equal(row.ppid,200);assert.equal(row.created,300);
  }
});
test('managed MySQL discovery refuses partial identity, foreign lineage, endpoint or ambiguous command',()=>{
  for(const mode of ['unknown','changed-argv','changed-image','reuse','home','runtime','uid','tcp','socket',
    'changed-parent','descendant','controller','root','denied','gone','zombie','ordinary-gone']){
    const result=mysqlSweep(mode);assert.ifError(result.error);
    assert.notEqual(result.status,0,mode);assert.equal(result.stdout,'');assert.doesNotMatch(result.stderr,/secret/);
    if(mode==='ordinary-gone')assert.match(result.stderr,/initial-lookup/);
    if(mode==='gone'||mode==='zombie')assert.match(result.stderr,/mysql-version/);
  }
});
test('JS rejects reclassification and forged endpoints on version rows',async()=>{
  const f=fixture();await f.arm();
  const version={...f.rows[3],pid:f.child.pid+5,version_probe:true,ports:[],listeners:[]};
  f.rows.push(version);await f.owner.capture();
  version.ports=[4200];await assert.rejects(f.owner.capture());
  version.ports=[];delete version.version_probe;await assert.rejects(f.owner.capture(),/identity or role/);
});

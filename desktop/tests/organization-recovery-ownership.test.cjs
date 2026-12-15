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
    const seals={reaper:1};
    for(const role of ['app','root','monitor','child','database'])
      if(rows.some(row=>row.pid===recovery[role].pid))seals[role]=[role];
    return {stdout:JSON.stringify({rows,recovery:seals,singleton_refreshes:[],maintenance_absences:[]})};
  };
  const {OwnedProcesses,policy}=compileFunction(source+
    '\nrun=fake;return {OwnedProcesses,policy:RECOVERY_DATABASE_SOURCE}', ['require','module','fake'])(require,{},fake);
  const bundle='/fake.app',home='/fixture',user_data=home+'/state',preferences=home+'/.rieke-os';
  const python=bundle+'/Contents/Resources/runtime/python/bin/python3.11';
  const owner=new OwnedProcesses({home,bundle,userData:user_data,preferences,maintenance:{runtime_store_sha256:sha('test')},
    databaseIdentity:enabled?policy:null});
  const proof={session:owner.observationSession,service_session_sha256:sha(uuid)};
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
  owner.mysqlInventory={proof,projectUuid:uuid};
  const child={pid,created:pid,kernel_created:pid,executable_path_sha256:sha(python)};
  const retirement={job_uuid:uuid,progress_sha256:sha('progress'),monitor_job_sha256:sha('job'),
    child_absent:true,lease_acquired:true,authorization_status:409,drain_status:409,database_pid:proof.child.pid,
    clean_shutdown:true,database_absent:true,stale_service_removed:true,project_uuid:uuid,session_id:uuid};
  return {owner,rows,child,binding,retirement,checks:()=>checks,arm:()=>owner.armRecovery(binding,child,uuid)};
}
test('only D2 can arm once with the sealed session, monitor and witnessed child',async()=>{
  await assert.rejects(fixture(false).arm());
  for(const change of [f=>f.binding.session_id='wrong',f=>f.child.pid=f.binding.monitor.pid,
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
test('production Darwin proof with controlled kinfo rejects changed roles, nonabsence and reaper drift',()=>{
  const proof=source.slice(source.indexOf('def recovery_inventory('),source.indexOf('result = []\nfor process, item, exe, operation'));
  const result=spawnSync(process.env.DISCO_TEST_PYTHON||'python3',['-I','-B','-c',String.raw`
from types import SimpleNamespace as NS
from contextlib import nullcontext
import hashlib, json
sys=NS(platform='darwin')
os=NS(getuid=lambda:501)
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
    def ppid(self):return live[self.pid]['ppid'] if self.pid!=1 else 0
    def uids(self):return NS(real=0 if self.pid==1 else 501,effective=0 if self.pid==1 else 501)
    def create_time(self,monotonic=False):return self.pid
    def status(self):return 'running'
    def exe(self):return '/exact'
    def cmdline(self):return [argv]
missing={}
name='launchd'
argv='original'
psutil=NS(__version__='7.2.2',Process=Process,NoSuchProcess=Missing)
${proof}
live={}
recovery={}
for pid,role,parent in [(2,'app',99),(3,'root',2),(4,'monitor',3),(5,'database',4),(6,'child',4)]:
    recovery[role]=dict(pid=pid,ppid=parent,created=pid,kernel_created=pid,executable='/exact')
    live[pid]=dict(**recovery[role],ports=[],listeners=[],sockets=[],isolation=dict(HOME=home,RIEKE_PREFERENCES_DIR=preferences))
def check():
    global census
    census={pid:(NS(_ident=(pid,pid)),row) for pid,row in live.items()}
    anchors=set()
    seals=recovery_inventory(live,anchors)
    return seals,anchors
def refuse():
    try:check()
    except AssertionError:return
    raise Exception('unexpected permit')
recovery['seals'],anchors=check()
assert not anchors
live[5]['ppid']=1
refuse()
del live[4]
live[6]['ppid']=1
refuse()
missing[4]=Zombie
refuse()
missing[4]=Missing
assert check()[1]=={5,6}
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
`],{encoding:'utf8',timeout:5000});
  assert.equal(result.status,0,result.stderr);
});

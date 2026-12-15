'use strict';
// Execute the real observer policy with controlled process facts. No application,
// helper executable, host process/environment inspection or native runtime runs.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const vm=require('node:vm');
const {createRequire}=require('node:module');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {test}=require('node:test');
const runtimeScript='reviewed runtime-store fixture\n';
const runtimeHash=createHash('sha256').update(runtimeScript).digest('hex');
async function fixture(t,managed=false) {
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'disco-maintenance-policy-test-')));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const home=path.join(root,'home'),preferences=path.join(home,'.rieke-os');
  const bundle=managed?path.join(home,'Library/Application Support/Rieke OS/application-versions/unsigned-testing/darwin-arm64/generations',
    'a49178106ce78abe6038012ed42971a5e4fb0c7ef2ae2eec7d2e96f10a652349','Disco.app'):path.join(home,'store/generations/fixture/Disco.app');
  const plist=path.join(home,'Applications/Disco.app/Contents/Info.plist');
  await fs.mkdir(path.dirname(plist),{recursive:true});await fs.writeFile(plist,'inert plist');
  const executable=path.join(bundle,'Contents/MacOS/Disco'),python=path.join(bundle,'Contents/Resources/runtime/python/bin/python3.11');
  const environment={HOME:home,RIEKE_PREFERENCES_DIR:preferences,SECRET:'must never be emitted'};
  const rootProcess={pid:100,ppid:50,created:1000,exe:executable,args:[executable],env:environment};
  const parent={pid:200,ppid:100,created:1001,exe:python,args:[python,'-I','-B','-c',runtimeScript],env:environment};
  const child={pid:300,ppid:200,created:1002,exe:'/usr/bin/defaults',args:['/usr/bin/defaults','export','com.apple.dock','-'],env:environment};
  const filename=path.resolve(__dirname,'../e2e/organization-ownership.cjs'),moduleObject={exports:{}};
  new vm.Script((await fs.readFile(filename,'utf8'))+'\nmodule.exports.TestProbe=PROBE;',{filename}).runInNewContext({
    require:createRequire(filename),module:moduleObject,process,Buffer,setTimeout,clearTimeout,setInterval,clearInterval});
  return {root,home,preferences,bundle,plist,rootProcess,parent,child,probe:moduleObject.exports.TestProbe};
}
function observe(f,{root=f.rootProcess,parent=f.parent,child=f.child,policy={runtime_store_sha256:runtimeHash},mode='normal',childCount=1}={}) {
  const rows=[root,...(f.service?[f.service]:[]),parent,...Array.from({length:childCount},(_,i)=>({...child,pid:child.pid+i,created:child.created+i}))];
  const input=JSON.stringify({rows,trace:f.trace,database:f.database,mysql:f.mysqlQuit,parent_python:f.service?.exe,bundle:f.bundle,home:f.home,preferences:f.preferences,policy,mode});
  const mock=String.raw`
import json, os, sys, types, time
spec=json.loads(sys.stdin.read())
class Gone(Exception): pass
class Zombie(Gone): pass
class Denied(Exception): pass
clock=0.; gone=set(); mutated_pids=set(); calls={}; mode=spec['mode']
def sleep(seconds):
    global clock
    assert 0 < seconds <= .01
    clock+=seconds
time.monotonic=lambda:clock; time.sleep=sleep
class Proc:
    def __init__(self,row):
        self.row=row; self.pid=row['pid']; self.reads=0
        self._ident=(self.pid,row['created'])
        self._proc=types.SimpleNamespace(create_time=self.kernel_birth,exe=self.exe)
        self.info={'pid':self.pid,'ppid':row['ppid'],'create_time':row['created'],'exe':row['exe']}
    def kernel_birth(self,*,monotonic):
        assert monotonic is True
        return self.row['birth'].pop(0)
    def create_time(self):
        if self.pid in gone:raise Gone()
        if mode=='identity-denied' and self.pid in mutated_pids:raise Denied('secret argv')
        # A PID birth change outlives any one psutil handle.
        self.row['birth_reads']=self.row.get('birth_reads',0)+1
        if mode=='reuse-after-read' and self.pid in mutated_pids:return self.row['created']+1
        return self.row['created']+(1 if self.row.get('reuse_after_first') and self.row['birth_reads']>1 else 0)
    def ppid(self): return self.row['ppid']+(1 if mode=='parent-change' and self.pid in mutated_pids else 0)
    def uids(self): return types.SimpleNamespace(real=os.getuid()+(1 if self.row.get('foreign_uid') or mode=='uid-change' and self.pid in mutated_pids else 0))
    def status(self):
        if self.row.get('zombie'):return 'zombie'
        if mode=='zombie-status' and self.pid in mutated_pids:return 'zombie'
        return 'running'
    def exe(self):
        if mode=='exe-change' and self.pid in mutated_pids:return '/foreign'
        return self.row['exe']
    def cmdline(self):
        global clock
        calls[self.pid]=calls.get(self.pid,0)+1
        if self.pid==301 and mode=='fresh-child-absent':return self.row['args']
        if self.pid==200 and mode=='unreviewed-parent-absence':
            gone.add(300)
            raise Denied('secret argv')
        if self.pid < 300:
            if mode=='parent-retry' and self.pid==200 and calls[self.pid]==1:raise Denied('secret argv')
            return self.row['args']
        if mode in ('normal','database-quit','parent-retry','final-gone','final-zombie','final-unavailable'):return self.row['args']
        if mode=='database-unknown-class':
            clock+=12
            raise type('SensitiveClassName',(Exception,),{})('secret argv')
        if mode=='database-final-argv':
            if calls[self.pid]==1:return self.row['args']
            clock+=.012
            raise Denied('secret argv')
        if mode=='io-error':raise OSError('secret argv')
        if mode=='both-gone':
            gone.update((self.pid,200))
            raise Denied('secret argv')
        if mode=='retry-limit' and calls[self.pid]>=25:return self.row['args']
        if mode=='final-retry-limit' and calls[self.pid]==25:return self.row['args']
        if mode=='retry-success' and calls[self.pid]>1:return self.row['args']
        if mode in ('fresh-child-absent','bounded-absences','late-absence'):
            gone.add(self.pid)
            if mode=='late-absence':clock+=.251
            raise Denied('secret argv')
        if mode=='cmdline-gone-only':raise Gone('secret argv')
        if mode=='zombie':raise Zombie('secret argv')
        if mode in ('parent-gone-child-live','root-gone-child-live'):
            gone.add(200 if mode=='parent-gone-child-live' else 100)
            raise Denied('secret argv')
        if mode in ('reuse-after-read','parent-change','uid-change','identity-denied','exe-change','zombie-status'):
            mutated_pids.add(self.pid)
            if mode=='reuse-after-read':return self.row['args']
            raise Denied('secret argv')
        if mode=='late-success':clock+=.251;return self.row['args']
        raise Denied('secret argv')
    def cwd(self):return self.row['cwd']
    def children(self):return self.row.get('children',[])
    def environ(self):
        if self.row.get('deny_once'):
            self.row['deny_once']=False
            raise Denied('secret argv')
        return self.row['env']
    def net_connections(self,kind):
        if self.row.get('endpoint'):return [object()]
        if self.pid==300 and mode.startswith('final-') and mode!='final-retry-limit':
            if mode!='final-unavailable':gone.add(self.pid)
            if mode=='final-zombie':raise Zombie('secret argv')
            raise Gone('secret argv')
        return []
processes={r['pid']:Proc(r) for r in spec['rows']}
if mode=='database-malformed':
    processes[300].info.update(pid='secret argv',ppid=200.0,create_time=float('nan'))
if mode.startswith('refusal-'):
    # Catch extra inspection of the unrecognized descendant or parent.
    def forbidden(*args,**kwargs):raise RuntimeError('secret argv')
    for proc in processes.values():
        if proc.pid!=100:
            for name in ('create_time','ppid','uids','status','exe','cmdline','environ','net_connections'):
                setattr(proc,name,forbidden)
    if mode=='refusal-malformed':
        processes[300].info.update(pid=True,ppid=200.0,create_time=float('nan'))
        processes[200].info.update(create_time=float('inf'))
    if mode=='refusal-secret':
        processes[300].info.update(pid='secret argv',create_time='secret argv')
        processes[200].info.update(create_time='must never be emitted')
psutil=types.ModuleType('psutil'); psutil.STATUS_ZOMBIE='zombie'; psutil.STATUS_DEAD='dead'; psutil.NoSuchProcess=Gone; psutil.ZombieProcess=Zombie; psutil.AccessDenied=Denied; psutil.CONN_LISTEN='LISTEN'
project_probes=[]
def process(pid):
    if mode.startswith('project-') and pid in (300,200):
        project_probes.append(pid)
        assert project_probes in ([300],[300,200])
        if pid==300:
            if mode=='project-database-live':return processes[pid]
            if mode=='project-database-zombie':raise Zombie('secret argv')
            if mode=='project-database-denied':raise Denied('secret argv')
            raise Gone('secret argv')
        if mode=='project-live':return processes[pid]
        if mode=='project-zombie':raise Zombie('secret argv')
        if mode=='project-denied':raise Denied('secret argv')
        if mode=='project-service-gone':gone.add(150)
        if mode=='project-root-gone':gone.add(100)
        if mode=='project-service-drift':processes[150].row['args'][6]='secret argv'
        if mode=='project-service-environment':processes[150].row['env']['HOME']='secret argv'
        if mode!='project-reappeared':gone.add(200)
        raise Gone('secret argv')
    if mode.startswith('mysql-') and pid==300:
        project_probes.append(pid)
        assert project_probes==[300]
        if mode=='mysql-live':return processes[pid]
        if mode=='mysql-zombie':raise Zombie('secret argv')
        if mode=='mysql-denied':raise Denied('secret argv')
        if mode=='mysql-parent-gone':gone.add(200)
        if mode=='mysql-service-gone':gone.add(150)
        if mode=='mysql-root-gone':gone.add(100)
        if mode=='mysql-parent-drift':processes[200].row['args'][-1]='8'
        if mode!='mysql-reappeared':gone.add(300)
        raise Gone('secret argv')
    if mode.startswith('refusal-') and pid!=100:forbidden()
    if pid==300 and mode=='no-initial-identity':raise Gone('secret argv')
    if pid not in processes or pid in gone:raise Gone()
    if spec.get('trace'):return Proc(processes[pid].row)
    if spec.get('database') and pid in (150,200) and not spec.get('mysql'):
        return Proc(processes[pid].row)
    return processes[pid]
psutil.Process=process; psutil.process_iter=lambda fields:[p for p in processes.values() if p.pid not in gone]
if mode.startswith(('project-drain-','mysql-drain-')):
    database_wait=mode.startswith('mysql-')
    fault=mode.split('-')[-1]
    filename=os.path.join(spec['home'],'state/backend/desktop-services.json')
    if database_wait:filename=os.path.join(spec['home'],'projects/synthetic-project/database/native-runtime.json')
    empty=json.dumps(dict(version=1,services=[],database_operations=[]))
    def publish():
        if database_wait:
            if fault=='same':os.rename(filename,filename+'.old')
            else:os.unlink(filename)
            if fault=='bad':
                with open(filename,'x') as f:f.write('{}')
            return
        if fault=='same':
            with open(filename,'w') as f:f.write(empty)
            return
        with open(filename+'.tmp','x') as f:
            os.fchmod(f.fileno(),0o600)
            f.write('{}' if fault=='bad' else empty)
        os.replace(filename+'.tmp',filename)
    if fault=='open':
        real_open=os.open
        def replace_after_open(path,flags):
            fd=real_open(path,flags)
            if path==filename:
                os.open=real_open
                publish()
            return fd
        os.open=replace_after_open
    class Queue:
        def control(self,changes,count,timeout):
            global clock
            assert project_probes==([] if database_wait else [300])
            if changes:
                assert count==timeout==0
                self.watch,=changes
                if fault=='race':publish()
                if fault=='error':raise OSError('secret argv')
                return []
            assert count==1 and 0<timeout<=.2 and fault!='race'
            if fault=='timeout':return []
            if fault=='slow':clock+=.251
            if fault=='flag':self.watch.flags|=128
            if fault=='wrong':self.watch.ident+=1
            if fault=='unexpected':self.watch.fflags=64
            if fault=='combined':self.watch.fflags=17
            if fault=='linkonly':self.watch.fflags=16
            if fault=='extraneous':self.watch.fflags=65
            if fault!='stale':publish()
            return [self.watch]
        def close(self):pass
    sys.modules['select']=types.SimpleNamespace(kqueue=Queue,kevent=lambda fd,**kw:types.SimpleNamespace(ident=fd,**kw),
        KQ_FILTER_VNODE=1,KQ_EV_ADD=1,KQ_EV_ONESHOT=2,KQ_EV_CLEAR=4,KQ_EV_EOF=8,KQ_NOTE_DELETE=1,KQ_NOTE_RENAME=2,KQ_NOTE_LINK=16)
if mode.startswith('project-'):
    def project_scans(fields):
        if mode=='project-conflict':
            processes[200].info['exe']=None if project_scans.first else spec['parent_python']
        project_scans.first=True
        show_mysql=mode in ('project-simultaneous','project-attached-database')
        return [p for p in processes.values() if p.pid not in gone and (p.pid!=300 or show_mysql)]
    project_scans.first=False
    psutil.process_iter=project_scans
if mode=='mysql-conflict':
    def scans(fields):
        processes[300].info['exe']=None if scans.first else spec['bundle']+'/Contents/Resources/runtime/mysql/bin/mysqld'
        scans.first=True
        return list(processes.values())
    scans.first=False
    psutil.process_iter=scans
sys.modules['psutil']=psutil
if spec.get('database'):
    sys.platform='darwin'
    psutil.__version__='7.2.2'
if spec.get('trace'):
    psutil._psplatform=types.SimpleNamespace(cext=types.SimpleNamespace(proc_environ=lambda pid:processes[pid].row['raw']))
sys.argv=['probe',spec['bundle'],spec['home'],spec['preferences'],'100','1000',json.dumps(spec['policy']),os.path.join(spec['home'],'state'),json.dumps({'trace_enabled':bool(spec.get('trace')),'database_identity':spec.get('database'),'mysql_quit':spec.get('mysql'),'phase':'quitting' if mode=='database-quit' or mode.startswith(('mysql-','project-')) and mode not in ('mysql-work','project-work') else 'work','session':'00000000-0000-4000-8000-000000000001','singletons':[]})]
`;
  const result=spawnSync(process.env.DISCO_TEST_PYTHON||'python3',['-I','-B','-c',mock+'\n'+f.probe],{input,encoding:'utf8',timeout:10000});
  assert.ifError(result.error);
  assert(!result.stdout.includes('must never be emitted'));assert(!result.stderr.includes('must never be emitted'));
  assert(!result.stderr.includes(runtimeScript.trim()));assert(!result.stdout.includes(runtimeScript.trim()));assert(!result.stdout.includes('secret argv'));assert(!result.stderr.includes('secret argv'));
  return result;
}
for(const operation of ['plist','dock','processes'])test('admits only source-bound '+operation+' maintenance observation',async t=>{
  const f=await fixture(t);let child=f.child;
  if(operation==='plist')child={...child,ppid:100,exe:'/usr/libexec/PlistBuddy',args:['/usr/libexec/PlistBuddy','-c','Print :DiscoRuntimeGenerationProtocol',f.plist]};
  if(operation==='processes')child={...child,exe:'/bin/ps',args:['/bin/ps','-axww','-o','pid=,command=']};
  const result=observe(f,{child});assert.equal(result.status,0,result.stderr);
  const {rows}=JSON.parse(result.stdout),found=rows.find(row=>row.pid===300);
  assert.equal(found.maintenance_operation,{plist:'front-door-generation-protocol',dock:'read-dock-references',processes:'read-generation-processes'}[operation]);
  assert.equal(found.created,1002);assert.equal(found.ppid,child.ppid);
  assert(!Object.hasOwn(found,'args'));assert(!Object.hasOwn(found,'env'));
});
for(const failure of ['wrong-script','wrong-parent','wrong-path','wrong-operation','unknown-executable','pid-reuse','parent-pid-reuse','root-pid-reuse','wrong-policy-hash','wrong-home','wrong-parent-home','foreign-uid','no-policy']) {
  test('refuses maintenance helper with '+failure,async t=>{
    const f=await fixture(t);let root=f.rootProcess,parent=f.parent,child=f.child,policy={runtime_store_sha256:runtimeHash};
    if(failure==='wrong-script')parent={...parent,args:[...parent.args.slice(0,4),'unreviewed code']};
    if(failure==='wrong-parent')parent={...parent,ppid:50};
    if(failure==='wrong-path')child={...child,ppid:100,exe:'/usr/libexec/PlistBuddy',args:['/usr/libexec/PlistBuddy','-c','Print :DiscoRuntimeGenerationProtocol','/other/Info.plist']};
    if(failure==='wrong-operation')child={...child,args:['/usr/bin/defaults','write','com.apple.dock','different']};
    if(failure==='unknown-executable')child={...child,exe:'/usr/bin/curl',args:['/usr/bin/curl','https://invalid.example']};
    if(failure==='pid-reuse')child={...child,reuse_after_first:true};
    if(failure==='parent-pid-reuse')parent={...parent,reuse_after_first:true};
    if(failure==='root-pid-reuse')root={...root,reuse_after_first:true};
    if(failure==='wrong-policy-hash')policy={runtime_store_sha256:'0'.repeat(64)};
    if(failure==='wrong-home')child={...child,env:{...child.env,HOME:'/other'}};
    if(failure==='wrong-parent-home')parent={...parent,env:{...parent.env,HOME:'/other'}};
    if(failure==='foreign-uid')child={...child,foreign_uid:true};
    if(failure==='no-policy')policy=null;
    const result=observe(f,{root,parent,child,policy});assert.notEqual(result.status,0);assert.match(result.stderr,/AssertionError|RuntimeError/);
    assert.equal(result.stdout,'','Rejected processes never produce a partial successful inventory');
  });
}

for(const mode of ['retry-success','parent-retry','retry-limit'])test('actual PROBE verifies bounded same-identity '+mode,async t=>{
  const f=await fixture(t),result=observe(f,{mode});assert.equal(result.status,0,result.stderr);
  const value=JSON.parse(result.stdout);assert.equal(value.rows.find(row=>row.pid===300).maintenance_operation,'read-dock-references');assert.deepEqual(value.maintenance_absences,[]);
});
test('fresh exact child absence is explicit evidence, never successful maintenance admission',async t=>{
  const f=await fixture(t),result=observe(f,{mode:'fresh-child-absent'});assert.equal(result.status,0,result.stderr);
  const value=JSON.parse(result.stdout);assert.ok(!value.rows.some(row=>row.pid===300));assert.equal(value.maintenance_absences.length,1);
  const event=value.maintenance_absences[0];assert.equal(event.pid,300);assert.equal(event.created,1002);assert.equal(event.ppid,200);
  assert.equal(event.verified_missing,true);assert.match(event.executable_sha256,/^[a-f0-9]{64}$/);assert.equal(event.attempts,2);
  assert.equal(event.stage,'after-child-argv-denied');assert.ok(!Object.hasOwn(event,'maintenance_operation'));assert.ok(!Object.hasOwn(event,'isolation'));
});
for(const mode of ['live-denied','unreviewed-parent-absence','no-initial-identity','final-unavailable','both-gone','io-error','final-retry-limit','cmdline-gone-only','zombie','parent-gone-child-live','root-gone-child-live',
  'reuse-after-read','parent-change','uid-change','identity-denied','exe-change','zombie-status','late-success','late-absence'])
  test('actual PROBE refuses '+mode+' without partial success',async t=>{
    const f=await fixture(t),result=observe(f,{mode});assert.notEqual(result.status,0);assert.equal(result.stdout,'');
    assert.match(result.stderr,/Owned maintenance argv observation unconfirmed/);
    if(mode.startsWith('late-')||mode==='live-denied')assert.match(result.stderr,/argv-deadline/);
  });
test('unknown executable is rejected before argv retry or disappearance treatment',async t=>{
  const f=await fixture(t),result=observe(f,{mode:'fresh-child-absent',child:{...f.child,exe:'/usr/bin/curl'}});
  assert.notEqual(result.status,0);assert.match(result.stderr,/Unexpected descendant executable/);assert.equal(result.stdout,'');
});
test('managed closure does not rediscover a verified absent maintenance child when a sibling is admitted',async t=>{
  const f=await fixture(t,true);f.rootProcess.ppid=process.pid;f.trace=true;
  f.database={source_commit:dbCommit,desktop_sha256:dbHash('desktop'),mysql_sha256:dbHash('mysql')};
  const result=observe(f,{mode:'fresh-child-absent',childCount:2});
  assert.equal(result.status,0,result.stderr);
  const {rows,maintenance_absences}=JSON.parse(result.stdout);
  assert.deepEqual(rows.map(r=>r.pid),[100,200,301]);
  assert.deepEqual(maintenance_absences.map(r=>r.pid),[300]);
});
test('actual PROBE bounds explicit maintenance absence records',async t=>{
  const f=await fixture(t),atLimit=observe(f,{mode:'bounded-absences',childCount:16});assert.equal(atLimit.status,0,atLimit.stderr);
  assert.equal(JSON.parse(atLimit.stdout).maintenance_absences.length,16);
  const overflow=observe(f,{mode:'bounded-absences',childCount:17});assert.notEqual(overflow.status,0);assert.equal(overflow.stdout,'');assert.match(overflow.stderr,/record bound exceeded/);
});
test('final inventory rechecks child absence and refuses a zombie even after disappearance',async t=>{
  const f=await fixture(t),gone=observe(f,{mode:'final-gone'}),zombie=observe(f,{mode:'final-zombie'});
  assert.equal(gone.status,0,gone.stderr);
  const value=JSON.parse(gone.stdout);
  assert.ok(!value.rows.some(row=>row.pid===300));assert.equal(value.maintenance_absences.length,1);
  assert.equal(value.maintenance_absences[0].stage,'missing-row');
  assert.notEqual(zombie.status,0);assert.match(zombie.stderr,/Maintenance row zombie/);assert.equal(zombie.stdout,'');
});
test('root PlistBuddy and store ps retain exact operations across transient denial',async t=>{
  const f=await fixture(t);
  for(const [ppid,exe,args,operation] of [
    [100,'/usr/libexec/PlistBuddy',['-c','Print :DiscoRuntimeGenerationProtocol',f.plist],'front-door-generation-protocol'],
    [200,'/bin/ps',['-axww','-o','pid=,command='],'read-generation-processes']
  ]){
    const child={...f.child,ppid,exe,args:[exe,...args]};
    const retry=observe(f,{mode:'retry-success',child});assert.equal(retry.status,0,retry.stderr);
    assert.equal(JSON.parse(retry.stdout).rows.find(row=>row.pid===300).maintenance_operation,operation);
    const gone=observe(f,{mode:'fresh-child-absent',child});assert.equal(gone.status,0,gone.stderr);
    assert.equal(JSON.parse(gone.stdout).maintenance_absences[0].ppid,ppid);
    const invalid=observe(f,{mode:'retry-success',child:{...child,args:[exe,'secret argv']}});
    assert.notEqual(invalid.status,0);assert.equal(invalid.stdout,'');assert.match(invalid.stderr,/child-argv-invalid/);
  }
});

async function consumer({count=1,patch={},policy=true,conflict=false}={}){
  const filename=path.resolve(__dirname,'../e2e/organization-ownership.cjs'),moduleObject={exports:{}};
  const localRequire=createRequire(filename),{EventEmitter}=require('node:events');
  let nextPid=300;
  function mockRequire(name){
    if(name==='node:fs/promises')return {realpath:async name=>name};
    if(name!=='node:child_process')return localRequire(name);
    return {spawn:(_file,args,{stdio})=>{
      const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();
      const complete=()=>queueMicrotask(()=>{
        let value=[];
        if(args.includes(moduleObject.exports.TestProbe)){
          const {session}=JSON.parse(args.at(-1));
          const events=Array.from({length:args[7]==='0'?0:count},()=>({
            pid:nextPid++,ppid:200,created:1002,attempts:2,session,verified_missing:true,
            executable_sha256:createHash('sha256').update('/usr/bin/defaults').digest('hex'),
            stage:'after-child-argv-denied',...patch
          }));
          value={rows:conflict?[{pid:300}]:[],singleton_refreshes:[],maintenance_absences:events};
        }
        child.stdout.emit('data',Buffer.from(JSON.stringify(value)));child.emit('close',0);
      });
      if(stdio[0]==='ignore')complete();else child.stdin={on(){},end:complete};
      return child;
    }};
  }
  new vm.Script((await fs.readFile(filename,'utf8'))+'\nmodule.exports.TestProbe=PROBE;',{filename}).runInNewContext({
    require:mockRequire,module:moduleObject,process,Buffer,setTimeout,clearTimeout,setInterval,clearInterval});
  const owner=new moduleObject.exports.OwnedProcesses({python:'inert',maintenance:policy?{runtime_store_sha256:runtimeHash}:null});
  owner.rootPid=100;owner.rootCreated=1000;return owner;
}
test('consumer retains absence history through exit separately from admitted identities',async()=>{
  const owner=await consumer({count:16});
  for(let i=0;i<16;i++)await owner.capture();
  await assert.rejects(owner.capture(),/history bound/);
  const receipt=await owner.assertExited();
  assert.equal(receipt.recorded_processes,0);assert.equal(receipt.maintenance_absences.length,256);
  assert.ok(receipt.maintenance_absences.every(event=>event.session===owner.observationSession));
});
test('consumer rejects malformed, contradictory, unreviewed and excessive absence records',async()=>{
  for(const options of [{count:17},{policy:false},{conflict:true},{count:2,patch:{pid:301}},
    ...[{session:'other'},{pid:100},{ppid:100},{attempts:33},{stage:'foreign'},{created:0},
      {executable_sha256:'0'.repeat(64)},{verified_missing:false},{maintenance_operation:'read-dock-references'},
      {isolation:{}},{args:[]}].map(patch=>({patch}))]){
    const owner=await consumer(options);
    await assert.rejects(owner.capture(),{code:'ERR_ASSERTION'});
    assert.equal(owner.maintenanceAbsences.length,0);
  }
});

function refusedDescendant(f,exe,options={}){
  const result=observe(f,{mode:'refusal-ordinary',...options,
    child:{...f.child,args:['secret argv'],...options.child,exe}});
  assert.equal(result.status,1);assert.equal(result.stdout,'');
  const found=result.stderr.match(/AssertionError: Unexpected descendant executable or operation; environment not retained (\{[^\n]+\})\s*$/);
  assert.ok(found,'Original refusal and one compact diagnostic required');
  assert.ok(Buffer.byteLength(found[1])<=384);assert.ok(!result.stderr.includes(f.root));
  const detail=JSON.parse(found[1]);
  assert.deepEqual(Object.keys(detail).sort(),['created','executable_availability','executable_sha256','parent_created',
    'parent_executable_sha256','pid','ppid']);
  return detail;
}
test('actual PROBE hashes only the already observed canonical child and parent paths on refusal',async t=>{
  const f=await fixture(t),canonical=f.root+'/must never be emitted',exe=f.root+'/missing/../must never be emitted';
  const digest=name=>createHash('sha256').update(name).digest('hex');
  assert.deepEqual(refusedDescendant(f,exe),{pid:300,created:1002,ppid:200,parent_created:1001,
    executable_availability:'reported',executable_sha256:digest(canonical),parent_executable_sha256:digest(f.parent.exe)});
  const rootChild=refusedDescendant(f,exe,{child:{ppid:100}});
  assert.equal(rootChild.ppid,100);assert.equal(rootChild.parent_created,1000);
  assert.equal(rootChild.parent_executable_sha256,digest(f.rootProcess.exe));
});
test('actual PROBE distinguishes missing executable from a reported path without hashing the working directory',async t=>{
  const f=await fixture(t);
  for(const exe of [null,'','relative-secret']){
    const detail=refusedDescendant(f,exe);
    assert.equal(detail.executable_availability,'unavailable');assert.equal(detail.executable_sha256,null);
    assert.equal(detail.parent_executable_sha256,createHash('sha256').update(f.parent.exe).digest('hex'));
  }
});
test('actual PROBE bounds diagnostic identities and rejects secret strings, booleans and nonfinite births',async t=>{
  const f=await fixture(t),exe='/unknown/'+'x'.repeat(3000);
  for(const mode of ['refusal-malformed','refusal-secret']){
    const detail=refusedDescendant(f,exe,{mode});
    assert.equal(detail.pid,null);assert.equal(detail.created,null);assert.equal(detail.parent_created,null);
    assert.equal(detail.ppid,mode==='refusal-malformed'?null:200);
  }
  const high=refusedDescendant(f,exe,{child:{pid:2147483647,created:253402300799.5}});
  assert.equal(high.pid,2147483647);assert.equal(high.created,253402300799.5);
  for(const [pid,created] of [[0,0],[-1,-1],[2147483648,253402300800]]){
    const detail=refusedDescendant(f,exe,{child:{pid,created}});
    assert.equal(detail.pid,null);assert.equal(detail.created,null);
  }
});
test('actual PROBE keeps bundle-only policy strict even for a recognized helper executable',async t=>{
  const f=await fixture(t),detail=refusedDescendant(f,f.child.exe,{policy:null});
  assert.equal(detail.executable_availability,'reported');assert.equal(detail.pid,300);
});

// Four inert process records, no real helper invocation or database.
const dbCommit='bb69c7ecc26a7db78d6192bedef2009fa41c051d';
const dbHash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function databaseFixture(t,managed=false){
  const f=await fixture(t,managed),python=f.parent.exe;
  const resources=path.join(f.bundle,'Contents/Resources'),runtime=path.join(resources,'runtime');
  const entry=path.join(runtime,'application/python/workspace_desktop.py');
  const mysql=path.join(path.dirname(entry),'workspace_native_mysql.py');
  const backend=path.join(f.home,'state/backend'),project=path.join(f.home,'projects/synthetic-project');
  const manifest=path.join(runtime,'runtime-manifest.json'),session='00000000-0000-4000-8000-000000000002';
  for(const directory of [path.dirname(python),path.dirname(entry),backend,project])await fs.mkdir(directory,{recursive:true});
  await fs.writeFile(python,'inert');await fs.writeFile(entry,'desktop');await fs.writeFile(mysql,'mysql');
  const registry=path.join(f.home,'state/desktop-service.json');
  const service={...f.parent,pid:150,created:1000.5,args:[python,'-B',entry,'--host','127.0.0.1','--port','4000',
    '--resources',resources,'--user-state',backend,'--manifest',manifest,'--session-id',session]};
  const project_uuid='00000000-0000-4000-8000-000000000003',created_at=987.25;
  const services=[{pid:200,port:4001,executable:python,session_id:session,application_version:'0.2.17',source_commit:dbCommit,
    workspace_formats:[1],database_compatibility:1,project_uuid,project_path:project,created_at,bound:true,data_deferred:true}];
  const record={pid:150,port:4000,executable:python,entry,session_id:session,source_commit:dbCommit,application_version:'0.2.17',services};
  const backendFile=path.join(backend,'desktop-services.json'),children={version:1,services,database_operations:[]};
  const projectFile=path.join(project,'project.json'),identity={format:'recording-project',version:1,project_uuid};
  await fs.writeFile(projectFile,JSON.stringify(identity));await fs.writeFile(backendFile,JSON.stringify(children));
  await fs.writeFile(registry,JSON.stringify(record));
  const parent={...f.parent,ppid:150,birth:[created_at,created_at],args:[python,entry,'--resources',resources,'--manifest',manifest,'--user-state',backend,
    '--session-id',session,'--port','4001','--project-dir',project,'--ready-fd','7']};
  const child={...f.child,exe:'/usr/sbin/ioreg',args:['/usr/sbin/ioreg','-rd1','-c','IOPlatformExpertDevice']};
  const database={source_commit:dbCommit,desktop_sha256:dbHash('desktop'),mysql_sha256:dbHash('mysql')};
  return {...f,parent,child,service,database,project,registry,record,entry,mysql,projectFile,identity,backendFile,children};
}
test('actual probe requires independent database policy and both supervised Python commands',async t=>{
  const f=await databaseFixture(t),result=observe(f,{policy:null});
  assert.equal(result.status,0,result.stderr);
  const {rows,maintenance_absences}=JSON.parse(result.stdout);
  assert.deepEqual(maintenance_absences,[]);assert.equal(rows.length,4);
  const row=rows.find(row=>row.pid===300);
  assert.deepEqual(row.database_identity,{operation:'database-machine-identity',service_pid:150,service_created:1000.5,
    project_created:1001,session:'00000000-0000-4000-8000-000000000001',source_commit:dbCommit});
  assert.equal(row.maintenance_operation,undefined);assert.equal(row.isolation.HOME,f.home);
  assert.doesNotMatch(result.stdout,/IOPlatform|--project-dir|--session-id|--ready-fd|secret argv/);
});
for(const [name,alter] of [
  ['no separate policy',f=>delete f.database],['wrong candidate',f=>f.database.source_commit='0'.repeat(40)],
  ['changed database source',f=>fs.writeFile(f.mysql,'other')],['changed desktop source',f=>fs.writeFile(f.entry,'other')],
  ['unbound service',f=>fs.writeFile(f.registry,JSON.stringify({...f.record,pid:200}))],
  ['empty registry',f=>fs.writeFile(f.registry,JSON.stringify({...f.record,services:[]}))],
  ['malformed UUID',async f=>{
    const malformed='00000000-0000-1000-8000-000000000002';
    f.parent.args[9]=malformed;f.service.args[14]=malformed;
    await fs.writeFile(f.registry,JSON.stringify({...f.record,session_id:malformed}));
  }],
  ['secret registry field',f=>fs.writeFile(f.registry,JSON.stringify({...f.record,capability:'secret argv'}))],
  ['unowned project',f=>f.parent.args[13]='/other'],['aliased project',async f=>{await fs.unlink(f.projectFile);await fs.rmdir(f.project);await fs.symlink(f.home,f.project);}],
  ['foreign session',f=>f.parent.args[9]='secret argv'],['loopback host',f=>f.service.args[4]='0.0.0.0'],
  ['wrong service port',f=>f.service.args[6]='4001'],['invalid project port',f=>f.parent.args[11]='04001'],
  ['invalid ready pipe',f=>f.parent.args[15]='2'],['different project script',f=>f.parent.args[1]+='.other'],
  ['extra backend option',f=>f.service.args.push('secret argv')],['extra project option',f=>f.parent.args.push('secret argv')],
  ['wrong class',f=>f.child.args[3]='secret argv'],['extra helper option',f=>f.child.args.push('secret argv')],
  ['wrong executable',f=>f.child.exe='/usr/bin/ioreg'],['other Python',f=>f.parent.exe=path.join(f.bundle,'other-python')],
  ['direct backend child',f=>f.child.ppid=150],['direct root child',f=>f.child.ppid=100],
  ['service outside root',f=>f.service.ppid=999],['reversed births',f=>f.child.created=999],
  ...['rootProcess','parent','service','child'].flatMap(role=>[
    [role+' uid',f=>f[role].foreign_uid=true],[role+' reused',f=>f[role].reuse_after_first=true],
    [role+' actual HOME',f=>f[role].env={...f[role].env,HOME:'/other'}],
    [role+' preferences',f=>f[role].env={...f[role].env,RIEKE_PREFERENCES_DIR:'/other'}],
    [role+' zombie',f=>f[role].zombie=true]
  ])
])test('database identity refuses '+name,async t=>{
  const f=await databaseFixture(t);await alter(f);
  const result=observe(f);assert.notEqual(result.status,0);assert.equal(result.stdout,'');
});
for(const mode of ['no-initial-identity','cmdline-gone-only','fresh-child-absent','zombie','final-zombie','final-gone',
  'final-unavailable','io-error','parent-retry','retry-success','reuse-after-read','identity-denied'])
  test('database identity cannot borrow maintenance absence or retry for '+mode,async t=>{
    const result=observe(await databaseFixture(t),{mode});
    assert.notEqual(result.status,0);assert.equal(result.stdout,'');
  });

async function databaseConsumer(t,mutate=()=>{},admit=true,trace=null){
  const f=trace||await databaseFixture(t),probe=observe(f);
  assert.equal(probe.status,0,probe.stderr);
  const filename=path.resolve(__dirname,'../e2e/organization-ownership.cjs'),moduleObject={exports:{}};
  const localRequire=createRequire(filename),{EventEmitter}=require('node:events');
  const exit=[];
  function mockRequire(name){
    if(name!=='node:child_process')return localRequire(name);
    return {spawn:(_file,args,{stdio})=>{
      const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();
      const complete=input=>queueMicrotask(()=>{
        let value=[];
        if(args.includes(moduleObject.exports.TestProbe)){
          const observation=JSON.parse(args.at(-1));
          value=JSON.parse(probe.stdout);
          if(args[7]==='0')value.rows=[];
          else{
            const key=trace?'trace_startup':'database_identity',row=value.rows.find(r=>r[key]);
            row[key].session=observation.session;mutate(row,value.rows);
          }
        }else exit.push(...JSON.parse(input));
        child.stdout.emit('data',Buffer.from(JSON.stringify(value)));child.emit('close',0);
      });
      if(stdio[0]==='ignore')complete();else child.stdin={on(){},end:complete};
      return child;
    }};
  }
  new vm.Script((trace?trace.inertModule:await fs.readFile(filename,'utf8'))+'\nObject.assign(module.exports,{TestProbe:PROBE,source:DATABASE_SOURCE,exitProbe:EXIT_PROBE});',{filename}).runInNewContext({
    require:mockRequire,module:moduleObject,process,Buffer,setTimeout,clearTimeout,setInterval,clearInterval});
  const {OwnedProcesses,source,exitProbe}=moduleObject.exports;
  const owner=new OwnedProcesses({python:'inert',bundle:f.bundle,home:f.home,preferences:f.preferences,
    ...(trace?{userData:path.join(f.home,'state'),maintenance:{runtime_store_sha256:runtimeHash}}:{}),databaseIdentity:admit?source:null});
  owner.rootPid=100;owner.rootCreated=1000;
  return {owner,exit,exitProbe};
}
test('database identity consumer keeps PID/birth and strict exit flag, never arguments or command output',async t=>{
  const {owner,exit,exitProbe}=await databaseConsumer(t);
  const rows=await owner.capture();assert.equal(rows.length,4);
  const receipt=await owner.assertExited();assert.equal(receipt.recorded_processes,4);
  assert.deepEqual(exit.find(row=>row.pid===300),{pid:300,created:1002,database_identity:true});
  const mock=String.raw`
import sys,types
class Gone(Exception):pass
class Zombie(Gone):pass
class Process:
    def __init__(self,pid):self.pid=pid
    def create_time(self):
        if self.pid!=300 or sys.argv[1]=='gone': raise Gone()
        if sys.argv[1]=='zombie':raise Zombie('secret argv')
        return 1002
sys.modules['psutil']=types.SimpleNamespace(NoSuchProcess=Gone,ZombieProcess=Zombie,Process=Process)
`;
  for(const mode of ['gone','alive','zombie']){
    const result=spawnSync(process.env.DISCO_TEST_PYTHON||'python3',['-I','-B','-c',mock+'\n'+exitProbe,mode],
      {input:JSON.stringify(exit),encoding:'utf8',timeout:10000});
    assert.ifError(result.error);assert.doesNotMatch(result.stderr,/secret argv/);
    if(mode==='zombie')assert.notEqual(result.status,0);
    else{assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),mode==='alive'?[{pid:300,created:1002}]:[]);}
  }
});
test('database identity consumer rejects malformed, mixed or unbound proofs',async t=>{
  for(const alter of [null,r=>r.database_identity.session='other',r=>r.database_identity.service_pid=200,
    r=>r.database_identity.project_created++,r=>r.database_identity.source_commit='other',
    r=>r.maintenance_operation='read-generation-processes',r=>r.executable='/other',
    r=>r.ports.push(42),r=>r.args=['secret argv'],(r,rows)=>rows.splice(1,1),(r,rows)=>rows.push(r)]){
    const {owner}=await databaseConsumer(t,alter||(()=>{}),!!alter);
    await assert.rejects(owner.capture(),{code:'ERR_ASSERTION'});
    assert.ok(!owner.snapshot().some(r=>r.database_identity));
  }
});
test('database observation requires the exact candidate, managed version and inventory',async()=>{
  const {databaseIdentityPolicy,OwnedProcesses}=require('../e2e/organization-ownership.cjs');
  const gate={version:5,candidate_commit:dbCommit,bundle_inventory_sha256:'216c1b01f2d79ed7adec7642cbf7979707ca3c67c6eb4918948b50e3273a5a4d'};
  for(const patch of [{version:1},{version:4},{candidate_commit:'a'.repeat(40)},{bundle_inventory_sha256:'b'.repeat(64)}])
    assert.equal(await databaseIdentityPolicy({...gate,...patch}),null);
  assert.throws(()=>new OwnedProcesses({databaseIdentity:{source_commit:dbCommit}}));
});

test('database helper compares kernel birth to the extended service row separately from display time',async t=>{
  const f=await databaseFixture(t);
  assert.notEqual(f.parent.created,f.record.services[0].created_at);
  const result=observe(f);assert.equal(result.status,0,result.stderr);
  const proof=JSON.parse(result.stdout).rows.find(row=>row.database_identity).database_identity;
  assert.equal(proof.project_created,f.parent.created);
  assert.notEqual(observe(f,{mode:'database-quit'}).status,0);
});
for(const [name,change] of [
  ['initial registry only',f=>delete f.record.services],
  ['quit marker',f=>f.record.quit={requested:true}],['root shutdown bound',f=>f.record.bound=true],
  ['recovery marker',f=>f.children.recovery_required=[]],
  ['extra service',f=>f.record.services.push({...f.record.services[0]})],
  ['missing child',f=>f.children.services=[]],['no transfer evidence',f=>delete f.children.database_operations],
  ['database operation active',f=>f.children.database_operations.push({})],
  ['backend version',f=>f.children.version=true],
  ['backend drift',f=>f.children.services=[{...f.record.services[0],port:4010}]],
  ['root drift',f=>f.record.services=[{...f.children.services[0],pid:901}]],
  ['missing Darwin birth',f=>f.parent.birth=[]],
  ['changing Darwin birth',f=>f.parent.birth[1]++],
  ['project manifest UUID',f=>f.identity.project_uuid='00000000-0000-4000-8000-000000000004'],
  ['wrong manifest kind',f=>f.identity.format='other'],['manifest version',f=>f.identity.version=true],
  ['missing data_deferred',f=>delete f.record.services[0].data_deferred],
  ...Object.entries({created_at:1001,bound:false,data_deferred:false,recovery_required:false,executable:'/other',project_path:'/other',
    project_uuid:'00000000-0000-4000-8000-000000000005',session_id:'00000000-0000-4000-8000-000000000006',
    port:4002,pid:201,workspace_formats:[true],database_compatibility:true,source_commit:'other',application_version:'other'})
    .map(([key,value])=>['both receipts '+key,f=>f.record.services[0][key]=value])
])test('database helper refuses '+name,async t=>{
  const f=await databaseFixture(t);change(f);
  await fs.writeFile(f.registry,JSON.stringify(f.record));await fs.writeFile(f.backendFile,JSON.stringify(f.children));
  await fs.writeFile(f.projectFile,JSON.stringify(f.identity));
  const result=observe(f);assert.notEqual(result.status,0);assert.equal(result.stdout,'');
  assert.match(result.stderr,/Database identity helper ownership unconfirmed/);
});

function databaseDiagnostic(result){
  assert.notEqual(result.status,0);assert.equal(result.stdout,'');
  assert.doesNotMatch(result.stderr,/secret argv|SensitiveClassName|IOPlatform|--session-id|--project-dir|desktop-service\.json|00000000-0000|must never be emitted/);
  const json=result.stderr.match(/Database identity helper ownership unconfirmed: (\{.+\})/)[1];
  assert.ok(Buffer.byteLength(json)<256);
  const detail=JSON.parse(json);
  assert.deepEqual(Object.keys(detail).sort(),['created','elapsed_ms','error_class','pid','ppid','role','stage']);
  return detail;
}
for(const [mode,stage,role,error_class,elapsed_ms=0] of [
  ['no-initial-identity','initial-lookup','helper','missing'],
  ['cmdline-gone-only','argv-read','helper','missing'],
  ['parent-retry','argv-read','project','denied'],
  ['final-zombie','endpoints','helper','zombie'],
  ['io-error','argv-read','helper','os-error'],
  ['database-unknown-class','argv-read','helper','other',9999],
  ['database-final-argv','final-argv','helper','denied',12]
])test('closed database refusal metadata for '+mode,async t=>{
  const f=await databaseFixture(t);
  const {pid,ppid,created}=role==='project'?f.parent:f.child;
  assert.deepEqual(databaseDiagnostic(observe(f,{mode})),{pid,ppid,created,stage,role,error_class,elapsed_ms});
});
test('invalid database discovery facts are null without leaking values',async t=>{
  const detail=databaseDiagnostic(observe(await databaseFixture(t),{mode:'database-malformed'}));
  assert.deepEqual(detail,{pid:null,ppid:null,created:null,role:'helper',stage:'initial-metadata',elapsed_ms:0,error_class:'mismatch'});
});
for(const [stage,subject,alter,category='mismatch'] of [
  ['helper-argv','child',f=>f.child.args.push('secret argv')],
  ['service-argv','service',f=>f.service.args[4]='secret argv'],
  ['project-argv','parent',f=>f.parent.args[13]='secret argv'],
  ['isolation','rootProcess',f=>f.rootProcess.env={HOME:'secret argv'}],
  ['desktop-source','parent',f=>fs.writeFile(f.entry,'secret argv')],
  ['service-registry-read','service',f=>fs.writeFile(f.registry,'secret argv'),'invalid-json'],
  ['service-registry-match','service',f=>fs.writeFile(f.registry,JSON.stringify({...f.record,unexpected:'secret argv'}))],
  ['project-registry-match','parent',f=>fs.writeFile(f.backendFile,JSON.stringify({...f.children,services:[]}))],
  ['manifest-read','parent',f=>fs.unlink(f.projectFile),'file-missing'],
  ['after-registry-kernel','parent',f=>f.parent.birth[1]++]
])test('database diagnostic stage and identity for '+stage,async t=>{
  const f=await databaseFixture(t);await alter(f);
  const {pid,ppid,created}=f[subject];
  const role={rootProcess:'electron',parent:'project',service:'service',child:'helper'}[subject];
  assert.deepEqual(databaseDiagnostic(observe(f)),{pid,ppid,created,role,stage,elapsed_ms:0,error_class:category});
});

// A missing image in the process scan is not a new admission. Exercise the
// real PROBE with inert, sealed same-session prior inventory and no processes.
async function mysqlFixture(t){
  const f=await databaseFixture(t);
  f.child.exe=null;f.child.args=['secret argv'];f.parent.birth=[1001,1001];f.record.services[0].created_at=f.parent.created;
  const identity=({pid,ppid,created},port)=>({pid,ppid,created,...(port?{port}:{})});
  const db=path.join(f.project,'database');await fs.mkdir(db);
  f.runtimeFile=path.join(db,'native-runtime.json');f.ownerFile=path.join(db,'native-owner.json');
  f.requested='{"shutdown_requested": true}\n';
  const clean='{"clean_shutdown": true}\n';
  await fs.writeFile(f.ownerFile,clean,{mode:0o600});
  f.mysqlQuit={shutdown_sha256:dbHash(f.requested),clean_sha256:dbHash(clean),session:'00000000-0000-4000-8000-000000000001',source_commit:dbCommit,
    registry_sha256:dbHash(JSON.stringify(f.children)),service_session_sha256:dbHash(f.record.session_id),root:identity(f.rootProcess),
    service:identity(f.service,4000),project:identity(f.parent,4001),child:identity(f.child,4002)};
  return f;
}
for(const mode of ['mysql-absent','mysql-empty'])test('prior verified mysql disappearance only after an independent lookup '+mode,async t=>{
  const f=await mysqlFixture(t);
  if(mode==='mysql-empty')f.child.exe='';
  const result=observe(f,{mode});assert.equal(result.status,0,result.stderr);
  const proof=JSON.parse(result.stdout);
  assert.deepEqual(proof.rows.map(row=>row.pid),[100,150,200]);
  assert.deepEqual(proof.maintenance_absences,[]);
  assert.deepEqual(proof.mysql_absences,[{runtime_timing:'already-unlinked',timeout_ms:0,elapsed_ms:0,session:f.mysqlQuit.session,pid:300,created:1002,ppid:200,parent_created:1001,verified_missing:true}]);
  assert.doesNotMatch(result.stdout,/mysqld|--project-dir|--session-id|secret argv/);
});
for(const [name,alter] of [
  ['no retained proof',f=>delete f.mysqlQuit],['no source authorization',f=>delete f.database],
  ['other observer session',f=>f.mysqlQuit.session='old'],['changed source',f=>f.mysqlQuit.source_commit='other'],
  ['changed prior PID',f=>f.mysqlQuit.child.pid++],['reused PID',f=>f.child.created++],
  ['changed kernel birth',f=>f.parent.birth[1]++],['changed PPID',f=>f.child.ppid=150],['changed project parent',f=>f.parent.created=1001.2],
  ['other command',f=>f.parent.args[13]='/other'],['other project port',f=>f.parent.args[11]='4003'],
  ['other service',f=>f.service.args[14]='secret argv'],['wrong executable',f=>f.child.exe='/foreign'],
  ['relative executable',f=>f.child.exe='secret argv'],['boolean birth',f=>f.child.created=true],
  ['conflicting prior service port',f=>f.mysqlQuit.service.port=4002],
  ...['rootProcess','service','parent'].flatMap(role=>[
    [role+' foreign UID',f=>f[role].foreign_uid=true],[role+' zombie',f=>f[role].zombie=true],
    [role+' drifted home',f=>f[role].env={...f[role].env,HOME:'/other'}],
    [role+' wrong preferences',f=>f[role].env={...f[role].env,RIEKE_PREFERENCES_DIR:'/other'}]
  ])
])test('no mysql disappearance credit for '+name,async t=>{
  const f=await mysqlFixture(t);alter(f);
  const result=observe(f,{mode:'mysql-absent'});assert.notEqual(result.status,0);assert.equal(result.stdout,'');
});
for(const mode of ['mysql-work','mysql-live','mysql-zombie','mysql-denied','mysql-parent-gone','mysql-root-gone',
  'mysql-service-gone','mysql-parent-drift','mysql-reappeared'])
  test('missing mysql refuses '+mode+' without partial output',async t=>{
    const result=observe(await mysqlFixture(t),{mode});
    assert.notEqual(result.status,0);assert.equal(result.stdout,'');
  });

for(const [mode,stage] of [
  ['mysql-conflict','conflicting-inventory'],['mysql-zombie','child-zombie'],['mysql-live','child-live-or-reused'],
  ['mysql-denied','child-lookup'],['mysql-parent-drift','after-project-command'],['mysql-root-gone','after-electron-identity']
])test('MySQL quit refusal emits only fixed stage '+stage,async t=>{
  const result=observe(await mysqlFixture(t),{mode});assert.notEqual(result.status,0);assert.equal(result.stdout,'');
  assert.ok(result.stderr.endsWith('MySQL Quit disappearance unconfirmed: '+stage+'\n'),result.stderr);
});

for(const mode of ['notice','race','open','timeout','error','wrong','unexpected','flag','stale','slow','same','bad',
  'combined','linkonly','extraneous','drift','mode','link','dirty','owner-link','owner-mode','owner-missing'])
  test('MySQL Quit requires exact runtime unlink and clean owner '+mode,async t=>{
    const f=await mysqlFixture(t);
    await fs.writeFile(f.runtimeFile,f.requested,{mode:0o600});
    if(mode==='drift')f.mysqlQuit.shutdown_sha256='a'.repeat(64);
    if(mode==='mode')await fs.chmod(f.runtimeFile,0o644);
    if(mode==='dirty')await fs.writeFile(f.ownerFile,'{}');
    if(mode==='owner-mode')await fs.chmod(f.ownerFile,0o644);
    if(mode==='owner-missing')await fs.unlink(f.ownerFile);
    if(mode.endsWith('link')){
      const file=mode==='link'?f.runtimeFile:f.ownerFile;
      await fs.rename(file,file+'.bak');await fs.symlink(file+'.bak',file);
    }
    const result=observe(f,{mode:'mysql-drain-'+mode});
    const notified=mode==='notice'||mode==='combined';
    if(notified||['race','open'].includes(mode)){
      assert.equal(result.status,0,result.stderr);
      const [event]=JSON.parse(result.stdout).mysql_absences;
      assert.equal(event.runtime_timing,notified?'unlink-notified':'unlinked-at-registration');
      assert.equal(event.timeout_ms,notified?200:0);
    }else{
      assert.notEqual(result.status,0);assert.equal(result.stdout,'');assert.match(result.stderr,/database-drain/);
    }
  });

async function mysqlConsumer(t,fault=''){
  const f=await mysqlFixture(t),projectUuid=f.identity.project_uuid,instance='00000000-0000-4000-8000-000000000004';
  const directory='/tmp/rieke-mysql-'+process.getuid()+'-'+dbHash(f.project+instance).slice(0,24);
  const socket=directory+'/mysql.sock',aliases=[socket,'/private'+socket],ports=[],sockets=[],observations=[],exit=[];
  const executable=f.bundle+'/Contents/Resources/runtime/mysql/bin/mysqld';
  const descriptor={project_uuid:projectUuid,instance_uuid:instance};
  const runtime={...descriptor,argv:[executable],machine_id:dbHash('inert'),version:1,pid:300,process_created:1002,project_path:f.project,executable,port:4002,socket,bootstrap:false};
  const rows=[f.rootProcess,f.service,f.parent,{...f.child,exe:executable}].map(({pid,ppid,created,exe},i)=>{
    const port=3999+i;
    return {pid,ppid,created,executable:exe,isolation:{HOME:f.home,RIEKE_PREFERENCES_DIR:f.preferences},
      ports:i?[port]:[],listeners:i?[{host:'127.0.0.1',port}]:[],sockets:pid===300?[socket]:[]};
  });
  const filename=path.resolve(__dirname,'../e2e/organization-ownership.cjs'),moduleObject={exports:{}};
  const localRequire=createRequire(filename),{EventEmitter}=require('node:events');
  const dirty={...descriptor,version:1,machine_id:runtime.machine_id,mysql_series:'8.4',clean_shutdown:false,last_project_path:f.project};
  if(fault==='dirty-instance')dirty.instance_uuid='other';
  if(fault==='dirty-machine')dirty.machine_id='other';
  if(fault==='dirty-clean')dirty.clean_shutdown=true;
  if(fault==='shutdown')runtime.shutdown_requested=true;
  const data={'native-owner.json':dirty,'service.json':descriptor,'native-runtime.json':runtime,'desktop-service.json':f.record,'desktop-services.json':f.children};
  if(fault==='runtime-birth')runtime.process_created++;
  if(fault==='runtime-exe')runtime.executable+='.other';
  if(fault==='socket-missing')rows[3].sockets=[];
  if(fault==='listener-missing')rows[3].listeners=[];
  if(fault==='registry-drift')f.record.services[0].project_uuid='other';
  if(fault==='parent-drift')rows[2].created++;
  if(fault==='no-parent')rows.splice(2,1);
  // Preserve a Python float token that JSON.parse would normalize.
  const bytes=value=>JSON.stringify(value).replace('"clean_shutdown":false','"clean_shutdown": false')
    .replace('"process_created":1002,','"process_created": 1002.0,')+'\n';
  let quitting=false;
  function mockRequire(name){
    if(name==='node:fs/promises')return {
      realpath:async p=>p===directory?'/private'+directory:p,
      lstat:async p=>{
        if(quitting){sockets.push(p);throw Object.assign(Error(),{code:'ENOENT'});}
        return {uid:process.getuid(),mode:p===directory?0o700:0o600,nlink:1,isDirectory:()=>p===directory,isFile:()=>p!==directory,isSymbolicLink:()=>false,size:100};
      },
      readFile:async p=>{assert.ok(!quitting,'Quit must never reread registries');return bytes(data[path.basename(p)]);}
    };
    if(name==='node:net')return {createConnection:({port})=>{
      ports.push(port);const sock=new EventEmitter();sock.destroy=()=>{};sock.setTimeout=()=>{};
      queueMicrotask(()=>sock.emit('error',{code:'ECONNREFUSED'}));return sock;
    }};
    if(name!=='node:child_process')return localRequire(name);
    return {spawn:(_file,args,{stdio})=>{
      const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();
      const complete=input=>queueMicrotask(()=>{
        let value=[];
        if(args.includes(moduleObject.exports.TestProbe)){
          const obs=JSON.parse(args.at(-1));observations.push(obs);
          value={rows:args[7]==='0'?[]:quitting?rows.slice(0,3):rows,maintenance_absences:[],singleton_refreshes:[]};
          if(quitting&&args[7]!=='0'){
            const event={runtime_timing:'already-unlinked',timeout_ms:0,elapsed_ms:3,session:obs.session,pid:300,ppid:200,created:1002,parent_created:1001,verified_missing:true};
            if(fault==='long')event.timeout_ms=201;
            if(fault==='late')event.elapsed_ms=250;
            if(fault==='wait')event.runtime_timing='unlink-notified';
            if(fault==='unknown')event.runtime_timing='unknown';
            if(fault==='untrusted-event')event.executable=executable;
            if(fault==='foreign-session')event.session='other';
            if(fault==='wrong-birth')event.created++;
            if(fault==='lost-parent')value.rows.pop();
            if(fault==='conflicting-child')value.rows=rows;
            value.mysql_absences=fault==='duplicate'?[event,event]:[event];
            if(fault.startsWith('project-')){
              const absence={registry_timing:'already-empty',timeout_ms:0,elapsed_ms:3,session:obs.session,pid:200,ppid:150,created:1001,parent_created:1000.5,verified_missing:true,
                database_pid:300,database_created:1002,database_verified_missing:true};
              value.rows=rows.slice(0,2);
              value.project_absences=fault==='project-duplicate'?[absence,absence]:[absence];
              if(fault!=='project-simultaneous')delete value.mysql_absences;
              if(fault==='project-long')absence.timeout_ms=201;
              if(fault==='project-late')absence.elapsed_ms=250;
              if(fault==='project-wait')absence.registry_timing='replacement-notified';
              if(fault==='project-unknown')absence.registry_timing='unknown';
              if(fault==='project-exe')absence.executable='secret argv';
              if(fault==='project-session')absence.session='other';
              if(fault==='project-no-service')value.rows.pop();
              if(fault==='project-database')value.rows.push(rows[3]);
              if(fault==='project-stale')absence.created++;
              if(fault==='project-alive')value.rows.push(rows[2]);
              if(fault==='project-unproven')absence.database_verified_missing=false;
            }
          }
        }else exit.push(...JSON.parse(input));
        child.stdout.emit('data',Buffer.from(JSON.stringify(value)));child.emit('close',0);
      });
      if(stdio[0]==='ignore')complete();else child.stdin={on(){},end:complete};
      return child;
    }};
  }
  new vm.Script((await fs.readFile(filename,'utf8'))+'\nObject.assign(module.exports,{TestProbe:PROBE,source:DATABASE_SOURCE,exitProbe:EXIT_PROBE});',{filename}).runInNewContext({
    require:mockRequire,module:moduleObject,process,Buffer,setTimeout,clearTimeout,setInterval,clearInterval});
  const {OwnedProcesses,source,exitProbe}=moduleObject.exports;
  const owner=new OwnedProcesses({python:'inert',home:f.home,bundle:f.bundle,userData:f.home+'/state',preferences:f.preferences,databaseIdentity:source});
  owner.rootPid=100;owner.rootCreated=1000;
  await owner.capture();
  return {owner,exitProbe,observations,ports,sockets,aliases,exit,
    shutdown:dbHash(bytes({...runtime,shutdown_requested:true}).replace('"shutdown_requested":true',' "shutdown_requested": true')),
    clean:dbHash(bytes({...dirty,clean_shutdown:true}).replace('"clean_shutdown":true','"clean_shutdown": true')),
    seal:()=>owner.verifyNativeSocket(f.project,projectUuid),
    quit:async()=>{await owner.beginQuitObservation();quitting=true;return owner.capture();}};
}
test('MySQL permit is specific to a verified socket and inventory, keeps the original row and all exit checks',async t=>{
  const f=await mysqlConsumer(t);await f.seal();
  assert.equal(f.observations[0].mysql_quit,undefined);
  const rows=await f.quit();assert.equal(rows.length,3);
  assert.equal(f.observations[1].mysql_quit.child.pid,300);assert.equal(f.owner.snapshot().length,4);
  const receipt=await f.owner.assertExited();assert.equal(receipt.mysql_absences.length,1);
  assert.equal(f.observations[2].mysql_quit,undefined);
  assert.equal(f.observations[1].mysql_quit.shutdown_sha256,f.shutdown);
  assert.equal(f.observations[1].mysql_quit.clean_sha256,f.clean);
  for(const value of [f.shutdown,f.clean,dbHash('inert')])assert.ok(!JSON.stringify(receipt).includes(value));
  assert.deepEqual(f.ports,[4000,4001,4002]);assert.deepEqual(f.sockets,f.aliases);
  assert.deepEqual(f.exit.find(row=>row.pid===300),{pid:300,created:1002,mysql_quit:true});
  for(const mode of ['gone','zombie','live','reused']){
    const mock=String.raw`
import sys,types
class Gone(Exception):pass
class Zombie(Gone):pass
class Process:
    def __init__(self,pid):
        if pid!=300 or sys.argv[1]=='gone':raise Gone()
        if sys.argv[1]=='zombie':raise Zombie()
    def create_time(self):return 1003 if sys.argv[1]=='reused' else 1002
sys.modules['psutil']=types.SimpleNamespace(Process=Process,NoSuchProcess=Gone,ZombieProcess=Zombie)
`;
    const result=spawnSync(process.env.DISCO_TEST_PYTHON||'python3',['-I','-B','-c',mock+'\n'+f.exitProbe,mode],
      {input:JSON.stringify(f.exit),encoding:'utf8',timeout:10000});
    assert.ifError(result.error);
    if(mode==='gone'){assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),[]);}
    else assert.notEqual(result.status,0);
  }
});
for(const fault of ['dirty-instance','dirty-machine','dirty-clean','shutdown','runtime-birth','runtime-exe','socket-missing','listener-missing','registry-drift','parent-drift','no-parent'])
  test('MySQL work proof rejects '+fault,async t=>{
    const f=await mysqlConsumer(t,fault);await assert.rejects(f.seal());assert.equal(f.owner.mysqlInventory,undefined);
  });
for(const fault of ['long','late','wait','unknown','untrusted-event','foreign-session','wrong-birth','duplicate','lost-parent','conflicting-child','lost-socket','lost-listener','changed-parent','unsealed'])
  test('MySQL consumer rejects '+fault,async t=>{
    const f=await mysqlConsumer(t,fault);if(fault!=='unsealed')await f.seal();
    if(fault==='lost-socket')f.owner.sockets.clear();
    if(fault==='lost-listener')f.owner.listeners.clear();
    if(fault==='changed-parent')f.owner.records.get('200:1001').executable='/other';
    await assert.rejects(f.quit());assert.equal(f.owner.mysqlAbsences.length,0);
  });

async function projectQuitFixture(t){
  const f=await mysqlFixture(t);f.parent.exe=null;
  await fs.writeFile(f.backendFile,'{"version": 1, "services": [], "database_operations": []}');
  await fs.chmod(f.backendFile,0o600);
  return f;
}
for(const mode of ['notice','race','open','timeout','error','wrong','unexpected','flag','stale','slow','same','bad','drift','mode','link'])
  test('project Quit requires exact empty registry after passive timing: '+mode,async t=>{
    const f=await projectQuitFixture(t);
    await fs.writeFile(f.backendFile,JSON.stringify(f.children));
    if(mode==='drift')f.mysqlQuit.registry_sha256='a'.repeat(64);
    if(mode==='mode')await fs.chmod(f.backendFile,0o644);
    if(mode==='link'){await fs.rename(f.backendFile,f.backendFile+'.bak');await fs.symlink(f.backendFile+'.bak',f.backendFile);}
    const result=observe(f,{mode:'project-drain-'+mode});
    if(['notice','race','open'].includes(mode)){
      assert.equal(result.status,0,result.stderr);
      const [event]=JSON.parse(result.stdout).project_absences;
      assert.equal(event.registry_timing,mode==='notice'?'replacement-notified':'replaced-at-registration');
      assert.equal(event.timeout_ms,mode==='notice'?200:0);
    }else{
      assert.notEqual(result.status,0);assert.equal(result.stdout,'');assert.match(result.stderr,/project-drain/);
    }
  });
for(const mode of ['project-absent','project-empty'])test('Quit verifies project absence separately after database absence '+mode,async t=>{
  const f=await projectQuitFixture(t);if(mode==='project-empty')f.parent.exe='';
  const result=observe(f,{mode});assert.equal(result.status,0,result.stderr);
  const value=JSON.parse(result.stdout);
  assert.deepEqual(value.rows.map(r=>r.pid),[100,150]);assert.equal(value.mysql_absences,undefined);
  assert.deepEqual(value.project_absences,[{session:f.mysqlQuit.session,pid:200,ppid:150,created:1001,parent_created:1000.5,
    verified_missing:true,database_pid:300,database_created:1002,database_verified_missing:true,
    registry_timing:'already-empty',timeout_ms:0,elapsed_ms:0}]);
});
for(const [name,alter] of [
  ['unknown prior',f=>delete f.mysqlQuit],['wrong candidate',f=>delete f.database],
  ['stale session',f=>f.mysqlQuit.session='other'],['wrong PID',f=>f.mysqlQuit.project.pid++],
  ['child changed birth',f=>f.parent.created++],['service changed birth',f=>f.service.created++],
  ['wrong PPID',f=>f.parent.ppid=100],['malformed birth',f=>f.parent.created=true],
  ['relative image',f=>f.parent.exe='secret argv'],['service command',f=>f.service.args.push('secret argv')],
  ['service session',f=>f.service.args[14]='other'],['service zombie',f=>f.service.zombie=true],
  ['service UID',f=>f.service.foreign_uid=true],['root home',f=>f.rootProcess.env={HOME:'/other'}]
])test('no project absence credit for '+name,async t=>{
  const f=await projectQuitFixture(t);alter(f);
  const result=observe(f,{mode:'project-absent'});assert.notEqual(result.status,0);assert.equal(result.stdout,'');
});
for(const mode of ['project-work','project-live','project-zombie','project-denied','project-database-live',
  'project-database-zombie','project-database-denied','project-simultaneous','project-attached-database',
  'project-conflict','project-service-gone','project-root-gone','project-service-drift','project-service-environment','project-reappeared'])
  test('project Quit disappearance refuses '+mode,async t=>{
    const f=await projectQuitFixture(t);
    if(mode==='project-attached-database')f.child.exe=path.join(f.bundle,'Contents/Resources/runtime/mysql/bin/mysqld');
    const result=observe(f,{mode});assert.notEqual(result.status,0);assert.equal(result.stdout,'');
  });
test('project disappearance retains both identities, service listeners, native sockets and strict exit',async t=>{
  const f=await mysqlConsumer(t,'project-absent');await f.seal();
  const rows=await f.quit();assert.equal(rows.length,2);assert.equal(f.owner.snapshot().length,4);
  const receipt=await f.owner.assertExited();
  assert.equal(receipt.project_absences.length,1);assert.equal(receipt.mysql_absences,undefined);
  assert.deepEqual(f.ports,[4000,4001,4002]);assert.deepEqual(f.sockets,f.aliases);
  assert.deepEqual(f.exit.find(r=>r.pid===200),{pid:200,created:1001,project_quit:true});
  assert.deepEqual(f.exit.find(r=>r.pid===300),{pid:300,created:1002,mysql_quit:true});
  for(const mode of ['gone','zombie','live','reused','denied']){
    const mock=String.raw`
import sys,types
class Gone(Exception):pass
class Zombie(Gone):pass
class Process:
    def __init__(self,pid):
        if pid!=200 or sys.argv[1]=='gone':raise Gone()
        if sys.argv[1]=='zombie':raise Zombie()
        if sys.argv[1]=='denied':raise PermissionError()
    def create_time(self):return 1002 if sys.argv[1]=='reused' else 1001
sys.modules['psutil']=types.SimpleNamespace(Process=Process,NoSuchProcess=Gone,ZombieProcess=Zombie)
`;
    const result=spawnSync(process.env.DISCO_TEST_PYTHON||'python3',['-I','-B','-c',mock+'\n'+f.exitProbe,mode],
      {input:JSON.stringify(f.exit),encoding:'utf8',timeout:10000});
    assert.ifError(result.error);
    if(mode==='gone'){assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),[]);}
    else assert.notEqual(result.status,0);
  }
});
for(const fault of ['duplicate','simultaneous','exe','session','no-service','database','stale','alive','unproven',
  'long','late','wait','unknown','lost-listener','lost-alias','unsealed','repeated'])
  test('project Quit consumer refuses '+fault,async t=>{
    const f=await mysqlConsumer(t,'project-'+fault);if(fault!=='unsealed')await f.seal();
    if(fault==='lost-listener')f.owner.ports.delete(4001);
    if(fault==='lost-alias')f.owner.sockets.delete(f.aliases[1]);
    if(fault==='repeated')await f.quit();
    await assert.rejects(f.quit());assert.equal(f.owner.projectAbsences.length,fault==='repeated'?1:0);
  });

// Substitute inert artifact digests in the module's constants only. Keep the
// real helper string hash, generation, launch grammar, probe and JS consumer.
async function traceFixture(t,role='project') {
  const f=await databaseFixture(t,true);
  f.trace=true;
  const python=f.parent.exe,runtime=path.dirname(path.dirname(path.dirname(python)));
  const library=path.join(runtime,'native/libdisco_trace_inflate.dylib');
  const traceFile=path.join(path.dirname(f.entry),'workspace_trace_native.py');
  const source=await fs.readFile(path.resolve(__dirname,'../../python/workspace_trace_native.py'),'utf8');
  const script=source.split('_HELPER_PROBE = """')[1].split('"""')[0];
  assert.equal(dbHash(source),'db7ded2f08dd83c714b8a18b81b8e14eb2ca5f5df78a396c674d20a51aa9d253');
  await fs.mkdir(path.dirname(library),{recursive:true});
  await fs.writeFile(library,'inert library');
  await fs.writeFile(traceFile,source);
  f.traceFile=traceFile;f.library=library;
  const filename=path.resolve(__dirname,'../e2e/organization-ownership.cjs');
  f.inertModule=(await fs.readFile(filename,'utf8'))
    .replace('632fc848edf9f60bf6a44d2a2475990539e52e00eedac260f9db604dab56a63d',dbHash('inert'))
    .replace('2e6c9573cefbcb357ae13f4b8e92a203f4b1179dd68ed6515f4c8b38e15aef76',dbHash('inert library'));
  const mod={exports:{}};
  new vm.Script(f.inertModule+'\nmodule.exports.probe=PROBE;',{filename}).runInNewContext({
    require:createRequire(filename),module:mod,process,Buffer,setTimeout,clearTimeout,setInterval,clearInterval});
  f.probe=mod.exports.probe;
  f.rootProcess.ppid=process.pid;
  f.parent.cwd=f.service.cwd=path.dirname(f.backendFile);
  f.child={pid:300,created:1002,ppid:200,exe:python,cwd:runtime,env:{},raw:'',
    args:[python,'-I','-S','-B','-c',script,library]};
  if(role==='service'){
    f.parent=f.service;delete f.service;f.child.ppid=150;
    f.children.services=[];
    delete f.record.services;
  }else{
    f.children.services[0].created_at=f.parent.created;
    if(role==='unbound'){
      f.children.services[0].bound=false;delete f.children.services[0].data_deferred;delete f.record.services;
    }
  }
  await fs.writeFile(f.registry,JSON.stringify(f.record));
  await fs.writeFile(f.backendFile,JSON.stringify(f.children));
  return f;
}
for(const role of ['project','unbound','service','prepublication'])test('managed trace ABI exact launch and strict exit: '+role,async t=>{
  const f=await traceFixture(t,role==='prepublication'?'service':role);
  if(role==='prepublication'){await fs.unlink(f.registry);await fs.unlink(f.backendFile);}
  const {owner,exit,exitProbe}=await databaseConsumer(t,undefined,true,f);
  const row=(await owner.capture()).find(r=>r.pid===300);
  assert.equal(JSON.stringify(row.isolation),'{}');assert.equal(row.trace_startup.empty_environment,true);
  assert.equal(row.trace_startup.parent_role,f.service?'project':'service');
  assert.equal(row.trace_startup.registry_present,role!=='prepublication');
  assert.doesNotMatch(JSON.stringify(row),/secret argv|must never|ctypes|workspace_desktop|--session-id/);
  const receipt=await owner.assertExited();
  assert.deepEqual(JSON.parse(JSON.stringify(receipt.empty_environment_trace_exits)),[{pid:300,created:1002,verified_absent:true}]);
  assert.deepEqual(exit.find(r=>r.pid===300),{pid:300,created:1002,trace_startup:true});
  if(role!=='service')return;
  const mock=String.raw`
import sys,types
class Gone(Exception):pass
class Zombie(Gone):pass
class Process:
    def __init__(self,pid):
        if pid!=300 or sys.argv[1]=='gone':raise Gone()
        if sys.argv[1]=='zombie':raise Zombie()
        if sys.argv[1]=='denied':raise PermissionError()
    def create_time(self):return 999 if sys.argv[1]=='reuse' else 1002
sys.modules['psutil']=types.SimpleNamespace(NoSuchProcess=Gone,ZombieProcess=Zombie,Process=Process)
`;
  for(const mode of ['gone','alive','reuse','zombie','denied']){
    const result=spawnSync(process.env.DISCO_TEST_PYTHON||'python3',['-I','-B','-c',mock+'\n'+exitProbe,mode],
      {input:JSON.stringify(exit),encoding:'utf8',timeout:10000});
    assert.ifError(result.error);assert.equal(result.status===0,mode==='gone',mode);
  }
});
for(const [name,change] of [
  ['extra argument',f=>f.child.args.push('secret argv')],['wrong script',f=>f.child.args[5]+=' '],
  ['wrong flags',f=>f.child.args[2]='-s'],['other library',f=>f.child.args[6]+='x'],
  ['runtime cwd',f=>f.child.cwd=f.home],['helper environment',f=>f.child.env={SECRET:'secret argv'}],
  ['empty HOME',f=>f.child.env={HOME:''}],['raw nonempty',f=>f.child.raw='secret argv'],
  ['raw invalid',f=>f.child.raw=null],['raw NUL',f=>f.child.raw='\0'],['denied first',f=>f.child.deny_once=true],
  ['child child',f=>f.child.children=[1]],['any connection',f=>f.child.endpoint=true],
  ['zombie',f=>f.child.zombie=true],['PID reuse',f=>f.child.reuse_after_first=true],
  ['user',f=>f.child.foreign_uid=true],['orphan',f=>f.child.ppid=1],
  ['wrong observer parent',f=>f.rootProcess.ppid++],['root isolation',f=>f.rootProcess.env.HOME='secret argv'],
  ['project command',f=>f.parent.args[13]=f.home],['service command',f=>f.service.args[8]='secret argv'],
  ['parent isolation',f=>f.parent.env.RIEKE_PREFERENCES_DIR='secret argv'],['service user',f=>f.service.foreign_uid=true],
  ['service cwd',f=>f.service.cwd=f.home],['child birth order',f=>f.child.created=999],
  ['project zombie',f=>f.parent.zombie=true],['session',f=>f.parent.args[9]='secret argv'],
  ['root registry missing',f=>fs.unlink(f.registry)],['child registry missing',f=>fs.unlink(f.backendFile)],
  ['root registry contradiction',f=>fs.writeFile(f.registry,JSON.stringify({...f.record,pid:1}))],
  ['backend contradiction',f=>fs.writeFile(f.backendFile,JSON.stringify({...f.children,recovery_required:[]}))],
  ['bad manifest',f=>fs.writeFile(f.projectFile,'{}')],['changed source',f=>fs.appendFile(f.traceFile,' ')],
  ['changed entry',f=>fs.appendFile(f.entry,' ')],['changed library',f=>fs.appendFile(f.library,' ')],
  ['changed Python',f=>fs.appendFile(f.parent.exe,' ')],['unmanaged',f=>f.trace=false],
  ['no candidate policy',f=>delete f.database],
])test('trace ABI observer refuses '+name,async t=>{
  const f=await traceFixture(t);await change(f);
  const result=observe(f);assert.notEqual(result.status,0,name);assert.equal(result.stdout,'');
  assert.doesNotMatch(result.stderr,/ctypes|must never|secret argv|During handling|direct cause/);
});
for(const extended of [false,true])for(const deferred of [false,undefined,1,'true']){
  test('trace ABI bound project rejects data_deferred='+String(deferred)+' extended='+extended,async t=>{
    const f=await traceFixture(t);
    const services=[{...f.children.services[0],data_deferred:deferred}];
    const registry={...f.record,services:extended?services:undefined};
    await fs.writeFile(f.registry,JSON.stringify(registry));
    await fs.writeFile(f.backendFile,JSON.stringify({...f.children,services}));
    const result=observe(f);assert.notEqual(result.status,0);assert.equal(result.stdout,'');
    assert.match(result.stderr,/Bundled trace ABI proof unconfirmed: registry/);
  });
}
test('trace ABI observer refuses Quit, missing policy and unconfirmed process evidence',async t=>{
  const f=await traceFixture(t);
  for(const options of [{policy:null},{mode:'database-quit'},{mode:'cmdline-gone-only'},{mode:'zombie'},
    {mode:'final-zombie'},{mode:'final-gone'},{mode:'no-initial-identity'}]){
    const result=observe(f,options);assert.notEqual(result.status,0);assert.equal(result.stdout,'');
  }
});
test('trace ABI JS consumer refuses fabricated, mixed, duplicate, unisolated and out-of-phase rows',async t=>{
  const f=await traceFixture(t);
  for(const mutate of [null,r=>r.trace_startup.session='secret argv',r=>r.trace_startup.parent_role='service',
    r=>r.trace_startup.python_sha256='a'.repeat(64),r=>r.trace_startup.script_sha256='a'.repeat(64),
    r=>r.trace_startup.source_sha256='a'.repeat(64),r=>r.trace_startup.library_sha256='a'.repeat(64),
    r=>r.trace_startup.registry_present=false,r=>r.trace_startup.empty_environment=false,
    r=>r.trace_startup.service_pid=r.ppid,r=>r.trace_startup.parent_created++,r=>r.isolation.HOME=f.home,
    r=>r.sockets.push('secret argv'),r=>r.ports.push(1),r=>r.listeners.push({}),r=>r.args=['secret argv'],
    r=>r.database_identity={},r=>r.maintenance_operation='read-generation-processes',r=>r.executable=f.entry,
    (r,rows)=>rows.push(r),(r,rows)=>rows.push({...r,pid:301,ppid:r.pid}),
    (r,rows)=>rows.splice(0,1),(r,rows)=>rows.find(v=>v.pid===150).isolation.HOME='secret argv']){
    const {owner}=await databaseConsumer(t,mutate||(()=>{}),!!mutate,f);
    await assert.rejects(owner.capture(),{code:'ERR_ASSERTION'});assert.equal(owner.snapshot().length,0);
  }
  const {owner}=await databaseConsumer(t,undefined,true,f);
  owner.observationPhase='quitting';await assert.rejects(owner.capture(),{code:'ERR_ASSERTION'});
});

test('managed captures preserve ordinary process identities and roles across independent censuses',async t=>{
  const f=await traceFixture(t);
  for(const change of [row=>row.created++,row=>row.ppid++,row=>row.executable=f.entry,row=>row.maintenance_operation='unexpected']){
    let repeat=false;
    const {owner}=await databaseConsumer(t,(_,rows)=>{
      const worker={...rows.find(r=>r.pid===200),pid:400,created:1003};
      if(repeat)change(worker);
      rows.push(worker);
    },true,f);
    await owner.capture();repeat=true;
    await assert.rejects(owner.capture(),/Owned process identity or role changed/);
    assert.equal(owner.snapshot().filter(r=>r.pid===400).length,1);
  }
});
test('ordinary isolated Python retains its ordinary role without any trace proof',async t=>{
  const f=await traceFixture(t);
  f.child.env={HOME:f.home};f.child.raw='secret argv';
  const result=observe(f,{mode:'io-error'});
  assert.equal(result.status,0,result.stderr);
  const row=JSON.parse(result.stdout).rows.find(r=>r.pid===300);
  assert.equal(row.trace_startup,undefined);assert.equal(row.isolation.HOME,f.home);
});
test('missing root record cannot mask a later registry',async t=>{
  const f=await traceFixture(t,'service');
  await fs.unlink(f.registry);
  assert.notEqual(observe(f).status,0);
});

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
async function fixture(t) {
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'disco-maintenance-policy-test-')));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const home=path.join(root,'home'),preferences=path.join(home,'.rieke-os');
  const bundle=path.join(home,'store/generations/fixture/Disco.app');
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
  const rows=[root,parent,...Array.from({length:childCount},(_,i)=>({...child,pid:child.pid+i,created:child.created+i}))];
  const input=JSON.stringify({rows,bundle:f.bundle,home:f.home,preferences:f.preferences,policy,mode});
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
        self.info={'pid':self.pid,'ppid':row['ppid'],'create_time':row['created'],'exe':row['exe']}
    def create_time(self):
        if self.pid in gone:raise Gone()
        if mode=='identity-denied' and self.pid in mutated_pids:raise Denied('secret argv')
        self.reads+=1
        if mode=='reuse-after-read' and self.pid in mutated_pids:return self.row['created']+1
        return self.row['created']+(1 if self.row.get('reuse_after_first') and self.reads>1 else 0)
    def ppid(self): return self.row['ppid']+(1 if mode=='parent-change' and self.pid in mutated_pids else 0)
    def uids(self): return types.SimpleNamespace(real=os.getuid()+(1 if self.row.get('foreign_uid') or mode=='uid-change' and self.pid in mutated_pids else 0))
    def status(self):
        if mode=='zombie-status' and self.pid in mutated_pids:return 'zombie'
        return 'running'
    def exe(self):
        if mode=='exe-change' and self.pid in mutated_pids:return '/foreign'
        return self.row['exe']
    def cmdline(self):
        global clock
        calls[self.pid]=calls.get(self.pid,0)+1
        if self.pid==200 and mode=='unreviewed-parent-absence':
            gone.add(300)
            raise Denied('secret argv')
        if self.pid < 300:
            if mode=='parent-retry' and self.pid==200 and calls[self.pid]==1:raise Denied('secret argv')
            return self.row['args']
        if mode in ('normal','parent-retry','final-gone','final-zombie','final-unavailable'):return self.row['args']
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
    def environ(self): return self.row['env']
    def net_connections(self,kind):
        if self.pid==300 and mode.startswith('final-') and mode!='final-retry-limit':
            if mode!='final-unavailable':gone.add(self.pid)
            if mode=='final-zombie':raise Zombie('secret argv')
            raise Gone('secret argv')
        return []
processes={r['pid']:Proc(r) for r in spec['rows']}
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
def process(pid):
    if mode.startswith('refusal-') and pid!=100:forbidden()
    if pid==300 and mode=='no-initial-identity':raise Gone('secret argv')
    if pid not in processes or pid in gone:raise Gone()
    return processes[pid]
psutil.Process=process; psutil.process_iter=lambda fields:[p for p in processes.values() if p.pid not in gone]
sys.modules['psutil']=psutil
sys.argv=['probe',spec['bundle'],spec['home'],spec['preferences'],'100','1000',json.dumps(spec['policy']),os.path.join(spec['home'],'state'),json.dumps({'phase':'work','session':'00000000-0000-4000-8000-000000000001','singletons':[]})]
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

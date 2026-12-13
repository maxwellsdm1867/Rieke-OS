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
function observe(f,{root=f.rootProcess,parent=f.parent,child=f.child,policy={runtime_store_sha256:runtimeHash}}={}) {
  const rows=[root,parent,child];
  const input=JSON.stringify({rows,bundle:f.bundle,home:f.home,preferences:f.preferences,policy});
  const mock=String.raw`
import json, os, sys, types
spec=json.loads(sys.stdin.read())
class Gone(Exception): pass
class Proc:
    def __init__(self,row):
        self.row=row; self.pid=row['pid']; self.reads=0
        self.info={'pid':self.pid,'ppid':row['ppid'],'create_time':row['created'],'exe':row['exe']}
    def create_time(self):
        self.reads+=1
        return self.row['created']+(1 if self.row.get('reuse_after_first') and self.reads>1 else 0)
    def ppid(self): return self.row['ppid']
    def uids(self): return types.SimpleNamespace(real=os.getuid()+(1 if self.row.get('foreign_uid') else 0))
    def exe(self): return self.row['exe']
    def cmdline(self): return self.row['args']
    def environ(self): return self.row['env']
    def net_connections(self,kind): return []
processes={r['pid']:Proc(r) for r in spec['rows']}
psutil=types.ModuleType('psutil'); psutil.NoSuchProcess=Gone; psutil.CONN_LISTEN='LISTEN'
def process(pid):
    if pid not in processes:raise Gone()
    return processes[pid]
psutil.Process=process; psutil.process_iter=lambda fields:list(processes.values())
sys.modules['psutil']=psutil
sys.argv=['probe',spec['bundle'],spec['home'],spec['preferences'],'100','1000',json.dumps(spec['policy']),os.path.join(spec['home'],'state'),json.dumps({'phase':'work','session':'00000000-0000-4000-8000-000000000001','singletons':[]})]
`;
  const result=spawnSync(process.env.DISCO_TEST_PYTHON||'python3',['-I','-B','-c',mock+'\n'+f.probe],{input,encoding:'utf8',timeout:10000});
  assert.ifError(result.error);
  assert(!result.stdout.includes('must never be emitted'));assert(!result.stderr.includes('must never be emitted'));
  assert(!result.stdout.includes(runtimeScript.trim()));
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
    const result=observe(f,{root,parent,child,policy});assert.notEqual(result.status,0);assert.match(result.stderr,/AssertionError/);
    assert.equal(result.stdout,'','Rejected processes never produce a partial successful inventory');
  });
}

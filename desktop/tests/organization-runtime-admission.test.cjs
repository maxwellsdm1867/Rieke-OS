'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const vm=require('node:vm');
const {createRequire}=require('node:module');
const {test}=require('node:test');
const {preparedRuntimeArguments}=require('../e2e/organization-owned-launcher.cjs');
const {inventory}=require('../e2e/organization-acceptance.e2e.cjs');
const token='11111111-2222-3333-4444-555555555555',id='a'.repeat(64);
function prepared(bundle,userData,admission=token) {
  return {bundle,generation:id,args:['/usr/bin/open','-n','-a',bundle,'--args',`--user-data-dir=${userData}`,`--disco-runtime-admission=${admission}`]};
}
test('only the exact reserved runtime profile and admission enter owned spawn',()=>{
  const bundle='/owned/generations/'+id+'/Disco.app',userData='/owned/profile';
  const value=prepared(bundle,userData);
  assert.deepEqual(preparedRuntimeArguments(value,{bundle,userData,generation:id}),value.args.slice(5));
  const invalid=[{...value,bundle:'/other/Disco.app'},{...value,generation:'b'.repeat(64)},
    {...value,args:[...value.args,'--no-sandbox']},{...value,args:[...value.args.slice(0,5),'--user-data-dir=/other',value.args[6]]},
    {...value,args:[...value.args.slice(0,6),'--disco-runtime-admission=invalid']},
    {...value,args:['/usr/bin/open','-n','-a','/other/Disco.app',...value.args.slice(4)]}];
  for(const item of invalid)assert.throws(()=>preparedRuntimeArguments(item,{bundle,userData,generation:id}),/Prepared runtime/);
});
async function fixture(t,override={}) {
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'disco-admission-harness-test-')));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const home=path.join(root,'home'),frontDoor=path.join(home,'Applications/Disco.app'),storeRoot=path.join(home,'store');
  const bundle=path.join(storeRoot,'generations',id,'Disco.app');
  await fs.mkdir(frontDoor,{recursive:true});await fs.writeFile(path.join(frontDoor,'payload'),'immutable app bytes\n');
  await fs.mkdir(path.dirname(bundle),{recursive:true});await fs.cp(frontDoor,bundle,{recursive:true});
  const sourceCommit='c'.repeat(40),selected={id,bundle,preparation:'initial-pin',manifest:{source_commit:sourceCommit,source_dirty:false},...override};
  const events=[],requests=[];
  class Store {
    constructor(options){Object.assign(this,options);events.push(['construct',options]);}
    async stage(source){events.push(['stage',source]);return {id,preparation:'stage-pin'};}
    async activate(generation){events.push(['activate',generation]);return {generation:selected};}
    async prepareLaunch(options){requests.push(options);return prepared(bundle,options.profile,requests.length===1?token:'66666666-7777-8888-9999-aaaaaaaaaaaa');}
    async launch(){throw Error('Never use LaunchServices');}
  }
  const filename=path.resolve(__dirname,'../e2e/organization-acceptance.e2e.cjs'),realRequire=createRequire(filename);
  function localRequire(name) {
    if(name==='../runtime-generations.cjs')return {RuntimeGenerations:Store,runtimeStore:()=>storeRoot};
    return realRequire(name);
  }
  const moduleObject={exports:{}};
  new vm.Script((await fs.readFile(filename,'utf8'))+'\nmodule.exports.TestAcceptance=Acceptance;',{filename}).runInNewContext({
    require:localRequire,module:moduleObject,__dirname:path.dirname(filename),process,Buffer,setTimeout,clearTimeout});
  const instance=new moduleObject.exports.TestAcceptance({});
  Object.assign(instance,{home,frontDoor,bundle:frontDoor,userData:path.join(home,'state'),
    initial:await inventory(frontDoor),gate:{format:'disco-organization-execution-gate',version:2,candidate_commit:sourceCommit}});
  return {instance,root,storeRoot,bundle,events,requests,selected};
}
test('generation preparation precedes launch and retains exact app inventory',async t=>{
  const f=await fixture(t);await f.instance.prepareRuntime();
  assert.deepEqual(f.events.map(row=>row[0]),['construct','stage','activate']);
  assert.equal(f.events[0][1].root,f.storeRoot);assert.equal(f.instance.bundle,f.bundle);
  assert.equal(f.instance.receipt.runtime_generation.source_commit,f.instance.gate.candidate_commit);
  const first=await f.instance.reserveRuntime(),second=await f.instance.reserveRuntime();
  assert.equal(f.requests[0].generation.preparation,'initial-pin');
  assert.equal(f.requests[1].generation.preparation,undefined);
  assert.notEqual(first.args[6],second.args[6]);assert.equal(f.requests.length,2);
});
test('preparation rejects managed bytes different from the reviewed candidate',async t=>{
  const f=await fixture(t);await fs.writeFile(path.join(f.bundle,'payload'),'changed\n');
  await assert.rejects(f.instance.prepareRuntime(),/differs from the reviewed bundle/);
});
test('preparation rejects a substituted source manifest',async t=>{
  const f=await fixture(t,{manifest:{source_commit:'d'.repeat(40),source_dirty:false}});
  await assert.rejects(f.instance.prepareRuntime(),/Packaged candidate source differs/);
});
test('normal quit must retire the same PID, generation and selected profile',async t=>{
  const f=await fixture(t);await f.instance.prepareRuntime();await f.instance.reserveRuntime();
  f.instance.app={child:{pid:123},rootCreated:456};
  const directory=path.join(f.storeRoot,'admissions');await fs.mkdir(directory);
  const filename=path.join(directory,f.instance.admissionToken+'.json');
  const record={id,profile:f.instance.userData,selected_profile:f.instance.userData,pid:123,created_at:456};
  const write=value=>fs.writeFile(filename,JSON.stringify(value));
  await write(record);assert.equal((await f.instance.verifyAdmission()).runtime_admission_verified,true);
  await assert.rejects(f.instance.verifyAdmission(true),/did not retire/);
  for(const change of [{pid:124},{created_at:457},{selected_profile:'/other'},{id:'b'.repeat(64)}]) {
    await write({...record,...change,retired:true});await assert.rejects(f.instance.verifyAdmission(true),/does not identify/);
  }
  await write({...record,retired:true});assert.equal((await f.instance.verifyAdmission(true)).runtime_admission_retired,true);
  const outcomes=path.join(f.storeRoot,'outcomes');await fs.mkdir(outcomes);await fs.rename(filename,path.join(outcomes,path.basename(filename)));
  assert.equal((await f.instance.verifyAdmission(true)).runtime_admission_retired,true);
});

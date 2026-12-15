'use strict';
// Real disposable Git source checks; no application, Playwright or native runtime.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {test} = require('node:test');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const {verifySourceBindings,verifyCandidateManifest} = require('../e2e/organization-acceptance.e2e.cjs');
const files = ['desktop/e2e/organization-acceptance.e2e.cjs',
  'desktop/e2e/organization-ownership.cjs','desktop/e2e/organization-owned-launcher.cjs','desktop/e2e/renderer-target.cjs',
  'tools/organization_e2e_fixture.py','tools/organization_e2e_readback.py',
  'desktop/e2e/ORGANIZATION-ACCEPTANCE.md','desktop/runtime-generations.cjs',
  'desktop/runtime-store.py','desktop/bootstrap.cjs','desktop/updater-validation.cjs','desktop/physical-fs.cjs'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function git(root,...args) {
  return execFileSync('git',['-c','core.hooksPath=/dev/null','-c','user.name=Fixture',
    '-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false',...args],
    {cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
}
async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'disco-provenance-test-')));
  const harness=path.join(root,'harness'),candidate=path.join(root,'candidate');
  t.after(async()=>{
    for(const checkout of [harness,candidate]) {
      const roots=git(checkout,'worktree','list','--porcelain').split('\n')
        .filter(line=>line.startsWith('worktree ')).map(line=>line.slice(9));
      assert.deepEqual(roots,[checkout],'Do not remove a temporary Git root with dependent worktrees');
    }
    await fs.rm(root,{recursive:true,force:true});
  });
  for(const checkout of [harness,candidate]) {
    await fs.mkdir(checkout);git(checkout,'init','--quiet');
    await fs.writeFile(path.join(checkout,'source.txt'),path.basename(checkout)+'\n');
  }
  const hashes={};
  for(const name of files) {
    const filename=path.join(harness,name),bytes=Buffer.from('inert fixture: '+name+'\n');
    await fs.mkdir(path.dirname(filename),{recursive:true});await fs.writeFile(filename,bytes);hashes[name]=hash(bytes);
    if(name.startsWith('desktop/')&&!name.startsWith('desktop/e2e/')) {
      const candidateFile=path.join(candidate,name);await fs.mkdir(path.dirname(candidateFile),{recursive:true});await fs.writeFile(candidateFile,bytes);
    }
  }
  for(const checkout of [harness,candidate]) {git(checkout,'add','.');git(checkout,'commit','--quiet','-m','Source fixture');}
  const gate={format:'disco-organization-execution-gate',version:2,
    harness_commit:git(harness,'rev-parse','HEAD'),candidate_commit:git(candidate,'rev-parse','HEAD'),
    candidate_source_root:candidate,harness_files:hashes};
  return {root,harness,candidate,gate};
}

test('v2 separately binds clean harness and packaged candidate sources',async t=>{
  const f=await fixture(t);assert.notEqual(f.gate.harness_commit,f.gate.candidate_commit);
  assert.deepEqual(await verifySourceBindings(f.gate,f.harness),{
    harness_commit:f.gate.harness_commit,candidate_commit:f.gate.candidate_commit,
    harness_source_root:f.harness,candidate_source_root:f.candidate});
  verifyCandidateManifest(f.gate,{source_commit:f.gate.candidate_commit,source_dirty:false});
});

test('v1 retains its single clean source requirement',async t=>{
  const f=await fixture(t),gate={...f.gate,version:1,candidate_commit:f.gate.harness_commit};
  delete gate.harness_commit;delete gate.candidate_source_root;
  const binding=await verifySourceBindings(gate,f.harness);
  assert.equal(binding.candidate_source_root,f.harness);assert.equal(binding.harness_commit,gate.candidate_commit);
  await assert.rejects(verifySourceBindings({...gate,candidate_commit:f.gate.candidate_commit},f.harness));
});

test('unknown versions are refused before any source lookup',async()=>{
  for(const version of [0,9,'2','3','4','7','8',null])await assert.rejects(
    verifySourceBindings({format:'disco-organization-execution-gate',version},'/does-not-exist'),
    /Unsupported organization execution gate version/);
});

test('v2 refuses wrong or abbreviated source identities',async t=>{
  const f=await fixture(t);
  for(const [field,value,reason] of [
    ['harness_commit','1'.repeat(40),/Harness source commit differs/],
    ['candidate_commit','2'.repeat(40),/Candidate source commit differs/],
    ['harness_commit',f.gate.harness_commit.slice(0,7),/exact commit SHA/],
    ['candidate_commit','HEAD',/exact commit SHA/],
  ])await assert.rejects(verifySourceBindings({...f.gate,[field]:value},f.harness),reason);
});

test('both tracked and untracked changes block either source',async t=>{
  const f=await fixture(t);
  for(const [checkout,label] of [[f.harness,'Harness'],[f.candidate,'Candidate']]) {
    const tracked=path.join(checkout,'source.txt'),before=await fs.readFile(tracked);
    await fs.writeFile(tracked,'changed\n');
    await assert.rejects(verifySourceBindings(f.gate,f.harness),new RegExp(label+' source must be committed and clean'));
    await fs.writeFile(tracked,before);
    const extra=path.join(checkout,'untracked.txt');await fs.writeFile(extra,'new\n');
    await assert.rejects(verifySourceBindings(f.gate,f.harness),new RegExp(label+' source must be committed and clean'));
    await fs.unlink(extra);
  }
  await verifySourceBindings(f.gate,f.harness);
});

test('rechecking an existing gate refuses a later source commit',async t=>{
  const f=await fixture(t);await verifySourceBindings(f.gate,f.harness);
  await fs.writeFile(path.join(f.candidate,'source.txt'),'later source\n');
  git(f.candidate,'add','source.txt');git(f.candidate,'commit','--quiet','-m','Later source');
  await assert.rejects(verifySourceBindings(f.gate,f.harness),/Candidate source commit differs/);
});

test('v2 requires every reviewed harness hash and rejects changed bytes',async t=>{
  const f=await fixture(t),missing={...f.gate.harness_files};delete missing[files[0]];
  await assert.rejects(verifySourceBindings({...f.gate,harness_files:missing},f.harness),/Complete reviewed harness file set/);
  await assert.rejects(verifySourceBindings({...f.gate,harness_files:{...f.gate.harness_files,[files[0]]:'0'.repeat(64)}},f.harness),/Harness hash differs/);
});

test('v2 refuses symbolic-link and nested checkout roots',async t=>{
  const f=await fixture(t),alias=path.join(f.root,'candidate-alias');
  await fs.symlink(f.candidate,alias);
  await assert.rejects(verifySourceBindings({...f.gate,candidate_source_root:alias},f.harness),/regular directory/);
  await fs.mkdir(path.join(f.candidate,'nested'));
  await assert.rejects(verifySourceBindings({...f.gate,candidate_source_root:path.join(f.candidate,'nested')},f.harness),/Git checkout root/);
});

test('v2 refuses a committed harness file symlink even when bytes match',async t=>{
  const f=await fixture(t),filename=path.join(f.harness,files[0]),target=path.join(f.root,'external.cjs');
  await fs.writeFile(target,await fs.readFile(filename));await fs.unlink(filename);await fs.symlink(target,filename);
  git(f.harness,'add',files[0]);git(f.harness,'commit','--quiet','-m','Linked fixture');
  await assert.rejects(verifySourceBindings({...f.gate,harness_commit:git(f.harness,'rev-parse','HEAD')},f.harness),/regular file/);
});

test('candidate manifests cannot substitute the harness SHA or claim dirty source',()=>{
  const gate={format:'disco-organization-execution-gate',version:2,candidate_commit:'1'.repeat(40),harness_commit:'2'.repeat(40)};
  assert.throws(()=>verifyCandidateManifest(gate,{source_commit:gate.harness_commit,source_dirty:false}),/Packaged candidate source differs/);
  for(const source_dirty of [true,undefined,'false'])assert.throws(()=>verifyCandidateManifest(gate,{source_commit:gate.candidate_commit,source_dirty}),/must be clean/);
});


test('Git status configuration cannot hide untracked files from either gate version',async t=>{
  const f=await fixture(t);
  for(const [checkout,label] of [[f.harness,'Harness'],[f.candidate,'Candidate']]) {
    git(checkout,'config','status.showUntrackedFiles','no');
    const extra=path.join(checkout,'untracked.py');await fs.writeFile(extra,'unexpected source\n');
    assert.equal(git(checkout,'status','--porcelain'),'','Reproduce the configured blind spot');
    await assert.rejects(verifySourceBindings(f.gate,f.harness),new RegExp(label+' source must be committed and clean'));
    if(checkout===f.harness)await assert.rejects(verifySourceBindings({...f.gate,version:1,candidate_commit:f.gate.harness_commit},f.harness),/committed and clean/);
    await fs.unlink(extra);
  }
  await verifySourceBindings(f.gate,f.harness);
});

async function mainFixture(f,t,sourceRoot,output=path.join(f.root,'evidence')) {
  const filename=path.resolve(__dirname,'../e2e/organization-acceptance.e2e.cjs');
  const source=await fs.readFile(filename,'utf8'),moduleObject={exports:{}};
  // Execute the actual main/preflight/failure path with real filesystem and Git.
  // Only launcher-dependency admission is inert; no launcher may be reached.
  const processState={on(){},exit(){throw Error('Unexpected controller exit');},argv:[],exitCode:0};
  const timers=[];
  const context=vm.createContext({require:createRequire(filename),module:moduleObject,Buffer,
    __dirname:path.join(f.harness,'desktop/e2e'),process:processState,
    setTimeout:(...args)=>{const timer=setTimeout(...args);timers.push(timer);return timer;},clearTimeout});
  t.after(()=>{for(const timer of timers)clearTimeout(timer);});
  new vm.Script(source+'\nmodule.exports.TestAcceptance=Acceptance;',{filename}).runInContext(context);
  const candidateBundle=path.join(f.root,'Disco.app');await fs.mkdir(candidateBundle);
  const gate={...f.gate,candidate_source_root:sourceRoot,candidate_bundle:candidateBundle,
    parent_review:'approved',status:'passed',quiet_window_reference:'inert-main-test',
    valid_until:new Date(Date.now()+60000).toISOString()};
  const gatePath=path.join(f.root,'gate.json');await fs.writeFile(gatePath,JSON.stringify(gate));
  const instance=new moduleObject.exports.TestAcceptance({gate:gatePath,'candidate-bundle':candidateBundle,
    'fixture-directory':path.join(f.root,'fixture'),output});
  instance.verifyLauncherDependencies=async()=>{};
  let launches=0;instance.clone=async()=>{launches++;throw Error('Unexpected clone or launch');};
  return {instance,output,processState,launches:()=>launches};
}

for(const missing of [true,false])test(`main records ${missing?'missing':'symlink'} candidate-root refusal before launch`,async t=>{
  const f=await fixture(t),sourceRoot=path.join(f.root,missing?'missing-candidate':'candidate-alias');
  if(!missing)await fs.symlink(f.candidate,sourceRoot);
  const sample=await mainFixture(f,t,sourceRoot);await sample.instance.main();
  const receipt=JSON.parse(await fs.readFile(path.join(sample.output,'receipt.json'),'utf8'));
  assert.equal(sample.processState.exitCode,1);assert.equal(sample.launches(),0);
  assert.equal(receipt.status,'failed');assert.equal(receipt.checks[0].name,'preflight');
  assert.equal(receipt.checks[0].status,'failed');
  assert.match(receipt.checks[0].message,missing?/ENOENT/:/regular directory/);
  assert(receipt.checks.slice(1).every(row=>row.status==='unrun'));
  assert.equal(receipt.failures.length,1);assert.equal(receipt.failures[0].kind,'workflow');
});

test('main never writes failure evidence inside the resolved candidate source',async t=>{
  const f=await fixture(t),alias=path.join(f.root,'candidate-alias');await fs.symlink(f.candidate,alias);
  const output=path.join(f.candidate,'forbidden-evidence'),sample=await mainFixture(f,t,alias,output);
  await assert.rejects(sample.instance.main(),/outside source and package/);
  await assert.rejects(fs.stat(output),{code:'ENOENT'});assert.equal(sample.launches(),0);
});


test('runtime preparation dependencies must match the separately pinned candidate',async t=>{
  const f=await fixture(t),name='desktop/runtime-store.py';
  await fs.writeFile(path.join(f.candidate,name),'changed runtime policy\n');
  git(f.candidate,'add',name);git(f.candidate,'commit','--quiet','-m','Different runtime policy');
  await assert.rejects(verifySourceBindings({...f.gate,candidate_commit:git(f.candidate,'rev-parse','HEAD')},f.harness),/Runtime preparation differs from packaged source/);
});

test('v3 enforces v2 runtime parity and additionally binds the independent JSON checker',async t=>{
  const f=await fixture(t),checker='tools/organization_mask_readback.py';
  const gate={...f.gate,version:3,scenario:'mask-json-roundtrip-v1',control_authority:['ordinary-ui-mask-roundtrip']};
  await assert.rejects(verifySourceBindings(gate,f.harness),/Complete reviewed harness/);
  const filename=path.join(f.harness,checker);
  await fs.writeFile(filename,'checker');git(f.harness,'add',checker);git(f.harness,'commit','--quiet','-m','Checker');
  gate.harness_commit=git(f.harness,'rev-parse','HEAD');
  gate.harness_files[checker]=hash('checker');
  await verifySourceBindings(gate,f.harness);
  gate.harness_files[checker]=hash('drift');
  await assert.rejects(verifySourceBindings(gate,f.harness),/Harness hash differs/);
  gate.harness_files[checker]=hash('checker');
  await fs.writeFile(path.join(f.candidate,'desktop/runtime-store.py'),'changed');
  await assert.rejects(verifySourceBindings(gate,f.harness),/Candidate source must be committed and clean/);
});

test('v5 seals its scenario helper while retaining exact candidate/runtime parity',async t=>{
  const f=await fixture(t),helper='desktop/e2e/organization-source-boundary.cjs';
  const gate={...f.gate,version:5,scenario:'live-complete-selection-frozen-browse-v1',
    control_authority:['ordinary-ui-pinned-selection-frozen-browse'],second_fixture:{directory:'/owned/fixture-b',
      namespace:'db649560-152a-5fa9-9975-1046efab2e73',fixture_receipt_sha256:'a'.repeat(64),
      oracle_sha256:'b'.repeat(64),h5_sha256:'c'.repeat(64)}};
  await assert.rejects(verifySourceBindings(gate,f.harness),/Complete reviewed harness/);
  await fs.writeFile(path.join(f.harness,helper),'inert scenario helper');git(f.harness,'add',helper);
  git(f.harness,'commit','--quiet','-m','Scenario helper');
  gate.harness_commit=git(f.harness,'rev-parse','HEAD');gate.harness_files[helper]=hash('inert scenario helper');
  await verifySourceBindings(gate,f.harness);
  gate.harness_files[helper]=hash('changed');await assert.rejects(verifySourceBindings(gate,f.harness),/Harness hash differs/);
  gate.harness_files[helper]=hash('inert scenario helper');
  gate.harness_files['tools/organization_mask_readback.py']=hash('unrelated checker');
  await assert.rejects(verifySourceBindings(gate,f.harness),/Complete reviewed harness/);
  delete gate.harness_files['tools/organization_mask_readback.py'];
  await fs.writeFile(path.join(f.candidate,'desktop/runtime-store.py'),'changed');
  await assert.rejects(verifySourceBindings(gate,f.harness),/Candidate source must be committed and clean/);
});

test('v4 preserves candidate parity and binds both dedicated writer-control owners',async t=>{
  const f=await fixture(t);
  const helpers=['tools/organization_fault_controls.py','desktop/e2e/organization-writer-control.cjs'];
  const gate={...f.gate,version:4,scenario:'writer-drain-v1',control_authority:['owned-recording-flock','strict-root-drain-once']};
  await assert.rejects(verifySourceBindings(gate,f.harness),/Complete reviewed harness/);
  for(const name of helpers) {
    await fs.writeFile(path.join(f.harness,name),'owned helper');
    git(f.harness,'add',name);gate.harness_files[name]=hash('owned helper');
  }
  git(f.harness,'commit','--quiet','-m','Writer helper bindings');
  gate.harness_commit=git(f.harness,'rev-parse','HEAD');
  await verifySourceBindings(gate,f.harness);
  await assert.rejects(verifySourceBindings({...gate,control_authority:['ordinary-ui-mask-roundtrip']},f.harness));
  gate.harness_files[helpers[0]]=hash('drift');
  await assert.rejects(verifySourceBindings(gate,f.harness),/Harness hash differs/);
});

test('v7 binds only its barrier and inert writer decoder beyond the baseline harness',async t=>{
  const f=await fixture(t);
  const files=['tools/organization_import_barrier.py','desktop/e2e/organization-import-barrier.cjs',
    'desktop/e2e/organization-writer-control.cjs'];
  const gate={...f.gate,version:7,scenario:'import-barrier-feasibility-v1',
    control_authority:['owned-import-advisory-lock','scoped-import-wait-observation']};
  await assert.rejects(verifySourceBindings(gate,f.harness),/Complete reviewed harness/);
  for(const file of files){
    await fs.writeFile(path.join(f.harness,file),'inert '+file);git(f.harness,'add',file);
    gate.harness_files[file]=hash('inert '+file);
  }
  git(f.harness,'commit','--quiet','-m','Barrier source controls');
  gate.harness_commit=git(f.harness,'rev-parse','HEAD');
  await verifySourceBindings(gate,f.harness);
  for(const file of files){
    await assert.rejects(verifySourceBindings({...gate,harness_files:{...gate.harness_files,[file]:hash('drift')}},f.harness),/Harness hash differs/);
  }
  gate.harness_files['tools/organization_fault_controls.py']=hash('unrelated');
  await assert.rejects(verifySourceBindings(gate,f.harness),/Complete reviewed harness/);
});

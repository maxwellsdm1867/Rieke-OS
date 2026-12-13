'use strict';
// Filesystem-only library admission: inert bytes, no app, H5 parser or database.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {createHash}=require('node:crypto'),{test}=require('node:test');
const {verifyManagedLibrary}=require('../e2e/organization-acceptance.e2e.cjs');
const {SourceBoundary}=require('../e2e/organization-source-boundary.cjs');
const projectUuid='11111111-2222-4333-8444-555555555555',libraryUuid='66666666-7777-4888-9999-aaaaaaaaaaaa';
const bytes=Buffer.from('inert synthetic source bytes'),sourceSha256=createHash('sha256').update(bytes).digest('hex');
const writeJson=(file,value)=>fs.writeFile(file,JSON.stringify(value));
async function fixture(t){
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'disco-library-admission-')));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const projectsRoot=path.join(root,'projects'),projectPath=path.join(projectsRoot,'synthetic-project');
  const library=path.join(projectsRoot,'recordings'),directory=path.join(library,sourceSha256),source=path.join(directory,'synthetic.h5');
  await fs.mkdir(projectPath,{recursive:true});await fs.mkdir(directory,{recursive:true});await fs.writeFile(source,bytes);
  const project={format:'recording-project',version:1,project_uuid:projectUuid};
  const marker={format:'disco-recording-library',version:1,library_uuid:libraryUuid};
  const entry={path:`recordings/${sourceSha256}/synthetic.h5`,owner_kind:'library',owner_library_uuid:libraryUuid,
    consumers:[{project_uuid:projectUuid,project_directory:'synthetic-project'}]};
  const registry={format:'disco-managed-recordings',version:2,recordings:{[sourceSha256]:entry}};
  const files={project:path.join(projectPath,'project.json'),marker:path.join(library,'.disco-library.json'),registry:path.join(projectsRoot,'.disco-recordings.json')};
  await writeJson(files.project,project);await writeJson(files.marker,marker);await writeJson(files.registry,registry);
  const storage={kind:'managed_library',verified:true,path:source,library_path:library,sha256:sourceSha256};
  return {root,library,directory,source,files,project,marker,registry,entry,args:{projectsRoot,projectPath,projectUuid,sourceSha256,storage}};
}
test('admits the exact sibling library that the old project-containment assertion rejects',async t=>{
  const f=await fixture(t);
  assert.throws(()=>assert.ok(f.source.startsWith(f.args.projectPath+path.sep)),'Reproduce old wrong containment');
  assert.deepEqual(await verifyManagedLibrary(f.args),{path:f.source,library_uuid:libraryUuid,project_uuid:projectUuid,sha256:sourceSha256});
});
for(const [name,change] of [
  ['legacy project copy',f=>({storage:{...f.args.storage,kind:'managed_copy',path:path.join(f.args.projectPath,'raw-uploads/synthetic.h5')}})],
  ['arbitrary sibling source',f=>({storage:{...f.args.storage,path:path.join(f.args.projectsRoot,'outside.h5')}})],
  ['escaped source',f=>({storage:{...f.args.storage,path:path.join(f.root,'outside.h5')}})],
  ['wrong receipt library',f=>({storage:{...f.args.storage,library_path:f.args.projectPath}})],
  ['wrong receipt hash',f=>({storage:{...f.args.storage,sha256:'0'.repeat(64)}})],
  ['unverified receipt',f=>({storage:{...f.args.storage,verified:false}})],
  ['wrong supplied project',()=>({projectUuid:libraryUuid})],
])test('refuses '+name,async t=>{const f=await fixture(t);await assert.rejects(verifyManagedLibrary({...f.args,...change(f)}));});
for(const [name,change] of [
  ['project manifest identity',f=>{f.project.project_uuid=libraryUuid;}],
  ['library marker UUID',f=>{f.marker.library_uuid='not-a-uuid';}],
  ['registry version',f=>{f.registry.version=1;}],
  ['registry path traversal',f=>{f.entry.path='../outside/synthetic.h5';}],
  ['registry owner kind',f=>{f.entry.owner_kind='project';}],
  ['registry owner UUID',f=>{f.entry.owner_library_uuid=projectUuid;}],
  ['consumer UUID',f=>{f.entry.consumers[0].project_uuid=libraryUuid;}],
  ['consumer directory',f=>{f.entry.consumers[0].project_directory='another-project';}],
  ['missing consumer',f=>{f.entry.consumers=[];}],
])test('refuses changed '+name,async t=>{
  const f=await fixture(t);change(f);
  await writeJson(f.files.project,f.project);await writeJson(f.files.marker,f.marker);await writeJson(f.files.registry,f.registry);
  await assert.rejects(verifyManagedLibrary(f.args));
});
for(const key of ['library','directory','source','project','marker','registry'])
  test('refuses linked '+key+' even when its contents match',async t=>{
    const f=await fixture(t),file=f.files[key]||f[key],target=path.join(f.root,'linked-target');
    await fs.rename(file,target);await fs.symlink(target,file);
    await assert.rejects(verifyManagedLibrary(f.args));
  });
test('refuses a projects-root alias and a changed source hash',async t=>{
  const f=await fixture(t),alias=path.join(f.root,'projects-alias');await fs.symlink(f.args.projectsRoot,alias);
  await assert.rejects(verifyManagedLibrary({...f.args,projectsRoot:alias}));
  await fs.writeFile(f.source,'changed bytes');await assert.rejects(verifyManagedLibrary(f.args),/sealed input/);
});

async function pairedFixture(t) {
  const f=await fixture(t),secondBytes=Buffer.from('distinct inert second source bytes');
  const secondHash=createHash('sha256').update(secondBytes).digest('hex');
  const secondSource=path.join(f.library,secondHash,'synthetic-task05-b.h5');
  await fs.mkdir(path.dirname(secondSource));await fs.writeFile(secondSource,secondBytes);
  const secondEntry={...structuredClone(f.entry),path:`recordings/${secondHash}/synthetic-task05-b.h5`};
  f.registry.recordings[secondHash]=secondEntry;await writeJson(f.files.registry,f.registry);
  const pairedArgs={...f.args,sourceSha256:secondHash,companionSourceSha256:sourceSha256,
    storage:{...f.args.storage,path:secondSource,sha256:secondHash}};
  return {...f,secondHash,secondSource,secondEntry,pairedArgs};
}
test('second-import library admission verifies real retained A+B files while default remains singleton',async t=>{
  const f=await pairedFixture(t);
  assert.deepEqual(await verifyManagedLibrary(f.pairedArgs),{path:f.secondSource,library_uuid:libraryUuid,
    project_uuid:projectUuid,sha256:f.secondHash});
  await assert.rejects(verifyManagedLibrary(f.args),/exact sealed recording set/);
  const {companionSourceSha256,...withoutCompanion}=f.pairedArgs;
  await assert.rejects(verifyManagedLibrary(withoutCompanion),/exact synthetic library file/);
  await assert.rejects(verifyManagedLibrary({...f.pairedArgs,companionSourceSha256:f.secondHash}),/distinct/);
});
test('actual second-import step passes sealed A+B to the real filesystem verifier',async t=>{
  const f=await pairedFixture(t);let submitted=false;
  const sealed=path.join(f.root,'sealed-B');await fs.mkdir(sealed);
  const sealedInput=path.join(sealed,'synthetic.h5');await fs.copyFile(f.secondSource,sealedInput);await fs.chmod(sealedInput,0o400);
  const control={click:async()=>{},isVisible:async()=>false,waitFor:async()=>{},count:async()=>1};
  control.getByRole=()=>control;
  const firstJob={job_uuid:projectUuid,status:'complete'};
  const secondJob={job_uuid:libraryUuid,status:'complete',source_sha256:f.secondHash,warnings:[],
    recording_storage:f.pairedArgs.storage};
  const warning={code:'experiment_identity_restored',parser_uuid:projectUuid,source_uuid:libraryUuid};
  const a={root:f.root,projects:f.args.projectsRoot,projectPath:f.args.projectPath,project:projectUuid,
    fixtureReceipt:{h5_sha256:sourceSha256},assertActive:()=>{},poll:fn=>fn(),
    page:{getByRole:()=>control,locator:()=>control,
      waitForEvent:async()=>({setFiles:async input=>{assert.equal(input,path.join(f.root,'task05-input/synthetic-task05-b.h5'));assert.notEqual(input,f.secondSource);assert.deepEqual(await fs.readFile(input),await fs.readFile(f.secondSource));assert.equal((await fs.stat(input)).mode&0o777,0o400);submitted=true;}})},
    api:async route=>{
      if(route==='/api/jobs')return {jobs:submitted?[firstJob,secondJob]:[firstJob]};
      if(route==='/api/overview')return {counts:{epochs:126,cells:4},sources:[{source_sha256:sourceSha256},{source_sha256:f.secondHash}]};
      assert.equal(route,'/api/data-stores/'+f.secondHash);return {parser:{warnings:[warning]}};
    }};
  const scenario=new SourceBoundary(a,{verifyManagedLibrary});
  // Only UI/API and the separately tested fixture/main views are inert seams;
  // importSecond and managed-library admission execute unchanged on real files.
  scenario.fixture=async()=>{};scenario.mainSnapshot=async()=>({sealed:true});
  scenario.second={input:sealedInput,receipt:{h5_sha256:f.secondHash},
    oracle:{animal_uuid:projectUuid,experiment_uuid:libraryUuid}};
  const result=await scenario.importSecond();
  assert.equal(result.source_sha256,f.secondHash);assert.equal(scenario.second.managed.path,f.secondSource);
  assert.deepEqual(await fs.readFile(sealedInput),await fs.readFile(f.secondSource));
  assert.equal((await fs.stat(sealedInput)).mode&0o777,0o400);
});
for(const [name,change] of [
  ['same-name B',async f=>{const wrong=path.join(path.dirname(f.secondSource),'synthetic.h5');await fs.rename(f.secondSource,wrong);f.secondEntry.path=`recordings/${f.secondHash}/synthetic.h5`;f.pairedArgs.storage.path=wrong;}],
  ['arbitrary B basename',async f=>{const wrong=path.join(path.dirname(f.secondSource),'arbitrary.h5');await fs.rename(f.secondSource,wrong);f.secondEntry.path=`recordings/${f.secondHash}/arbitrary.h5`;f.pairedArgs.storage.path=wrong;}],
  ['swapped names',async f=>{await fs.rename(f.source,path.join(f.directory,'synthetic-task05-b.h5'));f.entry.path=`recordings/${sourceSha256}/synthetic-task05-b.h5`;}],
  ['swapped hashes',async f=>{f.pairedArgs.sourceSha256=sourceSha256;f.pairedArgs.companionSourceSha256=f.secondHash;}],
  ['linked B',async f=>{const target=path.join(f.root,'retained-B');await fs.rename(f.secondSource,target);await fs.symlink(target,f.secondSource);}],
  ['hardlinked B',async f=>{await fs.link(f.secondSource,path.join(f.root,'extra-B-link'));}],
  ['third registration',async f=>{f.registry.recordings['f'.repeat(64)]=structuredClone(f.entry);}],
  ['missing retained A',async f=>{delete f.registry.recordings[sourceSha256];}],
  ['foreign retained A path',async f=>{f.entry.path='../foreign/synthetic.h5';}],
  ['foreign retained A library',async f=>{f.entry.owner_library_uuid=projectUuid;}],
  ['foreign retained A consumer',async f=>{f.entry.consumers[0].project_uuid=libraryUuid;}],
  ['foreign B consumer',async f=>{f.secondEntry.consumers[0].project_directory='foreign';}],
  ['changed retained A bytes',async f=>{await fs.writeFile(f.source,'changed A');}],
  ['changed B bytes',async f=>{await fs.writeFile(f.secondSource,'changed B');}],
  ['linked retained A',async f=>{const target=path.join(f.root,'retained-A');await fs.rename(f.source,target);await fs.symlink(target,f.source);}],
  ['hardlinked retained A',async f=>{await fs.link(f.source,path.join(f.root,'extra-A-link'));}],
])test('paired admission refuses '+name,async t=>{
  const f=await pairedFixture(t);await change(f);await writeJson(f.files.registry,f.registry);
  await assert.rejects(verifyManagedLibrary(f.pairedArgs));
});

async function staging(t) {
  const f=await pairedFixture(t),scenario=new SourceBoundary({root:f.root},{verifyManagedLibrary});
  scenario.second={input:f.secondSource,receipt:{h5_sha256:f.secondHash}};
  return {f,scenario};
}
for(const [name,change] of [
  ['preexisting staging directory',async(f,s)=>{await fs.mkdir(path.join(f.root,'task05-input'));}],
  ['preexisting destination',async(f,s)=>{const d=path.join(f.root,'task05-input');await fs.mkdir(d);await fs.writeFile(path.join(d,'synthetic-task05-b.h5'),'existing');}],
  ['linked staging directory',async(f,s)=>{await fs.symlink(f.directory,path.join(f.root,'task05-input'));}],
  ['linked run root',async(f,s)=>{const alias=path.join(f.root,'alias');await fs.symlink(f.root,alias);s.a.root=alias;}],
  ['run root traversal',async(f,s)=>{s.a.root=f.root+'/../'+path.basename(f.root);}],
  ['source hash drift',async(f,s)=>{await fs.writeFile(f.secondSource,'changed');}],
  ['source symlink',async(f,s)=>{const target=f.secondSource+'.saved';await fs.rename(f.secondSource,target);await fs.symlink(target,f.secondSource);}],
  ['source hardlink',async(f,s)=>{await fs.link(f.secondSource,path.join(f.root,'linked-B'));}],
])test('second-input staging refuses '+name,async t=>{
  const {f,scenario}=await staging(t);await change(f,scenario);await assert.rejects(scenario.stageSecond());
});
for(const [name,change] of [
  ['hash drift',async(f,s,p)=>{await fs.chmod(p,0o600);await fs.writeFile(p,'changed');await fs.chmod(p,0o400);}],
  ['writable mode',async(f,s,p)=>{await fs.chmod(p,0o600);}],
  ['symlink',async(f,s,p)=>{await fs.unlink(p);await fs.symlink(f.secondSource,p);}],
  ['hardlink',async(f,s,p)=>{await fs.link(p,path.join(f.root,'extra-staged-link'));}],
  ['directory symlink',async(f,s,p)=>{const d=path.dirname(p);await fs.rename(d,d+'.saved');await fs.symlink(d+'.saved',d);}],
  ['witness traversal',async(f,s,p)=>{s.second.staged.path=path.dirname(p)+'/../task05-input/'+path.basename(p);}],
  ['witness hash',async(f,s,p)=>{s.second.staged.sha256=sourceSha256;}],
])test('staged input recheck refuses '+name,async t=>{
  const {f,scenario}=await staging(t),input=await scenario.stageSecond();
  await change(f,scenario,input);await assert.rejects(scenario.stagedInput());
});

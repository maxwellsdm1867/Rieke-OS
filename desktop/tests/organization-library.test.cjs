'use strict';
// Filesystem-only library admission: inert bytes, no app, H5 parser or database.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {createHash}=require('node:crypto'),{test}=require('node:test');
const {verifyManagedLibrary}=require('../e2e/organization-acceptance.e2e.cjs');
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

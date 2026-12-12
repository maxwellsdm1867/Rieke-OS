'use strict';
// Actual packaged UI/native correctness only. See ORGANIZATION-ACCEPTANCE.md.
// Loading this module is inert: Playwright/scientific execution starts in main.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {createHash,randomUUID} = require('node:crypto');
const {OwnedProcesses,within,run} = require('./organization-ownership.cjs');
const {OwnedApplication,safeMessage} = require('./organization-owned-launcher.cjs');
const {showProjectSidebar,rendererId} = require('./renderer-target.cjs');
const ROOT = path.resolve(__dirname,'../..');
const SOURCE_FILES = ['desktop/e2e/organization-acceptance.e2e.cjs',
  'desktop/e2e/organization-ownership.cjs','desktop/e2e/organization-owned-launcher.cjs',
  'desktop/e2e/renderer-target.cjs','tools/organization_e2e_fixture.py',
  'tools/organization_e2e_readback.py','desktop/e2e/ORGANIZATION-ACCEPTANCE.md'];
const RUNTIME_FILES=['desktop/runtime-generations.cjs','desktop/runtime-store.py',
  'desktop/bootstrap.cjs','desktop/updater-validation.cjs','desktop/physical-fs.cjs'];
const LAUNCHER_DEPENDENCIES={
  'lib/coreBundle.js':'549070af3acabb3efcc4f55bfe6210f9f7c2fcf633cf7eaa59bfe60719969171',
  'types/types.d.ts':'2806f6d7810fba0306066d500cd716a6d1128d90af2c3cf71723e3ea0a8904c4',
};
const STEPS = ['preflight','clone','launch','project','import','pages','tree-selection',
  'trace','group-save','export','readback','first-quit','reopen','reopened-readback','final-quit','immutability'];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fileSha = async name => sha(await fs.readFile(name));
const delay = ms => new Promise(resolve=>setTimeout(resolve,ms));

function gateVersion(gate) {
  assert.equal(gate.format,'disco-organization-execution-gate');
  assert.ok(gate.version===1||gate.version===2,'Unsupported organization execution gate version');
}
async function canonicalDirectory(root,label) {
  assert.ok(typeof root==='string'&&path.isAbsolute(root)&&path.resolve(root)===root,`${label} must be an absolute canonical path`);
  assert.ok((await fs.lstat(root)).isDirectory(),`${label} must be a regular directory`);
  assert.equal(await fs.realpath(root),root,`${label} must not traverse symbolic links`);
  return root;
}
async function regularFile(filename,root) {
  assert.ok(path.isAbsolute(filename)&&path.resolve(filename)===filename,'Regular file requires an absolute canonical path');
  assert.ok((await fs.lstat(filename)).isFile(),'Expected a regular file');
  assert.equal(await fs.realpath(filename),filename,'File must not traverse symbolic links');
  if(root)assert.ok(within(root,filename),'File must remain inside its source root');
  return filename;
}
async function verifyManagedLibrary({projectsRoot,projectPath,projectUuid,sourceSha256,storage}) {
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  assert.match(projectUuid||'',uuid,'Exact project UUID required');
  assert.match(sourceSha256||'',/^[0-9a-f]{64}$/,'Exact source hash required');
  await canonicalDirectory(projectsRoot,'Owned projects root');
  await canonicalDirectory(projectPath,'Owned project');
  assert.equal(path.dirname(projectPath),projectsRoot,'Project must be an immediate owned child');
  const library=path.join(projectsRoot,'recordings'),directory=path.join(library,sourceSha256);
  const source=path.join(directory,'synthetic.h5');
  assert.equal(storage?.kind,'managed_library');assert.equal(storage.verified,true);
  assert.equal(storage.path,source,'Managed source must be the exact synthetic library file');
  assert.equal(storage.library_path,library);assert.equal(storage.sha256,sourceSha256);
  await canonicalDirectory(library,'Owned recording library');
  await canonicalDirectory(directory,'Owned checksum directory');
  const read=async filename=>{
    await regularFile(filename,projectsRoot);
    const stat=await fs.stat(filename);assert.ok(stat.size<=1024*1024,'Bounded library metadata required');
    return JSON.parse(await fs.readFile(filename,'utf8'));
  };
  const project=await read(path.join(projectPath,'project.json'));
  assert.equal(project.format,'recording-project');assert.equal(project.version,1);
  assert.equal(project.project_uuid,projectUuid,'Project manifest identity differs');
  const marker=await read(path.join(library,'.disco-library.json'));
  assert.equal(marker.format,'disco-recording-library');assert.equal(marker.version,1);
  assert.match(marker.library_uuid||'',uuid,'Library marker requires a UUID');
  const registry=await read(path.join(projectsRoot,'.disco-recordings.json'));
  assert.equal(registry.format,'disco-managed-recordings');assert.equal(registry.version,2);
  assert.deepEqual(Object.keys(registry.recordings||{}),[sourceSha256],'Only the synthetic recording may be registered');
  const entry=registry.recordings[sourceSha256];
  assert.equal(entry.path,`recordings/${sourceSha256}/synthetic.h5`);
  assert.equal(entry.owner_kind,'library');assert.equal(entry.owner_library_uuid,marker.library_uuid);
  assert.deepEqual(entry.consumers,[{project_uuid:projectUuid,project_directory:path.basename(projectPath)}],
    'Library consumer must identify exactly the owned project');
  await regularFile(source,library);
  assert.equal((await fs.stat(source)).nlink,1,'Synthetic source must not be hard-linked');
  assert.equal(await fileSha(source),sourceSha256,'Managed source differs from sealed input');
  return {path:source,library_uuid:marker.library_uuid,project_uuid:projectUuid,sha256:sourceSha256};
}
async function cleanSource(root,commit,label,timeout) {
  assert.match(commit||'',/^[0-9a-f]{40}$/,`${label} requires an exact commit SHA`);
  await canonicalDirectory(root,label);
  const options={cwd:root,timeout};
  assert.equal((await run('git',['rev-parse','--show-toplevel'],options)).stdout.trim(),root,`${label} must be the Git checkout root`);
  assert.equal((await run('git',['rev-parse','HEAD'],options)).stdout.trim(),commit,`${label} commit differs`);
  assert.equal((await run('git',['status','--porcelain','--untracked-files=all'],options)).stdout.trim(),'',`${label} must be committed and clean`);
}
async function verifySourceBindings(gate,harnessRoot=ROOT,{timeout=10000}={}) {
  gateVersion(gate);
  const reviewedFiles=gate.version===2?[...SOURCE_FILES,...RUNTIME_FILES]:SOURCE_FILES;
  if(gate.version===1) {
    const {stdout:head}=await run('git',['rev-parse','HEAD'],{cwd:harnessRoot,timeout});
    const {stdout:dirty}=await run('git',['status','--porcelain','--untracked-files=all'],{cwd:harnessRoot,timeout});
    assert.equal(dirty.trim(),'','Harness source must be committed and clean');
    assert.equal(head.trim(),gate.candidate_commit);
  } else {
    await cleanSource(harnessRoot,gate.harness_commit,'Harness source',timeout);
    await cleanSource(gate.candidate_source_root,gate.candidate_commit,'Candidate source',timeout);
    assert.deepEqual(Object.keys(gate.harness_files||{}).sort(),[...reviewedFiles].sort(),'Complete reviewed harness file set required');
  }
  for(const relative of reviewedFiles) {
    const filename=path.join(harnessRoot,relative);
    if(gate.version===2)await regularFile(filename,harnessRoot);
    assert.equal(await fileSha(filename),gate.harness_files[relative],gate.version===2?`Harness hash differs: ${relative}`:undefined);
    if(gate.version===2&&RUNTIME_FILES.includes(relative)) {
      const candidateFile=path.join(gate.candidate_source_root,relative);
      await regularFile(candidateFile,gate.candidate_source_root);
      assert.equal(await fileSha(candidateFile),gate.harness_files[relative],`Runtime preparation differs from packaged source: ${relative}`);
    }
  }
  return {harness_commit:gate.version===2?gate.harness_commit:gate.candidate_commit,
    candidate_commit:gate.candidate_commit,harness_source_root:harnessRoot,
    candidate_source_root:gate.version===2?gate.candidate_source_root:harnessRoot};
}
function verifyCandidateManifest(gate,manifest) {
  gateVersion(gate);
  assert.equal(manifest.source_commit,gate.candidate_commit,'Packaged candidate source differs');
  assert.equal(manifest.source_dirty,false,'Packaged candidate source must be clean');
}

async function inventory(root) {
  root = await fs.realpath(root);
  const entries = [];
  async function visit(directory) {
    for (const name of (await fs.readdir(directory)).sort()) {
      const file = path.join(directory,name), stat = await fs.lstat(file);
      const item = {path:path.relative(root,file),mode:stat.mode & 0o777};
      if (stat.isSymbolicLink()) {
        item.link = await fs.readlink(file);
        assert.ok(!path.isAbsolute(item.link) && within(root,await fs.realpath(file)),'Escaping/broken bundle link');
      } else if (stat.isDirectory()) {item.directory=true; await visit(file);}
      else {assert.ok(stat.isFile(),'Unexpected bundle object'); item.size=stat.size; item.sha256=await fileSha(file);}
      entries.push(item);
    }
  }
  await visit(root);
  entries.sort((a,b)=>a.path.localeCompare(b.path,'en'));
  return {entries,sha256:sha(JSON.stringify(entries))};
}

function argumentsFrom(argv) {
  const allowed = new Set(['gate','candidate-bundle','fixture-directory','output']);
  const values = {};
  for (let i=0;i<argv.length;i+=2) {
    const key=argv[i]?.replace(/^--/,'');
    assert.ok(argv[i]?.startsWith('--')&&allowed.has(key)&&argv[i+1]&&!values[key], 'Explicit unique path arguments required');
    assert.ok(path.isAbsolute(argv[i+1]),'Use absolute paths'); values[key]=argv[i+1];
  }
  for(const key of allowed) assert.ok(values[key],`Missing --${key}`);
  return values;
}

class Acceptance {
  constructor(args) {
    this.args=args; this.page=null; this.app=null; this.process=null; this.owner=null;
    this.abort=false; this.responses=[]; this.pending=[]; this.quitRequested=false;
    this.controllerReads=new Set();this.requestSequence=0;this.observedPages=new WeakSet();
    this.receipt={format:'disco-organization-acceptance',version:1,status:'unrun',
      started_at:new Date().toISOString(),checks:STEPS.map(name=>({name,status:'unrun'})),
      failures:[],limits:['Synthetic correctness only; no performance or release qualification.',
      'Only owned native project-folder chooser return is substituted; no HTTP or scientific mocks.',
      'No paused legacy/Ovation/newH5port/nativeexport experiment.']};
  }
  async write() {
    await fs.writeFile(path.join(this.args.output,'receipt.json'),JSON.stringify(this.receipt,(_key,value)=>typeof value==='string'&&/(?:wss?:|Debugger listening|DevTools listening)/i.test(value)?'[debug endpoint text withheld]':value,2)+'\n',{mode:0o600});
  }
  assertActive() {
    this.app?.assertHealthy();
    assert.deepEqual(this.owner?.errors||[],[],'Ownership observation incomplete; no new mutations');
    assert.ok(!this.abort&&Date.now()<this.deadline,'Work deadline reached; no new mutations permitted');
    if(this.gate)assert.ok(Date.parse(this.gate.valid_until)>Date.now(),'Reviewed execution window expired');
    this.page?.setDefaultTimeout(Math.max(1,Math.min(20000,this.deadline-Date.now())));
  }
  budget(cap) {this.assertActive();return Math.max(1,Math.min(cap,this.deadline-Date.now()));}
  async verifyLauncherDependencies() {
    assert.equal(require('playwright/package.json').version,'1.63.0');
    assert.equal(require('playwright-core/package.json').version,'1.63.0');
    assert.equal(process.version,'v24.13.0','Reviewed Node WebSocket/runtime required');
    assert.deepEqual(this.gate.launcher_dependencies,LAUNCHER_DEPENDENCIES);
    const root=path.dirname(require.resolve('playwright-core/package.json'));
    for(const [relative,expected] of Object.entries(LAUNCHER_DEPENDENCIES)) {
      const filename=await fs.realpath(path.join(root,relative));
      assert.ok(within(await fs.realpath(root),filename));assert.equal(await fileSha(filename),expected);
    }
    this.receipt.launcher_dependency_hashes=LAUNCHER_DEPENDENCIES;
  }
  async recheckBindings() {
    await this.verifyLauncherDependencies();
    assert.equal(await fileSha(this.args.gate),this.receipt.gate_sha256);
    assert.equal(await fileSha(path.join(this.args['fixture-directory'],'fixture-receipt.json')),this.receipt.fixture_receipt_sha256);
    assert.equal(await fileSha(this.oraclePath),this.fixtureReceipt.oracle_sha256);
    await this.recheckSources();
    const manifest=JSON.parse(await fs.readFile(path.join(this.gate.candidate_bundle,'Contents/Resources/runtime/runtime-manifest.json'),'utf8'));
    verifyCandidateManifest(this.gate,manifest);
  }
  async recheckSources() {
    return verifySourceBindings(this.gate,ROOT,{timeout:this.budget(10000)});
  }
  async step(name,fn) {
    this.assertActive(); const item=this.receipt.checks.find(row=>row.name===name); item.status='running'; await this.write();
    try {
      // Changed source blocks new work, but never prevents orderly teardown.
      if(this.gate&&name!=='first-quit'&&name!=='final-quit')await this.recheckSources();
      item.evidence=await fn(); this.assertActive(); item.status='passed';}
    catch(error) {item.status='failed'; item.message=error.message; throw error;}
    finally {await this.write();}
  }
  async poll(fn,{timeout=30000}={}) {
    const end=Math.min(this.deadline,Date.now()+timeout);
    do {this.assertActive(); const value=await fn(); if(value)return value; await delay(200);}while(Date.now()<end);
    throw Error('Bounded workflow observation timed out');
  }
  async api(endpoint,body,{timeout=20000}={}) {
    assert.ok(Number.isFinite(timeout)&&timeout>0&&timeout<=20000,'Bounded API read timeout required');
    this.assertActive();
    assert.ok(endpoint.startsWith('/api/')&&!endpoint.includes('://'));
    assert.ok(body===undefined||endpoint==='/api/annotations/read','Only allowlisted read POST is permitted');
    this.controllerReads.add(endpoint);
    try {return await this.page.evaluate(async ({endpoint,body,timeout})=>{
      const response=await fetch(endpoint,{method:body===undefined?'GET':'POST',
        headers:{'Content-Type':'application/json','X-Workspace-Request':'1'},
        ...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(timeout)});
      const value=await response.json();if(!response.ok)throw Error(value.error||`Read failed ${response.status}`);return value;
    },{endpoint,body,timeout:this.budget(timeout)});}finally{this.controllerReads.delete(endpoint);}
  }
  async screenshot(name) {await this.page.screenshot({path:path.join(this.args.output,name+'.png')});}
  async preflight() {
    // Execution requires the exact parent-approved package/runtime/fixture gate below.
    const gate=JSON.parse(await fs.readFile(this.args.gate,'utf8')); this.gate=gate;
    gateVersion(gate);
    if(gate.version===2)await regularFile(this.args.gate);
    await this.verifyLauncherDependencies();
    assert.equal(gate.parent_review,'approved'); assert.equal(gate.status,'passed');
    assert.ok(gate.quiet_window_reference&&Date.parse(gate.valid_until)>Date.now(),'Current reviewed quiet window required');
    assert.equal(gate.candidate_bundle,await fs.realpath(this.args['candidate-bundle']));
    const sources=await verifySourceBindings(gate);
    for(const name of ['mapped_checks','source_closure','assembled_closure','native_audit','relocated_imports']) {
      const evidence=gate.evidence[name]; assert.equal(evidence.status,'passed'); assert.equal(evidence.candidate_commit,gate.candidate_commit);
      if(gate.version===2)await regularFile(evidence.path);
      assert.equal(await fileSha(evidence.path),evidence.sha256,`Evidence changed: ${name}`);
    }
    this.initial=await inventory(gate.candidate_bundle); assert.equal(this.initial.sha256,gate.bundle_inventory_sha256);
    this.manifest=JSON.parse(await fs.readFile(path.join(gate.candidate_bundle,'Contents/Resources/runtime/runtime-manifest.json'),'utf8'));
    verifyCandidateManifest(gate,this.manifest);
    assert.equal(this.manifest.parser_commit,'5dc9018ff754e1a01f60d929ceaf4e7f40815e70');
    const parserPath=path.join(gate.candidate_bundle,gate.packaged_parser_relative);
    assert.ok(within(gate.candidate_bundle,await fs.realpath(parserPath)));
    assert.equal(await fileSha(parserPath),'0d63fa4df6e087cda60fd85305ea3c4a7d287949abab325b9f1dd2e5f12779d2');
    const dir=await fs.realpath(this.args['fixture-directory']);
    this.fixtureReceipt=JSON.parse(await fs.readFile(path.join(dir,'fixture-receipt.json'),'utf8'));
    assert.equal(this.fixtureReceipt.status,'passed'); assert.equal(this.fixtureReceipt.parser_preflight.status,'passed');
    assert.equal(this.fixtureReceipt.generator_sha256,gate.harness_files['tools/organization_e2e_fixture.py']);
    assert.equal(await fileSha(path.join(dir,'fixture-receipt.json')),gate.fixture_receipt_sha256);
    this.input=path.join(dir,'synthetic.h5'); this.oraclePath=path.join(dir,'oracle.json');
    assert.equal(await fileSha(this.input),this.fixtureReceipt.h5_sha256);
    assert.equal(await fileSha(this.oraclePath),this.fixtureReceipt.oracle_sha256);
    this.oracle=JSON.parse(await fs.readFile(this.oraclePath,'utf8'));
    assert.equal(this.oracle.format,'disco-organization-oracle'); assert.equal(this.oracle.epochs.length,63);
    assert.equal(gate.local_author,'select-existing-default');
    assert.deepEqual(gate.extra_environment_keys,[],'No inherited app credentials or custom environment');
    Object.assign(this.receipt,sources); this.receipt.execution_gate_version=gate.version;
    this.receipt.gate_sha256=await fileSha(this.args.gate);
    this.receipt.bundle_inventory_sha256=this.initial.sha256; this.receipt.fixture_receipt_sha256=gate.fixture_receipt_sha256;
    return {source_clean:true,source_package_fixture_bound:true,prerequisite_evidence_verified:true};
  }
  async clone() {
    this.root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'disco-organization-acceptance-')));
    await fs.chmod(this.root,0o700);
    this.home=path.join(this.root,'home'); this.bundle=path.join(this.home,'Applications/Disco.app');
    this.userData=path.join(this.home,'state'); this.preferences=path.join(this.home,'.rieke-os');
    this.projects=path.join(this.home,'projects'); this.downloads=path.join(this.home,'downloads');
    for(const folder of [path.dirname(this.bundle),this.userData,this.preferences,this.projects,this.downloads])await fs.mkdir(folder,{recursive:true,mode:0o700});
    await run('/usr/bin/ditto',[this.gate.candidate_bundle,this.bundle],{timeout:this.budget(90000)});
    assert.equal((await inventory(this.bundle)).sha256,this.initial.sha256);
    this.frontDoor=this.bundle;
    if(this.gate.version===2)await this.prepareRuntime();
    this.python=path.join(this.bundle,'Contents/Resources/runtime/python/bin/python3.11');
    assert.ok(within(this.bundle,await fs.realpath(this.python)));
    // No process.env spread. USER/LOGNAME retain the current local identity only.
    this.env={PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:this.home,TMPDIR:this.root,
      XDG_CONFIG_HOME:this.userData,RIEKE_PREFERENCES_DIR:this.preferences,PYTHONDONTWRITEBYTECODE:'1',
      LANG:'en_US.UTF-8',USER:os.userInfo().username,LOGNAME:os.userInfo().username};
    this.receipt.fixture_root=this.root;
    this.tag='organization-'+randomUUID(); this.projectName='Organization acceptance '+randomUUID().slice(0,8);
    this.projectPath=path.join(this.projects,'synthetic-project');
    await fs.writeFile(path.join(this.args.output,'bundle-inventory.json'),JSON.stringify(this.initial,null,2));
    return {fresh_owned_home:true,clone_inventory_equal:true,...(this.runtimeStore?{managed_generation_prepared:true}: {})};
  }
  async prepareRuntime() {
    const {RuntimeGenerations,runtimeStore}=require('../runtime-generations.cjs');
    const root=runtimeStore(this.home);assert.ok(within(this.home,root),'Runtime store must remain in the owned home');
    this.runtimeStore=new RuntimeGenerations({root,python:path.join(this.frontDoor,'Contents/Resources/runtime/python/bin/python3.11')});
    const staged=await this.runtimeStore.stage(this.frontDoor);
    const selected=(await this.runtimeStore.activate(staged)).generation;
    assert.match(selected.id,/^[a-f0-9]{64}$/);
    const expected=path.join(root,'generations',selected.id,'Disco.app');
    assert.equal(selected.bundle,expected);assert.equal(await fs.realpath(selected.bundle),expected);
    verifyCandidateManifest(this.gate,selected.manifest);
    assert.equal((await inventory(selected.bundle)).sha256,this.initial.sha256,'Managed runtime differs from the reviewed bundle');
    this.generation=selected;this.bundle=selected.bundle;
    this.receipt.runtime_generation={id:selected.id,bundle:selected.bundle,source_commit:selected.manifest.source_commit,inventory_sha256:this.initial.sha256};
  }
  async verifyAdmission(retired=false) {
    if(!this.runtimeStore)return {};
    assert.ok(this.admissionToken&&this.app?.child?.pid&&this.app.rootCreated,'Runtime admission identity unavailable');
    const read=async directory=>{
      const file=path.join(this.runtimeStore.root,directory,this.admissionToken+'.json');
      await regularFile(file,this.runtimeStore.root);return JSON.parse(await fs.readFile(file,'utf8'));
    };
    let record;
    try {record=await read('admissions');}
    catch(error) {if(!retired||error.code!=='ENOENT')throw error;record=await read('outcomes');}
    assert.ok(record.id===this.generation.id&&record.profile===this.userData&&record.selected_profile===this.userData&&
      record.pid===this.app.child.pid&&record.created_at===this.app.rootCreated,'Runtime admission does not identify the owned session');
    if(retired)assert.equal(record.retired,true,'Ordinary Quit did not retire the runtime admission');
    else assert.notEqual(record.retired,true,'Runtime admission retired before scientific readiness');
    return retired?{runtime_admission_retired:true}:{runtime_admission_verified:true};
  }
  async reserveRuntime() {
    if(!this.runtimeStore)return undefined;
    const prepared=await this.runtimeStore.prepareLaunch({profile:this.userData,generation:this.generation});
    // Reserving consumes this preparation pin. Reopen requests a new admission.
    this.generation={...this.generation,preparation:undefined};
    const {preparedRuntimeArguments}=require('./organization-owned-launcher.cjs');
    const args=preparedRuntimeArguments(prepared,{bundle:this.bundle,userData:this.userData,generation:this.generation.id});
    this.admissionToken=args[1].slice('--disco-runtime-admission='.length);
    return prepared;
  }
  async launch() {
    this.assertActive();await this.recheckBindings();
    this.responses=[];this.pending=[];
    const preparedRuntime=await this.reserveRuntime();
    assert.equal(require('playwright/package.json').version,'1.63.0');
    this.owner=new OwnedProcesses({python:this.python,bundle:this.bundle,home:this.home,preferences:this.preferences,userData:this.userData,env:this.env,
      maintenance:this.runtimeStore?{runtime_store_sha256:this.gate.harness_files['desktop/runtime-store.py']}:null});
    this.app=new OwnedApplication({bundle:this.bundle,userData:this.userData,env:this.env,owner:this.owner,budget:cap=>this.budget(cap),preparedRuntime,generation:this.generation?.id});
    this.quitRequested=false;
    try {await this.app.start();}finally{this.process=this.app.process();}
    await this.bindRenderer();
    await this.owner.capture();
    const actual=await this.app.evaluate(({app})=>({packaged:app.isPackaged,name:app.getName(),version:app.getVersion(),
      appPath:app.getAppPath(),home:process.env.HOME,userData:app.getPath('userData'),preferences:process.env.RIEKE_PREFERENCES_DIR,
      electron:process.versions.electron}));
    assert.equal(actual.packaged,true); assert.equal(actual.name,'DISCO'); assert.equal(actual.version,this.manifest.application_version);
    assert.equal(actual.home,this.home); assert.equal(actual.userData,this.userData); assert.equal(actual.preferences,this.preferences);
    assert.ok(within(this.bundle,actual.appPath)); assert.equal(actual.electron,'44.9.2');
    if(!this.firstSession)await this.page.getByRole('heading',{name:'Your projects',exact:true}).waitFor({timeout:this.budget(90000)});
    assert.match(this.page.url(),/^http:\/\/127\.0\.0\.1:\d+/);
    const service=JSON.parse(await fs.readFile(path.join(this.userData,'desktop-service.json'),'utf8'));
    assert.ok(within(this.bundle,service.executable)); assert.ok(service.session_id);
    this.session=service.session_id;
    await this.screenshot('launcher-'+(this.firstSession?'reopen':'first'));
    return {packaged:true,version:actual.version,session_id:this.session,isolation_verified:true,...await this.verifyAdmission()};
  }
  observePage(page) {
    if(this.observedPages.has(page))return;
    this.observedPages.add(page);
    const requests=new WeakMap();
    page.on('pageerror',error=>this.receipt.failures.push({kind:'pageerror',message:error.message}));
    page.on('crash',()=>this.receipt.failures.push({kind:'renderer-crash'}));
    page.on('request',request=>{
      const url=new URL(request.url());
      if(request.method()==='POST'&&url.pathname==='/api/annotation-profiles')this.receipt.failures.push({kind:'forbidden-profile-create'});
      if(url.pathname==='/api/tree-pages'||url.pathname==='/api/annotations/group'||url.pathname.startsWith('/api/annotations/group-')||url.pathname.endsWith('/trace')) {
        requests.set(request,{path:url.pathname,url:request.url(),session_id:this.session,request_id:++this.requestSequence,
          controller_read:this.controllerReads.has(url.pathname+url.search)});
      }
    });
    page.on('response',response=>{
      const provenance=requests.get(response.request());
      // A response can arrive after observation attaches or an action starts.
      // Only its own captured initiation proves session, origin and freshness.
      if(!provenance)return;
      const pending=response.json().then(value=>this.responses.push({...provenance,status:response.status(),value}))
        .catch(error=>this.receipt.failures.push({kind:'observed-response-read',message:error.message}));
      this.pending.push(pending);
    });
  }
  async bindRenderer(projectName) {
    this.page=await this.app.firstWindow({timeout:this.budget(45000),projectName});
    this.page.setDefaultTimeout(this.budget(20000));this.observePage(this.page);
    await this.app.verifyRendererSecurity(this.page);
    return this.page;
  }
  async selectAuthor() {
    const profiles=await this.api('/api/annotation-profiles');
    const existing=profiles.profiles.find(row=>row.profile_uuid===profiles.default_profile_uuid);
    assert.ok(existing&&profiles.attribution==='local_profile_not_authentication');
    if(profiles.selected_profile_uuid!==existing.profile_uuid) {
      const dialog=this.page.getByRole('dialog',{name:'Tag author',exact:true});
      await dialog.waitFor({state:'visible',timeout:this.budget(20000)});
      this.assertActive();
      await dialog.getByRole('button',{name:existing.display_name,exact:true}).click();
      await dialog.waitFor({state:'hidden'});
    }
    const selected=await this.api('/api/annotation-profiles');assert.equal(selected.selected_profile_uuid,existing.profile_uuid);
    this.profile=existing.profile_uuid; // Deliberately omit OS display name from receipt.
  }
  async projectReady() {
    const end=Date.now()+this.budget(90000);
    await this.poll(async()=>{
      assert.ok(Date.now()<end,'Project readiness deadline');
      const health=await this.api('/api/health',undefined,{timeout:Math.min(20000,end-Date.now())});
      assert.ok(Date.now()<end,'Project readiness deadline');
      assert.equal(health.status,'ready','Project shell is not ready');
      assert.equal(health.project_uuid,this.project,'Project health UUID differs');
      assert.equal(health.project_path,this.projectPath,'Project health path differs');
      const data=health.project_data;
      assert.ok(data&&['not_loaded','loading','ready'].includes(data.status),'Project data failed or returned an unknown state');
      assert.ok(!data.error&&!data.cleanup_error,'Project data reported an opening or cleanup failure');
      return data.status==='ready';
    },{timeout:Math.max(1,end-Date.now())});
  }
  async createProject() {
    await this.page.getByRole('button',{name:/^Create a new project/}).click();
    const form=this.page.locator('.onboarding-create-form');await form.getByRole('textbox').first().fill(this.projectName);
    await this.app.evaluate(({dialog},directory)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[directory]});},this.projects);
    await form.getByRole('button',{name:'Browse: New project folder',exact:true}).click();
    const picker=this.page.getByRole('dialog',{name:'New project folder',exact:true});
    await picker.getByRole('checkbox',{name:'Create a new folder inside this location'}).check();
    await picker.getByRole('textbox',{name:'New folder name',exact:true}).fill('synthetic-project');
    this.assertActive();
    await picker.getByRole('button',{name:'Use new folder',exact:true}).click();
    assert.equal(await form.locator('#new-project-directory').inputValue(),this.projectPath);
    this.assertActive();
    await form.getByRole('button',{name:'Create & open',exact:true}).click();
    await this.bindRenderer(this.projectName);
    this.project=(await this.api('/api/projects')).current_project_uuid; assert.ok(this.project);
    await this.projectReady();
    await this.projectOwnership();
    await this.selectAuthor();
    await showProjectSidebar(this.page);
    await this.page.getByRole('button',{name:'Project overview',exact:true}).waitFor({timeout:this.budget(90000)});
    this.firstSession=this.session;
    return {project_uuid:this.project,project_path:this.projectPath,existing_default_author_selected:true};
  }
  async importRecording() {
    await this.page.getByRole('button',{name:'Data stores',exact:true}).click();
    await this.page.getByRole('button',{name:'Import H5s',exact:true}).click();
    const chooser=this.page.waitForEvent('filechooser');await this.page.getByRole('button',{name:'Browse H5 files',exact:true}).click();
    this.assertActive();
    await (await chooser).setFiles(this.input);
    const job=await this.poll(async()=>{
      const jobs=(await this.api('/api/jobs')).jobs; assert.ok(jobs.length<=1,'Unexpected import history');
      const row=jobs[0]; if(!row)return false;
      if(['failed','interrupted','duplicate','complete_with_warnings'].includes(row.status))throw Error(`Import terminal state ${row.status}`);
      return row.status==='complete'?row:false;
    },{timeout:120000});
    assert.equal(job.requires_reconciliation||false,false); assert.deepEqual(job.warnings||[],[]);
    assert.equal(job.source_sha256,this.fixtureReceipt.h5_sha256);
    const managed=await verifyManagedLibrary({projectsRoot:this.projects,projectPath:this.projectPath,
      projectUuid:this.project,sourceSha256:this.fixtureReceipt.h5_sha256,storage:job.recording_storage});
    this.managedSource=managed.path;
    const overview=await this.api('/api/overview'); assert.equal(overview.sources.length,1);
    assert.equal(overview.counts.epochs,63); assert.equal(overview.counts.cells,2); assert.equal(overview.protocols.length,1);
    this.protocol=overview.protocols[0].protocol_uuid;
    const detail=await this.api('/api/data-stores/'+this.fixtureReceipt.h5_sha256);
    assert.deepEqual(detail.parser.warnings,[{code:'experiment_identity_restored',parser_uuid:this.oracle.animal_uuid,source_uuid:this.oracle.experiment_uuid}]);
    const source=overview.sources[0];
    assert.equal(source.experiment_uuid,this.oracle.experiment_uuid);
    assert.equal(source.source_sha256,this.fixtureReceipt.h5_sha256);
    assert.equal(source.metadata.uuid,this.oracle.experiment_uuid);
    assert.equal(source.metadata.label,this.oracle.root_label);
    assert.deepEqual(source.metadata.properties,this.oracle.root_properties);
    // Completed imports auto-open review. Bind the actual visible native modal;
    // retained hidden copies may share its labelled-by title ID.
    const review=this.page.locator('dialog.import-review-dialog[open]:visible');
    await review.waitFor({timeout:this.budget(20000)});assert.equal(await review.count(),1);
    await review.getByRole('heading',{name:'Review imported data',exact:true}).waitFor();
    await this.screenshot('import-complete');
    await review.getByRole('button',{name:'Done reviewing',exact:true}).click();
    await review.waitFor({state:'hidden'});
    return {source_sha256:job.source_sha256,epochs:63,cells:2,protocols:1,
      managed_library_uuid:managed.library_uuid,expected_restoration_warning:detail.parser.warnings};
  }
  async pages() {
    for(const [name,heading] of [['Project overview',this.projectName],['Data stores','Data stores'],['Logs','Activity']]) {
      await this.page.getByRole('button',{name,exact:true}).click();
      await this.page.getByRole('heading',{name:heading,exact:true}).waitFor();await this.screenshot(name.toLowerCase().replaceAll(' ','-'));
    }
    await this.openInspection();return {actual_pages:['Project overview','Data stores','Logs','protocol inspection']};
  }
  async waitForReopenedHierarchy() {
    const end=Date.now()+this.budget(30000);
    const remaining=()=>{const left=end-Date.now();assert.ok(left>0,'Reopened tree observation deadline');return Math.min(left,this.budget(30000));};
    const owner=this.page.locator('.hierarchy-tree:visible'),error=owner.locator('.ht-error');
    const hierarchy=owner.getByRole('tree',{name:'Recording hierarchy',exact:true});
    const observe=async()=>{
      const count=await owner.count();if(!count)return false;
      assert.equal(count,1,'One visible hierarchy owner required');
      if(await error.isVisible()) {
        assert.equal(await error.count(),1,'One visible hierarchy error required');
        assert.equal((await error.textContent({timeout:remaining()})).replace(/\s+/g,' ').trim(),
          'Tree metadata or membership changed; reload the root before continuing Show tree',
          'Only the observed stale-root error may be refreshed');
        return 'stale';
      }
      return !await owner.locator('.ht-scroll[aria-busy="true"]').count()&&await hierarchy.isVisible()?'ready':false;
    };
    const initial=await this.poll(observe,{timeout:remaining()});remaining();
    if(initial==='ready')return;
    // The production control resets its own root read and rechecks generation.
    // Retry once only; never clear saved authority or issue a controller reset.
    const retry=error.getByRole('button',{name:'Show tree',exact:true});
    assert.equal(await retry.count(),1,'One ordinary Show tree control required');
    await retry.click({timeout:remaining()});
    await error.waitFor({state:'hidden',timeout:remaining()});
    const refreshed=await this.poll(observe,{timeout:remaining()});remaining();
    assert.equal(refreshed,'ready','Reopened hierarchy remained stale after one root refresh');
  }
  async openInspection() {
    await this.page.getByRole('button',{name:'Project overview',exact:true}).click();
    await this.page.locator('.ov-protocol-row:visible').first().click();
    await this.page.getByRole('tab',{name:'Inspect',exact:true}).click();
    await this.page.getByRole('button',{name:'Split tree',exact:true}).click();
    if(this.reopened)await this.waitForReopenedHierarchy();
    await this.page.getByRole('tree',{name:'Recording hierarchy',exact:true}).waitFor();
  }
  async waitForHierarchyReady({timeout=30000}={}) {
    const owner=this.page.locator('.hierarchy-tree:visible');
    return this.poll(async()=>{
      const count=await owner.count();if(!count)return false;
      assert.equal(count,1,'One visible hierarchy owner required');
      assert.equal(await owner.locator('.ht-error:visible, .ht-preparation:visible').count(),0,'Hierarchy has unresolved error or preparation');
      // Existing pages remain mounted during reads: loading text alone is not a
      // readiness witness, and disabled leaves must never authorize navigation.
      if(await owner.locator('.ht-scroll[aria-busy="true"]').count()||await owner.locator('.ht-loading:visible').count()||
         await owner.locator('[data-epoch-uuid]:disabled, li.ht-branch > button:disabled').count())return false;
      const tree=owner.getByRole('tree',{name:'Recording hierarchy',exact:true});
      return await tree.isVisible()?tree:false;
    },{timeout:this.budget(timeout)});
  }
  async expandTo(identity,{timeout=30000}={}) {
    const end=Date.now()+this.budget(timeout);
    const remaining=()=>{const left=end-Date.now();assert.ok(left>0,'Synthetic tree navigation deadline');return Math.min(left,this.budget(timeout));};
    // Follow real expanded-state controls, not names or a prior split layout.
    // Every read settles before deciding that an exact UUID is absent.
    for(let n=0;n<8;n++) {
      const tree=await this.waitForHierarchyReady({timeout:remaining()}),leaf=tree.locator(`[data-epoch-uuid="${identity}"]`);
      const matches=await leaf.count();assert.ok(matches<=1,'Synthetic epoch is duplicated in the visible tree');
      if(matches) {assert.ok(await leaf.isVisible()&&await leaf.isEnabled(),'Synthetic epoch is not ready');remaining();return;}
      const branches=tree.locator('li.ht-branch > button[aria-expanded]');
      const index=await branches.evaluateAll(nodes=>nodes.findIndex(node=>node.getAttribute('aria-expanded')==='false'));
      assert.ok(index>=0,'Expected synthetic tree branch is absent after readiness');
      const branch=branches.nth(index);await branch.click({timeout:remaining()});
      await this.poll(async()=>await branch.getAttribute('aria-expanded')==='true',{timeout:remaining()});
    }
    throw Error('Synthetic branch expansion exceeded known topology');
  }
  async restoreReopenedEpochPage() {
    const end=Date.now()+this.budget(30000);
    const remaining=()=>{const left=end-Date.now();assert.ok(left>0,'Reopened epoch page deadline');return Math.min(left,this.budget(30000));};
    const [first,last]=this.oracle.selection_ids,expected=this.oracle.cells[0].epoch_ids;
    const pageFor=async(identity,after=0)=>this.poll(async()=>{
      const tree=await this.waitForHierarchyReady({timeout:remaining()}),leaf=tree.locator(`[data-epoch-uuid="${identity}"]`);
      const count=await leaf.count();assert.ok(count<=1,'Reopened epoch is duplicated');
      if(!count||!await leaf.isVisible()||!await leaf.isEnabled())return false;
      const page=leaf.locator('xpath=../..'),ids=await page.locator('[data-epoch-uuid]').evaluateAll(nodes=>nodes.map(node=>node.dataset.epochUuid));
      const observed=this.responses.filter(row=>row.path==='/api/tree-pages'&&row.session_id===this.session&&row.status===200&&
        !row.controller_read&&row.request_id>after&&row.value?.kind==='epochs'&&
        JSON.stringify(row.value.epochs?.map(epoch=>epoch.epoch_uuid))===JSON.stringify(ids)).sort((a,b)=>b.request_id-a.request_id)[0];
      if(!observed)return false;
      assert.ok(Array.isArray(observed.value.path)&&observed.value.path.length&&typeof observed.value.revision==='string'&&observed.value.revision,
        'Current native epoch page requires branch path and revision');
      return {page,ids,observed};
    },{timeout:remaining()});
    let tree=await this.waitForHierarchyReady({timeout:remaining()}),before=null,after=0;
    if(!await tree.locator(`[data-epoch-uuid="${last}"]`).count()) {
      await this.expandTo(first,{timeout:remaining()});before=await pageFor(first);
      assert.equal(before.observed.value.offset,0);assert.equal(before.observed.value.total,expected.length);
      assert.equal(JSON.stringify(before.ids),JSON.stringify(expected.slice(0,60)),'Reopened first page membership differs');
      const next=before.page.getByRole('button',{name:'Next Epochs page',exact:true});
      assert.equal(await next.count(),1,'One pager in the exact epoch page required');assert.ok(await next.isEnabled());
      after=this.requestSequence;await next.click({timeout:remaining()});
    }
    const target=await pageFor(last,after);remaining();
    assert.equal(target.observed.value.offset,60);assert.equal(target.observed.value.total,expected.length);
    assert.equal(JSON.stringify(target.ids),JSON.stringify([last]),'Reopened target page membership differs');
    if(before) {
      assert.deepEqual(target.observed.value.path,before.observed.value.path,'Reopened paging changed branch identity');
      assert.equal(target.observed.value.revision,before.observed.value.revision,'Reopened paging changed revision');
    }
    return {epoch_uuid:last,epoch_ids:target.ids,path:target.observed.value.path,revision:target.observed.value.revision,
      offset:target.observed.value.offset,renderer_request_id:target.observed.request_id};
  }
  async selectedOnPage() {
    return this.page.locator('.hierarchy-tree [data-epoch-uuid].selected').evaluateAll(nodes=>nodes.map(n=>n.dataset.epochUuid));
  }
  async treeSelection() {
    const [first,last]=this.oracle.selection_ids;await this.expandTo(first);
    const leaf=this.page.locator(`[data-epoch-uuid="${first}"]`);await leaf.click();
    const branch=leaf.locator('xpath=../..');
    assert.equal(await branch.locator('[data-epoch-uuid]').count(),60);
    await branch.getByRole('button',{name:'Next Epochs page',exact:true}).click();
    await this.page.locator(`[data-epoch-uuid="${last}"]`).click({modifiers:['Shift']});
    await this.poll(async()=>JSON.stringify(await this.selectedOnPage())===JSON.stringify([last]));
    await Promise.all(this.pending);
    const pages=this.responses.filter(row=>row.path==='/api/tree-pages'&&row.value.kind==='epochs'&&row.value.total===61).map(row=>row.value);
    const before=pages.find(row=>row.offset===0),after=pages.find(row=>row.offset===60);
    assert.ok(before&&after);assert.equal(before.revision,after.revision);assert.deepEqual(before.path,after.path);
    assert.deepEqual(before.epochs.map(e=>e.epoch_uuid),this.oracle.cells[0].epoch_ids.slice(0,60));
    assert.deepEqual(after.epochs.map(e=>e.epoch_uuid),[last]);
    await this.page.getByRole('button',{name:'Previous Epochs page',exact:true}).click();
    await this.poll(async()=>JSON.stringify(await this.selectedOnPage())===JSON.stringify([first]));
    await this.screenshot('selection-first-page');
    await this.page.getByRole('button',{name:'Next Epochs page',exact:true}).click();
    await this.poll(async()=>JSON.stringify(await this.selectedOnPage())===JSON.stringify([last]));
    await this.screenshot('selection-second-page');
    return {exact_ids:[first,last],first_page_selected:[first],second_page_selected:[last],branch_revision:before.revision,off_page_rows_not_assumed_present:true};
  }
  async trace() {
    const expected=this.oracle.epochs[60];await this.expandTo(expected.uuid);
    // Shift selection already focuses this row; plain click on reopen focuses it.
    await this.page.locator(`[data-epoch-uuid="${expected.uuid}"]`).click();
    await this.page.getByRole('region',{name:'Recorded response viewer',exact:true}).waitFor();
    await this.page.waitForFunction(()=>{const canvas=document.querySelector('.tv-base');return canvas?.width>0&&!document.querySelector('.tv-loading')&&!document.querySelector('.tv-error');});
    await Promise.all(this.pending);
    const painted=this.responses.filter(row=>row.path===`/api/epochs/${expected.uuid}/trace`&&row.status===200&&row.session_id===this.session&&!row.controller_read).at(-1);
    assert.ok(painted,'Actual renderer trace request was not observed');
    const assertTrace=value=>{
      assert.equal(value.epoch_uuid,expected.uuid);assert.equal(value.stream_uuid,expected.stream_uuid);
      assert.equal(value.sample_rate,10000);assert.equal(value.units,'pA');assert.equal(value.decimated,false);
      assert.equal(value.values.length,value.count);
      assert.deepEqual(value.values,Array.from({length:value.count},(_,i)=>expected.ordinal+(value.start+i)/256));
    };
    assertTrace(painted.value);
    assert.equal(painted.value.start,0);assert.equal(painted.value.count,256);
    await this.page.getByRole('spinbutton',{name:'Exact sample index for cursor',exact:true}).fill('17');
    await this.poll(async()=>
      await this.page.getByLabel('Recorded sample index',{exact:true}).textContent()==='17'&&
      await this.page.getByLabel('Time from stream start in seconds',{exact:true}).textContent()==='0.0017 s'&&
      await this.page.getByLabel('Recorded response and scientific units',{exact:true}).textContent()===`${expected.ordinal+17/256} pA`);
    const raw=await this.api(`/api/epochs/${expected.uuid}/trace?stream_uuid=${expected.stream_uuid}&start=17&count=127`);assertTrace(raw);
    assert.equal(raw.start,17);assert.equal(raw.count,127);
    await this.screenshot('trace-'+(this.reopened?'reopened':'first'));
    return {rendered_canvas:true,actual_cursor_readout:{sample:17,time_seconds:0.0017,value:expected.ordinal+17/256,units:'pA'},
      observed_renderer_trace:{session_id:painted.session_id,request_id:painted.request_id,url:painted.url},
      analytic_exact:true,supplemental_raw_window:{start:17,count:127},epoch_uuid:expected.uuid};
  }
  async verifyTags() {
    const ids=[...this.oracle.tag_ids,this.oracle.epochs[0].uuid];
    const read=await this.api('/api/annotations/read',{target_kind:'epoch',target_uuids:ids});
    for(const id of ids) {
      const matches=read.targets[id].tags.filter(row=>row.tag===this.tag&&row.profile_uuid===this.profile);
      assert.equal(matches.length,this.oracle.tag_ids.includes(id)?1:0);
    }
    return {tag:this.tag,profile_uuid:this.profile,exact_targets:this.oracle.tag_ids,negative_control:ids[2]};
  }
  async groupSave() {
    const firstRequest=this.requestSequence;
    await this.expandTo(this.oracle.tag_ids[0]);
    const tree=this.page.getByRole('tree',{name:'Recording hierarchy',exact:true});
    await tree.locator(`[data-epoch-uuid="${this.oracle.tag_ids[0]}"]`).click();
    await this.page.getByRole('button',{name:'View tree',exact:true}).click();
    const editor=this.page.locator('.column-tree.is-edit-tree:visible');
    await editor.waitFor({state:'visible'});assert.equal(await editor.count(),1);
    // The fixed fixture has one two-epoch group; a joint split may display its
    // start time instead of the cell label. Never choose an arbitrary match.
    assert.equal(this.oracle.tag_ids.length,2);
    const group=editor.getByRole('button',{name:'Tag this group · 2 matching epochs',exact:true});
    await group.waitFor({state:'visible'});assert.equal(await group.count(),1);
    await group.click();
    const dialog=this.page.getByRole('dialog',{name:'Tag this group',exact:true});
    await dialog.waitFor({state:'visible'});
    // Plain cells offer a target choice; joint groups preview epochs on open.
    const epochChoice=dialog.getByRole('button',{name:'Tag matching epochs · 2 epochs',exact:true});
    if(await epochChoice.isVisible())await epochChoice.click();
    await dialog.getByRole('combobox',{name:'Tag 2 selected epochs',exact:true}).fill(this.tag);
    this.assertActive();
    await dialog.getByRole('button',{name:'Add selected tag',exact:true}).click();
    await dialog.waitFor({state:'hidden',timeout:this.budget(30000)});await Promise.all(this.pending);
    const observed=this.responses.filter(row=>row.request_id>firstRequest&&row.session_id===this.session&&!row.controller_read);
    const previews=observed.filter(row=>row.path==='/api/annotations/group-preview');
    const saves=observed.filter(row=>row.path==='/api/annotations/group'&&row.value?.format==='rieke-group-annotation-receipt');
    assert.equal(previews.length,1);assert.equal(saves.length,1);
    const [preview]=previews,[saved]=saves;
    assert.equal(preview.status,200);assert.equal(preview.value.count,2);assert.equal(preview.value.profile_uuid,this.profile);
    assert.equal(saved.status,200);assert.ok(saved.value.operation_uuid);
    assert.equal(saved.value.target_count,2);assert.equal(saved.value.profile_uuid,this.profile);assert.equal(saved.value.tag,this.tag);
    const verified=await this.verifyTags();
    await this.page.getByRole('button',{name:'Back to split tree',exact:true}).click();
    await this.page.getByRole('tree',{name:'Recording hierarchy',exact:true}).waitFor();
    return {...verified,operation_uuid:saved.value.operation_uuid,opaque_group_save_observed:true,actual_tree_editor:true};
  }
  async saveDownload(filename,format,click) {
    assert.ok(within(this.downloads,filename));await assert.rejects(fs.lstat(filename),{code:'ENOENT'});
    const owner=await rendererId(this.app,this.page),origin=new URL(this.page.url()).origin;
    assert.ok(Number.isInteger(owner)&&owner>0,'Download requires exact renderer identity');
    // Arm the destination before the Save & export action: production starts the
    // download immediately after its POST receipt, before a manual link exists.
    await this.app.evaluate(({session},{filename,owner,origin})=>{
      global.__organizationDownload=new Promise(resolve=>session.fromPartition('rieke-desktop').once('will-download',(event,item,contents)=>{
        let url;try{url=new URL(item.getURL());}catch {event.preventDefault();resolve({state:'unexpected-download'});return;}
        if(contents?.id!==owner||url.origin!==origin||url.search||url.hash||!/^\/api\/exports\/[a-f0-9-]{36}\/download$/i.test(url.pathname)) {
          event.preventDefault();resolve({state:'unexpected-download'});return;
        }
        item.setSavePath(filename);
        item.once('done',(_e,state)=>resolve({state,path:item.getSavePath(),url:item.getURL(),renderer_id:contents.id}));
      }));
    },{filename,owner,origin});
    const receipt=await click();
    assert.equal(receipt.format,format);assert.equal(receipt.epoch_count,63);
    for(const key of ['dataset_uuid','event_uuid'])assert.match(receipt[key]||'',/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i);
    assert.match(receipt.artifact_sha256||'',/^[a-f0-9]{64}$/);
    assert.equal(receipt.download_url,`/api/exports/${receipt.dataset_uuid}/download`);
    const result=await this.app.evaluate(()=>global.__organizationDownload,undefined,{timeout:this.budget(90000)});
    assert.equal(result.state,'completed');assert.equal(result.path,filename);assert.equal(result.renderer_id,owner);
    assert.equal(result.url,new URL(receipt.download_url,origin).href,'Download must belong to this POST receipt');
    const actual=await fileSha(filename);assert.equal(actual,receipt.artifact_sha256,'Downloaded bytes differ from saved export receipt');
    const stat=await fs.lstat(filename);assert.ok(stat.isFile()&&!stat.isSymbolicLink());
    return {sha256:actual,size:stat.size,dataset_uuid:receipt.dataset_uuid,event_uuid:receipt.event_uuid,
      epoch_count:receipt.epoch_count,automatic_download:true};
  }
  async exports() {
    const exports={};
    for(const [format,radio,filename] of [
      ['wheeler-sqlite',/Wheeler SQL database/,'recordings.sqlite'],
      ['matlab-mat',/MATLAB data \(\.mat\)/,'recordings.mat']]) {
      await this.page.getByRole('button',{name:'Export',exact:true}).first().click();
      const dialog=this.page.getByRole('dialog',{name:'Export protocol',exact:true});
      await dialog.getByRole('radio',{name:radio}).check();await dialog.getByRole('button',{name:'All protocol recordings',exact:true}).click();
      await dialog.getByRole('combobox',{name:'Export membership policy',exact:true}).selectOption('include_unreviewed');
      await dialog.getByRole('textbox',{name:'Export name',exact:true}).fill('Synthetic organization '+format);
      exports[format]=await this.saveDownload(path.join(this.downloads,filename),format,async()=>{
        const responsePromise=this.page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname===`/api/protocols/${this.protocol}/exports`,
          {timeout:this.budget(90000)});
        void responsePromise.catch(()=>{}); // A failed click still leaves this bounded observer; never retry the mutation.
        this.assertActive();
        await dialog.getByRole('button',{name:'Save & export 63 epochs',exact:true}).click();
        const response=await responsePromise;assert.equal(response.status(),201);
        const posted=response.request().postDataJSON();assert.equal(posted.format,format);assert.deepEqual(posted.filters,{});
        assert.equal(posted.review_policy,'include_unreviewed');assert.ok(posted.query_revision);
        return response.json();
      });
      await dialog.getByRole('button',{name:'Close protocol export',exact:true}).click();
    }
    this.exportHashes=exports;return {all_protocol_epochs:63,formats:exports};
  }
  async readback(name) {
    await this.recheckBindings();
    const output=path.join(this.args.output,name+'.json');
    await run(this.python,['-I','-B',path.join(ROOT,'tools/organization_e2e_readback.py'),
      '--oracle',this.oraclePath,'--sqlite',path.join(this.downloads,'recordings.sqlite'),
      '--mat',path.join(this.downloads,'recordings.mat'),'--project-root',this.projectPath,
      '--projects-root',this.projects,'--project-uuid',this.project,
      '--source-sha256',this.fixtureReceipt.h5_sha256,'--tag',this.tag,'--profile-uuid',this.profile,'--output',output],
      {env:this.env,timeout:this.budget(60000),maxBuffer:1024*1024});
    const result=JSON.parse(await fs.readFile(output,'utf8'));assert.equal(result.status,'passed');return result;
  }
  async quit() {
    assert.ok(this.process&&this.app);
    const exit=this.process.exitCode!==null?Promise.resolve(this.process.exitCode):new Promise(resolve=>this.process.once('exit',resolve));
    const quitDeadline=Date.now()+45000;
    const waitBounded=promise=>Promise.race([promise,delay(Math.max(1,quitDeadline-Date.now())).then(()=>{throw Error('Ordinary quit deadline; fixture retained');})]);
    if(!this.quitRequested) {
      this.quitRequested=true;this.app.markQuitRequested();
      let result, bridgeUnavailable=!this.page;
      if(this.page) {
        try {
          result=await waitBounded(this.page.evaluate(()=>
            typeof window.riekeDesktop?.quit==='function'?window.riekeDesktop.quit():{bridge_unavailable:true}));
          bridgeUnavailable=result?.bridge_unavailable===true;
        }catch(error) {
          if(!/Target.*closed|has been closed|Execution context was destroyed/.test(error.message))throw error;
          bridgeUnavailable=true;
        }
      }
      // A reported deferred quit must never be bypassed. Missing/destroyed
      // renderer IPC can use app.quit, which invokes the same orderly handler.
      if(result?.ready===false)throw Error('Ordinary quit deferred: '+(result.reason||'writer/recovery'));
      if(bridgeUnavailable&&this.process.exitCode===null) {
        try {await waitBounded(this.app.evaluate(({app})=>{app.quit();},undefined,{timeout:Math.max(1,quitDeadline-Date.now())}));}
        catch(error){if(!/Target.*closed|has been closed|Execution context was destroyed|Main context disconnected/.test(error.message))throw error;}
      }
      this.app.markQuitDelivered();
    }
    assert.equal(this.app.quitDelivered,true,'Ordinary Quit delivery unconfirmed; no mutation retry');
    const code=await waitBounded(exit);
    const instrumentation=await this.app.disconnect();
    assert.equal(instrumentation.instrumentation_sockets_closed,true);
    assert.equal(code,0);
    assert.ok(this.owner,'Ownership observation never established; quit occurred but cleanup unproven');
    const ownership=await this.owner.assertExited();
    const admission=await this.verifyAdmission(true);
    await assert.rejects(fs.lstat(path.join(this.userData,'desktop-service.json')),{code:'ENOENT'});
    if(this.project) {
      const native=JSON.parse(await fs.readFile(path.join(this.projectPath,'database/native-owner.json'),'utf8'));
      assert.equal(native.project_uuid,this.project);assert.equal(native.clean_shutdown,true);
      assert.equal(native.last_project_path,this.projectPath);
      await assert.rejects(fs.lstat(path.join(this.projectPath,'database/native-runtime.json')),{code:'ENOENT'});
      const servicesPath=path.join(this.userData,'backend/desktop-services.json');
      try {const services=JSON.parse(await fs.readFile(servicesPath,'utf8'));assert.deepEqual(services.services,[]);assert.deepEqual(services.database_operations,[]);}
      catch(error){if(error.code!=='ENOENT')throw error;}
    }
    // Provisional socket errors during the requested Quit cannot qualify until
    // every actual exit/ownership/admission/native check above has passed.
    this.app.assertQuitHealthy();
    const quitTransportErrors=this.app.evidence().provisional_quit_transport_errors;
    this.receipt.process_sessions||=[];this.receipt.process_sessions.push({session_id:this.session,records:this.owner.snapshot(),launcher:this.app.evidence(),exit_code:code});
    this.app=null;this.page=null;this.process=null;
    return {...ownership,...admission,exit_code:0,root_service_record_removed:true,quit_transport_errors:quitTransportErrors};
  }
  async reopen() {
    await this.launch();assert.notEqual(this.session,this.firstSession);
    // Normal startup can restore the project directly or show the launcher.
    // Rebind before inspecting either state; a retained hidden launcher cannot
    // qualify a click. Both routes still require the visible project identity.
    await this.poll(async()=>{
      await this.bindRenderer();
      // Restored inspection may hide the project rail. Expose it through the
      // visible control before requiring its current-project identity button.
      await showProjectSidebar(this.page);
      if(await this.page.getByRole('button',{name:`${this.projectName}, current project`,exact:true}).isVisible())return true;
      if(await this.page.getByRole('heading',{name:'Your projects',exact:true}).isVisible()) {
        await this.page.getByRole('button',{name:`Open ${this.projectName}, ${this.projectPath}`,exact:true}).click();
        return true;
      }
      return false;
    },{timeout:90000});
    await this.bindRenderer(this.projectName);
    assert.equal((await this.api('/api/projects')).current_project_uuid,this.project);
    await this.projectReady();
    await this.projectOwnership();
    await showProjectSidebar(this.page);
    await this.page.getByRole('button',{name:'Project overview',exact:true}).waitFor({timeout:this.budget(90000)});
    const profiles=await this.api('/api/annotation-profiles');assert.equal(profiles.selected_profile_uuid,this.profile);
    await this.verifyTags();const exports=(await this.api('/api/exports')).exports;assert.equal(exports.length,2);
    this.reopened=true;await this.openInspection();
    const reopened_epoch_page=await this.restoreReopenedEpochPage();
    await this.trace();await this.projectOwnership();return {same_project_uuid:true,new_session:true,tags_and_exports_persisted:true,trace_exact:true,reopened_epoch_page};
  }
  async projectOwnership() {
    const processes=await this.owner.capture();
    const services=JSON.parse(await fs.readFile(path.join(this.userData,'backend/desktop-services.json'),'utf8'));
    assert.equal(services.services.length,1);
    const record=services.services[0];
    assert.equal(record.project_uuid,this.project);assert.equal(record.project_path,this.projectPath);
    assert.equal(record.session_id,this.session);assert.equal(record.bound,true);
    assert.equal(record.source_commit,this.gate.candidate_commit);
    assert.ok(processes.some(row=>row.pid===record.pid&&row.created===record.created_at&&row.executable===record.executable));
    assert.ok(processes.some(row=>path.basename(row.executable)==='mysqld'),'Real owned native database process required');
    await this.owner.verifyNativeSocket(this.projectPath,this.project);
  }
  async main() {
    assert.equal(await fs.realpath(path.dirname(this.args.output)),path.dirname(this.args.output),'Canonical output parent required');
    let initialGate;
    try {initialGate=JSON.parse(await fs.readFile(this.args.gate,'utf8'));}catch {} // Preflight records a missing or invalid gate.
    const protectedRoots=[ROOT,this.args['candidate-bundle']];
    if(initialGate?.version===2&&typeof initialGate.candidate_source_root==='string'&&path.isAbsolute(initialGate.candidate_source_root))
      protectedRoots.push(initialGate.candidate_source_root);
    for(const root of protectedRoots) {
      const lexical=path.resolve(root);let physical;
      try {physical=await fs.realpath(lexical);}catch {} // Root validity belongs to recorded preflight.
      assert.ok(!within(lexical,this.args.output)&&(!physical||!within(physical,this.args.output)),
        'Evidence must remain outside source and package');
    }
    await fs.mkdir(this.args.output,{mode:0o700}); // exclusive; never overwrite a prior run
    this.deadline=Date.now()+600000;this.receipt.status='running';await this.write();
    // Cooperative expiry: never initiate quit concurrently with an unfinished UI
    // operation. Bounded locator/API calls unwind to step's failure handler.
    const interrupted=()=>{this.abort=true;this.receipt.failures.push({kind:'controller-interrupt',message:'No new work; ordinary quit only'});};
    for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.on(signal,interrupted);
    const watchdog=setTimeout(()=>{this.abort=true;},600000);
    const hard=setTimeout(()=>{
      this.abort=true;this.receipt.status='failed';
      this.receipt.failures.push({kind:'total-deadline',message:'Controller deadline; owned fixture retained, cleanup unproven'});
      this.receipt.failure_cleanup={status:'blocked',fixture_retained:this.root};
      void Promise.allSettled([this.write(),this.app?.disconnect()]).finally(()=>process.exit(1));
    },660000);
    try {
      for(const [name,fn] of [['preflight',()=>this.preflight()],['clone',()=>this.clone()],['launch',()=>this.launch()],
        ['project',()=>this.createProject()],['import',()=>this.importRecording()],['pages',()=>this.pages()],
        ['tree-selection',()=>this.treeSelection()],['trace',()=>this.trace()],['group-save',()=>this.groupSave()],
        ['export',()=>this.exports()],['readback',()=>this.readback('readback')],['first-quit',()=>this.quit()],
        ['reopen',()=>this.reopen()],['reopened-readback',()=>this.readback('reopened-readback')],['final-quit',()=>this.quit()],
        ['immutability',async()=>{await this.recheckBindings();assert.equal((await inventory(this.bundle)).sha256,this.initial.sha256);
          assert.equal((await inventory(this.frontDoor)).sha256,this.initial.sha256);
          assert.equal((await inventory(this.gate.candidate_bundle)).sha256,this.initial.sha256);
          assert.equal(await fileSha(this.input),this.fixtureReceipt.h5_sha256);assert.equal(await fileSha(this.managedSource),this.fixtureReceipt.h5_sha256);
          assert.deepEqual(this.receipt.failures,[]);return {bundle_and_sources_unchanged:true};}]])await this.step(name,fn);
      this.receipt.status='passed';await this.write();
    }catch(error){await this.finishFailure(error);process.exitCode=1;}
    finally {clearTimeout(watchdog);
      // Retained app OR timed-out no-signal helper handles may keep Node alive.
      // An unref cap permits idle exit yet still bounds those referenced handles.
      // Non-forwarding signal handlers remain until controller exit.
      hard.unref();
      try {await this.owner?.stopObservation();}
      catch(error){this.receipt.status='failed';this.receipt.failures.push({kind:'observer-stop',message:error.message});await this.write();process.exitCode=1;}
    }
  }
  async captureFailureDiagnostics({timeout=5000}={}) {
    assert.ok(Number.isFinite(timeout)&&timeout>0&&timeout<=5000,'Bounded failure diagnostic timeout required');
    const policy={screenshot_withheld:true,screenshot_policy:'Failure diagnostics collect sanitized DOM only'};
    if(!this.app||!this.page)return {status:'unavailable',reason:'No bound owned page',...policy};
    const end=Date.now()+timeout,controller=new AbortController(),domName='failure-visible-page.json';
    let timer,writeStarted=false;
    const remaining=()=>{assert.ok(!controller.signal.aborted&&Date.now()<end,'Failure diagnostic deadline');return Math.max(1,end-Date.now());};
    const operation=(async()=>{
      const captured=await this.app.captureFailurePage(this.page,{timeout:remaining()});
      remaining();
      const dom=Buffer.from(JSON.stringify(captured.dom,null,2)+'\n');
      writeStarted=true;
      await fs.writeFile(path.join(this.args.output,domName),dom,{flag:'wx',mode:0o600,signal:controller.signal});
      remaining();
      const digest=sha(dom);remaining();
      return {status:'captured',renderer_id:captured.renderer_id,dom:{path:domName,sha256:digest},...policy};
    })();
    try {
      return await Promise.race([operation,new Promise((_,reject)=>{
        timer=setTimeout(()=>{controller.abort();reject(Error('Failure diagnostic deadline'));},timeout);
      })]);
    }catch(error) {
      controller.abort();
      // Aborted writes may leave partial or late-completed bytes. Never hash or
      // qualify them, and never wait for them before the ordinary Quit attempt.
      return {status:'unavailable',message:safeMessage(error),...policy,
        ...(writeStarted?{unsealed_artifacts:[{path:domName,reason:'Diagnostic write did not complete within its bound'}]}:{})};
    }finally{clearTimeout(timer);}
  }
  async finishFailure(error) {
    if(this.finishing)return this.finishing;
    this.abort=true;
    this.finishing=(async()=>{
      this.receipt.status='failed';this.receipt.failures.push({kind:'workflow',message:error.message});await this.write();
      try {this.receipt.failure_diagnostics=await this.captureFailureDiagnostics();}
      catch(diagnostic) {this.receipt.failure_diagnostics={status:'unavailable',message:safeMessage(diagnostic)};}
      if(this.app) {
        try {this.receipt.failure_cleanup={status:'passed',evidence:await this.quit()};}
        catch(cleanup) {this.receipt.failure_cleanup={status:'failed',message:safeMessage(cleanup),fixture_retained:this.root};}
        if(this.app){this.receipt.launcher_failure=this.app.evidence();this.receipt.instrumentation_cleanup=await this.app.disconnect();}
      }
      try {await this.owner?.stopObservation();}
      catch(observation){this.receipt.failures.push({kind:'observer-stop',message:observation.message});}
      if(this.owner)this.receipt.last_owned_processes=this.owner.snapshot();
      await this.write();
    })();return this.finishing;
  }
}

if(require.main===module)new Acceptance(argumentsFrom(process.argv.slice(2))).main().catch(error=>{console.error(safeMessage(error));process.exitCode=1;});
module.exports={inventory,argumentsFrom,verifySourceBindings,verifyCandidateManifest,verifyManagedLibrary};

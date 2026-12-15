'use strict';
// Actual packaged UI/native correctness only. See ORGANIZATION-ACCEPTANCE.md.
// Loading this module is inert: Playwright/scientific execution starts in main.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {createHash,randomUUID} = require('node:crypto');
const {OwnedProcesses,within,run,databaseIdentityPolicy} = require('./organization-ownership.cjs');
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
const MASK='mask-json-roundtrip-v1';
const CHECKER='tools/organization_mask_readback.py';
const WRITER='writer-drain-v1';
const WRITER_FILES=['tools/organization_fault_controls.py','desktop/e2e/organization-writer-control.cjs'];
const WRITER_STEPS=STEPS.map(name=>name==='import'?'writer-drain-import':name);
const BARRIER='import-barrier-feasibility-v1';
const BARRIER_FILES=['tools/organization_import_barrier.py','desktop/e2e/organization-import-barrier.cjs',
  'desktop/e2e/organization-writer-control.cjs'];
const BARRIER_STEPS=STEPS.map(name=>name==='import'?'import-barrier-feasibility':name);
const RECOVERY='interrupted-import-recovery-v1';
const RECOVERY_FILES=[...BARRIER_FILES,'tools/organization_interrupted_recovery.py',
  'tools/organization_recovery_retirement.py','desktop/e2e/organization-recovery-control.cjs',
  'desktop/e2e/organization-recovery-readback.cjs'];
const RECOVERY_STEPS=[...STEPS.slice(0,4),'interrupted-import','first-quit','recovery-reopen',
  ...STEPS.slice(5,11),'verify-tags','final-quit','immutability'];
const BOUNDARY='live-complete-selection-frozen-browse-v1';
const BOUNDARY_SOURCE='desktop/e2e/organization-source-boundary.cjs';
const MASK_STEPS=[...STEPS.slice(0,9),'mask-roundtrip','mask-readback','first-quit',
  'mask-reopen','reopened-mask-readback','final-quit','immutability'];
const INCLUSION='inclusion-mask-export-v1';
const INCLUSION_RULE={schema_version:1,excluded_ordinals:[59,61],reviewed_ordinals:[0],
  formats:['wheeler-sqlite','matlab-mat'],source_epochs:63,included_epochs:61,samples_per_response:256,samples_per_format:15616};
const INCLUSION_STEPS=[...STEPS.slice(0,9),'inclusion-mask-state','mask-readback','included-export','included-readback',
  'first-quit','inclusion-reopen','reopened-mask-readback','reopened-included-readback','final-quit','immutability'];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fileSha = async name => sha(await fs.readFile(name));
const delay = ms => new Promise(resolve=>setTimeout(resolve,ms));

function gateVersion(gate) {
  assert.equal(gate.format,'disco-organization-execution-gate');
  assert.ok([1,2,3,4,5,6,7,8].includes(gate.version),'Unsupported organization execution gate version');
  if(gate.version===3) {
    assert.equal(gate.scenario,MASK,'Explicit mask gate required');
    assert.deepEqual(gate.control_authority,['ordinary-ui-mask-roundtrip']);
  }
  if(gate.version===4) {
    assert.equal(gate.scenario,WRITER,'Explicit writer-drain gate required');
    assert.deepEqual(gate.control_authority,['owned-recording-flock','strict-root-drain-once']);
  }
  if(gate.version===5)require('./organization-source-boundary.cjs').gateFields(gate);
  if(gate.version===6) {
    assert.equal(gate.scenario,INCLUSION);
    assert.deepEqual(gate.control_authority,['ordinary-ui-mask-roundtrip','ordinary-ui-included-export']);
    assert.deepEqual(gate.inclusion_export,INCLUSION_RULE,'Only the fixed included-export rule is admitted');
  }
  if(gate.version===8) {
    assert.equal(gate.scenario,RECOVERY);
    assert.deepEqual(gate.control_authority,["owned-import-advisory-lock","scoped-import-wait-observation","single-owned-project-monitor-sigterm","recovery-health-and-drain","owned-native-database-retirement"]);
  }
  if(gate.version===7) {
    assert.equal(gate.scenario,BARRIER,'Explicit import barrier gate required');
    assert.deepEqual(gate.control_authority,['owned-import-advisory-lock','scoped-import-wait-observation']);
  }
}
async function verifyRecoveryInputs(gate) {
  const pair=gate.recovery_prerequisites;
  assert.ok(Array.isArray(pair)&&pair.length===2);
  const expected=['957320f718ee4130216f08f5c2b817cb1138567f91af06337e58e4f3b181016a',
    '32292860658b7451c1c5a9e1f57b41d882a7be6f2fc46a230267124ec45db43b'];
  const pins=gate.recovery_files, ordered=Object.keys(pins).sort().map(k=>[k,pins[k]]);
  assert.equal(sha(JSON.stringify(Object.fromEntries(ordered))),'3610bf9ec14ef9d9e37ea8bb8b060d506807e9dfa1ef4a0003c07ca423a7c88c');
  for(const [relative,hash] of ordered) {
    const filename=path.join(gate.candidate_bundle,'Contents/Resources/runtime',relative);
    await regularFile(filename,gate.candidate_bundle);
    assert.equal(await fileSha(filename),hash);
  }
  for(const [index,ref] of pair.entries()) {
    assert.deepEqual(Object.keys(ref).sort(),['path','sha256']);assert.equal(ref.sha256,expected[index]);
    await regularFile(ref.path);
    const bytes=await fs.readFile(ref.path);assert.equal(sha(bytes),ref.sha256);
    const receipt=JSON.parse(bytes);
    assert.equal(receipt.status,'passed');assert.deepEqual(receipt.failures,[]);
    for(const key of ['candidate_commit','bundle_inventory_sha256','fixture_receipt_sha256'])
      assert.equal(receipt[key],gate[key]);
    assert.equal(receipt.execution_gate_version,7);assert.equal(receipt.scenario,BARRIER);
    assert.equal(receipt.harness_commit,'7bf31f285c4d81622efea5963c72aa4e271aee5d');
    assert.deepEqual(receipt.checks.map(row=>row.name),BARRIER_STEPS);
    assert.ok(receipt.checks.every(row=>row.status==='passed'));
  }
  return pair;
}
async function verifyMaskPair(gate) {
  assert.equal(gate.version,6);gateVersion(gate);
  const pair=gate.evidence?.mask_roundtrip_pair;assert.ok(Array.isArray(pair)&&pair.length===2,'Two complete A runs required');
  const identities=[],sessions=new Set(),harnesses=new Set();
  for(const evidence of pair) {
    assert.deepEqual(Object.keys(evidence).sort(),['path','sha256']);
    await regularFile(evidence.path);assert.ok((await fs.stat(evidence.path)).size<=2*1024*1024);
    const bytes=await fs.readFile(evidence.path);
    assert.equal(sha(bytes),evidence.sha256);
    const value=JSON.parse(bytes);
    assert.equal(value.execution_gate_version,3);assert.match(value.harness_commit,/^[a-f0-9]{40}$/);
    harnesses.add(value.harness_commit);
    assert.equal(value.format,'disco-organization-mask-roundtrip');assert.equal(value.version,1);
    assert.equal(value.scenario,MASK);assert.equal(value.status,'passed');assert.deepEqual(value.failures,[]);
    assert.equal(value.candidate_commit,gate.candidate_commit);assert.equal(value.bundle_inventory_sha256,gate.bundle_inventory_sha256);
    assert.equal(value.fixture_receipt_sha256,gate.fixture_receipt_sha256);
    assert.deepEqual(value.checks.map(row=>row.name),MASK_STEPS);assert.ok(value.checks.every(row=>row.status==='passed'));
    const check=name=>value.checks.find(row=>row.name===name).evidence;
    for(const [name,phase] of [['mask-readback','first'],['reopened-mask-readback','reopened']]){
      const read=check(name);
      assert.equal(read.scenario,MASK);assert.equal(read.status,'passed');assert.equal(read.phase,phase);
      assert.equal(read.project_uuid,check('project').project_uuid);assert.equal(read.epochs,63);assert.equal(read.included,61);
    }
    assert.equal(check('mask-reopen').new_session,true);
    for(const name of ['first-quit','final-quit']) {
      const quit=check(name);assert.equal(quit.exit_code,0);assert.equal(quit.root_service_record_removed,true);
      assert.equal(quit.pid_creation_time_verified,true);assert.equal(quit.actual_child_preferences_verified,true);
      assert.equal(quit.runtime_admission_retired,true);
    }
    assert.ok(Array.isArray(value.process_sessions)&&value.process_sessions.length===2);
    assert.ok(value.process_sessions.every(row=>row.exit_code===0));
    for(const row of value.process_sessions){
      assert.ok(typeof row.session_id==='string'&&row.session_id);
      sessions.add(row.session_id);
    }
    assert.equal(value.process_sessions[0].session_id,check('launch').session_id);
    identities.push([value.fixture_root,check('project').project_uuid,check('launch').session_id]);
  }
  assert.equal(sessions.size,4,'Four distinct A sessions required');
  assert.equal(harnesses.size,1,'Matched A harness required');
  for(let index=0;index<3;index++)assert.ok(identities[0][index]&&identities[1][index]&&identities[0][index]!==identities[1][index],'A runs must have fresh owned identities');
  return pair.map(row=>({...row}));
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
async function verifyManagedLibrary({projectsRoot,projectPath,projectUuid,sourceSha256,storage,companionSourceSha256}) {
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  assert.match(projectUuid||'',uuid,'Exact project UUID required');
  assert.match(sourceSha256||'',/^[0-9a-f]{64}$/,'Exact source hash required');
  const expectedHashes=[sourceSha256];
  if(companionSourceSha256!==undefined) {
    assert.match(companionSourceSha256||'',/^[0-9a-f]{64}$/,'Exact companion source hash required');
    assert.notEqual(companionSourceSha256,sourceSha256,'Two distinct sealed sources required');
    expectedHashes.push(companionSourceSha256);
  }
  await canonicalDirectory(projectsRoot,'Owned projects root');
  await canonicalDirectory(projectPath,'Owned project');
  assert.equal(path.dirname(projectPath),projectsRoot,'Project must be an immediate owned child');
  const library=path.join(projectsRoot,'recordings'),directory=path.join(library,sourceSha256);
  const source=path.join(directory,companionSourceSha256===undefined?'synthetic.h5':'synthetic-task05-b.h5');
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
  assert.deepEqual(Object.keys(registry.recordings||{}).sort(),expectedHashes.sort(),'Only the exact sealed recording set may be registered');
  for(const hash of expectedHashes) {
    const basename=companionSourceSha256!==undefined&&hash===sourceSha256?'synthetic-task05-b.h5':'synthetic.h5';
    const entry=registry.recordings[hash],retained=path.join(library,hash,basename);
    assert.equal(entry.path,`recordings/${hash}/${basename}`);
    assert.equal(entry.owner_kind,'library');assert.equal(entry.owner_library_uuid,marker.library_uuid);
    assert.deepEqual(entry.consumers,[{project_uuid:projectUuid,project_directory:path.basename(projectPath)}],
      'Library consumer must identify exactly the owned project');
    await canonicalDirectory(path.dirname(retained),'Owned checksum directory');
    await regularFile(retained,library);
    assert.equal((await fs.stat(retained)).nlink,1,'Synthetic source must not be hard-linked');
    assert.equal(await fileSha(retained),hash,'Managed source differs from sealed input');
  }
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
  const reviewedFiles=gate.version>=2?[...SOURCE_FILES,...RUNTIME_FILES]:SOURCE_FILES;
  if([3,6].includes(gate.version))reviewedFiles.push(CHECKER);
  if(gate.version===4)reviewedFiles.push(...WRITER_FILES);
  if(gate.version===5)reviewedFiles.push(BOUNDARY_SOURCE);
  if(gate.version===8)reviewedFiles.push(...RECOVERY_FILES);
  if(gate.version===7)reviewedFiles.push(...BARRIER_FILES);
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
    if(gate.version>=2)await regularFile(filename,harnessRoot);
    assert.equal(await fileSha(filename),gate.harness_files[relative],gate.version>=2?`Harness hash differs: ${relative}`:undefined);
    if(gate.version>=2&&RUNTIME_FILES.includes(relative)) {
      const candidateFile=path.join(gate.candidate_source_root,relative);
      await regularFile(candidateFile,gate.candidate_source_root);
      assert.equal(await fileSha(candidateFile),gate.harness_files[relative],`Runtime preparation differs from packaged source: ${relative}`);
    }
  }
  return {harness_commit:gate.version>=2?gate.harness_commit:gate.candidate_commit,
    candidate_commit:gate.candidate_commit,harness_source_root:harnessRoot,
    candidate_source_root:gate.version>=2?gate.candidate_source_root:harnessRoot};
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
    if(argv[i]==='--scenario') {
      assert.ok(!values.scenario&&[MASK,WRITER,BOUNDARY,INCLUSION,BARRIER,RECOVERY].includes(argv[i+1]),'One supported explicit scenario is required');
      values.scenario=argv[i+1];continue;
    }
    assert.ok(argv[i]?.startsWith('--')&&allowed.has(key)&&argv[i+1]&&!values[key], 'Explicit unique path arguments required');
    assert.ok(path.isAbsolute(argv[i+1]),'Use absolute paths'); values[key]=argv[i+1];
  }
  for(const key of allowed) assert.ok(values[key],`Missing --${key}`);
  return values;
}

// Runs inside the owned Electron main context. Never use the baseline export matcher.
function armMaskDownload({session},{owner,url,filename}) {
  global.__organizationMask=new Promise(resolve=>session.fromPartition('rieke-desktop').once('will-download',(event,item,contents)=>{
    if(contents?.id!==owner||item.getURL()!==url) {
      event.preventDefault();resolve({state:'unexpected-download'});return;
    }
    item.setSavePath(filename);
    item.once('done',(_event,state)=>resolve({state,path:item.getSavePath(),url:item.getURL(),owner:contents.id}));
  }));
}

function canonicalMask(value) {
  assert.equal(value.epochs.length,63);
  return {...value,epochs:[...value.epochs].sort((a,b)=>a.epoch_uuid.localeCompare(b.epoch_uuid))};
}

function negativeMasks(expected) {
  const foreign='00000000-0000-4000-8000-000000000000';
  const change=fn=>{const copy=structuredClone(expected);fn(copy);return JSON.stringify(copy);};
  const membership='Mask must match exactly the current query membership; no partial import was applied';
  return [
    ['truncated',JSON.stringify(expected).slice(0,-1),'The selected file is not valid JSON. Choose a Recording Selection Mask v1 file.',true],
    ['protocol',change(x=>x.protocol_uuid=foreign),'This mask belongs to a different protocol. Open that protocol before importing it.',true],
    ['foreign',change(x=>x.epochs[0].epoch_uuid=foreign),membership],
    ['missing',change(x=>x.epochs.pop()),membership],
    ['duplicate',change(x=>x.epochs[1].epoch_uuid=x.epochs[0].epoch_uuid),'Mask has a noncanonical or duplicate epoch UUID'],
    ['boolean',change(x=>x.epochs[0].included=1),'Mask epochs require exactly epoch_uuid and a Boolean included value'],
    ['source',change(x=>x.source_revisions=['0'.repeat(64)]),'Mask source revisions differ from the current main database query']
  ];
}

const failedBindings=new WeakMap();
class Acceptance {
  constructor(args) {
    this.args=args; this.page=null; this.app=null; this.process=null; this.owner=null;
    this.abort=false; this.responses=[]; this.pending=[]; this.quitRequested=false;
    this.controllerReads=new Set();this.requestSequence=0;this.observedPages=new WeakSet();
    this.maskRequestStates=new Map();this.maskReadWaiters=new Set();this.observerOwners=new WeakMap();
    this.observerOwnerSequence=0;this.observationOrder=0;this.maskFenceSequence=0;this.maskObservationLabel='startup';
    this.receipt={format:'disco-organization-acceptance',version:1,status:'unrun',
      started_at:new Date().toISOString(),checks:STEPS.map(name=>({name,status:'unrun'})),
      failures:[],limits:['Synthetic correctness only; no performance or release qualification.',
      'Only owned native project-folder chooser return is substituted; no HTTP or scientific mocks.',
      'No paused legacy/Ovation/newH5port/nativeexport experiment.']};
    if(args.scenario===MASK||args.scenario===INCLUSION) {
      this.mask=true;this.maskWrites=[];
      this.inclusion=args.scenario===INCLUSION;
      Object.assign(this.receipt,{format:this.inclusion?'disco-organization-inclusion-export':'disco-organization-mask-roundtrip',scenario:args.scenario,
        checks:(this.inclusion?INCLUSION_STEPS:MASK_STEPS).map(name=>({name,status:'unrun'}))});
    } else if(args.scenario===WRITER) {
      this.writer=true;
      Object.assign(this.receipt,{format:'disco-organization-writer-drain',scenario:WRITER,
        checks:WRITER_STEPS.map(name=>({name,status:'unrun'}))});
    } else if(args.scenario===RECOVERY) {
      this.recovery=true;
      Object.assign(this.receipt,{format:'disco-organization-interrupted-recovery',scenario:RECOVERY,
        checks:RECOVERY_STEPS.map(name=>({name,status:'unrun'}))});
    } else if(args.scenario===BARRIER) {
      this.barrier=true;
      Object.assign(this.receipt,{format:'disco-organization-import-barrier-feasibility',scenario:BARRIER,
        checks:BARRIER_STEPS.map(name=>({name,status:'unrun'}))});
    } else if(args.scenario!==undefined) {
      assert.equal(args.scenario,BOUNDARY);
      const {SourceBoundary,STEPS:boundarySteps}=require('./organization-source-boundary.cjs');
      this.boundary=new SourceBoundary(this,{verifyManagedLibrary});
      Object.assign(this.receipt,{format:'disco-organization-source-boundary',scenario:BOUNDARY,
        checks:boundarySteps.map(name=>({name,status:'unrun'}))});
      this.receipt.limits.push('Positive native browse/complete-selection/frozen reads only; no induced stale or partial-response fault coverage.');
    }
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
    if(this.inclusion)assert.deepEqual(await verifyMaskPair(this.gate),this.receipt.mask_prerequisites);
    assert.equal(await fileSha(this.args.gate),this.receipt.gate_sha256);
    assert.equal(await fileSha(path.join(this.args['fixture-directory'],'fixture-receipt.json')),this.receipt.fixture_receipt_sha256);
    assert.equal(await fileSha(this.oraclePath),this.fixtureReceipt.oracle_sha256);
    await this.recheckSources();
    const manifest=JSON.parse(await fs.readFile(path.join(this.gate.candidate_bundle,'Contents/Resources/runtime/runtime-manifest.json'),'utf8'));
    verifyCandidateManifest(this.gate,manifest);
    if(this.writer)assert.deepEqual(await this.writerModule.verifySourceRuntime(this.gate.writer_control.source_runtime,
      [this.gate.candidate_bundle,...(this.root?[this.root]:[])]),this.receipt.writer_source_runtime);
    if(this.barrier||this.recovery){
      if(this.recovery)assert.deepEqual(await verifyRecoveryInputs(this.gate),this.receipt.recovery_prerequisites);
      assert.deepEqual(await this.barrierModule.verifyPolicy(this.gate.import_barrier,
        [this.gate.candidate_bundle,...(this.root?[this.root]:[])]),this.receipt.barrier_source_runtime);
      assert.deepEqual(await this.barrierModule.verifyPrerequisites(this.gate),this.receipt.barrier_prerequisites);
    }
    if(this.boundary)await this.boundary.fixture();
  }
  async recheckSources() {
    return verifySourceBindings(this.gate,ROOT,{timeout:this.budget(10000)});
  }
  async step(name,fn) {
    if(this.mask)this.maskObservationLabel=name;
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
    assert.equal(gate.version===6,!!this.inclusion,'Selector and v6 gate must agree');
    gateVersion(gate);
    assert.equal(gate.version===3,!!this.mask&&!this.inclusion,'Selector and v3 gate must agree');
    assert.equal(gate.version===4,!!this.writer,'Selector and v4 gate must agree');
    assert.equal(gate.version===8,!!this.recovery,'Selector and v8 gate must agree');
    assert.equal(gate.version===7,!!this.barrier,'Selector and v7 gate must agree');
    assert.equal(gate.version===5,!!this.boundary,'Selector and v5 gate must agree');
    if(gate.version>=2)await regularFile(this.args.gate);
    await this.verifyLauncherDependencies();
    assert.equal(gate.parent_review,'approved'); assert.equal(gate.status,'passed');
    assert.ok(gate.quiet_window_reference&&Date.parse(gate.valid_until)>Date.now(),'Current reviewed quiet window required');
    if(this.inclusion)this.receipt.mask_prerequisites=await verifyMaskPair(gate);
    assert.equal(gate.candidate_bundle,await fs.realpath(this.args['candidate-bundle']));
    const sources=await verifySourceBindings(gate);
    for(const name of ['mapped_checks','source_closure','assembled_closure','native_audit','relocated_imports']) {
      const evidence=gate.evidence[name]; assert.equal(evidence.status,'passed'); assert.equal(evidence.candidate_commit,gate.candidate_commit);
      if(gate.version>=2)await regularFile(evidence.path);
      assert.equal(await fileSha(evidence.path),evidence.sha256,`Evidence changed: ${name}`);
    }
    this.initial=await inventory(gate.candidate_bundle); assert.equal(this.initial.sha256,gate.bundle_inventory_sha256);
    if(this.inclusion)assert.ok(await databaseIdentityPolicy(gate,gate.candidate_bundle,this.receipt.mask_prerequisites),
      'Included export requires the sealed candidate before cloning');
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
    if(this.boundary)this.receipt.fixture_pair=await this.boundary.fixture();
    assert.equal(gate.local_author,'select-existing-default');
    assert.deepEqual(gate.extra_environment_keys,[],'No inherited app credentials or custom environment');
    Object.assign(this.receipt,sources); this.receipt.execution_gate_version=gate.version;
    this.receipt.gate_sha256=await fileSha(this.args.gate);
    this.receipt.bundle_inventory_sha256=this.initial.sha256; this.receipt.fixture_receipt_sha256=gate.fixture_receipt_sha256;
    if(this.writer) {
      assert.deepEqual(Object.keys(gate.writer_control||{}).sort(),['source_runtime','source_sha256']);
      assert.equal(gate.writer_control.source_sha256,this.fixtureReceipt.h5_sha256);
      this.writerModule=require('./organization-writer-control.cjs');
      this.receipt.writer_source_runtime=await this.writerModule.verifySourceRuntime(
        gate.writer_control.source_runtime,[gate.candidate_bundle]);
      assert.ok(await databaseIdentityPolicy(gate,gate.candidate_bundle,undefined,this.receipt.writer_source_runtime),
        'Writer control requires the sealed managed candidate');
    }
    if(this.barrier||this.recovery) {
      this.barrierModule=require('./organization-import-barrier.cjs');
      assert.equal(gate.import_barrier.source_sha256,this.fixtureReceipt.h5_sha256);
      this.receipt.barrier_source_runtime=await this.barrierModule.verifyPolicy(gate.import_barrier,[gate.candidate_bundle]);
      if(this.recovery)this.receipt.recovery_prerequisites=await verifyRecoveryInputs(gate);
      this.receipt.barrier_prerequisites=await this.barrierModule.verifyPrerequisites(gate);
      assert.ok(await databaseIdentityPolicy(gate,gate.candidate_bundle,undefined,this.receipt.barrier_source_runtime),
        'Import barrier requires the sealed managed candidate');
    }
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
    if(this.gate.version>=2)await this.prepareRuntime();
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
    const databaseIdentity=this.runtimeStore?await databaseIdentityPolicy(this.gate,this.bundle,this.receipt.mask_prerequisites,
      (this.barrier||this.recovery)?this.receipt.barrier_source_runtime:this.receipt.writer_source_runtime):null;
    if(this.barrier||this.recovery)assert.ok(databaseIdentity,'Import barrier requires the sealed managed candidate');
    if(this.writer)assert.ok(databaseIdentity,'Writer control requires the sealed managed candidate');
    if(this.inclusion)assert.ok(databaseIdentity,'Included export requires the sealed managed candidate');
    this.owner=new OwnedProcesses({python:this.python,bundle:this.bundle,home:this.home,preferences:this.preferences,userData:this.userData,env:this.env,
      databaseIdentity,
      maintenance:this.runtimeStore?{runtime_store_sha256:this.gate.harness_files['desktop/runtime-store.py']}:null});
    this.app=new OwnedApplication({bundle:this.bundle,userData:this.userData,env:this.env,owner:this.owner,budget:cap=>this.budget(cap),preparedRuntime,generation:this.generation?.id});
    this.quitRequested=false;
    try {await this.app.start();}finally{this.process=this.app.process();}
    // Bind the new service before restored renderers can issue observed reads.
    // Captured initiation identities are never relabeled after attachment.
    if(this.mask||this.boundary||this.recovery)await this.bindLaunchSession();
    const baselineReopen=(this.gate.version===2||(this.writer&&this.gate.version===4)||(this.barrier&&this.gate.version===7))&&
      !!this.firstSession&&!this.mask&&!this.boundary;
    if(baselineReopen)await this.bindRenderer(undefined,true);
    else await this.bindRenderer();
    await this.owner.capture();
    const actual=await this.app.evaluate(({app})=>({packaged:app.isPackaged,name:app.getName(),version:app.getVersion(),
      appPath:app.getAppPath(),home:process.env.HOME,userData:app.getPath('userData'),preferences:process.env.RIEKE_PREFERENCES_DIR,
      electron:process.versions.electron}));
    assert.equal(actual.packaged,true); assert.equal(actual.name,'DISCO'); assert.equal(actual.version,this.manifest.application_version);
    assert.equal(actual.home,this.home); assert.equal(actual.userData,this.userData); assert.equal(actual.preferences,this.preferences);
    assert.ok(within(this.bundle,actual.appPath)); assert.equal(actual.electron,'44.9.2');
    if(!this.firstSession)await this.page.getByRole('heading',{name:'Your projects',exact:true}).waitFor({timeout:this.budget(90000)});
    assert.match(this.page.url(),/^http:\/\/127\.0\.0\.1:\d+/);
    if(!this.mask&&!this.boundary&&!this.recovery&&!baselineReopen)await this.bindLaunchSession();
    await this.screenshot('launcher-'+(this.firstSession?'reopen':'first'));
    return {packaged:true,version:actual.version,session_id:this.session,isolation_verified:true,...await this.verifyAdmission()};
  }
  async bindLaunchSession() {
    const filename=path.join(this.userData,'desktop-service.json');
    const requireOwnedService=!!(this.mask||this.boundary||this.recovery);
    const end=requireOwnedService?Date.now()+this.budget(45000):null;
    const remaining=()=>{assert.ok(Date.now()<end,'Owned service binding deadline');return end-Date.now();};
    const read=async signal=>{
      try{
        if(requireOwnedService)await regularFile(filename,this.userData);
        if(signal?.aborted)return false;
        const bytes=await fs.readFile(filename,signal?{signal}:undefined);
        if(this.recovery&&this.pendingFaultExit&&sha(bytes)===this.pendingFaultExit.registry_sha256)return false;
        return JSON.parse(bytes.toString('utf8'));
      }
      catch(error){if(requireOwnedService&&error.code==='ENOENT')return false;throw error;}
    };
    const service=requireOwnedService?await this.poll(read,{timeout:remaining()}):await read();
    assert.ok(within(this.bundle,service.executable));assert.ok(service.session_id);
    if(requireOwnedService) {
      assert.match(service.session_id,/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
      assert.notEqual(service.session_id,this.firstSession,'Reopen must bind a new service session before observation');
      assert.deepEqual(Object.keys(service).sort(),['application_version','entry','executable','pid','port','session_id','source_commit']);
      assert.equal(service.source_commit,this.gate.candidate_commit);assert.equal(service.source_commit,this.manifest.source_commit);
      assert.equal(service.application_version,this.manifest.application_version);
      const runtime=path.join(this.bundle,'Contents/Resources/runtime');
      assert.equal(service.executable,await fs.realpath(path.join(runtime,'python/bin/python3.11')));
      assert.equal(service.entry,await fs.realpath(path.join(runtime,'application/python/workspace_desktop.py')));
      assert.ok(Number.isInteger(service.pid)&&service.pid>0&&Number.isInteger(service.port)&&service.port>0&&service.port<65536);
      const rootPid=this.owner.rootPid,rootCreated=this.owner.rootCreated,rootExe=await fs.realpath(path.join(this.bundle,'Contents/MacOS/Disco'));
      assert.equal(rootPid,this.process.pid);assert.equal(rootCreated,this.app.rootCreated);
      const identity=rows=>{
        const roots=rows.filter(row=>row.pid===rootPid),backends=rows.filter(row=>row.pid===service.pid);
        assert.equal(roots.length,1);assert.equal(backends.length,1);
        assert.equal(roots[0].created,rootCreated);assert.equal(roots[0].executable,rootExe);assert.equal(roots[0].ppid,process.pid);
        const backend=backends[0];assert.equal(backend.ppid,rootPid);assert.equal(backend.executable,service.executable);
        assert.ok(Number.isFinite(backend.created)&&backend.created>0);return backend;
      };
      let birth;
      const capture=async()=>{
        try{return await this.owner.capture();}
        catch(error){
          // Only remember an already verified initial service on capture
          // failure. Contradictory records, later sessions and successful
          // launches never enter this teardown path.
          if(this.boundary&&this.gate.version===5&&this.runtimeStore&&this.owner.databaseIdentity&&
              !this.page&&!this.firstSession&&!this.session&&!this.project&&service.application_version==='0.2.17'&&
              service.source_commit==='bb69c7ecc26a7db78d6192bedef2009fa41c051d'&&
              this.gate.bundle_inventory_sha256==='216c1b01f2d79ed7adec7642cbf7979707ca3c67c6eb4918948b50e3273a5a4d'){
            try{
              const backend=identity(this.owner.snapshot());
              if(birth===undefined||birth===backend.created)
                failedBindings.set(this,{app:this.app,browser:this.app.browser,owner:this.owner,service,
                  observer:this.owner.observationSession,rootPid,rootCreated,backendCreated:backend.created,read});
            }catch{/* Missing prior inventory cannot justify waiting. */}
          }
          throw error;
        }
      };
      const backend=await this.poll(async()=>{
        remaining();
        const before=identity(await capture());
        remaining();
        if(birth===undefined)birth=before.created;else assert.equal(before.created,birth,'Root backend PID identity changed');
        assert.deepEqual(await read(),service,'Root service record changed during binding');
        const after=identity(await capture());assert.equal(after.created,birth,'Root backend PID identity changed');
        remaining();
        const listeners=after.listeners.filter(row=>row.port===service.port);
        assert.ok(listeners.every(row=>['127.0.0.1','::1'].includes(row.host)),'Root service listener is not loopback');
        return listeners.length&&after.ports.includes(service.port)?after:false;
      },{timeout:remaining()});
      const receiptKey=this.recovery?'recovery_service_bindings':this.mask?'mask_service_bindings':'boundary_service_bindings';
      this.receipt[receiptKey]||=[];
      this.receipt[receiptKey].push({session_id:service.session_id,pid:service.pid,created:backend.created,
        root_pid:rootPid,root_created:rootCreated,source_commit:service.source_commit,application_version:service.application_version,
        port:service.port,owned_loopback_listener:true});
    }
    this.session=service.session_id;this.checkMaskReadOwners();
  }
  observePage(page) {
    if(this.observedPages.has(page))return;
    this.observedPages.add(page);
    this.boundary?.observePage(page);
    this.observerOwners.set(page,++this.observerOwnerSequence);
    const requests=new WeakMap();
    page.on('pageerror',error=>this.receipt.failures.push({kind:'pageerror',message:error.message}));
    page.on('crash',()=>this.receipt.failures.push({kind:'renderer-crash'}));
    page.on('request',request=>{
      const url=new URL(request.url());
      if(this.reopenTraces?.page===page&&request.isNavigationRequest())this.reopenTraces.documentRequest=true;
      this.observeMask(page,request,url,requests);
      this.observeInclusion(page,request,url,requests);
      if(this.recovery&&request.method()==='POST'&&/^\/api\/jobs\/[^/]+\/acknowledge$/.test(url.pathname))
        this.receipt.failures.push({kind:'forbidden-recovery-acknowledgement'});
      if(this.recovery&&this.barrierImportAttempted&&this.session===this.firstSession&&
          url.pathname.startsWith('/api/')&&!['GET','HEAD','OPTIONS'].includes(request.method())&&
          !(request.method()==='POST'&&url.pathname==='/api/imports'))
        this.recoveryScans.observe(page,request,url);
      this.observeWriter(page,request,url,requests);
      if(request.method()==='POST'&&url.pathname==='/api/annotation-profiles')this.receipt.failures.push({kind:'forbidden-profile-create'});
      if(this.boundary)return; // v5 independently decodes its exact prepared binary trace.
      if(url.pathname==='/api/tree-pages'||url.pathname==='/api/annotations/group'||url.pathname.startsWith('/api/annotations/group-')||url.pathname.endsWith('/trace')) {
        requests.set(request,{path:url.pathname,url:request.url(),session_id:this.session,request_id:++this.requestSequence,
          controller_read:this.controllerReads.has(url.pathname+url.search)});
      }
      const row=requests.get(request);
      if(row) {
        Object.assign(row,{observer_page:page,owner_token:this.observerOwners.get(page),method:request.method(),
          resource_type:request.resourceType?.()||'unknown',navigation:request.isNavigationRequest?.()===true,
          initiated_order:++this.observationOrder,action_label:this.maskObservationLabel,action_sequence:this.maskFenceSequence,
          mask_lifecycle:this.mask===true});
        if(this.reopenTraces&&row.path.endsWith('/trace')&&!row.controller_read){
          // The mask observer retains its own terminal events, order and labels.
          if(row.mask_lifecycle)row.mask_reopen_trace=true;
          else{
            row.reopen_trace=true;row.action_label=this.reopenTraces.action;
            row.action_sequence=this.receipt.reopen_trace_fences.length;
          }
          this.reopenTraces.rows.push(row);
        }
        if(row.mask_lifecycle) {
          if(this.maskRequestStates.size>=2048) {
            this.observedReadFailure(row,'request-bound',Error('Observation bound'));return;
          }
          this.maskRequestStates.set(row.request_id,{row,finished:false,body_settled:false,failed:false,failures:new Set()});
          this.checkMaskReadOwners();this.notifyMaskReads();
        }
      }
    });
    page.on('response',response=>{
      const provenance=requests.get(response.request());
      // A response can arrive after observation attaches or an action starts.
      // Only its own captured initiation proves session, origin and freshness.
      if(!provenance)return;
      this.checkMaskReadOwners();
      const state=this.maskRequestStates.get(provenance.request_id);
      if(provenance.reopen_trace&&provenance.response_order)this.observedReadFailure(provenance,'duplicate-response');
      if(state?.response_order)this.observedReadFailure(provenance,'duplicate-response',Error('Duplicate response'));
      Object.assign(provenance,{status:response.status(),response_order:++this.observationOrder});
      if(state)state.response_order=provenance.response_order;
      const body=(async()=>{
        if(!provenance.mask_lifecycle&&!provenance.writer_page)return response.json();
        const bytes=await response.body();
        assert.ok(bytes.length<=2*1024*1024,'Mask observation exceeds the evidence bound');
        return JSON.parse(bytes);
      })();
      const pending=body.then(value=>{
        this.checkMaskReadOwners();
        if(state)state.body_settled=true;
        provenance.body_settled_order=++this.observationOrder;
        if(provenance.reopen_trace||provenance.mask_reopen_trace){
          this.verifyReopenTrace(provenance,value);
          provenance.trace_verified=true;
        }
        this.responses.push({...provenance,value});
      }).catch(error=>{
        if(state)state.body_settled=true;
        provenance.body_settled_order=++this.observationOrder;
        this.observedReadFailure(provenance,'body-read',error);
      }).finally(()=>{this.checkMaskReadOwners();this.notifyMaskReads();});
      this.pending.push(pending);
    });
    page.on('requestfinished',request=>{
      const row=requests.get(request),state=row?.mask_lifecycle&&this.maskRequestStates.get(row.request_id);
      if(row?.reopen_trace){
        if(row.terminal)this.observedReadFailure(row,'duplicate-terminal');
        else {row.terminal='finished';row.finished_order=++this.observationOrder;}
      }
      if(!state)return;
      this.checkMaskReadOwners();
      state.finished=true;row.finished_order=++this.observationOrder;
      if(row.terminal!=='failed')row.terminal='finished';
      this.checkMaskReadOwners();this.notifyMaskReads();
    });
    page.on('requestfailed',request=>{
      const row=requests.get(request);if(!row?.mask_lifecycle&&!row?.reopen_trace)return;
      row.terminal='failed';row.failed_order=++this.observationOrder;
      this.observedReadFailure(row,'request-failed',Error(request.failure?.()?.errorText||'Request failed'));
    });
    page.on('close',()=>this.invalidateMaskPage(page,'page-closed'));
    page.on('framenavigated',frame=>{
      if(page.mainFrame?.()!==frame)return;
      // pushState/replaceState also report main-frame navigation. Only the
      // two ordinary workspace destinations may change this document's URL.
      const run=this.reopenTraces;
      if(run?.page===page&&!run.routes.includes(frame.url()))run.foreignRoute=true;
      const pending=[...this.maskRequestStates.values()].filter(state=>state.row.observer_page===page&&!this.maskReadComplete(state));
      if(!pending.length)return;
      this.receipt.mask_navigation_observations||=[];
      if(this.receipt.mask_navigation_observations.length<128)this.receipt.mask_navigation_observations.push({
        owner_token:this.observerOwners.get(page),order:++this.observationOrder,request_ids:pending.map(state=>state.row.request_id)});
      this.invalidateMaskPage(page,'navigation-with-pending-read');
    });
  }
  maskReadComplete(state) {return !!state&&state.finished&&state.body_settled&&!state.failed;}
  notifyMaskReads() {for(const wake of this.maskReadWaiters)wake();}
  observedReadFailure(row,stage,error) {
    const state=row.mask_lifecycle&&this.maskRequestStates.get(row.request_id);
    if(state){state.failed=true;if(state.failures.has(stage))return;state.failures.add(stage);}
    const message=String(error?.message||'');
    const category=/getResponseBody|No data found for resource/i.test(message)?'response-body-unavailable':
      /abort|cancel/i.test(message)?'request-cancelled':error?.name==='SyntaxError'?'invalid-json':'observation-unconfirmed';
    const clean=(value,limit)=>String(value??'').replace(/[^a-zA-Z0-9_./:-]/g,'_').slice(0,limit);
    this.receipt.failures.push({kind:stage==='body-read'?'observed-response-read':row.reopen_trace?'trace-request-observation':'mask-request-observation',
      message:category,stage,request_id:row.request_id,session_id:clean(row.session_id,64),owner_token:row.owner_token,
      method:clean(row.method,12),path:clean(row.path,256),resource_type:clean(row.resource_type,24),
      navigation:row.navigation===true,controller_read:row.controller_read,status:row.status??null,
      action_label:clean(row.action_label,80),action_sequence:row.action_sequence,initiated_order:row.initiated_order,
      response_order:row.response_order??null,body_settled_order:row.body_settled_order??null,
      finished_order:row.finished_order??null,failed_order:row.failed_order??null,terminal:row.terminal??'pending'});
    this.notifyMaskReads();
  }
  checkMaskReadOwners() {
    for(const state of this.maskRequestStates.values())if(!this.maskReadComplete(state)&&
      (state.row.observer_page!==this.page||state.row.session_id!==this.session))
      this.observedReadFailure(state.row,'owner-changed',Error('Request owner changed'));
  }
  invalidateMaskPage(page,stage) {
    for(const state of this.maskRequestStates.values())if(state.row.observer_page===page&&!this.maskReadComplete(state))
      this.observedReadFailure(state.row,stage,Error('Request owner unavailable'));
  }
  async awaitObservedReads(label,{timeout=5000}={}) {
    if(!this.mask)return;
    assert.ok(Number.isFinite(timeout)&&timeout>0&&timeout<=5000,'Bounded mask observation fence required');
    this.checkMaskReadOwners();assert.deepEqual(this.receipt.failures,[]);
    const budget=this.budget(timeout),end=Date.now()+budget,requestIds=new Set();
    const action=++this.maskFenceSequence;this.maskObservationLabel=label;
    while(true) {
      this.checkMaskReadOwners();assert.deepEqual(this.receipt.failures,[]);
      const pending=[...this.maskRequestStates.values()].filter(state=>!this.maskReadComplete(state));
      for(const state of pending)requestIds.add(state.row.request_id);
      if(Date.now()>=end) {
        for(const state of pending)this.observedReadFailure(state.row,'fence-timeout',Error('Request completion deadline'));
        this.receipt.failures.push({kind:'mask-observation-fence',message:'Observed request completion deadline',action_sequence:action,action_label:label});
        throw Error('Observed request completion deadline');
      }
      this.assertActive();
      if(!pending.length) {
        this.receipt.mask_observation_fences||=[];
        assert.ok(this.receipt.mask_observation_fences.length<512,'Mask fence evidence bound');
        this.receipt.mask_observation_fences.push({action_sequence:action,label,session_id:this.session,
          owner_token:this.observerOwners.get(this.page),through_request_id:this.requestSequence,
          awaited_request_ids:[...requestIds],completed:requestIds.size,budget_ms:budget});
        return;
      }
      await new Promise(resolve=>{
        let timer;const wake=()=>{clearTimeout(timer);this.maskReadWaiters.delete(wake);resolve();};
        this.maskReadWaiters.add(wake);timer=setTimeout(wake,Math.max(1,end-Date.now()));
      });
    }
  }
  async successfulQuit() {
    if(!this.mask)return this.quit();
    await this.awaitObservedReads('successful-quit');
    const result=await this.quit();
    // Reads started during Quit still cannot turn missing evidence into a pass.
    for(const state of this.maskRequestStates.values())if(!this.maskReadComplete(state))
      this.observedReadFailure(state.row,'unfinished-at-quit',Error('Request incomplete after ordinary Quit'));
    assert.deepEqual(this.receipt.failures,[]);
    return result;
  }
  observeInclusion(page,request,url,requests) {
    if(!this.inclusion||!this.protocol)return;
    const root='/api/protocols/'+this.protocol,write=request.method()==='POST'&&/\/protocols\/[^/]+\/exports$/.test(url.pathname);
    if(!write&&!(this.inclusionSummaryActive&&request.method()==='GET'&&url.pathname===root&&['fetch','xhr'].includes(request.resourceType())))return;
    const expected=this.inclusionAction;
    if(page!==this.page||url.origin!==new URL(this.page.url()).origin||
      (write&&(!expected||request.url()!==expected.url||expected.write))) {
      this.receipt.failures.push({kind:'unexpected-included-export-request'});return;
    }
    const row={url:request.url(),path:url.pathname,method:request.method(),session_id:this.session,
      request_id:++this.requestSequence,inclusion_page:page,controller_read:this.controllerReads.has(url.pathname+url.search)};
    if(write) {
      const bytes=request.postDataBuffer();
      if(!bytes||bytes.length>65536){this.receipt.failures.push({kind:'invalid-included-export-request'});return;}
      try {row.posted=JSON.parse(bytes.toString('utf8'));}catch {this.receipt.failures.push({kind:'invalid-included-export-request'});return;}
      expected.write=row;
    }
    requests.set(request,row);
  }
  observeMask(page,request,url,requests) {
    if(!this.mask||!this.protocol)return;
    const root='/api/protocols/'+this.protocol;
    const route=url.pathname.slice(root.length);
    const write=request.method()==='POST'&&/\/protocols\/[^/]+\/(curation|masks\/import)$/.test(url.pathname);
    if(write&&(!this.maskAction||page!==this.page||request.url()!==this.maskAction.url||this.maskAction.write)) {
      this.receipt.failures.push({kind:'unexpected-mask-write'});return;
    }
    // Electron may make a second navigation for the attachment. Only a
    // renderer fetch/XHR can prove validation, never a navigation or API read.
    if(!write&&!(url.pathname.startsWith(root+'/')&&request.method()==='GET'&&
        ['fetch','xhr'].includes(request.resourceType())&&
        (route==='/masks/export'||(route==='/epochs'&&(url.searchParams.has('cell_uuid')||url.searchParams.has('anchor_uuid'))))))return;
    const row={url:request.url(),path:url.pathname,session_id:this.session,request_id:++this.requestSequence,
      mask_page:page,controller_read:this.controllerReads.has(url.pathname+url.search)};
    if(write) {
      const bytes=request.postDataBuffer();
      if(!bytes||bytes.length>65536){this.receipt.failures.push({kind:'invalid-mask-request-size'});return;}
      try{row.posted=JSON.parse(bytes.toString('utf8'));}
      catch{this.receipt.failures.push({kind:'invalid-mask-request'});return;}
      this.maskAction.write=row;
    }
    requests.set(request,row);
  }
  async maskResponse(after,endpoint,match=()=>true) {
    const url=new URL('/api/protocols/'+this.protocol+endpoint,this.page.url());
    return this.poll(async()=>{
      assert.deepEqual(this.receipt.failures,[]);
      return this.responses.find(row=>row.request_id>after&&row.mask_page===this.page&&
        row.session_id===this.session&&!row.controller_read&&row.path===url.pathname&&
        (!row.mask_lifecycle||this.maskReadComplete(this.maskRequestStates.get(row.request_id)))&&
        (endpoint==='/epochs'?new URL(row.url).origin===url.origin:row.url===url.href)&&match(row));
    });
  }
  async maskWrite(endpoint,action,local=false) {
    this.assertActive();assert.deepEqual(this.receipt.failures,[]);
    await this.awaitObservedReads('before-mask-write');this.assertActive();assert.deepEqual(this.receipt.failures,[]);
    const after=this.requestSequence;
    this.maskAction={url:new URL('/api/protocols/'+this.protocol+endpoint,this.page.url()).href};
    try {
      await action();
      const row=local?null:await this.maskResponse(after,endpoint);
      assert.deepEqual(this.receipt.failures,[]);
      assert.equal(this.maskAction.write?.request_id,row?.request_id);
      if(row)this.maskWrites.push({request_id:row.request_id,session_id:row.session_id,
        endpoint,status:row.status,event_uuid:row.value.event_uuid,query_revision:row.value.query_revision});
      return row;
    }finally{this.maskAction=null;}
  }
  observeWriter(page,request,url,requests) {
    if((!this.writer&&!this.barrier&&!this.recovery)||request.method()!=='POST'||url.pathname!=='/api/imports')return;
    const expected=this.writerSubmission;
    if(!expected||page!==this.page||request.url()!==expected.url||expected.write) {
      this.receipt.failures.push({kind:'unexpected-writer-import'});return;
    }
    const row={url:request.url(),path:url.pathname,session_id:this.session,
      request_id:++this.requestSequence,writer_page:page,controller_read:false};
    expected.write=row;requests.set(request,row);
  }
  async bindRenderer(projectName,baselineReopen=false) {
    this.page=await this.app.firstWindow({timeout:this.budget(45000),projectName});
    if(baselineReopen)await this.bindLaunchSession();
    const maskReopen=this.mask&&(this.inclusion?this.gate?.version===6:this.gate?.version===3)&&this.firstSession&&!this.reopenTraces&&!this.boundary;
    if(baselineReopen||maskReopen){
      assert.ok(this.session&&this.session!==this.firstSession);
      this.reopenTraces={project:this.project,path:this.projectPath,session:this.session,rows:[],action:'restore'};
      this.receipt.reopen_trace_fences=[];
    }
    this.checkMaskReadOwners();this.notifyMaskReads();
    this.page.setDefaultTimeout(this.budget(20000));this.observePage(this.page);
    if(this.boundary)await this.boundary.diagnostics.attach(this.page,this.session,{timeout:this.budget(2000)});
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
  async verifyInclusionLauncher(form,button) {
    const {owner,page,app,session,projectPath}=this;
    assert.ok(this.gate.version===6&&this.inclusion&&this.mask&&!this.firstSession&&!this.project);
    assert.equal(this.receipt.mask_service_bindings.length,1);
    const [binding]=this.receipt.mask_service_bindings;
    assert.ok(binding.session_id===session&&binding.owned_loopback_listener&&owner.databaseIdentity);
    await this.awaitObservedReads('before-inclusion-project');
    await app.verifyRendererSecurity(page);
    // A capture already running can predate the form. Preserve its outcome,
    // then require a distinct, complete work inventory before mutation.
    try{
      if(owner.pending)await owner.pending;
    }catch(error){owner.observationFailed(error);throw error;}
    this.assertActive();
    assert.ok(!owner.pending&&owner.observationPhase==='work');
    const previous=owner.lastInventory;
    const rows=await owner.capture().catch(error=>{owner.observationFailed(error);throw error;});
    assert.ok(rows===owner.lastInventory&&rows!==previous,'Fresh launcher census required');
    const root=rows.find(row=>row.pid===binding.root_pid),service=rows.find(row=>row.pid===binding.pid);
    assert.ok(root&&root.ppid===process.pid&&root.created===binding.root_created&&
      root.pid===owner.rootPid&&root.created===owner.rootCreated&&
      root.executable===path.join(this.bundle,'Contents/MacOS/Disco'),'Launcher root changed');
    const listeners=service?.listeners.filter(row=>row.port===binding.port);
    assert.ok(service&&service.ppid===root.pid&&service.created===binding.created&&
      service.executable===path.join(this.bundle,'Contents/Resources/runtime/python/bin/python3.11')&&
      service.ports.includes(binding.port)&&listeners.length&&listeners.every(row=>['127.0.0.1','::1'].includes(row.host)),
      'Launcher service changed');
    assert.equal(await form.locator('#new-project-directory').inputValue(),projectPath);
    assert.ok(await button.isVisible()&&await button.isEnabled(),'Project action unavailable');
    this.assertActive();
    assert.ok(this.page===page&&!page.isClosed()&&this.owner===owner&&this.app===app&&this.session===session&&
      this.projectPath===projectPath&&owner.observationPhase==='work'&&!owner.pending&&owner.lastInventory===rows,
      'Launcher changed before project creation');
    assert.deepEqual(this.receipt.failures,[]);
    assert.ok([...this.maskRequestStates.values()].every(state=>this.maskReadComplete(state)));
    this.receipt.inclusion_launcher_verified=true;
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
    const create=form.getByRole('button',{name:'Create & open',exact:true});
    if(this.inclusion)await this.verifyInclusionLauncher(form,create);
    await create.click();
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
  async submitRecording() {
    await this.page.getByRole('button',{name:'Data stores',exact:true}).click();
    await this.page.getByRole('button',{name:'Import H5s',exact:true}).click();
    const chooser=this.page.waitForEvent('filechooser');await this.page.getByRole('button',{name:'Browse H5 files',exact:true}).click();
    this.assertActive();
    if(!this.writer&&!this.barrier&&!this.recovery) {await (await chooser).setFiles(this.input);return null;}
    const start=this.requestSequence;
    this.writerSubmission={url:new URL('/api/imports',this.page.url()).href};
    try {
      await (await chooser).setFiles(this.input);
      const accepted=await this.poll(async()=>{
        assert.deepEqual(this.receipt.failures,[]);
        return this.responses.find(row=>row.writer_page===this.page&&row.session_id===this.session&&
          row.request_id>start&&row.url===this.writerSubmission.url);
      },{timeout:10000});
      assert.equal(accepted.status,202);assert.equal(accepted.value.status,'queued');
      assert.match(accepted.value.job_uuid||'',/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
      assert.equal(accepted.request_id,this.writerSubmission.write?.request_id);
      return {job_uuid:accepted.value.job_uuid,request_id:accepted.request_id,session_id:this.session,status:202};
    }finally{this.writerSubmission=null;}
  }
  async importRecording() {
    if(this.barrier)return this.importBarrierFeasibility();
    if(this.writer)return this.writerDrainImport();
    await this.submitRecording();
    return this.completeRecordingImport();
  }
  async completeRecordingImport(expectedJob) {
    const job=await this.poll(async()=>{
      const jobs=(await this.api('/api/jobs')).jobs; assert.ok(jobs.length<=1,'Unexpected import history');
      const row=jobs[0]; if(!row)return false;
      if(expectedJob)assert.equal(row.job_uuid,expectedJob);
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
  async writerBinding() {
    await this.projectOwnership();
    const processes=await this.owner.capture();
    const read=async name=>JSON.parse(await fs.readFile(await regularFile(path.join(this.userData,name),this.userData),'utf8'));
    const root=await read('desktop-service.json'),services=(await read('backend/desktop-services.json')).services;
    assert.equal(services.length,1);
    const child=services[0];
    assert.equal(root.session_id,this.session);assert.equal(root.source_commit,this.gate.candidate_commit);
    const identity=record=>{
      const actual=processes.find(row=>row.pid===record.pid&&row.executable===record.executable);
      assert.ok(actual,'Exact service process must be observed');
      if(record.created_at!==undefined)assert.equal(actual.created,record.created_at);
      return {pid:actual.pid,created:actual.created,executable:actual.executable,port:record.port};
    };
    return {app:{pid:this.app.child.pid,created:this.app.rootCreated,
      executable:path.join(this.bundle,'Contents/MacOS/Disco')},root:identity(root),child:identity(child),
      bundle:this.bundle,user_data:this.userData,session_id:this.session};
  }
  async writerDrainImport() {
    assert.deepEqual((await this.api('/api/jobs')).jobs,[],'Fresh project must have no import history');
    const binding=await this.writerBinding();
    this.writerControl=new this.writerModule.WriterControl({gate:this.gate,gatePath:this.args.gate,
      harnessRoot:ROOT,fixtureRoot:this.root,projectPath:this.projectPath,projectUuid:this.project,binding,env:this.env,workDeadline:this.deadline});
    try {
      const held=await this.writerControl.start();
      this.receipt.writer_control=this.writerControl.evidence();await this.write();
      const accepted=await this.submitRecording();
      this.receipt.writer_accepted=accepted;await this.write();
      const job=await this.poll(async()=>{
        assert.deepEqual(this.receipt.failures,[]);
        const jobs=(await this.api('/api/jobs')).jobs;assert.equal(jobs.length,1);
        const row=jobs[0];assert.equal(row.job_uuid,accepted.job_uuid);
        assert.equal(row.monitor_alive,true);assert.equal(row.catalog_committed,false);
        assert.deepEqual(row.warnings||[],[]);assert.equal(row.requires_reconciliation||false,false);
        assert.ok(['queued','checking_duplicates'].includes(row.status),'Import advanced or failed while held');
        return row.status==='checking_duplicates'?row:false;
      },{timeout:10000});
      assert.equal(job.managed_upload,true);
      assert.match(job.upload_directory_uuid||'',/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
      assert.ok(typeof job.owner_run_id==='string'&&job.owner_run_id);
      const staged=path.join(this.projectPath,'raw-uploads',job.upload_directory_uuid,'synthetic.h5');
      assert.equal(job.source,staged);await regularFile(staged,this.projectPath);
      const info=await fs.stat(staged);assert.equal(info.nlink,1);assert.ok(info.size<=16*1024*1024);
      assert.equal(await fileSha(staged),this.fixtureReceipt.h5_sha256);
      const expected={job_uuid:job.job_uuid,owner_run_id:job.owner_run_id,upload_directory_uuid:job.upload_directory_uuid,
        source:staged,source_sha256:this.fixtureReceipt.h5_sha256};
      const stillHeld=await this.writerControl.status();
      assert.deepEqual(stillHeld.lock,held.lock);assert.ok(stillHeld.remaining_seconds>=25);
      const refusal=await this.writerControl.drainOnce(expected);
      this.receipt.writer_refusal=refusal;await this.write();
      await this.projectOwnership();
      const after=await this.writerControl.status();assert.deepEqual(after.lock,held.lock);
      this.receipt.writer_control=await this.writerControl.release();await this.write();
      const complete=await this.completeRecordingImport(accepted.job_uuid);
      return {...complete,accepted,strict_drain:{status:409,ready:false,busy:true},
        lock_held_before_import_and_through_refusal:true,commanded_release:true,
        limit:'Accepted asynchronous monitor only; no scientific-child lease or interruption claim.'};
    }finally{
      this.receipt.writer_control=this.writerControl.evidence();await this.write();
    }
  }
  async importBarrierFeasibility() {
    assert.deepEqual((await this.api('/api/jobs')).jobs,[],'Fresh project must have no import history');
    await this.projectOwnership();const processes=await this.owner.capture();
    const root=JSON.parse(await fs.readFile(await regularFile(path.join(this.userData,'desktop-service.json'),this.userData),'utf8'));
    const services=JSON.parse(await fs.readFile(await regularFile(path.join(this.userData,'backend/desktop-services.json'),this.userData),'utf8')).services;
    assert.equal(services.length,1);
    const identity=record=>{
      const actual=processes.find(row=>row.pid===record.pid&&row.executable===record.executable);assert.ok(actual);
      // The observer reports display birth time, while app registry records use
      // Darwin kernel birth. The helper verifies each against its own clock.
      return {pid:actual.pid,created:actual.created,executable:actual.executable,port:record.port};
    };
    const runtime=JSON.parse(await fs.readFile(await regularFile(path.join(this.projectPath,'database/native-runtime.json'),this.projectPath),'utf8'));
    const binding={app:{pid:this.app.child.pid,created:this.app.rootCreated,executable:path.join(this.bundle,'Contents/MacOS/Disco')},
      root:identity(root),monitor:identity(services[0]),database:identity(runtime),bundle:this.bundle,user_data:this.userData,session_id:this.session};
    if(this.recovery){
      const {overviewDraft}=require('./organization-recovery-readback.cjs');
      this.receipt.initial_view_sha256=await this.poll(async()=>{
        try{return await overviewDraft(this);}catch(error){if(error.code==='ENOENT')return false;throw error;}
      },{timeout:12000});
    }
    const Controller=this.recovery?require('./organization-recovery-control.cjs').RecoveryControl:this.barrierModule.ImportBarrier;
    this.barrierControl=new Controller({gate:this.gate,gatePath:this.args.gate,
      harnessRoot:ROOT,fixtureRoot:this.root,projectPath:this.projectPath,projectUuid:this.project,binding,env:this.env,workDeadline:this.deadline});
    try {
      await this.barrierControl.start();
      this.receipt.import_barrier=this.barrierControl.evidence();await this.write();
      // Any chooser error can occur after submission. Preserve the fixture until
      // this same child's terminal evidence is established; never infer no import.
      if(this.recovery)this.recoveryScans=require('./organization-recovery-readback.cjs').recoveryScans(this);
      this.barrierImportAttempted=true;
      const accepted=await this.submitRecording();this.barrierAccepted=accepted;
      this.receipt.barrier_accepted=accepted;
      const job=await this.poll(async()=>{
        const jobs=(await this.api('/api/jobs')).jobs;assert.equal(jobs.length,1);
        const row=jobs[0];assert.equal(row.job_uuid,accepted.job_uuid);
        assert.equal(row.monitor_alive,true);assert.deepEqual(row.warnings||[],[]);
        assert.equal(row.requires_reconciliation||false,false);assert.notEqual(row.catalog_committed,true);
        assert.ok(['queued','checking_duplicates','freezing_baselines','validating'].includes(row.status));
        return row.owner_run_id?row:false;
      },{timeout:5000});
      const witness=await this.barrierControl.witness({job_uuid:job.job_uuid,owner_run_id:job.owner_run_id,source_sha256:this.fixtureReceipt.h5_sha256});
      this.receipt.barrier_witness=witness;
      if(this.recovery) {
        const recoveryJob={job_uuid:job.job_uuid,owner_run_id:job.owner_run_id,source_sha256:witness.source_sha256};
        this.receipt.recovery_job=recoveryJob;
        await this.write();
        await this.recoveryScans.settle();
        await this.owner.armRecovery(binding,witness.child,witness.job_uuid,this.barrierControl);
        await this.recoveryScans.settle();
        this.assertActive();
        assert.deepEqual(this.receipt.failures,[]);
        this.recoveryDeliveryRequested=true;
        const recovered=await this.barrierControl.recover();
        this.receipt.recovery_result=recovered;
        this.receipt.recovery_control=this.barrierControl.evidence();
        await this.write();
        await this.owner.completeRecovery(recovered.retirement);
        this.barrierSafeToQuit=true;
        return {accepted,job:recoveryJob,monitor_interrupted:true,child_commit_verified:true,
          monitor_pid:binding.monitor.pid,progress_sha256:recovered.retirement.progress_sha256};
      }
      // Release before disk screenshots/readbacks or any ordinary Quit.
      this.receipt.import_barrier=await this.barrierControl.release();await this.write();
      const complete=await this.completeRecordingImport(accepted.job_uuid);
      this.receipt.barrier_terminal=await this.barrierControl.terminal(accepted.job_uuid);
      this.barrierSafeToQuit=true;await this.write();
      return {...complete,accepted,sql_wait_observed:true,own_lock_released:true,scientific_child_absent:true,
        limit:'No signal, interruption, recovery or pre-fault child kernel lock ownership claim.'};
    } finally {
      this.receipt.import_barrier=this.barrierControl.evidence();
      if(this.recovery)this.receipt.recovery_control=this.receipt.import_barrier;
      if(this.recoveryScans)this.receipt.recovery_scans=this.recoveryScans.evidence();
      await this.write();
    }
  }
  async recoveryReopen() {
    assert.ok(this.recovery&&this.barrierSafeToQuit&&this.receipt.recovery_result);
    const proof=this.receipt.checks.find(x=>x.name==='first-quit');
    assert.equal(proof.status,'passed');
    const {faultExit}=require('./organization-recovery-readback.cjs');
    this.pendingFaultExit=await faultExit(this);
    assert.deepEqual(this.pendingFaultExit,proof.evidence.fault_exit);
    await this.reopenProject();
    const [prior,current]=this.receipt.recovery_service_bindings;
    assert.ok(current.session_id===this.session&&current.pid!==prior.pid&&current.created>prior.created);
    const consumed=this.pendingFaultExit.registry_sha256;
    this.pendingFaultExit=null;
    const {verifyRecovery}=require('./organization-recovery-readback.cjs');
    const job={...this.receipt.recovery_job,progress_sha256:this.receipt.recovery_result.retirement.progress_sha256};
    return {...await verifyRecovery(this,job,this.receipt.barrier_witness.child,verifyManagedLibrary),
      replaced_fault_registry_sha256:consumed};
  }
  async pages() {
    for(const [name,heading] of [['Project overview',this.projectName],['Data stores','Data stores'],['Logs','Activity']]) {
      await this.page.getByRole('button',{name,exact:true}).click();
      await this.page.getByRole('heading',{name:heading,exact:true}).waitFor();await this.screenshot(name.toLowerCase().replaceAll(' ','-'));
    }
    await this.openInspection();return {actual_pages:['Project overview','Data stores','Logs','protocol inspection']};
  }
  async waitForReopenedHierarchy({beforeRefresh}={}) {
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
    if(beforeRefresh)await beforeRefresh({retry,remaining});
    await retry.click({timeout:remaining()});
    await error.waitFor({state:'hidden',timeout:remaining()});
    const refreshed=await this.poll(observe,{timeout:remaining()});remaining();
    assert.equal(refreshed,'ready','Reopened hierarchy remained stale after one root refresh');
  }
  verifyReopenTrace(row,value) {
    const url=new URL(row.url),epoch=this.oracle.epochs.find(item=>item.uuid===value.epoch_uuid);
    assert.ok(epoch&&row.method==='GET'&&row.status===200&&!row.navigation);
    assert.equal(row.path,'/api/epochs/'+epoch.uuid+'/trace');
    assert.equal(url.searchParams.size,3);
    assert.deepEqual(Object.fromEntries(url.searchParams),{stream_uuid:epoch.stream_uuid,start:'0',count:'256'});
    assert.equal(value.stream_uuid,epoch.stream_uuid);assert.equal(value.source_sha256,this.fixtureReceipt.h5_sha256);
    assert.equal(value.start,0);assert.equal(value.count,256);assert.equal(value.total_samples,256);assert.equal(value.sample_rate,10000);
    assert.equal(value.units,'pA');assert.equal(value.decimated,false);
    assert.deepEqual(value.values,Array.from({length:256},(_,i)=>epoch.ordinal+i/256));
  }
  async bindReopenDocument() {
    const page=this.page,url=new URL(page.url()),base=url.href.split('#')[0];
    assert.ok(this.protocol&&this.observerOwners.has(page),'Reopened project binding missing');
    const routes=[base+'#/overview',base+'#/protocol/'+encodeURIComponent(this.protocol)];
    const run=this.reopenTraces;
    Object.assign(run,{page,owner:this.observerOwners.get(page),origin:url.origin,protocol:this.protocol,initial:url.href,routes});
    try{run.root=await page.locator(':root').elementHandle({timeout:this.budget(5000)});}
    catch{throw Error('Reopened document root unavailable');}
    assert.ok(run.root,'Reopened document root missing');
  }
  async settleReopenTraces(action,timeout=5000) {
    // Inspector schedules neighbor reads after 180 ms. Cache hits need no request.
    const run=this.reopenTraces,limit=this.budget(Math.min(timeout,5000)),end=performance.now()+limit;
    if(this.mask){
      const label=action.includes('mask-')?action:'before-mask-reopen-'+action;
      await this.awaitObservedReads(label,{timeout:limit});
    }
    let sequence,settled;
    const checkOwner=()=>{
      assert.ok(performance.now()<end,'Reopened trace deadline');
      assert.deepEqual(this.receipt.failures,[]);
      assert.ok(this.reopenTraces===run&&this.session===run.session,'Reopened session changed');
      assert.ok(this.project===run.project&&this.projectPath===run.path,'Reopened project changed');
      assert.ok(this.protocol===run.protocol,'Reopened protocol changed');
      assert.ok(this.page===run.page&&!run.page.isClosed(),'Reopened page changed');
      assert.ok(this.observerOwners.get(run.page)===run.owner,'Reopened observer changed');
      assert.ok(!run.documentRequest,'Reopened document navigation requested');
      assert.ok(!run.foreignRoute,'Reopened unexpected history route');
      const url=run.page.url();
      assert.ok(url===run.initial||run.routes.includes(url),'Reopened document address changed');
    };
    const remainingBudget=this.mask?Math.floor(end-performance.now()):limit;
    assert.ok(remainingBudget>0,'Reopened trace deadline');
    await this.poll(async()=>{
      checkOwner();
      let pending=this.mask&&[...this.maskRequestStates.values()].some(state=>!this.maskReadComplete(state));
      for(const row of run.rows){
        if(this.mask)assert.ok(this.maskRequestStates.get(row.request_id)?.row===row,'Missing mask trace lifecycle');
        assert.ok(row.observer_page===run.page&&row.owner_token===run.owner&&row.session_id===run.session&&
          new URL(row.url).origin===run.origin&&row.terminal!=='failed','Reopened trace owner or transport changed');
        if(row.terminal!=='finished'||!row.trace_verified)pending=true;
      }
      if(pending){sequence=undefined;return false;}
      if(sequence!==this.requestSequence){sequence=this.requestSequence;settled=performance.now();return false;}
      if(performance.now()-settled<400)return false;
      const remaining=Math.floor(end-performance.now());
      assert.ok(remaining>0,'Reopened trace deadline');
      let same;
      try{same=await run.page.locator(':root').evaluate((root,prior)=>root===prior,run.root,{timeout:remaining});}
      catch{throw Error('Reopened document identity unavailable');}
      assert.ok(same,'Reopened document replaced');
      checkOwner();
      if(run.action!=='restore')assert.ok(run.page.url()===run.routes[run.action==='overview'?0:1],
        'Reopened destination differs from action');
      return sequence===this.requestSequence;
    },{timeout:remainingBudget});
    checkOwner();
    assert.equal(sequence,this.requestSequence);
    run.action=action;
    this.receipt.reopen_trace_fences.push({action,session_id:run.session,owner_token:run.owner,through:sequence,quiet_ms:400});
  }
  async openInspection() {
    if(this.reopenTraces)await this.settleReopenTraces('overview');
    await this.page.getByRole('button',{name:'Project overview',exact:true}).click();
    if(this.reopenTraces)await this.settleReopenTraces('protocol');
    await this.page.locator('.ov-protocol-row:visible').first().click();
    if(this.reopenTraces)await this.settleReopenTraces('inspect');
    await this.page.getByRole('tab',{name:'Inspect',exact:true}).click();
    if(this.reopenTraces)await this.settleReopenTraces('split-tree');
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
      if(this.reopenTraces){
        await this.settleReopenTraces('next',remaining());
        const current=await pageFor(first);
        assert.equal(current.observed.request_id,before.observed.request_id,'Reopened page changed during trace settlement');
        assert.equal(this.requestSequence,this.receipt.reopen_trace_fences.at(-1).through);
      }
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
    if(this.reopenTraces)await this.settleReopenTraces('focus');
    // Shift selection already focuses this row; plain click on reopen focuses it.
    await this.page.locator(`[data-epoch-uuid="${expected.uuid}"]`).click();
    await this.page.getByRole('region',{name:'Recorded response viewer',exact:true}).waitFor();
    await this.page.waitForFunction(()=>{const canvas=document.querySelector('.tv-base');return canvas?.width>0&&!document.querySelector('.tv-loading')&&!document.querySelector('.tv-error');});
    if(this.reopenTraces)await this.settleReopenTraces('painted');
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
  async maskSnapshot() {
    const page=await this.api('/api/protocols/'+this.protocol+'/epochs?offset=0&limit=80');
    const profiles=await this.api('/api/annotation-profiles');
    assert.equal(profiles.selected_profile_uuid,this.profile);
    assert.equal((await this.api('/api/projects')).current_project_uuid,this.project);
    const ids=this.oracle.epochs.map(e=>e.uuid);
    assert.equal(page.total,63);assert.equal(page.epochs.length,63);assert.ok(page.query_revision);
    const shared=await this.api('/api/annotations/read',{target_kind:'epoch',target_uuids:ids});
    // Compare every field, including target/profile revisions, tag times and
    // attribution. Preserve a digest instead of exposing the OS display name.
    const targetHash=sha(JSON.stringify(ids.map(id=>shared.targets[id])));
    if(this.inclusion)this.inclusionSharedTargets=JSON.stringify(ids.map(id=>shared.targets[id]));
    this.receipt.shared_targets_sha256??=targetHash;
    assert.equal(targetHash,this.receipt.shared_targets_sha256,'Shared annotation records changed');
    assert.deepEqual(Object.keys(shared.targets).sort(),[...ids].sort());
    const rows=new Map(page.epochs.map(e=>[e.epoch_uuid,e]));
    const epochs=ids.map((epoch_uuid,i)=>{
      const row=rows.get(epoch_uuid);assert.equal(row.cell_uuid,this.oracle.epochs[i].cell_uuid);
      const target=shared.targets[epoch_uuid];
      assert.equal(target.target_kind,'epoch');assert.equal(target.target_uuid,epoch_uuid);
      assert.deepEqual(target.revisions,this.oracle.tag_ids.includes(epoch_uuid)?{[this.profile]:1}:{});
      const shared_tags=target.tags.map(chip=>{
        assert.equal(chip.target_kind,'epoch');assert.equal(chip.target_uuid,epoch_uuid);assert.equal(chip.revision,1);
        return {tag:chip.tag,profile_uuid:chip.profile_uuid};
      });
      assert.deepEqual(shared_tags,this.oracle.tag_ids.includes(epoch_uuid)?[{tag:this.tag,profile_uuid:this.profile}]:[]);
      return {epoch_uuid,...row.curation,shared_tags};
    });
    return {project_uuid:this.project,protocol_uuid:this.protocol,profile_uuid:this.profile,query_revision:page.query_revision,epochs};
  }
  async maskFocusFence(label) {
    if(this.reopenTraces)return this.settleReopenTraces(label);
    return this.awaitObservedReads(label);
  }
  async focusMaskEpoch(n,included) {
    await this.maskFocusFence('before-mask-focus');
    const id=this.oracle.epochs[n].uuid;
    const tree=await this.waitForHierarchyReady();
    if(n<60&&await tree.locator('[data-epoch-uuid="'+this.oracle.epochs[60].uuid+'"]').isVisible()) {
      await this.maskFocusFence('before-mask-previous-page');
      await tree.getByRole('button',{name:'Previous Epochs page',exact:true}).click();
    }
    await this.expandTo(id);
    await this.maskFocusFence('before-mask-leaf-click');
    await tree.locator('[data-epoch-uuid="'+id+'"]').click();
    await this.poll(async()=>JSON.stringify(await this.selectedOnPage())===JSON.stringify([id]));
    const box=this.page.getByRole('checkbox',{name:'Include in export',exact:true});
    await this.poll(async()=>await box.isVisible()&&await box.isEnabled()&&await box.isChecked()===included);
    await this.maskFocusFence('mask-focus-ready');
    return box;
  }
  async curateMask(n,changes) {
    const id=this.oracle.epochs[n].uuid,before=this.state;
    const box=await this.focusMaskEpoch(n,before.epochs[n].included);
    const review=this.page.locator('details.optional-review:visible');
    if(n===0&&await review.getAttribute('open')===null)await review.locator('summary').click();
    const row=await this.maskWrite('/curation',async()=>{
      if(n===0)await review.getByRole('button',{name:'Mark focused epoch reviewed',exact:true}).click();
      else await box.click(); // The state changes only after the server commits.
    });
    // Curation persists through its revision receipt, without an audit event.
    assert.equal(row.status,200);assert.equal(row.value.event_uuid,null);
    assert.deepEqual(row.posted.epoch_uuids,[id]);assert.deepEqual(row.posted.changes,changes);
    assert.deepEqual(row.posted.expected_revisions,{[id]:before.epochs[n].revision});
    assert.equal(row.posted.query_revision,before.query_revision);
    const next=structuredClone(before);
    Object.assign(next.epochs[n],changes,n===0?{reviewed:true}:{});
    next.epochs[n].revision++;
    assert.deepEqual(row.value.curation_revisions,{[id]:next.epochs[n].revision});
    assert.notEqual(row.value.query_revision,before.query_revision);
    next.query_revision=row.value.query_revision;
    this.state=await this.maskSnapshot();assert.deepEqual(this.state,next);
    if(n===0)await review.getByRole('button',{name:'Clear focused epoch review marker',exact:true}).waitFor();
    else await this.poll(async()=>await box.isEnabled()&&await box.isChecked()===changes.included);
    await this.awaitObservedReads('mask-curation-readback-complete');
  }
  async restrictMaskCell() {
    const cell=this.oracle.cells[0];
    await this.awaitObservedReads('before-mask-overview');
    await this.page.getByRole('tab',{name:'Overview',exact:true}).click();
    const section=this.page.getByRole('region',{name:'Cells by type',exact:true});
    const detail=section.locator('details.cell-disclosure').filter({hasText:cell.uuid});
    const toggle=section.locator('.cell-type-group').filter({hasText:cell.uuid}).locator('.cell-type-toggle');
    if(await toggle.getAttribute('aria-expanded')==='false')await toggle.click();
    if(await detail.getAttribute('open')===null)await detail.locator('summary').click();
    await detail.getByText(cell.uuid,{exact:true}).waitFor();
    await this.awaitObservedReads('before-mask-cell-inspection');
    const start=this.requestSequence;
    await detail.getByRole('button',{name:'Inspect & tag epochs',exact:true}).click();
    const chip=this.page.locator('.inspection-focus-chip:visible');await chip.waitFor();
    const row=await this.maskResponse(start,'/epochs',r=>new URL(r.url).searchParams.get('cell_uuid')===cell.uuid);
    assert.equal(row.status,200);assert.equal(row.value.total,61);
    assert.equal(row.value.query_revision,this.state.query_revision);
    assert.ok(row.value.epochs.length>0&&row.value.epochs.every(e=>e.cell_uuid===cell.uuid&&cell.epoch_ids.includes(e.epoch_uuid)));
    this.receipt.restricted_page={cell_uuid:cell.uuid,total:61,request_id:row.request_id,session_id:row.session_id};
    await this.awaitObservedReads('mask-cell-page-complete');
    return chip;
  }
  async maskDialog() {
    await this.page.locator('.inspector-more:visible').getByRole('button',{name:'More',exact:true}).click();
    await this.page.getByRole('button',{name:'Import mask file…',exact:true}).click();
    const dialog=this.page.locator('dialog.selection-mask-dialog[open]:visible');
    await dialog.getByRole('heading',{name:'Protocol selection mask',exact:true}).waitFor();
    return dialog;
  }
  async closeMask(dialog) {
    await dialog.getByRole('button',{name:'Done',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
  }
  async saveMask(name) {
    const dialog=await this.maskDialog(),filename=path.join(this.downloads,name);
    assert.ok(within(this.downloads,filename));await assert.rejects(fs.lstat(filename),{code:'ENOENT'});
    const owner=await rendererId(this.app,this.page),origin=new URL(this.page.url()).origin;
    assert.ok(Number.isInteger(owner)&&owner>0);assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
    const url=origin+'/api/protocols/'+this.protocol+'/masks/export';
    await this.app.evaluate(armMaskDownload,{owner,url,filename});
    await this.awaitObservedReads('before-mask-download');
    const start=this.requestSequence;
    this.assertActive();await dialog.getByRole('button',{name:'Save JSON mask',exact:true}).click();
    const row=await this.maskResponse(start,'/masks/export');
    assert.equal(row.status,200);
    assert.deepEqual(canonicalMask(row.value),canonicalMask(this.expectedMask));
    const result=await this.app.evaluate(()=>global.__organizationMask,undefined,{timeout:this.budget(60000)});
    assert.deepEqual(result,{state:'completed',path:filename,url,owner});
    await regularFile(filename,this.downloads);
    assert.ok((await fs.stat(filename)).size<=65536);
    const bytes=await fs.readFile(filename);
    assert.deepEqual(canonicalMask(JSON.parse(bytes)),canonicalMask(this.expectedMask));
    this.hashes[name]=sha(bytes);
    this.receipt.mask_downloads.push({...result,request_id:row.request_id,session_id:row.session_id,sha256:sha(bytes)});
    await this.awaitObservedReads('mask-download-complete');
    await this.closeMask(dialog);
  }
  async refreshMaskRevision() {
    // Curation overlays do not refresh Inspector's raw page revision. Import
    // uses that raw token. Navigate off the page containing ordinal 61 and
    // require the new anchor read before opening the file chooser.
    const after=this.requestSequence,id=this.oracle.epochs[0].uuid;
    await this.focusMaskEpoch(0,true);
    const row=await this.maskResponse(after,'/epochs',r=>{
      const query=new URL(r.url).searchParams;
      return query.get('anchor_uuid')===id&&!query.has('cell_uuid');
    });
    assert.equal(row.status,200);assert.equal(row.value.total,63);
    assert.equal(row.value.query_revision,this.state.query_revision);
    assert.ok(row.value.epochs.some(e=>e.epoch_uuid===id&&e.curation.reviewed===true));
    this.receipt.import_page={request_id:row.request_id,session_id:row.session_id,
      anchor_uuid:id,query_revision:row.value.query_revision};
  }
  async submitMask(name,error,local=false) {
    const filename=path.join(this.downloads,name),dialog=await this.maskDialog();
    const bytes=await fs.readFile(await regularFile(filename,this.downloads));
    assert.equal(sha(bytes),this.hashes[name]);
    const row=await this.maskWrite('/masks/import',async()=>{
      const [chooser]=await Promise.all([this.page.waitForEvent('filechooser'),
        dialog.getByRole('button',{name:'Import JSON mask',exact:true}).click()]);
      this.assertActive();await chooser.setFiles(filename);
      if(error)await dialog.getByRole('alert').and(this.page.getByText(error,{exact:true})).waitFor();
      else await dialog.locator('.tag-import-success').filter({hasText:'Imported '+name}).waitFor();
    },local);
    if(row) {
      assert.deepEqual(row.posted,{mask:JSON.parse(bytes),query_revision:this.state.query_revision});
      assert.equal(row.status,error?400:200);
      if(error)assert.equal(row.value.error,error);
      else {
        assert.equal(row.value.event_uuid,null);assert.equal(row.value.imported_count,63);
        assert.equal(row.value.included_count,61);assert.notEqual(row.value.query_revision,this.state.query_revision);
      }
    }
    assert.equal(await fileSha(filename),this.hashes[name]);
    await this.closeMask(dialog);
    return row;
  }
  async maskRoundtrip() {
    this.receipt.mask_downloads=[];this.hashes={};
    assert.match(this.protocol,/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
    this.expectedMask={format:'recording-selection-mask',version:1,protocol_uuid:this.protocol,
      source_revisions:[this.fixtureReceipt.h5_sha256],
      epochs:this.oracle.epochs.map(({uuid,ordinal})=>({epoch_uuid:uuid,included:ordinal!==59&&ordinal!==61}))};
    this.state=await this.maskSnapshot();
    assert.ok(this.state.epochs.every(e=>e.included===true&&e.reviewed===false&&e.revision===0));
    const snaps=this.snapshots={initial:this.state};
    await this.curateMask(0,{review_state:'approved'});snaps.reviewed=this.state;
    for(const n of [59,61])await this.curateMask(n,{included:false});
    snaps.before=this.state;
    const chip=await this.restrictMaskCell();
    await this.saveMask('mixed-before.json');
    await this.awaitObservedReads('before-mask-cell-unrestrict');
    await chip.click();await chip.waitFor({state:'hidden'});
    await this.awaitObservedReads('before-mask-split-tree');
    await this.page.getByRole('button',{name:'Split tree',exact:true}).click();
    for(const n of [59,61])await this.curateMask(n,{included:true});
    snaps.restored=this.state;
    await this.refreshMaskRevision();
    const imported=await this.submitMask('mixed-before.json');
    const expected=structuredClone(this.state);expected.query_revision=imported.value.query_revision;
    for(const n of [59,61]){expected.epochs[n].included=false;expected.epochs[n].revision++;}
    this.state=snaps.after=await this.maskSnapshot();assert.deepEqual(this.state,expected);
    for(const n of [59,61])await this.focusMaskEpoch(n,false);
    await this.saveMask('mixed-after.json');
    const refusals=[];
    for(const [reason,body,error,local] of negativeMasks(this.expectedMask)) {
      const name='negative-'+reason+'.json';
      await fs.writeFile(path.join(this.downloads,name),body,{flag:'wx',mode:0o600});
      this.hashes[name]=sha(body);
      const response=await this.submitMask(name,error,local);
      snaps[reason]=await this.maskSnapshot();assert.deepEqual(snaps[reason],snaps.after);
      refusals.push({reason,error,status:response?.status??'local',request_id:response?.request_id??null});
    }
    await this.saveMask('mixed-final.json');
    return {writes:this.maskWrites,refusals,excluded_ordinals:[59,61],reviewed_ordinals:[0]};
  }
  async maskReopen() {
    try{
      await this.reopenProject();
      this.snapshots.reopened=await this.maskSnapshot();
      assert.deepEqual(this.snapshots.reopened,{...this.snapshots.after,query_revision:this.snapshots.reopened.query_revision});
      this.reopened=true;await this.openInspection();
      for(const n of [59,61])await this.focusMaskEpoch(n,false);
      await this.focusMaskEpoch(0,true);
      await this.page.getByText('Optional review marker · Reviewed',{exact:true}).waitFor();
      await this.saveMask('mixed-reopened.json');
      await this.projectOwnership();
      return {same_project_uuid:true,new_session:true,included:61,reviewed:1};
    }finally{
      if(this.reopenTraces?.root)await this.reopenTraces.root.dispose();
    }
  }
  async maskReadback(phase) {
    await this.recheckBindings();assert.deepEqual(this.receipt.failures,[]);
    const dir=path.join(this.args.output,'mask-'+phase),expected=dir+'-expected.json',output=dir+'-result.json';
    await fs.mkdir(dir,{mode:0o700});
    const snapshots=JSON.stringify(this.snapshots);
    await fs.writeFile(path.join(dir,'snapshots.json'),snapshots,{flag:'wx',mode:0o600});
    for(const [name,hash] of Object.entries(this.hashes)) {
      const file=await regularFile(path.join(this.downloads,name),this.downloads);
      assert.equal(await fileSha(file),hash);
      await fs.copyFile(file,path.join(dir,name),fs.constants.COPYFILE_EXCL);
    }
    const ids={project_uuid:this.project,protocol_uuid:this.protocol,profile_uuid:this.profile};
    const artifact_sha256={...this.hashes,'snapshots.json':sha(snapshots)};
    const bytes=JSON.stringify({scenario:MASK,phase,...ids,tag:this.tag,artifact_sha256,
      oracle_sha256:this.fixtureReceipt.oracle_sha256,h5_sha256:this.fixtureReceipt.h5_sha256,
      checker_sha256:this.gate.harness_files[CHECKER],source_revisions:[this.fixtureReceipt.h5_sha256],
      excluded_ordinals:[59,61],reviewed_ordinals:[0]});
    await fs.writeFile(expected,bytes,{flag:'wx',mode:0o600});
    await run(this.python,['-I','-B',path.join(ROOT,CHECKER),'--oracle',this.oraclePath,
      '--expected',expected,'--artifacts',dir,'--output',output],{env:this.env,timeout:this.budget(60000),maxBuffer:1024*1024});
    const result=JSON.parse(await fs.readFile(output,'utf8'));
    assert.deepEqual(result,{status:'passed',phase,scenario:MASK,...ids,epochs:63,included:61,
      artifact_sha256,expected_sha256:sha(bytes)});
    if(this.inclusion) {
      this.inclusionMaskEvidence??={};
      this.inclusionMaskEvidence[phase]={directory:dir,expected,output,expected_sha256:sha(bytes),result_sha256:await fileSha(output)};
    }
    return result;
  }
  async saveDownload(filename,format,click,mode='full63') {
    assert.ok(['full63',INCLUSION].includes(mode),'Closed export membership mode required');
    if(mode===INCLUSION)assert.ok(this.inclusion&&this.gate.version===6,'Included downloads require v6 admission');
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
    assert.equal(receipt.format,format);assert.equal(receipt.epoch_count,mode===INCLUSION?61:63);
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
  async includedExportWrite(format,summary,splitOrder,click) {
    assert.equal(this.inclusion,true);assert.ok(!this.inclusionAction);
    await this.awaitObservedReads('before-included-export-write');this.assertActive();assert.deepEqual(this.receipt.failures,[]);
    const action=this.inclusionAction={url:new URL(`/api/protocols/${this.protocol}/exports`,this.page.url()).href};
    const after=this.requestSequence,session=this.session,page=this.page;
    try {
      this.assertActive();await click();
      const row=await this.poll(()=>{
        assert.deepEqual(this.receipt.failures,[]);
        return this.responses.find(row=>row.request_id>after&&row.inclusion_page===page&&row.session_id===session&&
          !row.controller_read&&row.url===action.url&&row.request_id===action.write?.request_id&&
          this.maskReadComplete(this.maskRequestStates.get(row.request_id)));
      },{timeout:90000});
      assert.equal(this.page,page);assert.equal(this.session,session);assert.equal(row.status,201);
      const expected={format,review_policy:'include_unreviewed',filters:{},query_revision:summary.query_revision,
        split_order:splitOrder.join(', '),name:'Synthetic included '+format,
        ...(summary.annotation_generation?{annotation_generation:summary.annotation_generation}:{})};
      assert.deepEqual(row.posted,expected,'Included export must use the actual whole-scope summary authority');
      this.receipt.included_export_requests??=[];
      this.receipt.included_export_requests.push({request_id:row.request_id,session_id:row.session_id,format,
        query_revision:summary.query_revision,status:201,filters:{},review_policy:'include_unreviewed',split_order:expected.split_order});
      return row.value;
    }finally{this.inclusionAction=null;}
  }
  async assertInclusionState() {
    const state=await this.maskSnapshot();
    assert.deepEqual(state,{...this.snapshots.after,query_revision:state.query_revision},'Export changed fixed inclusion/review/curation state');
    return {epochs:63,included:61,excluded:2,reviewed:1,shared_targets_sha256:this.receipt.shared_targets_sha256};
  }
  async includedExports() {
    await this.awaitObservedReads('before-included-exports');
    await this.assertInclusionState();const exports={};this.inclusionSummaryActive=true;
    for(const [format,radio,filename] of [['wheeler-sqlite',/Wheeler SQL database/,'included-recordings.sqlite'],
      ['matlab-mat',/MATLAB data \(\.mat\)/,'included-recordings.mat']]) {
      await this.awaitObservedReads('before-included-export-dialog');
      const after=this.requestSequence;
      await this.page.getByRole('button',{name:'Export',exact:true}).first().click();
      const dialog=this.page.getByRole('dialog',{name:'Export protocol',exact:true});
      await this.awaitObservedReads('before-included-format-choice');
      await dialog.getByRole('radio',{name:radio}).check();
      await this.awaitObservedReads('before-included-whole-scope');
      await dialog.getByRole('button',{name:'All protocol recordings',exact:true}).click();
      await this.awaitObservedReads('before-included-policy');
      await dialog.getByRole('combobox',{name:'Export membership policy',exact:true}).selectOption('include_unreviewed');
      await dialog.getByRole('textbox',{name:'Export name',exact:true}).fill('Synthetic included '+format);
      const summary=await this.poll(()=>{
        assert.deepEqual(this.receipt.failures,[]);
        return this.responses.filter(row=>row.request_id>after&&row.inclusion_page===this.page&&row.session_id===this.session&&
          !row.controller_read&&row.path===`/api/protocols/${this.protocol}`&&row.method==='GET'&&!new URL(row.url).search&&
          this.maskReadComplete(this.maskRequestStates.get(row.request_id))).at(-1);
      });
      assert.equal(summary.status,200);assert.ok(typeof summary.value.query_revision==='string'&&summary.value.query_revision);
      for(const [key,expected] of Object.entries({epochs:63,included:61,excluded:2,cells:2}))assert.equal(summary.value.counts[key],expected);
      for(const [label,value] of [['Matching epochs','63'],['Marked for export','61'],['Excluded from export','2'],['Ready to export','61']])
        assert.equal(await dialog.getByText(label,{exact:true}).locator('..').locator('dd').textContent(),value);
      await dialog.getByRole('heading',{name:'Export scope · 2 matching cells',exact:true}).waitFor();
      const layout=await this.api(`/api/protocols/${this.protocol}/tree-layout`);
      assert.ok(Array.isArray(layout.split_order)&&layout.split_order.length&&layout.split_order.every(value=>typeof value==='string'&&value));
      exports[format]={...await this.saveDownload(path.join(this.downloads,filename),format,()=>this.includedExportWrite(
        format,summary.value,layout.split_order,()=>dialog.getByRole('button',{name:'Save & export 61 epochs',exact:true}).click()),INCLUSION),format,filename};
      await this.awaitObservedReads('included-export-download-complete');
      await dialog.getByRole('button',{name:'Close protocol export',exact:true}).click();
      await this.assertInclusionState();
      await this.awaitObservedReads('included-export-state-verified');
    }
    this.inclusionSummaryActive=false;this.inclusionExports=exports;
    assert.equal(new Set(Object.values(exports).map(row=>row.dataset_uuid)).size,2);
    return {source_epochs:63,included_epochs:61,samples_per_format:15616,formats:exports};
  }
  async inclusionReadback(phase) {
    await this.recheckBindings();await this.assertInclusionState();
    const dir=path.join(this.args.output,'inclusion-'+phase);await fs.mkdir(dir,{mode:0o700});
    const mask=this.inclusionMaskEvidence[phase],final=phase==='first'?'mixed-final.json':'mixed-reopened.json';
    const copy=async(source,name,hash)=>{
      await regularFile(source);assert.equal(await fileSha(source),hash);
      const target=path.join(dir,name);await fs.copyFile(source,target,fs.constants.COPYFILE_EXCL);
      assert.equal(await fileSha(target),hash);
    };
    await copy(this.args.gate,'gate.json',this.receipt.gate_sha256);
    await copy(path.join(this.args['fixture-directory'],'fixture-receipt.json'),'fixture-receipt.json',this.receipt.fixture_receipt_sha256);
    await copy(mask.expected,'mask-expected.json',mask.expected_sha256);await copy(mask.output,'mask-result.json',mask.result_sha256);
    const maskSpec=JSON.parse(await fs.readFile(mask.expected,'utf8'));
    await copy(path.join(mask.directory,'snapshots.json'),'snapshots.json',maskSpec.artifact_sha256['snapshots.json']);
    await copy(path.join(mask.directory,final),final,this.hashes[final]);
    assert.equal(sha(this.inclusionSharedTargets),this.receipt.shared_targets_sha256);
    await fs.writeFile(path.join(dir,'shared-targets.json'),this.inclusionSharedTargets,{flag:'wx',mode:0o600});
    const exports={};
    for(const [format,item] of Object.entries(this.inclusionExports)) {
      await copy(path.join(this.downloads,item.filename),item.filename,item.sha256);
      exports[format]={format,dataset_uuid:item.dataset_uuid,event_uuid:item.event_uuid,epoch_count:61,
        artifact_sha256:item.sha256,filename:item.filename};
    }
    const spec={format:'disco-organization-inclusion-expectation',version:1,scenario:INCLUSION,phase,
      candidate_commit:this.gate.candidate_commit,harness_commit:this.gate.harness_commit,gate_sha256:this.receipt.gate_sha256,
      bundle_inventory_sha256:this.initial.sha256,checker_sha256:this.gate.harness_files['tools/organization_e2e_readback.py'],
      oracle_sha256:this.fixtureReceipt.oracle_sha256,fixture_receipt_sha256:this.receipt.fixture_receipt_sha256,h5_sha256:this.fixtureReceipt.h5_sha256,
      project_uuid:this.project,protocol_uuid:this.protocol,profile_uuid:this.profile,tag:this.tag,excluded_ordinals:[59,61],reviewed_ordinals:[0],
      source_revisions:[this.fixtureReceipt.h5_sha256],mask_expected_sha256:mask.expected_sha256,mask_result_sha256:mask.result_sha256,
      final_mask_sha256:this.hashes[final],shared_targets_sha256:this.receipt.shared_targets_sha256,exports};
    const expected=path.join(dir,'expectation.json'),output=path.join(dir,'result.json'),bytes=JSON.stringify(spec);
    await fs.writeFile(expected,bytes,{flag:'wx',mode:0o600});
    await run(this.python,['-I','-B',path.join(ROOT,'tools/organization_e2e_readback.py'),'--scenario',INCLUSION,'--expectation',expected,
      '--oracle',this.oraclePath,'--sqlite',path.join(dir,'included-recordings.sqlite'),'--mat',path.join(dir,'included-recordings.mat'),
      '--project-root',this.projectPath,'--projects-root',this.projects,'--project-uuid',this.project,'--source-sha256',this.fixtureReceipt.h5_sha256,
      '--tag',this.tag,'--profile-uuid',this.profile,'--output',output],{env:this.env,timeout:this.budget(60000),maxBuffer:1024*1024});
    const result=JSON.parse(await fs.readFile(output,'utf8'));
    assert.equal(result.status,'passed');assert.equal(result.scenario,INCLUSION);assert.equal(result.phase,phase);
    assert.equal(result.expected_sha256,sha(bytes));assert.equal(result.epochs,61);assert.equal(result.samples_per_format,15616);
    assert.equal(result.source_epochs,63);assert.equal(result.source_samples,16128);assert.equal(result.all_samples_exact,true);
    assert.equal(result.sqlite_sha256,exports['wheeler-sqlite'].artifact_sha256);assert.equal(result.mat_sha256,exports['matlab-mat'].artifact_sha256);
    return result;
  }
  async inclusionReopen() {
    const reopened=await this.maskReopen();await this.assertInclusionState();
    const exports=(await this.api('/api/exports')).exports;assert.equal(exports.length,2);
    for(const [format,expected] of Object.entries(this.inclusionExports)) {
      const actual=exports.find(row=>row.dataset_uuid===expected.dataset_uuid);assert.ok(actual);
      assert.equal(actual.format,format);assert.equal(actual.epoch_count,61);assert.equal(actual.artifact_sha256,expected.sha256);
      assert.equal(actual.protocol_uuid,this.protocol);assert.equal(actual.project_uuid,this.project);
      assert.deepEqual(actual.source_revisions,[this.fixtureReceipt.h5_sha256]);
      assert.equal(await fileSha(path.join(this.downloads,expected.filename)),expected.sha256);
    }
    return {...reopened,same_two_export_artifacts:true,exported_epochs:61};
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
  async quit(fault=false) {
    assert.ok(this.process&&this.app);
    const exit=this.process.exitCode!==null?Promise.resolve(this.process.exitCode):new Promise(resolve=>this.process.once('exit',resolve));
    const quitDeadline=Date.now()+45000;
    const waitBounded=promise=>Promise.race([promise,delay(Math.max(1,quitDeadline-Date.now())).then(()=>{throw Error('Ordinary quit deadline; fixture retained');})]);
    if(!this.quitRequested) {
      if(this.owner)await this.owner.beginQuitObservation();
      this.quitStarted=Date.now();this.quitRequested=true;this.app.markQuitRequested();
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
    let faultExit;
    if(fault){
      try{await this.recoveryScans.settle();}
      finally{this.receipt.recovery_scans=this.recoveryScans.evidence();}
      faultExit=await require('./organization-recovery-readback.cjs').faultExit(this);
    }
    else await assert.rejects(fs.lstat(path.join(this.userData,'desktop-service.json')),{code:'ENOENT'});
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
    return {...ownership,...admission,exit_code:0,root_service_record_removed:!fault,...(fault?{fault_exit:faultExit}:{}),quit_transport_errors:quitTransportErrors};
  }
  async reopenProject() {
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
    if(this.reopenTraces)await this.bindReopenDocument();
    assert.equal((await this.api('/api/projects')).current_project_uuid,this.project);
    await this.projectReady();
    await this.projectOwnership();
    await showProjectSidebar(this.page);
    await this.page.getByRole('button',{name:'Project overview',exact:true}).waitFor({timeout:this.budget(90000)});
    const profiles=await this.api('/api/annotation-profiles');assert.equal(profiles.selected_profile_uuid,this.profile);
  }
  async reopen() {
    try{
      await this.reopenProject();
      await this.verifyTags();const exports=(await this.api('/api/exports')).exports;assert.equal(exports.length,2);
      this.reopened=true;await this.openInspection();
      const reopened_epoch_page=await this.restoreReopenedEpochPage();
      await this.trace();await this.projectOwnership();return {same_project_uuid:true,new_session:true,tags_and_exports_persisted:true,trace_exact:true,reopened_epoch_page};
    }finally{
      if(this.reopenTraces?.root)await this.reopenTraces.root.dispose();
    }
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
    if(initialGate?.version>=2&&typeof initialGate.candidate_source_root==='string'&&path.isAbsolute(initialGate.candidate_source_root))
      protectedRoots.push(initialGate.candidate_source_root);
    if(initialGate?.version===5) {
      protectedRoots.push(this.args['fixture-directory']);
      if(typeof initialGate.second_fixture?.directory==='string'&&path.isAbsolute(initialGate.second_fixture.directory))
        protectedRoots.push(initialGate.second_fixture.directory);
    }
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
        ['project',()=>this.createProject()],...(this.recovery?[
          ['interrupted-import',()=>this.importBarrierFeasibility()],['first-quit',()=>this.quit(true)],
          ['recovery-reopen',()=>this.recoveryReopen()]]:[[this.barrier?'import-barrier-feasibility':this.writer?'writer-drain-import':'import',()=>this.importRecording()]]),
        ...(this.boundary?[
          ['pin-main',()=>this.boundary.pin()],['live-selection',()=>this.boundary.live('live-first')],
          ['second-import',()=>this.boundary.importSecond()],['unchanged-main',()=>this.boundary.mainSnapshot()],
          ['frozen-browse',()=>this.boundary.frozen('frozen-first')],['main-return',()=>this.boundary.live('main-return')],
          ['frozen-return',()=>this.boundary.frozen('frozen-return')],['first-quit',()=>this.quit()],
          ['boundary-reopen',()=>this.boundary.reopen()]
        ]:[['pages',()=>this.pages()],
        ['tree-selection',()=>this.treeSelection()],['trace',()=>this.trace()],['group-save',()=>this.groupSave()],
        ...(this.recovery?[
          ['export',()=>this.exports()],['readback',()=>this.readback('readback')],
          ['verify-tags',async()=>{await this.verifyTags();await this.projectOwnership();return {verified:true};}]
        ]:this.inclusion?[
          ['inclusion-mask-state',()=>this.maskRoundtrip()],['mask-readback',()=>this.maskReadback('first')],
          ['included-export',()=>this.includedExports()],['included-readback',()=>this.inclusionReadback('first')],
          ['first-quit',()=>this.successfulQuit()],['inclusion-reopen',()=>this.inclusionReopen()],
          ['reopened-mask-readback',()=>this.maskReadback('reopened')],['reopened-included-readback',()=>this.inclusionReadback('reopened')]
        ]:this.mask?[
          ['mask-roundtrip',()=>this.maskRoundtrip()],['mask-readback',()=>this.maskReadback('first')],
          ['first-quit',()=>this.successfulQuit()],['mask-reopen',()=>this.maskReopen()],
          ['reopened-mask-readback',()=>this.maskReadback('reopened')]
        ]:[['export',()=>this.exports()],['readback',()=>this.readback('readback')],['first-quit',()=>this.quit()],
        ['reopen',()=>this.reopen()],['reopened-readback',()=>this.readback('reopened-readback')]])]),['final-quit',()=>this.mask?this.successfulQuit():this.quit()],
        ['immutability',async()=>{await this.recheckBindings();assert.equal((await inventory(this.bundle)).sha256,this.initial.sha256);
          assert.equal((await inventory(this.frontDoor)).sha256,this.initial.sha256);
          assert.equal((await inventory(this.gate.candidate_bundle)).sha256,this.initial.sha256);
          assert.equal(await fileSha(this.input),this.fixtureReceipt.h5_sha256);assert.equal(await fileSha(this.managedSource),this.fixtureReceipt.h5_sha256);
          const extra=this.boundary?await this.boundary.immutability():{};
          assert.deepEqual(this.receipt.failures,[]);return {bundle_and_sources_unchanged:true,...extra};}]])await this.step(name,fn);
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
  // A failed initial capture can race the backend's private bind receipt.
  // Keep this error terminal. Use only the otherwise unused diagnostic slot
  // to let the already-started launcher reach its normal navigation.
  async failedLaunchTiming(timeout) {
    const hint=failedBindings.get(this);
    failedBindings.delete(this);
    if(!hint)return;
    const {app,browser,owner,service,rootPid,rootCreated,backendCreated,read}=hint;
    const end=Math.min(Date.now()+timeout,this.deadline,Date.parse(this.gate.valid_until));
    const current=()=>{
      if(!(Date.now()<end&&this.abort&&this.receipt.status==='failed'&&
        this.receipt.checks.find(item=>item.name==='launch')?.status==='failed'&&
        this.receipt.checks.find(item=>item.name==='project')?.status==='unrun'&&
        !this.receipt.failures.some(row=>['controller-interrupt','total-deadline'].includes(row.kind))&&
        !this.quitRequested&&!app.quitRequested&&!app.quitDelivered&&!app.exit&&!this.page&&!this.session&&
        !this.project&&!this.firstSession&&this.app===app&&app.inspector&&app.attached&&app.browser===browser&&
        hint.observer&&owner.observationSession===hint.observer&&
        this.process===app.child&&app.child.pid===rootPid&&app.child.exitCode===null&&app.child.signalCode===null&&
        this.owner===owner&&app.owner===owner&&owner.observationPhase==='work'&&owner.rootPid===rootPid&&
        owner.rootCreated===rootCreated&&app.rootCreated===rootCreated&&browser.isConnected()))return false;
      const rows=owner.snapshot();
      const matches=(pid,ppid,birth,exe)=>{
        const hits=rows.filter(row=>row.pid===pid),row=hits[0];
        return hits.length===1&&row.ppid===ppid&&row.created===birth&&row.executable===exe&&
          row.isolation.HOME===this.home&&(row.isolation.RIEKE_PREFERENCES_DIR??path.join(this.home,'.rieke-os'))===this.preferences;
      };
      return Number.isFinite(rootCreated)&&rootCreated>0&&Number.isFinite(backendCreated)&&backendCreated>=rootCreated&&
        matches(rootPid,process.pid,rootCreated,path.join(this.bundle,'Contents/MacOS/Disco'))&&
        matches(service.pid,rootPid,backendCreated,service.executable);
    };
    if(!current())return;
    let timer,tick,wake;
    const controller=new AbortController();
    const watch=async()=>{
      const target='http://127.0.0.1:'+service.port+'/';
      while(!controller.signal.aborted&&current()){
        const descriptor=await read(controller.signal);
        if(controller.signal.aborted||Date.now()>=end)return 'expired';
        if(!current())return;
        assert.deepEqual(descriptor,service);
        const pages=browser.contexts().flatMap(context=>context.pages());
        const urls=pages.map(page=>page.mainFrame().url());
        const candidates=urls.filter(url=>url!=='about:blank'&&!url.startsWith('file:'));
        if(candidates.length)return candidates.length===1&&candidates[0]===target?'launcher-frame':'ambiguous';
        await new Promise(resolve=>{wake=resolve;tick=setTimeout(resolve,50);});
      }
      if(Date.now()>=end)return 'expired';
    };
    try {
      return await Promise.race([watch(),new Promise(resolve=>{
        timer=setTimeout(()=>resolve('expired'),Math.max(1,end-Date.now()));
      })]);
    }finally{controller.abort();clearTimeout(timer);clearTimeout(tick);wake?.();}
  }
  async captureFailureDiagnostics({timeout=5000}={}) {
    assert.ok(Number.isFinite(timeout)&&timeout>0&&timeout<=5000,'Bounded failure diagnostic timeout required');
    const policy={screenshot_withheld:true,screenshot_policy:'Failure diagnostics collect sanitized DOM only'};
    if(!this.app||!this.page){
      if(failedBindings.has(this)){
        try{this.receipt.failed_launch_timing=await this.failedLaunchTiming(timeout)||'skipped';}
        catch{this.receipt.failed_launch_timing='skipped';}
      }
      return {status:'unavailable',reason:'No bound owned page',...policy};
    }
    const end=Date.now()+timeout,controller=new AbortController(),domName='failure-visible-page.json';
    let timer,writeStarted=false,boundary;
    const remaining=()=>{assert.ok(!controller.signal.aborted&&Date.now()<end,'Failure diagnostic deadline');return Math.max(1,end-Date.now());};
    const operation=(async()=>{
      if(this.boundary){
        try{writeStarted=true;const saved=await this.boundary.diagnostics.persist(this.args.output,{signal:controller.signal});remaining();boundary=saved;}
        catch{boundary={status:'unavailable',unsealed_artifact:'task05-refusal-ledger.json'};}
        remaining();
      }
      const captured=await this.app.captureFailurePage(this.page,{timeout:remaining()});
      remaining();
      const dom=Buffer.from(JSON.stringify(captured.dom,null,2)+'\n');
      writeStarted=true;
      await fs.writeFile(path.join(this.args.output,domName),dom,{flag:'wx',mode:0o600,signal:controller.signal});
      remaining();
      const digest=sha(dom);remaining();
      return {status:'captured',renderer_id:captured.renderer_id,dom:{path:domName,sha256:digest},...(boundary?{boundary}:{}),...policy};
    })();
    try {
      return await Promise.race([operation,new Promise((_,reject)=>{
        timer=setTimeout(()=>{controller.abort();reject(Error('Failure diagnostic deadline'));},timeout);
      })]);
    }catch(error) {
      controller.abort();
      // Aborted writes may leave partial or late-completed bytes. Never hash or
      // qualify them, and never wait for them before the ordinary Quit attempt.
      return {status:'unavailable',message:safeMessage(error),...policy,...(boundary?{boundary}:{}),
        ...(writeStarted?{unsealed_artifacts:[{path:domName,reason:'Diagnostic write did not complete within its bound'},
          ...(this.boundary&&!boundary?.sha256?[{path:'task05-refusal-ledger.json',reason:'Ledger write not sealed within diagnostic bound'}]:[])]}:{})};
    }finally{clearTimeout(timer);}
  }
  async finishFailure(error) {
    if(this.finishing)return this.finishing;
    this.abort=true;
    this.finishing=(async()=>{
      this.receipt.status='failed';this.receipt.failures.push({kind:'workflow',message:error.message});await this.write();
      if(this.barrierControl&&!(this.recovery&&this.barrierSafeToQuit)) {
        try {this.receipt.barrier_helper_cleanup={status:'passed',evidence:await this.barrierControl.abort()};}
        catch(cleanup){this.receipt.barrier_helper_cleanup={status:'failed',message:safeMessage(cleanup),fixture_retained:this.root};}
        // A known terminal child may be observed without new UI mutations even
        // after the work deadline. Unknown/active children retain the live app.
        if(!this.recovery&&this.barrierAccepted&&!this.barrierSafeToQuit&&!this.barrierControl.terminalAttempted&&this.receipt.barrier_helper_cleanup.status==='passed') {
          try {this.receipt.barrier_terminal=await this.barrierControl.terminal(this.barrierAccepted.job_uuid,{failure:true});this.barrierSafeToQuit=true;}
          catch(cleanup){this.receipt.barrier_terminal={status:'unconfirmed',message:safeMessage(cleanup)};}
        }
        this.receipt.import_barrier=this.barrierControl.evidence();
        if(this.recovery)this.receipt.recovery_control=this.receipt.import_barrier;
        await this.write();
      }
      if(this.writerControl) {
        try {this.receipt.writer_helper_cleanup={status:'passed',evidence:await this.writerControl.abort()};}
        catch(cleanup){this.receipt.writer_helper_cleanup={status:'failed',message:safeMessage(cleanup),fixture_retained:this.root};}
        this.receipt.writer_control=this.writerControl.evidence();await this.write();
      }
      try {this.receipt.failure_diagnostics=await this.captureFailureDiagnostics();}
      catch(diagnostic) {this.receipt.failure_diagnostics={status:'unavailable',message:safeMessage(diagnostic)};}
      if(this.app) {
        try {
          assert.ok(!this.barrierControl||(this.recovery&&this.barrierSafeToQuit)||(this.receipt.barrier_helper_cleanup?.status==='passed'&&
            (!this.barrierImportAttempted||this.barrierSafeToQuit)),'Import barrier child/release uncertain; ordinary Quit refused');
          this.receipt.failure_cleanup={status:'passed',evidence:await this.quit()};
        }
        catch(cleanup) {this.receipt.failure_cleanup={status:'failed',message:safeMessage(cleanup),fixture_retained:this.root};}
        if(this.app){this.receipt.launcher_failure=this.app.evidence();this.receipt.instrumentation_cleanup=await this.app.disconnect();}
        if(this.receipt.writer_helper_cleanup?.status==='failed'&&this.receipt.failure_cleanup?.status==='passed')
          this.receipt.failure_cleanup={status:'failed',application:this.receipt.failure_cleanup.evidence,reason:'Writer helper cleanup unconfirmed',fixture_retained:this.root};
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

'use strict';
// D2 only. Read the recovered record itself before looking at the derived GET
// response. read_job() can report interruption even when recover_jobs() failed.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {constants, promises: fs} = require('node:fs');
const path = require('node:path');
const {strictJson} = require('./organization-writer-control.cjs');

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const COUNTS = {cells:2, epochs:63, responses:63, stimuli:0};
const DELTA = {sources_added:1, protocol_types_added:1, cells_added:2, epochs_added:63, responses_added:63, stimuli_added:0};
const ERROR = 'The import worker belongs to an earlier server session or is no longer active. Check Data stores and diagnostics before retrying; a child process may still be finishing.';
const WARNING = 'Catalog commit is confirmed; finalization needs reconciliation. Inspect diagnostics before retrying follow-up work.';
const LABEL = 'Imported · follow-up interrupted';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

async function document(filename, limit=65536) {
  assert.equal(await fs.realpath(filename),filename);
  const handle=await fs.open(filename,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const info=await handle.stat({bigint:true});
    assert.ok(info.isFile()&&info.nlink===1n&&info.uid===BigInt(process.getuid())&&info.size>0n&&info.size<=limit);
    const buffer=Buffer.alloc(Number(info.size)+1);
    assert.equal((await handle.read(buffer,0,buffer.length,0)).bytesRead,Number(info.size));
    const after=await fs.lstat(filename,{bigint:true});
    for(const key of ['dev','ino','nlink','size','mtimeNs','ctimeNs'])assert.equal(info[key],after[key]);
    const raw=buffer.subarray(0,-1);
    return {value:strictJson(raw),sha256:sha(raw)};
  } finally {await handle.close();}
}

async function onlyJson(directory,filename) {
  assert.equal(await fs.realpath(directory),directory);
  assert.deepEqual((await fs.readdir(directory)).filter(name=>name.endsWith('.json')),[filename]);
  return document(path.join(directory,filename));
}

function verifyInterrupted(row,job,progress,source) {
  assert.equal(row.owner_run_id,job.owner_run_id);
  assert.equal(row.source_sha256,job.source_sha256);
  assert.equal(row.source,source);
  assert.equal(row.managed_upload,true);
  assert.equal(row.retained_in_library,true);
  assert.equal(row.status,'interrupted');
  assert.ok(Number.isFinite(Date.parse(row.interrupted_at)));
  assert.equal(row.catalog_committed,true);
  assert.equal(row.requires_reconciliation,true);
  assert.equal(row.error,ERROR);
  assert.deepEqual(row.warnings??[],[]);
  for(const key of ['diagnostics','acknowledged','acknowledged_at','audit_write_error'])assert.ok(!Object.hasOwn(row,key));
  assert.deepEqual(row.progress,progress);
}

async function persisted(a,job,child) {
  const history=path.join(a.projectPath,'logs','app-jobs'),name=job.job_uuid+'.json';
  const file=await onlyJson(history,name),sidecar=await onlyJson(path.join(history,'progress'),name);
  const row=file.value,p=sidecar.value;
  const source=path.join(a.projects,'recordings',job.source_sha256,'synthetic.h5');
  verifyInterrupted(row,job,p,source);
  assert.equal(row.progress_path,path.join(history,'progress',name));
  assert.ok(!Object.hasOwn(row,'monitor_alive')&&!Object.hasOwn(row,'job_uuid'));
  if(job.progress_sha256!==undefined)assert.equal(job.progress_sha256,sidecar.sha256);
  assert.equal(p.version,1);
  assert.equal(p.pid,child.pid);assert.equal(p.process_created,child.created);
  assert.equal(p.stage,'complete');assert.equal(p.outcome,'completed');
  assert.equal(p.catalog_committed,true);assert.equal(p.commit_state,'committed');
  assert.ok(!p.error&&!p.progress_write_error);
  assert.deepEqual(p.counts,COUNTS);assert.deepEqual(p.catalog_delta,DELTA);
  const operation=path.basename(p.child_job_file,'.json');
  assert.match(operation,UUID);
  const childRoot=path.join(a.projectPath,'logs','imports');
  assert.equal(p.child_job_file,path.join(childRoot,operation+'.json'));
  const childLog=await onlyJson(childRoot,operation+'.json');
  assert.equal(childLog.value.status,'imported');assert.equal(childLog.value.source,source);
  const target=path.join(a.projectPath,'imports','synthetic-'+job.source_sha256.slice(0,12),'import-manifest.json');
  assert.equal(p.manifest,target);assert.equal(childLog.value.manifest,target);
  const manifest=await document(target,1024*1024),m=manifest.value;
  assert.equal(m.format,'recording-import');assert.equal(m.version,1);assert.equal(m.status,'imported');
  assert.equal(m.operation_uuid,operation);assert.equal(m.project_uuid,a.project);
  assert.equal(m.source_path,source);assert.equal(m.source_sha256,job.source_sha256);
  assert.equal(m.experiment_uuid,a.oracle.experiment_uuid);
  assert.equal(m.parser_sha256,a.fixtureReceipt.parser_preflight.parser_sha256);
  assert.deepEqual(m.counts,COUNTS);assert.deepEqual(m.catalog_delta,DELTA);
  assert.deepEqual(m.protocol_epoch_counts,{[a.oracle.protocol]:63});
  return {row,source,hashes:{job:file.sha256,progress:sidecar.sha256,child_job:childLog.sha256,manifest:manifest.sha256}};
}

function validateLive(live,job,disk) {
  assert.equal(live.job_uuid,job.job_uuid);assert.equal(live.monitor_alive,false);
  verifyInterrupted(live,job,disk.row.progress,disk.source);
  assert.equal(live.interrupted_at,disk.row.interrupted_at);
  assert.deepEqual(live.recording_storage,disk.row.recording_storage);
}

async function history(a,job,disk) {
  const page=a.page;
  const button=name=>page.getByRole('button',{name,exact:true});
  const rows=page.locator('details.import-history-row:visible');
  if(!await rows.count()) {
    await button('Data stores').click();
    await page.getByRole('heading',{name:'Data stores',exact:true}).waitFor();
    await page.locator('.data-stores:visible').getByRole('button',{name:'Import H5s',exact:true}).click();
  }
  await page.getByRole('heading',{name:'Import history',exact:true}).waitFor();
  const row=page.locator('details.import-history-row.is-failed[open]:visible');
  await row.waitFor({timeout:a.budget(20000)});
  assert.equal(await rows.count(),1);
  assert.equal(await page.locator('.import-page:visible .import-check-note, dialog.import-review-dialog[open]:visible').count(),0);
  assert.equal(await row.locator('.import-managed-storage').count(),0);
  for(const [selector,expected] of [['.import-history-filename','synthetic.h5'],['.import-history-result',LABEL],
      ['p[role="status"]',ERROR],['.import-name-warning',WARNING]]) {
    const field=row.locator(selector);
    assert.equal(await field.count(),1);assert.ok(await field.isVisible());
    assert.equal((await field.textContent()).trim(),expected);
  }
  const summary=row.locator('details > summary').filter({hasText:'Import evidence & diagnostic details'});
  const details=row.locator('details');
  if(await details.getAttribute('open')===null)await summary.click();
  const diagnostic=details.locator('pre');
  await diagnostic.waitFor();
  const text=await diagnostic.textContent();
  assert.ok(Buffer.byteLength(text)<=131072);
  validateLive(strictJson(Buffer.from(text)),job,disk);
  await a.screenshot('interrupted-import-history');
}

async function verifyRecovery(a,job,child,verifyManagedLibrary) {
  assert.match(job.job_uuid,UUID);assert.match(job.owner_run_id,UUID);
  assert.equal(job.source_sha256,a.fixtureReceipt.h5_sha256);
  assert.match(job.source_sha256,/^[0-9a-f]{64}$/);
  assert.ok(Number.isSafeInteger(child.pid)&&child.pid>1&&Number.isFinite(child.created)&&child.created>0);
  const {session,page}=a;
  assert.match(session,UUID);assert.match(a.firstSession,UUID);assert.notEqual(session,a.firstSession);
  assert.equal(a.projectPath,path.join(a.projects,'synthetic-project'));
  const forbidden=[];
  const observe=request=>{
    const route=new URL(request.url()).pathname;
    if(request.method()==='POST'&&(route==='/api/imports'||/^\/api\/jobs\/[^/]+\/acknowledge$/.test(route)))forbidden.push(true);
  };
  page.on('request',observe);
  try {
    const disk=await persisted(a,job,child);
    const {jobs}=await a.api('/api/jobs');
    assert.equal(jobs.length,1);validateLive(jobs[0],job,disk);
    assert.equal(typeof verifyManagedLibrary,'function');
    const managed=await verifyManagedLibrary({projectsRoot:a.projects,projectPath:a.projectPath,
      projectUuid:a.project,sourceSha256:job.source_sha256,storage:disk.row.recording_storage});
    assert.equal(managed.path,disk.source);
    const overview=await a.api('/api/overview');
    assert.equal(overview.sources.length,1);assert.equal(overview.protocols.length,1);
    assert.equal(overview.counts.epochs,63);assert.equal(overview.counts.cells,2);
    const source=overview.sources[0],protocol=overview.protocols[0].protocol_uuid;
    assert.match(protocol,UUID);
    assert.equal(source.source_sha256,job.source_sha256);
    assert.equal(source.experiment_uuid,a.oracle.experiment_uuid);
    assert.equal(source.metadata.uuid,a.oracle.experiment_uuid);
    assert.equal(source.metadata.label,a.oracle.root_label);
    assert.deepEqual(source.metadata.properties,a.oracle.root_properties);
    const detail=await a.api('/api/data-stores/'+job.source_sha256);
    assert.deepEqual(detail.parser.warnings,[{code:'experiment_identity_restored',parser_uuid:a.oracle.animal_uuid,source_uuid:a.oracle.experiment_uuid}]);
    const result=await a.api('/api/protocols/'+protocol+'/epochs?offset=0&limit=80');
    assert.equal(result.total,63);assert.equal(result.epochs.length,63);assert.ok(result.query_revision);
    const mapping=new Map(result.epochs.map(x=>[x.epoch_uuid,x.cell_uuid]));
    assert.equal(mapping.size,63);assert.equal(new Set(mapping.values()).size,2);
    assert.equal(new Set(a.oracle.epochs.map(x=>x.uuid)).size,63);
    for(const epoch of a.oracle.epochs)assert.equal(mapping.get(epoch.uuid),epoch.cell_uuid);
    await history(a,job,disk);
    assert.equal((await a.api('/api/projects')).current_project_uuid,a.project);
    assert.equal((await a.api('/api/annotation-profiles')).selected_profile_uuid,a.profile);
    assert.deepEqual((await persisted(a,job,child)).hashes,disk.hashes);
    assert.ok(a.page===page&&!page.isClosed()&&a.session===session&&!forbidden.length);
    a.assertActive();
    a.managedSource=managed.path;a.protocol=protocol;
    return {job_uuid:job.job_uuid,owner_run_id:job.owner_run_id,source_sha256:job.source_sha256,
      managed_library_uuid:managed.library_uuid,project_uuid:a.project,session_id:session,protocol_uuid:protocol,
      status:'interrupted',catalog_committed:true,requires_reconciliation:true,monitor_alive:false,
      interrupted_at:disk.row.interrupted_at,history_label:LABEL,diagnostics_verified:true,
      hashes:disk.hashes,epochs:63,cells:2,protocols:1,expected_restoration_warning:detail.parser.warnings};
  } finally {page.off('request',observe);}
}
// The interrupted renderer cannot flush while it awaits the vanished monitor.
// A view-only recovery marker is required here and forbidden on final Quit.
async function overviewDraft(a) {
  assert.match(a.project,UUID);
  assert.equal(a.projectPath,await fs.realpath(a.projectPath));
  const dir=path.join(a.userData,'scoped-views');
  const key=sha(JSON.stringify([a.project,a.projectPath,'view-v1']));
  assert.deepEqual(await fs.readdir(dir),[key]);
  const draft=await onlyJson(path.join(dir,key,'drafts'),a.project+'.json');
  const route=draft.value.value.route;
  assert.match(route.key,UUID);
  assert.deepEqual(draft.value,{format:'rieke-renderer-draft',version:1,projectId:a.project,
    value:{route:{page:'overview',key:route.key},sessions:[],protocolSessions:[],
      lastExplorerSession:null,lastStoresSession:null,sourceMerge:null}});
  return draft.sha256;
}
async function faultExit(a) {
  const bindings=a.receipt.recovery_service_bindings;
  assert.ok(a.recovery&&a.gate.version===8&&a.barrierSafeToQuit&&bindings.length===1);
  assert.equal(a.session,a.firstSession);assert.equal(bindings[0].session_id,a.session);
  assert.equal(a.receipt.recovery_result.retirement.session_id,a.session);
  assert.equal(a.receipt.recovery_result.retirement.clean_shutdown,true);
  assert.deepEqual(a.receipt.failures,[]);
  const saved=await overviewDraft(a);assert.equal(saved,a.receipt.initial_view_sha256);
  const {value:r,sha256}=await document(path.join(a.userData,'desktop-service.json'));
  const {pid,port,source_commit,application_version}=bindings[0];
  const runtime=path.join(a.bundle,'Contents/Resources/runtime');
  const at=r.quit.requested_at;
  assert.equal(new Date(at).toISOString(),at);
  assert.ok(Date.parse(at)>=a.quitStarted&&Date.parse(at)<=Date.now());
  const reason='The latest view could not be saved. The last saved view is retained.';
  assert.deepEqual(r,{pid,port,source_commit,application_version,session_id:a.session,
    executable:path.join(runtime,'python/bin/python3.11'),entry:path.join(runtime,'application/python/workspace_desktop.py'),
    services:[],bound:true,quit:{requested:true,state:'services_closed',requested_at:at,drafts_saved:false,reason}});
  const backend=await document(path.join(a.userData,'backend/desktop-services.json'));
  assert.deepEqual(backend.value,{version:1,services:[],database_operations:[]});
  return {clean:false,root_service_record_removed:false,services_closed:true,drafts_saved:false,
    reason,requested_at:at,registry_sha256:sha256,preserved_view_sha256:saved};
}

// ExternalTagSync polls every three seconds and on focus. Only unchanged()
// returns the cached idle result. A full scan can ingest messages even when
// its request is {}. The fresh project already has an exports directory.
function recoveryScans(a) {
  const {page,project,firstSession:session,barrierControl:control,receipt}=a;
  const {monitor,root,session_id,database}=control.binding;
  const {pid,port}=monitor;
  assert.ok(a.recovery&&a.gate.version===8&&a.gate.scenario==='interrupted-import-recovery-v1');
  assert.ok(session===a.session&&session===session_id&&control.projectUuid===project&&UUID.test(project)&&UUID.test(session));
  assert.ok(Number.isSafeInteger(pid)&&pid>1&&Number.isInteger(port)&&port>=1024&&port<=65535);
  assert.ok(root.pid!==pid&&root.port!==port);
  const origin='http://127.0.0.1:'+port,endpoint=origin+'/api/annotations/scan';
  const frame=page.mainFrame();
  const current=()=>a.page===page&&page.mainFrame()===frame&&a.project===project&&a.session===session&&
    a.firstSession===session&&new URL(page.url()).origin===origin;
  assert.ok(current());
  const pending=new Set(),seen=new WeakSet();
  let observed=0,idle=0,refused=0,failed=0;
  function fail(reason){
    if(!failed++)receipt.failures.push({kind:'unexpected-recovery-write',reason});
  }
  async function verify(request,delivery){
    const response=await request.response();
    if(!response){
      if(!delivery||request.failure()?.errorText!=='net::ERR_CONNECTION_REFUSED'||request.redirectedTo())
        return fail('scan-transport');
      // Provisional until settle() checks this monitor's actual retirement.
      refused++;return;
    }
    if(response.request()!==request||response.url()!==endpoint||response.status()!==200||response.fromServiceWorker())
      return fail('scan-response');
    const headers=response.headers();
    if(headers['x-disco-scan']!=='idle'||headers['content-type']?.split(';')[0]!=='application/json')
      return fail('scan-not-idle');
    if(await response.finished()||request.failure()||request.redirectedTo())return fail('scan-terminal');
    const bytes=await response.body();
    assert.ok(bytes.length<=2048);
    const value=strictJson(bytes),at=value.checked_at;
    assert.match(at,/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{6})?\+00:00$/);
    assert.ok(Number.isFinite(Date.parse(at)));
    assert.deepEqual({...value},{checked_at:at,revision:sha('[]'),exports:[],receipts:[],receipt_count:0,
      received_tag_count:0,latest_import:null});
    idle++;
  }
  function observe(owner,request,url){
    if(++observed>64)return fail('scan-bound');
    try{
      if(request.method()!=='POST'||url.href!==endpoint||request.url()!==endpoint)return fail('unexpected-route');
      if(owner!==page||!current()||request.frame()!==frame||request.isNavigationRequest()||
         request.resourceType()!=='fetch'||request.redirectedFrom()||seen.has(request)||pending.size)
        return fail('scan-owner');
      seen.add(request);
      const headers=request.headers();
      if(headers['content-type']!=='application/json'||headers['x-workspace-request']!=='1'||
          !request.postDataBuffer()?.equals(Buffer.from('{}')))return fail('scan-request');
      const task=verify(request,a.recoveryDeliveryRequested===true)
        .catch(()=>fail('scan-body')).finally(()=>pending.delete(task));
      pending.add(task);
    }catch{fail('scan-inspection');}
  }
  async function settle(){
    const end=Math.min(Date.now()+1500,a.deadline);
    while(pending.size&&!failed){
      const ms=end-Date.now();
      if(!(ms>0)){fail('scan-timeout');break;}
      let timer;
      try{
        await Promise.race([Promise.all([...pending]),new Promise(resolve=>{timer=setTimeout(resolve,ms);})]);
      }finally{clearTimeout(timer);}
    }
    if(refused){
      const result=receipt.recovery_result,r=result?.retirement,f=result?.fault;
      if(!(a.barrierSafeToQuit===true&&result?.state==='recovered'&&f?.monitor_pid===pid&&
          f.monitor_absent===true&&f.session_id===session&&f.project_uuid===project&&
          r?.session_id===session&&r.project_uuid===project&&r.job_uuid===receipt.recovery_job?.job_uuid&&
          UUID.test(r.job_uuid)&&f.job_uuid===r.job_uuid&&r.database_pid===database.pid&&f.database_pid===database.pid&&
          r.database_absent===true&&r.clean_shutdown===true&&r.stale_service_removed===true))
        fail('scan-retirement');
    }
    assert.ok(!failed&&!pending.size&&observed===idle+refused,'Recovery scan verification failed');
  }
  return {observe,settle,evidence:()=>({observed,idle,refused,failed,pending:pending.size})};
}
module.exports={verifyRecovery,overviewDraft,faultExit,recoveryScans};

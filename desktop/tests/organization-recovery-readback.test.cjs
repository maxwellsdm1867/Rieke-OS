'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {EventEmitter}=require('node:events');
const {randomUUID,createHash}=require('node:crypto');
const path=require('node:path');
const os=require('node:os');
const {verifyRecovery}=require('../e2e/organization-recovery-readback.cjs');

const sha=v=>createHash('sha256').update(v).digest('hex');
const save=async(file,value)=>{
  await fs.mkdir(path.dirname(file),{recursive:true});
  await fs.writeFile(file,JSON.stringify(value));
};
async function fixture(t) {
  const projects=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'disco-d2-inert-'));
  t.after(()=>fs.rm(projects,{recursive:true,force:true}));
  const projectPath=path.join(projects,'synthetic-project'),project=randomUUID(),library_uuid=randomUUID();
  const job={job_uuid:randomUUID(),owner_run_id:randomUUID(),source_sha256:sha('synthetic')};
  const child={pid:234,created:450000.021};
  const library=path.join(projects,'recordings'),hash=job.source_sha256,source=path.join(library,hash,'synthetic.h5');
  await fs.mkdir(path.dirname(source),{recursive:true});await fs.writeFile(source,'synthetic');
  await save(path.join(projectPath,'project.json'),{format:'recording-project',version:1,project_uuid:project});
  await save(path.join(library,'.disco-library.json'),{format:'disco-recording-library',version:1,library_uuid});
  await save(path.join(projects,'.disco-recordings.json'),{format:'disco-managed-recordings',version:2,
    recordings:{[hash]:{path:'recordings/'+hash+'/synthetic.h5',owner_kind:'library',owner_library_uuid:library_uuid,
      consumers:[{project_uuid:project,project_directory:'synthetic-project'}]}}});
  const monitor=path.join(projectPath,'logs/app-jobs',job.job_uuid+'.json');
  const sidecar=path.join(path.dirname(monitor),'progress',job.job_uuid+'.json');
  const operation=randomUUID(),childLog=path.join(projectPath,'logs/imports',operation+'.json');
  const manifest=path.join(projectPath,'imports','synthetic-'+hash.slice(0,12),'import-manifest.json');
  const cells=[randomUUID(),randomUUID()];
  const oracle={protocol:'protocol',experiment_uuid:randomUUID(),animal_uuid:randomUUID(),root_label:'sample',
    root_properties:{a:1},epochs:Array.from({length:63},(_,i)=>({uuid:randomUUID(),cell_uuid:cells[i%2]}))};
  const counts={epochs:63,cells:2,responses:63,stimuli:0};
  const catalog_delta={cells_added:2,epochs_added:63,responses_added:63,stimuli_added:0,sources_added:1,protocol_types_added:1};
  const progress={version:1,pid:child.pid,process_created:child.created,stage:'complete',outcome:'completed',
    catalog_committed:true,commit_state:'committed',manifest,child_job_file:childLog,counts,catalog_delta};
  job.progress_sha256=sha(JSON.stringify(progress));
  const row={source,owner_run_id:job.owner_run_id,status:'interrupted',interrupted_at:new Date().toISOString(),
    requires_reconciliation:true,catalog_committed:true,managed_upload:true,retained_in_library:true,
    recording_storage:{kind:'managed_library',verified:true,path:source,library_path:library,sha256:hash},
    error:'The import worker belongs to an earlier server session or is no longer active. Check Data stores and diagnostics before retrying; a child process may still be finishing.',
    progress,progress_path:sidecar,source_sha256:hash};
  const parser_sha256=sha('parser');
  const metadata={format:'recording-import',version:1,operation_uuid:operation,source_path:source,
    status:'imported',source_sha256:hash,project_uuid:project,experiment_uuid:oracle.experiment_uuid,parser_sha256,
    counts,catalog_delta,protocol_epoch_counts:{protocol:63}};
  await save(childLog,{status:'imported',manifest,source});
  await save(manifest,metadata);await save(monitor,row);await save(sidecar,progress);
  const live={...structuredClone(row),job_uuid:job.job_uuid,monitor_alive:false};
  const diagnostic=structuredClone(live),profile=randomUUID(),protocol=randomUUID();
  const api={
    '/api/jobs':{jobs:[live]},'/api/projects':{current_project_uuid:project},
    '/api/annotation-profiles':{selected_profile_uuid:profile},
    '/api/overview':{sources:[{source_sha256:hash,experiment_uuid:oracle.experiment_uuid,
      metadata:{uuid:oracle.experiment_uuid,label:oracle.root_label,properties:oracle.root_properties}}],
      protocols:[{protocol_uuid:protocol}],counts},
    ['/api/data-stores/'+hash]:{parser:{warnings:[{code:'experiment_identity_restored',parser_uuid:oracle.animal_uuid,source_uuid:oracle.experiment_uuid}]}},
    ['/api/protocols/'+protocol+'/epochs?offset=0&limit=80']:{query_revision:'q1',total:63,
      epochs:oracle.epochs.map(x=>({epoch_uuid:x.uuid,cell_uuid:x.cell_uuid}))}};
  const actions=[],page=new EventEmitter(),ui={
    '.import-history-filename':'synthetic.h5','.import-history-result':'Imported · follow-up interrupted',
    'p[role="status"]':row.error,'.import-name-warning':'Catalog commit is confirmed; finalization needs reconciliation. Inspect diagnostics before retrying follow-up work.'};
  const locator=name=>({
    getByRole:(_,o)=>locator(o.name),locator,filter:o=>locator(o.hasText),
    count:async()=>name.includes('connection')||name.includes('import-check-note')||name==='.import-managed-storage'?0:
      name==='details.import-history-row:visible'&&!actions.includes('Import H5s')?0:1,
    getAttribute:async()=>null,textContent:async()=>name==='pre'?JSON.stringify(diagnostic):ui[name],
    waitFor:async()=>{},isVisible:async()=>true,click:async()=>actions.push(name)
  });
  Object.assign(page,{locator,isClosed:()=>false,getByRole:(_,o)=>locator(o.name)});
  const a={projects,projectPath,project,page,oracle,profile,firstSession:randomUUID(),session:randomUUID(),
    fixtureReceipt:{h5_sha256:hash,parser_preflight:{parser_sha256}},
    assertActive(){},screenshot:async()=>{},budget:n=>n,api:async url=>api[url]};
  return {a,job,child,monitor,sidecar,manifest,metadata,childLog,source,row,api,live,diagnostic,ui,actions,protocol};
}

test('D2 verifies persisted recovery, visible warning and child catalog before entering inspection',async t=>{
  const f=await fixture(t),value=await verifyRecovery(f.a,f.job,f.child,require('../e2e/organization-acceptance.e2e.cjs').verifyManagedLibrary);
  assert.equal(value.requires_reconciliation,true);assert.equal(value.epochs,63);
  assert.equal(f.a.protocol,f.protocol);assert.equal(f.a.managedSource,f.source);
  assert.deepEqual(f.actions,['Data stores','Import H5s','Import evidence & diagnostic details']);
  assert.equal(f.a.page.listenerCount('request'),0);
});

for(const [label,change] of Object.entries({
  'synthetic status from GET only':f=>save(f.monitor,{...f.row,status:'validating'}),
  'old owner drift':f=>{f.job.owner_run_id=randomUUID();},
  'same session':f=>{f.a.session=f.a.firstSession;},
  'stale child':f=>{f.child.created++;},
  'uncommitted progress':f=>save(f.sidecar,{...f.row.progress,commit_state:'unknown'}),
  'changed pre-reopen hash':f=>{f.job.progress_sha256=sha('changed');},
  'duplicate child':f=>save(path.join(path.dirname(f.childLog),randomUUID()+'.json'),{}),
  'second monitor':f=>save(path.join(path.dirname(f.monitor),randomUUID()+'.json'),{}),
  'generic corrupt log':f=>{f.live.diagnostics={stage:'job_log'};},
  'acknowledgment':f=>{f.live.acknowledged=true;},
  'hidden admission':f=>{f.diagnostic.job_uuid=randomUUID();},
  'same UUID wrong progress':f=>{f.diagnostic.progress.pid++;},
  'warning missing':f=>{f.ui['.import-name-warning']='';},
  'foreign parser':f=>save(f.manifest,{...f.metadata,parser_sha256:sha('wrong')}),
  'foreign project':f=>save(f.manifest,{...f.metadata,project_uuid:randomUUID()}),
  'reimported delta':f=>save(f.manifest,{...f.metadata,catalog_delta:{sources_added:0}}),
  'modified H5':f=>fs.writeFile(f.source,'changed'),
  'linked sidecar':f=>fs.link(f.sidecar,f.sidecar+'.link'),
  'alias monitor path':async f=>{await fs.rename(f.monitor,f.monitor+'.orig');await fs.symlink(f.monitor+'.orig',f.monitor);},
  'duplicate epoch':f=>{const page=Object.values(f.api).find(x=>x.epochs);page.epochs[1]=page.epochs[0];},
  'wrong cell':f=>{const page=Object.values(f.api).find(x=>x.epochs);page.epochs[1].cell_uuid=page.epochs[0].cell_uuid;},
  'ack request':f=>{f.a.screenshot=async()=>f.a.page.emit('request',{method:()=>'POST',url:()=>'http://127.0.0.1/api/jobs/'+f.job.job_uuid+'/acknowledge'});},
  'reimport request':f=>{f.a.screenshot=async()=>f.a.page.emit('request',{method:()=>'POST',url:()=>'http://127.0.0.1/api/imports'});},
  'disk changed after UI':f=>{f.a.screenshot=async()=>save(f.monitor,{...f.row,acknowledged:true});}
}))test('D2 refuses '+label,async t=>{
  const f=await fixture(t);await change(f);
  await assert.rejects(verifyRecovery(f.a,f.job,f.child,require('../e2e/organization-acceptance.e2e.cjs').verifyManagedLibrary));
  assert.equal(f.a.page.listenerCount('request'),0);assert.equal(f.a.managedSource,undefined);
});

test('fault exit requires the preserved overview and only the expected busy-view warning',async t=>{
  const {overviewDraft,faultExit}=require('../e2e/organization-recovery-readback.cjs');
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'disco-d2-view-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const project=randomUUID(),session=randomUUID(),origin={pid:42,port:6200,session_id:session,
    source_commit:'b'.repeat(40),application_version:'0.2.17'};
  const a={project,projectPath:root,session,firstSession:session,userData:root,bundle:root,
    gate:{version:8},recovery:true,barrierSafeToQuit:true,quitStarted:Date.now()-10,
    receipt:{failures:[],recovery_service_bindings:[origin],recovery_result:{retirement:{session_id:session,clean_shutdown:true}}}};
  const key=sha(JSON.stringify([project,root,'view-v1']));
  const file=path.join(root,'scoped-views',key,'drafts',project+'.json');
  const draft={format:'rieke-renderer-draft',version:1,projectId:project,value:{route:{page:'overview',key:randomUUID()},
    sessions:[],protocolSessions:[],lastExplorerSession:null,lastStoresSession:null,sourceMerge:null}};
  await save(file,draft);
  a.receipt.initial_view_sha256=await overviewDraft(a);
  const record={...origin,services:[],bound:true,executable:root+'/Contents/Resources/runtime/python/bin/python3.11',
    entry:root+'/Contents/Resources/runtime/application/python/workspace_desktop.py',
    quit:{requested:true,state:'services_closed',requested_at:new Date().toISOString(),drafts_saved:false,
      reason:'The latest view could not be saved. The last saved view is retained.'}};
  const registry=path.join(root,'desktop-service.json');
  await save(registry,record);
  const backend=path.join(root,'backend/desktop-services.json');
  const empty={version:1,services:[],database_operations:[]};
  await save(backend,empty);
  const result=await faultExit(a);
  assert.equal(result.clean,false);assert.equal(result.drafts_saved,false);
  assert.equal(result.registry_sha256,sha(JSON.stringify(record)));
  for(const extra of [{drafts_saved:true},{state:'interrupted'},{reason:'Unconfirmed writes'},{requested:false}]){
    await save(registry,{...record,quit:{...record.quit,...extra}});
    await assert.rejects(faultExit(a));
  }
  await save(registry,record);
  await save(backend,{...empty,services:[origin]});await assert.rejects(faultExit(a));
  await save(backend,empty);
  a.gate.version=7;await assert.rejects(faultExit(a));a.gate.version=8;
  draft.value.route.key=randomUUID();await save(file,draft);await assert.rejects(faultExit(a));
  draft.value.sessions=[{}];await save(file,draft);await assert.rejects(overviewDraft(a));
});

function scanFixture(){
  const {recoveryScans}=require('../e2e/organization-recovery-readback.cjs');
  const project=randomUUID(),session=randomUUID(),frame={},job_uuid=randomUUID();
  const origin='http://127.0.0.1:47001',url=new URL(origin+'/api/annotations/scan');
  const page={url:()=>origin+'/#/import',mainFrame:()=>frame};
  const binding={monitor:{pid:11,port:47001},root:{pid:12,port:47002},database:{pid:13},session_id:session};
  const a={page,project,session,firstSession:session,deadline:Date.now()+5000,
    recovery:true,gate:{version:8,scenario:'interrupted-import-recovery-v1'},
    barrierControl:{binding,projectUuid:project},receipt:{failures:[],recovery_job:{job_uuid}}};
  const scans=recoveryScans(a);
  const value={revision:sha('[]'),checked_at:'2026-12-15T03:00:01.123456+00:00',exports:[],receipts:[],
    receipt_count:0,received_tag_count:0,latest_import:null};
  const headers={'content-type':'application/json','x-workspace-request':'1'};
  const request={method:()=>'POST',url:()=>url.href,headers:()=>headers,frame:()=>frame,
    resourceType:()=>'fetch',isNavigationRequest:()=>false,postDataBuffer:()=>Buffer.from('{}'),
    redirectedFrom:()=>null,redirectedTo:()=>null,response:async()=>response,failure:()=>null};
  const response={status:()=>200,request:()=>request,url:()=>url.href,fromServiceWorker:()=>false,
    headers:()=>({'x-disco-scan':'idle','content-type':'application/json'}),finished:async()=>null,
    body:async()=>Buffer.from(JSON.stringify(value))};
  const common={session_id:session,project_uuid:project,job_uuid,database_pid:13};
  const result={state:'recovered',fault:{...common,monitor_pid:11,monitor_absent:true},
    retirement:{...common,database_absent:true,clean_shutdown:true,stale_service_removed:true}};
  const refuse=()=>{request.response=async()=>null;request.failure=()=>({errorText:'net::ERR_CONNECTION_REFUSED'});};
  return {a,scans,value,headers,request,response,url,result,refuse,observe:()=>scans.observe(page,request,url)};
}
test('D2 idle empty scan requires successful terminal and exact response',async()=>{
  const f=scanFixture();f.observe();await f.scans.settle();
  assert.deepEqual(f.scans.evidence(),{observed:1,idle:1,refused:0,failed:0,pending:0});
  for(const change of [
    f=>f.url.search='?secret',f=>f.url.port='47002',f=>f.request.method=()=>'PUT',
    f=>f.request.frame=()=>({}),f=>f.request.resourceType=()=>'xhr',f=>f.request.redirectedFrom=()=>({}),
    f=>f.headers['x-workspace-request']='0',f=>f.request.postDataBuffer=()=>Buffer.from('{"secret":1}'),
    f=>f.a.firstSession=randomUUID(),f=>f.a.project=randomUUID(),f=>f.a.page={},
    f=>f.response.status=()=>204,f=>f.response.headers=()=>({'x-disco-scan':'full; unreadable folders','content-type':'application/json'}),
    f=>f.response.finished=async()=>Error('secret'),f=>f.response.body=async()=>{throw Error('secret');},
    f=>f.response.body=async()=>Buffer.from('{"secret":1,"secret":2}'),f=>f.value.exports.push({}),
    f=>f.value.receipts.push({}),f=>f.value.revision=sha('other'),f=>f.value.receipt_count=1,
    f=>f.value.latest_import={},f=>f.value.received_tag_count=1,f=>f.value.extra='secret',
    f=>{f.request.response=()=>new Promise(()=>{});f.a.deadline=0;},f=>f.observe(),
  ]){
    const bad=scanFixture();change(bad);bad.observe();
    await assert.rejects(bad.scans.settle(),/scan verification failed/);
    assert.equal(bad.a.receipt.failures.length,1);
    assert.doesNotMatch(JSON.stringify([bad.a.receipt.failures,bad.scans.evidence()]),/secret/);
  }
});
test('D2 refusal is provisional only after requested delivery and requires exact retired monitor',async()=>{
  for(const change of [null,f=>f.a.recoveryDeliveryRequested=false,
    f=>f.result.fault.monitor_pid++,f=>f.result.fault.monitor_absent=false,
    f=>f.result.retirement.stale_service_removed=false,f=>f.result.retirement.job_uuid=randomUUID(),
    f=>f.result.retirement.session_id=randomUUID(),f=>f.result.retirement.project_uuid=randomUUID(),
    f=>f.request.failure=()=>({errorText:'net::ERR_ABORTED'})]){
    const f=scanFixture();f.a.recoveryDeliveryRequested=true;f.refuse();change?.(f);f.observe();
    await new Promise(resolve=>setImmediate(resolve));
    f.a.recoveryDeliveryRequested=true;f.a.receipt.recovery_result=f.result;f.a.barrierSafeToQuit=true;
    if(change)await assert.rejects(f.scans.settle());
    else {await f.scans.settle();assert.equal(f.scans.evidence().refused,1);}
  }
});

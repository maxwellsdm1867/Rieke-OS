'use strict';
// Inert request/UI/download and owned-file controls. No application launch.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),sync=require('node:fs'),path=require('node:path'),os=require('node:os');
const {EventEmitter}=require('node:events'),{test}=require('node:test'),{createHash}=require('node:crypto');
const {compileFunction,createContext,runInContext}=require('node:vm'),{createRequire}=require('node:module');
const filename=path.resolve(__dirname,'../e2e/organization-acceptance.e2e.cjs');
const {Acceptance,argumentsFrom,gateVersion,verifyMaskPair,INCLUSION,INCLUSION_RULE,INCLUSION_STEPS,MASK_STEPS}=compileFunction(
  sync.readFileSync(filename,'utf8')+'\nreturn {Acceptance,argumentsFrom,gateVersion,verifyMaskPair,INCLUSION,INCLUSION_RULE,INCLUSION_STEPS,MASK_STEPS};',
  ['require','module','__dirname'])(createRequire(filename),{exports:{}},path.dirname(filename));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const cli=['--gate','/gate','--output','/output','--candidate-bundle','/candidate','--fixture-directory','/fixture'];
const protocol='11111111-2222-4333-8444-555555555555',origin='http://127.0.0.1:4199';
const gate=()=>({format:'disco-organization-execution-gate',version:6,scenario:INCLUSION,
  control_authority:['ordinary-ui-mask-roundtrip','ordinary-ui-included-export'],inclusion_export:structuredClone(INCLUSION_RULE)});
function acceptance() {
  const a=new Acceptance(argumentsFrom([...cli,'--scenario',INCLUSION]));
  Object.assign(a,{protocol,session:'first-session',gate:gate(),assertActive:()=>{},budget:value=>value});
  a.poll=async fn=>{await Promise.all(a.pending);const value=await fn();assert.ok(value,'No qualifying current response');return value;};
  const page=new EventEmitter();page.url=()=>origin+'/';a.page=page;a.observePage(page);return a;
}
async function temporary(t) {
  const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'disco-inclusion-control-')));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));return dir;
}
test('v6 is a closed explicit selector with a distinct19step receipt',()=>{
  gateVersion(gate());const a=acceptance();assert.equal(a.receipt.format,'disco-organization-inclusion-export');
  assert.equal(a.mask,true,'B must retain the reviewed mask request lifecycle');
  assert.deepEqual(a.receipt.checks.map(row=>row.name),INCLUSION_STEPS);assert.equal(INCLUSION_STEPS.length,19);
  assert.equal(new Acceptance(argumentsFrom(cli)).receipt.checks.length,16);
  assert.deepEqual(new Acceptance(argumentsFrom([...cli,'--scenario','mask-json-roundtrip-v1'])).receipt.checks.map(row=>row.name),MASK_STEPS);
  for(const change of [g=>g.scenario='mask-json-roundtrip-v1',g=>g.control_authority.push('fault'),g=>g.inclusion_export.extra=true,
    g=>g.inclusion_export.excluded_ordinals=[0,1],g=>g.inclusion_export.included_epochs=63,g=>g.inclusion_export.samples_per_format=16128]) {
    const value=gate();change(value);assert.throws(()=>gateVersion(value));
  }
});
test('old gates cannot select B and v6 cannot enter baseline or A before launch',async()=>{
  const original=fs.readFile;
  try {
    for(const version of [1,2,3,4,5]) {
      fs.readFile=async()=>JSON.stringify({...gate(),version,scenario:version===3?'mask-json-roundtrip-v1':INCLUSION,control_authority:version===3?['ordinary-ui-mask-roundtrip']:gate().control_authority});
      const a=acceptance();a.verifyLauncherDependencies=()=>{throw Error('Launcher must not be reached');};
      await assert.rejects(a.preflight(),/Selector|Unsupported/);
    }
    fs.readFile=async()=>JSON.stringify(gate());
    for(const args of [cli,[...cli,'--scenario','mask-json-roundtrip-v1']]) {
      const a=new Acceptance(argumentsFrom(args));await assert.rejects(a.preflight(),/Selector/);
    }
  } finally {fs.readFile=original;}
});
test('two COMPLETE fresh A receipts are required; separate quiescence cannot replace a failed step',async t=>{
  const dir=await temporary(t),g={...gate(),candidate_commit:'a'.repeat(40),bundle_inventory_sha256:'b'.repeat(64),fixture_receipt_sha256:'c'.repeat(64),evidence:{}};
  const values=[];
  for(let index=0;index<2;index++) {
    const value={format:'disco-organization-mask-roundtrip',version:1,execution_gate_version:3,harness_commit:'d'.repeat(40),scenario:'mask-json-roundtrip-v1',status:'passed',failures:[],
      candidate_commit:g.candidate_commit,bundle_inventory_sha256:g.bundle_inventory_sha256,fixture_receipt_sha256:g.fixture_receipt_sha256,
      fixture_root:'/owned/'+index,process_sessions:[{session_id:'session-'+index,exit_code:0},{session_id:'reopened-'+index,exit_code:0}],
      checks:MASK_STEPS.map(name=>({name,status:'passed',evidence:{}}))};
    for(const row of value.checks) {
      if(row.name==='project')row.evidence.project_uuid='project-'+index;
      if(row.name==='launch')row.evidence.session_id='session-'+index;
      if(row.name==='mask-reopen')row.evidence.new_session=true;
      if(['first-quit','final-quit'].includes(row.name))Object.assign(row.evidence,{exit_code:0,root_service_record_removed:true,
        pid_creation_time_verified:true,actual_child_preferences_verified:true,runtime_admission_retired:true});
      if(['mask-readback','reopened-mask-readback'].includes(row.name))Object.assign(row.evidence,{project_uuid:'project-'+index,epochs:63,included:61,scenario:'mask-json-roundtrip-v1',status:'passed',phase:row.name==='mask-readback'?'first':'reopened'});
    }
    values.push(value);
  }
  const save=async()=>{
    g.evidence.mask_roundtrip_pair=[];
    for(let i=0;i<2;i++){const file=path.join(dir,'run'+i+'.json'),bytes=JSON.stringify(values[i]);await fs.writeFile(file,bytes);g.evidence.mask_roundtrip_pair.push({path:file,sha256:sha(bytes)});}
  };
  await save();assert.equal((await verifyMaskPair(g)).length,2);
  for(const change of [v=>v.harness_commit='e'.repeat(40),v=>v.execution_gate_version=6,
    v=>v.process_sessions[1].session_id=values[0].process_sessions[0].session_id,
    v=>v.checks.find(row=>row.name==='reopened-mask-readback').evidence.included=63]){
    const prior=structuredClone(values[1]);change(values[1]);await save();await assert.rejects(verifyMaskPair(g));values[1]=prior;
  }
  values[0].checks.find(row=>row.name==='first-quit').status='failed';await save();await assert.rejects(verifyMaskPair(g));
  values[0].checks.find(row=>row.name==='first-quit').status='passed';values[1].fixture_root=values[0].fixture_root;await save();await assert.rejects(verifyMaskPair(g));
});
function emit(a,{mode='good',format='wheeler-sqlite'}={}) {
  const posted={format,filters:{},review_policy:'include_unreviewed',query_revision:'current',split_order:'date, cell, block',name:'Synthetic included '+format,
    annotation_generation:{revision:1}};
  if(mode==='policy')posted.review_policy='approved_only';
  if(mode==='filters')posted.filters={cell_uuid:'foreign'};
  if(mode==='revision')posted.query_revision='stale';
  if(mode==='format')posted.format='reference-json';
  if(mode==='generation')posted.annotation_generation={revision:2};
  if(mode==='split')posted.split_order='block';
  const req={url:()=>origin+`/api/protocols/${mode==='url'?'foreign':protocol}/exports`,method:()=> 'POST',resourceType:()=> 'fetch',postDataBuffer:()=>Buffer.from(JSON.stringify(posted))};
  let page=a.page;
  if(mode==='page'){page=new EventEmitter();page.url=a.page.url;a.observePage(page);}
  if(mode==='session')a.session='other-session';
  if(mode==='controller')a.controllerReads.add(`/api/protocols/${protocol}/exports`);
  if(mode!=='no-initiation')page.emit('request',req);
  if(mode==='duplicate')page.emit('request',req);
  page.emit('response',{request:()=>req,status:()=>mode==='status'?200:201,body:async()=>Buffer.from(JSON.stringify({format,epoch_count:61}))});
  if(mode!=='no-terminal')page.emit('requestfinished',req);
  return req;
}
test('included export uses one actual current renderer initiation with exact summary authority',async()=>{
  const a=acceptance();let clicks=0;
  const result=await a.includedExportWrite('wheeler-sqlite',{query_revision:'current',annotation_generation:{revision:1}},['date','cell','block'],async()=>{clicks++;emit(a);});
  assert.equal(clicks,1);assert.equal(result.epoch_count,61);assert.equal(a.receipt.included_export_requests.length,1);
});
for(const mode of ['no-initiation','no-terminal','duplicate','page','session','controller','url','status','policy','filters','revision','format','generation','split'])
  test('included export refuses '+mode+' without a retry',async()=>{
    const a=acceptance();let clicks=0;
    await assert.rejects(a.includedExportWrite('wheeler-sqlite',{query_revision:'current',annotation_generation:{revision:1}},['date','cell','block'],async()=>{clicks++;emit(a,{mode});}));
    assert.equal(clicks,1);assert.equal(a.inclusionAction,null);
  });
test('B waits for an initiated summary body before the single export action',async()=>{
  const a=acceptance();a.inclusionSummaryActive=true;
  const req={url:()=>origin+`/api/protocols/${protocol}`,method:()=> 'GET',resourceType:()=> 'fetch'};
  let release;const body=new Promise(resolve=>{release=resolve;});
  a.page.emit('request',req);a.page.emit('response',{request:()=>req,status:()=>200,body:()=>body});a.page.emit('requestfinished',req);
  let clicks=0;const exporting=a.includedExportWrite('wheeler-sqlite',{query_revision:'current',annotation_generation:{revision:1}},['date','cell','block'],async()=>{clicks++;emit(a);});
  await Promise.resolve();assert.equal(clicks,0);
  release(Buffer.from('{}'));assert.equal((await exporting).epoch_count,61);assert.equal(clicks,1);
  assert.deepEqual(a.receipt.mask_observation_fences[0].awaited_request_ids,[1]);
});
test('B cancellation blocks the export action without a retry',async()=>{
  const a=acceptance();a.inclusionSummaryActive=true;
  const req={url:()=>origin+`/api/protocols/${protocol}`,method:()=> 'GET',resourceType:()=> 'fetch',failure:()=>({errorText:'net::ERR_ABORTED'})};
  a.page.emit('request',req);a.page.emit('requestfailed',req);let clicks=0;
  await assert.rejects(a.includedExportWrite('wheeler-sqlite',{query_revision:'current'},['date'],async()=>{clicks++;}));
  assert.equal(clicks,0);assert.equal(a.receipt.failures[0].stage,'request-failed');
});
test('B successful Quit waits for summary terminal completion',async()=>{
  const a=acceptance();a.inclusionSummaryActive=true;
  const req={url:()=>origin+`/api/protocols/${protocol}`,method:()=> 'GET',resourceType:()=> 'fetch'};
  a.page.emit('request',req);a.page.emit('response',{request:()=>req,status:()=>200,body:async()=>Buffer.from('{}')});
  let quits=0;a.quit=async()=>{quits++;return {};};const quitting=a.successfulQuit();
  await Promise.all(a.pending);assert.equal(quits,0);a.page.emit('requestfinished',req);await quitting;assert.equal(quits,1);
});
async function download(t,{count=61,mode=INCLUSION,wrongOwner=false,wrongDataset=false,wrongHash=false,completion='completed'}={}) {
  const a=acceptance(),session=new EventEmitter(),bytes=Buffer.from('inert included artifact');a.downloads=await temporary(t);
  const main=createContext({global:{},URL,electron:{webContents:{fromDevToolsTargetId:()=>({id:3})},session:{fromPartition:()=>session}}});
  a.app={evaluate:async(fn,arg)=>{main.argument=arg;return runInContext('('+fn.toString()+')(electron,argument)',main);}};
  a.page.context=()=>({newCDPSession:async()=>({send:async()=>({targetInfo:{targetId:'owned'}}),detach:async()=>{}})});
  const receipt={format:'wheeler-sqlite',epoch_count:count,dataset_uuid:protocol,event_uuid:protocol,
    artifact_sha256:wrongHash?'0'.repeat(64):sha(bytes),download_url:`/api/exports/${protocol}/download`};
  return a.saveDownload(path.join(a.downloads,'included.sqlite'),'wheeler-sqlite',async()=>{
    assert.equal(session.listenerCount('will-download'),1);const item=new EventEmitter();let target;
    item.getURL=()=>origin+(wrongDataset?'/api/exports/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/download':receipt.download_url);
    item.setSavePath=value=>{target=value;};item.getSavePath=()=>target;
    session.emit('will-download',{preventDefault(){}},item,{id:wrongOwner?4:3});
    if(target){await fs.writeFile(target,bytes);item.emit('done',{},completion);}
    return receipt;
  },mode);
}
test('closed download modes preserve default63 and separately admit fixed61',async t=>{
  assert.equal((await download(t)).epoch_count,61);
  assert.equal((await download(t,{count:63,mode:'full63'})).epoch_count,63);
  await assert.rejects(download(t,{count:63}));await assert.rejects(download(t,{mode:'full63'}));
  await assert.rejects(download(t,{mode:61}));
});
for(const option of ['wrongOwner','wrongDataset','wrongHash','cancelled'])test('included automatic download refuses '+option,async t=>{
  await assert.rejects(download(t,option==='cancelled'?{completion:'cancelled'}:{[option]:true}));
});
for(const mode of ['good','summary-count','visible-count','stale-summary','unfinished-summary'])test('actual included-export UI flow binds summary and fixed scope '+mode,async()=>{
  const a=acceptance();a.downloads='/owned/downloads';let format,clicks=0,stateChecks=0,summaryReads=0;
  if(mode==='unfinished-summary')a.budget=value=>Math.min(value,20);
  a.assertInclusionState=async()=>{stateChecks++;};
  a.api=async endpoint=>{assert.equal(endpoint,`/api/protocols/${protocol}/tree-layout`);return {split_order:['date','cell','block']};};
  a.saveDownload=async(filename,requested,action,membershipMode)=>{
    assert.equal(membershipMode,INCLUSION);assert.ok(filename.endsWith(requested==='wheeler-sqlite'?'.sqlite':'.mat'));
    const receipt=await action();return {dataset_uuid:receipt.format,sha256:'a'.repeat(64),epoch_count:61};
  };
  const labels={'Matching epochs':'63','Marked for export':'61','Excluded from export':'2','Ready to export':mode==='visible-count'?'63':'61'};
  const dialog={getByText:label=>({locator:()=>({locator:()=>({textContent:async()=>labels[label]})})}),getByRole:(role,{name})=>{
    if(role==='radio')return {check:async()=>{format=name.test('Wheeler SQL database')?'wheeler-sqlite':'matlab-mat';}};
    if(role==='combobox')return {selectOption:async value=>assert.equal(value,'include_unreviewed')};
    if(role==='textbox')return {fill:async value=>assert.equal(value,'Synthetic included '+format)};
    if(role==='heading')return {waitFor:async()=>assert.equal(name,'Export scope · 2 matching cells')};
    return {click:async()=>{
      if(name==='Save & export 61 epochs'){clicks++;emit(a,{format});}
      else assert.ok(['All protocol recordings','Close protocol export'].includes(name));
    }};
  }};
  const summary=()=>{
    const req={url:()=>origin+`/api/protocols/${protocol}`,method:()=> 'GET',resourceType:()=> 'fetch'};
    if(mode!=='stale-summary')a.page.emit('request',req);
    a.page.emit('response',{request:()=>req,status:()=>200,body:async()=>Buffer.from(JSON.stringify({query_revision:'current',annotation_generation:{revision:1},
      counts:{epochs:63,included:mode==='summary-count'?63:61,excluded:2,cells:2}}))});summaryReads++;
    if(mode!=='unfinished-summary')a.page.emit('requestfinished',req);
  };
  a.page.getByRole=(role,{name})=>role==='dialog'?dialog:{first:()=>({click:async()=>{assert.equal(name,'Export');summary();}})};
  if(mode==='good') {
    const result=await a.includedExports();assert.equal(result.included_epochs,61);assert.equal(clicks,2);assert.equal(summaryReads,2);assert.equal(stateChecks,3);
  } else {await assert.rejects(a.includedExports());assert.equal(clicks,0);}
});
test('fixed state checker permits fresh query tokens but refuses scientific state change',async()=>{
  const a=acceptance();a.snapshots={after:{query_revision:'before',epochs:[{included:true,revision:1}]}};
  a.maskSnapshot=async()=>({query_revision:'after',epochs:[{included:true,revision:1}]});
  assert.equal((await a.assertInclusionState()).included,61);
  for(const field of ['included','revision']) {
    a.maskSnapshot=async()=>({query_revision:'after',epochs:[{included:true,revision:1,[field]:field==='included'?false:2}]});
    await assert.rejects(a.assertInclusionState());
  }
});
test('cold reopen checks the same artifact hashes/history without another export',async t=>{
  const a=acceptance();a.downloads=await temporary(t);a.project='owned-project';a.fixtureReceipt={h5_sha256:'a'.repeat(64)};
  let exported=0;a.exports=async()=>{exported++;};a.includedExports=async()=>{exported++;};
  a.maskReopen=async()=>({new_session:true});a.assertInclusionState=async()=>({included:61});
  a.inclusionExports={};const history=[];
  for(const [i,format] of ['wheeler-sqlite','matlab-mat'].entries()) {
    const filename='artifact'+i,bytes=Buffer.from(format);await fs.writeFile(path.join(a.downloads,filename),bytes);
    a.inclusionExports[format]={dataset_uuid:'dataset'+i,sha256:sha(bytes),filename};
    history.push({dataset_uuid:'dataset'+i,artifact_sha256:sha(bytes),epoch_count:61,format,project_uuid:a.project,protocol_uuid:a.protocol,source_revisions:[a.fixtureReceipt.h5_sha256]});
  }
  a.api=async()=>({exports:history});assert.equal((await a.inclusionReopen()).same_two_export_artifacts,true);assert.equal(exported,0);
  history[0].epoch_count=63;await assert.rejects(a.inclusionReopen());history[0].epoch_count=61;
  await fs.writeFile(path.join(a.downloads,'artifact0'),'changed');await assert.rejects(a.inclusionReopen());
});
test('B requires exact managed policy and a separately verified mask pair',async()=>{
  const {databaseIdentityPolicy}=require('../e2e/organization-ownership.cjs');
  const pair=[{path:'/inert/first',sha256:'1'.repeat(64)},{path:'/inert/second',sha256:'2'.repeat(64)}];
  const g={...gate(),candidate_commit:'bb69c7ecc26a7db78d6192bedef2009fa41c051d',
    bundle_inventory_sha256:'216c1b01f2d79ed7adec7642cbf7979707ca3c67c6eb4918948b50e3273a5a4d',
    evidence:{mask_roundtrip_pair:pair},status:'passed',parent_review:'approved',
    valid_until:new Date(Date.now()+60000).toISOString()};
  assert.equal(await databaseIdentityPolicy(g),null);
  for(const change of [{status:'failed'},{parent_review:'pending'},{valid_until:'expired'},{scenario:'other'},
    {candidate_commit:'a'.repeat(40)},{bundle_inventory_sha256:'b'.repeat(64)}]){
    assert.equal(await databaseIdentityPolicy({...g,...change},undefined,pair),null);
  }
  await assert.rejects(databaseIdentityPolicy(g,undefined,[pair[0],pair[0]]),{code:'ERR_ASSERTION'});
  await assert.rejects(databaseIdentityPolicy({...g,control_authority:['fault']},undefined,pair),{code:'ERR_ASSERTION'});
});
test('B retains mask lifecycle ownership and exact restored trace oracle in the second session',async()=>{
  const a=acceptance(),page=new EventEmitter();
  page.url=()=>origin+'/';page.setDefaultTimeout=()=>{};
  a.app={firstWindow:async()=>page,verifyRendererSecurity:async()=>{}};
  a.firstSession=a.session;a.session='second';
  a.oracle={epochs:[{uuid:'epoch',stream_uuid:'stream',ordinal:62}]};a.fixtureReceipt={h5_sha256:'source'};
  await a.bindRenderer();
  assert.equal(a.reopenTraces.session,a.session);
  const req={url:()=>origin+'/api/epochs/epoch/trace?stream_uuid=stream&start=0&count=256',method:()=>'GET',resourceType:()=>'fetch'};
  const value={epoch_uuid:'epoch',stream_uuid:'stream',sample_rate:10000,units:'pA',decimated:false,source_sha256:'source',
    start:0,count:256,total_samples:256,values:Array.from({length:256},(_,i)=>62+i/256)};
  page.emit('request',req);
  page.emit('response',{request:()=>req,status:()=>200,body:async()=>Buffer.from(JSON.stringify(value))});
  await Promise.all(a.pending);
  const row=a.reopenTraces.rows[0],state=a.maskRequestStates.get(row.request_id);
  assert.equal(state.row,row);assert.equal(row.trace_verified,true);assert.ok(!a.maskReadComplete(state));
  page.emit('requestfinished',req);assert.ok(a.maskReadComplete(state));
  page.emit('request',req);
  value.values[255]++;
  page.emit('response',{request:()=>req,status:()=>200,body:async()=>Buffer.from(JSON.stringify(value))});
  page.emit('requestfinished',req);await Promise.all(a.pending);
  await assert.rejects(a.awaitObservedReads('before-mask-reopen-overview'));
  assert.equal(a.receipt.failures[0].stage,'body-read');
});

for(const fault of ['none','previous','capture','observed','stale','root','service','foreign','no-listener','path','disabled','session','late'])
  test('B verifies ownership before one Create & open click '+fault,async()=>{
    const a=acceptance(),events=[],page=a.page;
    delete a.assertActive;a.deadline=Date.now()+10000;a.gate.valid_until=new Date(a.deadline).toISOString();
    a.bundle='/owned/Disco.app';a.projectPath='/owned/projects/synthetic-project';
    a.receipt.mask_service_bindings=[{session_id:a.session,owned_loopback_listener:true,
      root_pid:100,root_created:10,pid:200,created:11,port:5000}];
    const rows=[{pid:100,created:10,ppid:process.pid,executable:a.bundle+'/Contents/MacOS/Disco'},
      {pid:200,created:11,ppid:100,executable:a.bundle+'/Contents/Resources/runtime/python/bin/python3.11',
        ports:[5000],listeners:[{port:5000,host:'127.0.0.1'}]}];
    if(fault==='root')rows[0].created++;
    if(fault==='service')rows[1].ppid=99;
    if(fault==='foreign')rows[1].listeners.push({port:5000,host:'0.0.0.0'});
    if(fault==='no-listener')rows[1].listeners=[];
    const owner=a.owner={errors:[],databaseIdentity:{},rootPid:100,rootCreated:10,observationPhase:'work',
      lastInventory:fault==='stale'?rows:[],observationFailed:error=>owner.errors.push(error.message),
      capture:async()=>{events.push('capture');if(fault==='capture')throw Error(fault);owner.lastInventory=rows;return rows;}};
    a.app={assertHealthy(){},evaluate:async()=>{},verifyRendererSecurity:async current=>{
      assert.equal(current,page);
      owner.pending={then(resolve,reject){
        events.push('prior');owner.pending=null;
        if(fault==='previous')return reject(Error(fault));
        if(fault==='observed')owner.errors.push('prior failure');
        resolve();
      }};
    }};
    const create={click:async()=>events.push('click'),isVisible:async()=>true,isEnabled:async()=>{
      if(fault==='session')a.session='other';
      if(fault==='late')a.maskRequestStates.set(1,{finished:false});
      return fault!=='disabled';
    }};
    const form={locator:()=>({inputValue:async()=>fault==='path'&&events.length?'other':a.projectPath}),
      getByRole:(_role,options)=>options?.name==='Create & open'?create:{first:()=>({fill:async()=>{}}),click:async()=>{}}};
    page.setDefaultTimeout=()=>{};page.isClosed=()=>false;page.locator=()=>form;
    page.getByRole=()=>({click:async()=>{},getByRole:()=>({check:async()=>{},fill:async()=>{},click:async()=>{}})});
    a.bindRenderer=async()=>{throw Error('after-click');};
    await assert.rejects(a.createProject(),error=>fault==='none'?error.message==='after-click':error.message!=='after-click');
    assert.deepEqual(events,['prior',...(['previous','observed'].includes(fault)?[]:['capture']),...(fault==='none'?['click']:[])]);
    assert.equal(a.receipt.inclusion_launcher_verified,fault==='none'?true:undefined);
    if(['previous','capture'].includes(fault))assert.deepEqual(owner.errors,[fault]);
  });

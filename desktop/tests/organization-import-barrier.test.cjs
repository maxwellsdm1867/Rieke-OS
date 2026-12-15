'use strict';
// Source controls only: no app, database, helper spawn or fixture generation.
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {compileFunction}=require('node:vm');
const {createRequire}=require('node:module');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {ImportBarrier,ackSchema,policySchema,verifyPrerequisites,SCENARIO,AUTHORITY}=require('../e2e/organization-import-barrier.cjs');
const filename=path.resolve(__dirname,'../e2e/organization-acceptance.e2e.cjs');
const {Acceptance,argumentsFrom,gateVersion}=compileFunction(fs.readFileSync(filename,'utf8')+
  '\nreturn {Acceptance,argumentsFrom,gateVersion};',['require','module','__dirname'])(createRequire(filename),{exports:{}},path.dirname(filename));
const cli=['--gate','/gate','--output','/out','--candidate-bundle','/candidate','--fixture-directory','/fixture'];
const id='00000000-0000-4000-8000-000000000001';
const hash=value=>createHash('sha256').update(value).digest('hex');
const policy=()=>({schema_version:1,source_runtime:{psutil_version:'7.2.2'},driver:{name:'pymysql',version:'1.2.3',
  root:'/venv/pymysql',files:{},metadata:'/venv/pymysql-1.2.3.dist-info/METADATA',metadata_sha256:'a'.repeat(64),absent_optional_modules:['cryptography','nacl']},
  source_sha256:'a'.repeat(64),hold_seconds:20,witness_seconds:10,lock_name:'recording_workspace_import',
  wait_query:"SELECT GET_LOCK('recording_workspace_import', 30)",wait_state:'User lock',driver_init_sql:['SET NAMES utf8mb4']});
const gate=()=>({format:'disco-organization-execution-gate',version:7,scenario:SCENARIO,control_authority:AUTHORITY,
  status:'passed',parent_review:'approved',valid_until:new Date(Date.now()+60000).toISOString(),import_barrier:policy()});
const release=()=>({lock_release_confirmed:true,connection_closed:true,reason:'commanded',deadline_expired:false,
  acquisition_attempted:true,release_elapsed_seconds:2});
const child=()=>({pid:44,created:12,kernel_created:10,executable_path_sha256:'a'.repeat(64)});
const proof=()=>({job_uuid:id,source_sha256:'a'.repeat(64),session_id:id,project_uuid:id,child:child(),monitor_pid:22,
  database_pid:33,helper_connection_id:7,child_connection_id:8,child_endpoint:['127.0.0.1',40001,'127.0.0.1',39999],
  wait_state:'User lock',wait_query_sha256:hash(policy().wait_query),elapsed_seconds:2,remaining_seconds:18,
  lease:{device:'1',inode:'2',uid:process.getuid(),mode:0o600,path_sha256:'a'.repeat(64),monitor_fd:3,child_fd:4,
    exclusive_probe_denied:true,child_kernel_lock_ownership_proven:false}});
const base=()=>({version:1,sequence:2,nonce_sha256:'a'.repeat(64)});

test('v7 replaces import only and rejects extra authorities or another scenario',()=>{
  const normal=new Acceptance(argumentsFrom(cli)),barrier=new Acceptance(argumentsFrom([...cli,'--scenario',SCENARIO]));
  assert.equal(barrier.receipt.format,'disco-organization-import-barrier-feasibility');
  assert.deepEqual(barrier.receipt.checks.map(row=>row.name),normal.receipt.checks.map(row=>row.name==='import'?'import-barrier-feasibility':row.name));
  assert.equal(barrier.receipt.checks.length,16);gateVersion(gate());
  for(const value of [{...gate(),version:5},{...gate(),control_authority:[...AUTHORITY,'monitor-signal']},
    {...gate(),scenario:'writer-drain-v1'},{...gate(),version:4}])assert.throws(()=>gateVersion(value));
  assert.throws(()=>argumentsFrom([...cli,'--scenario',SCENARIO,'--scenario','writer-drain-v1']));
});
test('policy refuses extended timing, initialization SQL, wait aliases and authentication dependencies',()=>{
  policySchema(policy());
  for(const change of [{hold_seconds:21},{witness_seconds:11},{wait_state:'Waiting for user lock'},
    {wait_query:"SELECT GET_LOCK('foreign',30)"},{driver_init_sql:[]},{driver_init_sql:['SET NAMES utf8mb4','SET autocommit=1']},
    {driver:{...policy().driver,absent_optional_modules:[]}}, {source_runtime:{psutil_version:'7.0'}}])
    assert.throws(()=>policySchema({...policy(),...change}));
});
test('witness requires exact query, distinct SQL connection, cutoff and qualified lease evidence',()=>{
  ackSchema({...base(),state:'witnessed',witness:proof()},'witness');
  for(const change of [{wait_state:'executing'},{wait_query_sha256:'b'.repeat(64)}, {elapsed_seconds:10},
    {child_connection_id:7},{child_endpoint:['localhost',40001,'127.0.0.1',39999]},
    {lease:{...proof().lease,child_kernel_lock_ownership_proven:true}}, {lease:{...proof().lease,exclusive_probe_denied:false}}])
    assert.throws(()=>ackSchema({...base(),state:'witnessed',witness:{...proof(),...change}},'witness'));
  assert.throws(()=>ackSchema({...base(),state:'witnessed',witness:proof()},'bind'));
});
test('released receipt rejects deadline, connection-loss, null release and unattempted lock',()=>{
  ackSchema({...base(),state:'released',release:release()},'release');
  for(const change of [{lock_release_confirmed:false},{connection_closed:false},{deadline_expired:true},
    {acquisition_attempted:false},{release_elapsed_seconds:null},{release_elapsed_seconds:20.1}])
    assert.throws(()=>ackSchema({...base(),state:'released',release:{...release(),...change}},'release'));
});
function controller() {
  return new ImportBarrier({gate:gate(),gatePath:'/gate',harnessRoot:'/harness',fixtureRoot:'/fixture',projectPath:'/fixture/project',
    projectUuid:id,binding:{monitor:{pid:22,executable:'/bundle/python'},database:{pid:33,port:39999},session_id:id},
    env:{HOME:'/fixture/home'},workDeadline:Date.now()+60000,spawnProcess:()=>{throw Error('no native spawn');}});
}
test('controller rejects replay, extra fields, foreign nonce and unsolicited success',()=>{
  for(const row of [{...base(),sequence:1,state:'released',release:release()},
    {...base(),state:'released',release:release(),unexpected:'private'},
    {...base(),state:'released',release:release()}]) {
    const control=controller();control.sequence=2;control.observe(Buffer.from(JSON.stringify(row)+'\n'));
    assert.equal(control.events.length,0);assert.equal(control.released,false);assert.ok(control.errors.length);
  }
});
test('witness binds child connection and source to this controller before release',async()=>{
  for(const change of [{job_uuid:'00000000-0000-4000-8000-000000000002'},{monitor_pid:23},{database_pid:34},
    {helper_connection_id:9},{child_endpoint:['127.0.0.1',40001,'127.0.0.1',39998]}]) {
    const control=controller();control.hold={connection_id:7};
    control.request=async()=>({state:'witnessed',witness:{...proof(),...change}});
    await assert.rejects(control.witness({job_uuid:id,source_sha256:'a'.repeat(64)}));assert.notEqual(control.witnessed,true);
    await assert.rejects(control.release());
  }
});
test('failure retains live app when child or own release is uncertain',async()=>{
  for(const state of [{attempted:true,safe:false,cleanup:true},{attempted:false,safe:false,cleanup:false}]) {
    const instance=new Acceptance({scenario:SCENARIO,output:'/unused'});let quits=0;
    instance.root='/owned';instance.barrierImportAttempted=state.attempted;instance.barrierSafeToQuit=state.safe;
    instance.write=async()=>{};instance.captureFailureDiagnostics=async()=>({status:'unavailable'});instance.quit=async()=>{quits++;return {};};
    instance.app={evidence:()=>({}),disconnect:async()=>({socket_only:true})};
    instance.barrierControl={abort:async()=>{if(!state.cleanup)throw Error('unconfirmed');return {};},evidence:()=>({})};
    await instance.finishFailure(Error('injected failure'));assert.equal(quits,0);assert.equal(instance.receipt.failure_cleanup.status,'failed');
    assert.equal(instance.receipt.failure_cleanup.fixture_retained,'/owned');
  }
});
test('ordinary Quit requires released helper and terminal child proof',async()=>{
  const instance=new Acceptance({scenario:SCENARIO,output:'/unused'});let quits=0,terminal=0;
  instance.root='/owned';instance.barrierImportAttempted=true;instance.barrierAccepted={job_uuid:id};
  instance.write=async()=>{};instance.captureFailureDiagnostics=async()=>({status:'unavailable'});
  instance.quit=async()=>{quits++;return {};};instance.app={evidence:()=>({}),disconnect:async()=>({})};
  instance.barrierControl={abort:async()=>({released:true}),evidence:()=>({}),terminal:async(job,options)=>{
    assert.deepEqual(options,{failure:true});assert.equal(job,id);terminal++;return {terminal_complete:true,child_absent:true,monitor_alive:true,lease_acquirability_required:false};}};
  await instance.finishFailure(Error('injected after terminal import'));
  assert.equal(terminal,1);assert.equal(quits,1);assert.equal(instance.receipt.failure_cleanup.status,'passed');
});
test('failed terminal inspection cannot be retried by failure cleanup',async()=>{
  const a=new Acceptance({scenario:SCENARIO,output:'/unused'});
  a.write=async()=>{};a.captureFailureDiagnostics=async()=>({});
  a.root='/owned';a.barrierImportAttempted=true;a.barrierAccepted={job_uuid:id};
  let calls=0;
  a.app={evidence:()=>({}),disconnect:async()=>({})};a.quit=async()=>{calls++;};
  a.barrierControl={abort:async()=>({}),terminalAttempted:true,terminal:async()=>{calls++;},evidence:()=>({})};
  await a.finishFailure(Error('original terminal failure'));
  assert.equal(calls,0);assert.equal(a.receipt.status,'failed');assert.equal(a.receipt.failure_cleanup.status,'failed');
  assert.equal(a.receipt.failures[0].message,'original terminal failure');
});
test('terminal proof requires release, helper exit and witnessed child',async()=>{
  const control=controller();control.inspectSource=async()=>{throw Error('must not inspect');};await assert.rejects(control.terminal(id));
  control.released=true;control.closed=true;await assert.rejects(control.terminal(id),/already attempted/);
});
test('native prerequisite admission refuses missing, incomplete, duplicate or mismatched receipts',async t=>{
  const io=require('node:fs/promises'),os=require('node:os');
  const root=await io.realpath(await io.mkdtemp(path.join(os.tmpdir(),'disco-barrier-prerequisites-')));
  t.after(()=>io.rm(root,{recursive:true,force:true}));
  const value={...gate(),candidate_commit:'a'.repeat(40),bundle_inventory_sha256:'b'.repeat(64),fixture_receipt_sha256:'c'.repeat(64),
    feasibility_prerequisites:{mask:[],writer:[]}};
  const rows=[];
  for(const name of ['mask','writer'])for(let index=0;index<2;index++) {
    const scenario=name==='mask'?'mask-json-roundtrip-v1':'writer-drain-v1';
    const receipt=structuredClone(new Acceptance({scenario}).receipt);
    Object.assign(receipt,{status:'passed',candidate_commit:value.candidate_commit,bundle_inventory_sha256:value.bundle_inventory_sha256,
      fixture_receipt_sha256:value.fixture_receipt_sha256,fixture_root:'/owned/'+name+index,process_sessions:[{exit_code:0},{exit_code:0}]});
    for(const check of receipt.checks)check.status='passed';
    receipt.checks.find(row=>row.name==='project').evidence={project_uuid:'00000000-0000-4000-8000-00000000000'+(rows.length+1)};
    receipt.execution_gate_version=name==='mask'?3:4;receipt.harness_commit='e'.repeat(40);
    const step=name=>receipt.checks.find(row=>row.name===name);
    for(const [i,session] of receipt.process_sessions.entries())session.session_id=id.slice(0,-1)+(rows.length*2+i+1);
    step('launch').evidence={session_id:receipt.process_sessions[0].session_id};
    for(const key of ['first-quit','final-quit'])step(key).evidence={exit_code:0,root_service_record_removed:true,
      runtime_admission_retired:true,pid_creation_time_verified:true,actual_child_preferences_verified:true};
    if(name==='mask'){
      for(const key of ['mask-readback','reopened-mask-readback'])step(key).evidence={status:'passed',
        project_uuid:step('project').evidence.project_uuid,epochs:63,included:61};
    }else{
      step('writer-drain-import').evidence={strict_drain:{status:409,ready:false,busy:true}};
      receipt.writer_refusal={drain_attempts:1,delivery_uncertain:false};
      receipt.writer_control={released:true,exit:{code:0,signal:null}};
    }
    const filename=path.join(root,name+index+'.json'),raw=JSON.stringify(receipt);
    await io.writeFile(filename,raw);value.feasibility_prerequisites[name].push({path:filename,sha256:hash(raw)});rows.push(receipt);
  }
  await verifyPrerequisites(value);
  await assert.rejects(verifyPrerequisites({...value,feasibility_prerequisites:{mask:value.feasibility_prerequisites.mask,writer:[]}}));
  await assert.rejects(verifyPrerequisites({...value,candidate_commit:'d'.repeat(40)}));
  const reference=value.feasibility_prerequisites.writer[1];
  for(const mutate of [r=>r.harness_commit='f'.repeat(40),r=>r.writer_refusal.delivery_uncertain=true,
    r=>r.process_sessions[1].session_id=rows[0].process_sessions[1].session_id,
    r=>r.checks.find(step=>step.name==='final-quit').evidence.runtime_admission_retired=false]){
    const changed=structuredClone(rows[3]);mutate(changed);
    const bytes=JSON.stringify(changed);await io.writeFile(reference.path,bytes);reference.sha256=hash(bytes);
    await assert.rejects(verifyPrerequisites(value));
  }
  rows[3].fixture_root=rows[0].fixture_root;
  let raw=JSON.stringify(rows[3]);await io.writeFile(reference.path,raw);reference.sha256=hash(raw);
  await assert.rejects(verifyPrerequisites(value));
  rows[3].fixture_root='/owned/writer1';rows[3].checks[4].status='unrun';
  raw=JSON.stringify(rows[3]);await io.writeFile(reference.path,raw);reference.sha256=hash(raw);
  await assert.rejects(verifyPrerequisites(value));
});
test('failure-only terminal budget reserves diagnosis and Quit and rejects stale identity',async()=>{
  const source=require.resolve('../e2e/organization-import-barrier.cjs');
  // Only the verified source package is substituted. Do not spawn an inspector.
  const Runner=compileFunction(fs.readFileSync(source,'utf8')+'\nverifyPolicy=async()=>{};return ImportBarrier;',
    ['require','module'])(createRequire(source),{exports:{}});
  for(const mode of ['normal','failure','wrong-image','late','signal']){
    const control=new Runner({gate:gate(),binding:{monitor:{executable:'/inert/python'}},workDeadline:Date.now()+60000});
    Object.assign(control,{closed:true,released:true,exit:{signal:mode==='signal'?'unknown':null},
      scientificChild:{...child(),executable_path_sha256:hash(mode==='wrong-image'?'/other':'/inert/python')},
      job:{job_uuid:id,owner_run_id:id,source_sha256:'a'.repeat(64)}});
    if(mode==='late')control.workDeadline=Date.now()-3000;
    let inspections=0;
    control.inspectSource=async(_,args,timeout)=>{
      inspections++;
      assert.equal(timeout,mode==='normal'?3000:18000);
      assert.equal(args.length,mode==='normal'?6:8);
      if(mode==='failure')assert.deepEqual(args.slice(-2),[id,'15000']);
      return {terminal_complete:true,child_absent:true,monitor_alive:true,lease_acquirability_required:false};
    };
    const attempt=control.terminal(id,{failure:mode!=='normal'});
    if(['normal','failure'].includes(mode)){await attempt;assert.equal(inspections,1);}
    else {await assert.rejects(attempt);assert.equal(inspections,0);}
    await assert.rejects(control.terminal(id,{failure:true}),/already attempted/);
  }
});

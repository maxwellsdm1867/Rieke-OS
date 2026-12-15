'use strict';
// In-memory pipe controls. No subprocess, application, network or signal.
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {createHash,randomUUID}=require('node:crypto');
const {EventEmitter}=require('node:events');
const {compileFunction}=require('node:vm');
const {createRequire}=require('node:module');
const path=require('node:path');
const fs=require('node:fs');
const filename=path.resolve(__dirname,'../e2e/organization-recovery-control.cjs');
const load=createRequire(filename),hash=v=>createHash('sha256').update(v).digest('hex');
const {RecoveryControl,SCENARIO,AUTHORITY,HELPER}=compileFunction(fs.readFileSync(filename,'utf8')+
  '\nreturn module.exports;',['require','module'])(name=>{
    if(name==='node:fs/promises')return {realpath:async x=>x===process.execPath?fs.realpathSync(x):x,
      readFile:async()=>Buffer.from('helper'),lstat:async()=>({isFile:()=>true})};
    if(name==='./organization-import-barrier.cjs')return {...load(name),verifyPolicy:async()=>{}};
    if(name==='node:child_process')return {spawn:()=>assert.fail('no real child')};
    return load(name);
  },{exports:{}});
function fixture(change=()=>{}) {
  const monitor_pid=2345601,database_pid=2345602,pid=2345603,childPid=2345604;
  const session_id=randomUUID(),project_uuid=randomUUID(),job_uuid=randomUUID(),source_sha256=hash('source');
  const job={job_uuid,source_sha256,owner_run_id:randomUUID()};
  const gate={format:'disco-organization-execution-gate',scenario:SCENARIO,version:8,control_authority:[...AUTHORITY],
    parent_review:'approved',status:'passed',valid_until:new Date(Date.now()+200000).toISOString(),harness_files:{[HELPER]:hash('helper')},
    import_barrier:{source_sha256,schema_version:1,hold_seconds:20,witness_seconds:10,
      lock_name:'recording_workspace_import',wait_query:"SELECT GET_LOCK('recording_workspace_import', 30)",
      wait_state:'User lock',driver_init_sql:['SET NAMES utf8mb4'],
      source_runtime:{python:'/source/python',python_realpath:'/real/python',psutil_version:'7.2.2'},
      driver:{name:'pymysql',version:'1.2.3',root:'/source/pymysql',metadata:'/source/METADATA',metadata_sha256:hash('metadata'),
        files:{},absent_optional_modules:['cryptography','nacl']}}};
  const binding={monitor:{pid:monitor_pid,executable:'/bundle/python'},database:{pid:database_pid,port:11111},app:{pid:2345605},root:{pid:2345606},session_id};
  const helper={pid,parent:process.pid,created:2,uid:process.getuid(),python_version:'3.11.13',driver_version:'1.2.3',
    psutil_version:'7.2.2',executable:'/real/python'};
  const child={pid:childPid,created:3,kernel_created:3,executable_path_sha256:hash(binding.monitor.executable)};
  const shared={session_id,project_uuid,job_uuid,database_pid};
  const witness={...shared,monitor_pid,child,source_sha256,child_connection_id:8,helper_connection_id:7,
    child_endpoint:['127.0.0.1',22222,'127.0.0.1',11111],wait_state:'User lock',wait_query_sha256:hash(gate.import_barrier.wait_query),
    lease:{child_fd:3,monitor_fd:4,path_sha256:hash('/project/.app-state-session.lock'),device:'1',inode:'2',
      uid:process.getuid(),mode:0o600,exclusive_probe_denied:true,child_kernel_lock_ownership_proven:false},
    elapsed_seconds:5,remaining_seconds:15};
  const release={lock_release_confirmed:true,connection_closed:true,reason:'commanded',deadline_expired:false,
    acquisition_attempted:true,release_elapsed_seconds:7};
  const responses={
    bind:{state:'held',helper,hold:{connection_id:7,instance_uuid:randomUUID(),database_pid,port:11111,remaining_seconds:19}},
    witness:{state:'witnessed',witness},
    recover:{state:'recovered',release,fault:{...shared,monitor_pid,child_pid:child.pid,child_connection_id:8,child_fd:3,
      claim_sha256:hash('claim'),decision_seconds:5.1,post_seconds:6,monitor_absent:true,recovery_required:true,
      child_reparented:true,database_reparented:true,exclusive_probe_denied:true,sole_owned_holder:true,descriptor_verified:true,wait_state:'User lock'},
      retirement:{...shared,progress_sha256:hash('progress'),monitor_job_sha256:hash('monitor'),
        child_absent:true,lease_acquired:true,authorization_status:409,drain_status:409,clean_shutdown:true,
        database_absent:true,stale_service_removed:true}}
  };
  const stream=Object.assign(new EventEmitter(),{pid,stdin:new EventEmitter(),stdout:new EventEmitter(),stderr:new EventEmitter()});
  const calls=[],state={closed:0,code:0};
  stream.stdin.write=(data,callback)=>{
    const request=JSON.parse(data);calls.push(request.op);
    assert.equal(request.sequence,calls.length);
    if(request.op==='recover')assert.deepEqual(Object.keys(request).sort(),['nonce','op','sequence']);
    const reply={version:1,nonce_sha256:hash(request.nonce),sequence:request.sequence,...responses[request.op]};
    const extra=change(reply,stream,state)||'';
    const line=JSON.stringify(reply)+'\n';
    stream.stdout.emit('data',Buffer.from(line.slice(0,15)));
    stream.stdout.emit('data',Buffer.from(line.slice(15)+extra));
    callback();
  };
  stream.stdin.end=()=>{state.closed++;queueMicrotask(()=>stream.emit('close',state.code,null));};
  const options={gate,binding,env:{HOME:'/fixture/home'},gatePath:'/a/gate',harnessRoot:'/src',fixtureRoot:'/fixture',
    projectUuid:project_uuid,projectPath:'/project',workDeadline:Date.now()+200000,
    spawnProcess:(command,args,opts)=>{
      assert.equal(command,'/source/python');assert.equal(opts.cwd,'/fixture');
      assert.deepEqual(args.slice(0,6),['-I','-B','-X','pycache_prefix=/fixture/barrier-bytecode','/src/'+HELPER,'recover-interrupted-import']);
      const left=Date.parse(args.at(-1))-Date.now();assert.ok(left>20000&&left<=35000);return stream;
    },
    inspect:async(_command,args)=>({stdout:JSON.stringify(args.at(-1)===String(process.pid)?
      {pid:process.pid,created:1,executable:fs.realpathSync(process.execPath)}:{pid,created:2,parent:process.pid,identity_verified:true})})};
  const control=new RecoveryControl(options);
  async function run(){await control.start();await control.witness(job);return control.recover();}
  return {control,options,job,state,run,calls,child};
}
test('v8 binds and witnesses once, requires receipt and closed helper, and has no generic control surface',async()=>{
  const {control,calls,state,run,child}=fixture();
  const result=await run();
  assert.equal(result.state,'recovered');assert.equal(state.closed,1);
  assert.deepEqual(control.evidence().child,child);
  assert.deepEqual(control.evidence().exit,{code:0,signal:null});
  assert.equal(control.evidence().recovery_attempted,true);
  for(const key of ['request','terminal','release'])assert.equal(control[key],undefined);
  await assert.rejects(control.recover());assert.deepEqual(calls,['bind','witness','recover']);
});
test('v8 cannot inherit v7, accept incomplete authority, or begin with insufficient budget',()=>{
  const {options}=fixture();
  for(const delta of [{version:7},{scenario:'import-barrier-feasibility-v1'},{parent_review:'pending'},{status:'proposed'},
    {control_authority:AUTHORITY.slice(0,2)},{control_authority:[...AUTHORITY,'extra']},{valid_until:new Date().toISOString()}]){
    assert.throws(()=>new RecoveryControl({...options,gate:{...options.gate,...delta}}));
  }
  assert.throws(()=>new RecoveryControl({...options,workDeadline:Date.now()+167000}));
});
for(const [label,patch] of Object.entries({
  'foreign session':r=>{r.fault.session_id=randomUUID();},
  'prior child':r=>{r.fault.child_pid++;},
  'unbound child lease':r=>{r.fault.child_fd++;},
  'foreign waiter':r=>{r.fault.child_connection_id++;},
  'unverified descriptor':r=>{delete r.fault.descriptor_verified;},
  'ambiguous lease':r=>{r.fault.sole_owned_holder=false;},
  'monitor present':r=>{r.fault.monitor_absent=false;},
  'reparent uncertainty':r=>{r.fault.database_reparented=false;},
  'late decision':r=>{r.fault.decision_seconds=10;r.fault.post_seconds=11;r.release.release_elapsed_seconds=12;},
  'decision before witness':r=>{r.fault.decision_seconds=4;},
  'release before proof':r=>{r.release.release_elapsed_seconds=5.5;},
  'failed release':r=>{r.release.lock_release_confirmed=false;},
  'wrong drain':r=>{r.retirement.drain_status=200;},
  'missing authorization':r=>{delete r.retirement.authorization_status;},
  'wrong database':r=>{r.retirement.database_pid++;},
  'wrong job':r=>{r.retirement.job_uuid=randomUUID();},
  'live child':r=>{r.retirement.child_absent=false;},
  'stale registry':r=>{r.retirement.stale_service_removed=false;},
  'unknown shutdown':r=>{r.retirement.clean_shutdown=false;},
  'unavailable claim':r=>{delete r.fault.claim_sha256;},
  'unbound output':r=>{r.fault.unexpected='must-not-retain';},
  'bad nonce':r=>{r.nonce_sha256=hash('wrong');},
  'wrong sequence':r=>{r.sequence++;},
  'duplicate':r=>JSON.stringify(r)+'\n',
  'partial':()=>'{',
  'stderr':(r,stream)=>{stream.stderr.emit('data',Buffer.from('must-not-retain'));},
  'failed exit':(r,s,state)=>{state.code=1;}
}))test('terminal failure blocks recovery replay: '+label,async()=>{
  const f=fixture((r,s,t)=>r.state==='recovered'?patch(r,s,t):'');
  await assert.rejects(f.run());await assert.rejects(f.control.recover());
  assert.equal(f.state.closed,1);assert.deepEqual(f.calls,['bind','witness','recover']);
  assert.ok(!JSON.stringify(f.control.evidence()).includes('must-not-retain'));
});
test('early helper failure preserves known child and prevents recovery',async()=>{
  const f=fixture(row=>{
    if(row.state!=='witnessed')return;
    row.child=row.witness.child;delete row.witness;
    Object.assign(row,{state:'failed',code:'invalid_owned_file',release:{lock_release_confirmed:true,connection_closed:true,
      reason:'failure',deadline_expired:false,acquisition_attempted:true,release_elapsed_seconds:5}});
  });
  await assert.rejects(f.run());await f.control.abort();
  assert.deepEqual(f.calls,['bind','witness']);assert.deepEqual(f.control.evidence().child,f.child);
  assert.equal(f.control.evidence().recovery_attempted,false);
});
test('foreign DB and invalid witness stop before recovery',async()=>{
  for(const change of [r=>{if(r.hold)r.hold.database_pid++;},r=>{if(r.witness)r.witness.source_sha256=hash('other');}]){
    const f=fixture(change);await assert.rejects(f.run());assert.ok(!f.calls.includes('recover'));assert.equal(f.state.closed,1);
  }
});

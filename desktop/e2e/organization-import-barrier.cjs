'use strict';
// Separate no-signal controller. The writer module supplies pure decoding and
// source-runtime admission only; its control class is never instantiated here.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {randomBytes, createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {strictJson, verifySourceRuntime} = require('./organization-writer-control.cjs');
const {run, within} = require('./organization-ownership.cjs');
const HELPER = 'tools/organization_import_barrier.py';
const SCENARIO = 'import-barrier-feasibility-v1';
const AUTHORITY = ['owned-import-advisory-lock', 'scoped-import-wait-observation'];
const WAIT_QUERY = "SELECT GET_LOCK('recording_workspace_import', 30)";
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const keys = (value, names) => assert.deepEqual(Object.keys(value || {}).sort(), [...names].sort());
const integer = (value, minimum = 0) => assert.ok(Number.isSafeInteger(value) && value >= minimum);
const positive = value => assert.ok(typeof value === 'number' && Number.isFinite(value) && value > 0);
const digest = value => assert.match(value, /^[0-9a-f]{64}$/);
const uuid = value => assert.match(value, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);

function policySchema(value) {
  keys(value, ['schema_version', 'source_runtime', 'driver', 'source_sha256', 'hold_seconds',
    'witness_seconds', 'lock_name', 'wait_query', 'wait_state', 'driver_init_sql']);
  assert.equal(value.schema_version, 1); digest(value.source_sha256);
  assert.equal(value.hold_seconds, 20); assert.equal(value.witness_seconds, 10);
  assert.equal(value.lock_name, 'recording_workspace_import'); assert.equal(value.wait_query, WAIT_QUERY);
  assert.equal(value.wait_state, 'User lock'); assert.deepEqual(value.driver_init_sql, ['SET NAMES utf8mb4']);
  keys(value.driver, ['name', 'version', 'root', 'files', 'metadata', 'metadata_sha256', 'absent_optional_modules']);
  assert.equal(value.driver.name, 'pymysql'); assert.equal(value.driver.version, '1.2.3');
  assert.deepEqual(value.driver.absent_optional_modules, ['cryptography', 'nacl']);
  assert.equal(value.source_runtime.psutil_version, '7.2.2');
}
async function fileHash(filename) {
  assert.equal(await fs.realpath(filename), filename); assert.ok((await fs.lstat(filename)).isFile());
  return sha(await fs.readFile(filename));
}
async function verifyPolicy(value, forbiddenRoots = []) {
  policySchema(value); await verifySourceRuntime(value.source_runtime, forbiddenRoots);
  const driver = value.driver, root = driver.root;
  assert.equal(await fs.realpath(root), root); assert.ok(within(value.source_runtime.prefix, root));
  for (const forbidden of forbiddenRoots) assert.ok(!within(forbidden, root));
  assert.equal(path.dirname(root), path.dirname(path.dirname(driver.metadata)));
  assert.equal(path.basename(path.dirname(driver.metadata)), 'pymysql-1.2.3.dist-info');
  assert.equal(path.basename(driver.metadata), 'METADATA');
  assert.equal(await fileHash(driver.metadata), driver.metadata_sha256);
  const files = {};
  async function visit(directory) {
    for (const name of await fs.readdir(directory)) {
      const filename = path.join(directory, name), info = await fs.lstat(filename);
      assert.ok(!info.isSymbolicLink());
      if (info.isDirectory()) await visit(filename);
      else if (/\.(py|so|dylib)$/.test(name)) files[path.relative(root, filename)] = await fileHash(filename);
    }
  }
  await visit(root); assert.ok(Object.keys(files).length > 0 && Object.keys(files).length <= 256);
  assert.deepEqual(files, driver.files);
  return {python_sha256:value.source_runtime.python_sha256, driver_files:files, driver_version:driver.version};
}
async function verifyPrerequisites(gate) {
  keys(gate.feasibility_prerequisites,['mask','writer']);const roots=new Set(),projects=new Set(),sessions=new Set(),results={};
  for(const [name,scenario,format] of [['mask','mask-json-roundtrip-v1','disco-organization-mask-roundtrip'],
    ['writer','writer-drain-v1','disco-organization-writer-drain']]) {
    const references=gate.feasibility_prerequisites[name],harnesses=new Set();
    assert.ok(Array.isArray(references)&&references.length===2);results[name]=[];
    for(const reference of references) {
      keys(reference,['path','sha256']);digest(reference.sha256);
      assert.equal(await fs.realpath(reference.path),reference.path);
      const stat=await fs.lstat(reference.path);assert.ok(stat.isFile()&&stat.size<=2*1024*1024);
      const bytes=await fs.readFile(reference.path);assert.equal(sha(bytes),reference.sha256);
      const receipt=strictJson(bytes);assert.equal(receipt.status,'passed');
      assert.equal(receipt.version,1);assert.equal(receipt.execution_gate_version,name==='mask'?3:4);
      assert.match(receipt.harness_commit,/^[a-f0-9]{40}$/);harnesses.add(receipt.harness_commit);
      assert.equal(receipt.scenario,scenario);assert.equal(receipt.format,format);assert.equal(receipt.candidate_commit,gate.candidate_commit);
      assert.equal(receipt.bundle_inventory_sha256,gate.bundle_inventory_sha256);assert.equal(receipt.fixture_receipt_sha256,gate.fixture_receipt_sha256);
      assert.deepEqual(receipt.failures,[]);assert.equal(receipt.checks.length,16);
      assert.ok(receipt.checks.every(row=>row.status==='passed'));
      const common=['preflight','clone','launch','project','import','pages','tree-selection','trace','group-save'];
      const expected=name==='mask'?[...common,'mask-roundtrip','mask-readback','first-quit','mask-reopen','reopened-mask-readback','final-quit','immutability']:
        [...common.map(value=>value==='import'?'writer-drain-import':value),'export','readback','first-quit','reopen','reopened-readback','final-quit','immutability'];
      assert.deepEqual(receipt.checks.map(row=>row.name),expected);
      const projectId=receipt.checks.find(row=>row.name==='project')?.evidence?.project_uuid;
      uuid(projectId);assert.ok(!projects.has(projectId));projects.add(projectId);
      assert.ok(typeof receipt.fixture_root==='string'&&path.isAbsolute(receipt.fixture_root)&&!roots.has(receipt.fixture_root));roots.add(receipt.fixture_root);
      assert.equal(receipt.process_sessions.length,2);
      const evidence=step=>receipt.checks.find(row=>row.name===step).evidence;
      assert.equal(evidence('launch').session_id,receipt.process_sessions[0].session_id);
      for(const row of receipt.process_sessions){
        assert.equal(row.exit_code,0);uuid(row.session_id);assert.ok(!sessions.has(row.session_id));sessions.add(row.session_id);
      }
      for(const step of ['first-quit','final-quit']){
        const exit=evidence(step);
        assert.equal(exit.exit_code,0);assert.equal(exit.root_service_record_removed,true);
        assert.equal(exit.runtime_admission_retired,true);assert.equal(exit.pid_creation_time_verified,true);
        assert.equal(exit.actual_child_preferences_verified,true);
      }
      if(name==='writer'){
        assert.deepEqual(evidence('writer-drain-import').strict_drain,{status:409,ready:false,busy:true});
        assert.equal(receipt.writer_refusal.drain_attempts,1);assert.equal(receipt.writer_refusal.delivery_uncertain,false);
        assert.equal(receipt.writer_control.released,true);assert.deepEqual(receipt.writer_control.exit,{code:0,signal:null});
      }else{
        for(const phase of ['mask-readback','reopened-mask-readback']){
          const read=evidence(phase);assert.equal(read.status,'passed');assert.equal(read.project_uuid,projectId);
          assert.equal(read.epochs,63);assert.equal(read.included,61);
        }
      }
      results[name].push({sha256:reference.sha256,project_uuid:projectId,fixture_root:receipt.fixture_root});
    }
    assert.equal(harnesses.size,1,'Matched prerequisite harness required');
  }
  return results;
}
function childSchema(child) {
  keys(child, ['pid', 'created', 'kernel_created', 'executable_path_sha256']);
  integer(child.pid, 2); positive(child.created); positive(child.kernel_created); digest(child.executable_path_sha256);
}
function releaseSchema(value) {
  keys(value, ['lock_release_confirmed', 'connection_closed', 'reason', 'deadline_expired', 'acquisition_attempted', 'release_elapsed_seconds']);
  for (const name of ['lock_release_confirmed','connection_closed','deadline_expired','acquisition_attempted'])
    assert.equal(typeof value[name], 'boolean');
  assert.ok(['commanded','failure','not-acquired','finalization'].includes(value.reason));
  if (value.release_elapsed_seconds !== null) {positive(value.release_elapsed_seconds); assert.ok(value.release_elapsed_seconds <= 20);}
}
function ackSchema(row, operation) {
  const base = ['version', 'state', 'sequence', 'nonce_sha256'];
  assert.equal(row.version, 1); integer(row.sequence, 1); assert.ok(row.sequence <= 16); digest(row.nonce_sha256);
  if (row.state === 'held') {
    assert.equal(operation, 'bind'); keys(row, [...base, 'helper', 'hold']);
    keys(row.helper, ['pid','created','parent','uid','executable','python_version','psutil_version','driver_version']);
    integer(row.helper.pid,2); integer(row.helper.parent,2); positive(row.helper.created);
    assert.equal(row.helper.uid,process.getuid()); assert.ok(path.isAbsolute(row.helper.executable));
    assert.equal(row.helper.python_version,'3.11.13'); assert.equal(row.helper.psutil_version,'7.2.2');
    assert.equal(row.helper.driver_version,'1.2.3');
    keys(row.hold,['connection_id','instance_uuid','database_pid','port','remaining_seconds']);
    integer(row.hold.connection_id,1); uuid(row.hold.instance_uuid); integer(row.hold.database_pid,2);
    integer(row.hold.port,1); assert.ok(row.hold.port<65536); positive(row.hold.remaining_seconds);
    assert.ok(row.hold.remaining_seconds <= 20);
  } else if (row.state === 'witnessed') {
    assert.equal(operation,'witness'); keys(row,[...base,'witness']); const proof=row.witness;
    keys(proof,['job_uuid','source_sha256','session_id','project_uuid','child','monitor_pid','database_pid',
      'helper_connection_id','child_connection_id','child_endpoint','wait_state','wait_query_sha256','lease','elapsed_seconds','remaining_seconds']);
    for (const name of ['job_uuid','session_id','project_uuid']) uuid(proof[name]); digest(proof.source_sha256);
    childSchema(proof.child); for(const name of ['monitor_pid','database_pid','helper_connection_id','child_connection_id']) integer(proof[name],1);
    assert.notEqual(proof.helper_connection_id,proof.child_connection_id);
    assert.equal(proof.wait_state,'User lock'); assert.equal(proof.wait_query_sha256,sha(WAIT_QUERY));
    assert.equal(proof.child_endpoint.length,4); assert.equal(proof.child_endpoint[0],'127.0.0.1');
    assert.equal(proof.child_endpoint[2],'127.0.0.1');
    for(const port of [proof.child_endpoint[1],proof.child_endpoint[3]]) {integer(port,1);assert.ok(port<65536);}
    positive(proof.elapsed_seconds); assert.ok(proof.elapsed_seconds < 10);
    positive(proof.remaining_seconds); assert.ok(proof.remaining_seconds <= 20);
    const lease=proof.lease;
    keys(lease,['device','inode','uid','mode','path_sha256','monitor_fd','child_fd','exclusive_probe_denied','child_kernel_lock_ownership_proven']);
    assert.match(lease.device,/^[0-9]+$/); assert.match(lease.inode,/^[0-9]+$/);
    assert.equal(lease.uid,process.getuid()); integer(lease.mode); assert.ok(lease.mode<=0o7777 && !(lease.mode&0o022));
    digest(lease.path_sha256); integer(lease.monitor_fd); integer(lease.child_fd);
    assert.equal(lease.exclusive_probe_denied,true); assert.equal(lease.child_kernel_lock_ownership_proven,false);
  } else {
    assert.ok(['released','failed'].includes(row.state));
    keys(row,[...base,'release',...(row.state==='failed'?['code','child']:[])]); releaseSchema(row.release);
    if(row.state==='released') {
      assert.equal(operation,'release'); assert.equal(row.release.reason,'commanded');
      assert.equal(row.release.lock_release_confirmed,true); assert.equal(row.release.connection_closed,true);
      assert.equal(row.release.deadline_expired,false); assert.equal(row.release.acquisition_attempted,true);
      positive(row.release.release_elapsed_seconds);
    } else {
      assert.match(row.code,/^[a-z][a-z0-9_]{0,79}$/); if(row.child!==null)childSchema(row.child);
    }
  }
}
const CONTROLLER = String.raw`
import json,os,pathlib,psutil,sys
p=psutil.Process(int(sys.argv[1]))
assert p.uids().real==os.getuid() and p.status()!=psutil.STATUS_ZOMBIE
print(json.dumps(dict(pid=p.pid,created=p.create_time(),executable=str(pathlib.Path(p.exe()).resolve()))))
`;
const HELPER_ANCHOR = String.raw`
import json,os,pathlib,psutil,sys
identity,argv,root,home=json.loads(sys.argv[1]),json.loads(sys.argv[2]),sys.argv[3],sys.argv[4]
p=psutil.Process(identity['pid'])
assert p.ppid()==identity['parent'] and p.uids().real==os.getuid() and p.status()!=psutil.STATUS_ZOMBIE
assert p.create_time()==identity['created'] and str(pathlib.Path(p.exe()).resolve())==identity['executable']
assert p.cmdline()==argv and p.cwd()==root
environment=p.environ()
assert environment.get('HOME')==home and environment.get('RIEKE_PREFERENCES_DIR')==home+'/.rieke-os'
assert p.create_time()==identity['created'] and p.ppid()==identity['parent']
print(json.dumps(dict(pid=p.pid,created=p.create_time(),parent=p.ppid(),identity_verified=True)))
`;
const TERMINAL = String.raw`
import json,os,pathlib,psutil,stat,sys
binding,child,project,job_uuid=json.loads(sys.argv[1]),json.loads(sys.argv[2]),pathlib.Path(sys.argv[3]),sys.argv[4]
def ancestry():
 for role,parent in [('app',int(sys.argv[5])),('root',binding['app']['pid']),('monitor',binding['root']['pid'])]:
  r=binding[role];p=psutil.Process(r['pid'])
  assert p.create_time()==r['created'] and p.ppid()==parent and p.uids().real==os.getuid() and p.status()!=psutil.STATUS_ZOMBIE
  assert str(pathlib.Path(p.exe()).resolve())==r['executable']
ancestry()
assert project.resolve(strict=True)==project and project.stat().st_uid==os.getuid()
def read(relative):
 p=project/relative
 assert p.resolve(strict=True)==p
 with os.fdopen(os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as stream:
  info=os.fstat(stream.fileno())
  assert stat.S_ISREG(info.st_mode) and info.st_uid==os.getuid() and info.st_nlink==1 and 0<info.st_size<=65536
  raw=stream.read(65537)
  current=p.lstat()
  assert len(raw)==info.st_size and os.path.samestat(info,current) and current.st_uid==info.st_uid and current.st_nlink==1
  return json.loads(raw.decode('utf-8'))
job_path='logs/app-jobs/'+job_uuid+'.json'
if len(sys.argv)==9:
 # Failure only. The monitor publishes complete after reaping the importer.
 import time
 wait_ms=int(sys.argv[8])
 assert 0<wait_ms<=15000
 end=time.monotonic()+wait_ms/1000
 while True:
  job=read(job_path)
  assert job['owner_run_id']==sys.argv[7] and job['source_sha256']==sys.argv[6]
  assert not job.get('requires_reconciliation') and not job.get('warnings')
  remaining=end-time.monotonic()
  assert remaining>0
  if job['status']=='complete':break
  assert job['status'] in ('validating','refreshing_workspace','rerunning_protocols')
  assert job['catalog_committed'] is (job['status']!='validating')
  time.sleep(min(.1,remaining))
 ancestry()
assert not psutil.pid_exists(child['pid'])
job=read(job_path)
if len(sys.argv)==9:assert job['owner_run_id']==sys.argv[7]
progress=read('logs/app-jobs/progress/'+job_uuid+'.json')
assert job['status']=='complete' and job['catalog_committed'] is True and not job.get('requires_reconciliation') and not job.get('warnings')
assert job['source_sha256']==sys.argv[6]
assert progress['pid']==child['pid'] and progress['process_created']==child['created'] and progress['catalog_committed'] is True
assert progress['stage']=='complete' and progress['commit_state']=='committed' and progress['outcome']=='completed'
print(json.dumps(dict(terminal_complete=True,child_absent=True,monitor_alive=True,lease_acquirability_required=False)))
`;

class ImportBarrier {
  constructor({gate,gatePath,harnessRoot,fixtureRoot,projectPath,projectUuid,binding,env,workDeadline,spawnProcess=spawn,inspect=run}) {
    assert.equal(gate.version,7); assert.equal(gate.scenario,SCENARIO); assert.deepEqual(gate.control_authority,AUTHORITY);
    assert.equal(gate.parent_review,'approved'); assert.equal(gate.status,'passed'); policySchema(gate.import_barrier);
    Object.assign(this,{gate,gatePath,harnessRoot,fixtureRoot,projectPath,projectUuid,binding,env,spawnProcess,inspect});
    this.workDeadline=workDeadline;
    this.pin=gate.import_barrier.source_runtime; this.nonce=randomBytes(32).toString('hex'); this.sequence=0;
    this.deadline=Math.min(Date.now()+35000,Date.parse(gate.valid_until),workDeadline);
    assert.ok(Number.isFinite(this.deadline)&&this.deadline-Date.now()>=30000);
    this.events=[];this.errors=[];this.buffer=Buffer.alloc(0);this.bytes=0;this.started=false;this.closed=false;this.released=false;
  }
  evidence() {return {nonce_sha256:sha(this.nonce),events:structuredClone(this.events),errors:[...this.errors],
    pid:this.child?.pid,exit:this.exit,helper_identity:this.identity,helper_anchor:this.helperAnchor,
    inspector_exit_unconfirmed:!!this.inspectUnconfirmed,released:this.released,child:this.scientificChild};}
  fail(message) {this.errors.push(message);this.pending?.reject(Error(message));this.pending=null;}
  observe(chunk) {
    this.bytes+=chunk.length;if(this.bytes>65536){this.fail('Barrier output bound');return;}
    this.buffer=Buffer.concat([this.buffer,chunk]);let index;
    while((index=this.buffer.indexOf(10))>=0) {
      const line=this.buffer.subarray(0,index);this.buffer=this.buffer.subarray(index+1);
      try {
        assert.ok(line.length<=4096&&this.events.length<16&&!this.released);
        const row=strictJson(line),pending=this.pending;
        assert.ok(pending||row.state==='failed');ackSchema(row,pending?.op);
        assert.equal(row.sequence,this.sequence);assert.equal(row.nonce_sha256,sha(this.nonce));
        if(this.errors.length)assert.equal(row.state,'failed');
        if(row.child)this.scientificChild=row.child;
        if(row.release?.lock_release_confirmed&&row.release.connection_closed&&!row.release.deadline_expired)this.released=true;
        this.events.push(row);this.pending=null;
        if(row.state==='failed') {this.errors.push('Barrier helper failed: '+row.code);pending?.reject(Error('Barrier helper failed: '+row.code));}
        else pending.resolve(row);
      }catch {this.fail('Invalid barrier helper response');}
    }
    if(this.buffer.length>4096)this.fail('Barrier line bound');
  }
  request(op,extra={}) {
    assert.ok(!this.pending&&!this.closed);assert.deepEqual(this.errors,[]);
    const raw=JSON.stringify({op,sequence:++this.sequence,nonce:this.nonce,...extra})+'\n';
    assert.ok(Buffer.byteLength(raw)<=4096&&this.sequence<=16);
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>this.fail('Barrier protocol deadline'),Math.max(1,this.deadline-Date.now()+1000));
      this.pending={op,resolve:value=>{clearTimeout(timer);resolve(value);},reject:error=>{clearTimeout(timer);reject(error);}};
      this.child.stdin.write(raw,error=>{if(error)this.fail('Barrier pipe failed');});
    });
  }
  async inspectSource(script,args,timeout=3000) {
    try {
      const {stdout}=await this.inspect(this.pin.python,['-I','-B','-X','pycache_prefix='+path.join(this.fixtureRoot,'barrier-observer-bytecode'),
        '-c',script,...args],{env:this.env,cwd:this.fixtureRoot,timeout,maxBuffer:4096});
      return strictJson(Buffer.from(stdout));
    } catch(error) {
      // The common no-signal runner never kills a timed-out inspector. Retain
      // resources if its exit cannot be established; a timeout is not absence.
      this.inspectUnconfirmed=true;throw error;
    }
  }
  async start() {
    assert.equal(this.started,false);this.started=true;
    await verifyPolicy(this.gate.import_barrier,[this.fixtureRoot,this.gate.candidate_bundle]);
    assert.equal(await fileHash(path.join(this.harnessRoot,HELPER)),this.gate.harness_files[HELPER]);
    const controller=await this.inspectSource(CONTROLLER,[String(process.pid)]);
    keys(controller,['pid','created','executable']);assert.equal(controller.pid,process.pid);positive(controller.created);
    assert.equal(controller.executable,await fs.realpath(process.execPath));
    const args=['-I','-B','-X','pycache_prefix='+path.join(this.fixtureRoot,'barrier-bytecode'),path.join(this.harnessRoot,HELPER),
      'hold-import-advisory-lock','--gate',this.gatePath,'--fixture-root',this.fixtureRoot,'--project-root',this.projectPath,
      '--project-uuid',this.projectUuid,'--deadline-utc',new Date(this.deadline).toISOString()];
    this.child=this.spawnProcess(this.pin.python,args,{env:this.env,cwd:this.fixtureRoot,stdio:['pipe','pipe','pipe']});
    this.exited=new Promise(resolve=>this.child.once('close',(code,signal)=>{
      if(this.buffer.length)this.fail('Incomplete barrier response');this.closed=true;this.exit={code,signal:signal||null};
      if(this.pending)this.fail('Barrier exited before acknowledgement');resolve(this.exit);
    }));
    this.child.once('error',()=>this.fail('Barrier spawn failed'));this.child.stdin.on('error',()=>this.fail('Barrier input closed'));
    this.child.stdout.on('data',chunk=>this.observe(chunk));this.child.stderr.on('data',()=>this.fail('Barrier unexpected stderr'));
    const row=await this.request('bind',{controller,binding:this.binding});assert.equal(row.state,'held');
    this.identity=row.helper;assert.equal(row.helper.pid,this.child.pid);assert.equal(row.helper.parent,process.pid);
    assert.equal(row.helper.executable,this.pin.python_realpath);
    assert.equal(row.hold.database_pid,this.binding.database.pid);assert.equal(row.hold.port,this.binding.database.port);
    this.helperAnchor=await this.inspectSource(HELPER_ANCHOR,[JSON.stringify(row.helper),JSON.stringify([this.pin.python,...args]),this.fixtureRoot,this.env.HOME]);
    assert.deepEqual(this.helperAnchor,{pid:this.child.pid,created:row.helper.created,parent:process.pid,identity_verified:true});
    this.hold=row.hold;return row;
  }
  async witness(job) {
    assert.ok(this.hold&&!this.witnessed&&!this.job);this.job={...job};
    const row=await this.request('witness',{job});assert.equal(row.state,'witnessed');
    const proof=row.witness;
    assert.equal(proof.job_uuid,job.job_uuid);assert.equal(proof.source_sha256,job.source_sha256);
    assert.equal(proof.session_id,this.binding.session_id);assert.equal(proof.project_uuid,this.projectUuid);
    assert.equal(proof.monitor_pid,this.binding.monitor.pid);assert.equal(proof.database_pid,this.binding.database.pid);
    assert.equal(proof.helper_connection_id,this.hold.connection_id);assert.equal(proof.child_endpoint[3],this.binding.database.port);
    assert.equal(proof.child.executable_path_sha256,sha(this.binding.monitor.executable));
    assert.equal(proof.lease.path_sha256,sha(path.join(this.projectPath,'.app-state-session.lock')));
    this.scientificChild=proof.child;this.witnessed=true;return proof;
  }
  async waitExit() {
    if(!this.child)return null;let timer;
    try{return await Promise.race([this.exited,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Barrier exit unconfirmed; fixture retained')),Math.max(1,this.deadline-Date.now()+3000));
    })]);}finally{clearTimeout(timer);}
  }
  async release() {
    assert.equal(this.witnessed,true);const row=await this.request('release');assert.equal(row.state,'released');
    this.child.stdin.end();assert.deepEqual(await this.waitExit(),{code:0,signal:null});assert.deepEqual(this.errors,[]);
    return this.evidence();
  }
  async abort() {
    if(this.child&&!this.closed)this.child.stdin.end();await this.waitExit();
    assert.ok(!this.inspectUnconfirmed,'Source inspector exit remains unconfirmed');
    assert.ok(!this.child||(this.released&&this.exit?.signal===null),'Own SQL release remains unconfirmed');return this.evidence();
  }
  async terminal(jobUuid,{failure=false}={}) {
    assert.ok(!this.terminalAttempted,'Terminal observation already attempted');
    this.terminalAttempted=true;
    assert.ok(this.scientificChild&&this.released&&this.closed,'Terminal observation requires confirmed helper release and child identity');
    uuid(jobUuid);await verifyPolicy(this.gate.import_barrier,[this.fixtureRoot,this.gate.candidate_bundle]);
    const args=[JSON.stringify(this.binding),JSON.stringify(this.scientificChild),this.projectPath,jobUuid,
      String(process.pid),this.gate.import_barrier.source_sha256];
    let wait=0;
    if(failure){
      assert.ok(!this.inspectUnconfirmed&&this.exit?.signal===null&&this.job?.job_uuid===jobUuid);
      assert.equal(this.scientificChild.executable_path_sha256,sha(this.binding.monitor.executable));
      assert.equal(this.job.source_sha256,this.gate.import_barrier.source_sha256);uuid(this.job.owner_run_id);
      // Leave 55 s for failure diagnostics and Quit within the 11-minute cap.
      wait=Math.min(15000,this.workDeadline+60000-Date.now()-55000-3000);
      assert.ok(Number.isInteger(wait)&&wait>0,'No terminal observation budget');
      args.push(this.job.owner_run_id,String(wait));
    }
    const result=await this.inspectSource(TERMINAL,args,3000+wait);
    assert.deepEqual(result,{terminal_complete:true,child_absent:true,monitor_alive:true,lease_acquirability_required:false});return result;
  }
}
module.exports={ImportBarrier,ackSchema,policySchema,verifyPolicy,verifyPrerequisites,SCENARIO,AUTHORITY,HELPER};

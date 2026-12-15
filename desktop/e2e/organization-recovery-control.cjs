'use strict';
// v8 only. An interrupted attempt is never retried or treated as permission to
// quit. Only the independently verified helper can recover its exact project.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {randomBytes,createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {run} = require('./organization-ownership.cjs');
const {strictJson} = require('./organization-writer-control.cjs');
const {ackSchema,policySchema,verifyPolicy} = require('./organization-import-barrier.cjs');
const HELPER='tools/organization_interrupted_recovery.py';
const SCENARIO='interrupted-import-recovery-v1';
const AUTHORITY=Object.freeze(['owned-import-advisory-lock','scoped-import-wait-observation',
  'single-owned-project-monitor-sigterm','recovery-health-and-drain','owned-native-database-retirement']);
const sha=value=>createHash('sha256').update(value).digest('hex');
const keys=(value,names)=>assert.deepEqual(Object.keys(value).sort(),names.sort());
const digest=value=>assert.match(value,/^[a-f0-9]{64}$/);
const uuid=value=>assert.match(value,/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
const positive=value=>assert.ok(Number.isFinite(value)&&value>0);

function admit(gate) {
  assert.equal(gate.format,'disco-organization-execution-gate');
  assert.equal(gate.version,8);assert.equal(gate.scenario,SCENARIO);
  assert.deepEqual(gate.control_authority,AUTHORITY);
  assert.equal(gate.parent_review,'approved');assert.equal(gate.status,'passed');
  policySchema(gate.import_barrier);
}
function recovered(row,witness) {
  keys(row,['version','state','sequence','nonce_sha256','release','fault','retirement']);
  const {version,sequence,nonce_sha256,release,fault,retirement}=row;
  ackSchema({version,sequence,nonce_sha256,state:'released',release},'release');
  const common={project_uuid:witness.project_uuid,session_id:witness.session_id,job_uuid:witness.job_uuid,
    database_pid:witness.database_pid};
  digest(fault.claim_sha256);
  positive(fault.decision_seconds);positive(fault.post_seconds);
  assert.ok(witness.elapsed_seconds<=fault.decision_seconds&&fault.decision_seconds<10&&
    fault.decision_seconds<=fault.post_seconds&&fault.post_seconds<20&&fault.post_seconds<=release.release_elapsed_seconds);
  assert.deepEqual(fault,{...common,monitor_pid:witness.monitor_pid,child_pid:witness.child.pid,
    child_connection_id:witness.child_connection_id,child_fd:witness.lease.child_fd,
    claim_sha256:fault.claim_sha256,decision_seconds:fault.decision_seconds,post_seconds:fault.post_seconds,
    monitor_absent:true,recovery_required:true,child_reparented:true,database_reparented:true,
    exclusive_probe_denied:true,sole_owned_holder:true,descriptor_verified:true,wait_state:'User lock'});
  digest(retirement.progress_sha256);digest(retirement.monitor_job_sha256);
  assert.notEqual(retirement.progress_sha256,retirement.monitor_job_sha256);
  assert.deepEqual(retirement,{...common,progress_sha256:retirement.progress_sha256,
    monitor_job_sha256:retirement.monitor_job_sha256,child_absent:true,lease_acquired:true,
    authorization_status:409,drain_status:409,clean_shutdown:true,database_absent:true,stale_service_removed:true});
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

class RecoveryControl {
  #witness;
  #attempted=false;
  #ended=false;
  constructor({gate,gatePath,harnessRoot,fixtureRoot,projectPath,projectUuid,binding,env,workDeadline,spawnProcess=spawn,inspect=run}) {
    admit(gate);
    Object.assign(this,{gate,gatePath,harnessRoot,fixtureRoot,projectPath,projectUuid,binding,env,spawnProcess,inspect});
    this.pin=gate.import_barrier.source_runtime;
    this.nonce=randomBytes(32).toString('hex');this.sequence=0;
    this.deadline=Date.now()+35000;
    assert.ok(Number.isFinite(workDeadline)&&Math.min(workDeadline,Date.parse(gate.valid_until))>=this.deadline+133000);
    this.events=[];this.errors=[];this.buffer=Buffer.alloc(0);this.bytes=0;
    this.started=false;this.closed=false;this.released=false;
  }
  evidence() {
    return structuredClone({nonce_sha256:sha(this.nonce),events:this.events,errors:this.errors,pid:this.child?.pid,
      exit:this.exit,helper_identity:this.identity,helper_anchor:this.helperAnchor,inspector_exit_unconfirmed:!!this.inspectUnconfirmed,
      released:this.released,child:this.scientificChild,recovery_attempted:this.#attempted});
  }
  #end() {
    if(!this.#ended){
      this.#ended=true;
      if(this.child&&!this.closed&&!this.child.stdin.destroyed)this.child.stdin.end();
    }
  }
  #fail(message) {
    if(this.errors.length<8)this.errors.push(message);
    this.pending?.reject(Error(message));this.pending=null;
    this.#end();
  }
  #observe(chunk) {
    this.bytes+=chunk.length;
    if(this.bytes>65536){this.#fail('Recovery output bound');return;}
    this.buffer=Buffer.concat([this.buffer,chunk]);let index;
    while((index=this.buffer.indexOf(10))!==-1) {
      const line=this.buffer.subarray(0,index);this.buffer=this.buffer.subarray(index+1);
      try {
        assert.ok(line.length<=4096&&this.events.length<3&&!this.released);
        const row=strictJson(line),pending=this.pending;
        assert.equal(row.sequence,this.sequence);assert.equal(row.nonce_sha256,sha(this.nonce));
        if(row.state==='failed'){
          ackSchema(row,pending?.op);
          if(row.child&&this.#witness)assert.deepEqual(row.child,this.#witness.child);
          if(row.child)this.scientificChild=row.child;
        }else{
          assert.ok(pending&&!this.errors.length&&Date.now()<this.deadline);
          if(pending.op==='recover'){
            assert.equal(row.state,'recovered');recovered(row,this.#witness);
          }else ackSchema(row,pending.op);
        }
        if(row.release?.lock_release_confirmed&&row.release.connection_closed&&!row.release.deadline_expired)this.released=true;
        this.events.push(row);
        if(row.state==='failed')this.#fail('Recovery helper failed: '+row.code);
        else {this.pending=null;pending.resolve(row);}
      }catch{this.#fail('Invalid recovery response');}
    }
    if(this.buffer.length>4096)this.#fail('Recovery line bound');
  }
  #request(op,extra={}) {
    assert.ok(!this.pending&&!this.closed&&!this.#ended&&!this.errors.length&&Date.now()<this.deadline);
    assert.equal(op,['bind','witness','recover'][this.sequence]);
    const raw=JSON.stringify({op,sequence:++this.sequence,nonce:this.nonce,...extra})+'\n';
    assert.ok(Buffer.byteLength(raw)<=4096);
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>this.#fail('Recovery protocol deadline'),Math.max(1,this.deadline-Date.now()));
      this.pending={op,resolve:value=>{clearTimeout(timer);resolve(value);},reject:error=>{clearTimeout(timer);reject(error);}};
      try{this.child.stdin.write(raw,error=>{if(error)this.#fail('Recovery pipe failed');});}
      catch{this.#fail('Recovery pipe failed');}
    });
  }
  async #inspectSource(script,args,timeout=3000) {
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
    try {
      admit(this.gate);
      await verifyPolicy(this.gate.import_barrier,[this.fixtureRoot,this.gate.candidate_bundle]);
      const helper=path.join(this.harnessRoot,HELPER);
      assert.equal(await fs.realpath(helper),helper);assert.ok((await fs.lstat(helper)).isFile());
      assert.equal(sha(await fs.readFile(helper)),this.gate.harness_files[HELPER]);
      const controller=await this.#inspectSource(CONTROLLER,[String(process.pid)]);
      keys(controller,['pid','created','executable']);assert.equal(controller.pid,process.pid);positive(controller.created);
      assert.equal(controller.executable,await fs.realpath(process.execPath));
      const args=['-I','-B','-X','pycache_prefix='+path.join(this.fixtureRoot,'barrier-bytecode'),helper,
        'recover-interrupted-import','--gate',this.gatePath,'--fixture-root',this.fixtureRoot,'--project-root',this.projectPath,
        '--project-uuid',this.projectUuid,'--deadline-utc',new Date(this.deadline).toISOString()];
      assert.ok(!this.#ended&&this.deadline-Date.now()>=20000);
      this.child=this.spawnProcess(this.pin.python,args,{env:this.env,cwd:this.fixtureRoot,stdio:['pipe','pipe','pipe']});
      this.exited=new Promise(resolve=>this.child.once('close',(code,signal)=>{
        this.closed=true;this.exit={code,signal:signal||null};
        if(this.buffer.length)this.#fail('Incomplete recovery response');
        if(this.pending)this.#fail('Recovery exited before acknowledgement');resolve(this.exit);
      }));
      this.child.once('error',()=>this.#fail('Recovery spawn failed'));this.child.stdin.on('error',()=>this.#fail('Recovery input closed'));
      this.child.stdout.on('data',chunk=>this.#observe(chunk));this.child.stderr.on('data',()=>this.#fail('Recovery unexpected stderr'));
      const row=await this.#request('bind',{controller,binding:this.binding});assert.equal(row.state,'held');
      this.identity=row.helper;assert.equal(row.helper.pid,this.child.pid);assert.equal(row.helper.parent,process.pid);
      assert.equal(row.helper.executable,this.pin.python_realpath);
      assert.equal(row.hold.database_pid,this.binding.database.pid);assert.equal(row.hold.port,this.binding.database.port);
      this.helperAnchor=await this.#inspectSource(HELPER_ANCHOR,[JSON.stringify(row.helper),JSON.stringify([this.pin.python,...args]),this.fixtureRoot,this.env.HOME]);
      assert.deepEqual(this.helperAnchor,{pid:this.child.pid,created:row.helper.created,parent:process.pid,identity_verified:true});
      assert.ok(!this.#ended&&!this.closed&&!this.errors.length);
      this.hold=row.hold;return structuredClone(row);
    }catch(error){this.#end();throw error;}
  }
  async witness(job) {
    try {
      assert.ok(this.hold&&!this.job&&!this.#witness);
      keys(job,['job_uuid','owner_run_id','source_sha256']);uuid(job.job_uuid);uuid(job.owner_run_id);
      assert.equal(job.source_sha256,this.gate.import_barrier.source_sha256);
      this.job=structuredClone(job);
      const row=await this.#request('witness',{job});assert.equal(row.state,'witnessed');
      const proof=row.witness;
      assert.equal(proof.job_uuid,this.job.job_uuid);assert.equal(proof.source_sha256,this.job.source_sha256);
      assert.equal(proof.session_id,this.binding.session_id);assert.equal(proof.project_uuid,this.projectUuid);
      assert.equal(proof.monitor_pid,this.binding.monitor.pid);assert.equal(proof.database_pid,this.binding.database.pid);
      assert.equal(proof.helper_connection_id,this.hold.connection_id);assert.equal(proof.child_endpoint[3],this.binding.database.port);
      assert.equal(proof.child.executable_path_sha256,sha(this.binding.monitor.executable));
      assert.equal(proof.lease.path_sha256,sha(path.join(this.projectPath,'.app-state-session.lock')));
      const ids=[proof.child.pid,proof.monitor_pid,proof.database_pid,this.child.pid,
        this.binding.root.pid,this.binding.app.pid,process.pid];
      assert.equal(new Set(ids).size,ids.length);
      assert.ok(!this.#ended&&!this.closed&&!this.errors.length);
      this.scientificChild=proof.child;this.#witness=structuredClone(proof);return structuredClone(proof);
    }catch(error){this.#end();throw error;}
  }
  async recover() {
    assert.ok(this.#witness&&!this.#attempted&&!this.#ended&&Date.now()<this.deadline);
    this.#attempted=true;
    try {
      admit(this.gate);
      this.deadline=Date.now()+130000;
      assert.ok(this.deadline+3000<=Date.parse(this.gate.valid_until));
      const row=await this.#request('recover');
      this.#end();
      assert.deepEqual(await this.waitExit(),{code:0,signal:null});assert.deepEqual(this.errors,[]);
      assert.equal(this.released,true);return structuredClone(row);
    }finally{this.#end();}
  }
  async waitExit() {
    if(!this.child)return null;
    let timer;
    try{return await Promise.race([this.exited,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Recovery exit unconfirmed; fixture retained')),Math.max(1,this.deadline-Date.now()+3000));
    })]);}finally{clearTimeout(timer);}
  }
  async abort() {
    this.#end();await this.waitExit();
    assert.ok(!this.inspectUnconfirmed,'Source inspector exit remains unconfirmed');
    assert.ok(!this.child||(this.released&&this.exit?.signal===null),'Own SQL release remains unconfirmed');
    return this.evidence();
  }
}
module.exports={RecoveryControl,SCENARIO,AUTHORITY,HELPER};

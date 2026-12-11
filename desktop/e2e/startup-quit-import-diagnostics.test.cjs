'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const vm=require('node:vm');
const {createRequire}=require('node:module');
const {createHash}=require('node:crypto');
const {test}=require('node:test');
const {captureImportFailure}=require('./startup-quit-import-diagnostics.cjs');
const id='11111111-2222-3333-4444-555555555555';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function fixture(t){
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'rieke-packaged-ui-e2e-startup-quit-diagnostics-')));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const project=path.join(root,'home/projects/synthetic');
  const logs=path.join(project,'logs/app-jobs');
  await fs.mkdir(path.join(logs,'progress'),{recursive:true});
  return {root,project,logs,args:{fixtureRoot:root,projectPath:project,jobUuid:id}};
}
test('captures the owned job, progress and worker structure without free-form secrets',async t=>{
  const f=await fixture(t),secret='PRIVATE_SENTINEL_PASSWORD',message='Import stopped: ProgrammingError: '+secret;
  const job={status:'interrupted',catalog_committed:null,requires_reconciliation:true,
    error:message,diagnostics:{stage:'writing_catalog',error_type:'ProgrammingError',message},
    password:secret,environment:{API_KEY:secret},log_path:'/outside/'+secret};
  const progress={version:1,stage:'failed',workflow_stage:'writing_catalog',commit_state:'unknown',
    outcome:'failed',pid:42,process_created:123,completed:2,total:63,error:message,credential:secret};
  const log='Traceback (most recent call last):\n  File "/owned/recording_workspace.py", line 89, in '+secret+
    '\n    connection(password="'+secret+'")\nProgrammingError: '+secret+'\n';
  await fs.writeFile(path.join(f.logs,id+'.json'),JSON.stringify(job));
  await fs.writeFile(path.join(f.logs,'progress',id+'.json'),JSON.stringify(progress));
  await fs.writeFile(path.join(f.logs,id+'.log'),log);
  const result=await captureImportFailure({...f.args,observed:{...job,job_uuid:id,progress}});
  assert.equal(result.status,'captured');assert.equal(result.observed.status,'interrupted');
  assert.equal(result.observed.catalog_committed,null);
  assert.equal(result.observed.diagnostics.error_type,'ProgrammingError');
  assert.equal(result.files.progress.summary.workflow_stage,'writing_catalog');
  assert.equal(result.files.progress.summary.commit_state,'unknown');
  assert.deepEqual(result.files.worker_log.summary.frames,[{file:'recording_workspace.py',line:89}]);
  assert(result.files.worker_log.summary.exception_types.includes('ProgrammingError'));
  assert.equal(result.files.worker_log.captured_sha256,hash(log));
  assert.equal(result.observed.error.text_withheld,true);
  assert(!JSON.stringify(result).includes(secret));assert(!JSON.stringify(result).includes('API_KEY'));
  assert.equal(await fs.readFile(path.join(f.logs,id+'.log'),'utf8'),log,'Diagnostics must not change worker evidence');
});
test('missing, malformed and oversized evidence never becomes a complete snapshot',async t=>{
  const f=await fixture(t);
  let result=await captureImportFailure(f.args);
  assert.deepEqual(Object.values(result.files).map(row=>row.status),['missing','missing','missing']);
  await fs.writeFile(path.join(f.logs,id+'.json'),'{"status":');
  await fs.writeFile(path.join(f.logs,'progress',id+'.json'),' '.repeat(65537));
  const bytes=Buffer.from('private preamble\n'+'x'.repeat(20000)+'\nModuleNotFoundError: No module named "private_name"\n');
  await fs.writeFile(path.join(f.logs,id+'.log'),bytes);
  result=await captureImportFailure(f.args);
  assert.equal(result.files.job.status,'unreadable-json');
  assert.equal(result.files.progress.status,'incomplete');
  assert.equal(result.files.worker_log.truncated,true);
  assert.equal(result.files.worker_log.captured_bytes,16384);
  assert.equal(result.files.worker_log.captured_sha256,hash(bytes.subarray(-16384)));
  assert.deepEqual(result.files.worker_log.summary.categories,['missing_python_module']);
  assert(!JSON.stringify(result).includes('private_name'));
});
test('rejects linked logs and never follows paths from job data',async t=>{
  const f=await fixture(t),outside=path.join(f.root,'outside-private.txt');
  await fs.writeFile(outside,'SECRET_OUTSIDE');
  await fs.symlink(outside,path.join(f.logs,id+'.log'));
  const result=await captureImportFailure({...f.args,observed:{job_uuid:id,status:'interrupted',
    log_path:outside,progress_path:outside,diagnostics:{traceback_path:outside}}});
  assert.equal(result.files.worker_log.status,'refused');
  assert.equal(result.files.job.status,'missing');assert.equal(result.files.progress.status,'missing');
  assert(!JSON.stringify(result).includes(outside));assert(!JSON.stringify(result).includes('SECRET_OUTSIDE'));
  await fs.unlink(path.join(f.logs,id+'.log'));
  await fs.link(outside,path.join(f.logs,id+'.log'));
  assert.equal((await captureImportFailure(f.args)).files.worker_log.status,'refused');
});
test('refuses an unrelated project, malformed identity or mismatched observation',async t=>{
  const f=await fixture(t);
  for(const extra of [{projectPath:f.root},{jobUuid:'../other'},
    {observed:{job_uuid:'66666666-7777-8888-9999-aaaaaaaaaaaa'}}]){
    const result=await captureImportFailure({...f.args,...extra});
    assert.equal(result.status,'refused');assert.equal(result.files,undefined);
  }
});
async function harness(f){
  const filename=path.join(__dirname,'startup-quit.e2e.cjs'),realRequire=createRequire(filename);
  function localRequire(name){
    if(name==='./startup-quit-import-diagnostics.cjs')return {captureImportFailure:args=>captureImportFailure({...args,python:process.env.DISCO_TEST_PYTHON||'/usr/bin/python3'})};
    if(name==='./helpers.cjs')return {ownedControl(){throw Error('No native control in source tests');}};
    if(name==='node:os')return {...os,tmpdir:()=>f.root};
    return realRequire(name);
  }
  const moduleObject={exports:{}};
  const source=await fs.readFile(filename,'utf8');
  const expose=`
module.exports={
  receipt,
  science:checkScience,
  main,
  configureScience(value){
    fixture={root:value.root,seed:{recording:'/synthetic.h5',epoch:{},epochs:63}};
    project={path:value.project};generation=value.root+'/owned-bundle/Disco.app';
    projectClient=async()=>({query:async route=>route==='/api/imports'?{job_uuid:value.id}:{jobs:[{job_uuid:value.id,status:value.status}]},row:{}});
    poll=async(_label,_timeout,observe)=>observe();
  },
  simulateMainFailure(){
    preflight=async()=>({});
    install=async()=>({});
    start=async()=>{target={pid:123};return {};};
    checkScience=async()=>{receipt.import_failure={status:'captured',observed:{status:'interrupted'}};throw Error('Synthetic import ended interrupted');};
    quit=async()=>{
      module.exports.savedBeforeQuit=await read(output);
      throw Error('separate cleanup failure');
    };
  }
};`;
  new vm.Script(source+'\n'+expose,{filename}).runInNewContext({
    require:localRequire,module:moduleObject,__dirname:path.join(f.root,'controller/desktop/e2e'),
    process:{platform:'darwin',arch:'arm64',pid:process.pid,env:{}},Buffer,URL,fetch,
    performance,AbortSignal,setTimeout,clearTimeout});
  return moduleObject.exports;
}
for(const status of ['failed','interrupted','duplicate','complete_with_warnings','cancelled'])
  test('actual science driver preserves terminal refusal for '+status,async t=>{
    const f=await fixture(t),loaded=await harness(f);
    loaded.configureScience({root:f.root,project:f.project,id,status});
    await assert.rejects(loaded.science(true),new RegExp('Synthetic import ended '+status));
    assert.equal(loaded.receipt.import_failure.observed.status,status);
    assert.equal(loaded.receipt.passed,false);
  });
test('actual failure path saves the original failure and diagnostics before cleanup',async t=>{
  const f=await fixture(t),loaded=await harness(f);
  loaded.simulateMainFailure();
  await assert.rejects(loaded.main(),/Synthetic import ended interrupted/);
  assert.equal(loaded.savedBeforeQuit.error,'Synthetic import ended interrupted');
  assert.equal(loaded.savedBeforeQuit.failed_stage,'import recording and verify known samples');
  assert.equal(loaded.savedBeforeQuit.import_failure.observed.status,'interrupted');
  assert.equal(loaded.savedBeforeQuit.failure_cleanup_error,undefined);
  assert.equal(loaded.receipt.error,'Synthetic import ended interrupted');
  assert.equal(loaded.receipt.failure_cleanup_error,'separate cleanup failure');
});

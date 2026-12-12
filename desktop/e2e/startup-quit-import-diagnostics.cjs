'use strict';
// Only the one synthetic import's known files are observed. Free-form diagnostic
// text is hashed and classified, never copied into the public CI artifact.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {execFile} = require('node:child_process');
const path = require('node:path');
const {createHash} = require('node:crypto');
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const STAGES = new Set(['queued','checking_duplicates','freezing_baselines','validating',
  'source_hashing','parsing','validating_metadata','verifying_source_hash','writing_catalog',
  'verifying_catalog','catalog_committed','finalizing_files','refreshing_workspace',
  'rerunning_protocols','preparing_supporting_voltage','indexing_shared_annotations',
  'preparing_native_tag_lookup','preparing_tag_filters','preparing_tag_summary',
  'preparing_tag_suggestions','indexing_dataset_tags','preparing_protocol_reads',
  'complete','failed','duplicate','complete_with_warnings','interrupted','cancelled',
  'subprocess','job_log','progress_log','validation','workspace_finalization','post_commit']);
const ERROR_TYPES = new Set(['AssertionError','ValueError','TypeError','KeyError','AttributeError',
  'ImportError','ModuleNotFoundError','FileNotFoundError','PermissionError','OSError',
  'RuntimeError','TimeoutError','OperationalError','IntegrityError','DataError',
  'ProgrammingError','DataJointError','DatabaseError','InterfaceError','InternalError',
  'NotSupportedError','OverflowError','MemoryError','ImportProcessStopped','CatalogIdentityConflict']);
const FRAME_FILES = new Set(['recording_workspace.py','workspace_api.py',
  'workspace_import_progress.py','parse_data.py']);
const CATEGORIES = [
  ['worker_inactive', /The import worker belongs to an earlier server session or is no longer active/],
  ['job_metadata_unreadable', /Saved job metadata is unreadable/],
  ['worker_stopped', /Import process stopped|Import stopped:/],
  ['missing_recorded_data_file', /WARNING: No data file found in block/],
  ['python_traceback', /Traceback \(most recent call last\):/],
  ['missing_python_module', /ModuleNotFoundError: No module named/],
  ['permission_denied', /Permission denied|PermissionError:/],
  ['connection_refused', /Connection refused|Can't connect to MySQL server/],
  ['out_of_memory', /MemoryError:|Cannot allocate memory/],
];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const known = (value, choices) => choices.has(value) ? value : 'other';
const inside = (root, file) => file.startsWith(root + path.sep);

function diagnosticText(value) {
  if(typeof value !== 'string')return {present:false};
  const bytes=Buffer.from(value);
  return {present:true,bytes:bytes.length,sha256:digest(bytes),text_withheld:true,
    categories:CATEGORIES.filter(([,pattern])=>pattern.test(value)).map(([name])=>name),
    exception_types:[...ERROR_TYPES].filter(name=>new RegExp('(?:^|\\n|Import stopped: )'+name+':').test(value))};
}
function progressSummary(value) {
  if(!value || typeof value !== 'object' || Array.isArray(value))return {present:false};
  const result={present:true};
  for(const key of ['stage','workflow_stage'])if(key in value)result[key]=known(value[key],STAGES);
  if('commit_state' in value)result.commit_state=known(value.commit_state,new Set(['not_started','unknown','committed']));
  if('outcome' in value)result.outcome=known(value.outcome,new Set(['completed','failed','cancelled']));
  for(const key of ['catalog_committed'])if(value[key]===null || typeof value[key]==='boolean')result[key]=value[key];
  for(const key of ['pid','process_created','completed','total'])
    if(typeof value[key]==='number' && Number.isFinite(value[key]) && value[key]>=0)result[key]=value[key];
  if('error_type' in value)result.error_type=known(value.error_type,ERROR_TYPES);
  for(const key of ['error','message','progress_write_error'])if(key in value)result[key]=diagnosticText(value[key]);
  return result;
}
function jobSummary(value) {
  if(!value || typeof value !== 'object' || Array.isArray(value))return {present:false};
  const result={present:true};
  if('status' in value)result.status=known(value.status,STAGES);
  for(const key of ['catalog_committed','requires_reconciliation','monitor_alive'])
    if(value[key]===null || typeof value[key]==='boolean')result[key]=value[key];
  if('error_type' in value)result.error_type=known(value.error_type,ERROR_TYPES);
  for(const key of ['error','message','audit_write_error'])if(key in value)result[key]=diagnosticText(value[key]);
  if('diagnostics' in value)result.diagnostics=progressSummary(value.diagnostics);
  if('progress' in value)result.progress=progressSummary(value.progress);
  if(Array.isArray(value.warnings)){
    result.warnings=value.warnings.slice(0,8).map(progressSummary);
    result.warnings_truncated=value.warnings.length>8;
  }
  return result;
}
async function ownedDirectory(directory) {
  assert.equal(path.resolve(directory),directory);
  assert.equal(await fs.realpath(directory),directory);
  const stat=await fs.lstat(directory);
  assert.ok(stat.isDirectory() && stat.uid===process.getuid());
}
async function readSnapshot(project, relative, {fixtureRoot,python,tail=false,json=false,onJson}={}) {
  try {
    // Node does not expose openat. The stdlib-only reader holds each directory
    // descriptor and refuses symlinks before reading any leaf bytes.
    const encoded=await new Promise((resolve,reject)=>{
      const child=execFile(python,['-I','-B',path.join(__dirname,'startup_quit_import_read.py')],
        {timeout:5000,maxBuffer:131072,encoding:'utf8',
          env:{HOME:path.join(fixtureRoot,'home'),TMPDIR:fixtureRoot,PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8'}},
        (error,stdout)=>error?reject(error):resolve(stdout));
      child.stdin.on('error',reject);
      child.stdin.end(JSON.stringify({fixture_root:fixtureRoot,project_path:project,relative_path:relative,tail}));
    });
    const result=JSON.parse(encoded);
    if(result.status!=='captured')return {...result,relative_path:relative};
    const captured=Buffer.from(result.content_base64,'base64');
    delete result.content_base64;
    assert.equal(captured.length,result.captured_bytes);
    assert.equal(digest(captured),result.captured_sha256);
    if(json){
      if(result.truncated || result.changed_during_read)return {...result,status:'incomplete',content_withheld:true};
      try {
        const value=JSON.parse(captured);
        result.summary=relative.includes('/progress/')?progressSummary(value):jobSummary(value);
        if(onJson)onJson(value);
      }
      catch {return {...result,status:'unreadable-json',content_withheld:true};}
    } else {
      const text=captured.toString('utf8');
      result.summary=diagnosticText(text);
      result.summary.frames=text.split('\n').flatMap(line=>{
        const match=/^\s*File "([^"]+)", line (\d+)(?:,|$)/.exec(line);
        const file=match && path.basename(match[1]);
        return FRAME_FILES.has(file)?[{file,line:Number(match[2])}]:[];
      }).slice(-12);
    }
    return result;
  } catch {
    return {status:'refused',relative_path:relative,reason:'owned-descriptor-read-failed'};
  }
}
async function captureWorkerTraceback(project, records, reader) {
  const unavailable={status:'unavailable',reason:'no-bound-worker-traceback'};
  const refused={status:'refused',reason:'worker-traceback-binding-failed'};
  const {job,progress}=records;
  if(!progress || typeof progress!=='object' || Array.isArray(progress) ||
      !('child_job_file' in progress) || !('traceback_path' in progress))
    return {worker_traceback:unavailable};
  if(!job || typeof job.source!=='string' || !job.source || progress.version!==1 ||
      progress.stage!=='failed' || progress.outcome!=='failed' ||
      typeof progress.child_job_file!=='string' || typeof progress.traceback_path!=='string')
    return {worker_traceback:refused};
  // These paths are references, not read targets. Admit one exact worker UUID
  // and derive both paths under this synthetic project's fixed logs directory.
  const workerUuid=path.basename(progress.child_job_file,'.json');
  const relative='logs/imports/'+workerUuid;
  if(!UUID.test(workerUuid) || progress.child_job_file!==path.join(project,relative+'.json') ||
      progress.traceback_path!==path.join(project,relative+'.traceback.txt'))
    return {worker_traceback:refused};
  let worker;
  const worker_job=await readSnapshot(project,relative+'.json',
    {...reader,json:true,onJson:value=>{worker=value;}});
  const committed=progress.catalog_committed;
  const status=committed===true?'complete_with_warnings':committed===null?'interrupted':'failed';
  const commitState=committed===true?'committed':committed===null?'unknown':'not_started';
  // The API rethrows a known uncommitted child failure as ValueError, retaining
  // its message, workflow stage and paths in the progress sidecar.
  const errorTypeMatches=worker && (worker.error_type===progress.error_type ||
    (committed===false && progress.error_type==='ValueError' && job.diagnostics?.error_type==='ValueError'));
  if(!worker || worker.source!==job.source || ![true,false,null].includes(committed) ||
      worker.catalog_committed!==committed || worker.status!==status || progress.commit_state!==commitState ||
      typeof worker.error!=='string' || !worker.error || worker.error!==progress.error ||
      typeof worker.error_type!=='string' || !worker.error_type || !errorTypeMatches ||
      typeof worker.stage!=='string' || worker.stage!==progress.workflow_stage)
    return {worker_job,worker_traceback:refused};
  return {worker_job,worker_traceback:await readSnapshot(project,relative+'.traceback.txt',{...reader,tail:true})};
}
async function captureImportFailure({fixtureRoot,projectPath,jobUuid,observed,python='/usr/bin/python3'}) {
  const result={format:'disco-startup-import-diagnostics',version:1,status:'captured',
    text_policy:'Free-form text withheld; only known categories, states, exception classes and source-frame locations are retained.'};
  try {
    assert.match(jobUuid,UUID);
    await ownedDirectory(fixtureRoot);
    assert.ok(path.basename(fixtureRoot).startsWith('rieke-packaged-ui-e2e-startup-quit-'));
    await ownedDirectory(projectPath);
    assert.ok(inside(path.join(fixtureRoot,'home/projects'),projectPath));
    assert.ok(!observed || observed.job_uuid===jobUuid);
  } catch {
    return {...result,status:'refused',reason:'synthetic-fixture-or-job-identity-check-failed'};
  }
  result.job_uuid=jobUuid;
  result.observed=jobSummary(observed);
  const base='logs/app-jobs/',reader={fixtureRoot,python},records={};
  result.files={
    job:await readSnapshot(projectPath,base+jobUuid+'.json',{...reader,json:true,onJson:value=>{records.job=value;}}),
    progress:await readSnapshot(projectPath,base+'progress/'+jobUuid+'.json',{...reader,json:true,onJson:value=>{records.progress=value;}}),
    worker_log:await readSnapshot(projectPath,base+jobUuid+'.log',{...reader,tail:true}),
  };
  Object.assign(result.files,await captureWorkerTraceback(projectPath,records,reader));
  return result;
}
module.exports={captureImportFailure};

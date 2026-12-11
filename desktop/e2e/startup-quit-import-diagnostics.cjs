'use strict';
// Only the one synthetic import's known files are observed. Free-form diagnostic
// text is hashed and classified, never copied into the public CI artifact.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {constants} = require('node:fs');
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
async function readSnapshot(project, relative, {tail=false, json=false}={}) {
  const filename=path.join(project,relative),limit=tail?16384:65536;
  let handle;
  try {
    assert.ok(inside(project,filename));
    assert.equal(await fs.realpath(filename),filename);
    const stat=await fs.lstat(filename);
    assert.ok(stat.isFile() && stat.uid===process.getuid() && stat.nlink===1);
    handle=await fs.open(filename,constants.O_RDONLY|constants.O_NOFOLLOW);
    const opened=await handle.stat();
    assert.ok(opened.dev===stat.dev && opened.ino===stat.ino);
    const length=Math.min(opened.size,limit),start=tail?Math.max(0,opened.size-limit):0;
    const bytes=Buffer.alloc(length);
    const {bytesRead}=await handle.read(bytes,0,length,start);
    const captured=bytes.subarray(0,bytesRead),after=await handle.stat();
    const changed=after.size!==opened.size || after.mtimeMs!==opened.mtimeMs;
    const result={status:'captured',relative_path:relative,source_bytes:opened.size,
      captured_bytes:bytesRead,captured_sha256:digest(captured),sample:tail?'tail':'whole',
      truncated:opened.size>limit,changed_during_read:changed};
    if(json){
      if(result.truncated || changed)return {...result,status:'incomplete',content_withheld:true};
      try {result.summary=relative.includes('/progress/')?progressSummary(JSON.parse(captured)):jobSummary(JSON.parse(captured));}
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
  } catch(error) {
    return {status:error.code==='ENOENT'?'missing':'refused',relative_path:relative,
      reason:error.code==='ENOENT'?'owned-file-absent':'owned-regular-file-check-failed'};
  } finally {await handle?.close();}
}
async function captureImportFailure({fixtureRoot,projectPath,jobUuid,observed}) {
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
  const base='logs/app-jobs/';
  result.files={
    job:await readSnapshot(projectPath,base+jobUuid+'.json',{json:true}),
    progress:await readSnapshot(projectPath,base+'progress/'+jobUuid+'.json',{json:true}),
    worker_log:await readSnapshot(projectPath,base+jobUuid+'.log',{tail:true}),
  };
  return result;
}
module.exports={captureImportFailure};

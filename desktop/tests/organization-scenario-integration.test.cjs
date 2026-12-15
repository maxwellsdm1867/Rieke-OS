'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {EventEmitter} = require('node:events');
const {compileFunction} = require('node:vm');
const {createRequire} = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const filename = path.resolve(__dirname, '../e2e/organization-acceptance.e2e.cjs');
const {Acceptance} = compileFunction(fs.readFileSync(filename, 'utf8') + '\nreturn {Acceptance};',
  ['require', 'module', '__dirname'])(createRequire(filename), {exports: {}}, path.dirname(filename));

for (const scenario of ['writer-drain-v1', 'import-barrier-feasibility-v1'])
test(`merged ${scenario} import keeps bounded bodies without acquiring mask lifecycle authority`, async () => {
  for (const mode of ['valid', 'oversized', 'malformed', 'unavailable']) {
    const a = new Acceptance({scenario}), page = new EventEmitter();
    const url = 'http://127.0.0.1:4199/api/imports';
    Object.assign(a, {page, session: 'owned-session', writerSubmission: {url}});
    a.observePage(page);
    const request = {url: () => url, method: () => 'POST'};
    page.emit('request', request);
    page.emit('response', {request: () => request, status: () => 202,
      json: async () => {throw Error('Unbounded JSON path must not be used');},
      body: async () => {
        if (mode === 'unavailable') throw Error('getResponseBody private-response-text');
        if (mode === 'oversized') return Buffer.alloc(2*1024*1024+1);
        return Buffer.from(mode === 'malformed' ? '{' : JSON.stringify({job_uuid: 'owned'}));
      }});
    await Promise.all(a.pending);
    assert.equal(a.maskRequestStates.size, 0);
    if (mode === 'valid') {
      assert.deepEqual(a.receipt.failures, []);
      assert.equal(a.responses.length, 1);
      assert.equal(a.responses[0].writer_page, page);
      assert.equal(a.responses[0].mask_lifecycle, false);
      assert.deepEqual(a.responses[0].value, {job_uuid: 'owned'});
    } else {
      assert.equal(a.responses.length, 0);
      assert.equal(a.receipt.failures.length, 1);
      assert.equal(a.receipt.failures[0].kind, 'observed-response-read');
      assert.ok(!JSON.stringify(a.receipt.failures).includes('private-response-text'));
    }
  }
});

test('merged baseline keeps ordinary JSON observation and ordinary Quit', async () => {
  const a = new Acceptance({}), page = new EventEmitter();
  Object.assign(a, {page, session: 'baseline-session'});a.observePage(page);
  const request = {url: () => 'http://127.0.0.1:4199/api/tree-pages', method: () => 'GET'};
  page.emit('request', request);
  page.emit('response', {request: () => request, status: () => 200,
    json: async () => ({rows: []}), body: async () => {throw Error('Baseline must retain its JSON path');}});
  await Promise.all(a.pending);
  assert.deepEqual(a.receipt.failures, []);assert.equal(a.maskRequestStates.size, 0);
  assert.deepEqual(a.responses[0].value, {rows: []});
  let quits=0;a.quit=async()=>{quits++;return {ordinary:true};};
  a.awaitObservedReads=async()=>{throw Error('Baseline must not acquire mask fence requirements');};
  assert.deepEqual(await a.successfulQuit(), {ordinary:true});assert.equal(quits,1);
});

test('v4 managed observer requires the exact approvals, source pins and package',async()=>{
  const {databaseIdentityPolicy}=require('../e2e/organization-ownership.cjs');
  const runtime={version:'3.11.13',python_sha256:'a'.repeat(64),psutil_version:'7.2.2',psutil_files:{'__init__.py':'b'.repeat(64)}};
  const gate={format:'disco-organization-execution-gate',version:4,scenario:'writer-drain-v1',
    parent_review:'approved',status:'passed',quiet_window_reference:'inert',valid_until:new Date(Date.now()+60000).toISOString(),
    control_authority:['owned-recording-flock','strict-root-drain-once'],writer_control:{source_runtime:runtime},
    candidate_commit:'bb69c7ecc26a7db78d6192bedef2009fa41c051d',
    bundle_inventory_sha256:'216c1b01f2d79ed7adec7642cbf7979707ca3c67c6eb4918948b50e3273a5a4d'};
  const check=(patch,verified)=>databaseIdentityPolicy({...gate,...patch},undefined,undefined,verified);
  assert.equal(await check({}),null);
  for(const patch of [{parent_review:'pending'},{quiet_window_reference:''},{valid_until:'expired'},{status:'failed'},
    {scenario:'mask-json-roundtrip-v1'},{candidate_commit:'d'.repeat(40)},{bundle_inventory_sha256:'e'.repeat(64)}]){
    assert.equal(await check(patch,runtime),null);
  }
  await assert.rejects(check({control_authority:['other']},runtime),{code:'ERR_ASSERTION'});
  await assert.rejects(check({},{...runtime,psutil_files:{}}),{code:'ERR_ASSERTION'});
});

for(const [version,scenario] of [[4,'writer-drain-v1'],[7,'import-barrier-feasibility-v1']])
test('full63 cold launch binds the v2 trace observer before renderer reads '+scenario,async()=>{
  const stub=name=>{
    if(name==='playwright/package.json')return {version:'1.63.0'};
    if(name==='./organization-ownership.cjs')return {OwnedProcesses:class{},databaseIdentityPolicy:async()=>({})};
    if(name==='./organization-owned-launcher.cjs')return {OwnedApplication:class{async start(){} process(){return {};}}};
    return createRequire(filename)(name);
  };
  const Runner=compileFunction(fs.readFileSync(filename,'utf8')+'\nreturn Acceptance;',
    ['require','module','__dirname'])(stub,{exports:{}},path.dirname(filename));
  const a=new Runner({scenario}),page=new EventEmitter(),calls=[];
  Object.assign(a,{gate:{version,harness_files:{}},firstSession:'first',session:'first',project:'project',
    projectPath:'/owned/synthetic-project',runtimeStore:{},assertActive(){},budget:value=>value,
    recheckBindings:async()=>{},reserveRuntime:async()=>{}});
  page.setDefaultTimeout=()=>{};
  a.bindLaunchSession=async()=>{calls.push('session');a.session='new';};
  const bind=a.bindRenderer.bind(a);
  a.bindRenderer=async(...args)=>{
    a.app.firstWindow=async()=>page;
    a.app.verifyRendererSecurity=async()=>{calls.push('observed');throw Error('end of inert launch');};
    await bind(...args);
  };
  await assert.rejects(a.launch(),/end of inert launch/);
  assert.deepEqual(calls,['session','observed']);
  assert.equal(a.reopenTraces.session,'new');assert.equal(a.reopenTraces.project,'project');
  assert.equal(a.mask,undefined);assert.equal(a.boundary,undefined);assert.equal(a.inclusion,undefined);
});

test('v7 observer rejects unverified driver, broader authority or different candidate',async()=>{
  const {databaseIdentityPolicy}=require('../e2e/organization-ownership.cjs');
  const pin={version:'3.11.13',python_sha256:'a'.repeat(64),psutil_version:'7.2.2'};
  const driver={name:'pymysql',version:'1.2.3',files:{'__init__.py':'b'.repeat(64)}};
  const runtime={python_sha256:pin.python_sha256,driver_version:driver.version,driver_files:driver.files};
  const gate={format:'disco-organization-execution-gate',version:7,scenario:'import-barrier-feasibility-v1',
    parent_review:'approved',status:'passed',quiet_window_reference:'inert',valid_until:new Date(Date.now()+60000).toISOString(),
    control_authority:['owned-import-advisory-lock','scoped-import-wait-observation'],import_barrier:{source_runtime:pin,driver},
    candidate_commit:'bb69c7ecc26a7db78d6192bedef2009fa41c051d',
    bundle_inventory_sha256:'216c1b01f2d79ed7adec7642cbf7979707ca3c67c6eb4918948b50e3273a5a4d'};
  const check=(patch,verified)=>databaseIdentityPolicy({...gate,...patch},undefined,undefined,verified);
  assert.equal(await check({}),null);
  for(const patch of [{parent_review:'pending'},{quiet_window_reference:''},{valid_until:'expired'},{status:'failed'},
    {scenario:'writer-drain-v1'},{candidate_commit:'d'.repeat(40)},{bundle_inventory_sha256:'e'.repeat(64)},
    {import_barrier:{source_runtime:pin,driver:{...driver,version:'1.2.2'}}}]){
    assert.equal(await check(patch,runtime),null);
  }
  await assert.rejects(check({control_authority:[...gate.control_authority,'other']},runtime),{code:'ERR_ASSERTION'});
  await assert.rejects(check({},{...runtime,driver_files:{}}),{code:'ERR_ASSERTION'});
});

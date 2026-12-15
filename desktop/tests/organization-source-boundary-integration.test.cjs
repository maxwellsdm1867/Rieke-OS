'use strict';
// In-memory response controls only. No scientific fixture, app or database.
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {EventEmitter}=require('node:events');
const {compileFunction}=require('node:vm');
const {createRequire}=require('node:module');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const filename=path.resolve(__dirname,'../e2e/organization-acceptance.e2e.cjs');
const {Acceptance}=compileFunction(fs.readFileSync(filename,'utf8')+'\nreturn {Acceptance};',
  ['require','module','__dirname'])(createRequire(filename),{exports:{}},path.dirname(filename));
const scenario='live-complete-selection-frozen-browse-v1';
const origin='http://127.0.0.1:4199';
const epoch='00000000-0000-4000-8000-000000000001';
const stream='00000000-0000-4000-8000-000000000002';
const token='00000000-0000-4000-8000-000000000003';
function binary() {
  const header={epoch_uuid:epoch,stream_uuid:stream,source_sha256:'a'.repeat(64),start:0,count:256,
    total_samples:256,sample_rate:10000,units:'pA',decimated:false,read_context:{kind:'prepared_display',token}};
  header.windows=[{...header,byte_offset:0,byte_length:2048}];
  const metadata=Buffer.from(JSON.stringify(header)),start=Math.ceil((8+metadata.length)/8)*8;
  const bytes=Buffer.alloc(start+2048);bytes.write('DTF1');bytes.writeUInt32LE(metadata.length,4);metadata.copy(bytes,8);
  for(let i=0;i<256;i++)bytes.writeDoubleLE(60+i/256,start+i*8);
  return bytes;
}

test('merged v5 retains independent bounded binary trace observation without mask or JSON fallback',async()=>{
  for(const mode of ['valid','malformed','oversized','unavailable']) {
    const a=new Acceptance({scenario}),page=new EventEmitter();page.url=()=>origin+'/';
    Object.assign(a,{page,session:'owned-v5-session'});a.boundary.phase='frozen-browse';
    a.observePage(page);a.observePage(page);let jsonReads=0,bodyReads=0;
    const request={url:()=>origin+`/api/trace-views/${token}/epochs/${epoch}/trace?stream_uuid=${stream}`,
      method:()=> 'GET',resourceType:()=> 'fetch'};
    page.emit('request',request);
    page.emit('response',{request:()=>request,status:()=>200,
      headers:()=>({'content-type':'application/vnd.disco.trace-f64le.v1'}),
      json:async()=>{jsonReads++;throw Error('Generic JSON trace path must remain excluded');},
      body:async()=>{
        bodyReads++;if(mode==='unavailable')throw Error('Body unavailable');
        if(mode==='oversized')return Buffer.alloc(2*1024*1024+1);
        return mode==='malformed'?Buffer.from('invalid binary'):binary();
      }});
    page.emit('requestfinished',request);
    await Promise.all(a.boundary.pending);await Promise.all(a.pending);
    assert.equal(bodyReads,1);assert.equal(jsonReads,0);assert.equal(a.maskRequestStates.size,0);
    assert.equal(a.responses.length,0);assert.equal(a.pending.length,0);
    if(mode==='valid') {
      assert.deepEqual(a.receipt.failures,[]);assert.equal(a.boundary.records.length,1);
      const row=a.boundary.records[0];assert.equal(row.page,page);assert.equal(row.session_id,a.session);
      assert.equal(row.phase,'frozen-browse');assert.equal(row.controller_read,false);
      assert.equal(row.value.epoch_uuid,epoch);assert.equal(row.value.stream_uuid,stream);
      assert.deepEqual(row.value.values,Array.from({length:256},(_,i)=>60+i/256));
    } else {
      assert.equal(a.boundary.records.length,0);assert.equal(a.receipt.failures.length,1);
      assert.equal(a.receipt.failures[0].kind,'boundary-response-observation');
    }
  }
});

test('v5 and baseline ordinary Quit do not acquire mask completion fence prerequisites',async()=>{
  for(const choice of [undefined,scenario]) {
    const a=new Acceptance({scenario:choice});let quits=0;
    a.quit=async()=>{quits++;return {ordinary:true};};
    a.awaitObservedReads=async()=>{throw Error('Non-mask scenario must not require mask fence');};
    assert.deepEqual(await a.successfulQuit(),{ordinary:true});assert.equal(quits,1);
  }
});

test('merged baseline JSON and mask lifecycle remain separate from the v5 decoder',async()=>{
  for(const choice of [undefined,'mask-json-roundtrip-v1']) {
    const a=new Acceptance({scenario:choice}),page=new EventEmitter();page.url=()=>origin+'/';
    Object.assign(a,{page,session:'owned-session'});a.observePage(page);
    const request={url:()=>origin+'/api/tree-pages',method:()=> 'GET',resourceType:()=> 'fetch'};
    let jsonReads=0,bodyReads=0;page.emit('request',request);
    page.emit('response',{request:()=>request,status:()=>200,
      json:async()=>{jsonReads++;return {rows:[]};},body:async()=>{bodyReads++;return Buffer.from('{"rows":[]}');}});
    page.emit('requestfinished',request);await Promise.all(a.pending);
    assert.equal(a.boundary,undefined);assert.deepEqual(a.receipt.failures,[]);
    assert.deepEqual(a.responses[0].value,{rows:[]});
    assert.equal(jsonReads,choice?0:1);assert.equal(bodyReads,choice?1:0);
    assert.equal(a.maskRequestStates.size,choice?1:0);
    if(choice)assert.equal(a.maskReadComplete([...a.maskRequestStates.values()][0]),true);
  }
});

function launchFixture(t,{reopen=false,fault,selector=scenario}={}) {
  const directory=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'task05-service-order-')));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const bundle=path.join(directory,'Disco.app'),home=path.join(directory,'home'),preferences=path.join(home,'.rieke-os');
  const rootExe=path.join(bundle,'Contents/MacOS/Disco'),python=path.join(bundle,'Contents/Resources/runtime/python/bin/python3.11');
  const entry=path.join(bundle,'Contents/Resources/runtime/application/python/workspace_desktop.py');
  for(const file of [rootExe,python,entry]) {
    fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'inert owned source-control file; never launched');
  }
  const previous='11111111-1111-4111-8111-111111111111',current='22222222-2222-4222-8222-222222222222';
  const source='a'.repeat(40),version='0.2.17',serviceFile=path.join(directory,'desktop-service.json');
  const service={pid:1002,executable:python,entry,session_id:current,source_commit:source,application_version:version,port:4199};
  if(fault==='old-session')service.session_id=previous;
  if(fault==='session-format')service.session_id='invalid';
  if(fault==='pid')service.pid=9999;
  if(fault==='source')service.source_commit='b'.repeat(40);
  if(fault==='version')service.application_version='0.0.0';
  if(fault==='executable')service.executable=rootExe;
  if(fault==='entry')service.entry=rootExe;
  fs.writeFileSync(serviceFile,JSON.stringify(service));
  const events=[],page=new EventEmitter();let captures=0,a;
  page.url=()=>origin+'/';page.setDefaultTimeout=()=>{};
  page.getByRole=()=>({waitFor:async()=>{events.push('launcher-visible');}});
  const owner={rootPid:1001,rootCreated:1000,errors:[],capture:async()=>{
    events.push('capture');captures++;
    if(fault==='record-changed'&&captures===1)fs.writeFileSync(serviceFile,JSON.stringify({...service,port:4200}));
    return [{pid:1001,created:fault==='root-birth'?999:1000,ppid:fault==='root-parent'?999:process.pid,executable:rootExe},
      {pid:1002,created:fault==='birth'&&captures===2?2001:2000,ppid:fault==='parent'?999:1001,executable:python,
        ports:[4199],listeners:fault==='missing-listener'?[]:[{host:fault==='foreign-listener'?'0.0.0.0':'127.0.0.1',port:4199}]}];
  }};
  const request={url:()=>origin+`/api/trace-views/${token}/epochs/${epoch}/trace?stream_uuid=${stream}`,
    method:()=> 'GET',resourceType:()=> 'fetch'};
  const app={rootCreated:1000,assertHealthy:()=>{},start:async()=>events.push('app-start'),process:()=>({pid:1001}),
    firstWindow:async()=>{events.push('first-window');return page;},
    verifyRendererSecurity:async()=>{
      events.push('observer-attached');assert.ok(page.listenerCount('request')>0);
      page.emit('request',request);
      page.emit('response',{request:()=>request,status:()=>200,headers:()=>({'content-type':'application/vnd.disco.trace-f64le.v1'}),
        body:async()=>binary(),json:async()=>({rows:[]})});
    },
    evaluate:async()=>({packaged:true,name:'DISCO',version,appPath:path.join(bundle,'Contents/Resources/app.asar'),
      home,userData:directory,preferences,electron:'44.9.2'})};
  const actualRequire=createRequire(filename);
  const controlledRequire=name=>{
    if(name==='./organization-ownership.cjs')return {...actualRequire(name),OwnedProcesses:class {constructor(){return owner;}}};
    if(name==='./organization-owned-launcher.cjs')return {...actualRequire(name),OwnedApplication:class {constructor(){return app;}}};
    if(name==='playwright/package.json')return {version:'1.63.0'};
    return actualRequire(name);
  };
  const {Acceptance:ControlledAcceptance}=compileFunction(fs.readFileSync(filename,'utf8')+'\nreturn {Acceptance};',
    ['require','module','__dirname'])(controlledRequire,{exports:{}},path.dirname(filename));
  a=new ControlledAcceptance(selector?{scenario:selector}:{});
  Object.assign(a,{bundle,home,preferences,userData:directory,python,env:{},deadline:Date.now()+10000,
    session:reopen?previous:undefined,firstSession:reopen?previous:undefined,
    gate:{version:5,candidate_commit:source,valid_until:new Date(Date.now()+10000).toISOString()},
    manifest:{source_commit:source,application_version:version}});
  a.recheckBindings=async()=>events.push('source-preflight');a.reserveRuntime=async()=>undefined;
  a.verifyAdmission=async()=>({runtime_admission_verified:true});a.screenshot=async()=>{};
  a.poll=async fn=>{const result=await fn();assert.ok(result,'Owned service did not become ready');return result;};
  return {a,page,current,previous,events,captures:()=>captures};
}

for(const reopen of [false,true])test(`actual v5 launch binds current service before an early ${reopen?'restored':'first'} request`,async t=>{
  const {a,page,current,events,captures}=launchFixture(t,{reopen});
  await a.launch();await Promise.all(a.boundary.pending);
  assert.equal(a.session,current);assert.equal(captures(),3);
  assert.deepEqual(events.slice(0,6),['source-preflight','app-start','capture','capture','first-window','observer-attached']);
  assert.equal(a.boundary.records.length,1);assert.equal(a.boundary.current().length,1);
  const row=a.boundary.current()[0];assert.equal(row.session_id,current);assert.equal(row.page,page);
  assert.equal(row.value.epoch_uuid,epoch);assert.equal(row.value.stream_uuid,stream);
  assert.equal(a.receipt.boundary_service_bindings[0].session_id,current);
  assert.equal(a.receipt.boundary_service_bindings[0].owned_loopback_listener,true);
  assert.equal(a.receipt.mask_service_bindings,undefined);assert.equal(a.maskRequestStates.size,0);
  assert.deepEqual(a.receipt.failures,[]);
  // Captured identities stay immutable even if the active session later changes.
  a.session='33333333-3333-4333-8333-333333333333';assert.equal(row.session_id,current);
});

for(const fault of ['old-session','session-format','pid','birth','root-birth','root-parent','source','version','executable','entry','parent','foreign-listener','missing-listener','record-changed'])
  test('actual v5 launch refuses '+fault+' before attaching observers',async t=>{
    const {a,page,previous,events}=launchFixture(t,{reopen:true,fault});
    await assert.rejects(a.launch());assert.equal(page.listenerCount('request'),0);
    assert.equal(events.includes('first-window'),false);assert.equal(a.boundary.records.length,0);
    assert.equal(a.session,previous);assert.equal(a.receipt.boundary_service_bindings,undefined);
  });

test('actual baseline launch retains its existing late binding and no new service-proof prerequisites',async t=>{
  const {a,events,current,captures}=launchFixture(t,{selector:null});
  await a.launch();await Promise.all(a.pending);
  assert.deepEqual(events.slice(0,5),['source-preflight','app-start','first-window','observer-attached','capture']);
  assert.equal(captures(),1);assert.equal(a.session,current);
  assert.equal(a.receipt.boundary_service_bindings,undefined);assert.equal(a.receipt.mask_service_bindings,undefined);
  assert.equal(a.boundary,undefined);assert.equal(a.maskRequestStates.size,0);assert.deepEqual(a.receipt.failures,[]);
});

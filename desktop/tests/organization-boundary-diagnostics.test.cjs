'use strict';
// Inert metadata, fake CDP and filesystem controls; no browser or scientific data.
const assert=require('node:assert/strict'),{test}=require('node:test'),{EventEmitter}=require('node:events');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {compileFunction}=require('node:vm'),{createRequire}=require('node:module');
const {BoundaryDiagnostics,SourceBoundary,diagnosticValue,diagnosticUrl}=require('../e2e/organization-source-boundary.cjs');
const origin='http://127.0.0.1:4199',id='11111111-2222-4333-8444-555555555555';
const page=()=>Object.assign(new EventEmitter(),{url:()=>origin+'/'});
const request=(url='/api/tree-pages',body={protocol_uuid:id,token:'secret-value'})=>({url:()=>origin+url,
  method:()=>body?'POST':'GET',resourceType:()=> 'fetch',postDataBuffer:()=>Buffer.from(JSON.stringify(body)),frame:()=>({url:()=>origin+'/?auth=frame-secret'})});
const context=p=>({session:'session-a',phase:'frozen-open',frozen:true,controller:false,page:p});
const event=(req,extra={})=>({type:'Fetch',requestId:'browser-1',frameId:'frame-1',loaderId:'loader-1',timestamp:1,
  request:{url:req.url(),method:req.method(),...(req.method()==='POST'?{postData:req.postDataBuffer().toString(),hasPostData:true}:{})},
  initiator:{type:'script',stack:{callFrames:[{functionName:'send',url:origin+'/assets/index.js?token=stack-secret',lineNumber:7,columnNumber:9}]}},...extra});
function capture(d,p,req,ctx={}){return d.request(req,{...context(p),...ctx});}
function initiate(d,p,req,extra={},session='session-a'){d.initiator(event(req,extra),{session,page:p,origin});}
test('rejected request retained before unchanged permanent frozen guard',()=>{
  const p=page(),a={page:p,session:'session-a',controllerReads:new Set(),receipt:{failures:[]}};
  const s=new SourceBoundary(a,{});s.pinId=id;s.frozenWindowActive=true;s.phase='frozen-open';s.observePage(p);
  p.emit('request',request());
  assert.equal(a.receipt.failures[0].kind,'boundary-request-observation');assert.match(a.receipt.failures[0].message,/Unclassified/);
  const row=s.diagnostics.snapshot().requests[0];assert.equal(row.classification,'refused');assert.equal(row.phase,'frozen-open');
  assert.equal(row.body.protocol_uuid,id);assert.equal(row.request_id,1);assert.equal(row.session_id,'session-a');assert.equal(s.sequence,0);
  initiate(s.diagnostics,p,request());assert.throws(()=>s.current(),/deep-equal/);
  assert.equal(s.diagnostics.snapshot().requests[0].initiator_correlation.status,'unique');
  assert.equal(a.receipt.failures.length,1,'Diagnostic evidence cannot clear refusal');
});
test('ledger hashes secrets, retains semantic UUID/body digest, omits all headers',()=>{
  const d=new BoundaryDiagnostics(),p=page(),r=request('/api/tree-pages?token=query-secret&protocol_uuid='+id,
    {protocol_uuid:id,authorization:'body-secret',nested:{cookie:'nested-secret'},filters:{tag:'private-tag'}});
  capture(d,p,r);initiate(d,p,r,{request:{...event(r).request,headers:{Authorization:'header-secret',Cookie:'cookie-secret'}}});
  const saved=d.snapshot(),text=JSON.stringify(saved);
  for(const secret of ['query-secret','body-secret','nested-secret','private-tag','header-secret','cookie-secret','stack-secret','frame-secret'])assert.ok(!text.includes(secret));
  assert.equal(saved.requests[0].body.protocol_uuid,id);assert.match(saved.requests[0].body_sha256,/^[a-f0-9]{64}$/);
  assert.ok(!saved.initiators[0].frames[0].script.path.includes('index.js'));
  assert.equal(saved.initiators[0].frames[0].line,7);assert.ok(!text.includes('headers'));
  const trace=request('/api/trace-views/'+id+'/epochs/'+id+'/trace',null);capture(d,p,trace);
  assert.match(d.snapshot().requests[1].path,/trace-views\/sha256-/);
});
test('correlation is unique only within exact page/session/method/url/body; ambiguity remains',()=>{
  const d=new BoundaryDiagnostics(),p=page(),r=request();capture(d,p,r);
  initiate(d,page(),r);initiate(d,p,r,{},'old-session');
  assert.equal(d.snapshot().requests[0].initiator_correlation.status,'missing');
  initiate(d,p,r);assert.equal(d.snapshot().requests[0].initiator_correlation.status,'unique');
  capture(d,p,r);assert.ok(d.snapshot().requests.every(row=>row.initiator_correlation.status==='ambiguous'));
  const e=new BoundaryDiagnostics();capture(e,p,r);initiate(e,p,r);initiate(e,p,r,{requestId:'browser-2'});
  assert.equal(e.snapshot().requests[0].initiator_correlation.status,'ambiguous');
  const missing=new BoundaryDiagnostics();capture(missing,p,r);initiate(missing,p,r,{request:{url:r.url(),method:'POST',hasPostData:true}});
  assert.equal(missing.snapshot().requests[0].initiator_correlation.status,'missing');
});
test('metadata bounds omit oversized bodies and cap events and correlation lists',()=>{
  const d=new BoundaryDiagnostics(),p=page(),r=request('/api/tree-pages',{token:'x'.repeat(70000)});
  capture(d,p,r);assert.equal(d.snapshot().requests[0].body_omitted,'oversized');initiate(d,p,r);assert.equal(d.snapshot().initiators.length,0);
  for(let i=0;i<2100;i++)d.marker('marker','session-a','frozen-open');
  assert.equal(d.markers.length,2048);assert.equal(d.truncated,true);
  const e=new BoundaryDiagnostics(),small=request();capture(e,p,small);
  for(let i=0;i<25;i++)initiate(e,p,small,{requestId:String(i)});
  const correlation=e.snapshot().requests[0].initiator_correlation;assert.equal(correlation.candidate_count,25);assert.equal(correlation.candidate_ordinals.length,16);
});
test('passive attachment sends Network.enable only and detaches on close',async()=>{
  const d=new BoundaryDiagnostics(),p=page(),cdp=new EventEmitter(),calls=[];
  cdp.send=async method=>calls.push(method);cdp.detach=async()=>calls.push('detach');p.context=()=>({newCDPSession:async owned=>{assert.equal(owned,p);return cdp;}});
  await d.attach(p,'session-a');cdp.emit('Network.requestWillBeSent',event(request()));
  p.emit('close');assert.deepEqual(calls,['Network.enable','detach']);assert.equal(d.initiators.length,1);
  cdp.emit('Network.requestWillBeSent',event(request()));assert.equal(d.initiators.length,1);
});
test('missing or timed-out passive attachment grants no authority and late session detaches',async()=>{
  const d=new BoundaryDiagnostics(),p=page();let resolve,detached=0;
  p.context=()=>({newCDPSession:()=>new Promise(done=>{resolve=done;})});await d.attach(p,'session-a',{timeout:10});
  assert.equal(d.attachments[0].status,'unavailable');resolve({detach:async()=>detached++});await new Promise(done=>setTimeout(done,0));assert.equal(detached,1);
  capture(d,p,request());assert.equal(d.snapshot().requests[0].initiator_correlation.status,'missing');
});
test('existing UI actions retain order; markers are synchronous observations without new waits',async()=>{
  const p=page(),a={page:p,session:'session-a',poll:fn=>fn()},s=new SourceBoundary(a,{}),calls=[];
  s.pinId=id;
  const pin={click:async()=>{calls.push(['pin',s.diagnostics.markers.at(-1).name]);},getAttribute:async()=> 'page'};
  p.locator=()=>pin;p.getByRole=(_role,{name})=>name==='Workbench'?{click:async()=>calls.push(['workbench',s.diagnostics.markers.at(-1).name])}:{isVisible:async()=>false};
  p.getByLabel=()=>({waitFor:async()=>calls.push(['visible',s.diagnostics.markers.at(-1).name])});
  s.mainReady=async()=>{assert.equal(s.frozenWindowActive,undefined);s.diagnostics.marker('main-ready',a.session,s.phase);};
  s.contextAfter=async()=>{throw Error('stop before scientific assertions');};
  await assert.rejects(s.frozen('diagnostic'),/stop before/);
  assert.deepEqual(calls,[['pin','pin-click-start'],['workbench','workbench-click-start'],['visible','workbench-click-returned']]);
  assert.deepEqual(s.diagnostics.markers.map(row=>row.name),['pin-click-start','pin-click-returned','pin-aria-current-observed','main-ready','workbench-click-start','workbench-click-returned','incoming-browser-visible']);
});
async function acceptance(t){
  const file=path.resolve(__dirname,'../e2e/organization-acceptance.e2e.cjs');
  const {Acceptance}=compileFunction(await fs.readFile(file,'utf8')+'\nreturn {Acceptance};',['require','module','__dirname'])(createRequire(file),{exports:{}},path.dirname(file));
  const output=await fs.mkdtemp(path.join(os.tmpdir(),'task05-ledger-controls-'));t.after(()=>fs.rm(output,{recursive:true,force:true}));
  const a=new Acceptance({scenario:'live-complete-selection-frozen-browse-v1',output});a.page={};a.write=async()=>{};
  a.app={captureFailurePage:async()=>({renderer_id:1,dom:{text:'inert'}})};a.quit=async()=>{a.app=null;a.quitCalled=true;return {exit_code:0};};return a;
}
test('failure persists sealed refusal ledger exclusively and ordinary Quit still runs',async t=>{
  const a=await acceptance(t);a.boundary.diagnostics.marker('failure','session-a','frozen-open');
  await a.finishFailure(Error('original frozen refusal'));
  assert.equal(a.quitCalled,true);assert.equal(a.receipt.status,'failed');assert.equal(a.receipt.failures[0].message,'original frozen refusal');
  const proof=a.receipt.failure_diagnostics.boundary;assert.match(proof.sha256,/^[a-f0-9]{64}$/);
  assert.equal(JSON.parse(await fs.readFile(path.join(a.args.output,proof.path))).markers[0].name,'failure');
  await assert.rejects(a.boundary.diagnostics.persist(a.args.output),{code:'EEXIST'});
});
test('ledger persistence error preserves original failure and ordinary Quit',async t=>{
  const a=await acceptance(t);a.boundary.diagnostics.persist=async()=>{throw Error('write failed');};
  await a.finishFailure(Error('original frozen refusal'));assert.equal(a.quitCalled,true);
  assert.equal(a.receipt.failure_diagnostics.boundary.status,'unavailable');assert.equal(a.receipt.failures[0].message,'original frozen refusal');
});
test('ledger deadline cannot delay Quit or acquire a late sealed hash',async t=>{
  const a=await acceptance(t);let finish,signal;
  a.boundary.diagnostics.persist=async(_out,options)=>{signal=options.signal;return new Promise(resolve=>{finish=resolve;});};
  const actual=a.captureFailureDiagnostics.bind(a);a.captureFailureDiagnostics=()=>actual({timeout:20});
  const start=Date.now();await a.finishFailure(Error('original frozen refusal'));
  assert.ok(Date.now()-start<500);assert.equal(a.quitCalled,true);assert.equal(signal.aborted,true);
  const proof=a.receipt.failure_diagnostics;assert.equal(proof.status,'unavailable');assert.ok(!JSON.stringify(proof).includes('sha256'));
  finish({sha256:'f'.repeat(64)});await new Promise(done=>setTimeout(done,0));assert.equal(a.receipt.failure_diagnostics,proof);assert.ok(!JSON.stringify(proof).includes('sha256'));
});

test('closed diagnostic route positions preserve scientific UUIDs and hash unknown path components',()=>{
  for(const raw of ['/api/protocols/bearer-secret-ABCD/epochs','/api/unknown-secret/epochs',
    '/assets/script-secret.js','/api/protocols/'+id+'/unexpected-secret', '/assets/'+id+'.js']) {
    const output=JSON.stringify(diagnosticUrl(origin+raw));
    for(const secret of ['bearer-secret-ABCD','unknown-secret','script-secret.js','unexpected-secret',id+'.js'])assert.ok(!output.includes(secret));
  }
  assert.equal(diagnosticUrl(origin+'/api/protocols/'+id+'/epochs').path,'/api/protocols/'+id+'/epochs');
  assert.equal(diagnosticUrl(origin+'/api/protocols/'+id+'/workbench/candidates/'+id+'/tree/page').path,
    '/api/protocols/'+id+'/workbench/candidates/'+id+'/tree/page');
  assert.ok(!diagnosticUrl(origin+'/api/protocols/epochs/epochs').path.includes('/protocols/epochs/'));
  assert.ok(!diagnosticUrl(origin+'/assets/'+id).path.includes(id));
});
test('unknown scalar types are hashed while approved numeric and boolean semantics remain',()=>{
  const result=diagnosticValue({selection_token:987654321,authorization:876543219,cookie:true,token:null,
    secret:[false,765432198],authorization_container:{offset:987654322,include_cells:true},token_container:[{limit:987654323}],offset:60,limit:60,include_cells:true,expected_binding_version:1});
  const text=JSON.stringify(result);for(const secret of ['987654321','876543219','765432198','987654322','987654323'])assert.ok(!text.includes(secret));
  for(const key of ['cookie','token'])assert.match(diagnosticValue({[key]:key==='cookie'?true:null})[Object.keys(diagnosticValue({[key]:true}))[0]].sha256,/^[a-f0-9]{64}$/);
  assert.equal(result.offset,60);assert.equal(result.limit,60);assert.equal(result.include_cells,true);assert.equal(result.expected_binding_version,1);
});
test('same-page/session attachment is idempotent while pending and after completion',async()=>{
  const d=new BoundaryDiagnostics(),p=page(),cdp=new EventEmitter();let finish,opened=0;
  cdp.send=()=>new Promise(resolve=>{finish=resolve;});cdp.detach=async()=>{};
  p.context=()=>({newCDPSession:async()=>{opened++;return cdp;}});
  const first=d.attach(p,'session-a'),second=d.attach(p,'session-a');assert.equal(first,second);
  await new Promise(resolve=>setTimeout(resolve,0));assert.equal(opened,1);finish();await first;await d.attach(p,'session-a');assert.equal(opened,1);
  const r=request();capture(d,p,r);cdp.emit('Network.requestWillBeSent',event(r));
  assert.equal(d.initiators.length,1);assert.equal(d.snapshot().requests[0].initiator_correlation.status,'unique');
});
test('new session retires old page observer and old session cannot reactivate',async()=>{
  const d=new BoundaryDiagnostics(),p=page(),sessions=[];
  p.context=()=>({newCDPSession:async()=>{const cdp=new EventEmitter();cdp.send=async()=>{};cdp.detach=async()=>{cdp.detached=true;};sessions.push(cdp);return cdp;}});
  await d.attach(p,'session-a');await d.attach(p,'session-b');await d.attach(p,'session-a');
  assert.equal(sessions.length,2);assert.equal(sessions[0].detached,true);
  sessions[0].emit('Network.requestWillBeSent',event(request()));sessions[1].emit('Network.requestWillBeSent',event(request()));
  assert.equal(d.initiators.length,1);assert.equal(d.initiators[0].session_id,'session-b');
});

test('different session supersedes even an attachment not yet started',async()=>{
  const d=new BoundaryDiagnostics(),p=page(),cdp=new EventEmitter();let opened=0;
  cdp.send=async()=>{};cdp.detach=async()=>{};p.context=()=>({newCDPSession:async()=>{opened++;return cdp;}});
  await Promise.all([d.attach(p,'old'),d.attach(p,'new')]);assert.equal(opened,1);
  cdp.emit('Network.requestWillBeSent',event(request()));assert.equal(d.initiators.length,1);assert.equal(d.initiators[0].session_id,'new');
});
test('actual Main observer retains only bounded transport facts, no raw error messages',async()=>{
  const p=page(),a={page:p,session:'session-a',controllerReads:new Set(),receipt:{failures:[]}};
  const s=new SourceBoundary(a,{});s.phase='main-entry';s.observePage(p);
  for(const failure of [()=>({errorText:'net::ERR_ABORTED'}),()=>({errorText:'net::ERR_ABORTED secret-value'}),()=>{throw Error('secret-value');}]){
    const req={...request(),failure};p.emit('request',req);p.emit('requestfailed',req);
  }
  const req=request();p.emit('request',req);p.emit('response',{request:()=>req,status:()=>409,
    headers:()=>({'content-type':'application/json'}),body:async()=>Buffer.from('invalid secret-value')});
  p.emit('requestfinished',req);await Promise.all(s.pending);
  const snapshot=s.diagnostics.snapshot();assert.deepEqual(snapshot.transports.map(row=>row.failure_code),['net::ERR_ABORTED','unknown','unknown',null]);
  assert.deepEqual(snapshot.transports.map(row=>row.terminal_order),[1,2,3,4]);
  assert.deepEqual(snapshot.transports.map(row=>row.request_id),[1,2,3,4]);
  assert.equal(snapshot.transports.at(-1).http_status,409);assert.equal(snapshot.transports.at(-1).response_seen,true);
  assert.equal(a.receipt.failures.length,1);assert.ok(!JSON.stringify([snapshot,a.receipt]).includes('secret-value'));
});
test('response arrival prevents cancellation even with delayed body and conflicting terminal events',async()=>{
  const p=page(),a={page:p,session:'session-a',controllerReads:new Set(),receipt:{failures:[]}};
  const s=new SourceBoundary(a,{});s.phase='main-entry';s.observePage(p);let release;
  const req={...request(),failure:()=>({errorText:'net::ERR_ABORTED'})};p.emit('request',req);
  p.emit('response',{request:()=>req,status:()=>200,headers:()=>({}),body:()=>new Promise(resolve=>{release=resolve;})});
  p.emit('requestfailed',req);assert.equal(s.requestObservations[0].response_seen,true);
  assert.equal(s.diagnostics.snapshot().transports[0].response_seen,true);assert.equal(s.requestObservations[0].completion,undefined);
  p.emit('requestfinished',req);assert.equal(a.receipt.failures.length,1);
  release(Buffer.from('{}'));await Promise.all(s.pending);assert.equal(s.requestObservations[0].transport_state,'failed');
});
test('frozen failure diagnostics retain closed stages and bounded local coordinates without stack contents',()=>{
  const d=new BoundaryDiagnostics(),file=path.resolve(__dirname,'../e2e/organization-source-boundary.cjs');
  const stack=['Error: secret arguments https://example.invalid/?auth=secret',
    '    at other (/private/foreign/organization-source-boundary.cjs:33:44)',
    '    at renderer (https://example.invalid/organization-source-boundary.cjs:55:66)',
    '    at hidden (file://'+file+':55:66)',
    ...Array.from({length:8},()=>`    at async SourceBoundary.expandPageBranch (${file}:901:12)`)].join('\n');
  d.frozenFailure('cell-button',{stack});
  const result=d.snapshot().frozen_failure;
  assert.equal(result.stage,'cell-button');assert.equal(result.frames.length,4);
  for(const frame of result.frames)assert.deepEqual(frame,{file:'organization-source-boundary.cjs',line:901,column:12});
  assert.ok(!JSON.stringify(result).includes('secret'));
  d.frozenFailure('unknown/secret',{get stack(){throw Error('secret');}});
  assert.deepEqual(d.snapshot().frozen_failure,{stage:'unknown',frames:[]});
});
test('a workflow failure records its precise stage and preserves the original rejection',async()=>{
  const s=new SourceBoundary({},{});let original;
  s.frozenVisit=async()=>{s.frozenStage='cell-display';original=Error('secret');throw original;};
  await assert.rejects(s.frozen('frozen-first'),error=>error===original);
  const result=s.diagnostics.snapshot().frozen_failure;
  assert.equal(result.stage,'cell-display');assert.ok(result.frames.length);assert.ok(!JSON.stringify(result).includes('secret'));
});

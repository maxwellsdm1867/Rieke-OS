'use strict';
// Inert metadata, fake CDP and filesystem controls; no browser or scientific data.
const assert=require('node:assert/strict'),{test}=require('node:test'),{EventEmitter}=require('node:events');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {compileFunction}=require('node:vm'),{createRequire}=require('node:module');
const {BoundaryDiagnostics,SourceBoundary}=require('../e2e/organization-source-boundary.cjs');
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
  assert.equal(saved.initiators[0].frames[0].script.path,'/assets/index.js');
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
  s.contextAfter=async()=>{throw Error('stop before scientific assertions');};
  await assert.rejects(s.frozen('diagnostic'),/stop before/);
  assert.deepEqual(calls,[['pin','pin-click-start'],['workbench','workbench-click-start'],['visible','workbench-click-returned']]);
  assert.deepEqual(s.diagnostics.markers.map(row=>row.name),['pin-click-start','pin-click-returned','pin-aria-current-observed','workbench-click-start','workbench-click-returned','incoming-browser-visible']);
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

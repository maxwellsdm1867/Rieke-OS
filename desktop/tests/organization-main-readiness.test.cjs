'use strict';
// Inert renderer receipts and DOM witnesses only: no application or database.
const assert=require('node:assert/strict'),{test}=require('node:test'),{EventEmitter}=require('node:events');
const {mainReadinessWitness,SourceBoundary}=require('../e2e/organization-source-boundary.cjs');
const uuid=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
function fixture(){
  const page={},session='session-current',protocol=uuid(100),project=uuid(101),revision=uuid(102),binding=1,queryRevision='protocol-state-v5:'+'a'.repeat(64);
  const oracle={epochs:Array.from({length:63},(_,i)=>({uuid:uuid(i),cell_uuid:uuid(i<61?200:201)})),
    cells:[{uuid:uuid(200),epoch_ids:Array.from({length:61},(_,i)=>uuid(i))},{uuid:uuid(201),epoch_ids:[uuid(61),uuid(62)]}]};
  const common={session_id:session,page,controller_read:false,transport_state:'finished'};
  const rows=(start,end)=>oracle.epochs.slice(start,end).map(row=>({epoch_uuid:row.uuid,cell_uuid:row.cell_uuid}));
  const requests=[
    {...common,request_id:1,method:'GET',path:`/api/protocols/${protocol}`,url:`http://localhost/api/protocols/${protocol}?projection=browse`,completion:{status:200,sha256:'d'.repeat(64),value:{definition:{project_uuid:project,protocol_uuid:protocol,initial_revision_uuid:revision},binding:{revision_uuid:revision,version:binding},expected_binding_version:binding,query_revision:queryRevision,expected_query_revision:queryRevision}}},
    {...common,request_id:2,method:'POST',path:'/api/tree-pages',url:'http://localhost/api/tree-pages',posted:{protocol_uuid:protocol,counts_only:true,filters:{},splits:'date,cell,block',path:[],offset:0,limit:60,anchor_uuid:uuid(60)},completion:{status:200,sha256:'e'.repeat(64),value:{kind:'epochs',offset:60,limit:60,total:61,split_order:['date','cell','block'],revision:'f'.repeat(64),epochs:rows(60,61)}}},
    {...common,request_id:3,method:'GET',path:`/api/protocols/${protocol}/epochs`,url:`http://localhost/api/protocols/${protocol}/epochs?offset=60&limit=60&include_cells=true&cells_limit=200`,completion:{status:200,sha256:'c'.repeat(64),value:{offset:60,limit:60,total:63,query_revision:queryRevision,expected_binding_version:binding,epochs:rows(60,63)}}}
  ];
  const dom={epoch_position:'Epoch 61 of 63 matching epochs',focus_cell:false,inspect_selected:true,panel_active:true,panel_visible:true,busy:false,error:false,disabled:false,anchor_visible:true,epoch_ids:[uuid(60)]};
  return {requests,session,page,protocol,project,revision,binding,queryRevision,oracle,dom,after:0};
}
test('exact renderer descriptor, A tree/list and visible Inspect admit a bounded readiness witness',()=>{
  const f=fixture(),proof=mainReadinessWitness(f);assert.equal(proof.visible_main_ready,true);assert.equal(proof.outstanding_main_reads,0);
  assert.deepEqual(proof.renderer_reads.map(row=>row.request_id),[1,2,3]);assert.deepEqual(proof.list_epoch_ids,[uuid(60),uuid(61),uuid(62)]);
  assert.ok(proof.renderer_reads.every(row=>!row.reused_same_session));assert.ok(!JSON.stringify(proof).includes('definition'));
});
test('unchanged same-session visible receipts may be reused; cold/foreign page reuse cannot arm',()=>{
  const f=fixture();f.after=99;assert.ok(mainReadinessWitness(f).renderer_reads.every(row=>row.reused_same_session));
  assert.equal(mainReadinessWitness({...f,session:'cold-session'}),false);assert.equal(mainReadinessWitness({...f,page:{}}),false);
});
for(const kind of ['descriptor','tree','list'])for(const state of ['pending','no-decoded-response','failed'])
  test(`${kind} ${state} cannot arm Main readiness`,()=>{
    const f=fixture(),row=f.requests[['descriptor','tree','list'].indexOf(kind)];
    if(state==='pending'){row.transport_state='pending';assert.equal(mainReadinessWitness(f),false);}
    else if(state==='no-decoded-response'){delete row.completion;assert.equal(mainReadinessWitness(f),false);}
    else{row.transport_state='failed';assert.throws(()=>mainReadinessWitness(f),/did not finish/);}
  });
for(const [name,change] of [
  ['aria-current alone',f=>{f.dom.inspect_selected=false;}],['inactive panel',f=>{f.dom.panel_active=false;}],
  ['hidden panel',f=>{f.dom.panel_visible=false;}],['busy hierarchy',f=>{f.dom.busy=true;}],
  ['hierarchy error',f=>{f.dom.error=true;}],['disabled hierarchy',f=>{f.dom.disabled=true;}],
  ['invisible anchor',f=>{f.dom.anchor_visible=false;}],['B visible page',f=>{f.dom.epoch_ids=[uuid(999)];}],
  ['wrong descriptor project',f=>{f.requests[0].completion.value.definition.project_uuid=uuid(999);}],
  ['wrong descriptor pin',f=>{f.requests[0].completion.value.definition.protocol_uuid=uuid(999);}],
  ['wrong initial revision',f=>{f.requests[0].completion.value.definition.initial_revision_uuid=uuid(999);}],
  ['wrong saved revision',f=>{f.requests[0].completion.value.binding.revision_uuid=uuid(999);}],
  ['changed descriptor binding',f=>{f.requests[0].completion.value.expected_binding_version=2;}],
  ['changed descriptor query',f=>{f.requests[0].completion.value.query_revision='changed';}],
  ['changed list binding',f=>{f.requests[2].completion.value.expected_binding_version=2;}],
  ['changed list query',f=>{f.requests[2].completion.value.query_revision='changed';}],
  ['wrong list total',f=>{f.requests[2].completion.value.total=126;}],
  ['B list membership',f=>{f.requests[2].completion.value.epochs[0].epoch_uuid=uuid(999);}],
  ['wrong list cell',f=>{f.requests[2].completion.value.epochs[0].cell_uuid=uuid(999);}],
  ['Select-all receipt substitution',f=>{f.requests[2].url+='&selection_receipt=true';}],
  ['non-Inspector cells request',f=>{f.requests[2].url=f.requests[2].url.replace('include_cells=true','include_cells=false');}],
  ['wrong cell window',f=>{f.requests[2].url=f.requests[2].url.replace('cells_limit=200','cells_limit=20');}],
  ['mixed anchor and offset',f=>{f.requests[2].url+='&anchor_uuid='+uuid(60);}],
  ['duplicate query field',f=>{f.requests[2].url+='&offset=60';}],
  ['filtered list',f=>{f.requests[2].url+='&cell_uuid='+uuid(200);}],
  ['wrong tree kind',f=>{f.requests[1].completion.value.kind='branches';}],
  ['B tree membership',f=>{f.requests[1].completion.value.epochs[0].epoch_uuid=uuid(999);}],
  ['frozen tree scope',f=>{f.requests[1].posted.candidate_scope_revision='candidate';}],
  ['HTTP failure',f=>{f.requests[2].completion.status=409;}],
])test(name+' cannot arm Main readiness',()=>{const f=fixture();change(f);assert.throws(()=>mainReadinessWitness(f));});
test('controller readback and missing renderer receipts cannot substitute; new pending read revokes reuse',()=>{
  const f=fixture();f.requests[2].controller_read=true;assert.equal(mainReadinessWitness(f),false);
  f.requests[2].controller_read=false;f.requests.push({...f.requests[2],request_id:4,transport_state:'pending',completion:undefined});assert.equal(mainReadinessWitness(f),false);
  f.requests[3].transport_state='failed';assert.throws(()=>mainReadinessWitness(f),/did not finish/);
});
test('observer completion requires transport finish plus parsed response, and guard remains permanent after arm',async()=>{
  const f=fixture(),p=new EventEmitter();p.url=()=> 'http://localhost/';
  const a={page:p,session:f.session,controllerReads:new Set(),receipt:{failures:[]}},s=new SourceBoundary(a,{});s.pinId=f.protocol;s.observePage(p);
  const original=f.requests[2],req={url:()=>original.url,method:()=> 'GET',resourceType:()=> 'fetch'};
  p.emit('request',req);p.emit('response',{request:()=>req,status:()=>200,headers:()=>({'content-type':'application/json'}),body:async()=>Buffer.from(JSON.stringify(original.completion.value))});
  await Promise.all(s.pending);assert.equal(s.requestObservations[0].transport_state,'pending');assert.ok(s.requestObservations[0].completion);
  p.emit('requestfinished',req);assert.equal(s.requestObservations[0].transport_state,'finished');
  s.frozenWindowActive=true;p.emit('request',req);assert.match(a.receipt.failures[0].message,/Unclassified/);assert.throws(()=>s.current());
});
function uiFixture(){
  const f=fixture(),calls=[],leaf={count:async()=>1,isVisible:async()=>true,click:async()=>calls.push('anchor'),locator:()=>({locator:()=>({evaluateAll:async()=>f.dom.epoch_ids})})};
  const inspector={waitFor:async()=>{},getByRole:()=>({click:async()=>calls.push('split-tree')})};
  const pin={count:async()=>1,isVisible:async()=>true,getAttribute:async()=> 'page'};
  const panel={waitFor:async()=>{},count:async()=>1,isVisible:async()=>true,locator:selector=>selector==='.epoch-inspector-mode:visible'?inspector:
    selector==='.hierarchy-tree:visible'?{count:async()=>1}:selector.startsWith('.epoch-navigation')?{count:async()=>1,textContent:async()=>f.dom.epoch_position}:
    selector.startsWith('.hierarchy-tree:visible [data-epoch-uuid=')?leaf:{count:async()=>0}};
  Object.assign(f.page,{getByRole:()=>({click:async()=>calls.push('inspect'),getAttribute:async()=> 'true'}),locator:selector=>selector.startsWith('[data-protocol-shortcut')?pin:panel});
  const a={page:f.page,session:f.session,project:f.project,oracle:f.oracle,receipt:{failures:[]},waitForHierarchyReady:async()=>{},waitForReopenedHierarchy:async()=>{},poll:fn=>fn()};
  const s=new SourceBoundary(a,{});Object.assign(s,{phase:'main-entry',sequence:3,pinId:f.protocol,mainRevision:f.revision,binding:f.binding,requestObservations:f.requests});
  s.treePage=async()=>calls.push('tree-page');s.mainSnapshot=async()=>({binding:f.binding,query_revision:f.queryRevision});
  s.save=async(name,proof)=>{calls.push('save');s.saved={name,proof};};return {f,s,a,calls,pin,panel};
}
test('actual Main barrier uses ordinary navigation, renderer witness and bounded saved proof before readiness marker',async()=>{
  const {s,calls}=uiFixture();const proof=await s.mainReady('frozen-first',0);
  assert.deepEqual(calls,['inspect','split-tree','tree-page','anchor','save']);assert.equal(s.saved.name,'frozen-first-main-ready');assert.deepEqual(s.saved.proof.renderer_reads,proof.renderer_reads);assert.match(proof.artifact.sha256,/^[a-f0-9]{64}$/);
  assert.equal(s.diagnostics.markers.at(-1).name,'main-ready');assert.equal(s.frozenWindowActive,undefined);
});
test('a new Main read while saving witness prevents readiness marker and arming',async()=>{
  const {s,f}=uiFixture();s.save=async()=>f.requests.push({...f.requests[2],request_id:4,transport_state:'pending',completion:undefined});
  await assert.rejects(s.mainReady('frozen-first',0),/began while saving/);assert.equal(s.diagnostics.markers.length,0);assert.equal(s.frozenWindowActive,undefined);
});
function auxiliary(f){
  const cell=f.oracle.cells[1],row=f.requests[2],url=row.url.split('?')[0]+'?cell_uuid='+cell.uuid+'&limit=60&offset=0';
  return {...row,url,request_id:4,completion:{...row.completion,value:{...row.completion.value,
    offset:0,total:2,epochs:row.completion.value.epochs.slice(1)}}};
}
test('a later cell page is verified separately from the ordinary global A page',()=>{
  const f=fixture();f.requests.push(auxiliary(f));
  const proof=mainReadinessWitness(f);assert.equal(proof.renderer_reads[2].request_id,3);
  assert.equal(proof.auxiliary_cell_reads[0].request_id,4);assert.equal(proof.last_main_request_id,4);
  f.requests.splice(2,1);assert.equal(mainReadinessWitness(f),false);
});
for(const [name,change] of [
  ['duplicate',r=>r.url+='&offset=0'],['extra field',r=>r.url+='&tag=x'],['selection',r=>r.url+='&selection_receipt=true'],
  ['unknown cell',r=>r.url=r.url.replace(uuid(201),uuid(777))],['wrong cell',r=>r.completion.value.epochs[0].cell_uuid=uuid(200)],
  ['B membership',r=>r.completion.value.epochs[0].epoch_uuid=uuid(999)],['wrong query',r=>r.completion.value.query_revision='wrong'],
  ['wrong binding',r=>r.completion.value.expected_binding_version=9],['wrong total',r=>r.completion.value.total=63],
  ['failed',r=>r.transport_state='failed'],['non-200',r=>r.completion.status=409],
  ['focus chip',(_,f)=>f.dom.focus_cell=true],['position',(_,f)=>f.dom.epoch_position='Epoch 1 of 2 matching epochs']
])test('later auxiliary cell page cannot hide '+name,()=>{
  const f=fixture(),row=auxiliary(f);change(row,f);f.requests.push(row);assert.throws(()=>mainReadinessWitness(f));
});
function recoveryFixture(mode='ok'){
  const {f,s,a,calls,pin,panel}=uiFixture();
  const path=require('node:path'),vm=require('node:vm'),{createRequire}=require('node:module');
  const filename=path.resolve(__dirname,'../e2e/organization-acceptance.e2e.cjs'),moduleObject={exports:{}};
  new vm.Script(require('node:fs').readFileSync(filename,'utf8')+'\nmodule.exports.TestAcceptance=Acceptance;',{filename}).runInNewContext({
    require:createRequire(filename),module:moduleObject,__dirname:path.dirname(filename),process,Buffer,URL,AbortController,Date,setTimeout,clearTimeout});
  a.waitForReopenedHierarchy=moduleObject.exports.TestAcceptance.prototype.waitForReopenedHierarchy;a.budget=cap=>cap;
  const msg='Tree metadata or membership changed; reload the root before continuing',old=f.requests[1];
  old.phase='main-entry';
  const body={...old.posted};delete body.anchor_uuid;
  const stale={...old,phase:'main-entry',request_id:4,posted:{...body,revision:'a'.repeat(64)},
    completion:{status:409,sha256:'b'.repeat(64),value:{code:'stale_tree_revision',error:msg}}};
  const root={...old,phase:'main-entry',request_id:5,posted:body,completion:{status:200,sha256:'d'.repeat(64),value:{
    revision:'f'.repeat(64),path:[],kind:'branches',offset:0,limit:60,total_epochs:63,split_order:old.completion.value.split_order}}};
  const fresh={...old,phase:'main-entry',request_id:6,completion:{...old.completion,value:{...old.completion.value,total_epochs:63}}};
  f.requests.push(stale);s.sequence=4;
  let visible=true;
  const retry={count:async()=>1,isVisible:async()=>true,isEnabled:async()=>mode!=='disabled',click:async opts=>{
    assert.ok(opts.timeout>0&&!opts.force);calls.push('show-tree');visible=false;
    if(mode!=='no-fresh')f.requests.push(root,fresh);
    s.sequence=6;
  }};
  const error={isVisible:async()=>visible,count:async()=>1,textContent:async()=>mode==='unknown'?'Other Show tree':msg+' Show tree',
    getByRole:()=>retry,waitFor:async()=>{if(mode==='repeated')visible=true;}};
  const owner={count:async()=>1,locator:q=>q==='.ht-error'?error:{count:async()=>0},getByRole:()=>({isVisible:async()=>true})};
  const pageLocator=f.page.locator,panelLocator=panel.locator;
  f.page.locator=q=>q==='.hierarchy-tree:visible'?owner:q==='[role="alert"]:visible'?{count:async()=>mode==='other-error'?2:1}:pageLocator(q);
  panel.locator=q=>q.includes('.ht-error[')?error:q.includes('.ht-preparation')&&mode==='preparing'?{count:async()=>1}:panelLocator(q);
  if(mode==='wrong-pin')pin.getAttribute=async()=>null;
  if(mode==='inactive')panel.isVisible=async()=>false;
  const saved=[];s.save=async(name,value)=>{saved.push({name,value});calls.push(name);};
  return {s,f,a,stale,root,fresh,saved,calls};
}
test('actual Main entry uses one ordinary stale recovery and records a fresh root and exact leaf',async()=>{
  const {s,saved,calls}=recoveryFixture();const proof=await s.mainReady('frozen-first',0);
  assert.deepEqual(calls,['inspect','split-tree','frozen-first-main-stale','show-tree','tree-page','anchor','frozen-first-main-ready']);
  assert.equal(saved[0].value.status,409);assert.equal(saved[0].value.transition,'frozen-first');
  const r=proof.hierarchy_recovery;assert.equal(r.clicks,1);assert.equal(r.session_id,proof.session_id);
  assert.deepEqual([r.stale_request_id,r.root_request_id,r.leaf_request_id],[4,5,6]);assert.equal(r.tree_revision,proof.tree_revision);
  assert.equal(s.frozenWindowActive,undefined);
});
for(const mode of ['unknown','preparing','other-error','wrong-pin','inactive','disabled','repeated','no-fresh'])
  test('Main stale recovery refuses '+mode,async()=>{
    const {s,calls}=recoveryFixture(mode);await assert.rejects(s.mainReady('frozen-first',0));
    assert.equal(calls.filter(x=>x==='show-tree').length,['repeated','no-fresh'].includes(mode)?1:0);
    assert.equal(s.diagnostics.markers.length,0);
  });
for(const [name,change] of [
  ['pending',r=>r.stale.transport_state='pending'],['missing body',r=>delete r.stale.completion],
  ['status',r=>r.stale.completion.status=400],['code',r=>r.stale.completion.value.code='other'],
  ['message',r=>r.stale.completion.value.error+='!'],['different page',r=>r.stale.page={}],
  ['foreign session',r=>r.stale.session_id='old'],['controller',r=>r.stale.controller_read=true],
  ['different protocol',r=>r.stale.posted.protocol_uuid=uuid(888)],['failed transport',r=>r.stale.transport_state='failed'],
  ['malformed revision',r=>r.stale.posted.revision='wrong'],['non-root',r=>r.stale.posted.path=['other']],
  ['preparation',r=>r.stale.path+='/prepare'],['after arming',r=>r.s.frozenWindowActive=true],
  ['wrong phase',r=>r.s.phase='frozen-open']
])test('Show tree requires exact current stale authority: '+name,async()=>{
  const r=recoveryFixture();change(r);await assert.rejects(r.s.mainReady('frozen-first',0));assert.ok(!r.calls.includes('show-tree'));
});
for(const [name,change] of [
  ['wrong offset',r=>r.root.completion.value.offset=60],['pinned leaf mismatch',r=>r.fresh.posted={...r.fresh.posted,revision:'a'.repeat(64)}],
  ['controller leaf',r=>r.fresh.controller_read=true],['old root',r=>r.root.request_id=2],
  ['pinned root',r=>r.root.posted={...r.root.posted,revision:'a'.repeat(64)}],['failed root',r=>r.root.completion.status=409],
  ['foreign leaf',r=>r.fresh.session_id='other'],['wrong total',r=>r.root.completion.value.total_epochs=126],
  ['changed revision',r=>r.fresh.completion.value.revision='c'.repeat(64)]
])test('Main rearm requires fresh post-recovery root and A leaf: '+name,async()=>{
  const r=recoveryFixture();change(r);await assert.rejects(r.s.mainReady('frozen-first',0));assert.equal(r.s.diagnostics.markers.length,0);
});

function aborted(row,order){
  return {...row,phase:'main-entry',transport_state:'failed',terminal_order:order,frozen_window:false,
    response_seen:false,completion:undefined,failure_code:'net::ERR_ABORTED'};
}
function completed(row,order){
  return {...row,phase:'main-entry',terminal_order:order,frozen_window:false,response_seen:true,http_status:row.completion.status};
}
function anchorCancellation(){
  const r=recoveryFixture(),early=aborted(r.f.requests[1],1);
  r.f.requests[1]=early;Object.assign(r.stale,completed(r.stale,2));
  return {...r,early};
}
test('one cancelled A anchor is recorded only ahead of exact stale evidence and fresh recovery',async()=>{
  const r=anchorCancellation(),proof=await r.s.mainReady('frozen-first',0);
  const event=proof.hierarchy_recovery.cancelled_anchor;
  assert.equal(event.request_id,2);assert.equal(event.following_request_id,4);assert.equal(event.response_seen,false);
  assert.deepEqual(event,r.saved[0].value.cancelled_anchor);assert.equal(event.failure_code,'net::ERR_ABORTED');
  assert.equal(r.early.transport_state,'failed');assert.deepEqual(proof.renderer_reads.map(row=>row.request_id),[1,6,3]);
});
for(const [name,change] of [
  ['unknown transport',r=>r.early.failure_code='unknown'],['missing code',r=>delete r.early.failure_code],
  ['response started',r=>r.early.response_seen=true],['decoded response',r=>r.early.completion={status:200}],
  ['unknown response state',r=>delete r.early.response_seen],['late failure',r=>r.early.terminal_order=3],
  ['wrong anchor',r=>r.early.posted={...r.early.posted,anchor_uuid:uuid(999)}],
  ['pinned',r=>r.early.posted={...r.early.posted,revision:'a'.repeat(64)}],
  ['different splits',r=>r.early.posted={...r.early.posted,splits:'other'}],
  ['unexpected query',r=>r.early.url+='?token=secret'],['frozen',r=>r.early.frozen_window=true],
  ['repeated',r=>r.f.requests.splice(1,0,{...r.early,request_id:1})],
  ['no stale response',r=>r.stale.response_seen=false],['wrong stale status',r=>r.stale.completion.status=200],
  ['stale transport failure',r=>Object.assign(r.stale,aborted(r.stale,2))]
])test('earlier anchor cancellation refuses '+name,async()=>{
  const r=anchorCancellation();change(r);await assert.rejects(r.s.mainReady('frozen-first',0));
  assert.ok(!r.calls.includes('show-tree'));assert.equal(r.s.diagnostics.markers.length,0);
});
test('an earlier failed descriptor, global list or anchor cannot be hidden by later success',()=>{
  for(const index of [0,1,2]){
    const f=fixture();f.requests.unshift(aborted({...f.requests[index],request_id:1},1));
    assert.throws(()=>mainReadinessWitness(f),/did not finish/);
  }
});
function cellCancellation(){
  const f=fixture(),first=aborted(auxiliary(f),4),next=completed({...auxiliary(f),request_id:5},5);
  f.requests.push(first,next);return {f,first,next};
}
test('cancelled auxiliary stays separate from its validated identical replacement and global page',()=>{
  const {f}=cellCancellation(),proof=mainReadinessWitness(f);
  assert.deepEqual(proof.cancelled_auxiliary_reads.map(row=>[row.request_id,row.following_request_id]),[[4,5]]);
  assert.deepEqual(proof.auxiliary_cell_reads.map(row=>row.request_id),[5]);assert.equal(proof.renderer_reads[2].request_id,3);
  f.requests.splice(2,1);assert.equal(mainReadinessWitness(f),false);
});
for(const [name,change] of [
  ['missing replacement',r=>r.f.requests.pop()],['other session',r=>r.next.session_id='foreign'],
  ['other page',r=>r.next.page={}],['controller',r=>r.next.controller_read=true],['wrong phase',r=>r.first.phase='main'],
  ['not current',r=>r.f.after=4],['unconfirmed failure',r=>r.first.failure_code='unknown'],
  ['response started',r=>r.first.response_seen=true],['HTTP status',r=>r.first.http_status=500],
  ['terminal order',r=>r.next.terminal_order=3],['different URL',r=>r.next.url+='&tag=other'],
  ['failed replacement',r=>r.next.transport_state='failed'],['bad membership',r=>r.next.completion.value.epochs=[]],
  ['wrong query',r=>r.next.completion.value.query_revision='changed'],['changed binding',r=>r.next.completion.value.expected_binding_version=99],
  ['non-200 replacement',r=>r.next.completion.status=409],['repeated failure',r=>r.f.requests.push({...r.first,request_id:6},{...r.next,request_id:7})]
])test('auxiliary cancellation refuses '+name,()=>{
  const r=cellCancellation();change(r);assert.throws(()=>mainReadinessWitness(r.f));
});
test('combined cancellations leave three independent completed Main renderer witnesses',async()=>{
  const r=anchorCancellation(),cell=auxiliary(r.f);
  const cancelled=aborted(cell,2),success=completed({...cell,request_id:5},3);
  Object.assign(r.stale,{request_id:6,terminal_order:4});r.root.request_id=7;r.fresh.request_id=8;r.s.sequence=6;r.s.terminalSequence=4;
  r.f.requests.splice(3,0,cancelled,success);
  const proof=await r.s.mainReady('frozen-first',0);
  assert.deepEqual(proof.renderer_reads.map(row=>row.request_id),[1,8,3]);
  assert.equal(proof.hierarchy_recovery.cancelled_anchor.anchor_uuid,uuid(60));
  assert.match(proof.hierarchy_recovery.cancelled_anchor.posted_json_sha256,/^[0-9a-f]{64}$/);
  assert.deepEqual(proof.cancelled_auxiliary_reads.map(row=>row.request_id),[4]);
  assert.deepEqual(proof.auxiliary_cell_reads.map(row=>row.request_id),[5]);
});
test('post-refresh auxiliary cancellation still blocks Main readiness',async()=>{
  const r=anchorCancellation(),cell=auxiliary(r.f),navigate=r.s.treePage;
  r.s.treePage=async(...args)=>{
    r.f.requests.push(aborted({...cell,request_id:7},7),completed({...cell,request_id:8},8));
    return navigate(...args);
  };
  await assert.rejects(r.s.mainReady('frozen-first',0),/Post-refresh/);assert.equal(r.s.diagnostics.markers.length,0);
});

// Main Inspector's cross-page turns must each deliver both renderer responses.
function renewalFixture(change=()=>{},tick=()=>{}){
  const ui=uiFixture(),{a,f,s,panel,calls}=ui;
  const rows=(offset,total)=>f.oracle.epochs.slice(offset,Math.min(offset+60,total)).map(row=>({epoch_uuid:row.uuid,cell_uuid:row.cell_uuid}));
  const list=(offset,receipt=false)=>{
    const old=f.requests[2],request_id=++s.sequence,url=old.url.split('?')[0]+'?limit=60&offset='+offset+(receipt?'&selection_receipt=true':'');
    return {...old,request_id,url,phase:receipt?'main':'main-entry',frozen_window:false,
      completion:{...old.completion,request_id,url,method:'GET',value:{...old.completion.value,offset,epochs:rows(offset,63),...(receipt?{selection_revision:'s'}:{})}}};
  };
  const pair=[list(0,true),list(60,true)];f.requests.push(...pair);
  const complete=require('../e2e/organization-source-boundary.cjs').completeSelection(pair.map(row=>row.completion),f.oracle,f.binding,f.queryRevision);
  s.completedMainSelection={label:'main-return',after:3,complete,session:f.session,page:f.page,project:f.project,protocol:f.protocol,
    oracle:f.oracle,binding:f.binding,revision:f.revision};
  let position=61;
  let clock=0;
  const settle=s.settleMainTraces.bind(s);
  s.settleMainTraces=(...args)=>settle(...args,()=>clock);
  a.fixtureReceipt={h5_sha256:'f'.repeat(64)};
  a.poll=async(fn,options)=>{
    if(!options){const value=await fn();assert.ok(value,'Page is not ready');return value;}
    assert.equal(options.timeout,5000);
    for(clock=0;clock<options.timeout;clock+=200){
      tick(ui,clock);
      const value=await fn();if(value)return value;
    }
    throw Error('Trace settlement timeout');
  };
  const nav={count:async()=>1,locator:()=>({count:async()=>1,textContent:async()=>f.dom.epoch_position}),
    getByRole:(role,{name,exact})=>{
      assert.equal(role,'button');assert.equal(exact,true);
      return {count:async()=>1,isVisible:async()=>true,isEnabled:async()=>true,click:async()=>{
        calls.push(name);
        position=name==='Previous epoch'?60:61;
        const offset=position===60?0:60,anchor=uuid(position-1),page=list(offset),old=f.requests[1],revision=old.completion.value.revision;
        const tree={...old,request_id:++s.sequence,phase:'main-entry',frozen_window:false,posted:{...old.posted,revision,anchor_uuid:anchor},
          completion:{...old.completion,value:{...old.completion.value,total_epochs:63,offset,path:['p'],epochs:rows(offset,61),
            anchor:{epoch_uuid:anchor,index:position-1,offset,path:['p']}}}};
        f.dom.epoch_position='Epoch '+position+' of 63 matching epochs';f.dom.epoch_ids=rows(offset,61).map(row=>row.epoch_uuid);
        f.requests.push(page,tree);change({page,tree,position,...ui});
      }};
    }};
  const locate=panel.locator;
  panel.getByRole=(role,{name})=>role==='status'&&name==='Current selection'?{count:async()=>0}:{getAttribute:async()=> 'true'};
  panel.locator=selector=>selector==='.epoch-navigation:visible'?nav:
    selector===`.hierarchy-tree:visible button.selected[data-epoch-uuid="${uuid(position-1)}"]`?
      {...locate('.hierarchy-tree:visible [data-epoch-uuid=]'),isEnabled:async()=>true}:locate(selector);
  return {...ui,nav};
}
function warming({f,a,s},ordinal=58){
  const epoch=f.oracle.epochs[ordinal];epoch.stream_uuid=uuid(500+ordinal);
  const path='/api/epochs/'+epoch.uuid+'/trace',url='http://localhost'+path+'?stream_uuid='+epoch.stream_uuid+'&start=0&count=256';
  const row={request_id:++s.sequence,path,url,method:'GET',page:f.page,session_id:f.session,controller_read:false,
    phase:'main-entry',frozen_window:false,transport_state:'finished',response_seen:true,http_status:200};
  row.completion={...row,status:200,content_type:'application/json',sha256:'a'.repeat(64),value:{
    epoch_uuid:epoch.uuid,stream_uuid:epoch.stream_uuid,source_sha256:a.fixtureReceipt.h5_sha256,
    sample_rate:10000,units:'pA',start:0,count:256,decimated:false,values:Array.from({length:256},(_,i)=>ordinal+i/256)}};
  f.requests.push(row);return row;
}
test('Main Previous drains delayed progressive trace warming and decoded bodies before Next',async()=>{
  let row,body,last=0;
  const {s}=renewalFixture(undefined,(ui,clock)=>{
    last=clock;assert.ok(!ui.calls.includes('Next epoch'));
    if(clock===200){row=warming(ui);row.transport_state='pending';body=row.completion;delete row.completion;}
    if(clock===400)row.transport_state='finished';
    if(clock===600)row.completion=body;
    if(clock===800)warming(ui,10).completion.content_type='application/vnd.disco.trace-f64le.v1';
  });
  const proof=await s.mainReady('frozen-return',5);
  assert.equal(last,1200);
  assert.deepEqual(proof.global_page_renewal.trace_settlement.traces.map(r=>r.request_id),[8,9]);
});
for(const [name,mutate] of [
  ['aborted after 200 headers',r=>r.transport_state='failed'],['pending',r=>r.transport_state='pending'],
  ['undecoded',r=>delete r.completion],['failed HTTP',r=>r.completion.status=409],
  ['foreign session',r=>r.session_id='stale'],['wrong page',r=>r.page={}],['foreign response',r=>r.completion.page={}],
  ['altered sample',r=>r.completion.value.values[2]++],['source drift',r=>r.completion.value.source_sha256='other'],
  ['wrong stream',r=>r.completion.value.stream_uuid=uuid(999)],['foreign query',r=>r.url+='&tag=x'],
  ['late owner change',(_,ui)=>ui.a.session='other'],['late position drift',(_,ui)=>ui.f.dom.epoch_position='Epoch 61 of 63 matching epochs'],
  ['late page replacement',(_,ui)=>ui.f.requests[5].completion.value.query_revision='stale'],
  ['late tree drift',(_,ui)=>ui.f.requests[6].completion.value.offset=60],
  ['late observation failure',(_,ui)=>ui.a.receipt.failures.push({kind:'boundary-response-observation'})]
])test('Main trace barrier refuses '+name+' before Next',async()=>{
  const {s,calls}=renewalFixture(undefined,(ui,clock)=>{if(clock===200)mutate(warming(ui),ui);});
  await assert.rejects(s.mainReady('frozen-return',5));
  assert.ok(calls.includes('Previous epoch')&&!calls.includes('Next epoch'));
});
test('a late trace during Previous revalidation restarts the quiet interval without reclicking',async()=>{
  let last=0,added=false;
  const ui=renewalFixture(undefined,(_,clock)=>{last=clock;});
  ui.a.waitForHierarchyReady=async()=>{
    if(!added&&last===400){warming(ui);added=true;}
  };
  const proof=await ui.s.mainReady('frozen-return',5);
  assert.equal(last,1000);
  assert.equal(proof.global_page_renewal.trace_settlement.traces.length,1);
  assert.deepEqual(ui.calls.filter(x=>x.endsWith(' epoch')),['Previous epoch','Next epoch']);
});
test('continuous Main warming stops at the bound and never clicks Next',async()=>{
  const ui=renewalFixture(undefined,(u,clock)=>warming(u,58-clock/200));
  await assert.rejects(ui.s.mainReady('frozen-return',5),/Trace settlement timeout/);
  assert.ok(!ui.calls.includes('Next epoch'));
});
test('an outstanding older Main trace cannot be hidden by a cached Previous page',async()=>{
  const ui=renewalFixture();
  const read=warming(ui);read.transport_state='pending';delete read.completion;
  await assert.rejects(ui.s.mainReady('frozen-return',5),/Trace settlement timeout/);
  assert.ok(!ui.calls.includes('Next epoch'));
});
test('after deselection both fresh global pages and hierarchy anchors must be visible before arming',async()=>{
  const {s,calls}=renewalFixture();
  const proof=await s.mainReady('frozen-return',5);
  assert.deepEqual(calls,['inspect','split-tree','tree-page','anchor','Previous epoch','Next epoch','save']);
  assert.deepEqual(proof.global_page_renewal.prior_selection_ids,[4,5]);
  assert.deepEqual(proof.global_page_renewal.trace_settlement,{after:5,through:7,quiet_ms:400,traces:[]});
  assert.deepEqual(proof.global_page_renewal.steps.map(x=>[x.position,x.offset,x.list_request_id,x.tree_request_id]),[[60,0,6,7],[61,60,8,9]]);
  assert.deepEqual(proof.renderer_reads.map(row=>row.request_id),[1,9,8]);
  assert.equal(s.saved.proof.global_page_renewal,proof.global_page_renewal);
});
for(const [name,change] of [
  ['unproven owner',({s})=>{delete s.completedMainSelection;}],
  ['foreign session',({s})=>s.completedMainSelection.session='old'],
  ['previous visit',({s})=>s.completedMainSelection.label='live-first'],
  ['failed receipt',({f})=>f.requests[4].transport_state='failed'],
  ['filtered receipt',({f})=>f.requests[4].url+='&tag=x'],
  ['duplicate receipt',({f})=>f.requests.push({...f.requests[4],request_id:6})],
  ['still selected',({panel})=>panel.getByRole=()=>({count:async()=>1})],
  ['frozen window',({s})=>s.frozenWindowActive=true],
  ['disabled Previous',({nav})=>nav.getByRole=()=>({count:async()=>1,isVisible:async()=>true,isEnabled:async()=>false})]
])test('no navigation for '+name,async()=>{
  const ui=renewalFixture();change(ui);await assert.rejects(ui.s.mainReady('frozen-return',5));
  assert.ok(!ui.calls.includes('Previous epoch'));assert.equal(ui.s.diagnostics.markers.length,0);
});
for(const target of [60,61])for(const [name,change] of [
  ['pending list',({page})=>page.transport_state='pending'],['failed tree',({tree})=>tree.transport_state='failed'],
  ['controller list',({page})=>page.controller_read=true],['foreign tree',({tree})=>tree.page={}],
  ['missing fresh tree',({f})=>f.requests.pop()],['duplicate pages',({page,f})=>f.requests.push({...page,request_id:10})],
  ['selection page',({page})=>page.url+='&selection_receipt=true'],['duplicate query',({page})=>page.url+='&limit=60'],
  ['filtered list',({page})=>page.url+='&tag=x'],['changed binding',({page})=>page.completion.value.expected_binding_version++],
  ['changed query',({page})=>page.completion.value.query_revision='other'],['HTTP error',({tree})=>tree.completion.status=409],
  ['wrong list order',({page})=>page.completion.value.epochs.reverse()],['wrong tree member',({tree})=>tree.completion.value.epochs[0].epoch_uuid=uuid(80)],
  ['wrong tree anchor',({tree})=>tree.posted.anchor_uuid=uuid(80)],['stale position',({f})=>f.dom.epoch_position='Epoch 62 of 63 matching epochs'],
  ['wrong visible page',({f})=>f.dom.epoch_ids.pop()],['session change',({a})=>a.session='other']
])test('turn to '+target+' rejects '+name+' before continuing',async()=>{
  const {s,calls}=renewalFixture(ui=>{if(ui.position===target)change(ui);});
  await assert.rejects(s.mainReady('frozen-return',5));
  assert.equal(calls.includes('Next epoch'),target===61);assert.equal(s.diagnostics.markers.length,0);
});

// Reopen rebinds before live selection. Drive the actual openMain and bounded
// recovery helper with a different page, service and post-pin request range.
function coldFixture(mode='ok'){
  const ui=recoveryFixture(mode),{a,f,s,calls,fresh,stale,root}=ui;
  a.firstSession='prior-session';s.completedMainSelection={label:'main-return',session:a.firstSession,page:{}};
  const [descriptor,priorTree,list]=f.requests;
  for(const row of [descriptor,list,stale,root,fresh])Object.assign(row,{phase:'main-entry',frozen_window:false});
  f.requests.length=0;s.sequence=0;
  const role=f.page.getByRole;
  f.page.getByRole=(kind,options)=>options.name==='Show sidebar'?{isVisible:async()=>false}:role(kind,options);
  const pin=f.page.locator('[data-protocol-shortcut]');
  pin.click=async()=>{
    calls.push('pin');assert.equal(s.phase,'main-entry');
    f.requests.push(descriptor,list,stale);s.sequence=4;
  };
  s.treePage=async(oracle,index,offset)=>{
    assert.equal(oracle,f.oracle);assert.equal(index,0);calls.push('page-'+offset);
    if(offset===0){
      if(f.requests.at(-1)===fresh){f.requests.pop();s.sequence=5;}
      return;
    }
    if(mode!=='no-tail'){f.requests.push(fresh);s.sequence=6;}
  };
  return {...ui,descriptor,priorTree,list,pin};
}
test('cold live Main reopens through a single witnessed Show tree and fresh A before selection',async()=>{
  const {s,a,saved,calls}=coldFixture();
  const proof=await s.openMain('reopened-main',0);
  assert.deepEqual(calls,['pin','inspect','split-tree','reopened-main-main-stale','show-tree','page-0','page-60','anchor','reopened-main-main-ready']);
  assert.equal(saved[0].value.session_id,a.session);assert.equal(saved[0].value.transition,'reopened-main');
  assert.deepEqual(proof.renderer_reads.map(row=>row.request_id),[1,6,3]);
  assert.ok(proof.renderer_reads.every(row=>!row.reused_same_session));
  assert.equal(proof.hierarchy_recovery.root_request_id,5);assert.equal(proof.hierarchy_recovery.clicks,1);
  assert.equal(s.phase,'main');assert.ok(!s.frozenWindowActive);
});
for(const [name,change] of [
  ['same service',({a})=>a.session=a.firstSession],['same renderer',({s,a})=>s.completedMainSelection.page=a.page],
  ['missing prior visit',({s})=>s.completedMainSelection.label='live-first'],
  ['prior session stale',({stale,a})=>stale.session_id=a.firstSession],['controller stale',({stale})=>stale.controller_read=true],
  ['pre-reopen stale',({stale})=>stale.request_id=0],['failed stale',({stale})=>stale.transport_state='failed'],
  ['non-409',({stale})=>stale.completion.status=503],['wrong pin',({stale})=>stale.posted.protocol_uuid=uuid(999)],
  ['after arm',({s})=>s.frozenWindowActive=true]
])test('cold live Main refuses before refresh for '+name,async()=>{
  const ui=coldFixture();change(ui);await assert.rejects(ui.s.openMain('reopened-main',0));
  assert.ok(!ui.calls.includes('show-tree'));assert.equal(ui.s.diagnostics.markers.length,0);
});
for(const [name,change] of [
  ['prior descriptor',({descriptor,a})=>descriptor.session_id=a.firstSession],
  ['prior page list',({list})=>list.page={}],['controller list',({list})=>list.controller_read=true],
  ['before reopen list',({list})=>list.request_id=0],['malformed receipt hash',({list})=>list.completion.sha256='invalid'],
  ['old list phase',({list})=>list.phase='main'],['wrong binding',({list})=>list.completion.value.expected_binding_version=2],
  ['wrong total',({list})=>list.completion.value.total=126],['foreign root',({root})=>root.page={}],
  ['wrong root revision',({root})=>root.completion.value.revision='a'.repeat(64)],
  ['prior anchor',({fresh,a})=>fresh.session_id=a.firstSession],['pre-tail anchor',({fresh})=>fresh.request_id=5],
  ['second cell',({fresh})=>fresh.completion.value.epochs[0].cell_uuid=uuid(201)]
])test('cold live Main never accepts '+name,async()=>{
  const ui=coldFixture();change(ui);await assert.rejects(ui.s.openMain('reopened-main',0));
  assert.equal(ui.calls.filter(x=>x==='show-tree').length,1);assert.equal(ui.s.diagnostics.markers.length,0);
});
for(const mode of ['unknown','repeated','no-fresh','no-tail','disabled','inactive','other-error'])
  test('cold live Main blocks '+mode,async()=>{
    const {s,calls}=coldFixture(mode);await assert.rejects(s.openMain('reopened-main',0));
    assert.ok(calls.filter(x=>x==='show-tree').length<=1);assert.equal(s.diagnostics.markers.length,0);
  });
test('cold automatic restoration is scoped at reopen and distinguishes pre-pin requests',async()=>{
  const {s,a,f,pin,calls}=coldFixture();
  s.phase='frozen-browse';
  a.reopenProject=async()=>{
    assert.equal(s.phase,'main-entry');
    await pin.click();pin.click=async()=>calls.push('real-pin');
  };
  s.live=async(label,start)=>{assert.equal(label,'reopened-main');assert.equal(start,0);return s.openMain(label,start);};
  s.frozen=async label=>{assert.equal(label,'reopened-frozen');assert.equal(s.phase,'main');return 'separate';};
  const result=await s.reopen();
  assert.equal(result.frozen,'separate');assert.equal(result.main.session_id,f.session);
  assert.deepEqual(result.main.cold_entry,{reopen_after:0,pin_after:4,stale_before_pin:true});
  assert.deepEqual(result.main.renderer_reads.map(row=>row.before_pin),[true,false,true]);
});
test('cold live Main needs no recovery action when the new renderer is already healthy',async()=>{
  const {s,f,pin,calls,descriptor,list}=coldFixture();
  pin.click=async()=>{f.requests.push(descriptor,list);s.sequence=3;};
  s.a.waitForReopenedHierarchy=async()=>{};
  const proof=await s.openMain('reopened-main',0);
  assert.equal(proof.hierarchy_recovery,null);assert.ok(!calls.includes('show-tree'));
  assert.deepEqual(proof.renderer_reads.map(row=>row.before_pin),[false,false,false]);
});
test('cold Workbench observations retain bounded transport and digest, never adopt an automatic bootstrap',async()=>{
  const f=fixture(),page=Object.assign(new EventEmitter(),{url:()=> 'http://localhost/'});
  const a={page,firstSession:'previous',session:f.session,controllerReads:new Set(),receipt:{failures:[]}};
  const s=new SourceBoundary(a,{});s.pinId=f.protocol;s.phase='main-entry';s.observePage(page);
  const old={session_id:a.firstSession};s.contextRecord=old;
  for(const prepare of [false,true]){
    const url='http://localhost/api/protocols/'+f.protocol+'/workbench/'+(prepare?'prepare':'candidates/'+uuid(42)+'/context')+'?secret=secret-value';
    const request={url:()=>url,method:()=>prepare?'POST':'GET',resourceType:()=> 'fetch',postDataBuffer:()=>Buffer.from('{"token":"secret-value"}')};
    page.emit('request',request);
    page.emit('response',{request:()=>request,status:()=>prepare?201:409,headers:()=>({}),body:async()=>Buffer.from(JSON.stringify(
      prepare?{bootstrap:{token:'secret-value'}}:{error:'secret-value'}))});
    if(prepare)await Promise.all(s.pending);
    page.emit('requestfinished',request);
  }
  await Promise.all(s.pending);
  const {markers,transports}=s.diagnostics.snapshot();
  assert.deepEqual(markers.map(row=>[row.name,row.request_id,row.phase,row.http_status,row.bootstrap_present]),
    [['cold-context-decoded',1,'main-entry',409,false],['cold-prepare-decoded',2,'main-entry',201,true]]);
  assert.deepEqual(transports.map(row=>[row.request_id,row.transport_state,row.http_status]),[[1,'finished',409],[2,'finished',201]]);
  for(const row of markers)assert.match(row.response_sha256,/^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify({markers,transports}),/secret-value|localhost|token/);
  assert.equal(s.contextRecord,old);assert.equal(s.bootstrap,undefined);assert.deepEqual(a.receipt.failures,[]);
});

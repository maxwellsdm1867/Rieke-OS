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
  const dom={inspect_selected:true,panel_active:true,panel_visible:true,busy:false,error:false,disabled:false,anchor_visible:true,epoch_ids:[uuid(60)]};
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
  const panel={waitFor:async()=>{},count:async()=>1,isVisible:async()=>true,locator:selector=>selector==='.epoch-inspector-mode:visible'?inspector:
    selector.startsWith('.hierarchy-tree:visible [data-epoch-uuid=')?leaf:{count:async()=>0}};
  Object.assign(f.page,{getByRole:()=>({click:async()=>calls.push('inspect'),getAttribute:async()=> 'true'}),locator:()=>panel});
  const a={page:f.page,session:f.session,project:f.project,oracle:f.oracle,receipt:{failures:[]},waitForHierarchyReady:async()=>{},poll:fn=>fn()};
  const s=new SourceBoundary(a,{});Object.assign(s,{pinId:f.protocol,mainRevision:f.revision,binding:f.binding,requestObservations:f.requests});
  s.treePage=async()=>calls.push('tree-page');s.mainSnapshot=async()=>({binding:f.binding,query_revision:f.queryRevision});
  s.save=async(name,proof)=>{calls.push('save');s.saved={name,proof};};return {f,s,a,calls};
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

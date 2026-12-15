/** Readiness fault tests. Fake DOM only; no browser/server/large fixtures. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {traceCellReady,setupTraceCell,TREE_VIEW_SELECTOR,predicateEditorMode,predicateSummaryReady,readiness,snapshotAction,assertFinalizedRequests,resetPreparation,options,phasePlan,moduleTimingEnabled,armAction,observationFinished} from './browser.mjs';
import {installObserver,installTraceControlReader,installBinaryTraceOracle} from './fixture-app.mjs';

function element(text='', attributes={}) {
  return {textContent:text, disabled:false, ...attributes,
    getBoundingClientRect:()=>({width:20,height:20}),
    querySelectorAll:selector=>attributes.children?.[selector]||[],
    getAttribute(name){return attributes[name]??null;}};
}
function setup(t, selectors={}, streams=[{uuid:'response',device:'Amp1',units:'pA'}]) {
  const previous={window:globalThis.window,document:globalThis.document,getComputedStyle:globalThis.getComputedStyle};
  const w={active:{action_id:'current',intent:0,frames:0},requests:[],draws:[]};
  globalThis.window={__workflow:w};
  globalThis.document={body:{textContent:''},querySelectorAll:s=>selectors[s]||[],querySelector:s=>(selectors[s]||[])[0]||null};
  globalThis.getComputedStyle=()=>({visibility:'visible'});
  installTraceControlReader({streams});
  t.after(()=>{for(const [key,value] of Object.entries(previous)){if(value===undefined)delete globalThis[key];else globalThis[key]=value;}});
  return w;
}

function traceSetup(t){
  const spec={startIndex:1,afterAction:'prepared-return',root:'/protocols/p/workbench/candidates/c',
    revision:'scope',cell:'cell',epochs:['first','second'],label:'Inspect date · Cell 9 epoch 1'};
  const buttons=[element('',{'aria-label':spec.label})];
  const w=setup(t,{'.incoming-browser .cell-tree-epoch button':buttons});
  w.active=null;
  w.incomingSession={prepared:{root:spec.root,candidate_scope_revision:spec.revision}};
  const row={method:'GET',action_id:null,after_action_id:spec.afterAction,request_id:'page',
    url:'/api'+spec.root+'/epochs?candidate_scope_revision=scope&cell_uuid=cell&limit=60&offset=0'};
  w.requests.push({...row,status:200,end:1},row);
  const result={query_revision:'scope',candidate_scope_revision:'scope',offset:0,limit:60,total:2,
    epochs:spec.epochs.map(epoch_uuid=>({epoch_uuid,cell_uuid:'cell'}))};
  return {spec,row,result,w,buttons};
}

function mainTraceSetup(t){
  const spec={main:true,startIndex:0,afterAction:'tree.next_page',root:'/protocols/p',
    revision:'warm',cell:'first',epochs:Array.from({length:100},(_,i)=>'epoch-'+i),label:'Inspect date · Cell 0 epoch 1'};
  const button=element('',{'aria-label':spec.label});
  const w=setup(t,{'.cell-tree-epoch button':[button]});
  w.active=null;
  const request=offset=>({method:'GET',action_id:null,after_action_id:spec.afterAction,request_id:'page-'+offset,
    url:'/api/protocols/p/epochs?cell_uuid=first&limit=60&offset='+offset,status:200,end:20000,
    result:{query_revision:'warm',offset,limit:60,total:100,
      epochs:spec.epochs.slice(offset,offset+60).map(epoch_uuid=>({epoch_uuid,cell_uuid:'first'}))}});
  w.requests.push(request(0));
  return {spec,w,request,button};
}

test('Main setup waits beyond 15 seconds for the consumed page, visible row and observed continuation',t=>{
  const {spec,w,request,button}=mainTraceSetup(t);
  const first=w.requests[0];
  first.end=undefined;
  assert.equal(traceCellReady(spec),false);
  first.end=20000;
  button.disabled=true;
  assert.equal(traceCellReady(spec),false);
  button.disabled=false;
  const ready=traceCellReady(spec);
  assert.deepEqual(ready,{cell_uuid:'first',epoch_uuid:'epoch-0',request_id:'page-0',query_revision:'warm'});
  w.requests.push({...request(60),end:undefined});
  assert.equal(traceCellReady(spec),false);
  w.requests[1].end=40000;
  assert.deepEqual(traceCellReady(spec),ready);
  w.requests[1].result.epochs[0].epoch_uuid='epoch-0';
  assert.throws(()=>traceCellReady(spec),/page identity/);
});

test('Main setup rejects aborts, HTTP errors, stale membership and foreign or duplicate pages',t=>{
  const {spec,w,request}=mainTraceSetup(t);
  const [row]=w.requests;
  for(const [obj,key,value] of [[row,'error','AbortError'],[row,'status',409],[row,'after_action_id','previous'],
    [row,'url',row.url+'&candidate_scope_revision=warm'],[row,'url',row.url.replace('/p/','/q/')],
    [row,'url',row.url.replace('first','other')],[row.result,'query_revision','old'],
    [row.result.epochs[0],'cell_uuid','other'],[row.result.epochs[1],'epoch_uuid','epoch-0']]){
    const old=obj[key];obj[key]=value;
    assert.throws(()=>traceCellReady(spec),/Main trace setup/);
    obj[key]=old;
  }
  row.result.candidate_scope_revision='warm';
  assert.throws(()=>traceCellReady(spec),/page identity/);
  delete row.result.candidate_scope_revision;
  w.requests.push(request(0));
  assert.throws(()=>traceCellReady(spec),/request identity/);
});

function mainWindow(t){
  const {spec,w,request}=mainTraceSetup(t);
  spec.membership={total:999900,cells:9999};
  spec.startIndex=1;
  const windowRequest=after=>({method:'GET',action_id:null,after_action_id:spec.afterAction,
    url:'/api/protocols/p/epochs?&offset=0&limit=1&include_cells=true&cells_limit=200&cells_after='+after,
    status:200,end:16000,result:{query_revision:'warm',expected_binding_version:2,offset:0,limit:1,total:999900,
      epochs:[{epoch_uuid:'epoch-0',cell_uuid:'first'}],cells_total:9999,cells_next:after+200,
      cells:Array.from({length:200},(_,i)=>({cell_uuid:'cell-'+(after+i)}))}});
  const prior=windowRequest(200),next=windowRequest(400);
  prior.after_action_id='warm-resource';
  w.requests=[prior,next];
  return {spec,w,request,prior,next};
}

test('Main automatic membership window cannot satisfy or displace a cell page',t=>{
  const {spec,w,request,next}=mainWindow(t);
  assert.equal(traceCellReady(spec),false);
  w.requests.push(request(0),request(60));
  next.end=undefined;
  assert.equal(traceCellReady(spec),false);
  next.end=18000;
  assert.equal(traceCellReady(spec).request_id,'page-0');
  w.requests.push(next);
  assert.throws(()=>traceCellReady(spec),/cursor mismatch/);
});

test('Main automatic membership window rejects foreign ownership, HTTP failures and changed cursors',t=>{
  const {spec,w,request,prior,next}=mainWindow(t);
  w.requests.push(request(0));
  for(const [obj,key,value] of [[next,'error','AbortError'],[next,'status',500],[next,'method','POST'],
    [next,'after_action_id','wrong'],[next,'action_id','other'],[next,'url',next.url.replace('/p/','/q/')],
    [next,'url',next.url+'&cell_uuid=first'],[next,'url',next.url.replace('limit=1','limit=2')],
    [next,'url',next.url.replace('after=400','after=600')],[prior.result,'query_revision','stale'],
    [next.result,'expected_binding_version',3],[next.result,'cells_next',400],[next.result,'cells_total',9998],
    [next.result,'cells',[]],[next.result,'query_revision','other'],[next.result.epochs[0],'cell_uuid','other']]){
    const old=obj[key];obj[key]=value;
    assert.throws(()=>traceCellReady(spec),/Main trace setup/);
    obj[key]=old;
  }
});

test('incoming trace setup waits for its own consumed page and exact enabled visible row',t=>{
  const {spec,row,result,buttons,w}=traceSetup(t);
  assert.equal(traceCellReady(spec),false);
  Object.assign(row,{status:200,result});
  assert.equal(traceCellReady(spec),false);
  row.end=61000;
  buttons[0].disabled=true;
  assert.equal(traceCellReady(spec),false);
  buttons[0]=element('',{'aria-label':spec.label+'0'});
  assert.equal(traceCellReady(spec),false);
  buttons[0]=element('',{'aria-label':spec.label});
  buttons[0].getBoundingClientRect=()=>({width:0,height:0});
  assert.equal(traceCellReady(spec),false);
  buttons[0]=element('',{'aria-label':spec.label});
  assert.deepEqual(traceCellReady(spec),{request_id:'page',cell_uuid:'cell',epoch_uuid:'first',candidate_scope_revision:'scope'});
  assert.equal(w.active,null);
  buttons.push(buttons[0]);
  assert.throws(()=>traceCellReady(spec),/Ambiguous/);
});

test('incoming trace setup rejects request failures and wrong scope, cell, or membership',t=>{
  const {spec,row,result,w}=traceSetup(t);
  row.status=409;
  assert.throws(()=>traceCellReady(spec),/request failed/);
  Object.assign(row,{status:200,end:5,result});
  for(const [object,key,value] of [[row,'error','AbortError'],[row,'after_action_id','other'],
    [row,'url',row.url.replace('/c/','/other/')],[row,'url',row.url.replace('cell_uuid=cell','cell_uuid=wrong')],
    [row,'url',row.url+'&offset=0'],[row,'url',row.url.replace('revision=scope','revision=bad')],
    [w.incomingSession.prepared,'candidate_scope_revision','stale'],[result,'candidate_scope_revision','bad'],
    [result,'query_revision','bad'],[result,'total',3],[result,'offset',60],
    [result.epochs[0],'cell_uuid','other'],[result.epochs[1],'epoch_uuid','first']]){
    const saved=object[key];object[key]=value;
    assert.throws(()=>traceCellReady(spec),/Incoming trace setup/);
    object[key]=saved;
  }
  w.requests.push({...row});
  assert.throws(()=>traceCellReady(spec),/request identity mismatch/);
});

test('incoming trace accepts the first page alone or a verified automatic continuation',t=>{
  const {spec,row,result,w}=traceSetup(t);
  spec.epochs=Array.from({length:100},(_,i)=>'epoch-'+i);
  const records=spec.epochs.map(epoch_uuid=>({epoch_uuid,cell_uuid:spec.cell}));
  Object.assign(result,{total:100,epochs:records.slice(0,60)});
  Object.assign(row,{status:200,end:5,result});
  const initial=traceCellReady(spec);
  assert.equal(initial.epoch_uuid,'epoch-0');
  const next={...row,url:row.url.replace('offset=0','offset=60'),request_id:'next',end:undefined,result:undefined};
  w.requests.push(next);
  assert.equal(traceCellReady(spec),false);
  next.status=500;
  assert.throws(()=>traceCellReady(spec),/request failed/);
  Object.assign(next,{status:200,end:7,result:{...result,offset:60,epochs:records.slice(60)}});
  assert.deepEqual(traceCellReady(spec),initial);
  for(const [object,key,value] of [[next,'url',row.url],[next,'url',row.url.replace('offset=0','offset=120')],
    [next,'url',next.url.replace('cell_uuid=cell','cell_uuid=other')],[next,'after_action_id','earlier'],
    [next.result,'offset',0],[next.result,'limit',40],[next.result,'candidate_scope_revision','stale'],
    [next.result,'epochs',records.slice(61)],[next.result.epochs[0],'epoch_uuid','epoch-0']]){
    const saved=object[key];object[key]=value;
    assert.throws(()=>traceCellReady(spec),/identity mismatch/);
    object[key]=saved;
  }
  w.requests.push({...next,url:row.url.replace('offset=0','offset=120')});
  assert.throws(()=>traceCellReady(spec),/request identity mismatch/);
});

test('incoming tree opening and row readiness share one bounded setup budget',async t=>{
  const {spec}=traceSetup(t);
  const timeouts=[],branches=[];
  let now=0;
  t.mock.method(performance,'now',()=>now);
  const page={
    locator(selector){return {first(){return {evaluate(fn,arg,{timeout}){
      timeouts.push(timeout);now+=8000;const el={};branches.push([selector,el]);return fn(el,arg);
    }};}};},
    waitForFunction(fn,args,{timeout}){
      assert.equal(fn,traceCellReady);assert.equal(args.startIndex,2);
      timeouts.push(timeout);return {jsonValue:()=>({request_id:'page'})};
    },
  };
  for(const invalid of [0,-1,Infinity,NaN])await assert.rejects(setupTraceCell(page,spec,invalid),/timeout/);
  const receipt=await setupTraceCell(page,spec,30000);
  assert.deepEqual(branches,[['.incoming-browser .cell-tree-date',{open:true}],['.incoming-browser .cell-tree-cell',{open:true}]]);
  assert.deepEqual(timeouts,[30000,22000,14000]);
  assert.equal(receipt.setup_wait_ms,16000);
  await assert.rejects(setupTraceCell(page,spec,15000),/setup timed out/);
  assert.equal(receipt.included_in_headline,false);
  assert.equal(receipt.request_id,'page');
});

for(const label of ['Edit Tree','View tree']){
 test(`disabled ${label} cannot borrow enabled state from shell button`,t=>{
  setup(t,{[TREE_VIEW_SELECTOR]:[element(label,{disabled:true})],button:[element('Benchmark Main')]});
  assert.equal(readiness({selector:TREE_VIEW_SELECTOR,enabled:true}),false);
 });
 test(`${label} requires two observations and a current nonbusy tree`,t=>{
  const selectors={[TREE_VIEW_SELECTOR]:[element(label)]};setup(t,selectors);
  const spec={selector:TREE_VIEW_SELECTOR,enabled:true};
  assert.equal(readiness(spec),false);
  selectors['.column-tree[aria-busy="true"]']=[element()];
  assert.equal(readiness(spec),false);
  selectors['.column-tree[aria-busy="true"]']=[];
  assert.equal(readiness(spec),false);
  assert.equal(readiness(spec),true);
 });
}
test('unrelated enabled shell button cannot replace either tree entry',t=>{
 setup(t,{button:[element('Benchmark Main')], [TREE_VIEW_SELECTOR]:[]});
 assert.equal(readiness({selector:TREE_VIEW_SELECTOR,enabled:true}),false);
});

test('old split labels cannot satisfy remove grouping action',t=>{
  setup(t,{'.tb-steps':[element('Recording date Cell Epoch block')],
    '.tb-steps [aria-label^="Reorder "]':[element('',{'aria-label':'Reorder Recording date, level 1'}),element('',{'aria-label':'Reorder Cell, level 2'}),element('',{'aria-label':'Reorder Epoch block, level 3'})]});
  assert.equal(readiness({selector:'.tb-steps',splitLabels:['Reorder Recording date, level 1','Reorder Cell, level 2']}),false);
});

test('same count but wrong epoch membership or ordering is not ready',t=>{
  setup(t,{'.epochs':[element('',{'data-epoch-uuid':'b'}),element('',{'data-epoch-uuid':'a'})]});
  assert.equal(readiness({selector:'.epochs',uuids:['a','b']}),false);
});

test('prior action response cannot satisfy current predicate submission',t=>{
  const w=setup(t,{'.results':[element()]});
  w.requests.push({action_id:'previous',url:'/api/explore/run',result:{matched_count:100},status:200});
  assert.equal(readiness({selector:'.results',requestPath:'/explore/run',expectedCount:100}),false);
});

function trace(t, control=element('',{tagName:'SELECT',value:'response'}),streams){
  const expected={epoch_uuid:'requested',stream_uuid:'response',start:0,count:2,sample_rate:10,units:'pA',values_first:1,values_last:2};
  const w=setup(t,{'.tv-base':[element()], '[aria-label="Response stream"]':[control]},streams);
  const request={action_id:'current',end:10,status:200,result:{...expected,values:[1,2]}};
  w.requests.push(request);w.draws.push({at:11,action_id:'current',stream_uuid:'response'});
  return {w,request,spec:{selector:'.tv-base',trace:expected}};
}

test('trace rejects prior action response even with a fresh draw',t=>{
  const {request,spec}=trace(t);request.action_id='previous';
  assert.equal(readiness(spec),false);
});

test('trace rejects drawing before current response consumption',t=>{
  const {w,spec}=trace(t);w.draws[0].at=9;
  assert.equal(readiness(spec),false);
});

test('trace rejects wrong stream draw',t=>{
  const {w,spec}=trace(t);w.draws[0].stream_uuid='other';
  assert.equal(readiness(spec),false);
});

test('trace requires correct values and full requested window',t=>{
  const {request,spec}=trace(t);request.result.values=[1];
  assert.throws(()=>readiness(spec),/Incomplete/);
});

test('correct trace observations record current identity at readiness',t=>{
  const {w,spec}=trace(t);
  assert.equal(readiness(spec),false);assert.equal(readiness(spec),true);
  assert.equal(w.completed.current.evidence.trace.epoch_uuid,'requested');
  assert.equal(w.completed.current.evidence.trace.values_count,2);
});

test('single-stream label uses the independent fixture identity',t=>{
  const {w,spec}=trace(t,element('Amp1 · pA',{tagName:'DIV',children:{span:[element('Amp1 · pA')]}}));
  assert.equal(readiness(spec),false);assert.equal(readiness(spec),true);
  assert.equal(w.completed.current.trace_control.kind,'single-label');
});

test('multiple-stream buttons require one exact pressed UUID',t=>{
  const streams=[{uuid:'other',device:'Amp2',units:'mV'},{uuid:'response',device:'Amp1',units:'pA'}];
  const buttons=streams.map(row=>element(row.device,{title:row.uuid,'aria-pressed':String(row.uuid==='response')}));
  const {w,spec}=trace(t,element('',{tagName:'DIV',children:{button:buttons}}),streams);
  assert.equal(readiness(spec),false);assert.equal(readiness(spec),true);
  assert.equal(w.completed.current.trace_control.kind,'buttons');
});

for(const [name,control,streams] of [
  ['obsolete value assumption',element('',{tagName:'DIV',value:'response'})],
  ['wrong single-stream label',element('',{tagName:'DIV',children:{span:[element('Amp2 · mV')]}})],
  ['ambiguous single-stream identity',element('',{tagName:'DIV',children:{span:[element('Amp1 · pA')]}}),[{uuid:'response'},{uuid:'other'}]],
  ['unknown pressed UUID',element('',{tagName:'DIV',children:{button:[element('',{title:'wrong','aria-pressed':'true'})]}})],
])test(`trace fails promptly for ${name}`,t=>{
  const {spec}=trace(t,control,streams);
  assert.throws(()=>readiness(spec),/Harness incompatible with Response stream/);
});

for(const key of ['epoch_uuid','stream_uuid'])test(`trace cannot borrow wrong ${key}`,t=>{
  const {request,spec}=trace(t);request.result[key]='wrong';
  assert.equal(readiness(spec),false);
});
for(const key of ['start','count','sample_rate','units'])test(`trace refuses incorrect ${key}`,t=>{
  const {request,spec}=trace(t);request.result[key]='wrong';
  assert.throws(()=>readiness(spec),new RegExp('Trace mismatch '+key));
});
test('trace refuses incorrect waveform values and prior-action drawings',t=>{
  const {w,request,spec}=trace(t);request.result.values=[99,2];
  assert.throws(()=>readiness(spec),/Incorrect first waveform sample/);
  request.result.values=[1,2];w.draws[0].action_id='previous';
  assert.equal(readiness(spec),false);
});

test('predicate backend result cannot finish before membership is rendered',t=>{
  const w=setup(t,{'.results':[element()]});
  w.requests.push({action_id:'current',url:'/api/explore/epochs',status:200,result:{epochs:[{epoch_uuid:'a'}],total:1}});
  assert.equal(readiness({selector:'.results',searchUuids:['a']}),false);
});

test('predicate rejects wrong current result membership',t=>{
  const w=setup(t,{'.results':[element()],'.matching-epochs .inspection-cell-tree[data-inspection-membership-ready="true"]':[element()]});
  w.requests.push({action_id:'current',url:'/api/explore/epochs',status:200,result:{epochs:[{epoch_uuid:'wrong'}],total:1}});
  assert.equal(readiness({selector:'.results',searchUuids:['a']}),false);
});

function prepared(t){
  const w=setup(t,{button:[element('Select all')],'.incoming-browser .inspection-cell-tree[data-inspection-membership-ready="true"]':[element()]});
  const identity={candidate_revision_uuid:'candidate',queue_revision:'queue',candidate_scope_revision:'scope'};
  w.incomingSession={prepared:{...identity,context:{counts:{incoming_epochs:1}}},drafts:{candidate:{selected:[]}}};
  w.requests=[{action_id:'current',url:'/api/prepare',status:200,result:{...identity,reused:false}},
    {action_id:'current',url:'/api/epochs',status:200,result:{query_revision:'scope',epochs:[{epoch_uuid:'a'}],total:1}}];
  return {w,spec:{selector:'button',text:'Select all',enabled:true,requestPath:'/prepare',prepared:true,preparedUuids:['a'],expectedReused:false}};
}

test('prepare rejects an unrelated candidate even with ready-looking controls',t=>{
  const {w,spec}=prepared(t);w.incomingSession.prepared.candidate_revision_uuid='wrong';
  assert.equal(readiness(spec),false);
});

test('prepare must not silently select or merge the cohort',t=>{
  const {w,spec}=prepared(t);w.incomingSession.drafts.candidate.selected=['a'];
  assert.throws(()=>readiness(spec),/silently selected or merged/);
});

test('positive prepared cohort cannot use empty first-page evidence',t=>{
  const {w,spec}=prepared(t);w.requests[1].result.epochs=[];
  assert.equal(readiness(spec),false);assert.equal(readiness(spec),false);
});

test('predicate first page cannot be an arbitrary correct prefix',t=>{
  const w=setup(t,{'.results':[element()],'.matching-epochs .inspection-cell-tree[data-inspection-membership-ready="true"]':[element()]});
  w.requests.push({action_id:'current',url:'/api/explore/epochs',status:200,result:{epochs:[{epoch_uuid:'a'}],total:2}});
  const spec={selector:'.results',searchUuids:['a','b']};
  assert.equal(readiness(spec),false);assert.equal(readiness(spec),false);
});

test('prepared first page cannot be an arbitrary correct prefix',t=>{
  const {w,spec}=prepared(t);spec.preparedUuids=['a','b'];
  w.incomingSession.prepared.context.counts.incoming_epochs=2;w.requests[1].result.total=2;
  assert.equal(readiness(spec),false);assert.equal(readiness(spec),false);
});

test('return to prepared review checks retained candidate identity',t=>{
  const {w,spec}=prepared(t);delete spec.prepared;delete spec.requestPath;
  spec.savedPrepared={candidate_revision_uuid:'other',queue_revision:'queue',candidate_scope_revision:'scope'};
  assert.equal(readiness(spec),false);
});

test('return to prepared review accepts exact current page and retained identity',t=>{
  const {spec}=prepared(t);delete spec.prepared;delete spec.requestPath;
  spec.savedPrepared={candidate_revision_uuid:'candidate',queue_revision:'queue',candidate_scope_revision:'scope'};
  assert.equal(readiness(spec),false);assert.equal(readiness(spec),true);
});


test('readiness atomically closes action capture and excludes later requests',t=>{
  const w=setup(t,{button:[element('Ready')]});
  const first={action_id:'current',start:0,method:'GET',url:'/api/current'};
  w.requests.push(first);
  const spec={selector:'button',text:'Ready'};
  assert.equal(readiness(spec),false);assert.equal(readiness(spec),true);
  assert.equal(w.active,null);
  assert.equal(w.last_completed_action_id,'current');
  const observed=JSON.parse(JSON.stringify(snapshotAction('current')));
  assert.equal(observed.requests.length,1);assert.equal(observed.requests[0].end_ms,null);
  assert.throws(()=>assertFinalizedRequests(observed),/correlation/);
  w.requests.push({action_id:'current',start:w.completed.current.ready+1,url:'/api/late'});
  Object.assign(first,{request_id:'one',status:200,end:w.completed.current.ready+10});
  const finalized=snapshotAction('current');
  assert.equal(finalized.requests.length,1);
  assert.equal(finalized.total_ms,observed.total_ms);
  assert.equal(finalized.frontend_spans[0].end_ms,finalized.total_ms);
  assert.equal(finalized.frontend_spans[0].clipped_at_ready,true);
  assertFinalizedRequests(finalized);
  assert.equal(observed.requests[0].end_ms,null,'persisted observation remains a pending snapshot');
});

test('strict finalization refuses missing IDs, request failure and incomplete bodies',()=>{
  const sample={action_id:'x',requests:[{action_id:'x',request_id:'r',status:200,end_ms:1}]};
  assertFinalizedRequests(sample);
  sample.requests[0].end_ms=null;
  assert.throws(()=>assertFinalizedRequests(sample),/incomplete/);
  sample.requests[0].end_ms=1;sample.requests[0].status=500;
  assert.throws(()=>assertFinalizedRequests(sample),/Failed/);
  sample.requests[0].status=200;sample.requests[0].request_id=null;
  assert.throws(()=>assertFinalizedRequests(sample),/correlation/);
});


test('fresh preparation cannot admit a reused backend workload',t=>{
  const {w,spec}=prepared(t);w.requests[0].result.reused=true;
  assert.throws(()=>readiness(spec),/reuse classification/);
});

test('reuse preparation requires reuse and the same prepared candidate',t=>{
  const {w,spec}=prepared(t);spec.expectedReused=true;spec.expectedCandidate='candidate';
  assert.throws(()=>readiness(spec),/reuse classification/);
  w.requests[0].result.reused=true;spec.expectedCandidate='other';
  assert.throws(()=>readiness(spec),/changed candidate/);
  spec.expectedCandidate='candidate';
  assert.equal(readiness(spec),false);assert.equal(readiness(spec),true);
});


test('receipt replay must retain operation identity and use replay HTTP status',t=>{
  const {w,spec}=prepared(t);spec.expectedOperation='original';spec.expectedPrepareStatus=200;
  w.requests[0].result.operation_uuid='different';
  assert.throws(()=>readiness(spec),/changed operation/);
  w.requests[0].result.operation_uuid='original';w.requests[0].status=201;
  assert.throws(()=>readiness(spec),/HTTP status/);
  w.requests[0].status=200;assert.equal(readiness(spec),false);assert.equal(readiness(spec),true);
});


test('owned preparation reset retries only explicit busy refusal and records setup',async t=>{
  const previous=globalThis.fetch;t.after(()=>{globalThis.fetch=previous;});let calls=0;
  const meta={fixture:'workflow-owned-v4',port:1234,epochs:1000,main_count:900,incoming_count:100};
  globalThis.fetch=async(url,options)=>{assert.equal(url,'http://127.0.0.1:1234/__benchmark__/reset-preparation');assert.equal(options.headers['X-Workspace-Request'],'1');calls++;return calls===1?{status:409,ok:false,text:async()=>'Other owned fixture requests are still active'}:{status:200,ok:true,text:async()=>JSON.stringify({reset:true,ready:true,epochs:1000,main_count:900,incoming_count:100})};};
  const result=await resetPreparation(meta,{timeoutMs:3000});assert.equal(result.attempts,2);assert.equal(result.included_in_headline,false);
});

test('owned preparation reset never retries changed authority or wrong counts',async t=>{
  const previous=globalThis.fetch;t.after(()=>{globalThis.fetch=previous;});let calls=0;
  const meta={fixture:'workflow-owned-v4',port:1234,epochs:1000,main_count:900,incoming_count:100};
  globalThis.fetch=async()=>{calls++;return {status:409,ok:false,text:async()=>'Main/source/annotation authority changed; refusing reset'};};
  await assert.rejects(resetPreparation(meta),/changed/);assert.equal(calls,1);
  globalThis.fetch=async()=>({status:200,ok:true,text:async()=>JSON.stringify({reset:true,ready:true,epochs:1000,main_count:899,incoming_count:100})});
  await assert.rejects(resetPreparation(meta),/did not attest/);
});


test('browser CLI defaults to ordinary-only and supports explicit profile boolean',()=>{
  const required=['--source-root','source','--server-json','server.json','--output','output'];
  const defaults=options(required);
  assert.equal(defaults.profile,false);
  assert.deepEqual(phasePlan(defaults),[{phase:'ordinary',samples:3}]);
  const disabled=options([...required,'--profile','false','--samples','2']);
  assert.deepEqual(phasePlan(disabled),[{phase:'ordinary',samples:2}]);
  assert.throws(()=>options([...required,'--profile','true']),/requires explicit --runtime development/);
  const enabled=options([...required,'--runtime','development','--profile','true','--samples','2']);
  assert.equal(enabled.profile,true);
  assert.deepEqual(phasePlan(enabled),[{phase:'ordinary',samples:2},{phase:'profile',samples:1}]);
  assert.throws(()=>options([...required,'--profile','yes']),/true or false/);
});

test('direct browser phase plan never enables profiling from an omitted or false setting',()=>{
  assert.deepEqual(phasePlan({samples:3}),[{phase:'ordinary',samples:3}]);
  assert.deepEqual(phasePlan({samples:3,profile:false,profile_samples:5}),[{phase:'ordinary',samples:3}]);
  assert.deepEqual(phasePlan({samples:3,profile:true,profile_samples:2}),[{phase:'ordinary',samples:3},{phase:'profile',samples:2}]);
  assert.throws(()=>phasePlan({samples:3,profile:true,profile_samples:0}),/positive/);
  assert.throws(()=>phasePlan({samples:3,profile:'enabled'}),/true or false/);
});


test('lightweight module timing is independently opt-in and adds no profiling phase',()=>{
  const required=['--source-root','source','--server-json','server.json','--output','output'];
  assert.equal(options(required).module_timing,false);
  assert.equal(options([...required,'--module-timing','false']).module_timing,false);
  const enabled=options([...required,'--module-timing','true']);
  assert.equal(enabled.module_timing,true);assert.equal(enabled.profile,false);
  assert.deepEqual(phasePlan(enabled),[{phase:'ordinary',samples:3}]);
  assert.equal(moduleTimingEnabled(),false);assert.equal(moduleTimingEnabled(true),true);
  assert.throws(()=>options([...required,'--module-timing','yes']),/true or false/);
});

test('observer sends lightweight timing header only when enabled and keeps action correlation',async t=>{
  const previous={window:globalThis.window,location:globalThis.location,CanvasRenderingContext2D:globalThis.CanvasRenderingContext2D};
  t.after(()=>{for(const [key,value] of Object.entries(previous)){if(value===undefined)delete globalThis[key];else globalThis[key]=value;}});
  for(const enabled of [false,true]){
    const calls=[];
    globalThis.CanvasRenderingContext2D=class {stroke(){}};
    globalThis.location={href:'http://127.0.0.1:1234/__workflow__'};
    globalThis.window={fetch:async(input,options={})=>{calls.push({input,headers:new Headers(options.headers)});return new Response('{}',{headers:{'X-Benchmark-Request-Id':'request'}});}};
    installObserver({phase:'ordinary',module_timing:enabled});
    assert.equal(window.__workflow.profile,false);
    window.__workflow.active={action_id:'ordinary-action',phase:'ordinary'};
    await (await window.fetch('/api/epochs')).json();
    assert.equal(calls[0].headers.get('X-Disco-Timing'),enabled?'1':null);
    assert.equal(calls[0].headers.get('X-Benchmark-Action'),'ordinary-action');
    assert.equal(calls[0].headers.get('X-Benchmark-Profile'),'0');
    window.__workflow.active=null;
    await (await window.fetch('/api/setup')).json();
    assert.equal(calls[1].headers.get('X-Disco-Timing'),enabled?'1':null);
    assert.equal(calls[1].headers.get('X-Benchmark-Action'),null);
    await window.fetch('/assets/example.js');
    assert.equal(calls[2].headers.get('X-Disco-Timing'),null);
  }
});

function combinedPrepared(t,{returning=false}={}){
  const fixture=prepared(t),{w,spec}=fixture;
  const saved=w.incomingSession.prepared;
  saved.root='/protocols/protocol/workbench/candidates/candidate';saved.actor='actor';
  Object.assign(saved.context,{publication_blocked:false,candidate_revision_uuid:'candidate',candidate_scope_revision:'scope',query_revision:'scope',expected_binding_version:2,
    generation:{metadata:'metadata',binding:'binding'},protocol:{definition:{protocol_uuid:'protocol',project_uuid:'project'},query_revision:'scope',expected_binding_version:2}});
  const bootstrap={contract_version:1,kind:'workbench_initial_page',root:saved.root,actor:'actor',protocol_uuid:'protocol',project_uuid:'project',candidate_revision_uuid:'candidate',
    request:{filters:{},offset:0,limit:60,include_cells:true},context:structuredClone(saved.context),
    page:{candidate_scope_revision:'scope',query_revision:'scope',expected_binding_version:2,generation:{metadata:'metadata',binding:'binding'},total:1,offset:0,limit:60,epochs:[{epoch_uuid:'a',cell_uuid:'cell'}],cells:[{cell_uuid:'cell',epochs:1}]}};
  w.requests.splice(1);
  Object.assign(w.requests[0],{start:0,end:1,request_id:'combined',method:returning?'GET':'POST',url:returning?'/api'+saved.root+'/context?include_initial_page=true':'/api/protocols/protocol/workbench/prepare?include_initial_page=true'});
  w.requests[0].result.bootstrap=bootstrap;
  if(returning){delete spec.prepared;delete spec.requestPath;spec.savedPrepared={candidate_revision_uuid:'candidate',candidate_scope_revision:'scope',queue_revision:'queue'};}
  return {...fixture,bootstrap};
}

for(const returning of [false,true])test(`combined ${returning?'return context':'prepare'} accepts the exact page after two visible observations without a fabricated request`,t=>{
  const {w,spec}=combinedPrepared(t,{returning});
  assert.equal(readiness(spec),false);assert.equal(readiness(spec),true);
  assert.equal(w.requests.length,1);assert.equal(w.completed.current.captured_requests.length,1);
  assert.match(w.completed.current.captured_requests[0].url,returning?/\/context\?/:/\/prepare\?/);
});

test('combined receipt replay keeps reuse operation and HTTP status assertions',t=>{
  const {w,spec}=combinedPrepared(t);Object.assign(spec,{expectedReused:true,expectedOperation:'operation',expectedCandidate:'candidate',expectedPrepareStatus:200});
  Object.assign(w.requests[0].result,{reused:true,operation_uuid:'operation'});
  assert.equal(readiness(spec),false);assert.equal(readiness(spec),true);
  assert.equal(w.completed.current.evidence.prepared.operation_uuid,'operation');
});

const bootstrapFaults={
  version:b=>{b.contract_version=2;},kind:b=>{b.kind='other';},root:b=>{b.root='/other';},
  candidate:b=>{b.candidate_revision_uuid='other';},project:b=>{b.project_uuid='other';},protocol:b=>{b.protocol_uuid='other';},actor:b=>{b.actor='other';},
  contextCount:b=>{b.context.counts.incoming_epochs=2;},blocked:b=>{b.context.publication_blocked=true;},
  contextCandidate:b=>{b.context.candidate_revision_uuid='other';},contextScope:b=>{b.context.candidate_scope_revision='other';},
  contextQuery:b=>{b.context.query_revision='other';},contextProtocol:b=>{b.context.protocol.definition.protocol_uuid='other';},
  contextBinding:b=>{b.context.expected_binding_version=3;},pageBinding:b=>{b.page.expected_binding_version=3;},
  pageScope:b=>{b.page.candidate_scope_revision='other';},pageQuery:b=>{b.page.query_revision='other';},
  pageGeneration:b=>{b.page.generation.metadata='other';},missingGeneration:b=>{delete b.context.generation;},
  offset:b=>{b.page.offset=1;},limit:b=>{b.page.limit=1;},total:b=>{b.page.total=2;},truncated:b=>{b.page.epochs=[];},
  wrongUuid:b=>{b.page.epochs[0].epoch_uuid='wrong';},unknownCell:b=>{b.page.epochs[0].cell_uuid='other';},
  missingCells:b=>{delete b.page.cells;},wrongCellCount:b=>{b.page.cells[0].epochs=2;},
  requestFilters:b=>{b.request.filters={cell_uuid:'other'};},requestOffset:b=>{b.request.offset=1;},requestCells:b=>{b.request.include_cells=false;},
};
for(const [name,mutate] of Object.entries(bootstrapFaults))test(`combined page refuses ${name}`,t=>{
  const {spec,bootstrap}=combinedPrepared(t,{returning:true});mutate(bootstrap);
  assert.equal(readiness(spec),false);assert.equal(readiness(spec),false);
});
for(const fault of ['prior-action','unrelated-endpoint','wrong-candidate-endpoint'])test(`combined page cannot borrow ${fault} evidence`,t=>{
  const {w,spec}=combinedPrepared(t,{returning:true});
  if(fault==='prior-action')w.requests[0].action_id='previous';
  else w.requests[0].url=fault==='unrelated-endpoint'?'/api/unrelated':'/api/protocols/protocol/workbench/candidates/other/context';
  assert.equal(readiness(spec),false);assert.equal(readiness(spec),false);
});
for(const fault of ['permuted','duplicate'])test(`combined first page refuses ${fault} UUIDs`,t=>{
  const {spec,bootstrap}=combinedPrepared(t,{returning:true});spec.preparedUuids=['a','b'];bootstrap.context.counts.incoming_epochs=2;bootstrap.page.total=2;bootstrap.page.cells[0].epochs=2;
  bootstrap.page.epochs=(fault==='permuted'?['b','a']:['a','a']).map(epoch_uuid=>({epoch_uuid,cell_uuid:'cell'}));
  assert.equal(readiness(spec),false);assert.equal(readiness(spec),false);
});
test('combined backend evidence cannot finish before incoming membership is rendered',t=>{
  const {spec}=combinedPrepared(t);const query=globalThis.document.querySelector;
  globalThis.document.querySelector=selector=>selector.includes('data-inspection-membership-ready')?null:query(selector);
  assert.equal(readiness(spec),false);assert.equal(readiness(spec),false);
});

for(const key of ['candidate_revision_uuid','candidate_scope_revision'])test(`combined context envelope refuses mismatched ${key}`,t=>{
  const {w,spec}=combinedPrepared(t,{returning:true});w.requests[0].result[key]='other';
  assert.equal(readiness(spec),false);assert.equal(readiness(spec),false);
});

function longTrace(t){
  const {w,spec}=trace(t);const root='/protocols/p/workbench/candidates/c';
  Object.assign(spec,{traceRoot:root,traceRevision:'revision'});
  Object.assign(spec.trace,{start:0,count:300000,values_first:0,values_last:299999,ramp:true,source_sha256:'source'});
  w.requests=Array.from({length:3},(_,i)=>({action_id:'current',status:200,end:10+i,url:'/api'+root+'/epochs/requested/trace?candidate_scope_revision=revision',result:{epoch_uuid:'requested',stream_uuid:'response',start:i*100000,count:100000,sample_rate:10,units:'pA',source_sha256:'source',total_samples:300000,decimated:false,values:Array.from({length:100000},(_,n)=>i*100000+n)}}));
  w.draws=[{at:13,action_id:'current',stream_uuid:'response'}];return {w,spec};
}
test('frozen 300k trace requires every exact consecutive chunk before final drawing',t=>{
 const {w,spec}=longTrace(t),last=w.requests.pop();
 assert.equal(readiness(spec),false);w.requests.push(last);
 assert.equal(readiness(spec),false);assert.equal(readiness(spec),true);
 assert.equal(w.completed.current.evidence.trace.values_count,300000);
 assert.equal(w.completed.current.evidence.trace.chunks,3);
 assert.equal(w.completed.current.evidence.trace.candidate_scope_revision,'revision');
});
for(const defect of ['scope','gap','overlap','source','interior sample','draw'])test('long trace rejects '+defect,t=>{
 const {w,spec}=longTrace(t),r=w.requests[1];
 if(defect==='scope')r.url=r.url.replace('revision=revision','revision=stale');
 if(defect==='gap')r.result.start++;
 if(defect==='overlap')r.result.start--;
 if(defect==='source')r.result.source_sha256='wrong';
 if(defect==='interior sample')r.result.values[123]=0;
 if(defect==='draw'){w.draws[0].at=11;assert.equal(readiness(spec),false);}
 else assert.throws(()=>readiness(spec),/mismatch|Incorrect/);
});

test('300k frozen batch validates envelope and all windows before one-request drawing',t=>{
 const {w,spec}=longTrace(t),windows=w.requests.map(r=>r.result),r=w.requests[0];
 r.result={...windows[0],values:undefined,count:300000,candidate_scope_revision:'revision',windows};r.end=12;w.requests=[r];
 assert.equal(readiness(spec),false);assert.equal(readiness(spec),true);
 assert.equal(w.completed.current.evidence.trace.requests,1);assert.equal(w.completed.current.evidence.trace.chunks,3);
});
for(const defect of ['scope','header','missing'])test('long batch refuses '+defect,t=>{
 const {w,spec}=longTrace(t),windows=w.requests.map(r=>({...r.result})),r=w.requests[0];
 r.result={...windows[0],values:undefined,count:300000,candidate_scope_revision:'revision',windows};w.requests=[r];
 if(defect==='scope')r.result.candidate_scope_revision='stale';
 if(defect==='header')windows[1].source_sha256='wrong';
 if(defect==='missing')windows.pop();
 assert.throws(()=>readiness(spec),/batch .*mismatch/);
});

// Wire fixtures are constructed independently of product codecs.
function binaryFixture(){
 const base={epoch_uuid:'epoch',stream_uuid:'response',source_sha256:'a'.repeat(64),sample_rate:10,units:'pA',total_samples:3,decimated:false};
 return {header:{...base,start:0,count:3,candidate_scope_revision:'revision',windows:[{...base,start:0,count:2,byte_offset:0,byte_length:16},{...base,start:2,count:1,byte_offset:16,byte_length:8}]},values:[-0,Math.PI,Number.MIN_VALUE]};
}
function wire(header,values){
 const text=new TextEncoder().encode(JSON.stringify(header)),offset=Math.ceil((8+text.length)/8)*8,buffer=new ArrayBuffer(offset+values.length*8),view=new DataView(buffer);
 new Uint8Array(buffer).set([68,84,70,49]);view.setUint32(4,text.length,true);new Uint8Array(buffer).set(text,8);values.forEach((value,i)=>view.setFloat64(offset+i*8,value,true));return buffer;
}
test('independent binary oracle preserves exact finite doubles and signed zero',t=>{
 setup(t);installBinaryTraceOracle();const {header,values}=binaryFixture(),result=window.__workflowDecodeBinaryTrace(wire(header,values));
 assert(result.windows[0].values instanceof Float64Array);assert(Object.is(result.windows[0].values[0],-0));assert.equal(result.windows[0].values[1],Math.PI);assert.equal(result.windows[1].values[0],Number.MIN_VALUE);
});
for(const defect of ['magic','length','padding','trailing','offset','missing','source','count','nan'])test('independent binary oracle refuses '+defect,t=>{
 setup(t);installBinaryTraceOracle();const {header,values}=binaryFixture();
 if(defect==='offset')header.windows[1].byte_offset=8;
 if(defect==='missing')header.windows.pop();
 if(defect==='source')header.windows[1].source_sha256='b'.repeat(64);
 if(defect==='count')header.count=1000001;
 if(defect==='nan')values[1]=NaN;
 let buffer=wire(header,values),view=new DataView(buffer);
 if(defect==='magic')view.setUint8(0,0);
 if(defect==='length')view.setUint32(4,65537,true);
 if(defect==='padding'){const at=8+view.getUint32(4,true);assert(at%8);view.setUint8(at,1);}
 if(defect==='trailing'){const extra=new Uint8Array(buffer.byteLength+8);extra.set(new Uint8Array(buffer));buffer=extra.buffer;}
 assert.throws(()=>window.__workflowDecodeBinaryTrace(buffer),/Invalid binary/);
});

test('million-sample gate admits exactly two bounded binary batches only after every sample and final draw',t=>{
 const {w,spec}=longTrace(t);installBinaryTraceOracle();
 Object.assign(spec.trace,{count:1000000,values_last:999999,source_sha256:'a'.repeat(64)});
 const root=spec.traceRoot;w.requests=[];
 for(let batch=0;batch<2;batch++){
  const base={epoch_uuid:'requested',stream_uuid:'response',source_sha256:'a'.repeat(64),sample_rate:10,units:'pA',total_samples:1000000,decimated:false};
  const header={...base,start:batch*500000,count:500000,candidate_scope_revision:'revision',windows:Array.from({length:5},(_,i)=>({...base,start:batch*500000+i*100000,count:100000,byte_offset:i*800000,byte_length:800000}))};
  w.requests.push({action_id:'current',status:200,end:10+batch,url:'/api'+root+'/epochs/requested/trace?candidate_scope_revision=revision',content_type:'application/vnd.disco.trace-f64le.v1',binary:wire(header,Array.from({length:500000},(_,i)=>batch*500000+i))});
 }
 const second=w.requests.pop();assert.equal(readiness(spec),false);w.requests.push(second);
 w.draws=[{at:12,action_id:'current',stream_uuid:'response'}];
 assert.equal(readiness(spec),false);assert.equal(readiness(spec),true);
 const result=w.completed.current.evidence.trace;assert.equal(result.values_count,1000000);assert.equal(result.chunks,10);assert.equal(result.requests,2);
});

function millionBinaryBatch(total=1000000){
 const base={epoch_uuid:'requested',stream_uuid:'response',source_sha256:'a'.repeat(64),sample_rate:10,units:'pA',total_samples:total,decimated:false};
 const header={...base,start:0,count:total,candidate_scope_revision:'revision',windows:Array.from({length:Math.ceil(total/100000)},(_,i)=>({...base,start:i*100000,count:Math.min(100000,total-i*100000),byte_offset:i*800000,byte_length:Math.min(100000,total-i*100000)*8}))};
 return {header,values:Float64Array.from({length:total},(_,i)=>i)};
}
test('million-sample gate admits one bounded ten-window binary response only after every sample and final draw',t=>{
 const {w,spec}=longTrace(t);installBinaryTraceOracle();
 Object.assign(spec.trace,{count:1000000,values_last:999999,source_sha256:'a'.repeat(64)});
 const {header,values}=millionBinaryBatch();
 w.requests=[{action_id:'current',status:200,end:10,url:'/api'+spec.traceRoot+'/epochs/requested/trace?candidate_scope_revision=revision',content_type:'application/vnd.disco.trace-f64le.v1',binary:wire(header,values)}];
 w.draws=[];assert.equal(readiness(spec),false);
 w.draws=[{at:12,action_id:'current',stream_uuid:'response'}];
 assert.equal(readiness(spec),false);assert.equal(readiness(spec),true);
 const result=w.completed.current.evidence.trace;assert.equal(result.values_count,1000000);assert.equal(result.chunks,10);assert.equal(result.requests,1);
});
test('single million-sample binary gate rejects an incorrect interior sample',t=>{
 const {w,spec}=longTrace(t);installBinaryTraceOracle();
 Object.assign(spec.trace,{count:1000000,values_last:999999,source_sha256:'a'.repeat(64)});
 const {header,values}=millionBinaryBatch();values[500001]=-123;
 w.requests=[{action_id:'current',status:200,end:10,url:'/api'+spec.traceRoot+'/epochs/requested/trace?candidate_scope_revision=revision',content_type:'application/vnd.disco.trace-f64le.v1',binary:wire(header,values)}];
 assert.throws(()=>readiness(spec),/Incorrect waveform sample/);
});
test('independent binary oracle refuses a complete response exceeding one million samples',t=>{
 setup(t);installBinaryTraceOracle();const {header,values}=millionBinaryBatch(1000001);
 assert.throws(()=>window.__workflowDecodeBinaryTrace(wire(header,values)),/Invalid binary/);
});
test('independent binary oracle refuses more than ten windows even below the sample limit',t=>{
 setup(t);installBinaryTraceOracle();const {header}=millionBinaryBatch(11),base=header.windows[0];
 header.windows=Array.from({length:11},(_,i)=>({...base,start:i,count:1,byte_offset:i*8,byte_length:8}));
 assert.throws(()=>window.__workflowDecodeBinaryTrace(wire(header,Float64Array.from({length:11},(_,i)=>i))),/Invalid binary/);
});

// Deterministic browser frame/clock model: each step executes only the RAFs
// queued before that frame. Driver retrieval can be delayed independently.
function actionClock(t,selectors){
  const w=setup(t,selectors);w.active=null;w.completed={};window.__workflowReadiness=readiness;
  const keys=['performance','requestAnimationFrame','cancelAnimationFrame','setTimeout','clearTimeout'];
  const previous=Object.fromEntries(keys.map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
  let now=100,id=0;const frames=new Map(),timers=new Map();
  Object.defineProperty(globalThis,'performance',{configurable:true,value:{now:()=>now}});
  globalThis.requestAnimationFrame=fn=>{frames.set(++id,fn);return id;};
  globalThis.cancelAnimationFrame=id=>frames.delete(id);
  globalThis.setTimeout=(fn,delay)=>{timers.set(++id,{fn,at:now+delay});return id;};
  globalThis.clearTimeout=id=>timers.delete(id);
  t.after(()=>{for(const k of keys){if(previous[k])Object.defineProperty(globalThis,k,previous[k]);else delete globalThis[k];}});
  return {w,frames,timers,async arm(el,args){const pending=armAction(el,args);this.frame();await pending;},advance(ms){now+=ms;for(const [id,v] of [...timers])if(v.at<=now){timers.delete(id);v.fn();}},frame(){now+=16;const batch=[...frames.values()];frames.clear();for(const fn of batch)fn(now);}};
}
const armData=spec=>({action_id:'owned',phase:'ordinary',spec,timeoutMs:1000});

test('prearmed oracle completes on two distinct RAFs before a delayed driver returns',async t=>{
  const selectors={'.epochs':[]},clock=actionClock(t,selectors),{w}=clock;
  const el={isConnected:true,disabled:false,click(){
    assert.equal(clock.frames.size,1,'observer is scheduled before click');
    assert.ok(w.active.observer_armed_at<=w.active.intent);
    selectors['.epochs']=[element('',{'data-epoch-uuid':'a'})];
  }};
  await clock.arm(el,armData({selector:'.epochs',uuids:['a']}));
  assert.equal(w.active.frames,0,'no synchronous readiness observation');
  clock.frame();assert.equal(w.active.frames,1);assert.equal(w.completed.owned,undefined);
  clock.frame();assert.equal(w.active,null);assert.equal(w.completed.owned.observer_raf_count,2);
  const ready=w.completed.owned.ready;clock.advance(160);
  assert.equal(observationFinished('owned'),true);
  const result=snapshotAction('owned');
  assert.equal(result.total_ms,32);assert.equal(result.observer.driver_retrieval_lag_ms,160);
  assert.equal(result.observer.first_correct_ms,16);assert.equal(w.completed.owned.ready,ready);
  assert.deepEqual(result.correctness.uuids,['a']);assert.equal(clock.frames.size,0);assert.equal(clock.timers.size,0);
});

test('a correct one-frame flash cannot complete and a pending frame resets the streak',async t=>{
  const selectors={'.epochs':[element('',{'data-epoch-uuid':'a'})]},clock=actionClock(t,selectors);
  await clock.arm({isConnected:true,click(){}},armData({selector:'.epochs',uuids:['a']}));
  clock.frame();selectors['.epochs']=[];clock.frame();
  assert.equal(clock.w.completed.owned,undefined);assert.equal(clock.w.active.frames,0);
  selectors['.epochs']=[element('',{'data-epoch-uuid':'a'})];clock.frame();
  assert.equal(clock.w.completed.owned,undefined);clock.frame();
  assert.equal(clock.w.completed.owned.ready-clock.w.completed.owned.intent,64);
});

test('prearmed checks preserve exact membership order and current-action response freshness',async t=>{
  const selectors={'.epochs':[element('',{'data-epoch-uuid':'b'}),element('',{'data-epoch-uuid':'a'})]},clock=actionClock(t,selectors);
  clock.w.requests.push({action_id:'old',url:'/api/query',result:{count:2}});
  await clock.arm({isConnected:true,click(){}},armData({selector:'.epochs',uuids:['a','b'],requestPath:'/query',expectedCount:2}));
  clock.frame();clock.frame();assert.equal(clock.w.active.frames,0);
  selectors['.epochs'].reverse();clock.frame();assert.equal(clock.w.active.frames,0,'old response cannot satisfy current action');
  clock.w.requests.push({action_id:'owned',request_id:'fresh',url:'/api/query',status:200,start:100,end:148,result:{count:2}});
  clock.frame();assert.equal(clock.w.completed.owned,undefined);clock.frame();
  const result=snapshotAction('owned');assertFinalizedRequests(result);
  assert.deepEqual(result.correctness.uuids,['a','b']);assert.deepEqual(result.correctness.response,{count:2});
  assert.equal(result.requests.length,1);assert.equal(result.requests[0].request_id,'fresh');
});

test('prearmed oracle failures propagate and cancel polling',async t=>{
  const clock=actionClock(t,{button:[element('Ready')]});
  clock.w.requests.push({action_id:'owned',url:'/api/query',status:500,error:'failed'});
  await clock.arm({isConnected:true,click(){}},armData({selector:'button'}));clock.frame();
  assert.throws(()=>observationFinished('owned'),/Action API request failed/);
  assert.equal(clock.frames.size,0);assert.equal(clock.timers.size,0);assert.equal(clock.w.completed.owned,undefined);
});

test('prearmed readiness has a page-owned timeout even without another driver call',async t=>{
  const clock=actionClock(t,{});
  await clock.arm({isConnected:true,click(){}},armData({selector:'button'}));
  clock.advance(1001);assert.throws(()=>observationFinished('owned'),/readiness timed out/);
  assert.equal(clock.frames.size,0);assert.equal(clock.timers.size,0);
});

test('prearmed readiness refuses changed action ownership',async t=>{
  const clock=actionClock(t,{button:[element('Ready')]});
  await clock.arm({isConnected:true,click(){}},armData({selector:'button'}));
  clock.w.active={action_id:'replacement',frames:0};clock.frame();
  assert.throws(()=>observationFinished('owned'),/ownership changed/);assert.equal(clock.w.active.action_id,'replacement');
});

test('RAF dispatch reserves ownership, excludes scheduling wait, and includes synchronous click work',async t=>{
 const clock=actionClock(t,{button:[element('Ready')]}), args=armData({selector:'button'});let clicks=0;
 const pending=armAction({isConnected:true,click(){clicks++;clock.advance(40);}},args);
 assert.equal(clicks,0);assert.equal(clock.w.active,null);
 await assert.rejects(armAction({isConnected:true,click(){}},args),/active or pending/);
 clock.advance(20);clock.frame();await pending;
 assert.equal(clicks,1);assert.equal(clock.w.active.dispatch_wait_ms,36);
 clock.frame();clock.frame();const row=snapshotAction('owned');
 assert.equal(row.total_ms,72);assert.equal(row.observer.dispatch_protocol,'raf-aligned-click-v1');
});

test('dispatch timestamp cannot earn readiness credit',async t=>{
 const clock=actionClock(t,{button:[element('Ready')]});
 await clock.arm({isConnected:true,click(){}},armData({selector:'button'}));
 const callback=[...clock.frames.values()][0];clock.frames.clear();
 callback(clock.w.active.dispatch_frame_timestamp);
 assert.equal(clock.w.active.frames,0);assert.equal(clock.w.active.observer_raf_count,0);
 clock.frame();assert.equal(clock.w.completed.owned,undefined);clock.frame();
 assert.equal(clock.w.completed.owned.observer_raf_count,2);
});

test('disabled dispatch waits within a bounded reservation and rechecks detached targets',async t=>{
 const clock=actionClock(t,{});let clicks=0;const el={isConnected:true,disabled:true,click(){clicks++;}};
 const pending=armAction(el,armData({selector:'button'}));clock.frame();
 assert.equal(clicks,0);assert.ok(clock.w.pending_action);
 el.isConnected=false;clock.frame();await assert.rejects(pending,/detached/);
 assert.equal(clock.frames.size,0);assert.equal(clock.timers.size,0);assert.equal(clock.w.pending_action,undefined);
});

test('stalled predispatch expires without clicking or leaving timers',async t=>{
 const clock=actionClock(t,{});let clicks=0;
 const pending=armAction({isConnected:true,click(){clicks++;}},armData({selector:'button'}));
 clock.advance(15000);await assert.rejects(pending,/dispatch timed out/);
 assert.equal(clicks,0);assert.equal(clock.frames.size,0);assert.equal(clock.timers.size,0);assert.equal(clock.w.pending_action,undefined);
});

test('predispatch ownership replacement fails without erasing the replacement',async t=>{
 const clock=actionClock(t,{});const pending=armAction({isConnected:true,click(){assert.fail('must not click');}},armData({selector:'button'}));
 const replacement={action_id:'replacement'};clock.w.pending_action=replacement;
 clock.frame();await assert.rejects(pending,/ownership changed/);assert.equal(clock.w.pending_action,replacement);
});

// Full-App decoupling suite readiness: exact pressed state, exact endpoint
// completion, focused row identity, cancellations and path evidence.
test('app toggle needs exact pressed state and completed exact endpoint',t=>{
  const label='Include epoch 2 in protocol exports';
  const attributes={'aria-label':label,'aria-pressed':'true'},toggle=element('',attributes);
  const w=setup(t,{button:[toggle]});
  const spec={selector:'button',pressed:{label,value:false},requestDone:{method:'POST',path:'/curation'}};
  assert.equal(readiness(spec),false);
  attributes['aria-pressed']='false';
  w.requests.push({action_id:'current',method:'POST',url:'/api/protocols/p/curation/read',status:200,end:1});
  assert.equal(readiness(spec),false,'the batch read is not the write');
  w.requests.push({action_id:'current',method:'POST',url:'/api/protocols/p/curation',status:200,end:2});
  assert.equal(readiness(spec),false);
  assert.equal(readiness(spec),true);
  assert.deepEqual(w.completed.current.evidence.request_done,{method:'POST',path:'/curation',status:200});
});

test('app step requires the focused row label and no loading epoch',t=>{
  const attributes={'aria-label':'Inspect epoch 2','aria-current':'true'},row=element('',attributes);
  const selectors={'.epoch-navigation span':[element('Epoch 3 of 1,900 matching epochs')],'[aria-current="true"]':[row]};
  setup(t,selectors);
  const spec={selector:'.epoch-navigation span',text:'Epoch 3 of 1,900 matching epochs',focusedLabel:'Inspect epoch 3'};
  assert.equal(readiness(spec),false);
  attributes['aria-label']='Inspect epoch 3';
  assert.equal(readiness(spec),false);
  assert.equal(readiness(spec),true);
});

test('app cancellations are tolerated only when allowed; other failures still fail',t=>{
  const w=setup(t,{button:[element('Undo')]});
  w.requests.push({action_id:'current',method:'GET',url:'/api/overview',error:'AbortError: signal is aborted'});
  assert.throws(()=>readiness({selector:'button',text:'Undo'}),/Action API request failed/);
  assert.equal(readiness({selector:'button',text:'Undo',allowAborted:true}),false);
  assert.equal(readiness({selector:'button',text:'Undo',allowAborted:true}),true);
  w.active={action_id:'current',intent:0,frames:0};
  w.requests.push({action_id:'current',method:'GET',url:'/api/p/epochs',status:200,error:'AbortError: signal is aborted'});
  assert.equal(readiness({selector:'button',text:'Undo',allowAborted:true}),false,'body-consumption cancellation is still a cancellation');
  w.active={action_id:'current',intent:0,frames:0};
  w.requests.push({action_id:'current',method:'GET',url:'/api/overview',status:500,end:3});
  assert.throws(()=>readiness({selector:'button',text:'Undo',allowAborted:true}),/Action API request failed/);
});

test('focus return records whether the open path was kept without gating on it',t=>{
  const terminals=[element('',{'data-epoch-uuid':'a'}),element('',{'data-epoch-uuid':'b'})];
  const w=setup(t,{'.tp-column .tp-branch':[element('Cell 1')],'.tp-terminal [data-epoch-uuid]':terminals});
  const spec={selector:'.tp-column .tp-branch',settledPath:{selector:'.tp-terminal [data-epoch-uuid]',uuids:['x','y']}};
  assert.equal(readiness(spec),false);
  assert.equal(readiness(spec),true);
  assert.equal(w.completed.current.evidence.path_kept,false);
});

test('suite option accepts only core and app',()=>{
  assert.equal(options(['--source-root','s','--server-json','j','--output','o']).suite,'core');
  assert.equal(options(['--source-root','s','--server-json','j','--output','o','--suite','app']).suite,'app');
  assert.throws(()=>options(['--source-root','s','--server-json','j','--output','o','--suite','full']),/suite/);
});


function install(t,requests=[]){
 const old=globalThis.window;globalThis.window={__workflow:{requests}};
 t.after(()=>{if(old===undefined)delete globalThis.window;else globalThis.window=old;});return requests;
}
const payload=(status='pending')=>({request_id:'job',status,generation:{metadata:'m',source:'s',publication:3},summary_fields:['cell'],...(status==='ready'?{result:{matched_count:3,summaries:{cell:{present_count:3,missing_count:0}}}}:{})});
function fixture(){return [
 {url:'/api/explore/run',method:'POST',action_id:'run',start:10,end:12,status:200,result:{matched_count:3}},
 {url:'/api/explore/summaries',method:'POST',action_id:'run',start:13,end:14,status:202,result:payload()},
 {url:'/api/explore/summaries/job',method:'GET',after_action_id:'run',start:16,end:17,status:200,result:payload('ready')},
 ];}
const spec={startIndex:0,expectedCount:3,actionId:'run'};

test('editor mode waits for enabled explicit Run and preserves legacy summary ownership',t=>{
 const old=globalThis.document;const button={textContent:'View matching epochs',disabled:true};
 const dialog={open:true,querySelectorAll:()=>[button],querySelector:()=>null};
 globalThis.document={querySelector:()=>dialog};t.after(()=>{if(old===undefined)delete globalThis.document;else globalThis.document=old;});
 assert.equal(predicateEditorMode(),false);button.disabled=false;assert.equal(predicateEditorMode(),'after-query');
 dialog.querySelector=()=>({});assert.equal(predicateEditorMode(),'legacy-before-query');dialog.open=false;assert.equal(predicateEditorMode(),false);
});
test('one consumed after-query job proves exact count fields and generation',t=>{
 install(t,fixture());assert.deepEqual(predicateSummaryReady(spec),{request_id:'job',generation:payload().generation,summary_fields:['cell'],matched_count:3,status:'ready',ownership:'after-query'});
});
test('pending and foreign jobs cannot substitute for ready current results',t=>{
 const rows=install(t,fixture());rows[2].result=payload();assert.equal(predicateSummaryReady(spec),false);
 rows[2].url='/api/explore/summaries/foreign';rows[2].result=payload('ready');assert.equal(predicateSummaryReady(spec),false);
 rows.splice(0,rows.length);assert.equal(predicateSummaryReady(spec),false);
});
test('legacy ready summaries remain checked without requiring nonexistent after-query job',t=>{
 const rows=install(t,fixture().slice(1));rows[0].action_id=null;rows[0].start=2;rows[0].end=3;
 assert.equal(predicateSummaryReady({...spec,actionId:null}).ownership,'legacy-before-query');
});
test('summary oracle refuses stale generation wrong counts missing fields and failed jobs',t=>{
 const rows=install(t,fixture());
 for(const change of [r=>r.generation.source='other',r=>r.request_id='other',r=>r.result.matched_count=2,r=>r.summary_fields=['other'],r=>r.result.summaries={},r=>r.status='stale',r=>r.status='failed',r=>r.status='cancelled']){
  rows[2].result=payload('ready');change(rows[2].result);assert.throws(()=>predicateSummaryReady(spec));
 }
});
test('after-query oracle rejects duplicate jobs pre-run summaries and another action',t=>{
 const rows=install(t,fixture());rows.push({...rows[1]});assert.throws(()=>predicateSummaryReady(spec),/more than one/);rows.pop();
 rows[1].start=11;assert.throws(()=>predicateSummaryReady(spec),/completed query/);rows[1].start=13;
 rows[1].action_id='foreign';assert.throws(()=>predicateSummaryReady(spec),/completed query/);
});
test('summary proof cannot borrow an earlier editor visit or a failed HTTP response',t=>{
 const rows=install(t,fixture());assert.equal(predicateSummaryReady({...spec,startIndex:3}),false);
 rows[2].status=409;assert.throws(()=>predicateSummaryReady(spec),/poll failed/);rows[2].status=200;
 rows[1].status=503;assert.throws(()=>predicateSummaryReady(spec),/submission failed/);
});


test('observer completes bodyless replies at headers and waits for ordinary JSON consumption',async t=>{
  const previous={window:globalThis.window,location:globalThis.location,CanvasRenderingContext2D:globalThis.CanvasRenderingContext2D};
  t.after(()=>{for(const [key,value] of Object.entries(previous)){if(value===undefined)delete globalThis[key];else globalThis[key]=value;}});
  globalThis.CanvasRenderingContext2D=class {stroke(){}};
  globalThis.location={href:'http://127.0.0.1:1234/__workflow__'};
  for(const [method,status] of [['GET',204],['GET',205],['GET',304],['HEAD',200],['GET',200]]){
    globalThis.window={fetch:async()=>new Response(status===200&&method!=='HEAD'?'{}':null,{status})};
    installObserver();
    const response=await window.fetch('/api/overview',{method}), row=window.__workflow.requests[0];
    if(method==='GET'&&status===200){assert.equal(row.end,undefined);await response.json();assert.ok(row.end>=row.headers);}
    else {assert.equal(row.end,row.headers);assert.equal(row.decode_start,undefined);assert.equal(row.error,undefined);}
  }
});

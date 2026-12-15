'use strict';
// Inert Task05 scenario support. Only the existing acceptance runner may launch.
const assert=require('node:assert/strict');
const {isDeepStrictEqual}=require('node:util');
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {showProjectSidebar}=require('./renderer-target.cjs');

const SCENARIO='live-complete-selection-frozen-browse-v1';
const AUTHORITY=['ordinary-ui-pinned-selection-frozen-browse'];
const SOURCE='desktop/e2e/organization-source-boundary.cjs';
const SECOND_NAMESPACE='db649560-152a-5fa9-9975-1046efab2e73';
const FIRST_NAMESPACE='7d0b2031-230f-4d74-9ee2-2064df325fdc';
const PROTOCOL='org.disco.synthetic.OrganizationAcceptance';
const STEPS=['preflight','clone','launch','project','import','pin-main','live-selection',
  'second-import','unchanged-main','frozen-browse','main-return','frozen-return','first-quit',
  'boundary-reopen','final-quit','immutability'];
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const sorted=values=>[...values].sort();
const ids=oracle=>oracle.epochs.map(row=>row.uuid);
const uuid=value=>assert.match(value||'',/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const text=value=>assert.ok(typeof value==='string'&&value.length>0,'Missing authority string');

function decodeTrace(bytes) {
  assert.ok(Buffer.isBuffer(bytes)&&bytes.length>=8&&bytes.length<=8+65536+7+256*8,'Bounded fixture trace required');
  assert.equal(bytes.subarray(0,4).toString('ascii'),'DTF1');
  const length=bytes.readUInt32LE(4),start=Math.ceil((8+length)/8)*8;
  assert.ok(length>0&&length<=65536&&start+256*8===bytes.length,'Exact trace framing differs');
  assert.ok(bytes.subarray(8+length,start).every(value=>value===0),'Trace padding differs');
  const header=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(8,8+length)));
  assert.equal(header.start,0);assert.equal(header.count,256);assert.equal(header.total_samples,256);
  assert.equal(header.values,undefined);assert.equal(header.windows.length,1);
  const window=header.windows[0];assert.equal(window.start,0);assert.equal(window.count,256);
  assert.equal(window.byte_offset,0);assert.equal(window.byte_length,2048);assert.equal(window.values,undefined);
  for(const key of ['epoch_uuid','stream_uuid','source_sha256','sample_rate','units','total_samples','decimated','read_context'])
    assert.deepEqual(window[key],header[key],'Binary window identity differs');
  const values=Array.from({length:256},(_,index)=>bytes.readDoubleLE(start+index*8));
  assert.ok(values.every(Number.isFinite),'Nonfinite trace value');return {...header,values};
}

function exactMembership(actual,expected,label) {
  assert.ok(Array.isArray(actual),label+' must be an array');
  assert.equal(new Set(actual).size,actual.length,label+' contains duplicates');
  assert.deepEqual(sorted(actual),sorted(expected),label+' membership differs');
}
function gateFields(gate) {
  assert.equal(gate.version,5);assert.equal(gate.scenario,SCENARIO);
  assert.deepEqual(gate.control_authority,AUTHORITY);
  const second=gate.second_fixture;
  assert.deepEqual(Object.keys(second||{}).sort(),['directory','fixture_receipt_sha256','h5_sha256','namespace','oracle_sha256'].sort());
  assert.ok(path.isAbsolute(second.directory)&&path.resolve(second.directory)===second.directory);
  assert.equal(second.namespace,SECOND_NAMESPACE);
  for(const key of ['fixture_receipt_sha256','h5_sha256','oracle_sha256'])assert.match(second[key]||'',/^[0-9a-f]{64}$/);
}
function validateFixturePair(first,second) {
  assert.equal(first.namespace,FIRST_NAMESPACE);assert.equal(second.namespace,SECOND_NAMESPACE);
  for(const oracle of [first,second]) {
    assert.equal(oracle.format,'disco-organization-oracle');assert.equal(oracle.version,1);
    assert.equal(oracle.protocol,PROTOCOL);assert.equal(oracle.epochs.length,63);assert.equal(oracle.cells.length,2);
    assert.equal(oracle.sample_count,256);assert.equal(oracle.sample_rate,10000);assert.equal(oracle.units,'pA');
    assert.equal(oracle.formula,'global_epoch_ordinal + sample_index / 256');
    for(const [ordinal,row] of oracle.epochs.entries()) {
      assert.equal(row.ordinal,ordinal);
      for(const key of ['uuid','stream_uuid','cell_uuid','group_uuid','block_uuid'])uuid(row[key]);
    }
    exactMembership(ids(oracle),oracle.cells.flatMap(row=>row.epoch_ids),'Oracle cell coverage');
  }
  const identities=oracle=>[oracle.experiment_uuid,oracle.animal_uuid,oracle.preparation_uuid,
    ...oracle.cells.flatMap(row=>[row.uuid,row.group_uuid,row.block_uuid]),
    ...oracle.epochs.flatMap(row=>[row.uuid,row.stream_uuid])];
  const left=identities(first),right=identities(second);
  for(const collection of [left,right]) {
    collection.forEach(uuid);assert.equal(new Set(collection).size,collection.length,'Fixture identity collision');
  }
  assert.ok(!right.some(id=>left.includes(id)),'Fixtures must have disjoint scientific identities');
}
function completeSelection(pages,oracle,binding,revision) {
  assert.equal(pages.length,2,'Both complete-selection pages required');
  const rows=[...pages].sort((a,b)=>a.value.offset-b.value.offset),membership=[];
  let selection;
  for(const [index,row] of rows.entries()) {
    assert.equal(row.status,200);assert.equal(row.method,'GET');
    const query=new URL(row.url).searchParams,value=row.value;
    assert.equal(query.get('selection_receipt'),'true');assert.equal(query.get('limit'),'60');
    assert.equal(query.get('offset'),String(index*60));assert.equal(query.has('cell_uuid'),false);
    assert.equal(value.total,63);assert.equal(value.offset,index*60);
    assert.equal(value.epochs.length,index?3:60);assert.equal(value.expected_binding_version,binding);
    assert.equal(value.query_revision,revision);text(value.selection_revision);
    if(selection!==undefined)assert.equal(value.selection_revision,selection);
    selection=value.selection_revision;membership.push(...value.epochs.map(epoch=>epoch.epoch_uuid));
  }
  exactMembership(membership,ids(oracle),'Complete selection');
  return {epoch_ids:membership,selection_revision:selection,query_revision:revision,binding_version:binding,
    request_ids:rows.map(row=>row.request_id)};
}
function selectedWitness(pages,oracle,defocused) {
  assert.equal(pages.length,3,'Two cell-A pages and the cell-B page required');
  const expected=[oracle.cells[0].epoch_ids.slice(0,60),oracle.cells[0].epoch_ids.slice(60),oracle.cells[1].epoch_ids];
  const observed=[];
  pages.forEach((rows,index)=>{
    exactMembership(rows.map(row=>row.uuid),expected[index],'Visible selection page');
    assert.ok(rows.every(row=>row.selected&&row.aria_selected&&!row.disabled),'Every visible oracle row must be selected and ready');
    observed.push(...rows.map(row=>row.uuid));
  });
  exactMembership(observed,ids(oracle),'Visible selected UUID union');
  // Hierarchy styling also marks the focused row. It must remain selected
  // after ordinary navigation moves focus elsewhere without changing targets.
  assert.equal(defocused?.uuid,oracle.epochs[60].uuid);
  assert.equal(defocused.focused_epoch_uuid,oracle.epochs[61].uuid);
  assert.ok(defocused.selected&&defocused.aria_selected&&!defocused.disabled,'Former focus is not bulk-selected');
  return observed;
}
function traceWitness(record,detail,oracle,source,context=null) {
  const ordinal=60,epoch=oracle.epochs[ordinal],value=record.value,url=new URL(record.url);
  assert.equal(record.status,200);assert.equal(record.method,'GET');
  assert.equal(detail.epoch_uuid,epoch.uuid);assert.equal(detail.source_reference.sha256,source);
  assert.ok(detail.streams.some(row=>row.uuid===epoch.stream_uuid&&row.kind==='responses'),'Observed epoch must own the expected response');
  assert.equal(value.epoch_uuid,epoch.uuid);assert.equal(value.stream_uuid,epoch.stream_uuid);
  assert.equal(value.source_sha256,source,'Trace bytes belong to a different recording');
  assert.equal(url.searchParams.get('stream_uuid'),epoch.stream_uuid);
  assert.equal(value.sample_rate,10000);assert.equal(value.units,'pA');assert.equal(value.decimated,false);
  assert.equal(value.start,0);assert.equal(value.count,256);
  assert.deepEqual(value.values,Array.from({length:256},(_,index)=>ordinal+index/256));
  if(context?.kind==='prepared_display') {
    assert.equal(url.pathname,`/api/trace-views/${context.token}/epochs/${epoch.uuid}/trace`);
    assert.deepEqual(value.read_context,context);
  } else if(context) {
    assert.equal(url.pathname,'/api'+context.root+`/epochs/${epoch.uuid}/trace`);
    assert.equal(url.searchParams.get('candidate_scope_revision'),context.candidate_scope_revision);
  } else assert.equal(url.pathname,`/api/epochs/${epoch.uuid}/trace`);
  return {epoch_uuid:epoch.uuid,stream_uuid:epoch.stream_uuid,source_sha256:source,
    request_id:record.request_id,session_id:record.session_id,response_sha256:record.sha256,samples:256,analytic_exact:true};
}
function traceAuthority(offered,context,project,protocol) {
  if(offered?.kind==='prepared_display') {
    assert.deepEqual(Object.keys(offered).sort(),['kind','token','project_uuid','publication_revision','view_kind',
      'protocol_uuid','candidate_revision_uuid','membership_sha256'].sort());
    assert.equal(offered.project_uuid,project);assert.equal(offered.protocol_uuid,protocol);
    assert.equal(offered.candidate_revision_uuid,context.candidate_revision_uuid);
    assert.equal(offered.view_kind,'workbench_pending');uuid(offered.token);uuid(offered.publication_revision);
    assert.match(offered.membership_sha256||'',/^[0-9a-f]{64}$/);return offered;
  }
  assert.equal(offered.root,context.root);assert.equal(offered.candidate_scope_revision,context.candidate_scope_revision);
  return offered;
}
function frozenRead(record,context,protocol) {
  const url=new URL(record.url),root='/api'+context.root;
  assert.equal(url.pathname,record.path,'Observed request path differs');
  if(record.path.startsWith(`/api/protocols/${protocol}/workbench/candidates/`)&&/\/(epochs|cells|tree)(\/|$)/.test(record.path))
    assert.ok(record.path.startsWith(root+'/'),'Frozen navigation changed candidate identity');
  if(record.path.startsWith(root+'/')&&(/\/(epochs|cells|tree)(\/|$)/.test(record.path.slice(root.length)))) {
    assert.equal(record.status,200,'Frozen navigation response failed');
    const authority=record.method==='GET'?url.searchParams.get('candidate_scope_revision'):record.posted?.candidate_scope_revision;
    assert.equal(authority,context.candidate_scope_revision,'Frozen read authority differs');
    assert.equal(record.value.candidate_scope_revision,context.candidate_scope_revision);
    assert.equal(record.value.query_revision,context.candidate_scope_revision);
    assert.ok(!url.searchParams.has('selection_token')&&!record.posted?.selection_token,'This unselected browse scenario has no selection-token authority');
    assert.ok(!url.searchParams.has('cohort_key')&&!url.searchParams.has('selection_view_key'),'Presentation keys cannot authorize reads');
    assert.ok(!record.posted?.cohort_key&&!record.posted?.selection_view_key);
    return true;
  }
  frozenNonNavigationRole(record,context,protocol);
  return false;
}
function requireFrozenRequest(record,protocol) {
  const base=`/api/protocols/${protocol}`,path=record.path,method=record.method;
  const candidate=path.startsWith(base+'/workbench/candidates/')&&
    /^\/api\/protocols\/[^/]+\/workbench\/candidates\/[^/]+\/(context|epochs|cells|tree)(\/|$)/.test(path);
  const control=(method==='GET'&&[base+'/workbench',base+'/tree-layout',base+'/overview','/api/overview'].includes(path))||
    (method==='POST'&&path===base+'/workbench/prepare');
  const trace=method==='GET'&&/^\/api\/trace-views\/[^/]+\/epochs\/[^/]+\/trace$/.test(path);
  assert.ok(candidate||control||trace,'Unclassified scientific navigation during frozen window: '+method+' '+path);
}
function frozenNonNavigationRole(record,context,protocol) {
  const root='/api'+context.root,queue=`/api/protocols/${protocol}/workbench`;
  assert.ok([200,201].includes(record.status),'Frozen-window request failed');
  // These are endpoint contracts, not inferred React component owners. The
  // observer already requires actual same-page/session request initiation.
  if(record.path===queue&&record.method==='GET')return 'workbench-queue'; // useWorkbenchQueue.js
  if(record.path===queue+'/prepare'&&record.method==='POST')return 'workbench-preparation'; // CumulativeIncomingReview.jsx
  if(record.path===root+'/context'&&record.method==='GET')return 'candidate-context'; // FrozenIncomingReview.jsx
  if(record.path===`/api/protocols/${protocol}/tree-layout`&&record.method==='GET') {
    assert.ok(Array.isArray(record.value.split_order)&&Number.isInteger(record.value.version));
    return 'saved-tree-layout'; // useProtocolTreeLayout.js: layout only, no epoch membership.
  }
  if(record.method==='GET'&&(record.path==='/api/overview'||record.path===`/api/protocols/${protocol}/overview`))
    return 'catalog-overview'; // useOverviewResource/useOverviewCells; aggregate catalog endpoint only.
  if(record.method==='GET'&&/^\/api\/trace-views\/[^/]+\/epochs\/[^/]+\/trace$/.test(record.path)) {
    const offered=traceAuthority(record.value.read_context,context,context.protocol.definition.project_uuid,protocol);
    assert.equal(offered.kind,'prepared_display');
    assert.equal(record.path,`/api/trace-views/${offered.token}/epochs/${record.value.epoch_uuid}/trace`);
    return 'candidate-prepared-trace';
  }
  assert.fail('Unclassified scientific navigation during frozen browse: '+record.method+' '+record.path);
}
function bootstrapWitness(record,context,oracle,project,protocol) {
  const value=record.value.bootstrap,page=value?.page;
  assert.ok(value,'Opening frozen context requires its initial bootstrap');
  assert.equal(value.contract_version,1);assert.equal(value.kind,'workbench_initial_page');
  assert.equal(value.root,context.root);assert.equal(value.project_uuid,project);
  assert.equal(value.protocol_uuid,protocol);assert.equal(value.candidate_revision_uuid,context.candidate_revision_uuid);
  assert.equal(value.actor,context.actor);text(value.actor);
  assert.equal(value.context.candidate_revision_uuid,context.candidate_revision_uuid);
  assert.equal(value.context.candidate_scope_revision,context.candidate_scope_revision);
  assert.equal(value.context.candidate_recipe_sha256,context.candidate_recipe_sha256);
  assert.equal(value.context.expected_binding_version,context.expected_binding_version);
  assert.equal(value.context.protocol.definition.protocol_uuid,protocol);
  assert.equal(value.context.protocol.definition.project_uuid,project);
  assert.equal(value.context.protocol.query_revision,context.candidate_scope_revision);
  assert.equal(value.context.protocol.expected_binding_version,context.expected_binding_version);
  assert.deepEqual(value.request,{filters:{},offset:0,limit:60,include_cells:true});
  assert.equal(page.candidate_scope_revision,context.candidate_scope_revision);assert.equal(page.query_revision,context.candidate_scope_revision);
  assert.equal(page.expected_binding_version,context.expected_binding_version);assert.deepEqual(page.generation,context.generation);
  assert.ok(context.generation&&typeof context.generation==='object');
  assert.equal(page.offset,0);assert.equal(page.limit,60);assert.equal(page.total,63);
  exactMembership(page.epochs.map(row=>row.epoch_uuid),ids(oracle).slice(0,60),'Frozen bootstrap initial membership');
  for(const row of page.epochs)assert.equal(row.cell_uuid,oracle.epochs.find(epoch=>epoch.uuid===row.epoch_uuid).cell_uuid);
  exactMembership(page.cells.map(row=>row.cell_uuid),oracle.cells.map(cell=>cell.uuid),'Frozen bootstrap cells');
  for(const row of page.cells)assert.equal(row.epochs,oracle.cells.find(cell=>cell.uuid===row.cell_uuid).epoch_ids.length);
  return {request_id:record.request_id,session_id:record.session_id,response_sha256:record.sha256,
    root:value.root,candidate_revision_uuid:context.candidate_revision_uuid,candidate_scope_revision:context.candidate_scope_revision,
    candidate_recipe_sha256:context.candidate_recipe_sha256,epoch_ids:page.epochs.map(row=>row.epoch_uuid),total:page.total};
}
function frozenListWitness(record,context,oracle) {
  const url=new URL(record.url),page=record.value;
  assert.equal(record.method,'GET');assert.equal(record.status,200);
  assert.equal(record.path,'/api'+context.root+'/epochs');
  const cell=url.searchParams.get('cell_uuid'),expected=cell?oracle.cells.find(row=>row.uuid===cell):null;
  if(cell)assert.ok(expected,'Frozen list requested a foreign cell');
  const members=expected?expected.epoch_ids:ids(oracle);
  assert.ok(Number.isSafeInteger(page.offset)&&page.offset>=0&&page.offset<members.length);
  assert.equal(page.limit,60);assert.equal(page.total,members.length);
  exactMembership(page.epochs.map(row=>row.epoch_uuid),members.slice(page.offset,page.offset+60),'Frozen list page');
  for(const row of page.epochs)assert.equal(row.cell_uuid,oracle.epochs.find(epoch=>epoch.uuid===row.epoch_uuid).cell_uuid);
  return page.epochs.map(row=>row.epoch_uuid);
}
async function readBound(filename,limit=2*1024*1024) {
  assert.equal(await fs.realpath(filename),filename,'Fixture path must be canonical');
  const stat=await fs.lstat(filename);assert.ok(stat.isFile()&&!stat.isSymbolicLink()&&stat.size<=limit,'Bounded regular fixture file required');
  const bytes=await fs.readFile(filename);assert.ok(bytes.length<=limit);return bytes;
}

// Diagnostic metadata never grants request authority. Unknown values are hashed;
// no headers, cookies, response bodies or raw initiator URLs enter this ledger.
const DIAGNOSTIC_LIMIT=2048,DIAGNOSTIC_BYTES=2*1024*1024;
const semanticKey=/^(protocol_uuid|project_uuid|candidate_revision_uuid|epoch_uuid|cell_uuid|stream_uuid|actor|candidate_scope_revision|query_revision|revision|expected_binding_version|offset|limit|include_cells|include_ancestors|anchor_uuid|path|splits|split_order)$/;
function diagnosticValue(value,key='',depth=0) {
  if(key&&!semanticKey.test(key))return {sha256:digest(JSON.stringify(value))};
  if(key&&value&&typeof value==='object'&&!Array.isArray(value))return {sha256:digest(JSON.stringify(value))};
  if(depth>5)return {sha256:digest(JSON.stringify(value))};
  if(value===null||typeof value==='boolean'||typeof value==='number')return (/^(offset|limit|expected_binding_version)$/.test(key)&&typeof value==='number'&&Number.isSafeInteger(value)&&value>=0)||
    (/^(include_cells|include_ancestors)$/.test(key)&&typeof value==='boolean')?value:{sha256:digest(JSON.stringify(value))};
  if(typeof value==='string')return semanticKey.test(key)&&
    (/^[a-f0-9-]{1,64}$/.test(value)||/^protocol-state-v5:[a-f0-9]{64}$/.test(value)||/^(date|cell|block)$/.test(value))?
    value:{sha256:digest(value)};
  if(Array.isArray(value))return value.slice(0,64).map(v=>diagnosticValue(v,key,depth+1));
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).slice(0,64).map(([k,v])=>
    [semanticKey.test(k)?k:'field-'+digest(k).slice(0,16),diagnosticValue(v,k,depth+1)]));
  return null;
}
const diagnosticRoutes=[
  'api/tree-pages','api/overview','api/explore/epochs','api/explore/revisions/:uuid',
  'api/protocols','api/protocols/:uuid','api/protocols/:uuid/overview','api/protocols/:uuid/tree-layout',
  'api/protocols/:uuid/epochs','api/protocols/:uuid/epochs/:uuid','api/protocols/:uuid/epochs/:uuid/trace',
  'api/protocols/:uuid/workbench','api/protocols/:uuid/workbench/prepare',
  ...['context','epochs','cells','tree/page'].map(tail=>'api/protocols/:uuid/workbench/candidates/:uuid/'+tail),
  'api/protocols/:uuid/workbench/candidates/:uuid/epochs/:uuid',
  'api/protocols/:uuid/workbench/candidates/:uuid/epochs/:uuid/trace',
  'api/epochs/:uuid','api/epochs/:uuid/trace','api/epochs/:uuid/metadata',
  'api/trace-views/:opaque/epochs/:uuid/trace',
].map(route=>route.split('/'));
function diagnosticUrl(raw) {
  try {
    const url=new URL(raw),parts=url.pathname.split('/').slice(1);
    let routes=diagnosticRoutes;
    const pathname='/'+parts.map((part,index)=>{
      const candidates=routes.filter(route=>route[index]?.startsWith(':')||route[index]===part);
      const retain=candidates.some(route=>route[index]===part||route[index]===':uuid'&&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(part));
      routes=candidates;
      return retain?part:'sha256-'+digest(part);
    }).join('/');
    return {path:pathname,query:[...url.searchParams].slice(0,64).map(([key,value])=>({key:semanticKey.test(key)?key:'field-'+digest(key).slice(0,16),value:diagnosticValue(value,key)}))};
  }catch{return {url_sha256:digest(String(raw))};}
}
class BoundaryDiagnostics {
  constructor(){this.requests=[];this.transports=[];this.initiators=[];this.markers=[];this.attachments=[];this.bytes=0;this.truncated=false;this.clock=0;this.pageSequence=0;this.pages=new WeakMap();this.pageAttachments=new WeakMap();}
  page(page){if(!this.pages.has(page))this.pages.set(page,++this.pageSequence);return this.pages.get(page);}
  add(list,row){
    const bytes=Buffer.byteLength(JSON.stringify(row));
    if(list.length>=DIAGNOSTIC_LIMIT||this.bytes+bytes>DIAGNOSTIC_BYTES){this.truncated=true;return null;}
    this.bytes+=bytes;list.push(row);return row;
  }
  stamp(){return {ordinal:++this.clock,observed_ms:performance.now()};}
  marker(name,session,phase){return this.add(this.markers,{...this.stamp(),name,session_id:session,phase});}
  request(request,{session,phase,frozen,controller,page}) {
    const raw=request.url(),body=request.method()==='GET'?null:request.postDataBuffer();
    assert.ok(raw.length<=8192,'Bounded diagnostic request URL required');
    const row={...this.stamp(),request_id:this.requests.length+1,session_id:session,page_id:this.page(page),phase,
      frozen_window:!!frozen,controller_read:!!controller,transition_ordinal:this.markers.at(-1)?.ordinal??null,
      method:request.method(),resource_type:request.resourceType(),...diagnosticUrl(raw),url_sha256:digest(raw),
      body_sha256:body?digest(body):null,body_size:body?.length??0,classification:'pending'};
    if(body&&body.length<=65536){try{row.body=diagnosticValue(JSON.parse(body));}catch{row.body_invalid_json=true;}}
    else if(body)row.body_omitted='oversized';
    try{row.frame=diagnosticUrl(request.frame().url());}catch{row.frame='unavailable';}
    return this.add(this.requests,row);
  }
  initiator(event,{session,page,origin}) {
    if(!['Fetch','XHR'].includes(event.type)||new URL(event.request.url).origin!==origin||!new URL(event.request.url).pathname.startsWith('/api/'))return;
    const raw=event.request.url,body=event.request.postData;
    if(raw.length>8192||typeof body==='string'&&body.length>65536){this.truncated=true;return;}
    const frames=(event.initiator?.stack?.callFrames||[]).slice(0,16).map(frame=>({
      function_name:/^[\w.$ <>-]{0,120}$/.test(frame.functionName||'')?frame.functionName:'sha256-'+digest(frame.functionName||''),
      script:diagnosticUrl(frame.url),line:frame.lineNumber,column:frame.columnNumber}));
    this.add(this.initiators,{...this.stamp(),session_id:session,page_id:this.page(page),browser_request_id:event.requestId,
      frame_id:event.frameId,loader_id:event.loaderId,browser_timestamp:event.timestamp,
      method:event.request.method,url_sha256:digest(raw),body_sha256:typeof body==='string'?digest(body):null,
      body_available:!event.request.hasPostData||typeof body==='string',type:event.initiator?.type,frames});
  }
  frozenFailure(stage,error){
    // Emit only a closed stage and bounded local source coordinates. Stack
    // strings may contain arbitrary request content or caller arguments.
    const allowed=/^(?:main-entry|workbench|context|split-tree|tree-page|hierarchy-owner|(?:date|cell|block)-(?:button|receipt|action|expanded|children)|cell-display|target-leaf|trace|epoch-list|audit|save)$/;
    this.failure={stage:typeof stage==='string'&&allowed.test(stage)?stage:'unknown',frames:this.sourceFrames(error)};
  }
  sourceFrames(error){
    const frames=[];
    try{
      const stack=error?.stack;
      if(typeof stack==='string')for(const line of stack.slice(0,16384).split('\n').slice(1,41)){
        if(frames.length===4)break;
        const match=/^ +at (?:async )?(?:[\w.$<>]+ \()?(.+):([1-9]\d{0,5}):([1-9]\d{0,5})\)?$/.exec(line);
        if(!match)continue;
        for(const name of ['organization-source-boundary.cjs','organization-acceptance.e2e.cjs']){
          if(match[1]===path.join(__dirname,name))frames.push({file:name,line:Number(match[2]),column:Number(match[3])});
        }
      }
    }catch{/* Missing stack evidence never replaces the original failure. */}
    return frames;
  }
  selectedPageFailure(run,error){
    const count=n=>Number.isSafeInteger(n)&&n>=0&&n<=63?n:null;
    const row=run.rows||[];
    this.selectionFailure={stage:['owner','date','protocol','cell','leaf','paging','rows','badges'].includes(run.stage)?run.stage:'unknown',
      visit:['live-first','main-return','reopened-main'].includes(run.label)?run.label:'unknown',
      cell_index:count(run.index),offset:count(run.offset),keys:count(run.keys.length),rows:count(row.length),
      selected:count(row.filter(item=>item.selected).length),aria_selected:count(row.filter(item=>item.aria_selected).length),
      disabled:count(row.filter(item=>item.disabled).length),frames:this.sourceFrames(error)};
  }
  snapshot(){
    const matches=(row,other)=>row.session_id===other.session_id&&row.page_id===other.page_id&&row.method===other.method&&
      row.url_sha256===other.url_sha256&&row.body_sha256===other.body_sha256&&other.body_available;
    return {format:'disco-task05-refusal-diagnostics',version:1,authority:'diagnostic-only',truncated:this.truncated,
      ...(this.selectionFailure?{selected_page_failure:this.selectionFailure}:{}),
      ...(this.failure?{frozen_failure:this.failure}:{}),markers:this.markers,attachments:this.attachments,initiators:this.initiators,transports:this.transports,requests:this.requests.map(row=>{
        const candidates=this.initiators.filter(other=>matches(row,other));
        const unique=candidates.length===1&&this.requests.filter(other=>matches(other,candidates[0])).length===1;
        return {...row,initiator_correlation:unique?{status:'unique',ordinal:candidates[0].ordinal}:
          {status:candidates.length?'ambiguous':'missing',candidate_count:candidates.length,candidate_ordinals:candidates.slice(0,16).map(other=>other.ordinal)}};
      })};
  }
  attach(page,session,options={}) {
    let sessions=this.pageAttachments.get(page);
    if(!sessions){sessions=new Map();this.pageAttachments.set(page,sessions);}
    if(sessions.has(session))return sessions.get(session).promise;
    for(const prior of sessions.values()){prior.retired=true;prior.retire?.();}
    const state={};sessions.set(session,state);
    state.promise=Promise.resolve().then(()=>this.attachOnce(page,session,state,options));
    return state.promise;
  }
  async attachOnce(page,session,state,{timeout=2000}={}) {
    const record=this.add(this.attachments,{session_id:session,page_id:this.page(page),status:'pending'});
    let cdp,timer,expired=!!state.retired;
    if(expired){if(record)record.status='retired';return;}
    state.retire=()=>{expired=true;if(record&&record.status!=='unavailable')record.status='retired';if(cdp)void cdp.detach().catch(()=>{});};
    const operation=(async()=>{
      cdp=await page.context().newCDPSession(page);
      if(expired){void cdp.detach().catch(()=>{});return;}
      cdp.on('Network.requestWillBeSent',event=>{
        if(expired)return;
        try{this.initiator(event,{session,page,origin:new URL(page.url()).origin});}
        catch{if(record)record.event_capture_incomplete=true;}
      });
      page.once('close',state.retire);
      await cdp.send('Network.enable');
      if(!expired&&record)record.status='attached';
    })();
    try{await Promise.race([operation,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('deadline')),timeout);})]);}
    catch{expired=true;if(record)record.status='unavailable';if(cdp)void cdp.detach().catch(()=>{});}
    finally{clearTimeout(timer);}
  }
  async persist(output,{signal}={}) {
    const bytes=Buffer.from(JSON.stringify(this.snapshot(),null,2)+'\n'),name='task05-refusal-ledger.json';
    // Pretty printing has bounded overhead on the already bounded metadata.
    assert.ok(bytes.length<=16*1024*1024,'Diagnostic serialization bound');
    await fs.writeFile(path.join(output,name),bytes,{flag:'wx',mode:0o600,signal});
    return {path:name,sha256:digest(bytes),diagnostic_only:true};
  }
}

const STALE_ROOT='Tree metadata or membership changed; reload the root before continuing';
function cancelledBefore(row,next) {
  assert.ok(next&&row.request_id<next.request_id,'Cancelled Main read needs a later renderer witness');
  assert.equal(row.phase,'main-entry');assert.equal(next.phase,'main-entry');
  assert.ok(row.page===next.page&&row.session_id===next.session_id,'Main cancellation context changed');
  for(const read of [row,next]){
    assert.equal(read.controller_read,false);assert.equal(read.frozen_window,false);
    assert.ok(Number.isSafeInteger(read.terminal_order)&&read.terminal_order>0);
  }
  assert.equal(row.transport_state,'failed');assert.ok(row.failure_code==='net::ERR_ABORTED','Unconfirmed Main transport cancellation');
  assert.ok(row.http_status===undefined&&next.response_seen===true&&next.http_status===next.completion?.status);
  assert.ok(new URL(row.url).origin===new URL(next.url).origin,'Changed Main origin');
  assert.ok(row.response_seen===false&&row.completion===undefined,'Cancelled Main read had a response');
  assert.equal(next.transport_state,'finished');assert.ok(row.terminal_order<next.terminal_order);
  return {request_id:row.request_id,terminal_order:row.terminal_order,transport_state:'failed',
    failure_code:'net::ERR_ABORTED',response_seen:false,following_request_id:next.request_id,
    following_terminal_order:next.terminal_order,url_sha256:digest(row.url),
    ...(row.posted?{anchor_uuid:row.posted.anchor_uuid,posted_json_sha256:digest(JSON.stringify(row.posted))}:{})};
}
function staleRootWitness(requests,{session,page,protocol,after,label,anchor}){
  const reads=requests.filter(row=>row.request_id>after&&row.session_id===session&&row.page===page&&
    !row.controller_read&&row.path.startsWith('/api/tree-pages'));
  assert.ok(reads.length,'Stale hierarchy needs current renderer evidence');
  const stale=reads.at(-1);let cancelledAnchor=null;
  for(const row of reads){
    assert.equal(row.phase,'main-entry');assert.equal(row.method,'POST');assert.equal(row.path,'/api/tree-pages');
    assert.equal(row.posted.protocol_uuid,protocol);
    assert.ok(!new URL(row.url).search,'Unexpected tree query');
    if(row!==stale&&row.transport_state==='failed'){
      assert.ok(!cancelledAnchor,'Multiple cancelled Main anchors');
      assert.ok(isDeepStrictEqual(row.posted,{protocol_uuid:protocol,counts_only:true,filters:{},splits:stale.posted.splits,
        path:[],offset:0,limit:60,anchor_uuid:anchor}),'Only the exact earlier A anchor can be cancelled');
      cancelledAnchor=cancelledBefore(row,stale);
    }else{
      assert.equal(row.transport_state,'finished');assert.equal(row.completion.status,row===stale?409:200);
    }
  }
  const {revision,splits}=stale.posted;
  assert.match(revision,/^[0-9a-f]{64}$/);text(splits);
  assert.deepEqual(stale.posted,{protocol_uuid:protocol,counts_only:true,filters:{},splits,path:[],offset:0,limit:60,revision});
  assert.deepEqual(stale.completion.value,{code:'stale_tree_revision',error:STALE_ROOT});
  assert.match(stale.completion.sha256,/^[a-f0-9]{64}$/);
  return {session_id:session,transition:label,protocol_uuid:protocol,entry_after:after,
    cancelled_anchor:cancelledAnchor,stale_request_id:stale.request_id,stale_revision:revision,splits,status:409,code:'stale_tree_revision',
    message:STALE_ROOT,response_sha256:stale.completion.sha256,visible_control:'Show tree'};
}
function recoveredRootWitness(requests,{session,page,protocol},stale,tree){
  const reads=requests.filter(row=>row.request_id>stale.before_click&&row.session_id===session&&
    row.page===page&&!row.controller_read&&row.path.startsWith('/api/tree-pages'));
  assert.ok(reads.length>=2&&reads.at(-1)===tree,'Fresh Main root and A leaf required after Show tree');
  const root=reads[0],revision=root.completion.value.revision;
  assert.deepEqual(root.posted,{protocol_uuid:protocol,counts_only:true,filters:{},splits:stale.splits,path:[],offset:0,limit:60});
  assert.equal(root.completion.value.offset,0);assert.equal(root.completion.value.limit,60);
  assert.equal(root.completion.value.kind,'branches');assert.deepEqual(root.completion.value.path,[]);
  assert.notEqual(revision,stale.stale_revision,'Refresh must replace stale tree revision');
  for(const row of reads){
    assert.equal(row.phase,'main-entry');assert.equal(row.method,'POST');assert.equal(row.path,'/api/tree-pages');
    assert.equal(row.posted.protocol_uuid,protocol);assert.equal(row.posted.splits,stale.splits);
    assert.equal(row.posted.counts_only,true);assert.deepEqual(row.posted.filters,{});
    assert.equal(row.posted.candidate_scope_revision,undefined);
    assert.equal(row.transport_state,'finished');assert.equal(row.completion.status,200);
    if(row.posted.revision!==undefined)assert.equal(row.posted.revision,revision);
    assert.equal(row.completion.value.candidate_scope_revision,undefined);
    assert.equal(row.completion.value.revision,revision);assert.equal(row.completion.value.total_epochs,63);
    assert.equal(row.completion.value.split_order.join(','),stale.splits);
    assert.match(row.completion.sha256,/^[a-f0-9]{64}$/);
  }
  return {...stale,clicks:1,root_request_id:root.request_id,root_response_sha256:root.completion.sha256,
    tree_revision:revision,leaf_request_id:tree.request_id,leaf_response_sha256:tree.completion.sha256};
}

// InspectionCellTree can issue an independent page after the ordinary Inspector
// list. Prove that auxiliary page separately. It can never witness global A.
function auxiliaryCellRead(row,oracle,queryRevision,binding){
  const query=new URL(row.url).searchParams,cell=oracle.cells.find(item=>item.uuid===query.get('cell_uuid'));
  assert.ok(cell,'Unknown Main cell');assert.deepEqual([...query.keys()].sort(),['cell_uuid','limit','offset']);
  assert.equal(query.get('limit'),'60');assert.ok(['0','60'].includes(query.get('offset')));
  const offset=Number(query.get('offset')),expected=cell.epoch_ids.slice(offset,offset+60);assert.ok(expected.length);
  assert.equal(row.transport_state,'finished');assert.equal(row.completion.status,200);
  assert.match(row.completion.sha256,/^[a-f0-9]{64}$/);
  const page=row.completion.value;
  assert.equal(page.query_revision,queryRevision);assert.equal(page.expected_binding_version,binding);
  assert.equal(page.offset,offset);assert.equal(page.limit,60);assert.equal(page.total,cell.epoch_ids.length);
  exactMembership(page.epochs.map(item=>item.epoch_uuid),expected,'Auxiliary Main cell membership');
  for(const item of page.epochs)assert.equal(item.cell_uuid,cell.uuid);
  return {request_id:row.request_id,response_sha256:row.completion.sha256,cell_uuid:cell.uuid,offset};
}

// Main entry readiness is a renderer completion witness, never controller-read
// substitution or permission for live navigation after the frozen window starts.
function mainReadinessWitness({requests,session,page,protocol,project,revision,binding,queryRevision,oracle,dom,after=0,recovery=null}) {
  assert.ok(dom.inspect_selected&&dom.panel_active&&dom.panel_visible,'Main Inspect must be active and visible');
  assert.equal(dom.busy,false,'Main hierarchy is still busy');assert.equal(dom.error,false,'Main hierarchy has an error');
  assert.equal(dom.disabled,false,'Main hierarchy controls remain disabled');
  const anchor=oracle.epochs[60].uuid,treeIds=oracle.cells[0].epoch_ids.slice(60,120),listIds=ids(oracle).slice(60,120);
  exactMembership(dom.epoch_ids,treeIds,'Visible Main anchor page');assert.ok(dom.anchor_visible,'Main anchor must be visible');
  const base=`/api/protocols/${protocol}`;
  const relevant=requests.filter(row=>row.session_id===session&&row.page===page&&!row.controller_read&&
    (row.method==='GET'&&(row.path===base||row.path===base+'/epochs')||row.method==='POST'&&row.path==='/api/tree-pages'&&row.posted?.protocol_uuid===protocol));
  if(relevant.some(row=>row.transport_state==='pending'||!row.completion&&row.transport_state!=='failed'))return false;
  const latest=predicate=>relevant.filter(predicate).at(-1);
  const descriptor=latest(row=>row.path===base&&new URL(row.url).search==='?projection=browse');
  const tree=latest(row=>row.path==='/api/tree-pages');
  const lists=relevant.filter(row=>row.path===base+'/epochs');
  const list=lists.filter(row=>!new URL(row.url).searchParams.has('cell_uuid')).at(-1);
  const auxiliary=[],cancelledCells=[];
  for(const row of lists){
    if(!new URL(row.url).searchParams.has('cell_uuid'))continue;
    if(list&&row.request_id<=list.request_id&&row.request_id<=after)continue;
    if(row.transport_state!=='failed'){
      auxiliary.push(auxiliaryCellRead(row,oracle,queryRevision,binding));continue;
    }
    assert.ok(row.request_id>after&&!cancelledCells.length,'Unexpected auxiliary cancellation');
    const duplicate=lists.find(other=>other.request_id>row.request_id&&other.url===row.url);
    const cancelled=cancelledBefore(row,duplicate);
    assert.ok(row.posted===undefined&&duplicate.posted===undefined);
    if(recovery)assert.ok(duplicate.request_id<=recovery.before_click&&duplicate.terminal_order<=recovery.before_click_terminal_order,
      'Post-refresh cell cancellation');
    const success=auxiliaryCellRead(duplicate,oracle,queryRevision,binding);
    cancelledCells.push({...cancelled,cell_uuid:success.cell_uuid,offset:success.offset,response_sha256_of_duplicate:success.response_sha256});
  }
  // Earlier failures cannot be hidden by choosing a later successful global,
  // descriptor or tree response. The only exceptions carry their own proof.
  for(const row of relevant.filter(row=>row.request_id>after)){
    if(row.transport_state!=='failed'){
      assert.equal(row.transport_state,'finished','Main renderer read did not finish');
      assert.equal(row.completion.status,row.request_id===recovery?.stale_request_id?409:200,'Main renderer response failed');
      continue;
    }
    if(row.path==='/api/tree-pages'&&recovery?.cancelled_anchor?.request_id===row.request_id){
      assert.deepEqual(cancelledBefore(row,relevant.find(item=>item.request_id===recovery.stale_request_id)),
        recovery.cancelled_anchor);
    }else assert.ok(cancelledCells.some(item=>item.request_id===row.request_id),'Main renderer read did not finish');
  }
  assert.equal(dom.epoch_position,'Epoch 61 of 63 matching epochs');assert.equal(dom.focus_cell,false);
  if(!descriptor||!tree||!list)return false;
  for(const row of [descriptor,tree,list]) {
    assert.equal(row.transport_state,'finished','Main renderer read did not finish');
    assert.ok(row.completion,'Main renderer response was not decoded');assert.equal(row.completion.status,200,'Main renderer response failed');
  }
  const d=descriptor.completion.value,t=tree.completion.value,l=list.completion.value;
  assert.equal(d.definition.project_uuid,project);assert.equal(d.definition.protocol_uuid,protocol);
  assert.equal(d.definition.initial_revision_uuid,revision);assert.equal(d.binding.revision_uuid,revision);
  assert.equal(d.binding.version,binding);assert.equal(d.expected_binding_version,binding);
  assert.equal(d.query_revision,queryRevision);assert.equal(d.expected_query_revision,queryRevision);
  assert.equal(l.query_revision,queryRevision);assert.equal(l.expected_binding_version,binding);
  assert.equal(l.total,63);assert.equal(l.offset,60);assert.equal(l.limit,60);
  exactMembership(l.epochs.map(row=>row.epoch_uuid),listIds,'Renderer Main list membership');
  for(const row of l.epochs)assert.equal(row.cell_uuid,oracle.epochs.find(epoch=>epoch.uuid===row.epoch_uuid).cell_uuid);
  const params=new URL(list.url).searchParams;
  assert.ok([...params.keys()].every(key=>['offset','limit','include_cells','cells_limit','anchor_uuid'].includes(key)),'Main list must be unfiltered');
  assert.equal(params.get('limit'),'60');
  assert.ok(!params.has('include_cells')||params.get('include_cells')==='true','Inspector cells request must be true or absent');
  assert.ok(!params.has('cells_limit')||params.get('include_cells')==='true'&&params.get('cells_limit')==='200','Inspector cell window differs');
  assert.ok([...params.keys()].every(key=>params.getAll(key).length===1),'Duplicate Inspector page query field');
  assert.ok(params.has('anchor_uuid')?!params.has('offset')&&params.get('anchor_uuid')===anchor:params.get('offset')==='60',
    'Main list must locate the A anchor page');
  assert.deepEqual(tree.posted.filters,{});assert.equal(tree.posted.counts_only,true);assert.equal(tree.posted.limit,60);
  assert.equal(tree.posted.candidate_scope_revision,undefined);assert.equal(t.candidate_scope_revision,undefined);
  assert.equal(t.kind,'epochs');assert.equal(t.offset,60);assert.equal(t.limit,60);assert.equal(t.total,oracle.cells[0].epoch_ids.length);
  assert.equal(tree.posted.splits,t.split_order.join(','));assert.match(t.revision||'',/^[a-f0-9]{64}$/);
  exactMembership(t.epochs.map(row=>row.epoch_uuid),treeIds,'Renderer Main tree membership');
  for(const row of t.epochs)assert.equal(row.cell_uuid,oracle.cells[0].uuid);
  return {session_id:session,protocol_uuid:protocol,project_uuid:project,main_revision_uuid:revision,
    query_revision:queryRevision,binding_version:binding,anchor_uuid:anchor,tree_epoch_ids:treeIds,list_epoch_ids:listIds,
    hierarchy_recovery:recovery?recoveredRootWitness(requests,{session,page,protocol},recovery,tree):null,
    cancelled_auxiliary_reads:cancelledCells,auxiliary_cell_reads:auxiliary,epoch_position:dom.epoch_position,focus_cell:dom.focus_cell,
    last_main_request_id:Math.max(...relevant.map(row=>row.request_id)),renderer_reads:[descriptor,tree,list].map(row=>({request_id:row.request_id,response_sha256:row.completion.sha256,
      reused_same_session:row.request_id<=after})),tree_revision:t.revision,outstanding_main_reads:0,visible_main_ready:true};
}

class SourceBoundary {
  constructor(acceptance,{verifyManagedLibrary}) {
    this.a=acceptance;this.verifyManagedLibrary=verifyManagedLibrary;
    this.records=[];this.pending=[];this.pages=new WeakSet();this.sequence=0;this.terminalSequence=0;this.bytes=0;this.phase='setup';this.diagnostics=new BoundaryDiagnostics();this.requestObservations=[];
  }
  async fixture() {
    const a=this.a;gateFields(a.gate);
    const spec=a.gate.second_fixture,directory=await fs.realpath(spec.directory);
    assert.equal(directory,spec.directory);assert.notEqual(directory,await fs.realpath(a.args['fixture-directory']));
    const receiptBytes=await readBound(path.join(directory,'fixture-receipt.json'));
    assert.equal(digest(receiptBytes),spec.fixture_receipt_sha256);
    const receipt=JSON.parse(receiptBytes),oracleBytes=await readBound(path.join(directory,'oracle.json'));
    assert.equal(receipt.status,'passed');assert.equal(receipt.parser_preflight.status,'passed');
    assert.equal(receipt.parser_preflight.parser_sha256,a.fixtureReceipt.parser_preflight.parser_sha256);
    assert.equal(receipt.generator_sha256,a.gate.harness_files['tools/organization_e2e_fixture.py']);
    assert.equal(receipt.namespace,spec.namespace);assert.equal(receipt.oracle_sha256,spec.oracle_sha256);
    assert.equal(receipt.h5_sha256,spec.h5_sha256);assert.notEqual(receipt.h5_sha256,a.fixtureReceipt.h5_sha256);
    assert.equal(digest(oracleBytes),spec.oracle_sha256);
    const input=path.join(directory,'synthetic.h5');assert.equal(digest(await readBound(input,16*1024*1024)),spec.h5_sha256);
    const oracle=JSON.parse(oracleBytes);validateFixturePair(a.oracle,oracle);
    this.second={directory,receipt,oracle,input,managed:this.second?.managed,staged:this.second?.staged};
    return {first_sha256:a.fixtureReceipt.h5_sha256,second_sha256:receipt.h5_sha256,
      second_oracle_sha256:receipt.oracle_sha256,disjoint_scientific_identities:true};
  }
  async stagedInput() {
    const root=this.a.root;
    assert.ok(typeof root==='string'&&path.isAbsolute(root)&&path.resolve(root)===root,'Canonical owned run root required');
    assert.equal(await fs.realpath(root),root,'Owned run root must not traverse links');
    assert.ok((await fs.lstat(root)).isDirectory(),'Owned run root must be a directory');
    const directory=path.join(root,'task05-input'),input=path.join(directory,'synthetic-task05-b.h5');
    assert.equal(this.second.staged?.path,input,'Exact Task05 staged input required');
    assert.equal(await fs.realpath(directory),directory,'Staging directory must not traverse links');
    assert.ok((await fs.lstat(directory)).isDirectory(),'Regular staging directory required');
    const stat=await fs.lstat(input);
    assert.ok(stat.isFile()&&stat.nlink===1,'Staged input must be a regular single-link file');
    assert.equal(stat.mode&0o777,0o400,'Staged input must remain read-only');
    assert.equal(this.second.staged.sha256,this.second.receipt.h5_sha256);
    assert.equal(digest(await readBound(input,16*1024*1024)),this.second.receipt.h5_sha256,'Staged input differs from sealed B');
    return input;
  }
  async stageSecond() {
    const root=this.a.root;
    assert.ok(typeof root==='string'&&path.isAbsolute(root)&&path.resolve(root)===root,'Canonical owned run root required');
    assert.equal(await fs.realpath(root),root,'Owned run root must not traverse links');
    assert.ok((await fs.lstat(root)).isDirectory(),'Owned run root must be a directory');
    assert.equal((await fs.lstat(this.second.input)).nlink,1,'Sealed B must not be hard-linked');
    assert.equal(digest(await readBound(this.second.input,16*1024*1024)),this.second.receipt.h5_sha256);
    const directory=path.join(root,'task05-input'),input=path.join(directory,'synthetic-task05-b.h5');
    await fs.mkdir(directory,{mode:0o700}); // Existing staging, including aliases, is refused.
    await fs.copyFile(this.second.input,input,fs.constants.COPYFILE_EXCL);
    await fs.chmod(input,0o400);
    this.second.staged={path:input,sha256:this.second.receipt.h5_sha256};
    return this.stagedInput();
  }
  observePage(page) {
    if(this.pages.has(page))return;this.pages.add(page);
    const requests=new WeakMap(),a=this.a;
    page.on('request',request=>{
      let diagnostic;
      try {
        if(page!==a.page||!['fetch','xhr'].includes(request.resourceType()))return;
        const url=new URL(request.url());
        if(url.origin!==new URL(page.url()).origin||!/^\/api\/(explore|protocols|tree-pages|epochs|trace-views)(\/|$)/.test(url.pathname))return;
        diagnostic=this.diagnostics.request(request,{session:a.session,phase:this.phase,frozen:this.frozenWindowActive,
          controller:a.controllerReads.has(url.pathname+url.search),page});
        const display=this.frozenWindowActive&&/^\/api\/epochs\/[^/]+\/annotations$/.test(url.pathname)?
          this.admitCellDisplay(request,url,page):null;
        if(this.frozenWindowActive&&!display&&!a.controllerReads.has(url.pathname+url.search))
          requireFrozenRequest({path:url.pathname,method:request.method()},this.pinId);
        assert.ok(!/\/(curation|membership\/remove|masks\/import|draft|accept|merge-all|finish|selected-review|exports)(\/|$)/.test(url.pathname)||request.method()==='GET',
          'Task05 grants no scientific mutation beyond import, saved selection and pin creation');
        assert.ok(this.sequence<2048,'Boundary request observation limit');
        let posted;
        if(request.method()!=='GET') {
          const bytes=request.postDataBuffer();assert.ok(bytes&&bytes.length<=65536,'Bounded JSON request required');posted=JSON.parse(bytes);
        }
        if(diagnostic)diagnostic.classification='admitted';
        const row={request_id:++this.sequence,url:url.href,path:url.pathname,method:request.method(),posted,
          diagnostic_id:diagnostic?.request_id??null,response_seen:false,frozen_window:!!this.frozenWindowActive,
          session_id:a.session,page,phase:this.phase,controller_read:a.controllerReads.has(url.pathname+url.search),transport_state:'pending'};
        if(display){row.cell_display=true;display.read=row;}
        requests.set(request,row);this.requestObservations.push(row);
      }catch(error){if(diagnostic){diagnostic.classification='refused';diagnostic.refusal_sha256=digest(error.message);}
        a.receipt.failures.push({kind:'boundary-request-observation',message:error.message});}
    });
    const terminal=(request,state)=>{
      const row=requests.get(request);if(!row)return;
      if(row.phase!=='main-entry'&&!row.cell_display){row.transport_state=state;return;}
      if(row.cell_display&&(state==='failed'||request.redirectedTo()))
        a.receipt.failures.push({kind:'boundary-request-observation',message:'Cell display failed or redirected'});
      if(row.transport_state!=='pending'){
        a.receipt.failures.push({kind:'boundary-request-observation',message:'Conflicting renderer transport events'});return;
      }
      row.transport_state=state;row.terminal_order=++this.terminalSequence;
      if(state==='failed'){
        let reason;
        try{reason=request.failure()?.errorText;}catch{/* An unavailable failure code grants no cancellation. */}
        row.failure_code=reason==='net::ERR_ABORTED'?reason:'unknown';
      }
      this.diagnostics.add(this.diagnostics.transports,{
        ...this.diagnostics.stamp(),request_id:row.diagnostic_id,observation_id:row.request_id,
        terminal_order:row.terminal_order,transport_state:state,response_seen:row.response_seen,
        http_status:row.http_status??null,failure_code:row.failure_code??null});
    };
    page.on('requestfinished',request=>terminal(request,'finished'));
    page.on('requestfailed',request=>terminal(request,'failed'));
    page.on('response',response=>{
      const row=requests.get(response.request());if(!row)return;
      // Record headers arrival before awaiting the body. A failed body or a
      // late response cannot become a response-free transport cancellation.
      if(row.phase==='main-entry'||row.cell_display){
        if(row.response_seen||row.transport_state==='failed'){
          a.receipt.failures.push({kind:'boundary-response-observation',message:'Conflicting renderer response events'});
        }
        row.response_seen=true;
        const status=response.status();row.http_status=Number.isInteger(status)&&status>=100&&status<=599?status:null;
      }
      const pending=response.body().then(bytes=>{
        this.bytes+=bytes.length;assert.ok(bytes.length<=2*1024*1024&&this.bytes<=32*1024*1024,'Boundary response observation limit');
        const headers=response.headers(),type=(headers['content-type']||'').split(';')[0];
        const value=type==='application/vnd.disco.trace-f64le.v1'?(assert.ok(row.path.endsWith('/trace')),decodeTrace(bytes)):JSON.parse(bytes);
        row.completion={...row,status:response.status(),sha256:digest(bytes),content_type:type,
          context_fresh:headers['x-disco-workbench-context']==='fresh-v1',value};
        this.records.push(row.completion);
        // A cold restore can read Workbench before Inspect. This marker
        // links decoded evidence to the transport without admitting a context.
        if(row.phase==='main-entry'&&a.firstSession&&row.session_id!==a.firstSession&&!row.controller_read&&
          !row.frozen_window&&row.diagnostic_id&&this.pinId){
          const root='/api/protocols/'+this.pinId+'/workbench/';
          const prepare=row.method==='POST'&&row.path===root+'prepare';
          const context=row.method==='GET'&&row.path.startsWith(root)&&/^candidates\/[0-9a-f-]{36}\/context$/.test(row.path.slice(root.length));
          if(prepare||context)this.diagnostics.add(this.diagnostics.markers,{
            ...this.diagnostics.stamp(),name:prepare?'cold-prepare-decoded':'cold-context-decoded',phase:row.phase,
            request_id:row.diagnostic_id,observation_id:row.request_id,http_status:row.http_status??null,
            bootstrap_present:!!value?.bootstrap,response_sha256:row.completion.sha256});
        }
      }).catch(error=>a.receipt.failures.push({kind:'boundary-response-observation',
        message:row.cell_display?'Cell display response unavailable or invalid':row.phase==='main-entry'?'Main response unavailable or invalid, request '+row.request_id:error.message}));
      this.pending.push(pending);
    });
  }
  current(after=0) {
    const a=this.a;assert.deepEqual(a.receipt.failures,[]);
    return this.records.filter(row=>row.request_id>after&&row.session_id===a.session&&row.page===a.page&&!row.controller_read);
  }
  async response(after,predicate) {
    return this.a.poll(()=>this.current(after).find(predicate));
  }
  async save(name,value) {
    await fs.writeFile(path.join(this.a.args.output,name+'.json'),JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});
  }
  async pin() {
    const a=this.a;this.phase='pin';this.starter=a.protocol;
    await showProjectSidebar(a.page);
    await a.page.getByRole('button',{name:'Project overview',exact:true}).click();
    await a.page.locator('button.header-predicate-button:visible').click();
    const dialog=a.page.locator('dialog.predicate-dialog[open]:visible');await dialog.waitFor();assert.equal(await dialog.count(),1);
    await dialog.getByRole('combobox',{name:'Root group logic',exact:true}).selectOption('all');
    const remove=dialog.getByRole('button',{name:'Remove condition',exact:true});
    for(let count=await remove.count();count>0;count--)await remove.first().click();
    assert.equal(await dialog.locator('.pb-nested-group').count(),0,'Fresh all search must not retain nested criteria');
    const after=this.sequence;
    await dialog.getByRole('button',{name:'View matching epochs',exact:true}).click();
    const preview=await this.response(after,row=>row.path==='/api/explore/run'&&row.method==='POST');
    assert.equal(preview.status,200);assert.deepEqual(preview.posted.predicate,{all:[]});
    assert.equal(preview.value.matched_count,63); // The run summary deliberately omits membership.
    await dialog.waitFor({state:'hidden'});
    await a.page.locator('.metadata-explorer:visible').getByRole('button',{name:'Export',exact:true}).click();
    const exportDialog=a.page.locator('dialog.export-selection-dialog[open]:visible');await exportDialog.waitFor();
    await exportDialog.getByRole('button',{name:/^Create pinned protocol/}).click();
    const form=exportDialog.locator('form.new-pinned-protocol');
    const options=await this.response(after,row=>/\/explore\/revisions\/[^/]+\/protocol-options$/.test(row.path)&&row.status===200);
    assert.deepEqual(options.value.protocols.map(row=>row.protocol_id),[PROTOCOL]);assert.equal(options.value.epoch_count,63);
    const savedRevision=options.path.split('/')[4];uuid(savedRevision);
    const record=await a.api('/api/explore/revisions/'+savedRevision);
    assert.equal(record.recipe.content_sha256,options.value.expected_recipe_sha256);assert.deepEqual(record.recipe.predicate,{all:[]});
    exactMembership(record.recipe.epochs.map(row=>row.uuid),ids(a.oracle),'Saved selection before pin');
    assert.deepEqual(record.recipe.source_revisions,[a.fixtureReceipt.h5_sha256]);
    this.name='Task05 native main';await form.getByRole('textbox',{name:'Protocol name',exact:true}).fill(this.name);
    const createdAfter=this.sequence;await form.getByRole('button',{name:'Create pinned protocol',exact:true}).click();
    const created=await this.response(createdAfter,row=>/\/explore\/revisions\/[^/]+\/create-protocol$/.test(row.path)&&row.method==='POST');
    assert.equal(created.status,201);assert.equal(created.value.created,true);uuid(created.value.protocol_uuid);
    assert.notEqual(created.value.protocol_uuid,this.starter);assert.equal(created.posted.name,this.name);
    assert.deepEqual(created.posted.protocol_ids,[PROTOCOL]);assert.equal(created.posted.expected_recipe_sha256,options.value.expected_recipe_sha256);
    this.pinId=created.value.protocol_uuid;this.mainRevision=created.value.revision_uuid;a.protocol=this.pinId;
    assert.equal(this.mainRevision,savedRevision);
    const snapshot=await this.mainSnapshot();this.binding=snapshot.binding;
    await exportDialog.waitFor({state:'hidden'});
    return {protocol_uuid:this.pinId,starter_protocol_uuid:this.starter,revision_uuid:this.mainRevision,
      recipe_sha256:record.recipe.content_sha256,search_request_id:preview.request_id,creation_request_id:created.request_id,...snapshot};
  }
  async mainSnapshot() {
    const a=this.a,summary=await a.api(`/api/protocols/${this.pinId}`),definition=summary.definition;
    assert.equal(definition.protocol_uuid,this.pinId);assert.equal(definition.project_uuid,a.project);
    assert.equal(definition.initial_revision_uuid,this.mainRevision);
    assert.deepEqual(definition.query,{version:1,all:[{field:'EpochBlock.protocol_name',operator:'eq',value:PROTOCOL}]});
    assert.equal(summary.binding.revision_uuid,this.mainRevision);assert.equal(summary.counts.epochs,63);
    if(this.binding!==undefined)assert.equal(summary.binding.version,this.binding);
    const page=await a.api(`/api/protocols/${this.pinId}/epochs?offset=0&limit=80`);
    assert.equal(page.total,63);exactMembership(page.epochs.map(row=>row.epoch_uuid),ids(a.oracle),'Main readback');
    assert.equal(page.expected_binding_version,summary.binding.version);text(page.query_revision);
    return {binding:summary.binding.version,query_revision:page.query_revision,epoch_ids:ids(a.oracle)};
  }
  async openMain(label,coldStart) {
    const a=this.a,cold=label==='reopened-main';
    const session=a.session,page=a.page;
    if(cold){
      assert.ok(this.phase==='main-entry'&&Number.isSafeInteger(coldStart)&&coldStart>=0&&coldStart<=this.sequence);
      assert.ok(a.firstSession&&session&&session!==a.firstSession&&!this.frozenWindowActive,'Cold Main needs a new service session');
      assert.ok(this.completedMainSelection?.label==='main-return'&&this.completedMainSelection.session===a.firstSession&&
        this.completedMainSelection.page!==page,'Cold Main needs a new renderer after Main return');
    }
    this.phase=cold?'main-entry':'main';
    await showProjectSidebar(a.page);
    const after=this.sequence;
    const pin=a.page.locator(`[data-protocol-shortcut="${this.pinId}"]:visible button.protocol-nav`);
    await pin.click();await a.poll(async()=>await pin.getAttribute('aria-current')==='page');
    if(cold){
      assert.ok(a.session===session&&a.page===page);
      const proof=await this.mainReady(label,coldStart,after);
      assert.ok(a.session===session&&a.page===page&&!this.frozenWindowActive);
      this.phase='main';return proof;
    }
    await a.page.getByRole('tab',{name:'Inspect',exact:true}).click();
    await a.page.getByRole('button',{name:'Split tree',exact:true}).click();
    await a.waitForHierarchyReady();
  }
  assertMouseScope(action) {
    const run=this.branchNavigation,a=this.a;
    assert.ok(run&&action.run===run&&run.label==='frozen-first'&&run.method==='click'&&
      this.frozenWindowActive&&this.phase==='frozen-browse'&&a.page===run.page&&a.session===run.session&&
      this.context===run.context&&this.contextRecord===run.contextRecord&&this.pinId===run.protocol&&
      this.binding===run.context.expected_binding_version&&this.second.oracle.cells.includes(action.cell),
      'Cell display requires the current frozen mouse visit');
    assert.deepEqual(a.receipt.failures,[]);
  }
  admitCellDisplay(request,url,page) {
    const action=this.mouseAction;
    assert.ok(action&&!action.read,'Unarmed or duplicate cell annotation request');
    this.assertMouseScope(action);
    const {run,cell}=action;
    assert.ok(page===run.page&&request.frame()===page.mainFrame()&&request.method()==='GET'&&request.url()===new URL(page.url()).origin+
      '/api/epochs/'+cell.epoch_ids[0]+'/annotations'&&!this.a.controllerReads.has(url.pathname)&&
      request.postDataBuffer()===null&&!request.redirectedFrom(),'Unexpected cell annotation request');
    const leaf=this.requestObservations.find(row=>row.request_id>action.after&&row.page===page&&row.session_id===run.session&&
      row.phase==='frozen-browse'&&row.frozen_window&&!row.controller_read&&row.method==='POST'&&
      row.path==='/api'+run.context.root+'/tree/page'&&row.posted?.revision===action.revision&&
      row.posted.candidate_scope_revision===run.context.candidate_scope_revision&&row.posted.offset===0&&
      isDeepStrictEqual(row.posted.path,action.leafPath));
    assert.ok(leaf,'Cell display lacks a preceding candidate leaf request');action.leaf=leaf;
    return action;
  }
  cellDisplayProof(action) {
    this.assertMouseScope(action);
    const {run,read,leaf,cell}=action,context=run.context;
    assert.ok(read&&leaf&&action.after<leaf.request_id&&leaf.request_id<read.request_id);
    for(const row of [leaf,read]){
      assert.ok(row.page===run.page&&row.session_id===run.session&&row.phase==='frozen-browse'&&row.frozen_window&&!row.controller_read);
      assert.equal(row.transport_state,'finished');assert.equal(row.completion.status,200);
      assert.match(row.completion.sha256,/^[0-9a-f]{64}$/);
    }
    assert.ok(read.cell_display&&read.response_seen&&read.http_status===200&&read.method==='GET'&&
      read.url===new URL(run.page.url()).origin+'/api/epochs/'+cell.epoch_ids[0]+'/annotations');
    assert.ok(frozenRead(leaf.completion,context,run.protocol));
    const value=leaf.completion.value,count=cell.epoch_ids.length;
    assert.ok(isDeepStrictEqual(leaf.posted,{candidate_scope_revision:context.candidate_scope_revision,
      counts_only:true,filters:{},splits:'date,cell,block',path:action.leafPath,offset:0,limit:60,revision:action.revision}),
      'Unexpected candidate leaf request');
    assert.equal(value.kind,'epochs');assert.equal(value.offset,0);assert.equal(value.limit,60);
    assert.equal(value.revision,action.revision);assert.equal(value.expected_binding_version,context.expected_binding_version);
    assert.deepEqual(value.path,action.leafPath);assert.equal(value.total,count);assert.equal(value.total_epochs,63);
    assert.deepEqual(value.epochs.map(row=>row.epoch_uuid),cell.epoch_ids.slice(0,60));
    assert.ok(value.epochs.every(row=>row.cell_uuid===cell.uuid));
    assert.ok(isDeepStrictEqual(read.completion.value,{epoch_uuid:cell.epoch_ids[0],cell_uuid:cell.uuid,
      cell_tags:[],epoch_tags:[],effective_tags:[],revisions:{cell:{},epoch:{}},cell_epoch_count:count}),
      'Unexpected shared annotation display response');
    return {role:'shared-cell-annotation-display',action:'click',session_id:run.session,page_id:this.diagnostics.page(run.page),
      protocol_uuid:run.protocol,candidate_revision_uuid:context.candidate_revision_uuid,candidate_scope_revision:context.candidate_scope_revision,
      binding_version:context.expected_binding_version,tree_revision:value.revision,cell_path:action.leafPath.slice(0,-1),
      cell_uuid:cell.uuid,epoch_uuid:cell.epoch_ids[0],matching_epochs:value.total,cell_epoch_count:count,
      leaf_request_id:leaf.request_id,leaf_status:200,leaf_sha256:leaf.completion.sha256,
      display_request_id:read.request_id,display_status:200,display_sha256:read.completion.sha256};
  }
  async clickFrozenCell(run,branch,cell,date,revision,cellPath,remaining) {
    const a=this.a,summary=run.contextRecord.value.bootstrap.page.cells.find(row=>row.cell_uuid===cell.uuid);
    assert.equal(summary.date,date);assert.equal(summary.label||summary.cell_label,cell.label);
    assert.equal(summary.epochs,cell.epoch_ids.length);
    assert.ok(!this.mouseAction&&run.displays.length<2&&!run.displays.some(item=>item.cell===cell));
    assert.ok(await branch.isVisible()&&await branch.isEnabled()&&await branch.getAttribute('aria-expanded')==='false');
    const action={run,cell,revision,after:this.sequence,
      leafPath:[...cellPath,digest(JSON.stringify({field:'block',present:true,value:cell.block_uuid}))]};
    this.assertMouseScope(action);
    this.mouseAction=action;
    try{
      await branch.click({timeout:remaining()});
      await a.poll(async()=>{
        this.assertMouseScope(action);
        if(!action.read)return false;
        for(const row of [action.leaf,action.read]){
          assert.notEqual(row.transport_state,'failed','Cell observation transport failed');
          if(row.transport_state!=='finished'||!row.completion)return false;
        }
        return true;
      },{timeout:remaining()});
      this.frozenStage='cell-display';
      const proof=this.cellDisplayProof(action);
      const aside=run.browser.locator('aside.inspection-metadata[aria-label="Selection details"]:visible');
      const tags=aside.locator('section.annotation-tags[aria-label="Shared cell and epoch tags"]:visible');
      const shown=async locator=>await locator.count()===1&&await locator.isVisible();
      const exact=async(locator,expected)=>await shown(locator)&&(await locator.textContent({timeout:remaining()})).trim()===expected;
      await a.poll(async()=>{
        this.assertMouseScope(action);
        assert.ok(await run.browser.isVisible()&&await branch.isVisible());
        assert.equal(await run.browser.locator('[role="alert"]:visible').count(),0);
        return await branch.getAttribute('aria-expanded')==='true'&&await shown(aside)&&
          await shown(aside.getByRole('heading',{name:'Cell details',exact:true}))&&
          await exact(aside.locator('.metadata-panel-header > div > span'),date+' · '+cell.label)&&
          await exact(aside.locator('.metadata-key-facts dt:text-is("Matching epochs") + dd'),String(summary.epochs))&&
          await shown(tags)&&await shown(tags.getByRole('combobox',{name:'Tag cell',exact:true}))&&
          !await tags.locator('[role="status"]:visible').count()&&
          await exact(tags.locator('.annotation-scope-note'),`Tags apply to ${summary.epochs} epochs in this cell.`)&&
          await exact(tags.locator('.annotation-group > span'),'Cell tags')&&await exact(tags.locator('.annotation-group > div'),'None');
      },{timeout:remaining()});
      action.proof={...proof,cell_details_visible:true,matching_count_visible:true,annotation_count_visible:true,cell_tags_empty:true};
      await this.save(run.label+'-cell-display-'+(run.displays.length+1),action.proof);
      run.displays.push(action);
    }finally{this.mouseAction=null;}
  }
  auditCellDisplays(after) {
    const run=this.branchNavigation;
    const displayRows=this.requestObservations.filter(row=>row.request_id>after&&row.cell_display);
    if(!run){assert.equal(displayRows.length,0);return new Set();}
    assert.ok(!this.mouseAction&&run.page===this.a.page&&run.session===this.a.session&&this.context===run.context);
    assert.equal(run.method,run.label==='frozen-first'?'click':'ArrowRight');
    const expected=run.label==='frozen-first'?this.second.oracle.cells:[];
    assert.ok(run.keys.every(key=>key.key===run.method));
    if(expected.length)assert.deepEqual(run.keys.filter(key=>key.field==='cell').map(key=>key.value),expected.map(cell=>cell.uuid));
    assert.equal(displayRows.length,expected.length);assert.equal(run.displays.length,expected.length);
    if(!expected.length)assert.ok(run.keys.some(key=>key.key==='ArrowRight'),'Keyboard expansion required');
    const completed=new Set();
    for(const [index,action] of run.displays.entries()){
      assert.ok(action.cell===expected[index]&&action.read===displayRows[index]&&action.proof.cell_details_visible);
      const audited=this.cellDisplayProof(action);
      for(const key of Object.keys(audited))assert.deepEqual(action.proof[key],audited[key]);
      completed.add(action.read.completion);
    }
    return completed;
  }
  async expandPageBranch(oracle,identity) {
    const a=this.a;
    if(oracle===a.oracle){assert.ok(!this.frozenWindowActive);return a.expandTo(identity);}
    const run=this.branchNavigation;
    assert.ok(oracle===this.second.oracle&&run,'Expected current frozen fixture');
    const epoch=oracle.epochs.find(item=>item.uuid===identity);assert.ok(epoch);
    uuid(epoch.cell_uuid);uuid(epoch.block_uuid);
    const date=/^(\d{2})\/(\d{2})\/(\d{4}) /.exec(epoch.start_time);assert.ok(date);
    const path=[['date',date[3]+'-'+date[1]+'-'+date[2]],['cell',epoch.cell_uuid],['block',epoch.block_uuid]];
    assert.ok(['click','ArrowRight'].includes(run.method));
    assert.ok(this.frozenWindowActive&&this.phase==='frozen-browse');
    const end=Date.now()+a.budget(30000);
    const remaining=()=>{const left=end-Date.now();assert.ok(left>0,'Frozen branch navigation deadline');return Math.min(left,a.budget(30000));};
    const ready=async()=>{
      assert.equal(this.phase,'frozen-browse');assert.equal(this.frozenWindowActive,true);
      assert.ok(a.page===run.page&&a.session===run.session&&this.context===run.context&&this.pinId===run.protocol);
      assert.deepEqual(a.receipt.failures,[]);
      await a.waitForHierarchyReady({timeout:remaining()});
      assert.equal(await run.browser.count(),1);assert.ok(await run.browser.isVisible());
      assert.equal(await run.browser.getByRole('button',{name:'Split tree',exact:true}).getAttribute('aria-pressed'),'true');
      const tree=run.browser.getByRole('tree',{name:'Recording hierarchy',exact:true});
      assert.equal(await tree.count(),1);assert.ok(await tree.isVisible());return tree;
    };
    this.frozenStage='hierarchy-owner';
    let level=await ready();const ancestors=[];
    for(const [field,value] of path){
      // branchTooltip supplies the source value, unlike the potentially repeated label.
      const source='Source value: '+JSON.stringify(value);
      this.frozenStage=field+'-button';
      ancestors.push(digest(JSON.stringify({field,present:true,value})));
      // Playwright's nested relative :has did not preserve the branch
      // match. Descend only through this exact button's own child group.
      const branch=level.locator(`:scope > li.ht-branch > button[aria-expanded][title^="Field: ${field}"][title*='${source}']`);
      const verify=async()=>{
        assert.equal(await branch.count(),1,'Expected one frozen '+field+' branch button');
        assert.ok(await branch.isVisible()&&await branch.isEnabled(),'Frozen '+field+' branch is not actionable');
        const parts=(await branch.getAttribute('title')).split('\n');
        assert.equal(parts[0],'Field: '+field);assert.ok(parts.includes(source));
      };
      await verify();
      const expanded=await branch.getAttribute('aria-expanded');
      if(expanded!=='true'){
        assert.equal(expanded,'false');assert.ok(run.keys.length<8,'Frozen expansion limit');
        this.frozenStage=field+'-receipt';
        const record=await a.poll(()=>{
          assert.deepEqual(a.receipt.failures,[]);
          const read=this.requestObservations.filter(row=>row.session_id===run.session&&row.page===run.page&&
            !row.controller_read&&row.frozen_window&&row.method==='POST'&&
            (row.phase==='frozen-browse'||run.method==='ArrowRight'&&row.phase==='frozen-open')&&
            row.path==='/api'+run.context.root+'/tree/page'&&row.posted.candidate_scope_revision===run.context.candidate_scope_revision&&
            row.completion&&[row.completion.value,...(row.completion.value.ancestor_pages||[])].some(parent=>parent.kind==='branches'&&
              parent.branches.some(node=>node.value===value&&isDeepStrictEqual(node.path,ancestors)))).at(-1);
          if(!read||read.transport_state==='pending')return false;
          assert.equal(read.transport_state,'finished');return read.completion;
        },{timeout:remaining()});
        assert.ok(frozenRead(record,run.context,run.protocol));
        assert.equal(record.posted.splits,'date,cell,block');assert.match(record.sha256,/^[a-f0-9]{64}$/);
        await verify();assert.equal(await branch.getAttribute('aria-expanded'),'false');
        const parent=[record.value,...(record.value.ancestor_pages||[])].find(item=>item.kind==='branches'&&isDeepStrictEqual(item.path,ancestors.slice(0,-1)));
        assert.ok(parent);assert.deepEqual(parent.split_order,['date','cell','block']);
        assert.equal(parent.depth,ancestors.length-1);assert.equal(parent.total_epochs,63);
        assert.equal(parent.expected_binding_version,this.binding);assert.match(parent.revision,/^[0-9a-f]{64}$/);
        const cell=oracle.cells.find(item=>item.uuid===epoch.cell_uuid);
        const node=parent.branches.find(item=>item.key===ancestors.at(-1));
        assert.deepEqual(node.path,ancestors);assert.equal(node.value,value);assert.equal(node.count,field==='date'?63:cell.epoch_ids.length);
        if(field==='cell')assert.ok((await branch.locator('.ht-value').textContent()).includes(cell.label));
        if(field==='date')assert.ok((await branch.locator('.ht-value').textContent()).includes(value));
        this.frozenStage=field+'-action';
        if(run.method==='ArrowRight')await branch.press('ArrowRight',{timeout:remaining()});
        else if(field==='cell')await this.clickFrozenCell(run,branch,cell,path[0][1],parent.revision,ancestors,remaining);
        else await branch.click({timeout:remaining()});
        await a.poll(async()=>await branch.getAttribute('aria-expanded')==='true',{timeout:remaining()});
        this.frozenStage=field+'-expanded';
        await ready();await verify();assert.equal(await branch.getAttribute('aria-expanded'),'true');
        run.keys.push({field,value,epoch_uuid:identity,request_id:record.request_id,response_sha256:record.sha256,key:run.method,before:false,after:true});
      }
      this.frozenStage=field+'-children';
      level=branch.locator('xpath=..').locator(':scope > ul.ht-children[role="group"]');
      assert.equal(await level.count(),1,'Expected one frozen '+field+' child group');
      assert.ok(await level.isVisible(),'Frozen '+field+' child group is hidden');
    }
    this.frozenStage='target-leaf';
    const leaf=level.locator(`:scope > li.ht-leaf > button[data-epoch-uuid="${identity}"]`);
    const target=oracle.cells.find(item=>item.uuid===epoch.cell_uuid);
    // Collapse all can retain the previously displayed last page. Only its
    // exact visible B tail may authorize ordinary backward paging.
    if(!await leaf.count()&&identity===target.epoch_ids[0]&&target.epoch_ids.length===61){
      const tail=level.locator(`:scope > li.ht-leaf > button[data-epoch-uuid="${target.epoch_ids[60]}"]`);
      assert.equal(await tail.count(),1);assert.ok(await tail.isVisible()&&await tail.isEnabled());
      const previous=tail.locator('xpath=../..').getByRole('button',{name:'Previous Epochs page',exact:true});
      assert.equal(await previous.count(),1);assert.ok(await previous.isVisible()&&await previous.isEnabled());
      await previous.click({timeout:remaining()});await ready();
      await a.poll(async()=>await leaf.count()===1&&await leaf.isVisible(),{timeout:remaining()});
    }
    assert.equal(await leaf.count(),1);assert.ok(await leaf.isVisible()&&await leaf.isEnabled());remaining();
  }
  async browseFrozenList(browser,context,after) {
    const a=this.a,oracle=this.second.oracle,page=a.page,session=a.session;
    const active=async()=>{
      assert.ok(this.phase==='frozen-browse'&&this.frozenWindowActive&&this.context===context);
      assert.ok(a.page===page&&a.session===session);assert.deepEqual(a.receipt.failures,[]);
      assert.equal(await browser.count(),1);assert.ok(await browser.isVisible());
      assert.equal(await browser.getByRole('button',{name:'Epochs',exact:true}).getAttribute('aria-pressed'),'true');
      assert.equal(await browser.locator('[role="alert"]:visible, .incoming-selection-switch[aria-checked="true"]').count(),0);
    };
    await this.listDates(browser);await active();
    const cells=browser.locator('details.cell-tree-cell');await a.poll(async()=>await cells.count()===2);
    const position=browser.locator('.epoch-navigation:visible > span:visible');
    const focused=ordinal=>a.poll(async()=>await position.count()===1&&await position.textContent()===`Epoch ${ordinal} of 63 matching epochs`);
    // A focused cell summary targets Whole cell tags. Open the other cell
    // first, then move focus by ordinary row click before opening the first.
    await focused(61);
    const receipts=[];
    const open=async cell=>{
      await active();
      const branch=cells.filter({has:page.getByText(cell.label,{exact:true})});
      assert.equal(await branch.count(),1);
      const summary=branch.locator(':scope > summary');
      assert.ok(await summary.isVisible()&&await summary.isEnabled());
      if(await branch.getAttribute('open')===null)await summary.click();
      const rows=branch.locator('.cell-tree-epoch');
      const inspectRow=async ordinal=>{
        await active();
        assert.notEqual(await branch.getAttribute('open'),null);
        const label=await summary.getAttribute('aria-label');
        assert.ok(label&&label.includes(cell.label));
        const button=rows.nth(ordinal-1).locator(':scope > button[aria-label^="Inspect "]');
        assert.equal(await button.count(),1);assert.ok(await button.isVisible()&&await button.isEnabled());
        assert.equal(await button.getAttribute('aria-label'),'Inspect '+label+' epoch '+ordinal);
        return button;
      };
      for(let offset=0;offset<cell.epoch_ids.length;offset+=60){
        let beforeScroll;
        if(offset){
          // CellEpochPage removes the tail button as soon as it intersects
          // the list margin or gains focus. Scroll the stable last row once.
          assert.equal(offset,60);assert.equal(cell,oracle.cells[0]);
          const row=await inspectRow(60);
          beforeScroll=this.sequence;
          await row.scrollIntoViewIfNeeded();
          await active();
        }
        const record=await a.poll(()=>{
          assert.deepEqual(a.receipt.failures,[]);
          const read=this.requestObservations.filter(row=>row.request_id>after&&row.session_id===session&&row.page===page&&
            ['frozen-open','frozen-browse'].includes(row.phase)&&row.frozen_window&&!row.controller_read&&row.method==='GET'&&row.path==='/api'+context.root+'/epochs'&&
            new URL(row.url).searchParams.get('cell_uuid')===cell.uuid&&new URL(row.url).searchParams.get('offset')===String(offset)).at(-1);
          if(!read||read.transport_state==='pending')return false;
          assert.equal(read.transport_state,'finished');return read.completion;
        });
        assert.ok(frozenRead(record,context,this.pinId));
        const query=new URL(record.url).searchParams;
        assert.equal(query.size,4);
        assert.deepEqual(Object.fromEntries(query),{candidate_scope_revision:context.candidate_scope_revision,
          cell_uuid:cell.uuid,limit:'60',offset:String(offset)});
        assert.equal(record.value.offset,offset);
        const expected=cell.epoch_ids.slice(offset,offset+60);
        assert.deepEqual(frozenListWitness(record,context,oracle),expected);
        assert.equal(record.value.expected_binding_version,context.expected_binding_version);
        assert.match(record.sha256,/^[a-f0-9]{64}$/);
        await a.poll(async()=>await rows.count()>=offset+expected.length);
        if(offset){await inspectRow(60);await inspectRow(61);}
        receipts.push({cell_uuid:cell.uuid,offset,count:expected.length,request_id:record.request_id,response_sha256:record.sha256,
          ...(offset?{scroll_row:60,rows_after_scroll:await rows.count(),request_before_scroll:record.request_id<=beforeScroll}:{})});
      }
      assert.equal(await rows.count(),cell.epoch_ids.length);
      assert.equal(await branch.locator('.incoming-selection-switch[aria-checked="false"]').count(),cell.epoch_ids.length);
      return branch;
    };
    const other=await open(oracle.cells[1]);
    const first=other.locator('.cell-tree-epoch > button[aria-label^="Inspect "]').first();
    assert.ok(await first.isVisible()&&await first.isEnabled());assert.match(await first.getAttribute('aria-label'),/ epoch 1$/);
    await first.click();await focused(62);
    const current=other.locator('.cell-tree-epoch > button[aria-current="true"]');
    const verifyFocus=async()=>{
      await active();assert.equal(await current.count(),1);assert.ok(await current.isVisible());
      assert.match(await current.getAttribute('aria-label'),/ epoch 1$/);
    };
    await verifyFocus();await open(oracle.cells[0]);await verifyFocus();await focused(62);
    assert.equal(await browser.locator('.cell-tree-epoch .incoming-selection-switch[aria-checked="false"]').count(),63);
    return {session_id:session,focus_epoch_uuid:oracle.cells[1].epoch_ids[0],focus_position:62,unselected_epochs:63,pages:receipts};
  }
  async selectedMainTree(run) {
    const a=this.a;
    assert.ok(this.phase==='main'&&!this.frozenWindowActive&&a.page===run.page&&a.session===run.session&&
      a.project===run.project&&this.pinId===run.protocol&&this.binding===run.binding&&a.oracle===run.oracle,
      'Selected Main owner changed');
    assert.deepEqual(a.receipt.failures,[]);
    const panel=run.page.locator('[data-retained-panel="inspect"][data-retained-panel-active="true"]:visible');
    const pin=run.page.locator(`[data-protocol-shortcut="${run.protocol}"]:visible button.protocol-nav`);
    assert.equal(await panel.count(),1);assert.equal(await pin.getAttribute('aria-current'),'page');
    assert.equal(await panel.getByRole('button',{name:'Split tree',exact:true}).getAttribute('aria-pressed'),'true');
    assert.equal(await panel.locator('[role="alert"]:visible, .ht-preparation:visible').count(),0);
    const tree=panel.getByRole('tree',{name:'Recording hierarchy',exact:true});
    assert.equal(await tree.count(),1);assert.ok(await tree.isVisible());
    const bar=run.bar;
    assert.equal(await bar.count(),1,'Current selection disappeared');assert.ok(await bar.isVisible());
    for(const metric of ['63 epochs selected','2 selected cells']){
      const badge=bar.getByLabel(metric,{exact:true});
      assert.equal(await badge.count(),1,'Missing '+metric);assert.ok(await badge.isVisible(),'Hidden '+metric);
    }
    const reads=this.requestObservations.filter(row=>row.request_id>run.after&&row.page===run.page&&row.session_id===run.session&&
      !row.controller_read&&row.path===`/api/protocols/${run.protocol}/epochs`&&new URL(row.url).searchParams.get('selection_receipt')==='true');
    assert.deepEqual(reads.map(row=>row.request_id).sort((x,y)=>x-y),[...run.complete.request_ids].sort((x,y)=>x-y),'Select all requests changed');
    assert.ok(reads.every(row=>row.phase==='main'&&row.transport_state==='finished'&&row.completion),'Incomplete Select all transport');
    assert.deepEqual(completeSelection(reads.map(row=>row.completion),run.oracle,run.binding,run.complete.query_revision),run.complete);
    return tree;
  }
  async expandSelectedMain(run,cell) {
    const a=this.a,epoch=run.oracle.epochs.find(row=>row.uuid===cell.epoch_ids[0]);
    assert.equal(epoch.cell_uuid,cell.uuid);uuid(cell.uuid);
    const date=/^(\d{2})\/(\d{2})\/(\d{4}) /.exec(epoch.start_time);assert.ok(date);
    const path=[['date',date[3]+'-'+date[1]+'-'+date[2]],['protocol',PROTOCOL],['cell',cell.uuid]];
    const end=Date.now()+a.budget(30000);
    const remaining=()=>{const left=end-Date.now();assert.ok(left>0,'Selected Main navigation deadline');return Math.min(left,a.budget(30000));};
    let level=await this.selectedMainTree(run);
    for(const [field,value] of path){
      run.stage=field;
      const source='Source value: '+JSON.stringify(value);
      const button=level.locator(`:scope > li.ht-branch > button[aria-expanded][title^="Field: ${field}"][title*='${source}']`);
      const verify=async()=>{
        assert.equal(await button.count(),1,'Expected one selected Main '+field+' branch');
        assert.ok(await button.isVisible()&&await button.isEnabled());
        const parts=(await button.getAttribute('title')).split('\n');
        assert.equal(parts[0],'Field: '+field);assert.ok(parts.includes(source));
      };
      await verify();
      if(await button.getAttribute('aria-expanded')!=='true'){
        assert.equal(await button.getAttribute('aria-expanded'),'false');assert.ok(run.keys.length<12);
        await button.press('ArrowRight',{timeout:remaining()});
        await a.poll(async()=>await button.getAttribute('aria-expanded')==='true',{timeout:remaining()});
        await a.waitForHierarchyReady({timeout:remaining()});
        await this.selectedMainTree(run);await verify();assert.equal(await button.getAttribute('aria-expanded'),'true');
        run.keys.push({field,value,key:'ArrowRight',before:false,after:true});
      }
      level=button.locator('xpath=..').locator(':scope > ul.ht-children[role="group"]');
      assert.equal(await level.count(),1);assert.ok(await level.isVisible());remaining();
    }
    run.stage='leaf';
    // A reopened branch can retain its last page. Only the exact cell start
    // or its one-row tail may be used by the ordinary paging controls.
    const first=level.locator(`:scope > li.ht-leaf > button[data-epoch-uuid="${cell.epoch_ids[0]}"]`);
    const tail=cell.epoch_ids.length>60?level.locator(`:scope > li.ht-leaf > button[data-epoch-uuid="${cell.epoch_ids[60]}"]`):null;
    assert.equal(await first.count()+(tail?await tail.count():0),1,'Unexpected selected Main branch page');
  }
  async treePage(oracle,cellIndex,offset,selected=null) {
    if(!selected)return this.readTreePage(oracle,cellIndex,offset);
    Object.assign(selected,{index:cellIndex,offset,stage:'owner',rows:null});
    try{
      assert.ok(oracle===selected.oracle,'Selection fixture changed');
      await this.a.waitForHierarchyReady();
      await this.selectedMainTree(selected);
      const rows=await this.readTreePage(oracle,cellIndex,offset,selected);
      selected.stage='badges';await this.selectedMainTree(selected);
      return rows;
    }catch(error){this.diagnostics.selectedPageFailure(selected,error);throw error;}
  }
  async readTreePage(oracle,cellIndex,offset,selected=null) {
    if(this.frozenWindowActive)this.frozenStage='tree-page';
    const a=this.a,cell=oracle.cells[cellIndex],expected=cell.epoch_ids.slice(offset,offset+60);
    assert.ok(expected.length);
    const ready=async()=>{const tree=await a.waitForHierarchyReady();return selected?this.selectedMainTree(selected):tree;};
    let tree=await ready(),leaf=tree.locator(`[data-epoch-uuid="${expected[0]}"]`);
    if(selected&&!await leaf.count()){
      const first=tree.locator(`[data-epoch-uuid="${cell.epoch_ids[0]}"]`);
      const tail=cell.epoch_ids.length>60?tree.locator(`[data-epoch-uuid="${cell.epoch_ids[60]}"]`):null;
      if(!await first.count()&&(!tail||!await tail.count()))await this.expandSelectedMain(selected,cell);
      selected.stage='paging';tree=await this.selectedMainTree(selected);
      leaf=tree.locator(`[data-epoch-uuid="${expected[0]}"]`);
    }
    if(!await leaf.count()&&offset===0) {
      const tail=tree.locator(`[data-epoch-uuid="${cell.epoch_ids[60]}"]`);
      if(await tail.count())await tail.locator('xpath=../..').getByRole('button',{name:'Previous Epochs page',exact:true}).click();
      else {assert.ok(!selected,'Selected Main start missing');await this.expandPageBranch(oracle,expected[0]);}
    } else if(!await leaf.count()) {
      if(!selected)await this.expandPageBranch(oracle,cell.epoch_ids[0]);
      tree=await ready();
      await tree.locator(`[data-epoch-uuid="${cell.epoch_ids[0]}"]`).locator('xpath=../..').getByRole('button',{name:'Next Epochs page',exact:true}).click();
    }
    await a.poll(async()=>{
      tree=await ready();leaf=tree.locator(`[data-epoch-uuid="${expected[0]}"]`);
      return await leaf.count()===1&&await leaf.isVisible()&&await leaf.isEnabled();
    });
    const rows=await leaf.locator('xpath=../..').locator('[data-epoch-uuid]').evaluateAll(nodes=>nodes.map(node=>({
      uuid:node.dataset.epochUuid,selected:node.classList.contains('selected'),
      aria_selected:node.closest('[role="treeitem"]')?.getAttribute('aria-selected')==='true',disabled:node.disabled})));
    if(selected){selected.stage='rows';selected.rows=rows;}
    exactMembership(rows.map(row=>row.uuid),expected,'Visible tree page');
    if(selected)assert.ok(rows.every(row=>row.selected&&row.aria_selected&&!row.disabled));
    return rows;
  }
  async live(label,coldStart) {
    if(label==='reopened-main')await this.captureColdBootstrap(coldStart);
    const a=this.a,coldEntry=await this.openMain(label,coldStart);
    const before=await this.mainSnapshot();
    await this.treePage(a.oracle,0,0);
    await a.page.locator(`.hierarchy-tree:visible [data-epoch-uuid="${a.oracle.epochs[59].uuid}"]`).click();
    await this.treePage(a.oracle,0,60);
    await a.page.locator(`.hierarchy-tree:visible [data-epoch-uuid="${a.oracle.epochs[60].uuid}"]`).click({modifiers:['Shift']});
    const bar=a.page.getByRole('status',{name:'Current selection',exact:true});await bar.waitFor();
    const after=this.sequence;await bar.getByRole('button',{name:'Select all',exact:true}).click();
    await bar.getByLabel('63 epochs selected',{exact:true}).waitFor();await bar.getByLabel('2 selected cells',{exact:true}).waitFor();
    const pages=await a.poll(()=>{
      const matches=this.current(after).filter(row=>row.path===`/api/protocols/${this.pinId}/epochs`&&new URL(row.url).searchParams.get('selection_receipt')==='true');
      return matches.length>=2?matches:false;
    });
    const complete=completeSelection(pages,a.oracle,before.binding,before.query_revision),witness=[];
    const navigation={label,bar,after,complete,session:a.session,page:a.page,project:a.project,protocol:this.pinId,
      oracle:a.oracle,binding:this.binding,keys:[]};
    await a.poll(()=>this.requestObservations.filter(row=>complete.request_ids.includes(row.request_id)).every(row=>row.transport_state!=='pending'));
    for(const [cell,offset] of [[0,0],[0,60],[1,0]])witness.push(await this.treePage(a.oracle,cell,offset,navigation));
    const focusProof=await this.moveSelectionFocus();
    const next=a.oracle.epochs[61];
    const listCollapse=await this.collapseLiveList(label,focusProof,bar,before.query_revision);
    const priorFocus=(await this.treePage(a.oracle,0,60,navigation))[0];
    const defocused={...priorFocus,focused_epoch_uuid:next.uuid};
    await bar.getByLabel('63 epochs selected',{exact:true}).waitFor();
    const selected=selectedWitness(witness,a.oracle,defocused);
    await this.save(label+'-selected-dom',{pages:witness,defocused,focus_proof:focusProof,selected_branch_keys:navigation.keys,list_collapse:listCollapse,selected_epoch_uuids:selected,...complete});
    await bar.getByRole('button',{name:'Deselect all',exact:true}).click();await bar.waitFor({state:'hidden'});
    const trace=await this.trace(a.oracle,a.fixtureReceipt.h5_sha256);
    this.completedMainSelection={label,after,complete,session:navigation.session,page:navigation.page,project:navigation.project,
      protocol:navigation.protocol,oracle:navigation.oracle,binding:navigation.binding,revision:this.mainRevision};
    await a.screenshot(label);return {...(coldEntry?{cold_main_entry:coldEntry}:{}),complete_selection:complete,visible_selected_epoch_ids:selected,selected_branch_keys:navigation.keys,list_collapse:listCollapse,trace};
  }
  async listDates(browser) {
    const dates=browser.locator('details.cell-tree-date');
    await this.a.poll(async()=>await dates.count()===1);
    if(await dates.getAttribute('open')===null)await dates.locator(':scope > summary').click();
  }
  async moveSelectionFocus() {
    const a=this.a,cell=a.oracle.cells[1],before=this.sequence;
    // SelectionOverview intentionally hides the trace/navigation buttons.
    // Open the OTHER cell while focus is still in cell A; its disclosure is
    // browse-only. Then the documented inspector key moves focus without
    // clearing targets. A current-row DOM marker proves the focus moved.
    const inspector=a.page.locator('.epoch-inspector-mode:visible');assert.equal(await inspector.count(),1);
    await inspector.getByRole('button',{name:'Epochs',exact:true}).click();await this.listDates(inspector);
    const branch=inspector.locator('details.cell-tree-cell').filter({has:a.page.getByText(cell.label,{exact:true})});
    assert.equal(await branch.count(),1);
    if(await branch.getAttribute('open')===null)await branch.locator(':scope > summary').click();
    const receipt=await this.response(before,row=>row.path===`/api/protocols/${this.pinId}/epochs`&&row.method==='GET'&&
      new URL(row.url).searchParams.get('cell_uuid')===cell.uuid&&row.value.offset===0);
    assert.equal(receipt.status,200);assert.equal(receipt.value.total,2);
    assert.equal(receipt.value.expected_binding_version,this.binding);
    assert.deepEqual(receipt.value.epochs.map(row=>row.epoch_uuid),cell.epoch_ids);
    assert.ok(receipt.value.epochs.every(row=>row.cell_uuid===cell.uuid));
    await inspector.press('ArrowDown');
    const current=branch.locator('.cell-tree-epoch > button[aria-current="true"]');
    await a.poll(async()=>await current.count()===1&&await current.locator('strong').textContent()==='1');
    assert.match(await current.getAttribute('aria-label'),/ epoch 1$/);
    return {focused_epoch_uuid:cell.epoch_ids[0],cell_uuid:cell.uuid,visible_cell_row:1,
      renderer_page_request_id:receipt.request_id,keyboard_action:'ArrowDown'};
  }
  async collapseLiveList(label,focus,bar,queryRevision) {
    const a=this.a,page=a.page,session=a.session,protocol=this.pinId,cell=a.oracle.cells[1];
    assert.ok(['live-first','main-return','reopened-main'].includes(label));
    assert.equal(focus.cell_uuid,cell.uuid);assert.equal(focus.focused_epoch_uuid,cell.epoch_ids[0]);
    const read=this.requestObservations.find(row=>row.request_id===focus.renderer_page_request_id);
    assert.ok(read&&read.page===page&&read.session_id===session&&!read.controller_read&&!read.frozen_window);
    assert.equal(read.phase,'main');assert.equal(read.method,'GET');assert.equal(read.path,`/api/protocols/${protocol}/epochs`);
    await a.poll(()=>read.transport_state!=='pending');
    const receipt=auxiliaryCellRead(read,a.oracle,queryRevision,this.binding);
    assert.equal(receipt.cell_uuid,cell.uuid);assert.equal(receipt.offset,0);
    const panel=page.locator('[data-retained-panel="inspect"][data-retained-panel-active="true"]:visible');
    const inspector=panel.locator('.epoch-inspector-mode:visible');
    const button=name=>inspector.getByRole('button',{name,exact:true});
    const list=inspector.locator('.tree-scroll[aria-label="Date, cell and epoch overview"]:visible');
    const visible=async control=>{assert.equal(await control.count(),1);assert.ok(await control.isVisible());};
    const selected=async()=>{
      assert.equal(this.phase,'main');assert.ok(!this.frozenWindowActive);assert.deepEqual(a.receipt.failures,[]);
      assert.equal(a.page,page);assert.equal(a.session,session);assert.equal(this.pinId,protocol);
      await visible(panel);await visible(inspector);
      const pin=page.locator(`[data-protocol-shortcut="${protocol}"]:visible button.protocol-nav`);
      await visible(pin);assert.equal(await pin.getAttribute('aria-current'),'page');
      assert.equal(await panel.locator('[role="alert"]:visible, .ht-preparation:visible').count(),0);
      await visible(bar);
      for(const metric of ['63 epochs selected','2 selected cells'])await visible(bar.getByLabel(metric,{exact:true}));
    };
    const snapshot=async()=>{
      await selected();await visible(list);
      assert.equal(await button('Epochs').getAttribute('aria-pressed'),'true');
      assert.equal(await button('Split tree').getAttribute('aria-pressed'),'false');
      // Count mounted descendants including hidden descendants of closed details.
      const count=selector=>list.locator(selector).count();
      assert.equal(await count('.inspection-cell-tree[data-inspection-membership-ready="true"]'),1);
      assert.equal(await count('details.cell-tree-date'),1);assert.equal(await count('details.cell-tree-cell'),2);
      assert.equal(await count('[role="alert"]'),0);
      return {open_dates:await count('details.cell-tree-date[open]'),open_cells:await count('details.cell-tree-cell[open]'),
        mounted_page_nodes:await count('[data-inspection-page-ready]'),epoch_rows:await count('.cell-tree-epoch')};
    };
    const before=await snapshot();
    assert.equal(before.open_dates,1);assert.ok(before.open_cells>0&&before.mounted_page_nodes>0&&before.epoch_rows>=2);
    const current=list.locator('.cell-tree-epoch > button[aria-current="true"]');
    await visible(current);assert.match(await current.getAttribute('aria-label'),/ epoch 1$/);
    const collapse=button('Collapse all');await visible(collapse);assert.ok(await collapse.isEnabled());
    await collapse.click();
    const closed=await a.poll(async()=>{
      const state=await snapshot();return Object.values(state).every(count=>count===0)?state:false;
    });
    assert.ok(closed,'Live Epochs pages remain mounted');
    const split=button('Split tree');await visible(split);assert.ok(await split.isEnabled());await split.click();
    assert.ok(await a.poll(async()=>await split.getAttribute('aria-pressed')==='true'&&
      await button('Epochs').getAttribute('aria-pressed')==='false'&&await list.count()===0),'Split tree did not replace Epochs');
    await selected();
    return {transition:label,session_id:session,protocol_uuid:protocol,action:'Collapse all',
      focus_read:{...receipt,transport_state:read.transport_state,status:read.completion.status,query_revision:queryRevision,binding_version:this.binding},
      dates:1,cells:2,before,closed,selected_epochs:63,selected_cells:2,split_tree_active:true,visible_lists:0};
  }
  async importSecond() {
    const a=this.a;this.phase='second-import';await this.fixture();await this.stageSecond();
    await showProjectSidebar(a.page);
    const oldJobs=(await a.api('/api/jobs')).jobs;assert.equal(oldJobs.length,1);
    await a.page.getByRole('button',{name:'Data stores',exact:true}).click();
    await a.page.getByRole('button',{name:'Import H5s',exact:true}).click();
    const chooser=a.page.waitForEvent('filechooser');await a.page.getByRole('button',{name:'Browse H5 files',exact:true}).click();
    a.assertActive();await (await chooser).setFiles(await this.stagedInput());
    const job=await a.poll(async()=>{
      const jobs=(await a.api('/api/jobs')).jobs;assert.ok(jobs.length<=2);
      const added=jobs.filter(row=>!oldJobs.some(old=>old.job_uuid===row.job_uuid));assert.ok(added.length<=1);
      const row=added[0];if(!row)return false;
      assert.ok(!['failed','interrupted','duplicate','complete_with_warnings'].includes(row.status),'Second import failed');
      return row.status==='complete'?row:false;
    },{timeout:120000});
    assert.equal(job.source_sha256,this.second.receipt.h5_sha256);assert.deepEqual(job.warnings||[],[]);assert.equal(job.requires_reconciliation||false,false);
    this.second.managed=await this.verifyManagedLibrary({projectsRoot:a.projects,projectPath:a.projectPath,projectUuid:a.project,
      sourceSha256:job.source_sha256,storage:job.recording_storage,companionSourceSha256:a.fixtureReceipt.h5_sha256});
    const overview=await a.api('/api/overview');assert.equal(overview.counts.epochs,126);assert.equal(overview.counts.cells,4);
    exactMembership(overview.sources.map(row=>row.source_sha256),[a.fixtureReceipt.h5_sha256,job.source_sha256],'Imported sources');
    const detail=await a.api('/api/data-stores/'+job.source_sha256);
    assert.deepEqual(detail.parser.warnings,[{code:'experiment_identity_restored',parser_uuid:this.second.oracle.animal_uuid,source_uuid:this.second.oracle.experiment_uuid}]);
    const review=a.page.locator('dialog.import-review-dialog[open]:visible');await review.waitFor();assert.equal(await review.count(),1);
    await review.getByRole('button',{name:'Done reviewing',exact:true}).click();await review.waitFor({state:'hidden'});
    return {source_sha256:job.source_sha256,staged_input:{...this.second.staged},catalog_epochs:126,catalog_cells:4,main:await this.mainSnapshot()};
  }
  async verifyContextRecipe(context) {
    const a=this.a;
    const recipe=(await a.api('/api/explore/revisions/'+context.candidate_revision_uuid)).recipe;
    assert.match(recipe.content_sha256||'',/^[0-9a-f]{64}$/);
    assert.equal(context.candidate_recipe_sha256,recipe.content_sha256,'Candidate context recipe hash differs from independent saved recipe');
    exactMembership(recipe.epochs.map(epoch=>epoch.uuid),[...ids(a.oracle),...ids(this.second.oracle)],'Combined candidate recipe');
    exactMembership(recipe.source_revisions,[a.fixtureReceipt.h5_sha256,this.second.receipt.h5_sha256],'Candidate sources');
  }
  // A restored Workbench can issue its HTTP reads before Inspect. These
  // receipts are separate from navigation inside the later frozen window.
  coldOwner(run) {
    const a=this.a;
    assert.ok(a.page===run.page&&a.session===run.session&&a.session!==a.firstSession&&
      a.project===run.project&&a.profile===run.profile&&this.pinId===run.protocol&&this.binding===run.binding&&
      a.oracle===run.main&&this.second.oracle===run.incoming,'Cold Workbench owner changed');
    assert.deepEqual(a.receipt.failures,[]);
  }
  async visibleColdWorkbench(run) {
    this.coldOwner(run);
    const page=run.page,tab=page.getByRole('tab',{name:'Workbench',exact:true});
    const panel=page.locator('[data-retained-panel="workbench"][data-retained-panel-active="true"]:visible');
    const browser=panel.locator('.incoming-browser[aria-label="Incoming epoch browser"]:visible');
    const pin=page.locator(`[data-protocol-shortcut="${run.protocol}"]:visible button.protocol-nav`);
    await browser.waitFor();
    for(const locator of [tab,panel,browser,pin]){
      assert.equal(await locator.count(),1);assert.ok(await locator.isVisible());
    }
    assert.equal(await tab.getAttribute('aria-selected'),'true');assert.equal(await pin.getAttribute('aria-current'),'page');
    assert.equal(await panel.locator('[role="alert"]:visible').count(),0);
    this.coldOwner(run);
  }
  coldAuthorityRows(run) {
    this.coldOwner(run);
    return this.requestObservations.filter(row=>row.request_id>run.start&&!row.controller_read&&
      /^\/api\/protocols\/[^/]+\/workbench(?:$|\/prepare$|\/candidates\/[^/]+\/context$)/.test(row.path));
  }
  coldSettled(run,rows,phase) {
    for(const row of rows){
      assert.ok(row.page===run.page&&row.session_id===run.session&&row.phase===phase&&
        row.frozen_window===(phase==='frozen-open')&&!row.controller_read,'Foreign cold renderer receipt');
      if(row.transport_state==='pending')return false;
      assert.equal(row.transport_state,'finished');
      if(!row.completion)return false;
      const record=row.completion;
      assert.ok(record.page===row.page&&record.session_id===row.session_id&&record.request_id===row.request_id&&
        record.path===row.path&&record.method===row.method&&record.url===row.url&&record.phase===row.phase&&
        record.frozen_window===row.frozen_window&&!record.controller_read);
      assert.equal(new URL(record.url).pathname,row.path);assert.equal(new URL(record.url).origin,new URL(run.page.url()).origin);
      if(phase==='main-entry'){
        assert.ok(row.response_seen&&Number.isSafeInteger(row.terminal_order)&&row.terminal_order>0);
        assert.equal(row.http_status,record.status);
      }
      assert.match(record.sha256,/^[a-f0-9]{64}$/);
      assert.ok(record.status===200||record.status===201&&row.method==='POST'&&row.path===run.queue+'/prepare');
    }
    return true;
  }
  coldProjection(run,row) {
    const record=row.completion,value=record.value,bootstrap=value.bootstrap,context=bootstrap?.context;
    assert.ok(context,'Cold response needs its own bootstrap');
    assert.equal(new URL(row.url).search,'?include_initial_page=true');
    assert.equal(context.candidate_revision_uuid,run.candidate);assert.equal(context.actor,run.profile);
    assert.equal(context.candidate_recipe_sha256,run.recipeHash);assert.equal(context.expected_binding_version,run.binding);
    assert.equal(context.contract_version,1);assert.equal(context.publication_blocked,false);
    assert.equal(context.counts.pending_epochs,63);assert.equal(context.counts.pending_cells,2);
    assert.equal(context.protocol.counts.epochs,63);assert.equal(context.protocol.review_scope,'incoming_candidate');
    assert.match(context.candidate_scope_revision,/^[a-f0-9]{64}$/);
    assert.equal(context.query_revision,context.candidate_scope_revision);
    text(context.expected_query_revision);assert.equal(context.protocol.expected_query_revision,context.expected_query_revision);
    const generation=context.generation;
    for(const key of ['metadata','source','annotation','binding','publication'])text(generation[key]);
    if(generation.typed!==null)text(generation.typed);
    const bound={...context,root:run.root};
    const proof=bootstrapWitness(record,bound,run.incoming,run.project,run.protocol);
    assert.deepEqual(proof.epoch_ids,ids(run.incoming).slice(0,60));
    const authority=({actor,candidate_revision_uuid,candidate_recipe_sha256,candidate_scope_revision,query_revision,
      generation,expected_binding_version,expected_query_revision,counts,publication_blocked})=>({actor,candidate_revision_uuid,
      candidate_recipe_sha256,candidate_scope_revision,query_revision,generation,expected_binding_version,expected_query_revision,
      counts,publication_blocked});
    if(row.method==='GET'){
      assert.equal(row.path,'/api'+run.root+'/context');assert.equal(row.posted,undefined);
      assert.deepEqual(authority(value),authority(context),'Cold context GET projection differs');
    }else{
      assert.equal(row.method,'POST');assert.equal(row.path,run.queue+'/prepare');
      assert.deepEqual(row.posted,{expected_queue_revision:run.queueRevision});
      assert.equal(value.queue_revision,run.queueRevision);assert.equal(value.root,run.root);
      assert.equal(value.protocol_uuid,run.protocol);assert.equal(value.actor,run.profile);
      assert.equal(value.candidate_revision_uuid,run.candidate);
      assert.equal(value.kind,'workbench_pending_union');assert.equal(value.contract_version,1);
      // Replay can return historical value.context and no fresh-v1 header.
      // Only the new bootstrap projection contributes current authority.
    }
    if(run.authority)assert.deepEqual(authority(bound),run.authority,'Cold Workbench authority changed');
    return {context:bound,bootstrap:proof,authority:authority(bound),record};
  }
  coldQueue(run,row) {
    assert.equal(row.method,'GET');assert.equal(row.path,run.queue);assert.equal(row.posted,undefined);
    assert.equal(new URL(row.url).search,'?limit=20');
    const queue=row.completion.value;
    assert.equal(queue.contract_version,1);assert.equal(queue.pending_epoch_count,63);assert.equal(queue.pending_cell_count,2);
    assert.equal(queue.capabilities.initial_page,true);assert.match(queue.queue_revision,/^[a-f0-9]{64}$/);
    if(run.queueRevision)assert.equal(queue.queue_revision,run.queueRevision);
    return queue.queue_revision;
  }
  coldReceipt(row) {
    return {request_id:row.request_id,response_sha256:row.completion.sha256,status:row.completion.status,
      transport_state:row.transport_state,...(row.terminal_order?{terminal_order:row.terminal_order}:{})};
  }
  async captureColdBootstrap(start) {
    const a=this.a,prior=this.contextRecord;
    assert.ok(this.phase==='main-entry'&&!this.frozenWindowActive&&!this.coldBootstrap);
    assert.ok(prior&&prior.session_id===a.firstSession&&prior.page!==a.page&&this.context.actor===a.profile);
    const candidate=this.context.candidate_revision_uuid;
    uuid(candidate);uuid(a.profile);
    const run={start,candidate,page:a.page,session:a.session,profile:a.profile,project:a.project,
      protocol:this.pinId,binding:this.binding,main:a.oracle,incoming:this.second.oracle,
      recipeHash:this.context.candidate_recipe_sha256,queue:'/api/protocols/'+this.pinId+'/workbench',
      root:'/protocols/'+this.pinId+'/workbench/candidates/'+candidate};
    await this.visibleColdWorkbench(run);
    const rows=await a.poll(()=>{
      const found=this.coldAuthorityRows(run);
      assert.ok(found.length<=3,'Ambiguous cold bootstrap sequence');
      return this.coldSettled(run,found,'main-entry')&&found.length===3?found:false;
    });
    const [queue,get,prepare]=rows;
    assert.ok(queue.request_id<get.request_id&&get.request_id<prepare.request_id);
    assert.ok(queue.terminal_order<prepare.terminal_order);
    run.queueRevision=this.coldQueue(run,queue);
    assert.equal(get.method,'GET');assert.equal(prepare.method,'POST');
    const competing=this.coldProjection(run,get);
    run.authority=structuredClone(competing.authority);
    const selected=this.coldProjection(run,prepare);
    await this.verifyContextRecipe(selected.context);
    await this.visibleColdWorkbench(run);
    run.rows=rows;
    run.proof={session_id:run.session,project_uuid:run.project,protocol_uuid:run.protocol,actor:run.profile,
      binding_version:run.binding,cold_start:start,visible_before_inspect:true,queue_revision:run.queueRevision,
      queue:this.coldReceipt(queue),matching_context_get:this.coldReceipt(get),prepare:this.coldReceipt(prepare),
      generation_sha256:digest(JSON.stringify(run.authority.generation)),bootstrap:selected.bootstrap,
      combined_recipe_epochs:126,source_sha256:[a.fixtureReceipt.h5_sha256,this.second.receipt.h5_sha256]};
    this.checkColdRows(run,rows);
    await this.save('reopened-automatic-bootstrap',run.proof);
    this.checkColdRows(run,rows);
    this.coldBootstrap=run;
  }
  checkColdRows(run,expected) {
    const rows=this.coldAuthorityRows(run);
    assert.ok(rows.length===expected.length&&rows.every((row,index)=>row===expected[index]),'Unexpected cold authority read');
    assert.ok(this.coldSettled(run,run.rows,'main-entry'));
    assert.equal(this.coldQueue(run,run.rows[0]),run.queueRevision);
    this.coldProjection(run,run.rows[1]);this.coldProjection(run,run.rows[2]);
    const later=rows.slice(run.rows.length);
    assert.ok(this.coldSettled(run,later,'frozen-open'));
    for(const row of later){
      if(row.path===run.queue)this.coldQueue(run,row);
      else this.coldProjection(run,row);
    }
  }
  coldOpeningReads(run,openingStart) {
    const rows=this.requestObservations.filter(row=>row.request_id>openingStart&&!row.controller_read&&row.phase==='frozen-open');
    if(!this.coldSettled(run,rows,'frozen-open'))return false;
    const expected=new Map([['global:60',null],['0:0',null],['1:0',null],['0:60',null]]);
    let trace=null;
    for(const row of rows){
      const record=row.completion;
      if(row.path==='/api'+run.root+'/epochs'){
        assert.equal(row.method,'GET');
        const query=new URL(row.url).searchParams,cell=query.get('cell_uuid'),offset=record.value.offset;
        const index=cell?run.incoming.cells.findIndex(item=>item.uuid===cell):'global';
        const key=index+':'+offset;
        assert.equal(expected.get(key),null,'Unexpected cold opening page');
        const context=run.selected.context;
        assert.ok(frozenRead(record,context,run.protocol));
        assert.equal(record.value.expected_binding_version,run.binding);
        assert.deepEqual(record.value.generation,context.generation);
        assert.equal(query.size,4);assert.deepEqual(Object.fromEntries(query),{
          candidate_scope_revision:context.candidate_scope_revision,limit:'60',offset:String(offset),
          ...(cell?{cell_uuid:cell}:{include_cells:'true'})});
        if(!cell){
          exactMembership(record.value.cells.map(item=>item.cell_uuid),run.incoming.cells.map(item=>item.uuid),'Cold opening cells');
          for(const item of record.value.cells)
            assert.equal(item.epochs,run.incoming.cells.find(candidate=>candidate.uuid===item.cell_uuid).epoch_ids.length);
        }
        const idsForPage=cell?run.incoming.cells[index].epoch_ids:ids(run.incoming);
        assert.deepEqual(frozenListWitness(record,context,run.incoming),idsForPage.slice(offset,offset+60));
        expected.set(key,this.coldReceipt(row));
      }else if(row.path.startsWith('/api/trace-views/')){
        assert.equal(trace,null);
        assert.equal(frozenNonNavigationRole(record,run.selected.context,run.protocol),'candidate-prepared-trace');
        const epoch=run.incoming.epochs[61];
        assert.equal(record.value.epoch_uuid,epoch.uuid);assert.equal(record.value.stream_uuid,epoch.stream_uuid);
        assert.equal(record.value.source_sha256,this.second.receipt.h5_sha256);
        trace=this.coldReceipt(row);
      }else frozenNonNavigationRole(record,run.selected.context,run.protocol);
    }
    if(!trace||[...expected.values()].includes(null))return false;
    return {pages:Object.fromEntries(expected),trace};
  }
  async openColdContext(openingStart) {
    const run=this.coldBootstrap;
    assert.ok(run&&this.phase==='frozen-open'&&this.frozenWindowActive);
    await this.visibleColdWorkbench(run);
    const outcome=await this.a.poll(()=>{
      const all=this.coldAuthorityRows(run),later=all.slice(run.rows.length);
      assert.ok(later.every(row=>row.request_id>openingStart),'Intervening cold authority read');
      if(!this.coldSettled(run,later,'frozen-open'))return false;
      assert.ok(later.length<=3);
      const choices=new Map();
      for(const row of later){
        const kind=row.path===run.queue?'queue':row.method;
        assert.ok(!choices.has(kind),'Ambiguous post-click cold refresh');
        if(kind==='queue'){
          assert.equal(choices.size,0);this.coldQueue(run,row);
        }else this.coldProjection(run,row);
        choices.set(kind,row);
      }
      const refreshed=choices.get('POST')||choices.get('GET');
      if(later.length&&!refreshed)return false;
      run.selected=this.coldProjection(run,refreshed||run.rows[2]);
      if(refreshed){
        const opening=this.requestObservations.filter(row=>row.request_id>openingStart&&!row.controller_read);
        if(!this.coldSettled(run,opening,'frozen-open'))return false;
        return {all,refreshed:true};
      }
      const reads=this.coldOpeningReads(run,openingStart);
      return reads?{all,refreshed:false,reads}:false;
    });
    assert.ok(outcome,'Missing fresh cold opening evidence');
    await this.verifyContextRecipe(run.selected.context);
    await this.visibleColdWorkbench(run);
    run.all=outcome.all;
    this.checkColdRows(run,run.all);
    assert.ok(this.coldSettled(run,this.requestObservations.filter(row=>row.request_id>openingStart&&!row.controller_read),'frozen-open'));
    if(!outcome.refreshed)assert.deepEqual(this.coldOpeningReads(run,openingStart),outcome.reads);
    this.context=run.selected.context;this.bootstrap=run.selected.bootstrap;this.contextRecord=run.selected.record;
    return {authority:outcome.refreshed?'post-click-http-bootstrap':'earlier-cold-session-http-bootstrap',
      selected_request_id:this.contextRecord.request_id,opening_after:openingStart,automatic:run.proof,
      refresh:run.all.slice(run.rows.length).map(row=>this.coldReceipt(row)),fresh_opening:outcome.reads||null};
  }
  async contextAfter(after) {
    const a=this.a,root=`/api/protocols/${this.pinId}/workbench`;
    const row=await this.response(after,record=>(record.path===root+'/prepare'&&record.method==='POST'&&record.value?.bootstrap)||
      (record.path.startsWith(root+'/candidates/')&&record.path.endsWith('/context')&&record.method==='GET'));
    assert.ok(row.method==='POST'?[200,201].includes(row.status):row.status===200);
    const value=row.value,context=value.bootstrap?.context;
    assert.ok(context,'Frozen opening must carry its fresh bootstrap context');
    if(row.method==='POST') {
      assert.equal(row.posted.expected_queue_revision,value.queue_revision);
      const queue=this.current().filter(record=>record.request_id<row.request_id&&record.path===root&&record.method==='GET'&&record.status===200).at(-1);
      assert.ok(queue,'Preparation requires the renderer queue receipt');
      assert.equal(queue.value.queue_revision,value.queue_revision);assert.equal(queue.value.pending_epoch_count,63);
    }
    uuid(context.candidate_revision_uuid);text(context.candidate_scope_revision);
    assert.equal(context.expected_binding_version,this.binding);assert.equal(context.publication_blocked,false);
    assert.equal(context.counts.pending_epochs,63);assert.equal(context.counts.pending_cells,2);
    assert.equal(context.protocol.counts.epochs,63);assert.equal(context.protocol.review_scope,'incoming_candidate');
    const bound={...context,root:`/protocols/${this.pinId}/workbench/candidates/${context.candidate_revision_uuid}`};
    if(value.root)assert.equal(value.root,bound.root);
    if(row.method==='GET')assert.equal(row.path,'/api'+bound.root+'/context');
    await this.verifyContextRecipe(context);
    this.bootstrap=bootstrapWitness(row,bound,this.second.oracle,a.project,this.pinId);
    this.context=bound;
    this.contextRecord=row;return row;
  }
  auditFrozen(after) {
    const displays=this.auditCellDisplays(after);
    const context=this.context,reads=this.current(after).filter(row=>['frozen-open','frozen-browse'].includes(row.phase)&&!displays.has(row));
    for(const row of reads) {
      requireFrozenRequest(row,this.pinId);
      if(row.path==='/api'+context.root+'/context'||row.path===`/api/protocols/${this.pinId}/workbench/prepare`)
        bootstrapWitness(row,context,this.second.oracle,this.a.project,this.pinId);
    }
    const bound=reads.filter(row=>frozenRead(row,context,this.pinId));
    for(const row of bound)if(row.path==='/api'+context.root+'/epochs'&&row.method==='GET')
      frozenListWitness(row,context,this.second.oracle);
    return {reads,bound};
  }
  async settleMainTraces(before,run,recheck,now=()=>performance.now()) {
    // Inspector delays neighbor warming by 180ms. Cache hits issue no
    // requests, so a fixed request count cannot establish quiescence.
    const a=this.a,quietMs=400,end=now()+5000;
    let sequence,settledAt;
    const result=await a.poll(async()=>{
      assert.deepEqual(a.receipt.failures,[]);
      assert.ok(a.page===run.page&&a.session===run.session&&this.phase==='main-entry'&&!this.frozenWindowActive);
      const traces=[];
      let pending=false;
      for(const row of this.requestObservations){
        if(!row.path.endsWith('/trace')||row.controller_read)continue;
        if(row.request_id<=before){
          if(row.page===run.page&&row.session_id===run.session&&row.phase==='main-entry'){
            assert.notEqual(row.transport_state,'failed');
            if(row.transport_state!=='finished'||!row.completion)pending=true;
            else assert.equal(row.completion.status,200);
          }
          continue;
        }
        assert.ok(row.page===run.page&&row.session_id===run.session&&row.phase==='main-entry'&&!row.frozen_window);
        if(row.transport_state==='pending'){pending=true;continue;}
        assert.equal(row.transport_state,'finished','Main trace transport failed');
        if(!row.completion){pending=true;continue;}
        const record=row.completion,url=new URL(row.url),value=record.value;
        assert.ok(row.method==='GET'&&row.response_seen&&row.http_status===200&&record.status===200&&
          record.page===run.page&&record.session_id===run.session&&record.request_id===row.request_id&&
          record.url===row.url&&record.path===row.path&&record.method===row.method&&url.pathname===row.path);
        assert.ok(['application/json','application/vnd.disco.trace-f64le.v1'].includes(record.content_type));
        assert.match(record.sha256,/^[a-f0-9]{64}$/);
        const ordinal=run.oracle.epochs.findIndex(epoch=>epoch.uuid===value.epoch_uuid);
        assert.ok(ordinal>=0&&ordinal<60,'Unexpected Main trace page');
        const epoch=run.oracle.epochs[ordinal];
        assert.equal(row.path,'/api/epochs/'+epoch.uuid+'/trace');
        assert.equal(url.searchParams.size,3);
        assert.deepEqual(Object.fromEntries(url.searchParams),{stream_uuid:epoch.stream_uuid,start:'0',count:'256'});
        assert.equal(value.stream_uuid,epoch.stream_uuid);assert.equal(value.source_sha256,a.fixtureReceipt.h5_sha256);
        assert.equal(value.start,0);assert.equal(value.count,256);assert.equal(value.sample_rate,10000);
        assert.equal(value.units,'pA');assert.equal(value.decimated,false);
        assert.deepEqual(value.values,Array.from({length:256},(_,i)=>ordinal+i/256));
        traces.push({request_id:row.request_id,epoch_uuid:epoch.uuid,response_sha256:record.sha256});
      }
      if(pending){sequence=undefined;return false;}
      if(sequence!==this.sequence){sequence=this.sequence;settledAt=now();return false;}
      if(now()-settledAt<quietMs)return false;
      await recheck();
      assert.deepEqual(a.receipt.failures,[]);
      assert.ok(a.page===run.page&&a.session===run.session&&this.completedMainSelection===run);
      assert.ok(now()<end,'Main trace settlement deadline');
      if(sequence!==this.sequence)return false;
      return {after:before,through:sequence,quiet_ms:quietMs,traces};
    },{timeout:5000});
    assert.ok(result,'Main trace warm reads did not settle');
    return result;
  }
  async renewMainPages(label,comparison,panel,checkPin) {
    const a=this.a,base='/api/protocols/'+this.pinId+'/epochs';
    const renderer=()=>this.requestObservations.filter(row=>row.page===a.page&&row.session_id===a.session&&!row.controller_read);
    const global=row=>row.path===base&&row.method==='GET'&&!new URL(row.url).searchParams.has('cell_uuid');
    const latest=renderer().filter(global).at(-1);
    if(!latest||!new URL(latest.url).searchParams.has('selection_receipt'))return null;
    const run=this.completedMainSelection;
    const owner=async()=>{
      await checkPin();
      assert.ok(run&&run===this.completedMainSelection&&run.page===a.page&&run.session===a.session&&
        run.project===a.project&&run.protocol===this.pinId&&run.oracle===a.oracle&&run.binding===this.binding&&
        run.revision===this.mainRevision&&run.complete.query_revision===comparison.query_revision&&
        run.label===({'frozen-first':'live-first','frozen-return':'main-return','reopened-frozen':'reopened-main'})[label],
        'Main selection owner changed');
      assert.equal(await panel.getByRole('status',{name:'Current selection',exact:true}).count(),0);
      assert.equal(await panel.getByRole('button',{name:'Split tree',exact:true}).getAttribute('aria-pressed'),'true');
      assert.equal(await panel.locator('.ht-error:visible, [role="alert"]:visible').count(),0);
    };
    await owner();
    const receipts=renderer().filter(row=>row.request_id>run.after&&global(row)&&new URL(row.url).searchParams.has('selection_receipt'));
    assert.ok(receipts.at(-1)===latest&&latest.request_id===run.complete.request_ids[1]);
    for(const row of receipts){
      assert.ok(row.phase==='main'&&!row.frozen_window&&row.transport_state==='finished'&&row.completion);
      assert.deepEqual([...new URL(row.url).searchParams.keys()].sort(),['limit','offset','selection_receipt']);
    }
    assert.deepEqual(completeSelection(receipts.map(row=>row.completion),run.oracle,run.binding,comparison.query_revision),run.complete);
    const nav=panel.locator('.epoch-navigation:visible');
    const ready=async position=>{
      await a.waitForHierarchyReady();await owner();
      assert.equal(await nav.count(),1);
      const status=nav.locator(':scope > span:visible');
      if(await status.count()!==1||await status.textContent()!=='Epoch '+position+' of 63 matching epochs')return false;
      const target=run.oracle.epochs[position-1].uuid;
      const leaf=panel.locator(`.hierarchy-tree:visible button.selected[data-epoch-uuid="${target}"]`);
      if(await leaf.count()!==1||!await leaf.isVisible()||!await leaf.isEnabled())return false;
      const visible=await leaf.locator('xpath=../..').locator('[data-epoch-uuid]').evaluateAll(nodes=>nodes.map(node=>node.dataset.epochUuid));
      assert.deepEqual(visible,run.oracle.cells[0].epoch_ids.slice(position===60?0:60,position===60?60:61));
      return true;
    };
    const steps=[];
    let previous,traceSettlement;
    await a.poll(()=>ready(61));
    for(const [action,position,offset] of [['Previous epoch',60,0],['Next epoch',61,60]]){
      const button=nav.getByRole('button',{name:action,exact:true});
      assert.equal(await button.count(),1);assert.ok(await button.isVisible()&&await button.isEnabled());
      await owner();
      if(previous)traceSettlement=await this.settleMainTraces(previous.before,run,async()=>{
        assert.deepEqual(await previous.verify(),steps[0],'Previous page changed during trace settlement');
        await owner();
        assert.ok(await button.isVisible()&&await button.isEnabled());
      });
      const before=this.sequence;
      if(traceSettlement)assert.equal(before,traceSettlement.through);
      if(steps.length)assert.equal(renderer().filter(row=>row.path==='/api/tree-pages').at(-1)?.request_id,steps[0].tree_request_id);
      assert.equal(renderer().filter(global).at(-1)?.request_id,steps[0]?.list_request_id??latest.request_id);
      await button.click();
      const verify=async()=>{
        if(!await ready(position))return false;
        const fresh=renderer().filter(row=>row.request_id>before);
        const lists=fresh.filter(global),trees=fresh.filter(row=>row.path==='/api/tree-pages');
        if(!lists.length||!trees.length)return false;
        assert.equal(lists.length,1);assert.equal(trees.length,1);
        const [list]=lists,[tree]=trees;
        for(const row of [list,tree]){
          assert.equal(row.phase,'main-entry');assert.equal(row.frozen_window,false);
          if(row.transport_state==='pending')return false;
          assert.equal(row.transport_state,'finished');
          if(!row.completion)return false;
          assert.equal(row.completion.status,200);assert.match(row.completion.sha256,/^[a-f0-9]{64}$/);
        }
        const query=new URL(list.url).searchParams,expected={limit:'60',offset:String(offset)};
        if(query.has('include_cells'))Object.assign(expected,{include_cells:'true',cells_limit:'200'});
        assert.equal(query.size,Object.keys(expected).length);assert.deepEqual(Object.fromEntries(query),expected);
        const l=list.completion.value,t=tree.completion.value,anchor=run.oracle.epochs[position-1].uuid;
        assert.equal(l.query_revision,comparison.query_revision);assert.equal(l.expected_binding_version,run.binding);
        assert.equal(l.total,63);assert.equal(t.total,61);assert.equal(t.total_epochs,63);
        for(const page of [l,t]){
          assert.equal(page.offset,offset);assert.equal(page.limit,60);
          assert.deepEqual(page.epochs.map(row=>[row.epoch_uuid,row.cell_uuid]),
            run.oracle.epochs.slice(offset,Math.min(offset+60,page.total)).map(row=>[row.uuid,row.cell_uuid]));
        }
        assert.equal(tree.method,'POST');assert.equal(tree.posted.protocol_uuid,run.protocol);
        assert.deepEqual(tree.posted.path,[]);assert.equal(tree.posted.offset,0);assert.equal(tree.posted.limit,60);
        assert.equal(tree.posted.anchor_uuid,anchor);assert.equal(tree.posted.counts_only,true);assert.deepEqual(tree.posted.filters,{});
        assert.equal(tree.posted.candidate_scope_revision,undefined);assert.equal(t.candidate_scope_revision,undefined);
        assert.equal(tree.posted.revision,t.revision);assert.match(t.revision,/^[a-f0-9]{64}$/);
        assert.equal(tree.posted.splits,t.split_order.join(','));assert.equal(t.kind,'epochs');
        assert.equal(t.anchor.epoch_uuid,anchor);assert.equal(t.anchor.index,position-1);assert.equal(t.anchor.offset,offset);
        assert.deepEqual(t.anchor.path,t.path);
        if(position===61)assert.equal(steps[0].tree_revision,t.revision);
        return {action,position,offset,anchor_uuid:anchor,tree_revision:t.revision,list_request_id:list.request_id,
          list_sha256:list.completion.sha256,tree_request_id:tree.request_id,tree_sha256:tree.completion.sha256};
      };
      const step=await a.poll(verify);
      assert.ok(step);steps.push(step);
      if(position===60)previous={before,verify};
    }
    return {session_id:run.session,transition:label,prior_selection_ids:run.complete.request_ids,steps,trace_settlement:traceSettlement};
  }
  async mainReady(label,after,pinStart=after) {
    const a=this.a,anchor=a.oracle.epochs[60].uuid,cold=label==='reopened-main';
    await a.page.getByRole('tab',{name:'Inspect',exact:true}).click();
    const panel=a.page.locator('[data-retained-panel="inspect"][data-retained-panel-active="true"]:visible');
    await panel.waitFor();
    const inspector=panel.locator('.epoch-inspector-mode:visible');await inspector.waitFor();
    await inspector.getByRole('button',{name:'Split tree',exact:true}).click();
    const session=a.session,page=a.page,protocol=this.pinId;
    const checkPin=async()=>{
      assert.equal(this.phase,'main-entry');assert.ok(!this.frozenWindowActive);assert.deepEqual(a.receipt.failures,[]);
      assert.equal(a.session,session);assert.equal(a.page,page);assert.equal(this.pinId,protocol);
      const pin=page.locator(`[data-protocol-shortcut="${protocol}"]:visible button.protocol-nav`);
      assert.equal(await pin.count(),1);assert.ok(await pin.isVisible());assert.equal(await pin.getAttribute('aria-current'),'page');
      assert.equal(await page.getByRole('tab',{name:'Inspect',exact:true}).getAttribute('aria-selected'),'true');
      assert.equal(await panel.count(),1);assert.ok(await panel.isVisible());
      assert.equal(await panel.locator('.hierarchy-tree:visible').count(),1);
      assert.equal(await panel.locator('.ht-preparation:visible, .inspection-focus-chip:visible').count(),0);
    };
    let recovery=null;
    await a.waitForReopenedHierarchy({beforeRefresh:async({retry,remaining})=>{
      assert.equal(recovery,null);assert.ok(cold||['frozen-first','frozen-return','reopened-frozen'].includes(label));
      const staleUI=async()=>{
        await checkPin();
        assert.equal(await page.locator('[role="alert"]:visible').count(),1);
        const error=panel.locator('.hierarchy-tree:visible .ht-error[role="alert"]:visible');
        assert.equal(await error.count(),1);
        assert.equal((await error.textContent({timeout:remaining()})).replace(/\s+/g,' ').trim(),STALE_ROOT+' Show tree');
        assert.equal(await panel.locator('.ht-scroll[aria-busy="true"], .ht-loading:visible').count(),0);
        assert.ok(await retry.isVisible()&&await retry.isEnabled());
      };
      await staleUI();
      const observe=()=>staleRootWitness(this.requestObservations,{session,page,protocol,after,label,anchor});
      await a.poll(()=>this.requestObservations.every(row=>row.session_id!==session||row.page!==page||row.controller_read||
        !row.path.startsWith('/api/tree-pages')||row.transport_state==='failed'||row.transport_state==='finished'&&row.completion),
        {timeout:remaining()});
      const stale=observe();
      if(cold)assert.equal(stale.cancelled_anchor,null,'Cold Main requires completed reads');
      await this.save(label+'-main-stale',stale);
      await staleUI();assert.deepEqual(observe(),stale);
      recovery={...stale,before_click:this.sequence,before_click_terminal_order:this.terminalSequence};
    }});
    await checkPin();
    // Restoration can leave the A tail visible beside a later second-cell
    // receipt. Traverse both A pages so the tail is a new renderer witness.
    if(cold)await this.treePage(a.oracle,0,0);
    const beforeTail=this.sequence;
    await this.treePage(a.oracle,0,60);
    await panel.locator(`.hierarchy-tree:visible [data-epoch-uuid="${anchor}"]`).click();
    const comparison=await this.mainSnapshot();assert.equal(comparison.binding,this.binding);
    const renewal=cold?null:await this.renewMainPages(label,comparison,panel,checkPin);
    const witness=await a.poll(async()=>{
      assert.deepEqual(a.receipt.failures,[]);
      await a.waitForHierarchyReady();
      const leaf=panel.locator(`.hierarchy-tree:visible [data-epoch-uuid="${anchor}"]`);
      await checkPin();
      const position=panel.locator('.epoch-navigation:visible > span:visible');
      if(await position.count()!==1||await position.textContent()!=='Epoch 61 of 63 matching epochs')return false;
      const dom={epoch_position:await position.textContent(),focus_cell:await panel.locator('.inspection-focus-chip:visible').count()>0,
        inspect_selected:await a.page.getByRole('tab',{name:'Inspect',exact:true}).getAttribute('aria-selected')==='true',
        panel_active:await panel.count()===1,panel_visible:await panel.isVisible(),
        busy:await panel.locator('.ht-scroll[aria-busy="true"], .ht-loading:visible').count()>0,
        error:await panel.locator('.ht-error:visible, .ht-preparation:visible, [role="alert"]:visible').count()>0,
        disabled:await panel.locator('.hierarchy-tree [data-epoch-uuid]:disabled, .hierarchy-tree li.ht-branch > button:disabled').count()>0,
        anchor_visible:await leaf.count()===1&&await leaf.isVisible(),
        epoch_ids:await leaf.locator('xpath=../..').locator('[data-epoch-uuid]').evaluateAll(nodes=>nodes.map(node=>node.dataset.epochUuid))};
      return mainReadinessWitness({requests:this.requestObservations,session:a.session,page:a.page,protocol:this.pinId,
        project:a.project,revision:this.mainRevision,binding:this.binding,queryRevision:comparison.query_revision,oracle:a.oracle,dom,after,recovery});
    });
    assert.ok(witness,'Main renderer proof missing');
    if(cold){
      assert.ok(a.session!==a.firstSession&&a.session===session&&a.page===page);
      assert.deepEqual(witness.cancelled_auxiliary_reads,[]);
      witness.cold_entry={reopen_after:after,pin_after:pinStart,stale_before_pin:recovery?recovery.stale_request_id<=pinStart:null};
      for(const read of witness.renderer_reads){
        const row=this.requestObservations.find(item=>item.request_id===read.request_id);
        assert.ok(!read.reused_same_session&&row.phase==='main-entry'&&!row.frozen_window,'Cold Main requires fresh renderer receipts');
        assert.match(read.response_sha256,/^[a-f0-9]{64}$/);
        read.before_pin=row.request_id<=pinStart;
      }
      assert.ok(witness.renderer_reads[1].request_id>beforeTail,'Cold Main requires a fresh anchor page');
    }
    if(renewal){
      const last=renewal.steps.at(-1);
      assert.equal(witness.renderer_reads[1].request_id,last.tree_request_id);
      assert.equal(witness.renderer_reads[2].request_id,last.list_request_id);
      witness.global_page_renewal=renewal;
    }
    await this.save(label+'-main-ready',witness);
    await checkPin();
    assert.equal(await panel.locator('.ht-error:visible, [role="alert"]:visible, .ht-scroll[aria-busy="true"], .ht-loading:visible').count(),0);
    // Saving evidence is not a settling delay: any new pending Main read blocks
    // arming, and every live request after arming still fails the frozen guard.
    const latestIds=this.requestObservations.filter(row=>row.session_id===a.session&&row.page===a.page&&!row.controller_read&&
      (row.path===`/api/protocols/${this.pinId}/epochs`||row.path===`/api/protocols/${this.pinId}`||row.path==='/api/tree-pages'&&row.posted?.protocol_uuid===this.pinId||
       row.request_id>after&&row.path.startsWith('/api/tree-pages/')));
    assert.equal(Math.max(...latestIds.map(row=>row.request_id)),witness.last_main_request_id,'Main read began while saving readiness');
    assert.ok(latestIds.every(row=>row.transport_state!=='pending'&&(row.completion||row.transport_state==='failed')),'Main read began while saving readiness');
    this.diagnostics.marker('main-ready',a.session,this.phase);
    return {...witness,artifact:{path:label+'-main-ready.json',sha256:digest(JSON.stringify(witness,null,2)+'\n')}};
  }
  async frozen(label) {
    this.frozenStage='main-entry';
    try{return await this.frozenVisit(label);}
    catch(error){this.diagnostics.frozenFailure(this.frozenStage,error);throw error;}
  }
  async frozenVisit(label) {
    const a=this.a;this.phase='main-entry';const entryStart=this.sequence;
    await showProjectSidebar(a.page);
    const pin=a.page.locator(`[data-protocol-shortcut="${this.pinId}"]:visible button.protocol-nav`);
    this.diagnostics.marker('pin-click-start',a.session,this.phase);
    await pin.click();this.diagnostics.marker('pin-click-returned',a.session,this.phase);
    await a.poll(async()=>await pin.getAttribute('aria-current')==='page');
    this.diagnostics.marker('pin-aria-current-observed',a.session,this.phase);
    const mainReady=await this.mainReady(label,entryStart);this.phase='frozen-open';
    const openingStart=this.sequence;
    this.frozenStage='workbench';
    this.frozenWindowActive=true;
    this.diagnostics.marker('workbench-click-start',a.session,this.phase);
    await a.page.getByRole('tab',{name:'Workbench',exact:true}).click();
    this.diagnostics.marker('workbench-click-returned',a.session,this.phase);
    const browser=a.page.getByLabel('Incoming epoch browser',{exact:true});await browser.waitFor();
    this.diagnostics.marker('incoming-browser-visible',a.session,this.phase);
    this.frozenStage='context';
    let coldProof=null;
    if(label==='reopened-frozen')coldProof=await this.openColdContext(openingStart);
    else{
      // A retained Workbench may reuse its observed, unchanged context in this
      // session. A cold process must provide its own preparation/context receipt.
      if(!this.contextRecord||this.contextRecord.session_id!==a.session)await this.contextAfter(openingStart);
      await Promise.all(this.pending);
      const fresh=this.current(openingStart).find(row=>row.path===`/api/protocols/${this.pinId}/workbench/prepare`&&row.value?.bootstrap||
        row.path.startsWith(`/api/protocols/${this.pinId}/workbench/candidates/`)&&row.path.endsWith('/context'));
      if(fresh)await this.contextAfter(openingStart);
    }
    this.diagnostics.marker('context-validated',a.session,this.phase);
    const context=this.context;this.phase='frozen-browse';this.diagnostics.marker('browse-start',a.session,this.phase);
    assert.equal(await browser.getByRole('button',{name:'Select all',exact:true}).count(),0);
    assert.equal(await browser.getByRole('button',{name:'Remove from pin',exact:true}).count(),0);
    this.frozenStage='split-tree';
    await browser.getByRole('button',{name:'Split tree',exact:true}).click();
    assert.ok(['frozen-first','frozen-return','reopened-frozen'].includes(label));
    const run=this.branchNavigation={browser,context,contextRecord:this.contextRecord,label,method:label==='frozen-first'?'click':'ArrowRight',
      session:a.session,page:a.page,protocol:this.pinId,keys:[],displays:[]};
    await a.waitForHierarchyReady();
    assert.equal(await browser.count(),1);assert.ok(await browser.isVisible());
    assert.equal(await browser.getByRole('button',{name:'Split tree',exact:true}).getAttribute('aria-pressed'),'true');
    if(run.method==='ArrowRight'&&await browser.locator('li.ht-branch > button[aria-expanded="true"]').count()){
      await browser.getByRole('button',{name:'Collapse all',exact:true}).click();
      await a.poll(async()=>!await browser.locator('li.ht-branch > button[aria-expanded="true"]').count());
    }
    const witness=[];
    for(const [cell,offset] of [[0,0],[0,60],[1,0]])witness.push(await this.treePage(this.second.oracle,cell,offset));
    exactMembership(witness.flatMap(rows=>rows.map(row=>row.uuid)),ids(this.second.oracle),'Frozen visible UUIDs');
    this.frozenStage='trace';
    const trace=await this.trace(this.second.oracle,this.second.receipt.h5_sha256,context);
    this.frozenStage='epoch-list';
    // Exercise epochBrowserSource's frozen list path, in addition to tree reads.
    await browser.getByRole('button',{name:'Epochs',exact:true}).click();
    const listFocus=await this.browseFrozenList(browser,context,openingStart);
    await a.poll(()=>{
      const rows=this.current(openingStart).filter(row=>['frozen-open','frozen-browse'].includes(row.phase));
      const pages=rows.filter(row=>row.path==='/api'+context.root+'/epochs'&&row.method==='GET'&&new URL(row.url).searchParams.has('cell_uuid'));
      const seen=pages.flatMap(row=>row.value.epochs||[]).map(row=>row.epoch_uuid);
      return new Set(seen).size===63?rows:false;
    });
    await Promise.all(this.pending);
    this.frozenStage='audit';
    const {reads,bound}=this.auditFrozen(openingStart);
    const pages=bound.filter(row=>row.path==='/api'+context.root+'/epochs'&&new URL(row.url).searchParams.has('cell_uuid'));
    const all=new Set();for(const row of pages) {
      assert.equal(row.status,200);const cell=new URL(row.url).searchParams.get('cell_uuid');
      const expected=this.second.oracle.cells.find(value=>value.uuid===cell);assert.ok(expected);
      assert.equal(row.value.total,expected.epoch_ids.length);
      exactMembership(row.value.epochs.map(epoch=>epoch.epoch_uuid),expected.epoch_ids.slice(row.value.offset,row.value.offset+60),'Frozen list page');
      row.value.epochs.forEach(epoch=>{assert.equal(epoch.cell_uuid,cell);all.add(epoch.epoch_uuid);});
    }
    exactMembership([...all],ids(this.second.oracle),'Frozen list coverage');
    if(coldProof)this.checkColdRows(this.coldBootstrap,this.coldBootstrap.all);
    const result={...(coldProof?{cold_http_evidence:coldProof}:{}),main_entry_ready:mainReady,branch_navigation:run.keys,cell_displays:run.displays.map(action=>action.proof),
      list_focus:listFocus,candidate_revision_uuid:context.candidate_revision_uuid,candidate_scope_revision:context.candidate_scope_revision,
      candidate_recipe_sha256:context.candidate_recipe_sha256,initial_bootstrap:this.bootstrap,
      initial_bootstrap_reused:this.contextRecord.request_id<=openingStart,
      context_request_id:this.contextRecord.request_id,context_session_id:this.contextRecord.session_id,
      non_navigation_requests:reads.filter(row=>!bound.includes(row)).map(row=>({request_id:row.request_id,
        role:frozenNonNavigationRole(row,context,this.pinId),path:row.path,method:row.method})),
      visible_epoch_ids:ids(this.second.oracle),candidate_read_requests:bound.map(row=>({request_id:row.request_id,path:row.path,method:row.method})),trace};
    this.frozenStage='save';
    await this.save(label+'-frozen',result);await a.screenshot(label);
    if(coldProof)this.checkColdRows(this.coldBootstrap,this.coldBootstrap.all);
    this.auditCellDisplays(openingStart);assert.deepEqual(a.receipt.failures,[]);
    this.branchNavigation=null;this.frozenWindowActive=false;return result;
  }
  async trace(oracle,source,context=null) {
    const a=this.a,epoch=oracle.epochs[60],page=a.page,session=a.session,project=a.project,protocol=this.pinId,binding=this.binding;
    const scope=context?'workbench':'inspect',candidate=context?.candidate_revision_uuid,revision=context?.candidate_scope_revision;
    const panel=page.locator(`[data-retained-panel="${scope}"][data-retained-panel-active="true"]:visible`);
    const owner=context?panel.locator('.incoming-browser[aria-label="Incoming epoch browser"]:visible'):panel;
    const inspector=owner.locator('.epoch-inspector-mode:visible');
    const tab=page.getByRole('tab',{name:context?'Workbench':'Inspect',exact:true});
    const pin=page.locator(`[data-protocol-shortcut="${protocol}"]:visible button.protocol-nav`);
    const unique=async(locator,name)=>{
      assert.equal(await locator.count(),1,'Expected one active '+name);
      assert.ok(await locator.isVisible(),'Hidden '+name);
    };
    const current=()=>{
      assert.ok(a.page===page&&a.session===session&&a.project===project&&this.pinId===protocol&&this.binding===binding,
        'Trace page or service authority changed');
      assert.deepEqual(a.receipt.failures,[]);
      if(context)assert.ok(this.phase==='frozen-browse'&&this.frozenWindowActive&&this.context===context&&
        context.candidate_scope_revision===revision&&context.candidate_revision_uuid===candidate&&
        context.expected_binding_version===binding&&this.second.oracle===oracle,'Incoming trace authority changed');
      else assert.ok(this.phase==='main'&&!this.frozenWindowActive&&a.oracle===oracle,'Main trace authority changed');
    };
    const active=async()=>{
      current();
      await unique(tab,'trace tab');assert.equal(await tab.getAttribute('aria-selected'),'true');
      await unique(pin,'trace pin');assert.equal(await pin.getAttribute('aria-current'),'page');
      await unique(panel,'trace panel');if(context)await unique(owner,'Incoming browser');
      await unique(inspector,'epoch inspector');
      current();
    };
    await this.treePage(oracle,0,60);
    if(context)this.frozenStage='trace';
    await active();
    const target=inspector.locator(`.hierarchy-tree:visible [data-epoch-uuid="${epoch.uuid}"]`);
    await unique(target,'trace epoch');assert.ok(await target.isEnabled());
    const after=this.sequence;await target.click();
    const viewer=inspector.getByRole('region',{name:'Recorded response viewer',exact:true});
    const canvas=viewer.locator('canvas.tv-base:visible');
    const cursor=viewer.getByRole('spinbutton',{name:'Exact sample index for cursor',exact:true});
    const output=viewer.getByRole('status',{name:'Recorded sample readout',exact:true});
    const position=inspector.locator('.epoch-navigation:visible > span:visible');
    const ready=async()=>{
      await active();
      const count=await viewer.count();assert.ok(count<=1,'Duplicate active trace viewers');
      if(!count||!await viewer.isVisible())return false;
      assert.equal(await viewer.locator('.tv-error, [role="alert"]').count(),0,'Active trace error');
      if(await viewer.locator('.tv-loading, .tv-previous-trace').count())return false;
      if(!await position.count()||await position.textContent()!=='Epoch 61 of 63 matching epochs')return false;
      await unique(canvas,'trace canvas');
      if(!await canvas.evaluate(node=>node.width>0&&node.height>0))return false;
      await unique(cursor,'trace cursor');await unique(output,'trace readout');
      return cursor.isEnabled();
    };
    await a.poll(ready);
    const detailPath=context?'/api'+context.root+`/epochs/${epoch.uuid}`:`/api/epochs/${epoch.uuid}`;
    const detail=await a.api(detailPath+(context?'?candidate_scope_revision='+encodeURIComponent(context.candidate_scope_revision):''));
    // A prior focus in the same current authority may reuse its real observed
    // response. Never accept another session, source, or protocol's trace.
    const record=await a.poll(()=>this.current().filter(row=>row.path.endsWith(`/epochs/${epoch.uuid}/trace`)&&row.status===200).at(-1));
    const offered=context?(this.current().filter(row=>row.value?.trace_read_context&&row.value.candidate_scope_revision===context.candidate_scope_revision).at(-1)?.value.trace_read_context||context.trace_read_context||context):null;
    const proof=traceWitness(record,detail,oracle,source,context?traceAuthority(offered,context,a.project,this.pinId):null);
    assert.ok(await ready(),'Trace viewer lost readiness before cursor input');
    const handle=await viewer.elementHandle();
    try{
      await cursor.fill('17');
      const fields=[['Recorded sample index','17'],['Time from stream start in seconds','0.0017 s'],
        ['Recorded response and scientific units','60.06640625 pA']];
      await a.poll(async()=>{
        assert.ok(await ready(),'Trace viewer lost readiness during cursor readback');
        assert.ok(await viewer.evaluate((node,prior)=>node===prior,handle),'Active trace viewer was replaced');
        if(await cursor.inputValue()!=='17')return false;
        for(const [name,expected] of fields){
          const label=output.getByLabel(name,{exact:true});
          await unique(label,name);
          if(await label.textContent()!==expected)return false;
        }
        await active();
        assert.ok(await viewer.evaluate((node,prior)=>node===prior,handle),'Trace viewer changed during sample check');
        current();return true;
      });
    }finally{await handle.dispose();}
    current();
    return {...proof,reused_observed_request:record.request_id<=after,cursor_sample:17,cursor_value:60.06640625,
      cursor_time_seconds:0.0017,active_panel:scope,unique_visible_viewer:true};
  }
  async reopen() {
    const coldStart=this.sequence;
    this.phase='main-entry';
    await this.a.reopenProject();
    return {main:await this.live('reopened-main',coldStart),frozen:await this.frozen('reopened-frozen')};
  }
  async immutability() {
    await this.fixture();assert.ok(this.second.managed);await this.stagedInput();
    assert.equal(digest(await readBound(this.second.managed.path,16*1024*1024)),this.second.receipt.h5_sha256);
    await Promise.all(this.pending);assert.deepEqual(this.a.receipt.failures,[]);
    return {second_fixture_and_managed_source_unchanged:true,staged_second_input_unchanged:true};
  }
}

module.exports={mainReadinessWitness,BoundaryDiagnostics,diagnosticValue,diagnosticUrl,SCENARIO,AUTHORITY,SOURCE,STEPS,gateFields,validateFixturePair,completeSelection,
  selectedWitness,traceWitness,traceAuthority,frozenRead,requireFrozenRequest,frozenNonNavigationRole,bootstrapWitness,frozenListWitness,decodeTrace,SourceBoundary};

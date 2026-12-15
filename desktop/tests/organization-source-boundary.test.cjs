'use strict';
// Source-only controls against inert payloads, DOM witnesses and request events.
// No scientific fixture generation, application launch or native database.
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {EventEmitter}=require('node:events');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {compileFunction}=require('node:vm');
const {createRequire}=require('node:module');
const {createHash}=require('node:crypto');
const {SCENARIO,AUTHORITY,STEPS,gateFields,validateFixturePair,completeSelection,selectedWitness,
  traceWitness,traceAuthority,frozenRead,requireFrozenRequest,frozenNonNavigationRole,bootstrapWitness,frozenListWitness,decodeTrace,SourceBoundary}=require('../e2e/organization-source-boundary.cjs');
const filename=path.resolve(__dirname,'../e2e/organization-acceptance.e2e.cjs');
const {Acceptance,argumentsFrom,gateVersion}=compileFunction(fs.readFileSync(filename,'utf8')+
  '\nreturn {Acceptance,argumentsFrom,gateVersion};',['require','module','__dirname'])(
  createRequire(filename),{exports:{}},path.dirname(filename));
const protocol='00000000-0000-4000-8000-000000000001';
const candidate='00000000-0000-4000-8000-000000000002';
const origin='http://127.0.0.1:4199';
const context={root:`/protocols/${protocol}/workbench/candidates/${candidate}`,candidate_scope_revision:'scope'};
const cli=['--gate','/gate','--output','/out','--candidate-bundle','/candidate','--fixture-directory','/fixture'];
const uid=n=>'10000000-0000-4000-8000-'+n.toString(16).padStart(12,'0');
function oracle(second=false) {
  let n=second?1000:0;const next=()=>uid(++n);
  const value={format:'disco-organization-oracle',version:1,
    namespace:second?'db649560-152a-5fa9-9975-1046efab2e73':'7d0b2031-230f-4d74-9ee2-2064df325fdc',
    protocol:'org.disco.synthetic.OrganizationAcceptance',sample_count:256,sample_rate:10000,units:'pA',
    formula:'global_epoch_ordinal + sample_index / 256',experiment_uuid:next(),animal_uuid:next(),preparation_uuid:next(),cells:[],epochs:[]};
  for(const count of [61,2]) {
    const cell={uuid:next(),group_uuid:next(),block_uuid:next(),epoch_ids:[]};value.cells.push(cell);
    for(let i=0;i<count;i++) {
      const row={uuid:next(),stream_uuid:next(),cell_uuid:cell.uuid,group_uuid:cell.group_uuid,block_uuid:cell.block_uuid,ordinal:value.epochs.length};
      cell.epoch_ids.push(row.uuid);value.epochs.push(row);
    }
  }
  return value;
}
function gate() {return {format:'disco-organization-execution-gate',version:5,scenario:SCENARIO,control_authority:AUTHORITY,
  second_fixture:{directory:'/owned/fixture-b',namespace:'db649560-152a-5fa9-9975-1046efab2e73',
    fixture_receipt_sha256:'a'.repeat(64),h5_sha256:'b'.repeat(64),oracle_sha256:'c'.repeat(64)}};}
function selection(oracle) {return [0,60].map((offset,index)=>({method:'GET',status:200,request_id:index+1,
  url:`${origin}/api/protocols/${protocol}/epochs?selection_receipt=true&limit=60&offset=${offset}`,
  value:{total:63,offset,query_revision:'query',selection_revision:'selection',expected_binding_version:1,
    epochs:oracle.epochs.slice(offset,offset+60).map(row=>({epoch_uuid:row.uuid}))}}));}
function dom(oracle) {return [oracle.cells[0].epoch_ids.slice(0,60),oracle.cells[0].epoch_ids.slice(60),oracle.cells[1].epoch_ids]
  .map(ids=>ids.map(uuid=>({uuid,selected:true,aria_selected:true,disabled:false})));}
function trace(oracle) {
  const row=oracle.epochs[60],source='a'.repeat(64);
  const detail={epoch_uuid:row.uuid,source_reference:{sha256:source},streams:[{uuid:row.stream_uuid,kind:'responses'}]};
  const record={status:200,method:'GET',request_id:1,session_id:'s',url:`${origin}/api/epochs/${row.uuid}/trace?stream_uuid=${row.stream_uuid}&start=0&count=256`,
    value:{epoch_uuid:row.uuid,stream_uuid:row.stream_uuid,source_sha256:source,sample_rate:10000,units:'pA',decimated:false,
      start:0,count:256,total_samples:256,values:Array.from({length:256},(_,i)=>60+i/256)}};
  return {row,source,detail,record};
}
function binary(value,change=()=>{}) {
  const {values,...meta}=value,header={...meta,windows:[{...meta,byte_offset:0,byte_length:2048}]};change(header);
  const raw=Buffer.from(JSON.stringify(header)),start=Math.ceil((8+raw.length)/8)*8,bytes=Buffer.alloc(start+2048);
  bytes.write('DTF1');bytes.writeUInt32LE(raw.length,4);raw.copy(bytes,8);values.forEach((value,index)=>bytes.writeDoubleLE(value,start+index*8));return bytes;
}
function observed() {
  const page=new EventEmitter();page.url=()=>origin+'/';
  const a={page,session:'s',controllerReads:new Set(),receipt:{failures:[]}};
  const scenario=new SourceBoundary(a,{verifyManagedLibrary:()=>{throw Error('Native sentinel');}});scenario.observePage(page);
  return {a,page,scenario};
}
function request(url=origin+`/api/protocols/${protocol}/epochs`,method='GET',posted) {
  return {url:()=>url,method:()=>method,resourceType:()=>'fetch',postDataBuffer:()=>Buffer.from(JSON.stringify(posted))};
}
function respond(page,req,value={},headers={'content-type':'application/json'},status=200) {
  page.emit('response',{request:()=>req,headers:()=>headers,status:()=>status,
    body:async()=>Buffer.isBuffer(value)?value:Buffer.from(JSON.stringify(value))});
}

test('v5 has a closed distinct receipt and leaves baseline/mask steps intact',()=>{
  const baseline=new Acceptance(argumentsFrom(cli)).receipt,mask=new Acceptance(argumentsFrom([...cli,'--scenario','mask-json-roundtrip-v1'])).receipt;
  assert.equal(baseline.format,'disco-organization-acceptance');assert.equal(mask.format,'disco-organization-mask-roundtrip');
  assert.equal(baseline.checks.length,16);assert.equal(mask.checks.length,16);
  assert.deepEqual(baseline.checks.slice(9).map(row=>row.name),['export','readback','first-quit','reopen','reopened-readback','final-quit','immutability']);
  const boundary=new Acceptance(argumentsFrom([...cli,'--scenario',SCENARIO])).receipt;
  assert.equal(boundary.format,'disco-organization-source-boundary');assert.deepEqual(boundary.checks.map(row=>row.name),STEPS);
  for(const suffix of [['--scenario','unknown'],['--scenario',SCENARIO,'--scenario',SCENARIO]])assert.throws(()=>argumentsFrom([...cli,...suffix]));
  assert.throws(()=>gateVersion({...gate(),version:4}),/Explicit writer-drain gate required/);
  assert.throws(()=>gateVersion({...gate(),version:7}),/Explicit import barrier gate required/);
  assert.throws(()=>gateVersion({...gate(),version:8}),/Unsupported/);
});
test('gate refuses omitted, extra or broadened second-fixture authority',()=>{
  gateFields(gate());
  for(const mutate of [g=>delete g.second_fixture,g=>g.second_fixture.extra=true,g=>g.second_fixture.directory='relative',
    g=>g.second_fixture.namespace=uid(80),g=>g.second_fixture.h5_sha256='bad',g=>g.control_authority=['fault'],g=>g.scenario='mask-json-roundtrip-v1']) {
    const value=structuredClone(gate());mutate(value);assert.throws(()=>gateFields(value));
  }
});
test('old gate/new selector and v5/mask mismatch refuse before launcher preflight',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'boundary-gate-')),file=path.join(directory,'gate.json');
  t.after(()=>{fs.unlinkSync(file);fs.rmdirSync(directory);});
  for(const [version,scenario] of [[1,SCENARIO],[2,SCENARIO],[3,SCENARIO],[5,undefined],[5,'mask-json-roundtrip-v1']]) {
    const value=gate();value.version=version;if(version===3){value.scenario='mask-json-roundtrip-v1';value.control_authority=['ordinary-ui-mask-roundtrip'];}
    fs.writeFileSync(file,JSON.stringify(value));const a=new Acceptance({gate:file,scenario});let invoked=false;
    a.verifyLauncherDependencies=async()=>{invoked=true;};await assert.rejects(a.preflight());assert.equal(invoked,false);
  }
});
test('two oracles require disjoint source identities despite equal values and protocol',()=>{
  const first=oracle(),second=oracle(true);validateFixturePair(first,second);
  for(const mutate of [o=>o.namespace=first.namespace,o=>o.experiment_uuid=first.experiment_uuid,o=>o.epochs[3].stream_uuid=first.epochs[3].stream_uuid,
    o=>o.cells[0].group_uuid=o.cells[1].group_uuid,o=>o.epochs.pop(),o=>o.sample_rate=20000,o=>o.protocol='other',o=>o.epochs[5].ordinal=8]) {
    const changed=structuredClone(second);mutate(changed);assert.throws(()=>validateFixturePair(first,changed));
  }
});
test('second fixture byte and regular-file seals are rechecked without execution',async t=>{
  const directory=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'boundary-seals-'))),other=path.join(directory,'a');
  fs.mkdirSync(other);const second=path.join(directory,'b');fs.mkdirSync(second);
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const value=oracle(true),bytes=Buffer.from('inert source-control bytes, not an H5 recording');
  const oracleBytes=Buffer.from(JSON.stringify(value));
  const receipt={status:'passed',namespace:value.namespace,h5_sha256:hash(bytes),oracle_sha256:hash(oracleBytes),
    generator_sha256:'d'.repeat(64),parser_preflight:{status:'passed',parser_sha256:'e'.repeat(64)}};
  const receiptBytes=Buffer.from(JSON.stringify(receipt));
  for(const [name,content] of [['synthetic.h5',bytes],['oracle.json',oracleBytes],['fixture-receipt.json',receiptBytes]])fs.writeFileSync(path.join(second,name),content);
  const g=gate();g.harness_files={'tools/organization_e2e_fixture.py':receipt.generator_sha256};
  g.second_fixture={directory:second,namespace:value.namespace,h5_sha256:receipt.h5_sha256,
    oracle_sha256:receipt.oracle_sha256,fixture_receipt_sha256:hash(receiptBytes)};
  const a={root:directory,receipt:{failures:[]},gate:g,args:{'fixture-directory':other},oracle:oracle(),fixtureReceipt:{h5_sha256:'f'.repeat(64),parser_preflight:receipt.parser_preflight}};
  const scenario=new SourceBoundary(a,{verifyManagedLibrary:()=>{throw Error('Execution forbidden');}});
  assert.equal((await scenario.fixture()).disjoint_scientific_identities,true);
  const staged=await scenario.stageSecond();scenario.second.managed={path:path.join(second,'synthetic.h5')};
  const witness=scenario.second.staged;await scenario.fixture();assert.equal(scenario.second.staged,witness);
  assert.equal(await scenario.stagedInput(),staged);
  assert.equal((await scenario.immutability()).staged_second_input_unchanged,true);
  fs.chmodSync(staged,0o600);fs.writeFileSync(staged,'drift');fs.chmodSync(staged,0o400);
  await assert.rejects(scenario.immutability(),/sealed B/);
  for(const [name,original] of [['synthetic.h5',bytes],['oracle.json',oracleBytes],['fixture-receipt.json',receiptBytes]]) {
    fs.appendFileSync(path.join(second,name),'changed');await assert.rejects(scenario.fixture());fs.writeFileSync(path.join(second,name),original);
  }
  const filename=path.join(second,'oracle.json');fs.renameSync(filename,filename+'.saved');fs.symlinkSync(filename+'.saved',filename);
  await assert.rejects(scenario.fixture(),/canonical/);
});
test('complete selection requires both exact pages with stable binding and membership',()=>{
  const truth=oracle(),pages=selection(truth);assert.equal(completeSelection(pages,truth,1,'query').epoch_ids.length,63);
  for(const mutate of [p=>p.pop(),p=>p.push(p[0]),p=>p[1].value.query_revision='stale',p=>p[1].value.selection_revision='changed',
    p=>p[1].value.expected_binding_version=2,p=>p[1].value.total=62,p=>p[1].value.offset=0,p=>p[1].status=409,
    p=>p[1].value.epochs[0].epoch_uuid=uid(9999),p=>p[1].value.epochs[0].epoch_uuid=p[0].value.epochs[0].epoch_uuid,
    p=>p[0].url+='&cell_uuid='+uid(9000)]) {
    const changed=structuredClone(pages);mutate(changed);assert.throws(()=>completeSelection(changed,truth,1,'query'));
  }
});
test('visible selected UUIDs, not the 63 count, prove final selection',()=>{
  const truth=oracle(),pages=dom(truth),defocused={...pages[1][0],focused_epoch_uuid:truth.epochs[61].uuid};
  assert.equal(selectedWitness(pages,truth,defocused).length,63);
  for(const mutate of [p=>p[0][10].selected=false,p=>p[1][0].aria_selected=false,p=>p[2][0].disabled=true,
    p=>p[2][0].uuid=uid(9000),p=>p[2][0].uuid=p[0][0].uuid,p=>p[0].pop()]) {
    const changed=structuredClone(pages);mutate(changed);assert.throws(()=>selectedWitness(changed,truth,defocused));
  }
  assert.throws(()=>selectedWitness(pages,truth,{...defocused,selected:false}));
  assert.throws(()=>selectedWitness(pages,truth,{...defocused,focused_epoch_uuid:truth.epochs[60].uuid}));
  assert.throws(()=>selectedWitness(pages,truth));
});
test('trace witness rejects equal-valued wrong source, stream, or context',()=>{
  const truth=oracle(),sample=trace(truth);traceWitness(sample.record,sample.detail,truth,sample.source);
  for(const mutate of [s=>s.record.value.source_sha256='b'.repeat(64),s=>s.detail.source_reference.sha256='b'.repeat(64),
    s=>s.record.value.stream_uuid=uid(9000),s=>s.detail.streams[0].uuid=uid(9000),s=>s.record.value.values[17]+=1,
    s=>s.record.value.count=255,s=>s.record.value.units='mV',s=>s.record.url=s.record.url.replace('/api/epochs/','/api/other/')]) {
    const changed=structuredClone(sample);mutate(changed);assert.throws(()=>traceWitness(changed.record,changed.detail,truth,sample.source));
  }
  const prepared={kind:'prepared_display',token:uid(400),project_uuid:uid(401),protocol_uuid:protocol,candidate_revision_uuid:candidate,
    publication_revision:uid(402),view_kind:'workbench_pending',membership_sha256:'e'.repeat(64)};
  sample.record.url=sample.record.url.replace('/api/epochs/',`/api/trace-views/${prepared.token}/epochs/`);
  sample.record.value.read_context=prepared;traceWitness(sample.record,sample.detail,truth,sample.source,prepared);
  assert.throws(()=>traceWitness(sample.record,sample.detail,truth,sample.source,{...prepared,token:uid(403)}));
});
test('DTF1 exact fixture decoder rejects framing, window and sample corruption',()=>{
  const sample=trace(oracle());sample.record.value.read_context={kind:'prepared_display',token:uid(400)};
  const bytes=binary(sample.record.value);assert.deepEqual(decodeTrace(bytes).values,sample.record.value.values);
  for(const mutate of [b=>b.write('BAD!'),b=>b.writeUInt32LE(0,4),b=>b.writeDoubleLE(NaN,b.length-8)]) {
    const changed=Buffer.from(bytes);mutate(changed);assert.throws(()=>decodeTrace(changed));
  }
  assert.throws(()=>decodeTrace(bytes.subarray(0,bytes.length-1)));
  for(const mutate of [h=>h.count=255,h=>h.windows[0].byte_offset=8,h=>h.windows.push(h.windows[0]),
    h=>h.windows[0].source_sha256='f'.repeat(64),h=>h.windows[0].read_context={kind:'prepared_display',token:uid(401)}])
    assert.throws(()=>decodeTrace(binary(sample.record.value,mutate)));
  const corrupt=Buffer.from(bytes);corrupt.writeDoubleLE(999,corrupt.length-8);
  const decoded=decodeTrace(corrupt);assert.throws(()=>traceWitness({...sample.record,value:decoded},sample.detail,oracle(),sample.source));
});
test('prepared display tokens retain project, protocol, candidate and pending-view authority',()=>{
  const c={...context,candidate_revision_uuid:candidate},project=uid(401),offered={kind:'prepared_display',token:uid(400),
    project_uuid:project,protocol_uuid:protocol,candidate_revision_uuid:candidate,publication_revision:uid(402),
    view_kind:'workbench_pending',membership_sha256:'e'.repeat(64)};
  assert.equal(traceAuthority(offered,c,project,protocol),offered);
  for(const mutate of [x=>x.project_uuid=uid(9000),x=>x.protocol_uuid=uid(9000),x=>x.candidate_revision_uuid=uid(9000),
    x=>x.view_kind='workbench_selected',x=>x.token='display-string',x=>x.extra='authority',x=>x.membership_sha256='bad']) {
    const value=structuredClone(offered);mutate(value);assert.throws(()=>traceAuthority(value,c,project,protocol));
  }
});
test('frozen reads cannot borrow live, foreign candidate, presentation or selection authority',()=>{
  const row={path:'/api'+context.root+'/epochs',url:origin+'/api'+context.root+'/epochs?candidate_scope_revision=scope',method:'GET',status:200,value:{candidate_scope_revision:'scope',query_revision:'scope'}};
  assert.equal(frozenRead(row,context,protocol),true);
  for(const mutate of [r=>r.url=r.url.replace('=scope','=presentation'),r=>r.value.query_revision='live',
    r=>r.url+='&cohort_key=presentation',r=>r.url+='&selection_token=unissued',
    r=>r.path=r.path.replace(candidate,uid(999)),r=>{r.path=`/api/protocols/${protocol}/epochs`;r.url=origin+r.path;},
    r=>{r.path='/api/tree-pages';r.posted={protocol_uuid:protocol};}]) {
    const changed=structuredClone(row);mutate(changed);assert.throws(()=>frozenRead(changed,context,protocol));
  }
  assert.equal(frozenRead({path:'/api/overview',url:origin+'/api/overview',method:'GET',status:200},context,protocol),false);
});
function frozenOpening() {
  const fixture=observed(),{a,page,scenario}=fixture,A=oracle(),B=oracle(true),project=uid(9001);
  const bound={...context,candidate_revision_uuid:candidate,candidate_recipe_sha256:'d'.repeat(64),actor:uid(9002),
    expected_binding_version:1,publication_blocked:false,generation:{generation:1},counts:{pending_epochs:63,pending_cells:2},
    protocol:{definition:{protocol_uuid:protocol,project_uuid:project},counts:{epochs:63},review_scope:'incoming_candidate',
      query_revision:'scope',expected_binding_version:1}};
  const initial={contract_version:1,kind:'workbench_initial_page',root:bound.root,project_uuid:project,
    protocol_uuid:protocol,candidate_revision_uuid:candidate,actor:bound.actor,context:bound,
    request:{filters:{},offset:0,limit:60,include_cells:true},page:{offset:0,limit:60,total:63,
      candidate_scope_revision:'scope',query_revision:'scope',expected_binding_version:1,generation:bound.generation,
      epochs:B.epochs.slice(0,60).map(row=>({epoch_uuid:row.uuid,cell_uuid:row.cell_uuid})),
      cells:B.cells.map(row=>({cell_uuid:row.uuid,epochs:row.epoch_ids.length}))}};
  const base={session_id:a.session,page,controller_read:false,phase:'frozen-open',status:200};
  const queue={...base,request_id:1,method:'GET',path:`/api/protocols/${protocol}/workbench`,
    value:{queue_revision:'queue',pending_epoch_count:63}};
  queue.url=origin+queue.path+'?limit=20';
  const row={...base,request_id:2,method:'POST',path:queue.path+'/prepare',sha256:'e'.repeat(64),
    posted:{expected_queue_revision:'queue'},context_fresh:true,value:{root:bound.root,queue_revision:'queue',bootstrap:initial,context:bound}};
  row.url=origin+row.path+'?include_initial_page=true';
  const recipe={content_sha256:bound.candidate_recipe_sha256,epochs:[...A.epochs,...B.epochs],source_revisions:['a'.repeat(64),'b'.repeat(64)]};
  Object.assign(a,{oracle:A,project,fixtureReceipt:{h5_sha256:'a'.repeat(64)},poll:fn=>fn(),api:async path=>{
    assert.equal(path,'/api/explore/revisions/'+candidate);return {recipe};}});
  Object.assign(scenario,{pinId:protocol,binding:1,second:{oracle:B,receipt:{h5_sha256:'b'.repeat(64)}},records:[queue,row]});
  return {...fixture,A,B,bound,row,queue,recipe,initial};
}
test('actual context opening validates bootstrap without requiring a duplicate epoch-page fetch',async()=>{
  const f=frozenOpening();await f.scenario.contextAfter(0);
  assert.equal(f.scenario.context.candidate_recipe_sha256,f.recipe.content_sha256);
  assert.deepEqual(f.scenario.bootstrap.epoch_ids,f.B.epochs.slice(0,60).map(row=>row.uuid));
  assert.equal(f.scenario.bootstrap.request_id,2);assert.equal(f.scenario.records.length,2);
  assert.equal(f.scenario.auditFrozen(0).reads.length,2);
});
test('opening audit includes initial page responses initiated before later frozen browsing',async()=>{
  const f=frozenOpening();await f.scenario.contextAfter(0);
  const initial={...f.row,request_id:3,method:'GET',path:'/api'+f.bound.root+'/epochs',posted:undefined,
    url:origin+'/api'+f.bound.root+'/epochs?candidate_scope_revision=scope',value:structuredClone(f.initial.page)};
  f.scenario.records.push(initial);f.scenario.phase='frozen-browse';
  assert.equal(f.scenario.auditFrozen(0).bound.length,1);
  initial.value.epochs[0].epoch_uuid=f.A.epochs[0].uuid;
  assert.throws(()=>f.scenario.auditFrozen(0),/Frozen list page/);
});
for(const [name,change] of [
  ['wrong bootstrap root',f=>{f.initial.root='/protocols/foreign/workbench/candidates/foreign';}],
  ['wrong bootstrap revision',f=>{f.initial.page.candidate_scope_revision='wrong';}],
  ['wrong bootstrap query revision',f=>{f.initial.page.query_revision='wrong';}],
  ['wrong initial membership',f=>{f.initial.page.epochs[0].epoch_uuid=f.A.epochs[0].uuid;}],
  ['wrong initial cell identity',f=>{f.initial.page.epochs[0].cell_uuid=f.A.cells[0].uuid;}],
  ['missing initial epoch',f=>{f.initial.page.epochs.pop();}],
  ['foreign bootstrap project',f=>{f.initial.project_uuid=uid(9003);}],
  ['wrong context recipe hash',f=>{f.bound.candidate_recipe_sha256='f'.repeat(64);}],
  ['wrong independent recipe hash',f=>{f.recipe.content_sha256='f'.repeat(64);}],
  ['absent bootstrap',f=>{delete f.row.value.bootstrap;}],
])test('actual frozen context opening refuses '+name,async()=>{
  const f=frozenOpening();change(f);
  await assert.rejects(f.scenario.contextAfter(0));assert.equal(f.scenario.context,undefined);
});
test('initial standalone frozen list pages validate membership as well as scope',()=>{
  const f=frozenOpening(),row={method:'GET',status:200,path:'/api'+f.bound.root+'/epochs',
    url:origin+'/api'+f.bound.root+'/epochs?candidate_scope_revision=scope',value:structuredClone(f.initial.page)};
  assert.equal(frozenRead(row,f.bound,protocol),true);
  assert.deepEqual(frozenListWitness(row,f.bound,f.B),f.B.epochs.slice(0,60).map(row=>row.uuid));
  row.value.epochs[0].epoch_uuid=f.A.epochs[0].uuid;
  assert.throws(()=>frozenListWitness(row,f.bound,f.B));
});
for(const fallback of [`/api/epochs/${uid(9010)}`,`/api/epochs/${uid(9010)}/metadata`,
  `/api/epochs/${uid(9010)}/trace`,`/api/protocols/${uid(9011)}/epochs`,
  `/api/protocols/${uid(9011)}/workbench/candidates/${candidate}/epochs`,
  `/api/protocols/${protocol}/cells`,'/api/tree-pages','/api/explore/epochs'])
  test('frozen initiation rejects unclassified navigation before any response '+fallback,async()=>{
    const {a,page,scenario}=observed();scenario.pinId=protocol;scenario.phase='frozen-open';scenario.frozenWindowActive=true;
    const req=request(origin+fallback);page.emit('request',req);
    assert.equal(a.receipt.failures.length,1);assert.match(a.receipt.failures[0].message,/Unclassified scientific navigation/);
    assert.throws(()=>frozenRead({path:fallback,url:origin+fallback,method:'GET',status:200,value:{}},context,protocol));
  });
test('frozen-window exceptions are explicit endpoint roles, not component-ownership guesses',()=>{
  const row={path:`/api/protocols/${protocol}/overview`,url:origin+`/api/protocols/${protocol}/overview`,method:'GET',status:200};
  requireFrozenRequest(row,protocol);assert.equal(frozenNonNavigationRole(row,context,protocol),'catalog-overview');
  for(const path of [row.path+'/epochs',`/api/protocols/${uid(9020)}/overview`,'/api/explore/unknown'])
    assert.throws(()=>requireFrozenRequest({...row,path},protocol));
});
test('request provenance excludes missing initiation, wrong page/origin, controller and old session',async()=>{
  const {a,page,scenario}=observed(),req=request();respond(page,req);await Promise.all(scenario.pending);assert.equal(scenario.current().length,0);
  page.emit('request',req);respond(page,req);await Promise.all(scenario.pending);assert.equal(scenario.current().length,1);
  assert.equal(scenario.current(1).length,0);a.session='next';assert.equal(scenario.current().length,0);
  const foreign=request('http://127.0.0.1:4200/api/epochs/'+uid(5));page.emit('request',foreign);respond(page,foreign);await Promise.all(scenario.pending);assert.equal(scenario.current().length,0);
  a.controllerReads.add(new URL(req.url()).pathname);page.emit('request',req);respond(page,req);await Promise.all(scenario.pending);assert.equal(scenario.current().length,0);
  a.controllerReads.clear();a.page=new EventEmitter();page.emit('request',req);respond(page,req);await Promise.all(scenario.pending);assert.equal(scenario.current().length,0);
});
test('observer decodes real bounded binary bytes and refuses scientific writes',async()=>{
  const {a,page,scenario}=observed(),sample=trace(oracle()),req=request(sample.record.url);
  page.emit('request',req);respond(page,req,binary(sample.record.value),{'content-type':'application/vnd.disco.trace-f64le.v1'});
  await Promise.all(scenario.pending);assert.deepEqual(scenario.current()[0].value.values,sample.record.value.values);
  page.emit('request',request(origin+`/api/protocols/${protocol}/workbench/merge-all`,'POST',{}));
  assert.equal(a.receipt.failures[0].kind,'boundary-request-observation');assert.throws(()=>scenario.current());
});

function liveCollapseFixture(fault='none'){
  const {a,page,scenario:s}=observed(),calls=[];
  a.oracle=oracle();a.poll=async fn=>{for(let i=0;i<3;i++){const value=await fn();if(value)return value;}throw Error('Bounded observation expired');};
  s.phase='main';s.pinId=protocol;s.binding=1;
  const cell=a.oracle.cells[1],focus={cell_uuid:cell.uuid,focused_epoch_uuid:cell.epoch_ids[0],renderer_page_request_id:107};
  const read={request_id:107,page,session_id:a.session,phase:'main',controller_read:false,frozen_window:false,
    method:'GET',path:'/api/protocols/'+protocol+'/epochs',transport_state:'finished',
    completion:{status:200,sha256:'a'.repeat(64),value:{expected_binding_version:1,query_revision:'query',offset:0,limit:60,total:2,
      epochs:cell.epoch_ids.map(epoch_uuid=>({epoch_uuid,cell_uuid:cell.uuid}))}}};
  read.url=origin+read.path+'?cell_uuid='+cell.uuid+'&limit=60&offset=0';s.requestObservations.push(read);
  let closed=false,split=false;
  const visible={count:async()=>1,isVisible:async()=>true,isEnabled:async()=>true};
  const node=n=>({count:async()=>n,isVisible:async()=>n>0});
  const bar={...visible,getByLabel:(label,{exact})=>{
    assert.equal(exact,true);assert.ok(['63 epochs selected','2 selected cells'].includes(label));
    return node(closed&&fault===label?0:1);
  }};
  const list={...visible,count:async()=>split&&fault!=='list-remains'?0:fault==='duplicate-list'?2:1,
    locator:q=>{
      switch(q){
        case '.inspection-cell-tree[data-inspection-membership-ready="true"]':return node(fault==='unready'?0:1);
        case 'details.cell-tree-date':return node(fault==='lost-date'&&closed?0:1);
        case 'details.cell-tree-cell':return node(fault==='lost-cell'&&closed?1:2);
        case '[role="alert"]':return node(fault==='hidden-error'?1:0);
        case 'details.cell-tree-date[open]':return node(!closed||fault==='open-date'?1:0);
        case 'details.cell-tree-cell[open]':return node(!closed||fault==='open-cell'?1:0);
        case '[data-inspection-page-ready]':return node(!closed||fault==='mounted-page'?2:0);
        case '.cell-tree-epoch':return node(!closed||fault==='mounted-row'?2:0);
        case '.cell-tree-epoch > button[aria-current="true"]':return {...visible,getAttribute:async()=>fault==='wrong-focus'?'Cell epoch 2':'Cell epoch 1'};
        default:throw Error('Unexpected list selector '+q);
      }
    }};
  const inspector={...visible,locator:q=>{assert.equal(q,'.tree-scroll[aria-label="Date, cell and epoch overview"]:visible');return list;},
    getByRole:(role,{name,exact})=>{
      assert.equal(role,'button');assert.equal(exact,true);
      if(name==='Collapse all')return {...visible,count:async()=>fault==='duplicate-button'?2:1,isEnabled:async()=>fault!=='disabled',
        click:async()=>{assert.ok(!closed&&!split);calls.push(name);closed=true;}};
      assert.ok(['Epochs','Split tree'].includes(name));
      return {...visible,getAttribute:async attr=>{
        assert.equal(attr,'aria-pressed');return String(name==='Epochs'?!split&&fault!=='wrong-mode':split&&fault!=='split-inactive');
      },click:async()=>{assert.equal(name,'Split tree');assert.ok(closed&&!split);calls.push(name);split=true;}};
    }};
  const panel={...visible,locator:q=>q==='.epoch-inspector-mode:visible'?inspector:node(fault==='alert'?1:0)};
  page.locator=q=>q.startsWith('[data-retained-panel=')?panel:{...visible,getAttribute:async()=>fault==='foreign-pin'?null:'page'};
  return {a,s,read,focus,calls,bar,run:(label='live-first')=>s.collapseLiveList(label,focus,bar,'query')};
}
for(const label of ['live-first','main-return','reopened-main'])test('live Epochs collapses before Split tree with complete selection '+label,async()=>{
  const f=liveCollapseFixture(),proof=await f.run(label);
  assert.deepEqual(f.calls,['Collapse all','Split tree']);assert.equal(proof.focus_read.request_id,107);
  assert.equal(proof.focus_read.response_sha256,'a'.repeat(64));assert.equal(proof.session_id,f.a.session);
  assert.equal(proof.transition,label);assert.deepEqual(proof.closed,{open_dates:0,open_cells:0,mounted_page_nodes:0,epoch_rows:0});
  assert.equal(proof.selected_epochs,63);assert.equal(proof.selected_cells,2);assert.equal(proof.visible_lists,0);
});
for(const fault of ['duplicate-list','duplicate-button','disabled','alert','wrong-mode','foreign-pin','unready','hidden-error','wrong-focus',
  'open-date','open-cell','mounted-page','mounted-row','lost-date','lost-cell','63 epochs selected','2 selected cells','list-remains','split-inactive'])
  test('live list collapse refuses '+fault,async()=>{
    const f=liveCollapseFixture(fault);await assert.rejects(f.run());
    assert.equal(f.calls.includes('Split tree'),['list-remains','split-inactive'].includes(fault));
    assert.ok(f.calls.filter(name=>name==='Collapse all').length<=1);
  });
for(const [name,change] of [
  ['frozen',f=>f.s.frozenWindowActive=true],['not live Main',f=>f.s.phase='main-entry'],['foreign page',f=>f.read.page={}],
  ['old session',f=>f.read.session_id='old'],['controller',f=>f.read.controller_read=true],['wrong cell',f=>f.focus.cell_uuid=uid(999)],
  ['wrong focus',f=>f.focus.focused_epoch_uuid=uid(999)],['pending',f=>f.read.transport_state='pending'],
  ['failed',f=>f.read.transport_state='failed'],['undecoded',f=>delete f.read.completion],['HTTP failure',f=>f.read.completion.status=409],
  ['wrong query',f=>f.read.completion.value.query_revision='other'],['wrong membership',f=>f.read.completion.value.epochs=[]],
  ['different binding',f=>f.read.completion.value.expected_binding_version=2]
])test('live collapse requires the actual current focus receipt '+name,async()=>{
  const f=liveCollapseFixture();change(f);await assert.rejects(f.run());assert.deepEqual(f.calls,[]);
});
test('live workflow records the collapse between focus and defocused row check before deselection',async()=>{
  const {s,a,focus,calls,bar}=liveCollapseFixture(),page=a.page,locate=page.locator;
  page.locator=q=>q.startsWith('.hierarchy-tree')?{click:async()=>{}}:locate(q);
  page.getByRole=(role,{name})=>{assert.equal(role,'status');assert.equal(name,'Current selection');return bar;};
  const metric=bar.getByLabel;
  bar.getByLabel=(...args)=>({...metric(...args),waitFor:async()=>{}});
  bar.waitFor=async()=>{};bar.getByRole=(_role,{name})=>({click:async()=>calls.push(name)});
  s.openMain=async()=>{};s.mainSnapshot=async()=>({binding:1,query_revision:'query'});
  s.current=()=>selection(a.oracle).map(row=>({...row,path:'/api/protocols/'+protocol+'/epochs'}));
  const pages=dom(a.oracle);
  s.treePage=async(_truth,index,offset)=>{if(calls.includes('Split tree'))calls.push('check-defocused');return pages[index===1?2:offset===60?1:0];};
  s.moveSelectionFocus=async()=>{calls.push('focus');return focus;};
  let saved;s.save=async(name,value)=>{saved=value;calls.push(name);};
  a.fixtureReceipt={};s.trace=async()=>({});a.screenshot=async()=>{};
  const result=await s.live('live-first');
  assert.deepEqual(calls,['Select all','focus','Collapse all','Split tree','check-defocused','live-first-selected-dom','Deselect all']);
  assert.deepEqual(result.list_collapse,saved.list_collapse);assert.equal(saved.list_collapse.focus_read.transport_state,'finished');
  assert.equal(saved.list_collapse.focus_read.status,200);assert.equal(saved.selected_epoch_uuids.length,63);
});

function traceViewerFixture(incoming,fault=''){
  const {page,a,scenario:s}=observed(),truth=oracle(incoming),sample=trace(truth),events=[];
  const panelName=incoming?'workbench':'inspect',ctx=incoming?{...context,candidate_revision_uuid:candidate,expected_binding_version:1}:null;
  const path='/api'+(incoming?ctx.root:'')+'/epochs/'+sample.row.uuid+'/trace';
  const query='?stream_uuid='+sample.row.stream_uuid+(incoming?'&candidate_scope_revision=scope':'');
  s.records.push({...sample.record,page,session_id:a.session,path,url:origin+path+query,controller_read:false,sha256:'c'.repeat(64)});
  a.project='project';a.oracle=incoming?oracle():truth;a.api=async()=>sample.detail;
  a.poll=async fn=>{for(let i=0;i<2;i++){const result=await fn();if(result)return result;}throw Error('Bounded observation expired');};
  Object.assign(s,{phase:incoming?'frozen-browse':'main',context:ctx,second:{oracle:truth},pinId:protocol,binding:1,
    frozenWindowActive:incoming,treePage:async()=>{s.frozenStage='tree-page';}});
  const control=(name,extra={})=>({count:async()=>fault==='duplicate-'+name?2:1,isVisible:async()=>fault!=='hidden-'+name,
    isEnabled:async()=>fault!=='disabled-'+name,...extra});
  const viewerNode={},handle={dispose:async()=>events.push('released')};
  const fieldValues=new Map([['Recorded sample index','17'],['Time from stream start in seconds','0.0017 s'],['Recorded response and scientific units','60.06640625 pA']]);
  const output=control('output',{getByLabel:(name,options)=>{
    assert.ok(options.exact&&fieldValues.has(name));
    return control('field',{textContent:async()=>fault===name?'incorrect':fieldValues.get(name)});
  }});
  const cursor=control('cursor',{fill:async value=>{
    assert.equal(value,'17');events.push('fill');
    if(fault==='page')a.page={};
    if(fault==='session')a.session='changed';
    if(fault==='project')a.project='changed';
    if(fault==='pin')s.pinId='changed';
    if(fault==='binding')s.binding++;
    if(fault==='context')s.context={...ctx};
    if(fault==='scope')ctx.candidate_scope_revision='changed';
    if(fault==='phase')s.phase='other';
    if(fault==='guard')s.frozenWindowActive=false;
  },inputValue:async()=>fault==='cursor-index'?'18':'17'});
  const viewer=control('viewer',{elementHandle:async()=>handle,
    evaluate:async(fn,expected)=>{assert.equal(expected,handle);return fn(viewerNode,fault==='replacement'?{}:viewerNode);},
    getByRole:(role,{name,exact})=>{
      assert.equal(exact,true);
      if(role==='spinbutton'){assert.equal(name,'Exact sample index for cursor');return cursor;}
      assert.equal(role,'status');assert.equal(name,'Recorded sample readout');return output;
    },locator:selector=>{
      if(selector==='canvas.tv-base:visible')return control('canvas',{evaluate:async fn=>fn({width:fault==='empty-canvas'?0:100,height:50})});
      return {count:async()=>selector.includes('.tv-error')?Number(fault==='error'):Number(fault==='loading')};
    }});
  const inspector=control('inspector',{
    locator:selector=>{
      if(selector.includes('epoch-navigation'))return control('position',{textContent:async()=>fault==='position'?'Wrong':'Epoch 61 of 63 matching epochs'});
      assert.ok(selector.includes(sample.row.uuid));return control('epoch',{click:async()=>events.push('focus')});
    },
    getByRole:(role,{name,exact})=>{assert.equal(role,'region');assert.equal(name,'Recorded response viewer');assert.equal(exact,true);return viewer;}
  });
  const owner=control('owner',{locator:selector=>{assert.equal(selector,'.epoch-inspector-mode:visible');return inspector;}});
  const panel=control('panel',{locator:selector=>{
    if(!incoming)return owner.locator(selector);
    assert.equal(selector,'.incoming-browser[aria-label="Incoming epoch browser"]:visible');return owner;
  }});
  page.getByRole=(role,{name,exact})=>{assert.equal(role,'tab');assert.equal(name,incoming?'Workbench':'Inspect');assert.ok(exact);
    return control('tab',{getAttribute:async()=>fault==='inactive'?'false':'true'});};
  page.locator=selector=>{
    if(selector.startsWith('[data-protocol-shortcut'))return control('shortcut',{getAttribute:async()=>fault==='wrong-pin'?null:'page'});
    assert.equal(selector,`[data-retained-panel="${panelName}"][data-retained-panel-active="true"]:visible`);return panel;
  };
  return {events,s,run:()=>s.trace(truth,sample.source,ctx)};
}
for(const incoming of [false,true])test('Task05 sample and canvas use only the active '+(incoming?'Incoming':'Main')+' viewer',async()=>{
  const f=traceViewerFixture(incoming),proof=await f.run();
  assert.deepEqual(f.events,['focus','fill','released']);assert.equal(proof.active_panel,incoming?'workbench':'inspect');
  assert.equal(proof.unique_visible_viewer,true);assert.equal(proof.cursor_sample,17);assert.equal(proof.cursor_value,60.06640625);
  assert.equal(proof.analytic_exact,true);if(incoming)assert.equal(f.s.frozenStage,'trace');
});
for(const fault of ['duplicate-panel','hidden-owner','inactive','wrong-pin','duplicate-viewer','hidden-viewer','duplicate-canvas',
  'empty-canvas','loading','error','disabled-cursor','duplicate-cursor','duplicate-output','hidden-output','duplicate-field',
  'hidden-field','position','cursor-index','Recorded sample index','Time from stream start in seconds','Recorded response and scientific units',
  'page','session','project','pin','binding','context','scope','phase','guard','replacement'])
  test('Task05 trace refuses '+fault,async()=>{
    const f=traceViewerFixture(true,fault);await assert.rejects(f.run());assert.equal(f.s.frozenStage,'trace');
    if(f.events.includes('fill'))assert.equal(f.events.at(-1),'released');
  });

function selectedMainFixture(fault=''){
  const {page,a,scenario:s}=observed(),truth=oracle(),calls=[];
  const cell=truth.cells[1],pages=selection(truth);
  truth.epochs.forEach(row=>row.start_time='01/01/2026 00:00:00');
  const complete=completeSelection(pages,truth,1,'query');
  const ready={count:async()=>1,isVisible:async()=>true,isEnabled:async()=>true};
  let cellOpen=fault==='already-open',dateOpen=fault!=='all-closed',protocolOpen=dateOpen;
  const expanded=field=>field==='cell'?cellOpen:field==='protocol'?protocolOpen:dateOpen;
  const value=field=>field==='cell'?cell.uuid:field==='protocol'?truth.protocol:'2026-01-01';
  const rows=dom(truth)[2];
  if(fault==='unselected')rows[0].selected=false;
  if(fault==='aria')rows[1].aria_selected=false;
  if(fault==='disabled-row')rows[1].disabled=true;
  if(fault==='incomplete')rows.pop();
  const level=depth=>({...ready,locator:query=>{
    if(query.includes('data-epoch-uuid')){
      return {...ready,count:async()=>cellOpen&&query.includes(cell.epoch_ids[0])?1:0,
        locator:()=>({locator:()=>({evaluateAll:async()=>rows})})};
    }
    const field=['date','protocol','cell'][depth];assert.ok(query.includes('Field: '+field));
    assert.ok(query.includes('Source value: '+JSON.stringify(value(field))));
    return {...ready,count:async()=>fault==='duplicate'?2:1,isEnabled:async()=>fault!=='disabled',
      getAttribute:async name=>name==='aria-expanded'?String(expanded(field)):
        'Field: '+field+'\nSource value: '+JSON.stringify(fault==='wrong-branch'?'other':value(field)),
      locator:()=>({locator:()=>level(depth+1)}),
      click:()=>{throw Error('No mouse targeting permitted');},
      press:async(key,options)=>{
        assert.equal(key,'ArrowRight');assert.ok(options.timeout>0&&options.timeout<=30000);
        assert.ok(!expanded(field));calls.push(field);
        if(fault==='no-transition')return;
        if(field==='date')dateOpen=true;else if(field==='protocol')protocolOpen=true;else cellOpen=true;
        if(fault==='session')a.session='changed';
        if(fault==='binding')s.binding++;
      }};
  }});
  const tree=level(0),bar={...ready,getByLabel:label=>({...ready,
    isVisible:async()=>!(cellOpen&&fault===label)})};
  const panel={...ready,getByRole:role=>role==='tree'?tree:{getAttribute:async()=>fault==='wrong-mode'?'false':'true'},
    locator:()=>({count:async()=>fault==='alert'?1:0})};
  page.locator=q=>q.includes('protocol-shortcut')?{getAttribute:async()=>fault==='foreign-pin'?null:'page'}:panel;
  Object.assign(a,{oracle:truth,project:'project',budget:n=>n,waitForHierarchyReady:async()=>tree,
    expandTo:()=>{throw Error('Mouse expansion forbidden');},
    poll:async fn=>{const result=await fn();if(!result)throw Error('Bounded poll expired');return result;}});
  Object.assign(s,{phase:'main',binding:1,pinId:protocol});
  const reads=pages.map(completion=>({...completion,page,session_id:a.session,controller_read:false,phase:'main',
    path:'/api/protocols/'+protocol+'/epochs',transport_state:'finished',completion}));
  if(fault==='extra-request')reads.push({...reads[0],request_id:3});
  if(fault==='pending')reads[0].transport_state='pending';
  if(fault==='foreign-page')reads[0].page={};
  if(fault==='controller')reads[0].controller_read=true;
  if(fault==='changed-selection')reads[0].completion.value.selection_revision='stale';
  if(fault==='frozen')s.frozenWindowActive=true;
  s.requestObservations=reads;
  const run={page,session:a.session,binding:1,protocol,project:a.project,bar,oracle:truth,complete,after:0,keys:[],label:'main-return'};
  return {s,run,calls,read:()=>s.treePage(truth,1,0,run)};
}
for(const [mode,keys] of [['normal',['cell']],['all-closed',['date','protocol','cell']],['already-open',[]]])
  test('selected Main only expands required closed branches '+mode,async()=>{
    const f=selectedMainFixture(mode);const rows=await f.read();
    assert.equal(rows.length,2);assert.deepEqual(f.calls,keys);assert.deepEqual(f.run.keys.map(item=>item.field),keys);
    assert.ok(f.run.keys.every(item=>item.key==='ArrowRight'&&!item.before&&item.after));
  });
for(const fault of ['duplicate','disabled','wrong-branch','no-transition','session','binding','wrong-mode','alert','foreign-pin',
  'extra-request','pending','foreign-page','controller','changed-selection','frozen','unselected','aria','disabled-row',
  'incomplete','63 epochs selected','2 selected cells'])
  test('selected Main refuses '+fault+' without reselecting',async()=>{
    const f=selectedMainFixture(fault);await assert.rejects(f.read());assert.ok(f.calls.length<=1);
    const evidence=f.s.diagnostics.snapshot().selected_page_failure;
    assert.equal(evidence.visit,'main-return');assert.equal(evidence.cell_index,1);assert.equal(evidence.offset,0);
    assert.ok(evidence.frames.length&&evidence.frames.length<=4);
    if(fault==='unselected'){assert.equal(evidence.selected,1);assert.equal(evidence.aria_selected,2);}
    assert.ok(!JSON.stringify(evidence).includes('http'));
  });

// Drive real observer event handlers. No Workbench component internals.
async function coldHTTP(){
  const f=frozenOpening(),{a,page,scenario:s,initial,queue,row,B,bound}=f;
  const old={...bound,candidate_scope_revision:'1'.repeat(64)};
  const scope='2'.repeat(64),generation={metadata:'m',source:'s',annotation:'a',binding:'b',publication:uid(4),typed:null};
  Object.assign(bound,{contract_version:1,candidate_scope_revision:scope,query_revision:scope,generation});
  bound.protocol.query_revision=scope;
  bound.protocol.expected_query_revision=bound.expected_query_revision='expected';
  Object.assign(initial.page,{candidate_scope_revision:scope,query_revision:scope,generation});
  const queue_revision='3'.repeat(64);
  Object.assign(queue.value,{contract_version:1,pending_cell_count:2,queue_revision,capabilities:{initial_page:true}});
  const prepare={...row.value,context:old,candidate_scope_revision:old.candidate_scope_revision,contract_version:1,
    kind:'workbench_pending_union',actor:bound.actor,protocol_uuid:protocol,candidate_revision_uuid:candidate,queue_revision};
  const ui={visible:true,pin:true,active:true,error:false},saved=[];
  const visible={count:async()=>1,isVisible:async()=>ui.visible,waitFor:async()=>{},
    getAttribute:async name=>name==='aria-current'?(ui.pin?'page':null):String(ui.active),
    locator:q=>q.includes('alert')?{count:async()=>Number(ui.error)}:visible};
  page.locator=()=>visible;page.getByRole=()=>visible;
  Object.assign(a,{profile:bound.actor,firstSession:'first',poll:async fn=>{
    for(let i=0;i<4;i++){const value=await fn();if(value)return value;await new Promise(resolve=>setImmediate(resolve));}
    throw Error('Cold evidence unavailable');
  }});
  Object.assign(s,{phase:'main-entry',records:[],context:old,contextRecord:{session_id:a.firstSession,page:{}},
    save:async(name,proof)=>saved.push({name,proof})});
  const send=(url,value,body)=>{
    const req=request(url,body?'POST':'GET',body);page.emit('request',req);respond(page,req,value);page.emit('requestfinished',req);
    return s.requestObservations.at(-1);
  };
  const sendQueue=()=>send(queue.url,queue.value);
  const sendGet=()=>send(origin+'/api'+bound.root+'/context?include_initial_page=true',{...bound,bootstrap:initial});
  const sendPrepare=()=>send(row.url,prepare,{expected_queue_revision:queue_revision});
  const rows=[sendQueue(),sendGet(),sendPrepare()];await Promise.all(s.pending);
  const capture=()=>s.captureColdBootstrap(0);
  const begin=()=>{s.frozenWindowActive=true;s.phase='frozen-open';};
  const open=()=>s.openColdContext(3);
  const navigation=async()=>{
    const reads=[],url=origin+'/api'+bound.root+'/epochs?candidate_scope_revision='+scope+'&limit=60';
    for(const [i,offset] of [[-1,60],[0,0],[1,0],[0,60]]){
      const members=i<0?B.epochs.map(e=>e.uuid):B.cells[i].epoch_ids;
      const epochs=members.slice(offset,offset+60).map(epoch_uuid=>({epoch_uuid,cell_uuid:B.epochs.find(e=>e.uuid===epoch_uuid).cell_uuid}));
      reads.push(send(url+'&offset='+offset+(i<0?'&include_cells=true':'&cell_uuid='+B.cells[i].uuid),{
        ...initial.page,offset,total:members.length,epochs}));
    }
    const epoch=B.epochs[61],token=uid(990);
    reads.push(send(origin+'/api/trace-views/'+token+'/epochs/'+epoch.uuid+'/trace',{
      epoch_uuid:epoch.uuid,stream_uuid:epoch.stream_uuid,source_sha256:'b'.repeat(64),
      read_context:{kind:'prepared_display',token,project_uuid:a.project,protocol_uuid:protocol,candidate_revision_uuid:candidate,
        view_kind:'workbench_pending',publication_revision:uid(991),membership_sha256:'5'.repeat(64)}}));
    await Promise.all(s.pending);return reads;
  };
  return {...f,s,ui,saved,rows,old,capture,begin,open,sendQueue,sendGet,sendPrepare,navigation};
}
test('automatic cold bootstrap is a distinct HTTP witness, requiring renewed post-click evidence',async()=>{
  const f=await coldHTTP();
  const {s,saved,old}=f;
  assert.equal(f.rows[2].completion.context_fresh,false);
  await f.capture();assert.equal(s.context,old);
  assert.equal(saved[0].name,'reopened-automatic-bootstrap');
  assert.equal(saved[0].proof.queue.request_id,1);assert.equal(saved[0].proof.matching_context_get.request_id,2);
  assert.equal(saved[0].proof.prepare.request_id,3);
  f.begin();await f.navigation();const proof=await f.open();
  assert.equal(proof.authority,'earlier-cold-session-http-bootstrap');
  assert.equal(s.context.candidate_scope_revision,f.bound.candidate_scope_revision);
  assert.notEqual(s.context.candidate_scope_revision,old.candidate_scope_revision);
  assert.equal(s.contextRecord.request_id,3);
  assert.deepEqual(Object.values(proof.fresh_opening.pages).map(row=>row.request_id),[4,5,6,7]);
  assert.equal(proof.fresh_opening.trace.request_id,8);
  assert.deepEqual(s.current(3).map(row=>row.request_id),[4,5,6,7,8]);
  f.sendGet();assert.throws(()=>s.checkColdRows(s.coldBootstrap,s.coldBootstrap.all));
});
for(const method of ['sendGet','sendPrepare'])test('post-click '+method+' takes precedence and needs its own valid bootstrap',async()=>{
  const f=await coldHTTP();await f.capture();f.begin();f[method]();await Promise.all(f.s.pending);
  const proof=await f.open();assert.equal(proof.authority,'post-click-http-bootstrap');
  assert.equal(proof.selected_request_id,4);assert.equal(f.s.contextRecord.request_id,4);
});
for(const [name,change] of [
  ['foreign page',f=>f.rows[1].page={}],['old session',f=>f.rows[2].session_id='first'],
  ['controller queue',f=>f.rows[0].controller_read=true],['changed profile',f=>f.a.profile=uid(999)],
  ['hidden browser',f=>f.ui.visible=false],['wrong tab',f=>f.ui.active=false],['stale pin',f=>f.ui.pin=false],
  ['alert',f=>f.ui.error=true],['missing context',f=>f.s.requestObservations.splice(1,1)],
  ['competing context',f=>f.sendGet()],['duplicate prepare',f=>f.sendPrepare()],
  ['pending automatic prepare',f=>f.rows[2].transport_state='pending'],['failed context',f=>f.rows[1].transport_state='failed'],
  ['wrong queue count',f=>f.rows[0].completion.value.pending_epoch_count=62],
  ['unconfirmed terminal order',f=>delete f.rows[1].terminal_order],
  ['terminal error',f=>f.rows[2].http_status=409],
  ['wrong POST queue',f=>f.rows[2].completion.value.queue_revision='wrong'],
  ['foreign GET',f=>f.rows[1].completion.value.actor=uid(999)],
  ['missing POST bootstrap',f=>delete f.rows[2].completion.value.bootstrap],
  ['mismatched generation',f=>f.rows[1].completion.value.bootstrap.page.generation={}],
  ['wrong recipe',f=>f.recipe.epochs.pop()],['wrong sources',f=>f.recipe.source_revisions.reverse().pop()],
  ['wrong binding',f=>f.rows[2].completion.value.bootstrap.context.expected_binding_version=9],
  ['foreign scope',f=>f.rows[1].completion.value.bootstrap.context.candidate_scope_revision='0'.repeat(64)],
  ['wrong first page',f=>f.rows[2].completion.value.bootstrap.page.epochs.reverse()],
  ['wrong cell count',f=>f.rows[2].completion.value.bootstrap.page.cells[0].epochs=60]
])test('cold automatic proof refuses '+name,async()=>{
  const f=await coldHTTP();change(f);await assert.rejects(f.capture());
  assert.equal(f.s.coldBootstrap,undefined);assert.equal(f.s.context,f.old);
});
for(const [name,change] of [
  ['missing post-click reads',f=>f.s.requestObservations.splice(3)],
  ['prior page evidence',(_,reads)=>reads[0].page={}],['pending page',(_,reads)=>reads[0].transport_state='pending'],
  ['failed page',(_,reads)=>reads[1].transport_state='failed'],['stale binding',(_,reads)=>reads[0].completion.value.expected_binding_version++],
  ['wrong cell summary',(_,reads)=>reads[0].completion.value.cells.pop()],
  ['wrong actor',f=>f.a.profile=uid(997)],['changed session',f=>f.a.session='other'],
  ['changed project',f=>f.a.project=uid(997)],['changed generation',(_,reads)=>reads[1].completion.value.generation={}],
  ['foreign membership',(_,reads)=>reads[1].completion.value.epochs[0].epoch_uuid=uid(1)],
  ['foreign trace',(_,reads)=>reads[4].completion.value.epoch_uuid=uid(1)],
  ['wrong pin',f=>f.ui.pin=false],['hidden',f=>f.ui.visible=false],
  ['queue without refresh',f=>f.sendQueue()],['ambiguous refresh',f=>{f.sendGet();f.sendGet();}],
  ['failed refresh',f=>f.sendGet().transport_state='failed'],
  ['changed refresh',async f=>{const r=f.sendGet();await Promise.all(f.s.pending);r.completion.value.bootstrap.context.actor=uid(997);}]
])test('cold post-click proof refuses '+name,async()=>{
  const f=await coldHTTP();await f.capture();f.begin();const reads=await f.navigation();
  await change(f,reads);await Promise.all(f.s.pending);await assert.rejects(f.open());assert.equal(f.s.context,f.old);
});

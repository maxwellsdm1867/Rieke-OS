import test from 'node:test';
import assert from 'node:assert/strict';
import {installOracle} from './oracle.mjs';
import {clickRow,traceStatus} from './observer.mjs';
import {meetsTarget,plan} from './browser.mjs';

function model(t){
  const keys=['window','document','requestAnimationFrame','location'];
  const old=keys.map(k=>Object.getOwnPropertyDescriptor(globalThis,k));
  t.after(()=>keys.forEach((k,i)=>{
    if(old[i])Object.defineProperty(globalThis,k,old[i]);else delete globalThis[k];
  }));
  const requests=[],values=Float64Array.from([0,-0,3,-4,0,2,1,0]);
  const spec={id:'key',kind:'revisit',stream:'s',epoch:'e',sha:'source',count:8,slot:0,main:true};
  const data={epoch_uuid:'e',stream_uuid:'s',source_sha256:'source',sample_rate:10000,total_samples:8,
    units:'mV',decimated:false,start:0,count:8,values:values.slice()};
  globalThis.window={__workflow:{requests},__epochCache:{peekWholeTrace:()=>data}};
  installOracle();
  const oracle=window.__epochOracle;
  oracle.source.push(values);
  const path=[0,2,3,7].map((i,j)=>[j?'L':'M',82+i/7,25+(3.56-values[i])/8.12*100]);
  const draw={width:1,height:100,path,at:17};
  return {oracle,draw,values,spec,data,requests,record:{draw,start:10}};
}

test('both sequences begin uncached and retain exact 50ms failures',()=>{
  for(const n of [3,10]){
    for(const main of [true,false])assert.deepEqual(plan(main,n)[0],[1,'cold']);
    assert.deepEqual(plan(true,n).slice(1,6),[[2,'preloaded'],[1,'demand'],[2,'revisit'],[1,'demand'],[2,'invalidated']]);
    assert.ok(plan(true,n).slice(0,6).every(([index])=>index!==0));
  }
  assert.ok(meetsTarget(49.999));
  for(const n of [-1,50,50.001,Infinity,NaN,null])assert.equal(meetsTarget(n),false);
});

test('cached samples and source identity are checked even when no HTTP request is made',t=>{
  const {oracle,spec,data,record,requests}=model(t);
  globalThis.location=new URL('http://127.0.0.1:8000');
  const values=Float64Array.from({length:100000},(_,i)=>i===1?-0:i);
  spec.count=data.total_samples=data.count=values.length;
  oracle.source[0]=values;data.values=values.slice();
  const expected=oracle.points(values,1);
  record.draw.path=expected.chosen.map((i,j)=>[j?'L':'M',82+i/99999,25+(99999*1.08-i)/(99999*1.16)*100]);
  const row={url:'/api/epochs/e/trace?stream_uuid=s&start=0&count=100000',method:'GET',status:200,
    start:1,end:5,background:true,result:{...data,values:Array.from(values)}};
  assert.throws(()=>oracle.verify(spec,record),/preload-count/);
  requests.push(row);
  assert.equal(oracle.verify(spec,record).transport,'cache');
  row.background=false;assert.throws(()=>oracle.verify(spec,record),/preload-priority/);
  row.background=true;row.result.values[9]=0;
  assert.throws(()=>oracle.verify(spec,record),/sample-bits/);
  row.result.values[9]=9;
  for(const key of ['epoch_uuid','stream_uuid','source_sha256','units','sample_rate','total_samples']){
    const saved=data[key];data[key]='wrong';
    assert.throws(()=>oracle.verify(spec,record),/trace-identity/);
    data[key]=saved;
  }
  data.values[1]=0; // sign differs at a sample that is not plotted
  assert.throws(()=>oracle.verify(spec,record),/sample-bits/);
  data.values[1]=values[1];
  requests.push({start:12,url:'/api/epochs/e/trace?stream_uuid=s'});
  assert.throws(()=>oracle.verify(spec,record),/request-count/);
});

test('the independent path oracle refuses a different canvas, omitted point or nonfinite source',t=>{
  const {oracle,values,draw,spec,record}=model(t);
  assert.deepEqual(oracle.points(values,1).chosen,[0,2,3,7]);
  draw.path[1][2]+=1;
  assert.throws(()=>oracle.verify(spec,record),/canvas-coordinate/);
  draw.path.pop();
  assert.throws(()=>oracle.verify(spec,record),/canvas-count/);
  values[2]=NaN;
  assert.throws(()=>oracle.points(values,1),/nonfinite/);
});

test('a previous stroke cannot be reused, even with the same selected stream',async t=>{
  const {spec,draw}=model(t);
  const frames=[],w=window.__workflow;
  w.draws=[draw];
  let selected=false;
  const canvas={isConnected:true,getBoundingClientRect:()=>({width:200})};
  globalThis.document={querySelector:()=>canvas,querySelectorAll:()=>[canvas]};
  globalThis.requestAnimationFrame=fn=>frames.push(fn);
  const click=clickRow({...canvas,closest:()=>({classList:{contains:()=>selected}}),
    click:()=>{selected=true;}},spec);
  frames.shift()();frames.shift()();
  assert.equal(w.pendingClick.strokes.length,0);
  w.requests.push({url:'/api/epochs/e/trace?start=0',status:400,background:true,error:'abort'});
  frames.shift()();
  await assert.rejects(click,/transport/);
  assert.deepEqual(traceStatus().http_errors,[400]);
  assert.equal(traceStatus().trace_errors,1);
});

test('invalidation must remove the actual resident entry before a click',async t=>{
  const {spec}=model(t);
  let evicted;
  window.__epochCache.invalidate=(key,opts)=>{evicted=[key,opts];};
  globalThis.requestAnimationFrame=fn=>fn();
  await assert.rejects(clickRow({isConnected:true,getBoundingClientRect:()=>({width:200}),
    closest:()=>null},{...spec,kind:'invalidated'}),/cache-state/);
  assert.deepEqual(evicted,['/epochs/e',{related:true}]);
});

test('prepared geometry requires the offered token and exact H5 extrema, samples and indices',t=>{
  const {oracle,draw,values,spec,record,requests,data}=model(t);
  globalThis.location=new URL('http://127.0.0.1:8000');
  window.__epochCache.peekWholeTrace=()=>undefined;
  Object.assign(spec,{main:false,kind:'prepared',project:'p',protocol:'q'});
  window.__workflow.incomingSession={prepared:{candidate_revision_uuid:'c'}};
  const ctx={kind:'prepared_display',token:'token',project_uuid:'p',protocol_uuid:'q',
    candidate_revision_uuid:'c',view_kind:'workbench_pending'};
  requests.push({url:'/api/protocols/q/epochs',result:{trace_read_context:ctx}});
  const header={epoch_uuid:'e',stream_uuid:'s',source_sha256:'source',sample_rate:10000,total_samples:8,
    units:'mV',point_count:4,physical_width:1,raw_start:0,raw_count:8,algorithm:'first-last-extrema-v1',
    representation:'m4_geometry',statistics:{min:-4,max:3,finiteCount:8,missingCount:0},read_context:ctx};
  const json=new TextEncoder().encode(JSON.stringify(header)),i0=Math.ceil((8+json.length)/8)*8;
  const binary=new ArrayBuffer(i0+48),bytes=new Uint8Array(binary),view=new DataView(binary);
  bytes.set(new TextEncoder().encode('DTM1'));view.setUint32(4,json.length,true);bytes.set(json,8);
  [0,2,3,7].forEach((idx,j)=>{view.setUint32(i0+4*j,idx,true);view.setFloat64(i0+16+8*j,values[idx],true);});
  requests.push({url:'/api/trace-views/token/epochs/e/display?stream_uuid=s&count=8&physical_width=1&algorithm=first-last-extrema-v1',
    method:'GET',start:11,end:draw.at-1,status:200,binary,content_type:'application/vnd.disco.trace-m4le.v1'});
  assert.equal(oracle.verify(spec,record).transport,'prepared-m4');
  const first=requests.length;
  requests.push({url:'/api/trace-views/token/epochs/e/trace?stream_uuid=s&start=0&count=8',method:'GET',
    status:200,end:14,result:{...data,read_context:{...ctx,token:'wrong'}}});
  assert.throws(()=>oracle.cursor(spec,first,3),/cursor-route/);
  requests.pop();
  ctx.token='other';
  assert.throws(()=>oracle.verify(spec,record),/display-context/);
  ctx.token='token';
  bytes[i0+16]^=1;
  assert.throws(()=>oracle.verify(spec,record),/display-points/);
  bytes[i0+16]^=1;
  view.setUint32(i0,1,true);
  assert.throws(()=>oracle.verify(spec,record),/display-points/);
  view.setUint32(i0,0,true);
  spec.main=true;
  const row=requests.at(-1);
  row.url=row.url.replace('/trace-views/token','')+'&source_sha256=source';
  assert.throws(()=>oracle.verify(spec,record),/main-scope/);
  delete header.read_context;
  const mainBytes=new TextEncoder().encode(JSON.stringify(header));
  bytes.fill(32,8,8+json.length);
  bytes.set(mainBytes,8);
  assert.equal(oracle.verify(spec,record).transport,'main-m4');
  row.url+='&source_sha256=source';
  assert.throws(()=>oracle.verify(spec,record),/display-route/);
  row.url=row.url.split('&source_sha256=')[0]+'&source_sha256=wrong';
  assert.throws(()=>oracle.verify(spec,record),/main-scope/);
});

test('Main cursor verifies the exact raw tile and displayed position, time and value',t=>{
  const {oracle,spec,data,requests}=model(t);
  globalThis.location=new URL('http://127.0.0.1:8000');
  const fields={'Recorded sample index':'3','Time from stream start in seconds':'0.0003 s',
    'Recorded response and scientific units':'-4 mV'};
  globalThis.document={querySelector:selector=>({textContent:fields[selector.split('"')[1]]})};
  const row={url:'/api/epochs/e/trace?stream_uuid=s&start=0&count=8',method:'GET',status:200,end:14,result:data};
  requests.push(row);
  assert.equal(oracle.cursor(spec,0,3).exact_readout,true);
  fields['Recorded sample index']='4';
  assert.throws(()=>oracle.cursor(spec,0,3),/cursor-readout/);
  data.values[6]=7;
  assert.throws(()=>oracle.cursor(spec,0,3),/sample-bits/);
  row.background=true;
  assert.throws(()=>oracle.cursor(spec,0,3),/cursor-route/);
});

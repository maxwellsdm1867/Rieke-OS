import test from 'node:test';
import assert from 'node:assert/strict';
import {requestTraceWindow,requestWholeTrace,warmNextWholeTrace,wholeTraceIdentity} from '../api.js';
import {epochResourceCache} from '../resourceCache.js';

// Canonical global trace reads through the real api adapter and shared cache.
// Only fetch is a fixture; responses use the ordinary JSON window contract.
const sha='a'.repeat(64);
function serve(beforeReply=async()=>{},modify=()=>{}){
 const requests=[],previous=globalThis.fetch;let source=sha;
 globalThis.fetch=async(input,options={})=>{
  const url=new URL(input,'http://fixture'),path=url.pathname.replace(/^\/api/,'');
  requests.push({path:path+url.search,background:options.headers?.['X-Disco-Trace-Priority']==='background'});
  if(requests.at(-1).background&&(url.searchParams.has('chunks')||options.headers.Accept))
    throw Error('Background batches are forbidden');
  await beforeReply(requests.at(-1),options);
  const start=Number(url.searchParams.get('start')),count=Number(url.searchParams.get('count')),epoch=path.split('/')[2];
  const total=Number(epoch.split('-')[1]);
  const body={epoch_uuid:epoch,stream_uuid:'s',start,count,total_samples:total,decimated:false,sample_rate:10000,units:'pA',source_sha256:source,values:Array.from({length:count},(_,i)=>start+i)};
  modify(body);
  return {ok:true,status:200,headers:new Map([['Content-Type','application/json']]),json:async()=>body};
 };
 return {requests,source:value=>{source=value;},restore(){globalThis.fetch=previous;epochResourceCache.invalidate();}};
}
const epochOf=(total,source=sha)=>({epoch_uuid:`e-${total}`,source_sha256:source,streams:[{kind:'responses',uuid:'s',sample_count:total,sample_rate:10000,units:'pA'}]});

test('a whole stream over 20k is read once, retained, and serves exact windows inside it',async()=>{
 const http=serve();
 try{
  const epoch=epochOf(50000),stream=epoch.streams[0];
  const whole=await requestWholeTrace({revision:3,epoch,stream});
  assert.equal(http.requests.length,1);assert.equal(whole.values.length,50000);
  assert.equal(await requestWholeTrace({revision:3,epoch,stream}),whole,'revisit is served from the decoded cache');
  const sample=await requestTraceWindow(`/epochs/${epoch.epoch_uuid}/trace?stream_uuid=s&start=100&count=200`,{revision:3,epoch,stream,window:{start:100,count:200}});
  assert.deepEqual([sample.start,sample.count,sample.values[0],sample.values.at(-1),sample.values.length],[100,200,100,299,200],'exact samples, no resampling');
  const wide=await requestWholeTrace({revision:3,epoch,stream,window:{start:1000,count:30000}});
  assert.deepEqual([wide.start,wide.count,wide.values[0]],[1000,30000,1000]);
  assert.equal(http.requests.length,1,'windows inside a retained stream send no request');
  // A different trace revision (structure/source event) or source hash never reuses it.
  await requestWholeTrace({revision:4,epoch,stream});assert.equal(http.requests.length,2);
  http.source('b'.repeat(64));const changed=epochOf(50000,'b'.repeat(64));
  await requestWholeTrace({revision:4,epoch:changed,stream:changed.streams[0]});assert.equal(http.requests.length,3,'new source revision is read fresh');
  // A whole read whose response source differs from the descriptor fails closed.
  await assert.rejects(requestWholeTrace({revision:5,epoch,stream}),/does not match/);
 }finally{http.restore();}
});

test('Sample windows inside a warmed <=20k whole-stream snapshot need no request',async()=>{
 const http=serve();
 try{
  const epoch=epochOf(1000),stream=epoch.streams[0],path=`/epochs/${epoch.epoch_uuid}/trace?stream_uuid=s&start=0&count=1000`;
  await requestTraceWindow(path,{revision:0,epoch,stream,window:{start:0,count:1000}});
  const sample=await requestTraceWindow(`/epochs/${epoch.epoch_uuid}/trace?stream_uuid=s&start=0&count=200`,{revision:0,epoch,stream,window:{start:0,count:200}});
  assert.equal(http.requests.length,1);assert.deepEqual([sample.count,sample.values.length,sample.values[199]],[200,200,199]);
 }finally{http.restore();}
});

test('next-epoch warming reads one bounded whole stream in the background and is cancellable',async()=>{
 const http=serve();
 try{
  const next=epochOf(60000);
  warmNextWholeTrace(next,{revision:1,delayMs:0});
  await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(http.requests.length,1);assert.equal(http.requests[0].background,true);
  assert.ok(epochResourceCache.peekWholeTrace(wholeTraceIdentity(1,next,next.streams[0])));
  await requestWholeTrace({revision:1,epoch:next,stream:next.streams[0]});assert.equal(http.requests.length,1,'demand uses the warmed stream');
  const cancel=warmNextWholeTrace(epochOf(70000),{revision:1,delayMs:20});cancel();
  for(const skipped of [epochOf(20000),epochOf(1000001)])warmNextWholeTrace(skipped,{revision:1,delayMs:0});
  await new Promise(resolve=>setTimeout(resolve,40));
  assert.equal(http.requests.length,1,'cancelled, short and oversized streams are not warmed');
 }finally{http.restore();}
});

test('whole warm uses only serial background windows and admits a complete exact trace',async()=>{
 let active=0;
 const http=serve(async()=>{
  assert.equal(++active,1);
  assert.equal(epochResourceCache.stats().wholeTraces,0);
  await Promise.resolve();active--;
 });
 try{
  const epoch=epochOf(200001),stream=epoch.streams[0];
  const result=await requestWholeTrace({epoch,stream,background:true});
  assert.deepEqual(http.requests.map(({path,background})=>{
   const query=new URLSearchParams(path.split('?')[1]);
   return [background,+query.get('start'),+query.get('count')];
  }),[[true,0,100000],[true,100000,100000],[true,200000,1]]);
  assert.equal(result.values.length,200001);
  assert.deepEqual(result.values.slice(99999,100002),[99999,100000,100001]);
  assert.equal(result.values.at(-1),200000);
  assert.equal(epochResourceCache.stats().wholeTraceBytes,200001*8);
  assert.equal(await requestWholeTrace({epoch,stream}),result);
  assert.equal(http.requests.length,3);
 }finally{http.restore();}
});

test('foreground consumers join each other without inheriting a late cancelled warm',async()=>{
 const held=Promise.withResolvers();
 let warmSignal;
 const http=serve(async({background},options)=>{
  if(background){warmSignal=options.signal;await held.promise;}
 });
 try{
  const epoch=epochOf(60000),stream=epoch.streams[0];
  const warm=requestWholeTrace({epoch,stream,background:true});
  assert.equal(warmSignal.aborted,false);
  const demand=requestWholeTrace({epoch,stream});
  assert.equal(warmSignal.aborted,true);
  const viewer=requestWholeTrace({epoch,stream});
  const result=await demand;
  assert.equal(await viewer,result);
  assert.equal(http.requests.length,2);
  assert.equal(http.requests[1].background,false);
  assert.match(http.requests[1].path,/chunks=1/);
  held.resolve();
  await assert.rejects(warm,{name:'AbortError'});
  assert.equal(epochResourceCache.peekWholeTrace(wholeTraceIdentity(0,epoch,stream)),result);
 }finally{held.resolve();http.restore();}
});

for(const reason of ['cancel','invalidate','demand','wrong source'])test('warm stops without partial admission on '+reason,async()=>{
 const controller=new AbortController();
 let end;
 const http=serve(async()=>{
  if(reason==='cancel')controller.abort();
  if(reason==='invalidate')epochResourceCache.invalidate();
  if(reason==='demand')end=epochResourceCache.beginDemand();
  if(reason==='wrong source')http.source('b'.repeat(64));
 });
 try{
  const epoch=epochOf(300000);
  await assert.rejects(requestWholeTrace({epoch,stream:epoch.streams[0],background:true,signal:controller.signal}),
    reason==='wrong source'?/does not match/:{name:'AbortError'});
  assert.equal(http.requests.length,1);
  assert.equal(epochResourceCache.stats().wholeTraces,0);
 }finally{end?.();http.restore();}
});

test('invalidated queued warm and simultaneous speculation cannot start extra reads',async()=>{
 const http=serve();
 try{
  const epoch=epochOf(60000),stream=epoch.streams[0];
  warmNextWholeTrace(epoch,{delayMs:0});
  epochResourceCache.invalidate();
  await new Promise(resolve=>setTimeout(resolve,15));
  assert.equal(http.requests.length,0);
  const first=requestWholeTrace({epoch,stream,background:true});
  await assert.rejects(requestWholeTrace({epoch,stream,background:true}),{name:'AbortError'});
  await first;
  assert.equal(http.requests.length,1);
 }finally{http.restore();}
});

for(const [name,change] of Object.entries({
 rate:d=>d.sample_rate++,units:d=>d.units='mV',scope:d=>d.candidate_scope_revision='other',
 total:d=>d.total_samples++,decimated:d=>d.decimated=true,
 snapshot:d=>d.read_context={kind:'imported_snapshot'},value:d=>d.values[0]='5',
}))test('Main rejects mismatched '+name+' on zoom and later preload windows',async()=>{
 const epoch=epochOf(200000),stream=epoch.streams[0];
 const http=serve(undefined,d=>{if(d.start>0)change(d);});
 try{
  for(const count of [200,30000]){
   await assert.rejects(requestWholeTrace({epoch,stream,window:{start:2,count}}),/does not match/);
   assert.match(http.requests.at(-1).path,new RegExp('start=2&count='+Math.min(count,20000)+'$'));
  }
  await assert.rejects(requestWholeTrace({epoch,stream,background:true}),/does not match/);
  assert.equal(http.requests.filter(r=>r.background).length,2);
  assert.equal(epochResourceCache.stats().wholeTraces,0);
 }finally{http.restore();}
});

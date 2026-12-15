// Mounted production list, Inspector, EpochViewer, TraceViewer and cache.
// Hold the transport, not the click handler; no simulated canvas or timing claim.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createWorkflowHarness} from '../test-support/workflowHarness.js';

const stream={uuid:'recorded',kind:'responses',device:'Amp1',sample_count:25000,sample_rate:10000,units:'pA'};
const source='a'.repeat(64);
const props={projectId:'project',protocol:{definition:{protocol_uuid:'protocol-A'},query_revision:'query-0',
  expected_binding_version:2,cells:[{cell_uuid:'cell-0',date:'2026-09-29',label:'Cell 0',epochs:6}]},
  filters:{},revision:0,structureRevision:0};

async function mounted(t,filters={}){
  const h=await createWorkflowHarness({total:6,liveMetadata:false,realEpochViewer:true});
  const fetch=globalThis.fetch,reads=[];
  t.after(async()=>{
    for(const read of reads)read.resolve();
    await h.close();
  });
  const annotate=row=>({...row,source_sha256:source,streams:[stream]});
  h.fixture.respond=(_url,_options,base)=>{
    const value=base();
    if(value?.epochs&&Array.isArray(value.epochs))return {...value,epochs:value.epochs.map(annotate)};
    return value?.epoch_uuid?annotate(value):value;
  };
  globalThis.fetch=async(input,options)=>{
    const url=new URL(input,'http://fixture');
    if(!url.pathname.endsWith('/trace'))return fetch(input,options);
    const epoch=url.pathname.split('/').at(-2);
    const held=Promise.withResolvers();
    reads.push({epoch,signal:options.signal,resolve:held.resolve,headers:options.headers,url});
    // Deliberately ignore AbortSignal so a late reply tests publication fences.
    await held.promise;
    return {status:200,ok:true,headers:new Map([['Content-Type','application/json']]),json:async()=>({
      epoch_uuid:epoch,stream_uuid:stream.uuid,source_sha256:source,decimated:false,
      sample_rate:stream.sample_rate,units:stream.units,start:0,count:stream.sample_count,
      total_samples:stream.sample_count,values:Array(stream.sample_count).fill(Number(epoch.split('-')[1])),
    })};
  };
  const Inspector=await h.component('Inspector');
  const {epochResourceCache}=await h.module('resourceCache.js');
  const {wholeTraceIdentity}=await h.module('api.js');
  const cached=epoch_uuid=>epochResourceCache.peekWholeTrace(wholeTraceIdentity(0,{epoch_uuid,source_sha256:source},stream));
  await h.mount(Inspector,{...props,filters});
  const details=part=>h.root.findAllByType('details').find(el=>el.props.className==='cell-tree-'+part);
  for(const part of ['date','cell']){
    await h.waitFor(()=>details(part));
    if(!details(part).props.open)await h.act(()=>details(part).props.onToggle({currentTarget:{open:true}}));
  }
  const button=i=>h.root.findAllByType('button').find(el=>el.props['aria-label']==='Inspect 2026-09-29 · Cell 0 epoch '+(i+1));
  await h.waitFor(()=>button(1)&&!button(1).props.disabled);
  const demand=i=>reads.filter(r=>r.epoch==='epoch-'+i&&!r.headers['X-Disco-Trace-Priority']);
  const click=(i,event={},immediate=1)=>h.act(()=>{
    assert.equal(!!button(i).props.disabled,false);
    button(i).props.onClick(event);
    assert.equal(demand(i).length,immediate,'transport starts inside the eligible plain click only');
  });
  return {h,click,demand,cached,button};
}

test('Main click starts one held read, the mounted viewer claims it and focus change retires it',async t=>{
  const {h,click,demand,cached}=await mounted(t);
  await click(1);
  const [stale]=demand(1);
  await h.settle(15);
  assert.equal(demand(1).length,1);
  assert.equal(stale.signal.aborted,false);
  assert.equal(stale.url.searchParams.get('chunks'),'1');
  await click(3);
  await h.waitFor(()=>stale.signal.aborted);
  const [live]=demand(3);
  await h.act(async()=>{stale.resolve();live.resolve();});
  await h.waitFor(()=>cached('epoch-3'));
  assert.equal(cached('epoch-1'),undefined);
  assert.equal(demand(3).length,1);
  assert.equal(cached('epoch-3').values.at(-1),3);
});

test('unmount aborts the last subscriber and late whole samples stay out of cache',async t=>{
  const {h,click,demand,cached}=await mounted(t);
  await click(1);
  const [read]=demand(1);
  await h.render(()=>null,{});
  await h.waitFor(()=>read.signal.aborted);
  await h.act(async()=>read.resolve());
  assert.equal(cached('epoch-1'),undefined);
  assert.equal(demand(1).length,1);
});

test('Main modified gestures do not pre-dispatch row reads',async t=>{
  const {click,button}=await mounted(t);
  for(const [index,event] of [[1,{metaKey:true}],[3,{ctrlKey:true}],[5,{shiftKey:true}]]){
    await click(index,event,0);
    assert.equal(button(index).props['aria-current'],'true');
  }
});

test('predicate membership cannot authorize a synchronous Main row read',async t=>{
  const {click,button}=await mounted(t,{metadata_predicate:{all:[]}});
  await click(1,{},0);
  assert.equal(button(1).props['aria-current'],'true');
});

test('a focus change retains an unaffected row handler with current navigation authority',async t=>{
  const {click,button}=await mounted(t);
  await click(1);
  const untouched=button(5).props.onClick;
  assert.equal(button(1).props['aria-current'],'true');
  await click(3);
  assert.equal(button(1).props['aria-current'],undefined);
  assert.equal(button(3).props['aria-current'],'true');
  assert.equal(button(5).props.onClick,untouched);
  await click(5);
  assert.equal(button(5).props['aria-current'],'true');
});

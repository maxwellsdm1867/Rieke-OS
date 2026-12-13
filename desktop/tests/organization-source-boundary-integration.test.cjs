'use strict';
// In-memory response controls only. No scientific fixture, app or database.
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {EventEmitter}=require('node:events');
const {compileFunction}=require('node:vm');
const {createRequire}=require('node:module');
const fs=require('node:fs');
const path=require('node:path');
const filename=path.resolve(__dirname,'../e2e/organization-acceptance.e2e.cjs');
const {Acceptance}=compileFunction(fs.readFileSync(filename,'utf8')+'\nreturn {Acceptance};',
  ['require','module','__dirname'])(createRequire(filename),{exports:{}},path.dirname(filename));
const scenario='live-complete-selection-frozen-browse-v1';
const origin='http://127.0.0.1:4199';
const epoch='00000000-0000-4000-8000-000000000001';
const stream='00000000-0000-4000-8000-000000000002';
const token='00000000-0000-4000-8000-000000000003';
function binary() {
  const header={epoch_uuid:epoch,stream_uuid:stream,source_sha256:'a'.repeat(64),start:0,count:256,
    total_samples:256,sample_rate:10000,units:'pA',decimated:false,read_context:{kind:'prepared_display',token}};
  header.windows=[{...header,byte_offset:0,byte_length:2048}];
  const metadata=Buffer.from(JSON.stringify(header)),start=Math.ceil((8+metadata.length)/8)*8;
  const bytes=Buffer.alloc(start+2048);bytes.write('DTF1');bytes.writeUInt32LE(metadata.length,4);metadata.copy(bytes,8);
  for(let i=0;i<256;i++)bytes.writeDoubleLE(60+i/256,start+i*8);
  return bytes;
}

test('merged v5 retains independent bounded binary trace observation without mask or JSON fallback',async()=>{
  for(const mode of ['valid','malformed','oversized','unavailable']) {
    const a=new Acceptance({scenario}),page=new EventEmitter();page.url=()=>origin+'/';
    Object.assign(a,{page,session:'owned-v5-session'});a.boundary.phase='frozen-browse';
    a.observePage(page);a.observePage(page);let jsonReads=0,bodyReads=0;
    const request={url:()=>origin+`/api/trace-views/${token}/epochs/${epoch}/trace?stream_uuid=${stream}`,
      method:()=> 'GET',resourceType:()=> 'fetch'};
    page.emit('request',request);
    page.emit('response',{request:()=>request,status:()=>200,
      headers:()=>({'content-type':'application/vnd.disco.trace-f64le.v1'}),
      json:async()=>{jsonReads++;throw Error('Generic JSON trace path must remain excluded');},
      body:async()=>{
        bodyReads++;if(mode==='unavailable')throw Error('Body unavailable');
        if(mode==='oversized')return Buffer.alloc(2*1024*1024+1);
        return mode==='malformed'?Buffer.from('invalid binary'):binary();
      }});
    page.emit('requestfinished',request);
    await Promise.all(a.boundary.pending);await Promise.all(a.pending);
    assert.equal(bodyReads,1);assert.equal(jsonReads,0);assert.equal(a.maskRequestStates.size,0);
    assert.equal(a.responses.length,0);assert.equal(a.pending.length,0);
    if(mode==='valid') {
      assert.deepEqual(a.receipt.failures,[]);assert.equal(a.boundary.records.length,1);
      const row=a.boundary.records[0];assert.equal(row.page,page);assert.equal(row.session_id,a.session);
      assert.equal(row.phase,'frozen-browse');assert.equal(row.controller_read,false);
      assert.equal(row.value.epoch_uuid,epoch);assert.equal(row.value.stream_uuid,stream);
      assert.deepEqual(row.value.values,Array.from({length:256},(_,i)=>60+i/256));
    } else {
      assert.equal(a.boundary.records.length,0);assert.equal(a.receipt.failures.length,1);
      assert.equal(a.receipt.failures[0].kind,'boundary-response-observation');
    }
  }
});

test('v5 and baseline ordinary Quit do not acquire mask completion fence prerequisites',async()=>{
  for(const choice of [undefined,scenario]) {
    const a=new Acceptance({scenario:choice});let quits=0;
    a.quit=async()=>{quits++;return {ordinary:true};};
    a.awaitObservedReads=async()=>{throw Error('Non-mask scenario must not require mask fence');};
    assert.deepEqual(await a.successfulQuit(),{ordinary:true});assert.equal(quits,1);
  }
});

test('merged baseline JSON and mask lifecycle remain separate from the v5 decoder',async()=>{
  for(const choice of [undefined,'mask-json-roundtrip-v1']) {
    const a=new Acceptance({scenario:choice}),page=new EventEmitter();page.url=()=>origin+'/';
    Object.assign(a,{page,session:'owned-session'});a.observePage(page);
    const request={url:()=>origin+'/api/tree-pages',method:()=> 'GET',resourceType:()=> 'fetch'};
    let jsonReads=0,bodyReads=0;page.emit('request',request);
    page.emit('response',{request:()=>request,status:()=>200,
      json:async()=>{jsonReads++;return {rows:[]};},body:async()=>{bodyReads++;return Buffer.from('{"rows":[]}');}});
    page.emit('requestfinished',request);await Promise.all(a.pending);
    assert.equal(a.boundary,undefined);assert.deepEqual(a.receipt.failures,[]);
    assert.deepEqual(a.responses[0].value,{rows:[]});
    assert.equal(jsonReads,choice?0:1);assert.equal(bodyReads,choice?1:0);
    assert.equal(a.maskRequestStates.size,choice?1:0);
    if(choice)assert.equal(a.maskReadComplete([...a.maskRequestStates.values()][0]),true);
  }
});

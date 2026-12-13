'use strict';
// Inert source controls. Exercise the actual observer, gate and scenario with
// owned test data only. No packaged application or native database.
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {EventEmitter}=require('node:events');
const {compileFunction}=require('node:vm');
const {createRequire}=require('node:module');
const {createHash}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const filename=path.resolve(__dirname,'../e2e/organization-acceptance.e2e.cjs');
const {Acceptance,argumentsFrom,armMaskDownload,canonicalMask,negativeMasks,MASK}=compileFunction(
  fs.readFileSync(filename,'utf8')+'\nreturn {Acceptance,argumentsFrom,armMaskDownload,canonicalMask,negativeMasks,MASK};',
  ['require','module','__dirname'])(createRequire(filename),{exports:{}},path.dirname(filename));
const cli=['--gate','/gate','--output','/out','--candidate-bundle','/candidate','--fixture-directory','/fixture'];
const protocol='00000000-0000-4000-8000-000000000001';
const base='http://127.0.0.1:4199/api/protocols/'+protocol;
function instance() {
  const a=new Acceptance({scenario:MASK}),page=new EventEmitter();
  page.url=()=>base;page.setDefaultTimeout=()=>{};
  Object.assign(a,{session:'s',page,protocol,deadline:Date.now()+10000});
  a.observePage(page);
  a.poll=async fn=>{await Promise.all(a.pending);const row=await fn();assert.ok(row,'No fresh response');return row;};
  return a;
}
function request(endpoint,posted) {
  return {url:()=>base+endpoint,method:()=>posted?'POST':'GET',resourceType:()=>'fetch',
    postDataBuffer:()=>Buffer.from(JSON.stringify(posted))};
}
function respond(a,req,value={},status=200) {
  a.page.emit('response',{request:()=>req,status:()=>status,body:async()=>Buffer.from(JSON.stringify(value))});
}

test('selector preserves baseline identity and distinct 16-step scenario',()=>{
  const baseline=new Acceptance(argumentsFrom(cli)).receipt;
  assert.equal(baseline.format,'disco-organization-acceptance');assert.equal(baseline.checks.length,16);
  assert.deepEqual(baseline.checks.slice(9).map(x=>x.name),['export','readback','first-quit','reopen','reopened-readback','final-quit','immutability']);
  const mask=new Acceptance(argumentsFrom([...cli,'--scenario',MASK])).receipt;
  assert.equal(mask.format,'disco-organization-mask-roundtrip');assert.equal(mask.scenario,MASK);
  assert.deepEqual(mask.checks.slice(0,9),baseline.checks.slice(0,9));
  assert.deepEqual(mask.checks.slice(9).map(x=>x.name),['mask-roundtrip','mask-readback','first-quit','mask-reopen','reopened-mask-readback','final-quit','immutability']);
  for(const suffix of [['--scenario','unknown'],['--scenario',MASK,'--scenario',MASK]])
    assert.throws(()=>argumentsFrom([...cli,...suffix]));
});
test('both directions of gate mismatch stop before launcher verification',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mask-gate-'));
  const gate=path.join(root,'gate.json');
  t.after(()=>{fs.unlinkSync(gate);fs.rmdirSync(root);});
  for(const [version,scenario,authority] of [[1,MASK],[2,MASK],[3,undefined],[3,MASK,['fault']]]) {
    fs.writeFileSync(gate,JSON.stringify({format:'disco-organization-execution-gate',version,scenario:MASK,
      control_authority:authority||['ordinary-ui-mask-roundtrip']}));
    const a=new Acceptance({gate,scenario});let called=false;
    a.verifyLauncherDependencies=async()=>{called=true;};
    await assert.rejects(a.preflight());assert.equal(called,false);
  }
});
test('mask destination admits only the bound renderer and exact attachment URL',async()=>{
  const url=base+'/masks/export';
  for(const [id,actual] of [[8,url],[7,url+'?x'],[7,url+'#x'],[7,url.replace('4199','4198')],[7,url.replace(protocol,'other')],[7,url]]) {
    const bus=new EventEmitter(),item=new EventEmitter();
    let canceled=false,saved;
    item.getURL=()=>actual;item.setSavePath=value=>saved=value;item.getSavePath=()=>saved;
    armMaskDownload({session:{fromPartition:()=>bus}},{owner:7,url,filename:'owned'});
    bus.emit('will-download',{preventDefault:()=>canceled=true},item,{id});
    item.emit('done',{},'completed');
    const success=id===7&&actual===url,result=await global.__organizationMask;
    delete global.__organizationMask;
    assert.equal(canceled,!success);assert.equal(saved,success?'owned':undefined);
    assert.equal(result.state,success?'completed':'unexpected-download');
  }
});
test('missing, pre-action, previous session and controller requests cannot prove validation',async()=>{
  const a=instance(),endpoint='/masks/export',req=request(endpoint);
  respond(a,req);await assert.rejects(a.maskResponse(0,endpoint));
  a.page.emit('request',req);const start=a.requestSequence;
  respond(a,req);await assert.rejects(a.maskResponse(start,endpoint));
  a.session='next';await assert.rejects(a.maskResponse(0,endpoint));
  a.controllerReads.add(new URL(req.url()).pathname);a.page.emit('request',req);respond(a,req);
  await assert.rejects(a.maskResponse(start,endpoint));
  a.controllerReads.clear();a.page.emit('request',req);respond(a,req);
  assert.equal((await a.maskResponse(start,endpoint)).session_id,'next');
});
test('a write requires one same-page initiation, including on expected failures',async()=>{
  const endpoint='/masks/import',req=request(endpoint,{mask:'inert'});
  for(const mode of ['missing','duplicate','local','other']) {
    const a=instance();
    await assert.rejects(a.maskWrite(endpoint,async()=>{
      if(mode!=='missing')a.page.emit('request',mode==='other'?request('/curation',{}):req);
      respond(a,req);
      if(mode==='duplicate')a.page.emit('request',req);
    },mode==='local'));
  }
  const a=instance();
  const row=await a.maskWrite(endpoint,async()=>{a.page.emit('request',req);respond(a,req,{error:'wrong'},400);});
  assert.equal(row.status,400);assert.deepEqual(row.posted,{mask:'inert'});
  a.page.emit('request',req);assert.equal(a.receipt.failures[0].kind,'unexpected-mask-write');
});

test('focused curation binds the exact UUID, revision chain and sole changed decision',async()=>{
  for(const fault of ['focus','revision','tag','profile','event-missing','event-nonnull',null]) {
    const a=instance();
    a.oracle={epochs:[{uuid:'target'}]};
    a.state={profile_uuid:'profile',query_revision:'old',epochs:[{included:true,reviewed:false,review_state:'unreviewed',revision:0,tags:[]}]};
    const changes={review_state:'approved'};
    a.focusMaskEpoch=async()=>{};
    a.page.locator=()=>({getAttribute:async()=>'open',getByRole:()=>({waitFor:async()=>{},click:async()=>{
      const req=request('/curation',{epoch_uuids:[fault==='focus'?'other':'target'],changes,
        expected_revisions:{target:0},query_revision:'old'});
      const result={event_uuid:fault==='event-nonnull'?'event':null,query_revision:'new',curation_revisions:{target:1}};
      if(fault==='event-missing')delete result.event_uuid;
      a.page.emit('request',req);respond(a,req,result);
    }})});
    a.maskSnapshot=async()=>({profile_uuid:fault==='profile'?'other':'profile',query_revision:fault==='revision'?'old':'new',
      epochs:[{included:true,reviewed:true,...changes,revision:1,tags:fault==='tag'?['changed']:[]}]});
    if(fault)await assert.rejects(a.curateMask(0,changes));else await a.curateMask(0,changes);
  }
});

test('valid mask chooser import requires explicit null event and exact committed receipt',async t=>{
  const directory=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'mask-import-receipt-')));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const name='mixed-before.json',filename=path.join(directory,name);
  const mask={format:'recording-selection-mask',version:1,protocol_uuid:protocol,
    source_revisions:['f'.repeat(64)],epochs:Array.from({length:63},(_,n)=>({epoch_uuid:'epoch-'+n,included:n!==59&&n!==61}))};
  const bytes=JSON.stringify(mask);fs.writeFileSync(filename,bytes);
  for(const fault of ['event-missing','event-nonnull','stale','count','included','body','status',null]) {
    const a=instance();a.downloads=directory;
    a.hashes={[name]:createHash('sha256').update(bytes).digest('hex')};
    a.state={query_revision:'before'};
    let closed=false;
    const dialog={getByRole:()=>({click:async()=>{}}),locator:()=>({filter:()=>({waitFor:async()=>{}})})};
    a.maskDialog=async()=>dialog;a.closeMask=async value=>{assert.equal(value,dialog);closed=true;};
    a.page.waitForEvent=async event=>{
      assert.equal(event,'filechooser');
      return {setFiles:async file=>{
        assert.equal(file,filename);
        const req=request('/masks/import',{mask,query_revision:fault==='body'?'other':'before'});
        const result={event_uuid:fault==='event-nonnull'?'event':null,
          query_revision:fault==='stale'?'before':'after',
          imported_count:fault==='count'?62:63,included_count:fault==='included'?60:61};
        if(fault==='event-missing')delete result.event_uuid;
        a.page.emit('request',req);respond(a,req,result,fault==='status'?201:200);
      }};
    };
    if(fault)await assert.rejects(a.submitMask(name),assert.AssertionError);
    else {
      const row=await a.submitMask(name);
      assert.equal(row.value.event_uuid,null);assert.equal(row.request_id,1);assert.equal(row.session_id,'s');
      assert.equal(a.maskWrites.length,1);assert.equal(closed,true);
    }
    assert.equal(fs.readFileSync(filename,'utf8'),bytes);
  }
});

test('valid roundtrip covers both cells, reversed mask order and all seven atomic refusals',async t=>{
  for(const broken of [false,true]) {
    const a=instance();
    a.downloads=fs.mkdtempSync(path.join(os.tmpdir(),'mask-control-'));
    t.after(()=>fs.rmSync(a.downloads,{recursive:true,force:true}));
    a.oracle={epochs:Array.from({length:63},(_,ordinal)=>({ordinal,uuid:'epoch-'+ordinal}))};
    a.fixtureReceipt={h5_sha256:'f'.repeat(64)};
    let snapshot={epochs:a.oracle.epochs.map(({uuid})=>({epoch_uuid:uuid,included:true,reviewed:false,revision:0}))};
    a.maskSnapshot=async()=>structuredClone(snapshot);
    a.curateMask=async(n,changes)=>{
      const row=snapshot.epochs[n];Object.assign(row,changes);row.revision++;
      if(n===0)row.reviewed=true;
      a.state=await a.maskSnapshot();
    };
    const click=async()=>{};
    a.restrictMaskCell=async()=>({click,waitFor:async()=>{}});
    a.page.getByRole=()=>({click});
    a.refreshMaskRevision=async()=>assert.ok(snapshot.epochs.every(e=>e.included));
    a.focusMaskEpoch=async n=>assert.equal(snapshot.epochs[n].included,false);
    const saved=[];
    a.saveMask=async name=>{
      const mask=a.expectedMask;saved.push(name);
      assert.equal(mask.epochs.length,63);
      assert.deepEqual(mask.epochs.filter(e=>!e.included).map(e=>e.epoch_uuid),['epoch-59','epoch-61']);
      assert.deepEqual(canonicalMask({...mask,epochs:mask.epochs.toReversed()}),canonicalMask(mask));
      assert.throws(()=>canonicalMask({...mask,epochs:mask.epochs.slice(0,61)}));
    };
    a.submitMask=async(name,error,local)=>{
      if(!error) {
        assert.equal(name,'mixed-before.json');
        for(const n of [59,61]){snapshot.epochs[n].included=false;snapshot.epochs[n].revision++;}
        snapshot.query_revision='changed';return {value:{query_revision:'changed'}};
      }
      assert.ok(fs.existsSync(path.join(a.downloads,name)));
      if(broken)snapshot.epochs[1].revision++;
      return local?null:{status:400};
    };
    if(broken)await assert.rejects(a.maskRoundtrip(),assert.AssertionError);
    else {
      const receipt=await a.maskRoundtrip();
      assert.deepEqual(receipt.refusals.map(x=>x.status),['local','local',400,400,400,400,400]);
      assert.deepEqual(saved,['mixed-before.json','mixed-after.json','mixed-final.json']);
      assert.equal(negativeMasks(a.expectedMask).length,7);
    }
  }
});

test('import requires a newly initiated off-page renderer anchor with the restored revision',async()=>{
  for(const fault of ['late','stale','wrong-cell','wrong-anchor',null]) {
    const a=instance();a.oracle={epochs:[{uuid:'first'}]};a.state={query_revision:'restored'};
    const req=request('/epochs?anchor_uuid='+(fault==='wrong-anchor'?'other':'first')+(fault==='wrong-cell'?'&cell_uuid=A':''));
    if(fault==='late')a.page.emit('request',req);
    a.focusMaskEpoch=async(n,included)=>{
      assert.equal(n,0);assert.equal(included,true);
      if(fault!=='late')a.page.emit('request',req);
      respond(a,req,{total:63,query_revision:fault==='stale'?'older':'restored',epochs:[{epoch_uuid:'first',curation:{reviewed:true}}]});
    };
    if(fault)await assert.rejects(a.refreshMaskRevision());
    else {await a.refreshMaskRevision();assert.equal(a.receipt.import_page.query_revision,'restored');}
  }
});

test('full shared annotation time, attribution and revision stay fixed without persisting display names',async()=>{
  const a=instance();a.profile='p';a.project='project';a.tag='shared';
  const epochs=Array.from({length:63},(_,n)=>({uuid:'e'+n,cell_uuid:'cell'}));
  a.oracle={epochs,tag_ids:['e61','e62']};
  const targets=Object.fromEntries(epochs.map(({uuid:target_uuid},i)=>{
    const id={target_uuid,target_kind:'epoch'};
    return [target_uuid,{...id,revisions:i<61?{}:{p:1},tags:i<61?[]:[
      {...id,revision:1,profile_uuid:'p',tag:'shared',author_name:'private',added_at:'time'}]}];
  }));
  a.api=async url=>url.endsWith('/read')?{targets}:url.endsWith('/projects')?{current_project_uuid:a.project}:
    url.endsWith('/annotation-profiles')?{selected_profile_uuid:a.profile}:
    {total:63,query_revision:'revision',epochs:epochs.map(e=>({...e,epoch_uuid:e.uuid}))};
  const snapshot=await a.maskSnapshot();
  assert.ok(!JSON.stringify([snapshot,a.receipt]).includes('private'));
  for(const key of ['revision','author_name','added_at']) {
    const chip=targets.e61.tags[0],old=chip[key];chip[key]='changed';
    await assert.rejects(a.maskSnapshot(),/Shared annotation records changed/);
    chip[key]=old;
  }
});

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
  a.page.emit('requestfinished',req);
}

const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
function response(a,req,body) {
  a.page.emit('response',{request:()=>req,status:()=>200,body:()=>body});
}
test('mask fence starts at initiation and requires both body and terminal request completion',async()=>{
  const a=instance(),req=request('/masks/export');a.page.emit('request',req);
  let released=false;const fence=a.awaitObservedReads('before-navigation').then(()=>{released=true;});
  await Promise.resolve();assert.equal(released,false);
  response(a,req,Promise.resolve(Buffer.from('{}')));await Promise.all(a.pending);
  assert.equal(released,false,'Body success alone is not terminal completion');
  a.page.emit('requestfinished',req);await fence;
  assert.equal(released,true);assert.deepEqual(a.receipt.mask_observation_fences[0].awaited_request_ids,[1]);
});
test('terminal event alone cannot release a delayed body or successful Quit',async()=>{
  const a=instance(),req=request('/masks/export'),body=deferred();let quits=0;
  a.quit=async()=>{quits++;return 'quit';};a.page.emit('request',req);response(a,req,body.promise);
  a.page.emit('requestfinished',req);const done=a.successfulQuit();
  await Promise.resolve();assert.equal(quits,0);
  body.resolve(Buffer.from('{}'));assert.equal(await done,'quit');assert.equal(quits,1);
});
test('fence incorporates a new request initiated while it waits',async()=>{
  const a=instance(),first=request('/masks/export'),second=request('/epochs?anchor_uuid=next'),body=deferred();
  a.page.emit('request',first);response(a,first,body.promise);a.page.emit('requestfinished',first);
  let released=false;const fence=a.awaitObservedReads('navigation').then(()=>{released=true;});
  a.page.emit('request',second);body.resolve(Buffer.from('{}'));await Promise.all(a.pending);
  assert.equal(released,false);respond(a,second);await fence;
  assert.deepEqual(a.receipt.mask_observation_fences[0].awaited_request_ids,[1,2]);
});
test('request cancellation is permanent before response and after a prior completed fence',async()=>{
  for(const late of [false,true]) {
    const a=instance(),req=request('/masks/export');req.failure=()=>({errorText:'net::ERR_ABORTED secret'});
    a.page.emit('request',req);
    if(late){respond(a,req);await a.awaitObservedReads('completed');}
    a.page.emit('requestfailed',req);
    await assert.rejects(a.awaitObservedReads('next'));
    if(!late){respond(a,req);await Promise.all(a.pending);}
    await assert.rejects(a.maskResponse(0,'/masks/export'));
    assert.equal(a.receipt.failures[0].message,'request-cancelled');assert.ok(!JSON.stringify(a.receipt).includes('secret'));
  }
});
test('unread body retains sanitized request provenance and cannot be replaced by later success',async()=>{
  const a=instance(),req=request('/masks/export?secret=query');
  // Use the existing generic trace category to exercise the failure branch from attempt 4.
  req.url=()=>base+'/epochs/owned/trace?secret=query';
  a.page.emit('request',req);a.page.emit('requestfinished',req);
  response(a,req,Promise.reject(Error('response.body Network.getResponseBody http://secret-host/?credential=x')));
  await Promise.all(a.pending);await assert.rejects(a.awaitObservedReads('next'));
  const failure=a.receipt.failures[0];assert.equal(failure.kind,'observed-response-read');
  assert.equal(failure.path,new URL(req.url()).pathname);assert.equal(failure.request_id,1);
  assert.equal(failure.session_id,'s');assert.equal(failure.status,200);assert.equal(failure.resource_type,'fetch');
  assert.equal(failure.message,'response-body-unavailable');assert.ok(!JSON.stringify(a.receipt).includes('secret'));
  const later=request('/masks/export');a.page.emit('request',later);respond(a,later);await Promise.all(a.pending);
  await assert.rejects(a.awaitObservedReads('still-failed'));
});
test('a synchronously unavailable body is also permanent evidence',async()=>{
  const a=instance(),req=request('/masks/export');a.page.emit('request',req);
  a.page.emit('response',{request:()=>req,status:()=>200,body:()=>{throw Error('Network.getResponseBody');}});
  a.page.emit('requestfinished',req);await Promise.all(a.pending);
  await assert.rejects(a.awaitObservedReads('missing-body'));assert.equal(a.receipt.failures[0].message,'response-body-unavailable');
});
for(const mode of ['page','session','close','navigation'])test('incomplete request cannot disappear after owner loss: '+mode,async()=>{
  const a=instance(),page=a.page,req=request('/masks/export');page.emit('request',req);
  if(mode==='page')a.page=new EventEmitter();
  if(mode==='session')a.session='different';
  if(mode==='close')page.emit('close');
  if(mode==='navigation'){const frame={};page.mainFrame=()=>frame;page.emit('framenavigated',frame);}
  await assert.rejects(a.awaitObservedReads('owner-check'));
  assert.ok(a.receipt.failures.length);assert.equal(a.maskRequestStates.size,1);
  // Late success cannot erase the original failure, including owner changes with no close event.
  page.emit('response',{request:()=>req,status:()=>200,body:async()=>Buffer.from('{}')});page.emit('requestfinished',req);
  await Promise.all(a.pending);await assert.rejects(a.awaitObservedReads('late'));
});
test('a headerless request times out once, blocks the action, and cannot be revived',async()=>{
  const a=instance(),req=request('/masks/export');a.page.emit('request',req);
  await assert.rejects(a.awaitObservedReads('timeout',{timeout:5}),/completion deadline/);
  let actions=0;await assert.rejects(a.maskWrite('/masks/import',async()=>{actions++;}));assert.equal(actions,0);
  respond(a,req);await Promise.all(a.pending);await assert.rejects(a.awaitObservedReads('late-complete'));
});
test('baseline retains body errors but has no new ledger, cancellation verdict or fence',async()=>{
  const a=new Acceptance({}),page=new EventEmitter();Object.assign(a,{page,session:'baseline'});a.observePage(page);
  const req={url:()=>base+'/epochs/owned/trace',method:()=> 'GET'};page.emit('request',req);
  a.mask=true;page.emit('requestfailed',req);page.emit('close');a.mask=false;
  assert.equal(a.maskRequestStates.size,0);assert.deepEqual(a.receipt.failures,[]);
  a.budget=()=>{throw Error('Baseline must not gain a fence');};await a.awaitObservedReads('baseline');
  a.quit=async()=> 'baseline-quit';assert.equal(await a.successfulQuit(),'baseline-quit');
  page.emit('response',{request:()=>req,status:()=>200,json:async()=>{throw Error('Network.getResponseBody');}});
  await Promise.all(a.pending);assert.equal(a.receipt.failures[0].kind,'observed-response-read');
});
test('mask lifecycle is captured at initiation and survives later selector changes',async()=>{
  const a=instance(),req=request('/masks/export');a.page.emit('request',req);a.mask=false;
  a.page.emit('requestfailed',req);assert.equal(a.receipt.failures[0].stage,'request-failed');
});
function serviceBindingFixture(t,fault) {
  const directory=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'mask-observer-session-')));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const old='11111111-1111-4111-8111-111111111111',current='22222222-2222-4222-8222-222222222222';
  const file=path.join(directory,'desktop-service.json'),a=new Acceptance({scenario:MASK}),bundle=path.join(directory,'Disco.app');
  const rootExe=path.join(bundle,'Contents/MacOS/Disco'),python=path.join(bundle,'Contents/Resources/runtime/python/bin/python3.11');
  const entry=path.join(bundle,'Contents/Resources/runtime/application/python/workspace_desktop.py');
  for(const filename of [rootExe,python,entry]){fs.mkdirSync(path.dirname(filename),{recursive:true});fs.writeFileSync(filename,'inert source control; never executed');}
  const source='a'.repeat(40),version='0.2.17';
  Object.assign(a,{bundle,userData:directory,session:old,firstSession:old,deadline:Date.now()+10000,protocol,
    gate:{candidate_commit:source,valid_until:new Date(Date.now()+10000).toISOString()},manifest:{source_commit:source,application_version:version},process:{pid:1001}});
  a.poll=async fn=>{const value=await fn();assert.ok(value,'Owned service did not become ready');return value;};
  const page=new EventEmitter();page.setDefaultTimeout=()=>{};page.url=()=>base;
  const req=request('/masks/export');
  a.app={rootCreated:1000,assertHealthy:()=>{},firstWindow:async()=>page,verifyRendererSecurity:async()=>page.emit('request',req)};
  const service={pid:1002,executable:python,entry,session_id:current,source_commit:source,application_version:version,port:4000};
  if(fault==='old-session')service.session_id=old;
  if(fault==='pid')service.pid=999;
  if(fault==='source')service.source_commit='b'.repeat(40);
  if(fault==='version')service.application_version='0.0.0';
  if(fault==='executable')service.executable=rootExe;
  if(fault==='entry')service.entry=rootExe;
  fs.writeFileSync(file,JSON.stringify(service));let captures=0;
  a.owner={rootPid:1001,rootCreated:1000,errors:[],capture:async()=>{
    captures++;
    if(fault==='record-changed'&&captures===1)fs.writeFileSync(file,JSON.stringify({...service,port:4001}));
    return [{pid:1001,created:fault==='root-birth'?999:1000,ppid:process.pid,executable:rootExe},
      {pid:1002,created:fault==='birth'&&captures===2?2001:2000,ppid:fault==='parent'?99:1001,executable:python,
        ports:[4000],listeners:fault==='missing-listener'?[]:[{host:fault==='foreign-listener'?'0.0.0.0':'127.0.0.1',port:4000}]}];
  }};
  return {a,page,req,current,captures:()=>captures};
}
test('new service session is bound to the fresh owned backend before early restored-page requests',async t=>{
  const {a,page,req,current,captures}=serviceBindingFixture(t);
  await a.bindLaunchSession();assert.equal(captures(),2);assert.equal(page.listenerCount('request'),0);
  await a.bindRenderer();assert.equal(a.maskRequestStates.get(1).row.session_id,current);assert.equal(a.session,current);
  assert.equal(a.receipt.mask_service_bindings[0].created,2000);assert.equal(a.receipt.mask_service_bindings[0].owned_loopback_listener,true);
  respond(a,req);await a.awaitObservedReads('bound');
  const launch=Acceptance.prototype.launch.toString();
  assert.ok(launch.indexOf('if(this.mask||this.boundary)await this.bindLaunchSession()')<launch.indexOf('await this.bindRenderer()'));
});
for(const fault of ['old-session','pid','birth','root-birth','source','version','executable','entry','parent','foreign-listener','missing-listener','record-changed'])
  test('early service binding refuses '+fault+' before observer attachment',async t=>{
    const {a,page}=serviceBindingFixture(t,fault);await assert.rejects(a.bindLaunchSession());
    assert.equal(page.listenerCount('request'),0);assert.equal(a.session,a.firstSession);
  });
for(const bytes of [Buffer.from('{bad'),Buffer.alloc(2*1024*1024+1)])test('mask observation refuses malformed or oversized body '+bytes.length,async()=>{
  const a=instance(),req=request('/masks/export');a.page.emit('request',req);response(a,req,Promise.resolve(bytes));
  a.page.emit('requestfinished',req);await Promise.all(a.pending);
  await assert.rejects(a.awaitObservedReads('body-invalid'));assert.equal(a.receipt.failures[0].stage,'body-read');
});
test('focus action waits before changing epochs and does not return at checkbox readiness alone',async()=>{
  const a=instance(),first=request('/masks/export'),prior=deferred(),next=deferred(),calls=[];
  a.oracle={epochs:Array.from({length:61},(_,index)=>({uuid:'epoch-'+index}))};
  const trace=request('/epochs/epoch-0/trace');
  a.waitForHierarchyReady=async()=>({locator:selector=>({isVisible:async()=>false,click:async()=>{
    calls.push('focus');a.page.emit('request',trace);response(a,trace,next.promise);a.page.emit('requestfinished',trace);
  }})});
  a.expandTo=async()=>calls.push('expand');a.selectedOnPage=async()=>['epoch-0'];
  a.page.getByRole=()=>({isVisible:async()=>true,isEnabled:async()=>true,isChecked:async()=>true});
  a.poll=async fn=>{const value=await fn();assert.ok(value);return value;};
  a.page.emit('request',first);response(a,first,prior.promise);a.page.emit('requestfinished',first);
  let finished=false;const focus=a.focusMaskEpoch(0,true).then(()=>{finished=true;});
  await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(calls,[]);
  prior.resolve(Buffer.from('{}'));await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,['expand','focus']);assert.equal(finished,false);
  next.resolve(Buffer.from('{}'));await focus;assert.equal(finished,true);
});
test('a read started during ordinary Quit cannot produce a successful mask Quit receipt',async()=>{
  const a=instance(),req=request('/masks/export');let quits=0;
  a.quit=async()=>{quits++;a.page.emit('request',req);return {};};
  await assert.rejects(a.successfulQuit());assert.equal(quits,1);
  assert.equal(a.receipt.failures[0].stage,'unfinished-at-quit');
});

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

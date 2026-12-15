'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {createRequire}=require('node:module'),{EventEmitter}=require('node:events'),{test}=require('node:test');
const {OwnedApplication}=require('../e2e/organization-owned-launcher.cjs');
function fixture() {
  const app=new OwnedApplication({}),contents=new Map(),pages=[];
  const page=(id,visible=true)=>{
    contents.set('target-'+id,{id,isDestroyed:()=>false,getLastWebPreferences:()=>({sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true})});
    const value={isClosed:()=>false,evaluate:async()=>visible,
      context:()=>({newCDPSession:async()=>({send:async()=>({targetInfo:{targetId:'target-'+id}}),detach:async()=>{}})})};
    pages.push(value);return value;
  };
  const shell=page(1),hidden=page(2,false),active=page(3),url='http://127.0.0.1:1234/';
  const child={webContents:{id:3,getURL:()=>url,isDestroyed:()=>false},getBounds:()=>({width:100,height:100}),getVisible:()=>true};
  const window={id:9,isDestroyed:()=>false,isVisible:()=>true,webContents:{id:1,getURL:()=> 'file:///owned/shell.html'},contentView:{children:[child]}};
  app.browser={contexts:()=>[{pages:()=>[shell,hidden]},{pages:()=>[active]}]};
  app.evaluate=async(fn,arg)=>fn({BrowserWindow:{getAllWindows:()=>[window]},webContents:{fromDevToolsTargetId:id=>contents.get(id),fromId:id=>contents.get('target-'+id)}},arg);
  return {app,active,child,contents};
}
test('owned launcher adapts all CDP contexts to exact visible attached identity',async()=>{
  const f=fixture();assert.equal(await f.app.firstWindow({timeout:50}),f.active);
});
test('owned launcher refuses hidden attachment and launcher health errors',async()=>{
  const f=fixture();f.child.getVisible=()=>false;
  await assert.rejects(f.app.firstWindow({timeout:5}),/did not become ready/);
  f.app.fail('observation failed');await assert.rejects(f.app.firstWindow({timeout:5}),/observation incomplete/);
});
function acceptance({filesystem,clock=Date,timer=setTimeout}={}) {
  const filename=path.resolve(__dirname,'../e2e/organization-acceptance.e2e.cjs'),moduleObject={exports:{}};
  new vm.Script(fs.readFileSync(filename,'utf8')+'\nmodule.exports.TestAcceptance=Acceptance;module.exports.TestJSON=JSON;',{filename}).runInNewContext({
    require:name=>name==='node:fs/promises'&&filesystem?filesystem:createRequire(filename)(name),module:moduleObject,__dirname:path.dirname(filename),process,Buffer,URL,AbortController,performance:{now:()=>clock.now()},Date:clock,setTimeout:timer,clearTimeout});
  const value=new moduleObject.exports.TestAcceptance({});value.budget=cap=>cap;value.fixtureJSON=moduleObject.exports.TestJSON;
  return value;
}
function observedPage() {const page=new EventEmitter();page.setDefaultTimeout=()=>{};return page;}
async function importedReviewFixture(t,{late=false,missing=false,wrongHeading=false,duplicates=false}={}) {
  const bytes=Buffer.from('owned-unit-h5'),digest=require('node:crypto').createHash('sha256').update(bytes).digest('hex');
  // Real owned files exercise the assembled managed-library admission before the modal.
  // Bytes are inert unit fixtures; no H5 parser or database is used.
  const root=await fs.promises.realpath(await fs.promises.mkdtemp(path.join(require('node:os').tmpdir(),'disco-import-review-')));
  t.after(()=>fs.promises.rm(root,{recursive:true,force:true}));
  const projects=path.join(root,'projects'),projectPath=path.join(projects,'synthetic-project');
  const library=path.join(projects,'recordings'),directory=path.join(library,digest),source=path.join(directory,'synthetic.h5');
  const project='11111111-2222-4333-8444-555555555555',libraryUuid='66666666-7777-4888-9999-aaaaaaaaaaaa';
  await fs.promises.mkdir(projectPath,{recursive:true});await fs.promises.mkdir(directory,{recursive:true});
  const input=path.join(root,'synthetic.h5');await fs.promises.writeFile(input,bytes);await fs.promises.writeFile(source,bytes);
  const json=(filename,value)=>fs.promises.writeFile(filename,JSON.stringify(value));
  await json(path.join(projectPath,'project.json'),{format:'recording-project',version:1,project_uuid:project});
  await json(path.join(library,'.disco-library.json'),{format:'disco-recording-library',version:1,library_uuid:libraryUuid});
  await json(path.join(projects,'.disco-recordings.json'),{format:'disco-managed-recordings',version:2,recordings:{[digest]:{
    path:`recordings/${digest}/synthetic.h5`,owner_kind:'library',owner_library_uuid:libraryUuid,
    consumers:[{project_uuid:project,project_directory:'synthetic-project'}],
  }}});
  const a=acceptance(),calls=[];
  const local=value=>a.fixtureJSON.parse(JSON.stringify(value));
  Object.assign(a,{project,projects,projectPath,input,fixtureReceipt:{h5_sha256:digest}});
  a.oracle=local({animal_uuid:'animal',experiment_uuid:'experiment',root_label:'Root',root_properties:{origin:'unit'}});
  a.assertActive=()=>{};a.poll=async fn=>fn();a.screenshot=async name=>calls.push(name);
  const documents={
    '/api/jobs':{jobs:[{status:'complete',warnings:[],source_sha256:digest,recording_storage:{kind:'managed_library',verified:true,path:source,library_path:library,sha256:digest}}]},
    '/api/overview':{sources:[{experiment_uuid:'experiment',source_sha256:digest,metadata:{uuid:'experiment',label:'Root',properties:{origin:'unit'}}}],
      counts:{epochs:63,cells:2},protocols:[{protocol_uuid:'protocol'}]},
  };
  documents['/api/data-stores/'+digest]={parser:{warnings:[{code:'experiment_identity_restored',parser_uuid:'animal',source_uuid:'experiment'}]}};
  a.api=async endpoint=>local(documents[endpoint]);
  let open=!late&&!missing;
  const review={count:async()=>duplicates?2:1,waitFor:async({state='visible'}={})=>{
    calls.push('review-'+state);
    if(state==='hidden'){assert.equal(open,false);return;}
    if(missing)throw Error('Review dialog unavailable');
    if(late){await Promise.resolve();open=true;calls.push('auto-open');}
    assert.equal(open,true);
  },getByRole:(role,{name,exact})=>{
    assert.equal(exact,true);
    if(role==='heading'){assert.equal(name,'Review imported data');return {waitFor:async()=>{if(wrongHeading)throw Error('Unexpected dialog heading');calls.push('review-heading');}};}
    assert.equal(role,'button');assert.equal(name,'Done reviewing');return {click:async options=>{assert.equal(options,undefined);assert.equal(open,true);open=false;calls.push('done');}};
  }};
  a.page={locator:selector=>{assert.equal(selector,'dialog.import-review-dialog[open]:visible');return review;},
    waitForEvent:async name=>{assert.equal(name,'filechooser');return {setFiles:async value=>{assert.equal(value,a.input);calls.push('file');}};},
    getByRole:(role,{name})=>{
      if(role==='dialog')return {isVisible:async()=>false}; // Accessible name can resolve a retained hidden dialog.
      assert.equal(role,'button');
      if(name instanceof RegExp||String(name).startsWith('/^Review import'))return {click:async()=>{throw Error('Background Review import must not be clicked beneath the modal');}};
      return {click:async()=>calls.push(name)};
    }};
  return {a,calls};
}
for(const late of [false,true])test('import completes through its '+(late?'late auto-opened':'already visible')+' native review dialog',async t=>{
  const {a,calls}=await importedReviewFixture(t,{late});const result=await a.importRecording();
  assert.equal(result.epochs,63);assert.equal(a.protocol,'protocol');
  assert.equal(result.managed_library_uuid,'66666666-7777-4888-9999-aaaaaaaaaaaa');
  assert.deepEqual(calls,['Data stores','Import H5s','Browse H5 files','file','review-visible',...(late?['auto-open']:[]),'review-heading','import-complete','done','review-hidden']);
});
for(const fault of ['missing','wrongHeading','duplicates'])test('import review refuses '+fault+' dialog evidence without a background click',async t=>{
  const {a,calls}=await importedReviewFixture(t,{[fault]:true});
  const expected={missing:/Review dialog unavailable/,wrongHeading:/Unexpected dialog heading/,duplicates:/2 !== 1/};
  await assert.rejects(a.importRecording(),expected[fault]);
  assert.ok(!calls.includes('done'));assert.ok(!calls.includes('import-complete'));
});
test('rebinding observes replacement pages exactly once and preserves trace session evidence',async()=>{
  const a=acceptance(),launcher=observedPage(),project=observedPage(),replacement=observedPage(),pages=[launcher,project,project,replacement];
  a.session='owned-session';a.app={firstWindow:async()=>pages.shift(),verifyRendererSecurity:async()=>{}};
  for(let i=0;i<4;i++)await a.bindRenderer(i?'Current':undefined);
  assert.equal(a.page,replacement);assert.equal(project.listenerCount('response'),1);
  project.emit('pageerror',Error('project error'));replacement.emit('crash');
  replacement.emit('request',{url:()=> 'http://127.0.0.1:1234/api/annotation-profiles',method:()=> 'POST'});
  const request={url:()=> 'http://127.0.0.1:1234/api/epochs/owned/trace',method:()=> 'GET'};
  replacement.emit('request',request);
  replacement.emit('response',{url:request.url,status:()=>200,request:()=>request,json:async()=>({samples:[1]})});
  await Promise.all(a.pending);
  assert.deepEqual(Array.from(a.receipt.failures,row=>row.kind),['pageerror','renderer-crash','forbidden-profile-create']);
  assert.equal(a.responses.length,1);assert.equal(a.responses[0].session_id,'owned-session');assert.equal(a.responses[0].controller_read,false);
});
function reopenFixture({restored=true,sidebarHidden=true,failure=null,missingSelection=false}={}) {
  const a=acceptance(),calls=[],page=observedPage();a.projectName='Owned';a.projectPath='/owned/project';a.project='project-id';a.profile='profile-id';a.firstSession='first';
  let opened=restored,hidden=sidebarHidden;
  const launcherVisible=()=>!opened&&failure!=='hidden-launcher';
  page.getByRole=(role,{name,exact})=>{
    assert.equal(exact,true);
    if(name==='Show sidebar')return {isVisible:async()=>opened&&hidden,click:async options=>{assert.equal(options,undefined);assert.ok(opened&&hidden);hidden=false;calls.push('show-sidebar');}};
    if(name==='Owned, current project')return {isVisible:async()=>opened&&!hidden};
    if(name==='Your projects'){assert.equal(role,'heading');return {isVisible:async()=>launcherVisible()};}
    if(name==='Open Owned, /owned/project')return {click:async options=>{assert.equal(options,undefined);assert.ok(launcherVisible(),'A retained hidden launcher cannot qualify Open');opened=true;calls.push('open');}};
    if(name==='Next Epochs page')return {click:async()=>{assert.ok(calls.includes('expand-saved'));calls.push('next-page');}};
    assert.equal(name,'Project overview');return {waitFor:async()=>{assert.equal(hidden,false);assert.ok(calls.includes('ownership'));calls.push('overview');}};
  };
  page.locator=()=>({count:async()=>{assert.ok(calls.includes('inspection'));return missingSelection?0:1;}});
  a.page=page;a.app={firstWindow:async({projectName})=>{calls.push(projectName?'bound-project':'bound-visible');if(projectName)assert.equal(projectName,'Owned');return page;},verifyRendererSecurity:async()=>{}};
  a.launch=async()=>{a.session=failure==='session'?'first':'second';};a.poll=async fn=>assert.equal(await fn(),true,'Expected a visible project or launcher route');
  a.api=async endpoint=>{
    if(endpoint==='/api/projects'){calls.push('identity');return {current_project_uuid:failure==='identity'?'other-project':'project-id'};}
    assert.ok(calls.includes('ownership'),'Ownership precedes profile/export reads');
    return endpoint==='/api/annotation-profiles'?{selected_profile_uuid:'profile-id'}:{exports:[{},{}]};
  };
  a.projectReady=async()=>{calls.push('ready');if(failure==='readiness')throw Error('Project not ready');};
  a.projectOwnership=async()=>{assert.ok(calls.includes('ready'));calls.push('ownership');if(failure==='ownership')throw Error('Ownership not proven');};
  a.verifyTags=async()=>{assert.ok(calls.includes('ownership'));calls.push('tags');};
  a.openInspection=async()=>{assert.ok(calls.includes('ownership'));calls.push('inspection');};
  a.expandTo=async id=>{assert.equal(id,'a');assert.ok(calls.includes('inspection'));calls.push('expand-saved');};
  a.restoreReopenedEpochPage=async()=>{assert.ok(calls.includes('inspection'));if(missingSelection){await a.expandTo('a');await page.getByRole('button',{name:'Next Epochs page',exact:true}).click();}return {epoch_uuid:'b'};};
  a.trace=async()=>{if(missingSelection)assert.ok(calls.includes('next-page'));calls.push('trace');};a.oracle={selection_ids:['a','b']};
  return {a,calls};
}
for(const restored of [false,true])for(const sidebarHidden of [false,true])test(`cold reopen uses ${restored?'restored project':'visible launcher'} with ${sidebarHidden?'hidden':'visible'} sidebar`,async()=>{
  const {a,calls}=reopenFixture({restored,sidebarHidden});await a.reopen();
  assert.deepEqual(calls,['bound-visible',...(restored?(sidebarHidden?['show-sidebar']:[]):['open']),
    'bound-project','identity','ready','ownership',...(!restored&&sidebarHidden?['show-sidebar']:[]),
    'overview','tags','inspection','trace','ownership']);
});
for(const failure of ['session','identity','readiness','ownership','hidden-launcher'])test('cold reopen refuses '+failure+' before further navigation',async()=>{
  const {a,calls}=reopenFixture({restored:failure!=='hidden-launcher',failure});
  const expected={session:/strictly unequal/,identity:/other-project/,readiness:/Project not ready/,ownership:/Ownership not proven/,'hidden-launcher':/Expected a visible project/};
  await assert.rejects(a.reopen(),expected[failure]);
  assert.ok(!calls.includes('overview'));assert.ok(!calls.includes('tags'));assert.ok(!calls.includes('inspection'));
  if(failure==='hidden-launcher')assert.ok(!calls.includes('open'));
  if(['identity','readiness','session','hidden-launcher'].includes(failure))assert.ok(!calls.includes('ownership'));
});

test('cold reopen restores the saved selection page before the exact trace check',async()=>{
  const {a,calls}=reopenFixture({missingSelection:true});await a.reopen();
  assert.deepEqual(calls.slice(-5),['inspection','expand-saved','next-page','trace','ownership']);
});
function hierarchyNavigationFixture({mode='loaded',busy=2}={}) {
  const a=acceptance(),calls=[];let ticks=busy,expanded=mode!=='branch',targetVisible=mode!=='branch';
  const leaf={count:async()=>targetVisible?1:0,isVisible:async()=>targetVisible,isEnabled:async()=>ticks===0&&mode!=='disabled'};
  const button={click:async options=>{assert.ok(options?.timeout>0);assert.equal(ticks,0,'No branch navigation while the owner is busy');expanded=true;targetVisible=false;ticks=2;calls.push('expand');},getAttribute:async()=>expanded?'true':'false'};
  const branches={evaluateAll:async fn=>fn([{getAttribute:()=>expanded?'true':'false'}]),nth:index=>{assert.equal(index,0);return button;}};
  const tree={isVisible:async()=>true,locator:selector=>{
    if(selector==='[data-epoch-uuid="target"]')return leaf;
    if(selector==='li.ht-branch > button[aria-expanded]')return branches;
    if(selector==='li.ht-branch > button[aria-expanded="false"]')return {count:async()=>expanded?0:1,first:()=>button};
    if(selector==='.ht-loading')return {count:async()=>0}; // Retained pages have no loading text.
    throw Error('Unexpected tree selector '+selector);
  }};
  const owner={count:async()=>mode==='duplicate-owner'?2:1,getByRole:()=>tree,locator:selector=>({count:async()=>{
    if(selector==='.ht-error:visible, .ht-preparation:visible')return mode==='error'?1:0;
    if(selector==='.ht-scroll[aria-busy="true"]'){calls.push('observe-busy');if(mode==='never-ready')return 1;if(ticks>0){ticks--;return 1;}if(expanded)targetVisible=true;return 0;}
    if(selector==='.ht-loading:visible')return 0;
    if(selector==='[data-epoch-uuid]:disabled, li.ht-branch > button:disabled')return mode==='disabled'?1:0;
    throw Error('Unexpected owner selector '+selector);
  }})};
  a.page={locator:selector=>{assert.equal(selector,'.hierarchy-tree:visible');return owner;},getByRole:()=>tree};
  a.poll=async fn=>{for(let n=0;n<8;n++){const value=await fn();if(value)return value;}throw Error('Hierarchy did not become ready');};
  return {a,calls,ticks:()=>ticks};
}
for(const mode of ['loaded','branch'])test('tree expansion waits for retained-page busy state before '+mode+' target admission',async()=>{
  const f=hierarchyNavigationFixture({mode});await f.a.expandTo('target');
  assert.equal(f.ticks(),0);assert.ok(f.calls.includes('observe-busy'));
  assert.equal(f.calls.filter(x=>x==='expand').length,mode==='branch'?1:0);
});
for(const mode of ['duplicate-owner','error','never-ready','disabled'])test('tree traversal refuses '+mode+' owner without another branch click',async()=>{
  const f=hierarchyNavigationFixture({mode});await assert.rejects(f.a.expandTo('target'));assert.ok(!f.calls.includes('expand'));
});

function reopenEpochPageFixture({alreadyVisible=false,failure=null,clock=Date}={}) {
  const a=acceptance({clock}),calls=[],ids=Array.from({length:61},(_,n)=>'epoch-'+n);
  a.oracle={selection_ids:[ids[59],ids[60]],cells:[{epoch_ids:ids}]};a.session='new-session';a.requestSequence=1;
  let pageIds=alreadyVisible?[ids[60]]:ids.slice(0,60),busy=0;
  const makeResponse=offset=>({path:'/api/tree-pages',session_id:failure==='old-session'?'old-session':a.session,
    request_id:++a.requestSequence,status:200,controller_read:false,value:{kind:'epochs',total:61,offset,
      path:['cell-type-key','joint-cell-start-time-key'],revision:'same-revision',epochs:(offset?[ids[60]]:ids.slice(0,60)).map(epoch_uuid=>({epoch_uuid}))}});
  a.responses=[makeResponse(alreadyVisible?60:0)];
  const next={count:async()=>failure==='duplicate-pager'?2:failure==='missing-pager'?0:1,isEnabled:async()=>true,
    click:async options=>{assert.ok(options.timeout>0);assert.equal(options.force,undefined);calls.push('next-page');busy=2;}};
  const epochPage={locator:selector=>{assert.equal(selector,'[data-epoch-uuid]');return {evaluateAll:async fn=>fn(pageIds.map(epochUuid=>({dataset:{epochUuid}})))};},
    getByRole:(role,{name,exact})=>{assert.equal(role,'button');assert.equal(name,'Next Epochs page');assert.equal(exact,true);return next;}};
  const leaf=identity=>({count:async()=>pageIds.includes(identity)?1:0,isVisible:async()=>pageIds.includes(identity),isEnabled:async()=>busy===0,
    locator:selector=>{assert.equal(selector,'xpath=../..');return epochPage;}});
  const tree={locator:selector=>{const identity=selector.match(/^\[data-epoch-uuid="([^"]+)"\]$/)?.[1];assert.ok(identity);return leaf(identity);}};
  a.waitForHierarchyReady=async()=>{
    calls.push('ready-owner');
    if(busy){busy--;if(!busy){pageIds=[ids[60]];const row=makeResponse(60);
      if(failure==='wrong-path')row.value.path=['other-branch'];if(failure==='wrong-revision')row.value.revision='changed';
      if(failure==='wrong-page')row.value.offset=0;if(failure==='old-response')row.request_id=1;
      if(failure==='wrong-membership')row.value.epochs=[{epoch_uuid:'foreign'}];a.responses.push(row);}}
    return tree;
  };
  a.expandTo=async identity=>{assert.equal(identity,ids[59]);assert.equal(busy,0);calls.push('expand-first');};
  a.poll=async fn=>{for(let n=0;n<8;n++){const value=await fn();if(value)return value;}throw Error('Expected current native epoch page did not become ready');};
  a.page={locator:()=>{throw Error('Global epoch or pager lookup is forbidden');},getByRole:()=>{throw Error('Global pager lookup is forbidden');}};
  return {a,calls,ids};
}
for(const alreadyVisible of [false,true])test('reopened target page uses exact native UUID membership and a scoped pager '+alreadyVisible,async()=>{
  const f=reopenEpochPageFixture({alreadyVisible});const evidence=await f.a.restoreReopenedEpochPage();
  assert.equal(evidence.epoch_uuid,f.ids[60]);assert.equal(evidence.offset,60);
  assert.deepEqual(Array.from(evidence.epoch_ids),[f.ids[60]]);
  assert.equal(f.calls.filter(x=>x==='next-page').length,alreadyVisible?0:1);
});
for(const failure of ['old-session','duplicate-pager','missing-pager','wrong-path','wrong-revision','wrong-page','old-response','wrong-membership'])test('reopened target page refuses '+failure+' native membership evidence',async()=>{
  const f=reopenEpochPageFixture({failure});await assert.rejects(f.a.restoreReopenedEpochPage());
  assert.ok(f.calls.filter(x=>x==='next-page').length<=1);
});

for(const timing of ['before-click','after-click','unobserved','different-request'])test('reopened paging binds actual observer evidence to '+timing+' initiation',async()=>{
  const f=reopenEpochPageFixture({failure:'old-response'}),page=observedPage(),a=f.a;
  a.observePage(page);a.observePage(page); // Rebinding must not duplicate initiation IDs.
  const url='http://127.0.0.1:1234/api/tree-pages?offset=60';
  const request={url:()=>url,method:()=> 'GET'},other={url:()=>url,method:()=> 'GET'};
  if(timing==='before-click'||timing==='different-request')page.emit('request',request);
  const ready=a.waitForHierarchyReady;let started=false,responded=false;
  a.waitForHierarchyReady=async(...args)=>{
    if(timing==='after-click'&&!started&&f.calls.includes('next-page')){started=true;page.emit('request',request);}
    const tree=await ready(...args),target=a.responses.find(row=>row.value.offset===60);
    if(target&&!responded){
      responded=true;page.emit('response',{url:()=>url,status:()=>200,request:()=>timing==='different-request'?other:request,
        json:async()=>target.value});await Promise.all(a.pending);
    }
    return tree;
  };
  if(timing==='after-click'){
    const evidence=await a.restoreReopenedEpochPage();assert.equal(evidence.epoch_uuid,f.ids[60]);
    assert.equal(evidence.renderer_request_id,3,'The response retains its initiation ID even after a later request');
  } else await assert.rejects(a.restoreReopenedEpochPage(),/Expected current native epoch page did not become ready/);
  assert.equal(responded,true);assert.equal(f.calls.filter(value=>value==='next-page').length,1);
});
for(const pathname of ['/api/tree-pages','/api/annotations/group-preview','/api/annotations/group','/api/epochs/epoch/trace'])test('observer preserves initiation session and controller provenance for '+pathname,async()=>{
  const a=acceptance(),page=observedPage(),url='http://127.0.0.1:1234'+pathname+'?owned=1';
  a.session='request-session';a.controllerReads.add(pathname+'?owned=1');a.observePage(page);
  const request={url:()=>url,method:()=> 'GET'};page.emit('request',request);
  assert.equal(a.requestSequence,1);
  a.session='later-session';a.controllerReads.clear();
  page.emit('response',{url:()=>url,status:()=>200,request:()=>request,json:async()=>({observed:true})});
  await Promise.all(a.pending);assert.equal(a.responses.length,1);assert.equal(a.requestSequence,1);
  const [row]=a.responses;assert.equal(row.request_id,1);assert.equal(row.session_id,'request-session');
  assert.equal(row.controller_read,true);assert.equal(row.path,pathname);assert.equal(row.status,200);
});

for(const stage of ['before-page','after-page'])test('reopened epoch page rejects the shared deadline '+stage,async()=>{
  let now=0;class Clock extends Date {static now(){return now;}}
  const f=reopenEpochPageFixture({clock:Clock});
  if(stage==='before-page') {const ready=f.a.waitForHierarchyReady;f.a.waitForHierarchyReady=async(...args)=>{const value=await ready(...args);now=30000;return value;};}
  else {const poll=f.a.poll;f.a.poll=async(...args)=>{const value=await poll(...args);if(value?.observed?.value.offset===60)now=30000;return value;};}
  await assert.rejects(f.a.restoreReopenedEpochPage(),/Reopened epoch page deadline/);
  assert.equal(f.calls.filter(x=>x==='next-page').length,stage==='before-page'?0:1);
});

function reopenedTreeFixture(mode,{clock=Date}={}) {
  const a=acceptance({clock}),calls=[];a.reopened=true;
  let error=mode!=='fresh',clicks=0,loading=mode==='fresh'?1:0;
  const errorView={count:async()=>1,isVisible:async()=>error,
    textContent:async()=>mode==='unknown'?'Unrelated tree failure Show tree':'Tree metadata or membership changed; reload the root before continuing Show tree',
    getByRole:(role,{name,exact})=>{assert.equal(role,'button');assert.equal(name,'Show tree');assert.equal(exact,true);return {
      count:async()=>mode==='missing-button'?0:1,
      click:async options=>{assert.ok(options.timeout>0);assert.equal(options.force,undefined);assert.equal(error,true);assert.equal(++clicks,1);calls.push('retry-root');error=false;loading=1;},
    };},
    waitFor:async({state})=>{assert.equal(state,'hidden');assert.equal(error,false);calls.push('error-hidden');if(mode==='repeated')error=true;},
  };
  const hierarchy={isVisible:async()=>mode!=='missing-hierarchy'&&loading===0,
    waitFor:async()=>{assert.equal(error,false);assert.equal(loading,0);calls.push('fresh-hierarchy');}};
  const owner={count:async()=>mode==='duplicate-owner'?2:mode==='missing-owner'?0:1,
    locator:selector=>{if(selector==='.ht-error')return errorView;assert.equal(selector,'.ht-scroll[aria-busy="true"]');return {count:async()=>{if(loading){loading--;calls.push('loading');return 1;}return 0;}};},
    getByRole:(role,{name,exact})=>{assert.equal(role,'tree');assert.equal(name,'Recording hierarchy');assert.equal(exact,true);return hierarchy;}};
  a.page={locator:selector=>{
    if(selector==='.ov-protocol-row:visible')return {first:()=>({click:async()=>calls.push('protocol')})};
    assert.equal(selector,'.hierarchy-tree:visible');return owner;
  },getByRole:(role,{name})=>role==='tree'?hierarchy:{click:async()=>calls.push(name)}};
  a.poll=async fn=>{for(let attempt=0;attempt<5;attempt++){const value=await fn();if(value)return value;}throw Error('No fresh hierarchy within the observation bound');};
  return {a,calls,clicks:()=>clicks};
}
for(const mode of ['fresh','known-stale'])test('reopened inspection admits '+mode+' hierarchy through ordinary controls',async()=>{
  const f=reopenedTreeFixture(mode);await f.a.openInspection();
  assert.equal(f.clicks(),mode==='fresh'?0:1);
  assert.deepEqual(f.calls,['Project overview','protocol','Inspect','Split tree',...(mode==='fresh'?[]:['retry-root','error-hidden']),'loading','fresh-hierarchy']);
});
for(const mode of ['unknown','repeated','missing-button','duplicate-owner','missing-owner','missing-hierarchy'])test('reopened inspection refuses '+mode+' tree evidence',async()=>{
  const f=reopenedTreeFixture(mode);await assert.rejects(f.a.openInspection());
  assert.ok(!f.calls.includes('fresh-hierarchy'));assert.equal(f.clicks(),['repeated','missing-hierarchy'].includes(mode)?1:0);
});

for(const stage of ['initial-ready','before-retry','after-retry'])test('reopened hierarchy enforces the shared deadline '+stage,async()=>{
  let now=0;class Clock extends Date {static now(){return now;}}
  const f=reopenedTreeFixture(stage==='initial-ready'?'fresh':'known-stale',{clock:Clock}),poll=f.a.poll;
  let polls=0;f.a.poll=async(...args)=>{const value=await poll(...args);if(++polls===(stage==='after-retry'?2:1))now=30000;return value;};
  await assert.rejects(f.a.openInspection(),/Reopened tree observation deadline/);
  assert.equal(f.clicks(),stage==='after-retry'?1:0);assert.ok(!f.calls.includes('fresh-hierarchy'));
});

test('security preferences belong to the bound scientific WebContents, not shell',async()=>{
  const f=fixture();f.contents.get('target-1').getLastWebPreferences=()=>({sandbox:false});
  await f.app.verifyRendererSecurity(await f.app.firstWindow({timeout:50}));
  f.contents.get('target-3').getLastWebPreferences=()=>({sandbox:false,contextIsolation:true,nodeIntegration:false,webSecurity:true});
  await assert.rejects(f.app.verifyRendererSecurity(f.active));
});
test('a renderer replacement during the security read is refused',async()=>{
  const f=fixture();f.contents.get('target-3').getLastWebPreferences=()=>{
    f.child.webContents.id=4;return {sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true};
  };
  await assert.rejects(f.app.verifyRendererSecurity(f.active),/attachment changed/);
});

for(const failure of ['none','navigation','missing-uuid','readiness','ownership','author'])test(`project creation proves ownership and resolves the author modal before navigation (${failure})`,async()=>{
  const a=acceptance(),calls=[];a.projectName='Owned';a.projectPath='/owned/project';a.projects='/owned';a.session='session';a.assertActive=()=>{};
  const form={getByRole:()=>({first:()=>({fill:async()=>{}}),click:async()=>{}}),locator:()=>({inputValue:async()=>a.projectPath})};
  const picker={getByRole:()=>({check:async()=>{},fill:async()=>{},click:async()=>{}})};
  a.page={locator:()=>form,getByRole:(role,{name})=>{
    if(role==='dialog')return picker;
    if(name==='Show sidebar')return {isVisible:async()=>true,click:async()=>{assert.ok(calls.includes('author'),'First-run author modal intercepts background navigation');calls.push('show-sidebar');}};
    if(name==='Project overview')return {waitFor:async()=>{calls.push('overview');if(failure==='navigation')throw Error('navigation unavailable');}};
    return {click:async()=>{}};
  }};
  a.app={evaluate:async()=>{}};a.bindRenderer=async()=>{calls.push('bound');};
  a.api=async endpoint=>{assert.equal(endpoint,'/api/projects');calls.push('authenticated-project');return {current_project_uuid:failure==='missing-uuid'?null:'project-id'};};
  a.projectReady=async()=>{calls.push('ready');if(failure==='readiness')throw Error('data not ready');};
  a.projectOwnership=async()=>{assert.equal(a.project,'project-id');calls.push('ownership');if(failure==='ownership')throw Error('ownership unavailable');};
  a.selectAuthor=async()=>{calls.push('author');if(failure==='author')throw Error('Author choice unconfirmed');};
  if(failure==='none')await a.createProject();else await assert.rejects(a.createProject());
  const expected=['bound','authenticated-project'];
  if(failure!=='missing-uuid')expected.push('ready');
  if(!['missing-uuid','readiness'].includes(failure))expected.push('ownership');
  if(['none','navigation','author'].includes(failure))expected.push('author');
  if(['none','navigation'].includes(failure))expected.push('show-sidebar','overview');
  assert.deepEqual(calls,expected);
});

function diagnosticPage(f,{text='Project overview',visibility='visible',inputValue}={}) {
  const element={tagName:'BUTTON',innerText:'Show sidebar',disabled:false,getAttribute:name=>name==='aria-label'?'Show sidebar':null,
    getBoundingClientRect:()=>({width:100,height:20})};
  if(inputValue!==undefined){element.tagName='INPUT';element.innerText='';element.value=inputValue;element.placeholder=inputValue;}
  const document={visibilityState:visibility,title:'Owned project',body:{innerText:text},querySelectorAll:()=>[element]};
  f.active.evaluate=async fn=>{
    if(fn.toString().includes('const raw='))return vm.runInNewContext('('+fn.toString()+')()',{document,getComputedStyle:()=>({visibility:'visible',display:'block'})});
    return visibility==='visible';
  };
  f.active.screenshot=async()=>{throw Error('Failure screenshots are prohibited');};
}
test('failure diagnostics capture only the already bound visible owned page',async()=>{
  const f=fixture();diagnosticPage(f);const result=await f.app.captureFailurePage(f.active,{timeout:100});
  assert.equal(result.renderer_id,3);assert.equal(result.dom.text,'Project overview');assert.equal(result.dom.controls[0].label,'Show sidebar');
  assert.equal(result.screenshot,undefined);
});
test('failure DOM redacts endpoint text and withholds its screenshot',async()=>{
  const f=fixture();diagnosticPage(f,{text:'Failure ws://127.0.0.1:1234/secret and https://example.invalid/private'});
  f.active.screenshot=async()=>{throw Error('Must not capture endpoint pixels');};
  const result=await f.app.captureFailurePage(f.active,{timeout:100});
  assert.equal(result.dom.text,'Failure [URL withheld] and [URL withheld]');assert.equal(result.screenshot,undefined);
});
test('failure capture refuses hidden, foreign or switched-away pages',async()=>{
  const hidden=fixture();diagnosticPage(hidden,{visibility:'hidden'});await assert.rejects(hidden.app.captureFailurePage(hidden.active,{timeout:10}));
  const foreign=fixture();await assert.rejects(foreign.app.captureFailurePage({isClosed:()=>false},{timeout:10}),/bound owned page/);
  const switched=fixture();diagnosticPage(switched);
  const evaluate=switched.active.evaluate;
  switched.active.evaluate=async fn=>{const result=await evaluate(fn);if(fn.toString().includes('const raw='))switched.child.webContents.id=4;return result;};
  await assert.rejects(switched.app.captureFailurePage(switched.active,{timeout:100}),/attachment changed/);
});
test('stalled diagnostic DOM read is bounded independently of failed work budget',async()=>{
  const f=fixture();diagnosticPage(f);const original=f.active.evaluate;
  f.app.budget=()=>{throw Error('Expired work budget must not run');};
  f.active.evaluate=fn=>fn.toString().includes('const raw=')?new Promise(()=>{}):original(fn);
  const started=Date.now();await assert.rejects(f.app.captureFailurePage(f.active,{timeout:15}),/diagnostic deadline/);
  assert.ok(Date.now()-started<500);
});
for(const fails of [false,true])test(`failure diagnostics ${fails?'failure cannot prevent':'precede'} normal Quit`,async()=>{
  const a=acceptance(),calls=[];a.app={};a.write=async()=>{};
  a.captureFailureDiagnostics=async()=>{calls.push('diagnostics');if(fails)throw Error('capture unavailable');return {status:'captured'};};
  a.quit=async()=>{calls.push('quit');a.app=null;return {exit_code:0};};
  await a.finishFailure(Error('original workflow failure'));
  assert.deepEqual(calls,['diagnostics','quit']);assert.equal(a.receipt.status,'failed');
  assert.equal(a.receipt.failures[0].message,'original workflow failure');assert.equal(a.receipt.failure_cleanup.status,'passed');
  assert.equal(a.receipt.failure_diagnostics.status,fails?'unavailable':'captured');
});
test('failure artifacts are exclusively written to external output and hash-bound',async t=>{
  const fsp=require('node:fs/promises'),os=require('node:os'),{createHash}=require('node:crypto');
  const output=await fsp.mkdtemp(path.join(os.tmpdir(),'disco-failure-diagnostic-test-'));t.after(()=>fsp.rm(output,{recursive:true,force:true}));
  const a=acceptance();a.args.output=output;a.page={};a.app={captureFailurePage:async page=>{assert.equal(page,a.page);return {renderer_id:3,dom:{text:'owned visible page'}};}};
  const result=await a.captureFailureDiagnostics();assert.equal(result.status,'captured');
  for(const field of ['dom']) {
    const file=path.join(output,result[field].path),data=await fsp.readFile(file);
    assert.equal(createHash('sha256').update(data).digest('hex'),result[field].sha256);assert.equal((await fsp.stat(file)).mode&0o777,0o600);
  }
  const duplicate=await a.captureFailureDiagnostics();assert.equal(duplicate.status,'unavailable');assert.ok(duplicate.unsealed_artifacts);
  assert.equal(result.screenshot_withheld,true);assert.deepEqual(await fsp.readdir(output),['failure-visible-page.json']);
});

test('visible endpoint input values and placeholders never trigger failure pixel capture',async()=>{
  const f=fixture();diagnosticPage(f,{inputValue:'ws://127.0.0.1:1234/never-capture'});let screenshots=0;
  f.active.screenshot=async()=>{screenshots++;throw Error('Forbidden failure screenshot');};
  const result=await f.app.captureFailurePage(f.active,{timeout:100});
  assert.equal(screenshots,0);assert.equal(result.screenshot,undefined);assert.ok(!JSON.stringify(result).includes('ws://'));
});
test('five-second diagnostic write timeout cannot block Quit or acquire a late hash',async()=>{
  let signal,finishWrite,quitCalls=0;
  const a=acceptance({filesystem:{writeFile:async(_path,_data,options)=>{signal=options.signal;return new Promise(resolve=>{finishWrite=resolve;});}}});
  a.args.output='/owned/external-evidence';a.page={};a.write=async()=>{};
  a.app={captureFailurePage:async()=>({renderer_id:3,dom:{text:'owned visible page'}})};
  a.quit=async()=>{quitCalls++;a.app=null;return {exit_code:0};};
  const started=Date.now();await a.finishFailure(Error('original failure'));
  assert.ok(Date.now()-started>=4900&&Date.now()-started<6500);assert.equal(quitCalls,1);assert.equal(signal.aborted,true);
  const evidence=a.receipt.failure_diagnostics;
  assert.equal(evidence.status,'unavailable');assert.equal(evidence.screenshot_withheld,true);assert.equal(evidence.dom,undefined);
  assert.equal(evidence.unsealed_artifacts[0].path,'failure-visible-page.json');assert.ok(!JSON.stringify(evidence).includes('sha256'));
  finishWrite();await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(a.receipt.failure_diagnostics,evidence);assert.ok(!JSON.stringify(evidence).includes('sha256'));
});

for(const restored of [false,true])test(`inspection uses visible Inspect tab when prior inspection is ${restored?'restored':'closed'}`,async()=>{
  const a=acceptance(),calls=[];
  a.page={locator:selector=>{assert.equal(selector,'.ov-protocol-row:visible');return {first:()=>({click:async()=>calls.push('protocol')})};},
    getByRole:(role,{name})=>{
      assert.notEqual(name,'Go to epochs','Overview-only action cannot enter restored Inspect');
      if(name==='Inspect')assert.equal(role,'tab');
      return {click:async()=>calls.push(name),waitFor:async()=>calls.push('hierarchy-visible')};
    }};
  await a.openInspection();assert.deepEqual(calls,['Project overview','protocol','Inspect','Split tree','hierarchy-visible']);
});
function groupFixture({stale=false,duplicate=false,wrongCount=false,wrongProfile=false,explicitChoice=false,groupMatches=1,wrongTarget=false,negativeTagged=false}={}) {
  const a=acceptance(),calls=[];Object.assign(a,{oracle:{tag_ids:['cell-b-first','cell-b-last'],epochs:[{uuid:'cell-a-negative'}]},tag:'owned-tag',profile:'profile',session:'session',requestSequence:10});
  a.assertActive=()=>{};a.expandTo=async id=>{assert.equal(id,'cell-b-first');calls.push('expand');};
  const tree={locator:selector=>{assert.equal(selector,'[data-epoch-uuid="cell-b-first"]');return {click:async()=>calls.push('focus-cell-b')};},waitFor:async()=>calls.push('browse-visible')};
  const preview=()=>{
    const row={path:'/api/annotations/group-preview',status:200,value:{count:wrongCount?3:2,profile_uuid:wrongProfile?'wrong-profile':a.profile},
      request_id:stale?0:11,session_id:'session',controller_read:false};
    a.responses.push(row);if(duplicate)a.responses.push({...row,request_id:13});
  };
  const group={waitFor:async()=>{assert.ok(groupMatches>0,'No visible two-epoch group');},count:async()=>groupMatches,
    click:async options=>{assert.equal(options,undefined);assert.equal(groupMatches,1);calls.push('group-tag');if(!explicitChoice)preview();}};
  const editor={waitFor:async()=>{assert.ok(calls.includes('View tree'));},count:async()=>1,
    getByRole:(role,{name,exact})=>{assert.equal(role,'button');assert.equal(name,'Tag this group · 2 matching epochs');assert.equal(exact,true);return group;}};
  const dialog={getByRole:(role,{name,exact})=>{
    assert.equal(exact,true);
    if(role==='combobox')return {fill:async tag=>{assert.equal(name,'Tag 2 selected epochs');assert.equal(tag,a.tag);assert.equal(a.responses.length,duplicate?2:1);calls.push('tag-text');}};
    assert.equal(role,'button');
    if(name==='Tag matching epochs · 2 epochs')return {isVisible:async()=>{assert.ok(calls.includes('dialog-visible'),'Wait for the mounted visible dialog before checking its target choice');return explicitChoice;},click:async()=>{assert.equal(explicitChoice,true);calls.push(name);preview();}};
    assert.equal(name,'Add selected tag');return {click:async()=>{
      calls.push(name);a.responses.push({path:'/api/annotations/group',status:200,value:{format:'rieke-group-annotation-receipt',operation_uuid:'operation',target_count:2,profile_uuid:a.profile,tag:a.tag},
        request_id:stale?1:12,session_id:'session',controller_read:false});
    }};
  },waitFor:async({state})=>{assert.ok(['visible','hidden'].includes(state));calls.push('dialog-'+state);}};
  a.page={locator:selector=>{assert.equal(selector,'.column-tree.is-edit-tree:visible');return editor;},getByRole:(role,{name})=>{
    if(role==='tree')return tree;if(role==='dialog'){assert.equal(name,'Tag this group');return dialog;}
    return {click:async()=>{if(name==='View tree')assert.ok(calls.includes('focus-cell-b'));if(name==='Back to split tree')assert.ok(calls.includes('exact-readback'));calls.push(name);}};
  }};
  a.api=async(endpoint,body)=>{
    assert.equal(endpoint,'/api/annotations/read');assert.equal(body.target_kind,'epoch');
    assert.deepEqual(Array.from(body.target_uuids),['cell-b-first','cell-b-last','cell-a-negative']);
    return {targets:Object.fromEntries(body.target_uuids.map(id=>[id,{tags:
      ((a.oracle.tag_ids.includes(id)&&!(wrongTarget&&id==='cell-b-last'))||(negativeTagged&&id==='cell-a-negative'))?[{tag:a.tag,profile_uuid:a.profile}]:[]}]))};
  };
  const verify=a.verifyTags.bind(a);a.verifyTags=async()=>{const result=await verify();calls.push('exact-readback');return result;};
  return {a,calls};
}
for(const explicitChoice of [false,true])test('group tagging uses the unique visible two-epoch control with '+(explicitChoice?'explicit epoch choice':'automatic joint-branch preview'),async()=>{
  const {a,calls}=groupFixture({explicitChoice});const result=await a.groupSave();
  assert.deepEqual(calls,['expand','focus-cell-b','View tree','group-tag','dialog-visible',...(explicitChoice?['Tag matching epochs · 2 epochs']:[]),'tag-text','Add selected tag','dialog-hidden','exact-readback','Back to split tree','browse-visible']);
  assert.equal(result.actual_tree_editor,true);assert.equal(result.operation_uuid,'operation');assert.deepEqual(result.exact_targets,a.oracle.tag_ids);
  assert.equal(result.negative_control,'cell-a-negative');
});
for(const groupMatches of [0,2])test('group save refuses '+groupMatches+' matching controls before any tag mutation',async()=>{
  const {a,calls}=groupFixture({groupMatches});await assert.rejects(a.groupSave());
  assert.ok(!calls.includes('group-tag'));assert.ok(!calls.includes('Add selected tag'));assert.equal(a.responses.length,0);
});
for(const option of ['stale','duplicate','wrongCount','wrongProfile','wrongTarget','negativeTagged'])test('group save refuses '+option+' evidence',async()=>{
  const {a,calls}=groupFixture({[option]:true});await assert.rejects(a.groupSave());assert.ok(!calls.includes('Back to split tree'));
});
test('inspection and group-tag selectors remain bound to current product controls',()=>{
  const root=path.resolve(__dirname,'../..'),read=relative=>fs.readFileSync(path.join(root,relative),'utf8');
  assert.match(read('workspace-app/src/App.jsx'),/role="tab" aria-label="Inspect"[^>]*onClick=\{browseEpochs\}/);
  assert.match(read('workspace-app/src/epoch-browser/ui/EpochViewer.jsx'),/Back to split tree/);
  assert.match(read('workspace-app/src/epoch-browser/ui/EpochBrowserChrome.jsx'),/aria-label="View tree"/);
  assert.match(read('workspace-app/src/tree-browser/ui/ColumnTree.jsx'),/className="tp-group-tag-wrap"/);
  assert.match(read('workspace-app/src/annotations/ui/TreeGroupTags.jsx'),/label='Tag this group'/);
});

async function downloadFixture(t,{wrongOwner=false,wrongURL=false,malformedURL=false,wrongHash=false,wrongCount=false,wrongDataset=false,completion='completed'}={}) {
  const fsp=require('node:fs/promises'),os=require('node:os'),{createHash}=require('node:crypto');
  const a=acceptance(),session=new EventEmitter(),origin='http://127.0.0.1:1234',events=[];
  a.downloads=await fsp.mkdtemp(path.join(os.tmpdir(),'disco-owned-download-test-'));t.after(()=>fsp.rm(a.downloads,{recursive:true,force:true}));
  const main=vm.createContext({global:{},URL,electron:{webContents:{fromDevToolsTargetId:target=>{assert.equal(target,'owned-target');return {id:3};}},
    session:{fromPartition:partition=>{assert.equal(partition,'rieke-desktop');return session;}}}});
  a.app={evaluate:async(fn,arg)=>{main.argument=arg;return vm.runInContext('('+fn.toString()+')(electron,argument)',main);}};
  a.page={url:()=>origin+'/',context:()=>({newCDPSession:async()=>({send:async()=>({targetInfo:{targetId:'owned-target'}}),detach:async()=>{}})})};
  let sequence=0,prevented=0;
  function receipt(format) {
    const uuid='11111111-2222-3333-4444-'+String(++sequence).padStart(12,'0');
    const bytes=Buffer.from('owned export '+format);
    return {format,dataset_uuid:uuid,event_uuid:'aaaaaaaa-bbbb-cccc-dddd-'+String(sequence).padStart(12,'0'),epoch_count:wrongCount?62:63,
      artifact_sha256:wrongHash?'0'.repeat(64):createHash('sha256').update(bytes).digest('hex'),download_url:'/api/exports/'+uuid+'/download',bytes};
  }
  async function download(value) {
    assert.equal(session.listenerCount('will-download'),1,'Destination must be registered before the automatic download');events.push('automatic-download');
    const item=new EventEmitter();let savedPath;
    item.getURL=()=>malformedURL?'not a valid URL':wrongURL?'https://foreign.invalid/file':origin+(wrongDataset?'/api/exports/99999999-8888-7777-6666-555555555555/download':value.download_url);
    item.setSavePath=filename=>{savedPath=filename;events.push('set-owned-destination');};item.getSavePath=()=>savedPath;
    session.emit('will-download',{preventDefault(){prevented++;}},item,{id:wrongOwner?4:3});
    if(savedPath){await fsp.writeFile(savedPath,value.bytes);item.emit('done',{},completion);}
  }
  return {a,receipt,download,events,prevented:()=>prevented};
}
test('first automatic export download is armed before the action and bound to its receipt',async t=>{
  const {a,receipt,download,events,prevented}=await downloadFixture(t);let clicks=0;const saved=receipt('wheeler-sqlite');
  const result=await a.saveDownload(path.join(a.downloads,'recordings.sqlite'),'wheeler-sqlite',async()=>{clicks++;await download(saved);return saved;});
  assert.equal(clicks,1);assert.equal(prevented(),0);assert.deepEqual(events,['automatic-download','set-owned-destination']);
  assert.equal(result.dataset_uuid,saved.dataset_uuid);assert.equal(result.event_uuid,saved.event_uuid);assert.equal(result.sha256,saved.artifact_sha256);assert.equal(result.epoch_count,63);assert.equal(result.automatic_download,true);
});
for(const option of ['wrongOwner','wrongURL','malformedURL','wrongHash','wrongCount','wrongDataset','cancelled'])test('automatic download refuses '+option+' evidence',async t=>{
  const {a,receipt,download,events,prevented}=await downloadFixture(t,option==='cancelled'?{completion:'cancelled'}:{[option]:true});const saved=receipt('wheeler-sqlite');
  await assert.rejects(a.saveDownload(path.join(a.downloads,'recordings.sqlite'),'wheeler-sqlite',async()=>{await download(saved);return saved;}));
  const rejected=['wrongOwner','wrongURL','malformedURL'].includes(option);assert.equal(prevented(),rejected?1:0);
  if(rejected)assert.ok(!events.includes('set-owned-destination'),'Unexpected downloads must be cancelled before any save behavior');
});
for(const status of [201,200])test(`protocol exports require status ${status===201?'201 and one automatic download per format':'201 rather than an unexpected 200'}`,async t=>{
  const {a,receipt,download,events}=await downloadFixture(t);a.protocol='protocol';a.assertActive=()=>{};
  let format,responseMatch,responseResolve,clicks=0,closed=0,policy;
  const dialog={getByRole:(role,{name})=>{
    assert.notEqual(role,'link','Do not issue a second manual download');
    if(role==='radio')return {check:async()=>{format=name.test('Wheeler SQL database')?'wheeler-sqlite':'matlab-mat';}};
    if(role==='combobox')return {selectOption:async value=>{policy=value;}};
    if(role==='textbox')return {fill:async()=>{}};
    return {click:async()=>{
      if(name==='Save & export 63 epochs'){
        clicks++;const saved=receipt(format),posted=a.fixtureJSON.parse(JSON.stringify({format,filters:{},review_policy:policy,query_revision:'query-revision'}));
        const response={url:()=>`http://127.0.0.1:1234/api/protocols/${a.protocol}/exports`,status:()=>status,request:()=>({method:()=> 'POST',postDataJSON:()=>posted}),json:async()=>saved};
        assert.equal(responseMatch(response),true);responseResolve(response);await download(saved);
      }else if(name==='Close protocol export')closed++;else assert.equal(name,'All protocol recordings');
    }};
  }};
  a.page.getByRole=(role,{name})=>{if(role==='dialog'){assert.equal(name,'Export protocol');return dialog;}assert.equal(role,'button');assert.equal(name,'Export');return {first:()=>({click:async()=>{}})};};
  a.page.waitForResponse=(predicate)=>{responseMatch=predicate;return new Promise(resolve=>{responseResolve=resolve;});};
  if(status===201){const result=await a.exports();assert.equal(clicks,2);assert.equal(closed,2);assert.equal(result.all_protocol_epochs,63);assert.equal(Object.keys(result.formats).length,2);assert.equal(events.filter(value=>value==='automatic-download').length,2);}
  else{await assert.rejects(a.exports());assert.equal(clicks,1);assert.equal(closed,0);}
});
test('automatic-download and response checks match current product export source',()=>{
  const root=path.resolve(__dirname,'../..');
  assert.match(fs.readFileSync(path.join(root,'workspace-app/src/App.jsx'),'utf8'),/setResult\(r\);downloadExport\(r\);/);
  assert.match(fs.readFileSync(path.join(root,'python/workspace_api.py'),'utf8'),/return jsonify\(saved\), 201/);
  assert.match(fs.readFileSync(path.join(root,'python/disco/decisions/curation.py'),'utf8'),/"artifact_sha256": artifact_sha256/);
});

function readinessFixture(states,{clock=Date,read}={}) {
  const a=acceptance({clock}),calls=[];a.project='project-id';a.projectPath='/owned/project';
  a.api=async(endpoint,body,options)=>{
    calls.push({endpoint,body,timeout:options.timeout});
    const data=states.shift();if(read)read();
    return {status:'ready',project_uuid:a.project,project_path:a.projectPath,project_data:{error:null,cleanup_error:null,...data}};
  };
  a.poll=async(fn,{timeout})=>{assert.ok(timeout>0&&timeout<=90000);while(states.length)if(await fn())return;throw Error('Bounded workflow observation timed out');};
  return {a,calls};
}
test('project readiness waits only for known transient data states through bounded GET reads',async()=>{
  const {a,calls}=readinessFixture([{status:'not_loaded'},{status:'loading'},{status:'ready'}]);
  await a.projectReady();assert.equal(calls.length,3);
  for(const call of calls){assert.equal(call.endpoint,'/api/health');assert.equal(call.body,undefined);assert.ok(call.timeout>0&&call.timeout<=20000);}
});
for(const data of [{status:'failed'},{status:'unknown'},{},{status:'ready',error:'opening failed'},{status:'loading',cleanup_error:'cleanup failed'}])
  test('project readiness rejects failed, unknown or inconsistent state '+JSON.stringify(data),async()=>{
    const {a,calls}=readinessFixture([data,{status:'ready'}]);await assert.rejects(a.projectReady());assert.equal(calls.length,1);
  });
for(const field of ['project_uuid','project_path','status'])test('project readiness refuses mismatched '+field+' before ownership',async()=>{
  const {a,calls}=readinessFixture([{status:'ready'}]);const read=a.api;
  a.api=async(...args)=>({...await read(...args),[field]:'different'});
  await assert.rejects(a.projectReady());assert.equal(calls.length,1);
});
test('project readiness cannot accept a ready response after its own deadline',async()=>{
  let now=0;class Clock extends Date {static now(){return now;}}
  const {a}=readinessFixture([{status:'ready'}],{clock:Clock,read:()=>{now=90000;}});
  await assert.rejects(a.projectReady(),/Project readiness deadline/);
});
test('transient project readiness exhausts its bound without activating or retrying data',async()=>{
  const {a,calls}=readinessFixture([{status:'not_loaded'},{status:'loading'}]);
  await assert.rejects(a.projectReady(),/Bounded workflow observation timed out/);assert.equal(calls.length,2);
});

test('project health read forwards the smaller remaining budget and rejects invalid read limits',async()=>{
  const a=acceptance(),calls=[];a.assertActive=()=>{};a.budget=cap=>Math.min(cap,1000);
  a.page={evaluate:async(_fn,request)=>{calls.push(request);return {status:'ready'};}};
  await a.api('/api/health',undefined,{timeout:500});assert.equal(calls[0].timeout,500);assert.equal(calls[0].body,undefined);
  for(const timeout of [0,-1,20001,Infinity,NaN,'500'])await assert.rejects(a.api('/api/health',undefined,{timeout}));
  assert.equal(calls.length,1);assert.equal(a.controllerReads.size,0);
});

function quitFixture({fault,transportError=true,exitCode=0,signal=null}={}) {
  const calls=[],project='/owned/project',state='/owned/state';
  const filesystem={
    lstat:async filename=>{calls.push(path.basename(filename)+'-absent');if(fault==='runtime-retained'&&filename.endsWith('native-runtime.json'))return {};throw Object.assign(Error('absent'),{code:'ENOENT'});},
    readFile:async filename=>{
      if(filename.endsWith('native-owner.json')){calls.push('native-clean');return JSON.stringify({project_uuid:'project-id',last_project_path:project,clean_shutdown:fault!=='native-unclean'});}
      assert.ok(filename.endsWith('desktop-services.json'));calls.push('registry-empty');return JSON.stringify({services:[],database_operations:[]});
    }};
  const a=acceptance({filesystem,timer:(fn,ms)=>setTimeout(fn,Math.min(ms,25))}),app=new OwnedApplication({});
  const processHandle=new EventEmitter();processHandle.exitCode=null;a.process=processHandle;app.child=processHandle;
  a.app=app;a.project='project-id';a.projectPath=project;a.userData=state;a.session='owned-session';
  const socket=channel=>({closed:false,close(){if(this.closed)return;this.closed=true;calls.push('disconnect-'+channel);},
    async settleClose(){this.close();return fault!=='socket-unconfirmed';},
    closeEvidence(){return {socket_present:true,ready_state:this.closed?(fault==='socket-unconfirmed'?'CLOSING':'CLOSED'):'OPEN',
      controller_close_requested:this.closed,close_event_observed:this.closed&&fault!=='socket-unconfirmed'};}});
  app.nodeTransport=socket('node');app.rendererTransport=socket('renderer');
  app.evaluate=async()=>{calls.push('fallback');throw Error('Fallback must not run for an available bridge');};
  a.page={evaluate:async()=>{
    calls.push('normal-quit');
    if(transportError){app.observeSocketError('renderer',{controller_close_requested:false});app.transportFailure('renderer','Owned socket transport failed','socket-error');assert.throws(()=>app.assertHealthy(),/observation incomplete/);}
    if(fault==='deferred')return {ready:false,reason:'writer'};
    if(fault==='request-error')throw Error('Request rejected');
    if(fault==='protocol')app.transportFailure('renderer','Owned protocol message rejected','protocol');
    if(exitCode!==null){processHandle.exitCode=exitCode;app.exit={code:exitCode,signal};processHandle.emit('exit',exitCode,signal);}
    return {ready:true};
  }};
  a.owner={beginQuitObservation:async()=>calls.push('quit-observation'),assertExited:async()=>{calls.push('owned-exit');if(fault==='owner-unconfirmed')throw Error('Owned processes remain');return {pid_creation_time_verified:true,actual_child_preferences_verified:true};},snapshot:()=>[]};
  a.verifyAdmission=async retired=>{assert.equal(retired,true);calls.push('admission-retired');if(fault==='admission-unretired')throw Error('Admission remains active');return {runtime_admission_retired:true};};
  const confirm=app.assertQuitHealthy.bind(app);app.assertQuitHealthy=()=>{calls.push('final-observation');confirm();};
  if(fault==='preexisting')app.fail('Earlier observation failure');
  return {a,app,calls};
}
test('Quit transport observations qualify only after complete actual shutdown proof',async()=>{
  const {a,app,calls}=quitFixture();const result=await a.quit();
  assert.ok(calls.indexOf('quit-observation')<calls.indexOf('normal-quit'));
  assert.equal(result.exit_code,0);assert.equal(result.quit_transport_errors.length,1);
  assert.equal(a.receipt.process_sessions[0].launcher.provisional_quit_transport_errors.length,1);
  for(const step of ['owned-exit','admission-retired','native-clean','native-runtime.json-absent','registry-empty'])
    assert.ok(calls.indexOf(step)<calls.indexOf('final-observation'));
  assert.equal(app.quitDelivered,true);assert.equal(a.app,null);assert.ok(!calls.includes('fallback'));
});
for(const mode of ['cancelled','timeout'])test('failed mask success fence still permits exactly one ordinary cleanup Quit: '+mode,async()=>{
  const {a,calls}=quitFixture({transportError:false});a.mask=true;a.deadline=Date.now()+10000;
  a.budget=cap=>Math.min(cap,5);
  a.page=Object.assign(new EventEmitter(),a.page,{setDefaultTimeout:()=>{}});a.observePage(a.page);
  const req={url:()=> 'http://127.0.0.1:1234/api/epochs/owned/trace',method:()=> 'GET',resourceType:()=> 'fetch',failure:()=>({errorText:'net::ERR_ABORTED'})};
  a.page.emit('request',req);if(mode==='cancelled')a.page.emit('requestfailed',req);
  const error=await a.successfulQuit().then(()=>null,error=>error);assert.ok(error);
  assert.equal(calls.filter(value=>value==='normal-quit').length,0);
  a.write=async()=>{};a.captureFailureDiagnostics=async()=>({status:'unavailable'});a.owner.stopObservation=async()=>{};
  await a.finishFailure(error);
  assert.equal(calls.filter(value=>value==='normal-quit').length,1);assert.equal(a.receipt.status,'failed');
  assert.equal(a.receipt.failure_cleanup.status,'passed');assert.ok(a.receipt.failures.some(row=>row.kind==='mask-request-observation'));
});
test('failure cleanup preserves the first failed disconnect when the next observation closes late',async()=>{
  const {a,app,calls}=quitFixture({fault:'socket-unconfirmed',transportError:false}),writes=[];
  a.captureFailureDiagnostics=async()=>({status:'unavailable'});
  a.write=async()=>writes.push(JSON.parse(JSON.stringify(a.receipt)));
  a.owner.stopObservation=async()=>{};
  for(const transport of [app.nodeTransport,app.rendererTransport]) {
    const settle=transport.settleClose.bind(transport);let attempts=0;
    transport.settleClose=async()=>{
      attempts++;await settle();
      if(attempts===1)return false;
      transport.closeEvidence=()=>({socket_present:true,ready_state:'CLOSED',controller_close_requested:true,close_event_observed:true});
      return true;
    };
  }
  await a.finishFailure(Error('original workflow failure'));
  const receipt=writes.at(-1),first=receipt.launcher_failure.first_instrumentation_disconnect;
  assert.equal(receipt.status,'failed');assert.equal(receipt.failure_cleanup.status,'failed');
  assert.equal(receipt.process_sessions,undefined);assert.equal(calls.filter(x=>x==='normal-quit').length,1);
  assert.equal(first.instrumentation_sockets_closed,false);
  for(const channel of ['node','renderer']) {
    assert.equal(first.channels[channel].settled_closed,false);
    assert.equal(first.channels[channel].ready_state,'CLOSING');
    assert.equal(first.channels[channel].close_event_observed,false);
    assert.equal(receipt.instrumentation_cleanup.channels[channel].settled_closed,true);
    assert.equal(receipt.instrumentation_cleanup.channels[channel].ready_state,'CLOSED');
  }
  assert.equal(receipt.instrumentation_cleanup.instrumentation_sockets_closed,true);
  assert.deepEqual(app.evidence().first_instrumentation_disconnect,first);
  first.channels.node.settled_closed=true;
  assert.equal(app.evidence().first_instrumentation_disconnect.channels.node.settled_closed,false,'Receipt consumers cannot rewrite the retained first snapshot');
});
for(const fault of ['preexisting','protocol','owner-unconfirmed','admission-unretired','native-unclean','runtime-retained','socket-unconfirmed'])
  test('Quit retains failure for '+fault+' despite a transport error and root exit',async()=>{
    const {a,app}=quitFixture({fault});await assert.rejects(a.quit());
    assert.equal(a.app,app);assert.equal(a.receipt.process_sessions,undefined);
    assert.equal(app.evidence().provisional_quit_transport_errors.length,1);
  });
for(const fault of ['deferred','request-error'])test('undelivered '+fault+' Quit cannot be bypassed or retried by cleanup',async()=>{
  const {a,app,calls}=quitFixture({fault});await assert.rejects(a.quit());
  await assert.rejects(a.quit(),/delivery unconfirmed; no mutation retry/);
  assert.equal(calls.filter(x=>x==='normal-quit').length,1);assert.ok(!calls.includes('fallback'));
  assert.equal(app.quitDelivered,false);assert.equal(app.nodeTransport.closed,false);assert.equal(app.rendererTransport.closed,false);
  assert.equal(a.receipt.process_sessions,undefined);
});
for(const [exitCode,signal] of [[null,null],[1,null],[0,'SIGTERM']])test('Quit requires confirmed successful un-signalled exit '+JSON.stringify([exitCode,signal]),async()=>{
  const {a}=quitFixture({exitCode,signal});await assert.rejects(a.quit());assert.equal(a.receipt.process_sessions,undefined);
});

function authorFixture({selected='',confirmation='default-author',missingDefault=false,visible=false}={}) {
  const a=acceptance(),calls=[];a.assertActive=()=>{};let chosen=false,shown=visible;
  a.api=async(endpoint,body)=>{
    assert.equal(endpoint,'/api/annotation-profiles');assert.equal(body,undefined,'Controller may only read author choices');calls.push('read-profiles');
    return {attribution:'local_profile_not_authentication',default_profile_uuid:'default-author',selected_profile_uuid:chosen?confirmation:selected,
      profiles:missingDefault?[]:[{profile_uuid:'another-author',display_name:'Other Author'},{profile_uuid:'default-author',display_name:'Existing Author'}]};
  };
  const dialog={isVisible:async()=>shown,waitFor:async({state,timeout})=>{
    if(state==='visible'){assert.ok(timeout>0&&timeout<=20000);calls.push('wait-dialog');shown=true;}
    else{assert.equal(state,'hidden');assert.ok(chosen);calls.push('dialog-hidden');shown=false;}
  },getByRole:(role,{name,exact})=>{assert.equal(role,'button');assert.equal(name,'Existing Author');assert.equal(exact,true);
    return {click:async()=>{assert.ok(shown,'Choose only through the visible modal');calls.push('choose-default');chosen=true;}};}};
  a.page={getByRole:(role,{name,exact})=>{assert.equal(role,'dialog','No background trigger, create-profile control or preference bypass');assert.equal(name,'Tag author');assert.equal(exact,true);return dialog;}};
  return {a,calls};
}
for(const visible of [false,true])test('first-run author selection waits for the actual '+(visible?'open':'opening')+' modal and confirms the existing default',async()=>{
  const {a,calls}=authorFixture({visible});await a.selectAuthor();assert.equal(a.profile,'default-author');
  assert.deepEqual(calls,['read-profiles','wait-dialog','choose-default','dialog-hidden','read-profiles']);
});
test('author selection refuses missing defaults and mismatched persisted choice',async()=>{
  const missing=authorFixture({missingDefault:true});await assert.rejects(missing.a.selectAuthor());assert.deepEqual(missing.calls,['read-profiles']);
  const mismatch=authorFixture({confirmation:'another-author',visible:true});await assert.rejects(mismatch.a.selectAuthor());assert.equal(mismatch.a.profile,undefined);
});
test('an already selected default author needs no new UI or preference mutation',async()=>{
  const {a,calls}=authorFixture({selected:'default-author'});await a.selectAuthor();assert.equal(a.profile,'default-author');assert.deepEqual(calls,['read-profiles','read-profiles']);
});

// Inert first-launch failure. Only cached Playwright accessors are available.
// No launcher, listener, real clock deadline or filesystem service is needed.
async function failedBindingFixture(fault='none'){
  const userData='/owned/home/state',bundle='/owned/home/runtime/Disco.app';
  const executable=bundle+'/Contents/Resources/runtime/python/bin/python3.11';
  const source='bb69c7ecc26a7db78d6192bedef2009fa41c051d';
  const service={session_id:'00112233-4455-4677-8899-aabbccddeeff',pid:47,port:8123,application_version:'0.2.17',
    executable,entry:bundle+'/Contents/Resources/runtime/application/python/workspace_desktop.py',source_commit:source};
  const calls=[],target='http://127.0.0.1:8123/',home='/owned/home',preferences=home+'/.rieke-os';
  const rows=[
    {pid:46,ppid:process.pid,created:101,executable:bundle+'/Contents/MacOS/Disco',isolation:{HOME:home,RIEKE_PREFERENCES_DIR:preferences}},
    {pid:47,ppid:46,created:102,executable,isolation:{HOME:home,RIEKE_PREFERENCES_DIR:null},listeners:[],ports:[]},
  ];
  let reads=0,probes=0,finish;
  const filesystem={
    lstat:async()=>({isFile:()=>true}),realpath:async file=>file,
    readFile:async (file,options)=>{
      assert.equal(file,userData+'/desktop-service.json');reads++;
      if(reads>1){
        if(fault==='late')return new Promise(resolve=>{finish=()=>{assert.ok(options.signal.aborted);resolve(JSON.stringify(service));};});
        if(fault==='read-error')throw Error('secret descriptor');
        if(fault==='changed')return JSON.stringify({...service,session_id:'other'});
        if(fault==='birth')rows[1].created++;
      }
      return JSON.stringify(service);
    }};
  const a=acceptance({filesystem});
  const page=url=>({mainFrame:()=>({url:()=>url})});
  const browser={isConnected:()=>fault!=='disconnected',contexts:()=>{
    calls.push('frame');probes++;
    if(fault==='transport')throw Error('secret transport detail');
    const shell=page('file:///owned/recovery.html');
    if(fault==='subframe')shell.frames=()=>[page(target)];
    if(fault==='interrupt-during')a.receipt.failures.push({kind:'controller-interrupt'});
    const urls=({
      duplicate:[target,target],foreign:['http://127.0.0.1:9111/'],query:[target+'?key=private'],
      subframe:[],timeout:[],mixed:[target,'https://example.invalid/'],
    })[fault]||((fault==='none'||fault==='interrupt-during')&&probes===1?[]:[target]);
    return [{pages:()=>[shell]},{pages:()=>urls.map(page)}];
  }};
  const owner={databaseIdentity:{},observationSession:'work-1',rootPid:46,rootCreated:101,observationPhase:'work',snapshot:()=>rows,
    capture:async()=>{calls.push('capture');throw Error('terminal capture failure');},stopObservation:async()=>calls.push('stop')};
  const child={pid:46,exitCode:null,signalCode:null};
  const app={owner,browser,child,inspector:{},rootCreated:101,attached:true,assertHealthy:()=>{}};
  const gate={version:5,candidate_commit:source,bundle_inventory_sha256:'216c1b01f2d79ed7adec7642cbf7979707ca3c67c6eb4918948b50e3273a5a4d',
    valid_until:new Date(Date.now()+60000).toISOString()};
  Object.assign(a,{owner,app,gate,home,bundle,userData,preferences,process:child,runtimeStore:{},boundary:{},
    deadline:Date.now()+60000,manifest:{source_commit:source,application_version:'0.2.17'}});
  a.receipt.checks.find(row=>row.name==='launch').status='failed';
  a.write=async()=>{};
  a.quit=async()=>{calls.push('quit');assert.equal(a.page,null);a.app=null;return {exit_code:0};};
  if(fault==='absent')rows.pop();
  if(fault==='wrong-image')rows[1].executable+='.foreign';
  if(fault==='parent')rows[1].ppid++;
  if(fault==='root-parent')rows[0].ppid++;
  if(fault==='missing-home')rows[1].isolation.HOME=null;
  if(fault==='prefs')rows[0].isolation.RIEKE_PREFERENCES_DIR='/foreign';
  if(fault==='no-policy')owner.databaseIdentity=null;
  if(fault==='other-gate')gate.version=3;
  if(fault==='no-store')a.runtimeStore=null;
  if(fault==='other-bundle')gate.bundle_inventory_sha256='0'.repeat(64);
  if(fault==='other-selector'){a.boundary=null;a.mask=true;}
  if(fault==='reopen')a.firstSession='prior';
  await assert.rejects(a.bindLaunchSession(),/terminal capture failure/);
  if(fault==='interrupt')a.receipt.failures.push({kind:'controller-interrupt'});
  if(fault==='detached')app.attached=false;
  if(fault==='main-detached')app.inspector=null;
  if(fault==='changed-observer')owner.observationSession='work-2';
  if(fault==='root-birth')owner.rootCreated++;
  if(fault==='browser-change')app.browser={...browser};
  if(fault==='attached-session')a.session='other';
  if(fault==='quit')a.quitRequested=true;
  if(fault==='expired')a.deadline=0;
  if(fault==='exited')child.exitCode=0;
  if(fault==='project')a.receipt.checks.find(row=>row.name==='project').status='running';
  if(fault==='launch')a.receipt.checks.find(row=>row.name==='launch').status='passed';
  if(['late','subframe','timeout'].includes(fault)){
    const run=a.captureFailureDiagnostics.bind(a);
    a.captureFailureDiagnostics=()=>run({timeout:25});
  }
  await a.finishFailure(Error('terminal capture failure'));
  assert.equal(a.receipt.status,'failed');assert.ok(a.receipt.failures.some(x=>x.message==='terminal capture failure'));
  assert.equal(a.receipt.failure_diagnostics.status,'unavailable');
  assert.equal(a.receipt.failure_diagnostics.reason,'No bound owned page');
  assert.equal(a.receipt.boundary_service_bindings,undefined);
  assert.ok(!JSON.stringify(a.receipt).match(/secret|127\.0\.0\.1|key=private/));
  assert.deepEqual(calls.filter(x=>x!=='frame'),['capture','quit','stop']);
  assert.deepEqual(calls.slice(-2),['quit','stop']);
  return {a,calls,finish};
}
test('failed first binding watches only cached launcher frames before the one ordinary Quit',async()=>{
  const {a,calls}=await failedBindingFixture();
  assert.equal(a.receipt.failed_launch_timing,'launcher-frame');
  assert.deepEqual(calls,['capture','frame','frame','quit','stop']);
});
for(const fault of ['changed','birth','read-error','absent','wrong-image','parent','root-parent','missing-home','prefs',
  'no-policy','other-gate','no-store','other-bundle','other-selector','reopen','interrupt','detached','disconnected',
  'root-birth','main-detached','changed-observer','browser-change','attached-session','quit','expired','exited','project','launch'])
  test('failed launch skips passive frame inspection on '+fault,async()=>{
    const {a,calls}=await failedBindingFixture(fault);
    assert.equal(calls.includes('frame'),false);
    assert.notEqual(a.receipt.failed_launch_timing,'launcher-frame');
  });
for(const fault of ['transport','interrupt-during','duplicate','foreign','query','mixed','subframe','timeout'])
  test('failed launch cannot use an ambiguous or unavailable timing hint: '+fault,async()=>{
    const {a,calls}=await failedBindingFixture(fault);
    assert.equal(calls.filter(x=>x==='frame').length,1);
    assert.equal(a.receipt.failed_launch_timing,['transport','interrupt-during'].includes(fault)?'skipped':
      ['subframe','timeout'].includes(fault)?'expired':'ambiguous');
  });
test('stalled failed-launch descriptor cannot trigger frame access after Quit',async()=>{
  const {a,calls,finish}=await failedBindingFixture('late');
  assert.equal(a.receipt.failed_launch_timing,'expired');finish();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,['capture','quit','stop']);
});


async function baselineTraceFixture(mode,mask=false) {
  let now=0;
  const a=acceptance({clock:class extends Date {static now(){return now;}}}),page=observedPage(),origin='http://127.0.0.1:5000',actions=[];
  const epoch={uuid:'epoch',ordinal:62,stream_uuid:'stream'};
  Object.assign(a,{protocol:'p:1',project:'project',projectPath:'/project',firstSession:'first',session:'first',
    oracle:{epochs:[epoch]},fixtureReceipt:{h5_sha256:'source'},app:{firstWindow:async()=>page,verifyRendererSecurity:async()=>{}}});
  a.bindLaunchSession=async()=>{assert.equal(page.listenerCount('request'),0);a.session=mode==='old'?'first':'second';};
  const base=origin+'/?opaque=private',protocol=base+'#/protocol/p%3A1';
  let current=protocol,root={},disposed=false;
  page.url=()=>current;page.isClosed=()=>false;page.mainFrame=()=>page;
  const history=url=>{current=url;page.emit('framenavigated',page);};
  const button=name=>({click:async()=>{
    actions.push([name,now]);
    if(name==='Project overview'){
      if(mode==='foreign')history(base+'#/activity');
      if(mode==='document')page.emit('request',{url:()=>current,method:()=>'GET',isNavigationRequest:()=>true});
      if(mode==='reload')root={};
      if(mode!=='wrong')history(base+'#/overview');
    }
    if(name==='protocol')history(mode==='query-change'?origin+'/#/protocol/p%3A1':protocol);
  },waitFor:async()=>{}});
  page.getByRole=(_role,{name})=>button(name);
  page.locator=selector=>selector===':root'?{
    elementHandle:async()=>Object.assign(root,{dispose:async()=>{disposed=true;}}),
    evaluate:async(fn,prior,{timeout})=>{
      assert.ok(timeout>0&&timeout<=5000);
      if(mode==='unavailable'&&actions.length)throw Error('private URL');
      return fn(root,prior);
    }
  }:{first:()=>button('protocol')};
  if(mask){
    Object.assign(a,{mask:true,gate:{version:3},maskObservationLabel:'mask-reopen',assertActive:()=>{}});
    await a.bindLaunchSession();
  }
  await a.bindRenderer(undefined,!mask);
  await a.bindReopenDocument();
  const request={method:()=>'GET',isNavigationRequest:()=>false,url:()=>(mode==='origin'?origin+'1':origin)+
    '/api/epochs/epoch/trace?stream_uuid=stream&start=0&count='+(mode==='query'?255:256)};
  const value={epoch_uuid:'epoch',stream_uuid:'stream',source_sha256:'source',start:0,count:256,total_samples:256,sample_rate:10000,
    units:'pA',decimated:false,values:Array.from({length:256},(_,i)=>epoch.ordinal+i/256)};
  if(mode==='samples')value.values[255]++;
  if(mode==='total')value.total_samples++;
  if(mode==='source')value.source_sha256='other';
  if(mode==='stream')value.stream_uuid='other';
  let finish;
  const response={request:()=>request,status:()=>mode==='status'?500:200,
    json:()=>new Promise((resolve,reject)=>{finish=()=>mode==='body'?reject(Error('No data found for resource')):resolve(a.fixtureJSON.parse(JSON.stringify(value)));})};
  response.body=async()=>Buffer.from(JSON.stringify(await response.json()));
  a.poll=async(fn,{timeout})=>{
    assert.equal(timeout,5000);
    for(let i=0;i<=25;i++,now+=200){
      if(now===200&&mode!=='cache'){
        page.emit('request',request);
        if(mode==='pending-navigation'){
          history(current);page.emit('requestfailed',request);
        }
        page.emit('response',response);
        if(mode==='pending-navigation'){finish();page.emit('requestfinished',request);}
        if(mode==='duplicate')page.emit('response',response);
      }
      if(now===400&&finish&&mode!=='no-body'&&mode!=='late-body'){finish();await new Promise(setImmediate);}
      if(now===600&&finish&&mode!=='no-terminal'){
        if(mode==='late-tree'){
          const tree={...request,url:()=>origin+'/api/tree-pages'};
          page.emit('request',tree);
          page.emit('response',{request:()=>tree,status:()=>200,body:async()=>Buffer.from('{}')});
        }
        page.emit(mode==='failed'?'requestfailed':'requestfinished',request);
        if(mode==='page')a.page=observedPage();
        if(mode==='navigation'){root={};history(current);}
        if(mode==='project')a.project='other';
        if(mode==='session')a.session='other';
      }
      if(now===800&&mode==='late-body'){finish();await new Promise(setImmediate);}
      if(await fn())return true;
    }
    throw Error('unsettled');
  };
  return {a,actions,disposed:()=>disposed,advance:ms=>{now+=ms;}};
}
for(const mode of ['cache','delayed','late-body'])test('baseline v2 guards reopened transitions '+mode,async()=>{
  const {a,actions}=await baselineTraceFixture(mode);
  await a.openInspection();
  const start={cache:400,delayed:1000,'late-body':1200}[mode];
  assert.deepEqual(actions,[['Project overview',start],['protocol',start+400],['Inspect',start+800],['Split tree',start+1200]]);
  assert.deepEqual(Array.from(a.receipt.reopen_trace_fences,row=>row.action),['overview','protocol','inspect','split-tree']);
});
test('baseline v2 binds the second session before trace initiation',async()=>assert.rejects(baselineTraceFixture('old')));
for(const mode of ['samples','total','stream','source','origin','query','page','navigation','session','project','body','no-body','no-terminal','failed','status','duplicate'])
  test('baseline v2 refuses reopened trace '+mode+' before clicking',async()=>{
    const {a,actions}=await baselineTraceFixture(mode);
    await assert.rejects(a.openInspection());assert.deepEqual(actions,[]);
  });

for(const [mode,reason] of [['document','document navigation requested'],['reload','document replaced'],
  ['foreign','unexpected history route'],['query-change','unexpected history route'],
  ['wrong','destination differs from action'],['unavailable','document identity unavailable']])
  test('reopened document refuses '+mode+' after overview without exposing addresses',async()=>{
    const {a,actions,disposed}=await baselineTraceFixture(mode);
    a.reopenProject=a.verifyTags=async()=>{};a.api=async()=>({exports:[{},{}]});
    await assert.rejects(a.reopen(),error=>error.message==='Reopened '+reason);
    assert.equal(actions.length,mode==='query-change'?2:1);
    assert.ok(disposed());
  });

for(const mode of ['cache','delayed','late-body'])test('mask v3 retains lifecycle through reopened trace transitions '+mode,async()=>{
  const {a,actions}=await baselineTraceFixture(mode,true);
  await a.openInspection();
  assert.equal(actions[0][1],{cache:400,delayed:1000,'late-body':1200}[mode]);
  for(const label of ['before-mask-focus','before-mask-previous-page','before-mask-leaf-click','mask-focus-ready'])
    await a.maskFocusFence(label);
  const labels=['before-mask-reopen-overview','before-mask-reopen-protocol','before-mask-reopen-inspect',
    'before-mask-reopen-split-tree','before-mask-focus','before-mask-previous-page','before-mask-leaf-click','mask-focus-ready'];
  assert.deepEqual(Array.from(a.receipt.mask_observation_fences,f=>f.label),labels);
  assert.equal(a.receipt.reopen_trace_fences.length,labels.length);
  if(mode!=='cache'){
    const state=a.maskRequestStates.get(1);
    assert.ok(a.maskReadComplete(state)&&state.row.trace_verified);
    assert.equal(state.row.action_label,labels[0]);assert.equal(state.row.action_sequence,1);
    assert.equal(a.observationOrder,4);
  }
});
for(const mode of ['samples','source','query','status','session','page','no-terminal','no-body','failed','late-tree','pending-navigation'])
  test('mask v3 retains reopened refusal before navigation '+mode,async()=>{
    const {a,actions}=await baselineTraceFixture(mode,true);
    await assert.rejects(a.openInspection());assert.deepEqual(actions,[]);
    if(mode==='pending-navigation'){
      await Promise.all(a.pending);
      assert.deepEqual(Array.from(a.receipt.failures,f=>f.stage),['navigation-with-pending-read','request-failed']);
      assert.ok(a.receipt.failures.every(f=>f.kind==='mask-request-observation'));
      await assert.rejects(a.awaitObservedReads('late'));
    }
  });
test('mask reopen completion and quiet share the same time budget',async()=>{
  const {a,actions,advance}=await baselineTraceFixture('cache',true);
  a.awaitObservedReads=async()=>advance(5000);
  await assert.rejects(a.openInspection(),/Reopened trace deadline/);assert.deepEqual(actions,[]);
});
for(const [version,mask,firstSession] of [[1,false,'first'],[2,false,undefined],[3,true,undefined],[5,false,'first']])
  test('mask trace settlement stays off outside version 3 reopen '+version,async()=>{
    const a=acceptance(),page=observedPage();
    Object.assign(a,{gate:{version},mask,firstSession,session:'second',
      app:{firstWindow:async()=>page,verifyRendererSecurity:async()=>{}}});
    await a.bindRenderer();
    assert.equal(a.reopenTraces,undefined);assert.equal(a.receipt.reopen_trace_fences,undefined);
  });

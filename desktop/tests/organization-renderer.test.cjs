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
function acceptance() {
  const filename=path.resolve(__dirname,'../e2e/organization-acceptance.e2e.cjs'),moduleObject={exports:{}};
  new vm.Script(fs.readFileSync(filename,'utf8')+'\nmodule.exports.TestAcceptance=Acceptance;',{filename}).runInNewContext({
    require:createRequire(filename),module:moduleObject,__dirname:path.dirname(filename),process,Buffer,URL,setTimeout,clearTimeout});
  const value=new moduleObject.exports.TestAcceptance({});value.budget=cap=>cap;
  return value;
}
function observedPage() {const page=new EventEmitter();page.setDefaultTimeout=()=>{};return page;}
test('rebinding observes replacement pages exactly once and preserves trace session evidence',async()=>{
  const a=acceptance(),launcher=observedPage(),project=observedPage(),replacement=observedPage(),pages=[launcher,project,project,replacement];
  a.session='owned-session';a.app={firstWindow:async()=>pages.shift(),verifyRendererSecurity:async()=>{}};
  for(let i=0;i<4;i++)await a.bindRenderer(i?'Current':undefined);
  assert.equal(a.page,replacement);assert.equal(project.listenerCount('response'),1);
  project.emit('pageerror',Error('project error'));replacement.emit('crash');
  replacement.emit('request',{url:()=> 'http://127.0.0.1:1234/api/annotation-profiles',method:()=> 'POST'});
  replacement.emit('response',{url:()=> 'http://127.0.0.1:1234/api/epochs/owned/trace',status:()=>200,json:async()=>({samples:[1]})});
  await Promise.all(a.pending);
  assert.deepEqual(Array.from(a.receipt.failures,row=>row.kind),['pageerror','renderer-crash','forbidden-profile-create']);
  assert.equal(a.responses.length,1);assert.equal(a.responses[0].session_id,'owned-session');assert.equal(a.responses[0].controller_read,false);
});
for(const restored of [false,true])test(`cold reopen follows ${restored?'restored project':'visible launcher Open action'} before project rebind`,async()=>{
  const a=acceptance(),calls=[],page=observedPage();a.projectName='Owned';a.projectPath='/owned/project';a.project='project-id';a.profile='profile-id';a.firstSession='first';
  let hidden=true;
  page.getByRole=(role,{name})=>({isVisible:async()=>name==='Show sidebar'?hidden:role==='heading'?!restored:restored,
    click:async()=>{if(name==='Show sidebar'){hidden=false;calls.push('show-sidebar');return;}assert.equal(name,'Open Owned, /owned/project');calls.push('open');},
    waitFor:async()=>{assert.equal(hidden,false);calls.push('overview');}});
  page.locator=()=>({count:async()=>1});a.page=page;a.app={firstWindow:async({projectName})=>{calls.push(projectName||'visible');return page;},verifyRendererSecurity:async()=>{}};
  a.launch=async()=>{a.session='second';};a.poll=async fn=>assert.equal(await fn(),true);
  a.api=async endpoint=>endpoint==='/api/projects'?{current_project_uuid:'project-id'}:endpoint==='/api/annotation-profiles'?{selected_profile_uuid:'profile-id'}:{exports:[{},{}]};
  a.verifyTags=async()=>{};a.openInspection=async()=>{};a.trace=async()=>{};a.projectOwnership=async()=>{calls.push('ownership');};a.oracle={selection_ids:['a','b']};
  await a.reopen();assert.deepEqual(calls,restored?['visible','Owned','ownership','show-sidebar','overview','ownership']:['visible','open','Owned','ownership','show-sidebar','overview','ownership']);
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

for(const failure of ['none','navigation','missing-uuid','ownership'])test(`project creation proves ownership before sidebar/navigation (${failure})`,async()=>{
  const a=acceptance(),calls=[];a.projectName='Owned';a.projectPath='/owned/project';a.projects='/owned';a.session='session';a.assertActive=()=>{};
  const form={getByRole:()=>({first:()=>({fill:async()=>{}}),click:async()=>{}}),locator:()=>({inputValue:async()=>a.projectPath})};
  const picker={getByRole:()=>({check:async()=>{},fill:async()=>{},click:async()=>{}})};
  a.page={locator:()=>form,getByRole:(role,{name})=>{
    if(role==='dialog')return picker;
    if(name==='Show sidebar')return {isVisible:async()=>true,click:async()=>{calls.push('show-sidebar');}};
    if(name==='Project overview')return {waitFor:async()=>{calls.push('overview');if(failure==='navigation')throw Error('navigation unavailable');}};
    return {click:async()=>{}};
  }};
  a.app={evaluate:async()=>{}};a.bindRenderer=async()=>{calls.push('bound');};
  a.api=async endpoint=>{assert.equal(endpoint,'/api/projects');calls.push('authenticated-project');return {current_project_uuid:failure==='missing-uuid'?null:'project-id'};};
  a.projectOwnership=async()=>{assert.equal(a.project,'project-id');calls.push('ownership');if(failure==='ownership')throw Error('ownership unavailable');};
  a.selectAuthor=async()=>{calls.push('author');};
  if(failure==='none')await a.createProject();else await assert.rejects(a.createProject());
  const expected=['bound','authenticated-project'];
  if(failure!=='missing-uuid')expected.push('ownership');
  if(['none','navigation'].includes(failure))expected.push('show-sidebar','overview');
  if(failure==='none')expected.push('author');
  assert.deepEqual(calls,expected);
});

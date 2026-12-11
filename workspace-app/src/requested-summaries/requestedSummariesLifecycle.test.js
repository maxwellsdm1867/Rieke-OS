import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import TestRenderer,{act} from 'react-test-renderer';
import {createServer} from '../test-support/isolatedVite.js';
import {fileURLToPath} from 'node:url';
const generation={metadata:'M',source:'S',annotation:'A',publication:'P'};
const definitions=[{id:'date',label:'Date',category:'Recording',types:['string'],operators:['eq'],path:'date'},...Array.from({length:151},(_,i)=>({id:`parameters/field${i}`,label:`Field ${i}`,category:'Parameters',path:`parameters.field${i}`,types:['number'],operators:['eq','gt']}))];
const registry={fields:definitions,tree_fields:definitions,generation,summary_available:false};
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
async function harness({explorerShell=false}={}){
 const requests=[],memory=new Map(),old={fetch:globalThis.fetch,window:globalThis.window,document:globalThis.document,localStorage:globalThis.localStorage};
 globalThis.localStorage={getItem:key=>memory.get(key)||null,setItem:(key,value)=>memory.set(key,value)};
 globalThis.window={innerWidth:1200,innerHeight:800,addEventListener(){},removeEventListener(){}};
 globalThis.document={body:{nodeType:1},addEventListener(){},removeEventListener(){},getElementById:()=>null};
 let respond=(path,options)=>{
  if(path==='/explore/field-registry')return registry;
  if(path==='/explore/predicate-fields'||path.includes('/tree-fields'))return {fields:definitions,total:7};
  if(path==='/explore/summaries')return {status:'pending',request_id:`job-${requests.length}`,generation};
  if(path.endsWith('/cancel'))return {status:'cancelled',generation};
  return {status:'pending',request_id:path.split('/').at(-1),generation};
 };
 globalThis.fetch=async(url,options)=>{const path=url.replace(/^\/api/,'');requests.push({path,options,body:options.body?JSON.parse(options.body):undefined});const response=await respond(path,options);return new Response(JSON.stringify(response?.data??response),{status:response?.httpStatus??200});};
 const server=await createServer({root:fileURLToPath(new URL('../..',import.meta.url)),configFile:false,server:{middlewareMode:true,hmr:false,ws:false},optimizeDeps:{noDiscovery:true,entries:[]},appType:'custom',logLevel:'silent',esbuild:{jsx:'automatic'},plugins:[{name:'summary-test-portals',enforce:'pre',resolveId(id,importer){if(explorerShell&&id==='../../epoch-browser/ui/MatchingEpochs.jsx'&&importer?.endsWith('/metadata-explorer/ui/MetadataExplorer.jsx'))return '\0summary-explorer-viewer';if(['../project-preferences/useProjectPreference.js','../../project-preferences/useProjectPreference.js'].includes(id)&&(importer?.endsWith('/typed-query/ui/PredicateDialog.jsx')||explorerShell&&importer?.endsWith('/metadata-explorer/ui/MetadataExplorer.jsx')))return '\0summary-project-preference';if(id==='virtual:summary-portals')return '\0summary-portals';},transform(source,id){if(id.endsWith('/TreeBuilder.jsx')||id.endsWith('/PredicateValueInput.jsx'))return source.replace("from 'react-dom'","from 'virtual:summary-portals'");},load(id){if(id==='\0summary-explorer-viewer')return 'import React from "react";export default props=>React.createElement("explorer-viewer",props);';if(id==='\0summary-project-preference')return 'export const useProjectPreference=(project,field)=>({value:field==="recent_searches"?[]:{},update:async()=>{}});';if(id==='\0summary-portals')return 'export const createPortal=children=>children;';}}]});
 const {default:TreeBuilder}=await server.ssrLoadModule('/src/typed-query/ui/TreeBuilder.jsx');
 const {useRequestedSummaries}=await server.ssrLoadModule('/src/requested-summaries/useRequestedSummaries.js');
 const {useFieldRegistry}=await server.ssrLoadModule('/src/summary-jobs/useFieldRegistry.js');
 const {default:PredicateDialog}=await server.ssrLoadModule('/src/typed-query/ui/PredicateDialog.jsx');
 // Compile the explorer/App source too; the mounted tree exercises the shared builder.
 const {default:MetadataExplorer}=await server.ssrLoadModule('/src/metadata-explorer/ui/MetadataExplorer.jsx');
 await server.ssrLoadModule('/src/App.jsx');
 let root,probe,focusedControl;
 function Probe({kind,request,revision,enabled=true,fallbackPath='/explore/predicate-fields'}){
  const summary=useRequestedSummaries(request||{predicate:{all:[]},summary_fields:['date']},{enabled:kind==='summary'&&enabled});
  const fields=useFieldRegistry(revision,fallbackPath);
  probe={summary,fields};return React.createElement('probe',{status:summary.status});
 }
 const h={requests,memory,TreeBuilder,PredicateDialog,MetadataExplorer,Probe,set respond(value){respond=value;},get probe(){return probe;},get focusedControl(){return focusedControl;},get root(){return root.root;},async render(Component,props){await act(async()=>{const element=React.createElement(Component,props);if(root)root.update(element);else root=TestRenderer.create(element,{createNodeMock:node=>({children:[],showModal(){},close(){},focus(){focusedControl=node.props['aria-label'];},closest:()=>null,getBoundingClientRect:()=>({left:50,top:100,bottom:120,width:300}),contains:()=>false})});});},async act(callback){await act(callback);},async settle(ms=0){await act(async()=>{if(ms)await new Promise(resolve=>setTimeout(resolve,ms));for(let i=0;i<12;i++)await Promise.resolve();});},async close(){await act(()=>root?.unmount());await server.close();Object.assign(globalThis,old);},button(label){return root.root.findAllByType('button').find(node=>node.children.some(child=>typeof child==='string'&&child.includes(label)));},text(){return JSON.stringify(root.toJSON());}};
 return h;
}

test('mounted summary hook fences rapid A/B/A navigation, late ready responses and cancellation while preserving typed data',async()=>{
 const h=await harness(),pending=[];
 try{
  h.respond=(path)=>{if(path==='/explore/field-registry')return registry;if(path.endsWith('/cancel'))return {status:'cancelled',generation};const work=deferred();pending.push(work);return work.promise;};
  const request={predicate:{all:[]},summary_fields:['parameters/field150'],generation};
  await h.render(h.Probe,{kind:'summary',request});await h.render(h.Probe,{kind:'summary',request:{...request,scope:{cell_uuid:'B'}}});await h.render(h.Probe,{kind:'summary',request});
  const result={matched_count:2,summaries:{'parameters/field150':{values:[{value:null,type:'null',count:1},{value:'2',type:'string',count:1}],missing_count:0,present_count:2,values_truncated:false}}};
  await h.act(()=>pending[2].resolve({status:'ready',request_id:'new-A',generation,result}));assert.equal(h.probe.summary.status,'ready');assert.deepEqual(h.probe.summary.result,result);
  await h.act(()=>{pending[0].resolve({status:'pending',request_id:'old-A',generation});pending[1].resolve({status:'ready',request_id:'old-B',generation,result:{matched_count:999,summaries:{}}});});await h.settle();
  assert.deepEqual(h.probe.summary.result,result);assert.ok(h.requests.some(item=>item.path==='/explore/summaries/old-A/cancel'));
  await h.render(h.Probe,{kind:'summary',request:{...request,scope:{cell_uuid:'C'}}});await h.act(()=>h.probe.summary.cancel());await h.act(()=>pending[3].resolve({status:'pending',request_id:'late-C',generation}));await h.settle();
  assert.equal(h.probe.summary.status,'cancelled');assert.equal(h.probe.summary.result,null);assert.ok(h.requests.some(item=>item.path==='/explore/summaries/late-C/cancel'));
 }finally{await h.close();}
});
test('mounted registry falls back only when new route is absent; service failures remain visible',async()=>{
 const h=await harness();
 try{
  h.respond=path=>path==='/explore/field-registry'?{httpStatus:404,data:{error:'Not found'}}:{fields:definitions};
  await h.render(h.Probe,{kind:'registry',revision:1});assert.equal(h.probe.fields.supportsSummaries,false);assert.equal(h.probe.fields.data.fields.length,152);assert.ok(h.requests.some(item=>item.path==='/explore/predicate-fields'));
  const start=h.requests.length;h.respond=()=>({httpStatus:500,data:{error:'Publication failed'}});await h.render(h.Probe,{kind:'registry',revision:2});assert.equal(h.probe.fields.data,null);assert.match(h.probe.fields.error,/Publication failed/);assert.equal(h.requests.slice(start).length,1);
 }finally{await h.close();}
});
test('tree chooser searches and selects registry fields without summary requests',async()=>{
 const h=await harness(),changes=[];
 try{
  const axes=['date','parameters/field150','history1'];
  await h.render(h.TreeBuilder,{projectId:'P1',protocolId:'A',value:axes,onChange:value=>changes.push(value),preview:{count:7},loading:false});
  assert.equal(changes.length,0);
  await h.act(()=>h.button('Add a split').props.onClick());
  await h.act(()=>h.root.findByProps({'aria-label':'Find a split field'}).props.onChange({target:{value:'Field 149'}}));
  const option=h.root.findAllByProps({role:'option'}).find(node=>node.findAll(child=>child.props.text==='Field 149').length>0);
  assert.ok(option);await h.act(()=>option.props.onClick());
  assert.deepEqual(changes,[[...axes,'parameters/field149']]);
  assert.equal(h.requests.some(item=>item.path.includes('/summaries')||item.path.includes('/tree-fields')),false);
  assert.doesNotMatch(h.text(),/Metadata summaries|Summary unavailable/);
 }finally{await h.close();}
});

test('tree chooser scope and combined editor changes never request summaries',async()=>{
 const h=await harness(),changes=[];
 try{
  const props={projectId:'P1',protocolId:'A',value:['date'],onChange:value=>changes.push(value),preview:{count:7},loading:false};
  const scope=cell=>({...props,summaryContext:{predicate:{all:[{field:'parameters/field149',operator:'exists'}]},protocol_uuid:'A',filters:{cell_uuid:cell}}});
  const toggleCombined=open=>h.root.findByProps({className:'tb-joint-editor'}).props.onToggle({currentTarget:{open}});
  await h.render(h.TreeBuilder,scope('cell-A'));
  await h.act(()=>h.button('Add a split').props.onClick());
  await h.render(h.TreeBuilder,scope('cell-B'));
  await h.act(()=>h.root.findByProps({'aria-label':'Close split chooser'}).props.onClick());
  await h.act(()=>toggleCombined(true));
  await h.render(h.TreeBuilder,scope('cell-C'));
  await h.act(()=>toggleCombined(false));
  await h.act(()=>h.root.findByProps({'aria-label':'Remove Recording date grouping'}).props.onClick());
  assert.deepEqual(changes,[[]]);await h.settle();
  assert.equal(h.requests.some(item=>item.path.includes('/summaries')||item.path.includes('/tree-fields')),false);
  assert.doesNotMatch(h.text(),/Summary unavailable|[0-9]+ values/);
 }finally{await h.close();}
});

test('editing a predicate sends no request of any kind and edits stay unblocked',async()=>{
 const h=await harness();
 try{
  const draft={kind:'group',id:'g',mode:'all',negated:false,children:[{kind:'condition',id:'c',field:'parameters/field150',operator:'eq',valueType:'number',valueText:'1',negated:false}]};
  await h.render(h.PredicateDialog,{draft,catalog:{data:registry,supportsSummaries:true,reload(){}},projectId:'P1',protocolId:'A',onClose(){},onSearch(){}});await h.settle();
  const value=()=>h.root.findByProps({'aria-label':'Condition value'});
  const before=h.requests.length;
  for(const text of ['2','23','-','4'])await h.act(()=>value().props.onChange({target:{value:text}}));
  await h.settle(350);
  assert.deepEqual(h.requests.slice(before).map(item=>item.path),[],'editing a predicate sends no request of any kind');
  assert.equal(h.button('Preview matches'),undefined,'no preview while building a query');
  assert.equal(h.root.findByType('fieldset').props.disabled,false);assert.doesNotMatch(h.text(),/Metadata summaries/);
 }finally{await h.close();}
});

test('running a query sends no catalog statistics in previews and exactly one summary job after results',async()=>{
 const h=await harness({explorerShell:true});
 try{
  const predicate={all:[]},preview={catalog_summary:false,matched_count:17,tree_revision:'T',catalog:{fields:definitions.map(({id,label,category,path})=>({id,label,category,path}))},tree:{count:17,levels:[],split_order:['date']}};
  const applied={revision_uuid:'R',recipe:{predicate,splits:'date'},preview,previewGeneration:0,previewRevision:0};
  const props={projectId:'P1',initialProtocolId:'A',session:{applied,step:'tree',resultsFromDraft:false,splits:'date',filterSplits:'date'}};
  const raw={id:'h5/stimulus/Amp1/@segmentSeeds',label:'H5 seeds',types:['array'],category:'H5 attributes'};
  const summaryRegistry={...registry,fields:[...registry.fields,raw],tree_fields:[...registry.tree_fields,raw],summary_available:true};
  h.respond=(path)=>{
   if(path==='/explore/field-registry')return summaryRegistry;
   if(path==='/explore/preview')return preview;
   if(path.startsWith('/search-presets'))return {presets:[]};
   if(path.startsWith('/explore/revisions'))return {revisions:[]};
   if(path==='/explore/summaries')return {status:'ready',request_id:'result-job',generation,result:{matched_count:17,summaries:{date:{values:[{value:'2026-01-01',type:'string',count:17}],missing_count:0,present_count:17,values_truncated:false}}}};
   if(path.endsWith('/cancel'))return {status:'cancelled',generation};
   return {status:'cancelled',generation};
  };
  await h.render(h.MetadataExplorer,props);await h.settle();await h.settle(50);
  const builder=()=>h.root.findByType('explorer-viewer').props.builder;
  const jobs=()=>h.requests.filter(item=>item.path==='/explore/summaries');
  assert.ok(h.requests.filter(item=>item.path==='/explore/preview').every(item=>!Object.hasOwn(item.body,'catalog_summary')),'previews never ask for statistics');
  assert.equal(jobs().length,1,'one summary job for the shown result set');
  assert.deepEqual(jobs()[0].body.predicate,predicate);
  assert.deepEqual(jobs()[0].body.summary_fields,definitions.map(field=>field.id));
  assert.ok(builder().catalogData.fields.some(field=>field.id===raw.id),'raw definitions remain available without fetching array distributions');
  const viewer=()=>h.root.findByType('explorer-viewer').props;
  assert.ok(viewer().metadataCatalog.data.fields.some(field=>field.id===raw.id),'live sidebar can classify recorded fields absent from summary-only previews');
  assert.equal(builder().summaryEnabled,false,'the builder renders the result job instead of starting its own');
  assert.equal(builder().catalogData.fields.find(field=>field.id==='date').distinct_count,1);
  let start=h.requests.length;await h.act(()=>builder().onChange(['date','parameters/field150']));await h.settle();await h.settle(50);
  assert.ok(h.requests.slice(start).filter(item=>item.path==='/explore/preview').every(item=>!Object.hasOwn(item.body,'catalog_summary')));
  assert.equal(jobs().length,1,'a layout change of the same query reuses the result statistics');
  assert.equal(viewer().splits,viewer().preview.tree.split_order.join(','),'matching pages pair the displayed split order with its witnessed revision');
 }finally{await h.close();}
});

test('a changed query cancels the running result summary and summarizes the new results once',async()=>{
 const h=await harness({explorerShell:true});
 try{
  const predicate={all:[]},preview={catalog_summary:false,matched_count:17,tree_revision:'T',catalog:{fields:definitions.map(({id,label,category,path})=>({id,label,category,path}))},tree:{count:17,levels:[],split_order:['date']}};
  const applied={revision_uuid:'R',recipe:{predicate,splits:'date'},preview,previewGeneration:0,previewRevision:0};
  const props={projectId:'P1',initialProtocolId:'A',session:{applied,step:'tree',resultsFromDraft:false,splits:'date',filterSplits:'date'}};
  let job=0;
  h.respond=(path)=>{
   if(path==='/explore/field-registry')return {...registry,summary_available:true};
   if(path==='/explore/preview')return preview;
   if(path.startsWith('/search-presets'))return {presets:[]};
   if(path.startsWith('/explore/revisions'))return {revisions:[]};
   if(path==='/explore/summaries')return {status:'pending',request_id:`job-${++job}`,generation};
   if(path.endsWith('/cancel'))return {status:'cancelled',generation};
   return {status:'pending',request_id:path.split('/').at(-1),generation};
  };
  await h.render(h.MetadataExplorer,props);await h.settle();await h.settle(50);
  const jobs=()=>h.requests.filter(item=>item.path==='/explore/summaries');
  assert.equal(jobs().length,1);
  await h.act(()=>h.root.findByType('explorer-viewer').props.onViewFilters({tag:'scoped'}));await h.settle();await h.settle(50);
  assert.ok(h.requests.some(item=>item.path==='/explore/summaries/job-1/cancel'),'the old query job is cancelled');
  assert.equal(jobs().length,2,'one job for the new result set');
  assert.notDeepEqual(jobs()[1].body.predicate,predicate);
 }finally{await h.close();}
});
test('field registry ignores fallback-path churn on current services and keeps completed fields while refreshing',async()=>{
 const h=await harness(),held=[];
 try{
  h.respond=path=>{if(path==='/explore/field-registry')return registry;throw Error(`Unexpected ${path}`);};
  const reads=()=>h.requests.filter(item=>item.path==='/explore/field-registry').length;
  await h.render(h.Probe,{kind:'registry',revision:1,fallbackPath:'/protocols/A/tree-fields?splits=date'});await h.settle();
  assert.equal(reads(),1);assert.equal(h.probe.fields.supportsSummaries,true);
  await h.render(h.Probe,{kind:'registry',revision:1,fallbackPath:'/protocols/A/tree-fields?splits=date,cell'});await h.settle();
  assert.equal(reads(),1,'split changes do not refetch the registry route');
  h.respond=()=>{const work=deferred();held.push(work);return work.promise;};
  await h.render(h.Probe,{kind:'registry',revision:2,fallbackPath:'/protocols/A/tree-fields?splits=date,cell'});await h.settle();
  assert.equal(reads(),2);assert.equal(h.probe.fields.loading,true);assert.equal(h.probe.fields.data.fields.length,152,'completed fields stay visible while refreshing');
  await h.act(()=>held.at(-1).resolve({...registry,fields:definitions.slice(0,3)}));await h.settle();
  assert.equal(h.probe.fields.loading,false);assert.equal(h.probe.fields.data.fields.length,3);
 }finally{await h.close();}
});
test('legacy field catalogs still follow the fallback path',async()=>{
 const h=await harness();
 try{
  h.respond=path=>path==='/explore/field-registry'?{httpStatus:404,data:{error:'Not found'}}:{fields:definitions.slice(0,path.includes('cell')?2:1)};
  await h.render(h.Probe,{kind:'registry',revision:1,fallbackPath:'/protocols/A/tree-fields?splits=date'});await h.settle();
  assert.equal(h.probe.fields.supportsSummaries,false);assert.equal(h.probe.fields.data.fields.length,1);
  const start=h.requests.length;
  await h.render(h.Probe,{kind:'registry',revision:1,fallbackPath:'/protocols/A/tree-fields?splits=date'});await h.settle();
  assert.equal(h.requests.length,start,'a completed legacy catalog is not refetched');
  await h.render(h.Probe,{kind:'registry',revision:1,fallbackPath:'/protocols/A/tree-fields?splits=date,cell'});await h.settle();
  assert.equal(h.probe.fields.data.fields.length,2);assert.ok(h.requests.slice(start).some(item=>item.path==='/protocols/A/tree-fields?splits=date,cell'));
 }finally{await h.close();}
});

test('building then running a query: editing sends nothing, running sends the run and exactly one summary job',async()=>{
 const h=await harness({explorerShell:true});
 try{
  const result={matched_count:4,catalog_summary:false,last_run:{cell_count:1,epoch_count:4,ran_at:'2026-10-19T00:00:00Z'},catalog:{fields:definitions.map(({id,label,category,path})=>({id,label,category,path}))},tree:{count:4,levels:[],split_order:['date','cell']}};
  h.respond=(path)=>{
   if(path==='/explore/field-registry')return {...registry,summary_available:true};
   if(path==='/explore/run')return result;
   if(path.startsWith('/search-presets'))return {presets:[]};
   if(path.startsWith('/explore/revisions'))return {revisions:[]};
   if(path==='/explore/summaries')return {status:'ready',request_id:'after-run',generation,result:{matched_count:4,summaries:{}}};
   throw Error(`Unexpected ${path}`);
  };
  await h.render(h.MetadataExplorer,{projectId:'P1',initialProtocolId:'A',initialPredicate:{all:[{field:'parameters/field1',operator:'gt',value:1}]}});await h.settle();await h.settle(50);
  const editing=h.requests.length;
  const logic=()=>h.root.findByProps({'aria-label':'Root group logic'});
  for(const next of ['any','all','any','all'])await h.act(()=>logic().props.onChange({target:{value:next}}));
  const value=()=>h.root.findByProps({'aria-label':'Condition value'});
  for(const text of ['2','25','250'])await h.act(()=>value().props.onChange({target:{value:text}}));
  await h.settle(350);
  assert.deepEqual(h.requests.slice(editing).map(item=>item.path),[],'editing a predicate sends no request of any kind');
  await h.render(h.MetadataExplorer,{projectId:'P1',initialProtocolId:'A',initialPredicate:{all:[{field:'parameters/field1',operator:'gt',value:1}]},revision:1});await h.settle(50);
  assert.equal(h.requests.some(item=>item.path==='/explore/preview'),false,'known changes while the editor is open do not preview the draft');
  const running=h.requests.length;
  await h.act(()=>h.button('View matching epochs').props.onClick());await h.settle();await h.settle(50);
  const after=h.requests.slice(running).map(item=>item.path);
  assert.deepEqual(after.filter(path=>path.startsWith('/explore/')),['/explore/run','/explore/summaries'],'the run, then exactly one summary job');
  assert.equal(Object.hasOwn(h.requests.slice(running).find(item=>item.path==='/explore/run').body,'catalog_summary'),false,'the deprecated catalog_summary flag is not sent');
 }finally{await h.close();}
});

test('displayed search previews renew on known changes, retain annotation holds and resume interrupted reads',async()=>{
 const h=await harness({explorerShell:true}),pending=[];
 let serial=0,delay=false;
 const result=()=>({matched_count:4,tree_revision:`tree-${++serial}`,last_run:{cell_count:1},catalog:{fields:definitions},tree:{count:4,levels:[],split_order:['date','cell']}});
 h.respond=(path,options)=>{
  if(path==='/explore/field-registry')return registry;
  if(path.startsWith('/search-presets'))return {presets:[]};
  if(path.startsWith('/explore/revisions'))return {revisions:[]};
  if(path==='/explore/run')return result();
  if(path==='/explore/preview'){
   if(!delay)return result();
   const request=deferred();pending.push({...request,signal:options.signal});return request.promise;
  }
  throw Error(`Unexpected ${path}`);
 };
 const props={projectId:'P1',initialPredicate:{all:[{field:'date',operator:'eq',value:'2026-01-01'}]}};
 function Host({mode='visible',revision=0}){return React.createElement(React.Activity,{mode},React.createElement(h.MetadataExplorer,{...props,revision}));}
 const previewReads=()=>h.requests.filter(item=>item.path==='/explore/preview');
 const viewer=()=>h.root.findByType('explorer-viewer');
 try{
  await h.render(Host,{});await h.settle(50);
  await h.act(()=>h.button('View matching epochs').props.onClick());await h.settle(50);
  assert.equal(previewReads().length,0,'explicit Run is not followed by a duplicate preview');
  await h.render(Host,{revision:1});await h.settle(50);
  assert.equal(previewReads().length,1,'known action renews the displayed witness');
  assert.equal(viewer().props.preview.tree_revision,'tree-2');
  await h.render(Host,{mode:'hidden',revision:2});await h.settle(50);
  assert.equal(previewReads().length,1,'hidden results do not issue a preview');
  await h.render(Host,{revision:2});await h.settle(50);
  assert.equal(previewReads().length,2,'return renews the changed result once');
  await h.act(()=>viewer().props.onAnnotationsChanged({},true));
  await h.render(Host,{revision:3});await h.settle(50);
  assert.equal(previewReads().length,2,'tag edits retain explicit membership hold');
  await h.act(()=>viewer().props.onRefresh());await h.settle(50);
  assert.equal(previewReads().length,3,'manual refresh clears hold with one preview');
  delay=true;await h.render(Host,{revision:4});await h.settle(50);
  assert.equal(pending.length,1);
  await h.render(Host,{mode:'hidden',revision:4});
  assert.equal(pending[0].signal.aborted,true);
  await h.render(Host,{revision:4});await h.settle(50);
  assert.equal(pending.length,2,'reveal retries an interrupted preview instead of staying loading');
  await h.act(()=>pending[1].resolve(result()));await h.settle(50);
  const current=viewer().props.preview.tree_revision;
  await h.act(()=>pending[0].resolve(result()));await h.settle(50);
  assert.equal(viewer().props.preview.tree_revision,current,'retired response cannot replace current result');
 }finally{await h.close();}
});

test('the predicate editor preserves tag-name autocomplete without requesting field statistics',async()=>{
 const h=await harness();
 try{
  const tagField={id:'annotations/epoch/tags',label:'Epoch tags',category:'Annotations',path:'annotations.epoch.tags',types:['string'],operators:['contains']};
  const draft={kind:'group',id:'g',mode:'all',negated:false,children:[{kind:'condition',id:'c',field:'annotations/epoch/tags',operator:'contains',valueType:'string',valueText:'',negated:false}]};
  h.respond=path=>path.startsWith('/annotation-tags')?{tags:[{tag:'bright',count:3},{tag:'branch-stim',count:1}],has_more:false}:(()=>{throw Error(`Unexpected ${path}`);})();
  await h.render(h.PredicateDialog,{draft,catalog:{data:{...registry,fields:[...definitions,tagField]},supportsSummaries:true,reload(){}},projectId:'P1',protocolId:'A',onClose(){},onSearch(){}});await h.settle();
  const start=h.requests.length,value=()=>h.root.findByProps({'aria-label':'Condition value'});
  await h.act(()=>value().props.onFocus());
  await h.act(()=>value().props.onChange({target:{value:'br'}}));await h.settle(250);
  const reads=h.requests.slice(start).map(item=>item.path);
  assert.ok(reads.length>0&&reads.every(path=>path.startsWith('/annotation-tags?q=')),`only tag-name autocomplete reads: ${reads}`);
  assert.ok(reads.includes('/annotation-tags?q=br&limit=100'));
  assert.match(h.text(),/bright/);assert.match(h.text(),/branch-stim/);
 }finally{await h.close();}
});

test('recorded-value choices without advertised lookup, and a legacy catalog with 1,000 counted values opens with no request and a bounded render',async()=>{
 const h=await harness();
 try{
  const condition=(field,valueType,operator='eq')=>({kind:'group',id:'g',mode:'all',negated:false,children:[{kind:'condition',id:'c',field,operator,valueType,valueText:'',negated:false}]});
  // Registry versions without on-demand lookup contain no recorded choices.
  await h.render(h.PredicateDialog,{draft:condition('parameters/field1','number'),catalog:{data:registry,supportsSummaries:true,reload(){}},projectId:'P1',protocolId:'A',onClose(){},onSearch(){}});await h.settle();
  assert.equal(h.root.findAllByProps({className:'pb-recorded-values'}).length,0,'no dropdown without a recorded-value provider');
  // Legacy service (no field-registry route): /explore/predicate-fields brings choices with counts once, with the catalog.
  const choices=Array.from({length:1000},(_,i)=>({value:`v${String(i).padStart(4,'0')}`,type:'string',count:i+1}));
  const legacy={fields:[{id:'parameters/name',label:'Name',category:'Parameters',path:'parameters.name',types:['string'],operators:['eq','ne','contains'],choices},
   {id:'parameters/level',label:'Level',category:'Parameters',path:'parameters.level',types:['number'],operators:['eq'],choices:choices.map((choice,i)=>({value:i,type:'number',count:choice.count}))}]};
  const start=h.requests.length;
  await h.render(h.PredicateDialog,{key:'legacy-number',draft:condition('parameters/level','number'),catalog:{data:legacy,supportsSummaries:false,reload(){}},projectId:'P1',protocolId:'A',onClose(){},onSearch(){}});await h.settle();
  const select=h.root.findByProps({className:'pb-recorded-values'});
  assert.equal(select.findAllByType('option').length,101,'the select renders at most 100 recorded values');
  assert.match(JSON.stringify(select.findAllByType('option')[1].children),/1 epoch/);
  await h.render(h.PredicateDialog,{key:'legacy-text',draft:condition('parameters/name','string'),catalog:{data:legacy,supportsSummaries:false,reload(){}},projectId:'P1',protocolId:'A',onClose(){},onSearch(){}});await h.settle();
  const value=()=>h.root.findByProps({'aria-label':'Condition value'});
  const opened=performance.now();await h.act(()=>value().props.onFocus());const openMs=performance.now()-opened;
  const typed=performance.now();await h.act(()=>value().props.onChange({target:{value:'v09'}}));const typeMs=performance.now()-typed;
  await h.settle(250);
  assert.deepEqual(h.requests.slice(start).map(item=>item.path),[],'opening or typing in the value list sends no request');
  assert.ok(h.root.findAllByProps({role:'option'}).length<=30,'suggestions are bounded');
  console.log(`recorded-values legacy 1,000: open ${openMs.toFixed(1)} ms, type ${typeMs.toFixed(1)} ms (react-test-renderer commit)`);
  assert.ok(openMs<1000&&typeMs<1000);
 }finally{await h.close();}
});

test('recorded number choices use one explicit field read, preserve large integer text and respect scope',async()=>{
 const h=await harness();
 try{
  const field={id:'stimulus/Amp1/offset',label:'Amp1 offset',category:'Stimulus',types:['number'],operators:['eq','in']};
  const data={...registry,fields:[field],field_values_available:true};
  const condition=(operator='eq')=>({kind:'group',id:'g',mode:'all',children:[{kind:'condition',id:'c',field:field.id,operator,valueType:operator==='in'?'array':'number',valueText:operator==='in'?'[]':''}]});
  const saved=[],props={draft:condition(),catalog:{data,reload(){}},projectId:'P1',protocolId:'draft-context',onClose(){},onSearch:(_,predicate)=>saved.push(predicate)};
  const large='4611686018427387905',other='4611686018427387904';
  h.respond=path=>path.startsWith('/explore/field-values?')?{field:field.id,generation:data.generation,values:[{type:'number',value_json:large},{type:'number',value_json:other}],truncated:false}:{};
  await h.render(h.PredicateDialog,props);await h.settle();
  const requests=()=>h.requests.filter(item=>item.path.includes('/field-values?'));
  const open=()=>h.act(()=>h.root.findByProps({'aria-label':'Show value suggestions'}).props.onClick());
  const choice=text=>h.root.findAllByProps({role:'option'}).find(node=>node.findByType('strong').children.includes(text));
  const input=()=>h.root.findByProps({'aria-label':'Condition value'});
  await h.act(()=>input().props.onFocus());await h.act(()=>input().props.onChange({target:{value:'-65.5'}}));await h.settle(150);
  assert.equal(requests().length,0);
  await open();await h.settle(180);
  assert.equal(requests().length,1);assert.equal(new URL(requests()[0].path,'http://fixture').searchParams.has('protocol_uuid'),false);
  const filter=()=>h.root.findByProps({'aria-label':'Find a recorded value'});
  const key=name=>h.act(()=>filter().props.onKeyDown({key:name,preventDefault(){}}));
  assert.equal(h.focusedControl,'Find a recorded value');
  await key('ArrowDown');assert.equal(filter().props['aria-activedescendant'],choice(other).props.id);
  assert.equal(input().props.value,'-65.5');
  await key('ArrowUp');await key('Enter');assert.equal(input().props.value,large);
  assert.equal(h.focusedControl,'Condition value');
  assert.equal(input().props['aria-expanded'],false);
  await h.act(()=>h.button('View matching epochs').props.onClick());assert.deepEqual(saved.at(-1).all[0],{field:field.id,operator:'eq',value:large,value_encoding:'json'});
  const filters={cell_uuid:'recorded-cell'};
  await h.render(h.PredicateDialog,{...props,key:'scoped',draft:condition('in'),readContext:{protocol_uuid:'protocol-a',filters}});await open();await h.settle(180);
  const params=new URL(requests().at(-1).path,'http://fixture').searchParams;
  assert.equal(params.get('protocol_uuid'),'protocol-a');assert.deepEqual(JSON.parse(params.get('filters')),filters);
  for(const number of [large,other,large]){
    if(!h.root.findAllByProps({role:'listbox'}).length){await open();await h.settle(180);}
    await h.act(()=>choice(number).props.onClick());
    assert.equal(input().props['aria-expanded'],false);
  }
  await h.act(()=>h.button('View matching epochs').props.onClick());
  assert.deepEqual(saved.at(-1).all[0],{field:field.id,operator:'in',value:'['+large+','+other+']',value_encoding:'json'});
  const prior=requests().length;
  await h.render(h.PredicateDialog,{...props,key:'frozen',readContext:{root:'/frozen',protocol_uuid:'protocol-a',filters}});
  assert.equal(h.root.findAllByProps({'aria-label':'Show value suggestions'}).length,0);
  await h.settle(150);assert.equal(requests().length,prior);
 }finally{await h.close();}
});

test('a generation change cannot offer old scalar choices from an open menu',async()=>{
 const h=await harness();
 try{
  const field={id:'stimulus/Amp1/operatingMode',label:'Mode',types:['string'],operators:['eq']};
  const draft={kind:'group',id:'g',mode:'all',children:[{kind:'condition',id:'c',field:field.id,operator:'eq',valueType:'string',valueText:''}]};
  const data={...registry,fields:[field],field_values_available:true};
  h.respond=path=>path.startsWith('/explore/field-values?')?{field:field.id,generation:{...data.generation,source:'older'},values:[{type:'string',value_json:'"stale mode"'}]}:{};
  await h.render(h.PredicateDialog,{draft,catalog:{data},projectId:'P1',onClose(){},onSearch(){}});await h.settle();
  await h.act(()=>h.root.findByProps({'aria-label':'Show value suggestions'}).props.onClick());await h.settle(180);
  assert.equal(h.root.findAllByProps({role:'option'}).length,0);
  assert.match(h.text(),/Recorded fields changed/);
 }finally{await h.close();}
});

test('a multi-field run shows results at once, polls its one counts job and fills exact counts; a new run cancels it',async()=>{
 const h=await harness({explorerShell:true});
 try{
  let polls=0,ready=false;const cancels=[];
  const pendingRun=job=>({matched_count:null,catalog_summary:false,last_run:{cell_count:null,epoch_count:null,ran_at:'2026-10-19T00:00:00Z'},catalog:{fields:[]},tree:{count:null,levels:[],split_order:['date','cell']},tree_revision:`T-${job}`,counts:{status:'pending',request_id:job}});
  let job='counts-A';
  h.respond=(path)=>{
   if(path==='/explore/field-registry')return {...registry,summary_available:true};
   if(path==='/explore/run'||path==='/explore/preview')return pendingRun(job);
   if(path.startsWith('/search-presets'))return {presets:[]};
   if(path.startsWith('/explore/revisions'))return {revisions:[]};
   if(path==='/explore/summaries')return {status:'pending',request_id:'stats',generation};
   if(path==='/explore/summaries/stats')return {status:'pending',request_id:'stats',generation};
   if(path.endsWith('/cancel')){cancels.push(path.split('/').at(-2));return {status:'cancelled'};}
   const id=path.split('/').at(-1);polls++;
   return ready?{request_id:id,status:'ready',result:{matched_count:8,cell_count:3}}:{request_id:id,status:'pending'};
  };
  await h.render(h.MetadataExplorer,{projectId:'P1',initialProtocolId:'A',initialPredicate:{all:[{field:'parameters/field1',operator:'gt',value:1},{field:'date',operator:'eq',value:'2026-09-29'}]}});await h.settle();await h.settle(50);
  await h.act(()=>h.button('View matching epochs').props.onClick());await h.settle();await h.settle(50);
  const viewer=()=>h.root.findByType('explorer-viewer');
  assert.equal(viewer().props.preview.matched_count,null,'results render before exact counts');
  assert.match(h.text(),/Counting matching epochs and cells/);
  const countReads=()=>h.requests.filter(item=>item.path.startsWith('/explore/summaries/counts-')&&!item.path.endsWith('/cancel'));
  assert.ok(countReads().length>=1);
  assert.ok(countReads().every(item=>item.path==='/explore/summaries/counts-A'),'one counts job for the run');
  // Changing the query (a view filter) while counting cancels that job and polls the new one.
  job='counts-B';
  await h.act(()=>viewer().props.onViewFilters({tag:'scoped'}));await h.settle();await h.settle(50);
  assert.deepEqual(cancels.filter(id=>id.startsWith('counts-')),['counts-A'],'the previous counts job is cancelled');
  ready=true;await h.settle(400);
  assert.equal(viewer().props.preview.matched_count,8);assert.equal(viewer().props.preview.last_run.cell_count,3);
  assert.doesNotMatch(h.text(),/Counting matching epochs and cells/);
  assert.ok(countReads().every(item=>['/explore/summaries/counts-A','/explore/summaries/counts-B'].includes(item.path)));
 }finally{await h.close();}
});

test('custom notes offer recorded text choices and compile exact membership without free text',async()=>{
 const h=await harness();
 try{
  const field={id:'notes/cell',label:'Cell notes',category:'Recorded notes',path:'notes/cell',types:['array'],operators:['contains','exists','missing']};
  const data={...registry,fields:[field],field_values_available:true};
  const saved=[],draft={kind:'group',id:'g',mode:'all',children:[{kind:'condition',id:'c',field:field.id,operator:'contains',valueType:'string',valueText:''}]};
  h.respond=path=>path.startsWith('/explore/field-values?')?{field:field.id,generation:data.generation,values:['damaged','damaged edge'].map(value=>({type:'string',value_json:JSON.stringify(value)})),truncated:false}:{};
  await h.render(h.PredicateDialog,{draft,catalog:{data,reload(){}},projectId:'P1',protocolId:'notes-test',onClose(){},onSearch:(_,predicate)=>saved.push(predicate)});await h.settle(180);
  const input=()=>h.root.findByProps({'aria-label':'Condition value'});
  assert.equal(input().props.readOnly,true);
  assert.equal(h.requests.filter(item=>item.path.startsWith('/explore/field-values?')).length,1);
  await h.act(()=>input().props.onChange({target:{value:'damage'}}));assert.equal(input().props.value,'');
  const choice=h.root.findAllByProps({role:'option'}).find(node=>node.findByType('strong').children.includes('damaged edge'));
  await h.act(()=>choice.props.onClick());assert.equal(input().props.value,'damaged edge');assert.equal(input().props['aria-expanded'],false);
  await h.act(()=>h.button('View matching epochs').props.onClick());assert.deepEqual(saved.at(-1).all[0],{field:field.id,operator:'contains',value:'damaged edge'});
  assert.equal(h.requests.some(item=>item.path.includes('/summaries')||item.path.includes('/preview')),false);
 }finally{await h.close();}
});

test('frozen note choices carry frozen fences and never query live value scope',async()=>{
 const h=await harness();
 try{
  const field={id:'notes/cell',label:'Cell notes',category:'Recorded notes',types:['array'],operators:['contains','exists','missing']};
  const data={...registry,fields:[field],field_values_available:true,frozen_note_values_available:true};
  const scope={root:'/protocols/p/workbench/candidates/c',candidate_scope_revision:'scope-A',expected_binding_version:2,selection_token:'selected',filters:{cell_uuid:'cell-A'}};
  const draft={kind:'group',id:'g',mode:'all',children:[{kind:'condition',id:'c',field:field.id,operator:'contains',valueType:'string',valueText:''}]};
  h.respond=path=>path.includes('/field-values?')?{field:field.id,generation:data.generation,candidate_scope_revision:'scope-A',query_revision:'scope-A',expected_binding_version:2,values:[{type:'string',value_json:'""'}],truncated:false}:{};
  const saved=[];
  await h.render(h.PredicateDialog,{draft,catalog:{data,reload(){}},projectId:'P1',protocolId:'P',readContext:scope,onClose(){},onSearch:(_,predicate)=>saved.push(predicate)});await h.settle(180);
  const requests=h.requests.filter(item=>item.path.includes('/field-values?'));
  assert.equal(requests.length,1);assert.ok(requests[0].path.startsWith(scope.root+'/field-values?'));
  const params=new URL(requests[0].path,'http://fixture').searchParams;
  assert.equal(params.get('candidate_scope_revision'),'scope-A');assert.equal(params.get('selection_token'),'selected');assert.equal(params.get('cell_uuid'),'cell-A');
  assert.equal(h.button('View matching epochs').props.disabled,true,'an unchosen note is not an empty-note predicate');
  await h.act(()=>h.root.findAllByProps({role:'option'})[0].props.onClick());
  assert.equal(h.button('View matching epochs').props.disabled,false,'an explicitly picked empty note is valid');
  await h.act(()=>h.button('View matching epochs').props.onClick());assert.equal(saved.at(-1).all[0].value,'');
 }finally{await h.close();}
});

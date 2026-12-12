import test from 'node:test';
import assert from 'node:assert/strict';
import {createWorkflowHarness} from './test-support/workflowHarness.js';
const draft={id:'group',kind:'group',logic:'all',children:[]};
const catalog={key:'registry-0',data:{fields:[]},loading:false,error:null,supportsSummaries:false,reload(){}};

test('unfinished conditions stay quiet and disabled; malformed values and search failures remain visible',async()=>{
 const h=await createWorkflowHarness();try{
  const Dialog=await h.component('PredicateDialog');
  const field={id:'h5/preparation/properties/@cone%20density',label:'cone density',types:['number'],operators:['eq']};
  const group={id:'quiet-group',kind:'group',mode:'all',children:[],negated:false};
  const props={draft:group,catalog:{...catalog,data:{fields:[field]}},onSearch(){throw Error('Search failed');},onClose(){}};
  await h.mount(Dialog,props);
  const submit=()=>h.root.findAllByType('button').find(node=>node.children.includes('View matching epochs'));
  const alerts=()=>h.root.findAllByProps({className:'mx-validation'});
  const change=async condition=>{const builder=h.root.findAll(node=>node.props.draft&&node.props.fields)[0];await h.act(()=>builder.props.onChange({...group,children:[{id:'condition',kind:'condition',field:'',operator:'eq',valueType:'exact',valueText:'',negated:false,...condition}]}));};
  await h.act(()=>h.root.findAllByType('button').find(node=>node.children.includes(' Condition')).props.onClick());
  assert.equal(submit().props.disabled,true);assert.equal(alerts().length,0);
  await change({field:field.id});
  assert.equal(submit().props.disabled,true);assert.equal(alerts().length,0);
  await change({field:field.id,valueText:'bad json'});
  assert.equal(submit().props.disabled,true);assert.match(alerts()[0].children.join(''),/exact JSON/);
  const builder=h.root.findAll(node=>node.props.draft&&node.props.fields)[0];
  await h.act(()=>builder.props.onChange({...group,children:[{...builder.props.draft.children[0],id:'blank',field:'',valueText:''},...builder.props.draft.children]}));
  assert.equal(submit().props.disabled,true);assert.match(alerts()[0].children.join(''),/exact JSON/,'unfinished earlier rows cannot hide malformed later values');
  await change({field:field.id,valueText:'25'});
  assert.equal(submit().props.disabled,false);assert.equal(alerts().length,0);
  await h.act(()=>submit().props.onClick());
  assert.match(alerts()[0].children.join(''),/Search failed/);
 }finally{await h.close();}
});

test('predicate catalog refresh preserves the editor node but gates every action until the current catalog arrives',async()=>{
 const h=await createWorkflowHarness();window.addEventListener=()=>{};window.removeEventListener=()=>{};try{
  const Dialog=await h.component('PredicateDialog');const props={draft,catalog,projectId:'project-A',onSearch(){throw Error('Submission must remain disabled');},onClose(){}};
  await h.mount(Dialog,props);
  const builder=h.root.findByType('fieldset');
  await h.render(Dialog,{...props,catalog:{...catalog,key:'registry-1',loading:true,data:null}});
  assert.equal(h.root.findByType('fieldset'),builder);
  const body=h.root.findByProps({className:'stable-content-body'});
  assert.equal(body.props.inert,true);assert.equal(body.props['aria-hidden'],true);
  const buttons=h.root.findAllByType('button');
  assert.equal(buttons.find(n=>n.children.includes('View matching epochs')).props.disabled,true);
  assert.equal(buttons.some(n=>n.children.includes('Preview matches')),false,'building a query offers no preview');
  await h.render(Dialog,{...props,catalog:{...catalog,key:'registry-1'}});
  assert.equal(h.root.findByType('fieldset'),builder);
  assert.equal(h.root.findByProps({className:'stable-content-body'}).props.inert,false);
 }finally{await h.close();}
});

test('predicate refresh errors remain visible and a different project cannot retain the prior editor',async()=>{
 const h=await createWorkflowHarness();window.addEventListener=()=>{};window.removeEventListener=()=>{};try{
  const Dialog=await h.component('PredicateDialog');const props={draft,catalog,projectId:'project-A',onSearch(){},onClose(){}};
  await h.mount(Dialog,props);
  await h.render(Dialog,{...props,catalog:{...catalog,key:'error',error:'Catalog read failed',data:null}});
  assert.ok(h.root.findAllByProps({role:'alert'}).length>0);
  assert.equal(h.root.findByProps({className:'stable-content-body'}).props.inert,true);
  await h.render(Dialog,{...props,projectId:'project-B',catalog:{...catalog,key:'new',data:null,loading:true}});
  assert.equal(h.root.findAllByType('fieldset').length,0);
 }finally{await h.close();}
});

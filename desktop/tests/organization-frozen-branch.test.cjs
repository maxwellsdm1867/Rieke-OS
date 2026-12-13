'use strict';
// Inert renderer events, tree controls and visible display facts only.
const assert=require('node:assert/strict'),{test}=require('node:test'),{EventEmitter}=require('node:events');
const {createHash}=require('node:crypto');
const {SourceBoundary}=require('../e2e/organization-source-boundary.cjs');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const protocol=id(101),candidate=id(102),date='2026-01-01',revision='a'.repeat(64),origin='http://127.0.0.1:5001';
const node=(label='',n=1)=>({count:async()=>n,isVisible:async()=>n===1,isEnabled:async()=>true,textContent:async()=>label});
function fixture(fault='',method='click'){
  const page=Object.assign(new EventEmitter(),{url:()=>origin+'/',mainFrame:()=>page,getByText:label=>label}),calls=[],saved=[];
  const a={page,session:'current',receipt:{failures:[]},controllerReads:new Set(),budget:cap=>cap,
    waitForHierarchyReady:async()=>{},poll:async fn=>{
      for(let i=0;i<4;i++){const result=await fn();if(result)return result;await new Promise(resolve=>setImmediate(resolve));}
      throw Error('Bounded observation expired');
    }};
  const epochs=Array.from({length:63},(_,i)=>({uuid:id(i),cell_uuid:id(i<61?70:71),block_uuid:id(i<61?80:81),start_time:'01/01/2026 00:00:00'}));
  const cells=[0,1].map(i=>({uuid:id(70+i),block_uuid:id(80+i),label:'Synthetic '+i,epoch_ids:epochs.filter(row=>row.cell_uuid===id(70+i)).map(row=>row.uuid)}));
  const oracle={cells,epochs},context={root:`/protocols/${protocol}/workbench/candidates/${candidate}`,candidate_revision_uuid:candidate,
    expected_binding_version:1,candidate_scope_revision:'scope'};
  const contextRecord={value:{bootstrap:{page:{cells:cells.map(row=>({cell_uuid:row.uuid,date,label:row.label,epochs:row.epoch_ids.length}))}}}};
  const s=new SourceBoundary(a,{});Object.assign(s,{second:{oracle},phase:'frozen-browse',frozenWindowActive:true,
    binding:1,pinId:protocol,context,contextRecord});
  s.save=async(name,value)=>{saved.push({name,value});calls.push('save');};s.observePage(page);
  let current=cells[0];
  const metadata={candidate_scope_revision:'scope',query_revision:'scope',expected_binding_version:1};
  const request=(path,body)=>({url:()=>origin+path,method:()=>body?'POST':'GET',resourceType:()=> 'fetch',frame:()=>page,
    postDataBuffer:()=>body?Buffer.from(JSON.stringify(body)):null,redirectedFrom:()=>null,redirectedTo:()=>null});
  const send=(req,data,status=200,delay=false)=>{
    page.emit('response',{request:()=>req,status:()=>status,headers:()=>({'content-type':'application/json'}),
      body:async()=>{if(delay)await new Promise(resolve=>setImmediate(resolve));return Buffer.from(JSON.stringify(data));}});
    page.emit('requestfinished',req);
  };
  const branchPath=cell=>[['date',date],['cell',cell.uuid],['block',cell.block_uuid]].map(([field,value])=>hash({field,present:true,value}));
  const treePage=(path,data)=>{
    const body={path,offset:0,limit:60,filters:{},counts_only:true,splits:'date,cell,block',revision,candidate_scope_revision:'scope'};
    const req=request('/api'+context.root+'/tree/page',body);
    page.emit('request',req);send(req,{...metadata,total_epochs:63,depth:path.length,path,
      split_order:['date','cell','block'],revision,offset:0,limit:60,...data},200,fault==='delayed-leaf'&&data.kind==='epochs');
  };
  const announce=(cell,depth)=>{
    const path=branchPath(cell),value=[date,cell.uuid,cell.block_uuid][depth];
    treePage(path.slice(0,depth),{kind:'branches',branches:[{path:path.slice(0,depth+1),value,
      key:path[depth],count:fault==='wrong-branch-count'?999:depth?cell.epoch_ids.length:63}]});
  };
  const annotation=cell=>{
    const path='/api/epochs/'+(fault==='wrong-epoch'?id(999):cell.epoch_ids[0])+'/annotations';
    const req=request(path+(fault==='query'?'?extra=true':''));
    if(fault==='iframe')req.frame=()=>({});
    if(fault==='method')req.method=()=> 'POST';
    if(fault==='body')req.postDataBuffer=()=>Buffer.from('{}');
    if(fault==='redirect')req.redirectedFrom=()=>({});
    if(fault==='redirect-to')req.redirectedTo=()=>({});
    if(fault==='controller')a.controllerReads.add(path);
    if(fault==='phase')s.phase='frozen-open';
    if(fault==='session')a.session='old';
    if(fault==='wrong-context')s.context={...context};
    const value={epoch_uuid:cell.epoch_ids[0],cell_uuid:cell.uuid,cell_tags:[],epoch_tags:[],effective_tags:[],
      revisions:{cell:{},epoch:{}},cell_epoch_count:cell.epoch_ids.length};
    if(fault==='wrong-target')value.cell_uuid=id(999);
    if(fault==='wrong-count')value.cell_epoch_count++;
    if(fault==='revision')value.revisions.epoch.secret=1;
    if(fault==='tags')value.cell_tags=['secret'];
    if(fault==='extra')value.token='secret';
    if(fault==='missing-field')delete value.cell_tags;
    page.emit('request',req);
    if(fault==='duplicate')page.emit('request',req);
    if(fault==='transport')page.emit('requestfailed',req);
    else if(fault!=='pending')send(req,value,fault==='http'?409:200,fault==='delayed-display');
  };
  function branch(field){
    const cell=current,depth=['date','cell','block'].indexOf(field),value=[date,cell.uuid,cell.block_uuid][depth];
    let open=false;
    const gesture=how=>{
      assert.equal(method,how);assert.equal(open,false);calls.push(field+' '+how);open=fault!=='not-expanded';
      if(field!=='cell'||method!=='click')return;
      if(fault!=='missing-leaf'){
        const rows=cell.epoch_ids.slice(0,60).map(epoch_uuid=>({epoch_uuid,cell_uuid:cell.uuid}));
        if(fault==='wrong-leaf')rows[0].epoch_uuid=id(999);
        treePage(branchPath(cell),{kind:'epochs',total:cell.epoch_ids.length,epochs:rows,
          revision:fault==='stale-leaf'?'b'.repeat(64):revision});
      }
      if(fault!=='no-display')annotation(cell);
    };
    return {...node(),getAttribute:async name=>name==='aria-expanded'?String(open):
      'Field: '+field+'\nSource value: '+JSON.stringify(fault==='wrong-branch'?'other':value),
      isEnabled:async()=>fault!=='disabled',locator:q=>q==='xpath=..'?{locator:child=>{
        assert.equal(child,':scope > ul.ht-children[role="group"]');
        return {...tree,count:async()=>fault==='duplicate-group'?2:1,isVisible:async()=>fault!=='hidden-group'};
      }}:node(field==='date'?date:cell.label),
      click:async()=>gesture('click'),press:async key=>gesture(key)};
  }
  let tail=fault==='retained-tail';
  const tree={...node(),locator:selector=>{
    if(selector.startsWith(':scope > li.ht-leaf > button[data-epoch')){
      if(selector.includes(epochs[60].uuid))return {...node(),locator:()=>({getByRole:(_,{name})=>({...node(),click:async()=>{tail=false;calls.push(name);}})})};
      return {...node(),count:async()=>tail?0:1};
    }
    assert.ok(selector.startsWith(':scope > li.ht-branch > button[aria-expanded]'));
    const fields=[...selector.matchAll(/Field: (date|cell|block)/g)];assert.equal(fields.length,1);
    return branch(fields.at(-1)[1]);
  }};
  const tags={...node(),getByRole:(_,{name})=>node('',name==='Tag cell'&&fault!=='no-composer'?1:0),
    locator:q=>q.includes('status')?node('',fault==='loading'?1:0):q.includes('scope-note')?
      node('Tags apply to '+(fault==='placeholder'?'all':current.epoch_ids.length)+' epochs in this cell.'):
      q.includes('span')?node('Cell tags'):node(fault==='not-empty'?'Something':'None')};
  const aside={...node('',fault==='hidden'?0:1),getByRole:(_,{name})=>node('',name==='Cell details'?1:0),
    locator:q=>q.includes('annotation-tags')?tags:q.includes('header')?node(date+' · '+(fault==='stale-ui'?'old':current.label)):
      node(String(fault==='wrong-metric'?999:current.epoch_ids.length))};
  const browser={...node(),getByRole:role=>role==='tree'?tree:{getAttribute:async()=>fault==='wrong-mode'?'false':'true'},
    locator:q=>q.includes('aside')?aside:node('',fault==='alert'?1:0)};
  const run=s.branchNavigation={context,contextRecord,session:a.session,protocol,page,browser,displays:[],keys:[],method,
    label:method==='click'?'frozen-first':'frozen-return'};
  const expand=async index=>{
    current=cells[index];for(let depth=0;depth<3;depth++)announce(current,depth);await Promise.all(s.pending);
    return s.expandPageBranch(oracle,current.epoch_ids[0]);
  };
  return {a,s,page,run,saved,calls,expand,annotation,cells,oracle,context,send,request,metadata};
}
for(const mode of ['normal','delayed-leaf','delayed-display'])test('two mouse cell displays require separate closed responses and UI '+mode,async()=>{
  const f=fixture(mode);await f.expand(0);assert.throws(()=>f.s.auditCellDisplays(0));
  await f.expand(1);const audit=f.s.auditFrozen(0);
  assert.equal(f.saved.length,2);assert.deepEqual(f.saved.map(row=>row.value.cell_epoch_count),[61,2]);
  assert.ok(audit.bound.every(row=>row.path.endsWith('/tree/page')));assert.equal(audit.reads.length,audit.bound.length);
  assert.ok(f.saved.every(row=>row.value.leaf_request_id<row.value.display_request_id));
  assert.deepEqual(f.calls.slice(0,4),['date click','cell click','save','block click']);
  assert.equal(f.s.mouseAction,null);
  f.annotation(f.cells[1]);assert.ok(f.a.receipt.failures.length);
});
for(const fault of ['duplicate-group','hidden-group','iframe','wrong-epoch','wrong-count','wrong-target','revision','tags','extra','missing-field','query','method','body',
  'redirect','redirect-to','controller','phase','session','wrong-context','duplicate','transport','pending','http',
  'missing-leaf','wrong-leaf','stale-leaf','no-display','hidden','no-composer','loading','placeholder','not-empty','stale-ui',
  'wrong-metric','alert','wrong-branch','wrong-branch-count','disabled','wrong-mode','not-expanded'])
  test('frozen mouse visit refuses '+fault,async()=>{
    const f=fixture(fault);await assert.rejects(f.expand(0));assert.equal(f.saved.length,0);
    assert.ok(!f.s.mouseAction);assert.ok(!JSON.stringify(f.a.receipt).includes('secret'));
  });
test('keyboard visits require actual closed-to-open presses without annotation authority',async()=>{
  const f=fixture('','ArrowRight');assert.throws(()=>f.s.auditCellDisplays(0),/Keyboard/);
  await f.expand(0);assert.deepEqual(f.calls,['date ArrowRight','cell ArrowRight','block ArrowRight']);
  assert.equal(f.s.auditCellDisplays(0).size,0);f.annotation(f.cells[0]);assert.ok(f.a.receipt.failures.length);
});
test('ordinary Main expansion retains original click route',async()=>{
  const f=fixture();f.s.frozenWindowActive=false;f.a.oracle={};f.a.expandTo=async id=>f.calls.push(id);
  await f.s.expandPageBranch(f.a.oracle,'main');assert.deepEqual(f.calls,['main']);
});

async function listVisit(fault=''){
  const {s,run,cells,context,request,metadata,page,send,calls}=fixture('','ArrowRight');
  let position=61;
  const first={...node(),getAttribute:async()=>fault==='wrong-focus'?'Inspect row epoch 2':'Inspect row epoch 1',
    click:async()=>{calls.push('focus');position=62;}};
  const branches=cells.map((cell,index)=>{
    let open=false,mounted=0;
    const label=date+' · '+cell.label;
    const load=offset=>{
      const extra=offset&&fault==='duplicate-offset'?'&offset=60':offset&&fault==='filtered'?'&tag=test':'';
      const req=request('/api'+context.root+'/epochs?cell_uuid='+cell.uuid+'&limit=60&offset='+offset+'&candidate_scope_revision=scope'+extra);
      page.emit('request',req);
      const epochs=cell.epoch_ids.slice(offset,offset+60).map(epoch_uuid=>({epoch_uuid,cell_uuid:cell.uuid}));
      if(fault==='wrong-epoch')epochs[0].epoch_uuid=id(999);
      if(fault==='no-second-page'&&offset)return;
      if(offset&&fault==='transport'){page.emit('requestfailed',req);return;}
      if(offset&&fault==='wrong-tail')epochs[0].epoch_uuid=id(999);
      if(!offset&&!index&&fault==='first-order')epochs.reverse();
      send(req,{...metadata,epochs,offset:offset&&fault==='offset'?0:offset,total:cell.epoch_ids.length,
        limit:60,expected_binding_version:offset&&fault==='binding'?2:1},offset&&fault==='http'?409:200);
      mounted+=offset&&fault==='missing-row'?0:epochs.length;
    };
    return {...node(),getAttribute:async()=>open?'':null,
      getByRole:()=>{throw Error('No transient pagination control');},
      locator:q=>{
        if(q===':scope > summary')return {...node(),getAttribute:async()=>label,click:async()=>{
          calls.push('open-'+index);open=true;load(0);if(!index&&fault==='preloaded')load(60);
        }};
        if(q==='.cell-tree-epoch')return {count:async()=>mounted,nth:i=>({locator:selector=>{
          assert.equal(selector,':scope > button[aria-label^="Inspect "]');
          return {...node('',i<mounted?1:0),isEnabled:async()=>fault!=='disabled',isVisible:async()=>fault!=='hidden',
            getAttribute:async()=>'Inspect '+label+' epoch '+(fault==='ordinal'||fault==='tail-ordinal'&&i===60?1:i+1),
            scrollIntoViewIfNeeded:async()=>{
              calls.push('scroll-'+(i+1));assert.equal(index,0);assert.equal(i,59);
              if(fault==='scroll-error')throw Error('Detached');
              if(fault==='closed')open=false;
              if(fault==='changed-session')s.a.session='other';
              if(mounted===60)load(60);
            }};
        }})};
        if(q.includes('aria-checked'))return node('',cell.epoch_ids.length);
        if(q.includes('aria-label'))return {first:()=>first};
        if(q.includes('aria-current'))return fault==='missing-current'?node('',0):first;
        throw Error('Unexpected cell query '+q);
      }};
  });
  s.listDates=async()=>{};
  const browser={...node(),getByRole:()=>({getAttribute:async()=> 'true'}),
    locator:q=>{
      if(q==='details.cell-tree-cell')return {...node('',2),filter:({has})=>branches[cells.findIndex(cell=>cell.label===has)]};
      if(q.includes('epoch-navigation'))return {...node(),textContent:async()=>`Epoch ${position} of 63 matching epochs`};
      if(q.startsWith('.cell-tree-epoch'))return node('',fault==='missing-switch'?62:63);
      return node('',fault==='selected'?1:0);
    }};
  run.browser=browser;const result=await s.browseFrozenList(browser,context,0);return {result,calls};
}
test('frozen list visits the other cell first, moves focus and retains all 63 selection switches off',async()=>{
  const {result,calls}=await listVisit();
  assert.deepEqual(calls,['open-1','focus','open-0','scroll-60']);
  assert.equal(result.pages[2].scroll_row,60);assert.equal(result.pages[2].rows_after_scroll,61);
  assert.equal(result.pages[2].request_before_scroll,false);
  assert.deepEqual(result.pages.map(item=>item.count),[2,60,1]);assert.equal(result.unselected_epochs,63);
});
test('current visit automatic tail before scroll still requires both pages and one stable row scroll',async()=>{
  const {result,calls}=await listVisit('preloaded');
  assert.deepEqual(calls,['open-1','focus','open-0','scroll-60']);
  assert.equal(result.pages[2].request_before_scroll,true);assert.equal(result.pages[2].rows_after_scroll,61);
});
for(const fault of ['wrong-focus','wrong-epoch','missing-current','missing-switch','selected','no-second-page',
  'transport','first-order','wrong-tail','http','binding','offset','hidden','disabled','ordinal','tail-ordinal',
  'duplicate-offset','filtered','missing-row','closed','changed-session','scroll-error'])
  test('frozen list refuses '+fault,()=>assert.rejects(listVisit(fault)));
test('a retained last page needs ordinary previous-page navigation after keyboard expansion',async()=>{
  const f=fixture('retained-tail','ArrowRight');await f.expand(0);
  assert.deepEqual(f.calls,['date ArrowRight','cell ArrowRight','block ArrowRight','Previous Epochs page']);
});
test('later contradictory display evidence fails audit even after both mouse clicks',async()=>{
  const f=fixture();await f.expand(0);await f.expand(1);
  f.run.displays[0].read.completion.value.cell_epoch_count=2;
  assert.throws(()=>f.s.auditFrozen(0),/shared annotation/);
});

import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildOwnedProduction} from '../prepared_geometry/build.mjs';
import {launchBrowser} from '../prepared_geometry/browser.mjs';
import {installObserver,installTraceControlReader} from '../workflow/fixture-app.mjs';
import {clickRow,installCapture,traceStatus} from './observer.mjs';
import {installOracle} from './oracle.mjs';

export function plan(main,n){
  // Never request row zero before the invalidation sequence. That would
  // trigger a real product warm of row one and obscure a fresh demand.
  const tail=Array.from({length:n-3},(_,i)=>i+3);
  if(main)return [[1,'cold'],[2,'preloaded'],[1,'demand'],[2,'revisit'],
    [1,'demand'],[2,'invalidated'],...tail.map(i=>[i,'preloaded']),
    ...(n>3?[[0,'demand']]:[])];
  return n===3?[[1,'cold'],[0,'prepared']]:[[1,'cold'],...tail.concat(2,0).map(i=>[i,'prepared'])];
}

export const meetsTarget=ms=>Number.isFinite(ms)&&ms>=0&&ms<50;
const code=error=>error?.message?.match(/probe:([a-z0-9-]+)/)?.[1]||error?.name||'failure';
const ensure=(test,label)=>{if(!test)throw Error('probe:'+label);};

async function build(work,meta){
  // Keep the actual production component code intact. The isolated entry only
  // exposes public cache operations for independent observation and retirement.
  const app=path.join(work,'workspace-app');
  await fs.mkdir(app);
  await fs.cp('workspace-app/src',path.join(app,'src'),{recursive:true});
  await fs.symlink(path.resolve('workspace-app/node_modules'),path.join(app,'node_modules'));
  await fs.copyFile('workspace-app/package.json',path.join(app,'package.json'));
  await fs.appendFile(path.join(app,'src/main.jsx'),
    "\nimport {epochResourceCache as cacheProbe} from './resourceCache.js';\nwindow.__epochCache=cacheProbe;\n");
  return buildOwnedProduction(work,meta,work);
}

async function initialize(page,meta,work,errors){
  const origin='http://127.0.0.1:'+meta.port;
  page.on('pageerror',()=>errors.push('page-error'));
  page.on('response',r=>{if(r.status()>=400)errors.push('http-'+r.status());});
  await page.addInitScript(installTraceControlReader,{streams:meta.trace_streams});
  await page.addInitScript(installObserver,{phase:'ordinary',module_timing:false});
  await page.addInitScript(installOracle);
  await page.goto(origin+'/__workflow__');
  await page.getByRole('button',{name:'Benchmark Main',exact:true}).waitFor();
  ensure(await page.evaluate(()=>window.__diagnosticProductionContext?.production===true&&
    window.__diagnosticProductionContext.mode==='production'&&!!window.__epochCache),'production-bootstrap');
  await page.evaluate(installCapture);
  for(let i=0;i<meta.distinct;i++){
    const raw=await fs.readFile(path.join(work,i+'.bin'));
    ensure(raw.length===8*meta.samples,'oracle-size');
    await page.evaluate(text=>{
      const bytes=Uint8Array.fromBase64(text);
      window.__epochOracle.source.push(new Float64Array(bytes.buffer));
    },raw.toString('base64'));
  }
}

// The cache key is derived from the independent fixture description.
function describe(meta,main,index,kind){
  const epoch=(main?meta.first_cell_epochs:meta.incoming_epochs)[index];
  const sha=meta.sources[main?'Main':'Workbench'],stream=meta.trace_stream,count=meta.samples;
  return {main,kind,epoch,stream,count,sha,slot:meta.slots[epoch],project:meta.project,protocol:meta.protocol,
    id:JSON.stringify([0,epoch,sha,stream,count,10000,'mV'])};
}

async function verifyCursor(page,spec){
  const index=123456;
  const first=await page.evaluate(()=>window.__workflow.requests.length);
  await page.getByLabel('Exact sample index for cursor',{exact:true}).fill(String(index));
  await page.waitForFunction(({first,index})=>{
    const nodes=label=>document.querySelector('[aria-label="'+label+'"]')?.textContent;
    return window.__workflow.requests.slice(first).some(r=>/\/trace\?/.test(r.url)&&(r.end!==undefined||r.error))&&
      nodes('Recorded sample index')?.replaceAll(',','')===String(index)&&
      !['—','Loading sample…'].includes(nodes('Recorded response and scientific units'));
  },{first,index},{timeout:15000});
  return page.evaluate(({spec,first,index})=>window.__epochOracle.cursor(spec,first,index),{spec,first,index});
}

async function surfaceRun(page,meta,surface,report,save){
  const rapid=surface==='RapidMain',main=rapid||surface==='Main',prefix=main?'':'.incoming-browser ';
  const started=performance.now(),setup={surface,status:'failed'};
  report.setup.push(setup);
  const label='Inspect '+meta.date_label+' · '+(main?meta.cell_label:meta.incoming_cell_label)+' epoch ';
  const button=i=>page.getByRole('button',{name:label+(i+1),exact:true});
  try{
    await page.getByRole('button',{name:'Benchmark '+(main?'Main':'Workbench'),exact:true}).click();
    for(const part of ['.cell-tree-date','.cell-tree-cell'])
      await page.locator(prefix+part).first().evaluate(el=>{el.open=true;});
    await button(meta.rows-1).waitFor();
    await page.waitForFunction(()=>window.__workflow.requests.every(r=>r.error||r.end!==undefined));
    setup.status='passed';
  }finally{
    setup.duration_ms=performance.now()-started;
    await save();
  }
  if(rapid){
    // Fresh context. Defer all numerical checks and disk I/O until both
    // consecutive demands have drawn. End at the last row with a stream.
    const pair=[meta.rows-2,meta.rows-1].map(i=>describe(meta,true,i,'rapid'));
    ensure(pair[0].slot!==pair[1].slot,'duplicate-rapid-payload');
    const items=[];
    for(const [position,spec] of pair.entries()){
      const index=meta.rows-2+position;
      const item={surface,index,kind:spec.kind,epoch:spec.epoch,payload:spec.slot,status:'failed'};
      report.clicks.push(item);items.push(item);
      Object.assign(item,await button(index).evaluate(clickRow,spec));
    }
    for(const [i,spec] of pair.entries()){
      const result=await page.evaluate(({i,spec})=>{
        const history=window.__workflow.rapid;
        return {...window.__epochOracle.verify(spec,history[i]),
          spacing_ms:i?history[i].start-history[i-1].start:null};
      },{i,spec});
      Object.assign(items[i],result);
      items[i].status=meetsTarget(items[i].draw_ms)?'passed':'timing-miss';
    }
    ensure(items[1].spacing_ms>0&&items[1].spacing_ms<180,'rapid-spacing');
    return;
  }
  for(const [index,kind] of plan(main,meta.rows)){
    const spec=describe(meta,main,index,kind);
    const item={surface,index,kind,epoch:spec.epoch,payload:spec.slot,status:'failed'};
    report.clicks.push(item);
    try{
      Object.assign(item,await button(index).evaluate(clickRow,spec));
      Object.assign(item,await page.evaluate(s=>window.__epochOracle.verify(s,window.__workflow.latestClick),spec));
      item.status=meetsTarget(item.draw_ms)?'passed':'timing-miss';
      if(main&&index+1<meta.rows){
        const next=describe(meta,true,index+1,'neighbor');
        const start=performance.now();
        // Never fetch the next row ourselves. Require the product's own
        // prefetch to finish, including all decoded samples, before continuing.
        await page.waitForFunction(key=>!!window.__epochCache.peekWholeTrace(key)||
          window.__workflow.requests.some(r=>r.status>=400||r.background&&r.error),next.id,{timeout:15000});
        item.neighbor_wait_ms=performance.now()-start;
        await page.evaluate(s=>{
          const oracle=window.__epochOracle;
          oracle.samples(window.__epochCache.peekWholeTrace(s.id),s,oracle.source[s.slot],0,s.count);
        },next);
      }
      if(kind==='invalidated'||!main&&index===0)item.cursor=await verifyCursor(page,spec);
    }catch(error){
      item.status='failed';item.error=code(error);throw error;
    }finally{await save();}
  }
}

async function openSurface(browser,meta,report,save){
  const secret=process.env.LOCAL_PROBE;
  ensure(/^[a-f0-9]{64}$/.test(secret),'auth-required');
  if(browser){
    const ctx=await browser.newContext({viewport:{width:1500,height:1100},deviceScaleFactor:1,
      serviceWorkers:'block',extraHTTPHeaders:{'X-Local-Probe':secret}});
    return {page:await ctx.newPage(),close:()=>ctx.close()};
  }
  const {launchElectron}=await import('./electron.mjs');
  const profileRoot=await fs.mkdtemp('/private/tmp/disco-epoch-ui-');
  const before=await fs.lstat(profileRoot);
  const session={surface:report.stage,profileRoot,closed:false,removed:false};
  report.sessions.push(session);
  await save();
  const owner=await launchElectron({origin:'http://127.0.0.1:'+meta.port,secret,profileRoot});
  return {page:owner.page,async close(){
    const receipt=await owner.close();
    session.exit=receipt;
    ensure(receipt?.closed===true,'electron-exit-unconfirmed');
    session.closed=true;
    const stat=await fs.lstat(profileRoot);
    ensure(stat.isDirectory()&&stat.ino===before.ino&&stat.dev===before.dev&&stat.uid===process.getuid()&&
      await fs.realpath(profileRoot)===profileRoot,'profile-identity');
    await fs.rm(profileRoot,{recursive:true});
    session.removed=true;
  }};
}

async function run(work,output,mode){
  ensure(mode===undefined||mode==='--electron','unsupported-mode');
  const electron=mode==='--electron';
  const meta=JSON.parse(await fs.readFile(path.join(work,'meta.json'),'utf8'));
  const report={status:'failed',electron,sessions:[],node:process.version,setup:[],clicks:[],errors:[],browser_closed:false};
  const save=()=>fs.writeFile(path.join(output,'browser.json'),JSON.stringify(report,null,2));
  let browser;
  try{
    report.stage='build';
    report.build=await build(work,meta);
    report.stage='browser';
    if(!electron){
      browser=await launchBrowser(process.cwd());
      report.chromium=browser.version();
    }
    for(const surface of ['Main','Workbench','RapidMain']){
      report.stage=surface;
      const {page,close}=await openSurface(browser,meta,report,save);
      try{
        page.setDefaultTimeout(180000);
        await initialize(page,meta,work,report.errors);
        await surfaceRun(page,meta,surface,report,save);
      }catch(error){report.errors.push(surface+'-'+code(error));}
      finally{
        // Include late background failures in the result, even after a timing miss.
        await page.waitForTimeout(250).catch(()=>{});
        const transport=await page.evaluate(traceStatus).catch(()=>null);
        report[surface]=transport;
        if(!transport||transport.http_errors.length||transport.trace_errors||transport.unfinished||
           (surface==='Main'&&!transport.preload_requests)||
           (surface==='RapidMain'&&(transport.preload_requests||transport.total_trace_requests!==2)))report.errors.push(surface+'-transport');
        await close();
        await save();
      }
    }
    report.stage='complete';
  }catch(error){report.errors.push(code(error));}
  finally{
    if(browser){
      try{await browser.close();report.browser_closed=true;}
      catch{report.errors.push('browser-close');}
    }
    if(electron)report.browser_closed=report.sessions.length===3&&report.sessions.every(s=>s.closed&&s.removed);
    if(report.stage==='complete'&&report.browser_closed&&!report.errors.length&&
       report.clicks.length===plan(true,meta.rows).length+plan(false,meta.rows).length+2&&
       report.clicks.every(r=>r.status==='passed'))report.status='passed';
    await save();
  }
  if(report.status!=='passed')process.exitCode=1;
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  run(...process.argv.slice(2)).catch(()=>{console.error('Epoch browser diagnostic failed');process.exitCode=1;});
}

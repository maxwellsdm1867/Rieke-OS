'use strict';
// Owned spawn + public CDP transport. No lifecycle signal or Playwright launcher.
// Inert on import; source-only until the acceptance preflight HOLD is removed.
const assert=require('node:assert/strict');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {createHash}=require('node:crypto');
const {waitForRenderer,rendererId,rendererOwner,rendererSnapshot}=require('./renderer-target.cjs');
const MAX_MESSAGE=16*1024*1024;
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const digest=value=>createHash('sha256').update(value).digest('hex');
function safeMessage(error) {
  // Never propagate transport URLs/reasons or arbitrary debugger expressions.
  const value=String(error?.message||error||'Owned launcher failure');
  if(/(?:wss?:|Debugger|DevTools|inspector|websocket)/i.test(value))return 'Owned debugger operation failed; endpoint details withheld';
  return value.slice(0,1000).replace(/\bhttps?:\/\/\S+/gi,'[URL withheld]');
}
function bounded(promise,timeout,label) {
  assert.ok(Number.isFinite(timeout)&&timeout>0);
  let timer;
  return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label)),timeout);})]).finally(()=>clearTimeout(timer));
}
function parseEndpoint(text,kind) {
  const endpoint=new URL(text);
  assert.equal(endpoint.protocol,'ws:','Unexpected debug endpoint scheme');
  assert.ok(['127.0.0.1','[::1]'].includes(endpoint.hostname),'Debug listener must use loopback');
  assert.ok(endpoint.port&&Number(endpoint.port)>0&&!endpoint.username&&!endpoint.password&&!endpoint.search&&!endpoint.hash,'Malformed debug endpoint');
  assert.match(endpoint.pathname,kind==='node'?/^\/[a-f0-9-]+$/i:/^\/devtools\/browser\/[a-f0-9-]+$/i);
  return {url:endpoint.href,host:endpoint.hostname==='[::1]'?'::1':endpoint.hostname,port:Number(endpoint.port),sha256:digest(endpoint.href)};
}

// Closing this adapter closes only the controller's WebSocket. It never owns a
// child process and cannot signal one. Public ConnectOverCDPTransport interface.
class SocketTransport {
  constructor(endpoint,onFailure,onSocketError=()=>{}) {
    this.endpoint=endpoint;this.onFailure=onFailure;this.onSocketError=onSocketError;this.socket=null;this.closed=false;this.closeRequested=false;
    this.queue=[];this.queuedBytes=0;this._onmessage=null;this._onclose=null;this.closeNotified=false;
    this.protocolFailure=null;this.closeEventObserved=false;
  }
  set onmessage(handler) {
    this._onmessage=handler;
    if(handler) {const queued=this.queue;this.queue=[];this.queuedBytes=0;for(const item of queued)handler(item);}
  }
  get onmessage(){return this._onmessage;}
  set onclose(handler){this._onclose=handler;if(handler&&this.closed)this.notifyClose();}
  get onclose(){return this._onclose;}
  notifyClose(){if(this._onclose&&!this.closeNotified){this.closeNotified=true;this._onclose('Owned socket disconnected');}}
  fail(message,kind='protocol') {this.protocolFailure=message;this.onFailure(message,kind);this.close();}
  async connect(timeout) {
    this.socket=new WebSocket(this.endpoint.url);
    const ready=new Promise((resolve,reject)=>{
      this.socket.addEventListener('open',resolve,{once:true});
      this.socket.addEventListener('error',()=>reject(Error('Owned socket connection failed')),{once:true});
      this.socket.addEventListener('close',()=>reject(Error('Owned socket closed during connection')),{once:true});
    });
    this.socket.addEventListener('message',event=>{
      try {
        assert.equal(typeof event.data,'string','Unexpected binary protocol message');
        const bytes=Buffer.byteLength(event.data);assert.ok(bytes<=MAX_MESSAGE,'Protocol message bound exceeded');
        const value=JSON.parse(event.data);
        if(this._onmessage)this._onmessage(value);
        else {this.queuedBytes+=bytes;assert.ok(this.queue.length<128&&this.queuedBytes<=MAX_MESSAGE,'Protocol queue bound exceeded');this.queue.push(value);}
      }catch(_error){this.fail('Owned protocol message rejected');}
    });
    this.socket.addEventListener('close',()=>{this.closeEventObserved=true;this.closed=true;this.notifyClose();});
    this.socket.addEventListener('error',()=>{
      // Retain even deliberate-close errors as observations. Only this actual
      // socket event has the transport category; protocol failures never do.
      this.onSocketError({controller_close_requested:this.closeRequested});
      if(!this.closeRequested)this.fail('Owned socket transport failed','socket-error');
    });
    try {await bounded(ready,timeout,'Owned socket connection deadline');}
    catch(_error){this.close();throw Error('Owned socket connection failed or timed out');}
  }
  send(message) {
    assert.ok(this.socket?.readyState===WebSocket.OPEN&&!this.closed,'Owned socket unavailable');
    const forbidden=new Set(['Browser.close','Browser.crash','Target.closeTarget','Target.createTarget',
      'Target.disposeBrowserContext','Page.crash','Runtime.terminateExecution']);
    if(forbidden.has(message.method)||message.method==='Security.setIgnoreCertificateErrors'&&message.params?.ignore===true) {
      this.fail('Prohibited lifecycle/security protocol method: '+message.method);
      throw Error('Prohibited lifecycle/security protocol method');
    }
    const data=JSON.stringify(message);assert.ok(Buffer.byteLength(data)<=MAX_MESSAGE,'Protocol outbound bound exceeded');
    this.socket.send(data);
  }
  close() {
    this.closeRequested=true;
    if(this.closed)return;
    this.closed=true;
    // Native WebSocket.close is a client socket handshake, never an app command.
    try {this.socket?.close(1000,'Controller disconnect');}catch(_error){/* retain blocked close evidence */}
    this.notifyClose();
  }
  closeEvidence() {
    // Only fixed state/boolean facts: no endpoint, close reason or event payload.
    // Adapter closure can precede the actual WebSocket handshake.
    return {socket_present:!!this.socket,
      ready_state:this.socket?(['CONNECTING','OPEN','CLOSING','CLOSED'][this.socket.readyState]||'UNKNOWN'):null,
      controller_close_requested:this.closeRequested,close_event_observed:this.closeEventObserved};
  }
  async settleClose(timeout=1000) {
    this.close();
    // The actual close event may precede this wait even if the runtime later
    // reports CLOSING. Use the same event proof as the waiter below, never the
    // adapter's eager closed flag or the application's process-exit result.
    if(this.closeEventObserved||!this.socket||this.socket.readyState===WebSocket.CLOSED)return true;
    try {await bounded(new Promise(resolve=>this.socket.addEventListener('close',resolve,{once:true})),timeout,'Socket close deadline');return true;}
    catch(_error){return false;}
  }
}

class MainInspector {
  constructor(transport,onFailure) {
    this.transport=transport;this.onFailure=onFailure;this.nextId=0;this.pending=new Map();
    this.context=null;this.contextInvalid=false;this.closed=false;
    transport.onmessage=message=>this.receive(message);
    transport.onclose=()=>{this.closed=true;this.rejectPending('Main context disconnected');};
  }
  rejectPending(message) {for(const item of this.pending.values())item.reject(Error(message));this.pending.clear();}
  receive(message) {
    if(message.method==='Runtime.executionContextCreated'&&message.params?.context?.auxData?.isDefault) {
      const id=message.params.context.id;
      if(this.context!==null&&this.context!==id){this.contextInvalid=true;this.rejectPending('Main context replaced');this.onFailure('Main context replaced');}
      else if(!this.contextInvalid)this.context=id;
    }
    if(message.method==='Runtime.executionContextsCleared'||message.method==='Runtime.executionContextDestroyed'&&message.params?.executionContextId===this.context) {
      this.contextInvalid=true;this.rejectPending('Main context invalidated');
    }
    if(!message.id)return;
    const item=this.pending.get(message.id);if(!item)return;this.pending.delete(message.id);
    if(message.error||message.result?.exceptionDetails)item.reject(Error('Main evaluation failed; details withheld'));
    else item.resolve(message.result);
  }
  async request(method,params,timeout) {
    assert.ok(!this.closed,'Main context disconnected');
    const id=++this.nextId;
    const response=new Promise((resolve,reject)=>this.pending.set(id,{resolve,reject}));
    try {this.transport.send({id,method,params});return await bounded(response,timeout,'Main operation deadline; no mutation retry');}
    finally {this.pending.delete(id);}
  }
  async initialize(timeout) {
    const end=Date.now()+timeout;await this.request('Runtime.enable',{},timeout);
    while(this.context===null&&!this.contextInvalid&&!this.closed&&Date.now()<end)await delay(25);
    assert.ok(this.context!==null&&!this.contextInvalid&&!this.closed,'Default main context unavailable');
  }
  async evaluate(fn,arg,timeout) {
    assert.equal(typeof fn,'function');assert.ok(this.context!==null&&!this.contextInvalid&&!this.closed,'Default main context unavailable');
    const payload=arg===undefined?'undefined':JSON.stringify(arg);
    const result=await this.request('Runtime.evaluate',{
      expression:`(${fn.toString()})(require('electron'),${payload})`,contextId:this.context,
      includeCommandLineAPI:true,awaitPromise:true,returnByValue:true,
    },timeout);
    assert.ok(result?.result&&!result.result.objectId,'Expected by-value main evaluation');
    if(result.result.type==='undefined')return undefined;
    assert.ok(Object.hasOwn(result.result,'value'),'Main result is not JSON-safe');return result.result.value;
  }
}

function preparedRuntimeArguments(prepared,{bundle,userData,generation}) {
  assert.ok(prepared&&prepared.bundle===bundle&&prepared.generation===generation,'Prepared runtime identity differs');
  const args=prepared.args;
  assert.ok(Array.isArray(args)&&args.length===7&&
    args[0]==='/usr/bin/open'&&args[1]==='-n'&&args[2]==='-a'&&args[3]===bundle&&args[4]==='--args'&&
    args[5]===`--user-data-dir=${userData}`&&
    typeof args[6]==='string'&&/^--disco-runtime-admission=[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(args[6]),
    'Prepared runtime requires exact profile and one admission; no extra launch options');
  return args.slice(5);
}

class OwnedApplication {
  constructor({bundle,userData,env,owner,budget,preparedRuntime,generation}) {
    Object.assign(this,{bundle,userData,env,owner,budget,preparedRuntime,generation});
    this.child=null;this.endpoints={};this.errors=[];this.lines=[];this.logBytes=0;this.streamBuffers={stdout:'',stderr:''};
    this.nodeTransport=null;this.rendererTransport=null;this.inspector=null;this.browser=null;this.attached=false;
    this.waitingForDebugger=false;this.quitRequested=false;this.quitDelivered=false;this.exit=null;
    this.quitTransportErrors=[];this.socketErrorObservations=[];this.firstDisconnect=null;
  }
  fail(message){if(this.errors.length<20)this.errors.push(safeMessage(message));}
  assertHealthy(){assert.deepEqual([...this.errors,...this.quitTransportErrors.map(row=>row.message)],[],'Owned launcher observation incomplete');}
  observeSocketError(channel,observation) {
    if(this.socketErrorObservations.length>=20){this.fail('Owned socket error observation bound exceeded');return;}
    this.socketErrorObservations.push({channel,phase:this.quitDelivered?'delivered':this.quitRequested?'requested':'work',
      controller_close_requested:observation.controller_close_requested===true});
    // A controller socket close is not an application Quit request. Preserve
    // an earlier error even when it followed that close; ordinary unexpected
    // socket failures already record this permanent failure before closing.
    if(!this.quitRequested&&observation.controller_close_requested===true&&
       !this.errors.includes('Owned socket transport failed'))this.fail('Owned socket transport failed');
  }
  transportFailure(channel,message,kind) {
    if(kind==='socket-error'&&message==='Owned socket transport failed'&&this.quitRequested) {
      if(this.quitTransportErrors.length>=20){this.fail('Owned Quit transport error bound exceeded');return;}
      this.quitTransportErrors.push({channel,message,phase:this.quitDelivered?'delivered':'requested'});
    }else this.fail(message);
  }
  markQuitRequested() {assert.equal(this.quitRequested,false,'Ordinary Quit cannot be retried');this.quitRequested=true;}
  assertQuitHealthy() {
    // Acceptance calls this only after its independent process, admission and
    // native clean-shutdown checks. These observations never prove exit alone.
    assert.equal(this.quitDelivered,true,'Ordinary Quit delivery unconfirmed');
    assert.ok(this.exit&&this.exit.code===0&&this.exit.signal===null,'Ordinary Quit requires an actual successful owned exit');
    assert.deepEqual(this.errors,[],'Owned launcher observation incomplete');
  }
  readChunk(stream,chunk) {
    // Retain no raw chunks, partial lines, URLs or arbitrary exception details.
    const combined=this.streamBuffers[stream]+chunk.toString();
    if(Buffer.byteLength(combined)>65536){this.streamBuffers[stream]='';this.fail('Owned output line bound exceeded');return;}
    const pieces=combined.split('\n');this.streamBuffers[stream]=pieces.pop();
    for(const line of pieces) {
      try {
        if(stream==='stderr') {
          const match=line.trim().match(/^(Debugger|DevTools) listening on (.*)$/);
          if(match) {
            const kind=match[1]==='Debugger'?'node':'renderer';
            assert.ok(!this.endpoints[kind],'Duplicate debugger announcement');
            const endpoint=parseEndpoint(match[2],kind);
            assert.ok(!Object.values(this.endpoints).some(value=>value.port===endpoint.port),'Duplicate debug port');
            this.endpoints[kind]=endpoint;
          }
          if(line.includes('Waiting for the debugger to disconnect...')) {
            this.waitingForDebugger=true;this.nodeTransport?.close();
          }
        }
        // Do not persist arbitrary child output: retain only redacted line counts.
        this.logBytes+=Buffer.byteLength(line);assert.ok(this.logBytes<=4*1024*1024,'Owned output bound exceeded');
        if(this.lines.length<64)this.lines.push({stream,bytes:Buffer.byteLength(line),content:'[owned app output withheld]'});
      }catch(_error){this.fail('Owned output/endpoint validation failed');}
    }
  }
  async start() {
    assert.equal(this.child,null,'No relaunch within an owned adapter');
    const startupTimeout=this.budget(45000);
    assert.ok(Number.isFinite(startupTimeout)&&startupTimeout>0&&startupTimeout<=45000,'Bounded owned startup budget required');
    const end=Date.now()+startupTimeout;
    const admission=this.preparedRuntime?preparedRuntimeArguments(this.preparedRuntime,{bundle:this.bundle,userData:this.userData,generation:this.generation}):[`--user-data-dir=${this.userData}`];
    this.child=spawn(path.join(this.bundle,'Contents/MacOS/Disco'),[
      '--inspect=127.0.0.1:0','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',...admission],
      {shell:false,detached:true,env:this.env,stdio:['ignore','pipe','pipe']});
    this.child.on('error',()=>this.fail('Owned process failed to start'));
    this.child.once('exit',(code,signal)=>{this.exit={code,signal:signal||null};});
    for(const stream of ['stdout','stderr'])this.child[stream].on('data',chunk=>this.readChunk(stream,chunk));
    assert.ok(Number.isInteger(this.child.pid),'Owned process PID unavailable');
    await this.owner.start(this.child.pid,{timeout:end-Date.now()});this.rootCreated=this.owner.rootCreated;
    assert.ok(Date.now()<end,'Owned startup deadline reached after process proof');
    while(!this.endpoints.node||!this.endpoints.renderer) {
      this.assertHealthy();assert.ok(!this.exit,'Owned process exited before attach');
      const remaining=end-Date.now();
      assert.ok(remaining>0,'Both owned debug listeners unavailable; normal recovery required');await delay(Math.min(25,remaining));
    }
    this.assertHealthy();assert.ok(Date.now()<end,'Owned startup deadline reached before listener proof');
    await this.owner.verifyDebugListeners([this.endpoints.node,this.endpoints.renderer].map(({host,port})=>({host,port})));
    this.nodeTransport=new SocketTransport(this.endpoints.node,(message,kind)=>this.transportFailure('node',message,kind),
      observation=>this.observeSocketError('node',observation));
    await this.nodeTransport.connect(this.budget(10000));
    this.inspector=new MainInspector(this.nodeTransport,message=>this.fail(message));
    await this.inspector.initialize(this.budget(10000));
    await this.owner.verifyDebugListeners([this.endpoints.node,this.endpoints.renderer].map(({host,port})=>({host,port})));
    this.rendererTransport=new SocketTransport(this.endpoints.renderer,(message,kind)=>this.transportFailure('renderer',message,kind),
      observation=>this.observeSocketError('renderer',observation));
    await this.rendererTransport.connect(this.budget(10000));
    const {chromium}=require('playwright');
    this.browser=await chromium.connectOverCDP(this.rendererTransport,{noDefaults:true,
      artifactsDir:path.join(this.userData,'acceptance-artifacts'),timeout:this.budget(20000)});
    this.assertHealthy();this.attached=true;
  }
  process(){return this.child;}
  evaluate(fn,arg,options={}) {
    assert.ok(this.inspector,'Main quit/evaluation channel unavailable; normal recovery required');
    return this.inspector.evaluate(fn,arg,options.timeout??this.budget(20000));
  }
  async firstWindow({timeout,projectName}={}) {
    this.assertHealthy();
    // The scientific document may be an attached WebContentsView. Bind its
    // exact CDP identity and visible attachment, never a URL or page ordering.
    const page=await waitForRenderer(this,{timeout,projectName,diagnostics:false,
      pagesContext:{pages:()=>this.browser.contexts().flatMap(context=>context.pages())}});
    this.assertHealthy();return page;
  }
  async verifyRendererSecurity(page) {
    const id=await rendererId(this,page);
    assert.equal(rendererOwner(await rendererSnapshot(this))?.id,id,'Scientific renderer attachment changed');
    const preferences=await this.evaluate(({webContents},id)=>{
      const contents=webContents.fromId(id);
      if(!contents||contents.isDestroyed())return null;
      const value=contents.getLastWebPreferences();
      return {sandbox:value.sandbox,contextIsolation:value.contextIsolation,nodeIntegration:value.nodeIntegration,webSecurity:value.webSecurity};
    },id);
    assert.deepEqual(preferences,{sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true});
    assert.equal(rendererOwner(await rendererSnapshot(this))?.id,id,'Scientific renderer attachment changed');
    this.assertHealthy();return preferences;
  }
  async captureFailurePage(page,{timeout=5000}={}) {
    const end=Date.now()+timeout;
    const remaining=()=>{assert.ok(Date.now()<end,'Failure diagnostic deadline');return Math.max(1,end-Date.now());};
    const within=promise=>bounded(promise,remaining(),'Failure diagnostic deadline');
    assert.ok(page&&!page.isClosed()&&this.browser?.contexts().some(context=>context.pages().includes(page)),
      'Failure diagnostics require the bound owned page');
    // Explicit diagnostic deadline works after work-budget expiry. No navigation,
    // page discovery fallback, arbitrary main expression or scientific write.
    const application={evaluate:(fn,arg)=>this.evaluate(fn,arg,{timeout:remaining()})};
    await waitForRenderer(application,{timeout:remaining(),diagnostics:false,pagesContext:{pages:()=>[page]}});
    const id=await within(rendererId(application,page));
    const attached=async()=>assert.equal(rendererOwner(await within(rendererSnapshot(application)))?.id,id,
      'Failure diagnostic renderer attachment changed');
    await attached();
    const dom=await within(page.evaluate(()=>{
      if(document.visibilityState!=='visible')throw Error('Failure diagnostic page is hidden');
      const raw=document.body?.innerText||'';
      const clean=(value,limit)=>String(value||'').replace(/\b(?:wss?|https?):\/\/\S+/gi,'[URL withheld]').slice(0,limit);
      const controls=[...document.querySelectorAll('button,[role="button"],input,select,textarea,[role="dialog"],h1,h2')]
        .filter(element=>{const bounds=element.getBoundingClientRect(),style=getComputedStyle(element);
          return bounds.width>0&&bounds.height>0&&style.visibility!=='hidden'&&style.display!=='none';})
        .slice(0,100).map(element=>({tag:clean(element.tagName,100),role:clean(element.getAttribute('role'),100),
          label:clean(element.getAttribute('aria-label'),300),text:clean(element.innerText,300),
          disabled:element.disabled===true,current:clean(element.getAttribute('aria-current'),100)}));
      return {title:clean(document.title,300),visibility:document.visibilityState,text:clean(raw,16000),controls};
    }));
    await attached();
    // Failure pixels are never collected: arbitrary canvas/input content cannot
    // be made endpoint-free by inspecting DOM text. Named workflow captures use
    // their existing separate success path.
    return {renderer_id:id,dom};
  }
  markQuitDelivered() {
    assert.equal(this.quitRequested,true,'Ordinary Quit was not requested');
    this.quitDelivered=true;this.nodeTransport?.close();this.rendererTransport?.close();
  }
  async disconnect() {
    const rows=await Promise.all(Object.entries({node:this.nodeTransport,renderer:this.rendererTransport})
      .filter(([,transport])=>transport).map(async([channel,transport])=>{
        const settled_closed=await transport.settleClose();
        return [channel,{settled_closed,...transport.closeEvidence()}];
      }));
    const result={instrumentation_sockets_closed:rows.every(([,row])=>row.settled_closed),
      application_exit_not_implied:true,channels:Object.fromEntries(rows)};
    // Keep one bounded snapshot before a caller can reject failed closure. A
    // later cleanup observation or receipt consumer cannot rewrite that result.
    this.firstDisconnect??=JSON.parse(JSON.stringify(result));
    return result;
  }
  evidence() {return {pid:this.child?.pid,anchored_created:this.rootCreated,
    endpoint_hashes:Object.fromEntries(Object.entries(this.endpoints).map(([kind,value])=>[kind,{sha256:value.sha256,host:value.host,port:value.port}])),
    errors:[...this.errors],quit_requested:this.quitRequested,quit_delivered:this.quitDelivered,
    provisional_quit_transport_errors:this.quitTransportErrors.map(row=>({...row})),socket_error_observations:this.socketErrorObservations.map(row=>({...row})),output_lines:this.lines,output_bytes:this.logBytes,exit:this.exit,
    first_instrumentation_disconnect:JSON.parse(JSON.stringify(this.firstDisconnect)),
    instrumentation_socket_states:Object.fromEntries(Object.entries({node:this.nodeTransport,renderer:this.rendererTransport})
      .filter(([,transport])=>transport).map(([channel,transport])=>[channel,transport.closeEvidence()])),
    main_attached:!!this.inspector,renderer_attached:this.attached,waiting_for_debugger:this.waitingForDebugger};}
}
module.exports={OwnedApplication,safeMessage,preparedRuntimeArguments};

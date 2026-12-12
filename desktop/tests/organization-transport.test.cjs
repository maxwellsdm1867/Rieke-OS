'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {createRequire}=require('node:module'),{test}=require('node:test');
function fixture({opens=true,finishes=true,closeError=true}={}) {
  class Socket extends EventTarget {
    static OPEN=1;static CLOSED=3;
    constructor(){super();this.readyState=0;if(opens)queueMicrotask(()=>{this.readyState=1;this.dispatchEvent(new Event('open'));});}
    send(value){this.sent=JSON.parse(value);}
    close(){this.readyState=2;if(closeError)this.dispatchEvent(new Event('error'));if(finishes){this.readyState=3;this.dispatchEvent(new Event('close'));}}
  }
  const filename=path.resolve(__dirname,'../e2e/organization-owned-launcher.cjs'),moduleObject={exports:{}};
  new vm.Script(fs.readFileSync(filename,'utf8')+'\nmodule.exports.TestTransport=SocketTransport;',{filename}).runInNewContext({
    require:createRequire(filename),module:moduleObject,process,Buffer,URL,WebSocket:Socket,setTimeout,clearTimeout});
  const failures=[],transport=new moduleObject.exports.TestTransport({url:'ws://127.0.0.1:1234/inert'},message=>failures.push(message));
  return {transport,failures,Transport:moduleObject.exports.TestTransport,OwnedApplication:moduleObject.exports.OwnedApplication};
}
test('requested socket close tolerates its error event and notifies only once',async()=>{
  const f=fixture();await f.transport.connect(50);let closed=0;f.transport.onclose=()=>closed++;
  assert.equal(await f.transport.settleClose(),true);f.transport.close();assert.equal(closed,1);
  assert.deepEqual(f.failures,[]);assert.equal(f.transport.protocolFailure,null);
});
test('unexpected transport error remains a failure after subsequent cleanup',async()=>{
  const f=fixture();await f.transport.connect(50);f.transport.socket.dispatchEvent(new Event('error'));
  assert.equal(await f.transport.settleClose(),true);
  assert.deepEqual(f.failures,['Owned socket transport failed']);assert.equal(f.transport.protocolFailure,f.failures[0]);
});
test('requested close still requires an actual closed socket by the deadline',async()=>{
  const f=fixture({finishes:false});await f.transport.connect(50);
  assert.equal(await f.transport.settleClose(5),false);assert.deepEqual(f.failures,[]);
});
for(const timing of ['before-settle','during-close','while-waiting'])test('actual close event qualifies when readyState remains CLOSING: '+timing,async()=>{
  const f=fixture({finishes:false,closeError:false});await f.transport.connect(50);
  const actualClose=()=>{
    f.transport.socket.readyState=3;f.transport.socket.dispatchEvent(new Event('close'));
    f.transport.socket.readyState=2; // Reproduce a later CLOSING assignment after the real event.
  };
  if(timing==='before-settle')actualClose();
  if(timing==='during-close')f.transport.socket.close=actualClose;
  let settling=f.transport.settleClose(15);
  if(timing==='while-waiting')queueMicrotask(actualClose);
  assert.equal(await settling,true);assert.equal(f.transport.closeEvidence().ready_state,'CLOSING');
  assert.equal(f.transport.closeEvidence().close_event_observed,true);assert.deepEqual(f.failures,[]);
});
test('adapter close flag cannot substitute for a real socket close event',async()=>{
  const f=fixture({finishes:false,closeError:false});await f.transport.connect(50);f.transport.close();
  assert.equal(f.transport.closed,true);assert.equal(f.transport.closeEvidence().close_event_observed,false);
  assert.equal(await f.transport.settleClose(5),false);
});
test('closing during connection never converts failed attach into a pass',async()=>{
  const f=fixture({opens:false}),connecting=f.transport.connect(50);f.transport.close();
  await assert.rejects(connecting,/connection failed or timed out/);assert.deepEqual(f.failures,[]);
});
test('pre-request connection errors remain observable',async()=>{
  const f=fixture({opens:false}),connecting=f.transport.connect(50);f.transport.socket.dispatchEvent(new Event('error'));
  await assert.rejects(connecting,/connection failed or timed out/);
  assert.deepEqual(f.failures,['Owned socket transport failed']);
});
test('protocol and forbidden lifecycle failures are never treated as close noise',async()=>{
  const f=fixture();await f.transport.connect(50);
  assert.throws(()=>f.transport.send({method:'Browser.close'}),/Prohibited lifecycle/);
  assert.deepEqual(f.failures,['Prohibited lifecycle/security protocol method: Browser.close']);
  const g=fixture();await g.transport.connect(50);g.transport.close();
  const event=new Event('message');event.data='invalid JSON';g.transport.socket.dispatchEvent(event);
  assert.deepEqual(g.failures,['Owned protocol message rejected']);
});
test('instrumentation disconnect does not imply app exit or change its result',async()=>{
  const f=fixture();await f.transport.connect(50);const app=new f.OwnedApplication({});app.nodeTransport=f.transport;app.exit={code:7,signal:null};
  const result=await app.disconnect();assert.equal(result.application_exit_not_implied,true);assert.equal(app.exit.code,7);
});

function plain(value){return JSON.parse(JSON.stringify(value));}
test('close evidence separates adapter closure from an unresponsive socket',async()=>{
  const f=fixture({finishes:false,closeError:false});await f.transport.connect(50);
  const before=plain(f.transport.closeEvidence());
  assert.deepEqual(before,{socket_present:true,ready_state:'OPEN',controller_close_requested:false,close_event_observed:false});
  assert.equal(await f.transport.settleClose(5),false);
  assert.deepEqual(plain(f.transport.closeEvidence()),{
    socket_present:true,ready_state:'CLOSING',controller_close_requested:true,close_event_observed:false,
  });
  assert.deepEqual(before,{socket_present:true,ready_state:'OPEN',controller_close_requested:false,close_event_observed:false},'Earlier snapshots remain unchanged');
});
test('close diagnostics keep each channel outcome and exclude endpoint or event payloads',async()=>{
  const good=fixture({closeError:false}),stalled=fixture({finishes:false,closeError:false});
  await good.transport.connect(50);await stalled.transport.connect(50);
  const app=new good.OwnedApplication({});app.nodeTransport=good.transport;app.rendererTransport=stalled.transport;
  app.exit={code:0,signal:null};
  const result=plain(await app.disconnect());
  assert.equal(result.instrumentation_sockets_closed,false,'Successful app exit cannot qualify the stalled socket');
  assert.equal(result.application_exit_not_implied,true);
  assert.deepEqual(result.channels,{
    node:{settled_closed:true,socket_present:true,ready_state:'CLOSED',controller_close_requested:true,close_event_observed:true},
    renderer:{settled_closed:false,socket_present:true,ready_state:'CLOSING',controller_close_requested:true,close_event_observed:false},
  });
  const event=new Event('close');event.reason='ws://127.0.0.1/secret-endpoint';event.code=1006;
  stalled.transport.socket.readyState=3;stalled.transport.socket.dispatchEvent(event);
  assert.equal(result.channels.renderer.close_event_observed,false,'Late close cannot rewrite the failed receipt');
  assert.deepEqual(plain(app.evidence().instrumentation_socket_states),{
    node:{socket_present:true,ready_state:'CLOSED',controller_close_requested:true,close_event_observed:true},
    renderer:{socket_present:true,ready_state:'CLOSED',controller_close_requested:true,close_event_observed:true},
  });
  assert.ok(!JSON.stringify(result).includes('ws://'));assert.ok(!JSON.stringify(app.evidence()).includes('secret-endpoint'));
});
test('close evidence distinguishes a missing socket from a real closed connection',async()=>{
  const f=fixture(),app=new f.OwnedApplication({});app.nodeTransport=f.transport;
  const result=plain(await app.disconnect());
  assert.deepEqual(result.channels,{
    node:{settled_closed:true,socket_present:false,ready_state:null,controller_close_requested:true,close_event_observed:false},
  });
  assert.equal(result.instrumentation_sockets_closed,true);
});

function startupFixture({budget=45000,spawnElapsed=0,anchorElapsed=0,announce=true,anchorError=null,announceOnDelay=false,delayOvershoot=0}={}) {
  const {EventEmitter}=require('node:events'),calls={spawn:0,anchor:[],listeners:0,budgets:[],delays:[],signals:0};let now=0,app;
  const announceEndpoints=()=>{app.endpoints={node:{host:'127.0.0.1',port:1111},renderer:{host:'127.0.0.1',port:2222}};};
  const child=new EventEmitter();Object.assign(child,{pid:123,stdout:new EventEmitter(),stderr:new EventEmitter(),kill:()=>{calls.signals++;}});
  const owner={rootCreated:456,start:async(pid,options)=>{
    calls.anchor.push({pid,timeout:options?.timeout});now+=anchorElapsed;if(anchorError)throw anchorError;
    if(announce)announceEndpoints();
  },verifyDebugListeners:async()=>{calls.listeners++;throw Error('stop after verified startup budget');}};
  const filename=path.resolve(__dirname,'../e2e/organization-owned-launcher.cjs'),realRequire=createRequire(filename),moduleObject={exports:{}};
  new vm.Script(fs.readFileSync(filename,'utf8'),{filename}).runInNewContext({
    require:name=>name==='node:child_process'?{spawn:()=>{calls.spawn++;now+=spawnElapsed;return child;}}:realRequire(name),
    module:moduleObject,process,Buffer,URL,Date:{now:()=>now},
    setTimeout:(fn,ms)=>{calls.delays.push(ms);queueMicrotask(()=>{now+=ms+delayOvershoot;if(announceOnDelay)announceEndpoints();fn();});return 1;},clearTimeout:()=>{}});
  app=new moduleObject.exports.OwnedApplication({bundle:'/owned/Disco.app',userData:'/owned/profile',env:{},owner,
    budget:cap=>{calls.budgets.push(cap);return budget;}});
  return {app,calls,now:()=>now};
}
test('startup propagates the remaining outer-clipped budget to its process anchor',async()=>{
  const f=startupFixture({budget:32000,spawnElapsed:75,anchorElapsed:11000});
  await assert.rejects(f.app.start(),/stop after verified startup budget/);
  assert.deepEqual(f.calls.anchor,[{pid:123,timeout:31925}]);assert.deepEqual(f.calls.budgets,[45000]);
  assert.equal(f.calls.spawn,1);assert.equal(f.calls.listeners,1);assert.equal(f.app.rootCreated,456);
});
for(const budget of [45000,1250])test(`anchor and announcements share the same ${budget}ms startup deadline`,async()=>{
  const f=startupFixture({budget,anchorElapsed:budget-25,announce:false});
  await assert.rejects(f.app.start(),/Both owned debug listeners unavailable/);
  assert.equal(f.now(),budget);assert.equal(f.calls.anchor[0].timeout,budget);assert.equal(f.calls.listeners,0);assert.equal(f.calls.signals,0);
});
for(const delayOvershoot of [0,24])test(`announcements arriving ${delayOvershoot?'after':'at'} expiry cannot start listener proof`,async()=>{
  const f=startupFixture({budget:1250,anchorElapsed:1249,announce:false,announceOnDelay:true,delayOvershoot});
  await assert.rejects(f.app.start(),/Owned startup deadline reached before listener proof/);
  assert.deepEqual(f.calls.delays,[1]);assert.equal(f.now(),1250+delayOvershoot);
  assert.equal(f.calls.listeners,0);assert.equal(f.calls.spawn,1);assert.equal(f.calls.anchor.length,1);assert.equal(f.calls.signals,0);
});
test('announcements arriving before expiry still proceed to exact listener proof',async()=>{
  const f=startupFixture({budget:1250,anchorElapsed:1224,announce:false,announceOnDelay:true});
  await assert.rejects(f.app.start(),/stop after verified startup budget/);
  assert.deepEqual(f.calls.delays,[25]);assert.equal(f.now(),1249);assert.equal(f.calls.listeners,1);
});
test('late anchor completion cannot pass an expired startup budget with ready announcements',async()=>{
  const f=startupFixture({budget:1250,anchorElapsed:1251});
  await assert.rejects(f.app.start(),/Owned startup deadline reached after process proof/);
  assert.equal(f.calls.listeners,0);assert.equal(f.calls.spawn,1);
});
test('a failed anchor stops attach without retrying or signalling the application',async()=>{
  const f=startupFixture({anchorError:Error('ownership proof refused')});
  await assert.rejects(f.app.start(),/ownership proof refused/);
  await assert.rejects(f.app.start(),/No relaunch within an owned adapter/);
  assert.equal(f.calls.spawn,1);assert.equal(f.calls.anchor.length,1);assert.equal(f.calls.listeners,0);assert.equal(f.calls.signals,0);
});
test('invalid outer startup budgets fail before application spawn',async()=>{
  for(const budget of [0,-1,45001,NaN,Infinity,'45000']) {
    const f=startupFixture({budget});await assert.rejects(f.app.start(),/Bounded owned startup budget required/);
    assert.equal(f.calls.spawn,0);assert.equal(f.calls.anchor.length,0);
  }
});

function anchorFixture() {
  const {EventEmitter}=require('node:events'),calls={spawns:[],timers:[],intervals:0,signals:0};
  const child=new EventEmitter();Object.assign(child,{stdout:new EventEmitter(),stderr:new EventEmitter(),stdin:new EventEmitter(),kill:()=>{calls.signals++;}});
  child.stdin.end=()=>{};
  const filename=path.resolve(__dirname,'../e2e/organization-ownership.cjs'),realRequire=createRequire(filename),moduleObject={exports:{}};
  new vm.Script(fs.readFileSync(filename,'utf8'),{filename}).runInNewContext({
    require:name=>name==='node:child_process'?{spawn:(file,args,options)=>{calls.spawns.push({file,args,options});return child;}}:realRequire(name),
    module:moduleObject,process,Buffer,URL,setTimeout:(fn,ms)=>{calls.timers.push({fn,ms});return calls.timers.length;},clearTimeout:()=>{},
    setInterval:()=>{calls.intervals++;return {unref(){}};},clearInterval:()=>{}});
  const env={HOME:'/owned/home'},owner=new moduleObject.exports.OwnedProcesses({python:'/owned/python',bundle:'/owned/Disco.app',home:'/owned/home',preferences:'/owned/preferences',env});
  return {owner,child,calls,env,run:moduleObject.exports.run,complete:()=>{child.stdout.emit('data',Buffer.from(JSON.stringify({pid:123,created:456})));child.emit('close',0);}};
}
test('helpers without input receive EOF without a write to a possibly closed pipe',async()=>{
  const f=anchorFixture();
  f.child.stdin.end=()=>f.child.stdin.emit('error',Error('unexpected write'));
  const pending=f.run('git',['rev-parse','HEAD']);
  f.child.emit('close',0);
  await pending;
  assert.equal(f.calls.spawns[0].options.stdio[0],'ignore');
});
test('ownership evidence still requires successful delivery of nonempty probe input',async()=>{
  const f=anchorFixture(),input='{"pid":123}';
  let submitted;
  f.child.stdin.end=data=>{submitted=data;f.child.stdin.emit('error',Error('write EPIPE'));};
  const pending=f.run('/owned/python',[],{input});
  f.child.emit('close',0);
  await assert.rejects(pending,/write EPIPE/);
  assert.equal(f.calls.spawns[0].options.stdio[0],'pipe');
  assert.equal(submitted,input);
});
test('the anchor helper uses its explicit budget and retains exact command ownership inputs',async()=>{
  const f=anchorFixture(),pending=f.owner.start(123,{timeout:32000});
  assert.equal(f.calls.spawns.length,1);assert.deepEqual(f.calls.timers.map(row=>row.ms),[32000]);
  const command=f.calls.spawns[0];assert.equal(command.file,'/owned/python');
  assert.deepEqual(Array.from(command.args.slice(0,3)),['-I','-B','-c']);
  assert.deepEqual(Array.from(command.args.slice(4)),['123',String(process.pid),'/owned/Disco.app/Contents/MacOS/Disco']);
  assert.equal(command.options.env,f.env);assert.equal(f.calls.intervals,0);
  f.complete();await pending;assert.equal(f.owner.rootPid,123);assert.equal(f.owner.rootCreated,456);assert.equal(f.calls.intervals,1);
});
test('invalid or absent anchor budgets fail before the helper can spawn',async()=>{
  for(const timeout of [undefined,0,-1,45001,NaN,Infinity,'45000']) {
    const f=anchorFixture();await assert.rejects(f.owner.start(123,{timeout}),/Bounded process anchor timeout required/);
    assert.equal(f.calls.spawns.length,0);assert.equal(f.calls.intervals,0);
  }
});
test('helper expiry never accepts late anchor output or starts observation',async()=>{
  const f=anchorFixture(),pending=f.owner.start(123,{timeout:1250});
  f.calls.timers[0].fn();await assert.rejects(pending,/Owned helper deadline; process not signalled/);
  f.complete();await Promise.resolve();
  assert.equal(f.owner.rootPid,0);assert.equal(f.owner.rootCreated,0);assert.equal(f.calls.intervals,0);
  assert.equal(f.calls.spawns.length,1);assert.equal(f.calls.signals,0);
});

async function quitTransportFixture() {
  const f=fixture(),app=new f.OwnedApplication({});
  const make=channel=>new f.Transport({url:'ws://127.0.0.1:1234/inert'},
    (message,kind)=>app.transportFailure(channel,message,kind),observation=>app.observeSocketError(channel,observation));
  app.nodeTransport=make('node');app.rendererTransport=make('renderer');
  await app.nodeTransport.connect(50);await app.rendererTransport.connect(50);
  return {app};
}
test('socket errors during requested Quit remain provisional until a successful owned exit',async()=>{
  const {app}=await quitTransportFixture();app.markQuitRequested();
  app.rendererTransport.socket.dispatchEvent(new Event('error'));
  assert.throws(()=>app.assertHealthy(),/observation incomplete/);
  assert.equal(app.evidence().provisional_quit_transport_errors.length,1);
  assert.equal(app.evidence().socket_error_observations[0].phase,'requested');
  assert.throws(()=>app.assertQuitHealthy(),/delivery unconfirmed/);
  app.markQuitDelivered();assert.throws(()=>app.assertQuitHealthy(),/actual successful owned exit/);
  app.exit={code:1,signal:null};assert.throws(()=>app.assertQuitHealthy(),/actual successful owned exit/);
  app.exit={code:0,signal:'SIGTERM'};assert.throws(()=>app.assertQuitHealthy(),/actual successful owned exit/);
  app.exit={code:0,signal:null};app.assertQuitHealthy();
  assert.equal(app.evidence().provisional_quit_transport_errors.length,1,'Exit cannot erase the observation');
});
test('Quit delivery deliberately closes both controller sockets and records their close errors',async()=>{
  const {app}=await quitTransportFixture();app.markQuitRequested();app.markQuitDelivered();
  assert.equal(app.nodeTransport.closeRequested,true);assert.equal(app.rendererTransport.closeRequested,true);
  assert.equal(app.evidence().socket_error_observations.length,2);
  assert.ok(app.evidence().socket_error_observations.every(row=>row.phase==='delivered'&&row.controller_close_requested));
  assert.equal(app.evidence().provisional_quit_transport_errors.length,0);
  app.exit={code:0,signal:null};app.assertQuitHealthy();
});
test('pre-request and protocol failures remain fatal through otherwise clean Quit',async()=>{
  for(const fault of ['early-socket','forbidden-method','malformed-message']) {
    const {app}=await quitTransportFixture();
    if(fault==='early-socket')app.rendererTransport.socket.dispatchEvent(new Event('error'));
    app.markQuitRequested();
    if(fault==='forbidden-method')assert.throws(()=>app.rendererTransport.send({method:'Browser.close'}),/Prohibited lifecycle/);
    if(fault==='malformed-message'){const event=new Event('message');event.data='bad JSON';app.rendererTransport.socket.dispatchEvent(event);}
    app.markQuitDelivered();app.exit={code:0,signal:null};assert.throws(()=>app.assertQuitHealthy(),/observation incomplete/);
    assert.equal(app.errors.length,1);assert.equal(app.evidence().provisional_quit_transport_errors.length,0);
  }
});
test('Quit cannot be marked delivered or requested again without its original request',()=>{
  const f=fixture(),app=new f.OwnedApplication({});assert.throws(()=>app.markQuitDelivered(),/not requested/);
  app.markQuitRequested();assert.throws(()=>app.markQuitRequested(),/cannot be retried/);
});

test('protocol errors after delivered Quit are still permanent failures',async()=>{
  const {app}=await quitTransportFixture();app.markQuitRequested();app.markQuitDelivered();
  const event=new Event('message');event.data='bad JSON';app.rendererTransport.socket.dispatchEvent(event);
  app.exit={code:0,signal:null};assert.throws(()=>app.assertQuitHealthy(),/observation incomplete/);
  assert.equal(app.errors[0],'Owned protocol message rejected');
});
test('Quit observation categories cannot promote arbitrary failures or overflow to success',()=>{
  for(const [message,kind] of [['Owned socket transport failed','protocol'],['Main evaluation failed','socket-error']]) {
    const f=fixture(),app=new f.OwnedApplication({});app.markQuitRequested();app.transportFailure('node',message,kind);
    app.markQuitDelivered();app.exit={code:0,signal:null};assert.throws(()=>app.assertQuitHealthy(),/observation incomplete/);
    assert.equal(app.evidence().provisional_quit_transport_errors.length,0);
  }
  const f=fixture(),app=new f.OwnedApplication({});app.markQuitRequested();
  for(let i=0;i<21;i++)app.observeSocketError('renderer',{controller_close_requested:false});
  app.markQuitDelivered();app.exit={code:0,signal:null};assert.throws(()=>app.assertQuitHealthy(),/observation incomplete/);
  assert.equal(app.evidence().socket_error_observations.length,20);
});

for(const route of ['controller-close','debugger-wait'])test('pre-Quit socket errors after requested closure remain permanent: '+route,async()=>{
  const {app}=await quitTransportFixture();
  if(route==='controller-close')app.nodeTransport.close();
  else app.readChunk('stderr',Buffer.from('Waiting for the debugger to disconnect...\n'));
  const observations=app.evidence().socket_error_observations;
  assert.equal(observations.length,1);assert.equal(observations[0].phase,'work');
  assert.equal(observations[0].controller_close_requested,true);
  assert.equal(app.errors.length,1,'The actual pre-request socket error must be a permanent failure');
  assert.equal(app.evidence().provisional_quit_transport_errors.length,0);
  app.markQuitRequested();app.markQuitDelivered();app.exit={code:0,signal:null};
  assert.throws(()=>app.assertQuitHealthy(),/observation incomplete/);
  assert.equal(app.errors.length,1,'Subsequent requested close must not duplicate or erase the failure');
});

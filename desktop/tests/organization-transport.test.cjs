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
  return {transport,failures,OwnedApplication:moduleObject.exports.OwnedApplication};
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

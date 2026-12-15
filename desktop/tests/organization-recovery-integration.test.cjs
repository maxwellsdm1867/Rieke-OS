'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {compileFunction}=require('node:vm');
const {createRequire}=require('node:module');
const fs=require('node:fs');
const path=require('node:path');
const file=path.resolve(__dirname,'../e2e/organization-acceptance.e2e.cjs');
const {Acceptance,gateVersion,verifyRecoveryInputs}=compileFunction(fs.readFileSync(file,'utf8')+
  '\nreturn {Acceptance,gateVersion,verifyRecoveryInputs};',['require','module','__dirname'])(createRequire(file),{exports:{}},path.dirname(file));
const {SCENARIO,AUTHORITY}=require('../e2e/organization-recovery-control.cjs');
const gate={format:'disco-organization-execution-gate',scenario:SCENARIO,version:8,control_authority:[...AUTHORITY]};
test('v8 can recover only after a separate first quit, without a second import',()=>{
  const r=new Acceptance({scenario:SCENARIO});
  assert.deepEqual(r.receipt.checks.map(x=>x.name),['preflight','clone','launch','project','interrupted-import',
    'first-quit','recovery-reopen','pages','tree-selection','trace','group-save','export','readback',
    'verify-tags','final-quit','immutability']);
  assert.ok(r.recovery&&!r.barrier&&!r.writer&&!r.mask);
  assert.equal(r.receipt.format,'disco-organization-interrupted-recovery');
  gateVersion(gate);
});
for(const [key,value] of [['version',7],['version',9],['scenario','import-barrier-feasibility-v1'],
  ['control_authority',AUTHORITY.slice(0,2)],['control_authority',[...AUTHORITY,'extra']]])
  test('v8 refuses mixed authority '+key+' '+value,()=>assert.throws(()=>gateVersion({...gate,[key]:value})));
test('prior pair and exact runtime inventory required',async()=>{
  for(const pair of [undefined,[],[{}],[{},{}]])
    await assert.rejects(verifyRecoveryInputs({...gate,recovery_files:{},recovery_prerequisites:pair}));
});
test('ordinary gate cannot enter v8 cleanup or recovery proof',async()=>{
  const a=new Acceptance({});
  await assert.rejects(a.recoveryReopen());
});
test('an additional submission is a permanent failure',()=>{
  const a=new Acceptance({scenario:SCENARIO});
  a.observeWriter({}, {method:()=>'POST'},new URL('http://127.0.0.1/api/imports'),new WeakMap());
  assert.deepEqual(a.receipt.failures,[{kind:'unexpected-writer-import'}]);
});

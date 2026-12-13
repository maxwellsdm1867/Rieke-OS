'use strict';
// Execute the observer's real Python functions over controlled process facts.
// No host process inspection, application launch or signal is performed.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {spawnSync}=require('node:child_process'),{createRequire}=require('node:module'),{test}=require('node:test');
const filename=path.resolve(__dirname,'../e2e/organization-ownership.cjs'),moduleObject={exports:{}};
new vm.Script(fs.readFileSync(filename,'utf8')+'\nmodule.exports.TestProbe=PROBE;',{filename}).runInNewContext({
  require:createRequire(filename),module:moduleObject,process,Buffer,setTimeout,clearTimeout,setInterval,clearInterval});

function observe(mode){
  const script=String.raw`
import ast, hashlib, json, os, sys, types
mode=sys.argv[1]
class Gone(Exception):pass
class Zombie(Gone):pass
class Denied(Exception):pass
clock=0.; births=[]; reads=[]; sleeps=[]
expected={'pid':123,'ppid':50,'create_time':1000.}
executable='/owned/Disco.app/python'
environment={'HOME':'/owned/home','RIEKE_PREFERENCES_DIR':'/owned/home/.rieke-os','SECRET':'secret-environment-value'}
class Proc:
    pid=123
    def __init__(self,number):
        self.number=number
        if mode=='changed-pid' and number:self.pid=124
    def create_time(self):return 1001. if mode=='reused-pid' and self.number else 1000.
    def ppid(self):return 51 if mode=='changed-parent' and self.number else 50
    def uids(self):
        if mode=='unavailable-field' and self.number:raise Denied('secret-error-value')
        return types.SimpleNamespace(real=os.getuid()+(1 if mode=='changed-uid' and self.number else 0))
    def exe(self):
        changed=mode=='changed-executable' and self.number or mode=='changed-after-read' and self.number>=2
        return '/foreign/executable' if changed else executable
    def environ(self):
        global clock
        reads.append(self.number)
        if mode=='initial-zombie' and not self.number or mode=='retry-zombie' and self.number:
            raise Zombie('secret-error-value')
        if mode=='unchanged':return environment
        if not self.number:
            if mode=='permission-then-exit':raise PermissionError('secret-error-value')
            raise Denied('secret-error-value')
        if mode=='environment-only-gone':raise Gone('secret-error-value')
        if mode in ('retry-success','changed-after-read','exit-after-read','late-success'):
            if mode=='late-success':clock+=.251
            return environment
        raise Denied('secret-error-value')
def process(pid):
    global clock
    assert pid==123
    number=len(births)+1;births.append(number)
    if mode=='late-absence':
        clock+=.251
        raise Gone('secret-error-value')
    if mode in ('denied-then-exit','permission-then-exit') or mode in ('exit-after-denial','exit-after-read') and number==2:
        raise Gone('secret-error-value')
    if mode=='fresh-zombie':raise Zombie('secret-error-value')
    if mode=='unavailable-process':raise Denied('secret-error-value')
    return Proc(number)
def sleep(seconds):
    global clock
    assert 0<seconds<=.01
    sleeps.append(seconds);clock+=seconds
psutil=types.SimpleNamespace(Process=process,NoSuchProcess=Gone,ZombieProcess=Zombie,AccessDenied=Denied)
time=types.SimpleNamespace(monotonic=lambda:clock,sleep=sleep)
source=ast.parse(sys.stdin.read())
names={'stable','observed_environment','isolated'}
nodes=[node for node in source.body if isinstance(node,ast.FunctionDef) and node.name in names]
assert {node.name for node in nodes}==names
exec(compile(ast.Module(body=nodes,type_ignores=[]),'actual-owned-environment-policy','exec'))
try:
    actual=observed_environment(Proc(0),expected,executable)
    assert actual==environment
    result={'status':'observed','actual_environment_verified':True}
except Zombie:
    raise AssertionError('Zombie must never use the vanished-process path')
except Gone:
    result={'status':'vanished'}
except RuntimeError as error:
    text=str(error)
    prefix='Owned environment observation unconfirmed: '
    assert text.startswith(prefix) and len(text)<1024
    assert 'secret-environment-value' not in text and 'secret-error-value' not in text
    detail=json.loads(text[len(prefix):])
    assert set(detail)=={'stage','pid','created','ppid','uid','executable_sha256','error_type','attempts'}
    assert detail['pid']==123 and detail['created']==1000. and detail['ppid']==50 and detail['uid']==os.getuid()
    assert detail['executable_sha256']==hashlib.sha256(executable.encode()).hexdigest()
    result={'status':'unconfirmed','detail':detail}
result.update(elapsed=clock,fresh_processes=len(births),environment_reads=reads,sleeps=sleeps)
print(json.dumps(result))
`;
  const result=spawnSync(process.env.DISCO_TEST_PYTHON||'python3',['-I','-B','-c',script,mode],{
    input:moduleObject.exports.TestProbe,encoding:'utf8',timeout:10000});
  assert.ifError(result.error);assert.equal(result.status,0,result.stderr);
  assert.ok(!result.stdout.includes('secret-'));assert.equal(result.stderr,'');
  return JSON.parse(result.stdout);
}

test('unchanged actual environment and freshly reverified retry retain isolation evidence',()=>{
  const ordinary=observe('unchanged');assert.equal(ordinary.status,'observed');
  assert.equal(ordinary.fresh_processes,0);assert.deepEqual(ordinary.environment_reads,[0]);
  const retry=observe('retry-success');assert.equal(retry.status,'observed');
  assert.equal(retry.fresh_processes,2);assert.deepEqual(retry.environment_reads,[0,1]);
});
for(const mode of ['denied-then-exit','permission-then-exit','exit-after-denial','exit-after-read'])
  test('only fresh absence permits the existing vanished path: '+mode,()=>{
    const result=observe(mode);assert.equal(result.status,'vanished');assert.ok(result.fresh_processes>=1);
  });
for(const mode of ['changed-pid','reused-pid','changed-parent','changed-uid','changed-executable','changed-after-read',
    'unavailable-process','unavailable-field','initial-zombie','retry-zombie','fresh-zombie','environment-only-gone'])
  test('environment recovery refuses '+mode,()=>{
    const result=observe(mode);assert.equal(result.status,'unconfirmed');assert.equal(result.sleeps.length,0);
  });
test('persistent live denial has one 250ms budget and retains a typed failed observation',()=>{
  const result=observe('persistent-denial');assert.equal(result.status,'unconfirmed');
  assert.equal(result.detail.stage,'environment-deadline');
  assert.equal(result.detail.error_type,'Denied');assert.ok(result.detail.attempts>=1&&result.detail.attempts<=25);
  assert.ok(result.elapsed>=.25&&result.elapsed<=.250001);assert.ok(result.sleeps.length<=25);
  assert.ok(result.environment_reads.slice(1).every(value=>value>0));
});
test('a late successful syscall cannot pass the environment deadline',()=>{
  const result=observe('late-success');assert.equal(result.status,'unconfirmed');
  assert.equal(result.detail.stage,'environment-deadline');assert.equal(result.sleeps.length,0);
});
test('late disappearance cannot turn an expired observation into a vanished success',()=>{
  const result=observe('late-absence');assert.equal(result.status,'unconfirmed');
  assert.equal(result.detail.stage,'environment-deadline');assert.equal(result.sleeps.length,0);
});

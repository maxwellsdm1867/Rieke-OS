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
# Use the same bounded argument transport as the real probe. The public
# source exceeds 64 KiB and can stall spawnSync's synchronous stdin pipe.
source=ast.parse(sys.argv[2])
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
  const result=spawnSync(process.env.DISCO_TEST_PYTHON||'python3',['-I','-B','-c',script,mode,moduleObject.exports.TestProbe],{
    encoding:'utf8',timeout:10000});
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

// Run the entire PROBE with a deterministic process iterator. The worker
// can leave the iterator after discovery; no real process is queried.
function pythonSweep(mode,managed=false){
  const mock=String.raw`
import os,sys,types,json
mode=sys.argv[1]
managed=sys.argv[2]=='managed'
bundle='/owned/home/Disco.app'
home='/owned/home'
py=bundle+'/Contents/Resources/runtime/python/bin/python3.11'
exe=bundle+'/Contents/MacOS/Disco'
worker_exe=py+'-other' if mode=='other' else py
if mode=='alias':
    worker_exe=py+'-alias'
    os.path.realpath=lambda path:py if path==worker_exe else path
class Gone(Exception):pass
class Zombie(Gone):pass
class Denied(Exception):pass
events=[]
fresh_count=0
class Proc:
    def __init__(self,pid,ppid,filename,number=0):
        self.pid=pid;self.filename=filename;self.parent=ppid;self.number=number
        self._ident=(pid,pid+900+(1 if mode=='kernel-reuse' and number==2 else 0))
        self._proc=types.SimpleNamespace(exe=self.direct_image)
        self.cached_image=filename
        self.cached_time=pid+1000
        self.info={'pid':pid,'ppid':ppid,'exe':filename,'create_time':pid+1000}
        self.finished=number>=2
    def create_time(self):
        if self.pid==300 and mode=='leaf-final' and self.finished:raise Gone('secret')
        if self.pid==200:
            if mode=='initial-gone':raise Gone('secret')
            if mode=='initial-zombie':raise Zombie('secret')
            if mode=='final-zombie' and self.finished:raise Zombie('secret')
            if mode=='reused' and self.finished:return 999
            if mode=='rediscovery-reused' and self.number>=3:return 999
        return self.cached_time
    def ppid(self):
        if mode=='rediscovery-parent' and self.number>=3:return 7
        return 1 if self.pid==200 and self.finished and mode=='ppid' else self.parent
    def uids(self):return types.SimpleNamespace(real=os.getuid()+int(self.pid==200 and (mode=='uid' or mode=='rediscovery-uid' and self.number>=3)))
    def exe(self):
        # A cached public answer can look correct after exec, and public
        # fallback can return argv[0] when the direct image is unavailable.
        if self.number:events.append(('public-exe',self.number))
        return self.cached_image
    def direct_image(self):
        events.append(('direct-image',self.number))
        if mode=='changed' and self.finished:return '/foreign'
        if mode=='initial-drift' and self.number==1:return '/foreign'
        if mode=='rediscovery-drift' and self.number>=3:return '/foreign'
        if mode=='empty-image' or mode=='rediscovery-empty' and self.number>=3:return ''
        if mode=='denied-image' or mode=='retry-image' and self.number>=2:raise Denied('secret')
        if mode=='missing-image' and self.number==2:raise Gone('secret')
        if mode=='alias-image':return self.filename+'/../python3.11'
        return self.filename
    def status(self):
        if mode=='rediscovery-zombie' and self.number>=3:return 'zombie'
        if self.pid==200 and mode=='status-zombie':return 'zombie'
        if self.pid==200 and mode=='status-denied':raise Denied('secret')
        return 'running'
    def environ(self):
        if self.pid==300 and mode=='leaf-env':raise Gone('secret')
        events.append(('env',self.pid))
        if self.pid==200:
            if mode in ('retry-image','retry-success') and self.number==1:raise Denied('secret')
            if mode=='env-zombie':raise Zombie('secret')
            if mode=='env-gone':raise Gone('secret')
            if mode=='late-gone' and iteration>1:raise Gone('secret')
            if mode=='env-foreign':return {'HOME':'/foreign/secret'}
            if mode=='env-unavailable':return None
            if mode=='env-fault':raise type('secretClass',(Exception,),{})('secret')
            if mode=='env-os':raise OSError('secret')
            if mode=='env-denied':raise Denied('secret')
            if mode=='env-retry-missing':
                if self.number==1:raise Denied('secret')
                raise Gone('secret')
            if mode=='env-no-home':return {'SECRET':'secret'}
            if mode=='env-empty':return {'HOME':'','SECRET':'secret'}
            if mode=='env-null':return {'HOME':None}
            if mode=='preferences-empty':return {'HOME':home,'RIEKE_PREFERENCES_DIR':''}
            if mode=='preferences-null':return {'HOME':home,'RIEKE_PREFERENCES_DIR':None}
            if mode=='preferences':return {'HOME':home,'RIEKE_PREFERENCES_DIR':'/foreign'}
        return {'HOME':home,'SECRET':'secret'}
    def net_connections(self,kind):
        if self.pid==300 and mode=='leaf-network':raise Zombie('secret')
        events.append(('network',self.pid));self.finished=True
        if self.pid!=200:return []
        if mode=='network-gone':raise Gone('secret')
        if mode=='network-zombie':raise Zombie('secret')
        if mode=='network-denied':raise Denied('secret')
        return [types.SimpleNamespace(status='LISTEN',laddr=types.SimpleNamespace(ip='127.0.0.1',port=4312)),
                types.SimpleNamespace(status='NONE',laddr=home+'/worker.sock')]
root=Proc(100,50,exe)
worker=Proc(200,100,worker_exe)
leaf=Proc(300,200,'/foreign' if mode=='foreign-child' else bundle+'/Contents/Helpers/helper')
if mode=='leaf-env':leaf=Proc(300,200,bundle+'/Contents/Resources/runtime/mysql/bin/mysqld')
if mode=='leaf-network':
    name='Disco Helper (Renderer)'
    leaf=Proc(300,100,bundle+'/Contents/Frameworks/'+name+'.app/Contents/MacOS/'+name)
if mode=='leaf-final':leaf=Proc(300,500,bundle+'/secret')
iteration=0
def processes(fields):
    global iteration
    iteration+=1
    if managed:
        assert iteration==1
        events.append(('scan',iteration))
        unrelated=Proc(400,50,None)
        unrelated.info['create_time']=None
        yield unrelated
        if mode=='prior-outside':yield Proc(500,50,'/foreign')
        if mode=='direct-helper':leaf.info['ppid']=leaf.parent=50
        if mode.startswith('controller-'):worker.info['ppid']=worker.parent=50
        if mode=='controller-foreign':worker.info['exe']=worker.filename=py+'-other'
        if mode=='orphan':leaf.info['ppid']=leaf.parent=500
        if mode=='cycle':leaf.info['ppid']=leaf.parent=200;worker.info['ppid']=worker.parent=300
        if mode=='missing-exe':leaf.info['exe']=None
        if mode=='empty-exe':leaf.info['exe']=''
        if mode=='relative-exe':leaf.info['exe']='secret'
        if mode=='missing-birth':leaf.info['create_time']=None
        if mode=='missing-parent':leaf.info['ppid']=None
        if mode=='early-unknown':
            leaf.info['exe']='/foreign'
            yield leaf
            leaf.info['exe']=leaf.filename
        else:yield leaf
        yield worker
        events.append(('past-worker',iteration))
        yield root
        if mode=='duplicate':yield worker
        if mode=='duplicate-drift':yield Proc(200,100,'/foreign')
        return
    assert iteration<=3
    yield root
    first=2 if mode=='second-scan' else 1
    if iteration==first:
        yield worker
        events.append(('past-worker',iteration))
    if iteration>first and mode.startswith('rediscovery-'):yield worker
    if iteration>first and mode.startswith('contradictory-'):
        worker.info[mode.split('-')[1]]=1 if mode!='contradictory-exe' else None
        yield worker
    if iteration>=2:yield leaf
psutil=types.ModuleType('psutil');psutil.NoSuchProcess=Gone;psutil.ZombieProcess=Zombie;psutil.AccessDenied=Denied
psutil.STATUS_ZOMBIE='zombie';psutil.STATUS_DEAD='dead';psutil.CONN_LISTEN='LISTEN'
def fresh(pid):
    global fresh_count
    if pid==300 and mode in ('missing-exe','empty-exe','relative-exe'):raise RuntimeError('secret lookup')
    if pid==300 and mode=='leaf-gone':raise Gone('secret')
    if pid==300 and mode=='leaf-unknown':raise type('secretException',(Gone,),{})('secret')
    if pid==300 and mode=='leaf-denied':raise Denied()
    if pid==300 and mode=='leaf-zombie':raise Zombie()
    if pid!=200:return {100:root,300:leaf}[pid]
    fresh_count+=1
    events.append(('fresh',fresh_count))
    if mode=='same-handle':return worker
    if mode=='initial-lookup' and fresh_count==1:raise Gone('secret')
    if mode=='final-lookup' and fresh_count==2:raise Zombie('secret')
    if mode=='rediscovery-denied' and fresh_count>=3:raise Denied('secret')
    if mode=='rediscovery-missing' and fresh_count>=3:raise Gone('secret')
    current=Proc(200,worker.parent,worker_exe,fresh_count)
    if mode=='no-adapter':del current._proc.exe
    return current
sys.platform='darwin'
psutil.__version__='7.2.2' if mode!='wrong-adapter' else '0'
psutil.Process=fresh
psutil.process_iter=processes;sys.modules['psutil']=psutil
observation={'phase':'quitting' if mode=='quit' else 'work','singletons':[],'session':'00000000-0000-4000-8000-000000000001'}
if mode!='unreviewed':
    observation['database_identity']={'source_commit':'bb69c7ecc26a7db78d6192bedef2009fa41c051d','desktop_sha256':'1'*64,'mysql_sha256':'2'*64}
if managed:
    os.getppid=lambda:50
    observation['trace_enabled']=True
    observation['prior_pids']={'leaf-network':[100,300],'leaf-env':[200],'empty-exe':[200,300]}.get(mode,[500])
sys.argv=['probe',bundle,home,home+'/.rieke-os','100','1100',json.dumps({'runtime_store_sha256':'1'*64}) if managed else 'null',home+'/state',json.dumps(observation)]
`;
  const program=mock+'\n'+moduleObject.exports.TestProbe+'\nsys.stderr.write(json.dumps(events))';
  const result=spawnSync(process.env.DISCO_TEST_PYTHON||'python3',['-I','-B','-c',program,mode,managed?'managed':'legacy'],{encoding:'utf8',timeout:10000});
  assert.ifError(result.error);assert.doesNotMatch(result.stdout+result.stderr,/secret/);return result;
}
for(const [mode,image,stage,error,relationship,prior_pid,prior_parent_pid] of [
  ['leaf-gone','other','initial-lookup','missing','owned-parent',false,false],
  ['leaf-zombie','other','initial-lookup','zombie','owned-parent',false,false],
  ['leaf-unknown','other','initial-lookup','other','owned-parent',false,false],
  ['leaf-env','mysql','environment','missing','owned-parent',false,true],
  ['leaf-network','renderer','endpoints','zombie','root-child',true,true],
  ['leaf-final','other','final-identity','missing','unanchored',false,true]
])test('managed ordinary census refusal emits fixed discovery categories only '+mode,()=>{
  const result=pythonSweep(mode,true);
  assert.notEqual(result.status,0);assert.equal(result.stdout,'');
  assert.doesNotMatch(result.stderr,/owned\/home|During handling|direct cause/i);
  const line=result.stderr.trim().split('\n').at(-1),prefix='RuntimeError: Incomplete owned process census: ';
  assert.ok(line.startsWith(prefix)&&line.length<256,result.stderr);
  assert.deepEqual(JSON.parse(line.slice(prefix.length)),{image,stage,error,relationship,prior_pid,prior_parent_pid});
});
test('managed work takes one immutable census with child before parent and no worker rediscovery',()=>{
  const result=pythonSweep('rediscovery-missing',true);assert.equal(result.status,0,result.stderr);
  const events=JSON.parse(result.stderr),{rows}=JSON.parse(result.stdout);
  assert.deepEqual(rows.map(row=>[row.pid,row.ppid]),[[300,200],[200,100],[100,50]]);
  assert.deepEqual(rows[1].ports,[4312]);assert.deepEqual(rows[1].sockets,['/owned/home/worker.sock']);
  assert.deepEqual(events.filter(([kind])=>['scan','fresh','direct-image','past-worker'].includes(kind)),
    [['scan',1],['fresh',1],['direct-image',1],['fresh',2],['direct-image',2],['past-worker',1]]);
});
test('managed work retains isolated controller Python alongside Electron',()=>{
  const result=pythonSweep('controller-python',true);assert.equal(result.status,0,result.stderr);
  const {rows}=JSON.parse(result.stdout);
  assert.deepEqual(rows.map(row=>[row.pid,row.ppid]),[[300,200],[200,50],[100,50]]);
  assert.equal(rows[1].trace_startup,undefined);assert.equal(rows[1].isolation.HOME,'/owned/home');
  assert.deepEqual(rows[1].ports,[4312]);
});
for(const mode of ['direct-helper','controller-foreign','early-unknown','orphan','cycle','duplicate','duplicate-drift','missing-exe','missing-birth','missing-parent',
  'leaf-gone','leaf-denied','leaf-zombie','prior-outside','initial-gone','final-zombie','network-denied',
  'initial-drift','changed','kernel-reuse','final-lookup','env-no-home','env-denied'])
  test('managed work refuses incomplete or contradictory census: '+mode,()=>{
    const result=pythonSweep(mode,true);assert.notEqual(result.status,0);assert.equal(result.stdout,'');
    if(mode==='early-unknown')assert.match(result.stderr,/Unexpected descendant executable/);
    if(mode.startsWith('duplicate'))assert.match(result.stderr,/Duplicate PID/);
  });
for(const mode of ['first-scan','second-scan','late-gone','preferences-null','unreviewed','quit','other','alias'])
  test('bundled Python observation order and complete descendant graph: '+mode,()=>{
    const result=pythonSweep(mode);assert.equal(result.status,0,result.stderr);
    const events=JSON.parse(result.stderr),{rows}=JSON.parse(result.stdout);
    assert.deepEqual(rows.map(row=>[row.pid,row.ppid]),[[100,50],[200,100],[300,200]]);
    const worker=rows[1];
    assert.equal(worker.created,1200);assert.deepEqual(worker.isolation,{HOME:'/owned/home',RIEKE_PREFERENCES_DIR:null});
    assert.deepEqual(worker.ports,[4312]);assert.deepEqual(worker.listeners,[{host:'127.0.0.1',port:4312}]);
    assert.deepEqual(worker.sockets,['/owned/home/worker.sock']);
    assert.deepEqual(events.filter(([,pid])=>pid===200),[['env',200],['network',200]]);
    const now=['first-scan','second-scan','late-gone','preferences-null'].includes(mode);
    assert.deepEqual(events.filter(([name])=>name==='direct-image'||name==='fresh'||name==='public-exe'),
      now?[['fresh',1],['direct-image',1],['fresh',2],['direct-image',2]]:[]);
    assert.equal(events.findIndex(([name,pid])=>name==='network'&&pid===200)<events.findIndex(([name])=>name==='past-worker'),now);
  });
for(const mode of ['initial-gone','initial-zombie','network-gone','network-zombie',
  'network-denied','status-zombie','status-denied','final-zombie','changed','uid','ppid','reused','foreign-child',
  'contradictory-exe','contradictory-ppid','contradictory-create_time','initial-drift','kernel-reuse','initial-lookup',
  'final-lookup','empty-image','missing-image','denied-image','alias-image','no-adapter','wrong-adapter','same-handle',
  'rediscovery-uid','rediscovery-parent','rediscovery-drift','rediscovery-reused','rediscovery-denied','rediscovery-empty',
  'rediscovery-zombie','rediscovery-missing'])
  test('no partial bundled Python observation or hidden descendant: '+mode,()=>{
    const result=pythonSweep(mode);assert.notEqual(result.status,0);assert.equal(result.stdout,'');
    assert.match(result.stderr,mode==='foreign-child'?/Unexpected descendant executable/:/Bundled Python snapshot/);
  });
for(const [mode,reason,category] of [
  ['env-no-home','home-missing','mismatch'],['env-empty','home-empty','mismatch'],
  ['env-null','home-null','mismatch'],['env-foreign','home-different','mismatch'],
  ['preferences','preferences-different','mismatch'],['preferences-empty','preferences-different','mismatch'],
  ['env-unavailable','environment-unavailable','unavailable'],['env-fault','environment-exception','exception'],
  ['env-os','environment-exception','os-error'],['env-gone','environment-exception','missing'],
  ['env-zombie','environment','zombie'],['env-denied','environment-deadline','denied'],
  ['env-retry-missing','environment-unavailable','missing'],['retry-image','identity-before-environment','denied']
]) test('immediate Python isolation refusal identifies only validated process facts and fixed categories: '+mode,()=>{
  const result=pythonSweep(mode);assert.notEqual(result.status,0);assert.equal(result.stdout,'');
  assert.doesNotMatch(result.stderr,/secret|foreign|owned\/home|During handling|direct cause/i);
  const line=result.stderr.trim().split('\n').at(-1);
  const prefix='PythonIsolationError: Bundled Python snapshot unconfirmed: ';
  assert.ok(line.startsWith(prefix)&&line.length<256,result.stderr);
  assert.deepEqual(JSON.parse(line.slice(prefix.length)),{pid:200,ppid:100,created:1200,stage:'isolation',reason,category});
});
test('cached iterator rediscovery uses a new direct identity, never a second environment or network sweep',()=>{
  const result=pythonSweep('rediscovery-stable');assert.equal(result.status,0,result.stderr);
  const events=JSON.parse(result.stderr);
  assert.deepEqual(events.filter(([name])=>name==='direct-image'||name==='public-exe'),
    [['direct-image',1],['direct-image',2],['direct-image',3],['direct-image',4]]);
  assert.deepEqual(events.filter(([,pid])=>pid===200),[['env',200],['network',200]]);
});
test('guarded permission recovery retains the direct executable proof on every handle',()=>{
  const result=pythonSweep('retry-success');assert.equal(result.status,0,result.stderr);
  const events=JSON.parse(result.stderr);
  assert.deepEqual(events.filter(([name])=>name==='direct-image'||name==='public-exe'),
    [['direct-image',1],['direct-image',2],['direct-image',3],['direct-image',4]]);
  assert.deepEqual(events.filter(([,pid])=>pid===200),[['env',200],['env',200],['network',200]]);
  const denied=pythonSweep('retry-image');assert.notEqual(denied.status,0);assert.equal(denied.stdout,'');
});

for(const [mode,image] of [['missing-exe','missing'],['empty-exe','empty'],['relative-exe','relative']])
  test('missing descendant image fails with immutable metadata only '+mode,()=>{
    const result=pythonSweep(mode,true);
    assert.notEqual(result.status,0);assert.equal(result.stdout,'');
    const line=result.stderr.trim().split('\n').at(-1),prefix='AssertionError: Missing owned executable: ';
    assert.ok(line.startsWith(prefix)&&line.length<256,result.stderr);
    assert.deepEqual(JSON.parse(line.slice(prefix.length)),{stage:'descendant',image,parent_image:'python',
      parent_is_root:false,parent_is_root_child:true,prior_pid:mode==='empty-exe',prior_parent_pid:mode==='empty-exe'});
  });

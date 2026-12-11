'use strict';
// Actual Python policy over inert process/filesystem facts, never a native launch.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {spawnSync}=require('node:child_process'),{createRequire}=require('node:module'),{EventEmitter}=require('node:events'),{test}=require('node:test');
const filename=path.resolve(__dirname,'../e2e/organization-ownership.cjs'),source=fs.readFileSync(filename,'utf8');
const exported={exports:{}};
new vm.Script(source+'\nmodule.exports.TestProbe=PROBE;',{filename}).runInNewContext({require:createRequire(filename),module:exported,process,Buffer,setTimeout,clearTimeout,setInterval,clearInterval});
function probe(failure='none') {
  const mock=String.raw`
import json, os, stat, sys, types
failure=sys.argv[1]
home='/owned/home'; profile=home+'/state'; bundle=home+'/Disco.app'; exe=bundle+'/Contents/MacOS/Disco'
base='/private/var/folders/owned/T'; directory=base+'/scoped_dirABC123'; target=directory+'/SingletonSocket'
observed=target.replace('/private/var/','/var/'); link=profile+'/SingletonSocket'; uid=os.getuid()
if failure=='outside-temp':directory='/external/scoped_dirABC123';target=directory+'/SingletonSocket';observed=target
if failure=='wrong-directory-name':directory=base+'/arbitrary';target=directory+'/SingletonSocket';observed=target
if failure=='other-link': target=base+'/scoped_dirOTHER/SingletonSocket'
class Gone(Exception):pass
class Proc:
    pid=100
    info={'pid':100,'ppid':50,'create_time':1000,'exe':exe}
    reads=0
    def create_time(self):
        self.reads+=1
        return 1001 if failure=='pid-reuse' and self.reads>3 else 1000
    def ppid(self):return 50
    def uids(self):return types.SimpleNamespace(real=uid+(1 if failure=='foreign-process' else 0))
    def exe(self):return exe
    def environ(self):return {'HOME':home if failure!='wrong-home' else '/other','RIEKE_PREFERENCES_DIR':home+'/.rieke-os'}
    def net_connections(self,kind):
        values=[] if failure=='lost-socket' and kind=='unix' else [types.SimpleNamespace(laddr=observed,status='NONE')]
        return values
p=Proc();psutil=types.ModuleType('psutil');psutil.NoSuchProcess=Gone;psutil.CONN_LISTEN='LISTEN'
psutil.Process=lambda pid:p;psutil.process_iter=lambda fields:[p];sys.modules['psutil']=psutil
os.path.realpath=lambda value:os.path.normpath(value).replace('/var/folders/','/private/var/folders/') if not value.startswith('/private/') else os.path.normpath(value)
os.confstr=lambda name:base
facts={profile:(stat.S_IFDIR|0o700,uid,1),link:(stat.S_IFLNK|0o777,uid,2),directory:(stat.S_IFDIR|0o700,uid,3),target:(stat.S_IFSOCK|0o600,uid,4)}
if failure=='public-directory':facts[directory]=(stat.S_IFDIR|0o755,uid,3)
if failure=='foreign-directory':facts[directory]=(stat.S_IFDIR|0o700,uid+1,3)
if failure=='symlink-directory':facts[directory]=(stat.S_IFLNK|0o700,uid,3)
if failure=='not-socket':facts[target]=(stat.S_IFREG|0o600,uid,4)
if failure=='foreign-socket':facts[target]=(stat.S_IFSOCK|0o600,uid+1,4)
if failure=='not-link':facts[link]=(stat.S_IFREG|0o600,uid,2)
if failure=='foreign-link':facts[link]=(stat.S_IFLNK|0o777,uid+1,2)
if failure=='foreign-profile':facts[profile]=(stat.S_IFDIR|0o700,uid+1,1)
counts={}
def lstat(name):
    counts[name]=counts.get(name,0)+1
    mode,owner,inode=facts[name]
    if failure=='changed-socket' and name==target and counts[name]>1:inode+=1
    return types.SimpleNamespace(st_mode=mode,st_uid=owner,st_ino=inode,st_dev=1,st_mtime_ns=1)
os.lstat=lstat
links=0
def readlink(name):
    global links
    links+=1
    return target+'changed' if failure=='changed-link' and links>1 else target
os.readlink=readlink
sys.argv=['probe',bundle,home,home+'/.rieke-os','100','1000','null',profile if failure!='wrong-profile' else '/other/state']
`;
  const result=spawnSync(process.env.DISCO_TEST_PYTHON||'python3',['-I','-B','-c',mock+'\n'+exported.exports.TestProbe,failure],{encoding:'utf8',timeout:10000});
  assert.ifError(result.error);return result;
}
test('live root proof binds profile link, private OS temp directory and exact socket aliases',()=>{
  const result=probe();assert.equal(result.status,0,result.stderr);
  const rows=JSON.parse(result.stdout);assert.equal(rows.length,1);
  assert.deepEqual(rows[0].chromium_singleton_sockets,[{socket:'/var/folders/owned/T/scoped_dirABC123/SingletonSocket',canonical_socket:'/private/var/folders/owned/T/scoped_dirABC123/SingletonSocket',profile_link:'/owned/home/state/SingletonSocket'}]);
});
for(const failure of ['outside-temp','wrong-directory-name','other-link','pid-reuse','foreign-process','wrong-home','lost-socket','public-directory','foreign-directory','symlink-directory','not-socket','foreign-socket','not-link','foreign-link','foreign-profile','changed-socket','changed-link','wrong-profile'])test('singleton proof refuses '+failure,()=>{
  const result=probe(failure);assert.notEqual(result.status,0);assert.match(result.stderr,/AssertionError/);assert.equal(result.stdout,'');
});
function exitFixture({verified,exists=false}) {
  const moduleObject={exports:{}},realRequire=createRequire(filename),socket='/external/scoped_dirABC123/SingletonSocket';let reads=0;
  function requireMock(name) {
    if(name==='node:fs/promises')return {lstat:async name=>{assert.equal(name,socket);reads++;if(exists)return {};throw Object.assign(Error('absent'),{code:'ENOENT'});}};
    if(name==='node:child_process')return {spawn:()=>{
      const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.stdin=new EventEmitter();
      child.stdin.end=()=>queueMicrotask(()=>{child.stdout.emit('data',Buffer.from('[]'));child.emit('close',0);});return child;
    }};
    return realRequire(name);
  }
  new vm.Script(source,{filename}).runInNewContext({require:requireMock,module:moduleObject,process,Buffer,setTimeout,clearTimeout,setInterval,clearInterval});
  const owner=new moduleObject.exports.OwnedProcesses({python:'/inert',bundle:'/owned/home/Disco.app',home:'/owned/home',preferences:'/owned/home/.rieke-os',userData:'/owned/home/state',env:{}});
  owner.sockets.add(socket);if(verified)owner.verifiedExternalSockets.add(socket);
  return {owner,reads:()=>reads};
}
test('external socket absence cannot substitute for earlier live ownership proof',async()=>{
  const f=exitFixture({verified:false});await assert.rejects(f.owner.assertExited(),/Unverified external socket/);assert.equal(f.reads(),0);
});
test('verified external socket must still disappear after normal quit',async()=>{
  const absent=exitFixture({verified:true});assert.equal((await absent.owner.assertExited()).sockets_removed,1);
  const present=exitFixture({verified:true,exists:true});await assert.rejects(present.owner.assertExited(),/Missing expected rejection/);
});

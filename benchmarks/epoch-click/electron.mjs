/** Native production-component probe only. No installed Disco or launcher.
 * The caller owns profileRoot and may remove it only after confirmed closure.
 * Direct spawn keeps lifecycle authority out of Playwright's launch/kill path.
 */
import {spawn,execFile} from 'node:child_process';
import {createRequire} from 'node:module';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const run=promisify(execFile);
const root=fileURLToPath(new URL('../../',import.meta.url));
const desktop=createRequire(path.join(root,'desktop/package.json'));
const fail=label=>{throw Error('probe:electron-'+label);};

// Written as an isolated CommonJS main entry. No credential in source, profile,
// command line, environment or renderer initialization. The only controller
// commands are the initial private configuration and an ordinary Quit.
function main(){
  const {app,BrowserWindow,session,Menu}=require('electron');
  const path=require('node:path');
  const input=require('node:readline').createInterface({input:process.stdin});
  const home=process.env.HOME;
  const send=message=>process.stdout.write('epoch-probe '+message+'\n');
  let quitting=false,started=false,window;
  function quit(){
    if(quitting)return;
    quitting=true;
    app.whenReady().then(()=>app.quit());
  }
  function reject(){send('refused');quit();}
  input.on('close',quit);
  input.on('line',line=>{
    if(line==='quit'){send('quit');quit();return;}
    if(started||quitting){reject();return;}
    started=true;
    start(line).catch(reject);
  });
  app.enableSandbox();
  for(const name of ['userData','sessionData','appData','crashDumps','logs','temp'])
    app.setPath(name,path.join(home,name));
  app.on('will-quit',()=>send('will-quit'));
  app.on('window-all-closed',quit);

  async function start(line){
    const {origin,secret}=JSON.parse(line);
    if(!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin)||!/^[a-f0-9]{64}$/.test(secret))return reject();
    await app.whenReady();
    if(quitting)return;
    const ses=session.defaultSession;
    const local=raw=>{
      try{
        const url=new URL(raw);
        return url.origin===origin&&url.protocol==='http:'&&!url.username&&!url.password;
      }catch{return false;}
    };
    const entry=origin+'/__workflow__';
    ses.setPermissionRequestHandler((_contents,_permission,answer)=>answer(false));
    ses.setPermissionCheckHandler(()=>false);
    ses.on('will-download',event=>event.preventDefault());
    ses.webRequest.onBeforeRequest((details,answer)=>{
      const {url,resourceType}=details;
      const allowed=url==='about:blank'||url.startsWith('data:')&&['image','font'].includes(resourceType)||
        local(url)&&resourceType!=='subFrame'&&(resourceType!=='mainFrame'||url===entry);
      answer({cancel:!allowed});
      if(!allowed)send('blocked');
    });
    ses.webRequest.onBeforeSendHeaders((details,answer)=>{
      if(!local(details.url)||!window||details.webContentsId!==window.webContents.id){
        answer({cancel:true});send('blocked');return;
      }
      const headers=details.requestHeaders;
      for(const name of Object.keys(headers))if(name.toLowerCase()==='x-local-probe')delete headers[name];
      headers['X-Local-Probe']=secret;
      answer({requestHeaders:headers});
    });
    Menu.setApplicationMenu(null);
    window=new BrowserWindow({width:1500,height:1100,useContentSize:true,enableLargerThanScreen:true,
      show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,
        nodeIntegrationInWorker:false,nodeIntegrationInSubFrames:false,webviewTag:false,
        webSecurity:true,allowRunningInsecureContent:false,session:ses}});
    const view=window.webContents;
    view.setWindowOpenHandler(()=>({action:'deny'}));
    view.on('will-attach-webview',event=>event.preventDefault());
    view.on('will-navigate',(event,url)=>{if(url!==entry)event.preventDefault();});
    view.on('will-redirect',event=>event.preventDefault());
    view.on('render-process-gone',()=>{if(!quitting)reject();});
    await window.loadURL('about:blank');
    if(quitting)return;
    window.show();
    if(!window.isVisible()||app.getPath('userData')!==path.join(home,'userData')||
        app.getPath('sessionData')!==path.join(home,'sessionData')||
        !app.commandLine.hasSwitch('disable-http-cache'))return reject();
    send('ready '+process.versions.electron);
  }
}

async function listener(port,pid){
  let output;
  try{
    output=await run('/usr/sbin/lsof',['-nP','-iTCP:'+port,'-sTCP:LISTEN','-Fpn'],{timeout:4000});
  }catch(error){
    if(pid===null&&error.code===1&&!error.stdout&&!error.stderr)return;
    fail('listener');
  }
  const fields=output.stdout.trim().split('\n').filter(line=>/^[pn]/.test(line));
  if(pid===null||output.stderr||fields.length!==2||fields[0]!=='p'+pid||fields[1]!=='n127.0.0.1:'+port)fail('listener');
}

export async function launchElectron({origin,secret,profileRoot}){
  if(process.platform!=='darwin'||!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin)||
     new URL(origin).origin!==origin||!/^[a-f0-9]{64}$/.test(secret))fail('configuration');
  if(!/^\/private\/tmp\/disco-epoch-ui-[A-Za-z0-9]{6}$/.test(profileRoot)||
     await fs.realpath(profileRoot)!==profileRoot)fail('profile');
  const stat=await fs.lstat(profileRoot);
  if(!stat.isDirectory()||stat.uid!==process.getuid()||(stat.mode&0o077)||(await fs.readdir(profileRoot)).length)fail('profile');
  const executable=path.join(root,'desktop/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
  if(await fs.realpath(executable)!==executable||!(await fs.stat(executable)).isFile())fail('executable');
  const version=desktop('electron/package.json').version;
  if(version!==desktop('./package.json').devDependencies.electron)fail('version');
  const {chromium}=desktop('playwright');
  const at=name=>path.join(profileRoot,name);
  for(const name of ['userData','sessionData','appData','crashDumps','logs','temp','driver'])
    await fs.mkdir(at(name),{mode:0o700});
  await fs.writeFile(at('main.cjs'),'('+main.toString()+')();\n',{flag:'wx',mode:0o600});
  const child=spawn(executable,['--user-data-dir='+at('userData'),'--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0','--force-device-scale-factor=1','--disable-http-cache',
    '--disable-background-networking','--disable-component-update','--no-proxy-server','--use-mock-keychain',
    at('main.cjs')],{cwd:profileRoot,detached:true,stdio:['pipe','pipe','pipe'],
    env:{HOME:profileRoot,CFFIXED_USER_HOME:profileRoot,TMPDIR:at('temp'),PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'en_US.UTF-8'}});
  let endpoint,browser,versionSeen,failed=false,blocked=0,delivered=false,willQuit=false,exit,closing;
  const closed=new Promise(resolve=>child.once('close',(code,signal)=>{exit={code,signal};resolve(exit);}));
  child.on('error',()=>{failed=true;});
  child.stdin.on('error',()=>{failed=true;});
  createInterface({input:child.stdout}).on('line',line=>{
    if(line==='epoch-probe ready '+version)versionSeen=version;
    if(line==='epoch-probe refused')failed=true;
    if(line==='epoch-probe blocked')blocked++;
    if(line==='epoch-probe quit')delivered=true;
    if(line==='epoch-probe will-quit')willQuit=true;
  });
  createInterface({input:child.stderr}).on('line',line=>{
    line=line.trim();
    if(!line.startsWith('DevTools listening on '))return;
    const match=line.match(/^DevTools listening on (ws:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/devtools\/browser\/[a-f0-9-]+)$/);
    if(!match||endpoint)failed=true;
    else endpoint=new URL(match[1]);
  });

  async function shutdown(){
    if(!exit&&!child.stdin.destroyed)child.stdin.end('quit\n');
    let timer;
    try{
      await Promise.race([closed,new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('probe:electron-quit-timeout')),20000);
      })]);
    }finally{clearTimeout(timer);}
    if(!delivered||!willQuit||exit.code!==0||exit.signal!==null)fail('exit');
    if(!endpoint||!child.pid)fail('unconfirmed');
    await listener(endpoint.port,null);
    // A detached group belongs to this spawn only. Require the whole group
    // and any helpers carrying the isolated profile to disappear naturally.
    const deadline=Date.now()+5000;
    for(;;){
      const {stdout,stderr}=await run('/bin/ps',['-axww','-o','pgid=,command='],{timeout:3000,maxBuffer:16*1024*1024});
      const commands=stdout.trim().split('\n');
      if(stderr||commands.length<2)fail('process-visibility');
      if(!browser?.isConnected()&&!commands.some(line=>Number(line.trim().split(/\s+/,1)[0])===child.pid||
          line.includes(profileRoot)))break;
      if(Date.now()>=deadline)fail('helpers');
      await delay(100);
    }
    if(failed||blocked||!versionSeen||!browser)fail('isolation');
    return {closed:true,pid:child.pid,exit,ordinary_quit:true,listener_closed:true,helpers_absent:true,
      electron:versionSeen,chromium:browser.version(),viewport:[1500,1100],scale:1,
      sandbox:true,context_isolation:true,node_integration:false,http_cache:false,external_requests:0};
  }
  const close=()=>closing??=shutdown();
  try{
    child.stdin.write(JSON.stringify({origin,secret})+'\n');
    const deadline=Date.now()+30000;
    while(!endpoint||!versionSeen){
      if(failed||exit||Date.now()>=deadline)fail('startup');
      await delay(25);
    }
    await listener(endpoint.port,child.pid);
    browser=await chromium.connectOverCDP(endpoint.href,{noDefaults:true,timeout:15000,artifactsDir:at('driver')});
    const contexts=browser.contexts(),pages=contexts.flatMap(ctx=>ctx.pages());
    if(contexts.length!==1||pages.length!==1||pages[0].url()!=='about:blank')fail('target');
    const page=pages[0];
    if(!await page.evaluate(()=>typeof require==='undefined'&&typeof process==='undefined'&&
        innerWidth===1500&&innerHeight===1100&&devicePixelRatio===1))fail('renderer');
    return {page,close};
  }catch(error){
    await close();
    fail('attach');
  }
}

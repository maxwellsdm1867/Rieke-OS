// All timestamps use the page clock. Only a stroke created during this click
// can satisfy it. The previous visible canvas is never a readiness witness.
export function installCapture(){
  const w=window.__workflow,fetch=window.fetch;
  window.fetch=(input,options)=>{
    const index=w.requests.length;
    const response=fetch(input,options);
    const record=w.requests[index];
    if(record){
      record.background=new Headers(options?.headers).get('X-Disco-Trace-Priority')==='background';
      response.then(r=>{record.serverTiming=r.headers.get('Server-Timing');},()=>{});
    }
    return response;
  };
  const proto=CanvasRenderingContext2D.prototype,paths=new WeakMap();
  const {beginPath,moveTo,lineTo,stroke}=proto;
  proto.beginPath=function(){
    if(this.canvas.classList.contains('tv-base'))paths.set(this,[]);
    return beginPath.call(this);
  };
  for(const [name,original,kind] of [['moveTo',moveTo,'M'],['lineTo',lineTo,'L']]){
    proto[name]=function(x,y){
      paths.get(this)?.push([kind,x,y]);return original.call(this,x,y);
    };
  }
  proto.stroke=function(...args){
    const prior=w.draws.length,result=stroke.apply(this,args);
    if(w.draws.length>prior&&w.pendingClick){
      const rect=this.canvas.getBoundingClientRect();
      w.pendingClick.strokes.push({...w.draws.at(-1),path:paths.get(this),canvas:this.canvas,
        width:Math.max(1,rect.width-103),height:Math.max(1,rect.height-82)});
    }
    return result;
  };
}

export function clickRow(el,spec){
  const w=window.__workflow,cache=window.__epochCache;
  const active=()=>el.closest('.cell-tree-epoch')?.classList.contains('active');
  const invalid=reason=>{throw Error('probe:'+reason);};
  if(spec.kind==='invalidated'){
    if(!cache.peekWholeTrace(spec.id))invalid('no-entry-to-invalidate');
    cache.invalidate('/epochs/'+spec.epoch,{related:true});
  }
  return new Promise((resolve,reject)=>{
    const fail=reason=>{w.pendingClick=null;reject(Error('probe:'+reason));};
    requestAnimationFrame(()=>{
      if(el.disabled||!el.isConnected||!el.getBoundingClientRect().width||active())return fail('not-clickable');
      const cached=!!cache.peekWholeTrace(spec.id);
      if(cached!==['preloaded','revisit'].includes(spec.kind))return fail('cache-state');
      const record=w.pendingClick={strokes:[],start:performance.now()};
      el.click();
      const check=()=>{
        const now=performance.now(),draw=record.strokes[0];
        if(w.requests.some(r=>r.status>=400||r.error&&/\/(display|trace)\?/.test(r.url)))return fail('transport');
        const canvas=document.querySelector('.tv-base');
        if(draw&&draw.canvas===canvas&&canvas.isConnected&&canvas.getBoundingClientRect().width&&
            document.querySelectorAll('.tv-base').length===1&&draw.stream_uuid===spec.stream&&
            draw.at>=record.start&&active()&&!document.querySelector('.tv-status')&&
            window.__workflowReadStream(document).stream_uuid===spec.stream){
          w.pendingClick=null;
          w.latestClick={draw,start:record.start};
          if(spec.kind==='rapid')(w.rapid??=[]).push(w.latestClick);
          return resolve({draw_ms:draw.at-record.start,observed_ms:now-record.start,cached});
        }
        if(now-record.start>10000)return fail('draw-timeout');
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    });
  });
}

export function traceStatus(){
  const requests=window.__workflow.requests;
  const trace=requests.filter(r=>/\/(display|trace)\?/.test(r.url));
  return {http_errors:requests.filter(r=>r.status>=400).map(r=>r.status),
    trace_errors:trace.filter(r=>r.error).length,unfinished:trace.filter(r=>r.end===undefined).length,
    preload_requests:trace.filter(r=>r.background).length,total_trace_requests:trace.length};
}

// Independent browser-side oracle. Never return waveforms or canvas points to the receipt.
export function installOracle(){
  const ensure=(ok,code)=>{if(!ok)throw Error('probe:'+code);};
  const source=[],prepared=new Map();
  const eq=(a,b)=>Object.is(a,b);
  function points(values,width){
    const last=values.length-1,columns=Math.ceil(width);
    let low=Infinity,high=-Infinity;
    const chosen=[];
    for(let i=0;i<=last;){
      const start=i,column=Math.min(columns-1,Math.floor(i/last*width));
      let min=i,max=i;
      do{
        const v=values[i];
        ensure(Number.isFinite(v),'nonfinite');
        low=Math.min(low,v);high=Math.max(high,v);
        if(v<values[min])min=i;
        if(v>values[max])max=i;
      }while(++i<=last&&Math.min(columns-1,Math.floor(i/last*width))===column);
      chosen.push(...[...new Set([start,min,max,i-1])].sort((a,b)=>a-b));
    }
    return {chosen,low,high};
  }
  function canvas(draw,values,expected){
    const {chosen,low,high}=expected;
    const pad=high===low?Math.max(Math.abs(low)*.05,1e-6):(high-low)*.08;
    const top=high+pad,bottom=low-pad;
    ensure(draw.path.length===chosen.length,'canvas-count');
    for(let j=0;j<chosen.length;j++){
      const i=chosen[j],[kind,x,y]=draw.path[j];
      const ex=82+i/(values.length-1)*draw.width,ey=25+(top-values[i])/(top-bottom)*draw.height;
      ensure(kind===(j?'L':'M')&&Math.abs(x-ex)<=1e-9&&Math.abs(y-ey)<=1e-9,'canvas-coordinate');
    }
  }
  function identity(data,spec){
    ensure(data?.epoch_uuid===spec.epoch&&data.stream_uuid===spec.stream&&data.source_sha256===spec.sha&&
      data.sample_rate===10000&&data.total_samples===spec.count&&data.units==='mV','trace-identity');
  }
  function samples(data,spec,values,offset,count){
    identity(data,spec);
    ensure(data.start===offset&&data.count===count&&data.decimated===false&&data.values?.length===count,'window');
    for(let i=0;i<count;i++)ensure(eq(data.values[i],values[offset+i]),'sample-bits');
  }
  function geometry(row,spec,values,expected,width){
    const bytes=new Uint8Array(row.binary),view=new DataView(row.binary);
    const decoder=new TextDecoder('utf-8',{fatal:true});
    ensure(row.content_type?.startsWith('application/vnd.disco.trace-m4le.v1')&&
      decoder.decode(bytes.subarray(0,4))==='DTM1','display-type');
    const n=view.getUint32(4,true);
    ensure(n>0&&n<=65536&&n+8<=bytes.length,'display-header');
    const header=JSON.parse(decoder.decode(bytes.subarray(8,8+n)));
    identity(header,spec);
    const {chosen,low,high}=expected,K=chosen.length;
    const i0=Math.ceil((8+n)/8)*8,v0=Math.ceil((i0+4*K)/8)*8;
    const url=new URL(row.url,location.href),token=header.read_context?.token;
    const query=url.searchParams;
    ensure(row.method==='GET'&&!row.background&&url.origin===location.origin&&!url.hash&&
      query.size===(spec.main?5:4)&&Number(query.get('physical_width'))===width&&
      query.get('stream_uuid')===spec.stream&&query.get('count')===String(spec.count)&&
      query.get('algorithm')==='first-last-extrema-v1','display-route');
    if(spec.main){
      ensure(url.pathname==='/api/epochs/'+spec.epoch+'/display'&&query.get('source_sha256')===spec.sha&&
        !('read_context' in header)&&!('candidate_scope_revision' in header),'main-scope');
    }else{
      const ctx=window.__workflow.requests.flatMap(r=>[r.result?.trace_read_context,
        r.result?.context?.trace_read_context,r.result?.bootstrap?.page?.trace_read_context])
        .find(c=>c?.kind==='prepared_display'&&c.token===token);
      ensure(ctx&&ctx.project_uuid===spec.project&&ctx.protocol_uuid===spec.protocol&&
        ctx.candidate_revision_uuid===window.__workflow.incomingSession?.prepared?.candidate_revision_uuid&&
        ctx.view_kind==='workbench_pending'&&Object.keys(ctx).length===Object.keys(header.read_context).length&&
        Object.entries(ctx).every(([k,v])=>header.read_context[k]===v),'display-context');
      ensure(url.pathname==='/api/trace-views/'+token+'/epochs/'+spec.epoch+'/display','display-route');
    }
    ensure(header.physical_width===width&&header.point_count===K&&header.raw_count===spec.count&&header.raw_start===0&&
      header.representation==='m4_geometry'&&header.algorithm==='first-last-extrema-v1'&&
      !('decimated' in header)&&!('values' in header)&&!('windows' in header)&&bytes.length===v0+K*8,'display-size');
    for(let j=8+n;j<i0;j++)ensure(bytes[j]===0,'header-padding');
    for(let j=i0+4*K;j<v0;j++)ensure(bytes[j]===0,'value-padding');
    for(let j=0;j<K;j++)ensure(view.getUint32(i0+4*j,true)===chosen[j]&&
      eq(view.getFloat64(v0+8*j,true),values[chosen[j]]),'display-points');
    const s=header.statistics;
    ensure(eq(s.min,low)&&eq(s.max,high)&&s.finiteCount===spec.count&&s.missingCount===0,'display-statistics');
    if(!spec.main)prepared.set(spec.epoch,header.read_context);
  }
  function cursor(spec,first,index){
    const rows=window.__workflow.requests.slice(first).filter(r=>/\/(trace|display)\?/.test(r.url));
    ensure(rows.length===1,'cursor-count');
    const [row]=rows,url=new URL(row.url,location.href),q=url.searchParams;
    const start=20000*Math.floor(index/20000),count=Math.min(20000,spec.count-start);
    const ctx=prepared.get(spec.epoch),echo=row.result?.read_context;
    const path=spec.main?'/api/epochs/':'/api/trace-views/'+ctx?.token+'/epochs/';
    ensure(url.origin===location.origin&&url.pathname===path+spec.epoch+'/trace'&&
      row.method==='GET'&&!row.background&&row.status===200&&!row.error&&row.end!==undefined&&
      q.size===3&&q.get('stream_uuid')===spec.stream&&q.get('start')===String(start)&&q.get('count')===String(count)&&
      row.result&&!('candidate_scope_revision' in row.result)&&
      (spec.main?!('read_context' in row.result):ctx&&echo&&Object.keys(ctx).length===Object.keys(echo).length&&
        Object.entries(ctx).every(([k,v])=>echo[k]===v)),'cursor-route');
    const expected=source[spec.slot];
    samples(row.result,spec,expected,start,count);
    const text=label=>document.querySelector('[aria-label="'+label+'"]')?.textContent;
    ensure(text('Recorded sample index')?.replaceAll(',','')===String(index)&&
      text('Time from stream start in seconds')===String(index/10000)+' s'&&
      text('Recorded response and scientific units')===String(expected[index])+' mV','cursor-readout');
    return {index,start,count,exact_tile:true,exact_readout:true};
  }
  function verify(spec,record){
    const w=window.__workflow,values=source[spec.slot],draw=record.draw;
    const expected=points(values,draw.width);
    canvas(draw,values,expected);
    const matching=w.requests.filter(r=>r.url.includes('/epochs/'+spec.epoch+'/')&&/\/(display|trace)\?/.test(r.url));
    const current=matching.filter(r=>r.start>=record.start);
    const cached=['preloaded','revisit'].includes(spec.kind);
    ensure(current.length===(cached?0:1),'request-count');
    const row=current[0];
    if(row)ensure(row.status===200&&row.binary&&row.end<=draw.at,'wire-timing');
    if(cached){
      ensure(spec.main,'cache-owner');
      samples(window.__epochCache.peekWholeTrace(spec.id),spec,values,0,spec.count);
      const earlier=matching.filter(r=>r.end<=record.start);
      ensure(earlier.length===spec.count/100000,'preload-count');
      for(const [i,item] of earlier.entries()){
        const path=new URL(item.url,location.href),params=path.searchParams;
        ensure(path.origin===location.origin&&path.pathname==='/api/epochs/'+spec.epoch+'/trace'&&
          params.size===3&&params.get('stream_uuid')===spec.stream&&params.get('start')===String(i*100000)&&
          params.get('count')==='100000'&&item.method==='GET'&&item.status===200&&item.background&&
          !item.binary&&!item.error&&!('read_context' in item.result)&&!('candidate_scope_revision' in item.result),'preload-priority');
        samples(item.result,spec,values,i*100000,100000);
      }
    }else{
      ensure(!window.__epochCache.peekWholeTrace(spec.id),'geometry-in-raw-cache');
      geometry(row,spec,values,expected,draw.width);
    }
    return {point_count:expected.chosen.length,verified_samples:spec.count,canvas_exact:true,
      identity_exact:true,transport:cached?'cache':spec.main?'main-m4':'prepared-m4',
      requests:current.length,response_start_ms:row?row.headers-record.start:null,
      server_timing:row?.serverTiming??null,request_ms:row?row.start-record.start:null,received_ms:row?row.end-record.start:null};
  }
  window.__epochOracle={source,points,canvas,samples,verify,cursor};
}

import {traceDisplayPath,TRACE_GEOMETRY_TYPE,geometryEligible} from '../traces/traceDisplayGeometry.js';
import {requestMainDisplay,hasWholeTrace,requestWholeTrace,WHOLE_TRACE_WARM_MAX_SAMPLES} from '../api.js';
import {MAX_TRACE_SAMPLES} from '../traces/ui/traceGeometry.js';

// Start only a whole, unscoped trace from the actual clicked page. Curation
// overlays may copy the row, so match the page record by its scientific fields.
export function startRowTrace({uuid,row,page,preference,canvas,mainDisplay,revision,queryRevision,bindingVersion}){
  if(preference?.kind!=='whole'||!uuid||row?.epoch_uuid!==uuid||!queryRevision||
     page?.query_revision!==queryRevision||!Number.isSafeInteger(bindingVersion)||
     page.expected_binding_version!==bindingVersion||page.trace_read_context||
     !/^[a-f0-9]{64}$/.test(row.source_sha256)||!Array.isArray(page.epochs))return null;
  const record=page.epochs.find(item=>item.epoch_uuid===uuid);
  if(!record||record.cell_uuid!==row.cell_uuid||record.source_sha256!==row.source_sha256||
     !Array.isArray(record.streams)||record.streams!==row.streams)return null;
  const responses=record.streams.filter(stream=>stream.kind==='responses'&&stream.sample_count>0);
  const saved=preference.responseSelection;
  const stream=(saved?.epoch_uuid===uuid&&responses.find(item=>item.uuid===saved.stream_uuid))||responses[0];
  if(!stream?.uuid||!Number.isSafeInteger(stream.sample_count)||stream.sample_count<=MAX_TRACE_SAMPLES||
     stream.sample_count>WHOLE_TRACE_WARM_MAX_SAMPLES)return null;
  const controller=new AbortController();
  if(mainDisplay&&stream.sample_count>=100000){
    if(page.main_trace_display!==true||hasWholeTrace(revision,record,stream))return null;
    const width=canvas?.getBoundingClientRect().width;
    if(!width)return null;
    const physicalWidth=Math.max(1,width-103)*(window.devicePixelRatio||1);
    if(!geometryEligible(stream.sample_count,physicalWidth))return null;
    const path=traceDisplayPath(uuid,stream,null,physicalWidth,row.source_sha256);
    requestMainDisplay(path,{signal:controller.signal,headers:{Accept:TRACE_GEOMETRY_TYPE}},revision)
      .catch(()=>{/* The viewer owns validation and errors. */});
  }else{
    requestWholeTrace({revision,epoch:record,stream,signal:controller.signal}).catch(()=>{/* Viewer owns errors. */});
  }
  return controller;
}

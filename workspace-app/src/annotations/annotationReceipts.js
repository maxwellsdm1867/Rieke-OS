// Display only facts returned by a successful durable annotation POST. Never
// invent a protocol membership/query revision from an annotation receipt.
/**
 * @typedef {'cell'|'epoch'} TargetKind
 * @typedef {Record<string,number>} Revisions
 * @typedef {{target_kind:TargetKind,target_uuid:string,profile_uuid:string,author_name:string,
 *            tag:string,revision:number,added_at?:string|null,time_source?:string}} Chip
 * @typedef {{target_kind:TargetKind,target_uuid:string,revisions:Revisions,tags:Chip[]}} Target
 * @typedef {{version:number,targets:Target[]}} AnnotationReceipt
 * @typedef {Map<string,{target:Target,bytes:number}>} ReceiptStore
 * @typedef {{cell_tags?:Chip[],epoch_tags?:Chip[],effective_tags?:Chip[],revisions?:Partial<Record<TargetKind,Revisions>>}} Annotations
 * @typedef {{field?:string,not?:Filter,all?:Filter[],any?:Filter[]}} Filter
 */
const invalid=()=>{throw new Error('The saved annotation response could not be verified. Refresh tags before editing again.');};
/** @param {unknown} value */
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
/** @param {unknown} value */
const text=value=>typeof value==='string'&&value.length>0;
/** @param {number} value */
const revision=value=>Number.isSafeInteger(value)&&value>=0;
const TIME_SOURCES=['recorded','audit_event','approximate'];
// Per-tag added time is optional (older servers omit it) but never malformed.
/** @param {Chip} chip */
const tagTime=chip=>(chip.added_at===undefined||chip.added_at===null||(typeof chip.added_at==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(chip.added_at)&&Number.isFinite(Date.parse(chip.added_at))))
  &&(chip.time_source===undefined||TIME_SOURCES.includes(chip.time_source));
export const RECEIPT_LIMITS={targets:64,bytes:4*1024*1024};

/**
 * @param {{changed:number, targets:Record<string,Target>, persistence?:{database:string}}} result
 * @param {{target_uuids:string[], target_kind:TargetKind, profile_uuid:string, expected_revisions:Revisions}} request
 * @returns {AnnotationReceipt}
 */
export function confirmAnnotationReceipt(result,request){
  const ids=request?.target_uuids,kind=request?.target_kind,profile=request?.profile_uuid;
  if(!['cell','epoch'].includes(kind)||!text(profile)||!Array.isArray(ids)||!ids.length||new Set(ids).size!==ids.length||ids.some(id=>!text(id))||!record(request.expected_revisions))invalid();
  if(result?.persistence&&result.persistence.database!=='committed')invalid();
  if(!revision(result?.changed)||result.changed>ids.length||!record(result.targets)||Object.keys(result.targets).length!==ids.length)invalid();
  const targets=[];
  for(const id of ids){
    const value=result.targets[id],expected=request.expected_revisions[id];
    if(!revision(expected)||!record(value)||value.target_kind!==kind||value.target_uuid!==id||!record(value.revisions)||!Array.isArray(value.tags)||(value.revisions[profile]??0)<expected)invalid();
    for(const [author,version] of Object.entries(value.revisions))if(!text(author)||!revision(version)||version<1)invalid();
    const seen=new Set();
    for(const chip of value.tags){
      if(!record(chip)||chip.target_kind!==kind||chip.target_uuid!==id||!text(chip.profile_uuid)||!text(chip.author_name)||!text(chip.tag)||!chip.tag.trim()||[...chip.tag].length>255||!revision(chip.revision)||chip.revision<1||chip.revision!==value.revisions[chip.profile_uuid]||!tagTime(chip))invalid();
      const key=JSON.stringify([chip.profile_uuid,chip.tag]);if(seen.has(key))invalid();seen.add(key);
    }
    targets.push({target_kind:kind,target_uuid:id,revisions:{...value.revisions},tags:value.tags.map(chip=>({...chip}))});
  }
  return {version:1,targets};
}
/** @param {AnnotationReceipt} receipt */
export function fastAnnotationReceipt(receipt){return receipt?.version===1&&receipt.targets.length<=20&&JSON.stringify(receipt.targets).length*2<=RECEIPT_LIMITS.bytes;}
/**
 * @param {ReceiptStore} previous
 * @param {AnnotationReceipt} receipt
 */
export function mergeAnnotationReceipts(previous,receipt,limits=RECEIPT_LIMITS){
  const next=new Map(previous);let bytes=[...next.values()].reduce((sum,item)=>sum+item.bytes,0);
  for(const target of receipt.targets){
    const key=JSON.stringify([target.target_kind,target.target_uuid]),size=JSON.stringify(target).length*2;
    if(next.has(key)){bytes-=(/** @type {{bytes:number}} */ (next.get(key))).bytes;next.delete(key);}
    if(size<=limits.bytes){next.set(key,{target,bytes:size});bytes+=size;}
    while(next.size>limits.targets||bytes>limits.bytes){const first=/** @type {string} */ (next.keys().next().value);bytes-=(/** @type {{bytes:number}} */ (next.get(first))).bytes;next.delete(first);}
  }
  return next;
}
/**
 * @param {{epoch_uuid:string,cell_uuid:string,annotations?:Annotations}} epoch
 * @param {ReceiptStore} store
 */
export function applyAnnotationReceipts(epoch,store){
  if(!epoch?.annotations||!store.size)return epoch;
  const original=epoch.annotations,annotations={...original,revisions:{...original.revisions}};let changed=false;
  for(const kind of /** @type {const} */ (['cell','epoch'])){
    const id=kind==='cell'?epoch.cell_uuid:epoch.epoch_uuid,target=store.get(JSON.stringify([kind,id]))?.target;
    if(!target)continue;
    let chips=original[`${kind}_tags`]||[],versions=original.revisions?.[kind]||{};
    for(const [profile,version] of Object.entries(target.revisions)){
      if(version<(versions[profile]??0))continue;
      chips=[...chips.filter(chip=>chip.profile_uuid!==profile),...target.tags.filter(chip=>chip.profile_uuid===profile)];
      versions={...versions,[profile]:version};changed=true;
    }
    annotations[`${kind}_tags`]=chips;annotations.revisions[kind]=versions;
  }
  if(!changed)return epoch;
  annotations.effective_tags=[...(annotations.cell_tags||[]),...(annotations.epoch_tags||[])];
  return {...epoch,annotations};
}
// Read tokens that omit project-wide shared tags: Main protocol-state-v4/v5 and the
// frozen Workbench candidate scope (advertised only when no predicate reads tags).
export const STABLE_TAG_AUTHORITY_CONTRACTS=Object.freeze(['protocol-state-v4','protocol-state-v5','workbench-candidate-scope-v2']);
/** @param {{query_revision_contract:string}} protocol */
export function stableTagAuthority(protocol){return STABLE_TAG_AUTHORITY_CONTRACTS.includes(protocol?.query_revision_contract);}
/** @param {Record<string,string>} [filters] */
export function annotationFilterNeedsRefresh(filters={}){if(filters.metadata_predicate){try{
  /** @type {(node:Filter)=>boolean} */
  const walk=node=>!!node?.field?.startsWith('annotations/')||!!node?.field?.startsWith('curation/')||!!node?.not&&walk(node.not)||(node?.all||node?.any||[]).some(walk);if(walk(JSON.parse(filters.metadata_predicate)))return true;}catch{return true;}}return ['tag','tagged','tag_predicate'].some(key=>Object.hasOwn(filters,key));}

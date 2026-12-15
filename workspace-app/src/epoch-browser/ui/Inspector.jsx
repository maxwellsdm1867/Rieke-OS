import {offerPreparedGeometry} from '../../traces/traceDisplayGeometry.js';
import {startRowTrace} from '../rowTrace.js';
import {selectPreparedTraceContext} from '../../traces/traceReadContext.js';
import {useSemanticReset} from '../../useSemanticReset.js';
import {RetainedPortal,useRetainedView,useRetainedViewProtection} from '../../retainedWorkspaceViews.js';
import {useSelectedEpochView} from '../../incoming-workbench/useSelectedEpochView.js';
import {EpochHighlightTools} from './EpochBrowserChrome.jsx';
import {mergeEpochSelection} from '../../epochSelection.js';
import {incomingTreeSelectionScope} from '../../incoming-workbench/incomingSelection.js';
import {useWorkspaceRequest,useWorkspaceRequestScope} from '../../workspaceRequest.js';
import {useTreeBranchReads} from '../../tree-ancestors/treeBranchReads.jsx';
import {useUnmountGuard} from '../../useUnmountGuard.js';
import EpochViewer from './EpochViewer.jsx';
import SelectionMaskDialog from '../../exports/ui/SelectionMaskDialog.jsx';
import {NavigationLoadingProvider} from '../../components/NavigationLoading.jsx';
import {advanceEpochIntent, epochIntentAt, epochAtIntent} from '../epochNavigationIntent.js';
import {SourceEligibilityNotice} from '../../components/Common.jsx';
import {useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {curationReceipts} from '../curationReceipts.js';
import {useEpochListRecovery} from '../useEpochListRecovery.js';
import EpochListRefreshDialog from './EpochListRefreshDialog.jsx';
import PinnedMembershipRemovalDialog from './PinnedMembershipRemovalDialog.jsx';
import {loadProtocolSelection} from '../epochBrowserSource.js';
import {useSelectedEpochCellCount} from '../useSelectedEpochCellCount.js';
import {GitBranch, Check, X, Eye, Upload, Download, FileJson} from 'lucide-react';
import {api as defaultApi, useResource, useEpochResource, useEpochPrefetch, useWholeTraceWarm, number, humanize, resolveCurationTargets} from '../../api.js';
import {epochPrefetchPaths,wholeTracePrefetchPath} from '../../resourceCache.js';
import {useEpochInspection} from '../useEpochInspection.js';
import {Badge} from '../../components/Common.jsx';
import EpochConnections from './EpochConnections.jsx';
import './InspectorPolish.css';
import EpochTags from '../../annotations/ui/EpochTags.jsx';
import IncomingEpochReview from '../../incoming-workbench/ui/IncomingEpochReview.jsx';
import IncomingSelectionTools from '../../incoming-workbench/ui/IncomingSelectionTools.jsx';
import IncomingTagSummary from '../../incoming-workbench/ui/IncomingTagSummary.jsx';
import {incomingTagSummary} from '../../incoming-workbench/incomingTagSummary.js';
import AnnotationTags from '../../annotations/ui/AnnotationTags.jsx';
import TagExchangeControls from '../../annotations/ui/TagExchangeControls.jsx';
import './Inspector.css';

import {frozenReadPath,frozenReadQuery,frozenPresentationScope,frozenTreePresentationScope} from '../frozenReadContext.js';
export const FROZEN_CANDIDATE_INSPECTOR_SUPPORTED=Trace.supportsFrozenReadContext===true;

import {CELL_WINDOW} from '../cellWindows.js';
import {useCellWindows} from '../useCellWindows.js';
import {inspectionSearches} from '../inspectionScope.js';
import {saveCurationSelection} from '../curationSelection.js';
import {useAnnotationReceipts} from '../../annotations/useAnnotationReceipts.js';
import {stableTagAuthority,annotationFilterNeedsRefresh} from '../../annotations/annotationReceipts.js';
import {datedCellLabel} from '../../recording-import/recordingIdentity.js';
import {restoredEpochFocus} from '../../workspace-navigation/workspaceNavigation.js';
import Trace from '../../traces/ui/TraceViewer.jsx';
import {inspectorPaneSizes, epochShortcutDirection, resourceForPath} from '../inspectorInteraction.js';
export {Trace};

function membershipViewLease(view,retirement){
  const generation=retirement.current;
  const chain=[];for(let activity=view?.activity;activity;activity=activity.parent)chain.push({activity,token:activity.token});
  return ()=>retirement.current===generation&&view?.active!==false&&chain.every(({activity,token})=>activity.active!==false&&activity.token===token);
}

function InspectorContent({protocol,projectId,initialEpochUuid=null,cellScope,filters:baseFilters,revision,structureRevision=revision,metadataPresentationRevision=structureRevision,annotationChange=null,onChange,onRefreshEpochs,onBack,onImport,onStores,onExport,onReviewDetails,splitRecipe=['date','cell','block'],onSplitChange,initialNavigation=null,onSessionChange,onQC,onTagFilter,onFilterChange,toolbarTarget=null,readContext:incomingReadContext=null,onSelectionChange,onReviewDecision,draftSelection=null,draftSelectionTarget=null,readPaused:ownerReadPaused=false,browseRequest=0,initialPageRead=null,traceReadContext:contextTraceReadContext=undefined}) {
  const api=useWorkspaceRequest(defaultApi),requestScope=useWorkspaceRequestScope(),pageSize=requestScope?.pageSize??60;
  const retainedView=useRetainedView(),membershipSelectionRequest=useRef(null),membershipVisibilityGeneration=useRef(0);
  const inheritedTreeReadOwner=useTreeBranchReads(),treeReadOwner=requestScope?null:inheritedTreeReadOwner;
  // Page/tree read keys follow the owner's presentation identity: focus and
  // visibility revoke leases (checked live via active()) without re-reading.
  const treeOwnerIdentity=treeReadOwner?(treeReadOwner.presentationIdentity??treeReadOwner.identity):undefined;
  const id=protocol.definition.protocol_uuid,annotationOrigin=useId();
  const membershipEditable=!!protocol.definition.initial_revision_uuid&&!incomingReadContext&&!requestScope;
  const selectedViewState=useSelectedEpochView({projectId,protocolId:id,context:incomingReadContext,filters:baseFilters,
    selected:draftSelection?.selected,paused:ownerReadPaused,disabled:!!draftSelection?.disabled,request:api});
  const selectedView=selectedViewState.selected,viewWorking=selectedViewState.pending;
  const readPaused=ownerReadPaused||viewWorking;
  const readContext=selectedViewState.context,filters=selectedViewState.filters;
  const setSelectedView=selectedViewState.clear;
  const selectionScope=JSON.stringify([readContext?.cohort_key||readContext?.root,readContext?.actor,id,baseFilters,cellScope]);
  const requestedCellFocus=filters?.cell_uuid&&filters.cell_uuid!==cellScope?null:(cellScope || null);
  const [focusCell,setFocusCell]=useState(initialNavigation&&Object.hasOwn(initialNavigation,'focusCell')?initialNavigation.focusCell:requestedCellFocus);
  const [offset,setOffset]=useState(initialNavigation?.offset || 0), [focused,setFocused]=useState(()=>restoredEpochFocus(initialNavigation,initialEpochUuid)), [localTargets,setTargets]=useState([]);
  const targets=readContext&&draftSelection?draftSelection.selected||[]:localTargets;
  const hasIncomingSelectionTools=!!(readContext&&draftSelection&&draftSelectionTarget);
  const [treeSelectionIntent,setTreeSelectionIntent]=useState(null);
  const [treeSelectionFeedback,setTreeSelectionFeedback]=useState(''),treeSelectionOwnerMounted=useRef(false);
  useLayoutEffect(()=>{treeSelectionOwnerMounted.current=true;return()=>{treeSelectionOwnerMounted.current=false;};},[]);
  const reportTreeSelectionFeedback=useCallback(message=>{if(treeSelectionOwnerMounted.current)setTreeSelectionFeedback(message);},[]);
  const [cellTagRequest,setCellTagRequest]=useState(null);
  const [annotationDrafts,setAnnotationDrafts]=useState(initialNavigation?.annotationDrafts||{});
  const rememberAnnotationDraft=useCallback((key,value)=>setAnnotationDrafts(previous=>{if(previous[key]===value)return previous;const next={...previous};if(value)next[key]=value;else delete next[key];return next;}),[]);
  const [tagFocus,setTagFocus]=useState(0),[epochTagFocus,setEpochTagFocus]=useState(0);
  const [tag,setTag]=useState(typeof initialNavigation?.curationTagDraft==='string'?initialNavigation.curationTagDraft:''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  useRetainedViewProtection({dirty:!!tag.trim()||Object.keys(annotationDrafts).length>0,busy});
  useUnmountGuard(!!tag.trim(),'Save or clear the unfinished epoch tag before unmounting.');
  const [operationMessage,setOperationMessage]=useState(''),[maskMessage,setMaskMessage]=useState('');
  const [membershipRemoval,setMembershipRemoval]=useState(null),pendingMembershipRemoval=useRef(null),committedMembershipAuthority=useRef(null);
  const maskInput=useRef(null);
  const [pendingNavigation,setPendingNavigation]=useState(null);
  const [listNavigationRequest,setListNavigationRequest]=useState(0);
  const navigationIntent=useRef(null),anchorSteps=useRef(0),selectionNavigation=useRef(null);
  function selectEpoch(uuid){setListNavigationRequest(value=>value+1);navigationIntent.current=null;anchorSteps.current=0;setPendingNavigation(null);setFocused(uuid);}
  const externalSplitKey=splitRecipe.join(',');
  const previousExternalSplit=useRef(externalSplitKey);
  const [splits,setSplits]=useState(externalSplitKey),layoutPreparation=useRef(null);
  const [masksOpen,setMasksOpen]=useState(false);
  const [metadataOpen,setMetadataOpen]=useState(()=>{try{const saved=localStorage.getItem('workspace.inspector.metadata');return saved===null?window.innerWidth>=1350:saved==='true';}catch{return true;}});
  function toggleMetadata(next){setMetadataOpen(next);try{localStorage.setItem('workspace.inspector.metadata',String(next));}catch{}}
  const [designMode,setDesignMode]=useState(initialNavigation?.designMode || false),[designPath,setDesignPath]=useState(initialNavigation?.designPath || []);
  const [designNavigation,setDesignNavigation]=useState(initialNavigation?.designNavigation||null);
  const [listNavigation,setListNavigation]=useState(initialNavigation?.listNavigation||null);
  const changeSplits=useCallback(fields=>{const next=fields.join(',');layoutPreparation.current=JSON.stringify([id,filters||{},next]);setSplits(next);setDesignPath([]);setDesignNavigation(null);},[id,JSON.stringify(filters)]);
  const takeLayoutPreparation=useCallback(scope=>{const key=JSON.stringify([scope.protocolId,scope.filters||{},scope.splits||'']);if(layoutPreparation.current!==key)return false;layoutPreparation.current=null;return true;},[]);
  const [collapseRequest,setCollapseRequest]=useState(0);
  const [treeOpen,setTreeOpen]=useState(initialNavigation?.treeOpen ?? true),[treeMode,setTreeMode]=useState(initialNavigation?.treeMode ?? false);
  // A tab reselection is a view intent, not a new recording authority. Keep
  // mounted rows, scroll, focus and trace; only leave the tree designer.
  const previousBrowseRequest=useRef(browseRequest);
  useEffect(()=>{
    if(previousBrowseRequest.current===browseRequest)return;
    previousBrowseRequest.current=browseRequest;
    setDesignMode(false);setTreeMode(false);setTreeOpen(true);
  },[browseRequest]);
  const queries=inspectionSearches(filters,focusCell);
  const protocolSearch=frozenReadQuery(readContext,queries.protocol),search=frozenReadQuery(readContext,queries.navigation);
  const readRoot=readContext?.root||`/protocols/${id}`;
  const presentationScope=frozenPresentationScope(readContext,id,protocolSearch);
  const preserveCandidateView=typeof readContext?.cohort_key==='string'&&!!readContext.cohort_key;
  function selectTargets(value){const next=typeof value==='function'?value(targets):value;if(!incomingReadContext?.selection_manifests&&next.length>1000){setError('Select at most 1000 epochs.');return;}setTargets(next);onSelectionChange?.([...next]);if(selectedView)setSelectedView(null);}
  const annotationState=useAnnotationReceipts({revision,stableAuthority:stableTagAuthority(protocol),filters});
  const pageRevision=annotationState.authorityRevision;
  const treeIntentScope=incomingTreeSelectionScope({projectId,protocolId:id,readContext,filters,splits,revision:pageRevision});
  const highlightScope=JSON.stringify([projectId,frozenTreePresentationScope({projectId,protocolId:id,readContext,filters,splits})||treeIntentScope,readContext?.actor,splits,designMode,treeMode]);
  const [highlightState,setHighlightState]=useState({scope:null,ids:[]});
  const highlightedEpochs=highlightState.scope===highlightScope?highlightState.ids:[];
  const highlightOwner=useMemo(()=>({scope:highlightScope}),[highlightScope]);
  const committedHighlightScope=useRef(null);
  useSemanticReset(highlightScope,()=>setHighlightState({scope:highlightScope,ids:[]}));
  useLayoutEffect(()=>{committedHighlightScope.current=highlightOwner;return()=>{committedHighlightScope.current=null;};},[highlightOwner]);
  function setHighlightedEpochs(update){
    if(committedHighlightScope.current!==highlightOwner)return;
    setHighlightState(old=>{const ids=old.scope===highlightScope?old.ids:[];return {scope:highlightScope,ids:typeof update==='function'?update(ids):[...update]};});
  }
  function applyHighlighted(selected){
    if(!readContext||!cellsReady||busy||draftSelection?.disabled||readPaused||committedHighlightScope.current!==highlightOwner||!highlightedEpochs.length)return;
    try{const ids=new Set(highlightedEpochs);selectOverviewTargets(selected?mergeEpochSelection(targets,highlightedEpochs,readContext?.selection_manifests?Infinity:1000):targets.filter(uuid=>!ids.has(uuid)));}
    catch(error){setError(error.message);}
  }

  useLayoutEffect(()=>{setTreeSelectionIntent(old=>old&&old.scope!==treeIntentScope?null:old);},[treeIntentScope]);
  const cellScopeKey=JSON.stringify([projectId,treeOwnerIdentity,readRoot,id,protocolSearch]),confirmedCells=useRef(null);
  const anchorHandoff=useRef(null);
  const recoveryScope=JSON.stringify([cellScopeKey,pageRevision,structureRevision,protocol.query_revision,protocol.expected_binding_version]);
  const listRecovery=useEpochListRecovery(recoveryScope,{automatic:!readContext,blocked:readPaused||busy,
    onRefresh:()=>{if(readContext&&onRefreshEpochs&&onRefreshEpochs()===false)return false;anchorHandoff.current=null;return true;}});
  const listReadRevision=JSON.stringify([pageRevision,listRecovery.revision]);
  const navigationReadKey=JSON.stringify([cellScopeKey,focusCell,listRecovery.revision,pageRevision,annotationState.kept?pageRevision:revision,structureRevision,protocol.query_revision,protocol.expected_binding_version]);
  // The all-cell list is identical for every offset/anchor page of one exact
  // scope and revision. Request it with the first page only; later page turns
  // reuse the confirmed list (same navigationReadKey) without a full-cell payload.
  const [cellRefresh,setCellRefresh]=useState(0);
  const includeCells=useMemo(()=>!focusCell&&confirmedCells.current?.key!==navigationReadKey,[focusCell,navigationReadKey,offset,pendingNavigation?.anchorUuid,cellRefresh]);
  const pagedCells=!readContext&&!requestScope,cellWindowQuery=pagedCells?`&cells_limit=${CELL_WINDOW}`:'';
  const rowsPath=`${readRoot}/epochs?${search}&${pendingNavigation?.anchorUuid?`anchor_uuid=${encodeURIComponent(pendingNavigation.anchorUuid)}`:`offset=${offset}`}&limit=${pageSize}${includeCells?`&include_cells=true${cellWindowQuery}`:''}`;
  // A new owner or descriptor must obtain its own receipt, including at the
  // same URL. Keep the annotation idle delay except for explicit navigation.
  const pageReadRevision=JSON.stringify([pageRevision,listRecovery.revision,projectId,treeOwnerIdentity,protocol.query_revision,protocol.expected_binding_version]);
  // A resolved off-page anchor already holds its whole page: offer it once to
  // the identical offset read that follows, instead of reading it twice.
  const loadedRows=useResource(rowsPath,pageReadRevision,0,{paused:readPaused||annotationState.dirty&&!pendingNavigation,initialRead:anchorHandoff.current??(listRecovery.revision===0?initialPageRead:null)});
  const rows=resourceForPath(loadedRows,rowsPath);
  // The compact page receipt owns current curation authority and exact filtered
  // cell counts. A focused navigation page needs a separate all-cell receipt.
  const cellRows=useResource(focusCell?`${readRoot}/epochs?${protocolSearch}&offset=0&limit=1&include_cells=true${cellWindowQuery}`:null,pageReadRevision,0,{paused:readPaused||annotationState.dirty&&!pendingNavigation});
  const cellPage=focusCell?cellRows:rows;
  const queryRevision=rows.data?.query_revision,bindingVersion=rows.data?.expected_binding_version;
  // Own curation receipts overlay rows in place; a page outside the receipt
  // chain (another actor or a reload after other changes) retires the chain.
  const curationVersion=useSyncExternalStore(curationReceipts.subscribe,curationReceipts.version,curationReceipts.version);
  useEffect(()=>{if(!readContext&&typeof queryRevision==='string')curationReceipts.observe(id,queryRevision);},[readContext,id,queryRevision]);
  const applyEpoch=useCallback(epoch=>{const tagged=annotationState.apply(epoch);return readContext?tagged:curationReceipts.apply(id,tagged);},[annotationState.apply,readContext,id,curationVersion]);
  const pageReady=!readPaused&&!annotationState.dirty&&!rows.loading&&!rows.error&&typeof queryRevision==='string'&&!!queryRevision&&Number.isSafeInteger(bindingVersion)&&bindingVersion>=0;
  const pageCellsReady=pageReady&&!cellPage.loading&&!cellPage.error&&cellPage.data?.query_revision===queryRevision&&cellPage.data?.expected_binding_version===bindingVersion;
  // A page without cells may reuse only a list confirmed at this exact key AND
  // the same server query revision/binding; otherwise re-request the list.
  const reusedCellsStale=!focusCell&&pageCellsReady&&!Array.isArray(rows.data?.cells)&&(confirmedCells.current?.key!==navigationReadKey||confirmedCells.current.queryRevision!==queryRevision||confirmedCells.current.bindingVersion!==bindingVersion);
  const cellsReady=pageCellsReady&&!reusedCellsStale;
  useLayoutEffect(()=>{if(reusedCellsStale){confirmedCells.current=null;setCellRefresh(value=>value+1);}},[reusedCellsStale]);
  const committedNavigationReadKey=useRef(null);
  useLayoutEffect(()=>{committedNavigationReadKey.current=navigationReadKey;},[navigationReadKey]);
  const windowQueryRevision=queryRevision??(confirmedCells.current?.key===navigationReadKey?confirmedCells.current.queryRevision:null);
  const windowBindingVersion=bindingVersion??(confirmedCells.current?.key===navigationReadKey?confirmedCells.current.bindingVersion:null);
  const cellList=useCellWindows(JSON.stringify([navigationReadKey,windowQueryRevision,windowBindingVersion]),async (after,{signal})=>{
    const data=await api(`${readRoot}/epochs?${protocolSearch}&offset=0&limit=1&include_cells=true&cells_limit=${CELL_WINDOW}&cells_after=${after}`,{signal});
    if(data.query_revision!==queryRevision||data.expected_binding_version!==bindingVersion)throw Error('Cell membership changed. Refresh the list.');
    return data;
  },{enabled:pagedCells&&cellsReady});
  useLayoutEffect(()=>{if(pagedCells&&cellsReady&&Array.isArray(cellPage.data?.cells))cellList.accept(cellPage.data);},[pagedCells,cellsReady,cellPage.data,navigationReadKey,queryRevision,bindingVersion]);
  const freshCells=cellsReady&&Array.isArray(cellPage.data?.cells)?cellPage.data.cells:null;
  useLayoutEffect(()=>{if(freshCells)confirmedCells.current={scope:cellScopeKey,presentationScope,key:navigationReadKey,cells:freshCells,queryRevision,bindingVersion};},[cellScopeKey,presentationScope,navigationReadKey,freshCells,queryRevision,bindingVersion]);
  // Keep expanded branches mounted during same-scope refresh, while their
  // controls remain disabled until both authority receipts agree again.
  // Summaries follow tag receipts in place (the frozen page is not re-read for a tag).
  const incomingTags=useMemo(()=>readContext&&pageReady?incomingTagSummary(Array.isArray(rows.data?.epochs)?{...rows.data,epochs:rows.data.epochs.map(annotationState.apply)}:rows.data):null,[readContext,pageReady,rows.data,annotationState.apply]);
  const retainedCells=(pagedCells?cellList.cells:null)||freshCells||(confirmedCells.current?.presentationScope===presentationScope?confirmedCells.current.cells:[]);
  const viewCells=useMemo(()=>readContext&&incomingTags?retainedCells.map(cell=>incomingTags.cellTags[cell.cell_uuid]?{...cell,annotations:{...cell.annotations,cell_tags:incomingTags.cellTags[cell.cell_uuid]}}:cell):retainedCells,[readContext,incomingTags,retainedCells]);
  const cellRevisionError=pageReady&&!cellPage.loading&&cellPage.data&&!cellsReady;
  // A missing cell summary already has its own demand read above. Recover only
  // an actual receipt conflict, not that ordinary summary handoff.
  const cellReceiptMismatch=pageReady&&!cellPage.loading&&cellPage.data&&(cellPage.data.query_revision!==queryRevision||cellPage.data.expected_binding_version!==bindingVersion);
  const staleList=cellReceiptMismatch||rows.errorStatus===409||cellPage.errorStatus===409;
  const [refreshPrompt,setRefreshPrompt]=useState(null);
  useEffect(()=>{if(staleList&&!listRecovery.request())setRefreshPrompt(pageReadRevision);},[staleList,listRecovery.request,pageReadRevision]);
  // A navigation request does not change the membership of already loaded cell
  // pages. Retain their read authority only inside this exact committed scope.
  // Save, range-selection and inclusion controls still require cellsReady.
  // Anchor resolution starts an offset read after pendingNavigation clears.
  // Keep the exact list identity through that handoff; writes still need cellsReady.
  const navigatingSameScope=!readPaused&&rows.loading&&!rows.error&&!annotationState.dirty&&confirmedCells.current?.key===navigationReadKey;
  const navigationReady=cellsReady||navigatingSameScope;
  // List identity is presentation only: same-scope errors must not tear it down.
  // Navigation and scientific edits remain gated by the fresh receipts above.
  const listQueryRevision=queryRevision??((confirmedCells.current?.key===navigationReadKey||(listRecovery.revision>0&&confirmedCells.current?.scope===cellScopeKey))?confirmedCells.current.queryRevision:(preserveCandidateView&&protocol.query_revision===readContext.candidate_scope_revision?protocol.query_revision:undefined));

  const [treeReceipt,setTreeReceipt]=useState(null);
  const treePage=treeReceipt?.data;
  const [treeStatus,setTreeStatus]=useState({loading:true,error:null});
  // A focus locator and its resulting offset page share the last confirmed
  // selection authority. They do not make tag/inclusion receipts writable.
  const selectionReceipt=cellsReady?{key:navigationReadKey,queryRevision,bindingVersion}:confirmedCells.current;
  const selectionNavigationPending=selectionNavigation.current===navigationReadKey&&rows.loading&&!rows.error;
  useLayoutEffect(()=>{if(rows.error||!rows.loading&&!pendingNavigation)selectionNavigation.current=null;},[rows.error,rows.loading,pendingNavigation]);
  // Scope exists during render; its cache activates in the provider layout effect.
  // Initiation/completion still check the captured owner live via current().
  const selectionOwnerReady=!treeReadOwner||treeReadOwner.available;
  const selectionAvailable=!readPaused&&!annotationState.dirty&&!busy&&!draftSelection?.disabled&&selectionOwnerReady&&
    selectionReceipt?.key===navigationReadKey&&(cellsReady||selectionNavigationPending)&&!cellPage.error;
  const selectionIdentity=JSON.stringify([navigationReadKey,selectionReceipt?.queryRevision,selectionReceipt?.bindingVersion,treeOwnerIdentity??null]);
  const treeSelectionAuthority={identity:selectionIdentity,available:!!selectionAvailable,
    current:()=>committedNavigationReadKey.current===navigationReadKey&&(!treeReadOwner||treeReadOwner.available&&treeReadOwner.active())};
  const designAuthorityKey=JSON.stringify([treeOwnerIdentity,id,protocolSearch,splits,pageRevision,readContext,protocol.query_revision,protocol.expected_binding_version]);
  const treeReceiptCurrent=treeReceipt?.scope===designAuthorityKey;
  const designFocusReady=!focused||treeReceiptCurrent&&(treeReceipt.focused===focused||treePage?.epochs?.some(row=>row.epoch_uuid===focused));
  const designBlocked=designMode&&(treeStatus.scope!==designAuthorityKey||treeStatus.loading||!!treeStatus.error||!designFocusReady||treeReadOwner&&!treeReadOwner.active());
  const designSelectionAuthority={...treeSelectionAuthority,identity:JSON.stringify([selectionIdentity,designAuthorityKey,treeReceiptCurrent?treePage?.revision:null]),
    available:!!(selectionAvailable&&treeReceiptCurrent&&treePage?.revision&&treeStatus.scope===designAuthorityKey&&!treeStatus.error)};
  const receiveTreeStatus=value=>setTreeStatus({...value,scope:designAuthorityKey});
  function openTreeDesign(){setTreeStatus({loading:true,error:null});setDesignMode(true);setTreeOpen(true);}
  const tree={data:treePage,...treeStatus};
  const receiveTree=useCallback(data=>setTreeReceipt({scope:designAuthorityKey,focused,data}),[designAuthorityKey,focused]);
  useEffect(()=>setTreeReceipt(null),[id,protocolSearch,splits,pageRevision]);
  const layoutRef=useRef(null),[layoutWidth,setLayoutWidth]=useState(1100);
  const [paneWidths,setPaneWidths]=useState(()=>{try{return JSON.parse(localStorage.getItem('workspace.inspector.paneWidths')||'{}');}catch{return {};}});
  const paneSizes=inspectorPaneSizes(layoutWidth,paneWidths||{},treeOpen,!designMode&&metadataOpen);
  const changePane=(key,value)=>setPaneWidths(old=>({...old,[key]:value}));
  const savePane=(key,value)=>{setPaneWidths(old=>{const next={...old,[key]:value};try{localStorage.setItem('workspace.inspector.paneWidths',JSON.stringify(next));}catch{}return next;});};
  useEffect(()=>{const element=layoutRef.current;if(!element)return;const observer=new ResizeObserver(entries=>setLayoutWidth(entries[0].contentRect.width));observer.observe(element);return()=>observer.disconnect();},[]);
  const inspection=useEpochInspection({focused,path:focused?(readContext?frozenReadPath(readContext,id,`/epochs/${focused}`):`/epochs/${focused}?protocol_uuid=${id}`):null,
    row:rows.data?.epochs?.find(row=>row.epoch_uuid===focused),scope:JSON.stringify([projectId,navigationReadKey,readContext]),revision:annotationState.epochRevision,cache:!readContext,paused:readPaused,readContext,reloadRow:loadedRows.reload});
  const epoch=inspection.resource;
  const focusedEpoch=useMemo(()=>(!readContext&&!filters?.metadata_predicate||pageReady&&rows.data?.epochs?.some(row=>row.epoch_uuid===focused))&&epoch.data?.epoch_uuid===focused?applyEpoch(epoch.data):null,[readContext,filters?.metadata_predicate,pageReady,rows.data,epoch.data,focused,applyEpoch]);
  // Initial selected intent still holds its parent page until the manifest
  // arrives. That page cannot offer a selected capability. Renewals retain an
  // existing selected token/page for inert display and keep strict validation.
  const preparedDisplayPage=viewWorking&&selectedView&&!readContext?.selection_token?null:rows.data;
  const preparedTraceReadContext=selectPreparedTraceContext({page:preparedDisplayPage,context:contextTraceReadContext,
    selected:!!selectedView||!!readContext?.selection_token,projectUuid:projectId,protocolUuid:id,
    candidateUuid:readContext?.root?.split('/').at(-1)});
  // Captured display rows belong to the capability, independent of annotation
  // freshness. Retain only the focused row; never broaden a selected page.
  const displayRow=rows.data?.epochs?.find(row=>row.epoch_uuid===focused);
  const displayKey=preparedTraceReadContext?JSON.stringify([projectId,requestScope?.identity,preparedTraceReadContext,readContext?.selection_token,focused]):null;
  const [clickedDisplay,setClickedDisplay]=useState(null);
  const displayLifetime=useMemo(()=>({}),[requestScope,navigationReadKey,JSON.stringify(preparedTraceReadContext)]);
  const committedDisplayLifetime=useRef(null);
  useLayoutEffect(()=>{committedDisplayLifetime.current=displayLifetime;return()=>{committedDisplayLifetime.current=null;};},[displayLifetime]);
  const capturedDisplay=useRef(null);
  const clickedDisplayCurrent=clickedDisplay?.lifetime===displayLifetime&&clickedDisplay.key===displayKey;
  const traceEpoch=displayKey&&Array.isArray(displayRow?.streams)?displayRow:
    displayKey&&clickedDisplayCurrent?clickedDisplay.row:
    displayKey&&capturedDisplay.current?.key===displayKey&&capturedDisplay.current.owner===requestScope?capturedDisplay.current.row:null;
  // Only central-page rows enter refresh retention. A clicked-row offer cannot
  // outlive its exact navigation/owner lifetime while its anchor is pending.
  useLayoutEffect(()=>{
    if(displayKey&&Array.isArray(displayRow?.streams))capturedDisplay.current={key:displayKey,row:displayRow,owner:requestScope};
    else if(capturedDisplay.current?.key!==displayKey||capturedDisplay.current?.owner!==requestScope)capturedDisplay.current=null;
  },[displayKey,displayRow,requestScope]);
  const neighborIndex=rows.data?.epochs?.findIndex(row=>row.epoch_uuid===focused)??-1;
  // Trace samples follow structure/source events only: curation and tag
  // receipts never re-read or re-warm unchanged recorded samples.
  const traceRevision=structureRevision;
  const traceWarm=!readContext&&!annotationState.dirty&&!epoch.loading&&!rows.loading&&neighborIndex>=0;
  useEpochPrefetch(traceWarm?epochPrefetchPaths(rows.data.epochs,neighborIndex,wholeTracePrefetchPath,{progressive:true,activeCellOnly:true}):[],traceRevision,180,{traces:true,traceOnly:true,progressive:true,concurrency:2});
  useWholeTraceWarm(traceWarm?rows.data.epochs[neighborIndex+1]??null:null,traceRevision);
  const metadataCatalog=useResource(metadataOpen&&!designMode?'/metadata/fields':null,structureRevision);
  const scopeIdentity=JSON.stringify([readRoot,id,requestedCellFocus,presentationScope,initialEpochUuid]);
  const attemptedFocusLocator=useRef(null);
  const focusLocatorKey=JSON.stringify([readRoot,search,pageRevision,focused]);
  useEffect(()=>{
    if(!pageReady||pendingNavigation||!focused)return;
    if(rows.data.epochs.some(row=>row.epoch_uuid===focused)){attemptedFocusLocator.current=focusLocatorKey;return;}
    if(attemptedFocusLocator.current===focusLocatorKey)return;
    attemptedFocusLocator.current=focusLocatorKey;
    navigationIntent.current=null;anchorSteps.current=0;setPendingNavigation({anchorUuid:focused,direction:0});
  },[pageReady,pendingNavigation,focused,rows.data,focusLocatorKey]);
  const readAuthority=JSON.stringify([readRoot,protocolSearch,pageRevision]);
  const previousReadAuthority=useRef({readAuthority,presentationScope});
  useEffect(()=>{
    const previous=previousReadAuthority.current;
    previousReadAuthority.current={readAuthority,presentationScope};
    if(!preserveCandidateView||previous.readAuthority===readAuthority||previous.presentationScope!==presentationScope)return;
    // Keep the UUID focus intent, but discard ordinals and temporary selection
    // authority from the previous receipt. Fresh pages revalidate the UUID.
    navigationIntent.current=null;anchorSteps.current=0;setPendingNavigation(null);
    if(!readContext)selectTargets([]);
  },[readAuthority,presentationScope,preserveCandidateView,onSelectionChange]);
  const curationIdentity=JSON.stringify([readRoot,id,protocolSearch,focusCell,protocol.query_revision,protocol.expected_binding_version??0,queryRevision,bindingVersion,revision,focused,targets]);
  const curationGeneration=useRef(0),curationRequest=useRef(null),mounted=useRef(false),committedCurationIdentity=useRef(null);
  const changedCallback=useRef(onChange);changedCallback.current=onChange;
  useLayoutEffect(()=>{
    mounted.current=true;committedCurationIdentity.current=curationIdentity;curationGeneration.current++;
    return()=>{mounted.current=false;curationGeneration.current++;curationRequest.current?.abort();};
  },[curationIdentity]);
  const membershipReady=membershipEditable&&!readContext&&!designBlocked&&!busy&&!readPaused&&pageReady&&cellsReady;
  const selectedCells=useSelectedEpochCellCount({projectId,selected:targets,readContext,request:api,
    scope:JSON.stringify([id,protocolSearch,protocol.query_revision,protocol.expected_binding_version,queryRevision,bindingVersion,revision,structureRevision,requestScope?.identity]),paused:readPaused});
  const membershipAuthority=JSON.stringify([projectId,protocol.definition.initial_revision_uuid,curationIdentity,membershipReady]);
  const membershipSelectionOwner=useMemo(()=>({}),[projectId,protocol.definition.initial_revision_uuid,curationIdentity,readPaused]);
  const committedMembershipSelectionOwner=useRef(null);
  useLayoutEffect(()=>{
    committedMembershipAuthority.current=membershipAuthority;
    committedMembershipSelectionOwner.current=membershipSelectionOwner;
    return()=>{committedMembershipAuthority.current=null;committedMembershipSelectionOwner.current=null;pendingMembershipRemoval.current=null;};
  },[membershipAuthority,membershipSelectionOwner]);
  useLayoutEffect(()=>{
    if(membershipViewLease(retainedView,membershipVisibilityGeneration)())return;
    membershipVisibilityGeneration.current++;
    pendingMembershipRemoval.current=null;setMembershipRemoval(null);
    membershipSelectionRequest.current?.abort();
  },[retainedView]);
  const previousScope=useRef({key:scopeIdentity,id,initialEpochUuid});
  // Child tree effects run before the passive reset below. Never give a new
  // query the previous query's focus or saved branch/offset restoration.
  const treeScopeCurrent=previousScope.current.key===scopeIdentity;
  const requestedTreeFocus=previousScope.current.id!==id||previousScope.current.initialEpochUuid!==initialEpochUuid;
  const treeFocused=treeScopeCurrent?focused:requestedTreeFocus?initialEpochUuid:null;
  const treeNavigation=treeScopeCurrent?designNavigation:null;
  useEffect(()=>{if(previousScope.current.key===scopeIdentity)return;const requested=previousScope.current.id!==id||previousScope.current.initialEpochUuid!==initialEpochUuid;previousScope.current={key:scopeIdentity,id,initialEpochUuid};setCellTagRequest(null);navigationIntent.current=null;anchorSteps.current=0;setFocusCell(requestedCellFocus);setOffset(0);setFocused(requested?initialEpochUuid:null);if(!readContext)selectTargets([]);setPendingNavigation(null);setDesignNavigation(null);},[scopeIdentity,id,requestedCellFocus,protocolSearch,initialEpochUuid]);
  const previousSelectionScope=useRef(selectionScope);
  useEffect(()=>{if(previousSelectionScope.current===selectionScope)return;previousSelectionScope.current=selectionScope;if(readContext){selectTargets([]);setSelectedView(null);}},[selectionScope]);
  function toggleSelectedView(){
    if(selectedView){selectedViewState.clear();return;}
    if(busy||!cellsReady)return;
    selectedViewState.toggle();
  }
  useEffect(()=>{onSessionChange?.({focused,focusCell,offset,treeOpen,treeMode,designMode,designPath,designNavigation,listNavigation,annotationDrafts,curationTagDraft:tag});},[focused,focusCell,offset,treeOpen,treeMode,designMode,designPath,designNavigation,listNavigation,annotationDrafts,tag,onSessionChange]);

  function clearCellFocus(){setListNavigationRequest(value=>value+1);navigationIntent.current=null;anchorSteps.current=0;setFocusCell(null);setOffset(0);if(!readContext)selectTargets([]);setPendingNavigation(null);}
  function selectOverviewTargets(update,metadata){
    reportTreeSelectionFeedback('');
    if(readContext&&typeof metadata?.treeSelection?.on==='boolean')setTreeSelectionIntent({
      scope:incomingTreeSelectionScope({projectId,protocolId:id,readContext,filters,splits,revision:pageRevision}),
      revision:null,markers:[{path:[],on:metadata.treeSelection.on}]});
    setCellTagRequest(null);
    // This overview spans every matching cell, including when entered from a cell shortcut.
    if(focusCell){navigationIntent.current=null;anchorSteps.current=0;setFocusCell(null);setOffset(0);setPendingNavigation(null);}
    selectTargets(update);
  }
  const rowRead=useRef(null);
  // The click is a bridge to the next commit only. The shared-read pool
  // defers final transport cancellation one task so the mounted viewer can
  // subscribe in its own effect. No click subscription survives a commit.
  useEffect(()=>{
    const release=()=>{rowRead.current?.abort();rowRead.current=null;};
    release();
    return release;
  });
  function focusTreeEpoch(uuid,epochInfo,sourcePage,preference,canvas){setCellTagRequest(null);toggleMetadata(true);
    if(busy||!navigationReady||committedNavigationReadKey.current!==navigationReadKey||committedDisplayLifetime.current!==displayLifetime)return;
    rowRead.current?.abort();
    rowRead.current=null;
    // Overlap the foreground fetch with opening the inspector. The mounted
    // viewer joins the same exact demand and still owns display admission.
    if(!readContext&&!incomingReadContext&&!requestScope&&preparedTraceReadContext===undefined&&
       !readPaused&&!designMode&&!filters?.metadata_predicate&&retainedView?.active!==false&&uuid!==focused&&pageReady){
      rowRead.current=startRowTrace({uuid,row:epochInfo,page:sourcePage,preference,canvas,mainDisplay:rows.data?.main_trace_display===true,
        revision:traceRevision,queryRevision:listQueryRevision,bindingVersion:selectionReceipt?.bindingVersion});
    }
    let displayOffer=null;
    // The clicked cell page already carries a bounded, revision-checked row.
    // Its own exact capability can start display while central navigation and
    // curation receipts continue independently. Arbitrary row hints cannot.
    if(preparedTraceReadContext&&sourcePage?.trace_read_context&&
      sourcePage.query_revision===listQueryRevision&&sourcePage.expected_binding_version===selectionReceipt?.bindingVersion&&
      sourcePage.epochs?.includes(epochInfo)&&epochInfo?.epoch_uuid===uuid&&Array.isArray(epochInfo.streams)&&
      /^[0-9a-f]{64}$/.test(epochInfo.source_sha256??'')){
      try{
        const context=selectPreparedTraceContext({page:sourcePage,context:contextTraceReadContext,
          selected:!!selectedView||!!readContext?.selection_token,projectUuid:projectId,protocolUuid:id,
          candidateUuid:readContext?.root?.split('/').at(-1)});
        if(context&&Object.keys(preparedTraceReadContext).every(key=>context[key]===preparedTraceReadContext[key]))
          displayOffer={row:epochInfo,lifetime:displayLifetime,key:JSON.stringify([projectId,requestScope?.identity,preparedTraceReadContext,readContext?.selection_token,uuid])};
      }catch{/* An unusable display offer never replaces normal guarded navigation. */}
    }
    if(displayOffer&&preference?.kind==='whole'&&!readPaused&&!designMode&&
       retainedView?.active!==false&&uuid!==focused){
      try{
        rowRead.current=offerPreparedGeometry({epoch:epochInfo,readContext:preparedTraceReadContext,
          owner:requestScope,request:api,preference,canvas});
        displayOffer.transport=rowRead.current;
      }catch{/* A missing transport never prevents the normal viewer read. */}
    }
    setClickedDisplay(displayOffer);
    setListNavigationRequest(value=>value+1);
    const loadedMember=pageReady&&rows.data?.epochs?.some(row=>row.epoch_uuid===uuid&&row.cell_uuid===epochInfo?.cell_uuid);
    if(focusCell&&epochInfo?.cell_uuid!==focusCell)clearCellFocus();
    inspection.selectRow(epochInfo);
    navigationIntent.current=null;anchorSteps.current=0;setFocused(uuid);
    selectionNavigation.current=loadedMember?null:navigationReadKey;
    setPendingNavigation(loadedMember?null:{anchorUuid:uuid,direction:0});
  }
  useEffect(()=>{navigationIntent.current=null;anchorSteps.current=0;},[id,search,revision]);
  useEffect(()=>{
    if(!pendingNavigation)return;
    if(rows.error){
      const locatingFocus=preserveCandidateView&&pendingNavigation.anchorUuid===focused&&attemptedFocusLocator.current===focusLocatorKey;
      if(locatingFocus&&rows.errorStatus===404)setFocused(null);
      navigationIntent.current=null;anchorSteps.current=0;setError(rows.error);
      // A transient read failure is not evidence that the focused UUID left
      // the cohort. Keep its locator for the visible explicit retry control.
      if(!locatingFocus||rows.errorStatus===404)setPendingNavigation(null);
      return;
    }
    if(rows.loading||!rows.data)return;
    const page=rows.data;
    let target=navigationIntent.current;
    if(pendingNavigation.anchorUuid){
      const index=page.epochs.findIndex(row=>row.epoch_uuid===pendingNavigation.anchorUuid);
      if(index<0){if(preserveCandidateView&&pendingNavigation.anchorUuid===focused&&attemptedFocusLocator.current===focusLocatorKey)setFocused(null);navigationIntent.current=null;anchorSteps.current=0;setError('The selected epoch is no longer in this query. Refresh the dataset.');setPendingNavigation(null);return;}
      target=epochIntentAt(page.offset+index+(pendingNavigation.direction||0)+anchorSteps.current,page.total,pageSize);
      anchorSteps.current=0;
    }else if(!target){
      target=epochIntentAt(pendingNavigation.targetIndex??(page.offset+(pendingNavigation.edge==='last'?page.epochs.length-1:0)),page.total,pageSize);
    }
    target=target&&epochIntentAt(target.index,page.total,pageSize);
    navigationIntent.current=target;
    if(!target){setFocused(null);setPendingNavigation(null);return;}
    const uuid=epochAtIntent(page,target);
    if(uuid){
      if(pendingNavigation.anchorUuid&&rows.path===rowsPath&&Number.isSafeInteger(page.offset)){
        const path=rowsPath.replace(`anchor_uuid=${encodeURIComponent(pendingNavigation.anchorUuid)}`,`offset=${page.offset}`),revision=pageReadRevision;let offered=true;
        anchorHandoff.current={claim:request=>{if(!offered||request.path!==path||request.revision!==revision)return undefined;offered=false;return page;}};
      }
      setFocused(uuid);setOffset(page.offset);setPendingNavigation(null);
    }
    else{setOffset(target.offset);setPendingNavigation({offset:target.offset,targetIndex:target.index});}
  },[pendingNavigation,rows.data,rows.loading,rows.error,preserveCandidateView,focused,focusLocatorKey]);
  // Persist grouping only after the server has successfully built that tree.
  useEffect(()=>{if(previousExternalSplit.current===externalSplitKey&&tree.data&&!tree.loading&&!tree.error&&tree.data.split_order?.join(',')===splits)onSplitChange?.(tree.data.split_order);},[tree.data,tree.loading,tree.error,splits,onSplitChange,externalSplitKey]);
  useEffect(()=>{if(previousExternalSplit.current!==externalSplitKey){previousExternalSplit.current=externalSplitKey;if(splits!==externalSplitKey){setSplits(externalSplitKey);setDesignPath([]);setDesignNavigation(null);}}},[externalSplitKey,splits]);
  async function curate(changes, scope='selection', epochUuid=null) {
    if(designBlocked||busy||curationRequest.current||!mounted.current)return;
    const uuids=epochUuid?[epochUuid]:resolveCurationTargets(focused,targets,scope);
    if(!uuids.length)return;
    if(!pageReady){setError('Refresh this dataset before saving.');return;}
    if(readContext&&committedCurationIdentity.current!==curationIdentity){setError('Selection or dataset changed. Refresh before saving.');return;}
    const controller=new AbortController(),generation=curationGeneration.current;
    curationRequest.current=controller;
    const isCurrent=()=>mounted.current&&generation===curationGeneration.current&&committedCurationIdentity.current===curationIdentity;
    setBusy(true);setError('');setOperationMessage('Saving curation changes…');
    let receiptApplied=false;
    try {
      if(readContext){
        if(!onReviewDecision)throw Error('Candidate review decisions are unavailable.');
        if(Object.keys(changes).some(key=>!['included','reviewed','review_state'].includes(key)))throw Error('Candidate protocol curation tags are unavailable; use shared tags.');
        await onReviewDecision({epoch_uuids:uuids,changes:{...('included' in changes?{included:changes.included}:{}),...(typeof changes.reviewed==='boolean'?{reviewed:changes.reviewed}:'review_state' in changes?{reviewed:changes.review_state==='approved'}:{})},query_revision:queryRevision,bindingVersion});
      }else{
        // Send the latest token of this renderer's own receipt chain.
        const sentRevision=curationReceipts.latest(id,queryRevision);
        const receipt=await saveCurationSelection({request:api,protocolId:id,queryRevision:sentRevision,
        bindingVersion,epochUuids:uuids,changes,
        selectionScope:{filters:filters||{},cell_uuid:epochUuid?null:focusCell},
        signal:controller.signal,isCurrent});
        // Apply the receipt in place unless the view's membership depends on
        // curation/tags; then the protocol's pages re-read as before.
        receiptApplied=!annotationFilterNeedsRefresh(filters||{})&&curationReceipts.record(id,{sentRevision,bindingVersion,epochUuids:uuids,receipt});
      }
      if(isCurrent())setTag('');
      if(mounted.current)changedCallback.current?.({kind:'curation',protocolId:id,...(receiptApplied?{receipt:true}:{})});
    }catch(e){if(mounted.current)setError(e.message);}finally{
      if(curationRequest.current===controller)curationRequest.current=null;
      if(mounted.current)setBusy(false);
    }
  }
  function removeMembership(epochUuid=null) {
    if(!membershipViewLease(retainedView,membershipVisibilityGeneration)()||!membershipEditable||readContext||designBlocked||busy||readPaused||curationRequest.current||!mounted.current)return;
    if(committedCurationIdentity.current!==curationIdentity){setError('Selection or dataset changed. Refresh before removing epochs.');return;}
    const uuids=epochUuid?[epochUuid]:[...targets];
    if(!uuids.length||uuids.length>1000||!pageReady||!cellsReady){setError('Select 1–1,000 current epochs before removing them.');return;}
    if(committedMembershipAuthority.current!==membershipAuthority)return;
    const removal={authority:membershipAuthority,generation:curationGeneration.current,viewCurrent:membershipViewLease(retainedView,membershipVisibilityGeneration),
      protocolName:protocol.definition.name||protocol.definition.label||id,
      body:{epoch_uuids:uuids,query_revision:curationReceipts.latest(id,queryRevision),expected_binding_version:bindingVersion,
        selection_scope:{filters:JSON.parse(JSON.stringify(filters||{})),cell_uuid:epochUuid?null:focusCell}}};
    pendingMembershipRemoval.current=removal;setMembershipRemoval(removal);setError('');
  }
  function closeMembershipRemoval(){pendingMembershipRemoval.current=null;setMembershipRemoval(null);}
  async function selectMembershipRows(cellUuid=null){
    const viewCurrent=membershipViewLease(retainedView,membershipVisibilityGeneration);
    if(!viewCurrent()||!membershipReady||curationRequest.current||!mounted.current||committedCurationIdentity.current!==curationIdentity)return;
    const controller=new AbortController(),generation=curationGeneration.current;
    const isCurrent=()=>viewCurrent()&&!controller.signal.aborted&&mounted.current&&generation===curationGeneration.current&&committedCurationIdentity.current===curationIdentity&&committedMembershipSelectionOwner.current===membershipSelectionOwner;
    curationRequest.current=controller;membershipSelectionRequest.current=controller;setBusy(true);setError('');setOperationMessage('Selecting current epochs…');
    try{
      const ids=await loadProtocolSelection({source:{kind:'protocol',protocolId:id,query:protocolSearch,
        queryRevision:curationReceipts.latest(id,queryRevision),bindingVersion},request:api,cellUuid,signal:controller.signal,isCurrent});
      if(isCurrent())selectTargets(ids);
    }catch(error){if(isCurrent())setError(error.message);}
    finally{if(membershipSelectionRequest.current===controller)membershipSelectionRequest.current=null;if(curationRequest.current===controller){curationRequest.current=null;if(mounted.current)setBusy(false);}}
  }
  async function confirmMembershipRemoval(removal) {
    if(!removal||!removal.viewCurrent()||pendingMembershipRemoval.current!==removal||!mounted.current||!membershipReady||curationRequest.current||
        committedMembershipAuthority.current!==removal.authority||removal.authority!==membershipAuthority||
        removal.generation!==curationGeneration.current||curationReceipts.latest(id,queryRevision)!==removal.body.query_revision){
      if(mounted.current)setError('Selection or dataset changed. Review the current epochs before removing them.');
      return;
    }
    const uuids=removal.body.epoch_uuids;
    closeMembershipRemoval();
    const controller=new AbortController(),generation=curationGeneration.current,notifyChange=changedCallback.current;
    const isCurrent=()=>removal.viewCurrent()&&mounted.current&&generation===curationGeneration.current&&committedCurationIdentity.current===curationIdentity;
    curationRequest.current=controller;setBusy(true);setError('');setOperationMessage('Removing epochs from pinned protocol…');
    try {
      // An accepted write is never aborted or retried when the view changes.
      const result=await api(`/protocols/${id}/membership/remove`,{method:'POST',body:removal.body});
      if(result?.protocol_uuid!==id||result.binding?.version!==bindingVersion+1||
          !Array.isArray(result.removed_epoch_uuids)||JSON.stringify([...result.removed_epoch_uuids].sort())!==JSON.stringify([...uuids].sort()))
        throw Error('The removal receipt was incomplete. Refresh this protocol before editing again.');
      if(isCurrent()){
        selectTargets([]);
        if(uuids.includes(focused)){setFocused(null);setOffset(0);setPendingNavigation(null);navigationIntent.current=null;}
      }
      notifyChange?.({kind:'membership',protocolId:id});
    }catch(error){
      if(mounted.current)setError(error.message);
      // A transport error can follow a commit. Renew membership, never replay.
      notifyChange?.({kind:'membership',protocolId:id});
    }finally{
      if(curationRequest.current===controller)curationRequest.current=null;
      if(mounted.current)setBusy(false);
    }
  }
  async function saveMask() {
    if(busy||readContext)return;
    setBusy(true);setError('');setMaskMessage('');setOperationMessage('Saving protocol selection mask…');
    try {
      const mask=await api(`/protocols/${id}/masks/export`);
      if(mask?.format!=='recording-selection-mask'||mask.version!==1||mask.protocol_uuid!==id||!Array.isArray(mask.epochs))throw new Error('The server did not return a valid protocol selection mask.');
      if(requestScope){await requestScope.download(`/protocols/${id}/masks/export`,{filename:`recording-mask-${id.slice(0,8)}.json`});}
      else {const link=document.createElement('a');link.href=`/api/protocols/${encodeURIComponent(id)}/masks/export`;link.download=`recording-mask-${id.slice(0,8)}.json`;
      document.body.appendChild(link);link.click();link.remove();}
      setMaskMessage('Selection mask ready. Choose where to save the JSON containing epoch identities and inclusion decisions.');
    }catch(e){setError(e.message);}finally{setBusy(false);}
  }
  async function importMask(event) {
    const file=event.target.files?.[0];event.target.value='';
    if(!file||busy)return;
    setBusy(true);setError('');setMaskMessage('');setOperationMessage('Validating and importing protocol selection mask…');
    try {
      if(file.size>5*1024*1024)throw new Error('Selection mask is larger than the 5 MB limit. Choose a Recording Selection Mask JSON file.');
      let mask;
      try{mask=JSON.parse(await file.text());}catch{throw new Error('The selected file is not valid JSON. Choose a Recording Selection Mask v1 file.');}
      if(mask?.format!=='recording-selection-mask'||mask.version!==1)throw new Error('Choose a Recording Selection Mask v1 JSON file.');
      if(mask.protocol_uuid!==id)throw new Error('This mask belongs to a different protocol. Open that protocol before importing it.');
      const result=await api(`/protocols/${id}/masks/import`,{method:'POST',body:{mask,query_revision:queryRevision}});
      setMaskMessage(result.message || `Imported ${file.name}. Inclusion decisions were restored for the mask’s epochs; review approvals were not changed.`);
      onChange();
    }catch(e){setError(e.message);}finally{setBusy(false);}
  }
  const focusedPageIndex=rows.data?.epochs?.findIndex(e=>e.epoch_uuid===focused) ?? -1;
  function moveEpoch(direction) {
    if(busy)return;
    setListNavigationRequest(value=>value+1);
    if(pendingNavigation?.anchorUuid){anchorSteps.current+=direction;return;}
    const next=advanceEpochIntent({page:rows.data,focused,intent:navigationIntent.current,direction,pageSize});
    if(!next){
      if(!rows.loading&&focused){anchorSteps.current=0;setPendingNavigation({anchorUuid:focused,direction});}
      return;
    }
    navigationIntent.current=next;
    const uuid=!rows.loading&&epochAtIntent(rows.data,next);
    if(uuid){setFocused(uuid);setPendingNavigation(null);}
    else{setPendingNavigation({offset:next.offset,targetIndex:next.index});setOffset(next.offset);}
  }
  function epochKeys(event){if(designMode||!focused)return;const direction=epochShortcutDirection(event);if(!direction)return;event.preventDefault();event.stopPropagation();if(event.currentTarget.hasAttribute('tabindex'))event.currentTarget.focus({preventScroll:true});moveEpoch(direction);}
  const tagNavigationIdentity=JSON.stringify([id,protocolSearch,focusCell,focused,targets,structureRevision]);
  const committedTagNavigation=useRef(null);
  useLayoutEffect(()=>{
    committedTagNavigation.current={identity:tagNavigationIdentity,busy,pendingNavigation,navigate(direction,afterSave){
      if((afterSave||annotationState.dirty)&&focused){
        setListNavigationRequest(value=>value+1);
        annotationState.flushAuthority();
        // A tag can change membership in the active filter. Locate the current
        // epoch against fresh server authority before deciding which comes next.
        navigationIntent.current=null;anchorSteps.current=0;
        setPendingNavigation({anchorUuid:focused,direction});
      }else moveEpoch(direction);
      setEpochTagFocus(value=>value+1);
    }};
  });
  useLayoutEffect(()=>()=>{committedTagNavigation.current=null;},[]);
  function navigateAndTag(direction,{afterSave=false}={}){
    const current=committedTagNavigation.current;
    if(!current||current.identity!==tagNavigationIdentity||current.busy||current.pendingNavigation)return;
    current.navigate(direction,afterSave);
  }
  function openTagsForSelection(){
    if(!focused&&targets.length)focusTreeEpoch(targets[0]);
    toggleMetadata(true);setTagFocus(value=>value+1);
  }
  const epochListRef=useRef(null);
  const actionScope=targets.length?`${targets.length} selected`:'focused epoch';
  const annotationChanged=(result,confirmed)=>{
    // Group saves (no per-target receipts) and confirmed receipts within the
    // selection limit travel on the tag channel, not the app clock.
    if(result?.format==='rieke-group-annotation-receipt'&&result.target_kind==='epoch'){if(onChange)onChange({kind:'annotations',protocolId:id,tagChannel:true});return;}
    // The tag store already holds the receipt; the app only needs to know it was confirmed.
    const safe=!!confirmed&&confirmed.targets.length<=1000;
    if(onChange)onChange({kind:'annotations',protocolId:id,...(safe?{origin:annotationOrigin,confirmed}:{})});
    else{epoch.reload();loadedRows.reload();}
  };
  const sidebarFrozenScope=frozenTreePresentationScope({projectId,protocolId:id,readContext,filters,splits:''});
  const sidebarSelectedProof=!readContext?.selection_token||typeof readContext.selection_view_key==='string'&&!!readContext.selection_view_key.trim();
  const sidebarPresentation=sidebarFrozenScope&&sidebarSelectedProof&&focused&&!inspection.live?{
    key:JSON.stringify([sidebarFrozenScope,focused,focusCell,cellScope,cellTagRequest?.cell_uuid??null,metadataPresentationRevision]),
    blocked:readPaused||!pageReady||!focusedEpoch||epoch.loading||!!epoch.error,
  }:null;
  const tagEntry=focusedEpoch&&<AnnotationTags composer={{values:annotationDrafts,onChange:rememberAnnotationDraft}} reconcileReceipt={!!onChange} epoch={focusedEpoch} revision={revision} disabled={designBlocked||busy||((readContext||filters?.metadata_predicate)&&!pageReady)||epoch.loading||!!pendingNavigation} onChange={annotationChanged} onFilter={onTagFilter} focusRequest={tagFocus} targetScope={cellTagRequest?'cell':targets.length?'selected':'epoch'} epochFocusRequest={epochTagFocus} onNavigateEpoch={navigateAndTag} selectedEpochs={targets} tools={!cellTagRequest&&!targets.length&&<TagExchangeControls epoch={focusedEpoch} disabled={designBlocked||busy} onChanged={annotationChanged}/>}>{!readContext&&<EpochTags value={tag} onValue={setTag} onAdd={value=>curate({tags_add:[value]})} onRemove={value=>curate({tags_remove:[value]},'focused')} selectedTags={focusedEpoch.curation?.tags||[]} busy={designBlocked||busy||!pageReady} scope={`dataset · ${actionScope}`} revision={revision}/> }</AnnotationTags>;
  const highlightedSelected=new Set(targets);
  const highlightTools=(locked=false)=>readContext&&<EpochHighlightTools count={highlightedEpochs.length} allSelected={highlightedEpochs.length>0&&highlightedEpochs.every(uuid=>highlightedSelected.has(uuid))} disabled={locked||busy||readPaused||!!draftSelection?.disabled||!cellsReady} onSelect={()=>applyHighlighted(true)} onDeselect={()=>applyHighlighted(false)}/>;
  return <EpochViewer preparedOffer={clickedDisplayCurrent?clickedDisplay.transport:null} mainDisplay={rows.data?.main_trace_display===true} retainTraceCanvas={!incomingReadContext&&!requestScope&&!readContext&&preparedTraceReadContext===undefined} hideFilterControl viewFilters={filters} onViewFilters={onFilterChange} filterRevision={revision} filterDisabled={busy} className={designMode?'tree-design':'epoch-inspector-mode'} ariaLabel={designMode?'Tree overview workspace':'Epoch inspection workspace. Tab next epoch, Shift+Tab previous epoch; Up/Down or W/S also navigate.'} onKeyDown={epochKeys}
    toolbar={{portalTarget:toolbarTarget,treeControlsInPane:true,designMode:designMode,onBrowse:()=>{setDesignMode(false);setTreeOpen(true);},onDesign:openTreeDesign,onTags:openTagsForSelection,metadataOpen:metadataOpen,onToggleMetadata:()=>toggleMetadata(!metadataOpen),actions:[
        !!onReviewDetails&&{label:'Review details',run:onReviewDetails},
        {label:treeOpen?(designMode?'Hide tree editor':'Hide epoch list'):(designMode?'Show tree editor':'Show epoch list'),icon:GitBranch,run:()=>setTreeOpen(value=>!value)},
        !readContext&&!designMode&&{label:'Import mask file…',icon:FileJson,run:()=>(!readContext&&setMasksOpen(true)),disabled:busy},
        !readContext&&!designMode&&onImport&&{label:'Add data store',icon:Upload,run:onImport,disabled:busy},
      ]}} toolbarChildren={<>
      {(!draftSelection||!draftSelectionTarget)&&highlightTools()}
      {focusCell&&<button className="inspection-focus-chip" disabled={designBlocked||busy} onClick={clearCellFocus} title="Clear cell focus and navigate all matching cells">{datedCellLabel(viewCells?.find(cell=>cell.cell_uuid===focusCell)||focusedEpoch||{},true)} <X size={12}/></button>}
    </>} before={<>
    {readContext&&treeSelectionFeedback&&<p className="incoming-tree-feedback" role="alert">{treeSelectionFeedback}</p>}
      {selectedViewState.error&&<p role="alert">Selected view could not be refreshed: {selectedViewState.error} <button disabled={ownerReadPaused||!!draftSelection?.disabled} onClick={selectedViewState.retry}>Retry selected view</button></p>}
    {hasIncomingSelectionTools&&<RetainedPortal target={draftSelectionTarget}><IncomingSelectionTools {...draftSelection} source={{kind:'protocol',protocolId:id,readContext,query:protocolSearch,queryRevision:listQueryRevision}} cells={viewCells} freshCells={freshCells} filtered={Object.keys(filters||{}).length>0} targets={targets} cell={cellTagRequest} epoch={focusedEpoch} focusUuid={focused} onSelect={selectOverviewTargets} viewSelected={!!selectedView} onViewSelected={toggleSelectedView} disabled={draftSelection.disabled||busy||viewWorking||!cellsReady}>{highlightTools}</IncomingSelectionTools></RetainedPortal>}
    <SourceEligibilityNotice eligibility={protocol.source_eligibility} onStores={onStores}/>
    {!designMode&&<>

    {masksOpen&&<SelectionMaskDialog busy={busy} onClose={()=>setMasksOpen(false)}>
      <section className="selection-mask-json"><h3>Protocol JSON mask</h3><p>Save or restore inclusion decisions for the full protocol query, including cells outside the current view.</p>
        <button disabled={designBlocked||busy} onClick={saveMask}><Download size={14}/> Save JSON mask</button>{' '}
        <input ref={maskInput} type="file" accept=".json,application/json" hidden onChange={importMask}/>
        <button disabled={designBlocked||busy} onClick={()=>maskInput.current?.click()}><Upload size={14}/> Import JSON mask</button>
      </section>
      {error&&<p className="tag-exchange-error" role="alert">{error}</p>}

      {maskMessage&&<p className="tag-import-success" role="status"><Check size={15}/>{maskMessage}</p>}
    </SelectionMaskDialog>}
    </>}{!designMode&&maskMessage&&<div className="mask-result" role="status"><Check size={15}/><span>{maskMessage}</span><button className="icon-button" onClick={()=>setMaskMessage('')} aria-label="Dismiss mask result"><X size={14}/></button></div>}
    {staleList&&refreshPrompt===pageReadRevision&&!busy&&!readPaused&&<EpochListRefreshDialog message="The epoch list could not refresh automatically."
      onClose={()=>setRefreshPrompt(value=>value===pageReadRevision?null:value)} onRefresh={()=>{if(listRecovery.request(true))setRefreshPrompt(null);}}/>}
    {membershipRemoval&&<PinnedMembershipRemovalDialog protocolName={membershipRemoval.protocolName} count={membershipRemoval.body.epoch_uuids.length}
      stale={!membershipRemoval.viewCurrent()||!membershipReady||membershipRemoval.authority!==membershipAuthority||pendingMembershipRemoval.current!==membershipRemoval}
      onClose={closeMembershipRemoval} onConfirm={()=>confirmMembershipRemoval(membershipRemoval)}/>}
    {(cellPage.error||cellRevisionError)&&<div className="inspector-operation-error" role="alert">{cellPage.error||'The epoch list is out of date.'}<button onClick={()=>{listRecovery.request(true);}}>Refresh epoch list</button> <a href="#project-metadata-refresh">Refresh metadata in toolbar</a></div>}
    {error&&<div className="inspector-operation-error" role="alert">{error}<button className="icon-button" onClick={()=>setError('')} aria-label="Dismiss operation error"><X size={14}/></button></div>}
</>}
    layout={{layoutRef,sizes:paneSizes,treeOpen,metadataOpen,onResize:changePane,onResizeCommit:savePane}} designMode={designMode}
    builder={{projectId,treeSelectionIntent,onTreeSelectionIntentChange:setTreeSelectionIntent,onTreeSelectionFeedback:reportTreeSelectionFeedback,protocolId:id,readContext,selectedEpochs:targets,setSelectedEpochs:selectOverviewTargets,actionsDisabled:designBlocked||busy||!!draftSelection?.disabled||!cellsReady,onAnnotationsChanged:annotationChanged,summaryEnabled:!readContext,catalogPath:readRoot+'/tree-fields',summaryContext:{predicate:{all:[]},protocol_uuid:id,filters},queryString:protocolSearch,revision:pageRevision,value:splits.split(',').filter(Boolean),onChange:changeSplits,preview:tree.data,loading:tree.loading,error:tree.error,preparation:tree.preparation}} columnTree={{takeLayoutPreparation,readPaused,...(readContext?{highlightedEpochs,setHighlightedEpochs}:{}),projectId,navigationDisabled:busy||readPaused||!!draftSelection?.disabled||!cellsReady,selectionSummaryPaused:readPaused,treeSelectionIntent,onTreeSelectionIntentChange:setTreeSelectionIntent,onTreeSelectionFeedback:reportTreeSelectionFeedback,selectionAuthority:designSelectionAuthority,readPending:designMode&&!treeStatus.error&&designBlocked,onAnnotationsChanged:annotationChanged,collapseRequest:collapseRequest,externalCollapseControl:true,actionsDisabled:designBlocked||busy||!!draftSelection?.disabled||!cellsReady,inclusionForEpoch:applyEpoch,onToggleInclusion:(item,included)=>curate({included},'focused',item.epoch_uuid),cells:viewCells,selectedEpochs:targets,setSelectedEpochs:selectOverviewTargets,selectedCell:cellTagRequest?.cell_uuid,onSelectCell:(cellUuid,epoch)=>{focusTreeEpoch(epoch.epoch_uuid,epoch);if(!readContext)selectTargets([]);toggleMetadata(true);setDesignMode(false);setCellTagRequest((viewCells||[]).find(cell=>cell.cell_uuid===cellUuid)||{cell_uuid:cellUuid,label:epoch.cell_label,date:epoch.date,cell_type:epoch.cell_type});},presentation:"columns",protocolId:id,readContext,filters:filters,splits:splits,revision:pageRevision,design:true,selected:treeFocused,initialNavigation:treeNavigation,onNavigationChange:setDesignNavigation,onMetadata:receiveTree,onStatus:receiveTreeStatus,onSelectEpoch:focusTreeEpoch}} treePane={{selectionTools:readContext?<><IncomingTagSummary summary={incomingTags} onFilter={onTagFilter} disabled={designBlocked||busy||!pageReady}/></>:null,treeMode:treeMode,onTreeMode:value=>{setTreeMode(value);if(value)changePane('tree',Math.max(420,paneSizes.tree));},onDesign:openTreeDesign,designDisabled:busy,collapseRequest:collapseRequest,onCollapse:()=>setCollapseRequest(value=>value+1),treeProps:{readPaused,...(readContext?{highlightedEpochs,setHighlightedEpochs}:{}),projectId,treeSelectionIntent,onTreeSelectionIntentChange:setTreeSelectionIntent,onTreeSelectionFeedback:reportTreeSelectionFeedback,selectionAuthority:treeSelectionAuthority,onAnnotationsChanged:annotationChanged,actionsDisabled:designBlocked||busy||!!draftSelection?.disabled||!cellsReady,inclusionForEpoch:applyEpoch,onToggleInclusion:(item,included)=>curate({included},'focused',item.epoch_uuid),cells:viewCells,selectedEpochs:targets,setSelectedEpochs:selectOverviewTargets,selectedCell:cellTagRequest?.cell_uuid,onSelectCell:(cellUuid,epoch)=>{focusTreeEpoch(epoch.epoch_uuid,epoch);if(!readContext)selectTargets([]);toggleMetadata(true);setDesignMode(false);setCellTagRequest((viewCells||[]).find(cell=>cell.cell_uuid===cellUuid)||{cell_uuid:cellUuid,label:epoch.cell_label,date:epoch.date,cell_type:epoch.cell_type});},protocolId:id,readContext,filters,splits,revision:pageRevision,selected:treeFocused,initialNavigation:treeNavigation,onNavigationChange:setDesignNavigation,onSelectEpoch:focusTreeEpoch,onMetadata:receiveTree,onStatus:receiveTreeStatus},listRef:epochListRef,listKey:presentationScope,listProps:{refreshGeneration:listRecovery.revision,onRecoverEpochs:listRecovery.request,cellsMore:pagedCells?cellList.window:null,...(readContext?{highlightedEpochs,setHighlightedEpochs}:{}),revealEpoch:!rows.loading&&!rows.error?rows.data?.epochs?.find(row=>row.epoch_uuid===focused):null,navigationRequest:listNavigationRequest,navigationScope:JSON.stringify([projectId,presentationScope]),initialNavigation:listNavigation,onNavigationChange:setListNavigation,membershipReady:cellsReady,onAnnotationsChanged:annotationChanged,cells:viewCells||[],source:{kind:'protocol',protocolId:id,readContext,query:protocolSearch,queryRevision:listQueryRevision},revision:listReadRevision,inclusionForEpoch:applyEpoch,focused:cellTagRequest?null:focused,onFocus:focusTreeEpoch,selectedCell:cellTagRequest?.cell_uuid,onSelectCell:(cell,epoch)=>{focusTreeEpoch(epoch.epoch_uuid,epoch);if(!readContext)selectTargets([]);toggleMetadata(true);setCellTagRequest(cell);},focusedCell:focusedEpoch?.cell_uuid??null,onTargetCell:cell=>{if(!readContext)selectTargets([]);toggleMetadata(true);setCellTagRequest(cell);},targets,setTargets:selectOverviewTargets,disabled:busy||!!draftSelection?.disabled||!cellsReady,navigationDisabled:busy||!navigationReady,onToggleInclusion:(epoch,included)=>curate({included},'focused',epoch.epoch_uuid)}}}
    resource={{scope:id,...epoch,loading:!epoch.error&&(!!pendingNavigation||(!!focused&&(epoch.loading||!focusedEpoch))),retry:epoch.reload}}
    epoch={focusedEpoch} targets={targets} selectionActions={{hideClear:hasIncomingSelectionTools,cellCount:selectedCells.count,cellCountLoading:selectedCells.loading,cellCountError:selectedCells.error,scope:readContext?'incoming additions':'protocol exports',disabled:designBlocked||busy||readPaused||!!draftSelection?.disabled||!pageReady||!cellsReady,onInclude:()=>curate({included:true}),onExclude:()=>curate({included:false}),onRemove:membershipEditable?()=>removeMembership():undefined,onSelectAll:membershipEditable?()=>selectMembershipRows():undefined,onSelectCell:membershipEditable?()=>{const cell=cellTagRequest?.cell_uuid||focusedEpoch?.cell_uuid;if(cell)return selectMembershipRows(cell);}:undefined,cellSelectDisabled:!cellTagRequest?.cell_uuid&&!focusedEpoch?.cell_uuid}} navigation={{position:focusedPageIndex<0?-1:offset+focusedPageIndex,total:rows.data?.total||0,loading:!!pendingNavigation||rows.loading,disabled:busy,onMove:moveEpoch}}
    readContext={readContext} traceReadContext={preparedTraceReadContext} traceEpoch={traceEpoch} traceRequested={!!focused||!!pendingNavigation} traceRevision={traceRevision} inclusion={{incoming:!!readContext,disabled:designBlocked||busy||!pageReady,scope:'pinned dataset',onToggle:(epoch,included)=>curate({included},'focused',epoch.epoch_uuid)}} detailDisabled={designBlocked||busy} onQC={onQC} tags={tagEntry}
    detailExtras={focusedEpoch&&(readContext?<IncomingEpochReview epoch={focusedEpoch} disabled={designBlocked||busy||!pageReady} onReview={reviewed=>curate({reviewed},'focused')}/>:<>        {busy&&<p className="curation-progress" role="status">{operationMessage}</p>}
        {membershipEditable&&!targets.length&&<button disabled={designBlocked||busy||readPaused||!pageReady||!cellsReady} onClick={()=>removeMembership(focusedEpoch.epoch_uuid)} title="Remove only this epoch from the pinned protocol. The recording stays in the project.">Remove this epoch from pinned protocol</button>}
        <div className="tags"><span>Dataset-only tags:</span>
          {(focusedEpoch.curation?.tags||[]).map(t=><button key={t} disabled={designBlocked||busy} aria-label={`Remove tag ${t} from focused epoch only`} title="Remove from focused epoch only" onClick={()=>curate({tags_remove:[t]},'focused')}>{t}<X size={13}/></button>)}
          {!focusedEpoch.curation?.tags?.length&&<span>No tags</span>}
          {focusedEpoch.curation?.included===false&&<Badge kind="warning">Excluded from export · still visible</Badge>}
        </div>
        <details className="optional-review"><summary>Optional review marker · {focusedEpoch.curation?.review_state==='approved'?'Reviewed':'Not marked'}</summary>
          <p>Use this marker if it helps your workflow. Included epochs can be exported without it; “reviewed only” is an optional export filter.</p>
          <button disabled={designBlocked||busy} onClick={()=>curate({review_state:!targets.length&&focusedEpoch.curation?.review_state==='approved'?'unreviewed':'approved'})}><Eye size={14}/>
            {targets.length?`Mark ${actionScope} reviewed`:focusedEpoch.curation?.review_state==='approved'?'Clear focused epoch review marker':'Mark focused epoch reviewed'}
          </button>
        </details></>)} metadata={{presentation:sidebarPresentation,loadingPolicy:inspection.metadata,selectionCell:cellTagRequest,selectedEpochs:readContext?[]:targets,onClearSelection:()=>selectTargets([]),catalog:metadataCatalog,onClose:()=>toggleMetadata(false),connections:inspection.metadata.values.data&&<EpochConnections epoch={inspection.metadata.values.data} protocolName={humanize(protocol.definition?.name)}/>}}/>;
}

export default function Inspector(props){return <NavigationLoadingProvider><InspectorContent {...props}/></NavigationLoadingProvider>;}

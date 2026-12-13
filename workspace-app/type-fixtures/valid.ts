import {epochPageRequest, epochPageRevision, loadProtocolSelection, SelectionRequest} from '../src/epoch-browser/epochBrowserSource.js';
import {frozenReadPath, frozenReadQuery, frozenPresentationScope, frozenTreePresentationScope} from '../src/epoch-browser/frozenReadContext.js';

const live = {kind: 'protocol', protocolId: 'p'} as const;
epochPageRequest(live);
epochPageRequest({...live, readContext: null, query: 'tag=x', queryRevision: null});
declare const request: SelectionRequest;
const ids: Promise<string[]> = loadProtocolSelection({source: {...live, bindingVersion: 1, queryRevision: 'q'}, request});
const context = {root: '/protocols/p/workbench/candidates/c', candidate_scope_revision: 'r',
  selection_token: null, actor: 'a', cohort_key: 'key', selection_view_key: 'view'};
const frozen = {...live, readContext: context};
epochPageRequest(frozen, {anchorUuid:'e', cellUuid:'c'});
epochPageRevision(frozen, {query_revision:'q'});
frozenReadPath(context, 'p', '/epochs');
frozenReadQuery(null);
frozenReadPath(undefined, 'p', '/epochs');
frozenPresentationScope(context, 'p');
frozenTreePresentationScope({readContext:context, protocolId:'p', filters:{tag:'x'}});
epochPageRequest({kind:'predicate', predicate:{all:[{value: [true, null, 1, 'x']}]}, splits:'a,b'});
epochPageRevision({kind:'protocol'}, {query_revision:'q'});
epochPageRevision({kind:'predicate',treeRevision:null}, {revision:'q'});

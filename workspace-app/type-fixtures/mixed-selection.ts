import {loadProtocolSelection, SelectionRequest} from '../src/epoch-browser/epochBrowserSource.js';
declare const request: SelectionRequest;
const mixed = {kind:'protocol', protocolId:'p', bindingVersion:1, queryRevision:'q',
  readContext:{root:'/protocols/p/workbench/candidates/c', candidate_scope_revision:'r'}} as const;
/* invalid */ loadProtocolSelection({source:mixed,request});

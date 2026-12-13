import {loadProtocolSelection, SelectionRequest} from '../src/epoch-browser/epochBrowserSource.js';
declare const request: SelectionRequest;
const frozen = {kind:'protocol',protocolId:'p',readContext:{root:'root',candidate_scope_revision:'r'}} as const;
/* invalid */ loadProtocolSelection({source:frozen,request});

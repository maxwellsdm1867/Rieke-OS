import {loadProtocolSelection, SelectionRequest} from '../src/epoch-browser/epochBrowserSource.js';
declare const request: SelectionRequest;
const predicate = {kind:'predicate',predicate:{},splits:''} as const;
/* invalid */ loadProtocolSelection({source:predicate,request});

import {loadProtocolSelection, SelectionRequest} from '../src/epoch-browser/epochBrowserSource.js';
declare const request: SelectionRequest;
/* invalid */ loadProtocolSelection({source:{kind:'protocol',protocolId:'p',queryRevision:'q',bindingVersion:'1'},request});

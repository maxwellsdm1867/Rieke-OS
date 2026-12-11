import test from 'node:test';
import assert from 'node:assert/strict';
import {predicateFieldLabel,predicateFieldGroup,predicateFieldRank,predicateFieldSearch} from './predicateFieldPresentation.js';
import {compilePredicate,newCondition} from './ui/predicateState.js';
test('Protocol ID is first among common fields without changing saved field IDs',()=>{
 const p={id:'protocol',label:'Acquisition protocol',path:'protocol_name',types:['string']};
 assert.equal(predicateFieldLabel(p),'Protocol ID');assert.equal(predicateFieldGroup(p),'Common fields');
 assert.ok(predicateFieldRank(p)<predicateFieldRank({id:'date'}));
 assert.match(predicateFieldSearch(p),/protocol id/);
 assert.deepEqual(compilePredicate({...newCondition(),field:'protocol',operator:'contains',valueText:'VariableMeanNoise'},[p]),{field:'protocol',operator:'contains',value:'VariableMeanNoise'});
});
test('legacy labels expose exact metadata fields and do not invent unrecorded fields',()=>{
 const field={id:'metadata/cell/notes',label:'Cell · Notes',path:'metadata.cell.notes'};
 assert.equal(predicateFieldLabel(field),'Cell Notes');assert.match(predicateFieldSearch(field),/comments/);
 assert.equal(predicateFieldLabel({id:'properties/bathTemperature'}),'Bath Temperature');
 assert.equal(predicateFieldGroup({id:'parameters/frequencyCutoff',category:'Parameters'}),'Protocol settings');
 assert.equal(predicateFieldLabel({id:'curation/abc/tags',label:'Tags · Noise'}),'Tags · Noise');
});

test('custom note search discovers qualified recorded note fields',()=>{
 const field={id:'notes/cell',label:'Cell notes',category:'Recorded notes',path:'notes/cell',types:['array']};
 assert.equal(predicateFieldGroup(field),'Recorded notes');
 for(const token of ['custom','note','cell'])assert.ok(predicateFieldSearch(field).includes(token));
 assert.deepEqual(compilePredicate({...newCondition(),field:field.id,operator:'contains',valueText:'damaged edge'},[field]),{field:field.id,operator:'contains',value:'damaged edge'});
});

test('custom note discovery also exposes actual arbitrary recorded property names',()=>{
 for(const [id,label] of [['h5/preparation/properties/@cone%20density','cone density'],['h5/preparation/properties/@cone~1filed','cone/filed'],['metadata/cell/properties/observation','Observation']]){
  const field={id,label,category:'Conditions',path:id};
  assert.equal(predicateFieldGroup(field),'Custom fields');
  assert.ok(['custom','note'].every(token=>predicateFieldSearch(field).includes(token)));
  assert.equal(predicateFieldLabel(field),label);
 }
 assert.notEqual(predicateFieldGroup({id:'parameters/coneDensity',category:'Parameters'}),'Custom fields');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {compilePredicate,predicateToDraft,typedValue} from './ui/predicateState.js';
const fields=[{id:'parameters/frequencyCutoff',label:'Frequency cutoff'},{id:'group label',label:'Group label'}];
test('nested ALL ANY and NOT preserve exact grouping through the editor',()=>{
 const predicate={all:[{field:'parameters/frequencyCutoff',operator:'gte',value:25},{not:{any:[{field:'group label',operator:'eq',value:'NBQX'},{not:{field:'group label',operator:'exists'}}]}}]};
 assert.deepEqual(compilePredicate(predicateToDraft(predicate),fields),predicate);
});
test('typed values distinguish numeric strings, numbers, booleans, null and lists',()=>{
 for(const [text,type,expected] of [['25','string','25'],['25','number',25],['false','boolean',false],['ignored','null',null],['[25,"25",null,false]','array',[25,'25',null,false]]])assert.deepEqual(typedValue(text,type),expected);
});
test('unary predicates omit values and empty groups retain explicit truth structure',()=>{
 for(const predicate of [{all:[]},{any:[]},{not:{all:[]}},{not:{any:[]}},{field:'group label',operator:'missing'},{field:'group label',operator:'is_null'}])assert.deepEqual(compilePredicate(predicateToDraft(predicate),fields),predicate);
});
test('unknown metadata fields fail closed',()=>{
 assert.throws(()=>compilePredicate(predicateToDraft({field:'typo',operator:'eq',value:1}),fields),/not in the current/);
 assert.throws(()=>compilePredicate(predicateToDraft({field:'',operator:'eq',value:1}),fields),/Choose a metadata/);
});
test('unsafe integer values and incomplete numeric inputs are rejected',()=>{
 for(const text of ['', 'NaN','Infinity','25abc','1e999','9007199254740993'])assert.throws(()=>typedValue(text,'number'));
 assert.throws(()=>typedValue('[9007199254740993]','array'),/represented exactly/);
 assert.throws(()=>typedValue('[{"x":1}]','array'),/Object values/);
 assert.throws(()=>typedValue('[1,]','array'),/valid JSON/);
});
test('ordering cannot silently coerce a textual source value',()=>{
 assert.throws(()=>compilePredicate(predicateToDraft({field:'parameters/frequencyCutoff',operator:'gt',value:'25'}),fields),/numeric value/);
});

test('raw H5 field exact JSON preserves uint64 digits and long arrays across draft edits',()=>{
 const value='18446744073709551615';
 for(const [operator,encoded] of [['gte',value],['eq',JSON.stringify(Array.from({length:300},(_,i)=>i))],['contains',value]]){
  const predicate={field:'h5/epoch/@data',operator,value:encoded,value_encoding:'json'};
  assert.deepEqual(compilePredicate(predicateToDraft(predicate)),predicate);
 }
});

test('restored unary notes do not authorize an unchosen empty note',()=>{
 const field={id:'notes/cell',label:'Cell notes',types:['array'],operators:['contains','exists','missing']};
 const unary=predicateToDraft({field:field.id,operator:'exists'});
 assert.deepEqual(compilePredicate(unary,[field]),{field:field.id,operator:'exists'});
 assert.throws(()=>compilePredicate({...unary,operator:'contains'},[field]),/Choose a recorded note/);
 const empty={field:field.id,operator:'contains',value:''};
 assert.deepEqual(compilePredicate(predicateToDraft(empty),[field]),empty);
});

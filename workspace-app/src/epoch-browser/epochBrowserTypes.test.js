import test from 'node:test';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {readFileSync, realpathSync, readdirSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const app=fileURLToPath(new URL('../../',import.meta.url));
const fixtures=join(app,'type-fixtures');
const tools=join(app,'../tools/epoch-types');
const compilerLib=join(tools,'node_modules/typescript/lib');
const json=file=>JSON.parse(readFileSync(file,'utf8'));
const implementations=[
  'src/epoch-browser/epochBrowserSource.js',
  'src/epoch-browser/frozenReadContext.js',
  'src/epoch-browser/curationReceipts.js',
  'src/annotations/annotationReceipts.js',
];
const invalid={
  'frozen-selection':2322, 'mixed-selection':2322, 'predicate-selection':2322, 'missing-revision':2322,
  'missing-binding':2322, 'string-binding':2322, 'missing-root':2345,
  'missing-scope':2345, presentation:2345, 'unknown-source':2322,
  'predicate-context':2345, 'invalid-json':2322,
};

function compiler(){
  // Source tests must not change either benchmarked dependency tree.
  const manifest=join(tools,'package.json');
  const version='5.9.3',lock=json(join(tools,'package-lock.json')).packages;
  assert.equal(json(manifest).devDependencies.typescript,version);
  assert.deepEqual(Object.keys(lock).sort(),['','node_modules/typescript']);
  assert.equal(lock[''].devDependencies.typescript,version);
  assert.equal(lock['node_modules/typescript'].version,version);
  assert.equal(lock['node_modules/typescript'].integrity,
    'sha512-jl1vZzPDinLr9eUt3J/t7V6FgNEw9QjvBPdysz9KfQDD41fQrC2Y4vKQdiaUpFT4bXlb1RHhLpp8wtm6M5TgSw==');
  const load=createRequire(manifest),expected=join(compilerLib,'typescript.js');
  assert.equal(realpathSync(expected),expected);
  assert.equal(load.resolve('typescript'),expected);
  assert.equal(createHash('sha256').update(readFileSync(expected)).digest('hex'),
    '3ae902c92cc44dace175c0e69e13a4b0899f6983c6121d76b9ab8dd5795e7675');
  const ts=load(expected);
  assert.equal(ts.version,version);
  return ts;
}

test('strict checkJs covers epoch request implementations and refuses mixed authority',t=>{
  const ts=compiler();
  const config=json(join(fixtures,'epoch-source.json'));
  assert.deepEqual(Object.keys(config).sort(),['compilerOptions','files']);
  assert.deepEqual(Object.keys(config.compilerOptions).sort(),[
    'allowJs','checkJs','forceConsistentCasingInFileNames','lib','module','moduleResolution',
    'noEmit','skipLibCheck','strict','target','types',
  ]);
  const {options,fileNames,errors}=ts.parseJsonConfigFileContent(config,ts.sys,fixtures);
  assert.deepEqual(errors,[]);
  for(const key of ['strict','noEmit','allowJs','checkJs'])assert.equal(options[key],true,key);
  assert.equal(options.skipLibCheck,false);
  assert.deepEqual(options.types,[]);
  const roots=implementations.map(name=>join(app,name));
  assert.deepEqual(fileNames,[...roots,join(fixtures,'valid.ts')]);
  assert.deepEqual(readdirSync(fixtures).filter(name=>name.endsWith('.ts')).sort(),
    ['valid',...Object.keys(invalid)].map(name=>name+'.ts').sort());
  t.diagnostic(JSON.stringify({typescript:ts.version,node:process.version,implementations}));

  function check(name,mutation){
    const fixture=join(fixtures,name+'.ts'), expected=[...roots,fixture];
    const host=ts.createCompilerHost(options);
    if(mutation){
      const read=host.readFile;
      host.readFile=file=>{
        const text=read(file);
        if(file!==roots[mutation.owner])return text;
        assert.equal(text.split(mutation.from).length,2);
        return text.replace(mutation.from,mutation.to);
      };
    }
    const program=ts.createProgram(expected,options,host);
    const project=[];
    for(const file of program.getSourceFiles()){
      if(program.isSourceFileDefaultLibrary(file)){
        assert.equal(dirname(file.fileName),compilerLib);
      }else{
        assert.equal(realpathSync(file.fileName),file.fileName);
        assert.doesNotMatch(file.text,/@ts-(no(check)?|ignore|expect-error)/);
        project.push(file.fileName);
      }
    }
    assert.deepEqual(project.sort(),expected.sort());
    const diagnostics=ts.getPreEmitDiagnostics(program);
    const report=()=>ts.formatDiagnostics(diagnostics,host);
    if(name==='valid'||mutation){
      assert.equal(diagnostics.length,0,report());
      return;
    }
    const source=program.getSourceFile(fixture);
    const marker='/* invalid */ ';
    const parts=source.text.split(marker);
    assert.equal(parts.length,2);
    const start=parts[0].length+marker.length;
    const [expression]=source.statements.filter(node=>node.getStart(source)===start);
    assert.ok(expression && ts.isExpressionStatement(expression),name);
    assert.equal(diagnostics.length,1,name+' '+report());
    const [issue]=diagnostics;
    assert.equal(issue.category,ts.DiagnosticCategory.Error);
    assert.ok(program.getSemanticDiagnostics(issue.file).includes(issue),report());
    assert.equal(issue.code,invalid[name],report());
    assert.equal(issue.file?.fileName,fixture,report());
    assert.ok(issue.start>=start && issue.start+issue.length<=expression.end,report());
    t.diagnostic(name+' refused with TS'+issue.code);
  }

  check('valid');
  for(const name of Object.keys(invalid))check(name);
  // These independent in-memory programs must lose their refusal when the
  // production parameter or required context property is weakened.
  check('frozen-selection',{owner:0,from:'source:LiveProtocolSelectionSource',to:'source:EpochBrowserSource'});
  check('mixed-selection',{owner:0,from:'readContext?:null',to:'readContext?:FrozenCandidateReadContext|null'});
  check('missing-root',{owner:1,from:'root:string',to:'root?:string'});
});

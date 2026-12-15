'use strict';
// Inert scenario/controller controls. Fake native surfaces never launch an app.
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {EventEmitter} = require('node:events');
const {PassThrough, Writable} = require('node:stream');
const {compileFunction} = require('node:vm');
const {createRequire} = require('node:module');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const sync = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {strictJson, ackSchema, ANCHOR, WriterControl, verifySourceRuntime, HELPER, SCENARIO, AUTHORITY} = require('../e2e/organization-writer-control.cjs');
const filename = path.resolve(__dirname, '../e2e/organization-acceptance.e2e.cjs');
const {Acceptance, argumentsFrom} = compileFunction(sync.readFileSync(filename, 'utf8') +
  '\nreturn {Acceptance,argumentsFrom};', ['require', 'module', '__dirname'])(
  createRequire(filename), {exports: {}}, path.dirname(filename));
const cli = ['--gate','/gate','--output','/out','--candidate-bundle','/candidate','--fixture-directory','/fixture'];
const ownedUuid = '00000000-0000-4000-8000-000000000001';
const hash = value => createHash('sha256').update(value).digest('hex');

async function temporary(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'disco-writer-test-')));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  return root;
}
async function runtime(t) {
  const root = await temporary(t), prefix = path.join(root, 'source-venv'), base = path.join(root, 'base-python');
  const packageRoot = path.join(prefix, 'lib/psutil');
  await fs.mkdir(path.join(prefix, 'bin'), {recursive: true});
  await fs.mkdir(packageRoot, {recursive: true});
  await fs.writeFile(base, 'synthetic executable; never launched');
  await fs.symlink(base, path.join(prefix, 'bin/python'));
  await fs.writeFile(path.join(prefix, 'pyvenv.cfg'), 'synthetic source environment');
  await fs.writeFile(path.join(packageRoot, '__init__.py'), '# synthetic psutil');
  const pin = {python: path.join(prefix, 'bin/python'), python_realpath: base,
    python_sha256: hash(await fs.readFile(base)), prefix, pyvenv_sha256: hash('synthetic source environment'),
    version: '3.11.13', psutil_root: packageRoot, psutil_version: '7.2.2',
    psutil_files: {'__init__.py': hash('# synthetic psutil')}};
  return {root, pin};
}

test('v4 selector retains baseline and mask identities with a separate writer receipt', () => {
  const baseline = new Acceptance(argumentsFrom(cli)).receipt;
  const mask = new Acceptance(argumentsFrom([...cli, '--scenario', 'mask-json-roundtrip-v1'])).receipt;
  const writer = new Acceptance(argumentsFrom([...cli, '--scenario', SCENARIO])).receipt;
  assert.equal(writer.format, 'disco-organization-writer-drain');
  assert.equal(writer.scenario, SCENARIO);
  assert.deepEqual(writer.checks.map(row => row.name), baseline.checks.map(row => row.name === 'import' ? 'writer-drain-import' : row.name));
  assert.equal(mask.format, 'disco-organization-mask-roundtrip');
  assert.equal(baseline.format, 'disco-organization-acceptance');
  assert.equal(baseline.checks.length, 16);
  assert.throws(() => argumentsFrom([...cli, '--scenario', SCENARIO, '--scenario', 'mask-json-roundtrip-v1']));
});

test('old, mask, missing-selector and extra-authority gates cannot start writer control', async t => {
  const root = await temporary(t), gate = path.join(root, 'gate.json');
  for (const [version, scenario, authority] of [
    [2, SCENARIO, AUTHORITY], [3, SCENARIO, ['ordinary-ui-mask-roundtrip']],
    [4, undefined, AUTHORITY], [4, 'mask-json-roundtrip-v1', AUTHORITY],
    [4, SCENARIO, [...AUTHORITY, 'monitor-signal']],
  ]) {
    await fs.writeFile(gate, JSON.stringify({format: 'disco-organization-execution-gate', version,
      scenario: version === 3 ? 'mask-json-roundtrip-v1' : SCENARIO, control_authority: authority}));
    const instance = new Acceptance({gate, scenario}); let called = false;
    instance.verifyLauncherDependencies = async () => {called = true;};
    await assert.rejects(instance.preflight()); assert.equal(called, false);
  }
});

test('source runtime admission checks exact separate interpreter and psutil bytes', async t => {
  const {root, pin} = await runtime(t);
  const result = await verifySourceRuntime(pin);
  assert.equal(result.version, '3.11.13');
  for (const change of [{version: '3.12.0'}, {python_sha256: '0'.repeat(64)},
    {pyvenv_sha256: '0'.repeat(64)}, {psutil_files: {}}, {python_realpath: pin.python}]) {
    await assert.rejects(verifySourceRuntime({...pin, ...change}));
  }
  await assert.rejects(verifySourceRuntime(pin, [root]));
  await fs.writeFile(path.join(pin.psutil_root, 'unexpected.py'), '# new code');
  await assert.rejects(verifySourceRuntime(pin));
  await fs.unlink(path.join(pin.psutil_root, 'unexpected.py'));
  await fs.symlink(pin.python_realpath, path.join(pin.psutil_root, 'linked.py'));
  await assert.rejects(verifySourceRuntime(pin));
});

async function controller(t, mode = 'success') {
  const {root, pin} = await runtime(t);
  const harness = path.join(root, 'harness');
  await fs.mkdir(path.join(harness, 'tools'), {recursive: true});
  await fs.writeFile(path.join(harness, HELPER), '# inert helper');
  const gate = {version: 4, scenario: SCENARIO, control_authority: AUTHORITY,
    status: 'passed', parent_review: 'approved', valid_until: new Date(Date.now() + 120000).toISOString(),
    candidate_bundle: path.join(root, 'candidate.app'), harness_files: {[HELPER]: hash('# inert helper')},
    writer_control: {source_runtime: pin, source_sha256: 'a'.repeat(64)}};
  const messages = [], child = new EventEmitter();
  child.pid = 123456; child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.kill = () => {throw Error('Signals are forbidden');};
  const lock = {device: 1, inode: 2, uid: process.getuid(), mode: 384, links: 1};
  let last;
  const emit = (command, row) => child.stdout.write(JSON.stringify({version: 1,
    sequence: command.sequence, nonce_sha256: hash(command.nonce), ...row}) + '\n');
  child.stdin = new Writable({write(chunk, _encoding, done) {
    const command = JSON.parse(chunk); last = command; messages.push(command);
    setImmediate(() => {
      if (command.op === 'bind') emit(command, {state: 'held', held: true, lock, remaining_seconds: 40,
        helper: {pid: child.pid, parent: process.pid, executable: pin.python_realpath,
          created: 1.5, version: pin.version, psutil_version: pin.psutil_version}});
      if (command.op === 'status') emit(command, {state: 'held', held: true, lock, remaining_seconds: 30});
      if (command.op === 'root-drain-once' && mode !== 'timeout') {
        const common = {pid: 12, session_id: ownedUuid, source_commit: 'b'.repeat(40), application_version: '0.2.17'};
        const proof = {health: {root: {...common, project_uuid: null, project_path: null},
          child: {...common, project_uuid: ownedUuid, project_path: '/owned/project'}},
          job: {job_uuid: command.job.job_uuid, source_sha256: command.job.source_sha256,
            owner_run_id: ownedUuid, status: 'checking_duplicates', monitor_alive: true, catalog_committed: false, job_warnings: []},
          hold: {lock, held: true, remaining_seconds: 30}};
        emit(command, {state: 'refused', evidence: {status: mode === 'generic' ? 400 : 409,
          ready: false, busy: true, drain_attempts: 1, delivery_uncertain: false, before: proof, after: proof}});
      }
      if (command.op === 'release') {
        emit(command, {state: 'released', reason: 'commanded', lock_released: true, lock, drain_attempts: 1, delivery_uncertain: false});
        setImmediate(() => child.emit('close', 0, null));
      }
    }); done();
  }});
  child.stdin.on('finish', () => {
    if (last?.op !== 'release') {
      emit(last, {state: 'failed', code: 'controller_eof', lock_released: true, lock, drain_attempts: messages.some(row => row.op === 'root-drain-once') ? 1 : 0, delivery_uncertain: mode === 'timeout'});
      setImmediate(() => child.emit('close', 1, null));
    }
  });
  let spawnCall;
  const instance = new WriterControl({gate, gatePath: path.join(root, 'gate.json'), harnessRoot: harness,
    fixtureRoot: path.join(root, 'fixture'), projectPath: path.join(root, 'fixture/home/projects/synthetic-project'),
    projectUuid: 'owned', binding: {}, workDeadline: Date.now() + 60000, env: {HOME: path.join(root, 'fixture/home')},
    spawnProcess: (executable, args, options) => {spawnCall = {executable, args, options}; return child;},
    inspect: async () => ({stdout: JSON.stringify({pid: child.pid, parent: process.pid,
      executable: pin.python_realpath, created: 1.5, home: path.join(root, 'fixture/home')})})});
  t.after(async () => {if (!instance.closed && instance.child) await instance.abort();});
  return {instance, messages, pin, child, getSpawn: () => spawnCall};
}

test('strict helper JSON rejects duplicate keys, nonfinite values and malformed UTF-8', () => {
  for (const raw of ['{"x":1,"x":2}', '{"x":1,"\\u0078":2}', '{"x":1e999}', '{"x":NaN}',
    '{"x":[1,]}', '{"x":01}', '{"x":true} trailing']) assert.throws(() => strictJson(Buffer.from(raw)));
  assert.throws(() => strictJson(Buffer.from([123, 34, 120, 34, 58, 34, 255, 34, 125])));
  assert.deepEqual(strictJson(Buffer.from('{"x":"é","y":[true,null,2]}')), {x: 'é', y: [true, null, 2]});
});

test('controller rejects malformed, unknown or out-of-state ACKs before evidence or release admission', async t => {
  for (const mutation of ['unknown', 'nested', 'duplicate', 'utf8', 'nonfinite', 'early-release']) {
    const {instance, child} = await controller(t); await instance.start();
    const original = child.stdout.write.bind(child.stdout);
    child.stdout.write = bytes => {
      const row = JSON.parse(bytes);
      if (row.state === 'held') {
        let value;
        if (mutation === 'unknown') row.capability = 'must never be retained';
        if (mutation === 'nested') row.lock.secret = 'must never be retained';
        if (mutation === 'early-release') Object.assign(row, {state: 'released', lock_released: true});
        value = JSON.stringify(row);
        if (mutation === 'duplicate') value = value.replace('"held":true', '"held":false,"held":true');
        if (mutation === 'nonfinite') value = value.replace('"remaining_seconds":30', '"remaining_seconds":1e999');
        if (mutation === 'utf8') return original(Buffer.concat([Buffer.from(value.slice(0, -1) + ',"x":"'), Buffer.from([255]), Buffer.from('"}\n')]));
        return original(value + '\n');
      }
      return original(bytes);
    };
    await assert.rejects(instance.status());
    assert.equal(instance.events.length, 1); assert.equal(instance.released, false);
    assert.ok(!JSON.stringify(instance.evidence()).includes('must never be retained'));
    await instance.abort(); assert.equal(instance.released, true);
  }
});

test('malformed terminal ACKs cannot establish release even when the helper exits', async t => {
  for (const state of ['released', 'failed']) {
    const {instance, child} = await controller(t); await instance.start();
    if (state === 'released') await instance.drainOnce({job_uuid: ownedUuid, source_sha256: 'a'.repeat(64)});
    const count = instance.events.length, original = child.stdout.write.bind(child.stdout);
    child.stdout.write = bytes => {
      const row = JSON.parse(bytes);
      if (row.state === state) row.unknown = 'must not enter evidence';
      return original(JSON.stringify(row) + '\n');
    };
    await assert.rejects(state === 'released' ? instance.release() : instance.abort());
    await instance.waitExit();
    assert.equal(instance.released, false); assert.equal(instance.events.length, count);
    assert.ok(!JSON.stringify(instance.evidence()).includes('must not enter evidence'));
    assert.equal(instance.closed, true);
  }
});

test('actual helper HOME is independently observed and mismatched HOME refuses admission', async t => {
  assert.match(ANCHOR, /p\.environ\(\)\.get\('HOME'\)/);
  const {instance} = await controller(t);
  instance.inspect = async () => ({stdout: JSON.stringify({pid: 123456, parent: process.pid,
    executable: instance.pin.python_realpath, created: 1.5, home: '/foreign'})});
  await assert.rejects(instance.start()); await instance.abort();
});

test('private controller uses source runtime, one drain and acknowledged release with no signals', async t => {
  const {instance, messages, pin, getSpawn} = await controller(t);
  await instance.start();
  assert.equal(getSpawn().executable, pin.python);
  assert.ok(getSpawn().args.includes('hold-recording-lock'));
  assert.deepEqual(getSpawn().options.stdio, ['pipe', 'pipe', 'pipe']);
  assert.ok(!JSON.stringify(getSpawn()).includes(instance.nonce));
  await instance.status();
  await instance.drainOnce({job_uuid: ownedUuid, source_sha256: 'a'.repeat(64)});
  await assert.rejects(instance.drainOnce({job_uuid: 'owned'}));
  const evidence = await instance.release();
  assert.deepEqual(evidence.exit, {code: 0, signal: null});
  assert.ok(!JSON.stringify(evidence).includes(instance.nonce));
  assert.equal(messages.filter(message => message.op === 'root-drain-once').length, 1);
});

test('generic refusal and timeout cannot permit release or a second drain', async t => {
  for (const mode of ['generic', 'timeout']) {
    const {instance, messages} = await controller(t, mode);
    await instance.start();
    if (mode === 'timeout') instance.deadline = Date.now() - 1000;
    await assert.rejects(instance.drainOnce({job_uuid: ownedUuid, source_sha256: 'a'.repeat(64)}));
    await assert.rejects(instance.release());
    await assert.rejects(instance.drainOnce({job_uuid: 'owned'}));
    await instance.abort();
    assert.equal(messages.filter(message => message.op === 'root-drain-once').length, 1);
    assert.equal(instance.evidence().exit.code, 1);
  }
});

test('writer import observation requires one initiation from the active bound page', async () => {
  for (const mode of ['valid', 'duplicate', 'unarmed', 'foreign']) {
    const a = new Acceptance({scenario: SCENARIO}), page = new EventEmitter();
    Object.assign(a, {page, session: 'session'}); a.observePage(page);
    const url = 'http://127.0.0.1:4199/api/imports';
    if (mode !== 'unarmed') a.writerSubmission = {url};
    const request = {url: () => url, method: () => 'POST'};
    if (mode === 'foreign') a.page = new EventEmitter();
    page.emit('request', request);
    if (mode === 'duplicate') page.emit('request', request);
    page.emit('response', {request: () => request, status: () => 202,
      body: async () => Buffer.from(JSON.stringify({status: 'queued', job_uuid: 'owned'}))});
    await Promise.all(a.pending);
    if (mode === 'valid') {
      assert.deepEqual(a.receipt.failures, []); assert.equal(a.responses[0].request_id, 1);
      assert.equal(a.responses[0].writer_page, page); assert.equal(a.responses[0].session_id, 'session');
    } else assert.ok(a.receipt.failures.some(row => row.kind === 'unexpected-writer-import'));
  }
});

test('failure releases only helper resources before the existing single ordinary Quit', async () => {
  for (const broken of [false, true]) {
    const a = new Acceptance({scenario: SCENARIO}), events = [];
    a.write = async () => {};
    a.writerControl = {abort: async () => {events.push('release'); if (broken) throw Error('unconfirmed'); return {};}, evidence: () => ({})};
    a.captureFailureDiagnostics = async () => {events.push('diagnostic'); return {};};
    a.app = {};
    a.quit = async () => {events.push('quit'); a.app = null; return {ordinary: true};};
    await a.finishFailure(Error('uncertain delivery'));
    await a.finishFailure(Error('must not retry'));
    assert.deepEqual(events, ['release', 'diagnostic', 'quit']);
    assert.equal(a.receipt.status, 'failed');
    assert.equal(a.receipt.failure_cleanup.status, broken ? 'failed' : 'passed');
  }
});


test('writer scenario binds accepted staged source and releases before ordinary completion', async t => {
  for (const broken of ['warning', 'source', null]) {
    const root = await temporary(t), a = new Acceptance({scenario: SCENARIO, gate: '/reviewed-gate'});
    const project = path.join(root, 'home/projects/synthetic-project');
    const upload = '00000000-0000-4000-8000-000000000002';
    const jobUuid = '00000000-0000-4000-8000-000000000003';
    const source = path.join(project, 'raw-uploads', upload, 'synthetic.h5');
    await fs.mkdir(path.dirname(source), {recursive: true}); await fs.writeFile(source, 'sealed synthetic bytes');
    const events = [], lock = {device: 1, inode: 2};
    Object.assign(a, {root, projectPath: project, project: 'owned-project', gate: {}, env: {},
      deadline: Date.now() + 60000, fixtureReceipt: {h5_sha256: hash('sealed synthetic bytes')}});
    if (broken === 'source') await fs.writeFile(source, 'changed source');
    a.writerBinding = async () => ({}); a.write = async () => {};
    a.submitRecording = async () => {events.push('import202'); return {job_uuid: jobUuid};};
    a.projectOwnership = async () => {events.push('native-proof');};
    a.poll = async fn => {const value = await fn(); assert.ok(value); return value;};
    let calls = 0;
    a.api = async endpoint => {
      assert.equal(endpoint, '/api/jobs');
      return {jobs: calls++ ? [{job_uuid: jobUuid, monitor_alive: true, catalog_committed: false,
        status: 'checking_duplicates', managed_upload: true, upload_directory_uuid: upload,
        owner_run_id: '00000000-0000-4000-8000-000000000004', source,
        warnings: broken === 'warning' ? [{code: 'experiment_identity_restored'}] : []}] : []};
    };
    a.writerModule = {WriterControl: class {
      evidence() {return {events: [...events]};}
      async start() {events.push('held'); return {lock};}
      async status() {events.push('status'); return {lock, remaining_seconds: 30};}
      async drainOnce(job) {
        assert.equal(job.job_uuid, jobUuid); assert.equal(job.source, source);
        assert.equal(job.source_sha256, hash('sealed synthetic bytes'));
        events.push('drain409'); return {status: 409, busy: true, ready: false};
      }
      async release() {events.push('released'); return this.evidence();}
    }};
    a.completeRecordingImport = async expected => {
      assert.equal(expected, jobUuid); assert.equal(events.at(-1), 'released');
      events.push('complete'); return {epochs: 63, source_sha256: hash('sealed synthetic bytes')};
    };
    if (broken) {
      await assert.rejects(a.writerDrainImport());
      assert.ok(!events.includes('drain409')); assert.ok(!events.includes('complete'));
    } else {
      const result = await a.writerDrainImport();
      assert.equal(result.epochs, 63); assert.equal(result.commanded_release, true);
      assert.deepEqual(events, ['held', 'import202', 'status', 'drain409', 'native-proof', 'status', 'released', 'complete']);
    }
  }
});

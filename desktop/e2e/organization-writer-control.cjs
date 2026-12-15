'use strict';
// Inert controller for the one reviewed writer-drain helper. No app signals,
// generic HTTP entry, capability return, or use of the installed/bundled Python.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {randomBytes, createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {run, within} = require('./organization-ownership.cjs');

const HELPER = 'tools/organization_fault_controls.py';
const SCENARIO = 'writer-drain-v1';
const AUTHORITY = ['owned-recording-flock', 'strict-root-drain-once'];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const keys = (value, names) => assert.deepEqual(Object.keys(value || {}).sort(), [...names].sort());

// Parse strict UTF-8 JSON before any response enters retained evidence. JSON.parse
// alone loses duplicate keys and accepts overflowed numbers as Infinity.
function strictJson(bytes) {
  const text = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
  let offset = 0;
  const whitespace = () => {while (/[ \t\r\n]/.test(text[offset] || 'x')) offset++;};
  function value(depth = 0) {
    assert.ok(depth <= 32); whitespace();
    const first = text[offset];
    if (first === '{' || first === '[') {
      offset++; whitespace();
      const object = first === '{', result = object ? Object.create(null) : [], seen = new Set();
      const end = object ? '}' : ']';
      if (text[offset] === end) {offset++; return result;}
      while (true) {
        let name;
        if (object) {
          whitespace(); assert.equal(text[offset], '"'); name = value(depth + 1);
          assert.ok(!seen.has(name)); seen.add(name); whitespace(); assert.equal(text[offset++], ':');
        }
        const entry = value(depth + 1);
        if (object) result[name] = entry; else result.push(entry);
        whitespace(); const separator = text[offset++];
        if (separator === end) return result;
        assert.equal(separator, ',');
      }
    }
    const token = text.slice(offset).match(/^(?:"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/);
    assert.ok(token); offset += token[0].length;
    const result = JSON.parse(token[0]);
    if (typeof result === 'number') assert.ok(Number.isFinite(result));
    return result;
  }
  const result = value(); whitespace(); assert.equal(offset, text.length);
  // Plain objects give schema comparisons consistent prototypes; keys are already
  // checked, including escaped spellings of duplicate names.
  return JSON.parse(JSON.stringify(result));
}
const integer = (value, minimum = 0) => assert.ok(Number.isSafeInteger(value) && value >= minimum);
const positive = value => assert.ok(typeof value === 'number' && Number.isFinite(value) && value > 0);
const uuid = value => assert.ok(typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value));
const digest = value => assert.ok(typeof value === 'string' && /^[0-9a-f]{64}$/.test(value));
function lockSchema(lock) {
  keys(lock, ['device', 'inode', 'uid', 'mode', 'links']);
  integer(lock.device); integer(lock.inode, 1); integer(lock.uid); integer(lock.mode);
  assert.ok(lock.mode <= 0o7777 && !(lock.mode & 0o022));
  assert.equal(lock.uid, process.getuid()); assert.equal(lock.links, 1);
}
function holdSchema(hold) {
  keys(hold, ['held', 'lock', 'remaining_seconds']); assert.equal(hold.held, true);
  lockSchema(hold.lock); positive(hold.remaining_seconds); assert.ok(hold.remaining_seconds <= 45);
}
function proofSchema(proof) {
  keys(proof, ['health', 'job', 'hold']); holdSchema(proof.hold);
  keys(proof.health, ['root', 'child']);
  for (const role of ['root', 'child']) {
    const record = proof.health[role];
    keys(record, ['pid', 'session_id', 'source_commit', 'application_version', 'project_uuid', 'project_path']);
    integer(record.pid, 1); uuid(record.session_id);
    assert.match(record.source_commit, /^[0-9a-f]{40}$/); assert.equal(record.application_version, '0.2.17');
    if (role === 'root') {assert.equal(record.project_uuid, null); assert.equal(record.project_path, null);}
    else {uuid(record.project_uuid); assert.ok(typeof record.project_path === 'string' && path.isAbsolute(record.project_path));}
  }
  keys(proof.job, ['job_uuid', 'owner_run_id', 'source_sha256', 'status', 'monitor_alive', 'catalog_committed', 'job_warnings']);
  uuid(proof.job.job_uuid); uuid(proof.job.owner_run_id); digest(proof.job.source_sha256);
  assert.equal(proof.job.status, 'checking_duplicates'); assert.equal(proof.job.monitor_alive, true);
  assert.equal(proof.job.catalog_committed, false); assert.deepEqual(proof.job.job_warnings, []);
}
function ackSchema(row, operation) {
  const base = ['version', 'state', 'sequence', 'nonce_sha256'];
  assert.equal(row.version, 1); integer(row.sequence, 1); assert.ok(row.sequence <= 16); digest(row.nonce_sha256);
  if (row.state === 'held') {
    assert.ok(operation === 'bind' || operation === 'status');
    keys(row, [...base, 'held', 'lock', 'remaining_seconds', ...(operation === 'bind' ? ['helper'] : [])]);
    holdSchema({held: row.held, lock: row.lock, remaining_seconds: row.remaining_seconds});
    if (operation === 'bind') {
      keys(row.helper, ['pid', 'created', 'parent', 'executable', 'version', 'psutil_version']);
      integer(row.helper.pid, 1); integer(row.helper.parent, 1); positive(row.helper.created);
      assert.ok(typeof row.helper.executable === 'string' && path.isAbsolute(row.helper.executable));
      assert.equal(row.helper.version, '3.11.13'); assert.equal(typeof row.helper.psutil_version, 'string');
    }
  } else if (row.state === 'refused') {
    assert.equal(operation, 'root-drain-once'); keys(row, [...base, 'evidence']);
    const proof = row.evidence;
    keys(proof, ['status', 'ready', 'busy', 'before', 'after', 'drain_attempts', 'delivery_uncertain']);
    assert.equal(proof.status, 409); assert.equal(proof.ready, false); assert.equal(proof.busy, true);
    assert.equal(proof.drain_attempts, 1); assert.equal(proof.delivery_uncertain, false);
    proofSchema(proof.before); proofSchema(proof.after);
  } else {
    assert.ok(row.state === 'released' || row.state === 'failed');
    keys(row, [...base, row.state === 'released' ? 'reason' : 'code', 'lock_released', 'lock', 'drain_attempts', 'delivery_uncertain']);
    assert.equal(row.lock_released, true); integer(row.drain_attempts); assert.ok(row.drain_attempts <= 1);
    assert.equal(typeof row.delivery_uncertain, 'boolean');
    if (row.lock !== null) lockSchema(row.lock);
    if (row.state === 'released') {
      assert.equal(operation, 'release'); assert.equal(row.reason, 'commanded');
      assert.equal(row.drain_attempts, 1); assert.equal(row.delivery_uncertain, false); lockSchema(row.lock);
    } else assert.ok(typeof row.code === 'string' && /^[a-z][a-z0-9_]{0,79}$/.test(row.code));
  }
}

async function hashFile(filename) {
  assert.equal(await fs.realpath(filename), filename, 'Canonical source-runtime file required');
  assert.ok((await fs.lstat(filename)).isFile());
  return sha(await fs.readFile(filename));
}
async function verifySourceRuntime(pin, forbiddenRoots = []) {
  keys(pin, ['python', 'python_realpath', 'python_sha256', 'prefix', 'pyvenv_sha256',
    'version', 'psutil_root', 'psutil_version', 'psutil_files']);
  assert.equal(pin.version, '3.11.13');
  for (const name of ['python', 'python_realpath', 'prefix', 'psutil_root']) {
    const value = pin[name];
    assert.ok(typeof value === 'string' && path.isAbsolute(value) && path.resolve(value) === value);
    assert.ok(!value.split(path.sep).some(part => part.endsWith('.app')), 'App runtimes cannot run the writer helper');
    for (const root of forbiddenRoots) assert.ok(!within(root, value), 'Source runtime must remain outside the fixture and app');
  }
  assert.equal(await fs.realpath(pin.python), pin.python_realpath);
  assert.equal(await fs.realpath(pin.prefix), pin.prefix);
  assert.equal(await hashFile(pin.python_realpath), pin.python_sha256);
  assert.equal(await hashFile(path.join(pin.prefix, 'pyvenv.cfg')), pin.pyvenv_sha256);
  assert.equal(await fs.realpath(pin.psutil_root), pin.psutil_root);
  assert.ok(within(pin.prefix, pin.psutil_root));
  const actual = {};
  async function visit(directory) {
    for (const name of await fs.readdir(directory)) {
      const filename = path.join(directory, name), info = await fs.lstat(filename);
      assert.ok(!info.isSymbolicLink(), 'Pinned psutil inputs cannot be linked');
      if (info.isDirectory()) await visit(filename);
      else if (/\.(py|so|dylib)$/.test(name)) actual[path.relative(pin.psutil_root, filename)] = await hashFile(filename);
    }
  }
  await visit(pin.psutil_root);
  assert.ok(Object.keys(actual).length);
  assert.deepEqual(actual, pin.psutil_files, 'Pinned psutil bytes changed');
  return {version: pin.version, python_sha256: pin.python_sha256,
    psutil_version: pin.psutil_version, psutil_files: {...actual}};
}

const ANCHOR = String.raw`
import json, os, pathlib, sys, psutil
pid, parent, executable, created, home = sys.argv[1:]
p = psutil.Process(int(pid))
assert p.ppid() == int(parent) and p.uids().real == os.getuid()
assert p.create_time() == float(created) and p.status() != psutil.STATUS_ZOMBIE
assert str(pathlib.Path(p.exe()).resolve()) == executable
actual_home = p.environ().get('HOME')
assert actual_home == home
print(json.dumps({'pid':p.pid,'created':p.create_time(),'parent':p.ppid(),'executable':executable,'home':actual_home}))
`;

class WriterControl {
  constructor({gate, gatePath, harnessRoot, fixtureRoot, projectPath, projectUuid, binding, env, workDeadline,
    spawnProcess = spawn, inspect = run}) {
    assert.equal(gate.version, 4); assert.equal(gate.scenario, SCENARIO);
    assert.deepEqual(gate.control_authority, AUTHORITY);
    assert.equal(gate.status, 'passed'); assert.equal(gate.parent_review, 'approved');
    Object.assign(this, {gate, gatePath, harnessRoot, fixtureRoot, projectPath, projectUuid, binding, env,
      spawnProcess, inspect});
    this.pin = gate.writer_control.source_runtime;
    this.nonce = randomBytes(32).toString('hex'); this.sequence = 0;
    assert.ok(Number.isFinite(workDeadline), 'Explicit workflow deadline required');
    this.deadline = Math.min(Date.now() + 45000, Date.parse(gate.valid_until), workDeadline);
    assert.ok(Number.isFinite(this.deadline) && this.deadline - Date.now() >= 40000, 'Fresh writer control window required');
    this.events = []; this.errors = []; this.bytes = 0; this.stderrBytes = 0; this.buffer = Buffer.alloc(0);
    this.started = false; this.closed = false; this.drainAttempted = false; this.released = false;
  }
  evidence() {
    return {nonce_sha256: sha(this.nonce), events: structuredClone(this.events), errors: [...this.errors],
      pid: this.child?.pid, helper_identity: this.identity, exit: this.exit,
      drain_attempted: this.drainAttempted, released: this.released};
  }
  fail(message) {
    this.errors.push(message);
    this.pending?.reject(Error(message)); this.pending = null;
  }
  observe(chunk) {
    this.bytes += chunk.length;
    if (this.bytes > 65536) {this.fail('Writer helper output exceeded its bound'); return;}
    this.buffer = Buffer.concat([this.buffer, chunk]);
    let index;
    while ((index = this.buffer.indexOf(10)) >= 0) {
      const line = this.buffer.subarray(0, index); this.buffer = this.buffer.subarray(index + 1);
      try {
        assert.ok(line.length <= 4096 && this.events.length < 16);
        const row = strictJson(line), pending = this.pending;
        assert.ok(pending || (this.started && row.state === 'failed'), 'Unsolicited writer helper message');
        assert.equal(this.released, false, 'Message after terminal release');
        if (this.errors.length) assert.equal(row.state, 'failed');
        ackSchema(row, pending?.op);
        assert.equal(row.nonce_sha256, sha(this.nonce)); assert.equal(row.sequence, this.sequence);
        if (this.lock && ('lock' in row)) assert.deepEqual(row.lock, this.lock);
        if ('drain_attempts' in row && !this.drainAttempted) assert.equal(row.drain_attempts, 0);
        if (row.state === 'released') assert.equal(this.refused, true);
        // All syntax, schema and state checks precede evidence/cleanup admission.
        this.events.push(row);
        if (row.lock_released === true) this.released = true;
        this.pending = null;
        if (row.state === 'failed') pending?.reject(Error('Writer helper failed: ' + row.code));
        else pending.resolve(row);
      } catch {this.fail('Invalid writer helper response');}
    }
    if (this.buffer.length > 4096) this.fail('Writer helper response line exceeded its bound');
  }

  request(op, extra = {}) {
    assert.ok(!this.pending && !this.closed, 'Writer helper is not available');
    assert.deepEqual(this.errors, []);
    const message = JSON.stringify({op, sequence: ++this.sequence, nonce: this.nonce, ...extra}) + '\n';
    assert.ok(Buffer.byteLength(message) <= 4096 && this.sequence <= 16);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {this.fail('Writer helper deadline; delivery may be unconfirmed');},
        Math.max(1, this.deadline - Date.now() + 1000));
      this.pending = {op, resolve: value => {clearTimeout(timer); resolve(value);},
        reject: error => {clearTimeout(timer); reject(error);}};
      this.child.stdin.write(message, error => {if (error) this.fail('Writer helper pipe failed');});
    });
  }
  async start() {
    assert.ok(!this.started); this.started = true;
    await verifySourceRuntime(this.pin, [this.fixtureRoot, this.gate.candidate_bundle]);
    assert.equal(await hashFile(path.join(this.harnessRoot, HELPER)), this.gate.harness_files[HELPER]);
    const args = ['-I', '-B', '-X', 'pycache_prefix=' + path.join(this.fixtureRoot, 'writer-helper-bytecode'),
      path.join(this.harnessRoot, HELPER), 'hold-recording-lock', '--gate', this.gatePath,
      '--fixture-root', this.fixtureRoot, '--project-root', this.projectPath,
      '--project-uuid', this.projectUuid, '--deadline-utc', new Date(this.deadline).toISOString()];
    this.child = this.spawnProcess(this.pin.python, args, {env: this.env, stdio: ['pipe', 'pipe', 'pipe']});
    this.exited = new Promise(resolve => this.child.once('close', (code, signal) => {
      if (this.buffer.length) this.fail('Incomplete writer helper response');
      this.closed = true; this.exit = {code, signal: signal || null};
      if (this.pending) this.fail('Writer helper exited before an acknowledgement');
      resolve(this.exit);
    }));
    this.child.once('error', () => this.fail('Writer helper spawn failed'));
    this.child.stdin.on('error', () => this.fail('Writer helper input closed'));
    this.child.stdout.on('data', chunk => this.observe(chunk));
    this.child.stderr.on('data', chunk => {
      this.stderrBytes += chunk.length;
      // Never retain raw stderr; it might contain a capability or local data.
      if (this.stderrBytes) this.fail('Writer helper wrote unexpected stderr');
    });
    const held = await this.request('bind', {controller_pid: process.pid, binding: this.binding});
    assert.equal(held.state, 'held'); assert.equal(held.held, true);
    assert.equal(this.env.HOME, path.join(this.fixtureRoot, 'home'));
    this.identity = held.helper;
    assert.equal(this.identity.pid, this.child.pid); assert.equal(this.identity.parent, process.pid);
    assert.equal(this.identity.executable, this.pin.python_realpath);
    assert.equal(this.identity.version, this.pin.version); assert.equal(this.identity.psutil_version, this.pin.psutil_version);
    const {stdout} = await this.inspect(this.pin.python, ['-I', '-B', '-X',
      'pycache_prefix=' + path.join(this.fixtureRoot, 'writer-anchor-bytecode'), '-c', ANCHOR,
      String(this.child.pid), String(process.pid), this.pin.python_realpath, String(this.identity.created), this.env.HOME],
    {env: this.env, timeout: 3000, maxBuffer: 4096});
    assert.deepEqual(JSON.parse(stdout), {pid: this.child.pid, parent: process.pid,
      executable: this.pin.python_realpath, created: this.identity.created, home: this.env.HOME});
    this.lock = held.lock;
    return held;
  }
  async status() {
    const row = await this.request('status');
    assert.equal(row.state, 'held'); assert.equal(row.held, true); assert.deepEqual(row.lock, this.lock);
    return row;
  }
  async drainOnce(job) {
    assert.ok(!this.drainAttempted, 'Strict drain cannot be retried');
    this.drainAttempted = true;
    const row = await this.request('root-drain-once', {job});
    assert.equal(row.state, 'refused');
    const value = row.evidence;
    assert.equal(value.status, 409); assert.equal(value.ready, false); assert.equal(value.busy, true);
    assert.equal(value.drain_attempts, 1); assert.equal(value.delivery_uncertain, false);
    assert.deepEqual(value.before.hold.lock, this.lock); assert.deepEqual(value.after.hold.lock, this.lock);
    assert.deepEqual(value.before.health, value.after.health); assert.deepEqual(value.before.job, value.after.job);
    assert.equal(value.before.job.job_uuid, job.job_uuid); assert.equal(value.before.job.source_sha256, job.source_sha256);
    this.refused = true;
    return value;
  }
  async waitExit() {
    if (!this.child) return null;
    let timer;
    try {
      return await Promise.race([this.exited, new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Writer helper exit unconfirmed; no signals sent')),
          Math.max(1, this.deadline - Date.now() + 3000));
      })]);
    } finally {clearTimeout(timer);}
  }
  async release() {
    assert.equal(this.refused, true);
    const row = await this.request('release');
    assert.equal(row.state, 'released'); assert.equal(row.reason, 'commanded');
    assert.equal(row.lock_released, true); assert.equal(row.delivery_uncertain, false);
    this.child.stdin.end();
    assert.deepEqual(await this.waitExit(), {code: 0, signal: null});
    assert.deepEqual(this.errors, []);
    return this.evidence();
  }
  async abort() {
    // EOF causes the reviewed helper to release its own lock. Never send a
    // second drain, signal a process, or infer server cancellation from timeout.
    this.aborting = true;
    if (this.child && !this.closed) this.child.stdin.end();
    await this.waitExit();
    assert.ok(!this.child || (this.released && this.exit?.signal === null), 'Helper lock release remains unconfirmed');
    return this.evidence();
  }
}
module.exports = {strictJson, ackSchema, ANCHOR, WriterControl, verifySourceRuntime, HELPER, SCENARIO, AUTHORITY};

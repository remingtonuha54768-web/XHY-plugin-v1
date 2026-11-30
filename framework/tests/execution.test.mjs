import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { root, temporary } from './helpers.mjs';
import { ModuleStore } from '../dist/packages/registry/store.js';
import { submitTask, taskStatus, cancelTask } from '../dist/packages/supervisor/tasks.js';
import { processIdentity } from '../dist/packages/windows-process/index.js';
import { checkPython } from '../scripts/python-lock.mjs';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const input = { mode: 'normal', text: 'hello 中文', sourceId: '9223372036854775807' };
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const exec = promisify(execFile);

function setup(t, mutate = () => {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-f2-')), tasks = [], store = new ModuleStore(path.join(cwd, 'store')); store.initialize();
  t.after(async () => {
    for (const task of tasks) {
      try { await cancelTask(task.directory); await done(task); } catch { }
    }
    // Only this test's fresh directory, never a computed external target or shared store.
    assert.equal(path.dirname(path.resolve(cwd)), path.resolve(os.tmpdir())); assert.ok(path.basename(cwd).startsWith('xhy-f2-'));
    await delay(100); fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  for (const language of ['node', 'python']) {
    const source = path.join(cwd, language); fs.cpSync(path.join(root, 'examples/execution', language), source, { recursive: true });
    const manifestFile = path.join(source, 'module.json'), manifest = JSON.parse(fs.readFileSync(manifestFile));
    mutate(manifest, language); fs.writeFileSync(manifestFile, JSON.stringify(manifest));
    store.install(source, language === 'python' ? { executable: checkPython().executable } : {});
  }
  const start = async (language = 'node', mode = 'normal', extra = {}) => {
    const id = 'synthetic.execution-' + language, key = randomUUID();
    const profile = path.join(cwd, key + '-profile.json'), file = path.join(cwd, key + '-input.json'), runDir = path.join(cwd, key);
    fs.writeFileSync(profile, JSON.stringify({ schemaVersion: 1, id: 'execution', modules: [{ id, version: '1.0.0', config: {} }], bindings: {} }));
    fs.writeFileSync(file, JSON.stringify({ ...input, mode, ...extra }));
    const options = { store: store.root, profile, module: id, operation: 'run', input: file, runDir };
    const task = { directory: runDir, options }; tasks.push(task);
    const accepted = await submitTask(options); assert.equal(accepted.acceptance, 'accepted', JSON.stringify(accepted));
    return { ...task, accepted };
  };
  return { cwd, store, start };
}
async function until(task, predicate, ms = 15000) {
  const end = Date.now() + ms; let state;
  do { state = taskStatus(task.directory); if (predicate(state)) return state; await delay(30); } while(Date.now() < end);
  assert.fail('Task did not reach expected state: ' + JSON.stringify(state));
}
const done = task => until(task, s => s.status !== 'running' && s.status !== 'acceptance-unknown');
function successful(task, state) {
  assert.equal(state.status, 'completed', JSON.stringify(state)); assert.equal(state.cleanupStatus, 'verified');
  assert.deepEqual(state.output, { text: 'HELLO 中文', sourceId: input.sourceId });
  assert.equal(state.progressCount, 2); assert.equal(state.artifacts.length, 1);
  assert.equal(sha(path.join(task.directory, 'artifacts', state.artifacts[0].artifactId)), state.artifacts[0].sha256);
  assert.equal(state.process.atomicJobAssignment, true); assert.equal(state.processExit.exit.activeProcesses, 0);
}

test('F2 actual installed Node/Python modules execute with private artifacts and OS ownership', { timeout: 30000 }, async t => {
  const { start } = setup(t);
  const a = await start(), b = await start('python');
  const [node, python] = await Promise.all([done(a), done(b)]);
  successful(a, node); successful(b, python); assert.equal(node.artifacts[0].sha256, python.artifacts[0].sha256);
  assert.notEqual(node.process.pid, python.process.pid);
});

test('two and four independent CLI submissions share a store and keep their own terminal artifacts', { timeout: 45000 }, async t => {
  const { cwd, store } = setup(t);
  const profileFile = path.join(cwd, 'parallel-profile.json'), inputFile = path.join(cwd, 'parallel-input.json');
  fs.writeFileSync(profileFile, JSON.stringify({ schemaVersion: 1, id: 'concurrent-submits', modules: [{ id: 'synthetic.execution-node', version: '1.0.0', config: {} }], bindings: {} }));
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const call = async (...args) => JSON.parse((await exec(process.execPath, [path.join(root, 'dist/apps/cli/main.js'), 'task', ...args], {
    windowsHide: true, timeout: 20000, encoding: 'utf8',
  })).stdout);
  for (const count of [2, 4]) {
    const receipts = await Promise.all(Array.from({ length: count }, (_, index) => {
      const key = 'parallel-' + count + '-' + index, directory = path.join(cwd, key);
      return call('submit', '--store', store.root, '--profile', profileFile, '--module', 'synthetic.execution-node', '--operation', 'run',
        '--input', inputFile, '--run-dir', directory, '--submission-id', key);
    }));
    assert.equal(new Set(receipts.map(receipt => receipt.taskId)).size, count);
    for (const receipt of receipts) assert.equal(receipt.acceptance, 'accepted');
    const directories = receipts.map(receipt => ({ directory: receipt.runDir }));
    const results = await Promise.all(directories.map(done));
    for (const [index, task] of directories.entries()) {
      successful(task, results[index]);
      const receipt = receipts[index];
      const observed = await call('submission-status', '--store', store.root, '--run-dir', receipt.runDir, '--submission-id', receipt.submissionId);
      assert.equal(observed.taskId, receipt.taskId);
      assert.equal(observed.state.journal.hash, results[index].journal.hash);
    }
  }
});

test('an accepted supervisor waits out a short registry lock during startup', { timeout: 30000 }, async t => {
  const { store, start } = setup(t);
  const lock = path.join(store.root, '.lock'), open = fs.openSync;
  let release;
  fs.openSync = (file, ...args) => {
    if (typeof file === 'string' && path.basename(file) === 'supervisor.log') {
      fs.mkdirSync(lock);
      release = setTimeout(() => fs.rmdirSync(lock), 900);
    }
    return open(file, ...args);
  };
  try {
    const task = await start();
    successful(task, await done(task));
    assert.equal(store.status().lock.locked, false);
  } finally { fs.openSync = open; if (release) clearTimeout(release); }
});

test('F2 concurrent A faults preserve B/C output, progress, artifacts and exit evidence', { timeout: 100000 }, async t => {
  const { start } = setup(t);
  const cases = { throw: 'workerCrashed', exit: 'workerCrashed', abort: 'workerCrashed', hang: 'deadlineExceeded',
    malformed: 'protocolViolation', oversize: 'protocolViolation', stderr: 'resourceExceeded', 'invalid-output': 'inputInvalid', 'artifact-mismatch': 'artifactInvalid' };
  for (const [mode, code] of Object.entries(cases)) {
    await t.test(mode, async () => {
      const a = await start('node', mode, { delayMs: 1200 }), b = await start('node', 'wait', { delayMs: 2000 }), c = await start('python', 'wait', { delayMs: 2000 });
      const [bad, good, other] = await Promise.all([done(a), done(b), done(c)]);
      assert.equal(bad.status, 'failed', JSON.stringify(bad)); assert.equal(bad.error.code, code, JSON.stringify(bad));
      assert.equal(bad.cleanupStatus, 'verified'); successful(b, good); successful(c, other);
    });
  }
});

test('F2 OS memory/process limits are enforced while unrelated calls complete', { timeout: 30000 }, async t => {
  const { start } = setup(t, (manifest, language) => { if (language === 'node') manifest.limits.maxProcesses = 1; });
  for (const [language, mode] of [['python', 'memory'], ['node', 'process-limit']]) {
    const a = await start(language, mode), b = await start('node'), c = await start('python');
    const [bad, good, other] = await Promise.all([done(a), done(b), done(c)]);
    assert.equal(bad.status, 'failed', JSON.stringify(bad)); assert.equal(bad.error.code, 'resourceExceeded', JSON.stringify(bad));
    assert.equal(bad.cleanupStatus, 'verified'); assert.ok(bad.processExit.exit.notifications.some(n => [3, 9, 10].includes(n)));
    successful(b, good); successful(c, other);
  }
});

async function treeReady(task) {
  const state = await until(task, s => s.progress?.total === 3);
  const pids = fs.readFileSync(path.join(task.directory, 'work/children.txt'), 'utf8').trim().split('\n').map(Number);
  assert.equal(pids.length, 4); return { state, pids };
}
async function gone(pids) {
  const end = Date.now() + 7000;
  while (Date.now() < end) {
    if (pids.every(pid => processIdentity(pid).state === 'exited')) return;
    await delay(50);
  }
  assert.fail('Owned descendant remained: ' + JSON.stringify(pids.map(pid => ({ pid, ...processIdentity(pid) }))));
}
test('F2 worker native crash cleans grandchildren and detached children, preserves unrelated process', { timeout: 30000 }, async t => {
  const { start } = setup(t);
  const outside = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { windowsHide: true, stdio: 'ignore' });
  t.after(() => outside.kill());
  const a = await start('node', 'child-crash'), b = await start('node', 'wait', { delayMs: 1500 }), c = await start('python', 'wait', { delayMs: 1500 });
  const bad = await done(a); assert.equal(bad.status, 'failed'); assert.equal(bad.cleanupStatus, 'verified');
  const pids = fs.readFileSync(path.join(a.directory, 'work/children.txt'), 'utf8').trim().split('\n').map(Number); assert.equal(pids.length, 4);
  await gone(pids); assert.equal(processIdentity(outside.pid).state, 'alive'); successful(b, await done(b)); successful(c, await done(c));
});

test('F2 supervisor hard exit and native guardian hard exit both reclaim their owned trees', { timeout: 45000 }, async t => {
  // This case tests an injected owner kill, not the separate deadline test. Prepare peers first so their
  // startup cannot consume the victim's lifetime before the kill, especially during other offline regressions.
  const { start } = setup(t, manifest => { manifest.limits.timeoutMs = 15000; });
  for (const target of ['supervisor', 'guardian']) {
    const b = await start('node', 'wait', { delayMs: 10000 }), c = await start('python', 'wait', { delayMs: 10000 });
    const a = await start('node', 'children'), { state, pids } = await treeReady(a);
    assert.equal(state.status, 'running'); assert.equal(taskStatus(b.directory).status, 'running'); assert.equal(taskStatus(c.directory).status, 'running');
    const victim = target === 'supervisor' ? state.supervisorPid : state.process.guardianPid;
    const identity = processIdentity(victim, target === 'supervisor' ? state.supervisorTicks : undefined);
    assert.equal(identity.state, 'alive', 'fault must kill a live owner, never pass after a natural exit');
    process.kill(victim);
    await gone(pids);
    const bad = await until(a, s => s.status === 'failed' && (target === 'guardian' || s.cleanupStatus === 'verified'));
    assert.equal(bad.status, 'failed');
    // Killing the only native owner proves OS teardown, but destroys its cleanup acknowledgement.
    assert.equal(bad.cleanupStatus, target === 'guardian' ? 'unknown' : 'verified');
    successful(b, await done(b)); successful(c, await done(c));
    t.diagnostic(JSON.stringify({ fault: 'owner-hard-kill', target, victim, ticks: identity.ticks, descendants: pids.length, cleanup: bad.cleanupStatus,
      nodeArtifact: taskStatus(b.directory).artifacts[0].sha256, pythonArtifact: taskStatus(c.directory).artifacts[0].sha256 }));
  }
});

test('F2 cooperative and forced cancellation affect only the selected task', { timeout: 30000 }, async t => {
  const { start } = setup(t);
  for (const [language, mode] of [['node', 'cooperate'], ['node', 'children'], ['node', 'hang'], ['python', 'hang']]) {
    const a = await start(language, mode), before = await until(a, s => s.progressCount >= 1);
    let pids = [before.process.pid]; if (mode === 'children') pids = (await treeReady(a)).pids;
    const b = await start('python', 'wait', { delayMs: 800 });
    assert.equal((await cancelTask(a.directory)).cancellation, 'requested');
    const cancelled = await done(a); assert.equal(cancelled.status, 'cancelled', JSON.stringify(cancelled)); assert.equal(cancelled.cleanupStatus, 'verified');
    await gone(pids); successful(b, await done(b));
  }
});

test('F2 module concurrency lease is shared across tasks and released after termination', { timeout: 30000 }, async t => {
  const { start } = setup(t, m => { m.limits.maxParallel = 1; });
  const a = await start('node', 'hang'); await until(a, s => s.progressCount === 1);
  const rejected = await start(); const blocked = await done(rejected);
  assert.equal(blocked.error.code, 'resourceExceeded', JSON.stringify(blocked)); assert.equal(blocked.processExit.exit.created, false);
  await cancelTask(a.directory); await done(a);
  const next = await start(); successful(next, await done(next));
});

test('F2 environment, preflight rejection, fixed versions and no resubmission', { timeout: 30000 }, async t => {
  const { start, store } = setup(t);
  process.env.XHY_TEST_SECRET = 'must-not-reach-worker';
  try {
    const task = await start('node', 'environment'); successful(task, await done(task));
    await assert.rejects(submitTask(task.options), e => e.code === 'inputInvalid');
    fs.writeFileSync(task.options.input, '{}');
    await assert.rejects(submitTask({ ...task.options, runDir: task.directory + '-invalid' }), e => e.code === 'inputInvalid');
    assert.equal(fs.existsSync(task.directory + '-invalid'), false);
    const pin = store.list().find(m => m.id === 'synthetic.execution-node');
    assert.throws(() => store.remove(pin), e => e.code === 'moduleInUse');
  } finally { delete process.env.XHY_TEST_SECRET; }
});

test('F2 real CLI exits after acceptance; the task completes and can be queried independently', { timeout: 30000 }, async t => {
  const { start } = setup(t);
  const template = await start('node'); await done(template);
  const options = { ...template.options, runDir: template.directory + '-cli' };
  fs.writeFileSync(options.input, JSON.stringify({ ...input, mode: 'wait', delayMs: 2500 }));
  const cli = path.join(root, 'dist/apps/cli/main.js');
  const args = ['task', 'submit', '--store', options.store, '--profile', options.profile, '--module', options.module, '--operation', options.operation, '--input', options.input, '--run-dir', options.runDir];
  const result = spawnSync(process.execPath, [cli, ...args], { windowsHide: true, encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr); const accepted = JSON.parse(result.stdout); assert.equal(accepted.acceptance, 'accepted');
  const task = { directory: options.runDir }; const status = await done(task); successful(task, status);
  const queried = spawnSync(process.execPath, [cli, 'task', 'status', '--run-dir', task.directory], { windowsHide: true, encoding: 'utf8', timeout: 10000 });
  assert.equal(JSON.parse(queried.stdout).status, 'completed');
});

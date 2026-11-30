import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { root } from './helpers.mjs';
import { ModuleStore } from '../dist/packages/registry/store.js';
import { submitTask, submissionStatus, taskStatus, cancelTask, loadPlan } from '../dist/packages/supervisor/tasks.js';
import { reconcileTask } from '../dist/packages/supervisor/reconcile.js';
import { initializeSimulation } from '../dist/packages/testkit/fake-write.js';
import { EffectCoordinator, simulationScopeKey } from '../dist/packages/persistence/effects.js';
import { Journal, readJournal } from '../dist/packages/persistence/journal.js';
import { processIdentity } from '../dist/packages/windows-process/index.js';
import { digest } from '../dist/packages/protocol/json.js';
import { checkPython } from '../scripts/python-lock.mjs';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const input = { mode: 'effect', text: 'hello 中文', sourceId: '9223372036854775807' };
const cli = path.join(root, 'dist/apps/cli/main.js');
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
async function waitFor(fn, predicate, ms = 15000) {
  let value; const deadline = Date.now() + ms;
  do { value = fn(); if (predicate(value)) return value; await delay(40); } while (Date.now() < deadline);
  assert.fail('Expected state not reached: ' + JSON.stringify(value));
}
const status = task => taskStatus(task.directory);
async function done(task) {
  const result = await waitFor(() => status(task), s => !['running', 'prepared', 'acceptance-unknown'].includes(s.status));
  await waitFor(() => fs.existsSync(path.join(task.directory, 'journal/.writer')), locked => !locked || processIdentity(result.supervisorPid, result.supervisorTicks).state === 'exited');
  return status(task);
}
function successful(task, state) {
  assert.equal(state.status, 'completed', JSON.stringify(state)); assert.equal(state.cleanupStatus, 'verified');
  assert.deepEqual(state.output, { text: 'HELLO 中文', sourceId: input.sourceId }); assert.equal(state.progressCount, 2);
  assert.equal(state.artifacts.length, 1); assert.equal(sha(path.join(task.directory, 'artifacts', state.artifacts[0].artifactId)), state.artifacts[0].sha256);
}
function setup(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-f3-')), tasks = [], store = new ModuleStore(path.join(cwd, 'store')); store.initialize();
  const service = initializeSimulation(path.join(cwd, 'service'));
  t.after(async () => {
    for (const task of tasks) {
      try {
        const state = status(task);
        if (state.status === 'running' && processIdentity(state.supervisorPid, state.supervisorTicks).state === 'alive') process.kill(state.supervisorPid);
        await waitFor(() => status(task), s => s.status !== 'running');
      } catch { }
    }
    assert.equal(path.dirname(path.resolve(cwd)), path.resolve(os.tmpdir())); assert.ok(path.basename(cwd).startsWith('xhy-f3-'));
    await delay(300); fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  });
  for (const language of ['node', 'python']) {
    const source = path.join(cwd, language); fs.cpSync(path.join(root, 'examples/execution', language), source, { recursive: true });
    const file = path.join(source, 'module.json'), manifest = JSON.parse(fs.readFileSync(file)); manifest.limits.timeoutMs = 12000;
    fs.writeFileSync(file, JSON.stringify(manifest)); store.install(source, language === 'python' ? { executable: checkPython().executable } : {});
  }
  const prepare = (language = 'node', config = {}, mode = 'effect', extra = {}) => {
    const key = randomUUID(), id = 'synthetic.execution-' + language;
    const profile = path.join(cwd, key + '-profile.json'), file = path.join(cwd, key + '-input.json'), simulationFile = path.join(cwd, key + '-simulation.json');
    const simulation = { kind: 'fake-write', directory: service.directory, serviceId: service.serviceId, scope: key, behavior: 'normal', delayMs: 0, ...config };
    fs.writeFileSync(profile, JSON.stringify({ schemaVersion: 1, id: 'recovery', modules: [{ id, version: '1.0.0', config: {} }], bindings: {} }));
    fs.writeFileSync(file, JSON.stringify({ ...input, mode, ...extra })); fs.writeFileSync(simulationFile, JSON.stringify(simulation));
    const options = { store: store.root, profile, module: id, operation: 'run', input: file, runDir: path.join(cwd, key), submissionId: key,
      ...(['effect', 'ignore-effect-error', 'effect-twice'].includes(mode) ? { simulation: simulationFile } : {}) };
    const task = { directory: options.runDir, options, simulation }; tasks.push(task); return task;
  };
  const start = async (...args) => { const task = prepare(...args); task.accepted = await submitTask(task.options); assert.equal(task.accepted.acceptance, 'accepted'); return task; };
  const calls = task => {
    const plan = loadPlan(task.directory), key = digest({ taskId: plan.taskId, effectId: 'write-1' });
    return fs.readdirSync(path.join(service.directory, 'calls')).map(n => JSON.parse(fs.readFileSync(path.join(service.directory, 'calls', n)))).filter(r => r.effectKey === key);
  };
  return { cwd, store, service, prepare, start, calls };
}

test('F3 real Node/Python write receipts and immutable artifacts survive cache loss', { timeout: 30000 }, async t => {
  const { start, calls } = setup(t);
  for (const language of ['node', 'python']) {
    const task = await start(language), state = await done(task); successful(task, state);
    assert.equal(state.effects[0].outcome, 'accepted'); assert.equal(state.effects[0].verification, 'passed'); assert.equal(calls(task).length, 1);
    fs.writeFileSync(path.join(task.directory, 'state.json'), '{bad snapshot'); successful(task, status(task));
    const repaired = await reconcileTask(task.directory); successful(task, repaired); assert.equal(repaired.recovery.sentRequests, 0); assert.equal(calls(task).length, 1);
    fs.appendFileSync(path.join(task.directory, 'artifacts', state.artifacts[0].artifactId), 'changed');
    assert.equal(status(task).status, 'needsReview'); assert.equal(status(task).error.code, 'artifactInvalid');
    await assert.rejects(() => reconcileTask(task.directory), e => e.code === 'artifactInvalid');
  }
});

test('F3 lost response, rejected write and accepted-but-failed verification remain distinct', { timeout: 40000 }, async t => {
  const { start, calls } = setup(t);
  for (const behavior of ['drop-response', 'reject', 'verification-fails']) {
    const b = await start('node', {}, 'wait', { delayMs: 2500 }), c = await start('python', {}, 'wait', { delayMs: 2500 });
    const a = await start('node', { behavior }, 'ignore-effect-error'), state = await done(a);
    assert.equal(state.status, behavior === 'reject' ? 'failed' : 'needsReview', JSON.stringify(state)); assert.equal(calls(a).length, 1);
    assert.equal(state.effects[0].outcome, behavior === 'drop-response' ? 'unknown' : behavior === 'reject' ? 'rejected' : 'accepted');
    const recovered = await reconcileTask(a.directory);
    assert.equal(recovered.effects[0].outcome, behavior === 'reject' ? 'rejected' : 'accepted');
    assert.equal(recovered.status, behavior === 'drop-response' ? 'completed' : behavior === 'reject' ? 'failed' : 'needsReview');
    assert.equal(calls(a).length, 1); assert.equal((await reconcileTask(a.directory)).recovery.sentRequests, 0); assert.equal(calls(a).length, 1);
    successful(b, await done(b)); successful(c, await done(c));
  }
});

test('F3 actual owner crash at every durable send boundary never resends or hides uncertainty', { timeout: 100000 }, async t => {
  const { start, calls } = setup(t);
  const phases = ['after-pending', 'after-prepared', 'after-authorized', 'after-consumed', 'after-send', 'after-receipt', 'before-close'];
  for (const phase of phases) await t.test(phase, async () => {
    const b = await start('node', {}, 'wait', { delayMs: 2500 }), c = await start('python', {}, 'wait', { delayMs: 2500 });
    const a = await start('node', { pauseAt: phase });
    await waitFor(() => readJournal(a.directory, loadPlan(a.directory)).events, events => events.some(e => e.type === 'simulation.paused'));
    const owner = status(a); await assert.rejects(() => reconcileTask(a.directory), e => e.code === 'storeBusy');
    process.kill(owner.supervisorPid);
    await waitFor(() => status(a), s => s.status !== 'running' && s.cleanupStatus === 'verified');
    const sent = phases.indexOf(phase) >= phases.indexOf('after-send') ? 1 : 0;
    assert.equal(calls(a).length, sent);
    const repaired = await reconcileTask(a.directory), outcome = repaired.effects[0].outcome;
    assert.equal(outcome, sent ? 'accepted' : phase === 'after-prepared' ? 'not_sent' : 'unknown', JSON.stringify(repaired));
    assert.equal(repaired.status, !sent && phase !== 'after-prepared' ? 'needsReview' : 'failed');
    assert.equal(repaired.recovery.sentRequests, 0); assert.equal(calls(a).length, sent);
    assert.equal((await reconcileTask(a.directory)).effects[0].outcome, outcome); assert.equal(calls(a).length, sent);
    successful(b, await done(b)); successful(c, await done(c));
  });
});

test('F3 cancellation after transmission preserves unknown until read-only verification', { timeout: 30000 }, async t => {
  const { start, calls } = setup(t);
  const a = await start('node', { behavior: 'drop-response', delayMs: 1800 });
  await waitFor(() => calls(a).length, n => n === 1);
  assert.equal((await cancelTask(a.directory)).cancellation, 'requested');
  const ended = await done(a); assert.equal(ended.status, 'needsReview'); assert.equal(ended.cancelRequested, true); assert.equal(ended.effects[0].outcome, 'unknown');
  for (let check = 0; check < 2; check++) {
    const observed = submissionStatus(a.options.store, a.options.submissionId, a.directory);
    assert.equal(observed.acceptance, 'accepted');
    assert.equal(observed.state.status, 'needsReview');
    assert.equal(observed.state.effects[0].outcome, 'unknown');
    assert.equal(calls(a).length, 1);
  }
  const reconciled = await reconcileTask(a.directory); assert.equal(reconciled.status, 'cancelled'); assert.equal(reconciled.effects[0].outcome, 'accepted'); assert.equal(calls(a).length, 1);
});

test('F3 shared-resource pending and retained exact pins prevent another writer or uninstall', { timeout: 30000 }, async t => {
  const { start, store, calls } = setup(t), scope = 'same-resource';
  const a = await start('node', { behavior: 'drop-response', scope }); await done(a);
  const b = await start('node', { scope }); assert.equal((await done(b)).status, 'failed'); assert.equal(calls(b).length, 0);
  const state = status(a), plan = loadPlan(a.directory), effectKey = state.effects[0].effectKey;
  const pending = store.resolveReference('effect-' + effectKey).reference; assert.equal(pending.kind, 'pending');
  const pin = store.list().find(m => m.id === plan.module); store.setEnabled(pin, false);
  assert.equal((await reconcileTask(a.directory)).effects[0].outcome, 'accepted');
  assert.equal(store.pendingReferenceStatus(pending.ownerId).active, false);
  assert.equal(calls(a).length, 1); assert.throws(() => store.releaseReference(pending.ownerId, pending.referenceDigest), e => e.code === 'effectUnknown');
  store.releaseReference(plan.taskId, plan.referenceDigest); assert.throws(() => store.remove(pin), e => e.code === 'moduleInUse');
  store.setEnabled(pin, true); const c = await start('node', { scope }); successful(c, await done(c)); assert.equal(calls(c).length, 1);
});

test('F3 duplicate CLI submissions keep one durable task, conflicts and old execution bindings fail closed', { timeout: 30000 }, async t => {
  const { prepare, calls } = setup(t), task = prepare();
  const args = ['task', 'submit', ...Object.entries(task.options).flatMap(([key, value]) => ['--' + ({ runDir: 'run-dir', submissionId: 'submission-id' }[key] ?? key), value])];
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); let stdout = '', stderr = '';
    child.stdout.on('data', b => stdout += b); child.stderr.on('data', b => stderr += b); child.once('error', reject); child.once('close', code => resolve({ code, result: JSON.parse(code === 0 ? stdout : stderr) }));
  });
  const results = await Promise.all([run(), run()]); assert.ok(results.some(r => r.code === 0));
  for (const result of results) if (result.code) assert.equal(result.result.code, 'storeBusy');
  successful(task, await done(task)); const again = await submitTask(task.options); assert.equal(again.duplicate, true); assert.equal(calls(task).length, 1);
  const journal = readJournal(task.directory, loadPlan(task.directory)); assert.equal(journal.events.filter(e => e.type === 'task.accepted').length, 1); assert.equal(journal.events.filter(e => e.type === 'attempt.started').length, 1);
  fs.writeFileSync(task.options.input, JSON.stringify({ ...input, text: 'conflict' })); await assert.rejects(submitTask(task.options), e => e.code === 'dependencyConflict');
  const file = path.join(task.directory, 'plan.json'), plan = loadPlan(task.directory), { planDigest, ...body } = plan;
  const changed = { ...body, frameworkDigest: 'b'.repeat(64) }; fs.writeFileSync(file, JSON.stringify({ ...changed, planDigest: digest(changed) }));
  await assert.rejects(() => reconcileTask(task.directory), e => e.code === 'versionMismatch');
  const old = { ...body, schemaVersion: 1, kind: 'xhy-local-task' }; fs.writeFileSync(file, JSON.stringify({ ...old, planDigest: digest(old) }));
  assert.throws(() => loadPlan(task.directory), e => e.code === 'versionMismatch'); fs.writeFileSync(file, JSON.stringify(plan));
  const result = spawnSync(process.execPath, [cli, 'task', 'reconcile', '--run-dir', task.directory], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr); assert.equal(JSON.parse(result.stdout).recovery.sentRequests, 0); assert.equal(calls(task).length, 1);
});

test('F3 stale attempt, reused permit and conflicting consume evidence cannot authorize another send', { timeout: 30000 }, async t => {
  const { start, store, calls } = setup(t);
  const a = await start('node', { behavior: 'drop-response' }); await done(a);
  const plan = loadPlan(a.directory), journal = new Journal(a.directory, plan);
  const coordinator = new EffectCoordinator(journal, store, a.simulation, plan.frameworkDigest, plan.referenceDigest);
  await assert.rejects(coordinator.execute('old-attempt', 'write-2', {}), e => e.code === 'versionMismatch');
  await assert.rejects(coordinator.execute(journal.events.find(e => e.type === 'attempt.started').payload.attemptId, 'write-1', input), e => e.code === 'effectUnknown');
  journal.close(); assert.equal(calls(a).length, 1);
  const key = status(a).effects[0].effectKey, marker = path.join(store.root, 'effect-resources', simulationScopeKey(a.simulation), key + '-consumed.json');
  const original = fs.readFileSync(marker), value = JSON.parse(original), { recordDigest, ...body } = value;
  body.permitId = randomUUID(); fs.writeFileSync(marker, JSON.stringify({ ...body, recordDigest: digest(body) }));
  await assert.rejects(() => reconcileTask(a.directory), e => e.code === 'effectUnknown'); assert.equal(calls(a).length, 1);
  fs.writeFileSync(marker, original); assert.equal((await reconcileTask(a.directory)).effects[0].outcome, 'accepted'); assert.equal(calls(a).length, 1);
  const local = await start('node', {}, 'normal'); await done(local);
  const localPlan = loadPlan(local.directory), localJournal = new Journal(local.directory, localPlan);
  try {
    const oldAttempt = localJournal.events.find(e => e.type === 'attempt.started').payload.attemptId;
    const recoveredOwner = new EffectCoordinator(localJournal, store, local.simulation, localPlan.frameworkDigest, localPlan.referenceDigest);
    await assert.rejects(recoveredOwner.execute(oldAttempt, 'late-write', input), e => e.code === 'versionMismatch');
    assert.equal(calls(local).length, 0);
  } finally { localJournal.close(); }
});

test('F3 simultaneous resource contenders cannot steal a live send gate; unrelated task completes', { timeout: 30000 }, async t => {
  const { start, calls } = setup(t), scope = 'live-contention';
  const a = await start('node', { scope, pauseAt: 'after-consumed' });
  await waitFor(() => readJournal(a.directory, loadPlan(a.directory)).events, events => events.some(e => e.type === 'simulation.paused'));
  const b = await start('node', { scope }), c = await start('python', {}, 'normal');
  const blocked = await done(b); assert.equal(blocked.status, 'failed'); assert.equal(blocked.error.code, 'storeBusy'); assert.equal(calls(b).length, 0);
  successful(c, await done(c));
  process.kill(status(a).supervisorPid); await waitFor(() => status(a), s => s.status !== 'running' && s.cleanupStatus === 'verified');
  const result = await reconcileTask(a.directory); assert.equal(result.effects[0].outcome, 'unknown'); assert.equal(calls(a).length, 0);
});

test('F3 an unacknowledged tail prevents a not_sent conclusion even with an empty fake authority', { timeout: 30000 }, async t => {
  const { start, calls } = setup(t);
  const a = await start('node', { pauseAt: 'after-prepared' });
  await waitFor(() => readJournal(a.directory, loadPlan(a.directory)).events, events => events.some(e => e.type === 'simulation.paused'));
  process.kill(status(a).supervisorPid); await waitFor(() => status(a), s => s.status !== 'running' && s.cleanupStatus === 'verified');
  const fragment = Buffer.from('{"type":"effect.authorized","payload":'); fs.appendFileSync(path.join(a.directory, 'journal/events.jsonl'), fragment);
  const repaired = await reconcileTask(a.directory); assert.equal(repaired.status, 'needsReview'); assert.equal(repaired.effects[0].outcome, 'unknown');
  const event = readJournal(a.directory, loadPlan(a.directory)).events.find(e => e.type === 'tail.quarantined');
  assert.deepEqual(fs.readFileSync(path.join(a.directory, event.payload.evidence)), fragment); assert.equal(calls(a).length, 0);
});

test('F3 unwritable snapshot cache cannot override journal acceptance or task completion', { timeout: 30000 }, async t => {
  const { start } = setup(t), a = await start('node', {}, 'wait', { delayMs: 2000 });
  const cache = path.join(a.directory, 'state.json');
  for (let i = 0; i < 8; i++) {
    try { fs.rmSync(cache, { force: true }); fs.mkdirSync(cache); break; } catch (e) { if (e.code !== 'EEXIST' || i === 7) throw e; }
  }
  const state = await done(a); successful(a, state); assert.equal(fs.statSync(cache).isDirectory(), true);
  const duplicate = await submitTask(a.options); assert.equal(duplicate.acceptance, 'accepted'); assert.equal(duplicate.taskId, state.taskId); assert.equal(duplicate.duplicate, true);
  successful(a, await reconcileTask(a.directory));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { root } from './helpers.mjs';
import { fixture, waitFor, done, status, successful, input } from './fault-fixture.mjs';
import { startSimulation, stopSimulation, simulationStatus, requestSimulation } from '../dist/packages/testkit/fake-transport.js';
import { reconcileTask } from '../dist/packages/supervisor/reconcile.js';
import { loadPlan } from '../dist/packages/supervisor/tasks.js';
import { readJournal } from '../dist/packages/persistence/journal.js';
import { processIdentity } from '../dist/packages/windows-process/index.js';

test('F3b independent authority lifecycle, Node/Python IPC and bounded read-only verification', { timeout: 40000 }, async t => {
  const f = await fixture(t), first = simulationStatus(f.service.directory);
  assert.notEqual(first.pid, process.pid); assert.equal(first.status, 'running'); assert.equal((await startSimulation(f.service.directory)).instanceId, first.instanceId);
  for (const language of ['node', 'python']) {
    const a = await f.start(language); successful(a, await done(a)); assert.equal(f.calls(a).length, 1);
    assert.equal(f.store.pendingReferenceStatus('effect-' + status(a).effects[0].effectKey).active, false);
    const verified = await reconcileTask(a.directory); assert.equal(verified.recovery.sentRequests, 0); assert.equal(f.calls(a).length, 1);
  }
  const cli = path.join(root, 'dist/apps/cli/main.js'), queried = spawnSync(process.execPath, [cli, 'simulation', 'status', '--directory', f.service.directory], { encoding: 'utf8', windowsHide: true });
  assert.equal(queried.status, 0, queried.stderr); assert.equal(JSON.parse(queried.stdout).instanceId, first.instanceId); assert.equal(queried.stdout.includes('token'), false);
  assert.equal((await stopSimulation(f.service.directory)).status, 'stopped');
  const next = await startSimulation(f.service.directory); assert.notEqual(next.instanceId, first.instanceId); assert.equal(next.serviceId, first.serviceId);
});

test('F3b service exits before or after durable write; restart verifies without another send', { timeout: 50000 }, async t => {
  const f = await fixture(t);
  for (const fault of ['exit-before-write', 'exit-after-write']) await t.test(fault, async () => {
    if (simulationStatus(f.service.directory).status !== 'running') await startSimulation(f.service.directory);
    const b = await f.start('node', {}, 'wait', { delayMs: 3500 }), c = await f.start('python', {}, 'wait', { delayMs: 3500 });
    const before = simulationStatus(f.service.directory), a = await f.start('node', { processFault: fault });
    const ended = await done(a); assert.equal(ended.status, 'needsReview'); assert.equal(ended.effects[0].outcome, 'unknown');
    assert.equal(processIdentity(before.pid, before.ticks).state, 'exited');
    const calls = fault === 'exit-after-write' ? 1 : 0; assert.equal(f.calls(a).length, calls);
    const unavailable = await reconcileTask(a.directory); assert.equal(unavailable.status, 'needsReview'); assert.equal(unavailable.effects[0].outcome, 'unknown');
    assert.equal(f.store.pendingReferenceStatus('effect-' + unavailable.effects[0].effectKey).active, true);
    const restarted = await startSimulation(f.service.directory); assert.notEqual(restarted.instanceId, before.instanceId);
    const repaired = await reconcileTask(a.directory); assert.equal(repaired.effects[0].outcome, calls ? 'accepted' : 'unknown');
    assert.equal(repaired.status, calls ? 'failed' : 'needsReview'); assert.equal(repaired.recovery.sentRequests, 0); assert.equal(f.calls(a).length, calls);
    assert.equal(f.store.pendingReferenceStatus('effect-' + repaired.effects[0].effectKey).active, !calls);
    successful(b, await done(b)); successful(c, await done(c));
    t.diagnostic(JSON.stringify({ fault, taskId: ended.taskId, servicePid: before.pid, serviceInstance: before.instanceId,
      frameworkDigest: loadPlan(a.directory).frameworkDigest, packageDigest: loadPlan(a.directory).packageDigest, callsBeforeRecovery: calls,
      callsAfterRecovery: f.calls(a).length, outcome: repaired.effects[0].outcome, cleanup: repaired.cleanupStatus, status: repaired.status }));
  });
});

test('F3b worker is killed after independent authority committed; verification preserves failed execution', { timeout: 35000 }, async t => {
  const f = await fixture(t), a = await f.start('node', { processFault: 'hold-after-write' });
  await waitFor(() => f.calls(a).length, n => n === 1); const before = status(a), service = simulationStatus(f.service.directory);
  process.kill(before.process.pid); const ended = await done(a);
  assert.equal(ended.status, 'needsReview'); assert.equal(processIdentity(service.pid, service.ticks).state, 'alive');
  const repaired = await reconcileTask(a.directory); assert.equal(repaired.effects[0].outcome, 'accepted'); assert.equal(repaired.status, 'failed'); assert.equal(f.calls(a).length, 1);
});

test('F3b actual service hard kill after commit leaves unknown, survives restart and never changes old task binding', { timeout: 35000 }, async t => {
  const f = await fixture(t), a = await f.start('python', { processFault: 'hold-after-write' });
  await waitFor(() => f.calls(a).length, n => n === 1); const before = simulationStatus(f.service.directory), plan = loadPlan(a.directory);
  process.kill(before.pid); assert.equal((await done(a)).status, 'needsReview');
  await startSimulation(f.service.directory); const repaired = await reconcileTask(a.directory);
  assert.equal(repaired.effects[0].outcome, 'accepted'); assert.equal(repaired.status, 'failed'); assert.equal(f.calls(a).length, 1);
  assert.equal(loadPlan(a.directory).planDigest, plan.planDigest); assert.equal(readJournal(a.directory, plan).events.filter(e => e.type === 'attempt.started').length, 1);
});

test('F3b authority binding changes reject verification and cannot release a pending version', { timeout: 35000 }, async t => {
  const f = await fixture(t), a = await f.start('node', { behavior: 'drop-response' }); await done(a);
  const endpointFile = path.join(f.service.directory, 'endpoint.json'), original = fs.readFileSync(endpointFile), endpoint = JSON.parse(original);
  fs.writeFileSync(endpointFile, JSON.stringify({ ...endpoint, frameworkDigest: 'f'.repeat(64) }));
  await assert.rejects(() => requestSimulation(f.service.directory, 'ping'), e => e.code === 'versionMismatch');
  const unresolved = await reconcileTask(a.directory); assert.equal(unresolved.status, 'needsReview'); assert.equal(unresolved.effects[0].outcome, 'unknown');
  assert.equal(f.store.pendingReferenceStatus('effect-' + unresolved.effects[0].effectKey).active, true); assert.equal(f.calls(a).length, 1);
  fs.writeFileSync(endpointFile, original); assert.equal((await reconcileTask(a.directory)).effects[0].outcome, 'accepted'); assert.equal(f.calls(a).length, 1);
});

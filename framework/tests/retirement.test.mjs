import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixture, waitFor, done, status, successful } from './fault-fixture.mjs';
import { reconcileTask } from '../dist/packages/supervisor/reconcile.js';
import { loadPlan } from '../dist/packages/supervisor/tasks.js';
import { Journal, readJournal } from '../dist/packages/persistence/journal.js';
import { EffectCoordinator, simulationScopeKey } from '../dist/packages/persistence/effects.js';
import { digest } from '../dist/packages/protocol/json.js';
import { processIdentity } from '../dist/packages/windows-process/index.js';

test('F3b verified terminal writes retire only their pending pin; task pin and immutable proof remain', { timeout: 35000 }, async t => {
  const f = await fixture(t, { processService: false }), a = await f.start(); const ended = await done(a); successful(a, ended);
  const plan = loadPlan(a.directory), owner = 'effect-' + ended.effects[0].effectKey, released = f.store.pendingReferenceStatus(owner);
  assert.equal(released.active, false); assert.equal(released.retirement.taskId, ended.taskId); assert.equal(ended.effectReferences.length, 1);
  assert.equal(f.store.resolveReference(ended.taskId).reference.referenceDigest, plan.referenceDigest);
  const pin = f.store.list().find(m => m.id === plan.module); assert.throws(() => f.store.remove(pin), e => e.code === 'moduleInUse');
  await reconcileTask(a.directory); assert.equal(f.store.pendingReferenceStatus(owner).retirement.recordDigest, released.retirement.recordDigest); assert.equal(f.calls(a).length, 1);
  const proofFile = path.join(f.store.root, 'reference-retirements', released.referenceDigest + '.json'), proofBytes = fs.readFileSync(proofFile);
  const { recordDigest: oldHash, ...proofBody } = JSON.parse(proofBytes); proofBody.receiptDigest = 'f'.repeat(64);
  fs.writeFileSync(proofFile, JSON.stringify({ ...proofBody, recordDigest: digest(proofBody) }));
  await assert.rejects(() => reconcileTask(a.directory), e => e.code === 'storeCorrupt'); fs.writeFileSync(proofFile, proofBytes);
  assert.throws(() => f.store.releaseReference(owner, released.referenceDigest), e => e.code === 'effectUnknown');
  f.store.releaseReference(plan.taskId, plan.referenceDigest); assert.equal(f.store.remove(pin).status, 'removed');
  assert.equal(f.store.remove(pin).status, 'already-removed');
  assert.equal(f.store.pendingReferenceStatus(owner).active, false); assert.equal(status(a).status, 'completed');
});

test('F3b unknown or failed verification cannot retire a pending pin through caller-supplied proof', { timeout: 35000 }, async t => {
  const f = await fixture(t, { processService: false });
  for (const behavior of ['drop-response', 'verification-fails']) {
    const a = await f.start('node', { behavior }); const ended = await done(a), plan = loadPlan(a.directory), effectKey = ended.effects[0].effectKey;
    const pin = f.store.pendingReferenceStatus('effect-' + effectKey); assert.equal(pin.active, true);
    const journal = new Journal(a.directory, plan);
    try {
      const invented = journal.append('reference.release.prepared', { ownerId: pin.ownerId, referenceDigest: pin.referenceDigest, effectKey, closedEventHash: 'f'.repeat(64) });
      assert.throws(() => f.store.retirePending({ runDir: a.directory, ...plan, effectKey, referenceDigest: pin.referenceDigest, preparedHash: invented.eventHash }), e => e.code === 'effectUnknown');
    } finally { journal.close(); }
    assert.equal(f.store.pendingReferenceStatus(pin.ownerId).active, true); assert.equal(f.calls(a).length, 1);
  }
});

test('F3b crashes on either side of the registry retirement commit recover idempotently', { timeout: 45000 }, async t => {
  const f = await fixture(t, { processService: false });
  for (const phase of ['after-retirement-prepared', 'after-retirement-commit']) await t.test(phase, async () => {
    const a = await f.start('node', { pauseAt: phase }), plan = loadPlan(a.directory);
    await waitFor(() => readJournal(a.directory, plan).events, events => events.some(e => e.type === 'simulation.paused' && e.payload.phase === phase));
    const before = status(a), owner = 'effect-' + before.effects[0].effectKey;
    assert.equal(before.cleanupStatus, 'verified'); assert.equal(f.store.pendingReferenceStatus(owner).active, phase === 'after-retirement-prepared');
    process.kill(before.supervisorPid); await waitFor(() => processIdentity(before.supervisorPid, before.supervisorTicks), p => p.state === 'exited');
    const recovered = await reconcileTask(a.directory); successful(a, recovered); assert.equal(recovered.effectReferences.length, 1);
    const proof = f.store.pendingReferenceStatus(owner); assert.equal(proof.active, false); assert.equal(f.calls(a).length, 1);
    assert.equal((await reconcileTask(a.directory)).effectReferences.length, 1); assert.equal(f.store.pendingReferenceStatus(owner).retirement.recordDigest, proof.retirement.recordDigest);
    t.diagnostic(JSON.stringify({ phase, taskId: plan.taskId, planDigest: plan.planDigest, cleanup: recovered.cleanupStatus, activePendingReference: false, calls: f.calls(a).length, proofDigest: proof.retirement.recordDigest }));
  });
});

test('F3b durable retirement proof with failed catalog write retains the pin until explicit repair', { timeout: 35000 }, async t => {
  const f = await fixture(t, { processService: false }), a = await f.start('node', { pauseAt: 'after-retirement-prepared' }), plan = loadPlan(a.directory);
  await waitFor(() => readJournal(a.directory, plan).events, events => events.some(e => e.type === 'simulation.paused'));
  const before = status(a); process.kill(before.supervisorPid); await waitFor(() => processIdentity(before.supervisorPid, before.supervisorTicks), p => p.state === 'exited');
  const journal = new Journal(a.directory, plan, true), coordinator = new EffectCoordinator(journal, f.store, a.simulation, plan.frameworkDigest, plan.referenceDigest);
  const original = fs.renameSync; let failed = false;
  try {
    fs.renameSync = (source, target) => { if (path.resolve(target) === path.join(f.store.root, 'catalog.json')) { failed = true; const error = Error('synthetic catalog write EIO'); error.code = 'EIO'; throw error; } return original(source, target); };
    await assert.rejects(() => coordinator.retireResolved(true), { code: 'EIO' });
  } finally { fs.renameSync = original; journal.close(); }
  assert.equal(failed, true);
  const owner = 'effect-' + before.effects[0].effectKey, pending = f.store.pendingReferenceStatus(owner);
  assert.equal(pending.active, true); assert.ok(pending.retirement); assert.equal(f.calls(a).length, 1);
  assert.equal((await reconcileTask(a.directory)).effectReferences.length, 1); assert.equal(f.store.pendingReferenceStatus(owner).active, false); assert.equal(f.calls(a).length, 1);
});

test('F3b altered resource resolution proof blocks retirement even when a closed event exists', { timeout: 35000 }, async t => {
  const f = await fixture(t, { processService: false }), a = await f.start('node', { pauseAt: 'after-retirement-prepared' }), plan = loadPlan(a.directory);
  await waitFor(() => readJournal(a.directory, plan).events, events => events.some(e => e.type === 'simulation.paused'));
  const before = status(a); process.kill(before.supervisorPid); await waitFor(() => processIdentity(before.supervisorPid, before.supervisorTicks), p => p.state === 'exited');
  const key = before.effects[0].effectKey, file = path.join(f.store.root, 'effect-resources', simulationScopeKey(a.simulation), key + '-resolved.json');
  const original = fs.readFileSync(file), value = JSON.parse(original), { recordDigest, ...body } = value; body.requestDigest = 'f'.repeat(64);
  fs.writeFileSync(file, JSON.stringify({ ...body, recordDigest: digest(body) }));
  await assert.rejects(() => reconcileTask(a.directory), e => e.code === 'effectUnknown'); assert.equal(f.store.pendingReferenceStatus('effect-' + key).active, true);
  fs.writeFileSync(file, original); await reconcileTask(a.directory); assert.equal(f.store.pendingReferenceStatus('effect-' + key).active, false); assert.equal(f.calls(a).length, 1);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { root } from './helpers.mjs';
import { fixture, waitFor, done, status, successful } from './fault-fixture.mjs';
import { reconcileTask } from '../dist/packages/supervisor/reconcile.js';
import { loadPlan } from '../dist/packages/supervisor/tasks.js';
import { readJournal } from '../dist/packages/persistence/journal.js';
import { simulationStatus, startSimulation } from '../dist/packages/testkit/fake-transport.js';
import { publicError } from '../dist/packages/protocol/errors.js';

function acl(f, action) {
  const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    path.join(root, 'tests/storage-permissions.ps1'), '-TestRoot', f.cwd, '-Action', action], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
  assert.equal(result.status, 0, result.stderr || String(result.error)); return result.stdout.trim();
}
function deniedWrite(file) {
  let error; try { const fd = fs.openSync(file, 'a'); fs.closeSync(fd); } catch (value) { error = value; }
  assert.ok(error && ['EACCES', 'EPERM'].includes(error.code), 'real OS write permission must deny the probe');
  assert.equal(publicError(error).code, 'storageUnavailable'); assert.equal(publicError(error).message.includes(file), false);
  return error.code;
}
function restored(f) {
  acl(f, 'restore'); const probe = path.join(f.shared, 'permission-restored.txt'); fs.writeFileSync(probe, 'restored');
  assert.equal(fs.readFileSync(probe, 'utf8'), 'restored');
}

test('F3b real shared-directory write denial fails both resident tasks, leaves an independent task valid, and restores ACLs', { timeout: 60000 }, async t => {
  const f = await fixture(t, { processService: false }), independent = await fixture(t, { processService: false });
  let changed = false; f.setRestore(() => { if (changed) restored(f); });
  const a = await f.start('node', {}, 'wait', { delayMs: 10000 }), b = await f.start('python', {}, 'wait', { delayMs: 10000 });
  await waitFor(() => [status(a), status(b)], values => values.every(s => s.progressCount === 1));
  const c = await independent.start('python', {}, 'normal');
  changed = true; const denial = acl(f, 'deny');
  const codes = [a, b].map(task => deniedWrite(path.join(task.directory, 'journal/events.jsonl')));
  const ended = await Promise.all([done(a), done(b)]); successful(c, await done(c));
  for (const state of ended) {
    assert.notEqual(state.status, 'completed'); assert.equal(state.cleanupStatus, 'unknown');
    assert.equal(state.storageStatus, 'unavailable'); assert.equal(state.error.code, 'storageUnavailable'); assert.equal(state.output, null);
  }
  restored(f); changed = false;
  for (const task of [a, b]) {
    const repaired = await reconcileTask(task.directory); assert.equal(repaired.status, 'needsReview'); assert.equal(repaired.cleanupStatus, 'unknown');
    assert.equal(repaired.recovery.sentRequests, 0); assert.equal(readJournal(task.directory, loadPlan(task.directory)).events.filter(e => e.type === 'attempt.started').length, 1);
  }
  t.diagnostic(JSON.stringify({ fault: 'actual-Windows-ACL-write-denial', denial, writeErrors: codes, tasks: ended.map(s => ({ taskId: s.taskId, status: s.status, cleanup: s.cleanupStatus, storage: s.storageStatus })),
    unaffectedTask: status(c).taskId, unaffectedArtifactSha256: status(c).artifacts[0].sha256, permissionsRestored: true }));
});

test('F3b shared storage fails after independent authority commits; missing cleanup proof keeps pending and version pins', { timeout: 60000 }, async t => {
  const f = await fixture(t), a = await f.start('node', { processFault: 'hold-after-write' });
  let changed = false; f.setRestore(() => { if (changed) restored(f); });
  await waitFor(() => f.calls(a).length, n => n === 1);
  const authority = simulationStatus(f.service.directory); changed = true; const denial = acl(f, 'deny');
  const writeError = deniedWrite(path.join(a.directory, 'journal/events.jsonl')); process.kill(authority.pid);
  const ended = await done(a); assert.equal(ended.status, 'needsReview'); assert.equal(ended.cleanupStatus, 'unknown');
  assert.equal(ended.storageStatus, 'unavailable'); assert.equal(f.calls(a).length, 1);
  restored(f); changed = false; await startSimulation(f.service.directory);
  const repaired = await reconcileTask(a.directory), owner = 'effect-' + repaired.effects[0].effectKey;
  assert.equal(repaired.status, 'needsReview'); assert.equal(repaired.effects[0].outcome, 'accepted'); assert.equal(repaired.effects[0].verification, 'passed');
  assert.equal(repaired.cleanupStatus, 'unknown'); assert.equal(repaired.recovery.sentRequests, 0); assert.equal(repaired.effectReferences.length, 0);
  assert.equal(f.store.pendingReferenceStatus(owner).active, true); assert.equal(f.calls(a).length, 1);
  assert.equal(f.store.resolveReference(repaired.taskId).reference.referenceDigest, loadPlan(a.directory).referenceDigest);
  await reconcileTask(a.directory); assert.equal(f.calls(a).length, 1); assert.equal(f.store.pendingReferenceStatus(owner).active, true);
  t.diagnostic(JSON.stringify({ fault: 'actual-Windows-ACL-after-authority-commit', denial, writeError, taskId: repaired.taskId,
    before: ended.effects[0].outcome, after: repaired.effects[0].outcome, calls: 1, cleanup: repaired.cleanupStatus, pendingActive: true, permissionsRestored: true }));
});

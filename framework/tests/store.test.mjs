import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { ModuleStore } from '../dist/packages/registry/store.js';
import { withStoreLock, waitForStore } from '../dist/packages/registry/storage.js';
import { FrameworkError } from '../dist/packages/protocol/errors.js';
import { createPlatformHost } from '../dist/packages/composition/host.js';
import { temporary, moduleAt, mutate, root, profile, selection } from './helpers.mjs';

function fixture(t) {
  const directory = temporary(t), source = moduleAt(directory, 'source'), store = new ModuleStore(path.join(directory, 'store'));
  store.initialize(); return { directory, source, store };
}
const pin = record => ({ id: record.id, version: record.version, recordDigest: record.recordDigest });
const packageFile = (store, record, file) => path.join(store.root, 'packages', record.recordDigest, 'package', file);
const exec = promisify(execFile);
test('workflow registry wait acquires released locks but never repeats an entered mutation', async t => {
  const { store } = fixture(t), lock = path.join(store.root, '.lock'); fs.mkdirSync(lock);
  const timer = setTimeout(() => fs.rmdirSync(lock), 120); t.after(() => clearTimeout(timer));
  let calls = 0;
  assert.equal(await waitForStore(() => withStoreLock(store.root, () => ++calls)), 1); assert.equal(calls, 1);
  await assert.rejects(() => waitForStore(() => withStoreLock(store.root, () => { calls++; throw new FrameworkError('storeBusy', 'inside an entered callback'); })), e => e.code === 'storeBusy');
  assert.equal(calls, 2); assert.equal(fs.existsSync(lock), false);
  await assert.rejects(() => waitForStore(() => withStoreLock(store.root, () => { calls++; return withStoreLock(store.root, () => ++calls); })), e => e.code === 'storeBusy');
  assert.equal(calls, 3); assert.equal(fs.existsSync(lock), false);
});

test('registry wait can be cancelled or expire without touching the current lock', async t => {
  const { store } = fixture(t);
  const lock = path.join(store.root, '.lock');
  fs.mkdirSync(lock);
  const controller = new AbortController();
  const pending = waitForStore(() => withStoreLock(store.root, () => assert.fail('lock acquired')), { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await assert.rejects(() => waitForStore(() => withStoreLock(store.root, () => assert.fail('lock acquired')), { timeoutMs: 80 }), { code: 'storeBusy' });
  assert.ok(fs.existsSync(lock));
});
function child(t, mode, store, source) {
  const process = spawn(globalThis.process.execPath, [path.join(root, 'tests/registry-child.mjs'), mode, store.root, source], {
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { ...globalThis.process.env, NODE_OPTIONS: '', NODE_PATH: '' },
  });
  t.after(() => { if (process.exitCode === null && process.signalCode === null) process.kill(); });
  let stdout = '', stderr = '';
  process.stdout.on('data', chunk => { stdout += chunk; }); process.stderr.on('data', chunk => { stderr += chunk; });
  const done = new Promise((resolve, reject) => {
    process.once('error', reject);
    process.once('close', code => resolve({ code, stdout, stderr }));
  });
  return { process, done };
}

test('initialization refuses existing directories; installation is complete, immutable and never imports business code', t => {
  const { source, store } = fixture(t);
  assert.throws(() => store.initialize(), { code: 'inputInvalid' });
  fs.writeFileSync(path.join(source, 'src/worker.mjs'), 'throw new Error("business entry must not be imported during install");');
  const record = store.install(source), revision = store.status().revision;
  assert.equal(record.status, 'installed'); assert.equal(record.runtime.version, process.versions.node);
  assert.equal(store.list()[0].status, 'available'); assert.equal(store.resolve(pin(record)).packageDigest, record.packageDigest);
  assert.equal(store.install(source).status, 'already-installed'); assert.equal(store.status().revision, revision);
  fs.appendFileSync(path.join(source, 'src/worker.mjs'), '\n// changed');
  assert.throws(() => store.install(source), { code: 'dependencyConflict' });
  assert.equal(store.resolve(pin(record)).packageDigest, record.packageDigest);
});

test('missing, wrong-kind and incompatible interpreters fail before publication', t => {
  const { directory, source, store } = fixture(t);
  assert.throws(() => store.install(source, { executable: path.join(directory, 'missing.exe') }), { code: 'dependencyUnavailable' });
  mutate(source, m => { m.runtime.version = '^99.0.0'; });
  assert.throws(() => store.install(source), { code: 'dependencyUnavailable' });
  mutate(source, m => { m.runtime.kind = 'python'; delete m.runtime.version; });
  assert.throws(() => store.install(source), { code: 'inputInvalid' });
  assert.throws(() => store.install(source, { executable: process.execPath }), { code: 'dependencyUnavailable' });
  assert.deepEqual(store.list(), []); assert.equal(store.status().revision, 0); assert.equal(store.status().lock.locked, false);
});

test('wrong expected package digest and overlapping source/store directories never publish a version', t => {
  const { source, store, directory } = fixture(t);
  assert.throws(() => store.install(source, { packageDigest: '0'.repeat(64) }), { code: 'versionMismatch' });
  assert.throws(() => store.install(directory), { code: 'inputInvalid' });
  assert.throws(() => store.install(store.root), { code: 'inputInvalid' });
  assert.deepEqual(store.list(), []);
});

test('new installs and disable only affect new plans; original task pins remain unchanged', t => {
  const { directory, source, store } = fixture(t), one = store.install(source);
  const reference = store.pinProfile(profile(), 'task-1', 'task');
  const identical = store.pinProfile(profile(), 'task-1', 'task'); assert.equal(identical.referenceDigest, reference.referenceDigest);
  const twoSource = moduleAt(directory, 'v2', m => { m.version = '2.0.0'; }), two = store.install(twoSource);
  store.setEnabled(pin(one), false);
  assert.equal(store.install(source).enabled, false);
  assert.throws(() => store.resolve(pin(one)), { code: 'dependencyUnavailable' });
  assert.throws(() => store.pinProfile(profile(), 'new-task', 'task'), { code: 'dependencyUnavailable' });
  const old = store.resolveReference('task-1'); assert.equal(old.reference.referenceDigest, reference.referenceDigest);
  assert.equal(old.installations[0].version, '1.0.0');
  const newProfile = profile([{ ...selection(), version: '2.0.0' }]);
  assert.throws(() => store.pinProfile(newProfile, 'task-1', 'task'), { code: 'dependencyConflict' });
  assert.equal(store.pinProfile(newProfile, 'task-2', 'task').pins[0].recordDigest, two.recordDigest);
  assert.throws(() => store.remove(pin(one)), { code: 'moduleInUse' });
});

test('explicit release requires exact reference; removal quarantines bytes and keeps version tombstones', t => {
  const { source, store } = fixture(t), record = store.install(source), reference = store.pinProfile(profile(), 'task-1', 'task');
  assert.throws(() => store.releaseReference('task-1', '0'.repeat(64)), { code: 'versionMismatch' });
  assert.throws(() => store.remove({ ...pin(record), recordDigest: '0'.repeat(64) }), { code: 'versionMismatch' });
  store.releaseReference('task-1', reference.referenceDigest);
  assert.throws(() => store.resolveReference('task-1'), { code: 'referenceReleased' });
  const removed = store.remove(pin(record));
  assert.equal(removed.status, 'removed'); assert.equal(store.list()[0].status, 'removed');
  assert.ok(fs.existsSync(path.join(store.root, removed.quarantine, 'package/module.json')));
  assert.equal(fs.existsSync(packageFile(store, record, 'module.json')), false);
  assert.equal(store.remove(pin(record)).status, 'already-removed');
  assert.equal(store.install(source).recordDigest, record.recordDigest);
  assert.throws(() => store.pinProfile(profile(), 'task-1', 'task'), { code: 'referenceReleased' });
  store.remove(pin(record)); fs.appendFileSync(path.join(source, 'src/worker.mjs'), '\n// different bytes');
  assert.throws(() => store.install(source), { code: 'dependencyConflict' });
});

test('pending references cannot be released or bypassed by disable/uninstall', t => {
  const { source, store } = fixture(t), record = store.install(source), reference = store.pinProfile(profile(), 'pending-1', 'pending');
  assert.throws(() => store.releaseReference('pending-1', reference.referenceDigest), { code: 'effectUnknown' });
  store.setEnabled(pin(record), false);
  assert.throws(() => store.remove(pin(record)), { code: 'moduleInUse' });
  assert.equal(store.resolveReference('pending-1').installations[0].recordDigest, record.recordDigest);
});

test('a corrupt package is unavailable without hiding a different healthy module', t => {
  const { directory, source, store } = fixture(t), bad = store.install(source);
  const goodSource = moduleAt(directory, 'good', m => { m.id = 'example.good'; m.provides[0].interface = 'example.good/v1'; });
  const good = store.install(goodSource);
  fs.appendFileSync(packageFile(store, bad, 'src/worker.mjs'), '\n// corrupted');
  const rows = store.list(); assert.equal(rows.find(row => row.id === bad.id).status, 'unavailable');
  assert.equal(rows.find(row => row.id === good.id).status, 'available');
  assert.equal(store.explain(profile([selection('example.good')])).modules[0].id, 'example.good');
  assert.throws(() => store.resolve(pin(bad)), { code: 'versionMismatch' });
});

test('targeted list and final Profile selections skip unrelated installed packages', { timeout: 45000 }, t => {
  const { directory, source, store } = fixture(t);
  const chosen = store.install(source);
  const others = Array.from({ length: 10 }, (_, i) => store.install(moduleAt(directory, 'other-' + i, manifest => { manifest.id = 'example.other-' + i; })));
  const otherRoots = new Set(others.map(module => path.dirname(packageFile(store, module, 'module.json'))));
  const original = fs.readdirSync;
  const visited = [];
  fs.readdirSync = (file, ...args) => {
    if (typeof file === 'string' && otherRoots.has(file)) visited.push(file);
    return original(file, ...args);
  };
  try {
    assert.deepEqual(store.list({ id: 'example.missing', version: '1.0.0' }), []);
    assert.equal(store.list({ id: chosen.id, version: chosen.version })[0].packageDigest, chosen.packageDigest);
    const profileLayers = [{ source: 'bundle:synthetic', profile: profile([selection(others[0].id), selection()]) }];
    const config = { ...profile([selection()]), bundles: ['synthetic'] };
    const override = profile([{ ...selection(others[0].id), enabled: false }]);
    const prepared = store.prepareProfile(config, profileLayers, override);
    const expected = prepared.plan.digest;
    assert.deepEqual(prepared.plan.modules.map(module => module.id), [chosen.id]);
    assert.equal(store.pinProfile(profile(), 'unrelated-reference', 'task').pins[0].recordDigest, chosen.recordDigest);
    assert.equal(prepared.pin('selected-reference', 'task').plan.digest, expected);
    store.setEnabled(pin(chosen), false);
    assert.throws(() => prepared.pin('disabled-reference', 'task'), { code: 'dependencyUnavailable' });
    assert.equal(store.resolveReference('selected-reference').installations[0].recordDigest, chosen.recordDigest);
    assert.deepEqual(visited, []);
    assert.equal(store.list().length, 11);
    assert.equal(new Set(visited).size, 10);
  } finally { fs.readdirSync = original; }
});

test('corrupt reference metadata blocks deletion conservatively and is never silently dropped', t => {
  const { source, store } = fixture(t), record = store.install(source), reference = store.pinProfile(profile(), 'task-1', 'task');
  fs.writeFileSync(path.join(store.root, 'references', reference.referenceDigest + '.json'), '{}');
  assert.throws(() => store.remove(pin(record)), { code: 'storeCorrupt' });
  assert.throws(() => store.releaseReference('task-1', reference.referenceDigest), { code: 'storeCorrupt' });
  assert.equal(store.list()[0].status, 'available');
});

test('corrupt shared catalog fails closed instead of recreating an empty registry', t => {
  const { source, store } = fixture(t); store.install(source);
  const file = path.join(store.root, 'catalog.json'); fs.writeFileSync(file, '{}');
  assert.throws(() => store.list(), { code: 'storeCorrupt' });
  assert.throws(() => store.install(source), { code: 'storeCorrupt' });
  assert.equal(fs.readFileSync(file, 'utf8'), '{}');
});

test('path traversal, store symlinks and junctions cannot redirect writes outside the store', t => {
  const { directory, source, store } = fixture(t);
  assert.throws(() => store.resolve({ id: '../escape', version: '1.0.0', recordDigest: '0'.repeat(64) }), { code: 'inputInvalid' });
  const linked = path.join(directory, 'linked'); fs.symlinkSync(store.root, linked, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => new ModuleStore(linked), { code: 'storeCorrupt' });
  fs.rmdirSync(path.join(store.root, '.staging'));
  const outside = path.join(directory, 'outside'); fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(store.root, '.staging'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => store.install(source), { code: 'storeCorrupt' });
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('interpreter drift invalidates old pins rather than silently binding the current Node', async t => {
  const { directory, source, store } = fixture(t), binary = path.join(directory, path.basename(process.execPath));
  fs.copyFileSync(process.execPath, binary);
  const record = store.install(source, { executable: binary });
  store.pinProfile(profile(), 'task-runtime', 'task');
  // Windows may briefly retain the executable image after the synchronous version probe exits.
  // Wait only for this fresh test copy; do not weaken runtime hash verification or skip the mutation.
  const deadline = Date.now() + 3000;
  for (;;) {
    try { fs.appendFileSync(binary, 'changed'); break; }
    catch (error) {
      if (!['EBUSY', 'EPERM'].includes(error.code) || Date.now() >= deadline) throw error;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  assert.equal(store.list()[0].status, 'unavailable');
  assert.throws(() => store.resolveReference('task-runtime'), { code: 'versionMismatch' });
  assert.throws(() => store.remove(pin(record)), { code: 'moduleInUse' });
});

for (const mode of ['before-commit', 'after-commit']) test('real installer process interruption ' + mode + ' preserves atomic visibility', { timeout: 15_000 }, async t => {
  const { source, store } = fixture(t), interrupted = await child(t, mode, store, source).done;
  assert.equal(interrupted.code, mode === 'before-commit' ? 41 : 42, interrupted.stderr);
  assert.equal(store.list().length, mode === 'before-commit' ? 0 : 1);
  const lock = store.status().lock; assert.equal(lock.process, 'dead');
  assert.throws(() => store.install(source), { code: 'storeBusy' });
  assert.throws(() => store.recoverLock('wrong'), { code: 'storeBusy' });
  store.recoverLock(lock.token);
  assert.ok(fs.existsSync(path.join(store.root, '.abandoned-lock-' + lock.token)));
  const installed = store.install(source);
  assert.equal(installed.status, mode === 'before-commit' ? 'installed' : 'already-installed');
  assert.equal(store.list().length, 1); assert.equal(store.status().lock.locked, false);
});

test('live process lock blocks writers and recovery; another process can still read committed entries', { timeout: 15_000 }, async t => {
  const { source, store } = fixture(t); store.install(source);
  const holder = child(t, 'hold', store, source);
  await Promise.race([once(holder.process.stdout, 'data'), holder.done.then(result => { throw Error('holder exited: ' + result.stderr); })]);
  const lock = store.status().lock; assert.equal(lock.process, 'alive');
  assert.equal(store.list()[0].status, 'available');
  assert.throws(() => store.install(source), { code: 'storeBusy' });
  assert.throws(() => store.recoverLock(lock.token), { code: 'storeBusy' });
  holder.process.kill(); await holder.done;
  store.recoverLock(lock.token); assert.equal(store.status().lock.locked, false);
});

test('two real concurrent installers never publish duplicate or partial versions', { timeout: 15_000 }, async t => {
  const { source, store } = fixture(t);
  const results = await Promise.all([child(t, 'install', store, source).done, child(t, 'install', store, source).done]);
  const statuses = results.map(result => { assert.ok([0, 1].includes(result.code), result.stderr); const value = JSON.parse(result.stdout); return value.status ?? value.code; });
  assert.ok(statuses.includes('installed')); assert.ok(statuses.every(status => ['installed', 'already-installed', 'storeBusy'].includes(status)));
  assert.equal(store.list().length, 1); assert.equal(store.list()[0].status, 'available');
});

test('CLI handles concurrent store initialization, install and enable using the same verified repository', { timeout: 30000 }, async t => {
  const directory = temporary(t), source = moduleAt(directory, 'source'), store = path.join(directory, 'new-store');
  const cli = async (...args) => JSON.parse((await exec(process.execPath, [path.join(root, 'dist/apps/cli/main.js'), ...args, '--store', store],
    { windowsHide: true, encoding: 'utf8' })).stdout);
  const [first, second] = await Promise.all([cli('store', 'init', '--if-missing', 'true'), cli('store', 'init', '--if-missing', 'true')]);
  assert.equal(first.storeId, second.storeId);
  const receipts = await Promise.all(Array.from({ length: 4 }, () => cli('module', 'install', '--directory', source)));
  assert.equal(receipts.filter(result => result.status === 'installed').length, 1);
  assert.ok(receipts.every(result => result.recordDigest === receipts[0].recordDigest && result.enabled));
  const selected = ['--id', receipts[0].id, '--version', receipts[0].version];
  const exact = [...selected, '--digest', receipts[0].recordDigest];
  await cli('module', 'disable', ...exact);
  assert.equal((await cli('module', 'list', ...selected))[0].status, 'disabled');
  const enabled = await Promise.all([cli('module', 'enable', ...exact), cli('module', 'enable', ...exact)]);
  assert.ok(enabled.every(result => result.enabled));
  assert.equal((await cli('module', 'list', ...selected))[0].status, 'available');
  await assert.rejects(() => cli('module', 'list', '--id', receipts[0].id), error => JSON.parse(error.stderr).code === 'inputInvalid');
});

test('anonymous interrupted locks are never cleared by a time-based heuristic', t => {
  const { source, store } = fixture(t); fs.mkdirSync(path.join(store.root, '.lock'));
  assert.throws(() => store.install(source), { code: 'storeBusy' });
  assert.throws(() => store.recoverLock('anything'), { code: 'storeBusy' });
  assert.ok(fs.existsSync(path.join(store.root, '.lock'))); assert.deepEqual(store.list(), []);
});

test('the registry is a real Loader-owned provider; unloading clears the public service only', async t => {
  const { source, store } = fixture(t);
  const host = await createPlatformHost([{ id: 'registry', url: new URL('../dist/packages/registry/provider.js', import.meta.url).href }]);
  try {
    await host.load('registry', { store: store.root });
    const record = host.ctx.get('moduleRegistry').install(source);
    await host.unload('registry'); assert.equal(host.ctx.get('moduleRegistry'), undefined);
    await host.load('registry', { store: store.root });
    assert.equal(host.ctx.get('moduleRegistry').resolve(pin(record)).packageDigest, record.packageDigest);
  } finally { await host.close(); }
});

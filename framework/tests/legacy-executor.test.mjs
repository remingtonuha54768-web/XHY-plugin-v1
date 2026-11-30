import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { moduleAt, temporary } from './helpers.mjs';
import { inspect } from '../dist/packages/registry/index.js';
import { executionServices } from '../dist/packages/services/contracts.js';
import { ModuleStore } from '../dist/packages/registry/store.js';
import { submitTask, taskStatus, cancelTask } from '../dist/packages/supervisor/tasks.js';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const legacyRead = (manifest) => {
  manifest.operations[0] = { ...manifest.operations[0], effect: 'externalRead', identityType: 'association', executor: 'legacy-isolated' };
};

test('legacy-isolated manifests are validated narrowly and receive no service grants', (t) => {
  const directory = temporary(t);
  const accepted = moduleAt(directory, 'accepted', legacyRead);
  const module = inspect(accepted);
  assert.equal(module.status, 'available');
  assert.deepEqual(executionServices(module.manifest, module.manifest.operations[0], {}, undefined, {}), []);
  assert.throws(() => executionServices(module.manifest, module.manifest.operations[0], {},
    { kind: 'synthetic', tenantId: 'tenant', subjectId: 'subject' }), { code: 'identityDenied' });

  const rejected = [
    ['write', m => { legacyRead(m); m.operations[0].effect = 'externalWrite'; m.operations[0].resourceScopes = ['scope-1']; }, 'legacy-isolated 只支持'],
    ['synthetic', m => { legacyRead(m); m.operations[0].identityType = 'synthetic'; }, 'legacy-isolated 操作不能声明合成身份'],
    ['scopes', m => { legacyRead(m); m.operations[0].resourceScopes = ['scope-1']; }, 'legacy-isolated 操作不能声明资源作用域'],
    ['retry', m => { legacyRead(m); m.operations[0].retryPolicy = 'safe-read'; }, 'legacy-isolated 操作不能自动重试'],
    ['requires', m => { legacyRead(m); m.requires = [{ interface: 'example.echo/v1', version: '^1.0.0', optional: false, scope: 'task' }]; }, 'legacy-isolated 模块不能声明服务依赖'],
  ];
  for (const [name, change, message] of rejected) {
    const candidate = moduleAt(directory, name, change);
    assert.throws(() => inspect(candidate), (error) => error.code === 'manifestInvalid' && error.message.includes(message), name);
  }
  // The same external read without the explicit executor stays unsupported.
  const isolated = moduleAt(directory, 'isolated', m => { m.operations[0] = { ...m.operations[0], effect: 'externalRead', identityType: 'association' }; });
  const plain = inspect(isolated);
  assert.throws(() => executionServices(plain.manifest, plain.manifest.operations[0], {}, undefined, {}), { code: 'dependencyUnavailable' });
});

test('a legacy-isolated task completes through the normal supervisor without identity or services', { timeout: 30000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-legacy-'));
  const tasks = [];
  t.after(async () => {
    for (const task of tasks) { try { await cancelTask(task); await done(task); } catch { } }
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const store = new ModuleStore(path.join(directory, 'store')); store.initialize();
  const id = 'synthetic.legacy-read', source = moduleAt(directory, 'module', m => { m.id = id; legacyRead(m); });
  store.install(source, {});
  const profile = path.join(directory, 'profile.json'), input = path.join(directory, 'input.json'), runDir = path.join(directory, 'task-' + randomUUID());
  fs.writeFileSync(profile, JSON.stringify({ schemaVersion: 1, id: 'legacy', modules: [{ id, version: '1.0.0', config: { prefix: '' } }], bindings: {} }));
  fs.writeFileSync(input, JSON.stringify({ text: 'legacy 中文', sourceId: '9223372036854775807' }));
  const options = { store: store.root, profile, module: id, operation: 'echo', input, runDir };
  const accepted = await submitTask(options); tasks.push(runDir);
  assert.equal(accepted.acceptance, 'accepted', JSON.stringify(accepted));
  const state = await done(runDir);
  assert.equal(state.status, 'completed', JSON.stringify(state));
  assert.equal(state.cleanupStatus, 'verified');
  assert.equal(state.executionBoundary, 'legacy-isolated');
  assert.deepEqual(state.output, { text: 'legacy 中文', sourceId: '9223372036854775807' });
  assert.equal(state.serviceRequests, undefined);
  assert.deepEqual(state.artifacts, []);

  // Explicit synthetic identity is refused before a task directory is created.
  const identity = path.join(directory, 'identity.json');
  fs.writeFileSync(identity, JSON.stringify({ kind: 'synthetic', tenantId: 'tenant', subjectId: 'subject' }));
  const refusedDir = path.join(directory, 'task-' + randomUUID());
  await assert.rejects(submitTask({ ...options, identity, runDir: refusedDir }), { code: 'inputInvalid' });
  assert.equal(fs.existsSync(refusedDir), false);
});

test('legacy-write-isolated requires a real write boundary and never claims framework write tracking', { timeout: 30000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-legacy-write-'));
  const tasks = [];
  t.after(async () => {
    for (const task of tasks) { try { await cancelTask(task); await done(task); } catch { } }
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const write = m => { m.operations[0] = { ...m.operations[0], effect: 'externalWrite', identityType: 'association', executor: 'legacy-write-isolated', resourceScopes: ['album'] }; };
  const accepted = moduleAt(directory, 'accepted', write), inspection = inspect(accepted);
  assert.equal(inspection.status, 'available');
  assert.deepEqual(executionServices(inspection.manifest, inspection.manifest.operations[0], {}, undefined, {}), []);
  assert.throws(() => executionServices(inspection.manifest, inspection.manifest.operations[0], {},
    { kind: 'synthetic', tenantId: 'tenant', subjectId: 'subject' }), { code: 'identityDenied' });
  const invalid = [
    ['read', m => { write(m); m.operations[0].effect = 'externalRead'; }, '必须声明外部写入'],
    ['no-scope', m => { write(m); m.operations[0].resourceScopes = []; }, '必须声明资源作用域'],
    ['none-identity', m => { write(m); m.operations[0].identityType = 'none'; }, '必须声明真实身份类型'],
    ['synthetic-identity', m => { write(m); m.operations[0].identityType = 'synthetic'; }, '必须声明真实身份类型'],
    ['retry', m => { write(m); m.operations[0].retryPolicy = 'safe-read'; }, '自动读取重试策略'],
    ['requires', m => { write(m); m.requires = [{ interface: 'example.echo/v1', version: '^1.0.0', optional: false, scope: 'task' }]; }, '不能声明服务依赖'],
  ];
  for (const [name, change, message] of invalid) {
    const candidate = moduleAt(directory, name, change);
    assert.throws(() => inspect(candidate), (error) => error.code === 'manifestInvalid' && error.message.includes(message), name);
  }
  const store = new ModuleStore(path.join(directory, 'store')); store.initialize();
  const id = 'synthetic.legacy-write', source = moduleAt(directory, 'module', m => { m.id = id; write(m); });
  store.install(source, {});
  const profile = path.join(directory, 'profile.json'), input = path.join(directory, 'input.json'), runDir = path.join(directory, 'task');
  fs.writeFileSync(profile, JSON.stringify({ schemaVersion: 1, id: 'legacy-write', modules: [{ id, version: '1.0.0', config: { prefix: '' } }], bindings: {} }));
  fs.writeFileSync(input, JSON.stringify({ text: 'write-wrapper', sourceId: '9223372036854775807' }));
  const options = { store: store.root, profile, module: id, operation: 'echo', input, runDir };
  const submitted = await submitTask(options); tasks.push(runDir);
  assert.equal(submitted.acceptance, 'accepted');
  const state = await done(runDir);
  assert.equal(state.status, 'completed', JSON.stringify(state));
  assert.equal(state.executionBoundary, 'legacy-write-isolated');
  assert.equal(state.writeTracking, 'legacy-executor');
  assert.equal(state.effect, 'legacy-write-isolated');
  assert.deepEqual(state.effects, []);
  assert.equal(state.serviceRequests, undefined);
  assert.deepEqual(state.output, { text: 'write-wrapper', sourceId: '9223372036854775807' });
  const identity = path.join(directory, 'identity.json');
  fs.writeFileSync(identity, JSON.stringify({ kind: 'synthetic', tenantId: 'tenant', subjectId: 'subject' }));
  await assert.rejects(submitTask({ ...options, identity, runDir: path.join(directory, 'task-identity') }), { code: 'inputInvalid' });
  const simulation = path.join(directory, 'simulation.json'); fs.writeFileSync(simulation, '{}');
  await assert.rejects(submitTask({ ...options, simulation, runDir: path.join(directory, 'task-simulation') }), { code: 'inputInvalid' });});

async function done(runDir) {
  const end = Date.now() + 15000; let state;
  do { state = taskStatus(runDir); if (state.status !== 'running' && state.status !== 'acceptance-unknown') return state; await delay(30); } while (Date.now() < end);
  assert.fail('Task did not reach a terminal state: ' + JSON.stringify(state));
}

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inspect, effectiveLimits, listOperations, operationSchema } from '../dist/packages/registry/index.js';
import { compileProfile } from '../dist/packages/composition/profile.js';

const frameworkRoot = fileURLToPath(new URL('..', import.meta.url));
const cliPath = path.join(frameworkRoot, 'dist/apps/cli/main.js');

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function makeDomainFixture(dir) {
  const modDir = path.join(dir, 'domain-mod');
  fs.mkdirSync(path.join(modDir, 'schemas'), { recursive: true });
  writeJson(path.join(modDir, 'schemas/input.json'), { type: 'object', additionalProperties: false, properties: { q: { type: 'string' } } });
  writeJson(path.join(modDir, 'schemas/output.json'), { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean' } }, required: ['ok'] });
  writeJson(path.join(modDir, 'schemas/config.json'), { type: 'object', additionalProperties: false, properties: {} });
  fs.writeFileSync(path.join(modDir, 'worker.mjs'), 'export default {};\n', 'utf8');
  fs.writeFileSync(path.join(modDir, 'selftest.mjs'), 'export default {};\n', 'utf8');
  writeJson(path.join(modDir, 'module.json'), {
    manifestVersion: 1,
    id: 'demo.domain',
    version: '1.0.0',
    hostApi: '^1.0.0',
    kind: 'business',
    runtime: { kind: 'node', entry: 'worker.mjs', version: '>=22.0.0 <27' },
    provides: [
      { interface: 'demo.list/v1', operation: 'list', version: '1.0.0' },
      { interface: 'demo.delete/v1', operation: 'delete', version: '1.0.0' },
    ],
    requires: [],
    operations: [
      {
        id: 'list',
        group: 'query',
        summary: '查询演示列表',
        inputSchema: 'schemas/input.json',
        outputSchema: 'schemas/output.json',
        effect: 'externalRead',
        identityType: 'association',
        executor: 'legacy-isolated',
        resourceScopes: [],
        retryPolicy: 'never',
        limits: { timeoutMs: 30000, maxParallel: 4 },
      },
      {
        id: 'delete',
        group: 'mutation',
        summary: '删除演示记录',
        inputSchema: 'schemas/input.json',
        outputSchema: 'schemas/output.json',
        effect: 'externalWrite',
        identityType: 'association',
        executor: 'legacy-write-isolated',
        resourceScopes: ['demo'],
        retryPolicy: 'never',
        limits: { timeoutMs: 120000, maxParallel: 1 },
      },
    ],
    contributes: [],
    configSchema: 'schemas/config.json',
    limits: { timeoutMs: 60000, memoryMiB: 512, maxProcesses: 8, maxParallel: 2 },
    tests: { entry: 'selftest.mjs' },
  });
  return modDir;
}

test('operation-level limits, summary, group and progressive discovery work cleanly', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-op-ctrl-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const modDir = makeDomainFixture(dir);
  const checked = inspect(modDir);

  assert.deepEqual(effectiveLimits(checked.manifest, checked.manifest.operations[0]), {
    timeoutMs: 30000, memoryMiB: 512, maxProcesses: 8, maxParallel: 4,
  });
  assert.deepEqual(effectiveLimits(checked.manifest, checked.manifest.operations[1]), {
    timeoutMs: 120000, memoryMiB: 512, maxProcesses: 8, maxParallel: 1,
  });

  const allOps = listOperations(checked);
  assert.equal(allOps.totalOperations, 2);
  assert.equal(allOps.matched, 2);
  assert.equal(allOps.operations[0].summary, '查询演示列表');

  const readsOnly = listOperations(checked, { effect: 'read' });
  assert.deepEqual(readsOnly.operations.map(o => o.id), ['list']);

  const byGroup = listOperations(checked, { group: 'mutation' });
  assert.deepEqual(byGroup.operations.map(o => o.id), ['delete']);

  const schema = operationSchema(checked, 'delete');
  assert.equal(schema.operation.limits.maxParallel, 1);
  assert.equal(schema.inputSchema.type, 'object');

  const cliOps = JSON.parse(execFileSync(process.execPath, [cliPath, 'module', 'ops', '--directory', modDir, '--effect', 'write'], { encoding: 'utf8', windowsHide: true }));
  assert.deepEqual(cliOps.operations.map(o => o.id), ['delete']);

  const cliSchema = JSON.parse(execFileSync(process.execPath, [cliPath, 'module', 'op-schema', '--directory', modDir, '--operation', 'list'], { encoding: 'utf8', windowsHide: true }));
  assert.equal(cliSchema.operation.limits.timeoutMs, 30000);
});

test('profile allowEffects and denyOperations block disallowed operations before worker launch', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-op-policy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const modDir = makeDomainFixture(dir);
  const store = path.join(dir, 'store');
  const call = (...args) => JSON.parse(execFileSync(process.execPath, [cliPath, ...args], { encoding: 'utf8', windowsHide: true }));
  call('store', 'init', '--store', store);
  call('module', 'install', '--store', store, '--directory', modDir);

  const profileFile = path.join(dir, 'readonly-profile.json');
  writeJson(profileFile, {
    schemaVersion: 1,
    id: 'readonly-demo',
    modules: [{ id: 'demo.domain', version: '1.0.0', allowEffects: ['externalRead'], config: {} }],
    bindings: {},
  });

  // Profile with nonexistent operation name fails fast during explain
  assert.throws(() => compileProfile({
    schemaVersion: 1,
    id: 'bad-policy',
    modules: [{ id: 'demo.domain', version: '1.0.0', denyOperations: ['nonexistent'], config: {} }],
    bindings: {},
  }, [inspect(modDir)]), /不存在的操作/);

  const inputFile = path.join(dir, 'input.json');
  writeJson(inputFile, { q: 'test' });
  const runDir = path.join(dir, 'blocked-run');
  let err;
  try {
    execFileSync(process.execPath, [
      cliPath, 'task', 'submit',
      '--store', store, '--profile', profileFile,
      '--module', 'demo.domain', '--operation', 'delete',
      '--input', inputFile, '--run-dir', runDir,
    ], { encoding: 'utf8', windowsHide: true });
  } catch (e) { err = e; }
  assert.ok(err, 'write operation must be blocked by allowEffects:[externalRead]');
  const diag = JSON.parse(err.stderr);
  assert.equal(diag.code, 'identityDenied');
  assert.equal(fs.existsSync(runDir), false, 'blocked submission must not create runDir');
});

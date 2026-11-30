import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { root } from './helpers.mjs';
import { ModuleStore } from '../dist/packages/registry/store.js';
import { submitTask, taskStatus, loadPlan } from '../dist/packages/supervisor/tasks.js';
import { initializeSimulation } from '../dist/packages/testkit/fake-write.js';
import { startSimulation, stopSimulation, simulationStatus } from '../dist/packages/testkit/fake-transport.js';
import { processIdentity } from '../dist/packages/windows-process/index.js';
import { digest } from '../dist/packages/protocol/json.js';
import { checkPython } from '../scripts/python-lock.mjs';
export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function waitFor(fn, predicate, ms = 18000) {
  let value; const end = Date.now() + ms;
  do { value = await fn(); if (predicate(value)) return value; await delay(50); } while (Date.now() < end);
  assert.fail('Condition not reached: ' + JSON.stringify(value));
}
export const input = { text: 'hello 中文', sourceId: '9223372036854775807' };
export const status = task => taskStatus(task.directory);
export async function done(task) {
  const result = await waitFor(() => status(task), s => !['running', 'prepared', 'acceptance-unknown'].includes(s.status));
  await waitFor(() => processIdentity(result.supervisorPid, result.supervisorTicks), s => s.state === 'exited');
  return status(task);
}
export function successful(task, state) {
  assert.equal(state.status, 'completed', JSON.stringify(state)); assert.equal(state.cleanupStatus, 'verified');
  assert.deepEqual(state.output, { text: 'HELLO 中文', sourceId: input.sourceId }); assert.equal(state.progressCount, 2);
  assert.equal(state.artifacts.length, 1);
  const bytes = fs.readFileSync(path.join(task.directory, 'artifacts', state.artifacts[0].artifactId));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), state.artifacts[0].sha256);
}
export async function fixture(t, { processService = true } = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-f3b-')), shared = path.join(cwd, 'shared'), tasks = [];
  fs.mkdirSync(shared); fs.mkdirSync(path.join(shared, 'runs'));
  fs.writeFileSync(path.join(cwd, 'storage-test.json'), JSON.stringify({ kind: 'xhy-synthetic-storage-test', root: cwd, target: shared, nonce: randomUUID() }));
  const store = new ModuleStore(path.join(shared, 'store')); store.initialize();
  const service = initializeSimulation(path.join(cwd, 'service')); let restore = () => {};
  t.after(async () => {
    restore();
    for (const task of tasks) {
      try {
        const state = status(task), identity = processIdentity(state.supervisorPid, state.supervisorTicks);
        if (identity.state === 'alive') process.kill(state.supervisorPid);
        await waitFor(() => processIdentity(state.supervisorPid, state.supervisorTicks), p => p.state === 'exited', 7000);
        if (state.process?.guardianPid) await waitFor(() => processIdentity(state.process.guardianPid), p => p.state === 'exited', 7000);
      } catch { }
    }
    try { if (simulationStatus(service.directory).status === 'running') await stopSimulation(service.directory); } catch { }
    assert.equal(path.dirname(path.resolve(cwd)), path.resolve(os.tmpdir())); assert.ok(path.basename(cwd).startsWith('xhy-f3b-'));
    await delay(200); fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  });
  for (const language of ['node', 'python']) {
    const source = path.join(cwd, language); fs.cpSync(path.join(root, 'examples/execution', language), source, { recursive: true });
    const file = path.join(source, 'module.json'), manifest = JSON.parse(fs.readFileSync(file)); manifest.limits.timeoutMs = 15000;
    fs.writeFileSync(file, JSON.stringify(manifest)); store.install(source, language === 'python' ? { executable: checkPython().executable } : {});
  }
  if (processService) assert.equal((await startSimulation(service.directory)).status, 'running');
  const start = async (language = 'node', config = {}, mode = 'effect', extra = {}) => {
    const key = randomUUID(), id = 'synthetic.execution-' + language;
    const profile = path.join(cwd, key + '-profile.json'), file = path.join(cwd, key + '-input.json'), simulationFile = path.join(cwd, key + '-simulation.json');
    const simulation = { kind: 'fake-write', directory: service.directory, serviceId: service.serviceId, scope: key, behavior: 'normal', delayMs: 0,
      transport: processService ? 'process' : 'inline', ...config };
    fs.writeFileSync(profile, JSON.stringify({ schemaVersion: 1, id: 'fault-matrix', modules: [{ id, version: '1.0.0', config: {} }], bindings: {} }));
    fs.writeFileSync(file, JSON.stringify({ ...input, mode, ...extra })); fs.writeFileSync(simulationFile, JSON.stringify(simulation));
    const options = { store: store.root, profile, module: id, operation: 'run', input: file, runDir: path.join(shared, 'runs', key), submissionId: key,
      ...(['effect', 'ignore-effect-error', 'effect-twice'].includes(mode) ? { simulation: simulationFile } : {}) };
    const task = { directory: options.runDir, options, simulation }; tasks.push(task);
    task.accepted = await submitTask(options); assert.equal(task.accepted.acceptance, 'accepted'); return task;
  };
  const calls = task => {
    const plan = loadPlan(task.directory), key = digest({ taskId: plan.taskId, effectId: 'write-1' });
    return fs.readdirSync(path.join(service.directory, 'calls')).map(n => JSON.parse(fs.readFileSync(path.join(service.directory, 'calls', n)))).filter(r => r.effectKey === key);
  };
  return { cwd, shared, store, service, start, calls, setRestore: callback => { restore = callback; } };
}

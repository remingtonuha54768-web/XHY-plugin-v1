import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { root } from './helpers.mjs';
import { checkPython } from '../scripts/python-lock.mjs';
import { ModuleStore } from '../dist/packages/registry/store.js';
import { submitTask, taskStatus, cancelTask, loadPlan } from '../dist/packages/supervisor/tasks.js';
import { prepareWorkflow, launchWorkflow, workflowStatus, cancelWorkflow } from '../dist/packages/workflow/index.js';
import { initializeSimulation } from '../dist/packages/testkit/fake-write.js';
import { startSimulation, stopSimulation, simulationStatus } from '../dist/packages/testkit/fake-transport.js';
import { configureIdentities, serviceProvider } from '../dist/packages/testkit/scoped-authority.js';
import { processIdentity } from '../dist/packages/windows-process/index.js';
import { readJournal } from '../dist/packages/persistence/journal.js';
export { waitFor, delay } from './workflow-fixture.mjs';
import { waitFor, delay } from './workflow-fixture.mjs';

export const alpha = { kind: 'synthetic', tenantId: '9223372036854775807', subjectId: 'subject-1' };
export const beta = { kind: 'synthetic', tenantId: '9223372036854775806', subjectId: 'subject-1' };
export const gamma = { kind: 'synthetic', tenantId: alpha.tenantId, subjectId: 'subject-2' };
export const baseAuthority = { schemaVersion: 1, identities: [alpha, beta, gamma].map((identity, i) => ({ tenantId: identity.tenantId, subjectId: identity.subjectId, allowed: true, data: { greeting: ['甲 中文', '乙 中文', '丙 中文'][i] } })) };
export const schema = name => JSON.parse(fs.readFileSync(path.join(root, 'examples/services/node', name + '.json')));
export const outputs = id => Object.fromEntries(['tenantId', 'subjectId', 'key', 'value'].map(key => [key, { node: id, path: '/' + key }]));
export const reader = (id, language = 'node', needs = [], inputs = { key: { input: '/key' } }) => ({ id, select: { module: 'synthetic.reader-' + language, operation: 'read' }, needs, inputs });
export const graph = nodes => ({ schemaVersion: 1, id: 'scoped-test', maxParallel: 3, failurePolicy: 'continueIndependent', inputSchema: schema('input'), outputSchema: schema('output'), nodes, outputs: outputs(nodes.at(-1).id) });
export async function taskDone(task) {
  const state = await waitFor(() => taskStatus(task.directory), s => s.status !== 'running' && s.status !== 'prepared');
  if (state.supervisorPid) await waitFor(() => processIdentity(state.supervisorPid, state.supervisorTicks), p => p.state === 'exited');
  return taskStatus(task.directory);
}
export async function flowDone(flow) {
  const state = await waitFor(() => workflowStatus(flow.directory), s => !['running', 'prepared'].includes(s.status));
  if (state.supervisorPid) await waitFor(() => processIdentity(state.supervisorPid, state.supervisorTicks), p => p.state === 'exited');
  return workflowStatus(flow.directory);
}
export function successful(task, state, identity = alpha, value = '甲 中文') {
  assert.equal(state.status, 'completed', JSON.stringify(state)); assert.equal(state.cleanupStatus, 'verified');
  assert.deepEqual(JSON.parse(JSON.stringify(state.output)), { tenantId: identity.tenantId, subjectId: identity.subjectId, key: 'greeting', value });
  assert.equal(state.serviceRequests, 2); assert.equal(state.serviceErrors, 0); assert.equal(state.progressCount, 3); assert.equal(state.artifacts.length, 1);
  const artifact = state.artifacts[0], bytes = fs.readFileSync(path.join(task.directory, 'artifacts', artifact.artifactId));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), artifact.sha256);
  const events = readJournal(task.directory, loadPlan(task.directory)).events;
  assert.equal(events.filter(e => e.type === 'attempt.started').length, 1);
  assert.equal(events.filter(e => e.type === 'service.revoked').length, 1);
  return state;
}
export async function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-f4b-')), tasks = [], flows = [];
  const store = new ModuleStore(path.join(cwd, 'registry')); store.initialize();
  const service = initializeSimulation(path.join(cwd, 'authority'));
  const write = (name, value) => { const file = path.join(cwd, name + '.json'); fs.writeFileSync(file, JSON.stringify(value)); return file; };
  const configure = value => configureIdentities(service.directory, write('authority-input', value));
  configure(structuredClone(baseAuthority));
  t.after(async () => {
    for (const flow of flows) {
      try {
        cancelWorkflow(flow.directory); const state = workflowStatus(flow.directory);
        if (state.supervisorPid && processIdentity(state.supervisorPid, state.supervisorTicks).state === 'alive') process.kill(state.supervisorPid);
        if (state.supervisorPid) await waitFor(() => processIdentity(state.supervisorPid, state.supervisorTicks), p => p.state === 'exited', 7000);
        for (const node of state.nodes ?? []) if (node.taskId) tasks.push({ directory: path.join(flow.directory, 'nodes', 'n-' + node.id) });
      } catch { }
    }
    for (const task of tasks) {
      try { await cancelTask(task.directory); await taskDone(task); } catch { }
    }
    try { if (simulationStatus(service.directory).status === 'running') await stopSimulation(service.directory); } catch { }
    assert.equal(path.dirname(path.resolve(cwd)), path.resolve(os.tmpdir())); assert.ok(path.basename(cwd).startsWith('xhy-f4b-'));
    await delay(100); fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const started = await startSimulation(service.directory); assert.equal(started.status, 'running');
  for (const language of ['node', 'python']) store.install(path.join(root, 'examples/services', language), language === 'python' ? { executable: checkPython().executable } : {});
  store.install(path.join(root, 'examples/workflow/node'));
  const profile = { schemaVersion: 1, id: 'scoped-test', modules: ['reader-node', 'reader-python', 'transform-node'].map(name => ({ id: 'synthetic.' + name, version: '1.0.0', config: {} })),
    platformProviders: [serviceProvider(service.directory, 'synthetic-authority')], bindings: { 'synthetic.reader/v1': 'synthetic.reader-node' } };
  function options(language, identity, configs = {}, customProfile = profile) {
    const key = randomUUID(), selected = structuredClone(customProfile);
    for (const module of selected.modules) module.config = configs[module.id] ?? {};
    return { store: store.root, profile: write(key + '-profile', selected), module: 'synthetic.reader-' + language, operation: 'read', input: write(key + '-input', { key: 'greeting' }),
      runDir: path.join(cwd, 'run-' + key), submissionId: key, ...(identity ? { identity: write(key + '-identity', identity) } : {}) };
  }
  async function start(language = 'node', identity = alpha, configs = {}, customProfile) {
    const input = options(language, identity, configs, customProfile), task = { directory: input.runDir, options: input }; tasks.push(task);
    task.accepted = await submitTask(input); assert.equal(task.accepted.acceptance, 'accepted'); return task;
  }
  async function prepare(definition, identity = alpha, configs = {}, customProfile) {
    const input = options('node', identity, configs, customProfile);
    const spec = { store: store.root, profile: input.profile, input: input.input, identity: input.identity, workflow: write(randomUUID() + '-workflow', definition), runDir: input.runDir };
    const prepared = await prepareWorkflow(spec), flow = { directory: spec.runDir, options: spec, prepared }; flows.push(flow); return flow;
  }
  async function startFlow(definition, identity = alpha, configs = {}, customProfile) { const flow = await prepare(definition, identity, configs, customProfile); await launchWorkflow(flow.directory, 'start'); return flow; }
  const calls = () => fs.existsSync(path.join(service.directory, 'scoped-calls')) ? fs.readdirSync(path.join(service.directory, 'scoped-calls')).map(n => JSON.parse(fs.readFileSync(path.join(service.directory, 'scoped-calls', n)))) : [];
  return { cwd, store, service, profile, write, configure, options, start, prepare, startFlow, calls };
}

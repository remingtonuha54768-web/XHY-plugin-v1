import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { root } from './helpers.mjs';
import { ModuleStore } from '../dist/packages/registry/store.js';
import { prepareWorkflow, launchWorkflow, workflowStatus, cancelWorkflow, readWorkflow } from '../dist/packages/workflow/index.js';
import { taskStatus, cancelTask } from '../dist/packages/supervisor/tasks.js';
import { processIdentity } from '../dist/packages/windows-process/index.js';
import { checkPython } from '../scripts/python-lock.mjs';

export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
export const input = { text: 'hello 中文', sourceId: '9223372036854775807' };
export const valueSchema = JSON.parse(fs.readFileSync(path.join(root, 'examples/workflow/node/value.json')));
export const directInputs = { text: { input: '/text' }, sourceId: { input: '/sourceId' } };
export const fromNode = id => ({ text: { node: id, path: '/text' }, sourceId: { node: id, path: '/sourceId' } });
export const node = (id, language = 'node', needs = [], inputs = directInputs) => ({ id, select: { module: 'synthetic.transform-' + language, operation: 'transform' }, needs, inputs: structuredClone(inputs) });
export const graph = (nodes, extra = {}) => ({ schemaVersion: 1, id: 'workflow-test', maxParallel: 2, failurePolicy: 'continueIndependent', inputSchema: valueSchema,
  outputSchema: valueSchema, nodes, outputs: fromNode(nodes.at(-1).id), ...extra });
export async function waitFor(fn, predicate, timeout = 30000) {
  let value; const until = Date.now() + timeout;
  do { value = await fn(); if (predicate(value)) return value; await delay(60); } while (Date.now() < until);
  assert.fail('Condition not reached: ' + JSON.stringify(value));
}
export const nodeDir = (flow, id) => path.join(flow.directory, 'nodes', 'n-' + id);
export async function done(flow) {
  await waitFor(() => workflowStatus(flow.directory), state => !['prepared', 'running'].includes(state.status));
  const result = workflowStatus(flow.directory);
  if (result.supervisorPid) await waitFor(() => processIdentity(result.supervisorPid, result.supervisorTicks), p => p.state === 'exited');
  return workflowStatus(flow.directory);
}
export function successful(flow, state, expected = { ...input, text: 'HELLO 中文' }) {
  assert.equal(state.status, 'completed', JSON.stringify(state)); assert.equal(state.cleanupStatus, 'verified'); assert.deepEqual(JSON.parse(JSON.stringify(state.output)), expected);
  for (const result of state.nodes) {
    assert.equal(result.status, 'completed'); assert.equal(result.cleanupStatus, 'verified');
    const child = taskStatus(nodeDir(flow, result.id)); assert.equal(child.progressCount, 2); assert.equal(child.artifacts.length, 1);
    assert.equal(createHash('sha256').update(fs.readFileSync(path.join(nodeDir(flow, result.id), 'artifacts', child.artifacts[0].artifactId))).digest('hex'), child.artifacts[0].sha256);
  }
}
export async function fixture(t, configs = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-f4-')), flows = [];
  const store = new ModuleStore(path.join(cwd, 'store')); store.initialize();
  const profileFile = path.join(cwd, 'profile.json'), inputFile = path.join(cwd, 'input.json');
  const profile = JSON.parse(fs.readFileSync(path.join(root, 'profiles/workflow-local.json')));
  for (const language of ['node', 'python']) {
    store.install(path.join(root, 'examples/workflow', language), language === 'python' ? { executable: checkPython().executable } : {});
    profile.modules.find(m => m.id.endsWith('-' + language)).config = configs[language] || {};
  }
  fs.writeFileSync(profileFile, JSON.stringify(profile)); fs.writeFileSync(inputFile, JSON.stringify(input));
  t.after(async () => {
    for (const flow of flows) {
      try {
        cancelWorkflow(flow.directory);
        const state = workflowStatus(flow.directory);
        if (state.supervisorPid && processIdentity(state.supervisorPid, state.supervisorTicks).state === 'alive') process.kill(state.supervisorPid);
        for (const node of readWorkflow(flow.directory).plan.nodes) {
          const child = nodeDir(flow, node.id);
          if (!fs.existsSync(path.join(child, 'plan.json'))) continue;
          try {
            await cancelTask(child); const ended = await waitFor(() => taskStatus(child), s => s.status !== 'running');
            if (ended.supervisorPid) await waitFor(() => processIdentity(ended.supervisorPid, ended.supervisorTicks), p => p.state === 'exited', 7000);
          } catch { }
        }
        if (state.supervisorPid) await waitFor(() => processIdentity(state.supervisorPid, state.supervisorTicks), p => p.state === 'exited', 7000);
      } catch { }
    }
    assert.equal(path.dirname(path.resolve(cwd)), path.resolve(os.tmpdir())); assert.ok(path.basename(cwd).startsWith('xhy-f4-'));
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  });
  const prepare = async (definition, extra = {}) => {
    const id = randomUUID(), file = path.join(cwd, id + '.json'), directory = path.join(cwd, 'flow-' + id);
    fs.writeFileSync(file, JSON.stringify(definition));
    const options = { store: store.root, profile: profileFile, input: inputFile, workflow: file, runDir: directory, ...extra };
    const prepared = await prepareWorkflow(options), flow = { directory, options, prepared }; flows.push(flow); return flow;
  };
  const start = async definition => { const flow = await prepare(definition); const result = await launchWorkflow(flow.directory, 'start'); assert.equal(result.acceptance, 'accepted'); return flow; };
  return { cwd, store, profile, profileFile, inputFile, prepare, start };
}

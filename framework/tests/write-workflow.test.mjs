import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { fixture as extensions, extension } from './extension-fixture.mjs';
import { graph, node, fromNode, directInputs, input, done, nodeDir, waitFor } from './workflow-fixture.mjs';
import { root, mutate } from './helpers.mjs';
import { checkPython } from '../scripts/python-lock.mjs';
import { workflowStatus, launchWorkflow, cancelWorkflow, readWorkflow } from '../dist/packages/workflow/index.js';
import { submitTask, taskStatus, loadPlan } from '../dist/packages/supervisor/tasks.js';
import { initializeSimulation } from '../dist/packages/testkit/fake-write.js';
import { startSimulation, stopSimulation, simulationStatus } from '../dist/packages/testkit/fake-transport.js';
import { configureIdentities, serviceProvider } from '../dist/packages/testkit/scoped-authority.js';
import { readJournal } from '../dist/packages/persistence/journal.js';
import { processIdentity } from '../dist/packages/windows-process/index.js';
import { digest } from '../dist/packages/protocol/json.js';

const writer = (id = 'write', language = 'node') => ({ id, select: { module: 'synthetic.workflow-writer-' + language, operation: 'write' }, needs: [], inputs: structuredClone(directInputs) });
const writeObserver = (id, needs = ['main']) => ({ id, select: { extension: 'synthetic.write-after/v1', mode: 'observe', properties: { engine: { literal: 'PYTHON' } } }, needs, inputs: fromNode(needs[0]) });
const events = flow => readJournal(flow.directory, readWorkflow(flow.directory).plan).events;
const attempts = directory => readJournal(directory, loadPlan(directory)).events.filter(event => event.type === 'attempt.started');
async function childDone(directory) {
  const state = await waitFor(() => taskStatus(directory), value => !['running', 'prepared'].includes(value.status));
  if (state.supervisorPid) await waitFor(() => processIdentity(state.supervisorPid, state.supervisorTicks), p => p.state === 'exited');
  return taskStatus(directory);
}
async function fixture(t, specs) {
  const f = await extensions(t, specs), authorityRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-write-flow-'));
  const service = initializeSimulation(path.join(authorityRoot, 'service'));
  t.after(async () => {
    if (simulationStatus(service.directory).status === 'running') await stopSimulation(service.directory);
    assert.equal(path.dirname(path.resolve(authorityRoot)), path.resolve(os.tmpdir())); assert.ok(path.basename(authorityRoot).startsWith('xhy-write-flow-'));
    fs.rmSync(authorityRoot, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  });
  assert.equal((await startSimulation(service.directory)).status, 'running');
  for (const language of ['node', 'python']) {
    f.store.install(path.join(root, 'examples/write-workflow', language), language === 'python' ? { executable: checkPython().executable } : {});
    f.profile.modules.push({ id: 'synthetic.workflow-writer-' + language, version: '1.0.0', config: { ignoreEffectError: true } });
  }
  f.profile.bindings['synthetic.workflow-write/v1'] = 'synthetic.workflow-writer-node';
  const write = (value, prefix = 'config') => { const file = path.join(f.cwd, prefix + '-' + randomUUID() + '.json'); fs.writeFileSync(file, JSON.stringify(value)); return file; };
  const bindings = nodes => ({ schemaVersion: 1, kind: 'xhy-workflow-simulation', nodes: Object.fromEntries(Object.entries(nodes).map(([id, extra]) => [id,
    { kind: 'fake-write', directory: service.directory, serviceId: service.serviceId, transport: 'process', scope: randomUUID(), behavior: 'normal', delayMs: 0, ...extra }])) });
  const prepare = async (definition, nodes, extra = {}) => {
    fs.writeFileSync(f.profileFile, JSON.stringify(f.profile));
    return f.prepare(definition, { simulation: write(bindings(nodes), 'simulation'), ...extra });
  };
  const calls = () => fs.readdirSync(path.join(service.directory, 'calls')).map(name => JSON.parse(fs.readFileSync(path.join(service.directory, 'calls', name))));
  return { ...f, service, write, bindings, prepare, calls };
}

test('F4 synthetic Node/Python writes finish before failing observations without replacing the authoritative result', { timeout: 65000 }, async t => {
  const f = await fixture(t, [{ language: 'node' }, { language: 'python', config: { fail: true } }]);
  for (const language of ['node', 'python']) {
    const flow = await f.prepare(graph([writer('write', language), extension('after', 'observe', ['write'], { engine: { literal: 'PYTHON' } }, fromNode('write'))],
      { outputs: fromNode('write'), failurePolicy: 'failFast' }), { write: {} });
    assert.equal(f.calls().length, language === 'node' ? 0 : 1); assert.equal(fs.readdirSync(path.join(flow.directory, 'nodes')).length, 0);
    await launchWorkflow(flow.directory, 'start'); const state = await done(flow);
    assert.equal(state.status, 'completed', JSON.stringify(state)); assert.equal(state.nodes[1].status, 'failed'); assert.equal(state.observationErrors.length, 1);
    assert.equal(state.result.outputDigest, state.outputDigest); assert.deepEqual(JSON.parse(JSON.stringify(state.output)), { ...input, text: 'HELLO 中文' });
    assert.equal(state.nodes[0].effects[0].outcome, 'accepted'); assert.equal(state.nodes[0].unresolvedEffects, 0);
    const records = events(flow), completed = records.find(e => e.type === 'node.observed' && e.payload.nodeId === 'write' && e.payload.state.status === 'completed');
    assert.ok(completed.sequence < records.find(e => e.type === 'extension.resolved').sequence);
    const artifact = taskStatus(nodeDir(flow, 'write')).artifacts[0];
    assert.equal(createHash('sha256').update(fs.readFileSync(path.join(nodeDir(flow, 'write'), 'artifacts', artifact.artifactId))).digest('hex'), artifact.sha256);
    assert.equal((await launchWorkflow(flow.directory, 'resume')).journal.hash, state.journal.hash);
  }
  assert.equal(f.calls().length, 2);
});

test('F4 lost write response blocks postprocessing until read-only resume and preserves the frozen simulation binding', { timeout: 60000 }, async t => {
  const f = await fixture(t), flow = await f.prepare(graph([writer(), node('post', 'python', ['write'], fromNode('write')),
    extension('notice', 'observe', ['write'], { engine: { literal: 'NODE' } }, fromNode('write')), node('independent')], { outputs: fromNode('write') }), { write: { behavior: 'drop-response' } });
  const frozen = readWorkflow(flow.directory).plan.nodes[0].simulation;
  fs.writeFileSync(flow.options.simulation, JSON.stringify(f.bindings({ write: { scope: 'edited', behavior: 'reject' } })));
  await launchWorkflow(flow.directory, 'start'); const before = await done(flow), child = nodeDir(flow, 'write'), childId = loadPlan(child).taskId;
  assert.equal(before.status, 'needsReview'); assert.equal(before.output, null); assert.equal(before.result.status, 'needsReview');
  assert.equal(before.nodes[0].effects[0].outcome, 'unknown'); assert.equal(before.nodes[0].unresolvedEffects, 1);
  assert.equal(before.nodes[3].status, 'completed'); assert.equal(fs.existsSync(nodeDir(flow, 'post')), false); assert.equal(fs.existsSync(nodeDir(flow, 'notice')), false);
  assert.deepEqual(loadPlan(child).simulation, frozen); assert.equal(f.calls().length, 1);
  await launchWorkflow(flow.directory, 'resume'); const after = await done(flow);
  assert.equal(after.status, 'completed', JSON.stringify(after)); assert.equal(after.nodes[0].effects[0].outcome, 'accepted');
  assert.equal(after.nodes[0].unresolvedEffects, 0); assert.equal(loadPlan(child).taskId, childId); assert.equal(attempts(child).length, 1);
  assert.equal(taskStatus(child).recovery.sentRequests, 0); assert.equal(f.calls().length, 1);
  assert.equal((await launchWorkflow(flow.directory, 'resume')).journal.hash, after.journal.hash);
});

test('F4 an actual observer write stays needsReview while the main result survives service loss and verification-only recovery', { timeout: 65000 }, async t => {
  const f = await fixture(t), flow = await f.prepare(graph([node('main'), writeObserver('after')], { outputs: fromNode('main') }), { after: { behavior: 'drop-response' } });
  await launchWorkflow(flow.directory, 'start'); const before = await done(flow);
  assert.equal(before.status, 'needsReview'); assert.equal(before.output, null); assert.equal(before.result.status, 'completed'); assert.equal(before.nodes[1].effects[0].outcome, 'unknown');
  const authoritative = before.result.outputDigest, attempt = attempts(nodeDir(flow, 'after'))[0].payload.attemptId;
  await stopSimulation(f.service.directory); await launchWorkflow(flow.directory, 'resume'); const offline = await done(flow);
  assert.equal(offline.status, 'needsReview'); assert.equal(offline.result.outputDigest, authoritative); assert.equal(offline.nodes[1].unresolvedEffects, 1); assert.equal(f.calls().length, 1);
  await startSimulation(f.service.directory); await launchWorkflow(flow.directory, 'resume'); const after = await done(flow);
  assert.equal(after.status, 'completed', JSON.stringify(after)); assert.equal(after.result.outputDigest, authoritative); assert.equal(after.nodes[1].effects[0].verification, 'passed');
  assert.deepEqual(attempts(nodeDir(flow, 'after')).map(e => e.payload.attemptId), [attempt]); assert.equal(f.calls().length, 1);
});

test('F4 rejected or verification-failed writes cannot publish candidate success or dispatch postprocessing', { timeout: 65000 }, async t => {
  const f = await fixture(t);
  for (const behavior of ['reject', 'verification-fails']) {
    const flow = await f.prepare(graph([writer(), node('post', 'python', ['write'], fromNode('write'))], { outputs: fromNode('write') }), { write: { behavior } });
    await launchWorkflow(flow.directory, 'start'); const before = await done(flow);
    assert.equal(before.status, behavior === 'reject' ? 'failed' : 'needsReview'); assert.equal(before.output, null);
    assert.equal(fs.existsSync(nodeDir(flow, 'post')), false); const count = f.calls().length;
    await launchWorkflow(flow.directory, 'resume'); const after = await done(flow);
    assert.equal(after.status, before.status); assert.equal(after.output, null); assert.equal(f.calls().length, count);
    assert.equal(fs.existsSync(nodeDir(flow, 'post')), false); assert.equal(attempts(nodeDir(flow, 'write')).length, 1);
  }
});

test('F4 a controller killed after a real write adopts the original child and starts postprocessing once', { timeout: 60000 }, async t => {
  const f = await fixture(t), flow = await f.prepare(graph([writer(), node('post', 'python', ['write'], fromNode('write'))], { outputs: fromNode('write') }),
    { write: { behavior: 'drop-response', delayMs: 2000 } });
  await launchWorkflow(flow.directory, 'start'); await waitFor(f.calls, calls => calls.length === 1);
  const state = workflowStatus(flow.directory); assert.equal(processIdentity(state.supervisorPid, state.supervisorTicks).state, 'alive'); process.kill(state.supervisorPid);
  await waitFor(() => processIdentity(state.supervisorPid, state.supervisorTicks), p => p.state === 'exited');
  const child = await childDone(nodeDir(flow, 'write')); assert.equal(child.status, 'needsReview'); assert.equal(fs.existsSync(nodeDir(flow, 'post')), false);
  await launchWorkflow(flow.directory, 'resume'); const after = await done(flow);
  assert.equal(after.status, 'completed', JSON.stringify(after)); assert.equal(attempts(nodeDir(flow, 'write')).length, 1); assert.equal(attempts(nodeDir(flow, 'post')).length, 1);
  assert.equal(f.calls().length, 1); assert.equal(taskStatus(nodeDir(flow, 'write')).recovery.sentRequests, 0);
});

test('F4 cancellation after actual send preserves pending evidence and never starts downstream work or resends', { timeout: 60000 }, async t => {
  const f = await fixture(t), flow = await f.prepare(graph([writer(), node('post', 'python', ['write'], fromNode('write'))], { outputs: fromNode('write') }),
    { write: { processFault: 'hold-after-write' } });
  await launchWorkflow(flow.directory, 'start'); await waitFor(f.calls, calls => calls.length === 1); cancelWorkflow(flow.directory);
  const before = await done(flow); assert.equal(before.status, 'needsReview'); assert.equal(before.nodes[0].effects[0].outcome, 'unknown');
  assert.equal(before.nodes[0].cleanupStatus, 'verified'); assert.equal(fs.existsSync(nodeDir(flow, 'post')), false);
  await launchWorkflow(flow.directory, 'resume'); const after = await done(flow);
  assert.equal(after.status, 'cancelled', JSON.stringify(after)); assert.equal(after.nodes[0].effects[0].outcome, 'accepted'); assert.equal(after.output, null);
  assert.equal(fs.existsSync(nodeDir(flow, 'post')), false); assert.equal(f.calls().length, 1); assert.equal(attempts(nodeDir(flow, 'write')).length, 1);
});

test('F4 concurrent workflow writers cannot steal a pending resource or authorize a second send', { timeout: 60000 }, async t => {
  const f = await fixture(t), flow = await f.prepare(graph([writer('first'), writer('second', 'python'), node('post', 'node', ['first', 'second'], fromNode('first'))],
    { outputs: fromNode('first') }), { first: { scope: 'shared', behavior: 'drop-response', delayMs: 500 }, second: { scope: 'shared', behavior: 'drop-response' } });
  await launchWorkflow(flow.directory, 'start'); assert.equal((await done(flow)).status, 'needsReview'); assert.equal(f.calls().length, 1);
  await launchWorkflow(flow.directory, 'resume'); const after = await done(flow);
  assert.equal(after.status, 'failed', JSON.stringify(after)); assert.equal(after.nodes.filter(n => n.status === 'completed').length, 1);
  assert.equal(fs.existsSync(nodeDir(flow, 'post')), false); assert.equal(f.calls().length, 1);
  for (const id of ['first', 'second']) assert.equal(attempts(nodeDir(flow, id)).length, 1);
});

test('F4 simulation bindings reject unknown nodes and inline transport before acceptance and detect altered child bindings', { timeout: 40000 }, async t => {
  const f = await fixture(t), definition = graph([writer()]);
  await assert.rejects(() => f.prepare(definition, { missing: {} }), { code: 'inputInvalid' });
  await assert.rejects(() => f.prepare(definition, { write: { transport: 'inline' } }), { code: 'inputInvalid' });
  await assert.rejects(() => f.prepare(definition, {}), { code: 'inputInvalid' }); assert.equal(f.calls().length, 0);
  const flow = await f.prepare(definition, { write: {} }); await launchWorkflow(flow.directory, 'start'); assert.equal((await done(flow)).status, 'completed');
  const child = nodeDir(flow, 'write'), original = loadPlan(child), { planDigest, ...body } = original;
  body.simulation = { ...body.simulation, scope: 'altered-child' };
  fs.writeFileSync(path.join(child, 'plan.json'), JSON.stringify({ ...body, planDigest: digest(body) }));
  const altered = workflowStatus(flow.directory); assert.equal(altered.status, 'needsReview'); assert.equal(altered.output, null); assert.equal(altered.nodes[0].error.code, 'versionMismatch');
  fs.writeFileSync(path.join(child, 'plan.json'), JSON.stringify(original)); assert.equal(f.calls().length, 1);
  await assert.rejects(() => submitTask({ store: f.store.root, profile: f.profileFile, module: 'synthetic.workflow-writer-node', operation: 'write',
    input: f.inputFile, runDir: path.join(f.cwd, 'invalid-inheritance'), retainedSimulation: original.simulation }), { code: 'inputInvalid' });
  assert.equal(fs.existsSync(path.join(f.cwd, 'invalid-inheritance')), false);
});

test('F4 post-write read extensions keep their frozen synthetic identity and cannot receive a write binding', { timeout: 50000 }, async t => {
  const f = await fixture(t), alpha = { kind: 'synthetic', tenantId: '9223372036854775807', subjectId: 'alpha' }, beta = { ...alpha, subjectId: 'beta' };
  configureIdentities(f.service.directory, f.write({ schemaVersion: 1, identities: [alpha, beta].map(i => ({ tenantId: i.tenantId, subjectId: i.subjectId, allowed: true, data: { greeting: i.subjectId } })) }));
  const source = path.join(f.cwd, 'read-hook'); fs.cpSync(path.join(root, 'examples/services/node'), source, { recursive: true });
  mutate(source, m => { m.id = 'synthetic.post-write-reader'; m.provides = []; m.contributes = [{ extension: 'synthetic.post-read/v1', operation: 'read', priority: 10, match: {} }]; });
  f.store.install(source); f.profile.modules.push({ id: 'synthetic.post-write-reader', version: '1.0.0', config: {} });
  f.profile.platformProviders = [serviceProvider(f.service.directory, 'authority')];
  const identityFile = f.write(alpha, 'identity'), hook = { id: 'after', select: { extension: 'synthetic.post-read/v1', mode: 'observe', properties: {} }, needs: ['write'], inputs: { key: { literal: 'greeting' } } };
  const definition = graph([writer(), hook], { outputs: fromNode('write') });
  await assert.rejects(() => f.prepare(definition, { after: {} }, { identity: identityFile }), { code: 'inputInvalid' });
  const flow = await f.prepare(definition, { write: {} }, { identity: identityFile }); fs.writeFileSync(identityFile, JSON.stringify(beta));
  await launchWorkflow(flow.directory, 'start'); const state = await done(flow);
  assert.equal(state.status, 'completed', JSON.stringify(state)); assert.equal(state.nodes[1].output.value, 'alpha');
  assert.deepEqual(loadPlan(nodeDir(flow, 'after')).identity, alpha); assert.equal(loadPlan(nodeDir(flow, 'write')).identity, undefined);
  assert.equal(f.calls().length, 1); assert.equal(state.result.outputDigest, state.outputDigest);
});

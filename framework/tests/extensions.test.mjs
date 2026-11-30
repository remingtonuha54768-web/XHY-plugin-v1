import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixture, extension } from './extension-fixture.mjs';
import { graph, node, fromNode, input, done, nodeDir, waitFor } from './workflow-fixture.mjs';
import { workflowStatus, launchWorkflow, cancelWorkflow, readWorkflow } from '../dist/packages/workflow/index.js';
import { submitTask, taskStatus, loadPlan } from '../dist/packages/supervisor/tasks.js';
import { Journal, readJournal } from '../dist/packages/persistence/journal.js';
import { digest } from '../dist/packages/protocol/json.js';
import { selectionRecord } from '../dist/packages/workflow/selection.js';
import { processIdentity } from '../dist/packages/windows-process/index.js';
import { root, mutate } from './helpers.mjs';
import { checkPython } from '../scripts/python-lock.mjs';
import { fixture as scopedFixture, alpha, beta, graph as scopedGraph, reader, outputs as scopedOutputs } from './scoped-fixture.mjs';

const records = flow => readJournal(flow.directory, readWorkflow(flow.directory).plan).events;
const output = id => fromNode(id);
const dynamic = (id = 'chosen', mode = 'required') => extension(id, mode, ['probe'], { engine: { node: 'probe', path: '/text' } }, fromNode('probe'));
const selection = flow => records(flow).filter(e => e.type === 'extension.resolved');
async function childDone(directory) {
  const state = await waitFor(() => taskStatus(directory), s => !['running', 'prepared'].includes(s.status));
  if (state.supervisorPid) await waitFor(() => processIdentity(state.supervisorPid, state.supervisorTicks), s => s.state === 'exited');
  return taskStatus(directory);
}

test('F4 extensions dynamically select either language from committed upstream output and match standalone artifacts', { timeout: 65000 }, async t => {
  const f = await fixture(t);
  for (const language of ['node', 'python']) {
    fs.writeFileSync(f.inputFile, JSON.stringify({ ...input, text: language }));
    const flow = await f.start(graph([node('probe'), dynamic()])), state = await done(flow);
    assert.equal(state.status, 'completed', JSON.stringify(state));
    assert.equal(state.nodes[1].module, 'synthetic.extension-' + language);
    assert.equal(state.output.text, language.toUpperCase());
    const chosen = selection(flow); assert.equal(chosen.length, 1);
    assert.equal(chosen[0].payload.properties.engine, language.toUpperCase());
    assert.ok(chosen[0].sequence < records(flow).find(e => e.type === 'node.prepared' && e.payload.nodeId === 'chosen').sequence);
    const file = path.join(flow.directory, 'inputs/n-chosen.json'), direct = path.join(f.cwd, 'direct-' + language);
    await submitTask({ store: f.store.root, profile: f.profileFile, module: state.nodes[1].module, operation: 'transform', input: file, runDir: direct });
    const directState = await childDone(direct);
    assert.equal(directState.status, 'completed'); assert.deepEqual(directState.output, state.nodes[1].output);
    assert.equal(directState.artifacts[0].sha256, state.nodes[1].artifacts[0].sha256);
    assert.equal((await launchWorkflow(flow.directory, 'resume')).journal.hash, state.journal.hash);
  }
});

test('F4 input-only ambiguity rejects before pinning; explicit priority is independent of profile ordering', { timeout: 45000 }, async t => {
  const f = await fixture(t, [{ language: 'node' }, { language: 'python', match: { engine: 'NODE' } }]);
  await assert.rejects(() => f.prepare(graph([extension('chosen')])), { code: 'dependencyConflict' });
  assert.equal(f.store.status().activeReferences, 0);
  const p = await fixture(t, [{ language: 'python', match: { engine: 'NODE' }, priority: 20 }, { language: 'node' }]);
  const flow = await p.start(graph([extension('chosen')]));
  assert.equal((await done(flow)).nodes[0].module, 'synthetic.extension-python');
});

test('F4 dynamic ambiguity or no match is persisted as a pre-dispatch failure and leaves independent work running', { timeout: 65000 }, async t => {
  const f = await fixture(t, [{ language: 'node', match: { engine: 'HELLO 中文' } }, { language: 'python', match: { engine: 'HELLO 中文' } }]);
  for (const [text, code] of [['hello 中文', 'dependencyConflict'], ['missing', 'dependencyUnavailable']]) {
    fs.writeFileSync(f.inputFile, JSON.stringify({ ...input, text }));
    const flow = await f.start(graph([node('probe'), dynamic(), node('independent', 'python')]));
    const state = await done(flow); assert.equal(state.status, 'failed');
    assert.deepEqual(state.nodes.map(n => n.status), ['completed', 'failed', 'completed']);
    assert.equal(state.nodes[1].error.code, code); assert.equal(state.nodes[1].cleanupStatus, 'not-started');
    assert.equal(fs.existsSync(nodeDir(flow, 'chosen')), false); assert.equal(selection(flow).length, 1);
    assert.equal((await launchWorkflow(flow.directory, 'resume')).journal.hash, state.journal.hash);
  }
});

test('F4 observation failures are awaited and reported without triggering failFast or replacing the authoritative output', { timeout: 45000 }, async t => {
  const f = await fixture(t, [{ language: 'node', config: { fail: true } }]);
  const flow = await f.start(graph([extension('notice', 'observe'), node('main', 'python')], { maxParallel: 1, failurePolicy: 'failFast', outputs: output('main') }));
  const state = await done(flow); assert.equal(state.status, 'completed', JSON.stringify(state));
  assert.deepEqual(state.nodes.map(n => n.status), ['failed', 'completed']); assert.equal(state.observationErrors.length, 1);
  assert.equal(state.result.status, 'completed'); assert.equal(state.output.text, 'HELLO 中文'); assert.equal(state.cleanupStatus, 'verified');
  assert.equal(selection(flow).length, 1);
});

test('F4 required extension timeout blocks descendants while independent work completes; failFast also fences queued work', { timeout: 60000 }, async t => {
  const f = await fixture(t, [{ language: 'node', config: { delayMs: 8000 }, timeoutMs: 3000 }]);
  for (const failurePolicy of ['continueIndependent', 'failFast']) {
    const flow = await f.start(graph([extension('gate'), node('dependent', 'python', ['gate'], fromNode('gate')), node('independent', 'python')], { maxParallel: 1, failurePolicy }));
    const state = await done(flow); assert.equal(state.status, 'failed', JSON.stringify(state));
    assert.equal(state.nodes[0].error.code, 'deadlineExceeded'); assert.equal(state.nodes[1].status, 'blocked');
    assert.equal(state.nodes[2].status, failurePolicy === 'continueIndependent' ? 'completed' : 'blocked');
    assert.equal(fs.existsSync(nodeDir(flow, 'dependent')), false); assert.equal(state.output, null);
  }
});

test('F4 parallel observations join before completion; cancellation preserves committed main result and cleans both workers', { timeout: 50000 }, async t => {
  const f = await fixture(t, [{ language: 'node', config: { delayMs: 8000 } }, { language: 'python', config: { delayMs: 8000 } }]);
  const graphDef = graph([node('main'), extension('one', 'observe', ['main']), extension('two', 'observe', ['main'], { engine: { literal: 'PYTHON' } })], { outputs: output('main') });
  const flow = await f.start(graphDef);
  const running = await waitFor(() => workflowStatus(flow.directory), s => s.nodes.filter(n => n.status === 'running').length === 2);
  assert.equal(running.status, 'running'); assert.equal(running.result.status, 'completed'); assert.equal(running.result.output.text, 'HELLO 中文');
  cancelWorkflow(flow.directory); const state = await done(flow);
  assert.equal(state.status, 'cancelled'); assert.equal(state.result.status, 'completed'); assert.equal(state.cleanupStatus, 'verified');
  assert.deepEqual(state.nodes.map(n => n.status), ['completed', 'cancelled', 'cancelled']);
});

test('F4 serial decision and postprocessing order is explicit and observation output cannot overwrite the main output', { timeout: 50000 }, async t => {
  const f = await fixture(t, [{ language: 'node', config: { prefix: 'DECISION:' } }, { language: 'python', config: { prefix: 'NOTICE:' } }]);
  const flow = await f.start(graph([extension('gate'), node('main', 'node', ['gate'], fromNode('gate')),
    extension('after', 'observe', ['main'], { engine: { literal: 'PYTHON' } }, fromNode('main'))], { outputs: output('main'), maxParallel: 4 }));
  const state = await done(flow); assert.equal(state.status, 'completed'); assert.equal(state.output.text, 'DECISION:HELLO 中文');
  assert.equal(state.nodes[2].output.text, 'NOTICE:DECISION:HELLO 中文');
  const events = records(flow);
  for (const [before, after] of [['gate', 'main'], ['main', 'after']]) assert.ok(
    events.find(e => e.type === 'node.observed' && e.payload.nodeId === before && e.payload.state.status === 'completed').sequence <
    events.find(e => e.type === 'node.prepared' && e.payload.nodeId === after).sequence);
});

test('F4 rejects observation-to-authority edges, result mappings, hidden selector dependencies and incompatible candidate contracts', { timeout: 30000 }, async t => {
  const f = await fixture(t);
  for (const definition of [
    graph([extension('notice', 'observe')]),
    graph([extension('notice', 'observe'), node('main', 'node', ['notice'])]),
    graph([node('probe'), extension('chosen', 'required', [], { engine: { node: 'probe', path: '/text' } })]),
    graph([node('probe'), extension('chosen', 'required', ['probe'], { engine: { node: 'probe', path: '/missing' } })]),
  ]) await assert.rejects(() => f.prepare(definition), e => ['dependencyConflict', 'inputInvalid'].includes(e.code));
  assert.equal(f.store.status().activeReferences, 0);
  const mismatch = await fixture(t, [{ language: 'node' }, { language: 'python', files(directory) {
    const file = path.join(directory, 'value.json'), schema = JSON.parse(fs.readFileSync(file)); schema.properties.text.maxLength = 10; fs.writeFileSync(file, JSON.stringify(schema));
  } }]);
  await assert.rejects(() => mismatch.prepare(graph([extension('chosen')])), { code: 'dependencyConflict' });
  const writing = await fixture(t, [{ language: 'node', manifest(m) { m.operations[0].effect = 'externalWrite'; m.operations[0].resourceScopes = ['synthetic']; } }]);
  await assert.rejects(() => writing.prepare(graph([extension('chosen')])), { code: 'dependencyUnavailable' });
});

test('F4 controller interruption retains the chosen version/config and all candidate references without re-running a worker', { timeout: 60000 }, async t => {
  const f = await fixture(t, [{ language: 'node', config: { delayMs: 6000, prefix: 'ORIGINAL:' } }, { language: 'python' }]);
  const flow = await f.start(graph([extension('chosen'), node('later', 'python', ['chosen'], fromNode('chosen'))]));
  const running = await waitFor(() => workflowStatus(flow.directory), s => s.nodes[0].status === 'running' && s.nodes[0].progress?.completed === 1);
  process.kill(running.supervisorPid); await waitFor(() => workflowStatus(flow.directory), s => s.status === 'interrupted');
  f.profile.modules.find(m => m.id === 'synthetic.extension-node').config = { prefix: 'CHANGED:' }; fs.writeFileSync(f.profileFile, JSON.stringify(f.profile));
  for (const language of ['node', 'python']) {
    const pin = f.store.list().find(m => m.id === 'synthetic.extension-' + language);
    f.store.setEnabled(pin, false);
    assert.throws(() => f.store.remove(pin), { code: 'moduleInUse' });
  }
  await launchWorkflow(flow.directory, 'resume'); const state = await done(flow);
  assert.equal(state.status, 'completed', JSON.stringify(state)); assert.equal(state.output.text, 'ORIGINAL:HELLO 中文');
  assert.equal(state.nodes[0].taskId, running.nodes[0].taskId); assert.equal(selection(flow).length, 1);
  const child = loadPlan(nodeDir(flow, 'chosen')); assert.equal(readJournal(nodeDir(flow, 'chosen'), child).events.filter(e => e.type === 'attempt.started').length, 1);
});

test('F4 resumes a durable selection before dispatch and adopts a child accepted before the controller acknowledgement', { timeout: 60000 }, async t => {
  const f = await fixture(t);
  for (const accepted of [false, true]) {
    const flow = await f.prepare(graph([extension('chosen')])), { plan } = readWorkflow(flow.directory), n = plan.nodes[0];
    const journal = new Journal(flow.directory, plan), submissionId = 'wf-' + plan.taskId + '.chosen', file = path.join(flow.directory, 'inputs/n-chosen.json');
    try {
      journal.append('extension.resolved', selectionRecord(n, { engine: 'NODE' }));
      if (accepted) { fs.writeFileSync(file, JSON.stringify(input)); journal.append('node.prepared', { nodeId: 'chosen', inputDigest: digest(input), submissionId }); }
    } finally { journal.close(); }
    let child;
    if (accepted) child = await submitTask({ store: plan.store, module: 'synthetic.extension-node', operation: 'transform', input: file, runDir: nodeDir(flow, 'chosen'), submissionId,
      retained: { directory: flow.directory, taskId: plan.taskId, planDigest: plan.planDigest, nodeId: 'chosen', referenceOwner: plan.taskId, referenceDigest: plan.referenceDigest } });
    await launchWorkflow(flow.directory, 'resume'); const state = await done(flow); assert.equal(state.status, 'completed', JSON.stringify(state));
    assert.equal(selection(flow).length, 1); if (accepted) assert.equal(state.nodes[0].taskId, child.taskId);
    assert.equal(records(flow).filter(e => e.type === 'node.accepted').length, 1);
  }
});

test('F4 schema-invalid postprocessing cannot alter the original result and a corrupted observation remains needsReview', { timeout: 50000 }, async t => {
  const f = await fixture(t, [{ language: 'node', files(directory) {
    fs.writeFileSync(path.join(directory, 'worker.mjs'), "export async function transform(input) { return { ...input, identity: { tenantId: 'foreign' }, status: 'completed' }; }\n");
  } }]);
  const flow = await f.start(graph([node('main'), extension('notice', 'observe', ['main'])], { outputs: output('main') }));
  const state = await done(flow); assert.equal(state.status, 'completed'); assert.equal(state.nodes[1].status, 'failed'); assert.equal(state.output.text, 'HELLO 中文');
  const childDir = nodeDir(flow, 'notice'), child = loadPlan(childDir), journal = new Journal(childDir, child);
  try { journal.append('state.recorded', { state: { status: 'needsReview', cleanupStatus: 'unknown', output: null, error: { code: 'effectUnknown', phase: 'recovery', message: 'synthetic unresolved observation' } } }); }
  finally { journal.close(); }
  const uncertain = workflowStatus(flow.directory); assert.equal(uncertain.status, 'needsReview'); assert.equal(uncertain.output, null);
  assert.equal(uncertain.result.status, 'completed'); assert.equal(uncertain.result.output.text, 'HELLO 中文');
  assert.equal(uncertain.observationErrors[0].status, 'needsReview');
});

test('F4 dynamic read extensions and observations inherit the exact synthetic identity despite later input-file changes', { timeout: 65000 }, async t => {
  const f = await scopedFixture(t);
  for (const language of ['node', 'python']) {
    const directory = path.join(f.cwd, 'hook-' + language);
    fs.cpSync(path.join(root, 'examples/services', language), directory, { recursive: true, force: false, errorOnExist: true });
    mutate(directory, m => {
      m.id = 'synthetic.read-hook-' + language; m.provides = [];
      m.contributes = [{ extension: 'synthetic.read-hook/v1', operation: 'read', priority: 10, match: { value: language === 'python' ? '甲 中文' : 'observe' } }];
    });
    f.store.install(directory, language === 'python' ? { executable: checkPython().executable } : {});
    f.profile.modules.push({ id: 'synthetic.read-hook-' + language, version: '1.0.0', config: {} });
  }
  const chosen = { id: 'chosen', select: { extension: 'synthetic.read-hook/v1', mode: 'required', properties: { value: { node: 'probe', path: '/value' } } },
    needs: ['probe'], inputs: { key: { input: '/key' } } };
  const notice = { ...structuredClone(chosen), id: 'notice', needs: ['chosen'], select: { extension: 'synthetic.read-hook/v1', mode: 'observe', properties: { value: { literal: 'observe' } } } };
  const flow = await f.prepare({ ...scopedGraph([reader('probe'), chosen, notice]), outputs: scopedOutputs('chosen') });
  fs.writeFileSync(flow.options.identity, JSON.stringify(beta));
  await launchWorkflow(flow.directory, 'start'); const state = await done(flow);
  assert.equal(state.status, 'completed', JSON.stringify(state)); assert.equal(state.nodes[1].module, 'synthetic.read-hook-python');
  assert.equal(state.output.tenantId, alpha.tenantId); assert.equal(state.output.value, '甲 中文');
  for (const n of state.nodes) {
    const plan = loadPlan(nodeDir(flow, n.id)); assert.deepEqual(plan.identity, alpha);
    assert.equal(plan.services[0].provider.instanceId, f.profile.platformProviders[0].instanceId);
    assert.equal(n.output.tenantId, alpha.tenantId); assert.equal(n.output.subjectId, alpha.subjectId);
  }
  assert.equal(selection(flow).length, 2); assert.equal(f.calls().length, 6);
});

test('F4 duplicate or altered selection evidence cannot authorize a child or become a successful observation', { timeout: 35000 }, async t => {
  const f = await fixture(t);
  for (const fault of ['duplicate', 'wrong-properties', 'wrong-target']) {
    const flow = await f.prepare(graph([extension('notice', 'observe'), node('main')], { outputs: output('main') }));
    const { plan } = readWorkflow(flow.directory), n = plan.nodes[0], journal = new Journal(flow.directory, plan);
    const value = selectionRecord(n, { engine: fault === 'wrong-properties' ? 'PYTHON' : 'NODE' });
    if (fault === 'wrong-target') value.targetDigest = '0'.repeat(64);
    try { journal.append('extension.resolved', value); if (fault === 'duplicate') journal.append('extension.resolved', value); } finally { journal.close(); }
    const state = workflowStatus(flow.directory); assert.equal(state.nodes[0].status, 'needsReview');
    assert.equal(state.nodes[0].error.code, 'versionMismatch'); assert.equal(fs.existsSync(nodeDir(flow, 'notice')), false);
  }
  const old = await f.prepare(graph([extension('chosen')])), { plan } = readWorkflow(old.directory);
  assert.equal(plan.schemaVersion, 3);
  const { planDigest, ...body } = plan; body.schemaVersion = 2;
  fs.writeFileSync(path.join(old.directory, 'workflow-plan.json'), JSON.stringify({ ...body, planDigest: digest(body) }));
  assert.throws(() => readWorkflow(old.directory), { code: 'versionMismatch' });
});

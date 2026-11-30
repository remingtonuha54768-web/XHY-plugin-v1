import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root } from './helpers.mjs';
import { fixture, graph, node, fromNode, done, successful, input, nodeDir, waitFor } from './workflow-fixture.mjs';
import { workflowStatus, launchWorkflow, cancelWorkflow, readWorkflow } from '../dist/packages/workflow/index.js';
import { submitTask, taskStatus, loadPlan } from '../dist/packages/supervisor/tasks.js';
import { readJournal, Journal } from '../dist/packages/persistence/journal.js';
import { processIdentity } from '../dist/packages/windows-process/index.js';
import { digest } from '../dist/packages/protocol/json.js';

// Persist the same dispatch intent as the controller, then deliberately omit its acknowledgement.
function dispatchIntent(flow, id, value = input) {
  const { plan } = readWorkflow(flow.directory), file = path.join(flow.directory, 'inputs', 'n-' + id + '.json');
  fs.writeFileSync(file, JSON.stringify(value));
  const submissionId = 'wf-' + plan.taskId + '.' + id, journal = new Journal(flow.directory, plan);
  try { journal.append('node.prepared', { nodeId: id, inputDigest: digest(value), submissionId }); } finally { journal.close(); }
  const n = plan.nodes.find(n => n.id === id).target;
  return { store: plan.store, module: n.module, operation: n.operation, input: file, runDir: nodeDir(flow, id), submissionId,
    retained: { directory: flow.directory, taskId: plan.taskId, planDigest: plan.planDigest, nodeId: id, referenceOwner: plan.taskId, referenceDigest: plan.referenceDigest } };
}
async function childDone(directory) {
  const result = await waitFor(() => taskStatus(directory), s => !['running', 'prepared'].includes(s.status));
  if (result.supervisorPid) await waitFor(() => processIdentity(result.supervisorPid, result.supervisorTicks), p => p.state === 'exited');
  return taskStatus(directory);
}

test('F4 real Node/Python DAG uses verified outputs and matches standalone invocation', { timeout: 45000 }, async t => {
  const f = await fixture(t), flow = await f.start(JSON.parse(fs.readFileSync(path.join(root, 'examples/workflow/chain.json'))));
  const result = await done(flow); successful(flow, result);
  const standalone = path.join(f.cwd, 'standalone');
  await submitTask({ store: f.store.root, profile: f.profileFile, module: 'synthetic.transform-node', operation: 'transform', input: f.inputFile, runDir: standalone });
  const direct = await waitFor(() => taskStatus(standalone), s => s.status !== 'running');
  assert.equal(direct.status, 'completed'); assert.deepEqual(direct.output, result.nodes[0].output); assert.equal(direct.artifacts[0].sha256, result.nodes[0].artifacts[0].sha256);
  fs.writeFileSync(path.join(flow.directory, 'workflow-state.json'), '{not-a-cache}'); successful(flow, workflowStatus(flow.directory));
  assert.equal((await launchWorkflow(flow.directory, 'resume')).status, 'completed');

  await waitFor(() => processIdentity(result.supervisorPid, result.supervisorTicks), owner => owner.state === 'exited');
  const { plan } = readWorkflow(flow.directory), journal = readJournal(flow.directory, plan);
  const terminal = journal.events.findLastIndex(event => event.type === 'state.recorded' && event.payload.state.status === 'completed');
  assert.ok(terminal > 0);
  const stale = Buffer.from(journal.events.slice(0, terminal).map(event => JSON.stringify(event) + '\n').join(''));
  const log = path.join(flow.directory, 'journal/events.jsonl'), read = fs.readFileSync;
  let first = true;
  fs.readFileSync = (file, ...args) => {
    if (file === log && first) { first = false; return stale; }
    return read(file, ...args);
  };
  try {
    const observed = workflowStatus(flow.directory);
    successful(flow, observed);
    assert.equal(observed.journal.hash, result.journal.hash);
  } finally { fs.readFileSync = read; }
});

test('F4 preparation rejects cycles, hidden dependencies, incompatible fields and ambiguous providers before launching', { timeout: 20000 }, async t => {
  const f = await fixture(t);
  const cases = [
    graph([node('a', 'node', ['b']), node('b', 'python', ['a'])]),
    graph([node('a'), node('b', 'python', [], fromNode('a'))]),
    graph([node('a'), node('a', 'python')]),
    graph([node('a', 'node', ['missing'])]),
    graph([node('a')], { outputs: { text: { node: 'a', path: '/sourceId' }, sourceId: { input: '/sourceId' } } }),
    graph([node('a', 'node', [], { text: { literal: 3 }, sourceId: { input: '/sourceId' } })]),
  ];
  for (const definition of cases) await assert.rejects(() => f.prepare(definition), e => ['inputInvalid', 'dependencyConflict', 'dependencyUnavailable'].includes(e.code));
  assert.equal(f.store.status().activeReferences, 0);
  delete f.profile.bindings['synthetic.text/v1']; fs.writeFileSync(f.profileFile, JSON.stringify(f.profile));
  await assert.rejects(() => f.prepare(graph([node('a')])), e => e.code === 'dependencyConflict');
});

test('F4 failure blocks only its descendants; an independent Python branch still commits', { timeout: 45000 }, async t => {
  const f = await fixture(t, { node: { fail: true }, python: { delayMs: 5000 } });
  const unrelated = await f.start(graph([node('other-task', 'python')]));
  const flow = await f.start(graph([node('bad'), node('dependent', 'python', ['bad'], fromNode('bad')), node('independent', 'python')]));
  const result = await done(flow); assert.equal(result.status, 'failed');
  assert.deepEqual(result.nodes.map(n => n.status), ['failed', 'blocked', 'completed']); assert.equal(result.nodes[2].output.text, 'HELLO 中文');
  assert.equal(fs.existsSync(nodeDir(flow, 'dependent')), false); assert.equal(result.output, null);
  successful(unrelated, await done(unrelated));
});

test('F4 failFast fences queued nodes after the first failure', { timeout: 45000 }, async t => {
  const f = await fixture(t, { node: { fail: true }, python: { delayMs: 1000 } });
  const flow = await f.start(graph([node('bad'), node('later', 'python')], { maxParallel: 1, failurePolicy: 'failFast' }));
  const result = await done(flow); assert.equal(result.status, 'failed'); assert.deepEqual(result.nodes.map(n => n.status), ['failed', 'blocked']); assert.equal(fs.existsSync(nodeDir(flow, 'later')), false);
});

test('F4 cancellation stops its running nodes and never dispatches waiting descendants', { timeout: 45000 }, async t => {
  const f = await fixture(t, { node: { delayMs: 8000 }, python: { delayMs: 8000 } });
  const flow = await f.start(graph([node('a'), node('b', 'python'), node('waiting', 'node', ['a'], fromNode('a'))]));
  await waitFor(() => workflowStatus(flow.directory), s => s.nodes.filter(n => n.status === 'running').length === 2);
  assert.equal(cancelWorkflow(flow.directory).cancellation, 'requested');
  const result = await done(flow); assert.equal(result.status, 'cancelled'); assert.equal(result.cleanupStatus, 'verified');
  assert.equal(result.nodes.find(n => n.id === 'waiting').status, 'cancelled'); assert.equal(fs.existsSync(nodeDir(flow, 'waiting')), false);
});

test('F4 workflow owner hard exit adopts accepted tasks, retains disabled pins and schedules each node once', { timeout: 60000 }, async t => {
  const f = await fixture(t, { node: { delayMs: 5000 }, python: { prefix: 'P:' } });
  const flow = await f.start(graph([node('a'), node('b', 'python', ['a'], fromNode('a'))], { maxParallel: 1 }));
  const running = await waitFor(() => workflowStatus(flow.directory), s => s.nodes[0].status === 'running' && s.nodes[0].progress?.completed === 1);
  await assert.rejects(() => launchWorkflow(flow.directory, 'resume'), e => e.code === 'storeBusy');
  process.kill(running.supervisorPid); await waitFor(() => processIdentity(running.supervisorPid, running.supervisorTicks), p => p.state === 'exited');
  assert.equal(workflowStatus(flow.directory).status, 'interrupted');
  const firstTask = loadPlan(nodeDir(flow, 'a'));
  for (const pin of f.store.list()) f.store.setEnabled(pin, false);
  fs.writeFileSync(f.profileFile, '{changed-after-prepare}');
  await launchWorkflow(flow.directory, 'resume'); const result = await done(flow); successful(flow, result, { ...input, text: 'P:HELLO 中文' });
  assert.equal(loadPlan(nodeDir(flow, 'a')).taskId, firstTask.taskId);
  for (const n of result.nodes) assert.equal(readJournal(nodeDir(flow, n.id), loadPlan(nodeDir(flow, n.id))).events.filter(e => e.type === 'attempt.started').length, 1);
  assert.equal(readJournal(flow.directory, readWorkflow(flow.directory).plan).events.filter(e => e.type === 'attempt.started').length, 2);
  t.diagnostic(JSON.stringify({ fault: 'workflow-owner-hard-kill', taskId: result.taskId, oldOwner: running.supervisorPid, originalNodeTask: firstTask.taskId,
    resumedOwner: result.supervisorPid, result: result.status, nodeAttempts: result.nodes.map(n => ({ node: n.id, taskId: n.taskId, count: 1 })) }));
});

test('F4 unacknowledged child acceptance and journal tail recover without a second child attempt', { timeout: 45000 }, async t => {
  const f = await fixture(t), flow = await f.prepare(graph([node('a'), node('b', 'python', ['a'], fromNode('a'))]));
  const accepted = await submitTask(dispatchIntent(flow, 'a')); await childDone(nodeDir(flow, 'a'));
  await launchWorkflow(flow.directory, 'resume'); const result = await done(flow); successful(flow, result);
  assert.equal(result.nodes[0].taskId, accepted.taskId);
  let events = readJournal(flow.directory, readWorkflow(flow.directory).plan).events;
  assert.equal(events.find(e => e.type === 'node.accepted' && e.payload.nodeId === 'a').payload.acceptance, 'adopted');
  const journalFile = path.join(flow.directory, 'journal', 'events.jsonl');
  assert.ok(fs.existsSync(journalFile)); fs.appendFileSync(journalFile, Buffer.from('{incomplete-frame'));
  assert.equal(workflowStatus(flow.directory).status, 'needsReview');
  await launchWorkflow(flow.directory, 'resume'); successful(flow, await done(flow));
  for (const n of result.nodes) assert.equal(readJournal(nodeDir(flow, n.id), loadPlan(nodeDir(flow, n.id))).events.filter(e => e.type === 'attempt.started').length, 1);
});

test('F4 corrupted upstream artifact blocks dependents until explicit repair and resume', { timeout: 45000 }, async t => {
  const f = await fixture(t), flow = await f.prepare(graph([node('a'), node('b', 'python', ['a'], fromNode('a'))]));
  const accepted = await submitTask(dispatchIntent(flow, 'a')), child = await childDone(nodeDir(flow, 'a'));
  const artifact = path.join(nodeDir(flow, 'a'), 'artifacts', child.artifacts[0].artifactId), original = fs.readFileSync(artifact);
  fs.writeFileSync(artifact, 'corrupt');
  await launchWorkflow(flow.directory, 'start'); const damaged = await done(flow);
  assert.equal(damaged.status, 'needsReview'); assert.equal(damaged.nodes[1].status, 'blocked'); assert.equal(fs.existsSync(nodeDir(flow, 'b')), false);
  fs.writeFileSync(artifact, original);
  await launchWorkflow(flow.directory, 'resume'); const result = await done(flow); successful(flow, result); assert.equal(result.nodes[0].taskId, accepted.taskId);
  assert.equal(readJournal(nodeDir(flow, 'a'), loadPlan(nodeDir(flow, 'a'))).events.filter(e => e.type === 'attempt.started').length, 1);
});

test('F4 uncertain submission and accepted-but-unstarted child never free capacity or launch again', { timeout: 45000 }, async t => {
  for (const fault of ['after-index', 'after-acceptance']) await t.test(fault, async t => {
    const f = await fixture(t), flow = await f.prepare(graph([node('a'), node('waiting', 'python')], { maxParallel: 1 }));
    const options = dispatchIntent(flow, 'a'), original = fault === 'after-index' ? fs.mkdirSync : fs.openSync;
    const method = fault === 'after-index' ? 'mkdirSync' : 'openSync';
    fs[method] = function (file, ...args) {
      if (path.resolve(String(file)) === (fault === 'after-index' ? nodeDir(flow, 'a') : path.join(nodeDir(flow, 'a'), 'supervisor.log'))) throw Object.assign(new Error('injected local storage interruption'), { code: 'EIO' });
      return original.call(this, file, ...args);
    };
    try { await assert.rejects(() => submitTask(options), e => e.code === 'EIO'); } finally { fs[method] = original; }
    const indexFile = path.join(f.store.root, 'submissions', digest({ submissionId: options.submissionId }) + '.json'), before = fs.readFileSync(indexFile);
    await launchWorkflow(flow.directory, 'resume'); const result = await done(flow);
    assert.equal(result.status, 'needsReview'); assert.equal(result.nodes[0].status, 'needsReview');
    assert.equal(result.nodes[1].status, 'blocked'); assert.equal(result.nodes[1].reason, 'capacity-unknown'); assert.equal(fs.existsSync(nodeDir(flow, 'waiting')), false);
    assert.deepEqual(fs.readFileSync(indexFile), before);
    if (fault === 'after-acceptance') assert.equal(readJournal(nodeDir(flow, 'a'), loadPlan(nodeDir(flow, 'a'))).events.filter(e => e.type === 'attempt.started').length, 0);
    else assert.equal(fs.existsSync(nodeDir(flow, 'a')), false);
  });
});

test('F4 parallel admission overlaps two real workers and holds the third until capacity is released', { timeout: 60000 }, async t => {
  const f = await fixture(t, { node: { delayMs: 5000 }, python: { delayMs: 5000 } });
  const flow = await f.start(graph([node('a'), node('b', 'python'), node('c')]));
  const together = await waitFor(() => workflowStatus(flow.directory), s => s.activeNodes === 2);
  assert.equal(together.nodes[2].status, 'queued'); assert.equal(fs.existsSync(nodeDir(flow, 'c')), false);
  await waitFor(() => { const s = workflowStatus(flow.directory); assert.ok(s.activeNodes <= 2); return s; }, s => s.status !== 'running');
  successful(flow, await done(flow));
});

test('F4 rejects identity and external-effect modules at preparation, without retaining any workflow', { timeout: 25000 }, async t => {
  const f = await fixture(t);
  for (const [suffix, changes] of [['effect', { effect: 'externalWrite', resourceScopes: ['synthetic-resource'] }], ['identity', { identityType: 'association' }]]) {
    const source = path.join(f.cwd, suffix); fs.cpSync(path.join(root, 'examples/workflow/node'), source, { recursive: true });
    const file = path.join(source, 'module.json'), manifest = JSON.parse(fs.readFileSync(file)); manifest.id = 'synthetic.unsupported-' + suffix; manifest.provides = [];
    Object.assign(manifest.operations[0], changes); fs.writeFileSync(file, JSON.stringify(manifest)); f.store.install(source);
    const profile = structuredClone(f.profile); profile.modules.push({ id: manifest.id, version: '1.0.0', config: {} }); fs.writeFileSync(f.profileFile, JSON.stringify(profile));
    const selected = node('a'); selected.select.module = manifest.id;
    await assert.rejects(() => f.prepare(graph([selected])), e => e.code === 'dependencyUnavailable');
    assert.equal(f.store.status().activeReferences, 0);
  }
});

test('F4 never adopts another workflow task even if its plan digest is internally valid', { timeout: 35000 }, async t => {
  const f = await fixture(t), flow = await f.prepare(graph([node('a')]));
  await submitTask(dispatchIntent(flow, 'a')); await childDone(nodeDir(flow, 'a'));
  const file = path.join(nodeDir(flow, 'a'), 'plan.json'), original = fs.readFileSync(file), plan = JSON.parse(original);
  plan.parentWorkflow.nodeId = 'foreign'; delete plan.planDigest; plan.planDigest = digest(plan); fs.writeFileSync(file, JSON.stringify(plan));
  try { await launchWorkflow(flow.directory, 'resume'); const result = await done(flow); assert.equal(result.status, 'needsReview'); assert.equal(result.nodes[0].error.code, 'versionMismatch'); }
  finally { fs.writeFileSync(file, original); }
});

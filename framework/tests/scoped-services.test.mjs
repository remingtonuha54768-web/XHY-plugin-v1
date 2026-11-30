import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fixture, alpha, beta, gamma, baseAuthority, graph, reader, outputs, taskDone, flowDone, successful, waitFor } from './scoped-fixture.mjs';
import { root } from './helpers.mjs';
import { ServiceBroker } from '../dist/packages/services/broker.js';
import { executionServices, identityKey } from '../dist/packages/services/contracts.js';
import { inspect } from '../dist/packages/registry/index.js';
import { submitTask, taskStatus, loadPlan, cancelTask } from '../dist/packages/supervisor/tasks.js';
import { launchWorkflow, workflowStatus } from '../dist/packages/workflow/index.js';
import { startSimulation, stopSimulation, simulationStatus } from '../dist/packages/testkit/fake-transport.js';
import { serviceProvider } from '../dist/packages/testkit/scoped-authority.js';
import { configureIdentities } from '../dist/packages/testkit/scoped-authority.js';
import { initializeSimulation } from '../dist/packages/testkit/fake-write.js';
import { readJournal } from '../dist/packages/persistence/journal.js';
import { createPlatformHost } from '../dist/packages/composition/host.js';

function broker(f, identity = alpha) {
  const module = inspect(path.join(root, 'examples/services/node'));
  const services = executionServices(module.manifest, module.manifest.operations[0], f.store.explain(f.profile).platformServices, identity);
  const events = [], correlation = { runId: randomUUID(), invocationId: randomUUID(), attemptId: randomUUID() };
  return { options: { correlation, identity, services, record: (type, payload) => events.push({ type, payload }) }, events, correlation };
}
test('F4b real Node/Python tasks isolate two tenants and two subjects; artifacts match standalone languages', { timeout: 60000 }, async t => {
  const f = await fixture(t);
  const a = await f.start('node', alpha), b = await f.start('python', beta), c = await f.start('node', gamma);
  const sa = successful(a, await taskDone(a)), sb = successful(b, await taskDone(b), beta, '乙 中文'); successful(c, await taskDone(c), gamma, '丙 中文');
  const d = await f.start('python', alpha), sd = successful(d, await taskDone(d)); assert.equal(sd.artifacts[0].sha256, sa.artifacts[0].sha256);
  assert.notEqual(sa.artifacts[0].sha256, sb.artifacts[0].sha256);
  assert.equal(f.calls().length, 8); assert.equal(new Set(f.calls().map(c => c.identityDigest)).size, 3);
  const plan = loadPlan(a.directory); assert.equal(plan.identity.tenantId, alpha.tenantId); assert.equal(plan.services.length, 2);
  assert.equal(JSON.stringify(plan).includes('token'), false);
  t.diagnostic(JSON.stringify({ scope: 'three-synthetic-identities', serviceCalls: f.calls().length, artifact: sa.artifacts[0].sha256, productionRequests: 0 }));
});
test('F4b missing/real identity, effect mismatch and ambiguous or missing provider stop before acceptance', { timeout: 30000 }, async t => {
  const f = await fixture(t);
  for (const identity of [undefined, { kind: 'association', tenantId: '225', subjectId: '1' }]) {
    const options = f.options('node', identity); await assert.rejects(() => submitTask(options)); assert.equal(fs.existsSync(options.runDir), false);
  }
  const ambiguous = structuredClone(f.profile); ambiguous.platformProviders.push({ ...ambiguous.platformProviders[0], id: 'another-authority' });
  assert.throws(() => f.store.explain(ambiguous), { code: 'dependencyConflict' });
  for (const name of ['synthetic.identity/v1', 'synthetic.request/v1']) ambiguous.bindings[name] = 'another-authority';
  assert.equal(f.store.explain(ambiguous).platformServices['synthetic.identity/v1'].provider.id, 'another-authority');
  const missing = structuredClone(f.profile); delete missing.platformProviders; assert.throws(() => f.store.explain(missing), { code: 'dependencyUnavailable' });
  const module = inspect(path.join(root, 'examples/services/node'));
  assert.throws(() => executionServices(module.manifest, { ...module.manifest.operations[0], effect: 'local' }, f.store.explain(f.profile).platformServices, alpha), { code: 'inputInvalid' });
  assert.equal(f.calls().length, 0);
});
test('F4b handles reject foreign tasks, invocations, attempts, identity spoofing and duplicate requests before send', { timeout: 30000 }, async t => {
  const f = await fixture(t), b = broker(f), service = new ServiceBroker(b.options), handle = service.grants().find(g => g.interface === 'synthetic.request/v1').serviceHandle;
  t.after(() => service.revoke());
  for (const field of ['runId', 'invocationId', 'attemptId']) await assert.rejects(() => service.invoke({ ...b.correlation, [field]: randomUUID() }, handle, randomUUID(), { key: 'greeting' }), { code: 'identityDenied' });
  await assert.rejects(() => service.invoke(b.correlation, randomUUID(), randomUUID(), { key: 'greeting' }), { code: 'identityDenied' });
  await assert.rejects(() => service.invoke(b.correlation, handle, 'spoof', { key: 'greeting', tenantId: beta.tenantId }), { code: 'inputInvalid' });
  assert.equal(f.calls().length, 0);
  const value = await service.invoke(b.correlation, handle, 'once', { key: 'greeting' }); assert.equal(value.value, '甲 中文');
  await assert.rejects(() => service.invoke(b.correlation, handle, 'once', { key: 'greeting' }), { code: 'protocolViolation' });
  assert.equal(f.calls().length, 1); service.revoke();
  await assert.rejects(() => service.invoke(b.correlation, handle, 'new-request', { key: 'greeting' }), { code: 'identityDenied' });
  assert.equal(service.active, 0);
});
test('F4b permission denial fails only its branch and never turns a swallowed service error into success', { timeout: 60000 }, async t => {
  const f = await fixture(t), config = structuredClone(baseAuthority); config.identities[0].allowed = false; f.configure(config);
  const independent = { id: 'local', select: { module: 'synthetic.transform-node', operation: 'transform' }, needs: [], inputs: { text: { literal: 'unaffected' }, sourceId: { literal: '9223372036854775807' } } };
  const definition = graph([reader('denied'), reader('dependent', 'python', ['denied']), independent]); definition.outputs = outputs('denied');
  const flow = await f.startFlow(definition), other = await f.startFlow(graph([reader('healthy', 'python')]), beta);
  const failed = await flowDone(flow), healthy = await flowDone(other);
  assert.equal(failed.status, 'failed'); assert.equal(failed.nodes.find(n => n.id === 'denied').error.code, 'identityDenied');
  assert.equal(failed.nodes.find(n => n.id === 'dependent').status, 'blocked'); assert.equal(failed.nodes.find(n => n.id === 'local').status, 'completed');
  assert.equal(healthy.status, 'completed'); assert.equal(healthy.output.value, '乙 中文');
  const ignored = await f.start('node', alpha, { 'synthetic.reader-node': { ignoreServiceError: true } });
  assert.equal((await taskDone(ignored)).status, 'failed'); assert.equal(taskStatus(ignored.directory).output, null);
  assert.equal(f.calls().filter(c => c.identityDigest === identityKey(alpha)).length, 2);
});
test('F4b real workflow fixes identity/provider/config, adopts original tasks after controller exit', { timeout: 60000 }, async t => {
  const f = await fixture(t), flow = await f.prepare(graph([reader('first'), reader('next', 'python', ['first'], { key: { node: 'first', path: '/key' } })]), alpha,
    { 'synthetic.reader-node': { delayMs: 2000 } });
  await launchWorkflow(flow.directory, 'start');
  const running = await waitFor(() => workflowStatus(flow.directory), s => s.nodes?.some(n => n.id === 'first' && n.status === 'running'));
  process.kill(running.supervisorPid); await waitFor(() => workflowStatus(flow.directory), s => s.status === 'interrupted');
  fs.writeFileSync(flow.options.identity, JSON.stringify(beta));
  const changed = structuredClone(f.profile); changed.platformProviders[0].instanceId = randomUUID(); fs.writeFileSync(flow.options.profile, JSON.stringify(changed));
  const oldTaskId = running.nodes[0].taskId;
  await launchWorkflow(flow.directory, 'resume'); const state = await flowDone(flow);
  assert.equal(state.status, 'completed', JSON.stringify(state)); assert.equal(state.output.value, '甲 中文'); assert.equal(state.nodes[0].taskId, oldTaskId);
  for (const n of state.nodes) successful({ directory: path.join(flow.directory, 'nodes', 'n-' + n.id) }, taskStatus(path.join(flow.directory, 'nodes', 'n-' + n.id)));
  assert.equal(f.calls().length, 4);
});
test('F4b dead/restarted provider cannot acquire old handles or frozen workflow; new explicit binding works', { timeout: 60000 }, async t => {
  const f = await fixture(t), flow = await f.prepare(graph([reader('read')]));
  const b = broker(f), service = new ServiceBroker(b.options), handle = service.grants()[0].serviceHandle;
  t.after(() => service.revoke());
  const before = simulationStatus(f.service.directory); process.kill(before.pid);
  await waitFor(() => simulationStatus(f.service.directory), s => s.status === 'stopped');
  await startSimulation(f.service.directory);
  await assert.rejects(() => service.invoke(b.correlation, handle, 'old', {}), { code: 'versionMismatch' });
  await launchWorkflow(flow.directory, 'start'); const state = await flowDone(flow); assert.equal(state.status, 'failed'); assert.equal(f.calls().length, 0);
  const fresh = structuredClone(f.profile); fresh.platformProviders = [serviceProvider(f.service.directory, 'synthetic-authority')];
  const task = await f.start('python', alpha, {}, fresh); successful(task, await taskDone(task)); assert.equal(f.calls().length, 2);
});
test('F4b cancelled in-flight read revokes handles and unblocks another identity without replay', { timeout: 60000 }, async t => {
  const f = await fixture(t), config = structuredClone(baseAuthority); config.identities[0].fault = 'stall'; f.configure(config);
  const a = await f.start('node'), b = await f.start('python', beta);
  await waitFor(() => f.calls().filter(c => c.identityDigest === identityKey(alpha)).length, n => n === 1);
  await cancelTask(a.directory); const stopped = await taskDone(a); assert.equal(stopped.status, 'cancelled'); assert.equal(stopped.output, null);
  successful(b, await taskDone(b), beta, '乙 中文'); assert.equal(f.calls().length, 3);
  const events = readJournal(a.directory, loadPlan(a.directory)).events; assert.equal(events.filter(e => e.type === 'service.revoked').length, 1);
});
test('F4b Cordis disposal aborts pending services, releases registrations and can be enabled again', { timeout: 30000 }, async t => {
  const f = await fixture(t), config = structuredClone(baseAuthority); config.identities[0].fault = 'stall'; f.configure(config);
  const host = await createPlatformHost([{ id: 'broker', url: new URL('../dist/packages/services/provider.js', import.meta.url).href }]); t.after(() => host.close());
  await host.load('broker'); const b = broker(f), service = host.ctx.serviceBroker.create(b.options), handle = service.grants()[0].serviceHandle;
  const pending = assert.rejects(() => service.invoke(b.correlation, handle, 'pending', {}));
  await waitFor(() => f.calls().length, n => n === 1); await host.unload('broker'); await pending;
  assert.equal(service.closed, true); assert.equal(service.active, 0); assert.equal(host.ctx.get('serviceBroker'), undefined);
  await host.load('broker'); const next = host.ctx.serviceBroker.create(broker(f, beta).options); assert.equal(next.closed, false); host.ctx.serviceBroker.release(next);
  assert.equal(next.closed, true);
});
test('F4b built CLI exposes only synthetic provider metadata, executes and queries the same task', { timeout: 40000 }, async t => {
  const f = await fixture(t), cli = path.join(root, 'dist/apps/cli/main.js');
  const invoke = args => { const result = spawnSync(process.execPath, [cli, ...args], { cwd: f.cwd, encoding: 'utf8', windowsHide: true, timeout: 20000 }); assert.equal(result.status, 0, result.stderr); return { text: result.stdout, value: JSON.parse(result.stdout) }; };
  const provider = invoke(['simulation', 'provider', '--directory', f.service.directory, '--id', 'cli-provider']); assert.equal(provider.text.includes('token'), false); assert.equal(provider.value.kind, 'synthetic-read');
  const options = f.options('node', alpha);
  const args = ['task', 'submit', ...Object.entries({ store: options.store, profile: options.profile, module: options.module, operation: options.operation, input: options.input, 'run-dir': options.runDir, identity: options.identity }).flatMap(([k, v]) => ['--' + k, v])];
  invoke(args); const task = { directory: options.runDir }; successful(task, await taskDone(task));
  assert.equal(invoke(['task', 'status', '--run-dir', task.directory]).value.status, 'completed');
});

test('F4b request timeout revokes only the failed handle; independent identity completes without retry', { timeout: 45000 }, async t => {
  const f = await fixture(t), config = structuredClone(baseAuthority); config.identities[0].fault = 'stall'; f.configure(config);
  const a = await f.start('python'), b = await f.start('node', beta);
  const failed = await taskDone(a); assert.equal(failed.status, 'failed'); assert.equal(failed.error.code, 'dependencyUnavailable'); assert.equal(failed.output, null);
  successful(b, await taskDone(b), beta, '乙 中文'); assert.equal(f.calls().filter(c => c.identityDigest === identityKey(alpha)).length, 1);
});
test('F4b shared service process hard exit stops dependent reads while an unrelated local task delivers', { timeout: 45000 }, async t => {
  const f = await fixture(t), config = structuredClone(baseAuthority); config.identities[0].fault = 'stall'; f.configure(config);
  const read = await f.start('node'); await waitFor(() => f.calls().length, n => n === 1);
  const localOptions = f.options('node', undefined, { 'synthetic.transform-node': { delayMs: 500 } });
  localOptions.module = 'synthetic.transform-node'; localOptions.operation = 'transform'; localOptions.input = f.write('local-input', { text: 'independent', sourceId: '9223372036854775807' });
  await submitTask(localOptions); const local = { directory: localOptions.runDir };
  const authority = simulationStatus(f.service.directory); process.kill(authority.pid);
  assert.equal((await taskDone(read)).status, 'failed'); const healthy = await taskDone(local);
  assert.equal(healthy.status, 'completed'); assert.equal(healthy.output.text, 'INDEPENDENT'); assert.equal(healthy.cleanupStatus, 'verified'); assert.equal(healthy.artifacts.length, 1);
  assert.equal(f.calls().length, 1);
  t.diagnostic(JSON.stringify({ fault: 'scoped-authority-hard-kill', dependent: taskStatus(read.directory).status, independent: healthy.status, calls: 1, retry: false }));
});
test('F4b broker bounds concurrent requests and disposal cleans every pending channel', { timeout: 30000 }, async t => {
  const f = await fixture(t), config = structuredClone(baseAuthority); config.identities[0].fault = 'stall'; f.configure(config);
  const b = broker(f); b.options.services = b.options.services.map((s, i) => i ? s : { ...s, scope: 'task' });
  const service = new ServiceBroker(b.options), handle = service.grants()[0].serviceHandle; t.after(() => service.revoke());
  const pending = Array.from({ length: 4 }, (_, i) => assert.rejects(() => service.invoke(b.correlation, handle, 'request-' + i, {})));
  await waitFor(() => f.calls().length, n => n === 4);
  await assert.rejects(() => service.invoke(b.correlation, handle, 'excess', {}), { code: 'resourceExceeded' });
  service.revoke(); await Promise.all(pending); assert.equal(service.active, 0); assert.equal(f.calls().length, 4);
});

test('F4b switching two actual providers changes no consumer code and cannot change an existing workflow binding', { timeout: 50000 }, async t => {
  const f = await fixture(t), retained = await f.prepare(graph([reader('original')]));
  const second = initializeSimulation(path.join(f.cwd, 'second-authority')), config = structuredClone(baseAuthority);
  config.identities[0].data.greeting = '新提供者'; configureIdentities(second.directory, f.write('second-identities', config));
  await startSimulation(second.directory);
  try {
    const next = structuredClone(f.profile); next.platformProviders.push(serviceProvider(second.directory, 'replacement'));
    for (const name of ['synthetic.identity/v1', 'synthetic.request/v1']) next.bindings[name] = 'replacement';
    const task = await f.start('python', alpha, {}, next); successful(task, await taskDone(task), alpha, '新提供者');
    await launchWorkflow(retained.directory, 'start'); assert.equal((await flowDone(retained)).output.value, '甲 中文');
    assert.equal(loadPlan(task.directory).services[0].provider.id, 'replacement');
  } finally { await stopSimulation(second.directory); }
});

test('F4b supervisor hard exit preserves unanswered read evidence and duplicate submission never restarts it', { timeout: 45000 }, async t => {
  const f = await fixture(t), config = structuredClone(baseAuthority); config.identities[0].fault = 'stall'; f.configure(config);
  const task = await f.start('node'); await waitFor(() => f.calls().length, n => n === 1);
  const running = taskStatus(task.directory); process.kill(running.supervisorPid);
  const failed = await taskDone(task); assert.equal(failed.status, 'failed'); assert.equal(failed.serviceRequests, 1); assert.equal(failed.serviceUnanswered, 1); assert.equal(failed.output, null);
  const duplicate = await submitTask(task.options); assert.equal(duplicate.duplicate, true); assert.equal(duplicate.taskId, failed.taskId); assert.equal(f.calls().length, 1);
  const other = await f.start('python', beta); successful(other, await taskDone(other), beta, '乙 中文');
  assert.equal(readJournal(task.directory, loadPlan(task.directory)).events.filter(e => e.type === 'attempt.started').length, 1);
});

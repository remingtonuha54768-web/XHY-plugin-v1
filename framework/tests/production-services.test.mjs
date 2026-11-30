import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ServiceBroker } from '../dist/packages/services/broker.js';
import { invoiceApprovalContext, invoiceApprovalTarget, invoiceEffectId, invoiceWriteContract } from '../dist/packages/services/invoice-mark.js';
import { issueWriteApproval, writeApprovalEnv } from '../dist/packages/services/write-approvals.js';
import { executionServices, checkIdentity, checkProvider } from '../dist/packages/services/contracts.js';
import {
  signAdminParams,
  genAdminSignStr,
  buildAdminRequest,
  parseLosslessJson,
  signCosV5,
  registerAdminTransport,
  resetAdminTransport,
} from '../dist/packages/services/xhy-admin.js';
import { compileProfile } from '../dist/packages/composition/profile.js';
import { inspect } from '../dist/packages/registry/index.js';
import { ModuleStore } from '../dist/packages/registry/store.js';
import { durableWrite } from '../dist/packages/registry/storage.js';
import { frameworkDigest } from '../dist/packages/runtime/framework.js';
import { unresolvedEffects, effectReceipts } from '../dist/packages/persistence/effects.js';
import { Journal, projectJournal } from '../dist/packages/persistence/journal.js';
import { processIdentity } from '../dist/packages/windows-process/index.js';
import { digest } from '../dist/packages/protocol/json.js';
import { submitTask, submissionStatus, taskStatus } from '../dist/packages/supervisor/tasks.js';
import { reconcileTask } from '../dist/packages/supervisor/reconcile.js';

const FAKE_SESSION = {
  schema: 1,
  shId: '225',
  branchId: '0',
  adminId: '6730324780572664537',
  token: 'secret-bearer-token-value-123456',
  zToken: 'secret-z-token-value-789012',
  version: '5.10.0.1110.1820',
  chamberName: '测试协会',
  cookies: [
    { name: 'sid', value: 'cookie-secret-99999999', domain: 'www.shanghuiyi.com', path: '/', expires: -1 },
    { name: 'flag', value: '1', domain: 'www.shanghuiyi.com', path: '/', expires: -1 },
  ],
};

function makeProvider() {
  return checkProvider({
    id: 'xhy-admin-prod',
    kind: 'xhy-admin',
    origin: 'https://www.shanghuiyi.com',
    sessionDir: path.resolve(os.tmpdir(), 'xhy-fake-sessions'),
    protectScript: path.resolve(os.tmpdir(), 'fake-protect.ps1'),
    frameworkDigest: frameworkDigest(),
    timeoutMs: 15000,
  });
}

function makeNativeModule(dir, { effect = 'externalRead', requires, id = 'native.test-mod', operation = 'run',
  inputSchema = { type: 'object', additionalProperties: false, properties: {} } }) {
  fs.mkdirSync(path.join(dir, 'schemas'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'worker.mjs'), 'export async function run() { return { ok: true }; }\n');
  fs.writeFileSync(path.join(dir, 'selftest.mjs'), 'console.log("ok");\n');
  fs.writeFileSync(path.join(dir, 'schemas/in.json'), JSON.stringify(inputSchema));
  fs.writeFileSync(path.join(dir, 'schemas/out.json'), JSON.stringify({ type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } }));
  fs.writeFileSync(path.join(dir, 'module.json'), JSON.stringify({
    manifestVersion: 1,
    id,
    version: '1.0.0',
    hostApi: '^1.0.0',
    kind: 'business',
    runtime: { kind: 'node', entry: 'worker.mjs', version: '>=24.0.0' },
    provides: [{ interface: 'native.test/v1', operation, version: '1.0.0' }],
    requires,
    operations: [{
      id: operation,
      inputSchema: 'schemas/in.json',
      outputSchema: 'schemas/out.json',
      effect,
      identityType: 'association',
      executor: 'isolated',
      resourceScopes: effect === 'externalWrite' ? ['member-pool'] : [],
      retryPolicy: 'never',
    }],
    contributes: [],
    limits: { timeoutMs: 30000, memoryMiB: 256, maxProcesses: 4, maxParallel: 1 },
    tests: { entry: 'selftest.mjs' },
  }));
  return inspect(dir);
}

test('xhy-admin signing matches sign.cjs reference vectors (including empty values and emoji)', () => {
  const input = { shId: '216', page: 1, size: 100, keyword: '', memberType: 2, searchCondition: [] };
  assert.equal(signAdminParams(input, 1789881252901, 'KKFSn7jU').sign, '80716e67124acf6d9aec7710b7967194');
  assert.equal(genAdminSignStr({ empty: [], zero: 0, no: false, text: '  ', obj: {}, none: null }), 'no=false&obj={}&zero=0');
  assert.equal(genAdminSignStr({ x: '😀' }), 'x=%F0%9F%98%80');
  const parsed = parseLosslessJson('{"userId":9223372036854775807,"small":42}');
  assert.equal(parsed.userId, '9223372036854775807');
  assert.equal(parsed.small, 42);
});

test('xhy-admin provider compiles in Profile, binds association services, and enforces origin/scope', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-prod-svc-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const provider = makeProvider();
  const mod = makeNativeModule(path.join(tmp, 'mod'), {
    effect: 'externalRead',
    requires: [
      { interface: 'xhy.identity/v1', version: '^1.0.0', optional: false, scope: 'identity' },
      { interface: 'xhy.admin.read/v1', version: '^1.0.0', optional: false, scope: 'identity' },
    ],
  });
  const profile = {
    schemaVersion: 1,
    id: 'prod-read-profile',
    platformProviders: [provider],
    modules: [{ id: 'native.test-mod', version: '1.0.0', config: {} }],
    bindings: {},
  };
  const compiled = compileProfile(profile, [mod]);
  assert.equal(compiled.platformServices['xhy.admin.read/v1'].provider.id, 'xhy-admin-prod');
  assert.equal(compiled.platformServices['xhy.identity/v1'].provider.kind, 'xhy-admin');
  const identity = checkIdentity({ kind: 'association', shId: '225', branchId: '0', adminId: '6730324780572664537' });
  const bound = executionServices(mod.manifest, mod.manifest.operations[0], compiled.platformServices, identity, compiled.services);
  assert.equal(bound.length, 2);

  // Rejects missing association identity, synthetic identity, or foreign origin
  assert.throws(() => executionServices(mod.manifest, mod.manifest.operations[0], compiled.platformServices, undefined, {}), { code: 'identityDenied' });
  assert.throws(() => executionServices(mod.manifest, mod.manifest.operations[0], compiled.platformServices, { kind: 'synthetic', tenantId: 'a', subjectId: 'b' }, {}), { code: 'identityDenied' });
  assert.throws(() => checkProvider({ ...provider, origin: 'https://evil.example' }), { code: 'inputInvalid' });
  assert.throws(() => buildAdminRequest(FAKE_SESSION, 'json', '/user/list', { shId: '999' }), { code: 'identityDenied' });
});

test('ServiceBroker executes xhy.identity/v1 and xhy.admin.read/v1 with lossless IDs and secret redaction', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-prod-read-'));
  t.after(() => { resetAdminTransport(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const provider = makeProvider();
  const mod = makeNativeModule(path.join(tmp, 'mod'), {
    effect: 'externalRead',
    requires: [
      { interface: 'xhy.identity/v1', version: '^1.0.0', optional: false, scope: 'identity' },
      { interface: 'xhy.admin.read/v1', version: '^1.0.0', optional: false, scope: 'identity' },
    ],
  });
  const compiled = compileProfile({ schemaVersion: 1, id: 'p', platformProviders: [provider], modules: [{ id: 'native.test-mod', version: '1.0.0', config: {} }], bindings: {} }, [mod]);
  const identity = checkIdentity({ kind: 'association', shId: '225', branchId: '0', adminId: '6730324780572664537' });
  const services = executionServices(mod.manifest, mod.manifest.operations[0], compiled.platformServices, identity, compiled.services);

  const seenRequests = [];
  registerAdminTransport({
    loadSession: () => FAKE_SESSION,
    fetcher: async (url, init) => {
      seenRequests.push({ url, init });
      return {
        ok: true,
        status: 200,
        text: async () => '{"errno":0,"data":{"total":1,"list":[{"userId":9223372036854775807,"leaked":"secret-bearer-token-value-123456","flag":"1","token":"raw-secret"}]}}',
      };
    },
  });

  const events = [];
  const correlation = { runId: randomUUID(), invocationId: randomUUID(), attemptId: randomUUID() };
  const broker = new ServiceBroker({ correlation, identity, services, record: (type, payload) => events.push({ type, payload }) });
  t.after(() => broker.revoke());

  const idHandle = broker.grants().find(g => g.interface === 'xhy.identity/v1').serviceHandle;
  const readHandle = broker.grants().find(g => g.interface === 'xhy.admin.read/v1').serviceHandle;

  const who = await broker.invoke(correlation, idHandle, 'req-id', {});
  assert.deepEqual(who, { shId: '225', branchId: '0', adminId: '6730324780572664537', chamberName: '测试协会', version: '5.10.0.1110.1820' });
  assert.equal(JSON.stringify(who).includes('secret-bearer'), false);

  const readRes = await broker.invoke(correlation, readHandle, 'req-read', { method: 'json', path: '/user/manage/getPersonList', params: { page: 1, size: 1 } });
  assert.equal(seenRequests.length, 1);
  assert.equal(seenRequests[0].url, 'https://www.shanghuiyi.com/admin/user/manage/getPersonList');
  assert.equal(seenRequests[0].init.headers.Authorization, 'Bearer secret-bearer-token-value-123456');
  assert.equal(readRes.data.list[0].userId, '9223372036854775807');
  assert.equal(readRes.data.list[0].leaked, '[REDACTED]');
  assert.equal(readRes.data.list[0].token, '[REDACTED]');
  assert.equal(readRes.data.list[0].flag, '1'); // short cookie value must not corrupt normal data

  // Cross-association shId rejected before sending
  await assert.rejects(() => broker.invoke(correlation, readHandle, 'req-foreign', { method: 'json', path: '/user/manage/getPersonList', params: { shId: '999' } }), { code: 'identityDenied' });
  assert.equal(seenRequests.length, 1);
});

test('ServiceBroker xhy.admin.write/v1 records durable receipts, blocks replay, and preserves unknown on network failure', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-prod-write-'));
  t.after(() => { resetAdminTransport(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const provider = makeProvider();
  const mod = makeNativeModule(path.join(tmp, 'mod'), {
    effect: 'externalWrite',
    requires: [
      { interface: 'xhy.admin.write/v1', version: '^1.0.0', optional: false, scope: 'identity' },
    ],
  });
  const compiled = compileProfile({ schemaVersion: 1, id: 'pw', platformProviders: [provider], modules: [{ id: 'native.test-mod', version: '1.0.0', config: {} }], bindings: {} }, [mod]);
  const identity = checkIdentity({ kind: 'association', shId: '225', branchId: '0', adminId: '6730324780572664537' });
  const services = executionServices(mod.manifest, mod.manifest.operations[0], compiled.platformServices, identity, compiled.services);

  // Case A: accepted write -> effect.prepared + effect.authorized + effect.receipt + effect.closed
  let mode = 'accept';
  let calls = 0;
  registerAdminTransport({
    loadSession: () => FAKE_SESSION,
    fetcher: async () => {
      calls++;
      if (mode === 'network-drop') throw new Error('ECONNRESET');
      if (mode === 'reject') return { ok: true, status: 200, text: async () => '{"errno":500,"errmsg":"字段重名"}' };
      return { ok: true, status: 200, text: async () => '{"errno":0,"data":{"id":14277477152018432}}' };
    },
  });

  const eventsA = [];
  const corrA = { runId: randomUUID(), invocationId: randomUUID(), attemptId: randomUUID() };
  const brokerA = new ServiceBroker({ correlation: corrA, identity, services, record: (type, payload) => eventsA.push({ type, payload, eventHash: '0'.repeat(64) }) });
  const writeHandleA = brokerA.grants()[0].serviceHandle;

  const ok = await brokerA.invokeService(corrA, writeHandleA, 'w1', { method: 'json', path: '/form/save', params: { label: 'test' } }, 'eff-1');
  assert.equal(ok.error, undefined);
  assert.equal(ok.output.data.id, '14277477152018432');
  assert.equal(ok.receipt.outcome, 'accepted');
  assert.equal(ok.receipt.verification, 'not_run');
  assert.equal(unresolvedEffects(eventsA).length, 0);
  // Replay with same effectId must be rejected before fetch
  await assert.rejects(() => brokerA.invokeService(corrA, writeHandleA, 'w2', { method: 'json', path: '/form/save', params: { label: 'test' } }, 'eff-1'), { code: 'protocolViolation' });
  assert.equal(calls, 1);

  // Pre-send cross-shId mismatch returns not_sent without calling fetch
  const foreign = await brokerA.invokeService(corrA, writeHandleA, 'w3', { method: 'json', path: '/form/save', params: { shId: '999' } }, 'eff-foreign');
  assert.equal(foreign.receipt.outcome, 'not_sent');
  assert.equal(foreign.error.code, 'identityDenied');
  assert.equal(calls, 1);
  brokerA.revoke();

  // Case B: network failure leaves effect unclosed (unresolvedEffects === 1) -> needsReview, never retries
  mode = 'network-drop';
  const eventsB = [];
  const corrB = { runId: randomUUID(), invocationId: randomUUID(), attemptId: randomUUID() };
  const brokerB = new ServiceBroker({ correlation: corrB, identity, services, record: (type, payload) => eventsB.push({ type, payload, eventHash: '0'.repeat(64) }) });
  const writeHandleB = brokerB.grants()[0].serviceHandle;
  const dropped = await brokerB.invokeService(corrB, writeHandleB, 'w-drop', { method: 'json', path: '/form/save', params: { label: 'drop' } }, 'eff-drop');
  assert.equal(dropped.receipt.outcome, 'unknown');
  assert.equal(dropped.receipt.verification, 'not_run');
  assert.equal(unresolvedEffects(eventsB).length, 1);
  assert.equal(effectReceipts(eventsB)[0].outcome, 'unknown');
  assert.equal(calls, 2);
  brokerB.revoke();

  // Case C: explicit backend rejection closes effect as rejected (not unknown)
  mode = 'reject';
  const eventsC = [];
  const corrC = { runId: randomUUID(), invocationId: randomUUID(), attemptId: randomUUID() };
  const brokerC = new ServiceBroker({ correlation: corrC, identity, services, record: (type, payload) => eventsC.push({ type, payload, eventHash: '0'.repeat(64) }) });
  const writeHandleC = brokerC.grants()[0].serviceHandle;
  const rejected = await brokerC.invokeService(corrC, writeHandleC, 'w-rej', { method: 'json', path: '/form/save', params: { label: 'dup' } }, 'eff-rej');
  assert.equal(rejected.receipt.outcome, 'rejected');
  assert.equal(rejected.error.code, 'inputInvalid');
  assert.equal(unresolvedEffects(eventsC).length, 0);
  brokerC.revoke();
});

test('invoice writes recheck live orders and require a fresh chat approval bound to the exact submission', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-invoice-approval-'));
  t.after(() => { resetAdminTransport(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const provider = makeProvider();
  const { shId, branchId, adminId } = FAKE_SESSION;
  const identity = checkIdentity({ kind: 'association', shId, branchId, adminId });
  const services = ['write', 'read'].map(operation => ({ provider, interface: `xhy.admin.${operation}/v1`, operation,
    effect: operation === 'write' ? 'externalWrite' : 'externalRead', serviceVersion: '1.0.0', source: 'platform', scope: 'identity' }));
  const orderId = '9223372036854775801';
  const currentOrders = [
    { id: orderId, outTradeNo: 'NO_INVOICE', payStatus: 1, invoiceStatus: '-1', shId, branchId },
    { id: '22', outTradeNo: 'PENDING', payStatus: 1, invoiceStatus: 0, shId, branchId },
  ];
  const invoiceSelection = [
    { notifyId: orderId, outTradeNo: 'NO_INVOICE', invoiceStatus: -1 },
    { notifyId: '22', outTradeNo: 'PENDING', invoiceStatus: 0 },
  ];
  const batch = { method: 'form', path: '/pay_notify/batchInvoice', params: { shId, notifyIds: '22,' + orderId }, invoiceSelection };
  const submissionId = 'fixture-invoice';
  const taskInput = { target: { shId, branchId }, identity: { adminId }, args: { outTradeNos: ['NO_INVOICE', 'PENDING'], dryRun: false } };
  const binding = { ...invoiceApprovalContext(submissionId, FAKE_SESSION, taskInput), ...invoiceApprovalTarget(FAKE_SESSION, invoiceSelection) };
  const directory = path.join(tmp, 'approvals');
  const approval = issueWriteApproval(directory, binding);
  let trace = [];
  registerAdminTransport({
    loadSession: () => FAKE_SESSION,
    fetcher: async (url, init) => {
      if (new URL(url).pathname.endsWith('/pay_notify/orderList')) {
        const params = JSON.parse(init.body);
        trace.push('read:' + params.outTradeNo);
        assert.equal(params.shId, shId);
        const list = currentOrders.filter(order => order.outTradeNo === params.outTradeNo);
        return { ok: true, status: 200, text: async () => JSON.stringify({ errno: 0, data: { list, total: list.length } }) };
      }
      const params = new URLSearchParams(init.body);
      trace.push('write:' + params.get('notifyIds'));
      assert.equal(params.get('shId'), shId);
      assert.equal(params.has('invoiceSelection'), false);
      for (const row of currentOrders) if (params.get('notifyIds').split(',').includes(row.id)) row.invoiceStatus = 1;
      return { ok: true, status: 200, text: async () => '{"errno":0,"data":{}}' };
    },
  });
  const invoke = async (input, { write = { contract: invoiceWriteContract, submissionId, input: taskInput }, invocationSignal } = {}) => {
    trace = [];
    const events = [];
    const correlation = { runId: randomUUID(), invocationId: randomUUID(), attemptId: randomUUID() };
    const broker = new ServiceBroker({
      correlation, identity, services, invocationSignal,
      invoiceWrite: write,
      record: (type, payload) => events.push({ type, payload }),
    });
    try {
      const result = await broker.invokeService(correlation, broker.grants()[0].serviceHandle, 'write', input, invoiceEffectId);
      return { ...result, events };
    } finally { broker.revoke(); }
  };
  const noSend = result => {
    assert.equal(result.receipt.outcome, 'not_sent');
    assert.equal(trace.some(entry => entry.startsWith('write:')), false);
    assert.equal(result.events.some(event => event.type === 'effect.prepared'), false);
  };

  const missing = await invoke({ method: batch.method, path: batch.path, params: batch.params });
  noSend(missing);
  assert.match(missing.output.reason, /预检订单范围/);
  assert.deepEqual(trace, []);
  noSend(await invoke({ ...batch, params: { shId, notifyIds: orderId } }));

  const mismatched = await invoke({ ...batch, invoiceSelection: [{ ...invoiceSelection[0], invoiceStatus: 0 }, invoiceSelection[1]] });
  noSend(mismatched);
  assert.equal(mismatched.output.status, 'blocked');
  assert.deepEqual(trace, ['read:NO_INVOICE']);

  const denied = await invoke(batch);
  noSend(denied);
  assert.match(denied.output.reason, /对话中授权/);
  assert.deepEqual(trace, []);

  const withoutContract = await invoke(batch, { write: null });
  noSend(withoutContract);
  assert.equal(withoutContract.error.code, 'identityDenied');

  const abort = new AbortController();
  abort.abort();
  const write = { contract: invoiceWriteContract, submissionId, input: taskInput, approval };
  noSend(await invoke(batch, { write, invocationSignal: abort.signal }));
  assert.deepEqual(trace, []);
  noSend(await invoke(batch, { write: { ...write, submissionId: 'other-submission' } }));
  noSend(await invoke(batch, { write: { ...write, input: { ...taskInput, args: { ...taskInput.args, batchKey: 'changed' } } } }));
  noSend(await invoke(batch, { write: { ...write, approval: issueWriteApproval(directory, binding, Date.now() - 300_001) } }));
  noSend(await invoke(batch, { write: { ...write, approval: issueWriteApproval(directory, { ...binding, canonicalParamsDigest: '0'.repeat(64) }) } }));

  currentOrders[1].payStatus = 0;
  const changed = await invoke(batch, { write });
  noSend(changed);
  assert.match(changed.output.reason, /发送前未能确认/);
  assert.deepEqual(trace, ['read:NO_INVOICE', 'read:PENDING']);
  currentOrders[1].payStatus = 1;
  currentOrders[0].invoiceStatus = 0;
  const changedInvoice = await invoke({ ...batch, invoiceSelection: [{ ...invoiceSelection[0], invoiceStatus: 0 }, invoiceSelection[1]] },
    { write });
  noSend(changedInvoice);
  assert.match(changedInvoice.output.reason, /身份、目标、契约或参数不匹配/);
  currentOrders[0].invoiceStatus = '-1';

  const approved = await invoke(batch, { write });
  assert.equal(approved.receipt.outcome, 'accepted');
  assert.equal(approved.receipt.verification, 'passed');
  assert.deepEqual(trace, ['read:NO_INVOICE', 'read:PENDING', 'write:22,' + orderId, 'read:NO_INVOICE', 'read:PENDING']);
  assert.equal(approved.events.find(event => event.type === 'effect.receipt').payload.receipt.verification, 'not_run');
  assert.equal(approved.events.find(event => event.type === 'effect.verified').payload.receipt.verification, 'passed');
  assert.equal(approved.events.find(event => event.type === 'effect.authorized').payload.invoiceApproval, 'dsh-chat');
  const used = JSON.parse(fs.readFileSync(path.join(directory, approval.approvalId + '.used.json')));
  assert.equal(used.approvalId, approval.approvalId);
  assert.equal(used.recordDigest, approval.recordDigest);
  assert.ok(used.usedAt >= Date.now() - 300_000);

  currentOrders[0].invoiceStatus = '-1';
  currentOrders[1].invoiceStatus = 0;
  const reused = await invoke(batch, { write });
  noSend(reused);
  assert.match(reused.output.reason, /已消费/);

  const pending = await invoke({ ...batch, params: { shId, notifyIds: '22' }, invoiceSelection: [invoiceSelection[1]] },
    { write: { contract: invoiceWriteContract, submissionId, input: { ...taskInput, args: { notifyIds: ['22'], dryRun: false } } } });
  assert.equal(pending.receipt.outcome, 'accepted');
  assert.deepEqual(trace, ['read:PENDING', 'write:22', 'read:PENDING']);
  assert.equal(pending.events.find(event => event.type === 'effect.authorized').payload.invoiceApproval, undefined);
});

test('two independent processes cannot consume the same persisted authorization', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-approval-race-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const binding = { ...invoiceApprovalContext('approval-race', FAKE_SESSION, {}),
    ...invoiceApprovalTarget(FAKE_SESSION, [{ notifyId: '22', outTradeNo: 'PENDING', invoiceStatus: -1 }]) };
  const ref = issueWriteApproval(path.join(tmp, 'approvals'), binding);
  const uri = new URL('../dist/packages/services/write-approvals.js', import.meta.url).href;
  const script = `import { consumeWriteApproval } from ${JSON.stringify(uri)};
    const { ref, binding, taskId } = JSON.parse(process.argv[1]);
    try { consumeWriteApproval(ref, binding, taskId); console.log('used'); }
    catch (error) { console.log(error.code); }`;
  const run = taskId => promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, JSON.stringify({ ref, binding, taskId })], { windowsHide: true });
  const results = await Promise.all([run('task-a'), run('task-b')]);
  assert.deepEqual(results.map(result => result.stdout.trim()).sort(), ['identityDenied', 'used']);
});

test('production invoice reconciliation reopens the journal and reads exact targets without replaying an uncertain write', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-invoice-recovery-'));
  t.after(() => { resetAdminTransport(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const provider = makeProvider();
  const { shId, branchId, adminId } = FAKE_SESSION;
  const identity = checkIdentity({ kind: 'association', shId, branchId, adminId });
  const selectors = [{ notifyId: '9223372036854775801', outTradeNo: 'RECOVERY', invoiceStatus: 0 }];
  const invoiceWrite = { contract: invoiceWriteContract };
  const input = { target: { shId, branchId }, identity: { adminId }, args: { outTradeNos: ['RECOVERY'], dryRun: false } };
  const operation = 'orders.mark-invoiced';
  const source = makeNativeModule(path.join(tmp, 'module'), { id: 'invoice', operation, effect: 'externalWrite', inputSchema: { type: 'object' },
    requires: ['read', 'write'].map(op => ({ interface: `xhy.admin.${op}/v1`, version: '^1.0.0', optional: false, scope: 'identity' })) });
  const store = new ModuleStore(path.join(tmp, 'store'));
  store.initialize();
  const installation = store.install(source.root);
  const profile = { schemaVersion: 1, id: 'invoice-recovery', platformProviders: [provider],
    modules: [{ id: 'invoice', version: '1.0.0', config: {} }], bindings: {} };
  const prepared = store.prepareProfile(profile);
  const services = executionServices(source.manifest, source.manifest.operations[0], prepared.plan.platformServices, identity, prepared.plan.services);
  const profileFile = path.join(tmp, 'profile.json'), inputFile = path.join(tmp, 'input.json'), identityFile = path.join(tmp, 'identity.json');
  durableWrite(profileFile, profile); durableWrite(inputFile, input); durableWrite(identityFile, identity);
  const submissionId = 'invalid-approval';
  const expired = issueWriteApproval(path.join(tmp, 'approvals'),
    { ...invoiceApprovalContext(submissionId, FAKE_SESSION, input), ...invoiceApprovalTarget(FAKE_SESSION, selectors) }, Date.now() - 300_001);
  const previousEnv = process.env[writeApprovalEnv];
  process.env[writeApprovalEnv] = JSON.stringify(expired);
  const invalid = { store: store.root, profile: profileFile, module: 'invoice', operation, input: inputFile, identity: identityFile,
    submissionId, runDir: path.join(tmp, 'invalid') };
  try {
    await assert.rejects(submitTask(invalid), { code: 'identityDenied' });
    assert.equal(submissionStatus(store.root, submissionId, invalid.runDir).acceptance, 'unrecorded');
  } finally {
    if (previousEnv === undefined) delete process.env[writeApprovalEnv];
    else process.env[writeApprovalEnv] = previousEnv;
  }

  let mode, invoiceStatus, writes = 0, reads = 0;
  registerAdminTransport({
    loadSession: (_provider, requested) => { assert.deepEqual(requested, identity); return FAKE_SESSION; },
    fetcher: async (url, init) => {
      if (new URL(url).pathname.endsWith('/pay_notify/batchInvoice')) {
        writes++;
        if (mode === 'timeout') throw new Error('synthetic response loss');
        return { ok: true, status: 200, text: async () => '{"errno":0}' };
      }
      assert.equal(new URL(url).pathname, '/admin/pay_notify/orderList');
      assert.equal(JSON.parse(init.body).outTradeNo, 'RECOVERY');
      reads++;
      const list = [{ id: selectors[0].notifyId, outTradeNo: 'RECOVERY', payStatus: 1, invoiceStatus, shId, branchId }];
      return { ok: true, status: 200, text: async () => JSON.stringify({ errno: 0, data: { list, total: 1 } }) };
    },
  });
  for (mode of ['accepted', 'timeout', 'interrupted', 'before-authorization']) {
    const directory = path.join(tmp, mode);
    fs.mkdirSync(directory);
    fs.cpSync(source.root, path.join(directory, 'package'), { recursive: true });
    const taskId = randomUUID();
    const reference = prepared.pin(taskId, 'task');
    const body = { schemaVersion: 2, kind: 'xhy-journal-task', taskId, store: store.root, referenceDigest: reference.referenceDigest,
      module: 'invoice', version: '1.0.0', operation, input, config: {}, packageDigest: source.digest, runtime: installation.runtime,
      limits: source.manifest.limits, frameworkDigest: frameworkDigest(), submissionId: taskId, requestDigest: digest(input), identity, services, invoiceWrite };
    const plan = { ...body, planDigest: digest(body) };
    durableWrite(path.join(directory, 'plan.json'), plan);
    fs.mkdirSync(path.join(directory, 'artifacts'));
    const journal = new Journal(directory, plan);
    const correlation = { runId: taskId, invocationId: randomUUID(), attemptId: randomUUID() };
    const broker = new ServiceBroker({ correlation, identity, services, invoiceWrite: { ...invoiceWrite, submissionId: taskId, input },
      record(type, payload) {
        if (mode === 'interrupted' && type === 'effect.receipt') throw new Error('synthetic crash before receipt persisted');
        if (mode === 'before-authorization' && type === 'effect.authorized') throw new Error('synthetic crash before authorization persisted');
        journal.append(type, payload);
      } });
    journal.append('task.accepted', {});
    invoiceStatus = 0;
    const baselineWrites = writes;
    const handle = broker.grants().find(grant => grant.interface === 'xhy.admin.write/v1').serviceHandle;
    const result = await broker.invokeService(correlation, handle, 'write', {
      method: 'form', path: '/pay_notify/batchInvoice', params: { shId, notifyIds: selectors[0].notifyId }, invoiceSelection: selectors,
    }, invoiceEffectId);
    if (mode === 'accepted') assert.equal(result.receipt.verification, 'failed');
    if (mode === 'timeout') assert.equal(result.receipt.outcome, 'unknown');
    assert.equal(writes, baselineWrites + (mode === 'before-authorization' ? 0 : 1));
    broker.revoke();
    journal.append('state.recorded', { state: { taskId, status: 'needsReview', cleanupStatus: 'verified',
      executionStatus: mode === 'accepted' ? 'completed' : 'failed', candidateOutput: { status: 'needsReview' } } });
    journal.close();

    const waiting = await reconcileTask(directory);
    if (mode === 'before-authorization') {
      assert.equal(waiting.status, 'failed');
      assert.equal(waiting.effects[0].outcome, 'not_sent');
      assert.equal(waiting.effects[0].verification, 'not_run');
      assert.equal(waiting.recovery.sentRequests, 0);
      assert.equal(waiting.recovery.readRequests, 0);
      assert.equal(taskStatus(directory).unresolvedEffects, 0);
      assert.equal((await reconcileTask(directory)).effects[0].outcome, 'not_sent');
      assert.equal(writes, baselineWrites);
      continue;
    }
    assert.equal(waiting.status, 'needsReview');
    assert.equal(waiting.recovery.sentRequests, 0);
    assert.equal(waiting.invoiceReadback.businessVerified, false);
    if (mode === 'timeout') {
      invoiceStatus = null;
      const inconclusive = await reconcileTask(directory);
      assert.equal(inconclusive.status, 'needsReview');
      assert.equal(inconclusive.recovery.readRequests, 1);
      assert.equal(inconclusive.effects[0].verification, 'inconclusive');
      assert.equal(inconclusive.effects[0].outcome, 'unknown');
    }
    invoiceStatus = 1;
    const readBeforeRecovery = reads;
    const recovered = await reconcileTask(directory);
    assert.equal(recovered.recovery.sentRequests, 0);
    assert.equal(recovered.recovery.readRequests, 1);
    assert.equal(reads, readBeforeRecovery + 1);
    assert.equal(recovered.effects[0].outcome, mode === 'accepted' ? 'accepted' : 'unknown');
    assert.equal(recovered.effects[0].verification, 'passed');
    assert.equal(recovered.invoiceReadback.writeAccepted, mode === 'accepted' ? true : null);
    assert.equal(recovered.invoiceReadback.businessVerified, true);
    assert.equal(taskStatus(directory).unresolvedEffects, 0);
    if (mode === 'accepted') {
      assert.equal(recovered.output.businessVerified, true);
      assert.equal(recovered.businessWriteAccepted, undefined);
    }
    assert.equal((await reconcileTask(directory)).recovery.readRequests, 0);
    assert.equal(writes, baselineWrites + 1);
  }
});

test('mixed read/write domain plugin omits xhy.admin.write/v1 from externalRead operations (least privilege)', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-mixed-domain-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dir = path.join(tmp, 'mod');
  fs.mkdirSync(path.join(dir, 'schemas'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'worker.mjs'), 'export async function list() { return { ok: true }; }\nexport async function publish() { return { ok: true }; }\n');
  fs.writeFileSync(path.join(dir, 'selftest.mjs'), 'console.log("ok");\n');
  fs.writeFileSync(path.join(dir, 'schemas/in.json'), JSON.stringify({ type: 'object', additionalProperties: false, properties: {} }));
  fs.writeFileSync(path.join(dir, 'schemas/out.json'), JSON.stringify({ type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } }));
  fs.writeFileSync(path.join(dir, 'module.json'), JSON.stringify({
    manifestVersion: 1,
    id: 'native.mixed',
    version: '1.0.0',
    hostApi: '^1.0.0',
    kind: 'business',
    runtime: { kind: 'node', entry: 'worker.mjs', version: '>=24.0.0' },
    provides: [
      { interface: 'native.mixed.list/v1', operation: 'list', version: '1.0.0' },
      { interface: 'native.mixed.publish/v1', operation: 'publish', version: '1.0.0' },
    ],
    requires: [
      { interface: 'xhy.identity/v1', version: '^1.0.0', optional: false, scope: 'identity' },
      { interface: 'xhy.admin.read/v1', version: '^1.0.0', optional: false, scope: 'identity' },
      { interface: 'xhy.admin.write/v1', version: '^1.0.0', optional: false, scope: 'identity' },
    ],
    operations: [
      { id: 'list', inputSchema: 'schemas/in.json', outputSchema: 'schemas/out.json', effect: 'externalRead', identityType: 'association', executor: 'isolated', resourceScopes: [], retryPolicy: 'never' },
      { id: 'publish', inputSchema: 'schemas/in.json', outputSchema: 'schemas/out.json', effect: 'externalWrite', identityType: 'association', executor: 'isolated', resourceScopes: ['album'], retryPolicy: 'never' },
    ],
    contributes: [],
    limits: { timeoutMs: 30000, memoryMiB: 256, maxProcesses: 4, maxParallel: 1 },
    tests: { entry: 'selftest.mjs' },
  }));
  const mod = inspect(dir);
  const compiled = compileProfile({ schemaVersion: 1, id: 'mixed', platformProviders: [makeProvider()], modules: [{ id: 'native.mixed', version: '1.0.0', config: {} }], bindings: {} }, [mod]);
  const identity = checkIdentity({ kind: 'association', shId: '225', branchId: '0', adminId: '6730324780572664537' });
  const readServices = executionServices(mod.manifest, mod.manifest.operations[0], compiled.platformServices, identity, compiled.services);
  assert.deepEqual(readServices.map(s => s.interface).sort(), ['xhy.admin.read/v1', 'xhy.identity/v1']);
  const writeServices = executionServices(mod.manifest, mod.manifest.operations[1], compiled.platformServices, identity, compiled.services);
  assert.deepEqual(writeServices.map(s => s.interface).sort(), ['xhy.admin.read/v1', 'xhy.admin.write/v1', 'xhy.identity/v1']);

  // Pure-read module declaring xhy.admin.write/v1 must still be rejected
  const pureRead = makeNativeModule(path.join(tmp, 'pure-read'), {
    effect: 'externalRead',
    requires: [
      { interface: 'xhy.admin.read/v1', version: '^1.0.0', optional: false, scope: 'identity' },
      { interface: 'xhy.admin.write/v1', version: '^1.0.0', optional: false, scope: 'identity' },
    ],
  });
  assert.throws(() => executionServices(pureRead.manifest, pureRead.manifest.operations[0], compiled.platformServices, identity, {}), { code: 'inputInvalid' });
});

test('ServiceBroker xhy.admin.upload/v1 supports controlled COS & multipart uploads without exposing cloud credentials', async t => {
  const { createHash } = await import('node:crypto');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-prod-upload-'));
  t.after(() => { resetAdminTransport(); fs.rmSync(tmp, { recursive: true, force: true }); });

  // 1. Verify signCosV5 format & determinism (including CJK filename)
  const sig = signCosV5({
    secretId: 'AKIDtest123',
    secretKey: 'SECRETkey456',
    method: 'PUT',
    key: 'shy/225/journal/2026测试会刊.pdf',
    headers: {
      Host: 'shy-prod-1-1256800999.cos.ap-shanghai.myqcloud.com',
      'Content-Type': 'application/pdf',
      'Content-Length': '128',
      'x-cos-security-token': 'sts-token-xyz',
    },
    keyTime: '1700000000;1700000900',
  });
  assert.match(sig, /^q-sign-algorithm=sha1&q-ak=AKIDtest123&q-sign-time=1700000000;1700000900&q-key-time=1700000000;1700000900&q-header-list=content-length;content-type;host;x-cos-security-token&q-url-param-list=&q-signature=[a-f0-9]{40}$/);

  const pdfFile = path.join(tmp, '测试会刊.pdf');
  const pdfBytes = Buffer.from('%PDF-1.4\n%test-pdf-payload\n', 'utf8');
  fs.writeFileSync(pdfFile, pdfBytes);
  const expectedMd5 = createHash('md5').update(pdfBytes).digest('hex');
  const expectedSha = createHash('sha256').update(pdfBytes).digest('hex');

  const provider = makeProvider();
  const mod = makeNativeModule(path.join(tmp, 'mod'), {
    effect: 'externalWrite',
    requires: [
      { interface: 'xhy.admin.upload/v1', version: '^1.0.0', optional: false, scope: 'identity' },
    ],
  });
  const compiled = compileProfile({ schemaVersion: 1, id: 'pu', platformProviders: [provider], modules: [{ id: 'native.test-mod', version: '1.0.0', config: {} }], bindings: {} }, [mod]);
  const identity = checkIdentity({ kind: 'association', shId: '225', branchId: '0', adminId: '6730324780572664537' });
  const services = executionServices(mod.manifest, mod.manifest.operations[0], compiled.platformServices, identity, compiled.services);

  const seenUrls = [];
  let badEtag = false;
  registerAdminTransport({
    loadSession: () => FAKE_SESSION,
    fetcher: async (url, init) => {
      seenUrls.push({ url, method: init.method });
      if (url === 'https://www.shanghuiyi.com/resource/cos/authV2') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            errno: 0,
            data: {
              key: 'shy/225/journal/测试会刊.pdf',
              credentials: { tmpSecretId: 'TMP-ID-SECRET', tmpSecretKey: 'TMP-KEY-SECRET', sessionToken: 'TMP-SESSION-SECRET' },
            },
          }),
        };
      }
      if (url.startsWith('https://shy-prod-1-1256800999.cos.ap-shanghai.myqcloud.com/')) {
        assert.equal(init.method, 'PUT');
        assert.equal(init.headers['x-cos-security-token'], 'TMP-SESSION-SECRET');
        assert.ok(String(init.headers.Authorization).startsWith('q-sign-algorithm=sha1&q-ak=TMP-ID-SECRET'));
        return {
          ok: true,
          status: 200,
          headers: { get: k => (k.toLowerCase() === 'etag' ? '"' + (badEtag ? '0'.repeat(32) : expectedMd5) + '"' : null) },
          text: async () => '',
        };
      }
      if (url.startsWith('https://console.shanghuiyidisk.com/')) {
        assert.equal(init.method, 'HEAD');
        return { ok: true, status: 200, headers: { get: () => String(pdfBytes.length) }, text: async () => '' };
      }
      if (url === 'https://www.shanghuiyi.com/admin/CosInfo/insertCosInfo') {
        return { ok: true, status: 200, text: async () => '{"errno":0,"data":true}' };
      }
      if (url === 'https://www.shanghuiyi.com/admin/file/upload') {
        assert.equal(init.method, 'POST');
        assert.ok(init.body instanceof FormData);
        return { ok: true, status: 200, text: async () => '{"errno":0,"data":{"url":"https://console.shanghuiyidisk.com/shy/225/p.jpg","token":"secret-bearer-token-value-123456"}}' };
      }
      throw new Error('unexpected url: ' + url);
    },
  });

  const events = [];
  const corr = { runId: randomUUID(), invocationId: randomUUID(), attemptId: randomUUID() };
  const broker = new ServiceBroker({ correlation: corr, identity, services, record: (type, payload) => events.push({ type, payload, eventHash: '0'.repeat(64) }) });
  t.after(() => broker.revoke());
  const uploadHandle = broker.grants()[0].serviceHandle;

  // Case A: COS upload succeeds, registers CosInfo, never leaks temporary credentials
  const cosRes = await broker.invokeService(corr, uploadHandle, 'u-cos', {
    kind: 'cos', filePath: pdfFile, typeName: 'journal', contentType: 'application/pdf',
  }, 'eff-cos-1');
  assert.equal(cosRes.error, undefined);
  assert.equal(cosRes.receipt.outcome, 'accepted');
  assert.equal(cosRes.output.kind, 'cos');
  assert.equal(cosRes.output.sha256, expectedSha);
  assert.equal(cosRes.output.registered, true);
  assert.equal(cosRes.output.url, 'https://console.shanghuiyidisk.com/shy/225/journal/%E6%B5%8B%E8%AF%95%E4%BC%9A%E5%88%8A.pdf');
  assert.equal(JSON.stringify(cosRes).includes('TMP-KEY-SECRET'), false);
  assert.equal(JSON.stringify(cosRes).includes('TMP-SESSION-SECRET'), false);
  assert.equal(unresolvedEffects(events).length, 0);

  // Case B: Multipart upload succeeds & redacts secrets
  const mpRes = await broker.invokeService(corr, uploadHandle, 'u-mp', {
    kind: 'multipart', path: '/file/upload', fieldName: 'file', filePath: pdfFile, contentType: 'application/pdf', params: { scene: 'test' },
  }, 'eff-mp-1');
  assert.equal(mpRes.error, undefined);
  assert.equal(mpRes.receipt.outcome, 'accepted');
  assert.equal(mpRes.output.data.url, 'https://console.shanghuiyidisk.com/shy/225/p.jpg');
  assert.equal(mpRes.output.data.token, '[REDACTED]');

  // Case C: Missing file pre-check returns not_sent without hitting network
  const beforeCount = seenUrls.length;
  const missingRes = await broker.invokeService(corr, uploadHandle, 'u-miss', {
    kind: 'cos', filePath: path.join(tmp, 'does-not-exist.pdf'), typeName: 'journal', contentType: 'application/pdf',
  }, 'eff-miss-1');
  assert.equal(missingRes.receipt.outcome, 'not_sent');
  assert.equal(missingRes.error.code, 'inputInvalid');
  assert.equal(seenUrls.length, beforeCount);

  // Case D: ETag mismatch leaves effect unresolved (unknown -> needsReview)
  badEtag = true;
  const badRes = await broker.invokeService(corr, uploadHandle, 'u-etag', {
    kind: 'cos', filePath: pdfFile, typeName: 'journal', contentType: 'application/pdf',
  }, 'eff-etag-1');
  assert.equal(badRes.receipt.outcome, 'unknown');
  assert.equal(unresolvedEffects(events).length, 1);
});

test('ServiceBroker enforces endpoint read/write contract allowlist before sending and supports allowedErrnos on read', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-prod-contract-'));
  t.after(() => {
    resetAdminTransport();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const session = {
    schema: 1, shId: '225', branchId: '0', adminId: '100',
    token: 'TOK-123456', zToken: 'ZTOK-123456', version: 'v1', expired: false,
  };
  let fetchCalls = 0;
  let nextReply = { status: 200, body: '{"errno":0,"data":{"ok":true}}' };
  registerAdminTransport({
    loadSession: () => session,
    fetcher: async () => {
      fetchCalls += 1;
      if (nextReply.throwTimeout) throw new Error('timeout');
      return { ok: nextReply.status >= 200 && nextReply.status < 300, status: nextReply.status, async text() { return nextReply.body; } };
    },
  });

  const provider = checkProvider({
    id: 'xhy-admin-contract-check', kind: 'xhy-admin', origin: 'https://www.shanghuiyi.com',
    sessionDir: tmp, protectScript: path.resolve('protect.ps1'), frameworkDigest: frameworkDigest(),
  });
  const identity = checkIdentity({ kind: 'association', shId: '225', branchId: '0', adminId: '100' });
  const makeBroker = (iface, effect) => {
    const corr = { runId: randomUUID(), invocationId: randomUUID(), attemptId: randomUUID() };
    const events = [];
    const broker = new ServiceBroker({
      correlation: corr,
      identity,
      services: [{ provider, interface: iface, operation: effect === 'externalWrite' ? 'write' : 'read', effect, serviceVersion: '1.0.0', source: 'platform', scope: 'identity' }],
      record: (type, payload) => events.push({ type, payload, eventHash: '0'.repeat(64) }),
    });
    t.after(() => broker.revoke());
    return { broker, corr, events, handle: broker.grants()[0].serviceHandle };
  };

  // 1. Read service refuses registered write endpoints (GET /form/delete, form /user/depart) and unknown endpoints BEFORE fetch
  for (const bad of [
    { method: 'get', path: '/form/delete', params: { shId: '225', id: '1' } },
    { method: 'form', path: '/user/depart', params: { shId: '225', memberId: '1' } },
    { method: 'json', path: '/form/save', params: { shId: '225' } },
    { method: 'get', path: '/unregistered/probe', params: { shId: '225' } },
  ]) {
    const { broker, corr, handle } = makeBroker('xhy.admin.read/v1', 'externalRead');
    const res = await broker.invokeService(corr, handle, 'r-bad', bad);
    assert.equal(res.error?.code, 'identityDenied', `read must reject ${bad.method} ${bad.path}`);
  }
  assert.equal(fetchCalls, 0, 'blocked read requests must never hit the network');

  // 2. Write service refuses registered read endpoints and unknown endpoints with outcome=not_sent BEFORE effect.prepared
  for (const bad of [
    { method: 'json', path: '/user/manage/getPersonList', params: { shId: '225' } },
    { method: 'get', path: '/cert/certDetail', params: { shId: '225', memberCertId: '1' } },
    { method: 'json', path: '/unregistered/write', params: { shId: '225' } },
  ]) {
    const { broker, corr, events, handle } = makeBroker('xhy.admin.write/v1', 'externalWrite');
    const res = await broker.invokeService(corr, handle, 'w-bad', bad, 'eff-bad');
    assert.equal(res.receipt?.outcome, 'not_sent');
    assert.equal(res.error?.code, 'identityDenied');
    assert.equal(events.some(e => e.type === 'effect.prepared'), false);
  }
  assert.equal(fetchCalls, 0, 'blocked write requests must never hit the network');

  // 3. Read service with allowedErrnos=[447] returns errno=447 cleanly WITHOUT revoking the grant
  {
    const { broker, corr, handle } = makeBroker('xhy.admin.read/v1', 'externalRead');
    nextReply = { status: 200, body: '{"errno":447,"errmsg":"该证书不存在！","data":null}' };
    const r1 = await broker.invokeService(corr, handle, 'r-447', {
      method: 'get', path: '/cert/certDetail', params: { shId: '225', memberCertId: '1' }, allowedErrnos: [447],
    });
    assert.equal(r1.error, undefined);
    assert.equal(r1.output.errno, 447);
    assert.equal(r1.output.errmsg, '该证书不存在！');

    // Follow-up read on SAME grant still succeeds (grant was NOT revoked)
    nextReply = { status: 200, body: '{"errno":0,"data":{"memberCertId":"2"}}' };
    const r2 = await broker.invokeService(corr, handle, 'r-ok', {
      method: 'get', path: '/cert/certDetail', params: { shId: '225', memberCertId: '2' },
    });
    assert.equal(r2.error, undefined);
    assert.equal(r2.output.errno, 0);
  }

  // 4. allowedErrnos NEVER allows auth/version errnos (401/556/496) or masks timeouts / unexpected errnos
  {
    const { broker, corr, handle } = makeBroker('xhy.admin.read/v1', 'externalRead');
    const rAuth = await broker.invokeService(corr, handle, 'r-401-cfg', {
      method: 'get', path: '/cert/certDetail', params: { shId: '225', memberCertId: '1' }, allowedErrnos: [401],
    });
    assert.equal(rAuth.error?.code, 'identityDenied');
  }
  {
    const { broker, corr, handle } = makeBroker('xhy.admin.read/v1', 'externalRead');
    nextReply = { throwTimeout: true };
    const rTimeout = await broker.invokeService(corr, handle, 'r-timeout', {
      method: 'get', path: '/cert/certDetail', params: { shId: '225', memberCertId: '1' }, allowedErrnos: [447],
    });
    assert.equal(rTimeout.error?.code, 'dependencyUnavailable');
  }
  {
    const { broker, corr, handle } = makeBroker('xhy.admin.read/v1', 'externalRead');
    nextReply = { status: 200, body: '{"errno":556,"errmsg":"expired"}' };
    const rExp = await broker.invokeService(corr, handle, 'r-556', {
      method: 'get', path: '/cert/certDetail', params: { shId: '225', memberCertId: '1' }, allowedErrnos: [447],
    });
    assert.equal(rExp.error?.code, 'identityDenied');
  }
});

test('ServiceBroker xhy.admin.ledger/v1 persists across tasks, locks concurrently, isolates by shId, and auto-unlocks on revoke', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-prod-ledger-'));
  t.after(() => {
    resetAdminTransport();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const stateDir = path.join(tmp, 'state');
  const provider = checkProvider({
    id: 'xhy-admin-ledger', kind: 'xhy-admin', origin: 'https://www.shanghuiyi.com',
    sessionDir: path.join(tmp, 'sessions'), protectScript: path.resolve('protect.ps1'), frameworkDigest: frameworkDigest(),
  });

  const makeLedgerBroker = shId => {
    registerAdminTransport({
      loadSession: () => ({ schema: 1, shId, branchId: '0', adminId: '100', token: 'T', zToken: 'Z', version: 'v1', expired: false }),
      fetcher: async () => { throw new Error('ledger must not make HTTP calls'); },
    });
    const identity = checkIdentity({ kind: 'association', shId, branchId: '0', adminId: '100' });
    const corr = { runId: randomUUID(), invocationId: randomUUID(), attemptId: randomUUID() };
    const broker = new ServiceBroker({
      correlation: corr,
      identity,
      stateDir,
      services: [{ provider, interface: 'xhy.admin.ledger/v1', operation: 'ledger', effect: 'none', serviceVersion: '1.0.0', source: 'platform', scope: 'identity' }],
      record: () => {},
    });
    return { broker, corr, handle: broker.grants()[0].serviceHandle };
  };

  // 1. Broker A acquires, stores entry, and keeps lock -> Broker B gets dependencyConflict
  const a = makeLedgerBroker('225');
  const acqA = await a.broker.invokeService(a.corr, a.handle, 'l1', { action: 'acquire', namespace: 'article-migrate', key: 'ns::1' });
  assert.equal(acqA.error, undefined);
  assert.equal(acqA.output.existing, null);
  const putA = await a.broker.invokeService(a.corr, a.handle, 'l2', { action: 'put', lockToken: acqA.output.lockToken, entry: { status: 'verified', articleId: '888' } });
  assert.equal(putA.output.stored, true);

  const b = makeLedgerBroker('225');
  const acqBConflict = await b.broker.invokeService(b.corr, b.handle, 'l3', { action: 'acquire', namespace: 'article-migrate', key: 'ns::1' });
  assert.equal(acqBConflict.error?.code, 'dependencyConflict');

  // 2. Broker A revokes without calling release -> lock is automatically released and Broker C reads stored entry!
  a.broker.revoke();
  b.broker.revoke();
  const c = makeLedgerBroker('225');
  t.after(() => c.broker.revoke());
  const acqC = await c.broker.invokeService(c.corr, c.handle, 'l4', { action: 'acquire', namespace: 'article-migrate', key: 'ns::1' });
  assert.equal(acqC.error, undefined);
  assert.equal(acqC.output.existing.articleId, '888');
  assert.equal(acqC.output.existing.shId, '225');
  await c.broker.invokeService(c.corr, c.handle, 'l5', { action: 'release', lockToken: acqC.output.lockToken });

  // 3. Different shId (226) does NOT see shId 225's ledger entry
  const d = makeLedgerBroker('226');
  t.after(() => d.broker.revoke());
  const acqD = await d.broker.invokeService(d.corr, d.handle, 'l6', { action: 'acquire', namespace: 'article-migrate', key: 'ns::1' });
  assert.equal(acqD.error, undefined);
  assert.equal(acqD.output.existing, null);
  await d.broker.invokeService(d.corr, d.handle, 'l7', { action: 'release', lockToken: acqD.output.lockToken });
});

test('projectJournal surfaces businessWriteAccepted and acceptedWrites when a task fails after an accepted remote write', () => {
  const events = [
    { sequence: 1, type: 'task.accepted', payload: { taskId: 't1', planDigest: 'p1', referenceDigest: 'r1' }, eventHash: '1' },
    { sequence: 2, type: 'attempt.started', payload: { attemptId: 'a1' }, eventHash: '2' },
    {
      sequence: 3,
      type: 'effect.prepared',
      payload: {
        intent: {
          effectId: 'eff-1',
          effectKey: 'ek-1',
          method: 'json',
          path: '/infoApp/article/add',
          providerId: 'xhy-admin',
        },
      },
      eventHash: '3',
    },
    {
      sequence: 4,
      type: 'effect.receipt',
      payload: {
        receipt: {
          effectId: 'eff-1',
          effectKey: 'ek-1',
          outcome: 'accepted',
          verification: 'passed',
          receiptDigest: 'rd-1',
        },
      },
      eventHash: '4',
    },
    { sequence: 5, type: 'effect.closed', payload: { effectKey: 'ek-1', receiptDigest: 'rd-1' }, eventHash: '5' },
    {
      sequence: 6,
      type: 'state.recorded',
      payload: { state: { taskId: 't1', status: 'failed', cleanupStatus: 'verified', error: { code: 'outputInvalid', message: 'post-write readback failed' } } },
      eventHash: '6',
    },
  ];
  const projected = projectJournal(events);
  assert.equal(projected.status, 'failed');
  assert.equal(projected.businessWriteAccepted, true);
  assert.equal(projected.acceptedWriteCount, 1);
  assert.equal(Array.isArray(projected.acceptedWrites), true);
  assert.equal(projected.acceptedWrites[0].effectId, 'eff-1');
  assert.equal(projected.acceptedWrites[0].path, '/infoApp/article/add');
  assert.equal(projected.acceptedWrites[0].outcome, 'accepted');
});

test('processIdentity degrades gracefully without throwing on non-existent PID', () => {
  const id = processIdentity(99999999);
  assert.ok(['dead', 'exited', 'absent', 'unknown'].includes(id.state), `unexpected state: ${id.state}`);
});

test('ServiceBroker xhy.admin.upload/v1 enforces provider.allowedUploadDirs + workDir allowlist before sending', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-prod-upload-acl-'));
  t.after(() => {
    resetAdminTransport();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const workDir = path.join(tmp, 'work');
  const extraAllowed = path.join(tmp, 'allowed-ext');
  const outsideDir = path.join(tmp, 'outside');
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(extraAllowed, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  const inWork = path.join(workDir, 'a.txt');
  const inExtra = path.join(extraAllowed, 'b.txt');
  const inOutside = path.join(outsideDir, 'c.txt');
  fs.writeFileSync(inWork, 'work-file');
  fs.writeFileSync(inExtra, 'extra-file');
  fs.writeFileSync(inOutside, 'outside-file');

  let fetchCalls = 0;
  registerAdminTransport({
    loadSession: () => FAKE_SESSION,
    fetcher: async url => {
      fetchCalls += 1;
      if (url === 'https://www.shanghuiyi.com/admin/file/upload') {
        return { ok: true, status: 200, text: async () => '{"errno":0,"data":{"ok":true}}' };
      }
      throw new Error('unexpected url: ' + url);
    },
  });

  const provider = checkProvider({
    id: 'xhy-admin-acl', kind: 'xhy-admin', origin: 'https://www.shanghuiyi.com',
    sessionDir: path.join(tmp, 'sessions'), protectScript: path.resolve('protect.ps1'),
    allowedUploadDirs: [extraAllowed],
    frameworkDigest: frameworkDigest(),
  });
  const identity = checkIdentity({ kind: 'association', shId: '225', branchId: '0', adminId: '6730324780572664537' });
  const corr = { runId: randomUUID(), invocationId: randomUUID(), attemptId: randomUUID() };
  const broker = new ServiceBroker({
    correlation: corr, identity, workDir,
    services: [{ provider, interface: 'xhy.admin.upload/v1', operation: 'upload', effect: 'externalWrite', serviceVersion: '1.0.0', source: 'platform', scope: 'identity' }],
    record: () => {},
  });
  t.after(() => broker.revoke());
  const handle = broker.grants()[0].serviceHandle;

  // Outside file rejected pre-send (not_sent, zero fetches)
  const rOut = await broker.invokeService(corr, handle, 'u-out', {
    kind: 'multipart', path: '/file/upload', fieldName: 'file', filePath: inOutside, contentType: 'text/plain',
  }, 'eff-acl-out');
  assert.equal(rOut.receipt.outcome, 'not_sent');
  assert.equal(rOut.error.code, 'identityDenied');
  assert.equal(fetchCalls, 0);

  // workDir and allowedUploadDirs files accepted
  const rWork = await broker.invokeService(corr, handle, 'u-work', {
    kind: 'multipart', path: '/file/upload', fieldName: 'file', filePath: inWork, contentType: 'text/plain',
  }, 'eff-acl-work');
  assert.equal(rWork.error, undefined);
  assert.equal(rWork.receipt.outcome, 'accepted');

  const rExt = await broker.invokeService(corr, handle, 'u-ext', {
    kind: 'multipart', path: '/file/upload', fieldName: 'file', filePath: inExtra, contentType: 'text/plain',
  }, 'eff-acl-ext');
  assert.equal(rExt.error, undefined);
  assert.equal(rExt.receipt.outcome, 'accepted');
  assert.equal(fetchCalls, 2);
});

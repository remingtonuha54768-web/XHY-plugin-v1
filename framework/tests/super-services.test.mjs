import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { root } from './helpers.mjs';
import { resolveTestFixtures } from '../scripts/test-fixtures.mjs';
import { ServiceBroker } from '../dist/packages/services/broker.js';
import { executionServices, checkIdentity, checkProvider } from '../dist/packages/services/contracts.js';
import {
  buildSuperRequest,
  registerSuperTransport,
  resetSuperTransport,
} from '../dist/packages/services/xhy-super.js';
import { compileProfile } from '../dist/packages/composition/profile.js';
import { inspect } from '../dist/packages/registry/index.js';
import { frameworkDigest } from '../dist/packages/runtime/framework.js';
import { unresolvedEffects } from '../dist/packages/persistence/effects.js';

const fixtures = resolveTestFixtures(root);
const TEST_CERT = fixtures['ssl-test-only.pem'];
const TEST_KEY = fixtures['ssl-test-only.key'];

const FAKE_SUPER_SESSION = {
  schema: 1,
  token: 'super-bearer-secret-token-abcdef',
  zToken: 'super-z-secret-token-987654',
  savedAt: '2026-11-27T00:00:00.000Z',
  expired: false,
};

function makeAdminProvider() {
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

function makeSuperProvider() {
  return checkProvider({
    id: 'xhy-super-prod',
    kind: 'xhy-super',
    origin: 'https://www.shanghuiyi.com',
    credentialFile: path.resolve(os.tmpdir(), 'xhy-fake-super', 'super-session.dpapi'),
    protectScript: path.resolve(os.tmpdir(), 'fake-protect.ps1'),
    consoleVersion: '5.10.0.1110.1820',
    deployOrigin: 'https://wd.xiehuiyi.com',
    frameworkDigest: frameworkDigest(),
    timeoutMs: 15000,
  });
}

function makeModule(dir, { id = 'native.mixed-mod', requires, operations }) {
  fs.mkdirSync(path.join(dir, 'schemas'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'worker.mjs'), 'export async function run() { return { ok: true }; }\n');
  fs.writeFileSync(path.join(dir, 'selftest.mjs'), 'console.log("ok");\n');
  fs.writeFileSync(path.join(dir, 'schemas/in.json'), JSON.stringify({ type: 'object', additionalProperties: false, properties: {} }));
  fs.writeFileSync(path.join(dir, 'schemas/out.json'), JSON.stringify({ type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } }));
  fs.writeFileSync(path.join(dir, 'module.json'), JSON.stringify({
    manifestVersion: 1,
    id,
    version: '2.0.0',
    hostApi: '^1.0.0',
    kind: 'business',
    runtime: { kind: 'node', entry: 'worker.mjs', version: '>=24.0.0' },
    provides: [{ interface: 'native.mixed/v1', operation: operations[0].id, version: '1.0.0' }],
    requires,
    operations: operations.map(op => ({
      inputSchema: 'schemas/in.json',
      outputSchema: 'schemas/out.json',
      executor: 'isolated',
      resourceScopes: op.effect === 'externalWrite' ? ['super-scope'] : [],
      retryPolicy: 'never',
      ...op,
    })),
    contributes: [],
    limits: { timeoutMs: 30000, memoryMiB: 256, maxProcesses: 4, maxParallel: 1 },
    tests: { entry: 'selftest.mjs' },
  }));
  return inspect(dir);
}

test('xhy-super provider compiles alongside xhy-admin and enforces strict least-privilege without escalation', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-super-priv-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const adminProvider = makeAdminProvider();
  const superProvider = makeSuperProvider();

  // Rejects bad provider paths or foreign origins
  assert.throws(() => checkProvider({ ...superProvider, origin: 'https://evil.example' }), { code: 'inputInvalid' });
  assert.throws(() => checkProvider({ ...superProvider, deployOrigin: 'https://evil.example' }), { code: 'inputInvalid' });
  assert.throws(() => checkProvider({ ...superProvider, credentialFile: 'relative/super-session.dpapi' }), { code: 'inputInvalid' });

  // Mixed association + super module (like plugins/site and plugins/member)
  const mixedMod = makeModule(path.join(tmp, 'mixed'), {
    requires: [
      { interface: 'xhy.identity/v1', version: '^1.0.0', optional: false, scope: 'identity' },
      { interface: 'xhy.admin.read/v1', version: '^1.0.0', optional: false, scope: 'identity' },
      { interface: 'xhy.admin.write/v1', version: '^1.0.0', optional: false, scope: 'identity' },
      { interface: 'xhy.super.read/v1', version: '^1.0.0', optional: false, scope: 'identity' },
      { interface: 'xhy.super.write/v1', version: '^1.0.0', optional: false, scope: 'identity' },
    ],
    operations: [
      { id: 'assoc.read', effect: 'externalRead', identityType: 'association' },
      { id: 'assoc.write', effect: 'externalWrite', identityType: 'association' },
      { id: 'super.read', effect: 'externalRead', identityType: 'super' },
      { id: 'super.write', effect: 'externalWrite', identityType: 'super' },
    ],
  });

  const compiled = compileProfile({
    schemaVersion: 1,
    id: 'mixed-profile',
    platformProviders: [adminProvider, superProvider],
    modules: [{ id: 'native.mixed-mod', version: '2.0.0', config: {} }],
    bindings: {},
  }, [mixedMod]);

  assert.equal(compiled.platformServices['xhy.super.read/v1'].provider.id, 'xhy-super-prod');
  assert.equal(compiled.platformServices['xhy.super.write/v1'].provider.id, 'xhy-super-prod');

  const assocId = checkIdentity({ kind: 'association', shId: '225', branchId: '0', adminId: '6730324780572664537' });
  const superId = checkIdentity({ kind: 'super', shId: '225', scope: 'all' });

  const [assocRead, assocWrite, superRead, superWrite] = mixedMod.manifest.operations;
  assert.deepEqual(
    executionServices(mixedMod.manifest, assocRead, compiled.platformServices, assocId, compiled.services).map(s => s.interface).sort(),
    ['xhy.admin.read/v1', 'xhy.identity/v1']
  );
  assert.deepEqual(
    executionServices(mixedMod.manifest, assocWrite, compiled.platformServices, assocId, compiled.services).map(s => s.interface).sort(),
    ['xhy.admin.read/v1', 'xhy.admin.write/v1', 'xhy.identity/v1']
  );
  assert.deepEqual(
    executionServices(mixedMod.manifest, superRead, compiled.platformServices, superId, compiled.services).map(s => s.interface),
    ['xhy.super.read/v1']
  );
  assert.deepEqual(
    executionServices(mixedMod.manifest, superWrite, compiled.platformServices, superId, compiled.services).map(s => s.interface).sort(),
    ['xhy.super.read/v1', 'xhy.super.write/v1']
  );

  // Cross-identity mismatch is hard-rejected
  assert.throws(() => executionServices(mixedMod.manifest, superRead, compiled.platformServices, assocId, compiled.services), { code: 'identityDenied' });
  assert.throws(() => executionServices(mixedMod.manifest, assocRead, compiled.platformServices, superId, compiled.services), { code: 'identityDenied' });
  assert.throws(() => executionServices(mixedMod.manifest, superRead, compiled.platformServices, undefined, compiled.services), { code: 'identityDenied' });

  // Pure association module cannot declare xhy.super.*
  const pureAssocMod = makeModule(path.join(tmp, 'pure-assoc'), {
    id: 'native.pure-assoc',
    requires: [
      { interface: 'xhy.identity/v1', version: '^1.0.0', optional: false, scope: 'identity' },
      { interface: 'xhy.admin.read/v1', version: '^1.0.0', optional: false, scope: 'identity' },
      { interface: 'xhy.super.read/v1', version: '^1.0.0', optional: false, scope: 'identity' },
    ],
    operations: [{ id: 'read', effect: 'externalRead', identityType: 'association' }],
  });
  const compiledAssoc = compileProfile({
    schemaVersion: 1, id: 'p-assoc', platformProviders: [adminProvider, superProvider],
    modules: [{ id: 'native.pure-assoc', version: '2.0.0', config: {} }], bindings: {},
  }, [pureAssocMod]);
  assert.throws(
    () => executionServices(pureAssocMod.manifest, pureAssocMod.manifest.operations[0], compiledAssoc.platformServices, assocId, compiledAssoc.services),
    { code: 'identityDenied' }
  );
});

test('ServiceBroker xhy.super.read/v1 executes website & field-pool reads with lossless IDs, redaction, and strict write blocking', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-super-read-'));
  t.after(() => { resetSuperTransport(); fs.rmSync(tmp, { recursive: true, force: true }); });

  const superProvider = makeSuperProvider();
  const mod = makeModule(path.join(tmp, 'mod'), {
    id: 'native.super-read',
    requires: [{ interface: 'xhy.super.read/v1', version: '^1.0.0', optional: false, scope: 'identity' }],
    operations: [{ id: 'inspect', effect: 'externalRead', identityType: 'super' }],
  });
  const compiled = compileProfile({
    schemaVersion: 1, id: 'ps', platformProviders: [superProvider],
    modules: [{ id: 'native.super-read', version: '2.0.0', config: {} }], bindings: {},
  }, [mod]);

  const identity = checkIdentity({ kind: 'super', shId: '225', scope: 'all' });
  const services = executionServices(mod.manifest, mod.manifest.operations[0], compiled.platformServices, identity, compiled.services);

  const seen = [];
  registerSuperTransport({
    loadSession: () => FAKE_SUPER_SESSION,
    fetcher: async (url, init) => {
      seen.push({ url, init });
      return {
        ok: true,
        status: 200,
        text: async () => '{"errno":0,"data":{"id":9223372036854775807,"leaked":"super-bearer-secret-token-abcdef","z":"super-z-secret-token-987654","token":"raw"}}',
      };
    },
  });

  const events = [];
  const corr = { runId: randomUUID(), invocationId: randomUUID(), attemptId: randomUUID() };
  const broker = new ServiceBroker({ correlation: corr, identity, services, record: (type, payload) => events.push({ type, payload }) });
  t.after(() => broker.revoke());
  const readHandle = broker.grants()[0].serviceHandle;

  // 1. superAdmin website GET
  const webRes = await broker.invoke(corr, readHandle, 'r1', {
    apiGroup: 'superAdmin', method: 'get', path: '/superAdmin/infoApp/webSetting/list4SEO', params: { page: 1, limit: 10 },
  });
  assert.equal(seen[0].url.startsWith('https://www.shanghuiyi.com/superAdmin/infoApp/webSetting/list4SEO?'), true);
  assert.equal(seen[0].init.headers.Authorization, 'Bearer super-bearer-secret-token-abcdef');
  assert.equal(seen[0].init.headers['z-token'], 'super-z-secret-token-987654');
  assert.equal(seen[0].init.headers.Referer, 'https://www.shanghuiyi.com/super/');
  assert.equal(webRes.data.id, '9223372036854775807');
  assert.equal(webRes.data.leaked, '[REDACTED]');
  assert.equal(webRes.data.z, '[REDACTED]');
  assert.equal(webRes.data.token, '[REDACTED]');

  // 2. admin field-pool GET (/chamberConfig/formConfig)
  const poolRes = await broker.invoke(corr, readHandle, 'r2', {
    apiGroup: 'admin', method: 'get', path: '/chamberConfig/formConfig', params: { shId: '225' },
  });
  assert.equal(seen[1].url.startsWith('https://www.shanghuiyi.com/admin/chamberConfig/formConfig?'), true);
  assert.equal(seen[1].init.headers['X-CONSOLE-VERSION'], '5.10.0.1110.1820');
  assert.equal(seen[1].init.headers['Z-TOKEN'], 'super-z-secret-token-987654');
  assert.equal(poolRes.identity.shId, '225');

  // 3. Guardrails: GET-write /form/delete, /form/save, cross-shId, and superAdmin POST are rejected BEFORE fetch
  assert.throws(() => buildSuperRequest(superProvider, FAKE_SUPER_SESSION, identity, {
    apiGroup: 'admin', method: 'get', path: '/form/delete', params: { shId: '225', id: '1' },
  }, 'read'), { code: 'identityDenied' });
  assert.throws(() => buildSuperRequest(superProvider, FAKE_SUPER_SESSION, identity, {
    apiGroup: 'admin', method: 'get', path: '/chamberConfig/formConfig', params: { shId: '999' },
  }, 'read'), { code: 'identityDenied' });
  assert.throws(() => buildSuperRequest(superProvider, FAKE_SUPER_SESSION, identity, {
    apiGroup: 'superAdmin', method: 'form', path: '/superAdmin/infoApp/webSetting/updateOpenHttps', params: { siteId: '1', openHttps: 1 },
  }, 'read'), { code: 'identityDenied' });
  assert.throws(() => buildSuperRequest(superProvider, FAKE_SUPER_SESSION, { kind: 'super', scope: 'website' }, {
    apiGroup: 'admin', method: 'get', path: '/chamberConfig/formConfig', params: { shId: '225' },
  }, 'read'), { code: 'identityDenied' });
  assert.throws(() => buildSuperRequest(superProvider, FAKE_SUPER_SESSION, { kind: 'super', scope: 'field-pool' }, {
    apiGroup: 'superAdmin', method: 'get', path: '/superAdmin/infoApp/webSetting/list4SEO', params: { page: 1, limit: 10 },
  }, 'read'), { code: 'identityDenied' });
  assert.equal(seen.length, 2);
});

test('ServiceBroker xhy.super.write/v1 records durable receipts for superAdmin, field-pool (/form/save & /form/delete), and sslDeploy', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-super-write-'));
  t.after(() => { resetSuperTransport(); fs.rmSync(tmp, { recursive: true, force: true }); });

  const superProvider = makeSuperProvider();
  const mod = makeModule(path.join(tmp, 'mod'), {
    id: 'native.super-write',
    requires: [
      { interface: 'xhy.super.read/v1', version: '^1.0.0', optional: false, scope: 'identity' },
      { interface: 'xhy.super.write/v1', version: '^1.0.0', optional: false, scope: 'identity' },
    ],
    operations: [{ id: 'mutate', effect: 'externalWrite', identityType: 'super' }],
  });
  const compiled = compileProfile({
    schemaVersion: 1, id: 'psw', platformProviders: [superProvider],
    modules: [{ id: 'native.super-write', version: '2.0.0', config: {} }], bindings: {},
  }, [mod]);

  const identity = checkIdentity({ kind: 'super', shId: '225', scope: 'all' });
  const services = executionServices(mod.manifest, mod.manifest.operations[0], compiled.platformServices, identity, compiled.services);

  const calls = [];
  let mode = 'ok';
  registerSuperTransport({
    loadSession: () => FAKE_SUPER_SESSION,
    deployPassword: 'super-deploy-secret-pw',
    fetcher: async (url, init) => {
      calls.push({ url, init });
      if (mode === 'drop') throw new Error('ECONNRESET');
      if (url.startsWith('https://www.shanghuiyi.com/resource/cos/authV2')) {
        const isCert = String(init.body).includes('fixCrt=true');
        return {
          ok: true, status: 200,
          text: async () => JSON.stringify({
            errno: 0,
            data: {
              key: isCert ? 'cert/test/bundle.pem' : 'cert/test/priv.key',
              credentials: { tmpSecretId: 'AKID_TMP', tmpSecretKey: 'SECRET_TMP', sessionToken: 'TOK_TMP' },
            },
          }),
        };
      }
      if (url.includes('.cos.ap-shanghai.myqcloud.com/')) {
        assert.equal(init.method, 'PUT');
        assert.ok(String(init.headers.Authorization).startsWith('q-sign-algorithm=sha1'));
        return { ok: true, status: 200, text: async () => '' };
      }
      if (url.startsWith('https://wd.xiehuiyi.com/webDeploy/addHttps?')) {
        assert.ok(url.includes('password=super-deploy-secret-pw'));
        return { ok: true, status: 200, text: async () => '{"errno":0,"msg":"super-deploy-secret-pw"}' };
      }
      return { ok: true, status: 200, text: async () => '{"errno":0,"data":{"id":14277477152018432}}' };
    },
  });

  const events = [];
  const corr = { runId: randomUUID(), invocationId: randomUUID(), attemptId: randomUUID() };
  const broker = new ServiceBroker({ correlation: corr, identity, services, record: (type, payload) => events.push({ type, payload, eventHash: '0'.repeat(64) }) });
  t.after(() => broker.revoke());
  const writeHandle = broker.grants().find(g => g.interface === 'xhy.super.write/v1').serviceHandle;

  // 1. superAdmin form write
  const w1 = await broker.invokeService(corr, writeHandle, 'w1', {
    apiGroup: 'superAdmin', method: 'form', path: '/superAdmin/infoApp/webSetting/updateOpenHttps', params: { siteId: '869', openHttps: 1 },
  }, 'eff-super-1');
  assert.equal(w1.error, undefined);
  assert.equal(w1.receipt.outcome, 'accepted');
  assert.equal(w1.output.data.id, '14277477152018432');
  assert.equal(unresolvedEffects(events).length, 0);

  // Replay with same effectId blocked before fetch
  const countBeforeReplay = calls.length;
  await assert.rejects(() => broker.invokeService(corr, writeHandle, 'w1-dup', {
    apiGroup: 'superAdmin', method: 'form', path: '/superAdmin/infoApp/webSetting/updateOpenHttps', params: { siteId: '869', openHttps: 1 },
  }, 'eff-super-1'), { code: 'protocolViolation' });
  assert.equal(calls.length, countBeforeReplay);

  // 2. admin GET-write /form/delete
  const w2 = await broker.invokeService(corr, writeHandle, 'w2', {
    apiGroup: 'admin', method: 'get', path: '/form/delete', params: { shId: '225', id: '14277477152018432' },
  }, 'eff-super-2');
  assert.equal(w2.error, undefined);
  assert.equal(w2.receipt.outcome, 'accepted');
  assert.equal(unresolvedEffects(events).length, 0);

  // 3. Pre-send cross-shId mismatch yields not_sent without calling fetch
  const countBeforePre = calls.length;
  const w3 = await broker.invokeService(corr, writeHandle, 'w3', {
    apiGroup: 'admin', method: 'json', path: '/form/save', params: { shId: '999', fieldName: 'x' },
  }, 'eff-super-3');
  assert.equal(w3.receipt.outcome, 'not_sent');
  assert.equal(w3.error.code, 'identityDenied');
  assert.equal(calls.length, countBeforePre);

  // 4. Host-isolated sslDeploy (COS key+cert upload + wd.xiehuiyi.com deploy with host password)
  const w4 = await broker.invokeService(corr, writeHandle, 'w4', {
    apiGroup: 'sslDeploy',
    siteId: '869',
    domain: 'ssl-tool.example.test',
    yunType: 'aliyun',
    certFile: TEST_CERT,
    keyFile: TEST_KEY,
  }, 'eff-super-4');
  assert.equal(w4.error, undefined);
  assert.equal(w4.receipt.outcome, 'accepted');
  assert.equal(w4.output.data.domain, 'ssl-tool.example.test');
  assert.equal(w4.output.data.deployErrno, 0);
  assert.equal(JSON.stringify(w4).includes('super-deploy-secret-pw'), false);
  assert.equal(unresolvedEffects(events).length, 0);

  // 5. Network drop keeps unresolved effect without retry
  mode = 'drop';
  const w5 = await broker.invokeService(corr, writeHandle, 'w5', {
    apiGroup: 'superAdmin', method: 'form', path: '/superAdmin/infoApp/webSetting/pushUrlToBd', params: { siteId: '869' },
  }, 'eff-super-5');
  assert.equal(w5.receipt.outcome, 'unknown');
  assert.equal(unresolvedEffects(events).length, 1);
});

test('xhy-super sslDeploy reads DPAPI-encrypted deployPasswordFile, blocks missing file pre-upload, and refuses uploading deployPasswordFile as cert/key', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-super-dpapi-pw-'));
  const prevEnvPw = process.env.XHY_DEPLOY_PASSWORD;
  delete process.env.XHY_DEPLOY_PASSWORD;
  t.after(() => {
    resetSuperTransport();
    if (prevEnvPw === undefined) delete process.env.XHY_DEPLOY_PASSWORD;
    else process.env.XHY_DEPLOY_PASSWORD = prevEnvPw;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const protectScript = fixtures['protect.ps1'];
  const secretPw = 'dpapi-protected-ssl-deploy-pw-9876';
  const cipher = execFileSync(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', protectScript, 'protect'],
    { input: Buffer.from(JSON.stringify({ password: secretPw }), 'utf8').toString('base64'), encoding: 'utf8', windowsHide: true }
  ).trim();
  const pwFile = path.join(tmp, 'deploy-password.dpapi');
  fs.writeFileSync(pwFile, cipher + '\n', { mode: 0o600 });

  const makeBrokerWithPwFile = deployPasswordFile => {
    const provider = checkProvider({
      id: 'xhy-super-dpapi-pw',
      kind: 'xhy-super',
      origin: 'https://www.shanghuiyi.com',
      deployOrigin: 'https://wd.xiehuiyi.com',
      credentialFile: path.join(tmp, 'super-session.dpapi'),
      protectScript,
      deployPasswordFile,
      frameworkDigest: frameworkDigest(),
    });
    const identity = checkIdentity({ kind: 'super', shId: '225', scope: 'all' });
    const corr = { runId: randomUUID(), invocationId: randomUUID(), attemptId: randomUUID() };
    const events = [];
    const broker = new ServiceBroker({
      correlation: corr,
      identity,
      services: [{ provider, interface: 'xhy.super.write/v1', operation: 'write', effect: 'externalWrite', serviceVersion: '1.0.0', source: 'platform', scope: 'identity' }],
      record: (type, payload) => events.push({ type, payload, eventHash: '0'.repeat(64) }),
    });
    t.after(() => broker.revoke());
    return { broker, corr, events, handle: broker.grants()[0].serviceHandle };
  };

  let fetchCalls = 0;
  let seenDeployUrl = '';
  registerSuperTransport({
    loadSession: () => FAKE_SUPER_SESSION,
    // Deliberately NO deployPassword override -> must decrypt deployPasswordFile via DPAPI!
    fetcher: async (url, init) => {
      fetchCalls += 1;
      if (url.startsWith('https://www.shanghuiyi.com/resource/cos/authV2')) {
        const isCert = String(init.body).includes('fixCrt=true');
        return {
          ok: true, status: 200,
          text: async () => JSON.stringify({
            errno: 0,
            data: {
              key: isCert ? 'cert/dpapi/bundle.pem' : 'cert/dpapi/priv.key',
              credentials: { tmpSecretId: 'AKID_T', tmpSecretKey: 'SEC_T', sessionToken: 'TOK_T' },
            },
          }),
        };
      }
      if (url.includes('.cos.ap-shanghai.myqcloud.com/')) {
        return { ok: true, status: 200, text: async () => '' };
      }
      if (url.startsWith('https://wd.xiehuiyi.com/webDeploy/addHttps?')) {
        seenDeployUrl = url;
        return { ok: true, status: 200, text: async () => JSON.stringify({ errno: 0, msg: secretPw }) };
      }
      throw new Error('unexpected url: ' + url);
    },
  });

  // 1. Real DPAPI-decrypted deployPasswordFile succeeds and secret is never exposed in output/events
  const ok = makeBrokerWithPwFile(pwFile);
  const rOk = await ok.broker.invokeService(ok.corr, ok.handle, 'ssl-dpapi', {
    apiGroup: 'sslDeploy', siteId: '869', domain: 'ssl-tool.example.test', yunType: 'aliyun',
    certFile: TEST_CERT, keyFile: TEST_KEY,
  }, 'eff-dpapi-1');
  assert.equal(rOk.error, undefined);
  assert.equal(rOk.receipt.outcome, 'accepted');
  assert.ok(seenDeployUrl.includes(`password=${secretPw}`));
  assert.equal(JSON.stringify(rOk).includes(secretPw), false);
  assert.equal(JSON.stringify(ok.events).includes(secretPw), false);

  // 2. Attempting to upload deployPasswordFile as keyFile/certFile is blocked BEFORE any fetch
  const beforeBlock = fetchCalls;
  const rBlock = await ok.broker.invokeService(ok.corr, ok.handle, 'ssl-leak', {
    apiGroup: 'sslDeploy', siteId: '869', domain: 'ssl-tool.example.test', yunType: 'aliyun',
    certFile: TEST_CERT, keyFile: pwFile,
  }, 'eff-dpapi-2');
  assert.equal(rBlock.receipt.outcome, 'not_sent');
  assert.equal(rBlock.error.code, 'identityDenied');
  assert.equal(fetchCalls, beforeBlock);

  // 3. Missing deployPasswordFile fails BEFORE any COS upload (zero fetches)
  const miss = makeBrokerWithPwFile(path.join(tmp, 'does-not-exist.dpapi'));
  const rMiss = await miss.broker.invokeService(miss.corr, miss.handle, 'ssl-miss', {
    apiGroup: 'sslDeploy', siteId: '869', domain: 'ssl-tool.example.test', yunType: 'aliyun',
    certFile: TEST_CERT, keyFile: TEST_KEY,
  }, 'eff-dpapi-3');
  assert.equal(rMiss.receipt.outcome, 'not_sent');
  assert.equal(rMiss.error.code, 'identityDenied');
  assert.equal(fetchCalls, beforeBlock);

  // 4. allowedUploadDirs=[] restricts certFile/keyFile strictly to workDir (blocks external test-fixtures before fetch)
  const strictWork = path.join(tmp, 'strict-work');
  fs.mkdirSync(strictWork, { recursive: true });
  const strictProvider = checkProvider({
    id: 'xhy-super-acl',
    kind: 'xhy-super',
    origin: 'https://www.shanghuiyi.com',
    deployOrigin: 'https://wd.xiehuiyi.com',
    credentialFile: path.join(tmp, 'super-session.dpapi'),
    protectScript,
    deployPasswordFile: pwFile,
    allowedUploadDirs: [],
    frameworkDigest: frameworkDigest(),
  });
  const strictCorr = { runId: randomUUID(), invocationId: randomUUID(), attemptId: randomUUID() };
  const strictBroker = new ServiceBroker({
    correlation: strictCorr,
    identity: checkIdentity({ kind: 'super', shId: '225', scope: 'all' }),
    workDir: strictWork,
    services: [{ provider: strictProvider, interface: 'xhy.super.write/v1', operation: 'write', effect: 'externalWrite', serviceVersion: '1.0.0', source: 'platform', scope: 'identity' }],
    record: () => {},
  });
  t.after(() => strictBroker.revoke());
  const strictHandle = strictBroker.grants()[0].serviceHandle;
  const rStrictBlock = await strictBroker.invokeService(strictCorr, strictHandle, 'ssl-acl-block', {
    apiGroup: 'sslDeploy', siteId: '869', domain: 'ssl-tool.example.test', yunType: 'aliyun',
    certFile: TEST_CERT, keyFile: TEST_KEY,
  }, 'eff-dpapi-4');
  assert.equal(rStrictBlock.receipt.outcome, 'not_sent');
  assert.equal(rStrictBlock.error.code, 'identityDenied');
  assert.equal(fetchCalls, beforeBlock);
});

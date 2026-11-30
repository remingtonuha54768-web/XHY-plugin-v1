import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { moduleAt, mutate, profile, root, selection, temporary } from './helpers.mjs';
import { freezeLocalExtension, inspectLocalExtension, verifyLocalExtension } from '../dist/packages/registry/local-extensions.js';
import { ModuleStore } from '../dist/packages/registry/store.js';
import { loadPlan, submissionForError, submitTask, submissionStatus, taskStatus } from '../dist/packages/supervisor/tasks.js';
import { reconcileTask } from '../dist/packages/supervisor/reconcile.js';
import { runTask } from '../dist/packages/supervisor/run.js';
import { compileWorkflow } from '../dist/packages/workflow/definition.js';

const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const hostTrust = extensions => ({ schemaVersion: 1, extensions });
const endpointList = endpoints => ({ schemaVersion: 1, endpoints });
const targetEndpoint = { method: 'get', path: '/offlineFixture/value', effect: 'read' };

function fixture(t) {
  const directory = temporary(t);
  const module = moduleAt(directory, 'source', manifest => { manifest.id = 'local.reviewed-echo'; });
  const endpointsFile = path.join(directory, 'extra-endpoints.json');
  const trustFile = path.join(directory, 'trusted-extensions.json');
  const out = path.join(directory, 'review');
  write(endpointsFile, endpointList([targetEndpoint]));
  return { directory, module, endpointsFile, trustFile, out };
}

test('extension CLI inspects without running code and freezes only the operator-pinned package and endpoints', t => {
  const { directory, module, endpointsFile, trustFile, out } = fixture(t);
  for (const entry of ['src/worker.mjs', 'tests/run.mjs']) {
    fs.writeFileSync(path.join(module, entry), 'throw new Error("fixtures must not execute");\n');
  }
  const run = (action, args, code = 0) => {
    const result = spawnSync(process.execPath, [path.join(root, 'dist/apps/cli/main.js'), 'extension', action, ...args],
      { cwd: directory, encoding: 'utf8', windowsHide: true, timeout: 10_000 });
    assert.equal(result.status, code, result.stderr || result.error?.message);
    return JSON.parse(code === 0 ? result.stdout : result.stderr);
  };
  const source = ['--directory', module, '--endpoints', endpointsFile];
  const report = run('inspect', source);
  assert.equal(report.status, 'candidate');
  assert.equal(report.id, 'local.reviewed-echo');
  assert.equal(report.operations[0].id, 'echo');
  assert.deepEqual(report.endpoints, [targetEndpoint]);
  const entry = { id: report.id, version: report.version, packageDigest: report.packageDigest,
    extraEndpointsDigest: report.extraEndpointsDigest, approvedAt: '2026-11-30T00:00:00Z' };

  const freeze = [...source, '--trust', trustFile, '--out', out];
  write(trustFile, hostTrust([]));
  assert.equal(run('freeze', freeze, 1).code, 'identityDenied');
  assert.equal(fs.existsSync(out), false);
  write(trustFile, hostTrust([entry, entry]));
  assert.equal(run('freeze', freeze, 1).code, 'inputInvalid');
  write(trustFile, hostTrust([entry]));
  const sealed = run('freeze', freeze);
  assert.equal(sealed.status, 'frozen');
  assert.deepEqual(sealed.trust, entry);
  assert.equal(run('freeze', freeze, 1).code, 'dependencyConflict');

  fs.appendFileSync(path.join(module, 'src/worker.mjs'), '// edit source after the snapshot\n');
  write(endpointsFile, endpointList([{ ...targetEndpoint, path: '/offlineFixture/changed' }]));
  const verify = ['--directory', out, '--trust', trustFile];
  assert.equal(run('verify', verify).reviewDigest, sealed.reviewDigest);
  assert.equal(run('freeze', [...source, '--trust', trustFile, '--out', path.join(directory, 'changed')], 1).code, 'versionMismatch');
  write(trustFile, hostTrust([]));
  assert.equal(run('verify', verify, 1).code, 'identityDenied');
});

test('extension snapshot verification rejects changed copied content and keeps optional endpoint presence bound', t => {
  const { directory, module, endpointsFile, trustFile, out } = fixture(t);
  const report = inspectLocalExtension(module);
  assert.equal(report.extraEndpointsDigest, null);
  const entry = { id: report.id, version: report.version, packageDigest: report.packageDigest,
    extraEndpointsDigest: null, approvedAt: '2026-11-30T00:00:00.000Z' };
  write(trustFile, hostTrust([entry]));
  assert.throws(() => freezeLocalExtension({ directory: module, trustFile, endpointsFile, out }), { code: 'versionMismatch' });
  assert.throws(() => freezeLocalExtension({ directory: module, trustFile, out: path.join(module, 'nested') }), { code: 'inputInvalid' });
  freezeLocalExtension({ directory: module, trustFile, out });
  assert.equal(verifyLocalExtension(out, trustFile).status, 'verified');
  fs.copyFileSync(endpointsFile, path.join(out, 'extra-endpoints.json'));
  assert.throws(() => verifyLocalExtension(out, trustFile), { code: 'versionMismatch' });

  const withEndpoints = inspectLocalExtension(module, endpointsFile);
  write(trustFile, hostTrust([{ ...entry, extraEndpointsDigest: withEndpoints.extraEndpointsDigest }]));
  const pinned = path.join(directory, 'review-with-endpoints');
  freezeLocalExtension({ directory: module, trustFile, endpointsFile, out: pinned });
  write(path.join(pinned, 'extra-endpoints.json'), endpointList([{ ...targetEndpoint, effect: 'write' }]));
  assert.throws(() => verifyLocalExtension(pinned, trustFile), { code: 'versionMismatch' });
  fs.copyFileSync(endpointsFile, path.join(pinned, 'extra-endpoints.json'));
  fs.appendFileSync(path.join(pinned, 'package', 'src', 'worker.mjs'), '// changed after review\n');
  assert.throws(() => verifyLocalExtension(pinned, trustFile), { code: 'versionMismatch' });
});

test('extension admission rejects non-isolated operations, built-in paths, aliases, and duplicate endpoints', t => {
  const { directory, module, endpointsFile } = fixture(t);
  const legacy = moduleAt(directory, 'legacy', manifest => {
    manifest.id = 'local.legacy';
    manifest.operations[0].executor = 'legacy-isolated';
  });
  assert.throws(() => inspectLocalExtension(legacy), { code: 'manifestInvalid' });
  for (const path of ['/Form/Save', '/album/42/detail', '/ADMIN/offlineFixture/value']) {
    write(endpointsFile, endpointList([{ ...targetEndpoint, path }]));
    assert.throws(() => inspectLocalExtension(module, endpointsFile), { code: 'dependencyConflict' });
  }
  write(endpointsFile, endpointList([targetEndpoint, { ...targetEndpoint, path: targetEndpoint.path.toUpperCase() }]));
  assert.throws(() => inspectLocalExtension(module, endpointsFile), { code: 'dependencyConflict' });
  for (const path of ['//offlineFixture/value', '/offlineFixture/value/', '/offlineFixture/%2Fvalue']) {
    write(endpointsFile, endpointList([{ ...targetEndpoint, path }]));
    assert.throws(() => inspectLocalExtension(module, endpointsFile), { code: 'inputInvalid' });
  }
});

const taskInput = { text: '合成扩展', sourceId: '9223372036854775801' };
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

function reviewedTask(t, { editManifest, includeEndpoints = true } = {}) {
  const source = fixture(t);
  if (editManifest) mutate(source.module, editManifest);
  const endpointsFile = includeEndpoints ? source.endpointsFile : undefined;
  const { id, version, packageDigest, extraEndpointsDigest } = inspectLocalExtension(source.module, endpointsFile);
  const trust = hostTrust([{ id, version, packageDigest, extraEndpointsDigest, approvedAt: '2026-11-30T00:00:00Z' }]);
  write(source.trustFile, trust);
  const review = freezeLocalExtension({ directory: source.module, endpointsFile, trustFile: source.trustFile, out: source.out });
  const store = new ModuleStore(path.join(source.directory, 'store'));
  store.initialize();
  store.install(source.module, { packageDigest });
  const hostApprovalPath = path.join(store.root, 'trusted-extensions.json');
  write(hostApprovalPath, trust);
  const profileValue = profile([selection(id, { prefix: '已核验 ' })]);
  const profilePath = path.join(source.directory, 'profile.json');
  const inputPath = path.join(source.directory, 'input.json');
  write(profilePath, profileValue);
  write(inputPath, taskInput);
  const options = { store: store.root, module: id, operation: 'echo', profile: profilePath, input: inputPath,
    runDir: path.join(source.directory, 'task'), submissionId: 'reviewed-fixture', extensionReview: source.out };
  return { source, review, store, hostApprovalPath, profileValue, options };
}

test('reviewed extension runs through task submit and reconciles using the private copies after revocation', { timeout: 30000 }, async t => {
  const { source, review, hostApprovalPath, options } = reviewedTask(t);
  await assert.rejects(submitTask({ ...options, extensionReview: undefined }), { code: 'identityDenied' });
  assert.equal(submissionStatus(options.store, options.submissionId, options.runDir).acceptance, 'unrecorded');
  const flags = { store: options.store, profile: options.profile, module: options.module, operation: options.operation, input: options.input,
    'run-dir': options.runDir, 'submission-id': options.submissionId, 'extension-review': options.extensionReview };
  const cli = spawnSync(process.execPath, [path.join(root, 'dist/apps/cli/main.js'), 'task', 'submit',
    ...Object.entries(flags).flatMap(([name, value]) => ['--' + name, value])],
  { cwd: source.directory, encoding: 'utf8', windowsHide: true, timeout: 20000 });
  assert.equal(cli.status, 0, cli.stderr || cli.error?.message);
  const accepted = JSON.parse(cli.stdout);
  assert.equal(accepted.acceptance, 'accepted');

  const deadline = Date.now() + 15000;
  const journalWriter = path.join(options.runDir, 'journal', '.writer');
  let state = taskStatus(options.runDir);
  while ((['prepared', 'running'].includes(state.status) || fs.existsSync(journalWriter)) && Date.now() < deadline) {
    await delay(60);
    state = taskStatus(options.runDir);
  }
  assert.equal(state.status, 'completed', JSON.stringify(state.error));
  assert.equal(fs.existsSync(journalWriter), false);
  assert.equal(state.cleanupStatus, 'verified');
  assert.deepEqual(state.output, { ...taskInput, text: '已核验 ' + taskInput.text });
  assert.deepEqual(state.effects, []);
  assert.equal(state.serviceRequests ?? 0, 0);
  const plan = loadPlan(options.runDir);
  assert.equal(plan.localExtension.reviewDigest, review.reviewDigest);
  assert.equal(plan.localExtension.trust.extraEndpointsDigest, review.trust.extraEndpointsDigest);
  assert.ok(!JSON.stringify(plan.localExtension).includes(source.out));
  assert.deepEqual(read(path.join(options.runDir, 'review.json')), plan.localExtension);
  const copiedEndpoints = path.join(options.runDir, 'extra-endpoints.json');
  assert.deepEqual(read(copiedEndpoints), endpointList([targetEndpoint]));

  assert.equal((await submitTask(options)).duplicate, true);
  write(options.input, { ...taskInput, text: '参数变化' });
  await assert.rejects(submitTask(options), { code: 'dependencyConflict' });
  write(hostApprovalPath, hostTrust([]));
  fs.unlinkSync(path.join(source.out, 'review.json'));
  const recovered = await reconcileTask(options.runDir);
  assert.equal(recovered.recovery.localExtensionVerified, true);
  assert.equal(recovered.recovery.sentRequests, 0);
  assert.deepEqual(recovered.output, state.output);
  assert.equal(submissionStatus(options.store, options.submissionId, options.runDir).taskId, accepted.taskId);

  write(copiedEndpoints, endpointList([{ ...targetEndpoint, path: '/offlineFixture/tampered' }]));
  await assert.rejects(reconcileTask(options.runDir), { code: 'versionMismatch' });
});

test('extension task preparation rejects missing host approval, different installation bytes, services and workflow selection', async t => {
  const { source, review, store, hostApprovalPath, profileValue, options } = reviewedTask(t);
  fs.unlinkSync(hostApprovalPath);
  await assert.rejects(submitTask(options), { code: 'identityDenied' });
  write(hostApprovalPath, hostTrust([review.trust]));
  await assert.rejects(submitTask({ ...options, simulation: 'unused.json' }), { code: 'identityDenied' });
  const altered = moduleAt(source.directory, 'different-package', manifest => { manifest.id = options.module; });
  fs.appendFileSync(path.join(altered, 'src/worker.mjs'), '// different approved package\n');
  const changed = inspectLocalExtension(altered);
  write(hostApprovalPath, hostTrust([{ ...review.trust, packageDigest: changed.packageDigest, extraEndpointsDigest: null }]));
  const otherReview = path.join(source.directory, 'other-review');
  freezeLocalExtension({ directory: altered, trustFile: hostApprovalPath, out: otherReview });
  await assert.rejects(submitTask({ ...options, extensionReview: otherReview }), { code: 'versionMismatch' });
  assert.equal(submissionStatus(store.root, options.submissionId, options.runDir).acceptance, 'unrecorded');
  assert.equal(fs.existsSync(options.runDir), false);

  const external = reviewedTask(t, { editManifest(manifest) { manifest.requires = [
    { interface: 'xhy.admin.read/v1', version: '^1.0.0', optional: true, scope: 'identity' },
  ]; } });
  await assert.rejects(submitTask(external.options), { code: 'identityDenied' });
  const workflow = { schemaVersion: 1, id: 'local-fixture', maxParallel: 1, failurePolicy: 'failFast',
    inputSchema: read(path.join(source.module, 'schemas/input.json')), outputSchema: read(path.join(source.module, 'schemas/output.json')),
    nodes: [{ id: 'echo', select: { module: options.module, operation: 'echo' }, needs: [], inputs: {} }], outputs: {} };
  assert.throws(() => compileWorkflow(store, { profile: profileValue, bundles: [] }, workflow, taskInput), { code: 'identityDenied' });
});

test('a delayed supervisor refuses revoked approval and a changed task copy before starting a worker', async t => {
  for (const tamper of ['revoked', 'changed-copy']) await t.test(tamper, async subtest => {
    const { hostApprovalPath, options } = reviewedTask(subtest, { includeEndpoints: tamper === 'changed-copy' });
    const log = path.join(options.runDir, 'supervisor.log');
    const open = fs.openSync;
    const interruption = new Error('synthetic interruption after durable acceptance');
    fs.openSync = (file, ...rest) => {
      if (file === log && rest[0] === 'wx') throw interruption;
      return open(file, ...rest);
    };
    try { await assert.rejects(submitTask(options), error => error === interruption && Boolean(submissionForError(error))); }
    finally { fs.openSync = open; }
    assert.equal(submissionStatus(options.store, options.submissionId, options.runDir).acceptance, 'accepted');
    if (tamper === 'revoked') write(hostApprovalPath, hostTrust([]));
    else write(path.join(options.runDir, 'extra-endpoints.json'), endpointList([{ ...targetEndpoint, effect: 'write' }]));

    const state = await runTask(options.runDir, {
      create() { assert.fail('extension must never request a broker'); },
      release() { assert.fail('extension has no broker'); },
    });
    assert.equal(state.status, 'failed');
    assert.equal(state.cleanupStatus, 'not-started');
    assert.equal(state.error.code, tamper === 'revoked' ? 'identityDenied' : 'versionMismatch');
    assert.equal(fs.existsSync(path.join(options.runDir, 'job-config.json')), false);
  });
});

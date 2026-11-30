'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const api = require('./api.cjs'), transport = require('./transport.cjs');
const {id, hash} = require('../../core/values.cjs');
const {loadRegistry} = require('../../core/registry.cjs');
const {createRun, openRun, read, writeNew, error} = require('../../core/runs/storage.cjs');
const {acquire, resource} = require('../../core/runs/locks.cjs');
const {diagnostic} = require('../../core/diagnostics.cjs');
const ROOT = path.resolve(__dirname, '../../..');
const CONTRACTS = ['admin.album.list.v1', 'admin.album.detail.v1', 'admin.album.photo.add.v1', 'admin.album.create.v1'];
const IMPLEMENTATION = ['packages/domain/album/run.cjs', 'packages/domain/album/api.cjs',
  'packages/domain/album/transport.cjs', 'packages/core/runs/storage.cjs', 'packages/core/runs/locks.cjs',
  'packages/core/transport/admin-request.cjs', 'packages/core/transport/read.cjs',
  'packages/core/values.cjs', 'packages/core/diagnostics.cjs', 'packages/core/registry.cjs', 'sign.cjs', 'package-lock.json'];
function binding(registry) {
  return {
    contractHashes: Object.fromEntries(CONTRACTS.map(c => [c, registry.contractHashes[c]])),
    adapters: Object.fromEntries(CONTRACTS.map(c => [c, registry.catalog.bindings[c]])),
    implementationHashes: Object.fromEntries(IMPLEMENTATION.map(file => [file, hash(fs.readFileSync(path.join(ROOT, file), 'utf8'))])),
    nodeMajor: process.versions.node.split('.')[0]
  };
}
function select(target, identity, load) {
  if (!target || Object.keys(target).some(k => k !== 'shId')) throw error('INVALID_INPUT', 'target 只接受 shId');
  if (!identity || typeof identity !== 'object' || Array.isArray(identity) ||
    Object.keys(identity).some(k => !['branchId', 'adminId'].includes(k))) throw error('INVALID_INPUT', 'identity 只接受 branchId/adminId');
  const selector = {shId: id(target.shId)};
  for (const [k, v] of Object.entries(identity)) selector[k] = id(v);
  const session = load(selector);
  if (!session) throw error('CREDENTIAL_UNREADABLE', '没有匹配会话');
  for (const [k, v] of Object.entries(selector)) if (id(session[k] ?? (k === 'branchId' ? '0' : undefined)) !== v) throw error('SCOPE_MISMATCH', '会话与目标身份不符');
  return {session, identity: {shId: id(session.shId), branchId: id(session.branchId ?? '0'), adminId: id(session.adminId)}};
}
function readBinding(value) {
  return {...value, contractHashes: Object.fromEntries(Object.entries(value.contractHashes).filter(([k]) => k.endsWith('.list.v1') || k.endsWith('.detail.v1'))),
    adapters: Object.fromEntries(Object.entries(value.adapters).filter(([k]) => k.endsWith('.list.v1') || k.endsWith('.detail.v1')))};
}
function assessed(registry, identity, readOnly = false) {
  const capability = registry.capabilities['album.create'];
  if ((!readOnly && capability?.lifecycle !== 'ready') || capability?.implementationId !== 'album-create-v1') throw error('CONTRACT_UNRESOLVED', '相册创建未开放');
  const retired = new Set(registry.catalog.assessments.map(a => a.supersedes).filter(Boolean));
  for (const a of registry.catalog.assessments) {
    if (!retired.has(a.assessmentId) && CONTRACTS.includes(a.contractId) && (!readOnly || registry.contracts[a.contractId].effect === 'read') &&
      Object.entries(a.scope).every(([k, v]) => String(k === 'authKind' ? 'admin' : identity[k]) === String(v)) &&
      ['suspected-drift', 'confirmed-drift'].includes(a.state)) throw error('CONTRACT_DRIFT', '适用范围有未解决契约评估');
  }
}
function summarize(run) {
  const s = run.state;
  return {runDir: run.dir, runId: run.plan.runId, capabilityId: 'album.create', status: s.status,
    albums: run.plan.records.map((_r, i) => {
      const step = s.steps.find(v => v.stepId === `album-${i}`);
      return {index: i, albumId: step.resultId || null, status: step.status};
    }), steps: s.steps.map(v => ({stepId: v.stepId, status: v.status, resultId: v.resultId || null})),
    error: s.error || null, writeCount: s.steps.filter(v => v.status !== 'planned').length};
}
function makeSteps(records) {
  return records.flatMap((row, rowIndex) => [
    ...row.images.map((_image, imageIndex) => ({stepId: `photo-${rowIndex}-${imageIndex}`, rowIndex, imageIndex,
      contractId: 'admin.album.photo.add.v1'})),
    {stepId: `album-${rowIndex}`, rowIndex, contractId: 'admin.album.create.v1'}
  ]);
}
async function preview(input, directory, deps) {
  if (!input || Object.keys(input).some(k => !['target', 'identity', 'args'].includes(k))) throw error('INVALID_INPUT', '输入只接受 target/identity/args');
  const {session, identity} = select(input.target, input.identity || {}, deps.load);
  const registry = (deps.registry || loadRegistry)(); assessed(registry, identity);
  const normalized = api.normalize(input.args, session);
  for (const row of Array.isArray(input.args) ? input.args : [input.args]) {
    if (Object.keys(row).some(k => !['title', 'publishTime', 'images', 'shId', 'branchId'].includes(k))) throw error('INVALID_INPUT', '相册输入包含未支持字段');
  }
  const records = normalized.map(({title, shootingTime, images}) => ({title, shootingTime, images}));
  const steps = makeSteps(records), runId = crypto.randomUUID();
  const run = createRun(directory, {schemaVersion: 1, capabilityId: 'album.create', runId, identity,
    createdAt: new Date().toISOString(), records, steps, binding: binding(registry), catalogSnapshotHash: registry.snapshotHash},
  {status: 'preparing', steps: steps.map(v => ({stepId: v.stepId, status: 'planned'}))});
  const unlock = acquire(path.join(run.dir, 'run.lock'));
  try {
    const request = transport.reader(registry, session, deps);
    for (const row of records) await checkTitle(session, row.title, request);
    run.save({...run.state, status: 'preview'}, 'preview-checked');
    writeNew(path.join(run.dir, 'catalog.snapshot.json'), registry.catalog);
    return summarize(run);
  } catch (e) {
    run.save({...run.state, status: 'blocked', error: e.code || 'PREVIEW_FAILED'}, 'preview-failed'); throw e;
  } finally { unlock(); }
}
async function checkTitle(session, title, request) {
  const found = await api.list(session, {page: 1, limit: 100, keyword: title}, request);
  if (Number(found.count) || found.list.length) throw error('PRECONDITION_CHANGED', '存在标题匹配相册，未继续新增');
}
function photoIds(plan, state, index) {
  return plan.records[index].images.map((_v, i) => {
    const step = state.steps.find(v => v.stepId === `photo-${index}-${i}`);
    if (!['accepted', 'verified'].includes(step.status) || !step.resultId) throw error('RESOURCE_UNRESOLVED', '图片步骤没有确定返回 ID');
    return id(step.resultId);
  });
}
async function candidates(session, title, request) {
  let count; const rows = [], seen = new Set();
  for (let page = 1; page <= 3000; page++) {
    const data = await api.list(session, {page, limit: 100, keyword: title}, request);
    const current = Number(data.count);
    if (!Number.isSafeInteger(current) || current < 0) throw error('CONTRACT_DRIFT', '相册分页总数不安全');
    if (count === undefined) count = current;
    if (count !== current) throw error('CONTRACT_DRIFT', '回查期间相册总数变化');
    for (const row of data.list) {
      const key = id(row.id);
      if (seen.has(key)) throw error('CONTRACT_DRIFT', '相册列表存在重复 ID');
      seen.add(key); rows.push(row);
    }
    if (rows.length > count) throw error('CONTRACT_DRIFT', '相册数量超过总数');
    if (rows.length === count) return rows.filter(v => v.title === title);
    if (!data.list.length) throw error('CONTRACT_DRIFT', '相册分页提前结束');
  }
  throw error('CONTRACT_DRIFT', '相册分页超过上限');
}
async function reconcileStep(plan, state, rowIndex, session, request) {
  const step = state.steps.find(v => v.stepId === `album-${rowIndex}`);
  if (step.status === 'planned') return;
  const expected = {...plan.records[rowIndex], photoIds: photoIds(plan, state, rowIndex)};
  const ids = step.resultId ? [step.resultId] : (await candidates(session, expected.title, request)).map(v => id(v.id));
  const matches = [];
  for (const albumId of ids) {
    const detail = await api.detail(session, albumId, request); // Network/auth/ownership failures are never swallowed.
    try { api.verifyCreated(detail, expected, plan.identity); matches.push(albumId); }
    catch { /* A mismatched candidate is not this run's verified result. */ }
  }
  if (matches.length !== 1) throw error('READBACK_MISMATCH', '未找到唯一且完整匹配的相册；未重放');
  step.resultId = matches[0]; step.status = 'verified'; step.verifiedAt = new Date().toISOString();
}
function pendingOwner(run, marker) {
  if (marker && (marker.runId !== run.plan.runId || marker.runDir !== run.dir || marker.planHash !== run.plan.planHash)) {
    throw error('RESOURCE_UNRESOLVED', '该协会存在其他任务待核验写入，先处理原任务');
  }
}
function clearKnown(run, gate) {
  const marker = gate.pending(); pendingOwner(run, marker);
  if (!marker) return;
  const step = run.state.steps.find(v => v.stepId === marker.stepId);
  if (!step) throw error('RUN_CORRUPT', '资源收据引用未知步骤');
  const spec = run.plan.steps.find(v => v.stepId === marker.stepId);
  if (step.status === 'planned' || step.status === 'verified' ||
    (step.status === 'accepted' && spec.contractId === 'admin.album.photo.add.v1')) gate.clear(marker);
}
function completed(plan, state) {
  return plan.records.every((_r, i) => state.steps.find(v => v.stepId === `album-${i}`).status === 'verified');
}
async function operate(directory, mode, deps) {
  if (!['apply', 'resume', 'verify', 'reconcile', 'cancel'].includes(mode)) throw error('INVALID_INPUT', '未知任务操作，未发送');
  let initial = openRun(directory);
  const unlock = acquire(path.join(initial.dir, 'run.lock'));
  let release;
  try {
    const run = openRun(initial.dir), plan = run.plan;
    if (['apply', 'resume'].includes(mode) && run.state.status === 'completed') return summarize(run);
    if (['apply', 'resume'].includes(mode) && run.state.status === 'cancelled') throw error('CANCELLED', '任务已取消，不能恢复写入');
    const gate = resource(plan.identity.shId, deps.resourceRoot);
    release = gate.acquire(); pendingOwner(run, gate.pending()); clearKnown(run, gate);
    const cancelled = () => {
      const f = path.join(run.dir, 'cancel.request.json');
      if (!fs.existsSync(f)) return !!deps.signal?.aborted;
      const marker = read(f);
      if (marker.runId !== plan.runId || marker.planHash !== plan.planHash) throw error('RUN_CORRUPT', '取消标记不匹配');
      return true;
    };
    const stop = () => {
      const state = structuredClone(run.state);
      for (const s of state.steps) if (s.status === 'dispatching') s.status = 'unknown';
      state.status = state.steps.some(s => ['unknown', 'dispatching'].includes(s.status)) ? 'unknown' : 'cancelled';
      run.save(state, 'cancelled'); return summarize(run);
    };
    if (mode === 'cancel') return stop();
    const registry = (deps.registry || loadRegistry)();
    if (hash(readBinding(binding(registry))) !== hash(readBinding(plan.binding))) throw error('VERSION_MISMATCH', '任务绑定的只读实现或契约版本不同，禁止自动核验');
    const {session, identity} = select({shId: plan.identity.shId},
      {branchId: plan.identity.branchId, adminId: plan.identity.adminId}, deps.load);
    assessed(registry, identity, true);
    const request = transport.reader(registry, session, deps);
    // Reconcile every possibly sent creation before considering any new write.
    let state = structuredClone(run.state);
    for (const s of state.steps) if (s.status === 'dispatching') s.status = 'unknown';
    run.save(state, 'recovery-start');
    try {
      for (let i = 0; i < plan.records.length; i++) {
        if (state.steps.some(s => s.stepId.startsWith(`photo-${i}-`) && s.status === 'unknown')) continue;
        await reconcileStep(plan, state, i, session, request);
        run.save(state, 'readback'); clearKnown(run, gate);
      }
      if (completed(plan, state)) {
        state.status = 'completed'; delete state.error; run.save(state, 'completed'); return summarize(run);
      }
      if (state.steps.some(s => s.status === 'unknown')) {
        state.status = 'unknown'; state.error = 'RESOURCE_UNRESOLVED'; run.save(state, 'unresolved'); return summarize(run);
      }
      if (['reconcile', 'verify'].includes(mode)) {
        state.status = 'paused'; delete state.error; run.save(state, 'readback-only'); return summarize(run);
      }
      if (hash(binding(registry)) !== hash(plan.binding)) throw error('VERSION_MISMATCH', '任务绑定的写入版本不同，禁止自动续写');
      assessed(registry, identity);
      if (cancelled()) return stop();
      for (let rowIndex = 0; rowIndex < plan.records.length; rowIndex++) {
        const row = plan.records[rowIndex];
        if (state.steps.find(s => s.stepId === `album-${rowIndex}`).status === 'verified') continue;
        await checkTitle(session, row.title, request);
        for (const spec of plan.steps.filter(v => v.rowIndex === rowIndex)) {
          if (cancelled()) return stop();
          let step = state.steps.find(v => v.stepId === spec.stepId);
          if (step.status !== 'planned') continue;
          const params = spec.contractId === 'admin.album.photo.add.v1'
            ? {photo: row.images[spec.imageIndex], type: 1, online: 1}
            : {title: row.title, shootingTime: row.shootingTime, thumbImg: row.images[0], type: 1,
              tagId: '', source: '', publishStatus: 0, photoCount: row.images.length,
              addPhotoList: photoIds(plan, state, rowIndex).join(',')};
          const req = transport.prepare(registry, session, spec.contractId, params);
          clearKnown(run, gate);
          if (gate.pending()) throw error('RESOURCE_UNRESOLVED', '仍有待核验步骤');
          const marker = {runId: plan.runId, runDir: run.dir, planHash: plan.planHash, stepId: step.stepId};
          gate.mark(marker);
          step.status = 'dispatching'; step.requestFingerprint = hash({params, identity, contractId: spec.contractId});
          state.status = 'running'; delete state.error; run.save(state, 'dispatching');
          try {
            const response = await transport.send(req, session, deps);
            await deps.afterResponse?.(spec); // Fault injection is library-only, never a CLI flag.
            const resultId = id(spec.contractId === 'admin.album.photo.add.v1' ? response.data : response.data?.id);
            if (resultId === '0') throw error('RESPONSE_INVALID', '新增接口返回零 ID，写入结果待核验');
            const next = structuredClone(state), nextStep = next.steps.find(v => v.stepId === spec.stepId);
            nextStep.resultId = resultId; nextStep.status = 'accepted'; nextStep.receivedAt = new Date().toISOString();
            run.save(next, 'accepted'); state = next; step = nextStep;
          } catch (e) {
            state = structuredClone(run.state); step = state.steps.find(v => v.stepId === spec.stepId);
            if (step.status === 'dispatching') step.status = e.requestSent === false ? 'planned' : 'unknown';
            state.status = step.status === 'planned' ? 'paused' : 'unknown';
            state.error = e.code || 'WRITE_UNKNOWN'; state.diagnostic = diagnostic(e); run.save(state, 'send-failed'); clearKnown(run, gate);
            throw e;
          }
          clearKnown(run, gate);
          if (spec.contractId === 'admin.album.create.v1') {
            await reconcileStep(plan, state, rowIndex, session, request);
            run.save(state, 'verified'); clearKnown(run, gate);
          }
          await deps.afterStep?.(spec);
        }
      }
      state.status = 'completed'; delete state.error; run.save(state, 'completed'); return summarize(run);
    } catch (e) {
      state = structuredClone(run.state);
      state.status = state.steps.some(s => ['unknown', 'dispatching'].includes(s.status)) ? 'unknown' : 'needs-attention';
      state.error = e.code || 'EXECUTION_STOPPED'; state.diagnostic = diagnostic(e); run.save(state, 'stopped'); throw e;
    }
  } finally { if (release) release(); unlock(); }
}
function status(directory) { return summarize(openRun(directory)); }
async function cancel(directory, deps) {
  const run = openRun(directory), file = path.join(run.dir, 'cancel.request.json');
  if (run.state.status === 'completed') return summarize(run);
  if (!fs.existsSync(file)) writeNew(file, {runId: run.plan.runId, planHash: run.plan.planHash});
  try { return await operate(directory, 'cancel', deps); }
  catch (e) { if (e.code === 'RUN_LOCKED') return {status: 'cancellation-requested', runDir: run.dir}; throw e; }
}
// Shared readback semantics for the explicitly version-bound recovery adapter.
module.exports = {preview, operate, status, cancel, binding, reconcileStep, pendingOwner, clearKnown, completed, summarize};

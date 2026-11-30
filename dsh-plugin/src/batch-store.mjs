import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import locks from '../../packages/core/runs/locks.cjs';
import { getOperationSchema } from './runtime.mjs';
import { atomicWriteJson } from './task-store.mjs';

const terminal = new Set(['completed', 'failed', 'cancelled', 'needsReview', 'interrupted']);
const cancellable = new Set(['acceptance-unknown', 'accepted', 'prepared', 'running']);
const maxItemBytes = 64 * 1024;
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const problem = (code, message, status = 400) => Object.assign(new Error(message), { code, status });
const asError = error => ({ code: error?.code ?? 'XHY_BATCH_ERROR', message: String(error?.message ?? error).slice(0, 400) });
const clamp = (value, fallback, low, high) => Math.max(low, Math.min(high, Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : fallback));

function mergeInputs(shared, items) {
  const inputs = items.map(item => {
    if (!object(item) || !object(item.input) || (item.key !== undefined && (typeof item.key !== 'string' || item.key.length > 128))) {
      throw problem('XHY_BATCH_INPUT', '每项需要 input 对象和可选的简短 key。');
    }
    const input = { ...shared, ...item.input };
    if (shared.args && item.input.args) input.args = { ...shared.args, ...item.input.args };
    return input;
  });
  if (inputs.some(input => !isDeepStrictEqual(input.target, shared.target ?? inputs[0].target) ||
      !isDeepStrictEqual(input.identity, shared.identity ?? inputs[0].identity))) {
    throw problem('XHY_BATCH_INPUT', '同一批次的目标和身份必须一致。');
  }
  if (Buffer.byteLength(JSON.stringify(inputs)) > 512 * 1024) throw problem('XHY_BATCH_INPUT', '展开后的批次参数超过 512 KiB。');
  return inputs;
}

function project(output, fields) {
  if (!fields.length) return output;
  return Object.fromEntries(fields.flatMap(field => {
    let value = output;
    for (const key of field.split('.')) {
      if (value == null || !Object.hasOwn(value, key)) return [];
      value = value[key];
    }
    return [[field, value]];
  }));
}

export class XhyBatchStore {
  constructor({ taskStore, repoRoot = taskStore.repoRoot, onChange, pollMs = 350, acquireLease } = {}) {
    this.taskStore = taskStore;
    this.repoRoot = repoRoot;
    this.root = path.join(taskStore.dataDir, 'batches');
    this.exportDir = path.join(taskStore.dataDir, 'batch-exports');
    this.pollMs = pollMs;
    this.onChange = onChange;
    // Use the repository's process-aware lock even before the framework has been initialized.
    this.acquireLease = acquireLease ?? (file => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      return { release: locks.acquire(file) };
    });
    this.active = new Map();
    this.closed = false;
  }

  close() { this.closed = true; }

  #file(id) {
    if (typeof id !== 'string' || !/^batch-[a-f0-9-]{36}$/.test(id)) throw problem('XHY_BATCH_NOT_FOUND', '没有该批次。', 404);
    return path.join(this.root, id + '.json');
  }

  #read(id) {
    const file = this.#file(id);
    if (!fs.existsSync(file)) throw problem('XHY_BATCH_NOT_FOUND', '没有该批次。', 404);
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }

  #cancelled(batch) { return fs.existsSync(this.#file(batch.batchId) + '.cancel'); }

  #exportPath(outputFile) {
    if (typeof outputFile !== 'string' || !path.isAbsolute(outputFile) ||
        path.relative(this.exportDir, path.dirname(path.resolve(outputFile))) ||
        !/^[a-zA-Z0-9_-]+\.json$/i.test(path.basename(outputFile))) {
      throw problem('XHY_BATCH_OUTPUT_PATH', '导出使用插件数据目录 batch-exports 内的新 JSON 文件。');
    }
    const absolute = path.resolve(outputFile);
    const relativeToRepo = path.relative(this.repoRoot, absolute);
    const insideRepo = !path.isAbsolute(relativeToRepo) && relativeToRepo.split(path.sep)[0] !== '..';
    const protectedDir = path.dirname(absolute).toLowerCase().split(path.sep)
      .some(part => ['.git', '.private', 'chamber-sessions'].includes(part));
    if (insideRepo || protectedDir) throw problem('XHY_BATCH_OUTPUT_PATH', '导出目录须在安装目录与凭据目录之外。');
    fs.mkdirSync(this.exportDir, { recursive: true });
    if (path.relative(this.exportDir, fs.realpathSync.native(this.exportDir)) || fs.existsSync(outputFile)) {
      throw problem('XHY_BATCH_OUTPUT_PATH', '导出目录应为本地目录，目标文件须为新文件。');
    }
    return absolute;
  }

  #save(batch) {
    batch.updatedAt = new Date().toISOString();
    atomicWriteJson(this.#file(batch.batchId), batch);
    this.onChange?.({ type: 'batch.updated', batchId: batch.batchId, status: batch.status });
  }

  #view(batch, { includeItems = true, limit = 50, offset = 0 } = {}) {
    const counts = { total: batch.items.length };
    for (const { status } of batch.items) counts[status] = (counts[status] ?? 0) + 1;
    const cancelled = this.#cancelled(batch);
    const state = cancelled && batch.items.some(item => !terminal.has(item.status)) ? 'cancelling' : batch.status;
    const start = clamp(offset, 0, 0, 100);
    const rows = batch.items.slice(start, start + clamp(limit, 50, 1, 50)).map(({ payload, ...item }) => ({
      ...item, ...(batch.fields.length && payload !== undefined && Buffer.byteLength(JSON.stringify(payload)) <= 8192 ? { output: payload } : {}),
    }));
    return {
      batchId: batch.batchId, domain: batch.domain, operation: batch.operation, effect: 'externalRead', status: state,
      createdAt: batch.createdAt, updatedAt: batch.updatedAt, cancelRequested: cancelled, counts,
      ...(includeItems ? { items: rows } : {}),
      ...(batch.items.some(item => !terminal.has(item.status)) ? { nextAction: '使用 xhy_batch_status 查看进度或取消。' } : {}),
      ...(batch.exported ? { outputFile: batch.outputFile } : {}),
      ...(batch.error ? { error: batch.error } : {}),
      ...(batch.exportError ? { exportError: batch.exportError } : {}),
      note: '模糊检索返回候选记录，业务归属需结合明细核对。',
    };
  }

  #applyTask(batch, item, task) {
    if (!task) return;
    item.taskId = task.taskId ?? item.taskId;
    item.runDir = task.runDir ?? item.runDir;
    item.status = task.status ?? 'acceptance-unknown';
    if (task.error) item.error = asError(task.error);
    else delete item.error;
    if (task.status !== 'completed') return;
    const output = task.output ?? null;
    if (Number.isSafeInteger(output?.data?.total)) item.totalMatched = output.data.total;
    if (batch.fields.length || batch.outputFile) {
      const payload = project(output, batch.fields);
      if (Buffer.byteLength(JSON.stringify(payload)) <= maxItemBytes) item.payload = payload;
      else item.outputOmitted = true;
    }
  }

  async #observe(batch, item) {
    const before = JSON.stringify(item);
    try {
      const task = !item.runDir || ['submitting', 'acceptance-unknown'].includes(item.status)
        ? await this.taskStore.getSubmissionTask(item.submissionId)
        : await this.taskStore.getTaskStatus(item.runDir);
      this.#applyTask(batch, item, task);
      delete item.statusError;
    } catch (error) {
      item.statusError = asError(error);
    }
    const target = item.runDir ?? item.taskId;
    if (this.#cancelled(batch) && target && cancellable.has(item.status) &&
        item.cancelResult?.cancellation !== 'requested') {
      try {
        item.cancelResult = await this.taskStore.cancelTask(target);
        // A status-only reply during acceptance is not a cancellation acknowledgement.
        // Keep the observed task identity and check it again on the next pass.
        if (terminal.has(item.cancelResult?.status)) this.#applyTask(batch, item, item.cancelResult);
      } catch (error) {
        item.cancelResult = { error: asError(error) };
      }
    }
    return before !== JSON.stringify(item);
  }

  #finish(batch) {
    const cancelled = this.#cancelled(batch);
    if (batch.items.some(item => !terminal.has(item.status))) {
      batch.status = cancelled ? 'cancelling' : batch.items.some(item => item.status === 'running') ? 'running' : 'needsReview';
    }
    else if (batch.items.some(item => item.status === 'needsReview')) batch.status = 'needsReview';
    else if (batch.items.some(item => item.status === 'cancelled')) batch.status = 'cancelled';
    else if (batch.items.some(item => item.status === 'interrupted')) batch.status = 'interrupted';
    else if (batch.items.every(item => item.status === 'completed')) batch.status = 'completed';
    else batch.status = batch.items.some(item => item.status === 'completed') ? 'partial_failed' : 'failed';
    if (!batch.outputFile || batch.exported || batch.exportError || batch.items.some(item => !terminal.has(item.status))) return;
    const tmp = path.join(this.exportDir, randomUUID() + '.tmp');
    try {
      this.#exportPath(batch.outputFile);
      if (batch.items.some(item => item.outputOmitted)) throw problem('XHY_BATCH_EXPORT_LIMIT', '子项结果过大。可按子任务回查或指定 pickFields 缩小结果。');
      atomicWriteJson(tmp, { batchId: batch.batchId, items: batch.items });
      fs.linkSync(tmp, batch.outputFile); // Publish the complete file atomically without replacing a destination.
      batch.exported = true;
    } catch (error) {
      batch.exportError = asError(error);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  async #run(batch, inputs, identity, lease) {
    let next = 0;
    let stop = false;
    const worker = async (installed, timeoutMs) => {
      while (!this.closed && !stop && !this.#cancelled(batch) && next < batch.items.length) {
        const item = batch.items[next++];
        item.status = 'submitting';
        this.#save(batch); // Durable correlation precedes the first attempt to dispatch.
        try {
          const result = await this.taskStore.submitTask({
            domain: batch.domain, operation: batch.operation, input: inputs[item.index], identity, readonly: true,
            submissionId: item.submissionId, waitMs: 0, preparedInstallation: installed,
          });
          this.#applyTask(batch, item, result.task);
        } catch (error) {
          item.error = asError(error);
          try {
            const task = await this.taskStore.getSubmissionTask(item.submissionId);
            if (task) this.#applyTask(batch, item, task);
            else item.status = 'failed';
          } catch {
            item.status = 'acceptance-unknown';
          }
        }
        this.#save(batch);
        const deadline = Date.now() + timeoutMs + 90000;
        while (!this.closed && !terminal.has(item.status) && Date.now() < deadline) {
          if (await this.#observe(batch, item)) this.#save(batch);
          if (!terminal.has(item.status)) await delay(this.pollMs);
        }
        // An unresolved dispatch still occupies capacity. Stop acquiring new slots.
        if (!terminal.has(item.status)) stop = true;
        if (batch.delayMs && !stop && !this.#cancelled(batch)) await delay(batch.delayMs);
      }
    };
    try {
      const source = getOperationSchema(batch.domain, batch.operation, this.repoRoot);
      if (source.operation.effect !== 'externalRead' || source.version !== batch.version) {
        throw problem('versionMismatch', '批次准备期间操作版本已变化。');
      }
      if (!this.#cancelled(batch) && !this.closed) {
        const installed = await this.taskStore.ensureDomainInstalled(batch.domain);
        const workers = Array.from({ length: Math.min(batch.concurrency, batch.items.length) }, () =>
          worker(installed, source.operation.limits?.timeoutMs ?? 60000).catch(error => {
            stop = true;
            batch.error ??= asError(error);
          }));
        await Promise.all(workers);
      }
    } catch (error) {
      batch.error = asError(error);
    } finally {
      const cancelled = this.#cancelled(batch);
      for (const item of batch.items) if (item.status === 'queued') item.status = cancelled ? 'cancelled' : 'interrupted';
      try { this.#finish(batch); this.#save(batch); }
      finally { this.active.delete(batch.batchId); lease.release(); }
    }
  }

  async submitBatchRead({ domain, operation, sharedInput = {}, items, identity, maxConcurrency, delayMs = 0,
    pickFields = [], outputFile, waitMs = 5000 }) {
    if (this.closed) throw problem('XHY_BATCH_CLOSED', '批次调度器已关闭。', 409);
    const schema = getOperationSchema(domain, operation, this.repoRoot);
    if (schema.operation.effect !== 'externalRead') throw problem('XHY_BATCH_WRITE_FORBIDDEN', '批次仅接受已收录的只读操作。');
    if (!object(sharedInput) || !Array.isArray(items) || items.length < 1 || items.length > 100 ||
        !Array.isArray(pickFields) || pickFields.length > 20 || pickFields.some(field => typeof field !== 'string' || !/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+){0,10}$/.test(field) || field.length > 128) ||
        !Number.isInteger(delayMs) || delayMs < 0 || delayMs > 2000) {
      throw problem('XHY_BATCH_INPUT', '批次需含 1–100 项，字段裁剪最多 20 项，delayMs 为 0–2000 整数。');
    }
    const inputs = mergeInputs(sharedInput, items);
    const batchId = 'batch-' + randomUUID();
    const batch = {
      schemaVersion: 1, batchId, domain, operation, version: schema.version, status: 'running', createdAt: new Date().toISOString(),
      concurrency: clamp(maxConcurrency, 4, 1, Math.min(schema.operation.limits?.maxParallel ?? 4, 4)),
      delayMs, fields: pickFields, outputFile: outputFile === undefined ? null : this.#exportPath(outputFile),
      items: items.map(({ key }, index) => ({ index, key: key ?? String(index), submissionId: batchId + '-item-' + index, status: 'queued' })),
    };
    const lease = await this.acquireLease(this.#file(batchId) + '.lock');
    try { this.#save(batch); }
    catch (error) { lease.release(); throw error; }
    this.active.set(batchId, batch);
    const work = this.#run(batch, inputs, identity, lease).catch(error => {
      batch.error = asError(error);
      batch.status = 'needsReview';
    });
    const wait = clamp(waitMs, 5000, 0, 15000);
    if (wait) {
      const timer = new AbortController();
      try { await Promise.race([work, delay(wait, undefined, { signal: timer.signal })]); }
      finally { timer.abort(); }
    }
    return this.#view(batch);
  }

  async getBatchStatus(id, options) {
    const snapshot = this.active.get(id) ?? this.#read(id);
    if (this.active.has(id) || (snapshot.status !== 'running' && snapshot.status !== 'cancelling' &&
        snapshot.items.every(item => terminal.has(item.status)))) return this.#view(snapshot, options);
    let lease;
    try { lease = await this.acquireLease(this.#file(id) + '.lock'); }
    catch (error) {
      if (error.code === 'RUN_LOCKED' || error.code === 'storeBusy') return this.#view(snapshot, options);
      throw error;
    }
    try {
      const batch = this.#read(id);
      // Recovery observes old receipts and honours cancellation. Queued work was not dispatched.
      for (const item of batch.items) if (item.status === 'queued') item.status = this.#cancelled(batch) ? 'cancelled' : 'interrupted';
      await Promise.all(batch.items.filter(item => !terminal.has(item.status)).map(item => this.#observe(batch, item)));
      this.#finish(batch);
      this.#save(batch);
      return this.#view(batch, options);
    } finally { lease.release(); }
  }

  async cancelBatch(id, options) {
    const snapshot = this.active.get(id) ?? this.#read(id);
    if (snapshot.items.every(item => terminal.has(item.status))) return this.getBatchStatus(id, options);
    try {
      const fd = fs.openSync(this.#file(id) + '.cancel', 'wx', 0o600);
      try {
        fs.writeFileSync(fd, new Date().toISOString());
        fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
    }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (this.active.has(id)) {
      for (const item of snapshot.items) if (item.status === 'queued') item.status = 'cancelled';
      snapshot.status = 'cancelling';
      this.#save(snapshot);
      return this.#view(snapshot, options);
    }
    return this.getBatchStatus(id, options);
  }
}

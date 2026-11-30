// Same-origin HTTP JSON API + SSE event hub for the DSH Web UI Task Console.
// Mounted on `/api/xhy-admin` (auth: 'required') via `ctx.webServer`.
import {
  REPO_ROOT,
  getOperationSchema,
  listDomainOperations,
  listDomains,
  listLocalSessionsRedacted,
  readLegacyFreezeSummary,
  resolveFrameworkInfo,
} from './runtime.mjs';
import { searchConsoleApiCatalog } from './api-index.mjs';
import { XhyBatchStore } from './batch-store.mjs';

const MAX_BODY_BYTES = 256 * 1024;
const routeIdPattern = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;

function decodeModuleRouteId(segment) {
  let id;
  try { id = decodeURIComponent(segment); } catch { /* A malformed escape is an invalid ID. */ }
  if (!id || id.length > 100 || !routeIdPattern.test(id)) {
    throw Object.assign(new Error('域或操作标识无效。'), { status: 400, code: 'XHY_INVALID_ROUTE_ID' });
  }
  return id;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) {
      throw Object.assign(new Error('请求体超过 256 KiB 上限'), { status: 413, code: 'BODY_TOO_LARGE' });
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('请求体必须为 JSON 对象');
    }
    return parsed;
  } catch (err) {
    throw Object.assign(new Error(`非法 JSON 请求体：${err?.message ?? err}`), { status: 400, code: 'INVALID_JSON' });
  }
}

export function createSseHub({ heartbeatMs = 25000 } = {}) {
  const clients = new Set();
  let timer = null;

  function ensureTimer() {
    if (timer || clients.size === 0) return;
    timer = setInterval(() => {
      for (const res of clients) {
        try { res.write(': ping\n\n'); } catch { clients.delete(res); }
      }
      if (clients.size === 0 && timer) {
        clearInterval(timer);
        timer = null;
      }
    }, heartbeatMs);
    timer.unref?.();
  }

  return {
    subscribe(req, res) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write(`event: ready\ndata: ${JSON.stringify({ at: new Date().toISOString() })}\n\n`);
      clients.add(res);
      ensureTimer();
      const cleanup = () => {
        clients.delete(res);
        if (clients.size === 0 && timer) {
          clearInterval(timer);
          timer = null;
        }
      };
      req.on('close', cleanup);
      res.on('close', cleanup);
    },
    broadcast(event) {
      const frame = `event: update\ndata: ${JSON.stringify({ ...event, at: new Date().toISOString() })}\n\n`;
      for (const res of clients) {
        try { res.write(frame); } catch { clients.delete(res); }
      }
    },
    close() {
      if (timer) { clearInterval(timer); timer = null; }
      for (const res of clients) {
        try { res.end(); } catch { /* ignore */ }
      }
      clients.clear();
    },
  };
}

export function createApiHandler({ taskStore, sseHub, repoRoot = REPO_ROOT, batchStore = new XhyBatchStore({ taskStore, repoRoot }) }) {
  return async function handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const marker = '/api/xhy-admin';
    const idx = url.pathname.indexOf(marker);
    const route = (idx >= 0 ? url.pathname.slice(idx + marker.length) : url.pathname).replace(/\/+$/, '') || '/';
    const method = String(req.method ?? 'GET').toUpperCase();

    try {
      if (method === 'GET' && route === '/events') {
        sseHub.subscribe(req, res);
        return;
      }
      if (method === 'GET' && route === '/overview') {
        const domains = listDomains(repoRoot);
        const sessions = listLocalSessionsRedacted(repoRoot);
        const tasks = await taskStore.listTasks({ limit: 20, refreshLive: false });
        return sendJson(res, 200, {
          ok: true,
          framework: resolveFrameworkInfo(repoRoot),
          legacyFreeze: readLegacyFreezeSummary(repoRoot),
          domains: domains.domains,
          totals: domains.totals,
          sessions,
          recentTaskCount: tasks.length,
        });
      }
      if (method === 'GET' && route === '/sessions') {
        return sendJson(res, 200, { ok: true, ...listLocalSessionsRedacted(repoRoot) });
      }
      if (method === 'GET' && route === '/domains') {
        return sendJson(res, 200, { ok: true, ...listDomains(repoRoot) });
      }
      if (method === 'GET' && route === '/api-search') {
        return sendJson(res, 200, { ok: true, ...searchConsoleApiCatalog(Object.fromEntries(url.searchParams), repoRoot) });
      }
      if (method === 'POST' && route === '/batches/read') {
        const batch = await batchStore.submitBatchRead(await readJsonBody(req));
        return sendJson(res, 202, { ok: true, batch });
      }
      const batchRoute = /^\/batches\/(batch-[a-f0-9-]{36})(\/cancel)?$/.exec(route);
      if (batchRoute) {
        const options = {
          includeItems: url.searchParams.get('includeItems') !== '0',
          limit: url.searchParams.get('limit') ?? 50,
          offset: url.searchParams.get('offset') ?? 0,
        };
        if (method === 'GET' && !batchRoute[2]) {
          return sendJson(res, 200, { ok: true, batch: await batchStore.getBatchStatus(batchRoute[1], options) });
        }
        if (method === 'POST' && batchRoute[2]) {
          return sendJson(res, 200, { ok: true, batch: await batchStore.cancelBatch(batchRoute[1], options) });
        }
      }
      const mOps = /^\/domains\/([^/]+)\/ops$/.exec(route);
      if (method === 'GET' && mOps) {
        const data = listDomainOperations(decodeModuleRouteId(mOps[1]), {
          effect: url.searchParams.get('effect') || undefined,
          group: url.searchParams.get('group') || undefined,
          search: url.searchParams.get('q') || undefined,
        }, repoRoot);
        return sendJson(res, 200, { ok: true, ...data });
      }
      const mSchema = /^\/domains\/([^/]+)\/ops\/([^/]+)\/schema$/.exec(route);
      if (method === 'GET' && mSchema) {
        const data = getOperationSchema(decodeModuleRouteId(mSchema[1]), decodeModuleRouteId(mSchema[2]), repoRoot);
        return sendJson(res, 200, { ok: true, ...data });
      }
      if (method === 'GET' && route === '/tasks') {
        const limit = Number(url.searchParams.get('limit') || 50);
        const refresh = url.searchParams.get('refresh') !== '0';
        const tasks = await taskStore.listTasks({ limit, refreshLive: refresh });
        return sendJson(res, 200, { ok: true, tasks });
      }
      if (method === 'POST' && route === '/tasks/submit') {
        const body = await readJsonBody(req);
        if (typeof body.domain !== 'string' || typeof body.operation !== 'string' || !body.input || typeof body.input !== 'object') {
          return sendJson(res, 400, { ok: false, code: 'INPUT_INVALID', error: '缺少必需字段 domain / operation / input' });
        }
        const result = await taskStore.submitTask({
          domain: body.domain,
          operation: body.operation,
          input: body.input,
          identity: body.identity,
          submit: body.submit === true,
          readonly: body.readonly === true,
          submissionId: body.submissionId,
          waitMs: body.waitMs === undefined ? 2000 : Number(body.waitMs),
        });
        return sendJson(res, 200, { ok: true, ...result });
      }
      const mCancel = /^\/tasks\/([^/]+)\/cancel$/.exec(route);
      if (method === 'POST' && mCancel) {
        const result = await taskStore.cancelTask(decodeURIComponent(mCancel[1]));
        return sendJson(res, 200, { ok: true, result });
      }
      const mReconcile = /^\/tasks\/([^/]+)\/reconcile$/.exec(route);
      if (method === 'POST' && mReconcile) {
        const task = await taskStore.reconcileTask(decodeURIComponent(mReconcile[1]));
        return sendJson(res, 200, { ok: true, task });
      }
      const mTask = /^\/tasks\/([^/]+)$/.exec(route);
      if (method === 'GET' && mTask) {
        const task = await taskStore.getTaskStatus(decodeURIComponent(mTask[1]));
        return sendJson(res, 200, { ok: true, task });
      }
      return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', error: `未知路由：${method} ${route}` });
    } catch (err) {
      const status = Number.isInteger(err?.status) ? err.status
        : err?.code === 'XHY_UNKNOWN_DOMAIN' || err?.code === 'XHY_UNKNOWN_OPERATION' || err?.code === 'XHY_TASK_NOT_FOUND' ? 404
          : err?.code === 'XHY_READONLY_BLOCKED' || err?.code === 'XHY_IDENTITY_REQUIRED' ? 400
            : 500;
      return sendJson(res, status, {
        ok: false,
        code: err?.code ?? 'XHY_API_ERROR',
        error: String(err?.message ?? err),
      });
    }
  };
}

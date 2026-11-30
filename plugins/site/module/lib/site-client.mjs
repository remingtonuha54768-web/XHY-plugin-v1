// Shared native ServiceBroker client and pure helpers for site@2.0.0 (zero legacy CLIs, zero credentials).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const DIGITS = /^[0-9]{1,20}$/;
export const POSITIVE_ID = /^[1-9][0-9]{0,19}$/;

export function invalid(message, code = 'INVALID_INPUT') {
  return Object.assign(new Error(message), { code });
}

export function fail(message, code = 'INVALID_INPUT') {
  throw invalid(message, code);
}

export function checkId(value, name) {
  if (typeof value !== 'string' || !DIGITS.test(value)) {
    fail(`${name} 必须为 1–20 位数字字符串`, 'INVALID_INPUT');
  }
  return value;
}

export function id(value, label = 'ID') {
  if (!((typeof value === 'string' && /^\d+$/.test(value)) ||
    (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0))) {
    fail(`${label} 缺失或精度不安全`, 'INVALID_INPUT');
  }
  return BigInt(value).toString();
}

export function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function object(value, name) {
  if (!record(value)) fail(`${name} 必须为对象`, 'INVALID_INPUT');
  return value;
}

export function keys(value, allowed, name) {
  object(value, name);
  if (Object.keys(value).some(k => !allowed.includes(k))) {
    fail(`${name} 含未知字段`, 'INVALID_INPUT');
  }
}

export function integer(value, fallback, max, name) {
  const n = value === undefined ? fallback : value;
  if (!Number.isSafeInteger(n) || n < 1 || n > max) {
    fail(`${name} 超出范围`, 'INVALID_INPUT');
  }
  return n;
}

export function checkScope(row, target, parentId) {
  object(row, '响应记录');
  if (row.shId !== undefined && id(row.shId) !== target.shId) {
    fail('响应协会不匹配', 'SCOPE_MISMATCH');
  }
  if (target.siteId !== undefined && row.siteId !== undefined && id(row.siteId) !== target.siteId) {
    fail('响应站点不匹配', 'SCOPE_MISMATCH');
  }
  if (parentId !== undefined && row.parentId !== undefined && id(row.parentId) !== parentId) {
    fail('响应父级不匹配', 'SCOPE_MISMATCH');
  }
}

export function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    if (Object.getPrototypeOf(value) !== Object.prototype) fail('仅接受普通 JSON 对象');
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  }
  if (typeof value === 'number' && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))) {
    fail('JSON 数字精度不安全');
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) fail('值不能准确编码为 JSON');
  return encoded;
}

export function hash(value) {
  return sha256(canonical(value));
}

export function equal(a, b) {
  return canonical(a) === canonical(b);
}

export function cell(value, key) {
  return Object.hasOwn(value, key) ? { present: true, value: value[key] } : { present: false };
}

export function diff(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .sort()
    .flatMap(key => (equal(cell(before, key), cell(after, key)) ? [] : [{ field: key, before: cell(before, key), after: cell(after, key) }]));
}

export function parseJson(text) {
  return JSON.parse(String(text).replace(/^\uFEFF/, ''), (_key, value, ctx) => {
    if (typeof value !== 'number' || !ctx || typeof ctx.source !== 'string') return value;
    const raw = ctx.source;
    if (/^-?\d+$/.test(raw)) {
      const n = BigInt(raw);
      return n > BigInt(Number.MAX_SAFE_INTEGER) || n < BigInt(Number.MIN_SAFE_INTEGER) ? raw : Number(raw);
    }
    const n = Number(raw);
    if (!Number.isFinite(n) || (Number.isInteger(n) && !Number.isSafeInteger(n))) {
      fail('非普通整数表示或数值范围不安全');
    }
    return n;
  });
}

export function parseSiteSelector(input, { requireBranchId = false } = {}) {
  if (!record(input)) fail('输入必须为对象');
  if (!record(input.target)) fail('输入缺少 target');
  const shId = checkId(input.target.shId, 'target.shId');
  const siteId = checkId(input.target.siteId, 'target.siteId');
  for (const key of Object.keys(input.target)) {
    if (!['shId', 'siteId', 'branchId'].includes(key)) fail('target 含未知字段：' + key);
  }
  if (!record(input.identity)) fail('输入缺少 identity');
  const adminId = checkId(input.identity.adminId, 'identity.adminId');
  for (const key of Object.keys(input.identity)) {
    if (!['adminId', 'branchId'].includes(key)) fail('identity 含未知字段：' + key);
  }
  const rawBranch = input.identity.branchId ?? input.target.branchId;
  if (requireBranchId && rawBranch === undefined) fail('identity.branchId 必须为 1–20 位数字字符串');
  const branchId = rawBranch === undefined ? '0' : checkId(rawBranch, 'branchId');
  return { shId, siteId, branchId, adminId };
}

let effectCounter = 0;

function findGrant(context, iface) {
  const grant = Array.isArray(context?.services) ? context.services.find(s => s.interface === iface) : undefined;
  if (!grant || typeof context?.service !== 'function') fail('缺少受控平台服务授权：' + iface);
  return grant.serviceHandle;
}

async function callService(context, iface, payload, effectId) {
  const handle = findGrant(context, iface);
  const reply = effectId !== undefined
    ? await context.service(handle, payload, effectId)
    : await context.service(handle, payload);
  return reply && typeof reply === 'object' && 'output' in reply ? reply.output : reply;
}

export function nextEffectId(prefix, key = '') {
  effectCounter += 1;
  const tag = crypto.createHash('sha256').update(`${prefix}:${key}:${effectCounter}`).digest('hex').slice(0, 12);
  return `${prefix}-${effectCounter}-${tag}`;
}

export async function resolveAssociationIdentity(context, expected) {
  const res = await callService(context, 'xhy.identity/v1', {});
  const shId = checkId(String(res?.shId ?? ''), 'identity.shId');
  const branchId = checkId(String(res?.branchId ?? '0'), 'identity.branchId');
  const adminId = checkId(String(res?.adminId ?? ''), 'identity.adminId');
  if (shId !== expected.shId) fail('服务身份 shId 与目标不一致', 'SCOPE_MISMATCH');
  if (expected.branchId !== undefined && branchId !== expected.branchId) fail('服务身份 branchId 与目标不一致', 'SCOPE_MISMATCH');
  if (expected.adminId !== undefined && adminId !== expected.adminId) fail('服务身份 adminId 与目标不一致', 'SCOPE_MISMATCH');
  return { shId, branchId, adminId, version: typeof res?.version === 'string' ? res.version : null };
}

export async function adminReadRaw(context, method, apiPath, params = {}, timeoutMs = 60000) {
  return callService(context, 'xhy.admin.read/v1', { method, path: apiPath, params, timeoutMs });
}

function isErrnoZero(res) {
  return Boolean(res && (res.errno === 0 || res.errno === '0'));
}

export async function adminRead(context, method, apiPath, params = {}, timeoutMs = 60000) {
  const res = await adminReadRaw(context, method, apiPath, params, timeoutMs);
  if (!isErrnoZero(res)) {
    fail(`读取接口 ${apiPath} 失败：` + String(res?.errmsg ?? 'errno=' + res?.errno), 'RESPONSE_INVALID');
  }
  return res;
}

export async function adminReadData(context, method, apiPath, params = {}, timeoutMs = 60000) {
  const res = await adminRead(context, method, apiPath, params, timeoutMs);
  return res.data;
}

export async function adminWrite(context, method, apiPath, params = {}, timeoutMs = 60000) {
  const effectId = nextEffectId('site-write', apiPath);
  const res = await callService(context, 'xhy.admin.write/v1', { method, path: apiPath, params, timeoutMs }, effectId);
  if (!isErrnoZero(res)) {
    fail(`写入接口 ${apiPath} 失败：` + String(res?.errmsg ?? 'errno=' + res?.errno), 'RESPONSE_INVALID');
  }
  return res;
}

export async function adminUploadCos(context, { filePath, typeName, contentType, fileName, registerCosInfo = false, timeoutMs = 180000 }) {
  const effectId = nextEffectId('site-upload', fileName || path.basename(filePath));
  const payload = {
    kind: 'cos',
    filePath: path.resolve(filePath),
    typeName,
    contentType,
    ...(fileName ? { fileName } : {}),
    registerCosInfo,
    timeoutMs,
  };
  return callService(context, 'xhy.admin.upload/v1', payload, effectId);
}

export async function superRead(context, { apiGroup = 'superAdmin', method = 'get', path: apiPath, params = {}, timeoutMs = 60000 }) {
  const res = await callService(context, 'xhy.super.read/v1', { apiGroup, method, path: apiPath, params, timeoutMs });
  if (!isErrnoZero(res)) {
    fail(`超管只读接口 ${apiPath} 失败：` + String(res?.errmsg ?? 'errno=' + res?.errno), 'RESPONSE_INVALID');
  }
  return res;
}

export async function superWrite(context, payload, prefix = 'site-super-write') {
  const effectId = nextEffectId(prefix, payload.path ?? payload.apiGroup ?? 'write');
  const res = await callService(context, 'xhy.super.write/v1', payload, effectId);
  if (!isErrnoZero(res)) {
    fail(`超管写入接口 ${payload.path ?? payload.apiGroup} 失败：` + String(res?.errmsg ?? 'errno=' + res?.errno), 'RESPONSE_INVALID');
  }
  return res;
}

export async function commitJsonReport(context, filename, payload) {
  const work = process.cwd();
  const reportFile = path.join(work, filename);
  if (fs.existsSync(reportFile)) fail('报告文件已存在，拒绝覆盖：' + filename);
  const bytes = Buffer.from(JSON.stringify(payload, null, 2) + '\n', 'utf8');
  const fd = fs.openSync(reportFile, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  const reportSha256 = sha256(bytes);
  if (typeof context?.artifact === 'function') {
    await context.artifact({ path: filename, sha256: reportSha256, bytes: bytes.length, mediaType: 'application/json' });
  }
  return { reportFile, reportSha256, bytes };
}

export function envelope({ capabilityId, effect, identity, data }) {
  return {
    schemaVersion: 1,
    capabilityId,
    status: 'completed',
    effect,
    executionBoundary: 'isolated',
    ...(effect === 'write' ? { writeTracking: 'framework-broker' } : {}),
    identity,
    data,
    observedAt: new Date().toISOString(),
  };
}

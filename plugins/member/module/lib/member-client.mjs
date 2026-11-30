// Shared native ServiceBroker client and pure helpers for member@2.0.0 (zero legacy CLIs, zero credentials).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const DIGITS = /^[0-9]{1,20}$/;
export const POSITIVE_ID = /^[1-9][0-9]{0,19}$/;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const DATETIME_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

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

export function checkPositiveId(value, name) {
  if (typeof value !== 'string' || !POSITIVE_ID.test(value)) {
    fail(`${name} 必须为正整数数字字符串`, 'INVALID_INPUT');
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

export function parseMemberSelector(input, { requireBranchId = false } = {}) {
  if (!record(input)) fail('输入必须为对象');
  if (!record(input.target)) fail('输入缺少 target');
  const shId = checkId(input.target.shId, 'target.shId');
  for (const k of Object.keys(input.target)) {
    if (k !== 'shId' && k !== 'branchId') fail('target 含未知字段：' + k);
  }
  if (!record(input.identity)) fail('输入缺少 identity');
  const adminId = checkId(input.identity.adminId, 'identity.adminId');
  for (const k of Object.keys(input.identity)) {
    if (k !== 'adminId' && k !== 'branchId') fail('identity 含未知字段：' + k);
  }
  const rawBranch = input.identity.branchId ?? input.target.branchId;
  if (requireBranchId && rawBranch === undefined) fail('identity.branchId 必须为 1–20 位数字字符串');
  const branchId = rawBranch === undefined ? '0' : checkId(rawBranch, 'branchId');
  return { shId, branchId, adminId };
}

export function idOut(identity) {
  return { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId };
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
  return {
    shId,
    branchId,
    adminId,
    chamberName: typeof res?.chamberName === 'string' ? res.chamberName : '',
    version: typeof res?.version === 'string' ? res.version : '',
  };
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
  const effectId = nextEffectId('member-write', apiPath);
  const res = await callService(context, 'xhy.admin.write/v1', { method, path: apiPath, params, timeoutMs }, effectId);
  if (!isErrnoZero(res)) {
    fail(`写入接口 ${apiPath} 失败：` + String(res?.errmsg ?? 'errno=' + res?.errno), 'RESPONSE_INVALID');
  }
  return res;
}

export async function adminUploadCos(context, { filePath, typeName, contentType, fileName, registerCosInfo = true, timeoutMs = 180000 }) {
  const effectId = nextEffectId('member-cos', fileName || path.basename(filePath));
  return callService(context, 'xhy.admin.upload/v1', {
    kind: 'cos',
    filePath: path.resolve(filePath),
    typeName,
    contentType,
    ...(fileName ? { fileName } : {}),
    registerCosInfo,
    timeoutMs,
  }, effectId);
}

export async function adminUploadMultipart(context, { path: apiPath, fieldName, filePath, contentType, fileName, params = {}, timeoutMs = 180000 }) {
  const effectId = nextEffectId('member-upload', apiPath);
  return callService(context, 'xhy.admin.upload/v1', {
    kind: 'multipart',
    path: apiPath,
    fieldName,
    filePath: path.resolve(filePath),
    contentType,
    ...(fileName ? { fileName } : {}),
    params,
    timeoutMs,
  }, effectId);
}

export async function superRead(context, { apiGroup = 'admin', method = 'get', path: apiPath, params = {}, timeoutMs = 60000 }) {
  const res = await callService(context, 'xhy.super.read/v1', { apiGroup, method, path: apiPath, params, timeoutMs });
  if (!isErrnoZero(res)) {
    fail(`超管只读接口 ${apiPath} 失败：` + String(res?.errmsg ?? 'errno=' + res?.errno), 'RESPONSE_INVALID');
  }
  return res;
}

export async function superWrite(context, { apiGroup = 'admin', method, path: apiPath, params = {}, timeoutMs = 60000 }, prefix = 'member-super-write') {
  const effectId = nextEffectId(prefix, apiPath);
  const res = await callService(context, 'xhy.super.write/v1', { apiGroup, method, path: apiPath, params, timeoutMs }, effectId);
  if (!isErrnoZero(res)) {
    fail(`超管写入接口 ${apiPath} 失败：` + String(res?.errmsg ?? 'errno=' + res?.errno), 'RESPONSE_INVALID');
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

export function envelope({ capabilityId, effect, identity, data, extra = {}, omitObservedAt = false }) {
  return {
    schemaVersion: 1,
    capabilityId,
    status: 'completed',
    effect,
    executionBoundary: 'isolated',
    ...(effect === 'write' ? { writeTracking: 'framework-broker' } : {}),
    identity,
    ...(data !== undefined ? { data } : {}),
    ...extra,
    ...(omitObservedAt ? {} : { observedAt: new Date().toISOString() }),
  };
}

// Shared native ServiceBroker client and pure domain helpers for activity@2.0.0 (zero legacy CLIs, zero credentials).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const DIGITS = /^[0-9]{1,20}$/;
export const POSITIVE_ID = /^[1-9][0-9]{0,19}$/;
const RAW_NUM = Symbol('rawNum');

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

export function entityId(value, name) {
  const result = id(value, name);
  if (result === '0') fail(`${name}无效`, 'RESPONSE_INVALID');
  return result;
}

export function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function sameId(value, expected) {
  return value != null && id(value) === expected;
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

function canonicalJsonTree(value) {
  if (value !== null && typeof value === 'object' && RAW_NUM in value) return value[RAW_NUM];
  if (Array.isArray(value)) return '[' + value.map(canonicalJsonTree).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonicalJsonTree(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}

export function hashJsonText(encoded) {
  const tree = JSON.parse(String(encoded).replace(/^\uFEFF/, ''), (_key, value, ctx) => {
    if (typeof value === 'number' && ctx && typeof ctx.source === 'string') {
      return { [RAW_NUM]: ctx.source };
    }
    return value;
  });
  return hash(canonicalJsonTree(tree));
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

export function inputHash(input) {
  return sha256(Buffer.from(JSON.stringify(input), 'utf8'));
}

export function parseSelector(input) {
  if (!record(input)) fail('输入必须为对象');
  if (!record(input.target)) fail('输入缺少 target');
  const shId = checkId(input.target.shId, 'target.shId');
  const rawBranch = input.target.branchId ?? input.identity?.branchId;
  const branchId = rawBranch === undefined ? '0' : checkId(rawBranch, 'branchId');
  if (!record(input.identity)) fail('输入缺少 identity');
  const adminId = checkId(input.identity.adminId, 'identity.adminId');
  for (const key of Object.keys(input.identity)) {
    if (key !== 'adminId' && key !== 'branchId') fail('identity 含未知字段：' + key);
  }
  return { shId, branchId, adminId };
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

function nextEffectId(prefix, key = '') {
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
  return { shId, branchId, adminId };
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
  const effectId = nextEffectId('activity-write', apiPath);
  const res = await callService(context, 'xhy.admin.write/v1', { method, path: apiPath, params, timeoutMs }, effectId);
  if (!isErrnoZero(res)) {
    fail(`写入接口 ${apiPath} 失败：` + String(res?.errmsg ?? 'errno=' + res?.errno), 'RESPONSE_INVALID');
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

export function listRows(data, owned) {
  if (!Array.isArray(data)) fail('列表响应不是数组', 'RESPONSE_INVALID');
  const seen = new Set();
  return data.map(row => {
    if (!record(row) || !owned(row)) fail('响应记录的活动、报名或协会归属不匹配', 'SCOPE_MISMATCH');
    const normalized = entityId(row.id, '响应行 ID');
    if (seen.has(normalized)) fail('响应列表包含重复行 ID', 'RESPONSE_INVALID');
    seen.add(normalized);
    return { ...row, id: normalized };
  });
}

export function readPage(data, key, { page, size }, label, totalKey = 'total') {
  if (!record(data) || !Array.isArray(data[key]) ||
    !['number', 'string'].includes(typeof data[totalKey]) || !/^[0-9]+$/.test(String(data[totalKey]))) {
    fail(label + '分页响应无效', 'RESPONSE_INVALID');
  }
  const total = Number(data[totalKey]);
  const rows = data[key];
  if (!Number.isSafeInteger(total) || rows.length > Math.min(size, Math.max(0, total - (page - 1) * size))) {
    fail(label + '总数或页长不符', 'RESPONSE_INVALID');
  }
  return { total, rows };
}

export async function readActivityDetail(context, identity, activityId) {
  const data = await adminReadData(context, 'get', `/activity/${activityId}/detailV3`, { shId: identity.shId });
  const activity = data?.activity;
  if (!record(activity)) fail('活动详情缺少 data.activity', 'RESPONSE_INVALID');
  if (activity.shId != null && id(activity.shId, '活动所属协会') !== identity.shId) {
    fail('活动所属协会与目标不匹配', 'SCOPE_MISMATCH');
  }
  if (activity.id == null || id(activity.id, '活动 ID') !== activityId) {
    fail('活动详情返回 ID 与目标不匹配', 'SCOPE_MISMATCH');
  }
  return { activity, signUpInfo: data.signUpInfo ?? null, raw: data };
}

export async function readActivity(context, identity, activityId) {
  const { activity } = await readActivityDetail(context, identity, activityId);
  return activity;
}

export async function findRegistrations(context, identity, { activityId, registrationStatus }, registrationIds, { responseStatuses = [registrationStatus] } = {}) {
  const allowedStatuses = new Set(responseStatuses.map(String));
  const wanted = new Set(registrationIds);
  const found = new Map();
  const seen = new Set();
  const size = 100;
  let total;
  for (let page = 1; ; page++) {
    const data = await adminReadData(context, 'json', '/activity_user/list', {
      shId: identity.shId,
      activityId,
      page,
      size,
      keyword: '',
      registrationStatus,
      searchCondition: [],
    });
    const list = data?.list;
    const count = Number(data?.total);
    if (!Array.isArray(list) || !['number', 'string'].includes(typeof data?.total) ||
      !/^\d+$/.test(String(data.total)) || !Number.isSafeInteger(count) ||
      list.length > Math.min(size, Math.max(0, count - (page - 1) * size))) {
      fail('活动报名分页响应或总数不符', 'RESPONSE_INVALID');
    }
    if (total !== undefined && count !== total) {
      fail('活动报名分页查询过程中总数发生变化', 'RESPONSE_INVALID');
    }
    total = count;
    for (const row of list) {
      if (!record(row)) fail('活动报名行结构无效', 'RESPONSE_INVALID');
      const rowId = id(row.id, '报名记录 ID');
      if (!wanted.has(rowId)) continue;
      if (rowId === '0' || found.has(rowId)) fail('报名列表包含无效或重复 ID', 'RESPONSE_INVALID');
      if (!allowedStatuses.has(String(row.registrationStatus)) ||
        (row.activityId != null && id(row.activityId, '报名活动 ID') !== activityId) ||
        (row.shId != null && id(row.shId, '报名所属协会') !== identity.shId)) {
        fail('活动报名行的协会、活动或状态归属不匹配', 'SCOPE_MISMATCH');
      }
      found.set(rowId, row);
    }
    if (found.size === wanted.size || page * size >= total) return found;
    if (list.length !== size) fail('活动报名分页提前结束，无法完成归属核对', 'RESPONSE_INVALID');
  }
}

export function requireRegistration(rows, registrationId) {
  const row = rows.get(registrationId);
  if (!row) fail('指定活动和报名状态中找不到记录 ' + registrationId, 'SCOPE_MISMATCH');
  return row;
}

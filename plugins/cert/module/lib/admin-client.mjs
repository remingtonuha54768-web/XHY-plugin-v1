// Shared native ServiceBroker client for cert@2.0.0 handlers (zero credentials, zero legacy CLIs).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const DIGITS = /^[0-9]{1,20}$/;

export function invalid(message) {
  throw new Error(message);
}

export function checkId(value, name) {
  if (typeof value !== 'string' || !DIGITS.test(value)) {
    invalid(name + ' 必须为 1–20 位数字字符串');
  }
  return value;
}

export function parseSelector(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('输入必须为对象');
  if (!input.target || typeof input.target !== 'object' || Array.isArray(input.target)) invalid('输入缺少 target');
  const shId = checkId(input.target.shId, 'target.shId');
  const rawBranch = input.target.branchId ?? input.identity?.branchId;
  const branchId = rawBranch === undefined ? '0' : checkId(rawBranch, 'branchId');
  if (!input.identity || typeof input.identity !== 'object' || Array.isArray(input.identity)) invalid('输入缺少 identity');
  const adminId = checkId(input.identity.adminId, 'identity.adminId');
  for (const key of Object.keys(input.identity)) {
    if (key !== 'adminId' && key !== 'branchId') invalid('identity 含未知字段：' + key);
  }
  return { shId, branchId, adminId };
}

let effectCounter = 0;

function findGrant(context, iface) {
  const grant = Array.isArray(context?.services) ? context.services.find(s => s.interface === iface) : undefined;
  if (!grant || typeof context?.service !== 'function') invalid('缺少受控平台服务授权：' + iface);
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
  if (shId !== expected.shId) invalid('服务身份 shId 与目标不一致');
  if (expected.branchId !== undefined && branchId !== expected.branchId) invalid('服务身份 branchId 与目标不一致');
  if (expected.adminId !== undefined && adminId !== expected.adminId) invalid('服务身份 adminId 与目标不一致');
  return {
    shId,
    branchId,
    adminId,
    chamberName: typeof res?.chamberName === 'string' ? res.chamberName : '',
  };
}

export async function adminReadRaw(context, method, apiPath, params = {}, { timeoutMs = 60000, allowedErrnos } = {}) {
  const payload = {
    method,
    path: apiPath,
    params,
    timeoutMs,
    ...(Array.isArray(allowedErrnos) && allowedErrnos.length ? { allowedErrnos } : {}),
  };
  return callService(context, 'xhy.admin.read/v1', payload);
}

function isErrnoZero(res) {
  return Boolean(res && (res.errno === 0 || res.errno === '0'));
}

export async function adminRead(context, method, apiPath, params = {}, timeoutMs = 60000) {
  const res = await adminReadRaw(context, method, apiPath, params, { timeoutMs });
  if (!isErrnoZero(res)) {
    invalid(`读取接口 ${apiPath} 失败：` + String(res?.errmsg ?? 'errno=' + res?.errno));
  }
  return res;
}

export async function adminWrite(context, method, apiPath, params = {}, timeoutMs = 60000) {
  const effectId = nextEffectId('cert-write', apiPath);
  const res = await callService(context, 'xhy.admin.write/v1', { method, path: apiPath, params, timeoutMs }, effectId);
  if (!isErrnoZero(res)) {
    invalid(`写入接口 ${apiPath} 失败：` + String(res?.errmsg ?? 'errno=' + res?.errno));
  }
  return res;
}

export async function commitJsonReport(context, filename, payload) {
  const work = process.cwd();
  const reportFile = path.join(work, filename);
  if (fs.existsSync(reportFile)) invalid('报告文件已存在，拒绝覆盖：' + filename);
  const bytes = Buffer.from(JSON.stringify(payload, null, 2) + '\n', 'utf8');
  const fd = fs.openSync(reportFile, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  const reportSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  if (typeof context?.artifact === 'function') {
    await context.artifact({ path: filename, sha256: reportSha256, bytes: bytes.length, mediaType: 'application/json' });
  }
  return { reportFile, reportSha256, bytes };
}

export async function readCertDetail(context, identity, memberCertId) {
  const res = await adminRead(context, 'get', '/cert/certDetail', { shId: identity.shId, memberCertId });
  const data = res.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) invalid('持证记录详情必须为对象');
  return data;
}

export async function listCertTemplates(context, identity, query = {}) {
  const res = await adminRead(context, 'get', '/cert/certList', { shId: identity.shId, ...query });
  const raw = Array.isArray(res.data) ? res.data : (res.data?.list ?? []);
  if (!Array.isArray(raw)) invalid('证书模板响应必须为数组');
  return raw;
}

export async function readTemplatePages(context, identity, formId) {
  const res = await adminRead(context, 'get', '/form/pageWithAnswer', {
    shId: identity.shId,
    formId,
    recordId: '',
  });
  if (!Array.isArray(res.data)) invalid('模板字段响应缺少页面数组');
  return res.data;
}

export function flattenPageFields(pages) {
  return (pages || []).flatMap(p => (p?.pageFieldAnswers || []).flatMap(g => g?.fields || []));
}

export async function searchMemberCerts(context, identity, { certId, certType, page = 1, size = 20, keyword = '' }) {
  const res = await adminRead(context, 'json', '/cert/searchMemberCerts', {
    shId: identity.shId,
    mcIds: '',
    keyword,
    certType: String(certType),
    certId,
    page,
    size,
  });
  const data = res.data;
  if (!data || !Array.isArray(data.list)) invalid('持证记录响应缺少 data.list');
  const total = Number(data.total);
  if (!Number.isSafeInteger(total) || total < 0) invalid('持证记录响应 total 无效');
  return { total, list: data.list };
}

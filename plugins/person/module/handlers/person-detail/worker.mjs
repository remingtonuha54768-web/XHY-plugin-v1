// Native isolated handler: person.detail via xhy.identity/v1 + xhy.admin.read/v1 (zero credentials/CLI).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DIGITS = /^[0-9]{1,20}$/;
const fail = m => { throw new Error(m); };

function checkId(value, name) {
  if (typeof value !== 'string' || !DIGITS.test(value)) fail(name + ' 必须为 1–20 位数字字符串');
  return value;
}

function normalizeId(value, label = 'ID') {
  if (!(typeof value === 'string' && /^\d+$/.test(value)) &&
      !(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)) {
    fail(label + ' 缺失或精度不安全');
  }
  return BigInt(value).toString();
}

function findGrant(context, iface) {
  const grant = Array.isArray(context?.services) ? context.services.find(s => s.interface === iface) : undefined;
  if (!grant || typeof context?.service !== 'function') fail('缺少受控平台服务授权：' + iface);
  return grant.serviceHandle;
}

async function callRead(context, iface, payload) {
  const reply = await context.service(findGrant(context, iface), payload);
  return reply && typeof reply === 'object' && 'output' in reply ? reply.output : reply;
}

async function persistReport(filename, report, context) {
  const reportFile = path.join(process.cwd(), filename);
  const bytes = Buffer.from(JSON.stringify(report, null, 2) + '\n', 'utf8');
  const fd = fs.openSync(reportFile, 'wx', 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  const reportSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  if (typeof context?.artifact === 'function') {
    await context.artifact({ path: filename, sha256: reportSha256, bytes: bytes.length, mediaType: 'application/json' });
  }
  return { reportFile, reportSha256 };
}

function readInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('输入必须为对象');
  if (!input.target || typeof input.target !== 'object' || Array.isArray(input.target)) fail('输入缺少 target');
  const shId = checkId(input.target.shId, 'target.shId');
  const identity = input.identity ?? {};
  if (!identity || typeof identity !== 'object' || Array.isArray(identity)) fail('identity 必须为对象');
  const selectors = {};
  for (const key of ['branchId', 'adminId']) {
    if (identity[key] !== undefined) selectors[key] = checkId(identity[key], 'identity.' + key);
  }
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) fail('输入缺少 args');
  for (const key of Object.keys(args)) if (key !== 'userId') fail('args 只接受 userId');
  const userId = checkId(args.userId, 'args.userId');
  return { shId, selectors, userId };
}

export async function detail(input, _config, context = {}) {
  const selector = readInput(input);
  const who = await callRead(context, 'xhy.identity/v1', {});
  const shId = normalizeId(who.shId, 'shId');
  const branchId = normalizeId(who.branchId ?? '0', 'branchId');
  const adminId = normalizeId(who.adminId, 'adminId');
  if (shId !== selector.shId) fail('冻结服务身份 shId 与输入目标不符');
  if (selector.selectors.branchId !== undefined && branchId !== selector.selectors.branchId) fail('冻结服务身份 branchId 与选择器不符');
  if (selector.selectors.adminId !== undefined && adminId !== selector.selectors.adminId) fail('冻结服务身份 adminId 与选择器不符');

  const res = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/user/manage/getUserInfo',
    params: { userId: selector.userId },
  });
  const data = res?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail('个人详情响应缺少 data');
  if (normalizeId(data.id, '详情 id') !== selector.userId || normalizeId(data.shId, '详情 shId') !== shId) {
    fail('个人详情归属不符');
  }

  const identity = { shId, branchId, adminId };
  const chamber = typeof who.chamberName === 'string' ? { chamberName: who.chamberName } : {};
  const report = { schemaVersion: 1, command: 'detail', status: 'complete', ...identity, ...chamber, userId: selector.userId, data };
  const { reportFile, reportSha256 } = await persistReport('person-detail-report.json', report, context);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'person.detail',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity,
    ...chamber,
    data,
    reportFile,
    reportSha256,
    observedAt: new Date().toISOString(),
  };
}

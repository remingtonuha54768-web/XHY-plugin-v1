// Native isolated handler: person.list via xhy.identity/v1 + xhy.admin.read/v1 (zero credentials/CLI).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DIGITS = /^[0-9]{1,20}$/;
const fail = m => { throw new Error(m); };

function checkId(value, name) {
  if (typeof value !== 'string' || !DIGITS.test(value)) fail(name + ' 必须为 1–20 位数字字符串');
  return value;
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
  const args = input.args ?? {};
  if (!args || typeof args !== 'object' || Array.isArray(args)) fail('args 必须为对象');
  for (const key of Object.keys(args)) if (!['page', 'size', 'keyword'].includes(key)) fail('args 只接受 page/size/keyword');
  const page = args.page ?? 1;
  const size = args.size ?? 100;
  const keyword = args.keyword ?? '';
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) fail('args.page 必须为 1–100000 的整数');
  if (!Number.isSafeInteger(size) || size < 1 || size > 200) fail('args.size 必须为 1–200 的整数');
  if (typeof keyword !== 'string' || keyword.length > 100) fail('args.keyword 必须为不超过 100 字符的字符串');
  return { shId, selectors, page, size, keyword };
}

export async function list(input, _config, context = {}) {
  const selector = readInput(input);
  const who = await callRead(context, 'xhy.identity/v1', {});
  if (String(who.shId) !== selector.shId) fail('冻结服务身份 shId 与输入目标不符');
  for (const key of ['branchId', 'adminId']) {
    if (selector.selectors[key] !== undefined && String(who[key] ?? (key === 'branchId' ? '0' : '')) !== selector.selectors[key]) {
      fail('冻结服务身份 ' + key + ' 与选择器不符');
    }
  }

  const res = await callRead(context, 'xhy.admin.read/v1', {
    method: 'json',
    path: '/user/manage/getPersonList',
    params: { page: selector.page, size: selector.size, keyword: selector.keyword },
  });
  let data = res?.data;
  if (data && typeof data === 'object' && !Array.isArray(data) && Object.keys(data).length === 0) {
    data = { list: [], total: 0 };
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.list)) fail('个人列表响应缺少 list');
  const total = Number(data.total);
  if (!Number.isSafeInteger(total) || total < 0) fail('个人列表 total 无效');

  const identity = { shId: String(who.shId), branchId: String(who.branchId ?? '0'), adminId: String(who.adminId) };
  const chamber = typeof who.chamberName === 'string' ? { chamberName: who.chamberName } : {};
  const report = {
    schemaVersion: 1,
    command: 'list',
    status: 'complete',
    ...identity,
    ...chamber,
    args: { page: selector.page, size: selector.size, keyword: selector.keyword },
    data: { list: data.list, total },
  };
  const { reportFile, reportSha256 } = await persistReport('person-list-report.json', report, context);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'person.list',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity,
    ...chamber,
    data: { list: data.list, total, reportFile, reportSha256 },
    observedAt: new Date().toISOString(),
  };
}

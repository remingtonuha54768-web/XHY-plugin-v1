// Native isolated handler: journal.list via xhy.identity/v1 + xhy.admin.read/v1 (zero credentials/CLI).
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

function summarize(item) {
  return {
    id: String(item.id),
    title: item.title,
    publishTime: item.publishTime,
    publishStatus: item.publishStatus,
    tagId: item.tagId === undefined ? null : String(item.tagId),
    tagName: item.tagName || '',
    roleCode: item.roleCode,
    permission: item.permission || '',
    resourcePath: item.resourcePath,
    thumbImg: item.thumbImg,
    pdfImg: Boolean(item.pdfImg),
  };
}

function readInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('输入必须为对象');
  if (!input.target || typeof input.target !== 'object' || Array.isArray(input.target)) fail('输入缺少 target');
  const shId = checkId(input.target.shId, 'target.shId');
  const branchId = input.target.branchId === undefined ? '0' : checkId(input.target.branchId, 'target.branchId');
  const identity = input.identity;
  if (!identity || typeof identity !== 'object' || Array.isArray(identity)) fail('输入缺少 identity');
  const adminId = checkId(identity.adminId, 'identity.adminId');
  for (const key of Object.keys(identity)) if (key !== 'adminId') fail('identity 只接受 adminId');
  return { shId, branchId, adminId };
}

export async function list(input, _config, context = {}) {
  const frozen = readInput(input);
  const who = await callRead(context, 'xhy.identity/v1', {});
  if (String(who.shId) !== frozen.shId || String(who.branchId ?? '0') !== frozen.branchId || String(who.adminId) !== frozen.adminId) {
    fail('冻结服务身份与输入目标/身份不一致');
  }

  const res = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/periodical/getList',
    params: { shId: frozen.shId, page: 1, limit: 200 },
  });
  const data = res?.data;
  if (!data || typeof data !== 'object' || !Array.isArray(data.list)) fail('会刊列表响应缺少 data.list');
  const count = Number(data.count ?? data.list.length);
  if (!Number.isSafeInteger(count) || count < 0) fail('会刊列表 count 无效');
  const rows = data.list.map(summarize);
  const hasUnKnownTag = Boolean(data.hasUnKnownTag);

  const identity = { shId: frozen.shId, branchId: frozen.branchId, adminId: frozen.adminId };
  const report = { schemaVersion: 1, command: 'list', status: 'complete', identity, count, hasUnKnownTag, list: rows };
  const { reportFile, reportSha256 } = await persistReport('journal-list-report.json', report, context);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'journal.list',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity,
    data: { count, list: rows, hasUnKnownTag, reportFile, reportSha256 },
    observedAt: new Date().toISOString(),
  };
}

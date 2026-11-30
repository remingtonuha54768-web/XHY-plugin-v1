// Native isolated handler: person.fields.list via xhy.identity/v1 + xhy.admin.read/v1 (zero credentials/CLI).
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
  const branchId = input.target.branchId === undefined ? '0' : checkId(input.target.branchId, 'target.branchId');
  if (!input.identity || typeof input.identity !== 'object' || Array.isArray(input.identity)) fail('输入缺少 identity');
  const adminId = checkId(input.identity.adminId, 'identity.adminId');
  for (const key of Object.keys(input.identity)) if (key !== 'adminId') fail('identity 只接受 adminId');
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) fail('输入缺少 args');
  for (const key of Object.keys(args)) if (key !== 'userId') fail('args 只接受 userId');
  return { shId, branchId, adminId, userId: checkId(args.userId, 'args.userId') };
}

export async function fields(input, _config, context = {}) {
  const frozen = readInput(input);
  const who = await callRead(context, 'xhy.identity/v1', {});
  if (String(who.shId) !== frozen.shId || String(who.branchId ?? '0') !== frozen.branchId || String(who.adminId) !== frozen.adminId) {
    fail('冻结服务身份与输入目标/身份不一致');
  }

  const res = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/user/manage/userFields',
    params: { shId: frozen.shId, userId: frozen.userId },
  });
  const data = res?.data;
  if (!Array.isArray(data) || data.length < 1) fail('个人字段响应必须为非空页面数组');

  const identity = { shId: frozen.shId, branchId: frozen.branchId, adminId: frozen.adminId };
  const report = { schemaVersion: 1, command: 'fields', status: 'complete', identity, userId: frozen.userId, data };
  const { reportFile, reportSha256 } = await persistReport('person-fields-report.json', report, context);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'person.fields.list',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity,
    data: { userId: frozen.userId, pageCount: data.length, reportFile, reportSha256 },
    observedAt: new Date().toISOString(),
  };
}

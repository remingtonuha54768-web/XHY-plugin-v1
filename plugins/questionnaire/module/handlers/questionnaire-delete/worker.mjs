// Native isolated handler: questionnaire.delete via xhy.identity/v1 + xhy.admin.read/v1 + xhy.admin.write/v1.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DIGITS = /^[0-9]{1,20}$/;
const fail = m => { throw new Error(m); };
const checkId = (v, n) => { if (typeof v !== 'string' || !DIGITS.test(v)) fail(n + ' 必须为 1–20 位数字字符串'); return v; };

function findGrant(context, iface) {
  const grant = Array.isArray(context?.services) ? context.services.find(s => s.interface === iface) : undefined;
  if (!grant || typeof context?.service !== 'function') fail('缺少受控平台服务授权：' + iface);
  return grant.serviceHandle;
}
async function callRead(context, iface, payload) {
  const reply = await context.service(findGrant(context, iface), payload);
  return reply && typeof reply === 'object' && 'output' in reply ? reply.output : reply;
}
async function callWrite(context, payload, effectId) {
  const reply = await context.service(findGrant(context, 'xhy.admin.write/v1'), payload, effectId);
  return {
    output: reply && typeof reply === 'object' && 'output' in reply ? reply.output : reply,
    receipt: reply && typeof reply === 'object' && 'receipt' in reply ? reply.receipt : null,
  };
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

export async function remove(input, _config, context = {}) {
  const t = input?.target, id = input?.identity, a = input?.args;
  const shId = checkId(t?.shId, 'target.shId');
  const branchId = t?.branchId === undefined ? '0' : checkId(t.branchId, 'target.branchId');
  const adminId = checkId(id?.adminId, 'identity.adminId');
  const qId = checkId(a?.id, 'args.id');

  const who = await callRead(context, 'xhy.identity/v1', {});
  if (String(who.shId) !== shId || String(who.branchId ?? '0') !== branchId || String(who.adminId) !== adminId) {
    fail('冻结服务身份与输入目标/身份不一致');
  }

  const before = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/questionnaire/questionnaireDetail',
    params: { shId, id: qId },
  });
  if (!before?.data || String(before.data.id) !== qId) fail('删除前读取问卷失败或 id 不符');
  const title = String(before.data.title ?? '');

  const written = await callWrite(context, {
    method: 'form',
    path: `/questionnaire/${qId}/questionnaireDelete`,
    params: { shId },
  }, 'questionnaire-delete-' + qId);
  await context.progress?.(1, 2);

  const listRes = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/questionnaire/questionnaireList',
    params: { shId, page: 1, limit: 100, title, type: 0 },
  });
  const still = (listRes?.data?.list || []).some(x => String(x.id) === qId);
  if (still) fail('删除后问卷仍在列表：' + qId);

  const identity = { shId, branchId, adminId };
  const report = {
    schemaVersion: 1, command: 'delete', status: 'complete', identity,
    id: qId, title, deleted: true, receipt: written.receipt,
  };
  const { reportFile, reportSha256 } = await persistReport('questionnaire-delete-report.json', report, context);
  await context.progress?.(2, 2);

  return {
    schemaVersion: 1,
    capabilityId: 'questionnaire.delete',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    data: { id: qId, title, deleted: true, reportFile, reportSha256 },
    observedAt: new Date().toISOString(),
  };
}

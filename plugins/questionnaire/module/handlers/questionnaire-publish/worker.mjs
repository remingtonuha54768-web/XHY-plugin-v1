// Native isolated handler: questionnaire.publish via xhy.identity/v1 + xhy.admin.read/v1 + xhy.admin.write/v1.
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

export async function publish(input, _config, context = {}) {
  const t = input?.target, id = input?.identity, a = input?.args;
  const shId = checkId(t?.shId, 'target.shId');
  const branchId = t?.branchId === undefined ? '0' : checkId(t.branchId, 'target.branchId');
  const adminId = checkId(id?.adminId, 'identity.adminId');
  const qId = checkId(a?.id, 'args.id');
  const status = Number(a?.publishStatus);
  if (![0, 1, 2].includes(status)) fail('args.publishStatus 必须为 0/1/2');

  const who = await callRead(context, 'xhy.identity/v1', {});
  if (String(who.shId) !== shId || String(who.branchId ?? '0') !== branchId || String(who.adminId) !== adminId) {
    fail('冻结服务身份与输入目标/身份不一致');
  }

  const written = await callWrite(context, {
    method: 'form',
    path: '/questionnaire/publish',
    params: { shId, id: qId, publishStatus: String(status), publishTime: '' },
  }, `questionnaire-publish-${qId}-${status}`);
  await context.progress?.(1, 2);

  const detailRes = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/questionnaire/questionnaireDetail',
    params: { shId, id: qId },
  });
  const d = detailRes?.data;
  if (!d || Number(d.publishStatus) !== status) fail('回查 publishStatus 不符：' + d?.publishStatus);
  const title = String(d.title ?? '');

  const identity = { shId, branchId, adminId };
  const report = {
    schemaVersion: 1, command: 'publish', status: 'complete', identity,
    id: qId, publishStatus: String(status), title, receipt: written.receipt,
  };
  const { reportFile, reportSha256 } = await persistReport('questionnaire-publish-report.json', report, context);
  await context.progress?.(2, 2);

  return {
    schemaVersion: 1,
    capabilityId: 'questionnaire.publish',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    data: { id: qId, title, publishStatus: String(status), reportFile, reportSha256 },
    observedAt: new Date().toISOString(),
  };
}

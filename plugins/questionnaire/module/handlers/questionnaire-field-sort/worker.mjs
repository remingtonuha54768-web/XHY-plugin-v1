// Native isolated handler: questionnaire.field.sort via xhy.identity/v1 + xhy.admin.read/v1 + xhy.admin.write/v1.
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

async function readField(context, shId, formId, fieldId) {
  const res = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/form/pageWithAnswer',
    params: { shId, formId, recordId: '' },
  });
  const fields = (res?.data || []).flatMap(p => (p.pageFieldAnswers || []).flatMap(g => g.fields || []));
  const f = fields.find(x => String(x.id) === fieldId);
  if (!f) fail('题目中找不到字段：' + fieldId);
  return f;
}

export async function update(input, _config, context = {}) {
  const t = input?.target, id = input?.identity, a = input?.args;
  const shId = checkId(t?.shId, 'target.shId');
  const branchId = t?.branchId === undefined ? '0' : checkId(t.branchId, 'target.branchId');
  const adminId = checkId(id?.adminId, 'identity.adminId');
  const formId = checkId(a?.formId, 'args.formId');
  const fieldId = checkId(a?.fieldId, 'args.fieldId');
  const sortOrder = Number(a?.sortOrder);
  if (!Number.isSafeInteger(sortOrder) || sortOrder < 1 || sortOrder > 999) fail('args.sortOrder 必须为 1–999 整数');

  const who = await callRead(context, 'xhy.identity/v1', {});
  if (String(who.shId) !== shId || String(who.branchId ?? '0') !== branchId || String(who.adminId) !== adminId) {
    fail('冻结服务身份与输入目标/身份不一致');
  }

  const before = await readField(context, shId, formId, fieldId);
  const beforeSortOrder = Number(before.sortOrder);
  const fieldName = String(before.questionTitle ?? before.fieldName ?? '');

  const written = await callWrite(context, {
    method: 'form',
    path: '/form/move',
    params: { shId, id: fieldId, sortOrder: String(sortOrder) },
  }, `questionnaire-field-sort-${fieldId}-${sortOrder}`);
  await context.progress?.(1, 2);

  const after = await readField(context, shId, formId, fieldId);
  const afterSortOrder = Number(after.sortOrder);
  if (afterSortOrder !== sortOrder) fail('回查 sortOrder 不符：' + after.sortOrder);

  const identity = { shId, branchId, adminId };
  const report = {
    schemaVersion: 1, command: 'update', status: 'complete', identity,
    formId, fieldId, fieldName, beforeSortOrder, afterSortOrder, receipt: written.receipt,
  };
  const { reportFile, reportSha256 } = await persistReport('questionnaire-field-sort-report.json', report, context);
  await context.progress?.(2, 2);

  return {
    schemaVersion: 1,
    capabilityId: 'questionnaire.field.sort',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    data: { formId, fieldId, fieldName, beforeSortOrder, afterSortOrder, reportFile, reportSha256 },
    observedAt: new Date().toISOString(),
  };
}

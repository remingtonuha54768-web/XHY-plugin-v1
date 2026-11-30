// Native isolated handler: questionnaire.copy via xhy.identity/v1 + xhy.admin.read/v1 + xhy.admin.write/v1.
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

export async function copy(input, _config, context = {}) {
  const t = input?.target, id = input?.identity, a = input?.args;
  const shId = checkId(t?.shId, 'target.shId');
  const branchId = t?.branchId === undefined ? '0' : checkId(t.branchId, 'target.branchId');
  const adminId = checkId(id?.adminId, 'identity.adminId');
  const sourceId = checkId(a?.sourceId, 'args.sourceId');
  const newName = typeof a?.newName === 'string' ? a.newName : '';
  if (!newName.trim() || newName.length > 100) fail('args.newName 必须为 1–100 字符');

  const who = await callRead(context, 'xhy.identity/v1', {});
  if (String(who.shId) !== shId || String(who.branchId ?? '0') !== branchId || String(who.adminId) !== adminId) {
    fail('冻结服务身份与输入目标/身份不一致');
  }

  const keyTag = crypto.createHash('sha256').update(sourceId + ':' + newName).digest('hex').slice(0, 12);
  const copied = await callWrite(context, {
    method: 'form',
    path: '/questionnaire/copyQuestionnaire',
    params: { shId, questionnaireId: sourceId, newQuestionnaireName: newName, type: '0' },
  }, `questionnaire-copy-${sourceId}-${keyTag}`);
  await context.progress?.(1, 2);

  let copyId = String(copied.output?.data?.id ?? copied.output?.data ?? '');
  if (!DIGITS.test(copyId)) {
    const found = await callRead(context, 'xhy.admin.read/v1', {
      method: 'get',
      path: '/questionnaire/questionnaireList',
      params: { shId, page: 1, limit: 100, title: newName, type: 0 },
    });
    const rows = (found?.data?.list || []).filter(x => String(x.title) === newName);
    if (rows.length !== 1) fail('复制后无法唯一定位新问卷：' + rows.length);
    copyId = String(rows[0].id);
  }

  const detailRes = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/questionnaire/questionnaireDetail',
    params: { shId, id: copyId },
  });
  if (String(detailRes?.data?.title) !== newName) fail('复制问卷 title 不符');

  const identity = { shId, branchId, adminId };
  const report = {
    schemaVersion: 1, command: 'copy', status: 'complete', identity,
    sourceId, copyId, title: newName, receipt: copied.receipt,
  };
  const { reportFile, reportSha256 } = await persistReport('questionnaire-copy-report.json', report, context);
  await context.progress?.(2, 2);

  return {
    schemaVersion: 1,
    capabilityId: 'questionnaire.copy',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    data: { sourceId, copyId, title: newName, reportFile, reportSha256 },
    observedAt: new Date().toISOString(),
  };
}

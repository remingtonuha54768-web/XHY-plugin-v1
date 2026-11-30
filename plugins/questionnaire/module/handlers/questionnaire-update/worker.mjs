// Native isolated handler: questionnaire.update via xhy.identity/v1 + xhy.admin.read/v1 + xhy.admin.write/v1.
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

export async function edit(input, _config, context = {}) {
  const t = input?.target, id = input?.identity, a = input?.args;
  const shId = checkId(t?.shId, 'target.shId');
  const branchId = t?.branchId === undefined ? '0' : checkId(t.branchId, 'target.branchId');
  const adminId = checkId(id?.adminId, 'identity.adminId');
  const qId = checkId(a?.id, 'args.id');
  const title = typeof a?.title === 'string' ? a.title : '';
  if (!title.trim() || title.length > 100) fail('args.title 必须为 1–100 字符');

  const who = await callRead(context, 'xhy.identity/v1', {});
  if (String(who.shId) !== shId || String(who.branchId ?? '0') !== branchId || String(who.adminId) !== adminId) {
    fail('冻结服务身份与输入目标/身份不一致');
  }

  const current = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/questionnaire/questionnaireDetail',
    params: { shId, id: qId },
  });
  const d = current?.data;
  if (!d || String(d.id) !== qId) fail('读取问卷失败或 id 不符');
  const beforeTitle = String(d.title ?? '');

  const payload = {
    shId, id: qId, title,
    publishTime: String(d.publishTime ?? ''), endTime: String(d.endTime ?? ''),
    note: String(d.note ?? ''), introduction: String(d.introduction ?? ''),
    conclusion: String(d.conclusion ?? ''), announcement: String(d.announcement ?? ''),
    publishStatus: String(d.publishStatus ?? 0), pointRuleId: String(d.pointRuleId ?? ''),
    cover: String(Boolean(d.cover)), thumbImg: String(d.thumbImg ?? ''),
    partakeRole: String(d.partakeRole ?? 0), commitLimit: String(d.commitLimit ?? -1),
    type: String(d.type ?? 0), backgroundImg: String(d.backgroundImg ?? ''),
    pageShowStyle: String(d.pageShowStyle ?? 1), allowModify: String(Boolean(d.allowModify)),
  };
  const written = await callWrite(context, {
    method: 'form',
    path: '/questionnaire/updateQuestionnaire',
    params: payload,
  }, 'questionnaire-update-' + qId);
  await context.progress?.(1, 2);

  const after = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/questionnaire/questionnaireDetail',
    params: { shId, id: qId },
  });
  const afterTitle = String(after?.data?.title ?? '');
  if (afterTitle !== title) fail('编辑后 title 不符');

  const identity = { shId, branchId, adminId };
  const report = {
    schemaVersion: 1, command: 'edit', status: 'complete', identity,
    id: qId, beforeTitle, title, afterTitle, receipt: written.receipt,
  };
  const { reportFile, reportSha256 } = await persistReport('questionnaire-update-report.json', report, context);
  await context.progress?.(2, 2);

  return {
    schemaVersion: 1,
    capabilityId: 'questionnaire.update',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    data: { id: qId, beforeTitle, title, afterTitle, reportFile, reportSha256 },
    observedAt: new Date().toISOString(),
  };
}

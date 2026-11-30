// Native isolated handler: questionnaire.create via xhy.identity/v1 + xhy.admin.read/v1 + xhy.admin.write/v1.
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

export async function create(input, _config, context = {}) {
  const t = input?.target, id = input?.identity, a = input?.args;
  const shId = checkId(t?.shId, 'target.shId');
  const branchId = t?.branchId === undefined ? '0' : checkId(t.branchId, 'target.branchId');
  const adminId = checkId(id?.adminId, 'identity.adminId');
  const title = typeof a?.title === 'string' ? a.title : '';
  if (!title.trim() || title.length > 100) fail('args.title 必须为 1–100 字符');

  const who = await callRead(context, 'xhy.identity/v1', {});
  if (String(who.shId) !== shId || String(who.branchId ?? '0') !== branchId || String(who.adminId) !== adminId) {
    fail('冻结服务身份与输入目标/身份不一致');
  }

  const payload = {
    shId, title, publishTime: '', endTime: '', note: '', introduction: '', conclusion: '', announcement: '',
    publishStatus: '0', pointRuleId: '', cover: 'false', thumbImg: '', partakeRole: '0', commitLimit: '-1',
    type: '0', backgroundImg: '', pageShowStyle: '1', allowModify: 'false',
  };
  const keyTag = crypto.createHash('sha256').update(shId + ':' + title).digest('hex').slice(0, 12);
  const created = await callWrite(context, {
    method: 'form',
    path: '/questionnaire/addQuestionnaire',
    params: payload,
  }, 'questionnaire-create-' + keyTag);

  const newId = String(created.output?.data ?? '');
  if (!DIGITS.test(newId)) fail('新增问卷未返回有效 id');
  await context.progress?.(1, 2);

  const detailRes = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/questionnaire/questionnaireDetail',
    params: { shId, id: newId },
  });
  const d = detailRes?.data;
  if (!d || String(d.id) !== newId || String(d.title) !== title || String(d.publishStatus) !== '0') {
    fail('新增问卷回查不符');
  }

  const identity = { shId, branchId, adminId };
  const report = {
    schemaVersion: 1, command: 'create', status: 'complete', identity,
    id: newId, title, publishStatus: '0', formId: String(d.formId ?? ''), receipt: created.receipt,
  };
  const { reportFile, reportSha256 } = await persistReport('questionnaire-create-report.json', report, context);
  await context.progress?.(2, 2);

  return {
    schemaVersion: 1,
    capabilityId: 'questionnaire.create',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    data: { id: newId, title, publishStatus: '0', reportFile, reportSha256 },
    observedAt: new Date().toISOString(),
  };
}

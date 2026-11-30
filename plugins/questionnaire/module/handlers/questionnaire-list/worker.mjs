// Native isolated handler: questionnaire.list via xhy.identity/v1 + xhy.admin.read/v1.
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

export async function list(input, _config, context = {}) {
  const t = input?.target, id = input?.identity, a = input?.args;
  const shId = checkId(t?.shId, 'target.shId');
  const branchId = t?.branchId === undefined ? '0' : checkId(t.branchId, 'target.branchId');
  const adminId = checkId(id?.adminId, 'identity.adminId');
  const page = Number(a?.page), limit = Number(a?.limit), title = a?.title === undefined ? '' : String(a.title);
  if (!Number.isSafeInteger(page) || page < 1) fail('args.page 必须为正整数');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail('args.limit 必须为 1–100');
  if (title.length > 100) fail('args.title 不能超过 100 字符');

  const who = await callRead(context, 'xhy.identity/v1', {});
  if (String(who.shId) !== shId || String(who.branchId ?? '0') !== branchId || String(who.adminId) !== adminId) {
    fail('冻结服务身份与输入目标/身份不一致');
  }

  const res = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/questionnaire/questionnaireList',
    params: { shId, page, limit, title, type: 0 },
  });
  const data = res?.data;
  if (!data || !Array.isArray(data.list)) fail('响应缺少 data.list');
  const count = Number(data.count);
  if (!Number.isSafeInteger(count) || count < 0) fail('响应 data.count 无效');
  const rows = data.list.map(x => ({
    id: String(x.id ?? ''),
    title: String(x.title ?? ''),
    publishStatus: x.publishStatus ?? null,
    formId: String(x.formId ?? ''),
    updateTime: String(x.updateTime ?? ''),
  }));

  const identity = { shId, branchId, adminId };
  const report = { schemaVersion: 1, command: 'list', status: 'complete', identity, page, limit, title, count, rows };
  const { reportFile, reportSha256 } = await persistReport('questionnaire-list-report.json', report, context);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'questionnaire.list',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity,
    data: { count, rows, page, limit, reportFile, reportSha256 },
    observedAt: new Date().toISOString(),
  };
}

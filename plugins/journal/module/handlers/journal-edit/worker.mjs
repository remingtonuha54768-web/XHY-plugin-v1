// Native isolated handler: journal.edit via xhy.identity/v1 + xhy.admin.read/v1 + xhy.admin.write/v1.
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

function readInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('输入必须为对象');
  if (!input.target || typeof input.target !== 'object' || Array.isArray(input.target)) fail('输入缺少 target');
  const shId = checkId(input.target.shId, 'target.shId');
  const branchId = input.target.branchId === undefined ? '0' : checkId(input.target.branchId, 'target.branchId');
  const identity = input.identity;
  if (!identity || typeof identity !== 'object' || Array.isArray(identity)) fail('输入缺少 identity');
  const adminId = checkId(identity.adminId, 'identity.adminId');
  for (const key of Object.keys(identity)) if (key !== 'adminId') fail('identity 只接受 adminId');
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) fail('输入缺少 args');
  for (const key of Object.keys(args)) if (!['id', 'title', 'publishStatus', 'tagId'].includes(key)) fail('args 只接受 id/title/publishStatus/tagId');
  const journalId = checkId(args.id, 'args.id');
  if (typeof args.title !== 'string' || !args.title.trim() || args.title.length > 300) fail('args.title 必须为 1–300 字符');
  if (args.publishStatus !== undefined && ![0, 1].includes(args.publishStatus)) fail('args.publishStatus 必须为 0/1');
  if (args.tagId !== undefined && (typeof args.tagId !== 'string' || !DIGITS.test(args.tagId))) fail('args.tagId 必须为数字字符串');
  return { shId, branchId, adminId, journalId, title: args.title, publishStatus: args.publishStatus, tagId: args.tagId };
}

export async function update(input, _config, context = {}) {
  const frozen = readInput(input);
  const who = await callRead(context, 'xhy.identity/v1', {});
  if (String(who.shId) !== frozen.shId || String(who.branchId ?? '0') !== frozen.branchId || String(who.adminId) !== frozen.adminId) {
    fail('冻结服务身份与输入目标/身份不一致');
  }

  const beforeRes = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/periodical/getList',
    params: { shId: frozen.shId, page: 1, limit: 200 },
  });
  const rows = beforeRes?.data?.list;
  if (!Array.isArray(rows)) fail('会刊列表响应缺少 data.list');
  const row = rows.find(item => String(item.id) === frozen.journalId);
  if (!row) fail('会刊不存在或不在当前列表：' + frozen.journalId);

  const form = {
    id: frozen.journalId,
    shId: frozen.shId,
    title: frozen.title,
    publishTime: row.publishTime,
    thumbImg: row.thumbImg,
    resourcePath: row.resourcePath,
    publishStatus: frozen.publishStatus === undefined ? row.publishStatus : frozen.publishStatus,
    tagId: frozen.tagId === undefined ? (row.tagId ?? '') : frozen.tagId,
    roleCode: row.roleCode,
  };
  const written = await callWrite(context, {
    method: 'form',
    path: '/periodical/updatePeriodical',
    params: form,
  }, 'journal-edit-' + frozen.journalId);
  await context.progress?.(1, 2);

  const afterRes = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/periodical/getList',
    params: { shId: frozen.shId, page: 1, limit: 200 },
  });
  const afterRows = afterRes?.data?.list;
  if (!Array.isArray(afterRows)) fail('编辑后列表响应缺少 data.list');
  const found = afterRows.find(item => String(item.id) === frozen.journalId);
  if (!found) fail('编辑后列表找不到会刊：' + frozen.journalId);
  if (String(found.title) !== form.title) fail('编辑后标题未生效');
  if (Number(found.publishStatus) !== Number(form.publishStatus)) fail('编辑后状态未生效');
  if (String(found.tagId ?? '') !== String(form.tagId ?? '')) fail('编辑后标签未生效');

  const identity = { shId: frozen.shId, branchId: frozen.branchId, adminId: frozen.adminId };
  const before = { title: row.title, publishStatus: row.publishStatus, tagId: row.tagId ?? '' };
  const after = { title: found.title, publishStatus: found.publishStatus, tagId: found.tagId ?? '' };
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity,
    journalId: frozen.journalId,
    receipt: written.receipt,
    before,
    after,
  };
  const { reportFile, reportSha256 } = await persistReport('journal-edit-report.json', report, context);
  await context.progress?.(2, 2);

  return {
    schemaVersion: 1,
    capabilityId: 'journal.edit',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    journalId: frozen.journalId,
    before,
    after,
    reportFile,
    reportSha256,
    observedAt: new Date().toISOString(),
  };
}

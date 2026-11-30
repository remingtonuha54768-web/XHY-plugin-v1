// Native isolated handler: journal.delete via xhy.identity/v1 + xhy.admin.read/v1 + xhy.admin.write/v1.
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
  for (const key of Object.keys(args)) if (key !== 'id') fail('args 只接受 id');
  return { shId, branchId, adminId, journalId: checkId(args.id, 'args.id') };
}

export async function deleteJournal(input, _config, context = {}) {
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
  const beforeRows = beforeRes?.data?.list;
  if (!Array.isArray(beforeRows)) fail('删除前列表响应缺少 data.list');
  const target = beforeRows.find(row => String(row.id) === frozen.journalId);
  if (!target) fail('删除前目标会刊不在协会列表中：' + frozen.journalId);

  const written = await callWrite(context, {
    method: 'form',
    path: '/periodical/deletePeriodical',
    params: { id: frozen.journalId },
  }, 'journal-delete-' + frozen.journalId);
  await context.progress?.(1, 2);

  const afterRes = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/periodical/getList',
    params: { shId: frozen.shId, page: 1, limit: 200 },
  });
  const afterRows = afterRes?.data?.list;
  if (!Array.isArray(afterRows)) fail('删除后列表响应缺少 data.list');
  if (afterRows.some(row => String(row.id) === frozen.journalId)) {
    fail('删除后列表仍存在目标会刊：' + frozen.journalId);
  }
  const finalCount = Number(afterRes.data.count ?? afterRows.length);

  const identity = { shId: frozen.shId, branchId: frozen.branchId, adminId: frozen.adminId };
  const report = {
    schemaVersion: 1,
    command: 'delete',
    status: 'complete',
    identity,
    deletedId: frozen.journalId,
    deletedTitle: String(target.title ?? ''),
    receipt: written.receipt,
    finalCount,
  };
  const { reportFile, reportSha256 } = await persistReport('journal-delete-report.json', report, context);
  await context.progress?.(2, 2);

  return {
    schemaVersion: 1,
    capabilityId: 'journal.delete',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    deletedId: frozen.journalId,
    finalCount,
    reportFile,
    reportSha256,
    observedAt: new Date().toISOString(),
  };
}

export async function remove(input, config, context = {}) {
  return deleteJournal(input, config, context);
}

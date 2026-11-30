// Native isolated handler: invoice.orders.export via xhy.identity/v1 + xhy.admin.read/v1 (zero credentials/CLI).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ID = /^[0-9]{1,20}$/;
const fail = m => { throw new Error(m); };

function findGrant(context, iface) {
  const grant = Array.isArray(context?.services) ? context.services.find(s => s.interface === iface) : undefined;
  if (!grant || typeof context?.service !== 'function') fail('缺少受控平台服务授权：' + iface);
  return grant.serviceHandle;
}

async function callService(context, iface, payload) {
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

export async function run(input, _config, context = {}) {
  const t = input?.target, id = input?.identity;
  if (!t || typeof t.shId !== 'string' || !ID.test(t.shId) || !id || typeof id.adminId !== 'string' || !ID.test(id.adminId)) fail('target/identity 无效');
  const branchId = t.branchId ?? '0';
  if (typeof branchId !== 'string' || !ID.test(branchId)) fail('target.branchId 无效');

  const who = await callService(context, 'xhy.identity/v1', {});
  if (String(who.shId) !== t.shId || String(who.branchId) !== branchId || String(who.adminId) !== id.adminId) {
    fail('冻结服务身份与输入目标/身份不一致');
  }

  const res = await callService(context, 'xhy.admin.read/v1', {
    method: 'json',
    path: '/pay_notify/exportOrderList',
    params: { shId: t.shId },
  });
  const url = String(res?.data ?? '');
  if (!/^https:\/\//.test(url)) fail('导出地址无效');

  const identity = { shId: String(who.shId), branchId: String(who.branchId), adminId: String(who.adminId) };
  const report = { schemaVersion: 1, command: 'export', status: 'complete', identity, exportUrl: url };
  const { reportFile, reportSha256 } = await persistReport('invoice-orders-export-report.json', report, context);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'invoice.orders.export',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    writeTracking: 'none',
    identity,
    data: {
      exportUrl: url,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

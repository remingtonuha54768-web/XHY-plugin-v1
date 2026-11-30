// Native isolated handler: invoice.orders.list via xhy.identity/v1 + xhy.admin.read/v1 (zero credentials/CLI).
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

export async function list(input, _config, context = {}) {
  const t = input?.target, id = input?.identity, a = input?.args;
  if (!t || typeof t.shId !== 'string' || !ID.test(t.shId) || !id || typeof id.adminId !== 'string' || !ID.test(id.adminId)) fail('target/identity 无效');
  if (!a || !Number.isSafeInteger(a.page) || a.page < 1 || !Number.isSafeInteger(a.size) || a.size < 1 || a.size > 100) fail('args 无效');
  if (a.outTradeNo !== undefined && (typeof a.outTradeNo !== 'string' || a.outTradeNo.length > 100)) fail('args.outTradeNo 无效');
  if (a.keyword !== undefined && (typeof a.keyword !== 'string' || a.keyword.length > 100)) fail('args.keyword 无效');
  const branchId = t.branchId ?? '0';
  if (typeof branchId !== 'string' || !ID.test(branchId)) fail('target.branchId 无效');

  const who = await callService(context, 'xhy.identity/v1', {});
  if (String(who.shId) !== t.shId || String(who.branchId) !== branchId || String(who.adminId) !== id.adminId) {
    fail('冻结服务身份与输入目标/身份不一致');
  }

  const outTradeNo = a.outTradeNo ?? '';
  const keyword = a.keyword ?? '';
  const data = await fetchOrderPage(context, t.shId, { page: a.page, size: a.size, outTradeNo, keyword });
  const total = Number(data.total);
  const payCount = Number(data.payCount ?? 0);
  if (!Number.isSafeInteger(payCount) || payCount < 0) fail('响应 data.payCount 无效');

  const rows = data.list.map(x => ({
    id: String(x.id ?? ''),
    outTradeNo: String(x.outTradeNo ?? ''),
    invoiceId: String(x.invoiceId ?? ''),
    invoiceStatus: x.invoiceStatus ?? null,
    payStatus: x.payStatus ?? null,
    totalFee: x.totalFee ?? null,
    refundFee: x.refundFee ?? null,
    invoiceHeader: String(x.invoiceHeader ?? ''),
  }));

  const identity = { shId: String(who.shId), branchId: String(who.branchId), adminId: String(who.adminId) };
  const report = {
    schemaVersion: 1,
    command: 'list',
    status: 'complete',
    identity,
    page: a.page,
    size: a.size,
    outTradeNo,
    keyword,
    total,
    payCount,
    totalFee: data.totalFee ?? null,
    refundFee: data.refundFee ?? null,
    rows,
  };
  const { reportFile, reportSha256 } = await persistReport('invoice-orders-report.json', report, context);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'invoice.orders.list',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity,
    data: {
      total,
      payCount,
      totalFee: String(data.totalFee ?? ''),
      rows,
      page: a.page,
      size: a.size,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

export async function fetchOrderPage(context, shId, { page, size, outTradeNo = '', keyword = '' }) {
  const payload = {
    shId,
    page,
    size,
    orderType: null,
    payStatus: null,
    invoiceStatus: '',
    subjectId: null,
    keyword: keyword || null,
    adminId: null,
    orderStatus: '',
    feeId: null,
    payType: '',
    outTradeNo,
    checkStatus: '',
    invoiceTo: null,
    invoiceKeyword: null,
    startTime: '',
    endTime: '',
  };

  const res = await callService(context, 'xhy.admin.read/v1', {
    method: 'json',
    path: '/pay_notify/orderList',
    params: payload,
  });
  const data = res?.data;
  if (!data || !Array.isArray(data.list)) fail('响应缺少 data.list');
  const total = Number(data.total);
  if (!Number.isSafeInteger(total) || total < 0) fail('响应 data.total 无效');
  return data;
}

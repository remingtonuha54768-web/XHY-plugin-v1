import { digest, type Json } from '../protocol/json.js';
import { fail } from '../protocol/errors.js';
import type { Receipt } from '../persistence/effects.js';
import { identityKey, type BoundService, type ExecutionIdentity, type XhyAdminProvider } from './contracts.js';
import { INVOICE_WRITE_CONTRACT } from './admin-endpoint-catalog.js';
import { executeAdminRequest, scopeAdminParams, type AdminRequestInput, type AssociationSession } from './xhy-admin.js';
import type { WriteApprovalContext, WriteApprovalRef } from './write-approvals.js';

export const invoiceWriteContract = INVOICE_WRITE_CONTRACT;
export const invoiceMarkPath = invoiceWriteContract.write.path;
export const invoiceEffectId = 'invoice-mark-invoiced';
export const isInvoiceMark = (moduleId: string, operation: string) => moduleId === 'invoice' && operation === 'orders.mark-invoiced';

export interface InvoiceTarget { notifyId: string; outTradeNo: string }
export interface InvoiceSelection extends InvoiceTarget { invoiceStatus: -1 | 0 }
export type InvoiceScope = Pick<AssociationSession, 'shId' | 'branchId' | 'adminId'>;
export interface InvoiceWritePlan {
  contract: typeof invoiceWriteContract;
  approval?: WriteApprovalRef;
}
export interface InvoiceWriteContext extends InvoiceWritePlan { submissionId: string; input: Json }

const object = (value: Json | undefined) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const positiveId = /^[1-9][0-9]{0,19}$/;

export function invoiceScope(input: Json, identity: ExecutionIdentity | undefined): InvoiceScope {
  const target = object(object(input).target);
  const admin = object(object(input).identity);
  if (identity?.kind !== 'association' || identity.shId !== target.shId || identity.branchId !== (target.branchId ?? '0') ||
      typeof identity.adminId !== 'string' || identity.adminId !== admin.adminId) {
    fail('identityDenied', '开票需要完整且一致的协会、分支和管理员身份。');
  }
  return { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId };
}

export function invoiceReadProvider(plan: InvoiceWritePlan, services: BoundService[]) {
  if (digest(plan.contract) !== digest(invoiceWriteContract)) fail('versionMismatch', '开票写入或回查契约摘要变化。');
  const write = services.find(s => s.interface === 'xhy.admin.write/v1' && s.effect === 'externalWrite');
  const read = services.find(s => s.interface === 'xhy.admin.read/v1' && s.effect === 'externalRead');
  if (!write || read?.provider.kind !== 'xhy-admin' || digest(write.provider) !== digest(read.provider)) {
    fail('identityDenied', '开票回查必须使用同一受控协会服务。');
  }
  return read.provider;
}

export function invoiceApprovalContext(submissionId: string, scope: InvoiceScope, input: Json): WriteApprovalContext {
  const { contractId, contractVersion, contractDigest, method, path } = invoiceWriteContract.write;
  return { submissionId, identityDigest: identityKey({ kind: 'association', ...scope }), taskInputDigest: digest(input),
    contractId, contractVersion, contractDigest, method, path };
}

export function invoiceRequestParams(scope: InvoiceScope, orders: readonly InvoiceTarget[]) {
  return { shId: scope.shId, [invoiceWriteContract.verification.targetParam]: orders.map(order => order.notifyId).sort().join(',') };
}

export function invoiceApprovalTarget(scope: InvoiceScope, orders: readonly InvoiceSelection[]) {
  const selection = orders.map(({ notifyId, outTradeNo, invoiceStatus }) => ({ notifyId, outTradeNo, invoiceStatus }))
    .sort((a, b) => a.notifyId < b.notifyId ? -1 : a.notifyId > b.notifyId ? 1 : 0);
  return { canonicalParamsDigest: digest(scopeAdminParams(invoiceRequestParams(scope, selection), scope)), targetDigest: digest(selection) };
}

export function validateInvoiceTarget(input: Json, targets: readonly InvoiceTarget[]): boolean {
  if (!Array.isArray(targets) || targets.length < 1 || targets.length > 100 || targets.some(order =>
    !order || typeof order.notifyId !== 'string' || !positiveId.test(order.notifyId) ||
    typeof order.outTradeNo !== 'string' || !order.outTradeNo || order.outTradeNo.length > 100 || order.outTradeNo.trim() !== order.outTradeNo)) return false;
  const args = object(object(input).args);
  const selectors = args.notifyIds ?? args.outTradeNos;
  const ids = new Set(targets.map(order => order.notifyId));
  const tradeNos = new Set(targets.map(order => order.outTradeNo));
  const expected = args.notifyIds !== undefined ? ids : tradeNos;
  return args.dryRun === false && Array.isArray(selectors) && selectors.length === targets.length &&
    ids.size === targets.length && tradeNos.size === targets.length && new Set(selectors).size === targets.length &&
    selectors.every(value => typeof value === 'string' && expected.has(value));
}

export async function lookupInvoiceStatus(provider: XhyAdminProvider, session: AssociationSession, order: InvoiceTarget, signal: AbortSignal) {
  const { method, path } = invoiceWriteContract.read;
  const { lookupParam, rowIdField, statusField } = invoiceWriteContract.verification;
  const result = await executeAdminRequest(provider, session, {
    method, path,
    params: {
      shId: session.shId, page: 1, size: 100, [lookupParam]: order.outTradeNo, orderType: null,
      payStatus: null, invoiceStatus: '', subjectId: null, keyword: null, adminId: null,
      orderStatus: '', feeId: null, payType: '', checkStatus: '', invoiceTo: null,
      invoiceKeyword: null, startTime: '', endTime: '',
    },
  }, signal, 'read');
  const data = object(result.output?.data);
  if (result.status !== 'accepted' || !Array.isArray(data.list)) return null;
  const total = Number(data.total);
  if (!Number.isSafeInteger(total) || total < 1 || total > 100 || data.list.length !== total) return null;
  const matches = data.list.map(object).filter(row => row[lookupParam] === order.outTradeNo);
  if (matches.length !== 1) return null;
  const row = matches[0]!;
  const id = row[rowIdField];
  if (!(typeof id === 'string' || Number.isSafeInteger(id)) || String(id) !== order.notifyId ||
      (row.shId != null && String(row.shId) !== session.shId) ||
      (session.branchId !== '0' && row.branchId != null && String(row.branchId) !== session.branchId) ||
      (row.payStatus !== 1 && row.payStatus !== '1')) return null;
  const status = row[statusField];
  const numeric = typeof status === 'string' && /^(?:0|-?[1-9]\d*)$/.test(status) ? Number(status) : status;
  return typeof numeric === 'number' && Number.isSafeInteger(numeric) ? numeric : null;
}

export async function checkInvoiceMark(provider: XhyAdminProvider, session: AssociationSession, request: AdminRequestInput,
  write: InvoiceWriteContext, signal: AbortSignal): Promise<InvoiceSelection[]> {
  const orders = request.invoiceSelection;
  if (!orders || !validateInvoiceTarget(write.input, orders) || request.method !== invoiceWriteContract.write.method ||
      digest(request.params) !== digest(invoiceRequestParams(session, orders))) {
    fail('inputInvalid', '开票写入与预检订单范围不一致。', 'service');
  }
  if (!write.approval && orders.some(order => order.invoiceStatus === -1)) {
    fail('identityDenied', '本批订单需要在 DeepSeek Harness 对话中授权。', 'service');
  }
  for (const order of orders) {
    if (signal.aborted || await lookupInvoiceStatus(provider, session, order, signal) !== order.invoiceStatus) {
      fail('identityDenied', '发送前未能确认整批订单的支付状态、开票状态或归属，请重新预检。', 'service');
    }
  }
  if (signal.aborted) fail('identityDenied', '任务已结束，未发送开票写入。', 'service');
  return orders;
}

export async function verifyInvoiceTargets(provider: XhyAdminProvider, session: AssociationSession, targets: readonly InvoiceTarget[], signal: AbortSignal) {
  const orders = [];
  let readRequests = 0;
  for (const { notifyId, outTradeNo } of targets) {
    let invoiceStatus = null;
    if (!signal.aborted) {
      readRequests++;
      try { invoiceStatus = await lookupInvoiceStatus(provider, session, { notifyId, outTradeNo }, signal); }
      catch { /* Keep inconclusive observations open for an explicit recovery read. */ }
    }
    orders.push({ notifyId, outTradeNo, invoiceStatus, verified: invoiceStatus === invoiceWriteContract.verification.equals });
  }
  let verification: 'not_run' | 'passed' | 'failed' | 'inconclusive' = 'not_run';
  if (orders.every(order => order.verified)) verification = 'passed';
  else if (orders.some(order => order.invoiceStatus !== null && !order.verified)) verification = 'failed';
  else if (readRequests) verification = 'inconclusive';
  return { orders, verification, readRequests };
}

export function recordInvoiceVerification(record: (type: string, payload: Record<string, Json>) => void, previous: Receipt,
  result: Awaited<ReturnType<typeof verifyInvoiceTargets>>) {
  const { receiptDigest: sourceReceiptDigest, ...previousBody } = previous;
  const body = { ...previousBody, verification: result.verification };
  const receipt = { ...body, receiptDigest: digest({ body, sourceReceiptDigest, evidence: result }) };
  record('effect.verified', { receipt, sourceReceiptDigest, evidence: result, contractId: invoiceWriteContract.write.contractId });
  if (result.verification === 'passed') record('effect.closed', { effectKey: receipt.effectKey, receiptDigest: receipt.receiptDigest });
  return receipt.receiptDigest;
}

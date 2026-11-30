import { createHash } from 'node:crypto';
import { fetchOrderPage } from '../invoice-orders/worker.mjs';

const positiveId = /^[1-9][0-9]{0,19}$/;
const branchIdPattern = /^(0|[1-9][0-9]{0,19})$/;
const tradeNo = value => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 100;
const recordId = value => typeof value === 'string' || Number.isSafeInteger(value) ? String(value) : '';
const ownObject = value => value && typeof value === 'object' && !Array.isArray(value);
const scopeOf = input => ({
  shId: input.target.shId, branchId: input.target.branchId ?? '0', adminId: input.identity.adminId,
});

function parse(input) {
  if (!ownObject(input?.target) || !ownObject(input?.identity) || !ownObject(input?.args)) throw new Error('需要 target、identity 和 args。');
  const scope = scopeOf(input);
  if (typeof scope.shId !== 'string' || !positiveId.test(scope.shId) ||
      typeof scope.branchId !== 'string' || !branchIdPattern.test(scope.branchId) ||
      typeof scope.adminId !== 'string' || !positiveId.test(scope.adminId)) throw new Error('协会或管理身份无效。');
  const { outTradeNos, notifyIds, batchKey, dryRun } = input.args;
  if ((outTradeNos === undefined) === (notifyIds === undefined)) throw new Error('请选择一组平台业务订单号或订单记录 ID。');
  const values = outTradeNos ?? notifyIds;
  const valid = outTradeNos ? tradeNo : value => typeof value === 'string' && positiveId.test(value);
  if (!Array.isArray(values) || values.length < 1 || values.length > 100 ||
      values.some(value => !valid(value)) || new Set(values).size !== values.length) {
    throw new Error('每批需要 1–100 个唯一且合法的订单标识。');
  }
  if (batchKey !== undefined && (typeof batchKey !== 'string' || !/^[a-zA-Z0-9._-]{1,128}$/.test(batchKey))) throw new Error('batchKey 无效。');
  return { scope, values, batchKey, dryRun: dryRun !== false, byTradeNo: outTradeNos !== undefined };
}

function client(context) {
  return async (name, payload, effectId) => {
    const grant = context.services?.find(service => service.interface === name);
    if (!grant || typeof context.service !== 'function') throw new Error('缺少受控服务授权 ' + name);
    return context.service(grant.serviceHandle, payload, effectId);
  };
}
const outputOf = reply => reply?.output ?? reply;
const blocked = (selector, reason) => ({ ...selector, eligible: false, reason });
const canMark = order => order.eligible || order.requiresApproval;
function invoiceState(value) {
  const state = typeof value === 'string' && /^(?:0|-?[1-9]\d*)$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(state) ? state : null;
}

async function checkScope(service, scope) {
  const identity = outputOf(await service('xhy.identity/v1', {}));
  if (Object.entries(scope).some(([key, value]) => String(identity?.[key]) !== value)) {
    throw new Error('冻结服务身份与所选协会或管理员不一致。');
  }
}

async function lookup(context, scope, selector) {
  const orderList = await fetchOrderPage(context, scope.shId, { page: 1, size: 100, outTradeNo: selector.outTradeNo });
  const candidates = orderList.list.filter(row => row.outTradeNo === selector.outTradeNo);
  if (candidates.length !== 1 || Number(orderList.total) > 100) return blocked(selector, '订单号未能唯一定位。');
  const row = candidates[0];
  const id = recordId(row.id);
  const target = { outTradeNo: selector.outTradeNo, notifyId: id };
  if (!positiveId.test(id) || (selector.notifyId && selector.notifyId !== id) ||
      (row.shId != null && String(row.shId) !== scope.shId) ||
      (scope.branchId !== '0' && row.branchId != null && String(row.branchId) !== scope.branchId)) {
    return blocked(selector, '订单记录 ID 或归属与目标不一致。');
  }
  const status = invoiceState(row.invoiceStatus);
  if (!(row.payStatus === 1 || row.payStatus === '1')) return { ...blocked(target, '当前支付状态尚未确认到账。'), invoiceStatus: status };
  if (status === 1) return { ...blocked(target, '已经标记为已开票。'), invoiceStatus: status };
  if (status === -1) return {
    ...blocked(target, '该订单标记为无需开票，提交时需要用户授权。'),
    invoiceStatus: status,
    requiresApproval: true,
  };
  if (status !== 0) return { ...blocked(target, '该订单的状态不属于待开票。'), invoiceStatus: status };
  return { ...target, invoiceStatus: status, eligible: true };
}

async function resolveSelectors(context, selected) {
  if (selected.byTradeNo) return selected.values.map(outTradeNo => ({ outTradeNo }));
  const wanted = new Set(selected.values);
  const found = new Map();
  // The documented list accepts an exact trade number. Resolve record IDs by a bounded read first.
  for (let page = 1; page <= 50; page++) {
    const { list, total } = await fetchOrderPage(context, selected.scope.shId, { page, size: 100 });
    for (const row of list) {
      const id = recordId(row?.id);
      if (wanted.has(id) && tradeNo(row.outTradeNo)) found.set(id, row.outTradeNo);
    }
    if (found.size === wanted.size || list.length === 0 || page * 100 >= Number(total)) break;
  }
  return selected.values.map(notifyId => ({ notifyId, ...(found.has(notifyId) ? { outTradeNo: found.get(notifyId) } : {}) }));
}

async function assess(context, scope, selectors) {
  const results = [];
  for (const item of selectors) {
    if (!item.outTradeNo) {
      results.push(blocked(item, '在已查询的订单范围内未确认此记录，可用平台业务订单号查询。'));
      continue;
    }
    try { results.push(await lookup(context, scope, item)); }
    catch { results.push(blocked(item, '订单状态查询失败或响应待核对。')); }
  }
  return results;
}

function report(status, orders, flags = {}) {
  return { status, orders, writeAccepted: false, businessVerified: false, ...flags };
}

async function prepare(input, context) {
  const selected = parse(input);
  const service = client(context);
  await checkScope(service, selected.scope);
  const selectors = await resolveSelectors(context, selected);
  const orders = await assess(context, selected.scope, selectors);
  if (orders.every(canMark) && new Set(orders.map(order => order.notifyId)).size !== orders.length) {
    throw new Error('多个输入定位到同一订单，需核对后提交。');
  }
  return { selected, service, orders };
}

export async function preview(input, _config, context = {}) {
  const { orders } = await prepare(input, context);
  return preflightReport(orders);
}

function preflightReport(orders) {
  if (orders.some(order => !canMark(order))) return report('blocked', orders);
  if (orders.some(order => order.requiresApproval)) return report('approvalRequired', orders, {
    reason: '本批包含无需开票的订单。实际提交时，请在 DeepSeek Harness 对话的授权卡片核对整批订单。',
  });
  return report('preview', orders, {
    reason: '标记已开票会改变订单状态，本操作不提供撤销。',
  });
}

export async function mark(input, _config, context = {}) {
  const { selected, service, orders } = await prepare(input, context);
  if (selected.dryRun || orders.some(order => !canMark(order))) return preflightReport(orders);

  const ids = orders.map(order => order.notifyId).sort();
  const selectionDigest = createHash('sha256').update(JSON.stringify(ids)).digest('hex');
  const targets = ids.map(key => ({ namespace: 'invoice-mark-invoiced-order', key }));
  if (selected.batchKey) targets.unshift({ namespace: 'invoice-mark-invoiced-batch', key: selected.batchKey });
  const ledger = async input => outputOf(await service('xhy.admin.ledger/v1', input));
  const locks = [];
  let writeAccepted = false;
  let attempted = false;
  try {
    for (const target of targets) {
      const { lockToken, existing } = await ledger({ action: 'acquire', ...target });
      locks.push(lockToken);
      if (existing && (existing.selectionDigest !== selectionDigest || existing.status !== 'not_sent')) {
        return report('blocked', orders, { reason: '该批次或订单已有写入记录，请先核查原记录和当前状态。' });
      }
    }
    for (const lockToken of locks) {
      await ledger({ action: 'put', lockToken, entry: { selectionDigest, status: 'pending' } });
    }

    attempted = true;
    writeAccepted = null;
    const reply = await service('xhy.admin.write/v1', {
      method: 'form', path: '/pay_notify/batchInvoice',
      params: { shId: selected.scope.shId, notifyIds: ids.join(',') },
      invoiceSelection: orders.map(({ notifyId, outTradeNo, invoiceStatus }) => ({ notifyId, outTradeNo, invoiceStatus })),
    }, 'invoice-mark-invoiced').catch(error => {
      if (error?.receipt?.effectId !== 'invoice-mark-invoiced') throw error;
      return { receipt: error.receipt };
    });
    const outcome = reply?.receipt?.outcome;
    if (outcome === 'not_sent') {
      for (const lockToken of locks) await ledger({ action: 'put', lockToken, entry: { selectionDigest, status: 'not_sent' } });
      return report('blocked', orders, { reason: outputOf(reply)?.reason ?? '宿主预检拒绝发送。' });
    }
    if (outcome === 'rejected') {
      return report('needsReview', orders, { reason: '平台返回失败，需核对订单后定论。' });
    }
    if (outcome !== 'accepted' || outputOf(reply)?.errno !== 0) {
      return report('needsReview', orders, { writeAccepted, reason: '未确认平台受理，先回查原订单。' });
    }
    writeAccepted = true;

    const readback = new Map((outputOf(reply).invoiceVerification ?? []).map(order => [order.notifyId, order]));
    const verified = orders.map(({ notifyId, outTradeNo }) => {
      const observed = readback.get(notifyId);
      const invoiceStatus = observed?.outTradeNo === outTradeNo ? observed.invoiceStatus : null;
      return { notifyId, outTradeNo, eligible: true, invoiceStatus, verified: invoiceStatus === 1 && observed.verified === true };
    });
    const businessVerified = reply.receipt.verification === 'passed' && verified.every(order => order.verified);
    for (const lockToken of locks) {
      await ledger({ action: 'put', lockToken, entry: { selectionDigest, status: businessVerified ? 'verified' : 'needsReview' } });
    }
    return report(businessVerified ? 'verified' : 'needsReview', verified, { writeAccepted, businessVerified });
  } catch (error) {
    if (!attempted && error?.code !== 'dependencyConflict') throw error;
    return report(attempted ? 'needsReview' : 'blocked', orders, {
      writeAccepted, reason: attempted ? '写入或写后核验中断，请回查原任务。' : '相关订单的账本正被其他任务占用。',
    });
  } finally {
    for (const lockToken of locks.reverse()) {
      try { await ledger({ action: 'release', lockToken }); } catch { /* Broker also releases its handles at shutdown. */ }
    }
  }
}

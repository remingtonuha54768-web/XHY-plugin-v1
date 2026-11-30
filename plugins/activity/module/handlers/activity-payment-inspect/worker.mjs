// Native isolated handler for activity.registrations.order.inspect & activity.fees.* (activity@2.0.0).
import {
  adminReadData,
  commitJsonReport,
  fail,
  findRegistrations,
  id,
  inputHash,
  parseSelector,
  readActivity,
  record,
  requireRegistration,
  resolveAssociationIdentity,
  sameId,
} from '../../lib/admin-client.mjs';
import { readRegistrationConfig } from '../../lib/registration-inspect.mjs';

function validateOptionalScope(row, expected, message) {
  if (Object.entries(expected).some(([key, value]) => row[key] != null && !sameId(row[key], value))) {
    fail(message, 'SCOPE_MISMATCH');
  }
}

function validateParticipants(details, scope, registrationId) {
  const rows = Array.isArray(details) ? details : details?.list;
  if (!Array.isArray(rows)) fail('订单报名明细缺少列表', 'RESPONSE_INVALID');
  const seen = new Set();
  for (const row of rows) {
    if (!record(row) || !sameId(row.shId, scope.shId) || !sameId(row.suId, scope.suId) ||
      !sameId(row.requestId, scope.requestId)) {
      fail('订单内报名的协会、报名配置或报名申请 ID 不匹配', 'SCOPE_MISMATCH');
    }
    validateOptionalScope(row, { activityId: scope.activityId }, '订单内报名的活动不匹配');
    const rowId = id(row.id, '订单内报名行 ID');
    if (rowId === '0' || seen.has(rowId)) fail('订单明细报名行 ID 无效或重复', 'RESPONSE_INVALID');
    seen.add(rowId);
  }
  if (!seen.has(registrationId)) fail('订单明细未包含指定报名行', 'SCOPE_MISMATCH');
  return rows.length;
}

function decimal(value) {
  return typeof value === 'number' ? Number.isFinite(value) : typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value);
}

function countVal(value) {
  return typeof value === 'number' ? Number.isSafeInteger(value) && value >= 0 : typeof value === 'string' && /^\d+$/.test(value);
}

function orderData(data, scope) {
  if (data == null) return null;
  if (!record(data)) fail('报名订单摘要不是对象', 'RESPONSE_INVALID');
  validateOptionalScope(data, scope, '报名订单摘要的归属不匹配');
  if (Object.keys(data).length === 0) return null;
  const amounts = ['totalFee', 'orderFee', 'refundFee'].filter(key => Object.hasOwn(data, key));
  if (!amounts.length || amounts.some(key => data[key] != null && !decimal(data[key]))) {
    fail('报名订单费用字段无效', 'RESPONSE_INVALID');
  }
  return data;
}

async function emitPaymentReport(context, capabilityId, identity, input, summary, result) {
  const report = {
    schemaVersion: 1,
    capabilityId,
    status: 'complete',
    identity,
    inputSha256: inputHash(input),
    summary,
    result,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-payment-inspect-report.json', report);
  await context.progress?.(1, 1);
  return {
    schemaVersion: 1,
    capabilityId,
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity,
    data: { ...summary, reportFile, reportSha256 },
  };
}

export async function order(input, _config, context = {}) {
  const selector = parseSelector(input);
  const identity = await resolveAssociationIdentity(context, selector);
  const { activityId, registrationId, registrationStatus = 1 } = input.args;
  const { shId } = identity;
  const { id: signUpId } = await readRegistrationConfig(context, identity, activityId);
  const responseStatuses = registrationStatus === 1 ? [1, 6] : [0];
  const selected = await findRegistrations(context, identity, { activityId, registrationStatus }, [registrationId], { responseStatuses });
  const row = requireRegistration(selected, registrationId);
  if (!sameId(row.suId, signUpId)) fail('报名行与活动报名配置不匹配', 'SCOPE_MISMATCH');
  const requestId = row.requestId == null || row.requestId === '' ? '0' : id(row.requestId, '报名申请 ID');
  const baseSummary = { activityId, registrationId, signUpId };
  const capabilityId = 'activity.registrations.order.inspect';
  if (requestId === '0') {
    return emitPaymentReport(
      context, capabilityId, identity, input,
      { ...baseSummary, requestId: null, participantCount: 0, orderAvailable: false },
      { order: null, details: [] },
    );
  }
  const scope = { shId, suId: signUpId, activityId, requestId };
  const details = await adminReadData(context, 'get', '/signUp/requestUserDetail', { shId, requestId });
  const participantCount = validateParticipants(details, scope, registrationId);
  const rawOrder = await adminReadData(context, 'get', '/signUp/requestOrder', { shId, requestId });
  const payment = orderData(rawOrder, scope);
  return emitPaymentReport(
    context, capabilityId, identity, input,
    { ...baseSummary, requestId, participantCount, orderAvailable: payment !== null },
    { order: payment, details },
  );
}

export async function fees(input, _config, context = {}) {
  const selector = parseSelector(input);
  const identity = await resolveAssociationIdentity(context, selector);
  const { activityId } = input.args;
  const { shId } = identity;
  await readActivity(context, identity, activityId);
  const data = (await adminReadData(context, 'get', '/activity_user/statActivityFeeCount', { shId, activityId })) ?? [];
  if (!Array.isArray(data)) fail('活动收费统计不是数组', 'RESPONSE_INVALID');
  for (const row of data) {
    if (!record(row) || typeof row.jobName !== 'string' || !countVal(row.peopleNum) || !decimal(row.totalMoney)) {
      fail('活动收费统计的分类、人数或金额不符', 'RESPONSE_INVALID');
    }
    validateOptionalScope(row, { shId, activityId }, '收费统计的活动或协会不匹配');
  }
  return emitPaymentReport(
    context, 'activity.fees.stats.inspect', identity, input,
    { activityId, categoryCount: data.length },
    data,
  );
}

async function feeItems(input, _config, context = {}) {
  const selector = parseSelector(input);
  const identity = await resolveAssociationIdentity(context, selector);
  const { activityId } = input.args;
  const { shId } = identity;
  const { id: signUpId } = await readRegistrationConfig(context, identity, activityId);
  const items = (await adminReadData(context, 'get', '/signUp/feeList', { shId, suId: signUpId })) ?? [];
  if (!Array.isArray(items)) fail('活动报名收费项目列表不是数组', 'RESPONSE_INVALID');
  const seen = new Set();
  for (const item of items) {
    if (!record(item) || !sameId(item.shId, shId) || !sameId(item.suId, signUpId)) {
      fail('收费项目的协会或报名配置不匹配', 'SCOPE_MISMATCH');
    }
    validateOptionalScope(item, { activityId }, '收费项目的活动不匹配');
    const itemId = id(item.id, '收费项目 ID');
    if (itemId === '0' || seen.has(itemId)) fail('收费项目 ID 无效或重复', 'RESPONSE_INVALID');
    seen.add(itemId);
    const prices = [item.memberFee, item.noMemberFee, item.groupFee];
    if (prices.some(price => price != null && price !== '' && !decimal(price))) {
      fail('活动报名收费项目的价格格式无效', 'RESPONSE_INVALID');
    }
  }
  return emitPaymentReport(
    context, 'activity.fees.items.list', identity, input,
    { activityId, signUpId, itemCount: items.length },
    items,
  );
}

export { feeItems as 'fee-items' };

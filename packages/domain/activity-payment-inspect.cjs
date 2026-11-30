'use strict';

const Ajv = require('ajv/dist/2020').default;
const {id} = require('../core/values.cjs');
const {failure} = require('../core/transport/read.cjs');
const {writeNew} = require('../core/runs/storage.cjs');
const {openAdmin, newReportPath} = require('./admin-transaction.cjs');
const {readActivity, findRegistrations, requireRegistration} = require('./activity-registrations.cjs');
const {readRegistrationConfig} = require('./activity-registration-inspect.cjs');
const {redact} = require('../../shy-api.cjs');

const orderCapability = 'activity.registrations.order.inspect';
const feesCapability = 'activity.fees.stats.inspect';
const feeItemsCapability = 'activity.fees.items.list';
const orderSpec = {contractId: 'admin.activity.registrations.order.inspect.v1', method: 'get',
  endpoint: '/signUp/requestOrder', effect: 'read'};
const detailsSpec = {contractId: 'admin.activity.registrations.order.details.v1', method: 'get',
  endpoint: '/signUp/requestUserDetail', effect: 'read'};
const feesSpec = {contractId: 'admin.activity.fees.stats.inspect.v1', method: 'get',
  endpoint: '/activity_user/statActivityFeeCount', effect: 'read'};
const feeItemsSpec = {contractId: 'admin.activity.fees.items.list.v1', method: 'get',
  endpoint: '/signUp/feeList', effect: 'read'};
const ajv = new Ajv({strict: true, ownProperties: true});
const orderInput = ajv.compile(require('../../plugins/activity/module/schemas/payment.order.input.json'));
const feesInput = ajv.compile(require('../../plugins/activity/module/schemas/payment.fees.input.json'));

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sameId(value, expected) {
  return value != null && id(value) === expected;
}

function validateOptionalScope(row, expected, message) {
  if (Object.entries(expected).some(([key, value]) => row[key] != null && !sameId(row[key], value))) {
    throw failure('SCOPE_MISMATCH', message, true);
  }
}

function validateParticipants(details, scope, registrationId) {
  const rows = Array.isArray(details) ? details : details?.list;
  if (!Array.isArray(rows)) throw failure('RESPONSE_INVALID', '订单报名明细缺少列表', true);
  const seen = new Set();
  for (const row of rows) {
    if (!record(row) || !sameId(row.shId, scope.shId) || !sameId(row.suId, scope.suId) ||
        !sameId(row.requestId, scope.requestId)) {
      throw failure('SCOPE_MISMATCH', '订单内报名的协会、报名配置或报名申请 ID 不匹配', true);
    }
    validateOptionalScope(row, {activityId: scope.activityId}, '订单内报名的活动不匹配');
    const rowId = id(row.id, '订单内报名行 ID');
    if (rowId === '0' || seen.has(rowId)) throw failure('RESPONSE_INVALID', '订单明细报名行 ID 无效或重复', true);
    seen.add(rowId);
  }
  if (!seen.has(registrationId)) throw failure('SCOPE_MISMATCH', '订单明细未包含指定报名行', true);
  return rows.length;
}

function decimal(value) {
  return typeof value === 'number' ? Number.isFinite(value) : typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value);
}

function count(value) {
  return typeof value === 'number' ? Number.isSafeInteger(value) && value >= 0 : typeof value === 'string' && /^\d+$/.test(value);
}

function orderData(data, scope) {
  if (data == null) return null;
  if (!record(data)) throw failure('RESPONSE_INVALID', '报名订单摘要不是对象', true);
  validateOptionalScope(data, scope, '报名订单摘要的归属不匹配');
  if (Object.keys(data).length === 0) return null;
  const amounts = ['totalFee', 'orderFee', 'refundFee'].filter(key => Object.hasOwn(data, key));
  if (!amounts.length || amounts.some(key => data[key] != null && !decimal(data[key]))) {
    throw failure('RESPONSE_INVALID', '报名订单费用字段无效', true);
  }
  return data;
}

function report(out, capabilityId, client, inputSha256, summary, result) {
  writeNew(out, {schemaVersion: 1, capabilityId, status: 'complete', identity: client.identity,
    inputSha256, summary, result: redact(result, client.session)});
  return {status: 'complete', out, ...summary};
}

async function order(input, outFile, {inputSha256, ...deps} = {}) {
  if (!orderInput(input)) throw failure('INVALID_INPUT', '报名订单查询输入不符合约定', false);
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const {activityId, registrationId, registrationStatus = 1} = input.args;
  const shId = client.identity.shId;
  const {id: signUpId} = await readRegistrationConfig(client, activityId);
  // The server includes successful on-site registrations (6) in the success filter (1).
  const responseStatuses = registrationStatus === 1 ? [1, 6] : [0];
  const selected = await findRegistrations(client, {activityId, registrationStatus}, [registrationId], {responseStatuses});
  const row = requireRegistration(selected, registrationId);
  if (!sameId(row.suId, signUpId)) throw failure('SCOPE_MISMATCH', '报名行与活动报名配置不匹配', true);
  const requestId = row.requestId == null || row.requestId === '' ? '0' : id(row.requestId, '报名申请 ID');
  const summary = {activityId, registrationId, signUpId};
  if (requestId === '0') {
    return report(out, orderCapability, client, inputSha256,
      {...summary, requestId: null, participantCount: 0, orderAvailable: false}, {order: null, details: []});
  }
  const scope = {shId, suId: signUpId, activityId, requestId};
  const details = await client.request(detailsSpec, {shId, requestId});
  const participantCount = validateParticipants(details, scope, registrationId);
  const payment = orderData(await client.request(orderSpec, {shId, requestId}), scope);
  return report(out, orderCapability, client, inputSha256,
    {...summary, requestId, participantCount, orderAvailable: payment !== null}, {order: payment, details});
}

async function fees(input, outFile, {inputSha256, ...deps} = {}) {
  if (!feesInput(input)) throw failure('INVALID_INPUT', '活动收费统计输入不符合约定', false);
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const {activityId} = input.args;
  const shId = client.identity.shId;
  await readActivity(client, activityId);
  const data = (await client.request(feesSpec, {shId, activityId})) ?? [];
  if (!Array.isArray(data)) throw failure('RESPONSE_INVALID', '活动收费统计不是数组', true);
  for (const row of data) {
    if (!record(row) || typeof row.jobName !== 'string' || !count(row.peopleNum) || !decimal(row.totalMoney)) {
      throw failure('RESPONSE_INVALID', '活动收费统计的分类、人数或金额不符', true);
    }
    validateOptionalScope(row, {shId, activityId}, '收费统计的活动或协会不匹配');
  }
  return report(out, feesCapability, client, inputSha256, {activityId, categoryCount: data.length}, data);
}

async function feeItems(input, outFile, {inputSha256, ...deps} = {}) {
  if (!feesInput(input)) throw failure('INVALID_INPUT', '活动报名收费项目输入不符合约定', false);
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const {activityId} = input.args;
  const {shId} = client.identity;
  const {id: signUpId} = await readRegistrationConfig(client, activityId);
  const items = (await client.request(feeItemsSpec, {shId, suId: signUpId})) ?? [];
  if (!Array.isArray(items)) throw failure('RESPONSE_INVALID', '活动报名收费项目列表不是数组', true);
  const seen = new Set();
  for (const item of items) {
    if (!record(item) || !sameId(item.shId, shId) || !sameId(item.suId, signUpId)) {
      throw failure('SCOPE_MISMATCH', '收费项目的协会或报名配置不匹配', true);
    }
    validateOptionalScope(item, {activityId}, '收费项目的活动不匹配');
    const itemId = id(item.id, '收费项目 ID');
    if (itemId === '0' || seen.has(itemId)) throw failure('RESPONSE_INVALID', '收费项目 ID 无效或重复', true);
    seen.add(itemId);
    const prices = [item.memberFee, item.noMemberFee, item.groupFee];
    if (prices.some(price => price != null && price !== '' && !decimal(price))) {
      throw failure('RESPONSE_INVALID', '活动报名收费项目的价格格式无效', true);
    }
  }
  return report(out, feeItemsCapability, client, inputSha256, {activityId, signUpId, itemCount: items.length}, items);
}

module.exports = {order, fees, 'fee-items': feeItems};

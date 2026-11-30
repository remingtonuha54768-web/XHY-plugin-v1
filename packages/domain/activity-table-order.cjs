'use strict';

const Ajv = require('ajv/dist/2020').default;
const {hash} = require('../core/values.cjs');
const {failure} = require('../core/transport/read.cjs');
const {openAdmin, newReportPath, lockTarget, loadReceipt, receipt, commit} = require('./admin-transaction.cjs');
const {readAllResourceTables} = require('./activity-registration-inspect.cjs');
const {sameOrder, orderAfterMove, matchesTableOrder} = require('../../plugins/activity/module/handlers/activity-registration-inspect/table-order.cjs');

const capabilityId = 'activity.resources.table.order.update';
const save = {contractId: 'admin.activity.resources.table.order.update.v1', method: 'form',
  endpoint: '/banquet/table/move', effect: 'write'};
const validate = new Ajv({strict: true, ownProperties: true})
  .compile(require('../../plugins/activity/module/schemas/registration.table-order-update.input.json'));

async function readState(client, scope) {
  const {list, seatNum, customerNum} = await readAllResourceTables(client, scope);
  const sortOrders = list.map(({sortOrder}) => {
    const value = typeof sortOrder === 'string' && /^[0-9]+$/.test(sortOrder) ? Number(sortOrder) : sortOrder;
    if (!Number.isSafeInteger(value) || value < 1) throw failure('RESPONSE_INVALID', '资源桌席组号无效', true);
    return value;
  });
  if (sortOrders.some((value, index) => index > 0 && value <= sortOrders[index - 1])) {
    throw failure('RESPONSE_INVALID', '资源桌席组号未按唯一顺序返回', true);
  }
  const tables = list.map(({sortOrder, updateTime, ...fields}) => fields).sort((left, right) => left.id.localeCompare(right.id));
  return {tableIds: list.map(row => row.id), sortOrders, seatNum, customerNum, tablesSha256: hash(tables)};
}

async function observe(client, plan) {
  const after = await readState(client, plan);
  return {verified: matchesTableOrder(plan, after), after};
}

async function updateTableOrder(input, outFile, {submit = false, inputSha256, ...deps} = {}) {
  if (!validate(input)) throw failure('INVALID_INPUT', '桌席组顺序修改输入无效', false);
  const {activityId, resourceId, tableId, expectedTableIds, position} = input.args;
  const scope = {activityId, resourceId, tableId};
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const release = submit ? lockTarget('activity.resources.table.capacity.update', client.identity, resourceId, deps) : () => {};
  try {
    const before = await readState(client, scope);
    const previousPosition = before.tableIds.indexOf(tableId) + 1;
    const tableCount = before.tableIds.length;
    if (!previousPosition) throw failure('SCOPE_MISMATCH', '指定资源中找不到该桌席', false);
    if (!sameOrder(before.tableIds, expectedTableIds)) {
      throw failure('READBACK_MISMATCH', '当前桌席组顺序与输入的预期顺序不符', false);
    }
    if (position > tableCount) throw failure('INVALID_INPUT', '目标位置超出资源桌席范围', false);
    if (position === previousPosition) throw failure('INVALID_INPUT', '桌席已在目标位置', false);
    const expectedAfterTableIds = orderAfterMove(before.tableIds, tableId, position);
    const plan = {...scope, before, position, expectedAfterTableIds};
    const payload = {shId: client.identity.shId, resourceId, groupId: tableId, sortOrder: position};
    const report = await commit(out, receipt(capabilityId, client.identity, plan, inputSha256), submit,
      () => client.request(save, payload), () => observe(client, plan));
    return {status: report.status, out, ...scope, previousPosition, position, tableCount};
  } finally {
    release();
  }
}

async function verifyTableOrder(reportFile, deps) {
  const {identity, plan} = loadReceipt(reportFile, capabilityId);
  const {activityId, resourceId, tableId} = plan;
  const client = openAdmin({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId}}, deps);
  const {verified, after} = await observe(client, plan);
  return {activityId, resourceId, tableId, position: after.tableIds.indexOf(tableId) + 1 || null,
    tableCount: after.tableIds.length, verified};
}

module.exports = {updateTableOrder, verifyTableOrder};

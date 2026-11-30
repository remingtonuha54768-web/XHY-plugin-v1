'use strict';

const Ajv = require('ajv/dist/2020').default;
const {hash} = require('../core/values.cjs');
const {failure} = require('../core/transport/read.cjs');
const {openAdmin, newReportPath, lockTarget, loadReceipt, receipt, commit} = require('./admin-transaction.cjs');
const {readResourceTable} = require('./activity-registration-inspect.cjs');
const {matchesCapacity, matchesName} = require('../../plugins/activity/module/handlers/activity-registration-inspect/table-update.cjs');

const save = {contractId: 'admin.activity.resources.table.update.v1', method: 'json',
  endpoint: '/banquet/updateTable', effect: 'write'};
const ajv = new Ajv({strict: true, ownProperties: true});
const capacity = {capabilityId: 'activity.resources.table.capacity.update', label: '桌席容量', field: 'seatNum',
  expectedArg: 'expectedSeatNum', targetKey: 'expectedAfterSeatNum', matches: matchesCapacity,
  validate: ajv.compile(require('../../plugins/activity/module/schemas/registration.table-capacity-update.input.json'))};
const name = {capabilityId: 'activity.resources.table.name.update', label: '桌席名称', field: 'tableName',
  expectedArg: 'expectedTableName', targetKey: 'expectedAfterTableName', matches: matchesName,
  validate: ajv.compile(require('../../plugins/activity/module/schemas/registration.table-name-update.input.json'))};

async function readState(client, scope, field) {
  const {table, seatNum, summary} = await readResourceTable(client, scope);
  const otherFields = {...table};
  delete otherFields[field];
  delete otherFields.updateTime;
  const state = {seatNum, resourceSeatNum: summary.seatNum, customerNum: summary.customerNum,
    tableCount: summary.total, memberCount: (table.users ?? []).length, tableSha256: hash(otherFields)};
  if (field === 'tableName') {
    const tableName = table.tableName ?? '';
    if (typeof tableName !== 'string') throw failure('RESPONSE_INVALID', '桌席名称响应无效', true);
    state.tableName = tableName;
  }
  return {table, state};
}

async function observe(client, plan, edit) {
  const {state: after} = await readState(client, plan, edit.field);
  return {verified: edit.matches(plan, after), after};
}

async function update(edit, input, outFile, {submit = false, inputSha256, ...deps} = {}) {
  const {capabilityId, label, field, expectedArg, targetKey, validate} = edit;
  if (!validate(input)) throw failure('INVALID_INPUT', label + '修改输入无效', false);
  const {activityId, resourceId, tableId} = input.args;
  const value = input.args[field];
  const scope = {activityId, resourceId, tableId};
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  // Both edits send the full table row and share the existing resource lock.
  const release = submit ? lockTarget(capacity.capabilityId, client.identity, resourceId, deps) : () => {};
  try {
    const {table, state: before} = await readState(client, scope, field);
    const previous = before[field];
    if (previous !== input.args[expectedArg]) {
      throw failure('READBACK_MISMATCH', '当前' + label + '与输入的预期原值不符', false);
    }
    if (previous === value) throw failure('INVALID_INPUT', label + '已符合目标值', false);
    const plan = {...scope, before, [targetKey]: value};
    const payload = {...table, shId: client.identity.shId, activityId, resourceId, id: tableId, [field]: value};
    const report = await commit(out, receipt(capabilityId, client.identity, plan, inputSha256), submit,
      () => client.request(save, payload), () => observe(client, plan, edit));
    const values = field === 'tableName'
      ? {previouslyNamed: previous !== '', named: value !== '', seatNum: before.seatNum}
      : {previousSeatNum: previous, seatNum: value};
    return {status: report.status, out, ...scope, ...values, memberCount: before.memberCount};
  } finally {
    release();
  }
}

async function verify(edit, reportFile, deps) {
  const {identity, plan} = loadReceipt(reportFile, edit.capabilityId);
  const {activityId, resourceId, tableId} = plan;
  const client = openAdmin({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId}}, deps);
  const {verified, after} = await observe(client, plan, edit);
  return {activityId, resourceId, tableId, seatNum: after.seatNum, resourceSeatNum: after.resourceSeatNum,
    memberCount: after.memberCount, ...(edit.field === 'tableName' ? {named: after.tableName !== ''} : {}), verified};
}

module.exports = {
  updateCapacity: (input, out, options) => update(capacity, input, out, options),
  verifyCapacity: (report, deps) => verify(capacity, report, deps),
  updateName: (input, out, options) => update(name, input, out, options),
  verifyName: (report, deps) => verify(name, report, deps)
};

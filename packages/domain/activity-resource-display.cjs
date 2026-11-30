'use strict';

const Ajv = require('ajv/dist/2020').default;
const {hash} = require('../core/values.cjs');
const {failure} = require('../core/transport/read.cjs');
const {openAdmin, newReportPath, lockTarget, loadReceipt, receipt, commit} = require('./admin-transaction.cjs');
const {readActivity} = require('./activity-registrations.cjs');
const {fetchResourceDetail} = require('./activity-registration-inspect.cjs');
const {display, groupVisibility} = require('../../plugins/activity/module/handlers/activity-registration-inspect/resource-display.cjs');

const ajv = new Ajv({strict: true, ownProperties: true});
const displayWrite = {
  ...display, label: '资源展示设置', capabilityId: 'activity.resources.display.update',
  contractId: 'admin.activity.resources.display.update.v1', encode: Number,
  validate: ajv.compile(require('../../plugins/activity/module/schemas/registration.resource-display-update.input.json'))
};
const groupVisibilityWrite = {
  ...groupVisibility, label: '资源分组可见设置', capabilityId: 'activity.resources.group-visibility.update',
  contractId: 'admin.activity.resources.group-visibility.update.v1', encode: value => value,
  validate: ajv.compile(require('../../plugins/activity/module/schemas/registration.resource-group-visibility-update.input.json'))
};

function readFlag(value, fallback, field) {
  if (value == null) return fallback;
  if ([true, 1, '1'].includes(value)) return true;
  if ([false, 0, '0'].includes(value)) return false;
  throw failure('RESPONSE_INVALID', '资源展示设置 ' + field + ' 响应无效', true);
}

async function readState(client, scope, operation) {
  await readActivity(client, scope.activityId);
  const {data} = await fetchResourceDetail(client, scope);
  const {updateTime, ...resource} = data.resource;
  const settings = {};
  for (const [field, fallback] of Object.entries(operation.defaults)) {
    settings[field] = readFlag(resource[field], fallback, field);
    delete resource[field];
  }
  return {settings, resourceSha256: hash({...data, resource})};
}

async function observe(client, plan, operation) {
  const after = await readState(client, plan, operation);
  return {verified: operation.matches(plan, after), after};
}

async function update(operation, input, outFile, {submit = false, inputSha256, ...deps} = {}) {
  const {capabilityId, contractId, label, validate} = operation;
  if (!validate(input)) throw failure('INVALID_INPUT', label + '输入无效', false);
  const {activityId, resourceId, setting, expectedValue, value} = input.args;
  const scope = {activityId, resourceId};
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  // Share the existing lock with unallocated-seat writes to the same resource.
  const release = submit ? lockTarget('activity.resources.unallocated-seat.update', client.identity, resourceId, deps) : () => {};
  try {
    const before = await readState(client, scope, operation);
    const previousValue = before.settings[setting];
    if (previousValue !== expectedValue) throw failure('READBACK_MISMATCH', '当前资源设置与输入的预期原值不符', false);
    if (previousValue === value) throw failure('INVALID_INPUT', '资源设置已符合目标值', false);
    const changes = operation.changes(setting, value);
    const expectedAfter = {...before.settings, ...changes};
    const plan = {...scope, setting, before, expectedAfter};
    const save = {contractId, method: 'form', endpoint: '/banquet/updateResource', effect: 'write'};
    const payload = {shId: client.identity.shId, id: resourceId, ...changes, [setting]: operation.encode(value)};
    const report = await commit(out, receipt(capabilityId, client.identity, plan, inputSha256), submit,
      () => client.request(save, payload), () => observe(client, plan, operation));
    return {status: report.status, out, ...scope, setting, previousValue, settings: expectedAfter};
  } finally {
    release();
  }
}

async function verify(operation, reportFile, deps) {
  const {identity, plan} = loadReceipt(reportFile, operation.capabilityId);
  const {activityId, resourceId, setting} = plan;
  const client = openAdmin({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId}}, deps);
  const {verified, after} = await observe(client, plan, operation);
  return {activityId, resourceId, setting, settings: after.settings, verified};
}

module.exports = {
  updateResourceDisplay: (input, outFile, deps) => update(displayWrite, input, outFile, deps),
  verifyResourceDisplay: (reportFile, deps) => verify(displayWrite, reportFile, deps),
  updateGroupVisibility: (input, outFile, deps) => update(groupVisibilityWrite, input, outFile, deps),
  verifyGroupVisibility: (reportFile, deps) => verify(groupVisibilityWrite, reportFile, deps)
};

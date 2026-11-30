'use strict';

const Ajv = require('ajv/dist/2020').default;
const {failure} = require('../core/transport/read.cjs');
const {openAdmin, newReportPath, lockTarget, loadReceipt, receipt, commit} = require('./admin-transaction.cjs');
const {readResourceEditState, resourceEditPayload} = require('./activity-resource-edit.cjs');
const {matchesResourceName, resourceReferences} = require('../../plugins/activity/module/handlers/activity-registration-inspect/resource-name.cjs');

const capabilityId = 'activity.resources.name.update';
const save = {contractId: 'admin.activity.resources.name.update.v1', method: 'form',
  endpoint: '/banquet/updateResource', effect: 'write'};
const validate = new Ajv({strict: true, ownProperties: true})
  .compile(require('../../plugins/activity/module/schemas/registration.resource-name-update.input.json'));

async function observe(client, plan) {
  const after = await readResourceEditState(client, plan);
  return {verified: matchesResourceName(plan, after), after};
}

async function updateResourceName(input, outFile, {submit = false, inputSha256, ...deps} = {}) {
  if (!validate(input)) throw failure('INVALID_INPUT', '资源名称更新输入无效', false);
  const {activityId, resourceId, expectedResourceName, resourceName} = input.args;
  const scope = {activityId, resourceId};
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const release = submit ? lockTarget('activity.resources.unallocated-seat.update', client.identity, resourceId, deps) : () => {};
  try {
    const before = await readResourceEditState(client, scope);
    if (before.resourceName !== expectedResourceName) {
      throw failure('READBACK_MISMATCH', '当前资源名称与输入的预期原值不符', false);
    }
    if (before.resourceName === resourceName) throw failure('INVALID_INPUT', '资源名称已符合目标值', false);
    const plan = {...scope, before, expectedAfterResourceName: resourceName};
    const payload = resourceEditPayload(client.identity.shId, scope, {...before, resourceName});
    const report = await commit(out, receipt(capabilityId, client.identity, plan, inputSha256), submit,
      () => client.request(save, payload), () => observe(client, plan));
    return {status: report.status, out, ...scope, ...resourceReferences(before)};
  } finally {
    release();
  }
}

async function verifyResourceName(reportFile, deps) {
  const {identity, plan} = loadReceipt(reportFile, capabilityId);
  const {activityId, resourceId} = plan;
  const client = openAdmin({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId}}, deps);
  const {verified, after} = await observe(client, plan);
  return {activityId, resourceId, ...resourceReferences(after), verified};
}

module.exports = {updateResourceName, verifyResourceName};

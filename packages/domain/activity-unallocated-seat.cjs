'use strict';

const Ajv = require('ajv/dist/2020').default;
const {hash} = require('../core/values.cjs');
const {failure} = require('../core/transport/read.cjs');
const {openAdmin, newReportPath, lockTarget, loadReceipt, receipt, commit} = require('./admin-transaction.cjs');
const {readResourceDetail} = require('./activity-registration-inspect.cjs');
const {matchesUnallocatedSeat} = require('../../plugins/activity/module/handlers/activity-registration-inspect/unallocated-seat.cjs');

const capabilityId = 'activity.resources.unallocated-seat.update';
const save = {contractId: 'admin.activity.resources.unallocated-seat.update.v1', method: 'form',
  endpoint: '/banquet/updateUnallocatedSeat', effect: 'write'};
const validate = new Ajv({strict: true, ownProperties: true})
  .compile(require('../../plugins/activity/module/schemas/registration.unallocated-seat-update.input.json'));

async function readState(client, scope) {
  const {data} = await readResourceDetail(client, scope);
  const {unallocatedSeat: stored, updateTime, ...otherFields} = data.resource;
  const unallocatedSeat = stored ?? '';
  if (typeof unallocatedSeat !== 'string') throw failure('RESPONSE_INVALID', '未分配提示响应无效', true);
  return {unallocatedSeat, resourceSha256: hash({...data, resource: otherFields})};
}

async function observe(client, plan) {
  const after = await readState(client, plan);
  return {verified: matchesUnallocatedSeat(plan, after), after};
}

async function updateUnallocatedSeat(input, outFile, {submit = false, inputSha256, ...deps} = {}) {
  if (!validate(input)) throw failure('INVALID_INPUT', '未分配提示修改输入无效', false);
  const {activityId, resourceId, expectedUnallocatedSeat, unallocatedSeat} = input.args;
  const scope = {activityId, resourceId};
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const release = submit ? lockTarget(capabilityId, client.identity, resourceId, deps) : () => {};
  try {
    const before = await readState(client, scope);
    if (before.unallocatedSeat !== expectedUnallocatedSeat) {
      throw failure('READBACK_MISMATCH', '当前未分配提示与输入的预期原值不符', false);
    }
    if (before.unallocatedSeat === unallocatedSeat) throw failure('INVALID_INPUT', '未分配提示已符合目标值', false);
    const plan = {...scope, before, expectedAfterUnallocatedSeat: unallocatedSeat};
    const report = await commit(out, receipt(capabilityId, client.identity, plan, inputSha256), submit,
      () => client.request(save, {shId: client.identity.shId, resourceId, unallocatedSeat}), () => observe(client, plan));
    return {status: report.status, out, ...scope, previouslyConfigured: before.unallocatedSeat !== '', configured: unallocatedSeat !== ''};
  } finally {
    release();
  }
}

async function verifyUnallocatedSeat(reportFile, deps) {
  const {identity, plan} = loadReceipt(reportFile, capabilityId);
  const {activityId, resourceId} = plan;
  const client = openAdmin({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId}}, deps);
  const {verified, after} = await observe(client, plan);
  return {activityId, resourceId, configured: after.unallocatedSeat !== '', verified};
}

module.exports = {updateUnallocatedSeat, verifyUnallocatedSeat};

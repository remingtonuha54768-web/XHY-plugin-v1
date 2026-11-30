'use strict';

const Ajv = require('ajv/dist/2020').default;
const {id, hash} = require('../core/values.cjs');
const {failure} = require('../core/transport/read.cjs');
const {openAdmin, newReportPath, loadReceipt, receipt, commit} = require('./admin-transaction.cjs');
const {readActivity, findRegistrations, requireRegistration, lockRegistrations} = require('./activity-registrations.cjs');

const capabilityId = 'activity.registrations.reminder.update';
const write = {contractId: 'admin.activity.registrations.reminder.update.v1', method: 'form',
  endpoint: '/activity_user/updateReminder', effect: 'write'};
const validate = new Ajv({strict: true, ownProperties: true}).compile(require('../../plugins/activity/module/schemas/registrations.reminder.update.input.json'));

function referenceIds(value, label) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw failure('RESPONSE_INVALID', label + '不是数组', true);
  return value.map(value => id(value, label)).sort();
}

function snapshot(row) {
  if (typeof row.reminder !== 'string') throw failure('RESPONSE_INVALID', '报名缺少可核验的温馨提示字段', true);
  const preserved = {
    registrationStatus: String(row.registrationStatus),
    checkStatus: row.checkStatus ?? null,
    checkTime: row.checkTime ?? null,
    adminNote: row.adminNote ?? null,
    agendaIds: referenceIds(row.agendaIds, '报名环节 ID'),
    tagIds: referenceIds(row.tagIds, '活动标签 ID'),
    suId: row.suId == null ? null : id(row.suId, '报名配置 ID')
  };
  return {reminder: row.reminder, preservedSha256: hash(preserved)};
}

async function observe(client, plan) {
  const registrationIds = plan.targets.map(target => target.registrationId);
  const rows = await findRegistrations(client, plan, registrationIds);
  const registrations = plan.targets.map(target => {
    const {registrationId, before} = target;
    const row = rows.get(registrationId);
    if (!row) return {registrationId, found: false, reminder: null, reminderMatched: false, preservedMatched: false, verified: false};
    const actual = snapshot(row);
    const reminderMatched = actual.reminder === plan.reminder;
    const preservedMatched = actual.preservedSha256 === before.preservedSha256;
    return {registrationId, found: true, reminder: actual.reminder, reminderMatched, preservedMatched,
      verified: reminderMatched && preservedMatched};
  });
  return {verified: registrations.every(row => row.verified), after: {registrations}};
}

async function run(input, outFile, {submit = false, inputSha256, ...deps} = {}) {
  if (!validate(input)) throw failure('INVALID_INPUT', '活动报名温馨提示输入不符合约定', false);
  const {activityId, registrationStatus = 1, targets, reminder} = input.args;
  const registrationIds = targets.map(target => target.registrationId);
  if (new Set(registrationIds).size !== registrationIds.length) {
    throw failure('INVALID_INPUT', '报名记录 ID 不能重复', false);
  }
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const release = submit ? lockRegistrations(client.identity, registrationIds, deps) : () => {};
  try {
    await readActivity(client, activityId);
    const scope = {activityId, registrationStatus};
    const rows = await findRegistrations(client, scope, registrationIds);
    const original = targets.map(({registrationId, expectedReminder}) => {
      const before = snapshot(requireRegistration(rows, registrationId));
      if (before.reminder !== expectedReminder) {
        throw failure('READBACK_MISMATCH', '报名温馨提示与预期原值不符：' + registrationId, false);
      }
      return {registrationId, before};
    });
    const writeIds = original.filter(target => target.before.reminder !== reminder).map(target => target.registrationId);
    if (!writeIds.length) throw failure('INVALID_INPUT', '所有目标报名的提示已符合目标值', false);
    const plan = {...scope, targets: original, reminder, writeIds};
    const report = receipt(capabilityId, client.identity, plan, inputSha256);
    return await commit(out, report, submit,
      () => client.request(write, {shId: client.identity.shId, id: writeIds.join(','), reminder}),
      () => observe(client, plan));
  } finally { release(); }
}

async function verify(reportFile, deps) {
  const {identity, plan} = loadReceipt(reportFile, capabilityId);
  const client = openAdmin({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId}}, deps);
  await readActivity(client, plan.activityId);
  const result = await observe(client, plan);
  const registrations = result.after.registrations.map(({registrationId, found, reminderMatched, preservedMatched, verified}) => (
    {registrationId, found, reminderMatched, preservedMatched, verified}
  ));
  return {activityId: plan.activityId, verified: result.verified, registrations};
}

module.exports = {run, verify};

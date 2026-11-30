'use strict';
const Ajv = require('ajv/dist/2020').default;
const {failure} = require('../core/transport/read.cjs');
const {openAdmin, newReportPath, loadReceipt, receipt, commit} = require('./admin-transaction.cjs');
const {findRegistrations, requireRegistration, lockRegistrations} = require('./activity-registrations.cjs');

const capabilityId = 'activity.checkin.batch.update';
const batch = {contractId: 'admin.activity.checkin.batch.update.v1', method: 'form',
  endpoint: '/activity_user/batchUpdateCheckStatus', effect: 'write'};
const validate = new Ajv({strict: true, ownProperties: true}).compile(require('../../plugins/activity/module/schemas/checkin.batch-checkin.input.json'));

function snapshot(row, registrationId) {
  if (![0, 1, 2, '0', '1', '2'].includes(row.checkStatus) ||
      (row.adminNote !== null && typeof row.adminNote !== 'string')) {
    throw failure('RESPONSE_INVALID', '签到状态或管理员备注结构无效：' + registrationId, true);
  }
  return {registrationId, checkStatus: Number(row.checkStatus), adminNote: row.adminNote, checkTime: row.checkTime ?? null};
}

async function observe(client, plan) {
  const rows = await findRegistrations(client, plan, plan.registrationIds);
  const registrations = plan.before.map(original => {
    const row = rows.get(original.registrationId);
    if (!row) return {registrationId: original.registrationId, found: false, verified: false};
    const state = snapshot(row, original.registrationId);
    const noteMatched = state.adminNote === original.adminNote;
    return {...state, found: true, noteMatched, verified: state.checkStatus === 1 && noteMatched};
  });
  return {verified: registrations.every(row => row.verified), after: {registrations}};
}

async function run(input, outFile, {submit = false, inputSha256, ...deps} = {}) {
  if (!validate(input)) throw Error('批量签到输入不符合约定');
  const plan = {...input.args, registrationStatus: 1};
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const release = submit ? lockRegistrations(client.identity, plan.registrationIds, deps) : () => {};
  try {
    const rows = await findRegistrations(client, plan, plan.registrationIds);
    plan.before = plan.registrationIds.map(registrationId => snapshot(requireRegistration(rows, registrationId), registrationId));
    if (plan.before.some(row => row.checkStatus !== 0)) {
      throw failure('READBACK_MISMATCH', '批量代签到要求所有目标当前均未签到', false);
    }
    const report = receipt(capabilityId, client.identity, plan, inputSha256);
    return await commit(out, report, submit,
      () => client.request(batch, {shId: client.identity.shId, ids: plan.registrationIds.join(',')}),
      () => observe(client, plan));
  } finally { release(); }
}

async function verify(reportFile, deps) {
  const {identity, plan} = loadReceipt(reportFile, capabilityId);
  const client = openAdmin({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId}}, deps);
  const {verified, after} = await observe(client, plan);
  return {activityId: plan.activityId, verified, registrations: after.registrations.map(({adminNote, ...row}) => row)};
}

module.exports = {run, verify};

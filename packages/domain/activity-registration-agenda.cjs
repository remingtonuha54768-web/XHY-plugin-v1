'use strict';
const Ajv = require('ajv/dist/2020').default;
const {id, hash} = require('../core/values.cjs');
const {failure} = require('../core/transport/read.cjs');
const {openAdmin, newReportPath, loadReceipt, receipt, commit} = require('./admin-transaction.cjs');
const {findRegistrations, requireRegistration, lockRegistrations} = require('./activity-registrations.cjs');
const {readAgendas} = require('./activity-registration-inspect.cjs');

const capabilityId = 'activity.registrations.agendas.update';
const update = {contractId: 'admin.activity.registrations.agendas.update.v1', method: 'form',
  endpoint: '/activity_user/addToAgenda', effect: 'write'};
const validate = new Ajv({strict: true, ownProperties: true}).compile(require('../../plugins/activity/module/schemas/registrations.agendas.update.input.json'));

function sameSelection(a, b) {
  const expected = new Set(b);
  return a.length === b.length && a.every(value => expected.has(value));
}

async function registration(client, plan) {
  const rows = await findRegistrations(client, plan, [plan.registrationId]);
  const row = requireRegistration(rows, plan.registrationId);
  const assigned = row.agendaIds ?? [];
  if (!Array.isArray(assigned)) throw failure('RESPONSE_INVALID', '报名的环节清单结构无效', true);
  const agendaIds = assigned.map(value => id(value, '已分配环节 ID'));
  if (agendaIds.includes('0') || new Set(agendaIds).size !== agendaIds.length) {
    throw failure('RESPONSE_INVALID', '报名环节清单含无效或重复 ID', true);
  }
  return {agendaIds, checkStatus: row.checkStatus ?? null, registrationStatus: plan.registrationStatus,
    adminNote: row.adminNote ?? null, tagIds: row.tagIds ?? null};
}

async function observe(client, plan) {
  const after = await registration(client, plan);
  const otherFieldsMatched = ['checkStatus', 'registrationStatus', 'adminNote', 'tagIds']
    .every(field => hash(after[field]) === hash(plan.before[field]));
  return {verified: sameSelection(after.agendaIds, plan.agendaIds) && otherFieldsMatched, after: {...after, otherFieldsMatched}};
}

async function run(input, outFile, {submit = false, inputSha256, ...deps} = {}) {
  if (!validate(input)) throw failure('INVALID_INPUT', '报名环节分配输入不符合约定', false);
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const plan = {registrationStatus: 1, ...input.args};
  const release = submit ? lockRegistrations(client.identity, [plan.registrationId], deps) : () => {};
  try {
    plan.before = await registration(client, plan);
    if (!sameSelection(plan.before.agendaIds, plan.expectedAgendaIds)) {
      throw failure('READBACK_MISMATCH', '报名当前环节与输入的预期原值不符', false);
    }
    if (sameSelection(plan.before.agendaIds, plan.agendaIds)) throw failure('INVALID_INPUT', '目标环节已是当前集合', false);
    const available = await readAgendas(client, plan.activityId);
    const allowed = new Set([...available.map(row => row.id), ...plan.before.agendaIds]);
    if (plan.agendaIds.some(value => !allowed.has(value))) {
      throw failure('SCOPE_MISMATCH', '存在无法核对为此活动可选环节或报名已有环节的 ID', false);
    }
    const report = receipt(capabilityId, client.identity, plan, inputSha256);
    return await commit(out, report, submit,
      () => client.request(update, {shId: client.identity.shId, activityId: plan.activityId,
        actUserId: plan.registrationId, agendaId: plan.agendaIds.join(',')}),
      () => observe(client, plan));
  } finally { release(); }
}

async function verify(reportFile, deps) {
  const {identity, plan} = loadReceipt(reportFile, capabilityId);
  const client = openAdmin({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId}}, deps);
  const {verified, after} = await observe(client, plan);
  return {activityId: plan.activityId, registrationId: plan.registrationId, agendaIds: after.agendaIds,
    otherFieldsMatched: after.otherFieldsMatched, verified};
}

module.exports = {run, verify};

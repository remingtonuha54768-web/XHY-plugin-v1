'use strict';
const Ajv = require('ajv/dist/2020').default;
const {failure} = require('../core/transport/read.cjs');
const {openAdmin, newReportPath, loadReceipt, receipt, commit} = require('./admin-transaction.cjs');
const {findRegistrations, lockRegistrations} = require('./activity-registrations.cjs');

const singleId = 'activity.registrations.note.update';
const batchId = 'activity.registrations.note.batch.update';
const single = {contractId: 'admin.activity.registrations.note.update.v1', method: 'form', endpoint: '/activity_user/updateNote', effect: 'write'};
const batch = {contractId: 'admin.activity.registrations.note.batch.update.v1', method: 'form', endpoint: '/activity_user/batchUpdateNote', effect: 'write'};
const ajv = new Ajv({strict: true, ownProperties: true});
const validateSingle = ajv.compile(require('../../plugins/activity/module/schemas/registration.note.update.input.json'));
const validateBatch = ajv.compile(require('../../plugins/activity/module/schemas/registration.note.batch-update.input.json'));

async function findNotes(client, plan, registrationIds) {
  const rows = await findRegistrations(client, plan, registrationIds);
  return new Map([...rows].map(([registrationId, row]) => {
    if (typeof row.adminNote !== 'string') throw failure('SCOPE_MISMATCH', '报名备注结构不符', true);
    return [registrationId, row.adminNote];
  }));
}

function requireNote(notes, registrationId) {
  if (!notes.has(registrationId)) throw failure('SCOPE_MISMATCH', '指定活动和报名状态中找不到记录 ' + registrationId, true);
  return notes.get(registrationId);
}

async function inspect(client, capabilityId, plan) {
  if (capabilityId === singleId) {
    const adminNote = requireNote(await findNotes(client, plan, [plan.registrationId]), plan.registrationId);
    return {verified: adminNote === plan.note, after: {adminNote}};
  }
  const registrationIds = plan.targets.map(target => target.registrationId);
  const notes = await findNotes(client, plan, registrationIds);
  const registrations = registrationIds.map(registrationId => ({registrationId, adminNote: notes.get(registrationId) ?? null}));
  return {verified: registrations.every(row => row.adminNote === plan.note), after: {registrations}};
}

async function runNotes(input, outFile, isBatch, {submit = false, inputSha256, ...deps} = {}) {
  if (!(isBatch ? validateBatch : validateSingle)(input)) throw Error('活动报名备注输入不符合约定');
  const plan = {registrationStatus: 1, ...input.args};
  const targets = isBatch ? plan.targets : [plan];
  const registrationIds = targets.map(target => target.registrationId);
  if (new Set(registrationIds).size !== registrationIds.length) throw Error('报名记录 ID 不能重复');
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const release = submit ? lockRegistrations(client.identity, registrationIds, deps) : () => {};
  try {
    const original = await findNotes(client, plan, registrationIds);
    const writeIds = [];
    for (const target of targets) {
      const before = requireNote(original, target.registrationId);
      if (before !== target.expectedNote) throw failure('READBACK_MISMATCH', '当前备注与预期原值不同：' + target.registrationId, false);
      if (before !== plan.note) writeIds.push(target.registrationId);
    }
    if (!writeIds.length) throw failure('INVALID_INPUT', '目标备注已是当前值', false);
    const capabilityId = isBatch ? batchId : singleId;
    if (isBatch) plan.writeIds = writeIds;
    const report = receipt(capabilityId, client.identity, plan, inputSha256);
    const rows = isBatch ? {ids: writeIds.join(',')} : {id: plan.registrationId};
    return await commit(out, report, submit,
      () => client.request(isBatch ? batch : single, {shId: client.identity.shId, ...rows, note: plan.note}),
      () => inspect(client, capabilityId, plan));
  } finally { release(); }
}

const run = (input, out, deps) => runNotes(input, out, false, deps);
const runBatch = (input, out, deps) => runNotes(input, out, true, deps);

async function verify(reportFile, deps) {
  const {identity, capabilityId, plan} = loadReceipt(reportFile, [singleId, batchId]);
  const client = openAdmin({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId}}, deps);
  const observation = await inspect(client, capabilityId, plan);
  if (capabilityId === singleId) return {activityId: plan.activityId, registrationId: plan.registrationId, ...observation};
  return {activityId: plan.activityId, ...observation,
    registrations: observation.after.registrations.map(row => ({registrationId: row.registrationId,
      found: row.adminNote !== null, verified: row.adminNote === plan.note}))};
}

module.exports = {run, runBatch, verify};

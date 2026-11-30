'use strict';

const Ajv = require('ajv/dist/2020').default;
const {id} = require('../core/values.cjs');
const {failure} = require('../core/transport/read.cjs');
const {openAdmin, newReportPath, lockTarget, loadReceipt, receipt, commit} = require('./admin-transaction.cjs');
const {readAgendas} = require('./activity-registration-inspect.cjs');
const {readResourceEditState, resourceEditPayload} = require('./activity-resource-edit.cjs');
const {resourceReferences} = require('../../plugins/activity/module/handlers/activity-registration-inspect/resource-name.cjs');
const {sameAssociations, changedFields, matchesResourceAssociations} =
  require('../../plugins/activity/module/handlers/activity-registration-inspect/resource-associations.cjs');

const capabilityId = 'activity.resources.associations.update';
const save = {contractId: 'admin.activity.resources.associations.update.v1', method: 'form',
  endpoint: '/banquet/updateResource', effect: 'write'};
const articleDetail = {contractId: 'admin.article.detail.v1', method: 'get',
  endpoint: '/infoApp/article/{id}/detail', effect: 'read', pathParameter: 'id'};
const validate = new Ajv({strict: true, ownProperties: true})
  .compile(require('../../plugins/activity/module/schemas/registration.resource-associations-update.input.json'));

async function verifyTargets(client, activityId, before, {agendaId, resourceLink}) {
  if (agendaId !== null && agendaId !== before.agendaId) {
    const agendas = await readAgendas(client, activityId);
    if (!agendas.some(agenda => agenda.id === agendaId)) {
      throw failure('SCOPE_MISMATCH', '目标环节不在当前活动的可选环节中', false);
    }
  }
  if (resourceLink !== null && resourceLink !== before.resourceLink) {
    const {shId} = client.identity;
    const article = await client.request(articleDetail, {shId, id: resourceLink});
    if (article?.shId == null || article?.id == null || id(article.shId) !== shId || id(article.id) !== resourceLink) {
      throw failure('SCOPE_MISMATCH', '目标文章的协会或文章 ID 不匹配', true);
    }
  }
}

async function observe(client, plan) {
  const changingAgenda = plan.before.agendaId !== plan.expectedAfterAssociations.agendaId;
  const after = await readResourceEditState(client, plan, {changingAgenda});
  return {verified: matchesResourceAssociations(plan, after), after};
}

async function updateResourceAssociations(input, outFile, {submit = false, inputSha256, ...deps} = {}) {
  if (!validate(input)) throw failure('INVALID_INPUT', '资源关联更新输入无效', false);
  const {activityId, resourceId, expectedAssociations, changes} = input.args;
  const scope = {activityId, resourceId};
  const expectedAfterAssociations = {...expectedAssociations, ...changes};
  const changed = changedFields(expectedAssociations, expectedAfterAssociations);
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const release = submit ? lockTarget('activity.resources.unallocated-seat.update', client.identity, resourceId, deps) : () => {};
  try {
    const before = await readResourceEditState(client, scope, {changingAgenda: changed.includes('agendaId')});
    if (!sameAssociations(before, expectedAssociations)) {
      throw failure('READBACK_MISMATCH', '当前资源关联与输入的预期原值不符', false);
    }
    if (!changed.length) throw failure('INVALID_INPUT', '资源关联已符合目标值', false);
    await verifyTargets(client, activityId, before, expectedAfterAssociations);
    const plan = {...scope, before, expectedAfterAssociations};
    const payload = resourceEditPayload(client.identity.shId, scope, {...before, ...expectedAfterAssociations});
    const report = await commit(out, receipt(capabilityId, client.identity, plan, inputSha256), submit,
      () => client.request(save, payload), () => observe(client, plan));
    return {status: report.status, out, ...scope, ...resourceReferences(expectedAfterAssociations), changedFields: changed};
  } finally {
    release();
  }
}

async function verifyResourceAssociations(reportFile, deps) {
  const {identity, plan} = loadReceipt(reportFile, capabilityId);
  const {activityId, resourceId, before, expectedAfterAssociations} = plan;
  const client = openAdmin({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId}}, deps);
  const {verified, after} = await observe(client, plan);
  return {activityId, resourceId, ...resourceReferences(after), changedFields: changedFields(before, expectedAfterAssociations), verified};
}

module.exports = {updateResourceAssociations, verifyResourceAssociations};

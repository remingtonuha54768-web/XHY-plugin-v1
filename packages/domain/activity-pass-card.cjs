'use strict';

const Ajv = require('ajv/dist/2020').default;
const {parse, stringify} = require('lossless-json');
const {hashJsonText, parseJson} = require('../core/values.cjs');
const {failure} = require('../core/transport/read.cjs');
const {openAdmin, newReportPath, lockTarget, loadReceipt, receipt, commit} = require('./admin-transaction.cjs');
const {readActivity} = require('./activity-registrations.cjs');
const {passCardSummary, sameSettings, planSettings} = require('../../plugins/activity/module/handlers/activity-registration-inspect/pass-card.cjs');

const capabilityId = 'activity.registrations.pass-card.update';
const save = {contractId: 'admin.activity.registrations.pass-card.update.v1', method: 'form',
  endpoint: '/activity/updateSignUpCardConfig', effect: 'write'};
const validate = new Ajv({strict: true, ownProperties: true})
  .compile(require('../../plugins/activity/module/schemas/registration.pass-card-update.input.json'));

async function readStoredPassCard(client, activityId) {
  const {signUpCardConfig} = await readActivity(client, activityId);
  try {
    const encoded = signUpCardConfig == null || signUpCardConfig === '' ? 'null' : signUpCardConfig;
    const stored = parseJson(encoded);
    return {stored, encoded, settings: passCardSummary(stored)};
  } catch {
    throw failure('RESPONSE_INVALID', '无法解析活动通行证设置', true);
  }
}

async function observe(client, plan) {
  const {encoded, settings} = await readStoredPassCard(client, plan.activityId);
  const configMatched = hashJsonText(encoded) === plan.expectedConfigSha256;
  return {verified: configMatched && sameSettings(settings, plan.expectedAfter), after: {settings, configMatched}};
}

async function updatePassCard(input, outFile, {submit = false, inputSha256, ...deps} = {}) {
  if (!validate(input)) throw failure('INVALID_INPUT', '通行证设置修改输入无效', false);
  const {activityId, expectedSettings, changes} = input.args;
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const release = submit ? lockTarget(capabilityId, client.identity, activityId, deps) : () => {};
  try {
    const {encoded, settings: before} = await readStoredPassCard(client, activityId);
    if (!sameSettings(before, expectedSettings)) {
      throw failure('READBACK_MISMATCH', '当前通行证设置与输入的预期原值不符', false);
    }
    const {expectedAfter, changedFields} = planSettings(before, changes);
    if (before.configured && !changedFields.length) throw failure('INVALID_INPUT', '通行证设置已符合目标值', false);
    const {themeColor, showJob, showExpireTime} = expectedAfter;
    const next = stringify({...parse(encoded), themeColor, showJob, showExpireTime});
    const plan = {activityId, before, expectedAfter, changedFields, expectedConfigSha256: hashJsonText(next)};
    const report = await commit(out, receipt(capabilityId, client.identity, plan, inputSha256), submit,
      () => client.request(save, {shId: client.identity.shId, activityId, signUpCardConfig: next}),
      () => observe(client, plan));
    return {status: report.status, out, activityId, changedFields};
  } finally {
    release();
  }
}

async function verifyPassCard(reportFile, deps) {
  const {identity, plan} = loadReceipt(reportFile, capabilityId);
  const client = openAdmin({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId}}, deps);
  const {verified, after} = await observe(client, plan);
  return {activityId: plan.activityId, changedFields: plan.changedFields, ...after, verified};
}

module.exports = {readStoredPassCard, updatePassCard, verifyPassCard};

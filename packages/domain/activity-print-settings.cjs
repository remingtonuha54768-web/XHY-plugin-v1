'use strict';

const Ajv = require('ajv/dist/2020').default;
const {id, hash, hashJsonText, parseJson} = require('../core/values.cjs');
const {failure} = require('../core/transport/read.cjs');
const {writeNew} = require('../core/runs/storage.cjs');
const {openAdmin, newReportPath, lockTarget, loadReceipt, receipt, commit} = require('./admin-transaction.cjs');
const {readActivity} = require('./activity-registrations.cjs');
const {redact} = require('../../shy-api.cjs');
const {settingFields, selectSettings, changedFields, cardLayoutSummary} = require('../../plugins/activity/module/handlers/activity-print-settings/settings.cjs');

const inspectCapability = 'activity.print.settings.inspect';
const cardInspectCapability = 'activity.print.settings.card-inspect';
const updateCapability = 'activity.print.settings.update';
const cardUpdateCapability = 'activity.print.settings.card-update';
const query = {contractId: 'admin.activity.print.settings.inspect.v1', method: 'get',
  endpoint: '/activity/getPrinterSetting', effect: 'read'};
const save = {contractId: 'admin.activity.print.settings.update.v1', method: 'json',
  endpoint: '/activity/savePrinterSetting', effect: 'write'};
const saveCard = {contractId: 'admin.activity.print.settings.card-update.v1', method: 'json',
  endpoint: '/activity/savePrinterSetting', effect: 'write'};
const ajv = new Ajv({strict: true, ownProperties: true});
const updateInput = require('../../plugins/activity/module/schemas/print.update.input.json');
const validInspect = ajv.compile(require('../../plugins/activity/module/schemas/print.inspect.input.json'));
const validUpdate = ajv.compile(updateInput);
const validCardUpdate = ajv.compile(require('../../plugins/activity/module/schemas/print.card-update.input.json'));
const validSettings = ajv.compile(updateInput.properties.args.properties.expectedSettings);
const scopeFields = ['id', 'shId', 'activityId', 'updateTime'];
const settingsChanges = new Set([...scopeFields, ...settingFields]);
const layoutChanges = new Set([...scopeFields, 'nameCardConfig']);

async function readState(client, activityId) {
  await readActivity(client, activityId);
  const shId = client.identity.shId;
  const raw = await client.request(query, {shId, activityId});
  if (raw == null) return {settingsId: null, raw: null};
  if (typeof raw !== 'object' || Array.isArray(raw) || raw.id == null) {
    throw failure('RESPONSE_INVALID', '打印配置响应缺少配置 ID', true);
  }
  if (raw.shId == null || id(raw.shId) !== shId || raw.activityId == null || id(raw.activityId) !== activityId) {
    throw failure('SCOPE_MISMATCH', '打印配置的活动或所属协会不匹配', true);
  }
  const settingsId = id(raw.id, '打印配置 ID');
  if (settingsId === '0') throw failure('RESPONSE_INVALID', '打印配置 ID 无效', true);
  return {settingsId, raw};
}

function preservedHash(raw, changed = settingsChanges) {
  return hash(Object.fromEntries(Object.entries(raw).filter(([key]) => !changed.has(key))));
}

function stateSettings(state) {
  const values = selectSettings(state.raw);
  if (!validSettings(values)) throw failure('RESPONSE_INVALID', '打印配置缺少可安全保留的原字段或字段格式有误', true);
  return values;
}

function parseLayout(encoded) {
  return encoded == null || encoded === '' ? null : parseJson(encoded);
}

function readLayout(encoded) {
  try {
    const layout = parseLayout(encoded);
    return {layout, ...cardLayoutSummary(layout)};
  } catch {
    throw failure('RESPONSE_INVALID', '胸卡打印配置无法解析为有效布局', true);
  }
}

function layoutHash(encoded) {
  return hashJsonText(encoded == null || encoded === '' ? 'null' : encoded);
}

function validateLayouts({expectedLayoutJson, layoutJson}) {
  try {
    cardLayoutSummary(parseLayout(expectedLayoutJson));
    const {configured, itemCount} = cardLayoutSummary(parseLayout(layoutJson));
    if (!configured) throw Error('目标布局需要保存对象');
    return {itemCount, beforeLayoutSha256: layoutHash(expectedLayoutJson), layoutSha256: layoutHash(layoutJson)};
  } catch {
    throw failure('INVALID_INPUT', '胸卡打印配置的原布局或目标布局无效', false);
  }
}

async function inspect(input, outFile, {inputSha256, card = false, ...deps} = {}) {
  if (!validInspect(input)) throw failure('INVALID_INPUT', '打印配置查询输入不符合约定', false);
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const {activityId} = input.args;
  const {settingsId, raw} = await readState(client, activityId);
  let details = {configured: settingsId !== null};
  let result = raw;
  if (card) {
    const {layout, configured, itemCount} = readLayout(raw?.nameCardConfig);
    details = {configured, itemCount};
    if (raw !== null) result = {id: settingsId, shId: client.identity.shId, activityId, layout};
  }
  const summary = {activityId, settingsId, ...details};
  writeNew(out, {schemaVersion: 1, capabilityId: card ? cardInspectCapability : inspectCapability,
    status: 'complete', identity: client.identity, inputSha256, summary, result: redact(result, client.session)});
  return {status: 'complete', out, ...summary};
}

async function observe(client, plan) {
  const state = await readState(client, plan.activityId);
  const settings = state.raw === null ? null : stateSettings(state);
  const preservedMatched = state.raw !== null && preservedHash(state.raw) === plan.preservedSha256;
  const settingsMatched = settings !== null && changedFields(plan.expectedAfter, settings).length === 0;
  return {verified: state.settingsId === plan.settingsId && settingsMatched && preservedMatched,
    after: {settingsId: state.settingsId, settings, settingsMatched, preservedMatched}};
}

async function observeCard(client, plan) {
  const {settingsId, raw} = await readState(client, plan.activityId);
  const {itemCount} = readLayout(raw?.nameCardConfig);
  const layoutMatched = layoutHash(raw?.nameCardConfig) === plan.layoutSha256;
  const preservedMatched = raw !== null && preservedHash(raw, layoutChanges) === plan.preservedSha256;
  return {verified: settingsId === plan.settingsId && layoutMatched && preservedMatched,
    after: {settingsId, itemCount, layoutMatched, preservedMatched}};
}

async function updateCard(client, raw, args, layouts, out, submit, inputSha256) {
  const {activityId, settingsId, expectedLayoutJson, layoutJson} = args;
  readLayout(raw.nameCardConfig);
  if (layoutHash(raw.nameCardConfig) !== layouts.beforeLayoutSha256) {
    throw failure('READBACK_MISMATCH', '胸卡当前布局与输入的预期原布局不符', false);
  }
  if (layouts.beforeLayoutSha256 === layouts.layoutSha256) {
    throw failure('INVALID_INPUT', '胸卡打印布局已符合目标值', false);
  }
  const plan = {activityId, settingsId, expectedLayoutJson, layoutJson, itemCount: layouts.itemCount,
    layoutSha256: layouts.layoutSha256, preservedSha256: preservedHash(raw, layoutChanges)};
  const report = receipt(cardUpdateCapability, client.identity, plan, inputSha256);
  return commit(out, report, submit,
    () => client.request(saveCard, {shId: client.identity.shId, activityId, nameCardConfig: layoutJson}),
    () => observeCard(client, plan));
}

async function run(input, outFile, {submit = false, inputSha256, card = false, ...deps} = {}) {
  if (!(card ? validCardUpdate : validUpdate)(input)) throw failure('INVALID_INPUT', '打印配置修改输入不符合约定', false);
  const {activityId, settingsId, expectedSettings, changes} = input.args;
  const layouts = card ? validateLayouts(input.args) : null;
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const release = submit ? lockTarget(updateCapability, client.identity, activityId, deps) : () => {};
  try {
    const current = await readState(client, activityId);
    if (current.settingsId !== settingsId) {
      throw failure('SCOPE_MISMATCH', '当前活动没有指定的既有打印配置', false);
    }
    if (card) return await updateCard(client, current.raw, input.args, layouts, out, submit, inputSha256);
    const before = stateSettings(current);
    if (changedFields(expectedSettings, before).length) {
      throw failure('READBACK_MISMATCH', '打印配置当前值与输入的预期原值不符', false);
    }
    const requested = {...before, ...changes};
    const keys = changedFields(before, requested);
    if (keys.length === 0) throw failure('INVALID_INPUT', '打印配置已符合目标值', false);
    const expectedAfter = {...before};
    for (const key of keys) expectedAfter[key] = requested[key];
    const plan = {activityId, settingsId, before, expectedAfter, changedFields: keys, preservedSha256: preservedHash(current.raw)};
    const report = receipt(updateCapability, client.identity, plan, inputSha256);
    return await commit(out, report, submit,
      () => client.request(save, {shId: client.identity.shId, activityId, id: current.raw.id, ...expectedAfter}),
      () => observe(client, plan));
  } finally { release(); }
}

async function verify(reportFile, deps) {
  const {identity, plan, capabilityId} = loadReceipt(reportFile, [updateCapability, cardUpdateCapability]);
  const client = openAdmin({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId}}, deps);
  if (capabilityId === cardUpdateCapability) {
    const {after, verified} = await observeCard(client, plan);
    return {activityId: plan.activityId, ...after, verified};
  }
  const result = await observe(client, plan);
  return {activityId: plan.activityId, changedFields: plan.changedFields, ...result.after, verified: result.verified};
}

module.exports = {inspect, run, verify};

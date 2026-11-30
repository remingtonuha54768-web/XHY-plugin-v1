'use strict';
const Ajv = require('ajv/dist/2020').default;
const {id, hash} = require('../core/values.cjs');
const {failure} = require('../core/transport/read.cjs');
const {writeNew} = require('../core/runs/storage.cjs');
const {openAdmin, newReportPath, loadReceipt, receipt, commit} = require('./admin-transaction.cjs');
const {readActivity, findRegistrations, requireRegistration, lockRegistrations} = require('./activity-registrations.cjs');
const {redact} = require('../../shy-api.cjs');

const listCapability = 'activity.tags.list';
const definitions = {contractId: 'admin.activity.tags.list.v1', method: 'get',
  endpoint: '/activityTag/list', effect: 'read'};
const changes = {
  add: {contractId: 'admin.activity.registrations.tags.add.v1', capabilityId: 'activity.registrations.tags.add',
    method: 'json', endpoint: '/activityTag/batchAddTags', effect: 'write'},
  remove: {contractId: 'admin.activity.registrations.tags.remove.v1', capabilityId: 'activity.registrations.tags.remove',
    method: 'json', endpoint: '/activityTag/batchDeleteTags', effect: 'write'}
};
const ajv = new Ajv({strict: true, ownProperties: true});
const validateList = ajv.compile(require('../../plugins/activity/module/schemas/registration.tags.list.input.json'));
const validateChange = ajv.compile(require('../../plugins/activity/module/schemas/registration.tags.add.input.json'));

async function readTags(client, activityId) {
  const activity = await readActivity(client, activityId);
  const activityType = id(activity.activityType, '活动类型');
  const tagType = ['4', '5'].includes(activityType) ? 3 : 2;
  const shId = client.identity.shId;
  const data = await client.request(definitions, {shId, type: tagType});
  if (!Array.isArray(data)) throw failure('RESPONSE_INVALID', '活动标签响应不是数组', true);
  const seen = new Set();
  const tags = data.map(row => {
    if (row?.shId == null || id(row.shId) !== shId || ![tagType, String(tagType)].includes(row.type)) {
      throw failure('SCOPE_MISMATCH', '标签所属协会或活动标签类型不符', true);
    }
    const tagId = id(row.id, '活动标签 ID');
    if (tagId === '0' || seen.has(tagId) || typeof row.tagName !== 'string') {
      throw failure('RESPONSE_INVALID', '活动标签结构不符或 ID 重复', true);
    }
    seen.add(tagId);
    return {id: tagId, tagName: row.tagName, jobId: row.jobId == null ? null : id(row.jobId, '绑定职务 ID')};
  });
  return {tagType, tags};
}

async function list(input, outFile, {inputSha256, ...deps} = {}) {
  if (!validateList(input)) throw failure('INVALID_INPUT', '活动标签查询输入不符合约定', false);
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const {activityId} = input.args;
  const {tagType, tags} = await readTags(client, activityId);
  const summary = {activityId, tagType, tagCount: tags.length};
  writeNew(out, {schemaVersion: 1, capabilityId: listCapability, status: 'complete', identity: client.identity,
    inputSha256, summary, result: redact(tags, client.session)});
  return {status: 'complete', out, ...summary};
}

function ids(value, label) {
  const values = value ?? [];
  if (!Array.isArray(values)) throw failure('RESPONSE_INVALID', label + '不是数组', true);
  const normalized = values.map(value => id(value, label));
  if (normalized.includes('0') || new Set(normalized).size !== normalized.length) {
    throw failure('RESPONSE_INVALID', label + '包含无效或重复 ID', true);
  }
  return normalized.sort();
}

function snapshot(row) {
  return {tagIds: ids(row.tagIds, '报名标签'), preserved: {
    registrationStatus: String(row.registrationStatus),
    checkStatus: row.checkStatus ?? null,
    checkTime: row.checkTime ?? null,
    adminNote: row.adminNote ?? null,
    agendaIds: ids(row.agendaIds, '报名环节'),
    suId: row.suId == null ? null : id(row.suId, '报名配置 ID')
  }};
}

function desiredTags(tagIds, tagId, add) {
  const desired = new Set(tagIds);
  if (add) desired.add(tagId);
  else desired.delete(tagId);
  return [...desired].sort();
}

async function observe(client, plan) {
  const registrationIds = plan.targets.map(target => target.registrationId);
  const rows = await findRegistrations(client, plan, registrationIds);
  const registrations = plan.targets.map(({registrationId, before}) => {
    const row = rows.get(registrationId);
    if (!row) return {registrationId, found: false, tagIds: null, otherFieldsMatched: false, verified: false};
    const actual = snapshot(row);
    const otherFieldsMatched = hash(actual.preserved) === hash(before.preserved);
    const expected = desiredTags(before.tagIds, plan.tagId, plan.operation === 'add');
    return {registrationId, found: true, tagIds: actual.tagIds, otherFieldsMatched,
      verified: otherFieldsMatched && hash(actual.tagIds) === hash(expected)};
  });
  return {verified: registrations.every(row => row.verified), after: {registrations}};
}

async function run(operation, input, outFile, {submit = false, inputSha256, ...deps} = {}) {
  if (!Object.hasOwn(changes, operation) || !validateChange(input)) {
    throw failure('INVALID_INPUT', '活动标签批量变更输入不符合约定', false);
  }
  const {activityId, tagId, registrationStatus = 1, targets} = input.args;
  const registrationIds = targets.map(target => target.registrationId);
  if (new Set(registrationIds).size !== registrationIds.length) {
    throw failure('INVALID_INPUT', '报名记录 ID 不能重复', false);
  }
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const scope = {activityId, registrationStatus};
  const release = submit ? lockRegistrations(client.identity, registrationIds, deps) : () => {};
  try {
    const rows = await findRegistrations(client, scope, registrationIds);
    const original = targets.map(({registrationId, expectedTagIds}) => {
      const before = snapshot(requireRegistration(rows, registrationId));
      if (hash(before.tagIds) !== hash([...expectedTagIds].sort())) {
        throw failure('READBACK_MISMATCH', '报名当前标签与预期原值不符：' + registrationId, false);
      }
      return {registrationId, before};
    });
    const writeIds = original.filter(row => row.before.tagIds.includes(tagId) !== (operation === 'add'))
      .map(row => row.registrationId);
    if (!writeIds.length) throw failure('INVALID_INPUT', '所有报名已符合目标标签状态', false);
    const {tagType, tags} = await readTags(client, activityId);
    if (!tags.some(tag => tag.id === tagId)) {
      throw failure('SCOPE_MISMATCH', '目标标签不在本协会对应的活动标签列表中', false);
    }
    const spec = changes[operation];
    const plan = {...scope, operation, tagId, tagType, targets: original, writeIds};
    const report = receipt(spec.capabilityId, client.identity, plan, inputSha256);
    return await commit(out, report, submit,
      () => client.request(spec, {shId: client.identity.shId, tagId, signUserIds: writeIds}),
      () => observe(client, plan));
  } finally { release(); }
}

async function verify(reportFile, deps) {
  const {identity, plan} = loadReceipt(reportFile, Object.values(changes).map(spec => spec.capabilityId));
  const client = openAdmin({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId}}, deps);
  const {verified, after} = await observe(client, plan);
  return {activityId: plan.activityId, tagId: plan.tagId, operation: plan.operation, verified, registrations: after.registrations};
}

module.exports = {list, run, verify};

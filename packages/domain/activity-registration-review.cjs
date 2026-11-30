'use strict';

const Ajv = require('ajv/dist/2020').default;
const {id} = require('../core/values.cjs');
const {failure} = require('../core/transport/read.cjs');
const {writeNew} = require('../core/runs/storage.cjs');
const {openAdmin, newReportPath} = require('./admin-transaction.cjs');
const {readRegistrationConfig} = require('./activity-registration-inspect.cjs');
const {redact} = require('../../shy-api.cjs');

const listCapability = 'activity.registrations.review.list';
const detailCapability = 'activity.registrations.review.detail';
const auditPreviewCapability = 'activity.registrations.review.audit.preview';
const listSpec = {contractId: 'admin.activity.registrations.review.list.v1', method: 'get',
  endpoint: '/signUp/requestList', effect: 'read'};
const detailSpec = {contractId: 'admin.activity.registrations.review.detail.v1', method: 'get',
  endpoint: '/signUp/signUpUserList', effect: 'read'};
const ajv = new Ajv({strict: true, ownProperties: true});
const listInput = ajv.compile(require('../../plugins/activity/module/schemas/registration.review.list.input.json'));
const detailInput = ajv.compile(require('../../plugins/activity/module/schemas/registration.review.detail.input.json'));
const auditPreviewInput = ajv.compile(require('../../plugins/activity/module/schemas/registration.review.audit-preview.input.json'));
const auditForm = ajv.compile(require('../../contracts/schemas/activity-registration-review-audit.input.json'));
const auditContract = require('../../contracts/endpoints/admin.activity.registrations.review.audit.v1.json');

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sameId(value, expected) {
  return value != null && id(value) === expected;
}

function optionalScope(row, scope) {
  return Object.entries(scope).every(([key, value]) => row[key] == null || sameId(row[key], value));
}

function existingId(value, label) {
  const result = id(value, label);
  if (result === '0') throw failure('RESPONSE_INVALID', label + '无效', true);
  return result;
}

function optionalId(value, label) {
  if (value == null || value === '') return null;
  const normalized = id(value, label);
  return normalized === '0' ? null : normalized;
}

function status(value) {
  if (value == null || value === '') return null;
  if (!['number', 'string'].includes(typeof value) || !/^-?\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value))) {
    throw failure('RESPONSE_INVALID', '报名申请状态格式无效', true);
  }
  return Number(value);
}

async function readPage(client, {activityId, signUpId}, {page, size, auditStatus, keyword, keyType}) {
  const shId = client.identity.shId;
  const data = await client.request(listSpec, {shId, suId: signUpId, page, size, auditStatus: auditStatus === 'all' ? '' : auditStatus,
    keyword, keyType, type: '', feeId: ''});
  const total = Number(data?.total);
  if (!record(data) || !Array.isArray(data.list) || !['number', 'string'].includes(typeof data.total) ||
      !/^\d+$/.test(String(data.total)) || !Number.isSafeInteger(total) ||
      data.list.length > Math.min(size, Math.max(0, total - (page - 1) * size))) {
    throw failure('RESPONSE_INVALID', '报名申请分页响应或总数不符', true);
  }
  const ids = new Set();
  for (const row of data.list) {
    if (!record(row) || !sameId(row.suId, signUpId) || !optionalScope(row, {shId, subjectId: activityId, activityId})) {
      throw failure('SCOPE_MISMATCH', '报名申请的活动、协会或报名配置不匹配', true);
    }
    const requestId = existingId(row.requestId, '报名申请 ID');
    if (ids.has(requestId)) throw failure('RESPONSE_INVALID', '分页响应含重复报名申请 ID', true);
    ids.add(requestId);
  }
  return {data, total};
}

async function findRequest(client, scope, requestId) {
  const size = 50;
  const seen = new Set();
  let total;
  for (let page = 1; ; page++) {
    const result = await readPage(client, scope, {page, size, auditStatus: 'all', keyword: '', keyType: 1});
    if (total !== undefined && result.total !== total) throw failure('RESPONSE_INVALID', '查询过程中申请总数变化', true);
    total = result.total;
    let found;
    for (const row of result.data.list) {
      const rowId = id(row.requestId);
      if (seen.has(rowId)) throw failure('RESPONSE_INVALID', '报名申请在多页中重复出现', true);
      seen.add(rowId);
      if (rowId === requestId) found = row;
    }
    if (found) return {request: found, pageFound: page};
    if (page * size >= total) throw failure('SCOPE_MISMATCH', '活动报名列表中找不到指定申请 ID', true);
    if (result.data.list.length !== size) throw failure('RESPONSE_INVALID', '报名申请分页提前结束', true);
  }
}

function validateDetail(data, scope, request) {
  if (!record(data) || !sameId(data.subjectId, scope.activityId) ||
      !optionalScope(data, {shId: scope.shId, activityId: scope.activityId, suId: scope.signUpId, requestId: scope.requestId})) {
    throw failure('SCOPE_MISMATCH', '报名申请详情的活动、协会或申请归属不匹配', true);
  }
  const fromRequest = optionalId(request.formId, '报名申请表单 ID');
  const formId = optionalId(data.formId, '报名明细表单 ID');
  if (fromRequest !== null && formId !== null && fromRequest !== formId) {
    throw failure('SCOPE_MISMATCH', '申请列表及详情的表单不匹配', true);
  }
  const users = data.signUpUsers ?? [];
  if (!Array.isArray(users)) throw failure('RESPONSE_INVALID', '报名申请详情缺少人员数组', true);
  const seen = new Set();
  for (const row of users) {
    if (!record(row) || !sameId(row.shId, scope.shId) || !sameId(row.suId, scope.signUpId) ||
        !sameId(row.requestId, scope.requestId) || !optionalScope(row, {activityId: scope.activityId})) {
      throw failure('SCOPE_MISMATCH', '申请明细人员的协会、活动或报名申请不匹配', true);
    }
    const rowId = existingId(row.id, '参会报名行 ID');
    if (seen.has(rowId)) throw failure('RESPONSE_INVALID', '申请明细含重复的参会报名行 ID', true);
    seen.add(rowId);
  }
  return {formId: formId ?? fromRequest, auditStatus: status(data.auditStatus), cancelStatus: status(data.cancelStatus),
    participantCount: users.length};
}

function report(out, capabilityId, client, inputSha256, summary, result) {
  writeNew(out, {schemaVersion: 1, capabilityId, status: 'complete', identity: client.identity,
    inputSha256, summary, result: redact(result, client.session)});
  return {status: 'complete', out, ...summary};
}

async function list(input, outFile, {inputSha256, ...deps} = {}) {
  if (!listInput(input)) throw failure('INVALID_INPUT', '活动报名审核列表输入不符合约定', false);
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const {activityId, page = 1, size = 20, auditStatus = 0, keyword = '', keyType = 1} = input.args;
  const {id: signUpId} = await readRegistrationConfig(client, activityId);
  const result = await readPage(client, {activityId, signUpId}, {page, size, auditStatus, keyword, keyType});
  const summary = {activityId, signUpId, auditStatus, page, size, total: result.total, rowCount: result.data.list.length};
  return report(out, listCapability, client, inputSha256, summary, result.data);
}

async function readRequestDetail(client, {activityId, requestId}) {
  const shId = client.identity.shId;
  const {id: signUpId} = await readRegistrationConfig(client, activityId);
  const {request, pageFound} = await findRequest(client, {activityId, signUpId}, requestId);
  const data = await client.request(detailSpec, {shId, requestId});
  const verified = validateDetail(data, {shId, activityId, signUpId, requestId}, request);
  const summary = {activityId, signUpId, requestId, pageFound, ...verified};
  return {summary, request, detail: data};
}

async function detail(input, outFile, {inputSha256, ...deps} = {}) {
  if (!detailInput(input)) throw failure('INVALID_INPUT', '活动报名审核详情输入不符合约定', false);
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const {summary, request, detail} = await readRequestDetail(client, input.args);
  return report(out, detailCapability, client, inputSha256, summary, {request, detail});
}

async function auditPreview(input, outFile, {inputSha256, ...deps} = {}) {
  if (!auditPreviewInput(input)) throw failure('INVALID_INPUT', '活动报名审核预览输入不符合约定', false);
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const {summary, request} = await readRequestDetail(client, input.args);
  if (status(request.auditStatus) !== summary.auditStatus || status(request.cancelStatus) !== summary.cancelStatus) {
    throw failure('RESPONSE_INVALID', '申请列表与详情的审核或取消状态不一致', true);
  }
  if (summary.auditStatus !== 0 || summary.cancelStatus === null || summary.cancelStatus === 0) {
    throw failure('SCOPE_MISMATCH', '申请当前状态不属于报名待审核', true);
  }

  const {requestId, auditStatus, note = ''} = input.args;
  const params = {shId: client.identity.shId, requestId, auditStatus, note};
  if (!auditForm(params)) throw failure('CONTRACT_UNRESOLVED', '拟提交表单与已登记的候选契约不匹配', false);
  const {method, path, encoding} = auditContract;
  const totalFee = request.totalFee == null || request.totalFee === '' ? null : request.totalFee;
  if (totalFee !== null && !(typeof totalFee === 'number' && Number.isFinite(totalFee) && totalFee >= 0) &&
      !(typeof totalFee === 'string' && /^\d+(\.\d+)?$/.test(totalFee))) {
    throw failure('RESPONSE_INVALID', '报名申请金额格式无效', true);
  }
  const warnings = auditStatus === -1 && !note.trim() ? ['驳回备注为空，控制台会提示填写'] : [];
  return report(out, auditPreviewCapability, client, inputSha256,
    {...summary, targetAuditStatus: auditStatus, totalFee, payStatus: status(request.payStatus), refundStatus: status(request.refundStatus)},
    {submission: {method, path, encoding, params}, warnings});
}

module.exports = {list, detail, 'audit-preview': auditPreview};

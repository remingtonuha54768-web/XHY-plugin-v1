'use strict';
const Ajv = require('ajv/dist/2020').default;
const {id} = require('../core/values.cjs');
const {loadRegistry} = require('../core/registry.cjs');
const {readContract, failure} = require('../core/transport/read.cjs');
const {loadSession, redact} = require('../../shy-api.cjs');
const {chamberSessionDirectory} = require('../../chamber-session-path.cjs');
const {protect} = require('../../credential-protect.cjs');
const {createSessionStore} = require('../../session-store.cjs');

const adapterId = 'member-applications-v1';
const operations = {
  list: {
    capabilityId: 'member.applications.list',
    contractId: 'admin.member.applications.list.v1',
    path: '/apply_user/list',
    validatorId: 'member-applications-list-data-v1'
  },
  detail: {
    capabilityId: 'member.applications.detail',
    contractId: 'admin.member.applications.detail.v1',
    path: '/user_apply_config/getAnswerDetail',
    validatorId: 'member-applications-detail-data-v1'
  }
};

const ajv = new Ajv({strict: true, ownProperties: true});
const validateInput = {
  list: ajv.compile(require('../../plugins/member/module/schemas/applications.list.input.json')),
  detail: ajv.compile(require('../../plugins/member/module/schemas/applications.detail.input.json'))
};

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function count(value) {
  if ((typeof value === 'string' && /^\d+$/.test(value)) || typeof value === 'number') {
    const result = Number(value);
    if (Number.isSafeInteger(result) && result >= 0) return result;
  }
  throw Error('申请计数无效');
}

function application(value) {
  if (!record(value)) throw Error('申请记录无效');
  const applyId = id(value.id, '申请 ID');
  if (applyId === '0') throw Error('申请 ID 无效');
  return {...value, id: applyId};
}

function listData(data) {
  if (!record(data) || !Array.isArray(data.list)) throw Error('申请列表无效');
  const list = data.list.map(application);
  const total = count(data.count);
  if (list.length > total || new Set(list.map(row => row.id)).size !== list.length) {
    throw Error('申请列表计数或行 ID 不一致');
  }
  return {...data, list, count: total,
    ...(data.notAuditCount != null ? {notAuditCount: count(data.notAuditCount)} : {})};
}

function detailData(data) {
  if (!record(data)) throw Error('申请详情无效');
  const userApply = application(data.userApply);
  if (data.processUserBo != null && !record(data.processUserBo)) throw Error('申请流程结构无效');
  return {...data, userApply};
}

const responseValidators = {
  [operations.list.validatorId]: listData,
  [operations.detail.validatorId]: detailData
};

function expireSession(session) {
  createSessionStore({directory: chamberSessionDirectory(), protect, flat: true}).expire(session);
}

function listParams(shId, branchId, args) {
  const {page = 1, limit = 20, auditStatus = 0, branchId: filter = branchId, keyword} = args;
  if (branchId !== '0' && filter !== branchId) throw failure('SCOPE_MISMATCH', '筛选分会与所选分会身份不符', false);
  return {shId, page, limit, auditStatus, branchId: filter, ...(keyword !== undefined ? {keyword} : {})};
}

async function query(command, input, {load = loadSession, expire = expireSession, fetcher, signal} = {}) {
  if (!Object.hasOwn(operations, command)) throw Error('未知入会申请查询操作');
  const validate = validateInput[command];
  if (!validate(input)) throw failure('INVALID_INPUT', '入会申请输入无效：' + ajv.errorsText(validate.errors), false);

  const selected = {shId: input.target.shId, ...input.identity};
  const params = command === 'list'
    ? listParams(selected.shId, selected.branchId, input.args)
    : {shId: selected.shId, applyId: input.args.applyId, showAll: true};
  const spec = operations[command];
  const registry = loadRegistry(undefined, {responseValidators});
  const contract = registry.contracts[spec.contractId];
  const capability = registry.capabilities[spec.capabilityId];
  if (contract?.path !== spec.path || contract?.method !== 'GET' || contract?.encoding !== 'query' ||
      contract?.responseValidatorId !== spec.validatorId || registry.catalog.bindings[spec.contractId]?.adapterId !== adapterId ||
      capability?.lifecycle !== 'ready' || capability?.implementationId !== adapterId || !capability.contractIds.includes(spec.contractId)) {
    throw failure('CONTRACT_UNRESOLVED', '入会申请契约与执行器不匹配', false);
  }

  const session = load(selected);
  if (!session || id(session.shId) !== selected.shId || id(session.branchId ?? '0') !== selected.branchId ||
      id(session.adminId) !== selected.adminId) throw failure('SCOPE_MISMATCH', '缺少与指定目标匹配的普通协会会话', false);
  let response;
  try {
    response = await readContract(registry, spec.contractId, session, params, {fetcher, signal, expire: () => expire(session)});
  } catch (error) {
    if (error.code === 'BUSINESS_REJECTED') {
      error.message = '入会申请查询被服务端拒绝（HTTP ' + error.httpStatus + '，errno=' + (error.errno ?? '未知') + '）';
    }
    throw error;
  }
  if (![0, '0'].includes(response.errno)) throw failure('RESPONSE_INVALID', '缺少明确的成功状态', true);

  const data = response.data;
  const rows = command === 'list' ? data.list : [data.userApply];
  if (rows.some(row => row.shId != null && id(row.shId) !== selected.shId) ||
      (command === 'detail' && data.userApply.id !== params.applyId)) {
    throw failure('SCOPE_MISMATCH', '返回的申请 ID 或协会不匹配', true);
  }
  const summary = command === 'list'
    ? {page: params.page, limit: params.limit, auditStatus: params.auditStatus, branchId: params.branchId,
      count: data.count, rowCount: data.list.length,
      ...(data.notAuditCount != null ? {notAuditCount: data.notAuditCount} : {})}
    : {applyId: params.applyId};
  return {schemaVersion: 1, capabilityId: spec.capabilityId, contractId: spec.contractId, status: 'complete',
    identity: selected, summary, result: redact(data, session), observedAt: new Date().toISOString()};
}

module.exports = {query};

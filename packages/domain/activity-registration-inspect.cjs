'use strict';
const Ajv = require('ajv/dist/2020').default;
const {id} = require('../core/values.cjs');
const {failure} = require('../core/transport/read.cjs');
const {openAdmin} = require('./admin-transaction.cjs');
const {readActivity, findRegistrations, requireRegistration} = require('./activity-registrations.cjs');
const {redact} = require('../../shy-api.cjs');
const {readStoredPassCard} = require('./activity-pass-card.cjs');
const {resourceAllocationSummary} = require('../../plugins/activity/module/handlers/activity-registration-inspect/resource-summary.cjs');

const operations = {
  config: {contractId: 'admin.activity.registrations.config.inspect.v1', capabilityId: 'activity.registrations.config.inspect',
    method: 'get', endpoint: '/signUp/signInfo', effect: 'read'},
  agendas: {contractId: 'admin.activity.agendas.list.v1', capabilityId: 'activity.agendas.list',
    method: 'get', endpoint: '/activity/needChosenAgenda', effect: 'read'},
  records: {contractId: 'admin.activity.checkin.records.list.v1', capabilityId: 'activity.checkin.records.list',
    method: 'get', endpoint: '/signUp/checkRecord', effect: 'read'},
  logs: {contractId: 'admin.activity.registrations.logs.list.v1', capabilityId: 'activity.registrations.logs.list',
    method: 'get', endpoint: '/signUp/signUpModifyLogs', effect: 'read'},
  experts: {contractId: 'admin.activity.registrations.experts.list.v1', capabilityId: 'activity.registrations.experts.list',
    method: 'get', endpoint: '/signUp/signUpExpertList', effect: 'read'},
  'print-fields': {contractId: 'admin.activity.registrations.print.fields.list.v1', capabilityId: 'activity.registrations.print.fields.list',
    method: 'get', endpoint: '/activity_user/getPrintFields', effect: 'read'},
  'print-info': {contractId: 'admin.activity.registrations.print.info.inspect.v1', capabilityId: 'activity.registrations.print.info.inspect',
    method: 'get', endpoint: '/activity_user/getActivityPrintInfo', effect: 'read'},
  resources: {contractId: 'admin.activity.resources.list.v1', capabilityId: 'activity.resources.list',
    method: 'get', endpoint: '/banquet/resourceList', effect: 'read'},
  'resource-allocation': {contractId: 'admin.activity.registrations.resources.inspect.v1', capabilityId: 'activity.registrations.resources.inspect',
    method: 'get', endpoint: '/banquet/signUserAllocateResource', effect: 'read'},
  'resource-detail': {contractId: 'admin.activity.resources.detail.v1', capabilityId: 'activity.resources.detail',
    method: 'get', endpoint: '/banquet/resourceDetail', effect: 'read'},
  'resource-tables': {contractId: 'admin.activity.resources.tables.list.v1', capabilityId: 'activity.resources.tables.list',
    method: 'get', endpoint: '/banquet/tableList', effect: 'read'},
  'table-users': {contractId: 'admin.activity.resources.table.users.list.v1', capabilityId: 'activity.resources.table.users.list',
    method: 'get', endpoint: '/banquet/table/users', effect: 'read'},
  'resource-customers': {contractId: 'admin.activity.resources.customers.list.v1', capabilityId: 'activity.resources.customers.list',
    method: 'get', endpoint: '/banquet/customerList', effect: 'read'},
  'pass-card': {capabilityId: 'activity.registrations.pass-card.inspect'}
};
const ajv = new Ajv({strict: true, ownProperties: true});
const activityInput = ajv.compile(require('../../plugins/activity/module/schemas/registration.config.input.json'));
const recordsInput = ajv.compile(require('../../plugins/activity/module/schemas/registration.records.input.json'));
const logsInput = ajv.compile(require('../../plugins/activity/module/schemas/registration.logs.input.json'));
const expertsInput = ajv.compile(require('../../plugins/activity/module/schemas/registration.experts.input.json'));
const printInfoInput = ajv.compile(require('../../plugins/activity/module/schemas/registration.print-info.input.json'));
const allocationInput = ajv.compile(require('../../plugins/activity/module/schemas/registration.resource-allocation.input.json'));
const resourceDetailInput = ajv.compile(require('../../plugins/activity/module/schemas/registration.resource-detail.input.json'));
const resourceTablesInput = ajv.compile(require('../../plugins/activity/module/schemas/registration.resource-tables.input.json'));
const tableUsersInput = ajv.compile(require('../../plugins/activity/module/schemas/registration.table-users.input.json'));
const resourceCustomersInput = ajv.compile(require('../../plugins/activity/module/schemas/registration.resource-customers.input.json'));
const validators = {config: activityInput, agendas: activityInput, records: recordsInput, logs: logsInput,
  experts: expertsInput, 'pass-card': activityInput, 'print-fields': activityInput, 'print-info': printInfoInput,
  resources: activityInput, 'resource-allocation': allocationInput, 'resource-detail': resourceDetailInput,
  'resource-tables': resourceTablesInput, 'table-users': tableUsersInput, 'resource-customers': resourceCustomersInput};

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sameId(value, expected) {
  return value != null && id(value) === expected;
}

function entityId(value, name) {
  const result = id(value, name);
  if (result === '0') throw failure('RESPONSE_INVALID', name + '无效', true);
  return result;
}

function listRows(data, owned) {
  if (!Array.isArray(data)) throw failure('RESPONSE_INVALID', '列表响应不是数组', true);
  const seen = new Set();
  return data.map(row => {
    if (!record(row) || !owned(row)) throw failure('SCOPE_MISMATCH', '响应记录的活动、报名或协会归属不匹配', true);
    const normalized = entityId(row.id, '响应行 ID');
    if (seen.has(normalized)) throw failure('RESPONSE_INVALID', '响应列表包含重复行 ID', true);
    seen.add(normalized);
    return {...row, id: normalized};
  });
}

async function readAgendas(client, activityId) {
  await readActivity(client, activityId);
  const shId = client.identity.shId;
  return listRows(await client.request(operations.agendas, {shId, activityId}),
    row => sameId(row.shId, shId) && sameId(row.activityId, activityId));
}

async function readRegistrationConfig(client, activityId) {
  await readActivity(client, activityId);
  return fetchRegistrationConfig(client, activityId);
}

async function fetchRegistrationConfig(client, activityId) {
  const shId = client.identity.shId;
  const data = await client.request(operations.config, {shId, subjectId: activityId, type: 1, cs: 12});
  if (!record(data) || !sameId(data.shId, shId) || !sameId(data.subjectId, activityId) || ![1, '1'].includes(data.type)) {
    throw failure('SCOPE_MISMATCH', '报名配置的活动、协会或主体类型不匹配', true);
  }
  const signUpId = entityId(data.id ?? data.suId, '报名配置 ID');
  const formId = data.formId == null ? null : id(data.formId, '报名表单 ID');
  return {...data, id: signUpId, formId};
}

function readPage(data, key, {page, size}, label, totalKey = 'total') {
  if (!record(data) || !Array.isArray(data[key]) ||
      !['number', 'string'].includes(typeof data[totalKey]) || !/^[0-9]+$/.test(String(data[totalKey]))) {
    throw failure('RESPONSE_INVALID', label + '分页响应无效', true);
  }
  const total = Number(data[totalKey]);
  const rows = data[key];
  if (!Number.isSafeInteger(total) || rows.length > Math.min(size, Math.max(0, total - (page - 1) * size))) {
    throw failure('RESPONSE_INVALID', label + '总数或页长不符', true);
  }
  return {total, rows};
}

async function readModifyLogs(client, {activityId, page = 1, size = 9, username}) {
  const {shId} = client.identity;
  const {id: signUpId} = await readRegistrationConfig(client, activityId);
  const applicant = username?.trim();
  const params = {shId, suId: signUpId, page, size};
  if (applicant) params.username = applicant;
  const data = await client.request(operations.logs, params);
  const {total, rows} = readPage(data, 'modifyLogList', {page, size}, '报名修改日志');
  const modifyLogList = listRows(rows, row => sameId(row.shId, shId) &&
    (row.suId == null || sameId(row.suId, signUpId)) && (row.activityId == null || sameId(row.activityId, activityId)));
  return {data: {...data, modifyLogList}, summary: {activityId, signUpId, page, size, total, rowCount: modifyLogList.length}};
}

async function readExpertConfig(client, activityId) {
  const {id: signUpId, expertForm} = await readRegistrationConfig(client, activityId);
  const formId = expertForm ? id(expertForm, '专家提交表单 ID') : '0';
  return {activityId, signUpId, expertFormId: formId === '0' ? null : formId};
}

async function readExpertPage(client, {activityId, signUpId}, {page, size, keyword}) {
  const {shId} = client.identity;
  const filter = keyword?.trim();
  const params = {shId, suId: signUpId, page, size};
  if (filter) params.keyword = filter;
  const data = await client.request(operations.experts, params);
  const {total, rows} = readPage(data, 'list', {page, size}, '参会专家');
  const scope = {shId, suId: signUpId, activityId};
  const list = listRows(rows, row => Object.entries(scope).every(([key, value]) => row[key] == null || sameId(row[key], value)));
  return {data: {...data, list}, total};
}

async function readExperts(client, {activityId, page = 1, size = 20, keyword}) {
  const scope = await readExpertConfig(client, activityId);
  const {data, total} = await readExpertPage(client, scope, {page, size, keyword});
  const {list} = data;
  const submittedCount = list.filter(row => row.signStatus === true || row.signStatus === 1).length;
  return {data, summary: {...scope, page, size, total, rowCount: list.length, submittedCount}};
}

async function findExpert(client, {activityId, expertRecordId}) {
  const scope = await readExpertConfig(client, activityId);
  const size = 100;
  const seen = new Set();
  let total;
  for (let page = 1; ; page++) {
    const result = await readExpertPage(client, scope, {page, size});
    if (total !== undefined && result.total !== total) throw failure('RESPONSE_INVALID', '参会专家分页总数发生变化', true);
    total = result.total;
    const {list} = result.data;
    let selected;
    for (const row of list) {
      if (seen.has(row.id)) throw failure('RESPONSE_INVALID', '参会专家跨页记录重复', true);
      seen.add(row.id);
      if (row.id === expertRecordId) selected = row;
    }
    if (selected) return {...scope, row: selected};
    if (page * size >= total) throw failure('SCOPE_MISMATCH', '指定活动中找不到该专家报名记录', true);
    if (list.length !== size) throw failure('RESPONSE_INVALID', '参会专家分页提前结束', true);
  }
}

async function readPassCard(client, activityId) {
  const {stored, settings} = await readStoredPassCard(client, activityId);
  return {data: stored, summary: {activityId, ...redact(settings, client.session)}};
}

async function readPrintFields(client, activityId, {id: signUpId, formId}) {
  const {shId} = client.identity;
  const raw = await client.request(operations['print-fields'], {shId, suId: signUpId});
  const data = listRows(raw ?? [], row => sameId(row.shId, shId) && sameId(row.formId, formId));
  return {data, summary: {activityId, signUpId, formId, fieldCount: data.length}};
}

async function requireSelectedRegistrations(client, {activityId, registrationIds, registrationStatus}) {
  const responseStatuses = registrationStatus === 1 ? [1, 6] : [0];
  const registrations = await findRegistrations(client, {activityId, registrationStatus}, registrationIds, {responseStatuses});
  for (const registrationId of registrationIds) requireRegistration(registrations, registrationId);
}

async function readPrintInfo(client, {activityId, registrationIds, registrationStatus = 1, fieldIds = []}) {
  const activity = await readActivity(client, activityId);
  await requireSelectedRegistrations(client, {activityId, registrationIds, registrationStatus});
  if (fieldIds.length) {
    const config = await fetchRegistrationConfig(client, activityId);
    const {data: fields} = await readPrintFields(client, activityId, config);
    const allowed = new Set(fields.map(row => row.id));
    if (fieldIds.some(fieldId => !allowed.has(fieldId))) {
      throw failure('SCOPE_MISMATCH', '指定字段不在当前活动的可打印字段中', false);
    }
  }
  const data = await client.request(operations['print-info'], {shId: client.identity.shId,
    signUpUserIds: registrationIds.join(','), fieldIds: fieldIds.join(',')});
  if (!record(data) || typeof data.activityName !== 'string' || !Array.isArray(data.userInfoList) ||
      data.userInfoList.some(row => !record(row)) ||
      !Array.isArray(data.notes) || !Array.isArray(data.feeInfoList) || !record(data.answerMap ?? {})) {
    throw failure('RESPONSE_INVALID', '活动流程单响应格式无效', true);
  }
  const {userInfoList, feeInfoList, notes, answerMap = {}} = data;
  const answerFields = Object.keys(answerMap ?? {});
  if (data.activityName !== activity.title || userInfoList.length !== registrationIds.length ||
      answerFields.some(fieldId => !fieldIds.includes(fieldId))) {
    throw failure('SCOPE_MISMATCH', '活动流程单的活动、报名人数或自定义字段不匹配', true);
  }
  return {data, summary: {activityId, registrationIds, registrationStatus, fieldIds, rowCount: userInfoList.length,
    feeCount: feeInfoList.length, noteCount: notes.length, answerFieldCount: answerFields.length}};
}

async function scopedResources(client, activityId) {
  const {shId} = client.identity;
  const raw = await client.request(operations.resources, {shId, activityId});
  return listRows(raw ?? [], row => sameId(row.shId, shId) && sameId(row.activityId, activityId));
}

async function readResources(client, activityId) {
  await readActivity(client, activityId);
  const data = await scopedResources(client, activityId);
  return {data, summary: {activityId, resourceCount: data.length}};
}

async function requireResource(client, activityId, resourceId) {
  await readActivity(client, activityId);
  const resources = await scopedResources(client, activityId);
  if (!resources.some(row => row.id === resourceId)) {
    throw failure('SCOPE_MISMATCH', '指定活动中找不到该资源', false);
  }
  return {shId: client.identity.shId, activityId, resourceId};
}

async function readResourceDetail(client, {activityId, resourceId}) {
  await requireResource(client, activityId, resourceId);
  return fetchResourceDetail(client, {activityId, resourceId});
}

async function fetchResourceDetail(client, {activityId, resourceId}) {
  const {shId} = client.identity;
  const data = await client.request(operations['resource-detail'], {shId, resourceId});
  const resource = data?.resource;
  if (!record(data) || !record(resource)) throw failure('RESPONSE_INVALID', '资源详情缺少资源对象', true);
  if (!sameId(resource.shId, shId) || !sameId(resource.activityId, activityId) || !sameId(resource.id, resourceId)) {
    throw failure('SCOPE_MISMATCH', '资源详情的协会、活动或资源 ID 不匹配', true);
  }
  const agendaId = resource.agendaId == null ? '0' : id(resource.agendaId, '环节 ID');
  return {data: {...data, resource: {...resource, id: resourceId}},
    summary: {activityId, resourceId, agendaId: agendaId === '0' ? null : agendaId}};
}

function resourceCount(value, label) {
  const number = ['number', 'string'].includes(typeof value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(number) || !/^[0-9]+$/.test(String(value))) {
    throw failure('RESPONSE_INVALID', label + '无效', true);
  }
  return number;
}

function matchesTableUser(row, tableId, {shId, activityId, resourceId}) {
  return sameId(row.activityId, activityId) && sameId(row.resourceId, resourceId) &&
    sameId(row.groupId, tableId) && (row.shId == null || sameId(row.shId, shId));
}

function checkTableUsers(table, scope) {
  const users = table.users ?? [];
  if (!Array.isArray(users)) throw failure('RESPONSE_INVALID', '桌席成员列表无效', true);
  for (const row of users) {
    if (!record(row) || !matchesTableUser(row, table.id, scope)) {
      throw failure('SCOPE_MISMATCH', '桌席成员的活动、资源或桌席归属不匹配', true);
    }
  }
}

async function readResourceTablePage(client, scope, {page, size}) {
  const {shId, activityId, resourceId} = scope;
  const raw = await client.request(operations['resource-tables'], {...scope, page, size});
  const {total, rows} = readPage(raw, 'list', {page, size}, '资源桌席');
  const list = listRows(rows, row => sameId(row.shId, shId) && sameId(row.activityId, activityId) && sameId(row.resourceId, resourceId));
  for (const table of list) checkTableUsers(table, scope);
  const seatNum = resourceCount(raw.seatNum, '资源座位数');
  const customerNum = resourceCount(raw.customerNum, '资源已分配人数');
  return {data: {...raw, list}, summary: {activityId, resourceId, page, size, total, rowCount: list.length, seatNum, customerNum}};
}

async function readResourceTables(client, {activityId, resourceId, page = 1, size = 100}) {
  const scope = await requireResource(client, activityId, resourceId);
  return readResourceTablePage(client, scope, {page, size});
}

async function readAllResourceTables(client, {activityId, resourceId}) {
  const scope = await requireResource(client, activityId, resourceId);
  const size = 100;
  const first = await readResourceTablePage(client, scope, {page: 1, size});
  const {total, seatNum, customerNum} = first.summary;
  const list = first.data.list;
  if (list.length !== Math.min(size, total)) {
    throw failure('RESPONSE_INVALID', '资源桌席分页提前结束', true);
  }
  const seen = new Set(list.map(row => row.id));
  for (let page = 2; list.length < total; page++) {
    const next = await readResourceTablePage(client, scope, {page, size});
    if (next.summary.total !== total || next.summary.seatNum !== seatNum || next.summary.customerNum !== customerNum) {
      throw failure('RESPONSE_INVALID', '资源桌席分页总数、容量或已分配人数发生变化', true);
    }
    if (next.data.list.length !== Math.min(size, total - list.length)) {
      throw failure('RESPONSE_INVALID', '资源桌席分页提前结束', true);
    }
    for (const table of next.data.list) {
      if (seen.has(table.id)) throw failure('RESPONSE_INVALID', '资源桌席跨页记录重复', true);
      seen.add(table.id);
      list.push(table);
    }
  }
  return {list, seatNum, customerNum};
}

async function requireTableIds(client, scope, wanted) {
  const missing = new Set(wanted);
  const tables = new Map();
  if (!missing.size) return tables;
  const seen = new Set();
  const size = 100;
  let total;
  for (let page = 1; ; page++) {
    const result = await readResourceTablePage(client, scope, {page, size});
    if (total !== undefined && total !== result.summary.total) {
      throw failure('RESPONSE_INVALID', '资源桌席分页总数发生变化', true);
    }
    total = result.summary.total;
    for (const table of result.data.list) {
      if (seen.has(table.id)) throw failure('RESPONSE_INVALID', '资源桌席跨页记录重复', true);
      seen.add(table.id);
      if (missing.delete(table.id)) tables.set(table.id, {table, summary: result.summary});
    }
    if (!missing.size) return tables;
    if (page * size >= total) throw failure('SCOPE_MISMATCH', '指定资源中找不到该桌席', false);
    if (result.data.list.length !== size) throw failure('RESPONSE_INVALID', '资源桌席分页提前结束', true);
  }
}

async function readResourceTable(client, {activityId, resourceId, tableId}) {
  const scope = await requireResource(client, activityId, resourceId);
  const tables = await requireTableIds(client, scope, [tableId]);
  const {table, summary} = tables.get(tableId);
  return {table, seatNum: resourceCount(table.seatNum, '桌席容量'), summary};
}

async function readTableUsers(client, {activityId, resourceId, tableId}) {
  const scope = await requireResource(client, activityId, resourceId);
  await requireTableIds(client, scope, [tableId]);
  const data = await client.request(operations['table-users'], {...scope, groupId: tableId});
  if (!record(data)) throw failure('RESPONSE_INVALID', '桌席成员响应无效', true);
  const list = listRows(data.list, row => matchesTableUser(row, tableId, scope));
  const seatNum = resourceCount(data.seatNum, '资源座位数');
  const customerNum = resourceCount(data.customerNum, '资源已分配人数');
  return {data: {...data, list}, summary: {activityId, resourceId, tableId, rowCount: list.length, seatNum, customerNum}};
}

async function readResourceCustomers(client, {activityId, resourceId, page = 1, size = 100, seated = false,
  username = '', jobId = '', sortFiled = '', sortType = ''}) {
  const scope = await requireResource(client, activityId, resourceId);
  const data = await client.request(operations['resource-customers'], {...scope, page, size, seated, username, jobId, sortFiled, sortType});
  const {total: count, rows} = readPage(data, 'list', {page, size}, '资源分配人员', 'count');
  const total = resourceCount(data.total, '资源分配人员总数');
  const list = listRows(rows, row => Object.entries(scope).every(([key, value]) => row[key] == null || sameId(row[key], value)) &&
    (seated ? row.groupId != null && !sameId(row.groupId, '0') : row.groupId == null || sameId(row.groupId, '0')));
  if (seated) await requireTableIds(client, scope, list.map(row => entityId(row.groupId, '桌席 ID')));
  return {data: {...data, list}, summary: {activityId, resourceId, page, size, seated, total, count, rowCount: list.length}};
}

async function readResourceAllocation(client, {activityId, registrationId, registrationStatus = 1}) {
  await readActivity(client, activityId);
  await requireSelectedRegistrations(client, {activityId, registrationIds: [registrationId], registrationStatus});
  const {shId} = client.identity;
  const raw = await client.request(operations['resource-allocation'], {shId, activityId, signUserId: registrationId});
  const data = listRows(raw ?? [], row => sameId(row.shId, shId) && sameId(row.activityId, activityId) &&
    (row.signUserId == null || sameId(row.signUserId, registrationId)));
  return {data, summary: {activityId, registrationId, registrationStatus, ...resourceAllocationSummary(data)}};
}

async function query(command, input, deps) {
  if (!Object.hasOwn(operations, command)) throw Error('未知活动报名查询操作');
  const validate = validators[command];
  if (!validate(input)) throw failure('INVALID_INPUT', '活动报名查询输入无效：' + ajv.errorsText(validate.errors), false);
  const client = openAdmin(input, deps);
  const shId = client.identity.shId;
  const {activityId, registrationId, checkType, registrationStatus = 1} = input.args;
  const operation = operations[command];
  const ownedByAssociation = row => sameId(row.shId, shId);

  let data;
  let summary = {activityId};
  if (command === 'logs') {
    ({data, summary} = await readModifyLogs(client, input.args));
  } else if (command === 'experts') {
    ({data, summary} = await readExperts(client, input.args));
  } else if (command === 'pass-card') {
    ({data, summary} = await readPassCard(client, activityId));
  } else if (command === 'print-fields') {
    const config = await readRegistrationConfig(client, activityId);
    ({data, summary} = await readPrintFields(client, activityId, config));
  } else if (command === 'print-info') {
    ({data, summary} = await readPrintInfo(client, input.args));
  } else if (command === 'resources') {
    ({data, summary} = await readResources(client, activityId));
  } else if (command === 'resource-allocation') {
    ({data, summary} = await readResourceAllocation(client, input.args));
  } else if (command === 'resource-detail') {
    ({data, summary} = await readResourceDetail(client, input.args));
  } else if (command === 'resource-tables') {
    ({data, summary} = await readResourceTables(client, input.args));
  } else if (command === 'table-users') {
    ({data, summary} = await readTableUsers(client, input.args));
  } else if (command === 'resource-customers') {
    ({data, summary} = await readResourceCustomers(client, input.args));
  } else if (command === 'records') {
    requireRegistration(await findRegistrations(client, {activityId, registrationStatus}, [registrationId]), registrationId);
    data = listRows(await client.request(operation, {shId, signUserId: registrationId, checkType}),
      row => ownedByAssociation(row) && sameId(row.signUserId, registrationId) && [checkType, String(checkType)].includes(row.type));
    summary = {...summary, registrationId, checkType, recordCount: data.length};
  } else {
    if (command === 'config') {
      data = await readRegistrationConfig(client, activityId);
      summary = {...summary, signUpId: data.id, formId: data.formId};
    } else {
      data = await readAgendas(client, activityId);
      summary.agendaCount = data.length;
    }
  }
  return {schemaVersion: 1, capabilityId: operation.capabilityId, status: 'complete', identity: client.identity, summary, result: redact(data, client.session)};
}

module.exports = {query, readAgendas, readRegistrationConfig, findExpert, readResourceDetail, fetchResourceDetail,
  readResourceTable, readAllResourceTables};

// Shared native registration / pass-card / print / resource inspection helpers for activity@2.0.0.
import {
  adminReadData,
  adminWrite,
  entityId,
  fail,
  findRegistrations,
  hash,
  hashJsonText,
  id,
  listRows,
  parseJson,
  readActivity,
  readPage,
  record,
  requireRegistration,
  sameId,
} from './admin-client.mjs';
import passCardHelper from '../handlers/activity-registration-inspect/pass-card.cjs';
import resourceSummaryHelper from '../handlers/activity-registration-inspect/resource-summary.cjs';

const { passCardSummary, sameSettings, planSettings } = passCardHelper;
const { resourceAllocationSummary } = resourceSummaryHelper;

export async function fetchRegistrationConfig(context, identity, activityId) {
  const { shId } = identity;
  const data = await adminReadData(context, 'get', '/signUp/signInfo', { shId, subjectId: activityId, type: 1, cs: 12 });
  if (!record(data) || !sameId(data.shId, shId) || !sameId(data.subjectId, activityId) || ![1, '1'].includes(data.type)) {
    fail('报名配置的活动、协会或主体类型不匹配', 'SCOPE_MISMATCH');
  }
  const signUpId = entityId(data.id ?? data.suId, '报名配置 ID');
  const formId = data.formId == null ? null : id(data.formId, '报名表单 ID');
  return { ...data, id: signUpId, formId };
}

export async function readRegistrationConfig(context, identity, activityId) {
  await readActivity(context, identity, activityId);
  return fetchRegistrationConfig(context, identity, activityId);
}

export async function readAgendas(context, identity, activityId) {
  await readActivity(context, identity, activityId);
  const { shId } = identity;
  const raw = await adminReadData(context, 'get', '/activity/needChosenAgenda', { shId, activityId });
  return listRows(raw, row => sameId(row.shId, shId) && sameId(row.activityId, activityId));
}

export async function readCheckinRecords(context, identity, { activityId, registrationId, checkType, registrationStatus = 1 }) {
  const { shId } = identity;
  requireRegistration(await findRegistrations(context, identity, { activityId, registrationStatus }, [registrationId]), registrationId);
  const raw = await adminReadData(context, 'get', '/signUp/checkRecord', { shId, signUserId: registrationId, checkType });
  const data = listRows(raw, row => sameId(row.shId, shId) && sameId(row.signUserId, registrationId) &&
    [checkType, String(checkType)].includes(row.type));
  return { data, summary: { activityId, registrationId, checkType, recordCount: data.length } };
}

export async function readModifyLogs(context, identity, { activityId, page = 1, size = 9, username }) {
  const { shId } = identity;
  const { id: signUpId } = await readRegistrationConfig(context, identity, activityId);
  const applicant = username?.trim();
  const params = { shId, suId: signUpId, page, size };
  if (applicant) params.username = applicant;
  const data = await adminReadData(context, 'get', '/signUp/signUpModifyLogs', params);
  const { total, rows } = readPage(data, 'modifyLogList', { page, size }, '报名修改日志');
  const modifyLogList = listRows(rows, row => sameId(row.shId, shId) &&
    (row.suId == null || sameId(row.suId, signUpId)) && (row.activityId == null || sameId(row.activityId, activityId)));
  return { data: { ...data, modifyLogList }, summary: { activityId, signUpId, page, size, total, rowCount: modifyLogList.length } };
}

export async function readExpertConfig(context, identity, activityId) {
  const { id: signUpId, expertForm } = await readRegistrationConfig(context, identity, activityId);
  const formId = expertForm ? id(expertForm, '专家提交表单 ID') : '0';
  return { activityId, signUpId, expertFormId: formId === '0' ? null : formId };
}

async function readExpertPage(context, identity, { activityId, signUpId }, { page, size, keyword }) {
  const { shId } = identity;
  const filter = keyword?.trim();
  const params = { shId, suId: signUpId, page, size };
  if (filter) params.keyword = filter;
  const data = await adminReadData(context, 'get', '/signUp/signUpExpertList', params);
  const { total, rows } = readPage(data, 'list', { page, size }, '参会专家');
  const scope = { shId, suId: signUpId, activityId };
  const list = listRows(rows, row => Object.entries(scope).every(([key, value]) => row[key] == null || sameId(row[key], value)));
  return { data: { ...data, list }, total };
}

export async function readExperts(context, identity, { activityId, page = 1, size = 20, keyword }) {
  const scope = await readExpertConfig(context, identity, activityId);
  const { data, total } = await readExpertPage(context, identity, scope, { page, size, keyword });
  const { list } = data;
  const submittedCount = list.filter(row => row.signStatus === true || row.signStatus === 1).length;
  return { data, summary: { ...scope, page, size, total, rowCount: list.length, submittedCount } };
}

export async function findExpert(context, identity, { activityId, expertRecordId }) {
  const scope = await readExpertConfig(context, identity, activityId);
  const size = 100;
  const seen = new Set();
  let total;
  for (let page = 1; ; page++) {
    const result = await readExpertPage(context, identity, scope, { page, size });
    if (total !== undefined && result.total !== total) fail('参会专家分页总数发生变化', 'RESPONSE_INVALID');
    total = result.total;
    const { list } = result.data;
    let selected;
    for (const row of list) {
      if (seen.has(row.id)) fail('参会专家跨页记录重复', 'RESPONSE_INVALID');
      seen.add(row.id);
      if (row.id === expertRecordId) selected = row;
    }
    if (selected) return { ...scope, row: selected };
    if (page * size >= total) fail('指定活动中找不到该专家报名记录', 'SCOPE_MISMATCH');
    if (list.length !== size) fail('参会专家分页提前结束', 'RESPONSE_INVALID');
  }
}

export async function readStoredPassCard(context, identity, activityId) {
  const { signUpCardConfig } = await readActivity(context, identity, activityId);
  try {
    const encoded = signUpCardConfig == null || signUpCardConfig === '' ? 'null' : signUpCardConfig;
    if (typeof encoded !== 'string') throw new Error('invalid');
    const stored = parseJson(encoded);
    return { stored, encoded, settings: passCardSummary(stored) };
  } catch {
    fail('无法解析活动通行证设置', 'RESPONSE_INVALID');
  }
}

export async function readPassCard(context, identity, activityId) {
  const { stored, settings } = await readStoredPassCard(context, identity, activityId);
  return { data: stored, summary: { activityId, ...settings } };
}

export async function updatePassCard(context, identity, { activityId, expectedSettings, changes }) {
  const current = await readStoredPassCard(context, identity, activityId);
  if (!sameSettings(current.settings, expectedSettings)) {
    fail('当前通行证设置与输入的预期原值不符', 'READBACK_MISMATCH');
  }
  const { expectedAfter, changedFields } = planSettings(current.settings, changes);
  if (current.settings.configured && !changedFields.length) {
    fail('通行证设置已符合目标值', 'INVALID_INPUT');
  }
  const configObject = {
    ...(current.stored ?? {}),
    themeColor: expectedAfter.themeColor,
    showJob: expectedAfter.showJob,
    showExpireTime: expectedAfter.showExpireTime,
  };
  const next = JSON.stringify(configObject);
  const plan = {
    activityId,
    before: current.settings,
    expectedAfter,
    changedFields,
    expectedConfigSha256: hashJsonText(next),
  };
  await adminWrite(context, 'form', '/activity/updateSignUpCardConfig', {
    shId: identity.shId,
    activityId,
    signUpCardConfig: next,
  });
  const afterState = await readStoredPassCard(context, identity, activityId);
  const configMatched = hashJsonText(afterState.encoded) === plan.expectedConfigSha256;
  const verified = configMatched && sameSettings(afterState.settings, plan.expectedAfter);
  if (!verified) fail('通行证设置写入后回查核验未通过', 'READBACK_MISMATCH');
  return {
    plan,
    after: { settings: afterState.settings, configMatched },
    summary: { activityId, changedFields, verified: true },
  };
}

export async function readPrintFields(context, identity, activityId, { id: signUpId, formId }) {
  const { shId } = identity;
  const raw = await adminReadData(context, 'get', '/activity_user/getPrintFields', { shId, suId: signUpId });
  const data = listRows(raw ?? [], row => sameId(row.shId, shId) && sameId(row.formId, formId));
  return { data, summary: { activityId, signUpId, formId, fieldCount: data.length } };
}

export async function requireSelectedRegistrations(context, identity, { activityId, registrationIds, registrationStatus }) {
  const responseStatuses = registrationStatus === 1 ? [1, 6] : [0];
  const registrations = await findRegistrations(context, identity, { activityId, registrationStatus }, registrationIds, { responseStatuses });
  for (const registrationId of registrationIds) requireRegistration(registrations, registrationId);
}

export async function readPrintInfo(context, identity, { activityId, registrationIds, registrationStatus = 1, fieldIds = [] }) {
  const activity = await readActivity(context, identity, activityId);
  await requireSelectedRegistrations(context, identity, { activityId, registrationIds, registrationStatus });
  if (fieldIds.length) {
    const config = await fetchRegistrationConfig(context, identity, activityId);
    const { data: fields } = await readPrintFields(context, identity, activityId, config);
    const allowed = new Set(fields.map(row => row.id));
    if (fieldIds.some(fieldId => !allowed.has(fieldId))) {
      fail('指定字段不在当前活动的可打印字段中', 'SCOPE_MISMATCH');
    }
  }
  const data = await adminReadData(context, 'get', '/activity_user/getActivityPrintInfo', {
    shId: identity.shId,
    signUpUserIds: registrationIds.join(','),
    fieldIds: fieldIds.join(','),
  });
  if (!record(data) || typeof data.activityName !== 'string' || !Array.isArray(data.userInfoList) ||
    data.userInfoList.some(row => !record(row)) ||
    !Array.isArray(data.notes) || !Array.isArray(data.feeInfoList) || !record(data.answerMap ?? {})) {
    fail('活动流程单响应格式无效', 'RESPONSE_INVALID');
  }
  const { userInfoList, feeInfoList, notes, answerMap = {} } = data;
  const answerFields = Object.keys(answerMap ?? {});
  if (data.activityName !== activity.title || userInfoList.length !== registrationIds.length ||
    answerFields.some(fieldId => !fieldIds.includes(fieldId))) {
    fail('活动流程单的活动、报名人数或自定义字段不匹配', 'SCOPE_MISMATCH');
  }
  return {
    data,
    summary: {
      activityId, registrationIds, registrationStatus, fieldIds,
      rowCount: userInfoList.length, feeCount: feeInfoList.length, noteCount: notes.length, answerFieldCount: answerFields.length,
    },
  };
}

export async function scopedResources(context, identity, activityId) {
  const { shId } = identity;
  const raw = await adminReadData(context, 'get', '/banquet/resourceList', { shId, activityId });
  return listRows(raw ?? [], row => sameId(row.shId, shId) && sameId(row.activityId, activityId));
}

export async function readResources(context, identity, activityId) {
  await readActivity(context, identity, activityId);
  const data = await scopedResources(context, identity, activityId);
  return { data, summary: { activityId, resourceCount: data.length } };
}

export async function requireResource(context, identity, activityId, resourceId) {
  await readActivity(context, identity, activityId);
  const resources = await scopedResources(context, identity, activityId);
  if (!resources.some(row => row.id === resourceId)) {
    fail('指定活动中找不到该资源', 'SCOPE_MISMATCH');
  }
  return { shId: identity.shId, activityId, resourceId };
}

export async function fetchResourceDetail(context, identity, { activityId, resourceId }) {
  const { shId } = identity;
  const data = await adminReadData(context, 'get', '/banquet/resourceDetail', { shId, resourceId });
  const resource = data?.resource;
  if (!record(data) || !record(resource)) fail('资源详情缺少资源对象', 'RESPONSE_INVALID');
  if (!sameId(resource.shId, shId) || !sameId(resource.activityId, activityId) || !sameId(resource.id, resourceId)) {
    fail('资源详情的协会、活动或资源 ID 不匹配', 'SCOPE_MISMATCH');
  }
  const agendaId = resource.agendaId == null ? '0' : id(resource.agendaId, '环节 ID');
  return {
    data: { ...data, resource: { ...resource, id: resourceId } },
    summary: { activityId, resourceId, agendaId: agendaId === '0' ? null : agendaId },
  };
}

export async function readResourceDetail(context, identity, { activityId, resourceId }) {
  await requireResource(context, identity, activityId, resourceId);
  return fetchResourceDetail(context, identity, { activityId, resourceId });
}

export function resourceCount(value, label) {
  const number = ['number', 'string'].includes(typeof value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(number) || !/^[0-9]+$/.test(String(value))) {
    fail(label + '无效', 'RESPONSE_INVALID');
  }
  return number;
}

function matchesTableUser(row, tableId, { shId, activityId, resourceId }) {
  return sameId(row.activityId, activityId) && sameId(row.resourceId, resourceId) &&
    sameId(row.groupId, tableId) && (row.shId == null || sameId(row.shId, shId));
}

function checkTableUsers(table, scope) {
  const users = table.users ?? [];
  if (!Array.isArray(users)) fail('桌席成员列表无效', 'RESPONSE_INVALID');
  for (const row of users) {
    if (!record(row) || !matchesTableUser(row, table.id, scope)) {
      fail('桌席成员的活动、资源或桌席归属不匹配', 'SCOPE_MISMATCH');
    }
  }
}

async function readResourceTablePage(context, scope, { page, size }) {
  const { shId, activityId, resourceId } = scope;
  const raw = await adminReadData(context, 'get', '/banquet/tableList', { ...scope, page, size });
  const { total, rows } = readPage(raw, 'list', { page, size }, '资源桌席');
  const list = listRows(rows, row => sameId(row.shId, shId) && sameId(row.activityId, activityId) && sameId(row.resourceId, resourceId));
  for (const table of list) checkTableUsers(table, scope);
  const seatNum = resourceCount(raw.seatNum, '资源座位数');
  const customerNum = resourceCount(raw.customerNum, '资源已分配人数');
  return { data: { ...raw, list }, summary: { activityId, resourceId, page, size, total, rowCount: list.length, seatNum, customerNum } };
}

export async function readResourceTables(context, identity, { activityId, resourceId, page = 1, size = 100 }) {
  const scope = await requireResource(context, identity, activityId, resourceId);
  return readResourceTablePage(context, scope, { page, size });
}

export async function readAllResourceTables(context, identity, { activityId, resourceId }) {
  const scope = await requireResource(context, identity, activityId, resourceId);
  const size = 100;
  const first = await readResourceTablePage(context, scope, { page: 1, size });
  const { total, seatNum, customerNum } = first.summary;
  const list = first.data.list;
  if (list.length !== Math.min(size, total)) fail('资源桌席分页提前结束', 'RESPONSE_INVALID');
  const seen = new Set(list.map(row => row.id));
  for (let page = 2; list.length < total; page++) {
    const next = await readResourceTablePage(context, scope, { page, size });
    if (next.summary.total !== total || next.summary.seatNum !== seatNum || next.summary.customerNum !== customerNum) {
      fail('资源桌席分页总数、容量或已分配人数发生变化', 'RESPONSE_INVALID');
    }
    if (next.data.list.length !== Math.min(size, total - list.length)) fail('资源桌席分页提前结束', 'RESPONSE_INVALID');
    for (const table of next.data.list) {
      if (seen.has(table.id)) fail('资源桌席跨页记录重复', 'RESPONSE_INVALID');
      seen.add(table.id);
      list.push(table);
    }
  }
  return { list, seatNum, customerNum };
}

async function requireTableIds(context, scope, wanted) {
  const missing = new Set(wanted);
  const tables = new Map();
  if (!missing.size) return tables;
  const seen = new Set();
  const size = 100;
  let total;
  for (let page = 1; ; page++) {
    const result = await readResourceTablePage(context, scope, { page, size });
    if (total !== undefined && total !== result.summary.total) fail('资源桌席分页总数发生变化', 'RESPONSE_INVALID');
    total = result.summary.total;
    for (const table of result.data.list) {
      if (seen.has(table.id)) fail('资源桌席跨页记录重复', 'RESPONSE_INVALID');
      seen.add(table.id);
      if (missing.delete(table.id)) tables.set(table.id, { table, summary: result.summary });
    }
    if (!missing.size) return tables;
    if (page * size >= total) fail('指定资源中找不到该桌席', 'SCOPE_MISMATCH');
    if (result.data.list.length !== size) fail('资源桌席分页提前结束', 'RESPONSE_INVALID');
  }
}

export async function readResourceTable(context, identity, { activityId, resourceId, tableId }) {
  const scope = await requireResource(context, identity, activityId, resourceId);
  const tables = await requireTableIds(context, scope, [tableId]);
  const { table, summary } = tables.get(tableId);
  return { table, seatNum: resourceCount(table.seatNum, '桌席容量'), summary };
}

export async function readTableUsers(context, identity, { activityId, resourceId, tableId }) {
  const scope = await requireResource(context, identity, activityId, resourceId);
  await requireTableIds(context, scope, [tableId]);
  const data = await adminReadData(context, 'get', '/banquet/table/users', { ...scope, groupId: tableId });
  if (!record(data)) fail('桌席成员响应无效', 'RESPONSE_INVALID');
  const list = listRows(data.list, row => matchesTableUser(row, tableId, scope));
  const seatNum = resourceCount(data.seatNum, '资源座位数');
  const customerNum = resourceCount(data.customerNum, '资源已分配人数');
  return { data: { ...data, list }, summary: { activityId, resourceId, tableId, rowCount: list.length, seatNum, customerNum } };
}

export async function readResourceCustomers(context, identity, {
  activityId, resourceId, page = 1, size = 100, seated = false,
  username = '', jobId = '', sortFiled = '', sortType = '',
}) {
  const scope = await requireResource(context, identity, activityId, resourceId);
  const data = await adminReadData(context, 'get', '/banquet/customerList', {
    ...scope, page, size, seated, username, jobId, sortFiled, sortType,
  });
  const { total: count, rows } = readPage(data, 'list', { page, size }, '资源分配人员', 'count');
  const total = resourceCount(data.total, '资源分配人员总数');
  const list = listRows(rows, row => Object.entries(scope).every(([key, value]) => row[key] == null || sameId(row[key], value)) &&
    (seated ? row.groupId != null && !sameId(row.groupId, '0') : row.groupId == null || sameId(row.groupId, '0')));
  if (seated) await requireTableIds(context, scope, list.map(row => entityId(row.groupId, '桌席 ID')));
  return { data: { ...data, list }, summary: { activityId, resourceId, page, size, seated, total, count, rowCount: list.length } };
}

export async function readResourceAllocation(context, identity, { activityId, registrationId, registrationStatus = 1 }) {
  await readActivity(context, identity, activityId);
  await requireSelectedRegistrations(context, identity, { activityId, registrationIds: [registrationId], registrationStatus });
  const { shId } = identity;
  const raw = await adminReadData(context, 'get', '/banquet/signUserAllocateResource', { shId, activityId, signUserId: registrationId });
  const data = listRows(raw ?? [], row => sameId(row.shId, shId) && sameId(row.activityId, activityId) &&
    (row.signUserId == null || sameId(row.signUserId, registrationId)));
  return { data, summary: { activityId, registrationId, registrationStatus, ...resourceAllocationSummary(data) } };
}

function readLink(value) {
  if (value == null || value === '' || value === 0 || value === '0') return null;
  if (typeof value === 'string') return value;
  if (Number.isSafeInteger(value) && value > 0) return String(value);
  fail('资源引导链接响应无效', 'RESPONSE_INVALID');
}

export async function readResourceEditState(context, identity, scope, { changingAgenda = false } = {}) {
  await readActivity(context, identity, scope.activityId);
  const { data, summary } = await fetchResourceDetail(context, identity, scope);
  const { resourceName, agendaId, resourceLink, updateTime, ...resource } = data.resource;
  const name = resourceName ?? '';
  if (typeof name !== 'string') fail('资源分配名称响应无效', 'RESPONSE_INVALID');
  const detail = { ...data, resource };
  if (changingAgenda) delete detail.agendaTitle;
  return { resourceName: name, agendaId: summary.agendaId, resourceLink: readLink(resourceLink), resourceSha256: hash(detail) };
}

export function resourceEditPayload(shId, { activityId, resourceId }, { resourceName, agendaId, resourceLink }) {
  return { shId, activityId, id: resourceId, resourceName, agendaId: agendaId ?? '0', resourceLink: resourceLink ?? 0 };
}

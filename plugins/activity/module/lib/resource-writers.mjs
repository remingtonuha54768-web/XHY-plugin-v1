// Native resource & table write engines for activity@2.0.0 (reusing zero-dep handler helpers).
import { adminReadData, adminWrite, fail, hash, id, readActivity } from './admin-client.mjs';
import {
  fetchResourceDetail,
  readAgendas,
  readAllResourceTables,
  readResourceDetail,
  readResourceEditState,
  readResourceTable,
  resourceEditPayload,
} from './registration-inspect.mjs';
import tableUpdateHelper from '../handlers/activity-registration-inspect/table-update.cjs';
import tableOrderHelper from '../handlers/activity-registration-inspect/table-order.cjs';
import unallocatedSeatHelper from '../handlers/activity-registration-inspect/unallocated-seat.cjs';
import resourceDisplayHelper from '../handlers/activity-registration-inspect/resource-display.cjs';
import resourceNameHelper from '../handlers/activity-registration-inspect/resource-name.cjs';
import resourceAssociationsHelper from '../handlers/activity-registration-inspect/resource-associations.cjs';
import resourceLocationHelper from '../handlers/activity-registration-inspect/resource-location.cjs';

const { matchesCapacity, matchesName } = tableUpdateHelper;
const { sameOrder, orderAfterMove, matchesTableOrder } = tableOrderHelper;
const { matchesUnallocatedSeat } = unallocatedSeatHelper;
const { display, groupVisibility } = resourceDisplayHelper;
const { matchesResourceName, resourceReferences } = resourceNameHelper;
const { sameAssociations, changedFields, matchesResourceAssociations } = resourceAssociationsHelper;
const { sameLocation, matchesResourceLocation } = resourceLocationHelper;

// ── Table capacity / name ────────────────────────────────────────────────────

async function readTableState(context, identity, scope, field) {
  const { table, seatNum, summary } = await readResourceTable(context, identity, scope);
  const otherFields = { ...table };
  delete otherFields[field];
  delete otherFields.updateTime;
  const state = {
    seatNum,
    resourceSeatNum: summary.seatNum,
    customerNum: summary.customerNum,
    tableCount: summary.total,
    memberCount: (table.users ?? []).length,
    tableSha256: hash(otherFields),
  };
  if (field === 'tableName') {
    const tableName = table.tableName ?? '';
    if (typeof tableName !== 'string') fail('桌席名称响应无效', 'RESPONSE_INVALID');
    state.tableName = tableName;
  }
  return { table, state };
}

async function updateTableField(context, identity, args, { label, field, expectedArg, targetKey, matches }) {
  const { activityId, resourceId, tableId } = args;
  const value = args[field];
  const scope = { activityId, resourceId, tableId };
  const { table, state: before } = await readTableState(context, identity, scope, field);
  const previous = before[field];
  if (previous !== args[expectedArg]) fail(`当前${label}与输入的预期原值不符`, 'READBACK_MISMATCH');
  if (previous === value) fail(`${label}已符合目标值`, 'INVALID_INPUT');
  const plan = { ...scope, before, [targetKey]: value };
  const payload = { ...table, shId: identity.shId, activityId, resourceId, id: tableId, [field]: value };
  await adminWrite(context, 'json', '/banquet/updateTable', payload);
  const { state: after } = await readTableState(context, identity, scope, field);
  if (!matches(plan, after)) fail(`${label}写入后回查核验未通过`, 'READBACK_MISMATCH');
  const summary = field === 'tableName'
    ? {
        activityId, resourceId, tableId,
        previouslyNamed: previous !== '', named: value !== '',
        seatNum: after.seatNum, resourceSeatNum: after.resourceSeatNum, memberCount: after.memberCount, verified: true,
      }
    : {
        activityId, resourceId, tableId,
        previousSeatNum: previous, seatNum: value,
        resourceSeatNum: after.resourceSeatNum, memberCount: after.memberCount, verified: true,
      };
  return { plan, after, summary };
}

export function updateTableCapacity(context, identity, args) {
  return updateTableField(context, identity, args, {
    label: '桌席容量', field: 'seatNum', expectedArg: 'expectedSeatNum', targetKey: 'expectedAfterSeatNum', matches: matchesCapacity,
  });
}

export function updateTableName(context, identity, args) {
  return updateTableField(context, identity, args, {
    label: '桌席名称', field: 'tableName', expectedArg: 'expectedTableName', targetKey: 'expectedAfterTableName', matches: matchesName,
  });
}

// ── Table order ──────────────────────────────────────────────────────────────

async function readTableOrderState(context, identity, scope) {
  const { list, seatNum, customerNum } = await readAllResourceTables(context, identity, scope);
  const sortOrders = list.map(({ sortOrder }) => {
    const value = typeof sortOrder === 'string' && /^[0-9]+$/.test(sortOrder) ? Number(sortOrder) : sortOrder;
    if (!Number.isSafeInteger(value) || value < 1) fail('资源桌席组号无效', 'RESPONSE_INVALID');
    return value;
  });
  if (sortOrders.some((value, index) => index > 0 && value <= sortOrders[index - 1])) {
    fail('资源桌席组号未按唯一顺序返回', 'RESPONSE_INVALID');
  }
  const tables = list.map(({ sortOrder, updateTime, ...fields }) => fields)
    .sort((left, right) => left.id.localeCompare(right.id));
  return { tableIds: list.map(row => row.id), sortOrders, seatNum, customerNum, tablesSha256: hash(tables) };
}

export async function updateTableOrder(context, identity, args) {
  const { activityId, resourceId, tableId, expectedTableIds, position } = args;
  const scope = { activityId, resourceId, tableId };
  const before = await readTableOrderState(context, identity, scope);
  const previousPosition = before.tableIds.indexOf(tableId) + 1;
  const tableCount = before.tableIds.length;
  if (!previousPosition) fail('指定资源中找不到该桌席', 'SCOPE_MISMATCH');
  if (!sameOrder(before.tableIds, expectedTableIds)) fail('当前桌席组顺序与输入的预期顺序不符', 'READBACK_MISMATCH');
  if (position > tableCount) fail('目标位置超出资源桌席范围', 'INVALID_INPUT');
  if (position === previousPosition) fail('桌席已在目标位置', 'INVALID_INPUT');
  const expectedAfterTableIds = orderAfterMove(before.tableIds, tableId, position);
  const plan = { ...scope, before, position, expectedAfterTableIds };
  await adminWrite(context, 'form', '/banquet/table/move', { shId: identity.shId, resourceId, groupId: tableId, sortOrder: position });
  const after = await readTableOrderState(context, identity, scope);
  if (!matchesTableOrder(plan, after)) fail('桌席组顺序写入后回查核验未通过', 'READBACK_MISMATCH');
  return {
    plan,
    after,
    summary: { activityId, resourceId, tableId, previousPosition, position, tableCount, verified: true },
  };
}

// ── Unallocated seat ─────────────────────────────────────────────────────────

async function readUnallocatedSeatState(context, identity, scope) {
  const { data } = await readResourceDetail(context, identity, scope);
  const { unallocatedSeat: stored, updateTime, ...otherFields } = data.resource;
  const unallocatedSeat = stored ?? '';
  if (typeof unallocatedSeat !== 'string') fail('未分配提示响应无效', 'RESPONSE_INVALID');
  return { unallocatedSeat, resourceSha256: hash({ ...data, resource: otherFields }) };
}

export async function updateUnallocatedSeat(context, identity, args) {
  const { activityId, resourceId, expectedUnallocatedSeat, unallocatedSeat } = args;
  const scope = { activityId, resourceId };
  const before = await readUnallocatedSeatState(context, identity, scope);
  if (before.unallocatedSeat !== expectedUnallocatedSeat) fail('当前未分配提示与输入的预期原值不符', 'READBACK_MISMATCH');
  if (before.unallocatedSeat === unallocatedSeat) fail('未分配提示已符合目标值', 'INVALID_INPUT');
  const plan = { ...scope, before, expectedAfterUnallocatedSeat: unallocatedSeat };
  await adminWrite(context, 'form', '/banquet/updateUnallocatedSeat', { shId: identity.shId, resourceId, unallocatedSeat });
  const after = await readUnallocatedSeatState(context, identity, scope);
  if (!matchesUnallocatedSeat(plan, after)) fail('未分配提示写入后回查核验未通过', 'READBACK_MISMATCH');
  return {
    plan,
    after,
    summary: {
      activityId, resourceId,
      previouslyConfigured: before.unallocatedSeat !== '',
      configured: unallocatedSeat !== '',
      verified: true,
    },
  };
}

// ── Resource display / group-visibility ──────────────────────────────────────

function readFlag(value, fallback, field) {
  if (value == null) return fallback;
  if ([true, 1, '1'].includes(value)) return true;
  if ([false, 0, '0'].includes(value)) return false;
  fail('资源展示设置 ' + field + ' 响应无效', 'RESPONSE_INVALID');
}

async function readResourceFlagsState(context, identity, scope, operation) {
  await readActivity(context, identity, scope.activityId);
  const { data } = await fetchResourceDetail(context, identity, scope);
  const { updateTime, ...resource } = data.resource;
  const settings = {};
  for (const [field, fallback] of Object.entries(operation.defaults)) {
    settings[field] = readFlag(resource[field], fallback, field);
    delete resource[field];
  }
  return { settings, resourceSha256: hash({ ...data, resource }) };
}

async function updateResourceFlags(context, identity, args, operation, encode) {
  const { activityId, resourceId, setting, expectedValue, value } = args;
  const scope = { activityId, resourceId };
  const before = await readResourceFlagsState(context, identity, scope, operation);
  const previousValue = before.settings[setting];
  if (previousValue !== expectedValue) fail('当前资源设置与输入的预期原值不符', 'READBACK_MISMATCH');
  if (previousValue === value) fail('资源设置已符合目标值', 'INVALID_INPUT');
  const changes = operation.changes(setting, value);
  const expectedAfter = { ...before.settings, ...changes };
  const plan = { ...scope, setting, before, expectedAfter };
  const payload = { shId: identity.shId, id: resourceId, ...changes, [setting]: encode(value) };
  await adminWrite(context, 'form', '/banquet/updateResource', payload);
  const after = await readResourceFlagsState(context, identity, scope, operation);
  if (!operation.matches(plan, after)) fail('资源设置写入后回查核验未通过', 'READBACK_MISMATCH');
  return {
    plan,
    after,
    summary: { activityId, resourceId, setting, previousValue, settings: expectedAfter, verified: true },
  };
}

export function updateResourceDisplay(context, identity, args) {
  return updateResourceFlags(context, identity, args, display, Number);
}

export function updateGroupVisibility(context, identity, args) {
  return updateResourceFlags(context, identity, args, groupVisibility, v => v);
}

// ── Resource name ────────────────────────────────────────────────────────────

export async function updateResourceName(context, identity, args) {
  const { activityId, resourceId, expectedResourceName, resourceName } = args;
  const scope = { activityId, resourceId };
  const before = await readResourceEditState(context, identity, scope);
  if (before.resourceName !== expectedResourceName) fail('当前资源名称与输入的预期原值不符', 'READBACK_MISMATCH');
  if (before.resourceName === resourceName) fail('资源名称已符合目标值', 'INVALID_INPUT');
  const plan = { ...scope, before, expectedAfterResourceName: resourceName };
  const payload = resourceEditPayload(identity.shId, scope, { ...before, resourceName });
  await adminWrite(context, 'form', '/banquet/updateResource', payload);
  const after = await readResourceEditState(context, identity, scope);
  if (!matchesResourceName(plan, after)) fail('资源名称写入后回查核验未通过', 'READBACK_MISMATCH');
  return {
    plan,
    after,
    summary: { activityId, resourceId, ...resourceReferences(after), verified: true },
  };
}

// ── Resource associations ────────────────────────────────────────────────────

export async function updateResourceAssociations(context, identity, args) {
  const { activityId, resourceId, expectedAssociations, changes } = args;
  const scope = { activityId, resourceId };
  const expectedAfterAssociations = { ...expectedAssociations, ...changes };
  const changed = changedFields(expectedAssociations, expectedAfterAssociations);
  const changingAgenda = changed.includes('agendaId');
  const before = await readResourceEditState(context, identity, scope, { changingAgenda });
  if (!sameAssociations(before, expectedAssociations)) fail('当前资源关联与输入的预期原值不符', 'READBACK_MISMATCH');
  if (!changed.length) fail('资源关联已符合目标值', 'INVALID_INPUT');
  if (expectedAfterAssociations.agendaId !== null && expectedAfterAssociations.agendaId !== before.agendaId) {
    const agendas = await readAgendas(context, identity, activityId);
    if (!agendas.some(agenda => agenda.id === expectedAfterAssociations.agendaId)) {
      fail('目标环节不在当前活动的可选环节中', 'SCOPE_MISMATCH');
    }
  }
  if (expectedAfterAssociations.resourceLink !== null && expectedAfterAssociations.resourceLink !== before.resourceLink) {
    const article = await adminReadData(context, 'get', `/infoApp/article/${expectedAfterAssociations.resourceLink}/detail`, {
      shId: identity.shId,
    });
    if (article?.shId == null || article?.id == null ||
      id(article.shId) !== identity.shId || id(article.id) !== expectedAfterAssociations.resourceLink) {
      fail('目标文章的协会或文章 ID 不匹配', 'SCOPE_MISMATCH');
    }
  }
  const plan = { ...scope, before, expectedAfterAssociations };
  const payload = resourceEditPayload(identity.shId, scope, { ...before, ...expectedAfterAssociations });
  await adminWrite(context, 'form', '/banquet/updateResource', payload);
  const after = await readResourceEditState(context, identity, scope, { changingAgenda });
  if (!matchesResourceAssociations(plan, after)) fail('资源关联写入后回查核验未通过', 'READBACK_MISMATCH');
  return {
    plan,
    after,
    summary: { activityId, resourceId, ...resourceReferences(after), changedFields: changed, verified: true },
  };
}

// ── Resource location ────────────────────────────────────────────────────────

function readCoordinate(value, limit) {
  if (value == null || value === '') return null;
  const coordinate = typeof value === 'string' && /^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value) ? Number(value) : value;
  if (!Number.isFinite(coordinate) || Math.abs(coordinate) > limit) fail('资源经纬度响应无效', 'RESPONSE_INVALID');
  return coordinate === 0 ? 0 : coordinate;
}

async function readResourceLocationState(context, identity, scope) {
  await readActivity(context, identity, scope.activityId);
  const { data } = await fetchResourceDetail(context, identity, scope);
  const { latitude, longitude, updateTime, ...resource } = data.resource;
  const lat = readCoordinate(latitude, 90);
  const lng = readCoordinate(longitude, 180);
  if ((lat === null) !== (lng === null)) fail('资源详情的经纬度不完整', 'RESPONSE_INVALID');
  return { location: lat === null ? null : { latitude: lat, longitude: lng }, resourceSha256: hash({ ...data, resource }) };
}

export async function updateResourceLocation(context, identity, args) {
  const { activityId, resourceId, expectedLocation, location } = args;
  const scope = { activityId, resourceId };
  const before = await readResourceLocationState(context, identity, scope);
  if (!sameLocation(before.location, expectedLocation)) fail('当前资源定位与输入的预期原值不符', 'READBACK_MISMATCH');
  if (sameLocation(before.location, location)) fail('资源定位已符合目标值', 'INVALID_INPUT');
  const payload = {
    shId: identity.shId,
    id: resourceId,
    latitude: location?.latitude ?? '',
    longitude: location?.longitude ?? '',
  };
  const plan = { ...scope, before, expectedAfterLocation: location };
  await adminWrite(context, 'form', '/banquet/updateResource', payload);
  const after = await readResourceLocationState(context, identity, scope);
  if (!matchesResourceLocation(plan, after)) fail('资源定位写入后回查核验未通过', 'READBACK_MISMATCH');
  return {
    plan,
    after,
    summary: {
      activityId, resourceId,
      previouslyLocated: before.location !== null,
      located: location !== null,
      verified: true,
    },
  };
}

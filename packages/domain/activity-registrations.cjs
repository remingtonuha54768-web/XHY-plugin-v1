'use strict';
const {id} = require('../core/values.cjs');
const {failure} = require('../core/transport/read.cjs');
const {lockTarget} = require('./admin-transaction.cjs');

const list = {contractId: 'admin.activity.participants.list.v1', method: 'json', endpoint: '/activity_user/list', effect: 'read'};
const detail = {contractId: 'admin.activity.detail.inspect.v1', method: 'get',
  endpoint: '/activity/{id}/detailV3', pathParameter: 'id', effect: 'read'};
// Keep the existing per-registration lock key shared by activity writers.
const registrationLock = 'activity.registrations.note.update';

async function readActivity(client, activityId) {
  const result = await client.request(detail, {shId: client.identity.shId, id: activityId});
  const activity = result?.activity;
  if (!activity || typeof activity !== 'object' || Array.isArray(activity) ||
      activity.id == null || id(activity.id) !== activityId ||
      activity.shId == null || id(activity.shId) !== client.identity.shId) {
    throw failure('SCOPE_MISMATCH', '活动 ID 或所属协会不匹配', true);
  }
  return activity;
}

async function findRegistrations(client, {activityId, registrationStatus}, registrationIds, {responseStatuses = [registrationStatus]} = {}) {
  const params = {shId: client.identity.shId, activityId, page: 1, size: 100, keyword: '', registrationStatus, searchCondition: []};
  const statuses = responseStatuses.flatMap(status => [status, String(status)]);
  const wanted = new Set(registrationIds);
  const rows = new Map();
  let total;
  for (;;) {
    const data = await client.request(list, params);
    const count = Number(data?.total);
    const remaining = Math.max(0, count - (params.page - 1) * params.size);
    if (!Array.isArray(data?.list) || !/^\d+$/.test(String(data.total)) || !Number.isSafeInteger(count) ||
        (total !== undefined && total !== count) || data.list.length > Math.min(params.size, remaining)) {
      throw failure('RESPONSE_INVALID', '报名分页响应或总数不一致', true);
    }
    total = count;
    for (const row of data.list) {
      const registrationId = id(row.id, '报名记录 ID');
      if (!wanted.has(registrationId)) continue;
      if (rows.has(registrationId)) throw failure('RESPONSE_INVALID', '报名记录 ID 重复', true);
      if (!statuses.includes(row.registrationStatus) ||
          (row.activityId != null && id(row.activityId) !== activityId) ||
          (row.shId != null && id(row.shId) !== client.identity.shId)) {
        throw failure('SCOPE_MISMATCH', '报名记录归属或状态不符', true);
      }
      rows.set(registrationId, row);
    }
    if (rows.size === wanted.size || params.page * params.size >= total) return rows;
    if (data.list.length !== params.size) throw failure('RESPONSE_INVALID', '报名分页提前结束', true);
    params.page++;
  }
}

function requireRegistration(rows, registrationId) {
  if (!rows.has(registrationId)) throw failure('SCOPE_MISMATCH', '指定活动和报名状态中找不到记录 ' + registrationId, true);
  return rows.get(registrationId);
}

function lockRegistrations(identity, registrationIds, deps) {
  const releases = [];
  const release = () => {
    for (const unlock of releases.reverse()) unlock();
  };
  try {
    for (const registrationId of [...registrationIds].sort()) {
      releases.push(lockTarget(registrationLock, identity, registrationId, deps));
    }
  } catch (error) {
    release();
    throw error;
  }
  return release;
}

module.exports = {readActivity, findRegistrations, requireRegistration, lockRegistrations};

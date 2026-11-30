'use strict';

const {hash} = require('../core/values.cjs');
const {failure} = require('../core/transport/read.cjs');
const {readActivity} = require('./activity-registrations.cjs');
const {fetchResourceDetail} = require('./activity-registration-inspect.cjs');

function readLink(value) {
  if (value == null || value === '' || value === 0 || value === '0') return null;
  if (typeof value === 'string') return value;
  if (Number.isSafeInteger(value) && value > 0) return String(value);
  throw failure('RESPONSE_INVALID', '资源引导链接响应无效', true);
}

async function readResourceEditState(client, scope, {changingAgenda = false} = {}) {
  await readActivity(client, scope.activityId);
  const {data, summary} = await fetchResourceDetail(client, scope);
  const {resourceName, agendaId, resourceLink, updateTime, ...resource} = data.resource;
  const name = resourceName ?? '';
  if (typeof name !== 'string') throw failure('RESPONSE_INVALID', '资源分配名称响应无效', true);
  const detail = {...data, resource};
  if (changingAgenda) delete detail.agendaTitle;
  return {resourceName: name, agendaId: summary.agendaId, resourceLink: readLink(resourceLink),
    resourceSha256: hash(detail)};
}

function resourceEditPayload(shId, {activityId, resourceId}, {resourceName, agendaId, resourceLink}) {
  return {shId, activityId, id: resourceId, resourceName, agendaId: agendaId ?? '0', resourceLink: resourceLink ?? 0};
}

module.exports = {readResourceEditState, resourceEditPayload};

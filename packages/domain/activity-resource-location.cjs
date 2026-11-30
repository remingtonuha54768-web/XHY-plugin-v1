'use strict';

const Ajv = require('ajv/dist/2020').default;
const {hash} = require('../core/values.cjs');
const {failure} = require('../core/transport/read.cjs');
const {openAdmin, newReportPath, lockTarget, loadReceipt, receipt, commit} = require('./admin-transaction.cjs');
const {readActivity} = require('./activity-registrations.cjs');
const {fetchResourceDetail} = require('./activity-registration-inspect.cjs');
const {sameLocation, matchesResourceLocation} = require('../../plugins/activity/module/handlers/activity-registration-inspect/resource-location.cjs');

const capabilityId = 'activity.resources.location.update';
const save = {contractId: 'admin.activity.resources.location.update.v1', method: 'form',
  endpoint: '/banquet/updateResource', effect: 'write'};
const validate = new Ajv({strict: true, ownProperties: true})
  .compile(require('../../plugins/activity/module/schemas/registration.resource-location-update.input.json'));

function readCoordinate(value, limit) {
  if (value == null || value === '') return null;
  const coordinate = typeof value === 'string' && /^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value) ? Number(value) : value;
  if (!Number.isFinite(coordinate) || Math.abs(coordinate) > limit) {
    throw failure('RESPONSE_INVALID', '资源经纬度响应无效', true);
  }
  return coordinate === 0 ? 0 : coordinate;
}

async function readState(client, scope) {
  await readActivity(client, scope.activityId);
  const {data} = await fetchResourceDetail(client, scope);
  const {latitude, longitude, updateTime, ...resource} = data.resource;
  const lat = readCoordinate(latitude, 90);
  const lng = readCoordinate(longitude, 180);
  if ((lat === null) !== (lng === null)) {
    throw failure('RESPONSE_INVALID', '资源详情的经纬度不完整', true);
  }
  return {location: lat === null ? null : {latitude: lat, longitude: lng}, resourceSha256: hash({...data, resource})};
}

async function observe(client, plan) {
  const after = await readState(client, plan);
  return {verified: matchesResourceLocation(plan, after), after};
}

async function updateResourceLocation(input, outFile, {submit = false, inputSha256, ...deps} = {}) {
  if (!validate(input)) throw failure('INVALID_INPUT', '资源定位修改输入无效', false);
  const {activityId, resourceId, expectedLocation, location} = input.args;
  const scope = {activityId, resourceId};
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const release = submit ? lockTarget('activity.resources.unallocated-seat.update', client.identity, resourceId, deps) : () => {};
  try {
    const before = await readState(client, scope);
    if (!sameLocation(before.location, expectedLocation)) {
      throw failure('READBACK_MISMATCH', '当前资源定位与输入的预期原值不符', false);
    }
    if (sameLocation(before.location, location)) throw failure('INVALID_INPUT', '资源定位已符合目标值', false);
    const payload = {shId: client.identity.shId, id: resourceId, latitude: location?.latitude ?? '', longitude: location?.longitude ?? ''};
    const plan = {...scope, before, expectedAfterLocation: location};
    const report = await commit(out, receipt(capabilityId, client.identity, plan, inputSha256), submit,
      () => client.request(save, payload), () => observe(client, plan));
    return {status: report.status, out, ...scope, previouslyLocated: before.location !== null, located: location !== null};
  } finally {
    release();
  }
}

async function verifyResourceLocation(reportFile, deps) {
  const {identity, plan} = loadReceipt(reportFile, capabilityId);
  const {activityId, resourceId} = plan;
  const client = openAdmin({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId}}, deps);
  const {verified, after} = await observe(client, plan);
  return {activityId, resourceId, located: after.location !== null, verified};
}

module.exports = {updateResourceLocation, verifyResourceLocation};

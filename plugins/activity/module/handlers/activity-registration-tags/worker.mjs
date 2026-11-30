// Native isolated handler for activity.tags.list & activity.registrations.tags.{add,remove} (activity@2.0.0).
import {
  adminReadData,
  adminWrite,
  commitJsonReport,
  fail,
  findRegistrations,
  hash,
  id,
  inputHash,
  parseSelector,
  readActivity,
  requireRegistration,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

async function readTags(context, identity, activityId) {
  const activity = await readActivity(context, identity, activityId);
  const activityType = id(activity.activityType, '活动类型');
  const tagType = ['4', '5'].includes(activityType) ? 3 : 2;
  const { shId } = identity;
  const data = await adminReadData(context, 'get', '/activityTag/list', { shId, type: tagType });
  if (!Array.isArray(data)) fail('活动标签响应不是数组', 'RESPONSE_INVALID');
  const seen = new Set();
  const tags = data.map(row => {
    if (row?.shId == null || id(row.shId) !== shId || ![tagType, String(tagType)].includes(row.type)) {
      fail('标签所属协会或活动标签类型不符', 'SCOPE_MISMATCH');
    }
    const tagId = id(row.id, '活动标签 ID');
    if (tagId === '0' || seen.has(tagId) || typeof row.tagName !== 'string') {
      fail('活动标签结构不符或 ID 重复', 'RESPONSE_INVALID');
    }
    seen.add(tagId);
    return { id: tagId, tagName: row.tagName, jobId: row.jobId == null ? null : id(row.jobId, '绑定职务 ID') };
  });
  return { tagType, tags };
}

function normalizeIds(value, label) {
  const values = value ?? [];
  if (!Array.isArray(values)) fail(label + '不是数组', 'RESPONSE_INVALID');
  const normalized = values.map(v => id(v, label));
  if (normalized.includes('0') || new Set(normalized).size !== normalized.length) {
    fail(label + '包含无效或重复 ID', 'RESPONSE_INVALID');
  }
  return normalized.sort();
}

function snapshot(row) {
  return {
    tagIds: normalizeIds(row.tagIds, '报名标签'),
    preserved: {
      registrationStatus: String(row.registrationStatus),
      checkStatus: row.checkStatus ?? null,
      checkTime: row.checkTime ?? null,
      adminNote: row.adminNote ?? null,
      agendaIds: normalizeIds(row.agendaIds, '报名环节'),
      suId: row.suId == null ? null : id(row.suId, '报名配置 ID'),
    },
  };
}

function desiredTags(tagIds, tagId, isAdd) {
  const desired = new Set(tagIds);
  if (isAdd) desired.add(tagId);
  else desired.delete(tagId);
  return [...desired].sort();
}

export async function list(input, _config, context = {}) {
  const selector = parseSelector(input);
  const identity = await resolveAssociationIdentity(context, selector);
  const { activityId } = input.args;
  const { tagType, tags } = await readTags(context, identity, activityId);
  const capabilityId = 'activity.tags.list';
  const summary = { activityId, tagType, tagCount: tags.length };
  const report = {
    schemaVersion: 1,
    capabilityId,
    status: 'complete',
    identity,
    inputSha256: inputHash(input),
    summary,
    result: tags,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-registration-tags-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId,
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity,
    data: { ...summary, reportFile, reportSha256 },
  };
}

async function runChange(operation, input, context) {
  const isAdd = operation === 'add';
  const capabilityId = isAdd ? 'activity.registrations.tags.add' : 'activity.registrations.tags.remove';
  const endpoint = isAdd ? '/activityTag/batchAddTags' : '/activityTag/batchDeleteTags';
  const selector = parseSelector(input);
  const identity = await resolveAssociationIdentity(context, selector);
  const { activityId, tagId, registrationStatus = 1, targets } = input.args;
  const registrationIds = targets.map(target => target.registrationId);
  if (new Set(registrationIds).size !== registrationIds.length) fail('报名记录 ID 不能重复', 'INVALID_INPUT');

  const scope = { activityId, registrationStatus };
  const rows = await findRegistrations(context, identity, scope, registrationIds);
  const original = targets.map(({ registrationId, expectedTagIds }) => {
    const before = snapshot(requireRegistration(rows, registrationId));
    if (hash(before.tagIds) !== hash([...expectedTagIds].sort())) {
      fail('报名当前标签与预期原值不符：' + registrationId, 'READBACK_MISMATCH');
    }
    return { registrationId, before };
  });
  const writeIds = original.filter(row => row.before.tagIds.includes(tagId) !== isAdd)
    .map(row => row.registrationId);
  if (!writeIds.length) fail('所有报名已符合目标标签状态', 'INVALID_INPUT');

  const { tagType, tags } = await readTags(context, identity, activityId);
  if (!tags.some(tag => tag.id === tagId)) fail('目标标签不在本协会对应的活动标签列表中', 'SCOPE_MISMATCH');

  const plan = { ...scope, operation, tagId, tagType, targets: original, writeIds };
  await adminWrite(context, 'json', endpoint, {
    shId: identity.shId,
    tagId,
    signUserIds: writeIds,
  });

  const afterRows = await findRegistrations(context, identity, plan, registrationIds);
  const registrations = plan.targets.map(({ registrationId, before }) => {
    const row = afterRows.get(registrationId);
    if (!row) return { registrationId, found: false, tagIds: null, otherFieldsMatched: false, verified: false };
    const actual = snapshot(row);
    const otherFieldsMatched = hash(actual.preserved) === hash(before.preserved);
    const expected = desiredTags(before.tagIds, plan.tagId, isAdd);
    return {
      registrationId, found: true, tagIds: actual.tagIds, otherFieldsMatched,
      verified: otherFieldsMatched && hash(actual.tagIds) === hash(expected),
    };
  });
  if (!registrations.every(row => row.verified)) fail('活动标签变更写入后回查核验未通过', 'READBACK_MISMATCH');

  const report = {
    schemaVersion: 1,
    capabilityId,
    status: 'verified',
    identity,
    inputSha256: inputHash(input),
    plan,
    after: { registrations },
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-registration-tags-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId,
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    data: {
      activityId,
      tagType,
      tagId,
      registrationIds,
      updatedCount: writeIds.length,
      verified: true,
      reportFile,
      reportSha256,
    },
  };
}

export const add = (input, _config, context = {}) => runChange('add', input, context);
export const remove = (input, _config, context = {}) => runChange('remove', input, context);

// Native isolated handler for activity.registrations.reminder.update (activity@2.0.0).
import {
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

const capabilityId = 'activity.registrations.reminder.update';

function referenceIds(value, label) {
  if (value == null) return [];
  if (!Array.isArray(value)) fail(label + '不是数组', 'RESPONSE_INVALID');
  return value.map(v => id(v, label)).sort();
}

function snapshot(row) {
  if (typeof row.reminder !== 'string') fail('报名缺少可核验的温馨提示字段', 'RESPONSE_INVALID');
  const preserved = {
    registrationStatus: String(row.registrationStatus),
    checkStatus: row.checkStatus ?? null,
    checkTime: row.checkTime ?? null,
    adminNote: row.adminNote ?? null,
    agendaIds: referenceIds(row.agendaIds, '报名环节 ID'),
    tagIds: referenceIds(row.tagIds, '活动标签 ID'),
    suId: row.suId == null ? null : id(row.suId, '报名配置 ID'),
  };
  return { reminder: row.reminder, preservedSha256: hash(preserved) };
}

export async function update(input, _config, context = {}) {
  const selector = parseSelector(input);
  const { activityId, registrationStatus = 1, targets, reminder } = input.args;
  const registrationIds = targets.map(target => target.registrationId);
  if (new Set(registrationIds).size !== registrationIds.length) fail('报名记录 ID 不能重复', 'INVALID_INPUT');

  const identity = await resolveAssociationIdentity(context, selector);
  await readActivity(context, identity, activityId);
  const scope = { activityId, registrationStatus };
  const rows = await findRegistrations(context, identity, scope, registrationIds);
  const original = targets.map(({ registrationId, expectedReminder }) => {
    const before = snapshot(requireRegistration(rows, registrationId));
    if (before.reminder !== expectedReminder) {
      fail('报名温馨提示与预期原值不符：' + registrationId, 'READBACK_MISMATCH');
    }
    return { registrationId, before };
  });
  const writeIds = original.filter(target => target.before.reminder !== reminder).map(target => target.registrationId);
  if (!writeIds.length) fail('所有目标报名的提示已符合目标值', 'INVALID_INPUT');

  const plan = { ...scope, targets: original, reminder, writeIds };
  await adminWrite(context, 'form', '/activity_user/updateReminder', {
    shId: identity.shId,
    id: writeIds.join(','),
    reminder,
  });

  const afterRows = await findRegistrations(context, identity, plan, registrationIds);
  const registrations = plan.targets.map(({ registrationId, before }) => {
    const row = afterRows.get(registrationId);
    if (!row) {
      return { registrationId, found: false, reminder: null, reminderMatched: false, preservedMatched: false, verified: false };
    }
    const actual = snapshot(row);
    const reminderMatched = actual.reminder === plan.reminder;
    const preservedMatched = actual.preservedSha256 === before.preservedSha256;
    return {
      registrationId, found: true, reminder: actual.reminder, reminderMatched, preservedMatched,
      verified: reminderMatched && preservedMatched,
    };
  });
  if (!registrations.every(row => row.verified)) fail('温馨提示写入后回查核验未通过', 'READBACK_MISMATCH');

  const report = {
    schemaVersion: 1,
    capabilityId,
    status: 'verified',
    identity,
    inputSha256: inputHash(input),
    plan,
    after: { registrations },
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-registration-reminder-report.json', report);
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
      registrationIds,
      updatedCount: writeIds.length,
      verified: true,
      reportFile,
      reportSha256,
    },
  };
}

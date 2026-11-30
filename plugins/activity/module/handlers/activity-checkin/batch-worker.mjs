// Native isolated handler for activity.checkin.batch.update (activity@2.0.0).
import {
  adminWrite,
  commitJsonReport,
  fail,
  findRegistrations,
  inputHash,
  parseSelector,
  requireRegistration,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

const capabilityId = 'activity.checkin.batch.update';

function snapshot(row, registrationId) {
  if (![0, 1, 2, '0', '1', '2'].includes(row.checkStatus) ||
    (row.adminNote !== null && typeof row.adminNote !== 'string')) {
    fail('签到状态或管理员备注结构无效：' + registrationId, 'RESPONSE_INVALID');
  }
  return {
    registrationId,
    checkStatus: Number(row.checkStatus),
    adminNote: row.adminNote,
    checkTime: row.checkTime ?? null,
  };
}

async function observe(context, identity, plan) {
  const rows = await findRegistrations(context, identity, plan, plan.registrationIds);
  const registrations = plan.before.map(original => {
    const row = rows.get(original.registrationId);
    if (!row) return { registrationId: original.registrationId, found: false, verified: false };
    const state = snapshot(row, original.registrationId);
    const noteMatched = state.adminNote === original.adminNote;
    return { ...state, found: true, noteMatched, verified: state.checkStatus === 1 && noteMatched };
  });
  return { verified: registrations.every(row => row.verified), after: { registrations } };
}

export async function batchCheckin(input, _config, context = {}) {
  const selector = parseSelector(input);
  const { activityId, registrationIds } = input.args;
  const identity = await resolveAssociationIdentity(context, selector);
  const plan = { ...input.args, registrationStatus: 1 };

  const rows = await findRegistrations(context, identity, plan, registrationIds);
  plan.before = registrationIds.map(registrationId => snapshot(requireRegistration(rows, registrationId), registrationId));
  if (plan.before.some(row => row.checkStatus !== 0)) {
    fail('批量代签到要求所有目标当前均未签到', 'READBACK_MISMATCH');
  }

  await adminWrite(context, 'form', '/activity_user/batchUpdateCheckStatus', {
    shId: identity.shId,
    ids: registrationIds.join(','),
  });
  const { verified, after } = await observe(context, identity, plan);
  if (!verified) fail('批量签到写入后回查核验未通过', 'READBACK_MISMATCH');

  const report = {
    schemaVersion: 1,
    capabilityId,
    status: 'verified',
    identity,
    inputSha256: inputHash(input),
    plan,
    after,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-batch-checkin-report.json', report);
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
      verified: true,
      reportFile,
      reportSha256,
    },
  };
}

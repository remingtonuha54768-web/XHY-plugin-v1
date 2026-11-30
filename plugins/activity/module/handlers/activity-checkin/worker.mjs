// Native isolated handler for activity.checkin.update (activity@2.0.0).
import {
  adminReadData,
  adminWrite,
  checkId,
  commitJsonReport,
  fail,
  parseSelector,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

async function findParticipantRow(context, identity, activityId, registrationId) {
  const data = await adminReadData(context, 'json', '/activity_user/list', {
    shId: identity.shId,
    activityId,
    page: 1,
    size: 100,
    keyword: '',
    registrationStatus: 1,
    searchCondition: [],
  });
  const row = (data?.list || []).find(x => String(x.id) === registrationId);
  if (!row) fail('参会者列表找不到记录：' + registrationId, 'SCOPE_MISMATCH');
  return row;
}

export async function update(input, _config, context = {}) {
  const selector = parseSelector(input);
  const a = input?.args;
  const activityId = checkId(a?.activityId, 'args.activityId');
  const registrationId = checkId(a?.id, 'args.id');
  const checkStatus = Number(a?.checkStatus);
  if (![0, 1].includes(checkStatus)) fail('args.checkStatus 必须为 0 或 1');

  const identity = await resolveAssociationIdentity(context, selector);
  const before = await findParticipantRow(context, identity, activityId, registrationId);
  await adminWrite(context, 'form', '/activity_user/updateCheckStatus', {
    id: registrationId,
    activityId,
    checkStatus: String(checkStatus),
  });
  const after = await findParticipantRow(context, identity, activityId, registrationId);
  if (Number(after.checkStatus) !== checkStatus) {
    fail('回查 checkStatus 不符：' + after.checkStatus, 'READBACK_MISMATCH');
  }

  const beforeCheckStatus = Number(before.checkStatus);
  const afterCheckStatus = Number(after.checkStatus);
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity,
    activityId,
    id: registrationId,
    beforeCheckStatus,
    afterCheckStatus,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-checkin-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'activity.checkin.update',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    data: {
      activityId,
      id: registrationId,
      beforeCheckStatus,
      afterCheckStatus,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

export { batchCheckin as 'batch-checkin' } from './batch-worker.mjs';

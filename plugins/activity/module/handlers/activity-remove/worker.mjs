// Native isolated handler for activity.remove (activity@2.0.0).
import {
  adminReadData,
  adminWrite,
  checkId,
  commitJsonReport,
  fail,
  parseSelector,
  readActivityDetail,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function remove(input, _config, context = {}) {
  const selector = parseSelector(input);
  const a = input?.args;
  const activityId = checkId(a?.id, 'args.id');
  if (a?.confirmId !== activityId) fail('args.confirmId 必须与 args.id 一致');

  const identity = await resolveAssociationIdentity(context, selector);
  const { activity: before } = await readActivityDetail(context, identity, activityId);
  const title = String(before.title ?? '');

  await adminWrite(context, 'form', `/activity/${activityId}/delete`, { shId: identity.shId });

  const verifyParams = { shId: identity.shId, page: 1, limit: 100 };
  if (title) verifyParams.title = title;
  const afterList = await adminReadData(context, 'get', '/activity/list', verifyParams);
  const rows = Array.isArray(afterList?.list) ? afterList.list : [];
  if (rows.some(row => String(row?.id) === activityId)) {
    fail('删除后活动仍在列表中：' + activityId, 'READBACK_MISMATCH');
  }

  const report = {
    schemaVersion: 1,
    command: 'delete',
    status: 'complete',
    identity,
    id: activityId,
    title,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-remove-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'activity.remove',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    data: {
      id: activityId,
      title,
      removed: true,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

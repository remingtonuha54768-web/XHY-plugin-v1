// Native isolated handler for activity.stats.inspect (activity@2.0.0).
import {
  adminReadData,
  checkId,
  commitJsonReport,
  fail,
  parseSelector,
  record,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function stats(input, _config, context = {}) {
  const selector = parseSelector(input);
  const activityId = checkId(input?.args?.activityId, 'args.activityId');
  const identity = await resolveAssociationIdentity(context, selector);
  const data = await adminReadData(context, 'get', '/activity_user/number', {
    shId: identity.shId,
    activityId,
  });
  if (!record(data)) fail('响应缺少 data', 'RESPONSE_INVALID');

  const report = {
    schemaVersion: 1,
    command: 'stats',
    status: 'complete',
    identity,
    activityId,
    stats: data,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-stats-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'activity.stats.inspect',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity,
    data: {
      activityId,
      stats: data,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

// Native isolated handler for activity.registrations.export (activity@2.0.0).
import {
  adminWrite,
  checkId,
  commitJsonReport,
  parseSelector,
  readActivityDetail,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function run(input, _config, context = {}) {
  const selector = parseSelector(input);
  const activityId = checkId(input?.args?.activityId, 'args.activityId');
  const identity = await resolveAssociationIdentity(context, selector);
  const { activity } = await readActivityDetail(context, identity, activityId);
  const title = String(activity.title ?? '');

  const exported = await adminWrite(context, 'json', '/activity_user/exportActivityUserList', {
    shId: identity.shId,
    activityId,
  });

  const report = {
    schemaVersion: 1,
    command: 'export',
    status: 'accepted',
    identity,
    activityId,
    title,
    responseData: exported.data ?? null,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-registrations-export-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'activity.registrations.export',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    data: {
      activityId,
      title,
      accepted: true,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

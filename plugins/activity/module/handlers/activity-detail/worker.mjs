// Native isolated handler for activity.detail.inspect (activity@2.0.0).
import {
  checkId,
  commitJsonReport,
  parseSelector,
  readActivityDetail,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function detail(input, _config, context = {}) {
  const selector = parseSelector(input);
  const id = checkId(input?.args?.id, 'args.id');
  const identity = await resolveAssociationIdentity(context, selector);
  const { activity, signUpInfo } = await readActivityDetail(context, identity, id);

  const report = {
    schemaVersion: 1,
    command: 'detail',
    status: 'complete',
    identity,
    id,
    activity,
    signUpInfo,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-detail-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'activity.detail.inspect',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity,
    data: {
      id,
      title: String(activity.title ?? ''),
      activityType: String(activity.activityType ?? ''),
      signUpInfoId: String(signUpInfo?.id ?? ''),
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

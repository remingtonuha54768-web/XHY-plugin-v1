// Native isolated handler for activity.update (activity@2.0.0).
import {
  adminWrite,
  checkId,
  commitJsonReport,
  fail,
  parseSelector,
  readActivityDetail,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function edit(input, _config, context = {}) {
  const selector = parseSelector(input);
  const a = input?.args;
  const activityId = checkId(a?.id, 'args.id');
  if (typeof a?.title !== 'string' || !a.title.trim() || a.title.length > 100) {
    fail('args.title 无效');
  }

  const identity = await resolveAssociationIdentity(context, selector);
  const { activity: before } = await readActivityDetail(context, identity, activityId);
  const beforeTitle = String(before.title ?? '');
  const payload = {
    ...before,
    id: Number.isSafeInteger(Number(activityId)) ? Number(activityId) : activityId,
    title: a.title,
  };
  delete payload.tencentMeeting;
  delete payload.activityLive;
  delete payload.activityJump;

  await adminWrite(context, 'json', '/activity/update', payload);
  const { activity: after } = await readActivityDetail(context, identity, activityId);
  if (String(after.title ?? '') !== a.title) fail('编辑后标题回查不符', 'READBACK_MISMATCH');

  const report = {
    schemaVersion: 1,
    command: 'edit',
    status: 'complete',
    identity,
    id: activityId,
    beforeTitle,
    title: a.title,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-update-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'activity.update',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    data: {
      id: activityId,
      beforeTitle,
      title: a.title,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

// Native isolated handler for activity.list (activity@2.0.0).
import {
  adminReadData,
  commitJsonReport,
  fail,
  parseSelector,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function list(input, _config, context = {}) {
  const selector = parseSelector(input);
  const a = input?.args;
  if (!a || !Number.isSafeInteger(a.page) || a.page < 1 || !Number.isSafeInteger(a.limit) || a.limit < 1 || a.limit > 100) {
    fail('args 无效');
  }
  const identity = await resolveAssociationIdentity(context, selector);
  const data = await adminReadData(context, 'get', '/activity/list', {
    shId: identity.shId,
    page: a.page,
    limit: a.limit,
  });
  if (!Array.isArray(data?.list)) fail('响应缺少 data.list', 'RESPONSE_INVALID');
  const total = Number(data.total);
  if (!Number.isSafeInteger(total) || total < 0) fail('响应 data.total 无效', 'RESPONSE_INVALID');

  const rows = data.list.map(x => ({
    id: String(x.id ?? ''),
    title: String(x.title ?? ''),
    activityType: x.activityType ?? null,
    publishStatus: x.publishStatus ?? null,
    auditStatus: x.auditStatus ?? null,
    activityStartTime: String(x.activityStartTime ?? ''),
    activityEndTime: String(x.activityEndTime ?? ''),
    activityAddress: String(x.activityAddress ?? ''),
  }));

  const report = {
    schemaVersion: 1,
    command: 'list',
    status: 'complete',
    identity,
    page: a.page,
    limit: a.limit,
    total,
    rows,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-list-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'activity.list',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity,
    data: {
      total,
      rows,
      page: a.page,
      limit: a.limit,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

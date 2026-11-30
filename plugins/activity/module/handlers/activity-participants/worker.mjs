// Native isolated handler for activity.participants.list (activity@2.0.0).
import {
  adminReadData,
  checkId,
  commitJsonReport,
  fail,
  parseSelector,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function list(input, _config, context = {}) {
  const selector = parseSelector(input);
  const a = input?.args;
  const activityId = checkId(a?.activityId, 'args.activityId');
  if (!Number.isSafeInteger(a?.page) || a.page < 1 || !Number.isSafeInteger(a?.size) || a.size < 1 || a.size > 100) {
    fail('args.page/size 无效');
  }
  const keyword = a.keyword === undefined ? '' : a.keyword;
  if (typeof keyword !== 'string' || keyword.length > 100) fail('args.keyword 无效');

  const identity = await resolveAssociationIdentity(context, selector);
  const data = await adminReadData(context, 'json', '/activity_user/list', {
    shId: identity.shId,
    activityId,
    page: a.page,
    size: a.size,
    keyword,
    registrationStatus: 1,
    searchCondition: [],
  });
  if (!data || !Array.isArray(data.list)) fail('响应缺少 data.list', 'RESPONSE_INVALID');
  const total = Number(data.total);
  if (!Number.isSafeInteger(total) || total < 0) fail('响应 data.total 无效', 'RESPONSE_INVALID');

  const rows = data.list.map(x => ({
    id: String(x.id ?? ''),
    userId: String(x.userId ?? ''),
    username: String(x.username ?? ''),
    mobile: String(x.mobile ?? ''),
    registrationStatus: x.registrationStatus ?? null,
    checkStatus: x.checkStatus ?? null,
    registrationTime: String(x.registrationTime ?? ''),
  }));

  const report = {
    schemaVersion: 1,
    command: 'list',
    status: 'complete',
    identity,
    activityId,
    page: a.page,
    size: a.size,
    keyword,
    total,
    rows,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-participants-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'activity.participants.list',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity,
    data: {
      activityId,
      total,
      rows,
      page: a.page,
      size: a.size,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

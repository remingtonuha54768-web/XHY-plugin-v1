// Native isolated handler for article.publish (zero legacy CLI dependencies).
import {
  adminWrite,
  checkId,
  commitJsonReport,
  invalid,
  listArticlesPage,
  parseSelector,
  readArticleDetail,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function publish(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  for (const key of Object.keys(args)) {
    if (!['articleIds', 'online', 'expectedTitle'].includes(key)) {
      invalid('args 只接受 articleIds/online/expectedTitle');
    }
  }
  if (!Array.isArray(args.articleIds) || args.articleIds.length < 1 || args.articleIds.length > 50) {
    invalid('args.articleIds 必须为 1–50 个');
  }
  const articleIds = args.articleIds.map(x => checkId(x, 'args.articleIds[]'));
  if (new Set(articleIds).size !== articleIds.length) invalid('args.articleIds 不能重复');
  if (![0, 1].includes(args.online)) invalid('args.online 必须为 0/1');
  if (typeof args.expectedTitle !== 'string' || !args.expectedTitle.trim() || args.expectedTitle.length > 150) {
    invalid('args.expectedTitle 必须为 1–150 字符');
  }

  const identity = await resolveAssociationIdentity(context, selector);
  const verifiedTargets = [];
  for (const id of articleIds) {
    const detail = await readArticleDetail(context, identity, id);
    verifiedTargets.push({ id, title: String(detail.title ?? ''), publishStatus: detail.publishStatus });
  }

  const response = await adminWrite(context, 'json', '/infoApp/article/batchOnline', {
    shId: identity.shId,
    articleIds,
    online: args.online,
  });
  const pubReport = {
    schemaVersion: 1,
    command: 'publish',
    status: 'accepted',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    articleIds,
    online: args.online,
    targets: verifiedTargets,
    response: { errno: Number(response.errno), errmsg: String(response.errmsg ?? '') },
  };
  const { reportFile: publishReportFile } = await commitJsonReport(context, 'article-publish-report.json', pubReport);
  await context.progress?.(1, 2);

  const verifyData = await listArticlesPage(context, identity, {
    page: 1,
    size: 20,
    keyword: args.expectedTitle,
  });
  const rows = verifyData.list.filter(row => articleIds.includes(String(row.id)));
  if (rows.length !== articleIds.length) invalid('文章上下线回查数量不符：' + rows.length);
  for (const row of rows) {
    if (Number(row.publishStatus) !== args.online) {
      invalid(`文章上下线回查状态不符：${row.id}=${row.publishStatus}`);
    }
  }
  const verifyReport = {
    schemaVersion: 1,
    command: 'list',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: verifyData,
  };
  const { reportFile: verifyReportFile } = await commitJsonReport(context, 'article-publish-verify.json', verifyReport);
  await context.progress?.(2, 2);

  return {
    schemaVersion: 1,
    capabilityId: 'article.publish',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      changedCount: articleIds.length,
      online: args.online,
      verifiedCount: rows.length,
      publishReportFile,
      verifyReportFile,
    },
    observedAt: new Date().toISOString(),
  };
}

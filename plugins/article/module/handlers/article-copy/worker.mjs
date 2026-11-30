// Native isolated handler for article.copy (zero legacy CLI dependencies).
import {
  DIGITS,
  adminWrite,
  checkId,
  commitJsonReport,
  invalid,
  listArticlesPage,
  parseSelector,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function copy(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  for (const key of Object.keys(args)) {
    if (!['sourceId', 'expectedTitle', 'categoryIds'].includes(key)) invalid('args 含未知字段：' + key);
  }
  const sourceId = checkId(args.sourceId, 'args.sourceId');
  if (typeof args.expectedTitle !== 'string' || !args.expectedTitle.trim() || args.expectedTitle.length > 150) {
    invalid('args.expectedTitle 无效');
  }
  if (!Array.isArray(args.categoryIds) || args.categoryIds.length < 1 || args.categoryIds.length > 5) {
    invalid('args.categoryIds 必须为 1–5 个');
  }
  const categoryIds = args.categoryIds.map(x => checkId(x, 'args.categoryIds[]'));
  if (new Set(categoryIds).size !== categoryIds.length) invalid('args.categoryIds 不能重复');

  const identity = await resolveAssociationIdentity(context, selector);
  await adminWrite(context, 'form', '/infoApp/article/copyNews', {
    shId: identity.shId,
    articleId: sourceId,
    categoryIds: categoryIds.join(','),
    publishStatus: '0',
  });

  const listed = await listArticlesPage(context, identity, {
    page: 1,
    size: 20,
    keyword: args.expectedTitle,
  });
  const candidates = listed.list.filter(r => String(r.id) !== sourceId && String(r.title) === args.expectedTitle);
  if (!candidates.length) invalid('复制后未在列表中找到新文章');
  candidates.sort((a, b) => {
    const t = String(b.createTime ?? '').localeCompare(String(a.createTime ?? ''));
    if (t) return t;
    const bi = BigInt(String(b.id));
    const ai = BigInt(String(a.id));
    return bi > ai ? 1 : bi < ai ? -1 : 0;
  });
  const created = candidates[0];
  const newArticleId = String(created.id);
  if (newArticleId === sourceId || !DIGITS.test(newArticleId)) {
    invalid('复制后返回无效新文章 ID');
  }

  const report = {
    schemaVersion: 1,
    command: 'copy',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    sourceId,
    sourceTitle: args.expectedTitle,
    newArticleId,
    newTitle: String(created.title),
    publishStatus: 0,
    categoryIds: categoryIds.join(','),
    count: listed.count,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'article-copy-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'article.copy',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      sourceId,
      newArticleId,
      newTitle: String(created.title),
      publishStatus: 0,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

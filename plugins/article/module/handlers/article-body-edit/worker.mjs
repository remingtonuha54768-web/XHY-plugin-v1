// Native isolated handler for article.body.edit (zero legacy CLI dependencies).
import {
  adminWrite,
  buildArticleUpdatePayload,
  checkId,
  commitJsonReport,
  invalid,
  parseSelector,
  readArticleDetail,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function edit(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  for (const key of Object.keys(args)) {
    if (!['articleId', 'expectedTitle', 'contentUrl', 'expectedSnippet'].includes(key)) {
      invalid('args 含未知字段：' + key);
    }
  }
  const articleId = checkId(args.articleId, 'args.articleId');
  if (typeof args.expectedTitle !== 'string' || !args.expectedTitle.trim() || args.expectedTitle.length > 150) {
    invalid('args.expectedTitle 无效');
  }
  if (typeof args.contentUrl !== 'string' || !/^https:\/\//.test(args.contentUrl) || args.contentUrl.length > 2048) {
    invalid('args.contentUrl 必须为 https URL');
  }
  if (typeof args.expectedSnippet !== 'string' || !args.expectedSnippet.trim() || args.expectedSnippet.length > 200) {
    invalid('args.expectedSnippet 无效');
  }

  const identity = await resolveAssociationIdentity(context, selector);
  const before = await readArticleDetail(context, identity, articleId);
  if (String(before.title) !== args.expectedTitle) invalid('标题与 expectedTitle 不符，停止正文替换');
  const beforeContentUrl = String(before.contentUrl ?? '');

  const payload = buildArticleUpdatePayload(identity, before, { contentUrl: args.contentUrl });
  await adminWrite(context, 'json', '/infoApp/article/update', payload);

  const after = await readArticleDetail(context, identity, articleId);
  if (!String(after.article ?? '').includes(args.expectedSnippet)) {
    invalid('回查正文未包含 expectedSnippet');
  }
  const afterContentUrl = String(after.contentUrl ?? args.contentUrl);

  const report = {
    schemaVersion: 1,
    command: 'edit',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    articleId,
    before: { contentUrl: beforeContentUrl, title: before.title },
    after: { contentUrl: afterContentUrl, title: after.title, snippetFound: true },
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'article-body-edit-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'article.body.edit',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      articleId,
      beforeContentUrl,
      afterContentUrl,
      snippetFound: true,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

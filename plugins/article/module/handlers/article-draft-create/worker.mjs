// Native isolated handler for article.draft.create (zero legacy CLI dependencies).
import path from 'node:path';
import {
  checkId,
  commitJsonReport,
  invalid,
  parseSelector,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';
import { publishArticlesNative } from '../../lib/article-publisher.mjs';

export async function create(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  for (const key of Object.keys(args)) {
    if (!['title', 'htmlFile', 'categoryIds', 'publishTime', 'sourceName', 'sourceNamespace', 'sourceId'].includes(key)) {
      invalid('args 含未知字段：' + key);
    }
  }
  if (typeof args.title !== 'string' || !args.title.trim() || args.title.length > 150) {
    invalid('args.title 必须为 1–150 字符');
  }
  if (typeof args.htmlFile !== 'string' || !args.htmlFile.trim() || args.htmlFile.length > 1024) {
    invalid('args.htmlFile 必须为路径');
  }
  if (!Array.isArray(args.categoryIds) || args.categoryIds.length < 1 || args.categoryIds.length > 5) {
    invalid('args.categoryIds 必须为 1–5 个');
  }
  const categoryIds = args.categoryIds.map(x => checkId(x, 'args.categoryIds[]'));
  if (new Set(categoryIds).size !== categoryIds.length) invalid('args.categoryIds 不能重复');
  const publishTime = args.publishTime ?? '';
  if (typeof publishTime !== 'string' || publishTime.length > 32) invalid('args.publishTime 无效');
  const sourceName = args.sourceName ?? '框架验证';
  const sourceNamespace = args.sourceNamespace ?? 'dsh-plugin';
  const sourceId = args.sourceId ?? 'article-draft-' + Date.now();
  for (const [k, v, max] of [
    ['sourceName', sourceName, 100],
    ['sourceNamespace', sourceNamespace, 100],
    ['sourceId', sourceId, 100],
  ]) {
    if (typeof v !== 'string' || !v.trim() || v.length > max) invalid('args.' + k + ' 无效');
  }

  const identity = await resolveAssociationIdentity(context, selector);
  const res = await publishArticlesNative(context, identity, {
    publication: 'draft',
    articles: [
      {
        kind: 'body',
        title: args.title,
        htmlFile: path.resolve(args.htmlFile),
        categoryIds,
        ...(publishTime ? { publishTime } : {}),
        sourceName,
        source: {
          namespace: sourceNamespace,
          id: sourceId,
          url: `https://example.invalid/${sourceNamespace}/${sourceId}`,
        },
      },
    ],
  });

  const record = res.records[0];
  const report = {
    schemaVersion: 1,
    command: 'draft.create',
    status: 'completed',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    record,
    counts: res.counts,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'article-draft-create-report.json', report);

  return {
    schemaVersion: 1,
    capabilityId: 'article.draft.create',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      articleId: record.articleId,
      title: args.title,
      publishStatus: 0,
      recordVerified: true,
      contentVerified: true,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

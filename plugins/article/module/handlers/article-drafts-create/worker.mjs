// Native isolated handler for article.drafts.create (zero legacy CLI dependencies).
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
  const list = input.args?.articles;
  if (!Array.isArray(list) || list.length < 1 || list.length > 5) invalid('args.articles 必须为 1–5 篇');

  const articles = list.map((row, i) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) invalid(`articles[${i}] 必须为对象`);
    for (const key of Object.keys(row)) {
      if (!['title', 'htmlFile', 'categoryIds', 'publishTime', 'sourceName'].includes(key)) {
        invalid(`articles[${i}] 含未知字段`);
      }
    }
    if (typeof row.title !== 'string' || !row.title.trim() || row.title.length > 150) {
      invalid(`articles[${i}].title 无效`);
    }
    if (typeof row.htmlFile !== 'string' || !row.htmlFile.trim() || row.htmlFile.length > 1024) {
      invalid(`articles[${i}].htmlFile 无效`);
    }
    if (!Array.isArray(row.categoryIds) || row.categoryIds.length < 1 || row.categoryIds.length > 5) {
      invalid(`articles[${i}].categoryIds 必须为 1–5 个`);
    }
    const categoryIds = row.categoryIds.map(x => checkId(x, `articles[${i}].categoryIds[]`));
    if (new Set(categoryIds).size !== categoryIds.length) invalid(`articles[${i}].categoryIds 不能重复`);
    if (row.publishTime !== undefined && (typeof row.publishTime !== 'string' || row.publishTime.length > 32)) {
      invalid(`articles[${i}].publishTime 无效`);
    }
    if (row.sourceName !== undefined && (typeof row.sourceName !== 'string' || row.sourceName.length > 100)) {
      invalid(`articles[${i}].sourceName 无效`);
    }
    const sourceId = `draft-${i}-${Date.now()}-${i}`;
    return {
      kind: 'body',
      title: row.title,
      htmlFile: path.resolve(row.htmlFile),
      categoryIds,
      ...(row.publishTime ? { publishTime: row.publishTime } : {}),
      sourceName: row.sourceName ?? '框架验证',
      source: { namespace: 'dsh-plugin', id: sourceId, url: `https://example.invalid/dsh-plugin/${sourceId}` },
    };
  });

  const identity = await resolveAssociationIdentity(context, selector);
  const res = await publishArticlesNative(context, identity, { publication: 'draft', articles });
  const articleIds = res.records.map(r => r.articleId);
  const titles = articles.map(a => a.title);

  const summary = {
    articleIds,
    titles,
    verifiedCount: articleIds.length,
    createdAt: new Date().toISOString(),
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'article-drafts-report.json', summary);

  return {
    schemaVersion: 1,
    capabilityId: 'article.drafts.create',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      articleIds,
      titles,
      verifiedCount: articleIds.length,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

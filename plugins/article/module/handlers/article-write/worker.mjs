// Native isolated handler for article.migrate (zero legacy CLI dependencies).
import {
  commitJsonReport,
  invalid,
  parseSelector,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';
import { publishArticlesNative } from '../../lib/article-publisher.mjs';

export async function migrate(input, config, context = {}) {
  const selector = parseSelector(input, { requireAdminId: false });
  if (!Array.isArray(input.articles) || input.articles.length < 1 || input.articles.length > 50) {
    invalid('articles 必须为 1–50 条');
  }
  const seenSources = new Set();
  for (let i = 0; i < input.articles.length; i++) {
    const a = input.articles[i];
    if (!a || typeof a !== 'object') invalid(`articles[${i}] 必须为对象`);
    if (typeof a.title !== 'string' || !a.title.trim()) invalid(`articles[${i}].title 不能为空`);
    if (a.kind === 'body' && (typeof a.htmlFile !== 'string' || !a.htmlFile.trim())) {
      invalid(`articles[${i}] body 文章需要 htmlFile`);
    }
    if (a.kind === 'external' && (typeof a.remoteUrl !== 'string' || !a.remoteUrl.trim())) {
      invalid(`articles[${i}] external 文章需要 remoteUrl`);
    }
    const ns = typeof a.source?.namespace === 'string' ? a.source.namespace.trim() : '';
    const ref = typeof a.source?.id === 'string' && a.source.id.trim()
      ? a.source.id.trim()
      : (typeof a.source?.url === 'string' && a.source.url.trim() ? a.source.url.trim() : '');
    if (!ns || !ref) {
      invalid(`articles[${i}].source 必须同时包含非空 namespace 及 id 或 url`);
    }
    const key = `${ns}::${ref}`;
    if (seenSources.has(key)) invalid('输入存在重复来源：' + key);
    seenSources.add(key);
  }

  const publication = input.publication ?? 'draft';
  if (!['draft', 'published'].includes(publication)) invalid('publication 必须为 draft/published');

  const identity = await resolveAssociationIdentity(context, selector);
  const res = await publishArticlesNative(context, identity, {
    publication,
    resourcePolicy: input.resourcePolicy,
    articles: input.articles,
    useLedger: true,
    ledgerDir: input.ledgerDir || config?.migrateLedgerDir || process.env.XHY_ARTICLE_MIGRATE_LEDGER_DIR,
  });

  const records = res.records.map(r => ({
    index: r.index,
    articleId: r.articleId,
    status: r.status,
    title: String(r.title).slice(0, 200),
  }));
  const report = {
    schemaVersion: 1,
    command: 'migrate',
    status: 'completed',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    publication,
    records,
    counts: res.counts,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'article-migrate-report.json', report);

  return {
    schemaVersion: 1,
    capabilityId: 'article.migrate',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    publication,
    records,
    counts: res.counts,
    reportFile,
    reportSha256,
    observedAt: new Date().toISOString(),
  };
}

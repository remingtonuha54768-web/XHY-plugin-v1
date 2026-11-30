// Native isolated handler for article.schedules.create (zero legacy CLI dependencies).
import {
  adminWrite,
  buildArticleUpdatePayload,
  checkId,
  commitJsonReport,
  invalid,
  nowShanghai,
  parseSelector,
  readArticleDetail,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function schedule(input, _config, context = {}) {
  const selector = parseSelector(input);
  const list = input.args?.articles;
  if (!Array.isArray(list) || list.length < 1 || list.length > 5) invalid('args.articles 必须为 1–5 篇');
  const now = nowShanghai();
  const seen = new Set();
  const articles = list.map((row, i) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) invalid(`articles[${i}] 必须为对象`);
    for (const key of Object.keys(row)) {
      if (!['articleId', 'expectedTitle', 'publishTime'].includes(key)) invalid(`articles[${i}] 含未知字段`);
    }
    const articleId = checkId(row.articleId, `articles[${i}].articleId`);
    if (seen.has(articleId)) invalid('articles 中 articleId 不能重复');
    seen.add(articleId);
    if (typeof row.expectedTitle !== 'string' || !row.expectedTitle.trim() || row.expectedTitle.length > 150) {
      invalid(`articles[${i}].expectedTitle 无效`);
    }
    if (typeof row.publishTime !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(row.publishTime)) {
      invalid(`articles[${i}].publishTime 格式无效`);
    }
    if (row.publishTime <= now) invalid(`articles[${i}].publishTime 必须是未来时间`);
    return { articleId, expectedTitle: row.expectedTitle, publishTime: row.publishTime };
  });

  const identity = await resolveAssociationIdentity(context, selector);
  const done = [];

  for (let i = 0; i < articles.length; i++) {
    const row = articles[i];
    const before = await readArticleDetail(context, identity, row.articleId);
    if (String(before.title) !== row.expectedTitle) {
      invalid(`第 ${i + 1} 篇文章标题与 expectedTitle 不符：${row.articleId}`);
    }
    const payload = buildArticleUpdatePayload(identity, before, {
      title: row.expectedTitle,
      publishTime: row.publishTime,
      publishStatus: 1,
    });
    await adminWrite(context, 'json', '/infoApp/article/update', payload);

    const after = await readArticleDetail(context, identity, row.articleId);
    if (Number(after.publishStatus) !== 1 || String(after.publishTime) !== row.publishTime) {
      invalid(`第 ${i + 1} 篇文章回查定时发布状态不符：${row.articleId}`);
    }
    done.push({ articleId: row.articleId, publishTime: row.publishTime });
    await context.progress?.(i + 1, articles.length);
  }

  const summary = {
    articleIds: done.map(x => x.articleId),
    publishTimes: done.map(x => x.publishTime),
    verifiedCount: done.length,
    createdAt: new Date().toISOString(),
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'article-schedules-report.json', summary);

  return {
    schemaVersion: 1,
    capabilityId: 'article.schedules.create',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      articleIds: summary.articleIds,
      publishTimes: summary.publishTimes,
      scheduledCount: summary.verifiedCount,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

// Native isolated handler for article.news.export (zero legacy CLI dependencies).
import {
  adminRead,
  commitJsonReport,
  invalid,
  parseSelector,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

function buildArticle(row) {
  const category = [row.categoryName, row.category].find(v => typeof v === 'string' && v.trim());
  return {
    id: row.id,
    title: String(row.title ?? '').trim(),
    所属栏目:
      category?.trim() ||
      (row.categorySn != null && String(row.categorySn) !== ''
        ? '栏目名称未知（ID：' + row.categorySn + '）'
        : '栏目信息缺失'),
    categorySn: row.categorySn,
    publishStatus: row.publishStatus,
    publishTime: row.publishTime ?? null,
  };
}

export async function exportNews(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args ?? {};
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('args 必须为对象');
  for (const key of Object.keys(args)) if (key !== 'pageSize') invalid('args 只接受 pageSize');
  const pageSize = args.pageSize ?? 1000;
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 1000) {
    invalid('args.pageSize 必须为 1–1000 的整数');
  }

  const identity = await resolveAssociationIdentity(context, selector);
  const all = [];
  const seen = new Set();
  let page = 1;
  let count = null;

  for (;;) {
    const res = await adminRead(context, 'json', '/infoApp/article/list', {
      shId: identity.shId,
      branchId: identity.branchId,
      page,
      size: pageSize,
      publishStatus: '',
      tagId: '',
    });
    const data = res.data;
    if (!data || !Array.isArray(data.list)) invalid('文章列表响应格式异常，导出已停止');
    const list = data.list;
    const rawCount = data.count;
    if (
      !(typeof rawCount === 'number' || (typeof rawCount === 'string' && /^\d+$/.test(rawCount))) ||
      !Number.isSafeInteger(Number(rawCount)) ||
      Number(rawCount) < 0
    ) {
      invalid('文章总数缺失或无效，无法确认完整性');
    }
    const currentCount = Number(rawCount);
    if (count === null) count = currentCount;
    if (count !== currentCount) invalid('导出期间文章总数发生变化，请稍后重新导出');

    for (const row of list) {
      const id = row?.id;
      if (
        !(
          (typeof id === 'string' && /^\d+$/.test(id)) ||
          (typeof id === 'number' && Number.isSafeInteger(id) && id >= 0)
        )
      ) {
        invalid('文章 ID 缺失、无效或精度已丢失，导出已停止');
      }
      const key = BigInt(id).toString();
      if (seen.has(key)) invalid('分页出现重复文章 ID：' + key);
      seen.add(key);
    }

    all.push(...list);
    if (all.length > count) invalid('返回文章数超过总数，导出已停止');
    if (all.length === count) break;
    if (list.length === 0) invalid('分页提前结束，文章未全部获取');
    page += 1;
    if (page > 200) invalid('分页超过 200 页，已停止以避免异常循环');
  }

  const articles = all.map(buildArticle);
  const byCategory = Object.create(null);
  for (const a of articles) byCategory[a.所属栏目] = (byCategory[a.所属栏目] || 0) + 1;

  const result = {
    shId: identity.shId,
    chamberName: identity.chamberName,
    exportedAt: new Date().toISOString(),
    completeness: '已核对各页总数一致、文章ID唯一且数量相符；接口不提供快照，无法排除等量增删或内容变更。',
    endpoint: 'POST /infoApp/article/list',
    totalCount: count,
    exportedCount: articles.length,
    categoryCount: Object.keys(byCategory).length,
    categories: Object.entries(byCategory)
      .sort((a, b) => b[1] - a[1])
      .map(([name, n]) => ({ name, count: n })),
    articles,
  };

  const { reportFile, reportSha256 } = await commitJsonReport(context, 'news-articles.json', result);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'article.news.export',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      exportedCount: articles.length,
      totalCount: count,
      categoryCount: result.categoryCount,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

export async function run(input, config, context = {}) {
  return exportNews(input, config, context);
}

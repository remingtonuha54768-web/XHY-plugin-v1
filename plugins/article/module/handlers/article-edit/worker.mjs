// Native isolated handler for article.edit (zero legacy CLI dependencies).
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
    if (!['articleId', 'expectedTitle', 'newTitle', 'foreword', 'categoryIds', 'publishTime', 'publishStatus'].includes(key)) {
      invalid('args 含未知字段：' + key);
    }
  }
  const articleId = checkId(args.articleId, 'args.articleId');
  if (typeof args.expectedTitle !== 'string' || !args.expectedTitle.trim() || args.expectedTitle.length > 150) {
    invalid('args.expectedTitle 无效');
  }
  if (typeof args.newTitle !== 'string' || !args.newTitle.trim() || args.newTitle.length > 150) {
    invalid('args.newTitle 无效');
  }
  if (args.foreword !== undefined && (typeof args.foreword !== 'string' || args.foreword.length > 1000)) {
    invalid('args.foreword 无效');
  }
  if (
    args.publishTime !== undefined &&
    (typeof args.publishTime !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(args.publishTime))
  ) {
    invalid('args.publishTime 必须为 YYYY-MM-DD HH:mm:ss');
  }
  if (args.publishStatus !== undefined && ![0, 1].includes(args.publishStatus)) {
    invalid('args.publishStatus 必须为 0/1');
  }
  let categoryIds;
  if (args.categoryIds !== undefined) {
    if (!Array.isArray(args.categoryIds) || args.categoryIds.length < 1 || args.categoryIds.length > 5) {
      invalid('args.categoryIds 必须为 1–5 个');
    }
    categoryIds = args.categoryIds.map(x => checkId(x, 'args.categoryIds[]'));
    if (new Set(categoryIds).size !== categoryIds.length) invalid('args.categoryIds 不能重复');
  }

  const identity = await resolveAssociationIdentity(context, selector);
  const before = await readArticleDetail(context, identity, articleId);
  if (String(before.title) !== args.expectedTitle) invalid('标题与 expectedTitle 不符，停止编辑');

  const payload = buildArticleUpdatePayload(identity, before, {
    title: args.newTitle,
    ...(args.foreword !== undefined ? { foreword: args.foreword } : {}),
    ...(categoryIds !== undefined ? { categoryIds } : {}),
    ...(args.publishTime !== undefined ? { publishTime: args.publishTime } : {}),
    ...(args.publishStatus !== undefined ? { publishStatus: args.publishStatus } : {}),
  });
  await adminWrite(context, 'json', '/infoApp/article/update', payload);

  const after = await readArticleDetail(context, identity, articleId);
  if (String(after.title) !== args.newTitle) invalid('回查标题与 newTitle 不符');
  if (args.publishTime !== undefined && String(after.publishTime) !== args.publishTime) {
    invalid('回查发布时间与 publishTime 不符');
  }
  if (args.publishStatus !== undefined && Number(after.publishStatus) !== args.publishStatus) {
    invalid('回查发布状态与 publishStatus 不符');
  }
  if (categoryIds) {
    const actual = (Array.isArray(after.categoryIds) ? after.categoryIds : []).map(String).sort();
    const expected = [...categoryIds].sort();
    if (JSON.stringify(actual) !== JSON.stringify(expected)) invalid('回查栏目与 categoryIds 不符');
  }

  const report = {
    schemaVersion: 1,
    command: 'edit',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    articleId,
    before: {
      title: before.title,
      foreword: before.foreword ?? '',
      publishStatus: before.publishStatus,
      publishTime: before.publishTime ?? null,
      categoryIds: Array.isArray(before.categoryIds) ? before.categoryIds : [],
    },
    after: {
      title: after.title,
      foreword: after.foreword ?? '',
      publishStatus: after.publishStatus,
      publishTime: after.publishTime ?? null,
      categoryIds: Array.isArray(after.categoryIds) ? after.categoryIds : [],
    },
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'article-edit-report.json', report);
  await context.progress?.(1, 1);

  const outData = {
    articleId,
    beforeTitle: String(before.title ?? '').slice(0, 150),
    afterTitle: String(after.title).slice(0, 150),
    reportFile,
    reportSha256,
  };
  if (typeof after.publishTime === 'string' && after.publishTime.length > 0) {
    outData.publishTime = after.publishTime.slice(0, 19);
  }
  if (after.publishStatus === 0 || after.publishStatus === 1 || after.publishStatus === '0' || after.publishStatus === '1') {
    outData.publishStatus = Number(after.publishStatus);
  }

  return {
    schemaVersion: 1,
    capabilityId: 'article.edit',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: outData,
    observedAt: new Date().toISOString(),
  };
}

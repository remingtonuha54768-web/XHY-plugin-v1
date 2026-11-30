// Native isolated handler for article.category.settings (zero legacy CLI dependencies).
import {
  adminWrite,
  checkId,
  commitJsonReport,
  invalid,
  parseSelector,
  readArticleCategoriesFlat,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function settings(input, _config, context = {}) {
  const selector = parseSelector(input);
  const a = input.args;
  if (!a || typeof a !== 'object' || Array.isArray(a)) invalid('输入缺少 args');
  const categoryId = checkId(a.id, 'args.id');
  if (![1, 2, 3].includes(a.listStyle) || typeof a.showTime !== 'boolean') {
    invalid('args.listStyle 必须为 1/2/3 且 args.showTime 必须为布尔值');
  }

  const identity = await resolveAssociationIdentity(context, selector);
  const before = await readArticleCategoriesFlat(context, identity);
  const found = before.find(x => String(x.id) === categoryId);
  if (!found) invalid('栏目不存在：' + categoryId);

  const payload = { ...found, shId: identity.shId, listStyle: a.listStyle, showTime: a.showTime, online: 1, type: 1 };
  delete payload.list;
  await adminWrite(context, 'json', '/infoApp/category/update', payload);

  const after = await readArticleCategoriesFlat(context, identity);
  const current = after.find(x => String(x.id) === categoryId);
  if (!current || Number(current.listStyle) !== a.listStyle || Boolean(current.showTime) !== a.showTime) {
    invalid('栏目设置回查不符');
  }

  const categoryName = String(found.categoryName ?? '');
  const beforeListStyle = Number(found.listStyle);
  const beforeShowTime = Boolean(found.showTime);
  const report = {
    schemaVersion: 1,
    command: 'settings',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    id: categoryId,
    categoryName,
    beforeListStyle,
    listStyle: a.listStyle,
    beforeShowTime,
    showTime: a.showTime,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'article-category-settings-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'article.category.settings',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      categoryId,
      categoryName,
      beforeListStyle,
      listStyle: a.listStyle,
      beforeShowTime,
      showTime: a.showTime,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

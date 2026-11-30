// Native isolated handler for article.category.sort (zero legacy CLI dependencies).
import {
  adminWrite,
  checkId,
  commitJsonReport,
  invalid,
  parseSelector,
  readArticleCategoriesFlat,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function sort(input, _config, context = {}) {
  const selector = parseSelector(input);
  const a = input.args;
  if (!a || typeof a !== 'object' || Array.isArray(a)) invalid('输入缺少 args');
  const categoryId = checkId(a.id, 'args.id');
  if (!Number.isSafeInteger(a.sortOrder) || a.sortOrder < 0) invalid('args.sortOrder 必须为非负整数');

  const identity = await resolveAssociationIdentity(context, selector);
  const before = await readArticleCategoriesFlat(context, identity);
  const found = before.find(x => String(x.id) === categoryId);
  if (!found) invalid('栏目不存在：' + categoryId);

  await adminWrite(context, 'form', '/infoApp/category/move', {
    shId: identity.shId,
    id: categoryId,
    sortOrder: a.sortOrder,
  });

  const after = await readArticleCategoriesFlat(context, identity);
  const current = after.find(x => String(x.id) === categoryId);
  if (!current || Number(current.sortOrder) !== a.sortOrder) {
    invalid('排序后栏目回查不符');
  }

  const categoryName = String(found.categoryName ?? '');
  const beforeSortOrder = Number(found.sortOrder);
  const report = {
    schemaVersion: 1,
    command: 'sort',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    id: categoryId,
    categoryName,
    beforeSortOrder,
    sortOrder: a.sortOrder,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'article-category-sort-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'article.category.sort',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      categoryId,
      categoryName,
      beforeSortOrder,
      sortOrder: a.sortOrder,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

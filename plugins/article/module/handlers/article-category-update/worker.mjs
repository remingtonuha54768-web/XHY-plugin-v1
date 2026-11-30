// Native isolated handler for article.category.update (zero legacy CLI dependencies).
import {
  adminWrite,
  checkId,
  commitJsonReport,
  invalid,
  parseSelector,
  readArticleCategoriesFlat,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function update(input, _config, context = {}) {
  const selector = parseSelector(input);
  const a = input.args;
  if (!a || typeof a !== 'object' || Array.isArray(a)) invalid('输入缺少 args');
  const categoryId = checkId(a.id, 'args.id');
  if (typeof a.categoryName !== 'string' || !a.categoryName.trim() || a.categoryName.length > 100) {
    invalid('args.categoryName 必须为 1–100 字符');
  }

  const identity = await resolveAssociationIdentity(context, selector);
  const before = await readArticleCategoriesFlat(context, identity);
  const found = before.find(x => String(x.id) === categoryId);
  if (!found) invalid('栏目不存在：' + categoryId);
  if (before.some(x => String(x.id) !== categoryId && String(x.categoryName) === a.categoryName)) {
    invalid('栏目名称已存在：' + a.categoryName);
  }

  const payload = { ...found, shId: identity.shId, categoryName: a.categoryName, online: 1, type: 1 };
  delete payload.list;
  await adminWrite(context, 'json', '/infoApp/category/update', payload);

  const after = await readArticleCategoriesFlat(context, identity);
  const current = after.find(x => String(x.id) === categoryId);
  if (!current || String(current.categoryName) !== a.categoryName) {
    invalid('编辑后栏目名称回查不符');
  }

  const beforeCategoryName = String(found.categoryName ?? '');
  const afterCategoryName = String(current.categoryName);
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    id: categoryId,
    beforeCategoryName,
    categoryName: a.categoryName,
    afterCategoryName,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'article-category-update-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'article.category.update',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      categoryId,
      beforeCategoryName,
      categoryName: a.categoryName,
      afterCategoryName,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

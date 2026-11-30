// Native isolated handler for article.category.remove (zero legacy CLI dependencies).
import {
  adminWrite,
  checkId,
  commitJsonReport,
  invalid,
  parseSelector,
  readArticleCategoriesFlat,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function remove(input, _config, context = {}) {
  const selector = parseSelector(input);
  const a = input.args;
  if (!a || typeof a !== 'object' || Array.isArray(a)) invalid('输入缺少 args');
  const categoryId = checkId(a.id, 'args.id');
  if (a.confirmId !== categoryId) invalid('args.confirmId 必须与 args.id 完全一致');

  const identity = await resolveAssociationIdentity(context, selector);
  const before = await readArticleCategoriesFlat(context, identity);
  const found = before.find(x => String(x.id) === categoryId);
  if (!found) invalid('栏目不存在：' + categoryId);

  await adminWrite(context, 'form', '/infoApp/category/delete', { shId: identity.shId, id: categoryId });

  const after = await readArticleCategoriesFlat(context, identity);
  if (after.some(x => String(x.id) === categoryId)) {
    invalid('删除后栏目仍存在：' + categoryId);
  }

  const categoryName = String(found.categoryName ?? '');
  const report = {
    schemaVersion: 1,
    command: 'delete',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    id: categoryId,
    categoryName,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'article-category-remove-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'article.category.remove',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      categoryId,
      categoryName,
      removed: true,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

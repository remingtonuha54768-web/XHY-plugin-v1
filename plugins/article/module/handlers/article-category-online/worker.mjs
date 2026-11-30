// Native isolated handler for article.category.online (zero legacy CLI dependencies).
import {
  adminWrite,
  checkId,
  commitJsonReport,
  invalid,
  parseSelector,
  readArticleCategoriesFlat,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function state(input, _config, context = {}) {
  const selector = parseSelector(input);
  const a = input.args;
  if (!a || typeof a !== 'object' || Array.isArray(a)) invalid('输入缺少 args');
  const categoryId = checkId(a.id, 'args.id');
  const online = Number(a.online);
  if (![0, 1].includes(online)) invalid('args.online 必须为 0 或 1');

  const identity = await resolveAssociationIdentity(context, selector);
  const before = await readArticleCategoriesFlat(context, identity);
  const found = before.find(x => String(x.id) === categoryId);
  if (!found) invalid('栏目不存在：' + categoryId);

  const apiPath = online ? '/infoApp/category/online' : '/infoApp/category/downLine';
  await adminWrite(context, 'form', apiPath, { shId: identity.shId, id: categoryId });

  const after = await readArticleCategoriesFlat(context, identity);
  const current = after.find(x => String(x.id) === categoryId);
  if (!current || Number(current.online) !== online) {
    invalid('栏目状态回查不符');
  }

  const categoryName = String(found.categoryName ?? '');
  const beforeOnline = Number(found.online);
  const report = {
    schemaVersion: 1,
    command: 'state',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    id: categoryId,
    categoryName,
    beforeOnline,
    online,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'article-category-online-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'article.category.online',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      categoryId,
      categoryName,
      beforeOnline,
      online,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

// Native isolated handler for article.category.create (zero legacy CLI dependencies).
import {
  adminWrite,
  checkId,
  commitJsonReport,
  invalid,
  parseSelector,
  readArticleCategoriesFlat,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function create(input, _config, context = {}) {
  const selector = parseSelector(input);
  const a = input.args;
  if (!a || typeof a !== 'object' || Array.isArray(a)) invalid('输入缺少 args');
  if (typeof a.categoryName !== 'string' || !a.categoryName.trim() || a.categoryName.length > 100) {
    invalid('args.categoryName 必须为 1–100 字符');
  }
  if (!Number.isSafeInteger(a.parentSn) || a.parentSn < 0) invalid('args.parentSn 必须为非负整数');

  const identity = await resolveAssociationIdentity(context, selector);
  const before = await readArticleCategoriesFlat(context, identity);
  if (before.some(x => String(x.categoryName) === a.categoryName)) {
    invalid('栏目名称已存在：' + a.categoryName);
  }

  const payload = {
    shId: identity.shId,
    categoryName: a.categoryName,
    originName: '',
    parentSn: a.parentSn,
    isList: 2,
    listStyle: 1,
    sortType: 1,
    showTime: true,
    titleStyle: 1,
    publishTerm: 3,
    branchShow: false,
    branchUsable: [],
    online: 1,
    type: 1,
  };
  const created = await adminWrite(context, 'json', '/infoApp/category/add', payload);
  const categoryId = checkId(String(created.data?.id ?? ''), '新增栏目返回 id');

  const after = await readArticleCategoriesFlat(context, identity);
  const found = after.find(x => String(x.id) === categoryId);
  if (!found || String(found.categoryName) !== a.categoryName) {
    invalid('新增后栏目回查不符：' + categoryId);
  }

  const report = {
    schemaVersion: 1,
    command: 'create',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    id: categoryId,
    categoryName: a.categoryName,
    parentSn: a.parentSn,
    categorySn: found.categorySn ?? null,
    online: found.online ?? null,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'article-category-create-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'article.category.create',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      categoryId,
      categoryName: a.categoryName,
      parentSn: a.parentSn,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

// Native isolated handler for article.list (zero legacy CLI dependencies).
import {
  DIGITS,
  invalid,
  listArticlesPage,
  parseSelector,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function list(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args ?? {};
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('args 必须为对象');
  for (const key of Object.keys(args)) {
    if (!['page', 'size', 'keyword', 'publishStatus', 'categorySn'].includes(key)) {
      invalid('args 只接受 page/size/keyword/publishStatus/categorySn');
    }
  }
  const page = args.page ?? 1;
  const size = args.size ?? 20;
  const keyword = args.keyword ?? '';
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) invalid('args.page 必须为 1–100000 的整数');
  if (!Number.isSafeInteger(size) || size < 1 || size > 20) invalid('args.size 必须为 1–20 的整数');
  if (typeof keyword !== 'string' || keyword.length > 100) invalid('args.keyword 必须为不超过 100 字符的字符串');
  if (args.publishStatus !== undefined && ![0, 1, '0', '1'].includes(args.publishStatus)) {
    invalid('args.publishStatus 必须为 0/1');
  }
  if (args.categorySn !== undefined && (typeof args.categorySn !== 'string' || !DIGITS.test(args.categorySn))) {
    invalid('args.categorySn 必须为数字字符串');
  }

  const identity = await resolveAssociationIdentity(context, selector);
  const data = await listArticlesPage(context, identity, {
    page,
    size,
    ...(keyword !== '' ? { keyword } : {}),
    ...(args.publishStatus !== undefined ? { publishStatus: args.publishStatus } : {}),
    ...(args.categorySn !== undefined ? { categorySn: args.categorySn } : {}),
  });
  if (data.list.length > size) invalid('article.list 返回条目超过请求 size');
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'article.list',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      count: data.count,
      list: data.list,
      page,
      size,
      ...(keyword ? { keyword } : {}),
      ...(args.publishStatus !== undefined ? { publishStatus: args.publishStatus } : {}),
      ...(args.categorySn !== undefined ? { categorySn: args.categorySn } : {}),
    },
    observedAt: new Date().toISOString(),
  };
}

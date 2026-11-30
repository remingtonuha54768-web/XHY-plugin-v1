// Native isolated handler for article.detail (zero legacy CLI dependencies).
import {
  checkId,
  invalid,
  parseSelector,
  readArticleDetail,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function detail(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  for (const key of Object.keys(args)) if (key !== 'id') invalid('args 只接受 id');
  const articleId = checkId(args.id, 'args.id');

  const identity = await resolveAssociationIdentity(context, selector);
  const data = await readArticleDetail(context, identity, articleId);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'article.detail',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data,
    observedAt: new Date().toISOString(),
  };
}

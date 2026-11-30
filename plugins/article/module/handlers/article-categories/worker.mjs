// Native isolated handler for article.categories (zero legacy CLI dependencies).
import {
  parseSelector,
  readCategoryListNormalized,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function categories(input, _config, context = {}) {
  const selector = parseSelector(input);
  const identity = await resolveAssociationIdentity(context, selector);
  const rows = await readCategoryListNormalized(context, identity);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'article.categories',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: { categories: rows },
    observedAt: new Date().toISOString(),
  };
}

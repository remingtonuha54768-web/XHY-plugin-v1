// Native isolated handler for article.delete (zero legacy CLI dependencies).
import {
  adminReadRaw,
  adminWrite,
  checkId,
  commitJsonReport,
  invalid,
  parseSelector,
  readArticleDetail,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

const DELETED_ARTICLE_ERRNOS = [404, 447];

function isConfirmedDeletedDetail(res) {
  const rawErrno = res?.errno;
  if (rawErrno === null || rawErrno === undefined || rawErrno === '' || typeof rawErrno === 'boolean') {
    return { status: 'pending-verify', deleted: false, reason: 'missing-errno', errno: null };
  }
  const errno = Number(rawErrno);
  if (!Number.isFinite(errno)) {
    return { status: 'pending-verify', deleted: false, reason: `invalid-errno=${String(rawErrno)}`, errno: null };
  }
  if (DELETED_ARTICLE_ERRNOS.includes(errno)) {
    return { status: 'deleted', deleted: true, reason: `errno=${errno}`, errno };
  }
  if (errno !== 0) {
    return { status: 'pending-verify', deleted: false, reason: `unexpected errno=${errno}`, errno };
  }
  const d = res.data;
  if (d && typeof d === 'object' && (d.deleted === true || d.deleted === 1 || d.isDeleted === true || d.isDeleted === 1)) {
    return { status: 'deleted', deleted: true, reason: 'soft-deleted', errno: 0 };
  }
  if (!d || typeof d !== 'object') {
    // Do NOT treat errno=0 with null/empty data as confirmed deleted (host normalizes missing data to null).
    return { status: 'pending-verify', deleted: false, reason: 'empty-detail-unconfirmed', errno: 0 };
  }
  return { status: 'still-active', deleted: false, reason: 'still-active', errno: 0 };
}

export async function remove(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  for (const key of Object.keys(args)) {
    if (!['articleIds', 'expectedTitle'].includes(key)) invalid('args 只接受 articleIds/expectedTitle');
  }
  if (!Array.isArray(args.articleIds) || args.articleIds.length < 1 || args.articleIds.length > 50) {
    invalid('args.articleIds 必须为 1–50 个');
  }
  const articleIds = args.articleIds.map(x => checkId(x, 'args.articleIds[]'));
  if (new Set(articleIds).size !== articleIds.length) invalid('args.articleIds 不能重复');
  if (typeof args.expectedTitle !== 'string' || !args.expectedTitle.trim() || args.expectedTitle.length > 150) {
    invalid('args.expectedTitle 必须为 1–150 字符');
  }

  const identity = await resolveAssociationIdentity(context, selector);
  const verifiedTargets = [];
  for (const id of articleIds) {
    const detail = await readArticleDetail(context, identity, id);
    if (detail.deleted === true || detail.deleted === 1 || detail.isDeleted === true || detail.isDeleted === 1) {
      invalid(`目标文章已处于删除状态，拒绝重复删除：${id}`);
    }
    const title = String(detail.title ?? '');
    if (!title.includes(args.expectedTitle)) {
      invalid(`删除前标题核对不匹配：articleId=${id} 实际标题="${title}" 未包含 expectedTitle="${args.expectedTitle}"`);
    }
    verifiedTargets.push({ id, title });
  }

  const response = await adminWrite(context, 'json', '/infoApp/article/batchDelete', {
    shId: identity.shId,
    articleIds,
  });
  const delReport = {
    schemaVersion: 1,
    command: 'delete',
    status: 'accepted',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    articleIds,
    expectedTitle: args.expectedTitle,
    targets: verifiedTargets,
    response: { errno: Number(response.errno), errmsg: String(response.errmsg ?? '') },
  };
  const { reportFile: deleteReportFile } = await commitJsonReport(context, 'article-delete-report.json', delReport);
  await context.progress?.(1, 2);

  // Independently verify EVERY frozen target articleId via GET /infoApp/article/{id}/detail
  // (immune to pagination/search-index blind spots when >20 articles share a title).
  // Preserve per-ID confirmed/unconfirmed evidence even when one or more readbacks fail or time out.
  const perIdResults = [];
  const stillActiveIds = [];
  const pendingVerifyIds = [];
  for (const target of verifiedTargets) {
    try {
      const after = await adminReadRaw(
        context,
        'get',
        `/infoApp/article/${target.id}/detail`,
        { shId: identity.shId },
        { allowedErrnos: DELETED_ARTICLE_ERRNOS }
      );
      const verdict = isConfirmedDeletedDetail(after);
      perIdResults.push({
        id: target.id,
        title: target.title,
        status: verdict.status,
        deleted: verdict.deleted,
        errno: verdict.errno,
        reason: verdict.reason,
      });
      if (verdict.status === 'still-active') stillActiveIds.push(target.id);
      else if (verdict.status !== 'deleted') pendingVerifyIds.push(target.id);
    } catch (readbackErr) {
      perIdResults.push({
        id: target.id,
        title: target.title,
        status: 'pending-verify',
        deleted: false,
        errno: null,
        reason: 'readback-error',
        error: String(readbackErr?.message ?? readbackErr).slice(0, 300),
      });
      pendingVerifyIds.push(target.id);
    }
  }
  const remainingIds = [...stillActiveIds, ...pendingVerifyIds];
  const verifyReport = {
    schemaVersion: 1,
    command: 'verify-by-id',
    status: remainingIds.length === 0 ? 'complete' : 'incomplete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    expectedTitle: args.expectedTitle,
    results: perIdResults,
    confirmedDeletedCount: perIdResults.filter(r => r.status === 'deleted').length,
    stillActiveCount: stillActiveIds.length,
    pendingVerifyCount: pendingVerifyIds.length,
    remainingCount: remainingIds.length,
  };
  const { reportFile: verifyReportFile } = await commitJsonReport(context, 'article-delete-verify.json', verifyReport);
  if (remainingIds.length > 0) {
    const parts = [];
    if (stillActiveIds.length) parts.push(`仍存活=${stillActiveIds.join(',')}`);
    if (pendingVerifyIds.length) parts.push(`待核验=${pendingVerifyIds.join(',')}`);
    invalid(`文章删除回查未全部确认删除（${parts.join('；')}），已保存逐篇证据：${verifyReportFile}`);
  }
  await context.progress?.(2, 2);

  const now = new Date().toISOString();
  return {
    schemaVersion: 1,
    capabilityId: 'article.delete',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      deletedCount: articleIds.length,
      errno: 0,
      verifyCount: remainingIds.length,
      deleteReportFile,
      verifyReportFile,
      observedAt: now,
    },
    observedAt: now,
  };
}

// Native isolated handler for cert.records.list (zero legacy CLI dependencies).
import {
  commitJsonReport,
  invalid,
  parseSelector,
  resolveAssociationIdentity,
  searchMemberCerts,
} from '../../lib/admin-client.mjs';

export async function list(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  for (const key of Object.keys(args)) {
    if (!['certId', 'certType', 'page', 'size', 'keyword'].includes(key)) {
      invalid('args 只接受 certId/certType/page/size/keyword');
    }
  }
  if (!Number.isSafeInteger(args.certId) || args.certId < 1) invalid('args.certId 必须为正整数');
  if (![1, 2].includes(args.certType)) invalid('args.certType 必须为 1/2');
  const page = args.page ?? 1;
  const size = args.size ?? 20;
  const keyword = args.keyword ?? '';
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) invalid('args.page 必须为 1–100000 的整数');
  if (!Number.isSafeInteger(size) || size < 1 || size > 20) invalid('args.size 必须为 1–20 的整数');
  if (typeof keyword !== 'string' || keyword.length > 100) invalid('args.keyword 必须为不超过 100 字符的字符串');

  const identity = await resolveAssociationIdentity(context, selector);
  const { total, list: rows } = await searchMemberCerts(context, identity, {
    certId: args.certId,
    certType: args.certType,
    page,
    size,
    keyword,
  });

  const report = {
    schemaVersion: 1,
    command: 'list',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: { certId: args.certId, certType: args.certType, page, size, keyword, total, list: rows },
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'cert-records-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.records.list',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      certId: args.certId,
      certType: args.certType,
      page,
      size,
      total,
      listCount: rows.length,
      list: rows,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

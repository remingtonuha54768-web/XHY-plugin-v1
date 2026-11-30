// Native isolated handler for cert.records.batch.delete (zero legacy CLI dependencies).
import {
  adminWrite,
  checkId,
  commitJsonReport,
  invalid,
  parseSelector,
  resolveAssociationIdentity,
  searchMemberCerts,
} from '../../lib/admin-client.mjs';

export async function remove(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  for (const key of Object.keys(args)) {
    if (!['ids', 'certId', 'certType'].includes(key)) invalid('args 含未知字段：' + key);
  }
  if (!Array.isArray(args.ids) || args.ids.length < 1 || args.ids.length > 20) {
    invalid('args.ids 必须为 1–20 个');
  }
  const ids = args.ids.map(x => checkId(x, 'args.ids[]'));
  if (new Set(ids).size !== ids.length) invalid('args.ids 不能重复');
  const certId = checkId(String(args.certId ?? ''), 'args.certId');
  const certType = Number(args.certType);
  if (![1, 2].includes(certType)) invalid('args.certType 必须为 1/2');

  const identity = await resolveAssociationIdentity(context, selector);
  const before = await searchMemberCerts(context, identity, { certId, certType, page: 1, size: 20 });
  const missingBefore = ids.filter(id => !before.list.some(r => String(r.id) === id));
  if (missingBefore.length) invalid('删除前列表缺少记录：' + missingBefore.join(','));

  await adminWrite(context, 'form', '/cert/deleteMemberCerts', {
    shId: identity.shId,
    ids: ids.join(','),
  });

  const after = await searchMemberCerts(context, identity, { certId, certType, page: 1, size: 20 });
  const remaining = ids.filter(id => after.list.some(r => String(r.id) === id));
  if (remaining.length) invalid('删除后记录仍存在：' + remaining.join(','));

  const report = {
    schemaVersion: 1,
    command: 'delete',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    ids,
    count: ids.length,
    certId,
    certType,
    beforeTotal: before.total,
    afterTotal: after.total,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'cert-records-batch-delete-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.records.batch.delete',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      ids,
      count: ids.length,
      certId,
      certType,
      beforeTotal: before.total,
      afterTotal: after.total,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

// Native isolated handler for cert.records.detail (zero legacy CLI dependencies).
import {
  checkId,
  commitJsonReport,
  invalid,
  parseSelector,
  readCertDetail,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function detail(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  for (const key of Object.keys(args)) if (key !== 'memberCertId') invalid('args 只接受 memberCertId');
  const memberCertId = checkId(args.memberCertId, 'args.memberCertId');

  const identity = await resolveAssociationIdentity(context, selector);
  const data = await readCertDetail(context, identity, memberCertId);
  const certIdNum = Number(data.certId);
  if (!Number.isSafeInteger(certIdNum) || certIdNum < 1) invalid('持证记录详情缺少有效 certId');
  const certName = String(data.certName ?? '').slice(0, 300);

  const report = {
    schemaVersion: 1,
    command: 'detail',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    memberCertId,
    data,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'cert-detail-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.records.detail',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      memberCertId,
      certId: certIdNum,
      certName,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

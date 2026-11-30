// Native isolated handler for cert.records.image.clear (zero legacy CLI dependencies).
import {
  adminWrite,
  checkId,
  commitJsonReport,
  invalid,
  parseSelector,
  readCertDetail,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function clear(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  for (const key of Object.keys(args)) {
    if (!['memberCertId', 'certId'].includes(key)) invalid('args 只接受 memberCertId/certId');
  }
  const memberCertId = checkId(args.memberCertId, 'args.memberCertId');
  const certId = checkId(args.certId, 'args.certId');

  const identity = await resolveAssociationIdentity(context, selector);
  const before = await readCertDetail(context, identity, memberCertId);
  if (String(before.certId) !== certId) invalid('记录模板与 certId 不符');
  const img = (before.formAnswers || []).find(f => f.fieldProperty === 'certImg');
  const beforeImage = String(img?.answer ?? '');

  await adminWrite(context, 'form', '/cert/batchDeleteMemberCertImg', {
    shId: identity.shId,
    ids: memberCertId,
    certId,
  });

  const after = await readCertDetail(context, identity, memberCertId);
  const afterImg = (after.formAnswers || []).find(f => f.fieldProperty === 'certImg');
  if (String(afterImg?.answer ?? '') !== '') invalid('回查 certImg 未清空');

  const awardStatus = Number(after.awardStatus);
  const report = {
    schemaVersion: 1,
    command: 'clear',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    memberCertId,
    certId,
    before: { certImg: beforeImage },
    after: { certImg: '' },
    awardStatus,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'cert-image-clear-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.records.image.clear',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      memberCertId,
      certId,
      beforeImage,
      afterImage: '',
      awardStatus,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

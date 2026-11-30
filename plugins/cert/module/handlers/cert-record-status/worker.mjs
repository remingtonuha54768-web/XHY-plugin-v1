// Native isolated handler for cert.records.status.update (zero legacy CLI dependencies).
import {
  adminWrite,
  checkId,
  commitJsonReport,
  invalid,
  parseSelector,
  readCertDetail,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function update(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  for (const key of Object.keys(args)) {
    if (!['memberCertId', 'certId', 'awardStatus'].includes(key)) invalid('args 含未知字段：' + key);
  }
  const memberCertId = checkId(args.memberCertId, 'args.memberCertId');
  const certId = checkId(args.certId, 'args.certId');
  const awardStatus = Number(args.awardStatus);
  if (![0, 1].includes(awardStatus)) invalid('args.awardStatus 必须为 0/1');

  const identity = await resolveAssociationIdentity(context, selector);
  const before = await readCertDetail(context, identity, memberCertId);
  if (String(before.certId) !== certId) invalid('记录模板与 certId 不符');
  if (!Array.isArray(before.formAnswers)) invalid('持证记录缺少 formAnswers');

  const payload = {
    shId: identity.shId,
    certId,
    memberCertId,
    companyId: String(before.companyId ?? '0'),
    userId: String(before.userId ?? ''),
    noticeReceiver: false,
    awardStatus,
    answers: before.formAnswers,
  };
  await adminWrite(context, 'json', '/cert/updateMemberCert', payload);

  const after = await readCertDetail(context, identity, memberCertId);
  if (Number(after.awardStatus) !== awardStatus) {
    invalid('回查 awardStatus 与目标不符：' + after.awardStatus);
  }

  const beforeAwardStatus = Number(before.awardStatus);
  const afterAwardStatus = Number(after.awardStatus);
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    memberCertId,
    certId,
    before: { awardStatus: beforeAwardStatus },
    after: { awardStatus: afterAwardStatus },
    noticeReceiver: false,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'cert-record-status-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.records.status.update',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      memberCertId,
      certId,
      beforeAwardStatus,
      afterAwardStatus,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

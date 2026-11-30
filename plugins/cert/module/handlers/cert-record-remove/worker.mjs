// Native isolated handler for cert.records.remove (zero legacy CLI dependencies).
import {
  adminReadRaw,
  adminWrite,
  checkId,
  commitJsonReport,
  invalid,
  parseSelector,
  readCertDetail,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

const CONFIRMED_ABSENT_ERRNOS = [447];

export async function remove(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  const memberCertId = checkId(args.memberCertId, 'args.memberCertId');
  const certId = checkId(args.certId, 'args.certId');

  const identity = await resolveAssociationIdentity(context, selector);
  const before = await readCertDetail(context, identity, memberCertId);
  if (String(before.certId) !== certId) invalid('记录模板与 certId 不符');

  await adminWrite(context, 'form', '/cert/deleteMemberCert', {
    shId: identity.shId,
    id: memberCertId,
  });

  // Read back with explicit allowedErrnos=[447] (confirmed "certificate does not exist").
  // Timeouts, network errors, session expiry (401/556), version expiry (496), and unexpected errnos
  // propagate directly as unverified failures instead of being misclassified as deleted=true.
  const after = await adminReadRaw(
    context,
    'get',
    '/cert/certDetail',
    { shId: identity.shId, memberCertId },
    { allowedErrnos: CONFIRMED_ABSENT_ERRNOS }
  );
  const afterErrno = Number(after?.errno);
  if (afterErrno === 0) invalid('删除后持证记录仍可读取：' + memberCertId);
  if (!CONFIRMED_ABSENT_ERRNOS.includes(afterErrno)) {
    invalid(`删除后持证记录回查返回未预期状态（errno=${String(after?.errno)}），结果待核验`);
  }

  const beforeSummary = {
    certName: before.certName ?? '',
    certOwn: before.certOwn ?? '',
    awardStatus: Number(before.awardStatus ?? 0),
  };
  const report = {
    schemaVersion: 1,
    command: 'remove',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    memberCertId,
    certId,
    before: beforeSummary,
    deleted: true,
    afterErrno,
    noticeSent: false,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'cert-record-remove-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.records.remove',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      memberCertId,
      certId,
      deleted: true,
      afterErrno,
      before: beforeSummary,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

// Native isolated handler for cert.template.default (zero legacy CLI dependencies).
import {
  adminRead,
  adminWrite,
  checkId,
  commitJsonReport,
  invalid,
  parseSelector,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function set(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  const certId = checkId(args.certId, 'args.certId');
  if (typeof args.certName !== 'string' || !args.certName.trim() || args.certName.length > 100) {
    invalid('args.certName 必须为 1–100 字符');
  }

  const identity = await resolveAssociationIdentity(context, selector);
  const before = (await adminRead(context, 'get', '/cert/getDefaultCert', { shId: identity.shId })).data ?? {};
  const payload = {
    ...before,
    shId: identity.shId,
    defaultPersonalCert: Number.isSafeInteger(Number(certId)) ? Number(certId) : certId,
    defaultPersonalCertName: args.certName,
  };
  await adminWrite(context, 'json', '/cert/updateDefaultCert', payload);

  const after = (await adminRead(context, 'get', '/cert/getDefaultCert', { shId: identity.shId })).data ?? {};
  if (String(after.defaultPersonalCert) !== certId || String(after.defaultPersonalCertName) !== args.certName) {
    invalid('默认证书模板回查不符');
  }

  const beforeSummary = {
    certId: String(before.defaultPersonalCert ?? ''),
    certName: String(before.defaultPersonalCertName ?? ''),
  };
  const afterSummary = { certId, certName: args.certName };
  const report = {
    schemaVersion: 1,
    command: 'set',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    before: beforeSummary,
    after: afterSummary,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'cert-template-default-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.template.default',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      before: beforeSummary,
      after: afterSummary,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

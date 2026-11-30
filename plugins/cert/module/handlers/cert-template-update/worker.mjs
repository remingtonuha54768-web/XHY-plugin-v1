// Native isolated handler for cert.template.update (zero legacy CLI dependencies).
import {
  adminWrite,
  checkId,
  commitJsonReport,
  invalid,
  listCertTemplates,
  parseSelector,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function update(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  const certId = checkId(args.certId, 'args.certId');
  if (typeof args.certName !== 'string' || !args.certName.trim() || args.certName.length > 100) {
    invalid('args.certName 必须为 1–100 字符');
  }

  const identity = await resolveAssociationIdentity(context, selector);
  const before = await listCertTemplates(context, identity, { page: 1, limit: 1000 });
  const found = before.find(t => String(t.id) === certId);
  if (!found) invalid('模板不存在：' + certId);

  const payload = { ...found, shId: identity.shId, certName: args.certName };
  await adminWrite(context, 'json', '/cert/updateCert', payload);

  const after = await listCertTemplates(context, identity, { page: 1, limit: 1000 });
  const current = after.find(t => String(t.id) === certId);
  if (!current || String(current.certName) !== args.certName) invalid('编辑后模板名称回查不符');

  const beforeCertName = String(found.certName ?? '');
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    id: certId,
    beforeCertName,
    certName: args.certName,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'cert-template-update-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.template.update',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      certId,
      beforeCertName,
      certName: args.certName,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

// Native isolated handler for cert.template.remove (zero legacy CLI dependencies).
import {
  adminWrite,
  checkId,
  commitJsonReport,
  invalid,
  listCertTemplates,
  parseSelector,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function remove(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  const certId = checkId(args.certId, 'args.certId');
  if (args.confirmCertId !== certId) invalid('args.confirmCertId 必须与 args.certId 一致');

  const identity = await resolveAssociationIdentity(context, selector);
  const before = await listCertTemplates(context, identity, { page: 1, limit: 1000 });
  const found = before.find(t => String(t.id) === certId);
  if (!found) invalid('模板不存在：' + certId);

  await adminWrite(context, 'form', '/cert/deleteCert', { shId: identity.shId, certId });

  const after = await listCertTemplates(context, identity, { page: 1, limit: 1000 });
  if (after.some(t => String(t.id) === certId)) invalid('删除后模板仍存在：' + certId);

  const certName = String(found.certName ?? '');
  const report = {
    schemaVersion: 1,
    command: 'delete',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    id: certId,
    certName,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'cert-template-remove-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.template.remove',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      certId,
      certName,
      removed: true,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

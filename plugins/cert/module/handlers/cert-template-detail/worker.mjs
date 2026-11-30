// Native isolated handler for cert.templates.detail (zero legacy CLI dependencies).
import {
  adminRead,
  checkId,
  commitJsonReport,
  invalid,
  parseSelector,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function detail(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  for (const key of Object.keys(args)) if (key !== 'certId') invalid('args 只接受 certId');
  const certId = checkId(args.certId, 'args.certId');

  const identity = await resolveAssociationIdentity(context, selector);
  const res = await adminRead(context, 'get', '/cert/templateDetail', { shId: identity.shId, id: certId });
  const data = res.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) invalid('证书模板详情必须为对象');

  const certName = String(data.certName ?? '').slice(0, 300);
  const formId = data.formId === undefined ? null : (typeof data.formId === 'number' || typeof data.formId === 'string' ? data.formId : null);
  const pageCount = Array.isArray(data.pages) ? data.pages.length : 0;

  const report = {
    schemaVersion: 1,
    command: 'detail',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    certId,
    data,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'cert-template-detail-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.templates.detail',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      certId,
      certName,
      formId,
      pageCount,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

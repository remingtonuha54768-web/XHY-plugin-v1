// Native isolated handler for cert.template.create (zero legacy CLI dependencies).
import {
  adminWrite,
  commitJsonReport,
  invalid,
  listCertTemplates,
  parseSelector,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function create(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  if (typeof args.certName !== 'string' || !args.certName.trim() || args.certName.length > 100) {
    invalid('args.certName 必须为 1–100 字符');
  }

  const identity = await resolveAssociationIdentity(context, selector);
  const before = await listCertTemplates(context, identity, { page: 1, limit: 1000 });
  if (before.some(t => String(t.certName) === args.certName)) {
    invalid('模板名称已存在：' + args.certName);
  }

  const payload = {
    shId: identity.shId,
    certName: args.certName,
    certFee: 0,
    type: 1,
    isOnlyOne: false,
    directoryShow: true,
    expiredNotice: false,
    noticeRuleDay: 0,
    applyEnable: false,
    multiTemplate: false,
    defaultPageId: 0,
    temporaryValid: false,
  };
  await adminWrite(context, 'json', '/cert/createCert', payload);

  const after = await listCertTemplates(context, identity, { page: 1, limit: 1000 });
  const matches = after.filter(t => String(t.certName) === args.certName);
  if (matches.length !== 1) invalid('新增后无法唯一定位模板：' + matches.length);
  const id = String(matches[0].id);

  const report = {
    schemaVersion: 1,
    command: 'create',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    id,
    certName: args.certName,
    formId: String(matches[0].formId ?? ''),
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'cert-template-create-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.template.create',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      id,
      certName: args.certName,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

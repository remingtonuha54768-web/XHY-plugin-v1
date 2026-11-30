// Native isolated handler for cert.template.page.add (zero legacy CLI dependencies).
import {
  adminWrite,
  checkId,
  commitJsonReport,
  invalid,
  listCertTemplates,
  parseSelector,
  readTemplatePages,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function add(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  const certId = checkId(args.certId, 'args.certId');
  if (typeof args.pageName !== 'string' || !args.pageName.trim() || args.pageName.length > 100) {
    invalid('args.pageName 必须为 1–100 字符');
  }

  const identity = await resolveAssociationIdentity(context, selector);
  const templates = await listCertTemplates(context, identity, { page: 1, limit: 1000 });
  const tpl = templates.find(t => String(t.id) === certId);
  if (!tpl) invalid('模板不存在：' + certId);
  const formId = checkId(String(tpl.formId ?? ''), '模板 formId');

  const before = await readTemplatePages(context, identity, formId);
  if (before.some(p => String(p.pageName) === args.pageName)) {
    invalid('页面名称已存在：' + args.pageName);
  }

  await adminWrite(context, 'json', '/form/addPage', {
    shId: identity.shId,
    formId,
    pageName: args.pageName,
    subjectType: 7,
  });

  const after = await readTemplatePages(context, identity, formId);
  const matches = after.filter(p => String(p.pageName) === args.pageName);
  if (matches.length !== 1) invalid('新增后无法唯一定位页面：' + matches.length);
  const pageId = String(matches[0].id);

  const report = {
    schemaVersion: 1,
    command: 'add',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    certId,
    formId,
    pageId,
    pageName: args.pageName,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'cert-template-page-add-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.template.page.add',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      certId,
      formId,
      pageId,
      pageName: args.pageName,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

// Native isolated handler for cert.template.page.update (zero legacy CLI dependencies).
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

export async function update(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  const certId = checkId(args.certId, 'args.certId');
  const pageId = checkId(args.pageId, 'args.pageId');
  if (typeof args.pageName !== 'string' || !args.pageName.trim() || args.pageName.length > 100) {
    invalid('args.pageName 必须为 1–100 字符');
  }

  const identity = await resolveAssociationIdentity(context, selector);
  const templates = await listCertTemplates(context, identity, { page: 1, limit: 1000 });
  const tpl = templates.find(t => String(t.id) === certId);
  if (!tpl) invalid('模板不存在：' + certId);
  const formId = checkId(String(tpl.formId ?? ''), '模板 formId');

  const before = await readTemplatePages(context, identity, formId);
  const found = before.find(p => String(p.id) === pageId);
  if (!found) invalid('页面不存在：' + pageId);
  if (before.some(p => String(p.id) !== pageId && String(p.pageName) === args.pageName)) {
    invalid('页面名称已存在：' + args.pageName);
  }

  const payload = { ...found, shId: identity.shId, pageName: args.pageName };
  delete payload.pageFieldAnswers;
  await adminWrite(context, 'json', '/form/updatePage', payload);

  const after = await readTemplatePages(context, identity, formId);
  const current = after.find(p => String(p.id) === pageId);
  if (!current || String(current.pageName) !== args.pageName) invalid('改名后页面名称回查不符');

  const beforePageName = String(found.pageName ?? '');
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    certId,
    formId,
    pageId,
    pageName: args.pageName,
    beforePageName,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'cert-template-page-update-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.template.page.update',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      certId,
      formId,
      pageId,
      beforePageName,
      pageName: args.pageName,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

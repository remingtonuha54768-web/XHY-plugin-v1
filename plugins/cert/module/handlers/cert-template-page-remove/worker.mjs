// Native isolated handler for cert.template.page.remove (zero legacy CLI dependencies).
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

export async function remove(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  const certId = checkId(args.certId, 'args.certId');
  const pageId = checkId(args.pageId, 'args.pageId');
  if (args.confirmPageId !== pageId) invalid('args.confirmPageId 必须与 args.pageId 一致');

  const identity = await resolveAssociationIdentity(context, selector);
  const templates = await listCertTemplates(context, identity, { page: 1, limit: 1000 });
  const tpl = templates.find(t => String(t.id) === certId);
  if (!tpl) invalid('模板不存在：' + certId);
  const formId = checkId(String(tpl.formId ?? ''), '模板 formId');

  const before = await readTemplatePages(context, identity, formId);
  const found = before.find(p => String(p.id) === pageId);
  if (!found) invalid('页面不存在：' + pageId);

  await adminWrite(context, 'form', '/form/deletePage', { shId: identity.shId, pageId });

  const after = await readTemplatePages(context, identity, formId);
  if (after.some(p => String(p.id) === pageId)) invalid('删除后页面仍存在：' + pageId);

  const pageName = String(found.pageName ?? '');
  const report = {
    schemaVersion: 1,
    command: 'delete',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    certId,
    formId,
    pageId,
    pageName,
    deleted: true,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'cert-template-page-remove-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.template.page.remove',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      certId,
      formId,
      pageId,
      pageName,
      removed: true,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

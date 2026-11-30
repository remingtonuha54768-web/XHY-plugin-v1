// Native isolated handler for cert.template.fields.inspect (zero legacy CLI dependencies).
import {
  checkId,
  commitJsonReport,
  invalid,
  parseSelector,
  readTemplatePages,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function inspect(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  for (const key of Object.keys(args)) if (key !== 'formId') invalid('args 只接受 formId');
  const formId = checkId(args.formId, 'args.formId');

  const identity = await resolveAssociationIdentity(context, selector);
  const rawPages = await readTemplatePages(context, identity, formId);
  const pages = rawPages.map(p => ({
    id: String(p.id ?? ''),
    pageName: String(p.pageName ?? ''),
    fields: (p.pageFieldAnswers ?? []).flatMap(g => g.fields ?? []).map(f => ({
      id: String(f.id ?? ''),
      fieldName: String(f.fieldName ?? ''),
      questionTitle: String(f.questionTitle ?? ''),
      paramType: String(f.paramType ?? ''),
      required: Boolean(f.required),
      fixed: Boolean(f.fixed),
      fieldProperty: String(f.fieldProperty ?? ''),
      refId: String(f.refId ?? ''),
      sortOrder: Number(f.sortOrder ?? 0),
    })),
  }));
  const pageCount = pages.length;
  const fieldCount = pages.reduce((n, p) => n + p.fields.length, 0);

  const report = {
    schemaVersion: 1,
    command: 'inspect',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    formId,
    pageCount,
    fieldCount,
    pages,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'cert-template-fields-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.template.fields.inspect',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      formId,
      pageCount,
      fieldCount,
      pages,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

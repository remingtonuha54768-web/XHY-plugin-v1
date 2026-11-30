// Native isolated handler for cert.template.field.update (zero legacy CLI dependencies).
import {
  adminWrite,
  checkId,
  commitJsonReport,
  flattenPageFields,
  invalid,
  parseSelector,
  readTemplatePages,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function update(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  const formId = checkId(args.formId, 'args.formId');
  const fieldId = checkId(args.fieldId, 'args.fieldId');
  if (typeof args.fieldName !== 'string' || !args.fieldName.trim() || args.fieldName.length > 100) {
    invalid('args.fieldName 必须为 1–100 字符');
  }

  const identity = await resolveAssociationIdentity(context, selector);
  const beforePages = await readTemplatePages(context, identity, formId);
  const before = flattenPageFields(beforePages);
  const field = before.find(f => String(f.id) === fieldId);
  if (!field) invalid('模板中找不到字段：' + fieldId);
  const page = beforePages.find(p => (p.pageFieldAnswers || []).some(g => (g.fields || []).some(f => String(f.id) === fieldId)));
  if (!page) invalid('无法确定字段所属页面');
  if (before.some(f => String(f.id) !== fieldId && (String(f.fieldName) === args.fieldName || String(f.questionTitle) === args.fieldName))) {
    invalid('字段名称已存在：' + args.fieldName);
  }

  const pageId = String(page.id);
  const base = { ...field };
  delete base.questionTitle;
  delete base.answer;
  delete base.answerValue;
  const payload = { ...base, shId: identity.shId, formId, pageId, id: fieldId, fieldName: args.fieldName };
  await adminWrite(context, 'json', '/form/save', payload);

  const after = flattenPageFields(await readTemplatePages(context, identity, formId));
  const updated = after.find(f => String(f.id) === fieldId);
  if (!updated || String(updated.fieldName) !== args.fieldName) invalid('编辑后字段名称回查不符');

  const beforeFieldName = String(field.fieldName ?? '');
  const afterFieldName = String(updated.fieldName);
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    formId,
    pageId,
    fieldId,
    beforeFieldName,
    fieldName: args.fieldName,
    afterFieldName,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'cert-template-field-update-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.template.field.update',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      formId,
      pageId,
      fieldId,
      beforeFieldName,
      fieldName: args.fieldName,
      afterFieldName,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

// Native isolated handler for cert.template.field.remove (zero legacy CLI dependencies).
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

export async function remove(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  const formId = checkId(args.formId, 'args.formId');
  const fieldId = checkId(args.fieldId, 'args.fieldId');
  if (args.confirmFieldId !== fieldId) invalid('args.confirmFieldId 必须与 args.fieldId 一致');

  const identity = await resolveAssociationIdentity(context, selector);
  const before = flattenPageFields(await readTemplatePages(context, identity, formId)).find(f => String(f.id) === fieldId);
  if (!before) invalid('模板中找不到字段：' + fieldId);

  await adminWrite(context, 'get', '/form/delete', { shId: identity.shId, id: fieldId });

  const after = flattenPageFields(await readTemplatePages(context, identity, formId));
  if (after.some(f => String(f.id) === fieldId)) invalid('删除后字段仍存在：' + fieldId);

  const fieldName = String(before.fieldName ?? '');
  const report = {
    schemaVersion: 1,
    command: 'delete',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    formId,
    fieldId,
    fieldName,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'cert-template-field-remove-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.template.field.remove',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      formId,
      fieldId,
      fieldName,
      removed: true,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

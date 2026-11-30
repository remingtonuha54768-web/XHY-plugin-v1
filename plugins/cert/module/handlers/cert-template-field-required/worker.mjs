// Native isolated handler for cert.template.field.required (zero legacy CLI dependencies).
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
  const required = Number(args.required);
  if (![0, 1].includes(required)) invalid('args.required 必须为 0 或 1');

  const identity = await resolveAssociationIdentity(context, selector);
  const before = flattenPageFields(await readTemplatePages(context, identity, formId)).find(f => String(f.id) === fieldId);
  if (!before) invalid('模板中找不到字段：' + fieldId);

  await adminWrite(context, 'form', '/form/isRequired', {
    shId: identity.shId,
    id: fieldId,
    required: String(required),
  });

  const after = flattenPageFields(await readTemplatePages(context, identity, formId)).find(f => String(f.id) === fieldId);
  if (!after || Boolean(after.required) !== Boolean(required)) invalid('回查 required 状态不符');

  const fieldName = String(before.fieldName ?? '');
  const beforeRequired = Boolean(before.required);
  const afterRequired = Boolean(after.required);
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    formId,
    fieldId,
    fieldName,
    beforeRequired,
    afterRequired,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'cert-template-field-required-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.template.field.required',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      formId,
      fieldId,
      fieldName,
      beforeRequired,
      afterRequired,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

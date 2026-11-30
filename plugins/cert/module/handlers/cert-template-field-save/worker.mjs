// Native isolated handler for cert.template.field.save (zero legacy CLI dependencies).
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

export async function create(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  const formId = checkId(args.formId, 'args.formId');
  const pageId = checkId(args.pageId, 'args.pageId');
  if (typeof args.fieldName !== 'string' || !args.fieldName.trim() || args.fieldName.length > 100) {
    invalid('args.fieldName 必须为 1–100 字符');
  }

  const identity = await resolveAssociationIdentity(context, selector);
  const before = flattenPageFields(await readTemplatePages(context, identity, formId));
  if (before.some(f => String(f.fieldName) === args.fieldName || String(f.questionTitle) === args.fieldName)) {
    invalid('字段名称已存在：' + args.fieldName);
  }
  const sortOrder = before.reduce((m, f) => Math.max(m, Number(f.sortOrder) || 0), 0) + 1;

  const payload = {
    shId: identity.shId,
    formId,
    pageId,
    subjectType: 7,
    paramType: 'input',
    refId: '-1',
    required: false,
    canExport: true,
    onShow: 1,
    editable: true,
    sortOrder,
    formParamLimit: {},
    option: [],
    fieldName: args.fieldName,
  };
  const saved = await adminWrite(context, 'json', '/form/save', payload);

  const after = flattenPageFields(await readTemplatePages(context, identity, formId));
  const matches = after.filter(f => String(f.fieldName) === args.fieldName || String(f.questionTitle) === args.fieldName);
  if (matches.length !== 1) invalid('新增后无法唯一定位字段：' + matches.length);
  const fieldId = String(matches[0].id);

  const report = {
    schemaVersion: 1,
    command: 'create',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    formId,
    pageId,
    fieldId,
    fieldName: args.fieldName,
    responseData: saved.data ?? null,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'cert-template-field-save-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.template.field.save',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      formId,
      pageId,
      fieldId,
      fieldName: args.fieldName,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

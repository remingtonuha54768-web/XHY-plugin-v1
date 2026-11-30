// Native isolated handler for cert.records.field.update (zero legacy CLI dependencies).
import {
  adminWrite,
  checkId,
  commitJsonReport,
  invalid,
  parseSelector,
  readCertDetail,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

const ALLOWED_FIELDS = new Set(['certNo', 'awardTime', 'expireTime', 'username']);

export async function update(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  for (const key of Object.keys(args)) {
    if (!['memberCertId', 'certId', 'fieldProperty', 'newValue', 'expectedOld'].includes(key)) {
      invalid('args 含未知字段：' + key);
    }
  }
  const memberCertId = checkId(args.memberCertId, 'args.memberCertId');
  const certId = checkId(args.certId, 'args.certId');
  if (!ALLOWED_FIELDS.has(args.fieldProperty)) {
    invalid('args.fieldProperty 只支持 certNo/awardTime/expireTime/username');
  }
  if (typeof args.newValue !== 'string' || !args.newValue.trim() || args.newValue.length > 200) {
    invalid('args.newValue 必须为 1–200 字符');
  }
  const expectedOld = args.expectedOld === undefined ? undefined : String(args.expectedOld);

  const identity = await resolveAssociationIdentity(context, selector);
  const before = await readCertDetail(context, identity, memberCertId);
  if (String(before.certId) !== certId) invalid('记录模板与 certId 不符');
  if (!Array.isArray(before.formAnswers)) invalid('持证记录缺少 formAnswers');

  const field = before.formAnswers.find(f => f.fieldProperty === args.fieldProperty);
  if (!field) invalid('记录缺少字段：' + args.fieldProperty);
  if (!['input', 'date'].includes(field.paramType)) invalid('暂不支持字段类型：' + field.paramType);

  const beforeValue = String(field.answerItems?.[0]?.answer ?? '');
  if (expectedOld !== undefined && beforeValue !== expectedOld) {
    invalid('旧值与 expectedOld 不符');
  }

  const answers = JSON.parse(JSON.stringify(before.formAnswers));
  const target = answers.find(f => f.fieldProperty === args.fieldProperty);
  target.answer = args.newValue;
  target.answerItems = [{ answer: args.newValue }];

  const payload = {
    shId: identity.shId,
    certId,
    memberCertId,
    companyId: String(before.companyId ?? '0'),
    userId: String(before.userId ?? ''),
    noticeReceiver: false,
    awardStatus: Number(before.awardStatus),
    answers,
  };
  await adminWrite(context, 'json', '/cert/updateMemberCert', payload);

  const after = await readCertDetail(context, identity, memberCertId);
  const afterField = (after.formAnswers || []).find(f => f.fieldProperty === args.fieldProperty);
  const afterValue = String(afterField?.answerItems?.[0]?.answer ?? '');
  if (afterValue !== args.newValue) invalid('回查字段值与目标不符');

  const awardStatus = Number(after.awardStatus);
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    memberCertId,
    certId,
    fieldProperty: args.fieldProperty,
    before: { value: beforeValue },
    after: { value: afterValue },
    awardStatus,
    noticeReceiver: false,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'cert-record-field-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.records.field.update',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      memberCertId,
      certId,
      fieldProperty: args.fieldProperty,
      beforeValue,
      afterValue,
      awardStatus,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

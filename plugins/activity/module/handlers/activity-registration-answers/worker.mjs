// Native isolated handler for activity.registrations.{answers,experts.answers}.* (activity@2.0.0).
import {
  adminReadData,
  adminWrite,
  commitJsonReport,
  entityId,
  fail,
  findRegistrations,
  hash,
  id,
  inputHash,
  parseSelector,
  record,
  requireRegistration,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';
import { findExpert, readRegistrationConfig } from '../../lib/registration-inspect.mjs';

const unchangedRegistrationFields = [
  'registrationStatus', 'suId', 'userId', 'memberId', 'companyId',
  'checkStatus', 'checkTime', 'adminNote', 'reminder', 'agendaIds', 'tagIds',
];

function scoped(row, scope) {
  return record(row) && Object.entries(scope).every(([key, expected]) => row[key] != null && id(row[key]) === expected);
}

function fieldsIn(pages, formScope, recordId, { allowTemplateGroups = false } = {}) {
  if (!Array.isArray(pages)) fail('报名答案页面不是数组', 'RESPONSE_INVALID');
  const entries = [];
  for (const page of pages) {
    if (!scoped(page, formScope)) fail('报名答案页面的表单或协会归属不匹配', 'SCOPE_MISMATCH');
    const pageScope = { ...formScope, pageId: id(page.id, '页面 ID') };
    if (!Array.isArray(page.pageFieldAnswers)) fail('报名答案组不是数组', 'RESPONSE_INVALID');
    for (const group of page.pageFieldAnswers) {
      const template = allowTemplateGroups && record(group) &&
        [group.id, group.recordId, group.userId].every(value => value == null) &&
        Object.entries(pageScope).every(([key, value]) => group[key] == null || id(group[key]) === value);
      if (!template && !scoped(group, { ...pageScope, recordId })) {
        fail('答案组的表单、页面或报名归属不匹配', 'SCOPE_MISMATCH');
      }
      if (!Array.isArray(group.fields)) fail('报名字段答案不是数组', 'RESPONSE_INVALID');
      const answerId = group.id == null ? null : entityId(group.id, '答案组 ID');
      for (const field of group.fields) {
        if (!scoped(field, pageScope) || (field.recordId != null && id(field.recordId) !== recordId) ||
          (field.answerId != null && id(field.answerId) !== answerId)) {
          fail('报名字段的页面、报名或答案组归属不匹配', 'SCOPE_MISMATCH');
        }
        if (template && (field.recordId != null || [field.answer, field.answerItems, field.subFormAnswers]
          .some(value => value != null && value !== '' && !(Array.isArray(value) && value.length === 0)))) {
          fail('专家表单模板含有未绑定的记录或答案', 'SCOPE_MISMATCH');
        }
        entries.push({ pageId: pageScope.pageId, answerId, fieldId: entityId(field.id, '报名字段 ID'), field });
      }
    }
  }
  return entries;
}

async function readState(context, identity, { activityId, registrationId, registrationStatus }) {
  const config = await readRegistrationConfig(context, identity, activityId);
  const { formId, id: signUpId } = config;
  if (!formId || formId === '0') fail('活动未返回可核对的报名表单 ID', 'SCOPE_MISMATCH');
  const scope = { activityId, registrationStatus };
  const row = requireRegistration(await findRegistrations(context, identity, scope, [registrationId]), registrationId);
  if (!scoped(row, { suId: signUpId })) fail('报名行与活动报名配置不匹配', 'SCOPE_MISMATCH');
  const formScope = { shId: identity.shId, formId };
  const pages = await adminReadData(context, 'get', '/form/pageWithAnswer', { ...formScope, recordId: registrationId });
  const entries = fieldsIn(pages, formScope, registrationId);
  return { formId, signUpId, pages, entries, row };
}

function selectText(state, { fieldId, answerId, registrationId }) {
  const targets = state.entries.filter(row => row.fieldId === fieldId && row.answerId === answerId);
  if (targets.length !== 1) fail('指定报名答案组内找不到唯一字段', 'SCOPE_MISMATCH');
  const target = targets[0];
  if (!scoped(target.field, { recordId: registrationId, answerId })) {
    fail('字段缺少可核对的报名行或答案组 ID', 'SCOPE_MISMATCH');
  }
  const { paramType, answerItems } = target.field;
  if (paramType !== 'input' || !Array.isArray(answerItems) || answerItems.length > 1 ||
    answerItems.some(item => !item || typeof item.answer !== 'string' || Object.keys(item).length !== 1)) {
    fail('目标字段未返回可编码的单值文本答案', 'RESPONSE_INVALID');
  }
  return { target, text: answerItems[0]?.answer ?? '' };
}

function preservedHash(state, target) {
  const otherAnswers = state.entries.filter(entry => entry !== target).map(({ pageId, answerId, fieldId, field }) => hash({
    pageId, answerId, fieldId,
    answerItems: field.answerItems ?? null,
    answer: field.answer ?? null,
    subFormAnswers: field.subFormAnswers ?? null,
  })).sort();
  const row = Object.fromEntries(unchangedRegistrationFields.map(field => [field, state.row[field] ?? null]));
  const targetField = { pageId: target.pageId, fieldProperty: target.field.fieldProperty ?? null, paramType: target.field.paramType };
  return hash({ formId: state.formId, signUpId: state.signUpId, row, otherAnswers, targetField });
}

export async function inspect(input, _config, context = {}) {
  const selector = parseSelector(input);
  const identity = await resolveAssociationIdentity(context, selector);
  const scope = { registrationStatus: 1, ...input.args };
  const { activityId, registrationId } = scope;
  const state = await readState(context, identity, scope);
  const capabilityId = 'activity.registrations.answers.inspect';
  const summary = {
    activityId, registrationId, formId: state.formId, signUpId: state.signUpId,
    pageCount: state.pages.length, fieldCount: state.entries.length,
  };
  const report = {
    schemaVersion: 1,
    capabilityId,
    status: 'complete',
    identity,
    inputSha256: inputHash(input),
    summary,
    result: state.pages,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-registration-answers-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId,
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity,
    data: { ...summary, reportFile, reportSha256 },
  };
}

async function expertInspect(input, _config, context = {}) {
  const selector = parseSelector(input);
  const identity = await resolveAssociationIdentity(context, selector);
  const { activityId, expertRecordId } = input.args;
  const { signUpId, expertFormId, row } = await findExpert(context, identity, input.args);
  if (!expertFormId) fail('活动未返回可核对的专家提交表单 ID', 'SCOPE_MISMATCH');
  const formScope = { shId: identity.shId, formId: expertFormId };
  const pages = await adminReadData(context, 'get', '/form/pageWithAnswer', { ...formScope, recordId: expertRecordId });
  const entries = fieldsIn(pages, formScope, expertRecordId, { allowTemplateGroups: true });
  const answerGroupCount = pages.flatMap(page => page.pageFieldAnswers).filter(group => group.id != null).length;
  const capabilityId = 'activity.registrations.experts.answers.inspect';
  const summary = {
    activityId, expertRecordId, expertFormId, signUpId,
    submitted: row.signStatus === true || row.signStatus === 1,
    pageCount: pages.length, fieldCount: entries.length, answerGroupCount,
  };
  const report = {
    schemaVersion: 1,
    capabilityId,
    status: 'complete',
    identity,
    inputSha256: inputHash(input),
    summary,
    result: pages,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-registration-answers-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId,
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity,
    data: { ...summary, reportFile, reportSha256 },
  };
}

async function updateText(input, _config, context = {}) {
  const selector = parseSelector(input);
  const identity = await resolveAssociationIdentity(context, selector);
  const { activityId, registrationId, registrationStatus = 1, fieldId, answerId, expectedText, text } = input.args;
  const scope = { activityId, registrationId, registrationStatus };
  const state = await readState(context, identity, scope);
  const { target, text: beforeText } = selectText(state, { ...scope, fieldId, answerId });
  if (beforeText !== expectedText) fail('字段当前文本与预期原值不符', 'READBACK_MISMATCH');
  if (beforeText === text) fail('目标文本已是当前值', 'INVALID_INPUT');

  const capabilityId = 'activity.registrations.answers.text.update';
  const plan = {
    ...scope, fieldId, answerId, formId: state.formId, signUpId: state.signUpId,
    beforeText, text, preservedSha256: preservedHash(state, target),
  };
  await adminWrite(context, 'json', '/signUp/updateSingleFieldAns', {
    shId: identity.shId,
    fieldId,
    recordId: registrationId,
    answerId,
    answers: text.length ? [{ answer: text }] : [],
  });

  const afterState = await readState(context, identity, plan);
  const { target: afterTarget, text: afterText } = selectText(afterState, plan);
  const textMatched = afterText === plan.text;
  const preservedMatched = preservedHash(afterState, afterTarget) === plan.preservedSha256;
  if (!textMatched || !preservedMatched) fail('报名文本答案写入后回查核验未通过', 'READBACK_MISMATCH');

  const report = {
    schemaVersion: 1,
    capabilityId,
    status: 'verified',
    identity,
    inputSha256: inputHash(input),
    plan,
    after: { text: afterText, textMatched, preservedMatched },
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-registration-answers-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId,
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    data: {
      activityId, registrationId, formId: state.formId, signUpId: state.signUpId,
      fieldId, answerId, verified: true, reportFile, reportSha256,
    },
  };
}

export { expertInspect as 'expert-inspect', updateText as 'update-text' };

'use strict';

const Ajv = require('ajv/dist/2020').default;
const {id, hash} = require('../core/values.cjs');
const {failure} = require('../core/transport/read.cjs');
const {writeNew} = require('../core/runs/storage.cjs');
const {openAdmin, newReportPath, loadReceipt, receipt, commit} = require('./admin-transaction.cjs');
const {findRegistrations, requireRegistration, lockRegistrations} = require('./activity-registrations.cjs');
const {readRegistrationConfig, findExpert} = require('./activity-registration-inspect.cjs');
const {redact} = require('../../shy-api.cjs');

const inspectCapability = 'activity.registrations.answers.inspect';
const expertInspectCapability = 'activity.registrations.experts.answers.inspect';
const updateCapability = 'activity.registrations.answers.text.update';
const form = {contractId: 'admin.activity.registrations.answers.inspect.v1', method: 'get',
  endpoint: '/form/pageWithAnswer', effect: 'read'};
const update = {contractId: 'admin.activity.registrations.answers.text.update.v1', method: 'json',
  endpoint: '/signUp/updateSingleFieldAns', effect: 'write'};
const ajv = new Ajv({strict: true, ownProperties: true});
const inspectInput = ajv.compile(require('../../plugins/activity/module/schemas/registration.answers.inspect.input.json'));
const expertInspectInput = ajv.compile(require('../../plugins/activity/module/schemas/registration.answers.expert-inspect.input.json'));
const updateInput = ajv.compile(require('../../plugins/activity/module/schemas/registration.answers.update-text.input.json'));

function scoped(row, scope) {
  return row && typeof row === 'object' && !Array.isArray(row) &&
    Object.entries(scope).every(([key, expected]) => row[key] != null && id(row[key]) === expected);
}

function positiveId(value, label) {
  const result = id(value, label);
  if (result === '0') throw failure('RESPONSE_INVALID', label + '无效', true);
  return result;
}

function fieldsIn(pages, formScope, recordId, {allowTemplateGroups = false} = {}) {
  if (!Array.isArray(pages)) throw failure('RESPONSE_INVALID', '报名答案页面不是数组', true);
  const entries = [];
  for (const page of pages) {
    if (!scoped(page, formScope)) throw failure('SCOPE_MISMATCH', '报名答案页面的表单或协会归属不匹配', true);
    const pageScope = {...formScope, pageId: id(page.id, '页面 ID')};
    if (!Array.isArray(page.pageFieldAnswers)) throw failure('RESPONSE_INVALID', '报名答案组不是数组', true);
    for (const group of page.pageFieldAnswers) {
      const template = allowTemplateGroups && group && typeof group === 'object' && !Array.isArray(group) &&
        [group.id, group.recordId, group.userId].every(value => value == null) &&
        Object.entries(pageScope).every(([key, value]) => group[key] == null || id(group[key]) === value);
      if (!template && !scoped(group, {...pageScope, recordId})) {
        throw failure('SCOPE_MISMATCH', '答案组的表单、页面或报名归属不匹配', true);
      }
      if (!Array.isArray(group.fields)) throw failure('RESPONSE_INVALID', '报名字段答案不是数组', true);
      const answerId = group.id == null ? null : positiveId(group.id, '答案组 ID');
      for (const field of group.fields) {
        if (!scoped(field, pageScope) || (field.recordId != null && id(field.recordId) !== recordId) ||
            (field.answerId != null && id(field.answerId) !== answerId)) {
          throw failure('SCOPE_MISMATCH', '报名字段的页面、报名或答案组归属不匹配', true);
        }
        if (template && (field.recordId != null || [field.answer, field.answerItems, field.subFormAnswers]
          .some(value => value != null && value !== '' && !(Array.isArray(value) && value.length === 0)))) {
          throw failure('SCOPE_MISMATCH', '专家表单模板含有未绑定的记录或答案', true);
        }
        entries.push({pageId: pageScope.pageId, answerId, fieldId: positiveId(field.id, '报名字段 ID'), field});
      }
    }
  }
  return entries;
}

async function readState(client, {activityId, registrationId, registrationStatus}) {
  const config = await readRegistrationConfig(client, activityId);
  const {formId, id: signUpId} = config;
  if (!formId || formId === '0') throw failure('SCOPE_MISMATCH', '活动未返回可核对的报名表单 ID', true);
  const scope = {activityId, registrationStatus};
  const row = requireRegistration(await findRegistrations(client, scope, [registrationId]), registrationId);
  if (!scoped(row, {suId: signUpId})) throw failure('SCOPE_MISMATCH', '报名行与活动报名配置不匹配', true);
  const formScope = {shId: client.identity.shId, formId};
  const pages = await client.request(form, {...formScope, recordId: registrationId});
  const entries = fieldsIn(pages, formScope, registrationId);
  return {formId, signUpId, pages, entries, row};
}

function selectText(state, {fieldId, answerId, registrationId}) {
  const targets = state.entries.filter(row => row.fieldId === fieldId && row.answerId === answerId);
  if (targets.length !== 1) throw failure('SCOPE_MISMATCH', '指定报名答案组内找不到唯一字段', true);
  const target = targets[0];
  if (!scoped(target.field, {recordId: registrationId, answerId})) {
    throw failure('SCOPE_MISMATCH', '字段缺少可核对的报名行或答案组 ID', true);
  }
  const {paramType, answerItems} = target.field;
  if (paramType !== 'input' || !Array.isArray(answerItems) || answerItems.length > 1 ||
      answerItems.some(item => !item || typeof item.answer !== 'string' || Object.keys(item).length !== 1)) {
    throw failure('RESPONSE_INVALID', '目标字段未返回可编码的单值文本答案', true);
  }
  return {target, text: answerItems[0]?.answer ?? ''};
}

const unchangedRegistrationFields = ['registrationStatus', 'suId', 'userId', 'memberId', 'companyId',
  'checkStatus', 'checkTime', 'adminNote', 'reminder', 'agendaIds', 'tagIds'];

function preservedHash(state, target) {
  const otherAnswers = state.entries.filter(entry => entry !== target).map(({pageId, answerId, fieldId, field}) => hash({
    pageId, answerId, fieldId, answerItems: field.answerItems ?? null,
    answer: field.answer ?? null, subFormAnswers: field.subFormAnswers ?? null
  })).sort();
  const row = Object.fromEntries(unchangedRegistrationFields.map(field => [field, state.row[field] ?? null]));
  const targetField = {pageId: target.pageId, fieldProperty: target.field.fieldProperty ?? null, paramType: target.field.paramType};
  return hash({formId: state.formId, signUpId: state.signUpId, row, otherAnswers, targetField});
}

async function inspect(input, outFile, {inputSha256, ...deps} = {}) {
  if (!inspectInput(input)) throw failure('INVALID_INPUT', '活动报名答案查询输入不符合约定', false);
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const scope = {registrationStatus: 1, ...input.args};
  const {activityId, registrationId} = scope;
  const state = await readState(client, scope);
  const summary = {activityId, registrationId, formId: state.formId, signUpId: state.signUpId,
    pageCount: state.pages.length, fieldCount: state.entries.length};
  return inspectionReport(out, inspectCapability, client, inputSha256, summary, state.pages);
}

function inspectionReport(out, capabilityId, client, inputSha256, summary, pages) {
  writeNew(out, {schemaVersion: 1, capabilityId, status: 'complete', identity: client.identity,
    inputSha256, summary, result: redact(pages, client.session)});
  return {status: 'complete', out, ...summary};
}

async function inspectExpert(input, outFile, {inputSha256, ...deps} = {}) {
  if (!expertInspectInput(input)) throw failure('INVALID_INPUT', '参会专家提交表单输入不符合约定', false);
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const {activityId, expertRecordId} = input.args;
  const {signUpId, expertFormId, row} = await findExpert(client, input.args);
  if (!expertFormId) throw failure('SCOPE_MISMATCH', '活动未返回可核对的专家提交表单 ID', true);
  const formScope = {shId: client.identity.shId, formId: expertFormId};
  const pages = await client.request(form, {...formScope, recordId: expertRecordId});
  const entries = fieldsIn(pages, formScope, expertRecordId, {allowTemplateGroups: true});
  const answerGroupCount = pages.flatMap(page => page.pageFieldAnswers).filter(group => group.id != null).length;
  const summary = {activityId, expertRecordId, expertFormId, signUpId, submitted: row.signStatus === true || row.signStatus === 1,
    pageCount: pages.length, fieldCount: entries.length, answerGroupCount};
  return inspectionReport(out, expertInspectCapability, client, inputSha256, summary, pages);
}

async function observe(client, plan) {
  const state = await readState(client, plan);
  const {target, text} = selectText(state, plan);
  const textMatched = text === plan.text;
  const preservedMatched = preservedHash(state, target) === plan.preservedSha256;
  return {verified: textMatched && preservedMatched, after: {text, textMatched, preservedMatched}};
}

async function run(input, outFile, {submit = false, inputSha256, ...deps} = {}) {
  if (!updateInput(input)) throw failure('INVALID_INPUT', '活动报名文本答案输入不符合约定', false);
  const {activityId, registrationId, registrationStatus = 1, fieldId, answerId, expectedText, text} = input.args;
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const release = submit ? lockRegistrations(client.identity, [registrationId], deps) : () => {};
  try {
    const scope = {activityId, registrationId, registrationStatus};
    const state = await readState(client, scope);
    const {target, text: beforeText} = selectText(state, {...scope, fieldId, answerId});
    if (beforeText !== expectedText) throw failure('READBACK_MISMATCH', '字段当前文本与预期原值不符', false);
    if (beforeText === text) throw failure('INVALID_INPUT', '目标文本已是当前值', false);
    const plan = {...scope, fieldId, answerId, formId: state.formId, signUpId: state.signUpId,
      beforeText, text, preservedSha256: preservedHash(state, target)};
    const report = receipt(updateCapability, client.identity, plan, inputSha256);
    return await commit(out, report, submit,
      () => client.request(update, {shId: client.identity.shId, fieldId, recordId: registrationId, answerId,
        answers: text.length ? [{answer: text}] : []}),
      () => observe(client, plan));
  } finally { release(); }
}

async function verify(reportFile, deps) {
  const {identity, plan} = loadReceipt(reportFile, updateCapability);
  const client = openAdmin({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId}}, deps);
  const {verified, after: {textMatched, preservedMatched}} = await observe(client, plan);
  return {activityId: plan.activityId, registrationId: plan.registrationId, formId: plan.formId, answerId: plan.answerId,
    fieldId: plan.fieldId, textMatched, preservedMatched, verified};
}

module.exports = {inspect, inspectExpert, run, verify};

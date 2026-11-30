// Native isolated handler: questionnaire.{answers.list,answers.stats,field.save} via ServiceBroker (zero credentials/CLI).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const DIGITS = /^(0|[1-9][0-9]{0,19})$/;
const fail = m => { throw new Error(m); };

function normId(value, label = 'ID') {
  if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value).toString();
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value).toString();
  fail(label + ' 缺失或精度不安全');
}

function checkId(value, name) {
  if (typeof value !== 'string' || !DIGITS.test(value)) fail(name + ' 必须为有效数字字符串');
  return value;
}

function canonicalJson(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonicalJson(v[k])).join(',') + '}';
}
const canonicalHash = v => crypto.createHash('sha256').update(canonicalJson(v)).digest('hex');

function findGrant(context, iface) {
  const grant = Array.isArray(context?.services) ? context.services.find(s => s.interface === iface) : undefined;
  if (!grant || typeof context?.service !== 'function') fail('缺少受控平台服务授权：' + iface);
  return grant.serviceHandle;
}
async function callRead(context, iface, payload) {
  const reply = await context.service(findGrant(context, iface), payload);
  return reply && typeof reply === 'object' && 'output' in reply ? reply.output : reply;
}
async function callWrite(context, payload, effectId) {
  const reply = await context.service(findGrant(context, 'xhy.admin.write/v1'), payload, effectId);
  return {
    output: reply && typeof reply === 'object' && 'output' in reply ? reply.output : reply,
    receipt: reply && typeof reply === 'object' && 'receipt' in reply ? reply.receipt : null,
  };
}
async function persistReport(filename, report, context) {
  const reportFile = path.join(process.cwd(), filename);
  const bytes = Buffer.from(JSON.stringify(report, null, 2) + '\n', 'utf8');
  const fd = fs.openSync(reportFile, 'wx', 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  const reportSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  if (typeof context?.artifact === 'function') {
    await context.artifact({ path: filename, sha256: reportSha256, bytes: bytes.length, mediaType: 'application/json' });
  }
  return { reportFile, reportSha256 };
}

const SETTINGS = [
  'refId', 'checkUnique', 'modifyAudit', 'expertShow', 'canExport', 'formParamLimit',
  'sampleFileUrl', 'fieldProperty', 'tipMsg', 'fullTips', 'width', 'scoreLimit', 'scoreCalcType',
  'originFieldName', 'regEx', 'required', 'defaultValue', 'counterEnable', 'editable', 'onShow',
  'sortOrder', 'bzType', 'fieldName', 'paramType', 'option',
];

function pageFields(pages, identity, formId, pageId) {
  if (!Array.isArray(pages)) fail('问卷页面响应无效');
  const matches = pages.filter(p => normId(p.id, 'pageId') === pageId);
  if (matches.length !== 1) fail('目标页面缺失或重复');
  const page = matches[0];
  if (normId(page.shId) !== identity.shId || normId(page.formId) !== formId || !Array.isArray(page.pageFieldAnswers)) {
    fail('页面与目标协会、表单不匹配');
  }
  const fields = new Map();
  for (const group of page.pageFieldAnswers) {
    if (!Array.isArray(group.fields)) fail('题目列表响应无效');
    for (const field of group.fields) {
      const key = normId(field.id, 'fieldId');
      if (normId(field.shId) !== identity.shId || normId(field.formId) !== formId ||
          normId(field.pageId) !== pageId || fields.has(key)) fail('题目归属不符或 ID 重复');
      fields.set(key, field);
    }
  }
  return fields;
}

function pickSettings(field) {
  return Object.fromEntries(SETTINGS.filter(k => Object.hasOwn(field, k)).map(k => [k, field[k]]));
}

function patchOptions(current, changes) {
  const options = current.map(o => ({ ...o }));
  const touched = new Set();
  for (const change of changes) {
    if (!Object.hasOwn(change, 'id')) { options.push({ t: change.t }); continue; }
    const found = options.filter(o => o.id != null && normId(o.id) === change.id);
    if (found.length !== 1 || touched.has(change.id)) fail('单选项 ID 缺失、重复或不属于目标题目');
    touched.add(change.id);
    found[0].t = change.t;
  }
  return options;
}

function otherFieldsHash(fields, skip) {
  const other = [...fields].filter(([key]) => key !== skip)
    .map(([key, field]) => [key, pickSettings(field)]).sort(([a], [b]) => a.localeCompare(b));
  return canonicalHash(other);
}

function prepareField(args, identity, formId, fields) {
  const scope = { shId: identity.shId, formId, pageId: args.pageId, subjectType: 7 };
  let payload;
  if (args.mode === 'create') {
    const orders = Array.from(fields.values(), f => f.sortOrder);
    if (!orders.every(n => Number.isSafeInteger(n) && n >= 0)) fail('无法确定现有题目顺序');
    const sortOrder = orders.reduce((max, n) => Math.max(max, n), 0) + 1;
    payload = {
      ...scope, paramType: args.paramType, refId: '-1', required: false, canExport: true,
      onShow: 1, editable: true, sortOrder, formParamLimit: {}, option: [],
    };
  } else {
    const current = fields.get(args.fieldId);
    if (!current || !['input', 'radio'].includes(current.paramType)) fail('目标题目缺失或题型未适配');
    payload = { ...pickSettings(current), ...scope, id: args.fieldId };
  }
  for (const key of ['fieldName', 'tipMsg', 'required']) {
    if (Object.hasOwn(args, key)) payload[key] = args[key];
  }
  if (Object.hasOwn(args, 'limits')) {
    if (payload.paramType !== 'input') fail('长度设置仅适用于输入框');
    payload.formParamLimit = { ...payload.formParamLimit, ...args.limits };
  }
  if (Object.hasOwn(args, 'options')) {
    if (payload.paramType !== 'radio') fail('选项仅适用于单选题');
    if (!Array.isArray(payload.option)) fail('无法读取单选题原选项');
    payload.option = patchOptions(payload.option, args.options);
  }
  return { payload, beforeIds: [...fields.keys()], otherFieldsHash: otherFieldsHash(fields, args.fieldId) };
}

function configuredValueMatches(key, expected, actual) {
  if (key === 'option') {
    if (expected == null || expected.length === 0) return actual == null || (Array.isArray(actual) && actual.length === 0);
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
    return expected.every((option, i) => {
      const received = actual[i];
      if (!received || received.id == null) return false;
      return Object.entries(option).every(([k, v]) => k === 'id' ? normId(received.id) === normId(v) : isDeepStrictEqual(received[k], v));
    }) && new Set(actual.map(o => normId(o.id))).size === actual.length;
  }
  if (key === 'refId') return String(actual) === String(expected);
  if (key === 'formParamLimit') {
    return Object.entries(expected ?? {}).every(([k, v]) => {
      const value = actual?.[k];
      return ['minLimitLength', 'maxLimitLength'].includes(k) ? value != null && String(v) === String(value) : isDeepStrictEqual(value, v);
    });
  }
  return isDeepStrictEqual(actual, expected);
}

function verifyField(plan, fields, returnedId) {
  const { payload, beforeIds } = plan;
  let key = payload.id;
  if (key === undefined) {
    const existing = new Set(beforeIds);
    const added = [...fields.keys()].filter(k => !existing.has(k));
    if (added.length !== 1) fail('不能唯一确认本次新增的题目');
    key = added[0];
  }
  if (returnedId != null && returnedId !== key) fail('写响应与回查字段 ID 不一致');
  const field = fields.get(key);
  if (!field || otherFieldsHash(fields, key) !== plan.otherFieldsHash) fail('目标题目缺失或其他题目配置发生变化');
  for (const name of SETTINGS.filter(k => Object.hasOwn(payload, k))) {
    if (!configuredValueMatches(name, payload[name], field[name])) fail('题目回查不符：' + name);
  }
  return key;
}

async function resolveIdentityAndForm(context, input) {
  const shId = checkId(input?.target?.shId, 'target.shId');
  const branchId = input?.target?.branchId === undefined ? '0' : checkId(input.target.branchId, 'target.branchId');
  const adminId = checkId(input?.identity?.adminId, 'identity.adminId');
  const args = input?.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) fail('输入缺少 args');
  const questionnaireId = checkId(args.questionnaireId, 'args.questionnaireId');

  const who = await callRead(context, 'xhy.identity/v1', {});
  if (String(who.shId) !== shId || String(who.branchId ?? '0') !== branchId || String(who.adminId) !== adminId) {
    fail('冻结服务身份与输入目标/身份不一致');
  }

  const detailRes = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/questionnaire/questionnaireDetail',
    params: { shId, id: questionnaireId },
  });
  const detail = detailRes?.data;
  if (!detail || normId(detail.id) !== questionnaireId || normId(detail.shId) !== shId || ![0, '0'].includes(detail.type)) {
    fail('问卷 ID、协会或业务类型不匹配');
  }
  const formId = normId(detail.formId, '问卷 formId');
  if (args.formId !== undefined && args.formId !== formId) fail('问卷当前 formId 与输入不匹配');
  return { identity: { shId, branchId, adminId }, questionnaireId, formId, args };
}

export async function answers(input, _config, context = {}) {
  const { identity, questionnaireId, formId, args } = await resolveIdentityAndForm(context, input);
  const page = args.page ?? 1, size = args.size ?? 20;
  const params = { shId: identity.shId, questionnaireId, page, size };
  for (const k of ['searchVal', 'startTime', 'endTime']) if (Object.hasOwn(args, k)) params[k] = args[k];

  const res = await callRead(context, 'xhy.admin.read/v1', {
    method: 'json',
    path: '/questionnaire/getUserListByQuestionnaireId',
    params,
  });
  const data = res?.data;
  if (!data || !Array.isArray(data.list) || !/^\d+$/.test(String(data.count)) ||
      !Number.isSafeInteger(Number(data.count)) || (data.notCommitList != null && !Array.isArray(data.notCommitList))) {
    fail('答卷分页响应无效');
  }
  for (const row of data.list) {
    if (!row || typeof row !== 'object' || Array.isArray(row) ||
        (row.questionnaireId != null && normId(row.questionnaireId) !== questionnaireId) ||
        (row.shId != null && normId(row.shId) !== identity.shId)) {
      fail('答卷归属或记录结构不匹配');
    }
  }
  const count = Number(data.count), rowCount = data.list.length;
  const report = {
    schemaVersion: 1,
    capabilityId: 'questionnaire.answers.list',
    status: 'complete',
    identity,
    questionnaireId,
    formId,
    result: data,
    summary: { page, size, count, rowCount },
  };
  const { reportFile, reportSha256 } = await persistReport('questionnaire-answers-report.json', report, context);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'questionnaire.answers.list',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity,
    data: { questionnaireId, formId, page, size, count, rowCount, reportFile, reportSha256 },
  };
}

export async function stats(input, _config, context = {}) {
  const { identity, questionnaireId, formId } = await resolveIdentityAndForm(context, input);
  const res = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/form/answerStat',
    params: { shId: identity.shId, formId, subjectType: 7 },
  });
  const result = res?.data;
  if (!Array.isArray(result) || result.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
    fail('问卷统计响应无效');
  }
  const questionCount = result.length;
  const report = {
    schemaVersion: 1,
    capabilityId: 'questionnaire.answers.stats',
    status: 'complete',
    identity,
    questionnaireId,
    formId,
    result,
    summary: { questionCount },
  };
  const { reportFile, reportSha256 } = await persistReport('questionnaire-stats-report.json', report, context);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'questionnaire.answers.stats',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity,
    data: { questionnaireId, formId, questionCount, reportFile, reportSha256 },
  };
}

export async function save(input, _config, context = {}) {
  const { identity, questionnaireId, formId, args } = await resolveIdentityAndForm(context, input);
  const pageId = checkId(args.pageId, 'args.pageId');

  const beforePages = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/form/pageWithAnswer',
    params: { shId: identity.shId, formId, recordId: '' },
  });
  const fieldsBefore = pageFields(beforePages?.data, identity, formId, pageId);
  const plan = prepareField(args, identity, formId, fieldsBefore);
  const planHash = canonicalHash(plan);

  const written = await callWrite(context, {
    method: 'json',
    path: '/form/save',
    params: plan.payload,
  }, `questionnaire-form-save-${args.mode}-${planHash.slice(0, 12)}`);
  const rawReturned = written.output?.data;
  const returnedVal = rawReturned && typeof rawReturned === 'object' ? rawReturned.id : rawReturned;
  const returnedId = returnedVal != null && returnedVal !== '' ? normId(returnedVal, '返回字段 ID') : undefined;
  await context.progress?.(1, 2);

  const afterPages = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/form/pageWithAnswer',
    params: { shId: identity.shId, formId, recordId: '' },
  });
  const fieldsAfter = pageFields(afterPages?.data, identity, formId, pageId);
  const fieldId = verifyField(plan, fieldsAfter, returnedId);
  const mode = plan.payload.id === undefined ? 'create' : 'edit';

  const report = {
    schemaVersion: 1,
    capabilityId: 'questionnaire.field.save',
    status: 'verified',
    identity,
    questionnaireId,
    formId,
    plan,
    planHash,
    ...(returnedId ? { returnedId } : {}),
    receipt: written.receipt,
    summary: { pageId, fieldId, mode },
  };
  const { reportFile, reportSha256 } = await persistReport('questionnaire-field-save-report.json', report, context);
  await context.progress?.(2, 2);

  return {
    schemaVersion: 1,
    capabilityId: 'questionnaire.field.save',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    data: { questionnaireId, formId, fieldId, pageId, mode, reportFile, reportSha256 },
  };
}

'use strict';
const {isDeepStrictEqual} = require('node:util');
const {id, hash} = require('../../core/values.cjs');

// Writable form settings carried forward from pageWithAnswer on edit.
// Answers, derived display titles and server timestamps are never sent to form/save.
const settings = [
  'refId', 'checkUnique', 'modifyAudit', 'expertShow', 'canExport', 'formParamLimit',
  'sampleFileUrl', 'fieldProperty', 'tipMsg', 'fullTips', 'width', 'scoreLimit', 'scoreCalcType',
  'originFieldName', 'regEx', 'required', 'defaultValue', 'counterEnable', 'editable', 'onShow',
  'sortOrder', 'bzType', 'fieldName', 'paramType', 'option'
];

function pageFields(pages, identity, formId, pageId) {
  if (!Array.isArray(pages)) throw Error('问卷页面响应无效');
  const matches = pages.filter(p => id(p.id, 'pageId') === pageId);
  if (matches.length !== 1) throw Error('目标页面缺失或重复');
  const page = matches[0];
  if (id(page.shId) !== identity.shId || id(page.formId) !== formId || !Array.isArray(page.pageFieldAnswers)) {
    throw Error('页面与目标协会、表单不匹配');
  }
  const fields = new Map();
  for (const group of page.pageFieldAnswers) {
    if (!Array.isArray(group.fields)) throw Error('题目列表响应无效');
    for (const field of group.fields) {
      const key = id(field.id, 'fieldId');
      if (id(field.shId) !== identity.shId || id(field.formId) !== formId ||
          id(field.pageId) !== pageId || fields.has(key)) throw Error('题目归属不符或 ID 重复');
      fields.set(key, field);
    }
  }
  return fields;
}

function pickSettings(field) {
  return Object.fromEntries(settings.filter(k => Object.hasOwn(field, k)).map(k => [k, field[k]]));
}

function patchOptions(current, changes) {
  const options = current.map(o => ({...o}));
  const touched = new Set();
  for (const change of changes) {
    if (!Object.hasOwn(change, 'id')) {
      options.push({t: change.t});
      continue;
    }
    const found = options.filter(o => o.id != null && id(o.id) === change.id);
    if (found.length !== 1 || touched.has(change.id)) throw Error('单选项 ID 缺失、重复或不属于目标题目');
    touched.add(change.id);
    found[0].t = change.t;
  }
  return options;
}

function prepareField(args, identity, formId, fields) {
  const scope = {shId: identity.shId, formId, pageId: args.pageId, subjectType: 7};
  let payload;
  if (args.mode === 'create') {
    const orders = Array.from(fields.values(), f => f.sortOrder);
    if (!orders.every(n => Number.isSafeInteger(n) && n >= 0)) throw Error('无法确定现有题目顺序');
    const sortOrder = orders.reduce((max, n) => Math.max(max, n), 0) + 1;
    payload = {...scope, paramType: args.paramType, refId: '-1', required: false, canExport: true,
      onShow: 1, editable: true, sortOrder, formParamLimit: {}, option: []};
  } else {
    const current = fields.get(args.fieldId);
    if (!current || !['input', 'radio'].includes(current.paramType)) throw Error('目标题目缺失或题型未适配');
    payload = {...pickSettings(current), ...scope, id: args.fieldId};
  }
  for (const key of ['fieldName', 'tipMsg', 'required']) {
    if (Object.hasOwn(args, key)) payload[key] = args[key];
  }
  if (Object.hasOwn(args, 'limits')) {
    if (payload.paramType !== 'input') throw Error('长度设置仅适用于输入框');
    payload.formParamLimit = {...payload.formParamLimit, ...args.limits};
  }
  if (Object.hasOwn(args, 'options')) {
    if (payload.paramType !== 'radio') throw Error('选项仅适用于单选题');
    if (!Array.isArray(payload.option)) throw Error('无法读取单选题原选项');
    payload.option = patchOptions(payload.option, args.options);
  }
  return {payload, beforeIds: [...fields.keys()], otherFieldsHash: otherFields(fields, args.fieldId)};
}

function otherFields(fields, skip) {
  const other = [...fields].filter(([key]) => key !== skip)
    .map(([key, field]) => [key, pickSettings(field)]).sort(([a], [b]) => a.localeCompare(b));
  return hash(other);
}

function configuredValueMatches(key, expected, actual) {
  if (key === 'option') {
    if (expected == null || expected.length === 0) return actual == null || (Array.isArray(actual) && actual.length === 0);
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
    return expected.every((option, i) => {
      const received = actual[i];
      if (!received || received.id == null) return false;
      return Object.entries(option).every(([k, v]) => k === 'id' ? id(received.id) === id(v) : isDeepStrictEqual(received[k], v));
    }) && new Set(actual.map(o => id(o.id))).size === actual.length;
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
  const {payload, beforeIds} = plan;
  let key = payload.id;
  if (key === undefined) {
    const existing = new Set(beforeIds);
    const added = [...fields.keys()].filter(k => !existing.has(k));
    if (added.length !== 1) throw Error('不能唯一确认本次新增的题目');
    key = added[0];
  }
  if (returnedId != null && returnedId !== key) throw Error('写响应与回查字段 ID 不一致');
  const field = fields.get(key);
  if (!field || otherFields(fields, key) !== plan.otherFieldsHash) throw Error('目标题目缺失或其他题目配置发生变化');
  for (const name of settings.filter(k => Object.hasOwn(payload, k))) {
    if (!configuredValueMatches(name, payload[name], field[name])) throw Error('题目回查不符：' + name);
  }
  return key;
}

module.exports = {pageFields, prepareField, verifyField};

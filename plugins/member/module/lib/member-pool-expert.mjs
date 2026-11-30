// Native super field-pool (3 ops) and expert-form (4 ops) operations = 7 ops.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  POSITIVE_ID,
  adminReadData,
  adminUploadCos,
  adminWrite,
  commitJsonReport,
  envelope,
  equal,
  fail,
  idOut,
  parseJson,
  parseMemberSelector,
  record,
  resolveAssociationIdentity,
  sha256,
  superRead,
  superWrite,
} from './member-client.mjs';
import { patchDocxTemplate } from './expert-docx.mjs';

const POOLS = new Set(['userPool', 'memberPool', 'companyPool']);
const EXPERT_TYPES = new Set([
  'input', 'inputNum', 'textarea', 'radio', 'select', 'selectMore', 'selectMoreTile',
  'date', 'region', 'address', 'imgUpload', 'multiUpload', 'fileUpload', 'multiFileUpload',
  'fullInput', 'handSign', 'delimiter', 'subForm',
]);

function collectFields(value, out = []) {
  if (Array.isArray(value)) for (const v of value) collectFields(v, out);
  else if (value && typeof value === 'object') {
    if (typeof value.fieldName === 'string') out.push(value);
    for (const v of Object.values(value)) if (v && typeof v === 'object') collectFields(v, out);
  }
  return out;
}

// ── Super Field Pool (3 ops: pool.read, pool.create, pool.delete) ────────────

async function validatePoolTarget(context, shId, formId, pool) {
  const res = await superRead(context, { apiGroup: 'admin', method: 'get', path: '/chamberConfig/formConfig', params: { shId } });
  const c = res.data;
  if (!record(c) || String(c.id) !== shId || (c.shId !== undefined && String(c.shId) !== shId)) {
    fail('目标协会配置身份不匹配，停止', 'SCOPE_MISMATCH');
  }
  if (String(c[pool]) !== formId) fail('表单不属于目标协会指定字段池，停止', 'SCOPE_MISMATCH');
}

async function readPoolFields(context, shId, formId) {
  const res = await superRead(context, {
    apiGroup: 'admin',
    method: 'get',
    path: '/form/pageWithAnswer',
    params: { shId, formId, recordId: '' },
  });
  const rows = collectFields(res.data);
  if (!rows.length) fail('未解析出字段，停止；若刚执行删除，请人工核验，勿重试', 'RESPONSE_INVALID');
  for (const f of rows) {
    if (f.formId === undefined || String(f.formId) !== formId || (f.shId !== undefined && String(f.shId) !== shId)) {
      fail('字段返回的协会或表单归属不匹配，停止', 'SCOPE_MISMATCH');
    }
  }
  const ids = rows.map(f => String(f.id));
  if (ids.some(x => !/^\d+$/.test(x)) || new Set(ids).size !== ids.length) fail('字段标识缺失或重复，停止', 'RESPONSE_INVALID');
  return rows;
}

function parsePoolInput(input, mode) {
  const shId = String(input?.target?.shId ?? '');
  const a = input?.args ?? {};
  const formId = String(a.formId ?? '');
  const pool = String(a.pool ?? '');
  if (!POSITIVE_ID.test(shId) || !POSITIVE_ID.test(formId) || !POOLS.has(pool)) fail('shId/formId/pool 参数无效');
  const fieldName = typeof a.fieldName === 'string' ? a.fieldName.trim() : '';
  if ((mode === 'create' || mode === 'delete') && !fieldName) fail('缺少 args.fieldName');
  const fieldId = String(a.fieldId ?? '');
  if (mode === 'delete' && !POSITIVE_ID.test(fieldId)) fail('删除缺少有效 args.fieldId');
  return { shId, formId, pool, fieldName, fieldId };
}

export async function poolRead(input, _config, context = {}) {
  const { shId, formId, pool } = parsePoolInput(input, 'read');
  await validatePoolTarget(context, shId, formId, pool);
  const fields = await readPoolFields(context, shId, formId);
  const payload = { shId, formId, pool, fields };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-pool-read-report.json', { shId, formId, pool, mode: 'read', outputs: [payload] });
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.pool.read',
    effect: 'read',
    identity: { shId, credential: 'super' },
    data: { formId, pool, fieldCount: fields.length, fields, reportFile, reportSha256 },
  });
}

export async function poolCreate(input, _config, context = {}) {
  const { shId, formId, pool, fieldName } = parsePoolInput(input, 'create');
  await validatePoolTarget(context, shId, formId, pool);
  const rows = await readPoolFields(context, shId, formId);
  if (rows.some(f => f.fieldName === fieldName)) fail('已存在同名字段，停止创建');
  const orders = rows.map(f => Number(f.sortOrder));
  if (!orders.every(Number.isFinite)) fail('字段排序无效');
  const payload = {
    pageNum: '0', fieldName, option: [], paramType: 'input', required: true, canExport: true,
    onShow: 1, shId, subjectType: 1, tipMsg: '', counterEnable: false, fullTips: '', regEx: '',
    sampleFileUrl: '', fieldProperty: '', bzType: '', defaultValue: '', refId: '', formId, pageId: '0',
    formParamLimit: {}, sortOrder: Math.max(...orders) + 1,
  };
  await validatePoolTarget(context, shId, formId, pool);
  const fresh = await readPoolFields(context, shId, formId);
  if (!equal(fresh, rows)) fail('字段配置已发生变化，停止写入', 'PRECONDITION_CHANGED');

  await superWrite(context, { apiGroup: 'admin', method: 'json', path: '/form/save', params: payload }, 'member-pool-create');
  const after = await readPoolFields(context, shId, formId);
  const found = after.filter(f => f.fieldName === fieldName);
  if (found.length !== 1 || found[0].paramType !== payload.paramType || Boolean(found[0].required) !== payload.required) {
    fail('创建后回查不符合预期，勿重试', 'READBACK_MISMATCH');
  }
  const result = { verified: true, shId, formId, mode: 'create', fieldId: String(found[0].id), fieldName };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-pool-create-report.json', {
    shId, formId, pool, mode: 'create', outputs: [{ preview: true, payload }, result],
  });
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.pool.create',
    effect: 'write',
    identity: { shId, credential: 'super' },
    data: { formId, pool, result, reportFile, reportSha256 },
  });
}

export async function poolDelete(input, _config, context = {}) {
  const { shId, formId, pool, fieldName, fieldId } = parsePoolInput(input, 'delete');
  await validatePoolTarget(context, shId, formId, pool);
  const rows = await readPoolFields(context, shId, formId);
  const matches = rows.filter(f => String(f.id) === fieldId);
  if (matches.length !== 1 || matches[0].fieldName !== fieldName) fail('删除字段 ID、名称或归属不匹配，停止', 'SCOPE_MISMATCH');
  await validatePoolTarget(context, shId, formId, pool);
  const fresh = await readPoolFields(context, shId, formId);
  if (!equal(fresh, rows)) fail('字段配置已发生变化，停止写入', 'PRECONDITION_CHANGED');

  await superWrite(context, { apiGroup: 'admin', method: 'get', path: '/form/delete', params: { shId, id: fieldId } }, 'member-pool-delete');
  const after = await readPoolFields(context, shId, formId);
  if (after.some(f => String(f.id) === fieldId)) fail('删除后目标仍存在，请核验，勿重试', 'READBACK_MISMATCH');
  const expectedIds = rows.filter(f => String(f.id) !== fieldId).map(f => String(f.id)).sort();
  const actualIds = after.map(f => String(f.id)).sort();
  if (!equal(actualIds, expectedIds)) fail('其他字段标识发生变化，请核验', 'READBACK_MISMATCH');

  const result = { verified: true, shId, formId, mode: 'delete', fieldId, fieldName };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-pool-delete-report.json', {
    shId, formId, pool, mode: 'delete', outputs: [{ preview: true, fieldId, fieldName }, result],
  });
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.pool.delete',
    effect: 'write',
    identity: { shId, credential: 'super' },
    data: { formId, pool, result, reportFile, reportSha256 },
  });
}

// ── Expert Form (4 ops: expert.inspect, expert.check, expert.apply, expert.verify) ──

const optionOk = o => (typeof o === 'string' && !!o.trim()) || (record(o) && typeof o.t === 'string' && !!o.t.trim() && (o.i === undefined || o.i === 0 || o.i === 1));
const optionList = list => list.map(o => (typeof o === 'string' ? { t: o } : { ...o }));

function unique(items, predicate, label) {
  const matches = items.filter(predicate);
  if (matches.length > 1) fail(label + ' 不唯一');
  return matches[0];
}

function sourceDefinition(source) {
  if (!source) return null;
  const ks = ['id', 'fieldName', 'paramType', 'fieldProperty', 'required', 'option', 'formParamLimit', 'tipMsg', 'fullTips', 'regEx'];
  return structuredClone(Object.fromEntries(ks.filter(k => source[k] !== undefined).map(k => [k, source[k]])));
}

function fieldBody(def, order, source, opts = {}) {
  const base = source || {};
  const opt = def.options ? optionList(def.options) : (base.option || []).map(x => ({ ...x }));
  return {
    shId: opts.shId,
    formId: opts.formId,
    pageId: opts.pageId,
    pageNum: opts.pageId,
    subjectType: opts.subjectType ?? 28,
    fieldName: def.label,
    paramType: def.type,
    fieldProperty: def.fieldProperty ?? base.fieldProperty ?? '',
    refId: source ? String(source.id) : '-1',
    required: def.required ?? (source ? !!source.required : false),
    onShow: 1,
    canExport: def.canExport ?? true,
    editable: def.editable ?? true,
    option: opt,
    tipMsg: def.tip ?? base.tipMsg ?? '',
    fullTips: def.fullTips ?? base.fullTips ?? '',
    regEx: def.regEx ?? base.regEx ?? '',
    defaultValue: '',
    sampleFileUrl: '',
    bzType: '',
    counterEnable: false,
    sortOrder: order,
    formParamLimit: { ...(source?.formParamLimit || {}), ...(def.limits || {}), ...(def.type === 'subForm' ? { multiAble: true, submitLimit: def.repeat } : {}) },
  };
}

function fieldDifferences(def, actual, source) {
  const expected = fieldBody(def, 0, source, {});
  const diffs = [];
  if (actual.paramType !== def.type) diffs.push('paramType');
  if (source && String(actual.refId) !== String(source.id)) diffs.push('refId');
  for (const [key, inp] of [['fieldProperty', 'fieldProperty'], ['required', 'required'], ['tipMsg', 'tip'], ['fullTips', 'fullTips'], ['regEx', 'regEx']]) {
    if (!source && def[inp] === undefined) continue;
    const value = key === 'required' ? actual[key] === true || actual[key] === 1 || actual[key] === '1' : (actual[key] ?? '');
    if (value !== expected[key]) diffs.push(key);
  }
  if (source || def.options !== undefined) {
    const opts = xs => (xs || []).map(x => ({ t: typeof x === 'string' ? x : x.t, i: Number(x.i || 0) }));
    if (!isDeepStrictEqual(opts(actual.option), opts(expected.option))) diffs.push('option');
  }
  for (const [key, value] of Object.entries(expected.formParamLimit)) {
    const observed = actual.formParamLimit?.[key];
    const same = typeof value === 'boolean'
      ? (observed === true || observed === 1 || observed === '1') === value
      : typeof value === 'number'
        ? observed !== undefined && observed !== null && Number(observed) === value
        : isDeepStrictEqual(observed, value);
    if (!same) diffs.push('formParamLimit.' + key);
  }
  return diffs;
}

function findPoolSource(pool, reuse) {
  if (!reuse) return null;
  if (reuse.refId) {
    const found = pool.filter(f => String(f.id) === String(reuse.refId));
    if (found.length !== 1) fail('reuse.refId 在个人字段池中不唯一或不存在：' + reuse.refId);
    return found[0];
  }
  if (reuse.poolName) {
    const found = pool.filter(f => f.fieldName === reuse.poolName);
    if (found.length > 1) fail('字段池同名字段不唯一：' + reuse.poolName);
    return found[0] || null;
  }
  if (reuse.poolProperty) {
    const found = pool.filter(f => f.fieldProperty === reuse.poolProperty);
    if (found.length > 1) fail('字段池属性不唯一：' + reuse.poolProperty);
    return found[0] || null;
  }
  return null;
}

function normalizeExpertPlan(plan, identity) {
  if (!record(plan)) fail('计划必须是对象');
  if (plan.version !== 1) fail('计划 version 必须为 1');
  if (!record(plan.target) || String(plan.target.shId) !== identity.shId) fail('计划 shId 与会话不一致');
  if (!Array.isArray(plan.pages) || !plan.pages.length) fail('计划缺少 pages');
  const pageKeys = new Set();
  const pageNames = new Set();
  const pages = plan.pages.map((p, i) => {
    if (!record(p) || typeof p.key !== 'string' || !/^[a-z][a-z0-9_-]*$/i.test(p.key)) fail(`pages[${i}].key 无效`);
    if (pageKeys.has(p.key)) fail('page.key 重复：' + p.key);
    pageKeys.add(p.key);
    if (typeof p.name !== 'string' || !p.name.trim()) fail('page.name 不能为空');
    const name = p.name.trim();
    if (pageNames.has(name)) fail('page.name 重复：' + name);
    pageNames.add(name);
    return { key: p.key, name };
  });
  if (!Array.isArray(plan.fields) || !plan.fields.length) fail('计划缺少 fields');
  const fieldKeys = new Set();
  const labels = new Set();
  const fields = plan.fields.map((f, i) => {
    if (!record(f) || typeof f.key !== 'string' || !/^[a-z][a-z0-9_-]*$/i.test(f.key)) fail(`fields[${i}].key 无效`);
    if (fieldKeys.has(f.key)) fail('field.key 重复：' + f.key);
    fieldKeys.add(f.key);
    if (!pageKeys.has(f.page)) fail(f.key + ' 的 page 不存在');
    if (typeof f.label !== 'string' || !f.label.trim()) fail(f.key + ' 缺少 label');
    if (!EXPERT_TYPES.has(f.type)) fail(f.key + ' 的 type 不支持：' + f.type);
    if (f.options !== undefined && (!Array.isArray(f.options) || f.options.some(o => !optionOk(o)))) fail(f.key + ' 的 options 无效');
    if (f.type === 'subForm') {
      if (!Number.isSafeInteger(f.repeat) || f.repeat < 0) fail(f.key + ' 的 repeat 必须为非负整数');
      if (!Array.isArray(f.columns) || !f.columns.length) fail(f.key + ' 的子表需要 columns');
      if (f.reuse || f.poolFill) fail(f.key + ' 子表不支持 reuse/poolFill');
    }
    if (labels.has(f.page + '/' + f.label)) fail('同一页面字段名称重复：' + f.label);
    labels.add(f.page + '/' + f.label);
    return f;
  });
  return { version: 1, target: idOut(identity), pages, fields, template: plan.template || null };
}

async function readExpertState(context, identity) {
  const cfg = await adminReadData(context, 'get', '/chamberConfig/formConfig', { shId: identity.shId });
  if (!record(cfg) || String(cfg.id) !== identity.shId || !cfg.expertForm || String(cfg.expertForm) === '0') {
    fail('目标协会没有专家申请表配置');
  }
  const pagesRes = await adminReadData(context, 'get', '/expertApply/getExpertApplyFields', { shId: identity.shId });
  const pages = (Array.isArray(pagesRes) ? pagesRes : []).map(p => ({ id: String(p.id), name: p.pageName, flag: p.flag, fixed: !!p.fixed }));
  const fields = collectFields(await adminReadData(context, 'get', '/form/pageWithAnswer', { shId: identity.shId, formId: String(cfg.expertForm), recordId: '' }));
  const pool = collectFields(await adminReadData(context, 'get', '/form/pageWithAnswer', { shId: identity.shId, formId: String(cfg.userPool), recordId: '' }));
  return { cfg, expertForm: String(cfg.expertForm), userPool: String(cfg.userPool), pages, fields, pool };
}

function planExpertActions(plan, state) {
  const actions = [];
  for (const pg of plan.pages) {
    const page = unique(state.pages, p => p.name === pg.name, '专家申请页 ' + pg.name);
    if (!page) fail('专家申请页不存在：' + pg.name);
    const existing = state.fields.filter(f => String(f.pageId) === page.id);
    let order = Math.max(0, ...existing.map(f => Number(f.sortOrder)).filter(Number.isFinite));
    for (const def of plan.fields.filter(f => f.page === pg.key)) {
      const hit = unique(existing, f => f.fieldName === def.label, '字段 ' + pg.name + '/' + def.label);
      const source = def.reuse ? findPoolSource(state.pool, def.reuse) : null;
      if (hit) {
        if (def.reuse && !source) fail(def.key + ' 已存在但字段池来源不存在');
        const drift = fieldDifferences(def, hit, source);
        if (drift.length) fail(def.key + ' 已存在但配置不一致：' + drift.join(', '));
        actions.push({ kind: 'skip', page: page.id, pageKey: pg.key, def, label: def.label, id: String(hit.id), refForm: String(hit.refForm || '0'), type: def.type });
        continue;
      }
      order += 1;
      if (def.reuse && !source && !def.poolFill) fail(def.key + ' 指定的字段池来源不存在，且未设置 poolFill');
      if (def.reuse && source && source.paramType !== def.type) fail(def.key + ' 引用的池字段类型不同：' + source.paramType);
      actions.push({ kind: 'create', page: page.id, pageKey: pg.key, def, order, source: sourceDefinition(source), poolFill: !source && !!def.poolFill });
    }
  }
  return actions;
}

function loadExpertPlanArg(args) {
  if (record(args?.plan)) return args.plan;
  if (typeof args?.planFile === 'string' && args.planFile.trim()) {
    return parseJson(fs.readFileSync(path.resolve(args.planFile), 'utf8'));
  }
  fail('需要 args.planFile 或 args.plan');
}

export async function expertInspect(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const identity = await resolveAssociationIdentity(context, sel);
  const state = await readExpertState(context, identity);
  let templateUrl = null;
  try {
    const tpl = await adminReadData(context, 'get', '/expertApply/getApplyDocTemplate', { shId: identity.shId });
    if (typeof tpl === 'string') templateUrl = tpl;
  } catch { /* optional unset template */ }
  const report = {
    identity: idOut(identity),
    expertForm: state.expertForm,
    userPool: state.userPool,
    pages: state.pages.map(p => ({
      id: p.id,
      name: p.name,
      flag: p.flag,
      fields: state.fields.filter(f => String(f.pageId) === p.id).map(f => ({
        id: String(f.id), name: f.fieldName, type: f.paramType, refId: String(f.refId),
        refForm: String(f.refForm || '0'), required: !!f.required, sortOrder: f.sortOrder,
      })),
    })),
    pool: state.pool.map(f => ({ id: String(f.id), name: f.fieldName, type: f.paramType, property: f.fieldProperty })),
    template: templateUrl,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'expert-inspect-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.expert.inspect',
    effect: 'read',
    identity: idOut(identity),
    data: { report, reportFile, reportSha256 },
  });
}

export async function expertCheck(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const identity = await resolveAssociationIdentity(context, sel);
  const plan = normalizeExpertPlan(loadExpertPlanArg(input.args), identity);
  const state = await readExpertState(context, identity);
  const actions = planExpertActions(plan, state);
  const report = {
    shId: identity.shId,
    preview: true,
    identity: idOut(identity),
    actions: actions.map(a => ({
      kind: a.kind, page: a.page, label: a.def?.label || a.label, type: a.def?.type || a.type,
      id: a.id, source: a.source, poolFill: !!a.poolFill,
    })),
    template: plan.template ? { source: plan.template.source, placements: plan.template.placements?.length ?? 0 } : null,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'expert-check-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.expert.check',
    effect: 'read',
    identity: idOut(identity),
    data: { report, reportFile, reportSha256 },
  });
}

export async function expertApply(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args ?? {};
  const identity = await resolveAssociationIdentity(context, sel);
  const plan = normalizeExpertPlan(loadExpertPlanArg(a), identity);
  const state = await readExpertState(context, identity);
  const actions = planExpertActions(plan, state);

  // Enforce strict identity separation: association op never escalates to super pool creation.
  const missingPool = actions.filter(x => x.poolFill);
  if (missingPool.length) {
    const names = missingPool.map(x => x.def.reuse?.poolName || x.def.label).join('、');
    fail(`个人字段池缺少字段（${names}）；请先使用超管操作 member.pool.create（formId=${state.userPool}, pool=userPool）创建后再执行 member.expert.apply`, 'IDENTITY_SEPARATION');
  }

  const runDir = a.runDir ? path.resolve(a.runDir) : path.join(process.cwd(), 'expert-apply-run');
  if (fs.existsSync(runDir)) fail('runDir 已存在，请使用新目录：' + runDir);
  fs.mkdirSync(runDir, { recursive: true });

  const planHash = sha256(Buffer.from(JSON.stringify(plan), 'utf8'));
  const report = {
    schemaVersion: 2,
    target: plan.target,
    planHash,
    status: 'running',
    shId: identity.shId,
    expertForm: state.expertForm,
    userPool: state.userPool,
    preview: false,
    actions: actions.map(x => ({ kind: x.kind, key: x.def.key, label: x.def.label, page: x.page, id: x.id, source: x.source, type: x.def.type })),
    created: [],
    skipped: [],
    applyAdded: [],
    template: null,
  };

  if (plan.template && !a.noTemplate) {
    const spec = {
      placements: plan.template.placements.map(p => ({ ...p, mode: p.mode || 'replace', text: p.kind === 'text' ? p.text : '{{1}}' })),
      ...(plan.template.stripBefore ? { stripBefore: plan.template.stripBefore } : {}),
    };
    patchDocxTemplate(plan.template.source, path.join(runDir, 'unused.docx'), spec, { validateOnly: true });
  }

  const createdIds = new Map();
  for (const action of actions) {
    const def = action.def;
    let entry;
    if (action.kind === 'skip') {
      report.skipped.push({ key: def.key, label: def.label, id: action.id, page: action.page });
      entry = { id: action.id, refForm: action.refForm };
    } else {
      const body = fieldBody(def, action.order, action.source, { shId: identity.shId, formId: state.expertForm, pageId: action.page, subjectType: 28 });
      const res = await adminWrite(context, 'json', '/form/save', body);
      const savedId = collectFields(res.data)[0]?.id;
      if (!savedId) fail('字段保存后未返回 ID：' + def.label, 'RESPONSE_INVALID');
      entry = { id: String(savedId), refForm: '0' };
      report.created.push({ kind: 'field', label: def.label, id: entry.id, page: action.page, refId: action.source ? String(action.source.id) : '-1' });
    }
    if (def.type === 'subForm') {
      const curList = collectFields(await adminReadData(context, 'get', '/form/pageWithAnswer', { shId: identity.shId, formId: state.expertForm, recordId: '' }));
      const current = curList.find(f => String(f.id) === entry.id);
      if (!current || !current.refForm || String(current.refForm) === '0') fail('子表未生成 refForm：' + def.label);
      entry.refForm = String(current.refForm);
      const sub = collectFields(await adminReadData(context, 'get', '/form/pageWithAnswer', { shId: identity.shId, formId: entry.refForm, recordId: '' }));
      for (const [i, col] of def.columns.entries()) {
        const existing = unique(sub, f => f.fieldName === col.label, def.label + '/' + col.label);
        if (existing) {
          const drift = fieldDifferences(col, existing, null);
          if (drift.length) fail('子表列已存在但配置不一致：' + col.label + ' ' + drift.join(', '));
          continue;
        }
        const colBody = {
          shId: identity.shId, formId: entry.refForm, pageId: '0', pageNum: '0', subjectType: 28,
          fieldName: col.label, paramType: col.type, fieldProperty: '', refId: '-1',
          required: !!col.required, onShow: 1, canExport: true, editable: true,
          option: optionList(col.options || []), tipMsg: col.tip || '', fullTips: '', regEx: '',
          defaultValue: '', sampleFileUrl: '', bzType: '', counterEnable: false,
          sortOrder: i + 1, formParamLimit: { ...(col.limits || {}) },
        };
        const colRes = await adminWrite(context, 'json', '/form/save', colBody);
        report.created.push({ kind: 'column', label: def.label + '/' + col.label, id: String(collectFields(colRes.data)[0]?.id || '') });
      }
    }
    createdIds.set(def.key, { ...entry, page: action.page });
  }

  for (const pg of plan.pages) {
    const page = state.pages.find(p => p.name === pg.name);
    const wanted = new Set(plan.fields.filter(f => f.page === pg.key).map(f => createdIds.get(f.key).id));
    if (!wanted.size) continue;
    const candidates = (await adminReadData(context, 'get', '/form/chosenAbleApplyFields', { shId: identity.shId, formId: state.expertForm, pageId: page.id })) || [];
    for (const cand of candidates) {
      if (!wanted.has(String(cand.id))) continue;
      await adminWrite(context, 'json', '/form/addApplyField', { ...cand, shId: identity.shId, fieldId: String(cand.id) });
      report.applyAdded.push({ label: cand.fieldName, id: String(cand.id) });
    }
  }

  if (plan.template && !a.noTemplate) {
    const current = collectFields(await adminReadData(context, 'get', '/form/pageWithAnswer', { shId: identity.shId, formId: state.expertForm, recordId: '' }));
    const placements = [];
    for (const p of plan.template.placements) {
      if (p.kind === 'text') {
        placements.push({ table: p.table, row: p.row, col: p.col, mode: p.mode || 'replace', text: p.text, paragraph: p.paragraph });
        continue;
      }
      const selected = createdIds.get(p.field);
      const def = plan.fields.find(f => f.key === p.field);
      const field = unique(current, f => String(f.id) === selected.id && String(f.pageId) === selected.page && f.fieldName === def.label, '模板字段 ' + p.field);
      if (!field) fail('模板标记字段未创建：' + p.field);
      let text;
      if (p.column !== undefined) {
        const cols = collectFields(await adminReadData(context, 'get', '/form/pageWithAnswer', { shId: identity.shId, formId: String(field.refForm), recordId: '' }));
        const col = unique(cols, c => c.fieldName === p.column, '模板子表列 ' + p.column);
        if (!col) fail('模板子表列未创建：' + p.column);
        text = '[' + String(col.id) + ']';
      } else {
        text = (p.media ? '{{@' : '{{') + field.id + '}}';
      }
      placements.push({ table: p.table, row: p.row, col: p.col, mode: p.mode || 'replace', text, paragraph: p.paragraph });
    }
    const outDocx = path.join(runDir, path.basename(plan.template.output || 'expert-template.docx'));
    const patch = patchDocxTemplate(plan.template.source, outDocx, {
      placements,
      ...(plan.template.stripBefore ? { stripBefore: plan.template.stripBefore } : {}),
    });
    const docxSha = sha256(fs.readFileSync(outDocx));
    report.template = { placements: placements.length, docx: outDocx, sha256: docxSha, patch };
    if (!a.noUpload && plan.template.upload !== false) {
      const uploaded = await adminUploadCos(context, {
        filePath: outDocx,
        typeName: plan.template.typeName || 'expertApply',
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        fileName: path.basename(outDocx),
        registerCosInfo: true,
      });
      await adminWrite(context, 'form', '/expertApply/saveApplyDocTemplate', { shId: identity.shId, docTemplate: uploaded.url });
      const check = await adminReadData(context, 'get', '/expertApply/getApplyDocTemplate', { shId: identity.shId });
      if (check !== uploaded.url) fail('模板回查地址不一致', 'READBACK_MISMATCH');
      report.template.upload = { url: uploaded.url, key: uploaded.key, sha256: uploaded.sha256, bytes: uploaded.bytes, registered: uploaded.registered };
    }
  }

  report.status = 'requests-completed';
  fs.writeFileSync(path.join(runDir, 'expert-form-report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'expert-apply-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.expert.apply',
    effect: 'write',
    identity: idOut(identity),
    data: { report, reportFile, reportSha256 },
  });
}

export async function expertVerify(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args ?? {};
  const identity = await resolveAssociationIdentity(context, sel);
  const plan = normalizeExpertPlan(loadExpertPlanArg(a), identity);
  const state = await readExpertState(context, identity);
  const checks = [];
  const check = (label, ok, detail) => checks.push({ label, ok: !!ok, detail });

  for (const pg of plan.pages) {
    const page = unique(state.pages, p => p.name === pg.name, '页面 ' + pg.name);
    check('页面存在 ' + pg.name, !!page, page && { id: page.id, flag: page.flag });
    if (!page) continue;
    const fields = state.fields.filter(f => String(f.pageId) === page.id);
    for (const def of plan.fields.filter(f => f.page === pg.key)) {
      const hit = unique(fields, f => f.fieldName === def.label, '字段 ' + pg.key + '/' + def.label);
      check('字段 ' + pg.key + '/' + def.label, !!hit && hit.paramType === def.type, hit && { id: String(hit.id), type: hit.paramType, refId: String(hit.refId) });
      if (!hit) continue;
      const source = def.reuse ? findPoolSource(state.pool, def.reuse) : null;
      if (def.reuse) check('引用池字段 ' + def.label, !!source && String(hit.refId) === String(source.id), source && String(hit.refId));
      const diffs = fieldDifferences(def, hit, source);
      check('字段配置 ' + pg.key + '/' + def.label, diffs.length === 0, diffs);
      if (def.type === 'subForm' && hit.refForm && String(hit.refForm) !== '0') {
        const cols = collectFields(await adminReadData(context, 'get', '/form/pageWithAnswer', { shId: identity.shId, formId: String(hit.refForm), recordId: '' }));
        for (const c of def.columns) {
          const col = unique(cols, x => x.fieldName === c.label, '子表列 ' + c.label);
          const drift = col ? fieldDifferences(c, col, null) : ['missing'];
          check('子表列 ' + def.label + '/' + c.label, drift.length === 0, drift);
        }
      }
    }
  }
  const apply = (await adminReadData(context, 'get', '/expertApply/getExpertApplyFields', { shId: identity.shId })) || [];
  for (const pg of plan.pages) {
    const page = apply.find(p => p.pageName === pg.name);
    const ids = new Set((page?.pageFieldAnswers || []).flatMap(g => g.fields || []).map(f => String(f.id)));
    for (const def of plan.fields.filter(f => f.page === pg.key)) {
      const field = unique(state.fields, f => String(f.pageId) === String(page?.id) && f.fieldName === def.label, '申请字段 ' + def.label);
      check('申请字段 ' + def.label, !!field && ids.has(String(field.id)));
    }
  }
  if (plan.template) {
    const tpl = await adminReadData(context, 'get', '/expertApply/getApplyDocTemplate', { shId: identity.shId });
    check('专家申请表模板', typeof tpl === 'string' && /^https?:\/\//.test(tpl), typeof tpl === 'string' ? tpl : null);
  }
  if (a.runDir) {
    const rPath = path.join(path.resolve(a.runDir), 'expert-form-report.json');
    let runRep = null;
    try { runRep = parseJson(fs.readFileSync(rPath, 'utf8')); } catch { /* missing */ }
    check('运行报告可读', !!runRep);
    const planHash = crypto.createHash('sha256').update(JSON.stringify(plan)).digest('hex');
    const matches = runRep?.schemaVersion === 2 && runRep.planHash === planHash && String(runRep.target?.shId) === identity.shId;
    check('运行报告归属与计划', matches);
  }
  const report = { shId: identity.shId, checkedAt: new Date().toISOString(), passed: checks.every(c => c.ok), checks };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'expert-verify-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.expert.verify',
    effect: 'read',
    identity: idOut(identity),
    data: { report, reportFile, reportSha256 },
  });
}

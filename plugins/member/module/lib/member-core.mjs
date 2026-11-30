// Native member core operations (13 ops: list, inspect, create, depart, export, import, fees.inspect, fees.import, fields.list, fields.update, regions.list, tags.list, tags.update).
import fs from 'node:fs';
import path from 'node:path';
import {
  DATE_RE,
  DIGITS,
  adminRead,
  adminReadData,
  adminUploadMultipart,
  adminWrite,
  checkId,
  commitJsonReport,
  envelope,
  equal,
  fail,
  id,
  idOut,
  parseMemberSelector,
  record,
  resolveAssociationIdentity,
} from './member-client.mjs';

// ── Dynamic member creation schema helpers (parity with member-schema.cjs) ───

const CREATE_TYPES = { person: 1, company: 2 };
const PAGE_FLAGS = { 24: 'member', 25: 'company', 26: 'user', 27: 'contact' };
const SIMPLE_TYPES = new Set(['input', 'textarea', 'date', 'inputNum']);
const CHOICE_TYPES = new Set(['radio', 'select', 'selectMore', 'selectMoreTile']);
const RESERVED_PROPS = new Set(['__proto__', 'constructor', 'prototype', 'formAnswers', 'memberType', 'showType', 'isLunarCalendar']);

function flagBool(v) {
  return v === true || v === 1 || v === '1' || v === 'true';
}

function strictId(v, label, allowZero = false) {
  if (typeof v === 'number') {
    if (!Number.isSafeInteger(v)) fail(label + ' 精度不安全，必须使用字符串');
    v = String(v);
  }
  if (typeof v !== 'string' || !(allowZero ? /^(0|[1-9]\d*)$/ : /^[1-9]\d*$/).test(v)) {
    fail(label + ' 必须是有效 ID');
  }
  return v;
}

function normalizeCreatePages(pages, shId, formId) {
  if (!Array.isArray(pages) || !pages.length) fail('表单页面为空或格式不符');
  const seen = new Set();
  return pages.map(p => {
    const pageId = strictId(p.id, 'page.id', true);
    if (p.shId !== undefined && strictId(p.shId, 'page.shId') !== shId) fail('页面协会不匹配');
    if (p.formId !== undefined && strictId(p.formId, 'page.formId') !== formId) fail('页面表单不匹配');
    const section = Object.hasOwn(PAGE_FLAGS, p.flag) ? PAGE_FLAGS[p.flag] : null;
    if (!section) fail('未知页面 flag：' + p.flag + '，不能猜测分区');
    if (!Array.isArray(p.pageFieldAnswers) || p.pageFieldAnswers.length !== 1) fail('页面字段分组数量不符');
    const fields = p.pageFieldAnswers[0].fields;
    if (!Array.isArray(fields)) fail('字段列表格式错误');
    return {
      id: pageId,
      section,
      pageName: p.pageName,
      required: flagBool(p.required),
      multiAble: flagBool(p.multiAble),
      fields: fields.map(f => {
        const fieldId = strictId(f.id, 'field.id');
        if (seen.has(fieldId)) fail('字段 ID 重复');
        seen.add(fieldId);
        if (strictId(f.formId, 'field.formId') !== formId || (f.shId !== undefined && strictId(f.shId, 'field.shId') !== shId)) {
          fail('字段协会或表单归属不匹配');
        }
        if (f.pageId !== undefined && strictId(f.pageId, 'field.pageId', true) !== pageId) fail('字段页面归属不匹配');
        const property = f.fieldProperty || '';
        if (typeof property !== 'string' || RESERVED_PROPS.has(property)) fail('非法 fieldProperty');
        if (!Array.isArray(f.option ?? [])) fail('option 格式不符');
        const constraints = {};
        for (const k of ['minLimitLength', 'maxLimitLength', 'selectLimitMin', 'selectLimitMax', 'dateStartTime', 'dateEndTime', 'counterEnable']) {
          if (f[k] !== undefined) constraints[k] = f[k];
        }
        return {
          id: fieldId,
          refId: f.refId === undefined ? '-1' : String(f.refId),
          formId,
          pageId,
          fieldName: f.fieldName,
          fieldProperty: property,
          paramType: f.paramType,
          option: structuredClone(f.option || []),
          required: flagBool(f.required),
          regEx: f.regEx || '',
          formParamLimit: f.formParamLimit ?? null,
          ...constraints,
        };
      }),
    };
  });
}

async function readCreateSchema(context, identity, args) {
  const c = await adminReadData(context, 'get', '/chamberConfig/formConfig', { shId: identity.shId });
  if (!c || strictId(c.id, 'config.id') !== identity.shId || (c.shId !== undefined && strictId(c.shId, 'config.shId') !== identity.shId)) {
    fail('协会表单配置归属不匹配', 'SCOPE_MISMATCH');
  }
  const formId = strictId(c[args.type === 'person' ? 'personalMemberForm' : 'companyMemberForm'], 'formId');
  const pageData = await adminReadData(context, 'get', '/form/pageWithAnswer', { shId: identity.shId, formId, recordId: '' });
  const pages = normalizeCreatePages(pageData, identity.shId, formId);
  const j = await adminReadData(context, 'get', '/job/listV2', { shId: identity.shId, branchId: identity.branchId });
  if (!j || !Array.isArray(j.list)) fail('等级响应必须为 data.list');
  const jobs = j.list.map(x => {
    if (x.shId !== undefined && strictId(x.shId, 'job.shId') !== identity.shId) fail('等级协会归属不匹配', 'SCOPE_MISMATCH');
    if (x.branchId !== undefined && strictId(x.branchId, 'job.branchId', true) !== identity.branchId) fail('等级分会归属不匹配', 'SCOPE_MISMATCH');
    const jobId = strictId(x.id ?? x.jobId, 'job.id');
    if (typeof x.jobName !== 'string' || !x.jobName) fail('等级缺少 jobName');
    return { jobId, jobName: x.jobName };
  });
  const branchName = identity.chamberName || ('协会' + identity.shId);
  return { shId: identity.shId, branchId: identity.branchId, branchName, formId, pages, jobs };
}

function buildCreatePayload(input, schema) {
  const jobs = schema.jobs.filter(x => x.jobId === input.jobId);
  if (jobs.length !== 1 || (input.jobName !== undefined && input.jobName !== jobs[0].jobName)) {
    fail('会员等级不存在、不唯一或名称不匹配');
  }
  const job = jobs[0];
  const issues = [];
  const warnings = [];
  const payload = {
    shId: input.shId,
    user: { formAnswers: [], isLunarCalendar: 0 },
    member: { formAnswers: [], memberType: CREATE_TYPES[input.type], showType: CREATE_TYPES[input.type] },
    contactUserList: [],
  };
  if (input.type === 'company') payload.company = { formAnswers: [] };
  const add = (section, f, message) => issues.push({ section, fieldId: f?.id, fieldName: f?.fieldName, message });
  const warn = (section, f, message) => warnings.push({ section, fieldId: f?.id, fieldName: f?.fieldName, message });
  const used = new Set();
  const properties = new Set();
  const auto = {
    user: { username: input.username ?? '', mobile: input.mobile ?? '', ...(input.companyName ? { companyName: input.companyName } : {}) },
    member: { jobId: input.jobId, branchId: input.branchId },
    company: { companyName: input.companyName ?? '' },
  };
  const extraFields = input.fields ?? {};
  for (const [sec, vals] of Object.entries(extraFields)) {
    if (!['user', 'member', ...(input.type === 'company' ? ['company'] : [])].includes(sec) || !record(vals)) {
      fail('未知或无效的 fields 分区：' + sec);
    }
  }
  for (const page of schema.pages) {
    const section = page.section;
    if (section === 'contact') continue;
    if (!payload[section]) fail('目标会员类型不应包含 ' + section + ' 页面');
    if (page.multiAble) add(section, null, '暂不支持可重复页面：' + page.pageName);
    for (const f of page.fields) {
      const property = f.fieldProperty;
      if (property) {
        const key = section + '.' + property;
        if (properties.has(key)) fail('业务属性重复，无法映射：' + key);
        properties.add(key);
      }
      const extra = extraFields[section] || {};
      const has = Object.hasOwn(extra, f.id);
      let v = has ? extra[f.id] : undefined;
      if (has) used.add(section + '.' + f.id);
      const automatic = property && Object.hasOwn(auto[section], property) && auto[section][property] !== undefined;
      if (automatic && has) fail('fields 与基础输入重复：' + section + '.' + property);
      const answer = {};
      for (const k of ['id', 'refId', 'formId', 'paramType', 'pageId', 'fieldName', 'fieldProperty', 'option']) {
        answer[k] = structuredClone(f[k] ?? '');
      }
      answer.answerItems = [];
      if (automatic) v = auto[section][property];
      const empty = v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
      if (empty) {
        if (f.required) warn(section, f, '网页标记为必填，本次为空：' + f.fieldName);
        if (f.paramType === 'subForm') { delete answer.answerItems; answer.subFieldAnswers = []; }
      } else if (section === 'member' && ['jobId', 'branchId'].includes(property)) {
        const isJob = property === 'jobId';
        const label = isJob ? job.jobName : schema.branchName;
        if (f.paramType !== (isJob ? 'selectMore' : 'select')) add(section, f, '等级或分会字段类型与已验证契约不符');
        answer.answerItems = [{ answer: label, bizValue: v, otherOption: '', ...(isJob ? { selectNum: 1 } : {}) }];
        payload[section][property] = isJob ? [v] : v;
      } else if (CHOICE_TYPES.has(f.paramType)) {
        const multi = ['selectMore', 'selectMoreTile'].includes(f.paramType);
        const ids = multi ? v : [v];
        if (!Array.isArray(ids) || !ids.every(x => typeof x === 'string') || new Set(ids).size !== ids.length) {
          add(section, f, '选择值必须为选项 ID 字符串：' + f.fieldName);
        } else {
          const selected = ids.map(optId => {
            const found = f.option.filter(o => String(o.id) === optId);
            return found.length === 1 ? found[0] : null;
          });
          if (selected.some(o => !o)) add(section, f, '选项不存在或不唯一：' + f.fieldName);
          else {
            answer.answerItems = selected.map(o => ({ answer: o.t, bizValue: String(o.bizValue ?? o.id), otherOption: '', ...(multi ? { selectNum: 1 } : {}) }));
            if (property) {
              const codes = answer.answerItems.map(a => a.bizValue);
              const labels = answer.answerItems.map(a => a.answer);
              payload[section][property] = ['classificationIdList', 'industryIds', 'committees'].includes(property)
                ? codes
                : ['gender', 'declarePass', 'companyId', 'registrationType', 'applyJob'].includes(property)
                  ? codes.join(',')
                  : multi ? labels : labels[0];
            }
          }
        }
      } else if (SIMPLE_TYPES.has(f.paramType) && typeof v === 'string') {
        answer.answerItems = [{ answer: v }];
        if (property) payload[section][property] = v;
      } else {
        add(section, f, '暂不支持此字段的自动答案编码：' + f.fieldName + '（' + f.paramType + '）');
      }
      payload[section].formAnswers.push(answer);
    }
  }
  for (const [sec, vals] of Object.entries(extraFields)) {
    for (const fId of Object.keys(vals)) {
      if (!used.has(sec + '.' + fId)) fail('未找到当前表单字段：' + sec + '.' + fId);
    }
  }
  for (const key of ['user.username', 'user.mobile', 'member.jobId', 'member.branchId', ...(input.type === 'company' ? ['company.companyName'] : [])]) {
    if (!properties.has(key)) add(key.split('.')[0], null, '缺少唯一业务属性：' + key);
  }
  return { ready: issues.length === 0, issues, warnings, payload };
}

// ── Member detail inspection helpers (parity with packages/domain/member/fields.cjs) ──

function extractAnswerItems(field) {
  if (!Array.isArray(field.answerItems)) fail('字段缺少答案数组', 'RESPONSE_INVALID');
  return field.answerItems.map(a => ({
    answer: String(a.answer ?? ''),
    bizValue: String(a.bizValue ?? ''),
    otherOption: String(a.otherOption ?? ''),
  }));
}

async function inspectMemberDetail(context, identity, memberIdRaw) {
  const memberId = id(memberIdRaw, 'memberId');
  const d = await adminReadData(context, 'get', '/user/memberDetail', { shId: identity.shId, memberId });
  if (!record(d) || id(d.memberId) !== memberId || id(d.shId) !== identity.shId || id(d.branchId) !== identity.branchId) {
    fail('会员详情归属不符', 'SCOPE_MISMATCH');
  }
  const config = await adminReadData(context, 'get', '/chamberConfig/formConfig', { shId: identity.shId });
  if (!record(config) || id(config.id) !== identity.shId) fail('表单配置协会不符', 'SCOPE_MISMATCH');
  const memberType = Number(d.memberType);
  const formId = id(memberType === 2 ? config.companyMemberForm : memberType === 1 ? config.personalMemberForm : undefined, 'formId');
  const jobsData = await adminReadData(context, 'get', '/job/listV2', { shId: identity.shId, branchId: identity.branchId });
  const jobs = jobsData?.list;
  if (!Array.isArray(jobs) || !Array.isArray(d.formPages)) fail('字段或等级结构无效', 'RESPONSE_INVALID');

  const fields = [];
  for (const p of d.formPages) {
    if (id(p.shId) !== identity.shId || id(p.formId) !== formId) fail('页面归属不符', 'SCOPE_MISMATCH');
    if (!Array.isArray(p.pageFieldAnswers)) fail('页面缺少字段答案', 'RESPONSE_INVALID');
    for (const group of p.pageFieldAnswers) {
      if (!Array.isArray(group.fields)) fail('页面记录缺少字段数组', 'RESPONSE_INVALID');
      for (const f of group.fields) {
        if (id(f.shId) !== identity.shId || id(f.formId) !== formId || id(f.pageId) !== id(p.id)) {
          fail('字段归属不符', 'SCOPE_MISMATCH');
        }
        const recordId = group.recordId == null ? null : id(group.recordId);
        const answerId = f.answerId == null ? null : id(f.answerId);
        if (recordId === null && f.answerItems?.length) fail('未实例化页面含有答案', 'RESPONSE_INVALID');
        fields.push({
          id: id(f.id),
          pageId: id(p.id),
          formId,
          recordId,
          answerId,
          refId: String(f.refId ?? ''),
          name: f.fieldName,
          property: f.fieldProperty || '',
          type: f.paramType,
          option: f.option || [],
          answers: extractAnswerItems(f),
          subFormAnswers: f.subFormAnswers || [],
          supported: recordId !== null && answerId !== null && ['companyName', 'jobId'].includes(f.fieldProperty),
        });
      }
    }
  }
  if (new Set(fields.map(f => f.id + ':' + f.recordId)).size !== fields.length) {
    fail('字段实例重复', 'RESPONSE_INVALID');
  }
  return {
    memberId,
    memberType,
    formId,
    fields,
    jobs: jobs.map(j => ({ id: id(j.id ?? j.jobId), name: j.jobName })),
  };
}

function chooseField(info, selector) {
  if (!record(selector) || !Object.keys(selector).length ||
    !Object.keys(selector).every(k => ['id', 'name', 'property', 'pageId', 'recordId'].includes(k))) {
    fail('字段选择器无效');
  }
  const matches = info.fields.filter(f => Object.entries(selector).every(([k, v]) => String(f[k]) === String(v)));
  if (matches.length !== 1) fail('字段不存在或不唯一，请使用页面/记录/实例 ID 消歧');
  const f = matches[0];
  if (!f.supported) fail('当前仅编码 companyName/jobId；其他字段需补契约和适配');
  return f;
}

function encodeFieldChange(f, value, info) {
  if (f.property === 'companyName') {
    if (f.type !== 'input' || typeof value !== 'string') fail('单位名称字段类型或值不符');
    return [{ answer: value, bizValue: '', otherOption: '' }];
  }
  if (!['selectMore', 'select', 'radio', 'selectMoreTile'].includes(f.type)) fail('会员等级字段类型不支持');
  const values = Array.isArray(value) ? value : [value];
  if (!values.length) fail('等级不能为空');
  const result = values.map(v => {
    const matches = info.jobs.filter(j =>
      typeof v === 'string'
        ? j.name === v
        : record(v) && Object.keys(v).length === 1 && Object.hasOwn(v, 'id') && j.id === id(v.id)
    );
    if (matches.length !== 1) fail('等级不存在或不唯一，请提供实时等级 ID');
    return { answer: matches[0].name, bizValue: matches[0].id, otherOption: '' };
  });
  if (new Set(result.map(a => a.bizValue)).size !== result.length) fail('等级重复');
  return result;
}

function fieldMapping(f) {
  const { answers: _a, subFormAnswers: _s, ...rest } = f;
  return rest;
}

function fieldSnapshot(info) {
  return info.fields.map(f => ({ key: f.id + ':' + f.recordId, answers: f.answers, subFormAnswers: f.subFormAnswers }));
}

// ── Exported Operations ──────────────────────────────────────────────────────

export async function memberList(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args ?? {};
  if (!record(a)) fail('args 必须为对象');
  for (const k of Object.keys(a)) {
    if (!['page', 'size', 'keyword', 'memberType'].includes(k)) fail('args 含未知字段：' + k);
  }
  const page = a.page ?? 1;
  const size = a.size ?? 20;
  const keyword = a.keyword ?? '';
  const memberType = a.memberType ?? 0;
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) fail('args.page 必须为 1–100000 整数');
  if (!Number.isSafeInteger(size) || size < 1 || size > 20) fail('args.size 必须为 1–20 整数');
  if (typeof keyword !== 'string' || keyword.length > 100) fail('args.keyword 必须为不超过 100 字符字符串');
  if (![0, 1, 2].includes(memberType)) fail('args.memberType 必须为 0/1/2');

  const identity = await resolveAssociationIdentity(context, sel);
  const data = await adminReadData(context, 'json', '/user/memberList', {
    shId: sel.shId, page, size, keyword, memberType, searchCondition: [],
  });
  if (!record(data) || !Array.isArray(data.list)) fail('会员列表响应缺少 data.list', 'RESPONSE_INVALID');
  const count = Number(data.count);
  if (!Number.isSafeInteger(count) || count < 0) fail('会员列表响应 count 无效', 'RESPONSE_INVALID');
  const report = { schemaVersion: 1, command: 'list', status: 'complete', identity: idOut(identity), data: { count, list: data.list } };
  await commitJsonReport(context, 'member-list-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.list',
    effect: 'read',
    identity: idOut(identity),
    data: { count, list: data.list.slice(0, 20), page, size, keyword, memberType },
  });
}

export async function memberInspect(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a)) fail('输入缺少 args');
  const memberId = checkId(a.memberId, 'args.memberId');
  const identity = await resolveAssociationIdentity(context, sel);
  const info = await inspectMemberDetail(context, identity, memberId);
  const report = { identity: idOut(identity), ...info };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-inspect-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.inspect',
    effect: 'read',
    identity: idOut(identity),
    data: {
      memberId: info.memberId,
      memberType: info.memberType,
      formId: info.formId,
      counts: {
        fields: info.fields.length,
        jobs: info.jobs.length,
        supported: info.fields.filter(f => f.supported).length,
      },
      reportFile,
      reportSha256,
    },
  });
}

export async function memberCreate(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a)) fail('输入缺少 args');
  if (!['person', 'company'].includes(a.type)) fail('args.type 必须为 person/company');
  const jobId = checkId(a.jobId, 'args.jobId');
  const identity = await resolveAssociationIdentity(context, sel);
  const normalized = {
    shId: sel.shId,
    branchId: sel.branchId,
    type: a.type,
    jobId,
    username: a.username ?? '',
    mobile: a.mobile ?? '',
    ...(a.companyName !== undefined ? { companyName: a.companyName } : {}),
    ...(a.jobName !== undefined ? { jobName: a.jobName } : {}),
    fields: a.fields ?? {},
  };
  const schema1 = await readCreateSchema(context, identity, normalized);
  const built = buildCreatePayload(normalized, schema1);
  if (!built.ready) fail('尚不能提交：' + built.issues.map(x => x.message).join('；'));
  const schema2 = await readCreateSchema(context, identity, normalized);
  if (!equal(schema1, schema2)) fail('表单或等级配置已变化，请重新预览；未提交', 'PRECONDITION_CHANGED');

  const res = await adminWrite(context, 'json', '/user/createMember', built.payload, 60000);
  const memberId = String(res.data ?? '');
  if (!DIGITS.test(memberId)) fail('member.create 响应缺少会员 ID', 'RESPONSE_INVALID');
  const { reportFile: responseFile } = await commitJsonReport(context, 'member-create-response.json', {
    errno: res.errno,
    errmsg: res.errmsg ?? '',
    data: res.data,
    warnings: built.warnings,
  });
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.create',
    effect: 'write',
    identity: idOut(identity),
    extra: { memberId, responseFile },
  });
}

export async function memberDepart(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a)) fail('输入缺少 args');
  const memberId = checkId(a.memberId, 'args.memberId');
  if (typeof a.departTime !== 'string' || !DATE_RE.test(a.departTime)) fail('args.departTime 必须为 YYYY-MM-DD');
  if (typeof a.note !== 'string' || a.note.length > 500) fail('args.note 无效或超长');
  if (typeof a.verifyKeyword !== 'string' || !a.verifyKeyword.trim() || a.verifyKeyword.length > 100) {
    fail('args.verifyKeyword 必须为 1–100 字符');
  }

  const identity = await resolveAssociationIdentity(context, sel);
  const m = await adminReadData(context, 'get', '/user/memberDetail', { shId: sel.shId, memberId });
  if (!record(m) || String(m.memberId) !== memberId) fail('会员详情 ID 不符', 'SCOPE_MISMATCH');
  const identityName = Array.isArray(m.indentityList) && m.indentityList[0]?.identity ? String(m.indentityList[0].identity) : '';
  const memberType = Number(m.memberType);

  const resp = await adminWrite(context, 'form', '/user/depart', {
    shId: sel.shId,
    memberId,
    departTime: a.departTime,
    note: a.note,
    attachment: '',
    jobName: identityName,
  });
  const departReport = {
    schemaVersion: 1,
    command: 'depart',
    status: 'accepted',
    identity: idOut(identity),
    member: { memberId, memberType, identity: identityName },
    departTime: a.departTime,
    note: a.note,
    response: { errno: Number(resp.errno), errmsg: String(resp.errmsg ?? '') },
  };
  const { reportFile: departReportFile } = await commitJsonReport(context, 'member-depart-report.json', departReport);
  await context.progress?.(1, 2);

  const listData = await adminReadData(context, 'json', '/user/memberList', {
    shId: sel.shId, page: 1, size: 100, keyword: a.verifyKeyword, branchId: '0', memberType: '', jobId: '', status: '',
  });
  const rows = Array.isArray(listData?.list) ? listData.list : [];
  const found = rows.some(r => String(r.id) === memberId);
  if (found) fail('退会后会员仍出现在列表：' + memberId, 'READBACK_MISMATCH');
  const verifyCount = Number(listData?.count ?? 0);
  const verifyReport = {
    schemaVersion: 1,
    command: 'verify',
    status: 'absent',
    identity: idOut(identity),
    memberId,
    keyword: a.verifyKeyword,
    count: verifyCount,
    found: false,
  };
  const { reportFile: verifyReportFile } = await commitJsonReport(context, 'member-depart-verify.json', verifyReport);
  await context.progress?.(2, 2);

  return envelope({
    capabilityId: 'member.depart',
    effect: 'write',
    identity: idOut(identity),
    data: {
      memberId,
      memberType,
      identityName,
      departTime: a.departTime,
      verifyStatus: 'absent',
      verifyCount,
      departReportFile,
      verifyReportFile,
    },
  });
}

export async function memberExport(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a)) fail('输入缺少 args');
  const exportTitle = String(a.exportTitle ?? '');
  if (!exportTitle.trim() || exportTitle.length > 100) fail('args.exportTitle 必须为 1–100 字符');
  if (!Array.isArray(a.fieldIds) || !a.fieldIds.length || a.fieldIds.length > 50 ||
    a.fieldIds.some(x => typeof x !== 'string' || !DIGITS.test(x))) {
    fail('args.fieldIds 必须为 1–50 个数字字符串');
  }
  const exportType = a.exportType ?? 'default';
  if (!['default', 'fileExcel'].includes(exportType)) fail('args.exportType 必须为 default/fileExcel');

  const identity = await resolveAssociationIdentity(context, sel);
  const res = await adminWrite(context, 'json', '/user/getUserListForExport', {
    shId: sel.shId, exportType, fieldIds: a.fieldIds, exportTitle, page: 1, size: 10000000,
  }, 120000);
  const report = {
    schemaVersion: 1,
    command: 'export',
    status: 'accepted',
    identity: idOut(identity),
    request: { exportType, exportTitle, fieldIds: a.fieldIds, page: 1, size: 10000000 },
    response: { errno: Number(res.errno), errmsg: String(res.errmsg ?? '') },
    note: '接口只表示任务请求已接受；未返回任务 ID/文件，需到后台导出任务页核对。',
  };
  const { reportFile: responseFile } = await commitJsonReport(context, 'member-export-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.export',
    effect: 'write',
    identity: idOut(identity),
    data: {
      accepted: true,
      errno: Number(res.errno),
      exportTitle,
      fieldCount: a.fieldIds.length,
      responseFile,
      verification: 'request-only',
    },
  });
}

export async function memberImport(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a) || typeof a.file !== 'string' || !a.file.trim()) fail('args.file 必须为有效路径');
  const memberType = a.memberType ?? 2;
  if (![1, 2].includes(memberType)) fail('args.memberType 必须为 1/2');
  if (typeof a.keyword !== 'string' || !a.keyword.trim() || a.keyword.length > 100) fail('args.keyword 必须为 1–100 字符');
  const filePath = path.resolve(a.file);
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) fail('导入文件不存在：' + filePath);
  if (!/\.(xlsx|xls)$/i.test(filePath)) fail('只接受 .xlsx/.xls');

  const identity = await resolveAssociationIdentity(context, sel);
  const previewRes = await adminUploadMultipart(context, {
    path: '/import_exl/import_preview',
    fieldName: 'file',
    filePath,
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    fileName: path.basename(filePath),
    params: { shId: sel.shId, branchId: sel.branchId, memberType: String(memberType) },
    timeoutMs: 180000,
  });
  const previewData = record(previewRes.data) ? previewRes.data : {};
  const { reportFile: previewFile, reportSha256: previewSha256 } = await commitJsonReport(context, 'member-import-preview.json', {
    errno: previewRes.errno,
    errmsg: previewRes.errmsg ?? '',
    data: previewData,
  });
  const allRowCount = Number(previewData.allRowCount);
  if (!Number.isSafeInteger(allRowCount) || allRowCount < 1) fail('预检有效行数为 0，未提交导入');
  if (typeof previewData.saveFilePath !== 'string' || !previewData.saveFilePath) fail('预检结果缺少 saveFilePath');
  for (const key of ['nullRowsList', 'columnNameList', 'rowIsIncorrectList', 'otherJobNameList', 'mergedRows', 'noJobRows']) {
    if (Array.isArray(previewData[key]) && previewData[key].length) {
      fail('预检存在 ' + key + ' 错误，未提交导入');
    }
  }
  await context.progress?.(1, 3);

  await adminWrite(context, 'form', '/import_exl/import', {
    shId: sel.shId,
    filePath: previewData.saveFilePath,
    branchId: sel.branchId,
  }, 180000);
  await context.progress?.(2, 3);

  const verifyData = await adminReadData(context, 'json', '/user/memberList', {
    shId: sel.shId, page: 1, size: 10, keyword: a.keyword, memberType, searchCondition: [],
  });
  const verifyCount = Number(verifyData?.count);
  if (!Number.isSafeInteger(verifyCount) || verifyCount < 1) fail('导入后未查到目标会员：' + a.keyword, 'READBACK_MISMATCH');
  const sample = (Array.isArray(verifyData.list) ? verifyData.list : []).slice(0, 10).map(row => ({
    memberId: row.memberId ?? row.id,
    memberName: row.memberName || row.username || '',
    jobName: row.jobName ?? '',
    memberNo: row.memberNo ?? '',
    mobile: row.mobile ?? '',
  }));
  await context.progress?.(3, 3);

  return envelope({
    capabilityId: 'member.import',
    effect: 'write',
    identity: idOut(identity),
    extra: { allRowCount, verifyCount, sample, previewFile, previewSha256 },
  });
}

export async function feesInspect(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a)) fail('输入缺少 args');
  const memberId = checkId(a.memberId, 'args.memberId');
  const identity = await resolveAssociationIdentity(context, sel);
  const data = await adminReadData(context, 'get', '/memberShip/getRecordByMemberId', { shId: sel.shId, memberId });
  const total = Number(data?.total);
  if (!Number.isSafeInteger(total) || total < 0 || !Array.isArray(data?.list)) {
    fail('member.fees.inspect 响应缺少有效 total 或 list', 'RESPONSE_INVALID');
  }
  const report = { identity: idOut(identity), memberId, data };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-fees-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.fees.inspect',
    effect: 'read',
    identity: idOut(identity),
    data: { memberId, total, listCount: data.list.length, reportFile, reportSha256 },
  });
}

export async function feesImport(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a) || typeof a.file !== 'string' || !a.file.trim()) fail('args.file 必须为有效路径');
  const memberId = checkId(a.memberId, 'args.memberId');
  const filePath = path.resolve(a.file);
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) fail('导入文件不存在：' + filePath);
  if (!/\.(xlsx|xls)$/i.test(filePath)) fail('只接受 .xlsx/.xls');

  const identity = await resolveAssociationIdentity(context, sel);
  const imported = await adminUploadMultipart(context, {
    path: '/memberShip/importRecordList',
    fieldName: 'file',
    filePath,
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    fileName: path.basename(filePath),
    params: { shId: sel.shId, branchId: sel.branchId },
    timeoutMs: 300000,
  });
  const totalError = Number(imported.data?.totalError ?? 0);
  const { reportFile: responseFile } = await commitJsonReport(context, 'member-fees-import-response.json', {
    errno: imported.errno,
    errmsg: imported.errmsg ?? '',
    data: imported.data ?? {},
  });
  if (totalError !== 0) fail('缴费导入存在错误行：totalError=' + totalError);
  await context.progress?.(1, 2);

  const verified = await adminReadData(context, 'get', '/memberShip/getRecordByMemberId', { shId: sel.shId, memberId });
  const verifyTotal = Number(verified?.total);
  if (!Number.isSafeInteger(verifyTotal) || verifyTotal < 1) {
    fail('未查到导入后的缴费记录：' + memberId, 'READBACK_MISMATCH');
  }
  await context.progress?.(2, 2);

  return envelope({
    capabilityId: 'member.fees.import',
    effect: 'write',
    identity: idOut(identity),
    extra: { memberId, errno: Number(imported.errno), totalError, verifyTotal, responseFile },
  });
}

export async function fieldsList(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a) || ![1, 2].includes(a.memberType)) fail('args.memberType 必须为 1 或 2');
  const identity = await resolveAssociationIdentity(context, sel);
  const data = await adminReadData(context, 'get', '/user/memberFields', { shId: sel.shId, memberType: a.memberType });
  if (!Array.isArray(data)) fail('会员字段响应必须为数组', 'RESPONSE_INVALID');
  const pages = data.map(p => ({
    pageName: String(p.pageName ?? ''),
    flag: p.flag ?? null,
    fieldCount: Array.isArray(p.fields) ? p.fields.length : (Array.isArray(p.pageFieldAnswers) ? p.pageFieldAnswers.reduce((n, g) => n + (Array.isArray(g.fields) ? g.fields.length : 0), 0) : 0),
  }));
  const fieldCount = pages.reduce((n, p) => n + p.fieldCount, 0);
  const report = { schemaVersion: 1, command: 'fields', status: 'complete', identity: idOut(identity), data };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-fields-list-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.fields.list',
    effect: 'read',
    identity: idOut(identity),
    data: { memberType: a.memberType, pageCount: pages.length, fieldCount, pages, reportFile, reportSha256 },
  });
}

export async function fieldsUpdate(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  if (!Array.isArray(input.records) || !input.records.length) fail('records 必须为非空数组');
  const identity = await resolveAssociationIdentity(context, sel);

  // Plan phase: read member details and validate every change before writing
  const beforeSnapshots = new Map();
  const plannedSteps = [];
  const usedKeys = new Set();
  for (const row of input.records) {
    if (!record(row) || !Array.isArray(row.changes) || !row.changes.length) fail('会员更新记录格式无效');
    const info = await inspectMemberDetail(context, identity, row.memberId);
    if (beforeSnapshots.has(info.memberId)) fail('会员重复：' + info.memberId);
    beforeSnapshots.set(info.memberId, fieldSnapshot(info));
    for (const change of row.changes) {
      if (!record(change) || !Object.hasOwn(change, 'value')) fail('变更输入无效');
      const f = chooseField(info, change.field);
      const key = f.id + ':' + f.recordId;
      if (usedKeys.has(key)) fail('不同变更指向同一字段答案，请合并目标');
      usedKeys.add(key);
      plannedSteps.push({
        stepId: 'field-' + plannedSteps.length,
        memberId: info.memberId,
        field: fieldMapping(f),
        before: f.answers,
        after: encodeFieldChange(f, change.value, info),
      });
    }
  }

  let verified = 0;
  let writeCount = 0;
  const expectedByMember = new Map([...beforeSnapshots.entries()].map(([k, v]) => [k, structuredClone(v)]));
  const stepOutcomes = [];

  for (const spec of plannedSteps) {
    const info = await inspectMemberDetail(context, identity, spec.memberId);
    const f = chooseField(info, { id: spec.field.id, recordId: spec.field.recordId });
    if (!equal(fieldMapping(f), spec.field)) fail('字段 ID/类型/来源/答案容器或选项变化', 'PRECONDITION_CHANGED');
    const expected = expectedByMember.get(spec.memberId);
    if (!equal(fieldSnapshot(info), expected)) fail('预览后资料已变化', 'PRECONDITION_CHANGED');
    if (equal(f.answers, spec.after)) {
      verified += 1;
      stepOutcomes.push({ stepId: spec.stepId, status: 'verified', unchanged: true });
      continue;
    }
    await adminWrite(context, 'json', '/user/updateBizFieldAnswer', {
      shId: sel.shId,
      fieldId: f.id,
      recordId: f.recordId,
      answerId: f.answerId,
      answers: spec.after,
    });
    writeCount += 1;
    const after = await inspectMemberDetail(context, identity, spec.memberId);
    expected.find(v => v.key === f.id + ':' + f.recordId).answers = spec.after;
    if (!equal(fieldSnapshot(after), expected)) fail('写后字段或非目标答案不符', 'READBACK_MISMATCH');
    if (!equal(fieldMapping(chooseField(after, { id: f.id, recordId: f.recordId })), spec.field)) {
      fail('写后字段映射变化', 'READBACK_MISMATCH');
    }
    verified += 1;
    stepOutcomes.push({ stepId: spec.stepId, status: 'verified', unchanged: false });
  }

  const runDir = process.cwd();
  await commitJsonReport(context, 'member-fields-update-report.json', {
    schemaVersion: 1,
    capabilityId: 'member.fields.update',
    identity: idOut(identity),
    total: plannedSteps.length,
    verified,
    writeCount,
    steps: stepOutcomes,
  });
  await context.progress?.(1, 1);

  return envelope({
    capabilityId: 'member.fields.update',
    effect: 'write',
    identity: idOut(identity),
    extra: { total: plannedSteps.length, verified, writeCount, runDir },
  });
}

function countRegionNodes(nodes) {
  if (!Array.isArray(nodes)) return 0;
  return nodes.reduce((n, x) => n + 1 + countRegionNodes(x.childrens), 0);
}

export async function regionsList(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const identity = await resolveAssociationIdentity(context, sel);
  const data = await adminReadData(context, 'get', '/region/regionList', { shId: sel.shId });
  if (!Array.isArray(data)) fail('区域树响应必须为数组', 'RESPONSE_INVALID');
  const provinces = data.map(row => ({
    id: String(row.id),
    regionCode: String(row.regionCode ?? ''),
    regionName: String(row.regionName ?? ''),
    childrenCount: countRegionNodes(row.childrens),
  }));
  const regionCount = countRegionNodes(data);
  const report = {
    schemaVersion: 1,
    command: 'list',
    status: 'complete',
    identity: idOut(identity),
    provinceCount: provinces.length,
    regionCount,
    provinces,
    regions: data,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-regions-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.regions.list',
    effect: 'read',
    identity: idOut(identity),
    data: { provinceCount: provinces.length, regionCount, provinces, reportFile, reportSha256 },
  });
}

export async function tagsList(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const identity = await resolveAssociationIdentity(context, sel);
  const data = await adminReadData(context, 'get', '/tag/groupList', { shId: sel.shId, page: 1, size: 0 });
  const list = data?.list;
  if (!Array.isArray(list)) fail('标签组响应缺少 data.list', 'RESPONSE_INVALID');
  const groups = list.slice(0, 100).map(g => ({
    id: String(g.id ?? ''),
    groupName: String(g.groupName ?? g.name ?? ''),
    tagCount: Array.isArray(g.tagList) ? g.tagList.length : (Array.isArray(g.tags) ? g.tags.length : 0),
  }));
  const tagCount = groups.reduce((n, g) => n + g.tagCount, 0);
  const report = { schemaVersion: 1, command: 'groups', status: 'complete', identity: idOut(identity), data: list };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-tags-list-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.tags.list',
    effect: 'read',
    identity: idOut(identity),
    data: { groupCount: list.length, tagCount, groups, reportFile, reportSha256 },
  });
}

export async function tagsUpdate(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a)) fail('输入缺少 args');
  const memberId = checkId(a.memberId, 'args.memberId');
  if (!Number.isSafeInteger(a.tagId) || a.tagId < 1) fail('args.tagId 必须为正整数');
  if (!['add', 'remove'].includes(a.action)) fail('args.action 必须为 add/remove');

  const identity = await resolveAssociationIdentity(context, sel);
  const readTags = async () => {
    const data = await adminReadData(context, 'get', '/tag/batchGetSubjectTags', {
      shId: sel.shId, subjectType: 1, subjectIds: memberId,
    });
    if (!Array.isArray(data)) fail('会员标签响应必须为数组', 'RESPONSE_INVALID');
    return data.map(Number).filter(Number.isSafeInteger);
  };
  const beforeTags = await readTags();
  const present = beforeTags.includes(a.tagId);
  if ((a.action === 'add' && present) || (a.action === 'remove' && !present)) {
    await commitJsonReport(context, 'member-tags-update-report.json', {
      identity: idOut(identity), memberId, tagId: a.tagId, action: a.action, beforeTags, afterTags: beforeTags, writeCount: 0,
    });
    await context.progress?.(1, 1);
    return envelope({
      capabilityId: 'member.tags.update',
      effect: 'write',
      identity: idOut(identity),
      extra: { memberId, tagId: a.tagId, action: a.action, beforeTags, afterTags: beforeTags, writeCount: 0 },
    });
  }

  const endpoint = a.action === 'add' ? '/tag/batchAddSubjectTags' : '/tag/batchDeleteSubjectTags';
  await adminWrite(context, 'json', endpoint, { shId: sel.shId, subjectType: 1, subjectIds: [memberId], tagId: a.tagId });
  await context.progress?.(1, 2);
  const afterTags = await readTags();
  const nowPresent = afterTags.includes(a.tagId);
  if (a.action === 'add' ? !nowPresent : nowPresent) {
    fail('标签回查未达到期望状态：' + JSON.stringify(afterTags), 'READBACK_MISMATCH');
  }
  await commitJsonReport(context, 'member-tags-update-report.json', {
    identity: idOut(identity), memberId, tagId: a.tagId, action: a.action, beforeTags, afterTags, writeCount: 1,
  });
  await context.progress?.(2, 2);
  return envelope({
    capabilityId: 'member.tags.update',
    effect: 'write',
    identity: idOut(identity),
    extra: { memberId, tagId: a.tagId, action: a.action, beforeTags, afterTags, writeCount: 1 },
  });
}

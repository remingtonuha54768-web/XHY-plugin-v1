'use strict';
const fs = require('node:fs');
const path = require('node:path');
const Ajv = require('ajv/dist/2020').default;
const {id, hash} = require('../../core/values.cjs');
const {loadRegistry} = require('../../core/registry.cjs');
const {diagnostic} = require('../../core/diagnostics.cjs');
const {read, writeNew, replace} = require('../../core/runs/storage.cjs');
const {acquire, defaultRoot} = require('../../core/runs/locks.cjs');
const {buildRequest} = require('../../core/transport/admin-request.cjs');
const {send} = require('../album/transport.cjs');
const {loadSession, redact} = require('../../../shy-api.cjs');
const {pageFields, prepareField, verifyField} = require('./fields.cjs');

const commands = {answers: 'questionnaire.answers.list', stats: 'questionnaire.answers.stats', 'save-field': 'questionnaire.field.save'};
const endpoint = {
  detail: ['admin.questionnaire.detail.v1', 'query', '/questionnaire/questionnaireDetail'],
  pages: ['admin.questionnaire.questions.inspect.v1', 'query', '/form/pageWithAnswer'],
  answers: ['admin.questionnaire.answers.list.v1', 'json', '/questionnaire/getUserListByQuestionnaireId'],
  stats: ['admin.questionnaire.answers.stats.v1', 'query', '/form/answerStat'],
  save: ['admin.questionnaire.field.save.v1', 'json', '/form/save']
};

function client(input, deps) {
  const identity = {shId: input.target.shId, branchId: input.target.branchId ?? '0', adminId: input.identity.adminId};
  const session = (deps.load || loadSession)(identity);
  if (!session || !Object.entries(identity).every(([k, v]) => id(session[k]) === v)) throw Error('普通协会会话与指定身份不匹配');
  if (session.expired) throw Object.assign(Error('所选普通协会会话已过期'), {exitCode: 3});
  const registry = loadRegistry();
  const expire = deps.expire || (s => {
    const {createSessionStore} = require('../../../session-store.cjs');
    createSessionStore({directory: require('../../../chamber-session-path.cjs').chamberSessionDirectory(),
      flat: true, protect: require('../../../credential-protect.cjs').protect}).expire(s);
  });
  function prepare(action, params) {
    const [contractId, encoding, path] = endpoint[action];
    const contract = registry.contracts[contractId];
    if (!contract || contract.path !== path || contract.encoding !== encoding || contract.authKind !== 'admin' ||
        contract.method !== (encoding === 'query' ? 'GET' : 'POST') || contract.effect !== (action === 'save' ? 'write' : 'read')) {
      throw Error('问卷契约与执行器不匹配');
    }
    registry.validateInput(contractId, params);
    return buildRequest(session, encoding === 'query' ? 'get' : encoding, path, params);
  }
  async function execute(request) {
    const result = await send(request, session, {...deps, expire});
    if (![0, '0'].includes(result.errno)) throw Error('业务响应缺少明确成功状态');
    return redact(result.data, session);
  }
  return {identity, prepare, execute, request: (action, params) => execute(prepare(action, params))};
}

async function ownedForm(c, args) {
  const detail = await c.request('detail', {shId: c.identity.shId, id: args.questionnaireId});
  if (!detail || id(detail.id) !== args.questionnaireId || id(detail.shId) !== c.identity.shId ||
      ![0, '0'].includes(detail.type)) throw Error('问卷 ID、协会或业务类型不匹配');
  const formId = id(detail.formId, '问卷 formId');
  if (args.formId !== undefined && args.formId !== formId) throw Error('问卷当前 formId 与输入不匹配');
  return formId;
}

async function listAnswers(c, args) {
  const {questionnaireId, page = 1, size = 20} = args;
  const params = {shId: c.identity.shId, questionnaireId, page, size};
  for (const k of ['searchVal', 'startTime', 'endTime']) if (Object.hasOwn(args, k)) params[k] = args[k];
  const data = await c.request('answers', params);
  if (!data || !Array.isArray(data.list) || !/^\d+$/.test(String(data.count)) ||
      !Number.isSafeInteger(Number(data.count)) || (data.notCommitList != null && !Array.isArray(data.notCommitList))) {
    throw Error('答卷分页响应无效');
  }
  for (const row of data.list) {
    if (!row || typeof row !== 'object' || Array.isArray(row) ||
        (row.questionnaireId != null && id(row.questionnaireId) !== questionnaireId) ||
        (row.shId != null && id(row.shId) !== c.identity.shId)) throw Error('答卷归属或记录结构不匹配');
  }
  return {result: data, summary: {page, size, count: Number(data.count), rowCount: data.list.length}};
}

async function readFields(c, formId, pageId) {
  const pages = await c.request('pages', {shId: c.identity.shId, formId, recordId: ''});
  return pageFields(pages, c.identity, formId, pageId);
}

function formLock(c, formId, deps) {
  const root = deps.lockRoot || defaultRoot();
  fs.mkdirSync(root, {recursive: true});
  const key = hash({domain: 'questionnaire.fields', shId: c.identity.shId, formId});
  return acquire(path.join(root, key + '.lock'));
}

async function confirmField(c, report) {
  if (hash(report.plan) !== report.planHash) throw Error('题目计划摘要不匹配');
  const fields = await readFields(c, report.formId, report.plan.payload.pageId);
  const fieldId = verifyField(report.plan, fields, report.returnedId);
  return {pageId: report.plan.payload.pageId, fieldId, mode: report.plan.payload.id === undefined ? 'create' : 'edit'};
}

async function saveField(c, args, report, out, submit, deps) {
  const unlock = formLock(c, report.formId, deps);
  try {
    const fields = await readFields(c, report.formId, args.pageId);
    report.plan = prepareField(args, c.identity, report.formId, fields);
    report.planHash = hash(report.plan);
    const request = c.prepare('save', report.plan.payload);
    if (!submit) {
      report.status = 'preview';
      return;
    }
    report.status = 'sending';
    replace(out, report);
    const response = await c.execute(request);
    const returnedId = response && typeof response === 'object' ? response.id : response;
    if (returnedId != null && returnedId !== '') report.returnedId = id(returnedId, '返回字段 ID');
    report.status = 'accepted';
    replace(out, report);
    report.summary = await confirmField(c, report);
    report.status = 'verified';
  } finally { unlock(); }
}

const validators = new Map();
function validate(command, input) {
  if (!validators.has(command)) {
    const opName = command === 'save-field' ? 'save' : command;
    const schema = require('../../../plugins/questionnaire/module/schemas/form.' + opName + '.input.json');
    validators.set(command, new Ajv({strict: true, ownProperties: true}).compile(schema));
  }
  const check = validators.get(command);
  if (!check(input)) throw Error('问卷输入不符合约定：' + check.errors[0].instancePath + ' ' + check.errors[0].keyword);
}

function outputPath(file) {
  const out = path.resolve(file);
  if ([out, fs.realpathSync(path.dirname(out))].some(p => p.split(/[\\/]/).some(k => ['.private', '.git'].includes(k.toLowerCase())))) {
    throw Error('报告不能保存在凭证或 Git 目录');
  }
  return out;
}

async function run(command, input, outFile, {submit = false, ...deps} = {}) {
  if (!Object.hasOwn(commands, command) || (submit && command !== 'save-field')) throw Error('操作与提交标记不匹配');
  validate(command, input);
  const out = outputPath(outFile);
  const c = client(input, deps);
  const args = input.args;
  const report = {schemaVersion: 1, capabilityId: commands[command], status: 'preparing', identity: c.identity,
    questionnaireId: args.questionnaireId};
  writeNew(out, report);
  try {
    report.formId = await ownedForm(c, args);
    if (command === 'save-field') {
      await saveField(c, args, report, out, submit, deps);
    } else {
      if (command === 'answers') Object.assign(report, await listAnswers(c, args));
      else {
        const result = await c.request('stats', {shId: c.identity.shId, formId: report.formId, subjectType: 7});
        if (!Array.isArray(result) || result.some(row => !row || typeof row !== 'object' || Array.isArray(row))) throw Error('问卷统计响应无效');
        report.result = result;
        report.summary = {questionCount: result.length};
      }
      report.status = 'complete';
    }
    replace(out, report);
    return {status: report.status, out, ...report.summary};
  } catch (error) {
    if (report.status === 'sending' && ['AUTH_EXPIRED', 'VERSION_REQUIRED'].includes(error.code)) report.status = 'rejected';
    else if (report.status === 'sending' && error.code === 'BUSINESS_REJECTED' && error.httpStatus < 500 && error.errno > 0) report.status = 'rejected';
    else if (['sending', 'accepted', 'verified'].includes(report.status)) report.status = 'needsReview';
    else report.status = 'failed';
    report.error = {...diagnostic(error), message: error.message};
    replace(out, report);
    if (report.status === 'needsReview') error.exitCode = 4;
    throw error;
  }
}

async function verifyReceipt(file, deps = {}) {
  const receipt = read(file);
  if (receipt.capabilityId !== commands['save-field'] || !['sending', 'accepted', 'needsReview', 'verified'].includes(receipt.status)) {
    throw Error('报告没有可核验的原题目写入');
  }
  const c = client({target: receipt.identity, identity: receipt.identity}, deps);
  await ownedForm(c, {questionnaireId: receipt.questionnaireId, formId: receipt.formId});
  return {status: 'verified', ...await confirmField(c, receipt)};
}

async function main(argv, deps = {}) {
  const [cmd, ...raw] = argv;
  const {values} = require('node:util').parseArgs({args: raw, options: cmd === 'verify-field'
    ? {report: {type: 'string'}} : {input: {type: 'string'}, out: {type: 'string'}, ...(cmd === 'save-field' ? {submit: {type: 'boolean'}} : {})}});
  if (cmd === 'verify-field') {
    if (!values.report) throw Error('需要 --report 原写入报告');
    return verifyReceipt(values.report, deps);
  }
  if (!values.input || !values.out) throw Error('需要 --input 输入文件和 --out 新报告');
  return run(cmd, read(values.input), values.out, {...deps, submit: values.submit === true});
}
module.exports = {run, verifyReceipt, main};

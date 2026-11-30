'use strict';
const fs = require('node:fs'), path = require('node:path');
const Ajv = require('ajv/dist/2020').default;
const {hash, parseJson} = require('./values.cjs');
const ROOT = path.resolve(__dirname, '../../contracts');
function fail(message) { throw Object.assign(Error(message), {code: 'CONTRACT_UNRESOLVED'}); }
function loadRegistry(root = ROOT, {responseValidators = {}} = {}) {
  root = fs.realpathSync(root);
  const files = {};
  function read(relative) {
    if (typeof relative !== 'string' || path.isAbsolute(relative)) fail('契约引用必须为相对路径');
    const full = fs.realpathSync(path.resolve(root, relative));
    const rel = path.relative(root, full);
    if (rel.startsWith('..') || path.isAbsolute(rel)) fail('契约引用越界');
    if (!Object.hasOwn(files, relative)) files[relative] = parseJson(fs.readFileSync(full, 'utf8'));
    return files[relative];
  }
  const ajv = new Ajv({allErrors: true, strict: true, coerceTypes: false, useDefaults: false, removeAdditional: false});
  const validateCatalog = ajv.compile(read('catalog.schema.json'));
  const catalog = read('catalog.json');
  if (!validateCatalog(catalog)) fail('目录结构无效：' + ajv.errorsText(validateCatalog.errors));
  const contracts = {}, inputValidators = {}, contractHashes = {}, evidence = {}, assessments = {};
  function unique(target, key, value) {
    if (Object.hasOwn(target, key)) fail('重复标识：' + key);
    target[key] = value;
  }
  const validateContract = ajv.compile(read('contract.schema.json'));
  for (const ref of catalog.contractFiles) {
    const c = read(ref);
    if (!validateContract(c)) fail('契约结构无效：' + ajv.errorsText(validateContract.errors));
    unique(contracts, c.contractId, c);
    if (!['admin-person-list-v1', 'album-discovery-v1', 'album-create-v1', 'album-readback-query-v2', 'article-migrate-v1', 'site-build-v2', 'questionnaire-form-v1', 'member-applications-v1', 'activity-registration-note-v1', 'activity-checkin-v1', 'activity-registration-inspect-v1', 'activity-registration-agenda-v1', 'activity-registration-tags-v1', 'activity-print-settings-v1', 'activity-registration-reminder-v1', 'activity-registration-answers-v1', 'activity-payment-inspect-v1', 'activity-registration-review-v1', 'invoice-mark-invoiced-v1', 'verified-read-v1'].includes(catalog.bindings[c.contractId]?.adapterId)) fail('未注册适配器');
    if ((c.method === 'GET') !== (c.encoding === 'query')) fail('HTTP 方法与编码失配');
    if (c.contractId === 'admin.person.list.v1' &&
      (c.path !== '/user/manage/getPersonList' || c.method !== 'POST' || c.encoding !== 'json' || c.effect !== 'read' ||
       c.responseValidatorId !== 'person-list-data-v1' || catalog.bindings[c.contractId].adapterId !== 'admin-person-list-v1')) {
      fail('个人列表契约与已注册实现不匹配；需要新的实现修订');
    }
    if (!catalog.services[c.service] || catalog.services[c.service].authKind !== c.authKind) fail('服务或身份不匹配');
    const schemaPath = path.posix.join(path.posix.dirname(ref), c.requestSchemaRef);
    const schema = read(schemaPath);
    // Initial schemas are intentionally self-contained. No network or implicit filesystem references.
    function checkRefs(v) {
      if (!v || typeof v !== 'object') return;
      if ('$ref' in v || '$dynamicRef' in v || '$id' in v) fail('首期参数 schema 必须自包含');
      for (const child of Object.values(v)) checkRefs(child);
    }
    checkRefs(schema);
    inputValidators[c.contractId] = ajv.compile(schema);
    contractHashes[c.contractId] = hash({hashVersion: 1, contract: c, schema});
    if (c.responseValidatorId && !['person-list-data-v1', 'member-applications-list-data-v1', 'member-applications-detail-data-v1'].includes(c.responseValidatorId)) fail('未注册响应校验器');
  }
  for (const e of catalog.evidence) {
    unique(evidence, e.evidenceId, e);
    if (!contracts[e.contractId]) fail('悬空证据契约');
  }
  for (const a of catalog.assessments) {
    if (a.supersedes && (!assessments[a.supersedes] || assessments[a.supersedes].contractId !== a.contractId ||
      hash(assessments[a.supersedes].scope) !== hash(a.scope))) fail('替代评估必须引用此前同契约同范围记录');
    unique(assessments, a.assessmentId, a);
    if (!contracts[a.contractId] || a.evidenceRefs.some(ref => !evidence[ref])) fail('悬空评估引用');
  }
  for (const key of Object.keys(catalog.bindings)) if (!contracts[key]) fail('悬空适配器绑定');
  const capabilities = {};
  for (const c of catalog.capabilities) {
    unique(capabilities, c.capabilityId, c);
    if (c.lifecycle === 'ready' && c.contractIds.length === 0) fail('ready 能力必须至少绑定一个契约');
    if (c.contractIds.some(ref => !contracts[ref])) fail('能力引用未知契约');
    if (c.contractIds.some(ref => contracts[ref].authKind !== c.authKind)) fail('能力身份失配');
    if (c.mode === 'read' && c.contractIds.some(ref => contracts[ref].effect !== 'read')) fail('只读能力包含副作用');
    if (c.lifecycle === 'ready' && !['person-list-v1', 'album-create-v1', 'article-migrate-v1', 'site-build-v2', 'questionnaire-form-v1', 'member-applications-v1', 'activity-registration-note-v1', 'activity-checkin-v1', 'activity-registration-inspect-v1', 'activity-registration-agenda-v1', 'activity-registration-tags-v1', 'activity-print-settings-v1', 'activity-registration-reminder-v1', 'activity-registration-answers-v1', 'activity-payment-inspect-v1', 'activity-registration-review-v1', 'invoice-mark-invoiced-v1'].includes(c.implementationId)) fail('能力尚未实现');
    for (const file of c.testRefs) {
      const actual = path.resolve(__dirname, '../..', file);
      if (!actual.startsWith(path.resolve(__dirname, '../..') + path.sep) || !fs.existsSync(actual)) fail('测试引用无效');
    }
  }
  function visit(name, stack = []) {
    if (stack.includes(name)) fail('能力依赖环');
    const c = capabilities[name];
    if (!c) fail('悬空能力依赖');
    for (const next of c.dependencies) visit(next, [...stack, name]);
  }
  Object.keys(capabilities).forEach(name => visit(name));
  const implementationFiles = [
    'packages/core/values.cjs', 'packages/core/diagnostics.cjs', 'packages/core/registry.cjs', 'packages/core/transport/admin-request.cjs',
    'packages/core/transport/read.cjs', 'packages/domain/person/list.cjs', 'packages/domain/read-person.cjs',
    'sign.cjs', 'package-lock.json', 'packages/core/runs/storage.cjs', 'packages/core/runs/locks.cjs',
    'packages/domain/album/api.cjs', 'packages/domain/album/run.cjs', 'packages/domain/album/transport.cjs'
  ];
  const implementationHashes = Object.fromEntries(implementationFiles.map(file =>
    [file, hash(fs.readFileSync(path.resolve(__dirname, '../..', file), 'utf8'))]));
  const snapshotHash = hash({hashVersion: 1, files, contractHashes, implementationHashes});
  return {
    snapshotHash, contractHashes, implementationHashes, catalog, contracts, capabilities,
    validateInput(contractId, value) {
      const check = inputValidators[contractId];
      if (!check) fail('未知契约');
      hash(value); // Also reject lossy/non-JSON values in open-ended filter fields.
      if (!check(value)) throw Object.assign(Error(ajv.errorsText(check.errors)), {code: 'INVALID_INPUT'});
    },
    validateResponse(contractId, data) {
      const c = contracts[contractId];
      if (!c?.responseValidatorId) fail('候选契约没有可执行响应校验器');
      if (typeof responseValidators[c.responseValidatorId] !== 'function') fail('未提供已注册响应校验器实现');
      try { return responseValidators[c.responseValidatorId](data); }
      catch { throw Object.assign(Error('响应不满足 ' + contractId + ' 的数据契约'), {code: 'CONTRACT_DRIFT', requestSent: true}); }
    }
  };
}
module.exports = {loadRegistry};

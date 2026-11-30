'use strict';
const {loadRegistry} = require('../core/registry.cjs');
const {id, hash} = require('../core/values.cjs');
const {readContract, failure} = require('../core/transport/read.cjs');
const person = require('./person/list.cjs');
function registry() { return loadRegistry(undefined, {responseValidators: {'person-list-data-v1': person.validateData}}); }
async function readPerson(input, {load, fetcher, expire, signal} = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
    Object.keys(input).some(k => !['target', 'identity', 'args', 'all'].includes(k))) throw failure('INVALID_INPUT', '输入只接受 target/identity/args/all', false);
  if (!input.target || Object.keys(input.target).some(k => k !== 'shId')) throw failure('INVALID_INPUT', 'target 只接受 shId', false);
  const target = id(input.target.shId, 'shId'), selector = {shId: target};
  if (input.identity !== undefined && (!input.identity || typeof input.identity !== 'object' || Array.isArray(input.identity))) throw failure('INVALID_INPUT', 'identity 无效', false);
  for (const [key, value] of Object.entries(input.identity || {})) {
    if (!['branchId', 'adminId'].includes(key)) throw failure('INVALID_INPUT', '身份选择器只接受 branchId/adminId', false);
    selector[key] = id(value, key);
  }
  if (input.all !== undefined && typeof input.all !== 'boolean') throw failure('INVALID_INPUT', 'all 必须为布尔值', false);
  const supplied = input.args ?? {};
  if (!supplied || typeof supplied !== 'object' || Array.isArray(supplied)) throw failure('INVALID_INPUT', 'args 必须为对象', false);
  if (input.all && Object.hasOwn(supplied, 'page')) throw failure('INVALID_INPUT', '全量查询不接受 page', false);
  const args = {page: 1, size: 100, keyword: '', ...supplied};
  const catalog = registry(), contractId = 'admin.person.list.v1';
  const cap = catalog.capabilities['person.list'];
  if (cap.lifecycle !== 'ready' || cap.implementationId !== 'person-list-v1') throw failure('CONTRACT_UNRESOLVED', '个人查询未开放', false);
  catalog.validateInput(contractId, args);
  const session = load(selector);
  if (!session) throw failure('CREDENTIAL_UNREADABLE', '没有匹配会话；请按登录说明核对缓存', false);
  for (const [key, value] of Object.entries(selector)) {
    if (id(session[key] ?? (key === 'branchId' ? '0' : undefined), key) !== value) throw failure('SCOPE_MISMATCH', '所选身份与目标不符', false);
  }
  const identity = {shId: target, branchId: id(session.branchId ?? '0'), adminId: id(session.adminId)};
  const superseded = new Set(catalog.catalog.assessments.map(a => a.supersedes).filter(Boolean));
  const matching = catalog.catalog.assessments.filter(a => !superseded.has(a.assessmentId) && a.contractId === contractId &&
    Object.entries(a.scope).every(([k, v]) => String(k === 'authKind' ? 'admin' : identity[k]) === String(v)));
  if (matching.some(a => a.state === 'confirmed-drift' || a.state === 'suspected-drift')) throw failure('CONTRACT_DRIFT', '适用范围有待复核评估，未发送', false);
  let requests = 0;
  const request = async (s, method, endpoint, params) => {
    if (method !== 'json' || endpoint !== catalog.contracts[contractId].path) throw failure('CONTRACT_UNRESOLVED', '请求与绑定契约不一致', false);
    const result = await readContract(catalog, contractId, s, params, {fetcher, signal, expire: () => expire?.(s)});
    requests++;
    return result;
  };
  const data = await (input.all ? person.allPersons : person.listPersons)(session, args, request);
  // Only identifiers are normalized; additional server data is preserved in the local report.
  data.list = data.list.map(row => ({...row, userId: id(row.userId)}));
  return {schemaVersion: 1, capabilityId: 'person.list', status: 'completed', effect: 'read',
    identity, contractId, contractHash: catalog.contractHashes[contractId], catalogSnapshotHash: catalog.snapshotHash,
    inputHash: hash(input), requests, complete: !!input.all, observedAt: new Date().toISOString(),
    verification: {status: 'passed', checks: ['selected-identity', 'request-scope', 'response-shape', ...(input.all ? ['pagination-consistency'] : [])]},
    warnings: ['列表查询未逐项调用详情核验归属；服务端未提供分页快照'], data};
}
module.exports = {readPerson, registry};

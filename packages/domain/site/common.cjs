'use strict';
const {id, hash, parseJson} = require('../../core/values.cjs');
const {error} = require('../../core/runs/storage.cjs');
function object(v, name) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw error('INVALID_INPUT', name + ' 必须为对象');
  return v;
}
function keys(v, allowed, name) {
  object(v, name);
  if (Object.keys(v).some(k => !allowed.includes(k))) throw error('INVALID_INPUT', name + ' 含未知字段');
}
function integer(v, fallback, max, name) {
  const n = v === undefined ? fallback : v;
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw error('INVALID_INPUT', name + ' 超出范围');
  return n;
}
function select(input, deps) {
  keys(input, ['target','identity','options'], 'input');
  keys(input.target, ['shId','siteId'], 'target');
  keys(input.identity || {}, ['branchId','adminId'], 'identity');
  const target = {shId:id(input.target.shId), siteId:id(input.target.siteId)};
  const selector = {shId:target.shId};
  for (const [k,v] of Object.entries(input.identity || {})) selector[k] = id(v,k);
  const session = (deps.load || require('../../../shy-api.cjs').loadSession)(selector);
  if (!session) throw error('CREDENTIAL_UNREADABLE','未读取到目标会话；请先检查 Windows 用户与 DPAPI 缓存');
  const identity = {shId:id(session.shId),branchId:id(session.branchId ?? '0'),adminId:id(session.adminId)};
  if (Object.entries(selector).some(([k,v]) => identity[k] !== v)) throw error('SCOPE_MISMATCH','会话身份不匹配');
  if (session.expired) throw error('AUTH_EXPIRED','目标会话已过期');
  return {session, identity, target};
}
function checkScope(row, target, parentId) {
  object(row,'响应记录');
  if (row.shId !== undefined && id(row.shId) !== target.shId) throw error('SCOPE_MISMATCH','响应协会不匹配');
  if (target.siteId !== undefined && row.siteId !== undefined && id(row.siteId) !== target.siteId) throw error('SCOPE_MISMATCH','响应站点不匹配');
  if (parentId !== undefined && row.parentId !== undefined && id(row.parentId) !== parentId) throw error('SCOPE_MISMATCH','响应父级不匹配');
}
module.exports = {id,hash,parseJson,error,keys,integer,object,select,checkScope};

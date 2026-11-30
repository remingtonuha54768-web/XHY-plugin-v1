'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {loadRegistry} = require('../core/registry.cjs');
const {buildRequest} = require('../core/transport/admin-request.cjs');
const {failure} = require('../core/transport/read.cjs');
const {diagnostic} = require('../core/diagnostics.cjs');
const {id, hash} = require('../core/values.cjs');
const {writeNew, replace, read} = require('../core/runs/storage.cjs');
const {acquire, defaultRoot} = require('../core/runs/locks.cjs');
const {send} = require('./album/transport.cjs');
const {loadSession} = require('../../shy-api.cjs');
const {createSessionStore} = require('../../session-store.cjs');
const {chamberSessionDirectory} = require('../../chamber-session-path.cjs');
const {protect} = require('../../credential-protect.cjs');

function expireSession(session) {
  createSessionStore({directory: chamberSessionDirectory(), protect, flat: true}).expire(session);
}

function openAdmin(input, {load = loadSession, expire = expireSession, fetcher, signal} = {}) {
  const identity = {shId: input.target.shId, ...input.identity};
  const session = load(identity);
  if (!session || id(session.shId) !== identity.shId || id(session.branchId ?? '0') !== identity.branchId ||
      id(session.adminId) !== identity.adminId) throw failure('SCOPE_MISMATCH', '缺少与指定目标匹配的普通协会会话', false);
  if (session.expired) throw failure('AUTH_EXPIRED', '指定普通协会会话已过期', false, {exitCode: 3});
  const registry = loadRegistry();
  async function request(spec, payload) {
    const {contractId, method, endpoint, effect} = spec;
    const contract = registry.contracts[contractId];
    const encoding = {get: 'query', form: 'form', json: 'json'}[method];
    if (contract?.path !== endpoint || contract?.encoding !== encoding ||
        contract?.method !== (method === 'get' ? 'GET' : 'POST') ||
        contract.authKind !== 'admin' || contract.effect !== effect) {
      throw failure('CONTRACT_UNRESOLVED', '契约与已登记执行业务不匹配', false);
    }
    registry.validateInput(contractId, payload);
    let pathname = endpoint;
    let params = payload;
    if (spec.pathParameter) {
      const marker = '{' + spec.pathParameter + '}';
      if (!endpoint.includes(marker)) throw failure('CONTRACT_UNRESOLVED', '契约路径参数未登记', false);
      const {[spec.pathParameter]: value, ...rest} = payload;
      pathname = endpoint.replace(marker, id(value, spec.pathParameter));
      params = rest;
    }
    const response = await send(buildRequest(session, method, pathname, params), session, {fetcher, signal, expire});
    if (![0, '0'].includes(response.errno)) throw failure('RESPONSE_INVALID', '响应缺少明确成功状态', true);
    return response.data;
  }
  return {identity, session, expire, request};
}

function newReportPath(file) {
  const out = path.resolve(file);
  const parent = fs.realpathSync(path.dirname(out));
  if ([out, parent].some(name => name.split(/[\\/]/).some(part => ['.git', '.private'].includes(part.toLowerCase())))) {
    throw Error('报告不能保存在凭证或 Git 目录');
  }
  if (fs.existsSync(out)) throw Error('指定报告已存在');
  return out;
}

function lockTarget(namespace, identity, targetId, {lockRoot = defaultRoot()} = {}) {
  fs.mkdirSync(lockRoot, {recursive: true});
  const key = hash({namespace, shId: identity.shId, targetId});
  return acquire(path.join(lockRoot, key + '.lock'));
}

function loadReceipt(file, capabilityId) {
  const report = read(file);
  const allowed = Array.isArray(capabilityId) ? capabilityId : [capabilityId];
  if (report.schemaVersion !== 1 || !allowed.includes(report.capabilityId) ||
      hash({identity: report.identity, plan: report.plan}) !== report.planHash ||
      !['sending', 'accepted', 'rejected', 'verified', 'needsReview'].includes(report.status)) {
    throw Error('写入报告身份或计划摘要无效');
  }
  return report;
}

function receipt(capabilityId, identity, plan, inputSha256) {
  return {schemaVersion: 1, capabilityId, identity, plan, planHash: hash({identity, plan}), inputSha256,
    preparedAt: new Date().toISOString()};
}

async function commit(out, report, submit, write, observe) {
  report.status = submit ? 'sending' : 'preview';
  writeNew(out, report);
  if (!submit) return report;
  try {
    await write();
    report.status = 'accepted';
    replace(out, report);
    const observation = await observe();
    report.after = observation.after;
    if (!observation.verified) throw failure('READBACK_MISMATCH', '回查尚未确认所提交的变更', true);
    report.status = 'verified';
    replace(out, report);
  } catch (error) {
    const rejected = report.status === 'sending' && ['AUTH_EXPIRED', 'VERSION_REQUIRED', 'BUSINESS_REJECTED'].includes(error.code);
    report.status = rejected ? 'rejected' : 'needsReview';
    const {serverMessage, ...details} = diagnostic(error);
    report.error = details;
    replace(out, report);
    const suffix = Number.isSafeInteger(error.errno) ? '，errno=' + error.errno : '';
    throw Object.assign(Error('写入结果为 ' + report.status + suffix + '，请检查原报告并只读回查'), {
      code: error.code, exitCode: error.exitCode || 4
    });
  }
  return report;
}

module.exports = {openAdmin, newReportPath, lockTarget, loadReceipt, receipt, commit};

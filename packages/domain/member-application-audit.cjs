'use strict';
const Ajv = require('ajv/dist/2020').default;
const {query} = require('./member-applications.cjs');
const {id} = require('../core/values.cjs');
const {failure} = require('../core/transport/read.cjs');
const {openAdmin, newReportPath, lockTarget, loadReceipt, receipt, commit} = require('./admin-transaction.cjs');

const capabilityId = 'member.applications.audit';
const audit = {contractId: 'admin.member.applications.audit.v1', method: 'json', endpoint: '/process/audit', effect: 'write'};
const validator = new Ajv({strict: true, ownProperties: true})
  .compile(require('../../plugins/member/module/schemas/applications.audit.input.json'));

function state(value, label) {
  if ((typeof value === 'number' || typeof value === 'string' && /^-?\d+$/.test(value)) && Number.isSafeInteger(Number(value))) return Number(value);
  throw failure('RESPONSE_INVALID', label + '无效', true);
}

async function inspect(client, applyId, deps) {
  const {shId, branchId, adminId} = client.identity;
  const report = await query('detail', {target: {shId}, identity: {branchId, adminId}, args: {applyId}},
    {...deps, load: () => client.session, expire: client.expire});
  const {userApply, processUserBo} = report.result;
  if (userApply.branchId == null || id(userApply.branchId) !== branchId) {
    throw failure('SCOPE_MISMATCH', '申请分会与指定身份不符', true);
  }
  if (processUserBo?.subjectId != null && id(processUserBo.subjectId) !== applyId) {
    throw failure('SCOPE_MISMATCH', '流程主体与申请 ID 不符', true);
  }
  const processId = id(processUserBo?.processId ?? userApply.processId, '申请流程 ID');
  if (userApply.processId != null && id(userApply.processId) !== processId) {
    throw failure('SCOPE_MISMATCH', '申请与流程详情 ID 不符', true);
  }
  const node = processUserBo;
  const next = node?.passNode;
  return {
    applyId, processId,
    auditStatus: state(userApply.auditStatus, '审核状态'), applyStatus: state(userApply.applyStatus, '申请阶段'),
    memberId: id(userApply.memberId ?? '0', '会籍 ID'), deleted: userApply.deleted === true,
    nodeId: node?.nodeId == null ? null : id(node.nodeId, '当前节点 ID'),
    nodeType: node?.nodeType ?? null,
    requiresForm: [node?.formId, node?.formid].some(value => value != null && String(value) !== '' && String(value) !== '0'),
    next: next?.id == null ? null : {id: id(next.id, '通过后的节点 ID'), type: next.type ?? null, sendMessage: next.sendMessage ?? null}
  };
}

function approvalPlan(before, args) {
  if (before.processId !== args.processId || before.nodeId !== args.nodeId || before.next?.id !== args.nextNodeId ||
      before.next.type !== args.nextNodeType || before.next.sendMessage !== args.nextSendsMessage) {
    throw failure('SCOPE_MISMATCH', '申请流程、当前节点或下一节点配置发生变化', false);
  }
  if (before.deleted || before.auditStatus !== 0 || before.applyStatus !== 10 ||
      before.nodeType !== 'operation' || before.memberId !== '0' || before.requiresForm) {
    throw failure('CONTRACT_UNRESOLVED', '本操作只编码待审核、无审核表单的操作节点通过', false);
  }
  return {...args, next: before.next, before};
}

async function observe(client, plan, deps) {
  const after = await inspect(client, plan.applyId, deps);
  const advanced = after.processId === plan.processId && !after.deleted;
  const completed = advanced && after.auditStatus === 1 && after.applyStatus === 99 && after.memberId !== '0' &&
    (after.nodeId === null || after.nodeId === plan.next.id);
  const verified = plan.next.type === 'end'
    ? completed
    : advanced && after.nodeId === plan.next.id && after.auditStatus === 0;
  return {verified, after};
}

async function run(input, outFile, {submit = false, inputSha256, ...deps} = {}) {
  if (!validator(input)) throw Error('入会申请审核输入不符合约定');
  const out = newReportPath(outFile);
  const client = openAdmin(input, deps);
  const {applyId} = input.args;
  const release = submit ? lockTarget(capabilityId, client.identity, applyId, deps) : () => {};
  try {
    const before = await inspect(client, applyId, deps);
    const plan = approvalPlan(before, input.args);
    const report = receipt(capabilityId, client.identity, plan, inputSha256);
    return await commit(out, report, submit,
      () => client.request(audit, {shId: client.identity.shId, userId: client.identity.adminId,
        processId: plan.processId, auditStatus: 1, auditRemark: plan.auditRemark ?? ''}),
      () => observe(client, plan, deps));
  } finally { release(); }
}

async function verify(reportFile, deps) {
  const {identity, plan} = loadReceipt(reportFile, capabilityId);
  const client = openAdmin({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId}}, deps);
  return observe(client, plan, deps);
}

module.exports = {run, verify};

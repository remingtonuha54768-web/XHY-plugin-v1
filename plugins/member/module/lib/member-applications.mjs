// Native member.applications.{list,detail,audit} operations (3 ops).
import {
  POSITIVE_ID,
  adminReadData,
  adminWrite,
  commitJsonReport,
  envelope,
  fail,
  id,
  idOut,
  parseMemberSelector,
  record,
  resolveAssociationIdentity,
  sha256,
} from './member-client.mjs';

function nonNegCount(value, label = '申请计数') {
  if ((typeof value === 'string' && /^\d+$/.test(value)) || typeof value === 'number') {
    const n = Number(value);
    if (Number.isSafeInteger(n) && n >= 0) return n;
  }
  fail(label + '无效', 'CONTRACT_DRIFT');
}

function signedState(value, label) {
  if ((typeof value === 'number' || (typeof value === 'string' && /^-?\d+$/.test(value))) && Number.isSafeInteger(Number(value))) {
    return Number(value);
  }
  fail(label + '无效', 'RESPONSE_INVALID');
}

function normalizeApplication(value) {
  if (!record(value)) fail('申请记录无效', 'CONTRACT_DRIFT');
  const applyId = id(value.id, '申请 ID');
  if (applyId === '0') fail('申请 ID 无效', 'CONTRACT_DRIFT');
  return { ...value, id: applyId };
}

async function fetchApplicationDetail(context, identity, applyId) {
  const data = await adminReadData(context, 'get', '/user_apply_config/getAnswerDetail', {
    shId: identity.shId,
    applyId,
    showAll: true,
  });
  if (!record(data)) fail('申请详情无效', 'CONTRACT_DRIFT');
  const userApply = normalizeApplication(data.userApply);
  if (data.processUserBo != null && !record(data.processUserBo)) fail('申请流程结构无效', 'CONTRACT_DRIFT');
  if ((userApply.shId != null && id(userApply.shId) !== identity.shId) || userApply.id !== applyId) {
    fail('返回的申请 ID 或协会不匹配', 'SCOPE_MISMATCH');
  }
  return { ...data, userApply };
}

function extractAuditSnapshot(identity, applyId, detailData) {
  const { userApply, processUserBo } = detailData;
  if (userApply.branchId == null || id(userApply.branchId) !== identity.branchId) {
    fail('申请分会与指定身份不符', 'SCOPE_MISMATCH');
  }
  if (processUserBo?.subjectId != null && id(processUserBo.subjectId) !== applyId) {
    fail('流程主体与申请 ID 不符', 'SCOPE_MISMATCH');
  }
  const processId = id(processUserBo?.processId ?? userApply.processId, '申请流程 ID');
  if (userApply.processId != null && id(userApply.processId) !== processId) {
    fail('申请与流程详情 ID 不符', 'SCOPE_MISMATCH');
  }
  const next = processUserBo?.passNode;
  return {
    applyId,
    processId,
    auditStatus: signedState(userApply.auditStatus, '审核状态'),
    applyStatus: signedState(userApply.applyStatus, '申请阶段'),
    memberId: id(userApply.memberId ?? '0', '会籍 ID'),
    deleted: userApply.deleted === true,
    nodeId: processUserBo?.nodeId == null ? null : id(processUserBo.nodeId, '当前节点 ID'),
    nodeType: processUserBo?.nodeType ?? null,
    requiresForm: [processUserBo?.formId, processUserBo?.formid].some(v => v != null && String(v) !== '' && String(v) !== '0'),
    next: next?.id == null ? null : { id: id(next.id, '通过后的节点 ID'), type: next.type ?? null, sendMessage: next.sendMessage ?? null },
  };
}

export async function applicationsList(input, _config, context = {}) {
  const sel = parseMemberSelector(input, { requireBranchId: true });
  const a = input.args ?? {};
  if (!record(a)) fail('args 必须为对象');
  const page = a.page ?? 1;
  const limit = a.limit ?? 20;
  const auditStatus = a.auditStatus ?? 0;
  const filterBranch = a.branchId ?? sel.branchId;
  const keyword = a.keyword;
  if (!Number.isSafeInteger(page) || page < 1) fail('args.page 无效');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail('args.limit 无效');
  if (![-1, 0, 1, 2, 3].includes(auditStatus)) fail('args.auditStatus 无效');
  if (typeof filterBranch !== 'string' || !/^(-1|0|[1-9][0-9]{0,19})$/.test(filterBranch)) fail('args.branchId 无效');
  if (sel.branchId !== '0' && filterBranch !== sel.branchId) fail('筛选分会与所选分会身份不符', 'SCOPE_MISMATCH');

  const identity = await resolveAssociationIdentity(context, sel);
  const params = { shId: sel.shId, page, limit, auditStatus, branchId: filterBranch, ...(keyword !== undefined ? { keyword } : {}) };
  const data = await adminReadData(context, 'get', '/apply_user/list', params);
  if (!record(data) || !Array.isArray(data.list)) fail('申请列表无效', 'CONTRACT_DRIFT');
  const rows = data.list.map(normalizeApplication);
  const count = nonNegCount(data.count, '申请列表 count');
  if (rows.length > count || new Set(rows.map(r => r.id)).size !== rows.length) {
    fail('申请列表计数或行 ID 不一致', 'CONTRACT_DRIFT');
  }
  if (rows.some(r => r.shId != null && id(r.shId) !== sel.shId)) fail('返回的申请协会不匹配', 'SCOPE_MISMATCH');
  const normalized = {
    ...data,
    list: rows,
    count,
    ...(data.notAuditCount != null ? { notAuditCount: nonNegCount(data.notAuditCount, '待审核计数') } : {}),
  };
  const summary = {
    page,
    limit,
    auditStatus,
    branchId: filterBranch,
    count,
    rowCount: rows.length,
    ...(normalized.notAuditCount != null ? { notAuditCount: normalized.notAuditCount } : {}),
  };
  const report = {
    schemaVersion: 1,
    capabilityId: 'member.applications.list',
    contractId: 'admin.member.applications.list.v1',
    status: 'complete',
    identity: idOut(identity),
    summary,
    result: normalized,
    observedAt: new Date().toISOString(),
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-applications-list-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.applications.list',
    effect: 'read',
    identity: idOut(identity),
    data: { reportFile, reportSha256, ...summary },
    omitObservedAt: true,
  });
}

export async function applicationsDetail(input, _config, context = {}) {
  const sel = parseMemberSelector(input, { requireBranchId: true });
  const a = input.args;
  if (!record(a) || typeof a.applyId !== 'string' || !POSITIVE_ID.test(a.applyId)) fail('args.applyId 必须为正整数数字字符串');
  const identity = await resolveAssociationIdentity(context, sel);
  const detailData = await fetchApplicationDetail(context, identity, a.applyId);
  const report = {
    schemaVersion: 1,
    capabilityId: 'member.applications.detail',
    contractId: 'admin.member.applications.detail.v1',
    status: 'complete',
    identity: idOut(identity),
    summary: { applyId: a.applyId },
    result: detailData,
    observedAt: new Date().toISOString(),
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-applications-detail-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.applications.detail',
    effect: 'read',
    identity: idOut(identity),
    data: { reportFile, reportSha256, applyId: a.applyId },
    omitObservedAt: true,
  });
}

export async function applicationsAudit(input, _config, context = {}) {
  const sel = parseMemberSelector(input, { requireBranchId: true });
  const a = input.args;
  if (!record(a)) fail('输入缺少 args');
  for (const k of ['applyId', 'processId', 'nodeId', 'nextNodeId']) {
    if (typeof a[k] !== 'string' || !POSITIVE_ID.test(a[k])) fail(`args.${k} 必须为正整数数字字符串`);
  }
  if (typeof a.nextNodeType !== 'string' || !a.nextNodeType) fail('args.nextNodeType 无效');
  if (typeof a.nextSendsMessage !== 'boolean') fail('args.nextSendsMessage 必须为布尔值');

  const identity = await resolveAssociationIdentity(context, sel);
  const beforeDetail = await fetchApplicationDetail(context, identity, a.applyId);
  const before = extractAuditSnapshot(identity, a.applyId, beforeDetail);
  if (before.processId !== a.processId || before.nodeId !== a.nodeId || before.next?.id !== a.nextNodeId ||
    before.next.type !== a.nextNodeType || before.next.sendMessage !== a.nextSendsMessage) {
    fail('申请流程、当前节点或下一节点配置发生变化', 'SCOPE_MISMATCH');
  }
  if (before.deleted || before.auditStatus !== 0 || before.applyStatus !== 10 ||
    before.nodeType !== 'operation' || before.memberId !== '0' || before.requiresForm) {
    fail('本操作只编码待审核、无审核表单的操作节点通过', 'CONTRACT_UNRESOLVED');
  }

  await adminWrite(context, 'json', '/process/audit', {
    shId: sel.shId,
    userId: identity.adminId,
    processId: a.processId,
    auditStatus: 1,
    auditRemark: a.auditRemark ?? '',
  });
  await context.progress?.(1, 2);

  const afterDetail = await fetchApplicationDetail(context, identity, a.applyId);
  const after = extractAuditSnapshot(identity, a.applyId, afterDetail);
  const advanced = after.processId === a.processId && !after.deleted;
  const completed = advanced && after.auditStatus === 1 && after.applyStatus === 99 && after.memberId !== '0' &&
    (after.nodeId === null || after.nodeId === before.next.id);
  const verified = before.next.type === 'end'
    ? completed
    : advanced && after.nodeId === before.next.id && after.auditStatus === 0;
  if (!verified) fail('审核提交后回查未通过', 'READBACK_MISMATCH');

  const report = {
    schemaVersion: 1,
    capabilityId: 'member.applications.audit',
    status: 'verified',
    identity: idOut(identity),
    inputSha256: sha256(Buffer.from(JSON.stringify(input), 'utf8')),
    plan: { ...a, next: before.next, before },
    after,
    verified: true,
    observedAt: new Date().toISOString(),
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-applications-audit-report.json', report);
  await context.progress?.(2, 2);
  return envelope({
    capabilityId: 'member.applications.audit',
    effect: 'write',
    identity: idOut(identity),
    data: {
      applyId: a.applyId,
      processId: a.processId,
      fromNodeId: a.nodeId,
      verified: true,
      reportFile,
      reportSha256,
    },
    omitObservedAt: true,
  });
}

// Native isolated handler for activity.registrations.review.{list,detail,audit.preview} (activity@2.0.0).
import {
  POSITIVE_ID,
  adminReadData,
  commitJsonReport,
  entityId,
  fail,
  id,
  inputHash,
  parseSelector,
  record,
  resolveAssociationIdentity,
  sameId,
} from '../../lib/admin-client.mjs';
import { readRegistrationConfig } from '../../lib/registration-inspect.mjs';

function optionalScope(row, scope) {
  return Object.entries(scope).every(([key, value]) => row[key] == null || sameId(row[key], value));
}

function optionalId(value, label) {
  if (value == null || value === '') return null;
  const normalized = id(value, label);
  return normalized === '0' ? null : normalized;
}

function parseStatus(value) {
  if (value == null || value === '') return null;
  if (!['number', 'string'].includes(typeof value) || !/^-?\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value))) {
    fail('报名申请状态格式无效', 'RESPONSE_INVALID');
  }
  return Number(value);
}

async function readReviewPage(context, identity, { activityId, signUpId }, { page, size, auditStatus, keyword, keyType }) {
  const { shId } = identity;
  const data = await adminReadData(context, 'get', '/signUp/requestList', {
    shId,
    suId: signUpId,
    page,
    size,
    auditStatus: auditStatus === 'all' ? '' : auditStatus,
    keyword,
    keyType,
    type: '',
    feeId: '',
  });
  const total = Number(data?.total);
  if (!record(data) || !Array.isArray(data.list) || !['number', 'string'].includes(typeof data.total) ||
    !/^\d+$/.test(String(data.total)) || !Number.isSafeInteger(total) ||
    data.list.length > Math.min(size, Math.max(0, total - (page - 1) * size))) {
    fail('报名申请分页响应或总数不符', 'RESPONSE_INVALID');
  }
  const ids = new Set();
  for (const row of data.list) {
    if (!record(row) || !sameId(row.suId, signUpId) || !optionalScope(row, { shId, subjectId: activityId, activityId })) {
      fail('报名申请的活动、协会或报名配置不匹配', 'SCOPE_MISMATCH');
    }
    const requestId = entityId(row.requestId, '报名申请 ID');
    if (ids.has(requestId)) fail('分页响应含重复报名申请 ID', 'RESPONSE_INVALID');
    ids.add(requestId);
  }
  return { data, total };
}

async function findRequest(context, identity, scope, requestId) {
  const size = 50;
  const seen = new Set();
  let total;
  for (let page = 1; ; page++) {
    const result = await readReviewPage(context, identity, scope, { page, size, auditStatus: 'all', keyword: '', keyType: 1 });
    if (total !== undefined && result.total !== total) fail('查询过程中申请总数变化', 'RESPONSE_INVALID');
    total = result.total;
    let found;
    for (const row of result.data.list) {
      const rowId = id(row.requestId);
      if (seen.has(rowId)) fail('报名申请在多页中重复出现', 'RESPONSE_INVALID');
      seen.add(rowId);
      if (rowId === requestId) found = row;
    }
    if (found) return { request: found, pageFound: page };
    if (page * size >= total) fail('活动报名列表中找不到指定申请 ID', 'SCOPE_MISMATCH');
    if (result.data.list.length !== size) fail('报名申请分页提前结束', 'RESPONSE_INVALID');
  }
}

function validateDetail(data, scope, request) {
  if (!record(data) || !sameId(data.subjectId, scope.activityId) ||
    !optionalScope(data, { shId: scope.shId, activityId: scope.activityId, suId: scope.signUpId, requestId: scope.requestId })) {
    fail('报名申请详情的活动、协会或申请归属不匹配', 'SCOPE_MISMATCH');
  }
  const fromRequest = optionalId(request.formId, '报名申请表单 ID');
  const formId = optionalId(data.formId, '报名明细表单 ID');
  if (fromRequest !== null && formId !== null && fromRequest !== formId) {
    fail('申请列表及详情的表单不匹配', 'SCOPE_MISMATCH');
  }
  const users = data.signUpUsers ?? [];
  if (!Array.isArray(users)) fail('报名申请详情缺少人员数组', 'RESPONSE_INVALID');
  const seen = new Set();
  for (const row of users) {
    if (!record(row) || !sameId(row.shId, scope.shId) || !sameId(row.suId, scope.signUpId) ||
      !sameId(row.requestId, scope.requestId) || !optionalScope(row, { activityId: scope.activityId })) {
      fail('申请明细人员的协会、活动或报名申请不匹配', 'SCOPE_MISMATCH');
    }
    const rowId = entityId(row.id, '参会报名行 ID');
    if (seen.has(rowId)) fail('申请明细含重复的参会报名行 ID', 'RESPONSE_INVALID');
    seen.add(rowId);
  }
  return {
    formId: formId ?? fromRequest,
    auditStatus: parseStatus(data.auditStatus),
    cancelStatus: parseStatus(data.cancelStatus),
    participantCount: users.length,
  };
}

async function readRequestDetail(context, identity, { activityId, requestId }) {
  const { shId } = identity;
  const { id: signUpId } = await readRegistrationConfig(context, identity, activityId);
  const { request, pageFound } = await findRequest(context, identity, { activityId, signUpId }, requestId);
  const data = await adminReadData(context, 'get', '/signUp/signUpUserList', { shId, requestId });
  const verified = validateDetail(data, { shId, activityId, signUpId, requestId }, request);
  const summary = { activityId, signUpId, requestId, pageFound, ...verified };
  return { summary, request, detail: data };
}

async function emitReviewReport(context, capabilityId, identity, input, summary, result) {
  const report = {
    schemaVersion: 1,
    capabilityId,
    status: 'complete',
    identity,
    inputSha256: inputHash(input),
    summary,
    result,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-registration-review-report.json', report);
  await context.progress?.(1, 1);
  return {
    schemaVersion: 1,
    capabilityId,
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity,
    data: { ...summary, reportFile, reportSha256 },
  };
}

export async function list(input, _config, context = {}) {
  const selector = parseSelector(input);
  const identity = await resolveAssociationIdentity(context, selector);
  const { activityId, page = 1, size = 20, auditStatus = 0, keyword = '', keyType = 1 } = input.args;
  const { id: signUpId } = await readRegistrationConfig(context, identity, activityId);
  const result = await readReviewPage(context, identity, { activityId, signUpId }, { page, size, auditStatus, keyword, keyType });
  const summary = { activityId, signUpId, auditStatus, page, size, total: result.total, rowCount: result.data.list.length };
  return emitReviewReport(context, 'activity.registrations.review.list', identity, input, summary, result.data);
}

export async function detail(input, _config, context = {}) {
  const selector = parseSelector(input);
  const identity = await resolveAssociationIdentity(context, selector);
  const { summary, request, detail: detailData } = await readRequestDetail(context, identity, input.args);
  return emitReviewReport(context, 'activity.registrations.review.detail', identity, input, summary, { request, detail: detailData });
}

async function auditPreview(input, _config, context = {}) {
  const selector = parseSelector(input);
  const identity = await resolveAssociationIdentity(context, selector);
  const { summary, request } = await readRequestDetail(context, identity, input.args);
  if (parseStatus(request.auditStatus) !== summary.auditStatus || parseStatus(request.cancelStatus) !== summary.cancelStatus) {
    fail('申请列表与详情的审核或取消状态不一致', 'RESPONSE_INVALID');
  }
  if (summary.auditStatus !== 0 || summary.cancelStatus === null || summary.cancelStatus === 0) {
    fail('申请当前状态不属于报名待审核', 'SCOPE_MISMATCH');
  }
  const { requestId, auditStatus, note = '' } = input.args;
  if (!POSITIVE_ID.test(requestId) || ![1, -1].includes(auditStatus) || typeof note !== 'string') {
    fail('拟提交表单与已登记的候选契约不匹配', 'CONTRACT_UNRESOLVED');
  }
  const params = { shId: identity.shId, requestId, auditStatus, note };
  const totalFee = request.totalFee == null || request.totalFee === '' ? null : request.totalFee;
  if (totalFee !== null && !(typeof totalFee === 'number' && Number.isFinite(totalFee) && totalFee >= 0) &&
    !(typeof totalFee === 'string' && /^\d+(\.\d+)?$/.test(totalFee))) {
    fail('报名申请金额格式无效', 'RESPONSE_INVALID');
  }
  const warnings = auditStatus === -1 && !note.trim() ? ['驳回备注为空，控制台会提示填写'] : [];
  const fullSummary = {
    ...summary,
    targetAuditStatus: auditStatus,
    totalFee,
    payStatus: parseStatus(request.payStatus),
    refundStatus: parseStatus(request.refundStatus),
  };
  const result = {
    submission: { method: 'POST', path: '/signUp/auditRequest', encoding: 'form', params },
    warnings,
  };
  return emitReviewReport(context, 'activity.registrations.review.audit.preview', identity, input, fullSummary, result);
}

export { auditPreview as 'audit-preview' };

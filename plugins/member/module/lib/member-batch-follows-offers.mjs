// Native member batch (5 ops), follows (5 ops), and offers (7 ops) operations = 17 ops.
import {
  DATE_RE,
  DATETIME_RE,
  DIGITS,
  adminReadData,
  adminWrite,
  checkId,
  commitJsonReport,
  envelope,
  fail,
  idOut,
  parseMemberSelector,
  record,
  resolveAssociationIdentity,
} from './member-client.mjs';

function findFieldValue(data, prop) {
  let found = null;
  const walk = v => {
    if (found !== null || !v || typeof v !== 'object') return;
    if (v.fieldProperty === prop) { found = String(v.answer ?? ''); return; }
    for (const x of Object.values(v)) if (typeof x === 'object') walk(x);
  };
  walk(data);
  if (found === null && typeof data?.[prop] === 'string') found = data[prop];
  return found;
}

function checkIdList(arr, name, max = 20) {
  if (!Array.isArray(arr) || !arr.length || arr.length > max || arr.some(x => typeof x !== 'string' || !DIGITS.test(x))) {
    fail(`${name} 必须为 1–${max} 个数字字符串`);
  }
  return arr;
}

// ── Batch (5 ops) ────────────────────────────────────────────────────────────

export async function batchAllocateAdmin(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a)) fail('输入缺少 args');
  const targetAdminId = checkId(a.targetAdminId, 'args.targetAdminId');
  const memberIds = checkIdList(a.memberIds, 'args.memberIds', 20);
  if (!Array.isArray(a.verifyKeywords) || a.verifyKeywords.length !== memberIds.length || a.verifyKeywords.some(k => typeof k !== 'string' || !k.trim())) {
    fail('args.verifyKeywords 数量必须与 memberIds 一致');
  }
  if (typeof a.expectedAdminName !== 'string' || !a.expectedAdminName.trim()) fail('args.expectedAdminName 不能为空');

  const identity = await resolveAssociationIdentity(context, sel);
  for (let i = 0; i < memberIds.length; i++) {
    const list = await adminReadData(context, 'json', '/user/memberList', {
      shId: sel.shId, page: 1, size: 20, keyword: a.verifyKeywords[i], searchCondition: [],
    });
    const row = (list?.list || []).find(r => String(r.id) === memberIds[i]);
    if (!row) fail('分配前找不到目标会员：' + memberIds[i], 'SCOPE_MISMATCH');
  }
  await adminWrite(context, 'form', '/user/allocateAdmin', {
    shId: sel.shId, adminId: targetAdminId, memberIds: memberIds.join(','),
  });
  const results = [];
  for (let i = 0; i < memberIds.length; i++) {
    const list = await adminReadData(context, 'json', '/user/memberList', {
      shId: sel.shId, page: 1, size: 20, keyword: a.verifyKeywords[i], searchCondition: [],
    });
    const row = (list?.list || []).find(r => String(r.id) === memberIds[i]);
    if (!row || String(row.adminName ?? '') !== a.expectedAdminName) {
      fail('回查 adminName 不符：' + memberIds[i], 'READBACK_MISMATCH');
    }
    results.push({ memberId: memberIds[i], adminName: String(row.adminName) });
  }
  const report = {
    schemaVersion: 1, command: 'allocate', status: 'complete', identity: idOut(identity),
    adminId: targetAdminId, memberIds, expectedAdminName: a.expectedAdminName, results,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-batch-allocate-admin-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.batch.allocate-admin',
    effect: 'write',
    identity: idOut(identity),
    data: { targetAdminId, memberIds, count: memberIds.length, reportFile, reportSha256 },
  });
}

export async function batchDepart(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a)) fail('输入缺少 args');
  const memberIds = checkIdList(a.memberIds, 'args.memberIds', 20);
  if (!Array.isArray(a.verifyKeywords) || a.verifyKeywords.length !== memberIds.length || a.verifyKeywords.some(k => typeof k !== 'string' || !k.trim())) {
    fail('args.verifyKeywords 数量必须与 memberIds 一致');
  }
  const identity = await resolveAssociationIdentity(context, sel);
  for (let i = 0; i < memberIds.length; i++) {
    const list = await adminReadData(context, 'json', '/user/memberList', {
      shId: sel.shId, page: 1, size: 100, keyword: a.verifyKeywords[i], branchId: '0', memberType: '', jobId: '', status: '',
    });
    if (!(list?.list || []).some(r => String(r.id) === memberIds[i])) {
      fail('退会前找不到目标会员（拒绝写入）：' + memberIds[i], 'SCOPE_MISMATCH');
    }
  }
  const payload = memberIds.map(memberId => ({ memberId, shId: sel.shId }));
  await adminWrite(context, 'json', '/user/batchDepart', payload);
  const results = [];
  for (let i = 0; i < memberIds.length; i++) {
    const list = await adminReadData(context, 'json', '/user/memberList', {
      shId: sel.shId, page: 1, size: 100, keyword: a.verifyKeywords[i], branchId: '0', memberType: '', jobId: '', status: '',
    });
    if ((list?.list || []).some(r => String(r.id) === memberIds[i])) {
      fail('退会后会员仍出现在列表：' + memberIds[i], 'READBACK_MISMATCH');
    }
    results.push({ memberId: memberIds[i], verifyKeyword: a.verifyKeywords[i], found: false, count: Number(list?.total ?? list?.count ?? 0) });
  }
  const report = {
    schemaVersion: 1, command: 'depart', status: 'complete', identity: idOut(identity),
    memberIds, count: memberIds.length, results,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-batch-depart-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.batch.depart',
    effect: 'write',
    identity: idOut(identity),
    data: { memberIds, count: memberIds.length, reportFile, reportSha256 },
  });
}

export async function batchExpire(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a)) fail('输入缺少 args');
  const memberIds = checkIdList(a.memberIds, 'args.memberIds', 20);
  if (typeof a.expireTime !== 'string' || !DATE_RE.test(a.expireTime)) fail('args.expireTime 必须为 yyyy-MM-dd');
  const identity = await resolveAssociationIdentity(context, sel);
  const before = [];
  for (const memberId of memberIds) {
    const d = await adminReadData(context, 'get', '/user/memberDetail', { shId: sel.shId, memberId });
    before.push({ memberId, expireTime: findFieldValue(d, 'expireTime') });
  }
  await adminWrite(context, 'form', '/user/updateExpireTime', {
    shId: sel.shId, memberIds: memberIds.join(','), expireTime: a.expireTime,
  });
  const after = [];
  for (const memberId of memberIds) {
    const d = await adminReadData(context, 'get', '/user/memberDetail', { shId: sel.shId, memberId });
    const value = findFieldValue(d, 'expireTime');
    if (value !== a.expireTime) fail(`回查 expireTime 不符：${memberId}=${value}`, 'READBACK_MISMATCH');
    after.push({ memberId, expireTime: value });
  }
  const report = {
    schemaVersion: 1, command: 'update', status: 'complete', identity: idOut(identity),
    memberIds, expireTime: a.expireTime, before, after,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-batch-expire-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.batch.expire',
    effect: 'write',
    identity: idOut(identity),
    data: { memberIds, expireTime: a.expireTime, count: memberIds.length, reportFile, reportSha256 },
  });
}

export async function batchMemberNo(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a)) fail('输入缺少 args');
  const memberIds = checkIdList(a.memberIds, 'args.memberIds', 20);
  const identity = await resolveAssociationIdentity(context, sel);
  const before = [];
  for (const memberId of memberIds) {
    const d = await adminReadData(context, 'get', '/user/memberDetail', { shId: sel.shId, memberId });
    before.push({ memberId, memberNo: String(d?.memberNo ?? '') });
  }
  await adminWrite(context, 'form', '/memberNo/batchGenMemberNo', { shId: sel.shId, memberIds: memberIds.join(',') });
  const after = [];
  for (const memberId of memberIds) {
    const d = await adminReadData(context, 'get', '/user/memberDetail', { shId: sel.shId, memberId });
    const no = String(d?.memberNo ?? '');
    if (!no) fail('回查 memberNo 为空：' + memberId, 'READBACK_MISMATCH');
    after.push({ memberId, memberNo: no });
  }
  const report = {
    schemaVersion: 1, command: 'generate', status: 'complete', identity: idOut(identity),
    memberIds, before, after,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-batch-member-no-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.batch.member-no',
    effect: 'write',
    identity: idOut(identity),
    data: { memberIds, count: memberIds.length, memberNos: after.map(x => x.memberNo), reportFile, reportSha256 },
  });
}

export async function batchPayedTo(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a)) fail('输入缺少 args');
  const memberIds = checkIdList(a.memberIds, 'args.memberIds', 20);
  if (typeof a.payedTo !== 'string' || !DATE_RE.test(a.payedTo)) fail('args.payedTo 必须为 yyyy-MM-dd');
  const identity = await resolveAssociationIdentity(context, sel);
  const before = [];
  for (const memberId of memberIds) {
    const d = await adminReadData(context, 'get', '/user/memberDetail', { shId: sel.shId, memberId });
    before.push({ memberId, payedTo: findFieldValue(d, 'payedTo') });
  }
  await adminWrite(context, 'form', '/user/batchUpdatePayedTo', {
    shId: sel.shId, memberIds: memberIds.join(','), payedTo: a.payedTo,
  });
  const after = [];
  for (const memberId of memberIds) {
    const d = await adminReadData(context, 'get', '/user/memberDetail', { shId: sel.shId, memberId });
    const value = findFieldValue(d, 'payedTo');
    if (!String(value ?? '').startsWith(a.payedTo)) fail(`回查 payedTo 不符：${memberId}=${value}`, 'READBACK_MISMATCH');
    after.push({ memberId, payedTo: value });
  }
  const report = {
    schemaVersion: 1, command: 'update', status: 'complete', identity: idOut(identity),
    memberIds, payedTo: a.payedTo, before, after,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-batch-payed-to-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.batch.payed-to',
    effect: 'write',
    identity: idOut(identity),
    data: { memberIds, payedTo: a.payedTo, count: memberIds.length, reportFile, reportSha256 },
  });
}

// ── Follows (5 ops) ──────────────────────────────────────────────────────────

export async function followsTypesList(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const identity = await resolveAssociationIdentity(context, sel);
  const data = await adminReadData(context, 'get', '/memberFollow/type/list', {
    shId: sel.shId, page: 1, size: 1000, isOpen: true,
  });
  if (!record(data) || !Array.isArray(data.list)) fail('跟进类型响应缺少 data.list', 'RESPONSE_INVALID');
  const total = Number(data.total);
  if (!Number.isSafeInteger(total) || total < 0) fail('跟进类型 total 无效', 'RESPONSE_INVALID');
  const types = data.list.map(row => ({
    id: String(row.id),
    typeName: String(row.typeName ?? ''),
    typeCode: row.typeCode === undefined ? null : String(row.typeCode),
    formId: String(row.formId ?? ''),
    isOpen: !!row.isOpen,
  }));
  const report = { schemaVersion: 1, command: 'list', status: 'complete', identity: idOut(identity), total, types };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-follow-types-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.follows.types.list',
    effect: 'read',
    identity: idOut(identity),
    data: { total, typeCount: types.length, types, reportFile, reportSha256 },
  });
}

export async function followsList(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args ?? {};
  if (!record(a)) fail('args 必须为对象');
  const page = a.page ?? 1;
  const size = a.size ?? 20;
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) fail('args.page 无效');
  if (!Number.isSafeInteger(size) || size < 1 || size > 20) fail('args.size 必须为 1–20');
  const identity = await resolveAssociationIdentity(context, sel);
  const data = await adminReadData(context, 'get', '/memberFollow/list', { shId: sel.shId, page, size });
  if (!record(data) || !Array.isArray(data.list)) fail('跟进记录响应缺少 data.list', 'RESPONSE_INVALID');
  const total = Number(data.total);
  if (!Number.isSafeInteger(total) || total < 0) fail('跟进记录 total 无效', 'RESPONSE_INVALID');
  const records = data.list.map(row => ({
    id: String(row.id),
    typeName: String(row.typeName ?? ''),
    typeId: String(row.typeId ?? ''),
    note: String(row.note ?? ''),
    adminName: String(row.adminName ?? ''),
    companyName: String(row.companyName ?? ''),
    userName: String(row.userName ?? ''),
    publishTime: String(row.publishTime ?? ''),
    createTime: String(row.createTime ?? ''),
  }));
  const report = { schemaVersion: 1, command: 'list', status: 'complete', identity: idOut(identity), page, size, total, records };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-follows-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.follows.list',
    effect: 'read',
    identity: idOut(identity),
    data: { page, size, total, recordCount: records.length, records, reportFile, reportSha256 },
  });
}

export async function followsCreate(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a)) fail('输入缺少 args');
  const memberId = checkId(a.memberId, 'args.memberId');
  const typeId = checkId(a.typeId, 'args.typeId');
  const formId = checkId(a.formId, 'args.formId');
  if (typeof a.publishTime !== 'string' || !DATETIME_RE.test(a.publishTime)) fail('args.publishTime 格式无效');
  if (typeof a.adminName !== 'string' || !a.adminName.trim()) fail('args.adminName 不能为空');

  const identity = await resolveAssociationIdentity(context, sel);
  const before = await adminReadData(context, 'get', '/memberFollow/list', { shId: sel.shId, page: 1, size: 20 });
  const beforeIds = new Set((before?.list || []).map(r => String(r.id)));
  const totalBefore = Number(before?.total ?? 0);

  await adminWrite(context, 'json', '/memberFollow/createByMember', {
    shId: sel.shId,
    memberIds: [memberId],
    publishTime: a.publishTime,
    typeId,
    adminName: a.adminName,
    adminId: identity.adminId,
    formId,
    answers: { shId: sel.shId, subjectId: '0', subjectType: 8, answers: [] },
  });
  const after = await adminReadData(context, 'get', '/memberFollow/list', { shId: sel.shId, page: 1, size: 20 });
  const candidates = (after?.list || []).filter(r =>
    String(r.typeId) === typeId && String(r.publishTime) === a.publishTime && !beforeIds.has(String(r.id))
  );
  if (!candidates.length) fail('新建后未定位到新跟进记录', 'READBACK_MISMATCH');
  candidates.sort((x, y) => {
    const yi = BigInt(String(y.id));
    const xi = BigInt(String(x.id));
    return yi > xi ? 1 : yi < xi ? -1 : 0;
  });
  const row = candidates[0];
  const followId = String(row.id);
  const totalAfter = Number(after?.total ?? 0);
  const report = {
    schemaVersion: 1, command: 'create', status: 'complete', identity: idOut(identity),
    memberId, typeId, formId, publishTime: a.publishTime, adminName: a.adminName,
    followId, subjectId: String(row.subjectId ?? ''), totalBefore, totalAfter,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-follow-create-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.follows.create',
    effect: 'write',
    identity: idOut(identity),
    data: { followId, memberId, typeId, totalBefore, totalAfter, reportFile, reportSha256 },
  });
}

export async function followsUpdate(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a)) fail('输入缺少 args');
  const followId = checkId(a.followId, 'args.followId');
  const typeId = checkId(a.typeId, 'args.typeId');
  const formId = checkId(a.formId, 'args.formId');
  if (typeof a.publishTime !== 'string' || !DATETIME_RE.test(a.publishTime)) fail('args.publishTime 格式无效');
  if (typeof a.adminName !== 'string' || !a.adminName.trim()) fail('args.adminName 不能为空');

  const identity = await resolveAssociationIdentity(context, sel);
  const before = await adminReadData(context, 'get', '/memberFollow/list', { shId: sel.shId, page: 1, size: 20 });
  const row = (before?.list || []).find(r => String(r.id) === followId);
  if (!row) fail('目标跟进不在第一页，拒绝更新', 'SCOPE_MISMATCH');
  await adminWrite(context, 'json', '/memberFollow/update', {
    id: followId,
    shId: sel.shId,
    publishTime: a.publishTime,
    typeId,
    adminName: a.adminName,
    adminId: identity.adminId,
    formId,
    answers: { shId: sel.shId, subjectId: '0', subjectType: 8, answers: [] },
  });
  const after = await adminReadData(context, 'get', '/memberFollow/list', { shId: sel.shId, page: 1, size: 20 });
  const afterRow = (after?.list || []).find(r => String(r.id) === followId);
  if (!afterRow || String(afterRow.publishTime) !== a.publishTime) fail('回查发布时间不符', 'READBACK_MISMATCH');
  const beforePublishTime = String(row.publishTime ?? '');
  const afterPublishTime = String(afterRow.publishTime ?? '');
  const report = {
    schemaVersion: 1, command: 'update', status: 'complete', identity: idOut(identity),
    followId, typeId, formId, before: { publishTime: beforePublishTime }, after: { publishTime: afterPublishTime },
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-follow-update-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.follows.update',
    effect: 'write',
    identity: idOut(identity),
    data: { followId, beforePublishTime, afterPublishTime, reportFile, reportSha256 },
  });
}

export async function followsDelete(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a)) fail('输入缺少 args');
  const followId = checkId(a.followId, 'args.followId');
  const identity = await resolveAssociationIdentity(context, sel);
  const before = await adminReadData(context, 'get', '/memberFollow/list', { shId: sel.shId, page: 1, size: 20 });
  if (!(before?.list || []).some(r => String(r.id) === followId)) fail('目标跟进不在第一页，拒绝删除', 'SCOPE_MISMATCH');
  const totalBefore = Number(before?.total ?? 0);
  await adminWrite(context, 'form', '/memberFollow/delete', { shId: sel.shId, id: followId });
  const after = await adminReadData(context, 'get', '/memberFollow/list', { shId: sel.shId, page: 1, size: 20 });
  if ((after?.list || []).some(r => String(r.id) === followId)) fail('删除后记录仍在第一页', 'READBACK_MISMATCH');
  const totalAfter = Number(after?.total ?? 0);
  const report = {
    schemaVersion: 1, command: 'remove', status: 'complete', identity: idOut(identity),
    followId, totalBefore, totalAfter, deleted: true,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-follow-delete-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.follows.delete',
    effect: 'write',
    identity: idOut(identity),
    data: { followId, totalBefore, totalAfter, reportFile, reportSha256 },
  });
}

// ── Offers (7 ops) ───────────────────────────────────────────────────────────

export async function offersList(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args ?? {};
  if (!record(a)) fail('args 必须为对象');
  const page = a.page ?? 1;
  const limit = a.limit ?? 20;
  const keyword = a.keyword ?? '';
  if (!Number.isSafeInteger(page) || page < 1) fail('args.page 必须为正整数');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) fail('args.limit 必须为 1–50');
  if (typeof keyword !== 'string' || keyword.length > 100) fail('args.keyword 超长');

  const identity = await resolveAssociationIdentity(context, sel);
  const data = await adminReadData(context, 'json', '/memberOffer/offerList', {
    shId: sel.shId, page, limit, keyword, branchId: '0', offerStatus: '', offerSource: '', jobId: '', memberType: 1,
  });
  if (!record(data) || !Array.isArray(data.list)) fail('任职列表缺少 data.list', 'RESPONSE_INVALID');
  const total = Number(data.total);
  if (!Number.isSafeInteger(total) || total < 0) fail('任职列表 total 无效', 'RESPONSE_INVALID');
  const report = {
    schemaVersion: 1, command: 'list', status: 'complete', identity: idOut(identity),
    data: { page, limit, keyword, total, list: data.list },
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-offers-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.offers.list',
    effect: 'read',
    identity: idOut(identity),
    data: { page, limit, total, listCount: data.list.length, list: data.list.slice(0, 50), reportFile, reportSha256 },
  });
}

export async function offersDetail(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a)) fail('输入缺少 args');
  const offerId = checkId(a.offerId, 'args.offerId');
  const identity = await resolveAssociationIdentity(context, sel);
  const data = await adminReadData(context, 'get', '/memberOffer/offerDetail', { shId: sel.shId, offerId });
  if (!record(data)) fail('任职详情必须为对象', 'RESPONSE_INVALID');
  const report = { schemaVersion: 1, command: 'detail', status: 'complete', identity: idOut(identity), offerId, data };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-offer-detail-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.offers.detail',
    effect: 'read',
    identity: idOut(identity),
    data: {
      offerId,
      userId: data.userId ?? null,
      memberId: data.memberId ?? null,
      memberNo: String(data.memberNo ?? ''),
      formPageCount: Array.isArray(data.formPages) ? data.formPages.length : 0,
      reportFile,
      reportSha256,
    },
  });
}

export async function offersQuickCreate(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a)) fail('输入缺少 args');
  const memberId = checkId(a.memberId, 'args.memberId');
  const jobId = checkId(a.jobId, 'args.jobId');
  const identity = await resolveAssociationIdentity(context, sel);
  const member = await adminReadData(context, 'get', '/user/memberDetail', { shId: sel.shId, memberId });
  if (Number(member?.memberType) !== 1) fail('仅个人会员可快捷添加任职');
  const jobs = await adminReadData(context, 'get', '/job/listV2', { shId: sel.shId, branchId: sel.branchId, type: 2 });
  if (!(jobs?.list || []).some(j => String(j.id) === jobId)) fail('jobId 不在职务列表');

  const created = await adminWrite(context, 'form', '/memberOffer/quickAddOffer', {
    shId: sel.shId, memberId, branchId: sel.branchId, jobId,
  });
  const offerId = String(created.data ?? '');
  if (!DIGITS.test(offerId)) fail('快速添加未返回 offerId', 'RESPONSE_INVALID');
  const detail = await adminReadData(context, 'get', '/memberOffer/offerDetail', { shId: sel.shId, offerId });
  if (String(detail?.memberId) !== memberId) fail('回查任职会员不符', 'READBACK_MISMATCH');
  const report = {
    schemaVersion: 1, command: 'create', status: 'complete', identity: idOut(identity),
    offerId, memberId, jobId, offerSource: String(detail?.offerSource ?? ''),
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-offer-quick-create-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.offers.quick.create',
    effect: 'write',
    identity: idOut(identity),
    data: { offerId, memberId, jobId, reportFile, reportSha256 },
  });
}

export async function offersDepart(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a)) fail('输入缺少 args');
  const offerId = checkId(a.offerId, 'args.offerId');
  if (typeof a.departTime !== 'string' || !DATE_RE.test(a.departTime)) fail('args.departTime 必须为 yyyy-MM-dd');
  if (typeof a.note !== 'string' || a.note.length > 500) fail('args.note 超长');
  if (typeof a.verifyKeyword !== 'string' || !a.verifyKeyword.trim()) fail('args.verifyKeyword 不能为空');

  const identity = await resolveAssociationIdentity(context, sel);
  const before = await adminReadData(context, 'get', '/memberOffer/offerDetail', { shId: sel.shId, offerId });
  if (!record(before)) fail('读取任职详情失败');
  await adminWrite(context, 'form', '/memberOffer/offerDepart', {
    shId: sel.shId, offerId, departTime: a.departTime, note: a.note, attachment: '',
  });
  const list = await adminReadData(context, 'json', '/memberOffer/offerList', {
    shId: sel.shId, page: 1, limit: 20, keyword: a.verifyKeyword,
  });
  const row = (list?.list || []).find(r => String(r.offerId) === offerId);
  if (!row || Number(row.offerStatus) !== 0) fail('回查 offerStatus 不是 0', 'READBACK_MISMATCH');
  const memberId = String(before.memberId ?? '');
  const jobName = String(before.jobName ?? '');
  const report = {
    schemaVersion: 1, command: 'depart', status: 'complete', identity: idOut(identity),
    offerId, memberId, jobName, departTime: a.departTime, note: a.note,
    before: { offerStatus: 1 }, after: { offerStatus: 0 },
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-offer-depart-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.offers.depart',
    effect: 'write',
    identity: idOut(identity),
    data: { offerId, memberId, jobName, offerStatusBefore: 1, offerStatusAfter: 0, reportFile, reportSha256 },
  });
}

export async function offersBatchDepart(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a)) fail('输入缺少 args');
  const offerIds = checkIdList(a.offerIds, 'args.offerIds', 20);
  if (typeof a.departTime !== 'string' || !DATE_RE.test(a.departTime)) fail('args.departTime 必须为 yyyy-MM-dd');
  const note = a.note ?? '';
  if (typeof note !== 'string' || note.length > 500) fail('args.note 超长');

  const identity = await resolveAssociationIdentity(context, sel);
  for (const offerId of offerIds) {
    const d = await adminReadData(context, 'get', '/memberOffer/offerDetail', { shId: sel.shId, offerId });
    if (!record(d)) fail('离任前核对任职失败：' + offerId, 'SCOPE_MISMATCH');
  }
  await adminWrite(context, 'json', '/memberOffer/batchOfferDepart', {
    shId: sel.shId, offerIds, departTime: a.departTime, note, attachment: '',
  });
  const list = await adminReadData(context, 'json', '/memberOffer/offerList', { shId: sel.shId, page: 1, limit: 100 });
  const rows = list?.list || [];
  const missing = offerIds.filter(oid => {
    const r = rows.find(x => String(x.offerId) === oid);
    return !r || Number(r.offerStatus) !== 0;
  });
  if (missing.length) fail('以下任职未离任或不在回查页：' + missing.join(','), 'READBACK_MISMATCH');
  const report = {
    schemaVersion: 1, command: 'depart', status: 'complete', identity: idOut(identity),
    offerIds, count: offerIds.length, departTime: a.departTime, note,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-offer-batch-depart-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.offers.batch.depart',
    effect: 'write',
    identity: idOut(identity),
    data: { offerIds, count: offerIds.length, reportFile, reportSha256 },
  });
}

export async function offersDelete(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a)) fail('输入缺少 args');
  const offerId = checkId(a.offerId, 'args.offerId');
  const identity = await resolveAssociationIdentity(context, sel);
  const before = await adminReadData(context, 'get', '/memberOffer/offerDetail', { shId: sel.shId, offerId });
  if (!record(before)) fail('读取任职详情失败');
  const listBefore = await adminReadData(context, 'json', '/memberOffer/offerList', { shId: sel.shId, page: 1, limit: 100 });
  const totalBefore = Number(listBefore?.total ?? 0);

  await adminWrite(context, 'form', '/memberOffer/deleteOffer', { shId: sel.shId, offerId });
  // Verify absence via offerList (always errno=0) to avoid revoking ServiceBroker grant on a 404 detail probe
  const listAfter = await adminReadData(context, 'json', '/memberOffer/offerList', { shId: sel.shId, page: 1, limit: 100 });
  const totalAfter = Number(listAfter?.total ?? 0);
  if ((listAfter?.list || []).some(r => String(r.offerId) === offerId)) {
    fail('删除后目标任职仍出现在列表中：' + offerId, 'READBACK_MISMATCH');
  }
  const memberId = String(before.memberId ?? '');
  const jobName = String(before.jobName ?? '');
  const afterErrno = -1;
  const report = {
    schemaVersion: 1, command: 'remove', status: 'complete', identity: idOut(identity),
    offerId, memberId, jobName, deleted: true, afterErrno, totalBefore, totalAfter,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-offer-delete-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.offers.delete',
    effect: 'write',
    identity: idOut(identity),
    data: { offerId, memberId, jobName, deleted: true, afterErrno, reportFile, reportSha256 },
  });
}

export async function offersTransfer(input, _config, context = {}) {
  const sel = parseMemberSelector(input);
  const a = input.args;
  if (!record(a)) fail('输入缺少 args');
  const offerIds = checkIdList(a.offerIds, 'args.offerIds', 20);
  const jobIds = checkIdList(a.jobIds, 'args.jobIds', 5);
  const targetBranchId = checkId(a.targetBranchId, 'args.targetBranchId');

  const identity = await resolveAssociationIdentity(context, sel);
  const listBefore = await adminReadData(context, 'json', '/memberOffer/offerList', { shId: sel.shId, page: 1, limit: 100 });
  const rowsBefore = listBefore?.list || [];
  const jobs = await adminReadData(context, 'get', '/job/listV2', { shId: sel.shId, branchId: sel.branchId, type: 2 });
  const targetJobs = jobs?.list || [];
  const targetNames = jobIds.map(jid => String((targetJobs.find(j => String(j.id) === jid) || {}).jobName || ''));
  if (targetNames.some(n => !n)) fail('目标 jobId 不在职务列表');

  await adminWrite(context, 'form', '/user/batchTransferMember', {
    shId: sel.shId, offerIds: offerIds.join(','), branchId: targetBranchId, jobIds: jobIds.join(','), transferType: 2,
  });
  const listAfter = await adminReadData(context, 'json', '/memberOffer/offerList', { shId: sel.shId, page: 1, limit: 100 });
  const rowsAfter = listAfter?.list || [];
  const transitions = [];
  for (const oid of offerIds) {
    const after = rowsAfter.find(r => String(r.offerId) === oid);
    if (!after || !targetNames.includes(String(after.jobName))) fail('任职回查职务不符：' + oid, 'READBACK_MISMATCH');
    const before = rowsBefore.find(r => String(r.offerId) === oid);
    transitions.push({
      offerId: oid,
      beforeJobName: String(before?.jobName ?? ''),
      beforeJobId: String(before?.jobId ?? ''),
      afterJobName: String(after.jobName ?? ''),
      afterJobId: String(after.jobId ?? ''),
    });
  }
  const report = {
    schemaVersion: 1, command: 'transfer', status: 'complete', identity: idOut(identity),
    offerIds, branchId: targetBranchId, jobIds, transitions,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'member-offer-transfer-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'member.offers.transfer',
    effect: 'write',
    identity: idOut(identity),
    data: { offerIds, count: transitions.length, transitions, reportFile, reportSha256 },
  });
}

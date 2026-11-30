// Shared native ServiceBroker client for article@2.0.0 handlers (zero credentials, zero legacy CLIs).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const DIGITS = /^[0-9]{1,20}$/;

export function invalid(message) {
  throw new Error(message);
}

export function checkId(value, name) {
  if (typeof value !== 'string' || !DIGITS.test(value)) {
    invalid(name + ' 必须为 1–20 位数字字符串');
  }
  return value;
}

export function nowShanghai() {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date());
}

export function parseSelector(input, { requireAdminId = true } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('输入必须为对象');
  if (!input.target || typeof input.target !== 'object' || Array.isArray(input.target)) invalid('输入缺少 target');
  const shId = checkId(input.target.shId, 'target.shId');
  const rawBranch = input.target.branchId ?? input.identity?.branchId;
  const branchId = rawBranch === undefined ? '0' : checkId(rawBranch, 'branchId');
  if (requireAdminId) {
    if (!input.identity || typeof input.identity !== 'object' || Array.isArray(input.identity)) invalid('输入缺少 identity');
    const adminId = checkId(input.identity.adminId, 'identity.adminId');
    for (const key of Object.keys(input.identity)) {
      if (key !== 'adminId' && key !== 'branchId') invalid('identity 含未知字段：' + key);
    }
    return { shId, branchId, adminId };
  }
  const adminId = input.identity?.adminId !== undefined ? checkId(input.identity.adminId, 'identity.adminId') : undefined;
  return { shId, branchId, adminId };
}

let effectCounter = 0;

function findGrant(context, iface) {
  const grant = Array.isArray(context?.services) ? context.services.find(s => s.interface === iface) : undefined;
  if (!grant || typeof context?.service !== 'function') invalid('缺少受控平台服务授权：' + iface);
  return grant.serviceHandle;
}

async function callService(context, iface, payload, effectId) {
  const handle = findGrant(context, iface);
  const reply = effectId !== undefined
    ? await context.service(handle, payload, effectId)
    : await context.service(handle, payload);
  return reply && typeof reply === 'object' && 'output' in reply ? reply.output : reply;
}

export function hasServiceGrant(context, iface) {
  return Boolean(
    Array.isArray(context?.services) &&
    context.services.some(s => s.interface === iface) &&
    typeof context?.service === 'function'
  );
}

export async function adminLedger(context, payload) {
  return callService(context, 'xhy.admin.ledger/v1', payload);
}

function nextEffectId(prefix, key = '') {
  effectCounter += 1;
  const tag = crypto.createHash('sha256').update(`${prefix}:${key}:${effectCounter}`).digest('hex').slice(0, 12);
  return `${prefix}-${effectCounter}-${tag}`;
}

export async function resolveAssociationIdentity(context, expected) {
  const res = await callService(context, 'xhy.identity/v1', {});
  const shId = checkId(String(res?.shId ?? ''), 'identity.shId');
  const branchId = checkId(String(res?.branchId ?? '0'), 'identity.branchId');
  const adminId = checkId(String(res?.adminId ?? ''), 'identity.adminId');
  if (shId !== expected.shId) invalid('服务身份 shId 与目标不一致');
  if (expected.branchId !== undefined && branchId !== expected.branchId) invalid('服务身份 branchId 与目标不一致');
  if (expected.adminId !== undefined && adminId !== expected.adminId) invalid('服务身份 adminId 与目标不一致');
  return {
    shId,
    branchId,
    adminId,
    chamberName: typeof res?.chamberName === 'string' ? res.chamberName : '',
  };
}

export async function adminReadRaw(context, method, apiPath, params = {}, { timeoutMs = 60000, allowedErrnos } = {}) {
  const payload = {
    method,
    path: apiPath,
    params,
    timeoutMs,
    ...(Array.isArray(allowedErrnos) && allowedErrnos.length ? { allowedErrnos } : {}),
  };
  return callService(context, 'xhy.admin.read/v1', payload);
}

function isErrnoZero(res) {
  return Boolean(res && (res.errno === 0 || res.errno === '0'));
}

export async function adminRead(context, method, apiPath, params = {}, timeoutMs = 60000) {
  const res = await adminReadRaw(context, method, apiPath, params, { timeoutMs });
  if (!isErrnoZero(res)) {
    invalid(`读取接口 ${apiPath} 失败：` + String(res?.errmsg ?? 'errno=' + res?.errno));
  }
  return res;
}

export async function adminWrite(context, method, apiPath, params = {}, timeoutMs = 60000) {
  const effectId = nextEffectId('article-write', apiPath);
  const res = await callService(context, 'xhy.admin.write/v1', { method, path: apiPath, params, timeoutMs }, effectId);
  if (!isErrnoZero(res)) {
    invalid(`写入接口 ${apiPath} 失败：` + String(res?.errmsg ?? 'errno=' + res?.errno));
  }
  return res;
}

export async function adminUploadCos(context, { filePath, typeName, contentType, fileName, registerCosInfo = false, timeoutMs = 180000 }) {
  const resolved = path.resolve(filePath);
  const effectId = nextEffectId('article-upload', `${typeName}:${fileName || path.basename(resolved)}`);
  const res = await callService(
    context,
    'xhy.admin.upload/v1',
    {
      kind: 'cos',
      filePath: resolved,
      typeName,
      contentType,
      ...(fileName ? { fileName } : {}),
      registerCosInfo,
      timeoutMs,
    },
    effectId
  );
  if (!res || typeof res.url !== 'string' || !/^https:\/\//.test(res.url)) {
    invalid(`COS 上传失败（${typeName}）：未返回有效 https 地址`);
  }
  return res;
}

export async function commitJsonReport(context, filename, payload) {
  const work = process.cwd();
  const reportFile = path.join(work, filename);
  if (fs.existsSync(reportFile)) invalid('报告文件已存在，拒绝覆盖：' + filename);
  const bytes = Buffer.from(JSON.stringify(payload, null, 2) + '\n', 'utf8');
  const fd = fs.openSync(reportFile, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  const reportSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  if (typeof context?.artifact === 'function') {
    await context.artifact({ path: filename, sha256: reportSha256, bytes: bytes.length, mediaType: 'application/json' });
  }
  return { reportFile, reportSha256, bytes };
}

export async function readArticleDetail(context, identity, articleId) {
  const res = await adminRead(context, 'get', `/infoApp/article/${articleId}/detail`, {
    shId: identity.shId,
    branchId: identity.branchId,
    id: articleId,
  });
  const data = res.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    invalid('文章详情响应必须为对象：' + articleId);
  }
  if (String(data.id) !== String(articleId)) {
    invalid('文章详情 ID 不符：' + articleId);
  }
  return data;
}

export async function listArticlesPage(context, identity, { page = 1, size = 20, keyword, publishStatus, categorySn, tagId } = {}) {
  const params = { shId: identity.shId, branchId: identity.branchId, page, size };
  if (keyword !== undefined && keyword !== '') params.keyword = keyword;
  if (publishStatus !== undefined) params.publishStatus = publishStatus;
  if (categorySn !== undefined) params.categorySn = categorySn;
  if (tagId !== undefined) params.tagId = tagId;
  const res = await adminRead(context, 'json', '/infoApp/article/list', params);
  let data = res.data;
  if (data == null) data = { count: 0, list: [] };
  if (!data || (!Array.isArray(data.list) && Number(data.count) !== 0)) {
    invalid('文章列表响应缺少 data.list');
  }
  const list = Array.isArray(data.list) ? data.list : [];
  const count = Number(data.count);
  if (!Number.isSafeInteger(count) || count < 0) invalid('文章列表 count 无效');
  return { count, list };
}

export function walkCategoriesTree(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.flatMap(x => [x, ...walkCategoriesTree(x?.list || x?.children || x?.childList || [])]);
}

export async function readArticleCategoriesFlat(context, identity) {
  const res = await adminRead(context, 'get', '/infoApp/category/articleCategories', { shId: identity.shId });
  const raw = Array.isArray(res.data) ? res.data : (res.data?.list || []);
  return walkCategoriesTree(raw);
}

export async function readCategoryListNormalized(context, identity) {
  const res = await adminRead(context, 'get', '/infoApp/category/categoryList', { shId: identity.shId });
  const data = res.data;
  if (!Array.isArray(data)) invalid('栏目树响应必须为数组');
  const rows = [];
  function walk(list, parent = []) {
    for (const v of list) {
      if (v.shId !== undefined && String(v.shId) !== identity.shId) {
        invalid('栏目不属于目标协会');
      }
      if (String(v.branchId ?? '0') !== identity.branchId) continue;
      rows.push({
        id: checkId(String(v.id), 'category.id'),
        categorySn: checkId(String(v.categorySn), 'category.categorySn'),
        name: String(v.categoryName ?? ''),
        path: [...parent, String(v.categoryName ?? '')],
        leaf: !(Array.isArray(v.list) && v.list.length > 0),
      });
      if (Array.isArray(v.list) && v.list.length) {
        walk(v.list, [...parent, String(v.categoryName ?? '')]);
      }
    }
  }
  walk(data);
  return rows;
}

export function buildArticleUpdatePayload(identity, current, overrides = {}) {
  return {
    id: current.id,
    shId: identity.shId,
    title: overrides.title !== undefined ? overrides.title : current.title,
    categoryIds: overrides.categoryIds !== undefined
      ? overrides.categoryIds
      : (Array.isArray(current.categoryIds) ? current.categoryIds : []),
    publishStatus: overrides.publishStatus !== undefined ? overrides.publishStatus : current.publishStatus,
    contentUrl: overrides.contentUrl !== undefined ? overrides.contentUrl : (current.contentUrl ?? ''),
    publishTime: overrides.publishTime !== undefined ? overrides.publishTime : (current.publishTime ?? ''),
    source: current.source ?? '',
    foreword: overrides.foreword !== undefined ? String(overrides.foreword) : (current.foreword ?? ''),
    visible: current.visible ?? 3,
    showViews: Boolean(current.showViews),
    openOuterLink: Boolean(current.openOuterLink),
    minaShowH5: Boolean(current.minaShowH5),
    thumbImg: current.thumbImg ?? '',
    isTop: current.isTop ?? 0,
    branchId: identity.branchId,
  };
}

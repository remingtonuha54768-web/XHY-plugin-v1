// Native site.inspect implementation (zero legacy CLIs, zero credentials).
import {
  DIGITS,
  adminReadData,
  checkScope,
  commitJsonReport,
  envelope,
  fail,
  hash,
  id,
  integer,
  keys,
  object,
  parseSiteSelector,
  record,
  resolveAssociationIdentity,
} from './site-client.mjs';

const READ_SPECS = Object.freeze({
  sites: ['get', '/infoApp/web/domainSites', ['shId']],
  modules: ['get', '/infoApp/web/getModules', ['shId', 'siteId', 'parentId']],
  global: ['get', '/infoApp/web/globalSetting', ['shId', 'siteId']],
  head: ['get', '/infoApp/web/headSetting', ['shId', 'siteId']],
  foot: ['get', '/infoApp/web/footSetting', ['shId', 'siteId']],
  navigation: ['get', '/infoApp/web/navBars', ['shId', 'siteId']],
  categories: ['get', '/infoApp/category/articleCategories', ['shId']],
  children: ['get', '/infoApp/category/parent_list', ['shId', 'parentSn']],
  slides: ['get', '/infoApp/homeSlide/list', ['shId', 'page', 'limit', 'slideType']],
  articles: ['json', '/infoApp/article/list', ['shId', 'categorySn', 'page', 'size', 'publishStatus']],
});

function array(v) {
  if (!Array.isArray(v)) fail('预期数组响应', 'CONTRACT_DRIFT');
  return v;
}

export function normalizeInspectOptions(v = {}) {
  keys(v, ['maxModules', 'maxCategories', 'maxDepth', 'pageSize', 'maxPages', 'contentCategories', 'includeCategories', 'includeSlides'], 'options');
  for (const k of ['includeCategories', 'includeSlides']) {
    if (v[k] !== undefined && typeof v[k] !== 'boolean') fail(k + '需要布尔值', 'INVALID_INPUT');
  }
  if (v.contentCategories !== undefined && (!Array.isArray(v.contentCategories) || v.contentCategories.length > 50)) {
    fail('contentCategories 最多50个栏目', 'INVALID_INPUT');
  }
  const categories = (v.contentCategories || []).map(x => id(x));
  if (new Set(categories).size !== categories.length) fail('栏目不可重复', 'INVALID_INPUT');
  if (v.includeCategories === false && categories.length) fail('内容查询需要栏目盘点', 'INVALID_INPUT');
  return {
    includeCategories: v.includeCategories !== false,
    includeSlides: v.includeSlides !== false,
    maxModules: integer(v.maxModules, 300, 2000, 'maxModules'),
    maxCategories: integer(v.maxCategories, 300, 2000, 'maxCategories'),
    maxDepth: integer(v.maxDepth, 8, 20, 'maxDepth'),
    pageSize: integer(v.pageSize, 50, 100, 'pageSize'),
    maxPages: integer(v.maxPages, 10, 100, 'maxPages'),
    contentCategories: categories,
  };
}

async function paginate(fetchPage, { maxPages, pageSize }, target) {
  const rows = [];
  const seen = new Set();
  let expected;
  for (let page = 1; page <= maxPages; page++) {
    const data = object(await fetchPage(page, pageSize), '分页响应');
    const list = array(data.list);
    const count = Number(data.count);
    if (!/^(0|[1-9]\d*)$/.test(String(data.count)) || !Number.isSafeInteger(count)) {
      fail('分页 count 缺失或不安全', 'CONTRACT_DRIFT');
    }
    if (expected !== undefined && count !== expected) fail('分页期间总数变化', 'SOURCE_CHANGED');
    expected = count;
    for (const item of list) {
      checkScope(item, target);
      const key = id(item.id);
      if (seen.has(key)) fail('分页包含重复ID', 'CONTRACT_DRIFT');
      seen.add(key);
      rows.push({ ...item, id: key });
    }
    if (rows.length > expected || (!list.length && rows.length < expected)) {
      fail('分页数量矛盾', 'CONTRACT_DRIFT');
    }
    if (rows.length === expected) return { rows, total: expected, complete: true, pages: page };
  }
  return { rows, total: expected, complete: false, pages: maxPages, reason: 'page-budget' };
}

export async function collectSiteSnapshot(context, identity, target, rawOptions = {}) {
  const opt = normalizeInspectOptions(rawOptions);
  const calls = [];
  const query = async (action, params) => {
    const spec = READ_SPECS[action];
    if (!spec) fail('官网只读入口不支持该操作：' + action, 'CONTRACT_UNRESOLVED');
    keys(params, spec[2], 'params');
    const data = await adminReadData(context, spec[0], spec[1], params, 30000);
    calls.push({ action, params, time: new Date().toISOString() });
    if (data === null || data === undefined) {
      if (['global', 'head', 'foot'].includes(action)) return null;
      fail('响应缺少 data', 'CONTRACT_DRIFT');
    }
    return data;
  };

  const sites = array(await query('sites', { shId: target.shId }));
  const candidates = sites.filter(s => id(s.id) === target.siteId);
  if (candidates.length !== 1) fail('目标站点未在协会站点列表中唯一找到', 'SCOPE_MISMATCH');
  checkScope(candidates[0], target);

  const identityOut = { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId };
  const snapshot = {
    schemaVersion: 'site-inspect/v1',
    target,
    identity: identityOut,
    checkedAt: new Date().toISOString(),
    platformVersion: identity.version || null,
    site: candidates[0],
    publicSettings: {},
    modules: [],
    categories: [],
    content: [],
    warnings: [],
    coverage: { modules: true, categories: true, slides: true, content: 'not-requested' },
  };

  for (const action of ['global', 'head', 'foot', 'navigation']) {
    const data = await query(action, target);
    if (action === 'navigation') array(data);
    else if (data !== null) {
      object(data, action);
      checkScope(data, target);
    }
    snapshot.publicSettings[action] = data;
  }

  const moduleSeen = new Set();
  async function loadModules(parentId, depth) {
    if (depth > opt.maxDepth || snapshot.modules.length >= opt.maxModules) {
      snapshot.coverage.modules = false;
      return;
    }
    for (const row of array(await query('modules', { ...target, parentId }))) {
      checkScope(row, target, parentId);
      const key = id(row.id);
      if (moduleSeen.has(key)) fail('模块树重复或循环引用', 'CONTRACT_DRIFT');
      if (snapshot.modules.length >= opt.maxModules) {
        snapshot.coverage.modules = false;
        break;
      }
      moduleSeen.add(key);
      const type = Number(row.showType);
      if (!/^\d+$/.test(String(row.showType)) || !Number.isSafeInteger(type) || type < 0) {
        fail('模块类型无效', 'CONTRACT_DRIFT');
      }
      snapshot.modules.push({ ...row, id: key, parentId, showType: type });
      if (type === 0) await loadModules(key, depth + 1);
    }
  }
  await loadModules('0', 0);

  const categorySeen = new Set();
  async function loadCategories(rows, parentSn, ancestors, depth) {
    if (depth > opt.maxDepth) {
      snapshot.coverage.categories = false;
      return;
    }
    for (const row of array(rows)) {
      checkScope(row, target);
      const sn = id(row.categorySn);
      const key = id(row.id);
      if (row.parentSn !== undefined && id(row.parentSn) !== parentSn) {
        fail('栏目父级不匹配', 'SCOPE_MISMATCH');
      }
      if (categorySeen.has(sn)) fail('栏目编码重复或循环', 'CONTRACT_DRIFT');
      if (snapshot.categories.length >= opt.maxCategories) {
        snapshot.coverage.categories = false;
        break;
      }
      categorySeen.add(sn);
      const catPath = [...ancestors, String(row.categoryName || '')];
      snapshot.categories.push({ ...row, id: key, categorySn: sn, parentSn, path: catPath });
      if (depth === opt.maxDepth) {
        snapshot.coverage.categories = false;
        continue;
      }
      const children = await query('children', { shId: target.shId, parentSn: sn });
      let list = children;
      if (!Array.isArray(children)) {
        object(children, '子栏目响应');
        list = array(children.list);
        const count = Number(children.count);
        if (!/^(0|[1-9]\d*)$/.test(String(children.count)) || !Number.isSafeInteger(count) || count < list.length) {
          fail('子栏目数量矛盾', 'CONTRACT_DRIFT');
        }
        if (count !== list.length) snapshot.coverage.categories = false;
      }
      await loadCategories(list, sn, catPath, depth + 1);
    }
  }

  if (opt.includeCategories) {
    await loadCategories(await query('categories', { shId: target.shId }), '0', [], 0);
  } else {
    snapshot.coverage.categories = false;
  }

  snapshot.slides = opt.includeSlides
    ? { scope: 'association', ...(await paginate((page, limit) => query('slides', { shId: target.shId, page, limit, slideType: 1 }), opt, { shId: target.shId })) }
    : { scope: 'association', requested: false, rows: [], complete: false };
  snapshot.coverage.slides = snapshot.slides.complete;

  for (const sn of opt.contentCategories) {
    if (!categorySeen.has(sn)) fail('内容栏目不在已读取的协会栏目树中', 'SCOPE_MISMATCH');
    const data = await paginate((page, size) => query('articles', { shId: target.shId, categorySn: sn, page, size, publishStatus: 1 }), opt, { shId: target.shId });
    const rows = data.rows.map(row => ({
      id: row.id,
      title: String(row.title || ''),
      thumbImg: typeof row.thumbImg === 'string' ? row.thumbImg : '',
      publishStatus: row.publishStatus ?? null,
    }));
    const withCover = rows.filter(r => /^https?:\/\//i.test(r.thumbImg)).length;
    snapshot.content.push({
      categorySn: sn,
      ...data,
      rows,
      quality: {
        sampleSize: rows.length,
        withCover,
        coverPresenceRatio: rows.length ? withCover / rows.length : null,
        maxTitleLength: rows.length ? Math.max(...rows.map(r => [...r.title].length)) : 0,
        imageLoadVerified: false,
        publicPageVerified: false,
      },
    });
  }

  if (opt.contentCategories.length) {
    snapshot.coverage.content = snapshot.content.every(c => c.complete) ? 'selected-categories-complete' : 'selected-categories-partial';
  }

  snapshot.complete = snapshot.coverage.modules &&
    (!opt.includeCategories || snapshot.coverage.categories) &&
    (!opt.includeSlides || snapshot.coverage.slides) &&
    snapshot.content.every(c => c.complete);
  snapshot.status = snapshot.complete ? 'verified' : 'partial';
  snapshot.warnings.push('complete 只指本次请求范围；未查询栏目内容不代表空栏目。封面存在不代表图片加载成功，后台已发布查询不代表公众可见性通过。');
  if (!snapshot.complete) {
    snapshot.warnings.push('达到查询预算，未覆盖部分明确标记；不能据此生成完整站点写计划。');
  }
  snapshot.calls = calls;
  snapshot.snapshotDigest = hash({
    target,
    identity: identityOut,
    site: snapshot.site,
    publicSettings: snapshot.publicSettings,
    modules: snapshot.modules,
    categories: snapshot.categories,
    slides: snapshot.slides,
    content: snapshot.content,
    coverage: snapshot.coverage,
  });
  return snapshot;
}

export async function siteInspect(input, _config, context = {}) {
  const sel = parseSiteSelector(input, { requireBranchId: true });
  const args = input.args ?? {};
  if (!record(args)) fail('args 必须为对象');
  for (const key of Object.keys(args)) {
    if (!['includeCategories', 'includeSlides', 'contentCategories'].includes(key)) {
      fail('args 只接受 includeCategories/includeSlides/contentCategories');
    }
  }
  if (args.includeCategories !== undefined && typeof args.includeCategories !== 'boolean') fail('args.includeCategories 必须为布尔值');
  if (args.includeSlides !== undefined && typeof args.includeSlides !== 'boolean') fail('args.includeSlides 必须为布尔值');
  const contentCategories = args.contentCategories ?? [];
  if (!Array.isArray(contentCategories) || contentCategories.length > 20 || contentCategories.some(x => typeof x !== 'string' || !DIGITS.test(x))) {
    fail('args.contentCategories 必须为最多 20 个数字字符串');
  }
  const identity = await resolveAssociationIdentity(context, sel);
  const snapshot = await collectSiteSnapshot(context, identity, { shId: sel.shId, siteId: sel.siteId }, {
    includeCategories: args.includeCategories ?? true,
    includeSlides: args.includeSlides ?? true,
    contentCategories,
  });
  const { reportFile: snapshotFile, reportSha256: snapshotSha256 } = await commitJsonReport(context, 'site-snapshot.json', snapshot);
  const modules = Array.isArray(snapshot.modules) ? snapshot.modules.length : 0;
  const categories = Array.isArray(snapshot.categories) ? snapshot.categories.length : 0;
  const slides = Array.isArray(snapshot.slides?.rows) ? snapshot.slides.rows.length : 0;
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.inspect',
    effect: 'read',
    identity: { shId: sel.shId, branchId: sel.branchId, adminId: sel.adminId },
    data: {
      status: snapshot.status,
      complete: snapshot.complete,
      snapshotDigest: snapshot.snapshotDigest,
      snapshotFile,
      snapshotSha256,
      counts: { modules, categories, slides },
      coverage: snapshot.coverage,
    },
  });
}

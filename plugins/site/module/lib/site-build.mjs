// Native site.build implementation: plan -> prepare -> apply -> verify via ServiceBroker (zero legacy CLIs, zero credentials).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  adminUploadCos,
  adminWrite,
  cell,
  checkScope,
  commitJsonReport,
  diff,
  equal,
  fail,
  hash,
  id,
  parseJson,
  parseSiteSelector,
  record,
  resolveAssociationIdentity,
  sha256,
} from './site-client.mjs';
import { collectSiteSnapshot } from './site-inspect.mjs';

const SUPPORTED_TYPES = new Set([0, 3, 4, 5, 19]);
const CREATE_TYPES = new Set([0, 3, 4, 5, 19]);
const UPDATE_TYPES = new Set([0, 3, 4, 5, 19]);
const KEY_RE = /^[a-z][a-z0-9-]{0,63}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const NON_NEG_STR = /^(0|[1-9][0-9]*)$/;
const COS_CDN = 'https://console.shanghuiyidisk.com/';

const PUBLIC_FIELDS = {
  global: {
    appletCodeSwitch: 'number', articleShowType: 'number', floatImage: 'string', floatLink: 'string',
    menuAside: 'number', menuStyleType: 'number', themeColor: 'string', openGrayStyle: 'boolean',
    viewDisplay: 'boolean', showForeword: 'boolean', toppingColor: 'boolean', titleBackImg: 'string',
    titleStyle: 'number', globalBgImg: 'string', floatType: 'number', flipSpeed: 'number',
    themeWidth: 'number', moduleStyle: 'string', allowCopy: 'boolean',
  },
  head: {
    logo: 'string', showWeather: 'boolean', navType: 'number', bgImg: 'string', headHeight: 'number',
    navFont: 'string', navFontSize: 'number', navSingleWidth: 'number', navWidth: 'number',
    pcWebShowLogin: 'boolean', canUserApply: 'boolean', bgColor: 'string', fontColor: 'string',
    pcWebShowSearch: 'boolean', showMemberCount: 'boolean',
  },
  foot: {
    showContact: 'boolean', recordNo: 'string', copyright: 'string', zhCopyright: 'string',
    qrCode: 'string', qrCodeTitle: 'string', minaCode: 'string', minaCodeTitle: 'string',
    videoQrCode: 'string', videoQrCodeTitle: 'string', tikTokQrCode: 'string', tikTokQrCodeTitle: 'string',
    showTechnicalSupport: 'string', showSuggest: 'boolean', botType: 'number', policeNo: 'string',
    mobile: 'string', fax: 'string', address: 'string', email: 'string', bgColor: 'string', customerContent: 'string',
  },
};

const PUBLIC_DEFAULTS = {
  global: {
    appletCodeSwitch: 3, articleShowType: 1, floatImage: '', floatLink: '', menuAside: 1, menuStyleType: 1,
    themeColor: '#38809F', openGrayStyle: false, allowCopy: true, viewDisplay: true, showForeword: true,
    toppingColor: false, titleBackImg: '', titleStyle: 1, globalBgImg: '', floatType: 1, flipSpeed: 2,
    themeWidth: 1200, moduleStyle: '{"verticalSpacing":10}',
  },
  head: {
    logo: '', showWeather: false, showMemberCount: false, navType: 1, bgImg: '', headHeight: 50,
    navFont: 'Microsoft YaHei', navFontSize: 14, navSingleWidth: '', navWidth: 1,
    pcWebShowLogin: false, canUserApply: false, bgColor: '', fontColor: '', pcWebShowSearch: false,
  },
  foot: {
    botType: 1, minaCode: '', minaCodeTitle: '', qrCode: '', qrCodeTitle: '', tikTokQrCode: '',
    tikTokQrCodeTitle: '', videoQrCode: '', videoQrCodeTitle: '', mobile: '', fax: '', email: '',
    address: '', zhCopyright: '', copyright: '', recordNo: '', policeNo: '', showTechnicalSupport: '1',
    showSuggest: false, showContact: true, customerContent: '', bgColor: '',
  },
};

const NUMERIC_STRINGS = { global: ['appletCodeSwitch'], head: ['navFontSize', 'navSingleWidth'] };
const ASSET_MIME = { png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml' };

function forbidReserved(value) {
  if (!value || typeof value !== 'object') return;
  for (const [k, v] of Object.entries(value)) {
    if (['__proto__', 'constructor', 'prototype'].includes(k)) fail('不支持保留键');
    forbidReserved(v);
  }
}

function onlineBool(value) {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  fail('模块上线状态不是已知布尔值', 'SNAPSHOT_INVALID');
}

function utf8(file) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(file.buffer); }
  catch { fail('文本文件必须为UTF-8：' + file.path); }
}

function readBoundFile(baseDir, reference, limit = 20 * 1024 * 1024) {
  if (!record(reference) || typeof reference.path !== 'string' || !SHA256_RE.test(reference.sha256)) {
    fail('文件需要相对path和SHA-256');
  }
  const name = reference.path;
  if (path.isAbsolute(name) || name.includes('\\') || name.includes(':') ||
    name.split('/').some(x => !x || ['..', '.', '.git', '.private', '.codex', '.agents'].includes(x))) {
    fail('文件路径必须位于方案根目录内');
  }
  const root = fs.realpathSync(baseDir);
  const full = path.resolve(root, name);
  if (!full.startsWith(root + path.sep)) fail('文件路径越界');
  let cursor = root;
  for (const part of name.split('/')) {
    cursor = path.join(cursor, part);
    if (fs.lstatSync(cursor).isSymbolicLink()) fail('文件路径不能含符号链接或junction');
  }
  const actual = fs.realpathSync(full);
  if (!actual.startsWith(root + path.sep)) fail('文件实际路径越界');
  const fd = fs.openSync(actual, 'r');
  let bytes;
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) fail('文件不是普通文件或超出大小上限');
    bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const n = fs.readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!n) fail('文件读取期间变化', 'SOURCE_CHANGED');
      offset += n;
    }
    if (fs.fstatSync(fd).size !== stat.size) fail('文件读取期间变化', 'SOURCE_CHANGED');
  } finally {
    fs.closeSync(fd);
  }
  if (sha256(bytes) !== reference.sha256) fail('文件与方案声明哈希不符：' + name, 'SOURCE_CHANGED');
  return { path: name, sha256: reference.sha256, bytes: bytes.length, buffer: bytes, actual };
}

function assetMetadata(b) {
  if (b.length >= 24 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && b.toString('ascii', 12, 16) === 'IHDR') {
    return { format: 'png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  if (b.length >= 10 && ['GIF87a', 'GIF89a'].includes(b.toString('ascii', 0, 6))) {
    return { format: 'gif', width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  }
  if (b.length >= 4 && b[0] === 255 && b[1] === 216) {
    let i = 2;
    while (i + 3 < b.length) {
      if (b[i++] !== 255) break;
      while (b[i] === 255) i++;
      const marker = b[i++];
      if (marker === 217 || marker === 218) break;
      if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
      if (i + 2 > b.length) break;
      const n = b.readUInt16BE(i);
      if (n < 2 || i + n > b.length) break;
      if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker) && n >= 8) {
        return { format: 'jpeg', width: b.readUInt16BE(i + 5), height: b.readUInt16BE(i + 3) };
      }
      i += n;
    }
    fail('JPEG 缺少可读取尺寸', 'INVALID_ASSET');
  }
  const text = b.toString('utf8');
  if (/^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)?<svg\b/i.test(text)) {
    const tag = text.match(/<svg\b[^>]*>/i)[0];
    const attrs = {};
    for (const m of tag.matchAll(/\b(width|height|viewBox)\s*=\s*(["'])(.*?)\2/g)) attrs[m[1]] = m[3];
    const dim = x => (/^\d+(?:\.\d+)?(?:px)?$/.test(x || '') ? Number(x.replace(/px$/, '')) : null);
    const viewBox = attrs.viewBox?.trim().split(/[\s,]+/).map(Number);
    return { format: 'svg', width: dim(attrs.width), height: dim(attrs.height), viewBox: viewBox?.length === 4 && viewBox.every(Number.isFinite) ? viewBox : null };
  }
  fail('目前只读取 PNG/JPEG/GIF/SVG 元数据；不按扩展名猜测格式', 'UNSUPPORTED_ASSET');
}

function describeAsset(file, kind = 'image') {
  if (kind === 'html') {
    if (!file.bytes || file.bytes > 2 * 1024 * 1024) fail('HTML文件须为1字节至2MiB', 'INVALID_ASSET');
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(file.buffer); }
    catch { fail('HTML文件必须为UTF-8', 'INVALID_ASSET'); }
    if (text.includes('{{asset:')) fail('转存HTML不能含未解析资源占位符，请先明确实际资源URL', 'INVALID_ASSET');
    return { mime: 'text/html; charset=utf-8', uploadContentType: 'text/html', name: 'xhy-site-' + file.sha256 + '.txt', format: 'html' };
  }
  const meta = assetMetadata(file.buffer);
  if ([meta.width, meta.height].some(n => n !== null && (!Number.isFinite(n) || n <= 0))) fail('图像尺寸无效', 'INVALID_ASSET');
  return { mime: ASSET_MIME[meta.format], uploadContentType: ASSET_MIME[meta.format], name: 'xhy-site-' + file.sha256 + '.' + meta.format, format: meta.format };
}

function htmlUrl(value, shId) {
  return typeof value === 'string' &&
    value.startsWith('https://console.shanghuiyidisk.com/shy/' + shId + '/fullInput/') &&
    /^https:\/\/console\.shanghuiyidisk\.com\/shy\/[0-9]+\/fullInput\/[A-Za-z0-9_./-]+\.txt$/.test(value) &&
    !value.split('/').some(v => v === '.' || v === '..');
}

function validateReuseReceipt(shId, r, asset) {
  if (!record(r) || r.sha256 !== asset.sha256 || r.bytes !== asset.bytes || r.mime !== asset.mime ||
    r.configVersion !== 1 || !r.key?.startsWith('shy/' + shId + '/') ||
    r.key.split('/').some(p => ['.', '..', ''].includes(p)) ||
    !/^shy\/[0-9]+\/[A-Za-z0-9_./-]+$/.test(r.key) ||
    r.url !== COS_CDN + r.key.split('/').map(encodeURIComponent).join('/')) {
    fail('上传收据不属于当前资源或协会', 'RUN_CORRUPT');
  }
  return r;
}

async function verifyUploadedUrl(url, asset) {
  const response = await fetch(url, {
    redirect: 'error',
    headers: { Referer: 'https://www.shanghuiyi.com/console/' },
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok || !response.body) fail('对象暂不可回查；未重传', 'UPLOAD_UNKNOWN');
  const h = crypto.createHash('sha256');
  let bytes = 0;
  for await (const part of response.body) {
    bytes += part.length;
    if (bytes > asset.bytes) fail('对象字节数不同', 'READBACK_MISMATCH');
    h.update(part);
  }
  if (bytes !== asset.bytes || h.digest('hex') !== asset.sha256) fail('对象SHA-256不同', 'READBACK_MISMATCH');
  return true;
}

// ── Public config helpers ────────────────────────────────────────────────────

function publicFieldValid(section, key, value) {
  return (section === 'head' && key === 'navSingleWidth' && value === '') ||
    (typeof value === PUBLIC_FIELDS[section][key] && (typeof value !== 'number' || Number.isFinite(value)));
}

function publicExpected(section, current, patch) {
  const out = { ...current, ...patch };
  if (section === 'head' && out.navSingleWidth === '') {
    if (Object.hasOwn(current || {}, 'navSingleWidth')) out.navSingleWidth = current.navSingleWidth;
    else delete out.navSingleWidth;
  }
  return out;
}

function publicNormalize(section, patch) {
  const out = structuredClone(patch);
  for (const key of NUMERIC_STRINGS[section] || []) {
    if (typeof out[key] === 'string' && /^\d+$/.test(out[key]) && Number.isSafeInteger(Number(out[key]))) {
      out[key] = Number(out[key]);
    }
  }
  return out;
}

function publicBuild(section, current, patch, target, { htmlBound = false, initialize = false } = {}) {
  if (!Object.hasOwn(PUBLIC_FIELDS, section)) return { reason: '此公共配置保存契约尚未开放' };
  if (initialize) {
    if (current !== null) return { reason: '初始化只适用于明确返回null的配置' };
    current = structuredClone(PUBLIC_DEFAULTS[section]);
  }
  if (!record(current)) return { reason: '仅支持已有完整公共配置；不猜测新配置默认值' };
  const fields = PUBLIC_FIELDS[section];
  const normalized = publicNormalize(section, patch);
  if (Object.keys(normalized).some(k => !Object.hasOwn(fields, k))) return { reason: 'patch包含尚无可回查保存契约的字段' };
  if (section === 'head' && normalized.navSingleWidth === '' && typeof current.navSingleWidth === 'number') {
    return { reason: '服务端空字符串保留已有导航宽度，不能据此清除；请保留旧值或指定明确数字' };
  }
  const merged = { ...current, ...normalized };
  const params = { ...target };
  if (section === 'foot') {
    const changed = Object.hasOwn(normalized, 'customerContent') && normalized.customerContent !== current.customerContent;
    if ((merged.botType === 5 || changed) && !htmlBound && !(merged.botType !== 5 && normalized.customerContent === '')) {
      return { reason: '自定义页尾及内容修改需要显式绑定kind=html资源；普通页尾可清空旧自定义内容' };
    }
  }
  for (const [key, type] of Object.entries(fields)) {
    if (section === 'head' && key === 'navSingleWidth' && !Object.hasOwn(merged, key)) merged[key] = '';
    if (section === 'global' && key === 'allowCopy' && !Object.hasOwn(merged, key)) continue;
    if (section === 'head' && key === 'navSingleWidth') {
      if (!publicFieldValid(section, key, merged[key])) return { reason: '导航单项宽度需要数字或空字符串' };
      params[key] = merged[key];
      continue;
    }
    if (!Object.hasOwn(current, key)) return { reason: '已有配置缺少已知可写字段，须先补齐读取契约：' + key };
    if (typeof merged[key] !== type || (type === 'number' && !Number.isFinite(merged[key]))) {
      return { reason: '字段编码或null归一化尚未证实：' + key };
    }
    params[key] = merged[key];
  }
  return {
    patch: initialize ? Object.fromEntries(Object.entries(params).filter(([k]) => !['shId', 'siteId'].includes(k))) : normalized,
    params,
    request: {
      method: 'json',
      path: '/infoApp/web/update' + ({ global: 'Global', head: 'Head', foot: 'Foot' }[section]) + 'Setting',
      params,
    },
  };
}

function publicView(value) {
  if (value === null) return null;
  const { updateTime: _u, ...rest } = value;
  return rest;
}

// ── Navigation helpers ───────────────────────────────────────────────────────

function navTree(nodes, { input = false } = {}) {
  let count = 0;
  const seen = new Set();
  function walk(rows, depth) {
    if (!Array.isArray(rows) || depth > 20) fail('导航树结构或深度未支持');
    return rows.map(row => {
      if (!record(row) || ++count > 2000) fail('导航节点结构或预算无效');
      if (input && Object.keys(row).some(k => !['categorySn', 'children'].includes(k))) {
        fail('导航保存只接受categorySn/children');
      }
      const sn = id(row.categorySn);
      if (sn === '0' || seen.has(sn)) fail('导航编号重复或未解析');
      seen.add(sn);
      return { categorySn: sn, children: walk(row.children === undefined ? [] : row.children, depth + 1) };
    });
  }
  return walk(nodes, 0);
}

function navWire(nodes) {
  return nodes.map(n => ({
    categorySn: BigInt(n.categorySn) <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n.categorySn) : n.categorySn,
    children: navWire(n.children),
  }));
}

function navHeadValue(value) {
  if (typeof value !== 'string') return value;
  try { return JSON.stringify(navTree(parseJson(value), { input: true })); } catch { return value; }
}

function navRows(nodes) {
  const result = new Map();
  function visit(list, parent) {
    for (const n of list) {
      const sn = id(n.categorySn);
      const { children, ...metadata } = n;
      result.set(sn, { metadata, parent });
      visit(children || [], sn);
    }
  }
  navTree(nodes);
  visit(nodes, '0');
  return result;
}

function navBuild(snapshot, desired) {
  const normalized = navTree(desired, { input: true });
  const existing = navRows(snapshot.publicSettings.navigation);
  const categories = new Map(snapshot.categories.map(c => [id(c.categorySn), c]));
  const expectations = [];
  function visit(list, parent) {
    for (const n of list) {
      const prior = existing.get(n.categorySn);
      const category = categories.get(n.categorySn);
      if (!prior && !category) fail('导航栏目不在目标快照中', 'SCOPE_MISMATCH');
      const expectedParent = prior ? prior.parent : id(category.parentSn);
      if (parent !== expectedParent) fail('跨父级导航编排尚未验证，不能隐式移动栏目', 'CONTRACT_UNRESOLVED');
      if (prior) expectations.push({ categorySn: n.categorySn, kind: 'existing', metadata: prior.metadata });
      else {
        const required = ['id', 'categorySn', 'categoryName', 'parentSn'];
        if (required.some(k => !Object.hasOwn(category, k))) fail('新导航栏目缺少可回查身份或名称', 'CONTRACT_UNRESOLVED');
        expectations.push({ categorySn: n.categorySn, kind: 'category', metadata: Object.fromEntries(required.map(k => [k, category[k]])) });
      }
      visit(n.children, n.categorySn);
    }
  }
  visit(normalized, '0');
  const head = snapshot.publicSettings.head;
  if (!head || !Object.hasOwn(head, 'navBars')) {
    return { tree: normalized, reason: '导航保存需已有可回查navBars的页头；不猜测初始化行为' };
  }
  return {
    tree: normalized,
    expectations,
    request: { method: 'form', path: '/infoApp/web/saveNavBars', params: { ...snapshot.target, navBars: JSON.stringify(navWire(normalized)) } },
  };
}

function navVerify(current, desired, expectations) {
  if (hash(navTree(current)) !== hash(desired)) return false;
  const actual = navRows(current);
  return expectations.every(e => {
    const found = actual.get(e.categorySn)?.metadata;
    if (!found) return false;
    if (e.kind === 'existing') return hash(found) === hash(e.metadata);
    return Object.entries(e.metadata).every(([key, value]) =>
      Object.hasOwn(found, key) && (['id', 'categorySn', 'parentSn'].includes(key) ? id(found[key]) === id(value) : hash(found[key]) === hash(value)));
  });
}

// ── Snapshot & consistency helpers ───────────────────────────────────────────

function snapshotDigestOf(snapshot) {
  const { target, identity, site, publicSettings, modules, categories, slides, content, coverage } = snapshot;
  return hash({ target, identity, site, publicSettings, modules, categories, slides, content, coverage });
}

function validateSnapshot(snapshot, target, identity, needs = null) {
  if (!record(snapshot) || snapshot.schemaVersion !== 'site-inspect/v1' ||
    !['verified', 'partial'].includes(snapshot.status) ||
    (!needs && (snapshot.status !== 'verified' || snapshot.complete !== true)) ||
    !snapshot.coverage?.modules ||
    ((!needs || needs.categories) && !snapshot.coverage?.categories) ||
    ((!needs || needs.slides) && !snapshot.coverage?.slides)) {
    fail('受管对象及真实依赖需要完整快照', 'SNAPSHOT_INCOMPLETE');
  }
  if (snapshot.snapshotDigest !== snapshotDigestOf(snapshot)) fail('快照内容与摘要不符', 'SNAPSHOT_CHANGED');
  if (id(snapshot.target?.shId) !== target.shId || id(snapshot.target?.siteId) !== target.siteId ||
    id(snapshot.identity?.shId) !== target.shId || id(snapshot.identity?.branchId) !== identity.branchId ||
    id(snapshot.identity?.adminId) !== identity.adminId) {
    fail('方案与快照的目标或身份不一致', 'SCOPE_MISMATCH');
  }
  if (id(snapshot.site?.id) !== target.siteId) fail('快照站点ID不一致', 'SCOPE_MISMATCH');
  checkScope(snapshot.site, target);
  if (!Array.isArray(snapshot.modules) || !Array.isArray(snapshot.categories)) fail('快照模块或栏目列表无效', 'SNAPSHOT_INVALID');
  const modules = new Map();
  const categories = new Set();
  for (const row of snapshot.modules) {
    checkScope(row, target);
    const key = id(row.id);
    if (modules.has(key) || !Number.isInteger(row.showType) || !record(row.settings)) {
      fail('快照模块重复或结构错误', 'SNAPSHOT_INVALID');
    }
    modules.set(key, row);
  }
  for (const row of modules.values()) {
    const seen = new Set([id(row.id)]);
    let parent = id(row.parentId);
    while (parent !== '0') {
      const p = modules.get(parent);
      if (!p || p.showType !== 0 || seen.has(parent)) fail('快照父级缺失、非容器或有环', 'SNAPSHOT_INVALID');
      seen.add(parent);
      parent = id(p.parentId);
    }
  }
  for (const row of snapshot.categories) {
    checkScope(row, target);
    const key = id(row.categorySn);
    if (categories.has(key)) fail('栏目编码重复', 'SNAPSHOT_INVALID');
    categories.add(key);
  }
  return { modules, categories };
}

function deriveConsistency(plan, snapshot) {
  const work = plan.modules.filter(m => m.operation !== 'retain');
  const byId = new Map(snapshot.modules.map(m => [m.id, m]));
  const local = plan.consistency?.mode !== 'site' &&
    work.length > 0 &&
    !plan.initializePublicSettings?.length &&
    !Object.keys(plan.publicSettings || {}).length &&
    work.every(m => ['update', 'status'].includes(m.operation) && [3, 4, 5, 19].includes(byId.get(m.id)?.showType));
  if (!local) return { mode: 'site', modules: [], categories: [], reason: 'structural/public operations or explicit whole-site consistency' };
  const ids = new Set(plan.modules.map(m => m.id).filter(Boolean));
  const categories = new Set();
  for (const m of work) {
    const row = byId.get(m.id);
    const text = String(row.settings.customerContent || '') + String(m.settings?.customerContent || '');
    if (/<style\b|<link\b|<script\b/i.test(text) || m.contentFile) {
      return { mode: 'site', modules: [], categories: [], reason: 'HTML file or global style/script dependencies require whole-site validation' };
    }
    const sn = m.settings?.categorySn ?? row.settings.categorySn;
    if ([3, 4, 5].includes(row.showType) && sn) categories.add(String(sn));
  }
  for (const style of plan.styles || []) {
    if (style.scope !== 'module') return { mode: 'site', modules: [], categories: [], reason: 'cross-module styles' };
  }
  for (const m of snapshot.modules) {
    if (/<style\b|<link\b|<script\b/i.test(String(m.settings.customerContent || ''))) ids.add(m.id);
  }
  for (const mid of [...ids]) {
    let row = byId.get(mid);
    const seen = new Set();
    while (row && row.parentId !== '0' && !seen.has(row.id)) {
      seen.add(row.id);
      ids.add(row.parentId);
      row = byId.get(row.parentId);
    }
  }
  return {
    mode: 'scoped',
    modules: [...ids].sort(),
    categories: [...categories].sort(),
    writeModules: work.map(m => m.id).sort(),
    reason: 'complete target settings, ancestors, declared consumers, CSS providers and public configuration',
  };
}

function consistencyNeeds(scope) {
  return scope?.mode === 'scoped' ? { modules: true, categories: scope.categories.length > 0, slides: false } : null;
}

function projectWorld(worldObj, scope) {
  if (scope?.mode !== 'scoped') return worldObj;
  return {
    target: worldObj.target,
    site: worldObj.site,
    publicSettings: worldObj.publicSettings,
    modules: worldObj.modules.filter(m => scope.modules.includes(m.id) || /<style\b|<link\b|<script\b/i.test(String(m.settings.customerContent || ''))),
    categories: worldObj.categories.filter(c => scope.categories.includes(String(c.categorySn))),
  };
}

function worldMatches(a, b, scope) {
  return equal(projectWorld(a, scope), projectWorld(b, scope));
}

function snapshotToWorld(snapshot) {
  const head = publicView(snapshot.publicSettings.head);
  if (head && Object.hasOwn(head, 'navBars')) head.navBars = navHeadValue(head.navBars);
  return {
    target: snapshot.target,
    site: snapshot.site,
    publicSettings: {
      ...snapshot.publicSettings,
      global: publicView(snapshot.publicSettings.global),
      head,
      foot: publicView(snapshot.publicSettings.foot),
    },
    modules: snapshot.modules
      .map(row => ({
        id: id(row.id),
        parentId: id(row.parentId),
        showType: row.showType,
        settings: row.settings,
        online: onlineBool(row.online),
        sortOrder: row.sortOrder ?? null,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    categories: snapshot.categories,
    slides: snapshot.slides,
  };
}

// ── Plan validation & compilation ────────────────────────────────────────────

function validatePlanStructure(plan) {
  if (!record(plan)) fail('方案必须为对象');
  if (plan.schemaVersion !== 'site-plan/v1') fail('方案 schemaVersion 必须为 site-plan/v1');
  const allowedTop = new Set([
    'schemaVersion', 'target', 'identity', 'baseSnapshotDigest', 'design', 'authorizationNote',
    'modules', 'publicSettings', 'assets', 'styles', 'verification', 'consistency', 'initializePublicSettings',
  ]);
  for (const k of Object.keys(plan)) if (!allowedTop.has(k)) fail('方案含未知字段：' + k);
  if (!record(plan.target) || !NON_NEG_STR.test(String(plan.target.shId ?? '')) || !NON_NEG_STR.test(String(plan.target.siteId ?? ''))) {
    fail('方案 target 无效');
  }
  if (!record(plan.identity) || !NON_NEG_STR.test(String(plan.identity.branchId ?? '')) || !NON_NEG_STR.test(String(plan.identity.adminId ?? ''))) {
    fail('方案 identity 无效');
  }
  if (typeof plan.baseSnapshotDigest !== 'string' || !SHA256_RE.test(plan.baseSnapshotDigest)) fail('方案 baseSnapshotDigest 无效');
  if (!Array.isArray(plan.modules) || plan.modules.length > 500) fail('方案 modules 必须为不超过 500 项的数组');
  for (const m of plan.modules) {
    if (!record(m) || typeof m.key !== 'string' || !KEY_RE.test(m.key) || !['create', 'update', 'status', 'delete', 'retain'].includes(m.operation)) {
      fail('方案模块项无效');
    }
  }
}

function orderSteps(steps) {
  const map = new Map(steps.map(s => [s.key, s]));
  const result = [];
  const done = new Set();
  const active = new Set();
  function visit(key) {
    if (done.has(key)) return;
    if (active.has(key)) fail('操作依赖存在环', 'DEPENDENCY_CYCLE');
    const step = map.get(key);
    if (!step) fail('依赖步骤不存在', 'DEPENDENCY_MISSING');
    active.add(key);
    for (const dep of step.dependsOn) visit(dep);
    active.delete(key);
    done.add(key);
    result.push(step);
  }
  for (const step of steps) visit(step.key);
  return result;
}

export function compileSitePlan(input, snapshot, { baseDir = process.cwd() } = {}) {
  forbidReserved(input);
  validatePlanStructure(input);
  const source = structuredClone(input);
  const { target, identity } = source;
  const consistency = deriveConsistency(source, snapshot);
  const { modules: existing, categories } = validateSnapshot(snapshot, target, identity, consistencyNeeds(consistency));
  if (source.baseSnapshotDigest !== snapshot.snapshotDigest) fail('方案基于另一个快照', 'SNAPSHOT_CHANGED');

  const warnings = [];
  const blockers = [];
  const files = [];
  const loadedFiles = new Map();
  const steps = [];
  const modules = new Map();
  const usedIds = new Set();
  const assets = new Map();
  const styles = [];
  const warn = (code, message, ks = []) => warnings.push({ code, message, keys: ks });
  const block = (code, message, ks = []) => blockers.push({ code, message, keys: ks });
  let totalFileBytes = 0;

  function load(reference, kind) {
    const f = readBoundFile(baseDir, reference, kind === 'asset' ? 20 * 1024 * 1024 : 2 * 1024 * 1024);
    totalFileBytes += f.bytes;
    if (totalFileBytes > 64 * 1024 * 1024) fail('方案绑定文件累计超过64MiB');
    files.push({ kind, path: f.path, sha256: f.sha256, bytes: f.bytes });
    loadedFiles.set(f.path, f.buffer);
    return f;
  }

  function assetDependencies(value) {
    const found = new Set();
    function visit(v) {
      if (typeof v === 'string') {
        const rest = v.replace(/\{\{asset:([a-z][a-z0-9-]*)\}\}/g, (_t, key) => {
          if (!assets.has(key)) fail('引用未知资源', 'DEPENDENCY_MISSING');
          found.add('asset:' + key);
          return '';
        });
        if (rest.includes('{{asset:')) fail('资源占位符格式不正确');
      } else if (v && typeof v === 'object') {
        for (const [k, entry] of Object.entries(v)) {
          if (k.includes('{{asset:')) fail('字段名不能含资源占位符');
          visit(entry);
        }
      }
    }
    visit(value);
    return [...found];
  }

  for (const a of source.assets || []) {
    if (assets.has(a.key)) fail('资源key重复');
    const file = load(a.file, 'asset');
    assets.set(a.key, { ...a, bytes: file.bytes });
    const asset = describeAsset(file, a.kind);
    if (a.reuseReceipt) validateReuseReceipt(target.shId, a.reuseReceipt, { ...asset, ...file });
    if (a.kind === 'html' && a.reuseReceipt && !htmlUrl(a.reuseReceipt.url, target.shId)) {
      fail('复用HTML必须来自目标协会fullInput目录的txt对象');
    }
    steps.push({
      key: 'asset:' + a.key,
      operation: a.reuseReceipt ? 'asset-reuse' : 'asset-upload',
      dependsOn: [],
      request: null,
      file: { path: file.path, sha256: file.sha256, bytes: file.bytes },
      asset,
      ...(a.reuseReceipt ? { receipt: a.reuseReceipt } : {}),
    });
  }

  for (const m of source.modules) {
    if (modules.has(m.key)) fail('模块key重复');
    const create = m.operation === 'create';
    let before = null;
    if (create) {
      if (m.id !== undefined || m.showType === undefined) fail('新增不能带id且必须指定showType');
    } else {
      if (!m.id) fail('已有模块需要id');
      before = existing.get(id(m.id));
      if (!before || usedIds.has(id(m.id))) fail('目标模块不存在或被重复操作', 'SCOPE_MISMATCH');
      usedIds.add(id(m.id));
      if (m.showType !== undefined && m.showType !== before.showType) fail('不能隐式改变已有模块类型');
    }
    if (['retain', 'status', 'delete'].includes(m.operation) && ['settings', 'contentFile', 'assetBindings'].some(k => Object.hasOwn(m, k))) {
      fail('retain/status/delete不能携带内容修改');
    }
    if (m.operation === 'status' && m.online === undefined) fail('status必须指定目标online');
    if (['retain', 'delete'].includes(m.operation) && m.online !== undefined) fail('retain/delete不能指定online');
    const type = create ? m.showType : before.showType;
    if (m.operation !== 'retain' && !SUPPORTED_TYPES.has(type)) {
      block('MODULE_ADAPTER_UNAVAILABLE', '此类型未提供计划适配', [m.key]);
    }
    modules.set(m.key, {
      ...m,
      showType: type,
      before,
      settings: structuredClone(create ? (m.settings || {}) : { ...before.settings, ...m.settings }),
      assetKeys: new Set(),
    });
  }

  const idToKey = new Map([...modules.values()].filter(m => m.id).map(m => [id(m.id), m.key]));
  for (const m of modules.values()) {
    const parent = m.parentKey == null ? null : modules.get(m.parentKey);
    if (m.parentKey != null && (!parent || parent.showType !== 0 || (parent.operation === 'delete' && m.operation !== 'delete'))) {
      fail('父模块必须为有效容器', 'DEPENDENCY_MISSING');
    }
    m.parent = parent?.operation === 'create'
      ? { moduleKey: parent.key }
      : parent
        ? id(parent.id)
        : Object.hasOwn(m, 'parentKey') ? '0' : m.before ? id(m.before.parentId) : '0';
    if (m.before && Object.hasOwn(m, 'parentKey') && (typeof m.parent !== 'string' || m.parent !== id(m.before.parentId))) {
      fail('尚无已证实的模块移动契约', 'CONTRACT_UNRESOLVED');
    }
    if (m.before && id(m.before.parentId) !== '0') {
      const parentOp = modules.get(idToKey.get(id(m.before.parentId)));
      if (parentOp?.operation === 'delete' && m.operation !== 'delete') fail('不能保留或修改即将删除容器中的子模块', 'DEPENDENCY_CONFLICT');
    }
    if (m.contentFile) {
      if (m.showType !== 19) fail('contentFile只用于富文本');
      if (Object.hasOwn(source.modules.find(x => x.key === m.key).settings || {}, 'customerContent')) {
        fail('contentFile与内联customerContent不能同时提供');
      }
      m.settings.customerContent = utf8(load(m.contentFile, 'content'));
    }
    for (const [field, key] of Object.entries(m.assetBindings || {})) {
      if (!assets.has(key)) fail('资源引用不存在', 'DEPENDENCY_MISSING');
      if (!/^[A-Za-z][A-Za-z0-9]*$/.test(field) || ['shId', 'siteId', 'id', 'parentId', 'showType', 'categorySn', 'customerContent'].includes(field)) {
        fail('资源绑定仅支持普通settings标量字段');
      }
      m.settings[field] = '{{asset:' + key + '}}';
      m.assetKeys.add(key);
    }
  }

  const styleKeys = new Set();
  for (const style of source.styles || []) {
    if (styleKeys.has(style.key)) fail('样式key重复');
    styleKeys.add(style.key);
    const provider = modules.get(style.providerKey);
    if (!provider || provider.showType !== 19 || !['create', 'update'].includes(provider.operation) || !provider.contentFile) {
      fail('样式提供者需为带完整contentFile的富文本create/update', 'DEPENDENCY_MISSING');
    }
    if (provider.online === false || (provider.before && !onlineBool(provider.before.online) && provider.online !== true)) {
      fail('下线模块不能作为本轮样式提供者', 'DEPENDENCY_CONFLICT');
    }
    for (const key of style.affects) {
      const consumer = modules.get(key);
      if (!consumer || consumer.operation === 'delete' || consumer.online === false) fail('样式消费者不存在或将删除/下线', 'DEPENDENCY_CONFLICT');
    }
    const css = utf8(load(style.file, 'style'));
    if (/<\/style\s*>/i.test(css)) fail('独立CSS文件不能含style闭合标签');
    provider.settings.customerContent += '\n<style data-site-style="' + style.key + '">' + css + '</style>';
    styles.push({ ...style, analysis: 'heuristic-only', requiresDomVerification: true });
    if (style.scope === 'site') block('SITE_STYLE_SCOPE_UNAVAILABLE', '尚无已验证的全站样式提供者', [style.key]);
  }

  const visiting = new Set();
  const visited = new Set();
  function parentVisit(key) {
    if (visited.has(key)) return;
    if (visiting.has(key)) fail('模块父子关系有环', 'DEPENDENCY_CYCLE');
    visiting.add(key);
    const p = modules.get(key).parentKey;
    if (p != null) parentVisit(p);
    visiting.delete(key);
    visited.add(key);
  }
  for (const key of modules.keys()) parentVisit(key);

  const stepFor = new Map();
  function addStep(m, step) {
    steps.push(step);
    const list = stepFor.get(m.key) || [];
    list.push(step.key);
    stepFor.set(m.key, list);
  }

  for (const m of modules.values()) {
    if (m.operation === 'retain') continue;
    const before = m.before ? { id: id(m.before.id), parentId: id(m.before.parentId), showType: m.showType, settings: m.before.settings, online: onlineBool(m.before.online) } : null;
    const base = { ...target, parentId: m.parent, showType: m.showType };

    if (['create', 'update'].includes(m.operation)) {
      if ([3, 4, 5].includes(m.showType)) {
        if (m.settings.categorySn === undefined || !categories.has(id(m.settings.categorySn))) fail('模块栏目未在目标快照中找到', 'SCOPE_MISMATCH');
        const cat = id(m.settings.categorySn);
        m.settings.categorySn = m.before && m.before.settings.categorySn !== undefined && id(m.before.settings.categorySn) === cat ? m.before.settings.categorySn : cat;
      }
      if (m.showType === 19 && typeof m.settings.customerContent !== 'string') fail('富文本需要完整内容');
      if (m.operation === 'create' && [0, 3, 4, 5].includes(m.showType) && typeof m.settings.title !== 'string') {
        fail('容器/原生列表新增需要明确字符串title');
      }
      if (m.showType === 0) {
        for (const [k, t] of Object.entries({ title: 'string', widthType: 'number', moduleWidth: 'string', moduleBgColor: 'string' })) {
          if (Object.hasOwn(m.settings, k) && typeof m.settings[k] !== t) fail('容器字段编码未证实：' + k);
        }
      }
      const dependsOn = assetDependencies(m.settings);
      const changes = m.operation === 'create' ? diff({}, m.settings) : diff(m.before.settings, m.settings);
      if (m.operation === 'create' || changes.length) {
        if (m.operation === 'update' && !UPDATE_TYPES.has(m.showType)) block('MODULE_UPDATE_SEMANTICS_UNRESOLVED', '此类型更新语义未开放', [m.key]);
        addStep(m, {
          key: 'module:' + m.key,
          operation: m.operation,
          moduleKey: m.key,
          dependsOn,
          changes,
          request: {
            method: 'json',
            path: '/infoApp/web/' + (m.operation === 'create' ? 'addModule' : 'updateModule'),
            params: { ...base, ...(m.id ? { id: id(m.id) } : {}), settings: m.settings },
          },
        });
      }
      if (m.operation === 'create' && CREATE_TYPES.has(m.showType) && m.showType !== 19) {
        addStep(m, {
          key: 'finalize:' + m.key,
          operation: 'finalize-create',
          moduleKey: m.key,
          dependsOn: ['module:' + m.key],
          target: { moduleKey: m.key },
          showType: m.showType,
          desiredTitle: m.settings.title,
          request: null,
        });
      }
    }

    if (m.operation === 'delete') {
      for (const child of existing.values()) {
        if (id(child.parentId) === id(m.id) && modules.get(idToKey.get(id(child.id)))?.operation !== 'delete') {
          fail('删除容器必须显式列出所有直接子项删除', 'DEPENDENCY_CONFLICT');
        }
      }
      addStep(m, {
        key: 'module:' + m.key,
        operation: 'delete',
        moduleKey: m.key,
        dependsOn: [],
        changes: [{ field: 'module', before: { present: true, value: before }, after: { present: false } }],
        request: { method: 'form', path: '/infoApp/web/deleteModule', params: { ...target, id: id(m.id) } },
      });
    }

    if (m.online !== undefined && (m.operation === 'create' || m.online !== onlineBool(m.before.online))) {
      const previous = stepFor.get(m.key) || [];
      addStep(m, {
        key: 'status:' + m.key,
        operation: 'ensure-status',
        moduleKey: m.key,
        dependsOn: [...previous],
        changes: [{ field: 'online', before: m.operation === 'create' ? { present: false } : cell(before, 'online'), after: { present: true, value: m.online } }],
        request: null,
        conditionalRequest: { method: 'form', path: '/infoApp/web/updateModuleStatus', params: { ...target, id: m.id ? id(m.id) : { moduleKey: m.key } } },
        desiredOnline: m.online,
      });
    }
    if (m.operation === 'update' && !stepFor.has(m.key)) warn('NO_CHANGE', '该模块与快照一致，无写步骤', [m.key]);
  }

  for (const m of modules.values()) {
    const own = steps.find(s => s.key === 'module:' + m.key);
    if (!own) continue;
    if (m.operation === 'delete') {
      for (const child of modules.values()) {
        if (child.operation === 'delete' && id(child.before.parentId) === id(m.id)) own.dependsOn.push('module:' + child.key);
      }
    } else if (m.parentKey) {
      const parent = modules.get(m.parentKey);
      if (parent.operation === 'create') own.dependsOn.push(...(stepFor.get(parent.key) || []));
    }
  }

  for (const style of styles) {
    for (const key of style.affects) {
      if (key === style.providerKey) continue;
      const consumer = steps.find(s => s.key === (stepFor.get(key) || [])[0]);
      const providerStep = (stepFor.get(style.providerKey) || []).at(-1);
      if (consumer && providerStep) consumer.dependsOn.push(providerStep);
    }
  }

  const initialize = new Set(source.initializePublicSettings || []);
  const publicPatches = { ...Object.fromEntries([...initialize].map(k => [k, {}])), ...(source.publicSettings || {}) };
  for (const [section, patch] of Object.entries(publicPatches)) {
    if (section !== 'navigation' && ['id', 'shId', 'siteId', 'createTime', 'updateTime'].some(k => Object.hasOwn(patch, k))) {
      fail('公共patch不能修改元数据');
    }
    const current = snapshot.publicSettings[section];
    if (section === 'navigation') {
      const built = navBuild(snapshot, patch);
      const before = navTree(current);
      if (!equal(before, built.tree)) {
        if (built.reason) block('NAVIGATION_CONTRACT_UNRESOLVED', built.reason, ['navigation']);
        steps.push({
          key: 'public:navigation',
          operation: 'navigation-save',
          dependsOn: [],
          tree: built.tree,
          expectations: built.expectations || [],
          request: built.request || null,
        });
      }
      continue;
    }
    let encodedPatch = structuredClone(patch);
    if (section === 'global' && encodedPatch.moduleStyle && typeof encodedPatch.moduleStyle === 'object') {
      if (Array.isArray(encodedPatch.moduleStyle)) fail('moduleStyle需要对象或已编码字符串');
      encodedPatch.moduleStyle = JSON.stringify(encodedPatch.moduleStyle);
    }
    encodedPatch = publicNormalize(section, encodedPatch);
    const changes = diff(current || {}, { ...(current || {}), ...encodedPatch });
    if (changes.length || initialize.has(section)) {
      const htmlKey = section === 'foot' && /^\{\{asset:([a-z][a-z0-9-]*)\}\}$/.exec(encodedPatch.customerContent || '')?.[1];
      const htmlBound = !!htmlKey && assets.get(htmlKey)?.kind === 'html';
      const built = publicBuild(section, current, encodedPatch, target, { htmlBound, initialize: initialize.has(section) });
      if (built.reason) block('PUBLIC_SAVE_SEMANTICS_UNRESOLVED', built.reason, [section]);
      const effectivePatch = built.patch || encodedPatch;
      steps.push({
        key: 'public:' + section,
        operation: 'public-patch',
        section,
        initialize: initialize.has(section),
        dependsOn: assetDependencies(effectivePatch),
        patch: effectivePatch,
        request: built.request || null,
      });
    }
  }

  for (const motion of source.verification?.motion || []) {
    if (!modules.has(motion.moduleKey) || modules.get(motion.moduleKey).operation === 'delete') {
      fail('动效验收引用了不存在或删除的模块', 'DEPENDENCY_MISSING');
    }
  }

  const ordered = orderSteps(steps.map(s => ({ ...s, dependsOn: [...new Set(s.dependsOn)] })));
  const compiled = {
    schemaVersion: 'site-compiled-plan/v1',
    runtimeFormat: 'site-run/v2-native',
    capabilityId: 'site.build',
    target,
    identity,
    consistency,
    baseSnapshotDigest: source.baseSnapshotDigest,
    files,
    styles,
    steps: ordered,
    blockers,
    warnings,
    ready: blockers.length === 0,
    status: blockers.length ? 'blocked' : 'planned',
  };
  return { compiled: { ...compiled, planHash: hash(compiled) }, loadedFiles };
}

// ── Execution & Reconciliation ───────────────────────────────────────────────

function resolveAssetTokens(value, stepStates) {
  if (typeof value === 'string') {
    return value.replace(/\{\{asset:([a-z][a-z0-9-]*)\}\}/g, (_token, key) => {
      const step = stepStates.find(s => s.stepId === 'asset:' + key);
      if (step?.status !== 'verified' || !step.receipt?.url) fail('资源尚未完成字节核验', 'DEPENDENCY_MISSING');
      return step.receipt.url;
    });
  }
  if (Array.isArray(value)) return value.map(v => resolveAssetTokens(v, stepStates));
  if (record(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveAssetTokens(v, stepStates)]));
  return value;
}

function resolveModuleRef(value, stepStates) {
  if (typeof value === 'string') return id(value);
  const s = stepStates.find(x => x.stepId === 'module:' + value.moduleKey);
  if (s?.status !== 'verified' || !s.resultId) fail('父级或模块ID尚未确认', 'DEPENDENCY_MISSING');
  return s.resultId;
}

function buildIntent(runId, target, rawSpec, stepStates, current) {
  if (rawSpec.operation === 'asset-upload') {
    return { operation: 'asset-upload', before: current, file: rawSpec.file, asset: rawSpec.asset };
  }
  const spec = resolveAssetTokens(rawSpec, stepStates);
  if (spec.operation === 'navigation-save') {
    return { operation: 'navigation-save', before: current, params: spec.request.params, tree: spec.tree, expectations: spec.expectations };
  }
  if (spec.operation === 'public-patch') {
    return { operation: 'public-patch', section: spec.section, initialize: spec.initialize === true, before: current, params: structuredClone(spec.request.params), patch: spec.patch };
  }
  if (spec.operation === 'create') {
    const marker = 'xhy-site:' + runId + ':' + spec.key;
    const settings = structuredClone(spec.request.params.settings);
    const showType = spec.request.params.showType;
    if (showType === 19) settings.customerContent += '\n<!--' + marker + '-->';
    else settings.title += ' [' + marker + ']';
    return {
      operation: 'create',
      before: current,
      marker,
      params: { ...target, parentId: resolveModuleRef(spec.request.params.parentId, stepStates), showType, settings },
    };
  }
  if (spec.operation === 'finalize-create') {
    const objectId = resolveModuleRef(spec.target, stepStates);
    const row = current.modules.find(m => m.id === objectId);
    const created = stepStates.find(s => s.stepId === 'module:' + spec.moduleKey)?.intent;
    if (!row || !created || row.showType !== spec.showType || row.parentId !== created.params.parentId || row.settings.title !== created.params.settings.title) {
      fail('新增对象标题、类型或父级已变化，不能清除标记', 'PRECONDITION_CHANGED');
    }
    return {
      operation: 'update',
      before: current,
      params: { ...target, id: objectId, parentId: row.parentId, showType: row.showType, settings: { ...structuredClone(row.settings), title: spec.desiredTitle } },
    };
  }
  const objectId = ['delete', 'update'].includes(spec.operation) ? id(spec.request.params.id) : resolveModuleRef(spec.conditionalRequest.params.id, stepStates);
  const row = current.modules.find(m => m.id === objectId);
  if (!row) fail('目标模块已不存在', 'PRECONDITION_CHANGED');
  if (spec.operation === 'update') {
    if (row.showType !== spec.request.params.showType || !UPDATE_TYPES.has(row.showType) || row.parentId !== spec.request.params.parentId) {
      fail('更新目标类型或父级不符', 'PRECONDITION_CHANGED');
    }
    return { operation: 'update', before: current, params: { ...target, id: objectId, parentId: row.parentId, showType: row.showType, settings: structuredClone(spec.request.params.settings) } };
  }
  if (spec.operation === 'delete' && current.modules.some(m => m.parentId === objectId)) fail('容器仍有子项', 'PRECONDITION_CHANGED');
  return { operation: spec.operation, before: current, params: { ...target, id: objectId }, ...(spec.operation === 'ensure-status' ? { desiredOnline: spec.desiredOnline } : {}) };
}

function reconcileIntent(intent, current, scope) {
  if (scope?.mode === 'scoped') {
    intent = { ...intent, before: projectWorld(intent.before, scope) };
    current = projectWorld(current, scope);
  }
  const expected = structuredClone(intent.before);
  const params = intent.params;
  if (intent.operation === 'navigation-save') {
    if (equal(intent.before, current)) return { status: 'unknown', error: 'RESULT_UNCONFIRMED' };
    if (!navVerify(current.publicSettings.navigation, intent.tree, intent.expectations)) {
      return { status: 'conflict', error: 'NAVIGATION_READBACK_MISMATCH' };
    }
    expected.publicSettings.navigation = current.publicSettings.navigation;
    expected.publicSettings.head.navBars = JSON.stringify(intent.tree);
    return equal(expected, current) ? { status: 'verified' } : { status: 'conflict', error: 'NAVIGATION_HEAD_OR_OTHER_CHANGED' };
  }
  if (intent.operation === 'public-patch') {
    expected.publicSettings[intent.section] = publicExpected(intent.section, expected.publicSettings[intent.section], intent.patch);
    if (intent.initialize) {
      const row = current.publicSettings[intent.section];
      if (row === null) return { status: 'unknown', error: 'RESULT_UNCONFIRMED' };
      if (intent.before.publicSettings[intent.section] !== null || !record(row)) return { status: 'conflict', error: 'PUBLIC_INITIALIZATION_CHANGED' };
      if (id(row.shId) !== id(intent.params.shId) || id(row.siteId) !== id(intent.params.siteId)) return { status: 'conflict', error: 'PUBLIC_INITIALIZATION_SCOPE' };
      id(row.id);
      if (row.webType !== 0 || typeof row.createTime !== 'string' || !row.createTime) return { status: 'conflict', error: 'PUBLIC_INITIALIZATION_METADATA' };
      for (const k of ['id', 'shId', 'siteId', 'webType', 'createTime']) expected.publicSettings[intent.section][k] = row[k];
    }
    if (equal(expected, current)) return { status: 'verified' };
    return equal(intent.before, current) ? { status: 'unknown', error: 'RESULT_UNCONFIRMED' } : { status: 'conflict', error: 'PUBLIC_FIELDS_CHANGED' };
  }
  if (intent.operation === 'create') {
    const oldIds = new Set(expected.modules.map(m => m.id));
    const candidates = current.modules.filter(m =>
      !oldIds.has(m.id) &&
      (params.showType === 19
        ? typeof m.settings.customerContent === 'string' && m.settings.customerContent.includes('<!--' + intent.marker + '-->')
        : m.settings.title === params.settings.title)
    );
    if (candidates.length !== 1) return { status: 'unknown', error: candidates.length ? 'AMBIGUOUS_CREATE' : 'CREATE_NOT_IDENTIFIED' };
    const found = candidates[0];
    if (found.parentId !== params.parentId || found.showType !== params.showType ||
      !Object.entries(params.settings).every(([k, v]) => Object.hasOwn(found.settings, k) && equal(found.settings[k], v))) {
      return { status: 'conflict', error: 'READBACK_MISMATCH' };
    }
    expected.modules.push(found);
    expected.modules.sort((a, b) => a.id.localeCompare(b.id));
    return equal(expected, current) ? { status: 'verified', resultId: found.id } : { status: 'conflict', error: 'NON_TARGET_CHANGED' };
  }
  const index = expected.modules.findIndex(m => m.id === params.id);
  if (index < 0) fail('意图缺少旧模块', 'RUN_CORRUPT');
  if (intent.operation === 'delete') expected.modules.splice(index, 1);
  else if (intent.operation === 'update') expected.modules[index].settings = params.settings;
  else expected.modules[index].online = intent.desiredOnline;
  if (equal(expected, current)) return { status: 'verified', resultId: params.id };
  if (intent.operation === 'delete') {
    const deleted = intent.before.modules[index];
    const siblings = intent.before.modules.filter(m => m.parentId === '0').sort((a, b) => a.sortOrder - b.sortOrder);
    if (deleted.parentId === '0' && siblings.every((m, i) => Number.isSafeInteger(m.sortOrder) && m.sortOrder === i + 1)) {
      const changes = [];
      for (const m of expected.modules) {
        if (m.parentId === '0' && m.sortOrder > deleted.sortOrder) {
          changes.push({ id: m.id, before: m.sortOrder, after: m.sortOrder - 1 });
          m.sortOrder--;
        }
      }
      if (changes.length && equal(expected, current)) return { status: 'verified', resultId: params.id };
    }
  }
  return equal(intent.before, current) ? { status: 'unknown', error: 'RESULT_UNCONFIRMED' } : { status: 'conflict', error: 'NON_TARGET_CHANGED' };
}

function writeSpecFor(spec, intent) {
  if (spec.operation === 'public-patch') {
    const cap = { global: 'Global', head: 'Head', foot: 'Foot' }[spec.section];
    return { method: 'json', path: `/infoApp/web/update${cap}Setting`, params: intent.params };
  }
  if (intent.operation === 'navigation-save') return { method: 'form', path: '/infoApp/web/saveNavBars', params: intent.params };
  if (intent.operation === 'create') return { method: 'json', path: '/infoApp/web/addModule', params: intent.params };
  if (intent.operation === 'update') return { method: 'json', path: '/infoApp/web/updateModule', params: intent.params };
  if (intent.operation === 'ensure-status') return { method: 'form', path: '/infoApp/web/updateModuleStatus', params: intent.params };
  if (intent.operation === 'delete') return { method: 'form', path: '/infoApp/web/deleteModule', params: intent.params };
  fail('未知构建写步骤：' + intent.operation, 'CONTRACT_UNRESOLVED');
}

function readJsonInputFile(filePath, label) {
  if (typeof filePath !== 'string' || !filePath.trim()) fail(label + ' 必须为非空路径');
  const absolute = path.resolve(filePath);
  let stat;
  try { stat = fs.statSync(absolute); } catch { fail(label + ' 不存在：' + absolute); }
  if (!stat.isFile()) fail(label + ' 必须为普通文件：' + absolute);
  try { return { file: absolute, value: parseJson(fs.readFileSync(absolute, 'utf8')) }; }
  catch { fail(label + ' 不是有效 JSON：' + absolute); }
}

export async function siteBuild(input, _config, context = {}) {
  const sel = parseSiteSelector(input, { requireBranchId: true });
  const planDoc = readJsonInputFile(input.planFile, 'planFile');
  const snapshotDoc = readJsonInputFile(input.snapshotFile, 'snapshotFile');
  const same = (a, b) => String(a ?? '') === String(b ?? '');
  if (!same(planDoc.value.target?.shId, sel.shId) || !same(planDoc.value.target?.siteId, sel.siteId) ||
    !same(planDoc.value.identity?.branchId, sel.branchId) || !same(planDoc.value.identity?.adminId, sel.adminId)) {
    fail('方案 target/identity 与输入不一致，未写入');
  }
  if (!same(snapshotDoc.value.target?.shId, sel.shId) || !same(snapshotDoc.value.target?.siteId, sel.siteId)) {
    fail('盘点 target 与输入不一致，未写入');
  }
  if (planDoc.value.baseSnapshotDigest !== snapshotDoc.value.snapshotDigest) {
    fail('方案 baseSnapshotDigest 与盘点摘要不一致，未写入');
  }

  const work = process.cwd();
  const runDir = path.join(work, 'site-build-run');
  if (fs.existsSync(runDir)) fail('构建运行目录已存在，拒绝覆盖：' + runDir);

  const identity = await resolveAssociationIdentity(context, sel);
  const { compiled, loadedFiles } = compileSitePlan(planDoc.value, snapshotDoc.value, { baseDir: path.dirname(planDoc.file) });
  if (!compiled.ready) fail('site.build 方案未就绪，blockers=' + compiled.blockers.length + '；未写入', 'PLAN_BLOCKED');

  // Freeze sources in work/site-build-run
  const sourcesDir = path.join(runDir, 'sources');
  fs.mkdirSync(sourcesDir, { recursive: true });
  for (const [rel, bytes] of loadedFiles) {
    const dest = path.join(sourcesDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes, { flag: 'wx', mode: 0o600 });
  }
  await context.progress?.(1, 4);

  const runId = crypto.randomUUID();
  const scope = compiled.consistency;
  const inspectOpts = scope?.mode === 'scoped'
    ? { includeCategories: scope.categories.length > 0, includeSlides: false }
    : {};
  const target = { shId: sel.shId, siteId: sel.siteId };
  let lastObservation = null;

  const observe = async () => {
    const snap = await collectSiteSnapshot(context, identity, target, inspectOpts);
    validateSnapshot(snap, target, identity, consistencyNeeds(scope));
    lastObservation = { snapshotDigest: snap.snapshotDigest, checkedAt: snap.checkedAt };
    return snapshotToWorld(snap);
  };

  let expectedWorld = snapshotToWorld(snapshotDoc.value);
  let current = await observe();
  if (!worldMatches(expectedWorld, current, scope)) {
    fail('受管配置或真实依赖已变化；停止覆盖', 'PRECONDITION_CHANGED');
  }
  await context.progress?.(2, 4);

  const stepStates = compiled.steps.map(s => ({ stepId: s.key, status: 'planned', resultId: null, receipt: s.receipt ?? null }));

  // Verify reuse receipts up front (read-only)
  for (const spec of compiled.steps.filter(s => s.operation === 'asset-reuse')) {
    const row = stepStates.find(s => s.stepId === spec.key);
    await verifyUploadedUrl(spec.receipt.url, { bytes: spec.file.bytes, sha256: spec.file.sha256 });
    row.status = 'verified';
    row.receipt = spec.receipt;
  }

  // Execute steps sequentially with readback verification
  for (const spec of compiled.steps) {
    const row = stepStates.find(s => s.stepId === spec.key);
    if (row.status === 'verified') continue;
    if (spec.dependsOn.some(dep => stepStates.find(s => s.stepId === dep)?.status !== 'verified')) {
      fail('依赖步骤尚未核验：' + spec.key, 'DEPENDENCY_MISSING');
    }
    current = await observe();
    if (!worldMatches(expectedWorld, current, scope)) {
      fail('写前受管配置或真实依赖变化；停止覆盖', 'PRECONDITION_CHANGED');
    }
    const intent = buildIntent(runId, target, spec, stepStates, current);
    row.intent = intent;

    if (spec.operation === 'ensure-status' && current.modules.find(m => m.id === intent.params.id)?.online === intent.desiredOnline) {
      row.status = 'verified';
      row.resultId = intent.params.id;
      expectedWorld = current;
      continue;
    }

    if (spec.operation === 'asset-upload') {
      const frozenFile = path.join(sourcesDir, spec.file.path);
      const uploaded = await adminUploadCos(context, {
        filePath: frozenFile,
        typeName: spec.asset.format === 'html' ? 'fullInput' : 'ueditor',
        contentType: spec.asset.uploadContentType,
        fileName: spec.asset.name,
        registerCosInfo: false,
      });
      const receipt = {
        key: uploaded.key,
        url: uploaded.url,
        configVersion: 1,
        sha256: spec.file.sha256,
        bytes: spec.file.bytes,
        mime: spec.asset.mime,
      };
      if (spec.asset.format === 'html' && !htmlUrl(receipt.url, sel.shId)) {
        fail('HTML对象未返回预期fullInput目录和txt地址', 'CONTRACT_DRIFT');
      }
      validateReuseReceipt(sel.shId, receipt, { sha256: spec.file.sha256, bytes: spec.file.bytes, mime: spec.asset.mime });
      await verifyUploadedUrl(receipt.url, { bytes: spec.file.bytes, sha256: spec.file.sha256 });
      current = await observe();
      if (!worldMatches(intent.before, current, scope)) fail('资源上传后站点意外变化', 'NON_TARGET_CHANGED');
      row.receipt = receipt;
      row.status = 'verified';
      expectedWorld = current;
      continue;
    }

    const req = writeSpecFor(spec, intent);
    await adminWrite(context, req.method, req.path, req.params, 60000);
    current = await observe();
    const outcome = reconcileIntent(intent, current, scope);
    if (outcome.status !== 'verified') {
      fail(`步骤 ${spec.key} 回查未通过（${outcome.status}: ${outcome.error}）`, outcome.error || 'READBACK_MISMATCH');
    }
    row.status = 'verified';
    if (outcome.resultId) row.resultId = outcome.resultId;
    expectedWorld = current;
  }

  await context.progress?.(3, 4);
  const finalObservation = lastObservation;
  const report = {
    schemaVersion: 1,
    capabilityId: 'site.build',
    runId,
    target,
    identity: { shId: sel.shId, branchId: sel.branchId, adminId: sel.adminId },
    planHash: compiled.planHash,
    snapshotDigest: finalObservation?.snapshotDigest ?? null,
    buildStatus: 'completed',
    steps: stepStates.map(s => ({ stepId: s.stepId, status: s.status, resultId: s.resultId })),
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-build-report.json', report);
  await context.progress?.(4, 4);

  return {
    schemaVersion: 1,
    capabilityId: 'site.build',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: sel.shId, branchId: sel.branchId, adminId: sel.adminId },
    runDir,
    planHash: compiled.planHash,
    snapshotDigest: finalObservation?.snapshotDigest ?? null,
    buildStatus: 'completed',
    reportFile,
    reportSha256,
    observedAt: new Date().toISOString(),
  };
}

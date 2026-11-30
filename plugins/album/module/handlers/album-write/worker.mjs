// Native isolated handler: album.create via xhy.identity/v1 + xhy.admin.read/v1 + xhy.admin.write/v1.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DIGITS = /^[0-9]{1,20}$/;
const fail = m => { throw new Error(m); };

function checkId(value, name) {
  if (typeof value !== 'string' || !DIGITS.test(value)) fail(name + ' 必须为 1–20 位数字字符串');
  return value;
}

function normalizeId(value) {
  if (!(typeof value === 'string' && /^\d+$/.test(value)) &&
      !(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)) {
    fail('ID 缺失或精度不安全');
  }
  return BigInt(value).toString();
}

function normalizeDateTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}:\d{2})?$/.test(value)) {
    fail('publishTime 格式应为 YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ss');
  }
  const full = value.length === 10 ? value + ' 00:00:00' : value;
  const parsed = new Date(full.replace(' ', 'T') + 'Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 19).replace('T', ' ') !== full) {
    fail('publishTime 日期无效');
  }
  return full;
}

function normalizeImages(value) {
  if (!Array.isArray(value) || !value.length || value.length > 20) fail('相册 images 必须为 1–20 个 URL');
  return value.map(v => {
    if (typeof v !== 'string') fail('图片必须为 URL 字符串');
    let u;
    try { u = new URL(v); } catch { fail('图片 URL 无效'); }
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) fail('图片必须为无凭证的 HTTP(S) URL');
    return v;
  });
}

function findGrant(context, iface) {
  const grant = Array.isArray(context?.services) ? context.services.find(s => s.interface === iface) : undefined;
  if (!grant || typeof context?.service !== 'function') fail('缺少受控平台服务授权：' + iface);
  return grant.serviceHandle;
}

async function callRead(context, iface, payload) {
  const reply = await context.service(findGrant(context, iface), payload);
  return reply && typeof reply === 'object' && 'output' in reply ? reply.output : reply;
}

async function callWrite(context, payload, effectId) {
  const reply = await context.service(findGrant(context, 'xhy.admin.write/v1'), payload, effectId);
  return {
    output: reply && typeof reply === 'object' && 'output' in reply ? reply.output : reply,
    receipt: reply && typeof reply === 'object' && 'receipt' in reply ? reply.receipt : null,
  };
}

async function persistReport(filename, report, context) {
  const reportFile = path.join(process.cwd(), filename);
  const bytes = Buffer.from(JSON.stringify(report, null, 2) + '\n', 'utf8');
  const fd = fs.openSync(reportFile, 'wx', 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  const reportSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  if (typeof context?.artifact === 'function') {
    await context.artifact({ path: filename, sha256: reportSha256, bytes: bytes.length, mediaType: 'application/json' });
  }
  return { reportFile, reportSha256 };
}

function readInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('输入必须为对象');
  if (!input.target || typeof input.target !== 'object' || Array.isArray(input.target)) fail('输入缺少 target');
  const shId = checkId(input.target.shId, 'target.shId');
  const identity = input.identity;
  if (!identity || typeof identity !== 'object' || Array.isArray(identity)) fail('identity 必须为对象');
  const branchId = checkId(identity.branchId, 'identity.branchId');
  const adminId = checkId(identity.adminId, 'identity.adminId');
  const rawRows = Array.isArray(input.args) ? input.args : [input.args];
  if (!rawRows.length || rawRows.length > 20) fail('args 必须为 1–20 条相册');
  const titles = new Set();
  const rows = rawRows.map(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) fail('每条相册必须为对象');
    if (typeof row.title !== 'string' || !row.title.trim()) fail('相册 title 不能为空');
    if (titles.has(row.title)) fail('输入包含重复标题：' + row.title);
    titles.add(row.title);
    return {
      title: row.title,
      shootingTime: normalizeDateTime(row.publishTime),
      images: normalizeImages(row.images),
      photoIds: [],
      receipts: [],
      albumId: null,
      stage: 'planned',
    };
  });
  return { shId, branchId, adminId, rows };
}

async function checkTitle(context, title) {
  const res = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/album/list',
    params: { page: 1, limit: 100, keyword: title },
  });
  const data = res?.data;
  if (!Array.isArray(data?.list) || !/^\d+$/.test(String(data.count))) fail('相册标题查重响应无效');
  if (Number(data.count) || data.list.length) fail('发现匹配标题，请先核对已有相册：' + title);
}

async function verifyCreated(context, row, shId, branchId) {
  const res = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/album/' + row.albumId + '/detail',
    params: {},
  });
  const data = res?.data;
  const a = data?.album;
  if (!a || normalizeId(a.id) !== row.albumId || normalizeId(a.shId) !== shId || normalizeId(a.branchId) !== branchId) {
    fail('相册创建目标归属不符');
  }
  if (!Array.isArray(data.photoList)) fail('相册创建回查缺少 photoList');
  const sorted = [...data.photoList].sort((x, y) => Number(x.sortOrder) - Number(y.sortOrder));
  if (a.title !== row.title ||
      a.shootingTime !== row.shootingTime ||
      Number(a.publishStatus) !== 0 ||
      Number(a.type) !== 1 ||
      a.thumbImg !== row.images[0] ||
      Number(a.photoCount) !== row.images.length ||
      sorted.length !== row.images.length ||
      sorted.some((p, i) => normalizeId(p.id) !== row.photoIds[i] || p.photo !== row.images[i] || Number(p.online) !== 1)) {
    fail('相册创建回查不一致');
  }
  return data;
}

export async function create(input, _config, context = {}) {
  const frozen = readInput(input);
  const who = await callRead(context, 'xhy.identity/v1', {});
  if (normalizeId(who.shId) !== frozen.shId || normalizeId(who.branchId ?? '0') !== frozen.branchId || normalizeId(who.adminId) !== frozen.adminId) {
    fail('冻结服务身份与输入目标/身份不一致');
  }

  // Pre-flight duplicate title check across all rows before any write
  for (const row of frozen.rows) {
    await checkTitle(context, row.title);
  }

  let writeCount = 0;
  const totalSteps = frozen.rows.length;
  const albums = [];
  for (let idx = 0; idx < frozen.rows.length; idx++) {
    const row = frozen.rows[idx];
    for (let imgIdx = 0; imgIdx < row.images.length; imgIdx++) {
      const photoRes = await callWrite(context, {
        method: 'form',
        path: '/album_photo/add',
        params: { photo: row.images[imgIdx], type: 1, online: 1 },
      }, 'album-photo-' + idx + '-' + imgIdx);
      const photoId = normalizeId(photoRes.output?.data);
      row.photoIds.push(photoId);
      if (photoRes.receipt) row.receipts.push(photoRes.receipt);
      writeCount++;
    }

    const created = await callWrite(context, {
      method: 'form',
      path: '/album/addV2',
      params: {
        title: row.title,
        shootingTime: row.shootingTime,
        thumbImg: row.images[0],
        type: 1,
        tagId: '',
        source: '',
        publishStatus: 0,
        photoCount: row.images.length,
        addPhotoList: row.photoIds.join(','),
      },
    }, 'album-create-' + idx);
    row.albumId = normalizeId(created.output?.data?.id);
    if (created.receipt) row.receipts.push(created.receipt);
    writeCount++;

    await verifyCreated(context, row, frozen.shId, frozen.branchId);
    row.stage = 'verified';
    albums.push({
      index: idx,
      albumId: row.albumId,
      title: row.title,
      photoCount: row.images.length,
      status: 'verified',
    });
    await context.progress?.(idx + 1, totalSteps);
  }

  const identity = { shId: frozen.shId, branchId: frozen.branchId, adminId: frozen.adminId };
  const report = {
    schemaVersion: 1,
    command: 'create',
    status: 'complete',
    identity,
    writeCount,
    records: frozen.rows,
    albums,
  };
  const { reportFile, reportSha256 } = await persistReport('album-create-report.json', report, context);

  return {
    schemaVersion: 1,
    capabilityId: 'album.create',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    albums,
    writeCount,
    reportFile,
    reportSha256,
    observedAt: new Date().toISOString(),
  };
}

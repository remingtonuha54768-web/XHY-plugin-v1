// Native isolated handler: album.detail via xhy.identity/v1 + xhy.admin.read/v1 (zero credentials/CLI).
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

function findGrant(context, iface) {
  const grant = Array.isArray(context?.services) ? context.services.find(s => s.interface === iface) : undefined;
  if (!grant || typeof context?.service !== 'function') fail('缺少受控平台服务授权：' + iface);
  return grant.serviceHandle;
}

async function callRead(context, iface, payload) {
  const reply = await context.service(findGrant(context, iface), payload);
  return reply && typeof reply === 'object' && 'output' in reply ? reply.output : reply;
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
  const identity = input.identity ?? {};
  if (!identity || typeof identity !== 'object' || Array.isArray(identity)) fail('identity 必须为对象');
  const selectors = {};
  for (const key of ['branchId', 'adminId']) {
    if (identity[key] !== undefined) selectors[key] = checkId(identity[key], 'identity.' + key);
  }
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) fail('输入缺少 args');
  for (const key of Object.keys(args)) if (key !== 'albumId') fail('args 只接受 albumId');
  const albumId = checkId(args.albumId, 'args.albumId');
  return { shId, selectors, albumId };
}

export async function detail(input, _config, context = {}) {
  const selector = readInput(input);
  const who = await callRead(context, 'xhy.identity/v1', {});
  const shId = normalizeId(who.shId);
  const branchId = normalizeId(who.branchId ?? '0');
  const adminId = normalizeId(who.adminId);
  if (shId !== selector.shId) fail('冻结服务身份 shId 与输入目标不符');
  if (selector.selectors.branchId !== undefined && branchId !== selector.selectors.branchId) fail('冻结服务身份 branchId 与输入选择器不符');
  if (selector.selectors.adminId !== undefined && adminId !== selector.selectors.adminId) fail('冻结服务身份 adminId 与输入选择器不符');

  const res = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/album/' + selector.albumId + '/detail',
    params: {},
  });
  const data = res?.data;
  const album = data?.album;
  if (!album || typeof album !== 'object' || Array.isArray(album)) fail('相册详情缺少 album');
  if (normalizeId(album.id) !== selector.albumId || normalizeId(album.shId) !== shId ||
      (branchId !== '0' && normalizeId(album.branchId) !== branchId)) {
    fail('相册详情归属不符');
  }
  if (!Array.isArray(data.photoList)) fail('相册详情缺少 photoList');
  for (const p of data.photoList) {
    if (normalizeId(p?.albumId) !== selector.albumId || normalizeId(p?.shId) !== shId) fail('相册图片归属不符');
  }
  const uplineCount = Number(data.uplineCount ?? 0);
  if (!Number.isSafeInteger(uplineCount) || uplineCount < 0) fail('相册详情 uplineCount 无效');

  const identity = { shId, branchId, adminId };
  const report = {
    schemaVersion: 1,
    command: 'detail',
    status: 'complete',
    identity,
    albumId: selector.albumId,
    data: { album, photoList: data.photoList, uplineCount },
  };
  const { reportFile, reportSha256 } = await persistReport('album-detail-report.json', report, context);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'album.detail',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity,
    data: { album, photoList: data.photoList, uplineCount, reportFile, reportSha256 },
    observedAt: new Date().toISOString(),
  };
}

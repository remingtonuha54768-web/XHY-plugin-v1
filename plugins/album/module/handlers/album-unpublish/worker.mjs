// Native isolated handler: album.unpublish via xhy.identity/v1 + xhy.admin.read/v1 + xhy.admin.write/v1.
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
  if (!identity || typeof identity !== 'object' || Array.isArray(identity)) fail('输入缺少 identity');
  const branchId = checkId(identity.branchId, 'identity.branchId');
  const adminId = checkId(identity.adminId, 'identity.adminId');
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) fail('输入缺少 args');
  for (const key of Object.keys(args)) if (key !== 'albumId') fail('args 只接受 albumId');
  const albumId = checkId(args.albumId, 'args.albumId');
  return { shId, branchId, adminId, albumId };
}

async function fetchVerifiedDetail(context, albumId, shId, branchId) {
  const res = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/album/' + albumId + '/detail',
    params: {},
  });
  const data = res?.data;
  const album = data?.album;
  if (!album || typeof album !== 'object' || Array.isArray(album)) fail('相册详情缺少 album');
  if (normalizeId(album.id) !== albumId || normalizeId(album.shId) !== shId ||
      (branchId !== '0' && normalizeId(album.branchId) !== branchId)) {
    fail('相册详情归属不符');
  }
  if (!Array.isArray(data.photoList)) fail('相册详情缺少 photoList');
  return data;
}

export async function unpublish(input, _config, context = {}) {
  const frozen = readInput(input);
  const who = await callRead(context, 'xhy.identity/v1', {});
  if (normalizeId(who.shId) !== frozen.shId || normalizeId(who.branchId ?? '0') !== frozen.branchId || normalizeId(who.adminId) !== frozen.adminId) {
    fail('冻结服务身份与输入目标/身份不一致');
  }

  const beforeData = await fetchVerifiedDetail(context, frozen.albumId, frozen.shId, frozen.branchId);
  const beforeAlbum = beforeData.album;
  if (Number(beforeAlbum.type) !== 1) fail('仅支持图片相册');
  const before = Number(beforeAlbum.publishStatus);
  if (!Number.isInteger(before) || before < 0 || before > 1) fail('相册下线前 publishStatus 无效');

  let receipt = null;
  let writeCount = 0;
  if (before !== 0) {
    const written = await callWrite(context, {
      method: 'form',
      path: '/album/publish',
      params: { id: frozen.albumId, publishStatus: 0, type: 1 },
    }, 'album-unpublish-' + frozen.albumId);
    receipt = written.receipt;
    writeCount = 1;
  }
  await context.progress?.(1, 2);

  const afterData = await fetchVerifiedDetail(context, frozen.albumId, frozen.shId, frozen.branchId);
  const afterAlbum = afterData.album;
  if (Number(afterAlbum.publishStatus) !== 0 ||
      afterAlbum.shootingTime !== beforeAlbum.shootingTime ||
      afterAlbum.title !== beforeAlbum.title ||
      Number(afterAlbum.photoCount) !== Number(beforeAlbum.photoCount)) {
    fail('相册下线回查不一致');
  }

  const identity = { shId: frozen.shId, branchId: frozen.branchId, adminId: frozen.adminId };
  const report = {
    schemaVersion: 1,
    command: 'unpublish',
    status: 'complete',
    identity,
    albumId: frozen.albumId,
    beforePublishStatus: before,
    afterPublishStatus: 0,
    writeCount,
    receipt,
    before: beforeAlbum,
    after: afterAlbum,
  };
  const { reportFile, reportSha256 } = await persistReport('album-unpublish-report.json', report, context);
  await context.progress?.(2, 2);

  return {
    schemaVersion: 1,
    capabilityId: 'album.unpublish',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    albumId: frozen.albumId,
    beforePublishStatus: before,
    afterPublishStatus: 0,
    writeCount,
    reportFile,
    reportSha256,
    observedAt: new Date().toISOString(),
  };
}

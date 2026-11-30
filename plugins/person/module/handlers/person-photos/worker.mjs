// Native isolated handler: person.photos.{preview,upload,verify} via ServiceBroker (zero credentials/CLI).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DIGITS = /^[0-9]{1,20}$/;
const fail = m => { throw new Error(m); };

function checkId(value, name) {
  if (typeof value !== 'string' || !DIGITS.test(value)) fail(name + ' 必须为 1–20 位数字字符串');
  return value;
}

function normalizeId(value, label = 'ID') {
  if (!(typeof value === 'string' && /^\d+$/.test(value)) &&
      !(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)) {
    fail(label + ' 缺失或精度不安全');
  }
  return BigInt(value).toString();
}

function parseLosslessJson(text) {
  return JSON.parse(String(text).replace(/^\uFEFF/, ''), (_k, v, ctx) => {
    if (typeof v === 'number' && ctx && typeof ctx.source === 'string' && /^-?\d+$/.test(ctx.source)) {
      const n = BigInt(ctx.source);
      if (n > BigInt(Number.MAX_SAFE_INTEGER) || n < BigInt(Number.MIN_SAFE_INTEGER)) return ctx.source;
    }
    return v;
  });
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function imageInfo(bytes) {
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return { ext: '.jpg', contentType: 'image/jpeg' };
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return { ext: '.png', contentType: 'image/png' };
  fail('仅支持实际内容为 JPEG 或 PNG 的照片');
}

function scanPhotos(directory) {
  const phones = new Set(), records = [], issues = [];
  for (const file of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!file.isFile()) { issues.push({ file: file.name, error: '非普通文件，未递归读取' }); continue; }
    const parsed = path.parse(file.name), phone = parsed.name;
    if (!/^1\d{10}$/.test(phone) || !/^\.(jpg|jpeg|png)$/i.test(parsed.ext)) {
      issues.push({ file: file.name, error: '文件名应为11位手机号.jpg/jpeg/png' }); continue;
    }
    if (phones.has(phone)) { issues.push({ file: file.name, error: '同一手机号有多张照片' }); continue; }
    phones.add(phone);
    try {
      const bytes = fs.readFileSync(path.join(directory, file.name));
      records.push({ phone, file: file.name, sha256: sha256(bytes), bytes: bytes.length, ...imageInfo(bytes) });
    } catch (error) {
      issues.push({ file: file.name, error: error.message });
    }
  }
  if (!records.length) issues.push({ error: '没有可处理照片' });
  return { records, issues };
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

async function callEffect(context, iface, payload, effectId) {
  const reply = await context.service(findGrant(context, iface), payload, effectId);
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
  const reportSha256 = sha256(bytes);
  if (typeof context?.artifact === 'function') {
    await context.artifact({ path: filename, sha256: reportSha256, bytes: bytes.length, mediaType: 'application/json' });
  }
  return { reportFile, reportSha256 };
}

async function allPersonsByKeyword(context, keyword) {
  const rows = [], seen = new Set();
  let expected;
  for (let page = 1; page <= 100; page++) {
    const res = await callRead(context, 'xhy.admin.read/v1', {
      method: 'json',
      path: '/user/manage/getPersonList',
      params: { page, size: 100, keyword },
    });
    let data = res?.data;
    if (data && typeof data === 'object' && !Array.isArray(data) && Object.keys(data).length === 0) {
      data = { list: [], total: 0 };
    }
    if (!data || typeof data !== 'object' || !Array.isArray(data.list)) fail('个人列表响应缺少 list');
    const total = Number(data.total);
    if (!Number.isSafeInteger(total) || total < 0) fail('个人列表 total 无效');
    if (expected === undefined) expected = total;
    if (expected !== total) fail('分页期间个人总数变化');
    for (const row of data.list) {
      const uid = normalizeId(row?.userId, 'userId');
      if (seen.has(uid)) fail('分页包含重复 userId');
      seen.add(uid);
      rows.push(row);
    }
    if (rows.length > expected) fail('返回记录超过 total');
    if (rows.length === expected) return { list: rows, total: expected };
    if (!data.list.length) fail('分页提前结束');
  }
  fail('按手机号搜索超过 100 页');
}

async function getPerson(context, shId, userId) {
  const uid = normalizeId(userId, 'userId');
  const res = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/user/manage/getUserInfo',
    params: { userId: uid },
  });
  const data = res?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail('个人详情响应缺少 data');
  if (normalizeId(data.id, '详情 id') !== uid || normalizeId(data.shId, '详情 shId') !== shId) fail('个人详情归属不符');
  return data;
}

function locatePhotoField(data, shId, userId) {
  const found = [];
  function walk(v) {
    if (!v || typeof v !== 'object') return;
    if (v.fieldProperty === 'idPhoto') found.push(v);
    for (const child of Object.values(v)) walk(child);
  }
  walk(data);
  if (found.length !== 1) fail('免冠寸照字段不唯一或不存在');
  const f = found[0];
  if (normalizeId(f.shId) !== shId || normalizeId(f.recordId) !== userId || f.paramType !== 'imgUpload') {
    fail('免冠寸照字段归属或类型不符');
  }
  normalizeId(f.id, 'fieldId');
  normalizeId(f.answerId, 'answerId');
  return f;
}

async function getPhotoField(context, shId, userId) {
  const uid = normalizeId(userId, 'userId');
  const res = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/user/manage/userFields',
    params: { shId, userId: uid },
  });
  return locatePhotoField(res?.data, shId, uid);
}

async function verifyPhotoRecord(context, shId, record) {
  const detail = await getPerson(context, shId, record.userId);
  const field = await getPhotoField(context, shId, record.userId);
  if (String(detail.mobile) !== record.phone ||
      detail.idPhoto !== record.url ||
      normalizeId(field.id) !== normalizeId(record.fieldId) ||
      field.answerItems?.length !== 1 ||
      field.answerItems[0].answer !== record.url) {
    fail('免冠寸照回查不一致');
  }
}

function readInput(mode, input) {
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
  if (mode === 'verify') {
    for (const key of Object.keys(args)) if (key !== 'reportFile') fail('args 只接受 reportFile');
    if (typeof args.reportFile !== 'string' || !args.reportFile.trim()) fail('args.reportFile 必须为非空路径');
    const reportPath = path.resolve(args.reportFile);
    if (!fs.existsSync(reportPath) || !fs.statSync(reportPath).isFile()) fail('args.reportFile 不存在或不是文件');
    return { shId, selectors, reportPath };
  }
  for (const key of Object.keys(args)) if (key !== 'dir') fail('args 只接受 dir');
  if (typeof args.dir !== 'string' || !args.dir.trim()) fail('args.dir 必须为非空照片目录路径');
  const dirPath = path.resolve(args.dir);
  if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) fail('args.dir 不存在或不是目录');
  return { shId, selectors, dirPath };
}

async function resolveIdentity(context, selector) {
  const who = await callRead(context, 'xhy.identity/v1', {});
  const shId = normalizeId(who.shId, 'shId');
  const branchId = normalizeId(who.branchId ?? '0', 'branchId');
  const adminId = normalizeId(who.adminId, 'adminId');
  if (shId !== selector.shId) fail('冻结服务身份 shId 与输入目标不符');
  if (selector.selectors.branchId !== undefined && branchId !== selector.selectors.branchId) fail('冻结服务身份 branchId 与选择器不符');
  if (selector.selectors.adminId !== undefined && adminId !== selector.selectors.adminId) fail('冻结服务身份 adminId 与选择器不符');
  return {
    identity: { shId, branchId, adminId },
    chamber: typeof who.chamberName === 'string' ? { chamberName: who.chamberName } : {},
  };
}

async function preparePlan(context, shId, dirPath) {
  const scan = scanPhotos(dirPath);
  const plan = { directory: path.resolve(dirPath), records: [], issues: scan.issues };
  for (const photo of scan.records) {
    const { list } = await allPersonsByKeyword(context, photo.phone);
    const hits = list.filter(row => String(row.mobile) === photo.phone);
    if (hits.length !== 1) {
      plan.issues.push({
        file: photo.file,
        phone: photo.phone,
        error: hits.length ? '精确匹配多个个人' : (list.length ? '搜索有结果但手机号无法精确验证' : '个人列表未找到'),
      });
      continue;
    }
    const userId = normalizeId(hits[0].userId, 'userId');
    const detail = await getPerson(context, shId, userId);
    if (String(detail.mobile) !== photo.phone) fail('详情手机号与照片不符');
    const field = await getPhotoField(context, shId, userId);
    plan.records.push({ ...photo, userId, fieldId: normalizeId(field.id), stage: 'planned' });
  }
  plan.ready = plan.issues.length === 0;
  return plan;
}

export async function preview(input, _config, context = {}) {
  const selector = readInput('preview', input);
  const { identity, chamber } = await resolveIdentity(context, selector);
  const plan = await preparePlan(context, identity.shId, selector.dirPath);
  const report = {
    ...identity,
    ...chamber,
    command: 'photos',
    preview: true,
    status: plan.ready ? 'complete' : 'blocked',
    plan,
    completedAt: new Date().toISOString(),
  };
  const { reportFile, reportSha256 } = await persistReport('person-photos-preview-report.json', report, context);
  await context.progress?.(1, 1);
  return {
    schemaVersion: 1,
    capabilityId: 'person.photos.preview',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity,
    ...chamber,
    data: {
      preview: true,
      ready: Boolean(plan.ready),
      photoCount: plan.records.length,
      report,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

export async function upload(input, _config, context = {}) {
  const selector = readInput('upload', input);
  const { identity, chamber } = await resolveIdentity(context, selector);
  const plan = await preparePlan(context, identity.shId, selector.dirPath);
  if (!plan.ready || plan.issues.length) fail('预检有未匹配、重名或格式问题，未执行上传');

  const total = plan.records.length;
  for (let i = 0; i < total; i++) {
    const record = plan.records[i];
    if (record.stage !== 'planned') fail('不能重放已有执行记录');
    const filePath = path.join(plan.directory, record.file);
    const bytes = fs.readFileSync(filePath);
    if (sha256(bytes) !== record.sha256) fail('预检后照片内容发生变化：' + record.file);

    const detail = await getPerson(context, identity.shId, record.userId);
    if (String(detail.mobile) !== record.phone) fail('手机号发生变化，停止上传');
    const field = await getPhotoField(context, identity.shId, record.userId);
    if (normalizeId(field.id) !== record.fieldId) fail('免冠寸照字段发生变化');

    const img = imageInfo(bytes);
    const fileName = record.phone + img.ext;
    const keyTag = record.sha256.slice(0, 12);

    const uploaded = await callEffect(context, 'xhy.admin.upload/v1', {
      kind: 'cos',
      filePath,
      typeName: 'form',
      contentType: img.contentType,
      fileName,
      registerCosInfo: true,
    }, `person-photo-upload-${i}-${keyTag}`);

    record.url = uploaded.output.url;
    record.key = uploaded.output.key;
    if (uploaded.output.etag) record.etag = uploaded.output.etag;
    record.stage = 'uploaded';

    const saved = await callEffect(context, 'xhy.admin.write/v1', {
      method: 'json',
      path: '/form/updateSingleFieldAns',
      params: {
        fieldId: record.fieldId,
        recordId: record.userId,
        answers: [{ answer: uploaded.output.url }],
        answerId: normalizeId(field.answerId, 'answerId'),
      },
    }, `person-photo-save-${i}-${keyTag}`);

    record.receipts = [uploaded.receipt, saved.receipt].filter(Boolean);
    record.stage = 'saved';

    await verifyPhotoRecord(context, identity.shId, record);
    record.stage = 'verified';
    record.verifiedAt = new Date().toISOString();
    await context.progress?.(i + 1, total);
  }

  const report = {
    ...identity,
    ...chamber,
    command: 'photos',
    preview: false,
    status: 'complete',
    plan,
    completedAt: new Date().toISOString(),
  };
  const { reportFile, reportSha256 } = await persistReport('person-photos-upload-report.json', report, context);
  const verifiedCount = plan.records.filter(r => r.stage === 'verified').length;

  return {
    schemaVersion: 1,
    capabilityId: 'person.photos.upload',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    ...chamber,
    data: {
      preview: false,
      ready: true,
      photoCount: plan.records.length,
      verifiedCount,
      report,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

export async function verify(input, _config, context = {}) {
  const selector = readInput('verify', input);
  const { identity, chamber } = await resolveIdentity(context, selector);
  const saved = parseLosslessJson(fs.readFileSync(selector.reportPath, 'utf8'));
  if (!saved || typeof saved !== 'object' || saved.command !== 'photos' || saved.preview || !saved.plan ||
      normalizeId(saved.shId) !== identity.shId ||
      normalizeId(saved.branchId ?? '0') !== identity.branchId ||
      normalizeId(saved.adminId) !== identity.adminId) {
    fail('报告类型或身份不符');
  }

  const records = Array.isArray(saved.plan.records) ? saved.plan.records : [];
  const results = [];
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record?.url) {
      results.push({ phone: record?.phone, status: '未记录上传地址' });
      continue;
    }
    await verifyPhotoRecord(context, identity.shId, record);
    results.push({ phone: record.phone, userId: normalizeId(record.userId, 'userId'), status: 'verified' });
    await context.progress?.(i + 1, Math.max(records.length, 1));
  }

  const report = {
    ...identity,
    ...chamber,
    command: 'verify',
    status: 'complete',
    sourceReport: selector.reportPath,
    results,
    completedAt: new Date().toISOString(),
  };
  const { reportFile, reportSha256 } = await persistReport('person-photos-verify-report.json', report, context);
  const verifiedCount = results.filter(r => r.status === 'verified').length;

  return {
    schemaVersion: 1,
    capabilityId: 'person.photos.verify',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity,
    ...chamber,
    data: {
      totalCount: results.length,
      verifiedCount,
      report,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

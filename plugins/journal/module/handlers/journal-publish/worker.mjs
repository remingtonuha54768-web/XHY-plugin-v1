// Native isolated handler: journal.publish via xhy.identity/v1 + xhy.admin.read/v1 + xhy.admin.upload/v1 + xhy.admin.write/v1.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const DIGITS = /^[0-9]{1,20}$/;
const fail = m => { throw new Error(m); };

const COVER_PY = `
import json, sys
src, dst, scale = sys.argv[1], sys.argv[2], float(sys.argv[3])
try:
    import pymupdf
except ImportError:
    import fitz as pymupdf
doc = pymupdf.open(src)
try:
    if doc.page_count < 1:
        print(json.dumps({"ok": False, "error": "PDF 没有页面"}))
        sys.exit(3)
    pix = doc[0].get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)
    pix.save(dst, jpg_quality=95)
    print(json.dumps({"ok": True, "pages": doc.page_count, "width": pix.width, "height": pix.height}))
finally:
    doc.close()
`.trim();

function checkId(value, name) {
  if (typeof value !== 'string' || !DIGITS.test(value)) fail(name + ' 必须为 1–20 位数字字符串');
  return value;
}

function pad(n) { return String(n).padStart(2, '0'); }
function fmtLocal(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function pdfNameOf(item) {
  if (!item || !item.resourcePath) return '';
  try {
    const url = new URL(String(item.resourcePath));
    return decodeURIComponent(url.pathname.split('/').pop() || '');
  } catch {
    return String(item.resourcePath).split('/').pop() || '';
  }
}

function titleOfPdf(file) {
  return path.basename(file, path.extname(file)).replace(/^\d+[_-]/, '').trim();
}

function summarize(item) {
  return {
    id: String(item.id),
    title: item.title,
    publishTime: item.publishTime,
    publishStatus: item.publishStatus,
    tagId: item.tagId === undefined ? null : String(item.tagId),
    tagName: item.tagName || '',
    roleCode: item.roleCode,
    permission: item.permission || '',
    resourcePath: item.resourcePath,
    thumbImg: item.thumbImg,
    pdfImg: Boolean(item.pdfImg),
  };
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
  const reportSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  if (typeof context?.artifact === 'function') {
    await context.artifact({ path: filename, sha256: reportSha256, bytes: bytes.length, mediaType: 'application/json' });
  }
  return { reportFile, reportSha256 };
}

function renderCover(pdfFile, outFile, pythonExe) {
  const r = spawnSync(pythonExe || 'python', ['-c', COVER_PY, pdfFile, outFile, '3'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60000,
  });
  if (r.error) fail('无法运行 Python 渲染 PDF 封面：' + r.error.message + '（请在模块 config.python 指定解释器或提供 args.coverFile）');
  if (r.status !== 0) fail('PDF 封面渲染失败：' + String(r.stderr || r.stdout).trim().slice(0, 400));
  let info = {};
  try { info = JSON.parse(String(r.stdout).trim().split(/\r?\n/).pop() || '{}'); } catch { info = {}; }
  if (!info.ok || !fs.existsSync(outFile)) fail('PDF 封面渲染失败：' + String(info.error || '未输出封面文件'));
  return info;
}

function readInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('输入必须为对象');
  if (!input.target || typeof input.target !== 'object' || Array.isArray(input.target)) fail('输入缺少 target');
  const shId = checkId(input.target.shId, 'target.shId');
  const branchId = input.target.branchId === undefined ? '0' : checkId(input.target.branchId, 'target.branchId');
  const identity = input.identity;
  if (!identity || typeof identity !== 'object' || Array.isArray(identity)) fail('输入缺少 identity');
  const adminId = checkId(identity.adminId, 'identity.adminId');
  for (const key of Object.keys(identity)) if (key !== 'adminId') fail('identity 只接受 adminId');
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) fail('输入缺少 args');
  for (const key of Object.keys(args)) {
    if (!['file', 'coverFile', 'title', 'publishTime', 'publishStatus', 'tagId', 'roleCode'].includes(key)) {
      fail('args 包含不受支持的字段：' + key);
    }
  }
  if (typeof args.file !== 'string' || !args.file.trim() || args.file.length > 1024) fail('args.file 必须为路径');
  const publishStatus = args.publishStatus ?? 0;
  if (![0, 1].includes(publishStatus)) fail('args.publishStatus 必须为 0/1');
  if (args.tagId !== undefined && (typeof args.tagId !== 'string' || !DIGITS.test(args.tagId))) fail('args.tagId 必须为数字字符串');
  const roleCode = args.roleCode ?? 3;
  if (!Number.isInteger(roleCode) || roleCode < 0 || roleCode > 100) fail('args.roleCode 必须为 0–100 整数');
  return {
    shId,
    branchId,
    adminId,
    file: path.resolve(args.file),
    coverFile: args.coverFile ? path.resolve(args.coverFile) : undefined,
    title: args.title ? String(args.title).trim() : undefined,
    publishTime: args.publishTime,
    publishStatus,
    tagId: args.tagId,
    roleCode,
  };
}

export async function publish(input, config = {}, context = {}) {
  const frozen = readInput(input);
  const who = await callRead(context, 'xhy.identity/v1', {});
  if (String(who.shId) !== frozen.shId || String(who.branchId ?? '0') !== frozen.branchId || String(who.adminId) !== frozen.adminId) {
    fail('冻结服务身份与输入目标/身份不一致');
  }

  if (!fs.existsSync(frozen.file)) fail('PDF 文件不存在：' + frozen.file);
  const stat = fs.statSync(frozen.file);
  if (!stat.isFile() || stat.size === 0) fail('PDF 不是有效文件');
  if (stat.size > 50 * 1024 * 1024) fail('PDF 超过 50 MiB');
  if (!/\.pdf$/i.test(frozen.file)) fail('只接受 .pdf');

  const baseName = path.basename(frozen.file);
  const title = frozen.title || titleOfPdf(frozen.file);
  if (!title) fail('无法从文件名得到标题：' + baseName);
  const publishTime = frozen.publishTime || fmtLocal(stat.mtime);

  // Dedupe check against current online journal list before any upload or write
  const beforeRes = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/periodical/getList',
    params: { shId: frozen.shId, page: 1, limit: 200 },
  });
  const existingRows = beforeRes?.data?.list;
  if (!Array.isArray(existingRows)) fail('会刊列表响应缺少 data.list');
  const existingCount = Number(beforeRes.data.count ?? existingRows.length);
  const existing = existingRows.find(item => pdfNameOf(item) === baseName) || null;
  const identity = { shId: frozen.shId, branchId: frozen.branchId, adminId: frozen.adminId };

  if (existing) {
    const report = {
      schemaVersion: 1,
      command: 'publish',
      status: 'complete',
      identity,
      inputFile: frozen.file,
      skipped: true,
      existing: summarize(existing),
      finalCount: existingCount,
    };
    const { reportFile, reportSha256 } = await persistReport('journal-publish-report.json', report, context);
    await context.progress?.(3, 3);
    return {
      schemaVersion: 1,
      capabilityId: 'journal.publish',
      status: 'completed',
      effect: 'write',
      executionBoundary: 'isolated',
      writeTracking: 'framework-broker',
      identity,
      inputFile: frozen.file,
      publishStatus: frozen.publishStatus,
      createCount: 0,
      writeCount: 0,
      results: [],
      finalCount: existingCount,
      reportFile,
      reportSha256,
      observedAt: new Date().toISOString(),
    };
  }

  // Freeze PDF and prepare cover image inside task work dir
  const work = process.cwd();
  const stagedPdf = path.join(work, baseName);
  if (fs.existsSync(stagedPdf)) fail('PDF 任务文件已存在，拒绝覆盖：' + stagedPdf);
  fs.copyFileSync(frozen.file, stagedPdf, fs.constants.COPYFILE_EXCL);
  const pdfSha = crypto.createHash('sha256').update(fs.readFileSync(stagedPdf)).digest('hex');
  const keyTag = pdfSha.slice(0, 12);

  let coverPath;
  let coverContentType = 'image/jpeg';
  let coverInfo = null;
  if (frozen.coverFile) {
    if (!fs.existsSync(frozen.coverFile)) fail('封面文件不存在：' + frozen.coverFile);
    const cStat = fs.statSync(frozen.coverFile);
    if (!cStat.isFile() || cStat.size === 0 || cStat.size > 20 * 1024 * 1024) fail('封面文件无效或超过 20 MiB');
    const ext = path.extname(frozen.coverFile).toLowerCase();
    if (ext === '.png') coverContentType = 'image/png';
    else if (ext === '.webp') coverContentType = 'image/webp';
    else if (ext !== '.jpg' && ext !== '.jpeg') fail('封面文件仅支持 .jpg/.jpeg/.png/.webp');
    coverPath = path.join(work, baseName.replace(/\.pdf$/i, '') + ext);
    fs.copyFileSync(frozen.coverFile, coverPath, fs.constants.COPYFILE_EXCL);
  } else {
    coverPath = path.join(work, baseName.replace(/\.pdf$/i, '') + '.jpg');
    coverInfo = renderCover(stagedPdf, coverPath, typeof config?.python === 'string' ? config.python : undefined);
  }
  await context.progress?.(1, 3);

  // Upload PDF & cover via trusted ServiceBroker xhy.admin.upload/v1 (zero credentials in worker)
  const pdfUpload = await callEffect(context, 'xhy.admin.upload/v1', {
    kind: 'cos',
    filePath: stagedPdf,
    typeName: 'journal',
    contentType: 'application/pdf',
    fileName: baseName,
    registerCosInfo: true,
  }, 'journal-upload-pdf-' + keyTag);

  const coverUpload = await callEffect(context, 'xhy.admin.upload/v1', {
    kind: 'cos',
    filePath: coverPath,
    typeName: 'journal',
    contentType: coverContentType,
    fileName: path.basename(coverPath),
    registerCosInfo: true,
  }, 'journal-upload-cover-' + keyTag);

  const addParams = {
    shId: frozen.shId,
    title,
    publishTime,
    thumbImg: coverUpload.output.url,
    resourcePath: pdfUpload.output.url,
    publishStatus: Number(frozen.publishStatus),
    roleCode: Number(frozen.roleCode),
  };
  if (frozen.tagId !== undefined) addParams.tagId = frozen.tagId;

  const added = await callEffect(context, 'xhy.admin.write/v1', {
    method: 'form',
    path: '/periodical/addPeriodical',
    params: addParams,
  }, 'journal-add-' + keyTag);
  await context.progress?.(2, 3);

  // Independent readback via GET /periodical/getList
  const afterRes = await callRead(context, 'xhy.admin.read/v1', {
    method: 'get',
    path: '/periodical/getList',
    params: { shId: frozen.shId, page: 1, limit: 200 },
  });
  const afterRows = afterRes?.data?.list;
  if (!Array.isArray(afterRows)) fail('新增后列表回查缺少 data.list');
  const match = afterRows.find(it => pdfNameOf(it) === baseName || (it.title === title && it.resourcePath === pdfUpload.output.url));
  if (!match) fail('新增会刊后在列表中未回查到目标条目：' + title);
  if (Number(match.publishStatus) !== Number(frozen.publishStatus)) fail('新增会刊回查 publishStatus 不一致');
  if (frozen.tagId !== undefined && String(match.tagId ?? '') !== frozen.tagId) fail('新增会刊回查 tagId 不一致');

  const journal = summarize(match);
  const finalCount = Number(afterRes.data.count ?? afterRows.length);
  const results = [{ seq: 1, title, status: 'created-and-verified', journal }];
  const report = {
    schemaVersion: 1,
    command: 'publish',
    status: 'complete',
    identity,
    inputFile: frozen.file,
    publishStatus: frozen.publishStatus,
    coverInfo,
    uploads: { pdf: pdfUpload.output, cover: coverUpload.output },
    receipts: [pdfUpload.receipt, coverUpload.receipt, added.receipt].filter(Boolean),
    results,
    finalCount,
  };
  const { reportFile, reportSha256 } = await persistReport('journal-publish-report.json', report, context);
  await context.progress?.(3, 3);

  return {
    schemaVersion: 1,
    capabilityId: 'journal.publish',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    inputFile: frozen.file,
    publishStatus: frozen.publishStatus,
    createCount: 1,
    writeCount: 3,
    results,
    finalCount,
    reportFile,
    reportSha256,
    observedAt: new Date().toISOString(),
  };
}

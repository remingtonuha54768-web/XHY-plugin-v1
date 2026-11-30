// Shared native article creation & readback verification pipeline (draft.create / drafts.create / migrate).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  adminLedger,
  adminReadRaw,
  adminUploadCos,
  adminWrite,
  checkId,
  commitJsonReport,
  hasServiceGrant,
  invalid,
  listArticlesPage,
  nowShanghai,
  readArticleDetail,
  readCategoryListNormalized,
} from './admin-client.mjs';
import {
  discoverHtmlResources,
  escHtml,
  prepareLocalAsset,
  rewriteHtmlResources,
} from './html-resources.mjs';

const LEDGER_ORIGIN = 'https://www.shanghuiyi.com/admin';
const LEDGER_ABSENT_ERRNOS = [404, 447];

function defaultMigrateLedgerDir() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'XiehuiyiAdminTools', 'article-migrations', 'v2');
}

function sourceKeyOf(item) {
  if (!item?.source || typeof item.source !== 'object') return null;
  const ns = String(item.source.namespace ?? '').trim();
  const ref = String(item.source.id || item.source.url || '').trim();
  if (!ns || !ref) return null;
  return `${ns}::${ref}`;
}

function ledgerKeyHash(identity, sourceKey) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ origin: LEDGER_ORIGIN, shId: identity.shId, branchId: identity.branchId, sourceKey }))
    .digest('hex');
}

function acquireLedgerLock(lockPath) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  try {
    const fd = fs.openSync(lockPath, 'wx', 0o600);
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }) + '\n', 'utf8');
    fs.closeSync(fd);
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      invalid('相同来源的迁移记录正在被另一任务处理（锁文件存在），请稍后重试或核查：' + lockPath);
    }
    throw err;
  }
  return () => {
    try { fs.unlinkSync(lockPath); } catch { /* best-effort unlock */ }
  };
}

function readLedgerEntry(file) {
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    invalid('迁移去重账本文件损坏，停止以防重复发布：' + file);
  }
}

function writeLedgerEntry(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const bytes = Buffer.from(JSON.stringify({ schemaVersion: 1, ...value }, null, 2) + '\n', 'utf8');
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

function hostLedgerKey(sourceKey) {
  if (sourceKey.length <= 512) return sourceKey;
  return 'sha256:' + crypto.createHash('sha256').update(sourceKey).digest('hex');
}

async function openLedgerHandle({ context, identity, sourceKey, explicitLedgerDir }) {
  if (!sourceKey) return null;
  if (!explicitLedgerDir && hasServiceGrant(context, 'xhy.admin.ledger/v1')) {
    const key = hostLedgerKey(sourceKey);
    const acq = await adminLedger(context, { action: 'acquire', namespace: 'article-migrate', key });
    const lockToken = acq.lockToken;
    let released = false;
    return {
      label: `host-ledger:article-migrate/${key}`,
      existing: acq.existing ?? null,
      put: async entry => {
        await adminLedger(context, { action: 'put', lockToken, entry });
      },
      release: async () => {
        if (released) return;
        released = true;
        try {
          await adminLedger(context, { action: 'release', lockToken });
        } catch { /* best-effort unlock; broker.revoke also releases */ }
      },
    };
  }
  const dir = path.resolve(explicitLedgerDir || defaultMigrateLedgerDir());
  const ledgerBase = path.join(dir, ledgerKeyHash(identity, sourceKey));
  const ledgerFile = `${ledgerBase}.json`;
  const lockPath = `${ledgerBase}.lock`;
  const unlock = acquireLedgerLock(lockPath);
  let existing = null;
  try {
    existing = readLedgerEntry(ledgerFile);
  } catch (err) {
    unlock();
    throw err;
  }
  return {
    label: ledgerFile,
    existing,
    put: async entry => {
      writeLedgerEntry(ledgerFile, entry);
    },
    release: async () => {
      unlock();
    },
  };
}

async function verifyExistingMigratedArticle(context, identity, articleId) {
  const res = await adminReadRaw(
    context,
    'get',
    `/infoApp/article/${articleId}/detail`,
    { shId: identity.shId },
    { allowedErrnos: LEDGER_ABSENT_ERRNOS }
  );
  const rawErrno = res?.errno;
  if (rawErrno === null || rawErrno === undefined || rawErrno === '' || typeof rawErrno === 'boolean') {
    invalid(`回查既有迁移文章 ${articleId} 响应缺少有效 errno`);
  }
  const errno = Number(rawErrno);
  if (!Number.isFinite(errno)) {
    invalid(`回查既有迁移文章 ${articleId} 返回非法 errno=${String(rawErrno)}`);
  }
  if (LEDGER_ABSENT_ERRNOS.includes(errno)) return { exists: false, detail: null };
  if (errno !== 0) {
    invalid(`回查既有迁移文章 ${articleId} 返回未预期状态（errno=${errno}）`);
  }
  const d = res.data;
  if (!d || typeof d !== 'object') {
    invalid(`回查既有迁移文章 ${articleId} 返回空详情，无法确认线上状态`);
  }
  if (d.deleted === true || d.deleted === 1 || d.isDeleted === true || d.isDeleted === 1) {
    return { exists: false, detail: null };
  }
  if (String(d.shId ?? '') !== identity.shId || String(d.branchId ?? '0') !== identity.branchId) {
    invalid(`既有迁移账本中的文章 ${articleId} 归属与当前协会/分会不匹配`);
  }
  return { exists: true, detail: d };
}

function validatePublishTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) {
    invalid('publishTime 必须为 YYYY-MM-DD HH:mm:ss');
  }
  const date = new Date(value.replace(' ', 'T') + '+08:00');
  if (
    !Number.isFinite(date.getTime()) ||
    new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date) !== value.slice(0, 10)
  ) {
    invalid('publishTime 日期无效：' + value);
  }
  return value;
}

async function uploadOrReuseAsset(context, prepared, cache) {
  if (prepared.reuseUrl) return prepared.reuseUrl;
  if (cache.has(prepared.sha256)) return cache.get(prepared.sha256);
  const uploaded = await adminUploadCos(context, {
    filePath: prepared.filePath,
    typeName: 'ueditor',
    contentType: prepared.mime,
    fileName: prepared.fileName,
    registerCosInfo: false,
  });
  cache.set(prepared.sha256, uploaded.url);
  return uploaded.url;
}

export async function publishArticlesNative(context, identity, {
  publication = 'draft',
  resourcePolicy = { onMissing: 'block', existingCos: 'verify-and-reuse' },
  articles,
  workDir = process.cwd(),
  useLedger = false,
  ledgerDir,
}) {
  const categories = await readCategoryListNormalized(context, identity);
  const allowedCategoryIds = new Set(categories.map(c => c.id));
  const stageDir = path.join(workDir, 'staged-assets');
  const renderedDir = path.join(workDir, 'rendered-bodies');
  fs.mkdirSync(renderedDir, { recursive: true });
  const explicitLedgerDir = useLedger && ledgerDir ? String(ledgerDir) : null;

  const uploadCache = new Map();
  const results = [];
  const totalSteps = articles.length;

  try {
    for (let index = 0; index < articles.length; index++) {
      const item = articles[index];
      const kind = item.kind ?? 'body';
      const categoryIds = [...new Set(item.categoryIds.map(x => checkId(String(x), `articles[${index}].categoryIds[]`)))];
      for (const cid of categoryIds) {
        if (!allowedCategoryIds.has(cid)) {
          invalid(`栏目 ID 不在目标协会/分会中：${cid}`);
        }
      }
      const publishTime = item.publishTime ? validatePublishTime(item.publishTime) : nowShanghai();
      const sourceKey = useLedger ? sourceKeyOf(item) : null;
      if (useLedger && !sourceKey) {
        invalid(`articles[${index}].source 必须包含非空 namespace 及 id 或 url`);
      }
      const ledger = useLedger
        ? await openLedgerHandle({ context, identity, sourceKey, explicitLedgerDir })
        : null;

      try {
        let supersededArticleId = null;
        if (ledger) {
          const existing = ledger.existing;
          if (existing) {
            if (existing.status === 'pending') {
              invalid(`来源 ${sourceKey} 存在未核验的写入记录（pending），请先人工核对线上结果并清理账本后再重试：${ledger.label}`);
            }
            if (existing.articleId) {
              const check = await verifyExistingMigratedArticle(context, identity, String(existing.articleId));
              if (check.exists) {
                const requestedPublishStatus = publication === 'published' ? 1 : 0;
                const actualPublishStatus = Number(check.detail.publishStatus);
                if (!Number.isFinite(actualPublishStatus) || actualPublishStatus !== requestedPublishStatus) {
                  const actualLabel = actualPublishStatus === 1 ? 'published(1)' : actualPublishStatus === 0 ? 'draft(0)' : String(check.detail.publishStatus);
                  invalid(
                    `来源 ${sourceKey} 已迁移至文章 ${existing.articleId}，但线上发布状态为 ${actualLabel}，与本次请求的 ${publication}(${requestedPublishStatus}) 不一致；` +
                    `拒绝重复创建，请使用 article.publish 或 article.edit 操作原文章 ${existing.articleId}`
                  );
                }
                if (existing.status !== 'verified') {
                  await ledger.put({
                    ...existing,
                    status: 'verified',
                    title: String(check.detail.title ?? existing.title ?? item.title),
                    publishStatus: actualPublishStatus,
                    updatedAt: new Date().toISOString(),
                  });
                }
                results.push({
                  index,
                  articleId: String(existing.articleId),
                  title: String(check.detail.title ?? item.title),
                  publishStatus: actualPublishStatus,
                  publishTime: String(check.detail.publishTime ?? publishTime),
                  contentUrl: check.detail.contentUrl ?? null,
                  status: 'reused',
                  recordVerified: true,
                  contentVerified: true,
                  issues: [],
                });
                await context.progress?.(index + 1, totalSteps);
                continue;
              }
              supersededArticleId = String(existing.articleId);
            }
          }
        }

        const issues = [];

        let coverUrl = '';
        if (item.cover && (item.cover.file || item.cover.url)) {
          try {
            const prepared = prepareLocalAsset({ ...item.cover, kind: 'image' }, { stageDir, baseDir: workDir, shId: identity.shId });
            coverUrl = await uploadOrReuseAsset(context, prepared, uploadCache);
          } catch (err) {
            issues.push({ code: 'RESOURCE_MISSING', kind: 'cover', message: err.message });
          }
        }

        const attachmentLinks = [];
        for (const att of item.attachments ?? []) {
          try {
            const prepared = prepareLocalAsset({ ...att, kind: 'attachment' }, { stageDir, baseDir: workDir, shId: identity.shId });
            const url = await uploadOrReuseAsset(context, prepared, uploadCache);
            attachmentLinks.push({ name: att.name, url });
          } catch (err) {
            issues.push({ code: 'RESOURCE_MISSING', kind: 'attachment', message: err.message });
          }
        }

        let contentUrl = null;
        let summary = item.summary ?? '';
        if (kind === 'body') {
          const htmlPath = path.resolve(item.htmlFile);
          if (!fs.existsSync(htmlPath) || !fs.statSync(htmlPath).isFile()) {
            invalid('正文 HTML 不存在：' + htmlPath);
          }
          if (!/\.html?$/i.test(htmlPath)) invalid('htmlFile 只接受 .html/.htm');
          const rawHtml = fs.readFileSync(htmlPath, 'utf8');
          if (!rawHtml.trim()) invalid('正文 HTML 内容不能为空');

          const analysis = discoverHtmlResources(rawHtml, { baseUrl: item.source?.url });
          for (const u of analysis.unsupported) {
            issues.push({ code: 'UNSUPPORTED_RESOURCE', resource: u });
          }

          const htmlBaseDir = path.dirname(htmlPath);
          const rewrittenRefs = [];
          for (const ref of analysis.refs) {
            const nextValues = [];
            for (const v of ref.values) {
              try {
                const prepared = prepareLocalAsset({ url: v.url, kind: ref.kind }, { stageDir, baseDir: htmlBaseDir, shId: identity.shId });
                const url = await uploadOrReuseAsset(context, prepared, uploadCache);
                nextValues.push({ ...v, uploadedUrl: url });
              } catch (err) {
                issues.push({ code: 'RESOURCE_MISSING', kind: ref.kind, message: err.message });
                nextValues.push({ ...v, uploadedUrl: v.url });
              }
            }
            rewrittenRefs.push({ ...ref, values: nextValues });
          }

          if (issues.length > 0 && (resourcePolicy?.onMissing ?? 'block') === 'block') {
            invalid(`第 ${index + 1} 篇文章存在未解决资源问题：` + issues.map(x => x.message || x.resource || x.code).join('；'));
          }

          let rendered = rewriteHtmlResources(rawHtml, rewrittenRefs, v => v.uploadedUrl || v.url);
          if (attachmentLinks.length) {
            rendered +=
              '\n<section data-xhy-attachments="v1"><p>附件下载</p>' +
              attachmentLinks.map(a => `<p><a href="${escHtml(a.url)}">${escHtml(a.name)}</a></p>`).join('') +
              '</section>';
          }
          if (!summary) summary = analysis.text.slice(0, 50);

          const bodyFile = path.join(renderedDir, `article-${index}-${crypto.randomUUID()}.txt`);
          fs.writeFileSync(bodyFile, rendered, { flag: 'wx', mode: 0o600 });
          const uploadedBody = await adminUploadCos(context, {
            filePath: bodyFile,
            typeName: 'fullInput',
            contentType: 'text/html',
            fileName: path.basename(bodyFile),
            registerCosInfo: false,
          });
          contentUrl = uploadedBody.url;
        } else if (kind === 'external') {
          if (issues.length > 0 && (resourcePolicy?.onMissing ?? 'block') === 'block') {
            invalid(`第 ${index + 1} 篇外链文章存在未解决资源问题：` + issues.map(x => x.message || x.code).join('；'));
          }
          if (typeof item.remoteUrl !== 'string' || !/^https?:\/\//i.test(item.remoteUrl)) {
            invalid('external 文章 remoteUrl 必须为 http(s) URL');
          }
        } else {
          invalid('未知文章类型：' + kind);
        }

        const publishStatus = publication === 'published' ? 1 : 0;
        const payload = {
          shId: identity.shId,
          branchId: identity.branchId,
          categoryIds,
          title: item.title,
          publishTime,
          publishStatus,
          thumbImg: coverUrl,
          source: item.sourceName ?? '',
          foreword: summary,
          contentUrl: kind === 'body' ? contentUrl : null,
          openOuterLink: kind === 'external',
          showViews: true,
          minaShowH5: false,
          publicStatus: 1,
          openAudioLink: false,
          visible: 3,
          draft: '',
          tagId: '',
          ...(kind === 'external' ? { remoteUrl: item.remoteUrl, resourceType: 0 } : {}),
        };

        if (ledger) {
          await ledger.put({
            status: 'pending',
            shId: identity.shId,
            branchId: identity.branchId,
            sourceKey,
            title: item.title,
            categoryIds,
            publishTime,
            publishStatus,
            ...(supersededArticleId ? { supersededArticleId } : {}),
            updatedAt: new Date().toISOString(),
          });
        }

        const created = await adminWrite(context, 'json', '/infoApp/article/add', payload);
        const articleId = checkId(String(created.data ?? ''), '返回文章 ID');

        if (ledger) {
          await ledger.put({
            status: 'accepted',
            shId: identity.shId,
            branchId: identity.branchId,
            sourceKey,
            articleId,
            title: item.title,
            categoryIds,
            publishTime,
            publishStatus,
            contentUrl,
            ...(supersededArticleId ? { supersededArticleId } : {}),
            updatedAt: new Date().toISOString(),
          });
        }

        // Readback 1: detail verification
        const detail = await readArticleDetail(context, identity, articleId);
        const same = (k, v) => String(detail[k] ?? '') === String(v ?? '');
        if (
          !same('shId', identity.shId) ||
          !same('branchId', identity.branchId) ||
          !same('title', item.title) ||
          !same('publishStatus', publishStatus) ||
          !same('publishTime', publishTime) ||
          !same('thumbImg', coverUrl)
        ) {
          invalid('文章创建后详情回查不匹配：' + articleId);
        }
        const actualCats = (Array.isArray(detail.categoryIds)
          ? detail.categoryIds.map(String)
          : String(detail.categoryIds || '').split(',').filter(Boolean)).sort();
        const expectedCats = [...categoryIds].sort();
        if (JSON.stringify(actualCats) !== JSON.stringify(expectedCats)) {
          invalid('文章创建后栏目回查不匹配：' + articleId);
        }
        if (kind === 'body' && detail.contentUrl !== contentUrl) {
          invalid('文章创建后正文 contentUrl 回查不匹配：' + articleId);
        }
        if (kind === 'external' && (Number(detail.resourceType) !== 0 || detail.remoteUrl !== item.remoteUrl)) {
          invalid('外链文章回查字段不匹配：' + articleId);
        }

        // Readback 2: list index verification (read-only retry for eventual index visibility)
        let foundInList = false;
        for (const delayMs of [0, 500, 1500]) {
          if (delayMs > 0) await new Promise(r => setTimeout(r, delayMs));
          const pageRes = await listArticlesPage(context, identity, {
            page: 1,
            size: 20,
            keyword: item.title,
            publishStatus: '',
          });
          const matches = pageRes.list.filter(
            r => String(r.id) === articleId && String(r.shId ?? identity.shId) === identity.shId && String(r.branchId ?? '0') === identity.branchId
          );
          if (matches.length === 1) {
            foundInList = true;
            break;
          }
        }
        if (!foundInList) invalid('文章创建后列表回查未定位到记录：' + articleId);

        if (ledger) {
          await ledger.put({
            status: 'verified',
            shId: identity.shId,
            branchId: identity.branchId,
            sourceKey,
            articleId,
            title: item.title,
            categoryIds,
            publishTime,
            publishStatus,
            contentUrl,
            ...(supersededArticleId ? { supersededArticleId } : {}),
            updatedAt: new Date().toISOString(),
          });
        }

        results.push({
          index,
          articleId,
          title: item.title,
          publishStatus,
          publishTime,
          contentUrl,
          status: issues.length ? 'partial' : 'verified',
          recordVerified: true,
          contentVerified: true,
          issues,
        });
        await context.progress?.(index + 1, totalSteps);
      } finally {
        await ledger?.release();
      }
    }
  } catch (err) {
    if (useLedger && results.length > 0) {
      try {
        await commitJsonReport(context, 'article-migrate-partial-report.json', {
          schemaVersion: 1,
          command: 'migrate',
          status: 'partial-failed',
          identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
          completedCount: results.length,
          totalRequested: totalSteps,
          completedRecords: results.map(r => ({ index: r.index, articleId: r.articleId, status: r.status, title: r.title })),
          error: String(err?.message ?? err),
        });
      } catch { /* preserve original error */ }
    }
    throw err;
  }

  return {
    records: results,
    counts: {
      total: results.length,
      requestAccepted: results.filter(r => r.status !== 'reused').length,
      recordVerified: results.filter(r => r.recordVerified).length,
      contentVerified: results.filter(r => r.contentVerified).length,
      partial: results.filter(r => r.status === 'partial').length,
      unknown: 0,
      blocked: 0,
    },
  };
}

// Native isolated handler for article.body.upload:
// Uploads HTML directly to COS (typeName=fullInput) via xhy.admin.upload/v1 and updates target article
// without creating any throwaway temporary article.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  adminUploadCos,
  adminWrite,
  buildArticleUpdatePayload,
  checkId,
  commitJsonReport,
  invalid,
  parseSelector,
  readArticleDetail,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function upload(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  for (const key of Object.keys(args)) {
    if (!['articleId', 'expectedTitle', 'htmlFile', 'expectedSnippet'].includes(key)) {
      invalid('args 含未知字段：' + key);
    }
  }
  const articleId = checkId(args.articleId, 'args.articleId');
  if (typeof args.expectedTitle !== 'string' || !args.expectedTitle.trim() || args.expectedTitle.length > 150) {
    invalid('args.expectedTitle 无效');
  }
  if (typeof args.expectedSnippet !== 'string' || !args.expectedSnippet.trim() || args.expectedSnippet.length > 200) {
    invalid('args.expectedSnippet 无效');
  }
  const htmlFile = path.resolve(String(args.htmlFile ?? ''));
  if (!fs.existsSync(htmlFile)) invalid('正文 HTML 不存在：' + htmlFile);
  const stat = fs.statSync(htmlFile);
  if (!stat.isFile() || stat.size === 0) invalid('正文 HTML 不是有效文件');
  if (!/\.html?$/i.test(htmlFile)) invalid('args.htmlFile 只接受 .html/.htm');

  const identity = await resolveAssociationIdentity(context, selector);
  const before = await readArticleDetail(context, identity, articleId);
  if (String(before.title) !== args.expectedTitle) invalid('目标文章标题与 expectedTitle 不符');
  const beforeContentUrl = String(before.contentUrl ?? '');
  await context.progress?.(1, 3);

  const work = process.cwd();
  const bodyFile = path.join(work, `body-upload-${articleId}-${crypto.randomUUID()}.txt`);
  fs.copyFileSync(htmlFile, bodyFile, fs.constants.COPYFILE_EXCL);
  const uploaded = await adminUploadCos(context, {
    filePath: bodyFile,
    typeName: 'fullInput',
    contentType: 'text/html',
    fileName: path.basename(bodyFile),
    registerCosInfo: false,
  });
  await context.progress?.(2, 3);

  const payload = buildArticleUpdatePayload(identity, before, { contentUrl: uploaded.url });
  await adminWrite(context, 'json', '/infoApp/article/update', payload);

  const after = await readArticleDetail(context, identity, articleId);
  if (!String(after.article ?? '').includes(args.expectedSnippet)) {
    invalid('回查正文未包含 expectedSnippet');
  }
  const afterContentUrl = String(after.contentUrl ?? uploaded.url);
  await context.progress?.(3, 3);

  const summary = {
    schemaVersion: 1,
    command: 'body.upload',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    articleId,
    beforeContentUrl,
    afterContentUrl,
    cosKey: uploaded.key ?? null,
    snippetFound: true,
    changedAt: new Date().toISOString(),
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'body-upload-report.json', summary);

  return {
    schemaVersion: 1,
    capabilityId: 'article.body.upload',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      articleId,
      beforeContentUrl,
      afterContentUrl,
      snippetFound: true,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

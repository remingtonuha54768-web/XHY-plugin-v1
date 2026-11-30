// Native super-admin website operations (5 ops) using xhy.super.read/v1, xhy.super.write/v1, and node:tls.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import {
  commitJsonReport,
  envelope,
  fail,
  record,
  superRead,
  superWrite,
} from './site-client.mjs';

const ROUTES = Object.freeze({
  list: { method: 'get', name: 'list4SEO', keys: ['page', 'limit', 'chamberName', 'domainName', 'sslTime', 'openHttps', 'passedBd'] },
  https: { method: 'form', name: 'updateOpenHttps', keys: ['siteId', 'openHttps'] },
  baidu: { method: 'form', name: 'updatePassedBd', keys: ['siteId', 'passedBd'] },
  push: { method: 'form', name: 'pushUrlToBd', keys: ['siteId'] },
  'get-baidu-code': { method: 'get', name: 'queryBdCode', keys: ['siteId'] },
  'set-baidu-code': { method: 'form', name: 'updateBdCode', keys: ['siteId', 'bdCode'] },
  'set-baidu-stat': { method: 'form', name: 'updateBdStatCode', keys: ['siteId', 'bdStatCode'] },
  domain: { method: 'form', name: 'updateDomain', keys: ['siteId', 'name', 'domain', 'source'] },
});

const CONFIG_ACTIONS = new Set(['https', 'baidu', 'push', 'set-baidu-code', 'set-baidu-stat', 'domain']);

export function normalizeDomain(value) {
  if (typeof value !== 'string' || value.length > 253 || !value.includes('.') ||
    !value.split('.').every(x => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(x))) {
    fail('domain 必须是纯域名，不含协议、端口或路径');
  }
  return value.toLowerCase();
}

export function normalizeSiteId(value) {
  if (!/^[1-9]\d*$/.test(String(value))) fail('siteId 必须是正整数站点 ID（不是 shId）');
  return String(value);
}

function validateWebsiteParams(action, input) {
  const route = ROUTES[action];
  if (!route) fail('不支持的官网操作：' + action);
  if (!record(input)) fail('参数必须是 JSON 对象');
  for (const k of Object.keys(input)) {
    if (!route.keys.includes(k)) fail('不支持的参数：' + k);
  }
  const p = action === 'list'
    ? { page: 1, limit: 10, chamberName: '', domainName: '', sslTime: '', openHttps: '', passedBd: '', ...input }
    : { ...input };
  for (const k of route.keys) {
    if (p[k] === undefined || p[k] === null) fail('缺少参数：' + k);
  }
  if (action !== 'list') {
    p.siteId = normalizeSiteId(p.siteId);
  } else {
    for (const k of ['page', 'limit']) {
      if (!Number.isSafeInteger(Number(p[k])) || Number(p[k]) < 1) fail(k + ' 必须为正整数');
    }
    if (!['', '1', '3'].includes(String(p.sslTime))) fail('sslTime 必须为空、1 或 3');
  }
  for (const k of ['openHttps', 'passedBd']) {
    if (k in p && !['0', '1', ...(action === 'list' ? [''] : [])].includes(String(p[k]))) {
      fail(k + ' 必须为 0 或 1');
    }
  }
  if (action === 'domain') {
    p.domain = normalizeDomain(p.domain);
    if (!p.name || !p.source) fail('name/source 不能为空');
  }
  return { route, params: p };
}

export function validateSslInput(input) {
  if (!record(input)) fail('SSL 参数必须为对象');
  for (const k of Object.keys(input)) {
    if (!['domain', 'siteId', 'yunType', 'certFile', 'keyFile', 'confirmSite'].includes(k)) {
      fail('未知 SSL 参数：' + k);
    }
  }
  if (input.confirmSite !== undefined && typeof input.confirmSite !== 'boolean') {
    fail('confirmSite 必须是布尔值');
  }
  const domain = normalizeDomain(input.domain);
  const siteId = normalizeSiteId(input.siteId);
  if (typeof input.yunType !== 'string' || !input.yunType.trim()) fail('必须指定 yunType（域名来源）');
  if (typeof input.certFile !== 'string' || !input.certFile.trim() || typeof input.keyFile !== 'string' || !input.keyFile.trim()) {
    fail('必须指定 certFile 和 keyFile');
  }
  const certFile = path.resolve(input.certFile);
  const keyFile = path.resolve(input.keyFile);
  const certBytes = fs.readFileSync(certFile);
  const keyBytes = fs.readFileSync(keyFile);
  const cert = new crypto.X509Certificate(certBytes);
  const key = crypto.createPrivateKey(keyBytes);
  if (!cert.checkHost(domain) || !cert.checkPrivateKey(key)) fail('证书域名或私钥不匹配');
  if (Date.parse(cert.validFrom) > Date.now() || Date.parse(cert.validTo) <= Date.now()) fail('证书未生效或已过期');
  return {
    domain,
    siteId,
    yunType: input.yunType.trim(),
    certFile,
    keyFile,
    confirmSite: input.confirmSite === true,
    fingerprint: cert.fingerprint256,
    validTo: cert.validTo,
  };
}

export async function verifyLiveTls(domainName, fingerprint, { port = 443, host = domainName, rejectUnauthorized = true, timeoutMs = 20000 } = {}) {
  return new Promise(resolve => {
    const socket = tls.connect({ host, port, servername: domainName, rejectUnauthorized }, () => {
      const peer = socket.getPeerCertificate();
      resolve({
        verified: socket.authorized && peer.fingerprint256 === fingerprint,
        authorized: socket.authorized,
        fingerprint: peer.fingerprint256 ?? null,
        validTo: peer.valid_to ?? null,
      });
      socket.end();
    });
    socket.setTimeout(timeoutMs, () => {
      resolve({ verified: false, error: 'TLS_TIMEOUT' });
      socket.destroy();
    });
    socket.on('error', () => resolve({ verified: false, error: 'TLS_CHECK_FAILED' }));
  });
}

function superApiEnvelope(res) {
  return {
    errno: res.errno,
    ...(res.errmsg !== undefined ? { errmsg: res.errmsg } : {}),
    data: res.data,
  };
}

export async function websiteList(input, _config, context = {}) {
  const { route, params } = validateWebsiteParams('list', input?.args ?? {});
  const res = await superRead(context, {
    apiGroup: 'superAdmin',
    method: 'get',
    path: '/superAdmin/infoApp/webSetting/' + route.name,
    params,
  });
  const result = superApiEnvelope(res);
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'website-list-report.json', result);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.website.list',
    effect: 'read',
    identity: { credential: 'super' },
    data: { action: 'list', result, reportFile, reportSha256 },
  });
}

export async function websiteGetBaiduCode(input, _config, context = {}) {
  const { route, params } = validateWebsiteParams('get-baidu-code', input?.args ?? {});
  const res = await superRead(context, {
    apiGroup: 'superAdmin',
    method: 'get',
    path: '/superAdmin/infoApp/webSetting/' + route.name,
    params,
  });
  const result = superApiEnvelope(res);
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'website-get-baidu-code-report.json', result);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.website.baidu-code.get',
    effect: 'read',
    identity: { credential: 'super' },
    data: { action: 'get-baidu-code', result, reportFile, reportSha256 },
  });
}

export async function websiteConfigUpdate(input, _config, context = {}) {
  const action = String(input?.args?.action ?? '');
  if (!CONFIG_ACTIONS.has(action)) {
    fail('args.action 必须为 https/baidu/push/set-baidu-code/set-baidu-stat/domain');
  }
  const { route, params } = validateWebsiteParams(action, input?.args?.params);
  const res = await superWrite(context, {
    apiGroup: 'superAdmin',
    method: 'form',
    path: '/superAdmin/infoApp/webSetting/' + route.name,
    params,
  }, 'site-super-' + action);
  const result = superApiEnvelope(res);
  const { reportFile, reportSha256 } = await commitJsonReport(context, `website-${action}-report.json`, result);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.website.config.update',
    effect: 'write',
    identity: { credential: 'super' },
    data: { action, result, reportFile, reportSha256 },
  });
}

export async function websiteSslVerify(input, _config, context = {}) {
  const v = validateSslInput(input?.args);
  const tlsResult = await verifyLiveTls(v.domain, v.fingerprint);
  const result = {
    domain: v.domain,
    siteId: v.siteId,
    expectedFingerprint: v.fingerprint,
    ...tlsResult,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'website-verify-ssl-report.json', result);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.website.ssl.verify',
    effect: 'read',
    identity: { credential: 'super' },
    data: { action: 'verify-ssl', result, reportFile, reportSha256 },
  });
}

export async function websiteSslDeploy(input, _config, context = {}) {
  const p = validateSslInput(input?.args);
  // Pre-check siteId <-> domain <-> yunType correspondence via super read
  const listRes = await superRead(context, {
    apiGroup: 'superAdmin',
    method: 'get',
    path: '/superAdmin/infoApp/webSetting/list4SEO',
    params: { page: 1, limit: 100, chamberName: '', domainName: p.domain, sslTime: '', openHttps: '', passedBd: '' },
  });
  const rows = listRes.data?.list;
  if (!Array.isArray(rows)) fail('官网列表格式不符，不能核对站点');
  const row = rows.find(x => String(x.id) === p.siteId);
  if (!row) {
    if (!p.confirmSite) fail('当前列表未找到站点；人工核对后在参数文件中设 confirmSite:true');
  } else {
    let actual;
    try { actual = normalizeDomain(String(row.domain).replace(/^https?:\/\//, '').replace(/\/$/, '')); }
    catch { fail('站点域名无法核对'); }
    if (actual !== p.domain || row.domainSource !== p.yunType) {
      fail('站点 ID 对应的域名或来源不匹配');
    }
  }

  // Host-isolated COS upload + wd.xiehuiyi.com/webDeploy/addHttps (host injects XHY_DEPLOY_PASSWORD)
  const deployRes = await superWrite(context, {
    apiGroup: 'sslDeploy',
    siteId: p.siteId,
    domain: p.domain,
    yunType: p.yunType,
    certFile: p.certFile,
    keyFile: p.keyFile,
  }, 'site-super-ssl');

  const deployData = record(deployRes.data) ? deployRes.data : {};
  const tlsResult = await verifyLiveTls(p.domain, p.fingerprint);
  const result = {
    siteId: p.siteId,
    domain: p.domain,
    yunType: p.yunType,
    fingerprint: p.fingerprint,
    validTo: p.validTo,
    response: {
      known: Boolean(deployData.deployKnown),
      ...(deployData.deployHttp != null ? { http: deployData.deployHttp } : {}),
      ...(deployData.deployErrno != null ? { errno: deployData.deployErrno } : {}),
    },
    tls: tlsResult,
    success: tlsResult.verified === true,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'website-ssl-report.json', result);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.website.ssl.deploy',
    effect: 'write',
    identity: { credential: 'super' },
    data: { action: 'ssl', result, reportFile, reportSha256 },
  });
}

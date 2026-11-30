import fs from 'node:fs';
import path from 'node:path';
import { X509Certificate, createHash, createPrivateKey } from 'node:crypto';
import { assertJson, type Json } from '../protocol/json.js';
import { fail, FrameworkError } from '../protocol/errors.js';
import type { SuperIdentity, XhySuperProvider } from './contracts.js';
import {
  encodeAdminParams,
  parseLosslessJson,
  safeAdminPath,
  signAdminParams,
  signCosV5,
  unprotectBatch,
  type AdminFetchResponse,
} from './xhy-admin.js';

export interface SuperSession {
  schema: 1;
  token: string;
  zToken: string;
  savedAt?: string;
  expired?: boolean;
}

export interface SuperRequestInput {
  apiGroup: 'superAdmin' | 'admin';
  method: 'get' | 'form' | 'json';
  path: string;
  params: Record<string, Json> | Json[];
  timeoutMs?: number;
}

export interface SuperSslDeployInput {
  apiGroup: 'sslDeploy';
  siteId: string;
  domain: string;
  yunType: string;
  certFile: string;
  keyFile: string;
  timeoutMs?: number;
}

export type SuperWriteInput = SuperRequestInput | SuperSslDeployInput;

export interface SuperExecutionResult {
  status: 'accepted' | 'rejected' | 'unknown';
  output?: Record<string, Json>;
  error?: FrameworkError;
}

export interface SuperTransportOverride {
  loadSession?: (provider: XhySuperProvider, identity: SuperIdentity) => SuperSession;
  fetcher?: (url: string, init: RequestInit) => Promise<AdminFetchResponse>;
  deployPassword?: string;
}

let transportOverride: SuperTransportOverride | null = null;

/** Test-only injection seam (never exposed via Profile/CLI). */
export function registerSuperTransport(override: SuperTransportOverride): void {
  transportOverride = override;
}

export function resetSuperTransport(): void {
  transportOverride = null;
}

const ORIGIN = 'https://www.shanghuiyi.com';
const DEPLOY_ORIGIN = 'https://wd.xiehuiyi.com';
const COS_BUCKET = 'shy-prod-1-1256800999';
const COS_REGION = 'ap-shanghai';
const COS_HOST = `${COS_BUCKET}.cos.${COS_REGION}.myqcloud.com`;
const CERT_CDN = 'https://file.xiehuiyi.com';
const DEFAULT_CONSOLE_VERSION = '5.10.0.1110.1820';

const ADMIN_READ_ENDPOINTS = new Set(['get /chamberConfig/formConfig', 'get /form/pageWithAnswer']);
const ADMIN_WRITE_ENDPOINTS = new Set(['json /form/save', 'get /form/delete']);
const SUPER_ADMIN_READ_ENDPOINTS = new Set([
  'get /superAdmin/infoApp/webSetting/list4SEO',
  'get /superAdmin/infoApp/webSetting/queryBdCode',
]);
const SUPER_ADMIN_WRITE_ENDPOINTS = new Set([
  'form /superAdmin/infoApp/webSetting/updateOpenHttps',
  'form /superAdmin/infoApp/webSetting/updatePassedBd',
  'form /superAdmin/infoApp/webSetting/pushUrlToBd',
  'form /superAdmin/infoApp/webSetting/updateBdCode',
  'form /superAdmin/infoApp/webSetting/updateBdStatCode',
  'form /superAdmin/infoApp/webSetting/updateDomain',
]);
const SENSITIVE_KEY_RE = /^(authorization|z[-_]?token|cookie|password|secret|token|access[-_]?token|private[-_]?key|tmpsecretkey|sessiontoken)$/i;

function identitySummary(identity: SuperIdentity): Record<string, Json> {
  return {
    kind: 'super',
    scope: identity.scope ?? 'all',
    ...(identity.shId !== undefined ? { shId: identity.shId } : {}),
  };
}

export function redactSuperValue(value: Json, session: SuperSession, extraSecrets: string[] = []): Json {
  if (Array.isArray(value)) return value.map(v => redactSuperValue(v, session, extraSecrets));
  if (value && typeof value === 'object') {
    const out: Record<string, Json> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : redactSuperValue(v, session, extraSecrets);
    }
    return out;
  }
  if (typeof value === 'string') {
    let next = value;
    for (const secret of [session.token, session.zToken, ...extraSecrets]) {
      if (typeof secret === 'string' && secret.length >= 6) {
        next = next.split(secret).join('[REDACTED]');
      }
    }
    return next;
  }
  return value;
}

function validateLoadedSuperSession(s: SuperSession): SuperSession {
  if (!s || typeof s !== 'object' || s.schema !== 1 || typeof s.token !== 'string' || !s.token.trim() || typeof s.zToken !== 'string' || !s.zToken.trim()) {
    fail('identityDenied', '共享超管凭证无效，请重新运行 import-super.ps1 导入', 'service');
  }
  if (s.expired) {
    fail('identityDenied', '超级管理员登录已过期，请重新导入有效凭证；未发送请求', 'service');
  }
  return {
    schema: 1,
    token: s.token.replace(/^Bearer\s+/i, '').trim(),
    zToken: s.zToken.trim(),
    ...(typeof s.savedAt === 'string' ? { savedAt: s.savedAt } : {}),
    expired: false,
  };
}

export function loadSuperSession(provider: XhySuperProvider, identity: SuperIdentity): SuperSession {
  if (transportOverride?.loadSession) {
    return validateLoadedSuperSession(transportOverride.loadSession(provider, identity));
  }
  if (!fs.existsSync(provider.credentialFile) || !fs.statSync(provider.credentialFile).isFile()) {
    fail('identityDenied', '未找到共享超管凭证文件，请先运行 import-super.ps1 导入', 'service');
  }
  const cipher = fs.readFileSync(provider.credentialFile, 'utf8');
  const [plainBase64] = unprotectBatch(provider.protectScript, [cipher]);
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(plainBase64!, 'base64').toString('utf8'));
  } catch {
    fail('identityDenied', '共享超管凭证内容损坏', 'service');
  }
  return validateLoadedSuperSession(parsed as SuperSession);
}

export function resolveSuperConsoleVersion(provider: XhySuperProvider, shId: string): string {
  if (typeof provider.consoleVersion === 'string' && provider.consoleVersion.trim()) {
    return provider.consoleVersion.trim();
  }
  if (provider.chamberSessionDir && fs.existsSync(provider.chamberSessionDir)) {
    try {
      const candidates: string[] = [];
      const dirs = [provider.chamberSessionDir, path.join(provider.chamberSessionDir, 'sessions')];
      for (const dir of dirs) {
        if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
        for (const entry of fs.readdirSync(dir)) {
          if (entry.startsWith(`${shId}_`) && entry.endsWith('.dpapi')) {
            candidates.push(path.join(dir, entry));
          }
        }
      }
      candidates.sort((a, b) => {
        const a0 = path.basename(a).startsWith(`${shId}_0_`) ? 0 : 1;
        const b0 = path.basename(b).startsWith(`${shId}_0_`) ? 0 : 1;
        return a0 - b0 || a.localeCompare(b);
      });
      let bestSaved = '';
      let resolved = DEFAULT_CONSOLE_VERSION;
      for (const file of candidates) {
        try {
          const [plain] = unprotectBatch(provider.protectScript, [fs.readFileSync(file, 'utf8')]);
          const parsed = JSON.parse(Buffer.from(plain!, 'base64').toString('utf8')) as Record<string, unknown>;
          if (typeof parsed?.version !== 'string' || !parsed.version || parsed.expired || parsed.lastCheckStatus === 'version-required') {
            continue;
          }
          const saved = String(parsed.savedAt ?? '');
          if (!bestSaved || saved > bestSaved) {
            bestSaved = saved;
            resolved = parsed.version;
          }
          if (path.basename(file).startsWith(`${shId}_0_`)) break;
        } catch {
          // Ignore individual unreadable chamber caches when probing console version.
        }
      }
      return resolved;
    } catch {
      return DEFAULT_CONSOLE_VERSION;
    }
  }
  return DEFAULT_CONSOLE_VERSION;
}

function assertScopeAllowsGroup(identity: SuperIdentity, apiGroup: 'superAdmin' | 'admin' | 'sslDeploy'): void {
  const scope = identity.scope ?? 'all';
  if (scope === 'website' && apiGroup === 'admin') {
    fail('identityDenied', '超管身份作用域 website 禁止调用字段池 /admin 接口', 'service');
  }
  if (scope === 'field-pool' && (apiGroup === 'superAdmin' || apiGroup === 'sslDeploy')) {
    fail('identityDenied', '超管身份作用域 field-pool 禁止调用官网/SSL 接口', 'service');
  }
}

export function buildSuperRequest(
  provider: XhySuperProvider,
  session: SuperSession,
  identity: SuperIdentity,
  input: SuperRequestInput,
  mode: 'read' | 'write',
  timestamp = Date.now()
) {
  if (provider.origin !== ORIGIN) fail('inputInvalid', '超管服务只允许固定目标域名 ' + ORIGIN, 'service');
  assertScopeAllowsGroup(identity, input.apiGroup);
  safeAdminPath(input.path);
  if (!['get', 'form', 'json'].includes(input.method)) fail('inputInvalid', 'method 必须为 get / form / json', 'service');
  if (!input.params || typeof input.params !== 'object') fail('inputInvalid', 'params 必须为 JSON 对象或数组', 'service');

  const params = structuredClone(input.params);
  if (Array.isArray(params) && input.method !== 'json') {
    fail('inputInvalid', '顶层数组仅支持 json 编码', 'service');
  }

  if (input.apiGroup === 'admin') {
    const endpointKey = `${input.method} ${input.path}`;
    const allowed = mode === 'read' ? ADMIN_READ_ENDPOINTS : ADMIN_WRITE_ENDPOINTS;
    if (!allowed.has(endpointKey)) {
      fail('identityDenied', `超管 ${mode === 'read' ? '只读' : '写入'} 服务不允许访问 /admin 接口：${endpointKey}`, 'service');
    }
    if (Array.isArray(params)) fail('inputInvalid', '超管字段池接口 params 必须为对象', 'service');
    const rec = params as Record<string, Json>;
    if (!/^\d+$/.test(String(rec.shId ?? ''))) {
      fail('inputInvalid', '超管字段池请求必须显式指定数字字符串 shId', 'service');
    }
    const targetShId = String(rec.shId);
    if (identity.shId !== undefined && targetShId !== identity.shId) {
      fail('identityDenied', '参数 shId 与冻结超管身份目标协会不一致，拒绝发送', 'service');
    }
    rec.shId = targetShId;
    const consoleVersion = resolveSuperConsoleVersion(provider, targetShId);
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: 'Bearer ' + session.token,
      'Z-TOKEN': session.zToken,
      'X-CONSOLE-VERSION': consoleVersion,
      Origin: ORIGIN,
      Referer: ORIGIN + '/console/',
      ...signAdminParams(rec, timestamp),
    };
    const url = new URL(ORIGIN + '/admin' + input.path);
    let body: string | undefined;
    if (input.method === 'json') {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(rec);
    } else if (input.method === 'form') {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = encodeAdminParams(rec);
    } else {
      url.search = encodeAdminParams(rec);
    }
    return {
      url: url.toString(),
      init: { method: input.method === 'get' ? 'GET' : 'POST', headers, body, redirect: 'error' as const },
    };
  }

  // apiGroup === 'superAdmin'
  if (!input.path.startsWith('/superAdmin/')) {
    fail('identityDenied', 'superAdmin 分组路径必须以 /superAdmin/ 开头', 'service');
  }
  const superKey = `${input.method} ${input.path}`;
  const allowedSuper = mode === 'read' ? SUPER_ADMIN_READ_ENDPOINTS : SUPER_ADMIN_WRITE_ENDPOINTS;
  if (!allowedSuper.has(superKey)) {
    fail('identityDenied', `超管 ${mode === 'read' ? '只读' : '写入'} 服务不允许调用未登记或非对应效果的 superAdmin 接口：${superKey}`, 'service');
  }
  if (Array.isArray(params)) fail('inputInvalid', 'superAdmin 接口 params 必须为对象', 'service');
  const rec = params as Record<string, Json>;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: 'Bearer ' + session.token,
    'z-token': session.zToken,
    Referer: ORIGIN + '/super/',
    ...signAdminParams(rec, timestamp),
  };
  const url = new URL(input.path, ORIGIN);
  if (url.origin !== ORIGIN) fail('inputInvalid', '超管请求目标域名无效', 'service');
  let body: string | undefined;
  if (input.method === 'json') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(rec);
  } else if (input.method === 'form') {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = encodeAdminParams(rec);
  } else {
    url.search = encodeAdminParams(rec);
  }
  return {
    url: url.toString(),
    init: { method: input.method === 'get' ? 'GET' : 'POST', headers, body, redirect: 'error' as const },
  };
}

function isSuccessErrno(data: Record<string, Json>): boolean {
  return Object.hasOwn(data, 'errno') && (data.errno === 0 || data.errno === '0');
}

function isExpiredErrno(data: Record<string, Json>): boolean {
  return Object.hasOwn(data, 'errno') && (data.errno === 401 || data.errno === '401' || data.errno === 556 || data.errno === '556');
}

export async function executeSuperRequest(
  provider: XhySuperProvider,
  session: SuperSession,
  identity: SuperIdentity,
  input: SuperRequestInput,
  mode: 'read' | 'write',
  signal?: AbortSignal
): Promise<SuperExecutionResult> {
  const req = buildSuperRequest(provider, session, identity, input, mode);
  const timeoutMs = input.timeoutMs ?? provider.timeoutMs ?? 60000;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const fetcher = transportOverride?.fetcher ?? (globalThis.fetch as (url: string, init: RequestInit) => Promise<AdminFetchResponse>);

  let res: AdminFetchResponse;
  try {
    res = await fetcher(req.url, { ...req.init, signal: combinedSignal });
  } catch {
    return {
      status: 'unknown',
      error: new FrameworkError('dependencyUnavailable', '超管请求连接失败、超时或重定向被阻止；未自动重试', 'service'),
    };
  }

  if (res.status === 401 || res.status === 556) {
    return {
      status: 'rejected',
      error: new FrameworkError('identityDenied', '超管凭证已过期（HTTP ' + res.status + '），请重新导入；未自动重试', 'service'),
    };
  }

  let bodyText: string;
  try {
    bodyText = await res.text();
  } catch {
    return {
      status: 'unknown',
      error: new FrameworkError('dependencyUnavailable', '读取超管响应体失败（HTTP ' + res.status + '）；未自动重试', 'service'),
    };
  }

  let parsed: Json;
  try {
    parsed = parseLosslessJson(bodyText);
  } catch {
    return {
      status: 'unknown',
      error: new FrameworkError('protocolViolation', '超管接口未返回合法 JSON（HTTP ' + res.status + '）；未自动重试', 'service'),
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      status: 'unknown',
      error: new FrameworkError('protocolViolation', '超管接口返回非对象 JSON（HTTP ' + res.status + '）；未自动重试', 'service'),
    };
  }

  const redacted = redactSuperValue(parsed, session) as Record<string, Json>;
  if (isExpiredErrno(redacted)) {
    return {
      status: 'rejected',
      error: new FrameworkError('identityDenied', '超管凭证已过期（errno=' + String(redacted.errno) + '），请重新导入；未自动重试', 'service'),
    };
  }
  if (redacted.errno === 496 || redacted.errno === '496') {
    return {
      status: 'rejected',
      error: new FrameworkError('versionMismatch', '超管接口要求更新控制台前端版本（errno=496）', 'service'),
    };
  }
  if (!res.ok || !isSuccessErrno(redacted)) {
    return {
      status: 'rejected',
      error: new FrameworkError('inputInvalid', '超管接口返回失败：HTTP ' + res.status + '，errno=' + String(redacted.errno) + '，' + String(redacted.errmsg ?? '未知响应'), 'service'),
    };
  }

  return {
    status: 'accepted',
    output: {
      errno: 0,
      ...(typeof redacted.errmsg === 'string' ? { errmsg: redacted.errmsg } : {}),
      data: redacted.data ?? null,
      identity: identitySummary(identity),
    },
  };
}

// ── Host-isolated SSL cert/key COS upload & HTTPS deploy ─────────────────────

function normalizeDomain(value: string): string {
  if (typeof value !== 'string' || value.length > 253 || !value.includes('.') ||
    !value.split('.').every(x => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(x))) {
    fail('inputInvalid', 'domain 必须是纯域名，不含协议、端口或路径', 'service');
  }
  return value.toLowerCase();
}

function isWithinDir(targetReal: string, dirPath: string): boolean {
  let rootReal: string;
  try { rootReal = fs.realpathSync(dirPath); }
  catch { rootReal = path.resolve(dirPath); }
  const t = targetReal.toLowerCase();
  const r = rootReal.toLowerCase();
  return t === r || t.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

function readSafeCertFile(provider: XhySuperProvider, filePath: string, label: string, workDir?: string): { resolved: string; bytes: Buffer } {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
    fail('inputInvalid', label + ' 必须为绝对路径', 'service');
  }
  const resolved = path.resolve(filePath);
  let stat: fs.Stats;
  let realPath: string;
  try {
    stat = fs.statSync(resolved);
    realPath = fs.realpathSync(resolved);
  } catch {
    fail('inputInvalid', label + ' 不存在或不可读', 'service');
  }
  const credFileLower = path.resolve(provider.credentialFile).toLowerCase();
  const deployPwLower = provider.deployPasswordFile ? path.resolve(provider.deployPasswordFile).toLowerCase() : null;
  const protectLower = path.resolve(provider.protectScript).toLowerCase();
  for (const candidate of [resolved, realPath]) {
    const lowerParts = candidate.split(/[\\/]/).map(s => s.toLowerCase());
    if (lowerParts.some(p => p === '.git' || p === '.private')) {
      fail('identityDenied', '禁止读取凭证或 Git 目录下的文件：' + label, 'service');
    }
    const candLower = candidate.toLowerCase();
    if (candLower === credFileLower ||
      (deployPwLower && candLower === deployPwLower) ||
      candLower === protectLower ||
      (provider.chamberSessionDir && isWithinDir(candidate, provider.chamberSessionDir))) {
      fail('identityDenied', '禁止将本地会话或凭据文件作为证书或私钥上传', 'service');
    }
  }
  if (provider.allowedUploadDirs !== undefined) {
    const allowedRoots = [...(workDir ? [workDir] : []), ...provider.allowedUploadDirs];
    if (!allowedRoots.some(dir => isWithinDir(realPath, dir))) {
      fail('identityDenied', `${label} 不在允许目录（任务 work 目录或 provider.allowedUploadDirs）内`, 'service');
    }
  }
  if (!stat.isFile() || stat.size < 1 || stat.size > 1024 * 1024) {
    fail('inputInvalid', label + ' 必须为 1B–1MiB 的常规文件', 'service');
  }
  return { resolved: realPath, bytes: fs.readFileSync(realPath) };
}

function resolveDeployPassword(provider: XhySuperProvider): string {
  if (typeof transportOverride?.deployPassword === 'string' && transportOverride.deployPassword) {
    return transportOverride.deployPassword;
  }
  if (provider.deployPasswordFile) {
    const file = path.resolve(provider.deployPasswordFile);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      fail('identityDenied', '未找到 SSL 部署口令 DPAPI 凭据文件；未上传证书，请检查 provider.deployPasswordFile', 'service');
    }
    const cipher = fs.readFileSync(file, 'utf8');
    let plain: string;
    try {
      const [decoded] = unprotectBatch(provider.protectScript, [cipher]);
      plain = Buffer.from(decoded!, 'base64').toString('utf8').trim();
    } catch {
      fail('identityDenied', 'SSL 部署口令 DPAPI 凭据解密失败；未上传证书', 'service');
    }
    if (!plain) fail('identityDenied', 'SSL 部署口令凭据内容为空；未上传证书', 'service');
    if (plain.startsWith('{')) {
      try {
        const obj = JSON.parse(plain) as Record<string, unknown>;
        const pw = typeof obj.password === 'string' ? obj.password.trim() : '';
        if (!pw) fail('identityDenied', 'SSL 部署口令 JSON 凭据缺少 password 字段；未上传证书', 'service');
        return pw;
      } catch (err) {
        if (err instanceof FrameworkError) throw err;
        fail('identityDenied', 'SSL 部署口令凭据格式损坏；未上传证书', 'service');
      }
    }
    return plain;
  }
  const pw = process.env.XHY_DEPLOY_PASSWORD;
  if (typeof pw === 'string' && pw) return pw;
  fail('identityDenied', '缺少 SSL 部署口令：请在 xhy-super provider 配置 DPAPI 凭据 deployPasswordFile（或宿主环境 XHY_DEPLOY_PASSWORD）', 'service');
}

export function prevalidateSuperSslDeploy(
  provider: XhySuperProvider,
  identity: SuperIdentity,
  input: SuperSslDeployInput,
  workDir?: string
) {
  if (provider.origin !== ORIGIN) fail('inputInvalid', '超管服务只允许固定目标域名 ' + ORIGIN, 'service');
  assertScopeAllowsGroup(identity, 'sslDeploy');
  const domain = normalizeDomain(input.domain);
  if (!/^[1-9]\d{0,19}$/.test(String(input.siteId))) fail('inputInvalid', 'siteId 必须是正整数站点 ID', 'service');
  if (typeof input.yunType !== 'string' || !input.yunType.trim()) fail('inputInvalid', '必须指定 yunType（域名来源）', 'service');
  const certFile = readSafeCertFile(provider, input.certFile, 'certFile', workDir);
  const keyFile = readSafeCertFile(provider, input.keyFile, 'keyFile', workDir);
  let cert: X509Certificate;
  try {
    cert = new X509Certificate(certFile.bytes);
    const key = createPrivateKey(keyFile.bytes);
    if (!cert.checkHost(domain) || !cert.checkPrivateKey(key)) {
      fail('inputInvalid', '证书域名或私钥不匹配', 'service');
    }
    const now = Date.now();
    if (Date.parse(cert.validFrom) > now || Date.parse(cert.validTo) <= now) {
      fail('inputInvalid', '证书未生效或已过期', 'service');
    }
  } catch (err) {
    if (err instanceof FrameworkError) throw err;
    fail('inputInvalid', '证书或私钥格式无效', 'service');
  }
  const password = resolveDeployPassword(provider);
  return {
    domain,
    siteId: String(input.siteId),
    yunType: input.yunType.trim(),
    certBytes: certFile.bytes,
    keyBytes: keyFile.bytes,
    certName: path.basename(certFile.resolved),
    keyName: path.basename(keyFile.resolved),
    fingerprint: cert.fingerprint256,
    validTo: cert.validTo,
    password,
  };
}

async function uploadCertArtifactToCos(
  session: SuperSession,
  fetcher: (url: string, init: RequestInit) => Promise<AdminFetchResponse>,
  opts: { domain: string; fileName: string; bytes: Buffer; isCert: boolean; signal: AbortSignal }
): Promise<string> {
  const authParams: Record<string, Json> = {
    shId: 0,
    typeName: '',
    fileName: opts.fileName,
    bucketType: 'cert',
    domainName: opts.domain,
    type: opts.isCert ? 'bundle' : '',
    fixCrt: opts.isCert,
  };
  const authHeaders: Record<string, string> = {
    Accept: 'application/json',
    Authorization: 'Bearer ' + session.token,
    'z-token': session.zToken,
    Referer: ORIGIN + '/super/',
    'Content-Type': 'application/x-www-form-urlencoded',
    ...signAdminParams(authParams),
  };
  let authRes: AdminFetchResponse;
  try {
    authRes = await fetcher(ORIGIN + '/resource/cos/authV2', {
      method: 'POST',
      headers: authHeaders,
      body: encodeAdminParams(authParams),
      redirect: 'error',
      signal: opts.signal,
    });
  } catch {
    fail('dependencyUnavailable', '申请证书 COS 上传凭证超时或连接失败', 'service');
  }
  if (authRes.status === 401 || authRes.status === 556) {
    fail('identityDenied', '超管凭证已过期，无法申请证书 COS 凭证', 'service');
  }
  const parsed = parseLosslessJson(await authRes.text()) as Record<string, Json>;
  if (!authRes.ok || !isSuccessErrno(parsed)) {
    fail('inputInvalid', '申请证书 COS 上传凭证失败：errno=' + String(parsed?.errno), 'service');
  }
  const data = parsed.data as Record<string, Json> | undefined;
  const creds = data?.credentials as Record<string, Json> | undefined;
  const key = typeof data?.key === 'string' ? data.key : '';
  const tmpSecretId = typeof creds?.tmpSecretId === 'string' ? creds.tmpSecretId : '';
  const tmpSecretKey = typeof creds?.tmpSecretKey === 'string' ? creds.tmpSecretKey : '';
  const sessionToken = typeof creds?.sessionToken === 'string' ? creds.sessionToken : '';
  if (!tmpSecretId || !tmpSecretKey || !sessionToken || !key) {
    fail('protocolViolation', '证书 COS 上传授权响应不完整', 'service');
  }

  const normalizedKey = key.startsWith('/') ? key.slice(1) : key;
  const contentMd5 = createHash('md5').update(opts.bytes).digest('base64');
  const putHeaders: Record<string, string> = {
    Host: COS_HOST,
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(opts.bytes.length),
    'Content-MD5': contentMd5,
    'x-cos-security-token': sessionToken,
  };
  putHeaders.Authorization = signCosV5({
    secretId: tmpSecretId,
    secretKey: tmpSecretKey,
    method: 'PUT',
    key: '/' + normalizedKey,
    headers: putHeaders,
  });

  const encodedPath = normalizedKey.split('/').map(encodeURIComponent).join('/');
  let putRes: AdminFetchResponse;
  try {
    putRes = await fetcher(`https://${COS_HOST}/${encodedPath}`, {
      method: 'PUT',
      headers: putHeaders,
      body: new Uint8Array(opts.bytes),
      redirect: 'error',
      signal: opts.signal,
    });
  } catch {
    fail('dependencyUnavailable', '证书文件 COS 上传超时或连接失败；未提交部署', 'service');
  }
  if (!putRes.ok || putRes.status !== 200) {
    fail('dependencyUnavailable', '证书文件 COS 上传失败（HTTP ' + putRes.status + '）；未提交部署', 'service');
  }
  return CERT_CDN + '/' + encodedPath;
}

export async function executeSuperSslDeploy(
  provider: XhySuperProvider,
  session: SuperSession,
  identity: SuperIdentity,
  input: SuperSslDeployInput,
  signal?: AbortSignal,
  workDir?: string
): Promise<SuperExecutionResult> {
  const validated = prevalidateSuperSslDeploy(provider, identity, input, workDir);
  const deployOrigin = provider.deployOrigin ?? DEPLOY_ORIGIN;
  if (deployOrigin !== DEPLOY_ORIGIN) fail('inputInvalid', 'SSL 部署服务只允许固定域名 ' + DEPLOY_ORIGIN, 'service');

  const timeoutMs = input.timeoutMs ?? provider.timeoutMs ?? 90000;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const fetcher = transportOverride?.fetcher ?? (globalThis.fetch as (url: string, init: RequestInit) => Promise<AdminFetchResponse>);

  let keyUrl: string;
  let crtUrl: string;
  try {
    keyUrl = await uploadCertArtifactToCos(session, fetcher, {
      domain: validated.domain, fileName: validated.keyName, bytes: validated.keyBytes, isCert: false, signal: combinedSignal,
    });
    crtUrl = await uploadCertArtifactToCos(session, fetcher, {
      domain: validated.domain, fileName: validated.certName, bytes: validated.certBytes, isCert: true, signal: combinedSignal,
    });
  } catch (err) {
    const fw = err instanceof FrameworkError ? err : new FrameworkError('dependencyUnavailable', '证书上传 COS 失败；未提交部署', 'service');
    return { status: 'rejected', error: fw };
  }

  const deployParams = new URLSearchParams({
    password: validated.password,
    domain: validated.domain,
    siteId: validated.siteId,
    crtUrl,
    keyUrl,
    yunType: validated.yunType,
  });
  let deployHttp: number | null = null;
  let deployErrno: number | null = null;
  let known = false;
  try {
    const res = await fetcher(`${deployOrigin}/webDeploy/addHttps?${deployParams.toString()}`, {
      method: 'GET',
      redirect: 'error',
      signal: combinedSignal,
    });
    deployHttp = res.status;
    const raw = parseLosslessJson(await res.text());
    const redacted = redactSuperValue(raw, session, [validated.password]) as Record<string, Json>;
    if (redacted && typeof redacted === 'object' && !Array.isArray(redacted)) {
      if (typeof redacted.errno === 'number') deployErrno = redacted.errno;
      else if (typeof redacted.errno === 'string' && /^-?\d+$/.test(redacted.errno)) deployErrno = Number(redacted.errno);
      known = true;
    }
  } catch {
    // Do not replay write; return unknown so caller verifies live TLS fingerprint.
    return {
      status: 'unknown',
      error: new FrameworkError('effectUnknown', 'SSL 部署请求响应未知；未自动重试，请使用 verify-ssl 核验线上 TLS 指纹', 'service'),
    };
  }

  const output: Record<string, Json> = {
    errno: 0,
    data: {
      siteId: validated.siteId,
      domain: validated.domain,
      yunType: validated.yunType,
      fingerprint: validated.fingerprint,
      validTo: validated.validTo,
      deployKnown: known,
      deployHttp,
      deployErrno,
    },
    identity: identitySummary(identity),
  };
  assertJson(output);
  return { status: 'accepted', output };
}

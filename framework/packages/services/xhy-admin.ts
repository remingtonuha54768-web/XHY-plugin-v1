import fs from 'node:fs';
import path from 'node:path';
import { createHash, createHmac } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { assertJson, type Json } from '../protocol/json.js';
import { fail, FrameworkError } from '../protocol/errors.js';
import type { AssociationIdentity, XhyAdminProvider } from './contracts.js';
import { lookupAdminEndpointEffect, type AdminEndpointEffect, type AdminHttpMethod } from './admin-endpoint-catalog.js';
import type { InvoiceSelection } from './invoice-mark.js';

export interface AdminCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
}

export interface AssociationSession {
  schema: 1;
  shId: string;
  branchId: string;
  adminId: string;
  token: string;
  zToken: string;
  version: string;
  chamberName?: string;
  adminName?: string;
  userAgent?: string;
  cookies?: AdminCookie[];
  expired?: boolean;
  currentIdentity?: { branchId?: string | number };
}

export interface AdminRequestInput {
  method: 'get' | 'form' | 'json';
  path: string;
  params: Record<string, Json> | Json[];
  timeoutMs?: number;
  allowedErrnos?: number[];
  invoiceSelection?: InvoiceSelection[];
}

export interface AdminCosUploadInput {
  kind: 'cos';
  filePath: string;
  typeName: string;
  contentType: string;
  fileName?: string;
  registerCosInfo?: boolean;
  timeoutMs?: number;
}

export interface AdminMultipartUploadInput {
  kind: 'multipart';
  path: string;
  fieldName: string;
  filePath: string;
  contentType: string;
  fileName?: string;
  params?: Record<string, Json>;
  timeoutMs?: number;
}

export type AdminUploadInput = AdminCosUploadInput | AdminMultipartUploadInput;

export interface AdminExecutionResult {
  status: 'accepted' | 'rejected' | 'unknown';
  output?: Record<string, Json>;
  error?: FrameworkError;
}

export interface AdminFetchResponse {
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  text(): Promise<string>;
}

export interface AdminTransportOverride {
  loadSession?: (provider: XhyAdminProvider, identity: AssociationIdentity) => AssociationSession;
  fetcher?: (url: string, init: RequestInit) => Promise<AdminFetchResponse>;
}

let transportOverride: AdminTransportOverride | null = null;

/** Test-only injection seam (never exposed via Profile/CLI). */
export function registerAdminTransport(override: AdminTransportOverride): void {
  transportOverride = override;
}

export function resetAdminTransport(): void {
  transportOverride = null;
}

const ORIGIN = 'https://www.shanghuiyi.com';
const BASE = ORIGIN + '/admin';
const DEFAULT_SIGN_SECRET = 'KKFSn7jU';
const SESSION_KEY_RE = /^(\d+)_(\d+)_(\d+)\.dpapi$/;
const SENSITIVE_KEY_RE = /^(authorization|z[-_]?token|cookie|password|secret|token|access[-_]?token|private[-_]?key)$/i;

function emojiEncode(e: string): string {
  return e.replace(
    /(?:\uD83D[\uDE00-\uDE4F])|(?:\uD83C[\uDF00-\uDFFF]|\uD83D[\uDC00-\uDDFF])|(?:\uD83D[\uDE80-\uDEFF])|(?:\uD83C[\uDDE0-\uDDFF])|[\u2600-\u26FF]|[\u2700-\u27BF]|(?:\uD83E[\uDD00-\uDDFF])|(?:\uD83E[\uDE70-\uDEFF])|[\uFE00-\uFE0F]|(?:[\uD840-\uD868][\uDC00-\uDFFF]|\uD869[\uDC00-\uDEDF])|(?:\uD869[\uDF00-\uDFFF]|[\uD86A-\uD86C][\uDC00-\uDFFF]|\uD86D[\uDC00-\uDF3F])|(?:\uD86D[\uDF40-\uDFFF]|\uD86E[\uDC00-\uDC1F])|(?:\uD86E[\uDC20-\uDFFF]|[\uD86F-\uD872][\uDC00-\uDFFF]|\uD873[\uDC00-\uDEAF])|(?:\uD873[\uDEB0-\uDFFF]|[\uD874-\uD879][\uDC00-\uDFFF]|\uD87A[\uDC00-\uDFEF])|(?:[\uD880-\uD883][\uDC00-\uDFFF]|\uD884[\uDC00-\uDF4F])|(?:\uD884[\uDF50-\uDFFF]|[\uD885-\uD887][\uDC00-\uDFFF]|\uD888[\uDC00-\uDFAF])/g,
    m => encodeURIComponent(m)
  );
}

export function genAdminSignStr(params: unknown): string {
  let obj: Record<string, unknown> = {};
  if (typeof params === 'string') obj = JSON.parse(params) as Record<string, unknown>;
  else if (params && typeof params === 'object') obj = { ...(params as Record<string, unknown>) };
  const parts: string[] = [];
  for (const key of Object.keys(obj).sort()) {
    const value = obj[key];
    if (typeof value === 'number' && Number.isNaN(value)) continue;
    if (value == null || value === '' || String(value).length === 0 || /^\s*$/.test(String(value))) continue;
    parts.push(key + '=' + (typeof value === 'object' ? JSON.stringify(value) : String(value)));
  }
  return emojiEncode(parts.join('&'));
}

export function signAdminParams(params: unknown, timestamp = Date.now(), secret = DEFAULT_SIGN_SECRET) {
  return {
    sign: createHash('md5').update(genAdminSignStr(params) + timestamp + secret, 'utf8').digest('hex'),
    signTimeStamp: String(timestamp),
  };
}

export function safeAdminPath(p: string): string {
  if (typeof p !== 'string' || !/^\/[A-Za-z0-9_/-]+$/.test(p) || p.startsWith('//') || p.includes('..')) {
    fail('inputInvalid', 'path 必须是 /user/memberList 形式的本站 API 路径，不能带域名或查询串', 'service');
  }
  return p;
}

export function scopeAdminParams(input: Record<string, Json> | Json[], session: Pick<AssociationSession, 'shId' | 'branchId'>): Record<string, Json> | Json[] {
  if (!input || typeof input !== 'object') fail('inputInvalid', '参数必须是 JSON 对象或数组', 'service');
  const copy = structuredClone(input);
  const apply = (item: unknown): Record<string, Json> => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail('inputInvalid', '顶层数组只能包含对象', 'service');
    const record = item as Record<string, Json>;
    if (Object.hasOwn(record, 'shId') && String(record.shId) !== String(session.shId)) {
      fail('identityDenied', '参数 shId 与冻结协会身份不一致，拒绝发送', 'service');
    }
    record.shId = String(session.shId);
    const branchId = String(session.branchId ?? '0');
    if (!/^\d+$/.test(branchId)) fail('identityDenied', '会话 branchId 无效', 'service');
    const branchBig = BigInt(branchId);
    if (branchBig > 0n) {
      if (Object.hasOwn(record, 'branchId') && String(record.branchId) !== branchId) {
        fail('identityDenied', '参数 branchId 与冻结分会身份不一致，拒绝发送', 'service');
      }
      record.branchId = branchBig <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(branchId) : branchId;
    }
    return record;
  };
  return Array.isArray(copy) ? copy.map(apply) : apply(copy);
}

export function encodeAdminParams(obj: Record<string, Json>): string {
  const pairs: string[] = [];
  const walk = (key: string, value: unknown) => {
    if (value === undefined) return;
    if (value !== null && typeof value === 'object') {
      for (const k of Object.keys(value as Record<string, unknown>)) walk(key + '[' + k + ']', (value as Record<string, unknown>)[k]);
    } else {
      pairs.push(encodeURIComponent(key) + '=' + encodeURIComponent(value === null ? '' : String(value)));
    }
  };
  for (const k of Object.keys(obj)) walk(k, obj[k]);
  return pairs.join('&');
}

export function buildAdminRequest(session: AssociationSession, method: 'get' | 'form' | 'json', apiPath: string, input: Record<string, Json> | Json[], timestamp = Date.now()) {
  safeAdminPath(apiPath);
  if (!['get', 'form', 'json'].includes(method)) fail('inputInvalid', 'method 必须为 get / form / json', 'service');
  const params = scopeAdminParams(input, session);
  if (Array.isArray(params) && method !== 'json') fail('inputInvalid', '顶层数组仅支持 json 编码', 'service');
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: 'Bearer ' + session.token,
    'Z-TOKEN': session.zToken,
    'X-CONSOLE-VERSION': session.version,
    Origin: ORIGIN,
    Referer: ORIGIN + '/console/',
    ...signAdminParams(params, timestamp),
  };
  if (session.userAgent) headers['User-Agent'] = session.userAgent;
  const url = new URL(BASE + apiPath);
  const now = Date.now() / 1000;
  const cookies = (session.cookies ?? []).filter(c =>
    (c.expires === -1 || c.expires > now) &&
    (c.domain === 'www.shanghuiyi.com' || c.domain === '.shanghuiyi.com' || c.domain === '.www.shanghuiyi.com') &&
    (url.pathname === c.path || url.pathname.startsWith(c.path.endsWith('/') ? c.path : c.path + '/'))
  );
  if (cookies.length) headers.Cookie = cookies.map(c => c.name + '=' + c.value).join('; ');
  let body: string | undefined;
  if (method === 'json') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(params);
  } else if (method === 'form') {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = encodeAdminParams(params as Record<string, Json>);
  } else {
    url.search = encodeAdminParams(params as Record<string, Json>);
  }
  return {
    url: url.toString(),
    init: { method: method === 'get' ? 'GET' : 'POST', headers, body, redirect: 'error' as const },
  };
}

export function parseLosslessJson(text: string): Json {
  const cleaned = String(text).replace(/^\uFEFF/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned, ((_k: string, v: unknown, ctx?: { source?: string }) => {
      if (typeof v === 'number' && ctx && typeof ctx.source === 'string' && /^-?\d+$/.test(ctx.source)) {
        const n = BigInt(ctx.source);
        if (n > BigInt(Number.MAX_SAFE_INTEGER) || n < BigInt(Number.MIN_SAFE_INTEGER)) return ctx.source;
      }
      return v;
    }) as (this: unknown, key: string, value: unknown) => unknown);
  } catch {
    fail('protocolViolation', '服务端返回无效 JSON', 'service');
  }
  assertJson(parsed);
  return parsed;
}

export function redactAdminValue(value: Json, session: AssociationSession): Json {
  if (Array.isArray(value)) return value.map(v => redactAdminValue(v, session));
  if (value && typeof value === 'object') {
    const out: Record<string, Json> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : redactAdminValue(v, session);
    }
    return out;
  }
  if (typeof value === 'string') {
    let next = value;
    const secrets = [session.token, session.zToken, ...(session.cookies ?? []).map(c => c?.value)];
    for (const secret of secrets) {
      if (typeof secret === 'string' && secret.length >= 8) next = next.split(secret).join('[REDACTED]');
    }
    return next;
  }
  return value;
}

export function unprotectBatch(protectScript: string, ciphers: string[]): string[] {
  if (process.platform !== 'win32') fail('isolationUnavailable', 'Windows DPAPI 会话解密仅支持 Windows', 'service');
  if (!fs.existsSync(protectScript) || !fs.statSync(protectScript).isFile()) fail('dependencyUnavailable', 'DPAPI 解密脚本不存在', 'service');
  const powershell = process.env.SystemRoot
    ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : 'powershell.exe';
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', protectScript, '-Action', 'batch'], {
    input: JSON.stringify({ schema: 1, operations: ciphers.map(input => ({ action: 'unprotect', input })) }),
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
    timeout: 30000,
  });
  if (result.error || result.status !== 0) fail('identityDenied', 'Windows DPAPI 会话解密失败；未降级或泄露凭证', 'service');
  let body: { schema?: number; results?: unknown };
  try { body = JSON.parse(result.stdout); } catch { fail('identityDenied', 'DPAPI 解密输出格式无效', 'service'); }
  if (body.schema !== 1 || !Array.isArray(body.results) || body.results.length !== ciphers.length || body.results.some(r => typeof r !== 'string')) {
    fail('identityDenied', 'DPAPI 解密结果不完整', 'service');
  }
  return body.results as string[];
}

export function loadAssociationSession(provider: XhyAdminProvider, identity: AssociationIdentity): AssociationSession {
  if (transportOverride?.loadSession) {
    const mocked = transportOverride.loadSession(provider, identity);
    return validateLoadedSession(mocked, identity);
  }
  if (!fs.existsSync(provider.sessionDir) || !fs.statSync(provider.sessionDir).isDirectory()) {
    fail('identityDenied', '本地协会会话目录不可用', 'service');
  }
  const candidateDirs = [provider.sessionDir];
  const nested = path.join(provider.sessionDir, 'sessions');
  if (fs.existsSync(nested) && fs.statSync(nested).isDirectory()) candidateDirs.push(nested);

  const matchedFiles = new Map<string, string>();
  for (const dir of candidateDirs) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const m = SESSION_KEY_RE.exec(entry.name);
      if (!m) continue;
      const [, shId, branchId, adminId] = m;
      if (shId !== identity.shId) continue;
      if (identity.branchId !== undefined && branchId !== identity.branchId) continue;
      if (identity.adminId !== undefined && adminId !== identity.adminId) continue;
      const key = `${shId}_${branchId}_${adminId}`;
      if (matchedFiles.has(key)) fail('identityDenied', '共享会话目录存在重复身份文件，拒绝自动选择', 'service');
      matchedFiles.set(key, path.join(dir, entry.name));
    }
  }
  if (matchedFiles.size === 0) fail('identityDenied', '未找到匹配协会身份的本地会话缓存，请先登录', 'service');
  if (matchedFiles.size > 1) fail('identityDenied', '存在多个匹配的协会会话，请显式指定 branchId 与 adminId', 'service');

  const file = [...matchedFiles.values()][0]!;
  const cipher = fs.readFileSync(file, 'utf8');
  const [plainBase64] = unprotectBatch(provider.protectScript, [cipher]);
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.from(plainBase64!, 'base64').toString('utf8')); }
  catch { fail('identityDenied', '本地会话缓存内容损坏', 'service'); }
  return validateLoadedSession(parsed as AssociationSession, identity);
}

function validateLoadedSession(s: AssociationSession, identity: AssociationIdentity): AssociationSession {
  if (!s || typeof s !== 'object' || s.schema !== 1 || typeof s.token !== 'string' || !s.token || typeof s.zToken !== 'string' || !s.zToken || typeof s.version !== 'string' || !s.version) {
    fail('identityDenied', '本地会话不完整，请重新登录', 'service');
  }
  const shId = String(s.shId ?? '');
  const branchId = String(s.branchId ?? '0');
  const adminId = String(s.adminId ?? '');
  if (shId !== identity.shId) fail('identityDenied', '会话 shId 与冻结身份不符', 'service');
  if (identity.branchId !== undefined && branchId !== identity.branchId) fail('identityDenied', '会话 branchId 与冻结身份不符', 'service');
  if (identity.adminId !== undefined && adminId !== identity.adminId) fail('identityDenied', '会话 adminId 与冻结身份不符', 'service');
  if (s.currentIdentity?.branchId != null && String(s.currentIdentity.branchId) !== branchId) {
    fail('identityDenied', '会话分会身份内部不一致', 'service');
  }
  if (s.expired) fail('identityDenied', '登录会话已标记过期，请重新登录；未发送请求', 'service');
  return { ...s, shId, branchId, adminId };
}

function isSuccessErrno(data: Record<string, Json>): boolean {
  return Object.hasOwn(data, 'errno') && (data.errno === 0 || data.errno === '0');
}

function isExpiredErrno(data: Record<string, Json>): boolean {
  return Object.hasOwn(data, 'errno') && (data.errno === 401 || data.errno === '401' || data.errno === 556 || data.errno === '556');
}

const NEVER_ALLOW_ERRNOS = new Set([401, 496, 556]);

export function assertAdminEndpointAllowed(
  method: AdminHttpMethod,
  apiPath: string,
  mode: AdminEndpointEffect
): void {
  const normalized = safeAdminPath(apiPath);
  const registered = lookupAdminEndpointEffect(method, normalized);
  if (!registered) {
    fail('identityDenied', `未登记的协会后台接口或方法组合，宿主拒绝发送：${method} ${normalized}`, 'service');
  }
  if (registered !== mode) {
    const label = mode === 'read' ? '只读服务禁止调用已登记的写入接口' : '写入服务禁止调用已登记的只读接口';
    fail('identityDenied', `${label}：${method} ${normalized}`, 'service');
  }
}

function normalizeAllowedErrnos(mode: AdminEndpointEffect, raw?: number[]): ReadonlySet<number> {
  if (raw === undefined) return new Set();
  if (mode !== 'read') fail('inputInvalid', '写服务不允许配置 allowedErrnos', 'service');
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 8) {
    fail('inputInvalid', 'allowedErrnos 必须为 1–8 个正整数', 'service');
  }
  const set = new Set<number>();
  for (const code of raw) {
    if (!Number.isSafeInteger(code) || code < 1 || code > 999999) {
      fail('inputInvalid', 'allowedErrnos 包含无效业务码', 'service');
    }
    if (NEVER_ALLOW_ERRNOS.has(code)) {
      fail('identityDenied', `禁止将认证或版本过期业务码（${code}）加入 allowedErrnos`, 'service');
    }
    set.add(code);
  }
  return set;
}

export async function executeAdminRequest(
  provider: XhyAdminProvider,
  session: AssociationSession,
  input: AdminRequestInput,
  signal?: AbortSignal,
  mode: AdminEndpointEffect = 'read'
): Promise<AdminExecutionResult> {
  if (provider.origin !== ORIGIN) fail('inputInvalid', '生产服务只允许固定目标域名 ' + ORIGIN, 'service');
  assertAdminEndpointAllowed(input.method, input.path, mode);
  const allowedErrnos = normalizeAllowedErrnos(mode, input.allowedErrnos);
  const req = buildAdminRequest(session, input.method, input.path, input.params);
  const timeoutMs = input.timeoutMs ?? provider.timeoutMs ?? 60000;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const fetcher = transportOverride?.fetcher ?? (globalThis.fetch as (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>);

  let res: { ok: boolean; status: number; text(): Promise<string> };
  try {
    res = await fetcher(req.url, { ...req.init, signal: combinedSignal });
  } catch {
    return {
      status: 'unknown',
      error: new FrameworkError('dependencyUnavailable', '请求超时、连接失败或重定向被阻止；未自动重试', 'service'),
    };
  }

  if (res.status === 401 || res.status === 556) {
    return {
      status: 'rejected',
      error: new FrameworkError('identityDenied', '登录会话已过期（HTTP ' + res.status + '），未自动重试', 'service'),
    };
  }

  let bodyText: string;
  try { bodyText = await res.text(); }
  catch {
    return {
      status: 'unknown',
      error: new FrameworkError('dependencyUnavailable', '读取服务端响应体失败（HTTP ' + res.status + '），未自动重试', 'service'),
    };
  }

  let parsed: Json;
  try { parsed = parseLosslessJson(bodyText); }
  catch {
    return {
      status: 'unknown',
      error: new FrameworkError('protocolViolation', '服务端未返回合法 JSON（HTTP ' + res.status + '），未自动重试', 'service'),
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      status: 'unknown',
      error: new FrameworkError('protocolViolation', '服务端返回非对象 JSON（HTTP ' + res.status + '），未自动重试', 'service'),
    };
  }

  const redacted = redactAdminValue(parsed, session) as Record<string, Json>;
  if (isExpiredErrno(redacted)) {
    return {
      status: 'rejected',
      error: new FrameworkError('identityDenied', '登录会话已过期（errno=' + String(redacted.errno) + '），未自动重试', 'service'),
    };
  }
  if (redacted.errno === 496 || redacted.errno === '496') {
    return {
      status: 'rejected',
      error: new FrameworkError('versionMismatch', '服务端要求更新控制台前端版本（errno=496），请重新登录', 'service'),
    };
  }
  if (!res.ok) {
    return {
      status: 'rejected',
      error: new FrameworkError('inputInvalid', '接口返回失败：HTTP ' + res.status + '，errno=' + String(redacted.errno) + '，' + String(redacted.errmsg ?? '未知响应'), 'service'),
    };
  }
  if (!isSuccessErrno(redacted)) {
    const errnoNum = typeof redacted.errno === 'number' || typeof redacted.errno === 'string' ? Number(redacted.errno) : Number.NaN;
    if (mode === 'read' && Number.isSafeInteger(errnoNum) && allowedErrnos.has(errnoNum)) {
      return {
        status: 'accepted',
        output: {
          errno: errnoNum,
          ...(typeof redacted.errmsg === 'string' ? { errmsg: redacted.errmsg } : {}),
          data: redacted.data ?? null,
          identity: { shId: session.shId, branchId: session.branchId, adminId: session.adminId },
        },
      };
    }
    return {
      status: 'rejected',
      error: new FrameworkError('inputInvalid', '接口返回失败：HTTP ' + res.status + '，errno=' + String(redacted.errno) + '，' + String(redacted.errmsg ?? '未知响应'), 'service'),
    };
  }

  return {
    status: 'accepted',
    output: {
      errno: 0,
      ...(typeof redacted.errmsg === 'string' ? { errmsg: redacted.errmsg } : {}),
      data: redacted.data ?? null,
      identity: { shId: session.shId, branchId: session.branchId, adminId: session.adminId },
    },
  };
}

const RESOURCE_BASE = ORIGIN + '/resource';
const COS_BUCKET = 'shy-prod-1-1256800999';
const COS_REGION = 'ap-shanghai';
const COS_HOST = `${COS_BUCKET}.cos.${COS_REGION}.myqcloud.com`;
const COS_CDN = 'https://console.shanghuiyidisk.com';
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

function camSafeUrlEncode(str: string): string {
  return encodeURIComponent(str)
    .replace(/!/g, '%21')
    .replace(/'/g, '%27')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\*/g, '%2A');
}

function cosSortedKeys(obj: Record<string, string>, lowerKey: boolean): string[] {
  const keys = Object.keys(obj).map(k => (lowerKey ? camSafeUrlEncode(k).toLowerCase() : k));
  return keys.sort((a, b) => {
    const la = a.toLowerCase();
    const lb = b.toLowerCase();
    return la === lb ? 0 : la > lb ? 1 : -1;
  });
}

function cosObjToStr(obj: Record<string, string>): string {
  return cosSortedKeys(obj, false)
    .map(k => camSafeUrlEncode(k).toLowerCase() + '=' + camSafeUrlEncode(obj[k] ?? ''))
    .join('&');
}

/** Zero-dependency Tencent COS XML v5 Authorization header (parity with cos-nodejs-sdk-v5 util.getAuth). */
export function signCosV5(opt: {
  secretId: string;
  secretKey: string;
  method: string;
  key: string;
  headers: Record<string, string>;
  keyTime?: string;
}): string {
  const method = opt.method.toLowerCase();
  const pathname = opt.key.startsWith('/') ? opt.key : '/' + opt.key;
  const now = Math.round(Date.now() / 1000) - 1;
  const qKeyTime = opt.keyTime ?? `${now};${now + 900}`;
  const signable = new Set([
    'cache-control', 'content-disposition', 'content-encoding', 'content-length',
    'content-md5', 'content-type', 'expect', 'expires', 'host', 'if-match',
    'if-modified-since', 'if-none-match', 'if-unmodified-since', 'origin',
    'range', 'transfer-encoding', 'pic-operations',
  ]);
  const signedHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(opt.headers)) {
    const lk = k.toLowerCase();
    if (lk.includes('x-cos-') || lk.includes('x-ci-') || signable.has(lk)) {
      signedHeaders[k] = String(v);
    }
  }
  const qHeaderList = cosSortedKeys(signedHeaders, true).join(';').toLowerCase();
  const signKey = createHmac('sha1', opt.secretKey).update(qKeyTime).digest('hex');
  const formatString = [method, pathname, '', cosObjToStr(signedHeaders), ''].join('\n');
  const hashedFormat = createHash('sha1').update(Buffer.from(formatString, 'utf8')).digest('hex');
  const stringToSign = ['sha1', qKeyTime, hashedFormat, ''].join('\n');
  const qSignature = createHmac('sha1', signKey).update(stringToSign).digest('hex');
  return [
    'q-sign-algorithm=sha1',
    'q-ak=' + opt.secretId,
    'q-sign-time=' + qKeyTime,
    'q-key-time=' + qKeyTime,
    'q-header-list=' + qHeaderList,
    'q-url-param-list=',
    'q-signature=' + qSignature,
  ].join('&');
}

function isWithinDir(targetReal: string, dirPath: string): boolean {
  let rootReal: string;
  try { rootReal = fs.realpathSync(dirPath); }
  catch { rootReal = path.resolve(dirPath); }
  const t = targetReal.toLowerCase();
  const r = rootReal.toLowerCase();
  return t === r || t.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

function validateUploadFile(provider: XhyAdminProvider, filePath: string, workDir?: string): { resolved: string; size: number } {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
    fail('inputInvalid', '上传文件路径必须为绝对路径', 'service');
  }
  const resolved = path.resolve(filePath);
  let stat: fs.Stats;
  let realPath: string;
  try {
    stat = fs.statSync(resolved);
    realPath = fs.realpathSync(resolved);
  } catch {
    fail('inputInvalid', '待上传文件不存在或不可读', 'service');
  }
  for (const candidate of [resolved, realPath]) {
    const lowerParts = candidate.split(/[\\/]/).map(s => s.toLowerCase());
    if (lowerParts.some(p => p === '.git' || p === '.private')) {
      fail('identityDenied', '禁止上传凭证或 Git 目录下的文件', 'service');
    }
    if (isWithinDir(candidate, provider.sessionDir)) {
      fail('identityDenied', '禁止上传本地会话目录下的文件', 'service');
    }
    if (candidate.toLowerCase() === path.resolve(provider.protectScript).toLowerCase()) {
      fail('identityDenied', '禁止上传凭据保护脚本', 'service');
    }
  }
  if (provider.allowedUploadDirs !== undefined) {
    const allowedRoots = [...(workDir ? [workDir] : []), ...provider.allowedUploadDirs];
    if (!allowedRoots.some(dir => isWithinDir(realPath, dir))) {
      fail('identityDenied', '待上传文件不在允许目录（任务 work 目录或 provider.allowedUploadDirs）内', 'service');
    }
  }
  if (!stat.isFile() || stat.size < 1) fail('inputInvalid', '待上传文件必须为非空常规文件', 'service');
  if (stat.size > MAX_UPLOAD_BYTES) fail('resourceExceeded', '待上传文件超过 50 MiB 上限', 'service');
  return { resolved: realPath, size: stat.size };
}

export function prevalidateAdminUpload(provider: XhyAdminProvider, session: AssociationSession, input: AdminUploadInput, workDir?: string): void {
  if (provider.origin !== ORIGIN) fail('inputInvalid', '生产服务只允许固定目标域名 ' + ORIGIN, 'service');
  validateUploadFile(provider, input.filePath, workDir);
  if (input.kind === 'multipart') {
    safeAdminPath(input.path);
    scopeAdminParams(input.params ?? {}, session);
  }
}

export async function executeAdminUpload(
  provider: XhyAdminProvider,
  session: AssociationSession,
  input: AdminUploadInput,
  signal?: AbortSignal,
  workDir?: string
): Promise<AdminExecutionResult> {
  if (provider.origin !== ORIGIN) fail('inputInvalid', '生产服务只允许固定目标域名 ' + ORIGIN, 'service');
  const { resolved } = validateUploadFile(provider, input.filePath, workDir);
  const bytes = fs.readFileSync(resolved);
  const fileName = input.fileName || path.basename(resolved);
  const fileSha256 = createHash('sha256').update(bytes).digest('hex');
  const fileMd5 = createHash('md5').update(bytes).digest('hex');
  const timeoutMs = input.timeoutMs ?? provider.timeoutMs ?? 180000;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const fetcher = transportOverride?.fetcher ?? (globalThis.fetch as (url: string, init: RequestInit) => Promise<AdminFetchResponse>);
  const identityOut = { shId: session.shId, branchId: session.branchId, adminId: session.adminId };

  if (input.kind === 'multipart') {
    safeAdminPath(input.path);
    const scoped = scopeAdminParams(input.params ?? {}, session) as Record<string, Json>;
    const req = buildAdminRequest(session, 'form', input.path, scoped);
    const headers: Record<string, string> = { ...(req.init.headers as Record<string, string>) };
    delete headers['Content-Type'];
    const form = new FormData();
    for (const [k, v] of Object.entries(scoped)) {
      if (v === undefined || v === null) continue;
      form.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
    form.append(input.fieldName, new Blob([bytes], { type: input.contentType }), fileName);

    let res: AdminFetchResponse;
    try {
      res = await fetcher(req.url, { method: 'POST', headers, body: form, redirect: 'error', signal: combinedSignal });
    } catch {
      return { status: 'unknown', error: new FrameworkError('dependencyUnavailable', 'multipart 上传超时或网络异常；结果未知，未自动重试', 'service') };
    }
    if (res.status === 401 || res.status === 556) {
      return { status: 'rejected', error: new FrameworkError('identityDenied', '登录会话已过期（HTTP ' + res.status + '），未自动重试', 'service') };
    }
    let text: string;
    try { text = await res.text(); }
    catch { return { status: 'unknown', error: new FrameworkError('dependencyUnavailable', '读取 multipart 上传响应失败', 'service') }; }
    let parsed: Json;
    try { parsed = parseLosslessJson(text); }
    catch { return { status: 'unknown', error: new FrameworkError('protocolViolation', 'multipart 上传未返回合法 JSON', 'service') }; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { status: 'unknown', error: new FrameworkError('protocolViolation', 'multipart 上传返回非对象 JSON', 'service') };
    }
    const redacted = redactAdminValue(parsed, session) as Record<string, Json>;
    if (isExpiredErrno(redacted)) {
      return { status: 'rejected', error: new FrameworkError('identityDenied', '登录会话已过期（errno=' + String(redacted.errno) + '）', 'service') };
    }
    if (!res.ok || !isSuccessErrno(redacted)) {
      return { status: 'rejected', error: new FrameworkError('inputInvalid', 'multipart 上传失败：HTTP ' + res.status + '，errno=' + String(redacted.errno) + '，' + String(redacted.errmsg ?? '未知响应'), 'service') };
    }
    return {
      status: 'accepted',
      output: {
        kind: 'multipart',
        errno: 0,
        ...(typeof redacted.errmsg === 'string' ? { errmsg: redacted.errmsg } : {}),
        data: redacted.data ?? null,
        fileName,
        bytes: bytes.length,
        sha256: fileSha256,
        identity: identityOut,
      },
    };
  }

  // kind === 'cos': /resource/cos/authV2 -> COS v5 PUT -> HEAD check -> optional /admin/CosInfo/insertCosInfo
  const authReq = buildAdminRequest(session, 'form', '/cos/authV2', { shId: session.shId, typeName: input.typeName, fileName });
  let authRes: AdminFetchResponse;
  try {
    authRes = await fetcher(RESOURCE_BASE + '/cos/authV2', { ...authReq.init, signal: combinedSignal });
  } catch {
    return { status: 'unknown', error: new FrameworkError('dependencyUnavailable', '获取 COS 上传凭证超时；未自动重试', 'service') };
  }
  if (authRes.status === 401 || authRes.status === 556) {
    return { status: 'rejected', error: new FrameworkError('identityDenied', '登录会话已过期（COS 授权 HTTP ' + authRes.status + '）', 'service') };
  }
  let authJson: Record<string, Json>;
  try {
    const parsed = parseLosslessJson(await authRes.text());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error();
    authJson = parsed as Record<string, Json>;
  } catch {
    return { status: 'unknown', error: new FrameworkError('protocolViolation', 'COS 授权未返回合法 JSON', 'service') };
  }
  if (!authRes.ok || !isSuccessErrno(authJson)) {
    return { status: 'rejected', error: new FrameworkError('inputInvalid', 'COS 授权失败：' + String(authJson.errmsg ?? authRes.status), 'service') };
  }
  const authData = (authJson.data && typeof authJson.data === 'object' && !Array.isArray(authJson.data))
    ? authJson.data as Record<string, Json> : {};
  const creds = (authData.credentials && typeof authData.credentials === 'object' && !Array.isArray(authData.credentials))
    ? authData.credentials as Record<string, Json> : {};
  const key = typeof authData.key === 'string' ? authData.key : '';
  const tmpSecretId = typeof creds.tmpSecretId === 'string' ? creds.tmpSecretId : '';
  const tmpSecretKey = typeof creds.tmpSecretKey === 'string' ? creds.tmpSecretKey : '';
  const sessionToken = typeof creds.sessionToken === 'string' ? creds.sessionToken : '';
  if (!key || !key.startsWith('shy/' + session.shId + '/') || !tmpSecretId || !tmpSecretKey || !sessionToken) {
    return { status: 'rejected', error: new FrameworkError('identityDenied', 'COS 授权返回无效（key 归属或临时凭证不完整）', 'service') };
  }

  const encodedPath = key.split('/').map(camSafeUrlEncode).join('/');
  const cosUrl = `https://${COS_HOST}/${encodedPath}`;
  const cdnUrl = `${COS_CDN}/${key.split('/').map(encodeURIComponent).join('/')}`;
  const putHeaders: Record<string, string> = {
    Host: COS_HOST,
    'Content-Type': input.contentType,
    'Content-Length': String(bytes.length),
    'x-cos-security-token': sessionToken,
  };
  putHeaders.Authorization = signCosV5({
    secretId: tmpSecretId,
    secretKey: tmpSecretKey,
    method: 'put',
    key,
    headers: putHeaders,
  });

  let putRes: AdminFetchResponse;
  try {
    putRes = await fetcher(cosUrl, { method: 'PUT', headers: putHeaders, body: bytes, redirect: 'error', signal: combinedSignal });
  } catch {
    return { status: 'unknown', error: new FrameworkError('dependencyUnavailable', 'COS 对象上传网络异常；结果未知，未自动重试', 'service') };
  }
  if (putRes.status !== 200) {
    return { status: 'unknown', error: new FrameworkError('dependencyUnavailable', 'COS 上传返回异常（HTTP ' + putRes.status + '）；结果未知，未自动重试', 'service') };
  }
  const rawEtag = putRes.headers?.get('etag') ?? putRes.headers?.get('ETag') ?? '';
  const etag = rawEtag.replace(/"/g, '').toLowerCase();
  if (etag && etag !== fileMd5) {
    return { status: 'unknown', error: new FrameworkError('protocolViolation', 'COS 返回 ETag 与本地 MD5 不一致；结果未知，未自动重试', 'service') };
  }

  // Non-blocking CDN HEAD check (same semantics as journal-cli)
  try {
    const head = await fetcher(cdnUrl, {
      method: 'HEAD',
      headers: { Referer: ORIGIN + '/console/', 'User-Agent': session.userAgent || 'Mozilla/5.0' },
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    });
    if (head.status && head.status !== 200) {
      return { status: 'unknown', error: new FrameworkError('dependencyUnavailable', '上传后线上地址不可访问（HTTP ' + head.status + '）', 'service') };
    }
  } catch { /* HEAD timeout does not invalidate verified ETag */ }

  let registered = false;
  if (input.registerCosInfo !== false) {
    const reg = await executeAdminRequest(
      provider,
      session,
      { method: 'json', path: '/CosInfo/insertCosInfo', params: { shId: session.shId, url: key, storageSize: bytes.length, fileName }, timeoutMs: 60000 },
      combinedSignal,
      'write'
    );
    if (reg.status !== 'accepted') {
      return { status: 'unknown', error: reg.error ?? new FrameworkError('dependencyUnavailable', 'COS 文件登记未确认成功；结果未知', 'service') };
    }
    registered = true;
  }

  return {
    status: 'accepted',
    output: {
      kind: 'cos',
      url: cdnUrl,
      key,
      fileName,
      bytes: bytes.length,
      sha256: fileSha256,
      ...(etag ? { etag } : {}),
      registered,
      identity: identityOut,
    },
  };
}

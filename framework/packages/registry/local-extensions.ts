import fs from 'node:fs';
import path from 'node:path';
import semver from 'semver';
import { fail } from '../protocol/errors.js';
import { digest } from '../protocol/json.js';
import { contract, validate } from '../protocol/schema.js';
import { ADMIN_EXACT_ENDPOINTS, ADMIN_PATTERN_ENDPOINTS, type AdminHttpMethod } from '../services/admin-endpoint-catalog.js';
import { readJson } from './files.js';
import { inspect } from './index.js';
import { durableWrite, regularPath } from './storage.js';
import type { Inspection } from './types.js';

type ExtensionPin = { id: string; version: string; packageDigest: string; extraEndpointsDigest: string | null };
type TrustedEntry = ExtensionPin & { approvedAt: string };
type ExtraEndpoints = { schemaVersion: 1; endpoints: { method: AdminHttpMethod; path: string; effect: 'read' | 'write' }[] };

const extensionId = /^local\.[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
export const isLocalExtensionId = (id: string) => extensionId.test(id);
const builtInExactPaths = new Set([...ADMIN_EXACT_ENDPOINTS.keys()].map(key => key.slice(key.indexOf(' ') + 1).toLowerCase()));
const builtInPathPatterns = ADMIN_PATTERN_ENDPOINTS.map(entry => new RegExp(entry.regex.source, 'i'));

function readExtraEndpoints(file: string) {
  const input = readJson(regularPath(file));
  validate(contract('extra-endpoints'), input, '扩展端点清单');
  const list = input as ExtraEndpoints;
  const seen = new Set<string>();
  for (const endpoint of list.endpoints) {
    const relative = endpoint.path.toLowerCase();
    const key = `${endpoint.method} ${relative}`;
    if (relative === '/admin' || relative.startsWith('/admin/') || builtInExactPaths.has(relative) ||
        builtInPathPatterns.some(pattern => pattern.test(relative))) {
      fail('dependencyConflict', '扩展端点占用内置协会端点或保留路径。');
    }
    if (seen.has(key)) fail('dependencyConflict', '扩展端点的方法与路径重复。');
    seen.add(key);
  }
  return list;
}

function extensionPin(module: Inspection, endpoints: ExtraEndpoints | null): ExtensionPin {
  if (!isLocalExtensionId(module.manifest.id) || module.manifest.operations.some(operation => (operation.executor ?? 'isolated') !== 'isolated')) {
    fail('manifestInvalid', '本地扩展需使用 local.* 模块 ID，且各操作的 executor 都须为 isolated。');
  }
  return { id: module.manifest.id, version: module.manifest.version,
    packageDigest: module.digest, extraEndpointsDigest: endpoints ? digest(endpoints) : null };
}

function readExtension(directory: string, endpointsFile?: string) {
  const module = inspect(regularPath(directory));
  const endpoints = endpointsFile ? readExtraEndpoints(endpointsFile) : null;
  return { module, pin: extensionPin(module, endpoints), endpoints };
}

function assertExtensionPin(entry: ExtensionPin, pin: ExtensionPin) {
  if (entry.id !== pin.id || entry.version !== pin.version || entry.packageDigest !== pin.packageDigest ||
      entry.extraEndpointsDigest !== pin.extraEndpointsDigest) {
    fail('versionMismatch', '扩展包或端点清单摘要与宿主批准记录不一致。');
  }
}

function matchingTrust(file: string, pin: ExtensionPin): TrustedEntry {
  const input = readJson(regularPath(file));
  validate(contract('trusted-extensions'), input, '宿主信任清单');
  const { extensions } = input as { extensions: TrustedEntry[] };
  const entries = new Map<string, TrustedEntry>();
  for (const entry of extensions) {
    const key = `${entry.id}@${entry.version}`;
    const time = Date.parse(entry.approvedAt);
    const approvedAt = entry.approvedAt.length === 20 ? entry.approvedAt.slice(0, -1) + '.000Z' : entry.approvedAt;
    if (entries.has(key) || !semver.valid(entry.version) || !Number.isFinite(time) ||
        new Date(time).toISOString() !== approvedAt) {
      fail('inputInvalid', '宿主信任清单的模块版本或批准时间无效，或存在重复登记。');
    }
    entries.set(key, entry);
  }
  const entry = entries.get(`${pin.id}@${pin.version}`);
  if (!entry) fail('identityDenied', '该扩展及版本尚未在指定的宿主信任清单登记。');
  assertExtensionPin(entry, pin);
  return entry;
}

function reviewRecord(trust: TrustedEntry) {
  const body = { schemaVersion: 1 as const, kind: 'local-extension-review' as const, trust };
  return { ...body, reviewDigest: digest(body) };
}

export type LocalExtensionReview = ReturnType<typeof reviewRecord>;

export function inspectLocalExtension(directory: string, endpointsFile?: string) {
  const { module, pin, endpoints } = readExtension(directory, endpointsFile);
  return { status: 'candidate', ...pin, runtime: module.manifest.runtime.kind, requires: module.manifest.requires,
    operations: module.manifest.operations.map(({ id, effect, identityType }) => ({ id, effect, identityType })),
    endpoints: endpoints?.endpoints ?? [] };
}

export function freezeLocalExtension({ directory, endpointsFile, trustFile, out }: {
  directory: string; endpointsFile?: string; trustFile: string; out: string;
}) {
  const source = readExtension(directory, endpointsFile);
  const trust = matchingTrust(trustFile, source.pin);
  const target = regularPath(out);
  const child = path.relative(source.module.root, target);
  if (!child || (!path.isAbsolute(child) && child !== '..' && !child.startsWith('..' + path.sep))) {
    fail('inputInvalid', '评审快照目录必须在模块包外。');
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try { fs.mkdirSync(target, { mode: 0o700 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') fail('dependencyConflict', '评审快照需要全新的输出目录。');
    throw error;
  }
  const copy = path.join(target, 'package');
  fs.cpSync(source.module.root, copy, { recursive: true, force: false, errorOnExist: true });
  const copiedEndpoints = source.endpoints ? path.join(target, 'extra-endpoints.json') : undefined;
  if (copiedEndpoints) durableWrite(copiedEndpoints, source.endpoints);
  const copied = readExtension(copy, copiedEndpoints);
  if (digest(source.pin) !== digest(copied.pin)) fail('versionMismatch', '创建快照期间扩展内容发生变化。');
  if (digest(matchingTrust(trustFile, copied.pin)) !== digest(trust)) fail('versionMismatch', '创建快照期间宿主批准记录发生变化。');
  // Publish the review record last so a partial copy cannot be verified as a snapshot.
  const record = reviewRecord(trust);
  durableWrite(path.join(target, 'review.json'), record);
  return { status: 'frozen', directory: target, ...record };
}

export function readReviewedLocalExtension(directory: string, authority: { trustFile: string } | { frozenReview: LocalExtensionReview },
  inspectedPackage?: Inspection) {
  const snapshot = regularPath(directory);
  const record = readJson(regularPath(path.join(snapshot, 'review.json')));
  const packageRoot = regularPath(path.join(snapshot, 'package'));
  const module = inspectedPackage ?? inspect(packageRoot);
  if (path.relative(packageRoot, module.root)) fail('versionMismatch', '评审模块包不属于原快照目录。');
  const endpointsFile = regularPath(path.join(snapshot, 'extra-endpoints.json'));
  const endpoints = fs.existsSync(endpointsFile) ? readExtraEndpoints(endpointsFile) : null;
  const pin = extensionPin(module, endpoints);
  const trust = 'trustFile' in authority ? matchingTrust(authority.trustFile, pin) : authority.frozenReview.trust;
  assertExtensionPin(trust, pin);
  const review = reviewRecord(trust);
  const expectedDigest = digest(review);
  if (digest(record) !== expectedDigest || ('frozenReview' in authority && digest(authority.frozenReview) !== expectedDigest)) {
    fail('versionMismatch', '评审快照与批准记录或原任务计划不一致。');
  }
  return { review, endpoints };
}

export function verifyLocalExtension(directory: string, trustFile: string) {
  const { review } = readReviewedLocalExtension(directory, { trustFile });
  return { status: 'verified', ...review };
}

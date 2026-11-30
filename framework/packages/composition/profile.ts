import path from 'node:path';
import semver from 'semver';
import { fail } from '../protocol/errors.js';
import { canonicalJson, digest, freezeJson, type Json } from '../protocol/json.js';
import { packagePath, readJson } from '../registry/files.js';
import { assertPinned, HOST_API, validateConfig } from '../registry/index.js';
import { contract, validate } from '../protocol/schema.js';
import type { Discovery, Inspection, Operation, Provision } from '../registry/types.js';
import { checkProvider, serviceContracts, type PlatformProvider, type ServiceBinding } from '../services/contracts.js';

export interface OperationPolicy {
  allowEffects?: Operation['effect'][];
  allowOperations?: string[];
  denyOperations?: string[];
}
interface Selection extends OperationPolicy { id: string; version: string; digest?: string; enabled?: boolean; config: Record<string, Json> }
export interface Profile { schemaVersion: 1; id: string; bundles?: string[]; modules: Selection[]; bindings: Record<string, string>; platformProviders?: PlatformProvider[] }
export interface Binding { module: string; version: string; digest: string; operation: string; serviceVersion: string; source: string }
const validator = contract('profile');

function extractPolicy(selection: Selection, module: Inspection): OperationPolicy | undefined {
  const opIds = new Set(module.manifest.operations.map(o => o.id));
  const policy: OperationPolicy = {};
  if (selection.allowEffects !== undefined) policy.allowEffects = [...selection.allowEffects];
  if (selection.allowOperations !== undefined) {
    for (const id of selection.allowOperations) if (!opIds.has(id)) fail('inputInvalid', 'Profile allowOperations 引用不存在的操作：' + selection.id + '.' + id);
    policy.allowOperations = [...selection.allowOperations];
  }
  if (selection.denyOperations !== undefined) {
    for (const id of selection.denyOperations) if (!opIds.has(id)) fail('inputInvalid', 'Profile denyOperations 引用不存在的操作：' + selection.id + '.' + id);
    policy.denyOperations = [...selection.denyOperations];
  }
  return Object.keys(policy).length ? policy : undefined;
}

export function assertOperationAllowed(policy: OperationPolicy | undefined, operation: Pick<Operation, 'id' | 'effect'>): void {
  if (!policy) return;
  if (policy.allowEffects && !policy.allowEffects.includes(operation.effect)) {
    fail('identityDenied', 'Profile 策略禁止执行该类效果操作：' + operation.id + '（' + operation.effect + '）');
  }
  if (policy.allowOperations && !policy.allowOperations.includes(operation.id)) {
    fail('identityDenied', 'Profile allowOperations 未授权该操作：' + operation.id);
  }
  if (policy.denyOperations && policy.denyOperations.includes(operation.id)) {
    fail('identityDenied', 'Profile denyOperations 已禁用该操作：' + operation.id);
  }
}

export function readProfile(file: string): { profile: Profile; bundles: { source: string; profile: Profile }[] } {
  const profile = readJson(file) as unknown as Profile;
  validate(validator, profile, 'Profile');
  const bundles = (profile.bundles ?? []).map(name => {
    const bundle = readJson(packagePath(path.dirname(file), name)) as unknown as Profile;
    validate(validator, bundle, 'Bundle');
    if (bundle.bundles?.length) fail('inputInvalid', 'F1 Bundle 不支持嵌套引用');
    return { source: 'bundle:' + name, profile: bundle };
  });
  return { profile, bundles };
}

// The store resolves a selection against its sealed catalog. Directory discovery passes
// a snapshot of candidates instead and rechecks their bytes before using them.
export function compileProfile(profile: Profile, discovered: Discovery[] | ((id: string, version: string) => Inspection | undefined),
  bundles: { source: string; profile: Profile }[] = [], override?: Profile) {
  validate(validator, profile, 'Profile');
  if ((profile.bundles?.length ?? 0) !== bundles.length) fail('inputInvalid', 'Profile 的 Bundle 尚未完整解析');
  const selections = new Map<string, { selection: Selection; source: string }>();
  const requested = new Map<string, { module: string; source: string }>();
  const platformProviders = new Map<string, { provider: PlatformProvider; source: string }>();
  const layers = [...bundles, { source: 'profile:' + profile.id, profile }, ...(override ? [{ source: 'override:' + override.id, profile: override }] : [])];
  for (const layer of layers) {
    validate(validator, layer.profile, '配置层');
    if (layer.source.startsWith('override:') && layer.profile.bundles?.length) fail('inputInvalid', '任务覆盖不能增加 Bundle');
    const ids = new Set<string>();
    for (const selection of layer.profile.modules) {
      if (ids.has(selection.id)) fail('dependencyConflict', '配置层内模块 ID 重复：' + selection.id);
      ids.add(selection.id);
      if (!semver.valid(selection.version)) fail('inputInvalid', 'Profile 必须指定精确模块版本');
      selections.set(selection.id, { selection: structuredClone(selection), source: layer.source });
    }
    for (const [key, module] of Object.entries(layer.profile.bindings)) requested.set(key, { module, source: layer.source });
    const providerIds = new Set<string>();
    for (const value of layer.profile.platformProviders ?? []) {
      const provider = checkProvider(value);
      if (providerIds.has(provider.id)) fail('dependencyConflict', '配置层内平台服务 ID 重复');
      providerIds.add(provider.id); platformProviders.set(provider.id, { provider, source: layer.source });
    }
  }
  const selected = [...selections.values()].filter(item => item.selection.enabled !== false).sort((a, b) => a.selection.id.localeCompare(b.selection.id, 'en'));
  const modules = selected.map(({ selection, source }) => {
    let module;
    if (typeof discovered === 'function') module = discovered(selection.id, selection.version);
    else {
      const candidates = discovered.filter((item): item is Inspection => item.status === 'available' && item.manifest.id === selection.id && item.manifest.version === selection.version);
      if (candidates.length > 1) fail('dependencyConflict', '同一模块版本有多个候选：' + selection.id);
      module = candidates[0];
    }
    if (!module) fail('dependencyUnavailable', '模块不可用：' + selection.id + '@' + selection.version);
    if (selection.digest && module.digest !== selection.digest) fail('versionMismatch', 'Profile 中模块摘要不一致：' + selection.id);
    if (typeof discovered !== 'function') assertPinned(module);
    validateConfig(module, selection.config);
    const operationPolicy = extractPolicy(selection, module);
    return { module, config: selection.config, source, ...(operationPolicy ? { operationPolicy } : {}) };
  });
  const providers = new Map<string, { module: Inspection; provision: Provision }[]>();
  if (modules.some(({ module }) => platformProviders.has(module.manifest.id))) fail('dependencyConflict', '业务模块与平台服务 ID 冲突');
  for (const { module } of modules) for (const provision of module.manifest.provides) {
    const list = providers.get(provision.interface) ?? [];
    list.push({ module, provision }); providers.set(provision.interface, list);
  }
  const platformServices: Record<string, ServiceBinding> = Object.create(null);
  const activeProviderKinds = new Set([...platformProviders.values()].map(p => p.provider.kind));
  const platformKeys = platformProviders.size
    ? Object.entries(serviceContracts).filter(([, spec]) => activeProviderKinds.has(spec.providerKind)).map(([key]) => key)
    : [];
  for (const key of requested.keys()) if (!providers.has(key) && !platformKeys.includes(key)) fail('dependencyUnavailable', '指定接口没有提供者：' + key);
  const services: Record<string, Binding> = Object.create(null);
  for (const key of [...new Set([...providers.keys(), ...platformKeys])].sort()) {
    const candidates = providers.get(key) ?? [];
    const explicit = requested.get(key);
    const matching = explicit ? candidates.filter(item => item.module.manifest.id === explicit.module) : candidates;
    const spec = platformKeys.includes(key) ? serviceContracts[key as keyof typeof serviceContracts] : undefined;
    const platformMatching = spec
      ? [...platformProviders.values()].filter(p => p.provider.kind === spec.providerKind && (!explicit || p.provider.id === explicit.module))
      : [];
    if (!matching.length && !platformMatching.length) fail('dependencyUnavailable', '指定提供者不提供接口：' + key);
    if (matching.length + platformMatching.length !== 1) fail('dependencyConflict', '接口存在多个提供者，请显式绑定：' + key);
    if (platformMatching.length && spec) {
      const chosen = platformMatching[0]!;
      platformServices[key] = { provider: chosen.provider, interface: key, operation: spec.operation, effect: spec.effect, serviceVersion: '1.0.0', source: explicit?.source ?? chosen.source };
      continue;
    }
    const { module, provision } = matching[0]!;
    services[key] = { module: module.manifest.id, version: module.manifest.version, digest: module.digest, operation: provision.operation, serviceVersion: provision.version ?? '1.0.0', source: explicit?.source ?? 'unique-provider' };
  }
  const edges: { from: string; to: string; interface: string; scope: string; optional: boolean }[] = [];
  const missingOptional: { module: string; interface: string }[] = [];
  for (const { module } of modules) for (const dependency of module.manifest.requires) {
    const bound = services[dependency.interface] ?? platformServices[dependency.interface];
    if (!bound) {
      if (!dependency.optional) fail('dependencyUnavailable', '缺少必需接口：' + module.manifest.id + ' -> ' + dependency.interface);
      missingOptional.push({ module: module.manifest.id, interface: dependency.interface }); continue;
    }
    if (!semver.satisfies(bound.serviceVersion, dependency.version)) fail('dependencyConflict', '服务版本不兼容：' + module.manifest.id + ' -> ' + dependency.interface);
    edges.push({ from: module.manifest.id, to: 'module' in bound ? bound.module : bound.provider.id, interface: dependency.interface, scope: dependency.scope, optional: dependency.optional });
  }
  const visited = new Set<string>(), visiting = new Set<string>(), order: string[] = [];
  function visit(id: string): void {
    if (visiting.has(id)) fail('dependencyConflict', '必需服务依赖存在循环：' + id);
    if (visited.has(id)) return;
    visiting.add(id);
    for (const edge of edges.filter(edge => edge.from === id && !edge.optional && !platformProviders.has(edge.to))) visit(edge.to);
    visiting.delete(id); visited.add(id); order.push(id);
  }
  modules.forEach(({ module }) => visit(module.manifest.id));
  const body = { schemaVersion: 1, id: profile.id, hostApi: HOST_API,
    modules: modules.map(({ module, config, source, operationPolicy }) => ({ id: module.manifest.id, version: module.manifest.version, digest: module.digest, config, source, ...(operationPolicy ? { operationPolicy } : {}) })),
    services, platformServices, edges, order, missingOptional };
  return freezeJson({ ...body, digest: digest(body) });
}

/** The same deterministic matcher serves static discovery and frozen workflow candidates. */
export function matchExtension<T extends { priority: number; match: Record<string, Json> }>(candidates: T[], properties: Record<string, Json>): T {
  const matches = candidates.filter(item => Object.entries(item.match).every(([key, value]) =>
    Object.hasOwn(properties, key) && canonicalJson(properties[key]) === canonicalJson(value))).sort((a, b) => b.priority - a.priority);
  if (!matches.length) fail('dependencyUnavailable', '没有匹配的扩展');
  if (matches[1]?.priority === matches[0]!.priority) fail('dependencyConflict', '同一优先级存在多个匹配扩展');
  return matches[0]!;
}

export function selectExtension(modules: Inspection[], extension: string, properties: Record<string, Json>) {
  modules.forEach(assertPinned);
  const candidates = modules.flatMap(module => module.manifest.contributes.filter(item => item.extension === extension)
    .map(item => ({ module: module.manifest.id, version: module.manifest.version, digest: module.digest, ...item })));
  return freezeJson(structuredClone(matchExtension(candidates, properties)));
}

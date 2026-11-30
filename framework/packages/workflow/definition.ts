import path from 'node:path';
import { canonicalJson, digest, type Json } from '../protocol/json.js';
import { fail } from '../protocol/errors.js';
import { contract, compileSchema, validate } from '../protocol/schema.js';
import { readJson, packagePath } from '../registry/files.js';
import { effectiveLimits, inspect } from '../registry/index.js';
import { isLocalExtensionId } from '../registry/local-extensions.js';
import { ModuleStore } from '../registry/store.js';
import { assertOperationAllowed, matchExtension, type Profile } from '../composition/profile.js';
import type { RuntimePin } from '../registry/runtime.js';
import type { Manifest } from '../registry/types.js';
import { executionServices, type ExecutionIdentity, type BoundService } from '../services/contracts.js';
import { requireSimulationDriver, type Simulation } from '../runtime/simulation-contract.js';

export type MappingValue = { literal: Json } | { input: string } | { node: string; path: string };
export type Mapping = Record<string, MappingValue>;
export interface WorkflowDefinition {
  schemaVersion: 1; id: string; maxParallel: number; failurePolicy: 'continueIndependent' | 'failFast';
  inputSchema: Record<string, Json>; outputSchema: Record<string, Json>;
  nodes: { id: string; select: { module: string; operation: string } | { interface: string } |
    { extension: string; properties: Mapping; mode: 'required' | 'observe' }; needs: string[]; inputs: Mapping }[];
  outputs: Mapping;
}
export interface WorkflowTarget {
  module: string; version: string; operation: string; packageDigest: string; recordDigest: string;
  inputSchema: Record<string, Json>; outputSchema: Record<string, Json>;
  config: Record<string, Json>; runtime: RuntimePin; limits: Manifest['limits'];
  identity?: ExecutionIdentity; services?: BoundService[];
}
export interface WorkflowNode {
  id: string; needs: string[]; inputs: Mapping; mode: 'required' | 'observe';
  inputSchema: Record<string, Json>; outputSchema: Record<string, Json>;
  target: WorkflowTarget | null;
  simulation?: Simulation;
  extension?: { name: string; properties: Mapping; candidates: { target: WorkflowTarget; priority: number; match: Record<string, Json> }[] };
}
export const nodeTargets = (node: WorkflowNode) => node.target ? [node.target] : node.extension!.candidates.map(c => c.target);
/** Explicit local test authority only. Bind once at prepare, never from worker output or an edited input file. */
export function bindSimulations(nodes: WorkflowNode[], value: Json) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== 'kind,nodes,schemaVersion' ||
      value.schemaVersion !== 1 || value.kind !== 'xhy-workflow-simulation' || !value.nodes || typeof value.nodes !== 'object' || Array.isArray(value.nodes) ||
      !Object.keys(value.nodes).length) fail('inputInvalid', '需要显式工作流合成写入节点配置');
  for (const [id, input] of Object.entries(value.nodes)) {
    const node = nodes.find(n => n.id === id);
    if (!node || !input || typeof input !== 'object' || Array.isArray(input)) fail('inputInvalid', '合成写入绑定含未知节点或无效配置');
    const simulation = requireSimulationDriver('checkSimulation')(structuredClone(input) as unknown as Simulation);
    if (simulation.transport !== 'process') fail('inputInvalid', '工作流合成写入需要独立假服务进程');
    if (nodeTargets(node).some(target => target.identity || target.services?.length)) fail('inputInvalid', '合成写入节点不能混用作用域读取身份或服务');
    node.simulation = simulation;
  }
}
export const MAX_VALUE_BYTES = 64 * 1024;
export function bounded(value: Json) { if (Buffer.byteLength(canonicalJson(value)) > MAX_VALUE_BYTES) fail('resourceExceeded', '工作流单个输入/结果超过 64 KiB'); return value; }
const parts = (pointer: string) => pointer === '' ? [] : pointer.slice(1).split('/').map(s => s.replaceAll('~1', '/').replaceAll('~0', '~'));
export function pointer(value: Json, at: string): Json {
  for (const key of parts(at)) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, key)) fail('inputInvalid', '工作流引用字段不存在或不是对象字段');
    value = value[key]!;
  }
  return structuredClone(value);
}
function staticField(schema: Record<string, Json>, at: string): Record<string, Json> {
  for (const key of parts(at)) {
    const properties = schema.properties as Record<string, Json> | undefined;
    if (schema.type !== 'object' || !Array.isArray(schema.required) || !schema.required.includes(key) || !properties || !Object.hasOwn(properties, key)) fail('inputInvalid', '映射必须引用 schema 保证存在的对象字段');
    schema = properties[key] as Record<string, Json>;
  }
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) fail('inputInvalid', '映射字段需要显式 schema');
  // No general JSON Schema subtyping claim: equivalent direct schemas are the initial, conservative contract.
  const check = (value: Json): void => { if (value && typeof value === 'object') {
    if (!Array.isArray(value) && ['$ref', '$dynamicRef'].some(k => Object.hasOwn(value, k))) fail('inputInvalid', '首批映射不展开 schema 引用；请使用显式字段或转换节点');
    Object.values(value).forEach(check);
  } };
  check(schema); return schema;
}
function structural(schema: Record<string, Json>) {
  const value = structuredClone(schema); for (const key of ['$schema', '$id', 'title', 'description', 'default', 'examples']) delete value[key]; return value;
}
export function checkMapping(mapping: Mapping, target: Record<string, Json>, input: Json, nodes: WorkflowNode[], allowedNodes: Set<string>) {
  if (target.type !== 'object' || target.additionalProperties !== false || !target.properties || !Array.isArray(target.required)) fail('inputInvalid', '首批工作流输入/输出需显式闭合对象 schema');
  if (Object.keys(target).some(key => !['type', 'properties', 'required', 'additionalProperties', '$schema', '$id', 'title', 'description', 'examples', 'default'].includes(key))) fail('inputInvalid', '首批映射目标不支持对象级组合约束；请使用显式转换节点');
  const properties = target.properties as Record<string, Record<string, Json>>;
  if ((target.required as string[]).some(key => !Object.hasOwn(mapping, key)) || Object.keys(mapping).some(key => !Object.hasOwn(properties, key))) fail('inputInvalid', '映射缺少必需字段或包含未知字段');
  for (const [key, value] of Object.entries(mapping)) {
    const expected = staticField(properties[key]!, '');
    if ('literal' in value) validate(compileSchema(expected), value.literal, '映射常量');
    else if ('input' in value) validate(compileSchema(expected), pointer(input, value.input), '任务输入映射');
    else {
      const source = nodes.find(n => n.id === value.node);
      if (!source || !allowedNodes.has(value.node)) fail('dependencyConflict', '节点映射必须引用显式上游依赖');
      const actual = staticField(source.outputSchema, value.path);
      if (digest(structural(actual)) !== digest(structural(expected))) fail('dependencyConflict', '上游输出与目标字段 schema 不等价；需要显式转换节点');
    }
  }
}
export function mapValues(mapping: Mapping, input: Json, output: (nodeId: string) => Json): Record<string, Json> {
  const result: Record<string, Json> = Object.create(null);
  for (const [key, value] of Object.entries(mapping)) result[key] = 'literal' in value ? structuredClone(value.literal) : 'input' in value ? pointer(input, value.input) : pointer(output(value.node), value.path);
  bounded(result); return result;
}
function checkProperties(mapping: Mapping, input: Json, nodes: WorkflowNode[], allowed: Set<string>) {
  for (const value of Object.values(mapping)) {
    if ('literal' in value) bounded(value.literal);
    else if ('input' in value) bounded(pointer(input, value.input));
    else {
      const source = nodes.find(n => n.id === value.node);
      if (!source || !allowed.has(value.node)) fail('dependencyConflict', '扩展选择属性必须引用显式上游依赖');
      staticField(source.outputSchema, value.path);
    }
  }
}
export function compileWorkflow(store: ModuleStore, profile: { profile: Profile; bundles: { source: string; profile: Profile }[] }, definition: WorkflowDefinition, input: Json, identity?: ExecutionIdentity) {
  validate(contract('workflow'), definition, '工作流定义'); bounded(input); validate(compileSchema(definition.inputSchema), input, '工作流输入'); compileSchema(definition.outputSchema);
  const composition = store.explain(profile.profile, profile.bundles), installations = store.list();
  const inspections = new Map<string, ReturnType<typeof inspect>>();
  const inspectModule = (id: string, recordDigest: string) => {
    if (!inspections.has(id)) inspections.set(id, inspect(path.join(store.root, 'packages', recordDigest, 'package')));
    return inspections.get(id)!;
  };
  const target = (moduleId: string, operationId: string): WorkflowTarget => {
    if (isLocalExtensionId(moduleId)) fail('identityDenied', 'local.* 扩展须通过绑定评审快照的单任务提交。');
    const compiled = composition.modules.find(m => m.id === moduleId), installation = installations.find(m => m.id === moduleId && m.version === compiled?.version && m.status === 'available');
    if (!compiled || !installation || !('runtime' in installation)) fail('dependencyUnavailable', '工作流模块未固定在 Profile 中');
    const checked = inspectModule(moduleId, installation.recordDigest);
    const operation = checked.manifest.operations.find(o => o.id === operationId);
    if (!operation) fail('dependencyUnavailable', '工作流选择了不存在的操作');
    assertOperationAllowed(compiled.operationPolicy, operation);
    const nodeIdentity = operation.identityType === 'synthetic' ? identity : undefined;
    const services = executionServices(checked.manifest, operation, composition.platformServices ?? {}, nodeIdentity, composition.services);
    return { module: moduleId, version: compiled.version, operation: operation.id, packageDigest: compiled.digest, recordDigest: installation.recordDigest,
      config: compiled.config, runtime: installation.runtime, limits: effectiveLimits(checked.manifest, operation), ...(nodeIdentity ? { identity: nodeIdentity, services } : {}),
      inputSchema: readJson(packagePath(checked.root, operation.inputSchema)) as Record<string, Json>, outputSchema: readJson(packagePath(checked.root, operation.outputSchema)) as Record<string, Json> };
  };
  const nodes: WorkflowNode[] = definition.nodes.map(node => {
    if ('extension' in node.select) {
      const selector = node.select;
      const candidates = composition.modules.flatMap(m => {
        const installation = installations.find(i => i.id === m.id && i.version === m.version && i.status === 'available');
        if (!installation || !('runtime' in installation)) fail('dependencyUnavailable', '扩展模块安装缺失');
        return inspectModule(m.id, installation.recordDigest).manifest.contributes.filter(c => c.extension === selector.extension)
          .map(c => ({ target: target(m.id, c.operation), priority: c.priority, match: c.match }));
      }).sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b), 'en'));
      if (!candidates.length) fail('dependencyUnavailable', 'Profile 没有扩展贡献：' + selector.extension);
      if (candidates.length > 32) fail('resourceExceeded', '每个扩展节点最多冻结 32 个候选');
      const first = candidates[0]!.target;
      for (const c of candidates) {
        if (digest(structural(c.target.inputSchema)) !== digest(structural(first.inputSchema)) || digest(structural(c.target.outputSchema)) !== digest(structural(first.outputSchema))) fail('dependencyConflict', '扩展候选输入/输出 schema 必须等价');
        if (digest(c.target.identity ?? null) !== digest(first.identity ?? null)) fail('dependencyConflict', '扩展候选必须使用同一冻结身份');
      }
      // Input-only selection can be diagnosed before pinning or creating a run directory.
      if (Object.values(selector.properties).every(v => !('node' in v))) matchExtension(candidates, mapValues(selector.properties, input, () => null));
      return { id: node.id, needs: node.needs, inputs: node.inputs, mode: selector.mode, target: null,
        inputSchema: first.inputSchema, outputSchema: first.outputSchema,
        extension: { name: selector.extension, properties: selector.properties, candidates } };
    }
    const selected = 'module' in node.select ? node.select : composition.services[node.select.interface];
    if (!selected) fail('dependencyUnavailable', '工作流接口没有明确提供者');
    const bound = target(selected.module, selected.operation);
    return { id: node.id, needs: node.needs, inputs: node.inputs, mode: 'required', target: bound, inputSchema: bound.inputSchema, outputSchema: bound.outputSchema };
  });
  if (new Set(nodes.map(n => n.id)).size !== nodes.length) fail('dependencyConflict', '工作流节点 ID 重复');
  const visited = new Map<string, Set<string>>(), visiting = new Set<string>(), order: string[] = [];
  const visit = (id: string): Set<string> => {
    const node = nodes.find(n => n.id === id); if (!node) fail('dependencyUnavailable', '工作流依赖节点不存在');
    if (visiting.has(id)) fail('dependencyConflict', '工作流依赖有环');
    if (visited.has(id)) return visited.get(id)!;
    visiting.add(id); const ancestors = new Set<string>();
    for (const parent of node.needs) { ancestors.add(parent); for (const ancestor of visit(parent)) ancestors.add(ancestor); }
    visiting.delete(id); visited.set(id, ancestors); order.push(id); return ancestors;
  };
  for (const node of nodes) visit(node.id);
  for (const node of nodes) {
    const ancestors = visited.get(node.id)!;
    if (node.mode === 'required' && nodes.some(n => ancestors.has(n.id) && n.mode === 'observe')) fail('dependencyConflict', '观察扩展不能参与权威节点的执行决定');
    checkMapping(node.inputs, node.inputSchema, input, nodes, ancestors);
    if (node.extension) checkProperties(node.extension.properties, input, nodes, ancestors);
  }
  checkMapping(definition.outputs, definition.outputSchema, input, nodes, new Set(nodes.filter(n => n.mode === 'required').map(n => n.id)));
  return { composition, nodes, order };
}

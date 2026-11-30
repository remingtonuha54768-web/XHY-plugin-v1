// Discovery uses static observations and catalog evidence. It never dispatches a request.
import fs from 'node:fs';
import path from 'node:path';

export const consoleSnapshot = 'skills/interface-maintenance/references/console-admin-api.json';
const caches = new Map();
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const signature = ({ service, method, encoding, path }) =>
  JSON.stringify([service, method, encoding, path?.replace(/\{[^}]+\}/g, '{param}')]);

function installedOperations(root) {
  const operations = new Map();
  const plugins = path.join(root, 'plugins');
  for (const entry of fs.readdirSync(plugins, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(plugins, entry.name, 'module', 'module.json');
    if (!fs.existsSync(file)) continue;
    const module = readJson(file);
    for (const binding of module.provides) {
      if (!module.operations.some(op => op.id === binding.operation)) continue;
      const capability = binding.interface.replace(/\/v\d+$/, '');
      operations.set(capability, module.id + '.' + binding.operation);
    }
  }
  return operations;
}

export function loadConsoleApiCatalog(repoRoot) {
  const sourceFile = path.join(repoRoot, consoleSnapshot);
  if (!fs.existsSync(sourceFile)) {
    throw Object.assign(new Error('缺少控制台接口快照'), { code: 'XHY_API_INDEX_MISSING' });
  }
  const catalogFile = path.join(repoRoot, 'contracts', 'catalog.json');
  const pilotFile = path.join(repoRoot, 'plugins', 'verified-read', 'module', 'schemas', 'query.input.json');
  const stamp = [sourceFile, catalogFile, pilotFile].map(file => {
    if (!fs.existsSync(file)) return 'missing';
    const stat = fs.statSync(file);
    return [stat.mtimeMs, stat.size].join(':');
  }).join('|');
  const cached = caches.get(repoRoot);
  if (cached?.stamp === stamp) return cached.value;

  const source = readJson(sourceFile);
  const catalog = readJson(catalogFile);
  const pilot = new Map((fs.existsSync(pilotFile) ? readJson(pilotFile).properties.args.oneOf : [])
    .map(({ properties }) => [properties.contractId.const, {
      contractId: properties.contractId.const, method: properties.method.const, path: properties.path.const,
    }]));
  const operations = installedOperations(repoRoot);
  const operationRefs = new Map();
  for (const capability of catalog.capabilities) {
    if (capability.lifecycle !== 'ready') continue;
    const op = operations.get(capability.capabilityId);
    if (!op) continue;
    for (const id of capability.contractIds) {
      if (!operationRefs.has(id)) operationRefs.set(id, new Set());
      operationRefs.get(id).add(op);
    }
  }
  const evidence = Map.groupBy(catalog.evidence.filter(record =>
    record.outcome === 'passed' && ['online-read', 'online-write'].includes(record.kind)), record => record.contractId);
  const keys = new Map();
  for (const relative of catalog.contractFiles) {
    if (!/^endpoints\/[a-z0-9.-]+\.json$/.test(relative)) continue;
    const contract = readJson(path.join(repoRoot, 'contracts', relative));
    const proof = (evidence.get(contract.contractId) ?? []).filter(record =>
      record.kind === (contract.effect === 'read' ? 'online-read' : 'online-write'));
    const key = signature(contract);
    if (!keys.has(key)) keys.set(key, []);
    keys.get(key).push({
      contractId: contract.contractId,
      effect: contract.effect,
      verifiedEffect: proof.length ? contract.effect : null,
      evidenceRefs: proof.map(record => record.evidenceId),
      domainOpRefs: [...(operationRefs.get(contract.contractId) ?? [])].sort(),
    });
  }

  const items = source.operations.map(({ effect, ...observed }) => {
    const contractMatches = keys.get(signature(observed)) ?? [];
    const verified = contractMatches.filter(item => item.verifiedEffect);
    const modes = new Set(verified.map(item => item.verifiedEffect));
    const verifiedEffect = modes.size === 1 ? verified[0].verifiedEffect : null;
    const pilotContract = verifiedEffect === 'read' && verified.map(item => pilot.get(item.contractId))
      .find(item => item?.path === observed.path && item?.method === (observed.encoding === 'query' ? 'get' : observed.encoding));
    return {
      ...observed, evidence: 'static-source', staticEffect: effect ?? 'unknown',
      contractStatus: verifiedEffect ? 'verified-' + verifiedEffect : 'static-candidate-only',
      verifiedEffect,
      contractId: verified.length === 1 ? verified[0].contractId : contractMatches.length === 1 ? contractMatches[0].contractId : null,
      domainOpRefs: [...new Set(contractMatches.flatMap(item => item.domainOpRefs))].sort(),
      ...(pilotContract ? { verifiedReadPilot: pilotContract } : {}),
      contractMatches,
    };
  });
  const value = { frontendVersion: source.frontend.version, observedAt: source.observedAt, items };
  caches.set(repoRoot, { stamp, value });
  return value;
}

export function searchConsoleApiCatalog(query, repoRoot) {
  const { items, ...metadata } = loadConsoleApiCatalog(repoRoot);
  const keyword = String(query.keyword ?? '').trim().toLowerCase();
  const terms = keyword.split(/\s+/).filter(Boolean);
  const matches = items.filter(item => {
    for (const field of ['service', 'encoding', 'pathKind', 'contractStatus']) {
      if (query[field] && query[field] !== item[field]) return false;
    }
    if (query.pathPrefix && !(item.path ?? '').startsWith(query.pathPrefix)) return false;
    const text = [item.path, item.name, item.summary, item.source, ...(item.paramNames ?? [])].join(' ').toLowerCase();
    return terms.every(term => text.includes(term));
  });
  const limit = Math.min(50, Math.max(1, Math.trunc(Number(query.limit) || 20)));
  const offset = Math.max(0, Math.trunc(Number(query.offset) || 0));
  const page = matches.slice(offset, offset + limit);
  return {
    ...metadata, evidence: 'static-source', totalMatched: matches.length, returned: page.length,
    truncated: offset + page.length < matches.length, items: page,
    note: '静态快照提供调用线索。核验证据以契约记录为准，优先使用已封装的域操作。',
  };
}

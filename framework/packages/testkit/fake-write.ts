import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readJson } from '../registry/files.js';
import { durableWrite, regularPath } from '../registry/storage.js';
import { digest, type Json } from '../protocol/json.js';
import { fail } from '../protocol/errors.js';
import { secureDirectory } from '../windows-process/index.js';
import { registerSimulationDriver, type Simulation, type FakeRequest } from '../runtime/simulation-contract.js';
export type { Simulation, FakeRequest };
export function initializeSimulation(directory: string) {
  const root = regularPath(directory); fs.mkdirSync(path.dirname(root), { recursive: true }); fs.mkdirSync(root);
  secureDirectory(root);
  fs.mkdirSync(path.join(root, 'calls'));
  const header = { schemaVersion: 1, kind: 'xhy-synthetic-write-service', serviceId: randomUUID() };
  durableWrite(path.join(root, 'service.json'), header); return { ...header, directory: root };
}
export function checkSimulation(value: Simulation) {
  const root = regularPath(value.directory), header = readJson(regularPath(path.join(root, 'service.json'))) as Record<string, Json>;
  if (value.kind !== 'fake-write' || header.kind !== 'xhy-synthetic-write-service' || header.schemaVersion !== 1 || header.serviceId !== value.serviceId ||
    !/^[a-zA-Z0-9._-]{1,128}$/.test(value.scope) || !['normal', 'drop-response', 'reject', 'verification-fails'].includes(value.behavior) ||
    !Number.isSafeInteger(value.delayMs) || value.delayMs < 0 || value.delayMs > 2000 ||
    (value.transport !== undefined && !['inline', 'process'].includes(value.transport)) ||
    (value.processFault !== undefined && (value.transport !== 'process' || !['exit-before-write', 'exit-after-write', 'hold-after-write'].includes(value.processFault))) ||
    (value.pauseAt !== undefined && !['after-pending', 'after-prepared', 'after-authorized', 'after-consumed', 'after-send', 'after-receipt', 'before-close', 'after-retirement-prepared', 'after-retirement-commit'].includes(value.pauseAt))) {
    fail('inputInvalid', '只支持已初始化的本地假服务及明确测试配置');
  }
  if (Object.keys(value).some(k => !['kind', 'directory', 'serviceId', 'scope', 'behavior', 'delayMs', 'pauseAt', 'transport', 'processFault'].includes(k))) fail('inputInvalid', '假服务配置含未知字段');
  return { ...value, directory: root };
}
registerSimulationDriver({ checkSimulation });
export function sendFakeWrite(simulation: Simulation, request: FakeRequest) {
  checkSimulation(simulation);
  // Deliberately no service deduplication: a repeated send would create another call record and fail tests.
  const body = { schemaVersion: 1, serviceId: simulation.serviceId, ...request,
    outcome: simulation.behavior === 'reject' ? 'rejected' : 'accepted',
    verification: simulation.behavior === 'verification-fails' ? 'failed' : 'passed', callId: randomUUID() };
  const result = { ...body, recordDigest: digest(body) };
  durableWrite(path.join(simulation.directory, 'calls', result.callId + '.json'), result);
  return result;
}
export function verifyFakeWrite(simulation: Simulation, request: Omit<FakeRequest, 'input'>) {
  checkSimulation(simulation);
  const names = fs.readdirSync(regularPath(path.join(simulation.directory, 'calls')));
  if (names.length > 10000) fail('dependencyUnavailable', '假服务回查超过测试预算', 'recovery');
  let match: Record<string, Json> | undefined, totalBytes = 0;
  for (const name of names) {
    if (!/^[a-f0-9-]{36}\.json$/.test(name)) fail('journalCorrupt', '假服务含未知记录', 'recovery');
    const file = regularPath(path.join(simulation.directory, 'calls', name)), stat = fs.statSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || (totalBytes += stat.size) > 64 * 1024 * 1024) fail('dependencyUnavailable', '假服务回查类型或累计字节超过预算', 'recovery');
    const record = readJson(file) as Record<string, Json>;
    const { recordDigest, ...body } = record;
    if (recordDigest !== digest(body) || record.serviceId !== simulation.serviceId || record.callId + '.json' !== name ||
      record.requestDigest !== digest(record.input) || !['accepted', 'rejected'].includes(record.outcome as string) ||
      !['passed', 'failed'].includes(record.verification as string)) fail('journalCorrupt', '假服务回查证据损坏', 'recovery');
    if (record.effectKey === request.effectKey) {
      if (match || record.scope !== request.scope || record.requestDigest !== request.requestDigest) fail('effectUnknown', '假服务记录冲突或重复发送', 'recovery');
      match = record;
    }
  }
  if (!match) return { outcome: 'unknown', verification: 'inconclusive', evidence: null };
  return { outcome: match.outcome as string, verification: match.verification as string, evidence: match.recordDigest! };
}
registerSimulationDriver({
  checkSimulation,
  sendSimulation: async (simulation, request) => {
    if (simulation.transport === 'process') fail('dependencyUnavailable', '未加载进程模式仿真驱动（testkit/fake-transport）');
    return sendFakeWrite(simulation, request);
  },
  verifySimulation: async (simulation, request) => {
    if (simulation.transport === 'process') fail('dependencyUnavailable', '未加载进程模式仿真驱动（testkit/fake-transport）');
    return verifyFakeWrite(simulation, request);
  },
});

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { WorkerClient, Cancelled } from '../sdk-node/client.js';
import { ProtocolSession } from '../protocol/session.js';
import { inspect } from '../registry/index.js';
import { packagePath, readJson } from '../registry/files.js';
import { verifyRuntime } from '../registry/runtime.js';
import { fail } from '../protocol/errors.js';
import type { Bootstrap } from './types.js';
import type { Json } from '../protocol/json.js';

const boot = readJson(process.argv[2]!) as unknown as Bootstrap;
const client = new WorkerClient(new ProtocolSession('worker', boot.correlation, boot.pin), process.stdin, process.stdout);
let code = 0;
try {
  verifyRuntime(boot.runtime);
  if (inspect(boot.packageRoot).digest !== boot.pin.packageDigest) fail('versionMismatch', '工作进程包摘要变化', 'handshake');
  const call = await client.start();
  // Module imports happen only after host handshake and input validation.
  const entry = packagePath(boot.packageRoot, boot.entry);
  const module = await import(pathToFileURL(entry).href);
  if (typeof module[call.operation as string] !== 'function') fail('manifestInvalid', '模块入口未导出指定操作', 'initialize');
  const artifacts: Record<string, Json>[] = [];
  const context = Object.freeze({ signal: client.signal, progress: (completed: number, total: number) => client.progress(completed, total),
    services: Object.freeze(call.services ?? []), service: (handle: string, input: Json, effectId?: string) => client.service(handle, input, effectId),
    artifact: async (metadata: { path: string; sha256: string; bytes: number; mediaType: string }) => { const ref = await client.artifact(metadata); artifacts.push(ref); return ref; } });
  const output = await module[call.operation as string](call.input, call.config ?? {}, context);
  if (client.signal.aborted) throw new Cancelled();
  await client.result(output, artifacts);
} catch (error) {
  try { if (error instanceof Cancelled || client.signal.aborted) await client.cancelled(); else { code = 1; await client.error(error); } } catch { code = 1; }
} finally {
  client.close(); process.stdin.pause();
  // Deliberately terminate leftover module timers; guardian owns and reclaims descendants.
  process.exit(code);
}

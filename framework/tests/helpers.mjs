import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const sample = path.join(root, 'examples/modules/echo');
export function temporary(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-f1-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}
export function moduleAt(directory, name, change = () => {}) {
  const target = path.join(directory, name);
  fs.cpSync(sample, target, { recursive: true, errorOnExist: true, force: false });
  mutate(target, change);
  return target;
}
export function mutate(directory, change) {
  const file = path.join(directory, 'module.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  change(manifest);
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
}
export const selection = (id = 'example.echo', config = { prefix: '' }) => ({ id, version: '1.0.0', config });
export const profile = (modules = [selection()], bindings = {}) => ({ schemaVersion: 1, id: 'test', modules, bindings });
export const correlation = { runId: 'run-1', invocationId: 'inv-1', attemptId: 'attempt-1' };
export const pin = { moduleId: 'example.echo', moduleVersion: '1.0.0', packageDigest: 'a'.repeat(64), runtime: { kind: 'node', version: '26.13.0', sha256: 'b'.repeat(64) }, operations: ['echo'] };

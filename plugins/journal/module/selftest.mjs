import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as worker from './worker.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'module.json'), 'utf8'));
for (const op of manifest.operations) {
  assert.equal(typeof worker[op.id], 'function', 'missing exported operation: ' + op.id);
  assert.ok(fs.existsSync(path.join(dir, op.inputSchema)), 'missing inputSchema: ' + op.inputSchema);
  assert.ok(fs.existsSync(path.join(dir, op.outputSchema)), 'missing outputSchema: ' + op.outputSchema);
}
console.log(JSON.stringify({ selftest: 'ok', module: manifest.id, version: manifest.version, operations: manifest.operations.length }));

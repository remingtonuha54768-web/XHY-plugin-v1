import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { inspect, discover, assertPinned, validateOperation } from '../dist/packages/registry/index.js';
import { compileSchema } from '../dist/packages/protocol/schema.js';
import { temporary, moduleAt, mutate, sample } from './helpers.mjs';

test('static inspection fingerprints a complete package and validates string IDs in input and output', () => {
  const module = inspect(sample);
  assert.equal(module.manifest.id, 'example.echo');
  assert.equal(module.digest.length, 64);
  const input = { text: 'hello', sourceId: '9223372036854775807' };
  validateOperation(module, 'echo', 'input', input);
  validateOperation(module, 'echo', 'output', input);
  assert.throws(() => validateOperation(module, 'echo', 'input', { ...input, sourceId: 225 }), { code: 'inputInvalid' });
  assert.throws(() => validateOperation(module, 'echo', 'output', { sourceId: input.sourceId }), { code: 'inputInvalid' });
});

test('discovery never imports a business entry; one malformed package cannot hide healthy packages', t => {
  const root = temporary(t);
  const good = moduleAt(root, 'good');
  fs.writeFileSync(path.join(good, 'src/worker.mjs'), 'throw new Error("business must not be imported");');
  moduleAt(root, 'bad', manifest => { manifest.manifestVersion = 9; });
  const result = discover(root);
  assert.equal(result.find(item => item.root === good).status, 'available');
  assert.equal(result.filter(item => item.status === 'unavailable').length, 1);
});

test('missing entry, invalid schema and incompatible host API each make only that package unavailable', t => {
  const root = temporary(t);
  moduleAt(root, 'missing', manifest => { manifest.runtime.entry = 'absent.mjs'; });
  const invalid = moduleAt(root, 'schema');
  fs.writeFileSync(path.join(invalid, 'schemas/input.json'), '{"type":"invented"}');
  moduleAt(root, 'host', manifest => { manifest.hostApi = '^2.0.0'; });
  assert.equal(discover(root).filter(item => item.status === 'unavailable').length, 3);
});

test('identical module versions are ambiguous even when the package bytes match', t => {
  const root = temporary(t); moduleAt(root, 'a'); moduleAt(root, 'b');
  assert.ok(discover(root).every(item => item.status === 'unavailable' && item.error.code === 'dependencyConflict'));
});

test('package digests are path independent and drift invalidates a previously pinned inspection', t => {
  const root = temporary(t), a = moduleAt(root, 'a'), b = moduleAt(root, 'b');
  const before = inspect(a); assert.equal(before.digest, inspect(b).digest);
  fs.appendFileSync(path.join(a, 'src/worker.mjs'), '\n// changed\n');
  assert.throws(() => assertPinned(before), { code: 'versionMismatch' });
});

test('entry traversal, absolute paths, alternate streams and backslashes are refused', t => {
  const root = temporary(t);
  for (const [i, entry] of ['../outside.mjs', '/tmp/a.mjs', 'C:/a.mjs', 'src\\worker.mjs', 'src/worker.mjs:other', './src/worker.mjs'].entries()) {
    const directory = moduleAt(root, 'case-' + i, manifest => { manifest.runtime.entry = entry; });
    assert.throws(() => inspect(directory), { code: 'manifestInvalid' });
  }
});

test('directory junctions and symlinks cannot introduce package-external files', t => {
  const root = temporary(t), directory = moduleAt(root, 'package');
  const target = path.join(root, 'external'); fs.mkdirSync(target); fs.writeFileSync(path.join(target, 'hidden.mjs'), 'secret');
  fs.symlinkSync(target, path.join(directory, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => inspect(directory), { code: 'manifestInvalid' });
});

test('network schema refs, duplicate operations and retryable external writes are refused', t => {
  const root = temporary(t), directory = moduleAt(root, 'refs');
  fs.writeFileSync(path.join(directory, 'schemas/input.json'), '{"$ref":"https://example.invalid/schema.json"}');
  assert.throws(() => inspect(directory), { code: 'manifestInvalid' });
  const duplicate = moduleAt(root, 'duplicate', manifest => { manifest.operations.push(manifest.operations[0]); });
  assert.throws(() => inspect(duplicate), { code: 'manifestInvalid' });
  const write = moduleAt(root, 'write', manifest => { manifest.operations[0].effect = 'externalWrite'; manifest.operations[0].retryPolicy = 'safe-read'; });
  assert.throws(() => inspect(write), { code: 'manifestInvalid' });
});

test('new versions coexist statically while older inspection remains pinned', t => {
  const root = temporary(t), old = moduleAt(root, 'v1'), record = inspect(old);
  moduleAt(root, 'v2', manifest => { manifest.version = '2.0.0'; });
  assert.equal(discover(root).filter(item => item.status === 'available').length, 2);
  assertPinned(record); assert.equal(record.manifest.version, '1.0.0');
  mutate(old, manifest => { manifest.version = '1.0.1'; });
  assert.throws(() => assertPinned(record), { code: 'versionMismatch' });
});
test('compiled schema cache is content keyed and keeps reused IDs in separate documents', () => {
  const id = 'https://synthetic.invalid/shared-schema';
  const text = { $id: id, $defs: { value: { type: 'string' } }, $ref: '#/$defs/value' };
  const first = compileSchema(text);
  assert.equal(first('sample'), true);
  assert.equal(first(3), false);
  assert.equal(compileSchema({ $ref: text.$ref, $defs: text.$defs, $id: id }), first);
  const different = compileSchema({ ...text, $defs: { value: { type: 'number' } } });
  assert.notEqual(different, first);
  assert.equal(different(3), true);
  assert.equal(different('sample'), false);
  for (let i = 0; i < 2; i++) assert.throws(() => compileSchema({ $ref: 'https://synthetic.invalid/external' }), { code: 'manifestInvalid' });
  assert.equal(compileSchema(text)('sample'), true);
});

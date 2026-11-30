import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { discover } from '../dist/packages/registry/index.js';
import { compileProfile, readProfile, selectExtension } from '../dist/packages/composition/profile.js';
import { temporary, moduleAt, mutate, root, profile, selection } from './helpers.mjs';

const dependency = (key, optional = false, version = '^1.0.0') => ({ interface: key, version, optional, scope: 'task' });

test('bundle, profile and task override replace whole entries and explain origins', () => {
  const { profile: p, bundles } = readProfile(path.join(root, 'profiles/minimal.json'));
  const inventory = discover(path.join(root, 'examples/modules'));
  const result = compileProfile(p, inventory, bundles, { ...profile([selection('example.echo', { prefix: 'task:' })]), id: 'task' });
  assert.equal(result.modules[0].config.prefix, 'task:');
  assert.equal(result.modules[0].source, 'override:task');
  assert.equal(result.services['example.echo/v1'].source, 'bundle:base.bundle.json');
  assert.throws(() => { result.modules[0].config.prefix = 'changed'; }, TypeError);
  assert.equal(compileProfile(p, inventory, bundles).modules[0].config.prefix, 'profile:');
  assert.throws(() => compileProfile(p, inventory, bundles, profile([selection('example.echo', {})])), { code: 'inputInvalid' });
});

test('a unique provider is resolved by contract; changing provider needs no consumer-specific router', t => {
  const directory = temporary(t);
  moduleAt(directory, 'a', m => { m.id = 'example.a'; });
  moduleAt(directory, 'b', m => { m.id = 'example.b'; });
  moduleAt(directory, 'consumer', m => { m.id = 'example.consumer'; m.provides = []; m.requires = [dependency('example.echo/v1')]; });
  const inventory = discover(directory), modules = ['example.a', 'example.b', 'example.consumer'].map(id => selection(id));
  assert.throws(() => compileProfile(profile(modules), inventory), { code: 'dependencyConflict' });
  const a = compileProfile(profile(modules, { 'example.echo/v1': 'example.a' }), inventory);
  const b = compileProfile(profile(modules, { 'example.echo/v1': 'example.b' }), inventory);
  assert.equal(a.services['example.echo/v1'].module, 'example.a');
  assert.equal(b.services['example.echo/v1'].module, 'example.b');
  assert.equal(a.modules.find(m => m.id === 'example.consumer').digest, b.modules.find(m => m.id === 'example.consumer').digest);
  assert.ok(a.order.indexOf('example.a') < a.order.indexOf('example.consumer'));
});

test('required dependencies and incompatible service versions fail; absent optional dependency is explained', t => {
  const directory = temporary(t);
  moduleAt(directory, 'required', m => { m.id = 'example.required'; m.provides = []; m.requires = [dependency('example.absent/v1')]; });
  moduleAt(directory, 'optional', m => { m.id = 'example.optional'; m.provides = []; m.requires = [dependency('example.absent/v1', true)]; });
  moduleAt(directory, 'badversion', m => { m.id = 'example.consumer'; m.provides = []; m.requires = [dependency('example.echo/v1', false, '^2.0.0')]; });
  moduleAt(directory, 'echo');
  const inventory = discover(directory);
  assert.throws(() => compileProfile(profile([selection('example.required')]), inventory), { code: 'dependencyUnavailable' });
  assert.equal(compileProfile(profile([selection('example.optional')]), inventory).missingOptional.length, 1);
  assert.throws(() => compileProfile(profile([selection(), selection('example.consumer')]), inventory), { code: 'dependencyConflict' });
  assert.equal(compileProfile(profile(), inventory).modules.length, 1);
});

test('required service cycles fail separately from package-manager peer dependencies', t => {
  const directory = temporary(t);
  for (const [id, other] of [['a', 'b'], ['b', 'a']]) moduleAt(directory, id, m => {
    m.id = 'example.' + id; m.provides[0].interface = 'example.' + id + '/v1'; m.requires = [dependency('example.' + other + '/v1')];
  });
  assert.throws(() => compileProfile(profile([selection('example.a'), selection('example.b')]), discover(directory)), { code: 'dependencyConflict' });
});

test('unavailable versions, wrong digests and duplicate selections cannot silently fall back', () => {
  const inventory = discover(path.join(root, 'examples/modules'));
  for (const changed of [{ ...selection(), version: '2.0.0' }, { ...selection(), digest: '0'.repeat(64) }]) assert.throws(() => compileProfile(profile([changed]), inventory));
  assert.throws(() => compileProfile(profile([selection(), selection()]), inventory), { code: 'dependencyConflict' });
  assert.throws(() => compileProfile(profile([{ ...selection(), version: 'latest' }]), inventory), { code: 'inputInvalid' });
});

test('a disabled module is absent; changing source files cannot mutate a previously compiled plan', t => {
  const directory = temporary(t), file = moduleAt(directory, 'echo'), inventory = discover(directory);
  const plan = compileProfile(profile(), inventory), before = JSON.stringify(plan);
  assert.equal(compileProfile(profile([{ ...selection(), enabled: false }]), inventory).modules.length, 0);
  fs.appendFileSync(path.join(file, 'src/worker.mjs'), '\n// changed');
  assert.equal(JSON.stringify(plan), before);
  assert.throws(() => compileProfile(profile(), inventory), { code: 'versionMismatch' });
});

test('static extension ties are explicit and higher priority resolves deterministically', t => {
  const directory = temporary(t);
  for (const id of ['a', 'b']) moduleAt(directory, id, m => {
    m.id = 'example.' + id;
    m.contributes = [{ extension: 'extractor/v1', operation: 'echo', priority: 1, match: { host: 'mp.weixin.qq.com' } }];
  });
  const inventory = discover(directory);
  assert.throws(() => selectExtension(inventory, 'extractor/v1', { host: 'mp.weixin.qq.com' }), { code: 'dependencyConflict' });
  mutate(path.join(directory, 'b'), m => { m.contributes[0].priority = 2; });
  const updated = discover(directory);
  assert.equal(selectExtension(updated, 'extractor/v1', { host: 'mp.weixin.qq.com' }).module, 'example.b');
  assert.throws(() => selectExtension(updated, 'extractor/v1', { host: 'none' }), { code: 'dependencyUnavailable' });
});

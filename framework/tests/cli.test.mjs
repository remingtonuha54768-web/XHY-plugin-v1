import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { root, temporary } from './helpers.mjs';
import { checkUpstream } from '../scripts/upstream-lock.mjs';

function run(args, cwd) {
  return spawnSync(process.execPath, [path.join(root, 'dist/apps/cli/main.js'), ...args], {
    cwd, encoding: 'utf8', timeout: 10_000, windowsHide: true, env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' },
  });
}
test('upstream package closure and exact interpreter match the committed pin', () => {
  const report = checkUpstream(); assert.equal(report.status, 'verified'); assert.ok(report.installed > 0);
});
test('built CLI works from another cwd and rejects unimplemented execution commands', t => {
  const cwd = temporary(t);
  const help = run(['help'], cwd); assert.equal(help.status, 0, help.stderr); assert.equal(JSON.parse(help.stdout).stage, 'F4-local-workflow');
  const listing = run(['module', 'list', '--directory', path.join(root, 'examples/modules')], cwd);
  assert.equal(listing.status, 0, listing.stderr); assert.equal(JSON.parse(listing.stdout)[0].manifest.id, 'example.echo');
  const plan = run(['profile', 'explain', '--profile', path.join(root, 'profiles/minimal.json'), '--modules', path.join(root, 'examples/modules')], cwd);
  assert.equal(plan.status, 0, plan.stderr); assert.equal(JSON.parse(plan.stdout).modules[0].config.prefix, 'profile:');
  for (const args of [['invoke'], ['module', 'inspect', '--submit'], ['module', 'inspect', '--directory', 'a', '--directory', 'b']]) {
    const result = run(args, cwd); assert.equal(result.status, 1); assert.equal(JSON.parse(result.stderr).code, 'inputInvalid');
  }
});

test('built CLI completes a registry lifecycle through the actual Loader service', t => {
  const cwd = temporary(t), store = path.join(cwd, 'registry');
  const call = (args, status = 0) => {
    const result = run([...args, '--store', store], cwd);
    assert.equal(result.status, status, result.stderr || result.stdout);
    return JSON.parse(status === 0 ? result.stdout : result.stderr);
  };
  call(['store', 'init']);
  const installed = call(['module', 'install', '--directory', path.join(root, 'examples/modules/echo')]);
  const exact = ['--id', installed.id, '--version', installed.version, '--digest', installed.recordDigest];
  assert.equal(call(['module', 'list'])[0].status, 'available');
  const profile = ['--profile', path.join(root, 'profiles/minimal.json')];
  assert.equal(call(['profile', 'explain', ...profile]).modules[0].config.prefix, 'profile:');
  const reference = call(['profile', 'pin', ...profile, '--owner', 'cli-task', '--kind', 'task']);
  call(['module', 'disable', ...exact]);
  assert.equal(call(['module', 'resolve', ...exact], 1).code, 'dependencyUnavailable');
  const retained = call(['reference', 'show', '--owner', 'cli-task']);
  assert.equal(retained.reference.referenceDigest, reference.referenceDigest);
  assert.equal(retained.installations[0].recordDigest, installed.recordDigest);
  assert.equal(call(['module', 'remove', ...exact], 1).code, 'moduleInUse');
  assert.equal(call(['module', 'remove', ...exact, '--force', 'true'], 1).code, 'inputInvalid');
  call(['reference', 'release', '--owner', 'cli-task', '--digest', reference.referenceDigest]);
  assert.equal(call(['module', 'remove', ...exact]).status, 'removed');
  assert.equal(call(['module', 'list'])[0].status, 'removed');
});

test('CLI pending pins remain protected and ambiguous sources are rejected', t => {
  const cwd = temporary(t), store = path.join(cwd, 'registry');
  const call = (args, status = 0) => {
    const result = run([...args, '--store', store], cwd);
    assert.equal(result.status, status, result.stderr || result.stdout);
    return JSON.parse(status === 0 ? result.stdout : result.stderr);
  };
  call(['store', 'init']);
  call(['module', 'install', '--directory', path.join(root, 'examples/modules/echo')]);
  const reference = call(['profile', 'pin', '--profile', path.join(root, 'profiles/minimal.json'), '--owner', 'pending-cli', '--kind', 'pending']);
  assert.equal(call(['reference', 'release', '--owner', 'pending-cli', '--digest', reference.referenceDigest], 1).code, 'effectUnknown');
  assert.equal(call(['module', 'list', '--directory', path.join(root, 'examples/modules')], 1).code, 'inputInvalid');
  assert.equal(call(['store', 'status']).activeReferences, 1);
});

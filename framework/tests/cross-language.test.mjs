import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { vectors, runSessionVector } from './shared-vectors.mjs';
import { root, temporary } from './helpers.mjs';
import { checkPython } from '../scripts/python-lock.mjs';
import { runProtocolFixture } from '../dist/packages/testkit/protocol-demo.js';

for (const vector of vectors.sessions) test('shared session contract: ' + vector.name, () => { runSessionVector(vector); });

test('isolated Python matches all Node frame/session vectors and its own stream checks from another cwd', t => {
  const python = checkPython(), cwd = temporary(t);
  const result = spawnSync(python.executable, ['-I', '-S', '-B', path.join(root, 'tests/python-contracts.py')], {
    cwd, encoding: 'utf8', timeout: 15_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
    env: { ...process.env, PYTHONPATH: '', PYTHONHOME: '', PYTHONNOUSERSITE: '1' },
  });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.frames, vectors.frames.map(v => v.name));
  assert.deepEqual(report.sessions, vectors.sessions.map(runSessionVector));
  assert.equal(report.sdkChecks, 'passed');
});

for (const language of ['node', 'python']) for (const mode of ['normal', 'cancel', 'unknown', 'error', 'malformed', 'old-attempt']) {
  test(language + ' worker real stdio: ' + mode, { timeout: 20_000 }, async () => {
    const executable = language === 'node' ? process.execPath : checkPython().executable;
    const report = await runProtocolFixture(language, executable, mode);
    assert.equal(report.processIsolation, 'not-implemented');
    if (['malformed', 'old-attempt'].includes(mode)) {
      assert.equal(report.failure.code, 'protocolViolation'); assert.equal(report.serviceCalls, 0);
    } else {
      assert.equal(report.failure, null); assert.equal(report.processExit.code, 0);
      if (mode === 'normal') {
        assert.equal(report.terminal.type, 'result');
        assert.deepEqual(report.terminal.payload.output, { text: 'HELLO 中文', sourceId: '9223372036854775807' });
        assert.equal(report.terminal.payload.artifacts[0].sha256, report.artifactSha256); assert.equal(report.serviceCalls, 1);
      } else if (mode === 'error') {
        assert.equal(report.terminal.type, 'error'); assert.equal(report.terminal.payload.error.code, 'workerCrashed');
        assert.ok(!JSON.stringify(report).includes('secret-token'));
      } else {
        assert.equal(report.terminal.type, mode === 'cancel' ? 'cancelled' : 'error');
        if (mode === 'unknown') assert.equal(report.terminal.payload.error.code, 'effectUnknown');
        assert.equal(report.effects[0].outcome, 'unknown'); assert.equal(report.serviceCalls, 1);
      }
    }
  });
}

test('a malformed Node channel does not prevent an independent Python fixture result', { timeout: 20_000 }, async () => {
  const [bad, good] = await Promise.all([runProtocolFixture('node', process.execPath, 'malformed'), runProtocolFixture('python', checkPython().executable)]);
  assert.equal(bad.failure.code, 'protocolViolation'); assert.equal(good.failure, null);
  assert.equal(good.terminal.type, 'result');
});

test('built protocol CLI verifies identical Node/Python outputs from a foreign cwd', t => {
  const result = spawnSync(process.execPath, [path.join(root, 'dist/apps/cli/main.js'), 'protocol', 'demo', '--python', checkPython().executable], {
    cwd: temporary(t), encoding: 'utf8', timeout: 20_000, maxBuffer: 64 * 1024, windowsHide: true,
    env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '', PYTHONPATH: '', PYTHONHOME: '', PYTHONNOUSERSITE: '1' },
  });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, 'verified'); assert.equal(report.node.artifactSha256, report.python.artifactSha256);
  assert.equal(report.persistence, 'not-implemented');
});

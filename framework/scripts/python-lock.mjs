import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import semver from 'semver';

const root = fileURLToPath(new URL('../', import.meta.url));
const lockFile = path.join(root, 'python.lock.json');
export function probePython(executable = process.env.XHY_PYTHON || 'python') {
  const result = spawnSync(executable, ['-I', '-S', '-B', '-c', 'import sys,struct,json; print(json.dumps({"executable":sys.executable,"version":sys.version.split()[0],"platform":sys.platform,"pointerBits":struct.calcsize("P")*8}))'], {
    encoding: 'utf8', timeout: 5000, maxBuffer: 4096, windowsHide: true,
    env: { ...process.env, PYTHONPATH: '', PYTHONHOME: '', PYTHONNOUSERSITE: '1' },
  });
  if (result.error || result.status !== 0) throw Error('Python isolated stdlib probe failed; set XHY_PYTHON to a trusted executable');
  const { executable: resolved, ...toolchain } = JSON.parse(result.stdout);
  const file = fs.realpathSync(resolved);
  return { executable: file, lock: { schemaVersion: 1, ...toolchain, executableSha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex'), flags: ['-I', '-S', '-B'], dependencies: 'stdlib-only' } };
}
export function checkPython(executable) {
  const actual = probePython(executable), expected = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  if (actual.lock.platform !== expected.platform || actual.lock.pointerBits !== expected.pointerBits ||
      !semver.satisfies(actual.lock.version, expected.versionRange)) {
    throw Error(`Framework checks require CPython ${expected.versionRange} on Windows x64`);
  }
  return { status: 'verified', ...actual };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const action = process.argv[2] || 'check';
    if (!['write', 'check'].includes(action) || process.argv.length > 3) throw Error('Usage: python-lock.mjs write|check');
    if (action === 'write') {
      const { versionRange } = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      const { lock } = checkPython();
      fs.writeFileSync(lockFile, JSON.stringify({ ...lock, versionRange }, null, 2) + '\n');
    }
    const { executable: _localPath, ...result } = checkPython();
    console.log(JSON.stringify(result, null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}

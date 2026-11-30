import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
const root = fileURLToPath(new URL('../', import.meta.url));
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
export function readNativeCache() {
  try {
    const record = JSON.parse(fs.readFileSync(path.join(root, 'dist/native/build.json'), 'utf8'));
    const executable = path.join(root, 'dist/native/xhy-job-host.exe');
    if (sha(executable) !== record.executableSha256) return null;
    return { record, bytes: fs.readFileSync(executable) };
  } catch { return null; }
}
export function buildNative(cache) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Native provider requires Windows x64');
  const compiler = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'native.lock.json'), 'utf8'));
  if (sha(compiler) !== lock.compilerSha256) throw Error('Native compiler differs from the verified toolchain pin');
  const source = path.join(root, 'packages/windows-process/JobHost.cs');
  const target = path.join(root, 'dist/native'); fs.mkdirSync(target, { recursive: true });
  const executable = path.join(target, 'xhy-job-host.exe');
  const scriptSha256 = sha(fileURLToPath(import.meta.url));
  if (cache?.record.compilerSha256 === lock.compilerSha256 && cache.record.sourceSha256 === sha(source) && cache.record.buildScriptSha256 === scriptSha256) {
    fs.writeFileSync(executable, cache.bytes); fs.writeFileSync(path.join(target, 'build.json'), JSON.stringify(cache.record, null, 2) + '\n'); return cache.record;
  }
  const result = spawnSync(compiler, ['/nologo', '/target:exe', '/platform:x64', '/optimize+', '/r:System.Web.Extensions.dll', '/out:' + executable, source],
    { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  if (result.error || result.status !== 0) throw Error('Native build failed: ' + result.stdout + result.stderr);
  const record = { schemaVersion: 1, platform: 'win32', arch: 'x64', compiler: '.NET Framework csc 4.x', compilerSha256: sha(compiler), sourceSha256: sha(source), buildScriptSha256: scriptSha256, executableSha256: sha(executable) };
  fs.writeFileSync(path.join(target, 'build.json'), JSON.stringify(record, null, 2) + '\n');
  return record;
}

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import semver from 'semver';
import type { Manifest } from './types.js';
import { fail } from '../protocol/errors.js';

export interface RuntimePin { kind: 'node' | 'python'; version: string; sha256: string; executable: string }
function sha(file: string) { return createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }

/** Probe an explicitly trusted interpreter, never a business entry point or a package install script. */
export function pinRuntime(runtime: Manifest['runtime'], executable?: string): RuntimePin {
  if (!executable && runtime.kind !== 'node') fail('inputInvalid', 'Python 模块必须显式指定解释器路径');
  let file: string;
  try {
    file = fs.realpathSync(path.resolve(executable ?? process.execPath));
    if (!fs.statSync(file).isFile()) throw Error();
  } catch { fail('dependencyUnavailable', '解释器缺失或不是普通文件'); }
  const before = sha(file);
  const result = spawnSync(file, [...(runtime.kind === 'python' ? ['-I'] : []), '--version'], {
    cwd: path.dirname(file), timeout: 5000, maxBuffer: 4096, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '', PYTHONPATH: '', PYTHONHOME: '', PYTHONNOUSERSITE: '1' },
  });
  const versionText = (result.stdout || result.stderr || '').trim();
  const match = runtime.kind === 'node' ? /^v(\d+\.\d+\.\d+)$/.exec(versionText) : /^Python (\d+\.\d+\.\d+)$/.exec(versionText);
  if (result.error || result.status !== 0 || !match) fail('dependencyUnavailable', '解释器版本探测失败');
  if (runtime.version && !semver.satisfies(match[1]!, runtime.version)) fail('dependencyUnavailable', '解释器版本不符合模块要求');
  if (sha(file) !== before) fail('versionMismatch', '探测期间解释器发生变化');
  return { kind: runtime.kind, version: match[1]!, sha256: before, executable: file };
}

export function verifyRuntime(pin: RuntimePin): void {
  try {
    if (!path.isAbsolute(pin.executable) || !fs.statSync(pin.executable).isFile() || sha(pin.executable) !== pin.sha256) throw Error();
  } catch { fail('versionMismatch', '固定的解释器缺失或内容变化；未自动改用当前版本'); }
}

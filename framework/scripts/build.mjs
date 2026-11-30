import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { checkUpstream } from './upstream-lock.mjs';
import { buildNative, readNativeCache } from './native-build.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
checkUpstream();
const output = path.resolve(root, 'dist');
if (path.relative(root, output) !== 'dist' || (fs.existsSync(output) && fs.lstatSync(output).isSymbolicLink())) throw Error('Invalid build output');
// Only this package's generated output is removed; failed compilation cannot leave stale entry points.
const nativeCache = readNativeCache();
fs.rmSync(output, { recursive: true, force: true });
const typescript = JSON.parse(fs.readFileSync(path.join(root, 'node_modules/typescript/package.json'), 'utf8'));
const compiler = path.join(root, 'node_modules/typescript', typescript.bin.tsc);
const result = spawnSync(process.execPath, [compiler, '-p', path.join(root, 'tsconfig.json')], {
  cwd: root, stdio: 'inherit', windowsHide: true, env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
if (result.status === 0) buildNative(nativeCache);

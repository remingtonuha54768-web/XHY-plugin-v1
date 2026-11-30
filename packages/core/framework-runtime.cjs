'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const sha256 = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const runtimeError = (code, message) => Object.assign(new Error(message), { code });
const frameworkEnvironment = () => ({ ...process.env, NODE_PATH: '', NODE_OPTIONS: '' });
const frameworkEntry = root => path.join(root, 'dist/apps/cli/main.js');
const probedNodes = new Map();

function installedExecutables(name) {
  const filename = process.platform === 'win32' ? `${name}.exe` : name;
  const candidates = new Set();
  for (const item of (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter)) {
    const directory = item.trim().replace(/^"(.*)"$/, '$1');
    const windowsAppAliases = process.platform === 'win32' && /[\\/]Microsoft[\\/]WindowsApps[\\/]?$/i.test(directory);
    // Python Store placeholders can open the Store. An installed py alias can enumerate runtimes safely.
    if (!path.isAbsolute(directory) || (windowsAppAliases && name !== 'py')) continue;
    const file = path.join(directory, filename);
    try {
      if (windowsAppAliases) {
        fs.lstatSync(file); // App execution aliases can launch even when their target cannot be stat'ed.
        candidates.add(file);
        continue;
      }
      const candidate = fs.realpathSync.native(file);
      if (fs.statSync(candidate).isFile()) candidates.add(candidate);
    } catch { /* This PATH directory does not provide the executable. */ }
  }
  return [...candidates];
}

function probeNode(executable) {
  const stat = fs.statSync(executable);
  const identity = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  const previous = probedNodes.get(executable);
  if (previous?.identity === identity) return previous;
  const actual = JSON.parse(execFileSync(executable, ['-p',
    'JSON.stringify({ version: process.versions.node, platform: process.platform, arch: process.arch, electron: process.versions.electron })'], {
    encoding: 'utf8', windowsHide: true, timeout: 5000, maxBuffer: 4096, env: frameworkEnvironment(),
  }));
  const probe = { ...actual, executable, identity, sha256: sha256(executable) };
  if (probedNodes.size >= 8) probedNodes.clear();
  probedNodes.set(executable, probe);
  return probe;
}

function selectFrameworkNode(root) {
  const range = readJson(path.join(root, 'package.json')).engines?.node;
  const { satisfies, validRange } = createRequire(path.join(root, 'package.json'))('semver');
  if (!range || !validRange(range)) throw runtimeError('XHY_FRAMEWORK_NODE_INVALID', '框架缺少有效的 Node 版本范围');
  const candidates = installedExecutables('node');
  if (!process.versions.electron && /^node(?:\.exe)?$/i.test(path.basename(process.execPath))) {
    candidates.push(fs.realpathSync.native(process.execPath));
  }
  for (const executable of new Set(candidates)) {
    try {
      const probe = probeNode(executable);
      if (!probe.electron && probe.platform === 'win32' && probe.arch === 'x64' && satisfies(probe.version, range)) return probe;
    } catch { /* Try the next installed Node. */ }
  }
  throw runtimeError('XHY_FRAMEWORK_NODE_UNAVAILABLE', `找不到可用的系统 Node ${range}（Windows x64）。请将已安装的 node.exe 目录加入 PATH。`);
}

function frameworkIssues(root, pkg) {
  const issues = [];
  const missing = [
    'package.json', 'package-lock.json', 'upstream.lock.json', 'python.lock.json', 'native.lock.json',
    'dist/apps/cli/main.js', 'dist/apps/supervisor/main.js', 'dist/packages/runtime/framework.js',
    'dist/packages/supervisor/bootstrap-node.js', 'packages/supervisor/bootstrap-python.py',
    'packages/sdk-python', 'packages/windows-process/JobHost.cs', 'scripts/native-build.mjs', 'contracts',
  ].filter(file => !fs.existsSync(path.join(root, file)));
  if (missing.length) issues.push({
    code: 'XHY_FRAMEWORK_NOT_BUILT',
    message: '框架交付物缺少：' + missing.join('、') + '。源码安装请先安装依赖并运行 npm --prefix framework run build',
  });

  try {
    const native = readJson(path.join(root, 'dist/native/build.json'));
    const lock = readJson(path.join(root, 'native.lock.json'));
    if (native.executableSha256 !== sha256(path.join(root, 'dist/native/xhy-job-host.exe')) ||
        native.sourceSha256 !== sha256(path.join(root, 'packages/windows-process/JobHost.cs')) ||
        native.buildScriptSha256 !== sha256(path.join(root, 'scripts/native-build.mjs')) ||
        native.compilerSha256 !== lock.compilerSha256) throw Error();
  } catch {
    issues.push({ code: 'XHY_FRAMEWORK_NATIVE_UNAVAILABLE', message: '缺少或无法核验框架 JobHost（dist/native/xhy-job-host.exe、build.json）；请重新构建或安装已验收的分发目录' });
  }

  const requireFromFramework = createRequire(path.join(root, 'package.json'));
  const unresolved = new Set(Object.entries(pkg?.dependencies ?? {}).filter(([name, expected]) => {
    try {
      for (let dir = path.dirname(requireFromFramework.resolve(name)); ; dir = path.dirname(dir)) {
        const manifest = path.join(dir, 'package.json');
        if (fs.existsSync(manifest)) {
          const resolved = readJson(manifest);
          if (resolved.name === name) return resolved.version !== expected;
        }
        if (path.dirname(dir) === dir) return true;
      }
    } catch { return true; }
  }).map(([name, version]) => `${name}@${version}`));
  try {
    const file = path.join(root, 'package-lock.json');
    const upstream = readJson(path.join(root, 'upstream.lock.json'));
    if (sha256(file) !== upstream.packageLockSha256) throw Error();
    for (const [location, dependency] of Object.entries(readJson(file).packages)) {
      if (!location || dependency.dev || dependency.optional) continue;
      try {
        const installed = readJson(path.join(root, location, 'package.json'));
        if (installed.version === dependency.version) continue;
      } catch { /* Report the missing or unreadable locked dependency. */ }
      unresolved.add(`${location.replace(/^node_modules\//, '')}@${dependency.version}`);
    }
  } catch {
    issues.push({ code: 'XHY_FRAMEWORK_DEPENDENCY_LOCK_INVALID', message: '框架 package-lock.json 缺失或与 upstream.lock.json 中的摘要不一致' });
  }
  if (unresolved.size) issues.push({
    code: 'XHY_FRAMEWORK_DEPENDENCIES_UNAVAILABLE',
    message: '框架缺少锁定的运行依赖：' + [...unresolved].join('、') + '。请在框架目录安装锁定依赖',
  });
  return issues;
}

module.exports = { frameworkEntry, frameworkEnvironment, frameworkIssues, installedExecutables, selectFrameworkNode };

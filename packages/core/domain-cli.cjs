'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { frameworkEntry, frameworkEnvironment, selectFrameworkNode } = require('./framework-runtime.cjs');

function readManifest(moduleDirectory) {
  const file = path.join(moduleDirectory, 'module.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function buildHelp({ moduleId, moduleDir, title, cliName }) {
  const manifest = readManifest(moduleDir);
  const opsLines = manifest.operations.map(op => {
    const tag = op.effect === 'externalWrite' ? 'WRITE' : 'READ';
    const grp = op.group ? `[${op.group}] ` : '';
    const sum = op.summary ? ` - ${op.summary}` : '';
    return `  ${op.id} (${tag}) ${grp}${sum}`.trimEnd();
  });
  return `${title || moduleId}（域插件，${manifest.id}@${manifest.version}）
用法：
  node ${cliName} ops [--effect read|write] [--group <分组>]
  node ${cliName} op-schema --operation <操作ID>
  node ${cliName} install --framework <框架目录> --store <模块仓库> [--runtime <Node解释器>]
  node ${cliName} submit --framework <框架目录> --store <仓库> --profile <配置.json> --operation <操作ID> --input <输入.json> --run-dir <新目录> [--submission-id <幂等键>] [--submit]
  node ${cliName} status --framework <框架目录> --run-dir <任务目录>
  node ${cliName} export --framework <框架目录> --run-dir <任务目录> --out <新文件.json>
框架通过 PATH 使用已安装的 Windows x64 Node。
可用操作（共 ${manifest.operations.length} 项）：
${opsLines.join('\n')}`;
}

function frameworkCli(framework) {
  const root = path.resolve(framework);
  const entry = frameworkEntry(root);
  if (!fs.existsSync(entry)) throw Error('框架目录缺少 dist/apps/cli/main.js：' + root);
  return entry;
}

function runFramework(entry, args) {
  const { executable } = selectFrameworkNode(path.resolve(path.dirname(entry), '../../..'));
  const result = spawnSync(executable, [entry, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    env: frameworkEnvironment(),
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    let detail = '';
    try { detail = JSON.parse(result.stderr).message; }
    catch { detail = (result.stderr || result.stdout || '').trim(); }
    const error = Error('框架命令失败（退出码 ' + result.status + '）' + (detail ? '：' + detail : ''));
    error.exitCode = result.status || 1;
    throw error;
  }
  try { return JSON.parse(result.stdout); }
  catch { throw Error('框架命令未返回 JSON'); }
}

function assertSafeOutputPath(file) {
  const out = path.resolve(file);
  const parent = path.dirname(out);
  if (!fs.existsSync(parent)) throw Error('输出目录不存在：' + parent);
  const realParent = fs.realpathSync(parent);
  const resolved = path.join(realParent, path.basename(out));
  for (const target of [out, resolved]) {
    if (target.split(/[\\/]/).some(part => ['.git', '.private'].includes(part.toLowerCase()))) {
      throw Error('输出不能写入凭证或 Git 目录');
    }
  }
  return resolved;
}

function writeNew(file, value) {
  const resolved = assertSafeOutputPath(file);
  const fd = fs.openSync(resolved, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(value, null, 2) + '\n', 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return resolved;
}

function createDomainCli({ moduleDir, moduleId, title, cliName, defaultOperation }) {
  const resolvedModuleDir = path.resolve(moduleDir);
  const manifest = readManifest(resolvedModuleDir);
  const id = moduleId || manifest.id;
  const HELP = buildHelp({
    moduleId: id,
    moduleDir: resolvedModuleDir,
    title: title || id,
    cliName: cliName || path.relative(process.cwd(), path.join(path.dirname(resolvedModuleDir), 'cli.cjs')).replace(/\\/g, '/'),
  });

  const COMMANDS = {
    ops: ['--effect', '--group'],
    'op-schema': ['--operation'],
    install: ['--framework', '--store', '--runtime'],
    submit: ['--framework', '--store', '--profile', '--operation', '--input', '--run-dir', '--identity', '--submission-id', '--submit'],
    status: ['--framework', '--run-dir'],
    export: ['--framework', '--run-dir', '--out'],
  };

  function parse(argv) {
    const command = argv.shift() || 'help';
    if (command === 'help' || command === '--help') {
      if (argv.length) throw Error('help 不接受其他参数');
      return { command: 'help', options: {} };
    }
    if (!COMMANDS[command]) throw Error('未知命令：' + command);
    const options = {};
    while (argv.length) {
      const key = argv.shift();
      if (!COMMANDS[command].includes(key) || Object.hasOwn(options, key)) {
        throw Error('参数无效或重复：' + key);
      }
      if (key === '--submit') { options[key] = true; continue; }
      if (!argv.length || argv[0].startsWith('--')) throw Error('缺少参数值：' + key);
      options[key] = argv.shift();
    }
    if (command === 'op-schema' && !options['--operation']) throw Error('op-schema 需要 --operation');
    if (['install', 'submit', 'status', 'export'].includes(command) && !options['--framework']) {
      throw Error('必须指定 --framework');
    }
    if (command === 'install' && !options['--store']) throw Error('install 需要 --store');
    if (command === 'submit') {
      if (!options['--operation'] && defaultOperation) options['--operation'] = defaultOperation;
      if (['--store', '--profile', '--operation', '--input', '--run-dir'].some(k => !options[k])) {
        throw Error('submit 需要 --store/--profile/--operation/--input/--run-dir');
      }
    }
    if (['status', 'export'].includes(command) && !options['--run-dir']) throw Error(command + ' 需要 --run-dir');
    if (command === 'export' && !options['--out']) throw Error('export 需要 --out');
    return { command, options };
  }

  function main(argv = process.argv.slice(2)) {
    const { command, options } = parse([...argv]);
    if (command === 'help') return { help: HELP };

    if (command === 'ops') {
      const current = readManifest(resolvedModuleDir);
      const ef = options['--effect'];
      const efSet = ef === 'read' ? new Set(['none', 'local', 'externalRead'])
        : ef === 'write' ? new Set(['externalWrite'])
        : ef ? new Set([ef]) : null;
      const ops = current.operations
        .filter(op => (!efSet || efSet.has(op.effect)) && (!options['--group'] || op.group === options['--group']))
        .map(op => ({
          id: op.id,
          effect: op.effect,
          executor: op.executor || 'isolated',
          ...(op.group ? { group: op.group } : {}),
          ...(op.summary ? { summary: op.summary } : {}),
          limits: { ...current.limits, ...(op.limits || {}) },
          resourceScopes: op.resourceScopes,
        }));
      return { module: current.id, version: current.version, totalOperations: current.operations.length, matched: ops.length, operations: ops };
    }

    if (command === 'op-schema') {
      const current = readManifest(resolvedModuleDir);
      const op = current.operations.find(item => item.id === options['--operation']);
      if (!op) throw Error('模块没有该操作：' + options['--operation']);
      return {
        module: current.id,
        version: current.version,
        operation: {
          id: op.id,
          effect: op.effect,
          identityType: op.identityType,
          executor: op.executor || 'isolated',
          retryPolicy: op.retryPolicy,
          resourceScopes: op.resourceScopes,
          ...(op.group ? { group: op.group } : {}),
          ...(op.summary ? { summary: op.summary } : {}),
          limits: { ...current.limits, ...(op.limits || {}) },
        },
        inputSchema: JSON.parse(fs.readFileSync(path.join(resolvedModuleDir, op.inputSchema), 'utf8')),
        outputSchema: JSON.parse(fs.readFileSync(path.join(resolvedModuleDir, op.outputSchema), 'utf8')),
      };
    }

    const entry = frameworkCli(options['--framework']);
    if (command === 'install') {
      const args = ['module', 'install', '--store', path.resolve(options['--store']), '--directory', resolvedModuleDir];
      if (options['--runtime']) args.push('--runtime', path.resolve(options['--runtime']));
      return runFramework(entry, args);
    }
    if (command === 'submit') {
      const current = readManifest(resolvedModuleDir);
      const op = current.operations.find(item => item.id === options['--operation']);
      if (!op) throw Error('模块没有该操作：' + options['--operation']);
      if (op.effect === 'externalWrite' && !options['--submit']) {
        throw Error('写操作须明确指定 --submit 才允许提交执行：' + op.id);
      }
      const args = [
        'task', 'submit',
        '--store', path.resolve(options['--store']),
        '--profile', path.resolve(options['--profile']),
        '--module', id,
        '--operation', options['--operation'],
        '--input', path.resolve(options['--input']),
        '--run-dir', path.resolve(options['--run-dir']),
      ];
      if (options['--identity']) args.push('--identity', path.resolve(options['--identity']));
      if (options['--submission-id']) args.push('--submission-id', options['--submission-id']);
      return runFramework(entry, args);
    }
    const status = runFramework(entry, ['task', 'status', '--run-dir', path.resolve(options['--run-dir'])]);
    if (command === 'status') return status;
    if (status.status !== 'completed' || !status.output) {
      throw Error('任务未完成或缺少已验证输出，不能导出：' + status.status);
    }
    const reportFile = status.output?.data?.reportFile;
    const reportSha256 = status.output?.data?.reportSha256;
    if (typeof reportFile === 'string' && typeof reportSha256 === 'string') {
      const bytes = fs.readFileSync(reportFile);
      const actual = crypto.createHash('sha256').update(bytes).digest('hex');
      if (actual !== reportSha256) throw Error('报告文件摘要不匹配，拒绝导出');
      const resolved = assertSafeOutputPath(options['--out']);
      const fd = fs.openSync(resolved, 'wx', 0o600);
      try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      return { out: resolved, status: status.status, executionBoundary: status.executionBoundary, sha256: actual };
    }
    const out = writeNew(options['--out'], {
      taskId: status.taskId,
      executionBoundary: status.executionBoundary,
      output: status.output,
    });
    return { out, status: status.status, executionBoundary: status.executionBoundary };
  }

  return { main, parse, HELP };
}

module.exports = { createDomainCli, assertSafeOutputPath, writeNew, frameworkCli, runFramework };

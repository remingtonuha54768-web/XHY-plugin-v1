import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

// Exercise the installed package's real CLI from a foreign cwd, before its test rebuild.
const [root, cwd, output, python] = process.argv.slice(2).map((value, i) => i === 3 ? value : path.resolve(value));
const cli = path.join(root, 'dist/apps/cli/main.js'), store = path.join(cwd, 'extension-store'), directory = path.join(cwd, 'extension-flow');
const call = (name, args) => {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd, windowsHide: true, encoding: 'utf8', timeout: 45000,
    env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '', PYTHONPATH: '' } });
  fs.writeFileSync(path.join(output, 'extension-' + name + '.log'), (result.stdout || '') + '\n' + (result.stderr || ''));
  if (result.status !== 0) throw Error('Packaged extension CLI failed: ' + name + '\n' + result.stderr);
  return JSON.parse(result.stdout);
};
try {
  call('store', ['store', 'init', '--store', store]);
  for (const [relative, language] of [['workflow/node', 'node'], ['extensions/node', 'node'], ['extensions/python', 'python']]) {
    call('install-' + relative.replace('/', '-'), ['module', 'install', '--store', store, '--directory', path.join(root, 'examples', relative), ...(language === 'python' ? ['--runtime', python] : [])]);
  }
  call('prepare', ['workflow', 'prepare', '--store', store, '--profile', path.join(root, 'profiles/workflow-extensions.json'),
    '--workflow', path.join(root, 'examples/extensions/chain.json'), '--input', path.join(root, 'examples/extensions/input.json'), '--run-dir', directory]);
  if (fs.readdirSync(path.join(directory, 'nodes')).length) throw Error('Extension prepare unexpectedly launched a worker');
  call('start', ['workflow', 'start', '--run-dir', directory]);
  let state; const until = Date.now() + 40000;
  do { state = call('status', ['workflow', 'status', '--run-dir', directory]); } while (['running', 'prepared'].includes(state.status) && Date.now() < until);
  if (state.status !== 'completed' || state.cleanupStatus !== 'verified' || state.output.text !== 'PYTHON' ||
    state.nodes[1].module !== 'synthetic.extension-python' || state.nodes[2].status !== 'failed' || state.observationErrors.length !== 1 ||
    state.result.outputDigest !== state.outputDigest) throw Error('Packaged extension semantics differ');
  for (const node of state.nodes.filter(n => n.status === 'completed')) for (const artifact of node.artifacts) {
    const bytes = fs.readFileSync(path.join(directory, 'nodes', 'n-' + node.id, 'artifacts', artifact.artifactId));
    if (createHash('sha256').update(bytes).digest('hex') !== artifact.sha256) throw Error('Packaged extension artifact changed');
  }
  const resumed = call('resume', ['workflow', 'resume', '--run-dir', directory]);
  if (resumed.journal.hash !== state.journal.hash) throw Error('Packaged extension repeated a completed selection');
  console.log(JSON.stringify({ status: 'verified', taskId: state.taskId, output: state.output, selectedModule: state.nodes[1].module,
    observationErrors: state.observationErrors, cleanupStatus: state.cleanupStatus, completedResumeUnchanged: true,
    nodes: state.nodes.map(n => ({ id: n.id, taskId: n.taskId, module: n.module, mode: n.mode, status: n.status })) }));
} catch (error) { console.error(error.message); process.exitCode = 1; }

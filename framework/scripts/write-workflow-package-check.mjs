import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Real CLI against the extracted package before its tests rebuild any runtime files.
const [root, cwd, output, python] = process.argv.slice(2).map((value, i) => i === 3 ? value : path.resolve(value));
const cli = path.join(root, 'dist/apps/cli/main.js'), store = path.join(cwd, 'write-flow-store'), directory = path.join(cwd, 'write-flow');
const authority = path.join(cwd, 'write-flow-authority'), simulation = path.join(cwd, 'write-flow-simulation.json');
const call = (name, args) => {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd, windowsHide: true, encoding: 'utf8', timeout: 45000,
    env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '', PYTHONPATH: '' } });
  fs.writeFileSync(path.join(output, 'write-flow-' + name + '.log'), (result.stdout || '') + '\n' + (result.stderr || ''));
  if (result.status !== 0) throw Error('Packaged write workflow failed: ' + name + '\n' + result.stderr);
  return JSON.parse(result.stdout);
};
function done() {
  let state; const until = Date.now() + 35000;
  do { state = call('status', ['workflow', 'status', '--run-dir', directory]); } while (['running', 'prepared'].includes(state.status) && Date.now() < until);
  return state;
}
let serviceStarted = false;
try {
  call('store', ['store', 'init', '--store', store]);
  for (const [relative, language] of [['write-workflow/node', 'node'], ['extensions/python', 'python']]) {
    call('install-' + language, ['module', 'install', '--store', store, '--directory', path.join(root, 'examples', relative), ...(language === 'python' ? ['--runtime', python] : [])]);
  }
  const service = call('service-init', ['simulation', 'init', '--directory', authority]);
  call('service-start', ['simulation', 'start', '--directory', authority]); serviceStarted = true;
  fs.writeFileSync(simulation, JSON.stringify({ schemaVersion: 1, kind: 'xhy-workflow-simulation', nodes: { write: {
    kind: 'fake-write', directory: authority, serviceId: service.serviceId, scope: 'package-workflow', transport: 'process', behavior: 'drop-response', delayMs: 0,
  } } }));
  call('prepare', ['workflow', 'prepare', '--store', store, '--profile', path.join(root, 'profiles/workflow-write.json'),
    '--workflow', path.join(root, 'examples/write-workflow/chain.json'), '--input', path.join(root, 'examples/write-workflow/input.json'), '--simulation', simulation, '--run-dir', directory]);
  if (fs.readdirSync(path.join(authority, 'calls')).length || fs.readdirSync(path.join(directory, 'nodes')).length) throw Error('Prepare performed work');
  fs.writeFileSync(simulation, '{changed-after-prepare}');
  call('start', ['workflow', 'start', '--run-dir', directory]); const before = done();
  if (before.status !== 'needsReview' || before.output !== null || before.nodes[0].effects[0].outcome !== 'unknown' || fs.existsSync(path.join(directory, 'nodes/n-after'))) throw Error('Unknown write did not fence postprocessing');
  fs.writeFileSync(path.join(directory, 'workflow-state.json'), '{ignored-cache}');
  call('resume', ['workflow', 'resume', '--run-dir', directory]); const after = done();
  if (after.status !== 'completed' || after.output.text !== 'HELLO 中文' || after.nodes[1].status !== 'failed' || after.observationErrors.length !== 1 ||
      after.nodes[0].effects[0].verification !== 'passed' || after.result.outputDigest !== after.outputDigest) throw Error('Verified write or observation result mismatch');
  const child = call('child', ['task', 'status', '--run-dir', path.join(directory, 'nodes/n-write')]);
  const calls = fs.readdirSync(path.join(authority, 'calls')).length;
  const completed = call('completed-resume', ['workflow', 'resume', '--run-dir', directory]);
  if (calls !== 1 || child.recovery.sentRequests !== 0 || before.nodes[0].taskId !== after.nodes[0].taskId || completed.journal.hash !== after.journal.hash) throw Error('Recovery repeated execution');
  console.log(JSON.stringify({ status: 'verified', transport: 'independent-named-pipe', before: before.status, after: after.status, calls,
    recoveredTaskId: after.nodes[0].taskId, recoverySentRequests: child.recovery.sentRequests, postprocessing: after.nodes[1].status,
    output: after.output, frozenConfiguration: true, completedResumeUnchanged: true, productionRequests: 0 }));
} catch (error) { console.error(error.message); process.exitCode = 1; }
finally { if (serviceStarted) call('service-stop', ['simulation', 'stop', '--directory', authority]); }

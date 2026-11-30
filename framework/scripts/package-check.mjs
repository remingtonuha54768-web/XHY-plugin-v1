import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { checkUpstream } from './upstream-lock.mjs';
import { checkPython } from './python-lock.mjs';
import { resolveTestFixtures } from './test-fixtures.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const canonical = object => JSON.stringify(Object.fromEntries(Object.entries(object).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)));
function run(command, args, cwd, log, expectedStatus = 0) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 1_200_000, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '', PYTHONPATH: '', PYTHONNOUSERSITE: '1' } });
  if (log) fs.writeFileSync(log, result.stdout + '\n' + result.stderr);
  if (result.error || result.status !== expectedStatus) throw Error('Package check step failed: ' + args.join(' ') + '\n' + (result.stderr || result.error || result.stdout));
  return expectedStatus === 0 ? result.stdout : result.stderr;
}
function files(directory) {
  const result = {};
  function walk(relative) {
    for (const entry of fs.readdirSync(path.join(directory, relative), { withFileTypes: true })) {
      const name = relative ? relative + '/' + entry.name : entry.name;
      if (name === 'bundle.manifest.json') continue;
      if (entry.isSymbolicLink()) throw Error('Bundle cannot contain symlinks');
      if (entry.isDirectory()) walk(name);
      else if (entry.isFile()) result[name] = sha(fs.readFileSync(path.join(directory, name)));
      else throw Error('Bundle contains a non-file');
    }
  }
  walk(''); return result;
}

try {
  const [flag, destination, ...extra] = process.argv.slice(2);
  if (flag !== '--out' || !destination || extra.length) throw Error('Usage: package-check.mjs --out <new evidence directory>');
  const output = path.resolve(destination);
  const relative = path.relative(root, output);
  if (!relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))) throw Error('Evidence directory must be outside the framework package');
  // All generated artifacts live in a fresh directory. Existing user data cannot be replaced.
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.mkdirSync(output);
  const upstream = checkUpstream(), python = checkPython();
  const npmCli = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  run(process.execPath, [npmCli, 'run', 'build'], root, path.join(output, 'build.log'));
  const stage = path.join(output, 'bundle'); fs.mkdirSync(stage);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  for (const name of ['package.json', 'package-lock.json', ...manifest.files]) {
    if (path.isAbsolute(name) || name.split(/[\\/]/).some(part => part === '..') || ['node_modules', 'outputs'].includes(name)) throw Error('Invalid package allowlist');
    fs.cpSync(path.join(root, name), path.join(stage, name), { recursive: true, errorOnExist: true, force: false });
  }
  // The clean package runs the same DPAPI and SSL tests using only bundled fixtures.
  const fixtureDirectory = path.join(stage, 'tests', 'fixtures');
  fs.mkdirSync(fixtureDirectory, { recursive: true });
  for (const [name, source] of Object.entries(resolveTestFixtures(root))) {
    const target = path.join(fixtureDirectory, name);
    if (!fs.existsSync(target)) fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
  }
  const sourceFiles = files(stage), contentHash = sha(canonical(sourceFiles));
  fs.writeFileSync(path.join(stage, 'bundle.manifest.json'), JSON.stringify({ schemaVersion: 1, contentHash, files: sourceFiles }, null, 2) + '\n');
  const archive = path.join(output, 'xhy-framework-' + manifest.version + '.tgz');
  run('tar', ['-czf', archive, '-C', stage, '.'], root);
  const validationRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-framework-package-'));
  const extracted = path.join(validationRoot, 'framework'); fs.mkdirSync(extracted);
  run('tar', ['-xzf', archive, '-C', extracted], validationRoot);
  if (canonical(files(extracted)) !== canonical(sourceFiles)) throw Error('Extracted bundle differs from source manifest');
  // New directory is outside the repository: ancestors cannot supply root node_modules.
  run(process.execPath, [npmCli, 'ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'], extracted, path.join(output, 'install.log'));
  run(process.execPath, ['scripts/upstream-lock.mjs', 'check'], extracted, path.join(output, 'upstream.log'));
  const cli = path.join(extracted, 'dist/apps/cli/main.js');
  const demo = JSON.parse(run(process.execPath, [cli, 'composition-demo'], validationRoot, path.join(output, 'demo.log')));
  if (demo.first !== 'A:hello' || demo.second !== 'B:hello' || !demo.released) throw Error('Packaged Loader demonstration failed');
  run(process.execPath, ['scripts/python-lock.mjs', 'check'], extracted, path.join(output, 'python.log'));
  const protocol = JSON.parse(run(process.execPath, [cli, 'protocol', 'demo', '--python', python.executable], validationRoot, path.join(output, 'protocol-demo.log')));
  if (protocol.status !== 'verified' || protocol.node.artifactSha256 !== protocol.python.artifactSha256) throw Error('Packaged cross-language protocol demonstration failed');
  const store = path.join(validationRoot, 'registry');
  const registryCall = (name, args, status = 0) => JSON.parse(run(process.execPath, [cli, ...args, '--store', store], validationRoot, path.join(output, 'registry-' + name + '.log'), status));
  registryCall('init', ['store', 'init']);
  const installed = registryCall('install', ['module', 'install', '--directory', path.join(extracted, 'examples/modules/echo')]);
  const exact = ['--id', installed.id, '--version', installed.version, '--digest', installed.recordDigest];
  const pinned = registryCall('pin', ['profile', 'pin', '--profile', path.join(extracted, 'profiles/minimal.json'), '--owner', 'package-check', '--kind', 'task']);
  registryCall('disable', ['module', 'disable', ...exact]);
  const retained = registryCall('retained', ['reference', 'show', '--owner', 'package-check']);
  if (retained.reference.referenceDigest !== pinned.referenceDigest || retained.installations[0].recordDigest !== installed.recordDigest) throw Error('Packaged registry changed a pinned version');
  if (registryCall('protected', ['module', 'remove', ...exact], 1).code !== 'moduleInUse') throw Error('Packaged registry lost removal protection');
  registryCall('release', ['reference', 'release', '--owner', 'package-check', '--digest', pinned.referenceDigest]);
  const removed = registryCall('remove', ['module', 'remove', ...exact]);
  if (removed.status !== 'removed' || !removed.quarantine) throw Error('Packaged registry failed to quarantine a released module');
  const executionStore = path.join(validationRoot, 'execution-store');
  run(process.execPath, [cli, 'store', 'init', '--store', executionStore], validationRoot);
  const executions = [];
  const nativeHash = sha(fs.readFileSync(path.join(extracted, 'dist/native/xhy-job-host.exe')));
  for (const language of ['node', 'python']) {
    run(process.execPath, [cli, 'module', 'install', '--store', executionStore, '--directory', path.join(extracted, 'examples/execution', language),
      ...(language === 'python' ? ['--runtime', python.executable] : [])], validationRoot);
    const id = 'synthetic.execution-' + language, profileFile = path.join(validationRoot, language + '-profile.json'), inputFile = path.join(validationRoot, language + '-input.json');
    fs.writeFileSync(profileFile, JSON.stringify({ schemaVersion: 1, id: 'packaged-execution', modules: [{ id, version: '1.0.0', config: {} }], bindings: {} }));
    fs.writeFileSync(inputFile, JSON.stringify({ mode: 'normal', text: 'hello 中文', sourceId: '9223372036854775807' }));
    const taskDir = path.join(validationRoot, language + '-task');
    const accepted = JSON.parse(run(process.execPath, [cli, 'task', 'submit', '--store', executionStore, '--profile', profileFile, '--module', id,
      '--operation', 'run', '--input', inputFile, '--run-dir', taskDir], validationRoot, path.join(output, language + '-task-submit.log')));
    if (accepted.acceptance !== 'accepted') throw Error('Packaged task acceptance unknown');
    let state; const deadline = Date.now() + 20000;
    do { state = JSON.parse(run(process.execPath, [cli, 'task', 'status', '--run-dir', taskDir], validationRoot)); }
    while (state.status === 'running' && Date.now() < deadline);
    fs.writeFileSync(path.join(output, language + '-task-result.json'), JSON.stringify(state, null, 2) + '\n');
    if (state.status !== 'completed' || state.cleanupStatus !== 'verified' || state.output.text !== 'HELLO 中文' ||
      sha(fs.readFileSync(path.join(taskDir, 'artifacts', state.artifacts[0].artifactId))) !== state.artifacts[0].sha256) throw Error('Packaged task did not deliver verified output/artifact');
    executions.push({ language, status: state.status, cleanupStatus: state.cleanupStatus, artifactSha256: state.artifacts[0].sha256 });
  }
  if (executions[0].artifactSha256 !== executions[1].artifactSha256) throw Error('Packaged language outputs differ');
  const fake = JSON.parse(run(process.execPath, [cli, 'simulation', 'init', '--directory', path.join(validationRoot, 'fake-service')], validationRoot));
  const authority = JSON.parse(run(process.execPath, [cli, 'simulation', 'start', '--directory', fake.directory], validationRoot, path.join(output, 'service-start.log')));
  if (authority.status !== 'running') throw Error('Packaged independent authority did not start');
  const simulationFile = path.join(validationRoot, 'fake-config.json'), effectInput = path.join(validationRoot, 'effect-input.json'), effectTask = path.join(validationRoot, 'effect-task');
  fs.writeFileSync(simulationFile, JSON.stringify({ kind: 'fake-write', directory: fake.directory, serviceId: fake.serviceId, scope: 'package-check', behavior: 'normal', delayMs: 0,
    transport: 'process', processFault: 'exit-after-write' }));
  fs.writeFileSync(effectInput, JSON.stringify({ mode: 'ignore-effect-error', text: 'hello 中文', sourceId: '9223372036854775807' }));
  const submitArgs = ['task', 'submit', '--store', executionStore, '--profile', path.join(validationRoot, 'node-profile.json'), '--module', 'synthetic.execution-node',
    '--operation', 'run', '--input', effectInput, '--run-dir', effectTask, '--submission-id', 'package-effect-1', '--simulation', simulationFile];
  const acceptedEffect = JSON.parse(run(process.execPath, [cli, ...submitArgs], validationRoot, path.join(output, 'effect-submit.log')));
  if (acceptedEffect.acceptance !== 'accepted') throw Error('Packaged effect task not accepted');
  let unknown; const effectDeadline = Date.now() + 20000;
  do { unknown = JSON.parse(run(process.execPath, [cli, 'task', 'status', '--run-dir', effectTask], validationRoot)); }
  while (unknown.status === 'running' && Date.now() < effectDeadline);
  if (unknown.status !== 'needsReview' || unknown.effects[0].outcome !== 'unknown') throw Error('Packaged lost response did not preserve uncertainty');
  fs.writeFileSync(path.join(output, 'effect-unknown.json'), JSON.stringify(unknown, null, 2) + '\n');
  const unavailable = JSON.parse(run(process.execPath, [cli, 'task', 'reconcile', '--run-dir', effectTask], validationRoot, path.join(output, 'effect-service-offline.log')));
  if (unavailable.status !== 'needsReview' || unavailable.effects[0].outcome !== 'unknown') throw Error('Unavailable authority incorrectly settled an effect');
  const restarted = JSON.parse(run(process.execPath, [cli, 'simulation', 'start', '--directory', fake.directory], validationRoot, path.join(output, 'service-restart.log')));
  if (restarted.status !== 'running' || restarted.instanceId === authority.instanceId) throw Error('Packaged service restart did not create a new instance');
  fs.writeFileSync(path.join(effectTask, 'state.json'), '{cache-corrupted}');
  const reconciled = JSON.parse(run(process.execPath, [cli, 'task', 'reconcile', '--run-dir', effectTask], validationRoot, path.join(output, 'effect-reconcile.log')));
  const duplicate = JSON.parse(run(process.execPath, [cli, ...submitArgs], validationRoot, path.join(output, 'effect-duplicate.log')));
  const calls = fs.readdirSync(path.join(fake.directory, 'calls')).length;
  if (reconciled.status !== 'completed' || reconciled.effects[0].outcome !== 'accepted' || reconciled.effects[0].verification !== 'passed' ||
    reconciled.recovery.sentRequests !== 0 || calls !== 1 || !duplicate.duplicate || duplicate.taskId !== acceptedEffect.taskId || reconciled.effectReferences.length !== 1) throw Error('Packaged reconciliation, retirement or deduplication failed');
  const taskPin = JSON.parse(run(process.execPath, [cli, 'reference', 'show', '--store', executionStore, '--owner', acceptedEffect.taskId], validationRoot));
  const storeMetadata = JSON.parse(fs.readFileSync(path.join(executionStore, 'catalog.json')));
  const effectPin = storeMetadata.references.find(r => r.ownerId === reconciled.effectReferences[0].ownerId);
  if (!effectPin || effectPin.active || taskPin.reference.kind !== 'task') throw Error('Packaged retirement released the wrong references');
  const stopped = JSON.parse(run(process.execPath, [cli, 'simulation', 'stop', '--directory', fake.directory], validationRoot, path.join(output, 'service-stop.log')));
  if (stopped.status !== 'stopped') throw Error('Packaged service cleanup is unknown');
  const persistence = { status: 'verified', journal: 'F3-hash-chain', cacheRebuilt: true, unknownBefore: unknown.effects[0].outcome,
    outcomeAfter: reconciled.effects[0].outcome, verification: reconciled.effects[0].verification, calls, recoverySentRequests: 0, duplicateTaskId: duplicate.taskId,
    serviceTransport: 'independent-named-pipe', serviceFault: 'exit-after-write', serviceInstances: [authority.instanceId, restarted.instanceId],
    retiredPendingProof: reconciled.effectReferences[0].proofDigest, taskReferenceRetained: true, serviceStopped: true };
  // Exercise the packaged workflow CLI before npm test rebuilds anything, from a foreign cwd.
  const workflowStore = path.join(validationRoot, 'workflow-store'), workflowInput = path.join(validationRoot, 'workflow-input.json');
  const workflowDir = path.join(validationRoot, 'workflow'), cancelledDir = path.join(validationRoot, 'cancelled-workflow');
  const workflowCall = (name, args) => JSON.parse(run(process.execPath, [cli, 'workflow', ...args], validationRoot, path.join(output, 'workflow-' + name + '.log')));
  run(process.execPath, [cli, 'store', 'init', '--store', workflowStore], validationRoot);
  for (const language of ['node', 'python']) run(process.execPath, [cli, 'module', 'install', '--store', workflowStore,
    '--directory', path.join(extracted, 'examples/workflow', language), ...(language === 'python' ? ['--runtime', python.executable] : [])], validationRoot);
  fs.writeFileSync(workflowInput, JSON.stringify({ text: 'hello 中文', sourceId: '9223372036854775807' }));
  const prepareArgs = ['prepare', '--store', workflowStore, '--profile', path.join(extracted, 'profiles/workflow-local.json'),
    '--workflow', path.join(extracted, 'examples/workflow/chain.json'), '--input', workflowInput];
  const preparedWorkflow = workflowCall('prepare', [...prepareArgs, '--run-dir', workflowDir]);
  if (preparedWorkflow.status !== 'prepared' || fs.readdirSync(path.join(workflowDir, 'nodes')).length) throw Error('Workflow prepare unexpectedly started nodes');
  const startedWorkflow = workflowCall('start', ['start', '--run-dir', workflowDir]);
  if (startedWorkflow.acceptance !== 'accepted') throw Error('Packaged workflow not accepted');
  let workflow; const workflowDeadline = Date.now() + 30000;
  do { workflow = workflowCall('status', ['status', '--run-dir', workflowDir]); }
  while (['prepared', 'running'].includes(workflow.status) && Date.now() < workflowDeadline);
  if (workflow.status !== 'completed' || workflow.output.text !== 'HELLO 中文' || workflow.output.sourceId !== '9223372036854775807' ||
    workflow.cleanupStatus !== 'verified' || workflow.nodes.some(n => n.status !== 'completed' || n.cleanupStatus !== 'verified')) throw Error('Packaged workflow did not complete');
  for (const n of workflow.nodes) for (const artifact of n.artifacts) if (sha(fs.readFileSync(path.join(workflowDir, 'nodes', 'n-' + n.id, 'artifacts', artifact.artifactId))) !== artifact.sha256) throw Error('Workflow artifact mismatch');
  const workflowResume = workflowCall('completed-resume', ['resume', '--run-dir', workflowDir]);
  if (workflowResume.journal.hash !== workflow.journal.hash) throw Error('Completed workflow was executed again');
  workflowCall('cancel-prepare', [...prepareArgs, '--run-dir', cancelledDir]);
  workflowCall('cancel', ['cancel', '--run-dir', cancelledDir]);
  workflowCall('cancel-resume', ['resume', '--run-dir', cancelledDir]);
  let cancelled; const cancelDeadline = Date.now() + 15000;
  do { cancelled = workflowCall('cancel-result', ['status', '--run-dir', cancelledDir]); }
  while (['prepared', 'running'].includes(cancelled.status) && Date.now() < cancelDeadline);
  if (cancelled.status !== 'cancelled' || fs.readdirSync(path.join(cancelledDir, 'nodes')).length) throw Error('Prepared cancellation dispatched a node');
  const workflowEvidence = { status: 'verified', taskId: workflow.taskId, output: workflow.output, maxParallel: workflow.maxParallel,
    nodes: workflow.nodes.map(n => ({ id: n.id, taskId: n.taskId, status: n.status, artifactSha256: n.artifacts[0].sha256 })),
    clientExitIndependent: true, completedResumeUnchanged: true, preparedCancelDispatchedNodes: 0 };
  const scopedServices = JSON.parse(run(process.execPath, [path.join(extracted, 'scripts/scoped-package-check.mjs'), extracted, validationRoot, output, python.executable],
    validationRoot, path.join(output, 'scoped-package.log')));
  if (scopedServices.status !== 'verified' || scopedServices.calls !== 4) throw Error('Packaged scoped services failed');
  const extensions = JSON.parse(run(process.execPath, [path.join(extracted, 'scripts/extension-package-check.mjs'), extracted, validationRoot, output, python.executable],
    validationRoot, path.join(output, 'extension-package.log')));
  if (extensions.status !== 'verified' || !extensions.completedResumeUnchanged) throw Error('Packaged dynamic extensions failed');
  const writeWorkflow = JSON.parse(run(process.execPath, [path.join(extracted, 'scripts/write-workflow-package-check.mjs'), extracted, validationRoot, output, python.executable],
    validationRoot, path.join(output, 'write-workflow-package.log')));
  if (writeWorkflow.status !== 'verified' || writeWorkflow.calls !== 1 || !writeWorkflow.completedResumeUnchanged) throw Error('Packaged synthetic write workflow failed');
  run(process.execPath, [npmCli, 'test'], extracted, path.join(output, 'tests.log'));
  if (sha(fs.readFileSync(path.join(extracted, 'dist/native/xhy-job-host.exe'))) !== nativeHash) throw Error('Rebuild replaced the validated packaged native provider');
  const report = { status: 'verified', scope: 'F4-synthetic-write-workflow-and-retained-regression', archive, archiveSha256: sha(fs.readFileSync(archive)), contentHash,
    files: Object.keys(sourceFiles).length, upstream, python: python.lock, validationRoot, install: 'npm ci --offline --ignore-scripts', demo, protocol,
    registry: { installed: installed.recordDigest, reference: pinned.referenceDigest, removalProtection: 'verified', quarantine: removed.quarantine },
    processIsolation: 'Windows-Job-local-operations-tested', persistence, executions, workflow: workflowEvidence, scopedServices, extensions, writeWorkflow,
    nativeBuild: JSON.parse(fs.readFileSync(path.join(extracted, 'dist/native/build.json'), 'utf8')) };
  fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
} catch (error) { console.error(error.message); process.exitCode = 1; }

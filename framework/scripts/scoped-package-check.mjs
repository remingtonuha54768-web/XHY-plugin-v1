import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

// Run the packed CLI before any rebuild, using only files and dependencies inside its closed package.
export function checkScopedPackage(root, cwd, output, python) {
  const cli = path.join(root, 'dist/apps/cli/main.js'), store = path.join(cwd, 'scoped-store'), service = path.join(cwd, 'scoped-authority');
  const call = (name, args) => {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd, windowsHide: true, encoding: 'utf8', timeout: 45000, env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '', PYTHONPATH: '' } });
    fs.writeFileSync(path.join(output, 'scoped-' + name + '.log'), (result.stdout || '') + '\n' + (result.stderr || ''));
    if (result.status !== 0) throw Error('Packaged scoped CLI failed: ' + name + '\n' + result.stderr);
    return JSON.parse(result.stdout);
  };
  const write = (name, value) => { const file = path.join(cwd, name + '.json'); fs.writeFileSync(file, JSON.stringify(value)); return file; };
  call('init', ['simulation', 'init', '--directory', service]);
  const identities = ['9223372036854775807', '9223372036854775806'].map((tenantId, i) => ({ tenantId, subjectId: 'one', allowed: true, data: { greeting: 'value-' + i } }));
  call('identities', ['simulation', 'identities', '--directory', service, '--input', write('scoped-authority-input', { schemaVersion: 1, identities })]);
  call('start', ['simulation', 'start', '--directory', service]);
  try {
    const provider = call('provider', ['simulation', 'provider', '--directory', service, '--id', 'packaged-authority']);
    if ('token' in provider) throw Error('Private service capability escaped');
    call('store', ['store', 'init', '--store', store]);
    for (const language of ['node', 'python']) call('install-' + language, ['module', 'install', '--store', store, '--directory', path.join(root, 'examples/services', language), ...(language === 'python' ? ['--runtime', python] : [])]);
    const profile = write('scoped-profile', { schemaVersion: 1, id: 'packaged-scoped', modules: ['node', 'python'].map(language => ({ id: 'synthetic.reader-' + language, version: '1.0.0', config: {} })),
      bindings: { 'synthetic.reader/v1': 'synthetic.reader-node' }, platformProviders: [provider] });
    const input = write('scoped-input', { key: 'greeting' }), flows = [];
    for (const [i, language] of ['node', 'python'].entries()) {
      const identity = write('scoped-identity-' + i, { kind: 'synthetic', tenantId: identities[i].tenantId, subjectId: 'one' });
      const workflow = write('scoped-workflow-' + i, { schemaVersion: 1, id: 'scoped-package', maxParallel: 1, failurePolicy: 'continueIndependent',
        inputSchema: JSON.parse(fs.readFileSync(path.join(root, 'examples/services/node/input.json'))), outputSchema: JSON.parse(fs.readFileSync(path.join(root, 'examples/services/node/output.json'))),
        nodes: [{ id: 'read', select: { module: 'synthetic.reader-' + language, operation: 'read' }, needs: [], inputs: { key: { input: '/key' } } }],
        outputs: Object.fromEntries(['tenantId', 'subjectId', 'key', 'value'].map(key => [key, { node: 'read', path: '/' + key }])) });
      const directory = path.join(cwd, 'scoped-workflow-' + i);
      const prepared = call('prepare-' + i, ['workflow', 'prepare', '--store', store, '--profile', profile, '--workflow', workflow, '--input', input, '--identity', identity, '--run-dir', directory]);
      if (prepared.status !== 'prepared' || fs.readdirSync(path.join(directory, 'nodes')).length) throw Error('Packaged scoped preparation launched work');
      call('launch-' + i, ['workflow', 'start', '--run-dir', directory]); flows.push({ directory, i, language });
    }
    const results = [];
    for (const flow of flows) {
      let state; const deadline = Date.now() + 30000;
      do { state = call('status-' + flow.i, ['workflow', 'status', '--run-dir', flow.directory]); } while (['running', 'prepared'].includes(state.status) && Date.now() < deadline);
      if (state.status !== 'completed' || state.output.tenantId !== identities[flow.i].tenantId || state.output.value !== 'value-' + flow.i) throw Error('Packaged scoped workflow output differs');
      const artifact = state.nodes[0].artifacts[0];
      if (createHash('sha256').update(fs.readFileSync(path.join(flow.directory, 'nodes/n-read/artifacts', artifact.artifactId))).digest('hex') !== artifact.sha256) throw Error('Packaged scoped artifact differs');
      const unchanged = call('resume-' + flow.i, ['workflow', 'resume', '--run-dir', flow.directory]);
      if (unchanged.journal.hash !== state.journal.hash) throw Error('Packaged scoped resume replayed a completed task');
      results.push({ language: flow.language, taskId: state.taskId, output: state.output, artifactSha256: artifact.sha256 });
    }
    const calls = fs.readdirSync(path.join(service, 'scoped-calls')).length;
    if (calls !== 4) throw Error('Packaged scoped requests were repeated');
    return { status: 'verified', separateIdentities: 2, calls, providerInstance: provider.instanceId, completedResumeUnchanged: true, results };
  } finally { if (call('final-status', ['simulation', 'status', '--directory', service]).status === 'running') call('stop', ['simulation', 'stop', '--directory', service]); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(checkScopedPackage(path.resolve(process.argv[2]), path.resolve(process.argv[3]), path.resolve(process.argv[4]), process.argv[5]))); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

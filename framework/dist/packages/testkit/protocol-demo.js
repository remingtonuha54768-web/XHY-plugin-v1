import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { ProtocolSession, FEATURES } from '../protocol/session.js';
import { NodeChannel } from '../sdk-node/channel.js';
import { digest } from '../protocol/json.js';
import { FrameworkError, fail, publicError } from '../protocol/errors.js';
import { pinRuntime } from '../registry/runtime.js';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
/** Real stdio with fixed synthetic fixtures; NOT an ExecutionProvider or OS isolation guarantee. */
export async function runProtocolFixture(language, executable, mode = 'normal') {
    if (!['node', 'python'].includes(language) || !['normal', 'cancel', 'unknown', 'error', 'malformed', 'old-attempt'].includes(mode))
        fail('inputInvalid', '无效协议演示参数');
    const runtime = pinRuntime({ kind: language, entry: 'fixture' }, executable);
    const worker = path.join(root, 'examples/protocol/worker-' + language + (language === 'node' ? '.mjs' : '.py'));
    const files = ['contracts/message.schema.json', 'package-lock.json', path.relative(root, worker).split(path.sep).join('/')];
    if (language === 'python')
        files.push('packages/sdk-python/xhy_bus.py');
    else
        for (const directory of ['dist/packages/protocol', 'dist/packages/sdk-node']) {
            files.push(...fs.readdirSync(path.join(root, directory)).filter(name => name.endsWith('.js')).map(name => directory + '/' + name));
        }
    const pin = { moduleId: 'synthetic.' + language, moduleVersion: '1.0.0',
        packageDigest: digest(Object.fromEntries(files.map(name => [name, sha(fs.readFileSync(path.join(root, name)))]))),
        runtime: { kind: language, version: runtime.version, sha256: runtime.sha256 }, operations: ['transform'] };
    const correlation = { runId: randomUUID(), invocationId: randomUUID(), attemptId: randomUUID() };
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-protocol-'));
    const session = new ProtocolSession('host', correlation, pin);
    const child = spawn(runtime.executable, [...(language === 'python' ? ['-I', '-S', '-B'] : []), worker, JSON.stringify({ correlation, pin, mode })], {
        cwd: directory, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
        env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '', PYTHONPATH: '', PYTHONHOME: '', PYTHONNOUSERSITE: '1' },
    });
    let terminal = null, failure = null, serviceCalls = 0, stderrBytes = 0, artifactSha256 = null;
    const stop = (error) => { failure ??= publicError(error); channel.close(); if (child.exitCode === null && child.signalCode === null)
        child.kill(); };
    const channel = new NodeChannel(session, child.stdout, child.stdin, message => { void handle(message).catch(stop); }, stop);
    const timer = setTimeout(() => stop(new FrameworkError('deadlineExceeded', '合成协议演示超时', 'runtime')), 10_000);
    child.stderr.on('data', (chunk) => { stderrBytes += chunk.length; if (stderrBytes > 16 * 1024)
        stop(new FrameworkError('resourceExceeded', '合成进程诊断超出预算', 'runtime')); });
    child.on('error', () => stop(new FrameworkError('workerCrashed', '合成进程启动失败', 'runtime')));
    async function handle(message) {
        const p = message.payload;
        if (message.type === 'hello') {
            await channel.send('ready', { features: [...FEATURES] });
            const write = ['cancel', 'unknown'].includes(mode);
            await channel.send('invoke', { operation: 'transform', input: { text: 'hello 中文', sourceId: '9223372036854775807' },
                services: [{ serviceHandle: write ? 'write-1' : 'read-1', interface: 'test.normalize/v1', operation: 'normalize', effect: write ? 'externalWrite' : 'none' }] });
        }
        else if (message.type === 'service.request') {
            serviceCalls++;
            if (mode === 'cancel')
                await channel.send('cancel', { reason: 'synthetic cancellation' });
            else if (mode === 'unknown')
                await channel.send('service.response', { requestId: p.requestId, status: 'error',
                    error: { code: 'effectUnknown', phase: 'service', message: 'Synthetic response loss; no replay' },
                    receipt: { effectId: p.effectId, outcome: 'unknown', verification: 'inconclusive', receiptDigest: 'd'.repeat(64) } });
            else {
                const input = p.input;
                if (typeof input.text !== 'string' || typeof input.sourceId !== 'string')
                    fail('inputInvalid', '演示服务要求字符串输入');
                await channel.send('service.response', { requestId: p.requestId, status: 'ok', output: { text: input.text.toUpperCase(), sourceId: input.sourceId } });
            }
        }
        else if (message.type === 'artifact.propose') {
            // Verify a real fixture file, then issue a synthetic confirmation. No journal/durable ArtifactStore here.
            if (p.path !== 'stage/output.txt')
                fail('artifactInvalid', '演示产物路径不匹配');
            const file = path.join(directory, 'stage/output.txt');
            if (fs.lstatSync(path.dirname(file)).isSymbolicLink() || fs.lstatSync(file).isSymbolicLink() || fs.realpathSync(file) !== file)
                fail('artifactInvalid', '演示产物路径不安全');
            const stat = fs.statSync(file);
            if (!stat.isFile() || stat.size > 64 * 1024)
                fail('artifactInvalid', '演示产物超过预算');
            const bytes = fs.readFileSync(file);
            artifactSha256 = sha(bytes);
            if (bytes.length !== stat.size || bytes.length !== p.bytes || artifactSha256 !== p.sha256)
                fail('artifactInvalid', '演示产物内容不匹配');
            await channel.send('artifact.committed', { requestId: p.requestId, artifact: { artifactId: 'artifact-1', sha256: artifactSha256, bytes: bytes.length, mediaType: p.mediaType } });
        }
        else if (['result', 'cancelled', 'error'].includes(message.type))
            terminal = message;
    }
    try {
        const exit = await new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
        if (!failure && (!terminal || exit.code !== 0))
            failure = publicError(new FrameworkError('workerCrashed', '进程退出但未交付正常终态', 'runtime'));
        return { language, mode, runtime: pin.runtime, terminal: terminal, failure, serviceCalls, artifactSha256,
            effects: session.snapshot.effects, processExit: exit, scope: 'synthetic-protocol-fixture', processIsolation: 'not-implemented' };
    }
    finally {
        clearTimeout(timer);
        channel.close();
        const resolved = path.resolve(directory);
        if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('xhy-protocol-') || fs.lstatSync(resolved).isSymbolicLink())
            fail('artifactInvalid', '拒绝清理不属于演示的目录');
        fs.rmSync(resolved, { recursive: true, force: true });
    }
}
export async function protocolDemo(python) {
    const expected = JSON.parse(fs.readFileSync(path.join(root, 'python.lock.json'), 'utf8'));
    const runtime = pinRuntime({ kind: 'python', entry: 'fixture', version: expected.versionRange }, python);
    const node = await runProtocolFixture('node', process.execPath), py = await runProtocolFixture('python', runtime.executable);
    if (node.failure || py.failure || node.terminal?.type !== 'result' || py.terminal?.type !== 'result' || node.artifactSha256 !== py.artifactSha256 ||
        digest(node.terminal.payload) !== digest(py.terminal.payload))
        fail('protocolViolation', '跨语言演示结果不一致');
    return { status: 'verified', node, python: py, scope: 'synthetic-protocol-demo', persistence: 'not-implemented', processIsolation: 'not-implemented' };
}

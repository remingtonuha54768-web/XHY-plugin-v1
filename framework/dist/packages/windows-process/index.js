import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { PassThrough, Writable } from 'node:stream';
import { FrameDecoder } from '../protocol/ndjson.js';
import { fail } from '../protocol/errors.js';
import { durableWrite } from '../registry/storage.js';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
export function nativeExecutable() {
    if (process.platform !== 'win32' || process.arch !== 'x64')
        fail('isolationUnavailable', '进程提供者要求 Windows x64');
    try {
        const exe = path.join(root, 'dist/native/xhy-job-host.exe');
        const record = JSON.parse(fs.readFileSync(path.join(root, 'dist/native/build.json'), 'utf8'));
        const lock = JSON.parse(fs.readFileSync(path.join(root, 'native.lock.json'), 'utf8'));
        if (sha(exe) !== record.executableSha256 || sha(path.join(root, 'packages/windows-process/JobHost.cs')) !== record.sourceSha256 ||
            sha(path.join(root, 'scripts/native-build.mjs')) !== record.buildScriptSha256 || lock.compilerSha256 !== record.compilerSha256)
            throw Error();
        return exe;
    }
    catch {
        fail('isolationUnavailable', '原生进程提供者缺失或摘要变化；请构建并核验框架');
    }
}
export function secureDirectory(directory) {
    const result = spawnSync(nativeExecutable(), ['secure', directory], { windowsHide: true, timeout: 15000 });
    if (result.error || result.status !== 0)
        fail('isolationUnavailable', '不能为任务目录建立当前 Windows 用户 ACL');
}
let cachedSelfIdentity = null;
export function processIdentity(pid, ticks) {
    if (!ticks && pid === process.pid && cachedSelfIdentity?.pid === process.pid) {
        return { state: 'alive', ticks: cachedSelfIdentity.ticks };
    }
    try {
        const result = spawnSync(nativeExecutable(), ['identity', String(pid), ...(ticks ? [ticks] : [])], { windowsHide: true, timeout: 15000, encoding: 'utf8' });
        if (result.error || result.status !== 0)
            throw Error();
        const parsed = JSON.parse(result.stdout);
        if (!ticks && pid === process.pid && parsed.state === 'alive' && parsed.ticks)
            cachedSelfIdentity = { pid, ticks: parsed.ticks };
        return parsed;
    }
    catch {
        return { state: 'unknown' };
    }
}
export function cleanEnvironment(work) {
    const env = {};
    for (const key of ['SystemRoot', 'WINDIR', 'SystemDrive', 'ComSpec'])
        if (process.env[key])
            env[key] = process.env[key];
    // No inherited PATH, credentials, NODE_OPTIONS, PYTHONPATH or user package directory.
    return { ...env, PATH: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32'), TEMP: work, TMP: work,
        HOME: work, USERPROFILE: work, LOCALAPPDATA: work, APPDATA: work, PYTHONNOUSERSITE: '1', PYTHONIOENCODING: 'utf-8' };
}
export function startJob(options) {
    const report = path.join(options.directory, 'job-exit.json');
    const file = path.join(options.directory, 'job-config.json');
    durableWrite(file, { executable: options.runtime.executable, args: options.args, cwd: options.work, report, ownerPid: process.pid,
        ...options.limits, cpuRate: 5000, leaseKey: options.leaseKey, env: cleanEnvironment(options.work) });
    // Detached from libuv's parent-owned Job. The guardian must outlive a supervisor crash long enough to attest cleanup.
    const child = spawn(nativeExecutable(), [file], { detached: true, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: cleanEnvironment(options.work) });
    let ended = false, exit = null;
    const stdout = new PassThrough(), stderr = new PassThrough(), decoder = new FrameDecoder();
    const write = (value, done) => {
        if (ended || child.stdin.destroyed) {
            done?.(new Error('Process owner closed'));
            return;
        }
        child.stdin.write(JSON.stringify(value) + '\n', done);
    };
    const input = new Writable({ write(chunk, _encoding, callback) { write({ type: 'write', data: Buffer.from(chunk).toString('base64') }, callback); } });
    // Keep lifecycle error guards even when the protocol SDK has released its listeners.
    input.on('error', () => { });
    child.stdin.on('error', () => { });
    const terminate = () => write({ type: 'terminate' });
    child.stdout.on('data', (chunk) => {
        try {
            decoder.push(chunk, value => {
                const message = value;
                if (message.type === 'stdout')
                    stdout.write(Buffer.from(message.data, 'base64'));
                else if (message.type === 'stderr')
                    stderr.write(Buffer.from(message.data, 'base64'));
                else if (message.type === 'started')
                    options.onStart(value);
                else if (message.type === 'exit')
                    exit = value;
                else
                    throw Error();
            });
        }
        catch {
            terminate();
        }
    });
    let nativeBytes = 0;
    child.stderr.on('data', (chunk) => { nativeBytes += chunk.length; if (nativeBytes > 4096)
        terminate(); });
    const completion = new Promise(resolve => {
        child.on('error', () => { });
        child.once('close', code => { ended = true; stdout.end(); stderr.end(); input.destroy(); resolve({ exit, ownerExit: code }); });
    });
    return { input, stdout, stderr, completion, terminate, guardianPid: child.pid };
}

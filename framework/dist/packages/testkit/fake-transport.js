import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { canonicalJson, parseJson } from '../protocol/json.js';
import { FrameworkError, fail } from '../protocol/errors.js';
import { readJson } from '../registry/files.js';
import { regularPath, durableWrite } from '../registry/storage.js';
import { acquireLease, leaseStatus } from '../persistence/lease.js';
import { cleanEnvironment, processIdentity } from '../windows-process/index.js';
import { assertFrameworkNode, frameworkDigest, frameworkRoot } from '../runtime/framework.js';
import { registerSimulationDriver } from '../runtime/simulation-contract.js';
import { checkSimulation, sendFakeWrite, verifyFakeWrite } from './fake-write.js';
const MAX_FRAME = 1024 * 1024;
export function receiveFrame(socket) {
    return new Promise((resolve, reject) => {
        let bytes = Buffer.alloc(0), complete = false;
        const bad = () => reject(new FrameworkError('dependencyUnavailable', '假服务连接结束或帧无效', 'service'));
        socket.on('error', bad);
        socket.on('end', () => { if (!complete)
            bad(); });
        socket.on('close', () => { if (!complete)
            bad(); });
        socket.on('data', (chunk) => {
            if (complete) {
                socket.destroy();
                return;
            }
            if (bytes.length + chunk.length > MAX_FRAME) {
                socket.destroy();
                bad();
                return;
            }
            bytes = Buffer.concat([bytes, chunk]);
            const end = bytes.indexOf(10);
            if (end < 0)
                return;
            complete = true;
            try {
                if (end !== bytes.length - 1)
                    throw Error();
                const value = parseJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, end)));
                if (!value || typeof value !== 'object' || Array.isArray(value))
                    throw Error();
                resolve(value);
            }
            catch {
                socket.destroy();
                bad();
            }
        });
    });
}
export function simulationHeader(directory) {
    const root = regularPath(directory), header = readJson(path.join(root, 'service.json'));
    if (header.kind !== 'xhy-synthetic-write-service' || header.schemaVersion !== 1 || !/^[a-f0-9-]{36}$/.test(header.serviceId))
        fail('inputInvalid', '需要已初始化的假服务目录');
    return { directory: root, serviceId: header.serviceId };
}
export function simulationStatus(directory) {
    const header = simulationHeader(directory), lock = leaseStatus(path.join(header.directory, '.server'));
    const file = regularPath(path.join(header.directory, 'endpoint.json'));
    if (!fs.existsSync(file))
        return { ...header, status: lock.state === 'unlocked' || lock.state === 'exited' ? 'stopped' : 'starting', pid: lock.owner?.pid ?? null, ticks: lock.owner?.ticks ?? null };
    const endpoint = readJson(file);
    if (endpoint.schemaVersion !== 1 || endpoint.serviceId !== header.serviceId || endpoint.directory !== header.directory ||
        !/^[a-f0-9-]{36}$/.test(endpoint.instanceId) || endpoint.pipe !== '\\\\.\\pipe\\xhy-fake-' + endpoint.instanceId ||
        !/^[a-f0-9-]{72}$/.test(endpoint.token) || !/^\d+$/.test(endpoint.ticks) || !Number.isSafeInteger(endpoint.pid))
        fail('storeCorrupt', '假服务端点记录损坏');
    const identity = processIdentity(endpoint.pid, endpoint.ticks);
    const matchesOwner = lock.owner?.pid === endpoint.pid && lock.owner?.ticks === endpoint.ticks;
    return { ...header, status: lock.state === 'alive' && !matchesOwner ? 'starting' : identity.state === 'exited' ? 'stopped' : identity.state === 'alive' && matchesOwner ? 'running' : 'unknown',
        instanceId: endpoint.instanceId, pid: endpoint.pid, ticks: endpoint.ticks, frameworkDigest: endpoint.frameworkDigest };
}
export async function requestSimulation(directory, action, payload = {}, expectedFramework, binding) {
    if (binding?.signal?.aborted)
        fail('identityDenied', '服务句柄已撤销', 'service');
    const status = simulationStatus(directory);
    if (status.status !== 'running')
        fail('dependencyUnavailable', '假服务进程未就绪；没有自动启动或重发', 'service');
    const endpoint = readJson(path.join(status.directory, 'endpoint.json'));
    if (!('instanceId' in status) || endpoint.instanceId !== status.instanceId || endpoint.frameworkDigest !== (expectedFramework ?? frameworkDigest()))
        fail('versionMismatch', '假服务进程或框架绑定变化');
    if (binding && (endpoint.instanceId !== binding.instanceId || endpoint.serviceId !== binding.serviceId))
        fail('versionMismatch', '固定服务实例已经变化；没有自动重新绑定', 'service');
    const requestId = randomUUID(), body = { protocol: 'xhy-fake-service/1', action, serviceId: endpoint.serviceId, instanceId: endpoint.instanceId, requestId, token: endpoint.token, payload };
    const frame = Buffer.from(canonicalJson(body) + '\n');
    if (frame.length > MAX_FRAME)
        fail('inputInvalid', '假服务请求超过预算');
    const socket = net.createConnection(endpoint.pipe);
    const response = receiveFrame(socket);
    const timer = setTimeout(() => socket.destroy(), 4000);
    const abort = () => socket.destroy();
    binding?.signal?.addEventListener('abort', abort, { once: true });
    socket.once('connect', () => socket.write(frame));
    try {
        const reply = await response;
        if (reply.protocol !== body.protocol || reply.serviceId !== body.serviceId || reply.instanceId !== body.instanceId || reply.requestId !== requestId)
            fail('protocolViolation', '假服务应答绑定不一致');
        if (reply.error) {
            const error = reply.error;
            throw new FrameworkError(error.code, error.message, error.phase);
        }
        if (!reply.result || typeof reply.result !== 'object' || Array.isArray(reply.result))
            fail('protocolViolation', '假服务应答缺少结果');
        return reply.result;
    }
    finally {
        clearTimeout(timer);
        binding?.signal?.removeEventListener('abort', abort);
        socket.destroy();
    }
}
export async function startSimulation(directory) {
    const header = simulationHeader(directory), lease = acquireLease(path.join(header.directory, '.lifecycle'), true);
    try {
        const status = simulationStatus(header.directory);
        if (status.status === 'running') {
            await requestSimulation(header.directory, 'ping');
            return status;
        }
        if (status.status !== 'stopped')
            fail('storeBusy', '假服务所有者未知或仍在启动；不启动另一实例');
        assertFrameworkNode();
        const instanceId = randomUUID(), run = path.join(header.directory, 'instances', instanceId);
        fs.mkdirSync(run, { recursive: true });
        const config = { schemaVersion: 1, ...header, instanceId, pipe: '\\\\.\\pipe\\xhy-fake-' + instanceId, token: randomUUID() + randomUUID(), frameworkDigest: frameworkDigest() };
        const file = path.join(run, 'config.json');
        durableWrite(file, config);
        const child = spawn(process.execPath, [path.join(frameworkRoot, 'dist/apps/simulation/main.js'), file], { detached: true, windowsHide: true, stdio: 'ignore', cwd: run, env: cleanEnvironment(run) });
        let failed = false;
        child.once('error', () => { failed = true; });
        child.unref();
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline && !failed) {
            try {
                const current = simulationStatus(header.directory);
                if ('instanceId' in current && current.instanceId === instanceId && current.status === 'running') {
                    await requestSimulation(header.directory, 'ping');
                    return current;
                }
            }
            catch (error) {
                if (!(error instanceof FrameworkError) || error.code !== 'storeBusy')
                    throw error;
            } // Owner record may still be installing; never steal it.
            await new Promise(resolve => setTimeout(resolve, 40));
        }
        return { ...header, status: 'startup-unknown', instanceId }; // Never spawn a replacement on timeout.
    }
    finally {
        lease.release();
    }
}
export async function stopSimulation(directory) {
    const before = simulationStatus(directory);
    if (before.status === 'stopped')
        return before;
    await requestSimulation(directory, 'stop');
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
        try {
            const current = simulationStatus(directory);
            if (current.status === 'stopped')
                return current;
        }
        catch (error) {
            // The acknowledged owner can remove owner.json just before removing the lease directory.
            if (!(error instanceof FrameworkError) || error.code !== 'storeBusy')
                throw error;
        }
        await new Promise(resolve => setTimeout(resolve, 40));
    }
    return { ...before, status: 'stop-unknown' };
}
export async function sendSimulation(simulation, request, expectedFramework) {
    checkSimulation(simulation);
    if (simulation.transport !== 'process')
        return sendFakeWrite(simulation, request);
    return requestSimulation(simulation.directory, 'write', { simulation: simulation, request: request }, expectedFramework);
}
export async function verifySimulation(simulation, request, expectedFramework) {
    checkSimulation(simulation);
    if (simulation.transport !== 'process')
        return verifyFakeWrite(simulation, request);
    const result = await requestSimulation(simulation.directory, 'verify', { simulation: simulation,
        request: { effectKey: request.effectKey, scope: request.scope, requestDigest: request.requestDigest } }, expectedFramework);
    if (!['accepted', 'rejected', 'unknown'].includes(result.outcome) || !['passed', 'failed', 'inconclusive'].includes(result.verification))
        fail('protocolViolation', '假服务核验值无效');
    return { outcome: result.outcome, verification: result.verification, evidence: result.evidence ?? null };
}
registerSimulationDriver({ checkSimulation, sendSimulation, verifySimulation, requestSimulation });

import path from 'node:path';
import net from 'node:net';
import { timingSafeEqual } from 'node:crypto';
import { readJson } from '../registry/files.js';
import { regularPath, atomicWrite, durableWrite } from '../registry/storage.js';
import { digest } from '../protocol/json.js';
import { fail, publicError } from '../protocol/errors.js';
import { acquireLease } from '../persistence/lease.js';
import { frameworkDigest } from '../runtime/framework.js';
import { checkSimulation, sendFakeWrite, verifyFakeWrite } from './fake-write.js';
import { receiveFrame, simulationHeader } from './fake-transport.js';
import { scopedRead } from './scoped-authority.js';
/** Separate synthetic authority process. No worker imports, HTTP, production credentials or request retries. */
export async function runSimulation(configFile) {
    const config = readJson(regularPath(configFile)), header = simulationHeader(config.directory);
    if (config.serviceId !== header.serviceId || config.frameworkDigest !== frameworkDigest() || !/^[a-f0-9-]{36}$/.test(config.instanceId) ||
        config.pipe !== '\\\\.\\pipe\\xhy-fake-' + config.instanceId)
        fail('versionMismatch', '假服务启动绑定不匹配');
    const lease = acquireLease(path.join(header.directory, '.server'), true), sockets = new Set();
    let stopping = false;
    let finish;
    const ended = new Promise(resolve => { finish = resolve; });
    const server = net.createServer(socket => {
        if (stopping || sockets.size >= 32) {
            socket.destroy();
            return;
        }
        sockets.add(socket);
        socket.setTimeout(5000, () => socket.destroy());
        socket.on('close', () => sockets.delete(socket));
        void handle(socket).catch(() => socket.destroy());
    });
    const stop = () => { if (stopping)
        return; stopping = true; for (const s of sockets)
        s.destroy(); server.close(finish); };
    const endpoint = { ...config, pid: lease.owner.pid, ticks: lease.owner.ticks };
    async function handle(socket) {
        const request = await receiveFrame(socket), token = Buffer.from(typeof request.token === 'string' ? request.token : ''), expected = Buffer.from(config.token);
        if (token.length !== expected.length || !timingSafeEqual(token, expected) || request.protocol !== 'xhy-fake-service/1' || request.serviceId !== header.serviceId || request.instanceId !== config.instanceId ||
            !/^[a-f0-9-]{36}$/.test(request.requestId)) {
            socket.destroy();
            return;
        }
        const reply = { protocol: request.protocol, serviceId: header.serviceId, instanceId: config.instanceId, requestId: request.requestId };
        try {
            lease.assert();
            let result;
            if (request.action === 'ping' || request.action === 'stop')
                result = { status: request.action === 'stop' ? 'stopping' : 'running' };
            else if (request.action === 'scoped-read') {
                const read = await scopedRead(header.directory, config.instanceId, request.payload, socket);
                if (read === null)
                    return;
                result = read;
            }
            else {
                const payload = request.payload, simulation = checkSimulation(payload.simulation), value = payload.request;
                if (simulation.directory !== header.directory || simulation.serviceId !== header.serviceId || simulation.transport !== 'process' ||
                    !/^[a-f0-9]{64}$/.test(value.effectKey) || !/^[a-f0-9]{64}$/.test(value.requestDigest) || value.scope !== simulation.scope)
                    fail('inputInvalid', '假服务请求范围不匹配');
                if (request.action === 'verify')
                    result = verifyFakeWrite(simulation, value);
                else if (request.action === 'write') {
                    if (digest(value.input) !== value.requestDigest)
                        fail('inputInvalid', '假写入摘要不匹配');
                    if (simulation.processFault === 'exit-before-write')
                        process.exit(85);
                    const written = sendFakeWrite(simulation, value);
                    if (simulation.processFault === 'exit-after-write')
                        process.exit(86);
                    if (simulation.processFault === 'hold-after-write') {
                        await new Promise(resolve => socket.once('close', resolve));
                        return;
                    }
                    result = { outcome: written.outcome, recordDigest: written.recordDigest };
                }
                else
                    fail('inputInvalid', '未知假服务操作');
            }
            if (!socket.destroyed)
                socket.end(JSON.stringify({ ...reply, result }) + '\n');
            if (request.action === 'stop')
                socket.once('close', stop);
        }
        catch (error) {
            if (!socket.destroyed)
                socket.end(JSON.stringify({ ...reply, error: publicError(error) }) + '\n');
        }
    }
    try {
        await new Promise((resolve, reject) => { server.once('error', reject); server.listen(config.pipe, resolve); });
        atomicWrite(path.join(header.directory, 'endpoint.json'), endpoint);
        await ended;
    }
    finally {
        for (const socket of sockets)
            socket.destroy();
        if (server.listening)
            await new Promise(resolve => server.close(() => resolve()));
        durableWrite(path.join(path.dirname(configFile), 'exit.json'), { instanceId: config.instanceId, pid: lease.owner.pid, ticks: lease.owner.ticks, status: 'stopped' });
        lease.release();
    }
}

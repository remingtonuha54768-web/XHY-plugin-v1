import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { contract, validate } from '../protocol/schema.js';
import { digest } from '../protocol/json.js';
import { fail } from '../protocol/errors.js';
import { readJson } from '../registry/files.js';
import { regularPath, atomicWrite, durableWrite } from '../registry/storage.js';
import { checkIdentity, checkProvider, identityKey, validateServiceValue } from '../services/contracts.js';
import { simulationHeader, simulationStatus } from './fake-transport.js';
function checked(value) {
    validate(contract('synthetic-authority'), value, '合成身份与数据');
    const config = value;
    if (new Set(config.identities.map(i => identityKey({ kind: 'synthetic', tenantId: i.tenantId, subjectId: i.subjectId }))).size !== config.identities.length)
        fail('dependencyConflict', '合成身份重复');
    return config;
}
export function configureIdentities(directory, input) {
    const header = simulationHeader(directory), config = checked(readJson(input));
    atomicWrite(regularPath(path.join(header.directory, 'identities.json')), config);
    return { ...header, identities: config.identities.length, effect: 'local-synthetic-configuration' };
}
export function serviceProvider(directory, id) {
    const state = simulationStatus(directory);
    if (state.status !== 'running' || !('instanceId' in state))
        fail('dependencyUnavailable', '先显式启动本地假服务，再固定提供者实例');
    checked(readJson(regularPath(path.join(state.directory, 'identities.json'))));
    return checkProvider({ id, kind: 'synthetic-read', directory: state.directory, serviceId: state.serviceId, instanceId: state.instanceId, frameworkDigest: state.frameworkDigest });
}
export async function scopedRead(directory, instanceId, payload, socket) {
    if (!payload || Object.keys(payload).sort().join(',') !== 'correlation,identity,input,interface')
        fail('inputInvalid', '合成请求结构无效');
    const identity = checkIdentity(payload.identity), correlation = payload.correlation;
    if (identity.kind !== 'synthetic')
        fail('identityDenied', '合成服务只接受 synthetic 身份', 'service');
    if (!correlation || Object.keys(correlation).sort().join(',') !== 'attemptId,invocationId,runId' || Object.values(correlation).some(v => typeof v !== 'string' || !/^[a-zA-Z0-9._-]{1,128}$/.test(v)))
        fail('inputInvalid', '合成请求缺少调用归属');
    const key = payload.interface;
    validateServiceValue(key, 'input', payload.input);
    const file = regularPath(path.join(directory, 'identities.json')), config = checked(readJson(file));
    const selected = config.identities.find(i => i.tenantId === identity.tenantId && i.subjectId === identity.subjectId);
    const record = { ...correlation, identityDigest: identityKey(identity), interface: key, instanceId, inputDigest: digest(payload.input), allowed: selected?.allowed === true };
    const calls = regularPath(path.join(directory, 'scoped-calls'));
    fs.mkdirSync(calls, { recursive: true });
    if (fs.readdirSync(calls).length >= 10000)
        fail('resourceExceeded', '合成服务观察记录超过预算');
    durableWrite(path.join(calls, randomUUID() + '.json'), record);
    if (!selected?.allowed)
        fail('identityDenied', '此合成身份不存在或已被拒绝', 'service');
    if (selected.fault === 'disconnect') {
        socket.destroy();
        return null;
    }
    if (selected.fault === 'stall') {
        await new Promise(resolve => { if (socket.destroyed)
            resolve();
        else
            socket.once('close', resolve); });
        return null;
    }
    if (selected.delayMs)
        await new Promise(resolve => setTimeout(resolve, selected.delayMs));
    if (socket.destroyed)
        return null;
    // Recheck authorization after asynchronous work; a late response cannot revive a denied identity.
    const latest = checked(readJson(file)).identities.find(i => i.tenantId === identity.tenantId && i.subjectId === identity.subjectId);
    if (!latest?.allowed)
        fail('identityDenied', '合成身份在读取期间失效', 'service');
    const principal = { tenantId: identity.tenantId, subjectId: identity.subjectId };
    if (key === 'synthetic.identity/v1')
        return principal;
    const item = payload.input.key;
    if (!Object.hasOwn(latest.data, item))
        fail('inputInvalid', '此合成身份没有指定数据键', 'service');
    return { ...principal, key: item, value: latest.data[item] };
}

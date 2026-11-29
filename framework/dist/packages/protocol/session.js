import { fail } from './errors.js';
import { assertJson, canonicalJson, freezeJson } from './json.js';
import { contract, validate } from './schema.js';
import { encodeFrame } from './ndjson.js';
import { assertArtifactPath } from './paths.js';
export const PROTOCOL = 'xhy-bus/1';
export const FEATURES = ['services/1', 'artifacts/1', 'effects/1'];
export const MAX_PENDING_REQUESTS = 16, MAX_REQUESTS = 1024;
const validator = contract('message');
/** Per-attempt transport state. Terminal results and host receipts are not durable task success. */
export class ProtocolSession {
    role;
    #sent = 0;
    #received = 0;
    #state = 'new';
    #supported;
    #offered = new Set();
    #required = new Set();
    #features = new Set();
    #services = new Map();
    #revoked = new Set();
    #seen = new Set();
    #pending = new Map();
    #artifacts = new Map();
    #effects = new Map();
    correlation;
    pin;
    constructor(role, correlation, pin, features = FEATURES) {
        this.role = role;
        assertJson(correlation);
        assertJson(pin);
        if (!['host', 'worker'].includes(role) || features.some(f => !FEATURES.includes(f)) || new Set(features).size !== features.length)
            fail('inputInvalid', '无效协议角色或本地能力');
        this.correlation = freezeJson(structuredClone(correlation));
        this.pin = freezeJson(structuredClone(pin));
        this.#supported = new Set(features);
        this.#validate({ ...this.correlation, protocol: PROTOCOL, sequence: 1, type: 'hello', payload: { ...this.pin, features: [] } });
    }
    get state() { return this.#state; }
    get snapshot() {
        return freezeJson({ state: this.#state, sent: this.#sent, received: this.#received, features: [...this.#features].sort(),
            pendingRequests: this.#pending.size, effects: [...this.#effects.values()].map(v => structuredClone(v)) });
    }
    send(type, payload) {
        const value = { ...this.correlation, protocol: PROTOCOL, sequence: this.#sent + 1, type, payload };
        this.#validate(value);
        encodeFrame(value);
        const message = freezeJson(structuredClone(value));
        this.#transition(message, this.role);
        this.#sent++;
        return message;
    }
    receive(value) {
        this.#validate(value); // FrameDecoder enforces inbound byte budgets before parsing.
        const message = freezeJson(structuredClone(value));
        if (message.sequence !== this.#received + 1)
            fail('protocolViolation', '消息序号重复、缺失或回退', 'protocol');
        for (const key of ['runId', 'invocationId', 'attemptId']) {
            if (message[key] !== this.correlation[key])
                fail('protocolViolation', '消息不属于当前调用及 attempt', 'protocol');
        }
        this.#transition(message, this.role === 'host' ? 'worker' : 'host');
        this.#received++;
        return message;
    }
    #validate(value) {
        try {
            assertJson(value);
        }
        catch {
            fail('protocolViolation', '协议消息不是受支持的 JSON', 'protocol');
        }
        if (value && typeof value === 'object' && 'protocol' in value && value.protocol !== PROTOCOL)
            fail('protocolMismatch', '协议版本不兼容', 'handshake');
        try {
            validate(validator, value, '协议消息');
        }
        catch {
            fail('protocolViolation', '协议消息不符合契约', 'protocol');
        }
    }
    #feature(name) {
        if (!this.#features.has(name))
            fail('protocolViolation', '消息使用未协商能力', 'protocol');
    }
    #request(id) {
        if (this.#seen.has(id) || this.#seen.size >= MAX_REQUESTS || this.#pending.size >= MAX_PENDING_REQUESTS)
            fail('protocolViolation', '请求重复或超过预算', 'protocol');
    }
    #reply(id, kind) {
        const request = this.#pending.get(id);
        if (!request || request.kind !== kind)
            fail('protocolViolation', '应答无对应请求或类型不匹配', 'protocol');
        return request.payload;
    }
    #transition(message, sender) {
        const { type, payload } = message;
        if (this.#state === 'terminal')
            fail('protocolViolation', '调用通道已终止', 'protocol');
        if (type === 'error') {
            this.#state = 'terminal';
            return;
        }
        if (type === 'hello' && sender === 'worker' && this.#state === 'new') {
            const { features, requiredFeatures = [], ...pin } = payload;
            const actual = { ...pin, operations: [...pin.operations].sort() };
            if (canonicalJson(actual) !== canonicalJson({ ...this.pin, operations: [...this.pin.operations].sort() }))
                fail('protocolMismatch', '模块、包摘要或解释器与启动记录不匹配', 'handshake');
            const offered = new Set(features), required = new Set(requiredFeatures);
            if ([...required].some(f => !offered.has(f) || !this.#supported.has(f)))
                fail('protocolMismatch', '所需能力不可用', 'handshake');
            this.#offered = offered;
            this.#required = required;
            this.#state = 'hello';
            return;
        }
        if (type === 'ready' && sender === 'host' && this.#state === 'hello') {
            const features = new Set(payload.features);
            if ([...features].some(f => !this.#offered.has(f) || !this.#supported.has(f)) || [...this.#required].some(f => !features.has(f)))
                fail('protocolMismatch', '能力协商不匹配', 'handshake');
            this.#features = features;
            this.#state = 'ready';
            return;
        }
        if (type === 'invoke' && sender === 'host' && this.#state === 'ready') {
            if (!this.pin.operations.includes(payload.operation))
                fail('protocolViolation', '调用未声明的操作', 'protocol');
            const grants = (payload.services ?? []);
            if (grants.length)
                this.#feature('services/1');
            if (grants.some(g => g.effect === 'externalWrite'))
                this.#feature('effects/1');
            if (new Set(grants.map(g => g.serviceHandle)).size !== grants.length)
                fail('protocolViolation', '服务句柄重复', 'protocol');
            this.#services = new Map(grants.map(g => [g.serviceHandle, g]));
            this.#state = 'running';
            return;
        }
        const active = ['running', 'cancelling'].includes(this.#state);
        if (type === 'progress' && sender === 'worker' && active) {
            if (payload.completed > payload.total)
                fail('protocolViolation', '进度超出总量', 'protocol');
            return;
        }
        if (type === 'cancel' && sender === 'host' && this.#state === 'running') {
            this.#state = 'cancelling';
            return;
        }
        if (type === 'cancelled' && sender === 'worker' && this.#state === 'cancelling') {
            this.#state = 'terminal';
            return;
        }
        if (type === 'service.request' && sender === 'worker' && this.#state === 'running') {
            this.#feature('services/1');
            const id = payload.requestId, grant = this.#services.get(payload.serviceHandle);
            this.#request(id);
            if (!grant || this.#revoked.has(payload.serviceHandle))
                fail('protocolViolation', '服务句柄未授权或已撤销', 'protocol');
            const write = grant.effect === 'externalWrite', effectId = payload.effectId;
            if (write !== (effectId !== undefined) || (effectId && this.#effects.has(effectId)))
                fail('protocolViolation', '写入意图缺失、重复或出现在非写服务', 'protocol');
            if (effectId)
                this.#effects.set(effectId, { effectId, outcome: 'unknown', verification: 'not_run' });
            this.#seen.add(id);
            this.#pending.set(id, { kind: 'service', payload });
            return;
        }
        if (type === 'service.response' && sender === 'host' && active) {
            const id = payload.requestId, request = this.#reply(id, 'service'), effectId = request.effectId;
            const receipt = payload.receipt;
            if ((effectId !== undefined) !== (receipt !== undefined) || (receipt && (receipt.effectId !== effectId ||
                (['unknown', 'not_sent'].includes(receipt.outcome) && !['not_run', 'inconclusive'].includes(receipt.verification)))))
                fail('protocolViolation', '效果收据与请求不一致', 'protocol');
            if (receipt)
                this.#effects.set(effectId, receipt);
            this.#pending.delete(id);
            return;
        }
        if (type === 'service.revoked' && sender === 'host' && active) {
            const handle = payload.serviceHandle;
            if (!this.#services.has(handle) || this.#revoked.has(handle))
                fail('protocolViolation', '撤销未知或已撤销的服务', 'protocol');
            this.#revoked.add(handle);
            return;
        }
        if (type === 'artifact.propose' && sender === 'worker' && this.#state === 'running') {
            this.#feature('artifacts/1');
            const id = payload.requestId;
            this.#request(id);
            assertArtifactPath(payload.path);
            this.#seen.add(id);
            this.#pending.set(id, { kind: 'artifact', payload });
            return;
        }
        if (['artifact.committed', 'artifact.rejected'].includes(type) && sender === 'host' && active) {
            const id = payload.requestId, request = this.#reply(id, 'artifact');
            if (type === 'artifact.committed') {
                const artifact = payload.artifact;
                if (['sha256', 'bytes', 'mediaType'].some(key => request[key] !== artifact[key]) || this.#artifacts.has(artifact.artifactId))
                    fail('protocolViolation', '产物应答与提交内容不一致或引用重复', 'protocol');
                this.#artifacts.set(artifact.artifactId, artifact);
            }
            this.#pending.delete(id);
            return;
        }
        if (type === 'result' && sender === 'worker' && active) {
            const artifacts = (payload.artifacts ?? []);
            if (this.#pending.size || new Set(artifacts.map(a => a.artifactId)).size !== artifacts.length || artifacts.some(a => {
                const committed = this.#artifacts.get(a.artifactId);
                return !committed || canonicalJson(committed) !== canonicalJson(a);
            }))
                fail('protocolViolation', '候选结果包含未应答请求或未确认产物', 'protocol');
            this.#state = 'terminal';
            return;
        }
        fail('protocolViolation', '消息方向或当前状态不允许该消息', 'protocol');
    }
}

import { FrameworkError, fail, publicError } from '../protocol/errors.js';
import { FEATURES, MAX_PENDING_REQUESTS, ProtocolSession } from '../protocol/session.js';
import { NodeChannel } from './channel.js';
export class Cancelled extends Error {
    constructor() { super('调用已收到取消请求；外部写入事实另行核验'); this.name = 'Cancelled'; }
}
const remoteError = (value) => {
    const error = value;
    return new FrameworkError(error.code, error.message, error.phase);
};
/** A worker-side proxy only. It never chooses identities, retries effects or persists receipts. */
export class WorkerClient {
    session;
    channel;
    #controller = new AbortController();
    #next = 0;
    #started = false;
    #start;
    #pending = new Map();
    #failure;
    constructor(session, input, output) {
        this.session = session;
        if (session.role !== 'worker')
            fail('inputInvalid', 'WorkerClient 只接受 worker 会话');
        this.channel = new NodeChannel(session, input, output, message => this.#receive(message), error => this.#rejectAll(error));
    }
    get signal() { return this.#controller.signal; }
    #rejectAll(error) {
        this.#failure = error;
        this.#controller.abort(error);
        this.#start?.reject(error);
        this.#start = undefined;
        for (const waiter of this.#pending.values())
            waiter.reject(error);
        this.#pending.clear();
    }
    #receive(message) {
        const { type, payload } = message;
        if (type === 'cancel') {
            this.#rejectAll(new Cancelled());
            return;
        }
        if (type === 'error') {
            this.#rejectAll(remoteError(payload.error));
            return;
        }
        if (type === 'invoke') {
            this.#start?.resolve(payload);
            this.#start = undefined;
            return;
        }
        if (['service.response', 'artifact.committed', 'artifact.rejected'].includes(type)) {
            const id = payload.requestId, waiter = this.#pending.get(id);
            this.#pending.delete(id);
            // Cancellation may already have rejected the local promise; session still records late receipts.
            if (payload.error) {
                const error = remoteError(payload.error);
                if (type === 'service.response' && payload.receipt)
                    Object.assign(error, { receipt: payload.receipt });
                waiter?.reject(error);
            }
            else
                waiter?.resolve(payload);
        }
    }
    start(features = FEATURES, requiredFeatures = []) {
        if (this.#started || this.#failure)
            return Promise.reject(this.#failure ?? new FrameworkError('protocolViolation', '重复启动 SDK', 'protocol'));
        this.#started = true;
        const pending = new Promise((resolve, reject) => { this.#start = { resolve, reject }; });
        void this.channel.send('hello', { ...this.session.pin, features: [...features], requiredFeatures: [...requiredFeatures] })
            .catch(error => this.#rejectAll(error));
        return pending;
    }
    #request(type, payload) {
        if (this.#failure)
            return Promise.reject(this.#failure);
        if (this.#pending.size >= MAX_PENDING_REQUESTS)
            return Promise.reject(new FrameworkError('protocolViolation', 'SDK 在途请求超过预算', 'protocol'));
        const id = 'sdk-' + ++this.#next;
        const pending = new Promise((resolve, reject) => { this.#pending.set(id, { resolve, reject }); });
        void this.channel.send(type, { ...payload, requestId: id }).catch(error => {
            this.#pending.get(id)?.reject(error);
            this.#pending.delete(id);
        });
        return pending;
    }
    service(serviceHandle, input, effectId) {
        return this.#request('service.request', { serviceHandle, input, ...(effectId === undefined ? {} : { effectId }) });
    }
    async artifact(metadata) {
        return (await this.#request('artifact.propose', metadata)).artifact;
    }
    progress(completed, total) { return this.channel.send('progress', { completed, total }); }
    result(output, artifacts = []) { return this.channel.send('result', { output, artifacts }); }
    cancelled(reason = 'cancelled') { return this.channel.send('cancelled', { reason }); }
    error(error) { return this.channel.send('error', { error: { ...publicError(error) } }); }
    close() { this.channel.close(); this.#rejectAll(new FrameworkError('protocolViolation', 'SDK 通道已关闭', 'protocol')); }
}

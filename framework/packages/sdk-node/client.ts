import type { Readable, Writable } from 'node:stream';
import { FrameworkError, fail, publicError, type WireError } from '../protocol/errors.js';
import { FEATURES, MAX_PENDING_REQUESTS, ProtocolSession, type Message, type MessageType } from '../protocol/session.js';
import type { Json } from '../protocol/json.js';
import { NodeChannel } from './channel.js';

type Payload = Record<string, Json>;
interface Waiter { resolve(value: Payload): void; reject(error: unknown): void }
export class Cancelled extends Error { constructor() { super('调用已收到取消请求；外部写入事实另行核验'); this.name = 'Cancelled'; } }
const remoteError = (value: Json | undefined) => {
  const error = value as unknown as WireError;
  return new FrameworkError(error.code, error.message, error.phase);
};

/** A worker-side proxy only. It never chooses identities, retries effects or persists receipts. */
export class WorkerClient {
  readonly channel: NodeChannel;
  #controller = new AbortController(); #next = 0; #started = false; #start?: Waiter;
  #pending = new Map<string, Waiter>(); #failure?: Error;
  constructor(readonly session: ProtocolSession, input: Readable, output: Writable) {
    if (session.role !== 'worker') fail('inputInvalid', 'WorkerClient 只接受 worker 会话');
    this.channel = new NodeChannel(session, input, output, message => this.#receive(message), error => this.#rejectAll(error));
  }
  get signal() { return this.#controller.signal; }
  #rejectAll(error: Error) {
    this.#failure = error;
    this.#controller.abort(error); this.#start?.reject(error); this.#start = undefined;
    for (const waiter of this.#pending.values()) waiter.reject(error);
    this.#pending.clear();
  }
  #receive(message: Message) {
    const { type, payload } = message;
    if (type === 'cancel') { this.#rejectAll(new Cancelled()); return; }
    if (type === 'error') { this.#rejectAll(remoteError(payload.error)); return; }
    if (type === 'invoke') { this.#start?.resolve(payload); this.#start = undefined; return; }
    if (['service.response', 'artifact.committed', 'artifact.rejected'].includes(type)) {
      const id = payload.requestId as string, waiter = this.#pending.get(id);
      this.#pending.delete(id);
      // Cancellation may already have rejected the local promise; session still records late receipts.
      if (payload.error) {
        const error = remoteError(payload.error);
        if (type === 'service.response' && payload.receipt) Object.assign(error, { receipt: payload.receipt });
        waiter?.reject(error);
      } else waiter?.resolve(payload);
    }
  }
  start(features: readonly string[] = FEATURES, requiredFeatures: readonly string[] = []): Promise<Payload> {
    if (this.#started || this.#failure) return Promise.reject(this.#failure ?? new FrameworkError('protocolViolation', '重复启动 SDK', 'protocol'));
    this.#started = true;
    const pending = new Promise<Payload>((resolve, reject) => { this.#start = { resolve, reject }; });
    void this.channel.send('hello', { ...this.session.pin, features: [...features], requiredFeatures: [...requiredFeatures] })
      .catch(error => this.#rejectAll(error));
    return pending;
  }
  #request(type: MessageType, payload: Payload): Promise<Payload> {
    if (this.#failure) return Promise.reject(this.#failure);
    if (this.#pending.size >= MAX_PENDING_REQUESTS) return Promise.reject(new FrameworkError('protocolViolation', 'SDK 在途请求超过预算', 'protocol'));
    const id = 'sdk-' + ++this.#next;
    const pending = new Promise<Payload>((resolve, reject) => { this.#pending.set(id, { resolve, reject }); });
    void this.channel.send(type, { ...payload, requestId: id }).catch(error => {
      this.#pending.get(id)?.reject(error); this.#pending.delete(id);
    });
    return pending;
  }
  service(serviceHandle: string, input: Json, effectId?: string) {
    return this.#request('service.request', { serviceHandle, input, ...(effectId === undefined ? {} : { effectId }) });
  }
  async artifact(metadata: { path: string; sha256: string; bytes: number; mediaType: string }) {
    return (await this.#request('artifact.propose', metadata)).artifact as Payload;
  }
  progress(completed: number, total: number) { return this.channel.send('progress', { completed, total }); }
  result(output: Json, artifacts: Payload[] = []) { return this.channel.send('result', { output, artifacts }); }
  cancelled(reason = 'cancelled') { return this.channel.send('cancelled', { reason }); }
  error(error: unknown) { return this.channel.send('error', { error: { ...publicError(error) } }); }
  close() { this.channel.close(); this.#rejectAll(new FrameworkError('protocolViolation', 'SDK 通道已关闭', 'protocol')); }
}

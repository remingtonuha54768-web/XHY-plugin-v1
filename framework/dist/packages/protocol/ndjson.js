import { FrameworkError, fail } from './errors.js';
import { assertJson, parseJson } from './json.js';
export const MAX_FRAME_BYTES = 1024 * 1024;
export function encodeFrame(value, maxBytes = MAX_FRAME_BYTES) {
    assertJson(value);
    const bytes = Buffer.from(JSON.stringify(value) + '\n', 'utf8');
    if (bytes.length > maxBytes)
        fail('protocolViolation', '消息超过单帧预算', 'protocol');
    return bytes;
}
/** The unfinished line is bounded too. A decoder is permanently closed after any malformed frame. */
export class FrameDecoder {
    maxBytes;
    #pending = Buffer.alloc(0);
    #closed = false;
    constructor(maxBytes = MAX_FRAME_BYTES) {
        this.maxBytes = maxBytes;
        if (!Number.isSafeInteger(maxBytes) || maxBytes < 2 || maxBytes > MAX_FRAME_BYTES)
            fail('inputInvalid', '无效单帧预算');
    }
    get bufferedBytes() { return this.#pending.length; }
    push(chunk, receive) {
        if (this.#closed)
            fail('protocolViolation', '协议解码器已关闭', 'protocol');
        try {
            const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
            let start = 0;
            while (start < bytes.length) {
                const newline = bytes.indexOf(10, start);
                const end = newline === -1 ? bytes.length : newline;
                const part = bytes.subarray(start, end);
                if (this.#pending.length + part.length + 1 > this.maxBytes)
                    fail('protocolViolation', '消息超过单帧预算', 'protocol');
                if (newline === -1) {
                    this.#pending = Buffer.concat([this.#pending, part]);
                    break;
                }
                const line = this.#pending.length ? Buffer.concat([this.#pending, part]) : part;
                this.#pending = Buffer.alloc(0);
                const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(line);
                receive(parseJson(text));
                start = newline + 1;
            }
        }
        catch (error) {
            this.#closed = true;
            this.#pending = Buffer.alloc(0);
            if (error instanceof FrameworkError && error.code === 'protocolMismatch')
                throw error;
            fail('protocolViolation', '无效、越界或不符合顺序的协议帧', 'protocol');
        }
    }
    finish() {
        if (this.#closed)
            fail('protocolViolation', '协议解码器已关闭', 'protocol');
        this.#closed = true;
        if (this.#pending.length) {
            this.#pending = Buffer.alloc(0);
            fail('protocolViolation', '连接在帧结束前关闭', 'protocol');
        }
    }
}

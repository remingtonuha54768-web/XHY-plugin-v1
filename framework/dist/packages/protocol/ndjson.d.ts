import { type Json } from './json.js';
export declare const MAX_FRAME_BYTES: number;
export declare function encodeFrame(value: unknown, maxBytes?: number): Buffer;
/** The unfinished line is bounded too. A decoder is permanently closed after any malformed frame. */
export declare class FrameDecoder {
    #private;
    readonly maxBytes: number;
    constructor(maxBytes?: number);
    get bufferedBytes(): number;
    push(chunk: Uint8Array, receive: (value: Json) => void): void;
    finish(): void;
}

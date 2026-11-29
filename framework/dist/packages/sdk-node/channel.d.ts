import type { Readable, Writable } from 'node:stream';
import { ProtocolSession, type Message, type MessageType } from '../protocol/session.js';
import { FrameworkError } from '../protocol/errors.js';
import type { Json } from '../protocol/json.js';
/** Minimal transport SDK. Owns listeners, not the supplied stdio handles or business execution. */
export declare class NodeChannel {
    #private;
    readonly session: ProtocolSession;
    readonly input: Readable;
    readonly output: Writable;
    readonly onMessage: (message: Message) => void;
    readonly onFailure: (error: FrameworkError) => void;
    constructor(session: ProtocolSession, input: Readable, output: Writable, onMessage: (message: Message) => void, onFailure: (error: FrameworkError) => void);
    send(type: MessageType, payload: Record<string, Json>): Promise<void>;
    close(): void;
}

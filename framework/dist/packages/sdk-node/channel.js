import { FrameDecoder, encodeFrame } from '../protocol/ndjson.js';
import { ProtocolSession } from '../protocol/session.js';
import { FrameworkError, fail } from '../protocol/errors.js';
/** Minimal transport SDK. Owns listeners, not the supplied stdio handles or business execution. */
export class NodeChannel {
    session;
    input;
    output;
    onMessage;
    onFailure;
    #decoder = new FrameDecoder();
    #closed = false;
    #sending = false;
    #writePending = false;
    #rejectWrite;
    #data;
    #end;
    #error;
    #inputClosed;
    #outputClosed;
    constructor(session, input, output, onMessage, onFailure) {
        this.session = session;
        this.input = input;
        this.output = output;
        this.onMessage = onMessage;
        this.onFailure = onFailure;
        this.#data = chunk => {
            try {
                this.#decoder.push(chunk, value => this.onMessage(this.session.receive(value)));
            }
            catch (error) {
                this.#failed(error);
            }
        };
        this.#end = () => {
            try {
                this.#decoder.finish();
                if (this.session.state !== 'terminal')
                    fail('protocolViolation', '调用完成前连接已关闭', 'protocol');
                this.close();
            }
            catch (error) {
                this.#failed(error);
            }
        };
        this.#error = () => this.#failed(new FrameworkError('protocolViolation', '协议流读写失败', 'protocol'));
        this.#inputClosed = () => {
            if (this.session.state !== 'terminal')
                this.#failed(new FrameworkError('protocolViolation', '调用完成前输入流已关闭', 'protocol'));
            else
                this.close();
        };
        this.#outputClosed = () => {
            this.#writePending = false;
            if (this.#sending || this.session.state !== 'terminal')
                this.#failed(new FrameworkError('protocolViolation', '输出流在发送完成前关闭', 'protocol'));
            else
                this.close();
            this.#removeOutputListeners();
        };
        input.on('data', this.#data);
        input.on('end', this.#end);
        input.on('error', this.#error);
        input.on('close', this.#inputClosed);
        output.on('error', this.#error);
        output.on('close', this.#outputClosed);
    }
    #failed(error) {
        if (this.#closed)
            return;
        this.close();
        this.onFailure(error instanceof FrameworkError ? error : new FrameworkError('protocolViolation', '协议处理失败', 'protocol'));
    }
    async send(type, payload) {
        if (this.#closed || this.#sending)
            fail('protocolViolation', '通道已关闭或上次发送尚未释放背压', 'protocol');
        const frame = encodeFrame(this.session.send(type, payload));
        this.#sending = true;
        this.#writePending = true;
        try {
            await new Promise((resolve, reject) => {
                this.#rejectWrite = reject;
                try {
                    this.output.write(frame, error => {
                        this.#writePending = false;
                        this.#rejectWrite = undefined;
                        if (error)
                            reject(error);
                        else
                            resolve();
                        // Writable may emit its error just after the callback; retain our handler for that turn.
                        setImmediate(() => { if (this.#closed)
                            this.#removeOutputListeners(); });
                    });
                }
                catch (error) {
                    this.#writePending = false;
                    reject(error);
                }
            });
        }
        catch (error) {
            this.#failed(error);
            fail('protocolViolation', '协议帧未能发送完成', 'protocol');
        }
        finally {
            this.#sending = false;
            this.#rejectWrite = undefined;
        }
    }
    close() {
        if (this.#closed)
            return;
        this.#closed = true;
        this.#rejectWrite?.(new FrameworkError('protocolViolation', '通道在发送完成前关闭', 'protocol'));
        this.input.off('data', this.#data);
        this.input.off('end', this.#end);
        this.input.off('error', this.#error);
        this.input.off('close', this.#inputClosed);
        // Caller owns handles. A pending write retains only its error/close guard until completion.
        if (!this.#writePending)
            this.#removeOutputListeners();
    }
    #removeOutputListeners() { this.output.off('error', this.#error); this.output.off('close', this.#outputClosed); }
}

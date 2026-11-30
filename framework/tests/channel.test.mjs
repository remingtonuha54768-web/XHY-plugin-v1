import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { NodeChannel } from '../dist/packages/sdk-node/channel.js';
import { ProtocolSession } from '../dist/packages/protocol/session.js';
import { correlation, pin } from './helpers.mjs';

test('Node SDK communicates through actual streams and removes its listeners', { timeout: 5000 }, async t => {
  const a = new PassThrough(), b = new PassThrough(), received = [], errors = [];
  const host = new NodeChannel(new ProtocolSession('host', correlation, pin), a, b, m => received.push(m), e => errors.push(e));
  const worker = new NodeChannel(new ProtocolSession('worker', correlation, pin), b, a, m => received.push(m), e => errors.push(e));
  t.after(() => { host.close(); worker.close(); a.destroy(); b.destroy(); });
  await worker.send('hello', { ...pin, features: [] }); await host.send('ready', { features: [] });
  await host.send('invoke', { operation: 'echo', input: { sourceId: '9223372036854775807' } });
  await worker.send('result', { output: { sourceId: '9223372036854775807' } });
  assert.deepEqual(errors, []); assert.deepEqual(received.map(m => m.type), ['hello', 'ready', 'invoke', 'result']);
  assert.equal(host.session.state, 'terminal');
  host.close(); worker.close();
  for (const stream of [a, b]) for (const event of ['data', 'end', 'error']) assert.equal(stream.listenerCount(event), 0);
});

test('malformed protocol is contained to its channel and does not dispatch later frames', () => {
  const input = new PassThrough(), output = new PassThrough(), errors = [], messages = [];
  const channel = new NodeChannel(new ProtocolSession('host', correlation, pin), input, output, m => messages.push(m), e => errors.push(e));
  input.write('{bad}\n{}\n');
  assert.equal(errors.length, 1); assert.equal(errors[0].code, 'protocolViolation'); assert.equal(messages.length, 0);
  assert.equal(input.listenerCount('data'), 0); channel.close(); input.destroy(); output.destroy();
});

test('send awaits stream backpressure and never builds an unbounded concurrent send queue', { timeout: 5000 }, async () => {
  let flush;
  const input = new PassThrough(), output = new Writable({ highWaterMark: 1, write(_chunk, _encoding, callback) { flush = callback; } });
  const channel = new NodeChannel(new ProtocolSession('worker', correlation, pin), input, output, () => {}, () => {});
  try {
    const pending = channel.send('hello', { ...pin, features: [] });
    await assert.rejects(() => channel.send('hello', { ...pin, features: [] }), { code: 'protocolViolation' });
    flush(); await pending;
  } finally { channel.close(); input.destroy(); output.destroy(); }
});

test('stream write failure reports one failure without an unhandled stream error', { timeout: 5000 }, async () => {
  const input = new PassThrough(), errors = [];
  const output = new Writable({ write(_chunk, _encoding, callback) { callback(new Error('synthetic write failure')); } });
  const channel = new NodeChannel(new ProtocolSession('worker', correlation, pin), input, output, () => {}, e => errors.push(e));
  await assert.rejects(() => channel.send('hello', { ...pin, features: [] }), { code: 'protocolViolation' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(errors.length, 1); channel.close(); input.destroy(); output.destroy();
});

test('closing a backpressured channel rejects its pending send and releases guards after write completion', { timeout: 5000 }, async () => {
  let flush;
  const input = new PassThrough(), output = new Writable({ write(_chunk, _encoding, callback) { flush = callback; } });
  const channel = new NodeChannel(new ProtocolSession('worker', correlation, pin), input, output, () => {}, () => {});
  const pending = channel.send('hello', { ...pin, features: [] });
  channel.close(); await assert.rejects(pending, { code: 'protocolViolation' });
  flush(new Error('late write failure'));
  await new Promise(resolve => setImmediate(resolve));
  for (const event of ['error', 'close']) assert.equal(output.listenerCount(event), 0);
  input.destroy(); output.destroy();
});

test('a destroyed input without end reports one failure and releases its listeners', async () => {
  const input = new PassThrough(), output = new PassThrough(), errors = [];
  const channel = new NodeChannel(new ProtocolSession('host', correlation, pin), input, output, () => {}, e => errors.push(e));
  input.destroy(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(errors.length, 1); assert.equal(errors[0].code, 'protocolViolation');
  for (const event of ['data', 'end', 'error', 'close']) assert.equal(input.listenerCount(event), 0);
  channel.close(); output.destroy();
});

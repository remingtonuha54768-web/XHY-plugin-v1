import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { canonicalJson, assertJson } from '../dist/packages/protocol/json.js';
import { FrameDecoder, encodeFrame, MAX_FRAME_BYTES } from '../dist/packages/protocol/ndjson.js';
import { ProtocolSession, FEATURES, MAX_REQUESTS } from '../dist/packages/protocol/session.js';
import { correlation, pin } from './helpers.mjs';

const vectors = JSON.parse(fs.readFileSync(new URL('../contracts/protocol-vectors.json', import.meta.url), 'utf8'));
for (const vector of vectors.frames) test('shared protocol vector: ' + vector.name, () => {
  const decoder = new FrameDecoder(vector.maxBytes), values = [];
  const run = () => {
    for (const chunk of vector.hexChunks ? vector.hexChunks.map(value => Buffer.from(value, 'hex')) : vector.chunks.map(value => Buffer.from(value))) decoder.push(chunk, value => values.push(value));
    decoder.finish();
  };
  if (vector.accept) { run(); assert.deepEqual(values, vector.values); }
  else assert.throws(run, { code: 'protocolViolation' });
  assert.equal(decoder.bufferedBytes, 0);
});

test('codec is bounded, poisoned after error and refuses non-JSON values without calling getters', () => {
  const decoder = new FrameDecoder(8);
  assert.throws(() => decoder.push(Buffer.alloc(1000), () => {}), { code: 'protocolViolation' });
  assert.throws(() => decoder.push(Buffer.from('{}\n'), () => {}), { code: 'protocolViolation' });
  assert.throws(() => encodeFrame({ text: 'a'.repeat(MAX_FRAME_BYTES) }), { code: 'protocolViolation' });
  const cycle = {}; cycle.self = cycle;
  let called = false;
  const accessor = Object.defineProperty({}, 'key', { enumerable: true, get() { called = true; return 1; } });
  const array = Object.defineProperty([], '0', { enumerable: true, get() { called = true; return 1; } });
  for (const value of [cycle, NaN, Infinity, 9007199254740992, new Date(), undefined, () => {}, accessor, array]) assert.throws(() => assertJson(value), { code: 'inputInvalid' });
  assert.equal(called, false);
  assert.equal(canonicalJson({ z: 1, a: '2' }), '{"a":"2","z":1}');
});

function pair() { return { host: new ProtocolSession('host', correlation, pin), worker: new ProtocolSession('worker', correlation, pin) }; }
function ready(pair) {
  pair.host.receive(pair.worker.send('hello', { ...pin, features: [] }));
  pair.worker.receive(pair.host.send('ready', { features: [] }));
}
function start(pair) {
  ready(pair);
  pair.worker.receive(pair.host.send('invoke', { operation: 'echo', input: { sourceId: '9223372036854775807' } }));
}

test('handshake gates business input; matched pins complete one invocation with string IDs intact', () => {
  const peers = pair();
  assert.throws(() => peers.host.send('invoke', { operation: 'echo', input: {} }), { code: 'protocolViolation' });
  start(peers);
  const response = peers.host.receive(peers.worker.send('result', { output: { sourceId: '9223372036854775807' } }));
  assert.equal(response.payload.output.sourceId, '9223372036854775807');
  assert.equal(peers.host.state, 'terminal');
  assert.throws(() => peers.worker.send('result', { output: {} }), { code: 'protocolViolation' });
});

test('protocol, package, bootstrap runtime and operation mismatches fail before ready', () => {
  for (const change of [m => { m.protocol = 'xhy-bus/2'; }, m => { m.payload.packageDigest = 'c'.repeat(64); }, m => { m.payload.runtime.sha256 = 'c'.repeat(64); }, m => { m.payload.operations = ['other']; }]) {
    const peers = pair(), hello = structuredClone(peers.worker.send('hello', { ...pin, features: [] })); change(hello);
    assert.throws(() => peers.host.receive(hello), { code: 'protocolMismatch' });
    assert.equal(peers.host.state, 'new');
    assert.throws(() => peers.host.send('invoke', { operation: 'echo', input: {} }), { code: 'protocolViolation' });
  }
});

test('foreign run, old attempt, duplicate and out-of-order sequences cannot advance state', () => {
  for (const field of ['runId', 'invocationId', 'attemptId', 'sequence']) {
    const peers = pair(), hello = structuredClone(peers.worker.send('hello', { ...pin, features: [] }));
    hello[field] = field === 'sequence' ? 2 : 'old';
    assert.throws(() => peers.host.receive(hello), { code: 'protocolViolation' }); assert.equal(peers.host.state, 'new');
  }
  const peers = pair(), hello = peers.worker.send('hello', { ...pin, features: [] }); peers.host.receive(hello);
  assert.throws(() => peers.host.receive(hello), { code: 'protocolViolation' });
});

test('wrong direction, unknown required message and invalid progress are rejected', () => {
  const peers = pair(); start(peers);
  assert.throws(() => peers.host.send('result', { output: {} }), { code: 'protocolViolation' });
  assert.throws(() => peers.worker.send('progress', { completed: 2, total: 1 }), { code: 'protocolViolation' });
  const value = { ...correlation, protocol: 'xhy-bus/1', sequence: 2, type: 'invented', payload: {} };
  assert.throws(() => peers.host.receive(value), { code: 'protocolViolation' });
});

test('cooperative cancellation has its own terminal message and no implied external rollback', () => {
  const peers = pair(); start(peers);
  peers.worker.receive(peers.host.send('cancel', { reason: 'test' }));
  peers.host.receive(peers.worker.send('cancelled', { reason: 'test' }));
  assert.equal(peers.host.state, 'terminal'); assert.equal(peers.worker.state, 'terminal');
});

test('settled requests still consume the per-attempt replay and memory budget', () => {
  const peers = pair();
  peers.host.receive(peers.worker.send('hello', { ...pin, features: [...FEATURES] }));
  peers.worker.receive(peers.host.send('ready', { features: [...FEATURES] }));
  peers.worker.receive(peers.host.send('invoke', { operation: 'echo', input: {}, services: [{ serviceHandle: 'read', interface: 'test.read/v1', operation: 'read', effect: 'none' }] }));
  for (let i = 0; i < MAX_REQUESTS; i++) {
    const requestId = 'request-' + i;
    peers.host.receive(peers.worker.send('service.request', { requestId, serviceHandle: 'read', input: null }));
    peers.worker.receive(peers.host.send('service.response', { requestId, status: 'ok', output: null }));
  }
  assert.equal(peers.host.snapshot.pendingRequests, 0);
  assert.throws(() => peers.worker.send('service.request', { requestId: 'overflow', serviceHandle: 'read', input: null }), { code: 'protocolViolation' });
});

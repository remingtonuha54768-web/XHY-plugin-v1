import fs from 'node:fs';
import assert from 'node:assert/strict';
import { ProtocolSession } from '../dist/packages/protocol/session.js';
import { encodeFrame, FrameDecoder } from '../dist/packages/protocol/ndjson.js';

export const vectors = JSON.parse(fs.readFileSync(new URL('../contracts/protocol-vectors.json', import.meta.url), 'utf8'));
export function runSessionVector(vector) {
  const peers = Object.fromEntries(['host', 'worker'].map(role => [role, new ProtocolSession(role, vectors.correlation, vectors.pin)]));
  for (const step of vector.steps) {
    if (step.inject) {
      const peer = peers[step.inject.receiver], before = peer.snapshot;
      assert.throws(() => peer.receive(step.inject.message), { code: step.reject }, vector.name);
      assert.deepEqual(peer.snapshot, before); continue;
    }
    const sender = peers[step.sender], receiver = peers[step.sender === 'worker' ? 'host' : 'worker'];
    if (step.reject) {
      const before = [sender.snapshot, receiver.snapshot];
      assert.throws(() => sender.send(step.type, step.payload), { code: step.reject }, vector.name);
      const raw = { ...vectors.correlation, protocol: 'xhy-bus/1', sequence: receiver.snapshot.received + 1, type: step.type, payload: step.payload };
      assert.throws(() => receiver.receive(raw), { code: step.reject }, vector.name);
      assert.deepEqual([sender.snapshot, receiver.snapshot], before); continue;
    }
    const decoder = new FrameDecoder();
    decoder.push(encodeFrame(sender.send(step.type, step.payload)), value => receiver.receive(value)); decoder.finish();
  }
  return { name: vector.name, host: peers.host.snapshot, worker: peers.worker.snapshot };
}

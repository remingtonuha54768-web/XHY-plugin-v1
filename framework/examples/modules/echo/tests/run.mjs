import assert from 'node:assert/strict';
import { echo } from '../src/worker.mjs';
assert.deepEqual(echo({ text: 'hello', sourceId: '9223372036854775807' }, { prefix: 'demo:' }), {
  text: 'demo:hello', sourceId: '9223372036854775807',
});

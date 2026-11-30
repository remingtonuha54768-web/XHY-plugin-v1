import assert from 'node:assert/strict';
import { preparePilotRequest } from './policy.mjs';
import { query } from './worker.mjs';

assert.equal(typeof query, 'function');
assert.throws(() => preparePilotRequest({ args: { contractId: 'unregistered', method: 'get', path: '/unknown', params: {} } }), {
  code: 'identityDenied',
});
console.log(JSON.stringify({ selftest: 'ok', module: 'verified-read', operations: 1 }));

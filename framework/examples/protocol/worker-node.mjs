// Synthetic protocol fixture only. No production credentials, network or descendant processes.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { ProtocolSession, FEATURES } from '../../dist/packages/protocol/session.js';
import { WorkerClient, Cancelled } from '../../dist/packages/sdk-node/client.js';
import { FrameworkError } from '../../dist/packages/protocol/errors.js';

const boot = JSON.parse(process.argv[2]);
const client = new WorkerClient(new ProtocolSession('worker', boot.correlation, boot.pin), process.stdin, process.stdout);
try {
  const invocation = await client.start(FEATURES, FEATURES);
  if (boot.mode === 'malformed') { process.stdout.write('{invalid}\n'); }
  else if (boot.mode === 'old-attempt') {
    process.stdout.write(JSON.stringify({ ...boot.correlation, attemptId: 'retired', protocol: 'xhy-bus/1', sequence: 2, type: 'progress', payload: { completed: 1, total: 1 } }) + '\n');
  } else if (boot.mode === 'error') { throw Error('secret-token-from-synthetic-worker'); }
  else if (['unknown', 'cancel'].includes(boot.mode)) {
    await client.service('write-1', { intent: 'synthetic-only' }, 'effect-1');
    throw Error('Expected error or cancellation');
  } else {
    const input = invocation.input;
    if (typeof input.text !== 'string' || typeof input.sourceId !== 'string') throw new FrameworkError('inputInvalid', 'Expected string input', 'invoke');
    const response = await client.service('read-1', input), output = response.output;
    const bytes = Buffer.from(output.text + '\n' + output.sourceId + '\n', 'utf8');
    fs.mkdirSync('stage'); fs.writeFileSync('stage/output.txt', bytes, { flag: 'wx' });
    const artifact = await client.artifact({ path: 'stage/output.txt', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), mediaType: 'text/plain' });
    await client.progress(1, 1); await client.result(output, [artifact]);
  }
} catch (error) {
  if (error instanceof Cancelled) await client.cancelled('synthetic cancellation');
  else await client.error(error);
} finally { client.close(); process.stdin.pause(); }

import fs from 'node:fs';
import { createHash } from 'node:crypto';

// This fixture only calls the explicitly granted local fake service. It has no business transport.
export async function write(input, config, context) {
  await context.progress(1, 2);
  try { await context.service('synthetic-write', input, 'write-1'); }
  catch (error) { if (!config.ignoreEffectError) throw error; } // Host receipts remain authoritative even if a module ignores errors.
  const output = { text: input.text.toUpperCase(), sourceId: input.sourceId };
  const bytes = Buffer.from(output.text + '\n' + output.sourceId + '\n');
  fs.writeFileSync('output.txt', bytes, { flag: 'wx' });
  await context.artifact({ path: 'output.txt', sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, mediaType: 'text/plain' });
  await context.progress(2, 2); return output;
}

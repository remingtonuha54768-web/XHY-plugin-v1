import fs from 'node:fs';
import { createHash } from 'node:crypto';
export async function transform(input, config, context) {
  await context.progress(1, 2);
  if (config.delayMs) await new Promise(resolve => setTimeout(resolve, config.delayMs));
  if (config.fail) throw Error('synthetic-workflow-failure');
  const output = { text: (config.prefix ?? '') + input.text.toUpperCase(), sourceId: input.sourceId };
  const bytes = Buffer.from(output.text + '\n' + output.sourceId + '\n'); fs.writeFileSync('output.txt', bytes, { flag: 'wx' });
  await context.artifact({ path: 'output.txt', sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, mediaType: 'text/plain' });
  await context.progress(2, 2); return output;
}

import fs from 'node:fs';
import { createHash } from 'node:crypto';
export async function read(input, config, context) {
  await context.progress(1, 3);
  if (config.delayMs) await new Promise(resolve => setTimeout(resolve, config.delayMs));
  const handle = name => context.services.find(s => s.interface === name).serviceHandle;
  let result;
  try {
    const principal = (await context.service(handle('synthetic.identity/v1'), {})).output;
    await context.progress(2, 3);
    result = (await context.service(handle('synthetic.request/v1'), input)).output;
    if (principal.tenantId !== result.tenantId || principal.subjectId !== result.subjectId) throw Error('scope mismatch');
  } catch (error) {
    if (!config.ignoreServiceError) throw error;
    result = { tenantId: 'fake', subjectId: 'fake', key: input.key, value: 'ignored error' };
  }
  const content = Buffer.from([result.tenantId, result.subjectId, result.key, result.value, ''].join('\n'));
  fs.writeFileSync('read.txt', content, { flag: 'wx' });
  await context.artifact({ path: 'read.txt', sha256: createHash('sha256').update(content).digest('hex'), bytes: content.length, mediaType: 'text/plain' });
  await context.progress(3, 3); return result;
}

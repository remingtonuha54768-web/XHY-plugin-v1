// Fault injection lives only in this explicit synthetic package; never in the production launcher.
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function run(input, config, context) {
  if (input.mode !== 'wait' && input.delayMs) await pause(input.delayMs);
  await context.progress(1, 2);
  if (['effect', 'ignore-effect-error', 'effect-twice'].includes(input.mode)) {
    try { await context.service('synthetic-write', { text: input.text, sourceId: input.sourceId }, 'write-1'); }
    catch (error) { if (input.mode !== 'ignore-effect-error') throw error; }
    if (input.mode === 'effect-twice') await context.service('synthetic-write', { text: input.text, sourceId: input.sourceId }, 'write-2');
  }
  if (input.mode === 'throw') throw Error('synthetic-private-error');
  if (input.mode === 'exit') process.exit(7);
  if (input.mode === 'abort') process.abort();
  if (input.mode === 'hang') { while (true) {} }
  if (input.mode === 'wait') await pause(input.delayMs ?? 3000);
  if (input.mode === 'cooperate') await new Promise(resolve => context.signal.addEventListener('abort', resolve, { once: true }));
  if (input.mode === 'stderr') { for (let i = 0; i < 32; i++) fs.writeSync(2, Buffer.alloc(4096, 120)); await pause(1000); }
  if (input.mode === 'malformed') { fs.writeSync(1, '{bad}\n'); await pause(1000); }
  if (input.mode === 'oversize') { fs.writeSync(1, Buffer.alloc(1024 * 1024 + 1, 120)); await pause(1000); }
  if (input.mode === 'invalid-output') return { wrong: true };
  if (['children', 'child-crash', 'process-limit'].includes(input.mode)) {
    fs.writeFileSync('children.txt', process.pid + '\n');
    const leaf = "require('fs').appendFileSync('children.txt',process.pid+'\\n');setInterval(()=>{},1000)";
    const branch = "require('fs').appendFileSync('children.txt',process.pid+'\\n');require('child_process').spawn(process.execPath,['-e'," + JSON.stringify(leaf) + "],{stdio:'ignore',windowsHide:true});setInterval(()=>{},1000)";
    const children = [spawn(process.execPath, ['-e', branch], { stdio: 'ignore', windowsHide: true }), spawn(process.execPath, ['-e', leaf], { stdio: 'ignore', detached: true, windowsHide: true })];
    children.forEach(child => child.on('error', () => {}));
    if (input.mode === 'process-limit') await pause(3000);
    else {
      const end = Date.now() + 2000;
      while (fs.readFileSync('children.txt', 'utf8').trim().split('\n').length < 4 && Date.now() < end) await pause(20);
      await context.progress(2, 3);
      if (input.mode === 'child-crash') process.abort();
      await pause(10000);
    }
  }
  if (input.mode === 'environment') {
    const forbidden = ['XHY_TEST_SECRET', 'NODE_OPTIONS', 'NODE_PATH', 'PYTHONPATH'];
    if (forbidden.some(key => process.env[key])) throw Error('Inherited environment');
  }
  const output = { text: input.text.toUpperCase(), sourceId: input.sourceId };
  const bytes = Buffer.from(output.text + '\n' + output.sourceId + '\n');
  fs.writeFileSync('output.txt', bytes, { flag: 'wx' });
  await context.artifact({ path: 'output.txt', sha256: input.mode === 'artifact-mismatch' ? '0'.repeat(64) : createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, mediaType: 'text/plain' });
  await context.progress(2, 2);
  return output;
}

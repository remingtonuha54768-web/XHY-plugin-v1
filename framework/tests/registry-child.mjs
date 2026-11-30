import fs from 'node:fs';
import path from 'node:path';
import { ModuleStore } from '../dist/packages/registry/store.js';
import { withStoreLock } from '../dist/packages/registry/storage.js';
import { diagnostic } from '../dist/packages/protocol/errors.js';

const [mode, store, source] = process.argv.slice(2);
if (mode === 'hold') {
  withStoreLock(store, () => { fs.writeSync(1, 'ready\n'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000); });
} else {
  if (['before-commit', 'after-commit'].includes(mode)) {
    const rename = fs.renameSync;
    // Fault at the real filesystem commit boundary, within this disposable test process only.
    fs.renameSync = (from, to) => {
      if (path.basename(to) !== 'catalog.json') return rename(from, to);
      if (mode === 'before-commit') process.exit(41);
      rename(from, to); process.exit(42);
    };
  }
  try { console.log(JSON.stringify(new ModuleStore(store).install(source))); }
  catch (error) { console.log(JSON.stringify(diagnostic(error))); process.exitCode = 1; }
}

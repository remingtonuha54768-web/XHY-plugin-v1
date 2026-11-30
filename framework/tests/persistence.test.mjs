import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { root, temporary } from './helpers.mjs';
import { Journal, readJournal, projectJournal } from '../dist/packages/persistence/journal.js';
import { acquireLease } from '../dist/packages/persistence/lease.js';
import { commitArtifact, verifyArtifacts } from '../dist/packages/persistence/artifacts.js';
const binding = () => ({ taskId: randomUUID(), planDigest: 'a'.repeat(64) });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

test('F3 journal is authoritative, chained, task-bound and ignores disposable snapshots', t => {
  const directory = temporary(t), pin = binding(), journal = new Journal(directory, pin);
  journal.append('task.accepted', { submissionId: 'submission', requestDigest: 'b'.repeat(64) });
  journal.append('state.recorded', { state: { ...pin, status: 'failed', cleanupStatus: 'verified' } });
  journal.close();
  fs.writeFileSync(path.join(directory, 'state.json'), JSON.stringify({ status: 'completed', output: 'false-success' }));
  const read = readJournal(directory, pin);
  assert.equal(projectJournal(read.events).status, 'failed'); assert.equal(read.tail.length, 0);
  assert.equal(read.events[1].previousHash, read.events[0].eventHash);
  assert.throws(() => readJournal(directory, binding()), e => e.code === 'journalCorrupt');
  const file = path.join(directory, 'journal/events.jsonl');
  const original = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, original.replace('submission', 'corruption'));
  assert.throws(() => new Journal(directory, pin, true), e => e.code === 'journalCorrupt');
  assert.equal(fs.readFileSync(file, 'utf8'), original.replace('submission', 'corruption'));
});

test('F3 incomplete trailing frame is quarantined before truncation, never skipped in the middle', t => {
  const directory = temporary(t), pin = binding(), journal = new Journal(directory, pin);
  journal.append('task.accepted', {}); journal.close();
  const file = path.join(directory, 'journal/events.jsonl'), fragment = Buffer.from('{"effect.authorized":');
  fs.appendFileSync(file, fragment);
  assert.throws(() => new Journal(directory, pin), e => e.code === 'journalCorrupt');
  assert.equal(readJournal(directory, pin).tail.length, fragment.length);
  const recovered = new Journal(directory, pin, true);
  assert.equal(recovered.events.at(-1).type, 'tail.quarantined');
  assert.deepEqual(fs.readFileSync(path.join(directory, recovered.events.at(-1).payload.evidence)), fragment);
  recovered.close(); assert.equal(readJournal(directory, pin).tail.length, 0);
  fs.appendFileSync(file, '{broken}\n');
  assert.throws(() => new Journal(directory, pin, true), e => e.code === 'journalCorrupt');
});

test('F3 failed fsync has no acknowledgement and fences further writes on the same journal', t => {
  const directory = temporary(t), pin = binding(), journal = new Journal(directory, pin);
  const original = fs.fsyncSync;
  try {
    fs.fsyncSync = () => { const error = Error('synthetic shared storage unavailable'); error.code = 'EIO'; throw error; };
    assert.throws(() => journal.append('task.accepted', {}), { code: 'EIO' });
    assert.equal(journal.events.length, 0);
  } finally { fs.fsyncSync = original; }
  assert.throws(() => journal.append('task.accepted', {}), e => e.code === 'journalCorrupt');
  journal.close();
});

test('F3 writer ownership is process-instance bound; live and unknown owners cannot be stolen', async t => {
  const directory = temporary(t), lock = path.join(directory, 'writer'), first = acquireLease(lock);
  assert.throws(() => acquireLease(lock, true), e => e.code === 'storeBusy');
  first.release(); assert.throws(() => first.assert(), e => e.code === 'storeBusy');
  const moduleUrl = pathToFileURL(path.join(root, 'dist/packages/persistence/lease.js')).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e', `import {acquireLease} from ${JSON.stringify(moduleUrl)}; acquireLease(${JSON.stringify(lock)}); console.log('ready'); setInterval(()=>{},1000);`], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = new Promise(resolve => child.once('close', resolve)); t.after(() => child.kill());
  await new Promise((resolve, reject) => { child.stdout.once('data', resolve); child.once('error', reject); child.once('exit', () => reject(Error('Lease child exited before ready'))); });
  assert.throws(() => acquireLease(lock, true), e => e.code === 'storeBusy');
  child.kill(); await closed;
  assert.throws(() => acquireLease(lock), e => e.code === 'storeBusy');
  const recovered = acquireLease(lock, true); recovered.release();
  assert.ok(fs.readdirSync(directory).some(n => n.startsWith('writer.abandoned-')));
  const unknown = acquireLease(lock); const ownerFile = path.join(lock, 'owner.json');
  const owner = JSON.parse(fs.readFileSync(ownerFile)); fs.writeFileSync(ownerFile, JSON.stringify({ ...owner, host: 'another-host' }));
  assert.throws(() => acquireLease(lock, true), e => e.code === 'storeBusy');
  fs.writeFileSync(ownerFile, JSON.stringify(owner)); unknown.release(); await delay(30);
});

test('F3 artifact commit freezes separate bytes; orphan, hardlink and changed bytes never publish', t => {
  const directory = temporary(t), pin = binding();
  for (const name of ['work', 'artifacts']) fs.mkdirSync(path.join(directory, name));
  const journal = new Journal(directory, pin), source = path.join(directory, 'work/output.txt'), bytes = Buffer.from('产物\n9223372036854775807');
  fs.writeFileSync(source, bytes);
  const metadata = { requestId: 'artifact-request', path: 'output.txt', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), mediaType: 'text/plain' };
  fs.linkSync(source, path.join(directory, 'work/hardlink'));
  assert.throws(() => commitArtifact(journal, 'attempt', metadata), e => e.code === 'artifactInvalid');
  fs.unlinkSync(path.join(directory, 'work/hardlink'));
  const read = fs.readSync; let grew = false;
  try {
    fs.readSync = (...args) => { if (!grew) { grew = true; fs.appendFileSync(source, Buffer.alloc(1024 * 1024)); } return read(...args); };
    assert.throws(() => commitArtifact(journal, 'attempt', metadata), e => e.code === 'artifactInvalid');
  } finally { fs.readSync = read; fs.writeFileSync(source, bytes); }
  const ref = commitArtifact(journal, 'attempt', metadata);
  fs.writeFileSync(source, 'worker changed its copy');
  assert.deepEqual(verifyArtifacts(directory, journal.events), [ref]);
  fs.writeFileSync(path.join(directory, 'artifacts', ref.artifactId), Buffer.alloc(bytes.length));
  assert.throws(() => verifyArtifacts(directory, journal.events), e => e.code === 'artifactInvalid'); journal.close();
  const orphanDirectory = path.join(directory, 'orphan'); fs.mkdirSync(orphanDirectory);
  for (const name of ['work', 'artifacts']) fs.mkdirSync(path.join(orphanDirectory, name));
  fs.writeFileSync(path.join(orphanDirectory, 'work/output.txt'), bytes);
  const orphan = new Journal(orphanDirectory, binding());
  orphan.append = () => { throw Error('synthetic journal storage failure after artifact fsync'); };
  assert.throws(() => commitArtifact(orphan, 'attempt', metadata), /storage failure/);
  assert.equal(fs.existsSync(path.join(orphanDirectory, 'artifacts/artifact-1')), true);
  assert.deepEqual(verifyArtifacts(orphanDirectory, orphan.events), []); orphan.close();
});

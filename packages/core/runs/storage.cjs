'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const {hash, parseJson} = require('../values.cjs');
function error(code, message) { return Object.assign(Error(message), {code}); }
function safeDirectory(directory, create = false) {
  const full = path.resolve(directory);
  const parent = fs.realpathSync(path.dirname(full));
  for (const p of [full, parent]) if (p.split(/[\\/]/).some(v => ['.git', '.private'].includes(v.toLowerCase()))) throw error('INVALID_INPUT', '任务目录不能位于凭证或 Git 目录');
  if (create) fs.mkdirSync(full); // Exclusive: never overwrite/reuse another run.
  const actual = fs.realpathSync(full);
  if (actual !== full && process.platform !== 'win32') throw error('INVALID_INPUT', '任务目录不能是链接');
  if (fs.lstatSync(full).isSymbolicLink()) throw error('INVALID_INPUT', '任务目录不能是链接');
  return actual;
}
function read(file) {
  if (fs.lstatSync(file).isSymbolicLink()) throw error('RUN_CORRUPT', '任务文件不能是链接');
  return parseJson(fs.readFileSync(file, 'utf8'));
}
function writeNew(file, value) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value, null, 2)); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}
function replace(file, value) {
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw error('RUN_CORRUPT', '不能替换链接');
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  writeNew(tmp, value);
  fs.renameSync(tmp, file);
}
function openRun(directory, capabilityId = 'album.create') {
  const dir = safeDirectory(directory), plan = read(path.join(dir, 'plan.json'));
  const {planHash, ...body} = plan;
  if (plan.schemaVersion !== 1 || plan.capabilityId !== capabilityId || hash(body) !== planHash ||
    !Array.isArray(plan.records) || !plan.records.length || !Array.isArray(plan.steps) || !plan.steps.length) {
    throw error('RUN_CORRUPT', '计划结构或摘要不符');
  }
  const journal = path.join(dir, 'events.jsonl');
  if (fs.lstatSync(journal).isSymbolicLink()) throw error('RUN_CORRUPT', '事件文件不能是链接');
  const text = fs.readFileSync(journal, 'utf8');
  if (!text.endsWith('\n')) throw error('RUN_CORRUPT', '事件尾部不完整；保留文件等待核对，不恢复发送');
  let seq = 0, previous = null, state;
  for (const line of text.trimEnd().split('\n')) {
    const event = parseJson(line), {eventHash, ...content} = event;
    if (event.seq !== ++seq || event.previous !== previous || event.planHash !== planHash || hash(content) !== eventHash) {
      throw error('RUN_CORRUPT', '事件序号或摘要链不符');
    }
    if (!event.state || !Array.isArray(event.state.steps) || event.state.steps.length !== plan.steps.length ||
      event.state.steps.some((s, i) => s.stepId !== plan.steps[i].stepId ||
        !['planned', 'dispatching', 'accepted', 'unknown', 'verified', 'rejected'].includes(s.status))) throw error('RUN_CORRUPT', '步骤状态结构不符');
    state = event.state; previous = eventHash;
  }
  if (!state) throw error('RUN_CORRUPT', '任务没有初始化事件');
  return {
    dir, plan, get state() { return state; },
    save(next, kind) {
      const event = {seq: seq + 1, previous, planHash, kind, time: new Date().toISOString(), state: next};
      const eventHash = hash(event);
      const fd = fs.openSync(journal, 'a');
      try { fs.writeSync(fd, JSON.stringify({...event, eventHash}) + '\n'); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      seq++; previous = eventHash; state = structuredClone(next);
      // Journal is authoritative; a failed snapshot never makes an accepted receipt disappear.
      try { replace(path.join(dir, 'state.json'), state); }
      catch { /* The fsynced journal is authoritative; next status rebuilds without this cache. */ }
    }
  };
}
function createRun(directory, body, state) {
  const dir = safeDirectory(directory, true), plan = {...body, planHash: hash(body)};
  writeNew(path.join(dir, 'plan.json'), plan);
  const event = {seq: 1, previous: null, planHash: plan.planHash, kind: 'preview',
    time: new Date().toISOString(), state};
  const fd = fs.openSync(path.join(dir, 'events.jsonl'), 'wx', 0o600);
  try { fs.writeSync(fd, JSON.stringify({...event, eventHash: hash(event)}) + '\n'); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  replace(path.join(dir, 'state.json'), state);
  return openRun(dir, body.capabilityId);
}
module.exports = {read, writeNew, replace, safeDirectory, createRun, openRun, error};

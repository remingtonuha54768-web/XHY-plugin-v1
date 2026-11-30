import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Include from '@deepseek-ai/cordis-plugin-include';
import { createPlatformHost } from '../dist/packages/composition/host.js';
import { compositionDemo, demoCatalog } from '../dist/packages/testkit/demo.js';
import { newProbe } from '../dist/packages/testkit/services.js';
import { temporary } from './helpers.mjs';

test('actual Loader activates the same consumer with two providers and disposes owned resources', async () => {
  const result = await compositionDemo();
  assert.equal(result.waitingForProvider, true);
  assert.equal(result.first, 'A:hello'); assert.equal(result.second, 'B:hello');
  assert.equal(result.waitingAfterRemoval, true); assert.equal(result.released, true);
  assert.deepEqual(result.probe, { timers: 0, subscriptions: 0, starts: 2, stops: 2, events: 1 });
});

test('partial platform initialization failure cleans effects and leaves another provider usable', async t => {
  const probe = newProbe(), host = await createPlatformHost(demoCatalog, ctx => ctx.provide('demoProbe', probe));
  t.after(() => host.close());
  await host.load('consumer');
  await assert.rejects(() => host.load('provider-a', { failDuringInit: true }), { code: 'dependencyUnavailable' });
  assert.equal(host.state('provider-a'), 3); // Cordis FAILED, no success inference from loader.await().
  assert.equal(probe.timers, 0); assert.equal(probe.subscriptions, 0);
  assert.equal(host.ctx.get('demoConsumer'), undefined);
  await host.load('provider-b');
  assert.equal(host.ctx.get('demoConsumer').echo('ok'), 'B:ok');
});

test('repeated enable/disable has no duplicate subscriptions; separate contexts keep bindings apart', async t => {
  const probe = newProbe(), otherProbe = newProbe();
  const host = await createPlatformHost(demoCatalog, ctx => ctx.provide('demoProbe', probe));
  const other = await createPlatformHost(demoCatalog, ctx => ctx.provide('demoProbe', otherProbe));
  t.after(async () => { await host.close(); await other.close(); });
  await host.load('consumer'); await other.load('provider-b', { prefix: 'other:' }); await other.load('consumer');
  for (let i = 0; i < 3; i++) {
    await host.load('provider-a'); host.ctx.emit('demo/pulse');
    assert.equal(probe.subscriptions, 1); assert.equal(probe.timers, 1);
    await host.unload('provider-a'); assert.equal(probe.subscriptions, 0); assert.equal(probe.timers, 0);
    assert.equal(other.ctx.get('demoConsumer').echo('ok'), 'other:ok');
  }
  assert.equal(probe.events, 3); assert.equal(otherProbe.events, 0);
  await assert.rejects(() => host.load('unregistered-business-module'), { code: 'inputInvalid' });
});

test('published Include reads a trusted JSON fixture through real Loader and tears it down', async t => {
  const directory = temporary(t), config = path.join(directory, 'plugins.json');
  const probe = newProbe();
  fs.writeFileSync(config, JSON.stringify([
    { id: 'consumer', name: demoCatalog.find(item => item.id === 'consumer').url },
    { id: 'provider', name: demoCatalog.find(item => item.id === 'provider-a').url, config: { prefix: 'include:' } },
  ]));
  const host = await createPlatformHost([], ctx => ctx.provide('demoProbe', probe));
  try {
    await host.ctx.plugin(Include, { path: pathToFileURL(config).href }); await host.settle();
    assert.equal(host.ctx.get('demoConsumer').echo('ok'), 'include:ok');
  } finally { await host.close(); }
  assert.equal(probe.timers, 0); assert.equal(probe.subscriptions, 0); assert.equal(probe.starts, probe.stops);
});

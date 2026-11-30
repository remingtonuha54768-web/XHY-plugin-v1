import type { Context } from '@deepseek-ai/cordis';
import './services.js';

export const inject = ['demoProbe'];
export function apply(ctx: Context, config: { prefix?: string; failDuringInit?: boolean }) {
  const probe = ctx.demoProbe;
  ctx.effect(() => {
    const timer = setInterval(() => {}, 60_000);
    timer.unref(); probe.timers++;
    return () => { clearInterval(timer); probe.timers--; };
  });
  ctx.effect(() => {
    probe.subscriptions++;
    const off = ctx.on('demo/pulse', () => { probe.events++; });
    return () => { off(); probe.subscriptions--; };
  });
  if (config.failDuringInit) throw new Error('synthetic initialization failure');
  ctx.provide('demoEcho', { echo: text => (config.prefix ?? 'A:') + text });
}

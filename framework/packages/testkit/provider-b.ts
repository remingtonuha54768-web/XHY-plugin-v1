import type { Context } from '@deepseek-ai/cordis';
import './services.js';

export function apply(ctx: Context, config: { prefix?: string }) {
  ctx.provide('demoEcho', { echo: text => (config.prefix ?? 'B:') + text });
}

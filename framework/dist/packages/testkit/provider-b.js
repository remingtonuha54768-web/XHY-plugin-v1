import './services.js';
export function apply(ctx, config) {
    ctx.provide('demoEcho', { echo: text => (config.prefix ?? 'B:') + text });
}

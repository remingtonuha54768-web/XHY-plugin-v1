import './services.js';
export const inject = ['demoEcho', 'demoProbe'];
export function apply(ctx) {
    const probe = ctx.demoProbe;
    ctx.effect(() => { probe.starts++; return () => { probe.stops++; }; });
    ctx.provide('demoConsumer', { echo: text => ctx.demoEcho.echo(text) });
}

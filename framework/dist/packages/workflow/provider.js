import { runWorkflow } from './index.js';
export function apply(ctx) { ctx.provide('workflowEngine', { run: runWorkflow }); }

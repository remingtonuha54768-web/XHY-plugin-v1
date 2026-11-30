import type { Context } from '@deepseek-ai/cordis';
import { runWorkflow } from './index.js';
declare module '@deepseek-ai/cordis' { interface Context { workflowEngine: { run: typeof runWorkflow } } }
export function apply(ctx: Context) { ctx.provide('workflowEngine', { run: runWorkflow }); }

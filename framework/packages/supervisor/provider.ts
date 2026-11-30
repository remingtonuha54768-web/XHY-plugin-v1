import type { Context } from '@deepseek-ai/cordis';
import { runTask } from './run.js';
import '../services/provider.js';
declare module '@deepseek-ai/cordis' { interface Context { taskSupervisor: { run(directory: string): ReturnType<typeof runTask> } } }
export const inject = ['serviceBroker'];
export function apply(ctx: Context) { ctx.provide('taskSupervisor', { run: directory => runTask(directory, ctx.serviceBroker) }); }

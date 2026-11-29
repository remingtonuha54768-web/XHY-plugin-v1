import { runTask } from './run.js';
import '../services/provider.js';
export const inject = ['serviceBroker'];
export function apply(ctx) { ctx.provide('taskSupervisor', { run: directory => runTask(directory, ctx.serviceBroker) }); }

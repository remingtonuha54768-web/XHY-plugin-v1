import type { Journal } from '../persistence/journal.js';
import type { TaskPlan } from './types.js';
/** Query only the frozen read contract for an authorized effect. Neither a worker nor a write service is started. */
export declare function reconcileInvoiceWrite(plan: TaskPlan, journal: Journal): Promise<number>;

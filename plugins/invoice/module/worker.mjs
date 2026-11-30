// Native isolated invoice operations use host service grants.
import * as h_0 from './handlers/invoice-detail/worker.mjs';
import * as h_1 from './handlers/invoice-orders/worker.mjs';
import * as h_2 from './handlers/invoice-orders-export/worker.mjs';

async function op_0(input, config, context) { return h_0.detail(input, config, context); }
async function op_1(input, config, context) { return h_1.list(input, config, context); }
async function op_2(input, config, context) { return h_2.run(input, config, context); }

export { op_0 as "detail", op_1 as "orders.list", op_2 as "orders.export" };
export {
  preview as "orders.mark-invoiced.preview",
  mark as "orders.mark-invoiced",
} from './handlers/invoice-mark-invoiced/worker.mjs';

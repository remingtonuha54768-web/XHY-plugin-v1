// Native isolated domain plugin worker for "member@2.0.0" (40 operations: 16 read / 24 write; 37 association / 3 super).
import * as h_0 from './handlers/member-applications/worker.mjs';
import * as h_1 from './handlers/member-batch-allocate-admin/worker.mjs';
import * as h_2 from './handlers/member-batch-depart/worker.mjs';
import * as h_3 from './handlers/member-batch-expire/worker.mjs';
import * as h_4 from './handlers/member-batch-member-no/worker.mjs';
import * as h_5 from './handlers/member-batch-payed-to/worker.mjs';
import * as h_6 from './handlers/member-create/worker.mjs';
import * as h_7 from './handlers/member-depart/worker.mjs';
import * as h_8 from './handlers/member-export/worker.mjs';
import * as h_9 from './handlers/member-fees-import/worker.mjs';
import * as h_10 from './handlers/member-fees-inspect/worker.mjs';
import * as h_11 from './handlers/member-fields-list/worker.mjs';
import * as h_12 from './handlers/member-fields-update/worker.mjs';
import * as h_13 from './handlers/member-follow-create/worker.mjs';
import * as h_14 from './handlers/member-follow-delete/worker.mjs';
import * as h_15 from './handlers/member-follow-types/worker.mjs';
import * as h_16 from './handlers/member-follow-update/worker.mjs';
import * as h_17 from './handlers/member-follows/worker.mjs';
import * as h_18 from './handlers/member-import/worker.mjs';
import * as h_19 from './handlers/member-inspect/worker.mjs';
import * as h_20 from './handlers/member-list/worker.mjs';
import * as h_21 from './handlers/member-offer-batch-depart/worker.mjs';
import * as h_22 from './handlers/member-offer-delete/worker.mjs';
import * as h_23 from './handlers/member-offer-depart/worker.mjs';
import * as h_24 from './handlers/member-offer-detail/worker.mjs';
import * as h_25 from './handlers/member-offer-quick-create/worker.mjs';
import * as h_26 from './handlers/member-offer-transfer/worker.mjs';
import * as h_27 from './handlers/member-offers/worker.mjs';
import * as h_28 from './handlers/member-regions/worker.mjs';
import * as h_29 from './handlers/member-tags-list/worker.mjs';
import * as h_30 from './handlers/member-tags-update/worker.mjs';
import * as h_31 from './handlers/member-field-pool/worker.mjs';
import * as h_32 from './handlers/member-expert-form/worker.mjs';

async function op_0(input, config, context) { return h_0.list(input, config, context); }
async function op_1(input, config, context) { return h_0.detail(input, config, context); }
async function op_2(input, config, context) { return h_0.audit(input, config, context); }
async function op_3(input, config, context) { return h_1.allocate(input, config, context); }
async function op_4(input, config, context) { return h_2.depart(input, config, context); }
async function op_5(input, config, context) { return h_3.update(input, config, context); }
async function op_6(input, config, context) { return h_4.generate(input, config, context); }
async function op_7(input, config, context) { return h_5.update(input, config, context); }
async function op_8(input, config, context) { return h_6.create(input, config, context); }
async function op_9(input, config, context) { return h_7.depart(input, config, context); }
async function op_10(input, config, context) { return h_8.run(input, config, context); }
async function op_11(input, config, context) { return h_9.run(input, config, context); }
async function op_12(input, config, context) { return h_10.inspect(input, config, context); }
async function op_13(input, config, context) { return h_11.list(input, config, context); }
async function op_14(input, config, context) { return h_12.update(input, config, context); }
async function op_15(input, config, context) { return h_13.create(input, config, context); }
async function op_16(input, config, context) { return h_14.remove(input, config, context); }
async function op_17(input, config, context) { return h_15.list(input, config, context); }
async function op_18(input, config, context) { return h_16.update(input, config, context); }
async function op_19(input, config, context) { return h_17.list(input, config, context); }
async function op_20(input, config, context) { return h_18.run(input, config, context); }
async function op_21(input, config, context) { return h_19.inspect(input, config, context); }
async function op_22(input, config, context) { return h_20.list(input, config, context); }
async function op_23(input, config, context) { return h_21.depart(input, config, context); }
async function op_24(input, config, context) { return h_22.remove(input, config, context); }
async function op_25(input, config, context) { return h_23.depart(input, config, context); }
async function op_26(input, config, context) { return h_24.detail(input, config, context); }
async function op_27(input, config, context) { return h_25.create(input, config, context); }
async function op_28(input, config, context) { return h_26.transfer(input, config, context); }
async function op_29(input, config, context) { return h_27.list(input, config, context); }
async function op_30(input, config, context) { return h_28.list(input, config, context); }
async function op_31(input, config, context) { return h_29.list(input, config, context); }
async function op_32(input, config, context) { return h_30.update(input, config, context); }
async function op_33(input, config, context) { return h_31.read(input, config, context); }
async function op_34(input, config, context) { return h_31.create(input, config, context); }
async function op_35(input, config, context) { return h_31.remove(input, config, context); }
async function op_36(input, config, context) { return h_32.inspect(input, config, context); }
async function op_37(input, config, context) { return h_32.check(input, config, context); }
async function op_38(input, config, context) { return h_32.apply(input, config, context); }
async function op_39(input, config, context) { return h_32.verify(input, config, context); }

export {
  op_0 as 'applications.list',
  op_1 as 'applications.detail',
  op_2 as 'applications.audit',
  op_3 as 'batch.allocate-admin',
  op_4 as 'batch.depart',
  op_5 as 'batch.expire',
  op_6 as 'batch.member-no',
  op_7 as 'batch.payed-to',
  op_8 as 'create',
  op_9 as 'depart',
  op_10 as 'export',
  op_11 as 'fees.import',
  op_12 as 'fees.inspect',
  op_13 as 'fields.list',
  op_14 as 'fields.update',
  op_15 as 'follows.create',
  op_16 as 'follows.delete',
  op_17 as 'follows.types.list',
  op_18 as 'follows.update',
  op_19 as 'follows.list',
  op_20 as 'import',
  op_21 as 'inspect',
  op_22 as 'list',
  op_23 as 'offers.batch.depart',
  op_24 as 'offers.delete',
  op_25 as 'offers.depart',
  op_26 as 'offers.detail',
  op_27 as 'offers.quick.create',
  op_28 as 'offers.transfer',
  op_29 as 'offers.list',
  op_30 as 'regions.list',
  op_31 as 'tags.list',
  op_32 as 'tags.update',
  op_33 as 'pool.read',
  op_34 as 'pool.create',
  op_35 as 'pool.delete',
  op_36 as 'expert.inspect',
  op_37 as 'expert.check',
  op_38 as 'expert.apply',
  op_39 as 'expert.verify',
};

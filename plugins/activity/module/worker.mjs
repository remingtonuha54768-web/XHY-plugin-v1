// Native isolated domain plugin worker for "activity@2.0.0" (54 operations, zero legacy CLI dependencies).
import * as hCheckin from './handlers/activity-checkin/worker.mjs';
import * as hCreate from './handlers/activity-create/worker.mjs';
import * as hDetail from './handlers/activity-detail/worker.mjs';
import * as hList from './handlers/activity-list/worker.mjs';
import * as hParticipants from './handlers/activity-participants/worker.mjs';
import * as hPayment from './handlers/activity-payment-inspect/worker.mjs';
import * as hPrint from './handlers/activity-print-settings/worker.mjs';
import * as hAgenda from './handlers/activity-registration-agenda/worker.mjs';
import * as hAnswers from './handlers/activity-registration-answers/worker.mjs';
import * as hInspect from './handlers/activity-registration-inspect/worker.mjs';
import * as hNote from './handlers/activity-registration-note/worker.mjs';
import * as hReminder from './handlers/activity-registration-reminder/worker.mjs';
import * as hReview from './handlers/activity-registration-review/worker.mjs';
import * as hTags from './handlers/activity-registration-tags/worker.mjs';
import * as hExport from './handlers/activity-registrations-export/worker.mjs';
import * as hRemove from './handlers/activity-remove/worker.mjs';
import * as hStats from './handlers/activity-stats/worker.mjs';
import * as hUpdate from './handlers/activity-update/worker.mjs';

async function op_0(input, config, context) { return hCheckin['update'](input, config, context); }
async function op_1(input, config, context) { return hCheckin['batch-checkin'](input, config, context); }
async function op_2(input, config, context) { return hCreate['create'](input, config, context); }
async function op_3(input, config, context) { return hDetail['detail'](input, config, context); }
async function op_4(input, config, context) { return hList['list'](input, config, context); }
async function op_5(input, config, context) { return hParticipants['list'](input, config, context); }
async function op_6(input, config, context) { return hPayment['order'](input, config, context); }
async function op_7(input, config, context) { return hPayment['fees'](input, config, context); }
async function op_8(input, config, context) { return hPayment['fee-items'](input, config, context); }
async function op_9(input, config, context) { return hPrint['inspect'](input, config, context); }
async function op_10(input, config, context) { return hPrint['card-inspect'](input, config, context); }
async function op_11(input, config, context) { return hPrint['update'](input, config, context); }
async function op_12(input, config, context) { return hPrint['card-update'](input, config, context); }
async function op_13(input, config, context) { return hAgenda['update'](input, config, context); }
async function op_14(input, config, context) { return hAnswers['inspect'](input, config, context); }
async function op_15(input, config, context) { return hAnswers['expert-inspect'](input, config, context); }
async function op_16(input, config, context) { return hAnswers['update-text'](input, config, context); }
async function op_17(input, config, context) { return hInspect['config'](input, config, context); }
async function op_18(input, config, context) { return hInspect['agendas'](input, config, context); }
async function op_19(input, config, context) { return hInspect['records'](input, config, context); }
async function op_20(input, config, context) { return hInspect['logs'](input, config, context); }
async function op_21(input, config, context) { return hInspect['experts'](input, config, context); }
async function op_22(input, config, context) { return hInspect['pass-card'](input, config, context); }
async function op_23(input, config, context) { return hInspect['pass-card-update'](input, config, context); }
async function op_24(input, config, context) { return hInspect['print-fields'](input, config, context); }
async function op_25(input, config, context) { return hInspect['print-info'](input, config, context); }
async function op_26(input, config, context) { return hInspect['resources'](input, config, context); }
async function op_27(input, config, context) { return hInspect['resource-allocation'](input, config, context); }
async function op_28(input, config, context) { return hInspect['resource-detail'](input, config, context); }
async function op_29(input, config, context) { return hInspect['resource-tables'](input, config, context); }
async function op_30(input, config, context) { return hInspect['table-users'](input, config, context); }
async function op_31(input, config, context) { return hInspect['resource-customers'](input, config, context); }
async function op_32(input, config, context) { return hInspect['table-capacity-update'](input, config, context); }
async function op_33(input, config, context) { return hInspect['table-name-update'](input, config, context); }
async function op_34(input, config, context) { return hInspect['unallocated-seat-update'](input, config, context); }
async function op_35(input, config, context) { return hInspect['resource-display-update'](input, config, context); }
async function op_36(input, config, context) { return hInspect['resource-group-visibility-update'](input, config, context); }
async function op_37(input, config, context) { return hInspect['resource-name-update'](input, config, context); }
async function op_38(input, config, context) { return hInspect['resource-associations-update'](input, config, context); }
async function op_39(input, config, context) { return hInspect['resource-location-update'](input, config, context); }
async function op_40(input, config, context) { return hInspect['table-order-update'](input, config, context); }
async function op_41(input, config, context) { return hNote['update'](input, config, context); }
async function op_42(input, config, context) { return hNote['batch-update'](input, config, context); }
async function op_43(input, config, context) { return hReminder['update'](input, config, context); }
async function op_44(input, config, context) { return hReview['list'](input, config, context); }
async function op_45(input, config, context) { return hReview['detail'](input, config, context); }
async function op_46(input, config, context) { return hReview['audit-preview'](input, config, context); }
async function op_47(input, config, context) { return hTags['list'](input, config, context); }
async function op_48(input, config, context) { return hTags['add'](input, config, context); }
async function op_49(input, config, context) { return hTags['remove'](input, config, context); }
async function op_50(input, config, context) { return hExport['run'](input, config, context); }
async function op_51(input, config, context) { return hRemove['remove'](input, config, context); }
async function op_52(input, config, context) { return hStats['stats'](input, config, context); }
async function op_53(input, config, context) { return hUpdate['edit'](input, config, context); }

export {
  op_0 as 'checkin.update',
  op_1 as 'checkin.batch-checkin',
  op_2 as 'create',
  op_3 as 'detail',
  op_4 as 'list',
  op_5 as 'participants.list',
  op_6 as 'payment.order',
  op_7 as 'payment.fees',
  op_8 as 'payment.fee-items',
  op_9 as 'print.inspect',
  op_10 as 'print.card-inspect',
  op_11 as 'print.update',
  op_12 as 'print.card-update',
  op_13 as 'registrations.agendas.update',
  op_14 as 'registration.answers.inspect',
  op_15 as 'registration.answers.expert-inspect',
  op_16 as 'registration.answers.update-text',
  op_17 as 'registration.config',
  op_18 as 'registration.agendas',
  op_19 as 'registration.records',
  op_20 as 'registration.logs',
  op_21 as 'registration.experts',
  op_22 as 'registration.pass-card',
  op_23 as 'registration.pass-card-update',
  op_24 as 'registration.print-fields',
  op_25 as 'registration.print-info',
  op_26 as 'registration.resources',
  op_27 as 'registration.resource-allocation',
  op_28 as 'registration.resource-detail',
  op_29 as 'registration.resource-tables',
  op_30 as 'registration.table-users',
  op_31 as 'registration.resource-customers',
  op_32 as 'registration.table-capacity-update',
  op_33 as 'registration.table-name-update',
  op_34 as 'registration.unallocated-seat-update',
  op_35 as 'registration.resource-display-update',
  op_36 as 'registration.resource-group-visibility-update',
  op_37 as 'registration.resource-name-update',
  op_38 as 'registration.resource-associations-update',
  op_39 as 'registration.resource-location-update',
  op_40 as 'registration.table-order-update',
  op_41 as 'registration.note.update',
  op_42 as 'registration.note.batch-update',
  op_43 as 'registrations.reminder.update',
  op_44 as 'registration.review.list',
  op_45 as 'registration.review.detail',
  op_46 as 'registration.review.audit-preview',
  op_47 as 'registration.tags.list',
  op_48 as 'registration.tags.add',
  op_49 as 'registration.tags.remove',
  op_50 as 'registrations.export',
  op_51 as 'remove',
  op_52 as 'stats',
  op_53 as 'update',
};

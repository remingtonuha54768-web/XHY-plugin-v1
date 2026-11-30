// Native isolated handler for all 24 activity.registration.* / activity.resources.* inspect & write ops (activity@2.0.0).
import {
  commitJsonReport,
  inputHash,
  parseSelector,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';
import {
  readAgendas,
  readCheckinRecords,
  readExperts,
  readModifyLogs,
  readPassCard,
  readPrintFields,
  readPrintInfo,
  readRegistrationConfig,
  readResourceAllocation,
  readResourceCustomers,
  readResourceDetail,
  readResources,
  readResourceTables,
  readTableUsers,
  updatePassCard as runUpdatePassCard,
} from '../../lib/registration-inspect.mjs';
import {
  updateGroupVisibility,
  updateResourceAssociations,
  updateResourceDisplay,
  updateResourceLocation,
  updateResourceName,
  updateTableCapacity,
  updateTableName,
  updateTableOrder,
  updateUnallocatedSeat,
} from '../../lib/resource-writers.mjs';

const readCapabilities = {
  config: 'activity.registrations.config.inspect',
  agendas: 'activity.agendas.list',
  records: 'activity.checkin.records.list',
  logs: 'activity.registrations.logs.list',
  experts: 'activity.registrations.experts.list',
  'pass-card': 'activity.registrations.pass-card.inspect',
  'print-fields': 'activity.registrations.print.fields.list',
  'print-info': 'activity.registrations.print.info.inspect',
  resources: 'activity.resources.list',
  'resource-allocation': 'activity.registrations.resources.inspect',
  'resource-detail': 'activity.resources.detail',
  'resource-tables': 'activity.resources.tables.list',
  'table-users': 'activity.resources.table.users.list',
  'resource-customers': 'activity.resources.customers.list',
};

const writeHandlers = {
  'pass-card-update': { capabilityId: 'activity.registrations.pass-card.update', run: runUpdatePassCard },
  'table-capacity-update': { capabilityId: 'activity.resources.table.capacity.update', run: updateTableCapacity },
  'table-name-update': { capabilityId: 'activity.resources.table.name.update', run: updateTableName },
  'table-order-update': { capabilityId: 'activity.resources.table.order.update', run: updateTableOrder },
  'unallocated-seat-update': { capabilityId: 'activity.resources.unallocated-seat.update', run: updateUnallocatedSeat },
  'resource-display-update': { capabilityId: 'activity.resources.display.update', run: updateResourceDisplay },
  'resource-group-visibility-update': { capabilityId: 'activity.resources.group-visibility.update', run: updateGroupVisibility },
  'resource-name-update': { capabilityId: 'activity.resources.name.update', run: updateResourceName },
  'resource-associations-update': { capabilityId: 'activity.resources.associations.update', run: updateResourceAssociations },
  'resource-location-update': { capabilityId: 'activity.resources.location.update', run: updateResourceLocation },
};

async function runRead(command, input, context) {
  const selector = parseSelector(input);
  const identity = await resolveAssociationIdentity(context, selector);
  const args = input.args;
  const { activityId } = args;
  const capabilityId = readCapabilities[command];

  let data;
  let summary;
  if (command === 'config') {
    data = await readRegistrationConfig(context, identity, activityId);
    summary = { activityId, signUpId: data.id, formId: data.formId };
  } else if (command === 'agendas') {
    data = await readAgendas(context, identity, activityId);
    summary = { activityId, agendaCount: data.length };
  } else if (command === 'records') {
    ({ data, summary } = await readCheckinRecords(context, identity, args));
  } else if (command === 'logs') {
    ({ data, summary } = await readModifyLogs(context, identity, args));
  } else if (command === 'experts') {
    ({ data, summary } = await readExperts(context, identity, args));
  } else if (command === 'pass-card') {
    ({ data, summary } = await readPassCard(context, identity, activityId));
  } else if (command === 'print-fields') {
    const cfg = await readRegistrationConfig(context, identity, activityId);
    ({ data, summary } = await readPrintFields(context, identity, activityId, cfg));
  } else if (command === 'print-info') {
    ({ data, summary } = await readPrintInfo(context, identity, args));
  } else if (command === 'resources') {
    ({ data, summary } = await readResources(context, identity, activityId));
  } else if (command === 'resource-allocation') {
    ({ data, summary } = await readResourceAllocation(context, identity, args));
  } else if (command === 'resource-detail') {
    ({ data, summary } = await readResourceDetail(context, identity, args));
  } else if (command === 'resource-tables') {
    ({ data, summary } = await readResourceTables(context, identity, args));
  } else if (command === 'table-users') {
    ({ data, summary } = await readTableUsers(context, identity, args));
  } else if (command === 'resource-customers') {
    ({ data, summary } = await readResourceCustomers(context, identity, args));
  } else {
    throw new Error('未知活动报名查询操作：' + command);
  }

  const report = {
    schemaVersion: 1,
    capabilityId,
    status: 'complete',
    identity,
    inputSha256: inputHash(input),
    summary,
    result: data,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-registration-inspect-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId,
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity,
    data: { ...summary, reportFile, reportSha256 },
  };
}

async function runWrite(command, input, context) {
  const selector = parseSelector(input);
  const identity = await resolveAssociationIdentity(context, selector);
  const entry = writeHandlers[command];
  if (!entry) throw new Error('未知活动报名写操作：' + command);

  const { plan, after, summary } = await entry.run(context, identity, input.args);
  const report = {
    schemaVersion: 1,
    capabilityId: entry.capabilityId,
    status: 'verified',
    identity,
    inputSha256: inputHash(input),
    plan,
    after,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-registration-inspect-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: entry.capabilityId,
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    data: { ...summary, reportFile, reportSha256 },
  };
}

export const config = (input, _c, ctx = {}) => runRead('config', input, ctx);
export const agendas = (input, _c, ctx = {}) => runRead('agendas', input, ctx);
export const records = (input, _c, ctx = {}) => runRead('records', input, ctx);
export const logs = (input, _c, ctx = {}) => runRead('logs', input, ctx);
export const experts = (input, _c, ctx = {}) => runRead('experts', input, ctx);
export const resources = (input, _c, ctx = {}) => runRead('resources', input, ctx);
const printFields = (input, _c, ctx = {}) => runRead('print-fields', input, ctx);
const printInfo = (input, _c, ctx = {}) => runRead('print-info', input, ctx);
const resourceAllocation = (input, _c, ctx = {}) => runRead('resource-allocation', input, ctx);
const resourceDetail = (input, _c, ctx = {}) => runRead('resource-detail', input, ctx);
const resourceTables = (input, _c, ctx = {}) => runRead('resource-tables', input, ctx);
const tableUsers = (input, _c, ctx = {}) => runRead('table-users', input, ctx);
const resourceCustomers = (input, _c, ctx = {}) => runRead('resource-customers', input, ctx);
const readPassCardOp = (input, _c, ctx = {}) => runRead('pass-card', input, ctx);

const updatePassCardOp = (input, _c, ctx = {}) => runWrite('pass-card-update', input, ctx);
const updateTableCapacityOp = (input, _c, ctx = {}) => runWrite('table-capacity-update', input, ctx);
const updateTableNameOp = (input, _c, ctx = {}) => runWrite('table-name-update', input, ctx);
const updateTableOrderOp = (input, _c, ctx = {}) => runWrite('table-order-update', input, ctx);
const updateUnallocatedSeatOp = (input, _c, ctx = {}) => runWrite('unallocated-seat-update', input, ctx);
const updateResourceDisplayOp = (input, _c, ctx = {}) => runWrite('resource-display-update', input, ctx);
const updateResourceGroupVisibilityOp = (input, _c, ctx = {}) => runWrite('resource-group-visibility-update', input, ctx);
const updateResourceNameOp = (input, _c, ctx = {}) => runWrite('resource-name-update', input, ctx);
const updateResourceAssociationsOp = (input, _c, ctx = {}) => runWrite('resource-associations-update', input, ctx);
const updateResourceLocationOp = (input, _c, ctx = {}) => runWrite('resource-location-update', input, ctx);

export {
  printFields as 'print-fields',
  printInfo as 'print-info',
  resourceAllocation as 'resource-allocation',
  resourceDetail as 'resource-detail',
  resourceTables as 'resource-tables',
  tableUsers as 'table-users',
  resourceCustomers as 'resource-customers',
  readPassCardOp as 'pass-card',
  updatePassCardOp as 'pass-card-update',
  updateTableCapacityOp as 'table-capacity-update',
  updateTableNameOp as 'table-name-update',
  updateTableOrderOp as 'table-order-update',
  updateUnallocatedSeatOp as 'unallocated-seat-update',
  updateResourceDisplayOp as 'resource-display-update',
  updateResourceGroupVisibilityOp as 'resource-group-visibility-update',
  updateResourceNameOp as 'resource-name-update',
  updateResourceAssociationsOp as 'resource-associations-update',
  updateResourceLocationOp as 'resource-location-update',
};

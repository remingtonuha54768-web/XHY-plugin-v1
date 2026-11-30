// Native isolated handler for activity.registrations.agendas.update (activity@2.0.0).
import {
  adminWrite,
  commitJsonReport,
  fail,
  findRegistrations,
  hash,
  id,
  inputHash,
  parseSelector,
  requireRegistration,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';
import { readAgendas } from '../../lib/registration-inspect.mjs';

const capabilityId = 'activity.registrations.agendas.update';

function sameSelection(a, b) {
  const expected = new Set(b);
  return a.length === b.length && a.every(value => expected.has(value));
}

async function readRegistration(context, identity, plan) {
  const rows = await findRegistrations(context, identity, plan, [plan.registrationId]);
  const row = requireRegistration(rows, plan.registrationId);
  const assigned = row.agendaIds ?? [];
  if (!Array.isArray(assigned)) fail('报名的环节清单结构无效', 'RESPONSE_INVALID');
  const agendaIds = assigned.map(value => id(value, '已分配环节 ID'));
  if (agendaIds.includes('0') || new Set(agendaIds).size !== agendaIds.length) {
    fail('报名环节清单含无效或重复 ID', 'RESPONSE_INVALID');
  }
  return {
    agendaIds,
    checkStatus: row.checkStatus ?? null,
    registrationStatus: plan.registrationStatus,
    adminNote: row.adminNote ?? null,
    tagIds: row.tagIds ?? null,
  };
}

export async function update(input, _config, context = {}) {
  const selector = parseSelector(input);
  const identity = await resolveAssociationIdentity(context, selector);
  const plan = { registrationStatus: 1, ...input.args };
  plan.before = await readRegistration(context, identity, plan);
  if (!sameSelection(plan.before.agendaIds, plan.expectedAgendaIds)) {
    fail('报名当前环节与输入的预期原值不符', 'READBACK_MISMATCH');
  }
  if (sameSelection(plan.before.agendaIds, plan.agendaIds)) {
    fail('目标环节已是当前集合', 'INVALID_INPUT');
  }
  const available = await readAgendas(context, identity, plan.activityId);
  const allowed = new Set([...available.map(row => row.id), ...plan.before.agendaIds]);
  if (plan.agendaIds.some(value => !allowed.has(value))) {
    fail('存在无法核对为此活动可选环节或报名已有环节的 ID', 'SCOPE_MISMATCH');
  }

  await adminWrite(context, 'form', '/activity_user/addToAgenda', {
    shId: identity.shId,
    activityId: plan.activityId,
    actUserId: plan.registrationId,
    agendaId: plan.agendaIds.join(','),
  });
  const after = await readRegistration(context, identity, plan);
  const otherFieldsMatched = ['checkStatus', 'registrationStatus', 'adminNote', 'tagIds']
    .every(field => hash(after[field]) === hash(plan.before[field]));
  if (!sameSelection(after.agendaIds, plan.agendaIds) || !otherFieldsMatched) {
    fail('报名环节写入后回查核验未通过', 'READBACK_MISMATCH');
  }

  const report = {
    schemaVersion: 1,
    capabilityId,
    status: 'verified',
    identity,
    inputSha256: inputHash(input),
    plan,
    after: { ...after, otherFieldsMatched },
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-registration-agenda-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId,
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    data: {
      activityId: plan.activityId,
      registrationId: plan.registrationId,
      agendaIds: after.agendaIds,
      verified: true,
      reportFile,
      reportSha256,
    },
  };
}

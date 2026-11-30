// Native isolated handler for activity.registrations.note.{update,batch.update} (activity@2.0.0).
import {
  adminWrite,
  commitJsonReport,
  fail,
  findRegistrations,
  inputHash,
  parseSelector,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

const singleId = 'activity.registrations.note.update';
const batchId = 'activity.registrations.note.batch.update';

async function findNotes(context, identity, plan, registrationIds) {
  const rows = await findRegistrations(context, identity, plan, registrationIds);
  return new Map([...rows].map(([registrationId, row]) => {
    if (typeof row.adminNote !== 'string') fail('报名备注结构不符', 'SCOPE_MISMATCH');
    return [registrationId, row.adminNote];
  }));
}

function requireNote(notes, registrationId) {
  if (!notes.has(registrationId)) fail('指定活动和报名状态中找不到记录 ' + registrationId, 'SCOPE_MISMATCH');
  return notes.get(registrationId);
}

async function runNotes(isBatch, input, context) {
  const selector = parseSelector(input);
  const identity = await resolveAssociationIdentity(context, selector);
  const plan = { registrationStatus: 1, ...input.args };
  const targets = isBatch ? plan.targets : [plan];
  const registrationIds = targets.map(target => target.registrationId);
  if (new Set(registrationIds).size !== registrationIds.length) fail('报名记录 ID 不能重复', 'INVALID_INPUT');

  const original = await findNotes(context, identity, plan, registrationIds);
  const writeIds = [];
  for (const target of targets) {
    const before = requireNote(original, target.registrationId);
    if (before !== target.expectedNote) fail('当前备注与预期原值不同：' + target.registrationId, 'READBACK_MISMATCH');
    if (before !== plan.note) writeIds.push(target.registrationId);
  }
  if (!writeIds.length) fail('目标备注已是当前值', 'INVALID_INPUT');

  const capabilityId = isBatch ? batchId : singleId;
  if (isBatch) plan.writeIds = writeIds;
  const rowsParam = isBatch ? { ids: writeIds.join(',') } : { id: plan.registrationId };
  const endpoint = isBatch ? '/activity_user/batchUpdateNote' : '/activity_user/updateNote';
  await adminWrite(context, 'form', endpoint, { shId: identity.shId, ...rowsParam, note: plan.note });

  let after;
  let verifiedTargets;
  if (isBatch) {
    const notes = await findNotes(context, identity, plan, registrationIds);
    const registrations = registrationIds.map(registrationId => ({
      registrationId,
      adminNote: notes.get(registrationId) ?? null,
    }));
    if (!registrations.every(row => row.adminNote === plan.note)) {
      fail('报名备注批量写入后回查核验未通过', 'READBACK_MISMATCH');
    }
    after = { registrations };
    verifiedTargets = { registrationIds, updatedCount: writeIds.length };
  } else {
    const adminNote = requireNote(await findNotes(context, identity, plan, [plan.registrationId]), plan.registrationId);
    if (adminNote !== plan.note) fail('报名备注写入后回查核验未通过', 'READBACK_MISMATCH');
    after = { adminNote };
    verifiedTargets = { registrationId: plan.registrationId };
  }

  const report = {
    schemaVersion: 1,
    capabilityId,
    status: 'verified',
    identity,
    inputSha256: inputHash(input),
    plan,
    after,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-registration-note-report.json', report);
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
      ...verifiedTargets,
      verified: true,
      reportFile,
      reportSha256,
    },
  };
}

export const update = (input, _config, context = {}) => runNotes(false, input, context);
const batchUpdate = (input, _config, context = {}) => runNotes(true, input, context);
export { batchUpdate as 'batch-update' };

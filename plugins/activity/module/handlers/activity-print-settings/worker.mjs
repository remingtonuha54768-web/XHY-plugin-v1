// Native isolated handler for activity.print.settings.* (activity@2.0.0).
import {
  adminReadData,
  adminWrite,
  commitJsonReport,
  fail,
  hash,
  hashJsonText,
  id,
  inputHash,
  parseJson,
  parseSelector,
  readActivity,
  record,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';
import settingsHelper from './settings.cjs';

const { settingFields, selectSettings, changedFields, cardLayoutSummary } = settingsHelper;

const scopeFields = ['id', 'shId', 'activityId', 'updateTime'];
const settingsChanges = new Set([...scopeFields, ...settingFields]);
const layoutChanges = new Set([...scopeFields, 'nameCardConfig']);

function isValidPrintUnitPrice(v) {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0;
  if (typeof v === 'string') return /^(?:|[0-9]+(?:[.][0-9]*)?|[.][0-9]+)$/.test(v);
  return false;
}

function isValidSettings(values) {
  return record(values) &&
    typeof values.showMobile === 'boolean' &&
    typeof values.showRoom === 'boolean' &&
    typeof values.canEditPrintInfo === 'boolean' &&
    isValidPrintUnitPrice(values.printUnitPrice) &&
    typeof values.feeName === 'string';
}

async function readState(context, identity, activityId) {
  await readActivity(context, identity, activityId);
  const { shId } = identity;
  const raw = await adminReadData(context, 'get', '/activity/getPrinterSetting', { shId, activityId });
  if (raw == null) return { settingsId: null, raw: null };
  if (!record(raw) || raw.id == null) fail('打印配置响应缺少配置 ID', 'RESPONSE_INVALID');
  if (raw.shId == null || id(raw.shId) !== shId || raw.activityId == null || id(raw.activityId) !== activityId) {
    fail('打印配置的活动或所属协会不匹配', 'SCOPE_MISMATCH');
  }
  const settingsId = id(raw.id, '打印配置 ID');
  if (settingsId === '0') fail('打印配置 ID 无效', 'RESPONSE_INVALID');
  return { settingsId, raw };
}

function preservedHash(raw, changed = settingsChanges) {
  return hash(Object.fromEntries(Object.entries(raw).filter(([key]) => !changed.has(key))));
}

function stateSettings(state) {
  const values = selectSettings(state.raw);
  if (!isValidSettings(values)) fail('打印配置缺少可安全保留的原字段或字段格式有误', 'RESPONSE_INVALID');
  return values;
}

function parseLayout(encoded) {
  return encoded == null || encoded === '' ? null : parseJson(encoded);
}

function readLayout(encoded) {
  try {
    const layout = parseLayout(encoded);
    return { layout, ...cardLayoutSummary(layout) };
  } catch {
    fail('胸卡打印配置无法解析为有效布局', 'RESPONSE_INVALID');
  }
}

function layoutHash(encoded) {
  return hashJsonText(encoded == null || encoded === '' ? 'null' : encoded);
}

function validateLayouts({ expectedLayoutJson, layoutJson }) {
  try {
    cardLayoutSummary(parseLayout(expectedLayoutJson));
    const { configured, itemCount } = cardLayoutSummary(parseLayout(layoutJson));
    if (!configured) throw new Error('目标布局需要保存对象');
    return { itemCount, beforeLayoutSha256: layoutHash(expectedLayoutJson), layoutSha256: layoutHash(layoutJson) };
  } catch {
    fail('胸卡打印配置的原布局或目标布局无效', 'INVALID_INPUT');
  }
}

async function runInspect(card, input, context) {
  const selector = parseSelector(input);
  const { activityId } = input.args;
  const identity = await resolveAssociationIdentity(context, selector);
  const capabilityId = card ? 'activity.print.settings.card-inspect' : 'activity.print.settings.inspect';
  const { settingsId, raw } = await readState(context, identity, activityId);
  let details = { configured: settingsId !== null };
  let result = raw;
  if (card) {
    const { layout, configured, itemCount } = readLayout(raw?.nameCardConfig);
    details = { configured, itemCount };
    if (raw !== null) result = { id: settingsId, shId: identity.shId, activityId, layout };
  }
  const summary = { activityId, settingsId, ...details };
  const report = {
    schemaVersion: 1,
    capabilityId,
    status: 'complete',
    identity,
    inputSha256: inputHash(input),
    summary,
    result,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-print-settings-report.json', report);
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

async function runUpdate(card, input, context) {
  const selector = parseSelector(input);
  const { activityId, settingsId, expectedSettings, changes, expectedLayoutJson, layoutJson } = input.args;
  const layouts = card ? validateLayouts(input.args) : null;
  const identity = await resolveAssociationIdentity(context, selector);
  const current = await readState(context, identity, activityId);
  if (current.settingsId !== settingsId) fail('当前活动没有指定的既有打印配置', 'SCOPE_MISMATCH');

  if (card) {
    const capabilityId = 'activity.print.settings.card-update';
    readLayout(current.raw.nameCardConfig);
    if (layoutHash(current.raw.nameCardConfig) !== layouts.beforeLayoutSha256) {
      fail('胸卡当前布局与输入的预期原布局不符', 'READBACK_MISMATCH');
    }
    if (layouts.beforeLayoutSha256 === layouts.layoutSha256) {
      fail('胸卡打印布局已符合目标值', 'INVALID_INPUT');
    }
    const plan = {
      activityId, settingsId, expectedLayoutJson, layoutJson,
      itemCount: layouts.itemCount, layoutSha256: layouts.layoutSha256,
      preservedSha256: preservedHash(current.raw, layoutChanges),
    };
    await adminWrite(context, 'json', '/activity/savePrinterSetting', {
      shId: identity.shId,
      activityId,
      nameCardConfig: layoutJson,
    });
    const afterState = await readState(context, identity, activityId);
    const { itemCount } = readLayout(afterState.raw?.nameCardConfig);
    const layoutMatched = layoutHash(afterState.raw?.nameCardConfig) === plan.layoutSha256;
    const preservedMatched = afterState.raw !== null && preservedHash(afterState.raw, layoutChanges) === plan.preservedSha256;
    if (afterState.settingsId !== plan.settingsId || !layoutMatched || !preservedMatched) {
      fail('胸卡打印配置写入后回查核验未通过', 'READBACK_MISMATCH');
    }
    const report = {
      schemaVersion: 1,
      capabilityId,
      status: 'verified',
      identity,
      inputSha256: inputHash(input),
      plan,
      after: { settingsId: afterState.settingsId, itemCount, layoutMatched, preservedMatched },
    };
    const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-print-settings-report.json', report);
    await context.progress?.(1, 1);

    return {
      schemaVersion: 1,
      capabilityId,
      status: 'completed',
      effect: 'write',
      executionBoundary: 'isolated',
      writeTracking: 'framework-broker',
      identity,
      data: { activityId, settingsId, itemCount, verified: true, reportFile, reportSha256 },
    };
  }

  const capabilityId = 'activity.print.settings.update';
  const before = stateSettings(current);
  if (changedFields(expectedSettings, before).length) {
    fail('打印配置当前值与输入的预期原值不符', 'READBACK_MISMATCH');
  }
  const requested = { ...before, ...changes };
  const keys = changedFields(before, requested);
  if (keys.length === 0) fail('打印配置已符合目标值', 'INVALID_INPUT');
  const expectedAfter = { ...before };
  for (const key of keys) expectedAfter[key] = requested[key];
  const plan = {
    activityId, settingsId, before, expectedAfter, changedFields: keys,
    preservedSha256: preservedHash(current.raw),
  };
  await adminWrite(context, 'json', '/activity/savePrinterSetting', {
    shId: identity.shId,
    activityId,
    id: current.raw.id,
    ...expectedAfter,
  });
  const afterState = await readState(context, identity, activityId);
  const settings = afterState.raw === null ? null : stateSettings(afterState);
  const preservedMatched = afterState.raw !== null && preservedHash(afterState.raw) === plan.preservedSha256;
  const settingsMatched = settings !== null && changedFields(plan.expectedAfter, settings).length === 0;
  if (afterState.settingsId !== plan.settingsId || !settingsMatched || !preservedMatched) {
    fail('打印配置写入后回查核验未通过', 'READBACK_MISMATCH');
  }
  const report = {
    schemaVersion: 1,
    capabilityId,
    status: 'verified',
    identity,
    inputSha256: inputHash(input),
    plan,
    after: { settingsId: afterState.settingsId, settings, settingsMatched, preservedMatched },
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-print-settings-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId,
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    data: { activityId, settingsId, changedFields: keys, verified: true, reportFile, reportSha256 },
  };
}

export const inspect = (input, _config, context = {}) => runInspect(false, input, context);
const cardInspect = (input, _config, context = {}) => runInspect(true, input, context);
export const update = (input, _config, context = {}) => runUpdate(false, input, context);
const cardUpdate = (input, _config, context = {}) => runUpdate(true, input, context);
export { cardInspect as 'card-inspect', cardUpdate as 'card-update' };

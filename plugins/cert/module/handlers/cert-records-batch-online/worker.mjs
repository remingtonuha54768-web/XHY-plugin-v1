// Native isolated handler for cert.records.batch.online (zero legacy CLI dependencies).
import {
  adminWrite,
  checkId,
  commitJsonReport,
  invalid,
  parseSelector,
  resolveAssociationIdentity,
  searchMemberCerts,
} from '../../lib/admin-client.mjs';

export async function update(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  for (const key of Object.keys(args)) {
    if (!['ids', 'online', 'certId', 'certType'].includes(key)) invalid('args 含未知字段：' + key);
  }
  if (!Array.isArray(args.ids) || args.ids.length < 1 || args.ids.length > 20) {
    invalid('args.ids 必须为 1–20 个');
  }
  const ids = args.ids.map(x => checkId(x, 'args.ids[]'));
  if (new Set(ids).size !== ids.length) invalid('args.ids 不能重复');
  const onlineNum = Number(args.online);
  if (![0, 1].includes(onlineNum)) invalid('args.online 必须为 0/1');
  const certId = checkId(String(args.certId ?? ''), 'args.certId');
  const certType = Number(args.certType);
  if (![1, 2].includes(certType)) invalid('args.certType 必须为 1/2');

  const identity = await resolveAssociationIdentity(context, selector);
  const before = await searchMemberCerts(context, identity, { certId, certType, page: 1, size: 100 });
  for (const id of ids) {
    if (!before.list.some(r => String(r.id) === id)) invalid('更新前列表缺少记录：' + id);
  }

  await adminWrite(context, 'form', '/cert/batchOnlineMemberCert', {
    shId: identity.shId,
    ids: ids.join(','),
    online: String(onlineNum),
  });

  const after = await searchMemberCerts(context, identity, { certId, certType, page: 1, size: 100 });
  const transitions = ids.map(id => {
    const row = after.list.find(r => String(r.id) === id);
    if (!row) invalid('更新后列表缺少记录：' + id);
    const val = Boolean(row.online);
    if (val !== Boolean(onlineNum)) invalid('回查 online 不符：' + id);
    return { id, online: val };
  });

  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    ids,
    online: onlineNum,
    certId,
    certType,
    transitions,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'cert-records-batch-online-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.records.batch.online',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      ids,
      count: ids.length,
      online: Boolean(onlineNum),
      transitions,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

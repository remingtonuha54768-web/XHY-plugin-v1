// Native isolated handler for cert.templates.list (zero legacy CLI dependencies).
import {
  commitJsonReport,
  invalid,
  listCertTemplates,
  parseSelector,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

export async function list(input, _config, context = {}) {
  const selector = parseSelector(input);
  const args = input.args ?? {};
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('args 必须为对象');
  for (const key of Object.keys(args)) if (key !== 'type') invalid('args 只接受 type');
  if (args.type !== undefined && ![1, 2].includes(args.type)) invalid('args.type 必须为 1/2');

  const identity = await resolveAssociationIdentity(context, selector);
  const raw = await listCertTemplates(context, identity, args.type !== undefined ? { type: args.type } : {});
  const templates = raw.map(row => ({
    id: String(row?.id ?? ''),
    certName: String(row?.certName ?? '').slice(0, 300),
    type: row?.type ?? null,
  }));

  const report = {
    schemaVersion: 1,
    command: 'list',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: raw,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'cert-templates-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.templates.list',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      templateCount: templates.length,
      templates,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

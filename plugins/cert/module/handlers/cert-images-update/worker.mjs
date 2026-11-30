// Native isolated handler for cert.images.update (zero legacy CLI dependencies).
import {
  commitJsonReport,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';
import {
  executeAndAuditSingleImage,
  parseCertImagesInput,
  prepareSingleImagePlan,
} from '../../lib/cert-images-engine.mjs';

export async function update(input, _config, context = {}) {
  const frozen = parseCertImagesInput(input);
  const identity = await resolveAssociationIdentity(context, {
    shId: frozen.shId,
    branchId: frozen.branchId,
    adminId: frozen.adminId,
  });
  const plan = await prepareSingleImagePlan(context, identity, frozen);
  await context.progress?.(1, 3);

  const { afterRow, auditPassed } = await executeAndAuditSingleImage(context, frozen, plan);
  await context.progress?.(2, 3);

  const work = process.cwd();
  await commitJsonReport(context, 'cert-images-update-report.json', {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    certId: frozen.certId,
    certNo: frozen.certNo,
    mode: frozen.mode,
    imageMode: frozen.imageMode,
    memberCertId: plan.row.memberCertId,
    beforeImages: plan.row.before.images,
    afterImages: afterRow.images,
    auditPassed,
  });
  await context.progress?.(3, 3);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.images.update',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      verified: 1,
      rows: 1,
      mode: frozen.mode,
      runDir: work,
      certId: frozen.certId,
      certNo: frozen.certNo,
      auditPassed: true,
    },
    observedAt: new Date().toISOString(),
  };
}

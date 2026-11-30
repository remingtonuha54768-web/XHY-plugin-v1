// Native isolated handler for cert.images.preview (zero legacy CLI dependencies).
import {
  commitJsonReport,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';
import {
  parseCertImagesInput,
  prepareSingleImagePlan,
} from '../../lib/cert-images-engine.mjs';

export async function preview(input, _config, context = {}) {
  const frozen = parseCertImagesInput(input);
  const identity = await resolveAssociationIdentity(context, {
    shId: frozen.shId,
    branchId: frozen.branchId,
    adminId: frozen.adminId,
  });
  const plan = await prepareSingleImagePlan(context, identity, frozen);
  const work = process.cwd();
  await commitJsonReport(context, 'cert-images-preview-report.json', {
    schemaVersion: 1,
    command: 'preview',
    status: 'prepared',
    ready: plan.ready,
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    certId: frozen.certId,
    certNo: frozen.certNo,
    mode: frozen.mode,
    imageMode: frozen.imageMode,
    memberCertId: plan.row.memberCertId,
    stage: plan.row.stage,
    beforeImages: plan.row.before.images,
    expectedImages: plan.row.expectedImages,
  });
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'cert.images.preview',
    status: 'completed',
    effect: 'read',
    executionBoundary: 'isolated',
    identity: { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId },
    data: {
      ready: true,
      rows: 1,
      mode: frozen.mode,
      runDir: work,
      certId: frozen.certId,
      certNo: frozen.certNo,
    },
    observedAt: new Date().toISOString(),
  };
}

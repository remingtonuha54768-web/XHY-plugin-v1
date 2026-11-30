// Native isolated handler for activity.create (activity@2.0.0).
import {
  DIGITS,
  adminWrite,
  checkId,
  commitJsonReport,
  fail,
  parseSelector,
  readActivityDetail,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

function buildPayload(shId, a) {
  const start = String(a.activityStartTime);
  const end = String(a.activityEndTime);
  const classificationId = String(a.classificationId);
  return {
    certId: '',
    thumbImg: '',
    title: String(a.title),
    feeDesc: '',
    feeRemark: '',
    showRegisters: 0,
    showRegistersType: 0,
    needRegistration: 1,
    needSign: 1,
    allowDonate: 0,
    needAudit: 1,
    signWithCode: false,
    handSigned: 0,
    showAgenda: true,
    searchRegisterEnable: false,
    memberServiceId: '',
    memberServiceBtnText: '',
    gps: 0,
    checkOutGps: 0,
    longitude: '',
    latitude: '',
    checkRange: '100',
    registrationBeginsTime: start,
    registrationEndTime: end,
    activityStartTime: start,
    activityEndTime: end,
    registrationNum: '',
    cost: 0,
    activityAddress: String(a.activityAddress),
    organizersIntroduction: '',
    coOrganizersIntroduction: '',
    undertakerIntroduction: '',
    guidanceUnit: '',
    sponsor: '',
    note: '',
    article: '',
    disclaimer: '',
    registrationNotice: '',
    cancelNotice: '',
    process: '',
    publishStatus: 0,
    activityType: 1,
    forbidComment: 1,
    branchId: 0,
    tag: '',
    strictLimit: false,
    preventionAudit: false,
    liveAudit: false,
    needSignCredit: false,
    checkRepeat: true,
    checkIn: false,
    classificationId,
    classificationIdList: [classificationId],
    branchPartake: false,
    activityLive: { open: false, appId: '', appPath: '', liveType: 1, wxVideoId: '' },
    tencentMeeting: { id: '', meetingNo: '' },
    participants: '',
    orgId: '',
    attendScene: '',
    pointRuleId: '',
    publicStatus: true,
    canCancel: false,
    canMultiRegister: true,
    multiRegisterLimit: '',
    canSelfRegister: false,
    canCompanyRegister: false,
    companyAuditRequired: false,
    canCodeBuy: false,
    organizersConfigs: [],
    eventFieldConfigs: [],
    activityJump: { activityId: '', appId: '', path: '', id: '', thirdId: '', jumpType: 1 },
    suId: '',
    agendaCentralized: true,
    groupList: [],
    albumId: '',
    questionnaireId: '',
    independentManage: false,
    adminUserList: [],
    createUsername: '',
    voteClassification: 0,
    showUserNum: true,
    relateType: 1,
    relateId: '',
    hostUserId: '',
    addFeeRequired: false,
    shId,
    signUpCardConfig: JSON.stringify({ themeColor: '', showJob: true, showExpireTime: false }),
  };
}

export async function create(input, _config, context = {}) {
  const selector = parseSelector(input);
  const a = input?.args;
  if (!a || typeof a.title !== 'string' || !a.title.trim() || a.title.length > 100 ||
    typeof a.activityAddress !== 'string' || typeof a.activityStartTime !== 'string' ||
    typeof a.activityEndTime !== 'string') {
    fail('args 无效');
  }
  checkId(a.classificationId, 'args.classificationId');

  const identity = await resolveAssociationIdentity(context, selector);
  const body = buildPayload(identity.shId, a);
  const created = await adminWrite(context, 'json', '/activity/add_v3', body);
  const newId = String(created.data?.id ?? '');
  if (!DIGITS.test(newId)) fail('新增活动未返回有效 id', 'RESPONSE_INVALID');

  const { activity } = await readActivityDetail(context, identity, newId);
  if (String(activity.id) !== newId || String(activity.title) !== a.title) {
    fail('新增后活动回查不符', 'READBACK_MISMATCH');
  }

  const report = {
    schemaVersion: 1,
    command: 'create',
    status: 'complete',
    identity,
    id: newId,
    title: a.title,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'activity-create-report.json', report);
  await context.progress?.(1, 1);

  return {
    schemaVersion: 1,
    capabilityId: 'activity.create',
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    data: {
      id: newId,
      title: a.title,
      reportFile,
      reportSha256,
    },
    observedAt: new Date().toISOString(),
  };
}

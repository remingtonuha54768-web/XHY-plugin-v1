// Native isolated cert-images engine for cert.images.preview & cert.images.update (zero credentials/CLIs).
import { adminRead, adminWrite, checkId, invalid } from './admin-client.mjs';

const clone = x => JSON.parse(JSON.stringify(x));

function stable(x) {
  if (Array.isArray(x)) return x.map(stable);
  if (x && typeof x === 'object') {
    return Object.fromEntries(Object.keys(x).sort().map(k => [k, stable(x[k])]));
  }
  return x;
}

function validateImageUrl(value) {
  if (typeof value !== 'string') invalid('图片地址必须是文本');
  let u;
  try { u = new URL(value.trim()); } catch { invalid('图片地址必须是合法 URL'); }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.hash) {
    invalid('图片地址必须是无账号密码的 HTTP(S) URL');
  }
  return value.trim();
}

export function parseCertImagesInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('输入必须为对象');
  if (!input.target || typeof input.target !== 'object' || Array.isArray(input.target)) invalid('输入缺少 target');
  const shId = checkId(input.target.shId, 'target.shId');
  const certId = checkId(input.target.certId, 'target.certId');
  const chamberName = input.target.chamberName;
  if (chamberName !== undefined && (typeof chamberName !== 'string' || chamberName.length > 200)) {
    invalid('target.chamberName 必须为不超过 200 字符的字符串');
  }
  const identity = input.identity;
  if (!identity || typeof identity !== 'object' || Array.isArray(identity)) invalid('输入缺少 identity');
  const branchId = checkId(identity.branchId, 'identity.branchId');
  const adminId = checkId(identity.adminId, 'identity.adminId');
  for (const key of Object.keys(identity)) {
    if (!['branchId', 'adminId'].includes(key)) invalid('identity 只接受 branchId/adminId');
  }
  const args = input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('输入缺少 args');
  for (const key of Object.keys(args)) {
    if (!['certNo', 'imageUrl', 'mode', 'imageMode'].includes(key)) {
      invalid('args 只接受 certNo/imageUrl/mode/imageMode');
    }
  }
  if (typeof args.certNo !== 'string' || !args.certNo.trim() || args.certNo.length > 100) {
    invalid('args.certNo 必须为 1–100 字符');
  }
  const imageUrl = validateImageUrl(args.imageUrl);
  const mode = args.mode ?? 'cert-image';
  if (!['cert-image', 'cert-photo', 'person-photo'].includes(mode)) {
    invalid('args.mode 必须为 cert-image/cert-photo/person-photo');
  }
  const imageMode = args.imageMode ?? 'replace';
  if (!['replace', 'append'].includes(imageMode)) invalid('args.imageMode 必须为 replace/append');
  if (mode !== 'cert-image' && imageMode !== 'replace') invalid('证件照只支持替换单图');
  return { shId, certId, chamberName, branchId, adminId, certNo: args.certNo.trim(), imageUrl, mode, imageMode };
}

function getField(d, prop) {
  const matches = (d.formAnswers || []).filter(f => f.fieldProperty === prop);
  if (matches.length !== 1) invalid(`${prop} 字段不唯一或不存在`);
  return matches[0];
}

function getItems(f) {
  if (!Array.isArray(f.answerItems)) invalid('缺少当前 answerItems');
  return f.answerItems;
}

function certValues(d, excluded) {
  const attrs = Object.fromEntries(
    Object.entries(d).filter(([k]) => !['formAnswers', 'pages', 'newCanEdit', 'allowAutoGenerate'].includes(k) && k !== excluded)
  );
  const fields = (d.formAnswers || [])
    .filter(f => f.fieldProperty !== excluded)
    .map(f => ({
      id: String(f.id),
      formId: String(f.formId),
      recordId: String(f.recordId),
      fieldProperty: f.fieldProperty,
      paramType: f.paramType,
      answerItems: getItems(f),
      subFormAnswers: f.subFormAnswers || [],
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return stable({ attrs, fields });
}

function checkCertOwnership(frozen, memberCertId, d) {
  if (String(d.certId) !== frozen.certId) invalid('记录 certId 不符');
  if (!Array.isArray(d.formAnswers) || !d.formAnswers.length) invalid('持证记录缺少 formAnswers');
  for (const f of d.formAnswers) {
    if (String(f.shId) !== frozen.shId || String(f.recordId) !== memberCertId) {
      invalid('持证记录字段归属不一致');
    }
  }
  const certNoVals = getItems(getField(d, 'certNo')).map(a => a.answer);
  if (JSON.stringify(certNoVals) !== JSON.stringify([frozen.certNo])) invalid('证书编号不匹配');
}

function findPersonIdPhotoFields(data) {
  const found = [];
  function walk(v) {
    if (!v || typeof v !== 'object') return;
    if (v.fieldProperty === 'idPhoto') found.push(v);
    for (const child of Object.values(v)) walk(child);
  }
  walk(data);
  return found;
}

function personValues(d, fields, excluded) {
  const values = [];
  function walk(v) {
    if (!v || typeof v !== 'object') return;
    if (v.id != null && Array.isArray(v.answerItems)) {
      if (String(v.id) !== excluded) {
        values.push({
          id: String(v.id),
          recordId: String(v.recordId),
          answerItems: v.answerItems,
          subFormAnswers: v.subFormAnswers || [],
        });
      }
      return;
    }
    for (const x of Object.values(v)) walk(x);
  }
  walk(fields);
  const attrs = { ...d };
  delete attrs.updateTime;
  if (excluded) delete attrs.idPhoto;
  return stable({ attrs, fields: values.sort((a, b) => a.id.localeCompare(b.id)) });
}

export async function listAllCerts(context, frozen, certType) {
  const result = [];
  const seen = new Set();
  let total;
  for (let page = 1; page <= 10000; page++) {
    const res = await adminRead(context, 'json', '/cert/searchMemberCerts', {
      shId: frozen.shId,
      certId: frozen.certId,
      certType: String(certType),
      mcIds: '',
      keyword: '',
      page,
      size: 100,
    });
    const data = res.data;
    if (!Array.isArray(data?.list)) invalid('列表响应缺少 list');
    const n = Number(data.total);
    if (!Number.isSafeInteger(n) || n < 0) invalid('列表 total 无效');
    if (total === undefined) total = n;
    if (total !== n) invalid('分页期间 total 变化');
    for (const row of data.list) {
      const key = checkId(String(row.id), 'memberCertId');
      if (seen.has(key)) invalid('分页重复 ID：' + key);
      seen.add(key);
      if (String(row.shId) !== frozen.shId || String(row.certId) !== frozen.certId) {
        invalid('列表记录归属不符：' + key);
      }
      result.push({ ...row, id: key });
    }
    if (result.length > total) invalid('分页超出 total');
    if (result.length === total) return result;
    if (!data.list.length) invalid('分页提前结束');
  }
  invalid('分页超过 10000 页');
}

export async function readCurrentState(context, frozen, memberCertId, expectedUserId = null) {
  const d = (await adminRead(context, 'get', '/cert/certDetail', { shId: frozen.shId, memberCertId })).data;
  checkCertOwnership(frozen, memberCertId, d);
  if (frozen.mode !== 'person-photo') {
    const prop = frozen.mode === 'cert-image' ? 'certImg' : 'idPhoto';
    const f = getField(d, prop);
    const expectedType = frozen.mode === 'cert-image' ? 'multiUpload' : 'imgUpload';
    if (f.paramType !== expectedType) invalid(`图片字段类型不符：${f.paramType}`);
    return {
      cert: d,
      field: clone(f),
      images: getItems(f).map(a => a.answer),
      snapshot: certValues(d),
      others: certValues(d, prop),
    };
  }
  const userId = checkId(String(d.userId ?? ''), 'userId');
  if (BigInt(userId) <= 0n) invalid('证书没有关联真实个人，不能更新个人资料');
  if (expectedUserId && userId !== expectedUserId) invalid('证书关联个人变化');
  const person = (await adminRead(context, 'get', '/user/manage/getUserInfo', { shId: frozen.shId, userId })).data;
  if (String(person?.id) !== userId || String(person?.shId) !== frozen.shId) invalid('个人详情归属不符');
  const fields = (await adminRead(context, 'get', '/user/manage/userFields', { shId: frozen.shId, userId })).data;
  const found = findPersonIdPhotoFields(fields);
  if (found.length !== 1) invalid('个人 idPhoto 字段不唯一');
  const f = found[0];
  if (f.paramType !== 'imgUpload' || String(f.shId) !== frozen.shId || String(f.recordId) !== userId) {
    invalid('个人 idPhoto 字段归属或类型不符');
  }
  checkId(String(f.id), 'field.id');
  checkId(String(f.answerId), 'field.answerId');
  const fieldImgs = getItems(f).map(a => a.answer);
  const personImgs = person.idPhoto ? [person.idPhoto] : [];
  if (JSON.stringify(fieldImgs) !== JSON.stringify(personImgs)) invalid('个人详情与字段照片不一致');
  return {
    cert: d,
    userId,
    person,
    personFields: fields,
    field: clone(f),
    images: fieldImgs,
    snapshot: personValues(person, fields),
    others: personValues(person, fields, String(f.id)),
    certSnapshot: certValues(d),
  };
}

export function buildImageWriteSpec(frozen, row, now) {
  if (frozen.mode === 'cert-image') {
    return {
      path: '/cert/updateMemberCertImg',
      params: {
        shId: frozen.shId,
        memberCertId: row.memberCertId,
        answer: row.expectedImages.map(answer => ({ answer })),
      },
    };
  }
  if (frozen.mode === 'cert-photo') {
    const d = now.cert;
    if (d.multiTemplate !== false) invalid('多模板完整更新暂不支持');
    const supported = new Set([
      'input', 'textarea', 'date', 'inputNum', 'location', 'region', 'address', 'fullInput',
      'imgUpload', 'multiUpload', 'fileUpload', 'multiFileUpload', 'video', 'handSign',
      'radio', 'select', 'selectMore', 'selectMoreTile', 'inputMore', 'selectWithDataSource', 'secondaryLinkage',
    ]);
    const answers = d.formAnswers.map(f => {
      if (!supported.has(f.paramType) || (f.subFormAnswers || []).length > 0) {
        invalid(`完整更新暂不支持 ${f.paramType} 字段：${f.fieldName}`);
      }
      const a = {};
      for (const k of ['id', 'refId', 'formId', 'refForm', 'paramType', 'pageId', 'fieldName', 'fieldProperty']) {
        if (f[k] === undefined) invalid('字段缺少 ' + k);
        a[k] = f[k];
      }
      a.answerItems = f.fieldProperty === 'idPhoto' ? row.expectedImages.map(answer => ({ answer })) : clone(getItems(f));
      if (f.sourceOption) a.option = clone(f.sourceOption);
      return a;
    });
    const payload = {
      shId: frozen.shId,
      certId: frozen.certId,
      memberCertId: row.memberCertId,
      userId: d.userId,
      companyId: d.companyId,
      noticeReceiver: false,
      awardStatus: d.awardStatus,
      answers,
    };
    for (const k of ['offerId', 'memberId', 'multPageIds']) {
      const v = d[k] ?? row.listBefore[k];
      if (v !== undefined && v !== null && v !== '') payload[k] = clone(v);
    }
    return { path: '/cert/updateMemberCert', params: payload };
  }
  return {
    path: '/form/updateSingleFieldAns',
    params: {
      shId: frozen.shId,
      fieldId: String(now.field.id),
      recordId: now.userId,
      answerId: String(now.field.answerId),
      answers: row.expectedImages.map(answer => ({ answer })),
    },
  };
}

export async function prepareSingleImagePlan(context, identity, frozen) {
  if (frozen.chamberName && identity.chamberName && identity.chamberName !== frozen.chamberName) {
    invalid('目标协会名称与当前会话不符');
  }
  const template = (await adminRead(context, 'get', '/cert/templateDetail', { shId: frozen.shId, id: frozen.certId })).data;
  if (!template || String(template.id) !== frozen.certId || String(template.shId) !== frozen.shId) {
    invalid('证书模板不存在或归属不符');
  }
  const certType = String(template.type);
  if (!['1', '2'].includes(certType)) invalid('证书模板 type 无效：' + certType);

  const list = await listAllCerts(context, frozen, certType);
  const matches = list.filter(x => x.certNo === frozen.certNo);
  if (matches.length !== 1) {
    invalid(matches.length ? '系统证书编号重复：' + frozen.certNo : '未精确匹配证书编号：' + frozen.certNo);
  }
  const listBefore = matches[0];
  const memberCertId = listBefore.id;
  const before = await readCurrentState(context, frozen, memberCertId);
  if (frozen.mode === 'person-photo' && listBefore.userId != null && String(listBefore.userId) !== before.userId) {
    invalid('证书列表与详情关联个人不一致');
  }
  const expectedImages = frozen.imageMode === 'append'
    ? [...new Set([...before.images, frozen.imageUrl])]
    : [frozen.imageUrl];
  const row = {
    row: 1,
    certNo: frozen.certNo,
    memberCertId,
    userId: before.userId ?? null,
    listBefore,
    before,
    expectedImages,
    stage: JSON.stringify(before.images) === JSON.stringify(expectedImages) ? 'already_current' : 'planned',
  };
  // Validate write payload buildability during preview
  buildImageWriteSpec(frozen, row, before);
  return { certType, template, list, row, ready: true };
}

export async function executeAndAuditSingleImage(context, frozen, plan) {
  const { certType, list: beforeList, row } = plan;
  if (row.stage === 'planned') {
    const now = await readCurrentState(context, frozen, row.memberCertId, row.userId);
    if (JSON.stringify(now.snapshot) !== JSON.stringify(row.before.snapshot)) invalid('预览后记录发生变化');
    if (frozen.mode === 'person-photo' && JSON.stringify(now.certSnapshot) !== JSON.stringify(row.before.certSnapshot)) {
      invalid('预览后证书归属或答案变化');
    }
    if (String(now.field.id) !== String(row.before.field.id)) invalid('目标字段 ID 变化');
    const spec = buildImageWriteSpec(frozen, row, now);
    await adminWrite(context, 'json', spec.path, spec.params);
  }

  // Row verification
  const afterRow = await readCurrentState(context, frozen, row.memberCertId, row.userId);
  if (JSON.stringify(afterRow.images) !== JSON.stringify(row.expectedImages)) invalid('写后图片回查不符');
  if (JSON.stringify(afterRow.others) !== JSON.stringify(row.before.others)) invalid('写后非目标字段发生变化');
  if (frozen.mode === 'person-photo' && JSON.stringify(afterRow.certSnapshot) !== JSON.stringify(row.before.certSnapshot)) {
    invalid('修改个人照片后证书记录发生变化');
  }

  // Full list audit
  const afterList = await listAllCerts(context, frozen, certType);
  const beforeIds = beforeList.map(x => String(x.id)).sort();
  const afterIds = afterList.map(x => String(x.id)).sort();
  if (JSON.stringify(beforeIds) !== JSON.stringify(afterIds)) invalid('写后证书集合发生变化');

  const exclude = frozen.mode === 'person-photo' ? null : (frozen.mode === 'cert-image' ? 'certImg' : 'idPhoto');
  for (const old of beforeList) {
    const now = afterList.find(x => String(x.id) === String(old.id));
    const isTarget = String(old.id) === row.memberCertId;
    if (isTarget && exclude === 'certImg' && now.certImg !== row.expectedImages.join(',')) {
      invalid('写后列表 certImg 与目标不一致');
    }
    for (const k of [
      'certNo', 'userId', 'companyId', 'memberId', 'offerId', 'awardTime', 'expireTime',
      'awardSource', 'awardStatus', 'auditStatus', 'online', 'invalid', 'certImg', 'idPhoto', 'certPdf', 'qrCode',
    ]) {
      if (!(isTarget && k === exclude) && JSON.stringify(now[k]) !== JSON.stringify(old[k])) {
        invalid(`列表非目标属性 ${k} 发生变化（record=${old.id}）`);
      }
    }
  }
  return { afterRow, auditPassed: true };
}

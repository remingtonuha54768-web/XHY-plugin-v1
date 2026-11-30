// Native association site config, navigation, and module CRUD operations (22 ops).
import {
  DIGITS,
  adminReadData,
  adminWrite,
  canonical,
  commitJsonReport,
  envelope,
  fail,
  parseJson,
  parseSiteSelector,
  record,
  resolveAssociationIdentity,
} from './site-client.mjs';

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const QR_TITLE_KEYS = ['qrCodeTitle', 'minaCodeTitle', 'videoQrCodeTitle', 'tikTokQrCodeTitle'];
const QR_IMAGE_KEYS = ['qrCode', 'minaCode', 'videoQrCode', 'tikTokQrCode'];
const MODULE_SETTINGS_ALLOWED = new Set(['title', 'moduleWidth', 'showColumnsNum', 'articleIds', 'categorySn', 'selectType']);

function assertSiteMatch(data, siteId, label) {
  if (!record(data)) fail(`读取${label}返回空或非对象`);
  if (String(data.siteId) !== siteId) fail(`${label} siteId 不符`);
  return data;
}

async function readModules(context, shId, siteId) {
  const data = await adminReadData(context, 'get', '/infoApp/web/getModules', { shId, siteId });
  return Array.isArray(data) ? data : (Array.isArray(data?.list) ? data.list : []);
}

function idOut(identity) {
  return { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId };
}

// ── Global ───────────────────────────────────────────────────────────────────

export async function globalInspect(input, _config, context = {}) {
  const sel = parseSiteSelector(input);
  const identity = await resolveAssociationIdentity(context, sel);
  const globalCfg = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/globalSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '全局配置'
  );
  const report = {
    schemaVersion: 1,
    command: 'inspect',
    status: 'complete',
    identity: idOut(identity),
    siteId: sel.siteId,
    global: globalCfg,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-global-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.global.inspect',
    effect: 'read',
    identity: idOut(identity),
    data: {
      siteId: sel.siteId,
      themeColor: String(globalCfg.themeColor ?? ''),
      menuStyleType: String(globalCfg.menuStyleType ?? ''),
      allowCopy: String(globalCfg.allowCopy ?? ''),
      updateTime: String(globalCfg.updateTime ?? ''),
      reportFile,
      reportSha256,
    },
  });
}

export async function globalUpdate(input, _config, context = {}) {
  const sel = parseSiteSelector(input);
  const a = input.args;
  if (!record(a) || typeof a.themeColor !== 'string' || !HEX_COLOR.test(a.themeColor)) fail('args.themeColor 必须为 #RRGGBB');
  const identity = await resolveAssociationIdentity(context, sel);
  const before = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/globalSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '全局配置'
  );
  await adminWrite(context, 'json', '/infoApp/web/updateGlobalSetting', { ...before, shId: sel.shId, siteId: sel.siteId, themeColor: a.themeColor });
  const after = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/globalSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '更新后全局配置'
  );
  if (String(after.themeColor) !== a.themeColor) fail('themeColor 回查不符');
  const beforeThemeColor = String(before.themeColor ?? '');
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: idOut(identity),
    siteId: sel.siteId,
    beforeThemeColor,
    themeColor: a.themeColor,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-global-update-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.global.update',
    effect: 'write',
    identity: idOut(identity),
    data: { siteId: sel.siteId, beforeThemeColor, themeColor: a.themeColor, reportFile, reportSha256 },
  });
}

// ── Footer ───────────────────────────────────────────────────────────────────

export async function footerInspect(input, _config, context = {}) {
  const sel = parseSiteSelector(input);
  const identity = await resolveAssociationIdentity(context, sel);
  const footer = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/footSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '页尾配置'
  );
  const report = {
    schemaVersion: 1,
    command: 'inspect',
    status: 'complete',
    identity: idOut(identity),
    siteId: sel.siteId,
    footer,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-footer-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.footer.inspect',
    effect: 'read',
    identity: idOut(identity),
    data: {
      siteId: sel.siteId,
      copyright: String(footer.copyright ?? ''),
      recordNo: String(footer.recordNo ?? ''),
      mobile: String(footer.mobile ?? ''),
      address: String(footer.address ?? ''),
      updateTime: String(footer.updateTime ?? ''),
      reportFile,
      reportSha256,
    },
  });
}

export async function footerUpdate(input, _config, context = {}) {
  const sel = parseSiteSelector(input);
  const a = input.args;
  if (!record(a) || typeof a.copyright !== 'string' || a.copyright.length > 200) fail('args.copyright 无效或超长');
  const identity = await resolveAssociationIdentity(context, sel);
  const before = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/footSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '页尾配置'
  );
  await adminWrite(context, 'json', '/infoApp/web/updateFootSetting', { ...before, shId: sel.shId, siteId: sel.siteId, copyright: a.copyright });
  const after = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/footSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '更新后页尾配置'
  );
  if (String(after.copyright) !== a.copyright) fail('copyright 回查不符');
  const beforeCopyright = String(before.copyright ?? '');
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: idOut(identity),
    siteId: sel.siteId,
    beforeCopyright,
    copyright: a.copyright,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-footer-update-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.footer.update',
    effect: 'write',
    identity: idOut(identity),
    data: { siteId: sel.siteId, beforeCopyright, copyright: a.copyright, reportFile, reportSha256 },
  });
}

export async function footerBgcolor(input, _config, context = {}) {
  const sel = parseSiteSelector(input);
  const a = input.args;
  if (!record(a) || typeof a.bgColor !== 'string' || !HEX_COLOR.test(a.bgColor)) fail('args.bgColor 必须为 #RRGGBB');
  const identity = await resolveAssociationIdentity(context, sel);
  const before = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/footSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '页尾配置'
  );
  await adminWrite(context, 'json', '/infoApp/web/updateFootSetting', { ...before, shId: sel.shId, siteId: sel.siteId, bgColor: a.bgColor });
  const after = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/footSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '更新后页尾配置'
  );
  if (String(after.bgColor) !== a.bgColor) fail('bgColor 回查不符');
  const beforeBgColor = String(before.bgColor ?? '');
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: idOut(identity),
    siteId: sel.siteId,
    beforeBgColor,
    bgColor: a.bgColor,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-footer-bgcolor-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.footer.bgcolor',
    effect: 'write',
    identity: idOut(identity),
    data: { siteId: sel.siteId, beforeBgColor, bgColor: a.bgColor, reportFile, reportSha256 },
  });
}

export async function footerContact(input, _config, context = {}) {
  const sel = parseSiteSelector(input);
  const a = input.args;
  if (!record(a) || typeof a.showContact !== 'boolean') fail('args.showContact 必须为布尔值');
  const identity = await resolveAssociationIdentity(context, sel);
  const before = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/footSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '页尾配置'
  );
  await adminWrite(context, 'json', '/infoApp/web/updateFootSetting', { ...before, shId: sel.shId, siteId: sel.siteId, showContact: a.showContact });
  const after = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/footSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '更新后页尾配置'
  );
  if (Boolean(after.showContact) !== a.showContact) fail('showContact 回查不符');
  const beforeShowContact = Boolean(before.showContact);
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: idOut(identity),
    siteId: sel.siteId,
    beforeShowContact,
    showContact: a.showContact,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-footer-contact-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.footer.contact',
    effect: 'write',
    identity: idOut(identity),
    data: { siteId: sel.siteId, beforeShowContact, showContact: a.showContact, reportFile, reportSha256 },
  });
}

export async function footerContactInfo(input, _config, context = {}) {
  const sel = parseSiteSelector(input);
  const a = input.args;
  if (!record(a) || typeof a.mobile !== 'string' || typeof a.email !== 'string' || typeof a.address !== 'string' ||
    a.mobile.length > 50 || a.email.length > 100 || a.address.length > 200) {
    fail('args.mobile/email/address 无效或超长');
  }
  const identity = await resolveAssociationIdentity(context, sel);
  const before = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/footSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '页尾配置'
  );
  await adminWrite(context, 'json', '/infoApp/web/updateFootSetting', {
    ...before,
    shId: sel.shId,
    siteId: sel.siteId,
    mobile: a.mobile,
    email: a.email,
    address: a.address,
  });
  const after = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/footSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '更新后页尾配置'
  );
  if (String(after.mobile ?? '') !== a.mobile || String(after.email ?? '') !== a.email || String(after.address ?? '') !== a.address) {
    fail('联系方式回查不符');
  }
  const beforeInfo = { mobile: String(before.mobile ?? ''), email: String(before.email ?? ''), address: String(before.address ?? '') };
  const afterInfo = { mobile: a.mobile, email: a.email, address: a.address };
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: idOut(identity),
    siteId: sel.siteId,
    before: beforeInfo,
    after: afterInfo,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-footer-contact-info-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.footer.contact-info',
    effect: 'write',
    identity: idOut(identity),
    data: { siteId: sel.siteId, before: beforeInfo, after: afterInfo, reportFile, reportSha256 },
  });
}

export async function footerMeta(input, _config, context = {}) {
  const sel = parseSiteSelector(input);
  const a = input.args;
  if (!record(a) || typeof a.recordNo !== 'string' || typeof a.policeNo !== 'string' ||
    a.recordNo.length > 100 || a.policeNo.length > 100) {
    fail('args.recordNo/policeNo 无效或超长');
  }
  const identity = await resolveAssociationIdentity(context, sel);
  const before = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/footSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '页尾配置'
  );
  await adminWrite(context, 'json', '/infoApp/web/updateFootSetting', {
    ...before,
    shId: sel.shId,
    siteId: sel.siteId,
    recordNo: a.recordNo,
    policeNo: a.policeNo,
  });
  const after = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/footSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '更新后页尾配置'
  );
  if (String(after.recordNo ?? '') !== a.recordNo || String(after.policeNo ?? '') !== a.policeNo) {
    fail('备案号回查不符');
  }
  const beforeMeta = { recordNo: String(before.recordNo ?? ''), policeNo: String(before.policeNo ?? '') };
  const afterMeta = { recordNo: a.recordNo, policeNo: a.policeNo };
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: idOut(identity),
    siteId: sel.siteId,
    before: beforeMeta,
    after: afterMeta,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-footer-meta-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.footer.meta',
    effect: 'write',
    identity: idOut(identity),
    data: { siteId: sel.siteId, before: beforeMeta, after: afterMeta, reportFile, reportSha256 },
  });
}

export async function footerQr(input, _config, context = {}) {
  const sel = parseSiteSelector(input);
  const a = input.args;
  if (!record(a) || QR_TITLE_KEYS.some(k => typeof a[k] !== 'string' || a[k].length > 50)) {
    fail('args 二维码标题无效或超长');
  }
  const titles = Object.fromEntries(QR_TITLE_KEYS.map(k => [k, a[k]]));
  const identity = await resolveAssociationIdentity(context, sel);
  const before = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/footSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '页尾配置'
  );
  await adminWrite(context, 'json', '/infoApp/web/updateFootSetting', { ...before, shId: sel.shId, siteId: sel.siteId, ...titles });
  const after = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/footSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '更新后页尾配置'
  );
  for (const k of QR_TITLE_KEYS) {
    if (String(after[k] ?? '') !== titles[k]) fail(`${k} 回查不符`);
  }
  const beforeTitles = Object.fromEntries(QR_TITLE_KEYS.map(k => [k, String(before[k] ?? '')]));
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: idOut(identity),
    siteId: sel.siteId,
    before: beforeTitles,
    after: titles,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-footer-qr-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.footer.qr',
    effect: 'write',
    identity: idOut(identity),
    data: { siteId: sel.siteId, before: beforeTitles, after: titles, reportFile, reportSha256 },
  });
}

export async function footerQrImages(input, _config, context = {}) {
  const sel = parseSiteSelector(input);
  const a = input.args;
  if (!record(a) || QR_IMAGE_KEYS.some(k => typeof a[k] !== 'string' || a[k].length > 500)) {
    fail('args 二维码图片地址无效或超长');
  }
  const images = Object.fromEntries(QR_IMAGE_KEYS.map(k => [k, a[k]]));
  const identity = await resolveAssociationIdentity(context, sel);
  const before = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/footSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '页尾配置'
  );
  await adminWrite(context, 'json', '/infoApp/web/updateFootSetting', { ...before, shId: sel.shId, siteId: sel.siteId, ...images });
  const after = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/footSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '更新后页尾配置'
  );
  for (const k of QR_IMAGE_KEYS) {
    if (String(after[k] ?? '') !== images[k]) fail(`${k} 回查不符`);
  }
  const beforeImages = Object.fromEntries(QR_IMAGE_KEYS.map(k => [k, String(before[k] ?? '')]));
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: idOut(identity),
    siteId: sel.siteId,
    before: beforeImages,
    after: images,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-footer-qr-images-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.footer.qr-images',
    effect: 'write',
    identity: idOut(identity),
    data: { siteId: sel.siteId, before: beforeImages, after: images, reportFile, reportSha256 },
  });
}

// ── Head ─────────────────────────────────────────────────────────────────────

export async function headUpdate(input, _config, context = {}) {
  const sel = parseSiteSelector(input);
  const a = input.args;
  if (!record(a) || typeof a.showSearch !== 'boolean') fail('args.showSearch 必须为布尔值');
  const identity = await resolveAssociationIdentity(context, sel);
  const before = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/headSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '页头配置'
  );
  await adminWrite(context, 'json', '/infoApp/web/updateHeadSetting', {
    ...before,
    shId: sel.shId,
    siteId: sel.siteId,
    pcWebShowSearch: a.showSearch,
  });
  const after = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/headSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '更新后页头配置'
  );
  if (Boolean(after.pcWebShowSearch) !== a.showSearch) fail('pcWebShowSearch 回查不符');
  const beforeShowSearch = Boolean(before.pcWebShowSearch);
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: idOut(identity),
    siteId: sel.siteId,
    beforeShowSearch,
    showSearch: a.showSearch,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-head-update-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.head.update',
    effect: 'write',
    identity: idOut(identity),
    data: { siteId: sel.siteId, beforeShowSearch, showSearch: a.showSearch, reportFile, reportSha256 },
  });
}

export async function headBgcolor(input, _config, context = {}) {
  const sel = parseSiteSelector(input);
  const a = input.args;
  if (!record(a) || typeof a.bgColor !== 'string' || !HEX_COLOR.test(a.bgColor)) fail('args.bgColor 必须为 #RRGGBB');
  const identity = await resolveAssociationIdentity(context, sel);
  const before = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/headSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '页头配置'
  );
  await adminWrite(context, 'json', '/infoApp/web/updateHeadSetting', { ...before, shId: sel.shId, siteId: sel.siteId, bgColor: a.bgColor });
  const after = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/headSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '更新后页头配置'
  );
  if (String(after.bgColor) !== a.bgColor) fail('bgColor 回查不符');
  const beforeBgColor = String(before.bgColor ?? '');
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: idOut(identity),
    siteId: sel.siteId,
    beforeBgColor,
    bgColor: a.bgColor,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-head-bgcolor-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.head.bgcolor',
    effect: 'write',
    identity: idOut(identity),
    data: { siteId: sel.siteId, beforeBgColor, bgColor: a.bgColor, reportFile, reportSha256 },
  });
}

export async function headDisplay(input, _config, context = {}) {
  const sel = parseSiteSelector(input);
  const a = input.args;
  if (!record(a) || typeof a.showWeather !== 'boolean' || typeof a.showMemberCount !== 'boolean') {
    fail('args.showWeather/showMemberCount 必须为布尔值');
  }
  const identity = await resolveAssociationIdentity(context, sel);
  const before = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/headSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '页头配置'
  );
  await adminWrite(context, 'json', '/infoApp/web/updateHeadSetting', {
    ...before,
    shId: sel.shId,
    siteId: sel.siteId,
    showWeather: a.showWeather,
    showMemberCount: a.showMemberCount,
  });
  const after = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/headSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '更新后页头配置'
  );
  if (Boolean(after.showWeather) !== a.showWeather || Boolean(after.showMemberCount) !== a.showMemberCount) {
    fail('显示开关回查不符');
  }
  const beforeDisplay = { showWeather: Boolean(before.showWeather), showMemberCount: Boolean(before.showMemberCount) };
  const afterDisplay = { showWeather: a.showWeather, showMemberCount: a.showMemberCount };
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: idOut(identity),
    siteId: sel.siteId,
    before: beforeDisplay,
    after: afterDisplay,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-head-display-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.head.display',
    effect: 'write',
    identity: idOut(identity),
    data: { siteId: sel.siteId, before: beforeDisplay, after: afterDisplay, reportFile, reportSha256 },
  });
}

export async function headLogo(input, _config, context = {}) {
  const sel = parseSiteSelector(input);
  const a = input.args;
  if (!record(a) || typeof a.logo !== 'string' || !a.logo.trim() || a.logo.length > 2048) fail('args.logo 为空或超长');
  const logo = a.logo.trim();
  const identity = await resolveAssociationIdentity(context, sel);
  const before = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/headSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '页头配置'
  );
  await adminWrite(context, 'json', '/infoApp/web/updateHeadSetting', { ...before, shId: sel.shId, siteId: sel.siteId, logo });
  const after = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/headSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '更新后页头配置'
  );
  if (String(after.logo ?? '') !== logo) fail('logo 回查不符');
  const beforeLogo = String(before.logo ?? '');
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: idOut(identity),
    siteId: sel.siteId,
    beforeLogo,
    logo,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-head-logo-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.head.logo',
    effect: 'write',
    identity: idOut(identity),
    data: { siteId: sel.siteId, beforeLogo, logo, reportFile, reportSha256 },
  });
}

export async function headNav(input, _config, context = {}) {
  const sel = parseSiteSelector(input);
  const a = input.args;
  if (!record(a) ||
    !Number.isSafeInteger(a.navType) || a.navType < 1 || a.navType > 10 ||
    !Number.isSafeInteger(a.navFontSize) || a.navFontSize < 10 || a.navFontSize > 40 ||
    !Number.isSafeInteger(a.navWidth) || a.navWidth < 1 || a.navWidth > 10) {
    fail('args.navType/navFontSize/navWidth 无效');
  }
  const identity = await resolveAssociationIdentity(context, sel);
  const before = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/headSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '页头配置'
  );
  await adminWrite(context, 'json', '/infoApp/web/updateHeadSetting', {
    ...before,
    shId: sel.shId,
    siteId: sel.siteId,
    navType: a.navType,
    navFontSize: a.navFontSize,
    navWidth: a.navWidth,
  });
  const after = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/headSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '更新后页头配置'
  );
  if (Number(after.navType) !== a.navType || Number(after.navFontSize) !== a.navFontSize || Number(after.navWidth) !== a.navWidth) {
    fail('导航样式回查不符');
  }
  const beforeNav = { navType: Number(before.navType), navFontSize: Number(before.navFontSize), navWidth: Number(before.navWidth) };
  const afterNav = { navType: a.navType, navFontSize: a.navFontSize, navWidth: a.navWidth };
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: idOut(identity),
    siteId: sel.siteId,
    before: beforeNav,
    after: afterNav,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-head-nav-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.head.nav',
    effect: 'write',
    identity: idOut(identity),
    data: { siteId: sel.siteId, before: beforeNav, after: afterNav, reportFile, reportSha256 },
  });
}

export async function headStyle(input, _config, context = {}) {
  const sel = parseSiteSelector(input);
  const a = input.args;
  if (!record(a) || typeof a.fontColor !== 'string' || !HEX_COLOR.test(a.fontColor) ||
    !Number.isSafeInteger(a.headHeight) || a.headHeight < 50 || a.headHeight > 1000) {
    fail('args.fontColor/headHeight 无效');
  }
  const identity = await resolveAssociationIdentity(context, sel);
  const before = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/headSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '页头配置'
  );
  await adminWrite(context, 'json', '/infoApp/web/updateHeadSetting', {
    ...before,
    shId: sel.shId,
    siteId: sel.siteId,
    fontColor: a.fontColor,
    headHeight: a.headHeight,
  });
  const after = assertSiteMatch(
    await adminReadData(context, 'get', '/infoApp/web/headSetting', { shId: sel.shId, siteId: sel.siteId }),
    sel.siteId,
    '更新后页头配置'
  );
  if (String(after.fontColor) !== a.fontColor || Number(after.headHeight) !== a.headHeight) {
    fail('字体色/高度回查不符');
  }
  const beforeStyle = { fontColor: String(before.fontColor ?? ''), headHeight: Number(before.headHeight) };
  const afterStyle = { fontColor: a.fontColor, headHeight: a.headHeight };
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: idOut(identity),
    siteId: sel.siteId,
    before: beforeStyle,
    after: afterStyle,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-head-style-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.head.style',
    effect: 'write',
    identity: idOut(identity),
    data: { siteId: sel.siteId, before: beforeStyle, after: afterStyle, reportFile, reportSha256 },
  });
}

// ── Navigation ───────────────────────────────────────────────────────────────

export async function navUpdate(input, _config, context = {}) {
  const sel = parseSiteSelector(input);
  const a = input.args;
  if (!record(a) || !Array.isArray(a.navBars) || a.navBars.length > 200 || !a.navBars.every(x => record(x))) {
    fail('args.navBars 必须为不超过 200 项的对象数组');
  }
  const identity = await resolveAssociationIdentity(context, sel);
  await adminReadData(context, 'get', '/infoApp/web/headSetting', { shId: sel.shId, siteId: sel.siteId });
  await adminWrite(context, 'form', '/infoApp/web/saveNavBars', {
    shId: sel.shId,
    siteId: sel.siteId,
    navBars: JSON.stringify(a.navBars),
  });
  const after = await adminReadData(context, 'get', '/infoApp/web/headSetting', { shId: sel.shId, siteId: sel.siteId });
  let actual = null;
  try { actual = parseJson(after?.navBars || 'null'); } catch { actual = null; }
  if (canonical(actual) !== canonical(a.navBars)) fail('导航回查不符');
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: idOut(identity),
    siteId: sel.siteId,
    navBarCount: a.navBars.length,
    navBars: a.navBars,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-nav-update-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.nav.update',
    effect: 'write',
    identity: idOut(identity),
    data: { siteId: sel.siteId, navBarCount: a.navBars.length, reportFile, reportSha256 },
  });
}

// ── Modules ──────────────────────────────────────────────────────────────────

export async function moduleCreate(input, _config, context = {}) {
  const sel = parseSiteSelector(input);
  const a = input.args;
  if (!record(a) || typeof a.title !== 'string' || !a.title.trim() || a.title.length > 100 ||
    typeof a.templateModuleId !== 'string' || !DIGITS.test(a.templateModuleId)) {
    fail('args.title/templateModuleId 无效');
  }
  const identity = await resolveAssociationIdentity(context, sel);
  const before = await readModules(context, sel.shId, sel.siteId);
  if (before.some(m => String(m.settings?.title ?? '') === a.title)) fail('模块标题已存在：' + a.title);
  const tpl = before.find(m => String(m.id) === a.templateModuleId);
  if (!tpl) fail('模板模块不存在：' + a.templateModuleId);
  const payload = structuredClone(tpl);
  delete payload.id;
  delete payload.createTime;
  delete payload.updateTime;
  payload.shId = sel.shId;
  payload.siteId = sel.siteId;
  payload.online = false;
  payload.sortOrder = Math.max(0, ...before.map(m => Number(m.sortOrder) || 0)) + 1;
  payload.settings = { ...(payload.settings || {}), title: a.title };
  await adminWrite(context, 'json', '/infoApp/web/addModule', payload);
  const after = await readModules(context, sel.shId, sel.siteId);
  const matches = after.filter(m => String(m.settings?.title ?? '') === a.title);
  if (matches.length !== 1) fail('新增后无法唯一定位模块：' + matches.length);
  const createdId = String(matches[0].id);
  const online = Boolean(matches[0].online);
  const report = {
    schemaVersion: 1,
    command: 'create',
    status: 'complete',
    identity: idOut(identity),
    siteId: sel.siteId,
    id: createdId,
    title: a.title,
    online,
    templateModuleId: a.templateModuleId,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-module-create-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.module.create',
    effect: 'write',
    identity: idOut(identity),
    data: { siteId: sel.siteId, id: createdId, title: a.title, online, templateModuleId: a.templateModuleId, reportFile, reportSha256 },
  });
}

export async function moduleUpdate(input, _config, context = {}) {
  const sel = parseSiteSelector(input);
  const a = input.args;
  if (!record(a) || typeof a.moduleId !== 'string' || !DIGITS.test(a.moduleId) ||
    typeof a.title !== 'string' || !a.title.trim() || a.title.length > 100) {
    fail('args.moduleId/title 无效');
  }
  const identity = await resolveAssociationIdentity(context, sel);
  const before = await readModules(context, sel.shId, sel.siteId);
  const found = before.find(m => String(m.id) === a.moduleId);
  if (!found) fail('模块不存在：' + a.moduleId);
  if (before.some(m => String(m.id) !== a.moduleId && String(m.settings?.title ?? '') === a.title)) {
    fail('模块标题已存在：' + a.title);
  }
  const payload = structuredClone(found);
  delete payload.createTime;
  delete payload.updateTime;
  payload.shId = sel.shId;
  payload.siteId = sel.siteId;
  payload.settings = { ...(payload.settings || {}), title: a.title };
  await adminWrite(context, 'json', '/infoApp/web/updateModule', payload);
  const after = await readModules(context, sel.shId, sel.siteId);
  const current = after.find(m => String(m.id) === a.moduleId);
  if (!current || String(current.settings?.title ?? '') !== a.title) fail('编辑后模块标题不符');
  const beforeTitle = String(found.settings?.title ?? '');
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: idOut(identity),
    siteId: sel.siteId,
    id: a.moduleId,
    beforeTitle,
    title: a.title,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-module-update-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.module.update',
    effect: 'write',
    identity: idOut(identity),
    data: { siteId: sel.siteId, id: a.moduleId, beforeTitle, title: a.title, reportFile, reportSha256 },
  });
}

export async function moduleRemove(input, _config, context = {}) {
  const sel = parseSiteSelector(input);
  const a = input.args;
  if (!record(a) || typeof a.moduleId !== 'string' || !DIGITS.test(a.moduleId) || a.confirmModuleId !== a.moduleId) {
    fail('args 无效或确认 ID 不匹配');
  }
  const identity = await resolveAssociationIdentity(context, sel);
  const before = await readModules(context, sel.shId, sel.siteId);
  const found = before.find(m => String(m.id) === a.moduleId);
  if (!found) fail('模块不存在：' + a.moduleId);
  await adminWrite(context, 'form', '/infoApp/web/deleteModule', { shId: sel.shId, id: a.moduleId, siteId: sel.siteId });
  const after = await readModules(context, sel.shId, sel.siteId);
  if (after.some(m => String(m.id) === a.moduleId)) fail('删除后模块仍存在：' + a.moduleId);
  const title = String(found.settings?.title ?? '');
  const report = {
    schemaVersion: 1,
    command: 'delete',
    status: 'complete',
    identity: idOut(identity),
    siteId: sel.siteId,
    id: a.moduleId,
    title,
    deleted: true,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-module-remove-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.module.remove',
    effect: 'write',
    identity: idOut(identity),
    data: { siteId: sel.siteId, id: a.moduleId, title, removed: true, reportFile, reportSha256 },
  });
}

export async function moduleOnline(input, _config, context = {}) {
  const sel = parseSiteSelector(input);
  const a = input.args;
  if (!record(a) || typeof a.moduleId !== 'string' || !DIGITS.test(a.moduleId) || typeof a.online !== 'boolean') {
    fail('args.moduleId/online 无效');
  }
  const identity = await resolveAssociationIdentity(context, sel);
  const before = await readModules(context, sel.shId, sel.siteId);
  const found = before.find(m => String(m.id) === a.moduleId);
  if (!found) fail('模块不存在：' + a.moduleId);
  const beforeOnline = Boolean(found.online);
  let toggled = false;
  if (beforeOnline !== a.online) {
    await adminWrite(context, 'form', '/infoApp/web/updateModuleStatus', { shId: sel.shId, id: a.moduleId, siteId: sel.siteId });
    toggled = true;
  }
  const after = await readModules(context, sel.shId, sel.siteId);
  const current = after.find(m => String(m.id) === a.moduleId);
  if (!current || Boolean(current.online) !== a.online) fail('模块状态回查不符');
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: idOut(identity),
    siteId: sel.siteId,
    moduleId: a.moduleId,
    beforeOnline,
    online: a.online,
    toggled,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-module-online-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.module.online',
    effect: 'write',
    identity: idOut(identity),
    data: { siteId: sel.siteId, moduleId: a.moduleId, beforeOnline, online: a.online, toggled, reportFile, reportSha256 },
  });
}

export async function moduleSettings(input, _config, context = {}) {
  const sel = parseSiteSelector(input);
  const a = input.args;
  if (!record(a) || typeof a.moduleId !== 'string' || !DIGITS.test(a.moduleId) ||
    !record(a.settings) || Object.keys(a.settings).length === 0) {
    fail('args.moduleId/settings 无效');
  }
  for (const k of Object.keys(a.settings)) {
    if (!MODULE_SETTINGS_ALLOWED.has(k)) fail('不允许的 settings 字段：' + k);
  }
  if (Object.hasOwn(a.settings, 'moduleWidth') && !/^[0-9]{1,3}%$/.test(String(a.settings.moduleWidth))) {
    fail('moduleWidth 必须形如 90%');
  }
  const identity = await resolveAssociationIdentity(context, sel);
  const before = await readModules(context, sel.shId, sel.siteId);
  const found = before.find(m => String(m.id) === a.moduleId);
  if (!found) fail('模块不存在：' + a.moduleId);
  const payload = structuredClone(found);
  delete payload.createTime;
  delete payload.updateTime;
  payload.shId = sel.shId;
  payload.siteId = sel.siteId;
  payload.settings = { ...(payload.settings || {}), ...a.settings };
  await adminWrite(context, 'json', '/infoApp/web/updateModule', payload);
  const after = await readModules(context, sel.shId, sel.siteId);
  const current = after.find(m => String(m.id) === a.moduleId);
  if (!current) fail('编辑后模块不存在');
  for (const [k, v] of Object.entries(a.settings)) {
    if (String(current.settings?.[k]) !== String(v)) fail('设置回查不符：' + k);
  }
  const beforeSettings = {};
  for (const k of Object.keys(a.settings)) beforeSettings[k] = found.settings?.[k];
  const report = {
    schemaVersion: 1,
    command: 'update',
    status: 'complete',
    identity: idOut(identity),
    siteId: sel.siteId,
    id: a.moduleId,
    before: beforeSettings,
    after: a.settings,
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, 'site-module-settings-report.json', report);
  await context.progress?.(1, 1);
  return envelope({
    capabilityId: 'site.module.settings',
    effect: 'write',
    identity: idOut(identity),
    data: { siteId: sel.siteId, id: a.moduleId, before: beforeSettings, after: a.settings, reportFile, reportSha256 },
  });
}

'use strict';
const {buildRequest} = require('../../core/transport/admin-request.cjs');
const {parseJson,error,keys} = require('./common.cjs');
// Explicit read-only allowlist; POST article/list is a documented query, not a write.
const SPECS = Object.freeze({
  sites:['get','/infoApp/web/domainSites',['shId']],
  modules:['get','/infoApp/web/getModules',['shId','siteId','parentId']],
  global:['get','/infoApp/web/globalSetting',['shId','siteId']],
  head:['get','/infoApp/web/headSetting',['shId','siteId']],
  foot:['get','/infoApp/web/footSetting',['shId','siteId']],
  navigation:['get','/infoApp/web/navBars',['shId','siteId']],
  categories:['get','/infoApp/category/articleCategories',['shId']],
  children:['get','/infoApp/category/parent_list',['shId','parentSn']],
  slides:['get','/infoApp/homeSlide/list',['shId','page','limit','slideType']],
  articles:['json','/infoApp/article/list',['shId','categorySn','page','size','publishStatus']]
});
async function read(session, action, params, deps = {}) {
  const spec = SPECS[action];
  if (!spec || !Object.hasOwn(SPECS,action)) throw error('CONTRACT_UNRESOLVED','官网只读入口不支持该操作');
  keys(params,spec[2],'params');
  const req = buildRequest(session,spec[0],spec[1],params);
  let res;
  try { res = await (deps.fetcher || fetch)(req.url,{...req.init,signal:AbortSignal.timeout(30000)}); }
  catch { throw error('NETWORK_UNKNOWN','只读请求失败；未重试'); }
  if ([401,556].includes(res.status)) throw error('AUTH_EXPIRED','线上会话过期');
  if (res.status === 403) throw error('PERMISSION_DENIED','线上权限拒绝');
  let body;
  try { body = parseJson(await res.text()); } catch { throw error('CONTRACT_DRIFT','响应不是可准确解析的 JSON'); }
  if ([401,556].includes(Number(body?.errno))) throw error('AUTH_EXPIRED','线上会话过期');
  if (Number(body?.errno) === 403) throw error('PERMISSION_DENIED','线上权限拒绝');
  if (Number(body?.errno) === 496) throw error('VERSION_REQUIRED','后台要求更新版本');
  if (!res.ok || !body || !Object.hasOwn(body,'errno') || body.errno === null || !/^(0|[1-9]\d*)$/.test(String(body.errno)) || Number(body.errno) !== 0) {
    const e=error('BUSINESS_REJECTED','后台拒绝只读查询；未重试');
    e.httpStatus=res.status;e.errno=typeof body?.errno==='number'||typeof body?.errno==='string'?body.errno:null;
    throw e;
  }
  // Observed unset public settings respond errno=0 without data (e.g. site 1132 foot).
  if (!Object.hasOwn(body,'data')) {
    if (['global','head','foot'].includes(action)) return null;
    throw error('CONTRACT_DRIFT','响应缺少 data');
  }
  return require('../../../shy-api.cjs').redact(body.data,session);
}
module.exports = {read,SPECS};

'use strict';
const {buildRequest} = require('../../core/transport/admin-request.cjs');
const {parseJson, id} = require('../../core/values.cjs');
const {failure} = require('../../core/transport/read.cjs');
const {businessDetails} = require('../../core/diagnostics.cjs');
const specs = {
  'admin.album.list.v1': ['get', '/album/list', 'read'],
  'admin.album.detail.v1': ['get', '/album/{albumId}/detail', 'read'],
  'admin.album.photo.add.v1': ['form', '/album_photo/add', 'write'],
  'admin.album.create.v1': ['form', '/album/addV2', 'write']
};
function prepare(registry, session, contractId, params) {
  const spec = specs[contractId], c = registry.contracts[contractId];
  if (!spec || !c || c.path !== spec[1] || c.effect !== spec[2] || c.authKind !== 'admin' ||
    c.encoding !== (spec[0] === 'get' ? 'query' : 'form') ||
    c.method !== (spec[0] === 'get' ? 'GET' : 'POST')) throw failure('CONTRACT_UNRESOLVED', '相册协议与已注册实现失配', false);
  if (session.expired) throw failure('AUTH_EXPIRED', '所选会话已过期', false, {exitCode: 3});
  registry.validateInput(contractId, params);
  const url = contractId === 'admin.album.detail.v1' ? '/album/' + id(params.albumId) + '/detail' : c.path;
  return buildRequest(session, spec[0], url, contractId === 'admin.album.detail.v1' ? {} : params);
}
async function send(req, session, {fetcher = fetch, signal, expire = () => {}} = {}) {
  if (signal?.aborted) throw failure('CANCELLED', '发送前取消', false);
  let response;
  try {
    response = await fetcher(req.url, {...req.init, signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(60000)]) : AbortSignal.timeout(60000)});
  } catch { throw failure('NETWORK_UNKNOWN', '请求可能已发送；未重试', 'unknown'); }
  if ([401, 556].includes(response.status)) {
    expire(session); throw failure('AUTH_EXPIRED', '实际使用的会话已过期', true, {exitCode: 3});
  }
  let data;
  try { data = parseJson(await response.text()); }
  catch { throw failure('RESPONSE_INVALID', '响应不能无损解析；写入结果待核验', true); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw failure('RESPONSE_INVALID', '响应信封无效', true);
  if ([401, 556].includes(Number(data.errno))) {
    expire(session); throw failure('AUTH_EXPIRED', '实际使用的会话已过期', true, {exitCode: 3});
  }
  if (Number(data.errno) === 496) throw failure('VERSION_REQUIRED', '前端版本需要复核', true);
  if (!response.ok || !Object.hasOwn(data, 'errno') || Number(data.errno) !== 0) {
    throw failure('BUSINESS_REJECTED', '接口未接受请求；不假定没有部分副作用', true,
      businessDetails(response, data, session));
  }
  return data;
}
function reader(registry, session, deps) {
  return async (_session, method, url, params) => {
    let contractId, input = params;
    if (method === 'get' && url === '/album/list') contractId = 'admin.album.list.v1';
    const detail = /^\/album\/(\d+)\/detail$/.exec(url);
    if (method === 'get' && detail) { contractId = 'admin.album.detail.v1'; input = {albumId: detail[1]}; }
    if (!contractId) throw failure('CONTRACT_UNRESOLVED', '回查只能调用已登记的只读相册接口', false);
    return send(prepare(registry, session, contractId, input), session, deps);
  };
}
module.exports = {prepare, send, reader};

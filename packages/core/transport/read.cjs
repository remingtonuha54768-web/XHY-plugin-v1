'use strict';
const {buildRequest} = require('./admin-request.cjs');
const {parseJson} = require('../values.cjs');
const {businessDetails} = require('../diagnostics.cjs');
function failure(code, message, requestSent, extra = {}) {
  return Object.assign(Error(message), {code, requestSent, ...extra});
}
// This initial transport deliberately cannot send any catalogued write or unknown endpoint.
async function readContract(registry, contractId, session, params, {fetcher = fetch, signal, expire = () => {}} = {}) {
  const c = registry.contracts[contractId];
  if (!c || c.effect !== 'read' || c.authKind !== 'admin' || c.path.includes('{')) {
    throw failure('CONTRACT_UNRESOLVED', '该契约没有可执行的只读适配', false);
  }
  if (session.expired) throw failure('AUTH_EXPIRED', '目标会话已标记过期', false, {exitCode: 3});
  registry.validateInput(contractId, params);
  const request = buildRequest(session, {query: 'get', form: 'form', json: 'json'}[c.encoding], c.path, params);
  if (signal?.aborted) throw failure('CANCELLED', '请求发送前已取消', false);
  let res;
  try {
    res = await fetcher(request.url, {...request.init,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60000)]) : AbortSignal.timeout(60000)});
  } catch { throw failure('NETWORK_UNKNOWN', '只读请求连接失败；未重试', 'unknown'); }
  const expired = () => {
    expire();
    return failure('AUTH_EXPIRED', '实际使用的会话已过期；未切换身份', true, {exitCode: 3});
  };
  if ([401, 556].includes(res.status)) throw expired();
  let result;
  try { result = parseJson(await res.text()); }
  catch { throw failure('RESPONSE_INVALID', '响应不能无损解析为 JSON', true, {httpStatus: res.status}); }
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw failure('RESPONSE_INVALID', '响应信封无效', true);
  if ([401, 556].includes(Number(result.errno))) throw expired();
  if (Number(result.errno) === 496) throw failure('VERSION_REQUIRED', '服务端要求复核前端版本；未重试', true);
  if (!res.ok || !Object.hasOwn(result, 'errno') || Number(result.errno) !== 0) {
    throw failure('BUSINESS_REJECTED', '只读请求未成功；诊断见本地报告', true, businessDetails(res, result, session));
  }
  result.data = registry.validateResponse(contractId, result.data);
  return result;
}
module.exports = {readContract, failure};

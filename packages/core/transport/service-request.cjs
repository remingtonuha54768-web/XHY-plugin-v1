'use strict';
const admin = require('./admin-request.cjs');
const SERVICES = Object.freeze({admin:'/admin', resource:'/resource'});
function buildServiceRequest(session, service, method, endpoint, input) {
  if (!Object.hasOwn(SERVICES, service)) throw Error('未知认证服务');
  const req = admin.buildRequest(session, method, endpoint, input);
  const url = new URL(req.url);
  url.pathname = SERVICES[service] + endpoint;
  delete req.init.headers.Cookie;
  const cookies = (session.cookies || []).filter(c => (c.expires === -1 || c.expires > Date.now()/1000) &&
    ['www.shanghuiyi.com','.shanghuiyi.com','.www.shanghuiyi.com'].includes(c.domain) &&
    (url.pathname === c.path || url.pathname.startsWith(c.path.endsWith('/') ? c.path : c.path+'/')));
  if (cookies.length) req.init.headers.Cookie = cookies.map(c=>c.name+'='+c.value).join('; ');
  return {...req, url:url.toString()};
}
module.exports = {buildServiceRequest};

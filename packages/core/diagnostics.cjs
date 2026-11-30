'use strict';
// Keep useful business evidence locally without persisting session secrets.
function businessDetails(response, body, session = {}) {
  const errno = typeof body?.errno === 'number' || typeof body?.errno === 'string'
    ? Number(body.errno) : NaN;
  let message = typeof body?.errmsg === 'string' ? body.errmsg : '';
  const secrets = [session.token, session.zToken, ...(session.cookies || []).map(c => c.value)]
    .filter(v => typeof v === 'string' && v).sort((a, b) => b.length - a.length);
  for (const secret of secrets) message = message.split(secret).join('[REDACTED]');
  message = message.replace(/(?:Bearer\s+)[\w.+\/=:-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:token|z-token|authorization|cookie|password|secret)\s*[:=]\s*[^\s,;]+/gi, '[REDACTED]')
    .replace(/\b1[3-9]\d{9}\b/g, '[PHONE]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[EMAIL]');
  return {httpStatus: response.status, errno: Number.isSafeInteger(errno) ? errno : null,
    serverMessage: message.slice(0, 2048)};
}
function diagnostic(error) {
  const out = {code: error.code || 'LOCAL_ERROR', requestSent: error.requestSent ?? 'unknown'};
  for (const key of ['httpStatus', 'errno', 'serverMessage']) if (error[key] !== undefined) out[key] = error[key];
  return out;
}
module.exports = {businessDetails, diagnostic};

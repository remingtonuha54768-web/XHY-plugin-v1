'use strict';
const crypto = require('node:crypto');
const {parse, stringify, isLosslessNumber} = require('lossless-json');

function id(value, label = 'ID') {
  if (!((typeof value === 'string' && /^\d+$/.test(value)) ||
    (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0))) {
    throw Object.assign(Error(label + ' 缺失或精度不安全'), {code: 'INVALID_INPUT'});
  }
  return BigInt(value).toString();
}
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    if (Object.getPrototypeOf(value) !== Object.prototype) throw Error('仅接受普通 JSON 对象');
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  }
  if (typeof value === 'number' && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))) {
    throw Error('JSON 数字精度不安全');
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw Error('值不能准确编码为 JSON');
  return encoded;
}
function hash(value) { return crypto.createHash('sha256').update(canonical(value)).digest('hex'); }

function hashJsonText(encoded) {
  // Keep numeric literals distinct from strings while ignoring key order and whitespace.
  return hash(stringify(parse(encoded), (_key, value) => {
    if (!value || Object.getPrototypeOf(value) !== Object.prototype) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  }));
}

function parseJson(text) {
  return parse(text.replace(/^\uFEFF/, ''), (_key, value) => {
    if (!isLosslessNumber(value)) return value;
    const raw = value.toString();
    // Preserve integer identifiers before any conversion to Number, including exponent notation.
    if (/^-?\d+$/.test(raw)) {
      const n = BigInt(raw);
      return n > BigInt(Number.MAX_SAFE_INTEGER) || n < BigInt(Number.MIN_SAFE_INTEGER) ? raw : Number(raw);
    }
    const n = Number(raw);
    if (!Number.isFinite(n) || (Number.isInteger(n) && !Number.isSafeInteger(n))) {
      throw Error('非普通整数表示或数值范围不安全');
    }
    return n;
  });
}
module.exports = {id, canonical, hash, hashJsonText, parseJson};

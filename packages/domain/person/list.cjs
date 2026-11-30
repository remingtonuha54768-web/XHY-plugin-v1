'use strict';
const {id} = require('../../core/values.cjs');
function count(value) {
  if (!((typeof value === 'string' && /^\d+$/.test(value)) || typeof value === 'number') ||
      !Number.isSafeInteger(Number(value)) || Number(value) < 0) throw Error('个人列表 total 无效');
  return Number(value);
}
function validateData(data) {
  data = normalizeEmpty(data);
  if (!data || !Array.isArray(data.list)) throw Error('个人列表响应缺少 list');
  const total = count(data.total);
  for (const row of data.list) id(row?.userId, 'userId');
  return {...data, list: data.list, total};
}
function normalizeEmpty(data) {
  // Observed getPersonList empty-search response. Nonempty malformed objects still fail.
  return data && typeof data === 'object' && !Array.isArray(data) && Object.keys(data).length === 0
    ? {list: [], total: 0} : data;
}
async function listPersons(session, {page = 1, size = 100, keyword = '', identity, hasLogin} = {}, request) {
  for (const [key, value] of Object.entries({page, size})) {
    if (!Number.isSafeInteger(value) || value < 1) throw Error(key + ' 必须为正整数');
  }
  const params = {page, size, keyword};
  if (identity !== undefined) params.identity = identity;
  if (hasLogin !== undefined) params.hasLogin = hasLogin;
  const result = await request(session, 'json', '/user/manage/getPersonList', params);
  const data = normalizeEmpty(result.data);
  // Old library semantics remain unchanged; the new contract boundary performs stricter per-row validation.
  if (!Array.isArray(data?.list)) throw Error('个人列表响应缺少 list');
  return {list: data.list, total: count(data.total)};
}
async function allPersons(session, options = {}, request) {
  const rows = [], seen = new Set(); let expected;
  for (let page = 1; page <= 3000; page++) {
    const data = await listPersons(session, {...options, page}, request);
    if (expected === undefined) expected = data.total;
    if (expected !== data.total) throw Error('分页期间个人总数变化');
    for (const row of data.list) {
      const key = id(row.userId, 'userId');
      if (seen.has(key)) throw Error('分页包含重复 userId');
      seen.add(key); rows.push(row);
    }
    if (rows.length > expected) throw Error('返回记录超过 total');
    if (rows.length === expected) return {list: rows, total: expected};
    if (!data.list.length) throw Error('分页提前结束');
  }
  throw Error('分页超过 3000 页');
}
module.exports = {listPersons, allPersons, validateData};

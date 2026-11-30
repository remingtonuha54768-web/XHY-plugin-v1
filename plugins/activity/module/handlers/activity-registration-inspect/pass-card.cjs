'use strict';

const settingFields = ['themeColor', 'showJob', 'showExpireTime'];

function passCardSummary(stored) {
  if (stored !== null && (!stored || typeof stored !== 'object' || Array.isArray(stored))) {
    throw Error('通行证设置需要 JSON 对象');
  }
  const themeColor = stored?.themeColor ?? '';
  const showJob = stored?.showJob ?? true;
  const showExpireTime = stored?.showExpireTime ?? false;
  if (typeof themeColor !== 'string' || typeof showJob !== 'boolean' || typeof showExpireTime !== 'boolean') {
    throw Error('通行证设置字段格式无效');
  }
  return {configured: stored !== null, themeColor, showJob, showExpireTime};
}

function sameSettings(actual, expected) {
  return actual?.configured === expected.configured && settingFields.every(key => actual[key] === expected[key]);
}

function planSettings(before, changes) {
  const expectedAfter = {...before, ...changes, configured: true};
  const changedFields = settingFields.filter(key => expectedAfter[key] !== before[key]);
  return {expectedAfter, changedFields};
}

module.exports = {passCardSummary, sameSettings, planSettings};

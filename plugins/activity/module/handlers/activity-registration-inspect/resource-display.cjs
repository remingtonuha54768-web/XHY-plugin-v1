'use strict';

function settings(defaults, changes) {
  const keys = Object.keys(defaults);
  function same(expected, actual) {
    return Boolean(expected && actual && keys.every(key =>
      typeof expected[key] === 'boolean' && actual[key] === expected[key]));
  }
  function matches({before, expectedAfter}, after) {
    return same(expectedAfter, after?.settings) &&
      /^[a-f0-9]{64}$/.test(before?.resourceSha256) && after.resourceSha256 === before.resourceSha256;
  }
  return {defaults, changes, same, matches};
}

const display = settings({onShow: true, autoGroupNo: true, groupVisible: false}, (setting, value) => ({
  [setting]: value, ...(setting === 'onShow' && value === false ? {groupVisible: false} : {})
}));
const groupVisibility = settings({groupVisible: false, groupInsideVisible: false}, (setting, value) => ({[setting]: value}));

module.exports = {display, groupVisibility};

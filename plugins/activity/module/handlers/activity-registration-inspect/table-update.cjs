'use strict';

function matchesCapacity({before, expectedAfterSeatNum}, after) {
  return Boolean(before && after &&
    after.seatNum === expectedAfterSeatNum &&
    Number.isSafeInteger(after.resourceSeatNum) && after.resourceSeatNum >= 0 &&
    after.customerNum === before.customerNum &&
    after.tableCount === before.tableCount &&
    after.memberCount === before.memberCount &&
    /^[a-f0-9]{64}$/.test(before.tableSha256) &&
    after.tableSha256 === before.tableSha256);
}

function matchesName({before, expectedAfterTableName}, after) {
  return typeof expectedAfterTableName === 'string' &&
    matchesCapacity({before, expectedAfterSeatNum: before?.seatNum}, after) &&
    after.tableName === expectedAfterTableName && after.resourceSeatNum === before.resourceSeatNum;
}

module.exports = {matchesCapacity, matchesName};

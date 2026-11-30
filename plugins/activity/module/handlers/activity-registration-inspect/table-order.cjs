'use strict';

function sameOrder(left, right) {
  return Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
    left.every((value, index) => value === right[index]);
}

function orderAfterMove(tableIds, tableId, position) {
  const next = tableIds.slice();
  const previous = next.indexOf(tableId);
  next.splice(previous, 1);
  next.splice(position - 1, 0, tableId);
  return next;
}

function matchesTableOrder({before, expectedAfterTableIds, position}, after) {
  if (!sameOrder(after?.tableIds, expectedAfterTableIds) || after.sortOrders?.[position - 1] !== position ||
      !Array.isArray(before?.sortOrders) || !/^[a-f0-9]{64}$/.test(before.tablesSha256) || after.tablesSha256 !== before.tablesSha256 ||
      after.seatNum !== before.seatNum || after.customerNum !== before.customerNum) return false;
  return !before.sortOrders.every((sortOrder, index) => sortOrder === index + 1) ||
    sameOrder(before.sortOrders, after.sortOrders);
}

module.exports = {sameOrder, orderAfterMove, matchesTableOrder};

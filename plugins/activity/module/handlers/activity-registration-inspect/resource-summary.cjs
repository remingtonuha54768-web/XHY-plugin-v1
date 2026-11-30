'use strict';

function resourceAllocationSummary(rows) {
  return {resourceCount: rows.length, tableCount: rows.filter(row => Boolean(row.tableNo)).length,
    groupCount: rows.filter(row => Boolean(row.groupNo)).length};
}

module.exports = {resourceAllocationSummary};

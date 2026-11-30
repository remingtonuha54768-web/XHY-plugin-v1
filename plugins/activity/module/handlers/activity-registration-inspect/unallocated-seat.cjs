'use strict';

function matchesUnallocatedSeat({before, expectedAfterUnallocatedSeat}, after) {
  return typeof expectedAfterUnallocatedSeat === 'string' && after?.unallocatedSeat === expectedAfterUnallocatedSeat &&
    /^[a-f0-9]{64}$/.test(before?.resourceSha256) && after.resourceSha256 === before.resourceSha256;
}

module.exports = {matchesUnallocatedSeat};

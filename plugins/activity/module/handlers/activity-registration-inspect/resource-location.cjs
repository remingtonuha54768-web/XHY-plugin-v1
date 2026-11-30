'use strict';

function sameLocation(left, right) {
  if (left === null || right === null) return left === right;
  return Boolean(left && right && left.latitude === right.latitude && left.longitude === right.longitude);
}

function matchesResourceLocation({before, expectedAfterLocation}, after) {
  return Boolean(after && sameLocation(after.location, expectedAfterLocation) &&
    /^[a-f0-9]{64}$/.test(before?.resourceSha256) && after.resourceSha256 === before.resourceSha256);
}

module.exports = {sameLocation, matchesResourceLocation};

'use strict';

const fields = ['agendaId', 'resourceLink'];

function sameAssociations(left, right) {
  return Boolean(left && right && fields.every(field => left[field] === right[field]));
}

function changedFields(before, after) {
  return fields.filter(field => before[field] !== after[field]);
}

function matchesResourceAssociations({before, expectedAfterAssociations}, after) {
  return Boolean(before && after && after.resourceName === before.resourceName &&
    sameAssociations(expectedAfterAssociations, after) &&
    /^[a-f0-9]{64}$/.test(before.resourceSha256) && after.resourceSha256 === before.resourceSha256);
}

module.exports = {sameAssociations, changedFields, matchesResourceAssociations};

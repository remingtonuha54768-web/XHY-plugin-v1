'use strict';

function matchesResourceName({before, expectedAfterResourceName}, after) {
  return Boolean(before && typeof expectedAfterResourceName === 'string' && after?.resourceName === expectedAfterResourceName &&
    after.agendaId === before.agendaId && after.resourceLink === before.resourceLink &&
    /^[a-f0-9]{64}$/.test(before.resourceSha256) && after.resourceSha256 === before.resourceSha256);
}

function resourceReferences({agendaId, resourceLink}) {
  return {agendaId, hasResourceLink: resourceLink !== null};
}

module.exports = {matchesResourceName, resourceReferences};

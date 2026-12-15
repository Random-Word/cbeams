(function (root, factory) {
  const node = typeof module === "object" && module.exports;
  const api = factory(node ? require("./spectral-law.js") : root.SpectralLaw);
  if (node) module.exports = api;
  else root.CbeamsOrdinaryRules = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Spectral) {
  "use strict";
  const DEFAULT_VERSION = 21;
  const SKIRMISH_V1 = "skirmish-v1", SKIRMISH_V2 = "skirmish-v2", SKIRMISH_V3 = "skirmish-v3";
  const secureSkirmish = id => id === SKIRMISH_V2 || id === SKIRMISH_V3;
  const FUSE_POLICIES = Object.freeze(["strike-armed-v1"]);
  const { jamCeiling, maxTaskBands, automaticAllocation } = Spectral.LAW;
  const law = Object.freeze({
    spectralLaw: Spectral.LAW,
    jamCeiling, maxTaskBands, automaticAllocation,
    fusePolicies: FUSE_POLICIES, defaultFusePolicy: "strike-armed-v1",
    warheadProximityPolicy: "physical-hull-v1", surfaceAvoidancePolicy: "commander-consent-v1",
    skirmishScenarios: Object.freeze([SKIRMISH_V1, SKIRMISH_V2, SKIRMISH_V3]),
    patternSorties: true, patternSortiesWithHeuristic: true, strikePlans: true,
  });
  const supportedVersions = Object.freeze([21]);
  const versionError = `rulesVersion must be ${DEFAULT_VERSION}.`;
  const forVersion = version => version === DEFAULT_VERSION ? law : null;
  return Object.freeze({ DEFAULT_VERSION, SKIRMISH_V1, SKIRMISH_V2, SKIRMISH_V3, secureSkirmish,
    FUSE_POLICIES, supportedVersions, versionError, forVersion, law });
});

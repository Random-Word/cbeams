(function (root, factory) {
  const node = typeof module === "object" && module.exports;
  const api = factory(node ? require("./spectral-law.js") : root.SpectralLaw);
  if (node) module.exports = api;
  else root.CbeamsOrdinaryRules = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Spectral) {
  "use strict";
  const DEFAULT_VERSION = 20;
  const SKIRMISH_V1 = "skirmish-v1", SKIRMISH_V2 = "skirmish-v2", SKIRMISH_V3 = "skirmish-v3";
  const secureSkirmish = id => id === SKIRMISH_V2 || id === SKIRMISH_V3;
  const FUSE_POLICIES = Object.freeze(["closest-approach-v1", "strike-armed-v1"]);
  const legacy = Object.freeze({
    spectralLaw: Spectral.LAW, fusePolicies: Object.freeze([]), defaultFusePolicy: null,
    warheadProximityPolicy: "legacy-v1", surfaceAvoidancePolicy: "automatic-v1",
    skirmishScenarios: Object.freeze([SKIRMISH_V1, SKIRMISH_V2]),
    patternSorties: false, patternSortiesWithHeuristic: false,
  });
  const v18 = Object.freeze({ ...legacy, fusePolicies: FUSE_POLICIES, defaultFusePolicy: "strike-armed-v1" });
  const v20 = Object.freeze({ ...v18, patternSorties: true });
  const versions = Object.freeze({
    17: legacy, 18: v18, 19: v18, 20: v20,
    21: Object.freeze({ ...v20, skirmishScenarios: Object.freeze([...v20.skirmishScenarios, SKIRMISH_V3]),
      patternSortiesWithHeuristic: true, strikePlans: true,
      warheadProximityPolicy: "physical-hull-v1", surfaceAvoidancePolicy: "commander-consent-v1",
      spectralLaw: Object.freeze({ ...Spectral.LAW, jamCeiling: 120, maxTaskBands: 7, automaticAllocation: true }) }),
  });
  const supportedVersions = Object.freeze(Object.keys(versions).map(Number));
  const versionError = `rulesVersion must be one of ${supportedVersions.join(", ")}.`;
  // Only the stored number crosses checkpoints; the immutable law is selected on use.
  const forVersion = version => Number.isInteger(version) && Object.hasOwn(versions, version) ? versions[version] : null;
  return Object.freeze({ DEFAULT_VERSION, SKIRMISH_V1, SKIRMISH_V2, SKIRMISH_V3, secureSkirmish,
    FUSE_POLICIES, supportedVersions, versionError, forVersion, legacy });
});

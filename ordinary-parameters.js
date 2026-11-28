(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CbeamsOrdinaryParameters = api;
})(typeof globalThis === "object" ? globalThis : this, function () {
  "use strict";
  // Ordinary game rules, independent of the combat laboratory's presets.
  // SYSTEM supplies public-body gravity and surfaces through native callbacks.
  return Object.freeze({
    c: 299792.458, mu: 0, centralRadius: 0, maxSpeed: 600, minimumCommanderWindow: 60,
    scoutWidth: 1.4, scoutDuty: 1, targeterWidth: .7, targeterDuty: .85,
    sensorCadence: .5, processingLatency: .35, bearingNoise: .004,
    delayNoise: .001 * 80 / 299792.458, minSNR: .08, signalScale: 2000000, sensorPower: 10,
    laserPower: 50, pulseDuration: .08, laserCadence: .8,
    beamWaist: .25, beamDivergence: .0003,
    hitThreshold: .12, priority: "time-to-impact",
    assumedTargetRadius: 1.2, assumedAcceleration: .2, replayLag: 12,
    shieldCapacity: 130, shieldRecharge: 12, shieldWidth: 2.2,
    shieldMass: 14, shieldCooldown: 30, shieldBrightness: .5,
    shieldHeadingMode: "fixed", shieldHeadingOffset: 0,
    deceptionMode: "none", deceptionWidth: 2.5, deceptionHeading: Math.PI,
    concealFactor: .04, displacement: .075, jamPower: 5, blastRadius: 12, thrustScale: 1,
    proximityRange: 6, proximityArmingDelay: .5,
    coldSignature: .3, warmSignature: 6, trackerMode: "gravity", reportLink: "em",
  });
});

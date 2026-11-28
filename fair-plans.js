/*
 * Fixed candidates for a bounded coarse-prior terminal experiment, not a
 * hidden-information campaign or replacements for the legacy stress catalogs.
 * Only functional modules cost points. Hulls are internal vessel bookkeeping.
 *
 * Author either team's units with modules:['drive','sensor','laser',...]
 * or an equivalent count map. Attack units may carry shields/interceptors and
 * defense units may carry any weapon/deceiver; these four examples are not an
 * API restriction. Defense units use placement or a bounded own-fleet offset;
 * attack units use an approachAngle within the common broad public prior.
 * An attached payload uses {id,modules,mountAngle,standingOrder:{trigger:
 * 'delivered-contact',priority:'first'|'grouped'|'larger'}}.
 * All payload points and mass are paid before release. The backend performs
 * separation and damage/inventory accounting; this catalog cannot launch by
 * making a free copy. Larger preference never uses actual enemy hull size.
 */
(function (root, factory) {
  "use strict";
  const api = factory(typeof module === "object" && module.exports ? require("./module-physics.js") : root.ModulePhysics);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FairPlans = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Physical) {
  "use strict";
  function freeze(value) {
    if (value && typeof value === "object") {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
    return value;
  }
  const MODULE_COSTS = freeze({ hull: 0, drive: 1, sensor: 2, warhead: 1, shield: 2, deceiver: 2, laser: 3, capture: 3, "quantum-endpoint": 2 });
  const MODULE_PHYSICS = freeze({
    hull: { points: 0, mass: 0, radius: 1.2, signature: 0.3 },
    drive: { points: 1, hp: 18, mass: 1, maxForce: Physical.DRIVE.ratedForce },
    sensor: { points: 2, hp: 35, mass: 1 },
    laser: { points: 3, hp: 50, mass: 1 },
    warhead: { points: 1, hp: 24, mass: 1 },
    shield: { points: 2, hp: 35, mass: 1 },
    deceiver: { points: 2, hp: 20, mass: 1 },
    capture: { points: 3, hp: 35, mass: 1 },
    "quantum-endpoint": { points: 2, hp: 0, mass: 0 },
  });
  // Every drive-force read goes through ModulePhysics.driveRatedForce so engine
  // modifiers (emergency power) compose in one place. Ships are bundles of unit-mass modules.
  const driveRatedForce = Physical.driveRatedForce;
  const standard = { hull: 1, drive: 1, sensor: 1, laser: 1 };
  const DEFENSE_PLANS = freeze([
    {
      id: "fair-mobile-pair", name: "Mobile sensor/laser pair", budgetPoints: 14,
      description: "Two seven-point sensor/laser platforms, each with twin drives for predetermined bounded evasive burns.",
      units: [
        { id: "objective", objective: true, placement: "fleet", modules: { ...standard, drive: 2 }, doctrine: "evasive" },
        { id: "wing", objective: true, placement: "wing", modules: { ...standard, drive: 2 }, doctrine: "evasive" },
      ],
      notes: ["Both platforms carry seven points of modules and share the compact-fleet blast tag; the full fourteen-point allowance is spent.", "Evasion is own-state/time based, not a reaction to truth or laser hits; neither platform receives the other's future burn orders."],
    },
    {
      id: "fair-heavy-deception", name: "Concentrated guns and concealment escort", budgetPoints: 14,
      description: "Nine-point gunship protected by a five-point sensor/concealment escort along the public approach axis.",
      units: [
        { id: "objective", objective: true, placement: "fleet", modules: { hull: 1, drive: 1, sensor: 1, laser: 2 }, doctrine: "coast" },
        { id: "conceal-escort", placement: "escort", modules: { hull: 1, drive: 1, sensor: 1, deceiver: 1 }, deceptionMode: "conceal", deceptionTarget: "objective", doctrine: "coast" },
      ],
      notes: ["The escort modifies only the assigned gunship's otherwise detectable returns, only for enemy sensors inside the escort's fixed public-axis sector. The escort itself remains exposed.", "The escort's purchased sensor adds a separated viewpoint and light-delayed reports, not a weapon; both lasers remain on the objective."],
    },
    {
      id: "fair-seeker-escort", name: "Shielded fleet and attached seeker interceptor", budgetPoints: 14,
      description: "Eight-point shielded objective plus six-point attached seeker interceptor with three drives.",
      units: [
        {
          id: "objective", objective: true, placement: "fleet",
          modules: { hull: 1, drive: 1, sensor: 1, laser: 1, shield: 1 }, doctrine: "coast",
          payloads: [{
            id: "seeker-1", modules: { hull: 1, drive: 3, sensor: 1, warhead: 1 }, doctrine: "guided",
            mountAngle: Math.PI / 2,
            standingOrder: { trigger: "delivered-contact", priority: "grouped", doctrine: "guided" },
          }],
        },
      ],
      notes: ["All six interceptor points and their mass are paid before launch; its extra drives improve post-release steering, not carrier thrust. The vessel container costs nothing.", "Detachment inherits carrier velocity without a free kick or solved interception course; its paid seeker then guides.", "The payload starts attached: close detonation after release can kill its friendly carrier."],
    },
    {
      id: "fair-axis-picket", name: "Public-axis specialized armed picket", budgetPoints: 14,
      description: "Six-point fleet and eight-point forward laser picket with two paid sensors.",
      units: [
        { id: "objective", objective: true, placement: "fleet", modules: standard, doctrine: "coast" },
        { id: "picket", placement: "picket", modules: { ...standard, sensor: 2 }, doctrine: "coast", sensorWidth: 1.4 },
      ],
      notes: ["The fixed picket is allocated along a broad public approach axis, never repositioned for a particular attack angle.", "Its second sensor strengthens active acquisition inside the same narrow sector; its detached gun and concentrated sensing do not grant omnidirectional coverage.", "Hull radios carry light-delayed reports; initial deployment is prescribed, not a free optimized orbit or node."],
    },
  ].map(plan => ({ ...plan, reportLink: "em" })));
  const seeker = { id: "plain", modules: { hull: 1, drive: 2, sensor: 1, warhead: 1 }, approachAngle: 0, maneuver: "none", deceptionMode: "none" };
  const decoy = { id: "drive-decoy", modules: { hull: 1, drive: 2 }, approachAngle: 0.2, doctrine: "evasive" };
  const jammer = { id: "jammer", modules: { hull: 1, drive: 2, deceiver: 1 }, approachAngle: -0.15, doctrine: "evasive", deceptionMode: "jam" };
  const gun = { id: "flank-laser", modules: { hull: 1, drive: 2, sensor: 1, laser: 1 }, approachAngle: 0.65, maneuver: "jink" };
  const copies = (vehicle, count) => Array.from({ length: count }, (_, i) => ({ ...vehicle, id: `${vehicle.id}-${i + 1}` }));
  function uniformBudgets(vehicle, description) {
    return Object.fromEntries([[7, 1], [14, 2], [28, 4], [56, 8]].map(([points, count]) => [points, {
      description, vehicles: copies(vehicle, count),
    }]));
  }
  const shieldSeeker = { ...seeker, id: "shield", modules: { ...seeker.modules, shield: 1 } };
  const displacedSeeker = { ...seeker, id: "displace", modules: { ...seeker.modules, deceiver: 1 }, deceptionMode: "displace" };
  const ATTACK_PLANS = freeze([
    {
      id: "fair-plain", name: "Paid seekers with budgeted support",
      description: "Fully spent strike packages with twin-drive seekers and powered support: extra thrust serves local guidance or precommitted evasion.",
      vehicles: [seeker],
      budgetPlans: {
        7: { description: "One five-point seeker plus a two-point sensorless decoy. Both have twin drives; the decoy's prescribed evasive burns provide a competing signature, not target acquisition.", vehicles: [seeker, decoy] },
        14: { description: "Two five-point seekers plus a four-point jammer escort. The sensorless twin-drive escort follows precommitted evasive burns and directs noise toward the public defender region.", vehicles: [...copies(seeker, 2), jammer] },
        28: { description: "Four five-point seekers with two four-point jammer escorts on separated approach bearings. Every seeker acquires locally; twin-drive sensorless jammers use precommitted evasion.", vehicles: [...copies(seeker, 4), jammer, { ...jammer, id: "jammer-right", approachAngle: 0.15 }] },
        56: { description: "Eight five-point seekers, two seven-point flanking laser craft and a two-point decoy. Twin drives support seeker steering, laser jinks and sensorless decoy evasion.", vehicles: [...copies(seeker, 8), ...copies({ ...gun, approachAngle: 0.5 }, 2), { ...decoy, approachAngle: 0.35 }] },
      },
    },
    { id: "fair-shield", name: "Paid-seeker frontal shield", description: "Seven-point twin-drive seekers retain fixed frontal shields; additional thrust helps steer the heavier load.", vehicles: [shieldSeeker], budgetPlans: uniformBudgets(shieldSeeker, "A fully spent salvo of seven-point shielded seekers, each with two drives, a paid sensor and a warhead. Each acquires independently.") },
    { id: "fair-displace", name: "Paid-seeker displacement", description: "Seven-point twin-drive seekers combine local guidance with directional self-displacement, not a free precise trajectory.", vehicles: [displacedSeeker], budgetPlans: uniformBudgets(displacedSeeker, "A fully spent salvo of seven-point self-displacing seekers, each with two drives, its own sensor, a warhead and a fixed forward deceiver.") },
    { id: "fair-flank-laser", name: "Public-prior flanking laser craft", description: "Seven-point twin-drive sensor/laser craft use bounded jinks; attackers are not restricted to warheads.", vehicles: [gun], budgetPlans: uniformBudgets(gun, "A fully spent formation of seven-point flanking laser craft, each with two drives and a paid sensor. Each acquires independently and follows a bounded jink program.") },
  ].map(plan => ({ ...plan, reportLink: "em", shareSensorReports: false })));
  const BUDGET_REGIMES = freeze([
    { id: "defense-favored", label: "0.5× requested budget", ratio: 0.5 },
    { id: "parity", label: "1× requested budget", ratio: 1 },
    { id: "attacker", label: "2× requested budget", ratio: 2 },
    { id: "overwhelming", label: "4× requested budget", ratio: 4 },
  ]);
  const KNOWLEDGE_ASSUMPTIONS = freeze({
    trialType: "Bounded coarse-region terminal experiment; not full hidden-information AI competition.",
    startingKnowledge: "COARSE_SEARCH_REGION",
    sharedPublic: ["Coarse objective region and arrival-time prior", "Broad approach axis, not exact attack angle", "Module prices, public gravity/propagation physics, fixed candidate doctrine descriptions"],
    attackerUnknown: ["True fleet initial position/velocity", "Truth seed", "Current enemy position, commands, hits or future burns"],
    runtimeInformation: "Own hardware/state and locally delivered sensor Gaussian estimates only; active acquisition establishes range.",
    communications: "Hull radios carry light-delayed reports and missile commitments. Catalog attackers share commitments/capability rather than every raw exposure; each seeker acquires locally. No instantaneous shared pose.",
    controls: "No-defense means friendly weapons disabled only: sensing, maneuver, shield and deception remain enabled.",
    limits: ["Attached payloads detach only after delivered-contact standing orders; no launch kick", "Larger-contact preference uses only an available measured extent proxy, otherwise explicitly falls back to earliest", "No thermal/radiator mechanics", "Directional deception of one assigned allied vessel per emitter; genuine target visibility required", "Fixed known candidate doctrines, no new outcome-driven attack optimization", "Failed acquisition/course miss is an attack failure, not grounds to reject a trial"],
    legacy: "Existing attack/defense catalogs remain disclosed-ephemeris stress baselines and are not overwritten.",
  });
  const CONTRACT = freeze({
    version: "fair-terminal-2",
    defenseBudgetPoints: 14,
    driveForcePerModule: MODULE_PHYSICS.drive.maxForce,
    guidanceCadence: 0.5,
    maxAttackers: 24,
    catalogSize: "Four defense candidates × four attack doctrines with authored 7/14/28/56-point purchase lists; run only a small checkpointed subset.",
    manifest: "Either team may author modules using a count map or list of names/{type,count}. Hulls are free internal containers, not purchased modules; the optional legacy hull:1 marker is accepted. Payload module costs are recursive. Existing container mass remains a numerical approximation until arbitrary splitting is implemented.",
    scaling: "Budgets remain allowances. Current authored defenses and 7/14/28/56-point attack packages deliberately spend them in full on functional modules; custom/player fleets may underspend. Unsupported catalog allowances fail explicitly. Custom patterns repeat until unaffordable.",
    guidance: "commandFor({own,tracks,prior,controller,payloads,physics,time}) returns bounded {fx,fy,mode,trackId,launch?}; launch is {reserveId,trackId}. Only delivered ranged estimates permit target-specific guidance.",
    shieldCalibration: "Backend may use fixed-energy angular efficiency referenceArc/width with explicit bounds; this catalog does not alter the bank or silently buff shields.",
  });
  function moduleCounts(value) {
    const counts = Object.create(null);
    if (Array.isArray(value)) {
      for (const item of value) {
        const type = typeof item === "string" ? item : item && item.type;
        const count = typeof item === "string" || item && item.count === undefined ? 1 : item && item.count;
        if (!Object.prototype.hasOwnProperty.call(MODULE_COSTS, type) || !Number.isSafeInteger(count) || count < 0 || count > 8) throw new Error("Invalid module purchase.");
        counts[type] = (counts[type] || 0) + count;
      }
    } else if (value && typeof value === "object") Object.assign(counts, value);
    else throw new Error("Modules require a count map or list.");
    for (const [type, count] of Object.entries(counts)) if (!Object.prototype.hasOwnProperty.call(MODULE_COSTS, type) || !Number.isSafeInteger(count) || count < 0 || count > 8) throw new Error("Invalid module purchase.");
    if (counts.hull === undefined) counts.hull = 1;
    if (counts.hull !== 1) throw new Error("The optional internal hull marker must be 1; hulls cannot be purchased.");
    return { ...counts };
  }
  function vehicleCost(vehicle, depth = 0) {
    if (depth > 1) throw new Error("Nested payloads are not supported in this terminal iteration.");
    const modules = moduleCounts(vehicle && vehicle.modules);
    let cost = 0;
    for (const [type, count] of Object.entries(modules)) cost += MODULE_COSTS[type] * count;
    for (const payload of vehicle.payloads || []) cost += vehicleCost(payload, depth + 1);
    return cost;
  }
  function budgetFor(defense, regime) {
    const ratio = typeof regime === "number" ? regime : regime && regime.ratio;
    if (!Number.isFinite(ratio) || ratio < 0 || ratio > 4) throw new Error("Budget ratio must be in [0,4].");
    return Math.floor(defense.budgetPoints * ratio);
  }
  return freeze({ DEFENSE_PLANS, ATTACK_PLANS, BUDGET_REGIMES, KNOWLEDGE_ASSUMPTIONS, CONTRACT, MODULE_COSTS, MODULE_PHYSICS, driveRatedForce, moduleCounts, vehicleCost, budgetFor });
});

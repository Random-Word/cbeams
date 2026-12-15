// Constants, publication/snapshot helpers, history/light-cone kinematics, and scenario runners for combat-model.
(function (root, factory) {
  "use strict";
  const node = typeof module === "object" && module.exports;
  const api = factory(
    node ? require("./module-physics.js") : root.ModulePhysics,
    node ? require("./contact-targeting.js") : root.ContactTargeting,
    node ? require("./orbital-kinematics.js") : root.CbeamsOrbitalKinematics,
    node ? require("./dev-flags.cjs") : null
  );
  if (node) module.exports = api;
  else root.CombatHelpers = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Physical, Targeting, Kinematics, DevFlagsMod) {
  "use strict";
  const immutablePublications = (() => {
    let current = new WeakSet(), previous = new WeakSet(), additions = 0;
    return {
      has(value) { return current.has(value) || previous.has(value); },
      add(value) {
        // Weak entries can still leave a large backing table after transient publications.
        if (additions === 32768) { previous = current; current = new WeakSet(); additions = 0; }
        current.add(value); additions++;
      },
    };
  })();
  const TAU = 2 * Math.PI;
  const FIRE_POLICIES = Object.freeze(["nearest", "time-to-impact", "weakest", "threat-utility", "weighted-threat"]);
  const ATTACK_BUDGET = 12;
  const MODULE_CATALOG = Object.freeze({
    hull: Object.freeze({ points: 0, note: "Internal vessel bookkeeping, not a purchased module; EM radio included." }),
    drive: Object.freeze({ points: 1 }), warhead: Object.freeze({ points: 1 }),
    sensor: Object.freeze({ points: 2 }), laser: Object.freeze({ points: 3 }),
    shield: Object.freeze({ points: 2 }), deceiver: Object.freeze({ points: 2 }),
    capture: Object.freeze({ points: 3 }),
    "quantum-endpoint": Object.freeze({ points: 2, note: "Two installed endpoints per relay pair; no additional physical mass modeled." }),
  });
  const FAIR_MODULE_PHYSICS = freeze({
    hull: { mass: 0, radius: 1.2, signature: 0.3 }, drive: { mass: 1, hp: 18, maxForce: Physical.DRIVE.ratedForce },
    sensor: { mass: 1, hp: 35 }, laser: { mass: 1, hp: 50 }, warhead: { mass: 1, hp: 24 },
    shield: { mass: 1, hp: 35 }, deceiver: { mass: 1, hp: 20 }, capture: { mass: 1, hp: 35 }, "quantum-endpoint": { mass: 0, hp: 0 },
  });
  const driveRatedForce = Physical.driveRatedForce;
  const PLAN_CONTRACT = Object.freeze({
    maxAttackers: 24, defaultAttackBudget: ATTACK_BUDGET, launchDistance: Math.hypot(160, -100),
    packAngleSpacing: 0.016,
    defense: "id,name,description,config (supported controller fields),notes,budget (metadata only)",
    attack: "id,name,description,hypothesis,targetDefenseIds,vehicles,notes,budgetPoints (optional ordered-pattern prefix budget)",
    vehicle: "id,armed,shield,deceptionMode,approachAngle (radians ±π),impactTime (10..300 seconds),maneuver,shieldFacingOffset,deceptionFacingOffset (radians ±π)",
    options: "seed,policyOverride,noDefense,duration,dt,sampleInterval,attackBudgetPoints",
    scaling: "Explicit budget repeats the ordered vehicle pattern, stopping at the first unaffordable vehicle or 24 attackers. Duplicate launch bearings are separated by deterministic 0.016-radian offsets, at the same radius. Unspendable budget remains unspent.",
    costs: "Shared provisional experiment costs, not calibrated economy. Defense quantum relay installs two costed endpoints; EM radios are included in hulls.",
  });
  const LIMITS = Object.freeze({ maxSteps: 40000, maxBodies: 32, maxModuleGroupBodies: 256, maxFrames: 1500, maxDuration: 300, maxEvents: 50000, maxMeasurements: 250000, maxPending: 20000, pendingPerRelayPathBody: 2, maxContacts: 128, contactsPerSourceTarget: 2, maxThrust: 100 });
  const DEFAULTS = Object.freeze({
    seed: 1573, dt: 0.05, duration: 90, sampleInterval: 0.3,
    c: 80, mu: 900, centralRadius: 24, maxSpeed: 18,
    scoutWidth: TAU, scoutDuty: 1, targeterWidth: 0.55, targeterDuty: 0.85,
    sensorCadence: 0.5, processingLatency: 0.35, bearingNoise: 0.004,
    delayNoise: 0.001, minSNR: 0.08, signalScale: 20000, sensorPower: 10,
    laserPower: 1000, pulseDuration: 0.08, laserCadence: 0.8,
    beamWaist: 0.25, beamDivergence: 0.003,
    hitThreshold: 0.22, priority: "time-to-impact",
    assumedTargetRadius: 1.2, assumedAcceleration: 0.025,
    shieldCapacity: 130, shieldRecharge: 12, shieldWidth: 2.2,
    shieldMass: 14, shieldCooldown: 30, shieldBrightness: 0.5,
    shieldHeadingMode: "fixed", shieldHeadingOffset: 0, deceptionMode: "none", deceptionWidth: 2.5,
    deceptionHeading: Math.PI, concealFactor: 0.04, displacement: 0.075,
    jamPower: 5, blastRadius: 12, thrustScale: 1,
    layout: "legacy", reportLink: "local", trackerMode: "cv", attackerMode: "coast",
    picketLead: 0.55, picketOffset: 10, picketWidth: 1.4,
    jinkForce: 2.4, jinkDuration: 0.8, jinkInterval: 5,
    coldSignature: 0.3, warmSignature: 0, noDefense: false, replayLag: 12, experimentShield: false,
  });
  const preset = (id, name, description, defaults = {}) => ({
    id, name, description, summary: description, defaults,
    objectives: ["Compare delivered evidence, autonomous decisions and physical outcomes."],
    observe: ["Truth and tracks differ.", "Change one control and repeat the same seed."],
  });
  const PRESETS = [
    preset("covert-pass", "Covert orbital pass", "A concealed ship follows a curved pass behind a moving patrol.", { duration: 100, deceptionMode: "conceal" }),
    preset("sneak-attack", "Concealed sneak attack", "An attenuated warhead approaches a moving orbital patrol.", { deceptionMode: "conceal", concealFactor: 0.002, scoutDuty: 0.55, targeterDuty: 0.6 }),
    preset("missile-defense", "Direct missile defense", "A bright single warhead on a declared preplanned orbital interception course."),
    preset("shield-saturation", "Directional shield saturation", "A shielded incoming warhead trades mass for a finite recharging beam deflector.", { shieldRecharge: 18 }),
    preset("decoy-salvo", "Deception and decoy salvo", "Physical unarmed decoys compete for observation and fire-control resources.", { deceptionMode: "displace", laserCadence: 1.4, laserPower: 450 }),
    preset("moving-formation", "Moving orbital formation", "Three independently orbiting tagged ships; any warhead contact destroys the entire compact formation.", { duration: 100, laserCadence: 1.8, laserPower: 50 }),
  ];
  const experimentDefaults = { duration: 60, layout: "fleet-only", trackerMode: "gravity", coldSignature: 0.3, warmSignature: 6,
    scoutWidth: 1.4, targeterWidth: 0.7, laserPower: 50, hitThreshold: 0.12, assumedAcceleration: 0.2 };
  PRESETS.push(
    preset("picket-baseline", "Equal-budget fleet defense", "Two fleet hulls share the same two-sensor, two-laser budget used by detached layouts.", experimentDefaults),
    preset("picket-warning", "Outward warning picket", "A detached independently orbiting sensor/laser hull faces the declared initial approach.", { ...experimentDefaults, layout: "warning-picket", reportLink: "em" }),
    preset("picket-rear", "Rear-facing laser picket", "A detached sensor/laser hull looks back toward the fleet; acquisition can occur after missile passage.", { ...experimentDefaults, layout: "rear-picket", reportLink: "local" }),
    preset("picket-relay", "Sensor-only EM relay", "One sensor is detached; both installed lasers remain at the fleet. Reports travel as ordinary EM.", { ...experimentDefaults, layout: "sensor-relay", reportLink: "em" }),
    preset("picket-quantum", "Sensor-only quantum reports", "Same hull/module budget as EM relay; only the report transport leg is removed.", { ...experimentDefaults, layout: "sensor-relay", reportLink: "quantum" }),
    preset("orbital-jink", "Preplanned orbital jinks", "Bounded seeded lateral burns with a mission-solved launch velocity; gravity-aware tracking does not know the burn schedule.", { ...experimentDefaults, attackerMode: "jink" })
  );
  const numeric = (key, label, group, min, max, step, tooltip = "") => ({ key, label, group, type: "number", unit: "scaled", min, max, step, tooltip });
  const PARAMETER_SCHEMA = [
    numeric("seed", "Deterministic seed", "Approach", 0, 4294967295, 1),
    numeric("duration", "Horizon", "Approach", 10, 300, 5),
    numeric("dt", "Integration step", "Approach", 0.01, 0.2, 0.01),
    numeric("c", "Signal / laser speed", "Approach", 20, 200, 5),
    numeric("mu", "Central gravity μ", "Approach", 0, 5000, 100),
    numeric("thrustScale", "Prescribed burn thrust", "Approach", 0, 3, 0.1, "Force / attached mass; no hidden-target guidance."),
    numeric("scoutWidth", "Scout angular window", "Sensors", 0.1, TAU, 0.1),
    numeric("scoutDuty", "Scout duty", "Sensors", 0, 1, 0.05),
    numeric("targeterWidth", "Cued targeting window", "Sensors", 0.03, TAU, 0.05),
    numeric("targeterDuty", "Targeting duty", "Sensors", 0, 1, 0.05),
    numeric("sensorCadence", "Sample cadence", "Sensors", 0.1, 4, 0.1),
    numeric("processingLatency", "Report latency", "Sensors", 0, 10, 0.1),
    numeric("bearingNoise", "Bearing noise (rad)", "Sensors", 0, 0.1, 0.001),
    numeric("delayNoise", "Coded delay noise", "Sensors", 0, 0.1, 0.001),
    numeric("minSNR", "Detection floor", "Sensors", 0, 5, 0.02),
    numeric("sensorPower", "Installed active sensor power", "Sensors", 0, 100, 1, "Per sensor, normalized to 10 scaled units in the illustrative active-return SNR law."),
    numeric("laserPower", "Laser power", "Laser", 0, 3000, 50),
    numeric("pulseDuration", "Pulse dose duration", "Laser", 0.01, 0.3, 0.01, "One finite-speed point pulse carries power × duration; not a sustained beam."),
    numeric("laserCadence", "Fire-control cadence", "Fire control", 0.1, 8, 0.1),
    numeric("beamDivergence", "Effective beam divergence", "Laser", 0.0001, 0.03, 0.0005),
    numeric("beamWaist", "Beam waist", "Laser", 0.05, 3, 0.05),
    numeric("hitThreshold", "Minimum hit probability", "Fire control", 0, 1, 0.05),
    { key: "priority", label: "Priority", group: "Fire control", type: "select", options: FIRE_POLICIES.map(value => ({ value, label: value })) },
    numeric("shieldCapacity", "Deflection energy capacity", "Shield", 0, 500, 10),
    numeric("shieldRecharge", "Shield recharge / time", "Shield", 0, 100, 2),
    numeric("shieldWidth", "Protected full arc (rad)", "Shield", 0.05, TAU, 0.1),
    numeric("shieldMass", "Shield module mass", "Shield", 0, 80, 2),
    numeric("shieldCooldown", "Post-hit recharge delay", "Shield", 0, 120, 0.1),
    numeric("shieldBrightness", "Active shield emission", "Shield", 0, 5, 0.1),
    numeric("shieldHeadingOffset", "Shield facing offset (rad)", "Shield", -Math.PI, Math.PI, 0.1, "Fixed offset from declared defended direction; use to study flanking."),
    { key: "deceptionMode", label: "Deception", group: "Deception", type: "select", options: ["none", "conceal", "displace", "jam"].map(value => ({ value, label: value })) },
    numeric("concealFactor", "Conceal transmission factor", "Deception", 0, 1, 0.02),
    numeric("displacement", "Coherent bearing bias (rad)", "Deception", -0.3, 0.3, 0.01),
    numeric("jamPower", "Directional noise / emission", "Deception", 0, 20, 0.5),
    numeric("deceptionWidth", "Deceiver full arc (rad)", "Deception", 0.05, TAU, 0.1),
    numeric("blastRadius", "Warhead blast radius", "Warhead", 0, 50, 1),
    ...["layout", "reportLink", "trackerMode", "attackerMode"].map(key => ({
      key, label: ({ layout: "Equal-budget deployment", reportLink: "Report transport", trackerMode: "Tracker prediction", attackerMode: "Preplanned maneuver" })[key],
      group: "Pickets & evasion", type: "select", options: ({
        layout: ["legacy", "fleet-only", "warning-picket", "rear-picket", "sensor-relay"],
        reportLink: ["local", "em", "quantum"], trackerMode: ["cv", "gravity"], attackerMode: ["coast", "jink"],
      })[key].map(value => ({ value, label: value })),
    })),
    numeric("picketLead", "Forward fraction of initial approach", "Pickets & evasion", 0.1, 0.9, 0.05, "Placement uses the declared launch corridor, not a runtime contact."),
    numeric("picketOffset", "Off-axis picket baseline", "Pickets & evasion", -50, 50, 2),
    numeric("picketWidth", "Picket scout / uncued active arc", "Pickets & evasion", 0.1, TAU, 0.1),
    numeric("jinkForce", "Lateral maneuver force", "Pickets & evasion", 0, 100, 0.2, "Seeded fixed-direction program; acceleration is force / attached mass."),
    numeric("jinkDuration", "Burn duration", "Pickets & evasion", 0.1, 2, 0.1),
    numeric("jinkInterval", "Burn spacing", "Pickets & evasion", 2, 10, 0.5),
    numeric("coldSignature", "Experiment coasting signature", "Pickets & evasion", 0, 10, 0.1),
    numeric("warmSignature", "Additional drive-on signature", "Pickets & evasion", 0, 20, 0.5),
    numeric("replayLag", "Recent evidence replay lag", "Pickets & evasion", 2, 30, 1),
    numeric("assumedAcceleration", "Unknown-thrust process noise", "Pickets & evasion", 0, 3, 0.025, "Uncalibrated acceleration noise scale; the filter is not given the hidden burn program."),
    { key: "noDefense", label: "Unarmed / no-fire mission control", group: "Pickets & evasion", type: "bool", tooltip: "Installed modules stay fixed; no defensive pulses are fired." },
    { key: "experimentShield", label: "Install missile nose shield", group: "Pickets & evasion", type: "bool", tooltip: "Attacker mass changes; mission launch is solved again. Defender comparison budgets remain fixed." },
  ];
  for (const row of PARAMETER_SCHEMA) {
    if (row.group === "Pickets & evasion") row.presets = PRESETS.slice(6).map(p => p.id);
    if (row.group === "Shield" || row.key === "thrustScale") row.presets = ["shield-saturation"];
    if (row.group === "Deception") row.presets = ["covert-pass", "sneak-attack", "decoy-salvo"];
    if (row.group === "Warhead") row.presets = PRESETS.filter(p => p.id !== "covert-pass").map(p => p.id);
  }
  const LIMITATIONS = [
    "Illustrative scaled units and effective optics, not calibrated spacecraft engineering or balance.",
    "One fixed spherical gravity body; craft use fixed-step RK4 (split at burn boundaries) and piecewise-linear dense history. No N-body, propellant depletion or docking. Fair mode can detach purchased stored payloads at fixed mounts with exact inherited carrier velocity; no arbitrary splitting or free launch impulse. Reported impulse and delta-v are maneuver cost proxies, not a fuel tank.",
    "Prescribed drive force is bounded at 100 scaled force units; speed is capped even within RK4 stages. These artificial safety limits break energy conservation only when activated. Sensor cadences and processing delivery round up to integration ticks.",
    "Missile courses are preplanned against a declared mission ephemeris at scenario construction; no terminal hidden-truth guidance. Optional burns have fixed directions.",
    "Passive bearing contacts cannot determine range. Coded active illumination uses an explicit transmitter activity history and both propagation legs.",
    "Active coded illumination is continuous while its scheduled duty/window is open. Return SNR is an illustrative inverse-square proxy, not a calibrated two-leg radar equation.",
    "CV and gravity trackers propagate a four-state Gaussian covariance using analytic central-gravity Jacobians, second-order linear covariance substeps and Joseph measurement updates. They are not multimodal posteriors. Reported scalar sigma is worst-axis position/velocity 1σ, not radial RMS; initial velocity is uninformative. Active XY measurement covariance retains bearing/timing cross terms; random measurement epoch error and cross-time correlations are not modeled.",
    "Hit probability is an uncalibrated model score. Weakest priority means greatest hypothesized damage from prior launched shots, not private target health.",
    "Controllers use only delivered evidence and declared friendly/mission ephemerides, never enemy truth. Ordinary relay uses a wavefront from the actual sending pose to the moving receiver; quantum removes only report transport, not incoming rays or processing. Delivery/decisions may round to the next integration tick. Remote bearings stay in their source frame, with no range fix or magically local cue.",
    "Experimental trackers replay recent geometrically associated fixes by measurement epoch and deduplicate observation IDs per receiving controller. Data older than the bounded replay anchor is archived and explicitly logged as late, not silently assimilated into the wrong epoch. Track existence scores are separate uncalibrated heuristics.",
    "Equal-budget experiments retain two friendly hulls, drives, sensors and lasers. Sensor-only layouts relocate the second laser to the fleet: its simultaneous co-pointed pulse combines installed power rather than adding a free gun. Lasers use pulse energy and cadence, not stored charge. Headings use only the declared initial approach; blast damage depends on physical separation, not formation membership.",
    "The ledger audits attached hull/module mass and assigned sensor/laser power. Report interfaces are assumed embedded and identical; communication hardware mass, transport power, capacity and quantum-link engineering costs are not separately modeled. Assigned power is illustrative installed peak power, not a complete spacecraft electrical/thermal balance.",
    "Seeded lateral jinks are fixed-direction force programs; the tracker does not receive the schedule. Launch velocity is numerically pre-solved against declared mission ephemeris and burns. No reactive laser dodging, runtime homing or missile sensor feedback. Cold/drive-on signatures are explicit; infeasible missions and central crashes must not be counted as defensive interception.",
    "Track/shot RMS diagnostics are evaluated after simulation using nearest geometric truth matching at the estimate's evidence epoch; they cannot influence decisions. This matching can understate errors in clutter. Shot diagnostics are aim-position errors at nominal photon interception, not calibrated realized hit probabilities; Gaussian hit scores remain conditional illustrative proxies.",
    "Friendly craft carry declared authenticated beacons excluded from enemy tracking; this filter reveals neither enemy identity nor position.",
    "Displacement is a bounded coherent apparent-bearing transformation, not a gravitational ray solver. Jam adds measurable noise and bright emissions within a declared fixed cone.",
    "Laser power × duration is a single traveling point pulse, not a sustained beam. Linear swept collision between integration samples; approximate Gaussian captured-dose heuristic and deterministic module ablation order.",
    "Directional shields remove energy from an accounting bank, recharge only after cooldown, and do not protect against warhead blast. Destroyed hardware ablates: zero-HP modules retain historical identity but contribute no active mass, allocated structure, cross-section or cold signature. No debris bodies are simulated. Legacy stored-payload studies share the attached silhouette across installed hardware; release uses the separately prepaid hull profiles.",
    "Ablation gives no velocity kick. Surviving hardware retains its momentum; fully disabled hulls remain ballistic historical identities with no active cross-section or thrust. A destroyed warhead cannot detonate; already fused simultaneous warheads retain their recorded fuse identities and finite flashes.",
    "Central-body impact terminates craft; no gravitational light bending, planet occultation, thermal model, ship rotation dynamics or relativistic motion.",
    "Plan-study point costs are provisional, independent of physical mass or damage. Ordered-pack prefix scaling can leave budget unspent; realized expenditure ratios and the 24-attacker cap are explicit. Quantum endpoints are costed in plan studies, unlike legacy picket laboratory ledgers.",
    "Threat utility uses only delivered Gaussian tracks, declared friendly ephemerides and modeled expected outstanding shot energy. Commitments expire after predicted arrival plus a round-trip evidence delay; expiry never asserts a kill. Different controllers do not share private shot commitments.",
    "Weighted-threat samples eligible contacts with a 5% mixture floor using a separate seeded policy RNG. Randomizing target choice does not correct a single-contact coherent angular bias; no adaptive bias correction or aim-spread is claimed.",
    "Association uses scan-wide sorted innovation edges with one distinct return per contact per source exposure/channel, four-sigma innovation and speed-bounded measurement reachability gates. It is greedy one-to-one, not optimal global assignment or a multimodal tracker. Independent sensors may update the same contact at the same epoch; delayed evidence replays chronologically. The sensor proxy still emits distinct returns for physical bodies even when an actual instrument might not resolve them.",
    "Plan targeters hold acquisition/maintenance dwell through a nominal round trip before overdue revisits; held ranged bearings propagate from delivered states. Optical slew dynamics and intra-window resolution are not modeled; duty/window/power physics remain unchanged.",
    "Friendly-fire inhibition protects the full bounded pulse path using declared initial friendly coasting orbits, never remote live poses or kill events. Unknown future friendly burns require delivered authenticated navigation and bounded uncertainty; initial declarations alone cannot guarantee maneuvering-friend safety.",
    "Beam skirts do not terminate a pulse. Each body captures a Gaussian dose once at closest passage, debited from finite residual energy that can reach later bodies. This serial closest-pass approximation preserves energy but does not model transverse shadow holes or full continuous wavefront optics. A 0.05 dose threshold labels hits only, not physical absorption.",
    "Shield concentration uses gain=2.2/clamp(fullArcWidth,0.05,2π): covered redirected dose costs dose/gain from the unchanged control-energy bank. It cannot redirect more photon energy than the incident captured dose; width does not create photons or protect uncovered angles.",
    "Fair mode uses shared team-neutral hull/module profiles, paid reciprocal sensing and local bounded force commands. Controller packets contain own state and delivered contacts, not world truth, scenario seeds or true opponent identities. Controller-local generated namespaces avoid leaking another controller's measurement/association activity through shared counters. Pure callbacks are trusted code, not a sandbox for malicious closures.",
    "Fair friendly-weapons-off controls disable only friendly lasers and paid payload launches. Friendly sensing, guidance/evasion, shields and deception remain; enemy weapons remain active. Fair navigation misses mean no impact within the sampled horizon, not guaranteed eventual misses or defensive kills.",
    "Fair active size evidence is a noisy angular-silhouette proxy converted to apparent radius using coded range and propagated uncertainty, censored below three angular-noise sigma or when truncated by the active window. Passive bearings never acquire size/range. Larger preference ranks measured lower-confidence size, not true radius or luminosity; unresolved contacts have an explicitly labeled earliest fallback. All current shared fair hulls have radius1.2, so no real size hierarchy is implied.",
    "Fair active-sensor direct emission adds a normalized retarded, cone/duty-limited passive signature, separate from coded echoes. Actual laser discharges add a one-second, 0.15/module local ballistic afterglow; detonations add a one-second, strength-60/live-warhead stationary flash. These illustrative passive signals convey neither source identity nor casualty confirmation. Full thermal balance and optical imaging remain unmodeled. Hull-included authenticated teammate navigation beacons carry no kill/health feedback.",
  ];
  function developmentMetrics() {
    return !!DevFlagsMod?.devFlags?.metrics;
  }
  function clone(value) {
    if (value === null) return null;
    if (typeof value === "number") return Number.isFinite(value) ? value === 0 ? 0 : value : null;
    if (typeof value !== "object") return value;
    if (Array.isArray(value)) {
      const out = new Array(value.length);
      for (let i = 0; i < value.length; i++) {
        const item = value[i];
        out[i] = item === undefined || typeof item === "symbol" || typeof item === "function" ? null : clone(item);
      }
      return out;
    }
    const out = {};
    for (const k of Object.keys(value)) {
      const item = value[k];
      if (item === undefined || typeof item === "symbol" || typeof item === "function") continue;
      out[k] = clone(item);
    }
    return out;
  }
  function deepEqual(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
    const arrA = Array.isArray(a);
    if (arrA !== Array.isArray(b)) return false;
    if (arrA) {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
      return true;
    }
    const keysA = Object.keys(a), keysB = Object.keys(b);
    let countA = 0, countB = 0;
    for (let i = 0; i < keysA.length; i++) {
      const k = keysA[i];
      if (a[k] === undefined) continue;
      countA++;
      if (!Object.hasOwn(b, k) || !deepEqual(a[k], b[k])) return false;
    }
    for (let i = 0; i < keysB.length; i++) if (b[keysB[i]] !== undefined) countB++;
    return countA === countB;
  }
  const quoteText = v => v === null ? "null" : v === undefined ? "undefined" : typeof v === "string" ? `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` : String(v);
  // Process-wide live replay observer, installed by replay-live-hooks.cjs for
  // this source. It only reads published frames; physics never depends on it.
  // Native hooks keep exactly one module instance whatever the load order.
  const liveReplay = () => globalThis[Symbol.for("cbeams.liveReplayHooks")];
  const replayClone = value => {
    const copy = clone(value), replay = liveReplay();
    return replay ? replay.facings.clone(value, copy) : copy;
  };
  function developmentChecks() {
    return !!DevFlagsMod?.devFlags?.checks;
  }
  function certifyPublication(value, active) {
    if (!developmentChecks()) return false;
    if (immutablePublications.has(value)) return true;
    if (!Object.isFrozen(value) || active?.has(value)) return false;
    const array = Array.isArray(value), prototype = Object.getPrototypeOf(value), keys = Object.keys(value);
    if (prototype !== (array ? Array.prototype : Object.prototype) && prototype !== null ||
        typeof value.toJSON === "function" ||
        array && (keys.length !== value.length || keys.some((key, index) => key !== String(index)))) return false;
    (active ||= new Set()).add(value);
    for (const key of keys) {
      const property = Object.getOwnPropertyDescriptor(value, key);
      if (!Object.hasOwn(property, "value")) { active.delete(value); return false; }
      const child = property.value;
      if (!(child === null || typeof child === "string" || typeof child === "boolean" ||
          typeof child === "number" && Number.isFinite(child) && !Object.is(child, -0) ||
          child && typeof child === "object" && certifyPublication(child, active))) {
        active.delete(value); return false;
      }
    }
    active.delete(value); immutablePublications.add(value);
    return true;
  }
  function freeze(value) {
    if (!developmentChecks()) return value;
    if (value && typeof value === "object" && !Object.isFrozen(value)) {
      Object.values(value).forEach(freeze); Object.freeze(value);
    }
    return value;
  }
  function copyPublication(value, borrow) {
    const active = new Set();
    function copy(item) {
      if (typeof item === "bigint") throw new TypeError("Do not know how to serialize a BigInt");
      if (item === null || typeof item !== "object")
        return typeof item === "number" ? Number.isFinite(item) ? item === 0 ? 0 : item : null : item;
      const shared = borrow?.(item);
      if (shared) return shared === true ? item : shared;
      if (developmentChecks() && (immutablePublications.has(item) ||
          !borrow && Object.isFrozen(item) && certifyPublication(item))) return item;
      const array = Array.isArray(item), prototype = Object.getPrototypeOf(item);
      if (prototype !== (array ? Array.prototype : Object.prototype) && prototype !== null ||
          typeof item.toJSON === "function") return clone(item);
      if (active.has(item)) throw new TypeError("Converting circular structure to JSON");
      active.add(item);
      const result = array ? [] : {};
      if (array) {
        for (let i = 0; i < item.length; i++) {
          const value = copy(item[i]);
          result.push(value === undefined || typeof value === "function" || typeof value === "symbol" ? null : value);
        }
      } else for (const key of Object.keys(item)) {
        const value = copy(item[key]);
        if (value === undefined || typeof value === "function" || typeof value === "symbol") continue;
        if (key === "__proto__") Object.defineProperty(result, key, { value, enumerable: true, configurable: true, writable: true });
        else result[key] = value;
      }
      active.delete(item);
      return result;
    }
    return copy(value);
  }
  const scopedContactFrames = new WeakMap();
  const settlementFrames = new WeakMap();
  const contactEstimators = new WeakMap();
  const contactEstimateFields = ["epoch", "x", "y", "vx", "vy", "positionSigma"];
  const estimateSource = contact => contactEstimators.get(contact) || contact._publicationSource || contact;
  function contactEstimateBase(contact) {
    const source = estimateSource(contact);
    const retained = source._estimateBase;
    return retained?.projection && contactEstimateFields.every((field, i) => retained.projection[i] === source[field]) ?
      retained.fit : source;
  }
  function retainContactEstimate(contact) {
    const fit = contactEstimateBase(contact);
    if (fit === contact || contact.kind !== "track") return;
    return { fit: { ...Object.fromEntries(contactEstimateFields.map(field => [field, fit[field]])),
      velocitySigma: fit.velocitySigma, covariance: fit.covariance },
      projection: contactEstimateFields.map(field => contact[field]) };
  }
  const estimatorFields = ["_anchor", "_evidence", "_passiveRays", "_crossFix", "_passiveEstimator", "_passiveConflictEpochs", "_fusionExcluded",
    "_passiveSchedule", "_passiveSeen"];
  function contactEstimator(contact) {
    const source = estimateSource(contact), result = {};
    for (const key of estimatorFields) if (source[key] !== undefined) result[key] = source[key];
    return result;
  }
  function frameSettlement(frame) {
    return settlementFrames.get(frame);
  }
  function materializeFrame(frame) {
    return settlementFrames.get(frame)?.materialize() || frame;
  }
  function publishScopedFrameContacts(frame, state) {
    scopedContactFrames.set(frame, state);
    let materialized;
    Object.defineProperty(frame, "contacts", { enumerable: true,
      get: () => materialized ||= state.owners.flatMap(frameOwnerContacts) });
  }
  function frameContactView(contact, owner, index) {
    const fields = owner.group.fields[index], origin = contact.measurement.originReceiverId;
    const view = { ...contact, ownerId: owner.id,
      receiverId: fields.receiverId ?? owner.id };
    if (contactEstimators.has(contact)) contactEstimators.set(view, contactEstimators.get(contact));
    if (fields.originReceiverId !== undefined) view.originReceiverId = fields.originReceiverId;
    else if (origin && origin !== owner.id) view.originReceiverId = origin;
    else if (fields.originalOriginReceiverId !== undefined) view.originReceiverId = fields.originalOriginReceiverId;
    else delete view.originReceiverId;
    return view;
  }
  function frameOwnerContacts(owner) {
    return owner.view ||= owner.group.contacts.map((q, i) => frameContactView(q, owner, i));
  }
  function sharedFrameContacts(frame) {
    const state = scopedContactFrames.get(frame);
    if (!state) return frame.contacts;
    return state.groups.flatMap(group => {
      const owner = group.owners.find(owner => owner.live);
      return owner ? frameOwnerContacts(owner) : [];
    });
  }
  function lastFrameContacts(frame) {
    const state = scopedContactFrames.get(frame);
    if (!state) return frame.contacts;
    const last = new Map();
    for (const group of state.groups) {
      const owner = group.owners.at(-1);
      for (let i = 0; i < group.contacts.length; i++) {
        const id = group.contacts[i].id, prior = last.get(id);
        if (!prior || prior.owner.order < owner.order) last.set(id, { owner, index: i });
      }
    }
    return [...last.values()].map(({ owner, index }) => {
      const contact = owner.group.contacts[index], view = frameContactView(contact, owner, index);
      // Sequential hull imports retain fields omitted by the final hull view.
      if (view.originReceiverId === undefined && contact.originReceiverId !== undefined)
        view.originReceiverId = contact.originReceiverId;
      return view;
    });
  }
  const wrapAngle = a => Math.atan2(Math.sin(a), Math.cos(a));
  const INCIDENCE_BEARING_SIGMA = 0.035;
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  function rng(seed) {
    let s = seed >>> 0;
    const uniform = () => { s = (s + 0x6D2B79F5) >>> 0; let z = s; z = Math.imul(z ^ z >>> 15, z | 1); z ^= z + Math.imul(z ^ z >>> 7, z | 61); return ((z ^ z >>> 14) >>> 0) / 4294967296; };
    const random = () => Math.sqrt(-2 * Math.log(Math.max(1e-12, uniform()))) * Math.cos(TAU * uniform());
    random.checkpoint = () => ({ kind: "normal", state: s });
    return random;
  }
  // Rules v20 received-flux law: reported power and SNR share one log-normal
  // factor (σ = 1 dB), so a known emitter's power gives only an uncertain range.
  const POWER_NOISE_DB = 1;
  const powerNoiseFactor = z => 10 ** (z * POWER_NOISE_DB / 10);
  function seedHash(seed, text) {
    let h = (seed ^ 2166136261) >>> 0;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
    return h;
  }
  function uniformRng(seed) {
    let s = seed >>> 0;
    const random = () => {
      s = (s + 0x6D2B79F5) >>> 0;
      let z = Math.imul(s ^ s >>> 15, s | 1);
      z ^= z + Math.imul(z ^ z >>> 7, z | 61);
      return ((z ^ z >>> 14) >>> 0) / 4294967296;
    };
    random.checkpoint = () => ({ kind: "uniform", state: s });
    return random;
  }
  function expectedCommitment(commitments, contactId, time) {
    return commitments.reduce((sum, shot) => sum + (shot.contactId === contactId && time < shot.releaseAt ? shot.expectedEnergy : 0), 0);
  }
  function threatUtility(candidate, expectedEnergy, committedEnergy = 0) {
    const { hitProbability, capture, tti } = candidate;
    if (!Number.isFinite(hitProbability) || !Number.isFinite(capture) ||
      !(tti >= 0) || !Number.isFinite(expectedEnergy) || expectedEnergy <= 0 || !Number.isFinite(committedEnergy) || committedEnergy < 0) throw new Error("Invalid threat utility inputs.");
    const urgency = Number.isFinite(tti) ? 1 / (1 + tti / 6) : 0.01;
    const expectedDose = expectedEnergy * hitProbability * capture;
    return Math.max(1e-12, expectedDose * urgency / (1 + committedEnergy / Math.max(0.05, expectedDose)) ** 2);
  }
  function allocationProbabilities(weights, floor = 0.05) {
    if (!Array.isArray(weights) || !weights.length || weights.some(w => !Number.isFinite(w) || w <= 0) ||
      !Number.isFinite(floor) || floor < 0 || floor > 1) throw new Error("Allocation requires positive finite utility weights and a valid probability floor.");
    const sum = weights.reduce((a, b) => a + b, 0);
    if (!Number.isFinite(sum) || sum <= 0) throw new Error("Invalid allocation weight sum; no silent uniform fallback.");
    return weights.map(w => (1 - floor) * w / sum + floor / weights.length);
  }
  const { gravityAcceleration, limitSpeed, integrateStep, sweptCircle } = Kinematics;
  // Same-step collisions settle by fraction, then lasers first, then a stable identity, so input order cannot matter.
  function collisionOrder(a, b) {
    if (a.f !== b.f) return a.f - b.f;
    const rank = (a.type === "laser" ? 0 : 1) - (b.type === "laser" ? 0 : 1);
    if (rank) return rank;
    const key = c => [c.pulse?.id ?? c.missile?.id ?? c.b?.id ?? "", c.b?.id ?? c.target?.id ?? "", c.obstacleId ?? "", c.type];
    const x = key(a), y = key(b);
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
    return 0;
  }
  function sampleHistory(history, time) {
    return sampleHistoryValue(history, time);
  }
  const historyEpoch = (history, index) => typeof history.kinematicsAt === "function" && typeof history.timeAt === "function" ?
    history.timeAt(index) : history.at(index).time;
  function sampleHistoryValue(history, time, receiver, receivedAt, c, bracket) {
    if (!receiver && history.sampleAt) return history.sampleAt(time);
    const length = history.length, array = Array.isArray(history);
    if (!length || time < (bracket ? bracket.firstTime : array ? history[0].time : historyEpoch(history, 0)) - 1e-9 ||
        time > (bracket ? bracket.lastTime : array ? history[length - 1].time : historyEpoch(history, -1)) + 1e-9)
      return receiver ? Infinity : null;
    let a, b;
    if (bracket?.a && time >= bracket.lower && time < bracket.upper) {
      a = bracket.a; b = bracket.b;
    } else {
      let lo = 0, hi = length - 1, lower = -Infinity, upper = Infinity;
      const numeric = !array && typeof history.kinematicsAt === "function" && typeof history.timeAt === "function";
      while (lo + 1 < hi) {
        const m = (lo + hi) >>> 1, epoch = array ? history[m].time : numeric ? history.timeAt(m) : history.at(m).time;
        if (epoch <= time) { lo = m; lower = Math.max(lower, epoch); }
        else { hi = m; upper = Math.min(upper, epoch); }
      }
      a = array ? history[lo] : history.at(lo); b = array ? history[hi] : history.at(hi);
      // These are search-path bounds, not assumed adjacent epochs: ordinary
      // histories can revisit a partition or contain duplicate timestamps.
      if (bracket) { bracket.a = a; bracket.b = b; bracket.lower = lower; bracket.upper = upper; }
    }
    const f = b.time === a.time ? 0 : clamp((time - a.time) / (b.time - a.time), 0, 1);
    if ((a.layer ?? 0) !== (b.layer ?? 0) || (a.segment ?? 0) !== (b.segment ?? 0)) {
      const endpoint = time >= b.time - 1e-12 ? b : time <= a.time + 1e-12 ? a : null;
      return receiver ? endpoint ? time + Math.hypot(endpoint.x - receiver.x, endpoint.y - receiver.y) / c - receivedAt : Infinity :
        endpoint ? { ...endpoint, time } : null;
    }
    // Bisection needs only the same interpolated position, not a copy of every
    // emission field (module inventories, effects, signatures and task groups).
    if (receiver) return time + Math.hypot(a.x + (b.x - a.x) * f - receiver.x,
      a.y + (b.y - a.y) * f - receiver.y) / c - receivedAt;
    return { ...(f >= 1 - 1e-12 ? b : a), time,
      x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f,
      vx: a.vx + (b.vx - a.vx) * f, vy: a.vy + (b.vy - a.vy) * f };
  }
  function retardedSample(history, receiver, receivedAt, c) {
    if (!history.length) return null;
    if (history.retardedSample) {
      const sample = history.retardedSample(receiver, receivedAt, c);
      if (sample !== undefined) return sample;
    }
    const first = typeof history.kinematicsAt === "function" ? history.kinematicsAt(0) : history.at(0),
      last = typeof history.kinematicsAt === "function" ? history.kinematicsAt(-1) : history.at(-1);
    if ((first.segment ?? 0) !== (last.segment ?? 0) || (first.layer ?? 0) !== (last.layer ?? 0)) {
      let start = 0, latest = null;
      for (let i = 1; i <= history.length; i++) {
        if (i < history.length && (history.at(i).segment ?? 0) === (history.at(start).segment ?? 0) &&
          (history.at(i).layer ?? 0) === (history.at(start).layer ?? 0)) continue;
        if ((history.at(start).layer ?? 0) === (receiver.layer ?? 0)) {
          const from = start, length = i - start;
          const span = { length, at: index => history.at(from + (index < 0 ? length + index : index)) };
          const sample = retardedSample(span, receiver, receivedAt, c);
          if (sample && (!latest || sample.epoch > latest.epoch)) latest = sample;
        }
        start = i;
      }
      return latest;
    }
    if ((first.layer ?? 0) !== (receiver.layer ?? 0)) return null;
    const bracket = { firstTime: first.time, lastTime: last.time };
    const residual = history.ordinaryHistoryVersion === 1 ?
      t => history.lightConeResidual(t, receiver.x, receiver.y, receivedAt, c) :
      t => sampleHistoryValue(history, t, receiver, receivedAt, c, bracket);
    let lo = first.time, hi = Math.min(receivedAt, last.time);
    if (hi < lo || residual(lo) > 1e-8 || residual(hi) < -1e-8) return null;
    for (let i = 0; i < 32; i++) { const mid = (lo + hi) / 2; if (residual(mid) > 0) hi = mid; else lo = mid; }
    const time = (lo + hi) / 2, s = sampleHistoryValue(history, time, undefined, undefined, undefined, bracket);
    return { ...s, epoch: time, delay: receivedAt - time, residual: residual(time) };
  }
  function indexedHistorySpans(history) {
    const length = history.length, first = history[0], last = history[length - 1];
    let index = arrayHistorySpans.get(history);
    if (index?.length === length && index.first === first && index.last === last) return index.spans;
    // The array owner appends, replaces the tail or trims the prefix; it never
    // modifies the kinematics or partition of a published interior row.
    let from = 0;
    if (index && index.first === first && length > index.length && history[index.length - 1] === index.last) {
      from = index.length;
    } else {
      index = { first, spans: [] };
      arrayHistorySpans.set(history, index);
    }
    const spans = index.spans;
    let span = spans[spans.length - 1];
    for (let i = from; i < length; i++) {
      const row = history[i], layer = row.layer ?? 0, segment = row.segment ?? 0;
      if (!span || span.layer !== layer || span.segment !== segment) {
        spans.push(span = { from: i, to: i, layer, segment, maxSpeed2: 0 });
      } else {
        const previous = history[i - 1], dt = row.time - previous.time, dx = row.x - previous.x, dy = row.y - previous.y;
        if (dt > 0) span.maxSpeed2 = Math.max(span.maxSpeed2, (dx * dx + dy * dy) / (dt * dt));
        else if (dt !== 0 || dx !== 0 || dy !== 0) span.maxSpeed2 = Infinity;
        span.to = i;
      }
    }
    index.length = length;
    index.last = last;
    return spans;
  }
  const arrayHistorySpans = new WeakMap();
  function arrayHistoryLower(history, from, to, time) {
    while (from + 1 < to) {
      const mid = (from + to) >>> 1;
      if (history[mid].time <= time) from = mid;
      else to = mid;
    }
    return from;
  }
  const historyFraction = (a, b, time) => a.time === b.time ? 0 : clamp((time - a.time) / (b.time - a.time), 0, 1);
  const rowResidual = (row, x, y, at, c) => row.time + Math.hypot(row.x - x, row.y - y) / c - at;
  function linearResidual(a, b, time, x, y, at, c) {
    const f = historyFraction(a, b, time);
    return time + Math.hypot(a.x + (b.x - a.x) * f - x, a.y + (b.y - a.y) * f - y) / c - at;
  }
  function arrayLightConeResult(history, lo, hi, time, x, y, at, c, indexed) {
    const a = history[lo], b = history[hi], f = historyFraction(a, b, time);
    const rowIndex = f >= 1 - 1e-12 ? hi : lo;
    const px = a.x + (b.x - a.x) * f, py = a.y + (b.y - a.y) * f;
    const result = { ...history[rowIndex], time, x: px, y: py,
      vx: a.vx + (b.vx - a.vx) * f, vy: a.vy + (b.vy - a.vy) * f,
      epoch: time, delay: at - time, residual: time + Math.hypot(px - x, py - y) / c - at };
    if (indexed) result.rowIndex = rowIndex;
    return result;
  }
  function bracketArrayLightCone(history, from, to, x, y, at, c, indexed) {
    let lo = history[from].time, hi = Math.min(at, history[to].time);
    if (hi < lo) return null;
    const lower = arrayHistoryLower(history, from, to, lo), upper = arrayHistoryLower(history, from, to, hi);
    if (linearResidual(history[lower], history[Math.min(lower + 1, to)], lo, x, y, at, c) > 1e-8 ||
        linearResidual(history[upper], history[Math.min(upper + 1, to)], hi, x, y, at, c) < -1e-8) return null;
    // Revisited epochs or non-subluminal motion keep the prior bisection choice.
    for (let i = 0; i < 32; i++) {
      const mid = (lo + hi) / 2, lower = arrayHistoryLower(history, from, to, mid);
      if (linearResidual(history[lower], history[Math.min(lower + 1, to)], mid, x, y, at, c) > 0) hi = mid;
      else lo = mid;
    }
    const time = (lo + hi) / 2, lowerIndex = arrayHistoryLower(history, from, to, time);
    return arrayLightConeResult(history, lowerIndex, Math.min(lowerIndex + 1, to), time, x, y, at, c, indexed);
  }
  function segmentLightConeTime(a, b, x, y, at, c) {
    if (a.time === b.time) return a.time;
    const dt = b.time - a.time, vx = (b.x - a.x) / dt / c, vy = (b.y - a.y) / dt / c;
    const range = Math.hypot(a.x - x, a.y - y) / c, available = at - a.time;
    const A = 1 - vx * vx - vy * vy, B = available + (a.x - x) / c * vx + (a.y - y) / c * vy;
    // Use the smaller root in a cancellation-resistant form, measured from a.
    const C = (available - range) * (available + range), denom = B + Math.sqrt(B * B - A * C);
    const time = a.time + C / denom, end = Math.min(at, b.time);
    if (A > 1e-12 && time >= a.time && time <= end) return time;
    let lo = a.time, hi = end;
    for (let i = 0; i < 52; i++) {
      const mid = lo + (hi - lo) / 2;
      if (mid === lo || mid === hi) break;
      if (linearResidual(a, b, mid, x, y, at, c) > 0) hi = mid;
      else lo = mid;
    }
    return lo + (hi - lo) / 2;
  }
  function solveArrayLightCone(history, span, x, y, at, c, indexed) {
    const { from, to, maxSpeed2 } = span;
    if (at < history[from].time) return null;
    if (!(maxSpeed2 < c * c)) return bracketArrayLightCone(history, from, to, x, y, at, c, indexed);
    const first = rowResidual(history[from], x, y, at, c), last = rowResidual(history[to], x, y, at, c);
    if (first > 1e-8 || last < -1e-8) return null;
    let lo = from, hi = to, lowerResidual = first;
    if (first > 0) {
      const time = history[from].time;
      lo = arrayHistoryLower(history, from, to, time);
      return arrayLightConeResult(history, lo, Math.min(lo + 1, to), time, x, y, at, c, indexed);
    }
    if (last <= 0) return arrayLightConeResult(history, Math.max(from, to - 1), to, history[to].time, x, y, at, c, indexed);
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1, residual = rowResidual(history[mid], x, y, at, c);
      if (residual <= 0) { lo = mid; lowerResidual = residual; }
      else hi = mid;
    }
    const a = history[lo], b = history[hi];
    const time = lowerResidual === 0 ? a.time : segmentLightConeTime(a, b, x, y, at, c);
    return arrayLightConeResult(history, lo, hi, time, x, y, at, c, indexed);
  }
  function sampleRetardedHistory(history, receiver, receivedAt, c, indexed = false) {
    if (!Array.isArray(history) || history.retardedSample) return retardedSample(history, receiver, receivedAt, c);
    if (!history.length) return null;
    const spans = indexedHistorySpans(history), layer = receiver.layer ?? 0;
    let latest = null;
    for (let i = 0; i < spans.length; i++) if (spans[i].layer === layer) {
      const sample = solveArrayLightCone(history, spans[i], receiver.x, receiver.y, receivedAt, c, indexed);
      if (sample && (!latest || sample.epoch > latest.epoch)) latest = sample;
    }
    return latest;
  }
  function activeGeometry(receiver, emitter, bearing, totalDelay, receivedAt, c) {
    const ux = Math.cos(bearing), uy = Math.sin(bearing), dx = receiver.x - emitter.x, dy = receiver.y - emitter.y;
    const length = c * totalDelay, denom = 2 * (length + dx * ux + dy * uy);
    const incomingRange = (length * length - dx * dx - dy * dy) / denom;
    if (!(incomingRange >= 0) || !Number.isFinite(incomingRange) || length < Math.hypot(dx, dy)) return null;
    return { x: receiver.x + incomingRange * ux, y: receiver.y + incomingRange * uy, epoch: receivedAt - incomingRange / c, incomingRange };
  }
  const beamRadius = (range, waist = DEFAULTS.beamWaist, divergence = DEFAULTS.beamDivergence) => Math.hypot(waist, divergence * range);
  function predictIntercept(contact, observer, time, c) {
    if (!Number.isFinite(contact.x) || !Number.isFinite(contact.y)) return null;
    const x = contact.x + contact.vx * (time - contact.epoch), y = contact.y + contact.vy * (time - contact.epoch);
    const dx = x - observer.x, dy = y - observer.y, a = contact.vx ** 2 + contact.vy ** 2 - c ** 2, b = 2 * (dx * contact.vx + dy * contact.vy), q = dx ** 2 + dy ** 2;
    const disc = b * b - 4 * a * q;
    if (a >= 0 || disc < 0) return null;
    const delay = (-b - Math.sqrt(disc)) / (2 * a);
    if (!(delay >= 0)) return null;
    const px = x + contact.vx * delay, py = y + contact.vy * delay;
    return { x: px, y: py, delay, range: c * delay, heading: Math.atan2(py - observer.y, px - observer.x) };
  }
  function contactCapacityComposition(receiver, obs, t, live, limit, windowed) {
    const groups = new Map();
    for (const q of obs.contacts) if (!q.mergedInto && (!windowed || t - q.deliveredAt <= 10)) {
      const key = `${q.kind}\n${q.kind === "bearing" ? q.sourceId ?? null : (q._evidence || []).at(-1)?.sourceId ?? null}`;
      groups.set(key, (groups.get(key) || 0) + 1);
    }
    const ranked = [...groups].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    return { receiverId: receiver?.id ?? null, at: t, live, softLimit: limit, hardLimit: 2 * limit,
      retained: obs.contacts.length, groups: ranked.length,
      largest: ranked.slice(0, 8).map(([key, count]) => {
        const [kind, sourceId] = key.split("\n");
        return { kind, sourceId: sourceId === "null" ? null : sourceId, count };
      }) };
  }
  // The scenario formula is a soft operator alarm; twice it is a runaway
  // fence. Alarms are coalesced per receiver until live evidence recovers
  // below 80% of the soft limit. They never alter or drop evidence, and a
  // failing operator sink cannot change the simulation.
  function contactCapacityAlarm(alarms, sink, receiver, obs, t, live, limit, windowed) {
    const id = receiver?.id ?? null, prior = alarms.get(id);
    if (live >= 2 * limit) throw contactCapacityError(receiver, obs, t, live, limit, windowed);
    let event = null;
    if (live >= limit && !prior) {
      alarms.set(id, { raisedAt: t, peak: live });
      event = { state: "raised", ...contactCapacityComposition(receiver, obs, t, live, limit, windowed) };
    } else if (prior && live >= .8 * limit) prior.peak = Math.max(prior.peak, live);
    else if (prior) {
      alarms.delete(id);
      event = { state: "recovered", receiverId: id, at: t, live, softLimit: limit, hardLimit: 2 * limit,
        raisedAt: prior.raisedAt, peak: prior.peak };
    }
    if (event && typeof sink === "function") {
      try { sink(freeze({ v: 1, producer: "combat.contactCapacity", type: "contact-capacity", ...event })); } catch {}
    }
  }
  function contactCapacityError(receiver, obs, t, live, limit, windowed) {
    const error = new Error(`Contact runaway limit exceeded at ${t}s: ${live} live / ${obs.contacts.length} retained (hard limit ${2 * limit}).`);
    error.code = "CONTACT_CAPACITY";
    Object.defineProperty(error, "operatorContext", { enumerable: false, value: freeze({
      v: 2, producer: "combat.contactCapacity", ...contactCapacityComposition(receiver, obs, t, live, limit, windowed) }) });
    return error;
  }
  function createRunners(deps) {
    const {
      core, OrdinaryRules, CombatCheckpointMod, createScenario, validateConfig,
      validateOrders, validateTaskGroups, taskGroups, resolveDeliveredContact,
      withoutEntryHistories,
    } = deps;
    function runScenario(config, options = {}) {
      const generator = core(config || createScenario(), options), next = () => generator.next();
      let result; do { result = next(); } while (!result.done);
      return result.value;
    }
    async function runScenarioAsync(config, options = {}) {
      const { signal, onProgress } = options, yieldMs = options.yieldMs === undefined ? 8 : options.yieldMs;
      if (!Number.isFinite(yieldMs) || yieldMs < 0 || yieldMs > 1000) throw new Error("Invalid cooperative chunk duration.");
      const abort = () => { if (signal && signal.aborted) { const e = new Error("Combat run aborted."); e.name = "AbortError"; throw e; } };
      abort();
      const generator = core(config || createScenario(), options);
      let start = Date.now();
      if (onProgress) onProgress(0);
      while (true) {
        abort(); const r = generator.next();
        if (r.done) { abort(); if (onProgress) onProgress(1); return r.value; }
        if (onProgress) onProgress(r.value);
        if (Date.now() - start >= yieldMs) { await new Promise(resolve => setTimeout(resolve, 0)); start = Date.now(); }
      }
    }
    function createPhasedRun(config, { pauseAt, playerTeam, playerTeams = [playerTeam], guidanceController } = {}) {
        if (!config.fairMode || !Array.isArray(playerTeams) || !playerTeams.length || playerTeams.length > 2 ||
          playerTeams.some(team => !["friendly", "enemy"].includes(team)) || new Set(playerTeams).size !== playerTeams.length ||
          !Number.isFinite(pauseAt) || pauseAt <= 0 || pauseAt >= config.duration ||
          Math.abs(pauseAt / config.dt - Math.round(pauseAt / config.dt)) > 1e-8) throw new Error("Phase boundary must be a fair-mode integration step before the horizon.");
        const generator = core(config, { pauseAt, playerTeam, guidanceController });
        const spectralRules = OrdinaryRules.law.spectralLaw;
        let state = "new", paused = null, busy = false;
        async function pump(input, options = {}) {
          if (busy) throw new Error("Encounter is already advancing.");
          busy = true;
          let sent = false, start = Date.now();
          try {
            while (true) {
              if (options.signal && options.signal.aborted) {
                const error = new Error("Encounter cancelled; restart the approach."); error.name = "AbortError"; throw error;
              }
              const next = generator.next(sent ? undefined : input); sent = true;
              if (next.done) { state = "complete"; return { phase: state, result: next.value }; }
              if (typeof next.value === "object") { state = "orders"; paused = next.value.frame; return next.value; }
              if (options.onProgress) options.onProgress(next.value);
              if (Date.now() - start >= 8) { await new Promise(resolve => setTimeout(resolve, 0)); start = Date.now(); }
            }
          } catch (error) {
            state = "failed"; generator.return(); throw error;
          } finally { busy = false; }
        }
        function validateUpdates(orders, teams) {
            if (state !== "orders" || busy) throw new Error("Encounter is not paused for orders.");
            if (!orders || typeof orders !== "object" || Array.isArray(orders)) throw new Error("Expected vessel orders keyed by ID.");
            const known = paused.bodies.filter(b => teams.includes(b.team))
              .flatMap(b => [b, ...(b.payloads || []).filter(p => !p.launched).map(p => p.body)]);
            for (const [id, order] of Object.entries(orders)) {
              const body = known.find(b => b.id === id);
              if (!body) throw new Error("Orders may only address your purchased vessels.");
              const allies = paused.bodies.filter(b => b.team === body.team);
              const delivered = paused.contacts.filter(q => q.ownerId === id);
              const knownTarget = (target, key) => resolveDeliveredContact(body, target, delivered, paused.time) ||
                (key === "laser" ? allies.map(ally => resolveDeliveredContact(ally, target, paused.contacts, paused.time)).find(Boolean) : null);
              validateOrders(order, spectralRules);
              validateTaskGroups(known.find(b => b.id === id), order);
              if (order.deceiver.signalTargetId !== "self" && !allies.some(b => b.id === order.deceiver.signalTargetId)) throw new Error("Signal assignment requires a deployed allied vessel.");
              for (const key of ["navigation", "sensor", "shield", "deceiver", "laser"]) {
                const parts = ["sensor", "deceiver"].includes(key) ? taskGroups(known.find(b => b.id === id), key, order) : [order[key]];
                if (key === "laser" || key === "shield") for (const [moduleId, mission] of Object.entries(order.moduleMissions || {}))
                  if (mission && body.modules.some(m => m.id === moduleId && m.type === key)) parts.push(mission);
                for (const part of parts) {
                  const target = part.targetId;
                  if (key === "laser" && part.targetIds?.some(id => !knownTarget(id, key)))
                    throw new Error("Every laser priority target requires a known fleet contact.");
                  if (target && !knownTarget(target, key) &&
                    (!["sensor", "shield", "deceiver"].includes(key) || !allies.some(b => b.id === target))) throw new Error("Tracking requires this vessel's delivered contact or an allowed allied navigation fix.");
                  if (key === "laser" && target) {
                    const track = knownTarget(target, key);
                    if (!track || !["track", "bearing"].includes(track.kind) || allies.some(b => b.id === target))
                      throw new Error("Laser designation requires a known fleet contact, never friendly navigation or cargo.");
                  }
                  if (key === "deceiver" && part.signalTargetId !== "self" && !allies.some(b => b.id === part.signalTargetId))
                    throw new Error("Signal assignment requires a deployed allied vessel.");
                  if (key === "deceiver" && part.effect === "jam" && !["self", id].includes(part.signalTargetId))
                    throw new Error("Jamming emits from its own modules, not an assigned vessel.");
                }
              }
            }
            return true;
        }
        return Object.freeze({
          start(options) {
            if (state !== "new") throw new Error("Reconnaissance can only start once.");
            state = "running"; return pump(undefined, options);
          },
          validateOrders(orders, team = playerTeam) {
            if (!playerTeams.includes(team)) throw new Error("Team is not controlled by this encounter.");
            return validateUpdates(orders, [team]);
          },
          resume(orders, options) {
            validateUpdates(orders, playerTeams);
            state = "running"; return pump(clone(orders), options);
          },
        });
    }
    function createInteractiveRun(config, runtime = {}) {
      if (!config.fairMode) throw new Error("Interactive battles require canonical fleet profiles.");
      validateConfig(config, runtime);
      const { dt, moduleHistories } = config;
      const spectralRules = OrdinaryRules.law.spectralLaw;
      // The generator retains its initial registers while paused. Give it only the
      // seedless config and consume the bootstrap inputs through a single owner.
      const control = { ...runtime, entryModuleHistories: moduleHistories, continuous: true, pauseAt: runtime.startTime || 0 },
        generator = core(withoutEntryHistories(config), control);
      let frame = null, started = false, busy = false, failed = false;
      async function pump(input, { signal } = {}) {
        if (busy || failed) throw new Error("Battle is busy or failed.");
        busy = true;
        let resume = input, since = Date.now();
        const collected = { frames: [], events: [], ...(control.publishDiagnostics !== false ? {
          observations: [], trackEvaluations: [], shotEvaluations: [], contactAllocations: [], contactShotEnergy: [] } : {}) };
        const checkCancelled = () => {
          if (signal?.aborted) throw Object.assign(new Error("Battle execution cancelled."), { code: "BATTLE_ABORTED" });
        };
        try {
          for (;;) {
            checkCancelled();
            if (Date.now() - since > 8) {
              await new Promise(resolve => setTimeout(resolve, 0)); since = Date.now();
              checkCancelled();
            }
            const next = generator.next(resume); resume = undefined;
            if (next.done) throw new Error("Interactive battle ended unexpectedly.");
            if (typeof next.value === "object") {
              for (const key of Object.keys(collected)) for (const item of next.value[key] || []) collected[key].push(item);
              if (next.value.phase === "orders") {
                frame = next.value.frame;
                return control.settlementFrames ? { ...next.value, ...collected } : freeze({ ...next.value, ...collected });
              }
            }
          }
        } catch (error) { failed = true; generator.return(); throw error; }
        finally { busy = false; }
      }
      return Object.freeze({
        start(options) {
          if (started) throw new Error("Battle already started.");
          started = true; return pump(undefined, options);
        },
        advance(orders, seconds, topology, options) {
          if (!frame || busy || !Number.isFinite(seconds) || seconds <= 0 || seconds > 120 ||
            frame.time + seconds > (control.terminalAt ?? Infinity) + 1e-9 ||
            Math.abs(seconds / dt - Math.round(seconds / dt)) > 1e-7 &&
              Math.abs(frame.time + seconds - (control.terminalAt ?? Infinity)) > 1e-9 &&
              !(options?.scheduledCommand === true && control.terminalOnPhysical))
            throw new Error("Battle advance must be 0-120 seconds on integration boundaries.");
          for (const [id, order] of Object.entries(orders)) {
            const body = !topology ? frame.bodies.find(b => b.id === id) :
              Array.isArray(topology) ? topology.find(b => b.id === id) :
                topology.bodies?.find(b => b.id === id) ||
                  (!topology.groupIds?.includes(id) && frame.bodies.find(b => b.id === id));
            if (!body) throw new Error("Unknown battle vessel.");
            validateOrders(order, spectralRules); validateTaskGroups(body, order);
          }
          control.pauseAt = frame.time + seconds;
          return pump({ ...clone(orders), ...(topology ? { __topology: clone(topology) } : {}) }, options);
        },
        checkpoint() {
          if (!frame || busy || failed || !control.captureCheckpoint) throw new Error("Battle is not at an accepted pause.");
          return control.captureCheckpoint();
        },
        readSensingSources() { return control.readSensingSources(); },
        async checkpointAsync(options = {}) {
          if (!frame || busy || failed || !control.captureCheckpoint)
            throw new Error("Idle checkpoint capture requires an ordinary accepted pause.");
          const checkpoint = control.captureCheckpoint(value => CombatCheckpointMod.packAsync(value, options));
          checkpoint.state = await checkpoint.state;
          options.signal?.throwIfAborted();
          return checkpoint;
        },
        close() { if (busy) throw new Error("Battle is advancing."); failed = true; generator.return(); },
      });
    }
    return { runScenario, runScenarioAsync, createPhasedRun, createInteractiveRun };
  }
  return Object.freeze({
    TAU,
    FIRE_POLICIES,
    ATTACK_BUDGET,
    MODULE_CATALOG,
    FAIR_MODULE_PHYSICS,
    driveRatedForce,
    PLAN_CONTRACT,
    LIMITS,
    DEFAULTS,
    PRESETS,
    experimentDefaults,
    PARAMETER_SCHEMA,
    LIMITATIONS,
    developmentMetrics,
    clone,
    deepEqual,
    quoteText,
    developmentChecks,
    certifyPublication,
    freeze,
    copyPublication,
    contactEstimators,
    settlementFrames,
    liveReplay,
    replayClone,
    INCIDENCE_BEARING_SIGMA,
    contactEstimateBase,
    retainContactEstimate,
    contactEstimator,
    frameSettlement,
    materializeFrame,
    publishScopedFrameContacts,
    frameContactView,
    frameOwnerContacts,
    sharedFrameContacts,
    lastFrameContacts,
    wrapAngle,
    clamp,
    POWER_NOISE_DB,
    powerNoiseFactor,
    rng,
    seedHash,
    uniformRng,
    expectedCommitment,
    threatUtility,
    allocationProbabilities,
    gravityAcceleration,
    limitSpeed,
    integrateStep,
    sweptCircle,
    collisionOrder,
    sampleHistory,
    sampleHistoryValue,
    retardedSample: sampleRetardedHistory,
    activeGeometry,
    beamRadius,
    predictIntercept,
    contactCapacityComposition,
    contactCapacityAlarm,
    contactCapacityError,
    createRunners,
  });
});

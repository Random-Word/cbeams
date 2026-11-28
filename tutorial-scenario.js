(function () {
  "use strict";
  const PRESET_ID = "relic-tutorial-v1", VERSION = 1, FLEET_NAME = "Drill Wing";
  const SCENARIO_CONFIG = Object.freeze({ seed: 1548, relicSeed: 1548, rulesVersion: 20, budget: 125,
    relicCount: 1, victoryTarget: 1, arrivalScenario: "fold-arrival", objectiveVisibility: "public-v1",
    decisionCadence: "fixed-planning", planningClock: null });
  const formation = [
    ["Extractor", { drive: 16, sensor: 1 }, false],
    ["Laser Escort", { drive: 19, laser: 4, shield: 2, sensor: 2 }, false],
    ["Probe 1", { drive: 9, sensor: 2 }, true],
    ["Probe 2", { drive: 9, sensor: 1 }, false],
    ["Breach Dart", { drive: 12, warhead: 4, sensor: 1 }, false],
    ["Jammer/Decoy", { drive: 13, deceiver: 4, sensor: 1 }, false],
  ];
  function SUGGESTED_FLEET(publicSystem) {
    const { layer, bearing, heading, speed, ships } = publicSystem.plan;
    const defaults = ships[0].systems;
    return { layer, bearing, heading, speed, ships: formation.map(([name, modules, active], i) => ({
      id: `${publicSystem.side || "a"}-drill-${i + 1}`, name, modules: { ...modules },
      offset: (i - 2.5) * 15000, systems: { ...structuredClone(defaults), sensor: { ...defaults.sensor, active } },
    })) };
  }
  const lessons = [
    ["fit-deploy", "Fit & Deploy", "fleetBuilder", ["Capture rig", "Deployed"],
      ["Adjutant is open bottom-left: type, click the mic, or hold V to ask questions, ping controls, or draft orders.",
        "A relic needs a live capture module and a hull that can carry it. Buy the missing rig in the fleet builder; check the arrival vector before deploying."],
      "Welcome to Ember Watch, Admiral. I am Adjutant, your AI staff officer. Type in my panel or hold V to speak anytime for advice, map pings, or draft orders. For your first task, Drill Wing's Extractor is missing its capture rig. Fit it in the fleet builder, check the arrival vector, and deploy."],
    ["chart-transit", "Chart a Transit", "gateway", ["Crossing forecast", "Transit observed"],
      ["Folded layers are connected by public gateways.", "A dashed draft crossing is a forecast, not an accepted transit."],
      "Fleet deployed. The target site lies inward through the gateway network. Plot a transit course through the gate and inspect the dashed preview."],
    ["brief-seal", "Brief Captains & Seal", "captainProgram", ["Presets", "Directives", "Sealed"],
      ["Keep or select a captain preset and brief each hull on intent, awareness, rules of engagement and withdrawal.", "Only the seal commits orders."],
      "Before sealing your first window, review your captains' standing programs and directives so they can react in-turn. Then seal orders."],
    ["fix-contact", "Fix a Contact", "sensorAim", ["Bearing", "Range"],
      ["A bearing alone gives no range.", "Separate passive receivers can cross-fix a signal; an active return can measure range directly."],
      "A bearing line gives direction, not distance. Cross two passive lines for a silent fix, or cue an active sensor to range the contact directly."],
    ["delegate-engage", "Delegate & Engage", "weapons", ["Own engagement or reaction"],
      ["Use delivered evidence and clear lines of sight. Terminal strike arming uses fresh local range.", "Review own firing, jamming and captain responses in the resolved window."],
      "Contacts in range. Weapons are free with clear line of sight; warheads arm inside a hundred kilometers on a fresh fix. Review resolved turns with the time scrubber."],
    ["survey-extract", "Survey & Extract", "objectives", ["Site surveyed", "Cargo aboard", "Extracted"],
      ["Public site knowledge qualifies the survey, not current occupancy.", "Work in the capture band, then carry the relic out of the system."],
      "Task the Extractor to the site to survey, excavate, and couple the relic. Once aboard, clear the outer boundary to extract."],
  ];
  const MILESTONES = Object.freeze(lessons.map(([id, title, pingTarget, chips, conceptNotes, caption]) =>
    Object.freeze({ id, title, clipId: `tutorial-${id}`, pingTarget, chips: Object.freeze(chips),
      conceptNotes: Object.freeze(conceptNotes), caption })));
  const COMPLETE = Object.freeze({ clipId: "tutorial-complete",
    caption: "Relic extracted. Qualification complete, Admiral. Open the post-match replay to compare your sensor fixes against ground truth." });
  const STEP_IDS = Object.freeze(MILESTONES.map(step => step.id));
  const BLOCKER_CODES = Object.freeze(["NO_CAPTURE_HULL", "MISSING_CAPTURE_MODULE"]);
  const EVIDENCE_REFS = Object.freeze(["deployment", "gateway-forecast", "gateway-transit", "captain-seal",
    "bearing-only", "passive-triangulation", "active-cue", "ranged-contact", "captain-reaction", "combat-fire",
    "active-jam", "terminal-arming", "site-survey", "cargo-aboard", "extraction"]);
  const live = (hull, type) => Array.isArray(hull.inventory) ?
    hull.inventory.some(m => m.type === type && m.alive !== false && m.hp > 0) : hull.modules?.[type] > 0;
  const ranged = c => c.kind !== "bearing" && (Number.isFinite(c.range) ||
    Number.isFinite(c.x) && Number.isFinite(c.y));
  const bearing = c => !ranged(c) && (c.kind === "bearing" || Number.isFinite(c.bearing));
  const rangeSource = c => c?.channel === "passive-cross-fix" || c?.provenance?.kind === "passive-cross-fix" ?
    "passive-triangulation" : c?.channel === "targeter" || Number.isFinite(c?.codedDelay) ? "active-cue" :
      c ? "ranged-contact" : null;
  const timeOf = c => c.deliveredAt ?? c.receivedAt ?? c.epoch;
  function evaluateMilestones({ view = {}, uiContext = {}, priorState = {} } = {}) {
    if (view.side && view.side !== "a") view = {};
    const deployed = !!view.phase && view.phase !== "deployment";
    const own = (view.own || []).filter(ship => !ship.side || ship.side === "a");
    const surviving = own.filter(ship => ship.alive !== false);
    const capture = surviving.some(s => live(s, "capture") && live(s, "drive"));
    const fitted = deployed ? capture : (uiContext.plan ?? view.plan)?.ships?.some(s => live(s, "capture") && live(s, "drive"));
    const ownIds = new Set(own.map(s => s.id));
    const events = [...(view.events || []), ...(view.turnReport?.notices || [])].filter(e =>
      (!e.side || e.side === "a") && ownIds.has(e.shipId));
    const inward = deployed && (own.some(s => Number.isInteger(s.layer) && s.layer < 2) ||
      events.some(e => ["translation", "gateway-transit"].includes(e.type) && e.toLayer < e.fromLayer));
    const forecast = deployed && !view.submitted && (uiContext.draftForecast?.paths || []).some(path =>
      ownIds.has(path.id) && path.points?.some((point, i, points) => i > 0 && point.layer < points[i - 1].layer));
    const presets = !!surviving.length && surviving.every(s => {
      const program = s.captain?.fleetDirective?.program ?? s.captain?.program;
      return !!program?.preset?.length ||
        program?.orders === "Execute assigned flight and system orders; retain them unless an authorized contingency applies.";
    });
    const directives = !!surviving.length && surviving.every(s => {
      const briefing = s.captain?.fleetDirective?.program?.briefing ?? s.captain?.program?.briefing;
      return typeof briefing === "string" && !!briefing.trim();
    });
    const sealed = deployed && ((view.turn >= 1 && view.submitted) || view.turn > 1 || !!view.turnReport);
    const contacts = [...(view.contacts || []), ...(view.contactHistory || [])].filter(c =>
      !c.friendly && !c.allied && !c.authenticatedFriendly && c.side !== "a");
    const firstRange = contacts.filter(ranged).reduce((first, contact) => {
      if (!first) return contact;
      const currentAt = timeOf(contact) ?? Infinity, firstAt = timeOf(first) ?? Infinity;
      return currentAt < firstAt || currentAt === firstAt &&
        rangeSource(first) === "ranged-contact" && rangeSource(contact) !== "ranged-contact" ? contact : first;
    }, null);
    const firstAt = timeOf(firstRange || {});
    const sawBearing = contacts.some(bearing);
    const previousRange = priorState.observedIds?.includes("fix-contact");
    const bearingFirst = priorState.contactEvidence?.bearingFirst === true || !previousRange &&
      (!!priorState.contactEvidence?.bearingSeen || sawBearing && (!firstRange || contacts.some(c =>
        bearing(c) && Number.isFinite(firstAt) && timeOf(c) < firstAt)));
    const source = priorState.contactEvidence?.rangeSource && priorState.contactEvidence.rangeSource !== "ranged-contact" ?
      priorState.contactEvidence.rangeSource : rangeSource(firstRange) ?? priorState.contactEvidence?.rangeSource ?? null;
    const ownJam = surviving.some(s => {
      if (!live(s, "deceiver")) return false;
      const tasks = [s.systems?.deceiver, ...Object.values(s.moduleMissions || {}), ...(s.systems?.deceiver?.groups || [])];
      return tasks.some(t => t?.effect === "jam" && t.enabled !== false &&
        contacts.some(c => c.id && (c.id === t.targetId || c.id === t.signalTargetId)));
    });
    const engagement = events.some(e => e.type === "captain-decision" &&
      !["continued", "continue", "held", "fallback", "unresolved", "partial"].includes(e.status ?? e.activity?.status)) ? "captain-reaction" :
      events.some(e => e.type === "combat-fire") || own.some(s => view.turnReport?.ships?.[s.id]?.counts?.["combat-fire"] > 0) ? "combat-fire" :
        events.some(e => e.type === "warhead-armed" && e.mode === "terminal") ? "terminal-arming" : ownJam ? "active-jam" : null;
    const extracted = (view.objectives?.score?.a ?? 0) >= 1;
    const cargo = surviving.some(s => live(s, "capture") && (s.carryingRelic || s.cargoCount > 0 ||
      view.relic?.ownCargo?.some(row => row.shipId === s.id)));
    const survey = cargo || extracted || !!view.publicRelicSites?.length || !!view.relic?.anchored?.fixes?.length ||
      view.relic?.fix?.kind === "body" || Object.values(view.relic?.localSites || {}).some(s => s.fix || s.qualified) ||
      !!priorState.conditions?.["survey-extract"]?.[0]?.met;
    const conditions = [
      [!!fitted, deployed], [forecast || inward, inward], [presets, directives, sealed],
      [bearingFirst || sawBearing || !!source, !!source], [!!engagement],
      [survey, cargo || extracted || !!priorState.conditions?.["survey-extract"]?.[1]?.met, extracted],
    ];
    const achieved = [deployed && capture, inward, presets && directives && sealed, !!source, !!engagement, extracted];
    const observedIds = STEP_IDS.filter((id, i) => achieved[i] || priorState.observedIds?.includes(id));
    const skippedIds = STEP_IDS.filter(id => !observedIds.includes(id) && priorState.skippedIds?.includes(id));
    const activeStepId = STEP_IDS.find(id => !observedIds.includes(id) && !skippedIds.includes(id)) ?? null;
    const provisionalIds = !observedIds.includes("chart-transit") && !skippedIds.includes("chart-transit") && forecast ? ["chart-transit"] : [];
    const blockerCode = deployed && !extracted && !view.outcome?.score?.a && !surviving.some(s => live(s, "capture")) ?
      "NO_CAPTURE_HULL" : view.phase === "deployment" && !fitted ? "MISSING_CAPTURE_MODULE" : null;
    const refs = [achieved[0] && "deployment", inward ? "gateway-transit" : forecast && "gateway-forecast",
      achieved[2] && "captain-seal", source || sawBearing && "bearing-only", engagement,
      extracted ? "extraction" : cargo ? "cargo-aboard" : survey && "site-survey"];
    return { observedIds, skippedIds, provisionalIds, activeStepId, blockerCode,
      evidenceRef: (activeStepId ? refs[STEP_IDS.indexOf(activeStepId)] : refs.findLast(Boolean)) || null,
      contactEvidence: { bearingSeen: sawBearing || !!priorState.contactEvidence?.bearingSeen, bearingFirst, rangeSource: source },
      conditions: Object.fromEntries(MILESTONES.map((step, i) => [step.id,
        step.chips.map((label, j) => ({ label, met: observedIds.includes(step.id) || conditions[i][j] }))])),
    };
  }
  const api = { PRESET_ID, VERSION, FLEET_NAME, SCENARIO_CONFIG, SUGGESTED_FLEET, MILESTONES, COMPLETE, STEP_IDS,
    BLOCKER_CODES, EVIDENCE_REFS, evaluateMilestones };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else globalThis.TutorialScenario = api;
})();

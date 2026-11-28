/*
 * Attack plan catalog for CombatModel.createPlanScenario(defense, attack, options).
 * Data only: no physics, no defender tuning, no hidden-truth guidance.
 *
 * Vehicle pattern semantics (backend contract):
 *  - approachAngle rotates the baseline launch vector (160,-100) about the
 *    protected fleet's initial position; launch distance is fixed.
 *  - shield/deception facing offset 0 = fixed initial inward bearing toward the
 *    fleet (front aspect). π = aft aspect (protects against shots from behind).
 *  - With options.attackBudgetPoints the ordered `vehicles` pattern repeats and is
 *    PREFIX-truncated at the first vehicle that does not fit; max 24 attackers.
 *    Pattern order is therefore deliberate: the first entries are the core of
 *    the tactic so a 0.5x budget still yields a meaningful (non-empty) attack.
 *  - Only modules cost points; hulls are internal bookkeeping. Plain armed 2,
 *    powered decoy 1, shielded 4, deceiver warhead 4, shield+deceiver hybrid 6.
 *    Jink costs nothing extra.
 *
 * KNOWLEDGE ASSUMPTIONS (see KNOWLEDGE_ASSUMPTIONS export): this catalog is a
 * DISCLOSED-DEFENSE STRESS TEST, not a blind or hidden-information competition.
 * The author read the four defense layouts (defense-plans.js IDs centralized,
 * warning-local, rear-local, quantum-overwatch), their declared corridor geometry and
 * fire-control policies before designing counters. Plans use only that
 * design-time doctrine/geometry plus the declared fleet mission ephemeris.
 * Plans contain no runtime orders: every course is solved at construction,
 * there is no homing, no reactive retargeting, and no use of truth diagnostics,
 * runtime sensor estimates, or defender observations.
 *
 * Corridor lanes: the disclosed corridor pickets sit near approachAngle ≈ +0.1 (picketLead
 * 0.55, offset +10). Corridor plans fly lanes in [-0.26,-0.12] so repeated packs
 * (spread ±0.016 per duplicate) never ram a picket (a picket collision blasts the
 * following lane and is not a fleet kill). Found by no-defense audit, not outcome tuning.
 *
 * Tuning record: plan parameters were chosen from geometry/mechanics reasoning
 * and checked only for no-defense validity and launch feasibility (seed 1573).
 * They were NOT optimized against defense outcomes. Held-out evaluation seeds:
 * 19, 83, 211.
 */
(function (root, factory) {
  "use strict";
  const CM = typeof module === "object" && module.exports ? require("./combat-model.js") : null;
  const api = factory(root, CM);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AttackPlans = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root, CombatModelMod) {
  "use strict";
  const PI = Math.PI;

  const DEFENSE_IDS = Object.freeze({
    centralized: "centralized",
    warning: "warning-local",
    rear: "rear-local",
    quantum: "quantum-overwatch",
  });
  const ALL_DEFENSES = Object.freeze(Object.values(DEFENSE_IDS));

  // Legacy stress ratios use actual spend (12 local/EM, 16 quantum pair).
  const BUDGET_REGIMES = Object.freeze([
    Object.freeze({ id: "defense-favored", label: "Defense-favored 0.5x", ratio: 0.5 }),
    Object.freeze({ id: "parity", label: "Parity 1x", ratio: 1 }),
    Object.freeze({ id: "attacker", label: "Attacker-favored 2x", ratio: 2 }),
    Object.freeze({ id: "overwhelming", label: "Overwhelming 4x", ratio: 4 }),
  ]);
  const KNOWLEDGE_ASSUMPTIONS = Object.freeze({
    trialType: "disclosed-defense stress test (NOT a blind/hidden-information trial)",
    designTimeKnown: Object.freeze([
      "Four defense layouts, picket placement doctrine (declared corridor, picketLead, offset, facing) and module budgets.",
      "Defender fire-control policy families (TTI baseline, deterministic threat-utility, seeded weighted-threat).",
      "Declared fleet mission ephemeris used to pre-solve launch courses; fixed launch distance and module capabilities.",
    ]),
    runtimeInformation: "None. Attackers receive no sensor estimates, no defender observations and no truth; orders are fixed at construction.",
    notUsed: Object.freeze(["truth diagnostics", "runtime defender tracks", "seed-specific noise outcomes", "homing / terminal guidance"]),
    futureBlindTrial: "A fair hidden-information competition needs plans authored without these defense configs, using per-side observation packets at common order boundaries; this catalog cannot serve that role.",
  });
  // Held-out record (seeds 19,83,211; fleet kills out of 3; no plan changed after these runs).
  // Lanes were fixed beforehand from a seed-1573 no-defense audit only. Same for all 3 policies
  // unless noted. Treat as a disclosed-defense stress snapshot, not a ranking.
  const HELD_OUT_EVALUATION = Object.freeze({
    seeds: [19, 83, 211], tuneSeed: 1573, optimized: false, backend: "combat-model.js createPlanScenario (2026-10-06)",
    noDefenseValidity: "All 9 plans killed the fleet in all 4 defenses at 1x with noDefense=true (seed 1573); every armed course's first collision is patrol-1 for all regimes.",
    halfBudget: "0.5x: only frontal-shield-wall and shield-deceiver-hybrid beat centralized and quantum-overwatch (3/3, all policies); front-displacement beat centralized (3/3). Everything else, including plain-baseline, failed 0/3. No plan beat warning-local or rear-local at 0.5x.",
    parity: "1x TTI: plain-baseline already kills every defense 3/3, so parity mainly measures volume. Under threat-utility/weighted-threat, plain-baseline drops to 0-1/3 vs centralized and 0/3 vs rear-local while shield/displacement plans keep 3/3. conceal-under-warning failed 0/3 vs all three picket layouts (hypothesis refuted). jam-saturation failed vs warning-local and quantum-overwatch under allocation policies. flank-jink-bypass lost to centralized, as its notes predict.",
  });
  const TUNE_SEED = 1573;
  const EVAL_SEEDS = Object.freeze([19, 83, 211]);

  // Vehicle builders. Every field is explicit so templates validate unchanged.
  function vehicle(id, armed, extra = {}) {
    return Object.freeze({
      id, armed, shield: false, deceptionMode: "none", approachAngle: 0, impactTime: 42,
      maneuver: "coast", shieldFacingOffset: 0, deceptionFacingOffset: 0, ...extra,
    });
  }
  const plain = (id, extra) => vehicle(id, true, extra);                                      // 3
  const decoy = (id, extra) => vehicle(id, false, extra);                                     // 2
  const shielded = (id, extra) => vehicle(id, true, { shield: true, ...extra });              // 5
  const deceiver = (id, mode, extra) => vehicle(id, true, { deceptionMode: mode, ...extra }); // 5
  const hybrid = (id, mode, extra) => vehicle(id, true, { shield: true, deceptionMode: mode, ...extra }); // 7

  const plan = p => Object.freeze({ ...p, author: "Opus 5.5", knowledgeBasis: "design-time disclosed defense doctrine/geometry; no runtime sensing", targetDefenseIds: Object.freeze(p.targetDefenseIds), vehicles: Object.freeze(p.vehicles) });

  const ATTACK_PLANS = Object.freeze([
    plan({
      id: "plain-baseline",
      name: "Plain missile stream",
      description: "Unmodified armed missiles on the declared corridor, one every 2 s pattern slot. Control for every comparison.",
      hypothesis: "No tactic: any advantage comes only from budget (more 3-point missiles than the defense can service before impact). Establishes the baseline exchange rate the tactical plans must beat.",
      targetDefenseIds: ALL_DEFENSES,
      minBudgetPoints: 3,
      vehicles: [plain("plain-a", { approachAngle: -0.12, impactTime: 42 }), plain("plain-b", { approachAngle: -0.18, impactTime: 44 })],
      notes: "Failure modes: the declared corridor is exactly what the defenses were placed for; at 0.5x (2 missiles) every defense should win. Repeats separate by 0.016 rad so packs arrive nearly co-linear and are tracked in one window.",
    }),
    plan({
      id: "frontal-shield-wall",
      name: "Frontal shielded wall",
      description: "Nose-shielded warheads (shield facing the fleet) with a trailing plain missile, all on the declared corridor.",
      hypothesis: "Centralized fleet and outward warning pickets engage from the front aspect, inside the shield arc. Each shield bank absorbs several front pulses, so the defense spends cadence on shots that do nothing and the trailing plain missile arrives during that saturation.",
      targetDefenseIds: [DEFENSE_IDS.centralized, DEFENSE_IDS.warning, DEFENSE_IDS.quantum],
      minBudgetPoints: 5,
      vehicles: [shielded("shield-a", { approachAngle: -0.12, impactTime: 42 }), shielded("shield-b", { approachAngle: -0.18, impactTime: 43 }), plain("trail", { approachAngle: -0.15, impactTime: 45 })],
      notes: "Failure modes: active shield emission raises signature (earlier, better tracks); shield mass slows response but launch is re-solved; shield recharge between widely spaced pulses; the rear armed picket fires from the aft aspect outside the arc; blast never stopped but kill is by laser dose. At 0.5x only one shielded missile fits (2 points unspent).",
    }),
    plan({
      id: "front-displacement",
      name: "Front-directed displacement",
      description: "Warheads carry a displacing deceiver pointed at the fleet so every fleet-side bearing is coherently biased; plain missiles follow in the same lane.",
      hypothesis: "Fleet-co-located sensors all lie inside the front deceiver cone, so bearings share one coherent bias. Gravity tracks built only from biased bearings aim pulses beside the true missile; the follow-on plain missile benefits from wasted cadence. Randomized (weighted) target choice does not remove a coherent bias.",
      targetDefenseIds: [DEFENSE_IDS.centralized, DEFENSE_IDS.quantum],
      minBudgetPoints: 5,
      vehicles: [deceiver("displace-a", "displace", { approachAngle: -0.12, impactTime: 42 }), deceiver("displace-b", "displace", { approachAngle: -0.18, impactTime: 43 }), plain("lane-follow", { approachAngle: -0.15, impactTime: 45 })],
      notes: "Failure modes: a detached sensor off-axis (warning/relay picket, rear picket after passage) may sit outside the cone and see true bearings, giving inconsistent fixes; at short range the absolute miss (bias x range) shrinks below beam footprint; active timing returns can still range the target. Fixed facing, no runtime retargeting.",
    }),
    plan({
      id: "conceal-under-warning",
      name: "Concealed slip past warning",
      description: "Concealing warheads (front cone) on a slightly offset lane with a decoy screen arriving earlier.",
      hypothesis: "Outward warning pickets and remote sensors exist to detect early. Concealment attenuates the forward-facing signature 25x, pushing first detection close to impact; earlier bright decoys absorb the warning timeline so the concealed warheads are discovered late with little remaining cadence.",
      targetDefenseIds: [DEFENSE_IDS.warning, DEFENSE_IDS.quantum, DEFENSE_IDS.centralized],
      minBudgetPoints: 5,
      vehicles: [deceiver("conceal-a", "conceal", { approachAngle: -0.2, impactTime: 44 }), decoy("screen", { approachAngle: -0.12, impactTime: 40 }), deceiver("conceal-b", "conceal", { approachAngle: -0.26, impactTime: 46 })],
      notes: "Failure modes: a picket outside the front cone (off-axis offset, or rear picket viewing the aft side after passage) sees full signature; concealment does not hide from very short-range targeting; emergency override still fires on delivered inbound tracks; decoys without warheads cannot score. Held-out observation: the warning picket detected all concealed vehicles from t≈3 s (0.04 attenuation still clears minSNR at picket range), so this plan fails vs every picket layout. At 0.5x: one concealed warhead + one decoy (7).",
    }),
    plan({
      id: "jam-saturation",
      name: "Jammer with decoy saturation",
      description: "An armed jammer leads, decoys arrive first at slightly different bearings, plain warheads hide in the noisy window.",
      hypothesis: "Jam noise inflates bearing sigma for every contact in the same window; TTI baseline services earliest-arriving decoys first, and deterministic allocation spends shots on indistinguishable decoys. One fire-control center (centralized or quantum-concentrated) cannot cover the whole cluster before impact.",
      targetDefenseIds: [DEFENSE_IDS.centralized, DEFENSE_IDS.quantum],
      minBudgetPoints: 7,
      vehicles: [
        deceiver("jammer", "jam", { approachAngle: -0.18, impactTime: 44 }),
        decoy("decoy-a", { approachAngle: -0.14, impactTime: 40 }),
        plain("hidden-a", { approachAngle: -0.2, impactTime: 43 }),
        decoy("decoy-b", { approachAngle: -0.22, impactTime: 41 }),
        decoy("decoy-c", { approachAngle: -0.26, impactTime: 42 }),
      ],
      notes: "Failure modes: the jammer is the brightest object (jamPower emission) and is easily tracked and shot; jam only affects windows that contain it; a remote sensor outside the cone is unjammed; uncertainty-aware or weighted allocation may still spread shots across warheads. At 0.5x the pack is jammer + one decoy only (7).",
    }),
    plan({
      id: "aft-shield-vs-rear-gun",
      name: "Aft-shielded pass of rear gun",
      description: "Warheads with shields facing aft (offset π) fly the declared corridor past the rear-facing picket; plain missiles add mass.",
      hypothesis: "The rear-facing armed picket only acquires after passage and fires at the aft aspect. An aft shield absorbs exactly those shots, while the fleet keeps only one laser in this layout. Cost difference is real (5 vs 3), but the picket's laser is mostly wasted.",
      targetDefenseIds: [DEFENSE_IDS.rear],
      minBudgetPoints: 5,
      vehicles: [shielded("aft-a", { shieldFacingOffset: PI, approachAngle: -0.12, impactTime: 42 }), plain("lane-plain", { approachAngle: -0.15, impactTime: 44 }), shielded("aft-b", { shieldFacingOffset: PI, approachAngle: -0.18, impactTime: 46 })],
      notes: "Failure modes: the fleet's remaining laser fires from the front, outside an aft arc; if the picket acquires before passage (picket offset geometry) shots land on the unshielded nose; shield brightness makes tracks better. Against front-heavy defenses this plan is deliberately the wrong counter. Held-out: at 0.5x (one aft-shielded vehicle) it fails vs rear-local; it only wins at 1x where plain volume also wins, so the aft-shield effect is not separated yet.",
    }),
    plan({
      id: "multi-axis-salvo",
      name: "Multi-axis simultaneous salvo",
      description: "Plain missiles launched from three widely separated bearings timed to impact together.",
      hypothesis: "Directional pickets are placed on the declared corridor; flanking axes leave the picket sensors' arcs and require the fleet alone to engage. Simultaneous arrival compresses every engagement into the same final seconds so cadence, not accuracy, limits the defense.",
      targetDefenseIds: [DEFENSE_IDS.warning, DEFENSE_IDS.rear, DEFENSE_IDS.quantum],
      minBudgetPoints: 3,
      vehicles: [plain("axis-center", { approachAngle: -0.15, impactTime: 45 }), plain("axis-left", { approachAngle: -0.9, impactTime: 45 }), plain("axis-right", { approachAngle: 0.9, impactTime: 45 })],
      notes: "Failure modes: the centralized fleet has a full-width scout and loses little to dispersion; off-corridor courses curve under gravity and may be tracked earlier from the fleet; at 0.5x only two axes are used. Feasibility of flank angles is verified at construction (missions.approachViable).",
    }),
    plan({
      id: "flank-jink-bypass",
      name: "Flank jinking bypass",
      description: "Plain jinking missiles from one flank outside the picket arcs, staggered so the fleet tracker never settles.",
      hypothesis: "Pickets (warning, rear, relay) watch the declared corridor; a flank approach bypasses them so the defense degenerates to the fleet's own sensors, and seeded lateral burns unknown to the gravity tracker degrade the remaining fire solutions at long time of flight.",
      targetDefenseIds: [DEFENSE_IDS.warning, DEFENSE_IDS.rear, DEFENSE_IDS.quantum],
      minBudgetPoints: 3,
      vehicles: [plain("flank-a", { approachAngle: 1.1, impactTime: 46, maneuver: "jink" }), plain("flank-b", { approachAngle: 1.2, impactTime: 49, maneuver: "jink" })],
      notes: "Failure modes: jinks are bounded and small at close range; centralized defense loses nothing from the flank; repeats stagger only by the pack separation, not time. A planned course must remain feasible (jink schedule is pre-solved, no homing).",
    }),
    plan({
      id: "shield-deceiver-hybrid",
      name: "Shielded displacing hybrid",
      description: "Expensive warheads combining a front shield and front displacement, escorted by a plain missile.",
      hypothesis: "Displacement wastes most fleet pulses; the shield absorbs the remainder that do land from the front. Fewer vehicles, but each needs both a correct-aim and an over-capacity dose to kill.",
      targetDefenseIds: [DEFENSE_IDS.centralized, DEFENSE_IDS.warning, DEFENSE_IDS.quantum],
      minBudgetPoints: 7,
      vehicles: [hybrid("hybrid-a", "displace", { approachAngle: -0.14, impactTime: 43 }), plain("escort", { approachAngle: -0.19, impactTime: 44 })],
      notes: "Failure modes: 6 points buys fewer bodies than plain saturation; shield emission brightens the target; displacement fails versus off-axis sensors and aft shots (rear picket). If neither tactic alone works, the combination may still lose to plain volume at equal points.",
    }),
  ]);

  function catalog() {
    const CM = (root && root.CombatModel) || CombatModelMod;
    return CM && CM.MODULE_CATALOG ? CM.MODULE_CATALOG : null;
  }

  function vehicleCost(v, cat = catalog()) {
    if (!cat) throw new Error("CombatModel.MODULE_CATALOG is required for costs.");
    return cat.hull.points + cat.drive.points + (v.armed ? cat.warhead.points : 0) +
      (v.shield ? cat.shield.points : 0) + (v.deceptionMode !== "none" ? cat.deceiver.points : 0);
  }
  // Preview of backend prefix-truncation scaling (backend is authoritative).
  function previewComposition(attackPlan, budgetPoints, maxAttackers = 24) {
    const out = []; let remaining = budgetPoints;
    while (out.length < maxAttackers) {
      const v = attackPlan.vehicles[out.length % attackPlan.vehicles.length], cost = vehicleCost(v);
      if (cost > remaining) break;
      out.push(v.id); remaining -= cost;
    }
    return { vehicleIds: out, spent: budgetPoints - remaining, unspent: remaining, supported: out.length > 0 && out.some((id, i) => attackPlan.vehicles[i % attackPlan.vehicles.length].armed) };
  }
  function budgetFor(defenseSpentPoints, regime) { return Math.floor(defenseSpentPoints * regime.ratio); }

  return Object.freeze({ AUTHOR: "Opus 5.5", ATTACK_PLANS, BUDGET_REGIMES, KNOWLEDGE_ASSUMPTIONS, HELD_OUT_EVALUATION, DEFENSE_IDS, TUNE_SEED, EVAL_SEEDS, vehicleCost, previewComposition, budgetFor });
});

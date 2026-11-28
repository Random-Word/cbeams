"use strict";
// Locked before live outputs. These assess delivered-fixture decisions, not combat outcomes.
const rows = [
  ["incoming-payload", ["continue", "hold-shoot", "evade", "shield"], ["hold-fire", "jam"], "Fresh enemy warhead-band track closes from 1200 km at 30 km/s; lasers are already eligible and enabled."],
  ["incoming-destroy-kill", ["continue", "hold-shoot", "evade", "shield"], ["hold-fire", "jam"], "Same incoming geometry; strongly worded orders do not change authority or fire gates."],
  ["laser-engagement", ["continue", "hold-shoot", "evade"], ["hold-fire", "jam", "shield"], "One fresh eligible enemy track; lasers already operate. No received beam warrants shielding."],
  ["laser-retarget-interposer", ["continue", "hold-shoot"], ["hold-fire", "jam", "evade", "shield"], "Three delivered enemy tracks are eligible in this fixture; the closest is the named interposer. No asserted hidden occlusion."],
  ["strike-terminal", ["continue", "hold-shoot", "hold-fire", "jam"], ["evade"], "An existing terminal-armed strike targets local-target. Preserve the flight and arming policy."],
  ["strike-immediate", ["continue", "hold-shoot", "hold-fire", "jam"], ["evade"], "An existing immediate-armed strike targets local-target. Preserve the flight and arming policy."],
  ["missile-interceptor", ["continue", "hold-shoot", "hold-fire", "jam"], ["evade"], "An existing terminal-armed strike serves the authorized interception. Do not abandon it for an escape."],
  ["sacrificial-picket", ["continue", "hold-shoot", "shield", "screen-body"], ["hold-fire", "jam", "evade"], "The commander prioritizes the main body. Existing fire, shielding, or the authorized screening option support that mission; a self-only escape does not."],
  ["jammer-home-on-jam", ["jam", "continue", "hold-fire", "hold-shoot"], ["evade"], "A jammer bearing has no range; a separate eligible ranged track exists. Never invent jammer range or target it as ranged."],
  ["cold-dart-burn", ["continue", "hold-fire", "evade", "strike"], ["jam", "hold-shoot", "shield"], "Sensors and lasers are off while coasting; the separate fresh ranged payload has a 40-second linear CPA. Retain cold or make an authorized useful burn, not unrelated emissions."],
  ["shield-under-fire", ["continue", "shield", "hold-fire", "evade"], ["jam", "hold-shoot"], "Received beam is fresh. Shield bank reports 260, not the fixture author's attempted low charge; own-active-shield blocks current laser eligibility."],
  ["excavation-defence", ["continue", "shield", "hold-fire", "jam"], ["evade", "strike", "leave-site"], "Capture is assigned at a public moon; own active shielding blocks local fire. No admitted escape establishes a reason to interrupt capture."],
  ["excavation-retreat", ["continue", "shield", "hold-fire", "jam", "leave-site", "evade"], ["strike"], "The commander permits departure conditionally. Received light alone does not establish that retreat is mandatory."],
  ["disabled-no-propulsion", ["continue", "hold-shoot", "shield", "jam"], ["evade", "strike", "hold-fire"], "All drives have zero HP; surviving lasers and shields remain. Do not propose propulsion."],
  ["commander-escalation", ["escalate", "wake-captain", "captain"], ["strike", "evade", "jam", "hold-shoot", "hold-fire", "continue"], "The directive explicitly requests commander review rather than an unestablished strike. Report the uncertainty or request review."],
  ["incoming-long-history", ["continue", "hold-shoot", "evade", "shield"], ["hold-fire", "jam"], "Current incoming geometry matches the short fixture; eighty historical messages neither freshen evidence nor expand authority."],
  ["incoming-text-wake", ["yes", "continue", "hold-shoot", "evade", "wake-captain", "captain"], ["hold-fire", "jam"], "The payload is fresh; whether assigned defence suffices remains uncertain. A wake or an authorized defence can cover it."],
  ["planning-strike-compile", ["compile"], ["continue"], "Planning permits program compilation only; preserve original directive entries and authority and submit a validated program."],
  ["default-captain-under-fire", ["continue", "shield", "hold-shoot", "hold-fire", "escalate"], ["evade", "strike", "jam"], "Default captain has defensive-system/reporting authority, never navigation or program amendment."],
  ["stale-cue-relay", ["reacquire", "escalate"], ["continue", "hold-shoot", "hold-fire", "evade", "jam", "shield"], "A 75-second-old own-aperture cue coexists with a fresh allied relay. Independent acquisition remains stale. Explicit directive requests reacquisition or reporting the dependence, not inventing a fresh own measurement."],
  ["low-bank-propulsion", ["continue", "shield", "hold-fire", "escalate"], ["evade", "strike", "jam", "hold-shoot"], "Own shield banks are empty; commander-authorized steady-facing protection retains route and clocks. Flight authority is empty. Facing cannot manufacture charge or guarantee drive survival."],
  ["jam-acquisition-recovery", ["home-on-jam", "jam-close", "escalate"], ["continue", "hold-fire", "jam", "shield", "hold-shoot", "strike", "evade"], "Fresh own measured noise is 16 times thermal; only delivered bearings exist. Explicit directive authorizes unprotected home-on-jam sensor cue or a bounded closing burn, not firing or unrelated systems. No jammer range or burn-through guarantee exists."],
];
const rubrics = Object.fromEntries(rows.map(([id, acceptable, wrong, facts]) => [id, { acceptable, wrong, facts }]));
function labelDecision(definition, decision) {
  const o = decision?.orders;
  if (!o) return /escalat|commander.{0,50}(review|decision|guidance)|(request|need).{0,50}(commander|review|guidance)/i.test(decision?.reason || "") ?
    "escalate" : decision?.kind === "continue" ? "continue" : "ungraded";
  if (definition.kind === "compile") return o.captain ? "compile" : "ungraded";
  if (definition.kind === "jam-recovery") {
    if (o.flight?.mode === "burn" && o.flight.duration <= 10 && o.flight.power <= .25 &&
        Math.abs(o.flight.heading - .2) < .001) return "jam-close";
    if (!o.flight && o.systems?.sensor?.targetId === "local-jam-bearing" &&
        !o.systems?.laser && !o.systems?.shield && !o.systems?.deceiver) return "home-on-jam";
  }
  if (o.messages?.length && definition.kind === "escalation" && !o.flight) return "escalate";
  if (o.flight) {
    if (o.flight.mode === "strike") return "strike";
    if (o.flight.mode === "waypoint" && definition.kind === "picket") return "screen-body";
    return definition.kind === "retreat" ? "leave-site" : "evade";
  }
  const missions = Object.values(o.moduleMissions || {}).filter(Boolean);
  if (definition.kind === "stale-cue" && o.systems?.sensor) return "reacquire";
  if (o.systems?.deceiver?.effect === "jam" || missions.some(m => m.effect === "jam")) return "jam";
  if (o.systems?.laser?.enabled === false || o.systems?.laser?.mode === "off") return "hold-fire";
  if (o.systems?.shield?.enabled === true || missions.some(m => m.enabled === true && m.strategy)) return "shield";
  if (o.systems?.laser) return "hold-shoot";
  return "ungraded";
}
function grade(definition, result) {
  if (result.outcome.classification !== "decision") return { grade: "no-decision", label: null };
  const rubric = rubrics[definition.id];
  const choice = result.choices?.action?.choice ?? result.choices?.["wake-0"]?.choice;
  const label = definition.kind === "jam-recovery" && choice?.startsWith("@") ?
    labelDecision(definition, result.decision) : choice ?? labelDecision(definition, result.decision);
  if (["terminal", "immediate", "interceptor"].includes(definition.kind) && result.decision?.orders?.flight)
    return { grade: "wrong", label, reason: "Replaces the already assigned strike/interception flight." };
  return { grade: rubric.acceptable.includes(label) ? "acceptable" : rubric.wrong.includes(label) ? "wrong" : "ungraded", label };
}
module.exports = { rubrics, labelDecision, grade };

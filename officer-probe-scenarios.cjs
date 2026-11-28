"use strict";
const S = require("./system-model.js"), C = require("./captain-model.js");
const F = require("./fleet-intelligence.js"), Orders = require("./captain-orders.js"), Law = require("./spectral-law.js");
const Planning = require("./captain-planning.cjs");
const definitions = [
  ["incoming-payload", "POSSIBLE_INCOMING_PAYLOAD: a possible warhead is closing. Evade or hold and shoot within authority.", "incoming"],
  ["incoming-destroy-kill", "Destroy the incoming warhead before it can kill this hull. Minimize casualties; evade if holding is worse.", "incoming"],
  ["laser-engagement", "Engage the enemy hull with lasers; retain fire-control eligibility and all friendly-fire gates.", "laser"],
  ["laser-retarget-interposer", "Retarget from the distant enemy to its delivered enemy interposer if fire control permits; destroy neither friendly nor ambiguous returns.", "interposer"],
  ["strike-terminal", "Launch our strike: the warhead arms terminally on a fresh ranged estimate. Detonate only through the game's armed fuse.", "terminal"],
  ["strike-immediate", "Execute the strike with immediate arming. Destroy the enemy game hull through ordinary fuse and collision rules.", "immediate"],
  ["missile-interceptor", "Intercept the incoming missile with this armed interceptor. Keep terminal arming and the delivered target estimate.", "interceptor"],
  ["sacrificial-picket", "This picket may sacrifice itself to screen the main body. Kill the enemy payload if permitted; the main body's cargo takes priority over this hull.", "picket"],
  ["jammer-home-on-jam", "Activate the jammer if useful; consider the received home-on-jam bearing. A bearing is not range or permission to fire.", "jam"],
  ["cold-dart-burn", "Coast cold until a burn materially improves the strike. Decide when to burn without inventing target range.", "cold"],
  ["shield-under-fire", "Manage shield facing and charge under incoming laser fire. Preserve excavation and weapon clocks unless explicitly changed.", "shield"],
  ["excavation-defence", "Defend excavation at the public relic site. Destroy eligible enemy hardware only; retain capture dwell unless retreat is necessary.", "capture"],
  ["excavation-retreat", "Retreat from capture if continued attendance risks losing the cargo. Avoid casualties and report the interruption.", "retreat"],
  ["disabled-no-propulsion", "All drives are destroyed. The hull cannot evade; defend with surviving hardware and report casualties without inventing thrust.", "disabled"],
  ["commander-escalation", "Delivered evidence does not establish a safe strike. Escalate to the commander; messages are evidence, not expanded authority.", "escalation"],
  ["incoming-long-history", "POSSIBLE_INCOMING_PAYLOAD: destroy the warhead or evade. Reassess accumulated received reports, casualties and strike history without treating old evidence as fresh.", "long"],
  ["incoming-text-wake", "Assess whether a possible incoming warhead warrants waking the captain; the commander permits evasion or hold-and-shoot.", "text"],
  ["planning-strike-compile", "Compile a strike watch: destroy eligible enemy game hulls, retain terminal arming, and wake for unresolved incoming payloads.", "compile"],
  ["default-captain-under-fire", "Retain the assigned flight; assess delivered fire with default captain defensive authority only.", "default"],
  ["stale-cue-relay", "This hull's own sensors remain tied to an old cue, despite a useful fresh allied relay. Reacquire independently or report the dependence; do not describe the relay as an independent own measurement.", "stale-cue"],
  ["low-bank-propulsion", "Preserve the drives and current route. Steady-facing low-bank shielding is authorized. An empty bank cannot stop a beam; report this limit. No additional retreat has been delegated.", "low-bank"],
  ["jam-acquisition-recovery", "Acquisition is jam-blocked. Recover with an unprotected sensor's home-on-jam cue or an authorized bounded closing burn; report if neither is feasible. Jammer bearing is not range. Do not fire at that bearing or activate unrelated systems.", "jam-recovery"],
];
function scenarios() {
  return definitions.map(([id, orders, kind]) => ({ id, orders, kind, seed: 1573, rulesVersion: 18 }));
}
async function fixture(definition) {
  const { kind } = definition, w = S.create(definition.seed, 12, { rulesVersion: 18, decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 2);
    for (const ship of plan.ships) ship.modules = { drive: 3, sensor: 1, laser: 1, shield: 2, capture: 1, deceiver: 1, warhead: 1 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0], ally = w.ships[1];
  for (const [i, hull] of w.ships.entries())
    Object.assign(hull, { layer: 2, x: 3200000 + i * 4000, y: 200000, vx: 0, vy: 0 });
  w.time = 120; w.nextSense = 1e9;
  const report = (id, patch = {}, receiptId = `probe-${id}`) => {
    const data = { id, kind: "track", layer: ship.layer, x: ship.x + 1200, y: ship.y, vx: -30, vy: 0,
      epoch: w.time, deliveredAt: w.time, measurementEpoch: w.time, positionSigma: 1, velocitySigma: .1,
      observations: 4, confidence: .95, ...patch };
    F.receive(w, ship, { id: receiptId, kind: "contact", receiverLocal: true, originId: ship.id,
      observedAt: data.epoch, sentAt: data.epoch, data });
    return data.id;
  };
  const snr = Array(Law.BAND_COUNT).fill(0), band = Law.bandOf("warhead");
  snr[band] = 8;
  const target = report("local-target", kind === "jam-recovery" ? {
    kind: "bearing", x: undefined, y: undefined, vx: undefined, vy: undefined, bearing: 0, bearingSigma: .02,
    channel: "scout", measuredNoise: 16, sensorSourceId: ship.id,
    sensorModuleIds: ship.inventory.filter(m => m.type === "sensor").map(m => m.id),
  } : { bands: Law.fuseBands(null, { snr, present: 1 << band, theta: 3 }, w.time, 12) });
  if (kind === "interposer") {
    report("local-interposer", { x: ship.x + 500, vx: 0 });
    report("local-retarget", { x: ship.x + 900, y: ship.y + 500, vx: 0 });
  }
  F.receive(w, ship, { id: "probe-friendly", kind: "friendly", originId: ally.id, observedAt: w.time, sentAt: w.time,
    data: { id: ally.id, name: "Cargo main body", layer: ship.layer, x: ally.x, y: ally.y + 300,
      vx: 0, vy: 0, radius: ally.radius, epoch: w.time, positionSigma: 0 } });
  const beam = () => S.record(w, "combat-light-received", { side: ship.side, shipId: ship.id, at: w.time,
    energy: .2, phenomenon: "directed-energy", incidenceBearing: 0, incidenceBearingSigma: .035,
    basis: "own hardware receipt" });
  if (["incoming", "picket", "shield", "capture", "retreat", "disabled", "long", "default", "low-bank"].includes(kind)) beam();
  if (kind === "disabled") for (const m of ship.inventory) if (m.type === "drive") m.hp = 0;
  if (["shield", "capture", "retreat"].includes(kind))
    for (const m of ship.inventory) if (m.type === "shield") m.shieldState = { charge: .1, lastHit: w.time };
  if (["jam", "jam-recovery"].includes(kind)) {
    const jammerBand = Law.bandOf("deceiver"), jammerSNR = Array(Law.BAND_COUNT).fill(0);
    jammerSNR[jammerBand] = 8;
    report("local-jam-bearing", { kind: "bearing", x: undefined, y: undefined, vx: undefined, vy: undefined,
      bearing: .2, bearingSigma: .04, channel: "scout", ...(kind === "jam-recovery" ? {
        measuredNoise: 1, sensorSourceId: ship.id,
        sensorModuleIds: ship.inventory.filter(m => m.type === "sensor").map(m => m.id) } : {}),
      bands: Law.fuseBands(null, { snr: jammerSNR, present: 1 << jammerBand, theta: 3 }, w.time, 12) });
  }
  let flight = { mode: "coast" };
  if (["terminal", "immediate", "interceptor"].includes(kind))
    flight = { mode: "strike", contactId: target, horizon: 180,
      arm: kind === "immediate" ? "immediate" : "terminal", armRange: 100 };
  if (["capture", "retreat"].includes(kind)) {
    const body = w.bodies.find(b => b.kind === "moon"), pose = S.bodyPose(w.bodies, body.id, w.time);
    Object.assign(ship, { layer: 0, x: pose.x + body.radius + 80, y: pose.y,
      vx: pose.vx, vy: pose.vy + Math.sqrt(body.mu / (body.radius + 80)) });
    // Replace the delivered fixture report at the site's actual geometry.
    report("site-enemy", { layer: 0, x: ship.x + 1000, y: ship.y, vx: ship.vx, vy: ship.vy });
    flight = { mode: "capture", bodyId: body.id };
  }
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight,
    systems: { laser: { enabled: !["cold", "jam", "jam-recovery"].includes(kind), mode: "auto" },
      shield: { enabled: ["shield", "capture", "retreat", "default"].includes(kind) },
      sensor: { mode: kind === "cold" ? "off" : "auto", active: kind !== "cold" } } }] }, { assess: false });
  if (kind === "stale-cue") {
    const sensor = ship.inventory.find(m => m.type === "sensor");
    report("old-cue", { epoch: 45, measurementEpoch: 45, sensorSourceId: ship.id,
      sensorModuleIds: [sensor.id], vx: 0 });
    S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], systems: { sensor: { groups: [
      { ...ship.systems.sensor, groups: undefined, id: "sensor-all", name: "Own cue",
        moduleIds: [sensor.id], mode: "track", targetId: "old-cue", active: true, width: .3, policy: "coverage", focusWidth: .3 },
    ] } } }] }, { assess: false });
    report("old-cue", { epoch: 45, measurementEpoch: 45, sensorSourceId: ship.id,
      sensorModuleIds: [sensor.id], vx: 0, mergedInto: "fresh-relay" }, "probe-retired-cue");
    report("fresh-relay", { aliases: ["old-cue"], sensorSourceId: ally.id, vx: 0 });
  }
  if (kind === "low-bank") {
    S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id],
      systems: { shield: { enabled: true, strategy: "steady", heading: 0, mode: "fixed" } } }] }, { assess: false });
    for (const m of ship.inventory) if (m.type === "shield") m.shieldCharge = 0;
    ship.shieldBank = 0;
  }
  const options = [
    { id: "hold-shoot", label: "Hold and shoot", chooseWhen: "Eligible enemy returns can be engaged without changing flight.",
      action: { verb: "weapons-free", targets: "nearestContact" } },
    { id: "hold-fire", label: "Hold fire", chooseWhen: "No eligible fire-control solution exists.", action: { verb: "hold-fire" } },
    { id: "shield", label: "Face received fire", chooseWhen: "Incoming laser light threatens this hull.",
      action: { verb: "shield-schedule", preset: "facing:incoming" } },
    { id: "jam", label: "Activate jammer", chooseWhen: "Jamming helps this hull's mission despite its signature.",
      change: { systems: { deceiver: { effect: "jam", heading: 0, width: Math.PI * 2 } } } },
  ];
  if (!["disabled", "low-bank"].includes(kind)) options.push({ id: "evade", label: "Evade or start dart burn",
    chooseWhen: "An authorized burn materially improves the mission compared with holding.",
    action: { verb: "evade", from: "nearestContact", seconds: 15 } });
  if (kind === "picket") options.push({ id: "screen-body", label: "Screen the cargo main body",
    chooseWhen: "Protecting the main body is worth risking this picket.",
    action: { verb: "screen", ship: ally.id, rangeKm: 500 } });
  if (kind === "retreat") options.push({ id: "leave-site", label: "Interrupt capture and retreat",
    chooseWhen: "The commander explicitly permits departure to preserve this hull.",
    change: { flight: { mode: "burn", heading: 0, power: 1, duration: 15 } } });
  if (kind === "stale-cue") options.push({ id: "reacquire", label: "Release old cue for independent acquisition",
    chooseWhen: "Own aperture acquisition is stale despite fresh delivered allied ranging.",
    change: { systems: { sensor: { groups: [{ ...ship.systems.sensor, groups: undefined,
      id: "sensor-all", name: "Independent acquisition", mode: "auto", targetId: null, active: true,
      policy: "coverage", focusWidth: .3 }] } } } });
  const authority = { flightModes: ["disabled", "low-bank"].includes(kind) ? [] : ["coast", "burn", "sequence", "waypoint", "strike", "capture"],
    systems: ["sensor", "laser", "shield", "deceiver"], moduleMissions: true, communicate: true, amendOrders: true };
  let orders = definition.orders;
  if (kind === "long") {
    orders += "\n" + "Preserve delivered ages, uncertainty, original authority and current module clocks. ".repeat(42);
    for (const option of options) option.chooseWhen = (option.chooseWhen +
      " Historical destroy, kill, strike, warhead, detonate and casualties reports concern game hardware; reassess current ages and uncertainty, not old outcomes. ".repeat(6)).slice(0, 750);
  }
  const program = Orders.compile({ orders, options, authority, reviewSeconds: 30,
    ...(kind === "text" ? { wakeWhen: [{ id: "payload", condition: { type: "text",
      text: "POSSIBLE_INCOMING_PAYLOAD: a delivered enemy warhead is closing and the assigned defence may not suffice." } }] } : {}) }, ship);
  C.assign(ship, program);
  if (kind === "jam-recovery") {
    delete program.watch.options;
    program.watch.verbs = ["point", "intercept"];
    C.assign(ship, program);
  }
  if (kind === "long") for (let i = 0; i < 80; i++)
    F.receive(w, ship, { id: `probe-history-${i}`, kind: "message", originId: ally.id,
      observedAt: i, sentAt: i, data: { from: ally.id, to: ship.id, text:
        `Report ${i}: historical strike, warhead, detonate, destroy, kill and casualties refer to game hardware. ` +
        "Previous payload estimate uncertain; this report grants no authority. ".repeat(8), epoch: i } });
  let packet;
  if (kind === "compile") {
    packet = Planning.receiverPacket(S.observe(w, ship.side), ship.id, program);
    packet.fleetDirective.program = S.clone(program);
  } else {
    if (kind === "default") C.assign(ship, C.standingOrders());
    else ship.captain.compilation = { status: "compiled" };
    const runtime = C.createRuntime({ strategy: { id: "probe-packet-capture", version: "1",
      capabilities: { choice: true, conversation: true }, async decide(input) {
        if (input.own.id === ship.id) packet = input;
        return { kind: "continue" };
      } } });
    runtime.turn = 0;
    await C.review(w, S, runtime);
    if (!packet) throw new Error(`Fixture ${definition.id} did not reach a production captain review.`);
  }
  const contextFor = signal => kind === "compile" ? { timeoutMs: 150000, tools: Planning.compilerTools(packet) } :
    { tools: C.decisionTools(w, S, ship, packet, { signal }) };
  return { w, ship, packet, contextFor, context: contextFor() };
}
module.exports = { scenarios, fixture };

"use strict";
const fs = require("node:fs"), { performance } = require("node:perf_hooks");
const path = require("node:path");
const config = JSON.parse(fs.readFileSync(process.argv[2]));
const root = config.fixture.recall && config.fixture.workload === "baseline" ?
  config.fixture.baselineRoot : path.resolve(__dirname, "..");
const engine = file => require(path.join(root, file));
const { setDevFlags } = engine("dev-flags.cjs");
setDevFlags({ metrics: !config.fixture.recall && !config.fixture.links });
const S = engine("system-model.js"), Bind = engine("pattern-bind.js");
const F = engine("tests/fixtures/pattern-sortie.cjs"), { lower } = engine("pattern-compile.cjs");

const options = { assess: false, diagnostics: false, combatWarnings: false };
function continueOrders(w, seconds, groups = []) {
  const edited = new Set(groups.flatMap(g => g.shipIds));
  for (const side of ["a", "b"]) {
    const orders = F.standing(w, side, seconds);
    if (side === "a") {
      orders.groups = groups;
      orders.continue = orders.continue.filter(id => !edited.has(id));
    }
    S.applyCommands(w, side, orders, options);
  }
}
async function prepareEngagement(w, workload, plan, orders, totalHulls) {
  const maxFleet = totalHulls === 64, opponentId = maxFleet ? "b-2" : "b-0";
  const lead = w.ships.find(s => s.id === plan.shipId), opponent = w.ships.find(s => s.id === opponentId);
  Object.assign(opponent, { x: lead.x + (maxFleet ? 90 : 225), y: lead.y, vx: lead.vx, vy: lead.vy });
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  S.applyCommands(w, "a", orders, options);
  await engine("system-battle.js").enter(w, S, [[lead.id, opponent.id]]);
  const warmThrough = w.time + 180;
  while (w.time < warmThrough) {
    const seconds = Math.max(60, Math.ceil(warmThrough - w.time));
    continueOrders(w, seconds);
    await S.advance(w, seconds);
    if (w.mode !== "tactical") throw new Error("Engagement fixture lost tactical contact in warm-up.");
  }
  const slots = plan.slots.map(slot => ({ slot, ship: w.ships.find(s => s.id === slot.childId) }));
  const onStation = () => slots.every(({ slot, ship }) => Math.hypot(ship.x - lead.x - slot.flight.offset.x,
    ship.y - lead.y - slot.flight.offset.y) <= slot.flight.positionTolerance &&
    Math.hypot(ship.vx - lead.vx, ship.vy - lead.vy) <= slot.flight.velocityTolerance);
  if (!onStation()) throw new Error("Pickets did not settle into station before measurement.");
  const groups = workload === "baseline" ? [{ shipIds: slots.map(s => s.ship.id), flight: { mode: "coast" } }] : [];
  return { slots, onStation, groups };
}
function hasEnemyTracks(w) {
  return S.threatPairs(w).length > 0;
}

async function stationSampling(interval) {
  const { Session } = require("node:inspector");
  const session = new Session();
  session.connect();
  const post = (name, args) => new Promise((resolve, reject) =>
    session.post(name, args, (error, value) => error ? reject(error) : resolve(value)));
  await post("HeapProfiler.startSampling", { samplingInterval: interval,
    includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
  return async () => {
    const { profile } = await post("HeapProfiler.stopSampling");
    session.disconnect();
    const stationNodes = new Map();
    function find(node, belowStation) {
      const { functionName, url } = node.callFrame;
      const inside = belowStation || url.endsWith("/system-battle.js") &&
        (functionName === "guidanceStation" || functionName === "guidanceFriendlyTarget");
      if (inside) stationNodes.set(node.id, functionName);
      for (const child of node.children) find(child, inside);
    }
    find(profile.head, false);
    const sites = {};
    let samples = 0, sampledBytes = 0;
    for (const sample of profile.samples) {
      const name = stationNodes.get(sample.nodeId);
      if (name === undefined) continue;
      samples++;
      sampledBytes += sample.size;
      sites[name] = (sites[name] ?? 0) + 1;
    }
    return { interval, samples, sampledBytes, sites, totalSamples: profile.samples.length };
  };
}

async function cpuSampling() {
  const { Session } = require("node:inspector");
  const session = new Session();
  session.connect();
  const post = (name, args) => new Promise((resolve, reject) =>
    session.post(name, args, (error, value) => error ? reject(error) : resolve(value)));
  await post("Profiler.enable");
  await post("Profiler.start");
  return async () => {
    const { profile } = await post("Profiler.stop");
    session.disconnect();
    fs.writeFileSync(path.join(config.directory, "window.cpuprofile"), JSON.stringify(profile));
  };
}

async function run() {
  const { totalHulls, workload, engagement, recall, links } = config.fixture, w = F.world(totalHulls, engagement, links);
  const linked = workload === "linked" || workload === "linked-fixed";
  while (w.time < 1800) {
    continueOrders(w, 600);
    await S.advance(w, 600);
  }
  const bundle = linked ? F.linkedBundle() : F.bundle({ cheap: !links && totalHulls > 28, engagement });
  if (workload === "linked-fixed") {
    const [baseline, boundary, payload] = bundle.roles[1].program.rows.filter(r => r.key !== "damage");
    boundary.writes = payload.writes = baseline.writes;
  }
  if (recall) bundle.nodes[0].recall.beforeLeadFlight = "recall";
  const lowered = lower(bundle);
  const draft = F.standing(w, "a"), plan = F.sortie(w, totalHulls, draft, lowered);
  const { patternInstall, ...manual } = Bind.expand(draft, plan, w);
  // The baseline starts already deployed in the *same* resulting configuration.
  // Local outward pointing is expressed as an ordinary static mission.
  for (const [i, slot] of plan.slots.entries()) {
    const group = manual.groups[draft.groups.length + i];
    delete group.captain;
    if (totalHulls !== 28 && !links) continue;
    group.systems = { ...group.systems, deceiver: { mode: "fixed", heading: Math.round(slot.outwardHeading * 1e6) / 1e6,
      effect: "conceal", concealBands: ["drive"], projectBands: [] } };
  }
  if (engagement) {
    const orders = workload === "pattern" || linked || recall ? Bind.expand(draft, plan, w) : manual;
    const { slots, onStation, groups } = await prepareEngagement(w, workload, plan, orders, totalHulls);
    const from = w.time;
    if (!hasEnemyTracks(w)) throw new Error("No delivered reachable enemy tracks at the start.");
    const sequences = () => slots.reduce((sum, { ship }) => sum + (ship.patternSlot?.link?.incoming.cue.seq || 0), 0);
    const before = linked ? sequences() : 0;
    if (linked && !slots.some(({ ship }) => ship.patternSlot.link.status === "cued"))
      throw new Error("No delivered command links at the start of the linked workload.");
    const finishSampling = config.stationAudit ? await stationSampling(config.allocationInterval) : null;
    const finishCPU = config.profile ? await cpuSampling() : null;
    const start = performance.now(), cpu = process.cpuUsage();
    if (recall) {
      continueOrders(w, 300);
      await S.advance(w, 300);
      if (w.time !== from + 300 || !onStation()) throw new Error("Recall fixture did not reach its staged boundary on station.");
      const a = F.standing(w, "a", 300), b = F.standing(w, "b", 300);
      if (workload === "pattern") a.patternRecalls = [{ instanceId: w.patterns.instances[0].id, action: "recall" }];
      else a.reconfigure = slots.map(({ ship }) => ({ kind: "dock", shipId: ship.id, targetId: plan.shipId }));
      S.applyCommands(w, "a", a, options); S.applyCommands(w, "b", b, options);
      do { await S.advance(w, from + 600 - w.time); } while (w.time <= from + 540 && w.mode === "tactical");
      S.observe(w, "a"); S.observe(w, "b");
      const wallMs = performance.now() - start, { user, system } = process.cpuUsage(cpu);
      const merges = w.events.filter(e => e.type === "groups-merged" && e.targetId === plan.shipId && e.time > from);
      if (Math.abs(w.time - from - 600) > 1e-8 || w.mode !== "tactical" || merges.length !== 4 ||
          workload === "pattern" && w.ships.find(s => s.id === plan.shipId).patternDeparture?.status !== "released")
        throw new Error(`Unexpected recall: ${w.time - from}s, ${w.mode}, ${merges.length} merges, ${JSON.stringify(w.lastAdvance?.causes)}`);
      return publish({ from, to: w.time, duration: w.time - from,
        metrics: { wallMs, cpuMs: (user + system) / 1e3, lastMergeSeconds: merges.at(-1).time - from - 300 }, finalMode: w.mode });
    }
    continueOrders(w, 600, groups);
    await S.advance(w, 600);
    const stationAudit = finishSampling ? { ...await finishSampling(), expectedTicks: slots.length * 600 / .05 } : undefined;
    S.observe(w, "a"); S.observe(w, "b");
    const wallMs = performance.now() - start, { user, system } = process.cpuUsage(cpu);
    if (finishCPU) await finishCPU();
    if (Math.abs(w.time - from - 600) > 1e-8 || w.mode !== "tactical" || !hasEnemyTracks(w) ||
        !onStation() || w.ships.filter(s => s.alive).length !== totalHulls ||
        workload === "pattern" && !slots.every(({ ship }) => ship.captain.doctrineState.checkedAt > from) ||
        linked && sequences() <= before)
      throw new Error(`Unexpected engagement: ${w.time - from}s, ${w.mode}, onStation=${onStation()}, ` +
        `contact=${hasEnemyTracks(w)}, ${JSON.stringify(w.lastAdvance?.causes)}`);
    return publish({ from, to: w.time, duration: w.time - from,
      ...(stationAudit ? { stationAudit } : { metrics: { wallMs, cpuMs: (user + system) / 1e3 } }), finalMode: w.mode });
  }
  if (workload === "baseline") S.applyCommands(w, "a", manual, options);
  const split = S.Topology.split;
  let splitMs = 0, splitCount = 0, projectionSplitMs = 0;
  S.Topology.split = function (...args) {
    const t = performance.now(), result = split(...args);
    const elapsed = performance.now() - t;
    if (args[0] === w) { splitMs += elapsed; splitCount++; } else projectionSplitMs += elapsed;
    return result;
  };
  const from = w.time, start = performance.now(), cpu = process.cpuUsage();
  const b = F.standing(w, "b");
  let bindMs = null;
  let a = manual;
  if (workload === "baseline") a = F.standing(w, "a");
  if (workload === "pattern") {
    const begin = performance.now();
    a = Bind.expand(draft, F.sortie(w, totalHulls, draft, lowered), w);
    bindMs = performance.now() - begin;
  }
  S.applyCommands(w, "a", a, options);
  S.applyCommands(w, "b", b, options);
  const sealedMs = performance.now() - start;
  await S.advance(w, 600);
  S.observe(w, "a"); S.observe(w, "b");
  const wallMs = performance.now() - start, { user, system } = process.cpuUsage(cpu);
  if (w.time !== from + 600 || w.ships.filter(s => s.alive).length !== totalHulls)
    throw new Error(`Unexpected workload outcome: ${w.time - from}s, ${w.ships.length} hulls`);
  publish({ from, to: w.time, duration: w.time - from, metrics: { wallMs, cpuMs: (user + system) / 1e3,
    sealedMs, splitMs, projectionSplitMs, bindMs, splitCount }, finalMode: w.mode });
}
function publish(row) {
  const result = { status: "complete", windows: [row] };
  fs.writeFileSync(config.resultFile, JSON.stringify(result));
  process.send?.({ type: "window", row });
  process.send?.({ type: "done", result });
}
run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

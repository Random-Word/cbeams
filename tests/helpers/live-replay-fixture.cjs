"use strict";
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { ASSETS, digest } = require("../../game-server.cjs");
const { hash } = require("../../system-service.cjs");
const { createLiveReplay } = require("../../replay-live.cjs");
const { ordinaryKey } = require("../../replay-cache.cjs");
async function fixture({ directory, capture = true, tactical = false, config = true, fleet = "courier-pair", combat = false,
  cadence = "fixed-planning" } = {}) {
  const files = Object.fromEntries(await Promise.all(ASSETS.map(async name =>
    [name, await fs.readFile(path.join(__dirname, "../..", name), "utf8")])));
  const buildId = digest(files), build = path.join(directory, "builds", buildId);
  await fs.mkdir(build, { recursive: true, mode: 0o700 });
  for (const [name, source] of Object.entries(files)) await fs.writeFile(path.join(build, name), source);
  await fs.writeFile(path.join(build, "manifest.json"), JSON.stringify({ id: buildId, files: ASSETS }));
  const live = createLiveReplay({ logDir: directory, config: capture ? config : false });
  const game = live.load(build), objectiveOptions = { relicCount: 1, victoryTarget: 1,
    ...(tactical ? {} : { decisionCadence: cadence }) };
  let world = game.create(1573, 12, objectiveOptions);
  for (const side of ["a", "b"]) {
    const plan = game.initialPlan(side, world.entryBearings[side], world.arrival);
    const hardware = [
      { drive: 5, sensor: 1, capture: 1, shield: 1, ...(combat ? { laser: 1 } : {}) },
      { drive: 3, sensor: 1, laser: 1 },
      { drive: 3, sensor: 1, deceiver: 1 },
    ];
    plan.ships = plan.ships.slice(0, fleet === "six-hull" ? 3 : 1)
      .map((ship, index) => ({ ...ship, modules: hardware[index] }));
    game.deploy(world, side, plan);
  }
  if (tactical) {
    for (const [i, ship] of world.ships.entries()) {
      Object.assign(ship, { x: 4000000 + i * (combat ? 50 : 300), y: 0, vx: 0, vy: 0 });
      ship.flight = { mode: "coast" };
      // Deployed sensors stay on: tactical encounters persist only on delivered ranged estimates (31c30a1).
      ship.systems.laser.enabled = combat;
      for (const module of ship.inventory) if (module.type === "laser" && module.mission) module.mission.enabled = combat;
      if (combat) {
        const schedule = { period: 60, duty: 4 / 60, phase: 56 };
        ship.systems.laser.schedule = { ...schedule };
        for (const module of ship.inventory) if (module.type === "laser" && module.mission)
          module.mission.schedule = { ...schedule };
        ship.systems.shield.enabled = false;
        for (const module of ship.inventory) if (module.type === "shield" && module.mission)
          module.mission.enabled = false;
        ship.systems.sensor.schedule = { period: 2, duty: 1, phase: 0 };
      }
    }
    game.remember(world);
    await require(path.join(build, "system-battle.js")).enter(world, game, [world.ships.map(s => s.id)]);
    if (combat) {
      // Explicit emission fixture, not default tracking-quality calibration.
      // A fresh canonical world starts a runner with these archived settings.
      world = game.clone(world);
      Object.assign(world.engagement.config, { hitThreshold: 0 });
    }
    if (!combat) await game.advance(world, 60);
    world.decisionCadence = cadence;
    if (!combat) world.engagement.runnerCheckpoint = await game.exportRuntime(world);
  }
  const initialState = game.clone(world), initialPending = { a: null, b: null };
  const saved = { id: crypto.randomUUID(), kind: "system-match", schemaVersion: 5, buildId, seed: 1573,
    createdAt: new Date().toISOString(), initialState, initialPending, history: [], captainDecisions: [],
    continuation: { stateHash: hash(initialState), pendingHash: hash(initialPending), time: world.time } };
  const entry = { game, saved, world };
  live.attach(entry);
  const filename = path.join(directory, "matches", saved.id + ".json");
  await fs.mkdir(path.dirname(filename), { recursive: true });
  async function accept() {
    Object.assign(saved, { turn: world.turn, mode: world.mode, phase: world.phase, stateHash: hash(world) });
    const bytes = JSON.stringify(saved);
    await fs.writeFile(filename, bytes);
    const headHash = crypto.createHash("sha256").update(bytes).digest("hex");
    live.accept(entry, headHash);
    return ordinaryKey(headHash, buildId, saved.stateHash);
  }
  async function turn(index = 0, seconds = 600) {
    const started = performance.now();
    for (const side of ["a", "b"]) {
      const ships = world.ships.filter(s => s.side === side && s.alive);
      const command = { duration: seconds, groups: index === 1 ? [{
        shipIds: ships.map(s => s.id),
        flight: { mode: "sequence", legs: [{ mode: "burn", heading: 0, power: .01, duration: 10 }, { mode: "coast" }] },
      }] : [], continue: index === 1 ? [] : ships.map(s => s.id) };
      saved.history.push({ phase: "orders", side, turn: world.turn, command: game.clone(command) });
      entry.game.applyCommands(world, side, command);
    }
    await entry.game.advance(world, seconds, { record: async records => saved.captainDecisions.push(...records) });
    const elapsedMs = performance.now() - started;
    return { elapsedMs, key: await accept(), stateHash: saved.stateHash, time: world.time, turn: world.turn };
  }
  async function finish() {
    const fromPhase = world.phase, turn = world.turn;
    if (fromPhase !== "complete") {
      entry.game.concede(world, "b", { phase: fromPhase, turn });
      saved.history.push({ phase: "concession", fromPhase, turn, side: "b" });
    }
    const key = await accept();
    await live.idle();
    return { key };
  }
  await accept();
  return { directory, live, game, entry, saved, world, accept, turn, finish, filename };
}
module.exports = { fixture };
if (require.main === module && process.send) process.once("message", async ({ directory }) => {
  try {
    const f = await fixture({ directory });
    const { key } = await f.turn();
    await f.live.idle();
    for (let n = 0; n < 7; n++) await f.entry.game.advance(f.world, 600);
    await f.live.idle();
    // Deliberately skip host/capture close: emulate a crashed process with
    // durable accepted data and an unaccepted candidate suffix.
    process.send({ id: f.saved.id, key }, () => process.exit(0));
  } catch (error) { console.error(error); process.exit(1); }
});

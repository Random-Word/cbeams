"use strict";
const C = require("../../combat-model.js"), G = require("../../game-model.js"), Codec = require("../../combat-checkpoint.js");
const Physical = require("../../module-physics.js");
async function main() {
  const fleet = id => ({ id, name: id, budgetPoints: 40, reportLink: "em",
    units: Array.from({ length: 5 }, (_, i) => ({ id: `${id}-${i}`, modules: { drive: 8 }, doctrine: "coast",
      offset: { x: i * 10, y: 0 }, approachAngle: 0, objective: true })) });
  const config = C.createFairScenario(fleet("a"), fleet("b"), { duration: 30, attackBudgetPoints: 40 });
  Object.assign(config, { mu: 0, centralRadius: 0, dt: .05, sampleInterval: .5, laserPower: 0, moduleGroups: true });
  config.bodies.forEach((b, i) => {
    Object.assign(b, { x: 4000000 + i * 300, y: 0, vx: 1, vy: 0,
      controller: { type: "coast", cadence: .05, parameters: {} }, orders: G.defaultOrders() });
    for (const m of b.modules) m.id = `${b.id}:${m.id}`;
    Physical.allocate(b.modules, b.hullMass, b.signature, b.radius);
  });
  const runner = C.createInteractiveRun(config, { frameHistory: false, publishDiagnostics: false });
  await runner.start(); global.gc();
  const before = process.memoryUsage().heapUsed;
  await runner.advance({}, 20); global.gc();
  const heapGrowth = process.memoryUsage().heapUsed - before;
  const state = Codec.unpack(runner.checkpoint().state, v => ({ checkpoint: () => v }));
  let samples = 0, moduleSpans = 0;
  const trajectories = new Set();
  for (const history of state.moduleHistories.values()) {
    moduleSpans += history.length;
    if (history.length !== 1) throw new Error(`Unchanged drive wrote ${history.length} module spans.`);
    const trajectory = history.entries()[0].trajectory;
    if (trajectory !== state.histories.get(history.entries()[0].state.groupId))
      throw new Error("Module emission and hull consumers duplicated their trajectory.");
    trajectories.add(trajectory); samples += trajectory.length;
    for (let i = 0; i <= 400; i++) {
      const time = i * .05, row = history.sampleAt(time);
      if (!row || row.time !== time || row.driveLevel !== undefined || !row.alive ||
          Math.abs(row.x - trajectory.at(0).x - time) > 1e-6)
        throw new Error("Shared history lost a real coasting epoch or module emission.");
    }
  }
  function seededRun() {
    const module = config.bodies[0].modules[0];
    const rows = Array.from({ length: 720 }, (_, i) => ({
      time: (i - 720) * .05, x: config.bodies[0].x + (i - 720) * .05, y: 0, vx: 1, vy: 0,
      layer: 0, segment: 0, alive: true, signature: .05, groupId: config.bodies[0].id, team: config.bodies[0].team,
    }));
    return {
      run: C.createInteractiveRun({ ...config, moduleHistories: { [module.id]: rows } },
        { frameHistory: false, publishDiagnostics: false }),
      input: new WeakRef(rows),
    };
  }
  const seeded = seededRun();
  await seeded.run.start();
  function restoredRun() {
    const checkpoint = seeded.run.checkpoint();
    return {
      run: C.createInteractiveRun(config, { frameHistory: false, publishDiagnostics: false, restoreCheckpoint: checkpoint }),
      input: new WeakRef(checkpoint.state.nodes),
    };
  }
  const restored = restoredRun();
  await restored.run.start();
  for (let i = 0; i < 4; i++) { await new Promise(setImmediate); global.gc(); }
  const seedReleased = seeded.input.deref() === undefined, checkpointReleased = restored.input.deref() === undefined;
  const historyId = config.bodies[0].modules[0].id;
  for (const run of [seeded.run, restored.run]) {
    const row = run.readSensingSources().get(historyId).sampleAt(-.5);
    if (row?.x !== config.bodies[0].x - .5 || !row.alive)
      throw new Error("Releasing bootstrap inputs lost earlier physical evidence.");
    run.close();
  }
  runner.close();
  console.log(JSON.stringify({ heapGrowth, samples, moduleSpans, seedReleased, checkpointReleased, trajectories: trajectories.size,
    trajectorySamples: [...trajectories].reduce((n, trajectory) => n + trajectory.length, 0) }));
}
main().catch(error => { console.error(error); process.exitCode = 1; });

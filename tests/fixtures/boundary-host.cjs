"use strict";
const fs = require("node:fs/promises"), path = require("node:path");
const { createSystemService } = require("../../system-service.cjs");
const { atomicJSON } = require("../../durable-store.cjs");
const directory = path.resolve(process.argv[2]);
let service, armed = false, lastSave;
async function main() {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  let credential;
  try { credential = JSON.parse(await fs.readFile(path.join(directory, "players.json"), "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  const adapterMode = process.env.OFFICER_ADAPTER;
  let adapter;
  if (adapterMode) {
    adapter = require("../../officer-policy.cjs").officers({ decision: { id: "adapter-fixture", version: "1",
      prepare() { throw new Error("An absent watch must not use a provider."); },
      choose() { throw new Error("An absent watch must not use a provider."); } } });
    if (adapterMode === "wrapped") {
      const { decide } = adapter;
      adapter = { ...adapter, async decide(packet, context) {
        await fs.appendFile(path.join(directory, "wrapper-calls.jsonl"), JSON.stringify(packet.own.id) + "\n", { mode: 0o600 });
        return decide(packet, context);
      } };
    }
  }
  const model = process.env.BUILTIN_TEST || adapterMode ? require("../../system-model.js") : undefined;
  if (model) {
    const review = model.Captains.review;
    let injected = false, reportedRoute = false;
    model.Captains.review = async (world, ...args) => {
      const inject = process.env.BUILTIN_TEST && !injected && world.turn === 0 && world.time >= Number(process.env.BEAM_AT || 10);
      if (inject) {
        injected = true;
        model.record(world, "combat-light-received", { side: "a", shipId: "a-1", time: world.time,
          incidenceBearing: .4, incidenceBearingSigma: .01, energy: 1 });
      }
      const changes = await review(world, ...args);
      if (adapterMode && !reportedRoute) {
        const entry = world.captainLog?.find(item => item.routing?.reason === "watch-absent");
        if (entry) {
          reportedRoute = true;
          process.send?.({ type: "watch-absent-reviewed", local: entry.requestHash === undefined });
        }
      }
      if (inject && process.env.CRASH_AT === "builtin-applied" &&
          world.captainLog?.some(entry => entry.decision.actionId === "hold-site-fire"))
        process.kill(process.pid, "SIGKILL");
      return changes;
    };
  }
  service = createSystemService({ logDir: directory, atomicJSON,
    model,
    liveReplay: process.env.LIVE_REPLAY !== "0",
    captainStrategy: adapter || (process.env.PROVIDER_TEST ? { id: "resume-fixture", version: "1",
      coreReflexes: process.env.CORE_REFLEXES === "1",
      async decide(packet) {
        if (process.env.CHECK_PROVIDER_SCHEMA) {
          const saved = JSON.parse(await fs.readFile(credential.logPath, "utf8"));
          process.send?.({ type: "provider-schema", schema: saved.schemaVersion, pending: saved.resolutionPending });
        }
        await fs.appendFile(path.join(directory, "provider-calls.jsonl"),
          JSON.stringify({ turn: packet.turn, time: packet.time, ship: packet.own.id }) + "\n", { mode: 0o600 });
        return { kind: "continue", confidence: .7 };
      } } : undefined),
    async saveFault(point, detail) {
      process.send?.({ type: "fault", point, ...detail });
      if (armed && process.env.CRASH_AT === point && process.env.OBSERVE_BEFORE_CRASH) {
        // The background save is suspended here; players can already observe.
        let view;
        for (const until = Date.now() + 20000; Date.now() < until;) {
          view = await service.request(credential.matchId, credential.players.a.token, "");
          if (!view.resolving) break;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        await new Promise(resolve => process.send({ type: "observed-before-crash", time: view.time, turn: view.turn,
          saved: view.saved, boundaryRevision: view.boundaryRevision, save: service.saveStatus(credential.matchId) }, resolve));
      }
      if ((armed || process.env.CHECK_PROVIDER_SCHEMA && point === "provider-recorded") &&
          process.env.CRASH_AT === point) process.kill(process.pid, "SIGKILL");
    },
    onStorageWrite(metrics) {
      lastSave = metrics;
      process.send?.({ type: "save", ...metrics });
    } });
  if (!credential) {
    credential = await service.create({ seed: 1573, relicSeed: 73, rulesVersion: 19,
      budget: Number(process.env.BUDGET || 25),
      ...(process.env.SKIRMISH ? { scenario: "skirmish-v2" } : {}),
      controllers: { a: "external", b: "external" } });
    await atomicJSON(path.join(directory, "players.json"), credential);
  }
  const call = (side, action = "", body) => service.request(credential.matchId, credential.players[side].token, action, body);
  for (const side of ["a", "b"]) {
    const view = await call(side);
    if (view.phase === "deployment" && !view.submitted) await call(side, "deploy", { plan: view.plan });
  }
  process.send?.({ type: "ready", matchId: credential.matchId });
  const ready = await call("a");
  console.log(JSON.stringify({ type: "ready", matchId: credential.matchId,
    turn: ready.turn, time: ready.time, resolving: !!ready.resolving, boundaryRevision: ready.boundaryRevision }));
  if (process.env.HOLD_READY) await new Promise(resolve => process.once("message", resolve));
  armed = true;
  let lastTurn = -1;
  const start = performance.now(), limit = Number(process.env.UNTIL || 360);
  for (;;) {
    let view = await call("a");
    if (view.resolving) { await new Promise(resolve => setTimeout(resolve, 25)); continue; }
    if (view.transitionFailure) throw Object.assign(new Error(view.transitionFailure.message), view.transitionFailure);
    if (view.turn !== lastTurn) {
      const saved = JSON.parse(await fs.readFile(credential.logPath, "utf8"));
      const result = { type: "boundary", turn: view.turn, time: view.time, mode: view.mode,
        hulls: view.own.length, elapsedMs: performance.now() - start, rss: process.memoryUsage().rss,
        maxRss: process.resourceUsage().maxRSS * 1024, save: lastSave || saved.boundary.latest };
      process.send?.(result); console.log(JSON.stringify(result));
      lastTurn = view.turn;
    }
    if (view.phase === "complete" || view.time >= limit) break;
    for (const side of ["a", "b"]) {
      view = await call(side);
      if (view.submitted) continue;
      const body = { turn: view.turn, command: { duration: 60,
        continue: view.own.filter(s => s.alive && s.inventory.some(m => m.hp > 0)).map(s => s.id), groups: [] } };
      if (process.env.BUILTIN_TEST && side === "a" && view.turn === 0) {
        const ship = view.own.find(s => s.id === "a-1");
        const captain = require("../../captain-orders.js").compile({ preset: "hold-site" }, ship);
        captain.watch = { verbs: [], points: [], decisionSeconds: 30, escalations: [] };
        body.command.continue = body.command.continue.filter(id => id !== ship.id);
        body.command.groups.push({ shipIds: [ship.id], captain });
      }
      process.send?.({ type: "before-command", side, turn: view.turn });
      if (process.env.CRASH_AT === `before-command-${side}`) process.kill(process.pid, "SIGKILL");
      await call(side, "orders", body);
      process.send?.({ type: "after-command", side, turn: view.turn });
      if (process.env.CRASH_AT === `after-command-${side}`) process.kill(process.pid, "SIGKILL");
    }
  }
  await service.close();
  process.send?.({ type: "done" });
}
main().catch(async error => {
  console.error(JSON.stringify({ type: "failure", code: error.code, cause: error.cause, message: error.message }));
  try { await service?.close(); } catch {}
  process.exitCode = 1;
});

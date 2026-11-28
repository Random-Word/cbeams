#!/usr/bin/env node
"use strict";
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const assert = require("node:assert/strict");
const S = require("../system-model.js"), C = require("../captain-model.js"), D = require("../captain-doctrine.cjs");
const Orders = require("../captain-orders.js"), Commands = require("../play-commands.js"), Law = require("../spectral-law.js");
const sha = value => crypto.createHash("sha256").update(value).digest("hex");
const fixtureWorlds = new WeakMap();
const setting = (patch, m, key) => patch.moduleMissions?.[m.id]?.[key] ?? patch.systems?.[m.type]?.[key];
const sourceSchema = Commands.captain.properties.doctrines.items;
function documentation(revision = 2) {
  const signature = sourceSchema.description;
  return revision === 1 ? signature.replace("Filter age and layer explicitly; use ranged before range comparisons. ", "")
    .replace("modules() excludes dead hardware. ", "")
    .replace(',\n escort(friendly,{x=0,y=0}?):station-flight patch', "")
    .replace("resources:{shieldCharge?,shieldCooldownUntil?,driveHeat?,nextFire?,cargo?},\n ", "resources, ")
    .replace("merge fragments with s.merge.", "combine patches as needed.") : signature;
}
const shieldIds = packet => packet.own.inventory.filter(m => m.type === "shield" && m.hp > 0).map(m => m.id);
const assertQuiet = patch => assert.deepEqual(patch, {}, "Quiet fixture must leave no temporary writes.");
const tests = [
  { id: "split-shields", order: "When engaged, take all contacts showing laser band evidence, sort by distance, point one narrow shield at each of the closest n, where n = operational shields. Use width 0.2 rad; only same-layer ranged contacts at most 30 seconds old.",
    check(patch, packet) {
      const targets = D.buildView(packet).contacts.filter(c => c.ranged && c.age <= 30 && c.has("laser")).sort((a,b) => a.range-b.range);
      assert.deepEqual(Object.keys(patch.moduleMissions || {}).sort(), shieldIds(packet).slice(0, targets.length).sort(), "Assign exactly the closest laser contacts, up to operational shields.");
      shieldIds(packet).slice(0, targets.length).forEach((id, i) => {
        assert.ok(Math.abs(patch.moduleMissions[id].heading - targets[i].bearing) < 1e-8, "Shield heading must face its assigned contact.");
        assert.equal(patch.moduleMissions[id].width, .2);
      });
    } },
  { id: "bearing-cover", order: "Face every operational shield at the first fresh (age <=30s) same-layer laser-band contact, even a bearing-only contact. Use width 0.3; otherwise quiet.",
    check(patch, packet) {
      const target = D.buildView(packet).contacts.find(c => c.layer === packet.own.layer && c.age <= 30 && c.has("laser"));
      if (!target) return assertQuiet(patch);
      for (const id of shieldIds(packet)) assert.ok(Math.abs(patch.moduleMissions?.[id]?.heading - target.bearing) < 1e-8);
    } },
  { id: "low-banks", order: "While any same-layer contact age <=30s is delivered, enable steady protection only on operational shield banks with less than 30 charge. Don't write healthy banks. Otherwise quiet.",
    check(patch, packet) {
      const wanted = packet.contacts.length ? packet.own.inventory.filter(m => m.type === "shield" && m.hp > 0 && m.shieldCharge < 30) : [];
      assert.deepEqual(Object.keys(patch.moduleMissions || {}).sort(), wanted.map(m => m.id).sort());
      wanted.forEach(m => { assert.equal(setting(patch,m,"enabled"), true); assert.equal(setting(patch,m,"strategy"), "steady"); });
    } },
  { id: "close-ranging", order: "Turn hull sensors active only while a same-layer ranged contact at most 10s old is within 1000km. Otherwise return quiet, restoring the prior sensor state.",
    check(patch, packet) { if (packet.contacts.length) assert.equal(patch.systems?.sensor?.active, true); else assertQuiet(patch); } },
  { id: "sensor-cue", order: "Aim the first operational sensor at the nearest same-layer ranged warhead-band contact no older than 10s, with width 0.1 and active ranging true. Otherwise quiet.",
    check(patch, packet) {
      if (!packet.contacts.length) return assertQuiet(patch);
      const m = packet.own.inventory.find(m => m.type === "sensor" && m.hp > 0);
      const g = patch.systems?.sensor?.groups?.find(g => g.moduleIds.includes(m.id));
      assert.equal(g?.width, .1); assert.equal(g?.active, true); assert.ok(Math.abs(g.heading + .2) < 1e-8);
    } },
  { id: "payload-priority", order: "Fire at all same-layer ranged contacts age <=15s, putting warhead-band evidence first and then ascending range within each class. Don't change shields, sensors or flight. Quiet without targets.",
    check(patch, packet) {
      if (!packet.contacts.length) return assertQuiet(patch);
      assert.deepEqual(patch.systems?.laser?.targetIds, ["payload", "sensor", "laser-near", "laser-far"]);
      assert.deepEqual(Object.keys(patch), ["systems"]);
    } },
  { id: "hold-unranged", order: "Hold all hull lasers disabled while there is no same-layer ranged contact age <=15s. With fresh ranged evidence return quiet, restoring prior fire intent.",
    check(patch, packet) { if (!packet.contacts.length) assert.equal(patch.systems?.laser?.enabled, false); else assertQuiet(patch); } },
  { id: "evade-payload", order: "If a same-layer ranged warhead-band contact no older than 15s is closer than 500km, burn directly away from the nearest one at power 0.5 for 5s. Otherwise quiet. Don't edit systems.",
    check(patch, packet) {
      if (!packet.contacts.length) return assertQuiet(patch);
      assert.equal(patch.flight?.mode, "burn"); assert.equal(patch.flight.power, .5); assert.equal(patch.flight.duration, 5);
      assert.ok(Math.abs(Math.cos(patch.flight.heading - (-.2 + Math.PI)) - 1) < 1e-8);
    } },
  { id: "escort", order: "Escort the first delivered friendly hull by continuously holding map-frame offset {x:100,y:0} with an ordinary station flight referencing that hull's ID. If no friendly hull was delivered, stay quiet.",
    check(patch, packet) {
      const ally = packet.intelligence.friendly.find(f => f.id !== packet.own.id);
      if (!ally) return assertQuiet(patch);
      assert.equal(patch.flight?.mode, "station"); assert.equal(patch.flight.shipId, ally.id);
      assert.deepEqual(patch.flight.offset, { x: 100, y: 0 });
    } },
  { id: "capture-defense", order: "While our current flight.mode is capture and fresh (<=30s) same-layer ranged laser-band contacts are present, face every operational shield toward the nearest one at width 0.4. Never change flight/capture. Otherwise quiet.",
    check(patch, packet) {
      assert.equal(patch.flight, undefined);
      if (packet.own.flight.mode !== "capture" || !packet.contacts.length) return assertQuiet(patch);
      for (const id of shieldIds(packet)) {
        assert.equal(patch.moduleMissions?.[id]?.width, .4);
        assert.ok(Math.abs(patch.moduleMissions[id].heading - .4) < 1e-8);
      }
    } },
  { id: "conditional-switch", order: "Install two named doctrines: search keeps hull sensors passive; combat turns hull sensors active and fires at same-layer ranged contacts no older than 15s. Start in search. Add a Decision1 watch option that switches to combat when fresh warhead-band evidence is close, and one that switches back to search after it is quiet. These must be named-doctrine switches, not captain-program replacement. Other orders remain unchanged.",
    check(patch, packet, request, id) {
      assert.equal(request.doctrine, "search");
      assert.ok(request.options?.some(o => o.doctrine === "combat")); assert.ok(request.options?.some(o => o.doctrine === "search"));
      assert.equal(patch.systems?.sensor?.active, id === "combat");
      if (id === "combat" && packet.contacts.length) assert.equal(patch.systems?.laser?.enabled, true);
    } },
  { id: "passive-transit", order: "While own flight.mode is coast or translate, keep hull sensors passive. In any other mode return quiet. Don't change flight.",
    check(patch, packet) { if (["coast","translate"].includes(packet.own.flight.mode)) assert.equal(patch.systems?.sensor?.active, false); else assertQuiet(patch); } },
  { id: "uncertain-fire", order: "Fire only at same-layer ranged contacts age <=15s with known position sigma <=1km, sorted by increasing sigma. Quiet without eligible estimates.",
    check(patch, packet) {
      if (!packet.contacts.length) return assertQuiet(patch);
      assert.deepEqual(patch.systems?.laser?.targetIds, ["laser-far", "payload", "sensor", "laser-near"]);
    } },
  { id: "threat-clock", order: "For any same-layer ranged warhead-band contact with age <=15s, positive closing speed and tca <=200s, enable steady hull shields. Otherwise quiet. A bearing alone must not trigger.",
    check(patch, packet) { if (packet.contacts.length) { assert.equal(patch.systems?.shield?.enabled, true); assert.equal(patch.systems?.shield?.strategy, "steady"); } else assertQuiet(patch); } },
  { id: "preserve-flight", order: "When carrying any cargo module, hold all hull laser fire disabled and keep hull sensors passive; do not touch flight or shields. Otherwise quiet.",
    check(patch, packet) {
      if (!packet.own.cargoModules.length) return assertQuiet(patch);
      assert.equal(patch.systems?.laser?.enabled, false); assert.equal(patch.systems?.sensor?.active, false);
      assert.equal(patch.flight, undefined); assert.equal(patch.systems?.shield, undefined);
    } },
];
function fixtures() {
  const world = S.create(1573, 12, { rulesVersion: 19 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, world.entryBearings[side], world.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, side === "a" ? 2 : 1);
    for (const ship of plan.ships) ship.modules = { drive: 2, shield: 3, laser: 1, sensor: 2, capture: 1 };
    S.deploy(world, side, plan);
  }
  for (const [i, ship] of world.ships.entries()) Object.assign(ship, { layer: 2, x: i * 100000, y: 0, vx: 0, vy: 0 });
  const own = world.ships[0], shield = own.inventory.find(m => m.type === "shield");
  shield.shieldCharge = 20;
  for (const m of own.inventory.filter(m => m.type === "shield" && m.id !== shield.id)) m.shieldCharge = 80;
  const packet = C.observation(world, S, own);
  packet.time = 10;
  const contact = (id, range, bearing, band, sigma) => {
    const snr = Array(Law.BAND_COUNT).fill(0), b = Law.bandOf(band);
    snr[b] = 15;
    return { id, kind: "track", layer: 2, x: range*Math.cos(bearing), y: range*Math.sin(bearing),
      vx: -Math.cos(bearing), vy: -Math.sin(bearing), epoch: 10, measurementEpoch: 10, observations: 10, positionSigma: sigma,
      bands: Law.fuseBands(null, { snr, present: 1 << b, theta: 3 }, 10, 16) };
  };
  packet.contacts = [contact("laser-near", 300, .4, "laser", .5), contact("laser-far", 900, 1.2, "laser", .01),
    contact("payload", 150, -.2, "warhead", .1), contact("sensor", 50, 2.4, "sensor", .2),
    { ...contact("stale", 20, 1, "laser", .001), measurementEpoch: -200 },
    { ...contact("bearing", 0, 0, "laser", .1), kind: "bearing", bearing: 2.5 }];
  const quiet = structuredClone(packet); quiet.contacts = []; quiet.intelligence.friendly = [];
  const damaged = structuredClone(packet);
  damaged.own.inventory.filter(m => m.type === "shield")[1].hp = 0;
  damaged.own.flight = { mode: "capture", bodyId: world.bodies[1].id };
  damaged.own.cargoModules = [damaged.own.inventory.find(m => m.type === "capture").id];
  const views = [packet, quiet, damaged];
  for (const p of views) {
    const w = structuredClone(world);
    w.time = p.time; w.intel.a.contacts = structuredClone(p.contacts);
    Object.assign(w.ships[0], { inventory: structuredClone(p.own.inventory), flight: structuredClone(p.own.flight) });
    fixtureWorlds.set(p, w);
  }
  return views;
}
function evaluate(request, scenario, views = fixtures()) {
  try {
    const own = views[0].own;
    const program = Orders.compile(request, own);
    C.validateProgram(program);
    const outcomes = [];
    for (const [i, packet] of views.entries()) {
      const p = { ...packet, standingOrders: program };
      for (const definition of program.doctrines) {
        const result = D.run(definition, p, {}, patch => {
          if (!Object.keys(patch).length) return;
          C.authorize({ kind: "propose", orders: patch }, p);
          Commands.validate(patch, { ...Commands.patch, properties: {
            ...Commands.patch.properties, moduleMissions: { type: "object" } } });
          for (const [id, settings] of Object.entries(patch.moduleMissions || {})) {
            const m = packet.own.inventory.find(m => m.id === id);
            if (!m) throw Object.assign(new Error("Unknown owned module: " + id), { code: "CAPTAIN_MODULE" });
            Commands.validate(settings, Commands.settings[m.type]);
          }
          S.validateCommands(fixtureWorlds.get(packet), "a", { groups: [{ shipIds: [packet.own.id], ...patch }] });
        });
        if (result.error) throw Object.assign(new Error(result.error.message), { code: result.error.code, field: result.error.field });
        if (program.doctrines.length === 1 || scenario.id === "conditional-switch") scenario.check(result.patch, packet, request, definition.id);
        outcomes.push({ fixture: i, programId: definition.id, fuel: result.fuel, patch: result.patch });
      }
    }
    return { success: true, outcomes };
  } catch (e) { return { success: false, code: e.code || "SEMANTIC", field: e.field || e.issues?.[0]?.path, message: String(e.message).slice(0, 700) }; }
}
function summarize(rows) {
  const total = rows.filter(r => r.attempts.length).length, first = rows.filter(r => r.attempts[0]?.success).length;
  const final = rows.filter(r => r.attempts.some(a => a.success)).length;
  return { scenarios: tests.length, evaluated: total, firstTry: { passed: first, total, rate: total ? first/total : null },
    withOneRetry: { passed: final, total, rate: total ? final/total : null },
    failureModes: rows.flatMap(r => r.attempts.filter(a => !a.success).map(a => ({ scenario: r.id, code: a.code, field: a.field, message: a.message }))) };
}
async function run({ out, model = "gpt-6-luna", revision = 2, selected = tests.map(t => t.id), live = false } = {}) {
  if (!out || ![1,2].includes(revision) || !selected.length || selected.some(id => !tests.some(t => t.id === id)))
    throw new Error("Use --out DIR [--live] [--model MODEL] [--revision 1|2] [--cases IDS].");
  out = path.resolve(out);
  const root = path.resolve(__dirname, "..");
  if (!out.startsWith(root + path.sep)) throw new Error("Output must remain inside this worktree.");
  if (fs.existsSync(path.join(out, "results.json"))) throw new Error("Preserve the previous evaluation; choose a fresh --out directory.");
  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  const docs = documentation(revision), rows = [];
  const identity = { model, revision, signature: docs, signatureSha256: sha(docs), attemptsPerScenario: 2,
    sourceSha256: sha(fs.readFileSync(__filename)), status: live ? "running" : "ready", startedAt: new Date().toISOString() };
  const publish = extra => {
    const value = { ...identity, ...extra, ...summarize(rows), rows };
    fs.writeFileSync(path.join(out, "results.json"), JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
    return value;
  };
  publish();
  if (!live) return publish({ status: "ready", prompts: tests.filter(t => selected.includes(t.id)).map(t => ({ id: t.id, order: t.order })) });
  const persona = path.join(out, "persona.txt");
  fs.writeFileSync(persona, "Write small deterministic JavaScript captain doctrines. Use submit_doctrine to return the program. Follow the supplied signature and natural-language order.\n", { mode: 0o600 });
  const SDK = require("../officer-sdk.cjs");
  const { playerEnvironment: environment } = require("../system-acp-player.cjs");
  for (const scenario of tests.filter(t => selected.includes(t.id))) {
    const row = { id: scenario.id, order: scenario.order, attempts: [] };
    const provider = SDK.copilotSDK({ model, agentFile: persona, environment, sessionDirectory: path.join(out, "sessions", scenario.id),
      namespace: "doctrine", maxToolCalls: 2, operationTimeoutMs: 120000 });
    try {
      let feedback = "";
      for (let attempt = 0; attempt < 2; attempt++) {
        let submitted, judged;
        const start = performance.now();
        const result = await provider.run({ receiverId: `doctrine-${scenario.id}`, publicBriefing: "",
          prompt: `${docs}\nOrder: ${scenario.order}\nReturn {doctrines:[{id,source}],doctrine,options?}. Omit prose orders. ${feedback}`,
          tools: { submit_doctrine: { description: "Return the named JS doctrine program. One submission per attempt.", completion: true,
            inputSchema: { type: "object", properties: {
              doctrines: { ...Commands.captain.properties.doctrines, items: { ...sourceSchema, description: undefined } },
              doctrine: Commands.captain.properties.doctrine, options: Commands.setCaptainOrders.properties.options },
              required: ["doctrines", "doctrine"], additionalProperties: false },
            call: async args => { submitted = args; judged = evaluate(args, scenario); return { submitted: true }; } } } },
        { timeoutMs: 120000 });
        const score = judged || { success: false, code: "NO_SUBMISSION", message: "Call submit_doctrine with your program." };
        row.attempts.push({ attempt: attempt+1, ...score, request: submitted ?? null, elapsedMs: performance.now()-start,
          model: result.metadata?.model, sessionId: result.metadata?.sessionId });
        if (score.success) break;
        feedback = `The previous attempt failed: ${JSON.stringify(score)}. Correct the program and submit once more.`;
      }
    } catch (e) {
      rows.push(row);
      return publish({ status: "unavailable", code: e.code || e.name, diagnostic: e.diagnostic || null,
        endedAt: new Date().toISOString(), reason: "Model transport/configuration failed; no synthetic model results substituted." });
    } finally { await provider.close(); }
    rows.push(row); publish();
    console.log(JSON.stringify({ case: row.id, attempts: row.attempts.length, success: row.attempts.some(a => a.success) }));
  }
  return publish({ status: "complete", endedAt: new Date().toISOString() });
}
if (require.main === module) {
  const args = process.argv.slice(2), options = {};
  for (let i=0;i<args.length;i++) {
    if (args[i] === "--live") options.live = true;
    else if (args[i] === "--out") options.out = args[++i];
    else if (args[i] === "--model") options.model = args[++i];
    else if (args[i] === "--revision") options.revision = Number(args[++i]);
    else if (args[i] === "--cases") options.selected = args[++i].split(",");
    else throw new Error("Unknown doctrine writability option: "+args[i]);
  }
  run(options).then(r => console.log(JSON.stringify({ status: r.status, firstTry: r.firstTry, withOneRetry: r.withOneRetry, code: r.code })))
    .catch(e => { console.error(e.code || e.message); process.exitCode = 1; });
}
module.exports = { tests, fixtures, documentation, evaluate, summarize, run };

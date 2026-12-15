"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), http = require("node:http");
const { randomUUID } = require("node:crypto");
const Gate = require("../skirmish-captain-gate.cjs"), Captains = require("../captain-model.js");
const { atomicJSON, readJSON } = require("../durable-store.cjs");
const seal = (side, captain, turn = 0) => ({ phase: "orders", turn, side,
  command: { groups: captain ? [{ shipIds: [`${side}-1`], captain }] : [], continue: captain ? [] : [`${side}-1`] } });
test("captain gate counts sealed explicit text, presets, reflexes and watches, not default coverage or drafts", () => {
  const defaults = Captains.standingOrders();
  for (const program of [null, defaults, { ...defaults, watch: {} },
    { ...defaults, coverage: ["captain-default", "none"] }])
    assert.equal(Gate.specified(program), false);
  for (const program of [{ ...defaults, orders: "Keep the extractor alive." },
    { ...defaults, preset: "evade-and-shield" }, { ...defaults, responses: [{ id: "shield-low" }] },
    { ...defaults, watch: { options: [{ id: "evade" }] } },
    { ...defaults, watch: { wakeWhen: [{ id: "drive-lost" }] } }])
    assert.equal(Gate.specified(program), true);
  const staged = { ...seal("b", { orders: "UNSEALED-TEXT" }), phase: "draft" };
  const one = Gate.classify([staged, seal("a", { orders: "Hold this site." })]);
  assert.equal(one.phase, "waiting"); assert.equal(one.sides.b, undefined);
  const split = Gate.classify([staged, seal("a", { orders: "Hold this site." }), seal("b", defaults)]);
  assert.equal(split.phase, "failed"); assert.deepEqual(split.failingSides, ["b"]);
  assert.equal(split.sides.a.passed, true); assert.equal(split.sides.b.passed, false);
  assert.deepEqual(split.sides.a.shipIds, ["a-1"]);
  assert.equal(Gate.classify([seal("a"), seal("b")]).failingSides.length, 2);
  assert.equal(Gate.classify([seal("a", { orders: "Hold." }), seal("b", { preset: "strike" })]).phase, "passed");
  assert.equal(Gate.classify([seal("a"), seal("b", { orders: "Later." }, 1)]).phase, "waiting");
  assert.equal(Gate.classify([seal("a"), seal("b"), seal("a", { orders: "Too late." }, 1)]).phase, "failed");
});
test("hold disables delegation even with explicit prose; operator evidence classifies every sealed hull", () => {
  const held = { mode: "hold",
    orders: "Maintain the explicit site-denial approach and shield schedules. Commander will reassess before contact; do not autonomously replace flight or shield missions.",
    authority: { flightModes: [], systems: [] }, responses: [] };
  for (const program of [held, { ...held, preset: "evade-and-shield", responses: [{ id: "shield-low" }],
    watch: { wakeWhen: [{ id: "damage" }] } }, {}, { authority: { flightModes: ["coast"] }, watch: { options: [], wakeWhen: [] } }])
    assert.equal(Gate.specified(program), false);
  const accepted = seal("a", held);
  accepted.command.groups.push({ shipIds: ["a-2"] });
  accepted.command.continue = ["a-3"]; accepted.command.hold = ["a-4"];
  const failed = Gate.classify([accepted, seal("b", { orders: "Stay safe.", watch: { options: [{ id: "evade" }] } })]);
  assert.deepEqual(failed.failingSides, ["a"]);
  assert.deepEqual(failed.sides.a.hulls, [
    { shipId: "a-1", classifications: ["hold"], passed: false },
    ...["a-2", "a-3", "a-4"].map(shipId => ({ shipId, classifications: ["default"], passed: false })),
  ]);
  assert.deepEqual(failed.sides.b.hulls, [{ shipId: "b-1", classifications: ["text", "watch"], passed: true }]);
  for (const [kind, captain] of [["preset", { preset: "strike" }], ["responses", { responses: [{ id: "evade" }] }]])
    assert.deepEqual(Gate.classify([seal("a", captain)]).sides.a.hulls[0].classifications, [kind]);
});
async function fixture(t, history = [], priorState = null) {
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.join(root, "captain-gate-"));
  const matchId = randomUUID(), saved = { id: matchId, history };
  await atomicJSON(path.join(dir, "run.json"), { matchId });
  if (priorState) await atomicJSON(path.join(dir, "captain-gate.json"), { matchId, ...priorState });
  for (const side of ["a", "b"]) await atomicJSON(path.join(dir, `${side}-credential.json`),
    { matchId, side, token: `private-${side}` });
  let accepted = 0, release, entered;
  const held = new Promise(resolve => { release = resolve; });
  const secondEntered = new Promise(resolve => { entered = resolve; });
  const server = http.createServer(async (req, res) => {
    if (req.url.endsWith("/orders")) {
      accepted++;
      const side = req.headers.authorization === "Bearer private-a" ? "a" : "b";
      saved.history.push(seal(side, side === "a" ? { orders: "Defend my hull." } : null));
      if (side === "b") { entered(); await held; }
    }
    res.writeHead(200, { "Content-Type": "application/json" }); res.end('{"accepted":true}');
  });
  const gate = await Gate.install(server, { dir, logDir: dir, readMatch: async () => structuredClone(saved) });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { release(); await gate.close(); await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true }); });
  return { dir, matchId, saved, release, secondEntered, get accepted() { return accepted; },
    async call(side, action = "orders", token = `private-${side}`) {
      return fetch(`http://127.0.0.1:${server.address().port}/api/system/matches/${matchId}/${action}`, {
        method: "POST", headers: { Authorization: `Bearer ${token}` }, body: "{}",
      });
    } };
}
test("G25 the documented responses-only contingency counts; the same responses under explicit hold do not", () => {
  const Orders = require("../captain-orders.js");
  const responses = [{ id: "reserve", when: "damage", description: "Steady the bank.", orders: { moduleMissions: { "s-1": { strategy: "steady" } } } }];
  const program = { orders: Orders.reflexOrders, reviewSeconds: 5, responses, authority: { flightModes: [], systems: [] } };
  assert.equal(Gate.specified(program), true);
  const result = Gate.classify([seal("a", program), seal("b", { mode: "hold", ...program })]);
  assert.deepEqual(result.failingSides, ["b"]);
  assert.deepEqual(result.sides.a.hulls[0].classifications, ["responses"]);
  assert.deepEqual(result.sides.b.hulls[0].classifications, ["hold"]);
  assert.match(Gate.playerConstraint, /even with responses/);
});
test("owned HTTP admission waits for both durable seals then fences new gameplay, without delivering operator evidence", async t => {
  const f = await fixture(t);
  assert.equal((await f.call("a")).status, 200);
  assert.equal((await readJSON(path.join(f.dir, "captain-gate.json"))).phase, "waiting");
  const second = f.call("b");
  await f.secondEntered;
  const third = f.call("a");
  f.release();
  assert.equal((await second).status, 200);
  const stopped = await third;
  assert.equal(stopped.status, 409);
  const publicStop = await stopped.text();
  assert.match(publicStop, /MATCH_STOPPED/); assert.doesNotMatch(publicStop, /captain_orders_missing|failingSides|Defend/);
  const evidence = await readJSON(path.join(f.dir, "captain-gate.json"));
  assert.equal(evidence.phase, "failed"); assert.deepEqual(evidence.failingSides, ["b"]);
  assert.deepEqual(evidence.sides.a.hulls, [{ shipId: "a-1", classifications: ["text"], passed: true }]);
  assert.deepEqual(evidence.sides.b.hulls, [{ shipId: "b-1", classifications: ["default"], passed: false }]);
  assert.equal(f.accepted, 2);
  assert.equal((await f.call("a", "receipt")).status, 200);
  assert.equal((await f.call("a", "orders", "foreign")).status, 403);
  assert.equal(f.accepted, 2);
  assert.equal((await fs.stat(path.join(f.dir, "captain-gate.json"))).mode & 0o777, 0o600);
});
test("resume evaluates the original first seals, not later orders; a passed gate leaves the host alone", async t => {
  const failed = await fixture(t, [seal("a"), seal("b"), seal("a", { orders: "Late." }, 1)]);
  assert.equal((await failed.call("a")).status, 409);
  assert.equal(failed.accepted, 0);
  const passed = await fixture(t, [seal("a", { orders: "A." }), seal("b", { orders: "B." })]);
  assert.equal((await passed.call("a")).status, 200);
  assert.equal(passed.accepted, 1);
});
test("resume reclassifies a version-one pass instead of retaining the hold false positive", async t => {
  const f = await fixture(t, [seal("a", { mode: "hold", orders: "Retain orders." }),
    seal("b", { preset: "strike" })], { version: 1, phase: "passed" });
  assert.equal((await f.call("a")).status, 409);
  const evidence = await readJSON(path.join(f.dir, "captain-gate.json"));
  assert.equal(evidence.version, 2); assert.deepEqual(evidence.failingSides, ["a"]);
  assert.deepEqual(evidence.sides.a.hulls[0].classifications, ["hold"]);
  assert.equal(f.accepted, 0);
});
test("gate questions stay bounded and preserve existing closeout questions", () => {
  assert.equal(Gate.questions(Gate.questions("Original questions")), Gate.questions("Original questions"));
  assert.ok(Gate.debriefBriefing.length < 4000);
  assert.doesNotMatch(Gate.debriefBriefing, /opponent|failing side|must issue|failed to/);
  assert.throws(() => Gate.questions("x".repeat(4000)), { code: "MATCH_CONFIGURATION" });
});
for (const held of [false, true]) test(`production HTTP seals classify captain hold=${held} and preserve the unfinished archive`, async t => {
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.join(root, "captain-gate-http-")), logDir = path.join(dir, "logs");
  const server = require("../game-server.cjs").createGameServer({ logDir, backgroundResolution: true });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await server.shutdown(); await fs.rm(dir, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const token = JSON.parse((await (await fetch(url + "/system.html")).text()).match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]).token;
  const made = await (await fetch(url + "/api/system/matches", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Cbeams-Token": token },
    body: JSON.stringify({ seed: 1573, budget: 25, controllers: { a: "external", b: "external" } }) })).json();
  assert.ok(made.players, JSON.stringify(made));
  await atomicJSON(path.join(dir, "run.json"), { matchId: made.matchId });
  for (const side of ["a", "b"]) await atomicJSON(path.join(dir, `${side}-credential.json`), { matchId: made.matchId, ...made.players[side] });
  const gate = await Gate.install(server, { dir, logDir });
  const call = (side, action = "", body) => fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
    method: body === undefined ? "GET" : "POST", headers: { Authorization: `Bearer ${made.players[side].token}`,
      "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  for (const side of ["a", "b"]) {
    const deployment = await (await call(side)).json();
    assert.equal((await call(side, "deploy", { plan: deployment.plan })).status, 200);
  }
  const a = await (await call("a")).json(), b = await (await call("b")).json();
  assert.equal(a.phase, "planning");
  const captain = held ? { ...Captains.standingOrders(), mode: "hold", orders: "Retain the assigned flight." } :
    require("../captain-orders.js").compile({ preset: "evade-and-shield", params: { allowFlightChange: true } }, a.own[0]);
  const groups = [{ shipIds: [a.own[0].id], captain }];
  for (const [side, command] of [["a", { groups, continue: a.own.slice(1).map(s => s.id) }],
    ["b", { groups: [], continue: b.own.map(s => s.id) }]]) {
    const response = await call(side, "orders", { turn: a.turn, command: { duration: 60, ...command } });
    assert.equal(response.status, 200, await response.text());
  }
  const blocked = await call("b", "orders", { turn: a.turn + 1, command: {} });
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).code, "MATCH_STOPPED");
  const evidence = await readJSON(path.join(dir, "captain-gate.json"));
  assert.deepEqual(evidence.failingSides, held ? ["a", "b"] : ["b"]);
  assert.deepEqual(evidence.sides.a.shipIds, held ? [] : [a.own[0].id]);
  const classifications = evidence.sides.a.hulls.find(hull => hull.shipId === a.own[0].id).classifications;
  if (held) assert.deepEqual(classifications, ["hold"]);
  else assert.ok(classifications.includes("preset"));
  const receipt = await call("a", "receipt", { action: "orders", turn: a.turn });
  assert.equal(receipt.status, 200); assert.equal((await receipt.json()).hash, evidence.sides.a.receiptHash);
  await gate.close(); await server.shutdown();
  const saved = await require("../match-storage.cjs").readMatch(made.logPath);
  assert.equal(saved.history.filter(row => row.phase === "orders").length, 2);
  assert.equal(saved.history.some(row => row.phase === "concession"), false);
  assert.notEqual(saved.phase, "complete");
});

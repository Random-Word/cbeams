"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createCaptainAckService, describeShips, sdkTransport } = require("../captain-ack.cjs");
const { createGameServer } = require("../game-server.cjs");

function logDirFor(t) {
  const dir = path.resolve(".test-work", `captain-ack-${randomUUID()}`);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

const observation = {
  own: [{ id: "a-1", name: "Vanguard", alive: true, layer: 0, x: 0, y: 0, carryingRelic: true,
    modules: { laser: 2, shield: 2, sensor: 1 }, flight: { mode: "coast" }, contactPictureOwnerId: "a-owner" },
  { id: "a-2", name: "Lookout", alive: true, modules: { sensor: 1 } }, { id: "a-3", alive: false }],
  contacts: [{ ownerId: "a-owner", x: 100, y: 0 }, { ownerId: "a-owner", x: 500, y: 0 },
    { ownerId: "a-owner", x: 10, y: 0, layer: 1 }, { ownerId: "a-2", x: 100, y: 0 }],
};
const orders = { groups: [{ shipIds: ["a-1"], briefing: "Screen the eastern approach.",
  flight: { mode: "burn" }, systems: { laser: { enabled: false } } },
{ shipIds: ["a-2"], systems: { sensor: { active: true } } }] };
const fallback = { available: false, lines: [] };
const oneReply = '["I’ll screen the eastern approach."]';
const ownInput = () => ({ matchId: randomUUID(), side: "a", ships: describeShips(observation, ["a-1"], orders) });

test("Luna gets bounded own orders without tools and produces one TTS-safe line per captain", async t => {
  const logDir = logDirFor(t), matchId = randomUUID(), opened = [], prompts = [];
  let closed = 0;
  const service = createCaptainAckService({ logDir, sessionFactory: async options => {
    opened.push(options);
    return { async sendAndWait({ prompt }) {
      prompts.push(JSON.parse(prompt));
      return { data: { content: '["We’ll hold fire.","I’ll start active ranging."]' } };
    }, close: async () => { closed++; } };
  } });
  try {
    const ships = describeShips(observation, ["a-1", "a-2"], orders);
    assert.throws(() => describeShips(observation, ["b-1"], orders), { status: 400 });
    assert.throws(() => describeShips(observation, ["a-3"], orders), { status: 400 });
    assert.throws(() => describeShips(observation, ["a-1", "a-1"], orders), { status: 400 });
    const input = { matchId, side: "a", ships };
    const result = await service.acknowledge(input, { turn: 1 });
    assert.deepEqual(result.lines.map(row => [row.shipName, row.speak, row.spokenText]), [
      ["Vanguard", true, "We’ll hold fire."],
      ["Lookout", false, "I’ll start active ranging."],
    ]);
    assert.deepEqual(prompts[0][0], { name: "Vanguard", fit: "2 lasers, 2 shields, 1 sensor", standing: "flight: coast",
      orders: "briefing: Screen the eastern approach.; flight: burn; hold fire",
      situation: { layer: 0, nearbyContacts: 1, carryingRelic: true } });
    assert.equal(JSON.stringify(prompts[0]).includes("a-1"), false);
    assert.equal(opened[0].model, process.env.CBEAMS_CAPTAIN_ACK_MODEL || "gpt-6-luna");
    assert.deepEqual(opened[0].tools, []);
    assert.deepEqual(opened[0].availableTools, []);
    assert.deepEqual(opened[0].excludedTools, ["builtin:*", "mcp:*"]);
    assert.deepEqual(opened[0].infiniteSessions, { enabled: false });
    assert.match((await opened[0].onPermissionRequest()).kind, /^denied/);
    assert.equal(opened[0].workingDirectory, path.join(logDir, "captain-acks", matchId, "a"));
    assert.equal((await fs.stat(opened[0].workingDirectory)).mode & 0o077, 0);
    assert.deepEqual(await service.acknowledge(input, { turn: 1 }), result);
    await service.acknowledge(input, { turn: 2 });
    assert.equal(opened.length, 1);
    assert.equal(prompts.length, 2);
  } finally { await service.close(); }
  assert.equal(closed, 1);
  await assert.rejects(fs.stat(opened[0].workingDirectory), { code: "ENOENT" });
});

test("malformed speech yields an empty fallback", async t => {
  const service = createCaptainAckService({ logDir: logDirFor(t), sessionFactory: async () =>
    ({ sendAndWait: async () => '["Tracking contact-3."]' }) });
  try {
    assert.deepEqual(await service.acknowledge(ownInput(), { turn: 1 }), fallback);
  } finally { await service.close(); }
});

test("turn status uses a separate low-effort Luna persona without starting another warm client", async t => {
  const opened = [], calls = [], ack = ownInput();
  const service = createCaptainAckService({ logDir: logDirFor(t), model: "another-ack-model", sessionFactory: async options => {
    opened.push(options);
    return { async sendAndWait({ prompt }, timeout, _signal, session) {
      const context = JSON.parse(prompt);
      calls.push({ context, timeout, session });
      return context[0].event ? '["Taking fire; shields are holding."]' : oneReply;
    } };
  } });
  try {
    assert.equal((await service.acknowledge(ack, { turn: 1 })).available, true);
    const input = { ...ack, ships: [{ shipId: "a-1", shipName: "Vanguard", kind: "under-fire",
      facts: { shieldsHolding: true, hiddenEnemyId: "b-1" } }] };
    const result = await service.reportStatus(input, { turn: 1 });
    assert.equal(result.lines[0].line, "Taking fire; shields are holding.");
    assert.equal(opened.length, 1);
    assert.equal(calls[1].session.model, "gpt-6-luna");
    assert.equal(calls[1].session.reasoningEffort, "low");
    assert.match(calls[1].session.systemMessage.content, /Never invent hits, kills, or enemy intentions/);
    assert.equal(calls[1].timeout, 6500);
    assert.deepEqual(calls[1].context, [{ name: "Vanguard", event: "under-fire", shieldsHolding: true }]);
    assert.deepEqual(await service.reportStatus(input, { turn: 1 }), result);
  } finally { await service.close(); }
});

test("both SDK cleanup steps can fail without losing a successful reply", async () => {
  const deleted = [];
  const transport = sdkTransport({
    async createSession() {
      return { sessionId: "test-session", sendAndWait: async () => oneReply,
        disconnect: async () => { throw new Error("disconnect failed"); } };
    },
    async deleteSession(id) { deleted.push(id); throw new Error("delete failed"); },
    stop: async () => [],
  });
  try {
    assert.equal(await transport.sendAndWait({ prompt: "orders" }, 1000, new AbortController().signal), oneReply);
    assert.deepEqual(deleted, ["test-session"]);
  } finally { await transport.close(); }
});

for (const cause of ["timeout", "caller abort", "shutdown"]) {
  test(`${cause} aborts the SDK session, forces a wedged client closed, and releases private storage`,
    { timeout: 5000 }, async t => {
      const logDir = logDirFor(t), input = ownInput(), controller = new AbortController();
      const started = Promise.withResolvers(), never = new Promise(() => {}), events = [];
      let opened = 0;
      const service = createCaptainAckService({ logDir, timeoutMs: cause === "timeout" ? 350 : 5000,
        sessionFactory: async ({ workingDirectory }) => {
          if (opened++) return { sendAndWait: async () => oneReply };
          await fs.mkdir(path.join(workingDirectory, "copilot-home"));
          return sdkTransport({
            async createSession() {
              return { sessionId: "hung-session", sendAndWait: () => { started.resolve(); return never; },
                abort: async () => { events.push("abort"); throw new Error("abort failed"); } };
            },
            stop: async () => { events.push("stop"); return never; },
            forceStop: async () => { events.push("forceStop"); },
          }, {}, 20);
        } });
      try {
        const reply = service.acknowledge(input, { turn: 1, signal: controller.signal });
        await started.promise;
        const cwd = path.join(logDir, "captain-acks", input.matchId, input.side);
        await fs.access(path.join(cwd, "process.lock"));
        if (cause === "caller abort") controller.abort();
        if (cause === "shutdown") await service.close();
        assert.deepEqual(await reply, fallback);
        while (await fs.stat(cwd).then(() => true, error => {
          assert.equal(error.code, "ENOENT");
          return false;
        })) await delay(5);
        assert.deepEqual(events, ["abort", "stop", "forceStop"]);
        if (cause !== "shutdown") {
          assert.deepEqual(await service.acknowledge(input, { turn: 1 }), fallback);
          assert.equal(opened, 1, "The same turn cannot restart the discarded client");
          assert.equal((await service.acknowledge(input, { turn: 2 })).available, true);
        }
      } finally { await service.close(); }
      await assert.rejects(fs.stat(path.join(logDir, "captain-acks", input.matchId)), { code: "ENOENT" });
    });
}

test("only one call per side and four pending provider calls globally are admitted", { timeout: 5000 }, async t => {
  const inputs = Array.from({ length: 5 }, ownInput), reply = Promise.withResolvers();
  const fourStarted = Promise.withResolvers();
  let opened = 0, calls = 0;
  const service = createCaptainAckService({ logDir: logDirFor(t), sessionFactory: async () => {
    opened++;
    return { async sendAndWait() {
      if (++calls === 4) fourStarted.resolve();
      return reply.promise;
    } };
  } });
  try {
    const admitted = inputs.slice(0, 4).map(input => service.acknowledge(input, { turn: 1 }));
    await fourStarted.promise;
    assert.deepEqual(await service.acknowledge(inputs[0], { turn: 2 }), fallback);
    assert.deepEqual(await service.acknowledge(inputs[4], { turn: 1 }), fallback);
    assert.equal(opened, 4, "Rejected calls do not start runtimes");
    reply.resolve(oneReply);
    assert.ok((await Promise.all(admitted)).every(result => result.available));
    assert.equal((await service.acknowledge(inputs[4], { turn: 1 })).available, true);
    assert.equal(opened, 5);
  } finally { await service.close(); }
});

test("warm capacity evicts the least recently used idle client without forgetting an attempted turn", async t => {
  const inputs = Array.from({ length: 13 }, ownInput), closed = [], evicted = Promise.withResolvers();
  const logDir = logDirFor(t);
  const service = createCaptainAckService({ logDir, sessionFactory: async ({ workingDirectory: cwd }) =>
    ({ sendAndWait: async () => oneReply, close: async () => { closed.push(cwd); evicted.resolve(cwd); } }) });
  try {
    for (const input of inputs.slice(0, 12)) assert.equal((await service.acknowledge(input, { turn: 1 })).available, true);
    await service.acknowledge(inputs[0], { turn: 2 });
    assert.deepEqual(await service.acknowledge(inputs[12], { turn: 1 }), fallback);
    const cwd = await evicted.promise;
    assert.equal(cwd, path.join(logDir, "captain-acks", inputs[1].matchId, "a"));
    while (await fs.stat(cwd).then(() => true, error => {
      assert.equal(error.code, "ENOENT");
      return false;
    })) await delay(5);
    assert.equal((await service.acknowledge(inputs[1], { turn: 1 })).available, true, "The accepted reply remains cached");
    assert.equal((await service.acknowledge(inputs[12], { turn: 1 })).available, true, "The evicted slot is reusable");
  } finally { await service.close(); }
  assert.equal(closed.length, 13);
});

test("HTTP acknowledgements use the authenticated side's accepted seal and return cleanly when disabled", async t => {
  const env = process.env.CBEAMS_CAPTAINS;
  t.after(() => {
    if (env === undefined) delete process.env.CBEAMS_CAPTAINS;
    else process.env.CBEAMS_CAPTAINS = env;
  });
  process.env.CBEAMS_CAPTAINS = "1";
  const seen = [];
  const logDir = path.resolve(".test-work", `captain-ack-${randomUUID()}`);
  const server = createGameServer({ logDir, liveReplay: false, captainAck: {
    sessionFactory: async () => ({ sendAndWait: async ({ prompt }) => {
      seen.push(JSON.parse(prompt));
      return '["I’ll screen the eastern approach."]';
    } }),
  } });
  t.after(async () => {
    try { await server.shutdown(); }
    finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0);
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/api/system/matches`;
  async function http(url, headers, body) {
    const response = await fetch(url, { method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }
  const { status, body: { matchId, players } } = await http(base, { "X-Cbeams-Token": server.operatorToken },
    { seed: 78213, budget: 75, controllers: { a: "external", b: "external" } });
  assert.equal(status, 201);
  const api = (side, action = "", input, headers) => http(`${base}/${matchId}${action ? "/" + action : ""}`,
    { ...(side ? { Authorization: `Bearer ${players[side].token}` } : {}), ...headers }, input);
  for (const side of ["a", "b"]) {
    const { body: view } = await api(side);
    assert.equal((await api(side, "deploy", { plan: view.plan })).status, 200);
  }
  const { body: a } = await api("a"), { body: b } = await api("b"), [first, ...others] = a.own.filter(s => s.alive);
  const ack = "captains/acknowledge", args = { shipIds: [first.id], turn: a.turn };
  assert.equal(a.captainCapabilities.acknowledgements, true);
  assert.equal((await api(null, ack, args)).status, 403);
  assert.equal((await api("b", ack, args)).status, 400);
  assert.equal((await api("a", ack, args, { Origin: "https://foreign.invalid" })).status, 403);
  assert.deepEqual(await api("a", ack, args), { status: 200, body: { available: false, lines: [] } });
  const command = { groups: [{ shipIds: args.shipIds, briefing: "Screen the eastern approach." }],
    continue: others.map(s => s.id), duration: 60 };
  const sealed = await api("a", "orders", { turn: a.turn, command });
  assert.equal(sealed.status, 200, JSON.stringify(sealed.body));
  assert.equal(sealed.body.submitted, true);
  assert.equal((await api("a", ack, { ...args, orders: { ...command, groups: [{ shipIds: [b.own[0].id] }] } })).status, 409);
  assert.equal(seen.length, 0);
  assert.equal((await api("b", "orders", { turn: b.turn,
    command: { groups: [], continue: b.own.filter(s => s.alive).map(s => s.id), duration: 60 } })).status, 200);
  let advanced = (await api("a")).body;
  for (let i = 0; i < 100 && advanced.resolving; i++) {
    await delay(50);
    advanced = (await api("a")).body;
  }
  assert.equal(advanced.turn, a.turn + 1);
  assert.deepEqual(await api("a", ack, { ...args, orders: command }), { status: 200,
    body: { available: true, lines: [{ shipId: first.id, shipName: first.name, line: "I’ll screen the eastern approach.",
      spokenText: "I’ll screen the eastern approach.", speak: true }] } });
  assert.match(seen[0][0].orders, /Screen the eastern approach/);
  process.env.CBEAMS_CAPTAINS = "0";
  assert.deepEqual(await api("a", ack, args), { status: 200, body: { available: false, lines: [] } });
});

test("HTTP status uses the accepted turn and rejects machine/spectator speech before opening providers", async t => {
  const calls = [], logDir = path.resolve(".test-work", `captain-status-${randomUUID()}`);
  const server = createGameServer({ logDir, liveReplay: false,
    adjutant: { chat() {}, reset() {}, capability() {}, synthesizeSpeech() { calls.push("tts"); } },
    captainAck: { sessionFactory: async () => ({ async sendAndWait({ prompt }) {
      calls.push(JSON.parse(prompt));
      return '["I have opened fire on the contact."]';
    } }) } });
  t.after(async () => {
    try { await server.shutdown(); }
    finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0); await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`, matches = "/api/system/matches";
  const api = async (path, body, token, headers = {}) => {
    const response = await fetch(base + path, { method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }), ...headers },
      body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const create = async options => {
    const result = await api(matches, options, null, { "X-Cbeams-Token": server.operatorToken });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body;
  };
  for (const options of [{ controllers: { a: "heuristic", b: "heuristic" } },
    { controllers: { a: "external", b: "external" }, automatedSides: ["a", "b"] }]) {
    const { matchId, players } = await create(options), token = players.a.token, path = `${matches}/${matchId}`;
    const view = (await api(path, undefined, token)).body;
    assert.equal(view.voiceAvailable, false);
    assert.equal(view.captainCapabilities.acknowledgements, false);
    assert.equal((await api("/api/adjutant/tts", { text: "Standing by.", matchId }, token)).body.code, "TTS_NOT_PLAYER");
    assert.equal((await api("/api/adjutant/tts", { text: "Standing by.", matchId }, null,
      { Origin: base })).status, 403);
    if (view.own.some(ship => ship.alive)) {
      const request = { shipIds: [view.own.find(ship => ship.alive).id], turn: view.turn };
      assert.deepEqual((await api(`${path}/captains/acknowledge`, request, token)).body, fallback);
      assert.deepEqual((await api(`${path}/captains/status`, { turn: view.turn,
        reports: [{ shipId: request.shipIds[0], kind: "damage", at: null, contactId: null }] }, token)).body, fallback);
    }
  }
  assert.equal((await api("/api/adjutant/tts", { text: "Standing by." }, null, { Origin: base })).status, 400);
  assert.deepEqual(calls, []);
  const { matchId, players } = await create({ preset: "drill-shields-weapons-v1" });
  const route = `${matches}/${matchId}`, token = players.a.token, status = `${route}/captains/status`;
  const before = (await api(route, undefined, token)).body, [aegis, dart] = before.own;
  const fresh = before.contacts.find(c => c.kind === "track");
  const original = { turn: before.turn, reports: [{ shipId: aegis.id, kind: "engaging-target", at: null, contactId: null }] };
  assert.equal((await api(status, original)).status, 403);
  assert.equal((await api(status, { ...original, reports: [{ ...original.reports[0], shipId: "b-training-1" }] }, token)).status, 400);
  assert.deepEqual((await api(status, original, token)).body, fallback);
  assert.equal((await api(`${route}/orders`, { turn: before.turn, command: { duration: 60, continue: [dart.id],
    groups: [{ shipIds: [aegis.id], systems: { shield: { enabled: true, mode: "track", targetId: fresh.id, width: 1.2 } } }] } }, token)).status, 200);
  let after;
  for (let i = 0; i < 100; i++) {
    after = (await api(route, undefined, token)).body;
    if (after.turnReport && !after.resolving && after.saved) break;
    await delay(50);
  }
  assert.ok(after.turnReport.ships[aegis.id].counts["combat-fire"] > 0);
  const { collect, selector } = require("../captain-comms.js");
  const report = selector(collect(after).find(row => row.shipId === aegis.id && row.kind === "engaging-target"));
  const args = { reports: [report], turn: after.turn };
  assert.deepEqual((await api(status, { ...args, facts: { kills: 12 } }, token)).status, 400);
  for (const mismatch of [{ ...report, contactId: "unseen-contact" }, { ...report, at: after.time + 1 }])
    assert.deepEqual((await api(status, { ...args, reports: [mismatch] }, token)).body, fallback);
  assert.equal(calls.length, 0, "A wrong contact or epoch never falls through to another event");
  assert.equal((await api(status, args, token)).body.lines[0].line, "I have opened fire on the contact.");
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].map(row => [row.name, row.event]), [["Aegis", "engaging-target"]]);
  assert.deepEqual((await api(status, { ...args, reports: [{ ...report, contactId: "unseen-contact" }] }, token)).body, fallback);
});

test("live Luna acknowledges a briefing in character", { skip: process.env.LIVE_CAPTAIN_ACK !== "1", timeout: 25000 }, async t => {
  const service = createCaptainAckService({ logDir: logDirFor(t), model: "gpt-6-luna" });
  try {
    const reply = await service.acknowledge({ matchId: randomUUID(), side: "a", ships: describeShips(observation, ["a-1"], orders) });
    assert.equal(reply.available, true, "Luna did not return a usable acknowledgement within the voice budget");
    assert.match(reply.lines[0].line, /hold|fire|screen|east|withdraw|burn/i);
  } finally { await service.close(); }
});

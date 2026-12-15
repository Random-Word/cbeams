"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { privateDirectory, atomicJSON, readJSON } = require("../durable-store.cjs");
const { createLibrary } = require("../pattern-library.cjs");
const { libraryPatterns } = require("../commander-tool-contract.cjs");
const Registry = require("../order-tool-registry.cjs");
const { ResultStore, bytes } = require("../officer-context.cjs");
const F = require("./fixtures/pattern-sortie.cjs");
const S = require("../system-model.js");

async function directory(t, autoClean = true) {
  const dir = path.resolve(".test-work", "pattern-tools-" + crypto.randomUUID());
  await privateDirectory(dir);
  if (autoClean) t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test("owner tools share typed workshop admission, preserve revisions, and page only the own library", async t => {
  const dir = await directory(t);
  const library = createLibrary(path.join(dir, "a")), foreign = createLibrary(path.join(dir, "b"));
  const capability = crypto.randomBytes(24).toString("base64url"), readCapability = crypto.randomBytes(24).toString("base64url");
  const workshop = require("../pattern-workshop.cjs").createWorkshop({ profiles: [{
    directory: path.join(dir, "a"), workshopCapability: capability, readCapability,
  }] });
  t.after(() => workshop.close());
  assert.throws(() => workshop.authorTools({ capability: readCapability }), { status: 403 });
  const own = workshop.authorTools({ capability }), other = libraryPatterns({ library: foreign });
  const bundle = F.linkedBundle();
  await assert.rejects(own.save_pattern.call({ expectedRevision: 0, bundle: { ...bundle, source: "return {}" } }),
    e => e.issues[0].path === "input.bundle.source");
  const authored = structuredClone(bundle);
  authored.roles[0].authoring = { intent: "use my raw JS", allowedWrites: [] };
  await assert.rejects(own.save_pattern.call({ expectedRevision: 0, bundle: authored }),
    e => e.issues[0].path === "input.bundle.roles[0].authoring");
  const first = await own.save_pattern.call({ expectedRevision: 0, bundle });
  const foreignHead = await libraryPatterns({ library: foreign, writable: true }).save_pattern.call({ expectedRevision: 0, bundle });
  await assert.rejects(workshop.authorTools({ capability, editId: foreignHead.id }).save_pattern.call({ expectedRevision: 1, bundle }),
    { code: "PATTERN_NOT_FOUND" });
  const editor = workshop.authorTools({ capability, editId: first.id });
  const updated = await editor.save_pattern.call({ expectedRevision: first.rev, bundle: { ...bundle, title: "Revised screen" } });
  assert.equal(updated.rev, 2);
  await assert.rejects(editor.save_pattern.call({ expectedRevision: 1, bundle }), e =>
    e.code === "PATTERN_CONFLICT" && e.issues[0].bound === 2 && e.correctiveCall.tool === "list_patterns");
  const ids = { id: first.id, rev: first.rev };
  const read = libraryPatterns({ library });
  assert.equal(read.save_pattern, undefined);
  await assert.rejects(other.inspect_pattern.call({ ...ids, facet: "kit" }), e =>
    e.code === "PATTERN_NOT_FOUND" && e.correctiveCall.tool === "list_patterns");
  await assert.rejects(read.inspect_pattern.call({ ...ids, facet: "arbitrary/path" }), { code: "INVALID_COMMAND" });
  const rows = new ResultStore();
  const save = rows.publish(first);
  assert.equal(save.launchable, true);
  for (const facet of ["kit", "geometry", "conditions", "permissions"]) {
    const data = await read.inspect_pattern.call({ ...ids, facet });
    assert.ok(data.rows.length > 0 && data.rows.length <= 8 && bytes(data) <= 4096);
    t.diagnostic(`${facet} page: ${bytes(data)} bytes`);
    if (data.next !== null) {
      const later = await read.inspect_pattern.call({ ...ids, facet, cursor: data.next });
      assert.notDeepEqual(later.rows[0], data.rows[0]);
    }
  }
  for (let i = 0; i < 8; i++) await own.save_pattern.call({ expectedRevision: 0, bundle: { ...bundle, title: `Sortie ${i}` } });
  const list = await read.list_patterns.call({});
  assert.equal(list.rows.length, 8);
  assert.equal((await read.list_patterns.call({ cursor: list.next, limit: 1 })).rows.length, 1);
  await assert.rejects(read.list_patterns.call({ limit: 9 }), { code: "INVALID_COMMAND" });
  t.diagnostic(`eight-row list: ${bytes(list)} bytes; save: ${bytes(save)} bytes`);
});

test("workshop schema rejects dynamic base aim, saves every static choice, and distinguishes kits", async t => {
  const dir = await directory(t), library = createLibrary(dir);
  const tools = libraryPatterns({ library, writable: true });
  const bundle = F.bundle();
  bundle.roles = [bundle.roles[0]];
  bundle.roles[0].kit.push(...["laser", "sensor", "shield", "deceiver"].map(kind => ({ kind, count: 1 })));
  bundle.nodes[0].members = [];
  bundle.nodes[0].formations[0].slots = [];
  const draft = { expectedRevision: 0, bundle };
  bundle.roles[0].program.systems = [{ system: "laser", aim: { kind: "outward" } }];
  assert.throws(() => tools.save_pattern.validate(draft), e => e.code === "INVALID_COMMAND" &&
    e.issues[0].path === "input.bundle.roles[0].program.systems[0].aim.kind" &&
    e.issues[0].allowedValues.join() === "fixed,auto" && /named doctrine/.test(e.issues[0].recovery));
  const saved = [];
  for (const [system, aims] of Object.entries({ laser: ["fixed", "auto"], sensor: ["fixed", "auto", "off"],
    shield: ["fixed"], deceiver: ["fixed"] })) for (const kind of aims) {
    bundle.roles[0].program.systems = [{ system, aim: { kind, ...(kind === "fixed" ? { angleRad: .5 } : {}) } }];
    saved.push(await tools.save_pattern.call(draft));
  }
  const assertKit = ({ launchable, kind, why }) => assert.deepEqual({ launchable, kind, why },
    { launchable: false, kind: "kit", why: "no detachable slots" });
  saved.forEach(assertKit);
  const listed = await tools.list_patterns.call({});
  listed.rows.forEach(assertKit);
  assert.ok(Buffer.byteLength(JSON.stringify(listed)) <= 4096);
  assertKit(await tools.inspect_pattern.call({ id: saved[0].id, rev: 1, facet: "kit" }));
});

test("closed detach choices lower to human preview bindings without accepting arbitrary input maps", () => {
  const { preview_pattern: tool, stage_pattern: stage } = Registry.planningPatterns();
  const raw = { snapshotId: "snapshot", draftId: "draft", patternId: crypto.randomUUID(), revision: 3, shipId: "a-0",
    formation: "body", inputs: [{ key: "primary", bodyId: "planet-4" }],
    variants: [{ path: ["ne"], formation: "moon", inputs: [{ key: "local", bodyId: "planet-4-moon-1" }] }] };
  assert.deepEqual(tool.decode(raw), { ...raw, inputs: { primary: "planet-4" },
    variants: [{ path: ["ne"], formation: "moon", inputs: { local: "planet-4-moon-1" } }] });
  assert.throws(() => tool.validate({ ...raw, variants: [{ ...raw.variants[0], hidden: true }] }), e =>
    e.issues.some(i => i.path === "input.variants[0].hidden"));
  assert.throws(() => tool.validate({ ...raw, inputs: { primary: "planet-4" } }), { code: "INVALID_COMMAND" });
  assert.throws(() => stage.validate({ snapshotId: "s", draftId: "d", action: "recall", instanceId: 2, field: "cue" }),
    { code: "INVALID_COMMAND" });
});

test("lead link stage is receiver scoped and commits the same addressed DTO as human orders", async t => {
  const w = F.world(), draft = F.standing(w, "a"), lower = require("../pattern-compile.cjs").lower(F.linkedBundle());
  const plan = F.sortie(w, 28, draft, lower), lead = w.ships[0], options = { assess: false, diagnostics: false, combatWarnings: false };
  S.applyCommands(w, "a", require("../pattern-bind.js").expand(draft, plan, w), options);
  const Links = require("../pattern-links.js");
  const receiver = ship => {
    const observed = S.Captains.observation(w, S, ship, null);
    return { ...observed, standingOrders: observed.fleetDirective.program, actions: [] };
  };
  const review = S.clone(w), reviewedLead = review.ships.find(ship => ship.id === lead.id);
  let packet, damaged = false;
  const runtime = S.Captains.createRuntime({ strategy: {
    id: "counting", version: "1", capabilities: { choice: true, conversation: true },
    async decide(candidate) {
      if (damaged && candidate.own.id === lead.id) packet = candidate;
      return { kind: "continue" };
    },
  } });
  await S.Captains.review(review, S, runtime, null, { at: review.time, fleetSettled: true });
  reviewedLead.inventory.find(module => module.type === "shield").hp = 0;
  damaged = true;
  await S.Captains.review(review, S, runtime, null, { at: review.time + .5, fleetSettled: true });
  assert.ok(packet?.own.patternGrants?.length, "a real lead wake receives grants");
  const context = { tools: S.Captains.decisionTools(review, S, reviewedLead, packet) };
  const { tools, decision } = require("../officer-policy.cjs").toolsFor(packet, context);
  const grants = (await tools.inspect.call({ kind: "ship", facet: "pattern" })).data.grants;
  assert.ok(grants.some(g => g.path[0] === "ne" && g.templates.includes("clear-cue")));
  const child = w.ships.find(s => s.id === plan.slots[0].childId);
  const opponent = w.ships.find(s => s.side === "b");
  for (const ship of [child, opponent]) {
    const own = receiver(ship);
    const exposed = require("../officer-policy.cjs").toolsFor(own, {}).tools;
    assert.equal(exposed.stage_link_order, undefined);
    assert.equal(exposed.inspect_pattern, undefined);
  }
  assert.equal(tools.list_patterns, undefined);
  assert.equal(tools.stage_detach, undefined);
  await assert.rejects(tools.stage_link_order.call({ path: ["ne"], templateKey: "clear-cue", ttlSeconds: 30 }), { code: "INVALID_COMMAND" });
  await assert.rejects(tools.stage_link_order.call({ path: ["foreign"], templateKey: "clear-cue" }), { code: "CAPTAIN_PATTERN_AUTHORITY" });
  await assert.rejects(tools.stage_link_order.call({ path: ["ne"], templateKey: "cue", cueRef: "not-delivered" }), { code: "CAPTAIN_PATTERN_AUTHORITY" });
  const bridge = await require("../officer-acp.cjs").serveTools(tools, AbortSignal.timeout(10000), 3);
  t.after(() => bridge.close());
  const toolCall = async (name, args) => {
    const response = await fetch(bridge.config.url, { method: "POST",
      headers: { "Content-Type": "application/json", ...bridge.config.headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    const { result } = await response.json();
    return JSON.parse(result.content[0].text);
  };
  await toolCall("stage_link_order", { path: ["ne"], templateKey: "clear-cue", ttlSeconds: 30 });
  const staged = await toolCall("stage_link_order", { path: ["ne"], templateKey: "clear-cue" });
  assert.equal(staged.executed, false);
  t.diagnostic(`stage_link_order: ${bytes(staged)} bytes`);
  assert.throws(decision, { code: "CAPTAIN_RESPONSE" });
  assert.equal((await toolCall("stage_link_order", { path: ["nw"], templateKey: "clear-cue" })).code, "CAPTAIN_TOOL_BUDGET");
  await toolCall("submit_decision", { reason: "Stop cueing the northeast slot." });
  const human = { instanceId: 1, issuerHull: lead.id, recipientPath: ["ne"], template: "clear-cue", ttlSeconds: 30 };
  assert.deepEqual(decision().orders.patternDirectives, [human]);
  const copy = S.clone(w);
  Links.commander(copy, S, "a", [human], true);
  Links.directives(w, S, "a", decision().orders.patternDirectives, { captain: true, apply: true });
  assert.deepEqual(w.patterns.instances[0].links.grants, copy.patterns.instances[0].links.grants);
  assert.ok(w.patterns.instances[0].links.grants.some(g => g.seq === 1), "parity must include a queued directive");
});

test("two persistent scripted commanders pin isolated pattern revisions in a seeded SYSTEM skirmish", { timeout: 180000 }, async t => {
  const dir = await directory(t, false), logDir = path.join(dir, "logs");
  const sideKeys = ["a", "b"], profiles = [], saved = {}, records = {}, calls = [];
  const runtimes = {};
  let server, journaledSeal, orderWritesA = 0;
  t.after(async () => {
    try {
      for (const runtime of Object.values(runtimes)) await runtime.close();
      await server?.shutdown();
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
  for (const side of sideKeys) {
    const profile = { directory: path.join(dir, `library-${side}`), readCapability: crypto.randomBytes(24).toString("base64url"),
      workshopCapability: crypto.randomBytes(24).toString("base64url") };
    profiles.push(profile);
    const library = createLibrary(profile.directory), writer = libraryPatterns({ library, writable: true });
    const bundle = F.linkedBundle();
    const formation = bundle.nodes[0].formations[0];
    formation.frame = { kind: "bodyNormal", bodyInput: "site" };
    formation.slots.forEach((slot, i) => { slot.forwardKm = 30 + i * 5; slot.lateralKm = (i - 1.5) * 10; });
    if (side === "b") {
      bundle.nodes[0].members[0].required = false;
      bundle.nodes[0].recall.beforeLeadFlight = "recall";
    }
    bundle.title = `Private ${side} screen`;
    const initial = await writer.save_pattern.call({ expectedRevision: 0, bundle });
    saved[side] = side === "a" ? initial : await libraryPatterns({ library, writable: true, editId: initial.id }).save_pattern.call({
      expectedRevision: 1, bundle: { ...bundle, title: "Private b screen Mk II" },
    });
  }
  server = require("../game-server.cjs").createGameServer({ logDir,
    aiOpponent: { enabled: false }, liveReplay: { combatSummary: true },
    patterns: { profiles }, captainStrategy: { id: "counting", version: "1", capabilities: { choice: true },
      async decide(packet) { calls.push(packet.own.id); return { kind: "continue" }; } } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`, script = await (await fetch(url + "/system.html")).text();
  const token = JSON.parse(script.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]).token;
  const request = async (route, body, headers = {}) => {
    const response = await fetch(url + route, { headers: { "Content-Type": "application/json", ...headers },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) });
    const data = await response.json();
    assert.ok(response.ok, JSON.stringify(data));
    return data;
  };
  const made = await request("/api/system/matches", { scenario: "skirmish-v2", seed: 1573, patternSorties: true,
    controllers: { a: "external", b: "external" } }, { "X-Cbeams-Token": token });
  const route = `/api/system/matches/${made.matchId}`;
  const auth = side => ({ Authorization: `Bearer ${made.players[side].token}` });
  const Player = require("../system-acp-player.cjs");
  const { strategy, fleetFit } = require("./helpers/deployment-strategy.cjs");
  const ownFit = (side, bearing) => {
    const plan = F.deployment("a", bearing);
    plan.ships = plan.ships.map(({ systems, ...ship }) => ({ ...ship, id: ship.id.replace(/^a-/, `${side}-`) }));
    if (side === "b") {
      plan.ships[0].modules.sensor--;
      plan.ships[1].modules.drive += S.COSTS.sensor;
    }
    return plan;
  };
  for (const [i, side] of sideKeys.entries()) {
    const controller = path.join(dir, `controller-${side}`), credential = path.join(dir, `${side}.json`);
    const sessionId = `private-${side}`;
    await atomicJSON(credential, { url, matchId: made.matchId, ...made.players[side], patternReadCapability: profiles[i].readCapability });
    await Player.initialize({ dir: controller, playerFile: credential, model: "scripted", experiment: false });
    runtimes[side] = Player.playerRuntime(controller, { async request(endpoint, options) {
      if (side !== "a" || !endpoint.endsWith(`${route}/orders`)) return fetch(endpoint, options);
      if (++orderWritesA !== 1) return fetch(endpoint, options);
      journaledSeal = (await readJSON(path.join(controller, "state.json"))).pending;
      assert.deepEqual(journaledSeal.body, JSON.parse(options.body));
      assert.ok(journaledSeal.body.command.patternDetach);
      const response = await fetch(endpoint, options);
      assert.ok(response.ok);
      await response.body.cancel();
      throw new DOMException("Test lost the accepted seal response.", "TimeoutError");
    }, provider: { async run({ tools }) {
      const { snapshotId } = await tools.situation.call({});
      const bound = draftId => ({ snapshotId, draftId });
      assert.equal(tools.save_pattern, undefined, "a commander never has workshop write authority");
      const list = await tools.list_patterns.call({});
      assert.deepEqual(list.rows, [saved[side]]);
      if (tools.assemble) {
        await strategy(tools);
        const view = await readJSON(path.join(controller, "observation.json"));
        const draft = await tools.assemble.call({ snapshotId, action: "fit", plan: ownFit(side, view.arrival.bearing) });
        assert.equal((await tools.validate_draft.call(bound(draft.draftId))).valid, true);
        await fleetFit(tools, draft);
        await tools.seal_draft.call(bound(draft.draftId));
        return { metadata: { sessionId } };
      }
      const view = await readJSON(path.join(controller, "observation.json"));
      if (view.patternInstances?.length) {
        const index = await tools.inspect.call({ kind: "pattern", facet: "state" });
        const instance = index.data.rows[0];
        const slots = await tools.inspect.call({ kind: "pattern", id: instance.id, facet: "slots" });
        const recall = await tools.inspect.call({ kind: "pattern", id: instance.id, facet: "recall" });
        assert.equal(slots.data.rows.length, side === "a" ? 4 : 3);
        assert.equal(recall.data.leadId, `${side}-0`);
        await assert.rejects(tools.inspect.call({ kind: "pattern", id: "999", facet: "state" }), e =>
          e.issues[0].code === "PATTERN_INSTANCE");
        const independent = side === "b" ? [`${side}-0`, ...view.own.filter(s => s.pattern).map(s => s.id)] : [];
        const draft = await tools.orders.call({ snapshotId, stage: true, changes: [
          { hulls: view.own.filter(s => s.editable && !independent.includes(s.id)).map(s => s.id), actions: [{ action: "continue" }] },
          ...(independent.length ? [{ hulls: independent, actions: [{ action: "burn", heading: 0, power: .01, duration: 120 }] }] : []),
        ] });
        const staged = await tools.stage_pattern.call({ ...bound(draft.draftId), instanceId: Number(instance.id),
          action: side === "a" ? "recall" : "release" });
        if (side === "a") assert.equal(staged.forecast?.action, "recall");
        Object.assign(records[side], { patternState: bytes(index), patternSlots: bytes(slots), patternRecall: bytes(recall),
          [side === "a" ? "stageRecall" : "stageRelease"]: bytes(staged) });
        assert.ok(staged.validationRequired);
        assert.equal((await tools.validate_draft.call(bound(draft.draftId))).valid, true);
        await tools.seal_draft.call({ ...bound(draft.draftId), hash: staged.hash, hypothesesStill: true });
        return { metadata: { sessionId } };
      }
      const hold = { action: "hold", purpose: "Reserve hulls retain their starting roles; reconsider after station transit.", untilTurn: view.turn + 1 };
      const draft = await tools.orders.call({ snapshotId, stage: true, changes: [{
        hulls: view.own.filter(hull => hull.editable).map(hull => hull.id), actions: [hold],
      }] });
      const choice = { ...bound(draft.draftId), shipId: `${side}-0`, patternId: saved[side].id, revision: saved[side].rev,
        inputs: [{ key: "site", bodyId: view.arrival.placement.bodyId }] };
      const other = side === "a" ? "b" : "a";
      await assert.rejects(tools.preview_pattern.call({ ...choice, patternId: saved[other].id, revision: saved[other].rev }),
        { code: "PATTERN_NOT_FOUND" });
      await assert.rejects(tools.preview_pattern.call({ ...choice, shipId: `${other}-0` }), { code: "PATTERN_BIND" });
      let preview = await tools.preview_pattern.call(choice);
      assert.ok(preview.proposalId && preview.costs.leadAfter.mass < preview.costs.leadBefore.mass, JSON.stringify(preview));
      assert.ok(bytes(preview) < 4096);
      records[side] = { list: bytes(list), preview: bytes(preview) };
      if (side === "a") {
        const previous = preview.proposalId;
        preview = await tools.preview_pattern.call(choice);
        await assert.rejects(tools.stage_pattern.call({ ...bound(draft.draftId), proposalId: previous }), { code: "PATTERN_STALE" });
      } else {
        assert.deepEqual(preview.acceptOmitted, ["ne"]);
        await assert.rejects(tools.stage_pattern.call({ ...bound(draft.draftId), proposalId: preview.proposalId }),
          { code: "PATTERN_OMISSIONS" });
      }
      const unrelated = view.own.find(hull => hull.editable && hull.id !== choice.shipId).id;
      const edit = (id, action) => tools.orders.call({ ...bound(draft.draftId), stage: true,
        changes: [{ hulls: [id], actions: [action] }] });
      if (side === "a") await edit(unrelated, { ...hold, purpose: "Reserve until the carrier launches." });
      const forecastSlot = side === "a" ? "ne" : "nw";
      const detail = await tools.preview_pattern.call({ ...bound(draft.draftId), proposalId: preview.proposalId, forecastSlot });
      assert.equal(detail.shipId, `${side}-picket-1`);
      records[side].slotForecast = bytes(detail);
      let stage = await tools.stage_pattern.call({ ...bound(draft.draftId), proposalId: preview.proposalId,
        acceptOmitted: preview.acceptOmitted });
      assert.equal(stage.validationRequired, true);
      await assert.rejects(tools.seal_draft.call(bound(draft.draftId)), { code: "INVALID_COMMAND" });
      if (side === "a") {
        const brief = { action: "captain", program: { briefing: "Watch the carrier, protect the rendezvous and withdraw if damaged." } };
        assert.equal((await edit(unrelated, brief)).unstagedPattern, undefined);
        assert.equal((await tools.validate_draft.call(bound(draft.draftId))).valid, true);
        assert.equal((await edit(choice.shipId, brief)).unstagedPattern.kind, "sortie");
        const read = await tools.read_draft.call({ draftId: draft.draftId, facet: "input" });
        assert.equal(read.input.command.patternDetach, undefined);
        await assert.rejects(tools.stage_pattern.call({ ...bound(draft.draftId), proposalId: preview.proposalId }),
          { code: "PATTERN_STALE" });
        preview = await tools.preview_pattern.call(choice);
        stage = await tools.stage_pattern.call({ ...bound(draft.draftId), proposalId: preview.proposalId });
      }
      assert.equal((await tools.validate_draft.call(bound(draft.draftId))).valid, true);
      const result = await tools.seal_draft.call({ ...bound(draft.draftId), hash: stage.hash,
        ...(side === "a" ? { briefAll: "Watch the approach and cover the sortie. Withdraw if damaged.",
          hold: [{ shipIds: [unrelated], purpose: "Cover the carrier while the slots deploy.", untilTurn: view.turn + 1 }] } : {}),
        hypotheses: [{ claim: "The opposing task group may approach from the public sector." }] });
      records[side].stage = bytes(stage);
      assert.equal(result.accepted, true);
      if (side === "a") {
        assert.equal(result.submission.reconciled, true);
        assert.equal(result.acceptedReceipt.hash, journaledSeal.hash);
      }
      return { metadata: { sessionId } };
    } } });
  }
  for (const iteration of [0, 1, 2]) {
    for (const side of sideKeys) {
      const state = await runtimes[side].step();
      assert.equal(state.lastError, null, JSON.stringify(state.lastError));
      assert.equal(state.metrics.deployments, 1);
      assert.equal(state.metrics.decisions || 0, iteration);
    }
    if (!iteration) continue;
    for (const side of sideKeys) {
      let view;
      const deadline = Date.now() + 70000;
      do {
        view = await request(route, null, auth(side));
        if (view.operatorPaused) break;
        if (view.turn >= iteration && !view.resolving && view.saved) break;
        await require("node:timers/promises").setTimeout(40);
      } while (Date.now() < deadline);
      assert.ok(view.turn >= iteration && view.saved && !view.operatorPaused && !view.resolving &&
        view.turnReport?.endTime > view.turnReport?.startTime,
        JSON.stringify({ turn: view.turn, time: view.time, submitted: view.submitted, resolving: view.resolving, failure: view.transitionFailure }));
      if (iteration === 1) {
        assert.equal(view.patternInstances?.[0]?.title, saved[side].title);
        const children = view.own.filter(ship => ship.pattern);
        assert.equal(children.length, side === "a" ? 4 : 3);
        assert.ok(children.every(ship => ship.officerRouting?.mode === "deterministic-only"),
          JSON.stringify(children.map(({ id, pattern, officerRouting }) => ({ id, pattern, officerRouting }))));
      } else if (side === "b") {
        const assigned = view.own.filter(ship => ship.id === "b-0" || ship.pattern);
        assert.equal(assigned.length, 4);
        assert.ok(assigned.every(ship => ship.flight.mode === "burn" && !ship.docking));
        assert.ok(view.patternInstances[0].slots.every(slot => slot.status === "detachedIndependent"));
        assert.equal(view.patternInstances[0].departureGate, undefined);
      }
    }
  }
  assert.equal(orderWritesA, 2, "one mutation per sealed turn, including the lost-response turn");
  assert.ok(calls.every(id => !id.includes("-picket-")), `Unexpected child model calls: ${calls.join(", ")}`);
  assert.equal(saved.a.rev, 1);
  assert.equal(saved.b.rev, 2);
  t.diagnostic(`encoded bytes: ${JSON.stringify(records)}`);
  await server.waitForLiveReplay();
  const replay = await request(`/api/replays/${made.matchId}`, null, { "X-Cbeams-Token": token });
  assert.equal(replay.index.capture.mode, "live");
  for (const side of sideKeys) {
    const frames = await request(`/api/replays/${made.matchId}/chunks/${side}/0`, null, { "X-Cbeams-Token": token });
    assert.ok(frames.length && frames.every(frame => frame.ships.every(ship => ship.side === side)));
    assert.ok(frames.every((frame, i) => i === 0 || frame.time >= frames[i - 1].time));
  }
});

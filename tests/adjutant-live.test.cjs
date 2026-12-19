"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { createGameServer } = require("../game-server.cjs");
const { events } = require("./helpers/adjutant-stream.cjs");
const Live = require("../adjutant-live.cjs");
const Client = require("../adjutant-live.js");

const offer = "v=0\r\ns=browser-offer\r\n";
const answer = { session: { id: "live-test" }, transport: { type: "webrtc", sdp: "v=0\r\ns=voice-answer\r\n" } };
const mockAnswer = () => Response.json(answer, { status: 201 });
const missing = path.resolve(".test-work", "never-created-live-config.json");

function useEnv(t, values) {
  const set = (key, value) => value === undefined ? delete process.env[key] : process.env[key] = value;
  for (const [key, value] of Object.entries(values)) {
    const before = process.env[key];
    t.after(() => set(key, before));
    set(key, value);
  }
}

test("Live configuration resolves each credential source without publishing the key", async t => {
  useEnv(t, { OPENAI_API_KEY: undefined, CBEAMS_ADJUTANT_LIVE_MODEL: undefined });
  const dir = path.resolve(".test-work", `adjutant-live-config-${randomUUID()}`);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(dir, { recursive: true });
  const configPath = path.join(dir, "openai.json"), options = { live: { configPath } };
  assert.equal(Live.liveCapability(options).liveAvailable, false);
  await fs.writeFile(configPath, "{invalid JSON", { mode: 0o600 });
  assert.equal(Live.liveCapability(options).liveAvailable, false);
  await fs.writeFile(configPath, JSON.stringify({ apiKey: "file-key", model: "file-model", voice: "willow" }));
  assert.deepEqual(Live.resolveLiveConfig(options), { apiKey: "file-key", model: "file-model", voice: "willow" });
  process.env.OPENAI_API_KEY = "env-key";
  process.env.CBEAMS_ADJUTANT_LIVE_MODEL = "env-model";
  assert.deepEqual(Live.resolveLiveConfig(options), { apiKey: "env-key", model: "env-model", voice: "willow" });
  assert.deepEqual(Live.resolveLiveConfig({ live: { configPath, apiKey: "option-key", voice: "invalid" } }),
    { apiKey: "option-key", model: "env-model", voice: "marin" });
  assert.deepEqual(Live.liveCapability(options), { liveAvailable: true, liveModel: "env-model",
    liveVoice: "willow", liveVoices: Live.LIVE_VOICES });
  assert.equal(Live.liveCapability({ live: false }).liveAvailable, false);
  assert.equal(Live.liveCapability({ ...options, disabled: true }).liveAvailable, false);
  assert.deepEqual(Client.voices, Live.LIVE_VOICES);
});

test("the session input preserves recent role order within the history and context budgets", () => {
  const history = Array.from({ length: 14 }, (_, i) =>
    ({ role: i % 2 ? "adjutant" : "admiral", text: ` message-${i}\u0000 ` }));
  history[3].role = "developer";
  const input = Live.buildInitialInput({ history, contextSummary: "Turn 3" });
  assert.equal(input.length, 12);
  assert.deepEqual(input[0], { type: "message", role: "user", content: [{ type: "input_text", text: "message-2" }] });
  assert.deepEqual(input.at(-2), { type: "message", role: "assistant", content: [{ type: "output_text", text: "message-13" }] });
  assert.deepEqual(input.at(-1), { type: "message", role: "developer", content: [{ type: "input_text", text: "Turn 3" }] });
  const [message, context] = Live.buildInitialInput({
    history: [{ role: "admiral", text: "x".repeat(5999) + "📻more" }], contextSummary: "c".repeat(601),
  });
  assert.equal(message.content[0].text.length, 5999);
  assert.equal(context.content[0].text.length, 600);
});

test("session creation forwards the WebRTC client-delegation contract and redacts upstream failures", async t => {
  useEnv(t, { CBEAMS_ADJUTANT_LIVE_MODEL: undefined });
  let upstream;
  const options = { live: { apiKey: "private-key", configPath: missing, fetchImpl: async (url, init) => {
    upstream = { url, ...init, body: JSON.parse(init.body) };
    return mockAnswer();
  } } };
  const signal = new AbortController().signal;
  assert.deepEqual(await Live.createLiveSession({ sdp: offer, voice: "pearl", contextSummary: "Planning", options, signal }),
    { ...answer, model: "gpt-live-1.2", voice: "pearl" });
  assert.equal(upstream.url, "https://api.openai.com/v1/live/sessions");
  assert.equal(upstream.method, "POST");
  assert.deepEqual(upstream.headers, { Authorization: "Bearer private-key", "Content-Type": "application/json" });
  assert.deepEqual(upstream.body.transport, { type: "webrtc", sdp: offer });
  const { session } = upstream.body;
  assert.equal(session.model, "gpt-live-1.2");
  assert.deepEqual(session.audio, { output: { voice: "pearl" } });
  assert.deepEqual(session.delegation, { type: "client" });
  assert.ok(session.instructions.includes("Delegation policy:"));
  assert.equal(session.input[0].content[0].text, "Planning");

  for (const sdp of [undefined, " \r\n ", 123, "日".repeat(23000)])
    await assert.rejects(Live.createLiveSession({ sdp, options }), { status: 400, code: "ADJUTANT_LIVE_SDP" });
  await assert.rejects(Live.createLiveSession({ sdp: offer, voice: "unknown", options }), { status: 400, code: "ADJUTANT_LIVE_VOICE" });
  const create = fetchImpl => Live.createLiveSession({ sdp: offer, options: { ...options, fetchImpl } });
  for (const [status, mapped] of [[401, 502], [400, 400], [429, 429], [500, 502]])
    await assert.rejects(create(async () => Response.json({ error: { message: "private-key" } }, { status })),
      error => error.status === mapped && error.code === "ADJUTANT_LIVE_UPSTREAM" && !error.message.includes("private-key"));
  await assert.rejects(create(async () => { throw new Error("private-key"); }),
    { status: 502, code: "ADJUTANT_LIVE_UPSTREAM", message: "Could not connect to the Live voice provider." });
  await assert.rejects(create(async () => Response.json({ session: { id: "invalid" } })),
    { status: 502, code: "ADJUTANT_LIVE_UPSTREAM" });
});

test("the game server issues Live sessions only for an authorized human match perspective", async t => {
  useEnv(t, { CBEAMS_ADJUTANT: undefined, CBEAMS_ADJUTANT_LIVE_MODEL: undefined });
  const logDir = path.resolve(".test-work", `adjutant-live-route-${randomUUID()}`);
  let posted = 0;
  const server = createGameServer({ logDir, liveReplay: false, adjutant: {
    live: { apiKey: "private-key", configPath: missing, fetchImpl: async () => { posted++; return mockAnswer(); } },
    capability: async () => ({ available: true }), chat: async () => assert.fail("not a chat request"),
    reset() {}, synthesizeSpeech() {},
  } });
  t.after(async () => {
    try { await server.shutdown(); }
    finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0);
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (url, body, headers = {}) => fetch(base + url, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  const status = async () => (await fetch(`${base}/api/adjutant/status`)).json();
  const capability = await status();
  assert.equal(capability.liveAvailable, true);
  assert.equal(capability.liveModel, "gpt-live-1.2");
  assert.equal(capability.liveVoice, "marin");
  assert.deepEqual(capability.liveVoices, Live.LIVE_VOICES);
  assert.ok(!JSON.stringify(capability).includes("private-key"));
  const page = await (await fetch(`${base}/system.html`)).text();
  const asset = /src="(\/build\/[a-f0-9]{64}\/adjutant-live.js)"/.exec(page)?.[1];
  assert.ok(asset);
  assert.equal((await fetch(base + asset)).status, 200);
  const made = await post("/api/system/matches", { budget: 75, controllers: { a: "external", b: "external" } },
    { "X-Cbeams-Token": server.operatorToken });
  assert.equal(made.status, 201);
  const { matchId, players } = await made.json();
  const route = `/api/system/matches/${matchId}/adjutant/live/session`, player = { Authorization: `Bearer ${players.a.token}` };
  for (const headers of [{}, { Authorization: "Bearer wrong" }, { ...player, Origin: "https://foreign.example" }]) {
    const rejected = await post(route, { sdp: offer }, headers);
    assert.equal(rejected.status, 403);
  }
  const invalid = await post(route, { sdp: " " }, player);
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).code, "ADJUTANT_LIVE_SDP");
  assert.equal((await post(route, { sdp: offer, history: " ".repeat(96 * 1024) }, player)).status, 413);
  assert.equal(posted, 0);
  const started = await post(route, { sdp: offer }, player);
  assert.equal(started.status, 201);
  assert.deepEqual(await started.json(), { ...answer, model: "gpt-live-1.2", voice: "marin" });
  assert.equal(posted, 1);
  process.env.CBEAMS_ADJUTANT = "0";
  assert.equal((await status()).liveAvailable, false);
  const disabled = await post(route, { sdp: offer }, player);
  assert.equal(disabled.status, 503);
  assert.equal((await disabled.json()).code, "ADJUTANT_DISABLED");
  assert.equal(posted, 1);
});

function browser() {
  const track = { enabled: true, stop() { this.stopped = true; } };
  const audio = { async play() { this.playing = true; }, pause() { this.playing = false; } };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const frames = [];
  class Channel extends EventTarget {
    readyState = "connecting";
    send(data) { assert.equal(this.readyState, "open"); frames.push(JSON.parse(data)); }
    close() { this.readyState = "closed"; this.dispatchEvent(new Event("close")); }
    receive(event) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) })); }
  }
  const channel = new Channel(), remoteReady = Promise.withResolvers();
  let peer;
  class Peer extends EventTarget {
    constructor() { super(); peer = this; }
    addTrack(nextTrack, nextStream) { assert.equal(nextTrack, track); assert.equal(nextStream, stream); }
    createDataChannel(label) { assert.equal(label, "oai-events"); return channel; }
    async createOffer() { return { type: "offer", sdp: offer }; }
    async setLocalDescription(description) { this.localDescription = description; this.iceGatheringState = "complete"; }
    async setRemoteDescription(description) { this.remoteDescription = description; channel.readyState = "open"; remoteReady.resolve(); }
    close() { this.closed = true; }
  }
  const environment = { RTCPeerConnection: Peer, navigator: { mediaDevices: {
    async getUserMedia(constraints) {
      assert.deepEqual(constraints, { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      return stream;
    },
  } }, document: { createElement(name) { assert.equal(name, "audio"); return audio; } } };
  return { environment, track, stream, audio, channel, frames, remote: remoteReady.promise, get peer() { return peer; } };
}

test("the browser delegates buffered voice and supersedes pending work without stale commentary", async t => {
  const rtc = browser(), states = [], transcripts = [], delegated = [], interrupted = [], commentary = [];
  const firstStarted = Promise.withResolvers(), firstReply = Promise.withResolvers(), secondReply = Promise.withResolvers();
  const spoke = Promise.withResolvers();
  const link = Client.create({
    environment: rtc.environment, delegationDebounceMs: 5,
    fetchSession: async (body, { signal }) => {
      assert.equal(signal.aborted, false);
      assert.deepEqual(body, { sdp: offer, voice: "vesper", contextSummary: "Planning", history: [] });
      return { ...answer, model: "gpt-live-1.2" };
    },
    onState: (state, detail) => states.push({ state, detail }),
    onTranscript: event => transcripts.push(event),
    onCommentary: event => { commentary.push(event); spoke.resolve(event); },
    onError: error => assert.fail(error.message),
    delegate: task => {
      delegated.push(task);
      if (task.delegationId === "first") { firstStarted.resolve(); return firstReply.promise; }
      return secondReply.promise;
    },
    interruptDelegate: id => interrupted.push(id),
    getVolume: () => .65,
  });
  t.after(() => link.stop({ immediate: true }));
  const starting = link.start({ voice: "vesper", contextSummary: "Planning", history: [] });
  await rtc.remote;
  assert.equal(link.state, "connecting");
  assert.equal(rtc.audio.autoplay, true);
  assert.equal(rtc.audio.volume, .65);
  const remoteStream = {};
  rtc.peer.dispatchEvent(Object.assign(new Event("track"), { streams: [remoteStream] }));
  assert.equal(rtc.audio.srcObject, remoteStream);
  assert.equal(rtc.audio.playing, true);
  assert.deepEqual(rtc.peer.remoteDescription, { type: "answer", sdp: answer.transport.sdp });
  assert.deepEqual(rtc.frames, []);
  link.sendThinking("Turn two");
  rtc.channel.receive({ type: "session.started" });
  assert.equal(await starting, true);
  assert.equal(link.state, "live");
  const input = (delta, start_ms, end_ms) => rtc.channel.receive({ type: "session.input_transcript.delta", delta, start_ms, end_ms });
  const delegate = (id, offset_ms) => rtc.channel.receive({ type: "session.delegation.created", offset_ms, delegation: { id } });
  input("Check ", 10, 20);
  delegate("first", 30);
  input("fleet.", 20, 31);
  await firstStarted.promise;
  input("No, check relics.", 50, 60);
  delegate("second", 40);
  delegate("second", 40);
  assert.equal(delegated[0].signal.aborted, true);
  assert.deepEqual(interrupted, ["first"]);
  firstReply.resolve({ status: "ok", reply: "Stale result" });
  secondReply.resolve({ status: "ok", spokenText: "**Relics reported.**", reply: "Not the speech text." });
  assert.deepEqual(await spoke.promise, { delegationId: "second", content: "Relics reported." });
  assert.deepEqual(delegated.map(({ delegationId, message }) => [delegationId, message]),
    [["first", "Check fleet."], ["second", "No, check relics."]]);
  rtc.channel.receive({ type: "session.output_transcript.delta", delta: "Copy.", start_ms: 70, end_ms: 80 });
  assert.deepEqual(transcripts.at(-1), { role: "adjutant", delta: "Copy.", start_ms: 70, end_ms: 80 });
  assert.deepEqual(commentary, [{ delegationId: "second", content: "Relics reported." }]);
  assert.deepEqual(rtc.frames.find(event => event.type === "session.commentary.append"),
    { type: "session.commentary.append", event_id: "cbeams-2", delegation_id: "second", content: "Relics reported." });
  link.sendThinking("Layer one");
  assert.deepEqual(rtc.frames.filter(event => event.type === "session.thinking.append").map(event => event.content), ["Turn two", "Layer one"]);
  link.setMicMuted(true); assert.equal(rtc.track.enabled, false);
  link.setMicMuted(false); assert.equal(rtc.track.enabled, true);
  assert.deepEqual(rtc.frames.slice(-2).map(event => event.type), ["session.input_audio.mute", "session.input_audio.unmute"]);
  link.setOutputAudio({ volume: .2, muted: true });
  assert.equal(rtc.audio.muted, true); assert.equal(rtc.audio.volume, .2);
  const closed = link.stop();
  assert.deepEqual(rtc.frames.at(-1), { type: "session.close" });
  assert.equal(link.state, "closing");
  assert.equal(rtc.track.stopped, true);
  rtc.channel.receive({ type: "session.closed", usage: { seconds: 10 } });
  await closed;
  assert.deepEqual(states.map(row => row.state), ["connecting", "live", "closing", "idle"]);
  assert.deepEqual(states.at(-1).detail, { usage: { seconds: 10 } });
  assert.equal(rtc.channel.readyState, "closed");
  assert.equal(rtc.peer.closed, true);
  assert.equal(rtc.audio.srcObject, null);
});

test("stopping while microphone permission is pending releases late tracks without opening a session", async () => {
  const rtc = browser(), permission = Promise.withResolvers();
  rtc.environment.navigator.mediaDevices.getUserMedia = () => permission.promise;
  const link = Client.create({ environment: rtc.environment, fetchSession: () => assert.fail("unexpected session") });
  const start = link.start();
  await link.stop();
  permission.resolve(rtc.stream);
  assert.equal(await start, false);
  assert.equal(rtc.track.stopped, true);
  assert.equal(link.state, "idle");
});

async function openIdleTestLink(t, options = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const rtc = browser(), states = [];
  const link = Client.create({
    environment: rtc.environment, fetchSession: async () => answer, idleTimeoutMs: 100,
    onState: (state, details) => states.push({ state, details }), ...options,
  });
  t.after(() => link.stop({ immediate: true }));
  const started = link.start();
  await rtc.remote;
  rtc.channel.receive({ type: "session.started" });
  assert.equal(await started, true);
  return { link, rtc, states, tick: ms => t.mock.timers.tick(ms) };
}

test("transcripts and typed activity reset the Live deadline and the server close preserves its reason", async t => {
  const { link, rtc, states, tick } = await openIdleTestLink(t);
  for (const role of ["input", "output"]) {
    tick(99);
    assert.equal(link.state, "live");
    rtc.channel.receive({ type: `session.${role}_transcript.delta`, delta: "Copy.", start_ms: 20 });
  }
  tick(99);
  assert.equal(link.state, "live");
  link.touchActivity();
  tick(99);
  assert.equal(link.state, "live");
  tick(1);
  assert.equal(link.state, "closing");
  assert.equal(rtc.track.stopped, true);
  assert.deepEqual(rtc.frames.at(-1), { type: "session.close" });
  rtc.channel.receive({ type: "session.closed", usage: { seconds: 1 } });
  assert.deepEqual(states.at(-1), { state: "idle", details: { reason: "idle", usage: { seconds: 1 } } });
});

test("Live waits through delegation debounce and work and restarts the deadline after commentary", async t => {
  const started = Promise.withResolvers(), reply = Promise.withResolvers(), spoke = Promise.withResolvers();
  const { link, rtc, states, tick } = await openIdleTestLink(t, {
    delegationDebounceMs: 150, onCommentary: spoke.resolve,
    delegate: () => { started.resolve(); return reply.promise; },
  });
  rtc.channel.receive({ type: "session.input_transcript.delta", delta: "Check fleet.", start_ms: 20 });
  rtc.channel.receive({ type: "session.delegation.created", offset_ms: 25, delegation: { id: "idle-check" } });
  tick(120);
  assert.equal(link.state, "live");
  tick(30);
  await started.promise;
  tick(300);
  assert.equal(link.state, "live");
  reply.resolve({ status: "ok", reply: "Fleet checked." });
  await spoke.promise;
  tick(99);
  assert.equal(link.state, "live");
  tick(1);
  assert.equal(link.state, "closing");
  tick(4000);
  assert.deepEqual(states.at(-1), { state: "idle", details: { reason: "idle" } });
});

test("Live defers its timeout during busy typed requests", async t => {
  let busy = true;
  const { link, tick } = await openIdleTestLink(t, { isBusy: () => busy });
  tick(100);
  assert.equal(link.state, "live");
  busy = false;
  tick(99);
  assert.equal(link.state, "live");
  tick(1);
  assert.equal(link.state, "closing");
});

test("nonpositive and nonfinite timeouts disable Live inactivity handling", async t => {
  for (const idleTimeoutMs of [0, -1, Infinity, NaN]) await t.test(String(idleTimeoutMs), async t => {
    const { link, tick } = await openIdleTestLink(t, { idleTimeoutMs });
    link.touchActivity();
    tick(600_000);
    assert.equal(link.state, "live");
  });
});

test("live Copilot streams fleet tools and keeps its session after Stop", {
  skip: process.env.LIVE_ADJUTANT !== "1" && "Set LIVE_ADJUTANT=1 to run against the live Copilot endpoint",
  timeout: 240000,
}, async t => {
  const enabled = process.env.CBEAMS_ADJUTANT;
  process.env.CBEAMS_ADJUTANT = "1";
  const logDir = path.resolve(".test-work", `adjutant-live-${randomUUID()}`);
  const server = createGameServer({ logDir, liveReplay: false });
  t.after(async () => {
    try { await server.shutdown(); }
    finally {
      if (enabled === undefined) delete process.env.CBEAMS_ADJUTANT;
      else process.env.CBEAMS_ADJUTANT = enabled;
      await fs.rm(logDir, { recursive: true, force: true });
    }
  });
  server.listen(0);
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const status = await (await fetch(`${base}/adjutant/status`, { signal: AbortSignal.timeout(20000) })).json();
  assert.equal(status.available, true, status.reason);
  const post = (url, headers, body, accept = "application/json", timeout = 135000) => fetch(`${base}${url}`, {
    method: "POST", headers: { ...headers, "Content-Type": "application/json", Accept: accept },
    body: JSON.stringify(body), signal: AbortSignal.timeout(timeout),
  });
  const created = await post("/system/matches", { "X-Cbeams-Token": server.operatorToken }, { preset: "drill-captains-ai-v1" });
  assert.equal(created.status, 201);
  const { matchId, players } = await created.json();
  const player = { Authorization: `Bearer ${players.a.token}` }, route = `/system/matches/${matchId}/adjutant`;
  const chat = async message => {
    const response = await post(`${route}/chat`, player, { message }, "text/event-stream");
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^text\/event-stream/);
    return response;
  };
  const collect = async (message, visit) => {
    const frames = [];
    for await (const frame of events(await chat(message))) {
      assert.notEqual(frame.type, "error", frame.data.error);
      frames.push(frame);
      await visit?.(frame);
    }
    assert.equal(frames.at(-1)?.type, "done");
    return frames;
  };
  const tag = `CIC-${randomUUID().slice(0, 8)}`;
  const first = await collect(`Remember the radio tag ${tag} for this conversation. Use inspect_situation with facet fleet, ` +
    "then name our ships in a short fleet report.");
  for (const type of ["tool_start", "tool_end", "delta", "done"])
    assert.ok(first.some(frame => frame.type === type), `expected live ${type}`);
  assert.equal(first.at(-1).data.status, "ok");
  assert.ok(first.at(-1).data.toolCalls.some(call => call.name === "inspect_situation" && call.ok));
  const sessionFile = path.join(logDir, "adjutant", matchId, "a", "session.json");
  const sessionId = async () => JSON.parse(await fs.readFile(sessionFile, "utf8")).sessionId;
  const original = await sessionId();
  assert.ok(original);

  let stopped = false;
  const interrupted = await collect("Without tools, write a long numbered list of 300 fictional radio call signs, one per line.", async frame => {
    if (frame.type !== "delta" || stopped) return;
    stopped = true;
    const response = await post(`${route}/interrupt`, player, {}, "application/json", 10000);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "interrupted" });
  });
  assert.ok(stopped);
  assert.equal(interrupted.at(-1).data.status, "interrupted");
  assert.ok(interrupted.some(frame => frame.type === "interrupted"));
  const followup = await collect("What radio tag did the Admiral give you earlier? Reply with that tag only.");
  assert.equal(followup.at(-1).data.status, "ok");
  assert.ok(followup.at(-1).data.reply.includes(tag), "the follow-up retains the same private conversation");
  assert.equal(await sessionId(), original);
});

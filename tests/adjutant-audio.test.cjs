"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { promises: fs } = require("node:fs");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { auditSpeechText, normalizeForSpeech, speechInput, createSpeechSynthesizer, renderSpeech, ttsAvailable } = require("../adjutant-audio.cjs");
const { lines } = require("../tools/generate-adjutant-audio.cjs");

test("live speech expands timestamps, units, and compact labels without changing natural prose", () => {
  const cases = [
    ["Fire/contact · T+53.5 s | [track] — EW & ROE (fallback reflex).",
      "Fire or contact, at 53.5 seconds, track, electronic warfare and rules of engagement, fallback reflex."],
    ["Contact reported T-12s. Burn at 0.6km/s² and 25 km/s. Error ±12 km.",
      "Contact reported 12 seconds ago. Burn at 0.6 kilometres per second squared and 25 kilometres per second. Error plus or minus 12 kilometres."],
    ["<Check> 45° and Δv (12-2000). Use 1–2 and report HP and SA.",
      "Check 45 degrees and delta-v, 12 to 2000. Use 1 to 2 and report hull points and situational awareness."],
    ["50/100 HP. Deploy 2 / 3 hulls at 10 m/s and/or use 1.5 m/s^2. Fire/contact watch.",
      "50 of 100 hull points. Deploy 2 of 3 hulls at 10 metres per second and or use 1.5 metres per second squared. Fire or contact watch."],
    ["Withdraw if HP < 5. Withdraw at >= 5 HP. Hold at <= 10 m/s and check HP > 3. <Plot> North -> east → south.",
      "Withdraw if hull points less than 5. Withdraw at least 5 hull points. Hold at most 10 metres per second and check hull points greater than 3. Plot North to east to south."],
    ["Hold position, then re-check. Keep the ship’s current course.", "Hold position, then re-check. Keep the ship’s current course."],
    ["# Orders\n- **Vanguard** burn at `25 km/s`.\n* __Skirmisher__ hold *position*.",
      "Orders Vanguard burn at 25 kilometres per second. Skirmisher hold position."],
    ["Contact 1-6 bearing 090°. Track 2-3, Group 1-2, Unit 1-4, Hull 1-2, Target 2-1, Signal 1-3, Alpha 1-6.",
      "Contact one six bearing 090 degrees. Track two three, Group one two, Unit one four, Hull one two, Target two one, Signal one three, Alpha one six."],
    ["Signal 60-120 seconds after launch. Hold for 1-6 turns.",
      "Signal 60 to 120 seconds after launch. Hold for 1 to 6 turns."],
  ];
  for (const [text, spoken] of cases) {
    assert.equal(normalizeForSpeech(text), spoken);
    assert.equal(normalizeForSpeech(spoken), spoken);
  }
});

test("the speech input limit also applies to the expanded provider text", () => {
  const atLimit = speechInput({ text: `${"A".repeat(1588)} HP` });
  assert.equal(atLimit.text.length, 1600);
  assert.throws(() => speechInput({ text: `${"A".repeat(1589)} HP` }), { code: "TTS_INPUT" });
  assert.throws(() => speechInput({ text: "EW ".repeat(400) }), { code: "TTS_INPUT" });
  assert.throws(() => speechInput({ text: "Ready.", chime: "true" }), { code: "TTS_INPUT" });
});

async function speechFixture(t, settings) {
  const scratchDir = path.resolve(__dirname, "../.test-work", `speech-${randomUUID()}`);
  await fs.mkdir(scratchDir, { recursive: true });
  const env = { PATH: scratchDir, HOME: scratchDir, AZURE_SPEECH_REGION: "", AZURE_SPEECH_KEY: "",
    CBEAMS_EDGE_TTS: path.join(scratchDir, "edge-tts"), CBEAMS_ADJUTANT_EDGE_TTS: "0",
    OPENAI_API_KEY: "", CBEAMS_ADJUTANT_ALLOW_MAC_SAY: "0", ...settings };
  const old = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(async () => {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(scratchDir, { recursive: true, force: true });
  });
  const program = `#!${process.execPath}\nconst fs = require("node:fs");\nconst args = process.argv.slice(2);\n`;
  await fs.writeFile(path.join(scratchDir, "ffmpeg"), program +
    `const source = fs.readFileSync(args[args.indexOf("-i") + 1], "utf8");
     process.stdout.write(Buffer.from(JSON.stringify({ source, chime: args.some(arg => arg.startsWith("aevalsrc=0.008")),
       radio: args.some(arg => arg.includes("[ku][g1]")) }).padEnd(1024)));`,
  { mode: 0o700 });
  await fs.writeFile(env.CBEAMS_EDGE_TTS, program +
    'fs.writeFileSync(args[args.indexOf("--write-media") + 1], "edge fixture");', { mode: 0o700 });
  return scratchDir;
}

test("Azure Speech is primary, uses escaped SSML, and falls back to Edge on provider failure", { skip: process.platform === "win32" }, async t => {
  const scratchDir = await speechFixture(t, { AZURE_SPEECH_REGION: "westus3", AZURE_SPEECH_KEY: "fixture-key" });

  const requests = [], providers = [];
  let send = () => new Response("azure fixture");
  t.mock.method(global, "fetch", async (url, opts) => { requests.push({ url, ...opts }); return send(opts); });
  const render = async (text, options) => JSON.parse((await renderSpeech(text, { scratchDir,
    onProvider: name => providers.push(name), ...options })).toString());
  assert.equal(await ttsAvailable(), true, "Azure alone provides speech availability");
  process.env.CBEAMS_ADJUTANT_EDGE_TTS = "1";
  assert.deepEqual(await render(`Hold & check <track> at "Cinder's edge".`, { chime: true }),
    { source: "azure fixture", chime: true, radio: false });
  assert.equal(requests[0].url, "https://westus3.tts.speech.microsoft.com/cognitiveservices/v1");
  assert.deepEqual(requests[0].headers, { "Ocp-Apim-Subscription-Key": "fixture-key", "Content-Type": "application/ssml+xml",
    "X-Microsoft-OutputFormat": "audio-24khz-96kbitrate-mono-mp3", "User-Agent": "cbeams-adjutant" });
  assert.match(requests[0].body, /<voice name="en-GB-SoniaNeural"><prosody rate="\+5%">Hold &amp; check &lt;track&gt; at &quot;Cinder&apos;s edge&quot;\.<\/prosody>/);
  assert.deepEqual(await render("Captain standing by.", { radio: true, voiceIndex: 1 }),
    { source: "azure fixture", chime: false, radio: true });
  assert.match(requests[1].body, /<voice name="en-GB-ThomasNeural"><prosody rate="\+2%" pitch="-2Hz">/);

  for (const failure of [() => new Response("quota", { status: 429 }), () => { throw new Error("offline"); },
    () => new Response(Buffer.alloc(1024 * 1024 + 1))]) {
    send = failure;
    assert.equal((await render("Fallback.")).source, "edge fixture");
  }
  const before = requests.length;
  assert.equal((await render("Pre-recorded.", { requireEdge: true })).source, "edge fixture");
  process.env.AZURE_SPEECH_REGION = "westus3/other";
  assert.equal((await render("Invalid region fallback.")).source, "edge fixture");
  assert.equal(requests.length, before, "invalid and Edge-only requests do not send the Azure credential");
  assert.deepEqual(providers, ["azure", "azure", "edge", "edge", "edge", "edge", "edge"]);

  process.env.AZURE_SPEECH_REGION = "westus3";
  const controller = new AbortController();
  let fetched;
  const ready = new Promise(resolve => { fetched = resolve; });
  send = ({ signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    fetched(signal);
  });
  const pending = render("Disconnect.", { signal: controller.signal }), fetchSignal = await ready;
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(fetchSignal.aborted, true);
  assert.equal(providers.length, 7, "an abort never starts the fallback provider");
});

test("OpenAI fallback uses Marin and an explicitly empty key disables the stored credential", { skip: process.platform === "win32" }, async t => {
  const scratchDir = await speechFixture(t);
  const configDir = path.join(scratchDir, ".cbeams");
  await fs.mkdir(configDir);
  await fs.writeFile(path.join(configDir, "openai.json"), JSON.stringify({ apiKey: "stored-fixture" }));
  const requests = [];
  t.mock.method(global, "fetch", async (url, opts) => {
    requests.push({ url, authorization: opts.headers.Authorization, ...JSON.parse(opts.body) });
    return new Response("openai fixture");
  });

  assert.equal(await ttsAvailable(), false);
  await assert.rejects(renderSpeech("Standing by.", { scratchDir }), { code: "TTS_UNAVAILABLE" });
  assert.equal(requests.length, 0);

  delete process.env.OPENAI_API_KEY;
  assert.equal(await ttsAvailable(), true);
  await renderSpeech("Standing by.", { scratchDir });
  process.env.OPENAI_API_KEY = "env-fixture";
  await renderSpeech("Captain standing by.", { scratchDir, radio: true, voiceIndex: 1 });
  assert.deepEqual(requests.map(({ url, authorization, model, voice }) => ({ url, authorization, model, voice })), [
    { url: "https://api.openai.com/v1/audio/speech", authorization: "Bearer stored-fixture", model: "gpt-4o-mini-tts", voice: "marin" },
    { url: "https://api.openai.com/v1/audio/speech", authorization: "Bearer env-fixture", model: "gpt-4o-mini-tts", voice: "onyx" },
  ]);
});

test("required OpenAI chat speech decodes the audio and rejects a paraphrased transcript", { skip: process.platform === "win32" }, async t => {
  const scratchDir = await speechFixture(t, { AZURE_SPEECH_REGION: "westus3", AZURE_SPEECH_KEY: "fixture-key",
    CBEAMS_ADJUTANT_EDGE_TTS: "1", OPENAI_API_KEY: "env-fixture" });
  const requests = [], providers = [];
  const text = "Fleet disposition confirmed, Admiral.";
  let transcript = "fleet disposition confirmed admiral";
  t.mock.method(global, "fetch", async (url, { method, body }) => {
    requests.push({ url, method, ...JSON.parse(body) });
    return Response.json({ choices: [{ message: { audio: { transcript, data: Buffer.from("chat MP3 fixture").toString("base64") } } }] });
  });
  const options = { scratchDir, requireOpenAI: true, openAIModel: "gpt-audio-1.5",
    onProvider: name => providers.push(name) };
  const bytes = await renderSpeech(text, options);
  assert.equal(JSON.parse(bytes.toString()).source, "chat MP3 fixture");
  const [{ messages, ...request }] = requests;
  assert.deepEqual(request, { url: "https://api.openai.com/v1/chat/completions", method: "POST",
    model: "gpt-audio-1.5", modalities: ["text", "audio"], audio: { voice: "marin", format: "mp3" } });
  assert.equal(messages[0].role, "system");
  assert.match(messages[0].content, /verbatim/);
  assert.deepEqual(messages[1], { role: "user", content: text });

  transcript = "The fleet is ready, Admiral.";
  await assert.rejects(renderSpeech(text, options), { code: "TTS_TRANSCRIPT_DRIFT", retryable: true });
  assert.deepEqual(providers, ["openai"]);
  assert.equal(requests.length, 2, "OpenAI-only rendering never calls another speech provider");
});

const tick = () => new Promise(resolve => setImmediate(resolve));
test("speech renders in FIFO order and frees slots for aborted queued and active requests", async () => {
  const renders = [], live = new Map(), active = new AbortController(), queued = new AbortController();
  const synth = createSpeechSynthesizer((text, { signal }) => new Promise((resolve, reject) => {
    renders.push(text);
    const abort = () => { live.delete(text); reject(signal.reason); };
    signal?.addEventListener("abort", abort, { once: true });
    live.set(text, () => { live.delete(text); signal?.removeEventListener("abort", abort); resolve(Buffer.from(text)); });
  }));
  const inputs = Array.from({ length: 20 }, (_, i) => ({ text: `Speech ${i}` }));
  const jobs = inputs.map((input, i) => synth(input, { signal: i === 1 ? active.signal : i === 4 ? queued.signal : undefined }));
  const cancelled = [assert.rejects(jobs[1], { name: "AbortError" }), assert.rejects(jobs[4], { name: "AbortError" })];
  await assert.rejects(synth({ text: "Overflow" }), { code: "TTS_BUSY" });
  assert.deepEqual(renders, inputs.slice(0, 4).map(input => input.text));
  queued.abort();
  const replacement = synth({ text: "Replacement" });
  active.abort();
  await Promise.all(cancelled);
  await tick();
  assert.equal(renders.at(-1), "Speech 5");
  assert.equal(live.size, 4);
  while (live.size) {
    for (const complete of live.values()) complete();
    await tick();
  }
  await Promise.all(jobs.filter((_, i) => i !== 1 && i !== 4).concat(replacement));
  assert.deepEqual(renders, inputs.filter((_, i) => i !== 4).map(input => input.text).concat("Replacement"));
});

test("speech cache keys normalized text and voice posture, and evicts least recent audio", async () => {
  const renders = [];
  const synth = createSpeechSynthesizer(async (text, { chime, radio }) => {
    renders.push({ text, chime, radio });
    return Buffer.from(text);
  });
  await synth({ text: "**Ready.**" });
  await synth({ text: "Ready.", chime: true });
  await synth({ text: "Ready.", role: "captain", shipId: "a-1", chime: true });
  await synth({ text: "Ready.", role: "captain", shipId: "a-1" });
  await synth({ text: "Ready.", role: "captain", shipId: "a-2" });
  assert.deepEqual(renders.map(({ chime, radio }) => [chime, !!radio]),
    [[false, false], [true, false], [false, true], [false, true]]);
  for (let i = 0; i < 60; i++) await synth({ text: `Speech ${i}` });
  await synth({ text: "Ready." });
  assert.equal(renders.length, 64, "normalized equivalent gets a hit and keeps its audio hot");
  await synth({ text: "Eviction trigger" });
  await synth({ text: "Ready." });
  assert.equal(renders.length, 65);
  await synth({ text: "Ready.", chime: true });
  assert.equal(renders.length, 66, "least recent variant had to be rendered again");
});

test("speech auditing points authors at hazards and accepts the shipped clip scripts", () => {
  for (const [text, warning] of [
    ["fire/contact", "Slash"], ["hold · ready | go", "Middot, pipe, or dash"], ["burn -> evade → hold", "Arrow"],
    ["T+53.5 s", "Timestamp"], ["±12 km", "Measurement symbol"], ["45°", "Measurement symbol"],
    ["Δv", "Measurement symbol"], ["shields (ready)", "Parenthetical"], ["ROE", "Abbreviation"], ["5KM", "Abbreviation"],
    ["a-training-2-6", "Raw ID"], ["shield-on-fire", "Raw ID"], ["contact_id", "Raw ID"], ["drill-nav-regroup", "Raw ID"],
    ["contact-bravo-4", "Raw ID"], ["**Hold.**", "Markdown or brackets"],
  ]) assert.ok(auditSpeechText(text).some(row => row.startsWith(`${warning}:`)), text);
  assert.deepEqual(auditSpeechText("Right-click the ship. Keep the beam at forty-five degrees."), []);
  assert.deepEqual(auditSpeechText("Roe spotted out-of-range. Check ship-to-ship line-of-sight turn-by-turn near the roe."), []);
  assert.deepEqual(auditSpeechText("The A-frame is intact."), []);
  for (const [id, text] of Object.entries(lines)) assert.deepEqual(auditSpeechText(text), [], id);
});

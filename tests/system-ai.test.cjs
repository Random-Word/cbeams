"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), http = require("node:http");
const { execFile } = require("node:child_process"), { promisify } = require("node:util");
const run = promisify(execFile), { cli, parseDeadline } = require("../system-ai.cjs");
const script = path.resolve(__dirname, "../system-ai.cjs");
const secret = "synthetic-private-token", matchId = "synthetic-private-match";
test("creation help states the asymmetric controller default and explicit two-player configuration", async () => {
  const result = await cli(["help"], { fetch: async () => Response.json({}), output() {} });
  assert.match(result.cli, /controllers defaults to \{"a":"external","b":"heuristic"\}/);
  assert.match(result.cli, /controllers:\{"a":"external","b":"external"\}/);
  assert.match(result.cli, /budget:125 and objectiveVisibility:"public-v1"/);
  assert.match(result.cli, /deploymentBudgetPolicy:"exact-v1" for every budget/);
  assert.match(result.cli, /objectiveVisibility:"hidden-v1" explicitly/);
});

async function fixture(t, handler) {
  const dir = await fs.mkdtemp(path.join(__dirname, ".runner-test-"));
  const sockets = new Set();
  const server = http.createServer(handler);
  server.on("connection", socket => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const player = path.join(dir, "player.json"), input = path.join(dir, "input.json");
  await fs.writeFile(player, JSON.stringify({ url, token: secret, matchId, side: "a" }));
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { player, input, url, server, sockets };
}
async function capture(args, runtime) {
  const log = console.log, output = [];
  console.log = value => output.push(value);
  try { await cli(args, runtime); return output; }
  finally { console.log = log; }
}

test("deadline validation requires a real absolute timestamp", () => {
  for (const value of ["bad", "0", "2026-10-11", "2026-10-11T03:00:00", "2026-02-30T03:00:00Z"])
    assert.throws(() => parseDeadline(value), /valid absolute ISO/);
  assert.equal(parseDeadline("2026-10-11T03:00:00+01:00"), Date.parse("2026-10-11T02:00:00Z"));
});

test("expired, zero-remaining and invalid deadlines send zero requests", async t => {
  let requests = 0;
  const f = await fixture(t, (req, res) => { requests++; res.end("{}"); });
  for (const deadline of ["1970-01-01T00:00:00Z", "not-a-time"]) {
    await assert.rejects(run(process.execPath, [script, "observe", "--player", f.player, "--deadline", deadline],
      { timeout: 3000 }), error => {
      assert.equal(error.code, 1);
      assert.match(error.stderr, deadline.startsWith("1970") ? /DEADLINE_EXCEEDED/ : /valid absolute ISO/);
      return true;
    });
  }
  await assert.rejects(cli(["observe", "--player", f.player, "--deadline", "2026-10-11T03:00:00Z"],
    { now: () => Date.parse("2026-10-11T03:00:00Z") }), { code: "DEADLINE_EXCEEDED" });
  assert.equal(requests, 0);
});

test("successful stdout and raw deploy wrapper stay identical; timing is redacted", async t => {
  const payload = { submitted: false, phase: "planning", private: secret, unicode: "λ" };
  let body;
  const f = await fixture(t, async (req, res) => {
    let text = ""; for await (const chunk of req) text += chunk;
    if (text) body = JSON.parse(text);
    res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(payload));
  });
  await fs.writeFile(f.input, JSON.stringify({ layer: 2, ships: [] }));
  const args = [script, "deploy", "--player", f.player, "--input", f.input];
  const plain = await run(process.execPath, args, { timeout: 3000 });
  const timed = await run(process.execPath, [...args, "--timing", "--deadline",
    new Date(Date.now() + 10000).toISOString()], { timeout: 3000 });
  assert.equal(plain.stdout, timed.stdout);
  assert.equal(plain.stderr, "");
  assert.deepEqual(body, { plan: { layer: 2, ships: [] } });
  const records = timed.stderr.trim().split("\n").map(JSON.parse);
  assert.equal(records.length, 1);
  assert.equal(records[0].endpoint, "/api/system/matches/:matchId/deploy");
  assert.equal(records[0].method, "POST");
  assert.equal(records[0].status, 200);
  assert.equal(records[0].responseBytes, Buffer.byteLength(JSON.stringify(payload)));
  assert.equal(records[0].pollCount, 0);
  for (const value of [secret, matchId, f.player, "Authorization", '"private"', '"ships"'])
    assert.ok(!timed.stderr.includes(value));
  await fs.writeFile(f.input, JSON.stringify({ plan: { layer: 1, ships: [] } }));
  await run(process.execPath, args, { timeout: 3000 });
  assert.deepEqual(body, { plan: { layer: 1, ships: [] } });
});

test("wait sleep consumes remaining budget and never polls after expiry", async t => {
  const f = await fixture(t, () => assert.fail("fake runtime must not use network"));
  let time = Date.parse("2026-10-11T03:00:00Z"), requests = 0;
  const records = [], sleeps = [];
  const runtime = {
    now: () => time,
    fetch: async () => { requests++; time += 100; return new Response('{"submitted":true,"phase":"planning"}'); },
    sleep: async ms => { sleeps.push(ms); time += ms; },
    timing: record => records.push(record),
  };
  await assert.rejects(capture(["observe", "--player", f.player, "--wait", "--timing", "--deadline",
    "2026-10-11T03:00:00.350Z"], runtime), { code: "DEADLINE_EXCEEDED" });
  assert.equal(requests, 1);
  assert.deepEqual(sleeps, [250]);
  assert.deepEqual(records.map(r => r.category), ["http", "client_poll_wait"]);
  assert.equal(records[0].elapsedMs, 100);
  assert.equal(records[1].elapsedMs, 250);
  assert.equal(records[1].deadlineRemainingMs, 0);
});

test("poll counts and resolved sealed decision use only delivered observations", async t => {
  const f = await fixture(t, () => assert.fail("fake runtime must not use network"));
  let time = Date.now(), requests = 0;
  const records = [];
  const output = await capture(["observe", "--player", f.player, "--wait", "--timing"], {
    now: () => time,
    sleep: async ms => { time += ms; },
    fetch: async () => new Response(JSON.stringify({ submitted: ++requests < 3, phase: "planning" })),
    timing: record => records.push(record),
  });
  assert.equal(requests, 3);
  assert.deepEqual(JSON.parse(output[0]), { submitted: false, phase: "planning" });
  assert.deepEqual(records.filter(r => r.category === "http").map(r => r.pollCount), [0, 1, 2]);
});

test("deadline abort bounds stalled response body and releases connection", { timeout: 30000 }, async t => {
  let requests = 0, notifyBodyChunk;
  const bodyChunkReceived = new Promise(resolve => { notifyBodyChunk = resolve; });
  const f = await fixture(t, (req, res) => {
    requests++;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.write('{"pending":');
  });
  const connectionsClosed = new Promise(resolve => {
    f.server.on("connection", socket => socket.once("close", () => {
      if (f.sockets.size === 0) resolve();
    }));
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = Date.parse("2026-10-11T03:00:00Z");
  const deadline = now + 60000, records = [];
  const requestFetch = async (url, options) => {
    const response = await fetch(url, options);
    const reader = response.body.getReader();
    let firstChunk = true;
    const body = new ReadableStream({
      async pull(controller) {
        try {
          const { value, done } = await reader.read();
          if (done) return controller.close();
          controller.enqueue(value);
          if (firstChunk) {
            firstChunk = false;
            await new Promise(resolve => setImmediate(resolve));
            notifyBodyChunk();
          }
        } catch (error) { controller.error(error); }
      },
      cancel(reason) { return reader.cancel(reason); },
    });
    return new Response(body, { status: response.status, headers: response.headers });
  };
  const pending = cli(["observe", "--player", f.player, "--wait", "--timing", "--deadline",
    new Date(deadline).toISOString()], {
    now: () => now, fetch: requestFetch, timing: record => records.push(record), output() {},
  });
  await bodyChunkReceived;
  now = deadline;
  const rejected = assert.rejects(pending, error => {
    assert.equal(error.code, "DEADLINE_EXCEEDED");
    assert.match(error.message, /Deadline expired/);
    return true;
  });
  t.mock.timers.tick(60000);
  await rejected;
  await connectionsClosed;
  assert.equal(requests, 1);
  assert.equal(f.sockets.size, 0);
  assert.equal(records.length, 1);
  assert.equal(records[0].status, 200);
  assert.equal(records[0].responseBytes, Buffer.byteLength('{"pending":'));
  assert.equal(records[0].outcome, "deadline");
});

test("connection errors remain finite and emit no credentials", async t => {
  const f = await fixture(t, (req, res) => req.socket.destroy());
  await assert.rejects(run(process.execPath, [script, "observe", "--player", f.player, "--timing",
    "--deadline", new Date(Date.now() + 2000).toISOString()], { timeout: 3000 }), error => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /fetch failed/);
    assert.ok(!error.stderr.includes(secret));
    assert.ok(!error.stderr.includes(matchId));
    assert.equal(JSON.parse(error.stderr.trim().split("\n")[0]).status, null);
    return true;
  });
});

test("transient observation reset retries safely, but an uncertain order is never repeated", async t => {
  const f = await fixture(t, () => assert.fail("fake runtime must not use network"));
  let requests = 0;
  const retries = [], reset = () => Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
  const result = await capture(["observe", "--player", f.player], {
    fetch: async () => { if (++requests === 1) throw reset(); return new Response('{"phase":"planning","submitted":false}'); },
    sleep: async () => {}, timing: r => retries.push(r),
  });
  assert.equal(requests, 2);
  assert.equal(JSON.parse(result[0]).submitted, false);
  assert.equal(retries[0].category, "transport_retry");
  assert.equal(retries[0].code, "ECONNRESET");
  requests = 0;
  await fs.writeFile(f.input, '{"turn":0,"command":{}}');
  await assert.rejects(capture(["orders", "--player", f.player, "--input", f.input], {
    fetch: async () => { requests++; throw reset(); },
    sleep: async () => assert.fail("must not retry mutation"),
  }), /fetch failed/);
  assert.equal(requests, 1);
});

test("observation retry budget never extends gameplay or loops on persistent failure", async t => {
  const f = await fixture(t, () => assert.fail("fake runtime must not use network"));
  let requests = 0, time = Date.now();
  const runtime = { now: () => time, timing: () => {},
    fetch: async () => { requests++; throw Object.assign(new Error("reset"), { code: "ECONNRESET" }); },
    sleep: async ms => { time += ms; } };
  await assert.rejects(capture(["observe", "--player", f.player], runtime), /reset/);
  assert.equal(requests, 3);
  requests = 0;
  await assert.rejects(capture(["observe", "--player", f.player, "--deadline",
    new Date(time + 100).toISOString()], runtime), /reset/);
  assert.equal(requests, 1);
});

test("invalid API JSON never echoes its body on stderr", async t => {
  const f = await fixture(t, (req, res) => res.end(`not-json-${secret}`));
  await assert.rejects(run(process.execPath, [script, "observe", "--player", f.player, "--timing"],
    { timeout: 3000 }), error => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /Invalid JSON input or API response/);
    assert.ok(!error.stderr.includes(secret));
    assert.ok(!error.stderr.includes(matchId));
    return true;
  });
});

test("default request timeout is finite and cleared after success", async t => {
  const f = await fixture(t, () => assert.fail("fake runtime must not use network"));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let successfulSignal;
  await capture(["observe", "--player", f.player], {
    fetch: async (_url, options) => {
      successfulSignal = options.signal;
      return new Response('{"submitted":false}');
    },
  });
  t.mock.timers.tick(60000);
  assert.equal(successfulSignal.aborted, false);
  let notify;
  const started = new Promise(resolve => { notify = resolve; });
  const pending = capture(["observe", "--player", f.player], {
    fetch: (_url, options) => new Promise((resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      notify();
    }),
  });
  await started;
  const rejected = assert.rejects(pending, { code: "REQUEST_TIMEOUT" });
  t.mock.timers.tick(60000);
  await rejected;
});

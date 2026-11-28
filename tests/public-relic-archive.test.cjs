"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
test("the public strategy guide is served from the current source", { timeout: 10000 }, async t => {
  const { createGameServer } = require("../game-server.cjs");
  const directory = path.resolve(".test-work", "public-guide-" + crypto.randomUUID());
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const server = createGameServer({ root: process.cwd(), logDir: directory });
  t.after(async () => { await server.shutdown(); await fs.rm(directory, { recursive: true, force: true }); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/strategy-guide.html`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/html/);
  const html = await response.text();
  assert.ok(/window.CBEAMS_BUILD=\{.*?\};/.test(html));
  const source = await fs.readFile("strategy-guide.html", "utf8");
  assert.ok(html.includes(source.match(/<title>.*?<\/title>/)[0]));
});

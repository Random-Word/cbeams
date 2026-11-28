"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const { FONTS, fontFile } = require("../font-assets.cjs");
const { createGameServer, ASSETS } = require("../game-server.cjs");

test("versioned fonts are binary immutable assets, never UTF-8 pinned source", async () => {
  const dir = path.resolve(".test-work", `font-route-${process.pid}`);
  const server = createGameServer({ logDir: dir });
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    for (const name of FONTS) {
      assert.ok(!ASSETS.includes(name));
      const response = await fetch(`${origin}/fonts/${name}`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "font/woff2");
      assert.match(response.headers.get("cache-control"), /max-age=31536000, immutable/);
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.subarray(0, 4).toString(), "wOF2");
      assert.deepEqual(bytes, await fs.readFile(fontFile(`/fonts/${name}`)));
    }
    for (const route of ["/fonts/system.js", "/fonts/OFL-ibm-plex-6.4.1.txt", "/fonts/unknown.woff2",
      `/fonts/subdir/${FONTS[0]}`, `/fonts/${FONTS[0]}%00`, "/fonts/%2e%2e%2fgame-server.cjs"]) {
      assert.equal(fontFile(route), null);
      assert.equal((await fetch(origin + route)).status, 404, route);
    }
    assert.equal((await fetch(`${origin}/fonts/${FONTS[0]}`, { method: "POST" })).status, 404);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

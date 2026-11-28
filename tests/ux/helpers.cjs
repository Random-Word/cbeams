"use strict";
const assert = require("node:assert/strict"), path = require("node:path");
const fs = require("node:fs/promises");

// Mirrors system.js transform(); only private delivered view geometry is eligible.
function project(point, camera, rect, projection = {}) {
  const scale = Math.min(rect.width, rect.height) / (2 * camera.radius);
  const scales = projection.scales || [1, .25, .0625];
  const ratio = projection.allLayers ? scales[projection.layer] / scales[point.layer ?? projection.layer] : 1;
  const a = projection.rotation || 0, x = point.x * ratio - camera.x, y = point.y * ratio - camera.y;
  return { x: rect.x + rect.width / 2 + (x * Math.cos(a) - y * Math.sin(a)) * scale,
    y: rect.y + rect.height / 2 - (x * Math.sin(a) + y * Math.cos(a)) * scale };
}
function createContext(page, url, out, name, options) {
  let cursor = { x: 30, y: 30 }, shotIndex = 0;
  const ctx = { page, assert, screenshots: [] };
  ctx.saveJSON = (label, value) => {
    assert.match(label, /^[a-z0-9-]+$/);
    return fs.writeFile(path.join(out, `${name}-${label}.json`), JSON.stringify(value, null, 2) + "\n");
  };
  ctx.pause = ms => page.waitForTimeout(ms ?? options.slow);
  ctx.point = async target => {
    if (target && Number.isFinite(target.x) && Number.isFinite(target.y)) return target;
    const loc = typeof target === "string" ? page.locator(target).first() : target;
    await loc.waitFor({ state: "visible" }); await loc.scrollIntoViewIfNeeded();
    const b = await loc.boundingBox(); assert.ok(b, "target has a visible box");
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  ctx.move = async target => {
    const p = await ctx.point(target), start = cursor, count = 12;
    for (let i = 1; i <= count; i++) {
      const t = i / count, ease = t * t * (3 - 2 * t);
      await page.mouse.move(start.x + (p.x - start.x) * ease, start.y + (p.y - start.y) * ease);
      await page.waitForTimeout(Math.max(5, options.slow / count));
    }
    cursor = p; return p;
  };
  ctx.click = async (target, opts = {}) => {
    const p = await ctx.move(target);
    await page.mouse.click(p.x, p.y, opts);
    await ctx.pause();
  };
  ctx.rightClick = target => ctx.click(target, { button: "right" });
  ctx.drag = async (from, to) => {
    await ctx.move(from); await page.mouse.down(); await ctx.pause(100);
    try { await ctx.move(to); await ctx.pause(120); } finally { await page.mouse.up(); }
    await ctx.pause();
  };
  ctx.press = async key => { await page.keyboard.press(key); await ctx.pause(); };
  ctx.api = async (side, action = "", body, { timeoutMs = 30000 } = {}) => {
    assert.ok(["a", "b", "own", "opponent"].includes(side), "side must be a, b, own or opponent");
    if (body?.command && ["orders", "validate"].includes(action))
      body = { ...body, command: require("../helpers/ship-orders.cjs").continueUnchanged(await ctx.api(side), body.command) };
    const player = await page.evaluate(side => {
      const s = window.__systemUI.state; return side === "a" || side === "own" ? s.player : s.opponent;
    }, side);
    assert.ok(player?.token, `missing ${side} credential`);
    const res = await fetch(`${url}/api/system/matches/${player.matchId}${action ? "/" + action : ""}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${player.token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(timeoutMs),
    });
    const value = await res.json(); assert.equal(res.status, 200, value.error || `HTTP ${res.status}`); return value;
  };
  ctx.mapPoint = async value => {
    const data = await page.evaluate(value => {
      const s = window.__systemUI.state, r = document.querySelector("#map").getBoundingClientRect();
      const allLayers = document.querySelector("#allLayers")?.getAttribute("aria-pressed") === "true";
      const p = typeof value === "string" ? [...(s.view.own || []), ...(s.view.bodies || []), ...(s.view.gateways || []), ...(s.view.contacts || [])].find(o => o.id === value) : value;
      if (!p) throw Error("No delivered map object: " + value);
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) throw Error("Map object has no delivered ranged position");
      if (!allLayers && p.layer !== undefined && p.layer !== s.layer) throw Error("Object is not on the active layer");
      return { p, camera: s.camera, projection: { allLayers, layer: s.layer, scales: s.view.rules?.layerScales, rotation: s.viewRotation },
        rect: { x: r.x, y: r.y, width: r.width, height: r.height } };
    }, value);
    return project(data.p, data.camera, data.rect, data.projection);
  };
  ctx.marker = kind => page.evaluate(kind => {
    const s = window.__systemUI.state, group = s.plan?.ships.find(ship => ship.id === s.fleetSelection)?.arrivalGroup;
    const choices = s.markers.filter(m => m.kind === kind && (m.index === undefined || m.index === s.plot?.index));
    const m = choices.find(m => m.groupId === group) || choices[0];
    if (!m) throw Error("Missing map handle: " + kind);
    const r = document.querySelector("#map").getBoundingClientRect();
    return { x: r.x + m.x, y: r.y + m.y, origin: m.origin && { x: r.x + m.origin.x, y: r.y + m.origin.y } };
  }, kind);
  ctx.waitPhase = phase => page.waitForFunction(phase => window.__systemUI.state.view?.phase === phase && !window.__systemUI.state.busy, phase);
  ctx.ready = timeout => page.waitForFunction(() => !window.__systemUI.state.previewing && !window.__systemUI.state.busy,
    null, timeout === undefined ? undefined : { timeout });
  ctx.shot = async label => {
    const file = `${name}-${String(++shotIndex).padStart(2, "0")}-${label.replace(/[^a-z0-9-]/gi, "-").slice(0, 65)}.png`;
    await page.evaluate(() => window.__uxHideKeys?.());
    await page.screenshot({ path: path.join(out, file) }); ctx.screenshots.push(file); return file;
  };
  ctx.crop2x = async (label, clip) => {
    const file = `${name}-${String(++shotIndex).padStart(2, "0")}-${label}-2x.png`;
    const png = await page.screenshot({ clip });
    const doubled = await page.evaluate(async base64 => {
      const image = new Image(); image.src = "data:image/png;base64," + base64; await image.decode();
      const canvas = document.createElement("canvas"); canvas.width = image.width * 2; canvas.height = image.height * 2;
      const ctx = canvas.getContext("2d"); ctx.imageSmoothingEnabled = false; ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/png").split(",")[1];
    }, png.toString("base64"));
    await fs.writeFile(path.join(out, file), Buffer.from(doubled, "base64")); ctx.screenshots.push(file); return file;
  };
  return ctx;
}
module.exports = { project, createContext };

"use strict";
async function openMatch(ctx) {
  await ctx.page.goto(ctx.url + "/system.html");
  await ctx.page.locator('#intro [data-open-dialog="scenarioDialog"]').click();
  await ctx.press("Escape");
  await ctx.click("#setupOptions > summary");
  await ctx.click('[data-open-dialog="scenarioDialog"]');
  await ctx.move("#opponent-combobox"); await ctx.page.selectOption("#opponent", "external");
  ctx.assert.equal(await ctx.page.inputValue("#opponent"), "external");
  if (ctx.setupBudget) { await ctx.page.fill("#pointsBudget", String(ctx.setupBudget)); await ctx.page.locator("#pointsBudget").blur(); }
  if (ctx.setupTimeLimit) await ctx.click(`#gameTimeLimitChoices label:has([value="${ctx.setupTimeLimit}"])`);
  await ctx.click("#newMatch"); await ctx.waitPhase("deployment");
  const sites = await ctx.page.evaluate(() => window.__systemUI.state.view.publicRelicSites);
  ctx.assert.equal(sites.length, 3, "new games publish their three starting relic sites during assembly");
  await ctx.move({ x: 400, y: 80 });
}
async function deploy(ctx) {
  const other = await ctx.api("b");
  if (ctx.opponentLasersEnabled === false)
    for (const ship of other.plan.ships) ship.systems = { ...ship.systems,
      laser: { ...ship.systems?.laser, enabled: false } };
  await ctx.api("b", "deploy", { plan: other.plan });
  await deploymentReady(ctx);
  await ctx.click("#deploy"); await ctx.waitPhase("planning");
}
async function deploymentReady(ctx) { await ctx.page.locator('#deploy[aria-disabled="false"]').waitFor(); }
async function planning(ctx) { await openMatch(ctx); await deploy(ctx); }
async function selectShip(ctx) {
  await ctx.click("#fitSelection");
  const id = await ctx.page.evaluate(() => window.__systemUI.state.view.own[0].id);
  await ctx.click(await ctx.mapPoint(id));
  await ctx.page.waitForFunction(id => window.__systemUI.state.selected.has(id), id);
}
async function assemblyGeometry(ctx) {
  const m = await ctx.page.evaluate(() => {
    const s = window.__systemUI.state, field = document.querySelector(".assembly-field"), map = document.querySelector("canvas").getBoundingClientRect();
    const rect = el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
    const course = s.markers.find(m => m.kind === "course"), entry = course.origin, grab = Math.max(14, course.radius);
    return { viewport: { w: innerWidth, h: innerHeight }, field: rect(field), scroll: field.scrollHeight - field.clientHeight,
      arrow: { x: map.x + Math.min(entry.x, course.x) - grab, y: map.y + Math.min(entry.y, course.y) - grab,
        w: Math.abs(course.x - entry.x) + grab * 2, h: Math.abs(course.y - entry.y) + grab * 2 },
      arrowLength: Math.hypot(course.x - entry.x, course.y - entry.y), groupId: course.groupId,
      clusters: [...field.querySelectorAll("[data-cluster]")].map(el => ({ ...rect(el), background: getComputedStyle(el).backgroundColor })),
      labels: s.labelBounds, gateways: s.markers.filter(m => m.kind === "gateway"),
      readoutBounds: rect(document.querySelector("#vectorReadout")),
      readout: document.querySelector("#vectorReadout").textContent, prose: field.innerText };
  });
  const overlap = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  const inside = r => r.x >= 0 && r.y >= 0 && r.x + r.w <= m.viewport.w && r.y + r.h <= m.viewport.h;
  ctx.assert.ok(inside(m.field), "assembly stays completely inside the viewport");
  ctx.assert.ok(m.clusters.every(inside), "default fleet clusters are not clipped");
  ctx.assert.ok(m.scroll <= 1, "default assembly needs no internal scrolling");
  ctx.assert.ok(!overlap(m.field, m.arrow), "assembly cannot cover entry or velocity handles");
  ctx.assert.ok(!overlap(m.field, m.readoutBounds), "assembly leaves the precision annotation unobscured");
  ctx.assert.ok(m.clusters.every(r => r.background === "rgba(0, 0, 0, 0)"), "clusters have no card backgrounds");
  ctx.assert.ok(m.arrowLength >= 100 && m.arrowLength <= 160, "240 km/s arrow has a readable length");
  ctx.assert.match(m.readout, /240 km\/s · 0° off inbound/);
  ctx.assert.doesNotMatch(m.prose, /Shared group vectors|BLUE: own|Shift-click/);
  for (const name of ["ALLIED ENTRY"]) {
    const label = m.labels.find(l => l.text === name);
    if (label) ctx.assert.ok(!m.gateways.some(g => overlap(label, { x: g.x - 13, y: g.y - 13, w: 26, h: 26 })), `${name} avoids gateway glyphs`);
  }
  return m;
}
const unrangedFireControlWarning = /^Blocker · No fresh ranged track on this hull:/;
module.exports = { openMatch, deploy, deploymentReady, planning, selectShip, assemblyGeometry, unrangedFireControlWarning };

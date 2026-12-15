"use strict";
const { findMapObject } = require("../../helpers/browser.cjs");
const arrival = require("./deployment-solver.cjs");
const facts = c => c.page.evaluate(() => {
  const s = window.__systemUI.state;
  return JSON.stringify({ groups: s.groups, selected: [...s.selected], plot: s.plot, time: s.view.time,
    turn: s.view.turn, submitted: s.view.submitted, reconfigure: s.reconfigure, continued: s.continued, held: s.held });
});
async function clearInstrument(c) {
  const layout = await c.page.evaluate(() => {
    const rect = id => { const r = document.querySelector(id).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
    return { time: rect("#timeScrubber"), commit: rect("#commitStrip"), scale: rect("#scale"), w: innerWidth, h: innerHeight };
  });
  const overlap = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  c.assert.ok(!overlap(layout.time, layout.commit), "scrubber clears Seal and turn controls");
  c.assert.ok(!overlap(layout.time, layout.scale), "scrubber clears scale");
  c.assert.ok(layout.time.x >= 0 && layout.time.y >= 0 && layout.time.x + layout.time.w <= layout.w && layout.time.y + layout.time.h <= layout.h);
  c.assert.ok(layout.time.w <= 360 && layout.time.h <= 112, "bounded edge instrument, not a full-width bar");
  const legend = await c.page.evaluate(() => {
    const el = document.querySelector(".time-extents");
    return { width: el.clientWidth, content: el.scrollWidth, text: el.textContent,
      turn: !!document.querySelector(".time-ticks .turn"), horizon: !!document.querySelector(".time-ticks .horizon"),
      help: document.querySelector("#timeReadout").title };
  });
  c.assert.ok(legend.content <= legend.width, "time extents fit without clipping");
  c.assert.doesNotMatch(legend.text, /green:|turn ≤/);
  c.assert.ok(legend.turn && legend.horizon);
  c.assert.match(legend.help, /own trails.*own-perspective turn playback/s);
}
module.exports = {
  name: "time-scrubber", task: "Understand body motion and arrival timing without changing a plan or revealing future intelligence.",
  decision: "Where will the orbit target be when the ship arrives, and what did my fleet know at an earlier boundary?",
  setup: async c => { await arrival.setup(c); c.setupBudget = 25; c.opponentLasersEnabled = false; },
  steps: [
    ...arrival.steps.map(step => step.caption.startsWith("Deploy entry only") ?
      { ...step, expect: { warnings: [] } } : step),
    { caption: "Ghost ring uses the orbit leg's exact arrival epoch",
      run: async c => {
      await c.page.locator("#map").focus(); await c.press("Shift+0"); await c.click("#fit");
      await c.click("#closeArrivalSolver");
      await c.ready();
      c.ghost = await c.page.evaluate(() => window.__systemUI.state.bodyGhosts.find(g => g.confirmed));
      c.assert.ok(c.ghost, "completed forecast has a body arrival ghost");
      c.before = await facts(c);
      c.posts = [];
      c.observePosts = req => { if (req.method() === "POST") c.posts.push(req.url()); };
      c.page.on("request", c.observePosts);
      await clearInstrument(c);
    }, shot: true },
    { caption: "Drag forward: public body reaches its ghost; own path has a time marker", run: async c => {
      const rail = await c.page.locator("#mapTime").boundingBox();
      await c.drag({ x: rail.x + 8, y: rail.y + rail.height / 2 },
        { x: rail.x + rail.width * .85, y: rail.y + rail.height / 2 });
      await c.page.locator("#mapTime").fill(String(Math.round(c.ghost.time)));
      await c.page.locator("#mapTime").dispatchEvent("input");
      const reached = await c.page.evaluate(() => {
        const s = window.__systemUI.state, g = s.bodyGhosts.find(g => g.confirmed);
        const p = window.TacticalUI.timeProjection.bodyPose(s.view.bodies, g.bodyId, s.mapEpoch);
        const next = window.TacticalUI.timeProjection.bodyPose(s.view.bodies, g.bodyId, g.time + 1);
        return { distance: Math.hypot(p.x - g.pose.x, p.y - g.pose.y), time: s.mapEpoch, arrival: g.time,
          roundingAllowance: Math.hypot(next.x - g.pose.x, next.y - g.pose.y) / 2 + 1 };
      });
      c.assert.ok(Math.abs(reached.time - reached.arrival) <= .500001, "one-second slider reaches the nearest arrival epoch");
      c.assert.ok(reached.distance <= reached.roundingAllowance, "cursor body's pose agrees with the arrival ghost within slider quantization");
      c.assert.match(await c.page.textContent("#phaseReadout"), /^PROJECTED/);
      c.assert.match(await c.page.textContent("#timeReadout"), /view only/);
      c.assert.equal(await facts(c), c.before);
      await clearInstrument(c);
    }, shot: true },
    { caption: "End resets NOW; time-step keys move without changing the draft",
      run: async c => {
      await c.page.locator("#map").focus(); await c.press("End");
      c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.mapEpoch), null);
      await c.press("."); await c.press(".");
      c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.mapEpoch - window.__systemUI.state.view.time), 600);
      await c.press("Shift+Period");
      c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.mapEpoch - window.__systemUI.state.view.time), 4200);
      await c.click("#timeNow");
      c.assert.equal(await facts(c), c.before); c.assert.deepEqual(c.posts, []);
      c.page.off("request", c.observePosts);
    }, shot: true },
    { caption: "Explicitly order a public meeting point, deliver real sensor contacts, then record a later boundary",
      run: async c => {
      if (await c.page.isVisible("#closePlot")) await c.click("#closePlot");
      await c.page.locator("#map").focus(); await c.press("2");
      const ownId = (await c.api("a")).own[0].id;
      await findMapObject(c.page, ownId); await c.ready();
      await c.click("#shipRevert"); await c.ready();
      await c.click("#fit");
      await c.rightClick(await c.mapPoint({ x: 0, y: 250000, layer: 2 }));
      c.assert.ok(await c.page.locator('[data-context-action="waypoint"]').count(), JSON.stringify(await c.page.evaluate(() => ({
        selected: [...window.__systemUI.state.selected], layer: window.__systemUI.state.layer,
        plot: window.__systemUI.state.plot, menu: document.querySelector('[role="menu"]')?.textContent
      }))));
      await c.click('[data-context-action="waypoint"]'); await c.ready();
      const other = await c.api("b"), meeting = [{ shipIds: [other.own[0].id],
        flight: { mode: "waypoint", point: { x: 0, y: 250000, vx: 0, vy: 0, layer: 2 } } }];
      for (let i = 0; i < 16; i++) {
        await c.page.locator("#map").press("End");
        await c.ready();
        const options = await c.page.locator("#duration option").evaluateAll(list => list.map(o => o.value));
        const duration = c.recordedTime ? "60" : options.includes("900") ? "900" : options.at(-1);
        await c.page.selectOption("#duration", duration); await c.ready();
        const own = await c.api("a"); await c.click("#continueRemaining"); await c.click("#roll");
        await c.api("b", "orders", { turn: own.turn, command: { duration: Number(duration), groups: i === 0 ? meeting : [] } });
        await c.page.waitForFunction(time => {
          const s = window.__systemUI.state; return s.view.time > time && !s.view.submitted && !s.busy;
        }, own.time);
        if (c.recordedTime) break;
        const observed = await c.page.evaluate(() => {
          const s = window.__systemUI.state;
          const contact = s.view.contacts.find(p => p.kind === "bearing" || Number.isFinite(p.x) && Number.isFinite(p.y));
          return { time: s.view.time, layer: contact?.layer,
            shipId: contact && s.view.own.find(ship => ship.layer === contact.layer && ship.alive &&
              (ship.contactPictureOwnerId ?? ship.id) === contact.ownerId)?.id };
        });
        if (observed.shipId) {
          c.recordedTime = observed.time; c.recordedLayer = observed.layer; c.recordedShip = observed.shipId;
        }
      }
      if (!c.recordedTime) await c.saveJSON("missing-evidence", await c.api("a"));
      c.assert.ok(c.recordedTime, "real own evidence was delivered before the recorded cursor boundary");
      await c.page.locator("#map").focus(); await c.press(String(c.recordedLayer));
      await findMapObject(c.page, c.recordedShip); await c.ready();
      c.liveFireControl = await c.page.locator("#fireControlStatus").evaluate(el => ({ hidden: el.hidden, text: el.textContent }));
      c.before = await facts(c); c.posts = []; c.page.on("request", c.observePosts);
    }, shot: true },
    { caption: "Scrub backward: only earlier delivered boundary evidence and own tracks", run: async c => {
      await c.page.locator("#map").focus(); await c.press(String(c.recordedLayer));
      await c.page.locator("#mapTime").fill(String(Math.ceil(c.recordedTime))); await c.page.locator("#mapTime").dispatchEvent("input");
      await c.click("#fitSelection");
      c.assert.match(await c.page.textContent("#timeReadout"), /recorded/);
      const past = await c.page.evaluate(() => {
        const s = window.__systemUI.state;
        return { epoch: s.mapEpoch, time: s.timeView.time, contacts: s.timeView.contacts, ghosts: s.bodyGhosts,
          rays: s.timeView.relic?.bearings || [],
          trail: s.timeView.own.find(p => s.selected.has(p.id))?.trail || [], camera: s.camera };
      });
      c.assert.ok(past.time <= past.epoch);
      c.assert.ok(past.contacts.every(t => (t.deliveredAt ?? t.receivedAt ?? past.time) <= past.epoch));
      c.assert.ok(past.rays.every(r => r.receivedAt <= past.epoch)); c.assert.deepEqual(past.ghosts, []);
      c.assert.ok(past.contacts.some(p => p.layer === c.recordedLayer && (p.kind === "bearing" || Number.isFinite(p.x))),
        "recorded mode retains earlier delivered bearings or tracks");
      c.assert.match(await c.page.textContent("#playbackNotice"), /^PLAYBACK/);
      c.assert.equal(await c.page.isVisible("#fireControlStatus"), false, "recorded geometry does not show current fire-control feedback");
      await c.saveJSON("recorded-evidence", past);
      c.assert.ok(past.trail.length > 1, "recorded navigation contains an actual earlier own track");
      const span = Math.max(...past.trail.map(p => p.x)) - Math.min(...past.trail.map(p => p.x));
      c.assert.ok(past.camera.radius > Math.max(1000, span / 2), "recorded Fit retains track and public context, not an isolated hull");
      c.assert.equal(await facts(c), c.before);
    }, shot: true },
    { caption: "NOW button restores live geometry; no scrub request mutated orders",
      run: async c => {
      await c.click("#timeNow");
      c.assert.equal(await c.page.evaluate(() => window.__systemUI.state.mapEpoch), null);
      c.assert.deepEqual(await c.page.locator("#fireControlStatus").evaluate(el => ({ hidden: el.hidden, text: el.textContent })),
        c.liveFireControl);
      c.assert.equal(await facts(c), c.before); c.assert.deepEqual(c.posts, []);
      c.page.off("request", c.observePosts); await clearInstrument(c);
    }, shot: true },
  ],
};

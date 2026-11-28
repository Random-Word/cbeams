"use strict";
(() => {
  const basePath = window.CBEAMS_BUILD?.basePath || "";
  const serverUrl = location.origin + basePath, systemPage = `${basePath}/system.html`;
  const publicHosted = window.CBEAMS_BUILD?.publicHosted === true;
  const playerKey = "cbeams-system-tab-player", opponentKey = "cbeams-system-tab-opponent";
  const recentKey = "cbeams-recent-matches";
  const validPlayer = player => typeof player?.matchId === "string" && /^[a-f0-9-]{36}$/.test(player.matchId) &&
    ["a", "b"].includes(player.side) && typeof player.token === "string" && !!player.token;
  const landingLink = /^#(?:invite|join)=/.test(location.hash) ? location.hash : "";
  if (landingLink) history.replaceState(null, "", systemPage);
  function parsePlayerLink(text) {
    const raw = /^([a-f0-9-]{36})\.([a-f0-9]{64})$/;
    let fragment = text.trim();
    if (!fragment.startsWith("#") && !raw.test(fragment)) {
      let url;
      try { url = new URL(fragment); } catch {}
      if (url && (url.origin !== location.origin ||
          ![systemPage, `${basePath}/`, basePath].includes(url.pathname)))
        throw new Error("Use an invite link for this server.");
      fragment = url?.hash || "";
    }
    const match = raw.exec(fragment.startsWith("#invite=") ? fragment.slice(8) : fragment);
    if (match) return { matchId: match[1], inviteToken: match[2] };
    const legacy = /^#join=([A-Za-z0-9_-]{1,512})$/.exec(fragment);
    try {
      if (legacy) {
        const { matchId, side, token } = JSON.parse(atob(legacy[1].replaceAll("-", "+").replaceAll("_", "/")));
        if (validPlayer({ matchId, side, token })) return { player: { matchId, side, token } };
      }
    } catch {}
    throw new Error("Invalid invite link. Check the link or ask Player A for a new one.");
  }
  const UI = window.TacticalUI;
  const fleetHistory = UI.assemblyHistory();
  const Catalogue = window.CbeamsFleetCatalogue;
  const Play = window.CbeamsPlayState;
  const Commands = window.CbeamsPlayCommands;
  const adjutantPings = [];
  let adjutantFrame, adjutantDraftKey, adjutantDraftRevision = 0;
  const { secureSkirmish, SKIRMISH_V2, SKIRMISH_V3 } = window.CbeamsOrdinaryRules;
  const { minimumCommanderWindow } = window.CbeamsOrdinaryParameters;
  const Formation = window.CbeamsFormation;
  const PatternSchema = window.PatternSchema;
  const $ = id => document.getElementById(id), radians = d => Number(d) * Math.PI / 180, degrees = r => r * 180 / Math.PI;
  const arcFields = { sensor: ["sensorMode", "sensorPointTarget", "activeSensor", "sensorWidth"],
    shield: ["shieldEnabled", "shieldPointTarget", "shieldWidth"], deceiver: ["effect", "deceiverPointTarget", "deceptionWidth"] };
  const installedSystem = (ship, type) => ship.inventory?.some(m => m.type === type && !m.payloadId) || !!ship.modules[type];
  const sharedSystem = (ships, type) => !!ships.length && ships.every(s => installedSystem(s, type));
  const esc = text => String(text).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const state = { player: null, opponent: null, view: null, plan: null, selected: new Set(), groups: [], continued: [], held: [], paths: [], standingPaths: [], busy: false,
    // Rules v18: bandTask is the deceiver draft; analysis is planning-only display state, never sent.
    bandTask: { conceal: ["deceiver"], project: [], dirty: false }, analysis: { arc: 360 }, hoverContact: null,
    camera: { x: 0, y: 0, radius: 4500000 }, follow: null, markers: [], fleetSelection: null, picked: null, targeting: false,
    previewing: false, draftError: null, invalidDrafts: new Set(), previewVersion: 0, baseFlight: null, lastResolution: "",
    plot: null, layer: 0, boxMode: false, selectionBox: null, hoverTime: null, standingVersion: 0, standingPreviewing: false,
    coordination: [], standingCoordination: [], standingFormations: [],
    reconfigure: [], regroupUndo: [], moduleSelection: new Set(), modulePickup: false, dockPicking: false, dockTarget: null,
    dockMode: "dock", moduleSource: null, commandError: null, observationWarnings: [],
    prototypes: [], targetUndo: [], parameter: null, exitMarkers: [], mapPointer: null, forecastChosen: false, meetup: null, formation: null, orbitRecovery: null };
  let previewTimer, arrivalPrecision, deploymentCheck, deploymentCheckTimer;
  const Time = UI.timeProjection, timeHistory = [];
  const turnReplay = { matchId: null, side: null, time: -1, index: null, chunks: new Map(), loading: new Set(), playback: null, token: 0 };
  state.mapEpoch = null;
  const scrubber = UI.timeScrubber(document.body, setMapTime, toggleTurnPlayback, () => frameRecordedFleet(false));
  function stopTurnPlayback() {
    if (!turnReplay.playback) return;
    cancelAnimationFrame(turnReplay.playback.raf);
    turnReplay.playback = null;
  }
  function earliestOwnTrail(o = state.view) {
    let min = o?.time ?? 0;
    for (const s of o?.own || []) for (const p of s.trail || []) if (Number.isFinite(p.time) && p.time < min) min = p.time;
    return min;
  }
  function pastMinTime(o = state.view) {
    if (!o || !(o.time > 0)) return o?.time ?? 0;
    const sameReplay = turnReplay.index && turnReplay.matchId === o.matchId && turnReplay.side === o.side;
    return Math.min(
      timeHistory[0]?.time ?? o.time,
      Number.isFinite(o.turnReport?.startTime) ? o.turnReport.startTime : o.time,
      earliestOwnTrail(o),
      sameReplay && Number.isFinite(turnReplay.index.chunks?.[0]?.start) ? turnReplay.index.chunks[0].start : o.time,
    );
  }
  function shipLossEpoch(o, shipId) {
    let at = null;
    for (const e of o?.events || []) {
      if (e.shipId !== shipId || !["combat-kill", "surface-impact"].includes(e.type)) continue;
      const t = e.at ?? e.time;
      if (Number.isFinite(t)) at = at === null ? t : Math.min(at, t);
    }
    if (at !== null) return at;
    const dmg = o && Play.ownDamageSummary(Play.commander(o))?.ships?.find(d => d.shipId === shipId && d.status === "destroyed");
    return Number.isFinite(dmg?.firstAt) ? dmg.firstAt : null;
  }
  function ownTrackPoints(ship, epoch, o) {
    const map = new Map();
    for (const p of Time.track(timeHistory, ship.id, epoch, o))
      map.set(`${p.time}:${p.layer ?? 0}:${p.segment ?? 0}`, p);
    for (const p of [...(ship.trail || []), { time: o.time, x: ship.x, y: ship.y, layer: ship.layer ?? 0, segment: ship.layerSegment ?? 0 }]) {
      if (!Number.isFinite(p.time) || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      map.set(`${p.time}:${p.layer ?? 0}:${p.segment ?? 0}`, { time: p.time, x: p.x, y: p.y, layer: p.layer ?? 0, segment: p.segment ?? 0 });
    }
    return [...map.values()].sort((a, b) => a.time - b.time);
  }
  function interpolateTrail(points, epoch) {
    if (!points.length) return null;
    if (epoch <= points[0].time) return points[0];
    if (epoch >= points.at(-1).time) return points.at(-1);
    for (let i = points.length - 1; i >= 0; i--) {
      const a = points[i], b = points[i + 1];
      if (a.time > epoch) continue;
      if (!b || a.time === epoch || a.layer !== b.layer || a.segment !== b.segment || b.time <= a.time) return a;
      const f = (epoch - a.time) / (b.time - a.time);
      return { time: epoch, x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, layer: a.layer, segment: a.segment,
        vx: (b.x - a.x) / (b.time - a.time), vy: (b.y - a.y) / (b.time - a.time) };
    }
    return points[0];
  }
  async function loadReplayChunk(matchId, side, number, serial) {
    const key = `${side}:${number}`;
    if (turnReplay.chunks.has(key) || turnReplay.loading.has(key)) return;
    if (!window.CBEAMS_BUILD?.token) return;
    turnReplay.loading.add(key);
    try {
      const res = await fetch(`${basePath}/api/replays/${matchId}/chunks/${side}/${number}`, {
        headers: { "X-Cbeams-Token": window.CBEAMS_BUILD.token },
      });
      if (!res.ok) {
        if (serial === turnReplay.token && turnReplay.matchId === matchId && turnReplay.side === side)
          turnReplay.chunks.set(key, []);
        return;
      }
      const data = await res.json();
      if (serial !== turnReplay.token || turnReplay.matchId !== matchId || turnReplay.side !== side) return;
      const frames = Array.isArray(data) ? data : Array.isArray(data?.frames) ? data.frames : [];
      turnReplay.chunks.set(key, frames);
      if (frames.length && state.mapEpoch !== null && state.mapEpoch < state.view?.time) draw();
    } catch {
      if (serial === turnReplay.token && turnReplay.matchId === matchId && turnReplay.side === side)
        turnReplay.chunks.set(key, []);
    }
    finally { turnReplay.loading.delete(key); }
  }
  async function syncTurnReplay(view) {
    if (publicHosted && view?.phase !== "complete") return;
    if (!view || !(view.time > 0) || !state.player?.matchId || !window.CBEAMS_BUILD?.token || state.player.token === "fixture-only") return;
    if (turnReplay.matchId === view.matchId && turnReplay.side === view.side && turnReplay.time === view.time && turnReplay.index) return;
    const sameMatch = turnReplay.matchId === view.matchId && turnReplay.side === view.side;
    const serial = ++turnReplay.token;
    if (!sameMatch) { turnReplay.chunks.clear(); turnReplay.loading.clear(); turnReplay.index = null; }
    turnReplay.matchId = view.matchId; turnReplay.side = view.side; turnReplay.time = view.time;
    try {
      const res = await fetch(`${basePath}/api/replays/${state.player.matchId}`, {
        headers: { "X-Cbeams-Token": window.CBEAMS_BUILD.token },
      });
      if (!res.ok) return;
      const body = await res.json();
      if (serial !== turnReplay.token || state.view?.matchId !== view.matchId) return;
      if (body?.status === "ready" && body.index?.chunks?.length) {
        // Evict the previously trailing chunk so newly appended accepted frames reload cleanly.
        if (sameMatch && turnReplay.index?.chunks?.length)
          turnReplay.chunks.delete(`${view.side}:${turnReplay.index.chunks.length - 1}`);
        turnReplay.index = body.index;
        const start = Number.isFinite(view.turnReport?.startTime) ? view.turnReport.startTime : Math.max(0, view.time - 600);
        const chunks = body.index.chunks;
        const firstIdx = Math.max(0, chunks.findLastIndex(c => c.start <= start));
        const lastIdx = chunks.length - 1;
        for (let i = firstIdx; i <= lastIdx; i++) loadReplayChunk(state.player.matchId, view.side, i, serial);
        renderTime();
      }
    } catch { /* Live replay is optional; own trails and events remain available. */ }
  }
  function pastViewAt(epoch, o = state.view) {
    if (epoch >= o.time) return Time.at(timeHistory, o, epoch);
    const sameReplay = turnReplay.index && turnReplay.matchId === o.matchId && turnReplay.side === o.side;
    if (sameReplay) {
      const chunks = turnReplay.index.chunks || [];
      const n = chunks.findLastIndex(c => c.start <= epoch);
      if (n >= 0) {
        const key = `${o.side}:${n}`;
        let frames = turnReplay.chunks.get(key);
        if (!frames) loadReplayChunk(state.player.matchId, o.side, n, turnReplay.token);
        else if (frames.length) {
          if (n + 1 < chunks.length && epoch >= frames.at(-1).time) {
            const next = turnReplay.chunks.get(`${o.side}:${n + 1}`);
            if (next) frames = [...frames, ...next];
            else loadReplayChunk(state.player.matchId, o.side, n + 1, turnReplay.token);
          }
          let idx = frames.findLastIndex(f => f.time <= epoch);
          if (idx < 0) idx = 0;
          const before = frames[idx], after = frames[idx + 1];
          const span = after && after.time > before.time ? (epoch - before.time) / (after.time - before.time) : 0;
          const f = Math.max(0, Math.min(1, span));
          const own = (before.ships || []).map(s => {
            const next = after?.ships?.find(n => n.id === s.id);
            const liveShip = o.own.find(h => h.id === s.id);
            const canInterp = next && s.alive === next.alive && (s.layer ?? 0) === (next.layer ?? 0) && f > 0;
            const x = canInterp ? s.x + (next.x - s.x) * f : s.x;
            const y = canInterp ? s.y + (next.y - s.y) * f : s.y;
            const trail = ownTrackPoints(liveShip || s, epoch, o).filter(p => p.time <= epoch);
            return { ...liveShip, ...s, x, y, trail };
          });
          const contacts = (before.contacts || []).filter(c => (c.deliveredAt ?? c.receivedAt ?? before.time) <= epoch);
          const relic = before.relic ? { ...before.relic, bearings: (before.relic.bearings || []).filter(r => (r.receivedAt ?? before.time) <= epoch) } : null;
          return { time: before.time, requestedTime: epoch, side: o.side, own, contacts, relic,
            objectives: { ...(o.objectives || {}), score: before.score || o.objectives?.score }, fromReplay: true };
        }
      }
    }
    const recorded = timeHistory.findLast(s => Time.samePerspective(s, o) && s.time <= epoch);
    const base = recorded || o;
    const baseTime = recorded ? recorded.time : Math.min(epoch, Number.isFinite(o.turnReport?.startTime) ? o.turnReport.startTime : epoch);
    const own = o.own.map(s => {
      const prior = recorded?.own?.find(h => h.id === s.id);
      const pts = ownTrackPoints(s, epoch, o);
      const pose = interpolateTrail(pts, epoch);
      const lossAt = !s.alive ? shipLossEpoch(o, s.id) : null;
      const alive = s.alive ? true : prior ? prior.alive : (lossAt !== null ? epoch < lossAt : false);
      const x = pose ? pose.x : (prior || s).x, y = pose ? pose.y : (prior || s).y;
      const vx = Number.isFinite(pose?.vx) ? pose.vx : (prior || s).vx;
      const vy = Number.isFinite(pose?.vy) ? pose.vy : (prior || s).vy;
      const layer = pose?.layer ?? (prior || s).layer ?? 0;
      return { ...(prior || s), x, y, vx, vy, layer, alive, trail: pts.filter(p => p.time <= epoch) };
    });
    const contacts = (base.contacts || []).filter(c => (c.deliveredAt ?? c.receivedAt ?? baseTime) <= epoch);
    const relic = base.relic ? { ...base.relic, bearings: (base.relic.bearings || []).filter(r => (r.receivedAt ?? baseTime) <= epoch) } : null;
    return { time: baseTime, requestedTime: epoch, own, contacts, relic, objectives: base.objectives || o.objectives, fromReplay: false };
  }
  function playbackEffectsAt(epoch, view, o = state.view) {
    const persist = turnReplay.playback ? Math.max(4, turnReplay.playback.rate * 0.7) : 8;
    const out = [];
    const seenShip = new Set();
    const sameReplay = turnReplay.index?.effectsVersion === 1 && turnReplay.matchId === o.matchId && turnReplay.side === o.side;
    const ownStream = sameReplay ? (turnReplay.index.effects?.[o.side] || []) : [];
    for (const effect of ownStream) {
      const at = effect.visibleAt ?? effect.time;
      if (!Number.isFinite(effect.time) || effect.time > epoch || at > epoch) continue;
      const age = epoch - at;
      if (age > persist) continue;
      if (effect.truthOnly || effect.side && effect.side !== o.side) continue;
      out.push({ ...effect, age, persist });
      if (["shield", "damage"].includes(effect.kind))
        seenShip.add(`${effect.kind}:${Math.round(effect.time)}:${Math.round(effect.x)}`);
    }
    const shipAt = id => view.own.find(s => s.id === id) || o.own.find(s => s.id === id);
    const seenIncoming = new Set();
    for (const e of o.events || []) {
      const at = e.at ?? e.time;
      if (!Number.isFinite(at) || at > epoch || epoch - at > persist) continue;
      const age = epoch - at, ship = shipAt(e.shipId);
      if (!ship || !Number.isFinite(ship.x)) continue;
      if (e.type === "combat-light-received" && Number.isFinite(e.incidenceBearing)) {
        const key = `${ship.id}:${Math.round(at)}:${Math.round(e.incidenceBearing * 100)}`;
        if (!seenIncoming.has(key)) {
          seenIncoming.add(key);
          out.push({ kind: "incoming-beam", time: at, age, persist, layer: ship.layer ?? 0,
            x: ship.x, y: ship.y, bearing: e.incidenceBearing, sigma: e.incidenceBearingSigma ?? 0, shipId: ship.id });
        }
      } else if (e.type === "combat-kill" || e.type === "surface-impact") {
        out.push({ kind: "kill", time: at, age, persist, layer: ship.layer ?? 0, x: ship.x, y: ship.y, shipId: ship.id });
      } else if (e.type === "combat-damage" || e.type === "combat-module-destroyed") {
        if (!seenShip.has(`damage:${Math.round(at)}:${Math.round(ship.x)}`))
          out.push({ kind: "damage", time: at, age, persist, layer: ship.layer ?? 0, x: ship.x, y: ship.y, shipId: ship.id });
      } else if (e.type === "combat-shield") {
        if (!seenShip.has(`shield:${Math.round(at)}:${Math.round(ship.x)}`))
          out.push({ kind: "shield", time: at, age, persist, layer: ship.layer ?? 0, x: ship.x, y: ship.y, shipId: ship.id });
      } else if (e.type === "combat-fire" && !ownStream.length) {
        const contact = e.contactId && view.contacts.find(c => c.id === e.contactId && Number.isFinite(c.x) && (c.layer ?? 0) === (ship.layer ?? 0));
        out.push({ kind: "shot", time: at, age, persist, layer: ship.layer ?? 0, x: ship.x, y: ship.y,
          targetX: Number.isFinite(e.targetX) ? e.targetX : contact ? contact.x : null,
          targetY: Number.isFinite(e.targetY) ? e.targetY : contact ? contact.y : null,
          bearing: Number.isFinite(e.bearing) ? e.bearing : null,
          range: Number.isFinite(e.range) ? e.range : null, shipId: ship.id });
      }
    }
    for (const liveShip of o.own || []) {
      const ship = shipAt(liveShip.id);
      if (!ship || !Number.isFinite(ship.x)) continue;
      for (const g of liveShip.incomingBeams?.groups || []) {
        if (!Number.isFinite(g.bearing)) continue;
        for (const at of [g.firstAt, g.lastAt]) {
          if (!Number.isFinite(at) || at > epoch || epoch - at > persist) continue;
          const key = `${ship.id}:${Math.round(at)}:${Math.round(g.bearing * 100)}`;
          if (seenIncoming.has(key)) continue;
          seenIncoming.add(key);
          out.push({ kind: "incoming-beam", time: at, age: epoch - at, persist, layer: ship.layer ?? 0,
            x: ship.x, y: ship.y, bearing: g.bearing, sigma: g.bearingSigma ?? 0, shipId: ship.id });
        }
      }
    }
    return out;
  }
  function startTurnPlayback(fromEpoch) {
    const o = state.view;
    if (!o || o.phase === "deployment") return;
    const min = pastMinTime(o);
    if (!(min < o.time)) return;
    stopTurnPlayback();
    const defaultStart = Math.max(min, Number.isFinite(o.turnReport?.startTime) && o.turnReport.startTime < o.time ?
      o.turnReport.startTime : Math.max(min, o.time - 600));
    const start = Number.isFinite(fromEpoch) ? Math.max(min, Math.min(o.time - 1, fromEpoch)) : defaultStart;
    const span = Math.max(1, o.time - start);
    const rate = Math.max(6, Math.min(60, span / 10));
    const playback = { rate, lastWall: performance.now(), raf: 0 };
    turnReplay.playback = playback;
    setMapTime(start, true);
    const step = nowWall => {
      if (turnReplay.playback !== playback || !state.view) return;
      const dtWall = Math.min(0.1, Math.max(0, (nowWall - playback.lastWall) / 1000));
      playback.lastWall = nowWall;
      const next = (state.mapEpoch ?? start) + dtWall * playback.rate;
      if (next >= state.view.time) {
        stopTurnPlayback();
        setMapTime(null);
        return;
      }
      setMapTime(next, true);
      playback.raf = requestAnimationFrame(step);
    };
    playback.raf = requestAnimationFrame(step);
  }
  function toggleTurnPlayback() {
    if (turnReplay.playback) { stopTurnPlayback(); renderTime(); return; }
    const o = state.view;
    if (!o) return;
    const from = state.mapEpoch !== null && state.mapEpoch < o.time - 1 ? state.mapEpoch : undefined;
    startTurnPlayback(from);
  }
  function replayLastTurn() {
    const o = state.view;
    if (!o) return;
    const start = Math.max(pastMinTime(o), Number.isFinite(o.turnReport?.startTime) && o.turnReport.startTime < o.time ?
      o.turnReport.startTime : Math.max(pastMinTime(o), o.time - 600));
    startTurnPlayback(start);
  }
  function mapHorizon() {
    if (state.view.phase === "deployment") {
      const review = assemblyBodyRoute();
      return Math.max(1, review?.time ?? state.view.commandLimits?.defaultDuration ??
        (state.view.decisionCadence === "fixed-planning" ? 600 : state.view.rules.strategicTurn ?? 900));
    }
    return Math.max(1, Number($("forecastHorizon").value) || 21600,
      ...timePaths().map(p => (p.points.at(-1)?.time ?? state.view.time) - state.view.time));
  }
  const isViewingPast = () => !!(state.view && state.mapEpoch !== null && state.mapEpoch < state.view.time);
  function frameRecordedFleet(onlyIfEmpty = false) {
    if (!state.view || !isViewingPast()) return;
    const view = pastViewAt(state.mapEpoch, state.view);
    const localOwn = (view.own || []).filter(s => (s.layer ?? 0) === state.layer && Number.isFinite(s.x) && Number.isFinite(s.y));
    const pts = localOwn.length ? localOwn : (view.own || []).filter(s => Number.isFinite(s.x) && Number.isFinite(s.y));
    if (!pts.length) return;
    const t = transform();
    const errEl = $("error"), scrubEl = scrubber.element, toolsEl = document.querySelector(".mapTools"), layerEl = document.querySelector(".layer-stack");
    const padTop = 104;
    const padBottom = Math.max(110,
      (!errEl?.hidden ? t.height - errEl.getBoundingClientRect().top + 28 : 0),
      (!scrubEl?.hidden ? t.height - scrubEl.getBoundingClientRect().top + 28 : 0));
    const padLeft = 48;
    const padRight = Math.max(56,
      (!layerEl?.hidden ? t.width - layerEl.getBoundingClientRect().left + 24 : 0),
      (!toolsEl?.hidden ? Math.min(260, t.width - toolsEl.getBoundingClientRect().left + 24) : 0));
    if (onlyIfEmpty) {
      const visible = localOwn.some(s => {
        const q = t.point(s);
        return q.x >= padLeft && q.x <= t.width - padRight && q.y >= padTop && q.y <= t.height - padBottom;
      });
      if (visible) return;
    }
    if (!localOwn.length && Number.isFinite(pts[0].layer)) state.layer = pts[0].layer;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const s of pts) {
      minX = Math.min(minX, s.x); maxX = Math.max(maxX, s.x);
      minY = Math.min(minY, s.y); maxY = Math.max(maxY, s.y);
    }
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    const safeW = Math.max(320, t.width - padLeft - padRight);
    const safeH = Math.max(240, t.height - padTop - padBottom);
    const spanX = Math.max(4000, (maxX - minX) * 1.24);
    const spanY = Math.max(4000, (maxY - minY) * 1.24);
    const scaleX = safeW / spanX, scaleY = safeH / spanY;
    const desiredScale = Math.min(scaleX, scaleY);
    const halfMin = Math.min(t.width, t.height) * 0.45;
    const radius = Math.max(4000, halfMin / Math.max(1e-9, desiredScale));
    // Center recorded ships inside the unobstructed viewport between left edge and right Layer/Tools stack.
    const safeCenterX = padLeft + safeW / 2, safeCenterY = padTop + safeH / 2;
    const offsetPxX = safeCenterX - t.width / 2, offsetPxY = safeCenterY - t.height / 2;
    const scale = halfMin / radius;
    const wx = -offsetPxX / scale, wy = offsetPxY / scale;
    const c = Math.cos(-state.viewRotation), si = Math.sin(-state.viewRotation);
    const dx = wx * c - wy * si, dy = wx * si + wy * c;
    centerCamera({ x: cx + dx, y: cy + dy }, radius, false);
    draw();
  }
  function setMapTime(epoch, fromPlayback = false) {
    if (!state.view || state.view.phase === "deployment") return;
    const wasPast = isViewingPast();
    if (!fromPlayback) stopTurnPlayback();
    hideBurnCard();
    state.mapEpoch = epoch == null ? null : Math.max(pastMinTime(state.view),
      Math.min(state.view.time + mapHorizon(), epoch));
    if (state.mapEpoch === state.view.time) state.mapEpoch = null;
    if (state.mapEpoch !== null && !state.timeHUD) {
      state.timeHUD = ["phaseReadout", "relicSummary", "objectiveScore"].map(id => ({ id, text: $(id).textContent, html: $(id).innerHTML,
        ariaLabel: $(id).getAttribute("aria-label"), tip: $(id).dataset.tip, title: $(id).title }));
    } else if (state.mapEpoch === null) restoreTimeHUD();
    const past = isViewingPast();
    if (!wasPast && past) {
      state.preReplayCamera = { x: state.camera.x, y: state.camera.y, radius: state.camera.radius, layer: state.layer };
    } else if (wasPast && !past && state.preReplayCamera) {
      state.camera = { x: state.preReplayCamera.x, y: state.preReplayCamera.y, radius: state.preReplayCamera.radius };
      state.layer = state.preReplayCamera.layer;
      state.preReplayCamera = null;
    }
    document.body.classList.toggle("time-offset", state.mapEpoch !== null);
    const timeOff = state.mapEpoch !== null;
    if ($("playbackNotice")) {
      $("playbackNotice").hidden = !timeOff;
      $("playbackNotice").textContent = past ? "PLAYBACK VIEW · Viewing recorded turn · Live orders paused" : "PROJECTED VIEW · Forecast preview · Live orders paused";
    }
    if ($("playbackReturnNow")) $("playbackReturnNow").hidden = !timeOff;
    $("resolutionNote").textContent = past ? "" : state.lastResolution;
    $("resolutionNote").hidden = past || !state.lastResolution;
    renderCommit();
    renderErrors();
    draw();
    if (!wasPast && past) frameRecordedFleet(true);
  }
  function timeNow() {
    stopTurnPlayback();
    if (state.mapEpoch !== null) setMapTime(null);
  }
  function restoreTimeHUD() {
    for (const h of state.timeHUD || []) {
      $(h.id).innerHTML = h.html; $(h.id).dataset.tip = h.tip || ""; $(h.id).title = h.title;
      if (h.ariaLabel) $(h.id).setAttribute("aria-label", h.ariaLabel);
    }
    state.timeHUD = null;
  }
  function renderTime() {
    const o = state.view;
    scrubber.element.hidden = !o || o.phase === "deployment";
    if (scrubber.element.hidden) return;
    const now = o.time, time = state.mapEpoch ?? now, horizon = mapHorizon(), min = pastMinTime(o);
    const path = time < now ? null : selectedPath();
    const historicalShip = time < now ? pastViewAt(time, o).own.find(s => state.selected.has(s.id)) : null;
    const ticks = (path?.transitions || historicalShip?.flightProgress?.transitions?.filter(t => t.time <= time) || [])
      .map(t => ({ time: t.time, label: `Leg ${t.index + 1} arrival` }));
    (path?.points || []).forEach((p, i, points) => {
      if (p.mode !== points[i - 1]?.mode && (p.mode === "burn" || points[i - 1]?.mode === "burn"))
        ticks.push({ time: p.time, label: p.mode === "burn" ? "Burn start" : "Burn end" });
    });
    if (min < now) {
      const seenCombat = new Set(), seenFire = new Set();
      const addCombatTick = (at, label, kind = "combat") => {
        if (!Number.isFinite(at) || at < min || at > now) return;
        const bucket = `${kind}:${Math.round(at / 2)}`;
        const set = kind === "fire" ? seenFire : seenCombat;
        if (set.has(bucket)) return;
        set.add(bucket);
        ticks.push({ time: at, label, kind });
      };
      for (const e of o.events || []) {
        const at = e.at ?? e.time;
        if (["combat-kill", "combat-damage", "combat-module-destroyed", "combat-light-received", "surface-impact"].includes(e.type))
          addCombatTick(at, `${o.own.find(s => s.id === e.shipId)?.name || e.shipId || "Own hull"} · ${e.type.replace(/^combat-/, "")} at ${elapsed(at)}`, "combat");
        else if (e.type === "combat-fire")
          addCombatTick(at, `Own laser pulse at ${elapsed(at)}`, "fire");
      }
      const dmg = Play.ownDamageSummary(Play.commander(o));
      for (const s of dmg?.ships || []) if (Number.isFinite(s.firstAt))
        addCombatTick(s.firstAt, `${o.own.find(h => h.id === s.shipId)?.name || s.shipId} · ${s.status} at ${elapsed(s.firstAt)}`, "combat");
      const sameReplay = turnReplay.index?.effectsVersion === 1 && turnReplay.matchId === o.matchId && turnReplay.side === o.side;
      if (sameReplay) for (const eff of turnReplay.index.effects?.[o.side] || []) {
        if (eff.kind === "shot") addCombatTick(eff.time, `Own laser pulse at ${elapsed(eff.time)}`, "fire");
        else if (eff.kind === "damage") addCombatTick(eff.time, `Own hull damaged at ${elapsed(eff.time)}`, "combat");
      }
    }
    scrubber.update({ min, max: now + horizon, now, time, ticks, turn: Number($("duration").value) || 0,
      canPlay: min < now, playing: !!turnReplay.playback,
      text: state.mapEpoch === null ? "NOW · view only" : `${Time.tag(time - now)} ${time < now ? (turnReplay.playback ? "replaying" : "recorded") : "projected"}`,
      past: min < now ? `${Time.tag(min - now)} recorded` : "recording from NOW",
      future: `${Time.tag(horizon)} forecast` });
    const commit = $("commitStrip").getBoundingClientRect();
    const width = scrubber.element.offsetWidth;
    const left = adjutant ? 444 : 10;
    const beside = commit.left > left + width + 20;
    Object.assign(scrubber.element.style, { left: `${left}px`, bottom: `${beside ? 10 : innerHeight - commit.top + 8}px` });
    document.body.style.setProperty("--time-top", `${innerHeight - scrubber.element.getBoundingClientRect().top + 8}px`);
  }
  document.addEventListener("keydown", e => {
    if (!state.view || state.view.phase === "deployment" || e.ctrlKey || e.metaKey || e.altKey ||
      document.querySelector("dialog[open]") || e.target.matches("input:not(#mapTime),textarea,select,[contenteditable=true]")) return;
    if (e.key === "End") { e.preventDefault(); setMapTime(null); }
    if (["[", "]", ",", ".", "{", "}", "<", ">"].includes(e.key)) {
      e.preventDefault(); setMapTime((state.mapEpoch ?? state.view.time) + (["[", ",", "{", "<"].includes(e.key) ? -1 : 1) * (e.shiftKey ? 3600 : 300));
    }
  });
  document.addEventListener("pointerdown", e => {
    if (state.mapEpoch === null || scrubber.element.contains(e.target)) return;
    if (e.target.closest(".planner,#targetParameter,#meetupEditor,#trajectoryEditor,#roll")) timeNow();
  }, true);
  document.addEventListener("click", e => {
    if (e.target.closest('[data-open-dialog],#setupOptions,#mapObject,#focusRelic')) timeNow();
  }, true);
  const defaultDisplay = { overlays: { paths: true, orbits: true, evidence: true, spectra: true, allLayers: false, moduleArcs: true },
    fadedLayers: { 0: false, 1: false, 2: false },
    keys: { fit: "f", burn: "n", clearBurn: "delete", box: "b", paths: "t", orbits: "o", evidence: "i", allLayers: "l", regroup: "g", viewGateway: "h", dock: "d", threats: "j", emergency: "e", terminal: "a", evasive: "x", formation: "q", spectra: "p", moduleArcs: "m" } };
  let display = structuredClone(defaultDisplay);
  const POWERED = new Set(["burn", "escape", "evasive", "orbit", "rendezvous", "capture", "intercept", "strike", "waypoint", "translate"]);
  const defaultBurnSpan = 60, coastPreviewSpan = 300;
  const maxDraftBytes = 256 * 1024;
  const draftKey = o => `cbeams-system-draft:${o.matchId}:${o.side}`;
  const draftBoundary = o => [o.matchId, o.side, o.turn, o.time, o.boundaryRevision];
  const planningDraft = o => o?.phase === "planning" && !o.submitted && !o.resolving;
  const canCacheDraft = o => o?.matchId === state.player?.matchId && o?.side === state.player?.side &&
    Number.isSafeInteger(o?.boundaryRevision);
  function warheadClosing(c, o) {
    if (!Number.isFinite(c.vx) || !Number.isFinite(c.vy)) return false;
    const ships = (o.own || []).filter(s => Number.isFinite(s.x) && (s.layer ?? 0) === (c.layer ?? 0));
    const s = ships.reduce((best, s) => !best || Math.hypot(s.x - c.x, s.y - c.y) < Math.hypot(best.x - c.x, best.y - c.y) ? s : best, null);
    return !!s && (c.x - s.x) * (c.vx - (s.vx || 0)) + (c.y - s.y) * (c.vy - (s.vy || 0)) < 0;
  }
  const elapsed = seconds => `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m ${Math.floor(seconds % 60)}s`;
  const durationText = seconds => seconds >= 3600 ? `${number(seconds / 3600)} h` :
    seconds >= 60 ? `${number(seconds / 60)} min` : `${number(seconds)} s`;
  const number = x => Number(x).toLocaleString(undefined, { maximumFractionDigits: 1 });
  const normDegrees = rad => ((degrees(rad) % 360) + 360) % 360;
  const headingText = rad => `${(Math.round(normDegrees(rad) * 10) % 3600 / 10).toFixed(1)}°`;
  const humanContactName = id => {
    if (!id || typeof id !== "string") return "";
    if (/^contact-[ab]-\d+-\d+$/i.test(id)) return "Contact " + id.slice(8);
    if (/^trk-/.test(id)) return "Track " + id.slice(4).replace(/(^|-)([a-z])/g, (_, sep, ch) => (sep ? "-" : "") + ch.toUpperCase());
    if (/^contact-/.test(id)) return "Contact " + id.slice(8);
    return id;
  };
  const observationAge = (o, contact) => {
    const age = Play.contactAge(o, contact);
    return age === null ? "unknown" : `${number(age)} s`;
  };
  const bearingText = c => `${number(normDegrees(c.bearing))}°${Number.isFinite(c.bearingSigma) ?
    ` ±${number(degrees(c.bearingSigma))}° (1σ)` : ""}`;
  const reportSource = c => c.sourceId ?? c.origin?.observerId ?? c.measurement?.originReceiverId ?? c.ownerId;
  const publicProfile = (o = state.view) => o?.rules?.objectiveVisibility === "public-starting-sites-v1";
  function publicSites(o = state.view) {
    return publicProfile(o) ? (o.publicRelicSites || []).filter(site => site.knowledge === "public-starting-site" &&
      site.initialEpoch === 0 && o.bodies.some(body => body.id === site.bodyId)) : [];
  }
  const publicSite = bodyId => publicSites().some(site => site.bodyId === bodyId);
  const bodyLabel = body => `${body.name}${publicSite(body.id) ? " · PUBLIC START t0" : ""}`;
  async function request(action = "", body, create = false, signal, player = state.player) {
    const url = `${basePath}/api/system/matches${create ? "" : `/${encodeURIComponent(player.matchId)}${action ? "/" + action : ""}`}`;
    const headers = { "Content-Type": "application/json" };
    if (create) headers["X-Cbeams-Token"] = window.CBEAMS_BUILD.token;
    else if (player.token) headers.Authorization = `Bearer ${player.token}`;
    if ((action === "pattern" || create && body?.patternTest ||
      ["deploy", "validate"].includes(action) && body?.plan?.ships?.some(s => s.deployFormed)) && sortieLibrary.capability)
      headers["X-Cbeams-Pattern-Capability"] = sortieLibrary.capability;
    if (action === "opponent" && body) headers["X-Cbeams-Token"] = window.CBEAMS_BUILD.token;
    if (action === "validate" && body?.phase === "deployment") headers.Prefer = "cbeams-outcome";
    const response = await fetch(url, { method: body ? "POST" : "GET", headers, signal, ...(body ? { body: JSON.stringify(body) } : {}) });
    const value = await response.json().catch(error => { if (response.ok) throw error; return {}; });
    if (!response.ok || value.ok === false) throw Object.assign(new Error(value.error || `HTTP ${response.status}`),
      { issues: value.issues, code: value.code, status: response.status });
    return value;
  }
  async function work(fn) {
    if (state.busy) return;
    state.busy = true; document.body.classList.add("busy"); clearError();
    document.querySelectorAll("button").forEach(b => { if (b.getAttribute("aria-disabled") !== "true") b.disabled = true; });
    try { await fn(); }
    catch (error) { showError(error); }
    finally { state.busy = false; document.body.classList.remove("busy"); document.querySelectorAll("button").forEach(b => b.disabled = false); render(); }
  }
  function accept(view) {
    const before = Time.samePerspective(state.view, view) ? state.view : null,
      changed = !before || before.turn !== view.turn || before.time !== view.time || before.phase !== view.phase ||
        before.boundaryRevision !== view.boundaryRevision,
      sealed = !!before && planningDraft(before) && !planningDraft(view);
    const prevSelectedShip = before && state.selected.size ? before.own?.find(s => state.selected.has(s.id)) : null;
    const prevSelectedVisible = (() => {
      if (!prevSelectedShip || (prevSelectedShip.layer ?? 0) !== state.layer || !canvas.clientWidth) return false;
      const t0 = transform(), q0 = t0.point(prevSelectedShip);
      return q0.x >= 0 && q0.x <= t0.width && q0.y >= 0 && q0.y <= t0.height;
    })();
    if (before?.matchId === view.matchId && view.time > before.time) {
      const dt = view.time - before.time, rollout = view.rollout;
      const causes = humanRolloutCauses(view);
      const timing = rollout ? ` · requested ${number(rollout.requestedDuration)} / agreed ${number(rollout.agreedDuration)} s` : "";
      state.lastResolution = causes.length ? `+${number(dt)} s · ${formatRolloutCauses(causes, 4)}` : `+${number(dt)} s · window complete`;
      state.lastResolutionTip = `+${number(dt)} s${timing}` + (causes.length ? "\n" + causes.flatMap(c => c.details || [c.text]).join("\n") : " · window complete");
    }
    if (before?.matchId !== view.matchId || before?.time !== view.time) {
      stopTurnPlayback();
      state.mapEpoch = null; restoreTimeHUD(); document.body.classList.remove("time-offset");
      if ($("playbackNotice")) $("playbackNotice").hidden = true;
      if ($("playbackReturnNow")) $("playbackReturnNow").hidden = true;
    }
    Time.record(timeHistory, view);
    state.view = view;
    if (!before || before.phase !== view.phase || before.turn !== view.turn) rememberMatch(view);
    syncTurnReplay(view);
    document.body.classList.remove("pre-game");
    canvas.tabIndex = 0;
    state.viewRotation = Math.PI - (view.arrival?.bearing || 0);
    try { state.concessionPending = JSON.parse(localStorage.getItem(concessionKey()) || "null"); }
    catch { state.concessionPending = null; }
    if (!before || before.matchId !== view.matchId) {
      state.layer = view.arrival?.layer ?? 0; $("layerSelect").value = state.layer;
    }
    const translated = view.own.find(s => state.selected.has(s.id) && before?.own.some(old => old.id === s.id && (old.layer ?? 0) !== (s.layer ?? 0)));
    if (translated) {
      const ratio = view.rules.layerScales[translated.layer] / view.rules.layerScales[state.layer];
      state.camera.x *= ratio; state.camera.y *= ratio; state.camera.radius *= ratio;
      state.layer = translated.layer; $("layerSelect").value = state.layer; state.picked = null;
      $("mapSelection").textContent = `${translated.name} · L${translated.layer}`;
    } else if (before?.matchId === view.matchId && view.time > before.time && prevSelectedVisible && prevSelectedShip) {
      const updated = view.own.find(s => s.id === prevSelectedShip.id && s.alive && (s.layer ?? 0) === state.layer);
      if (updated && canvas.clientWidth) {
        const t1 = transform(), q1 = t1.point(updated);
        if (q1.x < 36 || q1.x > t1.width - 36 || q1.y < 84 || q1.y > t1.height - 96) {
          centerCamera(updated, state.camera.radius, true);
        }
      }
    }
    if (sealed) {
      state.draftRestored = null;
      state.draftCacheNotice = "";
    }
    if (changed) {
      state.draftCache = null;
      state.draftRestored = null;
      state.draftCacheNotice = "";
      state.formation = null;
      state.sealPulse = null;
      state.calloutReanchor = view.phase === "planning";
      const meet = state.meetup;
      state.meetup = meet && !meet.joint && before?.matchId === view.matchId && view.phase === "planning" &&
        meet.shipIds.every(id => {
          const ship = view.own.find(s => s.id === id), leg = ship?.flight?.legs?.[0];
          return ship?.alive && ship.flight.mode === "sequence" && ship.flight.legs.length === 1 && leg.mode === "waypoint" &&
            leg.point.x === meet.point.x && leg.point.y === meet.point.y && leg.positionTolerance === meet.range && leg.velocityTolerance === meet.speed;
        }) ? { ...meet, standing: true } : null;
      state.prototypes = []; state.targetUndo = []; state.parameter = null; state.exitMarkers = []; state.regroupUndo = [];
      targetMenu?.close(false);
      sensorCueMenu.close(false);
      cancelModuleArc(false);
      clearTimeout(previewTimer); state.previewVersion++; state.groups = []; state.continued = []; state.held = []; state.reconfigure = []; state.moduleSelection.clear(); state.paths = []; state.standingPaths = [];
      state.sortieReview = state.sortieStaged = null;
      state.strikeStaged = null; closeStrikeEditor(true);
      state.sortieRecalls = [];
      state.sortieRecallForecast = state.sortieRecallError = null;
      state.sortieRecallPending = false;
      invalidateSortie();
      if (before?.matchId !== view.matchId) $("patternSortie").open = false;
      state.coordination = []; state.standingCoordination = []; state.standingFormations = [];
      state.previewResult = null; state.comparison = null;
      state.draftError = null; state.invalidDrafts.clear(); state.previewing = false; state.targeting = false;
      state.plot = null;
      state.burnFit = null;
      state.targetSnapshot = null; state.standingVersion++; state.standingPreviewing = false;
      if (before?.matchId !== view.matchId) {
        state.arrivalDraft = null; state.arrivalReview = null;
        $("arrivalSolver").hidden = true;
      }
    }
    if (view.phase === "deployment" && !state.plan) {
      fleetHistory.clear();
      state.plan = structuredClone(view.plan); state.fleetSelection = null; state.assemblySelection = new Set();
      if (view.patternTest) {
        const { carrier, reserve } = view.patternTest, id = `${view.side}-pattern`;
        const setup = (id, name, modules, offset) => {
          const systems = structuredClone(view.plan.ships[0].systems);
          for (const settings of Object.values(systems)) delete settings.groups;
          return { id, name, modules: { ...modules }, offset, systems };
        };
        state.plan.ships = [setup(id, "Pattern carrier", carrier, -10)];
        if (Object.keys(reserve).length) state.plan.ships.push(setup(`${view.side}-reserve`, "Test reserve", reserve, 10));
        delete state.plan.arrivalGroups;
        state.fleetSelection = id; state.assemblySelection.add(id);
      }
      state.arrivalGroups = state.plan.arrivalGroups || [{ id: "G1", entryBearing: state.plan.bearing, heading: state.plan.heading, speed: state.plan.speed }];
      if (!state.plan.arrivalGroups) state.plan.ships.forEach(s => { s.arrivalGroup = "G1"; });
      state.plan.arrivalGroups = state.arrivalGroups;
      Object.assign(state.plan, { bearing: state.arrivalGroups[0].entryBearing, heading: state.arrivalGroups[0].heading, speed: state.arrivalGroups[0].speed });
      buildFleet();
    }
    if (before?.phase === "deployment" && view.phase === "planning" && state.fleetSelection) state.selected.add(state.fleetSelection);
    if ((changed || sealed) && !planningDraft(view) && canCacheDraft(view)) removeCachedDraft();
    const restored = changed && planningDraft(view) && restoreCachedDraft();
    if (changed && !restored && view.phase === "planning" && view.turn === 0 && !view.submitted && view.patternTest)
      queueMicrotask(() => stageTestPattern(view));
    $("intro").hidden = true;
    render();
    if (changed) {
      loadSelection();
      if (view.phase === "deployment") { fitSystem(); fitDeployment(); }
      if (view.phase === "planning") {
        if (restored) {
          timeNow();
          const ship = editableSelection()[0], flight = state.groups.find(g => g.shipIds.includes(ship?.id))?.flight;
          if (ship) {
            if (state.selected.size === 1) $("mapObject").value = ship.id;
            centerCamera(ship, (ship.layer ?? 0) ? 2500 : 45000);
          }
          if (flight?.mode === "burn") state.burnFit = { id: ship.id, layer: state.layer };
          if (state.plot?.legs[0]?.mode === "burn") Object.assign(state.plot, { fitPending: true, fitCoast: true });
          previewDraft();
        } else if (before?.phase === "deployment" && state.layer > 0) {
          const ownLocal = view.own.filter(s => s.alive && (s.layer ?? 0) === state.layer);
          if (ownLocal.length) {
            const pts = [...ownLocal];
            const gates = localGateways(state.layer);
            if (gates.length) {
              const cx = ownLocal.reduce((a, s) => a + s.x, 0) / ownLocal.length;
              const cy = ownLocal.reduce((a, s) => a + s.y, 0) / ownLocal.length;
              const nearGate = [...gates].sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy))[0];
              if (nearGate && Math.hypot(nearGate.x - cx, nearGate.y - cy) < (view.rules.outerRadius || 4000000) * (view.rules.layerScales?.[state.layer] ?? 1) * 0.65)
                pts.push(nearGate);
            }
            const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
            const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
            const maxR = (view.rules.outerRadius || 4000000) * (view.rules.layerScales?.[state.layer] ?? 1) * 1.12;
            centerCamera({ x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 },
              Math.min(maxR, Math.max(state.layer ? 24000 : 80000, span * 0.85)));
          }
        }
        standingPreview();
      }
      if (before?.phase === "deployment" && view.phase === "planning" && state.arrivalDraft) forecastArrivalDraft();
    }
    if (adjutant && state.player?.matchId && view.side) {
      if (before?.matchId !== view.matchId || before?.side !== view.side) adjutantPings.length = 0;
      $("adjutantDock").hidden = false;
      adjutant.onView({ matchId: state.player.matchId, side: view.side,
        intro: view.preset !== window.TutorialScenario.PRESET_ID && view.turn === 0 && (view.phase === "deployment" ? "intro-deployment" :
          view.phase === "planning" && before?.phase === "deployment" && before.matchId === view.matchId ? "intro-planning" : null),
        captainLines: view.phase === "planning" && before?.matchId === view.matchId && before.side === view.side &&
          view.turn > before.turn ? adjutantCaptainLines(view, before) : [] });
    }
    updateTutorial();
  }
  function download(name, value) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
    const a = document.createElement("a"); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  $("deploymentCommit").before($("fleetBuilder"));
  function syncArrivalGroups() {
    const ids = new Set(state.plan.ships.map(s => s.id));
    state.arrivalGroups ||= [];
    state.arrivalGroups = state.arrivalGroups.filter(g => state.plan.ships.some(s => s.arrivalGroup === g.id));
    if (!state.arrivalGroups.length && ids.size) state.arrivalGroups.push({ id: "G1", entryBearing: state.plan.bearing, heading: state.plan.heading, speed: state.plan.speed });
    for (const s of state.plan.ships) if (!s.arrivalGroup) s.arrivalGroup = state.arrivalGroups[0].id;
    state.plan.arrivalGroups = state.arrivalGroups;
    state.assemblySelection ||= new Set();
    for (const id of state.assemblySelection) if (!ids.has(id)) state.assemblySelection.delete(id);
  }
  function arrivalShipIds(group) { return state.plan.ships.filter(s => s.arrivalGroup === group.id).map(s => s.id); }
  function freeArrivalOffset(ships, groupId) {
    const arrival = state.view.arrival, scale = state.view.rules.layerScales[arrival.layer];
    const groups = new Map(state.arrivalGroups.map(group => [group.id, group]));
    const angle = groups.get(groupId)?.entryBearing ?? arrival.bearing;
    const pose = (bearing, offset) => [arrival.radius * Math.cos(bearing) - scale * offset * Math.sin(bearing),
      arrival.radius * Math.sin(bearing) + scale * offset * Math.cos(bearing)];
    const existing = ships.map(({ offset, arrivalGroup }) => ({ offset, arrivalGroup,
      xy: pose(groups.get(arrivalGroup)?.entryBearing ?? arrival.bearing, offset) }));
    for (let offset = -90000; offset <= 100000; offset += 500) {
      const [x, y] = pose(angle, offset);
      if (existing.every(s => Math.abs(offset - s.offset) >= 5 && (arrival.placement?.fixed ||
        Math.hypot(s.xy[0] - x, s.xy[1] - y) >= Math.max(5 * scale, s.arrivalGroup === groupId ? 0 : 2.4)))) return offset;
    }
    throw new Error("No free offset for this entry. Move the arrival group or split the fleet between entries.");
  }
  function arrivalGroupName(group) {
    const ships = state.plan.ships.filter(s => s.arrivalGroup === group.id);
    const name = state.arrivalGroups.length === 1 ? "Fleet entry" : `${ships[0].name} entry`;
    return `${name} · ${ships.length} ship${ships.length === 1 ? "" : "s"}`;
  }
  function newArrivalGroup(base, distinct = false) {
    let i = 1; while (state.arrivalGroups.some(g => g.id === `G${i}`)) i++;
    const group = { ...base, id: `G${i}` };
    if (distinct) {
      const scales = state.view.rules.layerScales;
      const projectedRadius = state.view.arrival.radius * scales[state.layer] / scales[state.view.arrival.layer];
      const step = Math.max(.07, 52 / (projectedRadius * transform().scale));
      const { bearing: center, placement } = state.view.arrival, orbital = placement?.phase;
      const candidates = Array.from({ length: 24 }, (_, n) => base.entryBearing + (n % 2 ? -1 : 1) * Math.ceil((n + 1) / 2) * step)
        .filter(a => orbital || Math.abs(Math.atan2(Math.sin(a - center), Math.cos(a - center))) <= Math.PI / 4);
      const clearance = a => Math.min(...state.arrivalGroups.map(g => Math.abs(Math.atan2(Math.sin(a - g.entryBearing), Math.cos(a - g.entryBearing)))));
      const fallback = Array.from({ length: 33 }, (_, n) => center - Math.PI / 4 + n * Math.PI / 64);
      group.entryBearing = candidates.find(a => clearance(a) >= step * .95) ??
        [...candidates, ...fallback].sort((a, b) => clearance(b) - clearance(a))[0];
      group.heading += group.entryBearing - base.entryBearing;
    }
    state.arrivalGroups.push(group);
    return group;
  }
  function activeArrival() {
    const ship = state.plan.ships.find(s => s.id === state.fleetSelection);
    return state.arrivalGroups.find(g => g.id === ship?.arrivalGroup) || state.arrivalGroups[0];
  }
  const fixedAttackEntry = arrival => arrival?.placement?.fixed && arrival.placement.role === "attacker";
  function setAttackBearing(group, bearing) {
    group.entryBearing = bearing;
    group.heading = bearing + Math.PI;
    if (group === state.arrivalGroups[0]) Object.assign(state.plan, { bearing, heading: group.heading });
  }
  const captureFleet = () => ({
    ships: structuredClone(state.plan.ships), groups: structuredClone(state.arrivalGroups),
    vector: { bearing: state.plan.bearing, heading: state.plan.heading, speed: state.plan.speed },
    arrivalDraft: state.arrivalDraft ? structuredClone(state.arrivalDraft) : null,
    selection: state.fleetSelection, selected: [...state.assemblySelection],
  });
  function saveFleetUndo(label, replacesFleet = false) { fleetHistory.record(captureFleet(), label, replacesFleet); }
  function fleetModel() {
    syncArrivalGroups();
    const warnings = Play.sectorObstruction(Play.commander(state.view), state.plan);
    return { ships: state.plan.ships.map(ship => ({ ...ship, laneWarning: warnings.find(w => w.shipId === ship.id) })),
      scope: `${state.view.matchId}:${state.view.side}`,
      costs: state.view.costs, selectedId: state.fleetSelection,
      selectedIds: [...state.assemblySelection], arrivalGroups: state.arrivalGroups, disabled: state.busy || state.view.submitted,
      disabledReasons: [state.busy ? "Unavailable: a fleet request is in progress." : null,
        state.view.submitted ? "Unavailable: the fleet is deployed; awaiting the other player." : null].filter(Boolean) };
  }
  function groupArrivals(detach = false) {
    if (state.busy || state.view.submitted) return;
    const ids = detach ? [state.fleetSelection].filter(Boolean) : [...state.assemblySelection];
    if (!ids.length || !detach && ids.length < 2) return;
    saveFleetUndo(detach ? "Detached an arrival vector." : "Grouped the arrival vectors.");
    const base = state.arrivalGroups.find(g => g.id === state.plan.ships.find(s => s.id === ids[0]).arrivalGroup);
    const group = newArrivalGroup(base, detach);
    state.plan.ships.filter(s => ids.includes(s.id)).forEach(s => { s.arrivalGroup = group.id; });
    state.assemblySelection = new Set(ids);
    syncArrivalGroups(); clearError(); buildFleet(); draw();
  }
  const fleetEditor = UI.fleetEditor($("fleetBuilder"), {
    spatial: true, rail: true, ordinary: true, chrome: $("deployment"), budget: () => state.view.rules.budget, physics: () => state.view?.physics,
    countChanged: updateCommitAvailability,
    emergencyMultiplier: () => state.view?.rules?.emergencyPower?.multiplier,
    emptyDrop: el => el?.id === "map",
    expanded: () => requestAnimationFrame(() => { if (state.view) draw(); }),
    contextMenu: () => targetMenu,
    rename(id, name, label) {
      const ship = state.plan.ships.find(s => s.id === id);
      saveFleetUndo(label);
      ship.name = name;
      buildFleet(); draw();
    },
    duplicate(id) {
      const ship = state.plan.ships.find(s => s.id === id);
      const cost = s => Object.entries(s.modules).reduce((n, [k, v]) => n + (state.view.costs[k] || 0) * v, 0);
      if (state.plan.ships.reduce((n, s) => n + cost(s), cost(ship)) > state.view.rules.budget) {
        showError({ message: "Duplicate exceeds the hardware budget. Refund modules first." }); return;
      }
      let i = 1; while (state.plan.ships.some(s => s.id === `${state.view.side}-${i}`)) i++;
      const copy = structuredClone(ship); copy.id = `${state.view.side}-${i}`; copy.name = `${ship.name} copy`.slice(0, 60);
      delete copy.placement;
      const rewritePrefix = value => {
        if (typeof value === "string") return value.replaceAll(`${ship.id}:`, `${copy.id}:`);
        if (Array.isArray(value)) return value.map(rewritePrefix);
        if (value && typeof value === "object") {
          const out = {};
          for (const [k, v] of Object.entries(value)) out[k.replaceAll(`${ship.id}:`, `${copy.id}:`)] = rewritePrefix(v);
          return out;
        }
        return value;
      };
      copy.systems = rewritePrefix(copy.systems);
      try { copy.offset = freeArrivalOffset(state.plan.ships, copy.arrivalGroup); }
      catch (error) { showError(error); return; }
      saveFleetUndo(`Duplicated ${ship.name}.`); state.plan.ships.push(copy); state.fleetSelection = copy.id;
      clearError(); buildFleet(); draw();
    },
    group: () => groupArrivals(), detach: () => groupArrivals(true),
    resetArrivals() {
      if (state.busy || state.view.submitted) return;
      saveFleetUndo("Reset to one arrival vector.");
      const p = state.view.plan;
      state.arrivalGroups = [{ id: "G1", entryBearing: p.bearing, heading: p.heading, speed: p.speed }];
      state.plan.ships.forEach(s => { s.arrivalGroup = "G1"; });
      Object.assign(state.plan, { bearing: p.bearing, heading: p.heading, speed: p.speed });
      clearError(); buildFleet(); draw();
    },
    selectMany(ids, additive) {
      if (!additive) state.assemblySelection.clear();
      ids.forEach(id => state.assemblySelection.add(id));
      state.fleetSelection = ids.at(-1) || null; buildFleet(); draw();
    },
    select(id, e) {
      if (!e?.shiftKey) state.assemblySelection.clear();
      if (id) {
        if (e?.shiftKey && state.assemblySelection.has(id)) state.assemblySelection.delete(id); else state.assemblySelection.add(id);
      }
      state.fleetSelection = id; buildFleet(); draw();
    },
    change(action) {
      if (state.busy || state.view.submitted) return;
      try {
        const result = UI.fleetEdit(state.plan.ships, action, (ships, source) => {
          let i = 1; while (ships.some(s => s.id === `${state.view.side}-${i}`)) i++;
          const arrivalGroup = source?.arrivalGroup || activeArrival()?.id;
          const offset = freeArrivalOffset(ships, arrivalGroup);
          const systems = structuredClone(state.view.plan.ships[0].systems);
          for (const part of Object.values(systems)) { delete part.groups; if (part.targetId) part.targetId = null; }
          return { id: `${state.view.side}-${i}`, name: `Vessel ${i}`, modules: {}, offset, systems, arrivalGroup };
        });
        saveFleetUndo(UI.assemblyEditLabel(action, state.plan.ships, result));
        state.plan.ships = result.ships; state.fleetSelection = result.selectedId;
        state.assemblySelection = new Set(result.selectedId ? [result.selectedId] : []);
        clearError(); buildFleet(); draw();
      } catch (error) { showError(error); return false; }
    },
  });
  function buildFleet() {
    const p = state.plan;
    syncArrivalGroups();
    if (state.fleetSelection && !p.ships.some(s => s.id === state.fleetSelection)) state.fleetSelection = p.ships[0]?.id || null;
    if (arrivalPrecision && (activeArrival()?.id !== arrivalPrecision.groupId ||
      (state.fleetSelection || p.ships[0]?.id) !== arrivalPrecision.shipId)) closeArrivalPrecision(false);
    fleetEditor.render(fleetModel());
    $("fleetDetails").replaceChildren();
    budget(); renderFleetExamples(); renderAssemblyKit();
  }
  function budget() {
    for (const [id, ready, action] of [["undoFleet", fleetHistory.canUndo, "undo"], ["redoFleet", fleetHistory.canRedo, "redo"]])
      UI.controlAvailability($(id), [!ready && `No assembly edit to ${action}.`, state.view.submitted && "Fleet sealed.", state.busy && "Request in progress."].filter(Boolean));
    const spent = state.plan.ships.reduce((sum, s) => sum + Object.entries(s.modules).reduce((n, [k, v]) => n + state.view.costs[k] * v, 0), 0);
    const allowance = state.view.rules.budget;
    const remaining = allowance - spent, exact = state.view.rules.deploymentBudgetPolicy === "exact-v1";
    $("budget").textContent = UI.budgetReadout(spent, allowance); $("budget").className = "budget-readout" + (remaining < 0 || exact && remaining !== 0 ? " budgetBad" : "");
    $("deploymentBudgetWarning").hidden = remaining >= 0 || state.view.submitted;
    updateCommitAvailability();
    updateTutorial();
  }
  function renderFleetExamples() {
    const o = state.view, allowance = Number($("pointsBudget").value);
    function options(select, entries, prompt) {
      const key = `${prompt}:${entries.map(entry => entry.id).join(",")}`;
      if (select.dataset.catalogueKey !== key) {
        const value = select.value;
        select.replaceChildren(new Option(prompt, ""), ...entries.map(entry => {
          const option = new Option(`${entry.name} · ${entry.shipCount} ships`, entry.id);
          option.dataset.tip = entry.role;
          return option;
        }));
        if (entries.some(entry => entry.id === value)) select.value = value;
        select.dataset.catalogueKey = key;
      }
      return entries.find(entry => entry.id === select.value);
    }
    const entries = o ? Catalogue.index(o.costs, allowance) :
      Catalogue.examples.filter(entry => entry.totalCost === allowance).map(entry => ({
        id: entry.id, name: entry.name, cost: entry.totalCost, role: entry.role,
        shipCount: entry.ships.reduce((n, ship) => n + ship.count, 0) }));
    const selected = options($("fleetExample"), entries, entries.length ? "Default fleet" : `Fitted proposal · ${allowance} pts`);
    UI.controlAvailability($("loadFleetExample"), [state.busy && "Wait for the current request.",
      !o || o.phase !== "deployment" ? "Available during assembly." : "",
      o?.submitted && "Fleet deployment is sealed.",
      !selected && (entries.length ? "Choose a doctrine." : "No hand-designed doctrine at this budget. Edit the fitted proposal."),
      selected && selected.cost !== o?.rules.budget && `The template costs ${selected.cost}; this match allows ${o?.rules.budget ?? allowance}.`].filter(Boolean));
    const assemblyEntries = o ? Catalogue.index(o.costs, o.rules.budget) : [];
    const matchedDoctrine = assemblyEntries.find(entry => {
      const def = Catalogue.get(entry.id);
      if (!def || !state.plan?.ships?.length) return false;
      const expected = def.ships.flatMap(sh => Array.from({ length: sh.count }, () =>
        Object.entries(sh.modules).filter(([, v]) => v > 0).sort().map(([k, v]) => `${k}:${v}`).join(","))).sort();
      const actual = state.plan.ships.map(sh =>
        Object.entries(sh.modules || {}).filter(([, v]) => v > 0).sort().map(([k, v]) => `${k}:${v}`).join(",")).sort();
      return expected.length === actual.length && expected.every((s, i) => s === actual[i]);
    });
    const assemblyPlaceholder = matchedDoctrine ? `${matchedDoctrine.name} (active)` :
      o?.preset === window.TutorialScenario.PRESET_ID ? `${window.TutorialScenario.FLEET_NAME} · editable` :
      assemblyEntries.length ? "Custom · load doctrine…" : `Fitted proposal · ${o?.rules.budget ?? allowance} pts`;
    const assemblySelected = options($("assemblyDoctrine"), assemblyEntries, assemblyPlaceholder);
    const help = assemblySelected ? Catalogue.get(assemblySelected.id) : null;
    const helpProfile = help && o?.physics ? Catalogue.profile(help, o.costs, o.physics) : null;
    const helpText = help ? [help.role, help.purpose,
      ...help.ships.map((ship, i) => `${ship.count} × ${ship.name}: ${Object.entries(ship.modules).map(([type, count]) => `${count} ${type}`).join(", ")}${
        helpProfile ? ` · ${helpProfile.hulls[i].acceleration.toFixed(2)} km/s²` : ""}`),
      ...(helpProfile ? [`Drives ${Math.round(helpProfile.driveShare * 100)}% of points`] : []),
      ...help.tradeoffs].join("\n") :
      assemblyEntries.length ? "Choose a fixed-size example, then Load to replace the editable draft. Undo restores it. No missions or deployment are issued." :
        "No hand-designed doctrine at this budget. This is a fitted proposal; edit it by dragging modules and spend the full allowance.";
    $("doctrineHelp").dataset.tip = helpText;
    $("doctrineHelp").setAttribute("aria-description", helpText);
    UI.controlAvailability($("loadAssemblyDoctrine"), [state.busy && "Wait for the current request.",
      o?.phase !== "deployment" && "Available during assembly.", o?.submitted && "Fleet deployment is sealed.",
      !assemblySelected && (assemblyEntries.length ? "Choose a doctrine first." : "No hand-designed doctrine at this budget; edit the fitted proposal.")].filter(Boolean));
    if (!selected) { $("fleetExampleDetail").replaceChildren(); return; }
    const example = Catalogue.get(selected.id);
    $("fleetExampleDetail").innerHTML = example.ships.map(ship =>
      `<div tabindex="0" data-tip="${esc([example.role, example.purpose, ...example.strengths, ...example.tradeoffs, ...(example.counterplay || []), example.confidence].join("\n"))}">${ship.count} × ${esc(ship.name)} ${UI.moduleStrip(ship.modules)}</div>`).join("");
  }
  function humanSentence(text) {
    const cleaned = humanReferenceText(text).replace(/\s+/g, " ").trim();
    const match = cleaned.match(/^[^.!?]+[.!?]/);
    return match ? match[0] : cleaned;
  }
  function humanForecastWarning(w, selected, o = state.view) {
    if (w.code === "CAPTAIN_SAFETY_FORECAST_DEFERRED") return null;
    const ship = w.shipId ? o?.own.find(s => s.id === w.shipId) : null;
    const prefix = selected.length > 1 && (ship?.name || w.shipId) ? `${ship?.name || w.shipId}: ` : "";
    const body = w.bodyId ? o?.bodies.find(b => b.id === w.bodyId)?.name || w.bodyId : null;
    if (w.code === "PREDICTED_SURFACE_IMPACT") {
      const target = body || w.message?.match(/intersects (.+?)'s surface/i)?.[1] || "a body";
      return `${prefix}Path hits ${target} — plot around or allow impact.`;
    }
    if (w.code === "EXPECTED_SURFACE_LOSS") {
      const eta = Number.isFinite(w.time) && Number.isFinite(o?.time) ? ` (${Time.tag(w.time - o.time)})` : "";
      return `${prefix}Predicted impact on ${body || "surface"}${eta}.`;
    }
    if (w.code === "CAPTAIN_TERRAIN_DIVERSION")
      return `${prefix}Terrain diversion forecast at +${number(w.predictedTime - o.time)} s.`;
    return `${prefix}${humanSentence(w.message || w.code || "Forecast warning.")}`;
  }
  function humanForecastDetail(w, o = state.view) {
    const ship = w.shipId ? o?.own.find(s => s.id === w.shipId)?.name || w.shipId : "";
    if (w.code === "CAPTAIN_SAFETY_FORECAST_DEFERRED")
      return "Captain diversions are assessed per hull, not fleet-wide.";
    const prefix = ship ? `${ship}: ` : "";
    if (w.code === "PREDICTED_SURFACE_IMPACT") {
      const body = (w.bodyId && o?.bodies.find(b => b.id === w.bodyId)?.name) ||
        w.message?.match(/intersects (.+?)'s surface/i)?.[1] || "a body";
      return `${prefix}Projected path hits ${body}. Plot a waypoint/burn around it, or toggle Allow impact.`;
    }
    return `${prefix}${humanSentence(w.message || w.code || "Forecast warning.")}`;
  }
  function errorText(error) {
    const text = error.issues?.length ? error.issues.map(i => {
      if (i.repair) return `${i.path}: ${i.repair}`;
      const ship = state.view?.own.find(s => s.id === i.shipId)?.name || i.shipId || "";
      const loc = `${ship}${i.legIndex !== null && i.legIndex !== undefined ? ` / leg ${i.legIndex + 1}` : ""}`;
      if (i.code === "PREDICTED_SURFACE_IMPACT") {
        const body = (i.bodyId && state.view?.bodies.find(b => b.id === i.bodyId)?.name) ||
          i.message?.match(/intersects (.+?)'s surface/i)?.[1] || "a body";
        return `${loc ? loc + ": " : ""}Projected path hits ${body}. Plot around it or allow impact.`;
      }
      const d = i.diagnostics;
      const bounds = d ? ` Range ${number(d.currentRange)} km, rel. speed ${number(d.relativeSpeed)} km/s, accel ${Number(d.availableAcceleration).toPrecision(3)} km/s² (horizon ${number(i.horizon)} s).` : "";
      const residual = Number.isFinite(i.positionError) ? ` Forecast residual: ${number(i.positionError)} km / ${number(i.velocityError)} km/s.` : "";
      const rec = i.recovery && !/\bonFailure\b/.test(i.recovery) ? ` ${humanSentence(i.recovery)}` : "";
      return `${loc ? loc + ": " : ""}${humanSentence(i.message)}${bounds}${residual}${rec}`;
    }).join("\n") : error.message;
    return humanReferenceText(text);
  }
  function humanReferenceText(text) {
    const references = { "own[].extraction.reason and action": "the ship's capture warning",
      "own[].translationFailure": "the ship's translation warning", "own[].inventory": "the ship's module inventory",
      "own[].layer": "the ship's layer", "own[].id": "a ship in your fleet",
      "objectives.score": "the extraction score", "observation.flybyWindows": "the delivered flyby windows" };
    return Object.entries(references).reduce((result, [path, name]) => result.replaceAll(path, name), String(text || ""));
  }
  function showError(error) {
    state.commandError = errorText(error); renderErrors();
  }
  function clearError() {
    state.commandError = null; renderErrors();
  }
  function renderErrors() {
    const o = state.view;
    const viewingPast = o && state.mapEpoch !== null && state.mapEpoch < o.time;
    const rawDamage = o && Play.ownDamageSummary(Play.commander(o));
    const damage = rawDamage && viewingPast ? (() => {
      const ships = rawDamage.ships.filter(s => s.firstAt != null && s.firstAt <= state.mapEpoch);
      return ships.length ? { ...rawDamage, affectedShips: ships.length, ships, omittedShips: 0 } : null;
    })() : rawDamage;
    const shipLabel = id => o?.own?.find(h => h.id === id)?.name || id;
    const damageShipLabel = id => {
      const h = o?.own?.find(h => h.id === id);
      return h?.name && h.name !== id ? `${h.name} · ${id}` : id;
    };
    const shieldWarnings = !viewingPast && o?.phase === "planning" ?
      Play.shieldFireWarnings(Play.commander(o), o.ownPending || command()).filter(w => !state.selected.has(w.shipId)) : [];
    const drift = !viewingPast && o?.phase === "planning" ? Play.driftWarnings(Play.commander(o)) : null;
    const messages = viewingPast ? [
      damage?.affectedShips ? damage.ships.map(s => `${damageShipLabel(s.shipId)}: ${s.status}${s.hpLost === null ? "" : ` · ${number(s.hpLost)} HP lost`}` +
        `${s.firstAt === null ? "" : ` at ${elapsed(s.firstAt)}`} · ${s.incomingBeams ? "directed energy; source range/identity unknown" : s.source}`).join("\n") : "",
    ].filter(Boolean) : [state.concessionPending ? "Concession delivery is unconfirmed. Reopen Concede match to check its receipt before retrying the identical request." : null,
    o?.transitionFailure ? `${o.transitionFailure.code ? o.transitionFailure.code + ": " : ""}${o.transitionFailure.message} ${o.transitionFailure.recovery || ""}` : "",
    ...((o?.own || []).filter(s => s.departureGate?.status === "failed").map(s => `${s.name}: ${sortieGateLabel(s.departureGate)} · stage a new recall or release.`)),
    ...(state.sortieRecallForecast?.key === JSON.stringify(o?.phase === "planning" ? command() : null) ?
      state.sortieRecallForecast.rows.filter(r => r.gate?.status === "failed").map(r => `Draft ${shipLabel(r.leadId)}: ${sortieGateLabel(r.gate)}`) : []),
    state.sortieRecallError,
    damage?.affectedShips ? damage.ships.slice(0, 2).map(s => `${damageShipLabel(s.shipId)}: ${s.status}${s.hpLost === null ? "" : ` · ${number(s.hpLost)} HP lost`}` +
      `${s.firstAt === null ? "" : ` at ${elapsed(s.firstAt)}`} · ${s.incomingBeams ? "directed energy; source range/identity unknown" : s.source}` +
      (s.incomingBeams ? ` · Incoming beam from ${s.incomingBeams.groups.map(g => `${number(normDegrees(g.bearing))}° ± ` +
        `${number((g.bearingSigma ?? 0) * 180 / Math.PI)}° (${g.receipts}×)`).join(", ")}, unauthenticated` : "") +
      (s.passiveEvidence.rows.length ? ` · Unassociated passive ${Number.isFinite(s.passiveEvidence.rows[0].bearing) ?
        `bearing ${number(normDegrees(s.passiveEvidence.rows[0].bearing))}° ± ${Number.isFinite(s.passiveEvidence.rows[0].bearingSigma) ?
          `${number(s.passiveEvidence.rows[0].bearingSigma * 180 / Math.PI)}°` : "?"}` : "return"} received ${elapsed(s.passiveEvidence.rows[0].receivedAt)}.` : "")).join("\n") +
      ((damage.omittedShips || 0) + Math.max(0, damage.ships.length - 2) ? `\n+${(damage.omittedShips || 0) + Math.max(0, damage.ships.length - 2)} more damaged hulls · Observation log` : "") : "",
    shieldWarnings.length ? shieldWarnings.map(w => `${shipLabel(w.shipId)}: ${w.message}`).join("\n") +
      "\nLink shields to lasers with sync-open or change shield duty/facing; review protection before sealing." : "",
    drift?.count ? drift.rows.map(w => `${shipLabel(w.shipId)}: drifting from ${o.bodies.find(b => b.id === w.referenceId)?.name || shipLabel(w.referenceId)} · plot Rendezvous / low orbit.`).join("\n") +
      (drift.omitted ? `\n+${drift.omitted} drifting hulls · select vessels to inspect` : "") : "",
    state.commandError, ...state.observationWarnings].filter(Boolean);
    const text = [...new Set(messages)].join("\n");
    const chips = $("incidentChips");
    if (chips) {
      const canReplay = o && (pastMinTime(o) < o.time || Number.isFinite(o.turnReport?.startTime) && o.turnReport.startTime < o.time);
      const driftChips = !viewingPast && drift?.count ? drift.rows.slice(0, 2).map(w => {
        const refName = o.bodies.find(b => b.id === w.referenceId)?.name || shipLabel(w.referenceId);
        return `<button type="button" class="incident-chip replay-turn" data-drift-rendezvous="${esc(w.shipId)}" data-drift-ref="${esc(w.referenceId)}" data-tip="Select ${esc(shipLabel(w.shipId))} and plot Rendezvous toward ${esc(refName)}">Rendezvous ${esc(shipLabel(w.shipId))} → ${esc(refName)}</button>`;
      }).join("") : "";
      if (damage?.affectedShips || (viewingPast && rawDamage?.affectedShips && canReplay) || driftChips) {
        const shipHtml = (damage?.ships || []).map(s => {
          const ship = o.own.find(h => h.id === s.shipId), name = ship?.name || s.shipId;
          const destroyed = s.status === "destroyed";
          const label = destroyed ? `× ${name} · DESTROYED${s.firstAt != null ? ` · ${elapsed(s.firstAt)}` : ""}` :
            `! ${name}${s.hpLost != null ? ` · −${number(s.hpLost)} HP` : ""}${s.firstAt != null ? ` · ${elapsed(s.firstAt)}` : ""}`;
          const tip = `Focus ${name} on map` + (s.incomingBeams ? ` · incoming beam from ${s.incomingBeams.groups.map(g => `${number(normDegrees(g.bearing))}°`).join(", ")} (unauthenticated)` : "");
          return `<button type="button" class="incident-chip ${destroyed ? "destroyed" : "damaged"}" data-focus-ship="${esc(s.shipId)}" data-tip="${esc(tip)}">${esc(label)}</button>`;
        }).join("") + driftChips + (canReplay && !state.playing && damage?.affectedShips ? `<button type="button" class="incident-chip replay-turn" data-replay-turn data-tip="${viewingPast ? "Restart playback from the start of the last turn" : "Rewind and play the last turn on the map"}">${viewingPast ? "↺ Restart" : "↺ Replay turn"}</button>` : "");
        if (chips.dataset.sig !== shipHtml) { chips.innerHTML = shipHtml; chips.dataset.sig = shipHtml; }
        chips.hidden = false;
      } else {
        if (chips.dataset.sig) { chips.innerHTML = ""; chips.dataset.sig = ""; }
        chips.hidden = true;
      }
    }
    if ($("errorMessage").textContent !== text) $("errorMessage").textContent = text;
    const errDetails = $("errorDetails"), errSummary = $("errorDetailsSummary");
    if (errDetails) {
      const hasChips = chips && !chips.hidden;
      const nonDamageAlert = !viewingPast && Boolean(
        state.concessionPending || o?.transitionFailure || state.sortieRecallError || state.commandError ||
        state.observationWarnings.length || shieldWarnings.length || drift?.count ||
        (o?.own || []).some(s => s.departureGate?.status === "failed") ||
        (state.sortieRecallForecast?.key === JSON.stringify(o?.phase === "planning" ? command() : null) &&
          state.sortieRecallForecast.rows.some(r => r.gate?.status === "failed")));
      const modeSig = `${hasChips ? "chips" : "plain"}:${nonDamageAlert ? "alert" : "damage"}:${viewingPast ? "past" : "now"}`;
      if (errDetails.dataset.modeSig !== modeSig) {
        errDetails.open = !hasChips || nonDamageAlert;
        errDetails.dataset.modeSig = modeSig;
      }
      if (errSummary) errSummary.textContent = hasChips && text ? (damage?.affectedShips ? "Evidence details" : "Details") : "";
    }
    $("error").hidden = !text && (chips ? chips.hidden : true);
    const recovery = state.orbitRecovery, available = text && recovery && recovery.version === state.previewVersion &&
      recovery.turn === o?.turn && !o.submitted && !state.previewing && !state.busy && !state.invalidDrafts.size && recovery.source === JSON.stringify(command());
    $("orbitRecovery").hidden = !available;
    $("orbitRecovery").textContent = available ? `Use outer gateway → ${recovery.bodyName}` : "";
    $("orbitRecovery").title = available ? `Replace transit leg ${recovery.index + 1}; keep the orbit and other orders. Forecast achieves the orbit in ${number(recovery.arrival - o.time)} s without a predicted impact over ${number(recovery.horizon / 3600)} h. Seal still required.` : "";
  }
  function renderStatus() {
    const o = state.view;
    const secure = secureSkirmish(o.scenario?.id);
    $("phaseReadout").dataset.tip = o.missionBriefing || "";
    const terminalReason = { "relic-extracted": o.winner === o.side ? "YOUR FLEET WINS / EXTRACTION TARGET" : "Opponent wins / extraction target",
      "time-limit": `${o.winner === "draw" ? "DRAW" : o.winner === o.side ? "YOUR FLEET WINS" : "OPPONENT WINS"} / Time limit`,
      concession: o.winner === o.side ? "YOUR FLEET WINS / OPPONENT CONCEDED" : "Opponent wins / YOU CONCEDED",
      "simulated-time-limit": `${o.winner === "draw" ? "DRAW" : o.winner === o.side ? "YOUR FLEET WINS" : "Opponent wins"} / TIME LIMIT`,
      "skirmish-time-limit": `${o.winner === o.side ? "YOUR FLEET WINS" : "OPPONENT WINS"} / ${secure ? "RELIC DENIED" : "EXTRACTION PREVENTED"}`,
      "skirmish-relic-secured": `${o.winner === o.side ? "YOUR FLEET WINS" : "OPPONENT WINS"} / RELIC SECURED ON SITE`,
      "skirmish-relic-denied": `${o.winner === o.side ? "YOUR FLEET WINS" : "OPPONENT WINS"} / RELIC EXTRACTED`,
      "skirmish-attacker-neutralized": `${o.winner === o.side ? "YOUR FLEET WINS" : "OPPONENT WINS"} / ATTACKER IMMOBILE`,
      "skirmish-defender-immobile": `${o.winner === o.side ? "YOUR FLEET WINS" : "OPPONENT WINS"} / DEFENDER IMMOBILE`,
      "skirmish-capture-hardware-destroyed": `${o.winner === o.side ? "YOUR FLEET WINS" : "OPPONENT WINS"} / DEFENDER CAPTURE HARDWARE LOST`,
      "holds-the-field": `${o.winner === o.side ? "YOUR FLEET WINS" : "OPPONENT WINS"} / HOLDS THE FIELD`,
      "both-sides-immobile": `${o.winner === "draw" ? "DRAW" : o.winner === o.side ? "YOUR FLEET WINS" : "OPPONENT WINS"} / BOTH FLEETS IMMOBILE`,
      "side-immobile": `${o.winner === "draw" ? "DRAW" : o.winner === o.side ? "YOUR FLEET WINS" : "OPPONENT WINS"} / FLEET IMMOBILE`,
      "no-relics-remaining": `${o.winner === "draw" ? "DRAW" : o.winner === o.side ? "YOUR FLEET WINS" : "OPPONENT WINS"} / ALL RELICS EXTRACTED`,
      "no-capture-hardware": `${o.winner === "draw" ? "DRAW" : o.winner === o.side ? "YOUR FLEET WINS" : "OPPONENT WINS"} / NO CAPTURE HARDWARE` }[o.outcome?.reason] || "Mission ended: outcome reason unavailable";
    const status = o.phase === "complete" ? `${terminalReason}${secure || o.outcome?.materielDestroyed ? "" : ` · ${o.objectives?.score.a ?? 0}:${o.objectives?.score.b ?? 0}`} at ${elapsed(o.time)}` :
      elapsed(o.time);
    const text = status + (o.scenario && o.phase !== "complete" ?
      ` / ${secure ?
        (o.side === o.scenario.defenderSide ? "DEFENDER · SECURE ON SITE" : "ATTACKER · DENY SECURING") :
        (o.side === o.scenario.defenderSide ? "DEFENDER · EXTRACT 1" : "ATTACKER · PREVENT EXTRACTION")}` +
        (secure ? ` · INITIAL WORK ${o.scenario.remainingSecureTime} s` : "") : "");
    if ($("phaseReadout").textContent !== text) $("phaseReadout").textContent = text;
    const limit = o.timeLimit, remaining = o.timeRemaining ?? Math.max(0, limit - o.time);
    $("timeLimitCountdown").hidden = !Number.isFinite(limit) || o.phase === "complete";
    if (!$("timeLimitCountdown").hidden) {
      const seconds = Math.ceil(remaining), hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds % 3600 / 60);
      $("timeLimitRemaining").textContent = `${hours}h ${minutes}m${hours || minutes ? "" : ` ${seconds}s`} left`;
      const requested = Number($("duration").value) * (o.decisionCadence === "fixed-planning" ? Number($("continueWindows").value) || 1 : 1);
      $("timeLimitCountdown").classList.toggle("urgent", remaining <= limit * .1 || o.phase === "planning" && requested >= remaining);
      $("timeLimitCountdown").dataset.tip = o.scenario ?
        `Defender must extract across the ordinary system edge before ${limit / 3600}h simulated; otherwise attacker wins.` :
        `Game ends at ${limit / 3600}h simulated; extractions, then materiel destroyed (warheads 0), else draw`;
      $("timeLimitCountdown").setAttribute("aria-label", `${elapsed(remaining)} simulated time remaining`);
    }
    const terminalPoints = o.outcome?.materielDestroyed ?? o.outcome?.materialScore;
    $("timeLimitOutcome").hidden = o.phase !== "complete" || !terminalPoints;
    if (!$("timeLimitOutcome").hidden) {
      const score = o.outcome.score, points = terminalPoints;
      $("timeLimitOutcome").innerHTML = `<table aria-label="Final match tallies"><thead><tr><th></th><th scope="col">A${o.side === "a" ? " · YOU" : ""}</th><th scope="col">B${o.side === "b" ? " · YOU" : ""}</th></tr></thead><tbody><tr><th scope="row">Extractions</th><td>${score.a}</td><td>${score.b}</td></tr><tr><th scope="row">Materiel destroyed · pts</th><td>${points.a}</td><td>${points.b}</td></tr></tbody></table>`;
      if (o.outcome.message) {
        const explanation = document.createElement("p");
        explanation.textContent = o.outcome.message; $("timeLimitOutcome").append(explanation);
      }
    }
    renderOpponentStatus();
    $("status").removeAttribute("title");
  }
  function renderOpponentStatus() {
    const opponent = state.view?.aiOpponent, button = $("aiOpponentStatus");
    button.hidden = !opponent;
    if (!opponent) return;
    const health = opponent.state === "waiting" && (opponent.sealed ?? state.view.readiness?.b) ? "sealed" :
      opponent.state === "waiting" ? "waiting" : opponent.state;
    button.textContent = `AI · ${opponent.name} · ${health}${opponent.reason ? ": " + opponent.reason : ""}`;
    button.dataset.state = opponent.state;
    button.dataset.tip = [opponent.model, opponent.detail, opponent.recovery,
      opponent.state === "debriefing" ? "Same-session reflection is pending; play has stopped." :
        opponent.state === "done" ? "Same-session reflection is verified complete." :
          "Controller health only; no private opponent plans or evidence."].filter(Boolean).join(" · ");
    button.setAttribute("aria-label", button.textContent);
    button.setAttribute("aria-description", button.dataset.tip);
  }
  $("aiOpponentStatus").onclick = () => {
    if (publicHosted || !["blocked", "paused"].includes(state.view?.aiOpponent?.state) || state.view.aiOpponent.retryable === false) return;
    return work(async () => {
      state.view.aiOpponent = await request("opponent", { action: "retry" });
      renderOpponentStatus();
    });
  };
  function focusDeploymentIssue(error) {
    const id = error?.issues?.find(issue => issue.shipId)?.shipId;
    if (!id || !state.plan.ships.some(ship => ship.id === id)) return;
    state.fleetSelection = id; state.assemblySelection = new Set([id]); buildFleet(); draw();
    $("fleetBuilder").querySelector(`[data-vessel="${CSS.escape(id)}"]`)?.focus();
  }
  function checkDeployment(plan, retry = false) {
    const key = plan && `${state.view.matchId}:${state.view.side}:${JSON.stringify(plan)}`;
    if (!retry && deploymentCheck?.key === key) return deploymentCheck;
    clearTimeout(deploymentCheckTimer);
    if (!key) { deploymentCheck = null; return null; }
    const check = deploymentCheck = { key, plan, pending: true, retry };
    deploymentCheckTimer = setTimeout(async () => {
      try { check.result = await request("validate", { phase: "deployment", plan }); }
      catch (error) {
        check.error = error;
        check.unavailable = !error.status || [408, 429].includes(error.status) || error.status >= 500;
      }
      check.pending = false;
      if (deploymentCheck !== check || state.view?.phase !== "deployment" || state.view.submitted) return;
      updateCommitAvailability();
      if (check.error && !drag && !arrivalPrecision?.orbital &&
          !document.activeElement?.matches("input,textarea,select")) focusDeploymentIssue(check.error);
      if (arrivalPrecision?.orbital) orbitalFeedback();
      if (plan.ships.some(s => s.deployFormed)) { renderAssemblyKit(); draw(); }
    }, 140);
    return check;
  }
  $("retryDeploymentValidation").onclick = () => {
    if (!deploymentCheck?.unavailable || deploymentCheck.pending || state.busy || state.view.submitted) return;
    checkDeployment(deploymentCheck.plan, true);
    updateCommitAvailability();
  };
  function updateCommitAvailability() {
    const o = state.view; if (!o) return;
    if (o.phase === "deployment") {
      const spent = state.plan?.ships.reduce((sum, s) => sum + Object.entries(s.modules).reduce((n, [k, v]) => n + o.costs[k] * v, 0), 0);
      syncArrivalGroups();
      const translated = UI.deploymentPlan(state.plan, o.arrival);
      $("deploymentPrototype").hidden = !translated.invalid && !state.arrivalDraft;
      $("deploymentPrototypeText").textContent = translated.invalid ? translated.message :
        state.arrivalDraft ? "DRAFT · retained route · check after deploy" : "";
      $("deploymentPrototypeText").dataset.tip = translated.message || "Deploy commits entry only. The retained first-turn route receives an engine forecast after both fleets deploy, then remains an editable, unsealed draft.";
      $("recoverDeployment").hidden = !translated.invalid;
      $("recoverDeployment").disabled = state.busy || o.submitted;
      $("reviewArrivalDraft").hidden = !state.arrivalDraft;
      document.body.dataset.arrivalPrototype = "false";
      const deploy = $("deploy"), committed = String(!!o.submitted);
      if (deploy.dataset.sealed !== committed) {
        deploy.dataset.sealed = committed;
        deploy.innerHTML = o.submitted ? `${UI.icon("lock")}<span role="status">Fleet sealed · waiting for opponent</span>` :
          o.patternTest ? "Start test" : "Deploy fleet";
      }
      const difference = spent - o.rules.budget, point = Math.abs(difference) === 1 ? "point" : "points";
      const countIssues = o.submitted || state.busy ? [] : fleetEditor.countIssues();
      const issues = [difference > 0 && `Refund ${difference} excess ${point}.`,
        o.rules.deploymentBudgetPolicy === "exact-v1" && difference < 0 &&
          `Spend ${-difference} remaining ${point}${fleetHistory.canUndo ? ", undo an assembly edit," : ""} or load a fleet doctrine.`,
        !state.plan?.ships.length ? "Add a ship to the fleet." : translated.invalid && translated.message,
        arrivalPrecision?.invalid && "Correct or close the arrival vector editor.",
        o.patternTest && !state.plan.ships.some(s => s.id === `${o.side}-pattern` &&
          Object.entries(o.patternTest.carrier).every(([k, n]) => s.modules[k] >= n)) &&
          "Restore the pinned pattern kit on the test carrier."].filter(Boolean);
      const check = checkDeployment(!o.submitted && !countIssues.length && !issues.length ? translated.plan : null);
      if (check?.unavailable) issues.push("The match server could not check the fleet. Retry validation without changing the draft.");
      else if (check?.error) issues.push(...(check.error.issues?.length ? check.error.issues.map(i => [i.message, i.recovery].filter(Boolean).join(" ")) : [check.error.message]));
      UI.deployFeedback(deploy, $("deploymentIssues"), o.submitted ? [] : issues, !!check?.pending,
        [state.busy && "Wait for the current request.", o.submitted && "Fleet deployment is sealed; wait for the opponent.",
          ...countIssues.map(issue => issue.reason)].filter(Boolean));
      const placementIssue = o.arrival.placement?.phase && check?.error?.issues?.find(issue =>
        issue.code?.startsWith("ARRIVAL_PLACEMENT") || issue.code === "ARRIVAL_OVERLAP");
      if (placementIssue) $("deploymentIssues").textContent = placementIssue.message;
      UI.countIssueAction($("fleetCountIssue"), countIssues);
      const retry = $("retryDeploymentValidation"), hadFocus = document.activeElement === retry;
      retry.hidden = !(check?.unavailable || check?.pending && check.retry);
      if (!retry.hidden) {
        $("deploymentIssues").hidden = true;
        retry.textContent = check.pending ? "Checking fleet…" : "Retry validation";
        UI.controlAvailability(retry, [check.pending && "Validation is in progress.", state.busy && "Wait for the current request."].filter(Boolean));
      } else if (hadFocus) deploy.focus({ preventScroll: true });
    }
    const coverage = Commands.orderCoverage(o.own, o.ownPending || command(), o.time, strikeCoverage()), unaddressed = coverage.unaddressed;
    const acknowledgementReasons = [
      state.busy && "Wait for the current request.", o.submitted && "Orders are sealed at this boundary.",
      o.resolving && "Orders are resolving.", o.phase !== "planning" && "Available during planning."
    ].filter(Boolean);
    UI.orderAcknowledgements($("awaitingOrders"), $("continueRemaining"), unaddressed, acknowledgementReasons);
    const rosterToggle = $("awaitingRosterToggle"), rosterEl = $("awaitingRoster");
    if (rosterToggle && rosterEl) {
      const showRosterBtn = o.phase === "planning" && !o.submitted && unaddressed.length > 0;
      rosterToggle.hidden = !showRosterBtn;
      if (!showRosterBtn) {
        rosterEl.hidden = true;
        rosterToggle.setAttribute("aria-expanded", "false");
      } else {
        const sig = unaddressed.map(s => `${s.shipId}:${s.layer}:${s.task}:${state.invalidDrafts.has(s.shipId) ? 1 : 0}`).join("|");
        if (rosterEl.dataset.sig !== sig) {
          rosterEl.dataset.sig = sig;
          rosterEl.innerHTML = `<div class="awaiting-roster-head"><span>Awaiting orders (${unaddressed.length})</span></div>` +
            unaddressed.map(s => {
              const hull = o.own.find(h => h.id === s.shipId);
              const name = hull?.name || s.shipId;
              const layer = hull?.layer ?? s.layer ?? 0;
              const invalid = state.invalidDrafts.has(s.shipId);
              const status = invalid ? "invalid" : s.task === "active-mission" ? "standing orders" : "no orders";
              return `<button type="button" data-awaiting-ship="${esc(s.shipId)}"><span>${esc(name)}</span><span class="awaiting-meta"><span class="awaiting-reason${invalid ? " invalid" : ""}">${status}</span><span>L${layer}</span></span></button>`;
            }).join("") +
            `<div class="awaiting-roster-foot">↑↓ navigate · Enter focus · Esc close</div>`;
        }
      }
    }
    $("commitStrip").dataset.ready = String(!unaddressed.length && !o.submitted && !o.resolving && o.phase === "planning");
    UI.idleContinuations($("idleContinued"), $("holdIdle"), coverage, acknowledgementReasons);
    const reasons = [state.busy && "Wait for the current request to finish.",
      unaddressed.length && (() => {
        const names = unaddressed.map(s => {
          const h = o.own.find(ship => ship.id === s.shipId);
          return h ? `${h.name} (${s.shipId})` : s.shipId;
        });
        const shown = names.length > 6 ? `${names.slice(0, 6).join(", ")} (+${names.length - 6} more)` : names.join(", ");
        return `Ships awaiting orders: ${shown}. Give new orders or explicitly continue.`;
      })(),
      o.resolving && "Orders are resolving.", o.submitted && "Orders are already sealed; wait for the opponent.",
      o.phase !== "planning" && "Available during planning.", state.previewing && "Draft paths are still computing.",
      state.targeting && "Finish the explicit target pick or cancel it with Escape.",
      invalidLegDuration() && "Correct the leg duration or press Escape to keep the original.",
      state.draftError, state.invalidDrafts.size && "Correct every invalid ship draft.",
      state.draftRestored?.review && "A special order was not recovered. Review it again or keep the recovered ordinary orders.",
      state.strikeStaged && !strikeCurrent(state.strikeStaged) && "Strike draft changed. Unstage and review it again.",
      state.sortieStaged && !sortieCurrent(state.sortieStaged) && "Sortie draft changed. Preview and stage again.",
      state.sortieStaged && state.sortieInFlight && "Pattern review is pending.",
      state.sortieRecallPending && "Recall forecast is pending.",
      state.sortieRecallError,
      sortieRecallStale() && "Refresh the recall forecast after changing the draft.",
      state.prototypes.length && "Remove unsupported prototype drafts or replace them with executable orders."].filter(Boolean);
    const changes = changedOrders();
    $("roll").dataset.tip = [...reasons, ...changes.map(c => `${c.name} (${c.id}) · ${c.kinds.join(", ")}`),
      !changes.length && !reasons.length && "Continue with standing orders; no mission clocks restart."].filter(Boolean).join("\n");
    UI.controlAvailability($("roll"), reasons);
    // Availability owns the accessible reasons; the tooltip also lists the exact affected ships.
    $("roll").dataset.tip = [...reasons, ...changes.map(c => `${c.name} (${c.id}) · ${c.kinds.join(", ")}`),
      !changes.length && !reasons.length && "Continue with standing orders; no mission clocks restart."].filter(Boolean).join("\n");
    if (state.arrivalReview) {
      const r = state.arrivalReview;
      $("arrivalObjective").disabled = state.busy || o.submitted || o.phase !== "deployment";
      $("acceptArrival").disabled = state.busy || o.submitted || o.phase !== "deployment" || r.searching || r.accepted ||
        !r.candidates?.length || r.planHash !== JSON.stringify(state.plan);
    }
  }
  function changedOrders() {
    const ships = new Map(), add = (id, kind) => {
      if (!ships.has(id)) ships.set(id, { id, name: state.view.own.find(s => s.id === id)?.name || regroupName(id), kinds: [] });
      if (!ships.get(id).kinds.includes(kind)) ships.get(id).kinds.push(kind);
    };
    const pending = state.view.submitted ? state.view.ownPending : null;
    for (const g of pending?.groups || state.groups) for (const id of g.shipIds) {
      if (g.flight) add(id, UI.glyphs[g.flight.mode]?.[0] || g.flight.mode);
      if (g.systems || g.moduleMissions || g.damageResponse !== undefined || g.officerProgram) add(id, "Systems");
      if (!ships.has(id)) add(id, "Orders");
    }
    for (const id of pending?.continue || command().continue) add(id, "Continue");
    for (const id of pending?.hold || command().hold) add(id, "Hold reserve");
    if (!pending) for (const row of state.strikeStaged?.assignments ?? []) add(row.shipId, state.strikeStaged.kind === "abort-strike" ? "Strike abort" : "Strike plan");
    for (const row of pending?.patternRecalls || state.sortieRecalls || []) {
      const instance = (state.view.patternInstances || []).find(p => p.id === row.instanceId);
      if (instance) add(instance.leadId, row.action === "recall" ? "Pattern recall" : "Pattern release");
    }
    for (const op of pending?.reconfigure || state.reconfigure) {
      add(op.shipId, op.kind === "transfer" ? "Module transfer" : op.kind === "dock" ? "Dock" : "Separate");
      if (op.targetId) add(op.targetId, op.kind === "dock" ? "Dock" : "Module transfer");
      if (op.childId) add(op.childId, "New hull");
    }
    return [...ships.values()];
  }
  function humanRolloutCauses(o, interruptOnly = false) {
    if (!o) return [];
    const names = { "relic-fix": "new relic fix", "cargo-fix": "new cargo fix", "beacon-state-changed": "beacon changed",
      "flight-plan-failed": "flight stopped", "reachable-contact": "reachable contact", "relic-acquired": "relic acquired",
      "relic-scored": "relic extracted", "own-translation": "vessel translated", "translation-failed": "translation failed; propulsion unavailable",
      "own-physical-change": "damage or hardware loss", "own-material-damage": "material damage", "own-shield-depleting": "shields depleting", "survey-evidence": "new survey evidence",
      "extraction-observed": "extraction-like activity detected", "captain-attention": "captain requests review",
      "match-complete": "mission ended", "planning-boundary": "planning boundary",
      "drive-burnout": "drive burnout", "other-side-decision": "opponent decision", "agreed-window": "window complete", "window-complete": "window complete" };
    const rows = captureRows(o), raw = (o.rollout?.causes || []).filter(c =>
      !interruptOnly || !["agreed-window", "window-complete"].includes(c.reason)).flatMap(c => {
      const deferred = o.rollout?.deferred?.some(d => d.reason === c.reason && d.shipId === c.shipId && d.at === c.at);
      const detailSuffix = deferred && Number.isFinite(c.at) ? ` · T+${number(c.at)} s (deferred)` : "";
      if (c.reason === "extraction-state-changed") {
        const tasks = rows.filter(r => (!c.shipId || r.ship.id === c.shipId) && (r.attention || r.operation));
        if (tasks.length) return tasks.map(r => {
          const base = captureLabel(o, r);
          return { key: `${r.ship.id}:${base}`, text: base, detail: base + detailSuffix, shipId: r.ship.id, deferred };
        });
      }
      const ship = o.own.find(s => s.id === c.shipId), label = names[c.reason] ||
        (c.reason === "extraction-state-changed" ? "capture condition changed" : "new decision point");
      const base = `${ship ? ship.name + " · " : ""}${label}`;
      return [{ key: `${ship?.id || ""}:${label}`, text: base, detail: base + detailSuffix, ...(ship ? { shipId: ship.id } : {}), deferred }];
    });
    const grouped = new Map();
    for (const notice of raw) {
      let entry = grouped.get(notice.key);
      if (!entry) {
        entry = { ...notice, count: 1, details: [notice.detail] };
        grouped.set(notice.key, entry);
      } else if (!entry.details.includes(notice.detail)) {
        entry.count++;
        entry.details.push(notice.detail);
      }
    }
    return [...grouped.values()].map(entry => ({
      ...entry,
      text: entry.count > 1 ? `${entry.text} (×${entry.count})` : entry.text,
    }));
  }
  function formatRolloutCauses(causes, limit = 4) {
    if (!causes.length) return "";
    const head = causes.slice(0, limit).map(c => c.text).join(" / ");
    return causes.length > limit ? `${head} · +${causes.length - limit} more` : head;
  }
  function commitPhase(causes = humanRolloutCauses(state.view, true)) {
    const o = state.view;
    if (o.phase === "deployment") return "DEPLOYMENT";
    if (o.phase === "complete") return "COMPLETE";
    if (state.sealPulse) return "SEALED";
    if (o.resolving) return "RESOLVING";
    if (o.submitted) return "WAITING";
    return causes.length ? `INTERRUPTED · ${formatRolloutCauses(causes, 4)}` : "PLANNING";
  }
  const clockText = seconds => {
    const s = Math.max(0, Math.floor(seconds)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), r = String(s % 60).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
  };
  // Own planning clock only; the observation never carries the opponent's bank or seal timing.
  function renderPlanningClock() {
    const o = state.view, c = o?.planningClock, el = $("planningClockReadout");
    el.hidden = !c || o.phase === "complete";
    if (el.hidden) return;
    if (state.clockSample?.source !== c) state.clockSample = { source: c, at: performance.now() };
    const running = c.state === "running";
    const remaining = Math.max(0, c.remainingSeconds - (running ? (performance.now() - state.clockSample.at) / 1000 : 0));
    const low = running && remaining <= c.lowBankSeconds;
    const flag = c.flagFall && (c.flagged || c.flagFall.turn === o.turn - 1) ? c.flagFall : null;
    const marker = flag ? "FLAG FELL" : low ? "LOW" : "";
    $("planningClockValue").textContent = clockText(remaining);
    $("planningClockFlag").textContent = marker; $("planningClockFlag").hidden = !marker;
    el.classList.toggle("low", low && !flag); el.classList.toggle("flag", !!flag);
    const state_ = { running: "", sealed: " · stopped, sealed", resolving: " · stopped, resolving", paused: " · paused",
      "deployment-untimed": " · deployment is untimed" }[c.state] ?? " · stopped";
    el.setAttribute("aria-label", `Planning clock ${clockText(remaining)} remaining${marker ? ", " + marker.toLowerCase() : ""}${state_}`);
    const tip = [`Planning clock · +${clockText(c.incrementSeconds)} at each new planning boundary.`,
      "Runs only while your planning decision is unsealed; deployment is untimed.",
      flag ? `Flag fell at turn ${flag.turn}: standing orders continued for every hull and unsealed drafts were discarded. Not a loss.` :
        "At 0, standing orders continue for every hull and unsealed drafts are discarded. Not a loss."].join("\n");
    if (el.dataset.tip !== tip) {
      el.dataset.tip = tip;
      el.dispatchEvent(new CustomEvent("instrument-tooltip-sync", { bubbles: true, detail: el }));
    }
  }
  function renderCommit() {
    if (!state.view) return;
    const action = state.view.phase === "deployment" ? $("deploy").parentElement : $("roll");
    if ($("commitPhase").parentElement !== action.parentElement) action.before($("commitPhase"));
    if ($("planningClockReadout").nextElementSibling !== $("commitPhase")) $("commitPhase").before($("planningClockReadout"));
    renderPlanningClock();
    renderDraftCache();
    const past = isViewingPast();
    $("commitPhase").hidden = past;
    const count = changedOrders().length + (state.view.submitted ? 0 : state.sortieStaged?.slots.length || 0);
    const causes = past ? [] : humanRolloutCauses(state.view, true), label = past ? "PLAYBACK" : commitPhase(causes),
      shipId = !past && label.startsWith("INTERRUPTED") ? causes.find(c => c.shipId)?.shipId : null;
    const html = shipId ? `<button type="button" data-interrupt-ship="${esc(shipId)}" aria-label="${esc(label + ". Review ship.")}">${esc(label)}</button>` : esc(label);
    if ($("commitPhase").innerHTML !== html) $("commitPhase").innerHTML = html;
    $("commitPhase").tabIndex = shipId || state.view.phase === "deployment" ? -1 : 0;
    $("commitPhase").classList.toggle("interrupted", !past && $("commitPhase").textContent.startsWith("INTERRUPTED"));
    const detail = past ? `RECORDED · ${elapsed(state.mapEpoch)}` :
      $("commitPhase").textContent === "PLANNING" ? `PLANNING · T${state.view.turn}` :
      $("commitPhase").textContent === "WAITING" ? "WAITING FOR OPPONENT" :
      causes.length ? `INTERRUPTED\n${causes.flatMap(c => c.details || [c.text]).join("\n")}` : $("commitPhase").textContent;
    if ($("commitPhase").dataset.tip !== detail) {
      $("commitPhase").dataset.tip = detail; $("commitPhase").setAttribute("aria-label", detail);
      $("commitPhase").dispatchEvent(new CustomEvent("instrument-tooltip-sync", { bubbles: true, detail: $("commitPhase") }));
    }
    $("roll").textContent = state.view.resolving ? "Resolving" : state.view.submitted ? "Sealed" :
      count ? `Seal ${count} order${count === 1 ? "" : "s"}` : "Continue";
    $("commitStrip").dataset.sealed = String(!!state.view.submitted);
    const changed = changedCourses();
    const strikeRows = strikeCurrent(state.strikeStaged) ? state.strikeStaged.assignments :
      strikeCurrent(state.strike?.proposal) ? state.strike.results.values() : [];
    const losses = [...Array.from(strikeRows, row => row.warning).filter(Boolean),
      ...currentDraftWarnings().filter(w => changed.has(w.shipId)),
      ...(state.standingWarnings || []).filter(w => !changed.has(w.shipId))]
      .filter(w => w.code === "EXPECTED_SURFACE_LOSS").sort((a, b) => a.time - b.time);
    const warning = $("surfaceLossWarning"), firstLoss = losses[0];
    warning.hidden = !firstLoss;
    warning.textContent = firstLoss ? `${firstLoss.shipId} · HULL LOSS · ${Time.tag(firstLoss.time - state.view.time)}${losses.length > 1 ? ` · +${losses.length - 1} more` : ""}` : "";
    warning.dataset.tip = losses.map(loss => `${loss.shipId}: ${loss.bodyId} · leg ${loss.legIndex + 1} · ${Time.tag(loss.time - state.view.time)}`).join("\n");
    updateCommitAvailability();
  }
  function renderDraftCache() {
    const el = $("draftRecoveryStatus"), restored = state.draftRestored;
    const label = state.draftCacheNotice || (restored ?
      restored.review ? "Restored · review special orders again" : state.invalidDrafts.size ? "Restored · repair incomplete edits" :
      state.previewing ? "Restored · checking orders" : state.draftError ? "Restored · check failed" : "Restored · unsealed" : "");
    if (el.textContent !== label) el.textContent = label;
    el.hidden = !label;
    el.classList.toggle("prototype-warning", !!(state.draftCacheNotice || restored && (restored.review || state.invalidDrafts.size || state.draftError)));
    $("keepRecoveredOrders").hidden = !restored?.review;
    UI.controlAvailability($("keepRecoveredOrders"), [state.busy && "Wait for the current request."].filter(Boolean));
  }
  function confirmSeal() {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { renderCommit(); draw(); return; }
    const pulse = state.sealPulse = { start: performance.now(), turn: state.view.turn, matchId: state.view.matchId };
    $("commitStrip").classList.add("seal-confirmation");
    function frame(now) {
      if (state.sealPulse !== pulse) {
        if (!state.sealPulse) $("commitStrip").classList.remove("seal-confirmation");
        return;
      }
      if (now - pulse.start >= 400 || matchMedia("(prefers-reduced-motion: reduce)").matches) {
        state.sealPulse = null; $("commitStrip").classList.remove("seal-confirmation"); renderCommit(); draw(); return;
      }
      renderCommit(); draw(); requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }
  function approachTelemetry(ship, observation) {
    const flight = ship.flight.mode === "sequence" ? ship.flight.legs[ship.flightProgress?.index || 0] : ship.flight;
    const body = observation.bodies.find(b => b.id === (flight?.bodyId || observation.relic.fix?.bodyId));
    if (!body || !["capture", "rendezvous", "orbit"].includes(flight?.mode)) return "";
    return `${body.name}: altitude ${number(Math.hypot(ship.x - body.x, ship.y - body.y) - body.radius)} km; relative speed ${number(Math.hypot(ship.vx - body.vx, ship.vy - body.vy))} km/s`;
  }
  function objectiveReadout(o) {
    const objectives = o.objectives;
    if (!objectives) return "";
    const own = objectives.score?.[o.side] ?? 0, opponent = objectives.score?.[o.side === "a" ? "b" : "a"] ?? 0;
    return `${UI.icon("capture")}<span>Extracted ${own} / ${objectives.target} · Opp ${opponent}</span>`;
  }
  function renderPublicRoutes(o) {
    const ships = o.own.filter(s => state.selected.has(s.id)), ship = ships.length === 1 ? ships[0] : null;
    const flight = state.plot?.legs[state.plot.index] || state.groups.find(g => g.shipIds.includes(ship?.id))?.flight || ship?.flight;
    const bodyId = state.routeTarget || flight?.bodyId || flight?.legs?.find(l => l.bodyId)?.bodyId;
    const body = o.bodies.find(b => b.id === bodyId), panel = $("publicRoutes");
    panel.hidden = o.phase !== "planning" || !ship || !body || ship.layer === 0;
    if (panel.hidden) return;
    const result = Play.publicRoutes(Play.commander(o), ship, body.id), subject = `${ship.id}:${body.id}`;
    if (panel.dataset.subject !== subject) { panel.open = true; panel.dataset.subject = subject; }
    $("publicRoutesTitle").textContent = `Est. routes (${result.routes.length}) → ${body.name || body.id} · L0`;
    panel.dataset.tip = result.assumptions;
    const html = result.routes.length ? result.routes.map(route => {
      const first = route.steps[0];
      const names = route.steps.map(step => gatewayName(o.gateways.find(g => g.id === step.nodeId && g.layer === step.fromLayer) ||
        { id: step.nodeId, layer: step.fromLayer, toLayer: step.toLayer }));
      return `<li><button type="button" data-route-node="${esc(first.nodeId)}" data-route-layer="${first.fromLayer}" data-tip="Focus first gateway on map"><span>${esc(names.join(" → "))}</span><strong>~${route.transitSeconds === null ? "unknown" : durationText(route.transitSeconds)}</strong></button></li>`;
    }).join("") :
      `<li>${esc(result.reason)}</li>`;
    const list = $("routeEstimates");
    if (list.innerHTML !== html) {
      list.innerHTML = html;
      syncRouteOverflow();
    }
    list.setAttribute("aria-label", `Estimated routes at ${number(result.speed)} km/s. ${result.assumptions}`);
  }
  function syncRouteOverflow() {
    const list = $("routeEstimates"), height = list.clientHeight;
    $("routeScrollHint").hidden = !height || list.scrollHeight <= height;
  }
  new ResizeObserver(syncRouteOverflow).observe($("routeEstimates"));
  $("routeEstimates").onclick = e => {
    const row = e.target.closest("button[data-route-node]");
    if (!row) return;
    const layer = Number(row.dataset.routeLayer), gate = localGateways(layer).find(g => g.id === row.dataset.routeNode);
    if (!gate) return;
    setLayer(layer);
    state.follow = null; centerCamera(gate); choose(gate.id);
  };
  function timelineText(t) {
    const time = value => value === null ? "?" : durationText(value);
    const left = t.timeRemaining === null ? "" : ` / ${time(t.timeRemaining)} left`;
    if (t.goal === "secure-on-site") return `Est. on-site securing ${time(t.total)}${left}${t.contestActive ? " · contested" : ""} · travel ${time(t.travel)} + dig ${time(t.excavation)} + couple ${time(t.coupling)}`;
    return `Est. ${t.goal === "extract-to-deny" ? "denial extraction (optional)" : "extraction"} ${time(t.total)}${left} · travel ${time(t.travel)} + dig ${time(t.excavation)} + couple ${time(t.coupling)} + escape ${time(t.escape)}`;
  }
  function captureRows(o) {
    const view = Play.commander(o);
    return o.own.filter(s => s.alive).flatMap(ship => {
      const attention = Play.captureAttention(view, ship), tasks = Play.captureTasks(ship);
      return Play.captureTimelines(view, ship).map(timeline => ({ ship, timeline,
        attention: attention.find(a => a.taskId === timeline.id), operation: tasks.find(t => t.id === timeline.id)?.operation }));
    });
  }
  function captureTargetName(o, task) {
    return o.bodies.find(b => b.id === task.targetId)?.name || task.targetId || "cargo";
  }
  function captureLabel(o, row) {
    const reason = row.attention?.reason || row.operation?.status || "condition changed";
    const blocked = reason === "contested" ? row.operation?.reason === "opposing-excavation-interference" ?
      "EXCAVATION FROZEN" : "COUPLING TIED" : "";
    const reported = blocked && Number.isFinite(row.operation?.changedAt) ? ` · since T+${number(row.operation.changedAt)} s` : "";
    return blocked ? `${blocked} · ${row.ship.name} · ${captureTargetName(o, row.timeline)}${reported}` :
      `${row.ship.name} · ${captureTargetName(o, row.timeline)} · Capture ${reason.replaceAll("-", " ")}`;
  }
  function renderCaptureTasks(o, tasks) {
    const riskNames = { "over-limit": "extraction exceeds time left", tight: "extraction time is tight", unknown: "extraction time unknown" };
    const warnings = tasks.filter(r => r.attention || riskNames[r.timeline.risk])
      .sort((a, b) => Number(b.attention?.reason === "contested") - Number(a.attention?.reason === "contested"));
    const alert = $("extractionAlert");
    alert.hidden = o.phase !== "planning" || !warnings.length;
    const html = warnings.map(row => {
      const { ship, timeline: t, attention: a } = row;
      const problem = a ? captureLabel(o, row) : `${ship.name} · ${captureTargetName(o, t)} · ${riskNames[t.risk]}`;
      const estimate = !state.selected.has(ship.id) && riskNames[t.risk] ? ` · ${timelineText(t).split(" · ")[0]}` : "";
      const tip = [a?.rule, a?.recovery, Play.timelineAssumptions].filter(Boolean).join(" ");
      return `<button type="button" data-capture-ship="${esc(ship.id)}" data-capture-task="${esc(t.id)}" data-tip="${esc(tip)}">${esc(problem + estimate)}</button>`;
    }).join("");
    if (alert.innerHTML !== html) alert.innerHTML = html;
    return tasks.filter(({ ship }) => state.selected.has(ship.id)).map(({ timeline: t }) => timelineText(t)).join(" / ");
  }
  function render() {
    const o = state.view; if (!o) return;
    updateShareControls();
    $("saveOwnCredential").hidden = !state.player;
    if (!state.selected.size || o.phase !== "planning") hideBurnCard();
    $("openConcession").hidden = o.phase === "complete" && !state.concessionPending;
    $("openConcession").textContent = state.concessionPending ? "Check concession receipt…" : "Concede match…";
    $("openConcession").disabled = state.busy || !!o.resolving;
    $("openConcession").title = o.resolving ? "Wait for the next accepted boundary before deciding whether to concede." :
      "Voluntarily end this match; the opponent wins. Available even while your orders are sealed waiting.";
    document.body.dataset.phase = o.phase;
    updateTutorial();
    $("boxSelect").hidden = o.phase !== "planning";
    $("boxSelect").setAttribute("aria-pressed", String(state.boxMode));
    document.querySelector(".planner").hidden = o.phase === "complete" || o.phase !== "deployment" && (!state.selected.size ||
      state.meetup?.shipIds.some(id => state.selected.has(id)) ||
      state.formation?.open && state.formation.shipIds.some(id => state.selected.has(id)));
    $("deployment").hidden = o.phase !== "deployment";
    if (o.phase !== "deployment" || o.submitted) closeArrivalPrecision(false);
    $("fleetBuilder").hidden = o.phase !== "deployment";
    if (o.phase !== "deployment") $("deploymentPrototype").hidden = true;
    $("deploy").hidden = o.phase !== "deployment";
    $("openPatternWorkshop").href = o.patternTest ? workshopRevision(o.patternTest) : `${basePath}/pattern-workshop.html`;
    $("openPatternWorkshop").target = o.patternTest ? "_self" : "_blank";
    $("openPatternWorkshop").textContent = o.patternTest ? "Return to workshop" : "Pattern workshop";
    $("planning").hidden = o.phase !== "planning";
    $("formationApproach").hidden = state.selected.size < 2;
    UI.controlAvailability($("formationApproach"), [
      o.submitted && "Orders are sealed.", state.busy && "Wait for the current request.",
      state.selected.size < 2 && "Select at least two own hulls.",
      ...meetupEligibility({ layer: state.layer }).excluded,
    ].filter(Boolean));
    renderStatus();
    if (o.phase === "deployment") { fleetEditor.render(fleetModel()); budget(); renderFleetExamples(); renderAssemblyKit(); }
    const selectedShips = o.own.filter(s => state.selected.has(s.id));
    $("selectedName").textContent = selectedShips.length > 1 ? `${selectedShips.length} ships selected` :
      selectedShips.map(s => s.name).join(" / ");
    const sublineEl = $("selectedSubline");
    if (sublineEl) {
      if (selectedShips.length > 1 && o.phase === "planning") {
        const rows = selectedShips.map(s => {
          const hasDraft = state.groups.some(g => g.shipIds.includes(s.id));
          const tags = [
            s.modules?.warhead ? `W×${s.modules.warhead}` : "",
            s.modules?.laser ? `L×${s.modules.laser}` : "",
            s.modules?.capture ? "Cap" : "",
            !s.alive ? "LOST" : "",
          ].filter(Boolean).join(" ");
          const tipParts = [
            s.name,
            s.modules?.warhead ? `${s.modules.warhead} warhead${s.modules.warhead > 1 ? "s" : ""}` : "",
            s.modules?.laser ? `${s.modules.laser} laser${s.modules.laser > 1 ? "s" : ""}` : "",
            s.modules?.capture ? `${s.modules.capture} capture` : "",
            hasDraft ? "draft staged" : "",
            `Layer ${s.layer ?? 0}`,
            "Click to inspect individually",
          ].filter(Boolean).join(" · ");
          return `<button type="button" class="multi-hull-row" data-focus-member="${esc(s.id)}" data-tip="${esc(tipParts)}">` +
            `<span>${esc(s.name)}</span><span class="hull-tags">${tags ? `<span>${esc(tags)}</span>` : ""}` +
            `${hasDraft ? `<span class="hull-draft">△</span>` : ""}` +
            `<span>L${s.layer ?? 0}</span></span></button>`;
        }).join("");
        const sig = selectedShips.map(s => `${s.id}:${s.alive}:${state.groups.some(g => g.shipIds.includes(s.id))}:${s.layer ?? 0}`).join("|");
        if (sublineEl.dataset.sig !== sig) {
          sublineEl.dataset.sig = sig;
          sublineEl.innerHTML = `<div class="multi-hull-list">${rows}</div>`;
        }
        sublineEl.hidden = false;
      } else {
        if (sublineEl.dataset.sig) { sublineEl.innerHTML = ""; sublineEl.dataset.sig = ""; }
        sublineEl.hidden = true;
      }
    }
    const hwEl = $("selectedHardware");
    if (hwEl) {
      const hasInv = selectedShips.some(s => s.inventory?.length);
      hwEl.hidden = o.phase !== "planning" || !hasInv;
      if (!hwEl.hidden) {
        const order = ["drive", "sensor", "laser", "shield", "deceiver", "capture", "warhead"];
        const byType = new Map();
        for (const s of selectedShips) for (const m of s.inventory || []) {
          if (!byType.has(m.type)) byType.set(m.type, []);
          byType.get(m.type).push({ ship: s.name, ...m });
        }
        const deadAll = selectedShips.every(s => !s.alive);
        const pills = (deadAll ? `<span class="hw-status" data-tip="Hull destroyed; hardware ablated.">DESTROYED</span>` : "") +
          [...byType.entries()].sort((a, b) => (order.indexOf(a[0]) + 1 || 99) - (order.indexOf(b[0]) + 1 || 99)).map(([type, list]) => {
            const live = list.filter(m => m.hp > 0).length, total = list.length;
            const damaged = live > 0 && list.some(m => m.hp > 0 && m.hp < m.maxHp || m.hp <= 0);
            const cls = !live ? "lost" : damaged ? "damaged" : "";
            const label = UI.glyphs[type]?.[0] || type;
            const count = live === total ? String(total) : `${live}/${total}`;
            const tip = `${label}: ${live}/${total} operational\n` +
              list.map(m => `${selectedShips.length > 1 ? `${m.ship} · ` : ""}${m.id}: ${m.hp.toFixed(1)}/${m.maxHp} HP${m.hp <= 0 ? " (destroyed)" : ""}`).join("\n") +
              "\nClick to open Fleet module inventory.";
            return `<button type="button" class="hw-pill ${cls}" data-open-topology data-tip="${esc(tip)}" aria-label="${esc(`${label} ${live} of ${total} live`)}">${UI.icon(type)}<span>${esc(count)}</span></button>`;
          }).join("");
        if (hwEl.dataset.sig !== pills) { hwEl.innerHTML = pills; hwEl.dataset.sig = pills; }
      }
    }
    renderPublicRoutes(o);
    const captureTasks = captureRows(o), selectedTimelines = renderCaptureTasks(o, captureTasks);
    $("selectionPrototype").hidden = !state.prototypes.some(p => state.selected.has(p.shipId));
    $("selectionPrototype").textContent = state.prototypes.filter(p => state.selected.has(p.shipId)).map(p => `${p.verb.toUpperCase()} / PROTOTYPE – cannot seal`).join(" · ");
    $("ships").innerHTML = o.own.map(s => `<div class="ship ${state.selected.has(s.id) ? "selected" : ""}">
      <label><input type="checkbox" data-ship="${esc(s.id)}" ${state.selected.has(s.id) ? "checked" : ""} ${!s.alive || !s.editable ? "disabled" : ""}>
      <b>${esc(s.name)} · L${s.layer ?? 0} ${s.carryingRelic ? `${UI.icon("capture")}<span title="Loaded capture modules">${s.cargoCount || 1}</span>` : ""}</b></label>
      <small>${s.alive ? `${number(Math.hypot(s.vx, s.vy))} km/s` : "DESTROYED"} <span class="mission-badge" data-tip="${esc(s.flight.mode)}${!s.editable ? " · locked: standing orders continue outside encounter" : ""}">${UI.icon(!s.editable || o.submitted ? "lock" : s.flight.mode)}${state.groups.some(g => g.shipIds.includes(s.id)) ? UI.icon("draft") : ""}</span></small>
      ${state.selected.has(s.id) && approachTelemetry(s, o) ? `<small class="approach-readout">${esc(approachTelemetry(s, o))}</small>` : ""}
      ${s.captureProgress ? `<small class="capture-readout">Coupling: ${s.captureProgress.toFixed(1)} s</small>` : ""}</div>`).join("");
    const captureModules = o.own.filter(s => state.selected.has(s.id)).flatMap(s => s.inventory.filter(m => m.type === "capture"));
    $("selectedCargo").hidden = !captureModules.length;
    $("selectedCargo").innerHTML = captureModules.map(m =>
      `<span title="${esc(m.id)} · ${m.cargo ? "cargo loaded" : m.hp > 0 ? "empty" : "destroyed"}">${UI.icon("capture")} ${m.cargo ? "LOADED" : m.hp > 0 ? "EMPTY" : "DEAD"}</span>`).join("");
    const hotDrives = o.own.filter(s => state.selected.has(s.id)).flatMap(s => s.inventory.filter(m => m.type === "drive" && (m.heat > .005 || Number.isFinite(m.burnedOutAt))));
    $("selectedHeat").hidden = !hotDrives.length;
    // Drives sharing a hull share their heat history; group equal states into one compact entry each.
    const heatGroups = new Map();
    for (const m of hotDrives) {
      const burnt = Number.isFinite(m.burnedOutAt), key = burnt ? "burnt" : m.heat.toFixed(1);
      if (!heatGroups.has(key)) heatGroups.set(key, { burnt, heat: m.heat, ids: [] });
      heatGroups.get(key).ids.push(burnt ? `${m.id} at T+${number(m.burnedOutAt)} s` : m.id);
    }
    $("selectedHeat").innerHTML = [...heatGroups.values()].sort((a, b) => b.burnt - a.burnt || b.heat - a.heat).map(g => {
      const risk = minuteRisk(g.heat), n = g.ids.length;
      const tip = g.burnt ? `Burned out (destroyed): ${g.ids.join(", ")}` :
        `Drive heat ${g.heat.toFixed(2)} (minutes of full emergency power; cools at or below rated thrust) · next full-emergency minute: ${number(risk * 100)}% burnout risk per drive · ${g.ids.join(", ")}`;
      return `<span class="${g.burnt ? "burnt" : risk >= .05 ? "hot" : ""}" data-tip="${esc(tip)}" aria-label="${esc(tip)}" tabindex="0">${UI.icon("emergency")}${n > 1 ? `${n}× ` : ""}${g.burnt ? "BURNT OUT" : `heat ${g.heat.toFixed(1)} · ${risk < .001 ? "<0.1" : number(risk * 100)}%/min`}</span>`;
    }).join("");
    $("siteTelemetry").textContent = o.own.filter(s => state.selected.has(s.id)).map(s => {
      const op = s.extraction; if (!op) return approachTelemetry(s, o);
      const status = (op.status || (op.active ? "working" : "paused")).replaceAll("-", " ").toUpperCase();
      if (["cargo-acquired", "secured"].includes(op.status)) return `${status} · ${op.status === "secured" ? "Cargo-free; vessel remains in flight." : "Escape beyond the outer boundary to score."}`;
      const normal = ["working", "coupling"].includes(op.status);
      const approaching = op.status === "paused" && s.operationReadiness?.stage === "approaching";
      return `${approaching ? "APPROACHING" : status} · ${op.active ? "BRIGHT" : "inactive"} · excavation ${number(op.excavation)} / ${o.rules.excavationDwell} s · coupling ${number(op.coupling)} / ${o.rules.captureDwell} s. ${normal ? "" : approaching ? s.operationReadiness.message : op.action || ""} ${approachTelemetry(s, o)}`;
    }).filter(Boolean).join(" / ");
    $("siteTelemetry").title = o.own.filter(s => state.selected.has(s.id) && s.extraction).map(s => `${s.extraction.reason || ""}. ${s.extraction.action || ""}`).join(" / ");
    $("siteTelemetry").hidden = !$("siteTelemetry").textContent;
    if (selectedTimelines) {
      $("siteTelemetry").textContent += `${$("siteTelemetry").textContent ? " · " : ""}${selectedTimelines}`;
      $("siteTelemetry").dataset.tip = Play.timelineAssumptions;
      $("siteTelemetry").hidden = false;
    }
    const selectedAttention = captureTasks.filter(({ ship, attention }) => attention && state.selected.has(ship.id));
    if (selectedAttention.length) {
      $("siteTelemetry").textContent = selectedAttention.map(({ attention: a }) =>
        `${captureTargetName(o, a)} · Capture ${a.reason.replaceAll("-", " ")}. ${a.rule ? a.rule + " " : ""}${a.recovery}`).join(" / ") +
        (selectedTimelines ? " · " + selectedTimelines : "");
      $("siteTelemetry").hidden = false;
    }
    $("siteTelemetry").classList.toggle("warn", !!selectedAttention.length);
    $("ships").querySelectorAll("[data-ship]").forEach(box => box.onchange = () => {
      if (box.checked) state.selected.add(box.dataset.ship); else state.selected.delete(box.dataset.ship);
      render(); loadSelection();
    });
    const destination = $("destination").value;
    $("destination").innerHTML = o.bodies.map(b => `<option value="${b.id}">${esc(bodyLabel(b))} (${b.kind})</option>`).join("");
    $("destination").value = destination || o.relic.fix?.bodyId || $("destination").options[0]?.value;
    const cargoId = $("cargo").value;
    $("cargo").innerHTML = '<option value="">Body site</option>' + (o.relic.mobile?.tracks || []).filter(t => t.fix)
      .map(t => `<option value="${esc(t.id)}">${esc(t.id)}${t.fix.stale ? " · historical" : ""} · ±${number(t.fix.projectedPositionSigma)} km</option>`).join("");
    if ([...$("cargo").options].some(x => x.value === cargoId)) $("cargo").value = cargoId;
    else if (cargoId && state.groups.some(g => g.shipIds.some(id => state.selected.has(id)) &&
      [g.flight, ...(g.flight?.legs || [])].some(f => f?.cargoId === cargoId))) keepCargoOption(cargoId);
    const contact = $("contact").value;
    $("contact").innerHTML = o.contacts.filter(c => ["track", "cargo"].includes(c.kind) && (c.layer ?? 0) === plannedLayer())
      .map(c => `<option value="${esc(c.id)}">${esc(humanContactName(c.id))} · L${c.layer ?? 0}${c.kind === "cargo" ? " / cargo estimate" : ""}</option>`).join("");
    if ([...$("contact").options].some(x => x.value === contact)) $("contact").value = contact;
    const laserShip = editableSelection().length === 1 ? editableSelection()[0] : null;
    $("laserEngagement").hidden = !laserShip?.modules.laser;
    $("weaponsPosture").hidden = !laserShip?.modules.laser;
    const hardware = $("laserHardware").value, laserTarget = $("laserTarget").value;
    $("laserHardware").innerHTML = '<option value="">Whole ship</option>' +
      (laserShip?.inventory || []).filter(m => m.type === "laser" && m.hp > 0)
        .map(m => `<option value="${esc(m.id)}">${esc(m.id)}</option>`).join("");
    if ([...$("laserHardware").options].some(x => x.value === hardware)) $("laserHardware").value = hardware;
    $("laserTarget").innerHTML = '<option value="">Choose explicitly</option>' + Play.fleetContacts(Play.commander(o))
      .filter(c => ["track", "bearing"].includes(c.kind)).map(c => {
        const source = c.fireControl.find(s => s.shipId === laserShip?.id);
        const label = source?.source === "none" ? "none yet · standing" :
          `${source?.source || "unknown"} · age ${number(source?.evidenceAge)} s`;
        return `<option value="${esc(c.id)}">${esc(humanContactName(c.members[0]?.id || c.id))} · ${label}</option>`;
      }).join("");
    $("laserTarget").value = laserTargetOption(laserTarget, laserShip?.id);
    const limits = o.commandLimits || { minDuration: o.rules.minimumCommanderWindow, maxDuration: 3600, defaultDuration: 900 };
    const floor = limits.minDuration ?? minimumCommanderWindow;
    const fixed = o.decisionCadence === "fixed-planning";
    const extended = o.decisionCadence === "extended-tactical", durationContext = `${o.matchId}:${o.side}`;
    const duration = Number($("duration").value), values = fixed ?
      [...limits.durations] :
      [floor, 120, 180, 300, 900, 1800, 3600];
    if (!values.includes(limits.defaultDuration)) values.push(limits.defaultDuration);
    const availableDurations = values.filter(n => n >= floor && n <= limits.maxDuration).sort((a, b) => a - b);
    const requested = o.submitted ? o.ownPending?.duration ?? limits.defaultDuration :
      $("duration").dataset.context !== durationContext ? limits.defaultDuration : duration;
    if (o.submitted && Number.isInteger(requested) && requested >= floor && requested <= limits.maxDuration && !availableDurations.includes(requested))
      availableDurations.push(requested);
    $("duration").innerHTML = availableDurations.map(n => `<option value="${n}">${n < 60 ? n + " seconds" : n / 60 + " minutes"}</option>`).join("");
    $("duration").value = availableDurations.includes(requested) ? requested : limits.defaultDuration;
    $("duration").min = floor;
    $("duration").title = `Commander decisions are at least ${floor} simulated seconds apart; only terminal outcomes end earlier.`;
    $("duration").dataset.context = durationContext;
    $("cadenceNotice").hidden = !extended && !fixed;
    const minutes = n => `${number(n / 60)}-minute`;
    $("cadenceNotice").textContent = fixed ? publicProfile(o) ?
      `≤${number(limits.defaultDuration)} s execution · planning paused; ${number(floor)} s brief flybys only when eligible.` :
      `${minutes(limits.defaultDuration)} planning; interrupts wait at least ${number(floor)} s. Captains react in-turn.` :
      `${minutes(limits.defaultDuration)} planning windows · interrupts wait at least ${number(floor)} s`;
    if (fixed) document.querySelectorAll("[data-cadence]").forEach(el => {
      el.textContent = minutes(el.dataset.cadence === "window" ? limits.defaultDuration : floor);
    });
    document.querySelectorAll("[data-rule]").forEach(el => {
      const value = o.rules?.[el.dataset.rule]; if (Number.isFinite(value)) el.textContent = String(value);
    });
    document.querySelectorAll("[data-public-only]").forEach(el => { el.hidden = !publicProfile(o); });
    document.querySelectorAll("[data-legacy-only]").forEach(el => { el.hidden = publicProfile(o); });
    document.querySelectorAll("[data-time-limit-only]").forEach(el => { el.hidden = !!o.scenario || !Number.isFinite(o.rules.simulatedTimeLimit); });
    document.querySelectorAll("[data-ordinary-objective-only]").forEach(el => { el.hidden = !!o.scenario; });
    $("scenarioBriefing").hidden = !o.missionBriefing;
    $("scenarioBriefing").textContent = o.missionBriefing || "";
    const sealed = state.busy || o.submitted || o.phase !== "planning";
    $("continueLabel").hidden = !fixed;
    $("continueWindows").disabled = sealed || Number($("duration").value) === limits.minDuration;
    if (o.submitted) $("continueWindows").value = o.ownPending?.continueWindows ?? 1;
    $("duration").disabled = sealed;
    for (const id of ["stage", "clearOrders"]) $(id).disabled = sealed;
    $("orderEditor").querySelectorAll("input,select,textarea,button").forEach(el => { el.disabled = sealed || !editableSelection().length; });
    laserTargetFeedback();
    $("missionToolbar").querySelectorAll("button").forEach(b => { b.disabled = sealed || !editableSelection().length; b.setAttribute("aria-pressed", String(b.dataset.mission === $("mission").value)); });
    const changedIds = new Set(state.groups.flatMap(g => g.shipIds));
    if (state.comparison?.turn !== o.turn || state.comparison?.matchId !== o.matchId) state.comparison = null;
    $("pinComparison").textContent = state.comparison ? "Clear comparison" : "Keep forecast for comparison";
    $("pinComparison").disabled = sealed || state.previewing || !!state.draftError || !state.previewResult;
    renderForecastSummary();
    const bodyDrafts = state.groups.filter(g => g.shipIds.some(id => state.selected.has(id)) &&
      (g.flight?.mode === "sequence" ? g.flight.legs : [g.flight]).some(l => l?.bodyId));
    const approachPreview = $("captureApproachPreview");
    approachPreview.hidden = !bodyDrafts.length;
    const approachPaths = (state.previewResult?.paths || []).filter(p => state.selected.has(p.id) && p.captureApproach);
    approachPreview.textContent = state.previewing ? "Approach preview pending" : !approachPaths.length ?
      "Approach preview unavailable" : (state.draftError ? "Previous preview · invalid draft\n" : "") + approachPaths.slice(0, 4).map(p => {
        const a = p.captureApproach.orbitArrival, c = a || p.captureApproach.final;
        return `${p.id} · ${p.failure ? p.failure.code : a ? `Orbit +${durationText(a.etaSeconds)}` :
          `Orbit not reached (+${durationText(p.captureApproach.assessedThrough - o.time)} forecast)`}` +
          (c ? ` · h ${number(c.altitude)} / ≤${number(c.altitudeLimit)} km · residual ${number(c.captureSpeedResidual)} / ≤${number(c.speedLimit)} km/s` : "") +
          ` · Δv ${number(a?.propulsiveDeltaV ?? p.propulsion?.deltaV)} km/s`;
      }).join("\n") + (approachPaths.length > 4 ? `\n${approachPaths.length - 4} more hulls · Draft details` : "");
    approachPreview.dataset.tip = "Step-resolved own guidance forecast, not guaranteed pickup. Speed is the minimum velocity residual against body station keeping or either circular orbit. No propellant resource is modeled. Full per-member paths remain in Draft details.";
    renderTopology(sealed);
    renderRegroup();
    state.reconfigure.forEach(op => { changedIds.add(op.shipId); if (op.kind === "transfer") changedIds.add(op.targetId); });
    $("clearOrders").hidden = !state.groups.length && !state.reconfigure.length && !state.continued.length && !state.held.length &&
      !state.draftError && !state.prototypes.length && !state.sortieStaged && !state.sortieRecalls?.length && !state.strikeStaged &&
      !state.draftRestored && !state.draftCache;
    const continued = (o.ownPending || command()).continue || [], held = (o.ownPending || command()).hold || [];
    $("draftDetails").hidden = !state.groups.length && !continued.length && !held.length && !state.reconfigure.length && !state.draftError && !state.sortieStaged;
    $("draftDetails").querySelector("summary").textContent = o.submitted ? "Sealed orders" : "Draft details";
    $("queued").textContent = [...state.groups.map(g => `${g.shipIds.map(id => o.own.find(s => s.id === id)?.name || id).join(", ")} · ${g.flight?.mode || "systems"}`),
      ...continued.map(id => `${id} · continue`), ...held.map(id => `${id} · hold reserve`), ...state.reconfigure.map(regroupDescription),
      ...(state.sortieStaged ? [`${state.sortieStaged.title} · ${state.sortieStaged.slots.length} pickets${sortieCurrent(state.sortieStaged) ? "" : " · review again"}`] : [])].join(" / ") || "No staged orders.";
    renderSortie();
    renderStrikeEditor();
    $("commitStrip").hidden = o.phase === "deployment" || o.phase === "complete";
    renderCommit();
    $("commitState").textContent = o.resolving || o.submitted ? "" : state.previewing ? "DRAFT · computing path" :
      state.strikeStaged && !strikeCurrent(state.strikeStaged) ? "STRIKE DRAFT · review again" :
      state.draftError ? "DRAFT · needs correction" : held.length ? `${held.length} held in reserve` :
      command().continue.length && $("idleContinued").hidden ? `${command().continue.length} continued` : "";
    $("prototypeWarning").hidden = !state.prototypes.length;
    $("prototypeWarning").textContent = state.meetup?.joint ? "PROTOTYPE · cannot seal" :
      state.prototypes.length ? `PROTOTYPE – cannot seal: ${state.prototypes.map(p => `${o.own.find(s => s.id === p.shipId)?.name || p.shipId} / ${p.verb}`).join(", ")}. Undo/remove prototype or choose Transit.` : "";
    $("prototypeWarning").classList.toggle("compact", !!state.meetup?.joint);
    $("prototypeWarning").title = state.meetup?.joint ? "No shared arrival/departure barrier or scheduled dock/split. Remove the joint/split sketch or undo to seal independent approaches." : "";
    $("removeMeetupPrototype").hidden = !state.meetup?.joint;
    $("roll").removeAttribute("title");
    $("undoTarget").hidden = false;
    $("clearOrders").hidden = false;
    UI.controlAvailability($("undoTarget"), [o.submitted && "Orders are sealed at this boundary.", state.busy && "Wait for the current request.",
      !state.targetUndo.length && "No target edit to undo."].filter(Boolean));
    UI.controlAvailability($("clearOrders"), [o.submitted && "Orders are sealed at this boundary.", state.busy && "Wait for the current request.",
      !state.groups.length && !continued.length && !held.length && !state.reconfigure.length && !state.draftError && !state.prototypes.length && "No drafts to revert."].filter(Boolean));
    const pastRes = isViewingPast();
    $("resolutionNote").textContent = pastRes ? "" : state.lastResolution;
    $("resolutionNote").dataset.tip = pastRes ? "" : (state.lastResolutionTip || "");
    $("resolutionNote").hidden = pastRes || !state.lastResolution;
    const fix = o.relic.fix, identification = o.relic.identification, mobile = o.relic.mobile;
    const progress = identification?.status === "need-baseline" ? `BASELINE / ${number(identification.baseline)} / ${number(identification.requiredBaseline)} km` :
      identification?.status === "need-mobile-bearings" ? `MOBILE / ${identification.observations} / ${identification.requiredObservations} bearings` :
      ({ "surveying": `SURVEY / ${o.relic.candidates?.length || 0} candidates`, "ambiguous-body": "RELIC BEACON / ambiguous bodies", "inconsistent-bearings": "RELIC BEACON / inconsistent bearings",
        "poor-mobile-geometry": "MOBILE / change sensor geometry", "unreliable-motion-fit": "MOBILE / unreliable motion fit" })[identification?.status] ||
      (() => { const n = identification?.observations ?? o.relic.bearings.length; return `${o.relic.signalState === "mobile" ? "MOBILE" : "RELIC BEACON"} / ${n} bearing${n === 1 ? "" : "s"}`; })();
    $("focusRelic").hidden = !o.relic.location && !publicSites(o).length;
    UI.instrumentButton($("focusRelic"), "capture", !o.relic.location && publicSites(o).length ? "Focus public starting sites" : "Focus relic fix");
    $("relicStatus").textContent = o.relic.carriedByOwn ? `Relic aboard ${o.relic.carriedByOwn}. Plot an extraction burn!` :
      fix?.kind === "body" ? `${o.relic.settlement ? "Inferred settlement" : "Triangulated"}: ${o.bodies.find(b => b.id === fix.bodyId)?.name}. ${fix.observations} bearings; ${number(fix.baseline)} km baseline.` :
      fix?.kind === "mobile" ? `${fix.stale ? "STALE / " : ""}Mobile estimate. Projected uncertainty ~${number(fix.projectedPositionSigma ?? fix.positionSigma)} km. Fix age ${number(o.time - fix.epoch)} s. Constant velocity; manoeuvres unknown. Anchored candidates are separate.` :
      `${progress}. ${o.relic.signalState === "mobile" ? `${mobile?.stale ? "STALE / " : ""}Mobile evidence${mobile?.age != null ? ` ${number(mobile.age)} s old` : ""}; anchored candidates are separate. ` : ""}Separate sensor positions or change course to improve localization.`;
    $("relicSummary").textContent = o.relic.carriedByOwn ? `RELIC / ${o.own.find(s => s.id === o.relic.carriedByOwn)?.name}` :
      fix?.kind === "body" ? `${o.relic.settlement ? "INFERRED SETTLEMENT" : "FIX"} / ${o.bodies.find(b => b.id === fix.bodyId)?.name}` :
      fix?.kind === "mobile" ? `${fix.stale ? "STALE" : "FIX"} / mobile / ${number(fix.age ?? o.time - fix.epoch)} s / ±${number(fix.projectedPositionSigma ?? fix.positionSigma)} km` :
      o.relic.signalState === "mobile" ? `${mobile?.stale ? "STALE / " : ""}${progress}${mobile?.age != null ? ` / ${number(mobile.age)} s` : ""}` : progress;
    $("relicSummary").hidden = o.phase === "deployment";
    $("relicSummary").dataset.tip = $("relicStatus").textContent;
    if (o.objectives?.total > 1 && !o.relic.fix) {
      const knownSites = o.relic.anchored?.fixes?.filter(f => !o.relic.securedSites?.[f.bodyId]).length || 0;
      const cargos = o.relic.mobile?.tracks?.length || 0;
      const summary = [knownSites ? `${knownSites} site${knownSites > 1 ? "s" : ""}` : "",
        cargos ? `${cargos} cargo track${cargos > 1 ? "s" : ""}` : ""].filter(Boolean).join(" · ");
      if (summary) $("relicSummary").textContent = summary;
      $("relicStatus").textContent = `${knownSites} independently surveyed sites; ${cargos} delivered cargo tracks; ${o.relic.ownCargo?.length || 0} own cargo. Select a body or cargo on the map. ${progress}.`;
    }
    if (publicSites(o).length) {
      const received = $("relicStatus").textContent;
      $("relicStatus").textContent = `Public at start (t=0): ${publicSites(o).map(site =>
        o.bodies.find(body => body.id === site.bodyId).name).join(", ")}. Static starting knowledge only, not current occupancy. ` +
        `No survey prerequisite; own contradictory search results still apply. Received evidence: ${received}`;
      if (!o.relic.fix && !o.relic.carriedByOwn && o.relic.signalState !== "mobile") $("relicSummary").textContent =
        `${publicSites(o).length} PUBLIC START SITES · L0${o.relic.mobile?.tracks?.length ? ` · ${o.relic.mobile.tracks.length} received cargo tracks` : ""}`;
      $("relicSummary").hidden = false;
      $("relicSummary").dataset.tip = $("relicStatus").textContent;
    }
    const objectives = o.objectives;
    $("objectiveScore").hidden = !objectives || o.phase === "deployment" || secureSkirmish(o.scenario?.id);
    $("objectiveScore").innerHTML = objectiveReadout(o);
    $("objectiveScore").title = `Public extraction score. First to ${objectives?.target} of ${objectives?.total} relics wins.`;
    $("objectiveScore").setAttribute("aria-label", `${$("objectiveScore").textContent}. ${$("objectiveScore").title}`);
    const bearings = o.contacts.filter(c => c.kind === "bearing").length;
    const tracks = o.contacts.filter(c => c.kind === "track").length;
    $("contactList").innerHTML = o.contacts.length ?
      `<p><strong>${tracks} ship ${tracks === 1 ? "track" : "tracks"} · ${bearings} ${bearings === 1 ? "bearing" : "bearings"} without range</strong></p>` + o.contacts.map(c => {
        const source = o.own.find(s => s.id === reportSource(c))?.name ?? reportSource(c);
        const clues = (UI.bandStrip(c.bands, o.time)?.seen ?? []).map(b => `${b.state === "weak" ? "weak " : ""}${b.kind}`).join(", ");
        const evidence = c.kind === "bearing" ? `Bearing ${bearingText(c)} · range unknown` :
          c.kind === "track" ? "Ranged track" : c.kind;
        return `<p><strong>${esc(evidence)}</strong> · L${c.layer ?? 0}${c.stale ? " (historical)" : ""}<br>` +
          `${esc(source ?? "Unknown receiver")} · observation age ${observationAge(o, c)}${clues ? `<br>Bands: ${esc(clues)}` : ""}<br>${esc(c.id)}</p>`;
      }).join("") : "<p>No delivered contacts.</p>";
    $("operationList").innerHTML = (o.relic.operations || []).map(op => {
      const body = o.bodies.find(b => b.id === op.bodyId)?.name ?? op.bodyId;
      const source = o.own.find(s => s.id === op.observerId)?.name ?? op.observerId;
      return `<p><strong>Extraction-like · ${esc(body)}</strong><br>${esc(source ?? "Unknown receiver")} · ${number(o.time - op.receivedAt)} s old</p>`;
    }).join("");
    $("operationList").hidden = !o.relic.operations?.length;
    $("events").innerHTML = [...o.events].reverse().map(e => `<div class="logEntry">${elapsed(e.at ?? e.time)} ${esc(e.type)} ${esc(e.shipId || e.bodyId || e.reason || "")}${e.status ? ` / ${esc(e.status)}: ${esc(e.reason)}. ${esc(humanReferenceText(e.action))}` : ""}</div>`).join("");
    const report = o.turnReport;
    $("turnReport").textContent = report ? `${number(report.endTime - report.startTime)} s executed. ` +
      `${Play.rolloutExplanation(Play.commander(o))?.meaning || ""} ` +
      (report.counts["combat-fire"] ? "Own pulses emitted; enemy hits and losses unknown. " : "") +
      Object.entries(report.counts).map(([type, count]) => `${type}: ${count}`).join(" / ") +
      executionFireControl(o, report) +
      (report.hardwareLoss?.length ? " / Own HP lost: " + report.hardwareLoss.map(m => `${m.moduleId}: ${number(m.hpLost)}`).join(", ") : "") +
      (report.patternInstances || []).map(p => ` / ${p.title} · ${p.formation}: ${p.slots.map(sortieSlotLabel).join("; ")}`).join("") +
      (report.notices.length ? " / " + report.notices.map(n => `${elapsed(n.time)} ${n.shipId || ""} ${n.type}${n.reason ? ": " + n.reason : ""}`).join("; ") : "") +
      (report.omittedNotices ? ` / ${report.omittedNotices} earlier notices omitted; event counts cover the entire execution.` : "") :
      "No execution summary yet.";
    $("inventory").textContent = o.own.filter(s => state.selected.has(s.id)).map(s => `${s.name}\n${s.inventory.map(m => `${m.id}: ${m.hp.toFixed(1)}/${m.maxHp} HP${m.type === "capture" ? m.cargo ? " · CARGO LOADED" : m.hp > 0 ? " · EMPTY SLOT" : " · DESTROYED SLOT" : ""}`).join("\n")}` +
      (s.captain ? `\nCaptain standing orders:\n${JSON.stringify(s.captain, null, 2)}` : "")).join("\n\n");
    $("observationShape").textContent = JSON.stringify({ version: o.version, side: o.side, phase: o.phase, time: o.time, keys: Object.keys(o) }, null, 2);
    const object = $("mapObject").value;
    const objects = [...displayShips(), ...o.bodies, ...o.contacts.filter(c => local(c) &&
      (["track", "cargo"].includes(c.kind) || c.kind === "bearing" && bearingOrigin(c))), ...localGateways()];
    $("mapObject").innerHTML = `<option value="">Objects</option>` + objects.map(p => {
      const source = p.kind === "bearing" && o.own.find(s => s.id === reportSource(p));
      const name = p.kind === "bearing" ? `${source?.name ?? p.id} · ${number(degrees(p.bearing))}° · no range` : p.name || p.id;
      return `<option value="${esc(p.id)}">${esc(Number.isInteger(p.toLayer) ? gatewayName(p) : `${name} · L${p.layer ?? 0}`)}</option>`;
    }).join("");
    $("mapObject").value = [...$("mapObject").options].some(option => option.value === object) ? object :
      displayShips().find(ship => state.selected.has(ship.id))?.id || "";
    state.observationWarnings = [];
    const failures = o.own.filter(s => s.flightProgress?.status === "failed" && !state.groups.some(g => g.shipIds.includes(s.id) && g.flight));
    if (failures.length && !state.draftError) state.observationWarnings.push(errorText({ issues: failures.map(s => ({ ...s.flightProgress.failure, shipId: s.id })) }));
    const translationFailures = o.own.filter(s => s.translationFailure && !state.groups.some(g => g.shipIds.includes(s.id) && g.flight));
    if (translationFailures.length && !state.draftError) state.observationWarnings.push(errorText({ issues: translationFailures.map(s => ({ ...s.translationFailure, shipId: s.id })) }));
    const captainFailures = o.own.filter(s => ["fallback", "unresolved"].includes(s.captain?.lastDecision?.status) &&
      !state.groups.some(g => g.shipIds.includes(s.id) && g.captain));
    if (captainFailures.length && !state.draftError) state.observationWarnings.push(errorText({ message: captainFailures.map(s => {
      const decision = s.captain.lastDecision, issue = decision.error?.issues?.[0];
      return `${s.name}: captain retained standing orders (${decision.error?.code || "planning escalation unresolved"}). ` +
        (issue ? `${issue.code}: ${issue.message} ${issue.recovery || ""}` : "Review its program or restore the configured solver.");
    }).join(" ") }));
    renderErrors();
    missionContext();
    renderPlot();
    draw();
  }
  function editableSelection() { return state.view.own.filter(s => state.selected.has(s.id) && s.alive && s.editable); }
  function selectionAvailability(ships = state.view.own.filter(s => state.selected.has(s.id))) {
    return [state.busy && "Wait for the current request to finish.",
      state.view.submitted && "Orders are sealed at this boundary.",
      state.view.phase !== "planning" && "Available during planning.",
      !ships.length && "Select a ship.",
      ships.some(s => !s.alive || !s.editable) && "This ship is not editable at this boundary."].filter(Boolean);
  }
  function syncSelectionAvailability() {
    const ships = state.view.own.filter(s => state.selected.has(s.id)), ship = ships.length === 1 ? ships[0] : null;
    for (const el of $("planning").querySelectorAll("button,input,select,textarea")) {
      if (el.dataset.mission || el.dataset.power || el.dataset.regroupLink || el.dataset.openTopology !== undefined ||
        el.closest("#patternSortie") ||
        ["selectionGrip", "redockSelection", "clearSelection", "selectionLocator", "undoRegroup", "captureApproach", "observerArc"].includes(el.id)) continue;
      const owner = el.closest("[data-fleet-ship],[data-cluster]"),
        ownerId = owner?.dataset.fleetShip || owner?.dataset.cluster,
        member = ownerId && regroupShips().find(s => s.id === ownerId),
        reasons = member?.draft && !member.editable ? [...selectionAvailability(ships), "Drafted hulls coast until a later planning boundary."] :
          selectionAvailability(ownerId ? state.view.own.filter(s => s.id === ownerId) : ships);
      if (ownerId && state.reconfigure.some(op => op.kind === "dock" && [op.shipId, op.targetId].includes(ownerId)))
        reasons.push("This hull is already included in a draft dock.");
      const type = { sensorMode: "sensor", sensorPointTarget: "sensor", activeSensor: "sensor", sensorWidth: "sensor",
        shieldEnabled: "shield", shieldPointTarget: "shield", shieldWidth: "shield",
        effect: "deceiver", deceiverPointTarget: "deceiver", deceptionWidth: "deceiver", deceiverAllocation: "deceiver",
        laserHardware: "laser", laserEnabled: "laser" }[el.id] || (el.dataset.bandTask ? "deceiver" : undefined);
      if (el.dataset.bandTask) reasons.push(...bandChipReasons(el.dataset.bandTask));
      if (type && !ships.every(s => s.modules[type])) reasons.push(`This edit requires operational ${UI.glyphs[type][0].toLowerCase()} hardware on each selected ship.`);
      if (["patchSystems", "systemHeading"].includes(el.id) &&
          !Object.keys(arcFields).some(kind => ships.length && ships.every(s => s.modules[kind])))
        reasons.push("No operational directional system is common to the selection.");
      if (["separateModules", "dockModules", "rendezvousModules", "cancelDock"].includes(el.id) && !ship)
        reasons.push("Select exactly one ship.");
      if (el.id === "separateModules" && ship) {
        const count = ship.inventory.filter(m => state.moduleSelection.has(m.id)).length;
        if (!count) reasons.push("Select modules to separate.");
        if (count === ship.inventory.length) reasons.push("Leave at least one module in the parent ship.");
      }
      if (el.id === "addBurn") {
        const reason = groupRendezvousBurnBlock(ships);
        if (reason) reasons.push(reason);
      }
      if (el.id === "deleteLeg" && !state.plot?.legs.length) reasons.push("Select a flight leg.");
      if (el.id === "flightReadout" && !state.plot?.legs.length) reasons.push("Add a flight leg before editing precision.");
      if (el.id === "stageLaser") {
        const target = Play.fleetContacts(Play.commander(state.view)).find(c => c.id === $("laserTarget").value);
        if (!ship?.modules.laser) reasons.push("Selected ship has no operational laser.");
        if (!target) reasons.push("Select a delivered target.");
      }
      if (el.disabled && !reasons.length) reasons.push("Unavailable at this planning boundary.");
      UI.controlAvailability(el, reasons);
    }
  }
  UI.guardAvailability($("planning"));
  UI.guardAvailability($("commitStrip"));
  // A staged cargo target withdrawn from delivered tracks stays visible instead of silently becoming "Body site".
  function keepCargoOption(id) {
    $("cargo").add(new Option(`${id} · not in current delivered tracks`, id)); $("cargo").value = id;
  }
  function loadSelection() {
    const s = state.view?.own.find(s => state.selected.has(s.id));
    if (!s) return;
    const groups = state.view.submitted ? state.view.ownPending?.groups || state.groups : state.groups;
    const draft = groups.find(g => g.shipIds.includes(s.id)), flight = draft?.flight || s.flight;
    if (flight.mode === "formation") {
      const { _formation, startedAt, ...spec } = flight;
      const slots = _formation ? Formation.standingSlots(state.view.own, flight) : null;
      const shipIds = slots ? slots.map(slot => slot.id) :
        groups.filter(g => g.flight?.mode === "formation" && g.flight.id === spec.id &&
          JSON.stringify(g.flight) === JSON.stringify(flight)).flatMap(g => g.shipIds);
      spec.leadId ||= _formation?.leadId || shipIds[0];
      spec.pattern ||= "line"; spec.spacing ??= 500; spec.approachBearing ??= 0; spec.echelonSeconds ??= 0;
      const prior = state.formation;
      if (prior?.flight.id !== spec.id || prior.startedAt !== startedAt ||
          prior.shipIds.length !== shipIds.length || !prior.shipIds.every((id, i) => id === shipIds[i]))
        state.formation = { flight: spec, shipIds, open: true, horizon: spec.timeout,
          standing: !draft?.flight, reference: _formation?.reference, startedAt, slots,
          partial: !!slots && slots.length !== _formation.members.length };
      document.querySelector(".planner").hidden = state.formation.open;
      state.plot = null;
    }
    state.baseFlight = structuredClone(flight);
    state.plot = flight.mode === "sequence" ? { shipId: s.id, shipIds: [...state.selected].filter(id => {
      const other = state.groups.find(g => g.shipIds.includes(id))?.flight;
      return id === s.id || other && JSON.stringify(other) === JSON.stringify(flight);
    }), index: 0, legs: remainingLegs(s, flight, !!draft?.flight),
      sourceOffset: draft?.flight ? 0 : s.flightProgress?.index || 0 } : null;
    $("mission").value = flight.mode;
    if (flight.bodyId) $("destination").value = flight.bodyId;
    $("cargo").value = flight.cargoId || "";
    if (flight.cargoId && $("cargo").value !== flight.cargoId) keepCargoOption(flight.cargoId);
    if (flight.contactId) $("contact").value = flight.contactId;
    if (["intercept", "strike"].includes(flight.mode) && flight.cargoId) $("contact").value = flight.cargoId;
    if (flight.mode === "strike") {
      $("fuseRadius").value = flight.fuseRadius ?? "";
      $("strikeArm").value = flight.arm ?? "terminal";
      $("strikeArmRange").value = flight.armRange ?? 100;
    }
    $("interceptProfile").value = flight.profile || "rendezvous";
    $("interceptHorizon").value = flight.horizon || 21600; $("interceptRange").value = flight.range || 2000;
    $("interceptOpportunities").value = flight.opportunities || 3;
    if (flight.nodeId) $("gateway").value = flight.nodeId;
    $("heading").value = normDegrees(flight.heading ?? Math.atan2(s.vy, s.vx)).toFixed(1);
    $("power").value = (flight.power ?? 1) * 100;
    $("emergencyPower").checked = flight.emergencyPower === true;
    const burnLeft = flight.mode === "burn" || flight.mode === "evasive" ?
      Math.max(0, (flight.duration ?? (flight.mode === "burn" ? defaultBurnSpan : 3600)) -
        (draft?.flight ? 0 : state.view.time - (flight.startedAt ?? state.view.time))) : defaultBurnSpan;
    const burnDone = flight.mode === "burn" && burnLeft === 0 && !draft?.flight;
    $("burnDuration").value = burnDone ? "" : Number(burnLeft.toFixed(1));
    $("burnDuration").placeholder = burnDone ? "—" : "";
    $("burnDuration").dataset.tip = burnDone ?
      "Standing burn completed. Click New burn or enter a duration to stage another burn." : "";
    if ($("burnCompleteBar")) $("burnCompleteBar").hidden = !burnDone;
    const response = draft && Object.hasOwn(draft, "damageResponse") ? draft.damageResponse : s.damageResponse;
    $("damageEnabled").checked = !!response && !response.triggeredAt;
    if ($("damageReflexFields")) $("damageReflexFields").hidden = !$("damageEnabled").checked;
    $("damageLoss").value = response?.hpLoss ?? 5;
    $("damageHeading").value = normDegrees(response?.heading ?? Math.atan2(s.y, s.x)).toFixed(1);
    const capStanding = $("captainStanding"), capPosture = $("captainPosture"), capDir = $("captainDirective");
    if ($("captainError")) { $("captainError").textContent = ""; $("captainError").hidden = true; }
    if (capStanding && capPosture && capDir) {
      const selectedShips = editableSelection();
      const cap = draft?.captain || s.captain?.program || null;
      const presetVal = cap?.mode === "hold" ? "hold" :
        (typeof cap?.preset === "string" ? cap.preset : Array.isArray(cap?.preset) ? cap.preset[0] : "standing");
      const briefing = draft?.briefing ?? cap?.briefing ?? s.captain?.fleetDirective?.briefing ?? s.fleetDirective ?? "";
      for (const opt of capPosture.options) {
        if (!opt.dataset.baseLabel) opt.dataset.baseLabel = opt.textContent;
        const val = opt.value;
        let missing = "";
        if (window.CbeamsCaptainOrders && selectedShips.length && !["standing", "hold"].includes(val)) {
          for (const h of selectedShips) {
            try {
              try { window.CbeamsCaptainOrders.compile({ preset: val }, h); }
              catch (err) {
                if (err?.field === "params.allowFlightChange") window.CbeamsCaptainOrders.compile({ preset: val, params: { allowFlightChange: true } }, h);
                else throw err;
              }
            } catch (err) { missing = err?.message || "Missing hardware"; break; }
          }
        }
        opt.disabled = !!missing;
        opt.textContent = missing ? `${opt.dataset.baseLabel} (ineligible)` : opt.dataset.baseLabel;
        opt.title = missing || "";
      }
      capPosture.value = [...capPosture.options].some(o => o.value === presetVal && !o.disabled) ? presetVal : "standing";
      capDir.value = typeof briefing === "string" ? briefing : "";
      if ($("clearCaptainOrder")) $("clearCaptainOrder").hidden = !draft?.captain;
      const parts = [];
      const pLabel = capPosture.selectedOptions[0]?.dataset.baseLabel || capPosture.selectedOptions[0]?.textContent || "Standing orders (auto)";
      parts.push(draft?.captain ? `Draft: ${pLabel}` : `Standing: ${pLabel}`);
      if (response && !response.triggeredAt) parts.push(`Withdraw ≥${response.hpLoss} HP (${normDegrees(response.heading).toFixed(0)}°)`);
      else parts.push("No damage reflex");
      capStanding.textContent = parts.join(" · ");
    }
    loadSystemSelection(s, draft);
    missionContext();
    if (typeof syncDeckFocus === "function") syncDeckFocus();
    renderPlot(); renderRegroup(); draw();
  }
  function loadSystemSelection(s, draft) {
    $("patchSystems").checked = false; $("advanced").value = draft?.systems || draft?.moduleMissions || draft?.captain || draft && Object.hasOwn(draft, "damageResponse") ?
      JSON.stringify({ ...(draft.systems || {}), ...(draft.moduleMissions ? { moduleMissions: draft.moduleMissions } : {}),
        ...(Object.hasOwn(draft, "damageResponse") ? { damageResponse: draft.damageResponse } : {}),
        ...(draft.captain ? { captain: draft.captain } : {}) }, null, 2) : "";
    const sy = structuredClone(s.systems);
    for (const [type, patch] of Object.entries(draft?.systems || {})) if (sy[type]) Object.assign(sy[type], patch);
    $("laserHardware").value = "";
    const intents = Play.laserIntents(s, { groups: state.groups });
    const free = intents.filter(i => i.enabled !== false).length;
    $("laserEnabled").indeterminate = free > 0 && free < intents.length;
    $("laserEnabled").checked = free > 0;
    $("laserFirePolicy").value = sy.laser.firePolicy || "standard";
    $("laserMaxEvidenceAge").value = sy.laser.maxEvidenceAge ?? "";
    $("laserTarget").value = laserTargetOption(sy.laser.targetId, s.id);
    const headingSystem = s.modules?.sensor ? sy.sensor : s.modules?.deceiver ? sy.deceiver : s.modules?.shield ? sy.shield : sy.sensor;
    $("systemHeading").value = normDegrees(headingSystem?.heading ?? sy.sensor.heading).toFixed(1);
    $("sensorMode").value = sy.sensor.mode; $("sensorWidth").value = degrees(sy.sensor.width).toFixed(1); $("activeSensor").checked = sy.sensor.active;
    $("shieldEnabled").checked = sy.shield.enabled; $("shieldWidth").value = degrees(sy.shield.width).toFixed(1);
    $("effect").value = sy.deceiver.effect; $("deceptionWidth").value = degrees(sy.deceiver.width).toFixed(1);
    $("deceiverAllocation").value = sy.deceiver.allocation ?? "manual";
    state.bandTask = { conceal: [...(sy.deceiver.concealBands ?? (window.SpectralLaw?.LAW.defaultConceal || ["deceiver"]))],
      project: [...(sy.deceiver.projectBands ?? [])], dirty: false };
    const targets = [...(s.layer === 0 ? state.view.bodies : []),
      ...state.view.own.filter(t => t.alive && t.layer === s.layer), ...moduleArcContacts(s)];
    for (const type of ["sensor", "shield", "deceiver"]) {
      const field = $(type + "PointTarget"), target = sy[type].targetId;
      field.innerHTML = '<option value="">Fixed heading</option>' +
        targets.map(t => `<option value="${esc(t.id)}">${esc(t.name || humanContactName(t.id))}</option>`).join("");
      if (target && !targets.some(t => t.id === target))
        field.insertAdjacentHTML("beforeend", `<option value="${esc(target)}">${esc(humanContactName(target))} (retained)</option>`);
      field.value = target || "";
    }
  }
  // ---- Rules v18 module signatures: deceiver band task, observer analysis, contact spectrum strip.
  const TASK_BANDS = ["drive", "sensor", "laser", "shield", "deceiver", "capture", "warhead"];
  const bandName = kind => UI.glyphs[kind]?.[0] || kind;
  function bandMode(kind) { return state.bandTask.conceal.includes(kind) ? "conceal" : state.bandTask.project.includes(kind) ? "project" : "off"; }
  function bandChipReasons(kind) {
    const total = state.bandTask.conceal.length + state.bandTask.project.length,
      max = state.view?.rules?.sensing?.maxTaskBands ?? window.SpectralLaw?.LAW.maxTaskBands ?? 3;
    return bandMode(kind) === "off" && total >= max ? [`At most ${max} bands per task; power splits across them. Clear a band first.`] : [];
  }
  function signatureDeceivers(selected = state.view?.own.filter(s => state.selected.has(s.id)) || []) {
    return state.view?.rules?.signatureLaw && window.SpectralLaw && state.view.phase === "planning" ? selected.filter(s => s.alive && s.modules.deceiver) : [];
  }
  function renderBandTask(selected) {
    const deceivers = sharedSystem(selected, "deceiver") ? signatureDeceivers(selected) : [], effect = $("effect").value;
    $("allocationControl").hidden = !deceivers.length || effect !== "conceal" || state.view.rules.version < 21;
    $("signatureBands").hidden = !deceivers.length || effect !== "conceal" ||
      (!$("allocationControl").hidden && $("deceiverAllocation").value !== "manual");
    $("observerAnalysis").hidden = !deceivers.length || !["conceal", "jam"].includes(effect);
    if (!$("signatureBands").hidden) {
      const chips = $("bandTaskChips");
      if (!chips.children.length) chips.innerHTML = TASK_BANDS.map(kind =>
        `<button type="button" class="band-task-chip" data-band-task="${kind}">${UI.icon(kind)}<b aria-hidden="true"></b></button>`).join("");
      const total = state.bandTask.conceal.length + state.bandTask.project.length;
      for (const chip of chips.children) {
        const kind = chip.dataset.bandTask, mode = bandMode(kind), only = mode !== "off" && total === 1;
        chip.dataset.mode = mode; chip.querySelector("b").textContent = mode === "conceal" ? "−" : mode === "project" ? "+" : "";
        chip.setAttribute("aria-label", `${bandName(kind)} band: ${mode === "off" ? "not tasked" : mode}`);
        const tip = `${bandName(kind)} band · ${mode === "off" ? "not tasked" : mode === "conceal" ? "conceal (−)" : "project (+)"}\n` +
          `Click: off → conceal → project${only ? " → conceal (one band must stay tasked)" : " → off"}` +
          (["capture", "warhead"].includes(kind) ? "\nProjection is capped at one module's cold level." : "");
        if (chip.dataset.unavailableReason) chip.dataset.availableTip = tip; else chip.dataset.tip = tip;
      }
      $("bandSplit").textContent = total > 1 ? `÷${total} · ${Math.round(100 / total)}% each` : "Full power";
      $("bandSplit").dataset.tip = "Deceiver power splits equally across tasked bands; each band's deception range shrinks accordingly.";
    }
    if (!$("observerAnalysis").hidden) renderObserverReadout(deceivers[0]);
  }
  $("bandTaskChips").addEventListener("click", e => {
    const chip = e.target.closest("[data-band-task]"); if (!chip) return;
    const kind = chip.dataset.bandTask, mode = bandMode(kind), task = state.bandTask;
    const total = task.conceal.length + task.project.length;
    const next = mode === "off" ? "conceal" : mode === "conceal" ? "project" : total === 1 ? "conceal" : "off";
    task.conceal = task.conceal.filter(k => k !== kind); task.project = task.project.filter(k => k !== kind);
    if (next !== "off") task[next].push(kind);
    task.dirty = true;
    missionContext(); syncSelectionAvailability(); queueDraft(false); draw();
  });
  $("observerArc").addEventListener("input", () => {
    state.analysis.arc = Number($("observerArc").value); $("observerArcValue").textContent = `${state.analysis.arc}°`;
    renderObserverReadout(signatureDeceivers()[0]); draw();
  });
  $("deceiverAllocation").addEventListener("change", () => {
    state.bandTask.dirty = true;
    missionContext(); syncSelectionAvailability(); queueDraft(false); draw();
  });
  $("observerAnalysis").addEventListener("toggle", () => { missionContext(); draw(); });
  // Planned own emission levels from the edit in progress: own state and public law only.
  function deceptionAnalysis(ship) {
    const law = window.SpectralLaw, effect = $("effect").value;
    const planned = UI.plannedBandAmplitudes(ship.inventory, {
      throttle: POWERED.has($("mission").value) ? Number($("power").value) / 100 : 0,
      activeSensor: $("activeSensor").checked && $("sensorMode").value !== "off",
      laserEnabled: $("laserEnabled").checked, shieldRaised: $("shieldEnabled").checked, deceiverTasked: effect !== "none" }, law);
    const target = $("deceiverPointTarget").value && [...state.view.own, ...state.view.contacts, ...state.view.bodies].find(x => x.id === $("deceiverPointTarget").value);
    const heading = target && Number.isFinite(target.x) ? Math.atan2(target.y - ship.y, target.x - ship.x) : radians($("systemHeading").value);
    const width = radians($("deceptionWidth").value);
    return { ...UI.deceptionRings({ ...planned, deceiverCount: planned.deceivers, deceiverWidth: width, effect,
      concealBands: state.bandTask.conceal, projectBands: state.bandTask.project, observerWidth: radians(state.analysis.arc),
      rulesVersion: state.view.rules.version, allocation: $("deceiverAllocation").value }, law),
    heading, width, planned };
  }
  // Radii are ≥ 1 km when any signal exists (r² ≤ 1 shows as ≤1); 0 only for a band with no emission.
  const km = r => r > 1 ? number(Math.round(r)) : r > 0 ? "≤1" : "0";
  function renderObserverReadout(ship) {
    const box = $("observerReadout");
    if (!ship) { box.innerHTML = ""; return; }
    const a = deceptionAnalysis(ship), rings = a.rings, row = (head, values, tip, cls = "") =>
      `<div class="obs-row ${cls}" tabindex="0" data-tip="${esc(tip)}"><span>${head}</span>${values.map(v => `<span>${v}</span>`).join("")}</div>`;
    const summary = $("observerAnalysis").querySelector("summary");
    const expected = a.expectedWide?.map(([band, value]) => `${bandName(band)} ${value.toFixed(3)}`).join(", ");
    summary.textContent = a.expectedWide ? "Expected return · wide reference" : "Hypothetical observer";
    summary.dataset.tip = expected ? `Estimated own in-cone band amplitudes at a wide reference receiver: ${expected}. Not a detection readout.` :
      "Planning analysis around this hull from your planned settings and the public signature law. Never part of orders, previews or what either side observes.";
    const by = (kind, band, jammed) => [1, 2, 3].map(n => km(rings.find(r => r.kind === kind && (band === undefined || r.band === band) && r.sensors === n && (jammed === undefined || r.jammed === jammed))?.radius));
    const assumption = `Planned levels: drives at ${$("power").value}% only when the mission burns; active sensors assumed to face the observer. Ranges in km for 1, 2 and 3 same-arc sensors; 0 means that band has no emission.`;
    let html = row("", ["×1 km", "×2 km", "×3 km"], assumption, "obs-head");
    if (a.effect === "conceal") {
      for (const band of new Set(rings.filter(r => r.kind === "fool").map(r => r.band))) {
        const clear = rings.find(r => r.kind === "fool" && r.band === band && r.sensors === 1)?.unconcealed;
        html += row(`${UI.icon(band)}<i>conceal</i>`, by("fool", band), `${bandName(band)} band concealed inside the deception arc. Inside each ring that many same-arc passive sensors still classify it present. Unconcealed: ${km(clear)} km (×1).`);
      }
      for (const band of new Set(rings.filter(r => r.kind === "project").map(r => r.band)))
        html += row(`${UI.icon(band)}<i>project</i>`, by("project", band), `${bandName(band)} band projected: inside each ring that many same-arc passive sensors classify it present.`);
      const reflection = rings.find(r => r.kind === "reflection");
      html += row(`${UI.icon("sensor")}<i>reflection</i>`, [km(reflection.radius), "", ""], "Active reflection: one active sensor of this arc (transmitting and receiving) detects the hull's round-trip echo inside this range regardless of concealment. Echoes fall as 1/R⁴, so wide arcs reach much less far; the active emitter itself is visible to passive sensors far beyond this ring. Concealment hides what it is inside this ring, not that it's there.", "obs-reflection");
    } else if (a.effect === "jam") {
      const band = rings.find(r => r.kind === "classify").band;
      html += row(`${UI.icon(band)}<i>jammed</i>`, by("classify", band, true), `Jammed: passive sensors inside the jam cone classify this hull's ${bandName(band).toLowerCase()} band (its strongest planned band) within these ranges. Jamming raises the noise floor for passive detection and band classification too, up to the receiver's jam ceiling, so close range always burns through.`, "obs-jammed");
      html += row(`${UI.icon(band)}<i>no jam</i>`, by("classify", band, false), "Same, without jamming (ghosted rings).", "obs-ghost");
      html += row(`${UI.icon("lock")}<i>jammed</i>`, by("lock", undefined, true), "Jammed single-return active lock: burn-through range inside the jam cone, where both the round-trip echo and bearing accuracy beat the jam noise. Fused tracks over time can still tighten.", "obs-jammed");
      html += row(`${UI.icon("lock")}<i>no jam</i>`, by("lock", undefined, false), "Single-return active lock range without jamming (ghosted rings).", "obs-ghost");
      html += row(`${UI.icon("deceiver")}<i>jammer</i>`, by("conspicuity", "deceiver"), "Jammer conspicuity: same-arc passive sensors classify the loud deceiver band within these ranges, inside or outside the jam cone (dotted violet ring, ×1). Jam noise never masks the jammer's own band; the hull is detected much farther away.", "obs-loud");
    }
    box.innerHTML = html;
  }
  function drawDeceptionRings(t) {
    if (!$("systemSettings").open || $("systemSettings").hidden || $("observerAnalysis").hidden || state.plot) return;
    for (const ship of signatureDeceivers().filter(local)) {
      const a = deceptionAnalysis(ship), q = t.point(ship), rot = state.viewRotation || 0;
      const start = -(a.heading + rot) - a.width / 2, end = -(a.heading + rot) + a.width / 2;
      const along = (r, turn = 0) => ({ x: q.x + Math.cos(-(a.heading + rot) + turn) * r, y: q.y + Math.sin(-(a.heading + rot) + turn) * r });
      ctx.save(); ctx.lineWidth = 1;
      const arc = (radius, color, dash, part = "in", alpha = 1) => {
        const r = radius * t.scale; if (!(r >= 3)) return false;
        ctx.globalAlpha = alpha; ctx.strokeStyle = color; ctx.setLineDash(dash); ctx.beginPath();
        if (part === "all" || a.width >= Math.PI * 2 - 1e-6 && part === "in") ctx.arc(q.x, q.y, r, 0, Math.PI * 2);
        else if (part === "in") ctx.arc(q.x, q.y, r, start, end);
        else if (a.width < Math.PI * 2 - 1e-6) ctx.arc(q.x, q.y, r, end, start + Math.PI * 2);
        else { ctx.globalAlpha = 1; ctx.setLineDash([]); return false; }
        ctx.stroke(); ctx.globalAlpha = 1; ctx.setLineDash([]); return true;
      };
      const showTags = $("observerAnalysis").open;
      const drawnTags = [];
      const tag = (radius, text, color, glyph, turn = 0) => {
        if (!showTags) return;
        const r = radius * t.scale; if (!(r >= 24)) return;
        const angle = turn + (Math.abs(turn) < 0.14 ? 0.34 : 0);
        const p = along(r + 2, angle); p.x += 4; p.y -= 4;
        if (drawnTags.some(d => Math.hypot(d.x - p.x, d.y - p.y) < 18)) return;
        if (arcClearance.some(c => Math.hypot(c.x - p.x, c.y - p.y) < c.clearance + 14)) return;
        drawnTags.push(p);
        ctx.fillStyle = color; if (glyph) { ctx.save(); ctx.translate(p.x, p.y - 9); ctx.scale(.45, .45); ctx.strokeStyle = color; ctx.lineWidth = 2.4; ctx.stroke(new Path2D(UI.glyphs[glyph][2])); ctx.restore(); }
        UI.mapText(ctx, text, p.x + (glyph ? 12 : 0), p.y, UI.canvasStyle.numberFont);
      };
      // Stagger tags by band/kind so coincident ranges stay legible.
      const series = [...new Set(a.rings.map(r => `${r.kind}:${r.band ?? ""}`))];
      const step = Math.min(.2, (a.width >= Math.PI * 2 - 1e-6 ? Math.PI : a.width) / (series.length + 1));
      const turnOf = ring => (series.indexOf(`${ring.kind}:${ring.band ?? ""}`) - (series.length - 1) / 2) * step;
      for (const ring of a.rings) {
        const turn = turnOf(ring);
        if (ring.kind === "fool") { if (arc(ring.radius, "#ce91c8", [], "in", .9)) tag(ring.radius, `${ring.sensors}`, "#ce91c8", ring.sensors === 1 ? ring.band : null, turn); }
        else if (ring.kind === "project") { if (arc(ring.radius, "#ce91c8", [6, 4], "in", .8)) tag(ring.radius, `+${ring.sensors}`, "#ce91c8", ring.sensors === 1 ? ring.band : null, turn); }
        else if (ring.kind === "reflection") { if (arc(ring.radius, "#64dae8", [2, 6], "all", .75)) tag(ring.radius, "↺", "#64dae8", "sensor"); }
        else if (ring.kind === "classify") {
          if (ring.jammed) { if (arc(ring.radius, "#a5ece2", [], "in", .85)) tag(ring.radius, `${ring.sensors}`, "#a5ece2", ring.sensors === 1 ? ring.band : null, turn); }
          else arc(ring.radius, "#a5ece2", [2, 8], "all", .22);
        } else if (ring.kind === "lock") {
          if (ring.jammed) { if (arc(ring.radius, "#ffbd69", [], "in", .85)) tag(ring.radius, `${ring.sensors}`, "#ffbd69", ring.sensors === 1 ? "lock" : null, turn); }
          else arc(ring.radius, "#ffbd69", [2, 8], "all", .22);
        } else if (ring.kind === "conspicuity") {
          if (ring.sensors === 1 && arc(ring.radius, "#ce91c8", [1, 4], "all", .9)) tag(ring.radius, "!", "#ce91c8", "deceiver", Math.PI);
        }
      }
      // The deception arc itself, so clipped rings read against their cone.
      if (a.width < Math.PI * 2 - 1e-6) {
        const far = Math.max(...a.rings.map(r => r.radius * t.scale).filter(Number.isFinite), 40);
        ctx.strokeStyle = "#ae8aee55"; ctx.setLineDash([2, 4]); ctx.beginPath();
        ctx.moveTo(q.x, q.y); ctx.lineTo(q.x + Math.cos(start) * far, q.y + Math.sin(start) * far);
        ctx.moveTo(q.x, q.y); ctx.lineTo(q.x + Math.cos(end) * far, q.y + Math.sin(end) * far); ctx.stroke();
      }
      ctx.restore();
    }
  }
  function placeContactBands() {
    const el = $("contactBands"), o = state.view;
    const id = state.hoverContact || state.picked;
    const c = o?.rules?.signatureLaw && o.phase !== "deployment" && state.mapEpoch === null ? o.contacts.find(c => c.id === id && c.bands && local(c)) : null;
    const marker = c && state.markers.find(m => m.kind === "contact" && m.id === c.id);
    const html = marker && display.overlays.spectra ? UI.bandStripHTML(UI.bandStrip(c.bands, o.time)) : "";
    if (!html) { el.hidden = true; el.dataset.key = ""; return; }
    const key = `${c.id}|${html}`;
    if (el.dataset.key !== key) {
      const focused = document.activeElement?.closest?.("#contactBands") ? [...el.querySelectorAll("[tabindex]")].indexOf(document.activeElement) : -1;
      el.innerHTML = html; el.dataset.key = key; el.setAttribute("aria-label", `${c.id} delivered spectrum`);
      if (focused >= 0) el.querySelectorAll("[tabindex]")[Math.min(focused, el.children.length - 1)]?.focus({ preventScroll: true });
    }
    el.hidden = false;
    const map = canvas.getBoundingClientRect(), label = state.labelBounds.find(l =>
      l.contactId === marker.id || l.priority === 3 && Math.hypot(l.anchorX - marker.x, l.anchorY - marker.y) < 1);
    const r = el.getBoundingClientRect();
    const candidates = label ? [
      { x: label.x, y: label.y + label.h + 5 },
      { x: label.x, y: label.y - r.height - 5 },
      { x: marker.x + 16, y: marker.y - r.height / 2 },
      { x: marker.x - r.width - 16, y: marker.y - r.height / 2 },
    ] : [
      { x: marker.x + 14, y: marker.y + 12 },
      { x: marker.x + 14, y: marker.y - r.height - 12 },
      { x: marker.x - r.width - 14, y: marker.y + 12 },
      { x: marker.x - r.width - 14, y: marker.y - r.height - 12 },
    ];
    const others = state.labelBounds.filter(l => l !== label);
    const overlapArea = (box, other) => {
      const ix = Math.max(0, Math.min(box.x + box.w, other.x + other.w) - Math.max(box.x, other.x));
      const iy = Math.max(0, Math.min(box.y + box.h, other.y + other.h) - Math.max(box.y, other.y));
      return ix * iy;
    };
    let best = candidates[0], bestScore = Infinity;
    for (const c of candidates) {
      const lx = Math.max(8, Math.min(innerWidth - r.width - 8, map.left + c.x));
      const ly = Math.max(8, Math.min(innerHeight - r.height - 8, map.top + c.y));
      const localBox = { x: lx - map.left, y: ly - map.top, w: r.width, h: r.height };
      const score = others.reduce((sum, o) => sum + overlapArea(localBox, o), 0);
      if (score < bestScore) { bestScore = score; best = { x: lx, y: ly }; }
      if (score === 0) break;
    }
    el.style.left = `${best.x}px`;
    el.style.top = `${best.y}px`;
  }
  $("contactBands").addEventListener("pointerleave", e => {
    if (e.relatedTarget === canvas || !state.hoverContact) return;
    state.hoverContact = null; draw();
  });
  function missionContext() {
    const avoidance = $("collisionAvoidance"), view = state.view;
    const ship = state.selected.size === 1 ? view?.own.find(s => state.selected.has(s.id)) : null;
    avoidance.hidden = !ship || view.rules?.version !== 21;
    if (!avoidance.hidden) {
      const current = state.groups.find(g => g.shipIds.includes(ship.id))?.systems?.surfaceAvoidance ??
        ship.systems?.surfaceAvoidance ?? true;
      avoidance.textContent = `Collision avoidance · ${current ? "on" : "off"}`;
      avoidance.setAttribute("aria-pressed", String(current));
      avoidance.dataset.tip = `${current ? "On" : "Off"} · Public-surface reflexes only. Turning off can cost the hull. Seal to commit.`;
      UI.controlAvailability(avoidance, selectionAvailability([ship]));
      avoidance.onclick = () => {
        if (selectionAvailability([ship]).length) return;
        const old = state.groups.find(g => g.shipIds.includes(ship.id));
        state.groups = state.groups.map(g => ({ ...g, shipIds: g.shipIds.filter(id => id !== ship.id) })).filter(g => g.shipIds.length);
        state.groups.push({ ...old, shipIds: [ship.id], systems: { ...old?.systems, surfaceAvoidance: !current } });
        refreshFlightDraft();
      };
    }
    const mode = $("mission").value, o = state.view; if (!o) return;
    $("orderHeading").title = "Order, continue or deliberately hold every commandable hull; acknowledgements preserve standing clocks.";
    const selected = state.view.own.filter(s => state.selected.has(s.id)), rendezvousBurnBlock = groupRendezvousBurnBlock(selected);
    const deep = state.plot ? plannedLayer(state.plot.legs.length) !== 0 : state.layer !== 0 || selected.some(s => (s.layer ?? 0) !== 0);
    $("missionToolbar").querySelectorAll("button").forEach(b => {
      b.hidden = false;
      const reasons = selectionAvailability(selected), mode = b.dataset.mission;
      if (deep && ["rendezvous", "capture"].includes(mode)) reasons.push("Body missions require layer 0.");
      if (mode === "capture" && selected.some(s => !s.modules.capture))
        reasons.push("Every selected ship needs operational capture hardware.");
      if (["burn", "escape", "crash-translate"].includes(mode) && selected.some(s => !s.modules.drive))
        reasons.push("Every selected ship needs an operational drive.");
      if (mode === "burn" && rendezvousBurnBlock) reasons.push(rendezvousBurnBlock);
      if (["translate", "crash-translate"].includes(mode) && selected.some(s => s.carryingRelic))
        reasons.push("Relic carriers cannot translate.");
      if (["rendezvous", "intercept", "strike", "waypoint", "translate"].includes(mode) && selected.some(s => !s.modules.drive))
        reasons.push("Every selected ship needs an operational drive.");
      if (mode === "strike" && selected.some(s => !s.modules.warhead))
        reasons.push("Strike needs a live warhead on every selected ship; unarmed collision damage is not modeled.");
      if (mode === "strike" && !rangedContacts().length) reasons.push("No delivered ranged contact to strike.");
      if (mode === "formation") reasons.push(...[
        selected.length < 2 && "Select at least two own hulls.", ...meetupEligibility({ layer: state.layer }).excluded,
      ].filter(Boolean));
      if (mode === "capture" && selected.some(s => s.cargoCount >= s.cargoCapacity))
        reasons.push("Every selected ship needs an empty live capture slot.");
      b.dataset.tip = `${UI.glyphs[mode][0]}${mode === "burn" || mode === "sequence" ? ` · Map ${display.keys.burn.toUpperCase()}: add/select burn` : ""}` +
        (mode === "burn" ? ` · ${clearBurnKey()}: clear burn` : "");
      UI.controlAvailability(b, reasons);
      if (reasons.length) b.dataset.tip = `${b.dataset.availableTip}\n${reasons.join("\n")}`;
    });
    const oldGateway = $("gateway").value;
    const primaryShip = selected[0] || null;
    const gateLayer = plannedLayer();
    const validGates = [...localGateways(gateLayer)].sort((a, b) => {
      const aIn = a.toLayer < gateLayer ? 0 : 1, bIn = b.toLayer < gateLayer ? 0 : 1;
      if (aIn !== bIn) return aIn - bIn;
      if (!primaryShip) return 0;
      return Math.hypot(a.x - primaryShip.x, a.y - primaryShip.y) - Math.hypot(b.x - primaryShip.x, b.y - primaryShip.y);
    });
    const gateOptionText = g => {
      const name = gatewayName(g);
      if (!primaryShip || (primaryShip.layer ?? 0) !== gateLayer) return name;
      const d = Math.hypot(g.x - primaryShip.x, g.y - primaryShip.y);
      const dist = d >= 1000 ? `${(d / 1000).toFixed(1)}k km` : `${Math.round(d)} km`;
      const spd = Math.max(80, Math.hypot(primaryShip.vx || 0, primaryShip.vy || 0));
      const mins = Math.max(1, Math.round(d / spd / 60));
      return `${name} · ${dist} (~${mins}m)`;
    };
    $("gateway").innerHTML = validGates.map(g => `<option value="${esc(g.id)}">${esc(gateOptionText(g))}</option>`).join("");
    if (oldGateway && validGates.some(g => g.id === oldGateway)) $("gateway").value = oldGateway;
    else if (validGates.length) $("gateway").value = validGates[0].id;
    $("gatewayField").hidden = mode !== "translate";
    $("crashTranslation").hidden = mode !== "crash-translate";
    $("crashTranslation").disabled = selected.some(s => s.carryingRelic || !s.modules.drive);
    const bodyId = $("destination").value, localSearch = o.relic.localSites?.[bodyId], securedSite = o.relic.securedSites?.[bodyId];
    const qualifiedBody = (!localSearch || localSearch.supersededAt) && (!securedSite || securedSite.supersededAt) &&
      (o.relic.anchored?.bodyEvidence?.[bodyId]?.status === "surveyed" ||
        publicSite(bodyId) ||
        o.relic.candidates?.some(c => c.bodyId === bodyId && c.status === "surveyed") ||
        selected.length && selected.every(s => s.captureTarget?.bodyId === bodyId && s.captureTarget.status === "committed"));
    $("trajectoryEditor").hidden = !state.plot || o.submitted;
    $("orderEditor").hidden = !!state.plot || o.submitted;
    $("selectionOrders").hidden = !selected.length || o.phase !== "planning";
    $("missionToolbar").hidden = $("selectionOrders").hidden;
    const selectionHidden = $("selectionOrders").hidden;
    const plotLocked = !!state.plot;
    const arcTypes = Object.keys(arcFields).filter(type => sharedSystem(selected, type));
    $("systemSettings").hidden = selectionHidden || !arcTypes.length;
    const systemTab = $("systemSettings").querySelector("summary");
    const glyph = arcTypes[0] || "sensor";
    if (systemTab.dataset.glyph !== glyph) {
      systemTab.querySelector("svg")?.remove();
      systemTab.insertAdjacentHTML("afterbegin", UI.icon(glyph));
      systemTab.dataset.glyph = glyph;
    }
    $("laserEngagement").hidden ||= selectionHidden;
    $("weaponsPosture").hidden ||= selectionHidden || plotLocked;
    $("damagePolicy").hidden = $("advancedTasking").hidden = selectionHidden;
    for (const id of ["laserEngagement", "systemSettings", "damagePolicy", "advancedTasking"]) {
      const el = $(id), sum = el?.querySelector("summary");
      if (!el || !sum) continue;
      if (plotLocked) el.open = false;
      sum.setAttribute("aria-disabled", String(plotLocked));
      if (plotLocked) sum.dataset.tip = "Finish or close the multi-burn sequence to edit ship systems.";
      else delete sum.dataset.tip;
    }
    for (const [type, ids] of Object.entries(arcFields))
      for (const id of ids) $(id).closest("label").hidden = !arcTypes.includes(type);
    const subTabs = $("systemSubTabs");
    if (subTabs) {
      if (!state.systemSubTab || (state.systemSubTab !== "all" && !arcTypes.includes(state.systemSubTab)))
        state.systemSubTab = arcTypes.length > 1 ? "all" : (arcTypes[0] || "all");
      subTabs.hidden = arcTypes.length <= 1;
      for (const btn of subTabs.querySelectorAll("[data-subtab]")) {
        const key = btn.dataset.subtab;
        btn.hidden = key !== "all" && !arcTypes.includes(key);
        btn.setAttribute("aria-selected", String(key === state.systemSubTab));
      }
      for (const pane of $("systemSettings").querySelectorAll("[data-subpane]")) {
        const key = pane.dataset.subpane;
        pane.hidden = !arcTypes.includes(key) || (state.systemSubTab !== "all" && state.systemSubTab !== key);
      }
    }
    const deck = $("systemSettings").parentElement;
    const visibleTabs = [...deck.children].filter(el => !el.hidden);
    deck.style.setProperty("--task-columns", Math.max(1, visibleTabs.length));
    renderBandTask(selected);
    $("cargoField").hidden = deep || mode !== "capture" || !(o.relic.mobile?.tracks?.length || $("cargo").value);
    $("destinationField").hidden = deep || !["capture", "rendezvous"].includes(mode) || mode === "capture" &&
      (!publicProfile(o) && o.relic.fix?.kind === "mobile" || !!$("cargo").value);
    $("captureApproach").hidden = !["capture", "rendezvous"].includes(mode) || mode === "capture" && !!$("cargo").value || !!state.plot;
    const approachOnly = selected.length > 1 || mode !== "capture";
    const approachTarget = o.bodies.find(b => b.id === $("destination").value);
    const approachEligible = approachTarget && verbEligibility(approachOnly ? "capture-ready" : "capture-approach",
      { ...approachTarget, kind: "body", layer: 0 });
    $("captureApproach").textContent = approachOnly ? "Capture-ready orbits" : "Approach + capture";
    $("captureApproach").dataset.tip = approachOnly ?
      "Stage capture-band orbits for the entire selection. Individual arrival clocks, no synchronization. Assign capture explicitly to an extractor once ready; one site cannot supply every hull." :
      "Stage capture-band orbit → capture → hold orbit, with separate goal timeouts. Review the preview before Seal. No obstacle-avoiding route search.";
    UI.controlAvailability($("captureApproach"), [
      !approachTarget && "Choose a public body.",
      !selected.length && "Select own hulls.",
      ...(approachEligible?.excluded || []),
    ].filter(Boolean));
    $("contactField").hidden = !["intercept", "strike"].includes(mode);
    $("interceptProfiles").hidden = !["intercept", "strike"].includes(mode);
    $("interceptProfiles").querySelector("summary").textContent = mode === "strike" ? "Strike horizon" : "Intercept constraints";
    $("interceptProfileButtons").hidden = mode === "strike";
    $("interceptRange").closest("label").hidden = mode === "strike";
    $("fuseRadiusField").hidden = mode !== "strike" || !state.view.rules?.fusePolicy;
    $("strikeArmField").hidden = mode !== "strike" || state.view.rules?.fusePolicy !== "strike-armed-v1";
    $("strikeArmRangeField").hidden = $("strikeArmField").hidden || $("strikeArm").value !== "terminal";
    $("opportunityField").hidden = mode === "strike" || $("interceptProfile").value !== "combat-flyby";
    $("interceptProfileButtons").querySelectorAll("button").forEach(b =>
      b.setAttribute("aria-pressed", String(b.dataset.profile === $("interceptProfile").value)));
    $("burnFields").hidden = !["burn", "escape", "evasive"].includes(mode);
    $("heading").closest("label").hidden = mode === "evasive";
    $("power").closest("label").hidden = mode !== "burn"; $("burnDuration").closest("label").hidden = !["burn", "evasive"].includes(mode);
    renderPower(selected);
    const targetLeg = state.plot?.legs[state.plot.index];
    $("pickTarget").hidden = !["capture", "rendezvous", "orbit", "intercept", "strike", "waypoint", "translate"].includes(state.plot ? targetLeg?.mode : mode);
    UI.instrumentButton($("pickTarget"), state.targeting ? "close" : "focus", state.targeting ? "Cancel targeting (Escape)" :
      state.plot ? `Choose leg ${state.plot.index + 1} target on map` : "Choose on map");
    const picking = state.targeting && targetsBody();
    $("mapObject").setAttribute("aria-label", !picking ? "Select map object" : state.plot ?
      `Choose public body for leg ${state.plot.index + 1}; arrows or typing browse, Enter sets, Escape cancels` : "Choose destination body; arrows or typing browse, Enter sets, Escape cancels");
    $("mapObject").options[0].textContent = picking ? "Choose target body" : "Objects";
    $("orderHeading").textContent = `${o.submitted ? "Sealed" : state.groups.some(g => g.shipIds.some(id => state.selected.has(id))) ? "Draft" :
      selected.length && selected.every(ship => command().hold.includes(ship.id)) ? "Hold reserve" :
      selected.length && selected.every(ship => command().continue.includes(ship.id)) ? "Continue" : "Standing"} / ${UI.glyphs[mode]?.[0] || mode}`;
    $("missionToolbar").querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.mission === mode)));
    canvas.style.cursor = state.targeting || state.boxMode ? "crosshair" : "grab";
    let message = "", interceptWarning = "", interceptEvidence = "";
    if (mode === "translate") message = selected.some(s => s.carryingRelic) ?
      "Relic carrier: translation is forbidden by every means." : "Choose a public gateway in the planned layer. Crossing the armed aperture translates; selecting never commits.";
    if (mode === "crash-translate") message = selected.some(s => s.carryingRelic) ?
      "Relic carrier: emergency translation is forbidden." : "Explicit destructive jump. Confirm separately; half the live drives (rounded up) are lost. Can strand the vessel.";
    if (state.targeting) message = (state.plot?.legs[state.plot.index]?.mode || mode) === "translate" ? "Choose a public adjacent-layer gateway." :
      ["intercept", "strike"].includes(state.plot?.legs[state.plot.index]?.mode || mode) ? "Choose a delivered ranged contact." : mode === "waypoint" ? "Choose a position." : "Choose a public body.";
    else if (mode === "capture" && selected.some(s => !s.modules.capture)) message = "Every selected ship needs capture hardware.";
    else if (mode === "capture" && selected.some(s => s.carryingRelic && s.cargoCount >= s.cargoCapacity)) message = `All live capture slots occupied. Extract or assign an empty capture module; first to ${o.objectives?.target || 1} wins. Any cargo forbids translation.`;
    else if (mode === "capture" && $("cargo").value) {
      const track = (o.relic.mobile?.tracks || []).find(t => t.fix && t.id === $("cargo").value);
      message = !track ? `Selected cargo ${$("cargo").value} is not in your current delivered tracks. Choose a delivered track or Body site, or discard this draft; sealing validates against your current evidence.` :
        `Delivered cargo ${track.id}${track.fix.stale ? " (historical estimate)" : ""}: hold within ${o.rules.looseCaptureRange} km at relative speed ≤${o.rules.looseCaptureSpeed} km/s for ${o.rules.looseCaptureDwell} s continuous coupling. Target is your delivered estimate ±${number(track.fix.projectedPositionSigma)} km.`;
    }
    else if (mode === "capture" && !$("cargo").value && securedSite && !securedSite.supersededAt) message = "OWN PICKUP: your fleet already acquired this site's relic. The public starting marker is historical. Choose another qualified body or separately delivered cargo.";
    else if (mode === "capture" && !$("cargo").value && localSearch && !localSearch.supersededAt) message = `Own search result: ${(localSearch.result || localSearch.status || "site invalidated").replaceAll("-", " ")}. ${localSearch.action || "Choose another qualified site or obtain new independent evidence before replanning."}`;
    else if (mode === "capture" && !o.relic.fix && !qualifiedBody) message = "Survey needs sustained resolved, consistent evidence. Approach a candidate or stack/focus sensors.";
    else if (mode === "capture") message = `${publicSite(bodyId) && !$("cargo").value ? "PUBLIC START t0; no survey required, current occupancy unknown. " : ""}Low orbit: altitude ≤${o.rules.captureAltitude} km; velocity residual ≤${o.rules.captureSpeed} km/s against the body or either circular orbit. ${o.rules.excavationDwell} s shared persistent excavation + ${o.rules.captureDwell} s continuous coupling.`;
    else if (mode === "strike") message = state.view.rules?.fusePolicy && $("fuseRadius").value === "" ?
      `Strike: home on the latest delivered estimate; trigger at its estimated closest approach within ${number(state.view.rules.blastRadius)} km, not a confirmed hit. Live warhead and propulsion required.` :
      "Strike: home on the latest delivered estimate to fuse range, not a confirmed hit. Live warhead and propulsion required.";
    else if (mode === "intercept" && $("interceptProfile").value !== "rendezvous") message = $("interceptProfile").value === "least-time" ?
      "Earliest found range entrance within horizon; arrival velocity unrestricted. Delivered constant-velocity estimate, not globally optimal." :
      "Flyby: ≥3 scheduled cadence opportunities within laser range, not legal shots/hits. Standard retains its 12% floor; Eliminate requires explicit enemy commitment.";
    if (["intercept", "strike"].includes(mode)) {
      const plan = state.paths.find(p => state.selected.has(p.id))?.intercept, info = plan?.engagement;
      const check = info?.atEntry || info?.current;
      if (check && mode === "intercept") {
        const sigma = check.modules.find(m => Number.isFinite(m.predictedSigma))?.predictedSigma;
        interceptEvidence = `Laser ${info?.atEntry ? "conditional at entry" : "current"}: ${check.withheldReasons.join(", ") || "evidence eligible; safety/selection unchecked"}. ` +
          `Track age ${number(check.trackAge)} s${sigma === undefined ? "" : " / projected ±" + number(sigma) + " km"}.`;
        message += " " + interceptEvidence;
      }
      if (mode === "strike" && plan?.execution?.terminalReason) {
        const pass = plan.execution.fuse;
        interceptWarning = pass ? `Trigger at estimated closest approach: est. miss ${number(pass.estimatedMiss)} km` +
          `${Number.isFinite(pass.positionSigma) ? ` ±${number(pass.positionSigma)} km` : ""}, track age ${number(pass.targetAge)} s; outcome unconfirmed.` :
          plan.execution.complete ? "Estimated fuse range reached; no confirmed detonation." :
          `Strike stopped: ${plan.execution.terminalReason}. Inspect delivered evidence and propulsion before replanning.`;
      }
      if (plan?.status === "not-found") {
        const d = plan.diagnostics;
        interceptWarning = `No intercept found within ${number(plan.horizon)} s.`;
        if (d) interceptWarning += ` Current range ${number(d.currentRange)} km / relative speed ${number(d.relativeSpeed)} km/s; ` +
          `available acceleration ${Number(d.availableAcceleration).toPrecision(3)} km/s²; search ${number(plan.searchedSteps)} / ${number(plan.stepBudget)} steps` +
          `${plan.searchBudgetExhausted ? " (budget exhausted)" : ""}. No optimal best miss computed; adjust horizon/range or plot explicit burns.`;
        message += " " + interceptWarning;
      }
    }
    if (deep && ["rendezvous", "capture"].includes(mode))
      message = `Bodies exist only in layer 0. Plot explicit ${plannedLayer() === 2 ? "2→1→0" : "1→0"} junction ascents before a body mission; no deep body target exists.`;
    const warnings = selectedForecastWarnings(), warningText = warnings.map(w => humanForecastDetail(w, o)).filter(Boolean);
    if (warningText.length) message += " " + warningText.join(" ");
    const staleForecast = selected.some(s => s.interceptPlan?.forecastStale || s.interceptPlan?.hardwareLimited);
    if (staleForecast)
      message += " Target evidence or hardware changed: forecast is stale/limited. Preview a replacement to replan; standing clocks are preserved.";
    if (selected.some(s => s.interceptPlan))
      message += " Standing intercept times are retained from order acceptance, not re-solved predictions.";
    if (selected.length === 1 && selected[0].systems.sensor.groups)
      message += " Effective sensor task groups: " + (selected[0].effectiveSensors || []).map(g =>
        `${g.name || g.id}: ${g.moduleIds.length} modules, ${g.mode}, ${number(degrees(g.width))}°, ${g.active ? "active" : "passive"}`).join("; ") +
        ". Edit sensor.groups to change these assignments; hull defaults do not override explicit groups.";
    const active = $("missionToolbar").querySelector(`[data-mission="${mode}"]`);
    if (active && active.getAttribute("aria-disabled") !== "true") {
      if (mode === "burn" && !state.plot) active.dataset.tip += "\nCtrl/Cmd-click the projected coast to add the next burn.";
      active.dataset.tip += message ? `\n${message}` : "";
    }
    const notes = [], noteTips = [];
    if (rendezvousBurnBlock && !state.plot) notes.push("Shared burn unavailable · friendly rendezvous pending");
    if (mode === "burn" && state.previewing && selected.some(s => changedCourses().has(s.id))) notes.push("Updating course preview…");
    if (mode === "capture") notes.push($("cargo").value || securedSite && !securedSite.supersededAt || localSearch && !localSearch.supersededAt ||
      selected.some(s => !s.modules.capture || s.carryingRelic && s.cargoCount >= s.cargoCapacity) ?
      message : qualifiedBody || o.relic.fix ?
        `${publicSite(bodyId) ? "PUBLIC START t0 · no survey required; occupancy unknown. " : ""}Low orbit ≤${o.rules.captureAltitude} km · Relative speed ≤${o.rules.captureSpeed} km/s · Excavation ${o.rules.excavationDwell} s shared · Coupling ${o.rules.captureDwell} s` : "Survey incomplete");
    if (interceptWarning || interceptEvidence) notes.push(interceptWarning || interceptEvidence);
    for (const w of warnings) {
      const line = humanForecastWarning(w, selected, o);
      if (line && !notes.includes(line)) notes.push(line);
      const detail = humanForecastDetail(w, o);
      if (detail && !noteTips.includes(detail)) noteTips.push(detail);
    }
    if (staleForecast) notes.push("Forecast stale or hardware-limited. Preview a replacement; standing clocks are preserved.");
    $("missionNote").textContent = notes.join("\n");
    $("missionNote").dataset.tip = noteTips.join("\n");
    $("missionNote").hidden = !notes.length;
    $("missionNote").classList.toggle("warn", warnings.length > 0 || staleForecast || !!interceptWarning || !!rendezvousBurnBlock);
    syncSelectionAvailability();
  }
  function selectedForecastWarnings() {
    const draftIds = changedCourses();
    const warnings = [...currentDraftWarnings().filter(w => !w.shipId || draftIds.has(w.shipId)),
      ...(state.standingWarnings || []).filter(w => !w.shipId || !draftIds.has(w.shipId))];
    const global = new Set();
    return warnings.filter(w => {
      if (w.shipId) return state.selected.has(w.shipId);
      const key = `${w.code}:${w.message}`;
      if (global.has(key)) return false;
      global.add(key);
      return true;
    });
  }
  function executionFireControl(o, report) {
    const view = Play.commander(o);
    return Object.entries(report.ships || {}).map(([id, { fireControl }]) => {
      if (!fireControl) return "";
      const ship = view.own.find(s => s.id === id);
      // Canonicalize recorded targets without mixing current planning blockers into the execution log.
      const { targets, aliases } = ship ? Play.fireControl(view, { ...ship, fireControl }, true) : fireControl;
      const { text } = UI.fireControlReadout({ targets, aliases }, { limit: 64 });
      return text ? ` / ${id}: ${text}` : "";
    }).join("");
  }
  function laserTargetFeedback() {
    const ship = editableSelection()[0], target = Play.fleetContacts(Play.commander(state.view)).find(c => c.id === $("laserTarget").value);
    const status = ship ? Play.fireControl(Play.commander(state.view), ship, true) : null;
    const readout = status && UI.fireControlReadout(status);
    const routineIdle = !!(readout && status?.blocker && !status.targets?.length && !status.warnings?.length &&
      /0 bearing-only and 0 stale|No ranged targets/i.test(status.blocker.summary || "") && !$("laserEngagement").open);
    const displayText = routineIdle ? "Lasers ready · no ranged targets" : readout?.text;
    const shieldBlocked = !!status?.warnings?.some(w => w.code === "OWN_SHIELD_FIRE_OBSTRUCTION") &&
      !state.view.submitted && !state.busy && state.view.phase === "planning" && !!ship?.modules?.shield;
    const shownText = shieldBlocked ? displayText?.replace(/\s*[—–-]\s*sync shield to laser$/i, "") : displayText;
    $("fireControlStatus").hidden = !displayText || state.view.phase !== "planning";
    $("fireControlStatus").innerHTML = shownText ? UI.icon("laser") + " " + esc(shownText) +
      (shieldBlocked ? ` <button id="syncShieldLaser" class="shield-sync-action" type="button" data-tip="Stage shield sync-open with laser on selected hulls so pulses clear own shields. Seal to commit.">Sync shield to laser</button>` : "") : "";
    const syncBtn = $("syncShieldLaser");
    if (syncBtn) syncBtn.onclick = () => {
      const ships = editableSelection().filter(s => s.modules?.shield);
      if (!ships.length) return;
      for (const s of ships) {
        const draft = state.groups.find(g => g.shipIds.includes(s.id));
        const nextSys = { ...(draft?.systems || {}), shield: Commands.mergeMission(draft?.systems?.shield || {}, { strategy: "sync-open", syncSystem: "laser" }) };
        const next = { ...draft, shipIds: [s.id], systems: nextSys };
        const remaining = draft?.shipIds.filter(sid => sid !== s.id);
        state.groups = draft ? state.groups.flatMap(g => g !== draft ? [g] :
          remaining.length ? [{ ...g, shipIds: remaining }, next] : [next]) : [...state.groups, next];
      }
      loadSystemSelection(ships[0], state.groups.find(g => g.shipIds.includes(ships[0].id)));
      state.previewVersion++; state.previewing = true;
      clearError(); clearTimeout(previewTimer); saveCachedDraft();
      previewTimer = setTimeout(previewDraft, 160);
      render(); draw();
    };
    $("fireControlStatus").classList.toggle("warn", !!readout?.warning && !routineIdle);
    $("fireControlStatus").classList.toggle("compact-idle", routineIdle);
    $("fireControlStatus").dataset.tip = readout?.tip || readout?.text || "";
    $("fireControlStatus").setAttribute("aria-label", displayText || "Fire control");
    const evidence = target?.fireControl.find(s => s.shipId === ship?.id);
    $("laserTargetEvidence").textContent = !target ? "No target" :
      !evidence || evidence.source === "none" ? "None yet · standing intent" :
      `${evidence.source} · age ${number(evidence.evidenceAge)} s · ${evidence.eligible ? "conditional solution" :
        "waiting: " + (evidence.reasons || []).join(", ")}`;
    $("laserTargetEvidence").title = "Fires only after this ship receives a usable enemy ranged estimate. Relay arrival does not refresh its observation; age, covariance, range, pointing and safety still gate fire.";
    const pickBtn = $("pickLaserTarget");
    if (pickBtn) {
      const hasTargets = $("laserTarget")?.options?.length > 1;
      pickBtn.hidden = !!target || !ship?.modules.laser || state.view.submitted || state.view.phase !== "planning" || !hasTargets;
      pickBtn.textContent = "Choose contact";
      pickBtn.dataset.tip = "Open delivered fleet contacts to designate a laser target (or right-click any contact on the map).";
    }
    $("stageLaser").disabled = state.busy || state.view.submitted || state.view.phase !== "planning" ||
      !ship?.modules.laser || !target;
    syncSelectionAvailability();
  }
  async function standingPreview() {
    const id = state.player.matchId, turn = state.view.turn, duration = Number($("duration").value), version = ++state.standingVersion;
    state.standingPreviewing = true;
    try {
      const selected = state.view.own.find(s => state.selected.has(s.id));
      const plottingStanding = state.plot && !changedCourses().has(state.plot.shipId);
      const horizon = state.formation?.standing ? state.formation.horizon : plottingStanding ? Number($("forecastHorizon").value) :
        ["least-time", "combat-flyby"].includes(selected?.flight.profile) ? selected.flight.horizon ?? 21600 : duration;
      const command = state.view.submitted && state.view.ownPending || { duration, groups: [] };
      const result = await request("preview", { turn, command, horizon });
      if (version === state.standingVersion && id === state.player.matchId && turn === state.view.turn && duration === Number($("duration").value)) {
        state.standingPreviewing = false;
        state.standingPaths = result.paths; state.standingWarnings = result.warnings || [];
        state.standingCoordination = result.coordination || []; state.standingFormations = result.formations || [];
        renderCommit(); renderForecastSummary(); renderPlot(); missionContext(); draw();
        if (state.plot?.fitPending && !changedCourses().has(state.plot.shipId)) finishPlotFit();
      }
    } catch (error) {
      if (version === state.standingVersion && id === state.player.matchId && turn === state.view.turn) {
        state.standingPreviewing = false;
        if (state.plot?.fitPending && !changedCourses().has(state.plot.shipId)) finishPlotFit();
        showError(error);
      }
    }
  }
  function queueDraft(flightChanged = true) {
    if (isViewingPast()) return;
    timeNow();
    if (state.busy || state.view?.submitted || state.view?.phase !== "planning") return;
    clearTimeout(previewTimer); state.previewVersion++;
    try {
      const group = makeGroup(flightChanged), ids = new Set(group.shipIds), previous = state.groups;
      if (flightChanged && group.flight.mode !== "formation" && state.formation?.shipIds.some(id => ids.has(id)))
        state.formation = null;
      state.groups = state.groups.map(g => ({ ...g, shipIds: g.shipIds.filter(id => !ids.has(id)) })).filter(g => g.shipIds.length);
      for (const id of ids) {
        const old = previous.find(g => g.shipIds.includes(id));
        state.groups.push({ ...group, shipIds: [id], ...(!flightChanged && old?.flight ? { flight: old.flight } : {}) });
        state.invalidDrafts.delete(id);
      }
      state.draftError = state.invalidDrafts.size ? "Another ship still has an invalid draft; correct it or discard drafts." : null;
      state.previewing = true; clearError();
      previewTimer = setTimeout(previewDraft, 220);
    } catch (error) { for (const id of state.selected) state.invalidDrafts.add(id); state.previewing = false; state.draftError = error.message; showError(error); }
    saveCachedDraft();
    render();
  }
  function renderForecastSummary() {
    const draft = state.previewResult, standing = state.standingPaths;
    const current = draft ? forecastSummary(state.previewing ? "Previous preview (recomputing)" :
      state.draftError ? "Previous preview (invalid draft)" : "Draft", draft) :
      standing.length ? forecastSummary("Standing", { paths: standing, start: standing[0].points[0].time,
        end: standing[0].points.at(-1).time }) : "";
    $("routeComparison").textContent = [state.comparison && forecastSummary("Kept", state.comparison.forecast),
      current].filter(Boolean).join(" / ");
  }
  function forecastSummary(label, result) {
    const paths = result.paths.filter(p => state.selected.has(p.id));
    if (!paths.length) return "";
    return `${label} (${number(result.end - result.start)} s): ` + paths.map(p => {
      const surface = p.surfaceAssessment, hazard = surface?.hazard;
      const clearance = surface?.status === "impact" ? "Surface impact" +
        ` · +${number((hazard?.time ?? surface.through) - result.start)} s` :
        surface?.status === "clear-through-preview" ? `Clear through +${number(surface.through - result.start)} s` :
        "Clearance not assessed";
      return `${p.id}: ${clearance}; ` +
        `${p.failure ? p.failure.code : p.horizonLimited ? "horizon-limited; later goals unchecked" : p.status}; coast ${p.propulsion?.finalCoast == null ? "unavailable" : number(p.propulsion.finalCoast) + " s"}; ` +
        `propulsive Δv ${number(p.propulsion?.deltaV || 0)} km/s` +
        (p.captureApproach ? `; capture-ready ${p.captureApproach.captureReady ?
          `+${number(p.captureApproach.captureReady.etaSeconds)} s · altitude ${number(p.captureApproach.captureReady.altitude)} / ≤${number(p.captureApproach.captureReady.altitudeLimit)} km · velocity residual ${number(p.captureApproach.captureReady.captureSpeedResidual)} / ≤${number(p.captureApproach.captureReady.speedLimit)} km/s` :
          `not reached by +${number(p.captureApproach.assessedThrough - result.start)} s`}; fuel not modeled` : "") +
        (p.milestones?.pickupAt != null ? `; pickup +${number(p.milestones.pickupAt - result.start)} s` : "") +
        (p.captureApproach || p.milestones?.pickups?.some(row => row.assumes === "relic-present") ? "; assumes relic present" : "");
    }).join("; ");
  }
  async function previewDraft() {
    clearTimeout(previewTimer);
    saveCachedDraft();
    const version = state.previewVersion;
    state.orbitRecovery = null;
    try {
      const intercepts = state.groups.filter(g => g.flight?.mode === "strike" || ["least-time", "combat-flyby"].includes(g.flight?.profile));
      const burns = state.groups.filter(g => g.flight?.mode === "burn");
      const sequence = state.plot || state.groups.some(g => g.flight?.mode === "sequence");
      const horizon = state.formation && !state.formation.standing ? state.formation.horizon :
        state.meetup && !state.meetup.standing ? state.meetup.horizon : sequence || burns.length || intercepts.length ?
        Math.min(state.view.rules.maxFlightHorizon ?? 86400, Math.max(Number($("duration").value),
          sequence ? Number($("forecastHorizon").value) : 0,
          ...burns.map(g => g.flight.duration + coastPreviewSpan), ...intercepts.map(g => g.flight.horizon ?? 21600))) : undefined;
      const result = await request("preview", { turn: state.view.turn, command: command(), ...(horizon === undefined ? {} : { horizon }) });
      if (version !== state.previewVersion) return;
      state.previewResult = result;
      state.paths = result.paths; state.previewWarnings = result.warnings || []; state.coordination = result.coordination || [];
      state.draftError = state.invalidDrafts.size ? "Correct invalid drafts or discard changes." : null;
      const failures = result.paths.filter(p => p.failure && p.failure.blocking !== false &&
        !(p.failure.code === "PREDICTED_SURFACE_IMPACT" && p.surfaceAssessment?.status === "clear-through-preview" &&
          p.failure.time > p.surfaceAssessment.windowEnd) &&
        state.groups.some(g => g.shipIds.includes(p.id) && g.flight));
      if (failures.length) {
        const error = { issues: failures.map(p => {
          const flight = state.groups.find(g => g.shipIds.includes(p.id))?.flight;
          const orbit = flight?.mode === "sequence" && flight.legs[p.failure.legIndex]?.mode === "orbit";
          return { ...p.failure, shipId: p.id, ...(orbit && p.failure.code === "PREDICTED_SURFACE_IMPACT" ? {
            recovery: "Orbit guidance does not plan around intervening bodies. Choose another gateway or plot a clear approach." } : {}) };
        }) };
        state.draftError = "A draft route has a predicted failure. Revise it before sealing.";
        if (state.meetup && failures.every(p => state.meetup.shipIds.includes(p.id))) {
          showError({ message: "Meet forecast: " + failures.map(p => {
            const f = p.failure, name = state.view.own.find(s => s.id === p.id)?.name;
            return `${name}: ${f.code}${Number.isFinite(f.positionError) ? ` / Forecast residual ${number(f.positionError)} km, ${number(f.velocityError)} km/s` : ""}`;
          }).join(" · ") + ". Replan the point or adjust Meet conditions / timeout. Forecast failure is not proof every route is impossible." });
        } else {
          showError(error);
          const recovery = await findOrbitRecovery(failures, horizon, version);
          if (version !== state.previewVersion) return;
          state.orbitRecovery = recovery;
        }
      }
    } catch (error) {
      if (version === state.previewVersion) {
        state.paths = []; state.previewWarnings = []; state.coordination = []; state.previewResult = null;
        state.draftError = error.message;
        if (state.formation && !state.formation.standing && error.issues?.some(i => state.formation.shipIds.includes(i.shipId))) {
          state.formation.issues = error.issues;
          const issues = error.issues.filter(i => state.formation.shipIds.includes(i.shipId));
          const names = [...new Set(issues.map(i => state.view.own.find(s => s.id === i.shipId)?.name || i.shipId))];
          const codes = [...new Set(error.issues.map(i => i.code))];
          showError({ message: codes.every(code => code === "FORMATION_TIMING") ?
            `Formation timing failed: ${names.join(", ")}. Increase arrival/timeout or shorten the route/slots; the bounded forecast is not exhaustive.` :
            `Formation unavailable: ${codes.join(", ")}. ${error.issues[0].recovery || "Correct the marked formation before sealing."}` });
        } else showError(error);
      }
    }
    finally {
      if (version === state.previewVersion) {
        state.previewing = false; render();
        if (state.burnFit) {
          const fit = state.burnFit; state.burnFit = null;
          if (!state.plot && state.selected.has(fit.id) && fit.layer === state.layer) {
            const path = selectedPath(), flight = state.groups.find(g => g.shipIds.includes(fit.id))?.flight;
            if (path?.id === fit.id && flight?.mode === "burn")
              fitBurnCourse(path, state.view.time, state.view.time + flight.duration);
          }
        }
        if (state.plot?.fitPending && changedCourses().has(state.plot.shipId)) finishPlotFit();
      }
    }
  }
  async function findOrbitRecovery(failures, horizon, version) {
    const source = structuredClone(command()), turn = state.view.turn;
    const group = source.groups.find(g => failures.some(p => g.shipIds.includes(p.id) &&
      p.failure.code === "PREDICTED_SURFACE_IMPACT" && g.flight?.legs?.[p.failure.legIndex]?.mode === "orbit"));
    if (!group) return null;
    const orbitIndex = failures.find(p => group.shipIds.includes(p.id) && p.failure.code === "PREDICTED_SURFACE_IMPACT" &&
      group.flight.legs[p.failure.legIndex]?.mode === "orbit").failure.legIndex;
    const index = group.flight.legs.findLastIndex((l, i) => i < orbitIndex && l.mode === "translate" && l.toLayer === 0);
    if (index < 0) return null;
    const leg = group.flight.legs[index], old = state.view.gateways.find(g => g.id === leg.nodeId && g.layer === 1);
    if (!old) return null;
    const previous = group.flight.legs[index - 1], origin = state.view.gateways.find(g => g.id === previous?.nodeId && g.layer === 1) || old;
    const candidates = state.view.gateways.filter(g => g.layer === 1 && g.toLayer === 0 && Math.hypot(g.x, g.y) > Math.hypot(old.x, old.y) * 1.05)
      .sort((a, b) => Math.hypot(a.x - origin.x, a.y - origin.y) - Math.hypot(b.x - origin.x, b.y - origin.y)).slice(0, 3);
    const forecastHorizon = horizon ?? 21600;
    for (const node of candidates) {
      if (version !== state.previewVersion || turn !== state.view.turn || state.view.submitted) return null;
      const candidate = structuredClone(source), replacement = candidate.groups.find(g => g.shipIds.includes(group.shipIds[0]));
      replacement.flight.legs[index].nodeId = node.id;
      let result;
      try { result = await request("preview", { turn, command: candidate, horizon: forecastHorizon }); }
      catch { continue; }
      if (version !== state.previewVersion || turn !== state.view.turn || state.view.submitted) return null;
      const changed = result.paths.filter(p => candidate.groups.some(g => g.shipIds.includes(p.id) && g.flight));
      const arrivals = changed.filter(p => group.shipIds.includes(p.id)).map(p => p.transitions?.find(t => t.index === orbitIndex)?.time);
      if (changed.some(p => p.failure) || arrivals.length !== group.shipIds.length || arrivals.some(t => !Number.isFinite(t))) continue;
      return { source: JSON.stringify(source), command: candidate, turn, version, index, oldNode: leg.nodeId, nodeId: node.id,
        shipIds: group.shipIds, flight: replacement.flight, horizon: forecastHorizon, arrival: Math.max(...arrivals),
        bodyName: state.view.bodies.find(b => b.id === group.flight.legs[orbitIndex].bodyId)?.name || "orbit" };
    }
    return null;
  }
  $("incidentChips")?.addEventListener("click", e => {
    const focus = e.target.closest("[data-focus-ship]");
    if (focus) { focusObject(focus.dataset.focusShip); return; }
    const drift = e.target.closest("[data-drift-rendezvous]");
    if (drift) {
      if (isViewingPast()) timeNow();
      const shipId = drift.dataset.driftRendezvous, refId = drift.dataset.driftRef;
      focusObject(shipId);
      const ship = state.view?.own?.find(h => h.id === shipId && h.alive);
      if (ship && state.view?.phase === "planning" && !state.view.submitted) {
        if (state.view.bodies.some(b => b.id === refId)) $("destination").value = refId;
        $("mission").value = "rendezvous";
        queueDraft();
      }
      return;
    }
    if (e.target.closest("[data-replay-turn]")) replayLastTurn();
  });
  $("selectedHardware")?.addEventListener("click", e => {
    if (!e.target.closest("[data-open-topology]")) return;
    $("moduleTopology").open = !$("moduleTopology").open;
    renderRegroup();
  });
  $("orbitRecovery").onclick = () => {
    const r = state.orbitRecovery;
    if (!r || r.version !== state.previewVersion || r.turn !== state.view.turn || state.view.submitted || state.previewing ||
      state.busy || state.invalidDrafts.size || r.source !== JSON.stringify(command())) return;
    targetSnapshot(r.shipIds);
    state.groups = structuredClone(r.command.groups);
    for (const id of r.shipIds) state.invalidDrafts.delete(id);
    if (state.plot?.shipIds?.some(id => r.shipIds.includes(id))) state.plot.legs = structuredClone(r.flight.legs);
    state.exitMarkers = state.exitMarkers.map(m => m.id === r.oldNode ? { ...m, shipIds: m.shipIds.filter(id => !r.shipIds.includes(id)) } : m).filter(m => m.shipIds.length);
    const exit = state.view.gateways.find(g => g.id === r.nodeId && g.layer === 0);
    state.exitMarkers.push({ ...exit, fromLayer: 1, shipIds: r.shipIds });
    state.orbitRecovery = null; state.previewVersion++; state.previewing = true; state.draftError = null;
    clearError(); render(); previewDraft();
  };
  function makeGroup(flightChanged) {
    const mode = $("mission").value, flight = { mode };
    const selected = editableSelection(), byId = new Map(selected.map(ship => [ship.id, ship]));
    const ids = [...state.selected].filter(id => byId.has(id) &&
      (mode === "sequence" && state.plot?.shipIds ? state.plot.shipIds.includes(id) : true));
    if (!ids.length) throw new Error("Select at least one editable ship.");
    const allHave = type => ids.every(id => byId.get(id).modules[type]);
    if (mode === "formation" && flightChanged) Object.assign(flight, state.formation.flight);
    if (mode === "sequence" && flightChanged) {
      if (!state.plot?.legs.length) throw new Error("Add a manoeuvre to the flight sequence.");
      flight.legs = structuredClone(state.plot.legs);
    }
    if (["burn", "escape"].includes(mode)) flight.heading = radians($("heading").value);
    if (mode === "burn") {
      const field = $("burnDuration");
      if (!field.validity.valid || !Number.isFinite(field.valueAsNumber)) throw new Error("Enter a burn duration in seconds.");
      flight.power = Number($("power").value) / 100; flight.duration = field.valueAsNumber;
    }
    if (mode === "evasive") flight.duration = Number($("burnDuration").value);
    if ($("emergencyPower").checked && POWERED.has(mode)) flight.emergencyPower = true;
    if (mode === "capture" && $("cargo").value) flight.cargoId = $("cargo").value;
    else if (mode === "rendezvous" || mode === "capture" && (publicProfile() || state.view.relic.fix?.kind !== "mobile")) flight.bodyId = $("destination").value;
    if (["intercept", "strike"].includes(mode)) {
      if (state.view.contacts.some(c => c.id === $("contact").value && c.kind === "cargo")) flight.cargoId = $("contact").value;
      else flight.contactId = $("contact").value;
      if (mode === "strike") {
        flight.horizon = Number($("interceptHorizon").value);
        if (state.view.rules?.fusePolicy && $("fuseRadius").value !== "") flight.fuseRadius = Number($("fuseRadius").value);
        if (state.view.rules?.fusePolicy === "strike-armed-v1") {
          flight.arm = $("strikeArm").value;
          if (flight.arm === "terminal") flight.armRange = Number($("strikeArmRange").value);
        }
      }
      else if ($("interceptProfile").value !== "rendezvous") {
        flight.profile = $("interceptProfile").value; flight.horizon = Number($("interceptHorizon").value);
        flight.range = Number($("interceptRange").value);
        if (flight.profile === "combat-flyby") flight.opportunities = Number($("interceptOpportunities").value);
      }
    }
    if (mode === "translate") {
      const node = localGateways(plannedLayer()).find(g => g.id === $("gateway").value);
      if (!node) throw new Error("Choose a gateway in the planned source layer.");
      flight.nodeId = node.id; flight.toLayer = node.toLayer;
    }
    if (mode === "crash-translate") {
      if (state.baseFlight?.mode !== mode || state.baseFlight.toLayer === undefined) throw new Error("Confirm emergency drive destruction before drafting this jump.");
      flight.toLayer = state.baseFlight.toLayer;
    }
    if (mode === "waypoint" && flightChanged) {
      if (!state.baseFlight?.point) throw new Error("Choose a waypoint on the map.");
      flight.point = structuredClone(state.baseFlight.point);
    }
    const systems = {}; let moduleMissions, damageResponse, captain;
    if ($("advanced").value.trim()) {
      const advanced = JSON.parse($("advanced").value);
      if (!advanced || typeof advanced !== "object" || Array.isArray(advanced)) throw new Error("Advanced system patch must be a JSON object.");
      for (const [key, fields] of Object.entries(advanced)) {
        if (key === "moduleMissions") { moduleMissions = fields; continue; }
        if (key === "damageResponse") { damageResponse = fields; continue; }
        if (key === "captain") { captain = fields; continue; }
        if (!fields || typeof fields !== "object" || Array.isArray(fields)) throw new Error(`${key} must be a system patch object.`);
        systems[key] = { ...fields };
      }
    }
    if ($("patchSystems").checked) {
      const patches = {
        sensor: { mode: $("sensorMode").value, active: $("activeSensor").checked, width: radians($("sensorWidth").value), heading: radians($("systemHeading").value), targetId: null },
        shield: { enabled: $("shieldEnabled").checked, mode: "fixed", width: radians($("shieldWidth").value), heading: radians($("systemHeading").value), targetId: null },
        deceiver: { effect: $("effect").value, mode: "fixed", width: radians($("deceptionWidth").value), heading: radians($("systemHeading").value), targetId: null, signalTargetId: "self" },
      };
      for (const type of ["sensor", "shield", "deceiver"]) {
        const targetId = $(type + "PointTarget").value;
        if (targetId && (type !== "sensor" || $("sensorMode").value === "track"))
          Object.assign(patches[type], { mode: "track", targetId });
      }
      for (const [key, fields] of Object.entries(patches)) {
        if (!allHave(key)) continue;
        if (key === "sensor" && fields.mode === "track" && !fields.targetId) throw new Error("Choose a sensor pointing target.");
        systems[key] = { ...systems[key], ...fields };
      }
    }
    if (state.view.rules?.signatureLaw && $("effect").value === "conceal" &&
      (state.bandTask.dirty || $("patchSystems").checked && allHave("deceiver"))) {
      const allocation = state.view.rules.version >= 21 ? $("deceiverAllocation").value : undefined;
      systems.deceiver = { ...systems.deceiver, effect: "conceal",
        ...(allocation !== undefined ? { allocation } : {}),
        ...(allocation && allocation !== "manual" ? { signalTargetId: "self" } : {}),
        concealBands: allocation && allocation !== "manual" ? null : [...state.bandTask.conceal],
        projectBands: allocation && allocation !== "manual" ? null : [...state.bandTask.project] };
    }
    return { shipIds: ids, ...(flightChanged ? { flight } : {}), ...(Object.keys(systems).length ? { systems } : {}),
      ...(moduleMissions ? { moduleMissions } : {}), ...(damageResponse !== undefined ? { damageResponse } : {}),
      ...(captain !== undefined ? { captain } : {}) };
  }
  function command() { return { duration: Number($("duration").value), groups: state.groups,
    continue: state.continued.filter(id => !state.held.includes(id) && !state.groups.some(group => group.shipIds.includes(id))),
    hold: state.held.filter(id => !state.groups.some(group => group.shipIds.includes(id))), reconfigure: state.reconfigure,
    ...(state.sortieRecalls?.length ? { patternRecalls: state.sortieRecalls } : {}),
    ...(state.view.decisionCadence === "fixed-planning" ? { continueWindows: Number($("duration").value) === state.view.commandLimits.minDuration ? 1 : Number($("continueWindows").value) } : {}) }; }
  function removeCachedDraft() {
    state.draftCache = null;
    if (!canCacheDraft(state.view)) return;
    try { localStorage.removeItem(draftKey(state.view)); }
    catch { state.draftCacheNotice = "Browser draft storage unavailable"; }
  }
  function saveCachedDraft() {
    const o = state.view;
    if (!planningDraft(o) || !canCacheDraft(o) || drag?.snapshot || drag?.parameterSnapshot ||
      drag?.meetupSnapshot || drag?.formationSnapshot) return;
    const { patternRecalls, ...orders } = command();
    const invalid = [...new Set([...state.invalidDrafts, ...(invalidLegDuration() ? state.plot.shipIds : [])])];
    const review = !!(state.draftRestored?.review || state.strikeStaged || state.sortieStaged || patternRecalls?.length || state.prototypes.length);
    const meaningful = orders.groups.length || orders.continue.length || orders.hold.length || orders.reconfigure.length ||
      orders.duration !== o.commandLimits.defaultDuration || orders.continueWindows > 1 || invalid.length || review;
    if (!meaningful && !state.draftCache) return;
    try {
      if (!meaningful) { state.draftCacheNotice = ""; removeCachedDraft(); }
      else {
        const draft = JSON.stringify({ version: 1, boundary: draftBoundary(o), orders, invalid, review,
          horizon: Number($("forecastHorizon").value), selected: [...state.selected] });
        if (draft !== state.draftCache) {
          if (new TextEncoder().encode(draft).length > maxDraftBytes) {
            removeCachedDraft();
            state.draftCacheNotice = "Draft too large for browser recovery";
          } else {
            localStorage.setItem(draftKey(o), draft);
            state.draftCache = draft;
            state.draftCacheNotice = "";
          }
        }
      }
    } catch {
      removeCachedDraft();
      state.draftCacheNotice = "Browser draft not saved · storage unavailable";
    }
    renderDraftCache();
  }
  function restoreCachedDraft() {
    const o = state.view;
    if (!canCacheDraft(o)) return false;
    let raw;
    try { raw = localStorage.getItem(draftKey(o)); }
    catch { state.draftCacheNotice = "Browser draft storage unavailable"; return false; }
    if (!raw) return false;
    try {
      if (new TextEncoder().encode(raw).length > maxDraftBytes) throw new Error();
      const d = JSON.parse(raw), c = d.orders;
      if (d.version !== 1 || !Array.isArray(d.boundary)) throw new Error();
      if (JSON.stringify(d.boundary) !== JSON.stringify(draftBoundary(o))) {
        removeCachedDraft();
        state.draftCacheNotice = "Older browser draft discarded";
        return false;
      }
      const limits = o.commandLimits, own = new Set(o.own.filter(s => s.alive && s.editable).map(s => s.id));
      const ids = list => Array.isArray(list) && list.every(id => typeof id === "string");
      if (!c || !Number.isInteger(c.duration) || c.duration < limits.minDuration || c.duration > limits.maxDuration ||
        limits.durations && !limits.durations.includes(c.duration) ||
        c.continueWindows !== undefined && ![1, 2, 3, 6].includes(c.continueWindows) ||
        !Array.isArray(c.groups) || !c.groups.every(g => g && ids(g.shipIds) &&
          (g.flight === undefined || g.flight && typeof g.flight.mode === "string" &&
            (g.flight.mode !== "sequence" || Array.isArray(g.flight.legs) && g.flight.legs.length && g.flight.legs.every(l => l && typeof l.mode === "string")))) ||
        !Array.isArray(c.reconfigure) || !c.reconfigure.every(op => op && typeof op.shipId === "string") ||
        !ids(c.continue) || !ids(c.hold) || !ids(d.invalid) || !ids(d.selected)) throw new Error();
      Object.assign(state, { groups: c.groups, continued: c.continue, held: c.hold, reconfigure: c.reconfigure,
        invalidDrafts: new Set(d.invalid), draftRestored: { review: d.review === true },
        draftCache: raw, previewing: true });
      const relevant = [...d.invalid, ...c.groups.flatMap(g => g.shipIds), ...c.reconfigure.map(op => op.shipId)];
      const selected = d.selected.filter(id => own.has(id) && relevant.includes(id));
      if (!selected.length) selected.push(...relevant.filter(id => own.has(id)).slice(0, 1));
      state.selected = new Set(selected);
      if (selected.length) {
        state.layer = o.own.find(s => s.id === selected[0]).layer ?? 0;
        $("layerSelect").value = state.layer;
      }
      const duration = $("duration");
      if (![...duration.options].some(option => Number(option.value) === c.duration)) duration.add(new Option("", c.duration));
      duration.value = c.duration; duration.dataset.context = `${o.matchId}:${o.side}`;
      $("continueWindows").value = c.continueWindows ?? 1;
      const horizon = $("forecastHorizon");
      if (Number.isInteger(d.horizon) && d.horizon > 0 && d.horizon <= (o.rules.maxFlightHorizon ?? 86400)) {
        if (![...horizon.options].some(option => Number(option.value) === d.horizon)) horizon.add(new Option(durationText(d.horizon), d.horizon));
        horizon.value = d.horizon; state.forecastChosen = true;
      }
      return true;
    } catch {
      removeCachedDraft();
      state.draftCacheNotice = "Browser draft unreadable · discarded";
      return false;
    }
  }
  const strikeHulls = () => state.view?.own.filter(s => s.alive && s.editable !== false && (s.layer ?? 0) === 0 && state.selected.has(s.id)) || [];
  const strikeCurrent = row => !!row && row.boundary === state.view?.boundaryRevision && row.key === JSON.stringify(command());
  const strikeCoverage = () => {
    if (!state.strikeStaged || !strikeCurrent(state.strikeStaged)) return undefined;
    return state.strikeStaged.assignments.map(row => row.shipId);
  };
  function closeStrikeEditor(reset = false) {
    const d = state.strike;
    if (!d) return;
    d.abort?.abort(); d.open = false; d.pick = false;
    if (d.ui.pane.matches(":popover-open")) d.ui.pane.hidePopover();
    if (reset) { d.ui.pane.remove(); state.strike = null; }
    $("planStrike").setAttribute("aria-expanded", "false");
  }
  function strikeOptions(el, choices, choice) {
    const html = choices.map(([v, n]) => `<option value="${esc(v)}">${esc(n)}</option>`).join("");
    if (html !== el.innerHTML) el.innerHTML = html;
    if (choice !== undefined) el.value = choice;
  }
  function strikeTargets(d) {
    return [...(d.advanced ? state.view.bodies.map(b => ({ key: `body:${b.id}`, label: b.name, kind: "public-body", bodyId: b.id })) : []),
      ...state.view.contacts.filter(c => c.kind === "track" && !c.suspect && !c.stale && (c.layer ?? 0) === 0 && (c.ownerId || c.receiverId))
        .map(c => ({ key: `track:${c.ownerId || c.receiverId}:${c.id}`, label: `${c.id} · ${c.ownerId || c.receiverId}`,
          kind: "delivered-track", sourceHullId: c.ownerId || c.receiverId, contactId: c.id }))];
  }
  function strikeTarget(d) {
    const found = strikeTargets(d).find(row => row.key === d.target);
    if (!found) return null;
    const { key, label, ...target } = found, f = d.ui.fields;
    return f.bodyPoint.checked && target.bodyId ? { ...target, kind: "public-body-point",
      altitudeKm: f.altitude.valueAsNumber, bearingRad: f.bearing.valueAsNumber * Math.PI / 180 } : target;
  }
  function strikeSlotWrite(d) {
    const f = d.ui.fields, slot = d.slots[d.index];
    if (!slot) return;
    const n = key => f[key].valueAsNumber;
    Object.assign(slot, { role: f.role.value, arrivalOffsetSeconds: n("offset"), axisRad: n("axis") * Math.PI / 180,
      axisToleranceRad: n("sector") * Math.PI / 180, timedMark: f.mark.value === "objective-pass" ?
        { kind: "objective-pass", maxMissKm: n("miss") } : { kind: "sector-gate" },
      baselinePresetKey: f.baseline.value || undefined,
      transition: f.transition.value ? { when: f.transition.value === "at-offset" ?
        { kind: "at-offset", secondsFromSlotArrival: n("onceOffset") } :
        { kind: "on-local-range", maxRangeKm: n("onceRange"), maxEvidenceAgeSeconds: n("onceAge") },
      posturePresetKey: f.transitionPreset.value } : undefined,
      terminalFlight: f.terminal.checked && f.role.value === "cold-striker" && strikeTarget(d)?.kind === "delivered-track" ?
        { mode: "strike", contactId: strikeTarget(d).contactId, arm: "terminal", timeout: n("timeout") } : undefined,
      surfaceConsent: f.impactBody.value ? { bodyId: f.impactBody.value, legIndex: Number(f.impactLeg.value) } : undefined });
  }
  function strikeSlotRead(d) {
    const f = d.ui.fields, row = d.slots[d.index], trigger = row.transition?.when;
    f.role.value = row.role; f.offset.value = row.arrivalOffsetSeconds;
    f.axis.value = +(row.axisRad * 180 / Math.PI).toFixed(5); f.sector.value = +(row.axisToleranceRad * 180 / Math.PI).toFixed(5);
    f.mark.value = row.timedMark.kind; f.miss.value = row.timedMark.maxMissKm ?? 10;
    f.baseline.value = row.baselinePresetKey ?? ""; f.transition.value = trigger?.kind ?? "";
    f.transitionPreset.value = row.transition?.posturePresetKey ?? "cold";
    f.onceOffset.value = trigger?.secondsFromSlotArrival ?? 0; f.onceRange.value = trigger?.maxRangeKm ?? 100;
    f.onceAge.value = trigger?.maxEvidenceAgeSeconds ?? 30; f.terminal.checked = !!row.terminalFlight;
    f.timeout.value = row.terminalFlight?.timeout ?? 180;
    f.impactBody.value = row.surfaceConsent?.bodyId ?? "";
    strikeOptions(f.impactLeg, [[0, "Boost"], [1, "Coast"], ...(row.terminalFlight ? [[2, "Terminal"]] : [])], row.surfaceConsent?.legIndex ?? 0);
  }
  function strikeEdit(d) {
    d.abort?.abort(); d.abort = null; d.revision++; d.proposal = null; d.results.clear(); d.error = null; d.roleReview = null;
  }
  const missileHull = s => ["drive", "warhead"].every(type => s.inventory?.some(m => m.type === type && m.hp > 0));
  const strikeOtherHulls = d => Commands.orderCoverage(state.view.own, command(), state.view.time, d.slots.map(s => s.shipId))
    .unaddressed.map(row => row.shipId);
  function openStrikeEditor() {
    const ships = strikeHulls(), previous = state.strike;
    if (!ships.length || ships.length > 16 || state.view.submitted || state.busy) return;
    const key = ships.map(s => s.id).join("\n");
    if (previous?.key === key) { previous.open = true; render(); previous.ui.fields.target.focus(); return; }
    closeStrikeEditor(true);
    const ui = UI.strikeEditor(), { fields: f, pane } = ui;
    document.body.append(pane); pane.id = "strikeEditor";
    f.overlay.checked = state.strikeOverlay !== false;
    const d = state.strike = { key, ui, id: crypto.randomUUID(), revision: 1, index: 0, target: "", open: true,
      advanced: !ships.every(missileHull),
      results: new Map(), slots: ships.map((s, i) => ({ slotKey: `slot-${i + 1}`, shipId: s.id,
        role: "escort", axisRad: 0, axisToleranceRad: Math.PI / 4, arrivalOffsetSeconds: 0, timedMark: { kind: "sector-gate" } })) };
    const presets = Object.entries(state.view.strikePresets);
    strikeOptions(f.baseline, [["", "Custom (ordinary orders)"], ...presets.filter(([k]) => k !== "picket").map(([k, v]) => [k, v.label])]);
    strikeOptions(f.transitionPreset, presets.filter(([, v]) => !v.writes.includes("surfaceAvoidance")).map(([k, v]) => [k, v.label]));
    strikeOptions(f.formationRole, presets.slice(0, 4).map(([k, v]) => [k, v.label]));
    strikeOptions(f.impactBody, [["", "None"], ...state.view.bodies.map(b => [b.id, b.name])]);
    f.arrival.value = +(state.view.time + (d.advanced ? 600 : 120)).toFixed(8);
    strikeSlotRead(d);
    f.close.onclick = () => { closeStrikeEditor(); $("planStrike").focus(); draw(); };
    f.advancedToggle.onclick = () => {
      if (f.advancedToggle.getAttribute("aria-disabled") === "true") return;
      d.advanced = !d.advanced; d.pick = false;
      if (!strikeTargets(d).some(row => row.key === d.target)) d.target = "";
      strikeEdit(d); d.position = null; renderStrikeEditor(); draw();
    };
    f.continueOther.onclick = () => {
      if (f.continueOther.getAttribute("aria-disabled") === "true") return;
      state.continued = [...new Set([...state.continued, ...strikeOtherHulls(d)])];
      saveCachedDraft();
      strikeEdit(d); render(); missionContext(); draw(); f.prepare.focus();
    };
    f.pick.onclick = () => {
      if (f.pick.getAttribute("aria-disabled") === "true") return;
      d.pick = !d.pick; f.pick.setAttribute("aria-pressed", String(d.pick)); if (d.pick) canvas.focus(); draw();
    };
    f.slot.onchange = () => { d.index = Number(f.slot.value); strikeSlotRead(d); renderStrikeEditor(); draw(); };
    f.omit.onclick = () => {
      if (f.omit.getAttribute("aria-disabled") === "true") return;
      d.slots.splice(d.index, 1); d.index = Math.min(d.index, d.slots.length - 1);
      strikeSlotRead(d); strikeEdit(d); renderStrikeEditor(); draw(); f.slot.focus();
    };
    f.target.onchange = () => { d.target = f.target.value; d.pick = false; strikeSlotWrite(d); strikeEdit(d); renderStrikeEditor(); draw(); };
    pane.addEventListener("input", e => {
      if (!e.target.matches("input") || ["overlay"].includes(e.target.dataset.strike)) return;
      strikeSlotWrite(d); strikeEdit(d); renderStrikeEditor(); draw();
    });
    pane.addEventListener("change", e => {
      const field = e.target.dataset.strike;
      if (field === "overlay") state.strikeOverlay = f.overlay.checked;
      else if (["role", "mark", "baseline", "transition", "transitionPreset", "impactBody", "impactLeg"].includes(field)) {
        strikeSlotWrite(d); strikeEdit(d);
      } else if (!["formationRole", "activeSlot", "abortExit"].includes(field)) return;
      renderStrikeEditor(); draw();
    });
    f.solve.onclick = () => strikeRun(d, "solve");
    f.prepare.onclick = () => strikeRun(d, "preview");
    f.stage.onclick = () => strikeRun(d, "stage");
    f.abort.onclick = () => strikeRun(d, "abort");
    f.applyRole.onclick = () => strikeRun(d, "role");
    f.unstage.onclick = () => { state.strikeStaged = null; saveCachedDraft(); render(); };
    render(); f.target.focus();
  }
  function renderStrikeEditor() {
    const trigger = $("planStrike"), o = state.view, d = state.strike;
    trigger.hidden = !o?.strikePresets || o.phase !== "planning" || !state.selected.size;
    if (trigger.hidden) { if (d?.open) closeStrikeEditor(); return; }
    const hulls = strikeHulls();
    UI.controlAvailability(trigger, [o.submitted && "Orders are sealed.", !hulls.length && "Select own layer-0 hulls.",
      hulls.length !== state.selected.size && "All selected hulls must be editable in layer 0.",
      hulls.length > 16 && "Select no more than 16 hulls."].filter(Boolean));
    if (!d?.open) return;
    if (hulls.map(s => s.id).join("\n") !== d.key || (o.submitted && !state.strikeStaged)) { closeStrikeEditor(); return; }
    trigger.setAttribute("aria-expanded", "true");
    const { pane, fields: f } = d.ui, slot = d.slots[d.index], target = strikeTarget(d);
    if (!pane.matches(":popover-open")) pane.showPopover();
    f.count.textContent = `· ${d.slots.length} hull${d.slots.length === 1 ? "" : "s"}`;
    strikeOptions(f.target, [["", d.advanced ? "Choose target" : "Choose delivered track"], ...strikeTargets(d).map(x => [x.key, x.label])], d.target);
    strikeOptions(f.slot, d.slots.map((s, i) => [i, `${o.own.find(h => h.id === s.shipId)?.name ?? s.shipId} · ${d.results.get(s.slotKey)?.status ?? "unsolved"}`]), d.index);
    f.pointOption.hidden = !target?.bodyId; f.pointFields.hidden = !target?.bodyId || !f.bodyPoint.checked;
    f.terminalFields.hidden = f.role.value !== "cold-striker" || target?.kind !== "delivered-track";
    f.impactLegLabel.hidden = !f.impactBody.value;
    strikeOptions(f.impactLeg, [[0, "Boost"], [1, "Coast"], ...(slot.terminalFlight ? [[2, "Terminal"]] : [])], slot.surfaceConsent?.legIndex ?? 0);
    f.missLabel.hidden = f.mark.value !== "objective-pass";
    f.onceFields.hidden = f.transitionPresetLabel.hidden = !f.transition.value;
    f.onceOffsetLabel.hidden = f.transition.value !== "at-offset";
    f.onceRangeLabel.hidden = f.onceAgeLabel.hidden = f.transition.value !== "on-local-range";
    f.pick.setAttribute("aria-pressed", String(d.pick));
    const active = (o.strikePlans || []).flatMap(i => i.slots.filter(s => state.selected.has(s.shipId) && !["ended", "aborted"].includes(s.status)));
    const activeValue = f.activeSlot.value;
    strikeOptions(f.activeSlot, active.map(s => [`${s.instanceId}:${s.slotKey}`, `${s.shipId} · ${s.status}`]));
    if (active.some(s => `${s.instanceId}:${s.slotKey}` === activeValue)) f.activeSlot.value = activeValue;
    f.standing.hidden = !active.length;
    const staged = state.strikeStaged, result = d.results.get(slot.slotKey);
    const locked = o.submitted && "Orders are sealed.", blocked = locked || (state.busy && "Wait for the current request.") ||
      (d.abort && "A strike forecast is pending.") ||
      (staged && "Unstage the current pattern first.") || (state.sortieStaged && "Unstage the sortie first.");
    f.advanced.hidden = f.radiusLabel.hidden = !d.advanced;
    f.advancedToggle.setAttribute("aria-expanded", String(d.advanced));
    UI.controlAvailability(f.advancedToggle, [blocked, d.advanced && !hulls.every(missileHull) &&
      "The quick preview needs powered warhead hulls only."].filter(Boolean));
    const others = strikeOtherHulls(d);
    f.coverage.hidden = !others.length || !!staged || !!locked;
    f.continueOther.textContent = `Continue other hulls · ${others.length}`;
    UI.controlAvailability(f.continueOther, [blocked, !others.length && "Other hulls are already addressed."].filter(Boolean));
    f.continueOther.dataset.tip = `Keep standing orders for: ${others.map(id => o.own.find(s => s.id === id)?.name ?? id).join(", ")}.`;
    for (const k of ["target", "arrival", "window", "radius", "role", "offset", "axis", "sector", "mark", "bodyPoint",
      "altitude", "bearing", "baseline", "transition", "transitionPreset", "onceOffset", "onceRange", "onceAge", "terminal",
      "timeout", "miss", "impactBody", "impactLeg"]) f[k].disabled = !!(staged || locked);
    UI.controlAvailability(f.omit, [locked, staged && "Unstage the current pattern first.",
      d.slots.length === 1 && "At least one slot is required."].filter(Boolean));
    const reviewed = strikeCurrent(d.proposal);
    for (const c of [f.solve, f.prepare, f.stage]) UI.controlAvailability(c, [blocked,
      !target && (d.advanced ? "Pick a public body or delivered ranged contact." : "Pick a delivered ranged contact."),
      c === f.stage && (!reviewed ? "Preview this exact draft before staging." :
        !d.proposal.stageable && "Resolve the issues shown in the strike review."),
      c === f.stage && others.length && "Address the other hulls, then preview again."].filter(Boolean));
    UI.controlAvailability(f.pick, [locked, staged && "Unstage the current pattern first."].filter(Boolean));
    const activeRecord = active.find(s => `${s.instanceId}:${s.slotKey}` === f.activeSlot.value);
    UI.controlAvailability(f.abort, [blocked, !activeRecord && "No active strike slot is selected.",
      f.abortExit.value === "replacement-draft" && activeRecord &&
        !state.groups.some(g => g.flight && g.shipIds.includes(activeRecord.shipId)) && "Draft an exit flight for this hull first."].filter(Boolean));
    const roleShip = o.own.find(h => h.id === slot.shipId);
    const installed = type => roleShip?.inventory?.some(m => m.type === type && m.hp > 0);
    const missing = o.strikePresets[f.formationRole.value]?.requires.filter(type =>
      !installed(type)) ?? [];
    UI.controlAvailability(f.applyRole, [blocked, missing.length && `Required live hardware: ${missing.join(", ")}.`,
      f.formationRole.value === "picket" && installed("drive") && !target?.bodyId && "Select a public body for the position hold."].filter(Boolean));
    f.unstage.hidden = !staged || o.submitted;
    const stagedAbort = staged?.kind === "abort-strike";
    const roleReview = d.roleReview?.shipId === slot.shipId && d.roleReview.presetKey === f.formationRole.value ? d.roleReview : null;
    const inapplicable = (staged?.assignments.find(row => row.slotKey === slot.slotKey) ?? roleReview ?? result)?.notApplicable;
    const skipped = inapplicable?.length ? `\nNot applicable · ${inapplicable.map(key =>
      ({ sensor: "sensors", deceiver: "cloak", laser: "laser posture", flight: "position hold", "terminalFlight.arm": "terminal arming" })[key] ?? key).join(", ")}` : "";
    f.status.textContent = d.error || (staged ?
      (o.submitted ? "SEALED" : strikeCurrent(staged) ? `${stagedAbort ? "ABORT" : "STRIKE"} · STAGED · ${staged.assignments.length} hulls` +
        (stagedAbort ? `\nExit · ${staged.assignments[0].exit.mode}` : skipped) : "STRIKE DRAFT · review again") :
      d.abort ? "Computing strike forecast…" : d.pick ? (d.advanced ? "Pick a public body or ranged contact" : "Pick a ranged contact") :
      roleReview ? `${o.strikePresets[roleReview.presetKey].label} · DRAFT${skipped}` : !reviewed && d.proposal ?
        "Draft changed · preview again" : reviewed ? d.proposal.issues?.length ? errorText({ issues: d.proposal.issues }) :
        `${d.proposal.stageable ? "Ready to stage" : others.length ? "Other hulls await orders" : "Review hull outcomes"}` +
        (d.proposal.forecastCoverage ? ` · Forecast ends ${number(d.proposal.forecastCoverage.through)} s` : "") +
        (!d.advanced ? ` · Gate ${number(d.proposal.gateRadiusKm)} km\nTerminal arming · surface avoidance on\nFrozen-track forecast · no hit prediction` : "") : "");
    const review = [...d.results.values()];
    f.review.hidden = !review.length || (!staged && !reviewed);
    if (!f.review.hidden) {
      const labels = { unsolved: "Not previewed", unresolved: "Gate not found", "gate-only": "Gate only · no terminal leg",
        "waiting-for-local-fix": "Waiting for receiver range", "terminal-conditional": "Terminal conditional",
        "terminal-blocked": "Terminal blocked", "route-blocked": "Route blocked", "fallback-blocked": "Coast fallback blocked" };
      const terminalLabels = { "predicted-timeout": "Predicted timeout", "not-reached": "Terminal not reached in forecast",
        "estimated-pass": "Estimated pass, not a hit", "route-failure": "Terminal forecast failed",
        "expected-surface-loss": "Expected surface loss" };
      const rows = review.map(row => {
        const name = o.own.find(s => s.id === row.shipId)?.name ?? row.shipId;
        const problem = row.validationIssue ?? row.issue ?? row.terminalForecast?.issue;
        const fallsBack = row.terminalForecast?.status === "coast-fallback";
        const facts = [row.gate && `Gate ${number(row.gate.at)} s`,
          row.pass && `Pass ${number(row.pass.at)} s / ${number(row.pass.missKm)} km`, terminalLabels[row.terminalForecast?.status],
          fallsBack && `Timeout → coast at ${number(row.terminalForecast.fallbackAt)} s`,
          row.warning && `EXPECTED HULL LOSS · ${row.warning.bodyId}`].filter(Boolean).join(" · ");
        const next = [problem?.message, row.validationIssue?.code === "PREDICTED_GOAL_TIMEOUT" && row.status === "terminal-blocked" ?
          "Revise the arrival or terminal timeout and preview again. For a gate-only plan, explicitly remove terminal flight." : problem?.recovery,
          row.status === "waiting-for-local-fix" &&
          "Deliver fresh range to this hull; the plotting track does not arm it."].filter(Boolean).join(" ");
        return `<li><strong>${esc(name)}</strong> · <span class="${problem || row.warning ? "strike-attention" : ""}">${esc(labels[row.status] || row.status)}</span>` +
          `${facts ? `<small>${esc(facts)}</small>` : ""}${next ? `<small>${esc(next)}</small>` : ""}</li>`;
      }).join("");
      if (rows !== f.review.innerHTML) f.review.innerHTML = rows;
      f.review.title = d.proposal?.scope ?? "";
    }
  }
  async function strikeRun(d, action) {
    const f = d.ui.fields, control = action === "preview" ? f.prepare : action === "solve" ? f.solve :
      action === "stage" ? f.stage : action === "abort" ? f.abort : f.applyRole;
    if (control.getAttribute("aria-disabled") === "true") return;
    const cmd = command(), key = JSON.stringify(cmd), revision = d.revision, { boundaryRevision, turn } = state.view;
    const controller = d.abort = new AbortController();
    const current = () => state.strike === d && state.view.boundaryRevision === boundaryRevision && strikeCurrent({ key, boundary: boundaryRevision }) &&
      revision === d.revision && !controller.signal.aborted;
    const send = request_ => request("pattern", { turn, boundaryRevision, snapshotId: `${state.view.matchId}:${turn}:${boundaryRevision}`,
      draftId: d.id, draftRevision: revision, command: cmd, request: request_ }, false, controller.signal);
    d.error = null; d.roleReview = null; renderStrikeEditor();
    try {
      let result;
      if (action === "abort") {
        const [id, slotKey] = f.activeSlot.value.split(":");
        const exit = f.abortExit.value === "replacement-draft" ?
          { kind: "replacement-draft", replacementDraftRevision: revision } : { kind: "end-role-coast" };
        result = await send({ kind: "abort-strike", instanceId: Number(id), slots: [{ slotKey, exit }] });
      } else if (action === "role") {
        const bodyId = strikeTarget(d)?.bodyId;
        result = await send({ kind: "formation-role", shipId: d.slots[d.index].shipId, presetKey: f.formationRole.value, ...(bodyId ? { bodyId } : {}) });
      } else {
        if (action === "preview" || action === "solve" && !strikeCurrent(d.proposal)) {
          const input = { target: strikeTarget(d), arriveAt: f.arrival.valueAsNumber, toleranceSeconds: f.window.valueAsNumber };
          const review = await send(d.advanced ?
            { kind: "strike", ...input, gateRadiusKm: f.radius.valueAsNumber, slots: d.slots, solveAll: action === "preview" } :
            { kind: "missile-strike", ...input, shipIds: d.slots.map(s => s.shipId) });
          if (!current()) return;
          d.proposal = { ...review, key, boundary: boundaryRevision };
          d.results = new Map(review.slots.filter(s => s.flight || s.issue || s.validationIssue).map(s => [s.slotKey, s]));
        }
        if (action === "solve") {
          const row = d.slots[d.index];
          const solved = await send({ kind: "solve-slot", proposalId: d.proposal.proposalId, slotKey: row.slotKey });
          if (!current()) return;
          d.results.set(row.slotKey, solved);
          for (const issue of solved.slotIssues) if (d.results.has(issue.slotKey))
            Object.assign(d.results.get(issue.slotKey), issue);
          Object.assign(d.proposal, { stageable: solved.stageable, issues: solved.issues });
        }
        if (action === "stage") result = await send({ kind: "stage-strike", proposalId: d.proposal.proposalId });
      }
      if (!current()) return;
      if (result?.command) {
        d.roleReview = result.assignments[0];
        state.groups = result.command.groups; state.held = result.command.hold ?? []; state.continued = result.command.continue ?? [];
        state.previewVersion++; state.draftError = null; previewDraft();
      } else if (result?.token) {
        state.strikeStaged = { key, boundary: boundaryRevision, token: result.token,
          kind: action === "abort" ? "abort-strike" : "strike", assignments: result.assignments };
        saveCachedDraft();
      }
    } catch (error) {
      if (current()) d.error = errorText(error);
    } finally {
      if (d.abort === controller) d.abort = null;
      if (state.strike === d && d.open) { render(); draw(); }
    }
  }
  $("planStrike").innerHTML = UI.icon("strike");
  $("planStrike").onclick = () => {
    if ($("planStrike").getAttribute("aria-disabled") === "true") return;
    if (state.strike?.open) { closeStrikeEditor(); draw(); } else openStrikeEditor();
  };
  document.addEventListener("keydown", e => {
    const d = state.strike;
    if (!d?.open || e.key !== "Escape" || drag?.strikeSnapshot) return;
    if (e.target !== canvas && !d.ui.pane.contains(e.target) && e.target !== $("planStrike")) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (d.pick) { d.pick = false; d.ui.fields.pick.focus(); renderStrikeEditor(); }
    else { closeStrikeEditor(); $("planStrike").focus(); }
    draw();
  }, true);
  const sortieLibrary = { capability: null, next: null, records: new Map() };
  let sortieRevision = 0;
  let sortieQueue = Promise.resolve(), sortieChoiceRevision = 0;
  const sortieCurrent = preview => preview?.key === JSON.stringify(command()) && preview.turn === state.view.turn &&
    preview.boundaryRevision === state.view.boundaryRevision;
  function sortieUnavailable(id, ...reasons) {
    const control = $(id), tip = control.dataset.tip;
    UI.controlAvailability(control, reasons.filter(Boolean));
    if (control.dataset.tip !== tip)
      control.dispatchEvent(new CustomEvent("instrument-tooltip-sync", { bubbles: true, detail: control }));
  }
  const sortiePanel = () => $("patternSortie");
  function showPatternCallout(details, box, visible = true) {
    const show = details.open && !details.hidden && visible;
    if (show !== box.matches(":popover-open")) box.togglePopover(show);
    return show;
  }
  const sortieShip = () => state.selected.size === 1 ? state.view?.own.find(s => state.selected.has(s.id)) : null;
  const sortieInstance = ship => ship && (state.view.patternInstances || []).findLast(row => row.leadId === ship.id ||
    row.slots.some(slot => slot.shipId === ship.id));
  const sortieSlotLabel = slot => `${slot.member} · ${slot.status.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()}` +
    (slot.reasons.length ? ` · ${slot.reasons.join(", ")}` : "");
  const sortieGateLabel = gate => {
    if (!gate || gate.status === "released") return "";
    return `${gate.status === "failed" ? "Recall blocked" : "Recall first"} · ${gate.remaining.length}/${gate.total ?? gate.remaining.length} outstanding` +
      (gate.failure ? ` · ${gate.failure.code || gate.failure}` : "");
  };
  function invalidateSortie() {
    sortieRevision++;
    state.sortieReview = null;
    state.sortiePending = false;
    state.sortieError = null;
    $("sortieOmissions").checked = false;
  }
  function renderSortie() {
    const ship = sortieShip(), instance = sortieInstance(ship), lead = instance?.leadId === ship?.id;
    const panel = sortiePanel(), preview = state.sortieReview?.shipId === ship?.id && state.sortieReview;
    panel.hidden = !state.view.patternSorties || !ship || state.view.phase !== "planning";
    if (panel.hidden || state.sortieAnchorId && state.sortieAnchorId !== ship.id) {
      panel.open = false; invalidateSortie();
    }
    state.sortieAnchorId = panel.hidden ? null : ship.id;
    if (panel.hidden) return;
    const active = instance?.slots.find(slot => slot.shipId === ship.id);
    const staged = state.sortieStaged?.shipId === ship.id && state.sortieStaged;
    const deployed = instance?.slots.filter(slot => !slot.reasons.includes("hull-ended")).length || 0;
    const locked = !ship.editable && "Select an editable hull.", sealed = (state.view.submitted || state.view.resolving) && "Fleet orders are sealed.",
      busy = state.busy && "Request in progress.";
    const otherCarrier = state.view.patternTest && ship.id !== `${state.view.side}-pattern` && "Select the pinned test carrier.";
    const blocked = deployed > 0 && "Recover the deployed slots first.";
    const current = preview && sortieCurrent(preview);
    const review = preview || staged;
    const gate = instance?.departureGate || ship.departureGate;
    const recall = lead && state.sortieRecalls?.find(r => r.instanceId === instance.id);
    const forecast = state.sortieRecallForecast?.key === JSON.stringify(command()) &&
      state.sortieRecallForecast.rows.find(row => row.instanceId === instance?.id);
    const onStation = instance?.slots.filter(slot => slot.status === "onStation").length;
    const total = instance && instance.slots.length + instance.omissions.length;
    const effective = onStation === total ? instance?.formation :
      instance?.slots.every(s => s.status === "detachedIndependent") ? "independent" : "partial";
    $("sortieHeading").textContent = instance?.title || "Patterns";
    $("sortiePicker").hidden = !!instance;
    $("sortieFormationRow").hidden = !!sortieLibrary.bundle && !PatternSchema.launchable(sortieLibrary.bundle);
    $("sortiePattern").disabled = !!state.view.patternTest;
    $("sortieFormation").disabled = !!state.view.patternTest;
    for (const id of ["sortiePattern", "sortieFormation"])
      if (state.view.patternTest) $(id).setAttribute("aria-description", "Pinned by this skirmish test.");
      else $(id).removeAttribute("aria-description");
    $("sortieWorkshop").hidden = !sortieLibrary.listed || !!$("sortiePattern").options.length;
    $("sortieRecallActions").hidden = !lead;
    $("sortieReadout").textContent = instance ? (active ? sortieSlotLabel(active) :
      `Requested ${instance.formation} · Effective ${effective} · ${onStation}/${total} on station` +
      (sortieGateLabel(gate) ? ` · ${sortieGateLabel(gate)}` : "") +
      (recall ? ` · DRAFT ${recall.action}${state.sortieRecallPending ? " · forecasting…" : forecast?.gate ? ` · forecast ${sortieGateLabel(forecast.gate) || forecast.gate.status}` : ""}` : "")) :
      state.sortieError || (state.sortiePending ? "Checking rated envelope…" : review ?
      `${review.slots.map(slot => slot.member).join(", ")} · slowest ideal ${number(review.slowestSeconds)} s · carrier ${number(review.leadBefore.acceleration)} → ${number(review.leadAfter.acceleration)} km/s²` +
      `${review.envelopeSeconds === null ? " · outside rated envelope" : ` · station ETA ≥ ${number(review.envelopeSeconds)} s`}` +
      ` · recall ideal ≥ ${number(review.slowestSeconds + 10)} s` +
      `${review.omissions.length ? ` · empty ${review.omissions.join(", ")}` : ""}${review.excludedCapture.length ? " · committed capture stays aboard" : ""}` +
      `${staged ? sortieCurrent(staged) ? " · staged" : " · draft changed; preview again" : ""}${current && preview.forecast ? ` · ${preview.forecast}` : ""}` :
      sortieLibrary.listed && !$("sortiePattern").options.length ? "No saved patterns" : "");
    const slots = instance ? (lead ? instance.slots : []) : review?.vacancies || [];
    const slotRows = slots.map(s => `<li tabindex="0" data-tip="${esc(s.reason ? "Kit shortfall; no hull will detach for this slot." :
      [s.link, s.station?.arrivedAt != null && `Station at T+${number(s.station.arrivedAt)} s`,
        s.cue && `Cue ${number(state.view.time - s.cue.observedAt)} s old · active: ${s.cue.activeRows.join(", ")}`,
        ...s.reasons].filter(Boolean).join(" · "))}">${esc(s.reason ? `× ${s.member} · empty` : sortieSlotLabel(s))}</li>`).join("");
    if ($("sortieSlots").innerHTML !== slotRows && !$("sortieSlots").contains(document.activeElement)) $("sortieSlots").innerHTML = slotRows;
    $("sortieSlots").hidden = !slotRows;
    $("sortieOmissionsRow").hidden = !preview?.omissions?.length || !!preview.confirmed;
    $("sortieSlotRow").hidden = $("sortiePartition").hidden = !current;
    $("sortieForecast").hidden = !current;
    if (current && $("sortiePartition").open) {
      const slot = preview.slots.find(row => row.member === $("sortieSlot").value);
      $("sortieParts").textContent = `Carrier · ${number(preview.leadBefore.mass)} → ${number(preview.leadAfter.mass)} mass · ${preview.remainder.join(", ")}` +
        (slot ? ` / ${slot.member} · ${slot.role} · via ${slot.parentId} · ${number(slot.acceleration)} km/s² · ${slot.moduleIds.join(", ")}` : "");
    }
    $("sortieForecast").dataset.tip = "Run a numerical forecast for the selected slot only.";
    $("sortieStage").hidden = !preview;
    $("sortieRemove").hidden = !staged || state.view.submitted;
    sortieUnavailable("sortiePreview", locked, sealed, busy, blocked, otherCarrier,
      !$("sortieFormation").value && (sortieLibrary.bundle && !PatternSchema.launchable(sortieLibrary.bundle) ?
        "Kit has no detachable slots." : "Select a saved formation with slots."));
    sortieUnavailable("sortieStage", locked, sealed, busy, blocked, state.sortiePending && "Rated envelope pending.",
      (!current || !preview?.confirmed) && "Preview the unchanged draft and accept any empty slots.");
    sortieUnavailable("sortieForecast", locked, sealed, busy, (!current || !preview?.confirmed) && "Preview the unchanged draft and accept any empty slots.");
    sortieUnavailable("sortieRecall", locked, sealed, busy, state.sortieRecallPending && "Recall forecast pending.",
      gate?.status === "recalling" && "Recall is already running.",
      instance?.slots.some(s => s.reasons.includes("hull-ended")) && "A slot was lost. Release to proceed without it.");
    sortieUnavailable("sortieRelease", locked, sealed, busy, state.sortieRecallPending && "Recall forecast pending.");
    $("sortieUndoRecall").hidden = !recall || state.view.submitted;
    $("sortieRefreshRecall").hidden = !recall || state.view.submitted || !(sortieRecallStale() || state.sortieRecallError);
    sortieUnavailable("sortieRefreshRecall", locked, sealed, busy, state.sortieRecallPending && "Recall forecast pending.");
  }
  async function privatePatterns(endpoint) {
    const response = await fetch(`${basePath}/api/patterns${endpoint}`, { mode: "same-origin",
      ...(sortieLibrary.capability ? { headers: { Authorization: `Bearer ${sortieLibrary.capability}` } } : {}) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Private pattern library unavailable.");
    return result;
  }
  async function listSorties(cursor = "") {
    if (!sortieLibrary.capability) sortieLibrary.capability = (await privatePatterns("/local")).capability;
    if (!sortieLibrary.capability) throw new Error("This browser has no local pattern library.");
    const { rows, next } = await privatePatterns(cursor ? `?cursor=${encodeURIComponent(cursor)}` : "");
    for (const row of rows) for (const id of ["sortiePattern", "kitPattern"]) {
      const value = `${row.id}:${row.revision}`;
      if (!Array.from($(id).options).some(o => o.value === value))
        $(id).add(new Option(`${row.title} · ${row.launchable ? "Launchable" : "Kit"} · r${row.revision}`, value));
    }
    sortieLibrary.next = next; sortieLibrary.listed = true;
    $("sortieMore").hidden = !next;
    if (!cursor && rows.length) await Promise.all([selectSortie(), selectAssemblyKit()]);
  }
  function patternRecord(id, revision) {
    const key = `${id}:${revision}`;
    if (!sortieLibrary.records.has(key)) {
      const promise = privatePatterns(`/get?id=${encodeURIComponent(id)}&revision=${revision}`);
      sortieLibrary.records.set(key, promise);
      promise.catch(() => sortieLibrary.records.delete(key));
    }
    return sortieLibrary.records.get(key);
  }
  let kitChoiceRevision = 0, assemblyBundle;
  const assemblyFormation = () => assemblyBundle?.nodes.find(n => n.key === assemblyBundle.root).formations.find(f => f.key === $("kitFormation").value);
  async function selectAssemblyKit() {
    const choice = ++kitChoiceRevision;
    assemblyBundle = null;
    $("kitFormation").replaceChildren();
    const [id, revision] = $("kitPattern").value.split(":");
    if (!id) return;
    const { bundle } = await patternRecord(id, revision);
    if (choice !== kitChoiceRevision) return;
    assemblyBundle = bundle;
    const root = bundle.nodes.find(n => n.key === bundle.root);
    $("kitFormation").replaceChildren(...root.formations.map(f => new Option(f.slots.length ? f.label : `${f.label} · Kit`, f.key)));
    $("kitFormation").value = root.defaultFormation;
    $("kitVariants").replaceChildren();
    updateKitFrame();
  }
  function assemblyKit() {
    const hull = state.plan?.ships.find(s => s.id === state.fleetSelection), formation = $("kitFormation").value;
    if (!hull || !assemblyBundle || !formation) return null;
    const variants = readSortieVariants("kit"), shape = assemblyFormation();
    const { total, leaving, slots, leadKit } = Play.patternKit(assemblyBundle, formation, variants);
    const missing = Object.entries(total).filter(([k, n]) => n > (hull.modules[k] || 0));
    const stowed = { ...hull.modules, ...Object.fromEntries(missing) };
    const retained = Object.fromEntries(Object.entries(stowed).map(([k, n]) => [k, n - (leaving[k] || 0)]));
    const costs = state.view.costs, spent = state.plan.ships.reduce((sum, h) => sum +
      Object.entries(h.modules).reduce((n, [k, v]) => n + (costs[k] || 0) * v, 0), 0);
    const cost = missing.reduce((sum, [k, n]) => sum + (n - (hull.modules[k] || 0)) * (costs[k] ?? Infinity), 0);
    const excess = spent + cost - state.view.rules.budget;
    const overPurchaseLimit = missing.some(([, n]) => n > UI.PURCHASE_LIMIT);
    const purchaseReasons = [
      !Number.isFinite(cost) && "Kit contains modules unavailable in this match.",
      overPurchaseLimit && `Purchase limit: ${UI.PURCHASE_LIMIT} modules of each kind per ship.`,
      Number.isFinite(excess) && excess > 0 && `Refund ${excess} ${excess === 1 ? "point" : "points"} before buying this kit.`,
    ].filter(Boolean);
    const inputs = shape.frame.kind === "bodyNormal" ? { [shape.frame.bodyInput]: $("kitBody").value } : {};
    const [patternId, revision] = $("kitPattern").value.split(":");
    const bindingRows = values => Object.entries(values || {}).map(([key, bodyId]) => ({ key, bodyId }));
    const formed = { patternId, revision: Number(revision), formation,
      ...(Object.keys(inputs).length ? { inputs: bindingRows(inputs) } : {}),
      ...(variants.length ? { variants: variants.map(({ path, formation, inputs }) =>
        ({ path, formation, ...(inputs ? { inputs: bindingRows(inputs) } : {}) })) } : {}) };
    return { hull, missing, stowed, retained, cost, purchaseReasons, overPurchaseLimit, slots, leadKit, inputs, formed };
  }
  function populateKitBodies(select, source = state.view) {
    const before = select.value, key = source.bodies.map(b => b.id).join(":");
    if (select.dataset.bodies !== key) {
      select.replaceChildren(new Option("Choose…", ""), ...source.bodies.map(b => new Option(b.name, b.id)));
      select.value = before || "";
      select.dataset.bodies = key;
    }
  }
  function updateKitFrame() {
    const shape = assemblyFormation(), needsBody = shape?.slots.length && shape.frame.kind === "bodyNormal";
    $("kitBodyRow").hidden = !needsBody;
    if (needsBody) populateKitBodies($("kitBody"));
    renderSortieVariants("kit", assemblyBundle);
    renderAssemblyKit(); draw();
  }
  function stockedAssemblySlots(kit) {
    if (!kit.missing.length) return null;
    const roots = [], rows = new Map([["", { children: roots }]]), available = { ...kit.hull.modules };
    for (const { kind, count } of kit.leadKit) available[kind] = Math.max(0, (available[kind] || 0) - count);
    for (const slot of kit.slots) {
      const key = slot.path.join("/"), row = { key, required: slot.required, kit: slot.kit, children: [] };
      rows.get(slot.path.slice(0, -1).join("/")).children.push(row);
      rows.set(key, row);
    }
    const { allocated } = Formation.allocateSlots(roots, ({ kit }) => {
      if (kit.some(({ kind, count }) => count > (available[kind] || 0))) return null;
      for (const { kind, count } of kit) available[kind] -= count;
      return kit;
    }, kit => { for (const { kind, count } of kit) available[kind] += count; });
    return new Set(allocated.map(({ row }) => row.key));
  }
  function assemblyFormationPreview(kit) {
    const lead = allDisplayShips().find(s => s.id === kit.hull.id);
    if (!lead || !kit.slots.length) return { slots: [], eta: null };
    const parents = new Map([["", lead]]), slots = [], stocked = stockedAssemblySlots(kit);
    let eta = 0, reason;
    for (const slot of kit.slots) {
      const { path, frame, approach } = slot, parent = parents.get(path.slice(0, -1).join("/"));
      if (!parent) continue;
      let angle;
      if (frame.kind === "map") angle = frame.angleRad;
      else if (frame.kind === "leadVelocity") {
        if (!parent.vx && !parent.vy) { reason ||= "Choose a map frame or nonzero arrival velocity."; continue; }
        angle = Math.atan2(parent.vy, parent.vx);
      } else {
        const body = (slot.inputs ?? kit.inputs)[frame.bodyInput];
        if (!body || lead.layer !== 0) { reason ||= "Body frames need a public body and a layer 0 arrival."; continue; }
        const at = Time.bodyPose(state.view.bodies, body, state.view.time);
        angle = Math.atan2(parent.y - at.y, parent.x - at.x);
      }
      const { x, y } = Formation.rotate({ forward: slot.forwardKm, lateral: slot.lateralKm }, angle);
      const member = path.join("/"), child = { member, vacant: !!stocked && !stocked.has(member),
        x: parent.x + x, y: parent.y + y, vx: lead.vx, vy: lead.vy, layer: lead.layer };
      parents.set(member, child); slots.push(child);
      const acceleration = UI.ratedAcceleration(Object.fromEntries(slot.kit.map(k => [k.kind, k.count])), state.view.physics);
      const time = Formation.search(seconds => Formation.envelope(lead, { x: lead.x + lead.vx * seconds + x,
        y: lead.y + lead.vy * seconds + y, vx: lead.vx, vy: lead.vy }, seconds, acceleration,
      state.view.rules.maxSpeed ?? state.view.arrival.maxSpeed), approach.timeoutSeconds, acceleration > 0);
      eta = eta === null || time === null ? null : Math.max(eta, time);
    }
    const vacancies = stocked ? kit.slots.map(slot => slot.path.join("/")).filter(key => !stocked.has(key)) : [];
    return { lead, slots, vacancies, eta: reason ? null : eta, reason };
  }
  function renderAssemblyKit() {
    const panel = $("patternKit");
    panel.hidden = !state.view?.patternSorties || state.view.phase !== "deployment" || !state.fleetSelection;
    if (panel.hidden || !panel.open) return;
    const kit = assemblyKit();
    $("kitFormationRow").hidden = !assemblyBundle || !PatternSchema.launchable(assemblyBundle);
    const applied = state.plan.ships.find(s => s.id === state.fleetSelection)?.deployFormed;
    $("removeDeployFormed").hidden = !applied;
    $("removeDeployFormed").innerHTML ||= UI.icon("close");
    $("focusDeployFormed").hidden = !kit?.slots.length;
    $("focusDeployFormed").innerHTML ||= UI.icon("focus");
    sortieUnavailable("removeDeployFormed", state.view.submitted && "Fleet assembly is locked.");
    if (!kit) {
      $("kitReadout").textContent = sortieLibrary.listed && !$("kitPattern").options.length ? "No saved patterns" :
        state.sortieError || "";
      sortieUnavailable("buyPatternKit", "Choose a saved formation and a hull.");
      sortieUnavailable("deployFormed", "Choose a saved formation and a hull.");
      return;
    }
    const preview = assemblyFormationPreview(kit), same = JSON.stringify(applied) === JSON.stringify(kit.formed);
    sortieUnavailable("focusDeployFormed", !preview.slots.length && preview.reason);
    const issues = deploymentCheck?.error?.issues?.filter(i => i.shipId === kit.hull.id && i.path?.includes("deployFormed"));
    const { arrival, rules } = state.view;
    const radialIssues = preview.slots.map(slot => Commands.formedRadialIssue(arrival, rules.layerScales[arrival.layer], preview.lead, slot)).filter(Boolean);
    const geometryReasons = [...new Set([...radialIssues, ...(same ? issues || [] : [])]
      .map(issue => [issue.message, issue.recovery].filter(Boolean).join(" ")))];
    const validated = deploymentCheck?.result?.formed?.find(row => row.shipId === kit.hull.id);
    const posture = { "weapons-free": "Weapons free", "hold-fire": "Hold fire", "no-laser": "No laser" };
    const laserReadout = validated && [["Lead", validated.lead], ...validated.slots.map(slot => [slot.member, slot])]
      .map(([label, row]) => `${label}: ${posture[row.laserPosture]}`).join("\n");
    const rate = kit => UI.ratedAcceleration(kit, state.view.physics).toFixed(2);
    $("kitReadout").innerHTML = `${kit.missing.length ? `${UI.moduleStrip(Object.fromEntries(kit.missing.map(([k, n]) => [k, n - (kit.hull.modules[k] || 0)])))} · ${number(kit.cost)} pts` : "Kit aboard"}<br>` +
      (kit.slots.length ? `<span tabindex="0" data-tip="Rated acceleration of the carrier with all kits aboard, versus the lead after splitting.">Stowed ${rate(kit.stowed)} · Lead ${rate(kit.retained)} km/s²</span><br>` +
      `<span tabindex="0" data-tip="Rated constant-velocity estimate for the slowest slot if detached after arrival. No burns, damage or gravity changes assumed.">Form-up ${preview.eta === null ? "—" : `≥ ${number(preview.eta)} s`}</span>` :
      `Kit · ${rate(kit.stowed)} km/s²`) +
      (applied ? `<br><strong>Draft · formed · ${esc(applied.formation)}</strong>` +
        (laserReadout ? ` · <span tabindex="0" data-tip-placement="side" data-tip-anchor="#kitCallout" data-tip="${esc(laserReadout)}">Weapons</span>` : "") : "") +
      (issues?.length ? `<br><span class="field-error">${esc(issues[0].message)}</span>` : "");
    sortieUnavailable("buyPatternKit", !kit.missing.length && "No missing modules.", ...kit.purchaseReasons,
      (state.busy || state.view.submitted) && "Fleet assembly is locked.");
    const leadShort = kit.leadKit.some(({ kind, count }) => count > (kit.hull.modules[kind] || 0));
    const stockKit = kit.overPurchaseLimit ? "transfer missing kit" : "buy missing kit";
    sortieUnavailable("deployFormed", !kit.slots.length && "Kit has no detachable slots.", preview.reason,
      leadShort && `Lead kit incomplete: ${stockKit}.`,
      ...(preview.vacancies || []).map(key => `${key} slot empty: ${stockKit}.`),
      ...(kit.missing.length ? kit.purchaseReasons : []),
      same && "This formation is already staged.",
      ...geometryReasons,
      (state.busy || state.view.submitted) && "Fleet assembly is locked.");
  }
  $("patternKit").ontoggle = () => {
    if (!$("patternKit").open) return;
    if (!sortieLibrary.listed) loadSorties();
    renderAssemblyKit();
    positionPatternKit();
  };
  $("closePatternKit").onclick = () => {
    $("patternKit").open = false;
    $("patternKit").querySelector("summary").focus();
  };
  $("patternKit").addEventListener("keydown", e => {
    if (e.key === "Escape" && $("patternKit").open && !e.defaultPrevented) {
      e.preventDefault(); e.stopPropagation(); $("closePatternKit").click();
    }
  });
  function positionPatternKit() {
    const panel = $("patternKit"), box = $("kitCallout");
    if (!showPatternCallout(panel, box, state.view.phase === "deployment")) return;
    const anchor = panel.querySelector("summary").getBoundingClientRect();
    const header = $("deployment").getBoundingClientRect();
    const statusBand = { left: 0, right: innerWidth, top: 0, bottom: $("status").getBoundingClientRect().bottom };
    const inventory = [...$("fleetBuilder").querySelectorAll(".assembly-field,.module-palette,.expanded .cluster-modules")]
      .filter(el => el.getClientRects().length).map(el => el.getBoundingClientRect());
    const p = UI.placeOverlay({ width: box.offsetWidth, height: box.offsetHeight, x: anchor.right, y: anchor.top,
      nearAnchor: true, anchorRects: [anchor], hardObstacles: [statusBand, header, ...inventory] });
    if (!p) return;
    box.style.left = `${p.left}px`; box.style.top = `${p.top}px`;
  }
  $("kitPattern").onchange = () => selectAssemblyKit().catch(error => { $("kitReadout").textContent = errorText(error); });
  $("kitFormation").onchange = $("kitBody").onchange = $("kitVariants").onchange = updateKitFrame;
  $("deployFormed").onclick = () => {
    if ($("deployFormed").getAttribute("aria-disabled") === "true") return;
    const kit = assemblyKit();
    if (!kit) return;
    saveFleetUndo("Staged formed deployment.");
    kit.hull.deployFormed = kit.formed;
    buildFleet(); draw();
  };
  $("removeDeployFormed").onclick = () => {
    if ($("removeDeployFormed").getAttribute("aria-disabled") === "true") return;
    const hull = state.plan.ships.find(s => s.id === state.fleetSelection);
    if (!hull?.deployFormed) return;
    saveFleetUndo("Cleared formed deployment.");
    delete hull.deployFormed;
    $("deployFormed").focus();
    buildFleet(); draw();
  };
  $("focusDeployFormed").onclick = () => {
    const kit = assemblyKit(), lead = kit && allDisplayShips().find(s => s.id === kit.hull.id);
    if (!lead || $("focusDeployFormed").getAttribute("aria-disabled") === "true") return;
    const { slots } = assemblyFormationPreview(kit), radius = Math.max(100, ...slots.map(s => Math.hypot(s.x - lead.x, s.y - lead.y)));
    if (state.layer !== lead.layer) setLayer(lead.layer);
    centerCamera(lead, radius * 2);
    draw();
  };
  $("buyPatternKit").onclick = () => {
    if ($("buyPatternKit").getAttribute("aria-disabled") === "true") return;
    const kit = assemblyKit();
    if (!kit?.missing.length || kit.purchaseReasons.length) return;
    try {
      let ships = state.plan.ships;
      for (const [type, count] of kit.missing)
        ships = UI.fleetEdit(ships, { kind: "count", type, count, target: kit.hull.id }).ships;
      saveFleetUndo(`Bought ${kit.cost} points of pattern hardware.`);
      state.plan.ships = ships; buildFleet(); draw();
    } catch (error) { showError(error); }
  };
  async function selectSortie() {
    const choice = ++sortieChoiceRevision;
    invalidateSortie();
    $("sortieFormation").replaceChildren();
    const [id, revision] = $("sortiePattern").value.split(":");
    if (!id) return;
    const { bundle } = await patternRecord(id, revision);
    if (choice !== sortieChoiceRevision) return;
    const root = bundle.nodes.find(n => n.key === bundle.root);
    sortieLibrary.bundle = bundle;
    $("sortieFormation").replaceChildren(...root.formations.filter(f => f.slots.length).map(f => new Option(f.label, f.key)));
    const selected = state.view?.patternTest?.formation || root.defaultFormation;
    if (root.formations.some(f => f.slots.length && f.key === selected)) $("sortieFormation").value = selected;
    return setSortieFrame();
  }
  function setSortieFrame() {
    invalidateSortie();
    const { root, nodes } = sortieLibrary.bundle;
    const frame = nodes.find(n => n.key === root).formations.find(f => f.key === $("sortieFormation").value)?.frame;
    $("sortieBodyRow").hidden = frame?.kind !== "bodyNormal";
    if (frame?.kind === "bodyNormal") {
      const current = $("sortieBody").value;
      $("sortieBody").replaceChildren(...state.view.bodies.map(b => new Option(b.name, b.id)));
      if (state.view.bodies.some(b => b.id === current)) $("sortieBody").value = current;
    }
    renderSortieVariants();
    if (!frame) { renderSortie(); draw(); return; }
    return refreshSortie();
  }
  function renderSortieVariants(prefix = "sortie", bundle = sortieLibrary.bundle) {
    const root = $(`${prefix}Variants`);
    const nodes = new Map(bundle.nodes.map(n => [n.key, n]));
    const saved = new Map(readSortieVariants(prefix).map(r => [r.path.join("/"), r]));
    const existing = new Map(Array.from(root.children, label => [label.dataset.path, label]));
    const desired = [];
    function walk(node, key, path) {
      for (const slot of node.formations.find(f => f.key === key)?.slots || []) {
        const member = node.members.find(m => m.key === slot.member);
        if (member.part.kind !== "node") continue;
        const child = nodes.get(member.part.node), parts = [...path, member.key], id = parts.join("/");
        const choice = child.formations.find(f => f.key === saved.get(id)?.formation) ||
          child.formations.find(f => f.key === child.defaultFormation);
        if (child.formations.length > 1 || choice.frame.kind === "bodyNormal") {
          let container = existing.get(id);
          if (!container) {
            container = document.createElement("div");
            container.dataset.path = id;
            container.innerHTML = `<label>${esc(id)} <select data-variant aria-label="${esc(id)} formation"></select></label>` +
              `<label data-body-row hidden>Public body <select data-variant-body aria-label="${esc(id)} public body"></select></label>`;
          }
          const variant = container.querySelector("[data-variant]"), body = container.querySelector("[data-variant-body]");
          if (container.dataset.node !== child.key) {
            container.dataset.node = child.key;
            variant.replaceChildren(...child.formations.map(f => new Option(f.label, f.key)));
          }
          variant.value = choice.key;
          container.dataset.bodyInput = choice.frame.kind === "bodyNormal" ? choice.frame.bodyInput : "";
          container.querySelector("[data-body-row]").hidden = !container.dataset.bodyInput;
          if (container.dataset.bodyInput && prefix === "kit") populateKitBodies(body);
          else if (container.dataset.bodyInput && !body.options.length)
            body.replaceChildren(...state.view.bodies.map(b => new Option(b.name, b.id)));
          desired.push(container);
        }
        walk(child, choice.key, parts);
      }
    }
    walk(nodes.get(bundle.root), $(`${prefix}Formation`).value, []);
    for (const container of existing.values()) if (!desired.includes(container)) container.remove();
    desired.forEach((container, i) => { if (root.children[i] !== container) root.insertBefore(container, root.children[i] || null); });
    $(`${prefix}Nested`).hidden = !desired.length;
  }
  function readSortieVariants(prefix = "sortie") {
    return Array.from($(`${prefix}Variants`).children, el => ({ path: el.dataset.path.split("/"),
      formation: el.querySelector("[data-variant]").value, ...(el.dataset.bodyInput ?
        { inputs: { [el.dataset.bodyInput]: el.querySelector("[data-variant-body]").value } } : {}) }));
  }
  $("sortieVariants").onchange = () => { invalidateSortie(); renderSortieVariants(); refreshSortie(); };
  $("patternSortie").ontoggle = () => {
    if (sortiePanel().open && !sortieInstance(sortieShip()) && !state.view.patternTest) {
      if (!sortieLibrary.listed || !$("sortiePattern").options.length) loadSorties();
      else if (!state.sortieReview && !state.sortieStaged) refreshSortie();
    }
    if (state.view) draw();
  };
  function loadSorties(cursor = "") {
    if (!sortieLibrary.loading) sortieLibrary.loading = listSorties(cursor).catch(error => {
      state.sortieError = errorText(error); $("kitReadout").textContent = state.sortieError;
    }).finally(() => { sortieLibrary.loading = null; renderAssemblyKit(); renderSortie(); draw(); });
    return sortieLibrary.loading;
  }
  $("sortieMore").onclick = () => loadSorties(sortieLibrary.next);
  $("sortiePattern").onchange = () => selectSortie().catch(error => { state.sortieError = errorText(error); renderSortie(); });
  $("sortieFormation").onchange = setSortieFrame;
  $("sortieBody").onchange = () => { invalidateSortie(); refreshSortie(); };
  $("sortieSlot").onchange = () => { renderSortie(); draw(); };
  $("sortiePartition").ontoggle = renderSortie;
  function refreshSortie({ omissions, closed = false } = {}) {
    const ship = sortieShip(), formation = $("sortieFormation").value, bundle = sortieLibrary.bundle;
    if (!ship?.editable || !formation || !bundle || state.view.submitted || state.view.resolving ||
        state.view.patternTest && ship.id !== `${state.view.side}-pattern` || (!closed && !sortiePanel().open)) return;
    const [patternId, revision] = $("sortiePattern").value.split(":");
    const frame = bundle.nodes.find(n => n.key === bundle.root).formations.find(f => f.key === formation).frame;
    const cmd = command(), draft = JSON.stringify(cmd), shipId = ship.id, { turn, boundaryRevision, matchId } = state.view;
    const draftRevision = ++sortieRevision, variants = readSortieVariants();
    const applicable = () => sortieRevision === draftRevision && state.view.matchId === matchId && sortieShip()?.id === shipId &&
      sortieCurrent({ key: draft, turn, boundaryRevision });
    const body = { shipId, patternId, revision: Number(revision), formation, variants,
      inputs: frame.kind === "bodyNormal" ? { [frame.bodyInput]: $("sortieBody").value } : {},
      acceptedOmissions: omissions || [], turn, boundaryRevision, draftRevision, command: cmd };
    state.sortiePending = true; state.sortieError = null;
    renderSortie();
    return sortieQueue = sortieQueue.then(async () => {
      try {
        if (!applicable()) return;
        state.sortieInFlight = true; renderCommit();
        const result = await request("pattern", body);
        // The server retains only its newest token for this side. Never leave a stale token sealable.
        if (state.view.matchId === matchId && state.sortieStaged && sortieCurrent(state.sortieStaged) && state.sortieStaged.token !== result.token)
          state.sortieStaged = { ...state.sortieStaged, key: null };
        if (!applicable()) return;
        state.sortieReview = { ...result, key: draft };
        const value = $("sortieSlot").value;
        $("sortieSlot").replaceChildren(...result.slots.map(slot => new Option(slot.member, slot.member)));
        if (result.slots.some(s => s.member === value)) $("sortieSlot").value = value;
        return state.sortieReview;
      } catch (error) {
        if (applicable()) state.sortieError = errorText(error);
      } finally {
        state.sortieInFlight = false;
        if (draftRevision === sortieRevision) state.sortiePending = false;
        render();
      }
    });
  }
  $("sortiePreview").onclick = () => {
    if ($("sortiePreview").getAttribute("aria-disabled") !== "true")
      refreshSortie({ omissions: $("sortieOmissions").checked ? state.sortieReview?.omissions : undefined });
  };
  $("sortieOmissions").onchange = () => refreshSortie({ omissions: $("sortieOmissions").checked ? state.sortieReview?.omissions : undefined });
  $("sortieForecast").onclick = () => {
    if ($("sortieForecast").getAttribute("aria-disabled") === "true") return;
    return work(async () => {
      const review = state.sortieReview, selectedSlot = $("sortieSlot").value, { token, turn, boundaryRevision, draftRevision } = review;
      const result = await request("pattern", { token, turn, boundaryRevision, draftRevision, command: command(),
        forecastSlot: selectedSlot });
      if (state.sortieReview !== review || !sortieCurrent(review) || $("sortieSlot").value !== selectedSlot) return;
      review.forecast = `${selectedSlot}: ${result.path?.failure?.code ||
        (result.path?.goalReachedAt != null ? `station +${number(result.path.goalReachedAt - result.start)} s` : `forecast +${number(result.end - result.start)} s`)}`;
      review.path = result.path;
    });
  };
  $("sortieStage").onclick = () => {
    if ($("sortieStage").getAttribute("aria-disabled") === "true") return;
    state.sortieStaged = state.sortieReview; saveCachedDraft(); render();
  };
  $("sortieRemove").onclick = () => { state.sortieStaged = null; saveCachedDraft(); render(); };
  function closeSortie() {
    sortiePanel().open = false;
    invalidateSortie();
    sortiePanel().querySelector("summary").focus();
    draw();
  }
  $("closeSortie").onclick = closeSortie;
  sortiePanel().addEventListener("keydown", e => {
    if (e.key === "Escape" && sortiePanel().open && !e.defaultPrevented) {
      e.preventDefault(); e.stopPropagation(); closeSortie();
    }
  });
  $("sortieGeometry").onclick = () => {
    state.sortieGeometryHidden = !state.sortieGeometryHidden;
    $("sortieGeometry").setAttribute("aria-pressed", String(!state.sortieGeometryHidden));
    draw();
  };
  function stageSortieRecall(action) {
    const instance = sortieInstance(sortieShip());
    if (action && $(`sortie${action === "recall" ? "Recall" : "Release"}`).getAttribute("aria-disabled") === "true") return;
    if (!instance) return;
    const rows = (state.sortieRecalls || []).filter(r => r.instanceId !== instance.id);
    if (action) rows.push({ instanceId: instance.id, action });
    state.sortieRecalls = rows;
    saveCachedDraft();
    state.sortieRecallForecast = state.sortieRecallError = null;
    if (rows.length) forecastSortieRecall();
    else render();
  }
  function sortieRecallStale() {
    return state.sortieRecalls?.length && !state.sortieRecallPending &&
      state.sortieRecallForecast?.key !== JSON.stringify(command());
  }
  function forecastSortieRecall() {
    if (!state.sortieRecalls?.length) return;
    const draft = command(), key = JSON.stringify(draft), view = state.view, rows = state.sortieRecalls;
    const context = () => state.view?.matchId === view.matchId && state.view.boundaryRevision === view.boundaryRevision && state.sortieRecalls === rows;
    state.sortieRecallPending = true;
    state.sortieRecallError = null;
    render();
    return request("preview", { turn: view.turn, command: draft,
      horizon: Math.max(draft.duration, ...rows.map(r => view.patternInstances.find(p => p.id === r.instanceId)?.recallTimeoutSeconds || 0)) })
      .then(result => { if (context() && key === JSON.stringify(command()))
        state.sortieRecallForecast = { key, rows: result.patternRecalls || [] }; })
      .catch(error => { if (context() && key === JSON.stringify(command())) state.sortieRecallError = errorText(error); })
      .finally(() => { if (context()) { state.sortieRecallPending = false; render(); } });
  }
  $("sortieRecall").onclick = () => stageSortieRecall("recall");
  $("sortieRelease").onclick = () => stageSortieRecall("release");
  $("sortieRefreshRecall").onclick = () => {
    if ($("sortieRefreshRecall").getAttribute("aria-disabled") !== "true") forecastSortieRecall();
  };
  $("sortieUndoRecall").onclick = () => stageSortieRecall();
  function workshopRevision(ref) {
    return `${basePath}/pattern-workshop.html?${new URLSearchParams({ pattern: ref.id, revision: ref.revision, formation: ref.formation })}`;
  }
  async function stageTestPattern(view) {
    if (state.view.matchId !== view.matchId || state.view.phase !== "planning" || state.view.turn !== 0 ||
      state.testPatternAttempt === view.matchId) return;
    state.testPatternAttempt = view.matchId;
    const test = view.patternTest, carrier = view.own.find(s => s.id === `${view.side}-pattern`);
    if (!carrier) { showError({ message: "Test carrier missing; start a new test with the pinned kit." }); return; }
    state.sortieError = null;
    state.selected = new Set([carrier.id]); state.calloutReanchor = true;
    state.continued = Commands.orderCoverage(view.own, command(), view.time).unaddressed.map(s => s.shipId);
    state.layer = carrier.layer; state.camera.x = carrier.x; state.camera.y = carrier.y;
    state.camera.radius = 2500; $("layerSelect").value = state.layer;
    render(); loadSelection();
    if (sortieInstance(carrier)) { sortiePanel().open = true; draw(); return; }
    const value = `${test.id}:${test.revision}`;
    if (!Array.from($("sortiePattern").options).some(o => o.value === value))
      $("sortiePattern").add(new Option(`${test.title} · r${test.revision}`, value));
    $("sortiePattern").value = value;
    sortiePanel().open = true;
    try {
      sortieLibrary.capability ||= (await privatePatterns("/local")).capability;
      const review = await selectSortie();
      if (review?.confirmed && sortieCurrent(review)) { state.sortieStaged = review; saveCachedDraft(); render(); }
    } catch (error) { showError(error); }
  }
  const testQuery = new URLSearchParams(location.search);
  const testReference = testQuery.has("pattern") ? { id: testQuery.get("pattern"), revision: Number(testQuery.get("revision")),
    formation: testQuery.get("formation") } : null;
  async function openPatternTest(ref) {
    $("cancelPatternTest").href = workshopRevision(ref);
    $("patternTestDialog").showModal();
    $("assemblePatternTest").disabled = true;
    try {
      sortieLibrary.capability ||= (await privatePatterns("/local")).capability;
      const { bundle } = await patternRecord(ref.id, ref.revision);
      const formation = bundle.nodes.find(n => n.key === bundle.root).formations.find(f => f.key === ref.formation);
      if (!formation?.slots.length) throw new Error("Choose a saved formation with deployed slots.");
      $("testPatternName").textContent = `${bundle.title} · r${ref.revision} · ${formation.label}`;
      $("assemblePatternTest").disabled = false;
    } catch (error) { $("patternTestError").textContent = errorText(error); }
  }
  $("patternTestForm").onsubmit = async e => {
    e.preventDefault();
    const button = $("assemblePatternTest");
    if (button.disabled || !testReference) return;
    button.disabled = true; $("patternTestError").textContent = "";
    try {
      const side = $("patternTestSide").value;
      const made = await request("", { seed: $("patternTestSeed").valueAsNumber, budget: $("patternTestBudget").valueAsNumber,
        patternTest: { ...testReference, side } }, true);
      state.player = { ...made.players[side], matchId: made.matchId, url: serverUrl };
      setOpponent(null);
      sessionStorage.setItem(playerKey, JSON.stringify(state.player));
      sessionStorage.removeItem(opponentKey);
      history.replaceState(null, "", systemPage);
      accept(await request());
      $("patternTestDialog").close();
    } catch (error) { $("patternTestError").textContent = errorText(error); }
    finally { button.disabled = false; }
  };
  $("patternTestDialog").oncancel = event => {
    event.preventDefault();
    location.assign($("cancelPatternTest").href);
  };
  function regroupEligibility(source, target) {
    const rules = state.view.rules, distance = Math.hypot(source.x - target.x, source.y - target.y),
      speed = Math.hypot(source.vx - target.vx, source.vy - target.vy);
    const member = source.localFleet?.members.find(m => m.shipId === target.id);
    const reasons = [], sameLayer = source.layer === target.layer,
      known = [distance, speed, rules?.dockRange, rules?.dockSpeed].every(Number.isFinite);
    if (!source.editable || !target.editable || !source.alive || !target.alive) reasons.push("Ship locked or inactive");
    if (source.id === target.id) reasons.push("Choose another ship");
    if (!sameLayer) reasons.push("Different layer");
    if (sameLayer) {
      if (!known) reasons.push("Eligibility unknown");
      else {
        if (distance > rules.dockRange) reasons.push(`Range > ${rules.dockRange} km`);
        if (speed > rules.dockSpeed) reasons.push(`Relative speed > ${rules.dockSpeed} km/s`);
      }
      if (source.id !== target.id) {
        if (!member) reasons.push("Coupling unknown · rendezvous first");
        else if (!member.ready) reasons.push(`${member.status} · ${number(member.dwell)}/${rules.dockDwell} s coupling`);
      }
    }
    const reason = reasons.join("; "), metrics = sameLayer && known ? `${number(distance)} km · ${speed.toFixed(3)} km/s` : "";
    return { ready: !reasons.length, distance, speed, reason, reasons, text: [metrics, reason || "ready"].filter(Boolean).join(" · ") };
  }
  function regroupName(id) {
    const ship = state.view.own.find(s => s.id === id);
    if (ship) return ship.name;
    const split = state.reconfigure.find(op => op.childId === id);
    return split ? `${regroupName(split.shipId)} / detached` : "Own ship";
  }
  function regroupDescription(op) {
    return `${op.kind} ${regroupName(op.shipId)}${op.targetId || op.childId ? " → " + regroupName(op.targetId || op.childId) : ""}`;
  }
  function regroupShips() {
    const ships = structuredClone(state.view.own);
    for (const op of state.reconfigure) {
      const source = ships.find(s => s.id === op.shipId);
      if (!source) continue;
      if (op.kind === "separate") {
        const inventory = source.inventory.filter(m => op.moduleIds.includes(m.id));
        ships.push({ ...source, id: op.childId, name: regroupName(op.childId), inventory, editable: false, draft: true });
        source.inventory = source.inventory.filter(m => !op.moduleIds.includes(m.id));
      } else if (op.kind === "transfer") {
        const target = ships.find(s => s.id === op.targetId);
        if (!target) continue;
        target.inventory.push(...source.inventory.filter(m => op.moduleIds.includes(m.id)));
        source.inventory = source.inventory.filter(m => !op.moduleIds.includes(m.id));
        target.draft = true;
      }
      source.draft = true;
    }
    return ships;
  }
  const regroupEditor = UI.fleetEditor($("regroupClusters"), {
    live: true,
    select() {},
    change: stageRegroup
  });
  function stageRegroup(action) {
    if (state.view.phase !== "planning" || state.view.submitted || state.busy) return;
    const ships = regroupShips(), source = ships.find(s => s.id === action.source), target = ships.find(s => s.id === action.target);
    if (!source?.editable || !source.inventory.length || target?.id === source.id) return;
    let op;
    if (action.target) {
      const eligibility = target && regroupEligibility(source, target);
      if (!eligibility?.ready) { showError({ message: `Regroup unavailable: ${eligibility?.reason || "unknown target"}. Rendezvous, match velocity and wait for coupling; then retry.` }); return; }
      op = action.kind === "merge" ? { kind: "dock", shipId: source.id, targetId: target.id } :
        { kind: "transfer", shipId: source.id, targetId: target.id, moduleIds: [source.inventory[action.index - 1]?.id] };
    } else {
      if (action.kind === "merge" || source.inventory.length < 2) { showError({ message: "Split must leave at least one module in the parent. Choose a module from a larger ship." }); return; }
      op = { kind: "separate", shipId: source.id, moduleIds: [source.inventory[action.index - 1]?.id] };
    }
    if (op.moduleIds?.some(id => !id)) return;
    // A moved module cannot be selected twice across ordered separation operations.
    if (op.kind === "separate" && state.reconfigure.some(q => q.kind === "separate" && q.moduleIds.some(id => op.moduleIds.includes(id)))) {
      showError({ message: "This module already has a separation draft. Undo it before splitting again." }); return;
    }
    state.regroupUndo.push(structuredClone(state.reconfigure));
    if (op.kind === "separate") {
      let n = 1;
      do { op.childId = `${state.view.side}-ui-detached-${n++}`; } while (ships.some(s => s.id === op.childId));
    }
    state.reconfigure.push(op);
    state.previewVersion++; state.previewing = true; clearError(); previewDraft(); render();
  }
  $("undoRegroup").innerHTML = UI.icon("undo");
  $("undoRegroup").onclick = () => {
    if (state.view.submitted || state.busy || !state.regroupUndo.length) return;
    state.reconfigure = state.regroupUndo.pop();
    state.previewVersion++; state.previewing = true; clearError(); previewDraft(); render();
  };
  function renderRegroup() {
    const primary = state.view.own.find(s => state.selected.has(s.id) && s.alive && s.inventory.length);
    const visible = state.view.phase === "planning" && state.selected.size === 1 && !!primary && local(primary) && !state.plot && !state.targeting &&
      !state.meetup?.shipIds.includes(primary.id) && !state.formation?.shipIds.includes(primary.id);
    const hasCoupled = visible && state.view.own.some(s => s.id !== primary.id && s.alive && s.inventory.length && regroupEligibility(primary, s).ready);
    const fleetOpen = !!$("moduleTopology")?.open;
    const otherDeckOpen = ["laserEngagement", "systemSettings", "damagePolicy", "advancedTasking"]
      .some(id => $(id)?.open);
    $("regroupClusters").hidden = !visible || otherDeckOpen || (!fleetOpen && !hasCoupled && !state.reconfigure.length);
    $("regroupLinks").hidden = !visible || otherDeckOpen;
    $("regroupDraft").hidden = !state.reconfigure.length || state.view.phase !== "planning";
    const plannerBody = $("planning")?.querySelector(".planner-body") || $("planning");
    const bannerParent = document.querySelector(".planner").hidden ? $("commitStrip") : plannerBody;
    if ($("regroupDraft").parentElement !== bannerParent) {
      if (bannerParent === plannerBody && $("draftDetails")?.parentElement === plannerBody)
        bannerParent.insertBefore($("regroupDraft"), $("draftDetails"));
      else bannerParent.append($("regroupDraft"));
    }
    $("regroupSummary").textContent = `${state.view.submitted ? "🔒 SEALED" : "△ DRAFT"} · ${state.reconfigure.map(regroupDescription).join(" / ")}`;
    UI.controlAvailability($("undoRegroup"), [state.view.submitted && "Orders are sealed at this boundary.",
      state.busy && "Wait for the current request to finish.", !state.regroupUndo.length && "No regroup change to undo."].filter(Boolean));
    if (!visible) return;
    const ships = regroupShips().filter(s => s.inventory.length && (s.id === primary.id || s.draft || regroupEligibility(primary, s).ready));
    regroupEditor.render({ ships: ships.map(s => ({ ...s, disabled: !s.editable || state.reconfigure.some(op => op.kind === "dock" && [op.shipId, op.targetId].includes(s.id)),
      description: "Drag modules between ready partners or to Split. Space picks up; arrows or Tab choose; Enter drops; Escape cancels.",
      readiness: s.draft && !s.editable ? "△ New hull · coasts after seal" : "",
      link: s.id !== primary.id && regroupEligibility(primary, s).ready ? `${s.name} · ${regroupEligibility(primary, s).text}` : null })),
      selectedId: primary.id, disabled: state.view.submitted || state.busy });
    $("regroupLinks").innerHTML = state.view.own.filter(s => s.id !== primary.id && s.alive && s.inventory.length &&
      s.layer === primary.layer && (regroupEligibility(primary, s).ready || Math.hypot(s.x - primary.x, s.y - primary.y) <= state.view.rules.dockRange * 10))
      .filter(s => !regroupEligibility(primary, s).ready)
      .map(s => { const e = regroupEligibility(primary, s); return `<button type="button" data-regroup-link="${esc(s.id)}" class="regroup-link ineligible" title="${esc(e.text)}" aria-label="${esc(s.name)}">${esc(s.name)}</button>`; }).join("");
    for (const el of $("regroupLinks").querySelectorAll("[data-regroup-link]"))
      UI.controlAvailability(el, regroupEligibility(primary, state.view.own.find(s => s.id === el.dataset.regroupLink)).reasons);
  }
  let dockTimer, calloutDrag = null, calloutPointer = false;
  const calloutKey = id => `cbeams-callout:${state.view.matchId}:${state.view.side}:${id}`;
  function calloutAnchor(ship, t) {
    return t.point(ship);
  }
  function calloutLocked(allowHover = true) {
    return calloutDrag || calloutPointer || arcDrag || state.modulePickup || state.dockPicking ||
      drag && (drag.snapshot || drag.parameterSnapshot || drag.meetupSnapshot || drag.hit?.kind === "burn") ||
      document.querySelector(".planner").contains(document.activeElement) ||
      (allowHover && document.querySelector(".planner").matches(":hover")) ||
      $("flightPrecisionDialog").open || $("regroupClusters").classList.contains("carrying");
  }
  function settleCallout() {
    clearTimeout(dockTimer);
    dockTimer = setTimeout(() => {
      if (!state.plannerPlacement) return;
      state.plannerPlacement.redock = !state.plannerPlacement.manual;
      if (!calloutLocked(document.activeElement !== canvas)) draw();
    }, 200);
  }
  function redockCallout(cycle = false) {
    const p = state.plannerPlacement; if (!p) return;
    try { sessionStorage.removeItem(calloutKey(p.shipId)); }
    catch { showError({ message: "Callout position could not be reset in this browser session. Automatic docking is active for this view." }); }
    p.manual = false; p.cycle = cycle ? (p.cycle || 0) + 1 : 0; p.redock = true;
    positionCallout(transform(), true); draw();
  }
  function positionCallout(t, explicit = false) {
    explicit ||= !!state.calloutReanchor; state.calloutReanchor = false;
    const planner = document.querySelector(".planner");
    const ship = state.view.own.find(s => state.selected.has(s.id));
    if (state.view.phase !== "planning" || planner.hidden || !ship) {
      state.plannerPlacement = null; $("selectionLocator").hidden = true;
      planner.style.left = ""; planner.style.top = ""; planner.style.maxHeight = ""; return;
    }
    const q = calloutAnchor(ship, t), key = `${state.view.matchId}:${[...state.selected].sort().join("|")}`;
    const locator = $("selectionLocator");
    locator.hidden = !(q.x < 0 || q.x > t.width || q.y < 0 || q.y > t.height ||
      !local(ship) || document.activeElement === locator);
    locator.querySelector("span").textContent = `Focus ${ship.name} · L${ship.layer ?? 0}`;
    locator.setAttribute("aria-label", `Centre ${ship.name}, layer ${ship.layer ?? 0}, without changing zoom`);
    locator.title = `Selected ship is off-screen. Click to centre ${ship.name} (L${ship.layer ?? 0}) without changing zoom.`;
    const camera = [state.camera.x, state.camera.y, state.camera.radius, state.layer, t.width, t.height].join(":");
    let p = state.plannerPlacement;
    const changed = !p || p.key !== key;
    if (changed) {
      let offset;
      try { offset = JSON.parse(sessionStorage.getItem(calloutKey(ship.id))); } catch { /* Optional local layout, not game state. */ }
      p = state.plannerPlacement = { key, shipId: ship.id, manual: Number.isFinite(offset?.dx) && Number.isFinite(offset?.dy),
        dx: offset?.dx, dy: offset?.dy, redock: true, cycle: 0 };
    }
    const cameraChanged = p.camera !== camera;
    if (explicit && !p.manual) p.redock = true;
    const locked = !explicit && !changed && calloutLocked(!(cameraChanged && document.activeElement === canvas));
    const map = canvas.getBoundingClientRect(), width = planner.offsetWidth,
      hulls = state.markers.filter(m => m.kind === "ship" && state.selected.has(m.id)),
      blocked = height => hulls.some(h => {
        const r = UI.selectionHullRect(h);
        return p.x < r.right && p.x + width > r.left && p.y < r.bottom && p.y + height > r.top;
      });
      const bodyEl = $("planning")?.querySelector(".planner-body");
      const naturalHeight = planner.offsetHeight + (bodyEl ? Math.max(0, bodyEl.scrollHeight - bodyEl.clientHeight) : 0);
      const commitCeil = [$("commitStrip"), $("error")].filter(el => el && !el.hidden && el.getClientRects().length)
        .reduce((min, el) => Math.min(min, el.getBoundingClientRect().top - map.top - 14), t.height - 12);
      const dockViewport = { width: t.width, height: Math.max(240, Math.min(t.height, commitCeil + 12)) };
      let height = Math.min(dockViewport.height - 88, Math.max(planner.offsetHeight, planner.scrollHeight + 1, naturalHeight + 1)), limited = false;
    if (!locked && (changed && p.manual || !changed && (cameraChanged || explicit))) {
      p.x = q.x + p.dx; p.y = q.y + p.dy;
    }
    if (!locked && Number.isFinite(p.x)) {
      p.x = Math.max(8, Math.min(t.width - width - 8, p.x));
      if (changed || cameraChanged || explicit) p.y = Math.max(76, Math.min(dockViewport.height - height - 12, p.y));
      else p.y = Math.max(76, Math.min(dockViewport.height - 260, p.y));
    }
    const visibleHeight = Math.min(planner.offsetHeight, t.height - p.y - 12);
    const unsafe = !changed && !(locked && cameraChanged) && blocked(visibleHeight);
    const coversArc = (left, top, h) => arcClearance.some(({ x, y, clearance: c }) =>
      x + c > left && x - c < left + width && y + c > top && y - c < top + h);
    const needInitialDock = !locked && (changed || p.redock || (cameraChanged && coversArc(p.x, p.y, visibleHeight))) && !p.manual;
    if (needInitialDock || unsafe) {
      const obstacles = [...document.querySelectorAll(".layer-stack,.mapTools,.corner-controls,#status,#error,#commitStrip,#timeScrubber,#targetParameter,#meetupEditor,#objectiveInstrument,#extractionAlert")]
        .filter(el => !el.hidden && el.getClientRects().length).map(el => {
          const r = el.getBoundingClientRect();
          return { left: r.left - map.left, top: r.top - map.top, right: r.right - map.left, bottom: r.bottom - map.top };
        });
      const segments = [], nearSegments = [];
      for (const points of timePaths().map(path => path.points || [])
        .concat(displayShips().map(s => s.trail || []))) {
        for (let i = 1; i < points.length; i++) {
          const a = points[i - 1], b = points[i];
          if (local(a) && local(b) && (a.segment ?? 0) === (b.segment ?? 0)) segments.push([t.point(a), t.point(b)]);
        }
      }
      for (const path of timePaths().filter(path => state.selected.has(path.id))) {
        let remaining = 200;
        for (let i = 1; i < (path.points || []).length && remaining > 0; i++) {
          const a = path.points[i - 1], b = path.points[i];
          if (!local(a) || !local(b) || (a.segment ?? 0) !== (b.segment ?? 0)) continue;
          const start = t.point(a), end = t.point(b), length = Math.hypot(end.x - start.x, end.y - start.y);
          const f = length ? Math.min(1, remaining / length) : 1;
          nearSegments.push([start, { x: start.x + (end.x - start.x) * f, y: start.y + (end.y - start.y) * f }]);
          remaining -= length;
        }
      }
      const handles = state.markers.filter(m => ["leg-start", "leg-vector", "leg-end", "burn", "target-handle"].includes(m.kind));
      const vectors = handles.filter(m => ["leg-vector", "burn"].includes(m.kind));
      for (const m of handles) if (m.origin) { segments.push([m.origin, m]); nearSegments.push([m.origin, m]); }
      const velocity = rotateView({ x: ship.vx, y: ship.vy }), speed = Math.hypot(velocity.x, velocity.y);
      const direction = speed ? { x: velocity.x / speed, y: -velocity.y / speed } : null;
      if (direction) nearSegments.push([q, { x: q.x + direction.x * 200, y: q.y + direction.y * 200 }]);
      const anchorOnScreen = q.x >= 0 && q.x <= t.width && q.y >= 0 && q.y <= t.height;
      const sceneObstacles = anchorOnScreen && !(p.cycle > 0) ? [
        ...obstacles,
        ...state.markers.filter(m => m.kind === "ship" && !state.selected.has(m.id))
          .map(m => ({ left: m.x - 28, top: m.y - 24, right: m.x + 28, bottom: m.y + 24 })),
        ...state.markers.filter(m => m.kind === "body")
          .map(m => { const pad = Math.max(22, (m.radius || 10) + 16); return { left: m.x - pad, top: m.y - pad, right: m.x + pad, bottom: m.y + pad }; }),
      ] : obstacles;
      const geometry = { anchor: q, width, height, viewport: dockViewport, obstacles, segments, nearSegments, hulls,
        points: [q, ...displayShips().map(t.point), ...handles, ...arcClearance,
          ...vectors.map(m => ({ ...m.origin, clearance: 155 })),
          ...state.markers.filter(m => ["gateway", "body", "contact", "cargo", "relic", "edge-relic"].includes(m.kind))],
        cycle: p.cycle, direction,
        separation: vectors.some(m => Math.hypot(m.origin.x - q.x, m.origin.y - q.y) < 200) ? 166 : 40 };
      let position = UI.dockCallout({ ...geometry, obstacles: sceneObstacles }) || UI.dockCallout(geometry);
      if (position && coversArc(position.x, position.y, height)) {
        const separation = Math.max(geometry.separation,
          ...arcClearance.map(m => Math.min(180, Math.hypot(m.x - q.x, m.y - q.y) + m.clearance + 4)));
        const clearer = UI.dockCallout({ ...geometry, obstacles: sceneObstacles, separation }) || UI.dockCallout({ ...geometry, separation });
        if (clearer && !coversArc(clearer.x, clearer.y, height)) position = clearer;
      }
      while (!position && height > 32) {
        limited = true; height = Math.max(32, height - 80); geometry.height = height; position = UI.dockCallout(geometry);
      }
      if (!position) throw new Error("Selected hulls leave no safe callout placement.");
      // Reserve headroom below the panel when initially docking on-screen so switching to taller tabs never jumps top or scrolls needlessly.
      if (anchorOnScreen && !p.cycle && !limited && position.y > 76) {
        const mod = ship.modules || {};
        const sysCount = (mod.sensor > 0 ? 1 : 0) + (mod.shield > 0 ? 1 : 0) + (mod.deceiver > 0 ? 1 : 0);
        const reserves = mod.deceiver > 0 || sysCount >= 3 ? [880, 740, 620, 520] : [620, 540, 514];
        const selectedForecast = [];
        for (const path of state.paths) {
          if (!state.selected.has(path.id)) continue;
          const pts = path.points || [];
          for (let i = 1; i < pts.length; i++) {
            const a = pts[i - 1], b = pts[i];
            if (local(a) && local(b) && (a.segment ?? 0) === (b.segment ?? 0)) selectedForecast.push([t.point(a), t.point(b)]);
          }
        }
        for (const reserve of reserves) {
          const headroomY = Math.max(76, Math.min(position.y, dockViewport.height - Math.max(height, reserve) - 12));
          if (headroomY >= position.y) continue;
          const xs = [position.x];
          if (selectedForecast.length) {
            const rightX = Math.min(dockViewport.width - width - 8, position.x + 200);
            const leftX = Math.max(8, position.x - 200);
            if (rightX !== position.x) xs.push(rightX);
            if (leftX !== position.x) xs.push(leftX);
          }
          let placed = null;
          for (const cx of xs) {
            const hitsHull = hulls.some(h => {
              const r = UI.selectionHullRect(h);
              return cx < r.right && cx + width > r.left && headroomY < r.bottom && headroomY + height > r.top;
            });
            const hitsObstacle = sceneObstacles.some(o =>
              cx < o.right && cx + width > o.left && headroomY < o.bottom && headroomY + height > o.top);
            const candidateRect = { left: cx, top: headroomY, right: cx + width, bottom: headroomY + height };
            const hitsForecast = selectedForecast.some(([a, b]) => UI.segmentIntersectsRect(a, b, candidateRect, 14));
            if (!hitsHull && !hitsObstacle && !hitsForecast) { placed = { ...position, x: cx, y: headroomY }; break; }
          }
          if (placed) { position = placed; break; }
        }
      }
      Object.assign(p, position, { redock: false });
      if (!p.manual) Object.assign(p, { dx: position.x - q.x, dy: position.y - q.y });
    } else if (!locked && (changed || cameraChanged || explicit)) {
      p.x = q.x + p.dx; p.y = q.y + p.dy;
    }
    if (!locked || unsafe) {
      if (!p.manual && q.x < 0) p.x = 8;
      else if (!p.manual && q.x > t.width) p.x = t.width - width - 8;
      p.x = Math.max(8, Math.min(t.width - width - 8, p.x));
      if (changed || cameraChanged || explicit || unsafe || needInitialDock) {
        p.y = Math.max(76, Math.min(dockViewport.height - height - 12, p.y));
      } else {
        p.y = Math.max(76, Math.min(dockViewport.height - 260, p.y));
      }
      planner.style.left = `${p.x + map.left}px`; planner.style.top = `${p.y + map.top}px`;
      let cap = Math.min(limited ? height : Infinity, t.height - p.y - 12);
      for (const h of hulls) {
        const r = UI.selectionHullRect(h);
        if (p.x < r.right && p.x + width > r.left && r.top >= p.y) cap = Math.min(cap, r.top - p.y - 2);
      }
      for (const el of [$("timeScrubber"), $("commitStrip"), $("error")].filter(el => el && !el.hidden && el.getClientRects().length)) {
        const r = el.getBoundingClientRect();
        const overlaps = p.x + map.left < r.right && p.x + map.left + width > r.left;
        if ((overlaps || el.id === "commitStrip" || el.id === "error") && r.top - map.top >= p.y + 32)
          cap = Math.min(cap, r.top - map.top - p.y - 14);
      }
      planner.style.maxHeight = `${cap}px`;
    }
    if (cameraChanged && !changed) settleCallout();
    p.camera = camera;
    planner.dataset.docking = p.manual ? "manual" : "auto";
    if (arcButtons.size && !planner.hidden) {
      const pr = planner.getBoundingClientRect();
      for (const button of arcButtons.values()) {
        const br = button.getBoundingClientRect();
        button.hidden = br.left < pr.right + 2 && br.right > pr.left - 2 && br.top < pr.bottom + 2 && br.bottom > pr.top - 2;
      }
    }
    syncPlannerScroll();
  }
  function drawCalloutCue(t) {
    state.calloutLeader = null;
    const planner = document.querySelector(".planner"), ship = state.view.own.find(s => state.selected.has(s.id));
    if (!state.plannerPlacement || !ship || getComputedStyle(planner).visibility !== "visible") return;
    const q = calloutAnchor(ship, t), map = canvas.getBoundingClientRect(), r = planner.getBoundingClientRect(),
      rect = { left: r.left - map.left, right: r.right - map.left, top: r.top - map.top, bottom: r.bottom - map.top };
    const locator = $("selectionLocator"), button = locator.getBoundingClientRect();
    locator.querySelector("svg").style.transform = `rotate(${Math.atan2(q.y + map.top - button.top - button.height / 2,
      q.x + map.left - button.left - button.width / 2)}rad)`;
    if (q.x < 0 || q.x > t.width || q.y < 0 || q.y > t.height || !local(ship) ||
      drag && (drag.snapshot || drag.parameterSnapshot || drag.meetupSnapshot || drag.hit?.kind === "burn")) return;
    const tether = UI.calloutTether(rect, q);
    if (!tether) return;
    state.calloutLeader = tether;
    ctx.save(); ctx.shadowBlur = 0; ctx.strokeStyle = "#00e5ff66"; ctx.lineWidth = 1; ctx.setLineDash([]);
    ctx.beginPath(); ctx.moveTo(tether.from.x, tether.from.y); ctx.lineTo(tether.to.x, tether.to.y); ctx.stroke(); ctx.restore();
  }
  function syncPlannerScroll() {
    const bodyEl = $("planning")?.querySelector(".planner-body"), cue = $("plannerScrollCue");
    if (!bodyEl || !cue) return;
    const more = bodyEl.scrollHeight - bodyEl.clientHeight - bodyEl.scrollTop > 4;
    cue.hidden = !more;
  }
  const plannerBodyEl = $("planning")?.querySelector(".planner-body");
  if (plannerBodyEl) {
    plannerBodyEl.addEventListener("scroll", syncPlannerScroll, { passive: true });
    if (typeof ResizeObserver === "function") new ResizeObserver(syncPlannerScroll).observe(plannerBodyEl);
  }
  if ($("plannerScrollCue")) $("plannerScrollCue").onclick = () => {
    const bodyEl = $("planning")?.querySelector(".planner-body");
    if (bodyEl) bodyEl.scrollBy({ top: 180, behavior: "smooth" });
  };
  function centreSelectedHull() {
    const ship = state.view?.own.find(s => state.selected.has(s.id)); if (!ship) return;
    const radius = state.camera.radius;
    setLayer(ship.layer ?? 0);
    state.camera.radius = radius; state.follow = null;
    if (document.activeElement === $("selectionLocator")) $("selectionLocator").blur();
    centerCamera(ship); draw();
  }
  $("selectionLocator").onclick = centreSelectedHull;
  $("selectionLocator").onblur = () => requestAnimationFrame(draw);
  $("redockSelection").addEventListener("focus", () => {
    if (!calloutPointer && !$("selectionLocator").hidden) centreSelectedHull();
  });
  function moveCallout(x, y, persist = true) {
    const p = state.plannerPlacement; if (!p) return;
    const planner = document.querySelector(".planner"), t = transform(), ship = state.view.own.find(s => s.id === p.shipId), q = calloutAnchor(ship, t),
      map = canvas.getBoundingClientRect();
    const position = UI.dockCallout({ anchor: q, width: planner.offsetWidth, height: planner.offsetHeight, viewport: t,
      hulls: state.markers.filter(m => m.kind === "ship" && state.selected.has(m.id)), preferred: { x, y } });
    if (!position) return;
    p.x = position.x; p.y = position.y;
    Object.assign(p, { dx: p.x - q.x, dy: p.y - q.y, manual: true, redock: false });
    planner.style.left = `${p.x + map.left}px`; planner.style.top = `${p.y + map.top}px`;
    planner.style.maxHeight = `${t.height - p.y - 12}px`;
    if (persist) {
      try { sessionStorage.setItem(calloutKey(p.shipId), JSON.stringify({ dx: p.dx, dy: p.dy })); }
      catch { showError({ message: "Callout moved, but its position could not be saved in this browser session. Re-dock or move it again after reload." }); }
    }
    draw();
  }
  $("selectionGrip").innerHTML = '<svg class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.45" aria-hidden="true"><path d="M8 5h2m4 0h2M8 12h2m4 0h2M8 19h2m4 0h2"/></svg>';
  $("selectionGrip").onpointerdown = e => {
    if (e.button !== 0 || !state.plannerPlacement) return;
    const p = state.plannerPlacement;
    calloutDrag = { x: e.clientX, y: e.clientY, before: { ...p } };
    e.currentTarget.setPointerCapture(e.pointerId); document.querySelector(".planner").classList.add("selection-moving");
    e.preventDefault();
  };
  $("selectionGrip").onpointermove = e => {
    if (calloutDrag) moveCallout(calloutDrag.before.x + e.clientX - calloutDrag.x, calloutDrag.before.y + e.clientY - calloutDrag.y, false);
  };
  function finishCalloutDrag(cancel = false) {
    if (!calloutDrag) return;
    const before = calloutDrag.before; calloutDrag = null;
    document.querySelector(".planner").classList.remove("selection-moving");
    if (cancel) {
      state.plannerPlacement = before;
      const planner = document.querySelector(".planner"), map = canvas.getBoundingClientRect();
      planner.style.left = `${before.x + map.left}px`; planner.style.top = `${before.y + map.top}px`;
      planner.style.maxHeight = `${transform().height - before.y - 12}px`; draw();
    } else { const p = state.plannerPlacement; moveCallout(p.x, p.y); }
  }
  $("selectionGrip").onpointerup = () => finishCalloutDrag();
  $("selectionGrip").onpointercancel = () => finishCalloutDrag(true);
  $("selectionGrip").onlostpointercapture = () => finishCalloutDrag(true);
  $("selectionGrip").onkeydown = e => {
    if (e.key === "Escape") { finishCalloutDrag(true); e.preventDefault(); return; }
    const p = state.plannerPlacement; if (!p || !e.key.startsWith("Arrow")) return;
    e.preventDefault(); moveCallout(p.x + (e.key === "ArrowRight" ? 16 : e.key === "ArrowLeft" ? -16 : 0),
      p.y + (e.key === "ArrowDown" ? 16 : e.key === "ArrowUp" ? -16 : 0));
  };
  $("redockSelection").onclick = () => redockCallout();
  document.querySelector(".planner").addEventListener("pointerdown", () => { calloutPointer = true; }, true);
  for (const event of ["pointerup", "pointercancel"]) document.addEventListener(event, () => { calloutPointer = false; }, true);
  document.querySelector(".planner").addEventListener("focusout", () => {
    requestAnimationFrame(() => { if (!calloutLocked() && state.plannerPlacement?.redock) draw(); });
  });
  document.querySelector(".planner").addEventListener("pointerleave", () => {
    requestAnimationFrame(() => { if (!calloutLocked() && state.plannerPlacement?.redock) draw(); });
  });
  function renderTopology(sealed) {
    const selectedShips = state.view.own.filter(s => state.selected.has(s.id));
    const primary = selectedShips.length === 1 ? selectedShips[0] : null;
    const ships = primary?.localFleet ? state.view.own.filter(s => s.alive && s.inventory.length &&
      s.localFleetId === primary.localFleet.id) : selectedShips;
    const source = state.moduleSelection.size && ships.find(s => s.id === state.moduleSource) || primary;
    $("physicalModules").innerHTML = ships.map(s => {
      const readiness = source?.localFleet?.members.find(m => m.shipId === s.id);
      const outgoing = state.reconfigure.filter(op => op.kind === "transfer" && op.shipId === s.id).reduce((n, op) => n + op.moduleIds.length, 0);
      const incoming = state.reconfigure.filter(op => op.kind === "transfer" && op.targetId === s.id).reduce((n, op) => n + op.moduleIds.length, 0);
      return `<section class="local-fleet-ship" data-fleet-ship="${esc(s.id)}">
        <div><strong>${esc(s.name)} <small>${esc(s.id)}</small></strong>
        ${primary?.localFleet && ships.length > 1 ? `<button type="button" data-transfer-target="${esc(s.id)}" ${sealed || !s.editable ? "disabled" : ""}
          title="Select modules, then choose this destination. Stages a sealed transfer; never executes immediately.">Transfer here</button>
          <small>${readiness ? `${esc(readiness.status)} · ${number(readiness.distance)} km / ${number(readiness.relativeSpeed)} km/s · ${number(readiness.dwell)}/10 s` : "Source physical ship"}</small>` : ""}
        ${outgoing || incoming ? `<small>DRAFT ${outgoing ? `−${outgoing}` : ""}${incoming ? ` +${incoming}` : ""} modules · pending seal</small>` : ""}</div>
        <div class="local-fleet-inventory">${s.inventory.map(m =>
      `<button type="button" data-module-id="${esc(m.id)}" class="${m.hp <= 0 ? "destroyed" : m.hp < m.maxHp ? "damaged" : ""}" aria-pressed="${state.moduleSelection.has(m.id)}" ${sealed || !s.editable ? "disabled" : ""}
        title="${esc(m.id)} · HP ${m.hp}/${m.maxHp}${m.hp <= 0 ? " · DESTROYED" : ""} · ${m.cargo ? "LOADED" : "physical inventory"}${m.mission ? ` · ${esc(m.mission.mode)} / ${m.mission.enabled === false ? "OFF" : "enabled"}${m.type === "shield" ? ` · bank ${number(m.shieldCharge ?? 0)}` : ""}` : ""}${m.type === "shield" && Number.isFinite(m.lastHit) && m.lastHit > -1e9 && Number.isFinite(state.view.rules?.shieldCooldown) ? ` · recharge resumes at t=${number(m.lastHit + state.view.rules.shieldCooldown)} (${number(state.view.rules.shieldCooldown)} s after last hit)` : ""}${m.captureState ? ` · capture ${esc(m.captureState.flight?.bodyId || m.captureState.flight?.cargoId || m.captureState.extraction?.bodyId || "")} / ${esc(m.captureState.extraction?.status || "waiting")}` : ""}">${UI.icon(m.type)}${m.cargo ? UI.icon("capture") : ""}<small>${number(m.hp)}${m.cargo ? " / cargo" : ""}</small></button>`).join("")}</div></section>`;
    }).join("");
    renderTopologyActions(sealed);
  }
  function renderTopologyActions(sealed) {
    const ships = state.view.own.filter(s => state.selected.has(s.id)), ship = ships.length === 1 ? ships[0] : null;
    const selected = ship?.inventory.filter(m => state.moduleSelection.has(m.id)) || [];
    $("separateModules").disabled = sealed || !ship?.editable || !selected.length || selected.length === ship.inventory.length;
    $("dockModules").disabled = sealed || !ship?.editable;
    $("rendezvousModules").disabled = sealed || !ship?.editable;
    const dockOp = state.reconfigure.find(op => op.kind === "dock" && (op.shipId === ship?.id ||
      state.reconfigure.some(q => q.kind === "separate" && q.shipId === ship?.id && q.childId === op.shipId)));
    const gesture = state.modulePickup || state.dockPicking;
    $("cancelDock").hidden = !gesture && !dockOp && !ship?.docking;
    $("cancelDock").disabled = sealed || !ship?.editable;
    $("cancelDock").setAttribute("aria-label", gesture ? "Cancel module pickup or docking target choice" : dockOp ? "Undo draft docking" : "Cancel docking");
    $("cancelDock").title = gesture ? "Cancel pickup / target choice (Escape). No order is queued." :
      dockOp ? "Undo this draft docking; any drafted separation remains." : "Queue cancellation of standing docking; restore standing flight.";
    $("cancelDock").dataset.tip = $("cancelDock").title;
    $("separateModules").title = !selected.length ? "Select module bubbles first; Space picks up, Enter separates. Drag onto empty map space to separate at the parent pose." :
      selected.length === ship?.inventory.length ? "Leave at least one physical module in the parent; choose fewer bubbles." :
      "Separate selected modules (Enter after Space pickup). Same pose/velocity; child coasts. No impulse or teleport.";
    $("dockModules").title = "Explicit physical dock / merge hardware into one ship. Choose a friendly map target, or use arrow keys then Enter. Selected modules detach first. ≤1 km and ≤0.1 km/s for 10 s.";
    for (const id of ["separateModules", "dockModules"]) $(id).dataset.tip = $(id).title;
    $("dockModules").setAttribute("aria-pressed", state.dockPicking);
    $("rendezvousModules").setAttribute("aria-pressed", state.dockPicking && state.dockMode === "rendezvous");
    const docking = ship?.docking || state.paths.find(p => p.id === (dockOp?.shipId || ship?.id))?.docking;
    $("dockTelemetry").textContent = docking ? `${ship?.docking ? "" : "DRAFT · "}${docking.status}: ${number(docking.distance)} km / ${number(docking.relativeSpeed)} km/s · ${number(docking.dwell)} / 10 s${docking.reason ? " · " + docking.reason : ""}` : "";
    $("dockTelemetry").hidden = !docking;
    $("topologyHint").hidden = !gesture;
    $("topologyHint").dataset.tip = gesture ? `${state.dockPicking ?
      state.dockMode === "rendezvous" ? "Choose a friendly ship to match velocity; keep separate hulls." : "Choose a friendly ship to physically merge." :
      "Empty map: separate; ready fleet member: stage transfer."} ←/→ choose · Enter confirm · Esc cancel.${state.dockTarget ? " Target: " + state.dockTarget : ""}` : "";
    $("topologyHint").textContent = gesture ? `${state.dockPicking ?
      state.dockMode === "rendezvous" ? "Rendezvous target" : "Dock target" : "Module pickup"}${state.dockTarget ?
        " · " + (state.view.own.find(s => s.id === state.dockTarget)?.name || state.dockTarget) : ""}` : "";
    syncSelectionAvailability();
  }
  function queueTopology(targetId) {
    const ship = state.modulePickup && !state.dockPicking ?
      state.view.own.find(s => s.id === state.moduleSource) : state.view.own.find(s => state.selected.has(s.id));
    if (!ship || state.view.submitted || state.busy) return;
    if (state.dockPicking && state.dockMode === "rendezvous") {
      if (!targetId || targetId === ship.id) { showError({ message: "Choose another friendly ship." }); return; }
      const flight = { mode: "rendezvous", shipId: targetId };
      let group = state.groups.find(g => g.shipIds.length === 1 && g.shipIds[0] === ship.id);
      if (!group) { group = { shipIds: [ship.id] }; state.groups.push(group); }
      group.flight = flight;
      state.modulePickup = state.dockPicking = false; state.dockTarget = null;
      state.previewVersion++; state.previewing = true; previewDraft(); render(); return;
    }
    if (state.modulePickup && !state.dockPicking && targetId) { stageTransfer(targetId); return; }
    const ids = ship.inventory.filter(m => state.moduleSelection.has(m.id)).map(m => m.id);
    let sourceId = ship.id;
    if (!targetId || ids.length && ids.length < ship.inventory.length) {
      let n = 1, childId;
      do { childId = `${state.view.side}-ui-detached-${n++}`; } while (state.view.own.some(s => s.id === childId) || state.reconfigure.some(op => op.childId === childId));
      state.reconfigure.push({ kind: "separate", shipId: ship.id, moduleIds: ids, childId });
      sourceId = childId;
    }
    if (targetId) state.reconfigure.push({ kind: "dock", shipId: sourceId, targetId });
    state.modulePickup = state.dockPicking = false; state.dockTarget = null;
    state.previewVersion++; state.previewing = true; previewDraft(); render();
  }
  function stageTransfer(targetId) {
    const source = state.view.own.find(s => s.id === state.moduleSource) ||
      state.view.own.find(s => state.selected.has(s.id));
    const target = state.view.own.find(s => s.id === targetId);
    if (!source || !target || state.view.submitted || state.busy) return;
    const ids = source.inventory.filter(m => state.moduleSelection.has(m.id)).map(m => m.id);
    const readiness = source.localFleet?.members.find(m => m.shipId === target.id);
    if (!ids.length || !readiness?.ready || !source.editable || !target.editable) {
      showError({ message: !ids.length ? "Select source modules first." :
        `Transfer unavailable: ${readiness?.status || "not in the same local fleet"}. Rendezvous / match velocity, then wait for 10 s coupling.` });
      state.modulePickup = false; renderTopologyActions(state.view.submitted || state.busy); return;
    }
    state.reconfigure.push({ kind: "transfer", shipId: source.id, targetId: target.id, moduleIds: ids });
    state.moduleSelection.clear(); state.modulePickup = false; state.dockTarget = null;
    state.previewVersion++; state.previewing = true; previewDraft(); render();
  }
  function moduleSource(id) {
    const source = state.view.own.find(s => s.inventory.some(m => m.id === id));
    if (source && state.moduleSource !== source.id) { state.moduleSelection.clear(); state.moduleSource = source.id; }
  }
  UI.moduleGesture($("physicalModules"), {
    select(id) { moduleSource(id); state.moduleSelection.has(id) ? state.moduleSelection.delete(id) : state.moduleSelection.add(id); render(); },
    pick(id) { moduleSource(id); state.moduleSelection.add(id); state.modulePickup = true; renderTopologyActions(state.view.submitted || state.busy); canvas.focus({ preventScroll: true }); },
    drop(event) {
      const marker = event ? hit(event) : null;
      const fleetTarget = event && document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-fleet-ship]");
      if (fleetTarget) { stageTransfer(fleetTarget.dataset.fleetShip); return; }
      if (event && !canvas.contains(document.elementFromPoint(event.clientX, event.clientY))) { state.modulePickup = false; renderTopologyActions(state.view.submitted || state.busy); return; }
      queueTopology(marker?.kind === "ship" ? marker.id : state.dockTarget);
    },
    cancel() { state.modulePickup = state.dockPicking = false; state.dockTarget = null; render(); }
  });
  $("physicalModules").addEventListener("click", event => {
    const target = event.target.closest("[data-transfer-target]");
    if (target) stageTransfer(target.dataset.transferTarget);
  });
  $("physicalModules").addEventListener("keydown", event => {
    const target = event.target.closest("[data-transfer-target]");
    if (target && ["Enter", " "].includes(event.key)) {
      event.preventDefault(); event.stopPropagation(); stageTransfer(target.dataset.transferTarget);
    }
  }, true);
  $("separateModules").innerHTML = UI.icon("separate");
  $("dockModules").innerHTML = UI.icon("dock");
  $("cancelDock").innerHTML = UI.icon("close");
  $("separateModules").onclick = () => queueTopology();
  $("dockModules").onclick = () => { state.dockMode = "dock"; state.dockPicking = true; render(); canvas.focus({ preventScroll: true }); };
  $("rendezvousModules").onclick = () => { state.dockMode = "rendezvous"; state.dockPicking = true; render(); canvas.focus({ preventScroll: true }); };
  $("cancelDock").onclick = () => {
    if (state.modulePickup || state.dockPicking) { state.modulePickup = state.dockPicking = false; state.dockTarget = null; render(); return; }
    const shipId = [...state.selected][0];
    const children = state.reconfigure.filter(op => op.kind === "separate" && op.shipId === shipId).map(op => op.childId);
    const draftDock = state.reconfigure.some(op => op.kind === "dock" && (op.shipId === shipId || children.includes(op.shipId)));
    if (draftDock) state.reconfigure = state.reconfigure.filter(op => op.kind !== "dock" || op.shipId !== shipId && !children.includes(op.shipId));
    else state.reconfigure.push({ kind: "cancel-dock", shipId });
    state.previewVersion++; state.previewing = true; previewDraft(); render();
  };
  function remainingLegs(ship, flight, draft) {
    if (flight.mode === "formation") return [{ mode: "coast" }];
    if (flight.mode !== "sequence") {
      const leg = structuredClone(flight); delete leg.startedAt;
      delete leg.fromLayer;
      if (leg.mode === "burn") {
        leg.duration = Math.max(0, leg.duration - (draft ? 0 : state.view.time - (flight.startedAt ?? state.view.time)));
        if (leg.duration < 0.05) return [{ mode: "coast" }];
      }
      if (!["burn", "coast", "escape"].includes(leg.mode)) leg.timeout = 21600;
      return [leg];
    }
    const p = draft ? null : ship.flightProgress;
    if (p?.status === "complete" && !["orbit", "rendezvous", "waypoint"].includes(flight.legs.at(-1).mode)) return [{ mode: "coast" }];
    const legs = structuredClone(flight.legs.slice(p?.index || 0)), elapsed = p ? state.view.time - p.startedAt : 0;
    const key = legs[0]?.timeout !== undefined ? "timeout" : "duration";
    if (legs[0]?.[key] !== undefined) legs[0][key] = Math.max(0.05, Math.round((legs[0][key] - elapsed) * 20) / 20);
    for (const leg of legs) delete leg.fromLayer;
    return legs;
  }
  function startPlot() {
    timeNow();
    const ship = editableSelection()[0];
    if (!ship || state.busy || state.view.submitted) return;
    if (state.plot?.shipId === ship.id) return;
    state.formation = null;
    if (!state.plot || state.plot.shipId !== ship.id) {
      const draft = state.groups.find(g => g.shipIds.includes(ship.id))?.flight;
      state.plot = { shipId: ship.id, shipIds: editableSelection().map(s => s.id), index: 0, legs: remainingLegs(ship, draft || ship.flight, !!draft),
        sourceOffset: draft ? 0 : ship.flightProgress?.index || 0 };
    }
    $("mission").value = "sequence"; state.targeting = false; render();
    standingPreview();
  }
  function queuePlot() {
    timeNow();
    if (state.plot.legs.length > state.view.rules.maxFlightLegs) {
      state.draftError = "At most sixteen flight legs. Remove a leg before adding another."; showError({ message: state.draftError }); return;
    }
    state.plot.sourceOffset = 0; $("mission").value = "sequence"; queueDraft();
  }
  // Conditional burnout risk for one more minute at full emergency power (own drive heat only).
  function minuteRisk(heat) {
    const e = state.view?.rules?.emergencyPower; if (!e || !(heat >= 0)) return 0;
    const k = e.hazardCoefficient / (3 * e.heatRate), next = heat + 60 * e.heatRate;
    return 1 - Math.exp(-k * (next ** 3 - heat ** 3));
  }
  function emergencyFactor(flight) { return flight?.emergencyPower ? state.view.rules?.emergencyPower?.multiplier ?? 1 : 1; }
  // Forecast heat for the selected path (assumes no burnout; risk is the plan's probability).
  function heatText(heat, legIndex) {
    const leg = legIndex === undefined ? heat : heat?.legs?.find(l => l.legIndex === legIndex) || heat;
    if (!leg || !(leg.peakHeat > 0)) return "";
    const risk = leg.burnoutProbability, pct = risk < .001 ? "<0.1" : number(risk * 100);
    return `heat ${leg.peakHeat.toFixed(2)} · burnout ${pct}% (~${leg.expectedBurnouts.toFixed(2)}/${heat.driveIds.length} drives) · forecast assumes no burnout`;
  }
  function selectedPath() {
    const id = state.plot?.shipId || [...state.selected][0];
    if (!changedCourses().has(id)) return state.standingPaths.find(p => p.id === id);
    if (!state.previewing && !state.invalidDrafts.has(id)) return state.paths.find(p => p.id === id);
  }
  function refreshFlightDraft() {
    timeNow(); state.previewVersion++; state.previewing = true; state.draftError = null;
    clearError(); render(); previewDraft();
  }
  function surfaceConsentControl(t) {
    const button = $("impactConsent"), path = selectedPath(), hit = path?.impact;
    if (state.view.rules?.version !== 21 || state.selected.size !== 1 || !hit || !local(path.points.at(-1)))
      return UI.impactConsentControl(button, {});
    const ship = state.view.own.find(s => s.id === path.id), plot = state.plot;
    const group = state.groups.find(g => g.shipIds.includes(path.id));
    const flight = group?.flight || ship?.flight;
    const leg = plot ? hit.legIndex === plot.index + (plot.sourceOffset || 0) && plot.legs[plot.index] :
      flight?.mode === "sequence" ? flight.legs[hit.legIndex] : flight;
    if (!ship || !["burn", "coast", "strike"].includes(leg?.mode)) return UI.impactConsentControl(button, {});
    const q = t.point(hit), map = canvas.getBoundingClientRect();
    if (q.x < 0 || q.x > t.width || q.y < 0 || q.y > t.height) return UI.impactConsentControl(button, {});
    const reasons = selectionAvailability([ship]);
    if (state.previewing) reasons.push("Waiting for updated surface geometry.");
    const body = state.view.bodies.find(b => b.id === hit.bodyId)?.name ?? hit.bodyId;
    return UI.impactConsentControl(button, { point: { x: map.left + q.x, y: map.top + q.y }, body,
      pressed: leg.impactBodyId === hit.bodyId, reasons,
      obstacles: [...document.querySelectorAll(".planner,.layer-stack,.mapTools,#commitStrip,#error")].map(e => e.getBoundingClientRect()),
      activate: () => {
        if (reasons.length) return;
        const change = l => { if (l.impactBodyId === hit.bodyId) delete l.impactBodyId; else l.impactBodyId = hit.bodyId; };
        if (plot) {
          change(leg); queuePlot(); return;
        }
        const next = structuredClone(flight);
        if (next.mode === "sequence") {
          if (!group?.flight) {
            next.legs = remainingLegs(ship, flight, false);
            change(next.legs[hit.legIndex - (ship.flightProgress?.index ?? 0)]);
          } else change(next.legs[hit.legIndex]);
        } else {
          if (!group?.flight && next.mode === "burn") {
            const remaining = remainingLegs(ship, flight, false)[0];
            Object.assign(next, remaining);
          }
          change(next);
        }
        delete next.startedAt; delete next.fromLayer;
        replaceFlights([ship.id], next);
        refreshFlightDraft();
      } });
  }
  function plotSchedule(path = selectedPath()) {
    let start = state.view.time;
    return (state.plot?.legs || []).map((leg, index) => {
      const end = Number.isFinite(start) ? leg.duration !== undefined ? start + leg.duration :
        path?.transitions?.find(t => t.index === index + state.plot.sourceOffset && t.time >= start)?.time ?? Infinity : Infinity;
      const item = { index, leg, start, end }; start = end; return item;
    });
  }
  function pointAtTime(path, time) {
    if (!path?.points.length) return null;
    const points = path.points;
    if (time <= points[0].time) return points[0];
    for (let i = 1; i < points.length; i++) if (points[i].time >= time) {
      if (Math.abs(points[i].time - time) < 1e-8) return points.findLast(p => Math.abs(p.time - time) < 1e-8);
      const a = points[i - 1], b = points[i], f = (time - a.time) / Math.max(1e-9, b.time - a.time);
      if ((a.layer ?? 0) !== (b.layer ?? 0) || (a.segment ?? 0) !== (b.segment ?? 0)) return time >= b.time ? b : a;
      return { time, layer: a.layer ?? 0, segment: a.segment ?? 0, x: a.x + f * (b.x - a.x), y: a.y + f * (b.y - a.y), vx: a.vx + f * (b.vx - a.vx), vy: a.vy + f * (b.vy - a.vy) };
    }
    return null;
  }
  function pathTime(x, y, path = selectedPath(), t = transform()) {
    if (!path) return null;
    let closest = null;
    for (let i = 1; i < path.points.length; i++) {
      if (!local(path.points[i]) || !local(path.points[i - 1]) || path.points[i].time <= path.points[i - 1].time ||
        (path.points[i].segment ?? 0) !== (path.points[i - 1].segment ?? 0)) continue;
      const a = t.point(path.points[i - 1]), b = t.point(path.points[i]), dx = b.x - a.x, dy = b.y - a.y;
      const length2 = dx * dx + dy * dy;
      if (length2 < 1e-9) continue;
      const f = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / length2));
      const distance = Math.hypot(x - a.x - f * dx, y - a.y - f * dy);
      if (!closest || distance < closest.distance) closest = { distance, time: path.points[i - 1].time + f * (path.points[i].time - path.points[i - 1].time) };
    }
    return closest;
  }
  function groupRendezvousBurnBlock(ships = editableSelection()) {
    if (ships.length < 2) return "";
    for (const ship of ships) {
      const draft = state.groups.find(g => g.flight && g.shipIds.includes(ship.id))?.flight;
      const flight = draft || ship.flight, progress = draft ? null : ship.flightProgress;
      if (["complete", "failed"].includes(progress?.status)) continue;
      const legs = flight.mode === "sequence" ? flight.legs.slice(progress?.index || 0) : [flight];
      for (const leg of legs) {
        if (leg.mode !== "rendezvous" || !leg.shipId || leg.shipId === ship.id) continue;
        const target = ships.find(s => s.id === leg.shipId);
        const arrived = !draft && flight === leg && ship.friendlyArrival?.shipId === leg.shipId &&
          ship.friendlyArrival.startedAt === leg.startedAt;
        if (target && !arrived) return `${ship.name} is approaching ${target.name}. A shared burn cannot wait for a friendly rendezvous. ` +
          "Seal the rendezvous first. Once together, select both ships, close the flight plot if open, then choose Burn.";
      }
    }
    return "";
  }
  function addBurn(time) {
    if (!canAddBurn()) return;
    const blocked = groupRendezvousBurnBlock();
    if (blocked) { showError({ message: blocked }); return; }
    startPlot(); if (!state.plot) return;
    const p = state.plot, ship = editableSelection()[0], duration = defaultBurnSpan, path = selectedPath(), schedule = plotSchedule(path);
    const selected = schedule[p.index], atCoastStart = time === undefined && selected.leg.mode === "coast";
    const insertAt = selected.index + (atCoastStart ? 0 : 1);
    const start = time ?? (atCoastStart ? selected.start : selected.end);
    if (time === undefined) {
      if (!Number.isFinite(start) && selected.leg.mode === "escape") {
        showError({ message: "Set an extraction duration before adding a burn after it." }); return;
      }
      if (Number.isFinite(start) && start > state.view.time + Number($("forecastHorizon").value)) {
        showError({ message: "Burn start is beyond the preview. Choose an earlier leg or extend the preview first." }); return;
      }
      if ((path?.impact && start >= path.impact.time) || insertAt + p.sourceOffset > (path?.failure?.legIndex ?? Infinity)) {
        showError({ message: "The forecast stops before this burn can start. Choose an earlier leg or fix the blocked route." }); return;
      }
    }
    const pose = pointAtTime(path, start) || ship;
    const vx = Number.isFinite(pose?.vx) ? pose.vx : ship.vx, vy = Number.isFinite(pose?.vy) ? pose.vy : ship.vy;
    const leg = { mode: "burn", heading: Math.atan2(vy, vx), power: 0.5, duration };
    const slot = time !== undefined ? schedule.find(s => s.start <= time && s.end > time) : null;
    if (time !== undefined && (!path || slot && !["burn", "coast"].includes(slot.leg.mode) ||
      !slot && (!Number.isFinite(schedule.at(-1)?.end) || !["burn", "coast"].includes(schedule.at(-1).leg.mode)))) {
      showError({ message: "Choose a forecast coast segment, or split the route with a timed coast leg." }); return;
    }
    if (slot?.leg.mode === "burn") { p.index = slot.index; locatePlotLeg(); return; }
    const legs = [...p.legs];
    let index;
    if (time === undefined) {
      index = insertAt;
      legs.splice(index, atCoastStart && selected.leg.duration === undefined ? 1 : 0, leg);
    } else if (slot?.leg.mode === "coast") {
      const before = Math.max(0, Math.round((time - slot.start) * 20) / 20), replacement = [];
      if (before) replacement.push({ mode: "coast", duration: before });
      replacement.push(leg);
      if (Number.isFinite(slot.end) && slot.end - slot.start - before >= .05)
        replacement.push({ mode: "coast", duration: slot.end - slot.start - before });
      legs.splice(slot.index, 1, ...replacement); index = slot.index + (before ? 1 : 0);
    } else {
      const gap = Math.round((time - schedule.at(-1).end) * 20) / 20;
      if (gap > 0) legs.push({ mode: "coast", duration: gap });
      index = legs.length; legs.push(leg);
    }
    if (legs.length > state.view.rules.maxFlightLegs) {
      showError({ message: "Remove a leg before adding another manoeuvre." }); return;
    }
    p.legs = legs; p.index = index;
    setLayer(plannedLayer()); extendPlotHorizon(plotSchedule(path)[index]);
    p.fitCoast = legs.length === 1;
    p.fitPending = true; queuePlot();
  }
  function burnPlanning() {
    return state.view?.phase === "planning" && !state.busy && !state.view.submitted &&
      !state.targeting && !state.modulePickup && !state.dockPicking && !state.strike?.open;
  }
  function canAddBurn() { return burnPlanning() && editableSelection().length > 0; }
  function burnPathHit(x, y, anyShip = false) {
    if (!burnPlanning() || state.mapEpoch !== null) return null;
    const t = transform(), point = path => {
      if (!path) return null;
      const near = pathTime(x, y, path, t);
      return near?.distance <= 12 && near.time < (path.impact?.time ?? Infinity) ? { ...near, shipId: path.id } : null;
    };
    if (!anyShip)
      return canAddBurn() && (display.overlays.paths || state.plot || $("mission").value === "burn") ? point(selectedPath()) : null;
    const ships = new Set(state.view.own.filter(s => s.alive && s.editable).map(s => s.id));
    const hits = timePaths().filter(p => ships.has(p.id) && visibleCourse(p)).map(point).filter(Boolean)
      .sort((a, b) => a.distance - b.distance);
    const [best, next] = hits;
    if (!next || next.distance - best.distance > 2) return best ?? null;
    const reference = state.plot?.shipId || [...state.selected][0];
    return hits.find(h => h.shipId === reference && h.distance - best.distance <= 2) ?? { ambiguous: true };
  }
  function placeRouteBurn(near) {
    if (near.ambiguous) {
      showError({ message: "Forecasts overlap here. Select the ship you want, or zoom in and click a separate segment." }); return;
    }
    const blocked = state.selected.has(near.shipId) && groupRendezvousBurnBlock();
    if (blocked) { showError({ message: blocked }); return; }
    if (near.shipId !== (state.plot?.shipId || [...state.selected][0])) choose(near.shipId, false, { keepLayer: true });
    addBurn(near.time);
  }
  function appendMission(mode) {
    if (mode === "burn") return addBurn();
    if (mode === "crash-translate") return openCrash();
    const p = state.plot, ship = editableSelection()[0];
    const before = { plot: structuredClone(p), draftError: state.draftError };
    const leg = mode === "coast" ? { mode, duration: 60 } :
      mode === "escape" ? { mode, heading: Math.atan2(ship.y, ship.x) } :
      mode === "waypoint" ? { mode, timeout: 21600, point: { x: ship.x, y: ship.y, vx: 0, vy: 0, layer: plannedLayer(p.legs.length) } } :
      mode === "translate" ? { mode, timeout: 21600, nodeId: "", toLayer: undefined } :
      mode === "intercept" ? { mode, timeout: 3600, contactId: $("contact").value, approachBearing: 0, range: 100, relativeSpeed: 0 } :
      mode === "strike" ? { mode, timeout: 3600, contactId: $("contact").value, horizon: Number($("interceptHorizon").value) } :
      { mode: mode === "rendezvous" ? "orbit" : mode, bodyId: state.view.relic.fix?.bodyId || $("destination").value, timeout: 21600 };
    if (mode === "capture" && !publicProfile() && state.view.relic.fix?.kind === "mobile") delete leg.bodyId;
    if (mode === "capture" && $("cargo").value) { delete leg.bodyId; leg.cargoId = $("cargo").value; }
    if (mode === "intercept" && $("interceptProfile").value !== "rendezvous") {
      delete leg.approachBearing; delete leg.relativeSpeed; leg.profile = $("interceptProfile").value;
      leg.range = Number($("interceptRange").value); leg.horizon = Number($("interceptHorizon").value);
      if (leg.profile === "combat-flyby") leg.opportunities = Number($("interceptOpportunities").value);
    }
    if (p.legs.at(-1)?.mode === "coast" && p.legs.at(-1).duration === undefined) p.legs.pop();
    if (p.legs.at(-1)?.mode === "escape" && p.legs.at(-1).duration === undefined) {
      showError({ message: "Set an extraction leg duration before appending another manoeuvre." }); return;
    }
    p.legs.push(leg); p.index = p.legs.length - 1;
    setLayer(plannedLayer(p.index));
    state.targeting = ["rendezvous", "intercept", "strike", "waypoint", "translate"].includes(mode);
    if (state.targeting) {
      setLayer(plannedLayer(p.index));
      state.targetSnapshot = before;
      state.draftError = "Choose the new leg's target on the map."; state.previewing = false; render();
    } else { p.fitPending = true; queuePlot(); }
  }
  function renderPlot() {
    const p = state.plot;
    $("trajectoryEditor").hidden = !p;
    if (!p) { setDurationError(""); return; }
    p.index = Math.max(0, Math.min(p.index, p.legs.length - 1));
    const leg = p.legs[p.index], ship = state.view.own.find(s => s.id === p.shipId);
    const disabled = state.busy || state.view.submitted || state.view.phase !== "planning" || !ship?.editable;
    const legShort = m => ({ burn: "Burn", coast: "Coast", orbit: "Orbit", rendezvous: "Orbit", intercept: "Intercept", strike: "Strike", capture: "Acquire", translate: "Transit", waypoint: "Point", escape: "Extract" }[m] || m);
    for (const [i, l] of p.legs.entries()) {
      let button = $("flightLegs").querySelector(`[data-leg="${i}"]`);
      if (!button) { button = document.createElement("button"); button.dataset.leg = i; $("flightLegs").append(button); }
      button.setAttribute("aria-label", `Leg ${i + 1}: ${l.mode}${l.emergencyPower ? ", emergency power" : ""}`);
      button.setAttribute("aria-pressed", String(i === p.index)); button.disabled = disabled;
      const suffix = l.mode !== "burn" && l.duration !== undefined ? `<span>${durationText(l.duration)}</span>` : l.timeout ? `<span title="Goal-gated arrival">· ${legShort(l.mode)}</span>` : `<span>· ${legShort(l.mode)}</span>`;
      const html = `${i + 1}${UI.icon(l.mode === "orbit" ? "rendezvous" : l.mode)}${suffix}${l.emergencyPower ? `<i class="leg-emergency">${UI.icon("emergency")}</i>` : ""}`;
      if (button.innerHTML !== html) button.innerHTML = html;
    }
    for (const button of $("flightLegs").querySelectorAll("[data-leg]")) if (Number(button.dataset.leg) >= p.legs.length) button.remove();
    const timed = leg && ["burn", "coast", "escape"].includes(leg.mode);
    $("legDurationLabel").hidden = !leg || !timed || leg.duration === undefined;
    $("legDurationName").textContent = `${leg?.mode === "burn" ? "Burn span" : leg?.mode === "escape" ? "Extraction span" : "Coast span"} (s)`;
    const duration = $("legDuration"), durationKey = `${p.shipId}:${p.index}:${leg?.mode}`;
    if (duration.dataset.leg !== durationKey || document.activeElement !== duration && duration.getAttribute("aria-invalid") !== "true") {
      duration.dataset.leg = durationKey; duration.value = leg?.duration ?? "";
      setDurationError("");
    }
    duration.min = leg?.mode === "burn" ? 0 : .05;
    duration.max = state.view.rules.maxFlightHorizon;
    const acceleration = plannedAcceleration(p.index) * (leg?.power ?? 1) * emergencyFactor(leg), scheduled = plotSchedule().find(s => s.index === p.index);
    const add = $("addBurn"), label = leg.mode === "coast" ?
      p.index === 0 ? "Add burn now" : `Add burn before leg ${p.index + 1}` :
      `Add burn after leg ${p.index + 1}`;
    const burnStart = (leg.mode === "coast" ? scheduled?.start : scheduled?.end) - state.view.time;
    const timing = Number.isFinite(burnStart) ? burnStart > 0 ? ` at +${number(burnStart)} s` : "" : " (conditional on the route)";
    const scope = p.shipIds.filter(id => state.selected.has(id)).length;
    const friendlyGoal = leg.mode === "rendezvous" && leg.shipId;
    const tip = `${label}${timing} · ${display.keys.burn.toUpperCase()}. Ctrl/Cmd-click a forecast coast to choose a different start.` +
      (friendlyGoal ? ` Only the approaching hull continues after this leg; it will not join the target's local fleet.` : "");
    if (add.dataset.tip !== tip) {
      add.setAttribute("aria-label", label); add.dataset.tip = tip;
      add.dispatchEvent(new CustomEvent("instrument-tooltip-sync", { bubbles: true, detail: add }));
    }
    $("flightReadout").classList.toggle("burn-measurements", leg?.mode === "burn");
    if (leg?.mode === "burn") {
      const measurements = [
        ["Start", `${Number.isFinite(scheduled?.start) ? "+" + number(scheduled.start - state.view.time) + " s" : "Goal"} · L${plannedLayer(p.index)}`],
        ["Thrust", `${number(leg.power * 100 * emergencyFactor(leg))}%`],
        ["Accel · km/s²", acceleration.toFixed(3)],
      ];
      if (drag?.snapshot || $("flightPrecisionDialog").open) measurements.push(["Course", `${number(degrees(leg.heading))}°`]);
      $("flightReadout").innerHTML = measurements.map(([label, value]) => `<span><span class="measurement-label">${label}</span><span class="measurement-value">${esc(value)}</span></span>`).join("");
    } else $("flightReadout").textContent = !leg ? "Precision" :
      `${leg.mode.toUpperCase()} · ${timed ? leg.duration === undefined ? "continuous" : durationText(leg.duration) :
        (state.view.bodies.find(b => b.id === leg.bodyId)?.name || state.view.own.find(s => s.id === leg.shipId)?.name ||
          humanContactName(leg.contactId) || leg.nodeId || "target") + " · L" + plannedLayer(p.index) + (leg.toLayer !== undefined ? " → L" + leg.toLayer : "") + " · ≤ " + durationText(leg.timeout)}`;
    $("flightReadout").dataset.tip = "Numerical precision. Delta-v is propulsive impulse; gravity and the speed limit also affect actual velocity.";
    const notes = [];
    if (state.targeting) $("flightReadout").dataset.tip += ` Choose ${["intercept", "strike"].includes(leg.mode) ? "a ranged contact" : leg.mode === "waypoint" ? "a position" : "a public body"} on the map.`;
    if (state.selected.size > 1) $("flightReadout").dataset.tip +=
      ` This plot edits ${scope} of ${state.selected.size} selected ships. Goal timing is per ship; map handles show ${ship.name}.`;
    $("flightReadout").dataset.tip += " Goals advance on arrival, not on a timer; ? marks conditional arrival. Drag diamond: start; arrow: thrust; round handle: duration. All own ships can be retasked; unchanged ships retain standing orders.";
    const path = selectedPath(), extraction = path?.extraction;
    if (extraction) notes.push(`Extraction ~+${number(extraction.time - state.view.time)} s${extraction.conditional ? " · conditional" : ""}`);
    const pairs = (state.groups.length ? state.coordination : state.standingCoordination)
      .filter(pair => pair.shipIds.every(id => state.selected.has(id)));
    if (pairs.length) {
      notes.push(`Separation ≤${number(Math.max(...pairs.map(p => p.finalSeparation)))} km`);
      $("flightReadout").dataset.tip += ` Separation is forecast geometry at the preview horizon, not defensive coverage; laser distance ${number(state.view.rules.engagementRange)} km.`;
    }
    const coverage = plotCoverage(path, scheduled);
    if (groupRendezvousBurnBlock()) notes.push("Shared burn unavailable · friendly rendezvous pending");
    if (coverage) notes.push(coverage);
    const note = state.targeting && leg ? leg.mode === "translate" ?
      `Choose an L${plannedLayer(p.index)} gateway for leg ${p.index + 1} on the map` :
      `Choose ${["intercept", "strike"].includes(leg.mode) ? "a delivered ranged contact" : leg.mode === "waypoint" ? "a position" : "a public body"} on the map. Escape cancels.` :
      notes.join(" · ");
    if ($("plotNote").textContent !== note) $("plotNote").textContent = note;
    $("plotNote").hidden = !note;
    $("plotNote").classList.toggle("warn", !state.targeting && /not reached|stops at|beyond preview|unavailable|correct draft/i.test(note));
    $("trajectoryEditor").querySelectorAll("button,input,select").forEach(el => { el.disabled = disabled; });
    $("deleteLeg").disabled = disabled || !leg;
    syncSelectionAvailability();
  }
  function plotCoverage(path, scheduled) {
    const p = state.plot;
    if (!scheduled || state.targeting) return "";
    const label = `Leg ${scheduled.index + 1}`;
    if (state.invalidDrafts.has(p.shipId)) return `${label} · correct draft to preview`;
    const staged = changedCourses().has(p.shipId);
    if ((staged && state.previewing) || (p.fitPending && !path)) return `${label} · preview updating`;
    if (!path) return `${label} · preview unavailable`;
    const end = path.points.at(-1)?.time;
    if (!Number.isFinite(end)) return `${label} · preview samples pending`;
    if (plotLegStart(path, scheduled) &&
      (scheduled.leg.mode !== "burn" || end >= scheduled.end)) return "";
    if (path.impact || path.failure) return `${label} · forecast stops at +${number(end - state.view.time)} s (${path.impact ? "surface impact" : "route blocked"})`;
    if (p.fitPending) return `${label} · preview updating`;
    if (!Number.isFinite(scheduled.start)) return `${label} · prior goal not reached in preview`;
    return `${label} · beyond preview (+${number(end - state.view.time)} s checked)`;
  }
  function plotLegStart(path, item) {
    const failedLeg = path?.failure?.legIndex ?? path?.impact?.legIndex;
    if (!item || item.index + state.plot.sourceOffset > (failedLeg ?? Infinity) ||
      item.start >= (path?.impact?.time ?? Infinity)) return null;
    return pointAtTime(path, item.start);
  }
  function precisionFields() {
    const leg = state.plot?.legs[state.plot.index]; if (!leg) return;
    $("legTitle").textContent = `Leg ${state.plot.index + 1} / ${leg.mode}`;
    const fields = [];
    const add = (key, label, value, step = "any") => fields.push(`<label>${label}<input data-leg-field="${key}" type="number" step="${step}" value="${value ?? ""}"></label>`);
    if (["burn", "escape"].includes(leg.mode)) add("heading", "Heading (deg)", degrees(leg.heading));
    if (leg.mode === "burn") add("power", "Thrust (0-1)", leg.power, 0.05);
    if (["burn", "coast", "escape"].includes(leg.mode)) add("duration", "Duration (s)", leg.duration, 0.05);
    else add("timeout", "Goal timeout (s)", leg.timeout, 0.05);
    if (["orbit", "rendezvous"].includes(leg.mode)) {
      if (!leg.shipId) {
        add("altitude", "Altitude (km)", leg.altitude ?? 80); add("direction", "Direction (-1 / +1)", leg.direction ?? 1);
        add("arrivalAngle", `Arrival phase (deg, ${leg.hold === "station" ? "required" : "optional"})`,
          leg.arrivalAngle === undefined ? "" : degrees(leg.arrivalAngle));
      }
    }
    if (leg.mode === "intercept" && !["least-time", "combat-flyby"].includes(leg.profile)) {
      add("approachBearing", "Approach bearing (deg)", degrees(leg.approachBearing ?? 0));
      add("range", "Arrival range (km)", leg.range ?? 100); add("relativeSpeed", "Inward relative speed (km/s)", leg.relativeSpeed ?? 0);
    }
    if (leg.mode === "intercept" && ["least-time", "combat-flyby"].includes(leg.profile)) {
      add("range", "Range (km)", leg.range ?? 2000); add("horizon", "Search horizon (s)", leg.horizon ?? 21600);
      if (leg.profile === "combat-flyby") add("opportunities", "Scheduled cadence opportunities (not shots)", leg.opportunities ?? 3, 1);
    }
    if (leg.mode === "strike") add("horizon", "Guidance horizon (s)", leg.horizon ?? 21600);
    if (leg.mode === "strike" && state.view.rules?.fusePolicy && leg.fuseRadius !== undefined) add("fuseRadius", "Trigger radius (km)", leg.fuseRadius, 1);
    if (leg.mode === "strike" && state.view.rules?.fusePolicy === "strike-armed-v1") {
      fields.push(`<label>Arm<select data-leg-field="arm"><option value="terminal"${leg.arm !== "immediate" ? " selected" : ""}>Terminal</option><option value="immediate"${leg.arm === "immediate" ? " selected" : ""}>Immediate</option></select></label>`);
      if (leg.arm !== "immediate") add("armRange", "Arm range (km)", leg.armRange ?? 100, 1);
    }
    if (leg.mode === "waypoint") for (const k of ["x", "y", "vx", "vy"]) add(`point.${k}`, `${k} (${k.startsWith("v") ? "km/s" : "km"})`, leg.point[k]);
    if (["intercept", "waypoint"].includes(leg.mode) && !["least-time", "combat-flyby"].includes(leg.profile)) {
      add("positionTolerance", "Position tolerance (km)", leg.positionTolerance ?? 10);
      add("velocityTolerance", "Velocity tolerance (km/s)", leg.velocityTolerance ?? 1);
    }
    $("legPrecisionFields").innerHTML = fields.join("");
  }
  $("flightReadout").addEventListener("click", precisionFields);
  $("legPrecisionFields").oninput = e => {
    const key = e.target.dataset.legField, leg = state.plot?.legs[state.plot.index];
    if (!key || !leg || state.view.submitted) return;
    if (key === "arm") {
      leg.arm = e.target.value;
      queuePlot(); precisionFields();
      $("legPrecisionFields").querySelector('[data-leg-field="arm"]').focus(); return;
    }
    if (!e.target.value && ["arrivalAngle", "duration"].includes(key) && leg.mode !== "burn") delete leg[key];
    else {
      let value = e.target.value === "" ? NaN : Number(e.target.value);
      if (["heading", "arrivalAngle", "approachBearing"].includes(key)) value = radians(value);
      if (key.startsWith("point.")) leg.point[key.slice(6)] = value; else leg[key] = value;
    }
    queuePlot();
  };
  $("flightLegs").onclick = e => {
    const button = e.target.closest("[data-leg]"); if (!button) return;
    state.plot.index = Number(button.dataset.leg); locatePlotLeg();
  };
  $("flightLegs").addEventListener("focusin", e => {
    const chip = e.target.closest("[data-leg]");
    if (chip) showBurnCard(Number(chip.dataset.leg), chip.getBoundingClientRect(), chip);
  });
  $("flightLegs").addEventListener("focusout", hideBurnCard);
  $("addBurn").onclick = () => addBurn();
  $("addCoast").onclick = () => appendMission("coast");
  $("deleteLeg").onclick = () => {
    if (!state.plot) return;
    state.plot.legs.splice(state.plot.index, 1);
    if (!state.plot.legs.length) state.plot.legs.push({ mode: "coast" });
    queuePlot();
  };
  function clearSelectedBurn() {
    const ship = editableSelection()[0];
    if (state.selected.size !== 1 || !ship) return false;
    const draft = state.groups.find(g => g.shipIds.includes(ship.id))?.flight, current = draft || ship.flight;
    let flight = { mode: "coast" };
    if (current.mode === "sequence") {
      const legs = remainingLegs(ship, current, !!draft);
      const burns = legs.filter(leg => leg.mode === "burn");
      if (burns.length !== 1) return false;
      const remaining = legs.filter(leg => leg !== burns[0]);
      if (remaining.length) flight = { mode: "sequence", legs: remaining };
    } else if (current.mode !== "burn") return false;
    replaceFlights([ship.id], flight);
    state.baseFlight = flight;
    state.burnFit = null;
    $("mission").value = flight.mode;
    refreshFlightDraft();
    return true;
  }
  function targetsBody() {
    const mode = state.plot ? state.plot.legs[state.plot.index]?.mode : $("mission").value;
    if (!["orbit", "rendezvous", "capture"].includes(mode)) return null;
    return m => m.kind === "body" || !state.plot && mode === "capture" && m.kind === "cargo";
  }
  function targetBody(id) {
    if (state.plot) {
      const leg = state.plot.legs[state.plot.index];
      leg.bodyId = id; delete leg.cargoId;
      state.targeting = false; state.targetSnapshot = null; queuePlot();
    } else { $("destination").value = id; $("cargo").value = ""; state.targeting = false; queueDraft(); }
  }
  function cancelTarget() {
    if (state.targetSnapshot) { state.plot = state.targetSnapshot.plot; state.draftError = state.targetSnapshot.draftError; state.targetSnapshot = null; }
    state.targeting = false;
  }
  $("closePlot").onclick = () => { cancelTarget(); state.plot = null; render(); };
  function setDurationError(message) {
    const input = $("legDuration"), output = $("legDurationError");
    input.setAttribute("aria-invalid", String(!!message));
    if (output.textContent !== message) output.textContent = message;
    output.hidden = !message;
  }
  function invalidLegDuration() {
    return state.plot && !$("legDurationLabel").hidden && $("legDuration").getAttribute("aria-invalid") === "true";
  }
  $("legDuration").oninput = e => {
    const field = e.target;
    setDurationError(field.validity.valid ? "" : `Enter ${field.min}–${field.max} s. Draft unchanged.`);
    saveCachedDraft();
    updateCommitAvailability();
  };
  function commitLegDuration() {
    const field = $("legDuration"), leg = state.plot?.legs[state.plot.index];
    if (!leg || !field.validity.valid || field.valueAsNumber === leg.duration) return;
    leg.duration = field.valueAsNumber;
    queuePlot();
  }
  $("legDuration").onchange = commitLegDuration;
  $("legDuration").onkeydown = e => {
    if (e.key === "Enter") { e.preventDefault(); commitLegDuration(); }
    if (e.key === "Escape") {
      e.preventDefault(); e.stopPropagation();
      e.target.value = state.plot?.legs[state.plot.index]?.duration ?? "";
      setDurationError(""); saveCachedDraft(); updateCommitAvailability();
    }
  };
  function refreshPlotHorizon(standing = true) {
    if (state.groups.length) { state.previewVersion++; state.previewing = true; render(); previewDraft(); }
    if (standing) standingPreview();
  }
  $("forecastHorizon").onchange = () => {
    state.forecastChosen = true; refreshPlotHorizon();
  };
  function extendPlotHorizon(item) {
    if (!Number.isFinite(item?.start)) return false;
    const seconds = (item.leg.mode === "burn" ? item.end : item.start) - state.view.time;
    const select = $("forecastHorizon"), max = state.view.rules.maxFlightHorizon;
    const required = Math.min(max, Math.ceil(seconds / 60) * 60);
    if (seconds <= Number(select.value) || required <= Number(select.value)) return false;
    const preset = [...select.options].find(option => !option.dataset.extended && Number(option.value) === required);
    select.querySelector("[data-extended]")?.remove();
    if (preset) select.value = preset.value;
    else {
      const option = new Option(`${required / 60} min`, required, false, true);
      option.dataset.extended = "true";
      const next = [...select.options].find(row => Number(row.value) > required);
      select.add(option, next || null); select.value = option.value;
    }
    return true;
  }
  function locatePlotLeg() {
    const p = state.plot, path = selectedPath();
    setLayer(plannedLayer());
    const item = plotSchedule(path)[p.index];
    if (!path?.failure && !path?.impact && !pointAtTime(path, item?.leg.mode === "burn" ? item.end : item?.start) &&
      extendPlotHorizon(item)) {
      p.fitPending = true;
      if (changedCourses().has(p.shipId)) refreshPlotHorizon(false);
      else { renderPlot(); draw(); standingPreview(); }
      return;
    }
    if (changedCourses().has(p.shipId) ? state.previewing : state.standingPreviewing && !plotLegStart(path, item)) p.fitPending = true;
    renderPlot(); draw(); ensurePlotVisible();
  }
  function finishPlotFit() {
    const { fitCoast, index } = state.plot;
    delete state.plot.fitPending; delete state.plot.fitCoast;
    renderPlot();
    const path = selectedPath(), item = fitCoast && plotSchedule(path)[index];
    if (item && plotLegStart(path, item)) fitBurnCourse(path, item.start, item.end);
    else ensurePlotVisible();
  }
  function fitBurnCourse(path, start, end) {
    const initial = pointAtTime(path, start), last = path.points.at(-1);
    if (!initial || !last || !local(initial)) return;
    const through = Math.min(end + coastPreviewSpan, last.time), tail = pointAtTime(path, through);
    fitFlightPoints([initial, ...path.points.filter(p => p.time > start && p.time < through), tail].filter(Boolean), true);
  }
  function fitFlight(full = false, reanchor = true) {
    const path = selectedPath(); let points = path?.points; if (!points?.length) return;
    const leg = plotSchedule(path).find(s => s.index === state.plot?.index);
    if (!full && leg) {
      const start = plotLegStart(path, leg), end = pointAtTime(path, leg.end);
      if (!start) return;
      points = end ? [start, ...points.filter(p => p.time > leg.start && p.time < leg.end), end] : [start];
    }
    fitFlightPoints(points, reanchor);
  }
  function fitFlightPoints(points, reanchor) {
    points = points.filter(local); if (!points.length) return;
    const xs = points.map(p => p.x), ys = points.map(p => p.y);
    state.follow = null; centerCamera({ x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 },
      Math.max(100, (Math.max(...xs) - Math.min(...xs)) * 0.7, (Math.max(...ys) - Math.min(...ys)) * 0.7), reanchor); draw();
  }
  function ensurePlotVisible() {
    if (!state.plot || drag) return;
    const points = state.markers.filter(m => m.kind.startsWith("leg-") && m.index === state.plot.index);
    const r = canvas.getBoundingClientRect(), pad = UI.mapInsets(canvas, r.width <= 780 ? [document.querySelector(".planner")] : []);
    const panel = document.querySelector(".planner").getBoundingClientRect();
    if (points.some(p => p.x < pad.left + 32 || p.x > r.width - pad.right - 32 ||
      p.y < pad.top + 32 || p.y > r.height - pad.bottom - 32 ||
      (p.x + r.left > panel.left - 12 && p.x + r.left < panel.right + 12 &&
        p.y + r.top > panel.top - 12 && p.y + r.top < panel.bottom + 12))) fitFlight(false, false);
  }
  function fitDeployment() {
    if (state.layer !== state.view.arrival.layer || !activeArrival()) return;
    if (state.view.arrival.placement?.phase) {
      state.follow = null; centerCamera(state.view.arrival.origin, state.view.arrival.radius * 1.4);
      draw(); return;
    }
    const t = transform(), radius = state.view.arrival.radius;
    const available = Math.max(160, Math.min(t.width - 200, t.height - 180));
    state.camera.radius = radius * .74 * Math.min(t.width, t.height) / available;
    state.follow = null;
    const scale = Math.min(t.width, t.height) / (2 * state.camera.radius);
    // Reserve the rail's widest packed extent so adding hulls during assembly never covers the entry or its vector handle.
    const rail = UI.railReserve(document.querySelector(".ship-rail .assembly-field"));
    const entryX = Math.max(210, Math.min(280, t.width * .32), rail ? rail.kitRight - canvas.getBoundingClientRect().left + 36 : 0);
    const centre = rotateView({ x: -radius - (entryX - t.width / 2) / scale,
      y: 20 / scale }, true);
    state.camera.x = centre.x + (state.view.arrival.origin?.x || 0);
    state.camera.y = centre.y + (state.view.arrival.origin?.y || 0);
    draw();
  }
  // Roster leaders appear only for ships the player is working with: selected, hovered/focused, or moved by a hovered/dragged entry.
  function positionAssembly(t, formedLeads) {
    const map = canvas.getBoundingClientRect(), builder = $("fleetBuilder"), field = builder.querySelector(".assembly-field")?.getBoundingClientRect();
    const radius = state.view.arrival.radius * state.view.rules.layerScales[state.layer] / state.view.rules.layerScales[state.view.arrival.layer];
    const pointed = builder.querySelector("[data-vessel]:hover, [data-vessel]:focus-visible")?.dataset.vessel;
    const moved = arrivalShipIds(state.arrivalGroups.find(g => g.id === (drag?.hit?.groupId || state.hoverArrival)) || {});
    for (const token of builder.querySelectorAll("[data-vessel]")) {
      const id = token.dataset.vessel, chosen = id === state.fleetSelection || !!state.assemblySelection?.has(id);
      if (!chosen && id !== pointed && !moved.includes(id)) continue;
      const ship = state.plan.ships.find(s => s.id === id);
      // A draw can precede the rail rerender after an external plan replacement.
      const group = ship && state.arrivalGroups.find(g => g.id === ship.arrivalGroup);
      if (!group) continue;
      const r = token.getBoundingClientRect();
      if (r.top < map.top + 180 || r.bottom > map.bottom - 60 || field && (r.top < field.top - 1 || r.bottom > field.bottom + 1)) continue;
      const q = formedLeads?.get(id) || t.point({ x: (state.view.arrival.origin?.x || 0) + radius * Math.cos(group.entryBearing),
        y: (state.view.arrival.origin?.y || 0) + radius * Math.sin(group.entryBearing), layer: state.layer });
      const start = Math.max(r.right, field?.right ?? r.right) - map.left + 3;
      if (q.x <= start || q.x > t.width || q.y < 0 || q.y > t.height) continue;
      ctx.strokeStyle = chosen || id === pointed ? "#00e5ff99" : "#348aff66";
      ctx.beginPath(); ctx.moveTo(start, r.top + r.height / 2 - map.top);
      ctx.lineTo(q.x, q.y); ctx.stroke();
    }
  }
  {
    let pointedVessel = null;
    const repaintLeaders = () => {
      const id = $("fleetBuilder").querySelector("[data-vessel]:hover, [data-vessel]:focus-visible")?.dataset.vessel || null;
      if (id !== pointedVessel) { pointedVessel = id; if (state.view?.phase === "deployment") draw(); }
    };
    for (const type of ["pointerover", "pointerout", "focusin", "focusout"]) $("fleetBuilder").addEventListener(type, () => requestAnimationFrame(repaintLeaders));
    $("fleetBuilder").addEventListener("scroll", () => { if (state.view?.phase === "deployment") draw(); }, true);
  }
  $("fitFlight").onclick = e => {
    if (e.shiftKey) fitFlight(true);
    else { locatePlotLeg(); if (!state.plot?.fitPending) fitFlight(); }
  };
  UI.instrumentButton($("fitIntercept"), "fit", "Fit predicted intercept window");
  $("fitIntercept").onclick = () => {
    const intercept = selectedPath()?.intercept;
    if (intercept?.status !== "found" || intercept.layer !== state.layer) return;
    const points = intercept.window;
    if (!points?.length) return;
    const xs = points.map(p => p.x), ys = points.map(p => p.y);
    state.follow = null;
    centerCamera({ x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 },
      Math.max(3000, (Math.max(...xs) - Math.min(...xs)) * .8, (Math.max(...ys) - Math.min(...ys)) * .8)); draw();
  };
  const setupDefaults = { pointsBudget: 125, relicCount: 3, victoryTarget: 2, executionWindow: 900,
    gameTimeLimit: "", planningClock: "", clockInitialMinutes: 45, clockIncrementSeconds: 90,
    objectiveVisibility: "public-v1", fleetExample: "", expeditionProfile: "legacy", skirmishRole: "defender",
    opponent: "heuristic", opponentModel: "gpt-6-luna", seed: 1573, decisionCadence: "standard" };
  let aiCapability = { available: false, reason: "Checking the server's AI runtime and credentials." };
  let savedSetup = { ...setupDefaults };
  try {
    const saved = JSON.parse(localStorage.getItem("cbeams-new-game"));
    if (saved && typeof saved === "object") for (const key of Object.keys(setupDefaults))
      if (typeof saved[key] === typeof setupDefaults[key]) savedSetup[key] = saved[key];
  } catch { /* Invalid preferences never prevent a new game. */ }
  function setupValues() {
    return Object.fromEntries(Object.entries(setupDefaults).map(([key, value]) =>
      [key, typeof value === "number" ? Number($(key).value) * (key === "executionWindow" ? 60 : 1) : $(key).value]));
  }
  function updateSetup() {
    const values = setupValues(), standard = values.decisionCadence === "standard",
      skirmish = secureSkirmish(values.expeditionProfile), v3 = values.expeditionProfile === SKIRMISH_V3;
    $("patternSortiesSetup").hidden = !["external", "invite"].includes(values.opponent);
    $("skirmishRoleRow").hidden = !skirmish;
    const option = $("opponent").querySelector('[value="ai"]');
    if (option) {
      option.disabled = !aiCapability.available;
      option.dataset.tip = aiCapability.available ? "Persistent AI commander · uses the same private observations and commands." : aiCapability.reason;
    }
    const enabled = values.opponent === "ai" && aiCapability.available;
    const reason = [values.opponent !== "ai" ? "Only for AI commander." : "",
      !aiCapability.available ? aiCapability.reason : ""].filter(Boolean).join(" ");
    $("opponentModelRow").classList.toggle("setup-unavailable", !enabled);
    $("opponentModel").setAttribute("aria-disabled", String(!enabled));
    $("opponentModel").dataset.tip = enabled ?
      $("opponentModel").selectedOptions[0]?.dataset.tip || "Luna is the lower-cost default; GPT-6.2 Sol and Sonnet 5.5 cost more." : reason;
    $("opponentModelReason").textContent = enabled ? $("opponentModel").dataset.tip : reason;
    const relics = Math.max(1, Math.min(3, Number.isInteger(values.relicCount) ? values.relicCount : 3));
    values.relicCount = Number($("relicCount").value = relics);
    values.victoryTarget = Number($("victoryTarget").value = Math.max(1, Math.min(relics,
      Number.isInteger(values.victoryTarget) ? values.victoryTarget : 2)));
    function radioAvailability(input, reasons) {
      UI.controlAvailability(input, reasons);
      input.disabled = !!reasons.length;
      const label = input.closest("label");
      input.dataset.tip = input.title = label.dataset.tip =
        reasons.join("\n") || input.closest('[role="radiogroup"]')?.dataset.tip || "";
      label.tabIndex = reasons.length ? 0 : -1;
      if (reasons.length) label.setAttribute("aria-description", reasons.join("; "));
      else label.removeAttribute("aria-description");
    }
    document.querySelectorAll('[name="setupRelics"]').forEach(input => {
      input.checked = Number(input.value) === relics;
      radioAvailability(input, skirmish && Number(input.value) !== 1 ? ["Combat skirmish uses one relic."] :
        []);
    });
    document.querySelectorAll('[name="setupExtractions"]').forEach(input => {
      input.checked = Number(input.value) === values.victoryTarget;
      radioAvailability(input, [Number(input.value) > relics && `Only ${relics} relic${relics === 1 ? "" : "s"} exist.`,
        skirmish && Number(input.value) !== 1 && "Combat skirmish uses one on-site objective."].filter(Boolean));
    });
    UI.controlAvailability($("objectiveVisibility"), skirmish ? ["Combat skirmish has one public starting site."] : []);
    $("gameTimeLimitChoices").dataset.tip = skirmish ?
      `Defender secures on site after ${v3 ? "3,900 s eligible work (3,600 s excavation" : "950 s eligible work (650 s excavation"} + 300 s coupling). Attacker wins by denial at the limit, or loss of all defender capture hardware. Starting progress is public; pauses and contest extend work.` :
      "Simulated time. At the limit: extractions, then materiel destroyed in purchase points (warheads 0), else draw.";
    document.querySelectorAll('[name="setupTimeLimit"]').forEach(input => {
      input.checked = input.value === values.gameTimeLimit;
      if (input.value === "4500") input.closest("label").hidden = !v3;
      const limitReasons = skirmish && !input.value ? ["Combat skirmish requires a finite simulated limit."] :
        values.expeditionProfile !== SKIRMISH_V2 && input.value === "1350" ? ["22.5 min is available for Combat skirmish v2."] :
          !v3 && input.value === "4500" ? ["75 min is available for Combat skirmish v3."] : [];
      radioAvailability(input, limitReasons);
      const lbl = input.closest("label");
      if (lbl) lbl.dataset.tip = limitReasons.join(" ");
    });
    document.querySelectorAll('[name="setupPlanningClock"]').forEach(input => { input.checked = input.value === values.planningClock; });
    $("planningClockCustom").hidden = values.planningClock !== "custom";
    $("pointsBudgetRange").value = values.pointsBudget;
    $("executionWindowRange").value = values.executionWindow / 60;
    for (const id of ["executionWindow", "executionWindowRange"])
      UI.controlAvailability($(id), standard ? [] : ["Turn length is adjustable only with Standard order windows."]);
    $("budgetSplit").hidden = !Number.isInteger(values.pointsBudget) || values.pointsBudget % 5 !== 0 || values.pointsBudget < 25 || values.pointsBudget > 300;
    $("budgetSplit").textContent = "Exact budget";
    $("budgetSplit").dataset.tip = "The editable starting template spends the full allowance. Refunds must be replaced before deployment; both sides receive the same budget.";
    $("budgetSplit").setAttribute("aria-label", "Full-budget fleet template; fleet rules");
    renderFleetExamples();
    const fixedMinutes = 10;
    $("decisionCadence").querySelector('[value="fixed-planning"]').textContent = `Fixed planning — ${fixedMinutes} minutes`;
    $("windowDetails").dataset.tip = values.decisionCadence === "fixed-planning" ?
      `Fixed planning uses ${fixedMinutes}-minute windows, with ${minimumCommanderWindow}-second exceptions for delivered brief-flyby evidence. Planning is paused.` :
      `Requests default to ${number(standard ? values.executionWindow : 180)} seconds on approach and in combat. New evidence can interrupt after ${minimumCommanderWindow} seconds. Planning is paused.`;
    validateSetup();
  }
  function resetSetup() {
    for (const key of Object.keys(setupDefaults)) if (key !== "fleetExample")
      $(key).value = key === "executionWindow" ? savedSetup[key] / 60 : savedSetup[key];
    renderFleetExamples();
    $("fleetExample").value = savedSetup.fleetExample;
    $("setupError").hidden = true; $("setupError").textContent = "";
    $("newGameForm").querySelectorAll("[aria-invalid]").forEach(el => el.removeAttribute("aria-invalid"));
    $("setupAdvanced").open = false; updateSetup();
  }
  for (const id of ["executionWindow", "executionWindowRange"]) $(id).min = minimumCommanderWindow / 60;
  if (!publicHosted) $("opponent").options[0].textContent = "Human (second tab)";
  resetSetup();
  $("scenarioDialog").addEventListener("close", resetSetup);
  $("newGameForm").addEventListener("input", e => {
    if (e.target.id === "pointsBudgetRange") $("pointsBudget").value = e.target.value;
    if (e.target.id === "executionWindowRange") $("executionWindow").value = e.target.value;
    if (e.target.name === "setupRelics") $("relicCount").value = e.target.value;
    if (e.target.name === "setupExtractions") $("victoryTarget").value = e.target.value;
    if (e.target.name === "setupTimeLimit") $("gameTimeLimit").value = e.target.value;
    if (e.target.name === "setupPlanningClock") $("planningClock").value = e.target.value;
    updateSetup();
  });
  $("newGameForm").addEventListener("change", updateSetup);
  $("expeditionProfile").addEventListener("change", () => {
    const profile = $("expeditionProfile").value;
    if (secureSkirmish(profile)) {
      $("decisionCadence").value = "standard";
      $("executionWindow").value = minimumCommanderWindow / 60;
      $("relicCount").value = "1"; $("victoryTarget").value = "1";
      $("objectiveVisibility").value = "public-v1";
      $("gameTimeLimit").value = profile === SKIRMISH_V3 ? "4500" : "1350";
    }
    else if (["1350", "4500"].includes($("gameTimeLimit").value)) $("gameTimeLimit").value = "";
    updateSetup();
  });
  $("newGameForm").addEventListener("keydown", e => {
    if (e.target.matches('[aria-disabled="true"]') && ["Enter", " "].includes(e.key)) e.preventDefault();
  });
  for (const root of [$("relicChoices"), $("extractionChoices"), $("objectiveVisibility").parentElement,
    $("decisionCadence").closest("label"), $("executionWindow").parentElement])
    UI.guardAvailability(root);
  $("pointsBudget").addEventListener("blur", () => {
    const value = Number($("pointsBudget").value);
    $("pointsBudget").value = Math.max(25, Math.min(300, Math.round((Number.isFinite(value) && value >= 0 ? value : 125) / 5) * 5));
    updateSetup();
  });
  $("newMatch").addEventListener("pointerdown", e => { if ($("newMatch").getAttribute("aria-disabled") === "true") e.preventDefault(); });
  function validateSetup(forceInvite = false) {
    const values = setupValues();
    if (forceInvite) values.opponent = "invite";
    const checks = [
      ["expeditionProfile", values.expeditionProfile === "legacy" || secureSkirmish(values.expeditionProfile),
        "Choose Standard or Combat skirmish."],
      ["pointsBudget", Number.isInteger(values.pointsBudget) && values.pointsBudget >= 25 && values.pointsBudget <= 300 && values.pointsBudget % 5 === 0,
        "Choose 25–300 points in steps of 5."],
      ["relicCount", Number.isInteger(values.relicCount) && values.relicCount >= 1 && values.relicCount <= 3,
        "Choose 1, 2 or 3 relics on the map."],
      ["victoryTarget", Number.isInteger(values.victoryTarget) && values.victoryTarget >= 1 && values.victoryTarget <= values.relicCount,
        "Extractions to win must be at least 1 and no greater than the number of relics."],
      ["executionWindow", values.decisionCadence !== "standard" || Number.isInteger(values.executionWindow) &&
        values.executionWindow >= minimumCommanderWindow && values.executionWindow <= 3600 && values.executionWindow % 30 === 0,
        `Choose a turn length of ${minimumCommanderWindow / 60}–60 minutes in steps of 0.5.`],
      ["gameTimeLimit", ["", "1350", "4500", "21600", "43200", "86400", "172800"].includes(values.gameTimeLimit) &&
        (!secureSkirmish(values.expeditionProfile) || values.gameTimeLimit !== "") &&
        (values.gameTimeLimit !== "1350" || values.expeditionProfile === SKIRMISH_V2) &&
        (values.gameTimeLimit !== "4500" || values.expeditionProfile === SKIRMISH_V3),
        "Choose a listed time limit; Combat skirmish requires a finite limit."],
      ["planningClock", ["", "standard", "rapid", "custom"].includes(values.planningClock), "Choose a planning clock."],
      ["clockInitialMinutes", values.planningClock !== "custom" || Number.isInteger(values.clockInitialMinutes) &&
        values.clockInitialMinutes >= 1 && values.clockInitialMinutes <= 1440, "Choose a whole-minute bank of 1–1440 minutes."],
      ["clockIncrementSeconds", values.planningClock !== "custom" || Number.isInteger(values.clockIncrementSeconds) &&
        values.clockIncrementSeconds >= 0 && values.clockIncrementSeconds <= 3600, "Choose a whole-second increment of 0–3600 seconds."],
      ["objectiveVisibility", ["public-v1", "hidden-v1"].includes(values.objectiveVisibility), "Choose Public or Hidden relic sites."],
      ["fleetExample", !values.fleetExample || Catalogue.examples.some(entry =>
        entry.id === values.fleetExample && entry.totalCost === values.pointsBudget), "Choose a template at this budget, or Default fleet."],
      ["seed", $("seed").value !== "" && Number.isInteger(values.seed) && values.seed >= 0 && values.seed <= 4294967295,
        "Choose a whole-number map seed from 0 to 4294967295 under Advanced."],
      ["opponent", ["external", "invite", "heuristic", "ai"].includes(values.opponent) && (values.opponent !== "ai" || aiCapability.available),
        values.opponent === "ai" ? aiCapability.reason : "Choose Human, Invite friend, Built-in autopilot or AI commander."],
      ["opponentModel", values.opponent !== "ai" || ["gpt-6-luna", "gpt-6.2-sol", "claude-sonnet-5.5"].includes(values.opponentModel),
        "Choose Luna, Sol or Sonnet 5.5."],
    ];
    const invalid = checks.filter(([, valid]) => !valid);
    for (const [id, valid, message] of checks) {
      if (valid) $(id).removeAttribute("aria-invalid"); else $(id).setAttribute("aria-invalid", "true");
      const error = $(id + "Error");
      if (error) { error.textContent = valid ? "" : message; error.hidden = valid; }
    }
    $("newMatch").setAttribute("aria-disabled", String(invalid.length > 0));
    $("newMatch").dataset.tip = invalid.length ? invalid.map(([, , message]) => message).join("\n") : "Start a game with these settings";
    if (invalid.length) $("newMatch").setAttribute("aria-describedby", invalid[0][0] + "Error");
    else $("newMatch").removeAttribute("aria-describedby");
    return invalid;
  }
  $("newGameForm").onsubmit = e => {
    e.preventDefault();
    return startMatch();
  };
  $("newInviteMatch").onclick = () => startMatch(true);
  function startMatch(forceInvite = false) {
    const invalid = validateSetup(forceInvite);
    if (invalid.length) {
      if (invalid[0][0] === "seed") $("setupAdvanced").open = true;
      if (invalid[0][0] === "gameTimeLimit") document.querySelector('[name="setupTimeLimit"]').focus();
      else if (invalid[0][0] === "planningClock") document.querySelector('[name="setupPlanningClock"]').focus();
      else $(invalid[0][0]).focus(); return;
    }
    const values = setupValues();
    if (forceInvite) values.opponent = "invite";
    const inviteMode = values.opponent === "invite";
    return work(async () => {
    let made;
    try {
      made = await request("", { seed: values.seed, budget: values.pointsBudget, relicCount: values.relicCount,
        victoryTarget: values.victoryTarget, arrivalScenario: "fold-arrival", decisionCadence: values.decisionCadence,
        timeLimit: values.gameTimeLimit === "" ? null : Number(values.gameTimeLimit), objectiveVisibility: values.objectiveVisibility,
        ...(values.planningClock ? { planningClock: { standard: { initialSeconds: 2700, incrementSeconds: 90 },
          rapid: { initialSeconds: 1200, incrementSeconds: 45 },
          custom: { initialSeconds: values.clockInitialMinutes * 60, incrementSeconds: values.clockIncrementSeconds } }[values.planningClock] } : {}),
        ...(values.decisionCadence === "standard" ? { executionWindow: values.executionWindow } : {}),
        ...(values.expeditionProfile === SKIRMISH_V3 ? { rulesVersion: 21 } : {}),
        ...(secureSkirmish(values.expeditionProfile) ? { scenario: values.expeditionProfile,
          defenderSide: values.skirmishRole === "defender" ? "a" : "b" } : {}),
        controllers: { a: "external", b: inviteMode ? "external" : values.opponent },
        ...(inviteMode ? { inviteMode: true } : {}),
        ...(["external", "invite"].includes(values.opponent) && $("patternSorties").checked ? { patternSorties: true } : {}),
        ...(values.opponent === "ai" ? { aiModel: values.opponentModel } : {}) }, true);
    } catch (error) {
      $("setupError").textContent = `Game could not start: ${error.message} Check the settings and try again.`;
      $("setupError").hidden = false; return;
    }
    savedSetup = values;
    try { localStorage.setItem("cbeams-new-game", JSON.stringify(values)); }
    catch { showError({ message: "Game started, but setup preferences could not be saved. Check browser storage permissions." }); }
    await installCreatedMatch(made, values.opponent === "external");
    if (values.fleetExample) {
      state.plan = Catalogue.instantiate(values.fleetExample, state.plan,
        { side: state.view.side, costs: state.view.costs, budget: state.view.rules.budget, phase: state.view.phase });
      syncArrivalGroups(); buildFleet(); draw();
    }
    if (inviteMode) await openInvite();
    }).finally(updateSetup);
  }
  let matchInvite = null, inviteInfo = null;
  function setDialogError(id, message = "") {
    $(id).textContent = message;
    $(id).hidden = !message;
  }
  function rememberPlayer(player, remember, opponent = state.opponent) {
    try {
      sessionStorage.setItem(playerKey, JSON.stringify(player));
      if (opponent) sessionStorage.setItem(opponentKey, JSON.stringify(opponent));
      else sessionStorage.removeItem(opponentKey);
      if (remember) localStorage.setItem("cbeams-system-player", JSON.stringify(player));
    } catch { showError({ message: "The player credential could not be saved. Keep this tab open and save a credential file." }); }
  }
  async function installCreatedMatch(made, shareOpponent = false) {
    const player = { ...made.players.a, matchId: made.matchId, url: serverUrl };
    const opponent = shareOpponent && made.players.b ? { ...made.players.b, matchId: made.matchId, url: serverUrl } : null;
    matchInvite = made.invite ? { matchId: made.matchId, ...made.invite } : null;
    inviteInfo = null;
    rememberPlayer(player, true, opponent);
    rememberMatch(player, player);
    await loadPlayer(player, true, opponent);
    $("scenarioDialog").close();
  }
  async function launchTutorial() {
    let made;
    try { made = await request("", { preset: window.TutorialScenario.PRESET_ID }, true); }
    catch (error) {
      if (!$("scenarioDialog").open) $("scenarioDialog").showModal();
      $("setupError").textContent = `Ember Watch could not start: ${error.message}`;
      $("setupError").hidden = false; return;
    }
    await installCreatedMatch(made);
    const url = new URL(location.href);
    if (url.searchParams.get("preset") === window.TutorialScenario.PRESET_ID) {
      url.searchParams.delete("preset"); history.replaceState(history.state, "", url);
    }
  }
  for (const id of ["introTutorial", "menuTutorial"]) $(id).onclick = () => {
    $("setupOptions").open = false;
    return work(launchTutorial);
  };
  function setOpponent(opponent) {
    state.opponent = opponent;
    updateShareControls();
  }
  $("openOpponent").onclick = () => {
    if (!state.opponent || publicHosted) return;
    const tab = window.open("about:blank", "_blank");
    if (!tab) { showError({ message: "The player tab was blocked. Allow pop-ups or use Copy invite link in the menu." }); return; }
    tab.sessionStorage.setItem(playerKey, JSON.stringify(state.opponent));
    tab.sessionStorage.removeItem(opponentKey);
    tab.opener = null;
    tab.location.href = systemPage;
    $("setupOptions").open = false;
  };
  function inviteLink() {
    if (matchInvite?.matchId === state.player?.matchId && matchInvite?.expiresAt >= Date.now() && !inviteInfo?.claimed)
      return `${location.origin}${systemPage}#invite=${matchInvite.matchId}.${matchInvite.token}`;
    if (inviteInfo?.inviteMode || !state.opponent || state.opponent.matchId !== state.player?.matchId) return "";
    const { matchId, token } = state.opponent;
    const encoded = btoa(JSON.stringify({ matchId, side: "b", token })).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
    return `${location.origin}${systemPage}#join=${encoded}`;
  }
  function updateShareControls() {
    $("openInviteDialog").hidden = !state.view?.canInvitePlayerB || !!state.view.aiOpponent || state.player?.side !== "a";
    $("openOpponent").hidden = $("downloadOpponent").hidden = publicHosted || !state.opponent || !!inviteInfo?.claimed;
    $("copyOpponentLink").hidden = !inviteLink();
  }
  const copyTimers = new WeakMap();
  async function copyLink(button) {
    const link = inviteLink();
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      button.textContent = "Invite link copied";
      clearTimeout(copyTimers.get(button));
      copyTimers.set(button, setTimeout(() => { button.textContent = "Copy invite link"; }, 1800));
    } catch {
      if (!$("inviteDialog").open) await openInvite();
      const field = $("inviteUrlField");
      if (!field.hidden) {
        field.focus(); field.select();
        setDialogError("inviteError", "Clipboard unavailable. Copy the selected link.");
      }
    }
  }
  function showInvite(loading = false) {
    const expired = inviteInfo?.expiresAt && inviteInfo.expiresAt < Date.now();
    const link = loading ? "" : inviteLink(), field = $("inviteUrlField");
    $("inviteStatus").textContent = loading ? "Checking invite…" : !inviteInfo ? "Invite status unavailable" :
      inviteInfo.claimed ? "Player B joined" : expired ? "Invite expired" :
        inviteInfo.inviteMode ? "Waiting for Player B" : "No one-time invite";
    field.value = link; field.hidden = !link;
    UI.controlAvailability($("copyInviteDialogBtn"), link ? [] : ["No current link to copy."]);
    UI.controlAvailability($("regenerateInviteBtn"), inviteInfo?.claimed ? ["Player B has already joined."] :
      loading ? ["Checking invite status."] : []);
    updateShareControls();
  }
  async function openInvite() {
    $("setupOptions").open = false;
    setDialogError("inviteError");
    showInvite(true);
    if (!$("inviteDialog").open) $("inviteDialog").showModal();
    try {
      inviteInfo = await request("invite");
      if (inviteInfo.inviteMode && state.opponent) {
        setOpponent(null);
        try { sessionStorage.removeItem(opponentKey); } catch {}
      }
      if (inviteInfo.claimed || matchInvite?.expiresAt !== inviteInfo.expiresAt) matchInvite = null;
    } catch (error) {
      inviteInfo = null;
      setDialogError("inviteError", error.message);
    }
    showInvite();
  }
  $("openInviteDialog").onclick = () => work(openInvite);
  $("copyOpponentLink").onclick = e => copyLink(e.currentTarget);
  $("copyInviteDialogBtn").onclick = e => copyLink(e.currentTarget);
  $("regenerateInviteBtn").onclick = () => work(async () => {
    if (inviteInfo?.claimed) return;
    setDialogError("inviteError");
    try {
      matchInvite = { matchId: state.player.matchId, ...await request("invite", {}) };
      inviteInfo = { inviteMode: true, claimed: false, expiresAt: matchInvite.expiresAt };
      if (state.opponent) {
        setOpponent(null);
        try { sessionStorage.removeItem(opponentKey); } catch {}
      }
    } catch (error) {
      if (error.status === 409) { inviteInfo = { inviteMode: true, claimed: true }; matchInvite = null; }
      setDialogError("inviteError", error.message);
    }
    showInvite();
  });
  function readRecent() {
    try {
      const matches = JSON.parse(localStorage.getItem(recentKey));
      if (Array.isArray(matches)) return matches.filter(row => validPlayer(row) && typeof row.url === "string").slice(0, 12);
    } catch {}
    return [];
  }
  function writeRecent(matches) {
    try { localStorage.setItem(recentKey, JSON.stringify(matches.slice(0, 12))); } catch {}
  }
  function rememberMatch(view, player = state.player) {
    if (player?.matchId !== view.matchId || player.side !== view.side) return;
    const { matchId, side, token } = player;
    writeRecent([{ matchId, side, token, preset: view.preset || view.scenario || view.mode || "Relic Run",
      phase: view.phase ?? null, turn: view.turn ?? null, updatedAt: Date.now(), url: serverUrl },
      ...readRecent().filter(row => row.url !== serverUrl || row.matchId !== matchId || row.side !== side)]);
  }
  function relativeTime(when) {
    const minutes = Math.max(0, Math.floor((Date.now() - when) / 60000));
    if (!Number.isFinite(minutes) || minutes < 1) return "Just now";
    if (minutes < 60) return `${minutes}m ago`;
    if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
    return `${Math.floor(minutes / 1440)}d ago`;
  }
  function renderRecent() {
    const list = $("recentMatchesList");
    list.replaceChildren();
    const matches = readRecent().filter(row => row.url === serverUrl);
    if (!matches.length) list.textContent = "No recent games.";
    for (const player of matches) {
      const row = document.createElement("div"), copy = document.createElement("div");
      const title = document.createElement("strong"), meta = document.createElement("span");
      const resume = document.createElement("button"), remove = document.createElement("button");
      const name = player.preset === window.TutorialScenario.PRESET_ID ? "Ember Watch" :
        secureSkirmish(player.preset) ? "Combat skirmish" : "Relic Run";
      row.className = "recent-match"; copy.className = "recent-match-copy";
      title.textContent = `${name} · Side ${player.side.toUpperCase()}`;
      const phase = typeof player.phase === "string" && player.phase ? player.phase[0].toUpperCase() + player.phase.slice(1) : "Unknown phase";
      meta.textContent = `${phase} · Turn ${Number.isInteger(player.turn) ? player.turn : "—"} · ${player.matchId.slice(0, 8)} · ${relativeTime(player.updatedAt)}`;
      resume.type = remove.type = "button";
      resume.textContent = "Resume";
      resume.onclick = () => loadFromDialog(() => loadPlayer(player, true));
      UI.instrumentButton(remove, "close", `Remove ${name}, Side ${player.side.toUpperCase()}, ${player.matchId.slice(0, 8)}`);
      remove.onclick = () => {
        const index = Math.min([...list.children].indexOf(row), list.children.length - 2);
        writeRecent(readRecent().filter(other => other.url !== player.url || other.matchId !== player.matchId || other.side !== player.side));
        renderRecent();
        (list.children[index]?.querySelector("button") || $("joinInviteInput")).focus();
      };
      copy.append(title, meta); row.append(copy, resume, remove); list.append(row);
    }
  }
  for (const opener of document.querySelectorAll('[data-open-dialog="loadGameDialog"]'))
    opener.addEventListener("click", () => { setDialogError("loadGameError"); renderRecent(); });
  async function joinPlayerLink(text) {
    const { player, matchId, inviteToken } = parsePlayerLink(text);
    if (player) return loadPlayer(player, false);
    const claimed = await request("claim-invite", { inviteToken }, false, undefined, { matchId });
    const credential = { ...claimed, url: serverUrl };
    rememberPlayer(credential, true, null);
    rememberMatch(claimed, credential);
    await loadPlayer(claimed, true);
  }
  function loadFromDialog(load) {
    return work(async () => {
      setDialogError("loadGameError");
      try {
        await load();
        $("joinInviteInput").value = "";
        $("loadGameDialog").close();
      } catch (error) { setDialogError("loadGameError", error.message); }
    });
  }
  $("joinInviteForm").onsubmit = e => {
    e.preventDefault();
    return loadFromDialog(() => joinPlayerLink($("joinInviteInput").value));
  };
  $("downloadOpponent").onclick = () => download("system-player-b.json", state.opponent);
  $("saveOwnCredential").onclick = () => {
    if (state.player) download(`system-player-${state.player.side}.json`, state.player);
  };
  $("loadCredential").onclick = () => $("credentialFile").click();
  $("credentialFile").onchange = () => loadFromDialog(async () => {
    const file = $("credentialFile").files[0]; if (!file) return;
    try {
      const player = JSON.parse(await file.text());
      if (!validPlayer(player) || !/^[a-f0-9]{64}$/.test(player.token) || player.url && player.url !== serverUrl)
        throw new Error("Use a player credential for this server.");
      await loadPlayer(player, true);
    } finally { $("credentialFile").value = ""; }
  });
  async function loadPlayer({ matchId, side, token }, remember, opponent = null) {
    const player = { matchId, side, token, url: serverUrl };
    const view = await request("", undefined, false, undefined, player);
    if (view.side !== side) throw new Error("The credential does not match the requested player.");
    if (state.player?.matchId !== matchId || state.player?.side !== side) {
      if (matchInvite?.matchId !== matchId || side !== "a") matchInvite = null;
      inviteInfo = null;
      state.plan = null; state.selected.clear(); state.groups = []; state.paths = []; state.follow = null;
      state.fleetSelection = undefined; fleetHistory.clear(); state.lastResolution = "";
    } else if (remember) opponent ||= state.opponent;
    state.player = player;
    setOpponent(opponent);
    rememberPlayer(player, remember);
    if (Time.samePerspective(state.view, view) && state.view.phase === view.phase && state.view.turn === view.turn)
      rememberMatch(view);
    accept(view);
  }
  $("deploy").onclick = async () => {
    if (fleetEditor.countIssues().length || $("deploy").getAttribute("aria-disabled") === "true") return;
    let failure;
    await work(async () => {
      try {
        const translated = UI.deploymentPlan(state.plan, state.view.arrival);
        if (!translated.plan) throw new Error(translated.message);
        closeArrivalPrecision(false);
        accept(await request("deploy", { plan: translated.plan }));
      } catch (error) { failure = error; throw error; }
    });
    if (failure) focusDeploymentIssue(failure);
  };
  $("refundExcess").onclick = () => fleetEditor.focusRefund();
  function traverseFleetHistory(action) {
    if (state.view?.phase !== "deployment" || state.view.submitted || state.busy) return;
    const entry = fleetHistory[action](captureFleet);
    const notice = UI.assemblyHistoryNotice(action, fleetHistory, entry);
    if (!entry) { fleetEditor.announce(notice); return; }
    fleetEditor.announce("");
    if (entry.replacement) fleetEditor.clearCountEdits();
    const { ships, groups, vector, arrivalDraft, selection, selected } = entry.snapshot;
    Object.assign(state.plan, vector, { ships });
    state.arrivalGroups = groups; state.arrivalDraft = arrivalDraft;
    state.fleetSelection = selection; state.assemblySelection = new Set(selected);
    buildFleet();
    if (arrivalPrecision?.orbital) loadOrbitalEditor();
    draw();
    fleetEditor.announce(notice, true);
  }
  $("undoFleet").onclick = () => traverseFleetHistory("undo");
  $("redoFleet").onclick = () => traverseFleetHistory("redo");
  document.addEventListener("keydown", e => {
    if (state.view?.phase !== "deployment" || e.altKey || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z" ||
      e.target.closest("input,textarea,select,dialog,[contenteditable=true]") &&
        (!e.target.matches("[data-kit-count]") || fleetEditor.hasCountEdit(e.target))) return;
    e.preventDefault(); traverseFleetHistory(e.shiftKey ? "redo" : "undo");
  });
  $("fleetExample").onchange = renderFleetExamples;
  $("assemblyDoctrine").onchange = renderFleetExamples;
  function loadFleetDoctrine(id) {
    try {
      const o = state.view;
      if (state.busy || !o) return;
      const plan = Catalogue.instantiate(id, state.plan,
        { side: o.side, costs: o.costs, budget: o.rules.budget, phase: o.phase, submitted: o.submitted });
      saveFleetUndo(`Loaded ${Catalogue.get(id).name}.`, true); fleetEditor.clearCountEdits();
      state.plan.ships = plan.ships; state.fleetSelection = null; state.assemblySelection.clear();
      state.arrivalGroups = plan.arrivalGroups || [{ id: "G1", entryBearing: plan.bearing, heading: plan.heading, speed: plan.speed }];
      state.plan.ships.forEach(ship => { ship.arrivalGroup = state.arrivalGroups[0].id; });
      clearError(); buildFleet(); draw();
      $("fleetExamples").open = false; $("scenarioDialog").close();
    } catch (error) { showError(error); }
  }
  $("loadFleetExample").onclick = () => {
    if ($("loadFleetExample").getAttribute("aria-disabled") !== "true") loadFleetDoctrine($("fleetExample").value);
  };
  $("loadAssemblyDoctrine").onclick = () => {
    if ($("loadAssemblyDoctrine").getAttribute("aria-disabled") !== "true") loadFleetDoctrine($("assemblyDoctrine").value);
  };
  $("stage").onclick = () => { if (!state.invalidDrafts.size) return work(previewDraft); };
  $("pinComparison").onclick = () => {
    state.comparison = state.comparison ? null : { turn: state.view.turn, matchId: state.view.matchId,
      forecast: structuredClone(state.previewResult) };
    render();
  };
  $("draftDetails").addEventListener("toggle", () => draw());
  $("sensorPointTarget").addEventListener("change", () => {
    if ($("sensorPointTarget").value) $("sensorMode").value = "track";
  });
  $("clearOrders").onclick = () => {
    if (isViewingPast()) return;
    clearTimeout(previewTimer); state.previewVersion++; state.invalidDrafts.clear(); state.previewing = false;
    state.draftError = null; state.groups = []; state.continued = []; state.held = []; state.reconfigure = [];
    state.regroupUndo = []; state.moduleSelection.clear(); state.modulePickup = state.dockPicking = false;
    state.paths = []; state.previewResult = null; state.previewWarnings = []; state.coordination = [];
    state.plot = null; state.burnFit = null; state.targeting = false; state.targetSnapshot = null;
    state.prototypes = []; state.targetUndo = []; state.parameter = null; state.exitMarkers = []; state.meetup = null;
    state.formation = null; state.sortieStaged = null; state.strikeStaged = null; closeStrikeEditor(true); invalidateSortie();
    state.sortieRecalls = []; state.sortieRecallForecast = state.sortieRecallError = null; state.sortieRecallPending = false;
    state.draftRestored = null; state.draftCacheNotice = "";
    $("duration").value = state.view.commandLimits?.defaultDuration ?? $("duration").value;
    $("continueWindows").value = 1;
    removeCachedDraft(); clearError(); render(); loadSelection(); standingPreview();
  };
  $("keepRecoveredOrders").onclick = () => {
    if (!state.draftRestored?.review || state.busy) return;
    state.draftRestored.review = false;
    saveCachedDraft(); render();
  };
  $("mission").onchange = () => {
    const ship = state.view.own.find(s => state.selected.has(s.id) && s.alive);
    if ($("mission").value === "escape" && ship) $("heading").value = degrees(Math.atan2(ship.y, ship.x)).toFixed(1);
    if ($("mission").value === "capture" && state.view.relic.fix?.kind === "body") $("destination").value = state.view.relic.fix.bodyId;
    if ($("mission").value === "translate") {
      const layer = plannedLayer();
      const gates = [...localGateways(layer)].sort((a, b) => {
        const aIn = a.toLayer < layer ? 0 : 1, bIn = b.toLayer < layer ? 0 : 1;
        if (aIn !== bIn) return aIn - bIn;
        if (!ship) return 0;
        return Math.hypot(a.x - ship.x, a.y - ship.y) - Math.hypot(b.x - ship.x, b.y - ship.y);
      });
      const existingNode = ship && (state.groups.find(g => g.shipIds.includes(ship.id))?.flight?.nodeId || ship.flight?.nodeId);
      $("gateway").innerHTML = gates.map(g => {
        const m = /^node-l(\d+)-l(\d+)-(\d+)-(\d+)/.exec(g.id || "");
        const sec = g.sector ?? (m ? Number(m[4]) : null);
        const short = `L${g.layer ?? layer}→L${g.toLayer}${Number.isInteger(sec) ? ` · Sec ${sec + 1}` : ""}`;
        if (!ship || (ship.layer ?? 0) !== layer) return `<option value="${esc(g.id)}">${esc(short)}</option>`;
        const d = Math.hypot(g.x - ship.x, g.y - ship.y);
        const dist = d >= 1000 ? `${(d / 1000).toFixed(1)}k km` : `${Math.round(d)} km`;
        const spd = Math.max(80, Math.hypot(ship.vx || 0, ship.vy || 0));
        const mins = Math.max(1, Math.round(d / spd / 60));
        return `<option value="${esc(g.id)}">${esc(short)} · ${dist} (~${mins}m)</option>`;
      }).join("");
      if (existingNode && gates.some(g => g.id === existingNode)) $("gateway").value = existingNode;
      else if (gates.length) $("gateway").value = gates[0].id;
    }
    state.targeting = false; queueDraft();
  };
  const flightFields = new Set(["destination", "cargo", "contact", "gateway", "interceptHorizon", "interceptRange", "interceptOpportunities", "fuseRadius", "strikeArm", "strikeArmRange", "heading", "power", "burnDuration", "emergencyPower"]);
  $("interceptProfileButtons").innerHTML = [["rendezvous", "rendezvous", "Match target velocity"],
    ["least-time", "escape", "Earliest found range entrance; no velocity matching"],
    ["combat-flyby", "intercept", "Combat flyby: three scheduled opportunities, not guaranteed shots"]].map(([profile, glyph, label]) =>
      `<button type="button" data-profile="${profile}" aria-label="${label}" data-tip="${label}">${UI.icon(glyph)}</button>`).join("");
  $("interceptProfileButtons").onclick = e => {
    const b = e.target.closest("[data-profile]"); if (!b) return;
    $("interceptProfile").value = b.dataset.profile; missionContext();
    if (state.plot?.legs[state.plot.index]?.mode === "intercept") {
      const leg = state.plot.legs[state.plot.index];
      for (const key of ["approachBearing", "relativeSpeed", "positionTolerance", "velocityTolerance", "profile", "horizon", "opportunities"]) delete leg[key];
      if (b.dataset.profile !== "rendezvous") {
        leg.profile = b.dataset.profile; leg.range = Number($("interceptRange").value); leg.horizon = Number($("interceptHorizon").value);
        if (leg.profile === "combat-flyby") leg.opportunities = Number($("interceptOpportunities").value);
      } else delete leg.range;
      queuePlot();
    } else queueDraft();
  };
  function autoEnableSystemPatch(target) {
    if (target.closest("#systemSettings") && target.id !== "patchSystems" && !$("patchSystems").checked)
      $("patchSystems").checked = true;
  }
  $("planning").addEventListener("input", e => {
    if (e.target.closest("#orderEditor,.command-deck") && !e.target.closest("#weaponsPosture,#laserEngagement,#moduleTopology,#observerAnalysis") && e.target.id !== "mission" && e.target.tagName !== "SELECT") {
      autoEnableSystemPatch(e.target);
      queueDraft(flightFields.has(e.target.id));
    }
  });
  $("planning").addEventListener("change", e => {
    if (e.target.closest("#orderEditor,.command-deck") && !e.target.closest("#weaponsPosture,#laserEngagement,#moduleTopology,#observerAnalysis") && e.target.tagName === "SELECT" && e.target.id !== "mission") {
      autoEnableSystemPatch(e.target);
      queueDraft(flightFields.has(e.target.id));
    }
  });
  function laserTargetOption(id, shipId) {
    if (!id) return "";
    let address;
    if (id.startsWith("fleet:")) {
      try { address = JSON.parse(id.slice(6)); } catch {}
    }
    const view = Play.commander(state.view);
    const pictureOwner = view.own.find(ship => ship.id === shipId)?.contactPictureOwnerId ?? shipId;
    const delivered = new Map(view.contacts.map(m => [JSON.stringify([m.ownerId, m.id]), m]));
    return Play.fleetContacts(view).find(c => c.id === id || c.members.some(member => {
      const m = delivered.get(JSON.stringify([member.ownerId, member.id]));
      if (!m) return false;
      if (!address) return m.ownerId === pictureOwner && (m.id === id || m.aliases?.includes(id));
      return m.ownerId === address[0] && (m.id === address[1] || m.aliases?.includes(address[1])) ||
        [m.origin, ...(m.lineageOrigins || m.lineage || [])].some(o => o?.observerId === address[0] && o.trackId === address[1]);
    }))?.id || id;
  }
  $("laserTarget").onchange = laserTargetFeedback;
  $("laserFirePolicy").onchange = laserTargetFeedback;
  $("laserEnabled").onchange = () => {
    try {
      const advanced = $("advanced").value.trim() ? JSON.parse($("advanced").value) : {};
      const moduleId = $("laserHardware").value, patch = { enabled: $("laserEnabled").checked };
      if (moduleId) advanced.moduleMissions = { ...advanced.moduleMissions,
        [moduleId]: { ...advanced.moduleMissions?.[moduleId], ...patch } };
      else {
        advanced.laser = { ...advanced.laser, ...patch };
        const lasers = new Set((editableSelection()[0]?.inventory || []).filter(m => m.type === "laser").map(m => m.id));
        for (const [id, mission] of Object.entries(advanced.moduleMissions || {}))
          if (lasers.has(id) && mission) mission.enabled = patch.enabled;
      }
      $("advanced").value = JSON.stringify(advanced, null, 2); queueDraft(false);
    } catch (error) { showError(error); }
  };
  $("laserHardware").onchange = () => {
    const ship = editableSelection()[0], moduleId = $("laserHardware").value, draft = state.groups.find(g => g.shipIds.includes(ship?.id));
    if (!ship) return;
    const module = ship?.inventory.find(m => m.id === moduleId), mission = module?.mission || ship?.systems.laser;
    const patched = { ...mission, ...draft?.systems?.laser, ...(moduleId ? draft?.moduleMissions?.[moduleId] : {}) };
    $("laserFirePolicy").value = patched.firePolicy || "standard"; $("laserEnabled").checked = patched.enabled !== false;
    const intents = Play.laserIntents(ship, { groups: state.groups });
    $("laserEnabled").indeterminate = !moduleId && intents.some(i => i.enabled !== false) && intents.some(i => i.enabled === false);
    if (!moduleId) $("laserEnabled").checked = intents.some(i => i.enabled !== false);
    $("laserMaxEvidenceAge").value = patched.maxEvidenceAge ?? "";
    $("laserTarget").value = laserTargetOption(patched.targetId, ship?.id); $("laserTarget").onchange();
  };
  $("stageLaser").onclick = () => {
    try {
      const advanced = $("advanced").value.trim() ? JSON.parse($("advanced").value) : {};
      const moduleId = $("laserHardware").value, ship = editableSelection()[0];
      const patch = { mode: "track", targetId: $("laserTarget").value, firePolicy: $("laserFirePolicy").value };
      const maxAge = $("laserMaxEvidenceAge").value;
      if (maxAge !== "") patch.maxEvidenceAge = Number(maxAge);
      else if ((moduleId ? advanced.moduleMissions?.[moduleId]?.maxEvidenceAge ??
        ship?.inventory.find(m => m.id === moduleId)?.mission?.maxEvidenceAge :
        advanced.laser?.maxEvidenceAge ?? ship?.systems.laser.maxEvidenceAge) != null) patch.maxEvidenceAge = null;
      if (!patch.targetId) throw new Error("Choose a known fleet contact explicitly.");
      if (moduleId) advanced.moduleMissions = { ...advanced.moduleMissions, [moduleId]: { ...advanced.moduleMissions?.[moduleId], ...patch } };
      else advanced.laser = { ...advanced.laser, ...patch };
      $("advanced").value = JSON.stringify(advanced, null, 2); queueDraft(false);
    } catch (error) { showError(error); }
  };
  $("damageEnabled").addEventListener("change", () => {
    if ($("damageReflexFields")) $("damageReflexFields").hidden = !$("damageEnabled").checked;
  });
  if ($("newBurnButton")) $("newBurnButton").onclick = () => {
    $("burnDuration").value = defaultBurnSpan;
    $("burnDuration").placeholder = "";
    if ($("burnCompleteBar")) $("burnCompleteBar").hidden = true;
    $("burnDuration").focus();
    queueDraft(false); draw();
  };
  if ($("selectedSubline")) $("selectedSubline").onclick = e => {
    const btn = e.target.closest("[data-focus-member]");
    if (!btn) return;
    focusObject(btn.dataset.focusMember);
  };
  $("stageDamageResponse").onclick = () => {
    try {
      const advanced = $("advanced").value.trim() ? JSON.parse($("advanced").value) : {};
      advanced.damageResponse = $("damageEnabled").checked ?
        { hpLoss: Number($("damageLoss").value), heading: radians($("damageHeading").value) } : null;
      $("advanced").value = JSON.stringify(advanced, null, 2); queueDraft(false);
    } catch (error) { showError(error); }
  };
  const compileCaptainForHull = (sel, briefing, hull) => {
    const CO = window.CbeamsCaptainOrders;
    if (!CO) {
      const fallback = sel === "hold" ? { mode: "hold" } : { mode: "auto", ...(sel !== "standing" ? { preset: sel } : {}) };
      if (briefing) fallback.briefing = briefing;
      return fallback;
    }
    if (sel === "standing") {
      const base = CO.standingOrders();
      return briefing ? { ...base, briefing } : base;
    }
    if (sel === "hold") return CO.compile({ mode: "hold", ...(briefing ? { briefing } : {}) }, hull);
    try {
      return CO.compile({ preset: sel, ...(briefing ? { briefing } : {}) }, hull);
    } catch (err) {
      if (err?.field === "params.allowFlightChange")
        return CO.compile({ preset: sel, params: { allowFlightChange: true }, ...(briefing ? { briefing } : {}) }, hull);
      throw err;
    }
  };
  if ($("stageCaptainOrder")) $("stageCaptainOrder").onclick = () => {
    if (isViewingPast()) return;
    const errEl = $("captainError");
    if (errEl) { errEl.textContent = ""; errEl.hidden = true; }
    try {
      const ships = editableSelection();
      if (!ships.length) throw new Error("Select a surviving local hull first.");
      const sel = $("captainPosture").value, briefing = $("captainDirective").value.trim();
      let compiled = null;
      for (const h of ships) compiled = compileCaptainForHull(sel, briefing, h);
      const advanced = $("advanced").value.trim() ? JSON.parse($("advanced").value) : {};
      advanced.captain = compiled;
      $("advanced").value = JSON.stringify(advanced, null, 2);
      queueDraft(false);
      if ($("clearCaptainOrder")) $("clearCaptainOrder").hidden = false;
      if ($("captainStanding")) {
        const pLabel = $("captainPosture").selectedOptions[0]?.dataset.baseLabel || $("captainPosture").selectedOptions[0]?.textContent || "Standing orders (auto)";
        const reflex = $("damageEnabled")?.checked ? `Withdraw ≥${$("damageLoss")?.value || 5} HP (${Number($("damageHeading")?.value || 0).toFixed(0)}°)` : "No damage reflex";
        $("captainStanding").textContent = `Draft: ${pLabel} · ${reflex}`;
      }
    } catch (error) {
      if (errEl) { errEl.textContent = error.message || String(error); errEl.hidden = false; }
      else showError(error);
    }
  };
  if ($("clearCaptainOrder")) $("clearCaptainOrder").onclick = () => {
    if (isViewingPast()) return;
    const errEl = $("captainError");
    if (errEl) { errEl.textContent = ""; errEl.hidden = true; }
    try {
      const advanced = $("advanced").value.trim() ? JSON.parse($("advanced").value) : {};
      delete advanced.captain;
      $("advanced").value = Object.keys(advanced).length ? JSON.stringify(advanced, null, 2) : "";
      const ids = new Set(editableSelection().map(s => s.id));
      state.groups = state.groups.map(g => {
        if (!g.shipIds.some(id => ids.has(id))) return g;
        const copy = { ...g }; delete copy.captain;
        return copy;
      }).filter(g => g.flight || g.systems || g.moduleMissions || g.captain || Object.hasOwn(g, "damageResponse"));
      state.previewVersion++; state.previewing = true; clearError(); previewDraft(); render(); loadSelection();
    } catch (error) {
      if (errEl) { errEl.textContent = error.message || String(error); errEl.hidden = false; }
    }
  };
  for (const id of ["laserEngagement", "systemSettings", "damagePolicy", "advancedTasking"])
    $(id)?.addEventListener("toggle", () => { renderRegroup(); });
  if ($("systemSubTabs")) $("systemSubTabs").onclick = e => {
    const b = e.target.closest("[data-subtab]"); if (!b || b.hidden) return;
    state.systemSubTab = b.dataset.subtab;
    missionContext();
  };
  $("laserEngagement").addEventListener("toggle", () => { laserTargetFeedback(); });
  $("duration").onchange = () => {
    if (state.previewing || state.groups.length || state.reconfigure.length || state.draftRestored) {
      state.previewVersion++; state.previewing = true; previewDraft();
    } else saveCachedDraft();
    render(); standingPreview();
  };
  $("continueWindows").onchange = () => { saveCachedDraft(); renderStatus(); };
  const missionGroups = { Flight: ["coast", "burn", "rendezvous", "intercept", "strike", "waypoint", "sequence", "formation"],
    Relic: ["capture", "escape"], Layer: ["translate", "crash-translate"] };
  $("missionToolbar").innerHTML = Object.entries(missionGroups).map(([group, modes]) =>
    `<div class="mission-verb-group" role="group" aria-label="${group}"><span class="mission-group-name">${group}</span><span class="mission-verb-buttons">${modes.map(mode =>
      `<button type="button" ${mode === "formation" ? 'id="formationApproach"' : ""} data-mission="${mode}" class="icon-button" aria-label="${esc(UI.glyphs[mode][0])}" data-tip="${esc(UI.glyphs[mode][0])}" aria-pressed="false">${UI.icon(mode)}</button>`).join("")}</span></div>`).join("");
  $("missionToolbar").onclick = e => {
    const b = e.target.closest("[data-mission]"); if (!b || b.getAttribute("aria-disabled") === "true") return;
    if (b.dataset.mission === "formation") return;
    const deck = $("planning").querySelector(".command-deck");
    if (deck) {
      for (const el of deck.children) if (el.tagName === "DETAILS" && el.open) el.open = false;
      $("planning").classList.remove("deck-open");
      $("flightTab")?.setAttribute("aria-pressed", "true");
    }
    if (b.dataset.mission === "sequence") return startPlot();
    if (b.dataset.mission === "crash-translate") return openCrash();
    if (state.plot) return appendMission(b.dataset.mission);
    if (b.dataset.mission === "burn" && $("mission").value !== "burn") {
      const ship = editableSelection()[0];
      if (!ship) return;
      $("burnDuration").value = defaultBurnSpan;
      setLayer(ship.layer ?? 0);
      state.burnFit = { id: ship.id, layer: state.layer };
    }
    $("mission").value = b.dataset.mission; $("mission").dispatchEvent(new Event("change"));
  };
  $("captureApproach").onclick = () => {
    if ($("captureApproach").getAttribute("aria-disabled") === "true") return;
    const body = state.view.bodies.find(b => b.id === $("destination").value);
    if (body) stageTarget(state.selected.size > 1 || $("mission").value !== "capture" ? "capture-ready" : "capture-approach",
      { ...body, kind: "body", layer: 0 });
  };
  $("powerToolbar").innerHTML = `<div class="power-verb-group" role="group" aria-label="Emergency power"><span class="mission-group-name">Power</span><span class="mission-verb-buttons">${["emergency", "terminal", "evasive"].map(kind =>
    `<button type="button" data-power="${kind}" class="icon-button" aria-label="${esc(UI.glyphs[kind][0])}" aria-pressed="false">${UI.icon(kind)}</button>`).join("")}</span></div>`;
  $("powerToolbar").onclick = e => {
    const b = e.target.closest("[data-power]"); if (!b || b.getAttribute("aria-disabled") === "true") return;
    const kind = b.dataset.power;
    if (kind === "emergency") {
      const leg = state.plot?.legs[state.plot.index];
      if (state.plot) { if (leg.emergencyPower) delete leg.emergencyPower; else leg.emergencyPower = true; queuePlot(); return; }
      $("emergencyPower").checked = !$("emergencyPower").checked; queueDraft(); return;
    }
    cancelTarget(); state.plot = null; $("emergencyPower").checked = true;
    if (kind === "evasive") { $("mission").value = "evasive"; $("burnDuration").value = 120; queueDraft(); return; }
    $("mission").value = "strike";
    if (rangedContacts().some(c => c.id === $("contact").value)) { queueDraft(); return; }
    state.targeting = true; render(); canvas.style.cursor = "crosshair";
  };
  function rangedContacts() { return state.view.contacts.filter(c => ["track", "cargo"].includes(c.kind)); }
  function renderPower(selected) {
    const o = state.view, leg = state.plot?.legs[state.plot.index], mode = state.plot ? leg?.mode : $("mission").value,
      engaged = state.plot ? leg?.emergencyPower === true : $("emergencyPower").checked && POWERED.has(mode);
    $("powerToolbar").hidden = !o.rules?.emergencyPower;
    for (const b of $("powerToolbar").querySelectorAll("[data-power]")) {
      const kind = b.dataset.power, reasons = selectionAvailability(selected);
      if (!o.rules?.emergencyPower) reasons.push(`Rules version ${o.rules?.version} has no emergency power.`);
      if (selected.some(s => !s.modules.drive)) reasons.push("Every selected ship needs an operational drive.");
      if (kind === "emergency" && state.plot && !leg) reasons.push("Select a flight leg.");
      else if (kind === "emergency" && !POWERED.has(mode)) reasons.push(`${UI.glyphs[mode]?.[0] || mode} uses no drive thrust.`);
      if (kind === "terminal" && !rangedContacts().length) reasons.push("No delivered ranged contact to strike.");
      if (kind === "terminal" && selected.some(s => !s.modules.warhead)) reasons.push("Every selected ship needs a live warhead.");
      const key = display.keys[kind].toUpperCase();
      b.dataset.tip = kind === "emergency" ? `${engaged ? "Emergency power on" : "Emergency power"}${state.plot && leg ? ` · leg ${state.plot.index + 1}` : ""} (${key}) · ${UI.glyphs.emergency[3]}` :
        `${UI.glyphs[kind][0]} (${key}) · ${UI.glyphs[kind][3]}`;
      UI.controlAvailability(b, reasons);
      if (reasons.length) b.dataset.tip = `${b.dataset.availableTip}\n${reasons.join("\n")}`;
      if (kind === "emergency") b.setAttribute("aria-pressed", String(!!engaged));
      else b.setAttribute("aria-pressed", String(!state.plot && mode === kind.replace("terminal", "strike") && engaged));
    }
  }
  $("pickTarget").onclick = () => {
    if (state.targeting) cancelTarget();
    else { state.targeting = true; if (state.plot) state.targetSnapshot = { plot: structuredClone(state.plot), draftError: state.draftError }; }
    render(); canvas.style.cursor = state.targeting ? "crosshair" : "grab";
    if (state.targeting && targetsBody()) $("mapObject").value = "";
  };
  // Escape from the picker controls cancels the active target gesture exactly, as it does on the canvas.
  document.addEventListener("keydown", e => {
    if (e.key !== "Escape" || !state.targeting || !e.target.closest("#pickTarget,#mapObject,#mapObject-combobox")) return;
    e.preventDefault(); cancelTarget(); render();
  }, true);
  const focusCoverage = rows => {
    if (!rows.length) return;
    const index = rows.findIndex(ship => ship.shipId === state.awaitingFocus);
    const next = rows[(index + 1) % rows.length];
    state.awaitingFocus = next.shipId;
    const parent = state.reconfigure.find(op => op.kind === "separate" && op.childId === next.shipId);
    focusObject(parent ? parent.shipId : next.shipId);
    if (parent) $("mapSelection").textContent = `${next.shipId} · proposed hull · L${next.layer}`;
  };
  $("awaitingOrders").onclick = () => focusCoverage(Commands.orderCoverage(state.view.own, command(), state.view.time, strikeCoverage()).unaddressed);
  if ($("playbackReturnNow")) $("playbackReturnNow").onclick = timeNow;
  if ($("pickLaserTarget")) {
    $("pickLaserTarget").onclick = () => {
      const combo = $("laserTarget-combobox");
      if (combo) { combo.focus(); combo.click(); }
      else $("laserTarget")?.focus();
    };
  }
  if ($("awaitingRosterToggle") && $("awaitingRoster")) {
    $("awaitingRosterToggle").onclick = e => {
      e.stopPropagation();
      const open = $("awaitingRoster").hidden;
      $("awaitingRoster").hidden = !open;
      $("awaitingRosterToggle").setAttribute("aria-expanded", String(open));
      if (open) $("awaitingRoster").querySelector("[data-awaiting-ship]")?.focus();
    };
    $("awaitingRoster").onkeydown = e => {
      const rows = [...$("awaitingRoster").querySelectorAll("[data-awaiting-ship]")];
      const idx = rows.indexOf(document.activeElement);
      if (e.key === "ArrowDown" && rows.length) {
        e.preventDefault();
        rows[(idx + 1 + rows.length) % rows.length].focus();
      } else if (e.key === "ArrowUp" && rows.length) {
        e.preventDefault();
        rows[(idx - 1 + rows.length) % rows.length].focus();
      } else if (e.key === "Escape") {
        e.preventDefault();
        $("awaitingRoster").hidden = true;
        $("awaitingRosterToggle").setAttribute("aria-expanded", "false");
        $("awaitingRosterToggle").focus();
      }
    };
    $("awaitingRoster").onclick = e => {
      const btn = e.target.closest("[data-awaiting-ship]");
      if (!btn) return;
      $("awaitingRoster").hidden = true;
      $("awaitingRosterToggle").setAttribute("aria-expanded", "false");
      const id = btn.dataset.awaitingShip;
      const parent = state.reconfigure.find(op => op.kind === "separate" && op.childId === id);
      focusObject(parent ? parent.shipId : id);
    };
    document.addEventListener("pointerdown", e => {
      if (!$("awaitingRoster").hidden && !e.target.closest(".awaiting-group")) {
        $("awaitingRoster").hidden = true;
        $("awaitingRosterToggle").setAttribute("aria-expanded", "false");
      }
    });
  }
  $("idleContinued").onclick = () => focusCoverage(Commands.orderCoverage(state.view.own, command(), state.view.time).idleContinued);
  $("holdIdle").onclick = () => {
    if (isViewingPast() || $("holdIdle").getAttribute("aria-disabled") === "true") return;
    state.held = [...new Set([...state.held,
      ...Commands.orderCoverage(state.view.own, command(), state.view.time).idleContinued.map(ship => ship.shipId)])];
    saveCachedDraft();
    render(); missionContext(); draw();
  };
  for (const id of ["idleContinued", "holdIdle"])
    $(id).addEventListener("focusout", () => queueMicrotask(() => renderCommit()));
  $("continueRemaining").onclick = () => {
    if (isViewingPast() || $("continueRemaining").getAttribute("aria-disabled") === "true") return;
    state.continued = [...new Set([...state.continued,
      ...Commands.orderCoverage(state.view.own, command(), state.view.time, strikeCoverage()).unaddressed.map(ship => ship.shipId)])];
    saveCachedDraft();
    render(); missionContext(); draw();
  };
  $("roll").onclick = () => work(async () => {
    if (isViewingPast() || $("roll").getAttribute("aria-disabled") === "true") return;
    if (state.prototypes.length) throw new Error("PROTOTYPE – cannot seal. Undo/remove prototype or choose Transit.");
    if (state.previewing || state.draftError || state.invalidDrafts.size || invalidLegDuration() ||
      state.draftRestored?.review || state.sortieRecallPending || state.sortieRecallError || sortieRecallStale())
      throw new Error("Finish correcting or previewing the draft before sealing.");
    const turn = state.view.turn;
    const sortie = state.sortieStaged;
    if (sortie && !sortieCurrent(sortie)) throw new Error("Sortie draft changed. Preview and stage it again before sealing.");
    const strike = state.strikeStaged;
    if (strike && !strikeCurrent(strike)) throw new Error("Strike draft changed. Review it again before sealing.");
    const orders = { ...command(), ...(sortie ? { patternDetach: sortie.token } : {}), ...(strike ? { patternStrike: strike.token } : {}) };
    if (strike) await request("validate", { phase: "orders", turn, command: orders });
    accept(await request("orders", { turn, command: orders }));
    if (state.view.turn === turn && state.view.submitted) confirmSeal();
  });
  $("saveObservation").onclick = () => download("system-observation.json", state.view);
  function concessionKey() { return `cbeams-system-concession:${state.player.matchId}:${state.player.side}`; }
  async function concessionHash(body) {
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(body)));
    return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  }
  function clearConcession() { localStorage.removeItem(concessionKey()); state.concessionPending = null; }
  $("openConcession").onclick = () => {
    state.concessionProposal = { phase: state.view.phase, turn: state.view.turn };
    $("concessionTitle").textContent = state.concessionPending ? "Check concession delivery?" : "Concede this match?";
    $("concessionWarning").textContent = state.concessionPending ?
      "The previous concession may already have ended the match. Check its private receipt; only the identical request may be retried at the same boundary. Concession is irreversible: the opponent wins." :
      "This is irreversible. The opponent wins immediately. Extraction scores, cargo and simulation time will not change.";
    $("confirmConcession").textContent = state.concessionPending ? "Check receipt / retry exact request" : "Concede — opponent wins";
    $("setupOptions").open = false; $("concessionDialog").showModal();
  };
  $("cancelConcession").onclick = () => $("concessionDialog").close();
  $("concessionDialog").addEventListener("close", () => { if (!$("openConcession").hidden) $("setupOptions").querySelector("summary").focus(); });
  $("confirmConcession").onclick = () => work(async () => {
    $("concessionDialog").close();
    const pending = state.concessionPending;
    const body = pending?.body || state.concessionProposal;
    if (pending) {
      if (pending.hash !== await concessionHash(body)) throw new Error("Stored concession differs from its receipt hash. Do not resubmit; recover the original browser record.");
      const receipt = await request("receipt", { action: "concede", turn: body.turn });
      if (receipt.accepted) {
        if (receipt.hash !== pending.hash) throw new Error("A different concession receipt exists. Do not resubmit; inspect the completed match.");
        clearConcession(); $("concessionDialog").close(); accept(await request()); return;
      }
    }
    const current = await request();
    if (current.phase !== body.phase || current.turn !== body.turn || current.resolving) {
      if (!current.resolving) clearConcession();
      $("concessionDialog").close(); accept(current);
      throw new Error(current.phase === "complete" ? "The match already ended; its result was not changed." :
        "The boundary changed or execution is resolving. Wait for the next accepted boundary and reconsider concession.");
    }
    const record = { body, hash: await concessionHash(body) };
    localStorage.setItem(concessionKey(), JSON.stringify(record)); state.concessionPending = record;
    try {
      const view = await request("concede", body);
      clearConcession(); $("concessionDialog").close(); accept(view);
    } catch (error) {
      if (error.status && error.status < 500) clearConcession();
      $("concessionDialog").close();
      throw error;
    }
  });
  function fitSystem() { state.follow = null; centerCamera({ x: 0, y: 0 }, (state.view?.rules.outerRadius || 4000000) * (state.view?.rules.layerScales?.[state.layer] ?? 1) * 1.12); draw(); }
  $("fit").onclick = fitSystem;
  $("fitSelection").onclick = () => fitSelection();
  $("focusShip").onclick = () => { state.follow = state.follow ? null : [...state.selected][0] || state.fleetSelection; draw(); };
  function relicDisplayLocation() {
    const location = state.view?.relic.location;
    if (location?.kind === "body") return state.view.bodies.find(b => b.id === location.bodyId);
    if (location?.kind !== "mobile") return location;
    const age = Math.max(0, state.view.time - location.epoch);
    return { ...location, x: location.x + location.vx * age, y: location.y + location.vy * age };
  }
  $("focusRelic").onclick = () => {
    const fix = state.view?.relic.location, p = relicDisplayLocation();
    if (p) {
      setLayer(fix.layer ?? 0); state.follow = null; centerCamera(p, fix.kind === "body" ? Math.max(1000, p.radius * 4) :
        Math.max(100000, (fix.projectedPositionSigma || 0) * 4)); draw(); return;
    }
    const sites = publicSites().map(site => state.view.bodies.find(body => body.id === site.bodyId));
    if (sites.length) {
      setLayer(0); state.follow = null;
      const xs = sites.map(site => site.x), ys = sites.map(site => site.y);
      centerCamera({ x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 },
        Math.max(1000, Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * .7));
      draw(); return;
    }
  };
  const canvas = $("map"), ctx = canvas.getContext("2d");
  const arcLayer = $("moduleArcHandles"), arcButtons = new Map(), fullArc = 2 * Math.PI;
  const sensorCueMenu = UI.contextMenu();
  sensorCueMenu.element.classList.add("sensor-cue-menu");
  sensorCueMenu.element.setAttribute("aria-label", "Sensor tracking targets");
  const arcAngle = x => Math.atan2(Math.sin(x), Math.cos(x));
  const arcWidth = x => Math.min(fullArc, Math.max(.05, x));
  let arcDrag = null, arcClearance = [], drawnArcDiscs = [], sensorCueAnchor;
  function arcEditable(ship) {
    return state.mapEpoch === null && !state.view.resolving && !selectionAvailability([ship]).length &&
      !state.invalidDrafts.has(ship.id) && !state.targeting && !state.modulePickup && !state.dockPicking &&
      !state.boxMode && !state.strike?.pick;
  }
  function moduleArcRows(ship, draft) {
    const rows = new Map(), hulls = {};
    for (const m of ship.inventory || []) {
      const type = m.type;
      if (!Object.hasOwn(arcFields, type) || !(m.hp > 0) || m.payloadId) continue;
      const hull = hulls[type] ||= Commands.mergeMission(ship.systems[type], draft?.systems?.[type] || {});
      const part = Commands.moduleSettings(ship, m, draft);
      if (part.mode === "off" || (type === "shield" && !part.enabled) ||
          (type === "deceiver" && part.effect === "none")) continue;
      const group = hull.groups?.find(g => g.moduleIds.includes(m.id));
      const key = JSON.stringify([ship.id, type, group?.id, part]);
      if (!rows.has(key)) rows.set(key, { ship, type, group, groups: hull.groups, part, ids: [], draft,
        boundary: state.view.boundaryRevision });
      rows.get(key).ids.push(m.id);
    }
    return [...rows.values()];
  }
  function moduleArcContacts(ship) {
    const owner = ship.contactPictureOwnerId ?? ship.id, { view } = state;
    return view.contacts.filter(c => (c.ownerId ?? c.receiverId) === owner &&
      (c.layer ?? 0) === (ship.layer ?? 0) && !c.mergedInto && !c.supersededBy &&
      c.deliveredAt <= view.time && (window.ContactTargeting.evidenceEpoch(c) ?? view.time) <= view.time);
  }
  const arcPointingContacts = (ship, contacts) => contacts.map(c =>
    c.ownerId === ship.id ? c : { ...c, ownerId: ship.id });
  function arcPointing(ship, part, contacts) {
    const { view } = state;
    return window.ContactTargeting.pointing(ship, part, contacts, view.time, view.own, (_ship, id) => {
      const body = (ship.layer ?? 0) === 0 && view.bodies.find(b => b.id === id);
      return body ? { ...Time.bodyPose(view.bodies, id, view.time), id, name: body.name, layer: 0, epoch: view.time } : null;
    });
  }
  function sensorCues(ship, contacts = moduleArcContacts(ship)) {
    const picture = arcPointingContacts(ship, contacts), at = state.view.time;
    const signals = contacts.filter(c => !c.stale && (c.kind === "track" ? Number.isFinite(c.x) && Number.isFinite(c.y) :
      c.kind === "bearing" && Number.isFinite(c.bearing)) &&
      window.ContactTargeting.resolve(ship, c.id, picture, at)?.id === c.id)
      .map(contact => ({ id: contact.id, name: contact.id, glyph: "sensor", contact }));
    return (ship.layer ?? 0) === 0 ?
      [...signals, ...state.view.bodies.map(body => ({ id: body.id, name: body.name, glyph: "orbit" }))] : signals;
  }
  function stageModuleArc(row, field, value, cueId = null) {
    const { ship, type, group, groups, part, ids, draft } = row;
    if (state.view.boundaryRevision !== row.boundary || !arcEditable(ship) || state.selected.size !== 1 || !state.selected.has(ship.id) ||
        (state.groups.find(g => g.shipIds.includes(ship.id)) || undefined) !== draft) return;
    if (cueId !== null) {
      const contacts = moduleArcContacts(ship);
      if (!sensorCues(ship, contacts).some(cue => cue.id === cueId)) return;
      value = arcPointing(ship, { ...part, mode: "track", targetId: cueId }, arcPointingContacts(ship, contacts)).heading;
    }
    const mode = cueId === null ? "fixed" : "track";
    if (field === "width" ? Math.abs(part.width - value) < 1e-8 : part.mode === mode &&
        (cueId !== null ? part.targetId === cueId : Math.abs(arcAngle(part.heading - value)) < 1e-8)) return;
    const fields = field === "heading" ? { mode, heading: value, targetId: cueId } : { width: value };
    const next = { ...draft, shipIds: [ship.id] };
    const exact = (id, settings) => {
      next.moduleMissions = { ...next.moduleMissions, [id]: Commands.mergeMission(
        next.moduleMissions?.[id] === null ? settings : next.moduleMissions?.[id] || {}, fields) };
    };
    const individual = type === "deceiver" && (group?.moduleIds || ship.inventory.filter(m => m.type === type).map(m => m.id))
      .some(id => Object.hasOwn(draft?.moduleMissions || {}, id));
    if (type === "shield" || individual) {
      for (const id of ids) exact(id, part);
    } else if (group) {
      next.systems = { ...next.systems, [type]: { ...next.systems?.[type],
        groups: groups.map(g => g.id === group.id ? Commands.mergeMission(g, fields) : g) } };
    } else {
      next.systems = { ...next.systems, [type]: Commands.mergeMission(next.systems?.[type] || {}, fields) };
    }
    const remaining = draft?.shipIds.filter(id => id !== ship.id);
    state.groups = draft ? state.groups.flatMap(g => g !== draft ? [g] :
      remaining.length ? [{ ...g, shipIds: remaining }, next] : [next]) : [...state.groups, next];
    loadSystemSelection(ship, next);
    state.previewVersion++;
    state.previewing = true;
    state.draftError = state.invalidDrafts.size ? "Correct invalid drafts or discard changes." : null;
    clearError();
    clearTimeout(previewTimer);
    saveCachedDraft();
    previewTimer = setTimeout(previewDraft, 220);
    render();
  }
  function setModuleArcs(visible) {
    if (!visible) { sensorCueMenu.close(); cancelModuleArc(false); }
    display.overlays.moduleArcs = visible;
    saveDisplay(); renderDisplay(); draw();
  }
  function cancelModuleArc(redraw = true) {
    if (!arcDrag) return;
    const { pointer } = arcDrag;
    arcDrag = null;
    if (arcLayer.hasPointerCapture(pointer)) arcLayer.releasePointerCapture(pointer);
    if (redraw) draw();
  }
  function moduleArcHandle(key, row, field, point, anchor, heading, tip, used) {
    let button = arcButtons.get(key);
    if (!button) {
      button = document.createElement("button"); button.type = "button";
      button.className = `arc-${field}`;
      button.dataset.arcControl = field; button.dataset.system = row.type;
      button.innerHTML = field === "heading" ? UI.icon(row.type) : '<span aria-hidden="true"></span>';
      if (field === "heading") button.setAttribute("aria-haspopup", "menu");
      arcButtons.set(key, button); arcLayer.append(button);
    }
    used.add(key);
    button.hidden = false;
    button.arc = { row, field, anchor, heading };
    button.style.left = `${point.x}px`; button.style.top = `${point.y}px`;
    button.style.setProperty("--arc-color", UI.glyphs[row.type][1]);
    button.dataset.tip = tip;
    button.setAttribute("aria-label", tip.split("\n")[0]);
    arcClearance.push({ ...point, clearance: 16 });
  }
  function collectArcDiscs(t) {
    drawnArcDiscs = [];
    const { view } = state;
    const ship = state.selected.size === 1 && view.phase === "planning" && state.mapEpoch === null &&
      display.overlays.moduleArcs && view.own.find(s => s.alive && local(s) && state.selected.has(s.id));
    if (!ship) return;
    const anchor = t.point(ship), draft = (view.submitted ? view.ownPending?.groups : state.groups)?.find(g => g.shipIds.includes(ship.id));
    for (const [i] of moduleArcRows(ship, draft).entries()) drawnArcDiscs.push({ x: anchor.x, y: anchor.y, r: 76 + i * 34 });
  }
  function drawModuleArcs(t, label) {
    const { view } = state, used = new Set();
    arcClearance = []; drawnArcDiscs = [];
    const ship = state.selected.size === 1 && view.phase === "planning" && state.mapEpoch === null &&
      display.overlays.moduleArcs && view.own.find(s => s.alive && local(s) && state.selected.has(s.id));
    if (ship) {
      const anchor = t.point(ship), draft = (view.submitted ? view.ownPending?.groups : state.groups)?.find(g => g.shipIds.includes(ship.id));
      const editable = arcEditable(ship);
      let picture;
      const contacts = () => picture ||= arcPointingContacts(ship, moduleArcContacts(ship));
      const mapRect = canvas.getBoundingClientRect();
      const hudRects = [...document.querySelectorAll(".planner,#commitStrip,#timeScrubber,.layer-stack,.mapTools,#status,#error,.header-strip")]
        .filter(el => !el.hidden && el.offsetParent !== null)
        .map(el => {
          const r = el.getBoundingClientRect();
          return { left: r.left - mapRect.left - 14, right: r.right - mapRect.left + 14, top: r.top - mapRect.top - 14, bottom: r.bottom - mapRect.top + 14 };
        });
      const insideHud = pt => hudRects.some(r => pt.x >= r.left && pt.x <= r.right && pt.y >= r.top && pt.y <= r.bottom);
      ctx.save();
      const flightHandles = state.markers.filter(m => ["leg-vector", "burn", "target-handle"].includes(m.kind));
      for (const [i, row] of moduleArcRows(ship, draft).entries()) {
        const { type, part, group, ids } = row;
        const key = JSON.stringify(ids), dragging = arcDrag?.key === key ? arcDrag : null;
        const edited = dragging ? { ...part, [dragging.field]: dragging.value,
          ...(dragging.field === "heading" ? { mode: dragging.cue ? "track" : "fixed", targetId: dragging.cue?.id ?? null } : {}) } : part;
        const aim = edited.mode === "fixed" ? edited : arcPointing(ship, edited, contacts());
        const heading = aim.unresolved ? edited.heading : aim.heading, width = edited.width;
        if (!Number.isFinite(heading) || !Number.isFinite(width)) continue;
        const screen = -heading - state.viewRotation, radius = 76 + i * 34, half = width / 2;
        drawnArcDiscs.push({ x: anchor.x, y: anchor.y, r: radius });
        const { 0: name, 1: color } = UI.glyphs[type];
        const task = group ? `${name} · ${group.name}` : name;
        const title = `${task}${ids.length > 1 ? ` (${ids.length} modules)` : ""}`;
        const drafted = !!(draft?.systems?.[type] || ids.some(id => Object.hasOwn(draft?.moduleMissions || {}, id)));
        const point = (angle, r) => ({ x: anchor.x + Math.cos(angle) * r, y: anchor.y + Math.sin(angle) * r });
        const sector = w => {
          ctx.beginPath();
          if (w < fullArc) ctx.moveTo(anchor.x, anchor.y);
          ctx.arc(anchor.x, anchor.y, radius, screen - w / 2, screen + w / 2); ctx.closePath();
        };
        ctx.strokeStyle = color + (aim.unresolved ? "66" : "aa");
        ctx.fillStyle = color + "0b";
        ctx.setLineDash(dragging || drafted || aim.unresolved ? [4, 4] : []);
        sector(aim.unresolved ? fullArc : width); ctx.fill(); ctx.stroke();
        if (!aim.unresolved && edited.mode === "auto" && !edited.targetId && aim.target && edited.focusWidth < width) {
          ctx.setLineDash([2, 4]); sector(edited.focusWidth); ctx.stroke();
        }
        ctx.setLineDash([]);
        const cue = dragging?.cue;
        if (cue) {
          const r = Math.max(15, cue.contact ? 15 : cue.marker.radius + 4);
          ctx.strokeStyle = color; ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.arc(cue.marker.x, cue.marker.y, r, 0, fullArc); ctx.stroke();
          const at = r > 32 ? dragging.drop : { x: cue.marker.x, y: cue.marker.y - r - 10 };
          label(at, `Track ${cue.name}`, color, 45, true);
          ctx.lineWidth = 1;
        } else if (dragging?.unavailable) {
          label(dragging.unavailable, "Cue unavailable to this hull", "#ffbd69", 45, true);
        }
        if (!editable) continue;
        const targetName = aim.target?.name || aim.target?.id || edited.targetId;
        const status = aim.unresolved ? " · cue unavailable" : edited.mode === "auto" ? " · auto" : edited.mode === "track" ? ` · tracking ${targetName}` : "";
        const aimTip = "Drag onto a delivered signal or body to track it. Drag into empty space or use arrows for a fixed heading. Enter: choose tracking target.";
        const handles = [
          ["heading", screen, `Aim ${title} · ${headingText(heading)}${status}\n${aimTip}`],
          ["width", screen - half, `Resize ${title} · ${number(degrees(width))}°${status}\nDrag or use arrow keys to change the configured width without changing the cue.`],
        ];
        for (const [field, angle, tip] of handles) {
          let r = radius, p = point(angle, r);
          while (arcClearance.some(m => Math.hypot(p.x - m.x, p.y - m.y) < 28) ||
              flightHandles.some(m => Math.hypot(p.x - m.x, p.y - m.y) < 28)) p = point(angle, r += 28);
          if (p.x < 14 || p.y < 14 || p.x > t.width - 14 || p.y > t.height - 14 || insideHud(p)) continue;
          if (r !== radius) {
            const edge = point(angle, radius); ctx.beginPath(); ctx.moveTo(edge.x, edge.y); ctx.lineTo(p.x, p.y); ctx.stroke();
          }
          moduleArcHandle(`${key}:${field}`, row, field, p, anchor, heading, tip + "\nShift + arrow: 15°.", used);
          if (dragging?.field === field && !cue && !dragging.unavailable)
            label(p, `${title} · ${number(degrees(dragging.value))}°`, color, 39);
        }
      }
      ctx.restore();
    }
    for (const [key, button] of arcButtons) if (!used.has(key)) {
      if (button === document.activeElement) canvas.focus({ preventScroll: true });
      button.remove(); arcButtons.delete(key);
    }
    arcLayer.hidden = !used.size;
    if (!sensorCueMenu.element.hidden && (!sensorCueAnchor.isConnected || !ship || !arcEditable(ship))) {
      const focused = sensorCueMenu.element.contains(document.activeElement);
      sensorCueMenu.close(false);
      if (focused) canvas.focus({ preventScroll: true });
    }
    if (!ship || arcDrag?.row.ship.id !== ship.id || !arcEditable(ship)) cancelModuleArc(false);
  }
  function moduleArcPointer(e, anchor) {
    const map = canvas.getBoundingClientRect();
    return Math.atan2(anchor.y + map.top - e.clientY, e.clientX - map.left - anchor.x);
  }
  function sensorCueAt(e, ship) {
    const marker = hit(e, m => m.kind === "contact" && !m.otherLayer) || hit(e, m => m.kind === "body" && !m.otherLayer);
    if (!marker) return {};
    const cue = sensorCues(ship).find(cue => marker.kind === "contact" ? cue.contact === marker.contact : !cue.contact && cue.id === marker.id);
    return cue ? { cue: { ...cue, marker } } : { unavailable: marker };
  }
  function updateModuleArcDrag(d, e) {
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 3 && !d.moved) return;
    const angle = moduleArcPointer(e, d.anchor);
    d.delta += arcAngle(angle - d.angle); d.angle = angle;
    d.moved = true;
    d.value = d.field === "width" ? arcWidth(d.row.part.width + 2 * d.delta) : arcAngle(d.heading + d.delta);
    const over = document.elementFromPoint(e.clientX, e.clientY);
    d.overMap = over === canvas || arcLayer.contains(over);
    if (d.field === "heading") {
      const { cue, unavailable } = d.overMap ? sensorCueAt(e, d.row.ship) : {};
      d.cue = cue; d.unavailable = unavailable;
      if (cue && !cue.contact) {
        const map = canvas.getBoundingClientRect();
        d.drop = { x: e.clientX - map.left, y: e.clientY - map.top };
      }
    }
  }
  function openSensorCueMenu(button, row) {
    const r = button.getBoundingClientRect(), cues = sensorCues(row.ship);
    const obstacles = [...document.querySelectorAll(".planner,.layer-stack,#commitStrip,#timeScrubber,.mapTools")]
      .filter(el => el.getClientRects().length).map(el => el.getBoundingClientRect());
    sensorCueAnchor = button;
    const systemName = UI.glyphs[row.type]?.[0]?.toLowerCase() || row.type;
    sensorCueMenu.open({ x: r.right, y: r.top, title: `Track with ${systemName}`, obstacles,
      actions: cues.length ? cues.map(cue => ({ id: cue.id, label: cue.name, glyph: cue.glyph,
        run: () => stageModuleArc(row, "heading", row.part.heading, cue.id) })) :
        [{ id: "no-cues", label: "No delivered signals or bodies", glyph: row.type, disabled: true }] });
  }
  arcLayer.addEventListener("pointerdown", e => {
    const arc = e.target.closest("button")?.arc;
    if (!arc || e.button !== 0) return;
    if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) { canvas.onpointerdown(e); return; }
    if (!arcEditable(arc.row.ship)) return;
    arcDrag = { ...arc, key: JSON.stringify(arc.row.ids), pointer: e.pointerId, angle: moduleArcPointer(e, arc.anchor),
      value: arc.field === "width" ? arc.row.part.width : arc.heading, delta: 0, x: e.clientX, y: e.clientY };
    arcLayer.setPointerCapture(e.pointerId);
  });
  arcLayer.addEventListener("pointermove", e => {
    if (arcDrag?.pointer !== e.pointerId) return;
    updateModuleArcDrag(arcDrag, e);
    if (arcDrag.moved) draw();
  });
  arcLayer.addEventListener("pointerup", e => {
    if (arcDrag?.pointer !== e.pointerId) return;
    const d = arcDrag;
    updateModuleArcDrag(d, e);
    cancelModuleArc(false);
    if (d.moved && !d.unavailable && (d.field !== "heading" || d.overMap))
      stageModuleArc(d.row, d.field, d.value, d.cue?.id);
    draw();
  });
  for (const type of ["pointercancel", "lostpointercapture"])
    arcLayer.addEventListener(type, e => { if (arcDrag?.pointer === e.pointerId) cancelModuleArc(); });
  arcLayer.addEventListener("keydown", e => {
    const button = e.target.closest("button"), arc = button?.arc;
    if (!arc || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key.toLowerCase() === display.keys.moduleArcs) {
      e.preventDefault(); setModuleArcs(false); return;
    }
    if ((e.key === "Enter" || e.key === " ") && arc.field === "heading") {
      e.preventDefault();
      if (!arcDrag && arcEditable(arc.row.ship)) openSensorCueMenu(button, arc.row);
      return;
    }
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    if (arcDrag) return;
    const { row, field, heading } = arc, step = radians(e.shiftKey ? 15 : 1) * (["ArrowLeft", "ArrowDown"].includes(e.key) ? -1 : 1);
    stageModuleArc(row, field, field === "width" ? arcWidth(row.part.width + step) : arcAngle(heading + step));
  });
  document.addEventListener("keydown", e => {
    if (arcDrag && e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); cancelModuleArc(); }
  }, true);
  const threatLayer = document.createElement("div");
  threatLayer.id = "edgeThreats"; threatLayer.setAttribute("aria-label", "Delivered off-screen threats");
  document.querySelector(".mapPanel").append(threatLayer);
  const progressLayer = document.createElement("div");
  progressLayer.id = "captureArcs"; progressLayer.setAttribute("aria-label", "Own capture progress");
  document.querySelector(".mapPanel").append(progressLayer);
  function centerThreat(contact) {
    if (!contact) return;
    timeNow();
    state.follow = null;
    // Layer switching keeps the same normal-space visual zoom; the contact itself is only delivered evidence.
    setLayer(contact.layer ?? 0);
    state.threatCursor = `${contact.ownerId}:${contact.id}`;
    centerCamera(contact); draw(); canvas.focus({ preventScroll: true });
  }
  function cycleThreats() {
    const contacts = deliveredThreats().sort((a, b) => a.id.localeCompare(b.id) || String(a.ownerId).localeCompare(String(b.ownerId)));
    const index = contacts.findIndex(c => `${c.ownerId}:${c.id}` === state.threatCursor);
    centerThreat(contacts[(index + 1) % contacts.length]);
  }
  function deliveredThreats() {
    const o = state.view;
    return (o?.contacts || []).filter(c => c.kind === "track" &&
      [c.x, c.y, c.deliveredAt].every(Number.isFinite) && c.deliveredAt <= o.time);
  }
  function renderMapProgress(t) {
    const o = state.view;
    const map = canvas.getBoundingClientRect(), panels = [...document.querySelectorAll(".planner,.layer-stack,.mapTools,#commitStrip,#timeScrubber,#meetupEditor,#objectiveInstrument,#extractionAlert")]
      .filter(el => el.getClientRects().length).map(el => el.getBoundingClientRect());
    const operations = o.own.filter(s => s.alive).flatMap(ship => [
      { ship, op: ship.extraction },
      ...(ship.inventory || []).filter(m => m.type === "capture" && m.hp > 0 && m.captureState)
        .map(m => ({ ship, op: m.captureState.extraction, bodyId: m.captureState.flight?.bodyId })),
    ]).filter(({ op }) => op?.active && ["working", "coupling"].includes(op.status));
    const arcs = [], used = new Set();
    for (const { ship, op, bodyId } of operations) {
      const body = o.bodies.find(b => b.id === (op.bodyId || bodyId));
      let target = body && state.layer === 0 ? body : local(ship) ? ship : null;
      if (!target || used.has(target.id)) continue;
      let q = t.point(target), radius = body === target ? Math.max(17, bodyRadius(body, t) + 7) : 18;
      if (target === body && panels.some(r => q.x + map.left + radius > r.left && q.x + map.left - radius < r.right &&
        q.y + map.top + radius > r.top && q.y + map.top - radius < r.bottom)) {
        if (!local(ship)) continue;
        target = ship; q = t.point(ship); radius = 18;
      }
      if (used.has(target.id)) continue;
      if (q.x + radius < 0 || q.x - radius > t.width || q.y + radius < 0 || q.y - radius > t.height) continue;
      used.add(target.id);
      const excavation = op.requiredExcavation ?? o.rules.excavationDwell, coupling = op.requiredCoupling ?? o.rules.captureDwell,
        remaining = Math.max(0, excavation - op.excavation) + Math.max(0, coupling - op.coupling),
        fraction = Math.max(0, Math.min(1, 1 - remaining / (excavation + coupling))),
        size = radius * 2 + 8;
      arcs.push(`<button class="capture-arc" style="left:${q.x - size / 2}px;top:${q.y - size / 2}px;width:${size}px;height:${size}px"
        aria-label="${esc(ship.name)} capture progress" data-tip="${esc(ship.name)} · ${op.status === "working" ? "Excavating" : "Coupling"}\n${durationText(remaining)} remaining if uninterrupted · own known work"
        data-progress="${fraction}"><svg viewBox="0 0 100 100" aria-hidden="true"><circle class="capture-arc-track" cx="50" cy="50" r="45"/>
        <circle cx="50" cy="50" r="45" pathLength="1" stroke-dasharray="${fraction} 1" transform="rotate(-90 50 50)"/></svg></button>`);
    }
    const html = arcs.join("");
    if (progressLayer.innerHTML !== html) progressLayer.innerHTML = html;
  }
  function renderThreats(t) {
    const map = canvas.getBoundingClientRect(), panels = [...document.querySelectorAll(
      ".layer-stack,.mapTools,.corner-controls,#commitStrip,#timeScrubber,#status,#error,.planner,#targetParameter,#meetupEditor,#objectiveInstrument,#extractionAlert")].filter(el => el.getClientRects().length);
    const obstacles = panels.map(el => { const r = el.getBoundingClientRect(); return { left: r.left - map.left, right: r.right - map.left,
      top: r.top - map.top, bottom: el.id === "error" ? t.height : r.bottom - map.top }; });
    const groups = UI.edgeThreats(deliveredThreats(), { time: state.view.time, layer: state.layer, scales: state.view.rules.layerScales,
      point: t.point, width: t.width, height: t.height, insets: UI.mapInsets(canvas, []), obstacles });
    const html = groups.map(g => {
      const c = g.contacts[0], age = Play.contactAge(state.view, c), extra = g.contacts.length - 1 + (g.overflow || 0);
      const listed = g.contacts.slice(0, 3), omitted = g.contacts.length - listed.length + (g.overflow || 0);
      const tip = listed.map(c => `${c.label || c.id}${c.stale ? " · last known" : ""} · observation age ${Play.contactAge(state.view, c) === null ? "unknown" : durationText(Play.contactAge(state.view, c))} · L${c.layer ?? 0}\nUncertainty ${Number.isFinite(c.positionSigma) ? "±" + number(c.positionSigma) + " km" : "unknown"}`).join("\n") +
        `\n${display.keys.threats.toUpperCase()}: cycle delivered threats${omitted ? ` · ${omitted} more off-screen` : ""}`;
      return `<button class="edge-threat" data-contact="${esc(c.id)}" data-owner="${esc(c.ownerId)}"
        style="left:${g.x - 31}px;top:${g.y - 16}px" aria-label="${esc(c.label || c.id)} off-screen threat" data-tip="${esc(tip)}">
        <svg class="glyph" viewBox="0 0 24 24" aria-hidden="true" style="transform:rotate(${g.angle}rad)"><path d="M7 5L15 12L7 19 M12 5L20 12L12 19"/></svg>
        <span>${age === null ? "AGE?" : age < 60 ? Math.floor(age) + "s" : Math.floor(age / 60) + "m"}${(c.layer ?? 0) !== state.layer ? ` L${c.layer ?? 0}` : ""}${extra ? ` +${extra}` : ""}</span></button>`;
    }).join("");
    if (threatLayer.innerHTML !== html) threatLayer.innerHTML = html;
  }
  threatLayer.onclick = e => {
    const button = e.target.closest("[data-contact]");
    if (button) centerThreat(deliveredThreats().find(c => c.id === button.dataset.contact && String(c.ownerId) === button.dataset.owner));
  };
  const burnCard = document.createElement("div");
  burnCard.id = "burnTooltip"; burnCard.className = "burn-tooltip"; burnCard.role = "tooltip"; burnCard.hidden = true;
  document.body.append(burnCard);
  let burnFocus = null;
  function hideBurnCard() {
    burnFocus?.removeAttribute("aria-describedby"); burnFocus = null; burnCard.hidden = true;
  }
  function showBurnCard(index, rect, focus = null) {
    const leg = index == null ? ["burn", "escape"].includes($("mission").value) && {
      mode: "burn", heading: radians($("heading").value), power: Number($("power").value) / 100, duration: Number($("burnDuration").value),
      ...($("emergencyPower").checked ? { emergencyPower: true } : {}),
    } : state.plot?.legs[index];
    if (leg?.mode !== "burn" || state.view?.phase !== "planning") return hideBurnCard();
    const scheduled = index == null ? null : plotSchedule().find(s => s.index === index);
    const acceleration = (index == null ? editableSelection()[0]?.acceleration || 0 : plannedAcceleration(index)) * leg.power * emergencyFactor(leg);
    const values = [["Start", `${scheduled ? Number.isFinite(scheduled.start) ? "+" + number(scheduled.start - state.view.time) + " s" : "After goal" : "Now"}`],
      ["Duration", `${number(leg.duration)} s`], ["Thrust", `${number(leg.power * 100 * emergencyFactor(leg))}%${leg.emergencyPower ? " · emergency" : ""}`],
      ["Acceleration", `${acceleration.toFixed(3)} km/s²`], ["Course", `${number(degrees(leg.heading))}°`],
      ["Propulsive Δv", `${number(acceleration * leg.duration)} km/s`]];
    const heat = selectedPath()?.heat, legHeat = index == null ? heat : heat?.legs?.find(l => l.legIndex === index);
    if (legHeat?.peakHeat > 0) values.push(["Peak heat", legHeat.peakHeat.toFixed(2)],
      ["Burnout risk", `${legHeat.burnoutProbability < .001 ? "<0.1" : number(legHeat.burnoutProbability * 100)}% any drive`],
      ["Expected", `${legHeat.expectedBurnouts.toFixed(2)} of ${heat.driveIds.length} drives`], ["Forecast", "assumes no burnout"]);
    if (burnFocus !== focus) hideBurnCard();
    burnFocus = focus; focus?.setAttribute("aria-describedby", burnCard.id);
    burnCard.innerHTML = `<strong>${index == null ? "Vector burn" : `Burn ${index + 1}`}</strong><dl>${values.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>`;
    burnCard.hidden = false;
    const obstacles = [...document.querySelectorAll(".planner,.layer-stack,#commitStrip,#timeScrubber,#objectiveInstrument,#extractionAlert")].filter(el => el.getClientRects().length).map(el => el.getBoundingClientRect());
    const path = selectedPath(), segments = [], t = transform(), map = canvas.getBoundingClientRect();
    for (let i = 1; i < (path?.points.length || 0); i++) {
      const a = path.points[i - 1], b = path.points[i];
      if (local(a) && local(b) && (a.segment ?? 0) === (b.segment ?? 0)) {
        const from = t.point(a), to = t.point(b);
        segments.push([{ x: from.x + map.left, y: from.y + map.top }, { x: to.x + map.left, y: to.y + map.top }]);
      }
    }
    const points = state.markers.filter(m => ["leg-start", "leg-vector", "leg-end", "burn", "ship"].includes(m.kind))
      .map(m => ({ x: m.x + map.left, y: m.y + map.top }));
    const p = UI.dockCallout({ width: burnCard.offsetWidth, height: burnCard.offsetHeight, anchor: { x: rect.left, y: rect.top },
      viewport: { width: innerWidth, height: innerHeight }, obstacles, segments, points });
    burnCard.style.left = `${p.x}px`; burnCard.style.top = `${p.y}px`;
  }
  function drawBurnPie(tip, power, index = null) {
    const center = { x: tip.x - 16, y: tip.y - 14 }, style = getComputedStyle(document.documentElement);
    UI.burnPie(ctx, center, power, { cyan: style.getPropertyValue("--accent").trim(),
      amber: style.getPropertyValue("--amber").trim(), bad: style.getPropertyValue("--bad").trim() });
    state.burnPies.push({ ...center, power, index, radius: 6.5 });
  }
  function centerCamera(point, radius, reanchor = true) {
    if (reanchor) state.calloutReanchor = true;
    const r = canvas.getBoundingClientRect(), pad = UI.mapInsets(canvas,
      state.view?.phase === "deployment" ? [document.querySelector(".ship-rail .assembly-field")] :
        state.view?.phase === "planning" && r.width > 780 ? [] : [document.querySelector(".planner")]);
    if (state.view?.phase === "deployment") { pad.left = Math.max(pad.left, 180); pad.top = Math.max(pad.top, 180); pad.bottom = Math.max(pad.bottom, 80); }
    if (state.view?.phase === "planning" && state.selected.size && !document.querySelector(".planner").hidden) {
      const side = (state.plannerPlacement?.dx ?? -1) < 0 ? "left" : "right";
      pad[side] = Math.max(pad[side], document.querySelector(".planner").offsetWidth + 60);
      pad.bottom = Math.max(pad.bottom, 112);
    }
    if (radius !== undefined) state.camera.radius = radius * Math.min(r.width, r.height) / Math.max(80, Math.min(r.width - pad.left - pad.right, r.height - pad.top - pad.bottom));
    const scale = Math.min(r.width, r.height) / (2 * state.camera.radius);
    const offset = rotateView({ x: (pad.left - pad.right) / (2 * scale), y: -(pad.top - pad.bottom) / (2 * scale) }, true);
    state.camera.x = point.x - offset.x;
    state.camera.y = point.y - offset.y;
  }
  const local = object => (object.layer ?? 0) === state.layer;
  function localGateways(n = state.layer) { return (state.view?.gateways || []).filter(g => g.layer === n); }
  function plannedLayer(index = state.plot?.index ?? 0) {
    let n = state.view.own.find(s => s.id === state.plot?.shipId)?.layer ?? editableSelection()[0]?.layer ?? 0;
    for (const leg of (state.plot?.legs || []).slice(0, index)) {
      if (["translate", "crash-translate"].includes(leg.mode) && leg.toLayer !== undefined) n = leg.toLayer;
    }
    return n;
  }
  function plannedAcceleration(index) {
    const ship = editableSelection()[0]; if (!ship?.modules.drive) return 0;
    let drives = ship.modules.drive;
    for (const leg of (state.plot?.legs || []).slice(0, index)) if (leg.mode === "crash-translate") drives -= Math.ceil(drives / 2);
    const lost = ship.modules.drive - drives, driveMass = state.view.physics?.drive?.mass || 0;
    if (!lost) return ship.acceleration;
    // Crash-translated drives ablate, so their mass leaves the hull as well as their force.
    const force = ship.acceleration && state.view.physics?.drive ? ship.modules.drive * state.view.physics.drive.maxForce : 0;
    const mass = force / ship.acceleration - lost * driveMass;
    return force && mass > 0 ? force * drives / ship.modules.drive / mass : ship.acceleration * drives / ship.modules.drive;
  }
  function setLayer(n) {
    if (!state.view || n === state.layer) return;
    const scales = state.view.rules.layerScales || [1, 0.25, 0.0625], ratio = scales[n] / scales[state.layer];
    state.camera.x *= ratio; state.camera.y *= ratio; state.camera.radius *= ratio;
    state.layer = n; $("layerSelect").value = n; state.follow = null; state.picked = null;
    $("mapSelection").textContent = "";
    render();
  }
  function lookThroughGateway(id) {
    const source = localGateways().find(g => g.id === id) || state.view.gateways.find(g => g.id === id);
    const endpoint = source && state.view.gateways.find(g => g.id === id && g.layer === source.toLayer);
    if (!endpoint) return;
    const picked = state.picked, text = $("mapSelection").textContent;
    setLayer(endpoint.layer);
    state.picked = picked; $("mapSelection").textContent = text;
    state.follow = null; centerCamera(endpoint); draw();
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
      canvas.animate([{ opacity: .45 }, { opacity: 1 }], { duration: 180, easing: "cubic-bezier(.16,1,.3,1)" });
  }
  $("layerSelect").onchange = () => setLayer(Number($("layerSelect").value));
  $("layerStrips").onclick = e => {
    const eye = e.target.closest("[data-faded-layer]");
    if (eye) {
      const n = Number(eye.dataset.fadedLayer);
      if (n === state.layer) return;
      display.fadedLayers[n] = !crossLayerStyle(n).visible;
      display.overlays.allLayers = Object.values(display.fadedLayers).some(Boolean);
      saveDisplay(); renderDisplay(); draw(); return;
    }
    const strip = e.target.closest("[data-layer]");
    if (strip) { setLayer(Number(strip.dataset.layer)); canvas.focus(); }
  };
  function toggleFadedLayers() {
    display.overlays.allLayers = !display.overlays.allLayers;
    if (display.overlays.allLayers && !Object.values(display.fadedLayers).some(Boolean))
      display.fadedLayers = { 0: true, 1: true, 2: true };
    saveDisplay(); renderDisplay(); draw();
  }
  $("allLayers").onclick = toggleFadedLayers;
  function renderLayers() {
    const o = state.view;
    if (!o) return;
    const temporal = state.mapEpoch === null ? o : (state.mapEpoch < o.time ? pastViewAt(state.mapEpoch, o) : Time.at(timeHistory, o, state.mapEpoch));
    const scales = o.rules.layerScales || [1, .25, .0625];
    $("layerSelect").value = state.layer;
    for (const n of [2, 1, 0]) {
      let strip = $("layerStrips").querySelector(`[data-layer="${n}"]`);
      if (!strip) {
        const row = document.createElement("div"); row.className = "layer-row";
        strip = document.createElement("button"); strip.dataset.layer = n;
        const eye = document.createElement("button"); eye.dataset.fadedLayer = n;
        eye.className = "layer-eye icon-button"; eye.innerHTML = UI.icon("eye");
        row.append(strip, eye); $("layerStrips").append(row);
      }
      const own = o.phase === "deployment" ? n === o.arrival.layer ? state.plan.ships.length : 0 : mapShips().filter(s => (s.layer ?? 0) === n && s.alive).length;
      const contacts = temporal.contacts.filter(c => (c.layer ?? 0) === n);
      const bearings = contacts.filter(c => c.kind === "bearing").length, ranged = contacts.length - bearings;
      const gateways = localGateways(n).length;
      strip.classList.add("layer-strip"); strip.setAttribute("aria-pressed", String(state.layer === n));
      const scale = scales[n] === 1 ? "1×" : `1/${1 / scales[n]}×`;
      strip.setAttribute("aria-label", `Layer ${n}, ${scale}, ${own} own ships, ${ranged} ranged ${ranged === 1 ? "contact" : "contacts"}, ${bearings} ${bearings === 1 ? "bearing" : "bearings"} without range, ${gateways} gateways. Shortcut ${n}`);
      strip.dataset.tip = `Layer ${n} (${scale}) · ${own} own · ${ranged} ranged${bearings ? `, ${bearings} bearing` : ""} · ${gateways} gateways · Key ${n}`;
      strip.dataset.tipPlacement = "left";
      strip.dataset.tipAnchor = ".layer-stack";
      strip.dataset.tipAvoid = ".layer-stack";
      strip.removeAttribute("title");
      strip.innerHTML = `<b>L${n}</b><span class="layer-scale">${scale}</span><span class="layer-pips"><span class="allied-pips">▸${own}</span><span class="contact-pips">◇${ranged}${bearings ? ` · ${bearings} brg` : ""}</span></span>`;
      const eye = strip.nextElementSibling, active = n === state.layer;
      const visible = !active && crossLayerStyle(n).visible;
      const icon = active || visible ? "eye" : "eyeOff";
      if (eye.dataset.icon !== icon) { eye.dataset.icon = icon; eye.innerHTML = UI.icon(icon); }
      eye.setAttribute("aria-label", `Show L${n} faded`);
      eye.setAttribute("aria-pressed", String(visible));
      eye.setAttribute("aria-disabled", String(active));
      eye.setAttribute("aria-description", active ? "Current layer is always visible." : `Toggle L${n} projection. ${display.keys.allLayers.toUpperCase()} toggles remembered faded layers.`);
      eye.dataset.tip = active ? "Current layer is always visible." : `Show L${n} faded · ${display.keys.allLayers.toUpperCase()}: toggle remembered layers`;
      eye.dataset.tipPlacement = "left";
      eye.dataset.tipAnchor = ".layer-stack";
      eye.dataset.tipAvoid = ".layer-stack";
    }
    $("allLayers").setAttribute("aria-pressed", String(display.overlays.allLayers));
    $("allLayers").title = `Faded layers (${display.keys.allLayers.toUpperCase()}) · restore remembered choices`;
    const master = $("overlayOptions").querySelector('[data-overlay="allLayers"]');
    if (master) master.checked = display.overlays.allLayers;
    $("overlayOptions").querySelectorAll("[data-display-layer]").forEach(input => {
      input.checked = display.fadedLayers[input.dataset.displayLayer];
    });
    const deck = document.querySelector(".command-deck");
    if (deck) {
      const panels = [...deck.children].filter(el => !el.hidden);
      deck.style.gridTemplateColumns = `repeat(${panels.length},minmax(0,1fr))`;
      panels.forEach((el, i) => {
        const tab = el.tagName === "DETAILS" ? el.querySelector("summary") : el;
        if (tab) tab.style.gridColumn = i + 1;
      });
    }
  }
  function openCrash() {
    const ships = editableSelection();
    if (!ships.length) return;
    if (ships.some(s => s.carryingRelic || !s.modules.drive)) return showError({ message: "Emergency translation requires live drives and is forbidden for a relic carrier." });
    const n = plannedLayer(state.plot?.legs.length ?? 0);
    $("crashLayer").innerHTML = [n - 1, n + 1].filter(k => k >= 0 && k <= 2).map(k => `<option value="${k}">Layer ${k}</option>`).join("");
    $("crashWarning").textContent = ships.map(s => {
      let drives = s.modules.drive;
      for (const leg of (state.plot?.legs || [])) if (leg.mode === "crash-translate") drives -= Math.ceil(drives / 2);
      return `${s.name}: predicted loss ${Math.ceil(drives / 2)} of ${drives} live drives.`;
    }).join(" ") + " Module IDs are destroyed in deterministic sorted order. Position scales; velocity does not. May strand the ship. No jump until you seal and roll out.";
    $("crashDialog").showModal();
  }
  $("crashTranslation").onclick = openCrash;
  $("cancelCrash").onclick = () => $("crashDialog").close();
  $("confirmCrash").onclick = () => {
    const flight = { mode: "crash-translate", toLayer: Number($("crashLayer").value) };
    $("crashDialog").close();
    if (state.plot) {
      if (state.plot.legs.at(-1)?.mode === "coast" && state.plot.legs.at(-1).duration === undefined) state.plot.legs.pop();
      state.plot.legs.push({ ...flight, timeout: 60 }); state.plot.index = state.plot.legs.length - 1; queuePlot();
    } else {
      state.baseFlight = flight; $("mission").value = flight.mode; queueDraft();
    }
  };
  // Gateway actions in a plotted sequence: fill/retarget the selected translate leg, or explicitly append a new leg.
  function gatewayPlan() {
    const p = state.plot; if (!p) return null;
    const selected = p.legs[p.index]?.mode === "translate" ? p.index : null;
    const append = p.legs.length - (p.legs.at(-1)?.mode === "coast" && p.legs.at(-1).duration === undefined ? 1 : 0);
    return { selected, selectedSource: selected === null ? null : plannedLayer(selected), append, appendSource: plannedLayer(append) };
  }
  function gatewayAction(kind) {
    const node = localGateways().find(g => g.id === state.picked), ships = editableSelection();
    if (!node || !ships.length || state.view.submitted) return;
    if (ships.some(s => s.carryingRelic || !s.modules.drive)) return showError({ message: "Translation requires live drives; the relic carrier cannot translate." });
    const plan = gatewayPlan();
    if (!plan) { $("mission").value = "translate"; missionContext(); $("gateway").value = node.id; queueDraft(); return; }
    if (kind === "selected" && plan.selected !== null) {
      if (plan.selectedSource !== state.layer)
        return showError({ message: `Leg ${plan.selected + 1} starts in L${plan.selectedSource}. Choose an L${plan.selectedSource} gateway, or select another leg.` });
      const leg = state.plot.legs[plan.selected];
      leg.nodeId = node.id; leg.toLayer = node.toLayer; state.plot.index = plan.selected;
    } else {
      if (plan.appendSource !== state.layer)
        return showError({ message: `A new leg ${plan.append + 1} would start in L${plan.appendSource}. Choose an L${plan.appendSource} gateway, or select an existing translate leg to retarget it.` });
      if (state.plot.legs.length > plan.append) state.plot.legs.pop();
      state.plot.legs.push({ mode: "translate", nodeId: node.id, toLayer: node.toLayer, timeout: 21600 });
      state.plot.index = state.plot.legs.length - 1;
    }
    state.targeting = false; state.targetSnapshot = null; queuePlot();
  }
  function focusGatewayExit(target, ids) {
    if (!state.forecastChosen && Number($("forecastHorizon").value) < 21600) $("forecastHorizon").value = "21600";
    const exit = state.view.gateways.find(g => g.id === target.id && g.layer === target.toLayer);
    if (exit) {
      state.exitMarkers.push({ ...exit, fromLayer: target.layer, shipIds: ids });
      setLayer(exit.layer); centerCamera(exit);
      $("layerToast").textContent = `PLOTTING L${exit.layer} · gateway exit`;
      $("layerToast").hidden = false;
      clearTimeout(state.layerToastTimer); state.layerToastTimer = setTimeout(() => { $("layerToast").hidden = true; }, 3600);
    }
  }
  $("translateNode").onclick = () => gatewayAction(Number.isInteger(gatewayPlan()?.selected) ? "selected" : "append");
  $("appendTranslateNode").onclick = () => gatewayAction("append");
  function allDisplayShips() {
    if (!state.view) return [];
    if (state.view.phase !== "deployment") return state.view.own;
    return Commands.deploymentPositions({ ...state.plan, arrivalGroups: state.arrivalGroups }, state.view.arrival)
      .map(ship => ({ ...ship, alive: true, editable: true }));
  }
  function displayShips() { return allDisplayShips().filter(local); }
  function gatewayName(gateway) {
    const address = /^(?:gate-\d+-\d+|node-l\d+-l\d+)-(\d+)-(\d+)$/.exec(gateway.id);
    const lower = gateway.lower ?? Math.min(gateway.layer, gateway.toLayer);
    const upper = gateway.upper ?? Math.max(gateway.layer, gateway.toLayer);
    const sector = gateway.sector ?? (address ? Number(address[2]) : null);
    const ring = gateway.ring ?? (address ? Number(address[1]) : null);
    const location = [Number.isInteger(sector) ? `sector ${sector + 1}` : "", ["inner", "middle", "outer"][ring]].filter(Boolean);
    return `Gateway L${lower}↔L${upper}${location.length ? " · " + location.join(" · ") : ""}`;
  }
  function deploymentMapGroups() {
    const origin = state.view.arrival.origin || { x: 0, y: 0, vx: 0, vy: 0 };
    return state.arrivalGroups.map(g => {
      const ids = arrivalShipIds(g), id = ids.includes(state.fleetSelection) ? state.fleetSelection : ids[0];
      const ship = state.plan.ships.find(s => s.id === id);
      if (state.view.arrival.placement?.fixed)
        return { ...allDisplayShips().find(s => s.id === id), name: arrivalGroupName(g) };
      return { ...ship, x: origin.x + state.view.arrival.radius * Math.cos(g.entryBearing), y: origin.y + state.view.arrival.radius * Math.sin(g.entryBearing),
        vx: origin.vx + g.speed * Math.cos(g.heading), vy: origin.vy + g.speed * Math.sin(g.heading), layer: state.view.arrival.layer,
        name: arrivalGroupName(g) };
    });
  }
  function mapShips() {
    if (state.mapEpoch === null) return allDisplayShips();
    if (state.mapEpoch < state.view.time) return pastViewAt(state.mapEpoch, state.view).own;
    return state.view.own.flatMap(s => {
      const path = timePaths().findLast(p => p.id === s.id), point = Time.pointAt(path, state.mapEpoch);
      return point ? [{ ...s, ...point }] : [];
    });
  }
  function fitSelection(encounter = false) {
    if (state.view.phase === "deployment") { fitDeployment(); return; }
    const all = mapShips().filter(local), points = all.filter(s => encounter ? s.editable && s.alive : state.selected.has(s.id) || s.id === state.fleetSelection);
    if (!points.length) return;
    if (!encounter && state.mapEpoch === null && state.formation?.open) {
      const m = state.formation, objective = formationPoint();
      points.push(...all.filter(s => m.shipIds.includes(s.id)));
      if (objective && local(objective)) points.push(objective);
      const paths = m.standing ? state.standingPaths : state.paths;
      points.push(...paths.filter(p => m.shipIds.includes(p.id) && p.formation?.slotAtArrival)
        .map(p => p.formation.slotAtArrival).filter(local));
      $("formationEditor").style.left = "";
    }
    if (state.mapEpoch !== null && state.mapEpoch < state.view.time) {
      const selected = [...points];
      for (const ship of selected) points.push(...Time.track(timeHistory, ship.id, state.mapEpoch, state.view).filter(local));
      const landmarks = [...localGateways(), ...(state.layer === 0 ? state.view.bodies.map(b =>
        ({ ...Time.bodyPose(state.view.bodies, b.id, state.mapEpoch), id: b.id })) : [])];
      const nearest = landmarks.sort((a, b) => Math.min(...selected.map(s => Math.hypot(a.x - s.x, a.y - s.y))) -
        Math.min(...selected.map(s => Math.hypot(b.x - s.x, b.y - s.y))))[0];
      if (nearest) points.push(nearest);
    }
    if (encounter) points.push(...state.view.contacts.filter(c => Number.isFinite(c.x) && all.some(s => s.editable && Math.hypot(c.x - s.x, c.y - s.y) < 20000)));
    const xs = points.map(p => p.x), ys = points.map(p => p.y);
    state.follow = null;
    centerCamera({ x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 },
      Math.max(encounter ? 3000 : 1000, Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * .8));
    draw();
  }
  function zoomCamera(factor, rect, x, y) {
    const camera = state.camera, radius = Math.max(100, Math.min(30000000, camera.radius / factor));
    if (rect && radius !== camera.radius) {
      const offset = rotateView({ x: x - rect.width / 2, y: rect.height / 2 - y }, true);
      const change = 2 * (camera.radius - radius) / Math.min(rect.width, rect.height);
      camera.x += offset.x * change;
      camera.y += offset.y * change;
    }
    camera.radius = radius;
    state.follow = null;
  }
  function zoom(factor) {
    zoomCamera(factor);
    draw();
  }
  function choose(id, additive = false, { keepLayer = false } = {}) {
    if (state.view.phase === "planning" && state.view.bodies.some(b => b.id === id)) {
      state.routeTarget = id; renderPublicRoutes(state.view);
    }
    const ship = (state.view.phase === "deployment" ? displayShips() : state.view.own).find(s => s.id === id);
    if (ship && !keepLayer && !local(ship)) setLayer(ship.layer ?? 0);
    state.picked = id;
    if (ship) {
      if (state.view.phase === "deployment") { state.fleetSelection = id; buildFleet(); }
      else { if (!additive) state.selected.clear(); if (additive && state.selected.has(id)) state.selected.delete(id); else state.selected.add(id); render(); loadSelection(); }
    }
    const p = ship || localGateways().find(g => g.id === id) || state.view.bodies.find(b => b.id === id) || state.view.contacts.find(c => c.id === id);
    $("mapSelection").textContent = p ? `${Number.isInteger(p.toLayer) ? gatewayName(p) : p.name || p.id} · L${p.layer ?? 0}${ship ? "" :
      p.kind === "bearing" ? ` / ${bearingText(p)} · RANGE UNKNOWN · OBS ${observationAge(state.view, p)}` :
      ["track", "cargo"].includes(p.kind) ? ` / ${p.stale ? "LAST KNOWN / " : ""}${number(state.view.time - p.deliveredAt)} s old${p.positionSigma ? ` / ±${number(p.positionSigma)} km` : ""}` :
      state.view.relic.securedSites?.[p.id] ? " / PICKED UP BY YOUR FLEET" :
      publicSite(p.id) ? " / PUBLIC START t0 · current occupancy unknown" :
      state.view.relic.candidates?.find(c => c.bodyId === p.id) ? ` / ${state.view.relic.candidates.find(c => c.bodyId === p.id).status}` : ""}` : "";
    draw();
  }
  function focusObject(id) {
    if (state.view.phase === "planning" && state.layer !== 0 && state.view.own.some(s => state.selected.has(s.id) && s.layer !== 0) &&
        state.view.bodies.some(b => b.id === id)) {
      state.routeTarget = id; state.picked = id; render(); return;
    }
    const group = state.view.phase === "deployment" && state.arrivalGroups.find(g => arrivalShipIds(g).includes(id));
    const p = (group ? deploymentMapGroups().find(s => arrivalShipIds(group).includes(s.id)) : allDisplayShips().find(s => s.id === id)) ||
      localGateways().find(g => g.id === id) || state.view.gateways.find(g => g.id === id) || state.view.bodies.find(s => s.id === id) || state.view.contacts.find(s => s.id === id);
    if (p?.kind === "bearing") {
      const origin = bearingOrigin(p);
      if (!origin) return;
      if (!local(origin)) setLayer(origin.layer);
      state.follow = null; centerCamera(origin); choose(id); return;
    }
    if (!p || !Number.isFinite(p.x)) return;
    setLayer(p.layer ?? 0); choose(id); state.follow = null; centerCamera(p, Math.max(1000, (p.radius || p.positionSigma || 250) * 4)); draw();
  }
  function rotateView(p, inverse = false) {
    const a = (state.viewRotation || 0) * (inverse ? -1 : 1), c = Math.cos(a), s = Math.sin(a);
    return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
  }
  function panView(dx, dy) {
    const d = rotateView({ x: dx, y: -dy }, true);
    state.camera.x -= d.x; state.camera.y -= d.y;
  }
  function transform() {
    const rect = canvas.getBoundingClientRect(), scale = Math.min(rect.width, rect.height) / (2 * state.camera.radius);
    const scales = state.view?.rules.layerScales || [1, .25, .0625];
    return { width: rect.width, height: rect.height, scale, world: p => {
      const q = rotateView({ x: (p.x - rect.width / 2) / scale, y: -(p.y - rect.height / 2) / scale }, true);
      return { x: state.camera.x + q.x, y: state.camera.y + q.y };
    }, point: p => {
      const ratio = scales[state.layer] / scales[p.layer ?? state.layer];
      const q = rotateView({ x: p.x * ratio - state.camera.x, y: p.y * ratio - state.camera.y });
      return { x: rect.width / 2 + q.x * scale, y: rect.height / 2 - q.y * scale };
    } };
  }
  function drawOtherLayers(t, label) {
    const o = state.mapEpoch === null ? state.view : state.mapEpoch < state.view.time ? pastViewAt(state.mapEpoch, state.view) : Time.at(timeHistory, state.view, state.mapEpoch);
    const tints = ["#00e5ff", "#b482ff", "#348aff"];
    for (const n of [0, 1, 2].filter(n => n !== state.layer && crossLayerStyle(n).visible)) {
      ctx.save(); ctx.globalAlpha *= crossLayerStyle(n).alpha; ctx.shadowBlur = 0;
      const objects = [
        ...mapShips().filter(s => (s.layer ?? 0) === n).map(s => ({ ...s, kind: "ship" })),
        ...o.contacts.filter(c => (c.layer ?? 0) === n && Number.isFinite(c.x)),
        ...localGateways(n).map(g => ({ ...g, kind: "gateway" })),
      ];
      for (const p of objects) {
        const q = t.point(p);
        if (q.x < 0 || q.x > t.width || q.y < 0 || q.y > t.height) continue;
        ctx.strokeStyle = p.kind === "gateway" ? "#ffbd38" : p.kind === "ship" ? tints[n] : "#ff367d";
        ctx.beginPath();
        if (p.kind === "ship") {
          UI.shipGlyph(q, -Math.atan2(p.vy, p.vx) - state.viewRotation).forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
          ctx.closePath();
        } else if (p.kind === "gateway") {
          UI.mapGlyph(ctx, p, q, UI.mapGlyphRadius(p), { glow: false, width: 1 });
        }
        else ctx.arc(q.x, q.y, 5, 0, Math.PI * 2);
        if (p.kind !== "gateway") ctx.stroke();
        state.fadedMarkers.push({ id: p.id, kind: p.kind, ...q, layer: n, radius: p.kind === "gateway" ? 14 : 10,
          name: p.kind === "gateway" ? `L${p.layer} → L${p.toLayer}` : p.name || p.id });
        if (p.kind === "gateway") state.layerDrawing.gateways.push({ id: p.id, layer: n, alpha: crossLayerStyle(n).alpha });
      }
      const past = state.mapEpoch !== null && state.mapEpoch < state.view.time;
      const paths = past ? o.own.map(s => ({ id: s.id, points: Time.track(timeHistory, s.id, state.mapEpoch, state.view) })) : timePaths();
      if (display.overlays.paths) for (const path of paths) {
        ctx.strokeStyle = path.draft ? "#00e5ff" : tints[n]; ctx.setLineDash(path.draft ? [5, 5] : []); ctx.beginPath();
        path.points.forEach((p, i) => {
          if ((p.layer ?? 0) !== n) return;
          const q = t.point(p), prior = path.points[i - 1];
          if (!prior || (prior.layer ?? 0) !== n || (prior.segment ?? 0) !== (p.segment ?? 0)) ctx.moveTo(q.x, q.y); else ctx.lineTo(q.x, q.y);
          state.layerDrawing.paths.push({ id: path.id, layer: n, alpha: crossLayerStyle(n).alpha });
        });
        ctx.stroke(); ctx.setLineDash([]);
      }
      ctx.restore();
    }
    if (state.mapEpoch === null || state.mapEpoch >= state.view.time) for (const id of state.selected) {
      const flight = state.plot?.shipId === id ? { mode: "sequence", legs: state.plot.legs } :
        state.groups.find(g => g.shipIds.includes(id) && g.flight)?.flight || state.view.own.find(s => s.id === id)?.flight;
      for (const leg of flight?.mode === "sequence" ? flight.legs : flight ? [flight] : []) {
        if (!leg.point || local(leg.point)) continue;
        const q = t.point(leg.point);
        ctx.save(); ctx.globalAlpha *= crossLayerStyle(leg.point.layer).alpha; ctx.shadowBlur = 0;
        ctx.strokeStyle = "#a5ece2"; ctx.strokeRect(q.x - 4, q.y - 4, 8, 8); ctx.restore();
        state.fadedMarkers.push({ id: `${id}-waypoint`, kind: "waypoint", name: "Waypoint", layer: leg.point.layer, ...q, radius: 10 });
      }
    }
  }
  function labelFadedObject(label) {
    const hovered = state.fadedMarkers.find(m => m.id === state.hoverFaded?.id && m.layer === state.hoverFaded.layer);
    if (hovered?.kind === "body" && targetBodyIds().has(hovered.id)) return;
    if (hovered) label(hovered, `${hovered.name} · L${hovered.layer}`, "#a4bbc7", 12);
  }
  function drawGatewayStubs(t, label) {
    if (state.mapEpoch !== null && state.mapEpoch < state.view.time) return;
    for (const path of timePaths()) {
      if (!display.overlays.paths && !state.selected.has(path.id)) continue;
      const flight = state.plot?.shipId === path.id ? { mode: "sequence", legs: state.plot.legs } :
        state.groups.find(g => g.shipIds.includes(path.id) && g.flight)?.flight || state.view.own.find(s => s.id === path.id)?.flight;
      const legs = flight?.mode === "sequence" ? flight.legs : flight ? [flight] : [];
      const target = [...legs].reverse().find(leg => leg.bodyId || leg.point || leg.targetId);
      const body = state.view.bodies.find(b => b.id === target?.bodyId);
      const destination = body?.name || (target?.point ? "waypoint" : target?.targetId);
      path.points.forEach((p, i) => {
        const before = path.points[i - 1];
        if (!before || (p.layer ?? 0) === (before.layer ?? 0) || !local(p) && !local(before)) return;
        if (before.mode === "crash-translate" || p.mode === "crash-translate") return;
        const leaving = local(before), point = leaving ? before : p;
        const gateway = legs.filter(leg => leg.mode === "translate" && leg.toLayer === p.layer)
          .map(leg => localGateways().find(g => g.id === leg.nodeId)).filter(Boolean)
          .sort((a, b) => Math.hypot(a.x - point.x, a.y - point.y) - Math.hypot(b.x - point.x, b.y - point.y))[0];
        if (!gateway) return;
        const q = t.point(gateway), prior = path.points[leaving ? Math.max(0, i - 2) : Math.min(path.points.length - 1, i + 1)];
        const v = t.point(prior), length = Math.hypot(v.x - q.x, v.y - q.y) || 1;
        const dx = (v.x - q.x) / length * 18, dy = (v.y - q.y) / length * 18;
        ctx.strokeStyle = path.draft ? "#00e5ff" : "#8cafff"; ctx.setLineDash(path.draft ? [3, 3] : []);
        ctx.beginPath(); ctx.moveTo(q.x, q.y); ctx.lineTo(q.x + dx, q.y + dy); ctx.stroke(); ctx.setLineDash([]);
        const text = leaving ? `→ L${p.layer}${destination ? ` · ${destination}` : ""}` : `L${before.layer} →`;
        const stub = { ...q, text, layer: state.layer, pathId: path.id };
        state.layerDrawing.stubs.push(stub);
        label({ x: q.x, y: q.y + (leaving ? 12 : -14) }, text, ctx.strokeStyle, state.selected.has(path.id) ? 14 : 5);
      });
    }
  }
  function celestialPoint(p) {
    return { ...p, layer: 0 };
  }
  function crossLayerStyle(sourceLayer, bodyId = null) {
    const faded = sourceLayer !== state.layer, target = faded && bodyId !== null && targetBodyIds().has(bodyId);
    return { visible: sourceLayer === state.layer || display.overlays.allLayers && display.fadedLayers[sourceLayer],
      alpha: faded ? target ? .65 : .4 : 1, faded, target, width: faded ? target ? 1.2 : 1 : UI.canvasStyle.reference };
  }
  function visibleBody(body) {
    return crossLayerStyle(0).visible || targetBodyIds().has(body.id);
  }
  function layerStroke(layer, width = UI.canvasStyle.reference, bodyId = null) {
    const style = crossLayerStyle(layer, bodyId);
    if (style.faded) { ctx.lineWidth = Math.min(width, style.width); ctx.shadowBlur = 0; ctx.stroke(); }
    else UI.glowStroke(ctx, width);
  }
  function bodyRadius(body, t) {
    return UI.mapGlyphRadius(body, body.radius * celestialScale(t));
  }
  function drawBodyGlyph(body, q, radius, relic) {
    const style = crossLayerStyle(0, body.id);
    ctx.save(); ctx.globalAlpha *= style.alpha;
    const options = { glow: !style.faded, width: style.faded ? style.width : UI.canvasStyle.secondary };
    const shape = UI.mapGlyph(ctx, body, q, radius, options), evidence = UI.relicMarkerKind(relic, body.id);
    if (evidence === "relic-fix" || evidence && display.overlays.evidence)
      UI.mapGlyph(ctx, { kind: evidence }, q, Math.max(12, radius + 4), options);
    ctx.restore();
    state.layerDrawing.bodies.push({ id: body.id, layer: 0, alpha: style.alpha, shape, radius });
  }
  function drawOrbitalTracks(t, bodies, epoch) {
    const targets = targetBodyIds();
    ctx.save(); const alpha = ctx.globalAlpha;
    for (const b of bodies.filter(b => b.parentId && visibleBody(b) && (display.overlays.orbits || targets.has(b.id)))) {
      const style = crossLayerStyle(0, b.id); ctx.globalAlpha = alpha * style.alpha;
      state.layerDrawing.orbits.push({ id: b.id, layer: 0, alpha: style.alpha });
      const parent = Time.bodyPose(bodies, b.parentId, epoch), moon = b.kind === "moon";
      const center = t.point(celestialPoint(parent));
      const scale = state.view.rules.layerScales[state.layer];
      const radius = b.orbitRadius * scale * t.scale;
      if (radius < 3) continue;
      ctx.strokeStyle = (moon ? "#b5a0ff" : "#ffbd38") + (style.faded ? "" : "40"); ctx.lineWidth = style.width;
      ctx.setLineDash(moon ? [2, 4] : [5, 6]); ctx.beginPath(); ctx.arc(center.x, center.y, radius, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
      const count = UI.orbitArrowCount(radius);
      if (!count) continue;
      const arrow = UI.orbitArrowSize(radius);
      ctx.beginPath();
      for (let i = 0; i < count; i++) {
        const angle = i * Math.PI * 2 / count, direction = -b.direction;
        const x = center.x + radius * Math.cos(angle), y = center.y + radius * Math.sin(angle);
        const dx = -Math.sin(angle) * direction, dy = Math.cos(angle) * direction;
        ctx.moveTo(x - dx * arrow - dy * arrow * .6, y - dy * arrow + dx * arrow * .6); ctx.lineTo(x + dx * arrow * .7, y + dy * arrow * .7);
        ctx.lineTo(x - dx * arrow + dy * arrow * .6, y - dy * arrow - dx * arrow * .6);
      }
      ctx.stroke();
    }
    ctx.restore();
  }
  function changedCourses() {
    const ids = new Set(state.invalidDrafts);
    for (const group of state.groups) {
      if (group.flight || group.systems?.surfaceAvoidance !== undefined ||
        group.moduleMissions && Object.keys(group.moduleMissions).length) for (const id of group.shipIds) ids.add(id);
    }
    for (const op of state.reconfigure) for (const id of [op.shipId, op.childId, op.targetId]) if (id) ids.add(id);
    return ids;
  }
  function currentDraftWarnings() {
    return state.previewing ? [] : (state.previewWarnings || []).filter(w => !state.invalidDrafts.has(w.shipId));
  }
  function timePaths() {
    const changed = changedCourses();
    return [...state.standingPaths.filter(p => !changed.has(p.id)).map(p => ({ ...p, draft: false })),
      ...state.paths.filter(p => !state.previewing && changed.has(p.id) && !state.invalidDrafts.has(p.id))
        .map(p => ({ ...p, staged: true, draft: !state.view.submitted }))];
  }
  function visibleCourse(path) {
    return display.overlays.paths || state.plot?.shipId === path.id ||
      path.draft && state.selected.has(path.id) && $("mission").value === "burn";
  }
  function bodyArrivals() {
    if (state.view.phase === "deployment") {
      const route = assemblyBodyRoute();
      if (!route) return [];
      const body = state.view.bodies.find(b => b.id === route.bodyId), time = state.view.time + route.time;
      const pose = Time.bodyPose(state.view.bodies, body.id, time);
      return [{ bodyId: body.id, time, pose, pathId: route.shipId, draft: true, seed: true,
        end: { ...pose, x: pose.x + body.radius + 80 }, from: route.candidate.lowExit }];
    }
    return timePaths().filter(p => state.selected.has(p.id)).flatMap(path => {
      const ship = state.view.own.find(s => s.id === path.id);
      const flight = (path.staged ? state.groups : state.view.ownPending?.groups)?.find(g => g.shipIds.includes(path.id) && g.flight)?.flight ?? ship?.flight;
      return Time.arrivals(path, flight, state.view.bodies, state.view.time).map(a => ({ ...a, pathId: path.id, draft: path.draft }));
    });
  }
  function assemblyBodyRoute() {
    if (state.view?.phase !== "deployment") return null;
    const review = state.arrivalReview?.candidates?.length && !state.arrivalReview.searching ? state.arrivalReview : state.arrivalDraft;
    const candidate = review?.candidates?.[0];
    return candidate && Number.isFinite(candidate.time) ? { ...review, candidate, time: candidate.time } : null;
  }
  function targetBodyIds() {
    if (state.view.phase === "deployment") {
      const route = assemblyBodyRoute();
      return new Set(route ? [route.bodyId] : []);
    }
    return new Set([...state.selected].flatMap(id => {
      const flight = state.plot?.shipId === id ? { mode: "sequence", legs: state.plot.legs } :
        state.groups.find(g => g.shipIds.includes(id) && g.flight)?.flight || state.view.own.find(s => s.id === id)?.flight;
      return (flight?.mode === "sequence" ? flight.legs : flight ? [flight] : []).map(leg => leg.bodyId).filter(Boolean);
    }));
  }
  const bodyArcCache = new Map();
  let bodyArcBodies;
  function celestialScale(t) {
    return t.scale * (state.layer === 0 ? 1 : state.view.rules.layerScales[state.layer]);
  }
  function cachedBodyArc(bodyId, horizon, t) {
    if (bodyArcBodies !== state.view.bodies) { bodyArcCache.clear(); bodyArcBodies = state.view.bodies; }
    const key = `${bodyId}:${state.view.time}:${horizon}:${state.layer}:${celestialScale(t)}`;
    if (!bodyArcCache.has(key)) {
      if (bodyArcCache.size >= 128) bodyArcCache.delete(bodyArcCache.keys().next().value);
      bodyArcCache.set(key, Time.bodyArc(state.view.bodies, bodyId, state.view.time, horizon, celestialScale(t)));
    }
    return bodyArcCache.get(key);
  }
  const bodyColor = body => body.kind === "moon" ? "#b5a0ff" : "#ffbd38";
  const bodyTimeTag = seconds => Time.tag(seconds).replace(/^T/, "");
  function strokeBodyArc(bodyId, horizon, t, color, width = 1.5) {
    const points = cachedBodyArc(bodyId, horizon, t);
    ctx.strokeStyle = color; ctx.setLineDash([]); ctx.beginPath();
    points.forEach((pose, i) => {
      const p = t.point(celestialPoint(pose));
      if (!i) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
    });
    layerStroke(0, width, bodyId);
  }
  function bodyGhost(t, body, pose, time, kind, color, alpha, fill = false) {
    const q = t.point(celestialPoint(pose)), radius = Math.max(6, body.radius * celestialScale(t));
    const style = crossLayerStyle(0, body.id);
    ctx.save(); ctx.globalAlpha *= alpha; ctx.strokeStyle = color; ctx.lineWidth = style.faded ? style.width : 1.5; ctx.setLineDash([]);
    ctx.beginPath(); ctx.arc(q.x, q.y, radius, 0, Math.PI * 2); ctx.stroke();
    // Never wash the entire viewport when zoomed tightly onto a star or large body ghost.
    if (fill && radius <= Math.min(t.width, t.height) * 0.42) { ctx.globalAlpha *= .1; ctx.fillStyle = color; ctx.fill(); }
    ctx.restore();
    state.bodyHorizonMarkers.push({ id: body.id, kind, ...q, radius: Math.max(10, radius), time });
    return q;
  }
  function drawBodyHorizons(t, label) {
    state.bodyHorizons = []; state.bodyHorizonMarkers = []; state.bodyTurnTicks = [];
    ctx.save(); const alpha = ctx.globalAlpha;
    const o = state.view, horizon = mapHorizon(), targets = targetBodyIds();
    const arrivals = state.mapEpoch !== null && state.mapEpoch < o.time ? [] : bodyArrivals();
    const duration = o.phase === "deployment" ? o.commandLimits?.defaultDuration ?? o.rules.strategicTurn : Number($("duration").value);
    for (const body of o.bodies.filter(b => b.parentId && visibleBody(b)).sort((a, b) => (b.kind === "moon") - (a.kind === "moon"))) {
      const style = crossLayerStyle(0, body.id); ctx.globalAlpha = alpha * style.alpha;
      const relevant = targets.has(body.id), hovered = state.hoverBody === body.id, focused = state.picked === body.id;
      const arcEnd = Math.max(horizon, ...arrivals.filter(a => a.bodyId === body.id).map(a => a.time - o.time));
      const pose = Time.bodyPose(o.bodies, body.id, o.time + horizon), color = bodyColor(body);
      const live = t.point(celestialPoint(Time.bodyPose(o.bodies, body.id, state.mapEpoch ?? o.time)));
      state.bodyHorizonMarkers.push({ id: body.id, kind: "body-live", ...live, radius: Math.max(9, body.radius * celestialScale(t)) });
      if (display.overlays.orbits || relevant && !arrivals.some(a => a.bodyId === body.id)) {
        strokeBodyArc(body.id, arcEnd, t, color);
        const q = bodyGhost(t, body, pose, o.time + horizon, "body-horizon", color, .45);
        const basis = o.phase === "deployment" ? assemblyBodyRoute() ? "geometric seed horizon" : "first turn" : "forecast";
        if (!style.faded && (hovered || focused || relevant) && !arrivals.some(a => a.bodyId === body.id && Math.abs(a.time - o.time - horizon) < 1))
          label(q, `${body.name} · ${bodyTimeTag(horizon)} · ${basis}`, color, 13, true);
        state.bodyHorizons.push({ bodyId: body.id, start: o.time, time: o.time + horizon, arcEnd: o.time + arcEnd, pose, ...q });
      }
      if ((relevant || hovered || focused) && duration > 0 && duration < horizon &&
        (display.overlays.orbits || relevant)) {
        const p = Time.bodyPose(o.bodies, body.id, o.time + duration), q = t.point(celestialPoint(p));
        const next = t.point(celestialPoint(Time.bodyPose(o.bodies, body.id, o.time + duration + 1)));
        const dx = next.x - q.x, dy = next.y - q.y, speed = Math.hypot(dx, dy) || 1;
        ctx.save(); ctx.strokeStyle = "#70ffb6"; ctx.lineWidth = 1.5; ctx.setLineDash([]);
        ctx.beginPath(); ctx.moveTo(q.x - dy / speed * 5, q.y + dx / speed * 5);
        ctx.lineTo(q.x + dy / speed * 5, q.y - dx / speed * 5); ctx.stroke(); ctx.restore();
        const tick = { id: body.id, kind: "body-turn", ...q, radius: 9, time: o.time + duration };
        state.bodyTurnTicks.push(tick); state.bodyHorizonMarkers.push(tick);
        if (!style.faded && state.hoverBodyTick === body.id)
          label(q, `${body.name} · ${bodyTimeTag(duration)} · ${o.phase === "deployment" ? "first turn" : "requested turn"} ≤`, "#70ffb6", 16, true);
      }
    }
    ctx.restore();
  }
  function drawBodyArrivals(t, label) {
    state.bodyGhosts = [];
    if (state.mapEpoch !== null && state.mapEpoch < state.view.time) return;
    const drawn = new Set();
    for (const a of bodyArrivals()) {
      const body = state.view.bodies.find(b => b.id === a.bodyId);
      const style = crossLayerStyle(0, body.id);
      const color = bodyColor(body);
      const key = `${a.bodyId}:${a.time}:${a.draft}`;
      ctx.save(); ctx.globalAlpha *= style.alpha;
      let q = t.point(celestialPoint(a.pose));
      if (!drawn.has(key)) {
        strokeBodyArc(a.bodyId, a.time - state.view.time, t, color, 2);
        q = bodyGhost(t, body, a.pose, a.time, "body-arrival", color, .85, true);
        if (!style.faded) label(q, `${body.name} @ ${bodyTimeTag(a.time - state.view.time)}${a.seed ? " geometric seed" : a.confirmed ? " arrival" : a.geometry ? " capture geometry" : " forecast end"}`,
          color, 18, true, '500 13px "IBM Plex Sans Condensed", "Arial Narrow", sans-serif');
        drawn.add(key);
      }
      if (a.end) {
        const end = t.point(celestialPoint(a.end)); ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
        if (a.from) {
          const from = t.point(celestialPoint(a.from)); ctx.beginPath(); ctx.moveTo(from.x, from.y); ctx.lineTo(end.x, end.y); ctx.stroke();
        }
        ctx.setLineDash([]); ctx.beginPath(); ctx.moveTo(end.x, end.y); ctx.lineTo(q.x, q.y); ctx.stroke();
        ctx.strokeRect(end.x - 3, end.y - 3, 6, 6);
      }
      ctx.restore();
      state.bodyGhosts.push({ ...a, x: q.x, y: q.y });
    }
  }
  function bearingOrigin(c) {
    if (!Number.isFinite(c.bearing)) return null;
    if (Number.isFinite(c.receiverX) && Number.isFinite(c.receiverY))
      return { x: c.receiverX, y: c.receiverY, layer: c.layer ?? 0 };
    const ship = state.view?.own?.find(s => s.id === (c.receiverId ?? c.ownerId));
    return ship && Number.isFinite(ship.x) && Number.isFinite(ship.y) ? { x: ship.x, y: ship.y, layer: c.layer ?? ship.layer ?? 0 } : null;
  }
  function drawContactBearing(c, o, t, label, mode = "", { cluster = null, bearingCount = 0 } = {}) {
    const origin = bearingOrigin(c);
    if (!origin) return;
    const from = t.point(origin), angle = c.bearing + state.viewRotation;
    const dx = Math.cos(angle), dy = -Math.sin(angle);
    let start = 0, end = Infinity;
    // Clip the forward ray even when the measured receiver position is off screen.
    for (const [at, d, limit] of [[from.x, dx, t.width], [from.y, dy, t.height]]) {
      if (Math.abs(d) < 1e-12) {
        if (at < 0 || at > limit) return;
      } else {
        const a = -at / d, b = (limit - at) / d;
        start = Math.max(start, Math.min(a, b)); end = Math.min(end, Math.max(a, b));
      }
    }
    if (end <= start) return;
    const live = !mode, selected = live && c.id === state.picked;
    const highlighted = selected || live && c.id === state.hoverContact;
    const clues = display.overlays.spectra && (o.rules ?? state.view.rules)?.signatureLaw ?
      UI.bandStrip(c.bands, o.time)?.seen : null;
    const capture = clues?.some(b => b.kind === "capture" && b.state === "present");
    let cue = Math.min(end, Math.max(140, start + 24));
    for (let step = 0; step < 3; step++) {
      const px = from.x + dx * cue, py = from.y + dy * cue;
      let pushed = false;
      for (const disc of drawnArcDiscs) {
        const dist = Math.hypot(px - disc.x, py - disc.y);
        if (dist < disc.r + 30) {
          // Solve forward ray distance to exit the drawn module-arc disc cleanly.
          const rx = from.x - disc.x, ry = from.y - disc.y, rad = disc.r + 32;
          const b = rx * dx + ry * dy, det = b * b - (rx * rx + ry * ry - rad * rad);
          if (det >= 0) {
            const exitDist = -b + Math.sqrt(det);
            if (exitDist > cue && exitDist <= end - 20) { cue = exitDist; pushed = true; }
          }
        }
      }
      if (!pushed) break;
    }
    const maxSafe = Math.max(start + 16, end - 36);
    if (cue > maxSafe) cue = maxSafe;
    const q = {
      x: Math.max(28, Math.min(t.width - 126, from.x + dx * cue)),
      y: Math.max(48, Math.min(t.height - 86, from.y + dy * cue)),
    };
    const ultraDense = !!(cluster && !highlighted && bearingCount > 40 && !display.overlays.evidence);
    const denseRayColor = ultraDense ? "#ff639b12" : bearingCount > 80 ? "#ff639b18" : bearingCount > 24 ? "#ff639b28" : "#ff639b48";
    ctx.save();
    ctx.strokeStyle = highlighted ? "#ff83b0" : capture ? "#ff639b9e" : cluster ? denseRayColor : "#ff639b70";
    ctx.lineWidth = highlighted ? 1.5 : 1;
    ctx.setLineDash(capture ? [9, 4, 2, 4] : [5, 6]);
    ctx.beginPath(); ctx.moveTo(from.x + dx * start, from.y + dy * start);
    const drawnEnd = display.overlays.evidence || highlighted ? end : ultraDense ? Math.min(end, Math.max(start + 16, Math.min(cue, 84))) : cue;
    ctx.lineTo(from.x + dx * drawnEnd, from.y + dy * drawnEnd); ctx.stroke();
    if (!cluster || highlighted || bearingCount <= 24) {
      ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(q.x - dx * 7 - dy * 4, q.y - dy * 7 + dx * 4);
      ctx.lineTo(q.x, q.y); ctx.lineTo(q.x - dx * 7 + dy * 4, q.y - dy * 7 - dx * 4); ctx.stroke();
    }
    ctx.restore();
    if (live) state.markers.push({ id: c.id, kind: "contact", contact: c, ...q, radius: 11 });
    if (cluster && !highlighted) {
      const sector = Math.floor((((c.bearing * 180 / Math.PI) % 360) + 360) % 360 / 30);
      const bucket = cluster.get(sector) || { count: 0, sx: 0, sy: 0, capture: false, firstId: c.id, angle: c.bearing, dense: bearingCount > 24 };
      bucket.count++; bucket.sx += q.x; bucket.sy += q.y; bucket.capture ||= !!capture;
      cluster.set(sector, bucket);
      return;
    }
    const glyphs = clues?.map(b => ({ kind: b.kind, weak: b.state === "weak" }));
    label(live ? { ...q, contactId: c.id } : q,
      `${mode ? `${mode} · ` : ""}${highlighted ? `${bearingText(c)} · ` : capture ? "CAPTURE BAND · " : ""}NO RANGE${highlighted ? ` · ${observationAge(o, c)}` : ""}`,
      "#ff83b0", highlighted ? 19 : 3, true, UI.canvasStyle.labelFont, glyphs);
    if (selected && c.crossFix?.status === "ambiguous")
      label({ x: q.x, y: q.y + 16 }, "CROSS-FIX AMBIGUOUS", "#ff83b0", 18, true);
  }
  function flushBearingClusters(cluster, label, mode = "") {
    if (!cluster || !cluster.size) return;
    for (const b of cluster.values()) {
      const cx = b.sx / b.count, cy = b.sy / b.count;
      if (b.dense) {
        const a = b.angle + state.viewRotation, dx = Math.cos(a), dy = -Math.sin(a);
        ctx.save(); ctx.strokeStyle = "#ff83b0bb"; ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.moveTo(cx - dx * 8 - dy * 5, cy - dy * 8 + dx * 5);
        ctx.lineTo(cx, cy); ctx.lineTo(cx - dx * 8 + dy * 5, cy - dy * 8 - dx * 5); ctx.stroke();
        ctx.restore();
      }
      const deg = Math.round(normDegrees(b.angle));
      const text = `${mode ? `${mode} · ` : ""}${b.count} bearing${b.count === 1 ? "" : "s"} (${deg}°) · ${b.capture ? "CAPTURE · " : ""}NO RANGE`;
      label({ x: cx, y: cy, contactId: b.firstId }, text, "#ff83b0", 4, true);
    }
  }
  function drawIncomingBearings(ship, q, t, { subtle = false } = {}) {
    const groups = ship.incomingBeams?.groups;
    if (!groups?.length) return;
    ctx.save();
    for (const g of groups) {
      if (!Number.isFinite(g.bearing)) continue;
      const a = g.bearing + state.viewRotation, dx = Math.cos(a), dy = -Math.sin(a);
      const len = subtle ? 38 : 68;
      ctx.strokeStyle = subtle ? "#ff4f7b80" : "#ff4f7bcc";
      ctx.lineWidth = subtle ? 1 : 1.4;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(q.x + dx * 12, q.y + dy * 12);
      ctx.lineTo(q.x + dx * len, q.y + dy * len);
      ctx.stroke();
      ctx.setLineDash([]);
      // Small inward chevron showing beam arrival direction without implying range or origin.
      const tipX = q.x + dx * 16, tipY = q.y + dy * 16;
      ctx.beginPath();
      ctx.moveTo(tipX + dx * 5 - dy * 3, tipY + dy * 5 + dx * 3);
      ctx.lineTo(tipX, tipY);
      ctx.lineTo(tipX + dx * 5 + dy * 3, tipY + dy * 5 - dx * 3);
      ctx.stroke();
    }
    ctx.restore();
  }
  function drawDestroyedMarker(q, ringRadius = 11, alpha = 1) {
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.fillStyle = "rgba(28, 15, 9, 0.78)";
    ctx.beginPath();
    ctx.arc(q.x, q.y, ringRadius, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#ff9a4d";
    ctx.lineWidth = 1.6;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.arc(q.x, q.y, ringRadius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = "#ffb878";
    ctx.beginPath();
    ctx.moveTo(q.x - 5.5, q.y - 5.5); ctx.lineTo(q.x + 5.5, q.y + 5.5);
    ctx.moveTo(q.x + 5.5, q.y - 5.5); ctx.lineTo(q.x - 5.5, q.y + 5.5);
    UI.glowStroke(ctx);
    ctx.restore();
  }
  function drawPlaybackEffects(effects, t) {
    for (const eff of effects) {
      if ((eff.layer ?? 0) !== state.layer) continue;
      const fade = Math.max(0.15, 1 - eff.age / Math.max(0.5, eff.persist));
      ctx.save();
      ctx.globalAlpha = fade;
      if (eff.kind === "shot" && Number.isFinite(eff.x) && Number.isFinite(eff.y)) {
        const a = t.point(eff);
        let b = Number.isFinite(eff.targetX) && Number.isFinite(eff.targetY) ? t.point({ x: eff.targetX, y: eff.targetY, layer: eff.layer }) : null;
        if (!b && Number.isFinite(eff.bearing)) {
          const ang = eff.bearing + state.viewRotation, len = Math.min(260, Math.max(72, (eff.range || 180) * t.scale));
          b = { x: a.x + Math.cos(ang) * len, y: a.y - Math.sin(ang) * len };
        }
        if (b) {
          ctx.strokeStyle = "#4ce8ff";
          ctx.lineWidth = 2.0 + fade * 1.1;
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
          UI.glowStroke(ctx, UI.canvasStyle.primary);
          ctx.strokeStyle = "#e6fcff";
          ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
          // Outgoing directional chevron at 60% along own laser beam so own outgoing fire is unmistakable.
          const mx = a.x + (b.x - a.x) * 0.6, my = a.y + (b.y - a.y) * 0.6;
          const ang = Math.atan2(b.y - a.y, b.x - a.x);
          ctx.strokeStyle = "#e6fcff"; ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(mx - Math.cos(ang - 0.5) * 7, my - Math.sin(ang - 0.5) * 7);
          ctx.lineTo(mx, my);
          ctx.lineTo(mx - Math.cos(ang + 0.5) * 7, my - Math.sin(ang + 0.5) * 7);
          ctx.stroke();
        }
        ctx.fillStyle = "#d9fbff";
        ctx.beginPath(); ctx.arc(a.x, a.y, 3.0 + fade * 1.4, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = "#4ce8ff";
        ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.arc(a.x, a.y, 8 + (1 - fade) * 14, 0, Math.PI * 2); ctx.stroke();
      } else if (eff.kind === "incoming-beam" && Number.isFinite(eff.x) && Number.isFinite(eff.bearing)) {
        const q = t.point(eff), ang = eff.bearing + state.viewRotation, dx = Math.cos(ang), dy = -Math.sin(ang);
        const startX = q.x + dx * 98, startY = q.y + dy * 98;
        // Translucent bearing-uncertainty wedge (shows observed bearing cone without implying source range).
        const halfSpread = Math.max(0.035, Math.min(0.32, Number.isFinite(eff.bearingSigma) ? eff.bearingSigma : 0.05));
        const wedgeR = 132;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(q.x, q.y);
        ctx.arc(q.x, q.y, wedgeR, -(ang + halfSpread), -(ang - halfSpread));
        ctx.closePath();
        ctx.fillStyle = "rgba(255, 79, 123, 0.10)";
        ctx.fill();
        ctx.strokeStyle = "rgba(255, 132, 163, 0.34)";
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(q.x, q.y); ctx.lineTo(q.x + Math.cos(ang + halfSpread) * wedgeR, q.y - Math.sin(ang + halfSpread) * wedgeR);
        ctx.moveTo(q.x, q.y); ctx.lineTo(q.x + Math.cos(ang - halfSpread) * wedgeR, q.y - Math.sin(ang - halfSpread) * wedgeR);
        ctx.stroke();
        ctx.restore();
        ctx.strokeStyle = "#ff4f7b";
        ctx.lineWidth = 1.8 + fade;
        ctx.setLineDash([7, 4]);
        ctx.beginPath(); ctx.moveTo(startX, startY); ctx.lineTo(q.x, q.y);
        UI.glowStroke(ctx, UI.canvasStyle.primary);
        ctx.setLineDash([]);
        // Inward chevron showing observed incoming bearing without implying source range.
        const inAng = Math.atan2(q.y - startY, q.x - startX);
        const ax = q.x - Math.cos(inAng) * 14, ay = q.y - Math.sin(inAng) * 14;
        ctx.strokeStyle = "#ff84a3"; ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(ax - Math.cos(inAng - 0.5) * 7, ay - Math.sin(inAng - 0.5) * 7);
        ctx.lineTo(ax, ay);
        ctx.lineTo(ax - Math.cos(inAng + 0.5) * 7, ay - Math.sin(inAng + 0.5) * 7);
        ctx.stroke();
        ctx.strokeStyle = "#ff84a3";
        ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.arc(q.x, q.y, 7 + (1 - fade) * 18, 0, Math.PI * 2); ctx.stroke();
      } else if (eff.kind === "shield" && Number.isFinite(eff.x)) {
        const q = t.point(eff);
        ctx.strokeStyle = "#00e5ff";
        ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.arc(q.x, q.y, 11 + (1 - fade) * 12, 0, Math.PI * 2);
        UI.glowStroke(ctx);
      } else if ((eff.kind === "damage" || eff.kind === "kill") && Number.isFinite(eff.x)) {
        const q = t.point(eff);
        ctx.strokeStyle = "#ff9a4d";
        ctx.lineWidth = eff.kind === "kill" ? 2.4 : 1.8;
        const r = (eff.kind === "kill" ? 14 : 9) + (1 - fade) * (eff.kind === "kill" ? 30 : 18);
        ctx.beginPath(); ctx.arc(q.x, q.y, r, 0, Math.PI * 2);
        UI.glowStroke(ctx, UI.canvasStyle.primary);
        if (eff.kind === "kill") {
          ctx.strokeStyle = "#ffd0a1";
          ctx.lineWidth = 1.3;
          ctx.beginPath(); ctx.arc(q.x, q.y, r * 0.52, 0, Math.PI * 2); ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(q.x - 10, q.y - 10); ctx.lineTo(q.x + 10, q.y + 10);
          ctx.moveTo(q.x + 10, q.y - 10); ctx.lineTo(q.x - 10, q.y + 10);
          ctx.stroke();
        }
      } else if (eff.kind === "blast" && Number.isFinite(eff.x)) {
        const q = t.point(eff), r = Math.max(8, (eff.radius || 25) * t.scale);
        ctx.strokeStyle = "#ffbd38";
        ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.arc(q.x, q.y, r * (0.4 + 0.6 * (1 - fade)), 0, Math.PI * 2);
        UI.glowStroke(ctx);
      }
      ctx.restore();
    }
  }
  function drawTimeMap(t, label, circle) {
    const epoch = state.mapEpoch, now = state.view, past = epoch < now.time;
    const view = past ? pastViewAt(epoch, now) : Time.at(timeHistory, now, epoch);
    state.timeView = view; state.bodyGhosts = [];
    const clockLabel = past ? elapsed(epoch) : `PROJECTED · ${elapsed(epoch)}`;
    if ($("phaseReadout").textContent !== clockLabel) $("phaseReadout").textContent = clockLabel;
    const tracked = view.contacts.filter(c => c.kind === "track").length;
    const bearings = view.contacts.filter(c => c.kind === "bearing").length;
    const contactCounts = `${tracked} ship track${tracked === 1 ? "" : "s"} · ${bearings} bearing${bearings === 1 ? "" : "s"}`;
    $("relicSummary").textContent = past ? contactCounts : `DELIVERED NOW · ${contactCounts}`;
    $("relicSummary").dataset.tip = past ? `Private own playback at ${Time.tag(epoch - now.time)}. No later deliveries or hidden opponent state.` : "Only delivered evidence; projected motion is conditional.";
    $("objectiveScore").innerHTML = past ? `${objectiveReadout(view)}` : `NOW ${state.timeHUD?.find(h => h.id === "objectiveScore")?.html || ""}`;
    $("objectiveScore").title = past ? "Own recorded boundary score, not later outcomes." : "Live score at NOW; no score prediction.";
    $("objectiveScore").setAttribute("aria-label", `${$("objectiveScore").textContent}. ${$("objectiveScore").title}`);
    drawOrbitalTracks(t, now.bodies, epoch);
    drawBodyHorizons(t, label);
    for (const b of now.bodies.filter(visibleBody)) {
      const pose = celestialPoint(Time.bodyPose(now.bodies, b.id, epoch)), q = t.point(pose);
      const radius = bodyRadius(b, t);
      const color = bodyColor(b);
      drawBodyGlyph(b, q, radius, view.relic);
      if (state.layer !== 0) {
        state.fadedMarkers.push({ id: b.id, name: b.name, kind: "body", ...q, layer: 0, radius: 10 });
        if (targetBodyIds().has(b.id)) label(q, `${b.name} · L0`, "#ffcf68", 14, true);
        continue;
      }
      const candidate = view.relic?.candidates?.find(c => c.bodyId === b.id);
      const fixed = view.relic?.fix?.kind === "body" && view.relic.fix.bodyId === b.id ||
        view.relic?.anchored?.fixes?.some(f => f.bodyId === b.id);
      const secured = view.relic?.securedSites?.[b.id];
      const operation = view.relic?.operations?.some(c => c.bodyId === b.id);
      if (fixed || secured || candidate && display.overlays.evidence || operation || b.kind !== "moon" || state.camera.radius < 500000)
        label(q, b.name + (secured ? " · picked up" : fixed ? " · delivered fix" : candidate && display.overlays.evidence ? ` · ${candidate.status} ${Math.round(candidate.confidence * 100)}%` : "") +
          (operation ? " · extraction-like" : ""), fixed || candidate ? "#cbb8ff" : color, fixed ? 10 : 3);
    }
    for (const g of localGateways()) {
      const q = t.point(g); UI.mapGlyph(ctx, g, q);
      if (past && view.own.filter(local).some(s => state.selected.has(s.id) &&
        localGateways().every(other => Math.hypot(g.x - s.x, g.y - s.y) <= Math.hypot(other.x - s.x, other.y - s.y))))
        label(q, `L${g.layer} ↔ L${g.toLayer} · public gateway`, "#ffcf68", 5);
    }
    if (past) {
      const localOwn = view.own.filter(local);
      const pastClusterLabel = new Map(), pastClusterSuppressed = new Set(), pastGlyphSuppressed = new Set();
      if (localOwn.length >= 3) {
        const clusterable = localOwn.filter(s => s.alive && !state.selected.has(s.id));
        const visited = new Set();
        for (const s of clusterable) {
          if (visited.has(s.id)) continue;
          const p = t.point(s), group = [s];
          visited.add(s.id);
          for (const other of clusterable) {
            if (visited.has(other.id)) continue;
            const q2 = t.point(other);
            if (Math.hypot(q2.x - p.x, q2.y - p.y) <= 28) { visited.add(other.id); group.push(other); }
          }
          if (group.length >= 3) {
            pastClusterLabel.set(group[0].id, `${group[0].name} +${group.length - 1}`);
            for (let i = 1; i < group.length; i++) {
              pastClusterSuppressed.add(group[i].id);
              if (group.length >= 4 && Math.hypot(t.point(group[i]).x - p.x, t.point(group[i]).y - p.y) <= 16)
                pastGlyphSuppressed.add(group[i].id);
            }
          }
        }
      }
      for (const s of localOwn) {
        const q = t.point(s);
        ctx.strokeStyle = s.alive ? "#4ca8ff99" : "#ff9a4d88";
        ctx.beginPath();
        let previous;
        for (const p of (s.trail || ownTrackPoints(s, epoch, now)).filter(p => p.time <= epoch && local(p))) {
          const pt = t.point(p);
          if (!previous || p.segment !== previous.segment || p.layer !== previous.layer) ctx.moveTo(pt.x, pt.y); else ctx.lineTo(pt.x, pt.y);
          previous = p;
        }
        ctx.lineTo(q.x, q.y);
        UI.glowStroke(ctx);
        if (s.alive) {
          if (!pastGlyphSuppressed.has(s.id)) {
            const heading = Number.isFinite(s.vx) && Number.isFinite(s.vy) && Math.hypot(s.vx, s.vy) > 1e-6 ?
              -Math.atan2(s.vy, s.vx) - state.viewRotation : 0;
            ctx.fillStyle = s.carryingRelic ? "#b482ff" : "#348aff";
            fillShipGlyph(UI.shipGlyph(q, heading));
            if (pastClusterLabel.has(s.id)) {
              ctx.save(); ctx.strokeStyle = "#4ca8ff99"; ctx.lineWidth = 1.1;
              ctx.beginPath(); ctx.arc(q.x, q.y, 11, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
            }
          }
          if (state.selected.has(s.id)) UI.selectionBrackets(ctx, q);
          if (!pastClusterSuppressed.has(s.id))
            label(q, pastClusterLabel.get(s.id) || s.name, s.carryingRelic ? "#cbb8ff" : "#a8d4ff", 7, true);
        } else {
          drawDestroyedMarker(q);
          label(q, `${s.name} · DESTROYED`, "#ffb478", 18, true);
        }
      }
      drawPlaybackEffects(playbackEffectsAt(epoch, view, now), t);
    } else {
      for (const path of timePaths()) {
        if (!display.overlays.paths && !state.selected.has(path.id)) continue;
        ctx.strokeStyle = path.draft ? "#00e5ff" : "#348aff88"; ctx.setLineDash(path.draft ? [4, 4] : []);
        ctx.beginPath();
        path.points.forEach((p, i) => {
          if (!local(p)) return;
          const q = t.point(p), previous = path.points[i - 1];
          if (!previous || !local(previous) || previous.layer !== p.layer || previous.segment !== p.segment) ctx.moveTo(q.x, q.y); else ctx.lineTo(q.x, q.y);
        });
        UI.glowStroke(ctx, path.draft ? UI.canvasStyle.primary : UI.canvasStyle.secondary); ctx.setLineDash([]);
        const p = Time.pointAt(path, epoch);
        if (!p || !local(p)) continue;
        const q = t.point(p); ctx.strokeRect(q.x - 5, q.y - 5, 10, 10);
        label(q, `${now.own.find(s => s.id === path.id)?.name || path.id} ${path.draft ? "△ draft" : "◇ standing"}`, path.draft ? "#00e5ff" : "#8cafff", 8, true);
      }
      drawBodyArrivals(t, label);
    }
    collectArcDiscs(t);
    const localTimeContacts = view.contacts.filter(local);
    const timeBearingCount = localTimeContacts.filter(c => c.kind === "bearing").length;
    const timeBearingCluster = timeBearingCount > 4 ? new Map() : null;
    for (const c of localTimeContacts) {
      if (c.kind === "track" && Number.isFinite(c.x)) {
        const q = t.point(c);
        ctx.strokeStyle = "#ff639b"; ctx.setLineDash([2, 4]);
        circle(c, Math.max(5 / t.scale, c.positionSigma || 1), "#ff639b88", [2, 4]);
        ctx.strokeRect(q.x - 4, q.y - 4, 8, 8); ctx.setLineDash([]);
        label(q, `${humanContactName(c.id)} · ${past ? "recorded" : c.projected ? "CV assumption" : "no velocity · last fix"} · ±${number(c.positionSigma || 0)} km`, "#ff83b0", 6, true);
      } else if (c.kind === "bearing") drawContactBearing(c, view, t, label, past ? "" : "LAST DELIVERED", { cluster: timeBearingCluster, bearingCount: timeBearingCount });
    }
    flushBearingClusters(timeBearingCluster, label, past ? "" : "LAST DELIVERED");
    const relic = view.relic;
    for (const cargo of [...(relic?.ownCargo || []), ...(relic?.mobile?.tracks || []).filter(t => t.fix).map(t => ({ ...t.fix, id: t.id }))]) {
      let pose = cargo, sigma = cargo.projectedPositionSigma ?? cargo.positionSigma ?? 0;
      if (!past && cargo.shipId) {
        const path = timePaths().findLast(p => p.id === cargo.shipId), predicted = Time.pointAt(path, epoch);
        if (!predicted) continue;
        pose = predicted;
      } else if (!past && Number.isFinite(cargo.vx) && Number.isFinite(cargo.vy)) {
        const age = Math.max(0, epoch - cargo.epoch);
        pose = { ...cargo, x: cargo.x + cargo.vx * age, y: cargo.y + cargo.vy * age };
        sigma = (cargo.positionSigma || 0) + age * Math.max(.001, cargo.velocitySigma ?? 1);
      }
      if (!local(pose)) continue;
      const q = t.point(pose);
      ctx.strokeStyle = "#cbb8ff"; ctx.beginPath(); ctx.moveTo(q.x, q.y - 8); ctx.lineTo(q.x + 8, q.y); ctx.lineTo(q.x, q.y + 8); ctx.lineTo(q.x - 8, q.y); ctx.closePath(); ctx.stroke();
      if (!cargo.shipId && display.overlays.evidence) circle(pose, sigma, "#bba3ff66", [3, 4]);
      label(q, cargo.shipId ? `◇ own cargo · ${past ? "recorded" : "own forecast"}` : `${humanContactName(cargo.id)} · ${past ? "recorded" : "CV assumption"} · ±${number(sigma)} km`, "#cbb8ff", 9, true);
    }
    drawOtherLayers(t, label); drawGatewayStubs(t, label); labelFadedObject(label);
    if (past) {
      const badge = view.fromReplay ?
        `RECORDED · live frames · no later evidence` :
        `RECORDED · snapshot · no later evidence`;
      ctx.save();
      ctx.font = UI.canvasStyle.labelFont;
      const bw = ctx.measureText(badge).width + 14;
      const bx = 14, by = 78;
      ctx.fillStyle = "rgba(4, 12, 20, 0.90)";
      ctx.strokeStyle = "rgba(0, 229, 255, 0.48)";
      ctx.lineWidth = 1;
      ctx.fillRect(bx, by, bw, 22);
      ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, 21);
      ctx.fillStyle = "#7beeff";
      ctx.fillText(badge, bx + 7, by + 15);
      ctx.restore();
    }
    $("scale").textContent = past ? `${number(100 / t.scale)} km / 100 px` : `${number(100 / t.scale)} km / 100 px · projected`;
  }
  let wheelFrame = 0;
  function flushWheelDraw(paint = true) {
    if (!wheelFrame) return;
    cancelAnimationFrame(wheelFrame);
    wheelFrame = 0;
    if (paint) drawMap();
  }
  function draw() {
    flushWheelDraw(false);
    if (!state.view) return;
    renderTime();
    renderLayers();
    drawMap();
    drawAdjutantPings();
  }
  function drawAdjutantPings() {
    if (!adjutantPings.length) return;
    const now = performance.now(), t = transform(), reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (let i = adjutantPings.length - 1; i >= 0; i--) {
      const ping = adjutantPings[i], age = now - ping.start;
      if (age >= 6000) { adjutantPings.splice(i, 1); continue; }
      if (ping.layer !== state.layer) continue;
      const { x, y } = t.point(ping), color = ping.tone === "amber" ? "#ffbd38" : "#00e5ff";
      if (x < -34 || y < -34 || x > t.width + 34 || y > t.height + 34) continue;
      ctx.save();
      ctx.strokeStyle = ctx.fillStyle = color; ctx.lineWidth = 1.25;
      ctx.globalAlpha = Math.min(1, (6000 - age) / 650);
      ctx.beginPath();
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        ctx.moveTo(x + dx * 6, y + dy * 6); ctx.lineTo(x + dx * 17, y + dy * 17);
      }
      ctx.stroke();
      ctx.font = UI.canvasStyle.numberFont; ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
      const width = ctx.measureText(ping.label).width;
      const left = Math.max(4, Math.min(t.width - width - 8, x + 23)), base = Math.max(16, Math.min(t.height - 4, y - 10));
      ctx.fillStyle = "#02090f"; ctx.fillRect(left - 3, base - 12, width + 6, 16);
      ctx.fillStyle = color; ctx.fillText(ping.label, left, base);
      for (let i = 0; i < 2; i++) {
        const cycle = reduced ? .2 + i * .35 : (age / 950 + i * .5) % 1;
        ctx.globalAlpha = (1 - cycle) * Math.min(.85, (6000 - age) / 650);
        ctx.beginPath(); ctx.arc(x, y, 9 + cycle * 24, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.restore();
    }
    if (adjutantPings.length && !adjutantFrame)
      adjutantFrame = requestAnimationFrame(() => { adjutantFrame = null; drawMap(); drawAdjutantPings(); });
  }
  function drawMap() {
    const o = state.view; if (!o) return;
    const follow = state.follow && mapShips().find(s => s.id === state.follow && local(s));
    if (follow) centerCamera(follow, undefined, false);
    $("focusShip").setAttribute("aria-pressed", String(!!state.follow));
    const t = transform(), dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(t.width * dpr) || canvas.height !== Math.round(t.height * dpr)) { canvas.width = Math.round(t.width * dpr); canvas.height = Math.round(t.height * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, t.width, t.height);
    ctx.font = UI.canvasStyle.labelFont; ctx.lineWidth = UI.canvasStyle.reference; ctx.shadowBlur = 0;
    state.markers = []; state.fadedMarkers = []; state.labelBounds = []; state.targetBounds = []; state.burnPies = [];
    state.layerDrawing = { bodies: [], orbits: [], paths: [], gateways: [], stubs: [] }; const labels = [];
    $("vectorReadout").hidden = true;
    function label(q, text, color, priority = 0, fit = false, font = UI.canvasStyle.labelFont, glyph = null) { labels.push({ ...q, text, color, priority, fit, font, glyph }); }
    // Emergency power: bolt glyph + multiplier + forecast heat/risk beside the leg's vector annotation.
    function emergencyLabel(q, flight, legIndex) {
      if (!flight?.emergencyPower) return;
      const heat = heatText(selectedPath()?.heat, legIndex);
      label(q, `${number(emergencyFactor(flight))}× thrust${heat ? " · " + heat : ""}`, "#ffbd69", 23, false, UI.canvasStyle.numberFont, "emergency");
    }
    function circle(p, radius, color, dash = []) {
      const q = t.point(p); ctx.beginPath(); ctx.setLineDash(dash); ctx.strokeStyle = color; ctx.arc(q.x, q.y, radius * t.scale, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
    }
    if (state.mapEpoch !== null) {
      drawModuleArcs(t, label);
      UI.impactConsentControl($("impactConsent"), {});
      threatLayer.hidden = progressLayer.hidden = true;
      drawTimeMap(t, label, circle);
      paintMapLabels(labels, t);
      placeContactBands();
      return;
    }
    threatLayer.hidden = progressLayer.hidden = o.phase === "deployment";
    if (o.phase !== "deployment") { renderThreats(t); renderMapProgress(t); }
    drawOrbitalTracks(t, o.bodies, o.time);
    drawBodyHorizons(t, label);
    drawOtherLayers(t, label);
    if (o.phase === "deployment" && state.layer === o.arrival.layer) {
      const attackerArc = o.arrival.placement?.phase && o.arrival.threatSector;
      const half = attackerArc?.halfWidth ?? o.arrival.halfWidth, a = attackerArc?.centre ?? o.arrival.bearing,
        radius = attackerArc ? o.scenario.attackerDistance : o.arrival.radius,
        origin = o.arrival.origin || { x: 0, y: 0 }, center = t.point(origin);
      // Opposite entry quadrants are public; no opposing fleet or hidden placement is consulted.
      for (const [bearing, color, title] of (attackerArc ? [[a, "#ffbd38", "PUBLIC ATTACKER ARC"]] : o.scenario ? [[a, "#348aff", "ALLIED ENTRY"]] :
        [[a, "#348aff", "ALLIED ENTRY"], [a + Math.PI, "#ff4773", "OPPOSING ENTRY"]])) {
        const rPx = radius * t.scale, a0 = -bearing - state.viewRotation - half, a1 = -bearing - state.viewRotation + half;
        // Subtle outer wash + crisp 2px holographic arc + radial end ticks
        ctx.save();
        ctx.beginPath(); ctx.arc(center.x, center.y, rPx, a0, a1);
        ctx.lineWidth = attackerArc ? 5 : 7; ctx.strokeStyle = color + "1c"; ctx.stroke();
        ctx.beginPath(); ctx.arc(center.x, center.y, rPx, a0, a1);
        ctx.lineWidth = attackerArc ? 2 : 2.2; ctx.strokeStyle = color + "cc"; ctx.stroke();
        for (const endA of [a0, a1]) {
          ctx.beginPath();
          ctx.moveTo(center.x + (rPx - 7) * Math.cos(endA), center.y + (rPx - 7) * Math.sin(endA));
          ctx.lineTo(center.x + (rPx + 7) * Math.cos(endA), center.y + (rPx + 7) * Math.sin(endA));
          ctx.lineWidth = 1.4; ctx.strokeStyle = color + "cc"; ctx.stroke();
        }
        ctx.restore();
        const q = t.point({ x: origin.x + radius * Math.cos(bearing), y: origin.y + radius * Math.sin(bearing) });
        q.x += title === "ALLIED ENTRY" ? -24 : 24; q.y += 54;
        label(q, title, color, 12, true);
      }
    }
    circle({ x: 0, y: 0 }, o.rules.outerRadius * (o.rules.layerScales?.[state.layer] ?? 1), "#557687", [7, 6]);
    $("gatewayAction").hidden = true;
    const activeRouteGateways = new Set([
      ...(state.plot?.legs || []).map(l => l.nodeId).filter(Boolean),
      ...state.groups.flatMap(g => [g.flight?.nodeId, ...(g.flight?.legs || []).map(l => l.nodeId)]).filter(Boolean),
      ...o.own.filter(s => s.alive).flatMap(s => [s.flight?.nodeId, ...(s.flight?.legs || []).map(l => l.nodeId)]).filter(Boolean),
      ...state.prototypes.map(p => p.target?.id).filter(Boolean),
    ]);
    const transitMode = $("mission")?.value === "translate" && state.selected.size > 0;
    const transitFeatured = new Set();
    if (transitMode) {
      if ($("gateway")?.value) transitFeatured.add($("gateway").value);
      const lead = o.own.find(s => state.selected.has(s.id) && s.alive && (s.layer ?? 0) === state.layer);
      const inward = localGateways().filter(g => g.toLayer < state.layer);
      const pool = inward.length ? inward : localGateways();
      const nearest = lead ? [...pool].sort((a, b) => Math.hypot(a.x - lead.x, a.y - lead.y) - Math.hypot(b.x - lead.x, b.y - lead.y)) : pool;
      for (const g of nearest.slice(0, 3)) transitFeatured.add(g.id);
    }
    for (const g of localGateways()) {
      const q = t.point(g);
      if (q.x < -20 || q.x > t.width + 20 || q.y < -20 || q.y > t.height + 20) continue;
      const featured = state.picked === g.id || state.hoverGateway === g.id || activeRouteGateways.has(g.id) || transitFeatured.has(g.id);
      const wideZoom = state.camera.radius > 1200000;
      const alpha = featured ? 1 : wideZoom ? 0.16 : 0.20;
      ctx.save();
      ctx.globalAlpha = alpha;
      if (!featured && wideZoom) {
        ctx.strokeStyle = "#f2c166"; ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(q.x, q.y - 3); ctx.lineTo(q.x + 3, q.y); ctx.lineTo(q.x, q.y + 3); ctx.lineTo(q.x - 3, q.y);
        ctx.closePath(); ctx.stroke();
      } else {
        UI.mapGlyph(ctx, g, q);
      }
      ctx.restore();
      state.markers.push({ id: g.id, kind: "gateway", ...q, radius: 14 });
      state.layerDrawing.gateways.push({ id: g.id, layer: state.layer, alpha });
      if (featured && !state.exitMarkers.some(m => m.id === g.id && local(m)))
        label(q, `L${state.layer} → L${g.toLayer}`, "#a5ece2", state.picked === g.id || state.hoverGateway === g.id ? 14 : 8);
      if (state.picked === g.id && targetMenu.element.hidden && !state.prototypes.some(p => p.target.id === g.id)) {
        const action = $("gatewayAction"), ships = editableSelection();
        action.hidden = false;
        $("gatewayLabel").textContent = `L${state.layer} → L${g.toLayer} · aperture ${number(g.aperture)} km`;
        const plan = gatewayPlan(), blocked = !ships.length || ships.some(s => s.carryingRelic || !s.modules.drive) || o.submitted || o.phase !== "planning";
        const unset = Number.isInteger(plan?.selected) && !state.plot.legs[plan.selected].nodeId;
        $("translateNode").textContent = ships.some(s => s.carryingRelic) ? "Relic carrier: translation forbidden" :
          !plan ? `Arm → L${g.toLayer}` : plan.selected !== null ? `${unset ? "Set" : "Retarget"} leg ${plan.selected + 1}: L${plan.selectedSource} → L${g.toLayer}` :
          `Append leg ${plan.append + 1}: L${plan.appendSource} → L${g.toLayer}`;
        $("translateNode").disabled = blocked || !!plan && (plan.selected !== null ? plan.selectedSource : plan.appendSource) !== state.layer;
        $("appendTranslateNode").hidden = !plan || plan.selected === null;
        if (plan) $("appendTranslateNode").textContent = `Append leg ${plan.append + 1}: L${plan.appendSource} → L${g.toLayer}`;
        $("appendTranslateNode").disabled = blocked || !plan || plan.appendSource !== state.layer;
        $("gatewayNote").textContent = !plan || blocked ? "" : [
          plan.selected !== null && plan.selectedSource !== state.layer ? `Leg ${plan.selected + 1} starts in L${plan.selectedSource}; choose a gateway there.` : "",
          plan.appendSource !== state.layer ? `A new leg ${plan.append + 1} would start in L${plan.appendSource}.` : "",
          plan.selected === null ? "Select a translate leg chip to retarget it." : ""].filter(Boolean).join(" ");
      }
    }
    for (const b of o.bodies.filter(visibleBody)) {
      const q = t.point(celestialPoint(b)), radius = bodyRadius(b, t);
      if (q.x + radius < 0 || q.x - radius > t.width || q.y + radius < 0 || q.y - radius > t.height) continue;
      drawBodyGlyph(b, q, radius, o.relic);
      if (state.layer !== 0) {
        state.fadedMarkers.push({ id: b.id, name: b.name, kind: "body", ...q, layer: 0, radius: Math.max(14, radius) });
        if (targetBodyIds().has(b.id)) label(q, `${b.name} · L0`, "#ffcf68", 14, true);
        continue;
      }
      const candidate = o.relic.candidates?.find(c => c.bodyId === b.id);
      const fixed = o.relic.location?.kind === "body" && o.relic.location.bodyId === b.id;
      const secured = o.relic.securedSites?.[b.id];
      const starting = publicSite(b.id);
      if (starting) {
        const r = radius + 7;
        ctx.strokeStyle = "#baabed"; ctx.beginPath(); ctx.moveTo(q.x, q.y - r); ctx.lineTo(q.x + r, q.y);
        ctx.lineTo(q.x, q.y + r); ctx.lineTo(q.x - r, q.y); ctx.closePath(); ctx.stroke();
        label(q, `${b.name} / ◇ PUBLIC START t0`, "#baabed", 9);
      }
      if (!starting && !fixed && !(candidate && display.overlays.evidence) && (b.kind !== "moon" || state.camera.radius < 500000)) label(q, b.name, "#8ca4aa", b.kind === "star" ? 12 : 4);
      if (secured) label({ x: q.x, y: q.y + (starting ? 15 : 0) }, `${b.name} / ◇ OWN PICKUP`, "#85beb5", 7);
      else if (!fixed && candidate && display.overlays.evidence) label(q,
        `${b.name} / ${candidate.status} ${Math.round(candidate.confidence * 100)}% / ${number(o.time - candidate.updatedAt)} s`, "#baabed", 7);
      const operation = o.relic.operations?.find(c => c.bodyId === b.id);
      if (operation) label({ x: q.x, y: q.y + 29 }, `EXTRACTION-LIKE / ${number(o.time - operation.receivedAt)} s old`, "#ffbd69", 7);
      if (state.layer === 0) state.markers.push({ id: b.id, kind: "body", x: q.x, y: q.y, radius: Math.max(14, radius) });
    }
    const changed = new Set(state.groups.flatMap(g => g.shipIds));
    for (const op of state.reconfigure) for (const id of [op.shipId, op.childId, op.targetId]) if (id) changed.add(id);
    const corridorCounts = new Map();
    const visiblePaths = timePaths().filter(visibleCourse);
    for (const path of visiblePaths) {
      const localPts = path.points.filter(local);
      if (localPts.length >= 2) {
        const p0 = t.point(localPts[0]), p1 = t.point(localPts.at(-1));
        const step = path.draft ? 3 : 20;
        const key = `${Math.round(p0.x / step)},${Math.round(p0.y / step)}:${Math.round(p1.x / step)},${Math.round(p1.y / step)}:${path.draft ? 1 : 0}:${path.collision ? 1 : 0}`;
        const entry = corridorCounts.get(key) || { count: 0, drawn: false, mid: t.point(localPts[Math.floor(localPts.length / 2)]), draft: !!path.draft };
        entry.count++; corridorCounts.set(key, entry);
        path._corridorKey = key;
      }
    }
    for (const path of visiblePaths) {
      const style = UI.pathState(o.submitted, path.draft), pulse = state.sealPulse && Math.sin(Math.PI * Math.min(1, (performance.now() - state.sealPulse.start) / 400));
      const corridor = path._corridorKey ? corridorCounts.get(path._corridorKey) : null;
      path.points.forEach(p => { if (local(p)) state.layerDrawing.paths.push({ id: path.id, layer: state.layer, alpha: 1, state: style.kind, dash: style.dash }); });
      if (!corridor || !corridor.drawn) {
        if (corridor) corridor.drawn = true;
        ctx.strokeStyle = path.collision ? "#ff7854" : path.draft ? "#00e5ff" : "#348aff77";
        if (pulse && o.submitted) ctx.strokeStyle = `rgba(83,255,168,${.5 + pulse * .5})`;
        ctx.lineWidth = path.draft ? UI.canvasStyle.primary : UI.canvasStyle.secondary;
        ctx.setLineDash(style.dash); ctx.beginPath();
        path.points.forEach((p, i) => {
          if (!local(p)) return;
          const q = t.point(p), prior = path.points[i - 1];
          if (!prior || !local(prior) || (prior.segment ?? 0) !== (p.segment ?? 0)) ctx.moveTo(q.x, q.y); else ctx.lineTo(q.x, q.y);
        }); UI.glowStroke(ctx, ctx.lineWidth); ctx.setLineDash([]);
        if (corridor && corridor.count > 1)
          label({ x: corridor.mid.x, y: corridor.mid.y - 4 }, `×${corridor.count}`, corridor.draft ? "#00e5ff" : "#7ec8ff", 5, false, UI.canvasStyle.numberFont);
      }
      if (path.draft && path.transitions?.length > 1) {
        ctx.save();
        ctx.strokeStyle = "#00e5ff"; ctx.fillStyle = "#04141f"; ctx.lineWidth = 1.4;
        for (const tr of path.transitions.slice(1)) {
          const pt = Time.pointAt(path, tr.time);
          if (!pt || !local(pt)) continue;
          const nq = t.point(pt);
          ctx.beginPath();
          ctx.moveTo(nq.x, nq.y - 4.5); ctx.lineTo(nq.x + 4.5, nq.y);
          ctx.lineTo(nq.x, nq.y + 4.5); ctx.lineTo(nq.x - 4.5, nq.y);
          ctx.closePath(); ctx.fill(); ctx.stroke();
        }
        ctx.restore();
      }
      if (path.draft && state.reconfigure.some(op => op.childId === path.id)) {
        const origin = path.points[0];
        if (origin && local(origin)) {
          const q = t.point(origin); ctx.strokeStyle = "#a5ece2"; ctx.setLineDash([3, 3]);
          ctx.strokeRect(q.x - 9, q.y - 9, 18, 18); ctx.setLineDash([]);
          label({ x: q.x, y: q.y + 43 }, `SEPARATION · ${regroupName(path.id)}`, "#a5ece2", 10, true);
        }
        const point = path.points.at(-1);
        if (point && local(point)) {
          const q = t.point(point); ctx.strokeStyle = "#a5ece2"; ctx.setLineDash([3, 3]);
          ctx.strokeRect(q.x - 6, q.y - 6, 12, 12); ctx.setLineDash([]);
          label(q, `PLANNED ${regroupName(path.id)} · coast${path.docking ? " / dock" : ""}`, "#a5ece2", 9);
        }
      }
      if (path.collision && path.points.length && local(path.points.at(-1))) {
        const q = t.point(path.points.at(-1));
        if (path.impact) {
          UI.surfaceLossMark(ctx, q);
          label(q, `HULL LOSS · ${Time.tag(path.impact.time - o.time)}`, "#ff7854", 20, true);
        } else label(q, "COLLISION", "#ff8d86", 10);
      }
      if (selectedForecastWarnings().some(w => w.shipId === path.id)) {
        const excursion = path.points.find(p => local(p) && state.layer > 0 &&
          Math.hypot(p.x, p.y) > o.rules.outerRadius * o.rules.layerScales[state.layer]);
        if (excursion) label(t.point(excursion), "OUTSIDE FOLD · beyond boundary", "#ffbd69", 10, true);
      }
      const intercept = path.intercept;
      if (state.selected.has(path.id) && intercept?.status === "found") {
        const layer = intercept.layer ?? path.points[0]?.layer ?? 0;
        const p = { ...intercept.closestPosition, layer };
        if (local(p)) {
          const q = t.point(p), v = intercept.relativeVelocity, length = Math.max(1, Math.hypot(v.x, v.y));
          ctx.strokeStyle = "#ffbd69"; ctx.beginPath(); ctx.moveTo(q.x, q.y);
          ctx.lineTo(q.x + v.x / length * 32, q.y - v.y / length * 32); ctx.stroke();
          const compact = t.width <= 780;
          label(q, `${intercept.mode === "strike" ? "STRIKE · STAGING" : intercept.profile === "least-time" ? "EARLIEST FOUND" : "FLYBY"} +${number(intercept.entry - o.time)} s · ${compact ? "" : "Δv "}${number(intercept.relativeSpeed)} km/s`, "#ffbd69", 8, true);
          label({ x: q.x, y: q.y + 16 }, intercept.mode === "strike" ?
            (o.rules.version === 21 ? "Detonates only with a non-allied hull within 12 km" :
              `${intercept.fuseMode === "closest-approach" ? `Closest-approach trigger ≤${number(intercept.completionRange)} km` : `Fuse ${number(intercept.completionRange)} km`} · latest delivered estimate ≠ confirmed hit`) :
            `${number(intercept.windowDuration)} s${compact ? "" : " window"} · ${intercept.opportunities} opportunities ≠ shots${compact ? "" : ` · ±${number(intercept.projectedTargetSigma)} km`}`, "#ffbd69", 8, true);
          if (compact) label({ x: q.x, y: q.y + 32 }, `±${number(intercept.projectedTargetSigma)} km · CV conditional`, "#ffbd69", 8, true);
          ctx.lineWidth = UI.canvasStyle.primary; ctx.beginPath();
          let begun = false;
          for (const point of (intercept.window || []).filter(local)) {
            const at = t.point(point); if (!begun) ctx.moveTo(at.x, at.y); else ctx.lineTo(at.x, at.y); begun = true;
          }
          UI.glowStroke(ctx, UI.canvasStyle.primary); ctx.lineWidth = UI.canvasStyle.reference;
        }
      }
    }
    // Multi-angle strike & intercept convergence vectors + warhead armRange ring for staged/standing strikers
    if (o.phase === "planning") {
      const rangedById = new Map(Play.fleetContacts(Play.commander(o)).filter(c => c.kind !== "bearing" && Number.isFinite(c.x)).map(c => [c.id, c]));
      const drawnArmRings = new Set();
      for (const s of o.own.filter(sh => sh.alive && local(sh))) {
        const draft = state.groups.find(g => g.shipIds.includes(s.id));
        const fl = draft?.flight || s.flight;
        if (!fl || fl.mode !== "strike" || !fl.contactId) continue;
        const c = rangedById.get(fl.contactId) || o.contacts.find(ct => ct.id === fl.contactId && Number.isFinite(ct.x));
        if (!c || (c.layer ?? 0) !== state.layer) continue;
        const qs = t.point(s), qc = t.point(c);
        const isSel = state.selected.has(s.id);
        ctx.save();
        ctx.strokeStyle = draft ? (isSel ? "#ffbd69cc" : "#ffbd6977") : "#ff477366";
        ctx.lineWidth = isSel ? 1.5 : 1;
        ctx.setLineDash([5, 4]);
        ctx.beginPath(); ctx.moveTo(qs.x, qs.y); ctx.lineTo(qc.x, qc.y); ctx.stroke();
        // Approach bearing chevron halfway along strike sightline
        const ang = Math.atan2(qc.y - qs.y, qc.x - qs.x), mx = (qs.x + qc.x) * 0.5, my = (qs.y + qc.y) * 0.5;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(mx - 6 * Math.cos(ang - 0.5), my - 6 * Math.sin(ang - 0.5));
        ctx.lineTo(mx + 2 * Math.cos(ang), my + 2 * Math.sin(ang));
        ctx.lineTo(mx - 6 * Math.cos(ang + 0.5), my - 6 * Math.sin(ang + 0.5));
        ctx.stroke();
        const armKm = fl.armRange ?? 100;
        const ringKey = `${c.id}:${armKm}`;
        if ((isSel || draft) && !drawnArmRings.has(ringKey)) {
          drawnArmRings.add(ringKey);
          const armPx = Math.max(18, armKm * t.scale);
          ctx.beginPath(); ctx.setLineDash([3, 3]); ctx.strokeStyle = "#ffbd6988"; ctx.lineWidth = 1;
          ctx.arc(qc.x, qc.y, armPx, 0, Math.PI * 2); ctx.stroke();
          if (armPx >= 24) label({ x: qc.x + armPx * 0.72, y: qc.y - armPx * 0.72 }, `ARM ${number(armKm)} km`, "#ffbd69", 6, false, UI.canvasStyle.numberFont);
        }
        ctx.restore();
      }
    }
    surfaceConsentControl(t);
    drawBodyArrivals(t, label);
    ctx.lineWidth = 1;
    const location = o.relic.location, fix = relicDisplayLocation();
    const ownCargoGroups = [...new Map((o.relic.ownCargo || []).map(c => [c.shipId, { ...c,
      count: o.relic.ownCargo.filter(q => q.shipId === c.shipId).length }])).values()];
    for (const cargo of [...ownCargoGroups, ...(o.relic.mobile?.tracks || []).filter(t => t.fix).map(t => ({ ...t.fix, id: t.id }))]) {
      if (!local(cargo)) continue;
      const age = Math.max(0, o.time - cargo.epoch), p = { ...cargo, x: cargo.x + cargo.vx * age, y: cargo.y + cargo.vy * age }, q = t.point(p);
      ctx.strokeStyle = "#baabed"; ctx.beginPath(); ctx.moveTo(q.x, q.y - 10); ctx.lineTo(q.x + 10, q.y);
      ctx.lineTo(q.x, q.y + 10); ctx.lineTo(q.x - 10, q.y); ctx.closePath(); ctx.stroke();
      if (cargo.id) {
        if (display.overlays.evidence) circle(p, cargo.projectedPositionSigma, "#a88fff66", [3, 6]);
        state.markers.push({ id: cargo.id, kind: "cargo", ...q, radius: 12 });
        label(q, `${cargo.id}${cargo.stale ? " / HISTORICAL" : ""} · ±${number(cargo.projectedPositionSigma)} km · ${number(age)} s`, "#baabed", 8);
      } else label(q, `◇ ${cargo.count} CARGO ABOARD`, "#baabed", 8);
    }
    if (fix && local(fix)) {
      const q = t.point(fix); ctx.strokeStyle = "#baabed";
      if (location.kind === "mobile" && display.overlays.evidence) circle(fix, location.projectedPositionSigma ?? location.positionSigma, "#a88fff66", [3, 6]);
      if (location.kind !== "body") UI.mapGlyph(ctx, { kind: "relic-fix" }, q);
      label(q, location.kind === "own-carrier" ? "RELIC ABOARD" : location.kind === "mobile" ?
        `${location.stale ? "STALE MOBILE" : "MOBILE ESTIMATE"} / ${number(location.age ?? o.time - location.epoch)} s` :
        `${fix.name ? fix.name + " / " : ""}${o.relic.settlement ? "INFERRED SETTLEMENT" : "RELIC FIX"}`, "#baabed", 8);
      if (location.kind === "mobile") label({ x: q.x, y: q.y + 18 },
        `±${number(location.projectedPositionSigma ?? location.positionSigma)} km (CV)`, "#baabed", 8, false, UI.canvasStyle.numberFont);
    }
    collectArcDiscs(t);
    const crossFixLabels = new Set();
    const localContacts = o.contacts.filter(local);
    const liveBearingCount = localContacts.filter(c => c.kind === "bearing").length;
    const liveBearingCluster = liveBearingCount > 4 ? new Map() : null;
    for (const c of localContacts) {
      if (c.kind === "bearing") {
        drawContactBearing(c, o, t, label, "", { cluster: liveBearingCluster, bearingCount: liveBearingCount });
        continue;
      }
      if (c.kind !== "track" || !Number.isFinite(c.x)) continue;
      const q = t.point(c); ctx.strokeStyle = "#ff367d"; ctx.beginPath(); ctx.arc(q.x, q.y, display.overlays.evidence ? Math.max(5, Math.min(80, (c.positionSigma || 1) * t.scale)) : 5, 0, Math.PI * 2); UI.glowStroke(ctx);
      if (c.crossFix?.status === "localized") {
        // Cross ticks distinguish passive triangulation from the active echo ring without colour.
        ctx.beginPath();
        for (const [dx, dy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          ctx.moveTo(q.x + dx * 5, q.y + dy * 5); ctx.lineTo(q.x + dx * 9, q.y + dy * 9);
        }
        UI.glowStroke(ctx);
        const key = `${c.observationId}:${c.x}:${c.y}:${c.epoch}:${c.positionSigma}`;
        if (display.overlays.evidence && !crossFixLabels.has(key)) {
          crossFixLabels.add(key);
          label({ x: q.x, y: q.y + 16 },
            `CROSS-FIX / ±${number(c.positionSigma)} km / ${c.crossFix.rayCount} rays / ${number(c.crossFix.baselineKm)} km baseline`,
            "#ff639b", 3);
        }
      }
      const strip = state.view.rules?.signatureLaw ? UI.bandStrip(c.bands, o.time) : null;
      const spectra = display.overlays.spectra && strip?.seen.length ? strip.seen.map(b => ({ kind: b.kind, weak: b.state === "weak" })) : null;
      state.markers.push({ id: c.id, kind: "contact", contact: c, ...q, radius: 12 }); label({ ...q, contactId: c.id }, `${humanContactName(c.id)}${display.overlays.allLayers ? ` · L${state.layer}` : ""}${c.stale ? " / LAST KNOWN" : ""} / OBS ${observationAge(o, c)}`, "#ff639b", 3, false, UI.canvasStyle.labelFont, spectra);
      // Must-see: delivered present warhead band on a track closing on the nearest own hull.
      if (strip?.seen.some(b => b.kind === "warhead" && b.state === "present") && warheadClosing(c, o)) {
        ctx.save(); ctx.strokeStyle = "#ff367d"; ctx.setLineDash([2, 3]); ctx.beginPath(); ctx.arc(q.x, q.y, 11, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
        label({ ...q, y: q.y + 2 }, "WARHEAD · CLOSING", "#ff367d", 30, true, UI.canvasStyle.labelFont, "warhead");
      }
    }
    flushBearingClusters(liveBearingCluster, label);
    let formedLeads;
    if (o.phase === "deployment" && state.layer === o.arrival.layer) {
      drawArrivalGroups(t, label);
      formedLeads = drawFormedSlots(t, label);
    }
    const ownDamageById = new Map((o.phase !== "deployment" ? Play.ownDamageSummary(Play.commander(o))?.ships || [] : []).map(d => [d.shipId, d]));
    const activeDrawShips = o.phase === "deployment" ? [] : displayShips();
    // Collapse dense unselected/undrafted/undamaged own-ship clusters (>=3 within 28 px) into one clean cluster label.
    const shipClusterLabel = new Map(), shipClusterSuppressed = new Set(), shipGlyphSuppressed = new Set();
    if (o.phase !== "deployment" && activeDrawShips.length >= 3) {
      const clusterable = activeDrawShips.filter(s => s.alive && !state.selected.has(s.id) &&
        !(!o.submitted && changed.has(s.id)) && !(ownDamageById.get(s.id)?.hpLost > 0));
      const visited = new Set();
      for (const s of clusterable) {
        if (visited.has(s.id)) continue;
        const p = t.point(s);
        const group = [s];
        visited.add(s.id);
        for (const other of clusterable) {
          if (visited.has(other.id) || (other.layer ?? 0) !== (s.layer ?? 0)) continue;
          const q2 = t.point(other);
          if (Math.hypot(q2.x - p.x, q2.y - p.y) <= 28) { visited.add(other.id); group.push(other); }
        }
        if (group.length >= 3) {
          shipClusterLabel.set(group[0].id, `${group[0].name} +${group.length - 1}`);
          for (let i = 1; i < group.length; i++) {
            shipClusterSuppressed.add(group[i].id);
            if (group.length >= 4 && Math.hypot(t.point(group[i]).x - p.x, t.point(group[i]).y - p.y) <= 16)
              shipGlyphSuppressed.add(group[i].id);
          }
        }
      }
    }
    for (const ship of activeDrawShips) {
      const dmg = ownDamageById.get(ship.id);
      ctx.strokeStyle = ship.alive ? "#65e4e750" : "#ff4f7b40"; ctx.beginPath();
      if (display.overlays.paths || !ship.alive) ship.trail?.forEach((p, i) => { if (!local(p)) return; const q = t.point(p), prior = ship.trail[i - 1];
        if (!prior || !local(prior) || (prior.segment ?? 0) !== (p.segment ?? 0)) ctx.moveTo(q.x, q.y); else ctx.lineTo(q.x, q.y); }); ctx.stroke();
      const q = t.point(ship), heading = -Math.atan2(ship.vy, ship.vx) - state.viewRotation;
      const selected = state.selected.has(ship.id) || state.fleetSelection === ship.id && o.phase === "deployment";
      if (!ship.alive) {
        drawDestroyedMarker(q, 11);
        drawIncomingBearings(ship, q, t, { subtle: !selected });
      } else {
        if (!shipGlyphSuppressed.has(ship.id)) {
          ctx.shadowColor = "#348aff8c"; ctx.shadowBlur = 5;
          ctx.fillStyle = ship.carryingRelic ? "#b482ff" : "#348aff";
          fillShipGlyph(UI.shipGlyph(q, heading));
          ctx.shadowBlur = 0;
          if (shipClusterLabel.has(ship.id)) {
            ctx.save(); ctx.strokeStyle = "#4ca8ff88"; ctx.lineWidth = 1.1;
            ctx.beginPath(); ctx.arc(q.x, q.y, 11, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
          }
        }
        if (dmg?.hpLost > 0) {
          ctx.save(); ctx.strokeStyle = "#ffbd38bb"; ctx.lineWidth = 1.4; ctx.setLineDash([3, 3]);
          ctx.beginPath(); ctx.arc(q.x, q.y, 11, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
          drawIncomingBearings(ship, q, t, { subtle: !selected });
        } else if (selected && ship.incomingBeams?.groups?.length) {
          drawIncomingBearings(ship, q, t, { subtle: false });
        }
      }
      if (selected) UI.selectionBrackets(ctx, q);
      ctx.shadowBlur = 0;
      state.markers.push({ id: ship.id, kind: "ship", ...q, radius: 13 });
      if (o.submitted && ship.alive) {
        ctx.save(); ctx.strokeStyle = "#a5ece2"; ctx.lineWidth = 1.5; ctx.setLineDash([]);
        ctx.beginPath(); ctx.rect(q.x + 13, q.y - 9, 8, 7);
        ctx.moveTo(q.x + 15, q.y - 9); ctx.lineTo(q.x + 15, q.y - 12);
        ctx.arc(q.x + 17, q.y - 12, 2, Math.PI, 0); ctx.lineTo(q.x + 19, q.y - 9); UI.glowStroke(ctx);
        ctx.restore();
        state.markers.push({ id: ship.id, kind: "sealed-lock", x: q.x + 17, y: q.y - 8, radius: 0 });
      }
      if (o.phase !== "deployment") {
        if (!ship.alive) {
          const lossAt = dmg?.firstAt ?? shipLossEpoch(o, ship.id);
          label(q, `${ship.name} · DESTROYED${lossAt != null ? ` (${elapsed(lossAt)})` : ""}`, "#ffb478", selected ? 34 : 20, true);
        } else if (!shipClusterSuppressed.has(ship.id)) {
          const dmgTag = dmg?.hpLost > 0 ? ` · −${number(dmg.hpLost)} HP` : "";
          const layerTag = (display.overlays.allLayers || (ship.layer ?? 0) !== state.layer) ? ` · L${ship.layer ?? 0}` : "";
          const baseName = shipClusterLabel.get(ship.id) || ship.name;
          label(q, baseName + layerTag + dmgTag + (!o.submitted && changed.has(ship.id) ? " △" : ""),
            dmg?.hpLost > 0 ? "#ffcf68" : "#c3dbe5", selected ? 32 : dmg?.hpLost > 0 ? 14 : shipClusterLabel.has(ship.id) ? 9 : 5);
        }
      }
      if (selected && o.phase !== "deployment") {
        const speed = Math.hypot(ship.vx, ship.vy), course = Math.atan2(ship.vy, ship.vx);
        const end = { x: q.x + Math.cos(course + state.viewRotation) * 70, y: q.y - Math.sin(course + state.viewRotation) * 70 };
        ctx.strokeStyle = "#638d92"; ctx.beginPath(); ctx.moveTo(q.x, q.y); ctx.lineTo(end.x, end.y); UI.glowStroke(ctx);
        if (drag?.hit?.kind === "burn" || drag?.hit?.kind === "leg-vector" || $("flightPrecisionDialog").open)
          label(end, `v ${number(speed)} km/s · ${number(degrees(course))}°`, "#8ca4aa", 10, false, UI.canvasStyle.numberFont);
      }
      const burnDurationStr = $("burnDuration").value;
      const activeBurnHandle = $("mission").value === "escape" || ($("mission").value === "burn" && burnDurationStr !== "" && Number(burnDurationStr) > 0);
      if (selected && ship.editable && o.phase === "planning" && !o.submitted && activeBurnHandle) {
        const heading = radians($("heading").value), power = $("mission").value === "burn" ? Number($("power").value) / 100 : 1;
        const length = 45 + Math.max(0, Math.min(1, power)) * 85, end = { x: q.x + Math.cos(heading + state.viewRotation) * length, y: q.y - Math.sin(heading + state.viewRotation) * length };
        ctx.strokeStyle = "#a5ece2"; ctx.setLineDash([5, 5]); ctx.beginPath(); ctx.moveTo(q.x, q.y); ctx.lineTo(end.x, end.y); UI.glowStroke(ctx, UI.canvasStyle.primary); ctx.setLineDash([]);
        ctx.strokeRect(end.x - 5, end.y - 5, 10, 10);
        drawBurnPie(end, power);
        const boost = $("emergencyPower").checked ? emergencyFactor({ emergencyPower: true }) : 1;
        label(end, `${number(Number(burnDurationStr))} s · Δv ${number(ship.acceleration * boost * power * Number(burnDurationStr))} km/s`, "#a5ece2", 24, false, UI.canvasStyle.numberFont);
        if (boost > 1) emergencyLabel({ x: end.x, y: end.y + 1 }, { emergencyPower: true });
        if (drag?.hit?.kind === "burn") label({ x: end.x, y: end.y + 18 }, `${number(power * 100)}% · ${number(degrees(heading))}°`, "#a5ece2", 24, false, UI.canvasStyle.numberFont);
        state.markers.push({ id: ship.id, kind: "burn", ...end, radius: 12, origin: q });
      } else if (selected && ship.editable && o.phase === "planning" && !o.submitted && !state.plot && $("emergencyPower").checked && POWERED.has($("mission").value))
        emergencyLabel(q, { emergencyPower: true });
    }
    if (state.plot && o.phase === "planning" && !o.submitted) {
      const path = drag?.path || selectedPath(), ship = o.own.find(s => s.id === state.plot.shipId);
      for (const item of plotSchedule(path)) {
        const point = plotLegStart(path, item); if (!point || !local(point)) continue;
        const q = t.point(point), selected = item.index === state.plot.index;
        const r = selected ? 7 : 5.5;
        ctx.strokeStyle = selected ? "#00e5ff" : "#718b93";
        ctx.fillStyle = selected ? "#00e5ff2e" : "rgba(4, 11, 16, 0.8)";
        ctx.beginPath(); ctx.moveTo(q.x, q.y - r); ctx.lineTo(q.x + r, q.y); ctx.lineTo(q.x, q.y + r); ctx.lineTo(q.x - r, q.y); ctx.closePath();
        ctx.fill();
        if (selected) UI.glowStroke(ctx, 1.8); else ctx.stroke();
        state.markers.push({ id: ship.id, kind: "leg-start", index: item.index, ...q, radius: 10 });
        if (!selected) continue;
        const leg = item.leg;
        label(q, `Leg ${item.index + 1}`, "#00e5ff", 15, false, UI.canvasStyle.numberFont);
        if (leg.mode !== "burn") { emergencyLabel(q, leg, item.index); continue; }
        const length = 45 + Math.max(0, Math.min(1, leg.power)) * 85;
        const tip = { x: q.x + Math.cos(leg.heading + state.viewRotation) * length, y: q.y - Math.sin(leg.heading + state.viewRotation) * length };
        ctx.strokeStyle = "#a5ece2"; ctx.beginPath(); ctx.moveTo(q.x, q.y); ctx.lineTo(tip.x, tip.y); ctx.rect(tip.x - 5, tip.y - 5, 10, 10); UI.glowStroke(ctx, UI.canvasStyle.primary);
        state.markers.push({ id: ship.id, kind: "leg-vector", index: item.index, ...tip, origin: q, radius: 12 });
        drawBurnPie(tip, leg.power, item.index);
        label(tip, `${number(leg.duration)} s · Δv ${number(plannedAcceleration(item.index) * leg.power * emergencyFactor(leg) * leg.duration)} km/s`, "#a5ece2", 24, false, UI.canvasStyle.numberFont);
        emergencyLabel({ x: tip.x, y: tip.y + 1 }, leg, item.index);
        if (drag?.hit?.kind === "leg-vector") label({ x: tip.x, y: tip.y + 18 },
          `${number(leg.power * 100)}% · ${number(degrees(leg.heading))}°`, "#a5ece2", 24, false, UI.canvasStyle.numberFont);
        const end = pointAtTime(path, item.end);
        if (end && local(end)) {
          const span = [point, ...path.points.filter(p => p.time > item.start && p.time < item.end), end];
          ctx.strokeStyle = "#d9c28b"; ctx.beginPath();
          span.forEach((p, i) => {
            if (!local(p)) return;
            const pos = t.point(p), prior = span[i - 1];
            if (!prior || !local(prior) || prior.segment !== p.segment) ctx.moveTo(pos.x, pos.y); else ctx.lineTo(pos.x, pos.y);
          }); UI.glowStroke(ctx, UI.canvasStyle.primary); ctx.lineWidth = UI.canvasStyle.reference;
          const stop = t.point(end); ctx.beginPath(); ctx.arc(stop.x, stop.y, 6, 0, Math.PI * 2); ctx.stroke();
          state.markers.push({ id: ship.id, kind: "leg-end", index: item.index, ...stop, radius: 10 });
        }
      }
    }
    drawGatewayStubs(t, label);
    drawTargetGeometry(t, label, circle);
    drawDeceptionRings(t);
    drawMeetup(t, label);
    drawFormation(t, label);
    drawSortie(t, label);
    if (state.strike?.open) drawStrikeEditor(t, label);
    drawModuleArcs(t, label);
    if (state.selectionBox) {
      const b = state.selectionBox; ctx.fillStyle = "#a5ece214"; ctx.strokeStyle = "#a5ece2";
      ctx.fillRect(b.x, b.y, b.w, b.h); ctx.strokeRect(b.x, b.y, b.w, b.h);
    }
    placeMeetup(t);
    if (o.phase === "deployment") positionAssembly(t, formedLeads);
    positionPatternKit();
    labelFadedObject(label);
    positionCallout(t);
    positionSortie(t);
    placeArrivalSolver(t);
    drawCalloutCue(t);
    paintMapLabels(labels, t);
    placeTargetParameter();
    placeContactBands();
    $("scale").textContent = `${number(100 / t.scale)} km / 100 px${o.arrival.placement?.phase ? "" : " · own entry ←"}`;
  }
  function fillShipGlyph(points) {
    ctx.beginPath(); points.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.closePath(); ctx.fill();
  }
  function drawVacantSlot(p) {
    ctx.beginPath(); ctx.arc(p.x, p.y, 7, 0, Math.PI * 2); ctx.stroke();
    ctx.save(); ctx.setLineDash([]);
    ctx.beginPath(); ctx.moveTo(p.x - 4, p.y - 4); ctx.lineTo(p.x + 4, p.y + 4);
    ctx.moveTo(p.x + 4, p.y - 4); ctx.lineTo(p.x - 4, p.y + 4); ctx.stroke(); ctx.restore();
  }
  function drawFormedSlots(t, label) {
    const formations = new Map((deploymentCheck?.result?.formed || []).map(row => [row.shipId, row]));
    if ($("patternKit").open && !$("patternKit").hidden) {
      const kit = assemblyKit();
      if (kit?.slots.length && (!formations.has(kit.hull.id) || JSON.stringify(kit.hull.deployFormed) !== JSON.stringify(kit.formed)))
        formations.set(kit.hull.id, assemblyFormationPreview(kit));
    }
    const anchors = new Map();
    for (const [id, { lead, slots }] of formations) {
      if (lead) {
        const q = t.point(lead);
        anchors.set(id, q);
        if (!state.view.arrival.placement?.fixed) {
          ctx.fillStyle = "#348aff";
          fillShipGlyph(UI.shipGlyph(q, -Math.atan2(lead.vy, lead.vx) - state.viewRotation));
          label(q, "LEAD", "#348aff", 8);
        }
      }
      for (const slot of slots) {
        const q = t.point(slot);
        ctx.save();
        ctx.strokeStyle = "#8cafff";
        if (slot.vacant) {
          ctx.setLineDash([3, 2]);
          drawVacantSlot(q);
        } else {
          const glyph = UI.shipGlyph(q, -Math.atan2(slot.vy, slot.vx) - state.viewRotation);
          ctx.beginPath(); glyph.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
          ctx.closePath(); ctx.stroke();
        }
        ctx.restore();
        label(q, `${slot.member} · ${slot.vacant ? "EMPTY" : "SLOT"}`, "#8cafff", 8);
      }
    }
    return anchors;
  }
  function drawArrivalGroups(t, label) {
    const active = activeArrival(), o = state.view;
    const map = canvas.getBoundingClientRect();
    const readout = $("vectorReadout"), editor = $("vectorDialog");
    const rail = $("fleetBuilder").querySelector(".assembly-field")?.getBoundingClientRect();
    const leftOfReadout = top => rail && top + 32 > rail.top && top < rail.bottom ? rail.right + 12 - map.left : 180;
    const positionKit = rects => fleetEditor.positionInventory([...rects,
      ...[readout, editor].filter(el => !el.hidden).map(el => el.getBoundingClientRect())]);
    const clearance = (a, b = a) => ({ left: map.left + Math.min(a.x, b.x) - 18, right: map.left + Math.max(a.x, b.x) + 18,
      top: map.top + Math.min(a.y, b.y) - 18, bottom: map.top + Math.max(a.y, b.y) + 18 });
    if (o.arrival.placement?.fixed) {
      const protectedSpawns = [], ships = allDisplayShips(), orbital = o.arrival.placement.phase;
      const attackEntry = fixedAttackEntry(o.arrival);
      const subject = ships.find(ship => ship.id === state.fleetSelection) || ships[0];
      let attackHandle;
      if (orbital) {
        const { origin, radius, placement } = o.arrival, centre = t.point(origin);
        const circle = (km, color) => {
          ctx.strokeStyle = color; ctx.beginPath(); ctx.arc(centre.x, centre.y, km * t.scale, 0, Math.PI * 2); ctx.stroke();
        };
        circle(radius, "#258ca6");
        if (drag?.hit?.kind === "hull-placement" && drag.moved ||
            arrivalPrecision?.orbital && subject?.placement) {
          ctx.setLineDash([6, 5]); circle(placement.radiusKm, "#8cc6d7"); ctx.setLineDash([]);
        }
      }
      for (const ship of ships) {
        const q = t.point(ship), vx = ship.vx - (orbital ? o.arrival.origin.vx : 0), vy = ship.vy - (orbital ? o.arrival.origin.vy : 0);
        const glyph = UI.shipGlyph(q, -Math.atan2(vy, vx) - state.viewRotation);
        ctx.fillStyle = "#348aff"; fillShipGlyph(glyph);
        if (ship.id === state.fleetSelection) UI.selectionBrackets(ctx, q);
        state.markers.push({ id: ship.id, kind: "ship", ...q, radius: 13,
          ...(attackEntry ? { arrivalGroup: ship.arrivalGroup } : {}) });
        protectedSpawns.push(clearance(q));
        label(q, ship.name, "#348aff", 15, true);
      }
      if (orbital && active && subject) {
        const origin = o.arrival.origin, orbit = Commands.deploymentPosition({}, active, 0, 1, o.arrival);
        const q = t.point(orbit), p = t.point(subject), handle = { x: p.x, y: p.y - 28 };
        const v = t.point({ x: orbit.x + orbit.vx - origin.vx, y: orbit.y + orbit.vy - origin.vy });
        const tangent = Math.hypot(v.x - q.x, v.y - q.y);
        ctx.strokeStyle = "#00e5ff";
        ctx.beginPath();
        ctx.moveTo(q.x, q.y - 6); ctx.lineTo(q.x + 6, q.y); ctx.lineTo(q.x, q.y + 6);
        ctx.lineTo(q.x - 6, q.y); ctx.closePath(); ctx.stroke();
        if (tangent > 0) {
          ctx.beginPath(); ctx.moveTo(q.x, q.y); ctx.lineTo(q.x + 46 * (v.x - q.x) / tangent, q.y + 46 * (v.y - q.y) / tangent); ctx.stroke();
        }
        state.markers.push({ id: subject.id, groupId: active.id, shipIds: arrivalShipIds(active), kind: "arrival-entry", ...q, radius: 15 });
        protectedSpawns.push(clearance(q));
        if (!o.submitted) {
          ctx.strokeStyle = "#8cafff";
          ctx.beginPath(); ctx.moveTo(handle.x, handle.y + 5); ctx.lineTo(p.x, p.y - 9); ctx.stroke();
          ctx.strokeRect(handle.x - 5, handle.y - 5, 10, 10);
          state.markers.push({ id: subject.id, kind: "hull-placement", ...handle, radius: 15, anchor: p });
          protectedSpawns.push(clearance(handle));
        }
      }
      if (attackEntry && !o.submitted) {
        const { origin, radius } = o.arrival, centre = t.point(origin);
        const inset = Math.min(.5, 27 / (radius * t.scale));
        const groups = [...state.arrivalGroups].sort((a, b) => Number(a === active) - Number(b === active));
        for (const group of groups) {
          const q = t.point({ x: origin.x + radius * Math.cos(group.entryBearing), y: origin.y + radius * Math.sin(group.entryBearing) });
          const handle = { x: q.x + (centre.x - q.x) * inset, y: q.y + (centre.y - q.y) * inset };
          const shipIds = arrivalShipIds(group), id = shipIds.includes(subject?.id) ? subject.id : shipIds[0];
          ctx.strokeStyle = group === active || state.hoverArrival === group.id ? "#00e5ff" : "#8cafff";
          ctx.beginPath(); ctx.moveTo(q.x, q.y); ctx.lineTo(handle.x, handle.y); ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(handle.x, handle.y - 6); ctx.lineTo(handle.x + 6, handle.y); ctx.lineTo(handle.x, handle.y + 6);
          ctx.lineTo(handle.x - 6, handle.y); ctx.closePath(); ctx.stroke();
          state.markers.push({ id, groupId: group.id, shipIds, kind: "arrival-entry", ...handle, radius: 14 });
          protectedSpawns.push(clearance(handle));
          if (group === active) attackHandle = handle;
        }
        const affected = drag?.attackEntry?.group.id || state.hoverArrival;
        $("fleetBuilder").querySelectorAll("[data-cluster]").forEach(el => el.classList.toggle("arrival-affected",
          !!affected && state.plan.ships.some(s => s.id === el.dataset.cluster && s.arrivalGroup === affected)));
      }
      readout.hidden = !subject || orbital && !editor.hidden;
      readout.dataset.expanded = "true";
      const count = attackEntry && active ? arrivalShipIds(active).length : 0;
      readout.innerHTML = orbital ?
        `${UI.icon("precision")}<span class="arrival-numbers">${subject?.placement ? `${number(subject.placement.radiusKm)} km · ` : ""}Group phase ${number(degrees(active?.entryBearing ?? o.arrival.bearing))}°</span>` :
        count ?
          `${UI.icon("precision")}<span class="arrival-numbers">Entry ${number(degrees(active.entryBearing))}° · ${count} hull${count === 1 ? "" : "s"}</span>` :
        `${UI.icon("lock")}<span class="arrival-numbers">FIXED SPAWN · ${o.arrival.placement.formationSpacing} km arc spacing</span>`;
      readout.dataset.tip = orbital ?
        "Drag the diamond to rotate the group around the moon, or the square above the selected hull to place it. Open for keyboard precision." :
        attackEntry ? (o.submitted ? "Fleet sealed. Review the approach bearing." :
          "Drag the diamond or a ship on the arc to move its group. For a separate approach, select a hull in the rail and use Detach vector. Open for keyboard precision (Shift+V).") :
        "The scenario fixes these positions and velocities. Separate hulls with flight orders after deployment.";
      if (orbital) readout.setAttribute("aria-label", "Edit group orbital phase and selected hull placement");
      else if (attackEntry) readout.setAttribute("aria-label", o.submitted ? "Review approach bearing" : "Edit approach bearing");
      else readout.removeAttribute("aria-label");
      if (subject && (!orbital && !attackEntry || editor.hidden && !readout.matches(":focus") && !drag?.moved)) {
        const q = attackHandle || t.point(subject);
        const top = Math.max(76, Math.min(t.height - 45, q.y + 24));
        readout.style.left = `${Math.max(leftOfReadout(map.top + top), Math.min(t.width - readout.offsetWidth - 12, q.x + 24))}px`;
        readout.style.top = `${top}px`;
      }
      positionKit(protectedSpawns);
      return;
    }
    const geometry = [...state.arrivalGroups].sort((a, b) => Number(b.id === active?.id) - Number(a.id === active?.id))
      .map(g => ({ g, ...UI.arrivalGeometry(g, o.arrival, t.point, state.viewRotation) }));
    const visibleVectors = [];
    for (const p of geometry) {
      const peer = visibleVectors.find(q => Math.hypot(p.anchor.x - q.anchor.x, p.anchor.y - q.anchor.y) < 22 &&
        Math.hypot(p.end.x - q.end.x, p.end.y - q.end.y) < 22);
      if (peer) peer.nearby = (peer.nearby || 0) + 1;
      else visibleVectors.push(p);
    }
    for (const { g, anchor, end, glyph, nearby } of visibleVectors.reverse()) {
      const selected = g.id === active?.id, color = selected ? "#00e5ff" : "#8cafff";
      ctx.strokeStyle = color; ctx.beginPath(); ctx.moveTo(anchor.x, anchor.y); ctx.lineTo(end.x, end.y); UI.glowStroke(ctx, UI.canvasStyle.primary);
      ctx.fillStyle = color; fillShipGlyph(glyph);
      if (selected) UI.selectionBrackets(ctx, anchor);
      ctx.beginPath(); ctx.moveTo(end.x, end.y - 5); ctx.lineTo(end.x + 5, end.y);
      ctx.lineTo(end.x, end.y + 5); ctx.lineTo(end.x - 5, end.y); ctx.closePath(); ctx.stroke();
      const shipIds = arrivalShipIds(g), id = shipIds.includes(state.fleetSelection) ? state.fleetSelection : shipIds[0];
      if (state.hoverArrival === g.id || drag?.hit?.groupId === g.id) {
        ctx.setLineDash([3, 3]); ctx.strokeRect(anchor.x - 15, anchor.y - 15, 30, 30); ctx.setLineDash([]);
      }
      const groupLabel = geometry.length === 1 ? arrivalGroupName(g) : `${g.id} · ${shipIds.length} hull${shipIds.length === 1 ? "" : "s"}`;
      label(anchor, groupLabel + (nearby ? ` · +${nearby} nearby` : ""), color, selected ? 26 : 15, true);
      state.markers.push({ id, groupId: g.id, shipIds, kind: "arrival-entry", ...anchor, glyph, radius: 16 },
        { id, groupId: g.id, shipIds, kind: "course", ...end, radius: 16, origin: anchor });
      if (selected) {
        readout.hidden = anchor.x < 0 || anchor.x > t.width || anchor.y < 0 || anchor.y > t.height;
        const offInbound = Math.atan2(Math.sin(g.heading - g.entryBearing - Math.PI), Math.cos(g.heading - g.entryBearing - Math.PI));
        const offInboundDegrees = degrees(offInbound);
        readout.innerHTML = `${UI.icon("precision")}<span class="arrival-numbers">${number(g.speed)} km/s · ${number(Math.abs(offInboundDegrees) < .05 ? 0 : offInboundDegrees)}° off inbound</span>${arrivalPrecision?.invalid ? ' <strong class="vector-fix">Fix vector</strong>' : ""}`;
        if (!readout.matches(":focus") && editor.hidden) {
          const vectorBottom = Math.max(anchor.y, end.y);
          const top = Math.max(76, Math.min(t.height - 50, anchor.y + (Math.abs(end.y - anchor.y) < 48 ? vectorBottom - anchor.y + 20 : 24)));
          readout.style.left = `${Math.max(leftOfReadout(map.top + top), Math.min(t.width - readout.offsetWidth - 12, anchor.x - 16))}px`;
          readout.style.top = `${top}px`;
        }
        positionKit(geometry.map(({ anchor, end }) => clearance(anchor, end)));
        readout.dataset.tip = `${arrivalGroupName(g)} · Edit vector (Shift+V)`;
      }
      const affected = arrivalShipIds(state.arrivalGroups.find(g => g.id === (drag?.hit?.groupId || state.hoverArrival)) || {});
      $("fleetBuilder").querySelectorAll("[data-cluster]").forEach(el => el.classList.toggle("arrival-affected", affected.includes(el.dataset.cluster)));
    }
  }
  function paintMapLabels(labels, t) {
    ctx.save();
    const mapBounds = canvas.getBoundingClientRect(), planner = document.querySelector(".planner");
    const occupied = [...document.querySelectorAll(".planner,.layer-stack,.mapTools,.corner-controls,#formationEditor,#meetupEditor,#arrivalSolver,#commitStrip,#timeScrubber,#status,#error,.spatial-assembly .ship-cluster,.ship-rail .expanded .cluster-modules,#regroupClusters .ship-cluster,#regroupLinks button,#regroupDraft,.assembly-zone-label,.new-cluster,.spatial-assembly .module-palette,#vectorReadout,#vectorDialog,.pattern-callout:popover-open")]
      .filter(el => !el.hidden && el.getClientRects().length &&
        !(state.view.phase === "planning" && el !== planner && planner.contains(el) && !el.matches(":popover-open"))).map(el => {
        const r = el.getBoundingClientRect(), pad = el.closest("#regroupClusters") ? 10 :
          el.matches("#timeScrubber,#commitStrip,#error,.layer-stack") ? 14 : 4;
        return { x: r.left - mapBounds.left - pad, y: r.top - mapBounds.top - pad, w: r.width + pad * 2, h: r.height + pad * 2 };
      });
    occupied.push(...state.markers.filter(m => ["gateway", "arrival-entry", "course", "ship", "body", "contact"].includes(m.kind) || m.kind.startsWith("meet-"))
      .map(m => {
        const rad = m.kind === "body" ? Math.min(38, Math.max(20, (m.radius || 12) + 12)) :
          m.kind === "ship" && state.selected.has(m.id) ? 20 : 13;
        return { x: m.x - rad, y: m.y - rad, w: rad * 2, h: rad * 2 };
      }));
    for (const m of state.markers) {
      if ((m.kind === "burn" || m.kind === "leg-vector") && m.origin) {
        for (const frac of [0.22, 0.48, 0.74, 1]) {
          const sx = m.origin.x + (m.x - m.origin.x) * frac, sy = m.origin.y + (m.y - m.origin.y) * frac;
          occupied.push({ x: sx - 14, y: sy - 14, w: 28, h: 28 });
        }
      }
    }
    if (state.calloutLeader) {
      const { from, to } = state.calloutLeader;
      const steps = Math.max(4, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / 18));
      for (let i = 1; i < steps; i++) {
        const frac = i / steps;
        const sx = from.x + (to.x - from.x) * frac, sy = from.y + (to.y - from.y) * frac;
        occupied.push({ x: sx - 5, y: sy - 5, w: 10, h: 10 });
      }
    }
    occupied.push(...arcClearance.map(({ x, y, clearance }) =>
      ({ x: x - clearance, y: y - clearance, w: 2 * clearance, h: 2 * clearance })));
    for (const l of labels.sort((a, b) => b.priority - a.priority)) {
      if (l.y < 36 || l.y > t.height - 6) continue;
      ctx.font = l.font;
      l.glyphs = Array.isArray(l.glyph) ? l.glyph : l.glyph ? [{ kind: l.glyph }] : [];
      const width = ctx.measureText(l.text).width + 8 + l.glyphs.length * 13;
      placement: for (const dy of [-18, 12, ...Array.from({ length: 15 }, (_, i) => [-(i + 2) * 12, (i + 2) * 12]).flat()]) {
        for (const wanted of [l.x + 15, l.x - width - 15, l.x + 28, l.x - width - 28]) {
          const x = l.fit && l.x >= 0 && l.x <= t.width ? Math.max(8, Math.min(t.width - width - 8, wanted)) : wanted;
          const r = { x: Math.round(x), y: Math.round(l.y + dy), w: width, h: 15 };
          if (r.x < 0 || r.x + r.w > t.width || r.y < 45 || r.y + 22 > t.height || occupied.some(p => r.x < p.x + p.w && r.x + r.w > p.x && r.y < p.y + p.h && r.y + r.h > p.y)) continue;
          occupied.push({ x: r.x - 6, y: r.y - 2, w: r.w + 12, h: r.h + 4 }); state.labelBounds.push({ ...l, ...r, anchorX: l.anchor?.x ?? l.x, anchorY: l.anchor?.y ?? l.y });
          break placement;
        }
      }
    }
    // Draw leaders before every text background so later leaders cannot strike through earlier labels.
    for (const r of state.labelBounds) {
      ctx.strokeStyle = r.color + "66"; ctx.beginPath(); ctx.moveTo(r.anchorX, r.anchorY);
      ctx.lineTo(Math.max(r.x, Math.min(r.x + r.w, r.anchorX)), Math.max(r.y, Math.min(r.y + r.h, r.anchorY))); ctx.stroke();
    }
    for (const r of state.labelBounds) {
      ctx.shadowBlur = 0;
      ctx.fillStyle = "rgba(4, 11, 16, 0.94)"; ctx.fillRect(r.x - 2, r.y - 1, r.w + 4, r.h + 2);
      ctx.fillStyle = r.color;
      r.glyphs.forEach((g, i) => {
        // Weak spectral evidence: dashed, dimmer glyph (shape and dash, not colour alone).
        ctx.save(); ctx.translate(r.x + 3 + i * 13, r.y + 1.5); ctx.scale(.5, .5); ctx.strokeStyle = r.color; ctx.lineWidth = 2.4; ctx.lineJoin = "round";
        if (g.weak) { ctx.globalAlpha = .65; ctx.setLineDash([3, 3]); }
        ctx.stroke(new Path2D(UI.glyphs[g.kind][2])); ctx.restore();
      });
      UI.mapText(ctx, r.text, r.x + 4 + r.glyphs.length * 13, r.y + 11, r.font);
    }
    ctx.restore();
  }
  let drag = null, gatewayClick, gatewaySelection;
  document.addEventListener("pointerdown", e => {
    if (e.target !== canvas || hit(e)?.kind !== "gateway") {
      clearTimeout(gatewayClick); gatewaySelection = null;
    }
  });
  const hit = (e, accept = () => true, { preferContact = false } = {}) => {
    flushWheelDraw();
    const r = canvas.getBoundingClientRect(), distance = m => Math.hypot(e.clientX - r.left - m.x, e.clientY - r.top - m.y) -
      (state.view?.phase === "deployment" && m.groupId && m.groupId === activeArrival()?.id ? .5 : 0);
    const candidates = state.markers.filter(m => accept(m) && distance(m) <= m.radius);
    if (!candidates.length) {
      const x = e.clientX - r.left, y = e.clientY - r.top;
      const label = state.labelBounds?.find(l => l.contactId && x >= l.x - 4 && x <= l.x + l.w + 4 && y >= l.y - 3 && y <= l.y + l.h + 3);
      if (label) return state.markers.find(m => m.kind === "contact" && m.id === label.contactId && accept(m));
    }
    const active = state.view?.phase === "deployment" && candidates.find(m => m.kind === "arrival-entry" && m.groupId === activeArrival()?.id);
    // Coincident entry glyphs are painted with the active group on top.
    if (active && candidates.some(m => m.kind === "arrival-entry" && m.groupId !== active.groupId && Math.hypot(m.x - active.x, m.y - active.y) < 1)) return active;
    const score = m => distance(m) + (m.otherLayer ? 2 : 0) -
      (m.kind.startsWith("leg-") || ["arrival-entry", "hull-placement", "course"].includes(m.kind) ? 4 : 0) -
      (m.kind === "ship" ? (preferContact ? 2 : 3) : 0) -
      (m.kind === "contact" && m.contact?.kind !== "bearing" ? (preferContact ? 3.5 : 2.5) : 0);
    return candidates.sort((a, b) => score(a) - score(b))[0];
  };
  const targetMenu = UI.contextMenu({ returnFocus: canvas });
  const contextHit = e => hit(e, m => !["leg-start", "leg-vector", "leg-end", "burn", "target-handle"].includes(m.kind),
    { preferContact: state.selected.size > 0 });
  let arrivalSearchVersion = 0;
  function placeArrivalSolver(t) {
    const el = $("arrivalSolver"), body = state.view?.bodies.find(b => b.id === state.arrivalReview?.bodyId);
    if (el.hidden || !body || state.layer !== 0) return;
    const map = canvas.getBoundingClientRect(), q = t.point(body), r = el.getBoundingClientRect();
    const obstacles = [...document.querySelectorAll(".layer-stack,#commitStrip,#timeScrubber,.planner,[data-vessel]")]
      .filter(e => !e.hidden && e.getClientRects().length).map(e => e.getBoundingClientRect());
    obstacles.push({ left: map.left + q.x - 24, right: map.left + q.x + 62, top: map.top + q.y - 24, bottom: map.top + q.y + 24 });
    obstacles.push(...state.markers.filter(m => m.kind === "ship" && m.otherLayer).map(m => ({
      left: map.left + m.x - 14, right: map.left + m.x + 150, top: map.top + m.y - 30, bottom: map.top + m.y + 14,
    })));
    const segments = [], parent = state.view.bodies.find(b => b.id === body.parentId);
    if (parent && body.orbitRadius) for (let i = 0; i < 96; i++) {
      const point = j => t.point({ x: parent.x + body.orbitRadius * Math.cos(j * Math.PI / 48),
        y: parent.y + body.orbitRadius * Math.sin(j * Math.PI / 48) });
      segments.push([point(i), point(i + 1)]);
    }
    const points = state.paths.find(p => p.id === state.arrivalReview.shipId)?.points || [];
    for (let i = 1; i < points.length; i++) if (points[i - 1].layer === 0 && points[i].layer === 0)
      segments.push([t.point(points[i - 1]), t.point(points[i])]);
    const clear = p => p.left >= 8 && p.top >= 78 && p.right <= innerWidth - 8 && p.bottom <= innerHeight - 60 &&
      !obstacles.some(o => p.left < o.right + 8 && p.right > o.left - 8 && p.top < o.bottom + 8 && p.bottom > o.top - 8) &&
      !segments.some(([a, b]) => UI.segmentIntersectsRect({ x: a.x + map.left, y: a.y + map.top }, { x: b.x + map.left, y: b.y + map.top }, p, 8));
    if (clear(r)) return;
    const positions = [];
    for (let top = 80; top + r.height <= innerHeight - 60; top += 24)
      for (let left = 8; left + r.width <= innerWidth - 8; left += 24)
        positions.push({ left, top, right: left + r.width, bottom: top + r.height });
    const p = positions.filter(clear).sort((a, b) =>
      Math.hypot(a.left + r.width / 2 - q.x - map.left, a.top + r.height / 2 - q.y - map.top) -
      Math.hypot(b.left + r.width / 2 - q.x - map.left, b.top + r.height / 2 - q.y - map.top))[0];
    if (p) { el.style.left = `${p.left}px`; el.style.top = `${p.top}px`; el.style.right = "auto"; }
  }
  function arrivalNotice(text, explanation, prototype = true) {
    $("arrivalSolverWarning").textContent = text;
    $("arrivalSolverWarning").dataset.tip = explanation;
    $("arrivalSolverWarning").className = prototype ? "prototype-warning" : "context-note";
  }
  function reviewArrival(body) {
    const ship = state.plan.ships.find(s => s.id === state.fleetSelection) || state.plan.ships[0];
    if (!ship || state.view.submitted) return;
    state.arrivalReview = { bodyId: body.id, shipId: ship.id, groupId: ship.arrivalGroup, objective: $("arrivalObjective").value };
    $("arrivalObjective").disabled = false;
    $("arrivalSolverTarget").textContent = `${body.name} · ${ship.name}`;
    $("arrivalSolver").hidden = false;
    solveArrival();
  }
  async function solveArrival() {
    const version = ++arrivalSearchVersion, review = state.arrivalReview;
    if (!review || state.view.phase !== "deployment") return;
    review.objective = $("arrivalObjective").value;
    review.searching = true; review.accepted = false;
    arrivalNotice("PROTOTYPE · searching · entry not checked", "Searching public geometric seeds; no entry or orders have been accepted.");
    $("arrivalProposal").textContent = "Searching public gateway routes…";
    $("acceptArrival").disabled = true;
    await new Promise(resolve => setTimeout(resolve, 0));
    const candidates = UI.arrivalCandidates(state.view, review.bodyId, $("arrivalObjective").value);
    if (version !== arrivalSearchVersion || review !== state.arrivalReview || state.view.phase !== "deployment") return;
    review.candidates = candidates; review.planHash = JSON.stringify(state.plan);
    review.searching = false;
    const c = candidates[0];
    $("arrivalDraftLegs").replaceChildren();
    if (!c) {
      $("arrivalProposal").textContent = "No clear geometric seed in this search.";
      arrivalNotice("PROTOTYPE · no seed · adjust target or arrival", "No guided forecast is available before deployment. No seed in this bounded public search is not proof of impossibility. Adjust target or arrival.");
      placeArrivalSolver(transform());
      draw();
      return;
    }
    const off = degrees(Math.atan2(Math.sin(c.heading - c.entryBearing - Math.PI), Math.cos(c.heading - c.entryBearing - Math.PI)));
    $("arrivalProposal").textContent = `Entry ${number(degrees(c.entryBearing - state.view.arrival.bearing))}° · ${number(c.speed)} km/s · ${number(off)}° off inbound\nSeed ≈${number(c.time / 3600)} h · Δv≈${number(c.deltaV)} km/s`;
    $("arrivalProposal").dataset.tip = "Entry angle is relative to your arc centre. Time and Δv are geometric seed estimates, not guided forecasts or guaranteed arrival costs.";
    for (const leg of c.flight.legs) {
      const li = document.createElement("li");
      li.textContent = leg.mode === "translate" ? `Transit → L${leg.toLayer} · ${leg.nodeId.split("-").slice(-2).join("/")}` :
        `Orbit ${state.view.bodies.find(b => b.id === leg.bodyId).name} · 80 km`;
      $("arrivalDraftLegs").append(li);
    }
    arrivalNotice("PROTOTYPE · geometric seed · orders checked after deploy", "Entry search is geometric, not a guided forecast. Preview cannot override undeployed poses. Accept changes entry and retains a first-turn draft; Deploy commits entry only. After both fleets deploy, engine forecasts reject collisions before draft review. No orders seal now.");
    $("acceptArrival").disabled = false;
    placeArrivalSolver(transform());
    draw();
  }
  $("arrivalObjective").onchange = solveArrival;
  $("recoverDeployment").innerHTML = UI.icon("undo");
  $("reviewArrivalDraft").innerHTML = UI.icon("sequence");
  $("recoverDeployment").onclick = () => $("fleetBuilder").querySelector("[data-reset-arrivals]").click();
  $("closeArrivalSolver").onclick = () => { $("arrivalSolver").hidden = true; ++arrivalSearchVersion; };
  $("reviewArrivalDraft").onclick = () => { $("arrivalSolver").hidden = false; };
  $("discardArrival").onclick = () => {
    ++arrivalSearchVersion; ++state.previewVersion; state.previewing = false;
    state.arrivalReview = null; state.arrivalDraft = null; $("arrivalSolver").hidden = true;
    if (state.view.phase === "planning") { state.prototypes = state.prototypes.filter(p => p.verb !== "arrival-review"); saveCachedDraft(); render(); }
    else { updateCommitAvailability(); draw(); }
  };
  $("acceptArrival").onclick = () => {
    const r = state.arrivalReview;
    if (!r?.candidates?.length || r.planHash !== JSON.stringify(state.plan) || state.view.phase !== "deployment" || state.view.submitted) {
      arrivalNotice("PROTOTYPE · assembly changed · choose objective again", "Recompute by choosing the objective again before accepting changes to this assembly."); $("acceptArrival").disabled = true; return;
    }
    const c = r.candidates[0], group = state.arrivalGroups.find(g => g.id === r.groupId);
    saveFleetUndo("Accepted the proposed arrival vector."); Object.assign(group, { entryBearing: c.entryBearing, heading: c.heading, speed: c.speed });
    r.accepted = true;
    state.arrivalDraft = structuredClone(r); state.fleetSelection = r.shipId;
    arrivalNotice("PROTOTYPE · retained draft · check after deploy", "Entry accepted. First-turn route retained, not sealed. Deploy commits entry only; engine forecasts reject impacts before first-turn draft review.");
    $("acceptArrival").disabled = true;
    buildFleet(); draw();
  };
  async function forecastArrivalDraft() {
    const draft = state.arrivalDraft, turn = state.view.turn, version = ++state.previewVersion;
    state.prototypes.push({ verb: "arrival-review", shipId: draft.shipId, target: { id: draft.bodyId } });
    saveCachedDraft();
    state.previewing = true; $("arrivalSolver").hidden = false;
    $("arrivalObjective").disabled = true; $("acceptArrival").disabled = true;
    arrivalNotice("PROTOTYPE · checking route · Seal blocked", "Checking retained routes with the engine. Seal remains blocked until a successful forecast; any installed draft still needs explicit player review and Seal.");
    render();
    const viable = [];
    for (const c of draft.candidates) {
      if (version !== state.previewVersion || turn !== state.view.turn || state.view.submitted) return;
      const command = { duration: Number($("duration").value), groups: [{ shipIds: [draft.shipId], flight: c.flight }] };
      try {
        const result = await request("preview", { turn, command, horizon: 64800 });
        if (version !== state.previewVersion || turn !== state.view.turn || state.view.submitted) return;
        const path = result.paths.find(p => p.id === draft.shipId);
        if (!path || path.failure || path.horizonLimited || path.status !== "complete") continue;
        const arrival = path.transitions.at(-1).time - state.view.time;
        const deltaV = path.propulsion.deltaV;
        const exposure = path.points.reduce((n, p) => n + 1 + Math.max(0, Math.cos(Math.atan2(p.y, p.x) - state.view.arrival.bearing - Math.PI)), 0) / path.points.length;
        const score = draft.objective === "time" ? arrival : draft.objective === "quiet" ? deltaV * exposure : deltaV;
        viable.push({ c, result, command, score, arrival, deltaV });
      } catch (_) { /* A failed guidance forecast rejects this candidate, not every possible route. */ }
    }
    if (version !== state.previewVersion || turn !== state.view.turn || state.view.submitted) return;
    state.previewing = false;
    const chosen = viable.sort((a, b) => a.score - b.score)[0];
    if (!chosen) {
      arrivalNotice("PROTOTYPE · no verified route · discard or adjust", "No collision-free completed orbit in three engine forecasts. Draft not installed. Discard and plot another gateway or route; this bounded failure is not physical impossibility.");
      render(); return;
    }
    state.groups = chosen.command.groups; state.paths = chosen.result.paths; state.previewResult = chosen.result;
    state.previewWarnings = chosen.result.warnings || [];
    $("arrivalProposal").textContent = `Orbit +${number(chosen.arrival / 3600)} h\nForecast ΣΔv ${number(chosen.deltaV)} km/s / 18 h`;
    $("arrivalProposal").dataset.tip = `Engine forecast: ${viable.length}/3 completed, impact-free routes. Cumulative guidance impulse over the full 18-hour forecast, including post-arrival guidance; not a minimum transfer cost. The earlier geometric seed estimate excludes this guidance work.`;
    $("arrivalDraftLegs").innerHTML = chosen.c.flight.legs.map(leg => `<li>${leg.mode === "translate" ? `Transit → L${leg.toLayer}` : `Orbit ${esc(state.view.bodies.find(b => b.id === leg.bodyId).name)} · 80 km`}</li>`).join("");
    arrivalNotice("FORECAST VERIFIED · draft only · review then Seal", "Route forecast achieves orbit without a predicted impact. Inspect and adjust in the flight editor, then Seal explicitly.", false);
    state.prototypes = state.prototypes.filter(p => p.verb !== "arrival-review");
    state.selected = new Set([draft.shipId]); state.arrivalDraft = null; saveCachedDraft(); render(); loadSelection();
  }
  function targetSnapshot(shipIds) {
    state.targetUndo.push(structuredClone({ groups: state.groups, reconfigure: state.reconfigure, prototypes: state.prototypes,
      plot: state.plot, parameter: state.parameter, exitMarkers: state.exitMarkers, layer: state.layer, camera: state.camera, shipIds, meetup: state.meetup }));
    if (state.targetUndo.length > 32) state.targetUndo.shift();
  }
  $("undoTarget").onclick = () => {
    const previous = state.targetUndo.pop(); if (!previous || state.view.submitted) return;
    clearTimeout(previewTimer); state.previewVersion++;
    const ids = previous.shipIds;
    state.meetup = previous.meetup;
    state.groups = [...state.groups.map(g => ({ ...g, shipIds: g.shipIds.filter(id => !ids.includes(id)) })).filter(g => g.shipIds.length),
      ...previous.groups.map(g => ({ ...g, shipIds: g.shipIds.filter(id => ids.includes(id)) })).filter(g => g.shipIds.length)];
    state.prototypes = [...state.prototypes.filter(p => !ids.includes(p.shipId)), ...previous.prototypes.filter(p => ids.includes(p.shipId))];
    state.reconfigure = [...state.reconfigure.filter(op => !ids.includes(op.shipId)), ...previous.reconfigure.filter(op => ids.includes(op.shipId))];
    state.exitMarkers = [...state.exitMarkers.filter(m => !m.shipIds.some(id => ids.includes(id))), ...previous.exitMarkers.filter(m => m.shipIds.some(id => ids.includes(id)))];
    if (ids.some(id => state.selected.has(id))) {
      state.layer = previous.layer; state.camera = previous.camera; state.parameter = previous.parameter;
    }
    $("layerSelect").value = state.layer;
    for (const id of ids) state.invalidDrafts.delete(id);
    state.draftError = state.invalidDrafts.size ? "Correct other invalid drafts before sealing." : null; state.paths = []; state.targeting = false; state.previewing = false;
    saveCachedDraft();
    clearError(); render(); loadSelection();
    if (previous.plot && state.selected.has(previous.plot.shipId)) { state.plot = previous.plot; render(); }
    if (state.groups.length) { state.previewing = true; previewDraft(); }
  };
  function verbEligibility(verb, target) {
    const ships = state.view.own.filter(s => state.selected.has(s.id)), eligible = [], excluded = [];
    const burnBlock = verb === "burn" && groupRendezvousBurnBlock(ships);
    for (const ship of ships) {
      const sourceLayer = verb !== "join" && state.plot?.shipIds?.includes(ship.id) ? plannedLayer(state.plot.legs.length) : ship.layer ?? 0;
      const reason = state.view.submitted ? "sealed" : !ship.alive ? "destroyed" : !ship.editable ? "locked" :
        state.busy ? "busy" : burnBlock || (sourceLayer !== (target.layer ?? state.layer) ? `wrong layer L${sourceLayer}` :
        ["transit", "relay"].includes(verb) && ship.carryingRelic ? "cargo forbids translation" :
        !ship.modules.drive ? "no drive" : ["capture", "capture-approach"].includes(verb) && !ship.modules.capture ? "no capture hardware" :
        verb === "capture-approach" && ships.length > 1 ? "one site cannot supply every hull; use Capture-ready orbits" :
        verb === "capture-approach" && ship.cargoCount >= ship.cargoCapacity ? "no empty capture slot" :
        verb === "join" && ship.id === target.id ? "cannot join self" :
        verb === "rendezvous" && ship.id === target.id ? "cannot rendezvous with self" :
        verb === "strike" && !ship.modules.warhead ? "requires live warhead; unarmed collision damage is not modeled" :
        verb === "flyby" && target.kind !== "body" && (!ship.modules.laser || !ship.systems.laser.enabled) ? "requires enabled laser" :
        target.kind === "bearing" ? "bearing only; inspect ranged evidence first" : null);
      if (reason) excluded.push(`${ship.name}: ${reason}`); else eligible.push(ship);
    }
    return { eligible, excluded, summary: `Affects: ${eligible.map(s => s.name).join(", ") || "none"}\nExcluded: ${excluded.join("; ") || "none"}` };
  }
  function replaceFlights(ids, flight) {
    if (flight.mode !== "formation" && state.formation?.shipIds.some(id => ids.includes(id))) state.formation = null;
    const before = state.groups;
    state.groups = before.map(g => ({ ...g, shipIds: g.shipIds.filter(id => !ids.includes(id)) })).filter(g => g.shipIds.length);
    for (const id of ids) {
      const old = before.find(g => g.shipIds.includes(id));
      state.groups.push({ ...old, shipIds: [id], flight: structuredClone(flight) });
      state.invalidDrafts.delete(id);
    }
  }
  function meetupEligibility(target) {
    const eligible = [], excluded = [];
    for (const ship of state.view.own.filter(s => state.selected.has(s.id))) {
      const reason = state.view.submitted ? "sealed" : state.busy ? "busy" : !ship.alive ? "destroyed" :
        !ship.editable ? "locked" : (ship.layer ?? 0) !== (target.layer ?? state.layer) ? `different layer L${ship.layer ?? 0}` :
        !ship.modules.drive ? "no drive" : state.reconfigure.some(op => op.shipId === ship.id || op.targetId === ship.id) ? "pending regroup; undo it first" : null;
      if (reason) excluded.push(`${ship.name}: ${reason}`); else eligible.push(ship);
    }
    return { eligible, excluded, summary: `Affects: ${eligible.map(s => s.name).join(", ") || "none"}\nExcluded: ${excluded.join("; ") || "none"}${eligible.length < 2 ? "\nSelect at least two eligible ships in this layer." : ""}` };
  }
  function formationPoint(m = state.formation) {
    const objective = m.flight.objective, reference = m.standing && m.reference;
    const p = reference || objective.point || (objective.bodyId ? state.view.bodies.find(b => b.id === objective.bodyId) :
      state.view.contacts.find(c => c.id === objective.contactId));
    if (!p) return null;
    const offset = Formation.rotate(objective.offset || { forward: 0, lateral: 0 }, m.flight.approachBearing ?? 0);
    const age = reference || objective.contactId ? state.view.time - p.epoch : 0;
    return { x: p.x + (p.vx || 0) * age + offset.x, y: p.y + (p.vy || 0) * age + offset.y,
      vx: p.vx || 0, vy: p.vy || 0, layer: p.layer ?? 0 };
  }
  function stageFormation(target) {
    const { eligible, excluded, summary } = meetupEligibility(target);
    if (eligible.length < 2 || excluded.length) return showError({ message: summary + "\nSelect only eligible hulls; no formation member is silently excluded." });
    const x = eligible.reduce((n, s) => n + s.x, 0) / eligible.length, y = eligible.reduce((n, s) => n + s.y, 0) / eligible.length;
    const bearing = Math.atan2(target.y - y, target.x - x);
    const objective = target.kind === "body" ? { bodyId: target.id, offset: { forward: -(target.radius + 2000), lateral: 0 } } :
      target.kind === "track" ? { contactId: target.id, offset: { forward: -2000, lateral: 0 } } :
        { point: { x: target.x, y: target.y, vx: 0, vy: 0, layer: target.layer ?? state.layer } };
    state.formation = { shipIds: eligible.map(s => s.id), open: true, horizon: 3600,
      flight: { mode: "formation", id: `formation-${state.view.turn}-${Date.now()}`, leadId: eligible[0].id,
        objective, pattern: "line", spacing: 500, approachBearing: bearing, echelonSeconds: 0, timeout: 3600, maintainStation: false } };
    state.meetup = null; state.plot = null; state.parameter = null; state.targeting = false;
    $("formationEditor").style.left = ""; draw();
    rebuildFormation();
  }
  function rebuildFormation() {
    const m = state.formation; if (!m || m.partial || state.view.submitted || state.busy) return;
    m.issues = []; m.standing = false;
    state.paths = []; state.previewResult = null; state.previewWarnings = []; state.coordination = [];
    const fields = [...$("formationEditor").querySelectorAll("input[type=number]")];
    const invalid = fields.filter(el => !(el.closest("#formationOffsets") && m.flight.pattern !== "custom") &&
      !(el.id === "formationSpacing" && m.flight.pattern === "custom") &&
      (!el.validity.valid || el.id !== "formationArrival" && el.value === ""));
    fields.forEach(el => el.setAttribute("aria-invalid", String(invalid.includes(el))));
    if (invalid.length) {
      state.previewVersion++; state.previewing = false; clearTimeout(previewTimer);
      for (const id of m.shipIds) state.invalidDrafts.add(id);
      state.draftError = "Correct the invalid formation field before sealing."; saveCachedDraft(); render(); return;
    }
    replaceFlights(m.shipIds, m.flight);
    state.previewVersion++; state.previewing = true; state.draftError = null;
    clearError(); clearTimeout(previewTimer); saveCachedDraft(); render(); previewTimer = setTimeout(previewDraft, 180);
  }
  $("formationApproach").onclick = () => {
    if ($("formationApproach").getAttribute("aria-disabled") === "true") return;
    if (state.formation && !state.formation.partial && state.formation.shipIds.length === state.selected.size &&
      state.formation.shipIds.every(id => state.selected.has(id))) {
      state.formation.open = true; render(); return;
    }
    const own = state.view.own.filter(s => state.selected.has(s.id));
    const center = { x: own.reduce((n, s) => n + s.x, 0) / own.length, y: own.reduce((n, s) => n + s.y, 0) / own.length };
    stageFormation({ kind: "space", x: center.x + 12000, y: center.y, layer: state.layer });
  };
  UI.instrumentButton($("formationApproach"), "formation", "Coordinated formation approach");
  UI.instrumentButton($("closeFormation"), "close", "Close formation editor; keep draft");
  $("closeFormation").onclick = () => { state.formation.open = false; render(); loadSelection(); canvas.focus(); };
  $("formationPatterns").innerHTML = ["line", "column", "wedge", "custom"].map(pattern =>
    `<button type="button" class="icon-button" data-formation-pattern="${pattern}" aria-label="${UI.glyphs["formation-" + pattern][0]}" aria-pressed="false" title="${UI.glyphs["formation-" + pattern][0]}">${UI.icon("formation-" + pattern)}</button>`).join("");
  $("formationPatterns").onclick = e => {
    const button = e.target.closest("[data-formation-pattern]");
    if (!button || state.view.submitted) return;
    const m = state.formation, f = m.flight, pattern = button.dataset.formationPattern;
    if (pattern === "custom" && f.pattern !== "custom") {
      f.offsets = Formation.offsets(m.shipIds.length, f.pattern, f.spacing);
      m.patternSpacing = f.spacing;
      delete f.spacing;
    }
    if (pattern !== "custom") {
      delete f.offsets;
      f.spacing = f.spacing ?? m.patternSpacing ?? 500;
    }
    f.pattern = pattern;
    if (pattern === "custom") $("formationPrecision").open = true;
    draw(); rebuildFormation();
  };
  const formationFields = { formationSpacing: "spacing", formationArrival: "arrivalAfter", formationBearing: "approachBearing",
    formationEchelon: "echelonSeconds", formationTimeout: "timeout" };
  for (const [id, field] of Object.entries(formationFields)) $(id).oninput = e => {
    if (!state.formation || state.view.submitted) return;
    if (id === "formationArrival" && e.target.value === "") delete state.formation.flight[field];
    else state.formation.flight[field] = e.target.valueAsNumber * (id === "formationBearing" ? Math.PI / 180 : 1);
    rebuildFormation();
  };
  for (const [id, axis] of [["formationX", "x"], ["formationY", "y"]]) $(id).oninput = e => {
    if (!state.formation || state.view.submitted) return;
    const point = formationPoint();
    state.formation.flight.objective = { point: { ...point, [axis]: e.target.valueAsNumber } }; rebuildFormation();
  };
  $("formationHorizon").oninput = e => {
    if (!state.formation || state.view.submitted) return;
    state.formation.horizon = e.target.valueAsNumber; rebuildFormation();
  };
  $("formationStation").onchange = e => { if (!state.view.submitted) { state.formation.flight.maintainStation = e.target.checked; rebuildFormation(); } };
  $("formationLead").onchange = e => {
    if (state.view.submitted) return;
    state.formation.flight.leadId = e.target.value; rebuildFormation();
  };
  $("formationOffsets").oninput = e => {
    if (state.view.submitted || !e.target.dataset.axis) return;
    state.formation.flight.offsets[Number(e.target.dataset.slot)][e.target.dataset.axis] = e.target.valueAsNumber;
    rebuildFormation();
  };
  $("formationPrecision").ontoggle = $("formationEvidence").ontoggle = () => { if (state.view) draw(); };
  $("formationEditor").onkeydown = e => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); $("closeFormation").click(); }
  };
  function drawSortie(t, label) {
    const pane = sortiePanel(), lead = sortieShip(), preview = state.sortieReview || state.sortieStaged;
    state.sortieGhostPoints = [];
    if (!lead || !local(lead)) return;
    const draftPath = state.paths.find(path => path.id === lead.id);
    const gate = draftPath?.departureGate || lead.departureGate;
    const gateLabel = sortieGateLabel(gate);
    if (gateLabel) {
      const path = draftPath || state.standingPaths.find(path => path.id === lead.id);
      const point = gate.nextLeg == null ? lead : path?.points?.find(p => p.legIndex === gate.nextLeg) || lead;
      label(t.point(local(point) ? point : lead), gateLabel, "#ffd389", 26, true);
    }
    if (pane.hidden || !pane.open || state.sortieGeometryHidden || preview?.shipId !== lead.id || !sortieCurrent(preview)) return;
    const node = t.point(lead);
    ctx.save(); ctx.strokeStyle = "#8ce7ff"; ctx.setLineDash([4, 4]);
    const points = new Map([[lead.id, lead]]), paths = new Map();
    const kinds = new Map(lead.inventory.map(m => [m.id, m.type]));
    const count = ids => Object.entries(ids.reduce((counts, id) => {
      const kind = kinds.get(id) || id.match(/:([a-z-]+)-\d+$/)?.[1];
      if (kind) counts[kind] = (counts[kind] || 0) + 1;
      return counts;
    }, {})).map(([kind, n]) => `${n} ${kind}`).join(" · ");
    for (const slot of [...preview.slots, ...preview.vacancies]) {
      const offset = slot.flight?.offset || slot.offset;
      const parent = points.get(slot.parentId) || paths.get(slot.member.split("/").slice(0, -1).join("/")) || lead;
      const pose = { x: parent.x + offset.x, y: parent.y + offset.y, layer: lead.layer };
      if (slot.childId) points.set(slot.childId, pose);
      paths.set(slot.member, pose);
      const p = t.point(pose), anchor = t.point(parent);
      state.sortieGhostPoints.push(p);
      ctx.beginPath(); ctx.moveTo(anchor.x, anchor.y); ctx.lineTo(p.x, p.y); ctx.stroke();
      if (slot.flight) { ctx.beginPath(); ctx.arc(p.x, p.y, 7, 0, Math.PI * 2); ctx.stroke(); }
      else drawVacantSlot(p);
      label(p, slot.flight ? `${slot.member} · ${count(slot.moduleIds)}` : `${slot.member} · empty`, "#8cc6d7", 18, true);
    }
    label(node, `Retained · ${count(preview.remainder)}`, "#8cc6d7", -20, true);
    label(node, `Rated limit ${number(Math.min(...preview.slots.map(s => s.acceleration)))} km/s² · ` +
      `${preview.envelopeSeconds === null ? "outside envelope" : `station ≥ ${number(preview.envelopeSeconds)} s`} · ` +
      `recall ideal ≥ ${number(preview.slowestSeconds + 10)} s`, "#8cc6d7", 30, true);
    if (preview.path?.points?.length) {
      ctx.beginPath(); ctx.strokeStyle = "#8cc6d7";
      let prior;
      for (const point of preview.path.points) {
        if (!local(point)) { prior = null; continue; }
        const p = t.point(point);
        if (prior?.segment === point.segment) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y);
        prior = point;
      }
      ctx.stroke();
    }
    ctx.restore();
  }
  function positionSortie(t) {
    const pane = sortiePanel(), callout = $("sortieCallout"), lead = sortieShip();
    if (!showPatternCallout(pane, callout, !!lead && state.mapEpoch === null) || !lead) return;
    const map = canvas.getBoundingClientRect();
    const point = local(lead) ? t.point(lead) : null, summary = pane.querySelector("summary").getBoundingClientRect();
    const x = point && point.x >= 0 && point.x <= t.width ? map.left + point.x : (summary.left + summary.right) / 2;
    const y = point && point.y >= 72 && point.y <= t.height ? map.top + point.y : (summary.top + summary.bottom) / 2;
    const planner = document.querySelector(".planner").getBoundingClientRect();
    const objects = [...state.markers.filter(m => ["ship", "contact", "cargo", "body", "gateway"].includes(m.kind) && !m.otherLayer),
      ...state.sortieGhostPoints].filter(m => m.x >= 0 && m.x <= t.width && m.y >= 0 && m.y <= t.height)
      .map(m => UI.selectionHullRect({ x: map.left + m.x, y: map.top + m.y }));
    const controls = [$("phaseReadout"), $("error"), $("commitStrip"), document.querySelector(".layer-stack"), document.querySelector(".mapTools")].filter(el => el && !el.hidden)
      .map(el => el.getBoundingClientRect()).filter(r => r.width && r.height);
    const p = UI.placeOverlay({ width: callout.offsetWidth, height: callout.offsetHeight, x, y,
      nearAnchor: true, protectedRects: objects, anchorRects: [UI.selectionHullRect({ x, y })],
      obstacles: controls, hardObstacles: [planner] });
    if (!p) return;
    if (callout.contains(document.activeElement) && state.sortiePosition && state.sortiePosition.leadId === lead.id) return;
    state.sortiePosition = { ...p, leadId: lead.id };
    callout.style.left = `${p.left}px`; callout.style.top = `${p.top}px`;
  }
  function strikeCenter(d, target, at) {
    if (!target || !Number.isFinite(at)) return null;
    if (target.bodyId) return Time.bodyPose(state.view.bodies, target.bodyId, at);
    const c = d.proposal?.target || state.view.contacts.find(c => c.id === target.contactId && (c.ownerId || c.receiverId) === target.sourceHullId);
    if (!c) return null;
    const span = at - (c.stateAt ?? c.stateEpoch ?? c.epoch ?? state.view.time);
    return { x: c.x + span * c.vx, y: c.y + span * c.vy };
  }
  function drawStrikeEditor(t, label) {
    const d = state.strike, { pane, fields: f } = d.ui;
    if (!pane.matches(":popover-open") || state.mapEpoch !== null || state.layer !== 0) return;
    const ships = strikeHulls(), map = canvas.getBoundingClientRect(), trigger = $("planStrike").getBoundingClientRect();
    const primary = ships[0] && t.point(ships[0]);
    const anchor = primary ? { x: map.left + primary.x, y: map.top + primary.y } : { x: trigger.right, y: trigger.bottom };
    const slot = d.slots[d.index], standing = (state.view.strikePlans || []).flatMap(i => i.slots).findLast(s =>
      s.shipId === slot.shipId && !["aborted", "ended"].includes(s.status)), target = strikeTarget(d) || standing?.target;
    const useStanding = !d.target && !!standing;
    const quick = !d.advanced && strikeCurrent(d.proposal) && d.results.get(slot.slotKey);
    const at = useStanding ? standing.arriveAt : f.arrival.valueAsNumber + (d.advanced ? slot.arrivalOffsetSeconds : 0);
    const radius = (useStanding ? standing.gateRadiusKm : d.advanced ? f.radius.valueAsNumber : quick ? d.proposal.gateRadiusKm : NaN) +
      (state.view.bodies.find(b => b.id === target?.bodyId)?.radius ?? 0);
    const bearing = useStanding ? standing.axisRad : d.advanced ? slot.axisRad : quick ? quick.axisRad : NaN;
    const q = strikeCenter(d, target, at);
    const show = f.overlay.checked && q && [q.x, q.y, radius, bearing].every(Number.isFinite) && radius > 0;
    const p = show && t.point(q), projected = km => t.point({ x: q.x + km * Math.cos(bearing), y: q.y + km * Math.sin(bearing) });
    const gate = show && projected(radius), scaled = show && Math.hypot(gate.x - p.x, gate.y - p.y);
    const axis = show && projected(radius + 26 * radius / Math.max(scaled, .1));
    const strip = $("commitStrip").getBoundingClientRect();
    const width = pane.offsetWidth, height = pane.offsetHeight, bottom = strip.height ? Math.min(map.bottom, strip.top) : map.bottom;
    const topFor = position => Math.max(map.top + 8, Math.min(position.top, bottom - height - 8));
    const covers = point => {
      const hull = UI.selectionHullRect({ x: map.left + point.x, y: map.top + point.y }), top = topFor(d.position);
      return hull.left < d.position.left + width && hull.right > d.position.left && hull.top < top + height && hull.bottom > top;
    };
    if (!d.position || d.positionHeight !== height && (ships.some(s => covers(t.point(s))) || show && covers(p))) {
      const points = state.markers.filter(m => !m.otherLayer);
      if (show) points.push(p, gate, axis);
      d.position = UI.placeOverlay({ width, height, ...anchor,
        nearAnchor: true, anchorRects: [UI.selectionHullRect(anchor)],
        protectedRects: points.map(m => UI.selectionHullRect({ x: map.left + m.x, y: map.top + m.y })),
        hardObstacles: [document.querySelector(".planner").getBoundingClientRect(), strip] });
    }
    d.positionHeight = height;
    if (d.position) {
      const left = `${d.position.left}px`, top = `${topFor(d.position)}px`;
      if (pane.style.left !== left) pane.style.left = left;
      if (pane.style.top !== top) pane.style.top = top;
    }
    if (!show) return;
    const colors = { amber: "#ffbd38" };
    const bearings = quick ? [...d.results.values()].map(row =>
      t.point({ x: q.x + radius * Math.cos(row.axisRad), y: q.y + radius * Math.sin(row.axisRad) })) : null;
    UI.strikeGeometry(ctx, p, gate, axis, scaled, label, colors, useStanding || state.view.submitted, bearings);
    const sigma = useStanding ? standing.target.positionSigma : d.proposal?.target.positionSigma;
    if (sigma > 0) {
      ctx.save(); ctx.strokeStyle = "#b482ff"; ctx.setLineDash([3, 5]);
      ctx.beginPath(); ctx.arc(p.x, p.y, sigma / radius * scaled, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
    }
    const achieved = useStanding ? standing.forecastGate?.at : d.results.get(slot.slotKey)?.gate?.at;
    label(p, `${state.view.submitted ? "SEALED · " : ""}T ${number(at)} s${achieved == null ? "" : ` · gate ${number(achieved)} s`}`, colors.amber, 10, true);
    if (d.advanced && !useStanding && !state.view.submitted && !state.strikeStaged) {
      state.markers.push({ id: "strike-gate", kind: "strike-gate", ...gate, radius: 11 },
        { id: "strike-axis", kind: "strike-axis", ...axis, radius: 11 });
    }
  }
  function drawFormation(t, label) {
    const editor = $("formationEditor"), m = state.formation;
    editor.hidden = true;
    if (!m || state.view.phase !== "planning" || !m.shipIds.some(id => state.selected.has(id))) return;
    const point = formationPoint(); if (!point || !local(point)) return;
    const sealed = state.view.submitted, readOnly = sealed || m.partial;
    const forecast = Formation.forecastFor(m.standing ? state.standingFormations : state.previewResult?.formations,
      m.flight.id, m.shipIds, { leadId: m.flight.leadId, startedAt: m.standing ? m.startedAt : undefined });
    const paths = forecast ? (m.standing ? state.standingPaths : state.paths).filter(p =>
      forecast.shipIds.includes(p.id) && p.formation?.formationId === forecast.id && p.formation.startedAt === forecast.startedAt) : [];
    const node = t.point(point), leadFirst = m.shipIds.includes(m.flight.leadId) ?
      [m.flight.leadId, ...m.shipIds.filter(id => id !== m.flight.leadId)] : m.shipIds;
    const slots = m.standing && m.slots || Formation.offsets(leadFirst.length, m.flight.pattern, m.flight.spacing, m.flight.offsets)
      .map((offset, index) => ({ id: leadFirst[index], index, offset: Formation.rotate(offset, m.flight.approachBearing) }));
    for (const { id, index, offset } of slots) {
      const prediction = !state.previewing && paths.find(p => p.id === id)?.formation?.slotAtArrival;
      const p = t.point(prediction ? { ...prediction, layer: point.layer } : { ...point, x: point.x + offset.x, y: point.y + offset.y });
      ctx.strokeStyle = "#00e5ff"; ctx.setLineDash(m.standing || sealed ? [] : [4, 4]);
      ctx.beginPath(); ctx.arc(p.x, p.y, 7, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
      label(p, `${index + 1} · ${state.view.own.find(s => s.id === id)?.name || id}`, "#8cc6d7", 18, true);
    }
    const vector = { x: node.x - Math.cos(m.flight.approachBearing + state.viewRotation) * 90,
      y: node.y + Math.sin(m.flight.approachBearing + state.viewRotation) * 90 };
    ctx.strokeStyle = "#00e5ff"; ctx.setLineDash(m.standing || sealed ? [] : [5, 5]);
    ctx.beginPath(); ctx.moveTo(vector.x, vector.y); ctx.lineTo(node.x, node.y); ctx.stroke(); ctx.setLineDash([]);
    for (const [p, kind] of [[node, "formation-objective"], [vector, "formation-bearing"]]) {
      ctx.strokeRect(p.x - 6, p.y - 6, 12, 12);
      if (!readOnly) state.markers.unshift({ ...p, kind, radius: 16 });
    }
    const times = paths.filter(p => m.shipIds.includes(p.id) && p.formation).map(p => p.formation.arrivalAt - state.view.time);
    const status = sealed ? "Sealed" : m.standing ? "Standing" : "Draft";
    const eta = state.previewing ? "computing" : times.length ? Math.max(...times) < 0 ? "holding" : `+${number(Math.max(...times))} s` : "unavailable";
    label(node, `${status} formation · ${eta}`, "#00e5ff", 30, true, UI.canvasStyle.numberFont, sealed ? "lock" : m.standing ? "formation" : "draft");
    if (!m.open) return;
    editor.hidden = false;
    $("formationTitle").textContent = `${status} formation`;
    $("formationPatterns").querySelectorAll("button").forEach(b => {
      b.disabled = readOnly; b.setAttribute("aria-pressed", String(b.dataset.formationPattern === m.flight.pattern));
      b.title = m.partial ? "Select at least two hulls and plot a new formation to change the remaining slots." :
        UI.glyphs["formation-" + b.dataset.formationPattern][0];
    });
    for (const [id, field] of Object.entries(formationFields)) if (document.activeElement !== $(id))
      $(id).value = field === "approachBearing" ? degrees(m.flight[field]) :
        field === "spacing" ? m.flight.spacing ?? m.patternSpacing ?? 500 : m.flight[field] ?? "";
    for (const [id, axis] of [["formationX", "x"], ["formationY", "y"]]) if (document.activeElement !== $(id)) $(id).value = point[axis];
    if (document.activeElement !== $("formationHorizon")) $("formationHorizon").value = m.horizon;
    $("formationStation").checked = !!m.flight.maintainStation;
    const leadOptions = m.shipIds.map(id => `<option value="${esc(id)}">${esc(state.view.own.find(s => s.id === id)?.name || id)}</option>`).join("");
    if ($("formationLead").innerHTML !== leadOptions) $("formationLead").innerHTML = leadOptions;
    $("formationLead").value = m.flight.leadId; $("formationLead").disabled = readOnly;
    $("formationOffsets").hidden = m.flight.pattern !== "custom";
    if (m.flight.pattern === "custom") {
      const offsets = $("formationOffsets");
      const members = JSON.stringify(slots.map(({ id, index }) => [id, index]));
      if (offsets.dataset.members !== members) {
        offsets.dataset.members = members;
        offsets.innerHTML = "<span></span><span>Along km</span><span>Across km</span>" +
          slots.map(({ id, index }) => `<span>${esc(state.view.own.find(s => s.id === id)?.name || id)}</span>` +
            ["forward", "lateral"].map(axis => `<input type="number" step="any" data-slot="${index}" data-axis="${axis}" aria-label="${esc(id)} ${axis} offset (km)">`).join("")).join("");
      }
      offsets.querySelectorAll("input").forEach(el => {
        if (document.activeElement !== el) el.value = m.flight.offsets[Number(el.dataset.slot)][el.dataset.axis];
      });
    }
    editor.querySelectorAll("input").forEach(el => { el.disabled = readOnly; });
    UI.controlAvailability($("formationSpacing"), [
      ...(sealed ? ["Orders are sealed."] : []),
      ...(m.partial ? ["Select at least two hulls and plot a new formation to change the remaining slots."] : []),
      ...(m.flight.pattern === "custom" ? ["Custom slots use individual offsets, not spacing."] : []),
    ]);
    const slowestName = state.view.own.find(s => s.id === forecast?.slowestHull)?.name || forecast?.slowestHull;
    $("formationSummary").textContent = state.previewing ? "Computing…" : m.issues?.length ? "Formation needs correction" : forecast ?
      `${eta} · slowest ${slowestName} (${forecast.constraint}) · spread ${forecast.actualArrivalSpreadSeconds == null ? "unchecked" : number(forecast.actualArrivalSpreadSeconds) + " s"} / ${forecast.actualSpreadAtLastScheduledArrivalKm == null ? "unchecked" : number(forecast.actualSpreadAtLastScheduledArrivalKm) + " km"}` :
      m.standing ? "Standing slot guidance" : "Preview unavailable";
    const html = m.shipIds.map(id => {
      const path = paths.find(p => p.id === id), f = path?.formation;
      const issue = m.issues?.find(i => i.shipId === id);
      const text = state.previewing ? "…" : issue ? issue.code : path?.failure ? path.failure.code :
        f ? `+${number((f.actualArrivalAt ?? f.arrivalAt) - state.view.time)} s${f.actualArrivalAt == null ? " planned" : ""} · Δv ${number(path.propulsion?.deltaV)} km/s` : "unchecked";
      const tip = issue ? `${issue.message} ${issue.recovery}` + (Number.isFinite(issue.peakAcceleration) ?
        `\nEnvelope acceleration ${number(issue.peakAcceleration)} / available ${number(issue.acceleration)} km/s²; speed bound ${number(issue.speedBound)} / ${number(issue.maxSpeed)} km/s.` : "") :
        path ? `Fuel: not modeled. Heat: ${number(path.heat?.peakHeat ?? 0)}. Contact ranges assume constant velocity; no shot guarantee.\n` +
        (path.encounters || []).map(c => `${c.contactId}: closest ${number(c.closestApproachKm)} km; range entry ${c.weaponRangeEntryAt == null ? "not forecast" : "+" + number(c.weaponRangeEntryAt - state.view.time) + " s"}`).join("\n") : "Numerical preview pending.";
      return `<span>${esc(state.view.own.find(s => s.id === id)?.name || id)}</span><span tabindex="0" data-tip="${esc(tip)}">${esc(text)}</span>`;
    }).join("");
    if ($("formationHullTimes").innerHTML !== html) $("formationHullTimes").innerHTML = html;
    $("formationEvidence").hidden = !paths.some(p => m.shipIds.includes(p.id) && p.formation);
    const encounterHtml = paths.filter(p => m.shipIds.includes(p.id) && p.formation).map(p => `<div>${esc(p.id)} · heat ${number(p.heat?.peakHeat ?? 0)}` +
      (p.encounters || []).map(c => `<br>${esc(c.contactId)} · closest ${number(c.closestApproachKm)} km · range ${c.weaponRangeEntryAt == null ? "outside forecast" : "+" + number(c.weaponRangeEntryAt - state.view.time) + " s"}`).join("") + "</div>").join("");
    if ($("formationEncounters").innerHTML !== encounterHtml) $("formationEncounters").innerHTML = encounterHtml;
    if (!editor.style.left) {
      const rect = canvas.getBoundingClientRect(), r = editor.getBoundingClientRect();
      const protectedRects = state.markers.filter(m => m.kind === "ship" || m.kind.startsWith("formation-")).map(m => ({
        left: rect.left + m.x - 20, right: rect.left + m.x + 20, top: rect.top + m.y - 20, bottom: rect.top + m.y + 20 }));
      const position = UI.placeOverlay({ width: r.width, height: r.height, x: rect.left + node.x, y: rect.top + node.y,
        protectedRects, obstacles: [...document.querySelectorAll(".layer-stack,.mapTools,.corner-controls,#commitStrip,#status,#error")]
          .filter(el => el.getClientRects().length).map(el => el.getBoundingClientRect()) });
      editor.style.left = `${position.left}px`; editor.style.top = `${position.top}px`;
    }
    editor.style.maxHeight = `${Math.max(180, innerHeight - parseFloat(editor.style.top) - 90)}px`;
  }
  function stageMeetup(target) {
    const { eligible, excluded, summary } = meetupEligibility(target);
    if (eligible.length < 2) return showError({ message: summary });
    const ids = eligible.map(s => s.id);
    state.formation = null;
    targetSnapshot([...new Set([...ids, ...(state.meetup?.shipIds || [])])]);
    if (state.meetup) state.prototypes = state.prototypes.filter(p => p.verb !== "joint meet-up");
    state.prototypes = state.prototypes.filter(p => !ids.includes(p.shipId));
    state.plot = null; state.parameter = null; state.targeting = false;
    // A fixed waypoint is intentional: a body/gateway verb does not imply orbit or transit.
    state.meetup = { shipIds: ids, point: { x: target.x + (target.kind === "body" ? target.radius + 1000 : 0), y: target.y, vx: 0, vy: 0, layer: target.layer ?? state.layer },
      targetName: target.name ? `Fixed point near ${target.name}` : `Fixed point · L${target.layer ?? state.layer}`,
      timeout: 21600, horizon: 21600, range: 1, speed: .05, excluded, open: true, joint: null, split: null };
    rebuildMeetup();
  }
  function rebuildMeetup() {
    const m = state.meetup; if (!m || state.view.submitted) return;
    if (Object.keys(m.invalidFields || {}).length) { render(); return; }
    m.standing = false;
    for (const id of m.shipIds) {
      const legs = [{ mode: "waypoint", point: { ...m.point }, positionTolerance: m.range, velocityTolerance: m.speed, timeout: m.timeout }];
      replaceFlights([id], { mode: "sequence", legs });
    }
    state.prototypes = state.prototypes.filter(p => p.verb !== "joint meet-up");
    if (m.joint) for (const shipId of m.shipIds) state.prototypes.push({ shipId, verb: "joint meet-up", target: { ...m.point } });
    state.paths = []; state.previewResult = null; state.previewVersion++; state.previewing = true; state.draftError = null;
    clearError(); clearTimeout(previewTimer); saveCachedDraft(); render(); previewTimer = setTimeout(previewDraft, 180);
  }
  function meetupBurn() {
    const m = state.meetup;
    return m?.editBranch ? m.split?.branches[m.editBranch] : m?.joint?.[m.jointIndex || 0];
  }
  $("closeMeetup").onclick = () => { if (state.meetup) state.meetup.open = false; draw(); canvas.focus(); };
  $("meetupEditor").onkeydown = e => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); $("closeMeetup").click(); }
  };
  $("meetupPrecision").ontoggle = $("meetupBurnPrecision").ontoggle = () => { if (state.view) draw(); };
  for (const detail of [$("meetupPrecision"), $("meetupBurnPrecision")]) detail.querySelector("summary").addEventListener("click", e => {
    e.preventDefault(); e.currentTarget.focus({ preventScroll: true }); detail.open = !detail.open;
    if (state.view) draw();
  });
  function meetupNumber(input) {
    if (!state.meetup || state.view.submitted) return null;
    state.meetup.invalidFields ||= {};
    if (input.checkValidity() && Number.isFinite(input.valueAsNumber)) {
      delete state.meetup.invalidFields[input.id]; input.removeAttribute("aria-invalid"); return input.valueAsNumber;
    }
    state.meetup.invalidFields[input.id] = input.value; input.setAttribute("aria-invalid", "true");
    clearTimeout(previewTimer); state.previewVersion++; state.previewing = false;
    for (const id of state.meetup.shipIds) state.invalidDrafts.add(id);
    state.draftError = "Meet conditions need valid finite numbers. Correct the highlighted field before sealing.";
    saveCachedDraft();
    showError({ message: state.draftError }); render();
    return null;
  }
  $("meetupTimeout").oninput = e => {
    const value = meetupNumber(e.target); if (value === null) return;
    state.meetup.timeout = value; rebuildMeetup();
  };
  $("meetupHorizon").onchange = e => {
    if (!state.meetup || state.view.submitted) return;
    state.meetup.horizon = Number(e.target.value); rebuildMeetup();
  };
  for (const [id, axis] of [["meetupX", "x"], ["meetupY", "y"]]) $(id).oninput = e => {
    const value = meetupNumber(e.target); if (value === null) return;
    state.meetup.point[axis] = value; rebuildMeetup();
  };
  for (const [id, field] of [["meetupRange", "range"], ["meetupSpeed", "speed"]]) $(id).oninput = e => {
    const value = meetupNumber(e.target); if (value === null) return;
    state.meetup[field] = value; rebuildMeetup();
  };
  $("continueTogether").onclick = () => {
    if (!state.meetup || state.view.submitted || state.meetup.joint) return;
    targetSnapshot(state.meetup.shipIds);
    state.meetup.joint = [{ heading: 0, power: .5, duration: 60 }]; state.meetup.jointIndex = 0;
    rebuildMeetup();
  };
  $("addJointBurn").onclick = () => {
    const m = state.meetup; if (!m?.joint || state.view.submitted || m.joint.length >= state.view.rules.maxFlightLegs) return;
    targetSnapshot(m.shipIds); m.editBranch = null; m.joint.push({ heading: m.joint.at(-1).heading, power: .5, duration: 60 });
    m.jointIndex = m.joint.length - 1; draw();
  };
  $("splitMeetup").onclick = () => {
    const m = state.meetup; if (!m?.joint || m.split || state.view.submitted) return;
    targetSnapshot(m.shipIds);
    m.split = { index: m.jointIndex || 0, fraction: .6, departing: [m.shipIds.at(-1)],
      branches: Object.fromEntries(m.shipIds.map((id, i) => [id, { heading: -.7 + i * .6, power: .5, duration: 60 }])) };
    draw();
  };
  $("meetupApproachOnly").onclick = () => {
    const m = state.meetup; if (!m || state.view.submitted) return;
    targetSnapshot(m.shipIds); m.joint = m.split = null; m.editBranch = null; rebuildMeetup();
  };
  $("removeMeetupPrototype").onclick = () => $("meetupApproachOnly").onclick();
  for (const [id, field, lo, hi, scale] of [["meetupPower", "power", 0, 100, .01], ["meetupDuration", "duration", .05, 3600, 1]]) {
    $(id).oninput = e => {
      const burn = meetupBurn(), value = e.target.valueAsNumber;
      if (!burn || state.view.submitted || !Number.isFinite(value) || value < lo || value > hi) return;
      burn[field] = value * scale; draw();
    };
  }
  $("meetupDepartures").onchange = e => {
    const id = e.target.dataset.depart, m = state.meetup;
    if (!id || !m?.split || state.view.submitted) return;
    m.split.departing = [...$("meetupDepartures").querySelectorAll("input:checked")].map(el => el.dataset.depart);
    m.editBranch = null; draw();
  };
  function drawMeetup(t, label) {
    const m = state.meetup, editor = $("meetupEditor");
    editor.hidden = true; state.meetupSegments = [];
    if (!m || state.view.phase !== "planning" || !local(m.point)) return;
    const active = m.shipIds.some(id => state.selected.has(id)), sealed = state.view.submitted;
    const node = t.point(m.point), colors = ["#00e5ff", "#ffbd38", "#b482ff", "#70ffb6", "#ff83cb", "#62aaff"];
    const duration = seconds => seconds >= 3600 ? `${number(seconds / 3600)} h` : seconds >= 60 ? `${number(seconds / 60)} min` : `${number(seconds)} s`;
    const note = (point, text, color, role, priority = 20) => label({ ...point, meetup: true, role }, text, color, priority, true);
    const line = (a, b, color, dash = [5, 5]) => {
      ctx.strokeStyle = color; ctx.setLineDash(dash); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); ctx.setLineDash([]);
      state.meetupSegments.push({ a, b });
    };
    const mark = (p, kind, data = {}) => {
      ctx.strokeStyle = kind === "meet-node" ? "#00e5ff" : "#e1b0ff";
      ctx.beginPath(); ctx.moveTo(p.x, p.y - 9); ctx.lineTo(p.x + 9, p.y); ctx.lineTo(p.x, p.y + 9); ctx.lineTo(p.x - 9, p.y); ctx.closePath(); ctx.stroke();
      state.markers.unshift({ ...p, ...data, kind, radius: 14 });
    };
    m.shipIds.forEach((id, i) => {
      const ship = state.view.own.find(s => s.id === id), path = (m.standing ? state.standingPaths : state.paths).find(p => p.id === id);
      if (!ship) return;
      const points = path?.points || [], color = colors[i % colors.length];
      for (let j = 1; j < points.length; j++) if ((points[j].layer ?? 0) === m.point.layer) line(t.point(points[j - 1]), t.point(points[j]), color, sealed || m.standing ? [] : [5, 5]);
      const arrival = path?.transitions?.find(tr => tr.index === 0)?.time;
      const from = t.point(ship), midpoint = { x: (from.x + node.x) / 2, y: (from.y + node.y) / 2 };
      const at = points.filter(p => (p.layer ?? 0) === m.point.layer).map(t.point).reduce((best, p) =>
        Math.hypot(p.x - midpoint.x, p.y - midpoint.y) < Math.hypot(best.x - midpoint.x, best.y - midpoint.y) ? p : best, from);
      const dx = node.x - from.x, dy = node.y - from.y, length = Math.hypot(dx, dy) || 1;
      const eta = state.previewing ? "…" : arrival == null ? ">forecast" : arrival <= state.view.time ? "reached" : "+" + duration(arrival - state.view.time);
      const dv = state.previewing || !path ? "…" : number(path.propulsion?.deltaV || 0) + ` km/s / ${duration((path.points.at(-1)?.time ?? state.view.time) - state.view.time)}`;
      note({ x: at.x - dy / length * 26, y: at.y + dx / length * 26, anchor: at, shipId: id, deltaV: path?.propulsion?.deltaV },
        `${ship.name} · ETA ${eta} · ΣΔv ${dv}`, color, "approach", 22);
    });
    mark(node, "meet-node");
    note(node, `${sealed ? "🔒" : m.standing ? "◇" : "△"} MEET · hold ≤${duration(m.timeout)}`, "#00e5ff", "node", 24);
    const joints = [];
    let from = node;
    for (const [index, burn] of (m.joint || []).entries()) {
      const length = 45 + burn.power * 85, span = 90 + Math.min(180, burn.duration * .4);
      const end = { x: from.x + Math.cos(burn.heading + state.viewRotation) * span, y: from.y - Math.sin(burn.heading + state.viewRotation) * span };
      const tip = { x: from.x + Math.cos(burn.heading + state.viewRotation) * length, y: from.y - Math.sin(burn.heading + state.viewRotation) * length };
      line(from, end, "#b482ff"); mark(end, "meet-duration", { index, origin: from });
      mark(tip, "meet-vector", { index, origin: from });
      note({ ...end, y: end.y - 20, anchor: end }, `Joint ${index + 1} · ${duration(burn.duration)}`, "#e1b0ff", "joint");
      joints.push({ from, end }); from = end;
    }
    if (m.split && joints[m.split.index]) {
      const leg = joints[m.split.index], f = m.split.fraction;
      const split = { x: leg.from.x + (leg.end.x - leg.from.x) * f, y: leg.from.y + (leg.end.y - leg.from.y) * f };
      mark(split, "meet-split", { origin: leg.from, end: leg.end });
      note({ ...split, y: split.y + 28, anchor: split }, "SPLIT", "#ffbd38", "split", 23);
      for (const id of m.split.departing) {
        const burn = m.split.branches[id], length = 45 + burn.power * 85;
        const tip = { x: split.x + Math.cos(burn.heading + state.viewRotation) * length, y: split.y - Math.sin(burn.heading + state.viewRotation) * length };
        line(split, tip, "#ffbd38"); mark(tip, "meet-branch", { shipId: id, origin: split });
        note(tip, `${state.view.own.find(s => s.id === id)?.name} · ${duration(burn.duration)}`, "#ffbd38", "branch");
      }
    }
    if (!active) return;
    if (!m.open) {
      return;
    }
    editor.hidden = false;
    $("meetupTitle").textContent = sealed ? "🔒 Sealed meet-up" : m.standing ? "◇ Standing meet-up" : "△ Meet-up / approach & hold";
    $("meetupMembers").textContent = m.shipIds.map(id => state.view.own.find(s => s.id === id)?.name).join(" · ");
    $("meetupExcluded").textContent = m.excluded.length ? "Excluded: " + m.excluded.join("; ") : "";
    $("meetupCondition").textContent = `Pairwise goal ≤${number(m.range * 2)} km / ≤${number(m.speed * 2)} km/s · no dock`;
    $("meetupTitle").title = `${m.targetName} · L${m.point.layer} · independent arrival gates; arrivals hold. Close keeps the draft; select the node or press Enter on the map to reopen.`;
    $("meetupProfile").textContent = `Waypoint guidance · ΣΔv full forecast (${duration(m.horizon)})`;
    $("meetupJoint").hidden = !m.joint; $("splitMeetup").hidden = !m.joint;
    $("continueTogether").disabled = sealed || !!m.joint;
    $("splitMeetup").disabled = sealed || !!m.split;
    for (const el of editor.querySelectorAll("input,select,button")) if (!["closeMeetup", "continueTogether", "splitMeetup"].includes(el.id)) el.disabled = sealed || state.busy;
    if (document.activeElement !== $("meetupTimeout") && !Object.hasOwn(m.invalidFields || {}, "meetupTimeout")) $("meetupTimeout").value = m.timeout;
    if (document.activeElement !== $("meetupHorizon")) $("meetupHorizon").value = m.horizon;
    for (const [id, field] of [["meetupRange", "range"], ["meetupSpeed", "speed"]])
      if (document.activeElement !== $(id) && !Object.hasOwn(m.invalidFields || {}, id)) $(id).value = m[field];
    for (const [id, axis] of [["meetupX", "x"], ["meetupY", "y"]])
      if (document.activeElement !== $(id) && !Object.hasOwn(m.invalidFields || {}, id)) $(id).value = Math.round(m.point[axis] * 100) / 100;
    for (const id of ["meetupX", "meetupY", "meetupRange", "meetupSpeed", "meetupTimeout"])
      $(id).setAttribute("aria-invalid", String(Object.hasOwn(m.invalidFields || {}, id)));
    const burn = meetupBurn();
    if (burn) {
      const accelerations = m.shipIds.map(id => (state.view.own.find(s => s.id === id)?.acceleration || 0) * burn.power);
      const range = values => `${Math.min(...values).toFixed(2)}–${Math.max(...values).toFixed(2)}`;
      $("meetupBurnReadout").textContent = `Unmerged a ${range(accelerations)} km/s² · Δv ${range(accelerations.map(a => a * burn.duration))} km/s`;
      if (document.activeElement !== $("meetupPower")) $("meetupPower").value = Math.round(burn.power * 100);
      if (document.activeElement !== $("meetupDuration")) $("meetupDuration").value = burn.duration;
    }
    const departures = $("meetupDepartures"); departures.hidden = !m.split;
    if (m.split) {
      if (departures.dataset.members !== m.shipIds.join("|")) {
        departures.innerHTML = m.shipIds.map(id => `<label><input type="checkbox" data-depart="${esc(id)}">${esc(state.view.own.find(s => s.id === id)?.name)}</label>`).join("");
        departures.dataset.members = m.shipIds.join("|");
      }
      for (const el of departures.querySelectorAll("input")) { el.checked = m.split.departing.includes(el.dataset.depart); el.disabled = sealed; }
    }
  }
  function placeMeetup(t) {
    const el = $("meetupEditor"); if (el.hidden) return;
    const rect = canvas.getBoundingClientRect(), node = t.point(state.meetup.point), r = el.getBoundingClientRect();
    const protectedRects = state.markers.filter(m => m.kind.startsWith("meet-") || m.kind === "ship").map(m => ({
      left: rect.left + m.x - 20, right: rect.left + m.x + 20, top: rect.top + m.y - 20, bottom: rect.top + m.y + 20,
      priority: m.kind.startsWith("meet-") || state.meetup.shipIds.includes(m.id),
    }));
    const obstacles = [...document.querySelectorAll(".layer-stack,.mapTools,.corner-controls,#commitStrip,#timeScrubber,#status,#error,#objectiveInstrument,#extractionAlert")]
      .filter(el => !el.hidden && el.getClientRects().length).map(el => el.getBoundingClientRect());
    const commit = $("commitStrip").getBoundingClientRect(), bottom = Math.min(innerHeight - 12, commit.top - 12);
    const box = (left, top) => ({ left, top, right: left + r.width, bottom: top + r.height });
    const overlap = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const inside = p => p.left >= 8 && p.right <= innerWidth - 8 && p.top >= 78 && p.bottom <= bottom;
    const segments = state.meetupSegments.map(({ a, b }) => [{ x: rect.left + a.x, y: rect.top + a.y }, { x: rect.left + b.x, y: rect.top + b.y }])
      .filter(([a, b]) => UI.segmentIntersectsRect(a, b, rect));
    const clearNodes = p => inside(p) && ![...protectedRects, ...obstacles].some(o => overlap(p, o));
    const clearPriority = p => inside(p) && ![...protectedRects.filter(r => r.priority), ...obstacles].some(o => overlap(p, o));
    const clear = p => clearNodes(p) && !segments.some(([a, b]) => UI.segmentIntersectsRect(a, b, p, 12));
    const editingNumber = el.contains(document.activeElement) && (document.activeElement.type === "number" || document.activeElement.tagName === "SELECT");
    let position = el.style.left && (clear(r) || editingNumber && inside(r)) ? r : null;
    if (!position) {
      const candidates = [];
      for (let y = 80; y + r.height <= bottom; y += 24) for (let x = 8; x + r.width <= innerWidth - 8; x += 24) candidates.push(box(x, y));
      candidates.sort((a, b) => Math.hypot(a.left + r.width / 2 - rect.left - node.x, a.top + r.height / 2 - rect.top - node.y) -
        Math.hypot(b.left + r.width / 2 - rect.left - node.x, b.top + r.height / 2 - rect.top - node.y));
      position = candidates.find(clear) || candidates.find(p => clearPriority(p) && !segments.some(([a, b]) => UI.segmentIntersectsRect(a, b, p, 12))) ||
        candidates.find(clearNodes) || candidates.find(clearPriority) || box(8, 80);
    }
    el.style.left = `${position.left}px`; el.style.top = `${position.top}px`;
  }
  function stageTarget(verb, target) {
    timeNow();
    if (verb === "meet") return stageMeetup(target);
    const { eligible, excluded, summary } = verbEligibility(verb, target);
    if (!eligible.length || ["capture-approach", "capture-ready"].includes(verb) && excluded.length) return showError({ message: summary });
    let approach;
    if (["capture-approach", "capture-ready"].includes(verb)) {
      try { approach = Commands.captureApproach({ bodyId: target.id, capture: verb !== "capture-ready" }, state.view); }
      catch (error) { return showError(error); }
    }
    const ids = eligible.map(s => s.id), prototype = ["relay", "guard", "stealth", "body-flyby"].includes(verb);
    targetSnapshot(ids);
    if (state.meetup?.shipIds.some(id => ids.includes(id))) {
      // A different explicit command replaces this shared plan, never a subset of its barrier.
      state.prototypes = state.prototypes.filter(p => !state.meetup.shipIds.includes(p.shipId) || p.verb !== "joint meet-up");
      state.meetup = null;
    }
    state.prototypes = state.prototypes.filter(p => !ids.includes(p.shipId));
    state.targeting = false; state.targetSnapshot = null; state.parameter = null;
    if (prototype) {
      for (const shipId of ids) state.prototypes.push({ shipId, verb, target: structuredClone(target), radius: 500, period: 600, dwell: 30, relocation: 0 });
      state.parameter = { kind: verb, shipId: ids[0], target: structuredClone(target) };
      saveCachedDraft(); render(); return;
    }
    let leg;
    if (verb === "transit") leg = { mode: "translate", nodeId: target.id, toLayer: target.toLayer, timeout: 21600 };
    else if (verb === "orbit") leg = { mode: "orbit", bodyId: target.id, altitude: 80, timeout: 21600 };
    else if (approach) leg = approach.legs[0];
    else if (verb === "capture") leg = { mode: "capture", [target.kind === "cargo" ? "cargoId" : "bodyId"]: target.id, timeout: 21600 };
    else if (verb === "rendezvous") leg = { mode: "rendezvous", shipId: target.id, timeout: 21600 };
    else if (verb === "join") {
      for (const shipId of ids) {
        state.reconfigure = state.reconfigure.filter(op => op.kind !== "dock" || op.shipId !== shipId);
        state.reconfigure.push({ kind: "dock", shipId, targetId: target.id });
      }
    } else if (["least-time", "match", "flyby", "strike"].includes(verb)) {
      leg = { mode: verb === "strike" ? "strike" : "intercept", [target.kind === "cargo" ? "cargoId" : "contactId"]: target.id, timeout: 21600 };
      $("contact").value = target.id;
      $("interceptProfile").value = verb === "match" ? "rendezvous" : verb === "flyby" ? "combat-flyby" : "least-time";
      if (verb === "strike") leg.horizon = Number($("interceptHorizon").value);
      else if (verb !== "match") Object.assign(leg, { profile: $("interceptProfile").value, horizon: Number($("interceptHorizon").value), range: Number($("interceptRange").value),
        ...(verb === "flyby" ? { opportunities: Number($("interceptOpportunities").value) } : {}) });
    } else if (verb === "waypoint") leg = { mode: "waypoint", point: { x: target.x, y: target.y, vx: 0, vy: 0, layer: state.layer }, timeout: 21600 };
    else if (verb === "burn") {
      if (!state.plot || state.plot.shipIds?.length !== ids.length || !ids.every(id => state.plot.shipIds.includes(id))) {
        const ship = eligible[0], draft = state.groups.find(g => g.shipIds.includes(ship.id))?.flight;
        state.plot = { shipId: ship.id, shipIds: ids, index: 0, legs: remainingLegs(ship, draft || ship.flight, !!draft),
          sourceOffset: draft ? 0 : ship.flightProgress?.index || 0 };
      }
      addBurn(target.time); return;
    }
    if (leg) {
      const append = state.plot?.shipIds?.length === ids.length && ids.every(id => state.plot.shipIds.includes(id));
      const legs = append ? structuredClone(state.plot.legs) : [];
      if (legs.at(-1)?.mode === "coast" && legs.at(-1).duration === undefined) legs.pop();
      if (legs.at(-1)?.mode === "escape" && legs.at(-1).duration === undefined) {
        state.targetUndo.pop(); return showError({ message: "Give the extraction leg a duration before appending a target." });
      }
      legs.push(...(approach ? approach.legs : [leg]));
      if (legs.length > state.view.rules.maxFlightLegs) {
        state.targetUndo.pop(); return showError({ message: "Remove a leg before adding another target." });
      }
      if (verb === "capture" && !append) {
        const flight = { ...leg }; delete flight.timeout;
        state.plot = null; $("mission").value = "capture";
        $("destination").value = leg.bodyId || $("destination").value; $("cargo").value = leg.cargoId || "";
        replaceFlights(ids, flight);
      } else {
        state.plot = { shipId: ids[0], shipIds: ids,
          index: approach ? legs.length - approach.legs.length : legs.length - 1, legs, sourceOffset: 0 };
        $("mission").value = "sequence"; replaceFlights(ids, { mode: "sequence", legs });
      }
      if (verb === "orbit" || ["least-time", "flyby", "strike"].includes(verb))
        state.parameter = { kind: verb === "orbit" ? "orbit" : "horizon", shipId: ids[0], index: legs.length - 1, target: structuredClone(target) };
      if (verb === "transit") focusGatewayExit(target, ids);
    }
    state.previewVersion++; state.previewing = true; state.draftError = null;
    clearTimeout(previewTimer); render(); previewDraft();
    if (approach) $("trajectoryEditor").focus({ preventScroll: true });
  }
  function openTargetMenu(e) {
    if (state.mapEpoch !== null) { timeNow(); return; }
    if (!state.view || state.targeting || state.modulePickup || state.dockPicking) return;
    const marker = contextHit(e), r = canvas.getBoundingClientRect(), t = transform();
    if (state.view.phase === "deployment") {
      const body = state.view.bodies.find(b => b.id === marker?.id);
      if (body) {
        targetMenu.open({ x: e.clientX, y: e.clientY, title: body.name, summary: "Public body · arrival and first-turn draft",
          actions: [{ id: "arrival-orbit", label: "Plan arrival to orbit…", glyph: "rendezvous", disabled: state.view.submitted, run: () => reviewArrival(body) }] });
      } else if (marker) choose(marker.id);
      return;
    }
    if (!state.selected.size || state.view.phase !== "planning") {
      if (marker) choose(marker.id); return;
    }
    const object = marker && (state.view.gateways.find(g => g.id === marker.id && g.layer === state.layer) ||
      state.view.own.find(s => s.id === marker.id) || state.view.bodies.find(b => b.id === marker.id) || state.view.contacts.find(c => c.id === marker.id));
    const x = e.clientX - r.left, y = e.clientY - r.top, burn = burnPathHit(x, y);
    const target = object ? { ...object, kind: marker.kind === "contact" ? object.kind : marker.kind } :
      { kind: "space", layer: state.layer, ...t.world({ x, y }), time: burn?.time };
    if (marker?.otherLayer || target.id === "star") return;
    const action = (id, label, glyph, key, hint, subject = target) => {
      const { eligible, excluded, summary } = verbEligibility(id, subject);
      return { id, label, glyph, key, hint, summary, disabled: !eligible.length || ["capture-approach", "capture-ready"].includes(id) && !!excluded.length,
        run: () => stageTarget(id, subject) };
    };
    const mapRect = canvas.getBoundingClientRect();
    const protectedRects = [
      ...(state.labelBounds || []).filter(l => Math.hypot(l.anchorX - (e.clientX - mapRect.left), l.anchorY - (e.clientY - mapRect.top)) < 35)
        .map(l => ({ left: mapRect.left + l.x - 6, right: mapRect.left + l.x + l.w + 6, top: mapRect.top + l.y - 6, bottom: mapRect.top + l.y + l.h + 6 })),
      ...state.markers.filter(m => m.kind === "ship")
        .map(m => ({ left: mapRect.left + m.x - 30, right: mapRect.left + m.x + 30, top: mapRect.top + m.y - 24, bottom: mapRect.top + m.y + 24 })),
    ];
    const obstacles = [document.querySelector(".planner"), $("commitStrip"), scrubber.element].filter(el => !el.hidden).map(el => el.getBoundingClientRect());
    let actions;
    if (target.kind === "gateway") {
      const choices = marker?.sites ? state.view.gateways.filter(g => g.layer === state.layer && marker.sites.some(s => s.id === g.id)) : [target];
      actions = [...choices.map((g, i) => ({ ...action("transit", choices.length > 1 ? `Transit → L${g.toLayer}` : "Transit", "translate", i ? undefined : "T", undefined, { ...g, kind: "gateway" }),
        id: i ? `transit-${g.toLayer}` : "transit" })),
      action("relay", "Relay · PROTOTYPE", "translate", "R", "Repeated shuttling needs a repeat/dwell command; cannot seal."),
      action("guard", "Guard · PROTOTYPE", "shield", "G", "Quiet station/periodic relocation has no faithful command; cannot seal.")];
      const plan = gatewayPlan();
      if (plan) {
        const ships = editableSelection(), blocked = !ships.length || ships.some(s => s.carryingRelic || !s.modules.drive) || state.view.submitted;
        const gateAction = (g, kind, primary, i = 0) => {
          const selected = kind === "selected", source = selected ? plan.selectedSource : plan.appendSource;
          const index = selected ? plan.selected : plan.append;
          const reasons = [blocked ? "Every affected ship needs drives, no cargo and unsealed orders." : "",
            source !== g.layer ? `Leg ${index + 1} starts in L${source}; choose a gateway there.` : ""].filter(Boolean);
          return { id: primary ? i ? `transit-${g.toLayer}` : "transit" : `${selected ? "retarget" : "append"}-transit${i ? "-" + g.toLayer : ""}`,
            label: `${selected ? state.plot.legs[index].nodeId ? "Retarget" : "Set" : "Append"} leg ${index + 1} · L${source} → L${g.toLayer}`,
            glyph: "translate", key: i ? undefined : primary ? "T" : selected ? "R" : "A", disabled: !!reasons.length,
            summary: reasons.join(" ") || `Affects: ${ships.map(s => s.name).join(", ")}`, hint: reasons.join(" "),
            run: () => {
              state.picked = g.id; gatewayAction(kind);
              if (!selected && state.plot?.legs[plan.append]?.nodeId === g.id) focusGatewayExit(g, state.plot.shipIds);
            } };
        };
        actions = choices.flatMap((g, i) => {
          if (plan.selected === null) return [gateAction(g, "append", true, i)];
          const retarget = plan.selectedSource === g.layer || plan.appendSource !== g.layer;
          return retarget ? [gateAction(g, "selected", true, i), gateAction(g, "append", false, i)] :
            [gateAction(g, "append", true, i), gateAction(g, "selected", false, i)];
        });
      }
    }
    else if (target.kind === "body") actions = [action("orbit", "Orbit", "rendezvous", "O"),
      action("capture-approach", "Approach + capture", "capture", "C", "Achieve capture-band orbit, then capture. Each selected hull has its own goal clock; preview all members."),
      action("capture-ready", "Capture-ready orbits", "rendezvous", "R", "Orbit-only for the entire selection. Independent arrival clocks; task capture explicitly once ready."),
      action("capture", "Capture now", "capture", "A"),
      action("body-flyby", "Flyby · PROTOTYPE", "intercept", "F", "Body flyby is not a supported intercept target; cannot seal.")];
    else if (target.kind === "ship") {
      const sources = state.view.own.filter(s => state.selected.has(s.id) && s.id !== target.id);
      const eligible = sources.filter(s => regroupEligibility(s, target).ready);
      const summary = `Affects: ${eligible.map(s => s.name).join(", ") || "none"} · Excluded: ${sources.filter(s => !eligible.includes(s)).map(s => s.name + ": " + regroupEligibility(s, target).reason).join(", ") || "none"}`;
      actions = [action("rendezvous", "Rendezvous", "rendezvous", "R"), action("join", "Join fleet · physical dock", "dock", "J", "Stages physical docking: ≤1 km and ≤0.1 km/s for 10 s."),
        { id: "regroup", label: "Regroup", glyph: "fleet", key: "G", run: openRegroup },
        { id: "merge-into", label: "Merge into", glyph: "dock", disabled: !sources.length || eligible.length !== sources.length || state.view.submitted, summary, hint: summary,
          run: () => { for (const s of sources) stageRegroup({ kind: "merge", source: s.id, target: target.id }); } },
        { id: "transfer-modules", label: "Transfer modules…", glyph: "fleet", disabled: !eligible.length || state.view.submitted, summary, hint: summary, run: openRegroup },
      ];
    }
    else if (["track", "cargo", "bearing"].includes(target.kind)) {
      const selectedShips = state.view.own.filter(s => state.selected.has(s.id) && s.alive);
      const trackAction = (id, label, glyph, key, type, extra = {}) => {
        const eligible = [], excluded = [];
        for (const s of selectedShips) {
          const reasons = selectionAvailability([s]);
          if (reasons.length) { excluded.push(`${s.name}: ${reasons[0]}`); continue; }
          if (!s.modules?.[type]) { excluded.push(`${s.name}: no ${type}`); continue; }
          const contacts = moduleArcContacts(s);
          if (!sensorCues(s, contacts).some(cue => cue.id === target.id)) {
            excluded.push(`${s.name}: contact not in hull picture`); continue;
          }
          eligible.push(s);
        }
        const summary = `Affects: ${eligible.map(s => s.name).join(", ") || "none"}${excluded.length ? ` · Excluded: ${excluded.join(", ")}` : ""}`;
        return {
          id, label, glyph, key, summary, hint: excluded.length && !eligible.length ? excluded.join(" ") : undefined,
          disabled: !eligible.length,
          run: () => {
            for (const s of eligible) {
              const draft = state.groups.find(g => g.shipIds.includes(s.id));
              const contacts = moduleArcContacts(s);
              const base = Commands.mergeMission(s.systems[type], draft?.systems?.[type] || {});
              const patch = { ...extra, mode: "track", targetId: target.id };
              const heading = arcPointing(s, { ...base, ...patch }, arcPointingContacts(s, contacts)).heading;
              if (Number.isFinite(heading)) patch.heading = heading;
              const next = { ...draft, shipIds: [s.id], systems: { ...(draft?.systems || {}), [type]: Commands.mergeMission(draft?.systems?.[type] || {}, patch) } };
              const remaining = draft?.shipIds.filter(sid => sid !== s.id);
              state.groups = draft ? state.groups.flatMap(g => g !== draft ? [g] :
                remaining.length ? [{ ...g, shipIds: remaining }, next] : [next]) : [...state.groups, next];
            }
            const first = eligible[0];
            if (first) loadSystemSelection(first, state.groups.find(g => g.shipIds.includes(first.id)));
            state.previewVersion++; state.previewing = true;
            state.draftError = state.invalidDrafts.size ? "Correct invalid drafts or discard changes." : null;
            clearError(); clearTimeout(previewTimer); saveCachedDraft();
            previewTimer = setTimeout(previewDraft, 220);
            render(); draw();
          },
        };
      };
      actions = [{ id: "intercept", label: "Intercept ›", glyph: "intercept", key: "I", run: () => targetMenu.open({
        x: e.clientX, y: e.clientY, protectedRects, obstacles, title: "Intercept / " + humanContactName(target.id), summary: "Delivered track · bounded search, not guaranteed shots",
        actions: [action("least-time", "Least time", "escape", "L"), action("stealth", "Stealth · PROTOTYPE", "sensor", "S", "No stealth intercept profile exists; cannot seal."),
          action("match", "Match velocity", "rendezvous", "M"), action("flyby", "Flyby", "intercept", "F"),
          action("strike", "Strike · warhead", "strike", "K")] }) }];
      if (selectedShips.some(s => s.modules?.warhead)) actions.push(action("strike", "Strike · warhead", "strike", "K"));
      if (selectedShips.some(s => s.modules?.laser) && target.kind !== "bearing") {
        const laserEligible = selectedShips.filter(s => !selectionAvailability([s]).length && s.modules?.laser);
        actions.push({
          id: "designate-laser", label: "Designate laser target", glyph: "laser", key: "D",
          disabled: !laserEligible.length,
          summary: `Affects: ${laserEligible.map(s => s.name).join(", ") || "none"}`,
          run: () => {
            for (const s of laserEligible) {
              const draft = state.groups.find(g => g.shipIds.includes(s.id));
              const nextSys = { ...(draft?.systems || {}), laser: Commands.mergeMission(draft?.systems?.laser || {}, { targetId: target.id, priority: "preferred", enabled: true }) };
              const next = { ...draft, shipIds: [s.id], systems: nextSys };
              const remaining = draft?.shipIds.filter(sid => sid !== s.id);
              state.groups = draft ? state.groups.flatMap(g => g !== draft ? [g] :
                remaining.length ? [{ ...g, shipIds: remaining }, next] : [next]) : [...state.groups, next];
            }
            state.previewVersion++; state.previewing = true;
            clearError(); clearTimeout(previewTimer); saveCachedDraft();
            previewTimer = setTimeout(previewDraft, 160);
            render(); draw();
          },
        });
      }
      if (selectedShips.some(s => s.modules?.deceiver)) actions.push(trackAction("jam-contact", "Jam contact", "deceiver", "J", "deceiver", { effect: "jam" }));
      if (selectedShips.some(s => s.modules?.sensor)) actions.push(trackAction("track-sensor", "Track with sensor", "sensor", "T", "sensor"));
    }
    else actions = [action("waypoint", "Waypoint here", "waypoint", "W"),
      action("burn", burn ? "Burn on trajectory" : "Add burn at selected leg", "burn", display.keys.burn.toUpperCase(),
        burn ? "Ctrl/Cmd-click a forecast coast to place a burn for its ship." : undefined)];
    if (["space", "body", "gateway", "ship"].includes(target.kind) && state.selected.size >= 2) {
      const { eligible, summary } = meetupEligibility(target);
      actions.push({ id: "meet", label: "Meet here · then move together…", glyph: "fleet", key: "M",
        disabled: eligible.length < 2, summary, hint: "Supported independent approaches and hold. Joint departure / later split are PROTOTYPE; cannot seal.",
        run: () => stageMeetup(target) });
    }
    if (state.selected.size >= 2 && target.kind !== "bearing") {
      const { eligible, excluded, summary } = meetupEligibility(target);
      actions.push({ id: "formation", label: "Formation approach", glyph: "formation", key: "Q",
        disabled: eligible.length < 2 || !!excluded.length, summary,
        hint: "Shared arrival clock, individual propulsion; line, column or wedge slots. Every selected hull must be eligible.",
        run: () => stageFormation(target) });
    }
    $("gatewayAction").hidden = true;
    targetMenu.open({ x: e.clientX, y: e.clientY, title: target.name || humanContactName(target.id) || `Position / L${state.layer}`,
      summary: state.selected.size > 1 ? `${state.selected.size} hulls selected` : "", actions,
      protectedRects, obstacles });
  }
  function parameterValue(value, relocation = false) {
    const p = state.parameter; if (!p || state.view.submitted || !Number.isFinite(value)) return;
    const prototype = state.prototypes.find(d => d.shipId === p.shipId && d.verb === p.kind);
    if (prototype) {
      for (const draft of state.prototypes.filter(d => d.verb === p.kind && d.target.id === p.target.id)) {
        if (relocation) draft.relocation = Math.max(0, value);
        else if (p.kind === "guard") draft.radius = Math.max(10, Math.min(100000, value));
        else draft.period = Math.max(1, Math.min(86400, value));
      }
      draw();
    } else {
      const leg = state.plot?.legs[p.index]; if (!leg) return;
      if (p.kind === "orbit") leg.altitude = Math.max(10, Math.min(100000, value));
      else { leg.horizon = Math.max(1, Math.min(86400, value)); $("interceptHorizon").value = leg.horizon; }
      queuePlot(); if ($("flightPrecisionDialog").open) precisionFields();
    }
  }
  $("targetParameterValue").oninput = e => { if (e.target.value !== "") parameterValue(Number(e.target.value)); };
  $("relocationPeriod").oninput = e => parameterValue(Number(e.target.value), true);
  function setRelayDwell(value) {
    const p = state.parameter; if (!p || state.view.submitted) return;
    for (const d of state.prototypes.filter(d => d.verb === "relay" && d.target.id === p.target.id))
      d.dwell = Math.max(0, Math.min(86400, value || 0));
    draw();
  }
  $("relayDwell").oninput = e => setRelayDwell(Number(e.target.value));
  function drawTargetGeometry(t, label, circle) {
    if (state.selected.size === 1 && state.view.phase === "planning") {
      const ship = state.view.own.find(s => state.selected.has(s.id));
      const status = ship && Play.fireControl(Play.commander(state.view), ship, true);
      const blocked = status?.targets.find(row => row.relation && row.blocker && local(row.relation));
      if (blocked) {
        UI.drawFireControlRelation(ctx, t, blocked.relation);
        const q = t.point(blocked.relation.limb);
        label({ x: q.x, y: q.y - 12 }, `blocked: ${blocked.blocker.name} · last rollout`, "#ffbd38", 12);
      }
    }
    const p = state.parameter;
    $("targetParameter").hidden = true;
    state.parameterHandle = null;
    $("relayDwellField").hidden = true;
    for (const exit of state.exitMarkers.filter(local)) {
      const q = t.point(exit);
      ctx.strokeStyle = "#56ffcd"; ctx.setLineDash([3, 4]); ctx.strokeRect(q.x - 14, q.y - 14, 28, 28); ctx.setLineDash([]);
      if (!state.layerDrawing.stubs.some(stub => Math.hypot(stub.x - q.x, stub.y - q.y) < 20))
        label({ x: q.x, y: q.y + 16 }, `L${exit.fromLayer ?? exit.toLayer} →`, "#56ffcd", 14);
    }
    let handle;
    for (const d of state.prototypes.filter(d => ["relay", "guard"].includes(d.verb) && local(d.target))) {
      const q = t.point(d.target), radius = d.verb === "guard" ? Math.max(24, d.radius * t.scale) :
        Math.max(120, Math.min(200, 400 * t.scale));
      state.targetBounds.push({ x: q.x - radius - 12, y: d.verb === "guard" ? q.y - radius - 12 : q.y - 12,
        w: radius * 2 + 24, h: d.verb === "guard" ? radius * 2 + 24 : 24 });
      if (d.verb === "guard") {
        ctx.strokeStyle = "#db9aff"; ctx.setLineDash([5, 4]); ctx.beginPath(); ctx.arc(q.x, q.y, radius, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
      } else {
        ctx.strokeStyle = "#db9aff"; ctx.setLineDash([5, 4]); ctx.beginPath(); ctx.moveTo(q.x - radius, q.y); ctx.lineTo(q.x + radius, q.y); ctx.stroke(); ctx.setLineDash([]);
        label({ x: q.x - radius / 2, y: q.y - 30 }, d.verb === "relay" ? `SHUTTLE SCHEMATIC / L${d.target.layer} ↔ L${d.target.toLayer}` : d.verb.toUpperCase(), "#db9aff", 14, true);
      }
      label({ x: q.x, y: q.y + (d.verb === "guard" ? radius + 12 : 35) }, `${state.view.own.find(s => s.id === d.shipId)?.name} / PROTOTYPE – cannot seal`, "#e1b0ff", 15, true);
      if (p?.shipId === d.shipId && p.kind === d.verb && ["guard", "relay"].includes(d.verb)) {
        handle = { x: q.x + radius, y: q.y, center: q, kind: "target-handle", radius: 12 };
        const secondary = d.verb === "relay" ? { x: q.x - radius, y: q.y, field: "dwell" } : { x: q.x, y: q.y - radius, field: "relocation" };
        ctx.strokeStyle = "#e2b1ff"; ctx.strokeRect(secondary.x - 5, secondary.y - 5, 10, 10);
        state.markers.push({ ...secondary, center: q, kind: "target-handle", radius: 12 });
        label({ x: secondary.x, y: secondary.y - 10 }, d.verb === "relay" ? `dwell ${number(d.dwell)} s` : d.relocation ? `relocate ${number(d.relocation)} s` : "relocation off", "#e1b0ff", 13);
        if (d.verb === "relay") label({ x: handle.x, y: handle.y - 10 }, `period ${number(d.period)} s`, "#e1b0ff", 13, true);
        $("targetParameterLabel").textContent = d.verb === "guard" ? "Standoff km" : "Period s";
        $("targetParameterValue").min = d.verb === "guard" ? 10 : 1;
        if (document.activeElement !== $("targetParameterValue")) $("targetParameterValue").value = d.verb === "guard" ? d.radius : d.period;
        $("relocationField").hidden = d.verb !== "guard";
        $("relayDwellField").hidden = d.verb !== "relay";
        if (document.activeElement !== $("relayDwell")) $("relayDwell").value = d.dwell;
        if (document.activeElement !== $("relocationPeriod")) $("relocationPeriod").value = d.relocation;
      }
    }
    if (p && !state.prototypes.some(d => d.shipId === p.shipId) && local(p.target) && state.plot?.shipId === p.shipId && state.plot.index === p.index) {
      const leg = state.plot.legs[p.index], q = t.point(p.target);
      if (p.kind === "orbit" && leg?.mode === "orbit") {
        circle(p.target, p.target.radius + leg.altitude, "#ddabff", [5, 4]);
        const radius = (p.target.radius + leg.altitude) * t.scale;
        handle = { x: q.x + radius, y: q.y, center: q, kind: "target-handle", radius: 12 };
        $("targetParameterLabel").textContent = "Altitude km"; $("targetParameterValue").min = 10;
        if (document.activeElement !== $("targetParameterValue")) $("targetParameterValue").value = leg.altitude;
      } else if (p.kind === "horizon") {
        handle = { x: q.x + 25, y: q.y, center: q, kind: "target-handle", radius: 12 };
        $("targetParameterLabel").textContent = "Horizon s"; $("targetParameterValue").min = 1;
        if (document.activeElement !== $("targetParameterValue")) $("targetParameterValue").value = leg.horizon;
      }
      $("relocationField").hidden = true;
    }
    if (handle && !state.view.submitted) {
      ctx.strokeStyle = "#e2b1ff"; ctx.strokeRect(handle.x - 5, handle.y - 5, 10, 10);
      state.markers.unshift(handle);
      state.parameterHandle = handle;
    }
    for (const d of state.prototypes.filter(d => d.verb !== "joint meet-up")) {
      const ship = state.view.own.find(s => s.id === d.shipId);
      if (ship && local(ship)) label(t.point(ship), "PROTOTYPE – cannot seal", "#e1b0ff", 18, true);
    }
  }
  function placeTargetParameter() {
    const handle = state.parameterHandle, el = $("targetParameter");
    if (!handle) return;
    el.hidden = false;
    const map = canvas.getBoundingClientRect(), rect = r => ({
      left: map.left + r.x - 8, right: map.left + r.x + r.w + 8,
      top: map.top + r.y - 8, bottom: map.top + r.y + r.h + 8,
    });
    const protectedRects = [...state.targetBounds, ...state.labelBounds,
      ...state.markers.filter(m => ["ship", "gateway", "contact", "target-handle"].includes(m.kind))
        .map(m => ({ x: m.x - m.radius, y: m.y - m.radius, w: m.radius * 2, h: m.radius * 2 }))].map(rect);
    const r = el.getBoundingClientRect(), position = UI.placeOverlay({ width: r.width, height: r.height,
      x: map.left + handle.x, y: map.top + handle.y, protectedRects,
      anchorRects: state.targetBounds.map(rect),
      obstacles: [...document.querySelectorAll(".planner,.layer-stack,.mapTools,.corner-controls"), $("commitStrip"), scrubber.element, $("error")]
        .filter(el => !el.hidden).map(el => el.getBoundingClientRect()) });
    el.style.left = `${position.left}px`; el.style.top = `${position.top}px`;
  }
  function cancelDrag() {
    if (drag?.strikeSnapshot && state.strike) {
      const d = state.strike, f = d.ui.fields;
      f.radius.value = drag.strikeSnapshot.radius; f.axis.value = drag.strikeSnapshot.axis;
      strikeSlotWrite(d); drag = null; render(); return;
    }
    if (drag?.formationSnapshot) {
      clearTimeout(previewTimer); state.previewVersion++;
      Object.assign(state, drag.formationSnapshot);
      state.invalidDrafts = new Set(drag.formationSnapshot.invalidDrafts);
      if (state.previewing) previewTimer = setTimeout(previewDraft, 180);
    }
    if (drag?.meetupSnapshot) {
      clearTimeout(previewTimer); state.previewVersion++;
      const saved = drag.meetupSnapshot;
      Object.assign(state, saved); state.invalidDrafts = new Set(saved.invalidDrafts);
      renderErrors();
      if (state.previewing) previewTimer = setTimeout(previewDraft, 180);
    }
    if (drag?.parameterSnapshot) {
      clearTimeout(previewTimer); state.previewVersion++;
      Object.assign(state, drag.parameterSnapshot);
      renderErrors();
      if (state.previewing) previewTimer = setTimeout(previewDraft, 180);
    }
    if (drag?.snapshot) {
      clearTimeout(previewTimer); state.previewVersion++;
      state.plot = drag.snapshot.plot; state.groups = drag.snapshot.groups; state.paths = drag.snapshot.paths;
      state.previewResult = drag.snapshot.previewResult; state.previewWarnings = drag.snapshot.previewWarnings;
      state.coordination = drag.snapshot.coordination;
      state.draftError = drag.snapshot.draftError; state.invalidDrafts = new Set(drag.snapshot.invalid);
      state.previewing = false;
      clearError();
      if (state.draftError) showError({ message: state.draftError });
    }
    if (drag?.hit && state.view.phase === "deployment") {
      if (drag.fleet) {
        Object.assign(state.plan, drag.fleet.vector, { ships: drag.fleet.ships });
        state.arrivalGroups = drag.fleet.groups;
        state.arrivalDraft = drag.fleet.arrivalDraft;
        if (state.view.arrival.placement?.phase || drag.attackEntry) {
          state.fleetSelection = drag.fleet.selection;
          state.assemblySelection = new Set(drag.fleet.selected);
        }
        buildFleet();
        if (arrivalPrecision?.orbital) loadOrbitalEditor();
      }
    }
    if (drag?.hit?.kind === "burn") { $("heading").value = drag.heading; $("power").value = drag.power; }
    drag = null; state.selectionBox = null; render();
  }
  canvas.onpointerdown = e => {
    if (e.button !== 0) return;
    hideBurnCard();
    canvas.focus({ preventScroll: true });
    const sd = state.strike;
    if (sd?.open && sd.pick) {
      const marker = hit(e, m => !m.otherLayer && ["body", "contact"].includes(m.kind));
      const target = strikeTargets(sd).find(row => marker && (marker.kind === "body" ? row.bodyId === marker.id : row.contactId === marker.id));
      if (target) { sd.target = target.key; sd.pick = false; strikeSlotWrite(sd); strikeEdit(sd); renderStrikeEditor(); draw(); }
      return;
    }
    const marker = hit(e), rect = canvas.getBoundingClientRect();
    const routeBurn = !marker && !state.boxMode && !e.shiftKey && !e.altKey && (e.ctrlKey || e.metaKey) &&
      burnPathHit(e.clientX - rect.left, e.clientY - rect.top, true);
    if (routeBurn) {
      drag = { routeBurn, x: e.clientX, y: e.clientY, moved: false };
      canvas.setPointerCapture(e.pointerId); return;
    }
    if (marker?.otherLayer && (state.targeting || state.modulePickup || state.dockPicking)) {
      showError({ message: "Finish or cancel the current-layer target or module gesture before navigating to another layer." }); return;
    }
    drag = { x: e.clientX, y: e.clientY, startX: e.clientX - rect.left, startY: e.clientY - rect.top,
      box: state.view?.phase === "planning" && !state.targeting && (state.boxMode || e.shiftKey && !marker),
      additive: e.shiftKey, subtract: e.ctrlKey || e.metaKey, moved: false, hit: marker, heading: $("heading").value, power: $("power").value,
      fleet: state.view?.phase === "deployment" && !state.view.submitted && !state.busy &&
        ["ship", "hull-placement", "arrival-entry", "course"].includes(marker?.kind) && captureFleet() };
    if (drag.fleet && fixedAttackEntry(state.view.arrival)) {
      const group = state.arrivalGroups.find(g => g.id === (marker.groupId || marker.arrivalGroup));
      if (group) drag.attackEntry = { group, bearing: group.entryBearing };
    }
    if (marker?.groupId && state.view?.phase === "deployment") {
      state.assemblySelection = new Set(marker.shipIds);
      state.fleetSelection = marker.id; buildFleet(); draw();
    }
    if (state.mapEpoch !== null) { drag.timeView = true; drag.box = false; drag.hit = null; canvas.setPointerCapture(e.pointerId); return; }
    if (marker?.kind.startsWith("strike-") && sd?.open) {
      drag.strikeSnapshot = { radius: sd.ui.fields.radius.value, axis: sd.ui.fields.axis.value };
    }
    if (marker?.kind === "target-handle") {
      drag.parameterSnapshot = structuredClone({ prototypes: state.prototypes, plot: state.plot, groups: state.groups,
        paths: state.paths, previewResult: state.previewResult, previewing: state.previewing, draftError: state.draftError });
    }
    if (marker?.kind.startsWith("formation-") && state.formation) {
      state.formation.open = true;
      if (!state.view.submitted && !state.busy) drag.formationSnapshot = structuredClone({
        formation: state.formation, groups: state.groups, paths: state.paths, previewResult: state.previewResult,
        previewing: state.previewing, draftError: state.draftError, invalidDrafts: [...state.invalidDrafts],
      });
      render();
    }
    if (marker?.kind.startsWith("meet-") && state.meetup) {
      state.meetup.open = true;
      if (!state.view.submitted && !state.busy) drag.meetupSnapshot = structuredClone({
        meetup: state.meetup, groups: state.groups, paths: state.paths, prototypes: state.prototypes,
        previewResult: state.previewResult, previewing: state.previewing, commandError: state.commandError,
        draftError: state.draftError, invalidDrafts: [...state.invalidDrafts],
      });
      if (["meet-vector", "meet-duration"].includes(marker.kind)) { state.meetup.jointIndex = marker.index; state.meetup.editBranch = null; }
      if (marker.kind === "meet-branch") state.meetup.editBranch = marker.shipId;
      draw();
    }
    if (marker?.kind.startsWith("leg-") && state.plot && !state.view.submitted) {
      state.plot.index = marker.index;
      drag.snapshot = { plot: structuredClone(state.plot), groups: structuredClone(state.groups), paths: structuredClone(state.paths),
        previewResult: state.previewResult, previewWarnings: state.previewWarnings, coordination: state.coordination,
        draftError: state.draftError, invalid: [...state.invalidDrafts] };
      drag.path = structuredClone(selectedPath()); drag.schedule = plotSchedule(drag.path);
    }
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove = e => {
    state.mapPointer = { clientX: e.clientX, clientY: e.clientY };
    if (!drag) {
      if (wheelFrame) return;
      const marker = hit(e);
      const previousGateway = state.hoverGateway;
      const previousFaded = state.hoverFaded;
      const previousBody = state.hoverBody, previousTick = state.hoverBodyTick;
      const bounds = canvas.getBoundingClientRect();
      state.hoverFaded = !marker ? (state.fadedMarkers || []).find(m =>
        Math.hypot(e.clientX - bounds.left - m.x, e.clientY - bounds.top - m.y) <= m.radius) : null;
      const bodyMarker = (state.bodyHorizonMarkers || []).filter(m =>
        Math.hypot(e.clientX - bounds.left - m.x, e.clientY - bounds.top - m.y) <= m.radius)
        .sort((a, b) => (b.kind === "body-turn") - (a.kind === "body-turn") ||
          Math.hypot(e.clientX - bounds.left - a.x, e.clientY - bounds.top - a.y) -
          Math.hypot(e.clientX - bounds.left - b.x, e.clientY - bounds.top - b.y))[0];
      state.hoverBody = bodyMarker?.id ?? (marker?.kind === "body" ? marker.id : null);
      state.hoverBodyTick = bodyMarker?.kind === "body-turn" ? bodyMarker.id : null;
      state.hoverGateway = marker?.kind === "gateway" ? marker.id : null;
      const previousContact = state.hoverContact;
      state.hoverContact = (marker?.kind === "contact" ? marker : hit(e, m => m.kind === "contact"))?.id || null;
      const r = canvas.getBoundingClientRect(), near = state.selected.size ? pathTime(e.clientX - r.left, e.clientY - r.top) : null;
      const routeBurn = !marker && !state.boxMode && burnPathHit(e.clientX - r.left, e.clientY - r.top, true);
      state.hoverTime = near?.distance <= 16 ? near.time : null;
      const previousArrival = state.hoverArrival;
      state.hoverArrival = marker?.arrivalGroup || (marker && ["arrival-entry", "course"].includes(marker.kind) ? marker.groupId : null);
      if (!state.hoverArrival && state.view?.phase === "deployment") {
        const x = e.clientX - r.left, y = e.clientY - r.top;
        const vector = state.markers.find(m => {
          if (m.kind !== "course") return false;
          const dx = m.x - m.origin.x, dy = m.y - m.origin.y;
          const f = Math.max(0, Math.min(1, ((x - m.origin.x) * dx + (y - m.origin.y) * dy) / Math.max(1, dx * dx + dy * dy)));
          return Math.hypot(x - m.origin.x - f * dx, y - m.origin.y - f * dy) <= 10;
        });
        state.hoverArrival = vector?.groupId || null;
      }
      let burnIndex = marker?.kind.startsWith("leg-") ? marker.index : undefined;
      if (burnIndex === undefined && near?.distance <= 12 && state.plot)
        burnIndex = plotSchedule().find(s => near.time >= s.start && near.time <= s.end && s.leg.mode === "burn")?.index;
      if (burnIndex !== undefined || marker?.kind === "burn") {
        showBurnCard(burnIndex, { left: e.clientX - 8, right: e.clientX + 8, top: e.clientY - 8, bottom: e.clientY + 8 });
      } else if (!burnFocus) hideBurnCard();
      canvas.title = marker?.kind === "hull-placement" ? "Drag the selected hull to a private moon-relative position." :
        marker?.kind === "arrival-entry" && state.view.arrival?.placement?.phase ? "Drag around the moon to set this group's private orbital phase." :
        (marker?.arrivalGroup || marker?.kind === "arrival-entry" && fixedAttackEntry(state.view.arrival)) ?
          state.view.submitted ? "Fleet sealed." : `${arrivalGroupName(state.arrivalGroups.find(g => g.id === (marker.groupId || marker.arrivalGroup)))}. Drag along the arc; use Detach vector for an independent hull.` :
        marker?.kind === "arrival-entry" ? `This entry moves only ${marker.shipIds.length} ship${marker.shipIds.length === 1 ? "" : "s"}: ${marker.shipIds.map(id => state.plan.ships.find(s => s.id === id).name).join(", ")}. Drag along the public entry arc. For coincident entries, select a group's ship in the rail first; the selected group is on top.` :
        marker?.kind === "course" ? `${number(state.plan.speed)} km/s / ${number(degrees(state.plan.heading))}° — drag the open diamond to change velocity` :
        marker?.kind === "target-handle" ? marker.field === "dwell" ? "Drag left/right to change shuttle dwell; or use Dwell seconds beside the path." :
          marker.field === "relocation" ? "Drag up/down to set relocation period (0 = off); or use Relocate seconds beside the station ring." :
          "Drag to adjust this target parameter; its nearby number box provides keyboard precision." :
        marker?.kind === "leg-start" ? "Select manoeuvre; drag along the path to change start time." :
        marker?.kind === "leg-vector" ? "Drag for direction and thrust, not duration. Alt+arrow keys also adjust the selected burn." :
        marker?.kind === "leg-end" ? "Drag along the path to change burn duration. Later legs move with it." :
        marker?.kind === "gateway" ? `${marker.sites ? marker.sites.map(s => s.layers.join("↔")).join(" · ") + ". " : ""}Double-click: view other side (${display.keys.viewGateway.toUpperCase()} on map).` :
        bodyMarker ? `${state.view.bodies.find(b => b.id === bodyMarker.id).name} · public orbital motion. Orbits (${display.keys.orbits.toUpperCase()}): bright arc is the forecast horizon; outline is its end. Green tick is the requested turn upper bound. Target arrivals stay visible.` :
        routeBurn?.ambiguous ? "Forecasts overlap. Select a ship or zoom in to pick its course." :
        routeBurn ? `${state.view.own.find(s => s.id === routeBurn.shipId).name} · +${number(routeBurn.time - state.view.time)} s · Ctrl/Cmd-click or ${display.keys.burn.toUpperCase()} to place a burn.` :
          state.hoverTime !== null ? `+${number(state.hoverTime - state.view.time)} s` : "";
      if (!burnCard.hidden) canvas.title = "";
      if (previousGateway !== state.hoverGateway || previousContact !== state.hoverContact || previousArrival !== state.hoverArrival || previousBody !== state.hoverBody || previousTick !== state.hoverBodyTick ||
        previousFaded?.id !== state.hoverFaded?.id || previousFaded?.layer !== state.hoverFaded?.layer) draw();
      return;
    }
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
    if (drag.routeBurn) return;
    if (!drag.moved) return;
    if (drag.strikeSnapshot) {
      const d = state.strike, f = d.ui.fields, r = canvas.getBoundingClientRect(), target = strikeTarget(d);
      const q = strikeCenter(d, target, f.arrival.valueAsNumber + d.slots[d.index].arrivalOffsetSeconds);
      if (!q) return;
      const p = transform().world({ x: e.clientX - r.left, y: e.clientY - r.top }), x = p.x - q.x, y = p.y - q.y;
      if (drag.hit.kind === "strike-axis") f.axis.value = +(Math.atan2(y, x) * 180 / Math.PI).toFixed(4);
      else f.radius.value = +Math.min(100000, Math.max(.01, Math.hypot(x, y) - (state.view.bodies.find(b => b.id === target.bodyId)?.radius || 0))).toFixed(3);
      strikeSlotWrite(d); draw(); return;
    }
    if (drag.formationSnapshot) {
      const m = state.formation, r = canvas.getBoundingClientRect(), t = transform();
      const world = t.world({ x: e.clientX - r.left, y: e.clientY - r.top }), point = formationPoint();
      if (drag.hit.kind === "formation-objective") m.flight.objective = { point: { ...point, x: world.x, y: world.y } };
      else m.flight.approachBearing = Math.atan2(point.y - world.y, point.x - world.x);
      draw(); rebuildFormation(); return;
    }
    if (drag.meetupSnapshot) {
      const m = state.meetup, marker = drag.hit, r = canvas.getBoundingClientRect(), t = transform();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      if (!drag.moved) return;
      if (marker.kind === "meet-node") {
        const scales = state.view.rules.layerScales || [1, .25, .0625];
        const ratio = display.overlays.allLayers ? scales[m.point.layer] / scales[state.layer] : 1;
        const world = t.world({ x, y });
        m.point.x = world.x * ratio;
        m.point.y = world.y * ratio;
        rebuildMeetup();
      } else if (marker.kind === "meet-split") {
        const a = marker.origin, b = marker.end, dx = b.x - a.x, dy = b.y - a.y;
        m.split.fraction = Math.max(.1, Math.min(.9, ((x - a.x) * dx + (y - a.y) * dy) / Math.max(1, dx * dx + dy * dy)));
        draw();
      } else {
        const burn = marker.kind === "meet-branch" ? m.split.branches[marker.shipId] : m.joint[marker.index];
        const distance = Math.hypot(x - marker.origin.x, y - marker.origin.y);
        if (marker.kind === "meet-duration") burn.duration = Math.max(.05, Math.min(3600, drag.meetupSnapshot.meetup.joint[marker.index].duration + (e.clientX - drag.x) * 2));
        else {
          burn.heading = Math.atan2(marker.origin.y - y, x - marker.origin.x) - state.viewRotation;
          burn.power = Math.round(Math.max(0, Math.min(1, (distance - 45) / 85)) * 100) / 100;
        }
        draw();
      }
      return;
    }
    if (drag.parameterSnapshot) {
      const p = state.parameter, r = canvas.getBoundingClientRect(), t = transform();
      if (p.kind === "horizon") return;
      if (drag.hit.field === "dwell") {
        const d = drag.parameterSnapshot.prototypes.find(d => d.shipId === p.shipId);
        setRelayDwell(Math.round(d.dwell + (drag.x - e.clientX) * 2));
      } else if (drag.hit.field === "relocation") {
        const d = drag.parameterSnapshot.prototypes.find(d => d.shipId === p.shipId);
        parameterValue(Math.round(d.relocation + (drag.y - e.clientY) * 10), true);
      } else if (p.kind === "relay") {
        const d = drag.parameterSnapshot.prototypes.find(d => d.shipId === p.shipId);
        parameterValue(d.period + (e.clientX - drag.x) * 10);
      } else {
        const distance = Math.hypot(e.clientX - r.left - drag.hit.center.x, e.clientY - r.top - drag.hit.center.y);
        parameterValue(Math.round((distance / t.scale - (p.kind === "orbit" ? p.target.radius : 0)) * 10) / 10);
      }
      return;
    }
    if (drag.box) {
      const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      state.selectionBox = { x: Math.min(drag.startX, x), y: Math.min(drag.startY, y), w: Math.abs(x - drag.startX), h: Math.abs(y - drag.startY) };
      draw(); return;
    }
    if (drag.snapshot && state.plot && !state.busy && !state.view.submitted) {
      const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      const leg = state.plot.legs[state.plot.index];
      if (drag.hit.kind === "leg-vector") {
        leg.heading = Math.atan2(drag.hit.origin.y - y, x - drag.hit.origin.x) - state.viewRotation;
        leg.power = Math.round(Math.max(0, Math.min(1, (Math.hypot(x - drag.hit.origin.x, y - drag.hit.origin.y) - 45) / 85)) * 100) / 100;
      } else if (leg.mode === "capture" && marker?.kind === "cargo") {
        leg.cargoId = marker.id; delete leg.bodyId;
      } else {
        const near = pathTime(x, y, drag.path), scheduled = drag.schedule[drag.hit.index];
        if (!near || !scheduled || leg.mode !== "burn") return;
        if (drag.hit.kind === "leg-end") leg.duration = Math.max(0.05, Math.round((near.time - scheduled.start) * 20) / 20);
        else {
          let previous = state.plot.legs[state.plot.index - 1];
          const previousStart = drag.schedule[drag.hit.index - 1]?.leg.mode === "coast" ? drag.schedule[drag.hit.index - 1].start : scheduled.start;
          const duration = Math.max(0.05, Math.round((near.time - previousStart) * 20) / 20);
          if (previous?.mode !== "coast") {
            if (state.plot.legs.length >= state.view.rules.maxFlightLegs) { showError({ message: "Remove a leg before inserting a coast interval." }); return; }
            state.plot.legs.splice(state.plot.index, 0, { mode: "coast", duration }); state.plot.index++;
          } else previous.duration = duration;
        }
      }
      queuePlot(); return;
    }
    if (drag.attackEntry && !state.view.submitted && !state.busy) {
      closeArrivalPrecision(false);
      const { group, bearing } = drag.attackEntry, { origin, bearing: centre, halfWidth = Math.PI / 4 } = state.view.arrival;
      const t = transform(), angleAt = (x, y) => {
        const p = t.world({ x, y });
        return Math.atan2(p.y - origin.y, p.x - origin.x);
      };
      const angle = bearing + angleAt(drag.startX + dx, drag.startY + dy) - angleAt(drag.startX, drag.startY);
      const delta = Math.atan2(Math.sin(angle - centre), Math.cos(angle - centre));
      setAttackBearing(group, centre + Math.max(-halfWidth, Math.min(halfWidth, delta)));
      state.fleetSelection = drag.hit.id;
      if (drag.hit.kind === "ship") state.assemblySelection = new Set([drag.hit.id]);
      updateCommitAvailability(); draw(); return;
    }
    if (drag.hit?.kind === "arrival-entry" && state.view.phase === "deployment" && drag.moved && !state.view.submitted && !state.busy) {
      const orbital = state.view.arrival.placement?.phase;
      if (!orbital) closeArrivalPrecision(false);
      const r = canvas.getBoundingClientRect(), t = transform(), group = state.arrivalGroups.find(g => g.id === drag.hit.groupId);
      const { x, y } = t.world({ x: e.clientX - r.left, y: e.clientY - r.top });
      const center = state.view.arrival.bearing,
        angle = Math.atan2(y - (state.view.arrival.origin?.y || 0), x - (state.view.arrival.origin?.x || 0)),
        delta = Math.atan2(Math.sin(angle - center), Math.cos(angle - center));
      if (orbital) {
        setOrbitalPhase(group, angle);
        if (arrivalPrecision?.orbital) loadOrbitalEditor();
        clearError(); updateCommitAvailability(); draw(); return;
      }
      group.entryBearing = center + Math.max(-Math.PI / 4, Math.min(Math.PI / 4, delta));
      state.fleetSelection = drag.hit.id; state.plan.bearing = group.entryBearing;
      $("arrival").value = degrees(group.entryBearing).toFixed(2); updateCommitAvailability(); draw(); return;
    }
    if (drag.hit?.kind === "hull-placement" && drag.fleet && !state.view.submitted && !state.busy) {
      const { id, anchor } = drag.hit, ship = state.plan.ships.find(s => s.id === id);
      const point = transform().world({ x: anchor.x + dx, y: anchor.y + dy });
      const { origin, placement } = state.view.arrival;
      const x = point.x - origin.x, y = point.y - origin.y;
      ship.placement = { radiusKm: Math.min(placement.radiusKm, Math.hypot(x, y)), bearing: Math.atan2(y, x),
        mode: ship.placement?.mode || "prograde" };
      if (arrivalPrecision?.orbital) loadOrbitalEditor();
      clearError(); updateCommitAvailability(); draw(); return;
    }
    if (drag.hit?.kind === "ship" && !drag.hit.otherLayer && state.view.phase === "deployment" && drag.moved && !state.view.submitted && !state.busy) {
      if (state.view.arrival.placement?.fixed) return;
      const r = canvas.getBoundingClientRect(), t = transform();
      const { x, y } = t.world({ x: e.clientX - r.left, y: e.clientY - r.top });
      const group = state.arrivalGroups.find(g => g.id === state.plan.ships.find(s => s.id === drag.hit.id).arrivalGroup);
      state.plan.ships.find(s => s.id === drag.hit.id).offset = Math.max(-100000, Math.min(100000,
        (-(x - (state.view.arrival.origin?.x || 0)) * Math.sin(group.entryBearing) +
          (y - (state.view.arrival.origin?.y || 0)) * Math.cos(group.entryBearing)) / state.view.rules.layerScales[state.layer]));
      state.fleetSelection = drag.hit.id; updateCommitAvailability(); draw(); return;
    }
    if (drag.hit?.kind === "course" && !state.view.submitted && !state.busy) {
      closeArrivalPrecision(false);
      const r = canvas.getBoundingClientRect(), p = drag.hit.origin, x = e.clientX - r.left - p.x, y = e.clientY - r.top - p.y;
      const group = state.arrivalGroups.find(g => g.id === drag.hit.groupId);
      group.heading = Math.atan2(-y, x) - state.viewRotation; group.speed = state.view.arrival.maxSpeed * Math.max(0, Math.min(1, (Math.hypot(x, y) - 60) / 100)) ** 2;
      state.fleetSelection = drag.hit.id;
      state.plan.heading = group.heading; state.plan.speed = group.speed;
      $("course").value = degrees(state.plan.heading).toFixed(1); $("speed").value = state.plan.speed.toFixed(1);
      updateCommitAvailability(); draw(); return;
    }
    if (drag.hit?.kind === "burn" && !state.view.submitted && !state.busy) {
      const r = canvas.getBoundingClientRect(), p = drag.hit.origin, x = e.clientX - r.left - p.x, y = e.clientY - r.top - p.y;
      $("heading").value = degrees(Math.atan2(-y, x) - state.viewRotation).toFixed(1);
      if ($("mission").value === "burn") $("power").value = Math.round(Math.max(0, Math.min(100, (Math.hypot(x, y) - 45) / .85)));
      draw(); return;
    }
    state.follow = null; const t = transform(); panView(dx / t.scale, dy / t.scale);
    drag.x = e.clientX; drag.y = e.clientY; draw();
  };
  canvas.onpointerup = e => {
    if (!drag) return;
    if (drag.routeBurn) {
      const { moved, routeBurn } = drag, r = canvas.getBoundingClientRect(); drag = null;
      const near = !moved && burnPathHit(e.clientX - r.left, e.clientY - r.top, true);
      if (near && near.shipId === routeBurn.shipId) placeRouteBurn(near);
      return;
    }
    if (drag.strikeSnapshot) {
      if (drag.moved) strikeEdit(state.strike);
      else state.strike.ui.fields[drag.hit.kind === "strike-axis" ? "axis" : "radius"].focus();
      drag = null; render(); return;
    }
    if (drag.timeView) { drag = null; return; }
    if (drag.hit?.kind.startsWith("formation-")) { drag = null; saveCachedDraft(); render(); return; }
    if (drag.hit?.kind.startsWith("meet-")) { drag = null; saveCachedDraft(); render(); return; }
    if (drag.attackEntry && drag.moved) {
      if (drag.attackEntry.group.entryBearing !== drag.attackEntry.bearing)
        fleetHistory.record(drag.fleet, "Moved an approach entry.");
      drag = null; buildFleet(); draw(); return;
    }
    if (drag.hit?.kind === "hull-placement" || drag.hit?.kind === "arrival-entry" && state.view.arrival?.placement?.phase) {
      const kind = drag.hit.kind, moved = drag.moved;
      if (drag.fleet && moved && !state.view.submitted && !state.busy)
        fleetHistory.record(drag.fleet, kind === "hull-placement" ? "Placed a hull." : "Rotated the group orbit.");
      drag = null;
      if (!moved) { openArrivalPrecision(); if (kind === "hull-placement") $("hullPlacementMode").focus(); }
      buildFleet(); draw(); return;
    }
    if (drag.fleet && drag.moved && !state.view.submitted && !state.busy && !state.view.arrival.placement?.fixed) {
      fleetHistory.record(drag.fleet, drag.hit.kind === "ship" ? "Moved a ship within the arrival formation." : "Edited the arrival vector.");
      if (drag.hit.kind !== "ship") budget();
    }
    if (drag.parameterSnapshot) { drag = null; saveCachedDraft(); render(); return; }
    if (drag.hit?.otherLayer) {
      const marker = drag.hit, moved = drag.moved; drag = null;
      if (moved) return;
      setLayer(marker.layer);
      const contact = state.view.contacts.find(c => c.id === marker.id);
      if (contact?.kind === "bearing") {
        choose(marker.id);
        const source = state.view.own.find(s => s.id === contact.ownerId);
        const receiver = Number.isFinite(contact.receiverX) ? { x: contact.receiverX, y: contact.receiverY } : source;
        if (receiver) centerCamera(receiver);
        draw();
      } else focusObject(marker.id);
      return;
    }
    if ((state.modulePickup || state.dockPicking) && !state.view.submitted) {
      const marker = hit(e); drag = null;
      if (state.dockPicking && marker?.kind !== "ship") { showError({ message: "Choose a friendly physical grouping." }); return; }
      queueTopology(marker?.kind === "ship" ? marker.id : undefined); return;
    }
    if (drag?.box && drag.moved) {
      const box = state.selectionBox;
      if (!drag.additive && !drag.subtract) state.selected.clear();
      for (const s of displayShips().filter(s => s.alive && s.editable)) {
        const p = transform().point(s);
        if (p.x >= box.x && p.x <= box.x + box.w && p.y >= box.y && p.y <= box.y + box.h) {
          if (drag.subtract) state.selected.delete(s.id); else state.selected.add(s.id);
        }
      }
      drag = null; state.selectionBox = null; state.boxMode = false; render(); loadSelection(); return;
    }
    if (drag?.snapshot) { drag = null; saveCachedDraft(); renderPlot(); draw(); return; }
    if (drag?.moved && drag.hit?.kind === "ship" && state.view.phase === "deployment") buildFleet();
    if (drag?.moved && drag.hit?.kind === "burn") queueDraft();
    if (drag && !drag.moved) {
      // Body targeting ignores overlapping ships, paths and handles so the nearest public planet/moon wins.
      const bodyTarget = state.targeting && targetsBody(), marker = hit(e, m => !bodyTarget || bodyTarget(m));
      if (state.targeting && !state.view.submitted) {
        if (state.plot) {
          const leg = state.plot.legs[state.plot.index], r = canvas.getBoundingClientRect(), t = transform();
          if (leg.mode === "waypoint") leg.point = { ...t.world({ x: e.clientX - r.left, y: e.clientY - r.top }), vx: 0, vy: 0, layer: state.layer };
          else if (leg.mode === "translate") {
            const node = localGateways().find(g => g.id === marker?.id);
            if (marker?.kind !== "gateway" || !node || plannedLayer() !== state.layer) { showError({ message: `Choose an L${plannedLayer()} gateway for leg ${state.plot.index + 1}.` }); drag = null; return; }
            leg.nodeId = node.id; leg.toLayer = node.toLayer;
          }
          else if (["intercept", "strike"].includes(leg.mode)) {
            if (!["contact", "cargo"].includes(marker?.kind) || !state.view.contacts.some(c => c.id === marker.id && ["track", "cargo"].includes(c.kind))) {
              showError({ message: "Choose a delivered ranged contact, not a bearing-only signal." }); drag = null; return;
            }
            if (marker.kind === "cargo") { leg.cargoId = marker.id; delete leg.contactId; }
            else { leg.contactId = marker.id; delete leg.cargoId; }
          } else {
            drag = null;
            if (marker?.kind !== "body") { showError({ message: `Choose a planet or moon for leg ${state.plot.index + 1}; Escape cancels.` }); return; }
            targetBody(marker.id); return;
          }
          state.targeting = false; state.targetSnapshot = null; drag = null; queuePlot(); return;
        }
        const mode = $("mission").value;
        if (mode === "waypoint") { const r = canvas.getBoundingClientRect(), t = transform(); state.baseFlight = { point: { ...t.world({ x: e.clientX - r.left, y: e.clientY - r.top }), vx: 0, vy: 0, layer: state.layer } }; state.targeting = false; queueDraft(); }
        else if (mode === "translate" && marker?.kind === "gateway") { $("gateway").value = marker.id; state.targeting = false; queueDraft(); }
        else if (marker?.kind === "cargo" && mode === "capture") { $("cargo").value = marker.id; state.targeting = false; queueDraft(); }
        else if (marker?.kind === "body" && bodyTarget) targetBody(marker.id);
        else if (bodyTarget) showError({ message: "Choose a planet or moon; Escape cancels." });
        else if (["contact", "cargo"].includes(marker?.kind) && ["intercept", "strike"].includes(mode)) { $("contact").value = marker.id; state.targeting = false; queueDraft(); }
      } else if (marker?.kind === "gateway") {
        if (!gatewaySelection || gatewaySelection.id !== marker.id) gatewaySelection = {
          id: marker.id, picked: state.picked, text: $("mapSelection").textContent,
        };
        clearTimeout(gatewayClick);
        gatewayClick = setTimeout(() => { gatewaySelection = null; }, 500);
        choose(marker.id, e.shiftKey);
      } else if (marker) choose(marker.id, e.shiftKey);
      else if (state.view.phase !== "deployment") { state.selected.clear(); state.plot = null; render(); }
    }
    drag = null;
  };
  canvas.onpointercancel = cancelDrag;
  canvas.onpointerleave = e => { if (!e.relatedTarget?.closest?.("#contactBands")) state.hoverContact = null; state.hoverTime = null; state.hoverGateway = null; state.hoverArrival = null; state.hoverBody = null; state.hoverBodyTick = null; state.hoverFaded = null; state.mapPointer = null; canvas.title = ""; if (!burnFocus) hideBurnCard(); draw(); };
  canvas.onblur = () => { state.hoverTime = null; };
  canvas.onlostpointercapture = () => { if (drag) cancelDrag(); };
  canvas.oncontextmenu = e => {
    e.preventDefault();
    if (drag?.routeBurn) return;
    if (state.mapEpoch !== null) { timeNow(); return; }
    if (!targetMenu.element.hidden) return;
    if (state.view?.phase !== "planning") { openTargetMenu(e); return; }
    flushWheelDraw();
    const r = canvas.getBoundingClientRect(), near = burnPathHit(e.clientX - r.left, e.clientY - r.top), marker = contextHit(e);
    if (near && (!marker || marker.kind.startsWith("leg-"))) addBurn(near.time);
    else openTargetMenu(e);
  };
  canvas.ondblclick = e => {
    const m = hit(e);
    if (m?.kind === "gateway" && !state.targeting && !state.modulePickup && !state.dockPicking) {
      clearTimeout(gatewayClick);
      if (gatewaySelection?.id === m.id) {
        state.picked = gatewaySelection.picked; $("mapSelection").textContent = gatewaySelection.text;
      }
      gatewaySelection = null; lookThroughGateway(m.id);
    }
    else if (m?.kind.startsWith("leg-")) { precisionFields(); $("flightPrecisionDialog").showModal(); }
    else if (m && !state.targeting) focusObject(m.id);
  };
  function mapWheel(e) {
    e.preventDefault();
    cancelModuleArc(false);
    const r = canvas.getBoundingClientRect();
    zoomCamera(UI.wheelFactor(e), r, e.clientX - r.left, e.clientY - r.top);
    if (!wheelFrame) wheelFrame = requestAnimationFrame(() => {
      wheelFrame = 0;
      drawMap();
    });
  }
  canvas.addEventListener("wheel", mapWheel, { passive: false });
  arcLayer.addEventListener("wheel", mapWheel, { passive: false });
  canvas.onkeydown = e => {
    if (document.querySelector("dialog[open]")) return;
    flushWheelDraw();
    if (e.key === "Enter" && state.formation?.shipIds.some(id => state.selected.has(id))) {
      e.preventDefault(); state.formation.open = true; render(); $("formationSpacing").focus(); return;
    }
    if (e.key.toLowerCase() === display.keys.viewGateway && !e.altKey && !e.ctrlKey && !e.metaKey &&
      !state.targeting && !state.modulePickup && !state.dockPicking) {
      const marker = (state.mapPointer && hit(state.mapPointer)) || state.markers.find(m => m.kind === "gateway" && m.id === state.picked);
      if (marker?.kind === "gateway") { e.preventDefault(); lookThroughGateway(marker.id); return; }
    }
    if (state.mapEpoch !== null && (e.altKey || e.key.toLowerCase() === display.keys.burn ||
      e.key.toLowerCase() === display.keys.regroup || ["Enter", "ContextMenu", "F10"].includes(e.key))) {
      timeNow();
    }
    if (e.key === "Enter" && state.meetup && state.meetup.shipIds.some(id => state.selected.has(id)) && !state.modulePickup && !state.dockPicking) {
      e.preventDefault(); state.meetup.open = true; draw(); $("meetupPrecision").querySelector("summary").focus(); return;
    }
    if (e.key === "ContextMenu" || e.key === "F10" && e.shiftKey) {
      e.preventDefault();
      const r = canvas.getBoundingClientRect(), marker = (state.mapPointer && hit(state.mapPointer)) || state.markers.find(m => m.id === state.picked && !m.otherLayer);
      const point = marker ? { clientX: r.left + marker.x, clientY: r.top + marker.y } : state.mapPointer || { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
      openTargetMenu(point); return;
    }
    if ((state.modulePickup || state.dockPicking) && ["ArrowLeft", "ArrowRight", "Tab"].includes(e.key)) {
      const targets = state.view.own.filter(s => s.alive && s.editable && !state.selected.has(s.id) && (s.layer ?? 0) === state.layer);
      if (targets.length) {
        const i = targets.findIndex(s => s.id === state.dockTarget), direction = e.key === "ArrowLeft" || e.shiftKey ? -1 : 1;
        state.dockTarget = targets[(i + direction + targets.length) % targets.length].id;
        render();
      }
      e.preventDefault(); return;
    }
    if (e.key === "Enter" && state.dockPicking && !state.dockTarget) {
      e.preventDefault(); showError({ message: "Select a friendly map grouping, or cycle targets using the arrow keys." }); return;
    }
    if (e.key === "Enter" && (state.modulePickup || state.dockPicking)) { e.preventDefault(); queueTopology(state.dockTarget); return; }
    if (e.key === "Escape" && (state.modulePickup || state.dockPicking)) {
      state.modulePickup = state.dockPicking = false; state.dockTarget = null; e.preventDefault(); render(); return;
    }
    if (e.ctrlKey || e.metaKey) return;
    const key = e.key.toLowerCase(), leg = state.plot?.legs[state.plot.index];
    if (["0", "1", "2"].includes(key)) setLayer(Number(key));
    else if (e.altKey && leg?.mode === "burn" && e.key.startsWith("Arrow")) {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") leg.heading += radians(e.key === "ArrowLeft" ? 5 : -5);
      else leg.power = Math.max(0, Math.min(1, leg.power + (e.key === "ArrowUp" ? 0.05 : -0.05)));
      queuePlot();
    }
    else if (key === display.keys.dock && state.view?.phase === "planning") redockCallout(true);
    else if (key === display.keys.regroup && state.view?.phase === "planning") openRegroup();
    else if (key === display.keys.fit) fitSelection();
    else if (key === display.keys.threats && !e.altKey && !state.targeting && !state.modulePickup && !state.dockPicking) cycleThreats();
    else if (key === display.keys.burn && burnPlanning()) {
      const r = canvas.getBoundingClientRect(), p = state.mapPointer;
      const near = p && (hit(p) ? burnPathHit(p.clientX - r.left, p.clientY - r.top) :
        burnPathHit(p.clientX - r.left, p.clientY - r.top, true));
      if (near) placeRouteBurn(near); else addBurn();
    }
    else if (key === display.keys.box) $("boxSelect").click();
    else if (key === display.keys.formation && state.view?.phase === "planning") $("formationApproach").click();
    else if (["emergency", "terminal", "evasive"].some(name => display.keys[name] === key) && state.view?.phase === "planning") {
      const b = $("powerToolbar").querySelector(`[data-power="${Object.keys(display.keys).find(name => display.keys[name] === key)}"]`);
      if (b?.getAttribute("aria-disabled") === "true") showError({ message: b.dataset.tip });
      else b?.click();
    }
    else if (Object.keys(defaultDisplay.overlays).some(name => display.keys[name] === key)) {
      const name = Object.keys(defaultDisplay.overlays).find(name => display.keys[name] === key);
      if (name === "allLayers") toggleFadedLayers();
      else if (name === "moduleArcs") setModuleArcs(!display.overlays.moduleArcs);
      else { display.overlays[name] = !display.overlays[name]; saveDisplay(); renderDisplay(); draw(); }
    }
    else if (key === "v" && e.shiftKey && state.view?.phase === "deployment") openArrivalPrecision();
    else if (e.key === "Home") $("fit").click();
    else if (e.key === "+" || e.key === "=") zoom(1.5);
    else if (e.key === "-") zoom(1 / 1.5);
    else if (e.key === "Escape") { cancelTarget(); cancelDrag(); missionContext(); }
    else if (e.key.startsWith("Arrow")) { state.follow = null; const d = state.camera.radius * .15; panView(e.key === "ArrowLeft" ? d : e.key === "ArrowRight" ? -d : 0, e.key === "ArrowUp" ? d : e.key === "ArrowDown" ? -d : 0); draw(); }
    else return;
    e.preventDefault();
  };
  document.addEventListener("keydown", e => {
    const binding = display.keys.clearBurn;
    if (e.key.toLowerCase() !== binding && !(binding === "delete" && e.key === "Backspace")) return;
    if (e.defaultPrevented || e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey ||
        !planningDraft(state.view) || state.mapEpoch !== null || selectionAvailability().length ||
        state.targeting || state.modulePickup || state.dockPicking || state.strike?.open || drag || arcDrag ||
        document.querySelector("dialog[open]") ||
        e.target.closest("input,textarea,select,[contenteditable],[role=menu],[role=listbox]")) return;
    if (state.plot) {
      const { shipId, legs, index } = state.plot;
      if (!state.selected.has(shipId) || $("deleteLeg").disabled ||
          legs[index]?.mode !== "burn" && e.target !== canvas && !e.target.closest("#trajectoryEditor")) return;
      $("deleteLeg").click();
      if (!e.target.isConnected) canvas.focus({ preventScroll: true });
    } else if (!clearSelectedBurn()) return;
    e.preventDefault();
  });
  $("zoomIn").onclick = () => zoom(1.5); $("zoomOut").onclick = () => zoom(1 / 1.5);
  // While explicitly choosing a body target, the object list is the keyboard equivalent of clicking it.
  // Arrow/type-ahead browsing on a closed list only focuses the candidate; Enter or a pointer choice sets it.
  let objectBrowsing = false;
  const pickableBody = id => state.targeting && !state.view.submitted && targetsBody()?.({ kind: "body", id }) && state.view.bodies.some(b => b.id === id);
  $("mapObject").addEventListener("keydown", e => {
    if (!["Enter", "Escape", "Tab"].includes(e.key)) { objectBrowsing = true; setTimeout(() => { objectBrowsing = false; }); }
    else if (e.key === "Enter" && pickableBody($("mapObject").value)) { e.preventDefault(); targetBody($("mapObject").value); }
  });
  $("mapObject").onchange = () => {
    const id = $("mapObject").value; if (!id) return;
    // Explicit body picking never falls through to generic focus/selection, which would reset the edited leg.
    if (state.targeting && targetsBody()) { if (!objectBrowsing && pickableBody(id)) targetBody(id); return; }
    if (state.view.phase === "deployment") choose(id); else focusObject(id);
  };
  const vectorFields = ["arrival", "course", "speed", "formationOffset"];
  const precisionNumber = value => String(Math.round(value * 100) / 100);
  const showOffset = value => { $("offsetReadout").textContent = Number.isFinite(value) ?
    value.toLocaleString(undefined, { maximumFractionDigits: 2 }) : ""; };
  function showArrivalFieldError(id, error = "") {
    $(id).setAttribute("aria-invalid", String(!!error));
    if ($(`${id}Error`).textContent !== error) $(`${id}Error`).textContent = error;
  }
  function setOrbitalPhase(group, angle) {
    group.entryBearing = Math.abs(angle) > Math.PI ? Math.atan2(Math.sin(angle), Math.cos(angle)) : angle;
    if (group === state.arrivalGroups[0]) state.plan.bearing = group.entryBearing;
  }
  function orbitalFeedback() {
    const { shipId, invalidPlacement, invalidPhase } = arrivalPrecision;
    const issue = deploymentCheck?.error?.issues?.find(row => row.shipId === shipId &&
      (row.path?.includes(".placement") || row.code === "ARRIVAL_OVERLAP"));
    showArrivalFieldError("orbitalPhase", invalidPhase ? "Enter a finite phase." : "");
    const inputError = invalidPlacement ? "Enter a finite bearing and radius." : "";
    $("hullPlacementError").textContent = inputError || issue?.message || "";
    for (const [id, field] of [["placementAngle", "bearing"], ["placementRadius", "radiusKm"]])
      $(id).setAttribute("aria-invalid", String(!!inputError || !!issue && (!issue.field || issue.field === field)));
  }
  function loadOrbitalEditor() {
    const { shipId } = arrivalPrecision, ship = state.plan.ships.find(s => s.id === shipId);
    const placement = ship?.placement;
    $("orbitalPhase").value = precisionNumber(degrees(activeArrival().entryBearing));
    $("placementHullName").textContent = ship?.name ?? "Hull placement";
    $("hullPlacementMode").setAttribute("aria-label", `Placement for ${ship?.name ?? "selected hull"}`);
    $("hullPlacementMode").value = placement?.mode || "";
    $("hullPlacementCoordinates").hidden = !placement;
    $("placementAngle").value = placement ? precisionNumber(degrees(placement.bearing)) : "";
    $("placementRadius").value = placement ? precisionNumber(placement.radiusKm) : "";
    Object.assign(arrivalPrecision, { invalid: false, invalidPlacement: false, invalidPhase: false });
    orbitalFeedback();
  }
  function editOrbitalPlacement(id) {
    if (!arrivalPrecision?.orbital || state.busy || state.view.submitted) return;
    const group = activeArrival(), a = state.view.arrival, ship = state.plan.ships.find(s => s.id === arrivalPrecision.shipId);
    if (id === "orbitalPhase") {
      const value = radians($(id).valueAsNumber);
      arrivalPrecision.invalidPhase = !Number.isFinite(value) || Math.abs(value) > 1e9;
      if (!arrivalPrecision.invalidPhase && value !== group.entryBearing) {
        saveFleetUndo("Rotated the group orbit.");
        setOrbitalPhase(group, value);
      }
    } else if (id === "hullPlacementMode") {
      const mode = $(id).value;
      saveFleetUndo("Changed the hull placement mode.");
      if (!mode) delete ship.placement;
      else if (ship.placement) ship.placement.mode = mode;
      else {
        const point = allDisplayShips().find(s => s.id === ship.id);
        const x = point.x - a.origin.x, y = point.y - a.origin.y;
        ship.placement = { bearing: Math.atan2(y, x), radiusKm: Math.hypot(x, y), mode };
      }
      $("hullPlacementCoordinates").hidden = !ship.placement;
      $("placementAngle").value = ship.placement ? precisionNumber(degrees(ship.placement.bearing)) : "";
      $("placementRadius").value = ship.placement ? precisionNumber(ship.placement.radiusKm) : "";
      arrivalPrecision.invalidPlacement = false;
    } else if (ship.placement) {
      const angle = radians($("placementAngle").valueAsNumber), radius = $("placementRadius").valueAsNumber;
      const repair = arrivalPrecision.invalidPlacement;
      arrivalPrecision.invalidPlacement = !Number.isFinite(radius) || !Number.isFinite(angle) || Math.abs(angle) > 1e9;
      if (!arrivalPrecision.invalidPlacement) {
        const bearing = repair || id === "placementAngle" ? Math.atan2(Math.sin(angle), Math.cos(angle)) : ship.placement.bearing;
        const radiusKm = repair || id === "placementRadius" ? radius : ship.placement.radiusKm;
        if (bearing !== ship.placement.bearing || radiusKm !== ship.placement.radiusKm) {
          saveFleetUndo("Placed a hull.");
          Object.assign(ship.placement, { bearing, radiusKm });
        }
      }
    }
    arrivalPrecision.invalid = arrivalPrecision.invalidPhase || arrivalPrecision.invalidPlacement;
    clearError(); budget(); orbitalFeedback(); draw();
  }
  function editArrivalPrecision(id) {
    if (!arrivalPrecision || state.view.submitted || state.busy || $(id).readOnly) return;
    const group = activeArrival(), a = state.view.arrival, ship = state.plan.ships.find(s => s.id === arrivalPrecision.shipId);
    if (!group || group.id !== arrivalPrecision.groupId) return closeArrivalPrecision(false);
    const draft = arrivalPrecision.values, v = $(id).valueAsNumber, attackEntry = fixedAttackEntry(a);
    draft[id] = id === "arrival" || id === "course" ? radians(v) : v;
    if (id === "formationOffset") showOffset(v);
    const delta = Math.atan2(Math.sin(draft.arrival - a.bearing), Math.cos(draft.arrival - a.bearing));
    const errors = {
      arrival: !Number.isFinite(draft.arrival) || Math.abs(draft.arrival) > 1e9 || Math.abs(delta) > (a.halfWidth ?? Math.PI / 4) + 1e-9 ?
        `Enter a bearing in the public ±${precisionNumber(degrees(a.halfWidth ?? Math.PI / 4))}° arc.` : "",
      course: !Number.isFinite(draft.course) || Math.abs(draft.course) > 1e9 ? "Enter a finite course." :
        draft.speed > 0 && Math.cos(draft.course - draft.arrival) > 1e-12 ? "Turn inward or tangential, or set speed to 0." : "",
      speed: !Number.isFinite(draft.speed) || draft.speed < 0 || draft.speed > a.maxSpeed ? `Enter 0–${a.maxSpeed} km/s.` : "",
      formationOffset: ship && (!Number.isFinite(draft.formationOffset) || Math.abs(draft.formationOffset) > 100000 ||
        state.plan.ships.some(s => s !== ship && Math.abs(s.offset - draft.formationOffset) < 5)) ?
        "Enter ±100,000 km, at least 5 km from other offsets." : "",
    };
    if (attackEntry) for (const field of ["course", "speed", "formationOffset"]) errors[field] = "";
    for (const [field, error] of Object.entries(errors)) showArrivalFieldError(field, error);
    arrivalPrecision.invalid = Object.values(errors).some(Boolean);
    if (!arrivalPrecision.invalid && attackEntry && group.entryBearing !== draft.arrival) {
      saveFleetUndo("Moved an approach entry.");
      setAttackBearing(group, draft.arrival);
      draft.course = group.heading;
      arrivalPrecision.displayed.course = $("course").value = precisionNumber(degrees(draft.course));
      clearError();
    } else if (!arrivalPrecision.invalid && !attackEntry && (group.entryBearing !== draft.arrival || group.heading !== draft.course || group.speed !== draft.speed ||
      ship && ship.offset !== draft.formationOffset)) {
      saveFleetUndo("Edited the arrival vector.");
      Object.assign(group, { entryBearing: draft.arrival, heading: draft.course, speed: draft.speed });
      Object.assign(state.plan, { bearing: draft.arrival, heading: draft.course, speed: draft.speed });
      if (ship) ship.offset = draft.formationOffset;
      clearError();
    }
    updateCommitAvailability();
    draw();
  }
  for (const id of vectorFields) {
    $(id).oninput = () => editArrivalPrecision(id);
    $(id).onchange = () => {
      if (arrivalPrecision && $(id).value === arrivalPrecision.displayed[id]) return;
      editArrivalPrecision(id);
      if (arrivalPrecision && Number.isFinite($(id).valueAsNumber))
        arrivalPrecision.displayed[id] = $(id).value = precisionNumber($(id).valueAsNumber);
    };
  }
  function openArrivalPrecision() {
    if (state.view?.phase !== "deployment") return;
    const placement = state.view.arrival.placement, orbital = placement?.phase;
    const focus = orbital ? "orbitalPhase" : "arrival";
    if (arrivalPrecision) { $(focus).focus({ preventScroll: true }); return; }
    if ($("vectorReadout").hidden) return;
    const group = activeArrival();
    if (!group) return;
    const ship = state.plan.ships.find(s => s.id === state.fleetSelection) || state.plan.ships[0];
    arrivalPrecision = { groupId: group.id, shipId: ship?.id, orbital, displayed: {}, values: { arrival: group.entryBearing, course: group.heading, speed: group.speed, formationOffset: ship?.offset ?? 0 } };
    $("arrivalVectorFields").hidden = !!orbital;
    $("defenderPlacementFields").hidden = !orbital;
    $("vectorTitle").textContent = orbital ? "Orbital placement" : fixedAttackEntry(state.view.arrival) ? "Approach bearing" : "Arrival vector";
    if (orbital) {
      for (const id of ["orbitalPhase", "hullPlacementMode", "placementAngle", "placementRadius"])
        UI.controlAvailability($(id), state.view.submitted ? ["Fleet sealed."] : []);
      $("placementRadius").max = placement.radiusKm;
      loadOrbitalEditor();
    } else {
      for (const id of vectorFields) {
        UI.controlAvailability($(id), [state.view.submitted && "Fleet sealed.",
          placement?.fixed && !(id === "arrival" && placement.role === "attacker") && "This placement is fixed by the scenario."].filter(Boolean));
        const value = arrivalPrecision.values[id];
        arrivalPrecision.displayed[id] = $(id).value = precisionNumber(id === "arrival" || id === "course" ? degrees(value) : value);
        showArrivalFieldError(id);
      }
      showOffset(arrivalPrecision.values.formationOffset);
      $("formationOffsetHelp").dataset.tip = `${ship?.name || "Hull"} · Offset in normal-space km`;
    }
    const editor = $("vectorDialog"), a = $("vectorReadout").getBoundingClientRect();
    editor.hidden = false; $("vectorReadout").setAttribute("aria-expanded", "true");
    const coordinates = $("hullPlacementCoordinates"), hiddenCoordinates = coordinates.hidden;
    if (orbital) coordinates.hidden = false;
    const editorHeight = editor.offsetHeight;
    coordinates.hidden = hiddenCoordinates;
    const rects = [...document.querySelectorAll(".planner,.layer-stack,.expanded .cluster-modules,.assembly-field,#deploymentCommit,#error")]
      .filter(el => el.checkVisibility()).map(el => el.getBoundingClientRect());
    const map = canvas.getBoundingClientRect(), marks = state.markers.filter(m => ["arrival-entry", "course", "hull-placement"].includes(m.kind)).map(m =>
      new DOMRect(map.left + m.x - 16, map.top + m.y - 16, 32, 32));
    const handle = state.markers.find(m => m.kind === "course" && m.groupId === group.id);
    const x = handle ? map.left + handle.x : a.x + a.width / 2, y = handle ? map.top + handle.y : a.y + a.height / 2;
    const p = UI.placeOverlay({ width: editor.offsetWidth, height: editorHeight + 34, x, y,
      anchorRects: [handle ? new DOMRect(x - 16, y - 16, 32, 32) : a], protectedRects: [a, ...marks], obstacles: rects, nearAnchor: true });
    editor.style.left = `${p.left}px`; editor.style.top = `${p.top}px`;
    $(focus).focus({ preventScroll: true });
    if (orbital) draw();
  }
  function closeArrivalPrecision(focus = true) {
    if (!arrivalPrecision) return;
    arrivalPrecision = null; $("vectorDialog").hidden = true; $("vectorReadout").setAttribute("aria-expanded", "false");
    if (state.view?.phase === "deployment") { updateCommitAvailability(); if (state.view.arrival.placement?.phase) draw(); }
    if (focus && !$("vectorReadout").hidden) $("vectorReadout").focus({ preventScroll: true });
  }
  $("clearSelection").onclick = () => { cancelTarget(); state.selected.clear(); state.plot = null; state.follow = null; render(); };
  $("commitPhase").onclick = e => {
    const button = e.target.closest("[data-interrupt-ship]");
    if (button) focusObject(button.dataset.interruptShip);
  };
  $("extractionAlert").onclick = e => {
    const button = e.target.closest("[data-capture-ship]");
    if (button) focusObject(button.dataset.captureShip);
  };
  $("boxSelect").onclick = () => { state.boxMode = !state.boxMode; render(); canvas.focus(); };
  const overlayLabels = { paths: "Trajectories", orbits: "Orbits", evidence: "Bearing and uncertainty", spectra: "Contact spectra", allLayers: "Faded layers", moduleArcs: "Selected module arcs" };
  function openRegroup() {
    state.plot = null; state.targeting = false; render();
    $("regroupClusters").querySelector("[data-module]:not(:disabled)")?.focus({ preventScroll: true });
  }
  const keyLabels = { fit: "Fit selection", burn: "Add/select burn", clearBurn: "Clear burn / remove selected leg", box: "Box selection", paths: "Toggle trajectories", orbits: "Toggle orbits", evidence: "Toggle evidence", spectra: "Toggle contact spectra", allLayers: "Toggle faded layers", regroup: "Regroup modules", viewGateway: "View gateway's other side", dock: "Cycle selected callout docking", threats: "Cycle delivered threats", emergency: "Toggle emergency power", terminal: "Terminal manoeuvre (emergency)", evasive: "Evasive manoeuvre (emergency)", formation: "Formation approach", moduleArcs: "Toggle selected module arcs" };
  const clearBurnKey = () => display.keys.clearBurn === "delete" ? "Delete" : display.keys.clearBurn.toUpperCase();
  const validDisplayKey = (key, binding) => (key === "clearBurn" && binding === "delete") || /^[a-z]$/.test(binding) && binding !== "v";
  function saveDisplay() { localStorage.setItem("cbeams-system-display", JSON.stringify(display)); }
  function renderDisplay() {
    $("overlayOptions").innerHTML = Object.keys(overlayLabels).map(key =>
      `<label data-tip="${key === "allLayers" ? "Restore remembered layer choices." : key === "paths" ? "The selected plot remains visible while editing." : key === "spectra" ? "Delivered band glyphs beside contact labels (rules v18). Dashed glyph: weak." : overlayLabels[key]}">${overlayLabels[key]}<input type="checkbox" data-overlay="${key}" ${display.overlays[key] ? "checked" : ""}></label>`).join("") +
      [2, 1, 0].map(n => `<label>Show L${n} faded<input type="checkbox" data-display-layer="${n}" ${display.fadedLayers[n] ? "checked" : ""}></label>`).join("");
    $("shortcutOptions").innerHTML = Object.keys(keyLabels).map(key =>
      `<label>${keyLabels[key]}<input data-key="${key}" aria-label="${keyLabels[key]} shortcut" value="${key === "clearBurn" ? clearBurnKey() : display.keys[key].toUpperCase()}" maxlength="${key === "clearBurn" ? 6 : 1}"></label>`).join("");
    UI.instrumentButton($("fitSelection"), "focus", `Fit selection (${display.keys.fit.toUpperCase()})`);
    UI.instrumentButton($("addBurn"), "burn", `Add burn (${display.keys.burn.toUpperCase()})`);
    UI.instrumentButton($("deleteLeg"), "trash", `Remove selected leg (${clearBurnKey()})`);
    $("deleteLeg").setAttribute("aria-keyshortcuts", display.keys.clearBurn === "delete" ? "Delete Backspace" : clearBurnKey());
    if (state.plot) renderPlot();
    UI.instrumentButton($("boxSelect"), "box", `Box selection (${display.keys.box.toUpperCase()}); Shift-drag adds, Ctrl+Shift-drag subtracts`);
    UI.instrumentButton($("formationApproach"), "formation", `Coordinated formation approach (${display.keys.formation.toUpperCase()})`);
    UI.instrumentButton($("allLayers"), "layers", `Faded layers (${display.keys.allLayers.toUpperCase()}) · restore remembered choices`);
    UI.instrumentButton($("redockSelection"), "focus", `Re-dock callout; keyboard focus centres an off-screen hull without zoom. Map ${display.keys.dock.toUpperCase()} cycles positions`);
  }
  $("overlayOptions").onchange = e => {
    if (e.target.dataset.displayLayer !== undefined) {
      display.fadedLayers[e.target.dataset.displayLayer] = e.target.checked;
      display.overlays.allLayers = Object.values(display.fadedLayers).some(Boolean); saveDisplay(); draw();
    } else if (e.target.dataset.overlay === "allLayers") toggleFadedLayers();
    else if (e.target.dataset.overlay) { display.overlays[e.target.dataset.overlay] = e.target.checked; saveDisplay(); draw(); }
  };
  $("shortcutOptions").onchange = e => {
    const key = e.target.dataset.key, binding = e.target.value.toLowerCase(); if (!key) return;
    const reserved = ["[", "]", ",", ".", "{", "}", "<", ">", "home", "end"].includes(binding);
    const conflict = !validDisplayKey(key, binding) || Object.entries(display.keys).some(([other, value]) => other !== key && value === binding);
    e.target.setCustomValidity(reserved ? "Conflict: this key is reserved for map time or navigation." :
      conflict ? `Choose a unique letter${key === "clearBurn" ? " or type Delete" : ""}. V is reserved for Adjutant dictation.` : "");
    if (reserved || conflict) { e.target.reportValidity(); return; }
    display.keys[key] = binding; saveDisplay(); renderDisplay();
  };
  $("shortcutOptions").oninput = e => e.target.setCustomValidity("");
  $("resetShortcuts").onclick = () => { display = structuredClone(defaultDisplay); saveDisplay(); renderDisplay(); draw(); };
  $("systemSettings").ontoggle = () => { draw(); };
  for (const [id, type, text] of [["fit", "fit", "Whole system (Home)"], ["fitSelection", "focus", "Fit selection (F)"], ["focusShip", "follow", "Follow selection; preserve zoom"],
    ["focusRelic", "capture", "Focus relic fix"], ["zoomIn", "plus", "Zoom in"], ["zoomOut", "minus", "Zoom out"], ["undoFleet", "undo", "Undo assembly"], ["redoFleet", "redo", "Redo assembly"],
    ["loadAssemblyDoctrine", "assembly", "Load editable doctrine; replace draft fleet, not deploy"],
    ["doctrineHelp", "help", "Doctrine hardware and tactics"],
    ["clearSelection", "close", "Clear selection"], ["stage", "burn", "Refresh draft preview"], ["clearOrders", "revert", "Revert all drafts"],
    ["undoTarget", "undo", "Undo last target edit"],
    ["addCoast", "coast", "Append coast interval"],
    ["fitFlight", "fit", "Fit selected manoeuvre; Shift-click fits the full forecast"], ["closePlot", "close", "Close plot editor; keep draft"]]) UI.instrumentButton($(id), type, text);
  try {
    let saved = JSON.parse(localStorage.getItem("cbeams-system-display"));
    if (saved) {
      if (saved.keys && saved.keys.allLayers === undefined) {
        const used = new Set(Object.values(saved.keys));
        saved.keys.allLayers = [..."lkjhgdsapqweruyxzcmntobif"].find(key => !used.has(key));
      }
      if (saved.keys && saved.keys.dock === undefined) {
        const used = new Set([...Object.values(saved.keys), "v", defaultDisplay.keys.viewGateway]);
        saved.keys.dock = [..."dhjkmpqrsuwxyzace"].find(key => !used.has(key));
      }
      if (saved.keys && (saved.keys.viewGateway === undefined || saved.keys.viewGateway === "v")) {
        const used = new Set([...Object.values(saved.keys), "v"]);
        saved.keys.viewGateway = [..."hjkpqrsuwxyzace"].find(key => !used.has(key));
      }
      if (saved.keys && saved.keys.threats === undefined) {
        const used = new Set([...Object.values(saved.keys), "v"]);
        saved.keys.threats = [..."jkmpqrsuwxyzace"].find(key => !used.has(key));
      }
      for (const name of ["emergency", "terminal", "evasive", "formation", "spectra", "moduleArcs"]) if (saved.keys && saved.keys[name] === undefined) {
        const used = new Set([...Object.values(saved.keys), "v"]);
        saved.keys[name] = [defaultDisplay.keys[name], ..."ekxmpqrsuwyzacfnjbdhgliot"].find(key => !used.has(key));
      }
      saved = { overlays: { ...defaultDisplay.overlays, ...saved.overlays }, keys: { ...defaultDisplay.keys, ...saved.keys },
        fadedLayers: { ...(saved.overlays?.allLayers ? { 0: true, 1: true, 2: true } : defaultDisplay.fadedLayers), ...saved.fadedLayers } };
      if (!Object.keys(defaultDisplay.overlays).every(k => typeof saved.overlays?.[k] === "boolean") ||
        !Object.keys(defaultDisplay.keys).every(k => validDisplayKey(k, saved.keys[k])) ||
        new Set(Object.keys(defaultDisplay.keys).map(k => saved.keys[k])).size !== Object.keys(defaultDisplay.keys).length ||
        ![0, 1, 2].every(n => typeof saved.fadedLayers[n] === "boolean"))
        throw new SyntaxError("Invalid saved overlay or shortcut settings.");
      display = saved;
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    showError({ message: `${error.message} Default display settings restored; reset them in Display & shortcuts to replace the invalid saved settings.` });
  }
  renderDisplay();
  new ResizeObserver(() => {
    document.body.style.setProperty("--commit-height", `${$("commitStrip").offsetHeight + 20}px`);
  }).observe($("commitStrip"));
  const plannerBody = $("planning").querySelector(".planner-body") || $("planning");
  const commandDeck = document.createElement("div");
  for (const id of ["regroupClusters", "regroupLinks", "regroupDraft"]) plannerBody.insertBefore($(id), $("draftDetails"));
  commandDeck.className = "command-deck"; commandDeck.setAttribute("aria-label", "Selected ship task panels");
  const flightTab = document.createElement("button");
  flightTab.id = "flightTab"; flightTab.type = "button"; flightTab.className = "command-deck-flight";
  flightTab.setAttribute("aria-pressed", "true");
  flightTab.innerHTML = UI.icon("burn") + "<span>Flight</span>";
  commandDeck.append(flightTab);
  // Anchor quick flight verbs and the tab bar above tab bodies so switching tabs never shifts controls.
  plannerBody.insertBefore($("missionToolbar"), $("selectionOrders"));
  plannerBody.insertBefore(commandDeck, $("selectionOrders"));
  function syncDeckFocus() {
    const openDetail = [...commandDeck.children].find(el => el.tagName === "DETAILS" && el.open);
    const active = !!openDetail && !state.plot;
    $("planning").classList.toggle("deck-open", active);
    flightTab.setAttribute("aria-pressed", String(!active));
    const bar = $("flightSummaryBar");
    if (bar) bar.hidden = true;
  }
  flightTab.onclick = () => {
    for (const el of commandDeck.children) if (el.tagName === "DETAILS") el.open = false;
    syncDeckFocus(); renderRegroup(); draw();
  };
  if ($("flightSummaryBar")) $("flightSummaryBar").onclick = flightTab.onclick;
  for (const [id, icon] of [["moduleTopology", "assembly"], ["laserEngagement", "laser"], ["systemSettings", "sensor"], ["damagePolicy", "shield"], ["advancedTasking", "precision"]]) {
    const detail = $(id), summary = detail.querySelector("summary"), panel = document.createElement("div");
    panel.className = "command-panel";
    while (summary.nextSibling) panel.append(summary.nextSibling);
    summary.innerHTML = UI.icon(icon) + `<span>${summary.textContent}</span>`;
    summary.addEventListener("click", e => {
      if (summary.getAttribute("aria-disabled") === "true") { e.preventDefault(); e.stopPropagation(); }
    });
    detail.append(panel); commandDeck.append(detail);
    detail.addEventListener("toggle", () => {
      if (detail.open) {
        for (const sibling of commandDeck.children) if (sibling !== detail && sibling.tagName === "DETAILS") sibling.open = false;
        plannerBody.scrollTop = 0;
      }
      syncDeckFocus(); renderRegroup(); draw();
    });
  }
  UI.installHelp();
  $("flightPrecisionDialog").addEventListener("close", () => { hideBurnCard(); renderPlot(); draw(); });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape") { hideBurnCard(); finishCalloutDrag(true); }
  });
  $("vectorReadout").onclick = openArrivalPrecision;
  for (const id of ["orbitalPhase", "placementAngle", "placementRadius"])
    $(id).addEventListener("input", () => editOrbitalPlacement(id));
  $("hullPlacementMode").addEventListener("change", () => {
    if (!arrivalPrecision?.orbital || state.busy || state.view.submitted) { if (arrivalPrecision?.orbital) loadOrbitalEditor(); return; }
    editOrbitalPlacement("hullPlacementMode");
  });
  UI.instrumentButton($("fitPlacement"), "fit", "Fit placement disc");
  $("fitPlacement").onclick = () => {
    const arrival = state.view?.arrival;
    if (!arrival?.placement?.phase || !arrivalPrecision?.orbital) return;
    state.follow = null; centerCamera(arrival.origin, arrival.placement.radiusKm * 1.07); draw();
  };
  UI.instrumentButton($("closeArrivalPrecision"), "close", "Close vector editor");
  $("closeArrivalPrecision").onclick = () => closeArrivalPrecision();
  $("vectorDialog").addEventListener("keydown", e => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeArrivalPrecision(); }
  });
  UI.guardAvailability($("vectorDialog"));
  UI.guardAvailability($("deploymentCommit"), el => {
    if (el.id !== "deploy") return;
    fleetEditor.announce(el.getAttribute("aria-description"));
    if (!state.busy && !state.view?.submitted) fleetEditor.countIssues()[0]?.editor();
  });
  UI.guardAvailability($("deployment"));
  UI.guardAvailability($("patternSortie"));
  UI.enhanceSelects(document);
  fetch(`${basePath}/api/system`, { signal: AbortSignal.timeout(10000) }).then(async response => {
    if (!response.ok) throw new Error("Capability request failed");
    const capability = await response.json(), value = capability.aiOpponent;
    aiCapability = value && typeof value.available === "boolean" ? value :
      { available: false, reason: "The server does not support AI launch; update the server." };
  }).catch(() => { aiCapability = { available: false, reason: "AI availability could not be checked; check the server and reload." }; })
    .finally(updateSetup);
  new ResizeObserver(() => { draw(); ensurePlotVisible(); }).observe(canvas);
  async function refreshBoundary() {
    const before = state.view;
    if (!before || state.busy || (!before.submitted && before.saved !== false) || before.phase === "complete") return;
    return work(async () => accept(await request()));
  }
  setInterval(refreshBoundary, 2500);
  setInterval(() => { if (state.view?.planningClock?.state === "running") renderPlanningClock(); }, 1000);
  setInterval(async () => {
    const view = state.view, player = state.player;
    if (!view?.aiOpponent || state.opponentRefreshing || state.busy || view.aiOpponent.state === "done") return;
    state.opponentRefreshing = true;
    try {
      const opponent = await request("opponent");
      if (state.view === view && state.player === player) { view.aiOpponent = opponent; renderOpponentStatus(); }
    } catch {
      if (state.view === view && state.player === player) {
        view.aiOpponent = { ...view.aiOpponent, state: "unconfirmed", detail: "Health check failed; check the server. No orders were retried." };
        renderOpponentStatus();
      }
    } finally { state.opponentRefreshing = false; }
  }, 3000);
  function adjutantCaptainLines(view, previous) {
    const priorities = [
      [/^relic-extracted$/, "Relic extracted."],
      [/^(?:surface-impact|combat-kill|combat-destroyed|ship-destroyed)$/, "Hull lost."],
      [/^(?:relic-captured|relic-acquired)$/, "Relic secured aboard."],
      [/^(?:combat-hit|combat-damage|combat-module-destroyed|damage-response|own-material-damage|drive-burnout)$/, "Damage report. Check hull status."],
      [/^(?:capture-coupling|relic-coupling)$/, "Coupling in progress."],
      [/^(?:capture-working|relic-excavation)$/, "Excavation underway."],
      [/^(?:captain-activity|captain-response|captain-attention|captain-decision)$/, "Captain action recorded. Review standing orders."],
      [/^(?:contact-acquired|reachable-contact)$/, "New contact delivered."],
    ];
    const rows = new Map(), own = new Map([...previous.own, ...view.own].map(ship => [ship.id, ship]));
    const add = (shipId, kind, at, ignoreEpoch = false) => {
      const ship = own.get(shipId), priority = priorities.findIndex(([pattern]) => pattern.test(kind));
      if (!ship || priority < 0 || !ignoreEpoch && !(at > previous.time && at <= view.time)) return;
      const key = `${ship.id}:${priority}`;
      if (!rows.has(key)) rows.set(key, { shipId, shipName: ship.name, line: priorities[priority][1], priority });
    };
    for (const event of [...(view.events || []), ...(view.turnReport?.notices || []), ...(view.rollout?.causes || [])]) {
      if (event.side && event.side !== view.side) continue;
      add(event.shipId || event.targetId, event.type || event.reason, event.at ?? event.time,
        event.time === undefined && event.at === undefined);
    }
    for (const [id, row] of Object.entries(view.turnReport?.ships || {}))
      for (const [kind, count] of Object.entries(row.counts || {})) if (count) add(id, kind, row.lastAt, true);
    for (const ship of view.own) {
      const old = previous.own.find(row => row.id === ship.id);
      if (old?.alive && ship.alive === false) add(ship.id, "ship-destroyed", 0, true);
      else if (old && ship.hp < old.hp) add(ship.id, "combat-damage", 0, true);
      const operation = ship.extraction?.status;
      if (old && operation !== old.extraction?.status)
        add(ship.id, { coupling: "capture-coupling", working: "capture-working" }[operation], 0, true);
    }
    return [...rows.values()].sort((a, b) => a.priority - b.priority).slice(0, 2);
  }
  function adjutantSnapshot() {
    const view = state.view, deployment = view?.phase === "deployment";
    const draft = deployment ? { plan: UI.deploymentPlan(state.plan, view.arrival).plan ?? state.plan } :
      view?.phase === "planning" ? { command: command() } : {};
    const draftError = state.draftError || (deployment && $("deploymentIssues").textContent) || undefined;
    const stamp = JSON.stringify([view.matchId, view.side, view.phase, view.turn, view.boundaryRevision, draft,
      state.strikeStaged?.token, state.sortieStaged?.token]);
    if (adjutantDraftKey !== stamp) { adjutantDraftKey = stamp; adjutantDraftRevision++; }
    const oversized = new TextEncoder().encode(JSON.stringify(draft)).length > 24 * 1024;
    const openPanels = [["fleetBuilder", $("fleetBuilder")], ["flight", document.querySelector(".planner")],
      ["settings", $("displayDialog")], ["evidence", $("evidenceDialog")], ["adjutant", $("adjutantPanel")]]
      .filter(([, el]) => el?.getClientRects().length && getComputedStyle(el).visibility === "visible")
      .map(([name]) => name);
    return { stamp, oversized, boundaryRevision: view.boundaryRevision, draftRevision: adjutantDraftRevision,
      uiContext: { phase: view.phase, turn: view.turn, time: view.time, layer: state.layer, camera: { ...state.camera },
        tutorial: tutorial?.inputContext(),
        selectedShipIds: (deployment ? [...state.assemblySelection] : [...state.selected]).slice(0, 64),
        selectedContactId: view.contacts?.find(c => c.id === state.picked)?.id,
        selectedBodyId: view.bodies?.find(b => b.id === state.picked || b.id === state.routeTarget)?.id,
        openPanels, viewport: { width: canvas.clientWidth, height: canvas.clientHeight },
        draftRevision: adjutantDraftRevision, draftError: draftError ? String(draftError).slice(0, 240) : undefined,
        draft: oversized ? { truncated: true, ...(deployment ? { hulls: state.plan.ships.length } :
          { groups: state.groups.length, continued: state.continued.length, held: state.held.length, duration: draft.command.duration }) } : draft } };
  }
  function captureAdjutantScreen() {
    if (!canvas.width || !canvas.height) return null;
    try {
      const image = document.createElement("canvas"), scale = Math.min(1, 1024 / canvas.width, 576 / canvas.height);
      image.width = Math.max(1, Math.round(canvas.width * scale));
      image.height = Math.max(1, Math.round(canvas.height * scale));
      const context = image.getContext("2d", { alpha: false });
      context.fillStyle = "#02090f"; context.fillRect(0, 0, image.width, image.height);
      context.drawImage(canvas, 0, 0, image.width, image.height);
      const data = image.toDataURL("image/jpeg", .72).split(",")[1];
      return data ? { data, mimeType: "image/jpeg" } : null;
    } catch { return null; }
  }
  function adjutantMapTarget(id, layer = state.layer) {
    if (!id) return null;
    const point = allDisplayShips().find(s => s.id === id && s.alive) || state.view.bodies.find(b => b.id === id) ||
      state.view.gateways.find(g => g.id === id && g.layer === layer) ||
      state.view.gateways.find(g => g.id === id) || state.view.contacts.find(c => c.id === id);
    return point?.kind === "bearing" ? { ...bearingOrigin(point), id } : point;
  }
  function adjutantCamera(a) {
    const layer = n => Number.isInteger(n) && n >= 0 && n < state.view.rules.layerScales.length;
    const target = adjutantMapTarget(a.targetId, a.layer);
    if ((a.layer !== undefined && !layer(a.layer)) || a.targetId && !target) return null;
    switch (a.action) {
      case "focus": {
        if (!target || !Number.isFinite(target.x) || !Number.isFinite(target.y)) return null;
        const n = target.layer ?? 0;
        setLayer(n); state.follow = null; centerCamera(target, Math.max(1000, (target.radius || target.positionSigma || 250) * 4)); draw();
        return `Focused ${target.name || (target.toLayer !== undefined ? gatewayName(target) : target.id)} · L${n}`;
      }
      case "layer":
        if (!layer(a.layer)) return null;
        setLayer(a.layer); return `Viewed L${a.layer}`;
      case "panZoom":
        if (![a.x, a.y, a.radius].every(Number.isFinite) || !(a.radius > 0)) return null;
        if (layer(a.layer)) setLayer(a.layer);
        state.follow = null; centerCamera(a, a.radius); draw(); return `Moved plot · L${state.layer}`;
      case "fitSystem": fitSystem(); return "Fit system";
      case "fitSelection": fitSelection(); return "Fit selection";
      case "fitDeployment":
        if (state.view.phase !== "deployment") return null;
        fitDeployment(); return "Fit deployment";
      case "follow": {
        const ship = allDisplayShips().find(s => s.alive && s.id === (a.targetId || [...state.selected][0] || state.fleetSelection));
        if (!ship) return null;
        setLayer(ship.layer ?? 0); state.follow = ship.id; draw(); return `Following ${ship.name}`;
      }
      default: return null;
    }
  }
  function stageAdjutantDeployment(action) {
    const view = state.view;
    const plan = action.plan ? structuredClone(action.plan) : Catalogue.instantiate(action.preset, state.plan,
      { side: view.side, costs: view.costs, budget: view.rules.budget, phase: view.phase, submitted: view.submitted });
    Commands.validate(plan, Commands.deployment);
    if (!UI.deploymentPlan(plan, view.arrival).plan) throw new Error("The proposed fleet has invalid arrival groups.");
    saveFleetUndo("Staged an Adjutant fleet.", true); fleetEditor.clearCountEdits();
    state.plan = plan; state.fleetSelection = null; state.assemblySelection.clear();
    state.arrivalDraft = state.arrivalReview = null; $("arrivalSolver").hidden = true;
    state.arrivalGroups = plan.arrivalGroups || [{ id: "G1", entryBearing: plan.bearing, heading: plan.heading, speed: plan.speed }];
    if (!plan.arrivalGroups) for (const ship of plan.ships) ship.arrivalGroup = "G1";
    Object.assign(plan, { bearing: state.arrivalGroups[0].entryBearing, heading: state.arrivalGroups[0].heading, speed: state.arrivalGroups[0].speed });
    syncArrivalGroups(); clearError(); buildFleet(); render(); validateSetup(); draw();
    return `Staged fleet · ${plan.ships.length} hulls`;
  }
  function stageAdjutantOrders(action) {
    const { groups = [], continueIds = [], holdIds = [], duration, replace } = action, view = state.view;
    const grouped = groups.flatMap(group => group.shipIds), ids = [...grouped, ...continueIds, ...holdIds], addressed = new Set(ids);
    if (addressed.size !== ids.length || ids.some(id => !view.own.some(s => s.id === id && s.alive)) ||
        duration !== undefined && ![...$("duration").options].some(o => Number(o.value) === duration))
      throw new Error("The proposed orders include unavailable hulls or an unavailable duration.");
    const existing = command();
    let next = { phase: "orders", turn: view.turn, command: replace ? {} : existing };
    for (const { shipIds, ...patch } of groups) next = Commands.compose(next, { shipIds, patch }, view);
    next = Commands.compose(next, { continue: continueIds, hold: holdIds, ...(duration === undefined ? {} : { rollout: { duration } }) }, view);
    const result = next.command;
    result.hold = (result.hold || []).filter(id => !grouped.includes(id));
    Commands.validate(result, Commands.command);
    state.groups = result.groups || []; state.continued = result.continue || []; state.held = result.hold;
    state.reconfigure = result.reconfigure || []; state.sortieRecalls = result.patternRecalls || [];
    if (result.duration !== undefined) $("duration").value = result.duration;
    state.invalidDrafts.clear(); state.draftError = null; state.plot = state.burnFit = null;
    state.previewVersion++; state.previewing = true; state.paths = []; state.previewResult = null;
    clearError(); render(); loadSelection();
    return ids.length ? `Staged orders · ${ids.length} hulls` : `Staged turn · ${$("duration").value} s`;
  }
  async function executeAdjutantActions(actions, snapshot, message) {
    if (!Array.isArray(actions)) return [];
    const chips = [];
    const view = state.view, fresh = snapshot.stamp === adjutantSnapshot().stamp;
    const mutating = actions.filter(a => a && /^(?:stage|commit)_/.test(a.type));
    const editable = fresh && !snapshot.oversized && !state.busy && !view.submitted && !view.resolving && state.mapEpoch === null;
    let preview = false;
    for (const a of actions.slice(0, 32)) {
      if (!a || typeof a !== "object") continue;
      try {
        let chip;
        if (a.type === "camera_action") chip = adjutantCamera(a);
        else if (a.type === "ping_ui") {
          if (a.kind === "control") chip = adjutant.ping(a.uiTarget, a.label);
          else if (a.kind === "map") {
            const point = a.targetId ? adjutantMapTarget(a.targetId, a.layer) : a;
            const layer = point?.layer ?? a.layer ?? state.layer;
            const label = String(a.label || point?.name || point?.id || `Plot · L${layer}`).slice(0, 120);
            if (Number.isFinite(point?.x) && Number.isFinite(point?.y) &&
                Number.isInteger(layer) && layer >= 0 && layer < view.rules.layerScales.length) {
              adjutantPings.push({ x: point.x, y: point.y, layer, label, tone: a.tone, start: performance.now() });
              if (layer !== state.layer) adjutant.ping("layers", label, `#layerStack [data-layer="${layer}"]`);
              draw(); chip = label;
            }
          }
          if (chip) { adjutant.playPingTone(); chip = `Pinged ${chip}`; }
        } else if (a.type === "stage_deployment" && editable && view.phase === "deployment") chip = stageAdjutantDeployment(a);
        else if (a.type === "stage_orders" && editable && view.phase === "planning") {
          chip = stageAdjutantOrders(a); preview = true;
        }
        else if (a.type === "commit_deploy" || a.type === "commit_orders") {
          const deployment = a.type === "commit_deploy", phase = deployment ? "deployment" : "planning";
          const intent = deployment ? /^(?:deploy(?: (?:it|the fleet|this fleet))?|seal deployment)$/ :
            /^(?:seal(?: (?:it|(?:the |these |my )?orders))?|end (?:the |this |my )?turn)$/;
          const text = message.toLowerCase().replace(/[.!]+$/u, "").trim()
            .replace(/^(?:(?:adjutant|looks good|approved)[,.!:]?\s+)*/u, "").replace(/^please\s+|\s+please$/gu, "");
          const button = $(deployment ? "deploy" : "roll");
          if (editable && mutating.length === 1 && view.phase === phase && intent.test(text) &&
              a.boundaryRevision !== undefined && a.boundaryRevision !== snapshot.boundaryRevision) {
            if (deployment) {
              const current = await request();
              if (state.view === view) accept(current);
            }
            chips.push("Boundary changed · review and request again");
            continue;
          }
          if (editable && mutating.length === 1 && view.phase === phase && intent.test(text) &&
              (a.turn === undefined || a.turn === view.turn) &&
              (a.boundaryRevision === undefined || a.boundaryRevision === snapshot.boundaryRevision) &&
              (a.draftRevision === undefined || a.draftRevision === snapshot.draftRevision) &&
              !button.hidden && !button.disabled && button.getAttribute("aria-disabled") !== "true") {
            button.click();
            chip = deployment ? "Deployment requested" : "Seal requested";
          }
        }
        if (chip) chips.push(chip);
        else if (/^(?:stage|commit)_/.test(a.type))
          chips.push(!fresh ? "Draft changed · request again" : snapshot.oversized ? "Draft too large · use the map controls" : "Action not applied · review draft");
        else if (a.type === "ping_ui" || a.type === "camera_action") chips.push("Target not available on the current plot");
      } catch (error) { chips.push(String(error.message).slice(0, 160)); }
    }
    if (preview) previewDraft();
    return chips;
  }
  const adjutant = window.CBEAMS_BUILD && window.CbeamsAdjutantUI?.attach({
    basePath,
    getCredentials: () => state.player && { matchId: state.player.matchId, side: state.player.side,
      token: state.player.token, serverUrl, basePath, publicHosted },
    snapshot: adjutantSnapshot, captureScreen: captureAdjutantScreen, executeActions: executeAdjutantActions,
    shipName: id => state.view?.own.find(s => s.id === id && s.alive)?.name,
  });
  function updateTutorial() {
    tutorial?.update(state.view, { plan: state.plan,
      draftForecast: !state.previewing && !state.draftError && !state.invalidDrafts.size && state.groups.length ?
        state.previewResult : null });
  }
  function showTutorialTarget(step) {
    const view = state.view;
    if (!step) { location.href = `${basePath}/replays.html?id=${encodeURIComponent(view.matchId)}`; return; }
    const actions = [];
    const focus = target => {
      actions.push({ type: "camera_action", action: "focus", targetId: target.id, layer: target.layer },
        { type: "ping_ui", kind: "map", targetId: target.id, layer: target.layer });
    };
    const hull = (predicate = () => true) => view.own.find(s => s.alive && predicate(s));
    const extractor = hull(s => s.modules.capture);
    const body = view.bodies.find(b => b.id === view.publicRelicSites?.[0]?.bodyId);
    if (step.id === "fit-deploy") {
      if (view.phase === "deployment") actions.push({ type: "camera_action", action: "fitDeployment" });
      else if (extractor) focus(extractor);
    } else if (step.id === "chart-transit") {
      const ship = (extractor?.layer > 0 ? extractor : hull(s => s.layer > 0));
      const route = ship && Commands.gatewayRoutes(view.gateways, ship, ship.layer, body)[0];
      const gate = view.gateways.find(g => g.id === route?.steps[0]?.nodeId && g.layer === ship?.layer);
      if (gate) focus(gate);
    } else if (step.id === "survey-extract") {
      if (extractor?.carryingRelic) focus(extractor);
      else if (body) focus(body);
    } else {
      const target = view.own.find(s => state.selected.has(s.id) && s.alive) ||
        hull(s => step.id === "fix-contact" ? s.systems?.sensor?.active : step.id === "delegate-engage" ? s.modules.laser : true);
      if (target) focus(target);
    }
    actions.push({ type: "ping_ui", kind: "control", uiTarget: step.pingTarget });
    if (adjutant) void executeAdjutantActions(actions, adjutantSnapshot(), "");
  }
  const tutorial = window.CbeamsTutorialUI?.attach({ canvas, launch: () => work(launchTutorial), show: showTutorialTarget,
    ask: text => adjutant?.ask(text), coach: (clip, announce) => adjutant?.coach(state.view.matchId, clip, announce) });
  window.__systemUI = { state, draw, transform, render, accept, commitPhase, changedOrders, confirmSeal, loadSelection };
  $("patternSortie").querySelector("summary").innerHTML = UI.icon("patterns");
  $("patternKit").querySelector("summary").innerHTML = UI.icon("patterns");
  $("closePatternKit").innerHTML = UI.icon("close");
  $("closeSortie").innerHTML = UI.icon("close");
  $("sortieGeometry").innerHTML = UI.icon("patterns");
  sortieLibrary.capability = sessionStorage.getItem("cbeams-pattern-test-library");
  UI.fontsReady(() => { if (state.view) draw(); });
  work(async () => {
    if (!window.CBEAMS_BUILD) throw new Error("Start game-server.cjs and open the server's Relic Run page.");
    if (landingLink) {
      try {
        await joinPlayerLink(landingLink);
        return;
      } catch (error) {
        $("scenarioDialog").showModal();
        setDialogError("setupError", error.message);
        return;
      }
    }
    if (testReference) { await openPatternTest(testReference); return; }
    if (testQuery.get("preset") === window.TutorialScenario.PRESET_ID) { await launchTutorial(); return; }
    const saved = sessionStorage.getItem(playerKey) || localStorage.getItem("cbeams-system-player");
    if (saved) {
      try {
        const player = JSON.parse(saved);
        if (player?.url === serverUrl && typeof player.matchId === "string" && typeof player.token === "string") {
          let hotseat;
          try {
            const opponent = JSON.parse(sessionStorage.getItem(opponentKey) || "null");
            if (validPlayer(opponent) && opponent.matchId === player.matchId && opponent.side === "b" && player.side === "a")
              hotseat = { ...opponent, url: serverUrl };
          } catch { showError({ message: "The other player's tab credential is unavailable. Use the credential file saved when this game started." }); }
          await loadPlayer(player, false, hotseat);
          return;
        }
      } catch {
        $("phaseReadout").textContent = "Previous game unavailable";
        renderRecent();
        setDialogError("loadGameError", "The previous game could not be loaded. Resume a recent game or load its credential file.");
        $("loadGameDialog").showModal();
        return;
      }
    }
  });
})();

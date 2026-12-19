"use strict";
(() => {
  const LOG_LIMIT = 100, LOG_SCOPES = 24;
  const LOG_PREFIX = "cbeams-adjutant-log:", LOG_INDEX = `${LOG_PREFIX}lru`;
  const validLogKey = key => typeof key === "string" && /^.+:[ab]$/.test(key);
  const strings = value => Array.isArray(value) ? value.filter(item => typeof item === "string") : [];

  function readTranscript(key) {
    try {
      const saved = JSON.parse(localStorage.getItem(LOG_PREFIX + key));
      if (!Array.isArray(saved)) return [];
      return saved.slice(-LOG_LIMIT).flatMap(row => {
        if (!row || !["admiral", "adjutant", "captain"].includes(row.role) || typeof row.text !== "string") return [];
        const entry = { role: row.role, text: row.text };
        for (const field of ["spokenText", "clipId", "shipId", "shipName"]) {
          if (typeof row[field] === "string") entry[field] = row[field];
        }
        if (row.status === "interrupted" || row.status === "failed") entry.status = row.status;
        for (const field of ["chips", "steers", "paragraphs"]) entry[field] = strings(row[field]);
        entry.tools = Array.isArray(row.tools) ? row.tools.flatMap(tool => {
          if (typeof tool?.label !== "string" || typeof tool.ok !== "boolean" ||
              !Number.isFinite(tool.durationMs) || tool.durationMs < 0 || typeof tool.summary !== "string") return [];
          const { label, ok, durationMs, summary } = tool;
          return [{ label, ok, durationMs, summary }];
        }) : [];
        return [entry];
      });
    } catch { return []; }
  }

  function readLogIndex() {
    try {
      const saved = JSON.parse(localStorage.getItem(LOG_INDEX));
      return new Map(Array.isArray(saved) ?
        saved.flatMap(row => validLogKey(row?.key) ? [[row.key, row.reset === true]] : []) : []);
    } catch { return new Map(); }
  }

  function markLogRecent(index, key, reset) {
    index.delete(key);
    index.set(key, reset);
  }

  function evictLogScope(index, current) {
    const oldest = index.keys().next().value;
    if (oldest === undefined || oldest === current) return false;
    localStorage.removeItem(LOG_PREFIX + oldest);
    index.delete(oldest);
    return true;
  }

  function saveLogIndex(index, omit) {
    // The index remembers a reset without retaining the transcript or its clip IDs.
    localStorage.setItem(LOG_INDEX, JSON.stringify([...index].flatMap(([key, reset]) =>
      key === omit ? [] : [reset ? { key, reset } : { key }])));
  }

  function touchLogIndex(index, key, reset) {
    markLogRecent(index, key, reset);
    try {
      while (index.size > LOG_SCOPES) evictLogScope(index, key);
      saveLogIndex(index);
    } catch {}
  }

  function writeTranscript({ key, reset }, entries) {
    try {
      const logKey = LOG_PREFIX + key, index = readLogIndex(), indexed = index.has(key);
      markLogRecent(index, key, reset);
      while (index.size > LOG_SCOPES) evictLogScope(index, key);
      if (!entries.length) localStorage.removeItem(logKey);
      let dropped = 0, written = false, encoded = JSON.stringify(entries);
      for (;;) {
        try {
          if (entries.length) {
            localStorage.setItem(logKey, encoded);
            written = true;
          }
          saveLogIndex(index);
          return;
        } catch (error) {
          if (error?.name !== "QuotaExceededError") break;
          if (evictLogScope(index, key)) {
            // Some evicted scopes only had an index entry. Reclaim that space too.
            try { saveLogIndex(index, entries.length && !indexed && !written ? key : undefined); } catch {}
            continue;
          }
          if (++dropped >= entries.length) break;
          encoded = JSON.stringify(entries.slice(dropped));
        }
      }
      // Do not leave a new transcript outside the LRU if its index could not be saved.
      if (entries.length && !indexed) {
        if (written) localStorage.removeItem(logKey);
        index.delete(key);
      }
      saveLogIndex(index);
    } catch {}
  }

  const glyphs = {
    wave: "<path d='M4 10v4m5-7v10m5-12v14m5-10v6'/>",
    command: "<path d='m4 10 8-6 8 6M4 16l8-6 8 6m-12 3 4-3 4 3'/>",
    live: "<path d='M4 13v-2a8 8 0 0 1 16 0v5a4 4 0 0 1-4 4h-3'/><rect x='4' y='11' width='4' height='6' rx='1'/><rect x='16' y='11' width='4' height='6' rx='1'/>",
    sound: "<path d='M4 9h4l5-4v14l-5-4H4zm12-1a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14'/>",
    mute: "<path d='M4 9h4l5-4v14l-5-4H4zm12 1 5 5m0-5-5 5'/>",
    play: "<path d='m8 5 11 7-11 7z'/>",
    settings: "<path d='M4 6h16M4 12h16M4 18h16'/><path d='M8 3v6m8 0v6m-6 0v6' stroke-width='2.5'/>",
    reset: "<path d='M4 10a8 8 0 1 1 1 7M4 4v6h6'/>",
    collapse: "<path d='m6 9 6 6 6-6'/>",
    expand: "<path d='m6 15 6-6 6 6'/>",
    send: "<path d='m3 5 18 7-18 7 4-7zm4 7h14'/>",
    steer: "<path d='M4 19h4a5 5 0 0 0 5-5v-2h7m-5-5 5 5-5 5'/>",
    stop: "<rect x='6' y='6' width='12' height='12'/>",
    warning: "<path d='M12 3 2 20h20L12 3zm0 6v5m0 3v.1'/>",
  };
  const icon = key => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${glyphs[key]}</svg>`;
  const button = (id, label, glyph, extra = "") => `<button type="button" id="${id}" class="adjutant-icon" aria-label="${label}" title="${label}" ${extra}>${icon(glyph)}</button>`;
  const targets = {
    deploy: ["#deploy", "Deploy fleet"], seal: ["#roll", "End Turn"], awaitingOrders: ["#awaitingOrders", "Awaiting orders"],
    continueRemaining: ["#continueRemaining", "Continue remaining"], fleetBuilder: ["#fleetBuilder .assembly-field,#fleetCard", "Fleet builder"],
    captureModule: ['#fleetBuilder [data-palette="capture"]', "Capture module"],
    extractorHull: ['#fleetBuilder [data-cluster="a-drill-1"] [data-vessel], #fleetBuilder [data-vessel="a-drill-1"]', "Extractor"],
    budget: [".budget-readout, #budget", "Budget"], flightToolbar: ["#missionToolbar, #flightSummaryBar, #mission, #shipOrders", "Flight"],
    sensorAim: ['#sensorMode, [data-subtab="sensor"], #systemSettings > summary, #shipSensor', "Sensor aim"],
    captainProgram: ["#captainPosture, #damagePolicy > summary, #shipCaptain", "Captain program"],
    wakeRules: ["#wakeRulesToggle", "Wake rules"],
    layers: ["#layerStack", "Layers"], contacts: ["#contactBands, #objectiveScore, #relicSummary", "Contacts"],
    timeScrubber: [".time-scrubber", "Time scrubber"], objectives: ["#objectiveScore, #relicSummary, #objectiveInstrument", "Objectives"],
    menu: ["#setupOptions > summary", "Menu"], help: ["[data-glossary]", "Help"], adjutant: ["#adjutantPanel:not([hidden]) > header,#adjutantBar:not([hidden])", "Adjutant"],
    adjutantLive: ["#adjutantLive", "Live voice (V)"],
    tutorialCard: ["#tutorialCard", "Lesson card"], weapons: ["#weaponsPosture, #laserEngagement > summary, #shipLaserTarget", "Weapons"],
    strike: ["#planStrike,#missionToolbar", "Strike"], gateway: ['#missionToolbar [data-mission="translate"], #gateway', "Gateway"],
    translateMission: ['#missionToolbar [data-mission="translate"], #missionToolbar, #shipOrders', "Plot transit"],
    captureMission: ['#missionToolbar [data-mission="capture"], #missionToolbar, #shipOrders', "Capture relic"],
  };
  function bridgeRoot(value) {
    try {
      const url = new URL(value);
      if (!["http:", "https:"].includes(url.protocol) || !["127.0.0.1", "localhost"].includes(url.hostname) ||
          url.username || url.password || url.search || url.hash || url.pathname !== "/") return null;
      return url.origin;
    } catch { return null; }
  }
  async function readEventStream(res, onEvent) {
    const reader = res.body.getReader(), decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        for (let split; (split = /\r?\n\r?\n/.exec(buffer));) {
          const frame = buffer.slice(0, split.index).split(/\r?\n/);
          buffer = buffer.slice(split.index + split[0].length);
          const data = frame.filter(line => line.startsWith("data:")).map(line => line.slice(5).replace(/^ /, ""));
          if (!data.length) continue;
          const type = frame.find(line => line.startsWith("event:"))?.slice(6).trim();
          const event = JSON.parse(data.join("\n"));
          if (type === "done") return event;
          if (type === "error") throw Object.assign(new Error(event.error || "Adjutant could not answer."), { code: event.code });
          onEvent(type, event);
        }
        if (done) throw new Error("The transmission ended before Adjutant completed the reply.");
      }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  }
  function placePingTag(mark, tag, node) {
    const box = mark.getBoundingClientRect(), { width, height } = tag.getBoundingClientRect();
    const arcs = node.closest("#moduleArcHandles");
    const sensorAim = mark.classList.contains("is-tutorial") && node.matches('[data-system="sensor"][data-arc-control="heading"]');
    const gap = sensorAim ? 28 : arcs ? 12 : 4;
    const x = Math.max(gap, Math.min(box.left, innerWidth - width - gap));
    const y = Math.max(gap, Math.min((box.top + box.bottom - height) / 2, innerHeight - height - gap));
    const rail = node.matches("#fleetBuilder [data-vessel]") ? node.closest(".assembly-field") : null;
    const obstacles = [...(window.TacticalUI?.hudObstacles?.() ?? []), ...(window.__systemUI?.mapOverlayObstacles?.(node) ?? [])];
    if (arcs) {
      for (const control of arcs.querySelectorAll("button:not([hidden])")) {
        const { left, top, right, bottom } = control.getBoundingClientRect();
        obstacles.push({ left: left - 8, top: top - 8, right: right + 8, bottom: bottom + 8 });
      }
    }
    const sideRoot = rail || node.closest("[data-hud-obstacle]");
    const side = rail?.getBoundingClientRect() ?? obstacles.find(o => o.element === sideRoot) ?? box;
    if (rail) obstacles.push(side);
    // Earlier tags keep their first choice as more pings are added.
    let earlier = true;
    for (const other of document.querySelectorAll(".adjutant-control-ping")) {
      if (other === mark) { earlier = false; continue; }
      obstacles.push(other.getBoundingClientRect());
      if (earlier && other.firstElementChild.style.visibility !== "hidden")
        obstacles.push(other.firstElementChild.getBoundingClientRect());
    }
    const above = side.top - height - gap, below = side.bottom + gap;
    const vertical = [[x, below], [x, above]];
    const horizontal = [[side.right + gap, y], [side.left - width - gap, y]];
    if (rail) horizontal.push([side.right + gap, above], [side.right + gap, below]);
    const positions = sideRoot ? horizontal.concat(vertical) : vertical.concat(horizontal);
    if (mark.classList.contains("is-tutorial") && node.matches("#shipFlight"))
      positions.unshift([(box.left + box.right - width) / 2, above]);
    for (const [left, top] of positions.slice()) {
      for (const delta of [24, -24, 48, -48, 96, -96, 144, -144])
        positions.push([left + delta, top], [left, top + delta]);
    }
    const avoidsRoute = window.__systemUI?.mapRouteClearance?.();
    const position = positions.find(([l, t]) =>
      l >= gap && t >= gap && l + width <= innerWidth - gap && t + height <= innerHeight - gap &&
      (!avoidsRoute || avoidsRoute(l, t, width, height)) &&
      obstacles.every(o => o.width === 0 || o.height === 0 || l >= o.right || l + width <= o.left || t >= o.bottom || t + height <= o.top)
    );
    tag.style.visibility = position ? "" : "hidden";
    if (!position) return;
    const [left, top] = position;
    tag.style.left = `${left - box.left - mark.clientLeft}px`;
    tag.style.top = `${top - box.top - mark.clientTop}px`;
  }
  const controlPings = new Map();
  let pingFrame = null;
  function repositionPings() {
    pingFrame = null;
    for (const ping of controlPings.values()) ping.anchor();
    for (const ping of controlPings.values()) ping.tag();
  }
  function scheduleReposition() {
    if (controlPings.size && pingFrame === null) pingFrame = requestAnimationFrame(repositionPings);
  }
  const pingMutations = typeof MutationObserver === "function" ? new MutationObserver(records => {
    if (records.some(({ target, type, addedNodes, removedNodes }) => {
      if (target.closest?.(".adjutant-control-ping")) return false;
      return type !== "childList" || [...addedNodes, ...removedNodes].some(node => !controlPings.has(node) &&
        !node.classList?.contains("adjutant-control-ping"));
    })) scheduleReposition();
  }) : null;
  function watchPingLayout(watch) {
    const listen = watch ? "addEventListener" : "removeEventListener";
    for (const event of ["resize", "scroll", "toggle", "transitionend", "transitioncancel"])
      window[listen](event, scheduleReposition, true);
    document.fonts?.[listen]("loadingdone", scheduleReposition);
    if (watch) pingMutations?.observe(document.body, {
      subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ["class", "style", "hidden", "open", "data-tutorial-priority"],
    });
    else {
      pingMutations?.disconnect();
      cancelAnimationFrame(pingFrame);
      pingFrame = null;
    }
  }
  const modifierKeys = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "AltGraph"]);
  function armPingDismiss(dismiss) {
    const handle = event => {
      if (event.type !== "keydown" || !modifierKeys.has(event.key)) dismiss(event);
    };
    const timer = setTimeout(() => {
      window.addEventListener("pointerdown", handle, true);
      window.addEventListener("keydown", handle, true);
    }, 0);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointerdown", handle, true);
      window.removeEventListener("keydown", handle, true);
    };
  }
  function pingDuration({ durationMs, persist, scope }) {
    return scope !== "tutorial" && persist !== true && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : null;
  }
  function pingControl(key, label, selector, options) {
    const target = Object.hasOwn(targets, key) && targets[key];
    if (!selector && !target) return null;
    const name = String(label || target?.[1] || "").slice(0, 120);
    const selectors = selector ? [selector] : target[0].split(",");
    const find = () => selectors.flatMap(sel => [...document.querySelectorAll(sel)]).find(el => {
      const rect = el.getBoundingClientRect();
      return rect.width && rect.height && rect.right > 0 && rect.bottom > 0 &&
        rect.left < innerWidth && rect.top < innerHeight && getComputedStyle(el).visibility === "visible";
    });
    const el = find();
    if (!el) return null;
    const tutorial = options.scope === "tutorial", duration = pingDuration(options);
    let node = el, timeout, stopDismiss;
    const mark = document.createElement("div");
    mark.className = "adjutant-control-ping"; mark.setAttribute("aria-hidden", "true");
    mark.classList.toggle("is-tutorial", tutorial);
    const tag = document.createElement("span"); tag.textContent = name; mark.append(tag);
    const unmark = () => {
      const others = Array.from(document.querySelectorAll(".adjutant-control-ping")).filter(other =>
        other !== mark && other.pingTarget === node);
      if (!others.length) node.classList.remove("adjutant-ping-target");
      if (tutorial && !others.some(other => other.classList.contains("is-tutorial")))
        node.classList.remove("adjutant-ping-target-tutorial");
    };
    const end = () => {
      if (!controlPings.delete(mark)) return;
      clearTimeout(timeout); unmark();
      stopDismiss();
      mark.remove();
      if (controlPings.size) scheduleReposition();
      else watchPingLayout(false);
      options.onEnd();
    };
    const activate = event => {
      if (event.type === "keydown" && event.key !== "Enter" && event.key !== " ") return;
      if ((node.isConnected ? node : find())?.contains(event.target)) end();
    };
    const place = next => {
      if (!next) { end(); return; }
      if (next !== node) { unmark(); node = next; }
      if (!node.classList.contains("adjutant-ping-target")) node.classList.add("adjutant-ping-target");
      mark.pingTarget = node;
      if (tutorial && !node.classList.contains("adjutant-ping-target-tutorial")) node.classList.add("adjutant-ping-target-tutorial");
      const rect = node.getBoundingClientRect();
      const { left, top, width, height } = window.TacticalUI?.frameRect?.(rect, 2) ?? rect;
      Object.assign(mark.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
    };
    document.body.append(mark);
    if (tutorial) {
      document.addEventListener("click", activate, true);
      document.addEventListener("keydown", activate, true);
      stopDismiss = () => {
        document.removeEventListener("click", activate, true);
        document.removeEventListener("keydown", activate, true);
      };
    } else stopDismiss = armPingDismiss(end);
    if (duration !== null) timeout = setTimeout(end, duration);
    controlPings.set(mark, { anchor: () => place(find()), tag: () => placePingTag(mark, tag, node) });
    place(el);
    placePingTag(mark, tag, node);
    if (controlPings.size === 1) watchPingLayout(true);
    scheduleReposition();
    return { name, stop: end };
  }

  function attach(host) {
    const dock = document.getElementById("adjutantDock");
    if (!dock) return null;
    const liveAPI = window.CbeamsAdjutantLive;
    dock.innerHTML = `
      <div id="adjutantTicker" aria-hidden="true"></div>
      <div id="adjutantPanel" role="region" aria-label="Adjutant" data-hud-obstacle data-hud-edge="left-bottom" hidden>
        <header><h2>ADJUTANT</h2><output id="adjutantStatus" tabindex="0" data-online="false" title="Voice only — AI offline">VOICE ONLY</output>
          ${button("adjutantSettingsToggle", "Adjutant settings", "settings", 'aria-expanded="false" aria-controls="adjutantSettings"')}
          ${button("adjutantReset", "Reset conversation", "reset")}
          ${button("adjutantCollapse", "Collapse Adjutant", "collapse")}
        </header>
        <div id="adjutantSettings" hidden>
          <div class="adjutant-options">${[["autoSpeak", "Auto-speak"], ["captainVoices", "Captain voices"],
            ["autoIntro", "Auto-intro"], ["screenVision", "Screen vision"]].map(([key, label]) =>
              `<label><input type="checkbox" data-pref="${key}">${label}</label>`).join("")}</div>
          <div class="adjutant-setting-row"><label for="adjutantVoice">Browser voice</label><select id="adjutantVoice" data-pref="voiceName"></select>
            <button type="button" id="adjutantTestVoice">Test</button></div>
          <div class="adjutant-setting-row"><label for="adjutantLiveVoice">Live voice</label><select id="adjutantLiveVoice" data-pref="liveVoice">
            ${(liveAPI?.voices ?? ["marin"]).map(name => `<option>${name}</option>`).join("")}</select></div>
          <div class="adjutant-setting-row"><label for="adjutantVolume">Volume</label>
            <input id="adjutantVolume" type="range" min="0" max="1" step=".05" data-pref="volume"></div>
          <details><summary>Local bridge</summary>
            <label class="adjutant-setting-row">Bridge URL<input type="url" data-pref="bridgeUrl" placeholder="http://127.0.0.1:8790" autocomplete="off"></label>
            <label class="adjutant-setting-row">Bridge token<input type="password" data-pref="bridgeToken" autocomplete="off"></label>
            <button type="button" id="adjutantTestBridge">Test bridge</button>
          </details>
        </div>
        <div id="adjutantLog" role="log" aria-live="polite" aria-label="Transmissions" tabindex="0"></div>
        <button id="adjutantStaffExample" type="button" class="adjutant-staff-example" hidden>Draft screen orders</button>
        <form id="adjutantComposer">
          <input id="adjutantInput" aria-label="Ask Adjutant" type="text" maxlength="4000" autocomplete="off" placeholder="Ask Adjutant…">
          <button type="submit" id="adjutantSend" class="adjutant-icon" aria-label="Send to Adjutant" title="Send to Adjutant" data-mode="send">${icon("send")}</button>
          ${button("adjutantStop", "Stop Adjutant", "stop", 'aria-keyshortcuts="Escape" hidden')}
        </form>
      </div>
      <output id="adjutantNotice" role="status" hidden></output>
      <div id="adjutantBar">
        <button type="button" id="adjutantToggle" aria-expanded="false" aria-controls="adjutantPanel">${icon("wave")}<span>ADJUTANT</span></button>
        ${button("adjutantMute", "Mute and stop speech", "sound", 'aria-pressed="false"')}
        ${button("adjutantLive", "Start Adjutant Live voice (V)", "live", 'aria-keyshortcuts="V" aria-pressed="false" aria-disabled="true"')}
        <button type="button" id="adjutantBriefing" hidden>${icon("play")}Briefing</button>
        ${button("adjutantExpand", "Expand Adjutant", "expand", 'aria-controls="adjutantPanel"')}
      </div>`;
    const $ = id => document.getElementById(`adjutant${id}`);
    const panel = $("Panel"), settings = $("Settings"), log = $("Log"), input = $("Input"), send = $("Send"), stop = $("Stop");
    stop.title = stop.dataset.tip = "Stop current reply (Esc)";
    const voiceOptions = document.getElementById("voiceSettingsOptions");
    const collapseKey = "cbeams-adjutant-collapsed";
    let collapsed = false;
    try { collapsed = sessionStorage.getItem(collapseKey) === "1"; } catch {}
    const voice = window.CbeamsAdjutantVoice.create({ basePath: host.basePath, allowSpeech: host.allowSpeech, transport: () => {
      if (!connection?.ttsAvailable) return null;
      const credentials = host.getCredentials();
      return { ttsAvailable: true, endpoint: connection.root + "/api/adjutant/tts",
        token: connection.bridge ? connection.token : credentials?.token, matchId: credentials?.matchId,
        ...(connection.bridge && { serverUrl: credentials?.serverUrl, playerToken: credentials?.token }) };
    }, onSpeaking: job => { speaking = job; updateTicker(); } });
    let connection, checking, request, speaking, blockedClip, transcript;
    let liveModel, liveScope, liveCaption, liveCaptionTimer, liveContextTimer, lastLiveContext;
    const liveLink = liveAPI?.create({
      fetchSession: async (body, { signal }) => {
        const credentials = host.getCredentials();
        if (!canUseLive() || scopeKey(credentials) !== liveScope) throw new Error("The Live voice player session changed.");
        return read(await fetch(`${host.basePath}/api/system/matches/${credentials.matchId}/adjutant/live/session`, {
          method: "POST", redirect: "error", signal,
          headers: { "Content-Type": "application/json", ...headers(credentials.token) }, body: JSON.stringify(body),
        }));
      },
      async delegate({ delegationId, message, signal }) {
        if (request) await interruptForLive();
        if (!signal.aborted && liveLink.state === "live" && liveScope === transcript?.key)
          return relay("chat", message, false, { delegationId });
      },
      interruptDelegate: delegationId => interruptForLive(delegationId),
      getVolume: () => voice.settings().volume,
      isMuted: () => voice.settings().muted,
      isBusy: () => !!request,
      onState(state, { model, reason } = {}) {
        liveModel = model;
        if (state === "closing" || state === "idle") {
          clearTimeout(liveCaptionTimer); clearTimeout(liveContextTimer);
          liveContextTimer = liveCaption = lastLiveContext = undefined;
          if (state === "idle") liveScope = undefined;
          updateTicker();
        }
        setStatus(connection);
        syncLiveControls();
        if (state === "idle" && reason === "idle")
          notice("Live voice paused after inactivity. Press V or click the headset to reconnect.");
      },
      onTranscript({ role, delta, start_ms, end_ms }) {
        const sameTurn = liveCaption?.role === role && !(start_ms - liveCaption.end > 1500);
        liveCaption = { role, end: end_ms, text: ((sameTurn ? liveCaption.text : "") + delta).slice(-600) };
        clearTimeout(liveCaptionTimer);
        liveCaptionTimer = setTimeout(() => { liveCaption = undefined; updateTicker(); }, 3200);
        updateTicker();
      },
      onError: error => notice(error?.name === "NotAllowedError" ? "Microphone access denied. Allow it in your browser and retry Live voice." :
        error?.name === "NotFoundError" ? "No microphone was detected." : error?.message || "Adjutant Live voice could not connect."),
    });
    const liveActive = () => !!liveLink && liveLink.state !== "idle";
    const scopeKey = credentials => credentials && `${credentials.matchId}:${credentials.side}`;
    const canUseLive = () => !!(connection?.liveAvailable && !connection.bridge && liveLink &&
      window.RTCPeerConnection && window.navigator.mediaDevices?.getUserMedia);
    let pinOnExpand = false;
    let noticeTimer, resetTimer, coaching = Promise.resolve(), staffExample = "", captainTurn;
    const introAttempts = new Set(), pings = new Set(), introStorage = "cbeams-adjutant-briefings";
    let introHistory = [];
    try {
      const saved = JSON.parse(sessionStorage.getItem(introStorage));
      if (Array.isArray(saved)) introHistory = saved.slice(-32);
    } catch {}
    function notice(text) {
      clearTimeout(noticeTimer);
      $("Notice").hidden = !text;
      $("Notice").textContent = text;
      if (text) noticeTimer = setTimeout(() => { $("Notice").hidden = true; }, 7000);
    }
    function updateTicker() {
      const text = liveCaption?.text ? `${liveCaption.role.toUpperCase()} · ${liveCaption.text}` :
        speaking?.text ? `${speaking.shipName || "ADJUTANT"} · ${speaking.text}` : "";
      const ticker = $("Ticker");
      ticker.textContent = text; ticker.classList.toggle("active", !!text);
      dock.classList.toggle("is-transmitting", !!speaking);
    }
    function expand(open, { focus = false } = {}) {
      panel.hidden = !open;
      if (open && pinOnExpand) { log.scrollTop = log.scrollHeight; pinOnExpand = false; }
      $("Bar").hidden = open;
      $("Toggle").setAttribute("aria-expanded", String(open));
      const controls = open ? panel.querySelector("header") : $("Bar");
      if ($("Mute").parentElement !== controls) {
        controls.insertBefore($("Mute"), open ? $("SettingsToggle") : $("Expand"));
        $("Mute").after($("Live"));
        controls.insertBefore($("Briefing"), open ? $("Collapse") : $("Expand"));
      }
      if (focus) (open ? input : $("Toggle")).focus({ preventScroll: true });
    }
    function togglePanel(open) {
      collapsed = !open;
      try {
        if (open) sessionStorage.removeItem(collapseKey);
        else sessionStorage.setItem(collapseKey, "1");
      } catch {}
      expand(open, { focus: true });
    }
    function fillVoices() {
      const select = $("Voice"), picked = voice.settings().voiceName;
      select.replaceChildren(new Option("Automatic", ""));
      for (const v of window.CbeamsAdjutantVoice.voices()) select.add(new Option(`${v.name} · ${v.lang}`, v.name));
      if (picked && ![...select.options].some(o => o.value === picked)) select.add(new Option(picked, picked));
      select.value = picked;
    }
    function syncPrefs() {
      const prefs = voice.settings();
      for (const el of document.querySelectorAll("#adjutantSettings [data-pref], #voiceSettingsOptions [data-pref]")) {
        if (el.type === "checkbox") el.checked = prefs[el.dataset.pref];
        else el.value = prefs[el.dataset.pref];
      }
      const label = prefs.muted ? "Unmute speech" : "Mute and stop speech";
      if (!$("LiveVoice").value) $("LiveVoice").selectedIndex = 0;
      $("Mute").innerHTML = icon(prefs.muted ? "mute" : "sound");
      $("Mute").setAttribute("aria-pressed", String(prefs.muted));
      $("Mute").setAttribute("aria-label", label); $("Mute").title = label;
      liveLink?.setOutputAudio({ volume: prefs.volume, muted: prefs.muted });
    }
    function setStatus(candidate, reason) {
      const status = $("Status");
      const live = liveLink?.state === "live";
      status.textContent = live ? "LIVE" : candidate?.available ? "" : "VOICE ONLY";
      const label = live ? `Adjutant Live voice connected (${liveModel || "gpt-live-1.2"})` :
        candidate?.available ? "Adjutant AI online" : "Voice only — AI offline";
      status.setAttribute("aria-label", label);
      status.title = status.dataset.tip = [label, !live && (reason || candidate?.reason)].filter(Boolean).join(" · ");
      status.dataset.online = String(live || !!candidate?.available);
      status.dataset.live = String(live);
    }
    function liveUnavailableReason() {
      if (connection?.bridge) return "Live voice is not supported through a local bridge.";
      if (!connection?.liveAvailable) return "The game server has not enabled Live voice.";
      if (!canUseLive()) return "Live voice needs WebRTC and microphone access in a secure browser context.";
      return "";
    }
    function syncLiveControls() {
      const button = $("Live"), state = liveLink?.state;
      const reason = !liveActive() ? liveUnavailableReason() : "";
      const label = state === "live" ? "Stop Adjutant Live voice (V)" :
        state === "connecting" ? "Cancel Adjutant Live voice (V)" :
        state === "closing" ? "Closing Adjutant Live voice (V)…" :
        reason ? `Adjutant Live voice unavailable (V): ${reason}` : "Start Adjutant Live voice (V)";
      const disabledReason = state === "closing" ? "Closing Adjutant Live voice." : reason;
      button.setAttribute("aria-disabled", String(!!disabledReason));
      if (disabledReason) button.setAttribute("aria-description", disabledReason);
      else button.removeAttribute("aria-description");
      button.setAttribute("aria-pressed", String(state === "live"));
      button.setAttribute("aria-label", label);
      button.dataset.tip = button.title = label;
      button.dispatchEvent(new CustomEvent("instrument-tooltip-sync", { bubbles: true, detail: button }));
    }
    function contextSummary(context) {
      const { phase, turn, time, layer, selectedShipIds, selectedContactId, selectedBodyId } = context ?? {};
      const ships = selectedShipIds?.slice(0, 4).map(id => host.shipName(id) || id).join(", ");
      return [phase && `Phase: ${phase}`, Number.isFinite(turn) && `Turn: ${turn}`,
        Number.isFinite(time) && `Time: ${Math.round(time)} seconds`, Number.isFinite(layer) && `Layer: ${layer}`,
        ships && `Selected ships: ${ships}`, selectedContactId && `Selected delivered contact: ${selectedContactId}`,
        selectedBodyId && `Selected public body: ${selectedBodyId}`].filter(Boolean).join(". ").slice(0, 580);
    }
    function refreshLiveContext() {
      if (!liveActive() || liveLink.state === "closing" || liveContextTimer) return;
      liveContextTimer = setTimeout(() => {
        liveContextTimer = undefined;
        if (liveScope !== transcript?.key || liveScope !== scopeKey(host.getCredentials())) return;
        const context = contextSummary(host.liveContext ? host.liveContext() : host.snapshot().uiContext);
        if (context && context !== lastLiveContext && liveLink.sendThinking(context)) lastLiveContext = context;
      }, 350);
    }
    function setBusy(busy) {
      dock.dataset.busy = String(busy);
      $("Composer").setAttribute("aria-busy", String(busy));
      const steer = busy && request?.kind === "chat", canSteer = steer && request.streaming && !request.stopping;
      const label = steer ? "Steer Adjutant" : "Send to Adjutant";
      send.dataset.mode = steer ? "steer" : "send";
      send.setAttribute("aria-label", label);
      send.innerHTML = icon(steer ? "steer" : "send");
      input.placeholder = steer ? "Steer Adjutant…" : "Ask Adjutant…";
      input.setAttribute("aria-label", steer ? label : "Ask Adjutant");
      stop.hidden = !steer;
      stop.disabled = !!(request?.stopping || request?.done);
      for (const action of log.querySelectorAll(".adjutant-fault-actions button")) action.disabled = busy;
      for (const el of [send, $("Reset"), $("StaffExample"), document.querySelector(".tutorial-ask")]) {
        if (!el) continue;
        const disabled = busy && (el !== send || !canSteer);
        const label = el.getAttribute("aria-label") || el.textContent;
        el.setAttribute("aria-disabled", String(disabled));
        if (disabled) el.setAttribute("aria-description", "Adjutant is replying…");
        else el.removeAttribute("aria-description");
        el.dataset.tip = disabled ? "Adjutant is replying…" : label;
        el.title = el.dataset.tip;
        el.dispatchEvent(new CustomEvent("instrument-tooltip-sync", { bubbles: true, detail: el }));
      }
    }
    const headers = token => token ? { Authorization: `Bearer ${token}` } : {};
    async function read(res) {
      const body = await res.text();
      const failure = res.status === 401 || res.status === 403 ? "Session expired — reload to reconnect Adjutant." :
        `Adjutant did not respond (${res.status || "network error"}).`;
      let data;
      try { data = JSON.parse(body); } catch { throw Object.assign(new Error(failure), { status: res.status }); }
      if (!res.ok || !data || typeof data !== "object")
        throw Object.assign(new Error(typeof data?.error === "string" ? data.error : data?.message || failure),
          { status: res.status, code: data?.code });
      return data;
    }
    let checkingResult;
    function check(test = false) {
      const pending = probeConnection(test);
      checkingResult = pending;
      return pending.finally(() => { if (checkingResult === pending) checkingResult = null; });
    }
    async function probeConnection(test) {
      checking?.abort();
      const controller = checking = new AbortController();
      const { bridgeUrl, bridgeToken } = voice.settings(), root = bridgeRoot(bridgeUrl);
      let candidate, reason;
      if (test && (!root || !bridgeToken)) { notice("Enter a loopback bridge URL and token."); return; }
      const probe = async route => ({ ...await read(await fetch(`${route.root}/api/adjutant/status`, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]), redirect: "error", headers: headers(route.token),
      })), ...route });
      if (root && bridgeToken) {
        try { candidate = await probe({ root, token: bridgeToken, bridge: true }); }
        catch (error) { reason = error.message; }
      }
      if (!test && !candidate?.available && !controller.signal.aborted) {
        const bridge = candidate;
        try {
          const local = await probe({ root: host.basePath, bridge: false });
          candidate = local.available || local.ttsAvailable || local.liveAvailable || !bridge ? local : bridge;
        } catch { reason ||= "Adjutant status is unavailable."; }
      }
      if (controller.signal.aborted) return;
      connection = candidate; setStatus(candidate, reason);
      if (liveActive() && (!connection?.liveAvailable || connection.bridge)) void liveLink.stop({ immediate: true });
      syncLiveControls();
      if (test) notice(candidate?.available ? "Bridge online." : candidate?.reason || reason || "Bridge unavailable.");
    }

    function keepScroll(update) {
      const pinned = log.scrollHeight - log.scrollTop - log.clientHeight < 28;
      update();
      if (pinned) log.scrollTop = log.scrollHeight;
    }
    function transmission({ text, role, shipId, shipName, clipId, spokenText = text }, item = document.createElement("article")) {
      const message = { text: spokenText, role, shipId, shipName, clipId };
      item.dataset.role = role;
      const speakerLabel = role === "admiral" ? "Admiral" : role === "captain" ? shipName || "Captain" : "Adjutant";
      item.setAttribute("aria-label", speakerLabel);
      const body = document.createElement("p");
      const tag = document.createElement(role === "captain" ? "strong" : "span");
      tag.className = "adjutant-inline-speaker";
      if (role === "captain") {
        tag.textContent = `${speakerLabel}:`;
      } else {
        tag.setAttribute("role", "img");
        tag.setAttribute("aria-label", speakerLabel);
        tag.innerHTML = icon(role === "admiral" ? "command" : "wave");
      }
      const content = document.createElement("span");
      content.textContent = text;
      body.append(tag, " ", content);
      item.replaceChildren(body);
      return { item, body, content, message, speakerLabel };
    }
    function decorate({ item, message, speakerLabel }, chips) {
      if (message.role !== "admiral" && (message.text || message.clipId)) {
        const replay = document.createElement("button");
        replay.type = "button"; replay.className = "adjutant-icon";
        replay.setAttribute("aria-label", `Replay ${speakerLabel} transmission`);
        replay.title = "Replay transmission"; replay.innerHTML = icon("play");
        replay.onclick = () => { voice.stop(); play(message, true); };
        item.firstElementChild.after(replay);
      }
      if (chips.length) {
        const tray = document.createElement("ul"); tray.className = "adjutant-action-chips";
        for (const chip of chips) { const el = document.createElement("li"); el.textContent = chip; tray.append(el); }
        item.append(tray);
      }
    }
    function put(item) {
      keepScroll(() => {
        log.append(item);
        while (log.children.length > LOG_LIMIT) {
          const oldest = [...log.children].find(row => !row.hasAttribute("data-streaming"));
          oldest.remove();
        }
      });
    }
    function transcriptSlot() {
      const scope = transcript, slot = Symbol();
      // Reserve display order now; an unfinished slot is excluded from storage.
      scope?.entries.set(slot, null);
      return entry => {
        if (!scope || scope !== transcript) return;
        if (!entry) { scope.entries.delete(slot); return; }
        scope.entries.set(slot, entry);
        if (entry.clipId) scope.clips.add(entry.clipId);
        const complete = [...scope.entries].filter(([, value]) => value);
        for (const [id] of complete.splice(0, Math.max(0, complete.length - LOG_LIMIT))) scope.entries.delete(id);
        writeTranscript(scope, complete.map(([, value]) => value));
      };
    }
    function append(text, { role = "adjutant", spokenText = text, ...options } = {}, chips = []) {
      const entry = { role, text, ...options, ...(spokenText !== text ? { spokenText } : {}), chips };
      const row = renderTranscript(entry);
      put(row.item);
      transcriptSlot()(entry);
      return row.message;
    }
    function fault(error, retry) {
      const { name, status, code } = error;
      const timeout = name === "TimeoutError" || status === 504 || code === "ADJUTANT_TIMEOUT";
      const expired = status === 401 || status === 403 || code === "STALE_SESSION_TOKEN";
      const offline = ["ADJUTANT_OFFLINE", "ADJUTANT_DISABLED", "ADJUTANT_AUTH"].includes(code);
      const resetLink = timeout || expired || ["ADJUTANT_SESSION", "ADJUTANT_MODEL_CHANGED"].includes(code);
      const [title, reason] = timeout ? ["Adjutant timed out", "The reply did not finish in time. Retry or reset the link."] :
        expired ? ["Session expired", "Reload the game to reconnect before retrying."] :
        offline ? ["Adjutant offline", "Check the Adjutant connection in Settings, then retry."] :
        ["Comms interrupted", resetLink ? "The reply could not finish. Retry or reset the link." : "The reply could not finish. Try again."];
      const card = document.createElement("article"), heading = document.createElement("h3");
      const body = document.createElement("p"), actions = document.createElement("div");
      card.dataset.role = "error";
      card.className = "adjutant-error-card";
      heading.innerHTML = icon("warning");
      heading.append(title);
      body.textContent = reason;
      actions.className = "adjutant-fault-actions";
      const action = (label, run) => {
        const button = document.createElement("button");
        button.textContent = label;
        button.type = "button";
        button.disabled = !!request;
        button.onclick = () => {
          if (request) return;
          input.focus({ preventScroll: true });
          run();
        };
        actions.append(button);
      };
      if (retry) action("Retry", retry);
      if (resetLink) action("Reset link", () => { clearTimeout(resetTimer); resetTimer = null; void relay("reset"); });
      card.append(heading, body, actions);
      if (panel.hidden) {
        expand(true, { focus: false });
        log.scrollTop = log.scrollHeight;
      }
      put(card);
    }
    function activityTag(text) {
      const activity = document.createElement("span");
      activity.className = "adjutant-activity";
      activity.textContent = text;
      return activity;
    }
    function steerBadge({ item, body, content }) {
      item.dataset.steer = "true";
      const badge = document.createElement("span");
      badge.className = "adjutant-steer-badge"; badge.textContent = "STEER";
      body.insertBefore(badge, content);
      return badge;
    }
    function toolList() {
      const tools = document.createElement("ul");
      tools.className = "adjutant-tools";
      tools.setAttribute("aria-label", "Tool calls");
      return tools;
    }
    function toolLine() {
      const line = document.createElement("li"), glyph = document.createElement("span"), label = document.createElement("span");
      const time = document.createElement("span"), summary = document.createElement("span");
      glyph.className = "adjutant-tool-glyph"; glyph.setAttribute("role", "img");
      label.className = "adjutant-tool-label"; time.className = "adjutant-tool-time"; summary.className = "adjutant-tool-detail";
      line.append(glyph, label, time, summary);
      return { line, glyph, label, time, summary };
    }
    function renderTool({ line, glyph, label, time, summary }, tool) {
      const state = tool.ok === true ? "ok" : tool.ok === false ? "error" : "active";
      line.dataset.state = state;
      glyph.textContent = { ok: "✓", error: "!", active: "◌" }[state];
      glyph.setAttribute("aria-label", { ok: "Complete", error: "Failed", active: "Running" }[state]);
      label.textContent = tool.label;
      time.textContent = state === "active" ? "" : `${tool.durationMs}ms`;
      summary.textContent = tool.summary;
    }
    function renderTranscript(entry, item) {
      const { role, status, paragraphs = [], chips = [], steers = [], tools = [] } = entry;
      const block = role === "adjutant" && (status || paragraphs.length);
      const row = transmission(block ? { ...entry, text: "", spokenText: entry.spokenText ?? entry.text } : entry, item);
      if (status) row.item.dataset.status = status;
      if (steers.length) steerBadge(row);
      if (block) {
        if (status) row.body.append(activityTag(status === "interrupted" ? "Interrupted" : "Incomplete"));
        const text = document.createElement("div");
        text.className = "adjutant-live-text";
        if (!paragraphs.length) text.textContent = entry.text;
        else for (const paragraph of paragraphs) {
          const line = document.createElement("p");
          line.textContent = paragraph;
          text.append(line);
        }
        row.item.append(text);
      }
      if (tools.length) {
        const list = toolList(), details = document.createElement("details"), summary = document.createElement("summary");
        for (const tool of tools) {
          const line = toolLine();
          renderTool(line, tool);
          list.append(line.line);
        }
        details.className = "adjutant-tool-record";
        const ms = tools.reduce((total, tool) => total + tool.durationMs, 0);
        summary.textContent = `${tools.length} tool ${tools.length === 1 ? "call" : "calls"} · ${(ms / 1000).toFixed(1)}s`;
        details.append(summary, list); row.item.append(details);
      }
      decorate(row, chips);
      return row;
    }
    function liveTransmission() {
      const { item, body } = transmission({ text: "", role: "adjutant" });
      item.dataset.streaming = "true";
      const activity = activityTag("Receiving"), text = document.createElement("div"), tools = toolList();
      text.className = "adjutant-live-text";
      tools.hidden = true;
      body.append(activity);
      item.append(tools, text);
      put(item);
      const finalize = transcriptSlot();
      const records = new Map(), segments = [];
      let segment, messageId, speech, discardedSegment, speechStopped = false;
      function stopSpeech() { speech?.stop(); speech = null; }
      const tool = event => {
        if (!event.id) return;
        let record = records.get(event.id);
        if (!record) {
          record = { node: toolLine() };
          tools.append(record.node.line);
          records.set(event.id, record);
        }
        record.data = {
          label: event.label || event.name || record.data?.label || "",
          ok: typeof event.ok === "boolean" ? event.ok : undefined,
          durationMs: Number.isFinite(event.durationMs) ? Math.max(0, event.durationMs) : 0,
          summary: [event.detail, event.summary].filter(Boolean).join(" · "),
        };
        renderTool(record.node, record.data);
        tools.hidden = false;
      };
      return {
        item,
        stopSpeech,
        playReply(reply, message) {
          if (speechStopped || liveActive() || !voice.speechAllowed()) { stopSpeech(); return; }
          if (speech) speech.finish(reply, message.text);
          else if (message.text && (!discardedSegment || reply?.trim() !== discardedSegment.textContent.trim())) void play(message);
        },
        event(type, event) {
          const startingSegment = !segment || event.messageId !== messageId;
          if (type === "delta_reset" || type === "tool_start" ||
              (type === "delta" && segment && startingSegment)) {
            if (segment) discardedSegment = segment;
            stopSpeech();
          }
          if (type === "interrupting" || type === "interrupted") { speechStopped = true; stopSpeech(); }
          if (type === "delta" && typeof event.text === "string" && !speechStopped && !liveActive() && voice.speechAllowed() &&
              (startingSegment || segment !== discardedSegment) &&
              (speech || startingSegment || !segment.textContent.trim())) {
            speech ||= voice.streamSpeech();
            speech?.append(event.text);
          }
          keepScroll(() => {
            if (type === "delta_reset") segment = undefined;
            if (type === "delta" && typeof event.text === "string") {
              if (startingSegment) {
                segment = document.createElement("p");
                segments.push(segment); text.append(segment);
              }
              messageId = event.messageId;
              segment.append(event.text);
            }
            if (type === "tool_start" || type === "tool_end") tool(event);
            if (type === "interrupting") activity.textContent = "Stopping";
            if (type === "interrupted") activity.textContent = "Interrupted";
          });
        },
        finish(result, chips = []) {
          if (result.status !== "ok") stopSpeech();
          let message = { text: "" };
          keepScroll(() => {
            delete item.dataset.streaming;
            const status = result.status === "ok" ? undefined : result.status;
            for (const event of result.toolCalls || []) tool(event);
            for (const [id, record] of records) {
              if (record.data.ok === undefined)
                tool({ id, ok: false, summary: status === "interrupted" ? "Interrupted" : "Completion not received" });
            }
            const reply = typeof result.reply === "string" ? result.reply : "";
            if ((status === "failed" && !segments.length && !records.size) ||
                (!status && !reply && !segments.length && !records.size && !chips.length)) {
              item.remove(); finalize(); return;
            }
            const paragraphs = status || segments.length > 1 ? segments.map(line => line.textContent) : [];
            if (reply && paragraphs.length && (status !== "interrupted" || paragraphs.at(-1).trim() === reply))
              paragraphs[paragraphs.length - 1] = reply;
            const text = paragraphs.length ? paragraphs.join("\n\n") : reply || segments[0]?.textContent || "";
            const spokenText = status ? "" : result.spokenText ?? reply;
            const entry = { role: "adjutant", text, status, chips, tools: [...records.values()].map(record => record.data),
              ...(paragraphs.length ? { paragraphs } : {}), ...(spokenText !== text ? { spokenText } : {}) };
            message = renderTranscript(entry, item).message;
            finalize(entry);
          });
          return message;
        },
      };
    }
    async function play(message, manual = false) {
      if (liveActive() && message.role !== "captain") return;
      const scope = transcript, result = await voice.speak({ ...message, manual });
      if (scope !== transcript) return;
      if (message.clipId && result.blocked) {
        blockedClip = message.clipId; $("Briefing").hidden = false;
        $("Briefing").title = "Play briefing";
      } else if (message.clipId && blockedClip === message.clipId && !result.stopped && !result.muted && !result.unavailable) {
        blockedClip = null; $("Briefing").hidden = true;
      }
      if (manual && !message.clipId && (result.blocked || result.unavailable || result.muted))
        notice(result.muted ? "Unmute speech to replay this transmission." : "Speech is unavailable in this browser.");
    }
    const captainEnabled = () => voice.speechAllowed({ role: "captain" });
    const captain = ({ shipId, shipName, line, spokenText }) =>
      append(line, { role: "captain", shipId, shipName, spokenText: spokenText || line });
    const stopCaptains = () => voice.stop({ autoCaptainOnly: true });
    function captainBatch(rows, { interrupt = true } = {}) {
      if (interrupt) stopCaptains();
      const lines = rows.filter(row => row?.shipName && row.line);
      const priority = lines.findIndex(row => row.speak === true);
      const lead = priority >= 0 ? priority : lines.findIndex(row => row.speak !== false);
      lines.forEach((row, i) => {
        const message = captain(row);
        if (i === lead && captainEnabled()) play({ ...message, autoCaptain: true });
      });
    }
    function playbackCaptains(rows, leads) {
      const messages = new Map(rows.map(row => [row, captain(row)]));
      if (leads.length && captainEnabled()) voice.speakCaptains(leads.map(row => messages.get(row)));
    }
    function queueCoaching(message) {
      const scope = transcript;
      coaching = coaching.then(() => scope === transcript && play(message)).catch(() => {});
    }
    function ping(key, label, selector, { durationMs, persist, scope } = {}) {
      const target = pingControl(key, label, selector, { durationMs, persist, scope, onEnd: () => pings.delete(target) });
      if (!target) return null;
      target.scope = scope;
      pings.add(target);
      return target.name;
    }
    function clearPings(scope) { pings.forEach(p => { if (!scope || p.scope === scope) p.stop(); }); }
    function restoreTranscript(key) {
      const entries = readTranscript(key), index = readLogIndex();
      transcript = { key, reset: index.get(key) === true, entries: new Map(entries.map(entry => [Symbol(), entry])),
        clips: new Set(entries.map(entry => entry.clipId).filter(Boolean)) };
      if (index.has(key) || entries.length) touchLogIndex(index, key, transcript.reset);
      log.replaceChildren(...entries.map(entry => renderTranscript(entry).item));
      log.scrollTop = log.scrollHeight;
      pinOnExpand = panel.hidden;
    }
    function resetTranscript() {
      transcript = { key: transcript.key, reset: true, entries: new Map(), clips: new Set() };
      writeTranscript(transcript, []);
      log.replaceChildren(); blockedClip = null; $("Briefing").hidden = true; voice.stop();
    }
    function onView({ matchId, side, turn, intro, compactBriefing = false, captainLines = [], sealed = false }) {
      if (typeof matchId !== "string" || !matchId || !["a", "b"].includes(side)) return;
      const key = `${matchId}:${side}`;
      const changed = transcript?.key !== key;
      if (changed) {
        void liveLink?.stop({ immediate: true });
        $("Toggle").querySelector("span").textContent = compactBriefing ? "ADJUTANT · Briefing" : "ADJUTANT";
        expand(!collapsed && !compactBriefing, { focus: false });
        request?.abort(); request = null; voice.stop();
        clearPings();
        introAttempts.clear();
        restoreTranscript(key);
        input.value = ""; blockedClip = null; $("Briefing").hidden = true; notice("");
        setBusy(false); clearTimeout(resetTimer); resetTimer = null;
      }
      const scope = transcript;
      if (intro && !introAttempts.has(intro)) {
        introAttempts.add(intro);
        if (!scope.clips.has(intro) && !(changed && scope.reset)) voice.clip(intro).then(row => {
          if (scope !== transcript || !row?.text) return;
          const message = append(row.text, { clipId: intro });
          const entry = `${key}:${intro}`;
          if (introHistory.includes(entry)) return;
          introHistory = [...introHistory.slice(-31), entry];
          try { sessionStorage.setItem(introStorage, JSON.stringify(introHistory)); } catch {}
          if (voice.settings().autoIntro) play(message);
        });
      }
      if (captainLines.length || sealed || captainTurn !== turn) captainBatch(captainLines);
      captainTurn = turn;
      refreshLiveContext();
    }

    async function relay(kind, message, alreadyLogged = false, { delegationId } = {}) {
      if (request || !transcript) return;
      const credentials = host.getCredentials();
      if (!credentials?.matchId) return;
      const controller = request = Object.assign(new AbortController(), { kind, delegationId });
      let settled;
      controller.settled = new Promise(resolve => { settled = resolve; });
      setBusy(true);
      const { matchId, token, serverUrl } = credentials;
      let snapshot, live, received = false, logFinished = false;
      let logged = alreadyLogged;
      const logRequest = () => {
        if (logged || !message) return;
        append(message, { role: "admiral" }); if (!delegationId) input.value = ""; logged = true;
      };
      const offline = async () => {
        if (delegationId || !snapshot || received || controller.stopping || controller.signal.aborted || request !== controller) return false;
        const result = await host.offlineStaffDraft?.(message, snapshot).catch(() => null);
        if (!result || controller.signal.aborted || request !== controller) return false;
        logRequest();
        const entry = live ? live.finish({ reply: result.text, status: "ok" }, result.chips) :
          append(result.text, { spokenText: result.text }, result.chips);
        logFinished = true;
        if (voice.settings().autoSpeak) queueCoaching(entry);
        return true;
      };
      const showFailure = error => {
        logRequest();
        if (live && !logFinished) { live.finish({ status: "failed" }); logFinished = true; }
        fault(error, delegationId ? undefined : () => { void relay(kind, message); });
      };
      try {
        snapshot = kind === "chat" ? host.snapshot() : null;
        if (!connection?.available) await (checkingResult || check());
        if (controller.stopping || controller.signal.aborted || request !== controller) return;
        const route = connection;
        if (!route?.available) {
          if (!await offline() && request === controller) showFailure({ code: "ADJUTANT_OFFLINE" });
          return;
        }
        const base = route.root + (route.bridge ? "/api/adjutant" : `/api/system/matches/${matchId}/adjutant`);
        const post = controller.post = (action, values, signal, accept) => fetch(`${base}/${action}`, {
          method: "POST", redirect: "error", signal,
          headers: { "Content-Type": "application/json", ...headers(route.bridge ? route.token : token),
            ...(accept ? { Accept: accept } : {}) },
          body: JSON.stringify({ ...(route.bridge ? { serverUrl, playerToken: token, matchId } : {}), ...values }),
        });
        const body = {};
        if (message) {
          logRequest();
          live = controller.live = liveTransmission();
          Object.assign(body, { message, uiContext: snapshot.uiContext });
          if (voice.settings().screenVision) {
            const screenshot = host.captureScreen();
            if (screenshot) body.screenshot = screenshot;
          }
        }
        const response = await post(kind, body,
          AbortSignal.any([controller.signal, AbortSignal.timeout(kind === "chat" ? 180000 : 20000)]),
          kind === "chat" ? "text/event-stream, application/json" : undefined);
        const streaming = response.ok && response.body && /\btext\/event-stream\b/i.test(response.headers.get("content-type") || "");
        if (streaming && request === controller) { controller.streaming = true; setBusy(true); }
        const result = streaming ? await readEventStream(response, (type, event) => {
          if (request !== controller) return;
          received = true;
          live?.event(type, event);
        }) : await read(response);
        clearTimeout(controller.stopTimer);
        controller.done = true;
        controller.streaming = false;
        if (request !== controller || controller.signal.aborted) return;
        if (kind === "reset") { resetTranscript(); notice("Conversation reset."); return; }
        if (!["ok", "interrupted"].includes(result.status)) throw new Error(result.error || "Adjutant did not complete the transmission.");
        if (result.status === "interrupted" || controller.superseded) live.stopSpeech();
        received = true;
        let actions = Array.isArray(result.uiActions) ? result.uiActions : [];
        if (result.status === "interrupted") actions = actions.filter(action => !/^(?:stage|commit)_/.test(action?.type));
        if (controller.superseded) actions = [];
        const chips = await host.executeActions(actions, snapshot, message);
        if (request !== controller || controller.signal.aborted) return;
        const presentation = controller.superseded && !chips?.length ? { ...result, status: "interrupted" } : result;
        const entry = live.finish(presentation, chips);
        logFinished = true;
        if (!delegationId && !controller.superseded) live.playReply(result.reply, entry);
        if (Array.isArray(result.captainLines) && result.captainLines.length)
          captainBatch(result.captainLines.slice(0, 3).map(row => typeof row?.line === "string" ?
            { ...row, shipName: host.shipName(row.shipId), ...(presentation.status === "interrupted" ? { speak: false } : {}) } : null));
        return presentation;
      } catch (error) {
        live?.stopSpeech();
        if (!controller.stopping && !controller.signal.aborted && !await offline() && request === controller)
          showFailure(error);
      } finally {
        clearTimeout(controller.stopTimer);
        if (!logFinished) live?.stopSpeech();
        if (request === controller) {
          if (live && !logFinished) live.finish({ status: controller.stopping ? "interrupted" : "failed" });
          request = null;
          liveLink?.touchActivity();
          setBusy(false);
        }
        settled();
      }
    }
    async function steerReply(turn, message) {
      if (!turn.streaming || turn.stopping || turn.steering) return;
      turn.steering = true;
      const entry = { role: "admiral", text: message, steers: [message] };
      const note = transmission(entry), badge = steerBadge(note);
      put(note.item);
      const finalize = transcriptSlot(), scope = transcript;
      if (input.value.trim() === message) input.value = "";
      try {
        await read(await turn.post("steer", { message }, AbortSignal.any([turn.signal, AbortSignal.timeout(20000)])));
      } catch (error) {
        if (scope !== transcript) return;
        if (turn.signal.aborted) {
          note.item.dataset.status = entry.status = "failed";
          finalize(entry);
          return;
        }
        if (error.status === 409 && error.code === "ADJUTANT_IDLE") {
          await turn.settled;
          if (scope !== transcript) return;
          if (!request) {
            delete note.item.dataset.steer;
            badge.remove();
            delete entry.steers;
            finalize(entry);
            await relay("chat", message, true);
            return;
          }
        }
        note.item.dataset.status = entry.status = "failed";
        if (!input.value) input.value = message;
        fault(error, () => submit(message));
      } finally { turn.steering = false; }
      finalize(entry);
    }
    function interruptReply() {
      const turn = request;
      if (turn?.kind !== "chat" || turn.stopping || turn.done) return;
      turn.stopping = true;
      if (document.activeElement === stop) input.focus({ preventScroll: true });
      setBusy(true);
      turn.live?.event("interrupting", {});
      if (!turn.post) { turn.abort(); return; }
      turn.stopTimer = setTimeout(() => turn.abort(), 3000);
      turn.post("interrupt", {}, AbortSignal.any([turn.signal, AbortSignal.timeout(3000)]))
        .then(read).catch(() => {});
    }
    function interruptForLive(delegationId) {
      const turn = request;
      if (!turn || (delegationId && turn.delegationId !== delegationId)) return;
      if (turn.kind === "chat" && !turn.done) {
        turn.superseded = true;
        interruptReply();
      }
      return turn.settled;
    }
    function submit(text) {
      const message = text.trim().slice(0, 4000);
      if (message && request) void steerReply(request, message);
      else if (message) void relay("chat", message);
    }
    function coach(matchId, { clipId, caption }, announce) {
      if (transcript?.key !== `${matchId}:a`) return false;
      if (transcript.clips.has(clipId) || (transcript.reset && !announce)) return true;
      const message = append(caption, { clipId });
      if (announce && voice.settings().autoIntro) queueCoaching(message);
      return true;
    }
    $("Live").onclick = () => {
      if (liveLink?.state === "closing") return;
      if (liveActive()) { void liveLink.stop(); return; }
      if ($("Live").getAttribute("aria-disabled") === "true") { notice(liveUnavailableReason()); return; }
      const credentials = host.getCredentials(), scope = transcript?.key;
      if (!credentials?.token || !scope || scopeKey(credentials) !== scope || host.allowSpeech?.() === false) {
        notice("Return to your live player view to start Live voice."); return;
      }
      notice(""); voice.stop(); request?.live?.stopSpeech();
      liveScope = scope;
      lastLiveContext = contextSummary(host.snapshot().uiContext);
      const history = [...transcript.entries.values()].filter(entry =>
        (entry.role === "admiral" || entry.role === "adjutant") && !entry.status && entry.text).slice(-12)
        .map(({ role, text }) => ({ role, text: text.slice(0, 500) }));
      void liveLink.start({ voice: $("LiveVoice").value, contextSummary: lastLiveContext, history });
    };
    $("Toggle").onclick = () => togglePanel(panel.hidden);
    $("Collapse").onclick = () => togglePanel(false);
    $("Expand").onclick = () => togglePanel(true);
    $("SettingsToggle").onclick = () => {
      settings.hidden = !settings.hidden; $("SettingsToggle").setAttribute("aria-expanded", String(!settings.hidden));
    };
    $("Reset").onclick = () => {
      if (request) return;
      if (resetTimer) { clearTimeout(resetTimer); resetTimer = null; relay("reset"); return; }
      notice("Press Reset conversation again to confirm.");
      resetTimer = setTimeout(() => { resetTimer = null; }, 5000);
    };
    $("Briefing").onclick = () => {
      if (!blockedClip) return;
      if (voice.settings().muted || !voice.settings().volume) { notice("Unmute speech to play the briefing."); return; }
      voice.stop(); play({ clipId: blockedClip }, true);
    };
    function updateVoicePreference(patch) {
      voice.settings(patch);
      if (!captainEnabled()) host.onCaptainSpeechDisabled?.();
      syncPrefs();
    }
    $("Mute").onclick = () => updateVoicePreference({ muted: !voice.settings().muted });
    $("TestVoice").onclick = () => {
      voice.stop(); play({ text: "Adjutant online. Standing by.", role: "adjutant", browserOnly: true }, true);
    };
    $("TestBridge").onclick = () => check(true);
    $("Composer").onsubmit = e => { e.preventDefault(); submit(input.value); };
    stop.onclick = interruptReply;
    $("StaffExample").onclick = () => { if (!request) submit(staffExample); };
    function changePreference(e) {
      const el = e.target, key = el.dataset.pref;
      if (!key) return;
      updateVoicePreference({ [key]: el.type === "checkbox" ? el.checked : el.type === "range" ? el.valueAsNumber : el.value.trim() });
      if (key === "bridgeUrl" || key === "bridgeToken") {
        void liveLink?.stop({ immediate: true }); connection = null; syncLiveControls(); check();
      }
    }
    settings.onchange = changePreference;
    $("Volume").oninput = e => liveLink?.setOutputAudio({ volume: e.target.valueAsNumber });
    voiceOptions?.addEventListener("change", changePreference);
    function hotkey(e) {
      if (e.key === "Escape") {
        if (request?.kind === "chat" && !request.done && dock.contains(e.target)) {
          e.preventDefault(); e.stopImmediatePropagation();
          if (!e.repeat) {
            voice.stop();
            interruptReply();
          }
          return;
        }
        if (host.canReturnNow?.() && !dock.contains(e.target) && !document.querySelector("dialog[open]") &&
            !e.ctrlKey && !e.metaKey && !e.altKey) return;
        if (!e.repeat && (voice.isSpeaking() || dock.contains(e.target))) {
          voice.stop();
          if (!panel.hidden && panel.contains(e.target)) {
            e.preventDefault(); e.stopImmediatePropagation(); togglePanel(false);
          }
        }
        return;
      }
      if (e.key.toLowerCase() !== "v" || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.repeat ||
          dock.hidden || e.target.closest?.("input,textarea,select,[contenteditable],dialog") || document.querySelector("dialog[open]")) return;
      e.preventDefault(); e.stopImmediatePropagation();
      $("Live").click();
    }
    document.addEventListener("keydown", hotkey, true);
    window.addEventListener("pagehide", () => { void liveLink?.stop({ immediate: true }); });
    window.speechSynthesis?.addEventListener("voiceschanged", fillVoices);
    fillVoices(); syncPrefs(); syncLiveControls(); check();
    return { onView, refreshLiveContext, playbackCaptains,
      stopVoice: () => { voice.stop(); void liveLink?.stop({ immediate: true }); },
      stopPlaybackCaptains: voice.stopPlaybackCaptains, ping, clearPings, coach,
      captainAck: rows => captainBatch(rows, { interrupt: false }),
      captainSpeechEnabled: captainEnabled,
      canAcknowledgeCaptains: () => !!connection?.available && !connection?.bridge,
      show: () => expand(true), staffExample: text => {
        if (staffExample === text) return;
        staffExample = text;
        const button = $("StaffExample");
        if (!text && document.activeElement === button) input.focus({ preventScroll: true });
        button.hidden = !text;
      },
      ask: text => { if (!request) { expand(true); submit(text); } }, playPingTone: voice.playPingTone };
  }
  window.CbeamsAdjutantUI = { attach, armPingDismiss, pingDuration, scheduleReposition };
})();

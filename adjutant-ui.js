"use strict";
(() => {
  const glyphs = {
    wave: "<path d='M4 10v4m5-7v10m5-12v14m5-10v6'/>",
    mic: "<rect x='9' y='3' width='6' height='12' rx='3'/><path d='M5 11a7 7 0 0 0 14 0m-7 7v3m-4 0h8'/>",
    sound: "<path d='M4 9h4l5-4v14l-5-4H4zm12-1a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14'/>",
    mute: "<path d='M4 9h4l5-4v14l-5-4H4zm12 1 5 5m0-5-5 5'/>",
    play: "<path d='m8 5 11 7-11 7z'/>",
    settings: "<path d='M4 6h16M4 12h16M4 18h16'/><path d='M8 3v6m8 0v6m-6 0v6' stroke-width='2.5'/>",
    reset: "<path d='M4 10a8 8 0 1 1 1 7M4 4v6h6'/>",
    collapse: "<path d='m6 9 6 6 6-6'/>",
    eye: "<path d='M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12Z'/><circle cx='12' cy='12' r='2.5'/>",
    send: "<path d='m3 5 18 7-18 7 4-7zm4 7h14'/>",
  };
  const icon = key => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${glyphs[key]}</svg>`;
  const button = (id, label, glyph, extra = "") => `<button type="button" id="${id}" class="adjutant-icon" aria-label="${label}" title="${label}" ${extra}>${icon(glyph)}</button>`;
  const targets = {
    deploy: ["#deploy", "Deploy fleet"], seal: ["#roll", "Seal orders"], awaitingOrders: ["#awaitingOrders", "Awaiting orders"],
    continueRemaining: ["#continueRemaining", "Continue remaining"], fleetBuilder: ["#fleetBuilder .assembly-field,#fleetCard", "Fleet builder"],
    budget: [".budget-readout,#budget", "Budget"], flightToolbar: ["#flightToolbar,#missionToolbar,#flightSummaryBar,#mission", "Flight"],
    sensorAim: ['#sensorTab,[data-subtab="sensor"],#sensorMode,#systemSettings > summary', "Sensor aim"],
    captainProgram: ["#captainTab,#captainPreset,#captainPosture,#damagePolicy > summary", "Captain program"],
    layers: ["#layerStack", "Layers"], contacts: ["#contactSummary,#contactBands,#objectiveInstrument", "Contacts"],
    timeScrubber: [".time-scrubber", "Time scrubber"], objectives: ["#objectiveInstrument,#relicSummary", "Objectives"],
    menu: ["#setupOptions > summary", "Menu"], help: ["[data-glossary]", "Help"], adjutant: ["#adjutantBar", "Adjutant"],
    tutorialCard: ["#tutorialCard", "Ember Watch"], weapons: ["#weaponsPosture,#systemSettings > summary", "Weapons"],
    strike: ["#planStrike,#missionToolbar", "Strike"], gateway: ["#gateway,#layerStack", "Gateway"],
  };
  function bridgeRoot(value) {
    try {
      const url = new URL(value);
      if (!["http:", "https:"].includes(url.protocol) || !["127.0.0.1", "localhost"].includes(url.hostname) ||
          url.username || url.password || url.search || url.hash || url.pathname !== "/") return null;
      return url.origin;
    } catch { return null; }
  }
  function pingControl(key, label, selector) {
    const target = Object.hasOwn(targets, key) && targets[key];
    if (!selector && !target) return null;
    const name = String(label || target?.[1] || "").slice(0, 120);
    const selectors = (selector || target[0]).split(",");
    const find = () => selectors.flatMap(sel => [...document.querySelectorAll(sel)]).find(el => {
      const rect = el.getBoundingClientRect();
      return rect.width && rect.height && rect.right > 0 && rect.bottom > 0 &&
        rect.left < innerWidth && rect.top < innerHeight && getComputedStyle(el).visibility === "visible";
    });
    const el = find();
    if (!el) return null;
    let node = el, frame, timeout;
    const mark = document.createElement("div");
    mark.className = "adjutant-control-ping"; mark.setAttribute("aria-hidden", "true");
    const tag = document.createElement("span"); tag.textContent = name; mark.append(tag);
    const end = () => {
      cancelAnimationFrame(frame); clearTimeout(timeout);
      const another = Array.from(document.querySelectorAll(".adjutant-control-ping")).some(other =>
        other !== mark && other.pingTarget === node);
      if (!another) node.classList.remove("adjutant-ping-target");
      document.removeEventListener("click", click, true); mark.remove();
    };
    const click = event => { if (node.contains(event.target)) end(); };
    const place = () => {
      const next = find();
      if (!next) { end(); return; }
      if (next !== node) { node.classList.remove("adjutant-ping-target"); node = next; }
      node.classList.add("adjutant-ping-target"); mark.pingTarget = node;
      const rect = node.getBoundingClientRect();
      const x = Math.max(2, rect.left - 2), y = Math.max(2, rect.top - 2);
      Object.assign(mark.style, { left: `${x}px`, top: `${y}px`, width: `${Math.min(innerWidth - x - 2, rect.right + 4 - x)}px`,
        height: `${Math.min(innerHeight - y - 2, rect.bottom + 4 - y)}px` });
      mark.classList.toggle("tag-above", rect.bottom > innerHeight - 30);
      mark.classList.toggle("tag-right", rect.left > innerWidth - 240);
      frame = requestAnimationFrame(place);
    };
    document.body.append(mark);
    document.addEventListener("click", click, true);
    timeout = setTimeout(end, 6000);
    place();
    return { name, stop: end };
  }

  function attach(host) {
    const dock = document.getElementById("adjutantDock");
    if (!dock) return null;
    dock.innerHTML = `
      <div id="adjutantTicker" aria-hidden="true"></div>
      <div id="adjutantPanel" role="region" aria-label="Adjutant" hidden>
        <header><h2>ADJUTANT</h2><output id="adjutantStatus">VOICE ONLY</output>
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
          <div class="adjutant-setting-row"><label for="adjutantVolume">Volume</label>
            <input id="adjutantVolume" type="range" min="0" max="1" step=".05" data-pref="volume"></div>
          <details><summary>Local bridge</summary>
            <label class="adjutant-setting-row">Bridge URL<input type="url" data-pref="bridgeUrl" placeholder="http://127.0.0.1:8790" autocomplete="off"></label>
            <label class="adjutant-setting-row">Bridge token<input type="password" data-pref="bridgeToken" autocomplete="off"></label>
            <button type="button" id="adjutantTestBridge">Test bridge</button>
          </details>
        </div>
        <div id="adjutantLog" role="log" aria-live="polite" aria-label="Transmissions" tabindex="0"></div>
        <form id="adjutantComposer">
          <input id="adjutantInput" aria-label="Ask Adjutant" type="text" maxlength="4000" autocomplete="off" placeholder="Ask Adjutant…">
          ${button("adjutantVision", "Share tactical map with Adjutant", "eye", 'aria-pressed="true"')}
          ${button("adjutantPanelMic", "Microphone (V)", "mic", 'aria-keyshortcuts="V" aria-pressed="false"')}
          <button type="submit" class="adjutant-icon" aria-label="Send to Adjutant" title="Send to Adjutant">${icon("send")}</button>
        </form>
      </div>
      <output id="adjutantNotice" role="status" hidden></output>
      <div id="adjutantBar">
        <button type="button" id="adjutantToggle" aria-expanded="false" aria-controls="adjutantPanel">${icon("wave")}ADJUTANT</button>
        ${button("adjutantMic", "Microphone (V)", "mic", 'aria-keyshortcuts="V" aria-pressed="false"')}
        ${button("adjutantMute", "Mute and stop speech", "sound", 'aria-pressed="false"')}
        <button type="button" id="adjutantBriefing" hidden>${icon("play")}Briefing</button>
      </div>`;
    const $ = id => document.getElementById(`adjutant${id}`);
    const panel = $("Panel"), settings = $("Settings"), log = $("Log"), input = $("Input");
    const voiceOptions = document.getElementById("voiceSettingsOptions");
    const collapseKey = "cbeams-adjutant-collapsed";
    let collapsed = false;
    try { collapsed = sessionStorage.getItem(collapseKey) === "1"; } catch {}
    const voice = window.CbeamsAdjutantVoice.create({ basePath: host.basePath, transport: () => {
      if (!connection?.ttsAvailable) return null;
      return { ttsAvailable: true, endpoint: connection.root + "/api/adjutant/tts",
        token: connection.bridge ? connection.token : host.getCredentials()?.token, matchId: host.getCredentials()?.matchId };
    }, onSpeaking: job => { speaking = job; updateTicker(); } });
    let connection, checking, request, speaking, interim = "", listening = false, heldKey = false, blockedClip, matchKey;
    let noticeTimer, resetTimer;
    const intros = new Set(), pings = new Set(), introStorage = "cbeams-adjutant-briefings";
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
    function reserveRail() {
      if (document.body.dataset.phase !== "deployment") return;
      const ticker = $("Ticker"), gap = panel.hidden && ticker.classList.contains("active") ? ticker.offsetHeight + 5 : 0;
      document.body.style.setProperty("--adjutant-rail-reserve", `${Math.max(70, dock.offsetHeight + 44 + gap)}px`);
    }
    function updateTicker() {
      const text = interim || (speaking?.text ? `${speaking.shipName || "ADJUTANT"} · ${speaking.text}` : "");
      const ticker = $("Ticker"), changed = ticker.classList.contains("active") !== !!text;
      ticker.textContent = text; ticker.classList.toggle("active", !!text);
      if (changed) reserveRail();
      dock.classList.toggle("is-transmitting", !!speaking || listening);
    }
    function expand(open, { focus = false } = {}) {
      panel.hidden = !open; $("Toggle").setAttribute("aria-expanded", String(open));
      reserveRail();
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
      $("Vision").setAttribute("aria-pressed", String(prefs.screenVision));
      const label = prefs.muted ? "Unmute speech" : "Mute and stop speech";
      $("Mute").innerHTML = icon(prefs.muted ? "mute" : "sound");
      $("Mute").setAttribute("aria-pressed", String(prefs.muted));
      $("Mute").setAttribute("aria-label", label); $("Mute").title = label;
    }
    function setStatus(candidate, reason) {
      const status = $("Status");
      status.textContent = candidate?.available ? candidate.bridge ? "BRIDGE" : "ONLINE" : "VOICE ONLY";
      status.title = reason || candidate?.reason || status.textContent;
      status.dataset.online = String(!!candidate?.available);
    }
    const headers = token => token ? { Authorization: `Bearer ${token}` } : {};
    async function read(res) {
      const data = await res.json();
      if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : data.message || `Request failed (${res.status}).`);
      return data;
    }
    async function check(test = false) {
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
          candidate = local.available || local.ttsAvailable || !bridge ? local : bridge;
        } catch { reason ||= "Adjutant status is unavailable."; }
      }
      if (controller.signal.aborted) return;
      connection = candidate; setStatus(candidate, reason);
      if (test) notice(candidate?.available ? "Bridge online." : candidate?.reason || reason || "Bridge unavailable.");
    }

    function append(text, { role = "adjutant", shipId, shipName, clipId, spokenText = text } = {}, chips = []) {
      const message = { text: spokenText, role, shipId, shipName, clipId };
      const pinned = log.scrollHeight - log.scrollTop - log.clientHeight < 28;
      const item = document.createElement("article");
      item.dataset.role = role;
      const tag = document.createElement("strong");
      tag.textContent = role === "admiral" ? "ADMIRAL" : role === "captain" ? shipName || "CAPTAIN" : "ADJUTANT";
      item.append(tag);
      if (role !== "admiral" && (spokenText || clipId)) {
        const replay = document.createElement("button");
        replay.type = "button"; replay.className = "adjutant-icon";
        replay.setAttribute("aria-label", `Replay ${tag.textContent} transmission`);
        replay.title = "Replay transmission"; replay.innerHTML = icon("play");
        replay.onclick = () => { voice.stop(); play(message, true); };
        item.append(replay);
      }
      const body = document.createElement("p"); body.textContent = text; item.append(body);
      if (chips.length) {
        const tray = document.createElement("ul"); tray.className = "adjutant-action-chips";
        for (const chip of chips) { const el = document.createElement("li"); el.textContent = chip; tray.append(el); }
        item.append(tray);
      }
      log.append(item);
      while (log.children.length > 100) log.firstElementChild.remove();
      if (pinned) log.scrollTop = log.scrollHeight;
      return message;
    }
    async function play(message, manual = false) {
      const scope = matchKey, result = await voice.speak(message);
      if (scope !== matchKey) return;
      if (message.clipId && result.blocked) {
        blockedClip = message.clipId; $("Briefing").hidden = false;
        $("Briefing").title = "Play briefing";
      } else if (message.clipId && blockedClip === message.clipId && !result.stopped && !result.muted && !result.unavailable) {
        blockedClip = null; $("Briefing").hidden = true;
      }
      if (manual && !message.clipId && (result.blocked || result.unavailable || result.muted))
        notice(result.muted ? "Unmute speech to replay this transmission." : "Speech is unavailable in this browser.");
    }
    function captain({ shipId, shipName, line }) {
      if (!shipName || !line) return;
      const message = append(line, { role: "captain", shipId, shipName });
      const prefs = voice.settings();
      if (prefs.autoSpeak && prefs.captainVoices) play(message);
    }
    function ping(key, label, selector) {
      const target = pingControl(key, label, selector);
      if (!target) return null;
      pings.add(target); setTimeout(() => pings.delete(target), 6100);
      return target.name;
    }
    function onView({ matchId, side, intro, captainLines = [] }) {
      const key = `${matchId}:${side}`;
      if (matchKey !== key) {
        expand(!collapsed, { focus: false });
        matchKey = key; request?.abort(); request = null; voice.stop(); voice.stopListening({ discard: true });
        heldKey = false; interim = ""; microphoneState("idle");
        pings.forEach(p => p.stop()); pings.clear();
        intros.clear();
        log.replaceChildren(); input.value = ""; blockedClip = null; $("Briefing").hidden = true; notice("");
        $("Composer").removeAttribute("aria-busy"); clearTimeout(resetTimer); resetTimer = null;
      }
      if (intro && !intros.has(intro)) {
        intros.add(intro);
        voice.clip(intro).then(row => {
          if (matchKey !== key || !row?.text) return;
          const message = append(row.text, { clipId: intro });
          const entry = `${key}:${intro}`;
          if (introHistory.includes(entry)) return;
          introHistory = [...introHistory.slice(-31), entry];
          try { sessionStorage.setItem(introStorage, JSON.stringify(introHistory)); } catch {}
          if (voice.settings().autoIntro) play(message);
        });
      }
      captainLines.forEach(captain);
    }

    async function relay(kind, message) {
      const credentials = host.getCredentials(), route = connection;
      if (!credentials?.matchId || !route?.available) {
        notice(route?.reason || "Adjutant is unavailable. Check the connection in Settings."); return;
      }
      if (request) { notice("A transmission is already in progress."); return; }
      const controller = request = new AbortController();
      $("Composer").setAttribute("aria-busy", "true");
      const { matchId, token, serverUrl } = credentials;
      const endpoint = route.bridge ? `/api/adjutant/${kind}` : `/api/system/matches/${matchId}/adjutant/${kind}`;
      try {
        const snapshot = kind === "chat" ? host.snapshot() : null;
        const body = route.bridge ? { serverUrl, playerToken: token, matchId } : {};
        if (message) {
          append(message, { role: "admiral" }); input.value = "";
          Object.assign(body, { message, uiContext: snapshot.uiContext });
          if (voice.settings().screenVision) {
            const screenshot = host.captureScreen();
            if (screenshot) body.screenshot = screenshot;
          }
        }
        const result = await read(await fetch(route.root + endpoint, { method: "POST", redirect: "error",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(kind === "chat" ? 180000 : 20000)]),
          headers: { "Content-Type": "application/json", ...headers(route.bridge ? route.token : token) },
          body: JSON.stringify(body) }));
        if (request !== controller || controller.signal.aborted) return;
        if (kind === "reset") { log.replaceChildren(); voice.stop(); notice("Conversation reset."); return; }
        if (result.status !== "ok") throw new Error(result.error || "Adjutant did not complete the transmission.");
        const actions = result.uiActions || [];
        const chips = await host.executeActions(actions, snapshot, message);
        if (request !== controller || controller.signal.aborted) return;
        const reply = typeof result.reply === "string" ? result.reply : "";
        if (reply || chips.length) {
          const entry = append(reply, { spokenText: result.spokenText ?? reply }, chips);
          if (entry.text && voice.settings().autoSpeak && !listening) play(entry);
        }
        const lines = Array.isArray(result.captainLines) ? result.captainLines : [];
        for (const row of lines.slice(0, 3)) {
          const shipName = host.shipName(row.shipId);
          if (shipName && typeof row.line === "string") captain({ shipId: row.shipId, shipName, line: row.line });
        }
      } catch (error) {
        if (!controller.signal.aborted)
          notice(error.name === "TimeoutError" ? "The transmission timed out. Try again." : String(error.message).slice(0, 220));
      } finally {
        if (request === controller) { request = null; $("Composer").removeAttribute("aria-busy"); }
      }
    }
    function submit(text) {
      const message = text.trim().slice(0, 4000);
      if (message) relay("chat", message);
    }
    function coach(matchId, { clipId, caption }, announce) {
      if (matchKey !== `${matchId}:a`) return false;
      const message = append(caption, { clipId });
      if (announce && voice.settings().autoIntro) play(message);
      return true;
    }
    function microphoneState(status) {
      listening = ["starting", "listening"].includes(status);
      for (const mic of [$("Mic"), $("PanelMic")]) mic.setAttribute("aria-pressed", String(listening));
      updateTicker();
      if (status === "listening") notice("");
      const errors = { "not-allowed": "Microphone access denied. Allow it in your browser or type a message.",
        "service-not-allowed": "Speech recognition is blocked by this browser.",
        "no-speech": "No speech detected.", "audio-capture": "No microphone was detected.",
        network: "Speech recognition could not connect.", unsupported: "Speech recognition is not supported.",
        unavailable: "The microphone is unavailable." };
      if (Object.hasOwn(errors, status)) notice(errors[status]);
    }
    const startMic = () => voice.startListening({ onState: microphoneState, onFinal: submit,
      onInterim: text => { interim = text; updateTicker(); } });
    for (const mic of [$("Mic"), $("PanelMic")]) {
      if (!voice.sttSupported) {
        mic.setAttribute("aria-disabled", "true");
        mic.title = "Speech recognition is not supported. Type in the Adjutant panel.";
        mic.setAttribute("aria-description", mic.title);
      }
      mic.onclick = () => { if (voice.sttSupported) listening ? voice.stopListening() : startMic(); };
    }
    $("Toggle").onclick = () => togglePanel(panel.hidden);
    $("Collapse").onclick = () => togglePanel(false);
    $("SettingsToggle").onclick = () => {
      settings.hidden = !settings.hidden; $("SettingsToggle").setAttribute("aria-expanded", String(!settings.hidden));
    };
    $("Reset").onclick = () => {
      if (resetTimer) { clearTimeout(resetTimer); resetTimer = null; relay("reset"); return; }
      notice("Press Reset conversation again to confirm.");
      resetTimer = setTimeout(() => { resetTimer = null; }, 5000);
    };
    $("Briefing").onclick = () => {
      if (!blockedClip) return;
      if (voice.settings().muted || !voice.settings().volume) { notice("Unmute speech to play the briefing."); return; }
      voice.stop(); play({ clipId: blockedClip }, true);
    };
    $("Mute").onclick = () => { voice.settings({ muted: !voice.settings().muted }); syncPrefs(); };
    $("Vision").onclick = () => { voice.settings({ screenVision: !voice.settings().screenVision }); syncPrefs(); };
    $("TestVoice").onclick = () => {
      voice.stop(); play({ text: "Adjutant online. Standing by.", role: "adjutant", browserOnly: true }, true);
    };
    $("TestBridge").onclick = () => check(true);
    $("Composer").onsubmit = e => { e.preventDefault(); submit(input.value); };
    function changePreference(e) {
      const el = e.target, key = el.dataset.pref;
      if (!key) return;
      voice.settings({ [key]: el.type === "checkbox" ? el.checked : el.type === "range" ? el.valueAsNumber : el.value.trim() });
      if (key === "bridgeUrl" || key === "bridgeToken") { connection = null; check(); }
      syncPrefs();
    }
    settings.onchange = changePreference;
    voiceOptions?.addEventListener("change", changePreference);
    function hotkey(e) {
      if (e.key === "Escape") {
        if (!e.repeat && (voice.isSpeaking() || listening || dock.contains(e.target))) {
          voice.stop();
          if (listening) { voice.stopListening({ discard: true }); heldKey = false; interim = ""; microphoneState("idle"); }
          if (!panel.hidden && panel.contains(e.target)) {
            e.preventDefault(); e.stopImmediatePropagation(); togglePanel(false);
          }
        }
        return;
      }
      if (e.key.toLowerCase() !== "v" || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.repeat || !voice.sttSupported ||
          dock.hidden || e.target.closest?.("input,textarea,select,[contenteditable],dialog") || document.querySelector("dialog[open]")) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (!listening) heldKey = startMic();
    }
    document.addEventListener("keydown", hotkey, true);
    document.addEventListener("keyup", e => {
      if (e.key.toLowerCase() !== "v" || !heldKey) return;
      heldKey = false; e.preventDefault(); e.stopImmediatePropagation(); voice.stopListening();
    }, true);
    window.addEventListener("blur", () => { if (heldKey) { heldKey = false; voice.stopListening(); } });
    window.speechSynthesis?.addEventListener("voiceschanged", fillVoices);
    new ResizeObserver(reserveRail).observe(dock);
    fillVoices(); syncPrefs(); check();
    return { onView, ping, coach, ask: text => { expand(true); submit(text); }, playPingTone: voice.playPingTone };
  }
  window.CbeamsAdjutantUI = { attach };
})();

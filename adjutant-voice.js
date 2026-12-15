"use strict";
(() => {
  const key = "cbeams-adjutant-prefs";
  const defaults = { autoSpeak: true, captainVoices: true, autoIntro: true, screenVision: true,
    volume: .85, rate: 1.04, voiceName: "", liveVoice: "marin", bridgeUrl: "", bridgeToken: "", muted: false };
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const preferred = /sonia|aria|jenny|ava|zoe|serena|karen|samantha|google uk english female/i;
  const premium = /neural|premium|enhanced|natural/i;
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const synth = window.speechSynthesis;
  const voices = () => synth?.getVoices() || [];
  const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
  function chunks(text) {
    text = text.trim();
    if (!text || text.length <= 360) return text ? [text] : [];
    const result = [];
    let pending = "";
    for (const { segment } of sentences.segment(text)) {
      const sentence = segment.trim();
      const joined = pending ? `${pending} ${sentence}` : sentence;
      if (joined.length <= 400) { pending = joined; continue; }
      if (pending) result.push(pending);
      pending = "";
      for (const word of sentence.split(/\s+/u)) {
        if (pending.length && pending.length + word.length + 1 > 400) {
          result.push(pending);
          pending = "";
        }
        pending = pending ? `${pending} ${word}` : word;
      }
    }
    if (pending) result.push(pending);
    return result;
  }
  function wait(ms, signal) {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const timer = setTimeout(() => { signal.removeEventListener("abort", cancel); resolve(); }, ms);
      function cancel() { clearTimeout(timer); reject(signal.reason); }
      signal.addEventListener("abort", cancel, { once: true });
    });
  }
  function create({ basePath = "", transport = () => null, onSpeaking = () => {}, allowSpeech = () => true } = {}) {
    let prefs = { ...defaults };
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      for (const [name, fallback] of Object.entries(defaults))
        if (typeof saved?.[name] === typeof fallback) prefs[name] = saved[name];
    } catch {}
    prefs.volume = clamp(prefs.volume, 0, 1); prefs.rate = clamp(prefs.rate, .5, 2);
    const speechAllowed = (job = {}) => allowSpeech() && !prefs.muted && !!prefs.volume &&
      (job.manual || job.clipId || prefs.autoSpeak) && (job.role !== "captain" || prefs.captainVoices);
    function settings(patch) {
      if (patch) {
        Object.assign(prefs, patch);
        try { localStorage.setItem(key, JSON.stringify(prefs)); } catch {}
        if (prefs.muted || !prefs.volume || patch.autoSpeak === false) stop();
        else if (patch.captainVoices === false) {
          if (active?.job.role === "captain") active.controller.abort();
          stop({ autoCaptainOnly: true });
        }
      }
      return { ...prefs };
    }

    let audioContext;
    function tone(kind) {
      if (!allowSpeech() || prefs.muted || !prefs.volume) return;
      try {
        const Context = window.AudioContext || window.webkitAudioContext;
        if (!Context) return;
        audioContext ||= new Context();
        if (audioContext.state === "suspended") audioContext.resume().catch(() => {});
        if (audioContext.state !== "running") return;
        const frequencies = kind === "captain" ? [1180] : kind === "ping" ? [830] : [660, 990];
        const start = audioContext.currentTime, length = kind === "adjutant" ? .13 : .07;
        for (const frequency of frequencies) {
          const osc = audioContext.createOscillator(), gain = audioContext.createGain();
          osc.frequency.value = frequency;
          if (kind !== "adjutant") osc.frequency.exponentialRampToValueAtTime(kind === "captain" ? 880 : 700, start + length);
          gain.gain.setValueAtTime(.0001, start);
          gain.gain.exponentialRampToValueAtTime(prefs.volume * .024, start + .008);
          gain.gain.exponentialRampToValueAtTime(.0001, start + length);
          osc.connect(gain); gain.connect(audioContext.destination);
          osc.start(start); osc.stop(start + length);
        }
      } catch {}
    }

    const root = `${basePath}/audio/adjutant`;
    let manifest, manifestRequest;
    async function clip(clipId, signal) {
      if (!manifest) {
        const load = async () => {
          const timeout = AbortSignal.timeout(10000);
          const buildId = window.CBEAMS_BUILD?.id;
          const res = await fetch(`${root}/manifest.json${buildId ? `?v=${encodeURIComponent(buildId)}` : ""}`,
            { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
          if (res.ok) manifest = await res.json();
        };
        if (signal) await load();
        else await (manifestRequest ||= load().catch(() => {}).finally(() => { manifestRequest = null; }));
      }
      return Object.hasOwn(manifest?.clips || {}, clipId) ? manifest.clips[clipId] : null;
    }
    const queue = [], captains = new Map(), captainChannels = 2, captainStaggerMs = 150;
    let active, captainSpeech;
    function reportSpeaking() {
      const current = entry => entry?.started && !entry.controller.signal.aborted;
      onSpeaking((current(active) ? active : [...captains.values()].find(current))?.job ?? null);
    }
    function stopPlaybackCaptains() {
      if (!captains.size) return;
      for (const { controller } of captains.values()) controller.abort();
      captains.clear();
      captainSpeech = null;
      reportSpeaking();
    }
    function stop({ autoCaptainOnly = false } = {}) {
      for (let i = queue.length - 1; i >= 0; i--) {
        if (!autoCaptainOnly || queue[i].job.autoCaptain) {
          const [entry] = queue.splice(i, 1);
          entry.controller.abort();
          entry.resolve({ stopped: true });
        }
      }
      if (!autoCaptainOnly || active?.job.autoCaptain) active?.controller.abort();
      stopPlaybackCaptains();
      reportSpeaking();
    }
    function playAudio(src, signal, started) {
      return new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const audio = new Audio(src);
        audio.volume = prefs.volume;
        function settle(error) {
          signal.removeEventListener("abort", cancel);
          audio.onplaying = audio.onended = audio.onerror = null;
          if (error) { audio.pause(); audio.removeAttribute("src"); reject(error); }
          else resolve();
        }
        function cancel() { settle(signal.reason); }
        signal.addEventListener("abort", cancel, { once: true });
        audio.onplaying = started;
        audio.onended = () => settle();
        audio.onerror = () => settle(new Error("Audio unavailable"));
        audio.play().catch(settle);
      });
    }
    function voiceFor({ role, shipId }) {
      const all = voices(), english = all.filter(v => /^en\b/i.test(v.lang));
      const pool = (english.length ? english : all).slice().sort((a, b) => {
        const score = v => Number(premium.test(v.name)) * 4 + Number(preferred.test(v.name)) * 2 + Number(v.default);
        return score(b) - score(a) || a.name.localeCompare(b.name);
      });
      const adjutant = all.find(v => v.name === prefs.voiceName) || pool[0];
      if (role !== "captain") return { voice: adjutant, pitch: 1.05, rate: prefs.rate };
      let hash = 2166136261;
      for (const ch of String(shipId || "")) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619);
      hash >>>= 0;
      const alternatives = pool.filter(v => v !== adjutant);
      return { voice: alternatives[hash % alternatives.length] || adjutant,
        pitch: .76 + ((hash >>> 8) % 17) * .014, rate: prefs.rate * (.91 + ((hash >>> 16) % 13) * .014) };
    }
    function browserSpeech(job, signal, started) {
      if (!speechAllowed(job)) return Promise.resolve({ muted: true });
      if (!synth || !window.SpeechSynthesisUtterance) return Promise.resolve({ unavailable: true });
      return new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const utterance = new SpeechSynthesisUtterance(job.text), { voice, pitch, rate } = voiceFor(job);
        if (voice) utterance.voice = voice;
        utterance.lang = voice?.lang || "en-US";
        Object.assign(utterance, { pitch, rate, volume: prefs.volume });
        function settle(error) {
          signal.removeEventListener("abort", cancel);
          utterance.onstart = utterance.onend = utterance.onerror = null;
          if (error) reject(error); else resolve({});
        }
        function cancel() { settle(signal.reason); synth.cancel(); }
        signal.addEventListener("abort", cancel, { once: true });
        utterance.onstart = () => { tone(job.role || "adjutant"); started(); };
        utterance.onend = () => settle();
        utterance.onerror = e => settle(Object.assign(new Error(e.error), {
          name: e.error === "not-allowed" ? "NotAllowedError" : "SpeechError",
        }));
        try { synth.speak(utterance); } catch (error) { settle(error); }
      });
    }
    function stagger(batch, signal) {
      signal.throwIfAborted();
      const now = performance.now(), start = Math.max(now, batch.nextStart);
      batch.nextStart = start + captainStaggerMs;
      if (start > now) return wait(start - now, signal);
    }
    async function fetchSpeech(tts, job, text, chime, signal) {
      for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        if (!speechAllowed(job)) throw new DOMException("Speech is disabled.", "AbortError");
        const res = await fetch(tts.endpoint, { method: "POST", redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
          headers: { "Content-Type": "application/json", ...(tts.token ? { Authorization: `Bearer ${tts.token}` } : {}) },
          body: JSON.stringify({ text, role: job.role, shipId: job.shipId, matchId: tts.matchId,
            ...(tts.serverUrl && { serverUrl: tts.serverUrl, playerToken: tts.playerToken }),
            ...(job.role === "adjutant" ? { chime } : {}) }) });
        if (res.ok && /^audio\/mpeg\b/i.test(res.headers.get("content-type"))) return res.blob();
        await res.body?.cancel();
        if (!attempt && (res.status === 429 || res.status === 503)) { await wait(400, signal); continue; }
        throw new Error("TTS unavailable");
      }
    }
    async function play({ job, controller: { signal }, tts, batch, lead, stream, firstAudio }, started) {
      if (!speechAllowed(job)) return { muted: true };
      if (job.clipId) {
        const row = await clip(job.clipId, signal);
        signal.throwIfAborted();
        if (!speechAllowed(job)) return { muted: true };
        if (!row || !/^[a-z0-9-]+\.mp3$/.test(row.file)) return { unavailable: true };
        job.text ||= row.text;
        await playAudio(`${root}/${row.file}${row.sha256 ? `?v=${encodeURIComponent(row.sha256.slice(0, 16))}` : ""}`,
          signal, started);
        return {};
      }
      if (tts?.ttsAvailable && tts.endpoint) {
        const loading = new AbortController(), fetchSignal = AbortSignal.any([signal, loading.signal]);
        const lines = stream ? null : job.role === "adjutant" ? chunks(job.text) : [job.text];
        let index = firstAudio ? 1 : 0, current;
        const prepare = async () => {
          const text = stream ? await stream.take() : lines[index];
          if (!text) return null;
          const part = index++;
          try { return { text, part, blob: await fetchSpeech(tts, job, text, part === 0, fetchSignal) }; }
          catch (error) { return { text, part, error }; }
        };
        try {
          let next = firstAudio ?? prepare();
          while ((current = await next)) {
            signal.throwIfAborted();
            if (!speechAllowed(job)) return { muted: true };
            if (current.error) throw current.error;
            if (batch) {
              const delay = stagger(batch, signal);
              if (delay) await delay;
            }
            if (!speechAllowed(job)) return { muted: true };
            const url = URL.createObjectURL(current.blob);
            try {
              if (stream) job.text = current.text;
              const playing = playAudio(url, signal, started);
              next = prepare();
              await playing;
            } finally { URL.revokeObjectURL(url); }
          }
          return {};
        } catch (error) {
          signal.throwIfAborted();
          if (error.name === "NotAllowedError" || stream) throw error;
          if (current) job = { ...job, text: lines.slice(current.part).join(" ") };
        } finally { loading.abort(); }
      }
      if (batch) {
        if (!lead || captainSpeech) return { unavailable: true };
        captainSpeech = signal;
        try { return await browserSpeech(job, signal, started); }
        finally { if (captainSpeech === signal) captainSpeech = null; }
      }
      return browserSpeech(job, signal, started);
    }
    async function run(entry) {
      const { job, controller: { signal } } = entry;
      try {
        return await play(entry, () => { if (!signal.aborted) { entry.started = true; reportSpeaking(); } });
      } catch (error) {
        return signal.aborted ? { stopped: true } :
          error.name === "NotAllowedError" ? { blocked: true, text: job.text } : { unavailable: true };
      }
    }
    function speakCaptains(jobs) {
      if (active || queue.length || !speechAllowed({ role: "captain" })) return;
      const tts = transport(), limit = tts?.ttsAvailable && tts.endpoint ? captainChannels : 1;
      const batch = { nextStart: -Infinity };
      let lead = true;
      for (const job of jobs) {
        if (captains.size >= limit) break;
        if (captains.has(job.shipId)) continue;
        const entry = { job, tts, batch, lead, controller: new AbortController() };
        lead = false;
        captains.set(job.shipId, entry);
        run(entry).finally(() => {
          if (captains.get(job.shipId) !== entry) return;
          captains.delete(job.shipId);
          reportSpeaking();
        });
      }
    }
    async function drain() {
      if (active) return;
      while (queue.length) {
        const { resolve, ...entry } = queue.shift();
        stopPlaybackCaptains();
        active = entry;
        reportSpeaking();
        resolve(await run(active));
        active = null;
        reportSpeaking();
      }
    }
    function speak(job) {
      if (!speechAllowed(job)) return Promise.resolve({ muted: true });
      return enqueue({ job: { role: "adjutant", ...job }, controller: new AbortController(),
        tts: !job.clipId && !job.browserOnly && transport() });
    }
    function enqueue(entry) {
      return new Promise(resolve => { queue.push({ ...entry, resolve }); void drain(); });
    }
    function streamSpeech() {
      if (!speechAllowed()) return null;
      const tts = transport();
      if (!tts?.ttsAvailable || !tts.endpoint) return null;
      const controller = new AbortController(), { signal } = controller;
      const pending = [], job = { role: "adjutant", text: "" };
      let raw = "", sent = 0, wake, queued = false, ended = false;
      const stream = { take() {
        if (pending.length) return pending.shift();
        if (ended || signal.aborted) return null;
        return new Promise(resolve => { wake = resolve; });
      } };
      function supply(text) {
        if (!speechAllowed(job)) { controller.abort(); return; }
        for (const line of chunks(text)) {
          if (wake) { const take = wake; wake = null; take(line); }
          else pending.push(line);
        }
        if (!queued && pending.length) {
          queued = true;
          const first = pending.shift();
          const firstAudio = fetchSpeech(tts, job, first, true, signal)
            .then(blob => ({ text: first, blob }), error => ({ text: first, error }));
          void enqueue({ job, tts, controller, stream, firstAudio }).then(result => {
            if (result.blocked || result.unavailable) controller.abort();
          });
        }
      }
      signal.addEventListener("abort", () => { pending.length = 0; wake?.(null); wake = null; }, { once: true });
      return {
        append(delta) {
          if (signal.aborted || ended) return;
          raw = (raw + delta).slice(0, 6000);
          for (const { segment } of sentences.segment(raw.slice(sent))) {
            if (!segment.trim()) { sent += segment.length; continue; }
            if (!/[.!?]["'”’)\]]*\s+$/u.test(segment)) break;
            supply(segment);
            sent += segment.length;
          }
        },
        finish(reply = "", spokenText = "") {
          if (signal.aborted || ended) return;
          const prefix = raw.slice(0, sent).trim(), final = reply.trim();
          if (!prefix) supply(spokenText);
          else if (final.startsWith(prefix)) supply(final.slice(prefix.length));
          else supply(raw.slice(sent));
          ended = true;
          wake?.(null); wake = null;
        },
        stop() {
          controller.abort();
          const index = queue.findIndex(entry => entry.controller === controller);
          if (index >= 0) queue.splice(index, 1)[0].resolve({ stopped: true });
        },
      };
    }
    const playClip = clipId => speak({ clipId });

    let recognition;
    function startListening({ onInterim, onFinal, onState } = {}) {
      if (!Recognition) { onState?.("unsupported"); return false; }
      if (recognition) return false;
      const speech = recognition = new Recognition();
      speech.lang = "en-US"; speech.interimResults = true; speech.continuous = true;
      let final = "", error;
      speech.onstart = () => { if (recognition === speech) onState?.("listening"); };
      speech.onspeechstart = () => { if (recognition === speech) stop(); };
      speech.onresult = e => {
        if (recognition !== speech) return;
        stop();
        let pending = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const row = e.results[i], text = row[0].transcript;
          if (row.isFinal) final += `${text} `; else pending += text;
        }
        onInterim?.(`${final}${pending}`.trim());
      };
      speech.onerror = e => { if (recognition === speech) { error = e.error; onState?.(error); } };
      speech.onend = () => {
        if (recognition !== speech) return;
        recognition = null;
        onInterim?.("");
        if (final.trim() && !error) onFinal?.(final.trim());
        onState?.(error || (final.trim() ? "idle" : "no-speech"));
      };
      try { onState?.("starting"); speech.start(); return true; }
      catch (e) { recognition = null; onState?.(e.name === "NotAllowedError" ? "not-allowed" : "unavailable"); return false; }
    }
    function stopListening({ discard = false } = {}) {
      if (!recognition) return;
      try {
        if (discard) { const speech = recognition; recognition = null; speech.abort(); }
        else recognition.stop();
      } catch {}
    }
    return { settings, speechAllowed, clip, playClip, speak, streamSpeech, speakCaptains, stop, stopPlaybackCaptains,
      isSpeaking: () => !!active || !!captains.size, playPingTone: () => tone("ping"),
      startListening, stopListening, sttSupported: !!Recognition };
  }
  window.CbeamsAdjutantVoice = { create, voices, sttSupported: !!Recognition };
})();

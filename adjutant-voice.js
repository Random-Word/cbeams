"use strict";
(() => {
  const key = "cbeams-adjutant-prefs";
  const defaults = { autoSpeak: true, captainVoices: true, autoIntro: true, screenVision: true,
    volume: .85, rate: 1.04, voiceName: "", bridgeUrl: "", bridgeToken: "", muted: false };
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const preferred = /sonia|aria|jenny|ava|zoe|serena|karen|samantha|google uk english female/i;
  const premium = /neural|premium|enhanced|natural/i;
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const synth = window.speechSynthesis;
  const voices = () => synth?.getVoices() || [];
  function create({ basePath = "", transport = () => null, onSpeaking = () => {} } = {}) {
    let prefs = { ...defaults };
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      for (const [name, fallback] of Object.entries(defaults))
        if (typeof saved?.[name] === typeof fallback) prefs[name] = saved[name];
    } catch {}
    prefs.volume = clamp(prefs.volume, 0, 1); prefs.rate = clamp(prefs.rate, .5, 2);
    function settings(patch) {
      if (patch) {
        Object.assign(prefs, patch);
        try { localStorage.setItem(key, JSON.stringify(prefs)); } catch {}
        if (prefs.muted || !prefs.volume) stop();
      }
      return { ...prefs };
    }

    let audioContext;
    function tone(kind) {
      if (prefs.muted || !prefs.volume) return;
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
          const res = await fetch(`${root}/manifest.json`, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
          if (res.ok) manifest = await res.json();
        };
        if (signal) await load();
        else await (manifestRequest ||= load().catch(() => {}).finally(() => { manifestRequest = null; }));
      }
      return Object.hasOwn(manifest?.clips || {}, clipId) ? manifest.clips[clipId] : null;
    }
    const queue = [];
    let active;
    function stop() {
      queue.splice(0).forEach(job => job.resolve({ stopped: true }));
      active?.abort();
      onSpeaking(null);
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
    async function play(job, signal) {
      const started = () => { if (!signal.aborted) onSpeaking(job); };
      if (job.clipId) {
        const row = await clip(job.clipId, signal);
        signal.throwIfAborted();
        if (!row || !/^[a-z0-9-]+\.mp3$/.test(row.file)) return { unavailable: true };
        job.text ||= row.text;
        await playAudio(`${root}/${row.file}`, signal, started);
        return {};
      }
      const tts = !job.browserOnly && transport();
      if (tts?.ttsAvailable && tts.endpoint) {
        let url;
        try {
          const timeout = AbortSignal.timeout(12000);
          const res = await fetch(tts.endpoint, { method: "POST", redirect: "error", signal: AbortSignal.any([signal, timeout]),
            headers: { "Content-Type": "application/json", ...(tts.token ? { Authorization: `Bearer ${tts.token}` } : {}) },
            body: JSON.stringify({ text: job.text, role: job.role, shipId: job.shipId, matchId: tts.matchId }) });
          if (!res.ok || !/^audio\/mpeg\b/i.test(res.headers.get("content-type"))) throw new Error("TTS unavailable");
          url = URL.createObjectURL(await res.blob());
          await playAudio(url, signal, started);
          return {};
        } catch { signal.throwIfAborted(); }
        finally { if (url) URL.revokeObjectURL(url); }
      }
      return browserSpeech(job, signal, started);
    }
    async function drain() {
      if (active) return;
      while (queue.length) {
        const { job, resolve } = queue.shift(), controller = active = new AbortController();
        try { resolve(await play(job, controller.signal)); }
        catch (error) {
          resolve(controller.signal.aborted ? { stopped: true } :
            error.name === "NotAllowedError" ? { blocked: true, text: job.text } : { unavailable: true });
        } finally { active = null; onSpeaking(null); }
      }
    }
    function speak(job) {
      if (prefs.muted || !prefs.volume) return Promise.resolve({ muted: true });
      return new Promise(resolve => { queue.push({ job: { role: "adjutant", ...job }, resolve }); drain(); });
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
    return { settings, clip, playClip, speak, stop, isSpeaking: () => !!active, playPingTone: () => tone("ping"),
      startListening, stopListening, sttSupported: !!Recognition };
  }
  window.CbeamsAdjutantVoice = { create, voices, sttSupported: !!Recognition };
})();

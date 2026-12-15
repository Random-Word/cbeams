"use strict";
(() => {
  const voices = Object.freeze(["marin", "cedar", "sage", "coral", "alloy", "shimmer", "verse", "ash", "ballad", "echo",
    "halo", "vesper", "gleam", "meridian", "pearl", "willow", "stone"]);
  const fallback = "I could not complete that request from the ship systems.";
  const clean = text => typeof text === "string" ? text.replace(/[\x00-\x1f\x7f\s]+/g, " ").trim() : "";
  const speech = (text, limit) => {
    const plain = clean(text).replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*`]/g, "").trim().slice(0, limit);
    // UTF-8 bytes are a conservative upper bound on the number of tokens.
    const { read } = new TextEncoder().encodeInto(plain, new Uint8Array(500));
    const clipped = plain.slice(0, read);
    return read < plain.length ? clipped.replace(/\s+\S*$/, "").trim() : clipped;
  };
  const deferred = () => {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
  };

  function gatherICE(peer, signal) {
    const { promise, resolve } = deferred();
    let first;
    const finish = () => {
      clearTimeout(first); clearTimeout(limit);
      signal.removeEventListener("abort", finish);
      peer.removeEventListener("icecandidate", candidate);
      peer.removeEventListener("icegatheringstatechange", check);
      resolve();
    };
    const check = () => { if (peer.iceGatheringState === "complete") finish(); };
    const candidate = event => {
      if (!event.candidate) finish();
      else first ??= setTimeout(finish, 2500);
    };
    const limit = setTimeout(finish, 10000);
    peer.addEventListener("icecandidate", candidate);
    peer.addEventListener("icegatheringstatechange", check);
    signal.addEventListener("abort", finish, { once: true });
    return { promise, check };
  }

  function create({ fetchSession, delegate, interruptDelegate = () => {}, onState = () => {},
    onTranscript = () => {}, onCommentary = () => {}, onError = () => {}, getVolume = () => 1,
    isMuted = () => false, delegationDebounceMs = 150, idleTimeoutMs = 120_000, isBusy = () => false,
    environment = typeof window !== "undefined" ? window : globalThis }) {
    let state = "idle", current, micMuted = false, eventId = 0;
    let volume = getVolume(), outputMuted = isMuted();
    const transition = (next, details) => { state = next; onState(next, details); };
    const transmitting = connection => current === connection && !connection.abort.signal.aborted;
    function touchActivity(connection = current) {
      if (!connection || state !== "live" || !transmitting(connection)) return;
      clearTimeout(connection.idleTimer);
      if (connection.delegation || !Number.isFinite(idleTimeoutMs) || idleTimeoutMs <= 0) return;
      const expire = () => {
        if (!transmitting(connection) || state !== "live") return;
        if (connection.delegation || isBusy()) connection.idleTimer = setTimeout(expire, idleTimeoutMs);
        else void stop({ reason: "idle" });
      };
      connection.idleTimer = setTimeout(expire, idleTimeoutMs);
    }
    function send(connection, type, fields, identified = true) {
      if (connection?.channel?.readyState !== "open") return false;
      try {
        connection.channel.send(JSON.stringify({ type, ...(identified && { event_id: `cbeams-${++eventId}` }), ...fields }));
        return true;
      } catch { return false; }
    }
    function mic(connection) {
      for (const track of connection?.stream?.getAudioTracks() || []) track.enabled = !micMuted;
    }
    function output(connection) {
      if (!connection?.audio) return;
      connection.audio.volume = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
      connection.audio.muted = !!outputMuted;
    }
    function releaseAudio(connection) {
      for (const track of connection.stream?.getTracks() || []) track.stop();
      connection.stream = null;
      if (connection.audio) {
        connection.audio.pause();
        connection.audio.srcObject = null;
        connection.audio = null;
      }
    }
    function cancelDelegation(connection) {
      clearTimeout(connection.delegationTimer);
      const task = connection.delegation;
      connection.delegation = null;
      if (!task) return connection.interrupting;
      task.abort.abort();
      if (task.running) {
        try { connection.interrupting = Promise.resolve(interruptDelegate(task.id)).catch(() => {}); }
        catch {}
      }
      return connection.interrupting;
    }
    function finish(connection, details) {
      if (current !== connection) return;
      current = null;
      connection.abort.abort();
      cancelDelegation(connection);
      clearTimeout(connection.startTimer);
      clearTimeout(connection.closeTimer);
      clearTimeout(connection.idleTimer);
      connection.started.resolve(false);
      releaseAudio(connection);
      connection.channel?.close();
      connection.peer?.close();
      connection.closed.resolve();
      transition("idle", connection.stopReason ? { ...details, reason: connection.stopReason } : details);
    }
    function fail(connection, error) {
      if (!transmitting(connection)) return;
      send(connection, "session.close", {}, false);
      finish(connection);
      onError(error);
    }
    function commentary(connection, id, text) {
      const content = speech(text, 1200) || fallback;
      if (send(connection, "session.commentary.append", { delegation_id: id, content }))
        onCommentary({ delegationId: id, content });
    }
    function takeUtterance(connection, cutoff = Infinity) {
      const ready = [], future = [];
      for (const fragment of connection.input)
        (fragment.start_ms > cutoff ? future : ready).push(fragment);
      connection.input = future;
      const text = clean(ready.sort((a, b) => a.start_ms - b.start_ms).map(row => row.delta).join(""));
      if (text) connection.recentInput = text.slice(-4000);
      return text;
    }
    function newDelegation(connection, event) {
      const id = event.delegation?.id;
      if (state !== "live" || typeof id !== "string" || !id || connection.seen.has(id)) return;
      connection.seen.add(id);
      if (connection.seen.size > 64) connection.seen.delete(connection.seen.values().next().value);
      const offset = Number.isFinite(event.offset_ms) ? event.offset_ms : Infinity;
      // Do not join the abandoned utterance to a correction that arrived during the settle window.
      if (connection.delegation && !connection.delegation.running && Number.isFinite(connection.delegation.offset))
        takeUtterance(connection, connection.delegation.offset);
      const interrupted = cancelDelegation(connection);
      const task = connection.delegation = { id, offset, abort: new AbortController() };
      clearTimeout(connection.idleTimer);
      connection.delegationTimer = setTimeout(async () => {
        const latest = () => transmitting(connection) && connection.delegation === task && state === "live";
        const message = takeUtterance(connection, offset + delegationDebounceMs) || takeUtterance(connection);
        const tooLong = connection.inputOverflow || message.length > 4000;
        connection.inputOverflow = false;
        try {
          await interrupted;
          if (!latest()) return;
          if (tooLong) {
            commentary(connection, id, "That transmission was too long. Please send it in shorter parts.");
            return;
          }
          if (!message) {
            // A consumed utterance may inform the conversation but is never a second order.
            const recent = connection.recentInput;
            if (recent) send(connection, "session.thinking.append", { delegation_id: id,
              content: speech(`Previously heard, not a new order: ${recent.slice(-500)}`, 900) });
            commentary(connection, id, "I did not receive a new request clearly. Please repeat it.");
            return;
          }
          task.running = true;
          const result = await delegate({ delegationId: id, message, signal: task.abort.signal });
          if (latest()) commentary(connection, id, result?.status === "ok" ?
            result.spokenText || result.reply || fallback : fallback);
        } catch {
          if (latest()) commentary(connection, id, fallback);
        } finally {
          if (connection.delegation === task) {
            connection.delegation = null;
            touchActivity(connection);
          }
        }
      }, delegationDebounceMs);
    }
    function handle(connection, raw) {
      if (current !== connection) return;
      let event;
      try { event = JSON.parse(raw); } catch { return; }
      if (event?.type === "session.closed") { finish(connection, { usage: event.usage }); return; }
      if (!transmitting(connection)) return;
      switch (event?.type) {
        case "session.started":
          if (state !== "connecting") break;
          connection.started.resolve(true);
          if (connection.answered) enterLive(connection);
          break;
        case "session.input_transcript.delta":
        case "session.output_transcript.delta": {
          if (typeof event.delta !== "string" || !event.delta) break;
          touchActivity(connection);
          const input = event.type === "session.input_transcript.delta";
          const fragment = { delta: event.delta.slice(0, 4001), start_ms: event.start_ms, end_ms: event.end_ms };
          if (input) {
            if (connection.input.length >= 256) { connection.input.shift(); connection.inputOverflow = true; }
            connection.input.push(fragment);
          }
          onTranscript({ role: input ? "admiral" : "adjutant", ...fragment });
          break;
        }
        case "session.delegation.created": newDelegation(connection, event); break;
        case "error": {
          const code = typeof event.error?.code === "string" && /^[\w.-]{1,60}$/.test(event.error.code) ? event.error.code : null;
          const error = new Error(`Adjutant Live reported an error${code ? ` (${code})` : ""}.`);
          if (state === "connecting") fail(connection, error);
          else onError(error);
          break;
        }
      }
    }
    function enterLive(connection) {
      if (!transmitting(connection) || state !== "connecting") return;
      clearTimeout(connection.startTimer);
      transition("live", { model: connection.model });
      touchActivity(connection);
      if (micMuted) send(connection, "session.input_audio.mute");
      if (connection.thinking) send(connection, "session.thinking.append", connection.thinking);
      connection.thinking = null;
    }
    async function start({ voice, contextSummary, history } = {}) {
      if (state !== "idle") return false;
      const connection = current = { abort: new AbortController(), started: deferred(), closed: deferred(),
        input: [], seen: new Set() };
      const signal = connection.abort.signal;
      transition("connecting");
      try {
        const stream = await environment.navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        if (!transmitting(connection)) { stream.getTracks().forEach(track => track.stop()); return false; }
        connection.stream = stream;
        mic(connection);
        volume = getVolume(); outputMuted = isMuted();
        const audio = connection.audio = environment.document.createElement("audio");
        audio.autoplay = true;
        output(connection);
        const peer = connection.peer = new environment.RTCPeerConnection();
        for (const track of stream.getAudioTracks()) peer.addTrack(track, stream);
        peer.addEventListener("track", event => {
          if (!transmitting(connection)) return;
          audio.srcObject = event.streams[0] ?? new environment.MediaStream([event.track]);
          audio.play()?.catch(() => {
            if (transmitting(connection) && !audio.muted) onError(new Error("Browser blocked Live audio. Reconnect to restore speech."));
          });
        });
        const lost = () => fail(connection, new Error("The Adjutant Live link was lost."));
        peer.addEventListener("connectionstatechange", () => {
          if (["failed", "closed"].includes(peer.connectionState)) lost();
        });
        const channel = connection.channel = peer.createDataChannel("oai-events");
        channel.addEventListener("message", event => handle(connection, event.data));
        channel.addEventListener("close", lost);
        channel.addEventListener("error", lost);
        const offer = await peer.createOffer();
        if (!transmitting(connection)) return false;
        const ice = gatherICE(peer, signal);
        await peer.setLocalDescription(offer);
        ice.check();
        await ice.promise;
        if (!transmitting(connection)) return false;
        const { model, transport } = await fetchSession({ sdp: peer.localDescription.sdp, voice, contextSummary, history }, { signal });
        if (!transmitting(connection)) return false;
        connection.model = model;
        connection.startTimer = setTimeout(() => fail(connection, new Error("Adjutant Live did not start in time.")), 15000);
        await peer.setRemoteDescription({ type: "answer", sdp: transport.sdp });
        connection.answered = true;
        if (!await connection.started.promise || !transmitting(connection)) return false;
        enterLive(connection);
        return true;
      } catch (error) {
        fail(connection, error);
        return false;
      }
    }
    function stop({ immediate = false, reason } = {}) {
      const connection = current;
      if (!connection) return Promise.resolve();
      if (state !== "closing") {
        connection.stopReason = reason;
        connection.abort.abort();
        cancelDelegation(connection);
        clearTimeout(connection.startTimer);
        clearTimeout(connection.idleTimer);
        releaseAudio(connection);
        transition("closing");
        if (!send(connection, "session.close", {}, false)) immediate = true;
        if (!immediate && current === connection) connection.closeTimer = setTimeout(() => finish(connection), 4000);
      }
      if (immediate) finish(connection);
      return connection.closed.promise;
    }
    return { start, stop, touchActivity: () => touchActivity(), get state() { return state; },
      sendThinking(text, delegationId = null) {
        const content = speech(text, 900);
        if (!content || !current) return false;
        const fields = { delegation_id: delegationId, content };
        if (state === "connecting") { current.thinking = fields; return true; }
        return state === "live" && send(current, "session.thinking.append", fields);
      },
      setMicMuted(muted) {
        micMuted = !!muted;
        mic(current);
        if (state === "live") send(current, micMuted ? "session.input_audio.mute" : "session.input_audio.unmute");
      },
      setOutputAudio(values) {
        if (values.volume !== undefined) volume = values.volume;
        if (values.muted !== undefined) outputMuted = values.muted;
        output(current);
      },
    };
  }

  const api = { create, voices };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.CbeamsAdjutantLive = api;
})();

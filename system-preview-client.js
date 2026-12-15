"use strict";

(() => {
  function create({ workerUrl, load, fallback, WorkerClass = globalThis.Worker }) {
    let active, nextId = 0;
    const perspective = player => `${player?.matchId}:${player?.side}:${player?.token}`;
    const aborted = () => new DOMException("Planning preview superseded.", "AbortError");
    const check = (scope, signal) => {
      if (scope !== active || signal?.aborted) throw signal?.reason ?? aborted();
    };
    function stop(scope, error) {
      const channel = scope.channel;
      if (!channel) return;
      scope.channel = null;
      channel.worker.terminate();
      channel.pending?.reject(error);
    }
    function exchange(scope, channel, type, content, signal) {
      return new Promise((resolve, reject) => {
        const id = ++nextId;
        const cancel = () => stop(scope, signal.reason ?? aborted());
        const timer = type === "sync" && setTimeout(() => stop(scope, new Error("Forecast worker did not start.")), 30000);
        const finish = callback => value => {
          if (timer) clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
          channel.pending = null;
          callback(value);
        };
        channel.pending = { id, resolve: finish(resolve), reject: finish(reject) };
        signal?.addEventListener("abort", cancel, { once: true });
        try { channel.worker.postMessage({ id, type, ...content }); }
        catch (error) { stop(scope, error); }
      });
    }
    function channelFor(scope, boundary) {
      if (scope.channel) return scope.channel;
      const worker = new WorkerClass(workerUrl), channel = scope.channel = { worker };
      worker.onmessage = ({ data }) => {
        if (scope.channel === channel && channel.pending?.id === data.id) channel.pending.resolve(data);
      };
      worker.onerror = worker.onmessageerror = event => {
        event.preventDefault?.();
        if (scope.channel === channel) stop(scope, new Error("Forecast worker failed."));
      };
      channel.ready = exchange(scope, channel, "sync", { boundary }).then(reply => {
        if (!reply.ok) throw new Error(reply.error.message);
      });
      return channel;
    }
    function sync(view, player) {
      const key = WorkerClass && workerUrl && view?.phase === "planning" && !view.resolving &&
        view.matchId === player?.matchId && view.side === player.side && view.boundaryRevision != null &&
        `${perspective(player)}:${view.turn}:${view.boundaryRevision}`;
      if (key && key === active?.key && !active.retryable) return;
      if (active) {
        active.controller.abort();
        stop(active, aborted());
        active = null;
      }
      if (!key) return;
      const scope = active = { key, turn: view.turn, owner: perspective(player), controller: new AbortController(), tail: Promise.resolve() };
      scope.boundary = Promise.resolve().then(() => {
        check(scope);
        return load(player, scope.controller.signal);
      }).then(async boundary => {
        check(scope);
        if (boundary.matchId !== view.matchId || boundary.side !== view.side || boundary.turn !== view.turn ||
            boundary.boundaryRevision !== view.boundaryRevision) throw aborted();
        await channelFor(scope, boundary).ready;
        return boundary;
      }).catch(error => {
        scope.retryable = scope === active && (error.name === "AbortError" ||
          ["TURN_RESOLVING", "PLANNING_BOUNDARY_UNAVAILABLE"].includes(error.code));
        scope.failure = scope.retryable ? aborted() : error;
        stop(scope, error);
        return null;
      });
    }
    function request(type, body, signal, player) {
      const scope = active;
      const groups = body.command?.groups;
      if (!scope || scope.owner !== perspective(player) || scope.turn !== body.turn ||
          body.alternatives !== undefined || body.command?.patternStrike ||
          body.command?.patternInstall || body.command?.patternStrikeInstall ||
          Array.isArray(groups) && groups.some(group => group?.captain?.doctrines))
        return fallback(type, body, signal, player);
      const job = scope.tail.then(async () => {
        check(scope, signal);
        const boundary = await scope.boundary;
        check(scope, signal);
        if (scope.failure?.name === "AbortError") throw scope.failure;
        if (boundary && !scope.failure) {
          let reply;
          try {
            const channel = channelFor(scope, boundary);
            await channel.ready;
            check(scope, signal);
            reply = await exchange(scope, channel, type, { body }, signal);
          } catch (error) {
            check(scope, signal);
            scope.failure = error;
            stop(scope, error);
          }
          if (reply?.ok) return reply.result;
          // Exact evasive guidance needs the withheld module serials.
          if (reply?.error.status && !reply.error.issues?.some(issue => issue.code === "GUIDANCE_INPUT_UNAVAILABLE"))
            throw Object.assign(new Error(reply.error.message), reply.error);
        }
        check(scope, signal);
        return null;
      });
      scope.tail = job.catch(() => {});
      return job.then(result => {
        check(scope, signal);
        return result ?? fallback(type, body, signal, player);
      });
    }
    return { sync, request, needsObservation: () => !!active?.retryable };
  }
  if (typeof module === "object" && module.exports) module.exports = { create };
  else globalThis.SystemPreviewClient = { create };
})();

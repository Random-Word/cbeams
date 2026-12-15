"use strict";

(() => {
  const modules = new Map(), directory = new URL(".", self.location.href);
  let builtins, system, cloneJSON, snapshot;
  function load(id, parent = directory) {
    if (builtins && Object.hasOwn(builtins, id)) return builtins[id];
    if (!/^\.[/][\w-]+\.(?:js|cjs)$/.test(id)) throw new Error(`Not a forecast module: ${id}`);
    const url = new URL(id, parent).href;
    if (modules.has(url)) return modules.get(url).exports;
    const xhr = new self.XMLHttpRequest();
    xhr.open("GET", url, false);
    xhr.send();
    if (xhr.status !== 200) throw new Error(`Could not load forecast module ${id} (${xhr.status}).`);
    const module = { exports: {} };
    modules.set(url, module); // CommonJS cycles see the current exports.
    const require = name => load(name, url);
    new Function("require", "module", "exports", `${xhr.responseText}\n//# sourceURL=${url}`)(require, module, module.exports);
    return module.exports;
  }
  self.onmessage = ({ data: { id, type, boundary, body } }) => {
    try {
      if (type === "sync") {
        builtins ||= load("./system-preview-shims.js");
        system ||= load("./system-model.js");
        cloneJSON ||= load("./json-snapshot.js").cloneJSON;
        // Node's byte length is used by captain watch validation, not the hash.
        self.Buffer ||= { byteLength: text => new TextEncoder().encode(text).length };
        snapshot = boundary;
        self.postMessage({ id, ok: true });
        return;
      }
      if (!snapshot || body.turn !== snapshot.turn)
        throw Object.assign(new Error("Worker needs the current planning boundary."), { code: "PREVIEW_WORKER_BOUNDARY" });
      body = cloneJSON(body);
      const { world, side } = snapshot;
      const result = type === "ballistic" ? system.ballisticAim(world, side, body.request) :
        system.preview(world, side, body.command, { horizon: body.horizon, arriveBy: body.arriveBy,
          propulsionLoss: body.propulsionLoss });
      // Match the HTTP value contract, including non-finite numeric sentinels.
      self.postMessage({ id, ok: true, result: cloneJSON(result) });
    } catch (error) {
      const { message, status, code, issues } = error;
      self.postMessage({ id, ok: false, error: { message, status, code, issues: issues && cloneJSON(issues) } });
    }
  };
})();

(function (root, factory) {
  "use strict";
  const node = typeof module === "object" && module.exports;
  const api = factory(node ? require("./signal-history.js") : root.SignalHistory);
  if (node) module.exports = api;
  else root.SignalStrategy = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Signal) {
  "use strict";
  const IDS = Object.freeze(["delayed-history-v1", "instant-history-v1"]);
  function resolve(options = {}) {
    Signal.validatePropagation(options.signalPropagation);
    const id = options.signalStrategy === undefined ? (options.signalPropagation === "instant-v1" ?
      "instant-history-v1" : "delayed-history-v1") : options.signalStrategy;
    if (!IDS.includes(id)) throw new Error(`signalStrategy must be ${IDS.join(", ")}.`);
    const propagation = id === "delayed-history-v1" ? "finite-v1" : "instant-v1";
    if (options.signalPropagation !== undefined && options.signalPropagation !== propagation)
      throw new Error("signalStrategy conflicts with signalPropagation; select one creation-only strategy.");
    return Object.freeze({ id, propagation });
  }
  function selection(options = {}) {
    const policy = resolve(options);
    return { ...(options.signalStrategy === undefined ? {} : { signalStrategy: policy.id }),
      ...(policy.propagation === "instant-v1" ? { signalPropagation: "instant-v1" } : {}) };
  }
  function reader(options = {}) {
    return resolve(options).propagation === "instant-v1" ?
      (history, receiver, at, speed, settings) => Signal.solveInstant(history, receiver, at, settings) :
      Signal.solveRetarded;
  }
  return { IDS, resolve, selection, reader };
});

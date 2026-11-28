(function (root, factory) {
  const api = factory(
    typeof module === "object" && module.exports ? require("./play-state-core.js") : root.CbeamsPlayStateCore
  );
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CbeamsPlayState = api;
})(typeof globalThis === "object" ? globalThis : this, function (Core) {
  "use strict";
  if (typeof module === "object" && module.exports) {
    require("./system-model.js");
    return Core.wiredPlayState();
  }
  return Core;
});

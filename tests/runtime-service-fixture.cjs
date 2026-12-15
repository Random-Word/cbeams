"use strict";
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { digest } = require("../game-server.cjs"), { atomicJSON } = require("../durable-store.cjs");
const { createSystemService } = require("../system-service.cjs");
async function fixture(t, options = {}) {
  const { engineSource, ...serviceOptions } = options;
  const root = path.resolve(".test-work/runtime-service-" + crypto.randomUUID()), events = [], storage = [];
  const files = { "system-model.js": `"use strict";
const clone=value=>JSON.parse(JSON.stringify(value));
module.exports={
  runtimeCacheVersion:1,RULES:{relicCount:1,victoryTarget:1},clone,
  Captains:{algorithms:{id:"fixture",version:1}},
  creates:0,advances:0,recordCalls:0,
  create(){this.creates++;return{rulesVersion:21,phase:"planning",mode:"strategic",decisionCadence:"fixed-planning",turn:0,time:0,
    ships:[{id:"a-1",side:"a",x:0},{id:"b-1",side:"b",x:0}]};},
  observe(w,side){return{phase:w.phase,mode:w.mode,turn:w.turn,time:w.time,own:clone(w.ships.filter(s=>s.side===side))};},
  validateCommands(){},
  applyCommands(w,side,command){w.ships.find(s=>s.side===side).x+=command.delta||0;},
  async advance(w,seconds,officers){
    this.advances++;
    officers?.onTiming?.({elapsedMs:1,reviews:1,urgentReviews:0});
    if(this.record&&!officers.entries.some(r=>r.key==="prepared-"+w.turn)){
      await officers.record([{turn:w.turn,key:"prepared-"+w.turn,nested:{immutable:true}}]);this.recordCalls++;
    }
    officers?.onTiming?.({elapsedMs:1,reviews:1,urgentReviews:0});
    w.time+=seconds;w.turn++;
    if(this.fail){this.fail=false;throw new Error("injected execution failure");}
  },
  async exportRuntime(){throw new Error("strategic fixture has no physical runner");},
  async restoreRuntime(){throw new Error("strategic fixture has no physical runner");}
};`,
  "system-policy.js": 'module.exports={decide(){throw new Error("no heuristic");}};' };
  if (engineSource !== undefined) files["system-model.js"] = engineSource;
  const names = Object.keys(files), buildId = digest(files, names), build = path.join(root, "builds", buildId);
  await fs.mkdir(build, { recursive: true, mode: 0o700 });
  for (const [name, content] of Object.entries(files)) await fs.writeFile(path.join(build, name), content);
  await atomicJSON(path.join(build, "manifest.json"), { id: buildId, files: names });
  const game = require(path.join(build, "system-model.js"));
  const services = [];
  function service(extra = {}) {
    const instance = createSystemService({ logDir: root, model: game, liveReplay: false, atomicJSON,
      onRuntimeCache: e => events.push(e), onStorageWrite: e => storage.push(e), ...serviceOptions, ...extra });
    services.push(instance);
    return instance;
  }
  const instance = service(), made = await instance.create({ seed: 1, controllers: { a: "external", b: "external" } });
  const filename = path.join(root, "matches", made.matchId + ".json");
  const call = (instance, side, action, body) => instance.request(made.matchId, made.players[side].token, action, body);
  async function settled(instance) {
    const until = Date.now() + 5000;
    while ((await call(instance, "a")).resolving) {
      assertTime();
      await new Promise(resolve => setTimeout(resolve, 2));
    }
    return call(instance, "a");
    function assertTime() { if (Date.now() > until) throw new Error("fixture resolution stalled"); }
  }
  async function turn(instance, delta = 1) {
    const observation = await call(instance, "a");
    for (const side of ["a", "b"]) await call(instance, side, "orders",
      { turn: observation.turn, command: { duration: 600, groups: [], delta } });
    return settled(instance);
  }
  // Optional cache capture is detached from accepted publication (33f76f8).
  const cacheIdle = instance => instance.waitForRuntimeCache(made.matchId);
  t.after(async () => {
    await Promise.all(services.map(instance => instance.close()));
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, events, storage, game, service, instance, made, filename, call, settled, turn, cacheIdle, build };
}
module.exports = { fixture };

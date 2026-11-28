"use strict";
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto"), Module = require("node:module");
const PINS = Object.freeze({
  build: "c1d144720b6944ba5129da4e6f2d10d003e95605a9c5d0a1813bd3d63ae93513",
  manifest: "eb1f2f765ef77937e097359f83a125102596a5777bcbbc5ad35e678e9b4d158e",
  system: "aa1e5093697edcba0cedfec207f671fdde4514e56928686964200b41cb81309f",
  combat: "a46ade7733a1ccd7546898ba65515ffbf02e914c67dd9b149bdc78cef35e58cb",
  host: "51cf875b08cd123861dea90c82a37891c3e1d5124d9ecb21bd452aea2705b7d8",
  loader: "03c6c169549aba0da945e7f59dfcf703fc59e0b73e6d4a91aaf8eea007b1662f",
  jsonHash: "aea9bbd503a98a7e3f9e67de47483c64bacb30883b5cd8997fefb1ff33022473",
});
const sha = text => crypto.createHash("sha256").update(text).digest("hex");
const fail = message => Object.assign(new Error(message), { code: "HISTORICAL_PROJECTION_INPUT" });
function readSource(filename, expected) {
  if (!fs.statSync(filename).isFile() || fs.statSync(filename).size > 524288) throw fail("Source exceeds the small-source limit.");
  const source = fs.readFileSync(filename, "utf8");
  if (expected && sha(source) !== expected) throw fail(`Source identity mismatch: ${path.basename(filename)}.`);
  return source;
}
function compile(source, filename, resolve) {
  const mod = new Module(filename);
  mod.filename = filename; mod.require = resolve;
  mod._compile(source, filename);
  return mod.exports;
}
function shallowView(value, replacements) {
  // Descriptor copies leave unread retained payload accessors untouched.
  const descriptors = Object.getOwnPropertyDescriptors(value);
  for (const [key, replacement] of Object.entries(replacements))
    descriptors[key] = { value: replacement, enumerable: descriptors[key]?.enumerable ?? true, writable: true, configurable: true };
  return Object.create(Object.getPrototypeOf(value), descriptors);
}
function loadProjection(options) {
  if (!options || Object.keys(options).some(key => !["buildDir", "hostFile", "sourceLoaderFile"].includes(key)) ||
      !["buildDir", "hostFile", "sourceLoaderFile"].every(key => typeof options[key] === "string"))
    throw fail("Supply only exact buildDir, hostFile and sourceLoaderFile.");
  const { buildDir, hostFile, sourceLoaderFile } = options;
  if (path.basename(buildDir) !== PINS.build || path.basename(hostFile) !== "candidate-system-service.cjs" ||
      path.basename(sourceLoaderFile) !== "late-world-runtime.cjs") throw fail("Unexpected historical source selection.");
  const manifestFile = path.join(buildDir, "manifest.json"), manifestSource = readSource(manifestFile, PINS.manifest);
  const manifest = JSON.parse(manifestSource), verified = new Map([[path.resolve(manifestFile), manifestSource]]);
  const files = {}, digest = crypto.createHash("sha256");
  let bytes = 0;
  if (manifest.id !== PINS.build || !Array.isArray(manifest.files) || manifest.files.length > 64) throw fail("Invalid public manifest.");
  for (const name of manifest.files) {
    if (!/^[a-z0-9-]+\.(js|css|html)$/.test(name) || Object.hasOwn(files, name)) throw fail("Invalid public asset.");
    const source = readSource(path.join(buildDir, name));
    verified.set(path.resolve(buildDir, name), source);
    bytes += Buffer.byteLength(source);
    if (bytes > 8388608) throw fail("Public source closure exceeds its source-only limit.");
    files[name] = Object.freeze({ bytes: Buffer.byteLength(source), sha256: sha(source) });
    digest.update(name + "\0" + source + "\0");
  }
  if (digest.digest("hex") !== PINS.build || files["system-model.js"]?.sha256 !== PINS.system ||
      files["combat-model.js"]?.sha256 !== PINS.combat) throw fail("Wrong public engine; no candidate combat override is permitted.");
  const host = readSource(hostFile, PINS.host), loader = readSource(sourceLoaderFile, PINS.loader);
  const hashFile = path.resolve(path.dirname(sourceLoaderFile), "../json-hash.cjs");
  const hashSource = readSource(hashFile, PINS.jsonHash);
  const sourceFS = Object.freeze({ readFileSync(filename, encoding) {
    if (encoding !== undefined && encoding !== "utf8" || !verified.has(path.resolve(filename)))
      throw fail("Unverified source-loader read.");
    const source = verified.get(path.resolve(filename));
    return encoding === undefined ? Buffer.from(source) : source;
  } });
  const calls = { forbidden: 0, projections: 0 }, guarded = [];
  const forbid = label => {
    guarded.push(label);
    return () => {
      calls.forbidden++;
      throw Object.assign(new Error(`Forbidden during historical projection: ${label}.`), { code: "HISTORICAL_PROJECTION_MUTATION" });
    };
  };
  class ProjectionModule extends Module {
    _compile(source, filename) {
      const result = super._compile(source, filename);
      if (path.basename(filename) === "combat-model.js")
        this.exports = Object.fromEntries(Object.entries(this.exports).map(([key, value]) => [key,
          typeof value === "function" && /^(create|runScenario)/.test(key) ? forbid(`Combat.${key}`) : value]));
      return result;
    }
  }
  const builtin = request => {
    if (!["node:fs", "node:path", "node:crypto", "node:module", "node:util"].includes(request))
      throw fail("Unexpected benchmark-helper import.");
    return request === "node:fs" ? sourceFS : request === "node:module" ? ProjectionModule : require(request);
  };
  const hashAPI = compile(hashSource, hashFile, builtin);
  const helper = compile(loader, sourceLoaderFile, request => request === "../json-hash.cjs" ? hashAPI : builtin(request));
  const graph = helper.isolatedSources(path.dirname(path.dirname(buildDir)), PINS.build);
  const start = host.indexOf("  function state(e, side) {"), end = host.indexOf("  function startResolution(", start);
  if (start < 0 || end <= start) throw fail("Missing exact HOST state template.");
  const template = host.slice(start, end);
  const state = compile(`"use strict";\n${template}\nmodule.exports = state;\n`, hostFile + ".projection", () => {
    throw fail("The HOST state template must have no imports.");
  });
  for (const [key, value] of Object.entries(graph.game))
    if (typeof value === "function" && !["observe", "clone", "bodyPose"].includes(key))
      graph.game[key] = forbid(`SYSTEM.${key}`);
  for (const [key, value] of Object.entries(graph.game.Captains))
    if (typeof value === "function" && key !== "routingStatus") graph.game.Captains[key] = forbid(`Captains.${key}`);
  for (const [key, value] of Object.entries(graph.battle))
    if (typeof value === "function") graph.battle[key] = forbid(`Battle.${key}`);
  const source = Object.freeze({
    version: 1, adapterSHA256: sha(readSource(__filename)), publicBuild: PINS.build,
    publicFiles: Object.freeze(files), hostSHA256: PINS.host, hostStateSHA256: sha(template),
    observeSHA256: sha(graph.game.observe.toString()), sourceLoaderSHA256: PINS.loader, jsonHashSHA256: PINS.jsonHash,
    guardedExports: Object.freeze(guarded.sort()),
    transforms: "Pinned isolatedSources via verified cached source FS: original Battle benchmark export and Combat advance counter; no source overrides. Projection Module guards Combat factories; exported SYSTEM/Battle/captain mutators are guarded, never observe/bodyPose/clone or HOST template.",
    resourceStatus: "unknown: tiny-fixture tests do not bound original observe output allocations or establish large-fixture/native parity",
    nativeAttachment: "not implemented; canonical CP34 is retained and runtime50 is never installed",
  });
  return Object.freeze({
    source,
    diagnostics: () => Object.freeze({ ...calls, historicalAdvanceCalls: graph.metrics.advanceCalls }),
    project(entry, side) {
      if (!entry || !["a", "b"].includes(side) || entry.resolving) throw fail("Expected an accepted A/B boundary, not an active resolution.");
      const world = entry.world;
      let view = world;
      if (!world.relics && !world.intel[side].fix) {
        const intel = shallowView(world.intel[side], { fix: world.intel[side].fix });
        view = shallowView(world, { intel: shallowView(world.intel, { [side]: intel }) });
      }
      calls.projections++;
      return state(shallowView(entry, { world: view, game: graph.game }), side);
    },
  });
}
module.exports = { PINS, loadProjection };

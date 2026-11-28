"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { isOwnedPrivate } = require("./durable-store.cjs");
const Schema = require("./pattern-schema.js");
const { createCompiler, exact } = require("./pattern-compile.cjs");
const { createLibrary } = require("./pattern-library.cjs");

const capability = /^[A-Za-z0-9_-]{32,128}(?![\s\S])/;
const loopback = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const deny = () => Schema.issue("$", "authorization failed", "private localhost workshop capability",
  "Open the workshop with this profile's capability.", "PATTERN_AUTH", 403);
const noRoute = () => Schema.issue("$", "unknown endpoint", "pattern workshop operation",
  "Choose a documented workshop endpoint.", "PATTERN_ROUTE", 404);
const tooLarge = length => Schema.issue("$", length, Schema.MAX_BYTES, "Reduce the UTF-8 request before parsing.", "PATTERN_SIZE", 413);
async function body(req) {
  const declared = Number(req.headers["content-length"]);
  if (declared > Schema.MAX_BYTES) { req.resume(); throw tooLarge(declared); }
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > Schema.MAX_BYTES) { req.resume(); throw tooLarge(length); }
    chunks.push(chunk);
  }
  let raw;
  try { raw = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, length)); }
  catch { throw Schema.issue("$", "invalid UTF-8", "UTF-8 request", "Use UTF-8 encoded JSON."); }
  return Schema.parseJSON(raw);
}
function query(url, required, optional) {
  const fields = Object.create(null);
  for (const [k, v] of url.searchParams) {
    if (Object.hasOwn(fields, k)) throw Schema.issue(`$.${k.slice(0, 64)}`, "duplicate", "single query field", "Supply the field once.");
    fields[k] = v;
  }
  exact(fields, required, optional);
  for (const k of ["revision", "limit"]) if (Object.hasOwn(fields, k)) {
    if (!/^[1-9]\d{0,15}(?![\s\S])/.test(fields[k]))
      throw Schema.issue(`$.${k}`, null, "positive decimal integer", "Supply an exact positive integer.");
    fields[k] = Number(fields[k]);
  }
  return fields;
}
const identity = stat => `${stat.dev}:${stat.ino}`;
function privateDirectory(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || !isOwnedPrivate(stat))
    throw new TypeError("Configure an owned private pattern profile directory.");
  return fs.realpathSync.native(dir);
}
function location(dir) {
  const tail = [];
  let canonical, id;
  for (;;) {
    try { canonical = fs.realpathSync.native(dir); break; }
    catch (error) {
      if (error.code !== "ENOENT") throw error;
      tail.unshift(path.basename(dir));
      dir = path.dirname(dir);
    }
  }
  const ancestors = new Set(), full = path.join(canonical, ...tail);
  if (!tail.length) id = identity(fs.statSync(canonical, { bigint: true }));
  for (;;) {
    ancestors.add(identity(fs.statSync(canonical, { bigint: true })));
    const parent = path.dirname(canonical);
    if (parent === canonical) break;
    canonical = parent;
  }
  return { path: full, id, ancestors };
}
const within = (dir, root) => root.id !== undefined && dir.ancestors.has(root.id) ||
  dir.path === root.path || dir.path.startsWith(root.path.endsWith(path.sep) ? root.path : root.path + path.sep);
function createWorkshop({ profiles = [], provider, timeoutMs, logDir, localWorkshop = false } = {}) {
  if (localWorkshop && profiles.length !== 1) throw new TypeError("Local workshop enrollment requires exactly one private profile.");
  const sessions = new Map(), directories = [];
  const localCapability = localWorkshop ? randomUUID() : null;
  for (const { directory, readCapability, workshopCapability } of profiles) {
    if (typeof directory !== "string" || !directory)
      throw new TypeError("Configure one distinct private profile directory per library.");
    const root = privateDirectory(path.resolve(directory));
    const profile = location(root), dataPath = path.join(root, "patterns");
    let logs = logDir && location(path.resolve(logDir));
    let dataDir = location(dataPath);
    if (logs && (within(dataDir, logs) || within(logs, dataDir)))
      throw new TypeError("Pattern storage may not overlap the match log directory.");
    dataDir = location(privateDirectory(dataPath));
    if (logs && logs.id === undefined) logs = location(path.resolve(logDir));
    if (logs && (within(dataDir, logs) || within(logs, dataDir)))
      throw new TypeError("Pattern storage may not overlap the match log directory.");
    if (directories.some(other => profile.id === other.profile.id || within(profile, other.dataDir) ||
        within(other.profile, dataDir) || within(dataDir, other.dataDir) || within(other.dataDir, dataDir)))
      throw new TypeError("Configure one distinct private profile directory per library.");
    directories.push({ profile, dataDir });
    const library = createLibrary(root), scope = randomUUID();
    for (const [secret, write] of [[workshopCapability, true], [readCapability, false]]) {
      if (secret === undefined && !write) continue;
      if (typeof secret !== "string" || !capability.test(secret) || sessions.has(secret))
        throw new TypeError("Configure distinct workshop and read capabilities of 32–128 token characters.");
      sessions.set(secret, { library, scope, write });
    }
    if (localCapability) sessions.set(localCapability, { library, scope, write: true });
  }
  const compiler = createCompiler({ provider, timeoutMs });
  return {
    authorTools({ capability: token, editId } = {}) {
      const session = sessions.get(token);
      if (!session?.write) throw deny();
      return require("./commander-tool-contract.cjs").libraryPatterns({ library: session.library, writable: true, editId });
    },
    matchLibrary(req, hosts) {
      if (!loopback.has(req.socket.remoteAddress) ||
          req.headers.origin && !hosts.some(host => req.headers.origin === `http://${host}`)) throw deny();
      const session = sessions.get(req.headers["x-cbeams-pattern-capability"]);
      if (!session) throw deny();
      return session.library;
    },
    async request(req, url, hosts) {
      if (!loopback.has(req.socket.remoteAddress) ||
          req.headers.origin && !hosts.some(host => req.headers.origin === `http://${host}`)) throw deny();
      if (req.method === "GET" && url.pathname === "/api/patterns/local") {
        if (req.headers["sec-fetch-site"] !== "same-origin" || req.headers["sec-fetch-mode"] !== "same-origin" ||
            req.headers["sec-fetch-dest"] !== "empty" || req.headers.host !== url.host) throw deny();
        query(url, [], []);
        return [200, localCapability ? { capability: localCapability } : {}];
      }
      const token = req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{32,128})(?![\s\S])/u)?.[1];
      const session = sessions.get(token);
      if (!session) throw deny();
      const { library, scope, write } = session;
      const operation = url.pathname === "/api/patterns" ? "" : url.pathname.slice("/api/patterns/".length);
      if (req.method === "GET") {
        if (operation === "") return [200, { ...await library.list(query(url, [], ["cursor", "limit"])), compileAvailable: !!provider && write }];
        if (["get", "export"].includes(operation)) {
          const { id, revision } = query(url, ["id", "revision"], []);
          if (operation === "export") return [200, null, await library.exportBytes(id, revision)];
          return [200, await library.get(id, revision)];
        }
        if (operation === "review") {
          if (!write) throw deny();
          const { jobId, fixture } = query(url, ["jobId"], ["fixture"]);
          return [200, compiler.review(scope, jobId, fixture)];
        }
      }
      if (req.method !== "POST" || !["save", "fork", "import", "reclaim", "compile", "review", "accept", "cancel"].includes(operation)) throw noRoute();
      if (!write) throw deny();
      query(url, [], []);
      const input = await body(req);
      if (operation === "save") {
        exact(input, ["expectedRevision", "bundle"], ["id", "forkedFrom"]);
        if (input.forkedFrom !== undefined) exact(input.forkedFrom, ["id", "revision"]);
        return [input.id === undefined ? 201 : 200, await library.save(input)];
      }
      if (operation === "fork") {
        exact(input, ["id", "revision"], ["title"]);
        return [201, await library.fork(input.id, input.revision, input.title)];
      }
      if (operation === "reclaim") {
        exact(input, ["id", "expectedRevision", "scope"], ["revision"]);
        return [200, await library.reclaim(input)];
      }
      if (operation === "import") return [201, await library.import(input)];
      if (operation === "compile") return [202, compiler.compile(scope, input)];
      if (operation === "cancel") {
        exact(input, ["jobId"]);
        return [200, compiler.cancel(scope, input.jobId)];
      }
      if (operation === "review") return [200, compiler.reviewDraft(scope, input)];
      return [200, compiler.accept(scope, input)];
    },
    close: compiler.close,
  };
}
module.exports = { createWorkshop, deny };

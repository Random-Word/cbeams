"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const Store = require("./durable-store.cjs");
const Schema = require("./pattern-schema.js");
const { lowerAdmitted, uuid } = require("./pattern-compile.cjs");

const QUOTA_BYTES = 16 * 1024 * 1024, INDEX_FORMAT = "cbeams.pattern.index/3";
const queues = new Map(), issue = Schema.issue;
const revisionFile = /^([0-9a-f-]{36})\.([1-9]\d*)\.json(?:\.[0-9a-f-]{36}\.tmp)?$/;
const indexTemp = /^index\.json\.[0-9a-f-]{36}\.tmp$/;
const bytes = value => Buffer.byteLength(JSON.stringify(value)) + 1;
const digest = value => createHash("sha256").update(value).digest("hex");
const idCheck = (id, field = "$.id") => {
  if (typeof id !== "string" || !uuid.test(id)) throw issue(field, null, "local pattern UUID", "Choose a pattern from this library.");
};
const revCheck = (rev, field = "$.revision", min = 1) => {
  if (!Number.isSafeInteger(rev) || rev < min)
    throw issue(field, typeof rev === "number" ? rev : null, [min, Number.MAX_SAFE_INTEGER], "Supply an exact integer revision.");
};
const notFound = () => issue("$.id", "unavailable", "revision in this library",
  "Refresh this private library and choose an available revision.", "PATTERN_NOT_FOUND", 404);
const unavailable = () => issue("$", "private storage unavailable", "readable private profile storage",
  "Keep existing revisions and ask the host to repair the profile store.", "PATTERN_STORAGE", 503);
const conflict = (expected, actual) => issue("$.expectedRevision", expected, actual,
  "Refresh the head or fork the reviewed revision; the library did not overwrite either edit.", "PATTERN_CONFLICT", 409);

function createLibrary(profileDir, { quotaBytes = QUOTA_BYTES, write = Store.atomicJSON } = {}) {
  if (typeof profileDir !== "string" || !profileDir.length || !Number.isSafeInteger(quotaBytes) ||
      quotaBytes < 1 || quotaBytes > QUOTA_BYTES) throw new TypeError("Configure a private host profile directory and bounded quota.");
  const profile = path.resolve(profileDir), dir = path.join(profile, "patterns"), indexPath = path.join(dir, "index.json");
  const file = (id, rev) => path.join(dir, `${id}.${rev}.json`);
  const record = (index, id, rev) => index.entries[id]?.revisions[rev];
  const exists = (index, id, rev) => Number.isSafeInteger(rev) && rev >= 1 && !!record(index, id, rev);
  if (typeof write !== "function") throw new TypeError("Expected a storage writer.");

  async function within(operation) {
    try {
      await Store.privateDirectory(profile);
      await Store.privateDirectory(dir);
      return await operation();
    } catch (error) {
      if (error.code?.startsWith("PATTERN_")) throw error;
      if (error.code === "STORE_LOCKED")
        throw issue("$", "profile busy", "one storage owner", "Retry once the other workshop write finishes.", "PATTERN_STORAGE_BUSY", 409);
      throw unavailable();
    }
  }
  async function loadIndex() {
    try { if ((await fs.lstat(indexPath)).size > quotaBytes) throw unavailable(); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    const index = await Store.readJSON(indexPath, true);
    if (index === null) return { format: INDEX_FORMAT, entries: {}, revisionBytes: 0 };
    if (index.format !== INDEX_FORMAT ||
        !Number.isSafeInteger(index.revisionBytes) || index.revisionBytes < 0 ||
        !index.entries || typeof index.entries !== "object" || Array.isArray(index.entries)) throw unavailable();
    return index;
  }
  async function readBytes(index, id, revision) {
    const saved = record(index, id, revision);
    if (!saved) throw notFound();
    const filename = file(id, revision), info = await fs.lstat(filename);
    if (!info.isFile() || !Store.isOwnedPrivate(info) ||
        info.size > QUOTA_BYTES || info.size !== saved.size) throw unavailable();
    const raw = await fs.readFile(filename);
    if (raw.length !== saved.size || digest(raw) !== saved.sha256) throw unavailable();
    return raw;
  }
  async function readRevision(id, revision) {
    idCheck(id); revCheck(revision);
    return within(async () => {
      try { return JSON.parse(await readBytes(await loadIndex(), id, revision)); }
      catch (error) {
        if (error.code === "ENOENT" && !exists(await loadIndex(), id, revision)) throw notFound();
        throw error;
      }
    });
  }
  function mutate(operation) {
    const prior = queues.get(dir) || Promise.resolve();
    const task = prior.catch(() => {}).then(() => within(async () => {
      const unlock = await Store.lock(dir);
      try { return await operation(await loadIndex()); } finally { await unlock(); }
    }));
    queues.set(dir, task);
    return task.finally(() => { if (queues.get(dir) === task) queues.delete(dir); });
  }
  function protect(id, revision) {
    idCheck(id); revCheck(revision);
    return mutate(async index => {
      const raw = await readBytes(index, id, revision), saved = record(index, id, revision);
      if (!saved.protected) {
        saved.protected = 1;
        await write(indexPath, index, { compact: true });
      }
      return raw;
    });
  }
  async function cleanCandidates(index, id, revision) {
    for (const name of await fs.readdir(dir)) {
      const match = revisionFile.exec(name);
      if (indexTemp.test(name) || match && uuid.test(match[1]) &&
          (name.endsWith(".tmp") || match[1] === id && Number(match[2]) === revision || !exists(index, match[1], Number(match[2]))))
        await fs.unlink(path.join(dir, name));
    }
  }
  async function save({ id, expectedRevision, bundle, forkedFrom }) {
    if (id !== undefined) idCheck(id);
    revCheck(expectedRevision, "$.expectedRevision", 0);
    const accepted = Schema.validate(bundle);
    if (forkedFrom !== undefined) {
      if (id !== undefined || expectedRevision !== 0)
        throw issue("$.forkedFrom", "existing revision", "new pattern", "Create a new pattern to record fork provenance.");
      const source = await readRevision(forkedFrom.id, forkedFrom.revision);
      return persist(id, expectedRevision, accepted, { kind: "fork", title: source.title, revision: forkedFrom.revision });
    }
    return persist(id, expectedRevision, accepted);
  }
  function persist(id, expectedRevision, bundle, provenance) {
    // Take ownership before waiting in the write queue.
    const accepted = structuredClone(bundle);
    return mutate(async index => {
      if (id === undefined) {
        if (expectedRevision !== 0) throw conflict(expectedRevision, 0);
      } else {
        const head = index.entries[id]?.head;
        if (!head) throw notFound();
        if (expectedRevision !== head) throw conflict(expectedRevision, head);
      }
      lowerAdmitted(accepted);
      const localId = id ?? randomUUID(), revision = expectedRevision + 1;
      const encoded = Buffer.from(JSON.stringify(accepted)), revisionBytes = encoded.length;
      if (revisionBytes > Schema.MAX_BYTES) throw issue("$.bundle", revisionBytes, Schema.MAX_BYTES,
        "Reduce the portable bundle.", "PATTERN_SIZE", 413);
      const previous = index.entries[localId];
      const sameTitle = provenance?.kind === "import" && Object.values(index.entries).some(row => row.title === accepted.title);
      const metadata = { title: accepted.title, roles: accepted.roles.length, launchable: Schema.launchable(accepted),
        variantCount: accepted.nodes.find(n => n.key === accepted.root).formations.length, updatedAt: new Date().toISOString(),
        ...(previous?.provenance || provenance ? { provenance: previous?.provenance || provenance } : {}) };
      index.entries[localId] = { ...metadata, head: revision,
        revisions: { ...previous?.revisions, [revision]: { size: revisionBytes, sha256: digest(encoded), protected: 0 } } };
      index.revisionBytes += revisionBytes;
      const total = index.revisionBytes + bytes(index);
      if (total > quotaBytes) throw issue("$.bundle", total, quotaBytes,
        "Reclaim an unprotected old revision or an unused, unprotected pattern.", "PATTERN_QUOTA", 413);
      // A killed writer can leave one file before publishing the index.
      await cleanCandidates(index, localId, revision);
      const filename = file(localId, revision);
      try {
        await Store.atomicBytes(filename, encoded);
        await write(indexPath, index, { compact: true });
      } catch (error) {
        // Rename may have succeeded before directory sync failed. Never delete
        // an indexed file; old immutable revisions remain readable either way.
        try {
          if (!exists(await loadIndex(), localId, revision)) await fs.rm(filename, { force: true });
        } catch { /* Leave uncertain data for the next exclusive writer. */ }
        throw error;
      }
      return { id: localId, revision, ...metadata, ...(sameTitle ? { sameTitle } : {}) };
    });
  }
  function reclaim({ id, expectedRevision, scope, revision }) {
    idCheck(id); revCheck(expectedRevision, "$.expectedRevision");
    if (!["revision", "pattern"].includes(scope))
      throw issue("$.scope", null, ["revision", "pattern"], "Choose one old revision or explicitly reclaim the whole pattern.");
    if (scope === "revision") revCheck(revision);
    else if (revision !== undefined) throw issue("$.revision", revision, "omitted", "Omit the revision to reclaim the whole pattern.");
    return mutate(async index => {
      const entry = index.entries[id];
      if (!entry) throw notFound();
      if (expectedRevision !== entry.head) throw conflict(expectedRevision, entry.head);
      let selected;
      if (scope === "revision") {
        if (revision === entry.head) throw issue("$.revision", revision, { below: entry.head },
          "Keep the current head or explicitly reclaim the whole pattern.", "PATTERN_CONFLICT", 409);
        if (!exists(index, id, revision)) throw notFound();
        selected = [[revision, record(index, id, revision)]];
      } else selected = Object.entries(entry.revisions);
      const pinned = selected.find(([, saved]) => saved.protected);
      if (pinned) throw issue("$.revision", Number(pinned[0]), "unprotected revision",
        "Retain this exported or referenced revision; reclaim only unprotected history.", "PATTERN_PROTECTED", 409);
      if (scope === "revision") delete entry.revisions[revision];
      else delete index.entries[id];
      const reclaimedBytes = selected.reduce((sum, [, saved]) => sum + saved.size, 0);
      index.revisionBytes -= reclaimedBytes;
      // Remove references durably before unlinking immutable files. A crash
      // between the two leaves only orphans, which the next writer reclaims.
      await write(indexPath, index, { compact: true });
      await cleanCandidates(index);
      return { id, scope, ...(scope === "revision" ? { revision } : {}), removed: selected.length, reclaimedBytes };
    });
  }
  return {
    list({ cursor, limit = 8 } = {}) {
      if (cursor !== undefined) idCheck(cursor, "$.cursor");
      if (!Number.isInteger(limit) || limit < 1 || limit > 32)
        throw issue("$.limit", null, [1, 32], "Choose a bounded page size.");
      return within(async () => {
        const index = await loadIndex(), { entries } = index;
        const keys = Object.keys(entries).sort(), page = keys.filter(id => cursor === undefined || id > cursor);
        const rows = await Promise.all(page.slice(0, limit).map(async id => {
          const { revisions, head, ...meta } = entries[id];
          return { id, revision: head, ...meta, launchable: meta.launchable ??
            Schema.launchable(JSON.parse(await readBytes(index, id, head))) };
        }));
        return { rows, count: keys.length, next: page.length > limit ? rows.at(-1).id : null };
      });
    },
    async get(id, revision) { return { id, revision, bundle: await readRevision(id, revision) }; },
    save, reclaim,
    async fork(id, revision, title) {
      const source = await readRevision(id, revision);
      const bundle = Schema.validate(title === undefined ? source : { ...source, title });
      return persist(undefined, 0, bundle, { kind: "fork", title: source.title, revision });
    },
    async export(id, revision) { return JSON.parse(await protect(id, revision)); },
    exportBytes: protect,
    async reference(id, revision) { return JSON.parse(await protect(id, revision)); },
    import(raw) { return persist(undefined, 0, typeof raw === "string" ? Schema.parse(raw) : Schema.validate(raw), { kind: "import" }); },
  };
}

module.exports = { createLibrary, QUOTA_BYTES };

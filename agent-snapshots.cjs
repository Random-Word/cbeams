"use strict";
const fs = require("node:fs/promises"), path = require("node:path");
const { atomicJSON, privateDirectory, readJSON } = require("./durable-store.cjs");
const { cloneJSON: clone } = require("./json-snapshot.js");
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const limitBytes = 256 * 1024;
function invalid(field, message, recovery, alternatives = []) {
  return Object.assign(new Error(message), { code: "INVALID_COMMAND", recovery,
    issues: [{ code: "SNAPSHOT_REFERENCE", path: field, message, recovery, alternatives }] });
}
function unavailable(reason, recovery) { return { status: "unavailable", reason, recovery }; }
function storageFailure(error, stage) {
  const code = /^[A-Z][A-Z0-9_]{0,31}$/.test(error.code || "") ? error.code :
    error instanceof SyntaxError ? "SNAPSHOT_FORMAT" : "SNAPSHOT_STORAGE";
  const message = code === "SNAPSHOT_SCOPE" ? "Saved comparison scope differs from this private receiver." :
    code === "SNAPSHOT_LIMIT" ? "Saved comparison file exceeds its bounded storage limit." :
      code === "SNAPSHOT_FORMAT" ? "Saved comparison format is invalid or unsupported." :
        code === "STORE_PRIVATE" ? "Comparison storage must be an owned private regular file in a private directory." :
          `Comparison storage ${stage} failed (${code}).`;
  return { ...unavailable("storage-error",
    "Repair the private derived snapshot cache permissions, scope or format; no orders or authoritative observations were changed."),
  error: { code, stage, message } };
}

class SnapshotHistory {
  constructor({ scope, scopeId, filename, publishedId, onPublish, evolve } = {}) {
    this.scope = scope ? clone(scope) : null;
    this.scopeId = scopeId;
    this.filename = filename;
    this.publishedId = publishedId;
    this.onPublish = onPublish;
    this.evolve = evolve;
    this.record = null;
    this.loaded = false;
    this.queue = Promise.resolve();
  }
  publish(snapshot, project, args = {}) {
    const task = this.queue.then(() => this._publish(snapshot, project, args));
    this.queue = task.catch(() => {});
    return task;
  }
  async _publish(snapshot, project, args) {
    if (!snapshot || typeof snapshot.snapshotId !== "string" || !snapshot.identity)
      throw new Error("Semantic snapshot projection is missing its identity.");
    const id = snapshot.snapshotId;
    if (args.snapshotId !== undefined && args.snapshotId !== id)
      throw invalid("snapshotId", "This inspection belongs to a different delivered snapshot.",
        "Read situation or events facet groups again, then use its exact current snapshotId.");
    if (this.scope && (this.scopeId !== undefined && snapshot.identity.scopeId !== this.scopeId ||
        ["matchId", "side", "receiverId"].some(key => this.scope[key] !== undefined &&
          this.scope[key] !== snapshot.identity[key])))
      return this.result(project, undefined, unavailable("scope-mismatch",
        "Use only this controller's own match, side and receiver snapshot."), id);
    if (!this.scope) return this.result(project, undefined,
      unavailable("scope-unavailable", "Changes require an explicitly scoped match and receiver; the other named views remain available."), id);
    let record;
    try {
      if (!this.loaded) {
        if (this.filename) {
          const info = await fs.lstat(this.filename).catch(error => { if (error.code !== "ENOENT") throw error; return null; });
          if (info && info.size > 2 * limitBytes + 8192)
            throw Object.assign(new Error("Derived snapshot cache exceeds its bounded storage limit."), { code: "SNAPSHOT_LIMIT" });
          this.record = await readJSON(this.filename, true);
        }
        this.loaded = true;
      }
      record = this.record;
      if (record && (record.version !== 1 || !equal(record.scope, this.scope) ||
          !record.current?.identity || !equal(record.current.identity, snapshot.identity) ||
          record.previous && !equal(record.previous.identity, snapshot.identity)))
        throw Object.assign(new Error("Derived snapshot cache belongs to another scope or has an invalid identity."),
          { code: "SNAPSHOT_SCOPE" });
    } catch (error) {
      this.loaded = false;
      return this.publishUnavailable(project, storageFailure(error, "read"), id);
    }
    const gap = !!this.publishedId && record?.current.snapshotId !== this.publishedId;
    if (gap) record = null;
    if (record && Number.isFinite(snapshot.epoch) && Number.isFinite(record.current.epoch) &&
        snapshot.epoch < record.current.epoch)
      return this.publishUnavailable(project, unavailable("older-than-published",
        "Read the latest delivered situation; a later published snapshot cannot be used as this frame's past baseline."), id);
    snapshot = this.evolve ? this.evolve(snapshot, record?.current) : snapshot;
    if (Buffer.byteLength(JSON.stringify(snapshot)) > limitBytes)
      return this.publishUnavailable(project, unavailable("snapshot-limit",
        "This derived projection exceeds 256 KiB; inspect the named evidence instead. No unchanged claim can be made."), id);
    const candidate = { version: 1, scope: this.scope, current: clone(snapshot),
      previous: record?.current.snapshotId === id ? record.previous : record?.current ?? null };
    const baseline = candidate.previous ?? undefined;
    if (args.baselineId !== undefined && args.baselineId !== baseline?.snapshotId)
      throw invalid("baselineId", "The requested baseline is unknown, expired, unpublished or not a distinct earlier retained snapshot.",
        "Read changes without baselineId for availability; only the retained previous published snapshot may be compared.",
        baseline ? [baseline.snapshotId] : []);
    const status = baseline ? { status: "available", baselineId: baseline.snapshotId } :
      unavailable(gap ? "publication-not-retained" : "first-publication",
        gap ? "The last published baseline was not saved reliably; this frame starts a new comparison history." :
          "No earlier distinct published snapshot is retained yet; inspect the current situation instead.");
    const value = await this.result(project, baseline, status, id, candidate.current);
    await this.markPublished(id);
    try {
      if (this.filename && !equal(candidate, this.record)) {
        await privateDirectory(path.dirname(this.filename));
        await atomicJSON(this.filename, candidate, { compact: true });
      }
      this.record = candidate;
    } catch (error) {
      this.loaded = false;
      return this.result(project, undefined, storageFailure(error, "write"), id);
    }
    return value;
  }
  async markPublished(id) {
    if (this.publishedId !== id) await this.onPublish?.(id);
    this.publishedId = id;
  }
  async publishUnavailable(project, status, id) {
    const value = await this.result(project, undefined, status, id);
    await this.markPublished(id);
    return value;
  }
  async result(project, baseline, baselineStatus, snapshotId, current) {
    const comparison = { ...baselineStatus, snapshotId,
      access: { kind: "changes", ...(baselineStatus.baselineId ? { baselineId: baselineStatus.baselineId } : {}) } };
    const value = await project({ baseline, baselineStatus: comparison, scopeId: this.scopeId, current });
    return value && typeof value === "object" && !Array.isArray(value) ? { ...value, publication: comparison } : value;
  }
}
module.exports = { SnapshotHistory };

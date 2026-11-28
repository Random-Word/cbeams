"use strict";
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { openSync, fsyncSync, closeSync } = require("node:fs");
function isOwnedPrivate(info, platform = process.platform) {
  // Windows storage relies on the configured directory's ACLs, not POSIX metadata.
  return platform === "win32" || (info.uid === process.getuid() && !(info.mode & 0o077));
}
async function syncDirectory(dir, platform = process.platform) {
  if (platform === "win32") return;
  const handle = await fs.open(dir, "r");
  try { await handle.sync(); } finally { await handle.close(); }
}
function syncDirectorySync(dir, platform = process.platform) {
  if (platform === "win32") return;
  const fd = openSync(dir, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
async function syncFile(filename, platform = process.platform) {
  // FlushFileBuffers requires a handle opened for writing.
  const handle = await fs.open(filename, platform === "win32" ? "r+" : "r");
  try { await handle.sync(); } finally { await handle.close(); }
}
async function atomicBytes(filename, bytes) {
  const temp = filename + "." + crypto.randomUUID() + ".tmp";
  try {
    const handle = await fs.open(temp, "wx", 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally { await handle.close(); }
    await fs.rename(temp, filename);
    await syncDirectory(path.dirname(filename));
  } finally { await fs.rm(temp, { force: true }); }
}
async function atomicJSON(filename, value, { compact = false } = {}) {
  return atomicBytes(filename, JSON.stringify(value, null, compact ? undefined : 2) + "\n");
}
async function privateDirectory(dir) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await fs.lstat(dir);
  if (!info.isDirectory() || info.isSymbolicLink() || !isOwnedPrivate(info))
    throw Object.assign(new Error("Session storage must be an owned private directory."), { code: "STORE_PRIVATE" });
}
async function readJSON(filename, optional = false) {
  let info;
  try { info = await fs.lstat(filename); }
  catch (error) { if (optional && error.code === "ENOENT") return null; throw error; }
  if (!info.isFile() || info.isSymbolicLink() || !isOwnedPrivate(info))
    throw Object.assign(new Error("Session data must be an owned private regular file."), { code: "STORE_PRIVATE" });
  return JSON.parse(await fs.readFile(filename, "utf8"));
}
async function lock(dir) {
  await privateDirectory(dir);
  const filename = path.join(dir, "process.lock"), owner = { pid: process.pid, id: crypto.randomUUID() };
  const candidate = filename + "." + owner.id + ".candidate", reclaim = filename + ".reclaim";
  await fs.writeFile(candidate, JSON.stringify(owner), { flag: "wx", mode: 0o600 });
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await fs.link(candidate, filename);
        return async () => {
          if ((await readJSON(filename, true))?.id === owner.id) await fs.unlink(filename);
        };
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        let marker;
        try { marker = await fs.open(reclaim, "wx", 0o600); }
        catch (claim) {
          if (claim.code !== "EEXIST") throw claim;
          throw Object.assign(new Error("Lock recovery is already in progress; inspect an abandoned recovery marker."), { code: "STORE_LOCKED" });
        }
        try {
          const previous = await readJSON(filename, true);
          if (!previous) continue;
          if (!Number.isSafeInteger(previous.pid) || previous.pid <= 0) throw error;
          try { process.kill(previous.pid, 0); }
          catch (probe) {
            if (probe.code !== "ESRCH") throw probe;
            await fs.unlink(filename);
            continue;
          }
          throw Object.assign(new Error("Another process owns this session."), { code: "STORE_LOCKED" });
        } finally { await marker.close(); await fs.unlink(reclaim); }
      }
    }
    throw Object.assign(new Error("Could not acquire session storage."), { code: "STORE_LOCKED" });
  } finally { await fs.unlink(candidate); }
}
module.exports = { atomicBytes, atomicJSON, privateDirectory, readJSON, lock,
  isOwnedPrivate, syncDirectory, syncDirectorySync, syncFile };

"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), { randomUUID } = require("node:crypto");
const { isOwnedPrivate, syncDirectory, syncDirectorySync, syncFile,
  atomicBytes, privateDirectory, readJSON } = require("../durable-store.cjs");

const posixOnly = { skip: process.platform === "win32" };
async function scratch(t) {
  const dir = path.resolve(".test-work", "durable-store-" + randomUUID());
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test("Windows ownership checks ignore POSIX stat fields and directory syncs do not open a path", async t => {
  const missing = path.join(await scratch(t), "missing");
  assert.equal(isOwnedPrivate(null, "win32"), true);
  await syncDirectory(missing, "win32");
  assert.doesNotThrow(() => syncDirectorySync(missing, "win32"));
});

test("POSIX ownership checks require the current UID and no group or other permissions", posixOnly, () => {
  const uid = process.getuid();
  assert.equal(isOwnedPrivate({ uid, mode: 0o100600 }, "linux"), true);
  assert.equal(isOwnedPrivate({ uid: uid + 1, mode: 0o600 }, "linux"), false);
  assert.equal(isOwnedPrivate({ uid, mode: 0o640 }, "linux"), false);
  assert.equal(isOwnedPrivate({ uid, mode: 0o701 }, "linux"), false);
});

test("POSIX directory syncs flush existing directories and preserve filesystem errors", posixOnly, async t => {
  const dir = await scratch(t), missing = path.join(dir, "missing");
  await syncDirectory(dir, "linux");
  syncDirectorySync(dir, "linux");
  await assert.rejects(syncDirectory(missing, "linux"), { code: "ENOENT" });
  assert.throws(() => syncDirectorySync(missing, "linux"), { code: "ENOENT" });
});

test("file sync opens a writable handle only on Windows and closes it even when a flush fails", async t => {
  const failure = Object.assign(new Error("flush failed"), { code: "EIO" });
  const calls = [];
  t.mock.method(fs, "open", async (filename, flags) => {
    calls.push([filename, flags]);
    return {
      async sync() { calls.push("sync"); if (flags === "r+") throw failure; },
      async close() { calls.push("close"); },
    };
  });
  await syncFile("save.json", "linux");
  await assert.rejects(syncFile("save.json", "win32"), { code: "EIO" });
  assert.deepEqual(calls, [["save.json", "r"], "sync", "close", ["save.json", "r+"], "sync", "close"]);
});

test("private storage can create and replace JSON atomically without leaving staging files", async t => {
  const dir = path.join(await scratch(t), "private"), file = path.join(dir, "save.json");
  await privateDirectory(dir);
  await privateDirectory(dir);
  assert.equal(await readJSON(file, true), null);
  await assert.rejects(readJSON(file), { code: "ENOENT" });
  await atomicBytes(file, Buffer.from('{"revision":1}'));
  assert.deepEqual(await readJSON(file), { revision: 1 });
  await atomicBytes(file, Buffer.from('{"revision":2}'));
  await syncFile(file);
  assert.deepEqual(await readJSON(file), { revision: 2 });
  assert.deepEqual(await fs.readdir(dir), ["save.json"]);
  await assert.rejects(privateDirectory(file), { code: "EEXIST" });
  await assert.rejects(readJSON(dir), { code: "STORE_PRIVATE" });
});

test("private storage still rejects shared files, shared directories and symlinked data on POSIX", posixOnly, async t => {
  const dir = path.join(await scratch(t), "private"), file = path.join(dir, "save.json");
  await privateDirectory(dir);
  await atomicBytes(file, "{}");
  const link = path.join(dir, "alias.json");
  await fs.symlink(file, link);
  await assert.rejects(readJSON(link), { code: "STORE_PRIVATE" });
  await fs.chmod(file, 0o644);
  await assert.rejects(readJSON(file), { code: "STORE_PRIVATE" });
  await fs.chmod(dir, 0o755);
  await assert.rejects(privateDirectory(dir), { code: "STORE_PRIVATE" });
});

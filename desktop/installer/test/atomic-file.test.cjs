"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {
  classifyFileFault,
  copyFileAtomic,
  renameWithRetry,
  writeFileAtomic
} = require("../shared/atomic-file.cjs");

async function root(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "morrow-atomic-file-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

async function entries(directory) {
  return (await fs.readdir(directory)).sort();
}

function setPlatform(value) {
  Object.defineProperty(process, "platform", { value, configurable: true });
}

test("writeFileAtomic publishes the exact bytes with a private mode and leaves no temporary", async (t) => {
  const directory = await root(t);
  const destination = path.join(directory, "record.json");
  await writeFileAtomic(destination, "{\"ok\":true}\n", { mode: 0o600 });
  assert.equal(await fs.readFile(destination, "utf8"), "{\"ok\":true}\n");
  if (process.platform !== "win32") assert.equal((await fs.stat(destination)).mode & 0o777, 0o600);
  assert.deepEqual(await entries(directory), ["record.json"]);
});

test("writeFileAtomic removes its temporary file when the rename fails", async (t) => {
  const directory = await root(t);
  const destination = path.join(directory, "record.json");
  const realRename = fs.rename;
  fs.rename = async () => { throw Object.assign(new Error("io"), { code: "EIO" }); };
  try {
    await assert.rejects(() => writeFileAtomic(destination, "bytes", { mode: 0o600 }), (error) => error.code === "EIO");
  } finally {
    fs.rename = realRename;
  }
  assert.deepEqual(await entries(directory), [], "a temporary file was left behind");
});

test("writeFileAtomic refuses the file when the injected hardener says no", async (t) => {
  const directory = await root(t);
  const destination = path.join(directory, "backup.bak");
  await assert.rejects(
    () => writeFileAtomic(destination, "bytes", { mode: 0o600, harden: true, hardenFile: () => false }),
    (error) => error.code === "no_permission"
  );
  assert.deepEqual(await entries(directory), [], "a temporary file was left behind");
});

test("writeFileAtomic refuses an unhardened publish on Windows when no hardener exists", async (t) => {
  const directory = await root(t);
  const destination = path.join(directory, "backup.bak");
  const realPlatform = process.platform;
  setPlatform("win32");
  try {
    await assert.rejects(
      () => writeFileAtomic(destination, "bytes", { mode: 0o600, harden: true }),
      (error) => error.code === "no_permission"
    );
  } finally {
    setPlatform(realPlatform);
  }
  assert.deepEqual(await entries(directory), [], "an unprotected file was left behind");
});

test("renameWithRetry retries a busy Windows rename until it succeeds", async (t) => {
  const directory = await root(t);
  const from = path.join(directory, "from");
  const to = path.join(directory, "to");
  await fs.writeFile(from, "bytes");
  const realRename = fs.rename;
  const realPlatform = process.platform;
  let calls = 0;
  fs.rename = async (...args) => {
    calls += 1;
    if (calls <= 2) throw Object.assign(new Error("busy"), { code: "EPERM" });
    return realRename(...args);
  };
  setPlatform("win32");
  try {
    await renameWithRetry(from, to);
  } finally {
    setPlatform(realPlatform);
    fs.rename = realRename;
  }
  assert.equal(calls, 3);
  assert.equal(await fs.readFile(to, "utf8"), "bytes");
});

test("renameWithRetry waits the full budget then reports file_busy", async (t) => {
  const directory = await root(t);
  const from = path.join(directory, "from");
  const to = path.join(directory, "to");
  await fs.writeFile(from, "bytes");
  const realRename = fs.rename;
  let calls = 0;
  fs.rename = async () => { calls += 1; throw Object.assign(new Error("busy"), { code: "EBUSY" }); };
  const realPlatform = process.platform;
  setPlatform("win32");
  const started = Date.now();
  try {
    await assert.rejects(() => renameWithRetry(from, to), (error) => error.code === "file_busy" && error.path === to);
  } finally {
    setPlatform(realPlatform);
    fs.rename = realRename;
  }
  assert.equal(calls, 6, "five waits and six attempts");
  assert.ok(Date.now() - started >= 300, "the wait budget was not spent");
});

test("renameWithRetry makes one attempt off Windows", async (t) => {
  const directory = await root(t);
  const from = path.join(directory, "from");
  const to = path.join(directory, "to");
  await fs.writeFile(from, "bytes");
  const realRename = fs.rename;
  let calls = 0;
  fs.rename = async () => { calls += 1; throw Object.assign(new Error("busy"), { code: "EPERM" }); };
  const realPlatform = process.platform;
  setPlatform("linux");
  try {
    await assert.rejects(() => renameWithRetry(from, to), (error) => error.code === "EPERM");
  } finally {
    setPlatform(realPlatform);
    fs.rename = realRename;
  }
  assert.equal(calls, 1);
});

test("copyFileAtomic copies through a temporary and leaves the source alone", async (t) => {
  const directory = await root(t);
  const source = path.join(directory, "source");
  const destination = path.join(directory, "destination");
  await fs.writeFile(source, "copied bytes");
  await copyFileAtomic(source, destination);
  assert.equal(await fs.readFile(destination, "utf8"), "copied bytes");
  assert.equal(await fs.readFile(source, "utf8"), "copied bytes");
  assert.deepEqual(await entries(directory), ["destination", "source"]);
});

test("copyFileAtomic copies a read-only source without opening the temporary read-only for sync", async (t) => {
  const directory = await root(t);
  const source = path.join(directory, "source");
  const destination = path.join(directory, "destination");
  await fs.writeFile(source, "readonly source bytes");
  if (process.platform !== "win32") await fs.chmod(source, 0o444);
  const realOpen = fs.open;
  const openedTemporaryModes = [];
  fs.open = async (target, flags, ...rest) => {
    const handle = await realOpen(target, flags, ...rest);
    if (String(target) !== source && String(target) !== directory) {
      openedTemporaryModes.push(flags);
      const realSync = handle.sync.bind(handle);
      handle.sync = async () => {
        if (flags === "r") throw Object.assign(new Error("EPERM: operation not permitted, fsync"), { code: "EPERM" });
        return realSync();
      };
    }
    return handle;
  };
  try {
    await copyFileAtomic(source, destination);
  } finally {
    fs.open = realOpen;
    if (process.platform !== "win32") await fs.chmod(source, 0o600).catch(() => {});
  }
  assert.equal(await fs.readFile(destination, "utf8"), "readonly source bytes");
  assert.ok(openedTemporaryModes.length > 0 && !openedTemporaryModes.includes("r"));
});

test("classifyFileFault names the six file faults and no others", () => {
  assert.equal(classifyFileFault(Object.assign(new Error("busy"), { code: "EBUSY" })), "file_busy");
  assert.equal(classifyFileFault(Object.assign(new Error("denied"), { code: "EACCES" })), "no_permission");
  assert.equal(classifyFileFault(Object.assign(new Error("full"), { code: "ENOSPC" })), "disk_full");
  assert.equal(classifyFileFault(Object.assign(new Error("read only"), { code: "EROFS" })), "read_only");
  assert.equal(classifyFileFault(Object.assign(new Error("gone"), { code: "ENOENT" })), "missing");
  assert.equal(classifyFileFault(new Error("anything else")), "unknown");
});

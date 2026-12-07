"use strict";

// The one owner of whole-file publication. Every module that publishes a file
// writes a uniquely named temporary file in the destination directory, syncs
// it, renames it into place, and removes the temporary on any failure. Windows
// holds a freshly published file open for milliseconds while antivirus and the
// search indexer read it, so the rename is retried there and nowhere else.

const { constants: fsConstants } = require("node:fs");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const RETRYABLE_RENAME_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
// 10 + 20 + 40 + 80 + 160 = 310 ms of waiting across five retries.
const RENAME_RETRY_WAITS_MS = Object.freeze([10, 20, 40, 80, 160]);

const FAULT_CODES = new Set(["file_busy", "no_permission", "disk_full", "read_only", "missing", "unknown"]);

// The one Windows write protection provider, set once at startup. It defaults
// every unexplicit hardening request to the same gateway helpers the installer
// injects, so a caller cannot silently publish an unprotected file on Windows.
let defaultPrivateAccess = null;

function setDefaultPrivateAccess(access) {
  defaultPrivateAccess = access && typeof access === "object" ? access : null;
}

function defaultPrivateAccessFor() {
  return defaultPrivateAccess;
}

function sleep(milliseconds) {
  return new Promise((resolve) => { setTimeout(resolve, milliseconds); });
}

function fileFault(code, target, cause) {
  const error = new Error(code);
  error.code = code;
  error.path = target;
  if (cause) error.cause = cause;
  return error;
}

function temporaryPath(destination) {
  const directory = path.dirname(destination);
  const name = path.basename(destination);
  const random = crypto.randomBytes(8).toString("hex");
  return path.join(directory, `.${name}.${process.pid}.${random}.tmp`);
}

async function syncDirectory(directory) {
  if (process.platform === "win32") return;
  let handle = null;
  try {
    handle = await fs.open(directory, "r");
    await handle.sync();
  } finally {
    await handle?.close().catch(() => {});
  }
}

/**
 * Renames one entry into place. On Windows only, a rename that fails because a
 * reader still holds the file is retried for 310 ms, then reported as a typed
 * `file_busy`. Off Windows the rename is attempted once, matching POSIX
 * semantics where a concurrent reader does not block the rename.
 */
async function renameWithRetry(from, to) {
  const waits = process.platform === "win32" ? RENAME_RETRY_WAITS_MS : [];
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rename(from, to);
      return;
    } catch (error) {
      const retryable = process.platform === "win32" && RETRYABLE_RENAME_CODES.has(error?.code);
      if (!retryable) throw error;
      if (attempt >= waits.length) throw fileFault("file_busy", to, error);
      await sleep(waits[attempt]);
    }
  }
}

/**
 * Publishes `bytes` at `destination` atomically. `mode` is applied to the
 * temporary file before the rename. `harden` asks for the destination to be
 * restricted to this account through the injected `hardenFile`; on Windows a
 * missing hardener refuses the write instead of publishing a readable file.
 */
async function writeFileAtomic(destination, bytes, options = {}) {
  const { mode = 0o600, harden = false, hardenFile = null, trustedRoot: explicitTrustedRoot } = options;
  const fallback = defaultPrivateAccess || {};
  const activeHardenFile = hardenFile || fallback.hardenPrivateFile || null;
  const trustedRoot = explicitTrustedRoot !== undefined ? explicitTrustedRoot : fallback.trustedRoot;
  const directory = path.dirname(destination);
  const temporary = temporaryPath(destination);
  let handle = null;
  let renamed = false;
  try {
    handle = await fs.open(temporary, "wx", mode);
    await handle.writeFile(bytes);
    await handle.sync();
    if (process.platform !== "win32") await handle.chmod(mode).catch(() => {});
    await handle.close();
    handle = null;
    await renameWithRetry(temporary, destination);
    renamed = true;
    await syncDirectory(directory);
    if (harden) {
      if (typeof activeHardenFile !== "function") {
        if (process.platform === "win32") {
          // Never publish a file that was meant to be restricted without a way
          // to restrict it. Off Windows the mode set above is the protection.
          await fs.rm(destination, { force: true }).catch(() => {});
          throw fileFault("no_permission", destination);
        }
      } else {
        const accepted = await activeHardenFile(destination, trustedRoot === undefined ? undefined : { trustedRoot });
        if (accepted !== true) {
          // Never leave a published file that could not be restricted.
          await fs.rm(destination, { force: true }).catch(() => {});
          throw fileFault("no_permission", destination);
        }
      }
    }
  } finally {
    await handle?.close().catch(() => {});
    if (!renamed) await fs.rm(temporary, { force: true }).catch(() => {});
  }
}

const COPY_CHUNK_BYTES = 64 * 1024;

/**
 * Copies `source` to a temporary file beside `destination`, then renames it
 * into place. Streaming into a write-capable temporary handle lets Windows sync
 * the bytes (`FlushFileBuffers` fails on read-only handles) without altering
 * source permissions.
 */
async function copyFileAtomic(source, destination) {
  const directory = path.dirname(destination);
  const temporary = temporaryPath(destination);
  let sourceHandle = null;
  let destinationHandle = null;
  let renamed = false;
  try {
    sourceHandle = await fs.open(source, "r");
    const info = await sourceHandle.stat();
    const mode = process.platform === "win32" ? 0o600 : (info.mode & 0o777) || 0o600;
    destinationHandle = await fs.open(temporary, "wx", mode);
    const buffer = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
    let offset = 0;
    for (;;) {
      const { bytesRead } = await sourceHandle.read(buffer, 0, buffer.length, offset);
      if (bytesRead === 0) break;
      let written = 0;
      while (written < bytesRead) {
        const result = await destinationHandle.write(buffer, written, bytesRead - written, offset + written);
        if (result.bytesWritten === 0) throw fileFault("unknown", destination);
        written += result.bytesWritten;
      }
      offset += bytesRead;
    }
    await destinationHandle.sync();
    await destinationHandle.close();
    destinationHandle = null;
    await sourceHandle.close();
    sourceHandle = null;
    await renameWithRetry(temporary, destination);
    renamed = true;
    await syncDirectory(directory);
  } finally {
    await destinationHandle?.close().catch(() => {});
    await sourceHandle?.close().catch(() => {});
    if (!renamed) await fs.rm(temporary, { force: true }).catch(() => {});
  }
}

/** Copies to an absent destination only, for lock acquisition on filesystems without hard links. */
async function copyFileExclusive(source, destination) {
  await fs.copyFile(source, destination, fsConstants.COPYFILE_EXCL);
}

/**
 * Turns one operating-system failure into the small vocabulary the setup view
 * can explain. `ENOSPC` is a full disk, `EROFS` a read-only place, `ENOENT` an
 * absent file, and a still-busy rename is `file_busy`. Anything else is
 * `unknown` rather than a guess.
 */
function classifyFileFault(error) {
  const code = error?.code;
  if (code === "file_busy" || code === "EBUSY" || code === "EAGAIN") return "file_busy";
  if (code === "EPERM" || code === "EACCES") return "no_permission";
  if (code === "ENOSPC") return "disk_full";
  if (code === "EROFS") return "read_only";
  if (code === "ENOENT") return "missing";
  return FAULT_CODES.has(code) ? code : "unknown";
}

// A self-contained synchronous atomic writer for the two generated launcher
// scripts that run outside this module: the Claude Desktop launcher and the
// runtime-monitor diagnostic launcher. It mirrors writeFileAtomic and
// renameWithRetry above, including the Windows-only retry budget.
const LAUNCHER_ATOMIC_SOURCE = `function writeFileAtomicSync(destination, bytes, mode) {
  const sync = require("node:fs");
  const pathSync = require("node:path");
  const crypto = require("node:crypto");
  const directory = pathSync.dirname(destination);
  const temporary = pathSync.join(directory, "." + pathSync.basename(destination) + "." + process.pid + "." + crypto.randomBytes(8).toString("hex") + ".tmp");
  const waits = process.platform === "win32" ? [10, 20, 40, 80, 160] : [];
  let handle = null;
  let renamed = false;
  try {
    handle = sync.openSync(temporary, "wx", mode);
    sync.writeFileSync(handle, bytes);
    sync.fsyncSync(handle);
    sync.closeSync(handle);
    handle = null;
    for (let attempt = 0; ; attempt += 1) {
      try { sync.renameSync(temporary, destination); break; }
      catch (error) {
        const retryable = process.platform === "win32" && (error.code === "EPERM" || error.code === "EACCES" || error.code === "EBUSY");
        if (!retryable) throw error;
        if (attempt >= waits.length) {
          const busy = new Error("file_busy");
          busy.code = "file_busy";
          busy.path = destination;
          busy.cause = error;
          throw busy;
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waits[attempt]);
      }
    }
    renamed = true;
    if (process.platform !== "win32") {
      let directoryHandle = null;
      try { directoryHandle = sync.openSync(directory, "r"); sync.fsyncSync(directoryHandle); }
      catch {}
      finally { if (directoryHandle !== null) { try { sync.closeSync(directoryHandle); } catch {} } }
    }
    return true;
  } finally {
    if (handle !== null) { try { sync.closeSync(handle); } catch {} }
    if (!renamed) { try { sync.unlinkSync(temporary); } catch {} }
  }
}`;

module.exports = {
  LAUNCHER_ATOMIC_SOURCE,
  classifyFileFault,
  copyFileAtomic,
  copyFileExclusive,
  defaultPrivateAccessFor,
  renameWithRetry,
  setDefaultPrivateAccess,
  writeFileAtomic,
};

"use strict";

// This module deliberately has no Electron dependency. The main process owns the
// electron-updater adapter and the fixed, signed release configuration.
// `createUpdateController` itself performs no file access: main injects the
// update attempt store below, which owns exactly one file.

const crypto = require("node:crypto");
const { constants: fsConstants } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { copyFileExclusive, writeFileAtomic } = require("./atomic-file.cjs");
const { processMatchesExactStart, readProcessStartedAt } = require("./process-lifetime.cjs");
const { parseStrictJson } = require("./strict-utf8.cjs");

const SUPPORTED_PLATFORMS = new Set(["darwin", "win32"]);
const UPDATE_EVENTS = Object.freeze([
  "checking-for-update",
  "update-available",
  "update-not-available",
  "update-downloaded",
  "update-cancelled",
  "error"
]);
const DEFAULT_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const MIN_CHECK_INTERVAL_MS = 15 * 60 * 1000;
const MAX_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const UPDATE_CHECK_TIMEOUT_MS = 2 * 60 * 1000;
const UPDATE_DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000;
// electron-updater downloads the artifact into its cache and stages the install
// from the same volume, so the volume needs room for more than one copy of it.
// This is a bounded headroom check before the download starts, not a
// measurement of the library's exact peak usage.
const REQUIRED_FREE_SPACE_MULTIPLE = 3;
const UPDATE_ATTEMPT_SCHEMA = "morrow.desktop-update-attempt.v1";
const UPDATE_ATTEMPT_FILE = "update-attempt.json";
const MAX_UPDATE_ATTEMPT_BYTES = 4 * 1024;
// The lock serializes every read-check-mutate section of the attempt store
// (conditional write, clear, clearDamaged) across processes as well as within
// one process. The lock names its holder by pid plus exact process start time,
// so a crashed holder's lock is reclaimed only when that identity proves the
// process is gone. The wait below bounds how long a mutation queues behind a
// live holder; age alone never steals a lock.
const UPDATE_ATTEMPT_LOCK_FILE = "update-attempt.json.lock";
const STORE_LOCK_TIMEOUT_MS = 5 * 1000;
const STORE_LOCK_RETRY_MS = 10;
// A lock that is empty, unreadable, or whose holder identity cannot be read is
// given this long to finish being written before it is treated as abandoned.
const STORE_LOCK_UNREADABLE_STALE_MS = 30 * 1000;
// Crashed writes leak their uniquely named temporary files; the next write
// sweeps entries older than this. The window is far longer than any live
// write, so a sweep never removes a concurrent writer's file.
const STALE_TEMP_SWEEP_MS = 30 * 60 * 1000;
// Each install phase owns its own deadline so a hung lease or updater wedges
// only that phase, never the shared install promise. Expiry releases what the
// phase holds: nothing for acquisition (a late grant is released on arrival),
// the lease plus the attempt record for commit; the committed quit phase can
// only settle, never release.
const INSTALL_LEASE_ACQUIRE_TIMEOUT_MS = 30 * 1000;
const INSTALL_LEASE_COMMIT_TIMEOUT_MS = 30 * 1000;
const INSTALL_QUIT_TIMEOUT_MS = 60 * 1000;

function plainSnapshot(state) {
  return {
    schema: "morrow.desktop-update.v1",
    revision: state.revision,
    status: state.status,
    currentVersion: state.currentVersion,
    availableVersion: state.availableVersion,
    automatic: state.automatic,
    reason: state.reason
  };
}

function parseVersion(value) {
  if (typeof value !== "string") return null;
  const match = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(value);
  if (!match) return null;
  const prerelease = match[4] ? match[4].split(".") : [];
  if (prerelease.some((part) => !part || (/^[0-9]+$/.test(part) && part.length > 1 && part.startsWith("0")))) return null;
  return {
    raw: value,
    numeric: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease
  };
}

function compareVersions(left, right) {
  for (let index = 0; index < left.numeric.length; index += 1) {
    if (left.numeric[index] !== right.numeric[index]) return left.numeric[index] > right.numeric[index] ? 1 : -1;
  }
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0;
  if (left.prerelease.length === 0) return 1;
  if (right.prerelease.length === 0) return -1;
  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const a = left.prerelease[index];
    const b = right.prerelease[index];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    if (a === b) continue;
    const aNumeric = /^[0-9]+$/.test(a);
    const bNumeric = /^[0-9]+$/.test(b);
    if (aNumeric && bNumeric) return Number(a) > Number(b) ? 1 : -1;
    if (aNumeric) return -1;
    if (bNumeric) return 1;
    return a > b ? 1 : -1;
  }
  return 0;
}

function boundedInterval(value) {
  if (!Number.isSafeInteger(value)) return DEFAULT_CHECK_INTERVAL_MS;
  return Math.max(MIN_CHECK_INTERVAL_MS, Math.min(MAX_CHECK_INTERVAL_MS, value));
}

function normalizePolicy(value) {
  const input = value && typeof value === "object" ? value : {};
  const feed = input.feed && typeof input.feed === "object" ? input.feed : null;
  const feedId = feed && typeof feed.id === "string" && /^[A-Za-z0-9._-]{1,160}$/.test(feed.id)
    ? feed.id
    : null;
  return Object.freeze({
    enabled: input.enabled === true,
    automatic: input.enabled === true && input.automatic !== false,
    allowPrerelease: input.allowPrerelease === true,
    feedId,
    checkIntervalMs: boundedInterval(input.checkIntervalMs)
  });
}

function normalizeIdentity(adapter) {
  const identity = adapter && adapter.identity;
  if (!identity || typeof identity !== "object") throw new TypeError("update adapter identity is required");
  const current = parseVersion(identity.currentVersion);
  if (!current) throw new TypeError("update adapter currentVersion must be strict SemVer");
  if (typeof identity.platform !== "string") throw new TypeError("update adapter platform is required");
  if (typeof identity.arch !== "string" || identity.arch.length === 0) throw new TypeError("update adapter arch is required");
  const feedId = typeof identity.feedId === "string" && /^[A-Za-z0-9._-]{1,160}$/.test(identity.feedId)
    ? identity.feedId
    : null;
  return Object.freeze({ currentVersion: current.raw, current, platform: identity.platform, arch: identity.arch, feedId });
}

function updaterErrorReason(error, phase) {
  const code = typeof error?.code === "string" ? error.code.toLowerCase() : "";
  const message = typeof error?.message === "string" ? error.message.toLowerCase() : "";
  if (code === "err_update_check_timeout") return "update_check_timeout";
  if (code === "err_update_download_timeout") return "update_download_timeout";
  if (code.includes("cancel") || message.includes("cancel")) return "download_cancelled";
  if (code.includes("generation") || message.includes("generation changed")) return "update_generation_mismatch";
  if (code.includes("signature") || code.includes("checksum") || code.includes("integrity")
    || message.includes("signature") || message.includes("checksum") || message.includes("sha512")
    || message.includes("integrity") || message.includes("code sign")) return "update_verification_failed";
  // A full volume is a specific, recoverable cause with its own message, so it
  // does not become the generic download failure.
  if (code.includes("enospc") || message.includes("enospc") || message.includes("no space left")) return "disk_space_unavailable";
  if (phase === "checking") return "update_check_failed";
  if (phase === "downloading") return "update_download_failed";
  return "update_install_failed";
}

/**
 * The largest artifact size the updater reported for a candidate, or `null`
 * when it reported none. The largest of the reported files bounds the space the
 * download needs; a feed that omits sizes yields no bound at all.
 */
function candidateBytes(info) {
  const sizes = [];
  const files = Array.isArray(info.files) ? info.files : [];
  for (const file of [...files, info]) {
    if (file && typeof file === "object" && Number.isSafeInteger(file.size) && file.size > 0) sizes.push(file.size);
  }
  return sizes.length > 0 ? Math.max(...sizes) : null;
}

function candidateFrom(value) {
  if (!value || typeof value !== "object") return null;
  const info = value.updateInfo && typeof value.updateInfo === "object" ? value.updateInfo : value;
  return {
    version: typeof info.version === "string" ? info.version : null,
    platform: typeof info.platform === "string" ? info.platform : null,
    arch: typeof info.arch === "string" ? info.arch : null,
    size: candidateBytes(info)
  };
}

/**
 * The record Morrow writes before it hands a verified update to the updater and
 * reads on the next start. A record that does not parse, that names the same
 * version twice, or that carries no usable timestamp describes no attempt this
 * app can act on, so it is refused instead of guessed.
 */
function updateAttemptRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (value.schema !== UPDATE_ATTEMPT_SCHEMA) return null;
  const from = parseVersion(value.fromVersion);
  const to = parseVersion(value.toVersion);
  if (!from || !to || from.raw === to.raw) return null;
  if (typeof value.at !== "string" || !Number.isFinite(Date.parse(value.at))) return null;
  return Object.freeze({ schema: UPDATE_ATTEMPT_SCHEMA, fromVersion: from.raw, toVersion: to.raw, at: value.at });
}

function sameUpdateAttempt(left, right) {
  return Boolean(left && right
    && left.schema === right.schema
    && left.fromVersion === right.fromVersion
    && left.toVersion === right.toVersion
    && left.at === right.at);
}

function attemptState(status, record = null, reason = null) {
  return Object.freeze({ status, record, reason });
}

function privateStateEntry(info, kind, platform) {
  if (!info || (kind === "directory" ? !info.isDirectory() : !info.isFile()) || info.isSymbolicLink()) return false;
  if (typeof process.getuid === "function" && info.uid !== process.getuid()) return false;
  if (platform !== "win32" && (info.mode & 0o077) !== 0) return false;
  return true;
}

async function privateStateDirectory(stateDirectory, context) {
  let info;
  try { info = await fs.lstat(stateDirectory); }
  catch (error) {
    return error?.code === "ENOENT"
      ? attemptState("absent")
      : attemptState("damaged", null, "update_attempt_state_unreadable");
  }
  if (!privateStateEntry(info, "directory", context.platform)) {
    return attemptState("damaged", null, "update_attempt_state_not_private");
  }
  if (context.windows && !context.windows.directoryAccepted(stateDirectory)) {
    return attemptState("damaged", null, "update_attempt_state_not_private");
  }
  return attemptState("valid");
}

async function ensurePrivateStateDirectory(stateDirectory, context) {
  await fs.mkdir(stateDirectory, { recursive: true, mode: 0o700 });
  const info = await fs.lstat(stateDirectory);
  if (!info.isDirectory() || info.isSymbolicLink()
    || (typeof process.getuid === "function" && info.uid !== process.getuid())) {
    throw new Error("update attempt state directory is invalid");
  }
  if (context.platform !== "win32") {
    await fs.chmod(stateDirectory, 0o700);
    if (!privateStateEntry(await fs.lstat(stateDirectory), "directory", context.platform)) {
      throw new Error("update attempt state directory is not private");
    }
  } else if (context.windows && !context.windows.hardenDirectory(stateDirectory)) {
    throw new Error("update attempt state directory is not private");
  }
}

async function boundedFileBytes(handle) {
  const output = Buffer.alloc(MAX_UPDATE_ATTEMPT_BYTES + 1);
  let offset = 0;
  while (offset < output.byteLength) {
    const { bytesRead } = await handle.read(output, offset, output.byteLength - offset, offset);
    if (bytesRead === 0) break;
    offset += bytesRead;
  }
  return offset > MAX_UPDATE_ATTEMPT_BYTES ? null : output.subarray(0, offset);
}

async function syncDirectory(directory, platform) {
  if (platform === "win32") return;
  const handle = await fs.open(directory, "r");
  try { await handle.sync(); } finally { await handle.close(); }
}

/**
 * Windows durability limits, documented where they bite: Node cannot open a
 * directory for FlushFileBuffers, so the directory entry recording a rename
 * or unlink is only as durable as the OS page cache and a crash can lose it.
 * The file itself is fsynced before the rename (see `write`) and again after
 * the commit below, so at worst the next start re-reads the old record or
 * absence and reconciles from there. Best effort: a missing file means
 * another mutation already moved on, which the confirming read reports.
 */
async function syncCommittedFile(file) {
  let handle = null;
  try {
    handle = await fs.open(file, "r");
    await handle.sync();
  } catch {
    /* Durability hint only; the confirming read is the real check. */
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function syncCommit(stateDirectory, file, platform) {
  if (platform === "win32") {
    await syncCommittedFile(file);
    return;
  }
  await syncDirectory(stateDirectory, platform);
}

/**
 * Removes this record's temporary files left by crashed writes. Only entries
 * with this record's prefix, that are plain files (never a symlink or
 * directory), and that are older than any live write are removed, and every
 * failure is swallowed: the sweep is hygiene, never part of the commit.
 */
async function sweepStaleTemporaryFiles(stateDirectory, file) {
  let entries;
  try { entries = await fs.readdir(stateDirectory); }
  catch { return; }
  const prefix = `${path.basename(file)}.tmp-`;
  const now = Date.now();
  for (const entry of entries) {
    if (!entry.startsWith(prefix)) continue;
    const candidate = path.join(stateDirectory, entry);
    try {
      const info = await fs.lstat(candidate);
      if (!info.isFile() || info.isSymbolicLink()) continue;
      if (now - info.mtimeMs < STALE_TEMP_SWEEP_MS) continue;
      await fs.rm(candidate);
    } catch {
      /* A later write retries the sweep. */
    }
  }
}

function lockSleep(milliseconds) {
  // The sleep holds the event loop on purpose: a waiter parked here can be the only pending
  // work, and an unref'd timer would let the process exit instead of retrying the lock.
  return new Promise((resolve) => { setTimeout(resolve, milliseconds); });
}

let ownProcessStartedAtPromise = null;

/** The exact start instant of this process, cached for the whole process. */
async function ownProcessStartedAt() {
  if (!ownProcessStartedAtPromise) {
    ownProcessStartedAtPromise = readProcessStartedAt(process.pid)
      .then((at) => (Number.isFinite(at) ? new Date(at).toISOString() : null))
      .catch(() => null);
  }
  return ownProcessStartedAtPromise;
}

/**
 * Removes a lock only when its recorded pid plus exact process start time
 * prove the holder is gone. A lock that cannot be read, that is not a plain
 * file, or whose holder is alive or ambiguous stays. Age alone never
 * reclaims: an update check may legitimately run longer than 30 seconds.
 */
async function removeLockFile(lockPath) {
  try { await fs.rm(lockPath, { force: true }); }
  catch { return false; }
  return true;
}

async function reclaimAbandonedLock(lockPath) {
  let info;
  try { info = await fs.lstat(lockPath); }
  catch { return true; }
  if (!info.isFile() || info.isSymbolicLink()) return false;
  const age = Date.now() - info.mtimeMs;
  let holder = null;
  try { holder = JSON.parse(await fs.readFile(lockPath, "utf8")); }
  catch { holder = null; }
  const readable = holder && typeof holder === "object" && !Array.isArray(holder)
    && Number.isSafeInteger(holder.pid) && holder.pid > 0
    && typeof holder.processStartedAt === "string"
    && typeof holder.createdAt === "string";
  // An empty or corrupt lock may be a holder that is still writing it. Only
  // time turns that into evidence; a live identity never does.
  if (!readable) return age > STORE_LOCK_UNREADABLE_STALE_MS ? removeLockFile(lockPath) : false;
  const alive = await processMatchesExactStart(holder.pid, holder.processStartedAt);
  if (alive === false) return removeLockFile(lockPath);
  // An ambiguous identity cannot prove the holder is gone, so only an
  // unreadable-age lock is reclaimed.
  if (alive === null) return age > STORE_LOCK_UNREADABLE_STALE_MS ? removeLockFile(lockPath) : false;
  return false;
}

/**
 * Creates the lock with its holder already written. The temporary holder is
 * complete and synced before it is linked into place, so a reader never sees
 * an empty lock from a live writer. A hard link refuses an existing lock,
 * which is the exclusive acquisition. File systems without hard links fall
 * back to an exclusive copy of the same complete bytes.
 */
async function createLockFile(lockPath, holder) {
  const temporary = `${lockPath}.tmp-${crypto.randomUUID()}`;
  let handle = null;
  try {
    handle = await fs.open(temporary, "wx", 0o600);
    await handle.writeFile(`${JSON.stringify(holder)}\n`);
    await handle.sync();
    await handle.close();
    handle = null;
    try {
      await fs.link(temporary, lockPath);
      return true;
    } catch (error) {
      if (error?.code === "EEXIST") return false;
      if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "ENOSYS"].includes(error?.code)) throw error;
      try {
        await copyFileExclusive(temporary, lockPath);
        return true;
      } catch (copyError) {
        if (copyError?.code === "EEXIST") return false;
        throw copyError;
      }
    }
  } finally {
    await handle?.close().catch(() => {});
    await fs.rm(temporary, { force: true }).catch(() => {});
  }
}

async function acquireStoreLock(lockPath) {
  const deadline = Date.now() + STORE_LOCK_TIMEOUT_MS;
  const holder = {
    pid: process.pid,
    processStartedAt: await ownProcessStartedAt(),
    createdAt: new Date().toISOString()
  };
  for (;;) {
    // A write failure is reported, never swallowed: a lock without its holder
    // record is the state that strands every later writer.
    if (await createLockFile(lockPath, holder)) return;
    if (await reclaimAbandonedLock(lockPath)) continue;
    if (Date.now() >= deadline) {
      const error = new Error("update attempt store is busy");
      error.code = "update_busy";
      error.path = lockPath;
      throw error;
    }
    await lockSleep(STORE_LOCK_RETRY_MS);
  }
}

async function withStoreLock(lockPath, run) {
  await acquireStoreLock(lockPath);
  try { return await run(); }
  finally { await fs.rm(lockPath, { force: true }).catch(() => undefined); }
}

async function pathIdentity(candidate) {
  try {
    const info = await fs.lstat(candidate);
    return { dev: info.dev, ino: info.ino, size: info.size, mtimeMs: info.mtimeMs };
  } catch {
    return null;
  }
}

function samePathIdentity(left, right) {
  return Boolean(left && right
    && left.dev === right.dev && left.ino === right.ino
    && left.size === right.size && left.mtimeMs === right.mtimeMs);
}

/**
 * The Windows access-control checks the store enforces itself, so it never
 * relies on a hardening step startup may have skipped. The three functions
 * are gateway-core's `privateDirectoryAccessAccepted`,
 * `privateFileAccessAccepted`, and `hardenPrivateDirectory`, injected by main.
 * On win32 the injection is required: without it there is no ACL check and no
 * hardening, so the store fails closed instead of keeping shape-only checks.
 * Any other platform ignores the injection because POSIX mode checks decide.
 */
function normalizeWindowsPrivateAccess(value, { platform, trustedRoot }) {
  if (value === undefined || value === null) {
    if (platform === "win32") throw new TypeError("update attempt windows access is required on win32");
    return null;
  }
  if (typeof value !== "object"
    || typeof value.privateDirectoryAccessAccepted !== "function"
    || typeof value.privateFileAccessAccepted !== "function"
    || typeof value.hardenPrivateDirectory !== "function") {
    throw new TypeError("update attempt windows access is incomplete");
  }
  if (platform !== "win32") return null;
  const options = trustedRoot === null ? {} : { trustedRoot };
  return Object.freeze({
    directoryAccepted: (directory) => value.privateDirectoryAccessAccepted(directory, options) === true,
    fileAccepted: (file, mode) => value.privateFileAccessAccepted(file, mode, options) === true,
    hardenDirectory: (directory) => value.hardenPrivateDirectory(directory, options) === true
  });
}

/**
 * The one file this contract owns: `State/update-attempt.json`. It records the
 * version Morrow was running and the version it handed to the updater, so the
 * next start can tell a completed update from a new version that never started.
 * It holds no user data and no updater path.
 */
function createUpdateAttemptStore({ stateDirectory, trustedRoot = null, platform = process.platform, windowsPrivateAccess = null } = {}) {
  if (typeof stateDirectory !== "string" || !path.isAbsolute(stateDirectory)) {
    throw new TypeError("update attempt stateDirectory must be an absolute path");
  }
  if (trustedRoot !== null && (typeof trustedRoot !== "string" || !path.isAbsolute(trustedRoot))) {
    throw new TypeError("update attempt trustedRoot must be an absolute path");
  }
  const context = {
    platform,
    windows: normalizeWindowsPrivateAccess(windowsPrivateAccess, { platform, trustedRoot })
  };
  const file = path.join(stateDirectory, UPDATE_ATTEMPT_FILE);
  const lockFile = path.join(stateDirectory, UPDATE_ATTEMPT_LOCK_FILE);
  async function read() {
    const directory = await privateStateDirectory(stateDirectory, context);
    if (directory.status !== "valid") return directory;
    let linkInfo;
    try { linkInfo = await fs.lstat(file); }
    catch (error) {
      return error?.code === "ENOENT"
        ? attemptState("absent")
        : attemptState("damaged", null, "update_attempt_unreadable");
    }
    // Privacy is checked before size: an over-large group/world-readable file
    // is a privacy failure first, and reporting only its size would hide that.
    if (!privateStateEntry(linkInfo, "file", platform)) {
      return attemptState("damaged", null, "update_attempt_not_private");
    }
    if (linkInfo.size > MAX_UPDATE_ATTEMPT_BYTES) {
      return attemptState("damaged", null, "update_attempt_too_large");
    }
    if (context.windows && !context.windows.fileAccepted(file, linkInfo.mode)) {
      return attemptState("damaged", null, "update_attempt_not_private");
    }
    let handle = null;
    try {
      const flags = fsConstants.O_RDONLY | (platform === "win32" ? 0 : fsConstants.O_NOFOLLOW || 0);
      handle = await fs.open(file, flags);
      const openedInfo = await handle.stat();
      // Windows has no O_NOFOLLOW, so a symlink swapped in between the lstat
      // and the open would be followed silently. The size and mtime equality
      // below is the swap detector that stays valid on win32: the same file
      // always reports both identically, while a swapped-in link or a
      // concurrent replacement almost surely differs in at least one (and any
      // concurrent replacement is correctly refused either way).
      if (!privateStateEntry(openedInfo, "file", platform)
        || openedInfo.dev !== linkInfo.dev || openedInfo.ino !== linkInfo.ino
        || openedInfo.size !== linkInfo.size || openedInfo.mtimeMs !== linkInfo.mtimeMs
        || openedInfo.size > MAX_UPDATE_ATTEMPT_BYTES) {
        return attemptState("damaged", null, "update_attempt_changed_or_invalid");
      }
      const bytes = await boundedFileBytes(handle);
      if (!bytes) return attemptState("damaged", null, "update_attempt_too_large");
      let parsed;
      try { parsed = parseStrictJson(bytes, "desktop update attempt"); }
      catch { return attemptState("damaged", null, "update_attempt_invalid"); }
      const record = updateAttemptRecord(parsed);
      return record
        ? attemptState("valid", record)
        : attemptState("damaged", null, "update_attempt_invalid");
    } catch {
      return attemptState("damaged", null, "update_attempt_unreadable");
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }
  return Object.freeze({
    read,
    async write(attempt, options = {}) {
      const record = updateAttemptRecord({ ...attempt, schema: UPDATE_ATTEMPT_SCHEMA });
      if (!record) throw new TypeError("update attempt record is invalid");
      const expected = options.expected === undefined ? null : updateAttemptRecord(options.expected);
      if (options.expected !== undefined && !expected) throw new TypeError("expected update attempt record is invalid");
      await ensurePrivateStateDirectory(stateDirectory, context);
      await sweepStaleTemporaryFiles(stateDirectory, file);
      // The read-check-commit section holds the lock: without it two writers
      // holding the same expectation both pass the check and the last write
      // wins silently.
      await withStoreLock(lockFile, async () => {
        if (expected) {
          const current = await read();
          if (current.status !== "valid" || !sameUpdateAttempt(current.record, expected)) throw new Error("update attempt ownership changed");
          await writeFileAtomic(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
        } else {
          // A default write refuses to replace an existing record. The hard
          // link publishes the finished bytes only when the path is still
          // absent, so a concurrent first writer wins whole.
          const temporary = `${file}.tmp-${crypto.randomUUID()}`;
          let handle = null;
          try {
            handle = await fs.open(temporary, "wx", 0o600);
            await handle.writeFile(`${JSON.stringify(record)}\n`);
            await handle.sync();
            await handle.close();
            handle = null;
            await fs.link(temporary, file);
            await fs.rm(temporary, { force: true });
          } finally {
            await handle?.close().catch(() => undefined);
            await fs.rm(temporary, { force: true }).catch(() => undefined);
          }
        }
        if (platform !== "win32") await fs.chmod(file, 0o600);
        await syncCommit(stateDirectory, file, platform);
      });
      const written = await read();
      if (written.status !== "valid" || !sameUpdateAttempt(written.record, record)) throw new Error("update attempt write is unconfirmed");
      return written.record;
    },
    async clear(expectedValue) {
      const expected = updateAttemptRecord(expectedValue);
      if (!expected) throw new TypeError("expected update attempt record is invalid");
      const current = await read();
      if (current.status !== "valid" || !sameUpdateAttempt(current.record, expected)) return false;
      // The identity is re-verified under the lock just before the unlink: a
      // record written between the first read and the unlink must survive.
      return withStoreLock(lockFile, async () => {
        const reverified = await read();
        if (reverified.status !== "valid" || !sameUpdateAttempt(reverified.record, expected)) return false;
        await fs.rm(file, { force: true });
        await syncDirectory(stateDirectory, platform);
        return (await read()).status === "absent";
      });
    },
    async clearDamaged() {
      const current = await read();
      if (current.status === "absent") return true;
      if (current.status === "valid") return false;
      const damagedIdentity = await pathIdentity(file);
      // Under the lock the state is re-read and only the same damaged
      // identity is unlinked: a valid record written concurrently is left
      // alone, and a changed-but-still-damaged file is left for the next
      // repair pass to re-verify from scratch.
      return withStoreLock(lockFile, async () => {
        const reverified = await read();
        if (reverified.status === "absent") return true;
        if (reverified.status === "valid") return false;
        if (damagedIdentity && !samePathIdentity(await pathIdentity(file), damagedIdentity)) return false;
        await fs.rm(file, { force: true });
        await syncDirectory(stateDirectory, platform);
        return (await read()).status === "absent";
      });
    }
  });
}

function normalizeAttemptStore(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || typeof value.read !== "function"
    || typeof value.write !== "function" || typeof value.clear !== "function") {
    throw new TypeError("update attempt store is incomplete");
  }
  // `clearDamaged` is optional: only the on-disk store removes an unreadable
  // record after repair. A store without it keeps a damaged record blocked.
  return value;
}

function normalizeAttemptState(value) {
  // Older injected stores used `null` for confirmed absence. The on-disk store
  // always returns the explicit state above; accepting the old empty value here
  // keeps the controller API compatible without turning any read failure into
  // absence.
  if (value === null) return attemptState("absent");
  if (!value || typeof value !== "object" || Array.isArray(value)) return attemptState("damaged", null, "update_attempt_state_invalid");
  if (value.status === "absent") return attemptState("absent");
  if (value.status === "damaged") return attemptState("damaged", null, typeof value.reason === "string" ? value.reason : "update_attempt_state_invalid");
  if (value.status !== "valid") return attemptState("damaged", null, "update_attempt_state_invalid");
  const record = updateAttemptRecord(value.record);
  return record ? attemptState("valid", record) : attemptState("damaged", null, "update_attempt_state_invalid");
}

function createUpdateController({
  adapter,
  policy,
  acquireRestartLease,
  releaseRestartLease,
  commitRestartLease,
  updateAttempts,
  confirmUpdatedRuntime,
  clock
} = {}) {
  if (!adapter || typeof adapter !== "object") throw new TypeError("update adapter is required");
  if (typeof adapter.checkForUpdates !== "function" || typeof adapter.downloadUpdate !== "function"
    || typeof adapter.quitAndInstall !== "function" || typeof adapter.on !== "function") {
    throw new TypeError("update adapter is incomplete");
  }
  if (typeof acquireRestartLease !== "function") throw new TypeError("acquireRestartLease is required");
  if (typeof releaseRestartLease !== "function") throw new TypeError("releaseRestartLease is required");
  if (typeof commitRestartLease !== "function") throw new TypeError("commitRestartLease is required");

  const identity = normalizeIdentity(adapter);
  const settings = normalizePolicy(policy);
  const attempts = normalizeAttemptStore(updateAttempts);
  if (attempts && typeof confirmUpdatedRuntime !== "function") {
    throw new TypeError("confirmUpdatedRuntime is required with an update attempt store");
  }
  const timers = clock && typeof clock === "object" ? clock : globalThis;
  const state = {
    revision: 0,
    status: "unavailable",
    currentVersion: identity.currentVersion,
    availableVersion: null,
    automatic: settings.automatic,
    reason: null
  };
  const subscribers = new Set();
  const unlisteners = [];
  let started = false;
  let interval = null;
  let checkPromise = null;
  let downloadPromise = null;
  let checkBoundary = null;
  let downloadBoundary = null;
  let installPromise = null;
  let lifecycleGeneration = 0;
  let checkGeneration = null;
  let downloadGeneration = null;
  let downloadStarted = false;
  // The size the updater reported for the candidate now in `available`. Only
  // `acceptCandidate` reaches that status, and only `download` reads this.
  let acceptedBytes = null;
  let attemptReconciliationTerminal = attempts === null;
  let attemptReconciliationPromise = null;
  let restartCommitted = false;
  let restartRecoveryBlocked = false;
  // A recorded update that did not start blocks automatic checking, so Morrow
  // reports what happened and waits for the person to ask for the retry instead
  // of downloading the same version again on its own.
  let automaticCheckBlocked = false;
  let unresolvedAttemptBlocked = false;

  function publish() {
    state.revision = Math.min(Number.MAX_SAFE_INTEGER, state.revision + 1);
    const snapshot = plainSnapshot(state);
    for (const listener of subscribers) {
      try { listener(snapshot); } catch { /* UI listeners are not trusted update control flow. */ }
    }
    return snapshot;
  }

  function transition(status, availableVersion, reason) {
    if (state.status === status && state.availableVersion === availableVersion && state.reason === reason) {
      return plainSnapshot(state);
    }
    state.status = status;
    state.availableVersion = availableVersion;
    state.reason = reason;
    return publish();
  }

  function operationError(code, message) {
    return Object.assign(new Error(message), { code });
  }

  function beginBoundedOperation(run, timeoutMs, timeoutError) {
    let settled = false;
    let rejectInterruption;
    const interruption = new Promise((_resolve, reject) => { rejectInterruption = reject; });
    const boundary = {
      adapterCancelled: false,
      interrupt(error, cancelAdapter = false) {
        if (settled) return false;
        if (cancelAdapter && !boundary.adapterCancelled) {
          boundary.adapterCancelled = true;
          try { adapter.cancelUpdate?.(); } catch { /* The owned deadline still settles. */ }
        }
        settled = true;
        rejectInterruption(error);
        return true;
      }
    };
    const timer = typeof timers.setTimeout === "function"
      ? timers.setTimeout(() => boundary.interrupt(timeoutError, true), timeoutMs)
      : globalThis.setTimeout(() => boundary.interrupt(timeoutError, true), timeoutMs);
    boundary.promise = Promise.race([Promise.resolve().then(run), interruption])
      .finally(() => {
        settled = true;
        if (typeof timers.clearTimeout === "function") timers.clearTimeout(timer);
        else globalThis.clearTimeout(timer);
      });
    return boundary;
  }

  /**
   * Runs one install phase under its own deadline. Unlike the check/download
   * boundary there is no adapter cancellation to issue: expiry rejects with
   * `timeoutError` and the install chain releases what that phase holds. Work
   * that settles after expiry reports through `onLateSettle` (a late grant is
   * released instead of used) and a late rejection is swallowed, never an
   * unhandled rejection.
   */
  function boundedInstallPhase(run, timeoutMs, timeoutError, onLateSettle = null) {
    const work = Promise.resolve().then(run);
    let timer = null;
    const clearTimer = () => {
      if (typeof timers.clearTimeout === "function") timers.clearTimeout(timer);
      else globalThis.clearTimeout(timer);
    };
    const expiry = new Promise((_resolve, reject) => {
      const fire = () => {
        work.then(
          (value) => { try { onLateSettle?.(value); } catch { /* A late grant needs no retry. */ } },
          () => { /* Expiry already settled the phase. */ }
        );
        reject(timeoutError);
      };
      timer = typeof timers.setTimeout === "function"
        ? timers.setTimeout(fire, timeoutMs)
        : globalThis.setTimeout(fire, timeoutMs);
    });
    return Promise.race([work, expiry]).finally(clearTimer);
  }

  function admissionReason() {
    if (!settings.enabled) return "updates_disabled";
    if (!SUPPORTED_PLATFORMS.has(identity.platform)) return "unsupported_platform";
    if (!settings.feedId || !identity.feedId || settings.feedId !== identity.feedId) return "owned_feed_unavailable";
    return null;
  }

  function setUnavailableIfNeeded() {
    const reason = admissionReason();
    if (reason) transition("unavailable", null, reason);
    return reason;
  }

  function candidateReason(candidate) {
    const next = parseVersion(candidate?.version);
    if (!next) return "update_version_invalid";
    if (candidate.platform && candidate.platform !== identity.platform) return "update_platform_mismatch";
    if (candidate.arch && candidate.arch !== identity.arch) return "update_arch_mismatch";
    if (!settings.allowPrerelease && identity.current.prerelease.length === 0 && next.prerelease.length > 0) {
      return "update_prerelease_unavailable";
    }
    if (compareVersions(next, identity.current) <= 0) return "update_version_not_newer";
    return null;
  }

  function acceptCandidate(value) {
    if (setUnavailableIfNeeded()) return false;
    if (unresolvedAttemptBlocked) return false;
    if (state.status === "ready") return true;
    const candidate = candidateFrom(value);
    const reason = candidateReason(candidate);
    if (reason) {
      transition("error", null, reason);
      return false;
    }
    acceptedBytes = candidate.size;
    transition("available", candidate.version, null);
    return true;
  }

  /**
   * Whether the updater cache volume has room for this candidate. An updater
   * that reports no size, and a computer that does not report its free space,
   * both leave this unmeasured; the download proceeds and a full volume is then
   * reported by its `ENOSPC` failure instead.
   */
  async function freeSpaceAdmits() {
    if (acceptedBytes === null || typeof adapter.freeCacheBytes !== "function") return true;
    let free = null;
    try { free = await adapter.freeCacheBytes(); }
    catch { return true; }
    if (!Number.isSafeInteger(free) || free < 0) return true;
    return free >= acceptedBytes * REQUIRED_FREE_SPACE_MULTIPLE;
  }

  function handleError(error, phase) {
    const reason = updaterErrorReason(error, phase);
    if (reason === "download_cancelled") {
      transition("available", state.availableVersion, reason);
      return;
    }
    if (phase === "installing" && state.availableVersion) {
      if (restartCommitted) {
        transition("installing", state.availableVersion, reason);
        return;
      }
      transition("ready", state.availableVersion, reason);
      return;
    }
    transition("error", null, reason);
  }

  function bindEvents() {
    if (started) return;
    started = true;
    const handlers = {
      "checking-for-update": () => {
        if (checkGeneration === lifecycleGeneration
          && !admissionReason() && !unresolvedAttemptBlocked && state.status !== "ready") transition("checking", null, null);
      },
      "update-available": (info) => {
        if (checkGeneration === lifecycleGeneration) acceptCandidate(info);
      },
      "update-not-available": () => {
        if (checkGeneration === lifecycleGeneration
          && !setUnavailableIfNeeded() && !unresolvedAttemptBlocked && state.status !== "ready") transition("idle", null, "up_to_date");
      },
      "update-downloaded": (info) => {
        if (downloadGeneration !== lifecycleGeneration || !downloadStarted || state.status !== "downloading") return;
        if (setUnavailableIfNeeded() || unresolvedAttemptBlocked) return;
        const candidate = candidateFrom(info);
        if (!candidate?.version || candidate.version !== state.availableVersion || candidateReason(candidate)) {
          transition("error", null, "update_generation_mismatch");
          return;
        }
        // Readiness belongs to the matching download promise. electron-updater
        // emits this event before that promise finishes its staging work.
      },
      "update-cancelled": () => {
        if (downloadGeneration === lifecycleGeneration && downloadStarted
          && !setUnavailableIfNeeded() && !unresolvedAttemptBlocked && state.status !== "ready") {
          transition("available", state.availableVersion, "download_cancelled");
        }
      },
      error: (error) => {
        const activeOperation = checkGeneration === lifecycleGeneration
          || (downloadGeneration === lifecycleGeneration && downloadStarted)
          || state.status === "installing";
        if (activeOperation && !setUnavailableIfNeeded() && !unresolvedAttemptBlocked && state.status !== "ready") {
          handleError(error, state.status);
        }
      }
    };
    for (const event of UPDATE_EVENTS) {
      const unsubscribe = adapter.on(event, handlers[event]);
      if (typeof unsubscribe === "function") unlisteners.push(unsubscribe);
    }
  }

  async function check() {
    bindEvents();
    if (setUnavailableIfNeeded()) return plainSnapshot(state);
    // Startup reconciliation cannot prove that this process's in-flight commit
    // was reversed. Preserve its fence until the next process starts.
    if (restartRecoveryBlocked) return plainSnapshot(state);
    if (unresolvedAttemptBlocked) {
      await reconcileAttempt();
      if (unresolvedAttemptBlocked) return plainSnapshot(state);
    }
    // An explicit check is the person asking to try the update again, so it
    // lifts the block a failed launch put on automatic checking.
    automaticCheckBlocked = false;
    if (state.status === "ready") return plainSnapshot(state);
    if (checkPromise || downloadPromise || installPromise) return checkPromise || downloadPromise || installPromise;
    const generation = lifecycleGeneration;
    checkGeneration = generation;
    transition("checking", null, null);
    const boundary = beginBoundedOperation(
      () => adapter.checkForUpdates(),
      UPDATE_CHECK_TIMEOUT_MS,
      operationError("ERR_UPDATE_CHECK_TIMEOUT", "desktop update check timed out")
    );
    checkBoundary = boundary;
    const pending = boundary.promise
      .then((result) => {
        if (generation !== lifecycleGeneration) return plainSnapshot(state);
        const candidate = candidateFrom(result);
        if (result && result.isUpdateAvailable === false) {
          if (state.status === "checking" || state.status === "available") transition("idle", null, "up_to_date");
        } else if (candidate?.version) {
          if (state.status === "checking" || state.status === "available") acceptCandidate(candidate);
        } else if (state.status === "checking") {
          transition("idle", null, "up_to_date");
        }
        // electron-updater emits update-available before checkForUpdates resolves
        // with its CancellationToken. Start an automatic download only after the
        // adapter has received that result, so a cancellation applies to this
        // exact discovery/download pair.
        if (settings.automatic && state.status === "available" && state.availableVersion) void download();
        return plainSnapshot(state);
      })
      .catch((error) => {
        if (generation === lifecycleGeneration) handleError(error, "checking");
        return plainSnapshot(state);
      })
      .finally(() => {
        if (checkPromise === pending) checkPromise = null;
        if (checkBoundary === boundary) checkBoundary = null;
        if (checkGeneration === generation) checkGeneration = null;
      });
    checkPromise = pending;
    return pending;
  }

  async function download() {
    if (setUnavailableIfNeeded()) return plainSnapshot(state);
    if (unresolvedAttemptBlocked) return plainSnapshot(state);
    if (downloadPromise || installPromise) return downloadPromise || installPromise;
    if (state.status !== "available" || !state.availableVersion) return plainSnapshot(state);
    const version = state.availableVersion;
    const generation = lifecycleGeneration;
    downloadGeneration = generation;
    downloadStarted = false;
    const boundary = beginBoundedOperation(
      async () => {
        const admitted = await freeSpaceAdmits();
        if (generation !== lifecycleGeneration) return plainSnapshot(state);
        if (!admitted) return transition("error", null, "disk_space_unavailable");
        transition("downloading", version, null);
        downloadStarted = true;
        await adapter.downloadUpdate();
        if (generation !== lifecycleGeneration) return plainSnapshot(state);
        if (state.status === "downloading") transition("ready", version, null);
        return plainSnapshot(state);
      },
      UPDATE_DOWNLOAD_TIMEOUT_MS,
      operationError("ERR_UPDATE_DOWNLOAD_TIMEOUT", "desktop update download timed out")
    );
    downloadBoundary = boundary;
    const pending = boundary.promise
      .catch((error) => {
        if (generation === lifecycleGeneration) {
          const reason = updaterErrorReason(error, "downloading");
          if (reason === "update_download_timeout") {
            if (state.status === "downloading" || (state.status === "available" && state.reason === null)) {
              transition("available", version, reason);
            }
          } else {
            handleError(error, "downloading");
          }
        }
        return plainSnapshot(state);
      })
      .finally(() => {
        if (downloadPromise === pending) downloadPromise = null;
        if (downloadBoundary === boundary) downloadBoundary = null;
        if (downloadGeneration === generation) {
          downloadGeneration = null;
          downloadStarted = false;
        }
      });
    downloadPromise = pending;
    return pending;
  }

  /**
   * Resolves the recorded install attempt from the last run. Calls share the
   * active reconciliation and memoize it only after one terminal outcome.
   *
   * The running version equal to the version the updater installed is the only
   * case that can complete the update, and it completes only when the runtime
   * check main supplies proves the sealed payload and a gateway that answered.
   * An unproven runtime keeps the record: the runtime status Morrow already
   * reports is the state that asks for a repair, and this controller never
   * reports the update finished without that proof. The running version equal
   * to the version Morrow started from means the new version did not start.
   * A record naming neither version cannot describe this installation, so it is
   * removed instead of guessed.
   */
  async function readAttemptState() {
    if (!attempts) return attemptState("absent");
    try { return normalizeAttemptState(await attempts.read()); }
    catch { return attemptState("damaged", null, "update_attempt_state_unreadable"); }
  }

  function blockAttemptReconciliation(reason = null) {
    automaticCheckBlocked = true;
    unresolvedAttemptBlocked = true;
    return reason ? transition("error", null, reason) : plainSnapshot(state);
  }

  function completeAttemptReconciliation() {
    attemptReconciliationTerminal = true;
    automaticCheckBlocked = false;
    unresolvedAttemptBlocked = false;
  }

  async function runAttemptReconciliation() {
    const stored = await readAttemptState();
    if (stored.status === "damaged") return blockAttemptReconciliation("update_attempt_repair_required");
    if (stored.status === "absent") {
      completeAttemptReconciliation();
      return state.reason === "update_attempt_repair_required" ? transition("idle", null, null) : plainSnapshot(state);
    }
    const record = stored.record;
    if (record.toVersion === identity.currentVersion) {
      let confirmation = null;
      try { confirmation = await confirmUpdatedRuntime(); }
      catch { confirmation = null; }
      if (confirmation?.status !== "verified") {
        return blockAttemptReconciliation("update_runtime_unverified");
      }
      try {
        if (!await attempts.clear(record)) {
          return blockAttemptReconciliation();
        }
      }
      catch {
        return blockAttemptReconciliation();
      }
      completeAttemptReconciliation();
      return transition("idle", null, "update_complete");
    }
    if (record.fromVersion === identity.currentVersion) {
      attemptReconciliationTerminal = true;
      automaticCheckBlocked = true;
      unresolvedAttemptBlocked = false;
      return transition("error", null, "update_rolled_back");
    }
    try {
      if (!await attempts.clear(record)) return blockAttemptReconciliation();
    } catch {
      return blockAttemptReconciliation();
    }
    completeAttemptReconciliation();
    return plainSnapshot(state);
  }

  function reconcileAttempt(before = null) {
    if (attemptReconciliationTerminal) return Promise.resolve(plainSnapshot(state));
    if (attemptReconciliationPromise) return attemptReconciliationPromise;
    const pending = Promise.resolve()
      .then(() => before?.())
      .then(runAttemptReconciliation)
      .finally(() => { if (attemptReconciliationPromise === pending) attemptReconciliationPromise = null; });
    attemptReconciliationPromise = pending;
    return pending;
  }

  function reconcileAfterRepair() {
    if (restartRecoveryBlocked) return Promise.resolve(plainSnapshot(state));
    return reconcileAttempt(async () => {
      // Repair re-hardens the state directory; the unreadable record it left
      // behind is removed here so checks and downloads work again. A record
      // that reads is never removed, and a removal that fails re-blocks below.
      if (!attempts || typeof attempts.clearDamaged !== "function") return;
      try {
        if ((await readAttemptState()).status === "damaged") await attempts.clearDamaged();
      } catch { /* Reconciliation below reports the block again. */ }
    });
  }

  async function start() {
    bindEvents();
    if (setUnavailableIfNeeded()) return plainSnapshot(state);
    await reconcileAttempt();
    if (automaticCheckBlocked) return plainSnapshot(state);
    if (interval === null && typeof timers.setInterval === "function") {
      interval = timers.setInterval(() => { void check(); }, settings.checkIntervalMs);
      if (interval && typeof interval.unref === "function") interval.unref();
    }
    return check();
  }

  function deferredInstall(version) {
    return transition("ready", version, "active_or_uncertain_operations");
  }

  async function recordAttempt(version) {
    if (!attempts) return Object.freeze({ record: null });
    try {
      const stored = normalizeAttemptState(await attempts.read());
      if (stored.status === "damaged") return null;
      const current = stored.status === "valid" ? stored.record : null;
      if (current?.toVersion === identity.currentVersion) return null;
      if (current && current.fromVersion !== identity.currentVersion) return null;
      const next = { fromVersion: identity.currentVersion, toVersion: version, at: new Date().toISOString() };
      const written = await attempts.write(next, current ? { expected: current } : undefined);
      const record = updateAttemptRecord(written);
      if (!record || record.fromVersion !== next.fromVersion || record.toVersion !== next.toVersion || record.at !== next.at) return null;
      return Object.freeze({ record });
    } catch {
      return null;
    }
  }

  function isGrantedRestartLease(value) {
    return Boolean(value && typeof value === "object"
      && value.status === "granted"
      && typeof value.leaseId === "string"
      && value.leaseId.length > 0);
  }

  function isCommittedRestartLease(value) {
    return Boolean(value && typeof value === "object"
      && Object.keys(value).length === 1
      && value.status === "closing");
  }

  async function releaseFailedCommit(leaseId, version, attempt) {
    // A rejected or timed-out commit may have crossed the owner's closing
    // boundary before its acknowledgment arrived. Only a confirmed release
    // proves that ordinary work can resume and the durable attempt is obsolete.
    try {
      await releaseRestartLease(leaseId);
    } catch {
      restartRecoveryBlocked = true;
      automaticCheckBlocked = true;
      unresolvedAttemptBlocked = true;
      return deferredInstall(version);
    }
    let recordCleared = attempt.record === null;
    if (!recordCleared) {
      try { recordCleared = await attempts.clear(attempt.record) === true; }
      catch { recordCleared = false; }
    }
    if (!recordCleared) {
      restartRecoveryBlocked = true;
      automaticCheckBlocked = true;
      unresolvedAttemptBlocked = true;
      return deferredInstall(version);
    }
    return transition("ready", version, "update_install_failed");
  }

  async function releaseUncommittedLease(leaseId, version) {
    try { await releaseRestartLease(leaseId); }
    catch { return deferredInstall(version); }
    return deferredInstall(version);
  }

  function installWhenIdle() {
    bindEvents();
    if (setUnavailableIfNeeded()) return plainSnapshot(state);
    if (unresolvedAttemptBlocked) return plainSnapshot(state);
    if (installPromise) return installPromise;
    if (state.status !== "ready" || !state.availableVersion) return plainSnapshot(state);
    const version = state.availableVersion;
    // Assign the shared promise before any lease request. A second renderer
    // click must join this attempt instead of obtaining a second lease.
    const pending = Promise.resolve()
      .then(() => boundedInstallPhase(
        () => acquireRestartLease(),
        INSTALL_LEASE_ACQUIRE_TIMEOUT_MS,
        operationError("ERR_UPDATE_INSTALL_ACQUIRE_TIMEOUT", "desktop update lease acquisition timed out"),
        (late) => {
          // A grant that arrives after expiry is released instead of used.
          if (isGrantedRestartLease(late)) void Promise.resolve().then(() => releaseRestartLease(late.leaseId)).catch(() => {});
        }
      ))
      .then(async (lease) => {
        if (!isGrantedRestartLease(lease)) return deferredInstall(version);
        if (!attempts) {
          try { await releaseRestartLease(lease.leaseId); } catch { /* An uncommitted lease is not used. */ }
          return transition("error", version, "update_runtime_unverified");
        }
        const attempt = await recordAttempt(version);
        // The attempt is durable before the owner crosses its closing boundary.
        // A failed claim releases the still-reversible lease.
        if (!attempt) return releaseUncommittedLease(lease.leaseId, version);
        let committed;
        try {
          committed = await boundedInstallPhase(
            () => commitRestartLease(lease.leaseId),
            INSTALL_LEASE_COMMIT_TIMEOUT_MS,
            operationError("ERR_UPDATE_INSTALL_COMMIT_TIMEOUT", "desktop update lease commit timed out")
          );
        }
        catch { return releaseFailedCommit(lease.leaseId, version, attempt); }
        if (!isCommittedRestartLease(committed)) return releaseFailedCommit(lease.leaseId, version, attempt);
        restartCommitted = true;
        transition("installing", version, null);
        return Promise.resolve()
          .then(() => boundedInstallPhase(
            () => adapter.quitAndInstall(),
            INSTALL_QUIT_TIMEOUT_MS,
            operationError("ERR_UPDATE_INSTALL_QUIT_TIMEOUT", "desktop update handoff timed out")
          ))
          // A closing owner can no longer resume ordinary work. Keep its lease
          // and attempt record through process exit, including updater failure.
          .then(() => plainSnapshot(state))
          .catch(() => transition("installing", version, "update_install_failed"));
      })
      .catch(() => deferredInstall(version))
      .finally(() => { if (installPromise === pending) installPromise = null; });
    installPromise = pending;
    return pending;
  }

  function snapshot() {
    return plainSnapshot(state);
  }

  function subscribe(listener) {
    if (typeof listener !== "function") throw new TypeError("update subscriber must be a function");
    subscribers.add(listener);
    listener(snapshot());
    return () => subscribers.delete(listener);
  }

  function stop() {
    lifecycleGeneration += 1;
    checkGeneration = null;
    downloadGeneration = null;
    downloadStarted = false;
    if (interval !== null && typeof timers.clearInterval === "function") timers.clearInterval(interval);
    interval = null;
    while (unlisteners.length > 0) {
      try { unlisteners.pop()(); } catch { /* Adapter cleanup cannot change app state. */ }
    }
    started = false;
    const boundaries = [checkBoundary, downloadBoundary].filter((boundary) => boundary !== null);
    const cancelAdapter = boundaries.length === 0 || boundaries.some((boundary) => !boundary.adapterCancelled);
    if (cancelAdapter) {
      for (const boundary of boundaries) boundary.adapterCancelled = true;
      try { adapter.cancelUpdate?.(); } catch { /* Stopping never reopens updater work. */ }
    }
    const stopped = operationError("ERR_UPDATE_STOPPED", "desktop update controller stopped");
    for (const boundary of boundaries) boundary.interrupt(stopped);
  }

  setUnavailableIfNeeded();
  return Object.freeze({ snapshot, start, check, installWhenIdle, reconcileAfterRepair, subscribe, stop });
}

module.exports = {
  DEFAULT_CHECK_INTERVAL_MS,
  INSTALL_LEASE_ACQUIRE_TIMEOUT_MS,
  INSTALL_LEASE_COMMIT_TIMEOUT_MS,
  INSTALL_QUIT_TIMEOUT_MS,
  STALE_TEMP_SWEEP_MS,
  UPDATE_CHECK_TIMEOUT_MS,
  UPDATE_DOWNLOAD_TIMEOUT_MS,
  UPDATE_ATTEMPT_FILE,
  UPDATE_ATTEMPT_LOCK_FILE,
  UPDATE_EVENTS,
  compareVersions,
  createUpdateAttemptStore,
  createUpdateController,
  parseVersion
};

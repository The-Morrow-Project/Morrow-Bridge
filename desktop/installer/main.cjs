const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { app, BrowserWindow, clipboard, dialog, ipcMain, session, shell } = require("electron");
const { BLACKBOARD_ENABLED, assertAssistantId, envelope } = require("./shared/contract.cjs");
const { createElectronUpdaterAdapter } = require("./shared/electron-updater-adapter.cjs");
const { createUpdateAttemptStore, createUpdateController } = require("./shared/updates.cjs");
const { classifyFileFault, setDefaultPrivateAccess, writeFileAtomic } = require("./shared/atomic-file.cjs");
const { UPDATE_FEED } = require("./shared/update-feed.cjs");
const { createInstallerController, detectAssistant, errorDetails, repairRequiredState } = require("./shared/installer-controller.cjs");
const { appLocationStatus } = require("./shared/app-location.cjs");
const { canonicalDirectory, exists, isComplete, mkdirPrivate, payloadLayout, windowDataDirectory } = require("./shared/runtime.cjs");

/**
 * The only web addresses Morrow may ever open, and only from this fixed list
 * (D5). No address comes from the renderer: a step asks by name
 * ("support"), never by URL, and main.cjs is the only place that resolves a
 * name to an address. The Chrome Web Store listing does not exist yet, so it
 * stays null until Morrow publishes one; the setup steps that would open it
 * are unchanged while it does.
 */
const EXTERNAL_ADDRESSES = Object.freeze({
  storeListing: null,
  support: "https://meetmorrow.app/support",
  download: "https://meetmorrow.app/download"
});

const PRODUCT_VERSION = app.getVersion();
const BUILD_METADATA = require("./package.json").morrow || Object.freeze({});
const UPDATE_METADATA = BUILD_METADATA.desktopUpdates || null;
const TEST_ROOT_ARGUMENT = process.argv.find((value) => value.startsWith("--morrow-test-root="));
const IS_TEST_MODE = process.env.MORROW_INSTALLER_TEST_MODE === "1";
const testRoot = IS_TEST_MODE && TEST_ROOT_ARGUMENT
  ? path.resolve(TEST_ROOT_ARGUMENT.slice("--morrow-test-root=".length))
  : null;
app.setName("Morrow");
if (testRoot && !path.isAbsolute(testRoot)) throw new Error("Morrow test root must be absolute.");
if (testRoot) app.setPath("userData", path.join(testRoot, "UserData"));
// Electron writes the window's caches and storage loose in the user-data
// folder unless told otherwise. One named folder is a place What stays on this
// computer can list.
app.setPath("sessionData", windowDataDirectory(app.getPath("userData")));

let mainWindow = null;
let installer = null;
let updateController = null;
let updateSubscription = null;
let updatesStarted = false;
const rendererSmokeReceipt = requestedArgument("morrow-renderer-smoke-receipt");
const rendererSmokeDiagnostic = rendererSmokeReceipt && testRoot
  ? path.join(path.dirname(rendererSmokeReceipt), "renderer-diagnostic.json")
  : null;
const rendererSmokeStages = [];
let rendererSmokeDiagnosticWrite = Promise.resolve();
let rendererSmokeWindowReady = false;
let rendererSmokeWindowShowRequested = false;
let rendererSmokeWindowVisible = false;
let rendererSmokeStateDelivered = false;
let rendererSmokeStateRendered = false;
let rendererSmokeCompletion = null;

const UPDATE_STATE_CHANNEL = "installer:update-state";
const WINDOW_LOAD_TIMEOUT_MS = 15_000;
const WINDOW_LOAD_FAILURE_TITLE = "Morrow could not open";
const WINDOW_LOAD_FAILURE_MESSAGE = "Morrow could not open its setup window. Close Morrow and open it again. If Morrow still cannot open, reinstall Morrow.";

function isStableReleaseVersion(value) {
  return typeof value === "string" && /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(value);
}

function updatePolicy() {
  const enabled = app.isPackaged
    && isStableReleaseVersion(PRODUCT_VERSION)
    && UPDATE_METADATA?.enabled === true
    && UPDATE_METADATA?.feedId === UPDATE_FEED.id
    && UPDATE_METADATA?.provider === UPDATE_FEED.provider
    && UPDATE_METADATA?.owner === UPDATE_FEED.owner
    && UPDATE_METADATA?.repo === UPDATE_FEED.repo
    && UPDATE_METADATA?.channel === UPDATE_FEED.channel
    && fsSync.existsSync(path.join(process.resourcesPath, "app-update.yml"));
  return Object.freeze({
    enabled,
    automatic: true,
    allowPrerelease: false,
    feed: { id: UPDATE_FEED.id }
  });
}

/**
 * Whether the runtime this version of Morrow starts with is the verified one.
 * `ready` is the only runtime status that requires both the sealed MCP payload
 * verification and a gateway that answered its health request, so it is the
 * only verified answer. `repair_required` is a proven failure. Every other
 * status means Morrow could not tell yet, which is not proof either way.
 */
async function confirmUpdatedRuntime() {
  if (!installer) return { status: "unknown" };
  try {
    const current = await installer.state();
    if (current.runtime.status === "ready") return { status: "verified" };
    return { status: current.runtime.status === "repair_required" ? "unverified" : "unknown" };
  } catch {
    return { status: "unknown" };
  }
}

/**
 * The directory electron-updater downloads into. It derives this path itself
 * from the operating system cache location (`getAppCacheDir` in
 * `electron-updater/out/AppAdapter.js`), which Electron does not expose through
 * `app.getPath`, so Morrow repeats the same rule to name the volume. Only the
 * volume matters here: the free space Morrow measures before a download.
 */
function updaterCacheDirectory() {
  const home = os.homedir();
  if (process.platform === "win32") return process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  if (process.platform === "darwin") return path.join(home, "Library", "Caches");
  return process.env.XDG_CACHE_HOME || path.join(home, ".cache");
}

/**
 * The Windows access checks the update attempt store enforces itself. Startup
 * may have skipped the runtime directory hardening below, so the store proves
 * the state directory and record private on every read and hardens the
 * directory before every write instead of relying on it. Without the gateway
 * module the store refuses to start, and the update controller runs without
 * attempt records instead of keeping the app from starting.
 */
async function updateAttemptWindowsAccess() {
  if (process.platform !== "win32" || !installer) return null;
  try {
    const gatewayCore = await installer.gatewayCoreModule();
    if (gatewayCore
      && typeof gatewayCore.privateDirectoryAccessAccepted === "function"
      && typeof gatewayCore.privateFileAccessAccepted === "function"
      && typeof gatewayCore.hardenPrivateDirectory === "function") {
      return {
        privateDirectoryAccessAccepted: gatewayCore.privateDirectoryAccessAccepted,
        privateFileAccessAccepted: gatewayCore.privateFileAccessAccepted,
        hardenPrivateDirectory: gatewayCore.hardenPrivateDirectory
      };
    }
  } catch { /* Without the checks the attempt store refuses to start. Install then fails closed. */ }
  return null;
}

function createAppUpdateController(windowsPrivateAccess = null) {
  const { autoUpdater } = require("electron-updater");
  const adapter = createElectronUpdaterAdapter({
    updater: autoUpdater,
    currentVersion: PRODUCT_VERSION,
    platform: process.platform,
    arch: process.arch,
    feedId: UPDATE_FEED.id,
    cacheDirectory: updaterCacheDirectory()
  });
  let updateAttempts = null;
  try {
    updateAttempts = createUpdateAttemptStore({
      stateDirectory: payloadLayout(fixedPayloadRoot(), app.getPath("userData")).state,
      trustedRoot: app.getPath("userData"),
      windowsPrivateAccess
    });
  } catch {
    // The store refuses a state directory it cannot prove private. The app
    // still starts, and install fails closed without a rollback record.
  }
  return createUpdateController({
    adapter,
    policy: updatePolicy(),
    updateAttempts,
    confirmUpdatedRuntime,
    acquireRestartLease: async () => installer?.acquireRestartLease() || { status: "uncertain" },
    releaseRestartLease: async (leaseId) => {
      if (!installer) throw new Error("restart lease service is unavailable");
      return installer.releaseRestartLease(leaseId);
    },
    commitRestartLease: async (leaseId) => {
      if (!installer) throw new Error("restart lease service is unavailable");
      return installer.commitRestartLease(leaseId);
    }
  });
}

function unavailableSmokeRuntimeTrace() {
  return {
    schema: "morrow.desktop-runtime-trace.v1",
    child: { spawned: false, exitCode: null },
    stderrStage: "not_started",
    owner: { stderrCaptured: false, failure: null },
    portBinding: "not_observed",
    upstream: {
      initialize: { ready: false, durationMs: 0 },
      listTools: { ready: false, durationMs: 0 },
      readResource: { ready: false, durationMs: 0 }
    }
  };
}

function smokeRuntimeTrace(value) {
  const fallback = unavailableSmokeRuntimeTrace();
  if (!value || typeof value !== "object" || Array.isArray(value) || value.schema !== fallback.schema) return fallback;
  const child = value.child;
  const owner = value.owner;
  const upstream = value.upstream;
  const validPhase = (phase) => phase && typeof phase === "object" && !Array.isArray(phase)
    && typeof phase.ready === "boolean" && Number.isSafeInteger(phase.durationMs) && phase.durationMs >= 0 && phase.durationMs <= 600_000;
  if (!child || typeof child !== "object" || Array.isArray(child)
    || typeof child.spawned !== "boolean"
    || (child.exitCode !== null && (!Number.isSafeInteger(child.exitCode) || child.exitCode < 0 || child.exitCode > 255))
    || !owner || typeof owner !== "object" || Array.isArray(owner)
    || typeof owner.stderrCaptured !== "boolean"
    || (owner.failure !== null && (typeof owner.failure !== "string" || owner.failure.length === 0 || owner.failure.length > 600
      || /(?:[A-Za-z]:)?[\\/]/.test(owner.failure)
      || /\b(?:token|secret|password|authorization|cookie)\s*[:=]\s*(?!<redacted>)/i.test(owner.failure)))
    || !["not_started", "none", "configured_port_in_use", "local_owner_connection_failed", "protocol_error", "local_owner_ready", "other"].includes(value.stderrStage)
    || !["not_observed", "bound", "unbound"].includes(value.portBinding)
    || !upstream || typeof upstream !== "object" || Array.isArray(upstream)
    || !validPhase(upstream.initialize) || !validPhase(upstream.listTools) || !validPhase(upstream.readResource)) return fallback;
  return {
    schema: fallback.schema,
    child: { spawned: child.spawned, exitCode: child.exitCode },
    stderrStage: value.stderrStage,
    owner: { stderrCaptured: owner.stderrCaptured, failure: owner.failure },
    portBinding: value.portBinding,
    upstream: {
      initialize: { ready: upstream.initialize.ready, durationMs: upstream.initialize.durationMs },
      listTools: { ready: upstream.listTools.ready, durationMs: upstream.listTools.durationMs },
      readResource: { ready: upstream.readResource.ready, durationMs: upstream.readResource.durationMs }
    }
  };
}

const SMOKE_STATE_SECURITY_SCHEMA = "morrow.desktop-windows-state-security.v1";
const SMOKE_ACL_CLASSIFICATIONS = new Set([
  "not_checked",
  "not_windows",
  "current_user_system_admin_sensitive_access_only",
  "additional_principal_sensitive_access_allow",
  "untrusted_owner",
  "unresolved_identity",
  "unavailable"
]);

function unavailableSmokeStateSecurity() {
  return {
    schema: SMOKE_STATE_SECURITY_SCHEMA,
    state: { underUserData: false, acl: "not_checked" },
    descriptor: {
      withinState: false,
      present: false,
      regularFile: false,
      symlink: false,
      reportedMode: null,
      acl: "not_checked"
    },
    posix: { stateMode: null, stateOwner: "not_checked", descriptorOwner: "not_checked" }
  };
}

/**
 * On macOS the containment facts are the POSIX ones: State is created 0700 and
 * the local-owner descriptor 0600, both owned by the account Morrow runs as.
 * Windows has no POSIX owner, so the answer there is `not_posix` and the ACL
 * classification is the record that carries the meaning. Each of "no record
 * to read" (`not_checked`) and "the record could not be read" (`unavailable`)
 * keeps its own value, so neither is reported as "another account owns it".
 */
function smokePosixOwner(info) {
  if (process.platform === "win32") return "not_posix";
  if (!info) return "not_checked";
  if (typeof process.getuid !== "function") return "unavailable";
  return info.uid === process.getuid() ? "current_user" : "other_user";
}

function smokePosixMode(info) {
  if (process.platform === "win32" || !info) return null;
  return (info.mode & 0o777).toString(8).padStart(4, "0");
}

function smokeWindowsAclClassification(candidate) {
  if (process.platform !== "win32") return "not_windows";
  const systemRoot = process.env.SystemRoot || "C:\\Windows";
  const executable = path.win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const encodedPath = Buffer.from(candidate, "utf16le").toString("base64");
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
    `$target = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${encodedPath}'))`,
    "$allowed = @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 'S-1-5-18', 'S-1-5-32-544')",
    "$acl = if ([IO.Directory]::Exists($target)) { [IO.Directory]::GetAccessControl($target) } elseif ([IO.File]::Exists($target)) { [IO.File]::GetAccessControl($target) } else { throw 'Private path is unavailable' }",
    "try { $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value } catch { 'unresolved_identity'; exit 0 }",
    "if ($allowed -notcontains $owner) { 'untrusted_owner'; exit 0 }",
    "$sensitive = [Security.AccessControl.FileSystemRights]::ReadData -bor [Security.AccessControl.FileSystemRights]::ReadExtendedAttributes -bor [Security.AccessControl.FileSystemRights]::ReadAttributes -bor [Security.AccessControl.FileSystemRights]::ReadPermissions -bor [Security.AccessControl.FileSystemRights]::ExecuteFile -bor [Security.AccessControl.FileSystemRights]::WriteData -bor [Security.AccessControl.FileSystemRights]::AppendData -bor [Security.AccessControl.FileSystemRights]::WriteExtendedAttributes -bor [Security.AccessControl.FileSystemRights]::WriteAttributes -bor [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership",
    "foreach ($rule in $acl.Access) { if ($rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or (($rule.FileSystemRights -band $sensitive) -eq 0)) { continue }; try { $sid = $rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } catch { 'unresolved_identity'; exit 0 }; if ($allowed -notcontains $sid) { 'additional_principal_sensitive_access_allow'; exit 0 } }",
    "'current_user_system_admin_sensitive_access_only'"
  ].join("; ");
  const result = spawnSync(executable, [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-EncodedCommand",
    Buffer.from(script, "utf16le").toString("base64")
  ], {
    encoding: "utf8",
    env: { ...process.env, PSModulePath: path.win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "Modules") },
    timeout: 30_000,
    maxBuffer: 4 * 1024,
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"]
  });
  if (result.status !== 0) return "unavailable";
  const value = String(result.stdout || "").trim();
  return SMOKE_ACL_CLASSIFICATIONS.has(value) ? value : "unavailable";
}

async function smokeStateSecurity(paths, userData) {
  const result = unavailableSmokeStateSecurity();
  if (!IS_TEST_MODE || !testRoot) return result;
  try {
    const state = await canonicalDirectory(paths.state);
    const canonicalUserData = await canonicalDirectory(userData);
    const stateInfo = fsSync.lstatSync(state);
    result.state = {
      underUserData: isWithin(canonicalUserData, state),
      acl: smokeWindowsAclClassification(state)
    };
    const descriptorPath = path.join(state, "morrow.sqlite3.local-owner.json");
    let info = null;
    try { info = fsSync.lstatSync(descriptorPath); } catch { /* The owner did not create a descriptor. */ }
    result.descriptor = {
      withinState: isWithin(state, descriptorPath),
      present: info !== null,
      regularFile: info?.isFile() === true,
      symlink: info?.isSymbolicLink() === true,
      reportedMode: info ? (info.mode & 0o777).toString(8).padStart(4, "0") : null,
      acl: info ? smokeWindowsAclClassification(descriptorPath) : "not_checked"
    };
    result.posix = {
      stateMode: smokePosixMode(stateInfo),
      stateOwner: smokePosixOwner(stateInfo),
      descriptorOwner: smokePosixOwner(info)
    };
  } catch {
    return unavailableSmokeStateSecurity();
  }
  return result;
}

function trustedBridgeReleaseManifestSha256() {
  const digest = BUILD_METADATA.bridgeRelease?.manifestSha256;
  return typeof digest === "string" && /^[0-9a-f]{64}$/.test(digest) ? digest : null;
}

function trustedMcpRuntimeManifestSha256() {
  const digest = BUILD_METADATA.mcpRuntime?.manifestSha256;
  return typeof digest === "string" && /^[0-9a-f]{64}$/.test(digest) ? digest : null;
}

function trustedMcpRuntimeNodeSha256() {
  const digest = BUILD_METADATA.mcpRuntime?.nodeSha256;
  return typeof digest === "string" && /^[0-9a-f]{64}$/.test(digest) ? digest : null;
}

function fixedPayloadRoot() {
  const seed = app.isPackaged
    ? path.join(process.resourcesPath, "MorrowPayload")
    : process.env.MORROW_INSTALLER_PAYLOAD;
  if (!seed || !path.isAbsolute(seed)) throw new Error("Morrow bundled files are unavailable.");
  return seed;
}

/**
 * Where this copy runs, for the rule in shared/app-location.cjs. The payload an
 * assistant starts lives inside the app bundle, so its place must last.
 */
function currentAppLocation() {
  let inApplicationsFolder = null;
  try {
    inApplicationsFolder = typeof app.isInApplicationsFolder === "function" ? app.isInApplicationsFolder() : null;
  } catch { /* An unreadable answer is not proof; see appLocationStatus. */ }
  return appLocationStatus({ platform: process.platform, isPackaged: app.isPackaged, executablePath: process.execPath, inApplicationsFolder });
}

function requestedArgument(name) {
  const prefix = `--${name}=`;
  const value = process.argv.find((argument) => argument.startsWith(prefix));
  return value ? value.slice(prefix.length) : null;
}

function isWithin(root, candidate) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

/**
 * The Windows access helpers for an app-owned place this process writes. The
 * controller owns them once it exists; a duplicate start that never builds a
 * controller reads the same gateway module from the payload instead. On
 * Windows a missing module refuses the write instead of skipping the locking.
 */
function gatewayCoreFallbackPaths() {
  const candidates = [];
  if (app.isPackaged) {
    candidates.push(path.join(process.resourcesPath, "MorrowPayload", "app", "packages", "gateway-core", "dist", "index.js"));
  } else {
    const payload = process.env.MORROW_INSTALLER_PAYLOAD;
    if (typeof payload === "string" && path.isAbsolute(payload)) {
      candidates.push(path.join(payload, "app", "packages", "gateway-core", "dist", "index.js"));
    }
    // A source checkout keeps the built gateway beside the installer, which is
    // the same place the payload puts it inside `app`.
    candidates.push(path.join(__dirname, "..", "packages", "gateway-core", "dist", "index.js"));
  }
  return candidates;
}

async function privateWriteAccess(trustedRoot) {
  if (process.platform !== "win32") return {};
  let gatewayCore = null;
  try {
    if (installer && typeof installer.gatewayCoreModule === "function") gatewayCore = await installer.gatewayCoreModule();
  } catch { gatewayCore = null; }
  if (!gatewayCore) {
    for (const candidate of gatewayCoreFallbackPaths()) {
      try { gatewayCore = await import(pathToFileURL(candidate).href); break; }
      catch { gatewayCore = null; }
    }
  }
  if (!gatewayCore
    || typeof gatewayCore.hardenPrivateDirectory !== "function"
    || typeof gatewayCore.privateDirectoryAccessAccepted !== "function"
    || typeof gatewayCore.hardenPrivateFile !== "function") {
    const error = new Error("no_permission");
    error.code = "no_permission";
    throw error;
  }
  const access = {
    platform: "win32",
    hardenPrivateDirectory: gatewayCore.hardenPrivateDirectory,
    privateDirectoryAccessAccepted: gatewayCore.privateDirectoryAccessAccepted,
    hardenPrivateFile: gatewayCore.hardenPrivateFile,
    trustedRoot
  };
  setDefaultPrivateAccess(access);
  return access;
}

async function smokePrivateWriteAccess() {
  return privateWriteAccess(testRoot || app.getPath("userData"));
}

async function writeSmokeReceipt(destination, value) {
  // The diagnostic stages write to the same folder. Let that chain settle
  // before the receipt is published so a smoke run never leaves a writer
  // racing the harness cleanup.
  await rendererSmokeDiagnosticWrite.catch(() => {});
  await mkdirPrivate(path.dirname(destination), await smokePrivateWriteAccess());
  await writeFileAtomic(destination, `${JSON.stringify(value)}\n`, { mode: 0o600 });
}

function rendererSmokeRequestIsValid() {
  if (!rendererSmokeReceipt) return true;
  return IS_TEST_MODE && testRoot && path.isAbsolute(rendererSmokeReceipt)
    && isWithin(testRoot, rendererSmokeReceipt)
    && !requestedArgument("morrow-smoke-receipt");
}

function recordRendererSmokeStage(stage, detail = null) {
  if (!rendererSmokeDiagnostic || !rendererSmokeRequestIsValid()) return;
  rendererSmokeStages.push(detail === null ? { stage } : { stage, detail });
  if (rendererSmokeStages.length > 30) rendererSmokeStages.shift();
  const snapshot = {
    schema: "morrow.desktop-renderer-smoke-diagnostic.v1",
    stages: rendererSmokeStages
  };
  rendererSmokeDiagnosticWrite = rendererSmokeDiagnosticWrite
    .then(() => writeFileAtomic(rendererSmokeDiagnostic, `${JSON.stringify(snapshot)}\n`, { mode: 0o600 }))
    .catch(() => {});
}

function completeRendererSmokeIfReady() {
  if (!rendererSmokeReceipt || !rendererSmokeWindowReady || !rendererSmokeStateRendered || rendererSmokeCompletion) return;
  rendererSmokeCompletion = writeSmokeReceipt(rendererSmokeReceipt, {
    schema: "morrow.desktop-renderer-smoke.v1",
    renderer: { loaded: true, stateRendered: true },
    window: { showRequested: rendererSmokeWindowShowRequested, visible: rendererSmokeWindowVisible }
  }).then(() => desktopLifecycle.close()).catch(() => {
    app.exitCode = 2;
    return desktopLifecycle.close();
  });
}

function markRendererSmokeWindowReady(window) {
  if (!rendererSmokeReceipt) return;
  if (window.isDestroyed()) {
    recordRendererSmokeStage("window_not_ready", "destroyed");
    return;
  }
  const visible = typeof window.isVisible === "function" && window.isVisible() === true;
  if (!visible && process.platform !== "win32") {
    recordRendererSmokeStage("window_not_ready", "not_visible");
    return;
  }
  rendererSmokeWindowVisible = visible;
  rendererSmokeWindowReady = true;
  recordRendererSmokeStage(visible ? "window_visible" : "window_show_requested");
  completeRendererSmokeIfReady();
}

function markRendererSmokeStateRendered() {
  if (!rendererSmokeReceipt || !rendererSmokeStateDelivered) return;
  rendererSmokeStateRendered = true;
  completeRendererSmokeIfReady();
}

async function currentSmokeRuntimeTrace() {
  const monitor = installer?.runtimeMonitor;
  if (!IS_TEST_MODE || !monitor || typeof monitor.testDiagnostics !== "function") return unavailableSmokeRuntimeTrace();
  return smokeRuntimeTrace(await monitor.testDiagnostics());
}

async function runDesktopSmokeIfRequested() {
  const receipt = requestedArgument("morrow-smoke-receipt");
  if (!receipt) return false;
  if (!IS_TEST_MODE || !testRoot || !path.isAbsolute(receipt) || !isWithin(testRoot, receipt)) {
    app.exitCode = 2;
    app.quit();
    return true;
  }
  const installCodex = process.argv.includes("--morrow-smoke-install-codex");
  let configured = false;
  let health = { attempted: false, gatewayReady: false, bridgeConnected: false };
  let runtimeTrace = unavailableSmokeRuntimeTrace();
  let stateSecurity = unavailableSmokeStateSecurity();
  let smokeStage = "ensure_runtime";
  try {
    await installer.ensureRuntime();
    smokeStage = "configure_runtime";
    await installer.executeCli([
      "setup", "--repository", installer.paths.appRoot, "--upstreams", installer.paths.upstreams,
      "--node", installer.paths.node, "--state-directory", installer.paths.state, "--json"
    ]);
    smokeStage = "resolve_workspace";
    const materials = await installer.workspaceForAssistantSetup(await installer.record());
    if (!materials) throw new Error("materials unavailable");
    const codexConfig = path.join(installer.home, ".codex", "config.toml");
    if (installCodex) {
      configured = await exists(codexConfig);
      if (!configured) {
        smokeStage = "install_codex_config";
        await installer.executeCli([
          "mcp", "install", "codex", "--scope", "user",
          "--repository", installer.paths.appRoot, "--upstreams", installer.paths.upstreams,
          "--node", installer.paths.node, "--server-entry", installer.paths.server,
          "--workspace-root", materials, "--json"
        ]);
        configured = await exists(codexConfig);
      }
    }
    smokeStage = "check_runtime";
    const runtime = await installer.runtimeSnapshot(materials);
    health = {
      attempted: runtime.health.attempted === true,
      gatewayReady: runtime.health.gatewayReady === true,
      bridgeConnected: runtime.health.bridgeConnected === true
    };
    runtimeTrace = await currentSmokeRuntimeTrace().catch(() => unavailableSmokeRuntimeTrace());
    stateSecurity = await smokeStateSecurity(installer.paths, installer.userData);
    await writeSmokeReceipt(receipt, {
      schema: "morrow.desktop-windows-smoke.v1",
      runtime: { ready: await isComplete(installer.paths.payload) },
      payload: { withinResources: isWithin(process.resourcesPath, installer.paths.payload) },
      state: { withinTestRoot: isWithin(testRoot, installer.paths.state) },
      codexConfig: { withinTestRoot: isWithin(testRoot, codexConfig), exists: configured },
      health,
      runtimeTrace,
      stateSecurity
    });
  } catch (error) {
    runtimeTrace = await currentSmokeRuntimeTrace().catch(() => unavailableSmokeRuntimeTrace());
    stateSecurity = await smokeStateSecurity(installer.paths, installer.userData).catch(() => unavailableSmokeStateSecurity());
    const rawFailureCode = error && typeof error.code === "string" ? error.code
      : error && typeof error.name === "string" ? error.name : "unclassified_error";
    const failureCode = /^[A-Za-z0-9_]{1,80}$/.test(rawFailureCode)
      ? rawFailureCode : "unclassified_error";
    await writeSmokeReceipt(receipt, {
      schema: "morrow.desktop-windows-smoke.v1",
      runtime: { ready: false },
      payload: { withinResources: isWithin(process.resourcesPath, installer.paths.payload) },
      state: { withinTestRoot: isWithin(testRoot, installer.paths.state) },
      codexConfig: { withinTestRoot: true, exists: false },
      health,
      runtimeTrace,
      stateSecurity,
      smokeFailure: { stage: smokeStage, code: failureCode }
    }).catch(() => {});
  }
  app.quit();
  return true;
}

/**
 * The Windows smoke harness waits for a receipt. A second Morrow started while
 * the first one holds the single-instance lock never runs the smoke, so it
 * records exactly that in a receipt of fixed size instead of leaving the
 * harness to wait for a file that has no author. `wx` keeps the receipt the
 * running instance may already have written.
 */
async function writeConcurrentStartSmokeReceipt() {
  const receipt = requestedArgument("morrow-smoke-receipt");
  if (!receipt || !IS_TEST_MODE || !testRoot || !path.isAbsolute(receipt) || !isWithin(testRoot, receipt)) return false;
  await mkdirPrivate(path.dirname(receipt), await smokePrivateWriteAccess());
  if (await exists(receipt)) return false;
  const refusal = { schema: "morrow.desktop-windows-smoke-refused.v1", start: "refused", reason: "another_instance_holds_the_single_instance_lock" };
  await writeFileAtomic(receipt, `${JSON.stringify(refusal)}\n`, { mode: 0o600 });
  return true;
}

function trusted(event, window = mainWindow) {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error("Untrusted installer request.");
  const expected = pathToFileURL(fsSync.realpathSync(path.join(__dirname, "renderer", "index.html"))).href;
  if (event.senderFrame.url !== expected) throw new Error("Untrusted installer request.");
}

function noInput(input) {
  if (input.length !== 0) throw errorDetails("setup_failed");
}

// The refusals Morrow's maintenance fence answers with. Each names what holds
// Morrow and how to free it, so a step that fixes its own failure text still
// forwards these unchanged.
const MAINTENANCE_REFUSALS = Object.freeze([
  "runtime_repair_required",
  "active_or_uncertain_operations",
  "runtime_request_in_flight",
  "runtime_change_running",
  "runtime_other_client_connected",
]);

/** The error one step answers with: a known refusal keeps its own text, anything else the step's fixed text. */
function knownRefusalOr(error, codes, fallback) {
  return codes.includes(error?.code) ? errorDetails(error.code) : fallback;
}

/**
 * The failure answer for one setup action. The state is read again so the
 * setup page shows what Morrow has now, and falls back to the fixed repair
 * state when that read itself fails. An error that carries a code is forwarded
 * to the strict result contract, which emits only the fixed public details for
 * that code; an error the contract refuses: a code outside the public list,
 * such as an MCP -32603: and an error with no code each collapse to the fixed
 * setup_failed details, so no internal message or path ever reaches the
 * renderer.
 */
const FILE_FAULT_CODES = new Set(["file_busy", "no_permission", "disk_full", "read_only", "missing"]);

/** The public file-fault details for one OS failure, or null when it is not one. */
function fileFaultDetails(error) {
  if (FILE_FAULT_CODES.has(error?.code)) return errorDetails(error.code);
  const classified = classifyFileFault(error);
  return FILE_FAULT_CODES.has(classified) ? errorDetails(classified) : null;
}

async function failed(error) {
  const state = await installer.state().catch(() => repairRequiredState(updateController?.snapshot?.()));
  const fault = fileFaultDetails(error);
  try {
    return envelope(state, fault || (error?.code ? error : errorDetails("setup_failed")));
  } catch {
    return envelope(state, fault || errorDetails("setup_failed"));
  }
}

async function respond(options) {
  try { return envelope(await installer.state(options), null); } catch { return failed(errorDetails("setup_failed")); }
}

function loadWindowFile(window, file) {
  let timer = null;
  const deadline = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("renderer_load_timed_out")), WINDOW_LOAD_TIMEOUT_MS);
    timer.unref?.();
  });
  return Promise.race([
    Promise.resolve().then(() => window.loadFile(file)),
    deadline
  ]).finally(() => clearTimeout(timer));
}

function showWindowLoadFailure() {
  try { dialog.showErrorBox(WINDOW_LOAD_FAILURE_TITLE, WINDOW_LOAD_FAILURE_MESSAGE); } catch {}
}

async function createWindow() {
  const window = new BrowserWindow({
    width: 940,
    height: 720,
    minWidth: 320,
    minHeight: 640,
    show: false,
    title: "Morrow Bridge",
    backgroundColor: "#F5F4EE",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true
    }
  });
  if (rendererSmokeReceipt) {
    window.webContents.on("dom-ready", () => recordRendererSmokeStage("dom_ready"));
    window.webContents.on("did-finish-load", () => recordRendererSmokeStage("load_finished"));
    window.webContents.on("did-fail-load", (_event, errorCode) => {
      recordRendererSmokeStage("load_failed", Number.isInteger(errorCode) ? errorCode : null);
    });
    window.webContents.on("render-process-gone", (_event, details) => {
      const reasons = new Set(["clean-exit", "abnormal-exit", "killed", "crashed", "oom", "launch-failed", "integrity-failure"]);
      recordRendererSmokeStage("render_process_gone", reasons.has(details?.reason) ? details.reason.trim() : "other");
    });
    window.webContents.on("console-message", (_event, level) => {
      if (level >= 2) recordRendererSmokeStage("console_error");
    });
    window.webContents.on("unresponsive", () => recordRendererSmokeStage("unresponsive"));
    recordRendererSmokeStage("window_created");
  }
  mainWindow = window;
  window.once("closed", () => { if (mainWindow === window) mainWindow = null; });
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.on("will-attach-webview", (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  try {
    await loadWindowFile(window, path.join(__dirname, "renderer", "index.html"));
    if (window.isDestroyed()) {
      if (mainWindow === window) mainWindow = null;
      return null;
    }
    if (rendererSmokeReceipt) {
      window.once("show", () => {
        recordRendererSmokeStage("window_show_event");
        markRendererSmokeWindowReady(window);
      });
      rendererSmokeWindowShowRequested = true;
    }
    window.show();
    markRendererSmokeWindowReady(window);
    return window;
  } catch {
    if (mainWindow === window) mainWindow = null;
    if (!window.isDestroyed()) window.destroy();
    if (!desktopLifecycle.isClosing()) showWindowLoadFailure();
    return null;
  }
}

/** Owns bootstrap, activation, and quit as one closing lifecycle. */
function createDesktopLifecycle({ target, initialize, currentWindow, openWindow, closeResources, reportFailure = () => {} }) {
  if (!target || typeof target.quit !== "function" || typeof initialize !== "function"
    || typeof currentWindow !== "function" || typeof openWindow !== "function" || typeof closeResources !== "function"
    || typeof reportFailure !== "function") {
    throw new TypeError("Desktop lifecycle needs an app and resource functions");
  }
  let bootstrap = null;
  let opening = null;
  let shutdown = null;
  let closing = false;
  let complete = false;
  const state = Object.freeze({ isClosing: () => closing });
  const initialized = () => {
    bootstrap ??= Promise.resolve().then(() => closing ? false : initialize(state));
    return bootstrap;
  };
  const close = () => {
    if (shutdown) return shutdown;
    closing = true;
    shutdown = Promise.resolve()
      .then(async () => {
        const pending = [bootstrap, opening].filter(Boolean);
        if (pending.length > 0) await Promise.allSettled(pending);
        await closeResources();
      })
      .catch(() => undefined)
      .then(() => {
        complete = true;
        target.quit();
      });
    return shutdown;
  };
  return Object.freeze({
    open() {
      if (closing) return Promise.resolve(null);
      opening ??= initialized().then((showWindow) => {
        if (closing || showWindow !== true) return null;
        const current = currentWindow();
        return current && !current.isDestroyed() ? current : openWindow();
      }).catch(() => {
        // A failed bootstrap keeps its rejection, so every later activation
        // would fail the same way with no window to carry the reason. The
        // failure is reported once and the app quits instead of waiting.
        if (!closing) reportFailure();
        void close();
        return null;
      }).finally(() => { opening = null; });
      return opening;
    },
    close,
    handleQuit(event) {
      if (complete) return;
      event.preventDefault();
      void close();
    },
    isClosing: () => closing,
    pending: () => shutdown
  });
}

/** Starts optional network work after the desktop surface is ready to answer. */
function startUpdatesInBackground(controller, allowed = () => true) {
  return Promise.resolve().then(() => allowed() ? controller.start() : undefined).catch(() => undefined);
}

function publishUpdateSnapshot(snapshot) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  mainWindow.webContents.send(UPDATE_STATE_CHANNEL, snapshot);
  return true;
}

async function openDesktopWindow() {
  const window = await createWindow();
  if (!window) return null;
  updateSubscription ??= updateController.subscribe(publishUpdateSnapshot);
  if (!updatesStarted) {
    updatesStarted = true;
    // Update discovery can wait on DNS, TLS, the release host, or a large
    // download. The ready window and every IPC handler already exist before
    // any of that optional network work starts.
    void startUpdatesInBackground(updateController, () => !desktopLifecycle.isClosing());
  }
  return window;
}

async function closeDesktopResources() {
  const unsubscribe = updateSubscription;
  const updates = updateController;
  const controller = installer;
  updateSubscription = null;
  updateController = null;
  installer = null;
  unsubscribe?.();
  try { updates?.stop(); } catch {}
  await controller?.closeRuntimeMonitor();
}

/**
 * Brings the window Morrow already has back to the front. A start that cannot
 * take the single-instance lock has nothing of its own to show, so the answer
 * to it is the window that exists.
 */
function focusExistingWindow(window) {
  if (!window || window.isDestroyed()) return false;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  return true;
}

/**
 * Morrow runs as one instance. A second one would build its own
 * InstallerController, start a second runtime monitor over the same journal,
 * and ask for the same local-owner maintenance lease, which acquireRestartLease
 * can only guard inside one process. The instance that holds the lock keeps
 * that ownership, so every later start returns the focus to it and quits.
 *
 * `currentWindow` is read when a second instance starts, not now: the window
 * exists only after bootstrap opens it. The second instance's command
 * line stays unread, so one Morrow never takes an instruction from another.
 */
function claimSingleInstance(target, currentWindow) {
  if (!target.requestSingleInstanceLock()) return false;
  target.on("second-instance", () => focusExistingWindow(currentWindow()));
  return true;
}

function startupInitializationBoundMs() {
  const configured = Number(process.env.MORROW_STARTUP_INITIALIZATION_BOUND_MS);
  if (Number.isSafeInteger(configured) && configured >= 50 && configured <= 120_000) return configured;
  return 20_000;
}

/** A thrown startup failure is swallowed. A read that never settles still opens the window. */
async function settleStartupInitialization(operation) {
  let timer = null;
  const timeout = new Promise((resolve) => { timer = setTimeout(resolve, startupInitializationBoundMs()); });
  try {
    await Promise.race([Promise.resolve(operation).catch(() => {}), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function startMorrow(lifecycle) {
  if (lifecycle.isClosing()) return false;
  if (!rendererSmokeRequestIsValid()) {
    app.exitCode = 2;
    app.quit();
    return false;
  }
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  installer = createInstallerController({
    app,
    dialog,
    shell,
    platform: process.platform,
    homeDirectory: testRoot ? path.join(testRoot, "Home") : os.homedir(),
    testRoot,
    isTestMode: IS_TEST_MODE,
    payloadRoot: fixedPayloadRoot(),
    productVersion: PRODUCT_VERSION,
    trustedBridgeReleaseManifestSha256,
    trustedMcpRuntimeManifestSha256,
    trustedMcpRuntimeNodeSha256,
    // The Chrome route this build was packaged for. An unreadable or absent
    // value keeps the temporary unpacked route; see bridgeDeliveryMode().
    bridgeDelivery: BUILD_METADATA.bridgeDelivery,
    detectAssistant,
    appLocation: currentAppLocation,
    // On success Electron quits this copy and opens the moved one.
    moveToApplications: async () => typeof app.moveToApplicationsFolder === "function" && app.moveToApplicationsFolder() === true,
    updateSnapshot: () => updateController?.snapshot()
  });
  await settleStartupInitialization(installer.initializeBridgeAtStartup());
  if (lifecycle.isClosing()) return false;
  updateController = createAppUpdateController(await updateAttemptWindowsAccess());
  if (lifecycle.isClosing() || await runDesktopSmokeIfRequested()) return false;
  if (lifecycle.isClosing()) return false;
  // Check status is the one state read that looks at this computer again. Every
  // other read, including the one on window focus, uses what Morrow already read.
  ipcMain.handle("installer:get-state", async (event, ...input) => {
    trusted(event);
    if (rendererSmokeReceipt) recordRendererSmokeStage("state_requested");
    const result = await respond({ recheckAssistants: input[0]?.recheckAssistants === true });
    if (rendererSmokeReceipt) recordRendererSmokeStage("state_replied");
    if (rendererSmokeReceipt) rendererSmokeStateDelivered = true;
    return result;
  });
  ipcMain.handle("installer:renderer-ready", async (event, ...input) => {
    trusted(event);
    noInput(input);
    if (rendererSmokeReceipt) recordRendererSmokeStage("renderer_ready");
    markRendererSmokeStateRendered();
  });
  ipcMain.handle("installer:choose-workspace", async (event) => {
    trusted(event);
    try {
      // Choosing a folder also binds every configured assistant to it, so this
      // answers with the state that step reached, and with the exact reason
      // when part of it did not finish.
      const selected = await installer.configureWorkspace(mainWindow);
      return selected ? respond() : failed(errorDetails("cancelled"));
    } catch (error) {
      return failed(error);
    }
  });
  // Blackboard is not shipped yet. The four handlers that write Blackboard
  // credentials and configuration register only when the shared flag is on, so
  // a release with the feature off has no reachable Blackboard channel.
  if (BLACKBOARD_ENABLED) {
    ipcMain.handle("installer:configure-blackboard", async (event, input) => {
      trusted(event);
      try {
        await installer.configureBlackboard(input);
        return respond();
      } catch (error) {
        return failed(knownRefusalOr(error, MAINTENANCE_REFUSALS, errorDetails("blackboard_configuration_invalid")));
      }
    });
    ipcMain.handle("installer:select-blackboard-courses", async (event, input) => {
      trusted(event);
      try {
        await installer.selectBlackboardCourses(input);
        return respond();
      } catch (error) {
        return failed(knownRefusalOr(error, MAINTENANCE_REFUSALS, errorDetails("blackboard_course_selection_invalid")));
      }
    });
    // Removal answers with the state Morrow read back from its own files, so a
    // secret this computer still holds is never reported as removed.
    ipcMain.handle("installer:remove-blackboard-tenant", async (event, input) => {
      trusted(event);
      try {
        await installer.removeBlackboardTenant(input);
        return respond();
      } catch (error) {
        return failed(knownRefusalOr(error, MAINTENANCE_REFUSALS, errorDetails("blackboard_removal_failed")));
      }
    });
    ipcMain.handle("installer:remove-blackboard-data", async (event, ...input) => {
      trusted(event);
      try {
        noInput(input);
        await installer.removeBlackboardData();
        return respond();
      } catch (error) {
        return failed(knownRefusalOr(error, MAINTENANCE_REFUSALS, errorDetails("blackboard_removal_failed")));
      }
    });
  }
  ipcMain.handle("installer:install-assistant", async (event, input) => {
    trusted(event);
    try {
      if (!input || typeof input !== "object" || Object.keys(input).length !== 1) throw new TypeError("invalid input");
      await installer.installAssistant(assertAssistantId(input.assistantId), mainWindow);
      return respond();
    } catch (error) {
      return failed(error);
    }
  });
  ipcMain.handle("installer:remove-assistant", async (event, input) => {
    trusted(event);
    try {
      if (!input || typeof input !== "object" || Object.keys(input).length !== 1) throw new TypeError("invalid input");
      await installer.removeAssistant(assertAssistantId(input.assistantId));
      return respond();
    } catch (error) {
      return failed(error);
    }
  });
  ipcMain.handle("installer:reveal-bridge-folder", async (event) => {
    trusted(event);
    try { await installer.revealBridgeFolder(); return respond(); }
    catch { return failed(errorDetails("bridge_folder_unavailable")); }
  });
  ipcMain.handle("installer:reveal-materials-folder", async (event) => {
    trusted(event);
    try { await installer.revealMaterialsFolder(); return respond(); }
    catch { return failed(errorDetails("materials_folder_unavailable")); }
  });
  // Makes Morrow's own default materials folder again after it was deleted.
  // The controller refuses any other folder, so a chosen one is never replaced.
  ipcMain.handle("installer:restore-materials-folder", async (event, ...input) => {
    trusted(event);
    try {
      noInput(input);
      await installer.restoreMaterialsFolder();
      return respond();
    } catch (error) {
      return failed(error);
    }
  });
  // Copies one example request to the system clipboard. Morrow writes nothing
  // else there, and this step changes no setup state, so it answers with the
  // state that already exists.
  ipcMain.handle("installer:copy-to-clipboard", async (event, input) => {
    trusted(event);
    try {
      if (!input || typeof input !== "object" || typeof input.text !== "string" || input.text.length === 0 || Object.keys(input).length !== 1) throw new TypeError("invalid input");
    } catch (error) {
      return failed(error);
    }
    try {
      clipboard.writeText(input.text);
      return respond();
    } catch {
      return failed(errorDetails("clipboard_write_failed"));
    }
  });
  // Opens the support page in the person's default browser. The address
  // comes only from the fixed allow list above, never from the renderer (D5).
  ipcMain.handle("installer:open-support", async (event, ...input) => {
    trusted(event);
    try {
      noInput(input);
    } catch (error) {
      return failed(error);
    }
    try {
      await shell.openExternal(EXTERNAL_ADDRESSES.support);
      return respond();
    } catch {
      return failed(errorDetails("external_open_failed"));
    }
  });
  // Opens the download page in the person's default browser. The address
  // comes only from the fixed allow list above, never from the renderer (D5).
  ipcMain.handle("installer:open-download-page", async (event, ...input) => {
    trusted(event);
    try {
      noInput(input);
    } catch (error) {
      return failed(error);
    }
    try {
      await shell.openExternal(EXTERNAL_ADDRESSES.download);
      return respond();
    } catch {
      return failed(errorDetails("external_open_failed"));
    }
  });
  ipcMain.handle("installer:reconcile-bridge", async (event, ...input) => {
    trusted(event);
    try {
      noInput(input);
    } catch (error) {
      return failed(error);
    }
    try {
      await installer.reconcileBridgeRelease();
      return respond();
    } catch (error) {
      // A known refusal keeps its own fixed public text; anything else stays generic.
      return failed(knownRefusalOr(error, [...MAINTENANCE_REFUSALS, "bridge_reload_unconfirmed", "bridge_update_failed"], errorDetails("bridge_check_failed")));
    }
  });
  ipcMain.handle("installer:check-for-updates", async (event, ...input) => {
    trusted(event);
    try {
      noInput(input);
      await updateController.check();
      return respond();
    } catch (error) {
      return failed(error);
    }
  });
  ipcMain.handle("installer:install-update", async (event, ...input) => {
    trusted(event);
    try {
      noInput(input);
      await updateController.installWhenIdle();
      return respond();
    } catch (error) {
      return failed(error);
    }
  });
  ipcMain.handle("installer:run-first-read", async (event, ...input) => {
    trusted(event);
    try {
      noInput(input);
      await installer.firstSafeRead();
      return respond();
    } catch (error) {
      return failed(error);
    }
  });
  ipcMain.handle("installer:open-claude-desktop", async (event, ...input) => {
    trusted(event);
    try {
      noInput(input);
      await installer.openClaudeDesktop();
      return respond();
    } catch (error) {
      return failed(error);
    }
  });
  ipcMain.handle("installer:reveal-claude-extension", async (event, ...input) => {
    trusted(event);
    try {
      noInput(input);
      await installer.revealClaudeDesktopBundle();
      return respond();
    } catch (error) {
      return failed(error);
    }
  });
  ipcMain.handle("installer:repair", async (event, ...input) => {
    trusted(event);
    try {
      noInput(input);
      // Repair returns the state it reached, so the answer is that state and
      // never a separate claim that the repair succeeded.
      const repaired = await installer.repair();
      if (repaired?.runtime?.status === "ready") await updateController.reconcileAfterRepair();
      return envelope({ ...repaired, updates: updateController.snapshot() }, null);
    } catch (error) {
      return failed(error);
    }
  });
  ipcMain.handle("installer:restore-bridge", async (event, ...input) => {
    trusted(event);
    try {
      noInput(input);
      return envelope(await installer.restorePreviousBridge(), null);
    } catch (error) {
      return failed(error);
    }
  });
  ipcMain.handle("installer:check-assistant-connection", async (event, ...input) => {
    trusted(event);
    try {
      noInput(input);
      await installer.checkAssistantConnection();
      return respond();
    } catch (error) {
      return failed(error);
    }
  });
  ipcMain.handle("installer:move-to-applications", async (event, ...input) => {
    trusted(event);
    try {
      noInput(input);
      await installer.moveToApplications();
      return respond();
    } catch (error) {
      return failed(error);
    }
  });
  ipcMain.handle("installer:remove-data", async (event, ...input) => {
    trusted(event);
    try {
      noInput(input);
      // The removal reports which paths are gone and which remain inside the
      // state it returns, so the answer is that state and never a separate
      // claim that everything was removed.
      await installer.removeData(mainWindow);
      return respond();
    } catch (error) {
      return failed(error);
    }
  });
  return true;
}

const desktopLifecycle = createDesktopLifecycle({
  target: app,
  initialize: startMorrow,
  currentWindow: () => mainWindow,
  openWindow: openDesktopWindow,
  closeResources: closeDesktopResources,
  reportFailure: showWindowLoadFailure
});

if (claimSingleInstance(app, () => mainWindow)) {
  app.whenReady().then(() => desktopLifecycle.open());
} else {
  // A duplicate start builds no controller, starts no runtime monitor, and
  // writes nothing outside the bounded Windows-smoke receipt.
  app.exitCode = 0;
  writeConcurrentStartSmokeReceipt().catch(() => {}).then(() => app.quit());
}

app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
app.on("activate", () => { void desktopLifecycle.open(); });
app.on("before-quit", (event) => desktopLifecycle.handleQuit(event));

// Electron ignores these exports; the installer tests use them to run the real
// guards, the real single-instance decision, and the real access-control
// classification the Windows smoke receipt carries.
module.exports = { UPDATE_STATE_CHANNEL, claimSingleInstance, createDesktopLifecycle, focusExistingWindow, smokeWindowsAclClassification, startUpdatesInBackground, trusted };

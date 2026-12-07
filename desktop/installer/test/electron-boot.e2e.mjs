#!/usr/bin/env node
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const INSTALLER_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DESKTOP_ROOT = resolve(INSTALLER_ROOT, "..");
const MAIN_ENTRY = join(INSTALLER_ROOT, "main.cjs");
const INSTALLER_PACKAGE = join(INSTALLER_ROOT, "package.json");
const VERSION = JSON.parse(await readFile(join(DESKTOP_ROOT, "package.json"), "utf8")).version;
const WIDTHS = [320, 390, 1440, 1920];
const THEMES = ["light", "dark"];
const BOOT_TIMEOUT_MS = 120_000;
const RENDER_TIMEOUT_MS = 30_000;

// The real first run must not be the installer smoke contract. The smoke
// receipts use a test root and a test mode; this launch proves the production
// path boots with both absent.
assert.equal(
  process.env.MORROW_INSTALLER_TEST_MODE,
  undefined,
  "MORROW_INSTALLER_TEST_MODE must be unset for the real Electron boot"
);

const { actionView } = await import(pathToFileURL(join(INSTALLER_ROOT, "shared", "setup-view.mjs")).href);
const { workspacePackages } = await import(
  pathToFileURL(join(DESKTOP_ROOT, "scripts", "package-mcp-bundle.mjs")).href
);
const requireFromInstaller = createRequire(join(INSTALLER_ROOT, "package.json"));
const requireFromGatewayCore = createRequire(join(DESKTOP_ROOT, "packages", "gateway-core", "package.json"));
const electronExecutable = requireFromInstaller("electron");
const { _electron } = await import("playwright");

const artifactsRoot = resolve(
  process.env.MORROW_ELECTRON_BOOT_ARTIFACTS || join(DESKTOP_ROOT, "output", "electron-boot")
);
await mkdir(artifactsRoot, { recursive: true, mode: 0o700 });

function inside(root, candidate) {
  const resolved = resolve(candidate);
  return resolved === root || resolved.startsWith(`${root}${sep}`);
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function walkFiles(directory, prefix = "") {
  const files = [];
  const visit = async (current, relative) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      const target = join(current, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`the staged payload contains a symbolic link: ${child}`);
      if (entry.isDirectory()) await visit(target, child);
      else if (entry.isFile()) files.push(prefix ? `${prefix}/${child}` : child);
      else throw new Error(`the staged payload contains an unsupported entry: ${child}`);
    }
  };
  await visit(directory, "");
  return files.sort();
}

async function recordFile(appRoot, relativePath) {
  const file = join(appRoot, ...relativePath.split("/"));
  const info = await stat(file);
  return { path: relativePath, bytes: info.size, sha256: sha256(await readFile(file)) };
}

/** The package directory that owns one resolved module entry. */
function packageRootFromEntry(entry, name) {
  let current = dirname(entry);
  for (;;) {
    const manifest = join(current, "package.json");
    if (existsSync(manifest)) {
      try {
        if (JSON.parse(readFileSync(manifest, "utf8")).name === name) return current;
      } catch { /* Keep walking until the named package root appears. */ }
    }
    const parent = dirname(current);
    if (parent === current) throw new Error(`could not find the package root for ${name}`);
    current = parent;
  }
}

/**
 * Stages the built workspace packages the way package-mcp-bundle.mjs does,
 * then writes the runtime manifest and package input manifest the real runtime
 * verification reads. The digests are the real digests of these staged bytes.
 */
async function stagePayload(root) {
  const payload = join(root, "payload");
  const appRoot = join(payload, "app");
  await mkdir(appRoot, { recursive: true, mode: 0o700 });
  const packages = workspacePackages();
  for (const entry of packages) {
    const packageDir = join(appRoot, "packages", entry.directory);
    await cp(join(entry.source, "dist"), join(packageDir, "dist"), { recursive: true, dereference: true });
    await cp(join(entry.source, "package.json"), join(packageDir, "package.json"), { dereference: true });
    const moduleDir = join(appRoot, "node_modules", ...entry.name.split("/"));
    await mkdir(dirname(moduleDir), { recursive: true, mode: 0o700 });
    await cp(packageDir, moduleDir, { recursive: true, dereference: true });
  }
  for (const name of ["runtime-monitor.mjs", "process-lifetime.cjs", "atomic-file.cjs"]) {
    await cp(join(INSTALLER_ROOT, "shared", name), join(appRoot, "installer", name), { dereference: true });
  }
  await mkdir(join(appRoot, "bridge-release", "extension"), { recursive: true, mode: 0o700 });
  await writeFile(join(appRoot, "bridge-release", "manifest.json"), "{}\n");
  await writeFile(
    join(appRoot, "bridge-release", "extension", "manifest.json"),
    `${JSON.stringify({ manifest_version: 3, name: "Morrow Bridge", version: "1.0.0" })}\n`
  );
  await mkdir(join(appRoot, "connector", "extension"), { recursive: true, mode: 0o700 });
  await writeFile(
    join(appRoot, "connector", "extension", "manifest.json"),
    `${JSON.stringify({ manifest_version: 3, name: "Morrow Bridge", version: "1.0.0" })}\n`
  );

  const entitiesEntry = requireFromGatewayCore.resolve("entities");
  const entitiesDirectory = packageRootFromEntry(entitiesEntry, "entities");
  await cp(entitiesDirectory, join(appRoot, "node_modules", "entities"), { recursive: true, dereference: true });

  const nodeTarget = process.platform === "win32"
    ? join(payload, "runtime", "node", "node.exe")
    : join(payload, "runtime", "node", "bin", "node");
  await mkdir(dirname(nodeTarget), { recursive: true, mode: 0o700 });
  await cp(process.execPath, nodeTarget, { dereference: true });
  if (process.platform !== "win32") await chmod(nodeTarget, 0o755);

  const directFiles = [];
  for (const relativePath of [
    ...await walkFiles(join(appRoot, "packages"), "packages"),
    ...await walkFiles(join(appRoot, "installer"), "installer")
  ]) directFiles.push(await recordFile(appRoot, relativePath));
  const dependencies = [];
  for (const entry of packages) {
    const prefix = `node_modules/${entry.name}`;
    const files = [];
    for (const relativePath of await walkFiles(join(appRoot, ...prefix.split("/")), prefix)) {
      files.push(await recordFile(appRoot, relativePath));
    }
    const packageJson = files.find((file) => file.path === `${prefix}/package.json`);
    if (!packageJson) throw new Error(`the staged payload is missing ${prefix}/package.json`);
    dependencies.push({ name: entry.name, version: String(entry.manifest.version), packageJson, files });
  }

  const entrypoint = directFiles.find((file) => file.path === "packages/mcp-server/dist/index.js");
  if (!entrypoint) {
    throw new Error("the built payload is missing packages/mcp-server/dist/index.js; run pnpm build first");
  }
  const gateway = packages.find((entry) => entry.name === "@morrow-lms/gateway");
  if (!gateway) throw new Error("the workspace package list has no @morrow-lms/gateway package");
  const manifestBytes = Buffer.from(`${JSON.stringify({
    schema: "morrow.mcp-runtime-manifest.v2",
    package: { name: gateway.name, version: String(gateway.manifest.version) },
    entrypoint,
    dependencies,
    directFiles
  })}\n`);
  await writeFile(join(appRoot, "mcp-runtime-manifest.json"), manifestBytes);
  const manifestSha256 = sha256(manifestBytes);
  const inputBytes = Buffer.from(`${JSON.stringify({
    schema: "morrow.desktop-package-input.v2",
    source: { head: "0".repeat(40), dirty: false, statusSha256: "0".repeat(64) },
    files: [...directFiles, ...dependencies.flatMap((dependency) => dependency.files)],
    mcpRuntime: { path: "app/mcp-runtime-manifest.json", sha256: manifestSha256 }
  })}\n`);
  await writeFile(join(appRoot, "package-input-manifest.json"), inputBytes);
  return { payload, manifestSha256, nodeSha256: sha256(await readFile(nodeTarget)) };
}

/**
 * The harness app loads the real main entry after giving it the digest metadata
 * the packaged build carries. Linux is not a shipped desktop target, so the
 * same harness narrows only the updater adapter's platform gate there.
 */
async function harnessDirectory(root, appData, userDataDir, { manifestSha256, nodeSha256 }) {
  const directory = join(root, "harness");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(
    join(directory, "package.json"),
    `${JSON.stringify({ name: "morrow-electron-boot-harness", version: VERSION, main: "main.cjs" }, null, 2)}\n`
  );
  const linuxShim = process.platform === "linux" ? `const Module = require("node:module");
const load = Module._load;
Module._load = function (request, parent, isMain) {
  const loaded = load.call(this, request, parent, isMain);
  if (typeof request === "string"
    && request.endsWith("electron-updater-adapter.cjs")
    && loaded
    && typeof loaded.createElectronUpdaterAdapter === "function") {
    const create = loaded.createElectronUpdaterAdapter;
    return {
      ...loaded,
      createElectronUpdaterAdapter: (options) => create({
        ...options,
        platform: options && options.platform === "linux" ? "win32" : options && options.platform
      })
    };
  }
  return loaded;
};
` : "";
  await writeFile(
    join(directory, "main.cjs"),
    `"use strict";
${linuxShim}const { app: harnessApp } = require("electron");
harnessApp.setPath("appData", ${JSON.stringify(appData)});
harnessApp.setPath("userData", ${JSON.stringify(userDataDir)});
const installerPackage = require(${JSON.stringify(INSTALLER_PACKAGE)});
installerPackage.morrow = {
  ...(installerPackage.morrow || {}),
  mcpRuntime: {
    manifestSha256: ${JSON.stringify(manifestSha256)},
    nodeSha256: ${JSON.stringify(nodeSha256)}
  }
};
require(${JSON.stringify(MAIN_ENTRY)});
`
  );
  return directory;
}

async function lockNames(directory) {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter((name) => /^Singleton/.test(name) || /\.lock$/i.test(name) || /\.lock\./i.test(name));
}

function withTimeout(promise, milliseconds, message) {
  let timer = null;
  const deadline = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), milliseconds);
    timer.unref?.();
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

async function waitForExit(child) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise((done) => setTimeout(done, 100));
  }
}

const root = await realpath(await mkdtemp(join(tmpdir(), "morrow-electron-boot-")));
const home = join(root, "home");
const appData = join(root, "appdata");
const userDataDir = join(appData, "Morrow");
const localAppData = join(root, "localappdata");
const temp = join(root, "temp");
for (const directory of [home, appData, userDataDir, localAppData, temp]) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
}

assert.equal(inside(root, home), true);
assert.equal(inside(root, appData), true);
assert.notEqual(resolve(home), resolve(process.env.HOME || ""));

const seeded = await stagePayload(root);
const harness = await harnessDirectory(root, appData, userDataDir, seeded);

const environment = { ...process.env };
for (const name of ["MORROW_INSTALLER_TEST_MODE", "MORROW_INSTALLER_PAYLOAD"]) delete environment[name];
Object.assign(environment, {
  HOME: home,
  USERPROFILE: home,
  APPDATA: appData,
  LOCALAPPDATA: localAppData,
  XDG_CONFIG_HOME: join(home, ".config"),
  XDG_CACHE_HOME: join(home, ".cache"),
  XDG_DATA_HOME: join(home, ".local", "share"),
  XDG_STATE_HOME: join(home, ".local", "state"),
  TMPDIR: temp,
  TEMP: temp,
  TMP: temp,
  MORROW_INSTALLER_PAYLOAD: seeded.payload
});

const observedPages = new Set();
const consoleErrors = [];
const pageErrors = [];
function watchPage(page) {
  if (observedPages.has(page)) return;
  observedPages.add(page);
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
}

let application = null;
let receipt = null;
try {
  application = await _electron.launch({
    executablePath: electronExecutable,
    args: [harness, `--user-data-dir=${userDataDir}`],
    cwd: INSTALLER_ROOT,
    env: environment,
    timeout: BOOT_TIMEOUT_MS
  });
  application.on("window", watchPage);

  const page = await withTimeout(application.firstWindow(), RENDER_TIMEOUT_MS, "the app did not open a window in time");
  watchPage(page);
  await page.waitForFunction(() => Boolean(globalThis.morrowInstaller), null, { timeout: RENDER_TIMEOUT_MS });

  const mainTestMode = await application.evaluate(() => process.env.MORROW_INSTALLER_TEST_MODE);
  assert.equal(mainTestMode, undefined, "the launched main process must not run in installer test mode");

  await page.waitForSelector("#action-content:not([hidden])", { timeout: RENDER_TIMEOUT_MS });
  await page.locator("#loading").waitFor({ state: "hidden", timeout: RENDER_TIMEOUT_MS });

  const result = await page.evaluate(async () => globalThis.morrowInstaller.invoke("installer:get-state"));
  assert.equal(result.ok, true, "the real first state read must succeed");
  assert.equal(result.state.schema, "morrow.installer-state.v1");
  assert.notEqual(result.state.lifecycle, "repair_required", "the staged real payload must pass runtime verification");
  assert.notEqual(result.state.runtime?.status, "repair_required", "the staged runtime must not require repair");

  const expected = actionView(result.state);
  const renderedTitle = (await page.locator("#action-title").textContent()).trim();
  assert.equal(renderedTitle, expected.title, "the setup view must render the state's real first action");
  assert.equal(renderedTitle, "Choose your assistant.", "the fresh profile must render the real first action");
  assert.equal((await page.locator("#page-title").textContent()).trim(), "Connect your assistant to your courses");

  const session = await page.context().newCDPSession(page);
  const screenshots = [];
  const backgrounds = {};
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme });
    backgrounds[theme] = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    for (const width of WIDTHS) {
      await session.send("Emulation.setDeviceMetricsOverride", {
        width,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false
      });
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      const file = join(artifactsRoot, `${theme}-${width}.png`);
      await page.screenshot({ path: file, animations: "disabled" });
      screenshots.push(file);
    }
  }
  await session.send("Emulation.clearDeviceMetricsOverride");

  assert.notEqual(backgrounds.dark, backgrounds.light, "the dark screenshot must use the dark color scheme");
  assert.equal(screenshots.length, WIDTHS.length * THEMES.length);
  for (const file of screenshots) {
    const info = await readFile(file);
    assert.ok(info.byteLength > 1_000, `${file} must contain a rendered screenshot`);
  }

  assert.deepEqual(consoleErrors, [], "the renderer must log no console errors");
  assert.deepEqual(pageErrors, [], "the renderer must raise no page errors");

  const pageTitle = await page.title();
  const userData = await application.evaluate(({ app }) => app.getPath("userData"));
  const canonicalUserData = await realpath(userData).catch(() => userData);
  assert.equal(inside(root, canonicalUserData), true, "the app must keep its profile inside the throwaway root");
  assert.notEqual(resolve(canonicalUserData), resolve(process.env.HOME || ""));

  const child = application.process();
  await application.close();
  application = null;
  await waitForExit(child);
  assert.equal(child.exitCode, 0, `the app must quit cleanly, not with exit ${child.exitCode ?? child.signalCode}`);

  const locks = [
    ...(await lockNames(userData)),
    ...(await lockNames(join(userData, "State"))),
    ...(await lockNames(join(userData, "Window data")))
  ];
  assert.deepEqual(locks, [], "a clean quit must leave no lock files");

  receipt = {
    schema: "morrow.electron-boot-receipt.v1",
    status: "passed",
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron,
    version: VERSION,
    testMode: { environmentUnset: true, mainProcessUnset: true },
    isolation: { home: home, appData: appData, userData },
    payload: { complete: true, manifestSha256: seeded.manifestSha256, nodeSha256: seeded.nodeSha256 },
    window: { opened: true, title: pageTitle, firstState: renderedTitle },
    lifecycle: result.state.lifecycle,
    errors: { console: consoleErrors.length, page: pageErrors.length },
    quit: { exitCode: child.exitCode, signal: child.signalCode },
    locks,
    screenshots: screenshots.map((file) => file.slice(artifactsRoot.length + 1))
  };
} finally {
  if (application) {
    await application.close().catch(() => {});
  }
  await rm(root, { recursive: true, force: true });
}

if (receipt) {
  await writeFile(join(artifactsRoot, "receipt.json"), `${JSON.stringify(receipt, null, 2)}\n`);
}

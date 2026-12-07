const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");
const { ASSISTANTS, BLACKBOARD_ENABLED, assertAssistantId, envelope, installerState } = require("../shared/contract.cjs");
const { createInstallerController, errorDetails, repairRequiredState } = require("../shared/installer-controller.cjs");
const { initializeBridgeDirectory } = require("../shared/bridge-updates.cjs");

const installerRoot = path.resolve(__dirname, "..");
const electronPath = require.resolve("electron", { paths: [installerRoot] });
const mainPath = require.resolve("../main.cjs");
const preloadPath = require.resolve("../preload.cjs");
const contractPath = require.resolve("../shared/contract.cjs");

/**
 * Loads the real Electron main module with a stub `electron`, so the tests run
 * the guards Morrow ships instead of matching their source text. Nothing in the
 * module body reaches the filesystem: `app.whenReady()` never resolves here.
 */
function loadMain() {
  require.cache[electronPath] = {
    id: electronPath,
    filename: electronPath,
    path: path.dirname(electronPath),
    loaded: true,
    children: [],
    paths: [],
    exports: {
      app: {
        isPackaged: false,
        getVersion: () => "1.0.0-rc.0",
        getPath: () => installerRoot,
        setName() {},
        setPath() {},
        requestSingleInstanceLock: () => true,
        whenReady: () => new Promise(() => {}),
        on() {},
        quit() {}
      },
      BrowserWindow: class {},
      dialog: {},
      ipcMain: { handle() {} },
      session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
      shell: {}
    }
  };
  return require(mainPath);
}

/**
 * Replaces one module in the require cache and answers with the undo, so a test
 * can run the module Morrow ships against injected pieces and leave the cache as
 * it found it.
 */
function plant(id, exports) {
  const previous = require.cache[id];
  require.cache[id] = { id, filename: id, path: path.dirname(id), loaded: true, children: [], paths: [], exports };
  return () => {
    if (previous) require.cache[id] = previous;
    else delete require.cache[id];
  };
}

/**
 * Runs the start installer/main.cjs performs, with Electron, the updater and the
 * installer controller injected, and records what that start registers: every
 * IPC channel, the window it opens with its guards, and the answers the session
 * gives. Nothing here reaches the filesystem or the network. The app is not
 * packaged, so the update policy is disabled and the update controller stops
 * before its first check.
 */
async function startedMorrow(controller = {}, updateController = null) {
  const recorded = { channels: [], handlers: new Map(), events: new Map(), permissions: {}, sent: [], window: null, loadedFile: null, windowOpen: null, started: null };
  const webContents = {
    mainFrame: { url: pathToFileURL(fs.realpathSync(path.join(installerRoot, "renderer", "index.html"))).href },
    on(event, handler) { recorded.events.set(event, handler); return webContents; },
    setWindowOpenHandler(handler) { recorded.windowOpen = handler; },
    send(channel, value) { recorded.sent.push([channel, value]); }
  };
  const updatesModule = require("../shared/updates.cjs");
  const undo = [
    plant(electronPath, {
      app: {
        isPackaged: false,
        getVersion: () => "1.0.0-rc.0",
        getPath: () => path.join(os.tmpdir(), "morrow-start-user-data"),
        setName() {},
        setPath() {},
        requestSingleInstanceLock: () => true,
        // main.cjs starts Morrow from app.whenReady().then(startMorrow) and
        // drops that promise. Holding it here is what lets the test await the
        // start and see a failure in it instead of a hang.
        whenReady: () => ({ then(onReady) { recorded.started = Promise.resolve().then(onReady); return recorded.started; } }),
        on() {},
        quit() {}
      },
      BrowserWindow: class {
        constructor(options) { this.options = options; this.webContents = webContents; recorded.window = this; }
        isDestroyed() { return false; }
        once() {}
        show() {}
        loadFile(file) { recorded.loadedFile = file; }
      },
      dialog: {},
      ipcMain: { handle(channel, handler) { recorded.channels.push(channel); recorded.handlers.set(channel, handler); } },
      session: {
        defaultSession: {
          setPermissionRequestHandler(handler) { recorded.permissions.request = handler; },
          setPermissionCheckHandler(handler) { recorded.permissions.check = handler; }
        }
      },
      shell: {}
    }),
    plant(require.resolve("electron-updater", { paths: [installerRoot] }), { autoUpdater: {} }),
    plant(require.resolve("../shared/electron-updater-adapter.cjs"), {
      createElectronUpdaterAdapter: () => ({
        identity: { currentVersion: "1.0.0-rc.0", platform: process.platform, arch: process.arch, feedId: "morrow-github-stable" },
        checkForUpdates() {}, downloadUpdate() {}, quitAndInstall() {}, on() {}, removeListener() {}
      })
    }),
    plant(require.resolve("../shared/updates.cjs"), {
      ...updatesModule,
      createUpdateController: (...args) => updateController || updatesModule.createUpdateController(...args)
    }),
    plant(require.resolve("../shared/installer-controller.cjs"), {
      ...require("../shared/installer-controller.cjs"),
      createInstallerController: () => ({ initializeBridgeAtStartup: async () => {}, ...controller })
    })
  ];
  const payload = process.env.MORROW_INSTALLER_PAYLOAD;
  process.env.MORROW_INSTALLER_PAYLOAD = path.join(os.tmpdir(), "morrow-start-payload");
  delete require.cache[mainPath];
  try {
    require(mainPath);
    assert.notEqual(recorded.started, null, "Morrow never reached app.whenReady()");
    await recorded.started;
  } finally {
    delete require.cache[mainPath];
    for (const restore of undo.reverse()) restore();
    if (payload === undefined) delete process.env.MORROW_INSTALLER_PAYLOAD;
    else process.env.MORROW_INSTALLER_PAYLOAD = payload;
  }
  return recorded;
}

/**
 * Loads the real preload against a stub `electron` and answers with the bridge
 * it exposes, the channel set that bridge admits, and every call that reached
 * `ipcRenderer`.
 */
function loadedPreload() {
  const invoked = [];
  const listeners = new Map();
  let exposed = null;
  const restore = plant(electronPath, {
    contextBridge: { exposeInMainWorld(key, value) { exposed = { key, value }; } },
    ipcRenderer: {
      invoke: (...call) => { invoked.push(call); return Promise.resolve("delivered"); },
      on(channel, listener) { listeners.set(channel, listener); },
      removeListener(channel, listener) { if (listeners.get(channel) === listener) listeners.delete(channel); }
    }
  });
  delete require.cache[preloadPath];
  try {
    const loaded = require(preloadPath);
    return { methods: loaded.METHODS, updateChannel: loaded.UPDATE_STATE_CHANNEL, exposed, invoked, listeners };
  } finally {
    delete require.cache[preloadPath];
    restore();
  }
}

/** The attributes of one HTML tag, by lower-case name. */
function tagAttributes(tag) {
  const found = new Map();
  for (const attribute of tag.matchAll(/([a-zA-Z-]+)="([^"]*)"/g)) found.set(attribute[1].toLowerCase(), attribute[2]);
  return found;
}

/**
 * The Content-Security-Policy the markup declares, as its directives and the
 * offset it sits at. A meta policy governs only what the parser reaches after
 * it, so that offset is part of the answer.
 */
function declaredPolicy(html) {
  for (const meta of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attributes = tagAttributes(meta[0]);
    if (attributes.get("http-equiv")?.toLowerCase() !== "content-security-policy") continue;
    const directives = new Map();
    for (const directive of (attributes.get("content") || "").split(";")) {
      const tokens = directive.trim().split(/\s+/).filter((token) => token.length > 0);
      if (tokens.length > 0) directives.set(tokens[0].toLowerCase(), tokens.slice(1));
    }
    return { at: meta.index, directives };
  }
  return null;
}

test("IPC contract exposes no implementation paths or privilege", () => {
  const state = installerState({
    lifecycle: "ready_for_assistant",
    assistants: [{ id: "codex", title: "ChatGPT", tier: "primary", detected: true, configured: false, selected: false, needsWorkspace: true, supported: true }],
    selectedAssistantId: null,
    workspaceSelected: false,
    runtimeStatus: "not_prepared",
    bridgeDelivery: "developer_temporary",
    bridgeLoadedInChrome: "unknown",
    bridgeFolderReady: false,
    bridgePaired: "unknown",
    courseSite: "unknown",
    runtimeVerifiedCourseCount: 0,
    selectedCourseName: null
  });
  const result = envelope(state);
  assert.equal(result.ok, true);
  assert.equal(JSON.stringify(result).includes("/"), false);
  assert.throws(() => assertAssistantId("../../anything"), /invalid/);
  assert.equal(assertAssistantId("codex"), "codex");
});

test("Check Bridge returns safe installer errors even when the runtime or state read fails", async () => {
  const state = repairRequiredState();
  let failure = errorDetails("runtime_repair_required");
  let stateFailure = false;
  const started = await startedMorrow({
    reconcileBridgeRelease: async () => { throw failure; },
    state: async () => {
      if (stateFailure) throw new Error("private state read failed");
      return state;
    }
  });
  const event = { sender: started.window.webContents, senderFrame: started.window.webContents.mainFrame };
  const check = () => started.handlers.get("installer:reconcile-bridge")(event);
  assert.deepEqual((await check()).error, errorDetails("runtime_repair_required"));

  failure = Object.assign(new Error("private lease detail"), { code: "active_or_uncertain_operations", recovery: "private internal path" });
  assert.deepEqual((await check()).error, errorDetails("active_or_uncertain_operations"));
  assert.doesNotMatch(JSON.stringify(await check()), /private/);

  failure = new Error("private Bridge mismatch detail");
  assert.deepEqual((await check()).error, errorDetails("bridge_check_failed"));

  // Chrome has not reloaded a staged Bridge update yet. The reload step shows
  // Check Bridge and Restore previous Bridge, and no Repair Morrow, so the
  // answer names only the Chrome reload.
  failure = Object.assign(new Error("private reload detail"), { code: "bridge_reload_unconfirmed" });
  const unreloaded = (await check()).error;
  assert.deepEqual(unreloaded, errorDetails("bridge_reload_unconfirmed"));
  assert.equal(unreloaded.message, "Chrome has not reloaded Morrow Bridge yet.");
  assert.equal(unreloaded.recovery, "In Chrome, open Manage Extensions and select Reload on Morrow Bridge, then select Check Bridge.");
  assert.doesNotMatch(JSON.stringify(unreloaded), /Repair|private/);

  // The Update panel offers only Update Bridge, so a failed update names that
  // control and Chrome's own Reload, never Repair Morrow or Check Bridge.
  failure = Object.assign(new Error("private staging detail"), { code: "bridge_update_failed" });
  const notUpdated = (await check()).error;
  assert.deepEqual(notUpdated, errorDetails("bridge_update_failed"));
  assert.match(notUpdated.recovery, /select Update Bridge again/);
  assert.doesNotMatch(JSON.stringify(notUpdated), /Repair|Check Bridge|private/);

  for (const error of [
    Object.assign(new Error("private MCP detail"), { code: -32603 }),
    { code: "unknown_runtime_error", message: "private runtime detail", recovery: "private internal path" },
    { code: "setup_failed", message: "private runtime detail", recovery: "private internal path" },
    null
  ]) {
    failure = error;
    for (const unreadable of [false, true]) {
      stateFailure = unreadable;
      const result = await check();
      assert.equal(result.ok, false);
      assert.deepEqual(result.state, unreadable ? {
        ...state,
        updates: {
          schema: "morrow.desktop-update.v1",
          revision: 1,
          status: "unavailable",
          currentVersion: "1.0.0-rc.0",
          availableVersion: null,
          automatic: false,
          reason: "updates_disabled"
        }
      } : state);
      assert.deepEqual(result.error, errorDetails("bridge_check_failed"));
      assert.doesNotMatch(JSON.stringify(result), /private/);
    }
  }
});

test("installer state exposes only public Blackboard tenant fields", () => {
  const input = {
    lifecycle: "ready_for_assistant",
    assistants: [],
    selectedAssistantId: null,
    workspaceSelected: false,
    runtimeStatus: "not_prepared",
    bridgeDelivery: "developer_temporary",
    bridgeLoadedInChrome: "unknown",
    bridgeFolderReady: false,
    bridgePaired: "unknown",
    courseSite: "unknown",
    runtimeVerifiedCourseCount: 0,
    selectedCourseName: null,
    blackboard: {
      schema: "morrow.blackboard.health.v1",
      status: "api_configured_live_untested",
      tenants: [{
        id: "example-university",
        baseUrl: "https://learn.example.edu/",
        principalId: "_123_1",
        courseBindings: [],
        applicationKey: "must-not-reach-renderer",
        clientSecret: "must-not-reach-renderer",
        credentialRef: "file",
        sourcePath: "/private/secret.txt",
      }],
    },
  };
  const state = installerState(input);
  assert.deepEqual(state.blackboard, {
    schema: "morrow.blackboard.health.v1",
    status: "api_configured_live_untested",
    tenants: [{ id: "example-university", baseUrl: "https://learn.example.edu", principalId: "_123_1", accountVerified: false, availableCourses: [], courseBindings: [] }],
  });
  const serialized = JSON.stringify(state);
  for (const forbidden of ["must-not-reach-renderer", "credentialRef", "sourcePath", "/private/secret.txt", "clientSecret", "applicationKey"]) {
    assert.equal(serialized.includes(forbidden), false, `${forbidden} reached renderer state`);
  }
  const repair = installerState({ ...input, blackboard: { ...input.blackboard, status: "credential_missing" } });
  assert.equal(repair.blackboard.status, "credential_missing");
  assert.deepEqual(repair.blackboard.tenants, state.blackboard.tenants, "safe tenant identity survives a credential repair state");
  assert.equal(JSON.stringify(repair).includes("must-not-reach-renderer"), false);
  const damagedConfig = installerState({ ...input, blackboard: { ...input.blackboard, status: "configuration_repair_required" } });
  assert.deepEqual(damagedConfig.blackboard.tenants, [], "an unreadable config publishes no inferred tenant");
});

test("a runtime-verified account alone is not a selected course", () => {
  const bindings = [
    { runtimeVerified: true, courseId: undefined },
    { runtimeVerified: true, courseId: "42", courseName: "Biology" }
  ];
  const selected = bindings.filter((value) => value.runtimeVerified === true && typeof value.courseId === "string" && /^[1-9][0-9]{0,18}$/.test(value.courseId));
  assert.equal(selected.length, 1);
  assert.equal(selected[0].courseName, "Biology");
});

test("the installer uses the shared knot with a live-text wordmark and the ChatGPT label", () => {
  const renderer = fs.readFileSync(path.join(installerRoot, "renderer", "index.html"), "utf8");
  // The brand mark and the two managed-device notes exist only in this markup,
  // so these four assertions read it directly. installer/test/renderer.test.cjs
  // proves which note the renderer shows.
  assert.match(renderer, /<img class="brand-mark" src="\.\.\/assets\/morrow-knot\.svg"[^>]*alt=""><span>morrow<\/span>/);
  assert.doesNotMatch(renderer, /\.png/);
  assert.match(renderer, /id="windows-note"[^>]*data-platform="win32" hidden/);
  assert.match(renderer, /id="macos-note"[^>]*data-platform="darwin" hidden/);
  // Moving to Applications uses macOS's own move, which asks for an administrator password when
  // this account cannot write to Applications, as on many managed Macs. The note must not deny it.
  const macNote = /id="macos-note"[^>]*>([^<]+)</.exec(renderer)[1];
  assert.doesNotMatch(macNote, /does not ask for an administrator password/);
  assert.match(macNote, /can ask for an administrator password/);
  for (const raster of ["morrow-wordmark.png", "morrow-wordmark-dark.png"]) {
    assert.equal(fs.existsSync(path.join(installerRoot, "assets", raster)), false, `${raster} is no longer used`);
  }
  assert.deepEqual(
    fs.readFileSync(path.join(installerRoot, "assets", "morrow-knot.svg")),
    fs.readFileSync(path.join(installerRoot, "..", "connector", "extension", "brand", "morrow-knot.svg")),
  );
  assert.equal(ASSISTANTS.find((assistant) => assistant.id === "codex")?.title, "ChatGPT");
});

test("the setup page declares a Content-Security-Policy that admits only the files it ships", () => {
  const html = fs.readFileSync(path.join(installerRoot, "renderer", "index.html"), "utf8");
  const styles = fs.readFileSync(path.join(installerRoot, "renderer", "styles.css"), "utf8");
  const policy = declaredPolicy(html);
  assert.match(html, /<h2 id="action-title" tabindex="-1"><\/h2>/, "the changing step heading must accept programmatic focus");
  assert.notEqual(policy, null, "the setup page declares no Content-Security-Policy");
  assert.deepEqual(Object.fromEntries(policy.directives), {
    "default-src": ["'none'"],
    "script-src": ["'self'"],
    "style-src": ["'self'"],
    "img-src": ["'self'", "data:"],
    "font-src": ["'self'"],
    "connect-src": ["'none'"],
    "form-action": ["'none'"],
    "base-uri": ["'none'"]
  });
  // Chromium ignores these in a meta policy and reports the refusal as a console
  // error at every start, so naming one claims a protection the page never has.
  // The window is never framed: it is the top-level window main.cjs opens, and
  // that window refuses navigation, webviews and new windows.
  for (const ignored of ["frame-ancestors", "report-uri", "sandbox"]) {
    assert.equal(policy.directives.has(ignored), false, `a meta policy cannot carry ${ignored}`);
  }
  // A meta policy governs only what the parser reaches after it, so it must come
  // before the stylesheet, the script and the mark.
  for (const tag of ["<link", "<script", "<img"]) {
    assert.equal(policy.at < html.indexOf(tag), true, `the policy must be declared before ${tag}`);
  }

  // `'self'` admits the files beside the page and nothing else, so every address
  // the page and its stylesheet name must be a relative path that exists.
  const referenced = [
    ...[...html.matchAll(/<(?:link|script|img|source)\b[^>]*>/gi)].flatMap((tag) => {
      const attributes = tagAttributes(tag[0]);
      const candidates = (attributes.get("srcset") || "").split(",").map((candidate) => candidate.trim().split(/\s+/)[0]);
      return [attributes.get("href"), attributes.get("src"), ...candidates];
    }),
    ...[...styles.matchAll(/url\(\s*"([^"]*)"\s*\)/g)].map((reference) => reference[1])
  ].filter((reference) => typeof reference === "string" && reference.length > 0);
  // Without these two the page has no style and no behavior, so finding them is
  // what proves this scan read the page instead of finding nothing.
  for (const shipped of ["styles.css", "renderer.js"]) {
    assert.equal(referenced.includes(shipped), true, `the page no longer references ${shipped}`);
  }
  assert.equal(referenced.length >= 4, true, "the page references fewer files than it ships");
  for (const reference of referenced) {
    // The policy's img-src admits `data:` outright, so a self-contained image
    // URI is not a same-origin file reference and is never a broken path.
    if (reference.startsWith("data:")) {
      assert.match(reference, /^data:image\//, `${reference} is a data URI the img-src data: allowance does not cover`);
      continue;
    }
    assert.doesNotMatch(reference, /^[a-zA-Z][a-zA-Z0-9+.-]*:|^\/\//, `${reference} is not same-origin`);
    assert.equal(fs.existsSync(path.resolve(installerRoot, "renderer", reference)), true, `${reference} is missing`);
  }

  // The policy allows no inline script or style, so the markup and the two
  // sources that write into it must carry none.
  for (const source of ["renderer/index.html", "renderer/renderer.js", "shared/setup-view.mjs"]) {
    const text = fs.readFileSync(path.join(installerRoot, source), "utf8");
    assert.doesNotMatch(text, /\sstyle="/, `${source} carries an inline style the policy blocks`);
    assert.doesNotMatch(text, /\son[a-z]+="/, `${source} carries an inline handler the policy blocks`);
    assert.doesNotMatch(text, /<style[\s>]/, `${source} carries an inline stylesheet the policy blocks`);
  }
  assert.doesNotMatch(html, /'unsafe-inline'|'unsafe-eval'/, "the setup page loosens its own policy");
});

test("main registers exactly the channels the renderer bridge admits", async () => {
  const started = await startedMorrow();
  const preload = loadedPreload();
  assert.equal(preload.exposed?.key, "morrowInstaller");
  assert.equal(started.channels.length > 0, true, "the start registered no channel");
  assert.equal(started.channels.length, new Set(started.channels).size, "a channel is registered twice");
  // A channel on one side only is either unreachable from the renderer or an
  // unguarded action the bridge would hand to a main handler that is not there.
  // Blackboard is the one flag-gated group: the preload always admits it, and
  // main registers it only when the shared flag is on.
  const blackboardChannels = new Set([
    "installer:configure-blackboard",
    "installer:select-blackboard-courses",
    "installer:remove-blackboard-tenant",
    "installer:remove-blackboard-data"
  ]);
  const expected = [...preload.methods].filter((channel) => BLACKBOARD_ENABLED || !blackboardChannels.has(channel));
  assert.deepEqual([...started.channels].sort(), [...expected].sort());

  for (const channel of started.channels) {
    assert.equal(await preload.exposed.value.invoke(channel), "delivered", `${channel} does not reach main through the bridge`);
  }
  assert.deepEqual(preload.invoked, started.channels.map((channel) => [channel]));
  assert.equal(await preload.exposed.value.rendererReady(), "delivered");
  assert.deepEqual(preload.invoked.at(-1), ["installer:renderer-ready"]);
  await assert.rejects(() => preload.exposed.value.invoke("installer:remove-data-now"), /Unsupported Morrow action\./);
  assert.equal(preload.invoked.length, started.channels.length + 1, "a refused action still reached main");
});

test("automatic update I/O starts only after the window and every IPC handler are ready", async () => {
  let releaseStart;
  let startCalls = 0;
  const blockedStart = new Promise((resolve) => { releaseStart = resolve; });
  const snapshot = {
    schema: "morrow.desktop-update.v1",
    revision: 1,
    status: "checking",
    currentVersion: "1.0.0",
    availableVersion: null,
    automatic: true,
    reason: null
  };
  const updates = {
    snapshot: () => snapshot,
    subscribe(listener) { listener(snapshot); return () => {}; },
    start() { startCalls += 1; return blockedStart; },
    check: async () => snapshot,
    installWhenIdle: async () => snapshot,
    stop() {}
  };
  let deadline = null;
  try {
    const started = await Promise.race([
      startedMorrow({}, updates),
      new Promise((_resolve, reject) => { deadline = setTimeout(() => reject(new Error("desktop start waited for update I/O")), 1_000); })
    ]);
    assert.notEqual(started.window, null);
    assert.equal(started.loadedFile, path.join(installerRoot, "renderer", "index.html"));
    assert.equal(started.handlers.size, started.channels.length);
    assert.equal(started.handlers.has("installer:get-state"), true);
    assert.equal(startCalls, 1);
  } finally {
    clearTimeout(deadline);
    releaseStart(snapshot);
  }
});

test("main and preload deliver background update snapshots through one removable event channel", async () => {
  const started = await startedMorrow();
  const preload = loadedPreload();
  assert.equal(started.sent.length > 0, true, "the update subscription published no initial state");
  assert.equal(started.sent[0][0], preload.updateChannel);

  const received = [];
  const unsubscribe = preload.exposed.value.subscribeUpdates((snapshot) => received.push(snapshot));
  const snapshot = {
    schema: "morrow.desktop-update.v1",
    revision: 2,
    status: "ready",
    currentVersion: "1.0.0",
    availableVersion: "1.0.1",
    automatic: true,
    reason: null
  };
  preload.listeners.get(preload.updateChannel)({}, snapshot);
  assert.deepEqual(received, [snapshot]);
  unsubscribe();
  assert.equal(preload.listeners.has(preload.updateChannel), false);
  assert.throws(() => preload.exposed.value.subscribeUpdates(null), /listener/);

  const html = fs.readFileSync(path.join(installerRoot, "renderer", "index.html"), "utf8");
  const updateStatus = html.match(/<p id="updates-copy"[^>]*>/)?.[0] || "";
  assert.match(updateStatus, /role="status"/);
  assert.match(updateStatus, /aria-live="polite"/);
  assert.match(updateStatus, /aria-atomic="true"/);
});

test("the setup window opens sandboxed and refuses navigation, webviews, new windows and permissions", async () => {
  const started = await startedMorrow();
  assert.deepEqual(started.window?.options.webPreferences, {
    preload: path.join(installerRoot, "preload.cjs"),
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true
  });
  assert.equal(started.loadedFile, path.join(installerRoot, "renderer", "index.html"));

  for (const event of ["will-navigate", "will-attach-webview"]) {
    const handler = started.events.get(event);
    assert.equal(typeof handler, "function", `the window installs no ${event} guard`);
    let prevented = false;
    handler({ preventDefault() { prevented = true; } });
    assert.equal(prevented, true, `${event} is not prevented`);
  }
  assert.deepEqual(started.windowOpen({ url: "https://example.edu/" }), { action: "deny" });

  let requested = null;
  started.permissions.request({}, "media", (answer) => { requested = answer; });
  assert.equal(requested, false, "a permission request is not refused");
  assert.equal(started.permissions.check({}, "media", "https://example.edu/"), false, "a permission check is not refused");
});

test("preload and main expose the fixed update and first-read actions used by the renderer", () => {
  const preload = fs.readFileSync(path.join(installerRoot, "preload.cjs"), "utf8");
  const main = fs.readFileSync(path.join(installerRoot, "main.cjs"), "utf8");
  const renderer = fs.readFileSync(path.join(installerRoot, "renderer", "renderer.js"), "utf8");
  for (const channel of ["installer:reconcile-bridge", "installer:check-for-updates", "installer:install-update", "installer:run-first-read", "installer:open-claude-desktop", "installer:reveal-claude-extension"]) {
    assert.match(preload, new RegExp(`"${channel}"`));
    assert.match(main, new RegExp(`ipcMain\\.handle\\("${channel}"`));
    assert.match(renderer, new RegExp(`invoke\\("${channel}"`));
  }
});

/**
 * Every installer source outside `test/`. The test directory is excluded
 * because these are the strings the tests name to prove they are gone.
 */
function installerSources(directory = installerRoot) {
  const sources = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (["node_modules", "dist", "assets", "test"].includes(entry.name)) continue;
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) sources.push(...installerSources(target));
    else if (/\.(cjs|mjs|js|html|css|json|md)$/.test(entry.name)) sources.push(target);
  }
  return sources;
}

test("no installer source passes a browser-internal address to Chrome or keeps the removed Chrome-page channel", () => {
  // Assembled from parts so a plain search of the installer for either string
  // finds no source, and no match inside this scanner either.
  const browserScheme = `chrome:${"//"}`;
  const removedChannel = `open-bridge${"-install"}`;
  const sources = installerSources();
  assert.equal(sources.length > 10, true, "the installer source scan found almost nothing");
  for (const file of sources) {
    const relative = path.relative(installerRoot, file);
    const text = fs.readFileSync(file, "utf8");
    // chrome-policy.mjs only names each browser's own extensions page so setup
    // can point at it; it never hands the address to the shell.
    if (relative === path.join("shared", "chrome-policy.mjs")) continue;
    assert.equal(text.includes(browserScheme), false, `${relative} passes a browser-internal address to Chrome`);
    assert.equal(text.includes(removedChannel), false, `${relative} keeps the removed Chrome-page channel`);
  }
});

/**
 * A Bridge release the app can install into its own folder. The extension key
 * is the real one, so the derived extension identity matches the identity the
 * installer controller requires.
 */
async function bridgeRelease(root) {
  const digest = (value) => crypto.createHash("sha256").update(value).digest("hex");
  const bundled = path.join(root, "bridge-release");
  const sourceDirectory = path.join(bundled, "extension");
  await fs.promises.mkdir(sourceDirectory, { recursive: true });
  const manifest = {
    manifest_version: 3,
    name: "Morrow Bridge fixture",
    version: "1.0.0",
    key: JSON.parse(fs.readFileSync(path.join(installerRoot, "..", "connector", "extension", "manifest.json"), "utf8")).key,
    permissions: ["storage", "tabs"],
    host_permissions: ["http://127.0.0.1/*"],
    optional_host_permissions: ["https://*/*"],
    background: { service_worker: "service-worker.js", type: "module" }
  };
  await fs.promises.writeFile(path.join(sourceDirectory, "manifest.json"), `${JSON.stringify(manifest)}\n`);
  await fs.promises.writeFile(path.join(sourceDirectory, "service-worker.js"), "export const version = \"1.0.0\";\n");
  const files = [];
  for (const relative of ["manifest.json", "service-worker.js"]) {
    const content = await fs.promises.readFile(path.join(sourceDirectory, relative));
    files.push({ path: relative, bytes: content.byteLength, sha256: digest(content) });
  }
  const release = {
    schema: "morrow.bridge-release.v1",
    extensionId: "abeloclekioohahgedmjcdbpllfjfhko",
    version: "1.0.0",
    manifestSha256: digest(await fs.promises.readFile(path.join(sourceDirectory, "manifest.json"))),
    permissions: manifest.permissions,
    hostPermissions: manifest.host_permissions,
    optionalHostPermissions: manifest.optional_host_permissions,
    files
  };
  const releaseManifestPath = path.join(bundled, "manifest.json");
  await fs.promises.writeFile(releaseManifestPath, `${JSON.stringify(release)}\n`);
  return {
    sourceDirectory,
    releaseManifestPath,
    trustedReleaseManifestSha256: digest(await fs.promises.readFile(releaseManifestPath)),
    expectedExtensionId: release.extensionId
  };
}

test("the Bridge step shows the app-owned folder and reports a folder failure as its own bounded error", async () => {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "morrow-bridge-reveal-"));
  test.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  const userData = path.join(root, "UserData");
  await fs.promises.mkdir(userData, { recursive: true });
  const controller = (shell) => createInstallerController({
    app: { getPath: () => userData },
    dialog: {},
    shell,
    platform: process.platform,
    homeDirectory: path.join(root, "Home"),
    testRoot: null,
    isTestMode: false,
    payloadRoot: path.join(root, "Payload"),
    productVersion: "1.0.0-rc.0",
    trustedBridgeReleaseManifestSha256: () => null,
    trustedMcpRuntimeManifestSha256: () => null,
    detectAssistant: async () => false,
    runCli: async () => ({ code: 0, stdout: "", stderr: "" })
  });

  const revealed = [];
  const installer = controller({ showItemInFolder: (target) => revealed.push(target) });

  await assert.rejects(() => installer.revealBridgeFolder(), (error) => {
    assert.equal(error.code, "bridge_folder_unavailable");
    assert.notEqual(error.code, "bridge_delivery_unavailable");
    assert.doesNotMatch(error.message, /Chrome Web Store/);
    assert.doesNotMatch(error.recovery, /Chrome Web Store/);
    return true;
  }, "a missing Bridge folder must not be reported as a Chrome Web Store delivery failure");
  assert.deepEqual(revealed, [], "nothing was shown while the Bridge folder was missing");

  await initializeBridgeDirectory({
    ...await bridgeRelease(root),
    stateDirectory: installer.paths.state,
    bridgeDirectory: installer.paths.bridgeDirectory,
    initialChallenge: { challengeId: "morrow-reveal-challenge", nonce: "morrow-reveal-nonce-with-enough-entropy" }
  });

  await installer.revealBridgeFolder();
  assert.deepEqual(revealed, [path.join(installer.paths.bridgeDirectory, "manifest.json")]);

  const refusing = controller({ showItemInFolder: () => { throw new Error("no file manager answered"); } });
  await assert.rejects(() => refusing.revealBridgeFolder(), (error) => error.code === "bridge_folder_unavailable");

  const result = envelope(repairRequiredState(), errorDetails("bridge_folder_unavailable"));
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "bridge_folder_unavailable");
  assert.equal(result.error.message, "Morrow could not show the Morrow Bridge folder.");
});

// The default materials folder sits inside a folder the system hides, so Morrow opens it itself.
test("Show folder opens the materials folder Morrow uses, and reports a missing folder as its own error", async () => {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "morrow-materials-reveal-"));
  test.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  const userData = path.join(root, "UserData");
  await fs.promises.mkdir(userData, { recursive: true });
  const controller = (shell) => createInstallerController({
    app: { getPath: () => userData },
    dialog: {},
    shell,
    platform: process.platform,
    homeDirectory: path.join(root, "Home"),
    testRoot: null,
    isTestMode: false,
    payloadRoot: path.join(root, "Payload"),
    productVersion: "1.0.0-rc.0",
    trustedBridgeReleaseManifestSha256: () => null,
    trustedMcpRuntimeManifestSha256: () => null,
    detectAssistant: async () => false,
    runCli: async () => ({ code: 0, stdout: "", stderr: "" })
  });
  const opened = [];
  const installer = controller({ openPath: async (target) => { opened.push(target); return ""; } });

  await assert.rejects(() => installer.revealMaterialsFolder(), (error) => error.code === "materials_folder_unavailable");
  assert.deepEqual(opened, [], "nothing was opened while the materials folder was missing");

  await fs.promises.mkdir(installer.paths.defaultMaterials, { recursive: true });
  await installer.revealMaterialsFolder();
  assert.deepEqual(opened, [await fs.promises.realpath(installer.paths.defaultMaterials)]);

  const refusing = controller({ openPath: async () => "no file manager answered" });
  await assert.rejects(() => refusing.revealMaterialsFolder(), (error) => error.code === "materials_folder_unavailable");

  const result = envelope(repairRequiredState(), errorDetails("materials_folder_unavailable"));
  assert.equal(result.error.message, "Morrow could not open the materials folder.");
  assert.doesNotMatch(result.error.recovery, /\//, "the recovery names no path");
});

test("the Blackboard request clears FormData and reaches only the trusted filesystem transaction", () => {
  const preload = fs.readFileSync(path.join(installerRoot, "preload.cjs"), "utf8");
  const main = fs.readFileSync(path.join(installerRoot, "main.cjs"), "utf8");
  const controller = fs.readFileSync(path.join(installerRoot, "shared", "installer-controller.cjs"), "utf8");
  const renderer = fs.readFileSync(path.join(installerRoot, "renderer", "renderer.js"), "utf8");
  const transaction = fs.readFileSync(path.join(installerRoot, "shared", "blackboard.cjs"), "utf8");
  assert.match(preload, /"installer:configure-blackboard"/);
  assert.match(main, /ipcMain\.handle\("installer:configure-blackboard"/);
  assert.match(main, /await installer\.configureBlackboard\(input\);/);
  for (const channel of ["installer:configure-blackboard", "installer:select-blackboard-courses", "installer:remove-blackboard-data"]) {
    assert.match(preload, new RegExp(`"${channel}"`));
    assert.match(main, new RegExp(`ipcMain\\.handle\\("${channel}"`));
    assert.match(renderer, new RegExp(`invoke\\("${channel}"`));
  }
  assert.match(main, /errorDetails\("blackboard_configuration_invalid"\)/);
  assert.match(main, /await installer\.removeBlackboardData\(\);/);
  assert.match(controller, /hardenPrivateDirectory\(candidate, \{ trustedRoot: this\.home \}\)/);
  assert.match(controller, /privateDirectoryAccessAccepted\(candidate, \{ trustedRoot: this\.home \}\)/);
  assert.match(renderer, /fields\.get\("applicationSecret"\);\r?\n  fields\.delete\("applicationSecret"\);/);
  assert.match(renderer, /finally \{\r?\n    applicationSecret = "";/);
  assert.doesNotMatch(transaction, /\bfetch\b|BlackboardLearnRuntime|runtimeSnapshot|createRuntimeMonitor/);
});

test("an OS file fault from a setup step renders its plain file sentence", async () => {
  const mapping = [
    ["EBUSY", "file_busy"],
    ["EACCES", "no_permission"],
    ["ENOSPC", "disk_full"],
    ["EROFS", "read_only"],
    ["ENOENT", "missing"]
  ];
  for (const [osCode, code] of mapping) {
    const started = await startedMorrow({
      repair: async () => { throw Object.assign(new Error("private detail"), { code: osCode }); },
      state: async () => repairRequiredState()
    });
    const event = { sender: started.window.webContents, senderFrame: started.window.webContents.mainFrame };
    const answer = await started.handlers.get("installer:repair")(event);
    assert.equal(answer.error.code, code, `${osCode} was not classified`);
    assert.equal(answer.error.message, errorDetails(code).message);
    assert.doesNotMatch(JSON.stringify(answer), /private detail/);
  }
});

test("main authorizes IPC only from the canonical renderer main frame", () => {
  const { trusted } = loadMain();
  const canonical = pathToFileURL(fs.realpathSync(path.join(installerRoot, "renderer", "index.html"))).href;
  const mainFrame = { url: canonical };
  const webContents = { mainFrame };
  const window = { webContents };

  assert.doesNotThrow(() => trusted({ sender: webContents, senderFrame: mainFrame }, window));
  assert.throws(() => trusted({ sender: webContents, senderFrame: mainFrame }, null), /Untrusted installer request\./);
  assert.throws(() => trusted({ sender: { mainFrame: {} }, senderFrame: mainFrame }, window), /Untrusted installer request\./);
  assert.throws(() => trusted({ sender: webContents, senderFrame: { url: canonical } }, window), /Untrusted installer request\./);

  const uncanonical = `${pathToFileURL(installerRoot).href}/renderer/./index.html`;
  assert.notEqual(uncanonical, canonical);
  mainFrame.url = uncanonical;
  assert.throws(() => trusted({ sender: webContents, senderFrame: mainFrame }, window), /Untrusted installer request\./);
  mainFrame.url = "https://example.edu/index.html";
  assert.throws(() => trusted({ sender: webContents, senderFrame: mainFrame }, window), /Untrusted installer request\./);
});

test("no maintenance channel reaches the renderer", () => {
  assert.doesNotMatch(fs.readFileSync(path.join(installerRoot, "preload.cjs"), "utf8"), /maintenance/);
  assert.doesNotMatch(fs.readFileSync(path.join(installerRoot, "renderer", "renderer.js"), "utf8"), /maintenance/);
});

test("routine installer state does not create or rotate the app-owned Bridge directory", () => {
  const main = fs.readFileSync(path.join(installerRoot, "main.cjs"), "utf8");
  const controller = fs.readFileSync(path.join(installerRoot, "shared", "installer-controller.cjs"), "utf8");
  const state = controller.slice(controller.indexOf("  async state() {"), controller.indexOf("  async revealBridgeFolder() {"));
  assert.match(main, /settleStartupInitialization\(installer\.initializeBridgeAtStartup\(\)\)/);
  assert.match(main, /Promise\.resolve\(operation\)\.catch\(\(\) => \{\}\)/);
  assert.match(controller, /bridgeInstallationStatus/);
  assert.doesNotMatch(state, /initializeBridgeAtStartup|ensureBridgeDirectory|initializeBridgeDirectory|issueBridgeActiveFolderChallenge|bridgeInstallationStatus/);
});

test("an assistant settings error names only that absolute file, and only for errors about it", () => {
  const file = "/Users/teacher/.codex/config.toml";
  const named = envelope(repairRequiredState(), errorDetails("assistant_config_read_only", file));
  assert.equal(named.error.file, file);
  assert.equal(named.error.recovery, `Morrow changed nothing. Allow changes to ${file}, then try again.`);
  const windows = envelope(repairRequiredState(), { code: "assistant_config_busy", file: "C:\\Users\\t\\AppData\\Roaming\\Claude\\config.json" });
  assert.match(windows.error.recovery, /C:\\Users\\t\\AppData/);
  for (const unsafe of ["relative/config.toml", "/tmp/a\nb", "", 42]) {
    const result = envelope(repairRequiredState(), { code: "assistant_config_invalid", file: unsafe });
    assert.equal(result.error.file, undefined);
    assert.equal(result.error.recovery.includes("Morrow changed nothing."), true);
  }
  const unrelated = envelope(repairRequiredState(), { code: "setup_failed", file });
  assert.equal(unrelated.error.file, undefined);
  assert.equal(JSON.stringify(unrelated).includes(file), false);
});

// Every Blackboard step writes Morrow's own files under the maintenance fence,
// so an open assistant or a running change refuses it before Blackboard is
// contacted. That refusal says what holds Morrow; the Blackboard text would
// blame the credentials or ask for a retry that fails the same way.
test("a Blackboard step the maintenance fence refused keeps the refusal's own words", async () => {
  const state = repairRequiredState();
  let failure = null;
  const refuse = async () => { throw failure; };
  // The handlers register only when the shared flag is on, so this case plants
  // the flag. A release that ships with it off has no Blackboard channel.
  const restoreContract = plant(contractPath, { ...require(contractPath), BLACKBOARD_ENABLED: true });
  let started;
  try {
    started = await startedMorrow({
      configureBlackboard: refuse,
      selectBlackboardCourses: refuse,
      removeBlackboardTenant: refuse,
      removeBlackboardData: refuse,
      state: async () => state
    });
  } finally {
    restoreContract();
  }
  const event = { sender: started.window.webContents, senderFrame: started.window.webContents.mainFrame };
  const steps = [
    ["installer:configure-blackboard", [{ baseUrl: "https://learn.example.edu", applicationKey: "key-1", applicationSecret: "secret-1" }], "blackboard_configuration_invalid"],
    ["installer:select-blackboard-courses", [{ tenantId: "learn-example-edu", courseBindings: [] }], "blackboard_course_selection_invalid"],
    ["installer:remove-blackboard-tenant", [{ tenantId: "learn-example-edu" }], "blackboard_removal_failed"],
    ["installer:remove-blackboard-data", [], "blackboard_removal_failed"]
  ];
  for (const [channel, input, own] of steps) {
    const run = () => started.handlers.get(channel)(event, ...input);
    for (const code of ["runtime_other_client_connected", "runtime_request_in_flight", "runtime_change_running", "active_or_uncertain_operations", "runtime_repair_required"]) {
      failure = Object.assign(new Error("private fence detail"), { code });
      const answer = await run();
      assert.deepEqual(answer.error, errorDetails(code), `${channel} answers ${code} with its own words`);
      assert.doesNotMatch(JSON.stringify(answer), /private|Blackboard web address/);
    }
    // A failure on the Blackboard side keeps the step's own fixed text.
    failure = Object.assign(new Error("private Blackboard detail"), { code: "blackboard_discovery_failed" });
    assert.deepEqual((await run()).error, errorDetails(own), `${channel} keeps its own text for a Blackboard failure`);
    failure = new Error("private Blackboard detail");
    assert.deepEqual((await run()).error, errorDetails(own));
  }
});

test("with Blackboard off, the start registers no Blackboard IPC channel", async () => {
  const started = await startedMorrow();
  for (const channel of [
    "installer:configure-blackboard",
    "installer:select-blackboard-courses",
    "installer:remove-blackboard-tenant",
    "installer:remove-blackboard-data"
  ]) {
    assert.equal(started.handlers.has(channel), false, `${channel} registered while Blackboard is off`);
  }
});

test("Blackboard recoveries name only what the Blackboard form and course list offer", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "renderer", "index.html"), "utf8");
  const renderer = fs.readFileSync(path.join(__dirname, "..", "renderer", "renderer.js"), "utf8");
  const labels = [...html.matchAll(/<label for="blackboard-[^"]+">([^<]+)<\/label>/g)].map((match) => match[1]);
  assert.deepEqual(labels, ["Your Blackboard web address", "Application key from your Blackboard administrator", "Application secret"]);
  // Courses are chosen from the list Blackboard verified, with a button on each course.
  assert.match(renderer, /\? "Remove" : "Allow Morrow"/);
  const configuration = errorDetails("blackboard_configuration_invalid");
  assert.equal(configuration.recovery, "Check the Blackboard web address and the application key and secret from your administrator, then save again.");
  const selection = errorDetails("blackboard_course_selection_invalid");
  assert.equal(selection.recovery, "Select Check status, then select Allow Morrow or Remove on that course again. Your Blackboard connection was left as it was.");
  for (const text of [configuration.recovery, selection.recovery]) assert.doesNotMatch(text, /account ID|course ID|_45_1/);
  // After a save the form keeps only the web address, and a save needs the
  // application key, so changing the secret takes the key as well.
  const savedNote = html.match(/<p id="blackboard-saved-note"[^>]*>([^<]+)<\/p>/)[1];
  assert.match(savedNote, /To change the secret, paste the application key and the new secret, then save\.$/);
  assert.doesNotMatch(savedNote, /paste it again/);
});

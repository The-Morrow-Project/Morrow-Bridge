import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  BROWSER_FAMILIES,
  WINDOWS_DEFAULT_BROWSER_QUERY,
  detectDefaultBrowserFamily,
  isReadOnlyWindowsQuery,
  macDefaultBrowserBundle,
  readActiveBrowserPolicy,
} from "../shared/chrome-policy.mjs";
import { actionView, bridgeDeveloperModeBlocked, statusSummary } from "../shared/setup-view.mjs";

const require = createRequire(import.meta.url);
const { createInstallerController } = require("../shared/installer-controller.cjs");
const { installerState } = require("../shared/contract.cjs");

const FIXTURES = new URL("./fixtures/chrome-policy/", import.meta.url);
const fixture = (name) => readFileSync(new URL(name, FIXTURES), "utf8");

// A Linux host whose default browser and managed policy files are both fake.
// Every read is recorded so a test can prove which family was read.
function linuxIo({ defaultBrowser = "google-chrome.desktop", policies = {} } = {}) {
  const reads = [];
  return {
    reads,
    execFile: async (executable, args) => {
      reads.push(`${executable} ${args.join(" ")}`);
      if (executable !== "xdg-settings") throw new Error(`unexpected command ${executable}`);
      return { stdout: `${defaultBrowser}\n`, stderr: "" };
    },
    readdir: async (directory) => {
      reads.push(`readdir ${directory}`);
      if (!(directory in policies)) throw Object.assign(new Error("missing"), { code: "ENOENT" });
      return ["school.json"];
    },
    readFile: async (file) => {
      reads.push(`read ${file}`);
      const directory = path.posix.dirname(file);
      if (!(directory in policies)) throw Object.assign(new Error("missing"), { code: "ENOENT" });
      return policies[directory];
    },
  };
}

async function controllerState(t, io) {
  const root = await mkdtemp(path.join(os.tmpdir(), "morrow-chrome-policy-flow-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const installer = createInstallerController({
    app: { getPath: (name) => (name === "userData" ? path.join(root, "UserData") : root) },
    dialog: {},
    shell: { openPath: async () => "", openExternal: async () => {}, showItemInFolder: () => {} },
    platform: "linux",
    homeDirectory: path.join(root, "Home"),
    testRoot: null,
    isTestMode: false,
    payloadRoot: path.join(root, "Payload"),
    productVersion: "1.0.0-rc.0",
    trustedBridgeReleaseManifestSha256: () => null,
    trustedMcpRuntimeManifestSha256: () => null,
    detectAssistant: async () => false,
    runCli: async () => ({ code: 0, stdout: "", stderr: "" }),
    browserPolicyIo: io,
  });
  return installer.state({ recheckAssistants: true });
}

// The installer state at the unpacked Bridge step, carrying the policy the
// controller read. The view gets no chromePolicy option: it must use the state.
function bridgeStep(chromePolicy) {
  return installerState({
    lifecycle: "assistant_ready",
    chromePolicy,
    assistants: [{ id: "codex", title: "ChatGPT", tier: "primary", supported: true, needsWorkspace: true, detected: true, configured: true, connected: true, selected: true }],
    selectedAssistantId: "codex",
    workspaceSelected: true,
    runtimeStatus: "ready",
    bridgeDelivery: "developer_temporary",
    bridgeFolderReady: true,
    bridgeFolderPath: "/home/example/.config/Morrow/Bridge",
    bridgeLoadedInChrome: "unknown",
    bridgePaired: "unknown",
    courseSite: "unknown",
    runtimeVerifiedCourseCount: 0,
    selectedCourseName: null,
  });
}

test("a blocked policy flows from the controller read to the blocked Bridge panel", async (t) => {
  const io = linuxIo({
    defaultBrowser: "brave-browser.desktop",
    policies: { [BROWSER_FAMILIES.brave.linuxDirectory]: fixture("linux-blocked.json") },
  });
  const state = await controllerState(t, io);
  assert.equal(state.chromePolicy.status, "blocked");
  assert.equal(state.chromePolicy.blocked, true);
  assert.deepEqual(state.chromePolicy.browser, { id: "brave", name: "Brave", extensionsUrl: "brave://extensions" });
  assert.ok(io.reads.includes(`readdir ${BROWSER_FAMILIES.brave.linuxDirectory}`), "the default Brave family was read");
  assert.ok(!io.reads.includes(`readdir ${BROWSER_FAMILIES.chrome.linuxDirectory}`), "a Brave default does not read Chrome policy");

  const current = bridgeStep(state.chromePolicy);
  const view = actionView(current, { chosenAssistantId: "codex", platform: "linux" });
  assert.equal(view.state, "bridge_developer_mode_blocked");
  assert.match(view.body, /Brave is managed by your school/);
  assert.doesNotMatch(view.body, /Load unpacked|unknown/);
  assert.equal(bridgeDeveloperModeBlocked(current), true);
  assert.equal(statusSummary(current), "Chrome blocks added extensions");
});

test("an allowed policy flows through and keeps the normal Bridge steps", async (t) => {
  const io = linuxIo({ policies: { [BROWSER_FAMILIES.chrome.linuxDirectory]: fixture("linux-allowed.json") } });
  const state = await controllerState(t, io);
  assert.equal(state.chromePolicy.status, "allowed");
  assert.equal(state.chromePolicy.blocked, false);
  assert.equal(state.chromePolicy.browser.id, "chrome");

  const current = bridgeStep(state.chromePolicy);
  const view = actionView(current, { chosenAssistantId: "codex", platform: "linux" });
  assert.notEqual(view.state, "bridge_developer_mode_blocked");
  assert.equal(view.title, "Add Morrow Bridge.");
  assert.match(view.body, /<strong>Load unpacked<\/strong>/);
  assert.equal(bridgeDeveloperModeBlocked(current), false);
});

test("no managed policy flows through as no_policy, never unknown", async (t) => {
  const io = linuxIo({ defaultBrowser: "firefox.desktop" });
  const state = await controllerState(t, io);
  assert.equal(state.chromePolicy.status, "no_policy");
  assert.equal(state.chromePolicy.blocked, false);
  assert.equal(state.chromePolicy.browser.id, "chrome", "a non-Chromium default reads Chrome policy");
  assert.ok(io.reads.includes(`readdir ${BROWSER_FAMILIES.chrome.linuxDirectory}`));

  const current = bridgeStep(state.chromePolicy);
  const view = actionView(current, { chosenAssistantId: "codex", platform: "linux" });
  assert.equal(view.title, "Add Morrow Bridge.");
  assert.doesNotMatch(JSON.stringify(state.chromePolicy), /unknown/);
});

test("the default browser family is read without writing anything on each platform", async () => {
  assert.equal(isReadOnlyWindowsQuery(WINDOWS_DEFAULT_BROWSER_QUERY.arguments), true);
  const windows = (progId) => async (executable, args) => {
    assert.equal(executable, "reg.exe");
    assert.deepEqual(args, [...WINDOWS_DEFAULT_BROWSER_QUERY.arguments]);
    return { stdout: `\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice\r\n    ProgId    REG_SZ    ${progId}\r\n` };
  };
  for (const [progId, family] of [["ChromeHTML", "chrome"], ["MSEdgeHTM", "edge"], ["BraveHTML", "brave"], ["ChromiumHTM", "chromium"], ["FirefoxURL-308046B0AF4A39CB", "chrome"]]) {
    assert.equal((await detectDefaultBrowserFamily({ platform: "win32", execFile: windows(progId) })).id, family, progId);
  }

  const handlers = (bundle) => `<?xml version="1.0"?><plist version="1.0"><dict><key>LSHandlers</key><array>
    <dict><key>LSHandlerContentType</key><string>public.html</string><key>LSHandlerPreferredVersions</key><dict><key>LSHandlerRoleAll</key><string>-</string></dict><key>LSHandlerRoleAll</key><string>com.apple.safari</string></dict>
    <dict><key>LSHandlerPreferredVersions</key><dict><key>LSHandlerRoleAll</key><string>-</string></dict><key>LSHandlerRoleAll</key><string>${bundle}</string><key>LSHandlerURLScheme</key><string>https</string></dict>
  </array></dict></plist>`;
  assert.equal(macDefaultBrowserBundle(handlers("com.microsoft.edgemac")), "com.microsoft.edgemac");
  assert.equal(macDefaultBrowserBundle("not a plist"), null);
  for (const [bundle, family] of [["com.google.chrome", "chrome"], ["com.microsoft.edgemac", "edge"], ["com.brave.browser", "brave"], ["org.chromium.chromium", "chromium"], ["com.apple.safari", "chrome"]]) {
    const execFile = async (executable, args) => {
      assert.equal(executable, "plutil");
      assert.deepEqual(args.slice(0, 4), ["-convert", "xml1", "-o", "-"]);
      return { stdout: handlers(bundle) };
    };
    assert.equal((await detectDefaultBrowserFamily({ platform: "darwin", homeDirectory: "/Users/example", execFile })).id, family, bundle);
  }

  const failing = async () => { throw new Error("no answer"); };
  for (const platform of ["win32", "darwin", "linux"]) {
    assert.equal((await detectDefaultBrowserFamily({ platform, homeDirectory: "/Users/example", execFile: failing })).id, "chrome");
  }
  assert.equal((await detectDefaultBrowserFamily({ platform: "linux" })).id, "chrome");
});

test("an Edge default reads the Edge policy and names Edge", async () => {
  const io = linuxIo({
    defaultBrowser: "microsoft-edge.desktop",
    policies: { [BROWSER_FAMILIES.edge.linuxDirectory]: fixture("linux-developer-mode-blocked.json") },
  });
  const policy = await readActiveBrowserPolicy({ platform: "linux", ...io });
  assert.equal(policy.status, "blocked");
  assert.equal(policy.developerModeBlocked, true);
  assert.equal(policy.browser.id, "edge");
  assert.equal(policy.browser.extensionsUrl, "edge://extensions");
});

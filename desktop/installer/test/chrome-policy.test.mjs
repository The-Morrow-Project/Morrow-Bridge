import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import {
  BROWSER_FAMILIES,
  CHROME_BRIDGE_EXTENSION_ID,
  CHROME_POLICY_NAMES,
  CHROME_STORE_URL,
  browserExtensionsUrl,
  detectBrowserFamily,
  evaluateChromePolicy,
  isReadOnlyWindowsQuery,
  parseLinuxManagedPolicies,
  parseMacManagedPreferences,
  parseWindowsRegistryQuery,
  policyValuesFromRegistry,
  readChromePolicy,
  readLinuxPolicy,
  readMacPolicy,
  readWindowsPolicy,
  windowsPolicyQueries,
} from "../shared/chrome-policy.mjs";

const FIXTURES = new URL("./fixtures/chrome-policy/", import.meta.url);

function fixture(name) {
  return readFileSync(new URL(name, FIXTURES), "utf8");
}

function windowsEvaluation(name) {
  return evaluateChromePolicy(policyValuesFromRegistry(parseWindowsRegistryQuery(fixture(name))));
}

function macEvaluation(name) {
  return evaluateChromePolicy(parseMacManagedPreferences(fixture(name)) ?? {});
}

test("every browser family has its own extensions page", () => {
  assert.equal(detectBrowserFamily("Google Chrome").id, "chrome");
  assert.equal(detectBrowserFamily("chrome.exe").id, "chrome");
  assert.equal(detectBrowserFamily("Microsoft Edge").id, "edge");
  assert.equal(detectBrowserFamily("msedge.exe").id, "edge");
  assert.equal(detectBrowserFamily("Brave Browser").id, "brave");
  assert.equal(detectBrowserFamily("Chromium").id, "chromium");
  assert.equal(detectBrowserFamily("A browser Morrow has not seen").id, "chrome");
  assert.equal(browserExtensionsUrl("chrome"), "chrome://extensions");
  assert.equal(browserExtensionsUrl("edge"), "edge://extensions");
  assert.equal(browserExtensionsUrl("brave"), "brave://extensions");
  assert.equal(browserExtensionsUrl("chromium"), "chrome://extensions");
});

test("the Windows policy read is a read-only registry query with no admin step", () => {
  for (const family of ["chrome", "edge", "brave", "chromium"]) {
    const queries = windowsPolicyQueries(family);
    assert.equal(queries.length, 2, "one query per hive");
    assert.deepEqual(queries.map((query) => query.hive), ["HKLM", "HKCU"]);
    for (const query of queries) {
      assert.equal(query.executable, "reg.exe");
      assert.equal(query.arguments[0], "query");
      assert.equal(isReadOnlyWindowsQuery(query.arguments), true);
      assert.doesNotMatch(query.arguments.join(" "), /\b(?:add|delete|copy|import|export|load|restore|runas)\b/i);
    }
  }
  assert.equal(windowsPolicyQueries("edge")[0].arguments[1], "HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge");
  assert.equal(isReadOnlyWindowsQuery(["add", "HKCU\\Software\\Policies\\Google\\Chrome"]), false);
  assert.equal(isReadOnlyWindowsQuery(["query", "HKCU\\Software\\Policies\\Google\\Chrome", "/s", "delete"]), false);
});

test("Windows fixtures cover blocked, allowed, and no policy", () => {
  const blocked = windowsEvaluation("windows-blocked.txt");
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.unpackedBlocked, true);
  assert.equal(blocked.blocked, true);

  const allowed = windowsEvaluation("windows-allowed.txt");
  assert.equal(allowed.status, "allowed");
  assert.equal(allowed.blocked, false);
  assert.equal(allowed.allowlisted, true);

  const none = windowsEvaluation("windows-none.txt");
  assert.equal(none.status, "no_policy");
  assert.equal(none.blocked, false);
});

test("the developer-mode policy blocks on Windows and an explicit Allow wins", () => {
  const blocked = windowsEvaluation("windows-developer-mode-blocked.txt");
  assert.equal(blocked.developerModeBlocked, true);
  assert.equal(blocked.status, "blocked");

  const overridden = evaluateChromePolicy({
    [CHROME_POLICY_NAMES.developerToolsAvailability]: 2,
    [CHROME_POLICY_NAMES.developerMode]: 0,
  });
  assert.equal(overridden.developerModeBlocked, false);
  assert.equal(overridden.status, "allowed");
});

test("the Windows read uses only the planned queries and merges both hives", async () => {
  const calls = [];
  const values = await readWindowsPolicy({
    family: "chrome",
    execFile: async (executable, argumentsValue) => {
      calls.push({ executable, argumentsValue });
      assert.equal(isReadOnlyWindowsQuery(argumentsValue), true);
      return argumentsValue[1].startsWith("HKLM")
        ? fixture("windows-blocked.txt")
        : "";
    },
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((call) => call.executable), ["reg.exe", "reg.exe"]);
  assert.equal(evaluateChromePolicy(values).status, "blocked");
});

test("macOS fixtures cover blocked, allowed, and no policy", () => {
  assert.equal(macEvaluation("mac-blocked.plist").status, "blocked");
  assert.equal(macEvaluation("mac-blocked.plist").developerModeBlocked, true);
  assert.equal(macEvaluation("mac-allowed.plist").status, "allowed");
  assert.equal(macEvaluation("mac-none.plist").status, "no_policy");
});

test("the macOS developer-mode policy blocks on its own", () => {
  const blocked = macEvaluation("mac-developer-mode-blocked.plist");
  assert.equal(blocked.developerModeBlocked, true);
  assert.equal(blocked.status, "blocked");
});

test("an unreadable macOS policy file is no policy, never a block", () => {
  const binary = Buffer.from("bplist00").toString();
  assert.equal(parseMacManagedPreferences(binary), null);
  assert.equal(parseMacManagedPreferences("not a plist"), null);
  assert.equal(evaluateChromePolicy({}).status, "no_policy");
});

test("the macOS read converts a binary plist before parsing", async () => {
  let convertedPath = null;
  const values = await readMacPolicy({
    family: "chrome",
    convertPlist: async (path) => {
      convertedPath = path;
      return fixture("mac-blocked.plist");
    },
    readFile: async () => {
      throw new Error("binary plist should not be read as text");
    },
  });
  assert.equal(convertedPath, "/Library/Managed Preferences/com.google.Chrome.plist");
  assert.equal(evaluateChromePolicy(values).status, "blocked");
});

test("Linux fixtures cover blocked, allowed, and no policy", async () => {
  const read = async (name) => readLinuxPolicy({
    family: "chrome",
    readdir: async () => [name],
    readFile: async () => fixture(name),
  });
  assert.equal(evaluateChromePolicy(await read("linux-blocked.json")).status, "blocked");
  assert.equal(evaluateChromePolicy(await read("linux-allowed.json")).status, "allowed");
  assert.equal(evaluateChromePolicy(await read("linux-none.json")).status, "no_policy");
  assert.equal(evaluateChromePolicy(await read("linux-developer-mode-blocked.json")).status, "blocked");
});

test("several Linux managed files merge without losing a block", () => {
  const values = parseLinuxManagedPolicies([
    fixture("linux-allowed.json"),
    fixture("linux-blocked.json"),
    "{ not json",
  ]);
  const evaluation = evaluateChromePolicy(values);
  assert.equal(evaluation.status, "blocked");
  assert.equal(evaluation.unpackedBlocked, true);
  assert.equal(evaluation.allowlisted, true);
});

test("a missing Linux policy directory is no policy", async () => {
  const values = await readLinuxPolicy({
    readdir: async () => {
      throw new Error("missing");
    },
    readFile: async () => "",
  });
  assert.equal(evaluateChromePolicy(values).status, "no_policy");
});

test("a specific extension block blocks Morrow Bridge", () => {
  const evaluation = evaluateChromePolicy({
    [CHROME_POLICY_NAMES.blocklist]: ["some-other-extension", CHROME_BRIDGE_EXTENSION_ID],
  });
  assert.equal(evaluation.status, "blocked");
  assert.equal(evaluation.unpackedBlocked, true);
});

test("the policy status is never unknown", () => {
  const evaluations = [
    windowsEvaluation("windows-blocked.txt"),
    windowsEvaluation("windows-allowed.txt"),
    windowsEvaluation("windows-none.txt"),
    windowsEvaluation("windows-developer-mode-blocked.txt"),
    macEvaluation("mac-blocked.plist"),
    macEvaluation("mac-allowed.plist"),
    macEvaluation("mac-none.plist"),
    macEvaluation("mac-developer-mode-blocked.plist"),
    evaluateChromePolicy({}),
  ];
  for (const evaluation of evaluations) {
    assert.ok(["blocked", "allowed", "no_policy"].includes(evaluation.status));
    assert.notEqual(evaluation.status, "unknown");
  }
});

test("the platform read names the browser family and its extensions page", async () => {
  const linux = await readChromePolicy({
    platform: "linux",
    family: "brave",
    readdir: async () => ["linux-blocked.json"],
    readFile: async () => fixture("linux-blocked.json"),
  });
  assert.equal(linux.browser.id, "brave");
  assert.equal(linux.browser.extensionsUrl, "brave://extensions");
  assert.equal(linux.status, "blocked");

  const windows = await readChromePolicy({
    platform: "win32",
    family: "edge",
    execFile: async () => fixture("windows-blocked.txt").replaceAll("Google\\Chrome", "Microsoft\\Edge"),
  });
  assert.equal(windows.browser.extensionsUrl, "edge://extensions");
  assert.equal(windows.status, "blocked");

  const darwin = await readChromePolicy({
    platform: "darwin",
    readFile: async () => fixture("mac-none.plist"),
  });
  assert.equal(darwin.browser.id, "chrome");
  assert.equal(darwin.status, "no_policy");

  const unsupported = await readChromePolicy({ platform: "freebsd" });
  assert.equal(unsupported.status, "no_policy");
});

test("the module exposes the published policy names and the Bridge identity", () => {
  assert.equal(CHROME_POLICY_NAMES.blocklist, "ExtensionInstallBlocklist");
  assert.equal(CHROME_POLICY_NAMES.allowlist, "ExtensionInstallAllowlist");
  assert.equal(CHROME_POLICY_NAMES.developerToolsAvailability, "DeveloperToolsAvailability");
  assert.equal(CHROME_POLICY_NAMES.developerMode, "ExtensionDeveloperModeSettings");
  assert.equal(CHROME_BRIDGE_EXTENSION_ID, "abeloclekioohahgedmjcdbpllfjfhko");
  assert.equal(CHROME_STORE_URL, `https://chromewebstore.google.com/detail/${CHROME_BRIDGE_EXTENSION_ID}`);
  assert.equal(BROWSER_FAMILIES.chrome.extensionsUrl, "chrome://extensions");
  assert.equal(BROWSER_FAMILIES.edge.macDomain, "com.microsoft.Edge");
  assert.equal(BROWSER_FAMILIES.brave.linuxDirectory, "/etc/brave/policies/managed");
  assert.equal(readdirSync(FIXTURES).length >= 12, true, "every OS has blocked, allowed, and no-policy fixtures");
});

test("Windows HKLM machine scalar policy overrides HKCU user scalar policy", async () => {
  const values = await readWindowsPolicy({
    family: "chrome",
    execFile: async (_exe, argumentsValue) => {
      if (argumentsValue[1].startsWith("HKLM")) {
        return [
          "HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Google\\Chrome",
          "    DeveloperToolsAvailability    REG_DWORD    0x2",
          "",
        ].join("\r\n");
      }
      return [
        "HKEY_CURRENT_USER\\SOFTWARE\\Policies\\Google\\Chrome",
        "    DeveloperToolsAvailability    REG_DWORD    0x1",
        "",
      ].join("\r\n");
    },
  });
  const evaluation = evaluateChromePolicy(values);
  assert.equal(evaluation.developerModeBlocked, true);
  assert.equal(evaluation.status, "blocked");

  // Machine hive wins even if user entries appear before machine entries.
  const reversed = policyValuesFromRegistry([
    {
      key: "HKEY_CURRENT_USER\\SOFTWARE\\Policies\\Google\\Chrome",
      name: "ExtensionDeveloperModeSettings",
      type: "REG_DWORD",
      data: "0x0",
    },
    {
      key: "HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Google\\Chrome",
      name: "ExtensionDeveloperModeSettings",
      type: "REG_DWORD",
      data: "0x1",
    },
  ]);
  const reversedEval = evaluateChromePolicy(reversed);
  assert.equal(reversedEval.developerModeBlocked, true);
  assert.equal(reversedEval.status, "blocked");
});

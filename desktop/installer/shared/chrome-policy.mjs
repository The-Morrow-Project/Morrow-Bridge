/**
 * A read-only view of the browser policies that decide whether a person can
 * load Morrow Bridge as an unpacked extension. Setup reads these before it
 * shows the "Load unpacked" step, so a school-managed profile gets one plain
 * answer instead of instructions that cannot work.
 *
 * Every value here is read and never written. Nothing in this module can
 * change a policy, and every Windows read is a `reg query`, which needs no
 * administrator rights.
 *
 * The module imports no Node builtins. Callers pass the small file and process
 * functions they need, so the same code runs in the installer, in `node
 * --test`, and in the renderer with no browser shim.
 */

export const CHROME_BRIDGE_EXTENSION_ID = "abeloclekioohahgedmjcdbpllfjfhko";
export const CHROME_STORE_URL = `https://chromewebstore.google.com/detail/${CHROME_BRIDGE_EXTENSION_ID}`;

/**
 * Policy names as Google publishes them. `ExtensionDeveloperModeSettings` is
 * the current developer-mode policy (Chrome 128 and later); `DeveloperToolsAvailability`
 * still gates developer mode when that policy is unset. Confirmed against the
 * Chrome Enterprise policy list and the Chromium policy definitions on
 * 2026-12-06.
 */
export const CHROME_POLICY_NAMES = Object.freeze({
  blocklist: "ExtensionInstallBlocklist",
  allowlist: "ExtensionInstallAllowlist",
  developerToolsAvailability: "DeveloperToolsAvailability",
  developerMode: "ExtensionDeveloperModeSettings",
});

const POLICY_BY_LOWER_NAME = new Map(
  Object.values(CHROME_POLICY_NAMES).map((name) => [name.toLowerCase(), name])
);

/**
 * Browser families setup can name. Each carries its own managed-policy
 * locations and its own extensions page, so an Edge or Brave person is not
 * handed a `chrome://` address their browser refuses.
 */
export const BROWSER_FAMILIES = Object.freeze({
  chrome: Object.freeze({
    id: "chrome",
    name: "Google Chrome",
    extensionsUrl: "chrome://extensions",
    registryKey: "SOFTWARE\\Policies\\Google\\Chrome",
    macDomain: "com.google.Chrome",
    linuxDirectory: "/etc/opt/chrome/policies/managed",
  }),
  edge: Object.freeze({
    id: "edge",
    name: "Microsoft Edge",
    extensionsUrl: "edge://extensions",
    registryKey: "SOFTWARE\\Policies\\Microsoft\\Edge",
    macDomain: "com.microsoft.Edge",
    linuxDirectory: "/etc/opt/edge/policies/managed",
  }),
  brave: Object.freeze({
    id: "brave",
    name: "Brave",
    extensionsUrl: "brave://extensions",
    registryKey: "SOFTWARE\\Policies\\BraveSoftware\\Brave",
    macDomain: "com.brave.Browser",
    linuxDirectory: "/etc/brave/policies/managed",
  }),
  chromium: Object.freeze({
    id: "chromium",
    name: "Chromium",
    extensionsUrl: "chrome://extensions",
    registryKey: "SOFTWARE\\Policies\\Chromium",
    macDomain: "org.chromium.Chromium",
    linuxDirectory: "/etc/chromium/policies/managed",
  }),
});

/**
 * The family an app name, executable, or family id names. Longer and more
 * specific names are checked first: "chromium" contains "chrome", so the
 * chrome check cannot run before it.
 */
export function detectBrowserFamily(value) {
  const text = String(value ?? "").toLowerCase();
  if (text.includes("edge") || text.includes("msedge")) return BROWSER_FAMILIES.edge;
  if (text.includes("brave")) return BROWSER_FAMILIES.brave;
  if (text.includes("chromium")) return BROWSER_FAMILIES.chromium;
  return BROWSER_FAMILIES.chrome;
}

/** The extensions page for a browser family, always a known browser page. */
export function browserExtensionsUrl(value) {
  return detectBrowserFamily(value).extensionsUrl;
}

// Read-only registry queries for the current policy values. `reg query` reads
// both hives without elevation: HKLM\\SOFTWARE\\Policies is world readable and
// HKCU belongs to the current user.
export function windowsPolicyQueries(family = BROWSER_FAMILIES.chrome) {
  const browser = detectBrowserFamily(family?.id ?? family);
  return ["HKLM", "HKCU"].map((hive) => ({
    hive,
    executable: "reg.exe",
    arguments: ["query", `${hive}\\${browser.registryKey}`, "/s"],
  }));
}

const MUTATING_REG_VERBS = new Set([
  "add", "copy", "delete", "export", "import", "load", "restore", "save", "unload",
]);

/**
 * Whether a `reg` argument list only reads. A query that is not a query is
 * refused here, so a later change cannot turn the policy check into a write.
 */
export function isReadOnlyWindowsQuery(argumentsValue) {
  if (!Array.isArray(argumentsValue) || argumentsValue.length === 0) return false;
  const verb = String(argumentsValue[0]).toLowerCase();
  return verb === "query" && !argumentsValue.some((entry) => MUTATING_REG_VERBS.has(String(entry).toLowerCase()));
}

const REGISTRY_KEY_LINE = /^HKEY_[A-Z_]+\\/i;
const REGISTRY_VALUE_LINE = /^\s{4}(.+?)\s{4}(REG_[A-Z_]+)\s{0,8}(.*)$/;

/**
 * Parses `reg query <key> /s` output into `{ key, name, type, data }` entries.
 * A list policy lives in numbered subkeys with a default value, so the key
 * path is kept on each entry for the collector below.
 */
export function parseWindowsRegistryQuery(text) {
  const entries = [];
  if (typeof text !== "string" || text.length === 0) return entries;
  let key = "";
  for (const line of text.split(/\r?\n/)) {
    if (REGISTRY_KEY_LINE.test(line.trim())) {
      key = line.trim();
      continue;
    }
    const match = REGISTRY_VALUE_LINE.exec(line);
    if (!match || key === "") continue;
    entries.push({ key, name: match[1].trim(), type: match[2].trim(), data: match[3].trim() });
  }
  return entries;
}

function policyPublicName(name) {
  return POLICY_BY_LOWER_NAME.get(String(name).toLowerCase()) ?? null;
}

function collectList(entries, policyName, registryKey) {
  const root = `\\${registryKey.toLowerCase()}`;
  const listKey = `${root}\\${policyName.toLowerCase()}`;
  const values = [];
  for (const entry of entries) {
    const key = entry.key.toLowerCase();
    const name = entry.name.toLowerCase();
    const onListKey = key === listKey || key.endsWith(listKey);
    const onListItemKey = key.includes(`${listKey}\\`);
    if (!onListKey && !onListItemKey) continue;
    if (name !== "(default)" && !/^\d+$/.test(name)) continue;
    if (typeof entry.data !== "string" || entry.data.length === 0) continue;
    values.push(entry.data);
  }
  return values;
}

function collectScalar(entries, policyName, registryKey) {
  const root = `\\${registryKey.toLowerCase()}`;
  const wanted = policyName.toLowerCase();
  let machineValue;
  let userValue;
  for (const entry of entries) {
    const key = entry.key.toLowerCase();
    if (key !== root && !key.endsWith(root)) continue;
    if (entry.name.toLowerCase() !== wanted) continue;
    if (key.startsWith("hkey_local_machine\\")) {
      if (machineValue === undefined) machineValue = entry.data;
    } else if (userValue === undefined) {
      userValue = entry.data;
    }
  }
  return machineValue !== undefined ? machineValue : userValue;
}

/** Registry entries to policy values in the same shape as the JSON files. */
export function policyValuesFromRegistry(entries, registryKey = BROWSER_FAMILIES.chrome.registryKey) {
  const values = {};
  const blocklist = collectList(entries, CHROME_POLICY_NAMES.blocklist, registryKey);
  if (blocklist.length > 0) values[CHROME_POLICY_NAMES.blocklist] = blocklist;
  const allowlist = collectList(entries, CHROME_POLICY_NAMES.allowlist, registryKey);
  if (allowlist.length > 0) values[CHROME_POLICY_NAMES.allowlist] = allowlist;
  for (const name of [CHROME_POLICY_NAMES.developerToolsAvailability, CHROME_POLICY_NAMES.developerMode]) {
    const scalar = collectScalar(entries, name, registryKey);
    if (scalar !== undefined) values[name] = scalar;
  }
  return values;
}

/**
 * Reads the two Windows hives read-only. A missing policy key is a normal
 * result: `reg query` exits nonzero and the caller keeps the other hive.
 */
export async function readWindowsPolicy({ family = BROWSER_FAMILIES.chrome, execFile } = {}) {
  if (typeof execFile !== "function") return {};
  const browser = detectBrowserFamily(family?.id ?? family);
  const collected = [];
  for (const query of windowsPolicyQueries(browser)) {
    if (!isReadOnlyWindowsQuery(query.arguments)) continue;
    let output;
    try {
      const result = await execFile(query.executable, query.arguments, { windowsHide: true });
      output = typeof result === "string" ? result : result?.stdout;
    } catch (error) {
      output = typeof error?.stdout === "string" ? error.stdout : "";
    }
    collected.push(...parseWindowsRegistryQuery(output));
  }
  return policyValuesFromRegistry(collected, browser.registryKey);
}

const PLIST_SCALAR = /<key>([^<]*)<\/key>\s*(<integer>\s*(-?\d+)\s*<\/integer>|<string>([^<]*)<\/string>|<true\s*\/>|<false\s*\/>|<array>([\s\S]*?)<\/array>)/g;
const PLIST_STRING = /<string>([^<]*)<\/string>/g;

/**
 * Parses the XML form of a managed-preferences plist. A binary plist starts
 * with `bplist` and needs `plutil`; the caller converts it first. Anything
 * unreadable returns null, which setup treats as "no policy observed", never
 * as a block and never as the word "unknown".
 */
export function parseMacManagedPreferences(raw) {
  if (typeof raw !== "string") return null;
  const text = raw.replace(/<!--[\s\S]*?-->/g, "").trim();
  if (text.length === 0 || text.startsWith("bplist")) return null;
  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  if (!text.includes("<plist") && !text.includes("<dict")) return null;
  const values = {};
  for (const match of text.matchAll(PLIST_SCALAR)) {
    const name = policyPublicName(match[1].trim());
    if (name === null) continue;
    if (match[2].startsWith("<array")) {
      values[name] = [...match[5].matchAll(PLIST_STRING)].map((entry) => entry[1]);
    } else if (match[2].startsWith("<integer")) {
      values[name] = Number.parseInt(match[3], 10);
    } else if (match[2].startsWith("<string")) {
      values[name] = match[4];
    } else {
      values[name] = match[2].startsWith("<true");
    }
  }
  return values;
}

export async function readMacPolicy({ family = BROWSER_FAMILIES.chrome, readFile, convertPlist } = {}) {
  const browser = detectBrowserFamily(family?.id ?? family);
  const path = `/Library/Managed Preferences/${browser.macDomain}.plist`;
  if (typeof readFile !== "function") return {};
  if (typeof convertPlist === "function") {
    try {
      const converted = await convertPlist(path);
      const values = parseMacManagedPreferences(converted);
      if (values) return values;
    } catch {
      // Fall through to a direct read below.
    }
  }
  let raw;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return {};
  }
  return parseMacManagedPreferences(raw) ?? {};
}

function mergePolicyValues(target, source) {
  for (const [name, value] of Object.entries(source ?? {})) {
    if (name === CHROME_POLICY_NAMES.blocklist || name === CHROME_POLICY_NAMES.allowlist) {
      const merged = Array.isArray(target[name]) ? target[name] : [];
      for (const entry of Array.isArray(value) ? value : [value]) {
        if (typeof entry === "string" && !merged.includes(entry)) merged.push(entry);
      }
      target[name] = merged;
    } else {
      target[name] = value;
    }
  }
  return target;
}

/** Merges every readable managed policy JSON file for the family. */
export function parseLinuxManagedPolicies(contents = []) {
  const values = {};
  for (const content of Array.isArray(contents) ? contents : []) {
    if (typeof content !== "string") continue;
    try {
      const parsed = JSON.parse(content);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) mergePolicyValues(values, parsed);
    } catch {
      // A malformed managed file is skipped, not reported as a block.
    }
  }
  return values;
}

export async function readLinuxPolicy({ family = BROWSER_FAMILIES.chrome, readdir, readFile } = {}) {
  const browser = detectBrowserFamily(family?.id ?? family);
  if (typeof readdir !== "function" || typeof readFile !== "function") return {};
  let names;
  try {
    names = await readdir(browser.linuxDirectory);
  } catch {
    return {};
  }
  const contents = [];
  for (const name of names) {
    if (!String(name).endsWith(".json")) continue;
    try {
      contents.push(await readFile(`${browser.linuxDirectory}/${name}`, "utf8"));
    } catch {
      // An unreadable file contributes nothing.
    }
  }
  return parseLinuxManagedPolicies(contents);
}

function policyInteger(values, name) {
  const raw = values?.[name];
  if (raw === undefined || raw === null || Array.isArray(raw) || typeof raw === "boolean") return null;
  const text = String(raw).trim();
  if (/^0x[0-9a-f]+$/i.test(text)) return Number.parseInt(text, 16);
  const parsed = Number.parseInt(text, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function policyList(values, name) {
  const raw = values?.[name];
  if (raw === undefined || raw === null) return [];
  return (Array.isArray(raw) ? raw : [raw]).filter((entry) => typeof entry === "string");
}

/**
 * Turns policy values into the one decision setup needs. `status` is always
 * "blocked", "allowed", or "no_policy": setup never shows, and no test
 * accepts, the word "unknown" for this question.
 *
 * A blocklist of `*` blocks every unpacked extension, and an allowlist cannot
 * rescue one because it only admits signed (packed) extensions. Blocking the
 * Morrow Bridge id blocks it the same way. Developer mode is blocked by
 * `ExtensionDeveloperModeSettings` 1, or by `DeveloperToolsAvailability` 2
 * when the developer-mode policy is unset; an explicit Allow (0) wins over
 * `DeveloperToolsAvailability`.
 */
export function evaluateChromePolicy(values = {}) {
  const blocklist = policyList(values, CHROME_POLICY_NAMES.blocklist);
  const allowlist = policyList(values, CHROME_POLICY_NAMES.allowlist);
  const developerToolsAvailability = policyInteger(values, CHROME_POLICY_NAMES.developerToolsAvailability);
  const developerMode = policyInteger(values, CHROME_POLICY_NAMES.developerMode);
  const unpackedBlocked = blocklist.includes("*") || blocklist.includes(CHROME_BRIDGE_EXTENSION_ID);
  const developerModeBlocked = developerMode === null
    ? developerToolsAvailability === 2
    : developerMode === 1;
  const observed = blocklist.length > 0 || allowlist.length > 0
    || developerToolsAvailability !== null || developerMode !== null;
  const blocked = unpackedBlocked || developerModeBlocked;
  return {
    status: blocked ? "blocked" : observed ? "allowed" : "no_policy",
    blocked,
    unpackedBlocked,
    developerModeBlocked,
    allowlisted: allowlist.includes(CHROME_BRIDGE_EXTENSION_ID),
    developerToolsAvailability,
    developerMode,
    blocklist,
    allowlist,
    extensionId: CHROME_BRIDGE_EXTENSION_ID,
    extensionStoreUrl: CHROME_STORE_URL,
  };
}

/**
 * The per-platform read, with the platform's own reader. Pass `platform` and
 * only the functions that platform needs. An unreadable policy leaves an empty
 * value set, which is "no_policy" and keeps the normal Chrome steps.
 */
export async function readChromePolicy({ platform, family = BROWSER_FAMILIES.chrome, execFile, readFile, readdir, convertPlist } = {}) {
  const browser = detectBrowserFamily(family?.id ?? family);
  let values = {};
  if (platform === "win32") values = await readWindowsPolicy({ family: browser, execFile });
  else if (platform === "darwin") values = await readMacPolicy({ family: browser, readFile, convertPlist });
  else if (platform === "linux") values = await readLinuxPolicy({ family: browser, readdir, readFile });
  const evaluation = evaluateChromePolicy(values);
  return { browser: { id: browser.id, name: browser.name, extensionsUrl: browser.extensionsUrl }, ...evaluation };
}

// The read-only Windows query for the browser that opens https links.
export const WINDOWS_DEFAULT_BROWSER_QUERY = Object.freeze({
  executable: "reg.exe",
  arguments: Object.freeze([
    "query",
    "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice",
    "/v",
    "ProgId",
  ]),
});

/**
 * The bundle id that opens https links, from the XML form of the macOS
 * LaunchServices handler list. Each handler is one dict directly inside the
 * LSHandlers array; a handler's nested dicts (preferred versions) are skipped
 * by depth, so a nested value can never be mistaken for the handler.
 */
export function macDefaultBrowserBundle(xml) {
  if (typeof xml !== "string") return null;
  const tags = /<(\/?)dict\s*>/g;
  let depth = 0;
  let start = -1;
  for (const match of xml.matchAll(tags)) {
    if (match[1] === "") {
      depth += 1;
      if (depth === 2) start = match.index + match[0].length;
    } else {
      if (depth === 2 && start >= 0) {
        let handler = xml.slice(start, match.index);
        for (let previous = ""; previous !== handler;) {
          previous = handler;
          handler = handler.replace(/<dict\s*>(?:(?!<dict\s*>)[\s\S])*?<\/dict\s*>/g, "");
        }
        if (/<key>LSHandlerURLScheme<\/key>\s*<string>https<\/string>/i.test(handler)) {
          const role = handler.match(/<key>LSHandlerRoleAll<\/key>\s*<string>([^<]*)<\/string>/);
          if (role) return role[1].trim();
        }
        start = -1;
      }
      depth -= 1;
    }
  }
  return null;
}

/**
 * The browser family the person's system opens web links with, read only.
 * Windows reads the https UserChoice ProgId (`ChromeHTML`, `MSEdgeHTM`,
 * `BraveHTML`, `ChromiumHTM`), macOS the LaunchServices https handler, and
 * Linux `xdg-settings get default-web-browser`. A default that is not a
 * Chromium family, or one that cannot be read, is Chrome: Morrow Bridge is
 * added to Chrome unless the person uses another Chromium browser.
 */
export async function detectDefaultBrowserFamily({ platform, execFile, homeDirectory } = {}) {
  if (typeof execFile !== "function") return BROWSER_FAMILIES.chrome;
  const stdout = (result) => (typeof result === "string" ? result : result?.stdout ?? "");
  let hint = "";
  try {
    if (platform === "win32") {
      const query = WINDOWS_DEFAULT_BROWSER_QUERY;
      if (!isReadOnlyWindowsQuery(query.arguments)) return BROWSER_FAMILIES.chrome;
      const entries = parseWindowsRegistryQuery(stdout(await execFile(query.executable, [...query.arguments], { windowsHide: true })));
      hint = entries.find((entry) => entry.name.toLowerCase() === "progid")?.data ?? "";
    } else if (platform === "darwin") {
      if (typeof homeDirectory !== "string" || homeDirectory.length === 0) return BROWSER_FAMILIES.chrome;
      const plist = `${homeDirectory}/Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist`;
      hint = macDefaultBrowserBundle(stdout(await execFile("plutil", ["-convert", "xml1", "-o", "-", plist]))) ?? "";
    } else if (platform === "linux") {
      hint = stdout(await execFile("xdg-settings", ["get", "default-web-browser"])).trim();
    }
  } catch {
    return BROWSER_FAMILIES.chrome;
  }
  const text = String(hint).toLowerCase();
  const chromium = text.includes("edge") || text.includes("brave") || text.includes("chrom");
  return chromium ? detectBrowserFamily(text) : BROWSER_FAMILIES.chrome;
}

/**
 * The policy decision for the browser the person uses: the default browser
 * family when it is a Chromium browser, else Chrome. The installer reads this
 * before the unpacked Bridge step.
 */
export async function readActiveBrowserPolicy({ platform, homeDirectory, execFile, readFile, readdir, convertPlist } = {}) {
  const family = await detectDefaultBrowserFamily({ platform, execFile, homeDirectory });
  return readChromePolicy({ platform, family, execFile, readFile, readdir, convertPlist });
}

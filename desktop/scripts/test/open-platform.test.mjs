import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInThisContext } from "node:vm";

/**
 * WI-1.1: the "Open Canvas" / "Open Moodle" handler and its `morrow_open_platform` router entry.
 * The buttons that send this message are WI-1.1b. This exercises the real service-worker.js source
 * for the router chain and the handler, with the page-message and Chrome APIs stubbed, the way
 * scripts/test/canvas-course-file-worker.test.mjs isolates one handler from the rest of the worker.
 */

const WORKER_SOURCE = readFileSync(new URL("../../connector/extension/src/service-worker.js", import.meta.url), "utf8");

function findEnd(startMarker, endMarker) {
  const start = WORKER_SOURCE.indexOf(startMarker);
  assert.ok(start >= 0, `moved in service-worker.js: ${startMarker}`);
  const endIndex = WORKER_SOURCE.indexOf(endMarker, start + startMarker.length);
  assert.ok(endIndex > start, `moved in service-worker.js: ${endMarker}`);
  return { start, endIndex };
}

/** The region from startMarker through the end of endMarker itself, braces balanced. */
function sliceIncluding(startMarker, endMarker) {
  const { start, endIndex } = findEnd(startMarker, endMarker);
  return WORKER_SOURCE.slice(start, endIndex + endMarker.length);
}

/** The region from startMarker up to (not including) endMarker. */
function sliceBefore(startMarker, endMarker) {
  const { start, endIndex } = findEnd(startMarker, endMarker);
  return WORKER_SOURCE.slice(start, endIndex);
}

const STORED_ANCHORS_SOURCE = sliceIncluding("function storedAnchors(value) {", "\n}\n");
const MESSAGE_CODE_SOURCE = sliceIncluding("function messageCode(error) {", "\n}\n");
const HANDLER_SOURCE = sliceBefore("function awaitTabLoad(tabId, timeoutMs) {", "\nasync function disconnectConnector()");
const ROUTER_SOURCE = sliceBefore("chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {", "\nchrome.permissions.onAdded.addListener");
const POPUP_SENDER_SOURCE = sliceIncluding("function popupSender(sender) {", 'const POPUP_EDIT_POLICY_MESSAGES = new Set(["morrow_edit_policy_status", "morrow_edit_policy_revoke"]);');
const SETTINGS_SENDER_SOURCE = sliceIncluding("function settingsSender(sender) {", "\n}\n");
const ANCHOR_FOR_BINDING_SOURCE = sliceIncluding("function anchorForBinding(binding, anchors) {", "\n}\n");
const SAVE_EDIT_POLICY_SOURCE = sliceIncluding(
  "async function saveEditPolicy(sourceBindingId, enabledCategories, authorityGeneration = state.courseDataAuthorityGeneration) {",
  "\n}\n",
);

test("the load-wait budget stays twenty seconds (WI-1.1 acceptance)", () => {
  assert.match(WORKER_SOURCE, /const OPEN_PLATFORM_LOAD_TIMEOUT_MS = 20_000;/);
});

/**
 * Loads storedAnchors, awaitTabLoad, openPlatform, bindingForCommand, saveEditPolicy and the real
 * onMessage router out of service-worker.js into an isolated context, with storage, publishBindings,
 * bindingFor and siteAnchorMatches stubbed and Chrome's tabs and storage.local API faked. Nothing
 * here reaches a network or a real tab.
 *
 * `bindingForResults`, when given, is the queue of binding-check outcomes that the stubbed
 * `bindingFor` returns, in call order: consumed one at a time, the last entry repeats for any call
 * beyond the queue's length (so a test can assert exactly how many times it was called).
 *
 * `matchResults`, when given, is the same kind of queue for `siteAnchorMatches` (consumed one call
 * at a time, the last entry repeating), so a saveEditPolicy test can drive a stale check that turns
 * fresh after the WI-1.2 openPlatform retry. An empty `matchResults` (the default) falls back to the
 * fixed `matchResult`, unchanged from before.
 */
function harness({ anchors = [], bindings = [], matchResult = true, matchResults = [], loadOutcome = "complete", consentAccepted = true, openPlatformWhenNeeded, bindingForResults = [], silentProbe = true, silentPrincipalId = "p1", silentTabUrl = null, executeOperationResults = [], commandContextResults = [], permissionGranted = true } = {}) {
  const calls = { tabsCreated: [], tabsUpdated: [], tabsRemoved: [], publishBindings: 0, siteAnchorMatches: [], requireConsent: 0, bindingFor: [], storageSet: [], createEditPermission: [], probes: [], executeOperation: [], commandContext: [] };
  const script = [
    "globalThis.__morrowOpenPlatformHarness = (() => {",
    `const calls = ${JSON.stringify(calls)};`,
    `let fixture = { anchors: ${JSON.stringify(anchors)}, bindings: ${JSON.stringify(bindings)}, openPlatformWhenNeeded: ${JSON.stringify(openPlatformWhenNeeded === undefined ? null : openPlatformWhenNeeded)} };`,
    `let matchResult = ${JSON.stringify(matchResult)};`,
    `let matchQueue = ${JSON.stringify(matchResults)};`,
    `let loadOutcome = ${JSON.stringify(loadOutcome)};`,
    `let consentAccepted = ${JSON.stringify(consentAccepted)};`,
    `let bindingForQueue = ${JSON.stringify(bindingForResults)};`,
    `let silentProbe = ${JSON.stringify(silentProbe)};`,
    `let silentPrincipalId = ${JSON.stringify(silentPrincipalId)};`,
    `let silentTabUrl = ${JSON.stringify(silentTabUrl)};`,
    `let executeQueue = ${JSON.stringify(executeOperationResults)};`,
    `let contextQueue = ${JSON.stringify(commandContextResults)};`,
    `let permissionGranted = ${JSON.stringify(permissionGranted)};`,
    // Test-only stand-ins for the rest of the worker. Each is called exactly as openPlatform,
    // bindingForCommand, saveEditPolicy and the router call the real one; only the body differs.
    // A missing key (fixture.openPlatformWhenNeeded === null, the "not set in this fixture" marker)
    // is left out of the returned object, the same shape chrome.storage.local.get gives for an
    // unset key, so bindingForCommand's default-on check exercises the real "missing key" path.
    "async function storage() { return { siteAnchors: fixture.anchors, bindings: fixture.bindings, ...(fixture.openPlatformWhenNeeded === null ? {} : { openPlatformWhenNeeded: fixture.openPlatformWhenNeeded }) }; }",
    "async function publishBindings() { calls.publishBindings += 1; }",
    "async function siteAnchorMatches(anchor, options) { calls.siteAnchorMatches.push({ siteAnchorId: anchor?.siteAnchorId, options }); if (matchQueue.length) return matchQueue.length > 1 ? matchQueue.shift() : matchQueue[0]; return matchResult; }",
    "async function requireCourseDataConsent() { if (!consentAccepted) throw new Error('course_data_consent_required'); }",
    "async function bindingFor(sourceBindingId, options) { calls.bindingFor.push({ sourceBindingId, options }); return bindingForQueue.length > 1 ? bindingForQueue.shift() : bindingForQueue[0]; }",
    // The silent re-sign-in path (open-platform.test.mjs' reach-further tests) reads these.
    "async function probeSiteAnchor(anchor, tab) { calls.probes.push({ tabId: anchor?.tabId, url: tab?.url }); return silentProbe; }",
    "async function canvasTabProfile(tabId, origin) { calls.probes.push({ tabId, origin }); if (!silentProbe) return null; return { origin, id: silentPrincipalId }; }",
    "async function executeOperation(binding, operation) { calls.executeOperation.push({ sourceBindingId: binding?.sourceBindingId, tabId: binding?.tabId, provider: operation?.provider }); return executeQueue.length > 1 ? executeQueue.shift() : executeQueue[0]; }",
    // R3: a write re-runs the real commandContext before the retry, so the test drives its outcome.
    "async function commandContext(command) { calls.commandContext.push({ kind: command?.kind }); if (contextQueue.length) return contextQueue.length > 1 ? contextQueue.shift() : contextQueue[0]; const binding = bindingForQueue.length > 1 ? bindingForQueue.shift() : bindingForQueue[0]; return { binding }; }",
    "async function bridgeCommandCancelled() { return false; }",
    "function forgetSiteAnchorVerification() {}",
    "function permissionPattern(value) { const url = new URL(value); return `${url.protocol}//${url.hostname}/*`; }",
    // saveEditPolicy's other dependencies: none of them is WI-1.2's concern, so each is the
    // smallest stand-in that lets the real saveEditPolicy body run end to end.
    "const state = { courseDataAuthorityGeneration: 0, operations: new Map() };",
    "async function requireCourseDataAuthority() {}",
    "async function catalog() { return { catalogDigest: 'digest-1' }; }",
    "function catalogOperations() { return Object.freeze([...state.operations.values()]); }",
    "function queueStorageMutation(work) { return work(); }",
    "function storedPolicies(value) { return value || {}; }",
    "function storedPolicyRevisions(value) { return value || {}; }",
    "async function createEditPermission(args) { calls.createEditPermission.push(args); return { schema: 'morrow.edit-permission.v1', sourceBindingId: args.binding.sourceBindingId, revision: args.revision, enabledCategories: args.enabledCategories, expiresAt: args.expiresAt }; }",
    "async function setCourseDataBoundFields(area, values) { calls.storageSet.push(values); }",
    "const OPEN_PLATFORM_LOAD_TIMEOUT_MS = 40;", // WORKER_SOURCE pins the real 20_000ms budget; this test uses a short one.
    STORED_ANCHORS_SOURCE,
    MESSAGE_CODE_SOURCE,
    POPUP_SENDER_SOURCE,
    SETTINGS_SENDER_SOURCE,
    "const SETUP_GUIDE_PATH = 'onboarding/onboarding.html';",
    ANCHOR_FOR_BINDING_SOURCE,
    HANDLER_SOURCE,
    SAVE_EDIT_POLICY_SOURCE,
    "let nextTabId = 1;",
    "let onUpdatedListeners = [];",
    "let routerListener = null;",
    "const tabMap = new Map();",
    "globalThis.chrome = {",
    "  tabs: {",
    "    create: async ({ url, active }) => {",
    "      const tab = { id: nextTabId++, url: silentTabUrl === null ? url : silentTabUrl, active };",
    "      tabMap.set(tab.id, tab);",
    "      calls.tabsCreated.push({ url, active });",
    "      if (loadOutcome === 'complete') {",
    "        queueMicrotask(() => { for (const listener of [...onUpdatedListeners]) listener(tab.id, { status: 'complete' }); });",
    "      }",
    "      return tab;",
    "    },",
    "    get: async (tabId) => { const tab = tabMap.get(tabId); if (!tab) throw new Error('missing'); return tab; },",
    "    update: async (tabId, changes) => { calls.tabsUpdated.push({ tabId, changes }); return { id: tabId, ...changes }; },",
    "    remove: async (tabId) => { calls.tabsRemoved.push(tabId); tabMap.delete(tabId); },",
    "    onUpdated: {",
    "      addListener: (listener) => onUpdatedListeners.push(listener),",
    "      removeListener: (listener) => { onUpdatedListeners = onUpdatedListeners.filter((entry) => entry !== listener); },",
    "    },",
    "  },",
    "  permissions: { contains: async () => permissionGranted },",
    "  storage: { local: { set: async (values) => { calls.storageSet.push(values); } } },",
    "  runtime: { id: 'test-extension', getURL: path => 'chrome-extension://test-extension/' + path, onMessage: { addListener: (listener) => { routerListener = listener; } } },",
    "};",
    ROUTER_SOURCE,
    "return {",
    "  calls,",
    "  dispatch: (message, sender = { id: 'test-extension', url: 'chrome-extension://test-extension/popup/popup.html' }) => new Promise((resolve) => { routerListener(message, sender, resolve); }),",
    "  bindingForCommand: (command, operation) => bindingForCommand(command, operation),",
    "  saveEditPolicy: (sourceBindingId, enabledCategories) => saveEditPolicy(sourceBindingId, enabledCategories),",
    "  silentReSignInRetry: (command, result, binding, operation, options) => silentReSignInRetry(command, result, binding, operation, undefined, undefined, undefined, options),",
    "  silentCanvasReSignIn: (anchor, timeoutMs) => silentCanvasReSignIn(anchor, timeoutMs),",
    "  silentReSignInEligible,",
    "};",
    "})();",
  ].join("\n");
  runInThisContext(script, { filename: "service-worker-open-platform-region.js" });
  const value = globalThis.__morrowOpenPlatformHarness;
  delete globalThis.__morrowOpenPlatformHarness;
  // globalThis.chrome stays: openPlatform reads it lazily, on the dispatch a caller still awaits
  // after this call returns. The next harness() call replaces it before its own first dispatch.
  return value;
}

const ANCHOR = { siteAnchorId: "canvas:account:g1", provider: "canvas", origin: "https://school.instructure.com", principalId: "p1" };
const MOODLE_ANCHOR = { siteAnchorId: "moodle:site:m1", provider: "moodle", origin: "https://moodle.school.edu", siteUrl: "https://moodle.school.edu/", principalId: "p2" };
const BINDING = { sourceBindingId: "canvas:account:g1:c42", siteAnchorId: "canvas:account:g1", courseId: "42" };
const MOODLE_BINDING = { sourceBindingId: "moodle:site:m1:c9", siteAnchorId: "moodle:site:m1", courseId: "9" };

test("morrow_open_platform makes one tab, then calls publishBindings after the load", async () => {
  const harness1 = harness({ anchors: [ANCHOR], bindings: [BINDING] });
  const response = await harness1.dispatch({ type: "morrow_open_platform", siteAnchorId: ANCHOR.siteAnchorId, sourceBindingId: BINDING.sourceBindingId });
  assert.deepEqual(response, { ok: true, result: { opened: true, verified: true } });
  assert.equal(harness1.calls.tabsCreated.length, 1, "exactly one tab");
  assert.deepEqual(harness1.calls.tabsCreated[0], { url: "https://school.instructure.com/courses/42", active: false });
  assert.equal(harness1.calls.publishBindings, 1);
  assert.equal(harness1.calls.tabsUpdated.length, 0, "a verified anchor is not made active");
});

test("with no binding, the Canvas address is the site root, not a course", async () => {
  const harness1 = harness({ anchors: [ANCHOR] });
  const response = await harness1.dispatch({ type: "morrow_open_platform", siteAnchorId: ANCHOR.siteAnchorId });
  assert.equal(response.ok, true);
  assert.equal(harness1.calls.tabsCreated[0].url, "https://school.instructure.com/");
});

test("a Moodle anchor with a binding opens course/view.php", async () => {
  const harness1 = harness({ anchors: [MOODLE_ANCHOR], bindings: [MOODLE_BINDING] });
  await harness1.dispatch({ type: "morrow_open_platform", siteAnchorId: MOODLE_ANCHOR.siteAnchorId, sourceBindingId: MOODLE_BINDING.sourceBindingId });
  assert.equal(harness1.calls.tabsCreated[0].url, "https://moodle.school.edu/course/view.php?id=9");
});

test("a Moodle anchor with no binding opens the site URL", async () => {
  const harness1 = harness({ anchors: [MOODLE_ANCHOR] });
  await harness1.dispatch({ type: "morrow_open_platform", siteAnchorId: MOODLE_ANCHOR.siteAnchorId });
  assert.equal(harness1.calls.tabsCreated[0].url, "https://moodle.school.edu/");
});

test("the address never comes from the page message", async () => {
  const harness1 = harness({ anchors: [ANCHOR], bindings: [BINDING] });
  await harness1.dispatch({
    type: "morrow_open_platform",
    siteAnchorId: ANCHOR.siteAnchorId,
    sourceBindingId: BINDING.sourceBindingId,
    url: "https://evil.example/take-over",
    origin: "https://evil.example",
  });
  assert.equal(harness1.calls.tabsCreated[0].url, "https://school.instructure.com/courses/42");
});

// Opening a different site's root in place of the named course would report success while the
// course stays closed.
test("a binding for a different site is refused, and no tab opens", async () => {
  const harness1 = harness({ anchors: [ANCHOR, MOODLE_ANCHOR], bindings: [MOODLE_BINDING] });
  const response = await harness1.dispatch({ type: "morrow_open_platform", siteAnchorId: ANCHOR.siteAnchorId, sourceBindingId: MOODLE_BINDING.sourceBindingId });
  assert.deepEqual(response, { ok: false, code: "platform_open_anchor_missing", error: "platform_open_anchor_missing" });
  assert.equal(harness1.calls.tabsCreated.length, 0);
});

test("a course that is no longer saved is refused, and no tab opens", async () => {
  const harness1 = harness({ anchors: [ANCHOR], bindings: [] });
  const response = await harness1.dispatch({ type: "morrow_open_platform", siteAnchorId: ANCHOR.siteAnchorId, sourceBindingId: BINDING.sourceBindingId });
  assert.deepEqual(response, { ok: false, code: "platform_open_anchor_missing", error: "platform_open_anchor_missing" });
  assert.equal(harness1.calls.tabsCreated.length, 0);
});

test("a missing anchor raises platform_open_anchor_missing and opens no tab", async () => {
  const harness1 = harness({ anchors: [] });
  const response = await harness1.dispatch({ type: "morrow_open_platform", siteAnchorId: "gone" });
  assert.deepEqual(response, { ok: false, code: "platform_open_anchor_missing", error: "platform_open_anchor_missing" });
  assert.equal(harness1.calls.tabsCreated.length, 0);
});

test("an unverified anchor after the load is made active so the person can sign in", async () => {
  const harness1 = harness({ anchors: [ANCHOR], bindings: [BINDING], matchResult: false });
  const response = await harness1.dispatch({ type: "morrow_open_platform", siteAnchorId: ANCHOR.siteAnchorId, sourceBindingId: BINDING.sourceBindingId });
  assert.deepEqual(response.result, { opened: true, verified: false });
  assert.deepEqual(harness1.calls.tabsUpdated, [{ tabId: 1, changes: { active: true } }]);
});

test("a load that never completes still finishes: publishBindings runs after the wait", async () => {
  const harness1 = harness({ anchors: [ANCHOR], bindings: [BINDING], loadOutcome: "never" });
  const response = await harness1.dispatch({ type: "morrow_open_platform", siteAnchorId: ANCHOR.siteAnchorId, sourceBindingId: BINDING.sourceBindingId });
  assert.equal(response.ok, true);
  assert.equal(harness1.calls.publishBindings, 1);
});

test("morrow_open_platform requires course data consent, like the other course-reading messages", async () => {
  const harness1 = harness({ anchors: [ANCHOR], bindings: [BINDING], consentAccepted: false });
  const response = await harness1.dispatch({ type: "morrow_open_platform", siteAnchorId: ANCHOR.siteAnchorId, sourceBindingId: BINDING.sourceBindingId });
  assert.deepEqual(response, { ok: false, code: "course_data_consent_required", error: "course_data_consent_required" });
  assert.equal(harness1.calls.tabsCreated.length, 0, "no tab opens before consent is confirmed");
});

test("morrow_open_platform is not restricted to the settings-page sender", async () => {
  const harness1 = harness({ anchors: [ANCHOR], bindings: [BINDING] });
  const response = await harness1.dispatch({ type: "morrow_open_platform", siteAnchorId: ANCHOR.siteAnchorId, sourceBindingId: BINDING.sourceBindingId }, { id: "test-extension", url: "chrome-extension://test-extension/onboarding/onboarding.html" });
  assert.equal(response.ok, true, "the popup and the setup guide send this message too, not only Plan and Edit settings");
});

/**
 * WI-1.2 (D1a): a command whose binding has no signed-in site tab. bindingForCommand is the piece
 * of commandContext that opens the platform once and reads the binding again before the command
 * fails with canvas_binding_required.
 */
const UNVERIFIED_BINDING = { sourceBindingId: BINDING.sourceBindingId, siteAnchorId: ANCHOR.siteAnchorId, provider: "canvas", runtimeVerified: false };
const VERIFIED_BINDING = { sourceBindingId: BINDING.sourceBindingId, siteAnchorId: ANCHOR.siteAnchorId, provider: "canvas", runtimeVerified: true };
const READ_COMMAND = { sourceBindingId: BINDING.sourceBindingId, kind: "invoke_read" };
const CANVAS_OPERATION = { provider: "canvas" };

test("setting on, one tab and one retry: openPlatform runs once, then the binding is read again", async () => {
  const harness1 = harness({
    anchors: [ANCHOR],
    bindings: [BINDING],
    openPlatformWhenNeeded: true,
    bindingForResults: [UNVERIFIED_BINDING, VERIFIED_BINDING],
  });
  const result = await harness1.bindingForCommand(READ_COMMAND, CANVAS_OPERATION);
  assert.deepEqual(result, VERIFIED_BINDING, "the retried, now-verified binding is returned");
  assert.equal(harness1.calls.tabsCreated.length, 1, "openPlatform opens exactly one tab");
  assert.equal(harness1.calls.bindingFor.length, 2, "the binding is read once before, once after the retry");
  assert.equal(harness1.calls.storageSet.length, 0, "no popup notice is recorded");
});

test("a missing openPlatformWhenNeeded key defaults to on, the same as setting it true", async () => {
  const harness1 = harness({
    anchors: [ANCHOR],
    bindings: [BINDING],
    bindingForResults: [UNVERIFIED_BINDING, VERIFIED_BINDING],
    // openPlatformWhenNeeded omitted: storage() returns no such key, as chrome.storage.local.get
    // does for a key never written.
  });
  const result = await harness1.bindingForCommand(READ_COMMAND, CANVAS_OPERATION);
  assert.deepEqual(result, VERIFIED_BINDING);
  assert.equal(harness1.calls.tabsCreated.length, 1, "a missing key means on (WI-1.2)");
});

test("setting off, no tab: bindingForCommand returns the unverified binding without opening one", async () => {
  const harness1 = harness({
    anchors: [ANCHOR],
    bindings: [BINDING],
    openPlatformWhenNeeded: false,
    bindingForResults: [UNVERIFIED_BINDING],
  });
  const result = await harness1.bindingForCommand(READ_COMMAND, CANVAS_OPERATION);
  assert.deepEqual(result, UNVERIFIED_BINDING);
  assert.equal(harness1.calls.tabsCreated.length, 0, "the setting being off opens no tab");
  assert.equal(harness1.calls.bindingFor.length, 1, "no second read: there is nothing to retry");
  assert.equal(harness1.calls.storageSet.length, 0, "no notice for a tab that never opened");
});

test("no tab when one for the site exists: an already-verified binding is returned as read", async () => {
  const harness1 = harness({
    anchors: [ANCHOR],
    bindings: [BINDING],
    openPlatformWhenNeeded: true,
    bindingForResults: [VERIFIED_BINDING],
  });
  const result = await harness1.bindingForCommand(READ_COMMAND, CANVAS_OPERATION);
  assert.deepEqual(result, VERIFIED_BINDING);
  assert.equal(harness1.calls.tabsCreated.length, 0, "a site tab that already matches is left alone (D1a)");
  assert.equal(harness1.calls.bindingFor.length, 1, "the setting is on, but nothing needed opening");
});

test("a binding with no saved site (no siteAnchorId) is returned as read, never opened", async () => {
  const harness1 = harness({
    anchors: [ANCHOR],
    bindings: [BINDING],
    openPlatformWhenNeeded: true,
    bindingForResults: [{ sourceBindingId: BINDING.sourceBindingId, siteAnchorId: null, provider: "canvas", runtimeVerified: false }],
  });
  const result = await harness1.bindingForCommand(READ_COMMAND, CANVAS_OPERATION);
  assert.equal(result.siteAnchorId, null);
  assert.equal(harness1.calls.tabsCreated.length, 0, "nothing to open for a course with no saved connection");
});

test("a provider mismatch is returned as read, never opened: this retry answers only a closed tab", async () => {
  const harness1 = harness({
    anchors: [ANCHOR],
    bindings: [BINDING],
    openPlatformWhenNeeded: true,
    bindingForResults: [{ ...UNVERIFIED_BINDING, provider: "moodle" }],
  });
  const result = await harness1.bindingForCommand(READ_COMMAND, CANVAS_OPERATION);
  assert.equal(result.provider, "moodle");
  assert.equal(harness1.calls.tabsCreated.length, 0);
});

test("openPlatform's own failure (a gone anchor) is absorbed: the original binding is returned, not thrown", async () => {
  const harness1 = harness({
    anchors: [], // ANCHOR is not stored, so openPlatform throws platform_open_anchor_missing.
    bindings: [BINDING],
    openPlatformWhenNeeded: true,
    bindingForResults: [UNVERIFIED_BINDING],
  });
  const result = await harness1.bindingForCommand(READ_COMMAND, CANVAS_OPERATION);
  assert.deepEqual(result, UNVERIFIED_BINDING, "the caller still gets a binding, and reports canvas_binding_required as before");
  assert.equal(harness1.calls.tabsCreated.length, 0);
  assert.equal(harness1.calls.bindingFor.length, 1, "no retry read: the open itself never happened");
});

/**
 * WI-1.2 (D1a) review fix: saveEditPolicy throws edit_policy_binding_stale on the same stale-anchor
 * check that bindingForCommand covers for canvas_binding_required. This retries once through
 * openPlatform first, the same way, before that failure is raised.
 */
test("saveEditPolicy retries once through openPlatform on a stale binding, then saves when the retry verifies", async () => {
  const harness1 = harness({
    anchors: [ANCHOR],
    bindings: [BINDING],
    openPlatformWhenNeeded: true,
    matchResults: [false, true, true],
  });
  const result = await harness1.saveEditPolicy(BINDING.sourceBindingId, ["grades"]);
  assert.equal(result.editPermission.sourceBindingId, BINDING.sourceBindingId);
  assert.equal(harness1.calls.tabsCreated.length, 1, "openPlatform opens exactly one tab");
  assert.deepEqual(harness1.calls.tabsCreated[0], { url: "https://school.instructure.com/courses/42", active: false });
  assert.equal(harness1.calls.createEditPermission.length, 1, "the retry verified, so the save proceeds");
  assert.equal(harness1.calls.siteAnchorMatches.length, 3, "the check before the retry, openPlatform's own check, and the check after");
});

test("saveEditPolicy still throws edit_policy_binding_stale when the retry does not verify", async () => {
  const harness1 = harness({
    anchors: [ANCHOR],
    bindings: [BINDING],
    openPlatformWhenNeeded: true,
    matchResults: [false, false, false],
  });
  await assert.rejects(
    harness1.saveEditPolicy(BINDING.sourceBindingId, ["grades"]),
    /edit_policy_binding_stale/,
  );
  assert.equal(harness1.calls.tabsCreated.length, 1, "the retry was still tried once");
  assert.equal(harness1.calls.createEditPermission.length, 0, "nothing is saved when the binding stays stale");
});

test("saveEditPolicy opens no tab when openPlatformWhenNeeded is off, and still throws edit_policy_binding_stale", async () => {
  const harness1 = harness({
    anchors: [ANCHOR],
    bindings: [BINDING],
    openPlatformWhenNeeded: false,
    matchResults: [false],
  });
  await assert.rejects(
    harness1.saveEditPolicy(BINDING.sourceBindingId, ["grades"]),
    /edit_policy_binding_stale/,
  );
  assert.equal(harness1.calls.tabsCreated.length, 0, "the setting being off opens no tab");
  assert.equal(harness1.calls.siteAnchorMatches.length, 1, "no retry check: there is nothing to retry");
  assert.equal(harness1.calls.createEditPermission.length, 0);
});

// A write refused because the course's site tab is closed names the control the popup really shows
// for that course: Open Canvas or Open Moodle. There is no Connect Canvas button.
test("a closed course site names Open Canvas or Open Moodle, the popup's own control", () => {
  const script = [
    "globalThis.__morrowLostSite = (() => {",
    sliceIncluding("const MORROW_REFUSAL_TOKEN = ", "\n}\n"),
    sliceIncluding("function lostCourseSiteProblem(binding, operation) {", "\n}\n"),
    "return lostCourseSiteProblem;",
    "})();",
  ].join("\n");
  runInThisContext(script, { filename: "service-worker-lost-site-region.js" });
  const lostCourseSiteProblem = globalThis.__morrowLostSite;
  delete globalThis.__morrowLostSite;
  for (const [provider, platform] of [["canvas", "Canvas"], ["moodle", "Moodle"]]) {
    const refusal = lostCourseSiteProblem({ provider, origin: `https://${provider}.example.edu`, courseName: "Anatomy" }, { provider });
    assert.equal(refusal.code, "canvas_binding_required");
    assert.equal(refusal.message, `Morrow sent nothing: the ${platform} site tab for Anatomy is not open and signed in. Select Open ${platform} in the Morrow Bridge popup, or open https://${provider}.example.edu in Chrome yourself, and sign in if asked.`);
  }
});

/**
 * REACH FURTHER, DEPUTY-REVIEW-WAVE1 §1.5: a Canvas session that ended, while the school's own
 * sign-in cookie is still valid, is recovered by opening the site root in a background tab. The
 * read runs once more after the tab settles back on the site as the same principal. A setting
 * that is off, a write that may already have been sent, and a tab that stays on the sign-in page
 * each keep the original canvas_session_expired without a retry.
 */
const SILENT_READ = {
  sourceBindingId: BINDING.sourceBindingId,
  kind: "invoke_read",
  arguments: {},
  expiresAt: Date.now() + 60_000,
};
const SILENT_WRITE = { ...SILENT_READ, kind: "invoke_write" };
const UNVERIFIED_BINDING_FOR_RETRY = { sourceBindingId: BINDING.sourceBindingId, siteAnchorId: ANCHOR.siteAnchorId, provider: "canvas", runtimeVerified: false };
const EXPIRED_READ = { error: "canvas_session_expired", sent: true };
const EXPIRED_UNSENT_WRITE = { error: "canvas_session_expired", sent: false };
const FRESH_BINDING = { ...VERIFIED_BINDING, tabId: 1 };

test("a read that meets canvas_session_expired re-signs in silently and retries once", async () => {
  const harness1 = harness({
    anchors: [ANCHOR],
    bindings: [BINDING],
    openPlatformWhenNeeded: true,
    bindingForResults: [FRESH_BINDING],
    executeOperationResults: [{ ok: true, data: [] }],
  });
  const retried = await harness1.silentReSignInRetry(SILENT_READ, EXPIRED_READ, UNVERIFIED_BINDING_FOR_RETRY, CANVAS_OPERATION);
  assert.deepEqual(harness1.calls.tabsCreated[0], { url: `${ANCHOR.origin}/`, active: false }, "the site root opens in the background");
  assert.equal(harness1.calls.publishBindings, 1, "the new tab is published so the anchor can move to it");
  assert.equal(harness1.calls.executeOperation.length, 1, "the read runs exactly once more");
  assert.deepEqual(harness1.calls.executeOperation[0], { sourceBindingId: BINDING.sourceBindingId, tabId: 1, provider: "canvas" });
  assert.equal(retried.result.ok, true);
});

test("a write stopped before it was sent may also retry silently", async () => {
  const harness1 = harness({
    anchors: [ANCHOR],
    bindings: [BINDING],
    openPlatformWhenNeeded: true,
    bindingForResults: [FRESH_BINDING],
    executeOperationResults: [{ ok: true, data: {} }],
  });
  const retried = await harness1.silentReSignInRetry(SILENT_WRITE, EXPIRED_UNSENT_WRITE, UNVERIFIED_BINDING_FOR_RETRY, CANVAS_OPERATION);
  assert.equal(retried.result.ok, true, "sent:false proves the change never left Morrow");
  assert.equal(harness1.calls.executeOperation.length, 1);
});

test("the setting off keeps canvas_session_expired without opening a tab", async () => {
  const harness1 = harness({
    anchors: [ANCHOR],
    bindings: [BINDING],
    openPlatformWhenNeeded: false,
    bindingForResults: [FRESH_BINDING],
    executeOperationResults: [{ ok: true }],
  });
  const retried = await harness1.silentReSignInRetry(SILENT_READ, EXPIRED_READ, UNVERIFIED_BINDING_FOR_RETRY, CANVAS_OPERATION);
  assert.equal(retried, null);
  assert.equal(harness1.calls.tabsCreated.length, 0, "Open Canvas when Morrow needs it is off");
  assert.equal(harness1.calls.executeOperation.length, 0);
});

test("a write that may have been sent is never retried silently", async () => {
  const harness1 = harness({
    anchors: [ANCHOR],
    bindings: [BINDING],
    openPlatformWhenNeeded: true,
    bindingForResults: [FRESH_BINDING],
    executeOperationResults: [{ ok: true }],
  });
  const retried = await harness1.silentReSignInRetry(SILENT_WRITE, { error: "canvas_session_expired", sent: true }, UNVERIFIED_BINDING_FOR_RETRY, CANVAS_OPERATION);
  assert.equal(retried, null);
  assert.equal(harness1.calls.tabsCreated.length, 0, "a write that may have landed must not run twice");
  assert.equal(harness1.calls.executeOperation.length, 0);
});

test("a tab that stays on the sign-in page falls back to canvas_session_expired", async () => {
  const harness1 = harness({
    anchors: [ANCHOR],
    bindings: [BINDING],
    openPlatformWhenNeeded: true,
    silentProbe: false,
    silentTabUrl: `${ANCHOR.origin}/login/saml`,
    bindingForResults: [FRESH_BINDING],
    executeOperationResults: [{ ok: true }],
  });
  const retried = await harness1.silentReSignInRetry(SILENT_READ, EXPIRED_READ, UNVERIFIED_BINDING_FOR_RETRY, CANVAS_OPERATION, { timeoutMs: 30 });
  assert.equal(retried, null, "an interactive sign-in is left to the person");
  assert.equal(harness1.calls.tabsCreated.length, 1, "the background tab was opened once");
  assert.equal(harness1.calls.executeOperation.length, 0, "nothing is retried without a signed-in site");
});

/**
 * DEPUTY-REVIEW-WAVE2 §1: R1 single-flight, R2 timeout tab reuse, R3 Edit-scope recheck, the
 * fail-fast on another account, and closing the silent tab when the original tab recovers.
 */
test("R1: three concurrent reads share one silent re-sign-in, then each retries its own read", async () => {
  const harness1 = harness({
    anchors: [ANCHOR],
    bindings: [BINDING],
    openPlatformWhenNeeded: true,
    bindingForResults: [FRESH_BINDING],
    executeOperationResults: [{ ok: true, data: [] }],
  });
  const retried = await Promise.all([
    harness1.silentReSignInRetry(SILENT_READ, EXPIRED_READ, UNVERIFIED_BINDING_FOR_RETRY, CANVAS_OPERATION),
    harness1.silentReSignInRetry(SILENT_READ, EXPIRED_READ, UNVERIFIED_BINDING_FOR_RETRY, CANVAS_OPERATION),
    harness1.silentReSignInRetry(SILENT_READ, EXPIRED_READ, UNVERIFIED_BINDING_FOR_RETRY, CANVAS_OPERATION),
  ]);
  assert.equal(harness1.calls.tabsCreated.length, 1, "one background tab, not one per command");
  assert.equal(harness1.calls.executeOperation.length, 3, "each command retries its own read");
  assert.equal(retried.filter((entry) => entry?.result?.ok === true).length, 3, "all three retries succeed");
});

test("R2: a tab that stays on the sign-in page is surfaced once, then reused instead of duplicated", async () => {
  const harness1 = harness({
    anchors: [ANCHOR],
    bindings: [BINDING],
    openPlatformWhenNeeded: true,
    silentProbe: false,
    silentTabUrl: `${ANCHOR.origin}/login/saml`,
    bindingForResults: [FRESH_BINDING],
  });
  const first = await harness1.silentReSignInRetry(SILENT_READ, EXPIRED_READ, UNVERIFIED_BINDING_FOR_RETRY, CANVAS_OPERATION, { timeoutMs: 30 });
  assert.equal(first, null, "an interactive sign-in is left to the person");
  assert.equal(harness1.calls.tabsCreated.length, 1, "the background tab was opened once");
  assert.deepEqual(harness1.calls.tabsUpdated, [{ tabId: 1, changes: { active: true } }], "the buried tab is brought forward once");
  const second = await harness1.silentReSignInRetry(SILENT_READ, EXPIRED_READ, UNVERIFIED_BINDING_FOR_RETRY, CANVAS_OPERATION, { timeoutMs: 30 });
  assert.equal(second, null);
  assert.equal(harness1.calls.tabsCreated.length, 1, "the still-open tab is reused, not duplicated");
  assert.equal(harness1.calls.tabsUpdated.length, 1, "it is not brought forward a second time");
});

test("R3: a write re-runs the Edit-scope check and keeps canvas_session_expired after a policy change during the wait", async () => {
  const harness1 = harness({
    anchors: [ANCHOR],
    bindings: [BINDING],
    openPlatformWhenNeeded: true,
    bindingForResults: [FRESH_BINDING],
    commandContextResults: [{ failure: { code: "edit_policy_stale", message: "The selected Edit permission changed. Create a fresh plan or review this change.", retryable: true } }],
    executeOperationResults: [{ ok: true, data: {} }],
  });
  const retried = await harness1.silentReSignInRetry(SILENT_WRITE, EXPIRED_UNSENT_WRITE, UNVERIFIED_BINDING_FOR_RETRY, CANVAS_OPERATION);
  assert.equal(retried, null, "the caller keeps the original canvas_session_expired and sends nothing");
  assert.equal(harness1.calls.tabsCreated.length, 1, "the silent tab still signed in");
  assert.equal(harness1.calls.commandContext.length, 1, "the full Edit-scope context is checked again before the retry");
  assert.equal(harness1.calls.executeOperation.length, 0, "no write is sent under a policy that changed");
});

test("a silent tab signed in as another account fails fast instead of waiting the whole window", async () => {
  const harness1 = harness({
    anchors: [ANCHOR],
    bindings: [BINDING],
    openPlatformWhenNeeded: true,
    silentPrincipalId: "other-account",
    bindingForResults: [FRESH_BINDING],
    executeOperationResults: [{ ok: true }],
  });
  const startedAt = Date.now();
  const retried = await harness1.silentReSignInRetry(SILENT_READ, EXPIRED_READ, UNVERIFIED_BINDING_FOR_RETRY, CANVAS_OPERATION, { timeoutMs: 5_000 });
  assert.equal(retried, null, "another account's live profile can never recover this anchor's session");
  assert.ok(Date.now() - startedAt < 1_000, "the wait ends at the first probe, not after the full window");
  assert.equal(harness1.calls.executeOperation.length, 0, "no retry runs as the wrong account");
});

test("Reach Further: the silent tab is closed once the original anchor recovers on shared cookies", async () => {
  const harness1 = harness({
    anchors: [{ ...ANCHOR, tabId: 7 }],
    bindings: [BINDING],
    openPlatformWhenNeeded: true,
    bindingForResults: [FRESH_BINDING],
    executeOperationResults: [{ ok: true, data: [] }],
  });
  const retried = await harness1.silentReSignInRetry(SILENT_READ, EXPIRED_READ, UNVERIFIED_BINDING_FOR_RETRY, CANVAS_OPERATION);
  assert.equal(retried.result.ok, true, "the read still retries on the recovered tab");
  assert.equal(harness1.calls.tabsCreated.length, 1, "one background tab opened");
  assert.deepEqual(harness1.calls.tabsRemoved, [1], "the silent tab is closed after the original tab recovered");
});

test("silentReSignInEligible allows reads and only unsent writes", () => {
  const harness1 = harness({});
  assert.equal(harness1.silentReSignInEligible({ kind: "invoke_read" }, EXPIRED_READ), true);
  assert.equal(harness1.silentReSignInEligible({ kind: "invoke_write" }, { error: "canvas_session_expired", sent: false }), true);
  assert.equal(harness1.silentReSignInEligible({ kind: "invoke_write" }, { error: "canvas_session_expired", sent: true }), false);
  assert.equal(harness1.silentReSignInEligible({ kind: "invoke_read" }, { error: "canvas_read_failed" }), false);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInThisContext } from "node:vm";
import { canvasOperationAdmission } from "../../connector/extension/generated/canvas-operation-admission.js";

/**
 * A school that signs in through Microsoft Entra (SAML) answers an expired Canvas session with a
 * redirect to login.microsoftonline.com. Two places must still name that state correctly:
 *
 * 1. canvasTabChanged must notice the tab that returns from the provider to the Canvas address,
 *    even though it is not the tab the anchor last named, so the anchor and bindings reattach.
 * 2. canvas-content must answer a read that meets the provider as canvas_session_expired rather
 *    than a generic network failure. A refused redirect rejects fetch as a browser TypeError.
 */

const WORKER_SOURCE = readFileSync(new URL("../../connector/extension/src/service-worker.js", import.meta.url), "utf8");
const CONTENT_SOURCE = readFileSync(new URL("../../connector/extension/src/canvas-content.js", import.meta.url), "utf8");
const CATALOG = JSON.parse(readFileSync(new URL("../../artifacts/canvas-api/canvas-api-catalog.json", import.meta.url), "utf8"));
const ORIGIN = "https://school.instructure.com";
const ENTRA = "https://login.microsoftonline.com";

function sliceIncluding(startMarker, endMarker) {
  const start = WORKER_SOURCE.indexOf(startMarker);
  assert.ok(start >= 0, `moved in service-worker.js: ${startMarker}`);
  const end = WORKER_SOURCE.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `moved in service-worker.js: ${endMarker}`);
  return WORKER_SOURCE.slice(start, end + endMarker.length);
}

function tabChangedHarness({ anchors, tabs, verified = [] }) {
  const verifiedEntries = verified.map((siteAnchorId) => [siteAnchorId, { tabId: anchors.find((anchor) => anchor.siteAnchorId === siteAnchorId)?.tabId, url: "", probe: null, matchedAt: Date.now() }]);
  const script = [
    "globalThis.__morrowTabChanged = (() => {",
    "const calls = [];",
    "const attached = [];",
    `const anchorVerifications = new Map(${JSON.stringify(verifiedEntries)});`,
    "const state = { courseDataAuthorityGeneration: 1 };",
    `let saved = { siteAnchors: ${JSON.stringify(anchors)} };`,
    `const tabList = ${JSON.stringify(tabs)};`,
    "async function courseDataConsentAccepted() { return true; }",
    "async function holdAnchorTab() { return true; }",
    "async function storage() { return saved; }",
    "async function courseDataAuthorityCurrent() { return true; }",
    "async function storageMutationWithin(_lease, work) { return await work(); }",
    "async function publishBindings() {",
    "  calls.push('publish');",
    "  for (const anchor of saved.siteAnchors) {",
    "    const current = await chrome.tabs.get(anchor.tabId).catch(() => null);",
    "    if (current && sameAnchorOrigin(anchor, current.url)) continue;",
    "    attached.push(Boolean(await reattachSiteAnchor(anchor)));",
    "  }",
    "}",
    "async function probeSiteAnchor(anchor, tab) {",
    "  try { return tab?.principalId === anchor.principalId && !/^\\/(?:login|saml)(?:\\/|$)/.test(new URL(tab.url).pathname); } catch { return false; }",
    "}",
    "function forgetTabSiteAnchorVerifications() {}",
    sliceIncluding("function storedAnchors(value) {", "\n}\n"),
    sliceIncluding("function sameAnchorOrigin(anchor, url) {", "\n}\n"),
    sliceIncluding("function sameSitePrincipal(left, right) {", "\n}\n"),
    sliceIncluding("async function reattachSiteAnchor(anchor, lease = null) {", "\n}\n"),
    sliceIncluding("async function canvasTabChanged(tabId", "\n}\n"),
    "globalThis.chrome = {",
    "  tabs: {",
    "    get: async (id) => { const found = tabList.find((tab) => tab.id === id); if (!found) throw new Error('missing'); return found; },",
    "    query: async () => tabList.filter((tab) => { try { return new URL(tab.url).origin === new URL(saved.siteAnchors[0].origin).origin; } catch { return false; } }),",
    "  },",
    "  storage: { local: { set: async (values) => { saved = { ...saved, ...values }; } } },",
    "};",
    "return { calls, attached, saved: () => saved, run: (id, change) => canvasTabChanged(id, change), setUrl: (id, url) => { const tab = tabList.find((entry) => entry.id === id); if (tab) tab.url = url; } };",
    "})();",
  ].join("\n");
  runInThisContext(script, { filename: "service-worker-canvas-tab-changed.js" });
  const value = globalThis.__morrowTabChanged;
  delete globalThis.__morrowTabChanged;
  return value;
}

const ANCHOR = {
  siteAnchorId: "canvas:account:g1", provider: "canvas", origin: ORIGIN,
  principalId: "7", principalFingerprint: "f".repeat(64), sessionGeneration: 1, tabId: 1,
};

test("a tab that returns from Entra to Canvas republishes the bindings and reattaches the anchor", async () => {
  const harness = tabChangedHarness({
    anchors: [ANCHOR],
    tabs: [{ id: 9, url: `${ORIGIN}/courses/42`, principalId: "7" }],
  });
  await harness.run(9, { status: "complete", url: `${ORIGIN}/courses/42` });
  assert.deepEqual(harness.calls, ["publish"], "the signed-in Canvas tab is not the anchor's old tab, so the origin match must publish");
  assert.deepEqual(harness.attached, [true], "the same principal's tab takes the anchor");
});

test("a tab still on the identity provider does not republish bindings", async () => {
  const harness = tabChangedHarness({
    anchors: [ANCHOR],
    tabs: [{ id: 9, url: `${ENTRA}/common/saml2`, principalId: "7" }],
  });
  await harness.run(9, { status: "complete", url: `${ENTRA}/common/saml2` });
  assert.deepEqual(harness.calls, [], "an identity-provider page is not the saved site");
});

test("a tab on an unrelated site does not republish bindings", async () => {
  const harness = tabChangedHarness({
    anchors: [ANCHOR],
    tabs: [{ id: 9, url: "https://example.test/courses/42", principalId: "7" }],
  });
  await harness.run(9, { status: "complete", url: "https://example.test/courses/42" });
  assert.deepEqual(harness.calls, []);
});

test("the anchor's own tab still republishes on a same-URL reload", async () => {
  const harness = tabChangedHarness({
    anchors: [ANCHOR],
    tabs: [{ id: 1, url: `${ORIGIN}/courses/42`, principalId: "7" }],
  });
  await harness.run(1, { status: "complete", url: `${ORIGIN}/courses/42` });
  assert.deepEqual(harness.calls, ["publish"]);
});

test("browsing in a second tab while the anchor is verified publishes nothing", async () => {
  const harness = tabChangedHarness({
    anchors: [ANCHOR],
    tabs: [{ id: 1, url: `${ORIGIN}/courses/42`, principalId: "7" }, { id: 9, url: `${ORIGIN}/courses/43`, principalId: "7" }],
    verified: [ANCHOR.siteAnchorId],
  });
  await harness.run(9, { status: "loading", url: `${ORIGIN}/courses/43` });
  await harness.run(9, { status: "complete", url: `${ORIGIN}/courses/43` });
  assert.deepEqual(harness.calls, [], "a verified anchor makes a second tab's navigation silent: no URL-change publish, no completion publish");
});

test("a return tab signed in as a different principal is not reattached and courses stay closed", async () => {
  const harness = tabChangedHarness({
    anchors: [ANCHOR],
    tabs: [{ id: 9, url: `${ORIGIN}/`, principalId: "8" }],
  });
  await harness.run(9, { status: "complete", url: `${ORIGIN}/` });
  assert.deepEqual(harness.calls, ["publish"], "the unverified anchor tries one publish");
  assert.deepEqual(harness.attached, [false], "a different account cannot take the course connection");
  assert.equal(harness.saved().siteAnchors[0].tabId, 1, "the anchor stays on the tab that was proved");
});

test("a two-hop SAML return publishes at the login stop and attaches at the dashboard", async () => {
  const harness = tabChangedHarness({
    anchors: [ANCHOR],
    tabs: [{ id: 9, url: `${ORIGIN}/login/saml`, principalId: "7" }],
  });
  await harness.run(9, { status: "complete", url: `${ORIGIN}/login/saml` });
  assert.deepEqual(harness.calls, ["publish"], "the login stop publishes so the dashboard can be found");
  assert.deepEqual(harness.attached, [false], "a login page is not a signed-in site");
  harness.setUrl(9, `${ORIGIN}/`);
  await harness.run(9, { status: "complete", url: `${ORIGIN}/` });
  assert.deepEqual(harness.calls, ["publish", "publish"], "the dashboard load publishes again");
  assert.deepEqual(harness.attached, [false, true], "the same principal now takes the anchor");
  assert.equal(harness.saved().siteAnchors[0].tabId, 9, "the anchor follows the tab that signed in");
});

function itemBankLaunchHarness(response) {
  const script = [
    "globalThis.__morrowItemBankLaunch = (() => {",
    "function commandDeadlineCurrent(deadline) { return Number.isSafeInteger(deadline) && deadline > Date.now(); }",
    "function absoluteItemBankTabUrls() { return []; }",
    "function itemBankLaunchFromCourseTabs() { return { externalToolId: '71234', launchUrl: 'unused' }; }",
    `const answer = ${JSON.stringify(response)};`,
    "globalThis.chrome = {",
    "  scripting: { executeScript: async () => [] },",
    "  tabs: { sendMessage: async () => answer },",
    "};",
    sliceIncluding("async function currentItemBankLaunch(binding, deadline) {", "\n}\n"),
    "return (binding, deadline) => currentItemBankLaunch(binding, deadline);",
    "})();",
  ].join("\n");
  runInThisContext(script, { filename: "service-worker-item-bank-launch.js" });
  const value = globalThis.__morrowItemBankLaunch;
  delete globalThis.__morrowItemBankLaunch;
  return value;
}

const BINDING = {
  sourceBindingId: "canvas:account:g1:c42", siteAnchorId: ANCHOR.siteAnchorId,
  provider: "canvas", origin: ORIGIN, courseId: "42", principalId: "7",
};

test("an Item Banks launch whose Canvas session ended keeps the sign-in state instead of a missing deployment", async () => {
  const launch = itemBankLaunchHarness({ ok: false, error: "canvas_session_expired" });
  assert.deepEqual(await launch(BINDING, Date.now() + 10_000), { error: "canvas_session_expired" });
});

test("an Item Banks launch with no matching deployment still reads as missing", async () => {
  const launch = itemBankLaunchHarness({ ok: false, error: "canvas_item_bank_tabs_http_404" });
  assert.equal(await launch(BINDING, Date.now() + 10_000), null);
});

function catalogOperation(toolName) {
  const operation = CATALOG.operations.find((entry) => entry.toolName === toolName);
  assert.ok(operation, `missing Canvas operation ${toolName}`);
  const admission = canvasOperationAdmission(operation);
  return { ...operation, morrowCourseTarget: admission.courseTarget, morrowAuthority: admission.authority };
}

function jsonResponse(value) {
  return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
}

function opaqueRedirect() {
  return { type: "opaqueredirect", status: 0, ok: false, headers: new Headers(), body: null, url: "" };
}

const SESSION_EXPIRED = Object.freeze({ message: "Failed to fetch" });

/**
 * Runs the real content script as Chrome does. `fetch` is driven per test: a redirect-refusing
 * request (redirect: "error") fails as the browser does, while the session probe (redirect:
 * "manual") returns the answer the browser gives an unauthenticated Canvas session.
 */
async function runContent({ handler, message, canvas }) {
  const keys = ["location", "document", "fetch", "chrome", "__morrowCanvasConnectorInstalled"];
  const descriptors = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const listeners = [];
  const requests = [];
  const values = {
    location: { origin: ORIGIN, protocol: "https:", pathname: "/courses/42/pages" },
    document: { cookie: "_csrf_token=csrf-value; _legacy_normandy_session=session" },
    fetch: async (input, options = {}) => {
      const url = new URL(String(input?.href ?? input), ORIGIN);
      requests.push({ pathname: url.pathname, search: url.search, redirect: options.redirect });
      if (options.redirect === "manual") return canvas.manual(url);
      if (url.pathname === "/api/v1/users/self/profile") return canvas.profile(url);
      if (url.pathname === "/api/v1/courses/42") return canvas.course(url);
      return canvas.read(url);
    },
    chrome: { runtime: { onMessage: { addListener: (listener) => listeners.push(listener) } } },
    __morrowCanvasConnectorInstalled: undefined,
  };
  try {
    for (const [key, value] of Object.entries(values)) {
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    delete globalThis.__morrowCanvasConnectorInstalled;
    runInThisContext(CONTENT_SOURCE, { filename: "canvas-content.js" });
    assert.equal(listeners.length, 1, "the content script registered no message listener");
    const result = await new Promise((resolve, reject) => {
      const handled = listeners[0](message, null, resolve);
      if (handled !== true) reject(new Error("the content script did not accept the message"));
    });
    return { result, requests };
  } finally {
    for (const key of keys) {
      const descriptor = descriptors.get(key);
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

/** Runs the content script with retry waits collapsed, so a status table does not take seconds. */
async function runContentFast(args) {
  const original = globalThis.setTimeout;
  globalThis.setTimeout = (callback) => { callback(); return 0; };
  try {
    return await runContent(args);
  } finally {
    globalThis.setTimeout = original;
  }
}

const PROFILED = {
  profile: () => jsonResponse({ id: "7", name: "Teacher" }),
  course: () => jsonResponse({ id: "42", name: "Biology" }),
  read: () => jsonResponse([]),
  manual: () => jsonResponse({ id: "7" }),
};

const RETRY_TABLE = [
  [429, { "Retry-After": "1" }],
  [408, {}],
  [500, {}],
  [502, {}],
  [503, {}],
  [504, {}],
];

test("Canvas retries a read on each temporary status and honors Retry-After, while a write stays one attempt", async () => {
  const readOperation = catalogOperation("canvas_list_pages_courses");
  const writeOperation = catalogOperation("canvas_add_course_to_favorites");
  for (const [status, headers] of RETRY_TABLE) {
    let readCalls = 0;
    const read = await runContentFast({
      handler: "execute",
      message: {
        type: "morrow_canvas_execute", operation: readOperation,
        arguments: { course_id: "42" }, principalId: "7", expiresAt: Date.now() + 60_000, courseId: "42",
      },
      canvas: {
        ...PROFILED,
        read: () => {
          readCalls += 1;
          return readCalls === 1 ? new Response("", { status, headers }) : jsonResponse([]);
        },
      },
    });
    assert.equal(read.result.ok, true, `read ${status}: ${JSON.stringify(read.result)}`);
    assert.equal(read.requests.filter((request) => request.pathname === "/api/v1/courses/42/pages").length, 2, `read ${status} retried once`);

    let writeCalls = 0;
    const write = await runContentFast({
      handler: "execute",
      message: {
        type: "morrow_canvas_execute", operation: writeOperation,
        arguments: { id: "42" }, principalId: "7", expiresAt: Date.now() + 60_000, courseId: "42",
      },
      canvas: {
        ...PROFILED,
        read: () => {
          writeCalls += 1;
          return writeCalls === 1 ? new Response("", { status, headers }) : jsonResponse({ id: 42, name: "Biology" });
        },
      },
    });
    assert.notEqual(write.result.ok, undefined, `write ${status} returned a result`);
    assert.equal(write.requests.filter((request) => request.pathname === "/api/v1/users/self/favorites/courses/42").length, 1, `write ${status} sent once`);
  }
});

test("Canvas retries a read on a network TypeError, and a write does not", async () => {
  const readOperation = catalogOperation("canvas_list_pages_courses");
  let readCalls = 0;
  const read = await runContentFast({
    handler: "execute",
    message: {
      type: "morrow_canvas_execute", operation: readOperation,
      arguments: { course_id: "42" }, principalId: "7", expiresAt: Date.now() + 60_000, courseId: "42",
    },
    canvas: {
      ...PROFILED,
      read: () => {
        readCalls += 1;
        if (readCalls === 1) throw new TypeError("Failed to fetch");
        return jsonResponse([]);
      },
    },
  });
  assert.equal(read.result.ok, true, JSON.stringify(read.result));
  assert.equal(read.requests.filter((request) => request.pathname === "/api/v1/courses/42/pages").length, 2);

  const writeOperation = catalogOperation("canvas_add_course_to_favorites");
  let writeCalls = 0;
  const write = await runContentFast({
    handler: "execute",
    message: {
      type: "morrow_canvas_execute", operation: writeOperation,
      arguments: { id: "42" }, principalId: "7", expiresAt: Date.now() + 60_000, courseId: "42",
    },
    canvas: {
      ...PROFILED,
      read: () => {
        writeCalls += 1;
        throw new TypeError("Failed to fetch");
      },
    },
  });
  assert.equal(write.result.ok, false);
  assert.equal(write.requests.filter((request) => request.pathname === "/api/v1/users/self/favorites/courses/42").length, 1);
});

test("a Retry-After longer than the remaining budget refuses the read before it waits", async () => {
  const operation = catalogOperation("canvas_list_pages_courses");
  const { result, requests } = await runContentFast({
    handler: "execute",
    message: {
      type: "morrow_canvas_execute", operation,
      arguments: { course_id: "42" }, principalId: "7", expiresAt: Date.now() + 1_000, courseId: "42",
    },
    canvas: {
      ...PROFILED,
      read: () => new Response("", { status: 429, headers: { "Retry-After": "120" } }),
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, "canvas_request_expired_before_send");
  assert.equal(requests.filter((request) => request.pathname === "/api/v1/courses/42/pages").length, 1, "no second request was sent");
});

test("a 401 read names canvas_session_expired and a 403 is not a session end", async () => {
  const operation = catalogOperation("canvas_list_pages_courses");
  const expired = await runContentFast({
    handler: "execute",
    message: {
      type: "morrow_canvas_execute", operation,
      arguments: { course_id: "42" }, principalId: "7", expiresAt: Date.now() + 60_000, courseId: "42",
    },
    canvas: {
      ...PROFILED,
      read: () => new Response("", { status: 401 }),
      manual: () => new Response("", { status: 401 }),
    },
  });
  assert.equal(expired.result.ok, false);
  assert.equal(expired.result.error, "canvas_session_expired");

  const forbidden = await runContentFast({
    handler: "execute",
    message: {
      type: "morrow_canvas_execute", operation,
      arguments: { course_id: "42" }, principalId: "7", expiresAt: Date.now() + 60_000, courseId: "42",
    },
    canvas: {
      ...PROFILED,
      read: () => new Response("", { status: 403 }),
    },
  });
  assert.equal(forbidden.result.ok, false);
  assert.equal(forbidden.result.error, "canvas_read_http_403");
  assert.notEqual(forbidden.result.error, "canvas_session_expired");
  assert.equal(forbidden.requests.some((request) => request.redirect === "manual"), false, "a 403 never asks the session");
});

test("a probe that meets the school sign-in names canvas_session_expired", async () => {
  const { result, requests } = await runContent({
    handler: "probe",
    message: { type: "morrow_canvas_probe" },
    canvas: {
      ...PROFILED,
      profile: () => { throw new TypeError("Failed to fetch"); },
      manual: () => opaqueRedirect(),
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, "canvas_session_expired");
  assert.deepEqual(requests.map((request) => request.redirect), ["error", "manual"], "the session is asked once, never followed");
});

test("a profile 401 names canvas_session_expired", async () => {
  const { result, requests } = await runContent({
    handler: "probe",
    message: { type: "morrow_canvas_probe" },
    canvas: {
      ...PROFILED,
      profile: () => new Response("", { status: 401 }),
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, "canvas_session_expired");
  assert.equal(requests.length, 1, "the profile route proves a sign-out on its own");
});

test("a course 401 on a live session stays canvas_course_http_401 instead of naming a sign-out", async () => {
  const operation = catalogOperation("canvas_list_pages_courses");
  const { result, requests } = await runContent({
    handler: "execute",
    message: {
      type: "morrow_canvas_execute",
      operation,
      arguments: { course_id: "42" },
      principalId: "7",
      expiresAt: Date.now() + 60_000,
      courseId: "42",
    },
    canvas: {
      ...PROFILED,
      course: () => new Response("", { status: 401 }),
      manual: () => jsonResponse({ id: "7" }),
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, "canvas_course_http_401", "a missing course permission is not a ended session");
  assert.ok(requests.some((request) => request.redirect === "manual"), "the live profile is asked before the refusal is kept");
});

test("a real network failure stays a generic probe failure, not a sign-in", async () => {
  const { result } = await runContent({
    handler: "probe",
    message: { type: "morrow_canvas_probe" },
    canvas: {
      ...PROFILED,
      profile: () => { throw new TypeError("Failed to fetch"); },
      manual: () => { throw new TypeError("Failed to fetch"); },
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, "canvas_probe_execution_failed");
});

test("a read whose session expires mid-use names canvas_session_expired, not a network failure", async () => {
  const operation = catalogOperation("canvas_list_pages_courses");
  const { result, requests } = await runContent({
    handler: "execute",
    message: {
      type: "morrow_canvas_execute",
      operation,
      arguments: { course_id: "42" },
      principalId: "7",
      expiresAt: Date.now() + 60_000,
      courseId: "42",
    },
    canvas: {
      ...PROFILED,
      read: () => { throw new TypeError("Failed to fetch"); },
      manual: () => opaqueRedirect(),
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.sent, true);
  assert.equal(result.error, "canvas_session_expired");
  assert.ok(requests.some((request) => request.pathname === "/api/v1/courses/42/pages" && request.redirect === "error"));
  assert.ok(requests.some((request) => request.redirect === "manual"), "the session was asked before the failure was named");
});

test("a read network failure with a healthy session still reports canvas_read_failed", async () => {
  const operation = catalogOperation("canvas_list_pages_courses");
  const { result } = await runContent({
    handler: "execute",
    message: {
      type: "morrow_canvas_execute",
      operation,
      arguments: { course_id: "42" },
      principalId: "7",
      expiresAt: Date.now() + 60_000,
      courseId: "42",
    },
    canvas: {
      ...PROFILED,
      read: () => { throw new TypeError("Failed to fetch"); },
      manual: () => jsonResponse({ id: "7" }),
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, "canvas_read_failed");
});

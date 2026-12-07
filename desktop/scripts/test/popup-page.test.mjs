/**
 * What a person sees and does in connector/extension/popup/popup.html.
 *
 * Every check here drives the shipped popup through scripts/test/lib/extension-dom.mjs: its own
 * markup, its own module, and the words it writes. scripts/test/popup-view.test.mjs owns the
 * pure view rules; this file owns what the popup renders from them, what it sends, and what it
 * says when a step fails.
 *
 * A DOM harness is not Chrome. Real rendering and real permission prompts stay with
 * scripts/test/canvas-connector-browser.mjs.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { DomEvent, clearExtensionGlobals, loadExtensionPage } from "./lib/extension-dom.mjs";
import { problemText } from "../../connector/extension/src/bridge-problem-copy.js";

const LAST_SEEN = Date.UTC(2026, 8, 1, 15, 4, 5);
// The popup shows the viewer's local time, so the expected text uses the same formatter in the runner's zone.
const CONNECTED_ON = `Connected on ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" }).format(new Date(LAST_SEEN))}.`;
const COURSE_ORIGIN = "https://canvas.example.edu";

const connection = (fields = {}) => ({
  paired: false, connecting: false, connected: false, bindings: [], siteAnchors: [],
  ...(fields.connected === true && fields.runtimeHealthy === undefined ? { runtimeHealthy: true } : {}),
  ...fields,
});
const anchor = (fields = {}) => ({ siteAnchorId: "canvas:site", provider: "canvas", origin: COURSE_ORIGIN, principalId: "teacher@example.edu", runtimeVerified: true, lastSeenAt: LAST_SEEN, ...fields });
// morrow_status names each course's own saved site, as the worker sends it.
const binding = (fields = {}) => ({ sourceBindingId: "canvas:course-1", siteAnchorId: "canvas:site", provider: "canvas", courseName: "Anatomy", runtimeVerified: true, lastSeenAt: LAST_SEEN, ...fields });
const editPermission = (sourceBindingId, enabledCategories = ["canvas_page_content"]) => ({
  schema: "morrow.bridge.edit-permission.v1", sourceBindingId, revision: 1, scopeDigest: "d".repeat(64), catalogDigest: "c".repeat(64), enabledCategories,
});

async function openPopup({ status, handlers = {}, ...rest } = {}) {
  return await loadExtensionPage("popup/popup.html", { handlers: { morrow_status: () => status(), morrow_detect_course_platform: () => ({ provider: "canvas" }), morrow_edit_policy_status: () => ({ bindings: [] }), ...handlers }, ...rest });
}

/** Everything the popup shows a person, read from the rendered page. */
function view(page) {
  return {
    headline: page.text("#status-headline"),
    statusDetail: page.text("#status-detail"),
    primary: page.hidden("#primary") ? null : page.text("#primary"),
    primaryDisabled: page.query("#primary").disabled,
    primaryBusy: page.query("#primary").getAttribute("aria-busy"),
    openPlatform: page.hidden("#open-platform-action") ? null : page.text("#open-platform-action"),
    courseMenu: page.hidden("#course-access") ? null : page.query("#course-access-menu").value,
    detail: page.text("#detail"),
  };
}

after(clearExtensionGlobals);

test("the popup requires one clear agreement before it reads connection or course state", async () => {
  let accepted = false;
  const page = await openPopup({
    status: () => accepted ? connection() : { consentRequired: true },
    handlers: { morrow_course_data_consent_accept: () => { accepted = true; return { accepted: true }; } },
  });
  assert.equal(page.hidden("#connection-content"), true);
  assert.equal(page.hidden("#consent-action"), false);
  assert.equal(page.text("#consent-action"), "Agree and continue");
  assert.match(page.text("#consent-detail"), /will not connect to Morrow or read course data before you agree/);
  assert.deepEqual(page.messages().map((message) => message.type), ["morrow_status"]);
  // The full data-use text shows in full until the person accepts it.
  assert.equal(page.hidden("#data-disclosure"), false);
  assert.match(page.text("#data-disclosure"), /Morrow Bridge reads the Canvas or Moodle pages/);
  assert.equal(page.hidden("#privacy-link"), true);
  // The agreement sits in the fixed action bar, beside the Settings button.
  assert.equal(page.query(".action-bar #consent-action"), page.query("#consent-action"));
  assert.equal(page.query(".action-bar #settings-button"), page.query("#settings-button"));

  await page.click("#consent-action");
  assert.deepEqual(page.messages().map((message) => message.type), [
    "morrow_status",
    "morrow_course_data_consent_accept",
    "morrow_status",
  ]);
  assert.equal(page.hidden("#consent-action"), true);
  assert.equal(page.hidden("#connection-content"), false);
  assert.equal(page.text("#status-headline"), "Set up Morrow.");
  assert.equal(page.text("#primary"), "Connect the Morrow app");
  assert.equal(page.document.activeElement?.getAttribute("id"), "primary");
  // After acceptance the full text is gone; one link keeps its own name.
  assert.equal(page.hidden("#data-disclosure"), true);
  assert.equal(page.hidden("#privacy-link"), false);
  assert.equal(page.text("#privacy-link"), "What Morrow Bridge can read");
});

test("a failed status read names the state and offers a retry", async () => {
  const page = await openPopup({
    status: () => ({ ok: false, code: "bridge_extension_unreachable", error: "bridge_extension_unreachable" }),
  });
  assert.equal(page.hidden("#error"), false);
  assert.equal(page.text("#error"), problemText("bridge_extension_unreachable"));
  assert.equal(page.text("#status-headline"), "Can't read the connection.");
  assert.equal(view(page).primary, "Try again");
  assert.equal(view(page).primaryDisabled, false);
});

test("before a course site is connected the popup names the state it is in", async () => {
  const states = [
    ["Morrow is not added to an assistant yet", () => connection(), {
      headline: "Set up Morrow.", primary: "Connect the Morrow app", primaryDisabled: false, primaryBusy: "false",
      openPlatform: null, courseMenu: null,
      detail: "Add Morrow to your assistant, then open it. Select Connect the Morrow app to connect this extension to the Morrow app on this computer. Connecting does not approve changes to your courses.",
    }],
    ["Morrow Bridge is connecting", () => connection({ paired: true, connecting: true }), {
      headline: "Connecting Morrow.", primary: "Waiting for your assistant", primaryDisabled: true, primaryBusy: "true",
      openPlatform: null, courseMenu: null,
      detail: "Connecting to Morrow. Morrow Bridge retries within 30 seconds while active and checks about once a minute after Chrome idles. Keep this popup open or return in a moment.",
    }],
    ["Morrow Bridge is paired but disconnected", () => connection({ paired: true }), {
      headline: "Reconnect Morrow.", primary: "Reconnect", primaryDisabled: false, primaryBusy: "false",
      openPlatform: null, courseMenu: null,
      detail: "Open the Morrow app, then select Reconnect to try again now. Morrow Bridge also retries within 30 seconds while active and checks about once a minute after Chrome idles.",
    }],
  ];
  for (const [name, status, expected] of states) {
    const page = await openPopup({ status });
    const seen = view(page);
    assert.equal(seen.headline, expected.headline, name);
    assert.equal(seen.primary, expected.primary, name);
    assert.equal(seen.primaryDisabled, expected.primaryDisabled, name);
    assert.equal(seen.primaryBusy, expected.primaryBusy, name);
    assert.equal(seen.openPlatform, expected.openPlatform, name);
    assert.equal(seen.courseMenu, expected.courseMenu, name);
    assert.equal(seen.detail, expected.detail, name);
  }
});

test("a paired but disconnected popup starts a connection attempt when the person checks", async () => {
  let reads = 0;
  let retries = 0;
  const page = await openPopup({
    status: () => { reads += 1; return connection({ paired: true, connecting: retries > 0 }); },
    handlers: { morrow_reconnect: () => { retries += 1; return { started: true }; } },
  });
  assert.equal(view(page).primary, "Reconnect");
  assert.equal(view(page).primaryDisabled, false);
  await page.click("#primary");
  await page.waitFor(() => reads === 2, "Reconnect did not read Bridge status again");
  assert.equal(retries, 1);
  assert.equal(page.messages("morrow_reconnect").length, 1);
  assert.equal(page.messages("morrow_status").length, 2);
  assert.equal(page.messages("morrow_pair").length, 0);
  assert.equal(view(page).primary, "Waiting for your assistant");
  assert.equal(view(page).primaryDisabled, true);
});

test("once Morrow is connected the popup names the course state and the one step that follows", async () => {
  const states = [
    ["a signed-in Canvas course is detected", () => connection({ paired: true, connected: true }), {
      headline: "Connect Canvas.", primary: "Connect Canvas", primaryDisabled: false, primaryBusy: "false",
      openPlatform: null, courseMenu: null,
      detail: "Connect your signed-in Canvas account to Morrow. Select Connect Canvas and allow access to the site Chrome shows. This is a one-time setup for this account.",
    }],
    ["the saved Canvas connection is closed", () => connection({ paired: true, connected: true, siteAnchors: [anchor({ runtimeVerified: false })] }), {
      headline: "Open your Canvas tab.", primary: null, primaryDisabled: false, primaryBusy: "false",
      openPlatform: "Open Canvas", courseMenu: null,
      detail: "The saved Canvas connection is no longer open. Select Open Canvas to reopen it.",
    }],
    ["a signed-in site is connected and no course is chosen", () => connection({ paired: true, connected: true, siteAnchors: [anchor()] }), {
      headline: "Choose a course.", primary: "Choose courses", primaryDisabled: false, primaryBusy: "false",
      openPlatform: null, courseMenu: null,
      detail: `Choose courses in Courses & access. A course you connect starts in Edit, within your own account's permissions. Choose Ask first there to review every change first. ${CONNECTED_ON}`,
    }],
    ["a selected course has no open tab", () => connection({ paired: true, connected: true, bindings: [binding({ runtimeVerified: false })], bindingCount: 1, siteAnchors: [anchor()] }), {
      headline: "Open your Canvas tab.", primary: null, primaryDisabled: false, primaryBusy: "false",
      openPlatform: "Open Canvas", courseMenu: null,
      detail: "This selected course is connected, but its Canvas tab is no longer open. Select Open Canvas to reopen it.",
    }],
    ["a selected course is connected", () => connection({ paired: true, connected: true, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()] }), {
      headline: "Ready · Anatomy", primary: null, primaryDisabled: false, primaryBusy: "false",
      openPlatform: "Open Canvas", courseMenu: "ask",
      detail: `This selected course is connected. Keep one signed-in Canvas course tab open while you work in your assistant. ${CONNECTED_ON}`,
    }],
  ];
  for (const [name, status, expected] of states) {
    const page = await openPopup({ status });
    const seen = view(page);
    assert.equal(seen.headline, expected.headline, name);
    assert.equal(seen.primary, expected.primary, name);
    assert.equal(seen.openPlatform, expected.openPlatform, name);
    assert.equal(seen.courseMenu, expected.courseMenu, name);
    assert.equal(seen.detail, expected.detail, name);
  }
});

test("the ready card states a mixed account truthfully", async () => {
  const bindings = [
    binding({ sourceBindingId: "canvas:course-1", courseName: "Anatomy" }),
    binding({ sourceBindingId: "canvas:course-2", courseName: "Physiology" }),
    binding({ sourceBindingId: "canvas:course-3", courseName: "Biology" }),
  ];
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true, bindings, bindingCount: 3, siteAnchors: [anchor()] }),
    handlers: {
      morrow_edit_policy_status: () => ({ bindings: [
        { sourceBindingId: "canvas:course-1", editPermission: editPermission("canvas:course-1") },
        { sourceBindingId: "canvas:course-2", editPermission: editPermission("canvas:course-2") },
        { sourceBindingId: "canvas:course-3" },
      ] }),
    },
  });
  assert.equal(page.text("#status-detail"), "Morrow asks before most changes. 2 courses use Edit without asking.");
});

test("Open Canvas opens the saved site itself, with no permission prompt, and asks for sign-in only when it is unverified after", async () => {
  const opened = [];
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true, bindings: [binding({ runtimeVerified: false })], bindingCount: 1, siteAnchors: [anchor()] }),
    handlers: {
      morrow_open_platform: (fields) => { opened.push(fields); return { opened: true, verified: false }; },
    },
  });
  assert.equal(page.text("#open-platform-action"), "Open Canvas");
  await page.click("#open-platform-action");
  assert.deepEqual(opened, [{ type: "morrow_open_platform", siteAnchorId: "canvas:site", sourceBindingId: "canvas:course-1" }]);
  assert.deepEqual(page.permissionCalls, []);
  assert.equal(page.hidden("#error"), true);
  assert.equal(page.hidden("#notice"), false);
  assert.equal(page.text("#notice"), "Sign in to Canvas in the tab that opened. Morrow continues after that.");
});

test("Open Canvas names a selected course whose saved site is gone, and opens no other site", async () => {
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true, bindings: [binding({ runtimeVerified: false, siteAnchorId: undefined })], bindingCount: 1, siteAnchors: [anchor()] }),
  });
  await page.click("#open-platform-action");
  assert.deepEqual(page.messages("morrow_open_platform"), []);
  assert.equal(page.hidden("#error"), false);
  assert.equal(page.text("#error"), problemText("platform_open_anchor_missing"));
});

test("Open Canvas clears its sign-in notice once the reopened site verifies", async () => {
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true, siteAnchors: [anchor({ runtimeVerified: false })] }),
    handlers: { morrow_open_platform: () => ({ opened: true, verified: true }) },
  });
  assert.equal(page.text("#open-platform-action"), "Open Canvas");
  await page.click("#open-platform-action");
  assert.equal(page.hidden("#notice"), true);
});

// WI-F.10: "Open Canvas" shows "Opening Canvas" in the button. Each wait longer than 400 ms shows
// progress within 100 ms; a fast open never flashes it. Matches settings.js's own open-platform test.
test("Open Canvas shows progress only once the wait runs long enough to need it", async () => {
  let resolveOpen;
  const opening = new Promise((resolve) => { resolveOpen = resolve; });
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true, bindings: [binding({ runtimeVerified: false })], bindingCount: 1, siteAnchors: [anchor()] }),
    handlers: { morrow_open_platform: () => opening },
  });
  assert.equal(page.text("#open-platform-action"), "Open Canvas");

  await page.click("#open-platform-action");
  assert.equal(page.query("#open-platform-action").disabled, true, "a second click must not start a second tab");
  assert.equal(page.text("#open-platform-action"), "Open Canvas", "no progress yet: the wait has not run long enough to need it");
  assert.equal(page.query("#open-platform-action").getAttribute("aria-busy"), "false");

  await page.waitFor(() => page.text("#open-platform-action") === "Opening Canvas", "no progress appeared once the wait ran long enough to need it");
  assert.equal(page.query("#open-platform-action").getAttribute("aria-busy"), "true");

  resolveOpen({ opened: true, verified: false });
  await page.waitFor(() => page.query("#open-platform-action").disabled === false, "opening the site never finished");
  assert.equal(page.text("#open-platform-action"), "Open Canvas");
  assert.equal(page.query("#open-platform-action").getAttribute("aria-busy"), "false");
});

test("the popup uses the platform detected in the active course tab", async () => {
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true }),
    tabs: [{ id: 24, url: "https://moodle.example.edu/course/view.php?id=42" }],
    handlers: { morrow_detect_course_platform: () => ({ provider: "moodle" }) },
  });
  assert.equal(page.text("#primary"), "Connect Moodle");
  assert.equal(page.query("#primary").disabled, false);
  assert.equal(page.text("#detail"), "Connect your signed-in Moodle account to Morrow. Select Connect Moodle and allow access to the site Chrome shows. This is a one-time setup for this account.");
  assert.deepEqual(page.messages("morrow_detect_course_platform"), [{ type: "morrow_detect_course_platform", tabId: 24 }]);
});

test("a version-mismatched Bridge exposes only setup recovery", async () => {
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true, runtimeHealthy: false, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()] }),
    handlers: { morrow_open_setup: () => ({ opened: true }) },
  });
  const seen = view(page);
  assert.equal(seen.headline, "Reload Morrow Bridge.");
  assert.equal(seen.primary, "Open setup guide");
  assert.equal(seen.primaryDisabled, false);
  assert.equal(seen.openPlatform, null, "a mismatched Bridge offers no course action");
  assert.equal(seen.detail, "The Morrow app and Morrow Bridge versions do not match. Select Reload Morrow Bridge in the Morrow Bridge popup. If the versions still do not match, open the Morrow app and select Update Bridge.");
  assert.equal(page.hidden("#setup-guide"), true);
  await page.click("#primary");
  assert.deepEqual(page.messages("morrow_open_setup"), [{ type: "morrow_open_setup" }]);
  assert.deepEqual(page.messages("morrow_connect_course_prepare"), []);
});

// Connect the Morrow app pairs in one step. The popup asks for it with nothing else, never asks Chrome for
// access to whatever site the active tab shows, and moves on once the worker answers.
test("Connect the Morrow app pairs in one step and asks Chrome for no site access", async () => {
  let status = connection();
  const page = await openPopup({
    status: () => status,
    tabs: [{ id: 5, url: "https://mail.example.com/inbox", active: true }],
    handlers: {
      morrow_pair: () => {
        status = connection({ paired: true, connecting: true });
        return { paired: true };
      },
      morrow_connect_course_prepare: ({ tabId }) => ({ id: "intent-1", tabId, origins: ["https://mail.example.com/*"] }),
    },
  });
  assert.equal(view(page).primary, "Connect the Morrow app");
  await page.click("#primary");
  assert.deepEqual(page.messages("morrow_pair"), [{ type: "morrow_pair" }]);
  assert.deepEqual(page.messages("morrow_connect_course_prepare"), []);
  assert.deepEqual(page.permissionCalls, []);
  assert.equal(page.hidden("#error"), true);
  await page.waitFor(() => view(page).headline === "Connecting Morrow.", "the popup never showed the new connection");
});

// A Bridge loaded from a folder Morrow did not set up cannot pair, and the popup says which folder to load.
test("a Bridge Morrow cannot confirm names the Bridge folder to load", async () => {
  const page = await openPopup({
    status: () => connection(),
    handlers: { morrow_pair: () => ({ ok: false, code: "bridge_pairing_folder_unconfirmed", error: "bridge_pairing_folder_unconfirmed" }) },
  });
  await page.click("#primary");
  assert.equal(page.hidden("#error"), false);
  assert.match(page.text("#error"), /Show Bridge folder/);
  assert.match(page.text("#error"), /Connect the Morrow app again/);
});

test("a version-mismatched Bridge reloads itself in one press", async () => {
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true, runtimeHealthy: false, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()] }),
    handlers: { morrow_open_setup: () => ({ opened: true }) },
  });
  assert.equal(page.hidden("#reload-bridge"), false);
  assert.equal(page.text("#reload-bridge"), "Reload Morrow Bridge");
  assert.equal(page.runtimeReloads, 0);
  const sent = page.messages().length;
  await page.click("#reload-bridge");
  assert.equal(page.runtimeReloads, 1);
  assert.equal(page.messages().length, sent);
});

test("a healthy Bridge shows no reload control", async () => {
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()] }),
  });
  assert.equal(page.hidden("#reload-bridge"), true);
});

test("a Bridge whose version Morrow refused offers the setup guide, not a new connection", async () => {
  const page = await openPopup({
    status: () => connection({ paired: true, connected: false, authenticationFailed: false, versionMismatch: true, runtimeHealthy: false, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()] }),
    handlers: { morrow_open_setup: () => ({ opened: true }) },
  });
  assert.equal(view(page).headline, "Reload Morrow Bridge.");
  assert.equal(view(page).primary, "Open setup guide");
  assert.equal(view(page).primaryDisabled, false);
  await page.click("#primary");
  assert.deepEqual(page.messages("morrow_open_setup"), [{ type: "morrow_open_setup" }]);
  assert.deepEqual(page.messages("morrow_pair"), []);
});

// The Bridge records lastSeenAt only when a course or its site is connected, so the line names that
// time as the connection time. The status card says whether the course is reachable now.
test("the popup states when the course was connected in its detail, or omits it", async () => {
  const page = await openPopup({ status: () => connection({ paired: true, connected: true, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()] }) });
  assert.match(page.text("#detail"), /Connected on \S/);
  assert.doesNotMatch(page.text("#detail"), /checked/i);
  assert.equal(page.queryAll("#account-connected-at").length, 0);

  const undated = await openPopup({ status: () => connection({ paired: true, connected: true, bindings: [binding({ lastSeenAt: undefined })], bindingCount: 1, siteAnchors: [] }) });
  assert.doesNotMatch(undated.text("#detail"), /Connected on/);
});

test("Connect Canvas asks Chrome for that one address, then opens course selection", async () => {
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true }),
    tabs: [{ id: 12, url: `${COURSE_ORIGIN}/courses/1` }],
    handlers: {
      morrow_connect_course_prepare: () => ({ id: "intent-1", origins: [`${COURSE_ORIGIN}/*`] }),
      morrow_connect_course_complete: () => ({ siteAnchorId: "canvas:site" }),
    },
  });
  assert.equal(page.text("#primary"), "Connect Canvas");
  assert.match(page.text("#detail"), /signed-in Canvas account/);
  await page.click("#primary");
  assert.deepEqual(page.messages("morrow_connect_course_prepare"), [{ type: "morrow_connect_course_prepare", tabId: 12 }]);
  assert.deepEqual(page.permissionCalls, [{ method: "request", origins: [`${COURSE_ORIGIN}/*`] }]);
  assert.deepEqual(page.messages("morrow_connect_course_complete"), [{ type: "morrow_connect_course_complete", intentId: "intent-1" }]);
  assert.equal(page.optionsPageOpens, 1);
  assert.equal(page.hidden("#error"), true);
  assert.equal(page.hidden("#notice"), true);
  // The state is read again, so the popup shows what the connection is now rather than what it was.
  assert.equal(page.messages("morrow_status").length, 2);
  assert.deepEqual(page.messages("morrow_course_selection_save"), [], "site authorization does not choose a course");
});

test("a completion the worker reports as incomplete is named, never celebrated as success", async () => {
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true }),
    tabs: [{ id: 12, url: `${COURSE_ORIGIN}/courses/1` }],
    handlers: {
      morrow_connect_course_prepare: () => ({ id: "intent-1", origins: [`${COURSE_ORIGIN}/*`] }),
      morrow_connect_course_complete: () => ({ completed: false }),
    },
  });
  await page.click("#primary");
  assert.deepEqual(page.messages("morrow_connect_course_complete"), [{ type: "morrow_connect_course_complete", intentId: "intent-1" }]);
  assert.equal(page.text("#error"), problemText("course_connection_superseded"));
  assert.equal(page.optionsPageOpens, 0);
});

test("one account connection presents thirty selected courses as one shared session", async () => {
  const courses = Array.from({ length: 30 }, (_, i) => binding({ sourceBindingId: `canvas:course-${i + 1}`, courseName: `Course ${i + 1}` }));
  const page = await openPopup({ status: () => connection({ paired: true, connected: true, courseAccessMode: "account", bindings: courses, bindingCount: 30, siteAnchors: [anchor()] }) });
  assert.match(page.text("#detail"), /30 courses.*together/);
  assert.match(page.text("#detail"), /one signed-in Canvas tab/);
  assert.equal(page.text("#open-platform-action"), "Open Canvas");
});

// The scope select, Disconnect and Pair another account moved to Courses & access (Advanced). The
// popup has no copy of them and no "How to connect" list.
test("the popup carries none of the controls that moved to Courses & access", () => {
  const markup = readFileSync(new URL("../../connector/extension/popup/popup.html", import.meta.url), "utf8");
  for (const gone of ["course-access-mode", "id=\"disconnect\"", "id=\"canvas-action\"", "How to connect", "Pair Canvas account", "Pair Moodle account"]) {
    assert.equal(markup.includes(gone), false, `${gone} must not be in the popup`);
  }
  assert.match(markup, /id="editing-settings"[^>]*>Open Courses & access</);
});

test("a Canvas address Chrome refuses is cancelled, named, and never reported as connected", async () => {
  const refused = await openPopup({
    status: () => connection({ paired: true, connected: true }),
    tabs: [{ id: 12, url: `${COURSE_ORIGIN}/courses/1` }],
    permission: { onRequest: () => false },
    handlers: {
      morrow_connect_course_prepare: () => ({ id: "intent-1", origins: [`${COURSE_ORIGIN}/*`] }),
      morrow_connect_course_cancel: () => ({ cancelled: true }),
    },
  });
  await refused.click("#primary");
  assert.deepEqual(refused.messages("morrow_connect_course_cancel"), [{ type: "morrow_connect_course_cancel", intentId: "intent-1" }]);
  assert.deepEqual(refused.messages("morrow_connect_course_complete"), []);
  assert.equal(refused.text("#error"), problemText("course_permission_denied"));
  assert.equal(refused.optionsPageOpens, 0);

  const noTab = await openPopup({
    status: () => connection({ paired: true, connected: true }),
    tabs: [],
    handlers: { morrow_detect_course_platform: () => ({ provider: null }) },
  });
  // Nothing detected on the present tab and no saved site: there is no platform to connect.
  assert.equal(noTab.hidden("#primary"), true);
  assert.equal(noTab.query("#primary").disabled, true);
  assert.deepEqual(noTab.messages("morrow_connect_course_prepare"), []);
  assert.deepEqual(noTab.permissionCalls, []);
  assert.equal(noTab.hidden("#error"), true);
});

test("choosing courses opens Courses & access and asks Chrome for nothing", async () => {
  const page = await openPopup({ status: () => connection({ paired: true, connected: true, siteAnchors: [anchor()] }) });
  await page.click("#primary");
  assert.equal(page.optionsPageOpens, 1);
  assert.deepEqual(page.permissionCalls, []);
  assert.deepEqual(page.messages().map((message) => message.type), ["morrow_status"]);

  await page.click("#editing-settings");
  assert.equal(page.optionsPageOpens, 2);
});

test("Ask privately asks the Bridge to open the Private Chat drawer", async () => {
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true }),
    handlers: { morrow_private_chat_ask: () => ({ status: "requested" }) },
  });
  assert.equal(page.hidden("#ask-privately"), false);
  await page.click("#ask-privately");
  assert.deepEqual(page.messages("morrow_private_chat_ask"), [{ type: "morrow_private_chat_ask" }]);
  assert.equal(page.hidden("#error"), true);
});

test("a failed action keeps its message until the next action, because a background read is not its answer", async () => {
  const tabs = [];
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true }),
    tabs,
    handlers: {
      morrow_connect_course_prepare: () => ({ id: "intent-1", origins: [`${COURSE_ORIGIN}/*`] }),
      morrow_connect_course_complete: () => ({ siteAnchorId: "canvas:site" }),
    },
  });
  await page.click("#primary");
  assert.equal(page.text("#error"), problemText("course_tab_missing"));

  // The service worker writes storage while a person reads the message. That read must not erase it.
  page.listeners.storage[0]({}, "local");
  await page.flush();
  assert.equal(page.hidden("#error"), false);
  assert.equal(page.text("#error"), problemText("course_tab_missing"));

  tabs.push({ id: 12, url: `${COURSE_ORIGIN}/courses/1` });
  await page.click("#primary");
  assert.equal(page.hidden("#error"), true);
  assert.equal(page.text("#error"), "");
});

test("the popup reads the connection again whenever Chrome or the Bridge says it changed", async () => {
  let status = connection({ paired: true, connected: true });
  const page = await openPopup({ status: () => status });
  assert.equal(page.messages("morrow_status").length, 1);
  assert.equal(page.hidden("#open-platform-action"), true);

  status = connection({ paired: true, connected: true, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()] });
  page.listeners.message[0]({ type: "morrow_bridge_status_changed" });
  await page.flush();
  assert.equal(page.messages("morrow_status").length, 2);
  assert.equal(page.hidden("#open-platform-action"), false);
  assert.equal(page.text("#open-platform-action"), "Open Canvas");

  page.document.dispatchEvent(new DomEvent("visibilitychange"));
  await page.flush();
  page.window.dispatchEvent(new DomEvent("focus"));
  await page.flush();
  assert.equal(page.messages("morrow_status").length, 4);
});

test("an older status response cannot replace a newer Bridge state", async () => {
  let call = 0;
  let resolveOlder;
  const older = new Promise((resolve) => { resolveOlder = resolve; });
  const page = await openPopup({ status: () => {
    call += 1;
    if (call === 1) return connection({ paired: true, connected: true });
    if (call === 2) return older;
    return connection({ paired: true, connected: true, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()] });
  } });

  page.window.dispatchEvent(new DomEvent("focus"));
  page.window.dispatchEvent(new DomEvent("focus"));
  await page.waitFor(() => page.messages("morrow_status").length === 3 && page.text("#account-origin") === COURSE_ORIGIN,
    "the newer status response did not render");
  resolveOlder(connection({ paired: true, connected: true }));
  await page.flush();
  assert.equal(page.text("#account-origin"), COURSE_ORIGIN);
});

test("the setup guide opens from the popup, and says so when it cannot", async () => {
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true }),
    handlers: { morrow_open_setup: () => ({ opened: true }) },
  });
  await page.click("#setup-guide");
  assert.deepEqual(page.messages("morrow_open_setup"), [{ type: "morrow_open_setup" }]);
  assert.equal(page.hidden("#error"), true);

  const refused = await openPopup({
    status: () => connection({ paired: true, connected: true }),
    handlers: { morrow_open_setup: () => ({ ok: false, code: "bridge_not_connected", error: "bridge_not_connected" }) },
  });
  await refused.click("#setup-guide");
  assert.equal(refused.text("#error"), problemText("bridge_not_connected"));
});

// WI-1.4: morrow_status carries no editPermission per binding, so the popup reads
// morrow_edit_policy_status once it is connected, the same command the settings page uses. A read
// the worker refuses is named, not hidden.
test("the popup reads Edit status with no other field, and names a refused read instead of hiding it", async () => {
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()] }),
    handlers: { morrow_edit_policy_status: () => ({ ok: false, code: "edit_policy_sender_refused", error: "edit_policy_sender_refused" }) },
  });
  assert.deepEqual(page.messages("morrow_edit_policy_status"), [{ type: "morrow_edit_policy_status" }]);
  assert.equal(page.hidden("#error"), false);
  assert.equal(page.text("#error"), problemText("edit_policy_sender_refused"));
  assert.equal(page.hidden("#courses"), true);
  assert.equal(page.hidden("#edit-access-banner"), true);
  // The connection itself was read, so the rest of the popup still shows it.
  assert.equal(page.text("#status-headline"), "Ready · Anatomy");
});

test("the popup's banner offers to ask first in all courses, and the result is announced", async () => {
  let permission = editPermission("canvas:course-1");
  const revoked = [];
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()] }),
    handlers: {
      morrow_edit_policy_status: () => ({ bindings: [{ sourceBindingId: "canvas:course-1", ...(permission ? { editPermission: permission } : {}) }] }),
      morrow_edit_policy_revoke: ({ sourceBindingId }) => {
        revoked.push(sourceBindingId);
        permission = null;
        return { revoked: true };
      },
    },
  });
  assert.equal(page.hidden("#edit-access-banner"), false);
  assert.equal(page.text("#edit-access-banner-text"), "Morrow can make some changes with no review in 1 course.");
  assert.equal(page.query("#ask-first-all-courses").disabled, false);

  await page.click("#ask-first-all-courses");
  await page.waitFor(() => page.text("#notice") !== "", "the popup never reported the result");
  assert.deepEqual(revoked, ["canvas:course-1"]);
  assert.equal(page.text("#notice"), "Done. Morrow asks first in all courses.");
  assert.equal(page.hidden("#edit-access-banner"), true);
});

// WI-5.8: the popup as home. Up to 5 connected courses with their own D7 state, then "All courses",
// which opens the same Courses & access page Options does.
test("the popup lists up to 5 connected courses, then All courses", async () => {
  const bindings = Array.from({ length: 7 }, (_, index) => ({
    sourceBindingId: `canvas:course-${index}`,
    courseName: `Course ${index}`,
    provider: "canvas",
    ...(index === 0 ? { editPermission: { enabledCategories: ["canvas_page_content"] } } : {}),
  }));
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()] }),
    handlers: { morrow_edit_policy_status: () => ({ bindings }) },
  });
  assert.equal(page.hidden("#courses"), false);
  const rows = page.queryAll("#courses-list .course-row-name").map((node) => node.textContent);
  assert.deepEqual(rows, ["Course 0", "Course 1", "Course 2", "Course 3", "Course 4"]);
  assert.equal(page.queryAll("#courses-list .course-row-state").length, 0);
  assert.equal(page.hidden("#all-courses"), false);

  await page.click("#all-courses");
  assert.equal(page.optionsPageOpens, 1);
});

test("with no connected courses the popup shows no course list", async () => {
  const page = await openPopup({ status: () => connection({ paired: true, connected: true, siteAnchors: [anchor()] }) });
  assert.equal(page.hidden("#courses"), true);
  assert.equal(page.hidden("#all-courses"), true);
});

test("the popup uses the course the active tab names, not the last saved one", async () => {
  const other = binding({ sourceBindingId: "canvas:course-2", courseName: "Physiology" });
  const page = await openPopup({
    status: () => connection({
      paired: true, connected: true, bindings: [binding(), other], bindingCount: 2,
      activeSourceBindingId: "canvas:course-1", siteAnchors: [anchor()],
    }),
    handlers: {
      morrow_edit_policy_status: () => ({ bindings: [
        { sourceBindingId: "canvas:course-1", courseName: "Anatomy", editPermission: editPermission("canvas:course-1") },
        { sourceBindingId: "canvas:course-2", courseName: "Physiology" },
      ] }),
    },
  });
  assert.equal(page.text("#course-access-course"), "Anatomy");
  assert.equal(page.query("#course-access-menu").value, "edit");
});

test("the current course's access menu shows Edit or Ask first, and Ask first returns it to review", async () => {
  let permission = editPermission("canvas:course-1");
  const revoked = [];
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()] }),
    handlers: {
      morrow_edit_policy_status: () => ({ bindings: [{ sourceBindingId: "canvas:course-1", courseName: "Anatomy", provider: "canvas", ...(permission ? { editPermission: permission } : {}) }] }),
      morrow_edit_policy_revoke: ({ sourceBindingId }) => {
        revoked.push(sourceBindingId);
        permission = null;
        return { revoked: true };
      },
    },
  });
  assert.equal(page.hidden("#course-access"), false);
  assert.equal(page.text("#course-access-course"), "Anatomy");
  assert.equal(page.query("#course-access-menu").value, "edit");
  await page.choose("#course-access-menu", "ask");
  await page.waitFor(() => page.text("#notice") !== "", "the popup never reported the access change");
  assert.deepEqual(revoked, ["canvas:course-1"]);
  assert.equal(page.text("#notice"), "Done. Morrow asks first in this course.");
  assert.equal(page.query("#course-access-menu").value, "ask");
});

test("Edit and More in the access menu open Courses & access, where grants and connections live", async () => {
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()] }),
    handlers: { morrow_edit_policy_status: () => ({ bindings: [{ sourceBindingId: "canvas:course-1", courseName: "Anatomy", provider: "canvas" }] }) },
  });
  assert.equal(page.query("#course-access-menu").value, "ask");
  await page.choose("#course-access-menu", "edit");
  assert.equal(page.optionsPageOpens, 1);
  await page.choose("#course-access-menu", "manage");
  assert.equal(page.optionsPageOpens, 2);
});

// WI-2.4 (D1b): the popup lists the reviews the runtime pushed through ui_state; it never opens one
// by itself. A click opens the named address, reusing an already open tab rather than collecting a
// second one for the same review.
test("the popup lists the reviews that wait, and a click opens the named one", async () => {
  const page = await openPopup({
    status: () => connection({
      paired: true, connected: true, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()],
      reviews: [
        { url: "http://127.0.0.1:44210/operations/op-1", label: "Update due date in Anatomy" },
        { url: "http://127.0.0.1:44210/batches/batch-1", label: "Update 3 pages in Anatomy" },
      ],
    }),
  });
  assert.equal(page.hidden("#reviews-waiting"), false);
  assert.equal(page.text("#reviews-waiting-title"), "Waiting for your review");
  assert.equal(page.text("#reviews-count"), "2");
  const buttons = page.queryAll("#reviews-list button");
  assert.deepEqual(buttons.map((button) => button.textContent), [
    "Review: Update due date in Anatomy",
    "Review: Update 3 pages in Anatomy",
  ]);

  buttons[0].click();
  await page.flush();
  assert.deepEqual(page.tabsCreated, [{ url: "http://127.0.0.1:44210/operations/op-1" }]);
  assert.deepEqual(page.tabsUpdated, []);
});

test("a review tab already open is made active instead of opening a second one", async () => {
  const tabs = [{ id: 7, windowId: 4, url: "http://127.0.0.1:44210/operations/op-1" }];
  const page = await openPopup({
    status: () => connection({
      paired: true, connected: true, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()],
      reviews: [{ url: "http://127.0.0.1:44210/operations/op-1", label: "Update due date in Anatomy" }],
    }),
    tabs,
  });
  await page.click("#reviews-list button");
  assert.deepEqual(page.tabsUpdated, [{ tabId: 7, properties: { active: true } }]);
  assert.deepEqual(page.windowsUpdated, [{ windowId: 4, properties: { focused: true } }]);
  assert.deepEqual(page.tabsCreated, []);
});

test("a signed review reuses only its exact route and focuses its Chrome window", async () => {
  const url = "http://127.0.0.1:44210/operations/op-12345678";
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true, reviews: [{ url, label: "Update due date in Anatomy" }] }),
    tabs: [
      { id: 1, windowId: 9, url: `${url}-another?presence=${"a".repeat(43)}` },
      { id: 2, windowId: 9, url: `${url}/approve` },
      { id: 3, windowId: 9, url: `${url}?unrelated=1` },
      { id: 4, windowId: 9, url: `${url}?presence=${"a".repeat(43)}#other` },
      { id: 5, windowId: 9, url: url.replace(":44210", ":44211") },
      { id: 7, windowId: 4, url: `${url}?presence=${"b".repeat(43)}` },
    ],
  });
  await page.click("#reviews-list button");
  assert.deepEqual(page.tabsUpdated, [{ tabId: 7, properties: { active: true } }]);
  assert.deepEqual(page.windowsUpdated, [{ windowId: 4, properties: { focused: true } }]);
  assert.deepEqual(page.tabsCreated, []);
});

test("a review opens its own route when every existing tab is a different target", async () => {
  const url = "http://127.0.0.1:44210/batches/batch-12345678";
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true, reviews: [{ url, label: "Update pages in Anatomy" }] }),
    tabs: [
      { id: 1, windowId: 9, url: `${url}-another?presence=${"a".repeat(43)}` },
      { id: 2, windowId: 9, url: `${url}/approve` },
      { id: 3, windowId: 9, url: `${url}?presence=${"a".repeat(43)}&unrelated=1` },
      { id: 4, windowId: 9, url: `${url}?presence=${"a".repeat(43)}#other` },
      { id: 5, windowId: 9, url: url.replace(":44210", ":44211") },
    ],
  });
  await page.click("#reviews-list button");
  assert.deepEqual(page.tabsUpdated, []);
  assert.deepEqual(page.windowsUpdated, []);
  assert.deepEqual(page.tabsCreated, [{ url }]);
});

test("a disconnected popup lists no review, even one the Bridge still reports", async () => {
  const page = await openPopup({
    status: () => connection({ paired: true, connected: false, reviews: [{ url: "http://127.0.0.1:44210/operations/op-1", label: "Update due date in Anatomy" }] }),
  });
  assert.equal(page.hidden("#reviews-waiting"), true);
  assert.equal(page.query("#reviews-list").children.length, 0);
});

test("no reviews waiting keeps the section out of the page entirely", async () => {
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()] }),
  });
  assert.equal(page.hidden("#reviews-waiting"), true);
  assert.equal(page.query("#reviews-list").children.length, 0);
});

// Track B #5: unresolved changes pause Morrow, sit above the reviews that wait, and never reorder
// the list below them. Each row carries the blocked target and one "Check again" action.
test("unresolved changes pause the status card and sit above Waiting for your review", async () => {
  const unresolvedUrl = "http://127.0.0.1:44210/operations/op-9";
  const reviewUrl = "http://127.0.0.1:44210/operations/op-1";
  const page = await openPopup({
    status: () => connection({
      paired: true, connected: true, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()],
      unresolved: [{ url: unresolvedUrl, label: "Not confirmed: Update the due date in Anatomy" }],
      reviews: [{ url: reviewUrl, label: "Update 3 pages in Anatomy" }],
    }),
  });
  // The status card pauses and the header dot carries the same state word.
  assert.equal(page.text("#status-headline"), "Morrow paused to keep your courses safe.");
  assert.match(page.text("#status-detail"), /could not be confirmed/);
  assert.equal(page.query("#pulse").classList.contains("paused"), true);

  assert.equal(page.hidden("#unresolved-waiting"), false);
  assert.equal(page.text("#unresolved-count"), "1");
  assert.equal(page.hidden("#reviews-waiting"), false);
  assert.equal(page.text("#reviews-count"), "1");
  // Document order: unresolved rows come first, then the review list.
  assert.deepEqual(page.queryAll("#unresolved-waiting, #reviews-waiting").map((node) => node.getAttribute("id")), ["unresolved-waiting", "reviews-waiting"]);
  const row = page.query("#unresolved-list .unresolved-row");
  assert.equal(row.querySelector(".unresolved-row-label").textContent, "Not confirmed: Update the due date in Anatomy");
  assert.equal(row.querySelector("button").textContent, "Check again");

  // The action bar keeps its own place and controls while the rows appear above it.
  assert.ok(page.query(".action-bar"));
  assert.equal(page.query(".action-bar #settings-button"), page.query("#settings-button"));

  await page.click("#unresolved-list button");
  assert.deepEqual(page.tabsCreated, [{ url: unresolvedUrl }]);
});

test("Check again reuses an open tab for the same unresolved change", async () => {
  const url = "http://127.0.0.1:44210/operations/op-9";
  const page = await openPopup({
    status: () => connection({
      paired: true, connected: true, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()],
      unresolved: [{ url, label: "Not confirmed: Update the due date in Anatomy" }],
    }),
    tabs: [{ id: 7, windowId: 4, url: `${url}?presence=${"b".repeat(43)}` }],
  });
  await page.click("#unresolved-list button");
  assert.deepEqual(page.tabsUpdated, [{ tabId: 7, properties: { active: true } }]);
  assert.deepEqual(page.windowsUpdated, [{ windowId: 4, properties: { focused: true } }]);
  assert.deepEqual(page.tabsCreated, []);
});

test("no unresolved changes keeps the section out of the page entirely", async () => {
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()] }),
  });
  assert.equal(page.hidden("#unresolved-waiting"), true);
  assert.equal(page.query("#unresolved-list").children.length, 0);
  assert.equal(page.text("#status-headline"), "Ready · Anatomy");
});

test("the fixed action bar carries one contextual action and the Settings button", async () => {
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true, siteAnchors: [anchor()] }),
  });
  const bar = page.query(".action-bar");
  assert.ok(bar);
  assert.equal(bar.querySelector("#settings-button").getAttribute("aria-label"), "Open Courses & access");
  assert.equal(page.hidden("#primary"), false, "Choose courses is the one action in the bar");
  await page.click("#settings-button");
  assert.equal(page.optionsPageOpens, 1);
});

test("a version-mismatched popup keeps its last-known unresolved changes and courses visible, labeled as out of date", async () => {
  let mismatched = false;
  const unresolved = [{ url: "http://127.0.0.1:44210/operations/op-9", label: "Not confirmed: Update the due date in Anatomy" }];
  const reviews = [{ url: "http://127.0.0.1:44210/operations/op-1", label: "Update due date in Anatomy" }];
  const page = await openPopup({
    status: () => mismatched
      ? connection({ paired: true, connected: false, versionMismatch: true, runtimeHealthy: false, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()] })
      : connection({ paired: true, connected: true, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()], unresolved, reviews }),
    handlers: {
      morrow_edit_policy_status: () => mismatched
        ? { bindings: [] }
        : { bindings: [{ sourceBindingId: "canvas:course-1", courseName: "Anatomy", provider: "canvas" }] },
    },
  });
  assert.equal(page.hidden("#unresolved-waiting"), false);
  assert.equal(page.hidden("#reviews-waiting"), false);
  assert.equal(page.text("#reviews-waiting-title"), "Waiting for your review");

  mismatched = true;
  page.listeners.message[0]({ type: "morrow_bridge_status_changed" });
  await page.waitFor(() => page.text("#status-headline") === "Reload Morrow Bridge.", "the popup never showed the mismatch");
  assert.equal(page.hidden("#unresolved-waiting"), false);
  assert.deepEqual(page.queryAll("#unresolved-list .unresolved-row-label").map((node) => node.textContent), ["Not confirmed: Update the due date in Anatomy"]);
  assert.equal(page.hidden("#reviews-waiting"), false);
  assert.deepEqual(page.queryAll("#reviews-list button").map((button) => button.textContent), ["Review: Update due date in Anatomy"]);
  assert.equal(page.text("#reviews-waiting-title"), "Waiting for your review (may be out of date)");
  assert.equal(page.hidden("#courses"), false);
  assert.deepEqual(page.queryAll("#courses-list .course-row-name").map((node) => node.textContent), ["Anatomy"]);
  assert.equal(page.text("#courses-title"), "Your courses (may be out of date)");
});

test("Ask first in all courses names confirmed removals and unconfirmed courses", async () => {
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true, bindings: [binding()], bindingCount: 2, siteAnchors: [anchor()] }),
    handlers: {
      morrow_edit_policy_status: () => ({ bindings: [
        { sourceBindingId: "canvas:course-1", courseName: "Anatomy", editPermission: editPermission("canvas:course-1") },
        { sourceBindingId: "canvas:course-2", courseName: "Physiology", editPermission: editPermission("canvas:course-2") },
      ] }),
      morrow_edit_policy_revoke: ({ sourceBindingId }) => (sourceBindingId === "canvas:course-1" ? { revoked: true } : { revoked: false }),
    },
  });
  assert.equal(page.hidden("#edit-access-banner"), false);

  await page.click("#ask-first-all-courses");
  await page.waitFor(() => page.text("#notice") !== "", "the popup never reported the result");
  // Every course is attempted even after a failure, so the report covers all of them.
  assert.deepEqual(page.messages("morrow_edit_policy_revoke").map((message) => message.sourceBindingId), ["canvas:course-1", "canvas:course-2"]);
  assert.equal(page.text("#notice"), "Morrow asks first in Anatomy. Edit access removal was not confirmed for Physiology.");
  assert.equal(page.hidden("#error"), false);
  assert.equal(page.text("#error"), problemText("edit_policy_revoke_unconfirmed"));
});

test("Ask first in all courses continues after a rejected revoke and an unconfirmed revoke", async () => {
  const courses = ["Anatomy", "Physiology", "Biology"].map((courseName, index) => ({
    sourceBindingId: `canvas:course-${index + 1}`, courseName, editPermission: editPermission(`canvas:course-${index + 1}`),
  }));
  const page = await openPopup({
    status: () => connection({ paired: true, connected: true, bindings: [binding()], bindingCount: 3, siteAnchors: [anchor()] }),
    handlers: {
      morrow_edit_policy_status: () => ({ bindings: courses }),
      morrow_edit_policy_revoke: ({ sourceBindingId }) => {
        if (sourceBindingId === courses[0].sourceBindingId) throw new Error("bridge_request_failed");
        return { revoked: sourceBindingId === courses[2].sourceBindingId };
      },
    },
  });
  await page.click("#ask-first-all-courses");
  await page.waitFor(() => page.text("#notice") !== "", "the popup did not report the partial removals");
  assert.deepEqual(page.messages("morrow_edit_policy_revoke").map((message) => message.sourceBindingId), courses.map((course) => course.sourceBindingId));
  assert.equal(page.text("#notice"), "Morrow asks first in Biology. Edit access removal was not confirmed for Anatomy, Physiology.");
  assert.equal(page.text("#error"), problemText("edit_policy_revoke_unconfirmed"));
});

test("the popup's banner stays hidden with no active Edit access, and asks nothing while choosing courses", async () => {
  const noEdit = await openPopup({
    status: () => connection({ paired: true, connected: true, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()] }),
    handlers: { morrow_edit_policy_status: () => ({ bindings: [{ sourceBindingId: "canvas:course-1" }] }) },
  });
  assert.equal(noEdit.hidden("#edit-access-banner"), true);

  const choosing = await openPopup({
    status: () => connection({ paired: true, connected: true, siteAnchors: [anchor()] }),
  });
  assert.equal(choosing.hidden("#edit-access-banner"), true);
  assert.deepEqual(choosing.messages("morrow_edit_policy_status"), []);
});

test("the status announcement names Morrow and course readiness together", async () => {
  const connecting = await openPopup({ status: () => connection({ paired: true, connecting: true }) });
  assert.equal(connecting.text("#status-announcement"), "Morrow: Connecting…. Course: Not connected.");
  const ready = await openPopup({ status: () => connection({ paired: true, connected: true, bindings: [binding()], bindingCount: 1, siteAnchors: [anchor()] }) });
  assert.equal(ready.text("#status-announcement"), "Morrow: Connected. Course: Connected.");
});

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { installerState } from "../../installer/shared/contract.cjs";
import { renderedOnLine } from "./lib/rendered-source-line.mjs";
import { actionView, progress, setupUnavailableView } from "../../installer/shared/setup-view.mjs";
import { setupGuideState } from "../../connector/extension/onboarding/onboarding-state.js";
import { courseValue, detailText, primaryLabel, statusValue } from "../../connector/extension/popup/popup-view.js";

/**
 * The gate on `docs/implementation/FIRST-RUN-STATE-INVENTORY.md`. The inventory is useful only while
 * it is exact, so this test runs the same view functions the product runs and requires the inventory
 * to carry what they produce, to list one state per branch those functions have, to cite the line
 * each state's own text is written on, and to name every control on the line that carries it. Every
 * failure names the line to correct.
 */
const root = new URL("../../", import.meta.url);
const read = (relativePath) => readFileSync(new URL(relativePath, root), "utf8");
const lines = (relativePath) => read(relativePath).split("\n");
const INVENTORY = "docs/implementation/FIRST-RUN-STATE-INVENTORY.md";
const inventory = read(INVENTORY);
const CITATION = /`([A-Za-z0-9_./-]+\.(?:mjs|cjs|js|ts|html)):(\d+)(?:-(\d+))?`/g;

/** The rows of the first table under a heading, as {state, sees, source}. */
function rowsUnder(sectionHeading) {
  const start = inventory.indexOf(`\n## ${sectionHeading}`);
  assert.notEqual(start, -1, `${INVENTORY} has no section "${sectionHeading}"`);
  const next = inventory.indexOf("\n## ", start + 1);
  const body = inventory.slice(start, next === -1 ? undefined : next);
  const table = body.slice(body.indexOf("\n| --- "));
  const end = table.indexOf("\n\n");
  return [...(end === -1 ? table : table.slice(0, end)).matchAll(/^\| `([a-z0-9-]+)` \| (.*?) \| (.*?) \| (.*?) \|$/gm)]
    .map(([, state, sees, , source]) => ({ state, sees, source }));
}

/** Fails with the produced text when the inventory does not carry it. */
function carries(value, where) {
  assert.ok(inventory.includes(value), `${INVENTORY} does not carry what ${where} produces: ${JSON.stringify(value)}`);
}

/**
 * Whether one row cites the line the state's own text is written on. Returns the correction to make
 * when it does not, so the failure names the line rather than only the mismatch.
 */
function citationProblem(row, literal) {
  const cited = [...row.source.matchAll(CITATION)];
  assert.ok(cited.length > 0, `${INVENTORY} state \`${row.state}\` cites no source`);
  for (const [, path, from, to] of cited) {
    const text = lines(path);
    for (let line = Number(from); line <= Number(to || from); line += 1) {
      if (text[line - 1]?.includes(literal)) return null;
    }
  }
  const [, path] = cited[0];
  const found = lines(path).findIndex((text) => text.includes(literal)) + 1;
  return found
    ? `\`${row.state}\` must cite ${path}:${found}, which carries ${JSON.stringify(literal)}`
    : `\`${row.state}\` quotes ${JSON.stringify(literal)}, which is in none of the source it cites`;
}

// --- Morrow app setup window -------------------------------------------------------------------

const CHATGPT = Object.freeze({ id: "codex", title: "ChatGPT", tier: "primary", supported: true, needsWorkspace: true });
const CLAUDE_DESKTOP = Object.freeze({ id: "claude-desktop", title: "Claude Desktop", tier: "primary", supported: true, needsWorkspace: true });

function installer(overrides = {}) {
  return installerState({
    lifecycle: "ready_for_assistant",
    assistants: [],
    selectedAssistantId: null,
    workspaceSelected: true,
    runtimeStatus: "ready",
    bridgeDelivery: "developer_temporary",
    bridgeFolderReady: false,
    bridgeLoadedInChrome: "unknown",
    bridgePaired: "unknown",
    courseSite: "unknown",
    runtimeVerifiedCourseCount: 0,
    selectedCourseName: null,
    ...overrides,
  });
}

const ASSISTANT_READY = Object.freeze({
  lifecycle: "assistant_ready",
  assistants: [{ ...CHATGPT, detected: true, configured: true, connected: true, selected: true }],
  selectedAssistantId: "codex",
  bridgeFolderReady: true,
});
const PAIRED = Object.freeze({ ...ASSISTANT_READY, bridgeLoadedInChrome: true, bridgePaired: true });
const COURSE_READY = Object.freeze({ ...PAIRED, runtimeVerifiedCourseCount: 1, selectedCourseName: "BIOL 101" });

// One state per branch of the setup window's action panel, named as the inventory names it.
const INSTALLER_STATES = new Map([
  ["repair", installer({ lifecycle: "repair_required" })],
  ["claude-pending", installer({ assistants: [{ ...CLAUDE_DESKTOP, detected: true, pending: true, selected: true }], selectedAssistantId: "claude-desktop" })],
  ["claude-checking", installer({ assistants: [{ ...CLAUDE_DESKTOP, detected: true, pending: true, checking: true, selected: true }], selectedAssistantId: "claude-desktop" })],
  ["no-assistant", installer({ assistants: [{ ...CHATGPT, detected: true }] })],
  ["materials-default-missing", installer({ ...ASSISTANT_READY, runtimeStatus: "uncertain", materialsFolderMissing: { path: "/Users/teacher/Library/Application Support/Morrow/Materials", isDefault: true } })],
  ["materials-chosen-missing", installer({ ...ASSISTANT_READY, runtimeStatus: "uncertain", materialsFolderMissing: { path: "/Users/teacher/Documents/Course materials", isDefault: false } })],
  ["runtime-not-ready", installer({ ...ASSISTANT_READY, runtimeStatus: "starting" })],
  ["delivery-blocked", installer({ ...ASSISTANT_READY, bridgeDelivery: "unavailable" })],
  ["reload-required", installer({ ...ASSISTANT_READY, bridgeManualChromeReloadRequired: true })],
  ["bridge-update-available", installer({ ...COURSE_READY, bridgeUpdateAvailable: true, firstPreview: { available: true, completed: true } })],
  ["folder-not-ready", installer({ ...ASSISTANT_READY, bridgeFolderReady: false })],
  ["dev-temporary", installer({ ...ASSISTANT_READY })],
  ["store-available", installer({ ...ASSISTANT_READY, bridgeDelivery: "available" })],
  ["not-paired", installer({ ...ASSISTANT_READY, bridgeLoadedInChrome: true })],
  ["no-course", installer({ ...PAIRED })],
  ["blackboard-ready", installer({ ...PAIRED, blackboard: { status: "api_configured_live_untested", tenants: [{ id: "main", baseUrl: "https://school.blackboard.com", principalId: "_1_1", courseBindings: [{ sourceBindingId: "bb:1", courseId: "_2_1" }] }] } })],
  ["preview-ready", installer({ ...COURSE_READY, firstPreview: { available: true } })],
  ["preview-preparing", installer({ ...COURSE_READY })],
  ["preview-completed", installer({ ...COURSE_READY, firstPreview: { available: true, completed: true } })],
  ["move-required", installer({ lifecycle: "move_required", appLocation: "move_required", assistants: [{ ...CHATGPT, detected: true }] })],
  ["assistant-repoint", installer({ assistantsNeedRepoint: true, assistants: [{ ...CHATGPT, detected: true, selected: true }], selectedAssistantId: "codex" })],
  ["assistant-earlier-config", installer({ ...COURSE_READY, assistants: [{ ...CHATGPT, detected: true, configured: true, connected: false, routeReady: false, selected: true }], firstPreview: { available: true, completed: true } })],
  ["assistant-restart", installer({
    ...COURSE_READY,
    assistants: [{ ...CHATGPT, detected: true, configured: true, connected: false, selected: true }],
    firstPreview: { available: true, completed: true },
  })],
]);

// The two states the renderer owns rather than the action panel: the first read, and a read that failed.
const RENDERER_STATES = ["first-paint", "setup-unavailable"];
const INSTALLER_SECTION = "2. Morrow app setup window";

/** The course name and assistant title the inventory writes as placeholders. */
const placeheld = (value) => value.replaceAll("BIOL 101", "<course>").replaceAll("ChatGPT", "<assistant>");

test("the inventory carries what every Morrow app setup state renders", () => {
  const titles = new Set();
  for (const [name, current] of INSTALLER_STATES) {
    const view = actionView(current, { chosenAssistantId: null });
    titles.add(view.title);
    carries(view.title, `the setup window in ${name}`);
    carries(placeheld(view.copy), `the setup window in ${name}`);
  }
  assert.equal(titles.size, INSTALLER_STATES.size, "two setup states render the same title, so one of them covers no branch of its own");
  const unavailable = setupUnavailableView();
  carries(unavailable.title, "setupUnavailableView");
  carries(unavailable.copy, "setupUnavailableView");
  carries(progress(null).map((step) => step.label).join(", "), "the progress rail");
});

test("the inventory lists one Morrow app setup state per branch", () => {
  const source = read("installer/shared/setup-view.mjs");
  const start = source.indexOf("function actionPanel(");
  assert.notEqual(start, -1, "installer/shared/setup-view.mjs no longer declares actionPanel; the inventory names its branches");
  const branches = (source.slice(start, source.indexOf("const UNINSTALL_STEPS")).match(/return \{/g) || []).length;
  assert.equal(
    INSTALLER_STATES.size,
    branches,
    `the action panel has ${branches} branches and this test covers ${INSTALLER_STATES.size}; add the missing state here and in ${INVENTORY}`,
  );
  assert.deepEqual(
    [...rowsUnder(INSTALLER_SECTION).map((row) => row.state)].sort(),
    [...INSTALLER_STATES.keys(), ...RENDERER_STATES].sort(),
    `${INVENTORY} section ${INSTALLER_SECTION} must list exactly these states`,
  );
});

test("every Morrow app setup state cites the line its own title is written on", () => {
  const rows = new Map(rowsUnder(INSTALLER_SECTION).map((row) => [row.state, row]));
  const wrong = [];
  for (const [name, current] of INSTALLER_STATES) {
    wrong.push(citationProblem(rows.get(name), actionView(current, { chosenAssistantId: null }).title));
  }
  wrong.push(citationProblem(rows.get("setup-unavailable"), setupUnavailableView().title));
  wrong.push(citationProblem(rows.get("first-paint"), "Checking Morrow setup…"));
  assert.deepEqual(wrong.filter(Boolean), [], `${INVENTORY} section ${INSTALLER_SECTION} cites source that does not carry the state`);
});

// --- Morrow Bridge popup -----------------------------------------------------------------------

const anchor = (fields = {}) => ({ provider: "canvas", runtimeVerified: true, lastSeenAt: 1, siteAnchorId: "site-1", ...fields });
const binding = (fields = {}) => ({ courseName: "Biology 101", runtimeVerified: true, lastSeenAt: 1, ...fields });
const connection = { paired: false, connecting: false, connected: false, bindings: [], siteAnchors: [] };
const healthyPopup = { paired: true, connected: true, runtimeHealthy: true };

// One state per branch of the popup's detail text.
const POPUP_STATES = new Map([
  ["read-failed", { status: null }],
  ["not-paired", { status: { ...connection } }],
  ["connecting", { status: { ...connection, paired: true, connecting: true } }],
  ["paired-not-connected", { status: { ...connection, paired: true } }],
  ["runtime-mismatch", { status: { ...connection, paired: true, versionMismatch: true }, sourceNeedle: "The Morrow app and Morrow Bridge versions do not match. ${VERSION_MISMATCH_RECOVERY}" }],
  ["authentication-failed", { status: { ...connection, ...healthyPopup, authenticationFailed: true } }],
  ["other-profile", { status: { ...connection, paired: true, otherProfileOwnsConnection: true } }],
  ["account-ready", { status: { ...connection, ...healthyPopup, courseAccessMode: "account", siteAnchors: [anchor()], bindings: [binding()], bindingCount: 1 }, sourceNeedle: "Your assistant can work across" }],
  ["account-no-courses", { status: { ...connection, ...healthyPopup, courseAccessMode: "account", siteAnchors: [anchor()] } }],
  ["account-discovery", { status: { ...connection, ...healthyPopup, courseAccessMode: "account", accountCoursesLoading: true, discoveredCourseCount: 5000, siteAnchors: [anchor()] }, sourceNeedle: "Finding available courses…" }],
  ["connected-no-site", { status: { ...connection, ...healthyPopup } }],
  ["detected-platform", { status: { ...connection, ...healthyPopup }, detectedProvider: "moodle", sourceNeedle: "Connect your signed-in ${platform}" }],
  ["site-ready-no-course", { status: { ...connection, ...healthyPopup, siteAnchors: [anchor()] } }],
  ["site-stale", { status: { ...connection, ...healthyPopup, siteAnchors: [anchor({ runtimeVerified: false })] }, sourceNeedle: "The saved ${platform" }],
  ["course-ready", { status: { ...connection, ...healthyPopup, siteAnchors: [anchor()], bindings: [binding()], bindingCount: 1 }, sourceNeedle: "This selected course is connected. Keep" }],
  ["course-tab-closed", { status: { ...connection, ...healthyPopup, siteAnchors: [anchor()], bindings: [binding({ runtimeVerified: false })], bindingCount: 1 }, sourceNeedle: "This selected course is connected, but" }],
]);
const POPUP_SECTION = "4. Morrow Bridge popup";

test("the inventory carries what every popup state renders", () => {
  const details = new Set();
  for (const [name, { status, detectedProvider }] of POPUP_STATES) {
    details.add(detailText(status, detectedProvider));
    for (const value of [statusValue(status), courseValue(status), primaryLabel(status, detectedProvider), detailText(status, detectedProvider)]) {
      carries(value, `the popup in ${name}`);
    }
  }
  assert.equal(details.size, POPUP_STATES.size, "two popup states render the same detail, so one of them covers no branch of its own");
});

test("the inventory lists one popup state per branch", () => {
  const source = read("connector/extension/popup/popup-view.js");
  const body = source.slice(source.indexOf("export function detailText"), source.indexOf("export function controlState"));
  // Each guard clause, plus one arm per ternary and the last arm. `?.` is not a ternary.
  const branches = (body.match(/^\s*if\s*\(/gm) || []).length + (body.match(/\?(?!\.)/g) || []).length + 1;
  assert.equal(
    POPUP_STATES.size,
    branches,
    `detailText has ${branches} branches and this test covers ${POPUP_STATES.size}; add the missing state here and in ${INVENTORY}`,
  );
  assert.deepEqual(
    rowsUnder(POPUP_SECTION).map((row) => row.state).sort(),
    [...POPUP_STATES.keys()].sort(),
    `${INVENTORY} section ${POPUP_SECTION} must list exactly these states`,
  );
});

test("every popup state cites the line its own detail is written on", () => {
  const rows = new Map(rowsUnder(POPUP_SECTION).map((row) => [row.state, row]));
  // Dynamic platform names are emitted from template literals. For those rows, cite the static
  // part of the exact template after the rendered sentence itself has passed the carry check.
  const wrong = [...POPUP_STATES].map(([name, { status, detectedProvider, sourceNeedle }]) => citationProblem(
    rows.get(name), sourceNeedle || detailText(status, detectedProvider),
  ));
  assert.deepEqual(wrong.filter(Boolean), [], `${INVENTORY} section ${POPUP_SECTION} cites source that does not carry the state`);
});

// --- Morrow Bridge setup guide -----------------------------------------------------------------

// The version answer and the recorded read the guide's five checks read, as
// connector/extension/src/service-worker.js answers them.
const healthy = { paired: true, connected: true, runtimeHealthy: true };

const GUIDE_STATES = new Map([
  ["read-failed", null],
  ["not-paired", { ...connection }],
  ["authentication-failed", { ...connection, paired: true, authenticationFailed: true }],
  ["other-profile", { ...connection, paired: true, otherProfileOwnsConnection: true }],
  ["connecting", { ...connection, paired: true, connecting: true }],
  ["paired-not-connected", { ...connection, paired: true }],
  ["runtime-mismatch", { ...connection, paired: true, versionMismatch: true }],
  ["connected-no-site", { ...connection, ...healthy }],
  ["site-saved-not-verified", { ...connection, ...healthy, siteAnchors: [anchor({ runtimeVerified: false })] }],
  ["site-ready-no-course", { ...connection, ...healthy, siteAnchors: [anchor()] }],
  ["course-ready", { ...connection, ...healthy, siteAnchors: [anchor()], bindings: [binding()] }],
  ["ready", { ...connection, ...healthy, siteAnchors: [anchor()], bindings: [binding({ firstReadCompleted: true })] }],
]);
const GUIDE_SECTION = "5. Morrow Bridge setup guide";
const GUIDE_SOURCE_NEEDLES = new Map([
  ["site-saved-not-verified", "or open the saved ${platform"],
  // The version recovery is one sentence the popup and the Pair Morrow error share.
  ["runtime-mismatch", "Morrow and Morrow Bridge report different versions. ${VERSION_MISMATCH_RECOVERY}"],
]);

test("the inventory carries what every setup guide state renders", () => {
  const titles = new Set();
  for (const [name, status] of GUIDE_STATES) {
    const state = setupGuideState(status);
    titles.add(state.title);
    for (const value of [state.heading, state.summary, state.title, state.detail, ...state.checks.map((check) => check.text)]) {
      carries(value, `the setup guide in ${name}`);
    }
  }
  assert.equal(titles.size, GUIDE_STATES.size, "two setup guide states render the same next step, so one of them covers no branch of its own");
});

test("the inventory lists one setup guide state per branch", () => {
  const source = read("connector/extension/onboarding/onboarding-state.js");
  const readState = source.slice(source.indexOf("function readState("));
  // readState returns one shape per branch, and its course-site branch names two next steps.
  const branches = (readState.match(/return \{/g) || []).length + 1 + 1;
  assert.equal(
    GUIDE_STATES.size,
    branches,
    `the setup guide has ${branches} branches and this test covers ${GUIDE_STATES.size}; add the missing state here and in ${INVENTORY}`,
  );
  assert.deepEqual(
    rowsUnder(GUIDE_SECTION).map((row) => row.state).sort(),
    [...GUIDE_STATES.keys()].sort(),
    `${INVENTORY} section ${GUIDE_SECTION} must list exactly these states`,
  );
});

test("every setup guide state cites the line its own next step is written on", () => {
  const rows = new Map(rowsUnder(GUIDE_SECTION).map((row) => [row.state, row]));
  const wrong = [...GUIDE_STATES].map(([name, status]) => citationProblem(
    rows.get(name), GUIDE_SOURCE_NEEDLES.get(name) || setupGuideState(status).detail,
  ));
  assert.deepEqual(wrong.filter(Boolean), [], `${INVENTORY} section ${GUIDE_SECTION} cites source that does not carry the state`);
});

// --- Every citation in the inventory -------------------------------------------------------------

test("every control name in the inventory is on the line cited beside it", () => {
  const rows = [...inventory.matchAll(/^\| `(.+?)` \| ([^|]+?) \| ((?:`[^`]+`(?:, )?)+) \|$/gm)];
  assert.ok(rows.length > 50, "the terminology tables are missing; the inventory must name every user-facing control");
  const wrong = [];
  for (const [, name, , sources] of rows) {
    for (const [, path, line] of sources.matchAll(CITATION)) {
      const html = path.endsWith(".html");
      const text = lines(path);
      if (renderedOnLine(text[Number(line) - 1], name, { html })) continue;
      const found = text.findIndex((value) => renderedOnLine(value, name, { html })) + 1;
      wrong.push(found
        ? `"${name}" is rendered at ${path}:${found}, not ${path}:${line}`
        : `"${name}" is rendered nowhere in ${path}; the control was renamed or removed`);
    }
  }
  assert.deepEqual(wrong, [], `${INVENTORY} names a control at a line that does not carry it`);
});

test("a citation that only matches an identifier, a longer word, or a comment fails the control check", () => {
  // Each pair is a line that carried a substring match before this guard, and the line that renders the control.
  const wrong = [
    ["Assistant", "    || assistants.find((assistant) => assistant?.id === current?.selectedAssistantId)"],
    ["Course", "function verifiedCourse(current) {"],
    ["Cancel", '    cancelled: "Cancelled", failed: "Did not finish",'],
    ["Remove", "// site, the account, and the name Morrow saved it under. Remove is offered here"],
    ["Remove", "const remove = () => Remove;"],
  ];
  for (const [name, line] of wrong) assert.equal(renderedOnLine(line, name), false, `${JSON.stringify(line)} must not carry ${name}`);
  const rendered = [
    ["Assistant", '    { label: "Assistant", detail: repairRequired ? "Waiting for repair" : "Choose an installed assistant" },'],
    ["Cancel", '<button class="cancel" type="submit">Cancel</button></form>'],
    ["Remove", '      <button class="secondary-button" type="button">${connected ? "Remove" : "Allow Morrow"}</button>'],
    ["Remove connection", '      <button class="secondary-button" type="button">Remove connection</button>'],
    ["Where to get help", "  return { title: `Where to get help`, body };"],
  ];
  for (const [name, line] of rendered) assert.equal(renderedOnLine(line, name), true, `${JSON.stringify(line)} renders ${name}`);
  assert.equal(renderedOnLine('<title>Morrow Bridge setup</title>', "Morrow Bridge setup", { html: true }), true);
  assert.equal(renderedOnLine('    title: "Morrow Bridge",', "Morrow Bridge"), true);
  assert.equal(renderedOnLine('<h1 id="setup-title">Set up Morrow Bridge on this computer</h1>', "Set up Morrow Bridge on this computer", { html: true }), true);
  assert.equal(renderedOnLine('<button aria-label="Remove connection">Remove</button>', "Remove connection", { html: true }), true);
  assert.equal(renderedOnLine('<button data-action="remove-connection">Forget</button>', "Remove connection", { html: true }), false);
});

test("every file and line the inventory cites exists", () => {
  const broken = [];
  for (const [, path, from, to] of inventory.matchAll(CITATION)) {
    if (!existsSync(new URL(path, root))) {
      broken.push(`${path} does not exist`);
      continue;
    }
    const total = lines(path).length;
    const last = Number(to || from);
    if (last > total) broken.push(`${path}:${to ? `${from}-${to}` : from} is past the end of the file (${total} lines)`);
  }
  for (const [, path] of inventory.matchAll(/`([A-Za-z0-9_-]+(?:\/[A-Za-z0-9_.-]+)+\.(?:mjs|cjs|js|ts|html))`/g)) {
    if (!existsSync(new URL(path, root))) broken.push(`${path} does not exist`);
  }
  assert.deepEqual(broken, [], `${INVENTORY} cites source that is not there`);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInThisContext } from "node:vm";

const WORKER_SOURCE = readFileSync(new URL("../../connector/extension/src/service-worker.js", import.meta.url), "utf8");
const VERSION_SOURCE = readFileSync(new URL("../../connector/extension/src/course-site-version.js", import.meta.url), "utf8")
  .replace(/^export /gm, "");

function sliceIncluding(startMarker, endMarker) {
  const start = WORKER_SOURCE.indexOf(startMarker);
  assert.ok(start >= 0, `moved in service-worker.js: ${startMarker}`);
  const end = WORKER_SOURCE.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `moved in service-worker.js: ${endMarker}`);
  return WORKER_SOURCE.slice(start, end + endMarker.length);
}

/**
 * Runs the real version gate with a page probe whose answer the test sets. The pairing version
 * lives on the binding, so a fresh probe is the only way a 5.0 route can pass on an upgraded site.
 */
function gateHarness() {
  const script = [
    "globalThis.__moodleGate = (() => {",
    VERSION_SOURCE,
    "const moodleVersionCache = new Map();",
    "let probeCalls = 0;",
    "let release = '5.0.1 (Build: 20250414)';",
    "async function wakeAnchorTab() { return true; }",
    "function problem(code, message) { return { code, message }; }",
    "const executeMoodleInPage = () => undefined;",
    "globalThis.chrome = { scripting: { executeScript: async () => { probeCalls += 1; return [{ result: { ok: true, profile: {}, release } }]; } } };",
    sliceIncluding("async function moodleVersionForBinding(binding, { fresh = false } = {}) {", "\n}\n"),
    sliceIncluding("async function moodleVersionProblem(binding, operation) {", "\n}\n"),
    "return { moodleVersionProblem, cache: moodleVersionCache, setRelease: (value) => { release = value; }, probeCalls: () => probeCalls };",
    "})();",
  ].join("\n");
  runInThisContext(script, { filename: "service-worker-moodle-version-gate.js" });
  const value = globalThis.__moodleGate;
  delete globalThis.__moodleGate;
  return value;
}

const BINDING = Object.freeze({
  provider: "moodle",
  siteAnchorId: "moodle:acct:g1",
  tabId: 9,
  moodleVersion: Object.freeze({ major: 4, minor: 5, text: "4.5" }),
});

const QBANK = Object.freeze({
  provider: "moodle",
  key: "moodle.form.course.modedit.qbank.read.v1",
  toolName: "moodle_get_qbank_activity",
});

test("a cached 4.5 pairing version re-probes once and lets an upgraded 5.0 site through", async () => {
  const gate = gateHarness();
  const refusal = await gate.moodleVersionProblem(BINDING, QBANK);
  assert.equal(refusal, null);
  assert.equal(gate.probeCalls(), 1, "the cached refusal ran exactly one live probe");
  assert.deepEqual(gate.cache.get(BINDING.siteAnchorId), { major: 5, minor: 0, text: "5.0" });
});

test("a cached 5.0 version runs without a probe", async () => {
  const gate = gateHarness();
  const binding = { ...BINDING, moodleVersion: { major: 5, minor: 2, text: "5.2" } };
  assert.equal(await gate.moodleVersionProblem(binding, QBANK), null);
  assert.equal(gate.probeCalls(), 0);
});

test("a live 4.5 site still refuses with the exact plain message after the re-probe", async () => {
  const gate = gateHarness();
  gate.setRelease("4.5.3 (Build: 20241007)");
  const refusal = await gate.moodleVersionProblem(BINDING, QBANK);
  assert.deepEqual(refusal, {
    code: "moodle_version_requires_five",
    message: "Your Moodle site is version 4.5. This needs Moodle 5.0 or later.",
  });
  assert.equal(gate.probeCalls(), 1);
  assert.deepEqual(gate.cache.get(BINDING.siteAnchorId), { major: 4, minor: 5, text: "4.5" });
});

test("a standard read never probes the site version", async () => {
  const gate = gateHarness();
  const standard = { provider: "moodle", key: "moodle.form.mod.assign.submission.read.v1", toolName: "moodle_get_assignment_submission" };
  assert.equal(await gate.moodleVersionProblem(BINDING, standard), null);
  assert.equal(gate.probeCalls(), 0);
});

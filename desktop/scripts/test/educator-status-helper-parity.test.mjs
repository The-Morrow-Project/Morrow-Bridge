import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const extension = await import("../../connector/extension/src/educator-status.js");
const helperHtml = readFileSync(new URL("../../../morrow-for-muse/helper/index.html", import.meta.url), "utf8");

function loadInlineEducatorStatus() {
  const match = helperHtml.match(/\/\*\s*EDUCATOR_STATUS_START\s*\*\/([\s\S]*?)\/\*\s*EDUCATOR_STATUS_END\s*\*\//);
  assert.ok(match, "expected EDUCATOR_STATUS_START/END block in helper/index.html");
  const script = new vm.Script(`${match[1]}\n;({ EDUCATOR_STATES, educatorStatus });`, {
    filename: "morrow-for-muse/helper/index.html",
  });
  return script.runInNewContext({});
}

const helper = loadInlineEducatorStatus();

const MATRIX = [
  {},
  { writeHalt: true },
  { accountMismatch: true },
  { repairRequired: true },
  { unresolvedCount: 1 },
  { unresolvedCount: 2, repairRequired: true },
  { consentRequired: true },
  { signInRequired: true },
  { reconnectRequired: true },
  { reloadRequired: true },
  { reviewWaiting: true },
  { reviewCount: 3 },
  { reviewWaiting: true, reviewCount: 2, signInRequired: true },
  { connecting: true },
  { checking: true },
  { firstRead: true },
  { paired: true, connected: true, courseVerified: true },
  { paired: true, connected: true, courseVerified: true, courseCount: 4 },
  { paired: true, connected: true, courseVerified: true, courseName: "Algebra II", platformName: "Canvas" },
  { paired: true, connected: true, courseVerified: true, courseName: "Algebra II", accessMode: "plan" },
  { paired: true, connected: true, courseVerified: true, courseCount: 2, platformName: "Moodle", accessMode: "edit" },
  { paired: true, connected: false, courseVerified: true },
];

test("the Muse helper inline educator status map matches the extension map for every state", () => {
  for (const raw of MATRIX) {
    assert.deepEqual(
      { ...helper.educatorStatus(raw) },
      { ...extension.educatorStatus(raw) },
      `state ${JSON.stringify(raw)} drifted between helper/index.html and educator-status.js`,
    );
  }
});

test("the Muse helper inline map exposes the same states and handles non-object input the same way", () => {
  assert.ok(Object.isFrozen(helper.EDUCATOR_STATES));
  assert.deepEqual([...helper.EDUCATOR_STATES], [...extension.EDUCATOR_STATES]);
  for (const raw of [null, undefined, 0, "setup", []]) {
    assert.deepEqual({ ...helper.educatorStatus(raw) }, { ...extension.educatorStatus(raw) });
  }
});

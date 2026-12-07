import assert from "node:assert/strict";
import test from "node:test";

/**
 * The installer carries its own copy of the educator status map, because it
 * builds and ships separately from the Chrome extension. This test keeps the
 * two copies identical in behavior: any change to one without the other fails
 * here. The map is pure, so the same raw state must produce the same record.
 */
const installer = await import("../shared/educator-status.mjs");
const extension = await import("../../connector/extension/src/educator-status.js");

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

test("the installer educator status map matches the extension map for every state", () => {
  for (const raw of MATRIX) {
    assert.deepEqual(
      installer.educatorStatus(raw),
      extension.educatorStatus(raw),
      `state ${JSON.stringify(raw)} drifted between the installer and the extension`,
    );
  }
});

test("both copies expose the same states and handle a non-object input the same way", () => {
  assert.deepEqual(installer.EDUCATOR_STATES, extension.EDUCATOR_STATES);
  for (const raw of [null, undefined, 0, "setup", []]) {
    assert.deepEqual(installer.educatorStatus(raw), extension.educatorStatus(raw));
  }
});

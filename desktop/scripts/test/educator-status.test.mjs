import assert from "node:assert/strict";
import test from "node:test";
import { EDUCATOR_STATES, educatorStatus } from "../../connector/extension/src/educator-status.js";

const SHAPE = ["state", "headline", "detail", "action"];

function assertOneShape(status) {
  assert.deepEqual(Object.keys(status).sort(), [...SHAPE].sort());
  assert.ok(EDUCATOR_STATES.includes(status.state), `${status.state} is not an educator state`);
  for (const field of ["headline", "detail", "action"]) {
    assert.equal(typeof status[field], "string", `${field} must be a string`);
    assert.ok(status[field].trim().length > 0, `${field} must not be empty`);
  }
}

test("ready says Morrow can work, and names the course when it knows one", () => {
  const status = educatorStatus({ paired: true, connected: true, courseVerified: true, courseName: "Biology 101 · Period 3" });
  assertOneShape(status);
  assert.equal(status.state, "ready");
  assert.equal(status.headline, "Ready · Biology 101 · Period 3");
  assert.equal(status.action, "Open course");
});

test("ready counts every verified course when more than one is connected", () => {
  const status = educatorStatus({ paired: true, connected: true, courseVerified: true, courseCount: 3 });
  assert.equal(status.state, "ready");
  assert.equal(status.headline, "Ready. Morrow is working in 3 courses.");
});

test("ready needs a paired Bridge, a connection and a verified course together", () => {
  assert.notEqual(educatorStatus({ paired: true, connected: true }).state, "ready");
  assert.notEqual(educatorStatus({ paired: true, courseVerified: true }).state, "ready");
  assert.notEqual(educatorStatus({ connected: true, courseVerified: true }).state, "ready");
});

test("unresolved changes alone pause Morrow", () => {
  const status = educatorStatus({ unresolvedCount: 3 });
  assertOneShape(status);
  assert.equal(status.state, "paused");
  assert.match(status.detail, /could not be confirmed/);
});

test("a Plan course says Morrow asks before each change", () => {
  const status = educatorStatus({ paired: true, connected: true, courseVerified: true, accessMode: "plan" });
  assert.equal(status.state, "ready");
  assert.equal(status.detail, "Morrow asks before each change.");
});

test("ready states the real mix: all Ask first, all Edit, and mixed", () => {
  const base = { paired: true, connected: true, courseVerified: true, courseCount: 3, platformName: "Canvas" };
  assert.equal(educatorStatus({ ...base, editCourseCount: 0 }).detail, "Morrow asks before each change.");
  assert.equal(educatorStatus({ ...base, editCourseCount: 3 }).detail, "Edit, within your Canvas permissions.");
  assert.equal(educatorStatus({ ...base, editCourseCount: 1 }).detail, "Morrow asks before most changes. 1 course uses Edit without asking.");
  assert.equal(educatorStatus({ ...base, editCourseCount: 2 }).detail, "Morrow asks before most changes. 2 courses use Edit without asking.");
});

test("another profile outranks reconnect and names the takeover action", () => {
  const status = educatorStatus({ otherProfileOwnsConnection: true, reconnectRequired: true, authenticationFailed: true });
  assertOneShape(status);
  assert.equal(status.state, "action");
  assert.equal(status.headline, "Morrow is connected in another Chrome profile.");
  assert.equal(status.detail, "This profile waits. Select Use Morrow in this profile to move the connection here.");
  assert.equal(status.action, "Use Morrow in this profile");
});

test("a reconnect names the Morrow app, not Chrome", () => {
  const status = educatorStatus({ reconnectRequired: true });
  assert.equal(status.detail, "The Morrow app is not connected to Morrow Bridge. Open the Morrow app, then select Reconnect.");
});

test("a Moodle course names Moodle in the ready detail", () => {
  const status = educatorStatus({ paired: true, connected: true, courseVerified: true, platformName: "Moodle" });
  assert.equal(status.state, "ready");
  assert.equal(status.detail, "Edit, within your Moodle permissions.");
});

test("action needed maps each unblocking action to one button", () => {
  const cases = [
    [{ consentRequired: true }, "Agree and continue"],
    [{ signInRequired: true }, "Open course"],
    [{ reconnectRequired: true }, "Reconnect"],
    [{ reloadRequired: true }, "Reload Morrow Bridge"],
  ];
  for (const [raw, action] of cases) {
    const status = educatorStatus(raw);
    assertOneShape(status);
    assert.equal(status.state, "action");
    assert.equal(status.action, action);
  }
});

test("a waiting review is action needed and counts the changes", () => {
  const one = educatorStatus({ reviewWaiting: true });
  assert.equal(one.state, "action");
  assert.equal(one.headline, "Action needed · 1 change to review");
  assert.equal(one.action, "Review change");
  const many = educatorStatus({ reviewCount: 2 });
  assert.equal(many.state, "action");
  assert.equal(many.headline, "Action needed · 2 changes to review");
  assert.equal(many.action, "Review changes");
});

test("working says Morrow is busy and asks for nothing", () => {
  for (const raw of [{ connecting: true }, { checking: true }, { firstRead: true }]) {
    const status = educatorStatus(raw);
    assertOneShape(status);
    assert.equal(status.state, "working");
  }
  assert.equal(educatorStatus({ checking: true }).headline, "Checking your courses.");
});

test("paused stops on purpose and reflects why it stopped", () => {
  const halted = educatorStatus({ writeHalt: true, unresolvedCount: 1 });
  assert.equal(halted.state, "paused");
  assert.equal(halted.headline, "Morrow paused to keep your courses safe.");
  assert.equal(halted.action, "Check again");
  assert.match(halted.detail, /could not be confirmed/);

  const mismatch = educatorStatus({ accountMismatch: true });
  assert.equal(mismatch.state, "paused");
  assert.match(mismatch.detail, /not the one it started with/);

  const repair = educatorStatus({ repairRequired: true });
  assert.equal(repair.state, "paused");
  assert.equal(repair.action, "Repair Morrow");
});

test("a paused state outranks an action, and an action outranks working", () => {
  assert.equal(educatorStatus({ writeHalt: true, consentRequired: true }).state, "paused");
  assert.equal(educatorStatus({ consentRequired: true, checking: true }).state, "action");
  assert.equal(educatorStatus({ checking: true, paired: true, connected: true, courseVerified: true }).state, "working");
});

test("an unknown or empty state offers the one action that starts setup", () => {
  for (const raw of [undefined, null, {}, { unknownField: true }]) {
    const status = educatorStatus(raw);
    assertOneShape(status);
    assert.equal(status.state, "action");
    assert.equal(status.headline, "Set up Morrow.");
    assert.equal(status.action, "Start setup");
  }
});

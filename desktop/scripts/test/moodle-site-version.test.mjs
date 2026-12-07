import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  moodleFiveOnlyOperation,
  moodleSiteVersion,
  moodleVersionRefusal,
} from "../../connector/extension/src/course-site-version.js";

const root = new URL("../../", import.meta.url);

const standardRead = Object.freeze({
  provider: "moodle",
  key: "moodle.form.mod.assign.submission.read.v1",
  toolName: "moodle_get_assignment_submission",
});

const standardWrite = Object.freeze({
  provider: "moodle",
  key: "moodle.form.mod.forum.discussion.create.write.v1",
  toolName: "moodle_create_forum_discussion",
});

const qbank = Object.freeze({
  provider: "moodle",
  key: "moodle.form.course.modedit.qbank.read.v1",
  toolName: "moodle_get_qbank_activity",
});

const subsection = Object.freeze({
  provider: "moodle",
  key: "moodle.state.subsection.read.v1",
  toolName: "moodle_get_subsection",
});

const overview = Object.freeze({
  provider: "moodle",
  key: "moodle.form.choice.response_summary.read.v1",
  toolName: "moodle_get_choice_response_summary",
});

const databaseFieldWrite = Object.freeze({
  provider: "moodle",
  key: "moodle.form.data.field.write.v1",
  toolName: "moodle_update_database_field",
});

const databaseFieldCreate = Object.freeze({
  provider: "moodle",
  key: "moodle.form.data.field.create.write.v1",
  toolName: "moodle_create_database_field",
});

test("Moodle release strings and numeric version controls name the same major and minor", () => {
  assert.deepEqual(moodleSiteVersion("4.5.3 (Build: 20241007)"), { major: 4, minor: 5, text: "4.5" });
  assert.deepEqual(moodleSiteVersion("5.2.2+"), { major: 5, minor: 2, text: "5.2" });
  assert.deepEqual(moodleSiteVersion("Moodle 5.0"), { major: 5, minor: 0, text: "5.0" });
  assert.deepEqual(moodleSiteVersion(2024100700), { major: 4, minor: 5, text: "4.5" });
  assert.deepEqual(moodleSiteVersion(2025041400), { major: 5, minor: 0, text: "5.0" });
  assert.equal(moodleSiteVersion("not a release"), null);
  assert.equal(moodleSiteVersion(null), null);
});

test("only the 5.0-only routes are marked with the 5.0 floor", () => {
  assert.equal(moodleFiveOnlyOperation(qbank), true);
  assert.equal(moodleFiveOnlyOperation(subsection), true);
  assert.equal(moodleFiveOnlyOperation(overview), true);
  assert.equal(moodleFiveOnlyOperation(databaseFieldWrite), true);
  assert.equal(moodleFiveOnlyOperation(databaseFieldCreate), true);
  assert.equal(moodleFiveOnlyOperation(standardRead), false);
  assert.equal(moodleFiveOnlyOperation(standardWrite), false);
  assert.equal(moodleFiveOnlyOperation({ provider: "canvas", key: "moodle.form.course.modedit.qbank.read.v1", toolName: "moodle_get_qbank_activity" }), false);
});

test("Moodle 4.5 allows standard reads and actions and refuses 5.0-only routes with the exact plain message", () => {
  const version = moodleSiteVersion("4.5.3 (Build: 20241007)");
  assert.equal(moodleVersionRefusal(standardRead, version), null);
  assert.equal(moodleVersionRefusal(standardWrite, version), null);
  const message = "Your Moodle site is version 4.5. This needs Moodle 5.0 or later.";
  assert.equal(moodleVersionRefusal(qbank, version), message);
  assert.equal(moodleVersionRefusal(subsection, version), message);
  assert.equal(moodleVersionRefusal(overview, version), message);
  assert.equal(moodleVersionRefusal(databaseFieldWrite, version), message);
  assert.equal(moodleVersionRefusal(databaseFieldCreate, version), message);
});

test("Moodle 5.2 runs every route, including the 5.0-only routes", () => {
  const version = moodleSiteVersion("5.2.2 (Build: 20260420)");
  for (const operation of [standardRead, standardWrite, qbank, subsection, overview, databaseFieldWrite, databaseFieldCreate]) {
    assert.equal(moodleVersionRefusal(operation, version), null);
  }
});

test("an unread version never refuses a route Morrow cannot prove is too old", () => {
  assert.equal(moodleVersionRefusal(qbank, null), null);
  assert.equal(moodleVersionRefusal(qbank, {}), null);
});

test("the worker refuses a 5.0-only route before it injects, through the shared gate", async () => {
  const worker = await readFile(new URL("connector/extension/src/service-worker.js", root), "utf8");
  assert.match(worker, /const versionFailure = await moodleVersionProblem\(binding, operation\);/);
  assert.match(worker, /if \(versionFailure\) return \{ failure: versionFailure \};/);
  assert.match(worker, /moodleSiteVersion\(moodle\?\.result\?\.release\)/);
});

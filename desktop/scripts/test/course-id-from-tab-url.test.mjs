import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInThisContext } from "node:vm";

/**
 * The active-tab matcher's course-id reader. A Moodle activity page names its activity in `?id=`,
 * not its course, so only the course page's `id` counts as a course id; every other Moodle page
 * names its course in `?course=`. This runs the real service-worker source, isolated from Chrome.
 */
const WORKER_SOURCE = readFileSync(new URL("../../connector/extension/src/service-worker.js", import.meta.url), "utf8");

function sourceBetween(startMarker, endMarker) {
  const start = WORKER_SOURCE.indexOf(startMarker);
  assert.ok(start >= 0, `moved in service-worker.js: ${startMarker}`);
  const end = WORKER_SOURCE.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `moved in service-worker.js: ${endMarker}`);
  return WORKER_SOURCE.slice(start, end + endMarker.length);
}

const COURSE_ID_SOURCE = sourceBetween("function courseIdFromTabUrl(url, provider) {", "\n}\n");
const courseIdFromTabUrl = runInThisContext(`(() => { ${COURSE_ID_SOURCE}; return courseIdFromTabUrl; })()`);

test("a Canvas tab names its course in the path", () => {
  assert.equal(courseIdFromTabUrl("https://canvas.example.edu/courses/42", "canvas"), "42");
  assert.equal(courseIdFromTabUrl("https://canvas.example.edu/courses/42/modules", "canvas"), "42");
  assert.equal(courseIdFromTabUrl("https://canvas.example.edu/courses/42/pages/home?x=1", "canvas"), "42");
  assert.equal(courseIdFromTabUrl("https://canvas.example.edu/courses", "canvas"), "");
  assert.equal(courseIdFromTabUrl("https://canvas.example.edu/dashboard", "canvas"), "");
});

test("only a Moodle course page reads ?id= as a course id", () => {
  assert.equal(courseIdFromTabUrl("https://moodle.example.edu/course/view.php?id=123", "moodle"), "123");
  assert.equal(courseIdFromTabUrl("https://moodle.example.edu/moodle/course/view.php?id=456&section=2", "moodle"), "456");
  assert.equal(courseIdFromTabUrl("https://moodle.example.edu/course/view.php", "moodle"), "");
});

test("a Moodle activity page never reads its activity ?id= as a course id", () => {
  assert.equal(courseIdFromTabUrl("https://moodle.example.edu/mod/forum/view.php?id=900", "moodle"), "");
  assert.equal(courseIdFromTabUrl("https://moodle.example.edu/mod/quiz/view.php?id=901", "moodle"), "");
  assert.equal(courseIdFromTabUrl("https://moodle.example.edu/mod/forum/view.php?id=900&course=123", "moodle"), "123");
  assert.equal(courseIdFromTabUrl("https://moodle.example.edu/course/section.php?id=1&course=124", "moodle"), "124");
  assert.equal(courseIdFromTabUrl("https://moodle.example.edu/my/", "moodle"), "");
});

test("an unparseable address names no course", () => {
  assert.equal(courseIdFromTabUrl("not a url", "canvas"), "");
  assert.equal(courseIdFromTabUrl("not a url", "moodle"), "");
});

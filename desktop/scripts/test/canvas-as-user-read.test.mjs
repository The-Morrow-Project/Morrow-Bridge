import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const CONTENT_SOURCE = readFileSync(new URL("../../connector/extension/src/canvas-content.js", import.meta.url), "utf8");

/** Pulls one top-level function declaration out of the classic content script and evaluates it. */
function sliceFunction(name) {
  const start = CONTENT_SOURCE.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} is missing from canvas-content.js`);
  const open = CONTENT_SOURCE.indexOf("{", start);
  let depth = 0;
  for (let index = open; index < CONTENT_SOURCE.length; index += 1) {
    const character = CONTENT_SOURCE[index];
    if (character === "{") depth += 1;
    else if (character === "}") {
      depth -= 1;
      if (depth === 0) return CONTENT_SOURCE.slice(start, index + 1);
    }
  }
  throw new Error(`${name} has no closing brace`);
}

const applyCanvasAsUserIdReadControl = new Function(`${sliceFunction("applyCanvasAsUserIdReadControl")}; return applyCanvasAsUserIdReadControl;`)();

const PAGE_READ = { readOnly: true, toolName: "canvas_show_page_courses" };
const PAGE_URL = new URL("https://school.instructure.com/api/v1/courses/42/pages/welcome");
const AS_USER_ARGUMENT = { morrow_as_user_id: "517" };

test("a write never accepts the as_user_id read control", () => {
  assert.throws(
    () => applyCanvasAsUserIdReadControl({ ...PAGE_READ, readOnly: false }, PAGE_URL, AS_USER_ARGUMENT, "517"),
    (error) => error.message === "canvas_as_user_id_refused",
  );
});

test("a read of any route other than the Page read refuses the control", () => {
  assert.throws(
    () => applyCanvasAsUserIdReadControl({ readOnly: true, toolName: "canvas_list_pages_courses" }, PAGE_URL, AS_USER_ARGUMENT, "517"),
    (error) => error.message === "canvas_as_user_id_refused",
  );
});

test("a non-decimal or non-test-student id is refused", () => {
  for (const supplied of ["0", "07", "-1", "1e3", "student"]) {
    assert.throws(
      () => applyCanvasAsUserIdReadControl(PAGE_READ, PAGE_URL, { morrow_as_user_id: supplied }, "517"),
      (error) => error.message === "canvas_as_user_id_refused",
      supplied,
    );
  }
  assert.throws(
    () => applyCanvasAsUserIdReadControl(PAGE_READ, PAGE_URL, AS_USER_ARGUMENT, "518"),
    (error) => error.message === "canvas_as_user_id_refused",
  );
  assert.throws(
    () => applyCanvasAsUserIdReadControl(PAGE_READ, PAGE_URL, AS_USER_ARGUMENT, undefined),
    (error) => error.message === "canvas_as_user_id_refused",
  );
});

test("the verified test student id is the only id attached to the read", () => {
  const next = applyCanvasAsUserIdReadControl(PAGE_READ, PAGE_URL, AS_USER_ARGUMENT, "517");
  assert.equal(next.searchParams.get("as_user_id"), "517");
  assert.equal(next.pathname, PAGE_URL.pathname);
  const untouched = applyCanvasAsUserIdReadControl(PAGE_READ, PAGE_URL, {}, "517");
  assert.equal(untouched.searchParams.has("as_user_id"), false);
});

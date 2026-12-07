#!/usr/bin/env node
import assert from "node:assert/strict";
import test from "node:test";
import { findCourseCopies, courseCopiesHint, extractHtmlUrls, needleMatches } from "../../packages/mcp-server/dist/course-find-copies.js";

const COURSE = "42";
const OLD = "https://school.example.test/cdc/old-unit";
const NEW = "https://school.example.test/cdc/new-unit";

function pageResult(data) {
  return {
    structuredContent: {
      schema: "morrow.canvas-connector.result.v1",
      ok: true,
      commandKind: "invoke_read",
      result: { ok: true, sent: true, truncated: false, data },
    },
  };
}

function fakeRuntime(reads) {
  const names = Object.keys(reads);
  const call = (name, args, options) => {
    const read = reads[name];
    if (read === undefined) throw new Error(`unexpected read ${name}`);
    return read(args, options);
  };
  return {
    searchCatalog: ({ query }) => ({ tools: names.includes(query) ? [{
      publicName: query,
      upstreamName: query,
      upstreamId: "canvas:school:42",
      annotations: { readOnlyHint: true },
    }] : [] }),
    capabilityGet: () => ({ descriptor: { route: { backend: "canvas-connector" } } }),
    callSourceOwned: async (name, args, options) => {
      const value = await call(name, args, options);
      return value && value.structuredContent ? value : pageResult(value);
    },
    resultPage: () => { throw new Error("no saved result"); },
  };
}

const FORBIDDEN_LOCATION_KEYS = ["text", "body", "url", "html"];

/** The result schema rule: a location may name an item and a count, never its content. */
function assertNoLocationText(result) {
  for (const location of result.locations) {
    for (const key of FORBIDDEN_LOCATION_KEYS) {
      assert.equal(Object.hasOwn(location, key), false, `location leaked ${key}`);
    }
  }
}

function baseCourse(extra = {}) {
  return { id: COURSE, name: "Biology 101", syllabus_body: "<p>Read the syllabus.</p>", ...extra };
}

function standardReads(overrides = {}) {
  return {
    canvas_get_single_course_courses: () => baseCourse(),
    canvas_list_pages_courses: () => [
      { url: "week-1", title: "Week 1", body: `<p><a href="${OLD}">Unit</a></p>` },
      { url: "week-2", title: "Week 2", body: "<p>No link here.</p>" },
    ],
    canvas_list_assignments_assignments: () => [{ id: "301", name: "Lab", description: `<p><a href="${OLD}">Lab</a></p>` }],
    canvas_list_discussion_topics_courses: () => [{ id: "401", title: "Talk", message: `<p><a href="${OLD}">Link</a></p>` }],
    canvas_list_quizzes_in_course: () => [{ id: "501", title: "Quiz", description: `<p><a href="${OLD}">Quiz</a></p>` }],
    canvas_list_modules: () => [{ id: "601", items: [{ id: "701", type: "ExternalUrl", title: "Reading", external_url: OLD }] }],
    ...overrides,
  };
}

test("URL normalization keeps the exact entity-unescape and scheme-ignore rule", () => {
  assert.deepEqual(
    extractHtmlUrls(`<a href="${OLD}&amp;x=1">a</a><img src="${OLD}"><a href="mailto:a@b.test">m</a><a href="#top">t</a>`),
    [`${OLD}&x=1`, OLD],
  );
  assert.equal(needleMatches(`<p>${OLD}</p>`, OLD, "url"), 0);
  assert.equal(needleMatches(`<a href="${OLD}">x</a>`, OLD, "url"), 1);
});

test("a link inside an iframe, script, or style is never a copy", () => {
  assert.equal(needleMatches(`<iframe src="${OLD}"></iframe>`, OLD, "url"), 0);
  assert.equal(needleMatches(`<script>var u = "${OLD}";</script>`, OLD, "url"), 0);
  assert.equal(needleMatches(`<style>.a{background:url(${OLD})}</style>`, OLD, "url"), 0);
});

test("text matching uses whole words in visible text only", () => {
  assert.equal(needleMatches("<p>Cell transport works.</p>", "Cell transport", "text"), 1);
  assert.equal(needleMatches("<p>Cell transporters work.</p>", "Cell transport", "text"), 0);
  assert.equal(needleMatches(`<script>Cell transport</script><p>other</p>`, "Cell transport", "text"), 0);
});

test("finds copies across pages, assignments, discussions, quizzes, and a module item", async () => {
  const runtime = fakeRuntime(standardReads());
  const result = await findCourseCopies(runtime, {
    source_binding_id: "canvas:school:42",
    course_id: COURSE,
    needle_kind: "url",
    needle: OLD,
  });
  assert.equal(result.schema, "morrow.course-copies.v1");
  assert.equal(result.complete, true);
  assert.deepEqual(result.locations.map((entry) => entry.kind), ["page", "assignment", "discussion", "quiz", "module_item"]);
  assert.equal(result.locations.filter((entry) => entry.kind === "module_item")[0].module_id, "601");
  assert.deepEqual(result.unscanned, ["announcements", "classic_quiz_questions", "new_quiz_items"]);
  assertNoLocationText(result);
});

test("the hint carries a count and a digest, never a location body", async () => {
  const runtime = fakeRuntime(standardReads());
  const result = await findCourseCopies(runtime, {
    source_binding_id: "canvas:school:42", course_id: COURSE, needle_kind: "url", needle: OLD,
  });
  const hint = courseCopiesHint(result);
  assert.equal(hint.searched, true);
  assert.equal(hint.count, 5);
  assert.match(hint.preview_digest, /^[0-9a-f]{64}$/);
  assert.equal(Object.hasOwn(hint, "locations"), false);
});

test("a seeded body key fails the no-text rule", () => {
  assert.throws(
    () => assertNoLocationText({ locations: [{ kind: "page", id: "week-1", title: "Week 1", count: 1, body: "leak" }] }),
    /location leaked body/,
  );
});

test("pages past one hundred are resumed through the continuation token", async () => {
  const rows = Array.from({ length: 120 }, (_, index) => ({
    url: `page-${index + 1}`,
    title: `Page ${index + 1}`,
    body: index === 116 ? `<p><a href="${OLD}">Unit</a></p>` : "<p>plain</p>",
  }));
  const chunks = [rows.slice(0, 50), rows.slice(50, 100), rows.slice(100)];
  const runtime = fakeRuntime(standardReads({
    canvas_list_pages_courses: (args) => {
      const resume = args?._morrow?.list_resume?.next_page;
      const index = resume === undefined ? 0 : Number(resume.slice(8));
      const chunk = chunks[index];
      return {
        structuredContent: {
          schema: "morrow.canvas-connector.result.v1",
          ok: true,
          commandKind: "invoke_read",
          result: {
            ok: true,
            sent: true,
            truncated: index < chunks.length - 1,
            ...(index < chunks.length - 1 ? { morrow_next_page: `continue${index + 1}` } : {}),
            data: chunk,
          },
        },
      };
    },
  }));
  const result = await findCourseCopies(runtime, {
    source_binding_id: "canvas:school:42", course_id: COURSE, needle_kind: "url", needle: OLD,
  });
  assert.equal(result.complete, true);
  assert.deepEqual(result.locations.filter((entry) => entry.kind === "page").map((entry) => entry.id), ["page-117"]);
});

test("one unread collection never aborts the scan and never claims completeness", async () => {
  const runtime = fakeRuntime(standardReads({
    canvas_list_assignments_assignments: () => { throw new Error("unavailable"); },
  }));
  const result = await findCourseCopies(runtime, {
    source_binding_id: "canvas:school:42", course_id: COURSE, needle_kind: "url", needle: OLD,
  });
  assert.equal(result.complete, false);
  assert.equal(result.reason, "unread_collections");
  assert.deepEqual(result.unread, ["assignments"]);
  assert.equal(result.scanned.includes("pages"), true);
  assert.equal(result.locations.some((entry) => entry.kind === "page"), true);
});

test("a deadline stop returns complete false and names the reason", async () => {
  const runtime = fakeRuntime(standardReads());
  const result = await findCourseCopies(runtime, {
    source_binding_id: "canvas:school:42", course_id: COURSE, needle_kind: "url", needle: OLD,
  }, { deadlineAt: Date.now() - 1 });
  assert.equal(result.complete, false);
  assert.equal(result.reason, "deadline_reached");
  assert.equal(result.scanned.includes("pages"), false);
  assert.deepEqual(courseCopiesHint(result), {
    searched: false,
    reason: "deadline_reached",
    complete: false,
  });
});

test("an AbortSignal timeout stops subsequent reads and never claims no copies", async () => {
  let assignmentsCalled = false;
  const runtime = fakeRuntime(standardReads({
    canvas_list_pages_courses: (_args, options) => new Promise((_resolve, reject) => {
      options?.signal?.addEventListener("abort", () => reject(options.signal.reason), { once: true });
    }),
    canvas_list_assignments_assignments: () => {
      assignmentsCalled = true;
      return [];
    },
  }));
  // AbortSignal.timeout() does not hold the event loop open, and the pending read never settles on its
  // own, so a referenced timer drives the abort to keep the test from ending before the signal fires.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException("The operation timed out.", "TimeoutError")), 25);
  let result;
  try {
    result = await findCourseCopies(runtime, {
      source_binding_id: "canvas:school:42", course_id: COURSE, needle_kind: "url", needle: OLD,
    }, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
  assert.equal(assignmentsCalled, false);
  assert.equal(result.complete, false);
  assert.equal(result.reason, "deadline_reached");
  assert.deepEqual(result.unread, ["pages", "assignments", "discussions", "quizzes", "modules"]);
  assert.deepEqual(courseCopiesHint(result), {
    searched: false,
    reason: "deadline_reached",
    complete: false,
  });
});

test("an incomplete zero-match hint never claims searched true count 0", async () => {
  const runtime = fakeRuntime(standardReads({
    canvas_list_pages_courses: () => { throw new Error("unavailable"); },
  }));
  const result = await findCourseCopies(runtime, {
    source_binding_id: "canvas:school:42", course_id: COURSE, needle_kind: "url", needle: NEW,
  });
  assert.equal(result.complete, false);
  assert.equal(result.reason, "unread_collections");
  assert.deepEqual(courseCopiesHint(result), {
    searched: false,
    reason: "unread_collections",
    complete: false,
  });
});

test("the edited item is excluded by kind and id", async () => {
  const runtime = fakeRuntime(standardReads());
  const result = await findCourseCopies(runtime, {
    source_binding_id: "canvas:school:42", course_id: COURSE, needle_kind: "url", needle: OLD,
  }, { exclude: { kind: "page", id: "week-1" } });
  assert.equal(result.locations.some((entry) => entry.kind === "page"), false);
  assert.equal(result.locations.some((entry) => entry.kind === "assignment"), true);
});

test("no scheme or trailing-slash normalization is claimed", async () => {
  const runtime = fakeRuntime(standardReads());
  for (const needle of [`${OLD}/`, OLD.replace("https:", "http:")]) {
    const result = await findCourseCopies(runtime, {
      source_binding_id: "canvas:school:42", course_id: COURSE, needle_kind: "url", needle,
    });
    assert.deepEqual(result.locations, []);
  }
});

test("a new URL is not reported as an old one", async () => {
  const runtime = fakeRuntime(standardReads());
  const result = await findCourseCopies(runtime, {
    source_binding_id: "canvas:school:42", course_id: COURSE, needle_kind: "url", needle: NEW,
  });
  assert.equal(result.complete, true);
  assert.deepEqual(result.locations, []);
});

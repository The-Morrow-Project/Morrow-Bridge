import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInThisContext } from "node:vm";
import {
  canvasNewQuizHotSpotVerification,
  executeCanvasHotSpotMediaInitIsolated,
  executeCanvasNewQuizHotSpotInPage,
  unsignedHotSpotImageUrl,
} from "../../connector/extension/src/canvas-new-quiz-hot-spot.js";
import { canvasUploadUrlShape } from "../../connector/extension/src/canvas-file-transfer.js";
import { stableJson } from "../../connector/extension/src/catalog-compatibility.js";
import { canvasWriteOutcomeUncertain } from "../../connector/extension/src/canvas-write-outcome.js";

const ORIGIN = "https://school.instructure.com";
const COURSE_ID = "2";
const QUIZ_ID = "77";
const PRINCIPAL_ID = "7";
const SIGNED_UPLOAD_URL = "https://school.instructure.com/media/cell.png?X-Amz-Signature=deadbeefsecret&X-Amz-Expires=600";
const UNSIGNED_UPLOAD_URL = "https://school.instructure.com/media/cell.png";
const INST_FS_UPLOAD_URL = "https://inst-fs-iad-prod.inscloudgate.net/files/cell.png?token=opaque";
const S3_UPLOAD_URL = "https://instructure-uploads.s3.amazonaws.com/upload?X-Amz-Signature=opaque";
const ATTACKER_UPLOAD_URL = "https://attacker.example/media/cell.png?X-Amz-Signature=deadbeef";
const QUIZ_PATH = `/api/quiz/v1/courses/${COURSE_ID}/quizzes/${QUIZ_ID}`;

const SAVED = [
  { id: "11", position: 1, entry_type: "Item" },
  { id: "12", position: 2, entry_type: "Item" },
];

const TEMPLATE = {
  entry_type: "Item",
  points_possible: 3,
  position: 3,
  entry: {
    title: "Label the mitochondrion",
    item_body: "<p>Select the mitochondrion.</p>",
    calculator_type: "none",
    interaction_type_slug: "hot-spot",
    interaction_data: {},
    scoring_algorithm: "HotSpot",
    scoring_data: { value: { type: "oval", coordinates: [{ x: 0.2, y: 0.2 }, { x: 0.4, y: 0.4 }] } },
    properties: {},
    feedback: { correct: "Correct.", incorrect: "Try again.", neutral: "Select one region." },
  },
};

/** The exact serialization connector/extension/src/canvas-content.js digests. */
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
  return JSON.stringify(value === undefined ? null : value);
}

function digest(value) {
  return createHash("sha256").update(stable(value)).digest("hex");
}

function response(url, body, { status = 200, headers = {} } = {}) {
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: new Headers(headers),
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    }),
  };
}

/**
 * Runs the injected executor the way Chrome runs it: as a plain function over
 * the page globals, with one recorded fetch.
 */
async function runInPage(input, routes) {
  const keys = ["location", "document", "fetch"];
  const saved = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const requests = [];
  const values = {
    location: { origin: ORIGIN },
    document: { cookie: "_csrf_token=csrf-value; other=1" },
    fetch: async (target, options = {}) => {
      const url = new URL(String(target?.href ?? target), ORIGIN);
      const method = options.method || "GET";
      requests.push({ pathname: url.pathname, search: url.search, method, body: options.body });
      return routes(url, method, options);
    },
  };
  try {
    for (const [key, value] of Object.entries(values)) {
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    return { result: await executeCanvasNewQuizHotSpotInPage(input), requests };
  } finally {
    for (const key of keys) {
      const descriptor = saved.get(key);
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

function routes({ items = SAVED, created = { id: "13" }, saved: savedItem, createdPosition = items.length + 1, createStatus = 200, uploadUrlBody = { url: SIGNED_UPLOAD_URL }, after: savedAfter } = {}) {
  const readback = savedItem === undefined
    ? {
        id: "13", ...TEMPLATE,
        entry: { ...TEMPLATE.entry, interaction_data: { ...TEMPLATE.entry.interaction_data, image_url: UNSIGNED_UPLOAD_URL } },
      }
    : savedItem;
  const after = savedAfter ?? [...items, { id: "13", position: createdPosition, entry_type: "Item" }];
  let listReads = 0;
  return (url, method) => {
    const href = url.pathname;
    if (href === "/api/v1/users/self/profile") return response(url.href, { id: PRINCIPAL_ID });
    if (href === `/api/v1/courses/${COURSE_ID}`) return response(url.href, { id: COURSE_ID });
    if (href === QUIZ_PATH) return response(url.href, { id: QUIZ_ID });
    if (href === `${QUIZ_PATH}/items` && method === "GET") {
      listReads += 1;
      return response(url.href, listReads === 1 ? items : after);
    }
    if (href === `${QUIZ_PATH}/items/media_upload_url`) return response(url.href, uploadUrlBody);
    if (href === `${QUIZ_PATH}/items` && method === "POST") {
      return response(url.href, created, { status: createStatus });
    }
    if (href === `${QUIZ_PATH}/items/13`) return response(url.href, readback);
    // Canvas answers a course, quiz or item this person cannot reach the same way.
    return response(url.href, { errors: [{ message: "not found" }] }, { status: 404 });
  };
}

function baseInput(overrides = {}) {
  return {
    binding: { origin: ORIGIN, courseId: COURSE_ID, principalId: PRINCIPAL_ID },
    assignmentId: QUIZ_ID,
    beforeItemsSha256: digest(SAVED),
    ...overrides,
  };
}

function completeInput(overrides = {}) {
  return baseInput({
    mode: "complete",
    upload_url: SIGNED_UPLOAD_URL,
    item: TEMPLATE,
    payloadSha256: digest(TEMPLATE),
    expiresAt: Date.now() + 60_000,
    ...overrides,
  });
}

test("the unsigned image URL drops the signature and refuses anything but https", () => {
  assert.equal(unsignedHotSpotImageUrl(SIGNED_UPLOAD_URL), UNSIGNED_UPLOAD_URL);
  assert.equal(unsignedHotSpotImageUrl(`${SIGNED_UPLOAD_URL}#fragment`), UNSIGNED_UPLOAD_URL);
  for (const value of [
    "http://uploads.example.net/media/cell.png?sig=1",
    "https://user:secret@uploads.example.net/media/cell.png?sig=1",
    "ftp://uploads.example.net/cell.png",
    "not a url",
    "",
    undefined,
    null,
    42,
  ]) {
    assert.throws(() => unsignedHotSpotImageUrl(value), /canvas_hot_spot_upload_url_refused/, String(value));
  }
});

async function runMediaInit(input, { pageOrigin = ORIGIN, body = { url: INST_FS_UPLOAD_URL }, status = 200 } = {}) {
  const keys = ["location", "fetch"];
  const saved = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const requests = [];
  try {
    Object.defineProperty(globalThis, "location", { configurable: true, writable: true, value: { origin: pageOrigin } });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true, writable: true,
      value: async (target, options = {}) => {
        requests.push({
          href: String(target?.href ?? target),
          method: options.method || "GET",
          redirect: options.redirect,
          credentials: options.credentials,
        });
        const encoded = new TextEncoder().encode(JSON.stringify(body));
        return {
          ok: status >= 200 && status < 300,
          status,
          redirected: false,
          url: String(target?.href ?? target),
          body: {
            getReader() {
              let sent = false;
              return {
                async read() {
                  if (sent) return { done: true, value: undefined };
                  sent = true;
                  return { done: false, value: encoded };
                },
                cancel() {},
              };
            },
            cancel() {},
          },
        };
      },
    });
    return { result: await executeCanvasHotSpotMediaInitIsolated(input), requests };
  } finally {
    for (const key of keys) {
      const descriptor = saved.get(key);
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

test("the isolated media init reads the upload URL from the bound Canvas or quiz host", async () => {
  const input = {
    origin: ORIGIN,
    courseId: COURSE_ID,
    assignmentId: QUIZ_ID,
    expiresAt: Date.now() + 60_000,
  };
  const canvas = await runMediaInit(input);
  assert.equal(canvas.result.ok, true);
  assert.equal(canvas.result.upload_url, INST_FS_UPLOAD_URL);
  assert.equal(canvas.requests.length, 1);
  assert.equal(canvas.requests[0].href, `${ORIGIN}${QUIZ_PATH}/items/media_upload_url`);
  assert.equal(canvas.requests[0].redirect, "error");
  assert.equal(canvas.requests[0].credentials, "include");

  const quizOrigin = "https://school.quiz-lti-prod.instructure.com";
  const quiz = await runMediaInit({ ...input, origin: quizOrigin });
  assert.equal(quiz.result.ok, true, JSON.stringify(quiz.result));
  assert.equal(quiz.requests[0].href, `${quizOrigin}${QUIZ_PATH}/items/media_upload_url`);

  const attacker = await runMediaInit({ ...input, origin: "https://attacker.example" });
  assert.equal(attacker.result.ok, false);
  assert.equal(attacker.result.error, "canvas_hot_spot_upload_url_refused");
  assert.deepEqual(attacker.requests, []);
});

test("initialize proves the binding and the saved list without naming an upload host", async () => {
  const { result, requests } = await runInPage(baseInput({ mode: "initialize" }), routes());
  assert.equal(result.ok, true);
  assert.equal(result.sent, false);
  assert.equal(result.data.item_count, SAVED.length);
  assert.equal(Object.hasOwn(result.data, "upload_url"), false);
  assert.equal(requests.some((entry) => entry.pathname.endsWith("/media_upload_url")), false);
  assert.equal(executeCanvasNewQuizHotSpotInPage.toString().includes("media_upload_url"), false);
  assert.deepEqual(requests.filter((entry) => entry.method !== "GET"), []);
});

test("membership follows a same-address next page and refuses a steered one", async () => {
  const paged = (link) => {
    const inner = routes();
    let listReads = 0;
    return (url, method) => {
      if (url.pathname === `${QUIZ_PATH}/items` && method === "GET") {
        listReads += 1;
        if (listReads === 1) return response(url.href, [SAVED[0]], { headers: link ? { Link: link } : {} });
        return response(url.href, [SAVED[1]]);
      }
      return inner(url, method);
    };
  };
  const next = (query, path = `${QUIZ_PATH}/items`) => `<${ORIGIN}${path}?${query}>; rel="next"`;
  const initialize = baseInput({ mode: "initialize" });
  const followed = await runInPage(initialize, paged(next("per_page=100&page=2")));
  assert.equal(followed.result.ok, true, JSON.stringify(followed.result));
  assert.equal(followed.result.data.item_count, SAVED.length);
  assert.deepEqual(
    followed.requests.filter((entry) => entry.pathname === `${QUIZ_PATH}/items`).map((entry) => entry.search),
    ["?per_page=100", "?per_page=100&page=2"],
  );
  for (const [label, link] of [
    ["another path", next("per_page=100&page=2", `${QUIZ_PATH}/items_evil`)],
    ["another quiz", next("per_page=100&page=2", `/api/quiz/v1/courses/${COURSE_ID}/quizzes/78/items`)],
    ["a widening query", next("per_page=100&page=2&entry_type=Item")],
    ["a missing page cursor", next("per_page=100")],
    ["an inflated page size", next("per_page=500&page=2")],
    ["a repeated cursor", next("per_page=100&page=2&page=3")],
    ["a fragment", `<${ORIGIN}${QUIZ_PATH}/items?per_page=100&page=2#top>; rel="next"`],
    ["another origin", `<https://canvas.evil.test${QUIZ_PATH}/items?per_page=100&page=2>; rel="next"`],
  ]) {
    const { result, requests } = await runInPage(initialize, paged(link));
    assert.equal(result.ok, false, label);
    assert.equal(result.sent, false, label);
    assert.equal(result.error, "canvas_hot_spot_item_list_incomplete", label);
    assert.equal(requests.some((entry) => entry.pathname.endsWith("/media_upload_url")), false, label);
  }
});

test("initialize refuses a saved question list that changed after review", async () => {
  const { result, requests } = await runInPage(
    baseInput({ mode: "initialize", beforeItemsSha256: digest([...SAVED, { id: "14", position: 3, entry_type: "Item" }]) }),
    routes(),
  );
  assert.equal(result.ok, false);
  assert.equal(result.sent, false);
  assert.equal(result.outcomeUnknown, false);
  assert.equal(result.error, "canvas_hot_spot_item_list_stale");
  // The upload URL is never even requested for a stale list.
  assert.equal(requests.some((entry) => entry.pathname.endsWith("/media_upload_url")), false);
});

test("complete creates the question once with the unsigned URL and verifies both readbacks", async () => {
  const { result, requests } = await runInPage(completeInput(), routes());
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.sent, true);
  assert.equal(result.outcomeUnknown, false);
  assert.equal(result.verification.status, "verified");
  assert.equal(result.data.item_id, "13");
  assert.equal(result.data.image_url, UNSIGNED_UPLOAD_URL);

  const posts = requests.filter((entry) => entry.method === "POST");
  assert.equal(posts.length, 1, "exactly one create is sent");
  const sent = JSON.parse(posts[0].body);
  assert.equal(sent.item.entry.interaction_data.image_url, UNSIGNED_UPLOAD_URL);
  // The signature never reaches Canvas in the create, and never reaches the result.
  assert.equal(posts[0].body.includes("X-Amz-Signature"), false);
  assert.equal(JSON.stringify(result).includes("X-Amz-Signature"), false);
  assert.equal(JSON.stringify(result).includes("?"), false);
  // The created item is reread, and so is the complete saved list.
  assert.equal(requests.filter((entry) => entry.pathname === `${QUIZ_PATH}/items/13`).length, 1);
  assert.equal(requests.filter((entry) => entry.pathname === `${QUIZ_PATH}/items` && entry.method === "GET").length, 2);
});

test("complete refuses a question payload that is not the reviewed one", async () => {
  const changed = { ...TEMPLATE, points_possible: 9 };
  const { result, requests } = await runInPage(
    completeInput({ item: changed, payloadSha256: digest(TEMPLATE) }),
    routes(),
  );
  assert.equal(result.ok, false);
  assert.equal(result.sent, false);
  assert.equal(result.outcomeUnknown, false);
  assert.equal(result.error, "canvas_hot_spot_payload_changed");
  assert.deepEqual(requests.filter((entry) => entry.method === "POST"), []);
});

test("complete refuses a question that already carries an image URL", async () => {
  const carried = {
    ...TEMPLATE,
    entry: { ...TEMPLATE.entry, interaction_data: { image_url: "https://elsewhere.example/other.png" } },
  };
  const { result, requests } = await runInPage(completeInput({ item: carried, payloadSha256: digest(carried) }), routes());
  assert.equal(result.ok, false);
  assert.equal(result.sent, false);
  assert.equal(result.error, "canvas_hot_spot_payload_invalid");
  assert.deepEqual(requests.filter((entry) => entry.method === "POST"), []);
});

test("complete refuses a saved question list that changed between the upload and the create", async () => {
  const { result, requests } = await runInPage(
    completeInput({ beforeItemsSha256: digest([{ id: "11", position: 1, entry_type: "Item" }]) }),
    routes(),
  );
  assert.equal(result.ok, false);
  assert.equal(result.sent, false);
  assert.equal(result.error, "canvas_hot_spot_item_list_stale");
  assert.deepEqual(requests.filter((entry) => entry.method === "POST"), []);
});

test("complete refuses a lost or unusable upload response", async () => {
  for (const upload_url of [undefined, "", "http://uploads.example.net/cell.png", "https://user:pw@uploads.example.net/cell.png"]) {
    const { result, requests } = await runInPage(completeInput({ upload_url }), routes());
    assert.equal(result.ok, false, String(upload_url));
    assert.equal(result.sent, false, String(upload_url));
    assert.equal(result.error, "canvas_hot_spot_upload_url_refused", String(upload_url));
    assert.deepEqual(requests.filter((entry) => entry.method === "POST"), []);
  }
});

test("a refused create is reported as sent with a known outcome, and an uncertain one is not", async () => {
  for (const status of [400, 403, 404, 409, 422]) {
    const { result, requests } = await runInPage(completeInput(), routes({ createStatus: status }));
    assert.equal(result.ok, false, `HTTP ${status}`);
    assert.equal(result.sent, true, `HTTP ${status}`);
    assert.equal(result.status, status, `HTTP ${status}`);
    assert.equal(result.outcomeUnknown, false, `HTTP ${status}`);
    assert.equal(result.outcomeUnknown, canvasWriteOutcomeUncertain(status), `HTTP ${status}`);
    assert.equal(requests.filter((entry) => entry.method === "POST").length, 1, `HTTP ${status}`);
  }
  for (const status of [408, 429, 500, 502, 504]) {
    const { result, requests } = await runInPage(completeInput(), routes({ createStatus: status }));
    assert.equal(result.ok, false, `HTTP ${status}`);
    assert.equal(result.sent, true, `HTTP ${status}`);
    assert.equal(result.outcomeUnknown, true, `HTTP ${status}`);
    assert.equal(result.outcomeUnknown, canvasWriteOutcomeUncertain(status), `HTTP ${status}`);
    assert.equal(requests.filter((entry) => entry.method === "POST").length, 1, `HTTP ${status}`);
  }
});

test("a create Canvas did not save the way it was asked for is a mismatch, never a verified change", async () => {
  const mismatched = {
    id: "13", entry_type: "Item",
    entry: { interaction_type_slug: "hot-spot", interaction_data: { image_url: "https://elsewhere.example/other.png" } },
  };
  const { result } = await runInPage(completeInput(), routes({ saved: mismatched }));
  assert.equal(result.ok, false);
  assert.equal(result.sent, true);
  assert.equal(result.outcomeUnknown, true);
  assert.equal(result.verification.status, "mismatch");
  assert.equal(result.error, "canvas_hot_spot_item_readback_mismatch");
});

test("complete compares every supplied author field, answer shape, coordinates, and position", async (t) => {
  const matching = {
    id: "13", ...TEMPLATE,
    entry: { ...TEMPLATE.entry, interaction_data: { image_url: UNSIGNED_UPLOAD_URL } },
  };
  const cases = [
    ["points", { ...matching, points_possible: 4 }],
    ["position", { ...matching, position: 4 }],
    ["title", { ...matching, entry: { ...matching.entry, title: "A different title" } }],
    ["omitted title", { ...matching, entry: Object.fromEntries(Object.entries(matching.entry).filter(([key]) => key !== "title")) }],
    ["body", { ...matching, entry: { ...matching.entry, item_body: "<p>Different.</p>" } }],
    ["calculator", { ...matching, entry: { ...matching.entry, calculator_type: "basic" } }],
    ["algorithm", { ...matching, entry: { ...matching.entry, scoring_algorithm: "None" } }],
    ["shape", { ...matching, entry: { ...matching.entry, scoring_data: { value: { ...matching.entry.scoring_data.value, type: "square" } } } }],
    ["coordinates", { ...matching, entry: { ...matching.entry, scoring_data: { value: { ...matching.entry.scoring_data.value, coordinates: [{ x: 0.1, y: 0.2 }, { x: 0.4, y: 0.4 }] } } } }],
    ["feedback", { ...matching, entry: { ...matching.entry, feedback: { ...matching.entry.feedback, correct: "Almost." } } }],
  ];
  for (const [name, saved] of cases) {
    await t.test(name, async () => {
      const { result } = await runInPage(completeInput(), routes({ saved }));
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.equal(result.verification.status, "mismatch");
      assert.equal(result.error, "canvas_hot_spot_item_readback_mismatch");
    });
  }

  const wrongMembershipPosition = await runInPage(completeInput(), routes({ saved: matching, createdPosition: 4 }));
  assert.equal(wrongMembershipPosition.result.ok, false);
  assert.equal(wrongMembershipPosition.result.error, "canvas_hot_spot_membership_mismatch");
});

// The saved list proves a mismatch only when it lacks the approved question. Chrome can send the
// create a second time on its own, and a colleague can add or remove a question at the same
// moment; the question is then saved, and the list proves nothing either way about this change.
test("a saved question next to a second new question or a removed one is unconfirmed, never a mismatch", async () => {
  const matching = {
    id: "13", ...TEMPLATE,
    entry: { ...TEMPLATE.entry, interaction_data: { image_url: UNSIGNED_UPLOAD_URL } },
  };
  const row = (id, position) => ({ id, position, entry_type: "Item" });
  const cases = [
    ["a second copy after it", [row("11", 1), row("12", 2), row("13", 3), row("14", 4)], matching, "canvas_hot_spot_duplicate_effect_suspected"],
    ["a question added ahead of it", [row("11", 1), row("12", 2), row("14", 3), row("13", 4)], { ...matching, position: 4 }, "canvas_hot_spot_duplicate_effect_suspected"],
    ["a question removed", [row("11", 1), row("13", 2)], { ...matching, position: 2 }, "canvas_hot_spot_list_changed_concurrently"],
  ];
  for (const [name, after, saved, reason] of cases) {
    const { result, requests } = await runInPage(completeInput(), routes({ saved, after }));
    assert.equal(result.ok, false, name);
    assert.equal(result.sent, true, name);
    assert.equal(result.outcomeUnknown, true, name);
    assert.deepEqual(result.verification, { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason }, name);
    assert.equal(result.error, reason, name);
    assert.equal(requests.filter((entry) => entry.method === "POST").length, 1, name);
  }

  const absent = await runInPage(completeInput(), routes({ after: [row("11", 1), row("12", 2), row("14", 3)] }));
  assert.equal(absent.result.verification.status, "mismatch");
  assert.equal(absent.result.error, "canvas_hot_spot_membership_mismatch");
  const otherContent = await runInPage(completeInput(), routes({
    saved: { ...matching, points_possible: 9 },
    after: [row("11", 1), row("12", 2), row("13", 3), row("14", 4)],
  }));
  assert.equal(otherContent.result.verification.status, "mismatch");
  assert.equal(otherContent.result.error, "canvas_hot_spot_item_readback_mismatch");
});

test("a wrong course, quiz or signed-in person is refused before anything is sent", async () => {
  const cases = [
    [{ binding: { origin: ORIGIN, courseId: "999", principalId: PRINCIPAL_ID } }, /canvas_hot_spot_http_|canvas_hot_spot_course_changed/],
    [{ assignmentId: "888" }, /canvas_hot_spot_http_|canvas_hot_spot_quiz_changed/],
    [{ binding: { origin: ORIGIN, courseId: COURSE_ID, principalId: "8" } }, /canvas_principal_changed/],
    [{ binding: { origin: "https://other.instructure.com", courseId: COURSE_ID, principalId: PRINCIPAL_ID } }, /canvas_hot_spot_binding_invalid/],
  ];
  for (const [overrides, expected] of cases) {
    const { result, requests } = await runInPage(completeInput(overrides), routes());
    assert.equal(result.ok, false, JSON.stringify(overrides));
    assert.equal(result.sent, false, JSON.stringify(overrides));
    assert.match(result.error, expected, JSON.stringify(overrides));
    assert.deepEqual(requests.filter((entry) => entry.method === "POST"), [], JSON.stringify(overrides));
  }
});

test("a Hot Spot refused for course file access keeps the words that name the next step", async () => {
  const { problemCopy, problemText } = await import("../../connector/extension/src/bridge-problem-copy.js");
  const copy = problemCopy("canvas_file_storage_access_required");
  assert.equal(copy.known, true, "the permission refusal has no words of its own");
  // The toggle covers reading course files and sending a reviewed image, so the
  // words a person reads must not name only the read.
  assert.match(copy.detail, /reviewed image/);
  assert.match(copy.action, /Courses & access/);
  const text = problemText("canvas_file_storage_access_required");
  assert.match(text, /course file access/);

  // The worker routes a Hot Spot failure through those words when it has them,
  // and falls back to naming the step only when it does not.
  const worker = readFileSync(new URL("../../connector/extension/src/service-worker.js", import.meta.url), "utf8");
  assert.match(worker, /function hotSpotFailureMessage\(error\) \{\s*return problemCopy\(error\)\.known \? problemText\(error\)/);
  assert.match(worker, /privateCanvasNewQuizHotSpotOperation\(operation\)\s*\?\s*hotSpotFailureMessage\(result\?\.error\)/);
  // The gate itself runs before any byte leaves this worker.
  const gate = worker.indexOf('if (!await courseFileStorageAccessEnabled()) return { ok: false, sent: false, error: "canvas_file_storage_access_required" };',
    worker.indexOf("async function executeCanvasNewQuizHotSpotCreate"));
  const upload = worker.indexOf("method: \"PUT\"", worker.indexOf("async function executeCanvasNewQuizHotSpotCreate"));
  assert.ok(gate > 0 && upload > gate, "the permission gate must run before the reviewed bytes are sent");
});

const WORKER_SOURCE = readFileSync(new URL("../../connector/extension/src/service-worker.js", import.meta.url), "utf8");

/** One top-level worker function, sliced from its signature to its own closing brace. */
function workerFunction(signature) {
  const start = WORKER_SOURCE.indexOf(signature);
  assert.ok(start >= 0, `service-worker.js no longer holds ${signature}`);
  const end = WORKER_SOURCE.indexOf("\n}\n", start);
  assert.ok(end > start, `service-worker.js has no closing brace after ${signature}`);
  return WORKER_SOURCE.slice(start, end + "\n}\n".length);
}

/**
 * Runs the worker's own upload-observer region: the slice of service-worker.js
 * from the confirmation-URL check through the Hot Spot executor, evaluated
 * against a fixture Chrome and a fixture fetch. The page executor is a stub
 * because executeScript is a fixture; the in-page half is proved by the runs
 * above. The permission gate is stubbed open; the run above proves it executes
 * before the PUT.
 */
const hotSpotWorkerRegion = (() => {
  const script = [
    "globalThis.__morrowHotSpotWorkerRegion = (() => {",
    canvasUploadUrlShape.toString(),
    "function executeCanvasHotSpotMediaInitIsolated() {}",
    "const canvasUploadObservers = new Map();",
    "const COURSE_FILE_READ_TIMEOUT_MS = 30_000;",
    "async function courseFileStorageAccessEnabled() { return true; }",
    "function executeCanvasNewQuizHotSpotInPage() {}",
    workerFunction("function boundedCommandDeadline(expiresAt, maximumMs) {"),
    workerFunction("function commandDeadlineCurrent(deadline) {"),
    workerFunction("async function sha256Bytes(bytes) {"),
    workerFunction("function decimalId(value) {"),
    stableJson.toString(),
    WORKER_SOURCE.slice(
      WORKER_SOURCE.indexOf("function privateCanvasConfirmationUrl(value, canvasOrigin) {"),
      WORKER_SOURCE.indexOf("async function executeCanvasCourseFileTransfer("),
    ),
    "return { executeCanvasNewQuizHotSpotCreate, canvasUploadObservers };",
    "})();",
  ].join("\n");
  assert.ok(script.includes("async function executeCanvasNewQuizHotSpotCreate"), "the Hot Spot upload region moved in service-worker.js");
  runInThisContext(script, { filename: "service-worker-hot-spot-region.js" });
  const region = globalThis.__morrowHotSpotWorkerRegion;
  delete globalThis.__morrowHotSpotWorkerRegion;
  return region;
})();

/** A reviewed PNG: the leading bytes the stage scope admitted, small but real. */
const HOT_SPOT_PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

function createdFixture(imageUrl = UNSIGNED_UPLOAD_URL) {
  return {
    schema: "morrow.canvas-new-quiz-hot-spot.v1",
    ok: true, sent: true, outcomeUnknown: false, status: 200,
    verification: {
      schema: "morrow.browser-verification.v1",
      status: "verified",
      strategy: "new-quiz-item-lifecycle",
      evidence: "complete_created_item_shape_and_item_list_reread",
      targets: [
        { type: "canvas_course", id: COURSE_ID },
        { type: "canvas_new_quiz", id: QUIZ_ID },
        { type: "canvas_new_quiz_item", id: "13" },
      ],
    },
    data: {
      course_id: COURSE_ID, assignment_id: QUIZ_ID, item_id: "13",
      item_count: SAVED.length + 1, image_url: imageUrl,
      interaction_type_slug: "hot-spot", payload_sha256: digest(TEMPLATE),
    },
  };
}

/**
 * One worker run of the Hot Spot create. `duringFetch` fires while the PUT is
 * in flight, which is the only moment the observer endings below can happen:
 * the watch is registered and the create has not been reached.
 */
async function runHotSpotWorker({
  expiresAt,
  duringFetch,
  trustedUploadUrl = SIGNED_UPLOAD_URL,
  pageUploadUrl = ATTACKER_UPLOAD_URL,
  trustedResult,
  uploadResponse,
}) {
  const keys = ["chrome", "fetch", "canvasWriteOutcomeUncertain", "unsignedHotSpotImageUrl"];
  const saved = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const scriptModes = [];
  const isolatedInputs = [];
  const putRequests = [];
  const beforeRequestListeners = [];
  const headersListeners = [];
  const listenerEvent = (sink) => ({
    addListener: (listener) => sink.push(listener),
    removeListener: (listener) => {
      const index = sink.indexOf(listener);
      if (index >= 0) sink.splice(index, 1);
    },
  });
  const watched = typeof trustedUploadUrl === "string" ? trustedUploadUrl : "";
  const triggers = {
    confirmUpload() {
      const beforeRequest = beforeRequestListeners[0];
      const headers = headersListeners[0];
      assert.ok(beforeRequest && headers, "the observer did not register both listeners");
      const details = { url: watched, method: "PUT", requestId: "100" };
      beforeRequest(details);
      headers({ ...details, statusCode: 200, responseHeaders: [] });
    },
    ambiguousUploadRequest() {
      const beforeRequest = beforeRequestListeners[0];
      assert.ok(beforeRequest, "the observer registered no onBeforeRequest listener");
      beforeRequest({ url: watched, method: "PUT", requestId: "101" });
      beforeRequest({ url: watched, method: "PUT", requestId: "102" });
    },
    closeUploadObserver() {
      const observer = hotSpotWorkerRegion.canvasUploadObservers.get(watched);
      assert.ok(observer, "no upload observer is registered for the signed URL");
      observer.close();
    },
  };
  let imageUrl = UNSIGNED_UPLOAD_URL;
  try {
    if (typeof trustedUploadUrl === "string") imageUrl = unsignedHotSpotImageUrl(trustedUploadUrl);
  } catch {}
  const values = {
    chrome: {
      scripting: {
        executeScript: async (injection) => {
          // The worker hands an injected request over as text, because Chrome drops a null
          // property of an object argument. See scripts/test/canvas-executor-input-transport.test.mjs.
          assert.equal(typeof injection.args[0], "string");
          const input = JSON.parse(injection.args[0]);
          if (injection.world === "ISOLATED") {
            isolatedInputs.push(input);
            assert.equal(Object.hasOwn(input, "upload_url"), false);
            if (trustedResult) return [{ result: trustedResult }];
            if (typeof trustedUploadUrl !== "string") {
              return [{ result: { ok: false, error: "canvas_hot_spot_upload_url_refused" } }];
            }
            return [{ result: { ok: true, upload_url: trustedUploadUrl } }];
          }
          scriptModes.push(input.mode);
          const result = input.mode === "initialize"
            ? { ok: true, sent: false, data: { course_id: COURSE_ID, assignment_id: QUIZ_ID, item_count: SAVED.length, upload_url: pageUploadUrl } }
            : createdFixture(imageUrl);
          return [{ result }];
        },
      },
      webRequest: {
        onBeforeRequest: listenerEvent(beforeRequestListeners),
        onHeadersReceived: listenerEvent(headersListeners),
      },
    },
    fetch: async (target, options = {}) => {
      putRequests.push({ url: String(target?.href ?? target), method: options.method || "GET" });
      if (duringFetch) duringFetch(triggers);
      // The worker's own read is a plain success unless a case supplies another answer.
      return uploadResponse || { status: 200 };
    },
    canvasWriteOutcomeUncertain,
    unsignedHotSpotImageUrl,
  };
  hotSpotWorkerRegion.canvasUploadObservers.clear();
  try {
    for (const [key, value] of Object.entries(values)) {
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const result = await hotSpotWorkerRegion.executeCanvasNewQuizHotSpotCreate(
      { tabId: 11, origin: ORIGIN, courseId: COURSE_ID, principalId: PRINCIPAL_ID },
      { assignment_id: QUIZ_ID, before_items_sha256: digest(SAVED), item: TEMPLATE, payload_sha256: digest(TEMPLATE) },
      expiresAt,
      {
        content_type: "image/png",
        bytes_base64: Buffer.from(HOT_SPOT_PNG).toString("base64"),
        manifest: {
          filename: "cell.png",
          size_bytes: HOT_SPOT_PNG.byteLength,
          sha256: createHash("sha256").update(HOT_SPOT_PNG).digest("hex"),
        },
      },
    );
    return { result, scriptModes, isolatedInputs, putRequests };
  } finally {
    for (const key of keys) {
      const descriptor = saved.get(key);
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

test("a Hot Spot inst-fs URL is accepted only from the trusted media init", async () => {
  const trusted = await runHotSpotWorker({
    expiresAt: Date.now() + 60_000,
    trustedUploadUrl: INST_FS_UPLOAD_URL,
    pageUploadUrl: ATTACKER_UPLOAD_URL,
    duringFetch: (triggers) => triggers.confirmUpload(),
  });
  assert.equal(trusted.result.ok, true, JSON.stringify(trusted.result));
  assert.equal(trusted.putRequests.length, 1);
  assert.equal(trusted.putRequests[0].method, "PUT");
  assert.equal(trusted.putRequests[0].url, INST_FS_UPLOAD_URL);
  assert.equal(trusted.isolatedInputs.length, 1);
  assert.equal(trusted.isolatedInputs[0].origin, ORIGIN);
  assert.deepEqual(trusted.scriptModes, ["initialize", "complete"]);

  const fromStorage = await runHotSpotWorker({
    expiresAt: Date.now() + 60_000,
    trustedUploadUrl: S3_UPLOAD_URL,
    pageUploadUrl: INST_FS_UPLOAD_URL,
    duringFetch: (triggers) => triggers.confirmUpload(),
  });
  assert.equal(fromStorage.result.ok, true, JSON.stringify(fromStorage.result));
  assert.equal(fromStorage.putRequests.length, 1);
  assert.equal(fromStorage.putRequests[0].url, S3_UPLOAD_URL);

  const pageOnly = await runHotSpotWorker({
    expiresAt: Date.now() + 60_000,
    trustedUploadUrl: null,
    pageUploadUrl: INST_FS_UPLOAD_URL,
  });
  assert.equal(pageOnly.result.ok, false);
  assert.equal(pageOnly.result.sent, false);
  assert.equal(pageOnly.result.error, "canvas_hot_spot_upload_url_refused");
  assert.deepEqual(pageOnly.putRequests, []);
  assert.deepEqual(pageOnly.scriptModes, ["initialize"]);

  const attacker = await runHotSpotWorker({
    expiresAt: Date.now() + 60_000,
    trustedUploadUrl: null,
    pageUploadUrl: ATTACKER_UPLOAD_URL,
  });
  assert.equal(attacker.result.ok, false);
  assert.equal(attacker.result.sent, false);
  assert.equal(attacker.result.error, "canvas_hot_spot_upload_url_refused");
  assert.deepEqual(attacker.putRequests, []);
  assert.equal(attacker.isolatedInputs[0].upload_url, undefined);

  const quizHost = "https://school.quiz-lti-prod.instructure.com/media/cell.png?token=opaque";
  const pageQuizHost = await runHotSpotWorker({
    expiresAt: Date.now() + 60_000,
    trustedUploadUrl: null,
    pageUploadUrl: quizHost,
  });
  assert.equal(pageQuizHost.result.error, "canvas_hot_spot_upload_url_refused");
  assert.deepEqual(pageQuizHost.putRequests, []);
});

test("a Hot Spot upload URL with userinfo, a fragment, or a non-https scheme is refused before fetch", async () => {
  for (const upload_url of [
    "http://inst-fs-iad-prod.inscloudgate.net/files/cell.png",
    "https://user:secret@inst-fs-iad-prod.inscloudgate.net/files/cell.png",
    "https://inst-fs-iad-prod.inscloudgate.net/files/cell.png#fragment",
  ]) {
    const run = await runHotSpotWorker({
      expiresAt: Date.now() + 60_000,
      trustedResult: { ok: true, upload_url },
      pageUploadUrl: upload_url,
    });
    assert.equal(run.result.ok, false, upload_url);
    assert.equal(run.result.sent, false, upload_url);
    assert.equal(run.result.error, "canvas_hot_spot_upload_url_refused", upload_url);
    assert.deepEqual(run.putRequests, [], upload_url);
  }
});

test("a Hot Spot upload that redirects to another host is refused", async () => {
  const redirected = await runHotSpotWorker({
    expiresAt: Date.now() + 60_000,
    trustedUploadUrl: INST_FS_UPLOAD_URL,
    uploadResponse: {
      status: 302,
      redirected: true,
      url: ATTACKER_UPLOAD_URL,
      headers: { get: () => null },
    },
  });
  assert.equal(redirected.result.ok, false);
  assert.equal(redirected.result.sent, true);
  assert.equal(redirected.result.error, "canvas_hot_spot_upload_url_refused");
  assert.equal(redirected.putRequests.length, 1);
  assert.equal(redirected.putRequests[0].url, INST_FS_UPLOAD_URL);
  assert.deepEqual(redirected.scriptModes, ["initialize"]);

  const toCanvas = await runHotSpotWorker({
    expiresAt: Date.now() + 60_000,
    trustedUploadUrl: INST_FS_UPLOAD_URL,
    uploadResponse: {
      status: 302,
      redirected: false,
      url: INST_FS_UPLOAD_URL,
      headers: { get: (name) => (String(name).toLowerCase() === "location" ? `${ORIGIN}/confirm` : null) },
    },
  });
  assert.equal(toCanvas.result.error, "canvas_hot_spot_upload_url_refused");
  assert.equal(toCanvas.result.sent, true);
  assert.deepEqual(toCanvas.scriptModes, ["initialize"]);
});

test("the worker preserves a complete verified Hot Spot result after one confirmed upload", async () => {
  const { result, scriptModes, putRequests } = await runHotSpotWorker({
    expiresAt: Date.now() + 60_000,
    duringFetch: (triggers) => triggers.confirmUpload(),
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.verification.status, "verified");
  assert.equal(result.verification.evidence, "complete_created_item_shape_and_item_list_reread");
  assert.equal(result.data.payload_sha256, digest(TEMPLATE));
  assert.deepEqual(scriptModes, ["initialize", "complete"]);
  assert.equal(putRequests.length, 1);
});

test("an expired Hot Spot command starts no page or upload request", async () => {
  const { result, scriptModes, putRequests } = await runHotSpotWorker({ expiresAt: Date.now() - 1 });
  assert.deepEqual(result, { ok: false, sent: false, error: "canvas_hot_spot_transfer_timeout" });
  assert.deepEqual(scriptModes, []);
  assert.deepEqual(putRequests, []);
});

/** The refusal every unconfirmed watch owes, whatever the worker's own fetch read. */
function assertUnconfirmedUploadRefusal(result, scriptModes, putRequests, error) {
  assert.equal(putRequests.length, 1, "the reviewed bytes are sent once");
  assert.equal(putRequests[0].method, "PUT");
  assert.equal(putRequests[0].url, SIGNED_UPLOAD_URL);
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.sent, true, "the PUT left the worker before the watch ended");
  assert.equal(result.error, error);
  assert.equal(result.status, 200, "the worker's own read is reported but never trusted");
  assert.equal(result.outcomeUnknown, true, "the bytes may have reached the host");
  assert.equal(result.outcomeUnknown, canvasWriteOutcomeUncertain(result.status));
  assert.deepEqual(scriptModes, ["initialize"], "an unconfirmed upload never lets the create run");
}

test("a second request to the signed URL refuses the create even when the worker's own fetch read a success", async () => {
  const { result, scriptModes, putRequests } = await runHotSpotWorker({
    expiresAt: Date.now() + 60_000,
    duringFetch: (triggers) => triggers.ambiguousUploadRequest(),
  });
  assertUnconfirmedUploadRefusal(result, scriptModes, putRequests, "canvas_file_upload_request_ambiguous");
});

test("a closed upload watch refuses the create even when the worker's own fetch read a success", async () => {
  const { result, scriptModes, putRequests } = await runHotSpotWorker({
    expiresAt: Date.now() + 60_000,
    duringFetch: (triggers) => triggers.closeUploadObserver(),
  });
  assertUnconfirmedUploadRefusal(result, scriptModes, putRequests, "canvas_file_upload_observer_closed");
});

test("an upload watch that timed out refuses the create even when the worker's own fetch read a success", async () => {
  // A short deadline is the worker's own timeout path: the abort ends the watch
  // with canvas_file_transfer_timeout while the PUT has already read a 2xx.
  const { result, scriptModes, putRequests } = await runHotSpotWorker({ expiresAt: Date.now() + 250 });
  assertUnconfirmedUploadRefusal(result, scriptModes, putRequests, "canvas_file_transfer_timeout");
});

test("the outer Hot Spot verifier accepts only the exact private result contract", () => {
  const operation = {
    provider: "canvas", toolName: "canvas_create_new_quiz_hot_spot",
    key: "canvas.private.new_quiz.hot_spot.create.v1", service: "canvas_new_quiz_hot_spot",
  };
  const args = { course_id: COURSE_ID, assignment_id: QUIZ_ID, payload_sha256: digest(TEMPLATE) };
  const result = createdFixture();
  assert.equal(canvasNewQuizHotSpotVerification(operation, args, result), result.verification);
  assert.equal(canvasNewQuizHotSpotVerification({ ...operation, service: "canvas" }, args, result), null);
  assert.equal(canvasNewQuizHotSpotVerification(operation, args, {
    ...result,
    verification: { ...result.verification, evidence: "claimed_by_page" },
  }), null);
  assert.equal(canvasNewQuizHotSpotVerification(operation, args, {
    ...result,
    data: { ...result.data, payload_sha256: "0".repeat(64) },
  }), null);

  const worker = WORKER_SOURCE;
  assert.match(worker, /else if \(privateHotSpot\) \{\s*verification = canvasNewQuizHotSpotVerification\(operation, command\.arguments \|\| \{\}, result\)/);
  assert.match(worker, /privateCanvasCourseFileOperation\(operation\) \|\| privateHotSpot \|\| operation\.provider/);
});

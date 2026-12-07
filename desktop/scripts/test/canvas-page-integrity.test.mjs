import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInThisContext } from "node:vm";
import { CURATED_CATEGORY_SPECS, RICH_WHOLE_BODY_UPDATE_FIELDS, wholeBodyEditRefusal } from "../../connector/extension/src/edit-policy.js";

const SOURCE = readFileSync(new URL("../../connector/extension/src/canvas-content.js", import.meta.url), "utf8");

/** Slice one function definition out of the shipped classic script, balancing its braces. */
function functionSource(name, async = false) {
  const start = SOURCE.indexOf(`${async ? "async " : ""}function ${name}(`);
  assert.ok(start >= 0, `the executor still names ${name}`);
  let depth = 0;
  let body = false;
  for (let index = start; index < SOURCE.length; index += 1) {
    if (SOURCE[index] === "{") { depth += 1; body = true; }
    else if (SOURCE[index] === "}") { depth -= 1; if (body && depth === 0) return SOURCE.slice(start, index + 1); }
  }
  throw new Error(`${name} has no closing brace`);
}

/** The contiguous integrity block, from its first constant through the refusal message. */
function integrityBlock() {
  const start = SOURCE.indexOf("const INTEGRITY_PLACEHOLDER");
  const end = SOURCE.indexOf("  // The operations that can still send a whole rich body", start);
  assert.ok(start >= 0 && end > start, "the executor still carries the integrity block");
  return SOURCE.slice(start, end);
}

function stableSource() {
  const start = SOURCE.indexOf("const STABLE_URL_PARAMS");
  const marker = "const stableUrlText = (text) => {";
  const fnStart = SOURCE.indexOf(marker, start);
  assert.ok(start >= 0 && fnStart > start, "the executor still carries the stable projection");
  let depth = 0;
  let body = false;
  for (let index = fnStart; index < SOURCE.length; index += 1) {
    if (SOURCE[index] === "{") { depth += 1; body = true; }
    else if (SOURCE[index] === "}") { depth -= 1; if (body && depth === 0) return SOURCE.slice(start, index + 1); }
  }
  throw new Error("stableUrlText has no closing brace");
}

runInThisContext(`${integrityBlock()}\nglobalThis.__integrity = { bodyIntegrityRefusals, integrityRefusalMessage, embedCensus };`, { filename: "canvas-integrity.js" });
runInThisContext(`${functionSource("pageTextChange")}\nglobalThis.__pageTextChange = pageTextChange;`, { filename: "canvas-content-page-text.js" });
const integrity = globalThis.__integrity;
const pageTextChange = globalThis.__pageTextChange;

const prose = (count) => `<p>${"Cell transport moves oxygen across a membrane. ".repeat(Math.ceil(count / 47))}</p>`;
const IFRAME = '<iframe src="https://school.instructure.com/courses/42/external_tools/9" title="Lab video"></iframe>';

test("an Edit bundle never sends a raw whole-body rich HTML field", () => {
  const rich = new Set(["wiki_page_body", "assignment_description", "message", "quiz_description", "calendar_event_description", "course_syllabus_body"]);
  for (const spec of CURATED_CATEGORY_SPECS) {
    if (spec.routine !== true) continue;
    for (const rule of spec.rules) {
      for (const field of rule.allowedChangedFields) {
        assert.equal(rich.has(field), false, `${spec.id} still allows ${field}`);
      }
    }
  }
});

test("Edit refuses a whole-body Page write before send with a plain reason", () => {
  assert.ok(Object.hasOwn(RICH_WHOLE_BODY_UPDATE_FIELDS, "PUT /v1/courses/{course_id}/pages/{url_or_id}#update_create_page_courses"));
  const reason = wholeBodyEditRefusal(
    { key: "PUT /v1/courses/{course_id}/pages/{url_or_id}#update_create_page_courses" },
    { course_id: "42", url_or_id: "lesson", wiki_page_body: `<p>Cells.</p>${IFRAME}` },
  );
  assert.match(reason, /^Morrow sent nothing\./);
  assert.match(reason, /find and replace/);
  assert.equal(wholeBodyEditRefusal({ key: "POST /v1/courses/{course_id}/pages#create_page_courses" }, { wiki_page_body: "<p>New.</p>" }), null);
});

test("a whole-body write that drops an iframe is refused before send", () => {
  const refusals = integrity.bodyIntegrityRefusals(`<p>Read this first.</p>${IFRAME}`, "<p>Read this first.</p>");
  assert.deepEqual(refusals.map((entry) => entry.reason), ["lost_embeds"]);
  assert.deepEqual(refusals[0].lost, ["iframe"]);
  assert.match(integrity.integrityRefusalMessage(refusals), /^This change would lose part of the content:/);
});

test("a find-and-replace on the same page keeps the iframe byte for byte", () => {
  const body = `<p>Cells have membranes.</p>${IFRAME}<p>Read them again.</p>`;
  const changed = pageTextChange(body, "Cells have membranes.", "Cells have protective membranes.");
  assert.equal(changed, `<p>Cells have protective membranes.</p>${IFRAME}<p>Read them again.</p>`);
  assert.ok(changed.includes(IFRAME));
});

test("integrity refuses scrub placeholders, escaped markup, text loss, and duplicated content", () => {
  const body = prose(600);
  assert.ok(integrity.bodyIntegrityRefusals(body, body.replace("membrane.", "[phone removed].")).some((entry) => entry.reason === "scrub_placeholder"));
  assert.ok(integrity.bodyIntegrityRefusals("<p>Real.</p>", "<p>Real.</p>&lt;p&gt;Escaped&lt;/p&gt;").some((entry) => entry.reason === "escaped_markup"));
  assert.ok(integrity.bodyIntegrityRefusals(body, "<p>Short.</p>").some((entry) => entry.reason === "large_removal"));
  assert.ok(integrity.bodyIntegrityRefusals(body, `${body}${body}`).some((entry) => entry.reason === "duplicated_content"));
});

test("a truncated quote that would corrupt a word is refused", () => {
  assert.throws(() => pageTextChange("<p>The objectives matter.</p>", "objecti", "objectives"), /page_text_word_boundary/);
  assert.throws(() => pageTextChange("<p>Read the objectives.</p>", "objectives", "Read the objectives"), /page_text_word_boundary/);
});


test("sentence conservation refuses an undeclared removal and passes a declared one", () => {
  const body = "<p>Cells have membranes that control what enters. Oxygen moves across the membrane by diffusion. Water follows its concentration gradient.</p>";
  const after = "<p>Cells have membranes that control what enters. Water follows its concentration gradient.</p>";
  assert.ok(integrity.bodyIntegrityRefusals(body, after).some((entry) => entry.reason === "sentence_removed"));
  assert.equal(integrity.bodyIntegrityRefusals(body, after, ["Oxygen moves across the membrane by diffusion."]).some((entry) => entry.reason === "sentence_removed"), false);
});

test("sentence conservation refuses an appended duplicate sentence", () => {
  const sentence = "Oxygen moves across the membrane by diffusion.";
  const body = `<p>${sentence}</p>`;
  assert.ok(integrity.bodyIntegrityRefusals(body, `<p>${sentence} ${sentence}</p>`).some((entry) => entry.reason === "sentence_duplicated"));
});


test("each removed rich body field keeps a guarded lossless text repair", () => {
  const guarded = new Set();
  for (const spec of CURATED_CATEGORY_SPECS) {
    for (const rule of spec.rules) if (rule.canvasContentGuardKind) guarded.add(rule.canvasContentGuardKind);
  }
  for (const kind of ["page_text", "assignment_text", "discussion_text", "classic_quiz_description_text", "calendar_text", "syllabus_text"]) {
    assert.equal(guarded.has(kind), true, kind);
  }
});


const WHOLE_BODY = (() => {
  const start = SOURCE.indexOf("const WHOLE_BODY_UPDATE_FIELDS");
  const end = SOURCE.indexOf("  async function readWholeBodyPreImage", start);
  assert.ok(start >= 0 && end > start, "the executor still carries the whole-body table");
  const check = functionSource("checkWholeBodyIntegrity", true);
  runInThisContext(`(() => {
${stableSource()}
${integrityBlock()}
${SOURCE.slice(start, end)}
${check}
const bodyDigest = async () => "a".repeat(64);
async function readWholeBodyPreImage() { return { body: "<p>Live body.</p>" }; }
globalThis.__checkWholeBody = checkWholeBodyIntegrity;
})();`, { filename: "canvas-whole-body.js" });
  return globalThis.__checkWholeBody;
})();

test("a whole-body update refuses as stale when the live body moved, and passes when it did not", async () => {
  const operation = { key: "PUT /v1/courses/{course_id}/pages/{url_or_id}#update_create_page_courses" };
  await assert.rejects(
    WHOLE_BODY(operation, { wiki_page_body: "<p>Live body.</p>", morrow_expected_body_sha256: "b".repeat(64) }, new URL("https://x/api/v1/courses/42/pages/live"), undefined),
    /canvas_whole_body_stale/,
  );
  await WHOLE_BODY(operation, { wiki_page_body: "<p>Live body.</p>", morrow_expected_body_sha256: "a".repeat(64) }, new URL("https://x/api/v1/courses/42/pages/live"), undefined);
  await assert.rejects(
    WHOLE_BODY(operation, { wiki_page_body: "<p>Live body.</p>" }, new URL("https://x/api/v1/courses/42/pages/live"), undefined),
    /canvas_whole_body_unguarded/,
  );
  // The digest travels as the Bridge argument the connector forwards; the gateway's own `_morrow`
  // control never reaches the page, so a digest left there does not guard the update.
  await assert.rejects(
    WHOLE_BODY(operation, { wiki_page_body: "<p>Live body.</p>", _morrow: { expected_body_sha256: "a".repeat(64) } }, new URL("https://x/api/v1/courses/42/pages/live"), undefined),
    /canvas_whole_body_unguarded/,
  );
});

test("a create is never checked for a prior body digest", async () => {
  await WHOLE_BODY({ key: "POST /v1/courses/{course_id}/pages#create_page_courses" }, { wiki_page_body: "<p>New.</p>" }, new URL("https://x/api/v1/courses/42/pages"), undefined);
});

const SERVICE_WORKER = readFileSync(new URL("../../connector/extension/src/service-worker.js", import.meta.url), "utf8");
const serviceDigestCheck = (() => {
  const start = SERVICE_WORKER.indexOf("const expectedBodySha256 = command.arguments?.morrow_expected_body_sha256;");
  const end = SERVICE_WORKER.indexOf("const readbackInput =", start);
  assert.ok(start >= 0 && end > start, "the service worker still carries the whole-body digest refusal");
  runInThisContext(`function problem(code, message, recoverable) { return { code, message, recoverable }; }
function digestCheck(command, operation) {
${SERVICE_WORKER.slice(start, end)}
return null;
}
globalThis.__digestCheck = digestCheck;`, { filename: "service-worker-digest.js" });
  return globalThis.__digestCheck;
})();

test("the service worker refuses a whole-body digest it cannot use", () => {
  const digest = "a".repeat(64);
  assert.equal(serviceDigestCheck({ kind: "invoke_write", arguments: { morrow_expected_body_sha256: digest } }, { provider: "canvas" }), null);
  assert.equal(
    serviceDigestCheck({ kind: "invoke_read", arguments: { morrow_expected_body_sha256: digest } }, { provider: "canvas" }).failure.code,
    "canvas_whole_body_digest_refused",
  );
  assert.equal(
    serviceDigestCheck({ kind: "invoke_write", arguments: { morrow_expected_body_sha256: digest } }, { provider: "moodle" }).failure.code,
    "canvas_whole_body_digest_refused",
  );
  assert.equal(
    serviceDigestCheck({ kind: "invoke_write", arguments: { morrow_expected_body_sha256: "short" } }, { provider: "canvas" }).failure.code,
    "canvas_whole_body_digest_refused",
  );
});

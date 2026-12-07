import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInThisContext } from "node:vm";

const generated = await import("../../connector/extension/generated/canvas-readback-stable.js");
const built = await import("../../packages/canvas-api-catalog/dist/readback-stable.js");
const builtIntegrity = await import("../../packages/mcp-server/dist/canvas-write-integrity.js");
const CONTENT = readFileSync(new URL("../../connector/extension/src/canvas-content.js", import.meta.url), "utf8");
const CONTENT_INTEGRITY = (() => {
  const start = CONTENT.indexOf("const INTEGRITY_PLACEHOLDER");
  const end = CONTENT.indexOf("  // The operations that can still send a whole rich body", start);
  assert.ok(start >= 0 && end > start, "the executor still carries the integrity block");
  runInThisContext(`${CONTENT.slice(start, end)}\nglobalThis.__integrity = { bodyIntegrityRefusals };`, { filename: "canvas-integrity.js" });
  return globalThis.__integrity;
})();

const CONTENT_STABLE = (() => {
  const start = CONTENT.indexOf("const STABLE_URL_PARAMS");
  const marker = "const stableUrlText = (text) => {";
  const fnStart = CONTENT.indexOf(marker, start);
  assert.ok(start >= 0 && fnStart > start, "the executor still carries the stable projection");
  let depth = 0;
  let body = false;
  for (let index = fnStart; index < CONTENT.length; index += 1) {
    if (CONTENT[index] === "{") { depth += 1; body = true; }
    else if (CONTENT[index] === "}") { depth -= 1; if (body && depth === 0) {
      runInThisContext(`${CONTENT.slice(start, index + 1)}\nglobalThis.__stableUrlText = stableUrlText;`, { filename: "canvas-stable.js" });
      return globalThis.__stableUrlText;
    } }
  }
  throw new Error("stableUrlText has no closing brace");
})();

const EXECUTOR = readFileSync(new URL("../../connector/extension/src/item-bank-executor.js", import.meta.url), "utf8");

function executorStableCopies() {
  const copies = [];
  const marker = "const stableUrlText = (text) => {";
  for (let at = EXECUTOR.indexOf(marker); at >= 0;) {
    const rest = EXECUTOR.slice(at);
    const close = /\n[ \t]*\};\s*\n/.exec(rest);
    assert.ok(close, "a stableUrlText copy closes");
    const slice = rest.slice(0, close.index + close[0].indexOf("}") + 1);
    runInThisContext(`globalThis.__executorStable = (() => { ${slice}; return stableUrlText; })();`, { filename: "item-bank-executor-stable.js" });
    copies.push(globalThis.__executorStable);
    at = EXECUTOR.indexOf(marker, at + slice.length);
  }
  return copies;
}

const EXECUTOR_STABLE = executorStableCopies();

const VOLATILE_PARAMS = JSON.parse(readFileSync(new URL("../../../readback-volatile-params.v1.json", import.meta.url), "utf8"));
const NESTED_JSON_CASE = "https://school.instructure.com/files/9?token=abc\\u0026page=2\\u0026verifier=zz";
const NESTED_JSON_EXPECTED = "https://school.instructure.com/files/9?token=\\u0026page=2\\u0026verifier=";

const URLS = [
  "https://school.instructure.com/files/9?verifier=AAA&expires=1&download=lesson.pdf",
  "https://school.instructure.com/files/9?verifier=AAA&amp;expires=1&amp;signature=ZZ",
  "https://school.instructure.com/files/9?verifier=AAA%26expires=1",
  "https://bucket.s3.amazonaws.com/a.png?X-Amz-Algorithm=AWS4&X-Amz-Signature=abc&visible=yes",
  "https://school.instructure.com/files/9?foo=1\\u0026verifier=AAA\\u0026expires=1",
  "https://school.instructure.com/files/9?foo=1\u0026verifier=AAA\u0026expires=1",
  "plain text with no query",
  NESTED_JSON_CASE,
];

test("the shared volatile parameter catalog pins every copy", () => {
  assert.equal(VOLATILE_PARAMS.schema, "morrow.readback-volatile-params.v1");
  assert.deepEqual([...generated.VOLATILE_URL_PARAMS].sort(), [...VOLATILE_PARAMS.params].sort());
  assert.deepEqual([...built.VOLATILE_URL_PARAMS].sort(), [...VOLATILE_PARAMS.params].sort());
});

test("the generated and built readback-stable modules agree", () => {
  for (const value of URLS) {
    assert.equal(generated.stableText(value), built.stableText(value), value);
    assert.equal(CONTENT_STABLE(value), built.stableText(value), value);
  }
  assert.equal(built.stableText(NESTED_JSON_CASE), NESTED_JSON_EXPECTED);
  assert.equal(generated.stableText(NESTED_JSON_CASE), NESTED_JSON_EXPECTED);
  assert.equal(CONTENT_STABLE(NESTED_JSON_CASE), NESTED_JSON_EXPECTED);
  assert.equal(EXECUTOR_STABLE.length, 2, "both item-bank-executor copies are present");
  for (const copy of EXECUTOR_STABLE) assert.equal(copy(NESTED_JSON_CASE), NESTED_JSON_EXPECTED);
  for (const copy of EXECUTOR_STABLE) for (const value of URLS) assert.equal(copy(value), built.stableText(value), value);
  assert.deepEqual([...generated.VOLATILE_URL_PARAMS].sort(), [...built.VOLATILE_URL_PARAMS].sort());
});

test("the extension and desktop integrity copies agree on every refusal", () => {
  const prose = (count) => `<p>${"Cell transport moves oxygen across a membrane. ".repeat(Math.ceil(count / 47))}</p>`;
  const cases = [
    [prose(600), prose(600)],
    [`<p>Read.</p><iframe src="https://x/1"></iframe>`, "<p>Read.</p>"],
    ["<p>Real.</p>", "<p>Real.</p>&lt;p&gt;Escaped&lt;/p&gt;"],
    [prose(300), `${prose(300)}${prose(300)}`],
    ["<p>One sentence stays here.</p><p>Another sentence leaves now.</p>", "<p>One sentence stays here.</p>"],
    ["<p>Short.</p>", "<p>Short.</p>"],
  ];
  for (const [before, after] of cases) {
    assert.deepEqual(
      builtIntegrity.bodyIntegrityRefusals(before, after).map((entry) => entry.reason),
      CONTENT_INTEGRITY.bodyIntegrityRefusals(before, after).map((entry) => entry.reason),
      `${before} -> ${after}`,
    );
  }
});

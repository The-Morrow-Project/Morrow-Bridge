import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { analyzeCss } from "../lib/ui-doctrine-css.mjs";

const root = new URL("../../../", import.meta.url);
const HELPER_PATH = "morrow-for-muse/helper/index.html";

function readHelper() {
  return readFileSync(new URL(HELPER_PATH, root), "utf8");
}

function extractCss(html) {
  const blocks = [...html.matchAll(/<style(?:\s[^>]*)?>([\s\S]*?)<\/style>/gi)];
  assert.ok(blocks.length > 0, "expected at least one <style> block in helper/index.html");
  return blocks.map((match) => match[1]).join("\n");
}

test("helper stylesheet scopes all non-reset focus rules under keyboard modality", () => {
  const findings = analyzeCss(extractCss(readHelper()), { file: HELPER_PATH }).focus;
  assert.deepEqual(findings.map((finding) => `${finding.file}:${finding.line} ${finding.message}`), []);
});

test("helper stylesheet does not use text-wrap balance or pretty", () => {
  const findings = analyzeCss(extractCss(readHelper()), { file: HELPER_PATH }).textWrap;
  assert.deepEqual(findings.map((finding) => `${finding.file}:${finding.line} ${finding.message}`), []);
});

test("helper stylesheet has no reading-surface width caps outside the allowlist", () => {
  const findings = analyzeCss(extractCss(readHelper()), { file: HELPER_PATH }).widthCaps;
  assert.deepEqual(findings.map((finding) => `${finding.file}:${finding.line} ${finding.message}`), []);
});

test("helper page sets focus modality at startup and keeps #url visible below 700px", () => {
  const html = readHelper();
  assert.match(html, /setAttribute\("data-focus-modality",\s*"pointer"\)/);
  assert.match(html, /setAttribute\("data-focus-modality",\s*"keyboard"\)/);
  const narrowMedia = html.match(/@media\s*\(max-width:\s*700px\)\s*\{([\s\S]*?)\n\s*\}/);
  assert.ok(narrowMedia, "expected @media (max-width: 700px) block");
  assert.doesNotMatch(narrowMedia[1], /#url\s*\{[^}]*display\s*:\s*none/);
  assert.doesNotMatch(html, /#stage:focus(?![-\w])/);
  assert.doesNotMatch(html, /#stage\.typing[^}]*box-shadow/);
});

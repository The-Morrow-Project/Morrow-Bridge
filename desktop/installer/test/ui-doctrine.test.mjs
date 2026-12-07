import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { FOCUS_MODALITY_SELECTOR, analyzeCss } from "../../scripts/lib/ui-doctrine-css.mjs";

const root = new URL("../../", import.meta.url);
const STYLE_PATH = "installer/renderer/styles.css";

function read(path) {
  return readFileSync(new URL(path, root), "utf8");
}

test("the installer stylesheet shows no focus style outside the keyboard modality", () => {
  const findings = analyzeCss(read(STYLE_PATH), { file: STYLE_PATH }).focus;
  assert.deepEqual(findings.map((finding) => `${finding.file}:${finding.line} ${finding.message}`), []);
  // The pointer reset stays, so a clicked or tapped field never carries the browser ring.
  assert.match(read(STYLE_PATH), /:focus\s*\{\s*outline:\s*none;\s*\}/);
});

test("the installer stylesheet never evens out reading lines with text-wrap", () => {
  const findings = analyzeCss(read(STYLE_PATH), { file: STYLE_PATH }).textWrap;
  assert.deepEqual(findings.map((finding) => `${finding.file}:${finding.line} ${finding.message}`), []);
  assert.doesNotMatch(read(STYLE_PATH), /text-wrap\s*:\s*(?:balance|pretty)/);
});

test("the installer stylesheet caps no reading surface", () => {
  const findings = analyzeCss(read(STYLE_PATH), { file: STYLE_PATH }).widthCaps;
  assert.deepEqual(findings.map((finding) => `${finding.file}:${finding.line} ${finding.message}`), []);
  // The app shell fills the pane with padding, exactly as the width rule requires.
  assert.match(read(STYLE_PATH), /\.app-shell\s*\{\s*padding:/);
  assert.doesNotMatch(read(STYLE_PATH), /\.app-shell[^{}]*\{[^}]*width:\s*min\(/);
});

test("the modality script loads before the renderer module", () => {
  const html = read("installer/renderer/index.html");
  const focusAt = html.indexOf('src="focus-modality.js"');
  const rendererAt = html.indexOf('src="renderer.js"');
  assert.ok(focusAt >= 0, "index.html loads the focus modality script");
  assert.ok(rendererAt > focusAt, "the modality signal is set before the renderer runs");
  assert.equal(html.includes(FOCUS_MODALITY_SELECTOR), false, "the selector lives in CSS, not the page");
});

test("the analyzer refuses an unscoped focus style and accepts the keyboard scope and the reset", () => {
  assert.equal(analyzeCss(":focus-visible { outline: 2px solid red; }").focus.length, 1);
  assert.equal(analyzeCss(".row:focus-within { border-color: red; }").focus.length, 1);
  assert.equal(analyzeCss(":focus { outline: none; }").focus.length, 0);
  assert.equal(analyzeCss(`${FOCUS_MODALITY_SELECTOR} :focus-visible { outline: 2px solid red; }`).focus.length, 0);
});

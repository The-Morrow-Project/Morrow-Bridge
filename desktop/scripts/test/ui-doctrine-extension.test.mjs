import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { FOCUS_MODALITY_SELECTOR, analyzeCss } from "../lib/ui-doctrine-css.mjs";

const root = new URL("../../", import.meta.url);

/**
 * Every extension stylesheet, with the marker file a lane deletes once its width caps are gone.
 * While the marker exists, that surface's width-cap rule is skipped so Wave 0 can land before the
 * lanes that build the cap-free pages ("Plan and Edit" and onboarding) run.
 */
const SURFACES = [
  { path: "connector/extension/brand/theme.css" },
  { path: "connector/extension/brand/review.css" },
  { path: "connector/extension/popup/popup.css" },
  { path: "connector/extension/settings/settings.css", marker: "scripts/test/ui-doctrine-settings.todo" },
  { path: "connector/extension/onboarding/onboarding.css", marker: "scripts/test/ui-doctrine-onboarding.todo" },
];

function read(path) {
  return readFileSync(new URL(path, root), "utf8");
}

test("no extension stylesheet shows a focus style outside the keyboard modality", () => {
  const findings = [];
  for (const surface of SURFACES) {
    findings.push(...analyzeCss(read(surface.path), { file: surface.path }).focus);
  }
  assert.deepEqual(findings.map((finding) => `${finding.file}:${finding.line} ${finding.message}`), []);
});

test("no extension stylesheet evens out reading lines with text-wrap", () => {
  const findings = [];
  for (const surface of SURFACES) {
    findings.push(...analyzeCss(read(surface.path), { file: surface.path }).textWrap);
  }
  assert.deepEqual(findings.map((finding) => `${finding.file}:${finding.line} ${finding.message}`), []);
});

test("no extension stylesheet caps a reading surface outside the allowlist", () => {
  const findings = [];
  for (const surface of SURFACES) {
    const skipWidthCaps = Boolean(surface.marker) && existsSync(new URL(surface.marker, root));
    findings.push(...analyzeCss(read(surface.path), { file: surface.path, skipWidthCaps }).widthCaps);
  }
  assert.deepEqual(findings.map((finding) => `${finding.file}:${finding.line} ${finding.message}`), []);
});

test("the analyzer refuses an unscoped focus style and accepts the keyboard scope and the reset", () => {
  assert.equal(analyzeCss(":focus-visible { outline: 2px solid red; }").focus.length, 1);
  assert.equal(analyzeCss(".row:focus-within { border-color: red; }").focus.length, 1);
  assert.equal(analyzeCss(":focus { outline: none; }").focus.length, 0);
  assert.equal(analyzeCss(`${FOCUS_MODALITY_SELECTOR} :focus-visible { outline: 2px solid red; }`).focus.length, 0);
  assert.equal(analyzeCss(`${FOCUS_MODALITY_SELECTOR} .row:focus-within { border-color: red; }`).focus.length, 0);
  // A rule nested in `@media` is still read.
  assert.equal(analyzeCss("@media (forced-colors: active) { :focus-visible { outline-color: Highlight; } }").focus.length, 1);
});

test("the analyzer refuses text-wrap balance and pretty, and leaves normal wrapping alone", () => {
  assert.equal(analyzeCss("p { text-wrap: balance; }").textWrap.length, 1);
  assert.equal(analyzeCss("p { text-wrap: pretty; }").textWrap.length, 1);
  assert.equal(analyzeCss("p { text-wrap: wrap; }").textWrap.length, 0);
});

test("the analyzer refuses a width cap outside the allowlist and keeps real component widths", () => {
  assert.equal(analyzeCss(".shell { width: min(1080px, calc(100% - 32px)); }").widthCaps.length, 1);
  assert.equal(analyzeCss(".selection-summary { max-width: 390px; }").widthCaps.length, 1);
  assert.equal(analyzeCss(".private-chat-drawer { width: min(480px, 100%); }").widthCaps.length, 0);
  assert.equal(analyzeCss(".private-chat-message { max-width: 88%; }").widthCaps.length, 0);
  assert.equal(analyzeCss("img { max-width: 100%; }").widthCaps.length, 0);
  assert.equal(analyzeCss(".shell { width: min(1080px, 100%); }", { skipWidthCaps: true }).widthCaps.length, 0);
});

test("the analyzer never reads max-width 100% as a width cap, but a real min() cap still fails", () => {
  assert.equal(analyzeCss(".x img { max-width: 100%; }").widthCaps.length, 0);
  assert.equal(analyzeCss(".wrap { width: min(680px, 100%); }").widthCaps.length, 1);
});

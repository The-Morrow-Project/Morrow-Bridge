import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../../", import.meta.url);

/**
 * Reads the visible text of every element whose class list holds `eyebrow`. It walks the markup
 * to the element's own closing tag, so a label wrapped in a link or a `<strong>` is still read.
 */
function eyebrowLabels(html) {
  const labels = [];
  const opening = /<([a-z][a-z0-9-]*)\b[^>]*\bclass="([^"]*)"[^>]*>/gi;
  for (let match = opening.exec(html); match; match = opening.exec(html)) {
    if (!match[2].split(/\s+/).includes("eyebrow")) continue;
    const tag = match[1].toLowerCase();
    const close = html.toLowerCase().indexOf(`</${tag}>`, opening.lastIndex);
    assert.notEqual(close, -1, `an eyebrow <${tag}> element is never closed`);
    labels.push(html.slice(opening.lastIndex, close).replaceAll(/<[^>]*>/g, "").replaceAll(/\s+/g, " ").trim());
  }
  return labels;
}

test("the settings page states its headings without a label above each one", () => {
  const settings = readFileSync(new URL("connector/extension/settings/settings.html", root), "utf8");
  assert.deepEqual(eyebrowLabels(settings), []);
  assert.match(settings, /<h1>Courses & access<\/h1>/);
  assert.match(settings, /<h2 id="courses-title">Your courses<\/h2>/);
  assert.doesNotMatch(settings, /id="site-discovery-title"/);
  assert.match(settings, /<h3 id="file-storage-title">Course file access<\/h3>/);
  assert.match(settings, /<h2 id="mode-title">Course access<\/h2>/);
  // The order between choosing courses and choosing access is stated as a constraint the reader
  // can act on, so no "Step 1" or "Step 2" label is needed to carry it.
  assert.match(settings, /Select courses, then choose Edit to review the available actions\./);
});

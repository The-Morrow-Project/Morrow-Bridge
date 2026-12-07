import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../../", import.meta.url);

/**
 * The only eyebrow labels Morrow is allowed to render. Every line on a Bridge surface has to
 * state a function, an action, a result, or a constraint, so a label that only decorates the
 * heading under it is refused. Keep this list short: add an entry only when the label carries
 * information that appears nowhere else on the page, and say here what that information is.
 *
 * - The question names say which kind of quiz question the approval preview shows. When the name
 *   is known the raw type is removed from the question settings list, so this is its only place.
 */
const ALLOWED_EYEBROWS = new Set([
  "Question preview",
  "Multiple choice",
  "Multiple answer",
  "True or false",
  "Written response",
  "Matching",
  "Ordering",
  "Categorization",
  "File upload",
  "Formula",
  "Fill in the blank",
  "Hot spot",
  "Numeric answer",
]);

/** Extension pages a person opens directly. Each is checked as shipped, not as a source string. */
const EXTENSION_PAGES = [
  "connector/extension/popup/popup.html",
  "connector/extension/settings/settings.html",
  "connector/extension/onboarding/onboarding.html",
];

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

function refuseDecorativeEyebrows(source, html) {
  for (const label of eyebrowLabels(html)) {
    assert.ok(
      ALLOWED_EYEBROWS.has(label),
      `${source} shows the eyebrow label "${label}". Remove it, or replace it with a line that states a function, an action, a result, or a constraint. Add it to ALLOWED_EYEBROWS only when it carries information the rest of the page does not.`,
    );
  }
}

test("the popup, settings, and setup guide carry no decorative eyebrow label", () => {
  for (const page of EXTENSION_PAGES) {
    refuseDecorativeEyebrows(page, readFileSync(new URL(page, root), "utf8"));
  }
});

test("current popup copy connects a platform in one word and carries no How to connect list", () => {
  const popup = readFileSync(new URL("connector/extension/popup/popup-view.js", root), "utf8");
  assert.match(popup, /`Connect \$\{platform\}`/);
  assert.doesNotMatch(popup, /Pair \$\{platform\} account/);
  assert.match(popup, /"Open Canvas or Moodle"/);
  // The app connection is named the same way in the popup and the setup guide.
  assert.match(popup, /Select Connect the Morrow app to connect this extension/);
  assert.doesNotMatch(popup, /Pair Morrow/);
  const popupPage = readFileSync(new URL("connector/extension/popup/popup.html", root), "utf8");
  assert.match(popupPage, />Connect the Morrow app</);
  assert.doesNotMatch(popupPage, /Pair Morrow/);
  assert.doesNotMatch(popupPage, /How to connect/);
  assert.doesNotMatch(popupPage, /Pair Canvas account|Pair Moodle account/);
  assert.doesNotMatch(popupPage, /<summary>How to connect<\/summary>/);
  // The three setup steps live in the setup guide, once.
  const guide = readFileSync(new URL("connector/extension/onboarding/onboarding.html", root), "utf8");
  const steps = guide.match(/<ol class="setup-steps">([\s\S]*?)<\/ol>/)?.[1] || "";
  assert.doesNotMatch(guide, /Pair Morrow/);
  assert.match(steps, /Connect the Morrow app/);
  assert.equal((steps.match(/<li>/g) || []).length, 3, "the setup guide keeps three setup steps");
  assert.match(steps, /Open Morrow[\s\S]*Add Morrow Bridge in Chrome[\s\S]*Connect your course/);
});

test("the popup discloses course data use before its connection action", () => {
  const popup = readFileSync(new URL("connector/extension/popup/popup.html", root), "utf8");
  const disclosure = popup.indexOf('id="data-disclosure"');
  const consentAction = popup.indexOf('id="consent-action"');
  const connectionAction = popup.indexOf('id="primary"');
  assert.ok(disclosure >= 0 && disclosure < consentAction && consentAction < connectionAction,
    "the disclosure and its agreement action must appear before the connection action");
  assert.match(popup, /Morrow Bridge reads the Canvas or Moodle pages and course content needed for your requests/);
  assert.match(popup, /can include names, email addresses, and messages/);
  assert.match(popup, /to the assistant you choose/);
  assert.match(popup, /Your Chrome password and cookies stay in Chrome/);
  assert.match(popup, /href="https:\/\/meetmorrow\.app\/privacy"/);
  assert.match(popup, /Agree and continue/);
  assert.match(popup, /will not connect to Morrow or read course data before you agree/);
});

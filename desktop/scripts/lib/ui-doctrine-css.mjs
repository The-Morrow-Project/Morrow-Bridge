/**
 * The interface rules every Morrow stylesheet must pass, shared by one test per surface.
 *
 * `ui.md` states three rules that a stylesheet can carry on its own:
 *
 * 1. No focus indicator appears unless a person navigates by keyboard. Every `:focus`,
 *    `:focus-visible` and `:focus-within` selector lives under
 *    `html[data-focus-modality="keyboard"]`. The single exemption is the `:focus { outline: none }`
 *    reset that removes the browser's own ring from a clicked field.
 * 2. Reading text wraps only at its container's padding, so no stylesheet uses
 *    `text-wrap: balance` or `text-wrap: pretty`.
 * 3. No page, pane, panel or form caps its width; real component widths that a surface needs stay
 *    on the allowlist below.
 *
 * The module is pure: it reads a stylesheet string and returns findings. Each surface's test
 * decides which files to read and, while a lane still owns an unfixed cap, which rule to skip.
 */

/** A selector is keyboard-scoped only when it carries this prefix. */
export const FOCUS_MODALITY_SELECTOR = 'html[data-focus-modality="keyboard"]';

const FOCUS_PSEUDO = /:(focus-visible|focus-within|focus)(?![\w-])/;
const TEXT_WRAP_CAP = /text-wrap\s*:\s*(?:balance|pretty)\b/;
const MAX_WIDTH = /(?:^|[;{\s])max-width\s*:\s*([^;}]+)/;
const WIDTH_MIN_PX = /(?:^|[;{\s])width\s*:\s*min\(([^)]*\d+px[^)]*)\)/;

/**
 * Real component widths that are not a reading-text cap. Each is pinned by §3.2 of the UI
 * implementation specs: the popup's 360 px frame, the Private Chat drawer and message bubble.
 * `img` and `table` keep `max-width: 100%`, which is allowed for every selector anyway.
 */
const ALLOWED_WIDTH_SELECTORS = new Set([
  "html",
  "body",
  ".private-chat-drawer",
  ".private-chat-message",
  "img",
  "table",
]);

function lineAt(source, index) {
  return source.slice(0, index).split("\n").length;
}

/** Splits a selector list on top-level commas, leaving `:not(...)` and attribute lists whole. */
function selectorParts(selectorText) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < selectorText.length; index += 1) {
    const character = selectorText[index];
    if (character === "(" || character === "[") depth += 1;
    else if (character === ")" || character === "]") depth -= 1;
    else if (character === "," && depth === 0) {
      parts.push(selectorText.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(selectorText.slice(start).trim());
  return parts.filter(Boolean);
}

function isKeyboardScoped(selector) {
  return selector.startsWith(FOCUS_MODALITY_SELECTOR);
}

function isFocusReset(selector, body) {
  return selector.trim() === ":focus" && /^\s*outline\s*:\s*none\s*;?\s*$/.test(body);
}

/**
 * Finds every `selector { declarations }` rule, including rules inside an `@media` block. An
 * at-rule header is skipped, so an `@media (max-width: …)` condition is never read as a
 * declaration.
 */
export function readRules(source) {
  const rules = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    const selectorText = match[1].replace(/\/\*[\s\S]*?\*\//g, "").trim();
    if (!selectorText || selectorText.startsWith("@")) continue;
    rules.push({
      selector: selectorText,
      selectors: selectorParts(selectorText),
      body: match[2],
      line: lineAt(source, match.index + match[0].indexOf(selectorText)),
    });
  }
  return rules;
}

/**
 * Returns the findings for one stylesheet. `file` is only a label on each finding.
 *
 * Options:
 * - `skipWidthCaps`: true while a lane still owns a width cap this wave. The settings and
 *   onboarding tests set it from their `.todo` marker file.
 */
export function analyzeCss(source, { file = "stylesheet", skipWidthCaps = false } = {}) {
  const focus = [];
  const textWrap = [];
  const widthCaps = [];

  for (const rule of readRules(source)) {
    if (FOCUS_PSEUDO.test(rule.selector)) {
      for (const selector of rule.selectors) {
        if (!FOCUS_PSEUDO.test(selector)) continue;
        if (isKeyboardScoped(selector) || isFocusReset(selector, rule.body)) continue;
        focus.push({ file, line: rule.line, selector, message: `${selector} shows a focus style outside ${FOCUS_MODALITY_SELECTOR}` });
      }
    }

    if (TEXT_WRAP_CAP.test(rule.body)) {
      textWrap.push({ file, line: rule.line, selector: rule.selector, message: `${rule.selector} evens out its lines with text-wrap` });
    }

    if (skipWidthCaps) continue;
    const cap = rule.body.match(MAX_WIDTH) || rule.body.match(WIDTH_MIN_PX);
    if (!cap) continue;
    // `max-width: 100%` and `max-width: none` bound nothing: they only keep a media element inside
    // its container, which is allowed for every selector. Only a real cap counts.
    if (/^max-width\s*:\s*(?:100%|none)\s*$/.test(cap[0].trim().replace(/^[;{\s]+/, ""))) continue;
    const allowed = rule.selectors.every((selector) => ALLOWED_WIDTH_SELECTORS.has(selector));
    if (allowed) continue;
    widthCaps.push({ file, line: rule.line, selector: rule.selector, message: `${rule.selector} caps the width of a reading surface: ${cap[0].trim()}` });
  }

  return { focus, textWrap, widthCaps };
}

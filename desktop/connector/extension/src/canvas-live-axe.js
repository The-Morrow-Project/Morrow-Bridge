/**
 * A-2: the live-page automated accessibility check.
 *
 * Morrow opens the connected Canvas Page in one inactive background tab, injects
 * the vendored axe-core build, and runs the WCAG A and AA rule families against
 * the page's user content. The record carries rule ids, impacts, counts, and CSS
 * selectors only. It never carries node text, HTML, failure summaries, or URLs.
 *
 * This is a live rendered check of automated rules. It is not WCAG conformance:
 * automated rules miss many barriers, and manual accessibility checks remain
 * required.
 */

export const LIVE_AXE_SCHEMA = "morrow.canvas-live-axe.v1";
export const LIVE_AXE_VIEW = "teacher";
const LIVE_AXE_MAX_SELECTORS = 50;
const LIVE_AXE_MAX_SELECTOR_LENGTH = 500;

function cleanSelector(value) {
  const text = typeof value === "string" ? value : String(value ?? "");
  return text
    .replace(/https?:\/\/[^\s"'<>]+/giu, "[url]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu, "[email]")
    .slice(0, LIVE_AXE_MAX_SELECTOR_LENGTH);
}

/** Strips a raw record to the exact allowlist. Returns undefined when the shape is not ours. */
export function normalizeLiveAxeRecord(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  if (raw.schema !== LIVE_AXE_SCHEMA) return undefined;
  if (raw.view !== LIVE_AXE_VIEW) return undefined;
  if (raw.status !== "observed" && raw.status !== "not_observed") return undefined;
  if (raw.status === "not_observed") {
    if (typeof raw.reason !== "string" || raw.reason.length < 1 || raw.reason.length > 120) return undefined;
    return {
      schema: LIVE_AXE_SCHEMA,
      status: "not_observed",
      view: LIVE_AXE_VIEW,
      ...(raw.scope === "first_match" ? { scope: "first_match" } : {}),
      reason: raw.reason,
    };
  }
  if (!Array.isArray(raw.violations)) return undefined;
  const violations = [];
  for (const entry of raw.violations) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return undefined;
    if (typeof entry.rule_id !== "string" || entry.rule_id.length < 1 || entry.rule_id.length > 200) return undefined;
    if (typeof entry.impact !== "string" || entry.impact.length < 1 || entry.impact.length > 40) return undefined;
    if (!Number.isSafeInteger(entry.count) || entry.count < 0 || entry.count > 100000) return undefined;
    if (!Array.isArray(entry.selectors) || entry.selectors.length > LIVE_AXE_MAX_SELECTORS) return undefined;
    const selectors = [];
    for (const selector of entry.selectors) {
      if (typeof selector !== "string") return undefined;
      selectors.push(cleanSelector(selector));
    }
    violations.push({ rule_id: entry.rule_id, impact: entry.impact, count: entry.count, selectors });
  }
  return {
    schema: LIVE_AXE_SCHEMA,
    status: "observed",
    view: LIVE_AXE_VIEW,
    ...(raw.scope === "first_match" ? { scope: "first_match" } : {}),
    violations,
  };
}

/**
 * Runs inside the injected page. It must be self-contained: Chrome serializes
 * this function without its module scope, so it reads only `document` and the
 * `axe` global the vendored file installs.
 */
export function evaluateLiveAxeInPage() {
  const schema = "morrow.canvas-live-axe.v1";
  const clean = (value) => String(value ?? "")
    .replace(/https?:\/\/[^\s"'<>]+/giu, "[url]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu, "[email]")
    .slice(0, 500);
  const matches = Array.from(document.querySelectorAll(".user_content, #wiki_page_show"));
  if (matches.length === 0) {
    return { schema, status: "not_observed", view: "teacher", reason: "no_user_content" };
  }
  const target = matches[0];
  const base = {
    schema,
    status: "not_observed",
    view: "teacher",
    ...(matches.length > 1 ? { scope: "first_match" } : {}),
  };
  if (typeof axe === "undefined" || typeof axe.run !== "function") {
    return { ...base, reason: "axe_unavailable" };
  }
  return axe.run(target, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] }).then((result) => {
    const violations = (Array.isArray(result?.violations) ? result.violations : []).map((violation) => {
      const nodes = Array.isArray(violation?.nodes) ? violation.nodes : [];
      return {
        rule_id: String(violation?.id ?? ""),
        impact: String(violation?.impact ?? "unknown"),
        count: nodes.length,
        selectors: nodes.slice(0, 50).map((node) => clean(Array.isArray(node?.target) ? node.target.join(" ") : node?.target)),
      };
    });
    return { ...base, status: "observed", violations };
  }).catch(() => ({ ...base, reason: "axe_run_failed" }));
}

function connectedPageUrl(pageUrl, bindingOrigin) {
  let url;
  try {
    url = new URL(pageUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.origin !== bindingOrigin) return false;
  if (url.username || url.password || url.hash) return false;
  return /^\/courses\/[1-9][0-9]{0,18}(?:\/|$)/u.test(url.pathname);
}

function sameConnectedPage(loadedUrl, requestedUrl, bindingOrigin) {
  let loaded;
  try {
    loaded = new URL(loadedUrl);
  } catch {
    return false;
  }
  return loaded.protocol === "https:"
    && loaded.origin === bindingOrigin
    && loaded.pathname === new URL(requestedUrl).pathname;
}

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

/**
 * Opens one inactive background tab for the connected Canvas Page, waits for it
 * to finish loading, injects the vendored axe build, and runs the live check.
 * The tab is always closed, whether the check succeeds, times out, redirects, or
 * fails to inject.
 */
export async function runLiveAxeOnPage({ pageUrl, bindingOrigin, chromeApi, timeoutMs = 15000 }) {
  if (!connectedPageUrl(pageUrl, bindingOrigin)) throw new Error("live_axe_page_url_refused");
  const tab = await chromeApi.tabs.create({ url: pageUrl, active: false });
  const tabId = tab?.id;
  if (!Number.isInteger(tabId)) throw new Error("live_axe_tab_unavailable");
  try {
    const deadline = Date.now() + timeoutMs;
    let loaded;
    for (;;) {
      const current = await chromeApi.tabs.get(tabId);
      if (current?.status === "complete") {
        loaded = current;
        break;
      }
      if (Date.now() >= deadline) {
        return { schema: LIVE_AXE_SCHEMA, status: "not_observed", view: LIVE_AXE_VIEW, reason: "live_axe_load_timeout" };
      }
      await sleep(Math.min(100, Math.max(1, deadline - Date.now())));
    }
    if (!sameConnectedPage(loaded.url, pageUrl, bindingOrigin)) {
      return { schema: LIVE_AXE_SCHEMA, status: "not_observed", view: LIVE_AXE_VIEW, reason: "live_axe_session_or_login_redirect" };
    }
    await chromeApi.scripting.executeScript({
      target: { tabId, frameIds: [0] }, world: "ISOLATED", files: ["vendor/axe/axe.min.js"],
    });
    const remainingMs = Math.max(1, deadline - Date.now());
    let runTimer;
    const outcome = await Promise.race([
      chromeApi.scripting.executeScript({
        target: { tabId, frameIds: [0] }, world: "ISOLATED", func: evaluateLiveAxeInPage,
      }).then((results) => ({ done: true, execution: Array.isArray(results) ? results[0] : undefined })),
      new Promise((resolve) => {
        runTimer = setTimeout(() => resolve({ done: false }), remainingMs);
      }),
    ]).finally(() => {
      if (runTimer !== undefined) clearTimeout(runTimer);
    });
    if (!outcome.done) {
      return { schema: LIVE_AXE_SCHEMA, status: "not_observed", view: LIVE_AXE_VIEW, reason: "live_axe_run_timeout" };
    }
    const record = normalizeLiveAxeRecord(outcome.execution?.result);
    return record ?? { schema: LIVE_AXE_SCHEMA, status: "not_observed", view: LIVE_AXE_VIEW, reason: "live_axe_result_invalid" };
  } catch {
    return { schema: LIVE_AXE_SCHEMA, status: "not_observed", view: LIVE_AXE_VIEW, reason: "live_axe_failed" };
  } finally {
    try {
      await chromeApi.tabs.remove(tabId);
    } catch {}
  }
}

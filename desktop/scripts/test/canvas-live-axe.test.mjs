import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { launchTestChromium } from "./lib/chromium-launch.mjs";
import { LIVE_AXE_SCHEMA, evaluateLiveAxeInPage, normalizeLiveAxeRecord, runLiveAxeOnPage } from "../../connector/extension/src/canvas-live-axe.js";

const AXE = new URL("../../connector/extension/vendor/axe/axe.min.js", import.meta.url).pathname;
const PAGE_URL = "https://school.instructure.com/courses/42/pages/welcome";

async function withPage(html, run) {
  const browser = await launchTestChromium();
  try {
    const page = await browser.newPage();
    await page.setContent(html);
    await run(page);
  } finally {
    await browser.close();
  }
}

test("the vendored axe build reports one low-contrast violation with selectors only", async () => {
  await withPage('<div class="user_content"><span style="color:#cccccc;background:#ffffff">Low contrast</span></div>', async (page) => {
    await page.addScriptTag({ path: AXE });
    const record = await page.evaluate(evaluateLiveAxeInPage);
    assert.equal(record.schema, LIVE_AXE_SCHEMA);
    assert.equal(record.status, "observed");
    assert.equal(record.view, "teacher");
    const contrast = record.violations.find((violation) => violation.rule_id === "color-contrast");
    assert.ok(contrast, JSON.stringify(record.violations));
    assert.equal(contrast.count, 1);
    assert.ok(contrast.selectors.length >= 1);
    const serialized = JSON.stringify(record);
    assert.equal(serialized.includes("Low contrast"), false, "node text leaked into the record");
    assert.equal(/https?:\/\//u.test(serialized), false, "a URL leaked into the record");
  });
});

test("a page with no user content is not observed, never an empty pass", async () => {
  await withPage("<main><p>No course body here.</p></main>", async (page) => {
    await page.addScriptTag({ path: AXE });
    const record = await page.evaluate(evaluateLiveAxeInPage);
    assert.deepEqual(record, { schema: LIVE_AXE_SCHEMA, status: "not_observed", view: "teacher", reason: "no_user_content" });
  });
});

test("more than one user content match scopes to the first and says so", async () => {
  await withPage([
    '<div class="user_content"><span style="color:#cccccc;background:#ffffff">First</span></div>',
    '<div class="user_content"><span style="color:#cccccc;background:#ffffff">Second</span></div>',
  ].join(""), async (page) => {
    await page.addScriptTag({ path: AXE });
    const record = await page.evaluate(evaluateLiveAxeInPage);
    assert.equal(record.scope, "first_match");
    assert.equal(record.status, "observed");
    assert.equal(JSON.stringify(record).includes("First"), false);
    assert.equal(JSON.stringify(record).includes("Second"), false);
  });
});

test("normalizeLiveAxeRecord drops every field outside the allowlist", () => {
  const record = normalizeLiveAxeRecord({
    schema: LIVE_AXE_SCHEMA,
    status: "observed",
    view: "teacher",
    violations: [{
      rule_id: "color-contrast", impact: "serious", count: 1,
      selectors: ["span", "a[href=\"https://example.edu/a\"]", "mail someone@example.edu"],
      node_text: "secret words", html: "<span>secret</span>", failureSummary: "secret summary", url: "https://example.edu",
    }],
    extra: "dropped",
  });
  assert.equal("extra" in record, false);
  assert.equal("node_text" in record.violations[0], false);
  assert.equal("html" in record.violations[0], false);
  assert.equal("failureSummary" in record.violations[0], false);
  assert.equal("url" in record.violations[0], false);
  assert.equal(record.violations[0].selectors[1].includes("https://"), false);
  assert.equal(record.violations[0].selectors[2].includes("@"), false);
  assert.equal(normalizeLiveAxeRecord({ schema: LIVE_AXE_SCHEMA, status: "observed", view: "student", violations: [] }), undefined);
});

function tabStub({ status = "complete", url = PAGE_URL, failInjection = false, evalDelayMs = 0 } = {}) {
  const calls = { created: 0, removed: [], injected: 0, evaluated: 0, injectWorlds: [], evaluateWorlds: [] };
  const loadedWorlds = new Set();
  return {
    calls,
    api: {
      tabs: {
        create: async () => {
          calls.created += 1;
          return { id: 91 };
        },
        get: async () => ({ id: 91, status, url }),
        remove: async (tabId) => { calls.removed.push(tabId); },
      },
      scripting: {
        executeScript: async (details) => {
          const world = details.world ?? "ISOLATED";
          if (details.files) {
            if (failInjection) throw new Error("injection failed");
            calls.injected += 1;
            calls.injectWorlds.push(world);
            loadedWorlds.add(world);
            return [{ result: null }];
          }
          if (evalDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, evalDelayMs));
          calls.evaluated += 1;
          calls.evaluateWorlds.push(world);
          if (!loadedWorlds.has(world)) {
            return [{ result: { schema: LIVE_AXE_SCHEMA, status: "not_observed", view: "teacher", reason: "axe_unavailable" } }];
          }
          return [{ result: { schema: LIVE_AXE_SCHEMA, status: "observed", view: "teacher", violations: [] } }];
        },
      },
    },
  };
}

test("runLiveAxeOnPage always closes the tab, on success, timeout, redirect, and injection error", async () => {
  const success = tabStub();
  const record = await runLiveAxeOnPage({ pageUrl: PAGE_URL, bindingOrigin: "https://school.instructure.com", chromeApi: success.api });
  assert.equal(record.status, "observed");
  assert.deepEqual(success.calls.removed, [91]);
  assert.equal(success.calls.evaluated, 1);
  assert.deepEqual(success.calls.injectWorlds, ["ISOLATED"]);
  assert.deepEqual(success.calls.evaluateWorlds, ["ISOLATED"]);

  const evalTimeout = tabStub({ evalDelayMs: 60 });
  const evalTimedOut = await runLiveAxeOnPage({ pageUrl: PAGE_URL, bindingOrigin: "https://school.instructure.com", chromeApi: evalTimeout.api, timeoutMs: 10 });
  assert.equal(evalTimedOut.status, "not_observed");
  assert.equal(evalTimedOut.reason, "live_axe_run_timeout");
  assert.deepEqual(evalTimeout.calls.removed, [91]);

  const timeout = tabStub({ status: "loading" });
  const timedOut = await runLiveAxeOnPage({ pageUrl: PAGE_URL, bindingOrigin: "https://school.instructure.com", chromeApi: timeout.api, timeoutMs: 10 });
  assert.equal(timedOut.status, "not_observed");
  assert.equal(timedOut.reason, "live_axe_load_timeout");
  assert.deepEqual(timeout.calls.removed, [91]);

  const redirect = tabStub({ url: "https://login.example.edu/signin" });
  const redirected = await runLiveAxeOnPage({ pageUrl: PAGE_URL, bindingOrigin: "https://school.instructure.com", chromeApi: redirect.api });
  assert.equal(redirected.reason, "live_axe_session_or_login_redirect");
  assert.deepEqual(redirect.calls.removed, [91]);

  const injection = tabStub({ failInjection: true });
  const failed = await runLiveAxeOnPage({ pageUrl: PAGE_URL, bindingOrigin: "https://school.instructure.com", chromeApi: injection.api });
  assert.equal(failed.reason, "live_axe_failed");
  assert.deepEqual(injection.calls.removed, [91]);
});

test("runLiveAxeOnPage refuses a page outside the connected origin without opening a tab", async () => {
  const stub = tabStub();
  await assert.rejects(
    () => runLiveAxeOnPage({ pageUrl: "https://other.example.edu/courses/42/pages/welcome", bindingOrigin: "https://school.instructure.com", chromeApi: stub.api }),
    (error) => error.message === "live_axe_page_url_refused",
  );
  assert.equal(stub.calls.created, 0);
});

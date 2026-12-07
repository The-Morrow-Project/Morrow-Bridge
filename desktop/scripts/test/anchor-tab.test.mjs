import assert from "node:assert/strict";
import test from "node:test";
import {
  ANCHOR_TAB_RELOAD_TIMEOUT_MS,
  holdAnchorTab,
  releaseAnchorTab,
  wakeAnchorTab,
} from "../../connector/extension/src/anchor-tab.js";

/**
 * A Chrome tabs stub that records every call in order. `completeAfterReload`
 * sends the update Chrome sends when a discarded tab has loaded again.
 */
function tabsFixture({ discarded = false, completeAfterReload = true, reloadFails = false, getAfterReload } = {}) {
  const calls = [];
  const listeners = [];
  let tab = { id: 9, url: "https://school.instructure.com/courses/42", discarded };
  return {
    calls,
    tab: () => tab,
    update: async (tabId, properties) => {
      calls.push(["update", tabId, properties]);
      return { ...tab, ...properties };
    },
    get: async (tabId) => {
      calls.push(["get", tabId]);
      return tabId === 9 ? { ...tab } : null;
    },
    reload: async (tabId) => {
      calls.push(["reload", tabId]);
      if (reloadFails) throw new Error("no tab");
      if (getAfterReload) {
        Object.assign(tab, getAfterReload);
      } else {
        tab = { ...tab, discarded: false };
      }
      if (completeAfterReload) {
        for (const listener of listeners) listener(tabId, { status: "loading" });
        for (const listener of listeners) listener(tabId, { status: "complete" });
      }
    },
    onUpdated: {
      addListener: (listener) => listeners.push(listener),
      removeListener: (listener) => {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      },
    },
    listenerCount: () => listeners.length,
  };
}

test("attach keeps the anchor tab out of Chrome's discard set and release restores it", async () => {
  const tabs = tabsFixture();
  assert.equal(await holdAnchorTab(9, tabs), true);
  assert.deepEqual(tabs.calls.at(-1), ["update", 9, { autoDiscardable: false }]);
  assert.equal(await releaseAnchorTab(9, tabs), true);
  assert.deepEqual(tabs.calls.at(-1), ["update", 9, { autoDiscardable: true }]);
});

test("a missing tabs namespace or a closed tab never throws on attach or release", async () => {
  assert.equal(await holdAnchorTab(9, {}), false);
  assert.equal(await releaseAnchorTab(9, {}), false);
  const closed = {
    get: async () => null,
    update: async () => { throw new Error("No tab with id: 9."); },
  };
  assert.equal(await holdAnchorTab(9, closed), false);
  assert.equal(await releaseAnchorTab(9, closed), false);
});

test("a live anchor tab is not reloaded", async () => {
  const tabs = tabsFixture();
  assert.equal(await wakeAnchorTab(9, { tabs }), true);
  assert.equal(tabs.calls.some(([name]) => name === "reload"), false);
});

test("a discarded anchor tab reloads and waits for complete before the caller injects", async () => {
  const tabs = tabsFixture({ discarded: true });
  const events = [];
  const originalReload = tabs.reload;
  tabs.reload = async (tabId) => {
    events.push("reload");
    await originalReload(tabId);
  };
  const listener = (tabId, changeInfo) => { if (changeInfo?.status === "complete") events.push("complete"); };
  tabs.onUpdated.addListener(listener);
  tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo?.status === "complete") events.push("injected-after-complete");
  });
  assert.equal(await wakeAnchorTab(9, { tabs }), true);
  assert.equal(events[0], "reload");
  assert.equal(events[1], "complete");
  assert.equal(events[2], "injected-after-complete");
  // The helper removes its own listener and leaves the caller's listeners in place.
  assert.equal(tabs.listenerCount(), 2);
});

test("a discarded anchor tab with no update event falls back to polling the tab state", async () => {
  const tabs = tabsFixture({ discarded: true, completeAfterReload: false });
  tabs.onUpdated.addListener = undefined;
  assert.equal(await wakeAnchorTab(9, { tabs, timeoutMs: 1_000 }), true);
  assert.equal(tabs.calls.some(([name]) => name === "reload"), true);
});

test("a reload that never completes times out instead of injecting into a placeholder", async () => {
  const tabs = tabsFixture({ discarded: true, completeAfterReload: false });
  await assert.rejects(
    wakeAnchorTab(9, { tabs, timeoutMs: 20 }),
    /anchor_tab_reload_timeout/,
  );
  assert.equal(ANCHOR_TAB_RELOAD_TIMEOUT_MS, 20_000);
});

test("a closed anchor tab is reported, not injected into", async () => {
  const tabs = tabsFixture();
  tabs.get = async () => null;
  assert.equal(await wakeAnchorTab(9, { tabs }), false);
});

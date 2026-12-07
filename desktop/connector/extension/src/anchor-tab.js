/**
 * Chrome Memory Saver discards an idle tab and reloads it on the next visit.
 * A course connection is anchored to one open tab, so a discarded anchor would
 * make every read and change fail until a person opened that tab again.
 *
 * These helpers keep an anchor tab out of the discard set while a course is
 * connected, and wake it before any injection when Chrome discarded it anyway.
 * Every call tolerates a missing Chrome namespace or a closed tab, because a
 * harness and a just-closed tab both reach them.
 */

export const ANCHOR_TAB_RELOAD_TIMEOUT_MS = 20_000;

/** Reads the tabs namespace from an explicit argument or the worker global. */
function tabsArea(tabs) {
  if (tabs && typeof tabs.get === "function") return tabs;
  const chromeTabs = globalThis.chrome?.tabs;
  return chromeTabs && typeof chromeTabs.get === "function" ? chromeTabs : null;
}

/**
 * Keeps one anchor tab out of Chrome's discard set. Returns false, never
 * throws, when Chrome has no tabs API or the tab is already closed.
 */
export async function holdAnchorTab(tabId, tabs = undefined) {
  if (!Number.isInteger(tabId)) return false;
  const area = tabsArea(tabs);
  if (typeof area?.update !== "function") return false;
  try {
    await area.update(tabId, { autoDiscardable: false });
    return true;
  } catch {
    return false;
  }
}

/**
 * Lets Chrome discard the tab again when the anchor is released or unpaired.
 * The tab may be gone, which is not a failure.
 */
export async function releaseAnchorTab(tabId, tabs = undefined) {
  if (!Number.isInteger(tabId)) return false;
  const area = tabsArea(tabs);
  if (typeof area?.update !== "function") return false;
  try {
    await area.update(tabId, { autoDiscardable: true });
    return true;
  } catch {
    return false;
  }
}

function waitForTabComplete(area, tabId, timeoutMs) {
  let finish = () => {};
  const promise = new Promise((resolve, reject) => {
    let settled = false;
    finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      area.onUpdated?.removeListener?.(listener);
      callback(value);
    };
    const listener = (updatedId, changeInfo) => {
      if (updatedId === tabId && changeInfo?.status === "complete") finish(resolve, true);
    };
    const timer = setTimeout(() => finish(reject, new Error("anchor_tab_reload_timeout")), timeoutMs);
    area.onUpdated.addListener(listener);
  });
  return { promise, cancel: () => finish(() => {}, undefined) };
}

async function pollTabAwake(area, tabId, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started <= timeoutMs) {
    const tab = await area.get?.(tabId).catch(() => null);
    if (tab && tab.discarded !== true) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("anchor_tab_reload_timeout");
}

/**
 * Wakes an anchor tab before an injection. A live tab returns at once. A
 * discarded tab is reloaded, and this waits for Chrome's `complete` update so
 * the injected script never runs against the empty reload placeholder.
 */
export async function wakeAnchorTab(tabId, { tabs = undefined, timeoutMs = ANCHOR_TAB_RELOAD_TIMEOUT_MS } = {}) {
  if (!Number.isInteger(tabId)) return false;
  const area = tabsArea(tabs);
  if (!area) return false;
  const tab = await area.get(tabId).catch(() => null);
  if (!tab) return false;
  if (tab.discarded !== true) return true;
  if (typeof area.reload !== "function") throw new Error("anchor_tab_reload_unavailable");
  if (typeof area.onUpdated?.addListener === "function") {
    const complete = waitForTabComplete(area, tabId, timeoutMs);
    try {
      await area.reload(tabId);
    } catch (error) {
      complete.cancel();
      throw error;
    }
    await complete.promise;
    return true;
  }
  await area.reload(tabId);
  await pollTabAwake(area, tabId, timeoutMs);
  return true;
}

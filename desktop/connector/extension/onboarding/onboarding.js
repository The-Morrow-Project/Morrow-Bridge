import { problemCode, problemText } from "../src/bridge-problem-copy.js";
import { SETUP_CHECK_IDS, SETUP_MODE_KEY, setupGuideState, shouldRefreshForStorageChange } from "./onboarding-state.js";

const guideMode = document.querySelector("#guide-mode");
const consentAction = document.querySelector("#consent-action");
const consentDetail = document.querySelector("#consent-detail");
const dataDisclosure = document.querySelector("#data-disclosure");
const setupContent = document.querySelector("#setup-content");
const courseAccessMode = document.querySelector("#course-access-mode");
const courseAccessHelp = document.querySelector("#course-access-help");
const quickMode = document.querySelector("#quick-mode");
const guidePanel = document.querySelector("#guide-panel");
const quickPanel = document.querySelector("#quick-panel");
const readinessTitle = document.querySelector("#readiness-title");
const readinessDetail = document.querySelector("#readiness-detail");
const checkLines = Object.fromEntries(SETUP_CHECK_IDS.map((id) => [id, document.querySelector(`#${id}-check`)]));
const statusDot = document.querySelector("#status-dot");
const nextTitle = document.querySelector("#next-title");
const nextDetail = document.querySelector("#next-detail");
const openSettings = document.querySelector("#open-settings");
const reconnectMorrow = document.querySelector("#reconnect-morrow");
const takeOverMorrow = document.querySelector("#take-over-morrow");
const reloadBridge = document.querySelector("#reload-bridge");
const quickOpenSettings = document.querySelector("#quick-open-settings");
const error = document.querySelector("#error");

// Four triggers can fire together: returning to the tab raises both visibilitychange and focus, and
// the service worker writes storage and sends its message for one change. One read answers them all.
const REFRESH_DELAY_MS = 250;
let refreshTimer = null;
let readGeneration = 0;
let consentInFlight = false;
let lastConsentRequired = null;
let accessInFlight = false;

// Every failure the service worker answers carries its own code, and this guide keeps that code as
// the error it raises, so the page can name the state and the next action.
async function message(type, fields = {}) {
  const response = await chrome.runtime.sendMessage({ type, ...fields });
  if (!response?.ok) throw new Error(response?.code || response?.error || "bridge_request_failed");
  return response.result;
}

// A null status means the status read failed. setupGuideState states that in every line it fills.
function render(status) {
  const consentRequired = status?.consentRequired === true;
  consentAction.hidden = !consentRequired;
  consentDetail.hidden = !consentRequired;
  // The disclosure stays open while it is the agreement a person is reading. Once they agree it
  // folds away, one select from being read again, and stays as they leave it after that.
  if (consentRequired !== lastConsentRequired) dataDisclosure.open = consentRequired;
  lastConsentRequired = consentRequired;
  setupContent.hidden = consentRequired;
  consentAction.disabled = consentInFlight;
  if (consentRequired) return;
  courseAccessMode.value = status?.courseAccessMode === "account" ? "account" : "selected";
  courseAccessMode.disabled = accessInFlight || !status;
  courseAccessHelp.textContent = courseAccessMode.value === "account"
    ? status?.accountCoursesLoading
      ? `Finding available courses… ${status.discoveredCourseCount || 0} found. Morrow keeps your previous course scope until the scan is complete. You can close this page; discovery continues automatically.`
      : "Ask your assistant to work in one or many available courses. Give it a course name, course ID, or course link. Edit and Ask first still control changes."
    : "Morrow can use only the courses you allow. Choose them once in Courses & access.";
  const state = setupGuideState(status);
  statusDot.classList.toggle("ready", state.tone === "ready");
  statusDot.classList.toggle("waiting", state.tone === "waiting");
  readinessTitle.textContent = state.heading;
  readinessDetail.textContent = state.summary;
  for (const check of state.checks) {
    checkLines[check.id].textContent = check.text;
    checkLines[check.id].setAttribute("data-done", check.done ? "true" : "false");
  }
  nextTitle.textContent = state.title;
  nextDetail.textContent = state.detail;
  openSettings.hidden = !state.canOpenSettings;
  reconnectMorrow.hidden = !state.canReconnect;
  takeOverMorrow.hidden = !state.canTakeOver;
  reloadBridge.hidden = !state.canReload;
}

// The cause reaches the page, not only the console: one code becomes what happened, why, and the
// one next step, from connector/extension/src/bridge-problem-copy.js.
function showError(cause) {
  const code = problemCode(cause);
  error.hidden = false;
  error.textContent = problemText(code);
  console.warn("Morrow setup status failed", code, cause);
}

function clearError() {
  error.hidden = true;
  error.textContent = "";
}

function setMode(mode) {
  const quick = mode === "quick";
  guideMode.setAttribute("aria-pressed", String(!quick));
  quickMode.setAttribute("aria-pressed", String(quick));
  guidePanel.hidden = quick;
  quickPanel.hidden = !quick;
}

async function saveMode(mode) {
  setMode(mode);
  await chrome.storage.local.set({ [SETUP_MODE_KEY]: mode });
}

courseAccessMode.addEventListener("change", async () => {
  if (accessInFlight) return;
  accessInFlight = true;
  courseAccessMode.disabled = true;
  try {
    await message("morrow_course_access_set", { mode: courseAccessMode.value });
    await refresh();
  } catch (cause) {
    await refresh();
    showError(cause);
  } finally {
    accessInFlight = false;
    courseAccessMode.disabled = false;
  }
});

// A status read reaches the course tab, so a slow one can still be open when the next starts. The
// newest read owns the page: an earlier answer never replaces a later one.
async function refresh() {
  const generation = (readGeneration += 1);
  try {
    const status = await message("morrow_status");
    if (generation !== readGeneration) return;
    render(status);
    clearError();
  } catch (cause) {
    if (generation !== readGeneration) return;
    render(null);
    showError(cause);
  }
}

function scheduleRefresh() {
  if (refreshTimer !== null) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void refresh();
  }, REFRESH_DELAY_MS);
}

guideMode.addEventListener("click", () => { void saveMode("guide"); });
quickMode.addEventListener("click", () => { void saveMode("quick"); });
consentAction.addEventListener("click", async () => {
  if (consentInFlight) return;
  consentInFlight = true;
  consentAction.disabled = true;
  try {
    await message("morrow_course_data_consent_accept");
    clearError();
    await refresh();
  } catch (cause) {
    showError(cause);
  } finally {
    consentInFlight = false;
    consentAction.disabled = false;
  }
});
openSettings.addEventListener("click", () => { void chrome.runtime.openOptionsPage(); });
// Morrow refused the saved connection, so this connects again, in the one step the person selects.
reconnectMorrow.addEventListener("click", async () => {
  reconnectMorrow.disabled = true;
  try {
    await message("morrow_pair");
    clearError();
    await refresh();
  } catch (cause) {
    showError(cause);
  } finally {
    reconnectMorrow.disabled = false;
  }
});
// Another Chrome profile holds the Morrow connection. This moves it here, in the one step the
// person selects; the other profile then waits.
takeOverMorrow.addEventListener("click", async () => {
  takeOverMorrow.disabled = true;
  try {
    await message("morrow_bridge_takeover");
    clearError();
    await refresh();
  } catch (cause) {
    showError(cause);
  } finally {
    takeOverMorrow.disabled = false;
  }
});
// Morrow expects a different Morrow Bridge build. One press reloads the extension with its
// installed code, the same one-press recovery the popup offers; the saved connection reconnects
// by itself after the reload.
reloadBridge.addEventListener("click", () => {
  chrome.runtime.reload();
});
quickOpenSettings.addEventListener("click", () => { void chrome.runtime.openOptionsPage(); });
document.addEventListener("visibilitychange", () => { if (!document.hidden) scheduleRefresh(); });
window.addEventListener("focus", () => scheduleRefresh());
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (shouldRefreshForStorageChange(changes, areaName)) scheduleRefresh();
});
chrome.runtime.onMessage.addListener((incoming) => {
  if (incoming?.type === "morrow_bridge_status_changed") scheduleRefresh();
});

const saved = await chrome.storage.local.get(SETUP_MODE_KEY);
setMode(saved[SETUP_MODE_KEY] === "quick" ? "quick" : "guide");
await refresh();

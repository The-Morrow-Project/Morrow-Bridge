import { problemText } from "../src/bridge-problem-copy.js";
import { educatorStatus } from "../src/educator-status.js";
import { activeEditBindings, canChooseCourses, connectedCourseRows, controlState, courseCanEdit, currentBinding, currentPlatform, currentSiteAnchor, detailText, editBannerText, nextError, openPlatformLabel, pendingReviews, pendingUnresolved, platformClosed, primaryAction, primaryLabel, reviewButtonLabel, runtimeNeedsReload, statusAnnouncement, unresolvedButtonLabel } from "./popup-view.js";

const primary = document.querySelector("#primary");
const consentAction = document.querySelector("#consent-action");
const consentDetail = document.querySelector("#consent-detail");
const dataDisclosure = document.querySelector("#data-disclosure");
const privacyLink = document.querySelector("#privacy-link");
const connectionContent = document.querySelector("#connection-content");
const courseAccess = document.querySelector("#course-access");
const courseAccessMenu = document.querySelector("#course-access-menu");
const courseAccessCourse = document.querySelector("#course-access-course");
const openPlatformAction = document.querySelector("#open-platform-action");
const settingsButton = document.querySelector("#settings-button");
const pulse = document.querySelector("#pulse");
const statusHeadline = document.querySelector("#status-headline");
const statusDetail = document.querySelector("#status-detail");
const detail = document.querySelector("#detail");
const error = document.querySelector("#error");
const announcement = document.querySelector("#status-announcement");
const account = document.querySelector("#account");
const accountLabel = document.querySelector("#account-label");
const accountOrigin = document.querySelector("#account-origin");
const notice = document.querySelector("#notice");
const editingSettings = document.querySelector("#editing-settings");
const askPrivately = document.querySelector("#ask-privately");
const setupGuide = document.querySelector("#setup-guide");
const reloadBridge = document.querySelector("#reload-bridge");
const editAccessBanner = document.querySelector("#edit-access-banner");
const editAccessBannerText = document.querySelector("#edit-access-banner-text");
const askFirstAllCoursesButton = document.querySelector("#ask-first-all-courses");
const unresolvedWaiting = document.querySelector("#unresolved-waiting");
const unresolvedCount = document.querySelector("#unresolved-count");
const unresolvedList = document.querySelector("#unresolved-list");
const reviewsWaiting = document.querySelector("#reviews-waiting");
const reviewsWaitingTitle = document.querySelector("#reviews-waiting-title");
const reviewsCount = document.querySelector("#reviews-count");
const reviewsList = document.querySelector("#reviews-list");
const coursesSection = document.querySelector("#courses");
const coursesTitle = document.querySelector("#courses-title");
const coursesList = document.querySelector("#courses-list");
const allCoursesButton = document.querySelector("#all-courses");
let current = null;
let actionInFlight = false;
let banner = null;
let readGeneration = 0;
let detectedProvider = null;
let editActive = [];
let editBindings = [];
let lastKnownReviews = [];
let lastKnownUnresolved = [];
let lastKnownEditBindings = [];
let openPlatformProgressVisible = false;

// Every failure the service worker answers carries its own code, and the popup keeps that code as
// the error it raises, so one state reaches the banner instead of one generic sentence.
async function message(type, fields = {}) {
  const response = await chrome.runtime.sendMessage({ type, ...fields });
  if (!response?.ok) throw new Error(response?.code || response?.error || "bridge_request_failed");
  return response.result;
}

function openCourseSelection() {
  void chrome.runtime.openOptionsPage();
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>'"]/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;"
  })[character]);
}

// Track B #5: the changes Morrow could not confirm. They block their target, so they sit above the
// reviews that wait. A click runs the same read-only Check again the runtime offers; it never
// replays or closes a change.
function renderUnresolved(status) {
  const fresh = pendingUnresolved(status);
  if (status?.connected === true && fresh.length > 0) lastKnownUnresolved = fresh;
  const stale = runtimeNeedsReload(status) && fresh.length === 0 && lastKnownUnresolved.length > 0;
  const rows = stale ? lastKnownUnresolved : fresh;
  unresolvedWaiting.hidden = rows.length === 0;
  unresolvedCount.textContent = rows.length > 0 ? String(rows.length) : "";
  unresolvedList.innerHTML = rows
    .map((entry) => `<li class="list-row unresolved-row"><span class="unresolved-row-label">${escapeHtml(entry.label)}</span><button type="button" class="link-button" data-review-url="${escapeHtml(entry.url)}">${escapeHtml(unresolvedButtonLabel())}</button></li>`)
    .join("");
}

// WI-2.4 (D1b): the reviews that wait. The Bridge never opens one by itself; a click opens the
// named address, and reuses an already open tab at that address rather than collecting a second one.
// On a version mismatch the queue would otherwise vanish: the last-known reviews stay visible,
// labeled as possibly out of date, until the reload reconnects.
function renderReviews(status) {
  const fresh = pendingReviews(status);
  if (status?.connected === true && fresh.length > 0) lastKnownReviews = fresh;
  const stale = runtimeNeedsReload(status) && fresh.length === 0 && lastKnownReviews.length > 0;
  const reviews = stale ? lastKnownReviews : fresh;
  reviewsWaitingTitle.textContent = stale ? "Waiting for your review (may be out of date)" : "Waiting for your review";
  reviewsWaiting.hidden = reviews.length === 0;
  reviewsCount.textContent = reviews.length > 0 ? String(reviews.length) : "";
  reviewsList.innerHTML = reviews
    .map((review) => `<button type="button" class="secondary" data-review-url="${escapeHtml(review.url)}">${escapeHtml(reviewButtonLabel(review))}</button>`)
    .join("");
}

async function openReview(url) {
  const expected = new URL(url);
  const candidates = await chrome.tabs.query({ url: `${url}*` });
  const existing = candidates.find((tab) => {
    let candidate;
    try { candidate = new URL(tab.url); } catch { return false; }
    return candidate.origin === expected.origin && candidate.pathname === expected.pathname && !candidate.hash
      && [...candidate.searchParams.keys()].every((key) => key === "presence");
  });
  if (existing?.id !== undefined) {
    await chrome.tabs.update(existing.id, { active: true });
    if (Number.isInteger(existing.windowId)) await chrome.windows.update(existing.windowId, { focused: true });
    return;
  }
  await chrome.tabs.create({ url });
}

/** WI-1.4: the "Ask first in all courses" banner, shown while any connection can act with no review. */
function renderEditBanner() {
  const text = editBannerText(editActive.length);
  editAccessBanner.hidden = text === null;
  if (text !== null) editAccessBannerText.textContent = text;
}

// WI-5.8: the popup as home. Up to 5 connected courses with their own D7 state text, then "All
// courses", which opens Courses & access. The list needs no per-row action: opening or switching a
// course belongs to the status card and to Courses & access, not to this glance.
function renderCourses() {
  const stale = runtimeNeedsReload(current) && editBindings.length === 0 && lastKnownEditBindings.length > 0;
  const { shown } = connectedCourseRows(stale ? lastKnownEditBindings : editBindings);
  coursesTitle.textContent = stale ? "Your courses (may be out of date)" : "Your courses";
  coursesSection.hidden = shown.length === 0 || current?.courseAccessMode === "account";
  coursesList.innerHTML = shown
    .map((row) => `<li class="list-row course-row"><span class="course-row-name">${escapeHtml(row.name)}</span></li>`)
    .join("");
  allCoursesButton.hidden = shown.length === 0;
}

// The current course's own access. It is a pop-up menu, not a segmented control: choosing Ask first
// returns the course to review, and Edit or More open Courses & access, where every grant lives.
function renderCourseAccess() {
  const binding = currentBinding(current);
  const editBinding = binding && Array.isArray(editBindings)
    ? editBindings.find((entry) => entry?.sourceBindingId === binding.sourceBindingId)
    : null;
  const show = current?.paired === true && current?.connected === true && binding?.runtimeVerified === true;
  courseAccess.hidden = !show;
  if (!show) return;
  courseAccessCourse.textContent = binding.courseName || "This course";
  courseAccessMenu.setAttribute("aria-label", `Course access for ${binding.courseName || "this course"}`);
  courseAccessMenu.value = editBinding && courseCanEdit(editBinding) ? "edit" : "ask";
}

function setStateDot(state) {
  for (const name of ["ready", "action", "paused", "working"]) pulse.classList.toggle(name, state === name);
}

// One status card, one set of words. educatorStatus owns the vocabulary; a couple of states it does
// not model (a connected site with no course yet, a selected course whose tab is closed) get the
// popup's own line so the card never says "Set up Morrow" once setup is done.
function statusCard(status, unresolvedTotal, reviewTotal, detected) {
  if (!status) return { state: "working", headline: "Can't read the connection.", detail: detailText(null) };
  const binding = currentBinding(status);
  const anchor = currentSiteAnchor(status);
  const closed = platformClosed(status);
  const canChoose = canChooseCourses(status, binding, anchor);
  const editBinding = binding && Array.isArray(editBindings)
    ? editBindings.find((entry) => entry?.sourceBindingId === binding.sourceBindingId)
    : null;
  const allBindings = Array.isArray(status.bindings) ? status.bindings : [];
  const editCourseCount = allBindings.filter((entry) => {
    const policy = editBindings.find((candidate) => candidate?.sourceBindingId === entry?.sourceBindingId);
    return courseCanEdit(policy);
  }).length;
  const educator = educatorStatus({
    consentRequired: status.consentRequired === true,
    unresolvedCount: unresolvedTotal,
    reviewCount: reviewTotal,
    tabClosed: closed,
    otherProfileOwnsConnection: status.otherProfileOwnsConnection === true,
    reconnectRequired: status.otherProfileOwnsConnection !== true && (status.authenticationFailed === true || (status.paired === true && status.connected !== true && status.connecting !== true && !runtimeNeedsReload(status))),
    reloadRequired: runtimeNeedsReload(status),
    connecting: status.connecting === true && status.connected !== true && status.paired === true,
    paired: status.paired === true,
    connected: status.connected === true,
    courseVerified: binding?.runtimeVerified === true,
    courseName: binding?.courseName,
    courseCount: status.bindingCount || allBindings.length,
    editCourseCount: editBindings.length > 0 ? editCourseCount : undefined,
    platformName: currentPlatform(status, detected),
    accessMode: editBinding && courseCanEdit(editBinding) ? "edit" : "plan",
  });
  if (status.paired === true && status.connected === true && status.courseAccessMode === "account" && !binding && anchor?.runtimeVerified === true) {
    return { state: "working", headline: "Finding courses.", detail: "Morrow has not found courses for this account yet." };
  }
  if (status.paired === true && status.connected === true && binding?.runtimeVerified !== true && !closed && educator.state !== "ready") {
    if (canChoose) {
      return { state: "action", headline: "Choose a course.", detail: "Choose the courses Morrow may use. A course starts in Edit, within your own account's permissions." };
    }
    const platform = currentPlatform(status, detected);
    return { state: "action", headline: platform ? `Connect ${platform}.` : "Connect a course.", detail: "Open a Canvas or Moodle course in Chrome, then connect it to Morrow." };
  }
  return educator;
}

// The mismatch step names this Bridge's own build without another round trip: the manifest
// version is already here, while the version Morrow expects arrives only in the status the
// worker returned, when it carries one (popup-view.js reads both from that status).
function statusWithBridgeVersion(status) {
  if (!status || typeof status !== "object" || typeof status.bridgeVersion === "string") return status;
  const manifest = typeof chrome?.runtime?.getManifest === "function" ? chrome.runtime.getManifest() : null;
  const version = typeof manifest?.version === "string" ? manifest.version.trim() : "";
  return version ? { ...status, bridgeVersion: version } : status;
}

function render(status) {
  current = status;
  const nextAnnouncement = statusAnnouncement(status);
  if (announcement.textContent !== nextAnnouncement) announcement.textContent = nextAnnouncement;
  const consentRequired = status?.consentRequired === true;
  consentAction.hidden = !consentRequired;
  consentDetail.hidden = !consentRequired;
  connectionContent.hidden = consentRequired;
  consentAction.disabled = actionInFlight;
  // WI-5.8: the full data-use text shows only until the person accepts it. After that this popup
  // keeps one link to it, "What Morrow Bridge can read", instead of repeating the paragraph.
  dataDisclosure.hidden = !consentRequired;
  privacyLink.hidden = consentRequired;
  const unresolvedRows = pendingUnresolved(status);
  const reviewRows = pendingReviews(status);
  const card = statusCard(status, unresolvedRows.length, reviewRows.length, detectedProvider);
  setStateDot(card.state);
  statusHeadline.textContent = card.headline;
  statusDetail.textContent = card.detail;
  if (consentRequired) {
    unresolvedWaiting.hidden = true;
    reviewsWaiting.hidden = true;
    coursesSection.hidden = true;
    courseAccess.hidden = true;
    editAccessBanner.hidden = true;
    if (askPrivately) askPrivately.hidden = true;
    allCoursesButton.hidden = true;
    primary.hidden = true;
    openPlatformAction.hidden = true;
    detail.textContent = "";
    return;
  }
  renderUnresolved(status);
  renderReviews(status);
  renderEditBanner();
  const binding = currentBinding(status);
  const anchor = currentSiteAnchor(status);
  const canChoose = canChooseCourses(status, binding, anchor);
  const runtimeReady = status?.connected === true && !runtimeNeedsReload(status);
  account.hidden = !binding && !anchor;
  if (binding || anchor) {
    const accountAccess = status?.courseAccessMode === "account";
    accountLabel.textContent = accountAccess ? "Paired account" : "Connected site";
    accountOrigin.textContent = accountAccess
      ? status.accountCoursesLoading ? `Finding available courses… ${status.discoveredCourseCount || 0} found` : `${anchor?.origin || binding?.origin || "Learning platform"} · ${status.bindingCount || status.bindings?.length || 0} courses available`
      : anchor?.origin || binding?.origin || `${anchor?.provider === "moodle" ? "Moodle" : anchor?.provider === "canvas" ? "Canvas" : "Learning platform"}`;
  }
  renderCourses();
  renderCourseAccess();
  const accountEmpty = status?.courseAccessMode === "account" && !binding;
  const showOpenPlatform = status?.paired === true && status?.connected === true && !runtimeNeedsReload(status) && !canChoose && !accountEmpty && Boolean(binding || anchor);
  openPlatformAction.hidden = !showOpenPlatform;
  if (showOpenPlatform) {
    openPlatformAction.textContent = openPlatformLabel(status, binding, anchor, openPlatformProgressVisible);
    openPlatformAction.setAttribute("aria-busy", String(openPlatformProgressVisible));
  }
  if (askPrivately) askPrivately.hidden = false;
  setupGuide.hidden = runtimeNeedsReload(status);
  // A stale Bridge worker is the common version mismatch, and one press restarts it with the
  // installed code. When the Morrow app itself is the older side, reloading changes nothing and
  // the setup guide above stays the way forward.
  reloadBridge.hidden = !runtimeNeedsReload(status);
  const primaryText = primaryLabel(status, detectedProvider);
  primary.hidden = showOpenPlatform || primaryText === "";
  primary.textContent = primaryText;
  const connectionLine = status?.connected === true && !runtimeNeedsReload(status) && (binding ? binding.runtimeVerified === true : anchor?.runtimeVerified === true)
    ? connectedAtText(binding?.lastSeenAt ?? anchor?.lastSeenAt)
    : "";
  detail.textContent = [detailText(statusWithBridgeVersion(status), detectedProvider), connectionLine].filter(Boolean).join(" ");
  updateControls(status);
}

/** The Bridge records lastSeenAt when the course or its site is connected, and at no other time. */
function connectedAtText(lastSeenAt) {
  const date = new Date(typeof lastSeenAt === "number" && Number.isFinite(lastSeenAt) ? lastSeenAt : NaN);
  if (Number.isNaN(date.getTime())) return "";
  return `Connected on ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" }).format(date)}.`;
}

function updateControls(status = current) {
  consentAction.disabled = actionInFlight;
  settingsButton.disabled = false;
  if (askPrivately) askPrivately.disabled = actionInFlight;
  if (status?.consentRequired === true) return;
  const controls = controlState(status, { actionInFlight, detectedProvider });
  primary.disabled = controls.primaryDisabled;
  primary.setAttribute("aria-busy", String(controls.primaryBusy));
  openPlatformAction.disabled = controls.secondaryDisabled;
  reloadBridge.disabled = controls.secondaryDisabled;
  askFirstAllCoursesButton.disabled = controls.secondaryDisabled || editActive.length === 0;
  courseAccessMenu.disabled = controls.secondaryDisabled || courseAccess.hidden;
}

function focusFirstConnectionAction() {
  for (const control of [reloadBridge, primary, openPlatformAction, editingSettings, setupGuide]) {
    if (!control.hidden && !control.disabled) {
      control.focus();
      return;
    }
  }
}

async function refresh() {
  const generation = ++readGeneration;
  try {
    const status = await message("morrow_status");
    if (generation !== readGeneration) return;
    detectedProvider = null;
    editActive = [];
    editBindings = [];
    let editStatusFailure = null;
    // WI-1.4: morrow_status carries no editPermission per binding, so the popup reads the same
    // command the settings page uses to learn which connections can act with no review. Skipped
    // while choosing courses: no course is selected yet, so no Edit access can exist. WI-5.8: the
    // same read also gives the course list its own name and D7 state, so the popup fetches nothing
    // extra to show it. A failed read is named: hiding it would hide Edit access that is on.
    if (status?.consentRequired !== true && status?.paired === true && status?.connected === true && !canChooseCourses(status)) {
      let editStatus = null;
      try {
        editStatus = await message("morrow_edit_policy_status");
      } catch (cause) {
        editStatusFailure = cause;
      }
      if (generation !== readGeneration) return;
      editActive = activeEditBindings(editStatus?.bindings);
      editBindings = Array.isArray(editStatus?.bindings) ? editStatus.bindings : [];
      if (editBindings.length > 0) lastKnownEditBindings = editBindings;
    }
    if (status?.consentRequired !== true && status?.paired === true && status?.connected === true && !canChooseCourses(status)
      && currentBinding(status)?.runtimeVerified !== true) {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const result = await message("morrow_detect_course_platform", { tabId: tab?.id }).catch(() => null);
      if (generation !== readGeneration) return;
      detectedProvider = result?.provider === "canvas" || result?.provider === "moodle" ? result.provider : null;
    }
    render(status);
    if (editStatusFailure) reportError("status", editStatusFailure);
    else reportSuccess("status");
  } catch (cause) {
    if (generation !== readGeneration) return;
    editActive = [];
    editBindings = [];
    render(null);
    reportError("status", cause);
  }
}

function applyError(next) {
  banner = next;
  error.hidden = !banner;
  error.textContent = banner ? problemText(banner.code) : "";
}

function reportError(source, cause) {
  applyError(nextError(banner, { source, cause }));
}

function reportSuccess(source) {
  applyError(nextError(banner, { source }));
}

function showNotice(text) {
  notice.hidden = false;
  notice.textContent = text;
}

function clearNotice() {
  notice.hidden = true;
  notice.textContent = "";
}

async function cancelCourseConnection(intentId) {
  await message("morrow_connect_course_cancel", { intentId }).catch(() => {});
}

async function authorizeActiveCanvasTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url?.startsWith("https://")) throw new Error("course_tab_missing");
  const intent = await message("morrow_connect_course_prepare", { tabId: tab.id });
  let granted = false;
  try {
    granted = await chrome.permissions.request({ origins: intent.origins });
  } catch {
    // Chrome refused to open its own request, so the person never answered it.
    await cancelCourseConnection(intent.id);
    throw new Error("course_permission_prompt_missing");
  }
  if (!granted) {
    await cancelCourseConnection(intent.id);
    throw new Error("course_permission_denied");
  }
  const completed = await message("morrow_connect_course_complete", { intentId: intent.id });
  // The worker answers ok with completed:false when the prepared connection is gone: pairing
  // started again, Morrow disconnected, or the tab changed before the claim. That is a failure
  // with its own code, never a success with the notice cleared.
  if (completed?.completed === false) throw new Error("course_connection_superseded");
  return completed;
}

async function runAction(action, onSuccess = () => {}) {
  if (actionInFlight) return;
  actionInFlight = true;
  updateControls();
  try {
    const result = await action();
    reportSuccess("action");
    onSuccess(result);
    await refresh();
  } catch (cause) {
    reportError("action", cause);
  } finally {
    actionInFlight = false;
    updateControls();
  }
}

async function connectCanvasCourse() {
  return await authorizeActiveCanvasTab();
}

consentAction.addEventListener("click", async () => {
  if (actionInFlight) return;
  actionInFlight = true;
  let accepted = false;
  updateControls();
  try {
    await message("morrow_course_data_consent_accept");
    accepted = true;
    reportSuccess("action");
    await refresh();
  } catch (cause) {
    reportError("action", cause);
  } finally {
    actionInFlight = false;
    updateControls();
    if (accepted) focusFirstConnectionAction();
  }
});

primary.addEventListener("click", async () => {
  const action = primaryAction(current, detectedProvider).id;
  if (action === "retry") {
    if (current?.paired === true && current.connected !== true) await runAction(() => message("morrow_reconnect"));
    else await refresh();
    return;
  }
  if (action === "open_setup") {
    clearNotice();
    await runAction(() => message("morrow_open_setup"));
    return;
  }
  if (action === "choose_courses") {
    clearNotice();
    openCourseSelection();
    return;
  }
  if (action === "refresh_account") {
    await runAction(() => message("morrow_course_access_set", { mode: "account" }), () => clearNotice());
    return;
  }
  if (action === "pair") {
    await runAction(() => message("morrow_pair"), () => clearNotice());
    return;
  }
  if (action === "takeover") {
    await runAction(() => message("morrow_bridge_takeover"), () => clearNotice());
    return;
  }
  if (action !== "connect_course") return;
  await runAction(connectCanvasCourse, (result) => {
    clearNotice();
    if (result?.siteAnchorId && current?.courseAccessMode !== "account") openCourseSelection();
  });
});

// WI-1.1: opens the saved, already-permitted site itself. No permission prompt, because Chrome
// already granted this address; a sign-in is the only thing left that can still be necessary. The
// button disables at once, so a second click cannot start a second tab, but its text only changes
// to "Opening…" once the wait has run long enough to need it (WI-F.10): no flash of progress for a
// fast open. Matches settings.js's openSavedPlatform.
openPlatformAction.addEventListener("click", async () => {
  if (actionInFlight) return;
  const binding = currentBinding(current);
  const anchor = currentSiteAnchor(current);
  // A selected course opens only on its own site, never on another saved site that happens to be open.
  const siteAnchorId = binding ? binding.siteAnchorId : anchor?.siteAnchorId;
  if (!siteAnchorId) {
    reportError("action", new Error("platform_open_anchor_missing"));
    return;
  }
  const platform = currentPlatform(current);
  actionInFlight = true;
  openPlatformProgressVisible = false;
  updateControls();
  const revealTimer = setTimeout(() => {
    openPlatformProgressVisible = true;
    openPlatformAction.textContent = openPlatformLabel(current, binding, anchor, true);
    openPlatformAction.setAttribute("aria-busy", "true");
  }, 400);
  try {
    const result = await message("morrow_open_platform", binding?.sourceBindingId ? { siteAnchorId, sourceBindingId: binding.sourceBindingId } : { siteAnchorId });
    reportSuccess("action");
    if (result?.verified === false) showNotice(`Sign in to ${platform || "the learning platform"} in the tab that opened. Morrow continues after that.`);
    else clearNotice();
  } catch (cause) {
    reportError("action", cause);
  } finally {
    clearTimeout(revealTimer);
    actionInFlight = false;
    openPlatformProgressVisible = false;
    await refresh();
  }
});

reviewsList.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-review-url]");
  if (!button) return;
  void openReview(button.dataset.reviewUrl).catch((cause) => reportError("action", cause));
});

unresolvedList.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-review-url]");
  if (!button) return;
  void openReview(button.dataset.reviewUrl).catch((cause) => reportError("action", cause));
});

courseAccessMenu.addEventListener("change", async () => {
  if (actionInFlight) return;
  const binding = currentBinding(current);
  if (courseAccessMenu.value === "ask" && binding?.sourceBindingId) {
    await runAction(() => message("morrow_edit_policy_revoke", { sourceBindingId: binding.sourceBindingId }), () => showNotice("Done. Morrow asks first in this course."));
    return;
  }
  openCourseSelection();
  courseAccessMenu.value = binding && courseCanEdit(binding) ? "edit" : "ask";
});

askFirstAllCoursesButton.addEventListener("click", async () => {
  const bindings = editActive;
  if (!bindings.length) return;
  await runAction(async () => {
    // Every course is attempted even after a failure: earlier revokes already persist, and
    // stopping at the first failure would leave the rest unknown instead of reported.
    const revoked = [];
    const kept = [];
    for (const binding of bindings) {
      const name = binding.courseName || binding.sourceBindingId;
      try {
        const result = await message("morrow_edit_policy_revoke", { sourceBindingId: binding.sourceBindingId });
        (result?.revoked === true ? revoked : kept).push(name);
      } catch {
        kept.push(name);
      }
    }
    return { revoked, kept };
  }, ({ revoked, kept }) => {
    if (kept.length === 0) {
      showNotice("Done. Morrow asks first in all courses.");
      return;
    }
    showNotice(`Morrow asks first in ${revoked.length ? revoked.join(", ") : "none of these courses"}. Edit access removal was not confirmed for ${kept.join(", ")}.`);
    reportError("action", new Error("edit_policy_revoke_unconfirmed"));
  });
});

settingsButton.addEventListener("click", () => {
  openCourseSelection();
});

editingSettings.addEventListener("click", () => {
  openCourseSelection();
});

// The drawer opens without waiting for an assistant to call its tool. Morrow Bridge focuses or
// opens Courses & access, where the question can be sent or copied.
askPrivately?.addEventListener("click", () => {
  if (actionInFlight) return;
  actionInFlight = true;
  updateControls();
  void message("morrow_private_chat_ask")
    .then(() => globalThis.window?.close?.())
    .catch((cause) => reportError("action", cause))
    .finally(() => { actionInFlight = false; updateControls(); });
});

// "All courses" opens the same Courses & access page as the Settings button.
allCoursesButton.addEventListener("click", () => {
  openCourseSelection();
});

setupGuide.addEventListener("click", () => {
  void message("morrow_open_setup").catch((cause) => reportError("action", cause));
});

reloadBridge.addEventListener("click", () => {
  chrome.runtime.reload();
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void refresh();
});
window.addEventListener("focus", () => void refresh());
chrome.storage.onChanged.addListener((_changes, areaName) => {
  if (areaName === "local") void refresh();
});
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "morrow_bridge_status_changed") void refresh();
});

await refresh();

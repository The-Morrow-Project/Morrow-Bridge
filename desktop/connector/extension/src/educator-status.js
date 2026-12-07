/**
 * One educator vocabulary for every Morrow surface.
 *
 * Internal states ("model_loaded", "paired", "checking") never reach a person. Every surface maps
 * whatever it read to one of four states and one short line each:
 *
 * - ready: Morrow can work in the person's courses.
 * - action: one action from the person unblocks it.
 * - working: Morrow is checking or busy; no action.
 * - paused: Morrow stopped on purpose to keep courses safe.
 *
 * `educatorStatus(raw)` is pure. It reads only the flags below, in priority order, so a caller can
 * pass the union of what any surface knows and still get one stable answer.
 *
 * Paused:     writeHalt, accountMismatch, repairRequired, unresolvedCount > 0
 * Action:     consentRequired, signInRequired, reconnectRequired, reloadRequired,
 *             reviewWaiting (or reviewCount > 0)
 * Working:    connecting, checking, firstRead
 * Ready:      paired && connected && courseVerified
 *
 * Anything else is the first-run state, where one action starts setup.
 */

export const EDUCATOR_STATES = Object.freeze(["ready", "action", "working", "paused"]);

function result(state, headline, detail, action) {
  return Object.freeze({ state, headline, detail, action });
}

function changes(count) {
  return `${count} ${count === 1 ? "change" : "changes"}`;
}

export function educatorStatus(raw) {
  const value = raw && typeof raw === "object" ? raw : {};
  const courseCount = Number.isInteger(value.courseCount) ? value.courseCount : 0;
  const reviewCount = Number.isInteger(value.reviewCount) ? value.reviewCount : 0;
  const unresolvedCount = Number.isInteger(value.unresolvedCount) ? value.unresolvedCount : 0;

  if (value.writeHalt === true || value.accountMismatch === true || value.repairRequired === true || unresolvedCount > 0) {
    const detail = value.accountMismatch === true
      ? "The account Morrow is connected to is not the one it started with."
      : value.repairRequired === true
        ? "Morrow needs a repair before it can continue."
        : unresolvedCount > 0
          ? "A change could not be confirmed. Morrow stopped before doing anything else."
          : "Morrow stopped before it could confirm the last change.";
    return result("paused", "Morrow paused to keep your courses safe.", detail, value.repairRequired === true ? "Repair Morrow" : "Check again");
  }

  if (value.consentRequired === true) {
    return result("action", "Morrow needs your permission.", "Morrow reads the course pages your requests need, including student names and messages.", "Agree and continue");
  }
  if (value.signInRequired === true) {
    return result("action", "Sign in to your course.", "Open your course in Chrome and sign in, then check again.", "Open course");
  }
  if (value.otherProfileOwnsConnection === true) {
    return result("action", "Morrow is connected in another Chrome profile.", "This profile waits. Select Use Morrow in this profile to move the connection here.", "Use Morrow in this profile");
  }
  if (value.reconnectRequired === true) {
    return result("action", "Reconnect Morrow.", "The Morrow app is not connected to Morrow Bridge. Open the Morrow app, then select Reconnect.", "Reconnect");
  }
  if (value.reloadRequired === true) {
    return result("action", "Reload Morrow Bridge.", "Chrome loaded an older Morrow Bridge than the Morrow app on this computer.", "Reload Morrow Bridge");
  }
  if (value.tabClosed === true) {
    const platform = value.platformName || "Canvas or Moodle";
    return result("action", `Open your ${platform} tab.`, `This course is connected. Open its ${platform} tab to keep working, or select Open ${platform}.`, `Open ${platform}`);
  }
  if (value.reviewWaiting === true || reviewCount > 0) {
    const count = reviewCount > 0 ? reviewCount : 1;
    return result("action", `Action needed · ${changes(count)} to review`, "Morrow prepared a change and needs your approval before it saves it.", count === 1 ? "Review change" : "Review changes");
  }

  if (value.connecting === true) {
    return result("working", "Connecting Morrow.", "Morrow is connecting to Chrome and your assistant.", "Connecting");
  }
  if (value.checking === true) {
    return result("working", "Checking your courses.", "Morrow is checking the course state it needs. This takes a moment.", "Checking");
  }
  if (value.firstRead === true) {
    return result("working", "Reading your course.", "Morrow is reading the course pages your first request needs.", "Reading");
  }

  if (value.paired === true && value.connected === true && value.courseVerified === true) {
    const headline = courseCount > 1
      ? `Ready. Morrow is working in ${courseCount} courses.`
      : value.courseName
        ? `Ready · ${value.courseName}`
        : "Ready. Morrow can work in your course.";
    const platform = value.platformName || "course";
    const editCount = Number.isInteger(value.editCourseCount) ? value.editCourseCount : null;
    const detail = editCount === null
      ? value.accessMode === "plan"
        ? "Morrow asks before each change."
        : `Edit, within your ${platform} permissions.`
      : editCount === 0
        ? "Morrow asks before each change."
        : editCount >= courseCount
          ? `Edit, within your ${platform} permissions.`
          : `Morrow asks before most changes. ${editCount} ${editCount === 1 ? "course uses" : "courses use"} Edit without asking.`;
    return result("ready", headline, detail, "Open course");
  }

  return result("action", "Set up Morrow.", "Connect Morrow Bridge and one course to start.", "Start setup");
}

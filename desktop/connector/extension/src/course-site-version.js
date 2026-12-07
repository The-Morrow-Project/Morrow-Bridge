/**
 * The first Moodle release a Morrow route needs, and the plain refusal an
 * older site gets instead of a raw form or service failure.
 *
 * `mod_qbank` and `mod_subsection` arrived in Moodle 5.0, and the activity
 * overview service (`core_courseformat_get_overview_information`, rendered by
 * `courseformat/overview.php`) exists from 5.0 as well. A site older than that
 * still serves every standard read and action, so only these routes refuse.
 *
 * Every version here comes from Moodle's own release string, never from a
 * guess about a route's markup.
 */

/** The release floor for the 5.0-only routes. */
export const MOODLE_FIVE_MAJOR = 5;

/**
 * Numeric Moodle version controls this file understands. Moodle stores a
 * dotted release beside this number, so the number is only a fallback.
 */
const MOODLE_VERSION_CONTROLS = Object.freeze([
  Object.freeze({ control: 2020061500, major: 3, minor: 9 }),
  Object.freeze({ control: 2021051700, major: 3, minor: 10 }),
  Object.freeze({ control: 2021102500, major: 3, minor: 11 }),
  Object.freeze({ control: 2022041900, major: 4, minor: 0 }),
  Object.freeze({ control: 2022111800, major: 4, minor: 1 }),
  Object.freeze({ control: 2023042400, major: 4, minor: 2 }),
  Object.freeze({ control: 2023100900, major: 4, minor: 3 }),
  Object.freeze({ control: 2024042200, major: 4, minor: 4 }),
  Object.freeze({ control: 2024100700, major: 4, minor: 5 }),
  Object.freeze({ control: 2025041400, major: 5, minor: 0 }),
  Object.freeze({ control: 2025100600, major: 5, minor: 1 }),
  Object.freeze({ control: 2026042000, major: 5, minor: 2 }),
]);

/** Operation keys that need Moodle 5.0 because the activity overview service is 5.0. */
const MOODLE_OVERVIEW_OPERATION_KEYS = Object.freeze([
  "moodle.form.workshop.phase.read.v1",
  "moodle.form.choice.response_summary.read.v1",
  "moodle.form.feedback.response_summary.read.v1",
  "moodle.form.data.entry_summary.read.v1",
  "moodle.form.data.field.write.v1",
  "moodle.form.data.field.create.write.v1",
]);

const OVERVIEW_KEYS = new Set(MOODLE_OVERVIEW_OPERATION_KEYS);

function releaseFromNumeric(value) {
  if (!Number.isSafeInteger(value) || value < 1900000000) return null;
  let match = null;
  for (const entry of MOODLE_VERSION_CONTROLS) {
    if (value >= entry.control) match = entry;
  }
  return match ? { major: match.major, minor: match.minor, text: `${match.major}.${match.minor}` } : null;
}

/**
 * Reads the major and minor release from the text Moodle prints, such as
 * "4.5.3 (Build: 20241007)", "5.2.2+", or a bare numeric version control.
 * Returns null when the value is not a Moodle release.
 */
export function moodleSiteVersion(value) {
  if (Number.isSafeInteger(value)) return releaseFromNumeric(value);
  if (typeof value !== "string") return null;
  const text = value.trim();
  const dotted = /(?:^|[^0-9])(\d{1,2})\.(\d{1,2})(?:\.\d+)?(?:[^0-9]|$)/.exec(text);
  if (dotted) {
    const major = Number(dotted[1]);
    const minor = Number(dotted[2]);
    if (Number.isInteger(major) && Number.isInteger(minor) && major >= 1 && minor >= 0 && minor < 100) {
      return { major, minor, text: `${major}.${minor}` };
    }
  }
  const numeric = /(?:^|[^0-9])(\d{10,12})(?:[^0-9]|$)/.exec(text);
  return numeric ? releaseFromNumeric(Number(numeric[1])) : null;
}

/**
 * Whether one Morrow operation needs Moodle 5.0 or later. The check names the
 * route in its key or tool name, so a new 5.0-only operation is marked by the
 * same vocabulary Moodle uses.
 */
export function moodleFiveOnlyOperation(operation) {
  if (!operation || operation.provider !== "moodle") return false;
  const key = String(operation.key || "");
  const toolName = String(operation.toolName || "");
  if (OVERVIEW_KEYS.has(key)) return true;
  if (/(?:^|[._])qbank(?:[._]|$)/.test(key) || /subsection/.test(key)) return true;
  return /qbank/i.test(toolName) || /subsection/i.test(toolName);
}

/**
 * The exact sentence an educator sees when a 5.0-only route meets an older
 * site, or null when the route may run. An unread version never blocks a route
 * Morrow cannot prove is too old, because a false refusal would take away a
 * working action.
 */
export function moodleVersionRefusal(operation, version) {
  if (!moodleFiveOnlyOperation(operation)) return null;
  if (!version || !Number.isInteger(version.major) || !Number.isInteger(version.minor)) return null;
  if (version.major >= MOODLE_FIVE_MAJOR) return null;
  return `Your Moodle site is version ${version.major}.${version.minor}. This needs Moodle 5.0 or later.`;
}

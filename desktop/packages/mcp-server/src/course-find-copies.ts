/**
 * Course-wide location scan for one exact link or phrase.
 *
 * After a guarded text patch replaces a link, the same old link often remains on
 * a second page, assignment, discussion, classic quiz, module external URL, or
 * the course syllabus. This module reads those collections through the existing
 * catalog reads and returns locations only. Body text, the matched URL, and the
 * matched phrase never leave the gateway; a person sees which item still holds a
 * copy and how many times, never the content itself.
 *
 * Pagination follows the connector's own continuation token, not a truncated
 * array refusal, so a list longer than one browser read is resumed instead of
 * refused. There is no list cap: the caller's operation deadline is the only
 * bound, and a deadline that stops the scan reports `complete: false` with the
 * collections it did not finish.
 */

import { isJsonObject, sha256Json, type JsonObject } from "@morrow/contracts";
import { canvasReadResult } from "./canvas-read.js";
import { visibleText } from "./canvas-write-integrity.js";
import { resolveResultArtifact, type ResultArtifactPage } from "./result-artifacts.js";
import type { GatewayRuntime } from "./runtime.js";

export const COURSE_COPIES_SCHEMA = "morrow.course-copies.v1";

export type NeedleKind = "url" | "text";

export interface CourseCopyLocation {
  readonly kind: "page" | "assignment" | "discussion" | "quiz" | "syllabus" | "module_item";
  readonly id: string;
  readonly module_id?: string;
  readonly title: string;
  readonly count: number;
}

export interface CourseCopiesResult {
  readonly schema: typeof COURSE_COPIES_SCHEMA;
  readonly course_id: string;
  readonly needle_kind: NeedleKind;
  readonly locations: readonly CourseCopyLocation[];
  readonly scanned: readonly string[];
  readonly unread: readonly string[];
  readonly unscanned: readonly string[];
  readonly complete: boolean;
  readonly reason?: "deadline_reached" | "unread_collections";
}

export interface CourseCopiesInput {
  readonly source_binding_id: string;
  readonly course_id: string;
  readonly needle_kind: NeedleKind;
  readonly needle: string;
}

export interface CourseCopiesOptions {
  readonly signal?: AbortSignal;
  /** Epoch milliseconds after which the scan stops and reports incomplete. */
  readonly deadlineAt?: number;
  readonly exclude?: { readonly kind: string; readonly id: string };
}

export type CourseCopiesReadRuntime = Pick<
  GatewayRuntime,
  "searchCatalog" | "capabilityGet" | "callSourceOwned" | "resultPage"
>;

const COLLECTIONS = ["pages", "assignments", "discussions", "quizzes", "modules"] as const;
type Collection = typeof COLLECTIONS[number];

/**
 * Surfaces this scan never reads. They are always named so a person is never
 * told that no copy exists across a surface Morrow did not inspect.
 */
export const UNSCANNED_SURFACES: readonly string[] = Object.freeze([
  "announcements",
  "classic_quiz_questions",
  "new_quiz_items",
]);

const MAX_TITLE = 500;
const RAW_TEXT = new Set(["script", "style", "textarea", "title"]);
const SKIPPED_URL_ATTR_TAGS = new Set(["iframe", "object", "embed"]);
const TAG = /<!--[\s\S]*?-->|<(?:"[^"]*"|'[^']*'|[^'">])*>/g;
const TAG_NAME = /^<\s*(\/?)\s*([a-zA-Z][^\s/>]*)/;
const ATTRIBUTE = /([A-Za-z_:][-A-Za-z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g;
const IGNORED_SCHEMES = ["#", "mailto:", "tel:", "javascript:", "data:"];

/** The subset of an HTML character reference a Canvas URL actually carries. */
const NAMED_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  amp: "&",
  lt: "<",
  gt: ">",
  quot: "\"",
  apos: "'",
  nbsp: " ",
  "#39": "'",
});

export function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);?/gu, (entity: string, body: string): string => {
    if (body.startsWith("#")) {
      const code = body[1] === "x" || body[1] === "X"
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named === undefined ? entity : named;
  });
}

/**
 * Exact URL normalization: unescape HTML entities and trim, then ignore a scheme
 * that never points at course content. Perform no scheme or trailing-slash
 * rewriting.
 */
export function normalizeNeedle(kind: NeedleKind, value: unknown): string {
  const text = decodeEntities(typeof value === "string" ? value : "").trim();
  if (kind === "text") return text;
  const lowered = text.toLowerCase();
  return IGNORED_SCHEMES.some((prefix) => lowered.startsWith(prefix)) ? "" : text;
}

/** Every href and src value outside a raw-text block, in document order. */
export function extractHtmlUrls(body: unknown): string[] {
  if (typeof body !== "string" || body.length === 0) return [];
  const found: string[] = [];
  let rawText: string | null = null;
  for (const match of body.matchAll(TAG)) {
    const tag = match[0];
    if (tag.startsWith("<!--")) continue;
    const parsed = TAG_NAME.exec(tag);
    if (!parsed) continue;
    const closing = parsed[1] === "/";
    const element = parsed[2]!.toLowerCase();
    if (rawText !== null) {
      if (closing && element === rawText) rawText = null;
      continue;
    }
    if (RAW_TEXT.has(element)) {
      if (!closing && !tag.endsWith("/>")) rawText = element;
      continue;
    }
    if (closing || SKIPPED_URL_ATTR_TAGS.has(element)) continue;
    for (const attribute of tag.matchAll(ATTRIBUTE)) {
      const name = attribute[1]!.toLowerCase();
      if (name !== "href" && name !== "src") continue;
      const value = normalizeNeedle("url", attribute[2] ?? attribute[3] ?? "");
      if (value) found.push(value);
    }
  }
  return found;
}

/**
 * How many times `needle` appears in one item body. A URL counts exact href and
 * src matches. Text counts whole-word occurrences in the visible text, so a
 * match inside script, style, an iframe source, or an attribute is never a text
 * copy.
 */
export function needleMatches(body: unknown, needle: string, kind: NeedleKind): number {
  if (!needle) return 0;
  if (kind === "url") return extractHtmlUrls(body).filter((url) => url === needle).length;
  const text = visibleText(typeof body === "string" ? body : "");
  if (!text) return 0;
  const startsWord = /[A-Za-z0-9]/u.test(needle[0] ?? "");
  const endsWord = /[A-Za-z0-9]/u.test(needle[needle.length - 1] ?? "");
  const pattern = new RegExp(
    `${startsWord ? "(?<![A-Za-z0-9])" : ""}${escapeRegExp(needle)}${endsWord ? "(?![A-Za-z0-9])" : ""}`,
    "gu",
  );
  return [...text.matchAll(pattern)].length;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function asId(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
  return "";
}

function titleOf(record: JsonObject, keys: readonly string[], fallback: string): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value !== "string") continue;
    const cleaned = value.replace(/[\u0000-\u001f\u007f]/gu, " ").trim();
    if (cleaned) return cleaned.length > MAX_TITLE ? cleaned.slice(0, MAX_TITLE) : cleaned;
  }
  return fallback;
}

interface BrowserPage {
  readonly data: unknown;
  readonly truncated: boolean;
  readonly nextPage?: string;
}

function browserPage(response: JsonObject, runtime: CourseCopiesReadRuntime): BrowserPage {
  const resolved = resolveResultArtifact(
    response,
    (handle, offset) => runtime.resultPage(handle, offset) as unknown as ResultArtifactPage,
  );
  const content = resolved.structuredContent;
  const browser = isJsonObject(content) ? content.result : undefined;
  if (resolved.isError === true || !isJsonObject(content)
    || content.schema !== "morrow.canvas-connector.result.v1" || content.ok !== true
    || content.commandKind !== "invoke_read" || !isJsonObject(browser)
    || browser.ok !== true || browser.sent !== true) {
    throw new Error("Canvas did not return a readable scan result.");
  }
  const nextPage = typeof browser.morrow_next_page === "string" && /^[A-Za-z0-9_-]{8,4096}$/u.test(browser.morrow_next_page)
    ? browser.morrow_next_page
    : undefined;
  return {
    data: browser.data,
    truncated: browser.truncated !== false,
    ...(nextPage ? { nextPage } : {}),
  };
}

function toolResolver(runtime: CourseCopiesReadRuntime, sourceBindingId: string) {
  let source: string | undefined;
  return (name: string): string => {
    const matches = runtime.searchCatalog({ query: name, limit: 100 }).tools.filter((candidate) => {
      const descriptor = runtime.capabilityGet(candidate.publicName).descriptor;
      return candidate.upstreamName === name && candidate.annotations?.readOnlyHint === true
        && (!source || candidate.upstreamId === source) && isJsonObject(descriptor)
        && isJsonObject(descriptor.route) && descriptor.route.backend === "canvas-connector";
    });
    if (matches.length !== 1) throw new Error(`The Canvas connection needed for ${sourceBindingId} is unavailable.`);
    source = matches[0]!.upstreamId;
    return matches[0]!.publicName;
  };
}

class ScanStopped extends Error {}

/**
 * Reads a whole collection, resuming the connector's own continuation token
 * until Canvas states the list is complete. The operation deadline is the only
 * bound; `onStop` records the collection as unread when it fires.
 */
async function readCollection(
  runtime: CourseCopiesReadRuntime,
  tool: string,
  args: JsonObject,
  sourceBindingId: string,
  signal: AbortSignal,
  deadlineAt: number | undefined,
): Promise<JsonObject[]> {
  const rows: JsonObject[] = [];
  let resumeToken: string | undefined;
  for (;;) {
    if (signal.aborted || (deadlineAt !== undefined && Date.now() >= deadlineAt)) {
      throw new ScanStopped("deadline");
    }
    const response = await runtime.callSourceOwned(tool, {
      ...args,
      _morrow: {
        source_binding_id: sourceBindingId,
        ...(resumeToken === undefined ? {} : { list_resume: { next_page: resumeToken } }),
      },
    }, { signal, upstreamTimeoutMs: 120_000 });
    const page = browserPage(response, runtime);
    if (!Array.isArray(page.data)) throw new Error("Canvas did not return a list for this collection.");
    for (const row of page.data) if (isJsonObject(row)) rows.push(row);
    if (!page.truncated) return rows;
    if (page.nextPage === undefined) throw new Error("Canvas stopped this list without a continuation.");
    resumeToken = page.nextPage;
  }
}

interface Collected {
  readonly name: Collection;
  readonly rows: readonly JsonObject[];
}

type Target = {
  readonly kind: CourseCopyLocation["kind"];
  readonly id: string;
  readonly module_id?: string;
  readonly title: string;
  readonly body: unknown;
};

function targetsOf(collection: Collection, rows: readonly JsonObject[]): Target[] {
  const targets: Target[] = [];
  for (const row of rows) {
    if (collection === "pages") {
      const id = asId(row.url) || asId(row.page_id);
      if (!id) continue;
      targets.push({ kind: "page", id, title: titleOf(row, ["title"], `page ${id}`), body: row.body });
    } else if (collection === "assignments") {
      const id = asId(row.id);
      if (!id) continue;
      targets.push({ kind: "assignment", id, title: titleOf(row, ["name", "title"], `assignment ${id}`), body: row.description });
    } else if (collection === "discussions") {
      const id = asId(row.id);
      if (!id) continue;
      targets.push({ kind: "discussion", id, title: titleOf(row, ["title"], `discussion ${id}`), body: row.message });
    } else if (collection === "quizzes") {
      const id = asId(row.id);
      if (!id) continue;
      targets.push({ kind: "quiz", id, title: titleOf(row, ["title"], `quiz ${id}`), body: row.description });
    } else {
      const moduleId = asId(row.id);
      if (!moduleId || !Array.isArray(row.items)) continue;
      for (const item of row.items) {
        if (!isJsonObject(item) || item.type !== "ExternalUrl") continue;
        const id = asId(item.id);
        if (!id || typeof item.external_url !== "string") continue;
        targets.push({
          kind: "module_item",
          id,
          module_id: moduleId,
          title: titleOf(item, ["title"], `module item ${id}`),
          body: item.external_url,
        });
      }
    }
  }
  return targets;
}

const KIND_ORDER: Readonly<Record<CourseCopyLocation["kind"], number>> = Object.freeze({
  page: 0,
  assignment: 1,
  discussion: 2,
  quiz: 3,
  syllabus: 4,
  module_item: 5,
});

const compareIds = (left: string, right: string): number => {
  const numeric = /^[0-9]+$/u;
  if (numeric.test(left) && numeric.test(right) && left.length !== right.length) return left.length - right.length;
  return left < right ? -1 : left > right ? 1 : 0;
};

/**
 * Scans one course for every remaining copy of one exact link or phrase.
 *
 * The course is confirmed first, and that same read carries the syllabus, so a
 * course that cannot be confirmed refuses the scan instead of searching an
 * unconfirmed id. One unreadable collection never aborts the rest; it is listed
 * in `unread` and the result is never complete.
 */
export async function findCourseCopies(
  runtime: CourseCopiesReadRuntime,
  input: CourseCopiesInput,
  options: CourseCopiesOptions = {},
): Promise<CourseCopiesResult> {
  const needle = normalizeNeedle(input.needle_kind, input.needle);
  if (!needle) throw new Error("Choose one exact link or phrase to search for.");
  const courseId = String(input.course_id).trim();
  if (!/^[1-9][0-9]{0,18}$/u.test(courseId)) throw new Error("Choose one exact course to search.");
  const signal = options.signal ?? AbortSignal.timeout(60_000);
  const resolve = toolResolver(runtime, input.source_binding_id);

  const courseTool = resolve("canvas_get_single_course_courses");
  const course = canvasReadResult(runtime, await runtime.callSourceOwned(courseTool, {
    id: courseId,
    include: ["syllabus_body"],
    _morrow: { source_binding_id: input.source_binding_id },
  }, { signal, upstreamTimeoutMs: 120_000 })).data;
  if (!isJsonObject(course) || asId(course.id) !== courseId) {
    throw new Error("Canvas did not return the exact selected course.");
  }

  const deadlineAt = options.deadlineAt;
  const scanned: string[] = [];
  const unread: string[] = [];
  let stoppedAtDeadline = false;
  const collected: Collected[] = [];

  const readers: readonly { readonly name: Collection; readonly tool: string; readonly args: JsonObject }[] = [
    { name: "pages", tool: resolve("canvas_list_pages_courses"), args: { course_id: courseId, include: ["body"] } },
    { name: "assignments", tool: resolve("canvas_list_assignments_assignments"), args: { course_id: courseId } },
    { name: "discussions", tool: resolve("canvas_list_discussion_topics_courses"), args: { course_id: courseId } },
    { name: "quizzes", tool: resolve("canvas_list_quizzes_in_course"), args: { course_id: courseId } },
    { name: "modules", tool: resolve("canvas_list_modules"), args: { course_id: courseId, include: ["items"] } },
  ];

  for (let index = 0; index < readers.length; index += 1) {
    const reader = readers[index]!;
    if (signal.aborted || (deadlineAt !== undefined && Date.now() >= deadlineAt)) {
      stoppedAtDeadline = true;
      unread.push(...readers.slice(index).map((entry) => entry.name));
      break;
    }
    try {
      const rows = await readCollection(
        runtime, reader.tool, reader.args, input.source_binding_id, signal, deadlineAt,
      );
      scanned.push(reader.name);
      collected.push({ name: reader.name, rows });
    } catch (error) {
      // One unavailable collection must not abort sibling discovery. A deadline
      // or abort stop is different: every later collection is unread too, so stop asking.
      if (error instanceof ScanStopped || signal.aborted || (deadlineAt !== undefined && Date.now() >= deadlineAt)) {
        stoppedAtDeadline = true;
        unread.push(...readers.slice(index).map((entry) => entry.name));
        break;
      }
      unread.push(reader.name);
    }
  }

  // The confirmed course read already carries the syllabus. A syllabus that
  // Canvas did not return is unread, never an empty syllabus.
  const syllabusUnread = typeof course.syllabus_body !== "string";
  if (syllabusUnread) unread.push("course_syllabus");
  else scanned.push("course_syllabus");

  const locations: CourseCopyLocation[] = [];
  const exclude = options.exclude;
  const consider = (target: Target): void => {
    // A module external URL is a link target, never visible text, so a text
    // search does not treat part of that URL as a phrase copy.
    if (target.kind === "module_item" && input.needle_kind !== "url") return;
    if (exclude && exclude.kind === target.kind && exclude.id === target.id) return;
    // A module external URL is a single field value, not an HTML body.
    const count = target.kind === "module_item"
      ? (normalizeNeedle("url", target.body) === needle ? 1 : 0)
      : needleMatches(target.body, needle, input.needle_kind);
    if (count <= 0) return;
    locations.push({
      kind: target.kind,
      id: target.id,
      ...(target.module_id ? { module_id: target.module_id } : {}),
      title: target.title,
      count,
    });
  };
  for (const collection of collected) for (const target of targetsOf(collection.name, collection.rows)) consider(target);
  if (!syllabusUnread) {
    consider({ kind: "syllabus", id: courseId, title: "Course syllabus", body: course.syllabus_body });
  }

  locations.sort((left, right) => (
    KIND_ORDER[left.kind] - KIND_ORDER[right.kind]
    || compareIds(left.id, right.id)
    || compareIds(left.module_id ?? "", right.module_id ?? "")
  ));

  // A scan is complete only when every collection was read to its end and the
  // deadline did not stop it. A partial scan never claims no copies exist.
  const complete = !stoppedAtDeadline && unread.length === 0;
  return {
    schema: COURSE_COPIES_SCHEMA,
    course_id: courseId,
    needle_kind: input.needle_kind,
    locations,
    scanned,
    unread,
    unscanned: [...UNSCANNED_SURFACES],
    complete,
    ...(stoppedAtDeadline ? { reason: "deadline_reached" as const } : unread.length > 0 ? { reason: "unread_collections" as const } : {}),
  };
}

/**
 * The post-write hint a verified guarded patch carries. It names a count and a
 * digest of the locations only, so an ordinary write stays quiet and no body
 * text can reach the result. A scan that failed reports that it did not run and
 * never fails the write.
 */
export function courseCopiesHint(result: CourseCopiesResult): JsonObject {
  if (result.locations.length === 0) {
    if (!result.complete) {
      return {
        searched: false,
        reason: result.reason ?? "scan_incomplete",
        complete: false,
      };
    }
    return { searched: true, count: 0, complete: true };
  }
  return {
    searched: true,
    count: result.locations.length,
    preview_digest: sha256Json(result.locations.map((location) => ({
      kind: location.kind,
      id: location.id,
      ...(location.module_id ? { module_id: location.module_id } : {}),
      count: location.count,
    }))),
    complete: result.complete,
    ...(result.complete ? {} : { reason: result.reason ?? "scan_incomplete" }),
  };
}

/** The digest of one selected surface, used to bind a plan to the fresh scan. */
export function courseCopiesDigest(result: CourseCopiesResult): string {
  return sha256Json({
    schema: COURSE_COPIES_SCHEMA,
    course_id: result.course_id,
    needle_kind: result.needle_kind,
    locations: result.locations.map((location) => ({
      kind: location.kind,
      id: location.id,
      ...(location.module_id ? { module_id: location.module_id } : {}),
      count: location.count,
    })),
    complete: result.complete,
  });
}

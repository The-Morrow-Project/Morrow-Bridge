/**
 * Publish integrity refusals (A-3).
 *
 * A published Canvas title that still carries a build placeholder is
 * student-visible damage. This checks the effective published state of a write
 * and refuses a placeholder title, naming only the marker class and never the
 * title itself, so a model can fix the title and retry.
 *
 * The marker list is the shared repository-root
 * `publish-placeholder-markers.v1.json` (six classes, one of them `number_x`),
 * bundled into `publish-markers.generated.ts` because a packaged install ships
 * dist only.
 */
import { PUBLISH_PLACEHOLDER_MARKERS_JSON_BASE64 } from "./publish-markers.generated.js";

export type PublishMarkerClass =
  | "number_hash"
  | "number_x"
  | "todo_marker"
  | "bracketed_span"
  | "lorem"
  | "untitled";

/** What the write itself says about the effective published state after it. */
export type PublishState = "explicit_true" | "explicit_false" | "unknown";

export interface PlaceholderRefusal {
  readonly reason: "build_placeholder";
  readonly marker: PublishMarkerClass;
  readonly field: string;
}

export interface ModulePrerequisiteRefusal {
  readonly reason: "unpublished_prerequisite";
  readonly message: string;
}

const MARKER_CLASSES: readonly PublishMarkerClass[] = Object.freeze([
  "number_hash",
  "number_x",
  "todo_marker",
  "bracketed_span",
  "lorem",
  "untitled",
]);

/** Plain words for a refusal. Never the raw class id in person-facing text. */
const MARKER_WORDS: Readonly<Record<PublishMarkerClass, string>> = Object.freeze({
  number_hash: "section number placeholder",
  number_x: "numbering placeholder",
  todo_marker: "TODO marker",
  bracketed_span: "bracketed placeholder",
  lorem: "filler text",
  untitled: "untitled placeholder",
});

/** The published field each Canvas object carries in a Morrow write. */
const PUBLISHED_FIELDS = Object.freeze([
  "wiki_page_published",
  "assignment_published",
  "quiz_published",
  "module_published",
  "module_item_published",
  "published",
  "publish",
]);

const NAME_FIELDS = Object.freeze([
  "name",
  "title",
  "display_name",
  "wiki_page_title",
  "assignment_name",
  "quiz_title",
  "module_name",
  "module_item_title",
]);

const TITLE_FIELDS = new Set(["title", "wiki_page_title", "quiz_title", "module_item_title"]);

const MODULE_PREREQUISITE_MESSAGE = "Students cannot open this module because a module it needs first is unpublished.";

interface MarkerEntry {
  readonly marker: PublishMarkerClass;
  readonly pattern: RegExp;
}

let compiled: readonly MarkerEntry[] | undefined;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function markerEntries(): readonly MarkerEntry[] {
  if (compiled) return compiled;
  const parsed: unknown = JSON.parse(Buffer.from(PUBLISH_PLACEHOLDER_MARKERS_JSON_BASE64, "base64").toString("utf8"));
  if (!isRecord(parsed) || !Array.isArray(parsed.markers)) throw new TypeError("publish placeholder markers are invalid");
  const entries: MarkerEntry[] = [];
  for (const candidate of parsed.markers) {
    if (!isRecord(candidate)) throw new TypeError("publish placeholder marker is invalid");
    const marker = candidate.class;
    const pattern = candidate.pattern;
    const flags = typeof candidate.flags === "string" ? candidate.flags : "";
    if (!MARKER_CLASSES.includes(marker as PublishMarkerClass) || typeof pattern !== "string" || !pattern) {
      throw new TypeError("publish placeholder marker is invalid");
    }
    if (/[gy]/u.test(flags)) throw new TypeError("publish placeholder marker flags are invalid");
    entries.push({ marker: marker as PublishMarkerClass, pattern: new RegExp(pattern, flags) });
  }
  const missing = MARKER_CLASSES.filter((name) => !entries.some((entry) => entry.marker === name));
  if (missing.length > 0) throw new TypeError(`publish placeholder markers are missing: ${missing.join(", ")}`);
  compiled = Object.freeze(entries);
  return compiled;
}

/** The single object a Canvas write wraps its fields in, when it wraps them. */
function unwrap(fields: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const keys = Object.keys(fields);
  if (keys.length === 1) {
    const inner = fields[keys[0]!];
    if (isRecord(inner)) return inner;
  }
  return fields;
}

/** The name or title a write sets, and the plain field word a refusal names. */
export function effectiveName(
  fields: Readonly<Record<string, unknown>>,
): { readonly name: string; readonly field: "name" | "title" } | null {
  const values = unwrap(fields);
  for (const key of NAME_FIELDS) {
    const value = values[key];
    if (typeof value === "string" && value.trim()) {
      return { name: value.trim(), field: TITLE_FIELDS.has(key) ? "title" : "name" };
    }
  }
  return null;
}

/** The title a write sets, if it sets one. */
export function effectiveTitle(fields: Readonly<Record<string, unknown>>): string | null {
  return effectiveName(fields)?.name ?? null;
}

/** Whether the write changes a name or a title on its target. */
export function changesNameOrTitle(fields: Readonly<Record<string, unknown>>): boolean {
  const values = unwrap(fields);
  return NAME_FIELDS.some((key) => Object.hasOwn(values, key));
}

/** One refusal per marker class the name carries, in catalog order. */
export function placeholderRefusals(name: unknown, field = "name"): PlaceholderRefusal[] {
  const text = typeof name === "string" ? name : name === null || name === undefined ? "" : String(name);
  if (!text) return [];
  const refusals: PlaceholderRefusal[] = [];
  for (const entry of markerEntries()) {
    if (entry.pattern.test(text)) refusals.push({ reason: "build_placeholder", marker: entry.marker, field });
  }
  return refusals;
}

/**
 * The effective published state after the write, from the write and an optional
 * read of the target. A name or title change on an already published object is
 * published; an explicit false is a draft; anything else is unknown.
 */
export function effectivePublished(fields: Readonly<Record<string, unknown>>, objectPublished?: boolean | null): PublishState {
  const values = unwrap(fields);
  for (const key of PUBLISHED_FIELDS) {
    if (!Object.hasOwn(values, key)) continue;
    const value = values[key];
    if (value === true) return "explicit_true";
    if (value === false) return "explicit_false";
    return "unknown";
  }
  const changesName = NAME_FIELDS.some((key) => Object.hasOwn(values, key));
  if (!changesName) return "unknown";
  if (objectPublished === true) return "explicit_true";
  if (objectPublished === false) return "explicit_false";
  return "unknown";
}

/**
 * The refusals a write would produce. A draft (`explicit_false`) is free; every
 * other state is checked, and an unknown state is checked rather than skipped.
 */
export function publishPlaceholderRefusals(
  fields: Readonly<Record<string, unknown>>,
  name: unknown,
  objectPublished?: boolean | null,
  field = "name",
): PlaceholderRefusal[] {
  if (effectivePublished(fields, objectPublished) === "explicit_false") return [];
  return placeholderRefusals(name, field);
}

/** One sentence naming the marker classes only, never the title. */
export function publishRefusalMessage(refusals: readonly PlaceholderRefusal[]): string {
  const subject = refusals[0]?.field === "title" ? "title" : "name";
  const words: string[] = [];
  for (const refusal of refusals) {
    const word = MARKER_WORDS[refusal.marker];
    if (!words.includes(word)) words.push(word);
  }
  return `This ${subject} still has a placeholder (${words.join(", ")}). Change it before you publish.`;
}

function identifier(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  return null;
}

function prerequisiteId(entry: unknown): string | null {
  const direct = identifier(entry);
  if (direct) return direct;
  if (!isRecord(entry)) return null;
  for (const key of ["id", "module_id", "prerequisite_module_id", "prerequisite_id"]) {
    if (!Object.hasOwn(entry, key)) continue;
    const value = identifier(entry[key]);
    if (value) return value;
  }
  return null;
}

/**
 * Refuse publishing a module when a prerequisite module is unpublished.
 * Reads the same course's module list; never names the module.
 */
export function modulePrerequisiteRefusal(modules: readonly unknown[], moduleId: string): ModulePrerequisiteRefusal | null {
  const target = modules.find((entry) => isRecord(entry) && identifier(entry.id) === moduleId);
  if (!isRecord(target)) return null;
  // Canvas names this list `prerequisite_module_ids` in its API and some
  // readers supply `prerequisites`. Accept either so a real
  // `canvas_list_modules` payload triggers the refusal.
  const prerequisites: readonly unknown[] | null = Array.isArray(target.prerequisites)
    ? target.prerequisites
    : Array.isArray(target.prerequisite_module_ids)
      ? target.prerequisite_module_ids
      : null;
  if (!prerequisites) return null;
  for (const prerequisite of prerequisites) {
    const id = prerequisiteId(prerequisite);
    if (!id) continue;
    const needed = modules.find((entry) => isRecord(entry) && identifier(entry.id) === id);
    if (isRecord(needed) && needed.published === false) {
      return { reason: "unpublished_prerequisite", message: MODULE_PREREQUISITE_MESSAGE };
    }
  }
  return null;
}

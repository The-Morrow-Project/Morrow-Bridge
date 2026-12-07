/**
 * Last-line integrity refusals for a whole-body rich HTML Canvas write, ported from a reference
 * Python page-integrity check. A whole body is only ever sent for a
 * create or a reviewed rewrite; Edit sends a guarded find and replace instead. These checks compare
 * the proposed body with the live pre-image and refuse a write that would persist a scrub
 * placeholder, store escaped markup as text, remove most of the visible text, repeat the page on
 * itself, or silently lose an embed. Reasons carry counts only, never page text.
 */

const PLACEHOLDER = /\[\s*[^\]]*(?:removed|learner)[^\]]*\]|\bStudent_[A-Za-z0-9_-]+|\bStudent A[1-9][0-9]*\b|\blearner_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu;
const ESCAPED_TAG = /&lt;\/?[a-zA-Z][a-zA-Z0-9]*(?:\s|&gt;|\/)/gu;
const REAL_TAG = /<[a-zA-Z][a-zA-Z0-9]*[\s/>]/gu;
const EMBEDS = ["iframe", "video", "audio", "object", "embed"] as const;
const LARGE_REMOVAL_MIN_CHARS = 400;
const LARGE_REMOVAL_KEEP_RATIO = 0.5;
const DUPLICATION_MIN_BEFORE_CHARS = 400;
const DUPLICATION_MIN_GROWTH_RATIO = 1.5;
const DUPLICATION_SPAN_CHARS = 200;
const DUPLICATION_MIN_SPAN_CHARS = 120;
const DUPLICATION_MIN_REPEATED_SPANS = 3;

export interface IntegrityRefusal {
  readonly reason: "scrub_placeholder" | "escaped_markup" | "large_removal" | "duplicated_content" | "lost_embeds" | "sentence_removed" | "sentence_duplicated";
  readonly count?: number;
  readonly before_chars?: number;
  readonly after_chars?: number;
  readonly repeated_spans?: number | "all";
  readonly lost?: readonly string[];
}

const count = (text: string, needle: string): number => needle ? text.split(needle).length - 1 : 0;

export function visibleText(html: string): string {
  const decoded = String(html || "")
    .replace(/<!--[\s\S]*?-->/gu, " ")
    .replace(/<(script|style|textarea|title)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, " ")
    .replace(/<[^>]*>/gu, " ")
    .replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);?/gu, (entity: string, body: string): string => {
      if (body[0] === "#") {
        const code = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
      }
      const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", ndash: "-", mdash: "-", hellip: "..." };
      return Object.hasOwn(named, body.toLowerCase()) ? named[body.toLowerCase()]! : " ";
    });
  return decoded.replace(/\s+/gu, " ").trim();
}

function duplicationSpans(beforeText: string): string[] {
  const words = beforeText.split(" ");
  const spans: string[] = [];
  let current: string[] = [];
  let currentLength = 0;
  for (const word of words) {
    current.push(word);
    currentLength += word.length + 1;
    if (currentLength >= DUPLICATION_SPAN_CHARS) {
      spans.push(current.join(" "));
      current = [];
      currentLength = 0;
    }
  }
  if (current.length) {
    const tail = current.join(" ");
    if (spans.length && tail.length < DUPLICATION_MIN_SPAN_CHARS) spans[spans.length - 1] = `${spans[spans.length - 1]} ${tail}`;
    else spans.push(tail);
  }
  return spans.filter((span) => span.length >= DUPLICATION_MIN_SPAN_CHARS);
}

export function duplicatedContentRefusal(beforeText: string, afterText: string): IntegrityRefusal | null {
  if (beforeText.length < DUPLICATION_MIN_BEFORE_CHARS) return null;
  if (afterText.length < beforeText.length * DUPLICATION_MIN_GROWTH_RATIO) return null;
  if (count(afterText, beforeText) >= 2) {
    return { reason: "duplicated_content", repeated_spans: "all", before_chars: beforeText.length, after_chars: afterText.length };
  }
  const repeated = [...new Set(duplicationSpans(beforeText))]
    .filter((span) => count(afterText, span) >= 2 && count(afterText, span) > count(beforeText, span)).length;
  return repeated >= DUPLICATION_MIN_REPEATED_SPANS
    ? { reason: "duplicated_content", repeated_spans: repeated, before_chars: beforeText.length, after_chars: afterText.length }
    : null;
}

export function embedCensus(html: string): Record<string, number> {
  const census: Record<string, number> = {};
  for (const tag of EMBEDS) census[tag] = (String(html || "").match(new RegExp(`<${tag}\\b`, "giu")) ?? []).length;
  census.lti = (String(html || "").match(/(?:href|src)\s*=\s*["'][^"']*(?:\/lti(?:\/|_launch)|\blti_launch\b|\btool_launch\b|\/external_tools\/[^"']*\/launch)|\bdata-lti\b/giu) ?? []).length;
  return census;
}

function sentences(text: string): string[] {
  return String(text || "").split(/(?<=[.!?])\s+/u).map((entry) => entry.trim()).filter((entry) => entry.length >= 20);
}

export function sentenceConservationRefusals(beforeText: string, afterText: string, declaredRemovals: readonly string[] = []): IntegrityRefusal[] {
  const declared = new Set((Array.isArray(declaredRemovals) ? declaredRemovals : []).map((entry) => String(entry).trim()));
  const refusals: IntegrityRefusal[] = [];
  for (const sentence of sentences(beforeText)) {
    if (declared.has(sentence)) continue;
    if (count(afterText, sentence) < count(beforeText, sentence)) refusals.push({ reason: "sentence_removed", count: 1 });
  }
  for (const sentence of sentences(afterText)) {
    if (declared.has(sentence)) continue;
    if (count(afterText, sentence) > count(beforeText, sentence)) refusals.push({ reason: "sentence_duplicated", count: 1 });
  }
  return refusals;
}

export function bodyIntegrityRefusals(before: string, after: string, declaredRemovals: readonly string[] = []): IntegrityRefusal[] {
  const beforeHtml = String(before || "");
  const afterHtml = String(after || "");
  const refusals: IntegrityRefusal[] = [];
  const placeholders = (afterHtml.match(PLACEHOLDER) ?? []).length - (beforeHtml.match(PLACEHOLDER) ?? []).length;
  if (placeholders > 0) refusals.push({ reason: "scrub_placeholder", count: placeholders });
  const escaped = (afterHtml.match(ESCAPED_TAG) ?? []).length - (beforeHtml.match(ESCAPED_TAG) ?? []).length;
  if (escaped > 0 && escaped >= (afterHtml.match(REAL_TAG) ?? []).length) refusals.push({ reason: "escaped_markup", count: escaped });
  const beforeText = visibleText(beforeHtml);
  const afterText = visibleText(afterHtml);
  if (beforeText.length >= LARGE_REMOVAL_MIN_CHARS && afterText.length < beforeText.length * LARGE_REMOVAL_KEEP_RATIO) {
    refusals.push({ reason: "large_removal", before_chars: beforeText.length, after_chars: afterText.length });
  }
  const duplicated = duplicatedContentRefusal(beforeText, afterText);
  if (duplicated) refusals.push(duplicated);
  const beforeEmbeds = embedCensus(beforeHtml);
  const afterEmbeds = embedCensus(afterHtml);
  const lost = Object.keys(beforeEmbeds).filter((kind) => (afterEmbeds[kind] ?? 0) < (beforeEmbeds[kind] ?? 0));
  if (lost.length) refusals.push({ reason: "lost_embeds", lost });
  refusals.push(...sentenceConservationRefusals(beforeText, afterText, declaredRemovals));
  return refusals;
}

export function integrityRefusalMessage(refusals: readonly IntegrityRefusal[]): string {
  const reasons = new Set(refusals.map((refusal) => refusal.reason === "scrub_placeholder" ? "it would add a hidden privacy label"
    : refusal.reason === "escaped_markup" ? "it would store HTML as visible text"
    : refusal.reason === "large_removal" ? "it would remove most of the visible text"
    : refusal.reason === "duplicated_content" ? "it would repeat the current text"
    : refusal.reason === "sentence_removed" ? "it would drop a sentence the plan did not name"
    : refusal.reason === "sentence_duplicated" ? "it would repeat a sentence"
    : "it would remove embedded video or other media"));
  return `This change would lose part of the content: ${[...reasons].join("; ")}. Morrow did not save it. Edit one phrase at a time with the text repair, or ask for the complete text to go through review.`;
}

/** Whole-body rich HTML update routes: Edit must never send one from a scrubbed, sanitized read. */
export const WHOLE_BODY_UPDATE_FIELDS: Readonly<Record<string, { readonly field: string; readonly noun: string }>> = Object.freeze({
  "PUT /v1/courses/{course_id}/pages/{url_or_id}#update_create_page_courses": { field: "wiki_page_body", noun: "Page" },
  "PUT /v1/courses/{course_id}/front_page#update_create_front_page_courses": { field: "wiki_page_body", noun: "Front Page" },
  "PUT /v1/courses/{course_id}/assignments/{id}#edit_assignment": { field: "assignment_description", noun: "Assignment description" },
  "PUT /v1/courses/{course_id}/discussion_topics/{topic_id}#update_topic_courses": { field: "message", noun: "Discussion message" },
  "PUT /v1/courses/{course_id}/quizzes/{id}#edit_quiz": { field: "quiz_description", noun: "Classic Quiz description" },
  "PUT /v1/calendar_events/{id}#update_calendar_event": { field: "calendar_event_description", noun: "Calendar event description" },
  "PUT /v1/courses/{id}#update_course": { field: "course_syllabus_body", noun: "Course syllabus" },
});

export function wholeBodyEditRefusal(operationKey: string | undefined, args: Readonly<Record<string, unknown>>): string | null {
  const target = operationKey ? WHOLE_BODY_UPDATE_FIELDS[operationKey] : undefined;
  if (!target || !Object.hasOwn(args, target.field)) return null;
  return `Morrow sent nothing. Edit mode changes an existing ${target.noun} with a find and replace against its current text, so the rest of the content stays exactly as it is. Ask your assistant to use the text repair for this change, or ask for the whole new text through review.`;
}

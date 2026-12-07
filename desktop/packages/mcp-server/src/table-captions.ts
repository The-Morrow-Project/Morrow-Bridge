/**
 * Add an accessible caption to every data table Morrow writes into Canvas.
 *
 * A table without a caption has no accessible name. This module keeps behavior
 * equivalent with the inline copy in `connector/extension/src/canvas-content.js`
 * (the guarded patch path runs inside the extension).
 *
 * Scope rules:
 * - Layout tables (`role="presentation"` or `role="none"`) and tables that already
 *   carry a caption, `aria-label`, or `aria-labelledby` are skipped.
 * - Caption text comes from column headers (`<th>` without `scope="row"` or
 *   `scope="rowgroup"`), then the nearest heading before the table, then the
 *   table's `summary` attribute. Never a bare "Table".
 * - When `previous` is passed (targeted edits), a table whose exact HTML already
 *   appears in `previous` is left untouched; only created or modified tables get
 *   captions.
 * - `options.skipCaption` refuses a caption that would match a learner label
 *   (Wave W+ defense in depth).
 */

import { decodeHtml5Entities } from "./html5-entities.js";

export interface TableCaptionOptions {
  /** Return true to leave the table without a caption. */
  readonly skipCaption?: (text: string) => boolean;
}

export interface TableCaptionResult {
  readonly body: string;
  readonly added: number;
  /** The caption texts added, in document order. */
  readonly captions: readonly string[];
}

interface TableSpan {
  readonly openStart: number;
  readonly openEnd: number;
  readonly closeEnd: number;
}

const CAPTION = /^\s*<caption\b/i;
const TH = /<th\b([^>]*)>(.*?)<\/th\s*>/gis;
const ROW_SCOPE = /\bscope\s*=\s*(?:"row(?:group)?"|'row(?:group)?'|row(?:group)?\b)/i;
const LAYOUT_ROLE = /\brole\s*=\s*(?:"(?:presentation|none)"|'(?:presentation|none)'|(?:presentation|none)\b)/i;
const ARIA_LABEL = /\baria-label(?:ledby)?\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const HEADING = /<h[1-6]\b[^>]*>(.*?)<\/h[1-6]\s*>/gis;
const SUMMARY = /\bsummary\s*=\s*(?:"([^"]*)"|'([^']*)')/i;
const TAG = /<[^>]+>/g;

function captionText(value: string): string {
  return decodeHtml5Entities(value.replace(TAG, " ")).replace(/\s+/gu, " ").trim();
}

function escapeCaption(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** Every top level table, with its opening tag span and closing tag end. */
function topLevelTables(html: string): TableSpan[] {
  const spans: TableSpan[] = [];
  const open = /<table\b[^>]*>/gi;
  let cursor = 0;
  for (;;) {
    open.lastIndex = cursor;
    const opening = open.exec(html);
    if (!opening) break;
    const tokens = /<table\b|<\/table\s*>/gi;
    tokens.lastIndex = opening.index;
    let depth = 0;
    let closeEnd = -1;
    for (let token = tokens.exec(html); token; token = tokens.exec(html)) {
      if (token[0].toLowerCase().startsWith("</")) depth -= 1;
      else depth += 1;
      if (depth === 0) {
        closeEnd = token.index + token[0].length;
        break;
      }
    }
    if (closeEnd < 0) break;
    spans.push({ openStart: opening.index, openEnd: opening.index + opening[0].length, closeEnd });
    cursor = closeEnd;
  }
  return spans;
}

function skippedTable(openingTag: string): boolean {
  if (LAYOUT_ROLE.test(openingTag)) return true;
  const aria = ARIA_LABEL.exec(openingTag);
  if (!aria) return false;
  const label = aria[1] ?? aria[2] ?? aria[3] ?? "";
  return label.trim().length > 0;
}

function captionFor(source: string, inner: string, openingTag: string, openStart: number): string | null {
  const headers: string[] = [];
  for (const match of inner.matchAll(TH)) {
    if (ROW_SCOPE.test(match[1] ?? "")) continue;
    const label = captionText(match[2] ?? "");
    if (label && !headers.includes(label)) headers.push(label);
    if (headers.length >= 4) break;
  }
  if (headers.length > 0) return headers.join(", ");
  let heading: string | null = null;
  for (const match of source.slice(0, openStart).matchAll(HEADING)) {
    heading = captionText(match[1] ?? "") || heading;
  }
  if (heading) return heading;
  const summary = SUMMARY.exec(openingTag);
  if (summary) {
    const value = captionText(summary[1] ?? summary[2] ?? "");
    if (value) return value;
  }
  return null;
}

/** Return `body` with a caption added to every eligible table that lacks one. */
export function ensureTableCaptions(body: string, previous?: string, options?: TableCaptionOptions): TableCaptionResult {
  if (typeof body !== "string" || !/<table/iu.test(body)) return { body, added: 0, captions: [] };
  const untouched = new Map<string, number>();
  if (typeof previous === "string" && /<table/iu.test(previous)) {
    for (const span of topLevelTables(previous)) {
      const table = previous.slice(span.openStart, span.closeEnd);
      untouched.set(table, (untouched.get(table) ?? 0) + 1);
    }
  }
  const pieces: string[] = [];
  const captions: string[] = [];
  let cursor = 0;
  for (const span of topLevelTables(body)) {
    const table = body.slice(span.openStart, span.closeEnd);
    const remaining = untouched.get(table) ?? 0;
    if (remaining > 0) {
      untouched.set(table, remaining - 1);
      pieces.push(body.slice(cursor, span.closeEnd));
      cursor = span.closeEnd;
      continue;
    }
    const tag = body.slice(span.openStart, span.openEnd);
    const inner = body.slice(span.openEnd, span.closeEnd);
    const caption = CAPTION.test(inner) || skippedTable(tag) ? null : captionFor(body, inner, tag, span.openStart);
    if (caption && options?.skipCaption?.(caption) !== true) {
      pieces.push(body.slice(cursor, span.openEnd));
      pieces.push(`<caption>${escapeCaption(caption)}</caption>`);
      pieces.push(inner);
      captions.push(caption);
    } else {
      pieces.push(body.slice(cursor, span.closeEnd));
    }
    cursor = span.closeEnd;
  }
  pieces.push(body.slice(cursor));
  return { body: pieces.join(""), added: captions.length, captions };
}

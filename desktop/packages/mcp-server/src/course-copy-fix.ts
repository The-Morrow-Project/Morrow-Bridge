/**
 * Plans a reviewed batch that repeats one verified guarded text fix everywhere
 * the same old link or phrase remains in the course.
 *
 * The planner re-scans the course, then builds one child per location with its
 * own guard from a fresh read of that exact item. Each child carries only the
 * body digest it was planned against, so an item that changed between the scan
 * and the run fails alone while the rest proceed. The module item child asks
 * first because Canvas has no module item URL guard in this release. No body
 * text and no learner identity enters a child, a receipt, or a plan sentence.
 */

import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { sha256Json, sha256Text, type JsonObject } from "@morrow/contracts";
import { stableText } from "@morrow/canvas-api-catalog";
import * as z from "zod/v4";
import { canvasReadResult } from "./canvas-read.js";
import {
  COURSE_COPIES_SCHEMA,
  courseCopiesDigest,
  findCourseCopies,
  normalizeNeedle,
  type CourseCopiesResult,
  type CourseCopyLocation,
  type CourseCopiesReadRuntime,
  type NeedleKind,
} from "./course-find-copies.js";
import type { GatewayRuntime } from "./runtime.js";
import type { CreateGatewayBatchInput, CreateGatewayBatchOperationInput } from "./morrow-runtime.js";

export const COURSE_COPY_FIX_SCHEMA = "morrow.course-copy-fix.v1";

const courseIdSchema = z.string().regex(/^[1-9][0-9]{0,18}$/u);
const locationIdSchema = z.string().min(3).max(200);

const findCopiesInputSchema = z.strictObject({
  source_binding_id: z.string().min(1).max(160),
  course_id: courseIdSchema,
  needle_kind: z.enum(["url", "text"]),
  needle: z.string().min(1).max(10_000).describe("The exact old link or the exact visible phrase to find. Morrow returns locations only, never body text."),
});

const copyFixInputSchema = z.strictObject({
  from_operation_id: z.string().regex(/^op:[0-9a-fA-F-]{36}$/u).describe("The verified guarded text change that already succeeded."),
  location_ids: z.array(locationIdSchema).max(10_000).optional().describe("Only these locations. A location that no longer holds the copy is dropped and reported."),
});

export type CourseCopyFixInput = z.infer<typeof copyFixInputSchema>;

export class CourseCopyFixError extends Error {}

const GUARD_KINDS: Readonly<Record<string, CourseCopyLocation["kind"]>> = Object.freeze({
  assignment_text: "assignment",
  discussion_text: "discussion",
  classic_quiz_description_text: "quiz",
  syllabus_text: "syllabus",
  page_text: "page",
});

const BODY_FIELD: Readonly<Record<CourseCopyLocation["kind"], string | null>> = Object.freeze({
  page: "body",
  assignment: "description",
  discussion: "message",
  quiz: "description",
  syllabus: "syllabus_body",
  module_item: null,
});

const GUARD_ID_FIELD: Readonly<Record<CourseCopyLocation["kind"], string | null>> = Object.freeze({
  page: "page_id",
  assignment: "assignment_id",
  discussion: "topic_id",
  quiz: "quiz_id",
  syllabus: "course_id",
  module_item: null,
});

const GUARD_KIND_FOR: Readonly<Record<CourseCopyLocation["kind"], string | null>> = Object.freeze({
  page: "page_text",
  assignment: "assignment_text",
  discussion: "discussion_text",
  quiz: "classic_quiz_description_text",
  syllabus: "syllabus_text",
  module_item: null,
});

const READ_TOOL: Readonly<Record<CourseCopyLocation["kind"], string | null>> = Object.freeze({
  page: "canvas_show_page_courses",
  assignment: "canvas_get_single_assignment",
  discussion: "canvas_get_single_topic_courses",
  quiz: "canvas_get_single_quiz",
  syllabus: "canvas_get_single_course_courses",
  module_item: null,
});

const WRITE_TOOL: Readonly<Record<CourseCopyLocation["kind"], string>> = Object.freeze({
  page: "canvas_update_create_page_courses",
  assignment: "canvas_edit_assignment",
  discussion: "canvas_update_topic_courses",
  quiz: "canvas_edit_quiz",
  syllabus: "canvas_update_course",
  module_item: "canvas_update_module_item",
});

/** The exact location key a person selects, and the plan reports back. */
export function locationKey(location: Pick<CourseCopyLocation, "kind" | "id" | "module_id">): string {
  return location.kind === "module_item" && location.module_id
    ? `module_item:${location.module_id}:${location.id}`
    : `${location.kind}:${location.id}`;
}

/** A stable child id for one location, inside the Bridge's own id alphabet. */
function childIdFor(location: CourseCopyLocation): string {
  return locationKey(location).replace(/[^A-Za-z0-9_.:@-]/gu, "-").slice(0, 160);
}

function asId(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
  return "";
}

function looksLikeUrl(value: string): boolean {
  return /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:\/\/|\/\/|\/[A-Za-z0-9])/u.test(value.trim());
}

const TAG = /<!--[\s\S]*?-->|<(?:"[^"]*"|'[^']*'|[^'">])*>/g;

/**
 * The same anchor rules the Bridge applies before it sends a guarded text
 * change: one unique match, not inside an HTML character reference, not inside
 * markup, and not inside embedded content. Catching it here refuses a doomed
 * child before the person reviews it.
 */
export function copyAnchorIssue(body: string, find: string): "missing" | "not_unique" | "inside_entity" | "inside_markup" | "inside_embedded" | null {
  const anchor = find.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const start = body.indexOf(anchor);
  if (start < 0) return "missing";
  if (body.indexOf(anchor, start + 1) !== -1) return "not_unique";
  const end = start + anchor.length;
  for (const entity of body.matchAll(/&(?:#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);?/gu)) {
    const entityStart = entity.index ?? 0;
    const entityEnd = entityStart + entity[0].length;
    if ((entityStart < start && start < entityEnd) || (entityStart < end && end < entityEnd)) return "inside_entity";
  }
  let blocked = false;
  for (const match of body.matchAll(TAG)) {
    const at = match.index ?? 0;
    if (at >= end) break;
    if (at + match[0].length > start) return "inside_markup";
    if (/^<(script|style|iframe|object|embed|textarea|title)\b/iu.test(match[0])) blocked = true;
    if (/^<\/(script|style|iframe|object|embed|textarea|title)\s*>/iu.test(match[0])) blocked = false;
  }
  return blocked ? "inside_embedded" : null;
}

function anchorRefusalMessage(issue: "missing" | "not_unique" | "inside_entity" | "inside_markup" | "inside_embedded"): string {
  if (issue === "inside_markup" || issue === "inside_embedded") {
    return "The old link is a link target or embedded content here, not visible text, so a text change cannot reach it. Open this item and update the link directly.";
  }
  return "This item changed since the search. Run the search again before fixing it.";
}

interface PlannerGateway extends CourseCopiesReadRuntime {
  readonly config: { readonly profile: string };
  readonly catalog: { readonly digest: string };
  redactMcpEgress(value: JsonObject, request?: Readonly<Record<string, unknown>>, options?: { readonly signal?: AbortSignal; readonly bound?: boolean; readonly toolName?: string }): Promise<JsonObject>;
}

/** The runtime pieces this planner needs. MorrowRuntime satisfies it through `gateway`. */
export interface CourseCopyPlannerRuntime {
  readonly gateway: PlannerGateway;
  readonly operationGet: (operationId: string) => JsonObject;
  readonly batchCreate: (input: CreateGatewayBatchInput) => Promise<JsonObject>;
}

function plannerResolver(gateway: Pick<GatewayRuntime, "searchCatalog" | "capabilityGet">) {
  let source: string | undefined;
  return (name: string, readOnly: boolean): string => {
    const matches = gateway.searchCatalog({ query: name, limit: 100 }).tools.filter((candidate) => {
      const descriptor = gateway.capabilityGet(candidate.publicName).descriptor;
      return candidate.upstreamName === name && candidate.annotations?.readOnlyHint === readOnly
        && (!source || candidate.upstreamId === source) && isJsonObject(descriptor)
        && isJsonObject(descriptor.route) && descriptor.route.backend === "canvas-connector";
    });
    if (matches.length !== 1) throw new CourseCopyFixError("The Canvas connection needed for this course is unavailable.");
    source = matches[0]!.upstreamId;
    return matches[0]!.publicName;
  };
}

interface GuardedSource {
  readonly kind: CourseCopyLocation["kind"];
  readonly id: string;
  readonly moduleId?: string;
  readonly body: string;
  readonly guard: JsonObject;
  readonly writeTool: string;
  readonly writeArguments: JsonObject;
}

async function guardedSource(
  runtime: CourseCopyPlannerRuntime,
  location: CourseCopyLocation,
  sourceBindingId: string,
  courseId: string,
  findText: string,
  replaceText: string,
  signal: AbortSignal,
): Promise<GuardedSource> {
  const resolve = plannerResolver(runtime.gateway);
  const read = async (name: string, args: JsonObject): Promise<JsonObject> => {
    const result = await runtime.gateway.callSourceOwned(resolve(name, true), {
      ...args,
      _morrow: { source_binding_id: sourceBindingId },
    }, { signal, upstreamTimeoutMs: 120_000 });
    return canvasReadResult(runtime.gateway, result).data as JsonObject;
  };
  const bodyField = BODY_FIELD[location.kind];
  const guardIdField = GUARD_ID_FIELD[location.kind];
  const guardKind = GUARD_KIND_FOR[location.kind];
  if (location.kind === "module_item") {
    const modules = await runtime.gateway.callSourceOwned(resolve("canvas_list_modules", true), {
      course_id: courseId,
      include: ["items"],
      _morrow: { source_binding_id: sourceBindingId },
    }, { signal, upstreamTimeoutMs: 120_000 });
    const resolved = canvasReadResult(runtime.gateway, modules).data;
    const rows = Array.isArray(resolved) ? resolved : [];
    const module = rows.find((row) => isJsonObject(row) && asId(row.id) === location.module_id);
    const items = isJsonObject(module) && Array.isArray(module.items) ? module.items : [];
    const item = items.find((row) => isJsonObject(row) && asId(row.id) === location.id);
    if (!isJsonObject(item) || typeof item.external_url !== "string"
      || normalizeNeedle("url", item.external_url) !== normalizeNeedle("url", findText)) {
      throw new CourseCopyFixError("changed_since");
    }
    return {
      kind: "module_item",
      id: location.id,
      ...(location.module_id ? { moduleId: location.module_id } : {}),
      body: item.external_url,
      guard: {},
      writeTool: WRITE_TOOL.module_item,
      writeArguments: {
        course_id: courseId,
        module_id: location.module_id!,
        id: location.id,
        module_item_external_url: replaceText,
        _morrow: { source_binding_id: sourceBindingId },
      },
    };
  }
  if (location.kind === "page") {
    const [page, revision] = await Promise.all([
      read("canvas_show_page_courses", { course_id: courseId, url_or_id: location.id }),
      read("canvas_show_revision_courses_latest", { course_id: courseId, url_or_id: location.id }),
    ]);
    const body = page.body;
    if (typeof body !== "string" || page.editor === "block_editor" || page.block_editor_attributes != null) {
      throw new CourseCopyFixError("page_unguardable");
    }
    if (!isJsonObject(revision) || revision.latest !== true || revision.body !== body) {
      throw new CourseCopyFixError("changed_since");
    }
    const fields: JsonObject = {};
    for (const field of ["url", "title", "published", "front_page", "editing_roles"]) {
      const expectedType = ["published", "front_page"].includes(field) ? "boolean" : "string";
      if (typeof page[field] !== expectedType) throw new CourseCopyFixError("changed_since");
      fields[field] = page[field];
    }
    if (typeof page.publish_at !== "string" && page.publish_at !== null) throw new CourseCopyFixError("changed_since");
    fields.publish_at = page.publish_at;
    const guard: JsonObject = {
      kind: "page_text",
      course_id: courseId,
      page_id: asId(page.page_id),
      revision_id: asId(revision.revision_id),
      body_sha256: sha256Text(stableText(body)),
      fields,
      find_text: findText,
      replace_text: replaceText,
    };
    return {
      kind: "page",
      id: location.id,
      body,
      guard,
      writeTool: WRITE_TOOL.page,
      writeArguments: {
        course_id: courseId,
        url_or_id: location.id,
        _morrow: { source_binding_id: sourceBindingId, canvas_content_guard: guard },
      },
    };
  }
  const record = await read(READ_TOOL[location.kind]!, location.kind === "syllabus"
    ? { id: courseId, include: ["syllabus_body"] }
    : { course_id: courseId, id: location.id });
  const body = record[bodyField!];
  const itemId = location.kind === "syllabus" ? courseId : location.id;
  if (typeof body !== "string" || asId(record.id) !== itemId) throw new CourseCopyFixError("changed_since");
  const protectedState = { ...record };
  delete protectedState[bodyField!];
  delete protectedState.updated_at;
  const guard: JsonObject = {
    kind: guardKind!,
    course_id: courseId,
    [guardIdField!]: itemId,
    body_sha256: sha256Text(stableText(body)),
    protected_state_sha256: sha256Json(protectedState),
    find_text: findText,
    replace_text: replaceText,
  };
  const writeArguments: JsonObject = location.kind === "assignment"
    ? { course_id: courseId, id: location.id }
    : location.kind === "discussion"
      ? { course_id: courseId, topic_id: location.id }
      : location.kind === "quiz"
        ? { course_id: courseId, id: location.id }
        : { course_id: courseId, id: courseId };
  writeArguments._morrow = { source_binding_id: sourceBindingId, canvas_content_guard: guard };
  return {
    kind: location.kind,
    id: location.id,
    body,
    guard,
    writeTool: WRITE_TOOL[location.kind],
    writeArguments,
  };
}

interface VerifiedGuardedPatch {
  readonly courseId: string;
  readonly sourceBindingId: string;
  readonly needleKind: NeedleKind;
  readonly findText: string;
  readonly replaceText: string;
  readonly exclude: { readonly kind: string; readonly id: string };
}

function verifiedGuardedPatch(operation: JsonObject): VerifiedGuardedPatch {
  if (operation.verificationStatus !== "verified") {
    throw new CourseCopyFixError("The original change is not verified yet, so Morrow will not repeat it.");
  }
  const plan = isJsonObject(operation.plan) ? operation.plan : null;
  const args = plan && isJsonObject(plan.arguments) ? plan.arguments : null;
  const routing = args && isJsonObject(args._morrow) ? args._morrow : null;
  const guard = routing && isJsonObject(routing.canvas_content_guard) ? routing.canvas_content_guard : null;
  if (!guard || typeof guard.kind !== "string" || typeof guard.find_text !== "string"
    || typeof guard.replace_text !== "string" || guard.find_text.length === 0
    || guard.find_text === guard.replace_text) {
    throw new CourseCopyFixError("The original change was not a guarded text change, so there is nothing to repeat.");
  }
  const kind = GUARD_KINDS[guard.kind];
  if (!kind) throw new CourseCopyFixError("Morrow cannot repeat this kind of change across a course.");
  const courseId = asId(args?.course_id) || asId(guard.course_id);
  if (!/^[1-9][0-9]{0,18}$/u.test(courseId)) throw new CourseCopyFixError("The original change does not name one exact course.");
  const sourceBindingId = typeof operation.sourceBindingId === "string" && operation.sourceBindingId
    ? operation.sourceBindingId
    : typeof routing?.source_binding_id === "string" ? routing.source_binding_id : "";
  if (!sourceBindingId) throw new CourseCopyFixError("The original change does not name one exact Canvas connection.");
  const excludeId = kind === "page"
    ? asId(args?.url_or_id)
    : kind === "syllabus" ? courseId : asId(guard[GUARD_ID_FIELD[kind]!]);
  if (!excludeId) throw new CourseCopyFixError("The original change does not name the exact item it changed.");
  return {
    courseId,
    sourceBindingId,
    needleKind: looksLikeUrl(guard.find_text) ? "url" : "text",
    findText: guard.find_text,
    replaceText: guard.replace_text,
    exclude: { kind, id: excludeId },
  };
}

export interface CourseCopyFixPlan {
  readonly schema: typeof COURSE_COPY_FIX_SCHEMA;
  readonly from_operation_id: string;
  readonly sentence: string;
  readonly planned: readonly CourseCopyLocation[];
  readonly dropped: readonly string[];
  readonly refused: readonly { readonly kind: string; readonly id: string; readonly module_id?: string; readonly reason: string }[];
  readonly scan: CourseCopiesResult;
  readonly batch: JsonObject;
  readonly manifest: JsonObject;
  readonly note?: string;
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Re-scans the course and freezes one reviewed child per remaining copy.
 *
 * A hard refusal (the operation is not verified or is not a guarded text patch)
 * throws, so nothing is planned. A per-location refusal is reported beside the
 * plan and never blocks the other children.
 */
export async function planCourseCopyFix(
  runtime: CourseCopyPlannerRuntime,
  value: CourseCopyFixInput,
  options: { readonly signal?: AbortSignal; readonly deadlineAt?: number } = {},
): Promise<CourseCopyFixPlan> {
  const input = copyFixInputSchema.parse(value);
  const operation = runtime.operationGet(input.from_operation_id);
  const original = verifiedGuardedPatch(operation);
  const signal = options.signal ?? AbortSignal.timeout(120_000);
  const scan = await findCourseCopies(runtime.gateway, {
    source_binding_id: original.sourceBindingId,
    course_id: original.courseId,
    needle_kind: original.needleKind,
    needle: original.findText,
  }, {
    signal,
    ...(options.deadlineAt === undefined ? {} : { deadlineAt: options.deadlineAt }),
    exclude: original.exclude,
  });

  const requested = input.location_ids === undefined ? null : new Set(input.location_ids);
  const dropped: string[] = [];
  const candidates: CourseCopyLocation[] = [];
  for (const location of scan.locations) {
    const key = locationKey(location);
    if (requested === null || requested.has(key)) candidates.push(location);
  }
  if (requested !== null) {
    const present = new Set(scan.locations.map((location) => locationKey(location)));
    for (const key of requested) if (!present.has(key)) dropped.push(key);
  }

  const refused: { kind: string; id: string; module_id?: string; reason: string }[] = [];
  const operations: CreateGatewayBatchOperationInput[] = [];
  const planned: CourseCopyLocation[] = [];
  for (const location of candidates) {
    signal.throwIfAborted();
    try {
      const fresh = await guardedSource(
        runtime, location, original.sourceBindingId, original.courseId,
        original.findText, original.replaceText, signal,
      );
      // A URL that appears only inside an href or src is not visible text, so a
      // guarded text change cannot reach it. Refuse it here, before review,
      // instead of sending a child the Bridge would refuse.
      if (fresh.kind !== "module_item") {
        const issue = copyAnchorIssue(fresh.body, original.findText);
        if (issue !== null) {
          refused.push({
            kind: location.kind,
            id: location.id,
            ...(location.module_id ? { module_id: location.module_id } : {}),
            reason: anchorRefusalMessage(issue),
          });
          continue;
        }
      }
      operations.push({
        childId: childIdFor(location),
        courseId: original.courseId,
        tool: fresh.writeTool,
        sourceBindingId: original.sourceBindingId,
        arguments: fresh.writeArguments,
        sourceObservationDigest: sha256Json({ kind: location.kind, id: location.id, guard: fresh.guard }),
      });
      planned.push(location);
    } catch (error) {
      refused.push({
        kind: location.kind,
        id: location.id,
        ...(location.module_id ? { module_id: location.module_id } : {}),
        reason: error instanceof CourseCopyFixError && error.message === "page_unguardable"
          ? "This page uses the block editor, so Morrow cannot guard a text change on it. Open the page and update the link directly."
          : "This item changed since the search. Run the search again before fixing it.",
      });
    }
  }

  if (operations.length === 0) {
    throw new CourseCopyFixError("No other copy can be fixed in one reviewed batch. Run the search again or update the remaining items directly.");
  }

  const planDigest = sha256Json({
    schema: COURSE_COPY_FIX_SCHEMA,
    fromOperationId: input.from_operation_id,
    courseId: original.courseId,
    needleDigest: sha256Text(original.findText),
    scanDigest: courseCopiesDigest(scan),
    children: operations.map((operation) => ({
      childId: operation.childId,
      tool: operation.tool,
      requestDigest: sha256Json(operation.arguments),
    })),
  });
  const batchId = `bat:course-copy-fix:${planDigest.slice(0, 40)}`;
  // A module item external URL has no content guard, so its child always asks
  // first, even in an Edit course. Forcing review for the whole batch keeps that
  // promise when one module item child is present and never widens another child.
  const forceReview = operations.some((operation) => operation.tool === "canvas_update_module_item");
  const created = await runtime.batchCreate({
    batchId,
    name: "Fix this link everywhere in the course",
    mode: "stage_writes",
    concurrency: 1,
    operationFamily: "course_copy_fix",
    ...(forceReview ? { forceReview: true } : {}),
    courseSet: {
      source: "explicit",
      courseIds: [original.courseId],
      complete: true,
      paginationComplete: true,
      snapshotDigest: sha256Json({ courseId: original.courseId, scanDigest: courseCopiesDigest(scan) }),
    },
    profileDigest: sha256Json({ profile: runtime.gateway.config.profile, catalog: runtime.gateway.catalog.digest }),
    planDigest,
    requestEstimate: operations.length,
    operations,
  });
  const count = operations.length;
  const noun = original.needleKind === "url" ? "link" : "text";
  return {
    schema: COURSE_COPY_FIX_SCHEMA,
    from_operation_id: input.from_operation_id,
    sentence: `This ${noun} appears in ${count} more ${count === 1 ? "place" : "places"} in this course. Fix them too?`,
    planned,
    dropped,
    refused,
    scan,
    batch: isJsonObject(created.batch) ? created.batch : {},
    manifest: isJsonObject(created.manifest) ? created.manifest : {},
    ...(typeof created.note === "string" ? { note: created.note } : {}),
  };
}

function findCopiesResult(result: CourseCopiesResult): CallToolResult {
  const count = result.locations.length;
  const first = count === 0
    ? (result.complete
      ? "No other copy was found in this course."
      : "No copy was found in the collections Morrow could read, and this scan is incomplete.")
    : `${count} other ${count === 1 ? "item holds" : "items hold"} a copy of this ${result.needle_kind === "url" ? "link" : "text"}.`;
  const partial = result.complete
    ? ""
    : result.reason === "deadline_reached"
      ? " The scan stopped at its time limit, so this list is not complete."
      : " Some collections could not be read, so this list is not complete.";
  return {
    content: [{ type: "text", text: `${first}${partial} Locations only: Morrow did not return any body text or the matched ${result.needle_kind === "url" ? "link" : "text"}.` }],
    structuredContent: result as unknown as JsonObject,
  };
}

export function registerCourseCopyTools(server: McpServer, runtime: CourseCopyPlannerRuntime): void {
  server.registerTool("morrow_course_find_copies", {
    title: "Find other copies of one link or phrase in a course",
    description: "Read every page body, assignment, discussion, classic quiz, module external URL, and the course syllabus in one course and return only the locations that still hold one exact link or one exact visible phrase. Never returns body text or the matched value. A list longer than one browser read is resumed. A collection that could not be read is named and the result is not complete. No Canvas write occurs.",
    inputSchema: findCopiesInputSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, async (value, context) => {
    const input = findCopiesInputSchema.parse(value);
    const result = await findCourseCopies(runtime.gateway, input, { signal: context.mcpReq.signal });
    return await runtime.gateway.redactMcpEgress(
      findCopiesResult(result) as unknown as JsonObject,
      { course_id: input.course_id, _morrow: { source_binding_id: input.source_binding_id } },
      { signal: context.mcpReq.signal, toolName: "morrow_course_find_copies" },
    ) as unknown as CallToolResult;
  });

  server.registerTool("morrow_plan_course_copy_fix", {
    title: "Prepare a course-wide repeat of one verified text fix",
    description: "Plan one reviewed batch that repeats an already verified guarded text change everywhere the same old link or phrase remains in the course. Each item is read fresh and carries its own guard, so an item that changed fails alone. The person reviews the batch once. No Canvas write occurs while planning.",
    inputSchema: copyFixInputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, async (value, context) => {
    try {
      const plan = await planCourseCopyFix(runtime, value, { signal: context.mcpReq.signal });
      const refused = plan.refused.length === 0
        ? ""
        : ` ${plan.refused.length} ${plan.refused.length === 1 ? "item cannot" : "items cannot"} be fixed this way; the plan names why.`;
      const incomplete = plan.scan.complete
        ? ""
        : " This scan was not complete: some collections could not be read, so more copies may remain.";
      return {
        content: [{ type: "text", text: `${plan.sentence}${refused}${incomplete} No change has been sent. ${plan.note ?? "One review covers this exact batch."}` }],
        structuredContent: plan as unknown as JsonObject,
      } as CallToolResult;
    } catch (error) {
      return {
        isError: true,
        content: [{ type: "text", text: `No change was planned. ${error instanceof CourseCopyFixError ? error.message : "Morrow could not finish the course copy check. Run the search again and try once more."}` }],
        structuredContent: { schema: "morrow.problem.v1", code: "course_copy_fix_not_planned" },
      };
    }
  });
}

export { COURSE_COPIES_SCHEMA };

/**
 * One consistent grading state for every Canvas write that changes it.
 *
 * A grading write changes three things that must agree: the assignment's points,
 * its grading type, and whether a rubric is used for grading. Canvas does part
 * of this itself, so the plan a person reviews and the check after the write
 * come from one place. When a change leaves a grading rubric contradicting the
 * assignment, the rubric stops being used for grading in the same change. Every
 * grading field the write changed is compared with the plan; a change nobody
 * planned is reported, never hidden.
 *
 * The comparison treats a hide flag that either read did not carry as unchanged.
 * Canvas omits a rubric hide flag on one read and returns it on the next, and
 * that omission is not a divergence. Non-hide grading fields compare present
 * against missing as a real change so removed rubrics or cleared totals never
 * go unreported. A planned field that the fresh read does carry must match the
 * plan, or the plan is unmet.
 */

import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { isJsonObject, sha256Json, type JsonObject } from "@morrow/contracts";
import * as z from "zod/v4";
import { canvasReadResult } from "./canvas-read.js";
import type { GatewayRuntime } from "./runtime.js";
import type { CreateGatewayBatchInput, CreateGatewayBatchOperationInput } from "./morrow-runtime.js";

export const POINTS_GRADING_TYPES: readonly string[] = Object.freeze([
  "points",
  "percent",
  "letter_grade",
  "gpa_scale",
]);

export const GRADING_FIELDS = Object.freeze([
  "points_possible",
  "grading_type",
  "use_rubric_for_grading",
  "rubric_total",
  "hide_points",
  "hide_score_total",
] as const);

export type GradingField = typeof GRADING_FIELDS[number];

export interface AssignmentGradingState {
  readonly points_possible: number | null;
  readonly grading_type: string | null;
  readonly use_rubric_for_grading: boolean;
  readonly rubric: boolean;
  readonly rubric_id: unknown;
  readonly rubric_total: number | null;
  readonly hide_points: boolean | undefined;
  readonly hide_score_total: boolean | undefined;
}

export interface GradingChange {
  readonly field: string;
  readonly from: unknown;
  readonly to: unknown;
  readonly reason: string;
}

export interface GradingReport {
  readonly consistent: boolean;
  readonly changed: readonly string[];
  readonly unplanned_changes: readonly string[];
  readonly unmet_plan: readonly string[];
  readonly contradictions: readonly string[];
  readonly rubric_points_differ: boolean;
  readonly before: AssignmentGradingState;
  readonly after: AssignmentGradingState;
  readonly sentence: string;
}

type Row = Record<string, unknown>;

function row(value: unknown): Row {
  return isJsonObject(value) ? value as Row : {};
}

/** A Canvas point value as a number; a boolean and a missing value are not numbers. */
export function number(value: unknown): number | null {
  if (typeof value === "boolean" || value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** A point value a person reads: 30, not 30.0. */
export function shown(value: unknown): unknown {
  const result = number(value);
  if (result === null) return value;
  return Number.isInteger(result) ? result : result;
}

function points(value: unknown): number | null {
  return number(value);
}

/** The point total of the rubric an assignment carries, or of a rubric object. */
export function rubricTotal(assignmentOrRubric: unknown): number | null {
  const value = row(assignmentOrRubric);
  const settings = row(value.rubric_settings);
  if (isJsonObject(value.rubric_settings)) {
    const total = points(settings.points_possible);
    if (total !== null) return total;
  } else {
    const total = points(value.points_possible);
    if (total !== null) return total;
  }
  const criteria = Array.isArray(value.rubric) ? value.rubric : Array.isArray(value.data) ? value.data : [];
  if (criteria.length > 0) {
    const values = criteria.filter(isJsonObject).map((criterion) => points(criterion.points));
    if (values.length > 0 && values.every((entry) => entry !== null)) {
      return round4(values.reduce<number>((sum, entry) => sum + (entry ?? 0), 0));
    }
  }
  return null;
}

/** The point total of the criteria about to be sent, as a list or Canvas's keyed map. */
export function rubricSum(criteria: unknown): number {
  const rows: unknown[] = Array.isArray(criteria)
    ? criteria
    : isJsonObject(criteria) ? Object.values(criteria) : [];
  return round4(rows
    .filter(isJsonObject)
    .reduce<number>((sum, criterion) => sum + (points(criterion.points) ?? 0), 0));
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function hideFlag(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

/** The grading facts of one assignment as Canvas returns it. */
export function assignmentState(assignment: unknown): AssignmentGradingState {
  const value = row(assignment);
  const settings = row(value.rubric_settings);
  const criteria = Array.isArray(value.rubric) ? value.rubric : [];
  const isBaselineSnapshot = !isJsonObject(value.rubric_settings)
    && !Array.isArray(value.rubric)
    && Object.hasOwn(value, "rubric_total");
  const baselineRubricTotal = isBaselineSnapshot ? points(value.rubric_total) : null;
  const hasRubric = criteria.length > 0
    || Object.keys(settings).length > 0
    || baselineRubricTotal !== null
    || value.rubric === true;
  return {
    points_possible: points(value.points_possible),
    grading_type: typeof value.grading_type === "string" && value.grading_type ? value.grading_type : null,
    use_rubric_for_grading: value.use_rubric_for_grading === true,
    rubric: hasRubric,
    rubric_id: settings.id,
    rubric_total: isBaselineSnapshot ? baselineRubricTotal : (hasRubric ? rubricTotal(value) : null),
    hide_points: isBaselineSnapshot ? hideFlag(value.hide_points) : hideFlag(settings.hide_points),
    hide_score_total: isBaselineSnapshot ? hideFlag(value.hide_score_total) : hideFlag(settings.hide_score_total),
  };
}

/**
 * Numeric comparison: an integer and the same value as a float are
 * the same, and a numeric string compares to its number.
 */
export function sameValue(left: unknown, right: unknown): boolean {
  if (typeof left === "number" && Number.isFinite(left)) {
    const other = number(right);
    return other !== null && left === other;
  }
  return left === right;
}

const HIDE_FLAG_FIELDS: ReadonlySet<GradingField> = new Set(["hide_points", "hide_score_total"]);

/**
 * Whether one grading field really changed. Hide flags omitted by Canvas on one
 * read are ignored; all other grading fields treat presence vs absence as a change.
 */
function fieldChanged(field: GradingField, before: unknown, after: unknown): boolean {
  if (HIDE_FLAG_FIELDS.has(field)) {
    if (before === undefined || before === null || after === undefined || after === null) return false;
    return !sameValue(before, after);
  }
  return !sameValue(before ?? null, after ?? null);
}

function formatChangeValue(value: unknown): string {
  return value === undefined || value === null ? "unset" : String(value);
}

function change(field: string, before: unknown, after: unknown, reason: string): GradingChange {
  return { field, from: shown(before), to: shown(after), reason };
}

function fromTo(changes: readonly GradingChange[]): string {
  return changes.map((entry) => `${entry.field} ${formatChangeValue(entry.from)} to ${formatChangeValue(entry.to)}`).join("; ");
}

export interface RubricGradingPlan {
  readonly use_for_grading: boolean;
  readonly assignment: JsonObject;
  readonly changes: readonly GradingChange[];
  readonly decision: string;
  readonly consistent: true;
}

/** The grading state an attached rubric leaves, and the fields that change. */
export function planRubricGrading(
  assignment: unknown,
  total: number,
  useForGrading: boolean,
  hideScoreTotal?: boolean,
  hidePoints?: boolean,
): RubricGradingPlan {
  const state = assignmentState(assignment);
  const payload: JsonObject = {};
  const changes: GradingChange[] = [];
  const grading = useForGrading === true;
  if (grading && !POINTS_GRADING_TYPES.includes(state.grading_type ?? "")) {
    payload.grading_type = "points";
    changes.push(change(
      "grading_type", state.grading_type, "points",
      "a rubric used for grading scores points, so the assignment must be graded by points",
    ));
  }
  if (grading && !sameValue(state.points_possible, total)) {
    payload.points_possible = total;
    changes.push(change(
      "points_possible", state.points_possible, total,
      "a rubric used for grading sets the assignment's points to the rubric total",
    ));
  }
  if (state.use_rubric_for_grading !== grading) {
    changes.push(change(
      "use_rubric_for_grading", state.use_rubric_for_grading, grading,
      grading ? "the rubric is attached for grading" : "the rubric is attached for display only",
    ));
  }
  if (!sameValue(state.rubric_total, total)) {
    changes.push(change("rubric_total", state.rubric_total, total, "the attached rubric's point total"));
  }
  if (typeof hidePoints === "boolean" && state.hide_points !== hidePoints) {
    changes.push(change("hide_points", state.hide_points, hidePoints, "whether the rubric's points are hidden from students"));
  }
  if (typeof hideScoreTotal === "boolean" && state.hide_score_total !== hideScoreTotal) {
    changes.push(change("hide_score_total", state.hide_score_total, hideScoreTotal, "whether the rubric's score total is hidden from students"));
  }
  const finalType = typeof payload.grading_type === "string" ? payload.grading_type : state.grading_type;
  let decision: string;
  if (grading) {
    decision = Object.keys(payload).length > 0
      ? `The rubric grades this assignment, so the assignment changes to ${String(shown(total))} points and is graded by ${finalType ?? "points"} (${fromTo(changes)}).`
      : `The rubric grades this assignment and already matches it: ${String(shown(total))} points, graded by ${finalType ?? "points"}.`;
  } else {
    decision = `The rubric is attached for display only. The assignment keeps ${String(shown(state.points_possible))} points and ${state.grading_type ?? "its"} grading.`;
  }
  return { use_for_grading: grading, assignment: payload, changes, decision, consistent: true };
}

export interface AttachedGrading {
  readonly id: unknown;
  readonly association_id: unknown;
  readonly total: number | null;
  readonly use_for_grading: boolean;
}

export interface AssignmentChangePlan {
  readonly association: JsonObject | null;
  readonly association_id: unknown;
  readonly changes: readonly GradingChange[];
  readonly decision: string | null;
}

/** The rubric change a requested assignment update needs to stay consistent. */
export function planAssignmentChange(
  assignment: unknown,
  requested: { readonly grading_type?: unknown; readonly points_possible?: unknown },
  grading: AttachedGrading | null,
): AssignmentChangePlan {
  const state = assignmentState(assignment);
  const result: { association: JsonObject | null; association_id: unknown; changes: GradingChange[]; decision: string | null } = {
    association: null,
    association_id: grading?.association_id ?? null,
    changes: [],
    decision: null,
  };
  if (!grading || grading.use_for_grading !== true) return result;
  const gradingType = String(requested.grading_type ?? state.grading_type ?? "");
  if (!POINTS_GRADING_TYPES.includes(gradingType)) {
    result.association = { rubric_id: grading.id, use_for_grading: false };
    result.changes.push(change(
      "use_rubric_for_grading", true, false,
      `the assignment becomes ${gradingType || "not graded"}, and a rubric cannot grade that`,
    ));
    result.decision = `The rubric stops being used for grading, because the assignment becomes ${gradingType || "not graded"} and a rubric cannot grade it.`;
  }
  return result;
}

export interface RubricUpdateStep {
  readonly assignment_id: string;
  readonly assignment: JsonObject;
  readonly fields: readonly GradingField[];
}

export interface RubricUpdatePlan {
  readonly association_id: unknown;
  readonly steps: readonly RubricUpdateStep[];
  readonly changes: readonly (GradingChange & { readonly assignment_id: string })[];
  readonly decision: string;
}

/** The assignment changes a rubric criteria edit needs to stay consistent. */
export function planRubricUpdate(
  rubric: unknown,
  total: number,
  assignments: readonly unknown[],
  skipPoints = false,
): RubricUpdatePlan {
  const changes: (GradingChange & { assignment_id: string })[] = [];
  const steps: RubricUpdateStep[] = [];
  const associationId = isJsonObject(rubric) ? row(rubric).association_id : undefined;
  for (const assignment of assignments) {
    const state = assignmentState(assignment);
    const assignmentId = isJsonObject(assignment) ? String(row(assignment).id ?? "") : "";
    if (!assignmentId || !state.use_rubric_for_grading) continue;
    const fields: GradingField[] = [];
    if (!POINTS_GRADING_TYPES.includes(state.grading_type ?? "")) {
      fields.push("grading_type");
      changes.push({
        assignment_id: assignmentId,
        field: "grading_type",
        from: state.grading_type,
        to: "points",
        reason: "a rubric used for grading needs a points grading type",
      });
    }
    if (!skipPoints && !sameValue(state.points_possible, total)) {
      fields.push("points_possible");
      changes.push({
        assignment_id: assignmentId,
        field: "points_possible",
        from: shown(state.points_possible),
        to: shown(total),
        reason: "Canvas sets the points to the rubric total on this update",
      });
    }
    if (fields.length > 0) {
      const assignment: JsonObject = {};
      if (fields.includes("grading_type")) assignment.grading_type = "points";
      if (fields.includes("points_possible")) assignment.points_possible = total;
      steps.push({ assignment_id: assignmentId, assignment, fields });
    }
  }
  const decision = steps.length === 0
    ? "Every assignment this rubric grades already matches its new total and grading type."
    : `${steps.length} graded ${steps.length === 1 ? "assignment moves" : "assignments move"} to the rubric's new total and points grading.`;
  return { association_id: associationId, steps, changes, decision };
}

/**
 * What one write changed, which of it the plan named, and any contradiction.
 * A field either read did not carry is unchanged; a planned field the fresh
 * read carries must match the plan.
 */
export function gradingReport(
  planned: readonly (Partial<GradingChange> & { readonly field?: unknown })[],
  before: unknown,
  after: unknown,
  rubricAfter?: JsonObject | null,
): GradingReport & { readonly rubric?: JsonObject } {
  const earlier = assignmentState(before);
  const later = assignmentState(after);
  const named = new Map<string, unknown>();
  for (const entry of planned) {
    if (typeof entry.field === "string") named.set(entry.field, entry.to);
  }
  const changed = GRADING_FIELDS.filter((field) => fieldChanged(field, earlier[field], later[field]));
  const unplanned = changed.filter((field) => !named.has(field));
  const unmet: string[] = [];
  for (const [field, value] of named) {
    if (!(field in later)) continue;
    const current = later[field as GradingField];
    if ((current === undefined || current === null) && HIDE_FLAG_FIELDS.has(field as GradingField)) continue;
    if (!sameValue(current, value)) unmet.push(field);
  }
  const contradictions: string[] = [];
  if (later.use_rubric_for_grading && typeof later.grading_type === "string" && later.grading_type.length > 0
    && !POINTS_GRADING_TYPES.includes(later.grading_type)) {
    contradictions.push(`the assignment is graded ${later.grading_type} but its rubric is used for grading`);
  }
  const pointsDiffer = later.use_rubric_for_grading && later.rubric_total !== null
    && !sameValue(later.points_possible, later.rubric_total);
  const report: GradingReport & { rubric?: JsonObject } = {
    consistent: contradictions.length === 0,
    changed,
    unplanned_changes: unplanned,
    unmet_plan: unmet,
    contradictions,
    rubric_points_differ: pointsDiffer,
    before: earlier,
    after: later,
    sentence: gradingSentence(changed, unplanned, contradictions),
    ...(rubricAfter ? { rubric: rubricAfter } : {}),
  };
  return report;
}

function gradingSentence(changed: readonly string[], unplanned: readonly string[], contradictions: readonly string[]): string {
  if (contradictions.length > 0) return `The change left an inconsistent grading setup: ${contradictions.join("; ")}.`;
  if (unplanned.length > 0) return `Canvas also changed ${unplanned.join(", ")}, which was not in the plan.`;
  if (changed.length > 0) return `Changed ${changed.join(", ")} as planned.`;
  return "No grading field changed.";
}

/**
 * The readback verdict for the runtime. A change the plan did not name, an unmet
 * planned value, or an inconsistent grading setup diverges. The reason carries
 * field names only, never a person or a learner.
 */
export function gradingVerification(report: GradingReport): { readonly effect: "diverged"; readonly reason: string } | null {
  if (report.contradictions.length > 0) {
    return { effect: "diverged", reason: `grading_inconsistent:${report.contradictions.join(";")}` };
  }
  if (report.unplanned_changes.length > 0) {
    return { effect: "diverged", reason: `unplanned_change:${report.unplanned_changes.join(",")}` };
  }
  if (report.unmet_plan.length > 0) {
    return { effect: "diverged", reason: `unmet_plan:${report.unmet_plan.join(",")}` };
  }
  if (report.rubric_points_differ) {
    return { effect: "diverged", reason: "rubric_points_differ" };
  }
  return null;
}

const gradingTypeSchema = z.enum(["points", "percent", "letter_grade", "gpa_scale", "pass_fail", "not_graded"]);
const courseIdSchema = z.string().regex(/^[1-9][0-9]{0,18}$/u);
const exactIdSchema = z.string().regex(/^[1-9][0-9]{0,18}$/u);

const attachInput = z.strictObject({
  kind: z.literal("attach_grading_rubric"),
  source_binding_id: z.string().min(1).max(160),
  course_id: courseIdSchema,
  assignment_id: exactIdSchema,
  rubric_total: z.number().positive().max(1_000_000),
  use_for_grading: z.boolean(),
  hide_score_total: z.boolean().optional(),
});
const assignmentInput = z.strictObject({
  kind: z.literal("assignment_change"),
  source_binding_id: z.string().min(1).max(160),
  course_id: courseIdSchema,
  assignment_id: exactIdSchema,
  grading_type: gradingTypeSchema.optional(),
  points_possible: z.number().min(0).max(1_000_000).optional(),
});
const rubricInput = z.strictObject({
  kind: z.literal("rubric_update"),
  source_binding_id: z.string().min(1).max(160),
  course_id: courseIdSchema,
  rubric_id: exactIdSchema,
  rubric_total: z.number().positive().max(1_000_000),
  criteria: z.array(z.record(z.string(), z.unknown())).max(1_000).optional(),
  skip_points: z.boolean().optional(),
});

export const gradingChangeInputSchema = z.discriminatedUnion("kind", [attachInput, assignmentInput, rubricInput]);
export type GradingChangeInput = z.infer<typeof gradingChangeInputSchema>;

/** The runtime pieces the planner needs. MorrowRuntime satisfies it through `gateway`. */
export interface GradingPlannerRuntime {
  readonly gateway: Pick<GatewayRuntime, "config" | "catalog" | "searchCatalog" | "capabilityGet" | "callSourceOwned" | "resultPage">;
  readonly batchCreate: (input: CreateGatewayBatchInput) => Promise<JsonObject>;
}

class GradingPlanError extends Error {}

function resolver(gateway: Pick<GatewayRuntime, "searchCatalog" | "capabilityGet">) {
  let source: string | undefined;
  return (name: string, readOnly: boolean): string => {
    const matches = gateway.searchCatalog({ query: name, limit: 100 }).tools.filter((candidate) => {
      const descriptor = gateway.capabilityGet(candidate.publicName).descriptor;
      return candidate.upstreamName === name && candidate.annotations?.readOnlyHint === readOnly
        && (!source || candidate.upstreamId === source) && isJsonObject(descriptor)
        && isJsonObject(descriptor.route) && descriptor.route.backend === "canvas-connector";
    });
    if (matches.length !== 1) throw new GradingPlanError("The Canvas connection needed for this grading change is unavailable.");
    source = matches[0]!.upstreamId;
    return matches[0]!.publicName;
  };
}

function asId(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
  return "";
}

async function read(
  runtime: GradingPlannerRuntime,
  sourceBindingId: string,
  name: string,
  args: JsonObject,
  signal: AbortSignal,
): Promise<JsonObject> {
  const tool = resolver(runtime.gateway)(name, true);
  const result = await runtime.gateway.callSourceOwned(tool, {
    ...args,
    _morrow: { source_binding_id: sourceBindingId },
  }, { signal, upstreamTimeoutMs: 120_000 });
  return canvasReadResult(runtime.gateway, result).data as JsonObject;
}

async function readAssignment(runtime: GradingPlannerRuntime, sourceBindingId: string, courseId: string, assignmentId: string, signal: AbortSignal): Promise<JsonObject> {
  const assignment = await read(runtime, sourceBindingId, "canvas_get_single_assignment", { course_id: courseId, id: assignmentId }, signal);
  if (asId(assignment.id) !== assignmentId) throw new GradingPlanError("Canvas did not return this exact assignment.");
  return assignment;
}

function associationOf(rubric: JsonObject, assignmentId: string): { readonly id: string; readonly rubricId: string; readonly useForGrading: boolean } | null {
  const rows = Array.isArray(rubric.associations) ? rubric.associations : [];
  for (const entry of rows) {
    if (!isJsonObject(entry)) continue;
    if (entry.association_type !== "Assignment") continue;
    if (asId(entry.association_id) !== assignmentId) continue;
    const id = asId(entry.id);
    if (!id) continue;
    return { id, rubricId: asId(entry.rubric_id), useForGrading: entry.use_for_grading === true };
  }
  return null;
}

function baselineOf(assignment: JsonObject): JsonObject {
  const state = assignmentState(assignment);
  return {
    points_possible: state.points_possible,
    grading_type: state.grading_type,
    use_rubric_for_grading: state.use_rubric_for_grading,
    rubric_total: state.rubric_total,
    hide_points: state.hide_points ?? null,
    hide_score_total: state.hide_score_total ?? null,
  };
}

function withBaseline(argumentsValue: JsonObject, baseline: JsonObject): JsonObject {
  const routing = isJsonObject(argumentsValue._morrow) ? argumentsValue._morrow : {};
  return { ...argumentsValue, _morrow: { ...routing, grading_baseline: baseline } };
}

export interface GradingPlanResult {
  readonly schema: "morrow.grading-plan.v1";
  readonly kind: GradingChangeInput["kind"];
  readonly sentence: string;
  readonly changes: readonly GradingChange[];
  readonly batch: JsonObject;
  readonly manifest: JsonObject;
  readonly note?: string;
}

/**
 * Reads the current grading state, decides the smallest consistent change, and
 * freezes one reviewed batch. Nothing is sent while planning.
 */
export async function planGradingChange(
  runtime: GradingPlannerRuntime,
  value: GradingChangeInput,
  options: { readonly signal?: AbortSignal } = {},
): Promise<GradingPlanResult> {
  const input = gradingChangeInputSchema.parse(value);
  if (input.kind === "assignment_change" && input.grading_type === undefined && input.points_possible === undefined) {
    throw new GradingPlanError("Choose a grading type, a point total, or both.");
  }
  const signal = options.signal ?? AbortSignal.timeout(60_000);
  const courseId = input.course_id;
  const operations: CreateGatewayBatchOperationInput[] = [];
  let sentence = "";
  let changes: GradingChange[] = [];

  if (input.kind === "attach_grading_rubric") {
    const assignment = await readAssignment(runtime, input.source_binding_id, courseId, input.assignment_id, signal);
    const state = assignmentState(assignment);
    const rubricId = asId(state.rubric_id);
    if (!state.rubric || !rubricId) {
      throw new GradingPlanError("This assignment has no attached rubric, so Morrow cannot attach it for grading.");
    }
    const rubric = await read(runtime, input.source_binding_id, "canvas_get_single_rubric_courses", {
      course_id: courseId, id: rubricId, include: ["associations"],
    }, signal);
    const association = associationOf(rubric, input.assignment_id);
    if (!association) throw new GradingPlanError("Morrow could not read this rubric's association with the assignment.");
    const readTotal = rubricTotal(rubric);
    if (readTotal === null) {
      throw new GradingPlanError("Morrow could not read this rubric's point total.");
    }
    if (!sameValue(readTotal, input.rubric_total)) {
      throw new GradingPlanError(`The rubric's total is ${String(shown(readTotal))} points, not ${String(shown(input.rubric_total))}.`);
    }
    const plan = planRubricGrading(
      assignment, readTotal, input.use_for_grading,
      input.hide_score_total, undefined,
    );
    sentence = plan.decision;
    changes = [...plan.changes];
    const baseline = baselineOf(assignment);
    const assignmentArguments: JsonObject = { course_id: courseId, id: input.assignment_id };
    if (typeof plan.assignment.grading_type === "string") assignmentArguments.assignment_grading_type = plan.assignment.grading_type;
    if (typeof plan.assignment.points_possible === "number") assignmentArguments.assignment_points_possible = plan.assignment.points_possible;
    if (Object.keys(plan.assignment).length > 0) {
      operations.push({
        childId: `grading:assignment:${input.assignment_id}`,
        courseId,
        tool: "canvas_edit_assignment",
        sourceBindingId: input.source_binding_id,
        arguments: withBaseline({ ...assignmentArguments, _morrow: { source_binding_id: input.source_binding_id } }, baseline),
      });
    }
    const associationArguments: JsonObject = {
      course_id: courseId,
      id: association.id,
      rubric_association_rubric_id: association.rubricId || rubricId,
      rubric_association_association_id: input.assignment_id,
      rubric_association_association_type: "Assignment",
      rubric_association_use_for_grading: input.use_for_grading,
      ...(input.hide_score_total === undefined ? {} : { rubric_association_hide_score_total: input.hide_score_total }),
    };
    operations.push({
      childId: `grading:rubric:${association.id}`,
      courseId,
      tool: "canvas_update_rubricassociation",
      sourceBindingId: input.source_binding_id,
      arguments: operations.length === 0
        ? withBaseline({ ...associationArguments, _morrow: { source_binding_id: input.source_binding_id } }, baseline)
        : { ...associationArguments, _morrow: { source_binding_id: input.source_binding_id } },
    });
  } else if (input.kind === "assignment_change") {
    const assignment = await readAssignment(runtime, input.source_binding_id, courseId, input.assignment_id, signal);
    const state = assignmentState(assignment);
    const rubricId = asId(state.rubric_id);
    let attached: AttachedGrading | null = null;
    if (state.use_rubric_for_grading && rubricId) {
      const rubric = await read(runtime, input.source_binding_id, "canvas_get_single_rubric_courses", {
        course_id: courseId, id: rubricId, include: ["associations"],
      }, signal);
      const association = associationOf(rubric, input.assignment_id);
      if (!association) throw new GradingPlanError("Morrow could not read this rubric's association with the assignment.");
      attached = {
        id: rubricId,
        association_id: association.id,
        total: rubricTotal(assignment) ?? rubricTotal(rubric),
        use_for_grading: true,
      };
    }
    const plan = planAssignmentChange(assignment, {
      grading_type: input.grading_type, points_possible: input.points_possible,
    }, attached);
    changes = [...plan.changes];
    sentence = plan.decision
      ?? `The assignment changes to ${String(shown(input.points_possible ?? state.points_possible))} points and ${input.grading_type ?? state.grading_type ?? "its"} grading.`;
    const baseline = baselineOf(assignment);
    const assignmentArguments: JsonObject = { course_id: courseId, id: input.assignment_id };
    if (input.grading_type !== undefined) assignmentArguments.assignment_grading_type = input.grading_type;
    if (input.points_possible !== undefined) assignmentArguments.assignment_points_possible = input.points_possible;
    operations.push({
      childId: `grading:assignment:${input.assignment_id}`,
      courseId,
      tool: "canvas_edit_assignment",
      sourceBindingId: input.source_binding_id,
      arguments: withBaseline({ ...assignmentArguments, _morrow: { source_binding_id: input.source_binding_id } }, baseline),
    });
    if (plan.association && attached) {
      operations.push({
        childId: `grading:rubric:${String(plan.association_id)}`,
        courseId,
        tool: "canvas_update_rubricassociation",
        sourceBindingId: input.source_binding_id,
        arguments: {
          course_id: courseId,
          id: asId(plan.association_id) || asId(attached.association_id),
          rubric_association_rubric_id: rubricId,
          rubric_association_association_id: input.assignment_id,
          rubric_association_association_type: "Assignment",
          rubric_association_use_for_grading: false,
          _morrow: { source_binding_id: input.source_binding_id },
        },
      });
    }
  } else {
    const rubric = await read(runtime, input.source_binding_id, "canvas_get_single_rubric_courses", {
      course_id: courseId, id: input.rubric_id, include: ["associations"],
    }, signal);
    if (asId(rubric.id) !== input.rubric_id) throw new GradingPlanError("Canvas did not return this exact rubric.");
    const associationRows = Array.isArray(rubric.associations) ? rubric.associations : [];
    const assignmentIds = [...new Set(associationRows
      .filter((entry) => isJsonObject(entry) && entry.association_type === "Assignment")
      .map((entry) => asId((entry as JsonObject).association_id))
      .filter((id) => id.length > 0))];
    const assignments: JsonObject[] = [];
    for (const assignmentId of assignmentIds) {
      assignments.push(await readAssignment(runtime, input.source_binding_id, courseId, assignmentId, signal));
    }
    const plan = planRubricUpdate(rubric, input.rubric_total, assignments, input.skip_points === true);
    changes = plan.changes.map((entry) => ({
      field: `assignment ${entry.assignment_id} ${entry.field}`,
      from: entry.from,
      to: entry.to,
      reason: entry.reason,
    }));
    sentence = plan.decision;
    const rubricArguments: JsonObject = {
      course_id: courseId,
      id: input.rubric_id,
      ...(input.criteria === undefined ? {} : { rubric_criteria: input.criteria }),
      ...(input.skip_points === true ? { rubric_skip_updating_points_possible: true } : {}),
    };
    operations.push({
      childId: `grading:rubric:${input.rubric_id}`,
      courseId,
      tool: "canvas_update_single_rubric",
      sourceBindingId: input.source_binding_id,
      arguments: { ...rubricArguments, _morrow: { source_binding_id: input.source_binding_id } },
    });
    for (const step of plan.steps) {
      const assignment = assignments.find((entry) => asId(entry.id) === step.assignment_id);
      if (!assignment) continue;
      const assignmentArguments: JsonObject = { course_id: courseId, id: step.assignment_id };
      if (typeof step.assignment.grading_type === "string") assignmentArguments.assignment_grading_type = step.assignment.grading_type;
      if (typeof step.assignment.points_possible === "number") assignmentArguments.assignment_points_possible = step.assignment.points_possible;
      operations.push({
        childId: `grading:assignment:${step.assignment_id}`,
        courseId,
        tool: "canvas_edit_assignment",
        sourceBindingId: input.source_binding_id,
        arguments: withBaseline({ ...assignmentArguments, _morrow: { source_binding_id: input.source_binding_id } }, baselineOf(assignment)),
      });
    }
  }

  if (operations.length === 0) throw new GradingPlanError("No grading change is needed for this exact request.");
  const planDigest = sha256Json({
    schema: "morrow.grading-plan.v1",
    kind: input.kind,
    courseId,
    children: operations.map((operation) => ({
      childId: operation.childId,
      tool: operation.tool,
      requestDigest: sha256Json(operation.arguments),
    })),
  });
  const created = await runtime.batchCreate({
    batchId: `bat:grading:${planDigest.slice(0, 40)}`,
    name: "Keep grading consistent",
    mode: "stage_writes",
    concurrency: 1,
    operationFamily: "grading_consistency",
    courseSet: {
      source: "explicit",
      courseIds: [courseId],
      complete: true,
      paginationComplete: true,
      snapshotDigest: sha256Json({ courseId, kind: input.kind, planDigest }),
    },
    profileDigest: sha256Json({ profile: runtime.gateway.config.profile, catalog: runtime.gateway.catalog.digest }),
    planDigest,
    requestEstimate: operations.length,
    operations,
  });
  return {
    schema: "morrow.grading-plan.v1",
    kind: input.kind,
    sentence,
    changes,
    batch: isJsonObject(created.batch) ? created.batch : {},
    manifest: isJsonObject(created.manifest) ? created.manifest : {},
    ...(typeof created.note === "string" ? { note: created.note } : {}),
  };
}

export function registerGradingTools(server: McpServer, runtime: GradingPlannerRuntime): void {
  server.registerTool("morrow_plan_grading_change", {
    title: "Prepare a consistent Canvas grading change",
    description: "Plan one reviewed grading change for a Canvas assignment or rubric. A rubric used for grading needs a points grading type and the rubric's total, so Morrow plans every field that must agree before the write. A display rubric leaves the assignment alone. An assignment that becomes pass/fail or not graded turns off its grading rubric in the same change. No Canvas write occurs while planning.",
    inputSchema: gradingChangeInputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, async (value, context) => {
    try {
      const plan = await planGradingChange(runtime, gradingChangeInputSchema.parse(value), { signal: context.mcpReq.signal });
      return {
        content: [{ type: "text", text: `${plan.sentence} No change has been sent. ${plan.note ?? "One review covers this exact batch."}` }],
        structuredContent: plan as unknown as JsonObject,
      } as CallToolResult;
    } catch (error) {
      return {
        isError: true,
        content: [{ type: "text", text: `No change was planned. ${error instanceof GradingPlanError ? error.message : "Morrow could not finish the grading check. Check the Canvas connection and try again."}` }],
        structuredContent: { schema: "morrow.problem.v1", code: "grading_change_not_planned" },
      };
    }
  });
}

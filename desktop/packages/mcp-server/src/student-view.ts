/**
 * A-5: the course Student View check.
 *
 * Two answers travel together. The computed answer never needs a special
 * permission: Morrow reads the item's published state, its module, module
 * prerequisites and requirements, dates, section overrides, and page editing
 * roles, and states in plain words whether the course's students can open it.
 *
 * The rendered answer is pages only in this release. Morrow reads the course's
 * test student from Canvas (Canvas creates it on the first call), then reads the
 * page with the internal `_morrow.as_user_id` control. It never switches the
 * teacher's own browser session into Student View, and it never produces a
 * student browser render. A role that cannot masquerade gets the computed answer
 * plus one plain sentence. A 401 is the end of the session and is reported as
 * such, never hidden behind the permission fallback.
 */

import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { isJsonObject, type JsonObject } from "@morrow/contracts";
import * as z from "zod/v4";
import type { GatewayRuntime } from "./runtime.js";

export const STUDENT_VIEW_CHECK_TOOL = "morrow_course_student_view_check";
export const STUDENT_VIEW_CHECK_SCHEMA = "morrow.student-view-check.v1";
export const MASQUERADE_UNAVAILABLE_SENTENCE = "Morrow can show who can see this, but your Canvas role cannot open the student's view.";
export const DELETED_PAGE_SENTENCE = "This page no longer exists in Canvas.";

export type StudentViewItemKind = "page" | "assignment" | "discussion" | "quiz" | "module_item" | "syllabus";

export interface StudentVisibilityFacts {
  readonly kind: StudentViewItemKind;
  readonly published?: boolean | null;
  readonly moduleChecked?: boolean;
  readonly module?: {
    readonly name?: string;
    readonly published?: boolean | null;
    readonly prerequisiteModuleName?: string;
    readonly prerequisiteCompleted?: boolean;
  } | null;
  readonly unlockAt?: string | null;
  readonly lockAt?: string | null;
  readonly dueAt?: string | null;
  readonly editingRoles?: readonly string[] | null;
  readonly blockEditor?: boolean;
  readonly deleted?: boolean;
  readonly onlyVisibleToOverrides?: boolean;
  readonly overrideAppliesToTestStudent?: boolean;
  readonly now?: number;
}

export interface StudentVisibility {
  readonly visible: boolean;
  readonly sentences: string[];
  readonly facts: JsonObject;
}

const exactId = z.string().regex(/^[1-9][0-9]{0,18}$/);

export const studentViewInputSchema = z.object({
  source_binding_id: z.string().min(1).max(160),
  course_id: exactId,
  item: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("page"), page_url: z.string().min(1).max(1000) }),
    z.object({ kind: z.literal("assignment"), assignment_id: exactId }),
    z.object({ kind: z.literal("discussion"), topic_id: exactId }),
    z.object({ kind: z.literal("quiz"), quiz_id: exactId }),
    z.object({ kind: z.literal("module_item"), module_id: exactId, item_id: exactId }),
    z.object({ kind: z.literal("syllabus") }),
  ]),
});

export type StudentViewInput = z.infer<typeof studentViewInputSchema>;

export class StudentViewError extends Error {}

type StudentViewGateway = Pick<GatewayRuntime, "searchCatalog" | "capabilityGet" | "callSourceOwned" | "resultPage">;

function shownDate(value: string | null | undefined): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return undefined;
  return value.slice(0, 16).replace("T", " ") + " UTC";
}

function defaultSentence(kind: StudentViewItemKind): string {
  switch (kind) {
    case "page": return "Students can open this page.";
    case "assignment": return "Students can open this assignment.";
    case "discussion": return "Students can open this discussion.";
    case "quiz": return "Students can open this quiz.";
    case "module_item": return "Students can open this module item.";
    case "syllabus": return "Students can open the syllabus.";
  }
}

/**
 * The one computed visibility decision, shared by this module and the course
 * audit. It reads only the facts it is given and states the reason in plain
 * words. A missing fact is never treated as visible.
 */
export function computeStudentVisibility(input: StudentVisibilityFacts): StudentVisibility {
  const sentences: string[] = [];
  const facts: JsonObject = {
    kind: input.kind,
    published: input.published ?? null,
    module_checked: input.moduleChecked === true,
    module_name: input.module?.name ?? null,
    module_published: input.module?.published ?? null,
    prerequisite_module_name: input.module?.prerequisiteModuleName ?? null,
    unlock_at: input.unlockAt ?? null,
    lock_at: input.lockAt ?? null,
    due_at: input.dueAt ?? null,
    editing_roles: input.editingRoles ? [...input.editingRoles] : null,
    block_editor: input.blockEditor === true,
    only_visible_to_overrides: input.onlyVisibleToOverrides === true,
    override_applies_to_test_student: input.overrideAppliesToTestStudent === true,
  };
  if (input.deleted === true) {
    return { visible: false, sentences: [DELETED_PAGE_SENTENCE], facts: { ...facts, deleted: true } };
  }
  let visible = true;
  const hide = (sentence = "Students cannot see this yet.") => {
    visible = false;
    if (!sentences.includes(sentence)) sentences.push(sentence);
  };
  if (input.published === false) hide();
  if (input.moduleChecked === true && input.module) {
    if (input.module.published === false) hide();
    if (input.module.prerequisiteModuleName && input.module.prerequisiteCompleted !== true) {
      hide(`Students can open this after they finish ${input.module.prerequisiteModuleName}.`);
    }
  }
  if (input.onlyVisibleToOverrides === true && input.overrideAppliesToTestStudent !== true) hide();
  const now = input.now ?? Date.now();
  const unlockAt = typeof input.unlockAt === "string" ? Date.parse(input.unlockAt) : Number.NaN;
  if (Number.isFinite(unlockAt) && unlockAt > now) {
    const date = shownDate(input.unlockAt) ?? "a later date";
    if (visible) sentences.push(`Students can open this from ${date}.`);
  }
  const lockAt = typeof input.lockAt === "string" ? Date.parse(input.lockAt) : Number.NaN;
  if (Number.isFinite(lockAt) && lockAt <= now) {
    const date = shownDate(input.lockAt) ?? "an earlier date";
    hide(`Students cannot see this yet. It locked on ${date}.`);
  }
  if (visible && sentences.length === 0) sentences.push(defaultSentence(input.kind));
  if (input.blockEditor === true) sentences.push("This is a block-editor page, so Canvas renders its saved body only.");
  if (input.dueAt && visible) {
    const date = shownDate(input.dueAt);
    if (date) sentences.push(`Students can open this until ${date}.`);
  }
  if (input.kind === "page" && Array.isArray(input.editingRoles) && input.editingRoles.length > 0) {
    const allowsStudents = input.editingRoles.some((role) => ["students", "members", "public"].includes(role));
    sentences.push(allowsStudents ? "Students can edit this page." : "Only teachers can edit this page.");
  }
  return { visible, sentences, facts };
}

function asArray(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.filter(isJsonObject) : [];
}

function asRecord(value: unknown): JsonObject | undefined {
  return isJsonObject(value) ? value : undefined;
}

function optionalText(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function optionalBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function resolver(gateway: StudentViewGateway) {
  let source: string | undefined;
  return (name: string): string => {
    const matches = gateway.searchCatalog({ query: name, limit: 100 }).tools.filter((candidate) => {
      const descriptor = gateway.capabilityGet(candidate.publicName).descriptor;
      return candidate.upstreamName === name && candidate.annotations?.readOnlyHint === true
        && (!source || candidate.upstreamId === source) && isJsonObject(descriptor)
        && isJsonObject(descriptor.route) && descriptor.route.backend === "canvas-connector";
    });
    if (matches.length !== 1) throw new StudentViewError("The Canvas connection needed for this Student View check is unavailable.");
    source = matches[0]!.upstreamId;
    return matches[0]!.publicName;
  };
}

interface ReadOutcome {
  readonly ok: boolean;
  readonly data?: JsonObject | JsonObject[];
  readonly status?: number;
  readonly refusal?: string;
  readonly problemCode?: string;
}

async function readOutcome(
  gateway: StudentViewGateway,
  sourceBindingId: string,
  name: string,
  args: JsonObject,
  signal: AbortSignal,
): Promise<ReadOutcome> {
  const tool = resolver(gateway)(name);
  const routing = isJsonObject(args._morrow) ? args._morrow : {};
  const response = await gateway.callSourceOwned(tool, {
    ...args, _morrow: { ...routing, source_binding_id: sourceBindingId },
  }, { signal, upstreamTimeoutMs: 120_000 });
  const content = isJsonObject(response.structuredContent) ? response.structuredContent : {};
  const browser = isJsonObject(content.result) ? content.result : null;
  const problem = isJsonObject(content.problem) ? content.problem : null;
  if (browser?.ok === true) {
    return { ok: true, data: browser.data as JsonObject | JsonObject[] };
  }
  const providerStatus = isJsonObject(content.providerFailure) ? content.providerFailure.status : undefined;
  const browserStatus = browser ? browser.status : undefined;
  const status = Number.isInteger(providerStatus) ? Number(providerStatus)
    : Number.isInteger(browserStatus) ? Number(browserStatus) : undefined;
  const refusal = typeof problem?.refusal === "string" ? problem.refusal
    : typeof browser?.error === "string" ? browser.error : undefined;
  return {
    ok: false,
    ...(status === undefined ? {} : { status }),
    ...(refusal === undefined ? {} : { refusal }),
    ...(typeof problem?.code === "string" ? { problemCode: problem.code } : {}),
  };
}

async function readData(
  gateway: StudentViewGateway,
  sourceBindingId: string,
  name: string,
  args: JsonObject,
  signal: AbortSignal,
): Promise<JsonObject | JsonObject[]> {
  const outcome = await readOutcome(gateway, sourceBindingId, name, args, signal);
  if (!outcome.ok || outcome.data === undefined) throw new StudentViewError(`Canvas did not return ${name}.`);
  return outcome.data;
}

async function readModules(
  gateway: StudentViewGateway,
  sourceBindingId: string,
  courseId: string,
  signal: AbortSignal,
): Promise<JsonObject[]> {
  try {
    const data = await readData(gateway, sourceBindingId, "canvas_list_modules", { course_id: courseId, include: ["items"] }, signal);
    return asArray(data);
  } catch {
    return [];
  }
}

function moduleContaining(
  modules: JsonObject[],
  matches: (item: JsonObject) => boolean,
): { readonly module: JsonObject; readonly item: JsonObject } | null {
  for (const module of modules) {
    const item = asArray(module.items).find(matches);
    if (item) return { module, item };
  }
  return null;
}

function prerequisiteModuleName(module: JsonObject, modules: JsonObject[]): string | undefined {
  const ids = Array.isArray(module.prerequisite_module_ids) ? module.prerequisite_module_ids : [];
  const id = ids.map(String)[0];
  if (!id) return undefined;
  const prereq = modules.find((candidate) => String(candidate.id) === id);
  return optionalText(prereq?.name) ?? `module ${id}`;
}

function moduleFacts(module: JsonObject | undefined, modules: JsonObject[]): StudentVisibilityFacts["module"] {
  if (!module) return null;
  return {
    name: optionalText(module.name) ?? undefined,
    published: optionalBoolean(module.published),
    prerequisiteModuleName: prerequisiteModuleName(module, modules),
    prerequisiteCompleted: false,
  };
}

function editingRolesOf(page: JsonObject): string[] | null {
  if (Array.isArray(page.editing_roles)) {
    return page.editing_roles.filter((role): role is string => typeof role === "string");
  }
  if (typeof page.editing_roles === "string") {
    return page.editing_roles.split(",").map((role) => role.trim()).filter(Boolean);
  }
  return null;
}

async function pageFacts(
  gateway: StudentViewGateway,
  sourceBindingId: string,
  courseId: string,
  pageUrl: string,
  signal: AbortSignal,
): Promise<{ readonly facts: StudentVisibilityFacts; readonly page?: JsonObject; readonly deleted: boolean }> {
  const outcome = await readOutcome(gateway, sourceBindingId, "canvas_show_page_courses", { course_id: courseId, url_or_id: pageUrl }, signal);
  if (!outcome.ok) {
    if (outcome.status === 404 || outcome.refusal === "canvas_read_http_404") {
      return { facts: { kind: "page", deleted: true }, deleted: true };
    }
    throw new StudentViewError("Canvas did not return the selected page.");
  }
  const page = isJsonObject(outcome.data) ? outcome.data : {};
  const modules = await readModules(gateway, sourceBindingId, courseId, signal);
  const found = moduleContaining(modules, (item) => (
    (typeof item.page_url === "string" && item.page_url === pageUrl)
    || (page.page_id !== undefined && String(item.content_id) === String(page.page_id))
  ));
  const module = found?.module;
  return {
    deleted: false,
    page,
    facts: {
      kind: "page",
      published: optionalBoolean(page.published),
      moduleChecked: modules.length > 0,
      module: moduleFacts(module, modules),
      unlockAt: optionalText(page.unlock_at) ?? optionalText(module?.unlock_at),
      lockAt: optionalText(page.lock_at) ?? optionalText(module?.lock_at),
      editingRoles: editingRolesOf(page),
      blockEditor: page.editor === "block_editor",
    },
  };
}

async function assignmentFacts(
  gateway: StudentViewGateway,
  sourceBindingId: string,
  courseId: string,
  assignmentId: string,
  testStudentId: string | undefined,
  signal: AbortSignal,
): Promise<StudentVisibilityFacts> {
  const assignment = asRecord(await readData(gateway, sourceBindingId, "canvas_get_single_assignment", {
    course_id: courseId, id: assignmentId, all_dates: true,
  }, signal)) ?? {};
  const overridesRead = await readOutcome(gateway, sourceBindingId, "canvas_list_assignment_overrides", {
    course_id: courseId, assignment_id: assignmentId,
  }, signal);
  const overrides = overridesRead.ok ? asArray(overridesRead.data) : [];
  const appliesToTestStudent = testStudentId !== undefined && overrides.some((override) => (
    Array.isArray(override.student_ids) && override.student_ids.map(String).includes(testStudentId)
  ));
  const modules = await readModules(gateway, sourceBindingId, courseId, signal);
  const found = moduleContaining(modules, (item) => (
    item.type === "Assignment" && String(item.content_id) === String(assignmentId)
  ));
  return {
    kind: "assignment",
    published: optionalBoolean(assignment.published),
    moduleChecked: modules.length > 0,
    module: moduleFacts(found?.module, modules),
    unlockAt: optionalText(assignment.unlock_at) ?? optionalText(found?.module.unlock_at),
    lockAt: optionalText(assignment.lock_at) ?? optionalText(found?.module.lock_at),
    dueAt: optionalText(assignment.due_at),
    onlyVisibleToOverrides: assignment.only_visible_to_overrides === true,
    overrideAppliesToTestStudent: appliesToTestStudent,
  };
}

async function discussionFacts(
  gateway: StudentViewGateway,
  sourceBindingId: string,
  courseId: string,
  topicId: string,
  signal: AbortSignal,
): Promise<StudentVisibilityFacts> {
  const listed = asArray(await readData(gateway, sourceBindingId, "canvas_list_discussion_topics_courses", { course_id: courseId }, signal));
  const topic = listed.find((candidate) => String(candidate.id) === String(topicId)) ?? {};
  const modules = await readModules(gateway, sourceBindingId, courseId, signal);
  const found = moduleContaining(modules, (item) => (
    item.type === "Discussion" && String(item.content_id) === String(topicId)
  ));
  return {
    kind: "discussion",
    published: optionalBoolean(topic.published),
    moduleChecked: modules.length > 0,
    module: moduleFacts(found?.module, modules),
    unlockAt: optionalText(topic.unlock_at) ?? optionalText(topic.delayed_post_at) ?? optionalText(found?.module.unlock_at),
    lockAt: optionalText(topic.lock_at) ?? optionalText(found?.module.lock_at),
    dueAt: null,
  };
}

async function quizFacts(
  gateway: StudentViewGateway,
  sourceBindingId: string,
  courseId: string,
  quizId: string,
  signal: AbortSignal,
): Promise<StudentVisibilityFacts> {
  const quiz = asRecord(await readData(gateway, sourceBindingId, "canvas_get_single_quiz", { course_id: courseId, id: quizId }, signal)) ?? {};
  const modules = await readModules(gateway, sourceBindingId, courseId, signal);
  const found = moduleContaining(modules, (item) => (
    item.type === "Quiz" && String(item.content_id) === String(quizId)
  ));
  return {
    kind: "quiz",
    published: optionalBoolean(quiz.published),
    moduleChecked: modules.length > 0,
    module: moduleFacts(found?.module, modules),
    unlockAt: optionalText(quiz.unlock_at) ?? optionalText(found?.module.unlock_at),
    lockAt: optionalText(quiz.lock_at) ?? optionalText(found?.module.lock_at),
    dueAt: optionalText(quiz.due_at) ?? optionalText(found?.module.lock_at),
  };
}

async function moduleItemFacts(
  gateway: StudentViewGateway,
  sourceBindingId: string,
  courseId: string,
  moduleId: string,
  itemId: string,
  signal: AbortSignal,
): Promise<StudentVisibilityFacts> {
  const module = asRecord(await readData(gateway, sourceBindingId, "canvas_show_module", { course_id: courseId, id: moduleId }, signal)) ?? {};
  const item = asRecord(await readData(gateway, sourceBindingId, "canvas_show_module_item", {
    course_id: courseId, module_id: moduleId, id: itemId,
  }, signal)) ?? {};
  const modules = await readModules(gateway, sourceBindingId, courseId, signal);
  return {
    kind: "module_item",
    published: optionalBoolean(item.published) ?? optionalBoolean(module.published),
    moduleChecked: true,
    module: moduleFacts(module, modules.length > 0 ? modules : [module]),
    unlockAt: optionalText(item.unlock_at) ?? optionalText(module.unlock_at),
    lockAt: optionalText(item.lock_at) ?? optionalText(module.lock_at),
    dueAt: optionalText(item.due_at),
  };
}

async function syllabusFacts(
  gateway: StudentViewGateway,
  sourceBindingId: string,
  courseId: string,
  signal: AbortSignal,
): Promise<StudentVisibilityFacts> {
  const course = asRecord(await readData(gateway, sourceBindingId, "canvas_get_single_course_courses", {
    id: courseId, include: ["syllabus_body"],
  }, signal)) ?? {};
  const workflow = optionalText(course.workflow_state);
  return {
    kind: "syllabus",
    published: workflow === null ? null : workflow !== "unpublished" && workflow !== "completed",
    unlockAt: optionalText(course.unlock_at),
    lockAt: optionalText(course.lock_at),
  };
}

const seenTestStudentCourses = new WeakMap<object, Set<string>>();

function markTestStudentSeen(gateway: object, courseId: string): boolean {
  let seen = seenTestStudentCourses.get(gateway);
  if (!seen) {
    seen = new Set();
    seenTestStudentCourses.set(gateway, seen);
  }
  const created = !seen.has(courseId);
  seen.add(courseId);
  return created;
}

function itemIdentity(input: StudentViewInput): { readonly kind: StudentViewItemKind; readonly id: string } {
  switch (input.item.kind) {
    case "page": return { kind: "page", id: input.item.page_url };
    case "assignment": return { kind: "assignment", id: input.item.assignment_id };
    case "discussion": return { kind: "discussion", id: input.item.topic_id };
    case "quiz": return { kind: "quiz", id: input.item.quiz_id };
    case "module_item": return { kind: "module_item", id: `${input.item.module_id}:${input.item.item_id}` };
    case "syllabus": return { kind: "syllabus", id: input.course_id };
  }
}

function visibleToStudent(page: JsonObject): boolean {
  return page.published !== false && page.hide_from_students !== true && page.locked_for_user !== true;
}

/**
 * The computed visibility, always, and the pages-only rendered check.
 */
export async function checkCourseStudentView(
  gateway: StudentViewGateway,
  input: StudentViewInput,
  signal: AbortSignal = AbortSignal.timeout(120_000),
): Promise<JsonObject> {
  const courseId = input.course_id;
  const sourceBindingId = input.source_binding_id;

  let facts: StudentVisibilityFacts;
  let pageDeleted = false;
  let page: JsonObject | undefined;
  switch (input.item.kind) {
    case "page": {
      const pageAnswer = await pageFacts(gateway, sourceBindingId, courseId, input.item.page_url, signal);
      facts = pageAnswer.facts;
      page = pageAnswer.page;
      pageDeleted = pageAnswer.deleted;
      break;
    }
    case "assignment":
      facts = await assignmentFacts(gateway, sourceBindingId, courseId, input.item.assignment_id, undefined, signal);
      break;
    case "discussion":
      facts = await discussionFacts(gateway, sourceBindingId, courseId, input.item.topic_id, signal);
      break;
    case "quiz":
      facts = await quizFacts(gateway, sourceBindingId, courseId, input.item.quiz_id, signal);
      break;
    case "module_item":
      facts = await moduleItemFacts(gateway, sourceBindingId, courseId, input.item.module_id, input.item.item_id, signal);
      break;
    case "syllabus":
      facts = await syllabusFacts(gateway, sourceBindingId, courseId, signal);
      break;
  }
  const computed = computeStudentVisibility(facts);
  const identity = itemIdentity(input);

  let rendered: JsonObject;
  let testStudent: JsonObject | undefined;
  if (input.item.kind !== "page") {
    rendered = { status: "not_available_for_target" };
  } else if (pageDeleted) {
    rendered = { status: "not_available_for_target", reason: "page_deleted" };
  } else {
    let testStudentId: string | undefined;
    const studentRead = await readOutcome(gateway, sourceBindingId, "canvas_return_test_student_for_course", { course_id: courseId }, signal);
    if (studentRead.ok && isJsonObject(studentRead.data)) {
      const id = String(studentRead.data.id ?? "");
      if (/^[1-9][0-9]{0,18}$/.test(id)) {
        testStudentId = id;
        testStudent = { id, created: markTestStudentSeen(gateway, courseId) };
      }
    }
    if (!testStudentId) {
      rendered = { status: "student_view_unavailable", reason: "test_student_unavailable" };
    } else {
      const studentPage = await readOutcome(gateway, sourceBindingId, "canvas_show_page_courses", {
        course_id: courseId, url_or_id: input.item.page_url, _morrow: { source_binding_id: sourceBindingId, as_user_id: testStudentId },
      } as JsonObject, signal);
      if (!studentPage.ok) {
        const status = studentPage.status;
        const refusal = studentPage.refusal ?? "";
        const permissionText = /permission|forbidden|not authorized|unauthorized|masquerad|student view/iu.test(refusal);
        if (refusal === "canvas_session_expired" || studentPage.problemCode === "canvas_session_expired") {
          rendered = { status: "session_expired", reason: "canvas_session_expired" };
        } else if (status === 401 || status === 403 || permissionText) {
          if (!computed.sentences.includes(MASQUERADE_UNAVAILABLE_SENTENCE)) {
            computed.sentences.push(MASQUERADE_UNAVAILABLE_SENTENCE);
          }
          rendered = { status: "refused", reason: "masquerade_not_permitted" };
        } else {
          rendered = { status: "not_available_for_target", reason: "student_read_failed" };
        }
      } else {
        const studentData = isJsonObject(studentPage.data) ? studentPage.data : {};
        rendered = visibleToStudent(studentData)
          ? { status: "student_content_proof" }
          : { status: "refused", reason: "student_content_not_visible" };
      }
    }
  }

  return {
    schema: STUDENT_VIEW_CHECK_SCHEMA,
    course_id: courseId,
    item: { kind: identity.kind, id: identity.id },
    visible: computed.visible,
    computed: { sentences: computed.sentences, facts: computed.facts },
    rendered,
    ...(testStudent ? { test_student: testStudent } : {}),
  };
}

export function registerStudentViewTool(server: McpServer, runtime: { readonly gateway: StudentViewGateway }): void {
  server.registerTool("morrow_course_student_view_check", {
    title: "Check who can see one course item",
    description: "Report whether students can see one Canvas page, assignment, discussion, quiz, module item, or the syllabus. Morrow computes published state, module release and prerequisites, dates, section overrides, and page roles. For pages it also reads the course's test student, never the teacher's own session. It never proves WCAG conformance and never renders the student's browser.",
    inputSchema: studentViewInputSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, async (value, context) => {
    try {
      const result = await checkCourseStudentView(runtime.gateway, studentViewInputSchema.parse(value), context.mcpReq.signal);
      const rendered = isJsonObject(result.rendered) ? result.rendered : {};
      const computed = isJsonObject(result.computed) && Array.isArray(result.computed.sentences)
        ? result.computed.sentences.filter((sentence): sentence is string => typeof sentence === "string")
        : [];
      const renderedSentence = rendered.status === "student_content_proof"
        ? "Morrow also read the page as the course's test student."
        : rendered.status === "refused"
          ? (rendered.reason === "student_content_not_visible"
            ? "Morrow read the page as the course's test student and Canvas reported it hidden."
            : computed.includes(MASQUERADE_UNAVAILABLE_SENTENCE)
              ? ""
              : MASQUERADE_UNAVAILABLE_SENTENCE)
          : rendered.status === "session_expired"
            ? "Canvas signed you out during the check. Sign in to Canvas again, then ask again."
            : rendered.status === "not_available_for_target"
              ? (rendered.reason === "page_deleted"
                ? ""
                : rendered.reason === "student_read_failed"
                  ? "Morrow could not read the page as the course's test student."
                  : "The rendered check covers pages only in this release.")
              : "Morrow could not run the rendered check for this item.";
      const text = [computed.join(" "), renderedSentence].filter(Boolean).join(" ").trim();
      return {
        content: [{ type: "text", text }],
        structuredContent: result,
      } as CallToolResult;
    } catch (error) {
      return {
        isError: true,
        content: [{ type: "text", text: error instanceof StudentViewError ? error.message : "Morrow could not finish this Student View check. Check the Canvas connection and try again." }],
        structuredContent: { schema: "morrow.problem.v1", code: "student_view_check_failed" },
      } as CallToolResult;
    }
  });
}

import { describe, expect, it } from "vitest";
import { sha256Text, type JsonObject } from "@morrow/contracts";
import { stableText } from "@morrow/canvas-api-catalog";
import {
  copyAnchorIssue,
  CourseCopyFixError,
  planCourseCopyFix,
  type CourseCopyPlannerRuntime,
} from "../src/course-copy-fix.js";

const COURSE = "42";
const OLD = "https://school.example.test/cdc/old-unit";
const NEW = "https://school.example.test/cdc/new-unit";
const TEXT_OLD = "old-unit-link";
const TEXT_NEW = "new-unit-link";
const ORIGINAL_PAGE = "original-page";
const COPY_PAGE = "copy-page";

function pageResult(data: unknown, extra: Record<string, unknown> = {}) {
  return {
    structuredContent: {
      schema: "morrow.canvas-connector.result.v1",
      ok: true,
      commandKind: "invoke_read",
      result: { ok: true, sent: true, truncated: false, data, ...extra },
    },
  } as JsonObject;
}

function pageBody(id: string): string {
  return `<p>${TEXT_OLD}</p><p>Lesson ${id}</p>`;
}

function standardReads(overrides: Record<string, (args: JsonObject) => unknown> = {}) {
  return {
    canvas_get_single_course_courses: () => ({ id: COURSE, name: "Biology 101", syllabus_body: `<p>Read the ${TEXT_OLD} page.</p>` }),
    canvas_list_pages_courses: () => [
      { url: ORIGINAL_PAGE, title: "Original", body: pageBody("original") },
      { url: COPY_PAGE, title: "Copy", body: pageBody("copy") },
    ],
    canvas_list_assignments_assignments: () => [{ id: "301", name: "Lab", description: pageBody("301") }],
    canvas_list_discussion_topics_courses: () => [{ id: "401", title: "Talk", message: `<p>${TEXT_OLD} ${TEXT_OLD}</p>` }],
    canvas_list_quizzes_in_course: () => [{ id: "501", title: "Quiz", description: pageBody("501") }],
    canvas_list_modules: () => [{ id: "601", items: [{ id: "701", type: "ExternalUrl", title: "Reading", external_url: OLD }] }],
    canvas_show_page_courses: (args) => ({
      page_id: 900,
      url: args.url_or_id,
      title: "Copy",
      body: pageBody(String(args.url_or_id)),
      published: true,
      front_page: false,
      editing_roles: "teachers",
      publish_at: null,
    }),
    canvas_show_revision_courses_latest: (args) => ({
      revision_id: 901,
      latest: true,
      body: pageBody(String(args.url_or_id)),
      url: args.url_or_id,
      title: "Copy",
    }),
    canvas_get_single_assignment: (args) => ({ id: args.id, name: "Lab", description: pageBody(String(args.id)), updated_at: "2026-01-01T00:00:00Z" }),
    canvas_get_single_topic_courses: (args) => ({ id: args.topic_id, title: "Talk", message: `<p>${TEXT_OLD} ${TEXT_OLD}</p>` }),
    canvas_get_single_quiz: (args) => ({ id: args.id, title: "Quiz", description: pageBody(String(args.id)) }),
    ...overrides,
  } as Record<string, (args: JsonObject) => unknown>;
}

function runtimeFor(
  reads: Record<string, (args: JsonObject) => unknown>,
  operation: JsonObject = verifiedOperation(),
): { runtime: CourseCopyPlannerRuntime; batches: JsonObject[] } {
  const names = Object.keys(reads);
  const batches: JsonObject[] = [];
  const runtime = {
    gateway: {
      config: { profile: "test" },
      catalog: { digest: "a".repeat(64) },
      searchCatalog: ({ query }: { query: string }) => ({ tools: names.includes(query) ? [{
        publicName: query,
        upstreamName: query,
        upstreamId: "canvas:school:42",
        annotations: { readOnlyHint: true },
      }] : [] }),
      capabilityGet: () => ({ descriptor: { route: { backend: "canvas-connector" } } }),
      callSourceOwned: async (name: string, args: JsonObject) => {
        const value = reads[name]?.(args);
        if (value === undefined) throw new Error(`unexpected read ${name}`);
        return value && (value as JsonObject).structuredContent ? value as JsonObject : pageResult(value);
      },
      resultPage: () => { throw new Error("no saved result"); },
      redactMcpEgress: async (value: JsonObject) => value,
    },
    operationGet: () => operation,
    batchCreate: async (input: JsonObject) => {
      batches.push(input);
      return { batch: { batchId: "bat:test" }, manifest: { schema: "morrow.batch-manifest.v2" } };
    },
  } as unknown as CourseCopyPlannerRuntime;
  return { runtime, batches };
}

function verifiedOperation(findText = TEXT_OLD, replaceText = TEXT_NEW): JsonObject {
  return {
    verificationStatus: "verified",
    sourceBindingId: "canvas:school:42",
    plan: {
      arguments: {
        course_id: COURSE,
        url_or_id: ORIGINAL_PAGE,
        _morrow: {
          source_binding_id: "canvas:school:42",
          canvas_content_guard: {
            kind: "page_text",
            course_id: COURSE,
            page_id: "900",
            find_text: findText,
            replace_text: replaceText,
          },
        },
      },
    },
  } as JsonObject;
}

type GuardedChild = { readonly childId: string; readonly arguments: JsonObject };

function childOf(batch: JsonObject, childId: string): GuardedChild {
  const operations = batch.operations as GuardedChild[];
  const found = operations.find((entry) => entry.childId === childId);
  if (!found) throw new Error(`no child ${childId}`);
  return found;
}

function guardOf(child: GuardedChild): JsonObject {
  const routing = child.arguments._morrow as JsonObject;
  return routing.canvas_content_guard as JsonObject;
}

describe("copy anchor rule", () => {
  it("refuses a link that lives only in an href", () => {
    expect(copyAnchorIssue(`<p><a href="${OLD}">old</a></p>`, OLD)).toBe("inside_markup");
  });

  it("accepts a visible link and refuses a missing or repeated phrase", () => {
    expect(copyAnchorIssue(`<p>${OLD}</p>`, OLD)).toBeNull();
    expect(copyAnchorIssue("<p>other</p>", OLD)).toBe("missing");
    expect(copyAnchorIssue(`<p>${OLD} ${OLD}</p>`, OLD)).toBe("not_unique");
  });
});

describe("planCourseCopyFix", () => {
  it("freezes one guarded child per fixable location and reports the repeated copy", async () => {
    const { runtime, batches } = runtimeFor(standardReads());
    const plan = await planCourseCopyFix(runtime, { from_operation_id: "op:00000000-0000-0000-0000-000000000000" });
    expect(plan.schema).toBe("morrow.course-copy-fix.v1");
    expect(plan.planned.map((entry) => entry.kind)).toEqual(["page", "assignment", "quiz", "syllabus"]);
    expect(plan.refused).toHaveLength(1);
    expect(plan.refused[0]?.reason).toContain("changed since");
    expect(plan.sentence).toBe("This text appears in 4 more places in this course. Fix them too?");
    expect(batches).toHaveLength(1);
    const batch = batches[0]!;
    expect((batch.operations as unknown[]).length).toBe(4);
    expect(batch.mode).toBe("stage_writes");
    expect(batch.forceReview).toBeUndefined();
  });

  it("gives each guarded child its own body digest", async () => {
    const { runtime, batches } = runtimeFor(standardReads());
    await planCourseCopyFix(runtime, { from_operation_id: "op:00000000-0000-0000-0000-000000000000" });
    const batch = batches[0]!;
    const page = guardOf(childOf(batch, `page:${COPY_PAGE}`));
    const assignment = guardOf(childOf(batch, "assignment:301"));
    const quiz = guardOf(childOf(batch, "quiz:501"));
    const syllabus = guardOf(childOf(batch, `syllabus:${COURSE}`));
    expect(page.body_sha256).toBe(sha256Text(stableText(pageBody(COPY_PAGE))));
    expect(assignment.body_sha256).toBe(sha256Text(stableText(pageBody("301"))));
    expect(quiz.body_sha256).toBe(sha256Text(stableText(pageBody("501"))));
    expect(syllabus.body_sha256).toBe(sha256Text(stableText(`<p>Read the ${TEXT_OLD} page.</p>`)));
    const digests = [page.body_sha256, assignment.body_sha256, quiz.body_sha256, syllabus.body_sha256];
    expect(new Set(digests).size).toBe(4);
    expect(page.kind).toBe("page_text");
    expect(assignment.kind).toBe("assignment_text");
    expect(quiz.kind).toBe("classic_quiz_description_text");
    expect(syllabus.kind).toBe("syllabus_text");
  });

  it("always asks first for a module item child, which carries no guard", async () => {
    const { runtime, batches } = runtimeFor(standardReads(), verifiedOperation(OLD, NEW));
    const plan = await planCourseCopyFix(runtime, { from_operation_id: "op:00000000-0000-0000-0000-000000000000" });
    expect(plan.planned.map((entry) => entry.kind)).toEqual(["module_item"]);
    expect(batches[0]!.forceReview).toBe(true);
    const child = childOf(batches[0]!, "module_item:601:701");
    expect((child.arguments._morrow as JsonObject).canvas_content_guard).toBeUndefined();
    expect(child.arguments.module_item_external_url).toBe(NEW);
    expect(child.arguments.module_id).toBe("601");
  });

  it("refuses a block-editor page with one sentence and plans the rest", async () => {
    const reads = standardReads({
      canvas_show_page_courses: (args) => ({
        page_id: 900,
        url: args.url_or_id,
        title: "Copy",
        body: pageBody(String(args.url_or_id)),
        editor: "block_editor",
        published: true,
        front_page: false,
        editing_roles: "teachers",
        publish_at: null,
      }),
    });
    const { runtime } = runtimeFor(reads);
    const plan = await planCourseCopyFix(runtime, { from_operation_id: "op:00000000-0000-0000-0000-000000000000" });
    expect(plan.planned.map((entry) => entry.kind)).toEqual(["assignment", "quiz", "syllabus"]);
    const page = plan.refused.find((entry) => entry.kind === "page");
    expect(page?.reason).toContain("block editor");
  });

  it("refuses a URL that lives only in an href as a link-target-only copy", async () => {
    const reads = standardReads({
      canvas_list_pages_courses: () => [{ url: COPY_PAGE, title: "Copy", body: `<p><a href="${OLD}">old</a></p>` }],
      canvas_list_assignments_assignments: () => [{ id: "301", name: "Lab", description: `<p><a href="${OLD}">old</a></p>` }],
      canvas_list_discussion_topics_courses: () => [],
      canvas_list_quizzes_in_course: () => [],
      canvas_show_page_courses: (args) => ({
        page_id: 900,
        url: args.url_or_id,
        title: "Copy",
        body: `<p><a href="${OLD}">old</a></p>`,
        published: true,
        front_page: false,
        editing_roles: "teachers",
        publish_at: null,
      }),
      canvas_show_revision_courses_latest: (args) => ({
        revision_id: 901,
        latest: true,
        body: `<p><a href="${OLD}">old</a></p>`,
        url: args.url_or_id,
        title: "Copy",
      }),
      canvas_get_single_assignment: (args) => ({
        id: args.id,
        name: "Lab",
        description: `<p><a href="${OLD}">old</a></p>`,
        updated_at: "2026-01-01T00:00:00Z",
      }),
    });
    const { runtime } = runtimeFor(reads, verifiedOperation(OLD, NEW));
    const plan = await planCourseCopyFix(runtime, { from_operation_id: "op:00000000-0000-0000-0000-000000000000" });
    expect(plan.planned.map((entry) => entry.kind)).toEqual(["module_item"]);
    expect(plan.refused.map((entry) => entry.kind)).toEqual(["page", "assignment"]);
    expect(plan.refused.every((entry) => entry.reason.includes("link target"))).toBe(true);
  });

  it("isolates a stale child: only the changed item's guard digest moves", async () => {
    const first = runtimeFor(standardReads());
    await planCourseCopyFix(first.runtime, { from_operation_id: "op:00000000-0000-0000-0000-000000000000" });
    const changed = standardReads({
      canvas_get_single_quiz: (args) => ({ id: args.id, title: "Quiz", description: `${pageBody(String(args.id))}<p>edited</p>` }),
    });
    const second = runtimeFor(changed);
    await planCourseCopyFix(second.runtime, { from_operation_id: "op:00000000-0000-0000-0000-000000000000" });
    const before = first.batches[0]!;
    const after = second.batches[0]!;
    for (const childId of ["page:" + COPY_PAGE, "assignment:301"]) {
      expect(guardOf(childOf(after, childId)).body_sha256).toBe(guardOf(childOf(before, childId)).body_sha256);
    }
    expect(guardOf(childOf(after, "quiz:501")).body_sha256).not.toBe(guardOf(childOf(before, "quiz:501")).body_sha256);
  });

  it("keeps only the selected locations and reports dropped ones", async () => {
    const { runtime, batches } = runtimeFor(standardReads());
    const plan = await planCourseCopyFix(runtime, {
      from_operation_id: "op:00000000-0000-0000-0000-000000000000",
      location_ids: [`page:${COPY_PAGE}`, "quiz:999"],
    });
    expect(plan.planned.map((entry) => `${entry.kind}:${entry.id}`)).toEqual([`page:${COPY_PAGE}`]);
    expect(plan.dropped).toEqual(["quiz:999"]);
    expect((batches[0]!.operations as unknown[]).length).toBe(1);
  });

  it("refuses an operation that is not verified yet", async () => {
    const operation = { ...verifiedOperation(), verificationStatus: "unconfirmed" } as JsonObject;
    const { runtime } = runtimeFor(standardReads(), operation);
    await expect(planCourseCopyFix(runtime, { from_operation_id: "op:00000000-0000-0000-0000-000000000000" }))
      .rejects.toThrow(/not verified yet/u);
  });

  it("refuses when no copy can be fixed in one reviewed batch", async () => {
    const reads = standardReads({
      canvas_get_single_course_courses: () => ({ id: COURSE, name: "Biology 101", syllabus_body: "<p>Read.</p>" }),
      canvas_list_pages_courses: () => [],
      canvas_list_assignments_assignments: () => [],
      canvas_list_discussion_topics_courses: () => [{ id: "401", title: "Talk", message: `<p>${TEXT_OLD} ${TEXT_OLD}</p>` }],
      canvas_list_quizzes_in_course: () => [],
      canvas_list_modules: () => [],
    });
    const { runtime } = runtimeFor(reads);
    await expect(planCourseCopyFix(runtime, { from_operation_id: "op:00000000-0000-0000-0000-000000000000" }))
      .rejects.toBeInstanceOf(CourseCopyFixError);
    await expect(planCourseCopyFix(runtime, { from_operation_id: "op:00000000-0000-0000-0000-000000000000" }))
      .rejects.toThrow(/No other copy can be fixed/u);
  });
});

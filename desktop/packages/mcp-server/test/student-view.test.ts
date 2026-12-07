import { AsyncLocalStorage } from "node:async_hooks";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { describe, expect, it } from "vitest";
import type { JsonObject } from "@morrow/contracts";
import { GatewayRuntime } from "../src/runtime.js";
import {
  MASQUERADE_UNAVAILABLE_SENTENCE,
  STUDENT_VIEW_CHECK_SCHEMA,
  checkCourseStudentView,
  registerStudentViewTool,
  type StudentViewInput,
} from "../src/student-view.js";

type FixtureOptions = {
  readonly snapshots?: Record<string, JsonObject | JsonObject[]>;
  readonly failures?: Record<string, { readonly status?: number; readonly refusal?: string; readonly code?: string }>;
};

function fixture(options: FixtureOptions = {}) {
  const calls: { name: string; arguments: JsonObject }[] = [];
  const snapshots = options.snapshots ?? {};
  const failures = options.failures ?? {};
  const gateway = {
    catalog: { tools: [] },
    config: { upstreams: [{ id: "canvas", outputPrivacy: {}, outputPrivacyDefault: { fieldPolicy: "scrub-sensitive", freeText: "allow", aiClientAdmission: "allow" } }] },
    searchCatalog: ({ query }: { query: string }) => ({
      tools: [{ publicName: query, upstreamName: query, upstreamId: "canvas", annotations: { readOnlyHint: true } }],
    }),
    capabilityGet: (name: string) => ({
      descriptor: {
        provider: "canvas",
        route: { backend: "canvas-connector" },
        sourceImplementations: [{ system: "morrow-fixture", toolName: name, sourceExport: `operation:${name}`, sourcePath: "fixtures/student-view.json", sourceDigest: "a".repeat(64) }],
      },
    }),
    callSourceOwned: async (name: string, arguments_: JsonObject) => {
      calls.push({ name, arguments: arguments_ });
      const key = name === "canvas_show_page_courses" && arguments_._morrow?.as_user_id !== undefined ? `${name}:as_user` : name;
      const failure = failures[key] ?? failures[name];
      if (failure) {
        return {
          structuredContent: {
            schema: "morrow.canvas-connector.result.v1", ok: false, provider: "canvas",
            providerFailure: { schema: "morrow.canvas-browser-failure.v1", provider: "canvas", sent: true, ...(failure.status ? { status: failure.status } : {}) },
            problem: {
              schema: "morrow.bridge.problem.v1", code: failure.code ?? "canvas_request_failed", message: "Canvas refused the read.", recoverable: false,
              ...(failure.refusal ? { refusal: failure.refusal } : {}),
            },
          },
        };
      }
      const data = snapshots[key] ?? snapshots[name];
      if (data === undefined) throw new Error(`missing snapshot for ${key}`);
      return {
        structuredContent: {
          schema: "morrow.canvas-connector.result.v1", ok: true, commandKind: "invoke_read",
          result: { ok: true, sent: true, truncated: false, data },
        },
      };
    },
  };
  return { gateway: gateway as unknown as Parameters<typeof checkCourseStudentView>[0], calls };
}

const pageInput = (pageUrl = "welcome"): StudentViewInput => ({ source_binding_id: "selected-source", course_id: "42", item: { kind: "page", page_url: pageUrl } });
const visiblePage = { page_id: "11", url: "welcome", published: true, editing_roles: "teachers,students", editor: "block_editor" };
const publishedModules: JsonObject[] = [{ id: "5", name: "Week 1", published: true, items: [{ type: "Page", page_url: "welcome", content_id: "11" }] }];

describe("student view check", () => {
  it("reports an unpublished module item as not visible", async () => {
    const { gateway } = fixture({ snapshots: {
      canvas_show_module: { id: "5", name: "Week 1", published: false },
      canvas_show_module_item: { id: "9", published: true, type: "Page" },
      canvas_list_modules: [{ id: "5", name: "Week 1", published: false, items: [] }],
    } });
    const result = await checkCourseStudentView(gateway, { source_binding_id: "selected-source", course_id: "42", item: { kind: "module_item", module_id: "5", item_id: "9" } });
    expect(result).toMatchObject({ schema: STUDENT_VIEW_CHECK_SCHEMA, visible: false });
    expect((result.computed as JsonObject).sentences).toContain("Students cannot see this yet.");
    expect(result.rendered).toMatchObject({ status: "not_available_for_target" });
  });

  it("hides a published page that sits in an unpublished module", async () => {
    const { gateway } = fixture({ snapshots: {
      canvas_show_page_courses: visiblePage,
      canvas_list_modules: [{ id: "5", name: "Week 1", published: false, items: [{ type: "Page", page_url: "welcome", content_id: "11" }] }],
      canvas_return_test_student_for_course: { id: "6001" },
      "canvas_show_page_courses:as_user": visiblePage,
    } });
    const result = await checkCourseStudentView(gateway, pageInput());
    expect(result.visible).toBe(false);
    expect((result.computed as JsonObject).sentences).toContain("Students cannot see this yet.");
  });

  it("names the module a prerequisite lock waits on", async () => {
    const { gateway } = fixture({ snapshots: {
      canvas_show_page_courses: visiblePage,
      canvas_list_modules: [
        { id: "5", name: "Week 1", published: true, prerequisite_module_ids: [4], items: [{ type: "Page", page_url: "welcome", content_id: "11" }] },
        { id: "4", name: "Orientation", published: true, items: [] },
      ],
      canvas_return_test_student_for_course: { id: "6001" },
      "canvas_show_page_courses:as_user": visiblePage,
    } });
    const result = await checkCourseStudentView(gateway, pageInput());
    expect(result.visible).toBe(false);
    expect((result.computed as JsonObject).sentences).toContain("Students can open this after they finish Orientation.");
  });

  it("does not grant visibility from an override for another section", async () => {
    const { gateway } = fixture({ snapshots: {
      canvas_get_single_assignment: { id: "77", published: true, only_visible_to_overrides: true, unlock_at: null, lock_at: null },
      canvas_list_assignment_overrides: [{ id: "1", course_section_id: "9" }],
      canvas_list_modules: [],
    } });
    const result = await checkCourseStudentView(gateway, { source_binding_id: "selected-source", course_id: "42", item: { kind: "assignment", assignment_id: "77" } });
    expect(result.visible).toBe(false);
    expect((result.computed as JsonObject).sentences).toContain("Students cannot see this yet.");
    expect(result.rendered).toMatchObject({ status: "not_available_for_target" });
  });

  it("reports a page deleted since the audit", async () => {
    const { gateway } = fixture({ failures: { canvas_show_page_courses: { status: 404, refusal: "canvas_read_http_404" } } });
    const result = await checkCourseStudentView(gateway, pageInput("gone"));
    expect(result.visible).toBe(false);
    expect((result.computed as JsonObject).sentences).toEqual(["This page no longer exists in Canvas."]);
    expect(result.rendered).toMatchObject({ status: "not_available_for_target", reason: "page_deleted" });
  });

  it("falls back from a 403 masquerade refusal with the computed answer, never an error", async () => {
    const { gateway } = fixture({
      snapshots: {
        canvas_show_page_courses: visiblePage,
        canvas_list_modules: publishedModules,
        canvas_return_test_student_for_course: { id: "6001" },
      },
      failures: { "canvas_show_page_courses:as_user": { status: 403, refusal: "canvas_course_http_403" } },
    });
    const result = await checkCourseStudentView(gateway, pageInput());
    expect(result.visible).toBe(true);
    expect(result.rendered).toMatchObject({ status: "refused", reason: "masquerade_not_permitted" });
    expect((result.computed as JsonObject).sentences).toContain(MASQUERADE_UNAVAILABLE_SENTENCE);
    expect(result.test_student).toMatchObject({ id: "6001", created: true });
  });

  it("reports a 401 as a session end, never as a permission fallback", async () => {
    const { gateway } = fixture({
      snapshots: {
        canvas_show_page_courses: visiblePage,
        canvas_list_modules: publishedModules,
        canvas_return_test_student_for_course: { id: "6001" },
      },
      failures: { "canvas_show_page_courses:as_user": { status: 401, refusal: "canvas_session_expired" } },
    });
    const result = await checkCourseStudentView(gateway, pageInput());
    expect(result.rendered).toMatchObject({ status: "session_expired", reason: "canvas_session_expired" });
    expect((result.computed as JsonObject).sentences).not.toContain(MASQUERADE_UNAVAILABLE_SENTENCE);
  });

  it("reports a proven student content read for a visible page", async () => {
    const { gateway } = fixture({ snapshots: {
      canvas_show_page_courses: visiblePage,
      canvas_list_modules: publishedModules,
      canvas_return_test_student_for_course: { id: "6001" },
      "canvas_show_page_courses:as_user": { ...visiblePage, published: true, hide_from_students: false, locked_for_user: false },
    } });
    const result = await checkCourseStudentView(gateway, pageInput());
    expect(result.visible).toBe(true);
    expect(result.rendered).toMatchObject({ status: "student_content_proof" });
  });

  it("refuses caller supplied internal read controls on the public runtime call", async () => {
    const fake = {
      responseLearnerContexts: new AsyncLocalStorage<Map<string, unknown>>(),
      callWithLearnerContext: (GatewayRuntime.prototype as unknown as { callWithLearnerContext: unknown }).callWithLearnerContext,
      toolByPublicName: new Map(),
    } as unknown as GatewayRuntime;
    for (const control of [{ as_user_id: "7" }, { live_axe: true }]) {
      const result = await (GatewayRuntime.prototype.call as unknown as (
        this: GatewayRuntime, name: string, args: Record<string, unknown>,
      ) => Promise<JsonObject>).call(fake, "canvas_show_page_courses", { course_id: "42", url_or_id: "welcome", _morrow: control });
      expect(result).toMatchObject({ isError: true, structuredContent: { data: { code: "internal_read_control_refused" } } });
    }
  });

  it("keeps a published page with editing_roles teachers visible and states who can edit it", async () => {
    const teacherEditablePage = { page_id: "11", url: "welcome", published: true, editing_roles: "teachers" };
    const { gateway } = fixture({
      snapshots: {
        canvas_show_page_courses: teacherEditablePage,
        canvas_list_modules: publishedModules,
        canvas_return_test_student_for_course: { id: "6001" },
        "canvas_show_page_courses:as_user": { ...teacherEditablePage, hide_from_students: false, locked_for_user: false },
      },
    });
    const result = await checkCourseStudentView(gateway, pageInput());
    expect(result.visible).toBe(true);
    expect((result.computed as JsonObject).sentences).toEqual([
      "Students can open this page.",
      "Only teachers can edit this page.",
    ]);
  });

  it("treats a live-session 401 on test-student masquerade as masquerade refusal rather than session expiry", async () => {
    const { gateway } = fixture({
      snapshots: {
        canvas_show_page_courses: visiblePage,
        canvas_list_modules: publishedModules,
        canvas_return_test_student_for_course: { id: "6001" },
      },
      failures: { "canvas_show_page_courses:as_user": { status: 401, refusal: "canvas_read_http_401" } },
    });
    const result = await checkCourseStudentView(gateway, pageInput());
    expect(result.visible).toBe(true);
    expect(result.rendered).toMatchObject({ status: "refused", reason: "masquerade_not_permitted" });
    expect((result.computed as JsonObject).sentences).toContain(MASQUERADE_UNAVAILABLE_SENTENCE);
  });

  it("maps discussion delayed_post_at to unlock_at rather than due_at", async () => {
    const delayedAt = "2099-02-01T12:00:00Z";
    const { gateway } = fixture({
      snapshots: {
        canvas_list_discussion_topics_courses: [{ id: "88", published: true, delayed_post_at: delayedAt, lock_at: null }],
        canvas_list_modules: [],
      },
    });
    const result = await checkCourseStudentView(gateway, {
      source_binding_id: "selected-source",
      course_id: "42",
      item: { kind: "discussion", topic_id: "88" },
    });
    expect((result.computed as JsonObject).facts).toMatchObject({ unlock_at: delayedAt, due_at: null });
    expect((result.computed as JsonObject).sentences).toEqual(["Students can open this from 2099-02-01 12:00 UTC."]);
  });

  it("formats distinct tool text for student_content_not_visible and does not duplicate masquerade refusal", async () => {
    async function callRegistered(options: FixtureOptions) {
      const { gateway } = fixture(options);
      const client = new Client({ name: "student-view-test", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
      const [a, b] = InMemoryTransport.createLinkedPair();
      const server = serveStdio(() => {
        const mcp = new McpServer({ name: "student-view-test", version: "1" });
        registerStudentViewTool(mcp, { gateway });
        return mcp;
      }, { transport: b });
      await client.connect(a);
      try {
        return await client.callTool({ name: "morrow_course_student_view_check", arguments: pageInput() });
      } finally {
        await client.close();
        await server.close();
      }
    }

    const hidden = await callRegistered({
      snapshots: {
        canvas_show_page_courses: { page_id: "11", url: "welcome", published: true, editing_roles: "teachers" },
        canvas_list_modules: publishedModules,
        canvas_return_test_student_for_course: { id: "6001" },
        "canvas_show_page_courses:as_user": { page_id: "11", url: "welcome", published: false },
      },
    });
    const hiddenText = (hidden.content[0] as { text: string }).text;
    expect(hiddenText).toContain("Morrow read the page as the course's test student and Canvas reported it hidden.");
    expect(hiddenText).not.toContain(MASQUERADE_UNAVAILABLE_SENTENCE);

    const refused = await callRegistered({
      snapshots: {
        canvas_show_page_courses: { page_id: "11", url: "welcome", published: true, editing_roles: "teachers" },
        canvas_list_modules: publishedModules,
        canvas_return_test_student_for_course: { id: "6001" },
      },
      failures: { "canvas_show_page_courses:as_user": { status: 403, refusal: "canvas_course_http_403" } },
    });
    const refusedText = (refused.content[0] as { text: string }).text;
    expect(refusedText.split(MASQUERADE_UNAVAILABLE_SENTENCE)).toHaveLength(2);
  });
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import type { BridgeCommand } from "@morrow/bridge-protocol";
import { stableText } from "@morrow/canvas-api-catalog";
import { isJsonObject, sha256Json, sha256Text, type JsonObject } from "@morrow/contracts";
import { parseGatewayConfig } from "../src/config.js";
import { MorrowRuntime } from "../src/morrow-runtime.js";
import { EditCategoryUnavailableError, GatewayRuntime } from "../src/runtime.js";
import { createFullMorrowServer } from "../src/full-server.js";
import { checkNewQuiz } from "../src/quiz-check.js";
import { planAssignmentImageAltRepair, planDiscussionImageAltRepair, planPageCorrection, planPageImageAltRepair } from "../src/page-correction.js";
import { bridgeCatalogDigestForTests } from "./fixtures/bridge-catalog-digest.js";
import { connectBridgeTestClient, type BridgeTestClient } from "./fixtures/bridge-client.js";
import { assertPortListening, reserveLoopbackPort } from "./fixtures/loopback-port.js";
import type { LoopbackApprovalServer } from "../src/approval-server.js";
import { bridgeSignedPresence, reviewDocumentHeaders } from "./fixtures/review-approval.js";

/**
 * The deadline for one case, and for the fixture a group of cases shares. Every
 * case here drives a real connector process over a real loopback bridge; the
 * slowest one measured under a second of work on this machine, and the fixture
 * that starts the connector measured about four. Change the deadline here, not
 * per case.
 */
const CASE_TIMEOUT_MS = 30_000;

function operationId(result: JsonObject): string {
  const value = isJsonObject(result.structuredContent) ? result.structuredContent.operationId : undefined;
  if (typeof value !== "string") throw new Error("operation id missing");
  return value;
}

function connectorConfig(directory: string, port: number) {
  const root = resolve("../..");
  const catalogPath = resolve(root, "artifacts/canvas-api/canvas-api-catalog.json");
  return parseGatewayConfig({
    schema: "morrow.upstreams.v1",
    profile: "private-full",
    upstreams: [{
      id: "canvas-session",
      label: "Morrow Canvas Connector",
      kind: "mcp-stdio",
      command: process.execPath,
      args: [resolve(root, "packages/canvas-connector-mcp/dist/index.js")],
      cwd: root,
      env: {
        MORROW_CANVAS_CATALOG_PATH: catalogPath,
        MORROW_CANVAS_CONNECTOR_STATE: join(directory, "connector.json"),
        MORROW_CANVAS_CONNECTOR_PORT: String(port),
        MORROW_CANVAS_CONNECTOR_TOKEN: "gateway-connector-secret-".repeat(3),
        MORROW_CANVAS_CONNECTOR_EXTENSION_IDS: "a".repeat(32),
      },
      sourceDisposition: "adapted_owned",
      outputPrivacy: {},
      outputPrivacyDefault: {
        allowedFields: [],
        fieldPolicy: "scrub-sensitive",
        dataClass: "course",
        maxRecords: 10_000,
        maxBytes: 2_000_000,
        freeText: "allow",
        learnerTokens: true,
        artifactInspection: "deny",
        aiClientAdmission: "allow",
      },
    }],
    filters: { excludePrefixes: [], excludeNames: [] },
    operationJournal: { path: join(directory, "gateway.sqlite3") },
    privacy: { canvasOrigin: "browser-session", account: "local", principal: "local", learnerVaultPath: join(directory, "vault.json") },
    maxCatalogTools: 2_000,
  });
}

async function approveBatch(server: LoopbackApprovalServer, url: string): Promise<void> {
  const page = await fetch(url, { headers: reviewDocumentHeaders(server, url) });
  const body = await page.text();
  const nonce = /name="nonce" value="([^"]+)"/.exec(body)?.[1];
  const cookie = page.headers.get("set-cookie")?.split(";", 1)[0];
  expect(nonce).toBeTruthy();
  expect(cookie).toBeTruthy();
  const response = await fetch(`${url}/approve`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie: cookie!,
      origin: new URL(url).origin,
      referer: url,
    },
    body: new URLSearchParams({ nonce: nonce!, presence: bridgeSignedPresence(server, `${url}/approve`, nonce!) }),
  });
  expect(response.status).toBe(303);
}

/** Calls morrow_operation_wait the way an assistant does, through the full MCP server. */
async function waitThroughServer(runtime: MorrowRuntime, args: JsonObject): Promise<JsonObject> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = serveStdio(() => createFullMorrowServer(runtime), { transport: serverTransport });
  const client = new Client({ name: "morrow-wait", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  try {
    await client.connect(clientTransport);
    const result = await client.callTool({ name: "morrow_operation_wait", arguments: args });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return result.structuredContent as JsonObject;
  } finally {
    await client.close();
    await server.close();
  }
}

describe("Canvas connector gateway path", () => {
  /**
   * One connector process, one bridge connection and one course connection
   * serve every case below, the way one signed-in browser session serves one
   * teacher. The cases run in file order and share that session, so each one
   * inherits the running write count: writeCommands is how many writes the
   * Bridge has been asked to make since the session opened, and a case that
   * must not write asserts the count it inherited.
   */
  describe("one signed-in Canvas session", () => {
    const root = resolve("../..");
    const extensionId = "a".repeat(32);
    const sourceBindingId = "canvas:test-account";
    const exactConversationBody = "\n  Jane Doe private body marker must not leave the Canvas Inbox review.  \n";
    const browserCatalogDigest = bridgeCatalogDigestForTests(root);
    const detailedEditPermission = (
      editPolicy: "canvas_page_content" | "canvas_assignment_due_date" | "canvas_new_quiz_nested_image_alt" | "canvas_inbox_messages" | false,
      expiresAt?: number,
    ) => editPolicy ? {
      schema: "morrow.bridge.edit-permission.v1" as const,
      revision: 1,
      scopeDigest: "d".repeat(64),
      catalogDigest: browserCatalogDigest,
      sourceBindingId,
      ...(expiresAt === undefined ? {} : { expiresAt }),
      enabledCategories: [editPolicy],
      rules: editPolicy === "canvas_new_quiz_nested_image_alt" ? ["new_quiz_choice_image_alt", "new_quiz_answer_feedback_image_alt", "new_quiz_feedback_image_alt"].map((kind) => ({
        operationKey: "PATCH /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items/{item_id}#update_quiz_item",
        toolName: "canvas_update_quiz_item",
        allowedChangedFields: [],
        requiresCanvasContentGuard: true,
        canvasContentGuardKind: kind,
      })) : editPolicy === "canvas_inbox_messages" ? [{
        operationKey: "canvas.private.conversation.send.v1",
        toolName: "canvas_send_private_conversation",
        allowedChangedFields: [],
      }] : editPolicy === "canvas_assignment_due_date" ? [{
        operationKey: "PUT /v1/courses/{course_id}/assignments/{id}#edit_assignment",
        toolName: "canvas_edit_assignment",
        allowedChangedFields: ["assignment_due_at"],
      }] : [{
        operationKey: "PUT /v1/courses/{course_id}/pages/{url_or_id}#update_create_page_courses",
        toolName: "canvas_update_create_page_courses",
        allowedChangedFields: [],
        requiresCanvasContentGuard: true,
        canvasContentGuardKind: "page_text",
      }],
    } : undefined;
    const binding = (
      editPolicy: "canvas_page_content" | "canvas_assignment_due_date" | "canvas_new_quiz_nested_image_alt" | "canvas_inbox_messages" | false = "canvas_page_content",
      expiresAt?: number,
    ) => {
      const permission = detailedEditPermission(editPolicy, expiresAt);
      return {
      sourceBindingId,
      provider: "canvas" as const,
      origin: "https://school.instructure.com",
      courseId: "42",
      principalFingerprint: "c".repeat(64),
      sessionGeneration: 1,
      catalogDigest: browserCatalogDigest,
      runtimeVerified: true,
      editPolicyRevision: permission?.revision ?? 0,
      editOptionsAvailable: true,
      ...(permission ? {
        editPermission: {
          schema: permission.schema,
          revision: permission.revision,
          scopeDigest: permission.scopeDigest,
          catalogDigest: permission.catalogDigest,
          sourceBindingId: permission.sourceBindingId,
          ...(permission.expiresAt === undefined ? {} : { expiresAt: permission.expiresAt }),
        },
      } : {}),
    };
    };
    const lesson = { page_id: "91", url: "lesson", title: "Cell structure", body: '<h2>Cell structure</h2><p>Cells have membranes.</p><img src="/courses/42/files/9?value=a>b&part=opaque">', published: true, front_page: false, editing_roles: "teachers", publish_at: null };
    const assignment = { id: "88", course_id: "42", name: "Cell transport reflection", description: '<p>Explain active transport.</p><img src="/courses/42/files/10">', due_at: "2026-09-08T17:00:00Z" };
    const discussion = { id: "89", course_id: "42", title: "Cell transport discussion", message: '<p>Discuss one transport process.</p><img src="/courses/42/files/11">', discussion_type: "threaded", published: true };
    const classicQuiz = { id: "77", course_id: "42", title: "Cell Structure Check", description: '<p>Review the diagram.</p><img src="/courses/42/files/16">', quiz_type: "assignment", points_possible: 25, published: true, show_correct_answers: true };
    /**
     * One long question body. The check hashes a body to compare it across
     * quizzes and never copies it into a report, and the assertion below is
     * what proves it, so this only has to be longer than the longest text the
     * report itself writes: a 300-character name (src/quiz-check.ts). It was
     * 84,007 characters, which proved nothing more and carried 84 KB through
     * every read, hash and bridge frame in this file.
     */
    const repeatedBody = `<p>${"Explain the process. ".repeat(100)}</p>`;
    const choiceA = "11111111-1111-4111-8111-111111111111";
    const choiceB = "22222222-2222-4222-8222-222222222222";
    const missingChoice = "33333333-3333-4333-8333-333333333333";
    const quizItems = [
      { id: "1", position: 1, points_possible: 5, entry_type: "Item", entry: {
        title: "Cell structure", item_body: "Which structure contains DNA?", interaction_type_slug: "choice",
        interaction_data: { choices: [{ id: choiceA, position: 1, item_body: "Nucleus" }, { id: choiceB, position: 2, itemBody: "Membrane" }] },
        scoring_data: { value: missingChoice }, scoring_algorithm: "Equivalence",
      } },
      { id: "2", position: 2, points_possible: 5, entry_type: "Item", entry: {
        title: "Cell statement", item_body: "Cells have membranes.", interaction_type_slug: "true-false",
        interaction_data: { true_choice: "True", false_choice: "False" }, scoring_data: { value: false }, scoring_algorithm: "Equivalence",
      } },
      { id: "3", position: 3, points_possible: 5, entry_type: "Item", entry: {
        title: "Cell parts", item_body: "Choose two cell parts.", interaction_type_slug: "multi-answer",
        interaction_data: { choices: [{ id: choiceA, position: 1, item_body: "Nucleus" }, { id: choiceB, position: 2, item_body: "Membrane" }] },
        scoring_data: { value: [choiceA, choiceB] }, scoring_algorithm: "AllOrNothing",
      } },
      { id: "4", position: 4, points_possible: 5, entry_type: "Item", entry: {
        title: "Written explanation", item_body: repeatedBody, interaction_type_slug: "essay",
        interaction_data: { rce: true, essay: null, word_count: true, file_upload: false, spell_check: true, word_limit_enabled: false }, scoring_data: { value: "" }, scoring_algorithm: "None",
      } },
    ];
    const pageInput = { source_binding_id: sourceBindingId, course_id: "42", page_url: "lesson", find_text: "Cells have membranes.", replace_text: "Cells have protective membranes." };

    let directory = "";
    let config: ReturnType<typeof connectorConfig>;
    let morrow: MorrowRuntime;
    let runtime: GatewayRuntime;
    let bridge: BridgeTestClient | undefined;
    let activeEditPermission = detailedEditPermission("canvas_page_content");
    let activeEditOptions: JsonObject[] = [];
    let writeCommands = 0;
    let submissionReviewDelayMs = 0;
    let pendingSubmissionReviewResponse: Promise<void> | null = null;
    let submissionReviewResponseError: unknown = null;
    let partialQuiz = false;
    let partialRoster = false;
    const rosterRequests: JsonObject[] = [];
    let filteredPage = false;
    let pagePlanOperationId = "";
    let pageContentGuard: JsonObject;
    let conversationId = "";
    let learnerLeftCourse = false;
    let twoLearners = false;
    let lastSubmissionComment: JsonObject | undefined;
    let lastAssignmentWrite: JsonObject | undefined;
    let lastPrivateConversation: JsonObject | undefined;

    /** Waits for the connector to take up the course connections just sent. */
    const bindingsApplied = () => new Promise((resolveDelay) => setTimeout(resolveDelay, 20));

    beforeAll(async () => {
      directory = mkdtempSync(join(tmpdir(), "morrow-canvas-connector-gateway-"));
      const port = await reserveLoopbackPort();
      config = connectorConfig(directory, port);
      morrow = await MorrowRuntime.connect(config, { statePath: join(directory, "gateway.sqlite3") });
      runtime = morrow.gateway;
      await assertPortListening(port);
      bridge = await connectBridgeTestClient({
        port,
        token: "gateway-connector-secret-".repeat(3),
        extensionId,
        catalogDigest: browserCatalogDigest,
        bindings: [binding()],
      });
      bridge.onCommand((command) => {
        if (command.kind === "ui_state") {
          bridge?.respond(command, {});
          return;
        }
        if (command.kind === "edit_policy_options_get") {
          bridge?.respond(command, {
            schema: "morrow.bridge.edit-options.v1",
            sourceBindingId,
            provider: "canvas",
            catalogDigest: browserCatalogDigest,
            policyRevision: activeEditPermission?.revision ?? 0,
            runtimeVerified: true,
            options: activeEditOptions,
            ...(activeEditPermission ? { editPermission: activeEditPermission } : {}),
          });
          return;
        }
        if (command.kind === "invoke_write") {
          writeCommands += 1;
          expect(command.outerGrant).toMatchObject({ dispatchAttempt: 1 });
          if (command.toolName === "canvas_update_create_page_courses") {
            expect(command.outerGrant?.authorization).toEqual({ kind: "edit_scope", policyDigest: "d".repeat(64), policyRevision: 1 });
          }
          if (command.toolName === "canvas_edit_assignment") {
            lastAssignmentWrite = command.arguments;
            // A whole-body description rewrite is never an Edit change: it is sent only after review.
            if (command.arguments.assignment_description === undefined) {
              expect(command.outerGrant?.authorization).toEqual({ kind: "edit_scope", policyDigest: "d".repeat(64), policyRevision: 1 });
            } else {
              expect(command.outerGrant?.authorization).toEqual({ kind: "review" });
            }
          }
          if (command.toolName.startsWith("canvas_grade_or_comment_on_submission")) lastSubmissionComment = command.arguments;
          if (command.privateConversation) lastPrivateConversation = command.privateConversation as JsonObject;
          if (command.toolName === "canvas_send_private_conversation"
            && isJsonObject(command.privateConversation) && command.privateConversation.subject === "Jane Doe private subject marker") {
            expect(command.outerGrant?.authorization).toEqual({ kind: "edit_scope", policyDigest: "d".repeat(64), policyRevision: 1 });
            expect(command.arguments).toEqual({});
            expect(command.privateConversation).toEqual({
              schema: "morrow.canvas-conversation.private.v1",
              action: "create",
              courseId: "42",
              recipients: ["9001", "group_12_students"],
              subject: "Jane Doe private subject marker",
              body: exactConversationBody,
              groupConversation: true,
            });
          }
        }
        if (partialRoster && command.toolName === "canvas_list_users_in_course_users") rosterRequests.push(command.arguments);
        const rosterContinued = isJsonObject(command.arguments.morrow_list_resume) && command.arguments.morrow_list_resume.next_page === "current-roster-page-token";
        const browserResult = {
          schema: "morrow.canvas-browser-result.v1",
          ok: true,
          sent: true,
          status: 200,
          truncated: (partialQuiz && command.toolName === "canvas_list_quiz_items") || (partialRoster && command.toolName === "canvas_list_users_in_course_users" && !rosterContinued),
          ...(partialRoster && command.toolName === "canvas_list_users_in_course_users" ? { morrow_pages_read: rosterContinued ? 51 : 50, ...(!rosterContinued ? { morrow_next_page: "current-roster-page-token" } : {}) } : {}),
          ...(command.toolName === "canvas_show_page_courses" ? { pageBodySha256: sha256Text(lesson.body) } : {}),
          data: command.toolName === "canvas_show_page_courses" ? { ...lesson, body: filteredPage ? "[filtered]" : lesson.body }
            : command.toolName === "canvas_show_revision_courses_latest" ? { revision_id: "1", latest: true, url: lesson.url, title: lesson.title, body: lesson.body }
            : command.toolName === "canvas_get_course_settings" ? { image: "https://school.instructure.com/course-image?token=private", allow_student_discussion_topics: true }
            : command.toolName === "canvas_get_new_quiz"
            ? { id: command.arguments.assignment_id, course_id: "42", title: command.arguments.assignment_id === "77" ? "Cell Structure Check" : "Practice quiz" }
              : command.toolName === "canvas_list_quiz_items"
                ? command.arguments.assignment_id === "77" ? quizItems : [{ ...quizItems[3], id: "8" }]
              : command.toolName === "canvas_list_users_in_course_users"
                ? learnerLeftCourse || (partialRoster && !rosterContinued) ? []
                  : twoLearners
                    ? [{ id: "9001", name: "Jane Doe", email: "jane.doe@example.edu", login_id: "jdoe" }, { id: "9002", name: "Alex Smith", email: "alex.smith@example.edu", login_id: "asmith" }]
                    : [{ id: "9001", name: "Jane Doe", email: "jane.doe@example.edu", login_id: "jdoe" }]
              : command.toolName === "canvas_list_enrollments_courses" ? []
              : command.toolName === "canvas_get_single_submission_courses"
                ? { user_id: "9001", assignment_id: "88", workflow_state: "unsubmitted" }
              : command.toolName === "canvas_get_single_user"
                ? { id: command.arguments.id, name: "Jane Doe", email: "jane.doe@example.edu", login_id: "jdoe" }
              : command.toolName === "canvas_update_course_settings"
                ? {
                  id: "42",
                  message: "Student Jane Doe added this course to favorites.",
                  last_edited_by: { id: "8000", name: "Course Teacher", email: "teacher@example.edu" },
                }
              : ["canvas_get_single_assignment", "canvas_edit_assignment"].includes(command.toolName)
                ? assignment
              : ["canvas_get_single_topic_courses", "canvas_update_topic_courses"].includes(command.toolName)
                ? discussion
                : command.toolName === "canvas_get_single_quiz"
                  ? classicQuiz
                : command.toolName === "canvas_get_single_course_courses"
                  ? {
                      id: "42",
                      name: "Biology",
                      course_code: "BIOL 101",
                      workflow_state: "available",
                      enrollments: [{ type: "teacher", role: "TeacherEnrollment", user_id: "8000", enrollment_state: "active" }],
                      teachers: [{ id: "8000", display_name: "Course Teacher", avatar_image_url: "https://school.instructure.com/avatar/8000" }],
                    }
                  : { id: "42", name: "Biology" },
          ...(command.kind === "invoke_write" && command.toolName === "canvas_mark_all_as_read" ? {
            verification: { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "no_safe_readback_route" },
          } : command.kind === "invoke_write" ? {
            verification: {
              schema: "morrow.browser-verification.v1",
              status: "verified",
              strategy: "collection-contains-target",
              readTool: command.toolName === "canvas_update_course_settings" ? "canvas_get_course_settings" : "canvas_list_favorite_courses",
              evidence: "fresh_readback_matches_requested_postcondition",
            },
          } : {}),
        };
        if (command.kind === "invoke_read" && command.toolName === "canvas_get_single_submission_courses" && submissionReviewDelayMs > 0) {
          pendingSubmissionReviewResponse = new Promise<void>((resolveDelay) => {
            setTimeout(() => {
              try { bridge?.respond(command, browserResult); }
              catch (error) { submissionReviewResponseError = error; }
              resolveDelay();
            }, submissionReviewDelayMs);
          });
        } else {
          bridge?.respond(command, browserResult);
        }
      });
    }, CASE_TIMEOUT_MS);

    afterAll(async () => {
      await bridge?.close();
      await morrow?.close();
      if (directory) rmSync(directory, { recursive: true, force: true });
    });

    it("publishes the Canvas-only and cross-provider binding capabilities through the compact boundary", async () => {
      await bindingsApplied();
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const server = serveStdio(() => createFullMorrowServer(morrow), { transport: serverTransport });
      const client = new Client(
        { name: "morrow-canvas-binding-read", version: "1" },
        { versionNegotiation: { mode: { pin: "2026-07-28" } } },
      );
      try {
        await client.connect(clientTransport);
        for (const [name, schema] of [
          ["morrow_canvas_bindings", "morrow.canvas-bindings.v1"],
          ["morrow_browser_bindings", "morrow.browser-bindings.v1"],
        ] as const) {
          const result = await client.callTool({
            name: "morrow_capability_read",
            arguments: { name, arguments: {} },
          });
          expect(result.isError, JSON.stringify(result)).not.toBe(true);
          expect(result.structuredContent).toMatchObject({
            schema: "morrow.result.v1",
            data: {
              schema,
              ok: true,
              count: 1,
              bindings: [{ sourceBindingId, provider: "canvas", courseId: "42", runtimeVerified: true }],
            },
          });
        }
        const health = await client.callTool({
          name: "morrow_capability_read",
          arguments: { name: "morrow_canvas_connector_health", arguments: {} },
        });
        expect(health.isError, JSON.stringify(health)).not.toBe(true);
        expect(health.structuredContent).toMatchObject({
          schema: "morrow.result.v1",
          status: "succeeded",
          data: {
            schema: "morrow.canvas-connector.health.v1",
            ready: true,
            catalogDigest: browserCatalogDigest,
            bridge: {
              schema: "morrow.bridge.health.v1",
              listening: true,
              connected: true,
              extensionId,
              bindingCount: 1,
            },
          },
        });
        const editOptions = await client.callTool({
          name: "morrow_capability_read",
          arguments: { name: "morrow_browser_edit_options", arguments: { source_binding_id: sourceBindingId } },
        });
        expect(editOptions.isError, JSON.stringify(editOptions)).not.toBe(true);
        expect(editOptions.structuredContent).toMatchObject({
          schema: "morrow.result.v1",
          status: "succeeded",
          data: {
            schema: "morrow.bridge.edit-options.v1",
            sourceBindingId,
            provider: "canvas",
            catalogDigest: browserCatalogDigest,
            policyRevision: 1,
            runtimeVerified: true,
          },
        });
      } finally {
        await client.close();
        await server.close();
      }
      expect(writeCommands).toBe(0);
    }, CASE_TIMEOUT_MS);

    it("publishes current Edit actions while the course remains in Plan state", async () => {
      activeEditPermission = undefined;
      bridge!.updateBindings([binding(false)]);
      await bindingsApplied();
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const server = serveStdio(() => createFullMorrowServer(morrow), { transport: serverTransport });
      const client = new Client(
        { name: "morrow-canvas-plan-edit-options", version: "1" },
        { versionNegotiation: { mode: { pin: "2026-07-28" } } },
      );
      try {
        await client.connect(clientTransport);
        const editOptions = await client.callTool({
          name: "morrow_capability_read",
          arguments: { name: "morrow_browser_edit_options", arguments: { source_binding_id: sourceBindingId } },
        });
        expect(editOptions.isError, JSON.stringify(editOptions)).not.toBe(true);
        expect(editOptions.structuredContent).toMatchObject({
          schema: "morrow.result.v1",
          status: "succeeded",
          data: {
            schema: "morrow.bridge.edit-options.v1",
            sourceBindingId,
            provider: "canvas",
            catalogDigest: browserCatalogDigest,
            policyRevision: 0,
            runtimeVerified: true,
            options: [],
          },
        });
        expect((editOptions.structuredContent as JsonObject).data).not.toHaveProperty("editPermission");
      } finally {
        await client.close();
        await server.close();
        activeEditPermission = detailedEditPermission("canvas_page_content");
        bridge!.updateBindings([binding()]);
        await bindingsApplied();
      }
      expect(writeCommands).toBe(0);
    });

    it("names the exact Edit-options refusal when the saved permission and the Edit detail disagree", async () => {
      activeEditPermission = detailedEditPermission("canvas_page_content");
      bridge!.updateBindings([binding(false)]);
      await bindingsApplied();
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const server = serveStdio(() => createFullMorrowServer(morrow), { transport: serverTransport });
      const client = new Client(
        { name: "morrow-canvas-edit-options-mismatch", version: "1" },
        { versionNegotiation: { mode: { pin: "2026-07-28" } } },
      );
      try {
        await client.connect(clientTransport);
        const editOptions = await client.callTool({
          name: "morrow_capability_read",
          arguments: { name: "morrow_browser_edit_options", arguments: { source_binding_id: sourceBindingId } },
        });
        expect(editOptions.isError).toBe(true);
        expect(editOptions.structuredContent).toMatchObject({
          schema: "morrow.result.v1",
          tool: "morrow_browser_edit_options",
          status: "failed",
          phase: "read",
          data: { schema: "morrow.problem.v1", code: "privacy_edit_options_binding_changed" },
        });
        expect(JSON.stringify(editOptions)).not.toContain("learner_roster_binding_unavailable");
      } finally {
        await client.close();
        await server.close();
        activeEditPermission = detailedEditPermission("canvas_page_content");
        bridge!.updateBindings([binding()]);
        await bindingsApplied();
      }
      expect(writeCommands).toBe(0);
    });

    it("publishes an oversized live-shape Edit catalog through a final bounded artifact", async () => {
      activeEditPermission = undefined;
      activeEditOptions = Array.from({ length: 150 }, (_, index) => ({
        id: `canvas_test_action_${String(index + 1).padStart(3, "0")}`,
        group: `Canvas group ${String((index % 46) + 1).padStart(2, "0")}`,
        label: `Canvas action ${index + 1}`,
        description: `Verified Canvas Edit action ${index + 1}. ${"This description preserves the complete live catalog across the final MCP privacy boundary. ".repeat(10)}`,
        availability: "edit",
        tier: "standard",
        destructive: false,
        verification: "checked",
      }));
      bridge!.updateBindings([binding(false)]);
      await bindingsApplied();
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const server = serveStdio(() => createFullMorrowServer(morrow), { transport: serverTransport });
      const client = new Client(
        { name: "morrow-canvas-large-edit-options", version: "1" },
        { versionNegotiation: { mode: { pin: "2026-07-28" } } },
      );
      try {
        await client.connect(clientTransport);
        const editOptions = await client.callTool({
          name: "morrow_capability_read",
          arguments: { name: "morrow_browser_edit_options", arguments: { source_binding_id: sourceBindingId } },
        });
        expect(editOptions.isError, JSON.stringify(editOptions)).not.toBe(true);
        expect(editOptions.structuredContent).toMatchObject({
          schema: "morrow.result-artifact.v1",
          totalCharacters: expect.any(Number),
          sha256: expect.any(String),
        });
        const artifact = editOptions.structuredContent as JsonObject;
        expect(Number(artifact.totalCharacters)).toBeGreaterThan(64_000);
        const handle = String(artifact.handle);
        let offset = 0;
        let serialized = "";
        for (;;) {
          const result = await client.callTool({
            name: "morrow_result_page",
            arguments: { handle, offset, limit: 16_000 },
          });
          expect(result.isError, JSON.stringify(result)).not.toBe(true);
          const page = result.structuredContent as JsonObject;
          expect(page).toMatchObject({
            schema: "morrow.result-page.v1",
            handle,
            offset,
          });
          serialized += String(page.text);
          if (page.nextOffset === null) break;
          offset = Number(page.nextOffset);
        }
        expect(serialized.length).toBe(artifact.totalCharacters);
        expect(sha256Text(serialized)).toBe(artifact.sha256);
        expect(JSON.parse(serialized)).toMatchObject({
          structuredContent: {
            schema: "morrow.result.v1",
            status: "succeeded",
            data: {
              schema: "morrow.bridge.edit-options.v1",
              sourceBindingId,
              provider: "canvas",
              policyRevision: 0,
              runtimeVerified: true,
              options: [
                { id: "canvas_test_action_001", availability: "edit", verification: "checked" },
                ...Array.from({ length: 148 }, () => expect.anything()),
                { id: "canvas_test_action_150", availability: "edit", verification: "checked" },
              ],
            },
          },
        });
      } finally {
        await client.close();
        await server.close();
        activeEditOptions = [];
        activeEditPermission = detailedEditPermission("canvas_page_content");
        bridge!.updateBindings([binding()]);
        await bindingsApplied();
      }
      expect(writeCommands).toBe(0);
    });

    it("reads the selected Canvas course through its API id field", async () => {
      await bindingsApplied();
      const course = await runtime.call("canvas_get_single_course_courses", {
        id: "42",
        _morrow: { source_binding_id: sourceBindingId },
      });
      expect(course.isError).not.toBe(true);
      expect(course.structuredContent).toMatchObject({
        schema: "morrow.result.v1",
        status: "succeeded",
        data: {
          schema: "morrow.canvas-connector.result.v1",
          ok: true,
          provider: "canvas",
          commandKind: "invoke_read",
          result: { data: { id: "42", name: "Biology", course_code: "BIOL 101", workflow_state: "available" } },
        },
      });
      expect(writeCommands).toBe(0);
    });

    it("returns the selected Canvas course through the compact MCP boundary", async () => {
      await bindingsApplied();
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const server = serveStdio(() => createFullMorrowServer(morrow), { transport: serverTransport });
      const client = new Client(
        { name: "morrow-canvas-course-first-read", version: "1" },
        { versionNegotiation: { mode: { pin: "2026-07-28" } } },
      );
      try {
        await client.connect(clientTransport);
        const course = await client.callTool({
          name: "morrow_capability_read",
          arguments: {
            name: "canvas_get_single_course_courses",
            arguments: {
              id: "42",
              _morrow: { source_binding_id: sourceBindingId },
            },
          },
        });
        expect(course.isError, JSON.stringify(course)).not.toBe(true);
        expect(course.structuredContent).toMatchObject({
          schema: "morrow.result.v1",
          status: "succeeded",
            data: {
              schema: "morrow.canvas-connector.result.v1",
              ok: true,
              provider: "canvas",
              commandKind: "invoke_read",
              result: { data: { id: "42", name: "Biology", course_code: "BIOL 101", workflow_state: "available" } },
            },
          });
          expect(JSON.stringify(course)).not.toContain("8000");
          expect(JSON.stringify(course)).not.toContain("Course Teacher");
      } finally {
        await client.close();
        await server.close();
      }
      expect(writeCommands).toBe(0);
    }, CASE_TIMEOUT_MS);

    it("names a held capability and its catalog reason instead of reporting an unknown name", async () => {
      await bindingsApplied();
      const writesBefore = writeCommands;
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const server = serveStdio(() => createFullMorrowServer(morrow), { transport: serverTransport });
      const client = new Client({ name: "morrow-held-capability", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
      try {
        await client.connect(clientTransport);
        const described = await client.callTool({ name: "morrow_capability_get", arguments: { name: "canvas_upload_file_v1_courses_course_id_files_post" } });
        expect(described.structuredContent).toMatchObject({ schema: "morrow.problem.v1", code: "capability_unavailable", capability: "canvas_upload_file_v1_courses_course_id_files_post" });
        const reason = (described.structuredContent as JsonObject).reason as string;
        expect(typeof reason).toBe("string");
        expect(reason.length).toBeGreaterThan(10);
        expect(described.content).toEqual([{ type: "text", text: `This capability exists but is not available in this Morrow profile. ${reason}` }]);
        const invoked = await client.callTool({
          name: "morrow_capability_change",
          arguments: { name: "canvas_upload_file_v1_courses_course_id_files_post", arguments: { course_id: "42", _morrow: { source_binding_id: sourceBindingId } } },
        });
        expect(invoked.isError).toBe(true);
        expect(invoked.structuredContent).toMatchObject({ schema: "morrow.problem.v1", code: "capability_unavailable", capability: "canvas_upload_file_v1_courses_course_id_files_post", reason });
        expect(JSON.stringify(invoked)).not.toContain("input is invalid");
        const unknown = await client.callTool({ name: "morrow_capability_get", arguments: { name: "canvas_no_such_capability" } });
        expect(unknown.structuredContent).toMatchObject({ schema: "morrow.problem.v1", code: "capability_not_found" });
        expect(unknown.content).toEqual([{ type: "text", text: "Morrow has no capability with that name. Search the catalog for the tool to use." }]);
        expect(JSON.stringify(unknown)).not.toContain("Here is the tool");
      } finally {
        await client.close();
        await server.close();
      }
      expect(writeCommands).toBe(writesBefore);
    }, CASE_TIMEOUT_MS);

    it("publishes a Bridge Edit action this gateway cannot invoke for review and refuses to grant it", async () => {
      const heldAction = { id: "action:canvas:canvas_upload_file_v1_courses_course_id_files_post", group: "Canvas · Files", label: "Upload a file", description: "Start a course file upload.", availability: "edit" };
      const supportedAction = { id: "action:canvas:canvas_update_create_page_courses", group: "Canvas · Pages", label: "Update/create page", description: "Update a page.", availability: "edit" };
      activeEditOptions = [heldAction, supportedAction];
      try {
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        const server = serveStdio(() => createFullMorrowServer(morrow), { transport: serverTransport });
        const client = new Client({ name: "morrow-held-edit-option", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
        try {
          await client.connect(clientTransport);
          const editOptions = await client.callTool({
            name: "morrow_capability_read",
            arguments: { name: "morrow_browser_edit_options", arguments: { source_binding_id: sourceBindingId } },
          });
          expect(editOptions.isError, JSON.stringify(editOptions)).not.toBe(true);
          const options = ((editOptions.structuredContent as JsonObject).data as JsonObject).options as JsonObject[];
          const held = options.find((option) => option.id === heldAction.id);
          const supported = options.find((option) => option.id === supportedAction.id);
          expect(held).toMatchObject({ availability: "review" });
          expect(typeof held?.reviewReason).toBe("string");
          expect(supported).toMatchObject({ availability: "edit" });
          expect(supported).not.toHaveProperty("reviewReason");
        } finally {
          await client.close();
          await server.close();
        }
        bridge!.updateBindings([{ ...binding(), courseName: "Biology", editCategories: [
          { id: heldAction.id, label: heldAction.label, description: heldAction.description },
          { id: supportedAction.id, label: supportedAction.label, description: supportedAction.description },
        ] }]);
        await bindingsApplied();
        await expect(runtime.prepareBrowserEditAccess("edit", [{ sourceBindingId, enabledCategories: [heldAction.id] }]))
          .rejects.toBeInstanceOf(EditCategoryUnavailableError);
        const prepared = await runtime.prepareBrowserEditAccess("edit", [{ sourceBindingId, enabledCategories: [supportedAction.id] }]);
        expect(prepared.selections[0]?.enabledCategories.map((category) => category.id)).toEqual([supportedAction.id]);
      } finally {
        activeEditOptions = [];
        bridge!.updateBindings([binding()]);
        await bindingsApplied();
      }
    }, CASE_TIMEOUT_MS);

    it("refuses to turn on, from a conversation, an Edit action that removes content", async () => {
      const removal = { id: "module_item_removal", group: "Canvas · Modules", label: "Remove a module item", description: "Remove one module item.", availability: "edit", destructive: true, tier: "destructive" };
      const supportedAction = { id: "action:canvas:canvas_update_create_page_courses", group: "Canvas · Pages", label: "Update/create page", description: "Update a page.", availability: "edit" };
      activeEditOptions = [removal, supportedAction];
      bridge!.updateBindings([{ ...binding(), courseName: "Biology", editCategories: [removal, supportedAction]
        .map((category) => ({ id: category.id, label: category.label, description: category.description })) }]);
      await bindingsApplied();
      try {
        const refusal = runtime.prepareBrowserEditAccess("edit", [{ sourceBindingId, enabledCategories: [removal.id, supportedAction.id] }]);
        await expect(refusal).rejects.toBeInstanceOf(EditCategoryUnavailableError);
        await expect(refusal).rejects.toMatchObject({
          categoryId: removal.id,
          reason: "Actions that remove content are turned on only in Morrow Bridge Courses & access.",
        });
        const prepared = await runtime.prepareBrowserEditAccess("edit", [{ sourceBindingId, enabledCategories: [supportedAction.id] }]);
        expect(prepared.selections[0]?.enabledCategories.map((category) => category.id)).toEqual([supportedAction.id]);
        // Returning the course to Plan never names a category, so it stays open.
        expect((await runtime.prepareBrowserEditAccess("plan", [{ sourceBindingId }])).mode).toBe("plan");
      } finally {
        activeEditOptions = [];
        bridge!.updateBindings([binding()]);
        await bindingsApplied();
      }
    }, CASE_TIMEOUT_MS);

    it("carries a Bridge edit option's WI-3.1 facts into the prepared Edit access selection", async () => {
      const factfulAction = {
        id: "action:canvas:canvas_update_create_page_courses",
        group: "Canvas · Pages",
        label: "Update/create page",
        description: "Update a page.",
        availability: "edit",
        area: "pages",
        kind: "edit",
        reach: "course",
        learnerVisible: false,
        routine: true,
        rememberable: true,
      };
      activeEditOptions = [factfulAction];
      bridge!.updateBindings([{ ...binding(), courseName: "Biology" }]);
      await bindingsApplied();
      try {
        const prepared = await runtime.prepareBrowserEditAccess("edit", [{ sourceBindingId, enabledCategories: [factfulAction.id] }]);
        expect(prepared.selections[0]?.enabledCategories[0]).toMatchObject({
          id: factfulAction.id,
          area: "pages",
          kind: "edit",
          reach: "course",
          learnerVisible: false,
          routine: true,
          rememberable: true,
        });
      } finally {
        activeEditOptions = [];
        bridge!.updateBindings([binding()]);
        await bindingsApplied();
      }
    }, CASE_TIMEOUT_MS);

    it("tells the person to reconnect a course whose signed-in Canvas tab no longer proves it", async () => {
      const writesBefore = writeCommands;
      bridge!.updateBindings([{ ...binding(), runtimeVerified: false }]);
      await bindingsApplied();
      try {
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        const server = serveStdio(() => createFullMorrowServer(morrow), { transport: serverTransport });
        const client = new Client({ name: "morrow-unverified-binding", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
        try {
          await client.connect(clientTransport);
          const course = await client.callTool({
            name: "morrow_capability_read",
            arguments: { name: "canvas_get_single_course_courses", arguments: { id: "42", _morrow: { source_binding_id: sourceBindingId } } },
          });
          expect(course.isError).toBe(true);
          expect(JSON.stringify(course.structuredContent)).toContain("privacy_browser_binding_unverified");
          expect(JSON.stringify(course)).toContain("Open this course in Chrome and sign in, then select Connect this course in Morrow Bridge.");
          expect(JSON.stringify(course)).not.toContain("learner_roster_binding_unavailable");
        } finally {
          await client.close();
          await server.close();
        }
      } finally {
        bridge!.updateBindings([binding()]);
        await bindingsApplied();
      }
      expect(writeCommands).toBe(writesBefore);
    }, CASE_TIMEOUT_MS);

    it("marks a Canvas list that stopped at its page bound as limited", async () => {
      await bindingsApplied();
      partialQuiz = true;
      try {
        const listed = await runtime.call("canvas_list_quiz_items", {
          course_id: "42", assignment_id: "77",
          _morrow: { source_binding_id: sourceBindingId },
        });
        expect(listed.isError, JSON.stringify(listed)).not.toBe(true);
        expect(listed.structuredContent).toMatchObject({
          schema: "morrow.result.v1",
          status: "succeeded",
          completeness: "limited",
        });
        const limitations = (listed.structuredContent as JsonObject).limitations as string[];
        expect(limitations).toHaveLength(1);
        expect(limitations[0]).toContain("stops at the page bound");
        expect(limitations[0]).toContain("_morrow.list_resume");
      } finally {
        partialQuiz = false;
      }
      expect(writeCommands).toBe(0);
    }, CASE_TIMEOUT_MS);

    it("keeps a Canvas list that read every page complete", async () => {
      await bindingsApplied();
      const listed = await runtime.call("canvas_list_quiz_items", {
        course_id: "42", assignment_id: "77",
        _morrow: { source_binding_id: sourceBindingId },
      });
      expect(listed.isError, JSON.stringify(listed)).not.toBe(true);
      expect(listed.structuredContent).toMatchObject({ completeness: "complete", limitations: [] });
      expect(writeCommands).toBe(0);
    }, CASE_TIMEOUT_MS);

    it("checks the structure of two New Quizzes and writes nothing", async () => {
      // The report keeps question titles and counts, never a question body.
      expect(repeatedBody.length).toBe(2_107);
      const checkInput = { source_binding_id: sourceBindingId, course_id: "42", quiz_id: "77", compare_quiz_ids: ["78"], expected_question_count: 5, expected_question_points: 25 };
      const checked = await checkNewQuiz(runtime, checkInput);
      expect(checked.structuredContent).toMatchObject({
        status: "needs_attention", course: { name: "Biology" }, findingCount: 3, repeatedGroupCount: 1,
        quizzes: [{ name: "Cell Structure Check", directQuestionCount: 4, directQuestionPoints: 20, totalsComplete: true, questionContractsChecked: 4 }, { name: "Practice quiz", directQuestionCount: 1, questionContractsChecked: 1 }],
        findings: [{ question: "Cell structure", message: "The answer key names a choice this question does not have. Every value in entry.scoring_data has to be one of the choice ids." }, { message: "Expected 5 questions; found 4." }, { message: "Expected 25 question points; found 20." }],
        repeatedContent: [[{ quiz: "Cell Structure Check", question: "Written explanation" }, { quiz: "Practice quiz", question: "Written explanation" }]],
        incomplete: [],
      });
      expect(JSON.stringify(checked)).not.toContain(repeatedBody);
      expect(writeCommands).toBe(0);
      partialQuiz = true;
      const partial = await checkNewQuiz(runtime, { ...checkInput, compare_quiz_ids: [] });
      expect(partial.structuredContent).toMatchObject({ status: "incomplete", quizzes: [], findingCount: 0 });
      expect(JSON.stringify(partial)).toContain("Do not treat this as a complete check");
      expect(writeCommands).toBe(0);
      partialQuiz = false;
    }, CASE_TIMEOUT_MS);

    it("plans a guarded Page correction from the saved page", async () => {
      const pagePlan = await planPageCorrection(runtime, pageInput);
      expect(pagePlan.isError, JSON.stringify(pagePlan)).not.toBe(true);
      const savedPagePlan = runtime.effects.get(operationId(pagePlan as unknown as JsonObject));
      expect(savedPagePlan.plan.arguments).toMatchObject({ course_id: "42", url_or_id: "lesson", _morrow: { canvas_content_guard: { course_id: "42", page_id: "91", revision_id: "1", body_sha256: sha256Text(lesson.body), kind: "page_text", find_text: pageInput.find_text, replace_text: pageInput.replace_text } } });
      expect(savedPagePlan.plan.arguments).not.toHaveProperty("wiki_page_body");
      expect(savedPagePlan).toMatchObject({ state: "approved", plan: { authorization: { kind: "edit_scope", policyDigest: "d".repeat(64), policyRevision: 1 } } });
      expect(JSON.stringify(pagePlan)).not.toContain(lesson.body);
      pagePlanOperationId = savedPagePlan.operationId;
      pageContentGuard = savedPagePlan.plan.arguments._morrow.canvas_content_guard;
      // Edit allows this change without a review, and nothing sends it until the assistant does.
      const waited = await waitThroughServer(morrow, { operation_id: pagePlanOperationId, max_wait_seconds: 5 });
      expect(waited).toMatchObject({ state: "approved", waited: { timedOut: false } });
      expect(waited.attention).toEqual(["Edit already allows this change, and nothing has sent it yet. Send it with morrow_operation_dispatch. If it belongs to a group, run the group with morrow_batch_run instead."]);
      expect(writeCommands).toBe(0);
    }, CASE_TIMEOUT_MS);

    it("freezes the stable live body digest for an Ask-first whole-body rewrite, and freezes none for a create", async () => {
      const reviewed = await runtime.planOperationWithCurrentEditPermission("canvas_update_create_page_courses", {
        course_id: "42", url_or_id: "lesson", wiki_page_body: "<p>Reviewed whole rewrite.</p>",
        _morrow: { source_binding_id: sourceBindingId },
      });
      expect(reviewed.isError, JSON.stringify(reviewed)).not.toBe(true);
      const reviewedRecord = runtime.effects.get(operationId(reviewed as unknown as JsonObject));
      expect(reviewedRecord).toMatchObject({ state: "awaiting_approval" });
      expect(reviewedRecord.plan.arguments).toMatchObject({ _morrow: { expected_body_sha256: sha256Text(stableText(lesson.body)) } });
      runtime.cancelOperation(reviewedRecord.operationId);
      const created = await runtime.planOperationWithCurrentEditPermission("canvas_create_page_courses", {
        course_id: "42", wiki_page_title: "New page", wiki_page_body: "<p>New page body.</p>",
        _morrow: { source_binding_id: sourceBindingId },
      });
      expect(created.isError, JSON.stringify(created)).not.toBe(true);
      const createdRecord = runtime.effects.get(operationId(created as unknown as JsonObject));
      expect(createdRecord.plan.arguments).not.toHaveProperty("_morrow.expected_body_sha256");
      runtime.cancelOperation(createdRecord.operationId);
      expect(writeCommands).toBe(0);
    }, CASE_TIMEOUT_MS);

    it("dispatches a reviewed whole-body assignment description rewrite with its plan-time body digest", async () => {
      const writeCountBeforeTest = writeCommands;
      const expected = sha256Text(stableText(assignment.description));
      lastAssignmentWrite = undefined;
      try {
        const planned = await runtime.planOperationWithCurrentEditPermission("canvas_edit_assignment", {
          course_id: "42", id: "88", assignment_description: "<p>Explain active transport in two steps.</p><img src=\"/courses/42/files/10\">",
          // A caller's own digest is never trusted: the planner reads the live description itself.
          _morrow: { source_binding_id: sourceBindingId, expected_body_sha256: "0".repeat(64) },
        });
        expect(planned.isError, JSON.stringify(planned)).not.toBe(true);
        const id = operationId(planned as unknown as JsonObject);
        const record = runtime.effects.get(id);
        expect(record).toMatchObject({ state: "awaiting_approval", plan: { authorization: { kind: "review" } } });
        expect(record.plan.arguments).toMatchObject({ _morrow: { expected_body_sha256: expected } });
        runtime.approveOperation(id);
        const dispatched = await runtime.dispatchOperation(id);
        expect(dispatched.isError, JSON.stringify(dispatched)).not.toBe(true);
        expect(JSON.stringify(dispatched)).not.toContain("unsupported _morrow field");
        expect(writeCommands).toBe(writeCountBeforeTest + 1);
        expect(lastAssignmentWrite).toMatchObject({
          course_id: "42", id: "88",
          assignment_description: "<p>Explain active transport in two steps.</p><img src=\"/courses/42/files/10\">",
          morrow_expected_body_sha256: expected,
        });
        expect(lastAssignmentWrite).not.toHaveProperty("_morrow");
      } finally {
        lastAssignmentWrite = undefined;
        writeCommands = writeCountBeforeTest;
      }
    }, CASE_TIMEOUT_MS);

    it("plans image-alt repairs for a page, an assignment, a discussion and a New Quiz item", async () => {
      const staleImageAltPlan = await planPageImageAltRepair(runtime, {
        source_binding_id: sourceBindingId, course_id: "42", page_url: "lesson",
        expected_body_sha256: "0".repeat(64), image_index: 1,
        image_src_sha256: sha256Text("/courses/42/files/9?value=a>b&part=opaque"),
        alt_text: "Cell membrane diagram", decorative: false,
      });
      expect(staleImageAltPlan.isError).toBe(true);
      expect(JSON.stringify(staleImageAltPlan)).toContain("changed since this accessibility signal");
      const imageAltPlan = await planPageImageAltRepair(runtime, {
        source_binding_id: sourceBindingId, course_id: "42", page_url: "lesson",
        expected_body_sha256: sha256Text(lesson.body), image_index: 1,
        image_src_sha256: sha256Text("/courses/42/files/9?value=a>b&part=opaque"),
        alt_text: "Cell membrane diagram", decorative: false,
      });
      expect(imageAltPlan.structuredContent).toMatchObject({ effectState: "awaiting_approval" });
      const savedImageAltPlan = runtime.effects.get(operationId(imageAltPlan as unknown as JsonObject));
      expect(savedImageAltPlan).toMatchObject({ state: "awaiting_approval", plan: { authorization: { kind: "review" }, arguments: { _morrow: { canvas_content_guard: { kind: "page_image_alt", image_index: 1 } } } } });
      expect(JSON.stringify(savedImageAltPlan.plan.arguments)).not.toContain("/courses/42/files/9");
      runtime.cancelOperation(savedImageAltPlan.operationId);
      const assignmentImageAltPlan = await planAssignmentImageAltRepair(runtime, {
        source_binding_id: sourceBindingId, course_id: "42", assignment_id: "88",
        expected_body_sha256: sha256Text(assignment.description), image_index: 1,
        image_src_sha256: sha256Text("/courses/42/files/10"),
        alt_text: "Cell transport diagram", decorative: false,
      });
      expect(assignmentImageAltPlan.structuredContent).toMatchObject({ effectState: "awaiting_approval" });
      const savedAssignmentImageAltPlan = runtime.effects.get(operationId(assignmentImageAltPlan as unknown as JsonObject));
      expect(savedAssignmentImageAltPlan).toMatchObject({ state: "awaiting_approval", plan: { authorization: { kind: "review" }, arguments: {
        course_id: "42", id: "88", _morrow: { canvas_content_guard: { kind: "assignment_image_alt", course_id: "42", assignment_id: "88", image_index: 1, alt_text: "Cell transport diagram" } },
      } } });
      expect(JSON.stringify(savedAssignmentImageAltPlan.plan.arguments)).not.toContain(assignment.description);
      runtime.cancelOperation(savedAssignmentImageAltPlan.operationId);
      const discussionImageAltPlan = await planDiscussionImageAltRepair(runtime, {
        source_binding_id: sourceBindingId, course_id: "42", topic_id: "89",
        expected_body_sha256: sha256Text(discussion.message), image_index: 1,
        image_src_sha256: sha256Text("/courses/42/files/11"),
        alt_text: "Diffusion diagram", decorative: false,
      });
      expect(discussionImageAltPlan.structuredContent).toMatchObject({ effectState: "awaiting_approval" });
      const savedDiscussionImageAltPlan = runtime.effects.get(operationId(discussionImageAltPlan as unknown as JsonObject));
      expect(savedDiscussionImageAltPlan).toMatchObject({ state: "awaiting_approval", plan: { authorization: { kind: "review" }, arguments: {
        course_id: "42", topic_id: "89", _morrow: { canvas_content_guard: { kind: "discussion_image_alt", course_id: "42", topic_id: "89", image_index: 1, alt_text: "Diffusion diagram" } },
      } } });
      expect(JSON.stringify(savedDiscussionImageAltPlan.plan.arguments)).not.toContain(discussion.message);
      runtime.cancelOperation(savedDiscussionImageAltPlan.operationId);
      activeEditPermission = detailedEditPermission("canvas_new_quiz_nested_image_alt");
      bridge?.updateBindings([binding("canvas_new_quiz_nested_image_alt")]);
      await bindingsApplied();
      for (const kind of ["new_quiz_choice_image_alt", "new_quiz_answer_feedback_image_alt", "new_quiz_feedback_image_alt"]) {
        const nested = await runtime.planOperationWithCurrentEditPermission("canvas_update_quiz_item", {
          course_id: "42", assignment_id: "77", item_id: "12",
          _morrow: { source_binding_id: sourceBindingId, canvas_content_guard: {
            kind, course_id: "42", assignment_id: "77", item_id: "12",
            ...(kind === "new_quiz_feedback_image_alt" ? { feedback_type: "correct" } : { choice_id: "a" }),
            body_sha256: "1".repeat(64), protected_state_sha256: "2".repeat(64), image_index: 1,
            image_src_sha256: "3".repeat(64), alt_text: "Cell membrane diagram", decorative: false,
          } },
        });
        expect(nested.isError, JSON.stringify(nested)).not.toBe(true);
        const operation = runtime.effects.get(operationId(nested));
        expect(operation).toMatchObject({ state: "approved", plan: { authorization: { kind: "edit_scope" } } });
        runtime.cancelOperation(operation.operationId);
      }
      expect(writeCommands).toBe(0);
    }, CASE_TIMEOUT_MS);

    it("refuses the planned Page edit after the Edit grant is taken away", async () => {
      activeEditPermission = undefined;
      bridge?.updateBindings([binding(false)]);
      await bindingsApplied();
      const revoked = await runtime.dispatchOperation(pagePlanOperationId);
      expect(revoked.isError).toBe(true);
      expect(writeCommands).toBe(0);
      runtime.cancelOperation(pagePlanOperationId);
    }, CASE_TIMEOUT_MS);

    it("refuses a caller-supplied readback on the Canvas connector route", async () => {
      activeEditPermission = detailedEditPermission("canvas_page_content");
      bridge?.updateBindings([binding()]);
      await bindingsApplied();
      const before = writeCommands;
      const refused = await runtime.call("canvas_update_create_page_courses", {
        course_id: "42",
        url_or_id: "lesson",
        _morrow: {
          source_binding_id: sourceBindingId,
          canvas_content_guard: pageContentGuard,
          readback: { tool: "canvas_list_favorite_courses", arguments: {}, expected_digest: "a".repeat(64) },
        },
      });
      expect(refused.isError).toBe(true);
      expect(refused.structuredContent).toMatchObject({ phase: "rejected", data: { code: "caller_readback_refused" } });
      expect(writeCommands).toBe(before);
    }, CASE_TIMEOUT_MS);

    it("saves one guarded Page edit under the Edit grant", async () => {
      activeEditPermission = detailedEditPermission("canvas_page_content");
      bridge?.updateBindings([binding()]);
      await bindingsApplied();
      const edited = await runtime.call("canvas_update_create_page_courses", {
        course_id: "42",
        url_or_id: "lesson",
        _morrow: { source_binding_id: sourceBindingId, canvas_content_guard: pageContentGuard },
      });
      expect(edited.structuredContent).toMatchObject({ effectState: "verified", verification: { status: "verified" } });
      expect(writeCommands).toBe(1);
    }, CASE_TIMEOUT_MS);

    it("changes only an assignment due date, and sends the three edits outside that grant for review", async () => {
      activeEditPermission = detailedEditPermission("canvas_assignment_due_date");
      bridge?.updateBindings([binding("canvas_assignment_due_date")]);
      await bindingsApplied();
      const dueDateEdit = await runtime.call("canvas_edit_assignment", {
        course_id: "42", id: "88", assignment_due_at: "2026-09-10T17:00:00Z",
        _morrow: { source_binding_id: sourceBindingId },
      });
      expect(dueDateEdit.structuredContent).toMatchObject({ effectState: "verified", verification: { status: "verified" } });
      expect(writeCommands).toBe(2);
      const missingDueDateEdit = await runtime.call("canvas_edit_assignment", {
        course_id: "42", id: "88",
        _morrow: { source_binding_id: sourceBindingId },
      });
      const missingDueDateOperation = runtime.effects.get(operationId(missingDueDateEdit));
      if (!missingDueDateOperation) throw new Error("missing due-date operation is missing");
      expect(missingDueDateOperation).toMatchObject({ state: "awaiting_approval", plan: { authorization: { kind: "review" } } });
      runtime.cancelOperation(missingDueDateOperation.operationId);
      const refusedDueDateEdit = await runtime.call("canvas_edit_assignment", {
        course_id: "42", id: "88", assignment_due_at: "2026-09-10T17:00:00Z", assignment_name: "Must stay unchanged",
        _morrow: { source_binding_id: sourceBindingId },
      });
      const refusedDueDateOperation = runtime.effects.get(operationId(refusedDueDateEdit));
      if (!refusedDueDateOperation) throw new Error("refused due-date operation is missing");
      expect(refusedDueDateOperation).toMatchObject({ state: "awaiting_approval", plan: { authorization: { kind: "review" } } });
      runtime.cancelOperation(refusedDueDateOperation.operationId);
      const expiredAt = Date.now() - 1;
      activeEditPermission = detailedEditPermission("canvas_assignment_due_date", expiredAt);
      bridge?.updateBindings([binding("canvas_assignment_due_date", expiredAt)]);
      await bindingsApplied();
      const expiredDueDateEdit = await runtime.call("canvas_edit_assignment", {
        course_id: "42", id: "88", assignment_due_at: "2026-09-10T17:00:00Z",
        _morrow: { source_binding_id: sourceBindingId },
      });
      const expiredDueDateOperation = runtime.effects.get(operationId(expiredDueDateEdit));
      if (!expiredDueDateOperation) throw new Error("expired due-date operation is missing");
      expect(expiredDueDateOperation).toMatchObject({ state: "awaiting_approval", plan: { authorization: { kind: "review" } } });
      runtime.cancelOperation(expiredDueDateOperation.operationId);
      expect(writeCommands).toBe(2);
    }, CASE_TIMEOUT_MS);

    it("refuses a Page correction it cannot plan from the saved page", async () => {
      activeEditPermission = detailedEditPermission("canvas_page_content");
      bridge?.updateBindings([binding()]);
      await bindingsApplied();
      filteredPage = true;
      const filteredPlan = await planPageCorrection(runtime, pageInput);
      expect(filteredPlan.isError).toBe(true);
      expect(JSON.stringify(filteredPlan)).toContain("No change was planned");
      expect(writeCommands).toBe(2);
      filteredPage = false;
      const originalLessonBody = lesson.body;
      lesson.body = "<p>Use &times here.</p>";
      const entityPlan = await planPageCorrection(runtime, { ...pageInput, find_text: "times", replace_text: "plus" });
      expect(entityPlan.isError).toBe(true);
      expect(JSON.stringify(entityPlan)).toContain("HTML character reference");
      expect(writeCommands).toBe(2);
      lesson.body = originalLessonBody;
    }, CASE_TIMEOUT_MS);

    it("continues a large-course privacy roster through the full MCP boundary", async () => {
      const writesBefore = writeCommands;
      const originalLessonBody = lesson.body;
      partialRoster = true;
      rosterRequests.length = 0;
      lesson.body = "<p>Jane Doe submitted this example.</p>";
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const server = serveStdio(() => createFullMorrowServer(morrow), { transport: serverTransport });
      const client = new Client({ name: "morrow-roster-continuation", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
      try {
        await client.connect(clientTransport);
        const result = await client.callTool({ name: "morrow_capability_read", arguments: {
          name: "canvas_show_page_courses", arguments: {
            course_id: "42", url_or_id: "lesson", _morrow: { source_binding_id: sourceBindingId },
          },
        } });
        const serialized = JSON.stringify(result);
        expect(result.isError, serialized).not.toBe(true);
        expect(serialized).toMatch(/Student A[1-9][0-9]*/);
        expect(serialized).not.toMatch(/Jane Doe|jane.doe@example.edu|9001/);
        expect(rosterRequests.length).toBeGreaterThanOrEqual(2);
        for (let index = 0; index < rosterRequests.length; index += 2) {
          expect(rosterRequests[index]!.morrow_list_resume).toEqual({});
          expect(rosterRequests[index + 1]!.morrow_list_resume).toEqual({ next_page: "current-roster-page-token" });
        }
        expect(writeCommands).toBe(writesBefore);
      } finally {
        partialRoster = false;
        lesson.body = originalLessonBody;
        await client.close();
        await server.close();
      }
    }, CASE_TIMEOUT_MS);

    it("distinguishes a processing failure from a privacy refusal through MCP", async () => {
      const store = Reflect.get(runtime, "resultArtifacts") as { bound: (...args: unknown[]) => unknown };
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const server = serveStdio(() => createFullMorrowServer(morrow), { transport: serverTransport });
      const client = new Client({ name: "morrow-processing-failure", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
      try {
        await client.connect(clientTransport);
        for (const [error, expectedCode] of [[new TypeError("private result store path /Users/private; Jane Doe 9001"), "morrow_result_processing_failed"], [new Error("privacy_sensitive_text_refused"), "privacy_sensitive_text_refused"]] as const) {
          const injected = vi.spyOn(store, "bound").mockImplementationOnce(() => { throw error; });
          try {
            const result = await client.callTool({ name: "morrow_capability_read", arguments: {
              name: "canvas_show_page_courses", arguments: { course_id: "42", url_or_id: "lesson", _morrow: { source_binding_id: sourceBindingId } },
            } });
            const serialized = JSON.stringify(result);
            expect(result.isError).toBe(true);
            expect(serialized).toContain(`"code":"${expectedCode}"`);
            expect(serialized).not.toMatch(/Jane Doe|9001|Users\/private|TypeError/);
            if (expectedCode === "morrow_result_processing_failed") {
              expect(serialized).not.toContain("learner privacy boundary");
              expect(serialized).toContain("operation status");
            } else expect(serialized).toContain("learner privacy boundary");
          } finally { injected.mockRestore(); }
        }
      } finally { await client.close(); await server.close(); }
    }, CASE_TIMEOUT_MS);

    it("returns visible Canvas page HTML without hidden markup or signed setting URLs", async () => {
      const originalLessonBody = lesson.body;
      lesson.body = '<p>Visible lesson text.</p><div hidden>Hidden answer.</div><div style="display:none">Hidden note.</div><div style="display:none!important">Important hidden.</div><div aria-hidden="true ">Aria hidden.</div><style>.conceal{display:none}</style><div class="conceal">Class hidden.</div><title>Title hidden.</title><div><noscript></div><a href="https://evil.example">Noscript hidden.</a></noscript><a href="https://school.example/files/9/download?verifier=verifier-secret">file</a><div style="display:none!important"><a href="https://school.example/files/9/download?verifier=hidden-verifier">hidden file</a></div><script>privateScript()</script>';
      try {
        for (const name of ["canvas_show_page_courses", "canvas_show_revision_courses_latest"] as const) {
          const result = await runtime.call(name, {
            course_id: "42", url_or_id: "lesson", _morrow: { source_binding_id: sourceBindingId },
          });
          const serialized = JSON.stringify(result);
          expect(result.isError, serialized).not.toBe(true);
          expect(serialized).toContain("Visible lesson text.");
          expect(serialized).not.toMatch(/Hidden answer|Hidden note|Important hidden|Aria hidden|Class hidden|Title hidden|Noscript hidden|privateScript|display:none| hidden|verifier-secret|hidden-verifier/u);
        }
        const settings = await runtime.call("canvas_get_course_settings", {
          course_id: "42", _morrow: { source_binding_id: sourceBindingId },
        });
        const serializedSettings = JSON.stringify(settings);
        expect(settings.isError, serializedSettings).not.toBe(true);
        expect(serializedSettings).toContain("allow_student_discussion_topics");
        expect(serializedSettings).not.toMatch(/course-image|token=private/u);
      } finally {
        lesson.body = originalLessonBody;
      }
    }, CASE_TIMEOUT_MS);

    it("names the course and quiz a change would touch, for review", async () => {
      const reviewPlan = await runtime.call("canvas_create_quiz_item", {
        course_id: "42", assignment_id: "77", item_entry_title: "Cell structure",
        _morrow: { source_binding_id: sourceBindingId },
      });
      expect(await runtime.operationReviewContext(operationId(reviewPlan))).toMatchObject({ targets: [
        { field: "course_id", name: "Biology" },
        { field: "assignment_id", label: "Quiz", name: "Cell Structure Check" },
      ] });
      expect(writeCommands).toBe(2);
      runtime.cancelOperation(operationId(reviewPlan));
    }, CASE_TIMEOUT_MS);

    it("names a learner submission when its private Canvas review read takes more than four seconds", async () => {
      const roster = await runtime.call("canvas_list_users_in_course_users", {
        course_id: "42", enrollment_type: ["student"], enrollment_state: ["active", "invited", "completed", "inactive"],
        morrow_max_pages: 50, _morrow: { source_binding_id: sourceBindingId },
      });
      const label = /Student A[1-9][0-9]*/.exec(JSON.stringify(roster))?.[0];
      expect(label).toBeTruthy();
      const submission = await runtime.call("canvas_get_single_submission_courses", {
        course_id: "42", assignment_id: "88", user_id: label!, _morrow: { source_binding_id: sourceBindingId },
      });
      expect(submission.structuredContent).toMatchObject({
        status: "succeeded", data: { result: { data: { learnerToken: label, assignment_id: "88" } } },
      });
      const writesBeforePlan = writeCommands;
      const planned = await runtime.call("canvas_mark_submission_as_read_courses", {
        course_id: "42", assignment_id: "88", user_id: label!, _morrow: { source_binding_id: sourceBindingId },
      });
      const id = operationId(planned);
      expect(planned.structuredContent).toMatchObject({ status: "awaiting_approval", receipts: { dispatchAttempt: 0 } });
      submissionReviewDelayMs = 5_500;
      try {
        expect(await runtime.operationReviewContext(id)).toMatchObject({ targets: [
          { field: "course_id", name: "Biology" },
          { field: "assignment_id", name: "Cell transport reflection" },
          { field: "user_id", label: "Submission", name: `Submission ${label}` },
        ] });
        expect(writeCommands).toBe(writesBeforePlan);
      } finally {
        await pendingSubmissionReviewResponse;
        submissionReviewDelayMs = 0;
        pendingSubmissionReviewResponse = null;
        runtime.cancelOperation(id);
      }
      expect(submissionReviewResponseError).toBeNull();
    }, CASE_TIMEOUT_MS);

    it("names the student behind a learner label only on the educator's review page", async () => {
      const roster = await runtime.call("canvas_list_users_in_course_users", {
        course_id: "42", enrollment_type: ["student"], enrollment_state: ["active", "invited", "completed", "inactive"],
        morrow_max_pages: 50, _morrow: { source_binding_id: sourceBindingId },
      });
      const label = /Student A[1-9][0-9]*/.exec(JSON.stringify(roster))?.[0];
      expect(label).toBeTruthy();
      const planned = await runtime.call("canvas_create_conversation", {
        recipients: [label!], body: `Your extension is approved, ${label}.`,
        _morrow: { source_binding_id: sourceBindingId },
      });
      expect(planned.structuredContent, JSON.stringify(planned)).toMatchObject({ status: "awaiting_approval" });
      const id = operationId(planned);
      const context = await runtime.operationReviewContext(id);
      expect(context.learnerNames).toEqual({ [label!]: "Jane Doe" });
      // The tool result and the saved operation keep the label; only the review page learns the name.
      for (const value of [planned, runtime.operationGet(id), runtime.effects.get(id)]) {
        expect(JSON.stringify(value)).not.toContain("Jane Doe");
        expect(JSON.stringify(value)).not.toContain('"9001"');
      }
      runtime.cancelOperation(id);
    }, CASE_TIMEOUT_MS);

    it("scopes submission-comment and conversation restore to the addressed student", async () => {
      twoLearners = true;
      const writeCountBeforeTest = writeCommands;
      try {
        const roster = await runtime.call("canvas_list_users_in_course_users", {
          course_id: "42", enrollment_type: ["student"], enrollment_state: ["active", "invited", "completed", "inactive"],
          morrow_max_pages: 50, _morrow: { source_binding_id: sourceBindingId },
        });
        const labels = [...new Set(JSON.stringify(roster).match(/Student A[1-9][0-9]*/g) ?? [])];
        expect(labels.length).toBe(2);
        const own = labels[0]!;
        const other = labels[1]!;
        lastSubmissionComment = undefined;
        const planned = await runtime.call("canvas_grade_or_comment_on_submission_courses", {
          course_id: "42", assignment_id: "88", user_id: own, comment_text_comment: `Great work, ${own}.`,
          _morrow: { source_binding_id: sourceBindingId },
        });
        const id = operationId(planned);
        const context = await runtime.operationReviewContext(id);
        const ownName = context.learnerNames?.[own];
        expect(ownName).toBeTruthy();
        runtime.approveOperation(id);
        await runtime.dispatchOperation(id);
        expect(lastSubmissionComment).toMatchObject({ user_id: expect.stringMatching(/^[1-9][0-9]*$/), comment_text_comment: `Great work, ${ownName}.` });
        lastSubmissionComment = undefined;
        const writesBefore = writeCommands;
        const refused = await runtime.call("canvas_grade_or_comment_on_submission_courses", {
          course_id: "42", assignment_id: "88", user_id: own, comment_text_comment: `Great work, ${other}.`,
          _morrow: { source_binding_id: sourceBindingId },
        });
        const refusedId = operationId(refused);
        runtime.approveOperation(refusedId);
        const refusedDispatch = await runtime.dispatchOperation(refusedId);
        expect(refusedDispatch.isError).toBe(true);
        expect(writeCommands).toBe(writesBefore);
        expect(lastSubmissionComment).toBeUndefined();
        const anonymousBefore = writeCommands;
        const anonymous = await runtime.call("canvas_grade_or_comment_on_submission_by_anonymous_id_courses", {
          course_id: "42", assignment_id: "88", anonymous_id: "1", comment_text_comment: `Great work, ${own}.`,
          _morrow: { source_binding_id: sourceBindingId },
        });
        const anonymousId = operationId(anonymous);
        runtime.approveOperation(anonymousId);
        const anonymousDispatch = await runtime.dispatchOperation(anonymousId);
        expect(anonymousDispatch.isError).toBe(true);
        expect(writeCommands).toBe(anonymousBefore);
        lastPrivateConversation = undefined;
        const goodPlan = await runtime.planCanvasConversation({
          action: "create", source_binding_id: sourceBindingId, course_id: "42",
          recipient_tokens: [own], subject: "Note", body: `Hello ${own}.`,
        });
        const goodId = operationId(goodPlan);
        runtime.approveOperation(goodId);
        await runtime.dispatchOperation(goodId);
        expect(lastPrivateConversation).toMatchObject({ body: `Hello ${ownName}.` });
        lastPrivateConversation = undefined;
        const classmatePlan = await runtime.planCanvasConversation({
          action: "create", source_binding_id: sourceBindingId, course_id: "42",
          recipient_tokens: [own], subject: "Note", body: `Hello ${other}.`,
        });
        const classmateId = operationId(classmatePlan);
        runtime.approveOperation(classmateId);
        await runtime.dispatchOperation(classmateId);
        expect(lastPrivateConversation).toBeUndefined();
        expect(runtime.effects.get(classmateId)).toMatchObject({ state: "failed" });
      } finally {
        twoLearners = false;
        writeCommands = writeCountBeforeTest;
      }
    }, CASE_TIMEOUT_MS);

    it("sends one approved course change, checks it again, and keeps learner identity out of the result", async () => {
      const planned = await runtime.call("canvas_update_course_settings", {
        course_id: "42",
        hide_final_grades: true,
        _morrow: {
          operation_id: "operation:canvas-connector-gateway-test",
          source_binding_id: sourceBindingId,
        },
      });
      const id = operationId(planned);
      expect(planned.structuredContent).toMatchObject({ status: "awaiting_approval" });
      runtime.approveOperation(id);
      const dispatched = await runtime.dispatchOperation(id);
      expect(dispatched.structuredContent).toMatchObject({ effectState: "verified", verification: { status: "verified" } });
      expect(writeCommands).toBe(3);
      const recordedVerification = await runtime.reconcileOperation(id);
      expect(recordedVerification.structuredContent).toMatchObject({
        phase: "verified_readback",
        effectState: "verified",
        verification: { status: "verified" },
        limitations: expect.arrayContaining([
          "This change is already confirmed. Morrow does not repeat a confirmed check.",
        ]),
      });
      expect(writeCommands).toBe(3);
      const operationScopedEgress = await runtime.redactMcpEgress(dispatched, { operation_id: id }, { bound: false });
      expect(JSON.stringify(operationScopedEgress)).not.toContain("Jane Doe");
      expect(JSON.stringify(operationScopedEgress)).not.toContain("jane.doe@example.edu");
      expect(JSON.stringify(operationScopedEgress)).not.toContain("Course Teacher");
      expect(JSON.stringify(operationScopedEgress)).not.toContain("teacher@example.edu");
      expect(JSON.stringify(operationScopedEgress)).toMatch(/Student A[1-9][0-9]*/);
      const operationEgress = await runtime.redactMcpEgress(dispatched, {
        operation_id: id, course_id: "42", _morrow: { source_binding_id: sourceBindingId },
      }, { bound: false });
      expect(JSON.stringify(operationEgress)).not.toContain("Jane Doe");
      expect(JSON.stringify(operationEgress)).not.toContain("jane.doe@example.edu");
      expect(JSON.stringify(operationEgress)).toMatch(/Student A[1-9][0-9]*/);
    }, CASE_TIMEOUT_MS);

    it("resolves a learner token in Canvas's generic single-user id before source dispatch", async () => {
      const roster = await runtime.call("canvas_list_users_in_course_users", {
        course_id: "42",
        enrollment_type: ["student"],
        enrollment_state: ["active", "invited", "completed", "inactive"],
        morrow_max_pages: 50,
        _morrow: { source_binding_id: sourceBindingId },
      });
      const learnerToken = /Student A[1-9][0-9]*/.exec(JSON.stringify(roster))?.[0];
      expect(learnerToken).toBeTruthy();
      const result = await runtime.call("canvas_get_single_user", {
        course_id: "42",
        id: learnerToken,
        _morrow: { source_binding_id: sourceBindingId },
      });
      expect(result.isError).not.toBe(true);
      expect(JSON.stringify(result)).not.toContain("9001");
      expect(JSON.stringify(result)).not.toContain("Jane Doe");
      expect(JSON.stringify(result)).toContain(learnerToken);
    }, CASE_TIMEOUT_MS);

    it("plans a private Canvas Inbox message from a learner token and keeps it out of every public list", async () => {
      activeEditPermission = detailedEditPermission("canvas_inbox_messages");
      bridge?.updateBindings([binding("canvas_inbox_messages")]);
      await bindingsApplied();
      const rawConversation = await runtime.call("canvas_create_conversation", {
        recipients: ["9001"],
        body: "A raw Canvas Inbox message is its own site action.",
        _morrow: { source_binding_id: sourceBindingId },
      });
      // The raw Inbox route stays available beside the private Inbox action: it is a site action that
      // waits for its own approval, and nothing moves it onto the private action.
      expect(rawConversation.structuredContent).toMatchObject({ status: "awaiting_approval", tool: "canvas_create_conversation" });
      runtime.cancelOperation(operationId(rawConversation));
      const roster = await runtime.call("canvas_list_users_in_course_users", {
        course_id: "42",
        enrollment_type: ["student"],
        enrollment_state: ["active", "invited", "completed", "inactive"],
        morrow_max_pages: 50,
        _morrow: { source_binding_id: sourceBindingId },
      });
      const learnerToken = /Student A[1-9][0-9]*/.exec(JSON.stringify(roster))?.[0];
      expect(learnerToken).toBeTruthy();
      const [plannerClientTransport, plannerServerTransport] = InMemoryTransport.createLinkedPair();
      const plannerServer = serveStdio(() => createFullMorrowServer(morrow), { transport: plannerServerTransport });
      const plannerClient = new Client(
        { name: "morrow-canvas-inbox-public-planner", version: "1" },
        { versionNegotiation: { mode: { pin: "2026-07-28" } } },
      );
      let conversationPlan: JsonObject;
      let cancelledConversationPlan: JsonObject;
      let classicQuizPlan: JsonObject;
      try {
        await plannerClient.connect(plannerClientTransport);
        const names = (await plannerClient.listTools()).tools.map((tool) => tool.name);
        expect(names).toContain("morrow_plan_canvas_conversation");
        expect(names).toContain("morrow_plan_classic_quiz_description_image_alt_repair");
        expect(names).not.toContain("canvas_send_private_conversation");
        expect(names).not.toContain("canvas_create_conversation");
        expect(names).not.toContain("canvas_add_message");
        conversationPlan = await plannerClient.callTool({
          name: "morrow_plan_canvas_conversation",
          arguments: {
            action: "create",
            source_binding_id: sourceBindingId,
            course_id: 42,
            recipient_tokens: [learnerToken!],
            recipient_contexts: ["group_12_students"],
            subject: "Jane Doe private subject marker",
            body: exactConversationBody,
            group_conversation: true,
          },
        }) as unknown as JsonObject;
        cancelledConversationPlan = await plannerClient.callTool({
          name: "morrow_plan_canvas_conversation",
          arguments: {
            action: "create",
            source_binding_id: sourceBindingId,
            course_id: "42",
            recipient_tokens: [learnerToken!],
            recipient_contexts: ["group_12_students"],
            subject: "Jane Doe cancelled subject marker",
            body: "Jane Doe cancelled body marker must not leave the Canvas Inbox review.",
            group_conversation: true,
          },
        }) as unknown as JsonObject;
        classicQuizPlan = await plannerClient.callTool({
          name: "morrow_plan_classic_quiz_description_image_alt_repair",
          arguments: {
            source_binding_id: sourceBindingId,
            course_id: "42",
            quiz_id: "77",
            expected_body_sha256: sha256Text(classicQuiz.description),
            image_index: 1,
            image_src_sha256: sha256Text("/courses/42/files/16"),
            alt_text: "Cell structure diagram",
            decorative: false,
          },
        }) as unknown as JsonObject;
      } finally {
        await plannerClient.close();
        await plannerServer.close();
      }
      expect(conversationPlan.isError, JSON.stringify(conversationPlan)).not.toBe(true);
      expect(cancelledConversationPlan.isError, JSON.stringify(cancelledConversationPlan)).not.toBe(true);
      expect(classicQuizPlan.isError, JSON.stringify(classicQuizPlan)).not.toBe(true);
      conversationId = operationId(conversationPlan);
      const cancelledConversationId = operationId(cancelledConversationPlan);
      const savedConversationPlan = runtime.effects.get(conversationId);
      const frozenConversation = (((savedConversationPlan.plan.arguments as JsonObject)._morrow as JsonObject).canvas_conversation as JsonObject);
      expect(frozenConversation.body).toBe(exactConversationBody);
      expect(savedConversationPlan).toMatchObject({
        state: "approved",
        plan: {
          authorization: { kind: "edit_scope", policyDigest: "d".repeat(64), policyRevision: 1 },
          arguments: {
            course_id: "42",
            _morrow: {
              source_binding_id: sourceBindingId,
              canvas_conversation: {
                schema: "morrow.canvas-conversation.plan.v1",
                action: "create",
                recipient_tokens: [learnerToken],
                recipient_contexts: ["group_12_students"],
              },
            },
          },
        },
      });
      expect(JSON.stringify(savedConversationPlan.plan.arguments)).not.toContain('"9001"');
      const classicQuizPlanId = operationId(classicQuizPlan);
      const savedClassicQuizPlan = runtime.effects.get(classicQuizPlanId);
      expect(savedClassicQuizPlan).toMatchObject({
        state: "awaiting_approval",
        plan: { arguments: { course_id: "42", id: "77", _morrow: { canvas_content_guard: {
          kind: "classic_quiz_description_image_alt", course_id: "42", quiz_id: "77", image_index: 1,
        } } } },
      });
      expect(JSON.stringify(savedClassicQuizPlan.plan.arguments)).not.toContain(classicQuiz.description);
      runtime.cancelOperation(classicQuizPlanId);
      const [controlClientTransport, controlServerTransport] = InMemoryTransport.createLinkedPair();
      const controlServer = serveStdio(() => createFullMorrowServer(morrow), { transport: controlServerTransport });
      const controlClient = new Client(
        { name: "morrow-canvas-inbox-public-controls", version: "1" },
        { versionNegotiation: { mode: { pin: "2026-07-28" } } },
      );
      try {
        await controlClient.connect(controlClientTransport);
        const expectedConversationControl = {
          schema: "morrow.operation-control.v1",
          operationId: conversationId,
          state: "approved",
          dispatchAttempt: 0,
          verification: { status: "unconfirmed" },
          contentOmittedReason: "historical_learner_scope_unavailable",
        };
        const get = await controlClient.callTool({ name: "morrow_operation_get", arguments: { operation_id: conversationId } });
        expect(get.isError, JSON.stringify(get)).not.toBe(true);
        expect(get.structuredContent).toEqual(expectedConversationControl);

        const listed = await controlClient.callTool({ name: "morrow_operation_list", arguments: { limit: 50 } });
        expect(listed.isError, JSON.stringify(listed)).not.toBe(true);
        const listedOperations = (listed.structuredContent as { operations?: unknown }).operations;
        expect(Array.isArray(listedOperations)).toBe(true);
        expect(listedOperations).toContainEqual(expectedConversationControl);

        const recent = await controlClient.callTool({ name: "morrow_operations_recent", arguments: { limit: 50 } });
        expect(recent.isError, JSON.stringify(recent)).not.toBe(true);
        const recentOperations = (recent.structuredContent as { operations?: unknown }).operations;
        expect(Array.isArray(recentOperations)).toBe(true);
        // Recent lists only gateway journal records (`gop:`), never outer effect
        // records (`op:`). The private Inbox request must remain absent.
        expect(recentOperations).not.toContainEqual(expect.objectContaining({ operationId: conversationId }));

        const cancelled = await controlClient.callTool({ name: "morrow_operation_cancel", arguments: { operation_id: cancelledConversationId } });
        expect(cancelled.isError, JSON.stringify(cancelled)).not.toBe(true);
        expect((cancelled.structuredContent as { data?: unknown }).data).toEqual({
          ...expectedConversationControl,
          operationId: cancelledConversationId,
          state: "cancelled",
          // A control-only record still says what happened, in Morrow's own codes.
          attention: ["cancelled_before_dispatch"],
        });

        for (const result of [get, listed, recent, cancelled]) {
          const serialized = JSON.stringify(result);
          expect(serialized).not.toContain("Jane Doe");
          expect(serialized).not.toContain('"9001"');
          expect(serialized).not.toContain("private subject marker");
          expect(serialized).not.toContain("private body marker");
          expect(serialized).not.toContain("cancelled subject marker");
          expect(serialized).not.toContain("cancelled body marker");
        }
      } finally {
        await controlClient.close();
        await controlServer.close();
      }
      expect(runtime.effects.get(cancelledConversationId)).toMatchObject({ state: "cancelled", dispatchAttempt: 0 });
      const conversationDispatch = await runtime.dispatchOperation(conversationId);
      expect(conversationDispatch.structuredContent).toMatchObject({ effectState: "verified", verification: { status: "verified" } });
      expect(writeCommands).toBe(4);
    }, CASE_TIMEOUT_MS);

    it("keeps the private Inbox record readable after the course connection changes", async () => {
      bridge?.updateBindings([{
        ...binding(false),
        sourceBindingId: "canvas:other-account",
        origin: "https://other.instructure.com",
        principalFingerprint: "e".repeat(64),
        sessionGeneration: 2,
      }]);
      await bindingsApplied();
      const [historicalClientTransport, historicalServerTransport] = InMemoryTransport.createLinkedPair();
      const historicalServer = serveStdio(() => createFullMorrowServer(morrow), { transport: historicalServerTransport });
      const historicalClient = new Client(
        { name: "morrow-canvas-inbox-historical-controls", version: "1" },
        { versionNegotiation: { mode: { pin: "2026-07-28" } } },
      );
      try {
        await historicalClient.connect(historicalClientTransport);
        const expectedHistoricalControl = {
          schema: "morrow.operation-control.v1",
          operationId: conversationId,
          state: "verified",
          dispatchAttempt: 1,
          verification: { status: "verified" },
          contentOmittedReason: "historical_learner_scope_unavailable",
        };
        const get = await historicalClient.callTool({ name: "morrow_operation_get", arguments: { operation_id: conversationId } });
        expect(get.structuredContent).toEqual(expectedHistoricalControl);
        const listed = await historicalClient.callTool({ name: "morrow_operation_list", arguments: { limit: 50 } });
        const listedOperations = (listed.structuredContent as { operations?: unknown }).operations;
        expect(Array.isArray(listedOperations)).toBe(true);
        expect(listedOperations).toContainEqual(expectedHistoricalControl);
        for (const result of [get, listed]) {
          const serialized = JSON.stringify(result);
          expect(serialized).not.toContain("Jane Doe");
          expect(serialized).not.toContain('"9001"');
          expect(serialized).not.toContain("private subject marker");
          expect(serialized).not.toContain("private body marker");
        }
      } finally {
        await historicalClient.close();
        await historicalServer.close();
      }
      bridge?.updateBindings([binding("canvas_inbox_messages")]);
      await bindingsApplied();
    }, CASE_TIMEOUT_MS);

    it("settles an approved private Inbox message as not sent when its student left the course before it was sent", async () => {
      const roster = await runtime.call("canvas_list_users_in_course_users", {
        course_id: "42",
        enrollment_type: ["student"],
        enrollment_state: ["active", "invited", "completed", "inactive"],
        morrow_max_pages: 50,
        _morrow: { source_binding_id: sourceBindingId },
      });
      const learnerToken = /Student A[1-9][0-9]*/.exec(JSON.stringify(roster))?.[0];
      expect(learnerToken).toBeTruthy();
      const [plannerClientTransport, plannerServerTransport] = InMemoryTransport.createLinkedPair();
      const plannerServer = serveStdio(() => createFullMorrowServer(morrow), { transport: plannerServerTransport });
      const plannerClient = new Client(
        { name: "morrow-canvas-inbox-left-course-planner", version: "1" },
        { versionNegotiation: { mode: { pin: "2026-07-28" } } },
      );
      let plan: JsonObject;
      try {
        await plannerClient.connect(plannerClientTransport);
        plan = await plannerClient.callTool({
          name: "morrow_plan_canvas_conversation",
          arguments: {
            action: "create",
            source_binding_id: sourceBindingId,
            course_id: "42",
            recipient_tokens: [learnerToken!],
            subject: "Lab make-up",
            body: "Your lab make-up is on Friday.",
          },
        }) as unknown as JsonObject;
      } finally {
        await plannerClient.close();
        await plannerServer.close();
      }
      expect(plan.isError, JSON.stringify(plan)).not.toBe(true);
      const id = operationId(plan);
      expect(runtime.effects.get(id)).toMatchObject({ state: "approved", dispatchAttempt: 0 });
      learnerLeftCourse = true;
      let dispatched: JsonObject;
      try {
        dispatched = await runtime.dispatchOperation(id);
      } finally {
        learnerLeftCourse = false;
      }
      // Canvas no longer lists the student, so Morrow cannot say who the message is for. Nothing
      // was sent, and the request says so instead of waiting as a change that may have landed.
      expect(dispatched.structuredContent, JSON.stringify(dispatched)).toMatchObject({ effectState: "failed" });
      expect((dispatched.structuredContent as { attention: string[] }).attention).toContain("dispatch_failed_before_send");
      expect(runtime.effects.get(id)).toMatchObject({ state: "failed" });
      expect(runtime.hasActiveWork()).toBe(false);
      expect(writeCommands).toBe(4);
    }, CASE_TIMEOUT_MS);

    it("plans a Canvas object change and a site change that name no course, and sends the site change once approved", async () => {
      // A section route names a section, not a course. The Bridge proves the section's course before
      // the change is sent, so the gateway plans it without a course of its own.
      const section = await runtime.call("canvas_edit_section", {
        id: "302", course_section_name: "Section B evening", _morrow: { source_binding_id: sourceBindingId },
      });
      expect(section.structuredContent).toMatchObject({ status: "awaiting_approval", effectState: "awaiting_approval" });
      runtime.cancelOperation(operationId(section));
      // An account route acts on the Canvas site as the signed-in person.
      const term = await runtime.call("canvas_create_enrollment_term", {
        account_id: "1", enrollment_term_name: "Fall 2026", _morrow: { source_binding_id: sourceBindingId },
      });
      expect(term.structuredContent).toMatchObject({ status: "awaiting_approval" });
      runtime.cancelOperation(operationId(term));
      const sent: BridgeCommand[] = [];
      const record = (command: BridgeCommand) => {
        if (command.kind === "invoke_write" && command.toolName === "canvas_create_planner_note") sent.push(command);
      };
      bridge?.onCommand(record);
      const note = await runtime.call("canvas_create_planner_note", {
        title: "Grade the lab reports", todo_date: "2026-09-20T12:00:00Z", _morrow: { source_binding_id: sourceBindingId },
      });
      const id = operationId(note);
      expect(note.structuredContent).toMatchObject({ status: "awaiting_approval" });
      runtime.approveOperation(id);
      const dispatched = await runtime.dispatchOperation(id);
      expect(dispatched.structuredContent).toMatchObject({ effectState: "verified", verification: { status: "verified" } });
      expect(sent).toHaveLength(1);
      expect(sent[0]!.arguments).toMatchObject({ title: "Grade the lab reports", todo_date: "2026-09-20T12:00:00Z" });
      expect(sent[0]!.arguments).not.toHaveProperty("course_id");
      expect(sent[0]!.sourceBindingId).toBe(sourceBindingId);
      expect(writeCommands).toBe(5);

      // Canvas has no read that shows every conversation marked read. The change is still sent after
      // its own approval, is never reported verified, and tells the person how to confirm it.
      const unchecked = await runtime.call("canvas_mark_all_as_read", { _morrow: { source_binding_id: sourceBindingId } });
      const uncheckedId = operationId(unchecked);
      expect(unchecked.structuredContent).toMatchObject({ status: "awaiting_approval" });
      runtime.approveOperation(uncheckedId);
      const uncheckedResult = await runtime.dispatchOperation(uncheckedId);
      expect(uncheckedResult.structuredContent).toMatchObject({
        effectState: "awaiting_verification",
        verification: { status: "unconfirmed" },
        limitations: expect.arrayContaining([
          "Canvas has no read that shows the saved result of this change, so Morrow did not check it. Open it in Canvas to confirm the change, then close this request on its review page. Do not send the change again.",
        ]),
      });
      expect(writeCommands).toBe(6);
    }, CASE_TIMEOUT_MS);

    it("holds a course against an unresolved change an older Morrow left on the same target", async () => {
      // The journal carries a change an older Morrow sent and never confirmed.
      // Its target name predates the rule in force now, so Morrow has to name it
      // again from the connection it was made on. A course connection carries no
      // configured site, so a name taken from the profile would match nothing
      // and the change would lose its hold.
      const settings = { course_id: "42", hide_final_grades: true };
      const older = await runtime.call("canvas_update_course_settings", {
        ...settings,
        _morrow: { operation_id: "operation:older-morrow-settings", source_binding_id: sourceBindingId },
      });
      const olderId = operationId(older);
      runtime.approveOperation(olderId);
      runtime.effects.reserveDispatch(olderId);
      const journal = new DatabaseSync(join(directory, "gateway.sqlite3"));
      try {
        journal.prepare(`
          UPDATE provider_effect_operations
          SET target_identity_version='morrow.effect-target.v4', target_identity_digest=?
          WHERE operation_id=?
        `).run("4".repeat(64), olderId);
      } finally {
        journal.close();
      }
      expect(runtime.effects.get(olderId)).toMatchObject({
        state: "dispatching",
        dispatchAttempt: 1,
        targetIdentityVersion: "morrow.effect-target.v4",
      });

      try {
        const blocked = await runtime.call("canvas_update_course_settings", {
          ...settings,
          _morrow: { operation_id: "operation:blocked-by-older-morrow", source_binding_id: sourceBindingId },
        });
        const blockedId = operationId(blocked);
        runtime.approveOperation(blockedId);
        const refused = await runtime.dispatchOperation(blockedId);
        expect(refused).toMatchObject({
          isError: true,
          structuredContent: {
            data: {
              code: "operation_dispatch_refused",
              reason: "provider_effect_target_conflict",
              blockingOperationId: olderId,
            },
          },
        });
        expect(runtime.effects.get(blockedId)).toMatchObject({ state: "approved", dispatchAttempt: 0 });
        expect(writeCommands).toBe(6);
      } finally {
        runtime.effects.settleFailure(olderId, "released_after_target_barrier_case", false);
      }
    }, CASE_TIMEOUT_MS);

    it("refuses a plan with no course connection, and one whose course connection changed", async () => {
      const unbound = await runtime.call("canvas_update_course_settings", {
        course_id: "43",
        hide_final_grades: true,
        _morrow: { operation_id: "operation:unbound-connector-test" },
      });
      expect(unbound).toMatchObject({ isError: true, structuredContent: { data: { code: "operation_plan_invalid" } } });

      // A working connection that carries another course is told apart from a
      // connection Morrow cannot use: pointing at the privacy boundary here
      // would send the person to fix something that is not broken.
      const otherCourse = await runtime.call("canvas_list_users_in_course_users", {
        course_id: "43",
        _morrow: { source_binding_id: sourceBindingId },
      });
      expect(otherCourse).toMatchObject({
        isError: true,
        structuredContent: { code: "canvas_course_not_connected" },
      });
      expect(JSON.stringify(otherCourse)).toContain("names a course that is not the one this Morrow connection carries");
      expect(JSON.stringify(otherCourse)).not.toContain("learner privacy boundary");

      const stalePlan = await runtime.call("canvas_update_course_settings", {
        course_id: "42",
        hide_final_grades: true,
        _morrow: {
          operation_id: "operation:stale-binding-connector-test",
          source_binding_id: sourceBindingId,
        },
      });
      const staleId = operationId(stalePlan);
      bridge?.updateBindings([{
        ...binding(false),
        sourceBindingId: "canvas:other-account:g2",
        origin: "https://other.instructure.com",
        principalFingerprint: "e".repeat(64),
        sessionGeneration: 2,
      }]);
      await bindingsApplied();
      runtime.approveOperation(staleId);
      const staleDispatch = await runtime.dispatchOperation(staleId);
      expect(staleDispatch).toMatchObject({
        isError: true,
        structuredContent: { data: { code: "operation_dispatch_refused" } },
      });
      expect(runtime.effects.get(staleId)).toMatchObject({ state: "approved", dispatchAttempt: 0 });
      expect(writeCommands).toBe(6);
    }, CASE_TIMEOUT_MS);

    it("recovers an unresolved historical record after a restart", async () => {
      const request = { id: "42", _morrow: { source_binding_id: sourceBindingId } };
      const policy = {
        schema: "morrow.connector-readback-policy.v1",
        source: "canvas-session",
        tool: "canvas_add_course_to_favorites",
        sourceTool: "canvas_add_course_to_favorites",
        requestDigest: sha256Json(request),
      };
      const historical = runtime.effects.create({
        publicToolName: "canvas_add_course_to_favorites",
        sourceId: "canvas-session",
        sourceToolName: "canvas_add_course_to_favorites",
        catalogDigest: runtime.catalog.digest,
        request,
        forwardedRequest: request,
        sourceOperationId: "operation:embedded-readback-restart",
        authority: {
          profileDigest: "1".repeat(64),
          actorDigest: "2".repeat(64),
          providerPrincipalDigest: "3".repeat(64),
          connectionGeneration: 1,
          catalogDigest: runtime.catalog.digest,
          approvalClass: "standard",
          targetSetDigest: "4".repeat(64),
        },
        readback: {
          tool: "morrow_connector_embedded_readback",
          arguments: policy,
          expectedDigest: sha256Json(policy),
        },
      });
      runtime.effects.approve(historical.operationId);
      runtime.effects.reserveDispatch(historical.operationId);
      await morrow.close();
      await bridge?.close();
      morrow = await MorrowRuntime.connect(config, { statePath: join(directory, "gateway.sqlite3") });
      runtime = morrow.gateway;
      const recovered = await runtime.reconcileOperation(historical.operationId);
      expect(recovered.structuredContent).toMatchObject({
        phase: "reconciliation_requires_provider_evidence",
        effectState: "applied_or_unknown",
        receipts: { dispatchAttempt: 1 },
        limitations: expect.arrayContaining([
          "Morrow will not replay this operation because the provider effect may have occurred.",
          "Morrow did not keep a read-only check for this change, so it cannot check the result for you. Open the item in Canvas and see whether the change is there. If it is missing, ask Morrow for a new review; Morrow will not send this change again.",
        ]),
      });
      expect(runtime.effects.get(historical.operationId)).toMatchObject({
        state: "applied_or_unknown",
        dispatchAttempt: 1,
      });
      expect(writeCommands).toBe(6);
    }, CASE_TIMEOUT_MS);
  });

  it("runs a governed cross-course connector batch with one write per child", async () => {
    const directory = mkdtempSync(join(tmpdir(), "morrow-canvas-connector-batch-"));
    const port = await reserveLoopbackPort();
    const runtime = await MorrowRuntime.connect(connectorConfig(directory, port), {
      statePath: join(directory, "morrow.sqlite3"),
      batchKeyPath: join(directory, "batch.key"),
    });
    const extensionId = "a".repeat(32);
    const sourceBindingId = "canvas:test-account:g1";
    const browserCatalogDigest = bridgeCatalogDigestForTests(resolve("../.."));
    const courseBindingId = (courseId: string) => courseId === "42" ? sourceBindingId : `${sourceBindingId}:${courseId}`;
    const detailedEditPermission = {
      schema: "morrow.bridge.edit-permission.v1" as const,
      revision: 1,
      scopeDigest: "e".repeat(64),
      catalogDigest: browserCatalogDigest,
      sourceBindingId,
      enabledCategories: ["canvas_page_content"],
      rules: [{
        operationKey: "PUT /v1/courses/{course_id}/pages/{url_or_id}#update_create_page_courses",
        toolName: "canvas_update_create_page_courses",
        allowedChangedFields: [],
        requiresCanvasContentGuard: true,
        canvasContentGuardKind: "page_text",
      }],
    };
    const binding = (withEditPermission = false, courseId = "42") => ({
      sourceBindingId: courseBindingId(courseId),
      provider: "canvas" as const,
      origin: "https://school.instructure.com",
      courseId,
      principalFingerprint: "c".repeat(64),
      sessionGeneration: 1,
      catalogDigest: browserCatalogDigest,
      runtimeVerified: true,
      ...(withEditPermission ? {
        editPolicyRevision: detailedEditPermission.revision,
        editOptionsAvailable: true,
        editPermission: {
          schema: detailedEditPermission.schema,
          revision: detailedEditPermission.revision,
          scopeDigest: detailedEditPermission.scopeDigest,
          catalogDigest: detailedEditPermission.catalogDigest,
          sourceBindingId: detailedEditPermission.sourceBindingId,
        },
      } : {}),
    });
    let activeEditPermission: typeof detailedEditPermission | undefined;
    let bridge: BridgeTestClient | undefined;
    try {
      expect(await runtime.health()).toMatchObject({
        ready: false,
        components: {
          canvasConnector: { processConnected: true, ready: false },
          extensionBridge: { connected: false },
        },
      });
      await assertPortListening(port);
      bridge = await connectBridgeTestClient({
        port,
        token: "gateway-connector-secret-".repeat(3),
        extensionId,
        catalogDigest: browserCatalogDigest,
        bindings: [binding(false, "41"), binding(), binding(false, "43")],
      });
      expect(await runtime.health()).toMatchObject({
        ready: true,
        components: {
          canvasConnector: { processConnected: true, ready: true },
          extensionBridge: { connected: true, bindingCount: 3 },
        },
      });
      const receipts = new Set<string>();
      let writeCommands = 0;
      let confirmed = true;
      // Item #3 resolves each Page write's identity with one page read. Pages in
      // this fixture get a stable id from their URL so two distinct pages never
      // collide on the same target.
      const pageIds = new Map<string, string>();
      const pageIdFor = (url: string): string => {
        const existing = pageIds.get(url);
        if (existing) return existing;
        const next = String(91 + pageIds.size);
        pageIds.set(url, next);
        return next;
      };
      bridge.onCommand((command) => {
        if (command.kind === "ui_state") {
          bridge?.respond(command, {});
          return;
        }
        if (command.kind === "edit_policy_options_get") {
          bridge?.respond(command, {
            schema: "morrow.bridge.edit-options.v1",
            sourceBindingId,
            provider: "canvas",
            catalogDigest: browserCatalogDigest,
            policyRevision: detailedEditPermission.revision,
            runtimeVerified: true,
            options: [],
            ...(activeEditPermission ? { editPermission: activeEditPermission } : {}),
          });
          return;
        }
        if (command.kind === "restore_preimage_get") {
          // A verified write asks once for its private restore pre-image. This Bridge kept none.
          bridge?.respond(command, { schema: "morrow.bridge.restore-preimage.v1", found: false });
          return;
        }
        const isPageRead = command.kind === "invoke_read" && command.toolName === "canvas_show_page_courses";
        // A verified guarded text patch reads the course once more for the
        // course-wide copy hint. These reads are expected and answer empty.
        const copyScanReads = new Set([
          "canvas_list_pages_courses", "canvas_list_assignments_assignments",
          "canvas_list_discussion_topics_courses", "canvas_list_quizzes_in_course", "canvas_list_modules",
        ]);
        const isCopyScanRead = command.kind === "invoke_read" && copyScanReads.has(command.toolName);
        if (command.kind === "invoke_write") {
          writeCommands += 1;
          receipts.add(String(command.outerGrant?.effectReceiptId));
        } else if (!isPageRead && !isCopyScanRead) {
          expect(command.toolName).toBe("canvas_get_single_course_courses");
        }
        const id = String(command.arguments?.id);
        const pageUrl = isPageRead ? String(command.arguments?.url_or_id) : "";
        bridge?.respond(command, {
          schema: "morrow.canvas-browser-result.v1",
          ok: true,
          sent: true,
          status: 200,
          data: isPageRead
            ? { page_id: pageIdFor(pageUrl), url: pageUrl, title: pageUrl, body: "<p>page</p>", published: true, front_page: false }
            : isCopyScanRead ? [] : { id, name: `Course ${id}` },
          verification: {
            schema: "morrow.browser-verification.v1",
            status: confirmed ? "verified" : "unconfirmed",
            strategy: "collection-contains-target",
            readTool: command.toolName === "canvas_update_course_settings" ? "canvas_get_course_settings" : "canvas_list_favorite_courses",
            evidence: "fresh_readback_matches_requested_postcondition",
          },
        });
      });

      const created = await runtime.batchCreate({
        name: "Update two course names",
        mode: "stage_writes",
        concurrency: 1,
        courseSet: { source: "explicit", courseIds: ["41", "42"], complete: true },
        operations: ["41", "42"].map((courseId) => ({
          childId: `course:${courseId}`,
          courseId,
          tool: "canvas_update_course_settings",
          sourceBindingId: courseBindingId(courseId),
          arguments: { course_id: courseId, hide_final_grades: true },
        })),
      });
      const batchId = String((created.batch as JsonObject).batchId);
      await approveBatch(runtime.approval, String(created.approvalUrl));
      await expect.poll(() => runtime.batchGet({ batchId }).batch).toMatchObject({ state: "completed" });
      const operationGet = vi.spyOn(runtime.gateway, "operationGet");
      const status = runtime.batchApprovalStatus(batchId);
      expect(operationGet).not.toHaveBeenCalled();
      operationGet.mockRestore();
      expect(status).toMatchObject({
        confirmedChildren: 2,
        totalChildren: 2,
        states: { 0: "Confirmed in Canvas", 1: "Confirmed in Canvas" },
      });
      const result = runtime.batchGet({ batchId });
      expect(result.batch).toMatchObject({ state: "completed" });
      expect(result.sourceSettlement).toMatchObject({ outcome: "succeeded", succeeded: 2, terminal: true });
      expect(writeCommands).toBe(2);
      expect(receipts.size).toBe(2);
      const detail = runtime.batchResultsPage({ batchId, limit: 10 });
      expect(detail.children).toMatchObject([
        { childId: "course:41", state: "succeeded", gatewayOperationState: "verified" },
        { childId: "course:42", state: "succeeded", gatewayOperationState: "verified" },
      ]);
      const reconciled = await runtime.batchReconcile({ batchId, maxChildren: 10 });
      expect(reconciled.processed).toBe(0);
      expect(reconciled.sourceSettlement).toMatchObject({ outcome: "succeeded", succeeded: 2 });

      const oldReviewPlan = await runtime.gateway.call("canvas_update_create_page_courses", {
        course_id: "42",
        url_or_id: "reviewed-page",
        _morrow: {
          source_binding_id: sourceBindingId,
          page_guard: {
            page_id: "92", revision_id: "1", body_sha256: "b".repeat(64),
            fields: { url: "reviewed-page", title: "Reviewed page", published: true, front_page: false, editing_roles: "teachers", publish_at: null },
            kind: "text", find_text: "old", replace_text: "new",
          },
        },
      });
      const oldReviewId = operationId(oldReviewPlan);
      expect(oldReviewPlan.structuredContent).toMatchObject({ effectState: "awaiting_approval", status: "awaiting_approval" });
      expect(writeCommands).toBe(2);

      activeEditPermission = detailedEditPermission;
      bridge?.updateBindings([binding(false, "41"), binding(true), binding(false, "43")]);
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 20));
      const oldReviewDispatch = await runtime.gateway.dispatchOperation(oldReviewId);
      expect(oldReviewDispatch.isError).toBe(true);
      expect(runtime.gateway.effects.get(oldReviewId)).toMatchObject({ state: "awaiting_approval", plan: { authorization: { kind: "review" } } });
      expect(writeCommands).toBe(2);
      const guard = { kind: "page_text", course_id: "42", page_id: "91", revision_id: "1", body_sha256: "a".repeat(64), fields: { url: "lesson", title: "Lesson", published: true, front_page: false, editing_roles: "teachers", publish_at: null }, find_text: "old", replace_text: "new" };
      const editBatch = await runtime.batchCreate({
        name: "Update two guarded pages", mode: "stage_writes", concurrency: 1,
        courseSet: { source: "explicit", courseIds: ["42"], complete: true },
        operations: ["lesson-a", "lesson-b"].map((url) => ({
          childId: `page:${url}`, courseId: "42", tool: "canvas_update_create_page_courses", sourceBindingId,
          arguments: { course_id: "42", url_or_id: url, _morrow: { canvas_content_guard: { ...guard, fields: { ...guard.fields, url } } } },
        })),
      });
      expect(editBatch).not.toHaveProperty("approvalUrl");
      const editBatchId = String((editBatch.batch as JsonObject).batchId);
      // No person reviewed these changes, and nothing sends them until the assistant runs the batch,
      // so the wait ends at once and names that call instead of saying a person approved them.
      expect(runtime.batchApprovalStatus(editBatchId)).toMatchObject({ batch: { state: "planned" }, approval: "edit", applying: false });
      const unstarted = await waitThroughServer(runtime, { batch_id: editBatchId, max_wait_seconds: 5 });
      expect(unstarted).toMatchObject({ waited: { timedOut: false } });
      expect(unstarted.attention).toEqual(["Edit already allows these changes, and nothing has sent them yet. Run them with morrow_batch_run."]);
      await runtime.batchRun({ batchId: editBatchId, maxChildren: 1 });
      expect(runtime.batchApprovalStatus(editBatchId)).toMatchObject({ batch: { state: "running", pendingChildren: 1 }, approval: "edit", applying: false });
      const betweenWindows = await waitThroughServer(runtime, { batch_id: editBatchId, max_wait_seconds: 5 });
      expect(betweenWindows).toMatchObject({ waited: { timedOut: false } });
      expect(betweenWindows.attention).toEqual(["Nothing is running this group now. Run its remaining requests with morrow_batch_run."]);
      await runtime.batchRun({ batchId: editBatchId, maxChildren: 1 });
      expect(runtime.batchGet({ batchId: editBatchId }).batch).toMatchObject({ state: "completed" });
      expect(writeCommands).toBe(4);

      const mixed = await runtime.batchCreate({
        name: "Review a mixed Page and course change", mode: "stage_writes", concurrency: 1,
        courseSet: { source: "explicit", courseIds: ["42"], complete: true },
        operations: [
          {
            childId: "page:mixed", courseId: "42", tool: "canvas_update_create_page_courses", sourceBindingId,
            arguments: { course_id: "42", url_or_id: "mixed-page", _morrow: { canvas_content_guard: { ...guard, page_id: "93", fields: { ...guard.fields, url: "mixed-page" } } } },
          },
          { childId: "course:42", courseId: "42", tool: "canvas_update_course_settings", sourceBindingId, arguments: { course_id: "42", hide_final_grades: true } },
        ],
      });
      const mixedId = String((mixed.batch as JsonObject).batchId);
      expect(mixed.approvalUrl).toBeTruthy();
      expect(runtime.batchGet({ batchId: mixedId }).batch).toMatchObject({ state: "planned", pendingChildren: 2 });
      expect(runtime.batchApprovalStatus(mixedId)).toMatchObject({ approval: "awaiting_approval", applying: false });
      expect(writeCommands).toBe(4);

      confirmed = false;
      const uncertain = await runtime.batchCreate({
        name: "Stop after an unconfirmed result", mode: "stage_writes", concurrency: 1,
        courseSet: { source: "explicit", courseIds: ["41", "42"], complete: true },
        operations: ["41", "42"].map((courseId) => ({
          childId: `course:${courseId}`, courseId, tool: "canvas_update_course_settings",
          sourceBindingId: courseBindingId(courseId), arguments: { course_id: courseId, hide_final_grades: true },
        })),
      });
      const uncertainId = String((uncertain.batch as JsonObject).batchId);
      const uncertainUrl = String(uncertain.approvalUrl);
      await approveBatch(runtime.approval, uncertainUrl);
      await expect.poll(async () => (await (await fetch(`${uncertainUrl}/status`, { headers: reviewDocumentHeaders(runtime.approval, `${uncertainUrl}/status`) })).json()).active).toBe(false);
      expect(runtime.batchGet({ batchId: uncertainId }).batch).toMatchObject({ state: "paused", pendingChildren: 1 });
      const uncertainView = await (await fetch(uncertainUrl, { headers: reviewDocumentHeaders(runtime.approval, uncertainUrl) })).text();
      expect(uncertainView).toContain("0 of 2 changes confirmed in Canvas");
      expect(uncertainView).toContain("<span data-operation-status>Needs checking</span>");
      expect(uncertainView).toContain("<span data-operation-status>Not started</span>");
      expect(uncertainView).not.toContain("Canvas saved the change. Morrow checked the result.");
      expect(writeCommands).toBe(5);

      const queued = await runtime.batchCreate({
        name: "Do not start queued work during shutdown", mode: "stage_writes", concurrency: 1,
        courseSet: { source: "explicit", courseIds: ["43"], complete: true },
        operations: [{ childId: "course:43", courseId: "43", tool: "canvas_update_course_settings",
          sourceBindingId: courseBindingId("43"), arguments: { course_id: "43", hide_final_grades: true } }],
      });
      const queuedId = String((queued.batch as JsonObject).batchId);
      runtime.approveBatch(queuedId);
      expect(runtime.batchApprovalStatus(queuedId)).toMatchObject({ batch: { state: "planned" }, approval: "approved", applying: false });
      let releaseWindow!: () => void;
      const heldWindow = runtime.batchScheduler.run("hold-window", () => new Promise<void>((resolve) => {
        releaseWindow = resolve;
      }));
      await expect.poll(() => runtime.batchScheduler.health().activeWindows).toBe(1);
      const shutdown = new AbortController();
      const queuedWork = runtime.runApprovedBatch(queuedId, shutdown.signal);
      await expect.poll(() => runtime.batchScheduler.health().waitingWindows).toBe(1);
      // Approved work that waits for its window is still Morrow's to apply, so the wait keeps going.
      expect(runtime.batchApprovalStatus(queuedId)).toMatchObject({ batch: { state: "planned" }, approval: "approved", applying: true });
      const queuedWait = await waitThroughServer(runtime, { batch_id: queuedId, max_wait_seconds: 1 });
      expect(queuedWait).toMatchObject({ waited: { timedOut: true } });
      expect(queuedWait.attention).toEqual(["The person approved. Morrow is still applying what they approved. Call morrow_operation_wait again to wait for the result."]);
      shutdown.abort();
      releaseWindow();
      await Promise.all([heldWindow, queuedWork]);
      expect(writeCommands).toBe(5);
      expect(runtime.batchGet({ batchId: queuedId }).batch).toMatchObject({ state: "paused", pendingChildren: 1 });
    } finally {
      await bridge?.close();
      await runtime.close();
      rmSync(directory, { recursive: true, force: true });
    }
  }, CASE_TIMEOUT_MS);

  it("records a connector batch change whose fresh read proved Canvas holds another result as failed, and pauses the batch", async () => {
    const directory = mkdtempSync(join(tmpdir(), "morrow-canvas-connector-batch-mismatch-"));
    const port = await reserveLoopbackPort();
    const runtime = await MorrowRuntime.connect(connectorConfig(directory, port), {
      statePath: join(directory, "morrow.sqlite3"),
      batchKeyPath: join(directory, "batch.key"),
    });
    const browserCatalogDigest = bridgeCatalogDigestForTests(resolve("../.."));
    const binding = (courseId: string) => ({
      sourceBindingId: `canvas:test-account:${courseId}`,
      provider: "canvas" as const,
      origin: "https://school.instructure.com",
      courseId,
      principalFingerprint: "c".repeat(64),
      sessionGeneration: 1,
      catalogDigest: browserCatalogDigest,
      runtimeVerified: true,
    });
    let bridge: BridgeTestClient | undefined;
    try {
      bridge = await connectBridgeTestClient({
        port,
        token: "gateway-connector-secret-".repeat(3),
        extensionId: "a".repeat(32),
        catalogDigest: browserCatalogDigest,
        bindings: [binding("41"), binding("42")],
      });
      let writeCommands = 0;
      bridge.onCommand((command) => {
        if (command.kind === "ui_state") {
          bridge?.respond(command, {});
          return;
        }
        if (command.kind === "invoke_write") {
          writeCommands += 1;
          // Canvas answered the change, and the Bridge's fresh read proved Canvas holds another value.
          bridge?.respond(command, {
            schema: "morrow.canvas-browser-result.v1",
            ok: true,
            sent: true,
            status: 200,
            data: { id: String(command.arguments?.course_id), hide_final_grades: false },
            verification: {
              schema: "morrow.browser-verification.v1",
              status: "mismatch",
              strategy: "fresh-target-read",
              readTool: "canvas_get_a_single_course_courses",
              evidence: "field_mismatch:hide_final_grades",
            },
          });
          return;
        }
        const id = String(command.arguments?.id);
        bridge?.respond(command, { schema: "morrow.canvas-browser-result.v1", ok: true, sent: true, status: 200, data: { id, name: `Course ${id}` } });
      });

      const created = await runtime.batchCreate({
        name: "Hide final grades",
        mode: "stage_writes",
        concurrency: 1,
        courseSet: { source: "explicit", courseIds: ["41", "42"], complete: true },
        operations: ["41", "42"].map((courseId) => ({
          childId: `course:${courseId}`,
          courseId,
          tool: "canvas_update_course_settings",
          sourceBindingId: `canvas:test-account:${courseId}`,
          arguments: { course_id: courseId, hide_final_grades: true },
        })),
      });
      const batchId = String((created.batch as JsonObject).batchId);
      const approvalUrl = String(created.approvalUrl);
      await approveBatch(runtime.approval, approvalUrl);
      await expect.poll(async () => (await (await fetch(`${approvalUrl}/status`, { headers: reviewDocumentHeaders(runtime.approval, `${approvalUrl}/status`) })).json()).active).toBe(false);

      expect(writeCommands).toBe(1);
      const [first] = runtime.batchResultsPage({ batchId, limit: 10 }).children as JsonObject[];
      expect(runtime.gateway.operationGet(String(first!.gatewayOperationId))).toMatchObject({ state: "failed", verificationStatus: "mismatch" });
      const result = runtime.batchGet({ batchId });
      expect(result.batch).toMatchObject({ state: "paused", pendingChildren: 1 });
      expect(result.sourceSettlement).toMatchObject({
        failedNoEffect: 0,
        failedEffectPossible: 1,
        inspectionRequired: 0,
        unknown: 0,
        requiresAttention: true,
      });
      expect(runtime.batchResultsPage({ batchId, limit: 10 }).children).toMatchObject([
        { childId: "course:41", state: "failed", gatewayOperationState: "failed" },
        { childId: "course:42", state: "pending" },
      ]);
      expect(runtime.sourceSettlements.get(batchId, "course:41")).toMatchObject({ state: "failed_effect_possible" });
      expect(runtime.batchApprovalStatus(batchId)).toMatchObject({ states: { 0: "Did not save as approved", 1: "Not started" } });
    } finally {
      await bridge?.close();
      await runtime.close();
      rmSync(directory, { recursive: true, force: true });
    }
  }, CASE_TIMEOUT_MS);

  it("pauses a connector batch whose Canvas answer was lost and keeps that change as one that may have been saved", async () => {
    const directory = mkdtempSync(join(tmpdir(), "morrow-canvas-connector-batch-lost-"));
    const port = await reserveLoopbackPort();
    const runtime = await MorrowRuntime.connect(connectorConfig(directory, port), {
      statePath: join(directory, "morrow.sqlite3"),
      batchKeyPath: join(directory, "batch.key"),
    });
    const browserCatalogDigest = bridgeCatalogDigestForTests(resolve("../.."));
    const binding = (courseId: string) => ({
      sourceBindingId: `canvas:test-account:${courseId}`,
      provider: "canvas" as const,
      origin: "https://school.instructure.com",
      courseId,
      principalFingerprint: "c".repeat(64),
      sessionGeneration: 1,
      catalogDigest: browserCatalogDigest,
      runtimeVerified: true,
    });
    let bridge: BridgeTestClient | undefined;
    try {
      bridge = await connectBridgeTestClient({
        port,
        token: "gateway-connector-secret-".repeat(3),
        extensionId: "a".repeat(32),
        catalogDigest: browserCatalogDigest,
        bindings: [binding("41"), binding("42")],
      });
      let writeCommands = 0;
      bridge.onCommand((command) => {
        if (command.kind === "ui_state") {
          bridge?.respond(command, {});
          return;
        }
        if (command.kind === "invoke_write") {
          writeCommands += 1;
          // Morrow Bridge sent the change and Canvas never answered, so Canvas may have saved it.
          bridge?.respondProblem(command, {
            schema: "morrow.bridge.problem.v1",
            code: "write_outcome_unknown",
            message: "Canvas did not answer this change, so it may have been saved.",
            recoverable: false,
          });
          return;
        }
        const id = String(command.arguments?.id);
        bridge?.respond(command, { schema: "morrow.canvas-browser-result.v1", ok: true, sent: true, status: 200, data: { id, name: `Course ${id}` } });
      });

      const created = await runtime.batchCreate({
        name: "Hide final grades",
        mode: "stage_writes",
        concurrency: 1,
        courseSet: { source: "explicit", courseIds: ["41", "42"], complete: true },
        operations: ["41", "42"].map((courseId) => ({
          childId: `course:${courseId}`,
          courseId,
          tool: "canvas_update_course_settings",
          sourceBindingId: `canvas:test-account:${courseId}`,
          arguments: { course_id: courseId, hide_final_grades: true },
        })),
      });
      const batchId = String((created.batch as JsonObject).batchId);
      const approvalUrl = String(created.approvalUrl);
      await approveBatch(runtime.approval, approvalUrl);
      await expect.poll(async () => (await (await fetch(`${approvalUrl}/status`, { headers: reviewDocumentHeaders(runtime.approval, `${approvalUrl}/status`) })).json()).active).toBe(false);

      expect(writeCommands).toBe(1);
      const result = runtime.batchGet({ batchId });
      expect(result.batch).toMatchObject({ state: "paused", pendingChildren: 1 });
      expect(result.sourceSettlement).toMatchObject({
        outcome: "inspection_required",
        failedNoEffect: 0,
        inspectionRequired: 1,
        terminal: false,
        requiresAttention: true,
      });
      expect(runtime.batchResultsPage({ batchId, limit: 10 }).children).toMatchObject([
        { childId: "course:41", state: "unknown", gatewayOperationState: "applied_or_unknown" },
        { childId: "course:42", state: "pending" },
      ]);
      expect(runtime.batchApprovalStatus(batchId)).toMatchObject({ states: { 0: "Needs checking", 1: "Not started" } });
      const view = await (await fetch(approvalUrl, { headers: reviewDocumentHeaders(runtime.approval, approvalUrl) })).text();
      expect(view).toContain("<span data-operation-status>Needs checking</span>");
      expect(view).not.toContain("<span data-operation-status>Did not finish</span>");
    } finally {
      await bridge?.close();
      await runtime.close();
      rmSync(directory, { recursive: true, force: true });
    }
  }, CASE_TIMEOUT_MS);

  it.each(["legacy", "nonce-same-generation", "nonce-new-generation", "legacy-to-nonce", "historical-legacy-to-nonce"])("settles a refused Canvas page write and closes an uncertain one after fresh person evidence (%s)", async (connectionCase) => {
    const directory = mkdtempSync(join(tmpdir(), "morrow-canvas-write-outcome-"));
    const port = await reserveLoopbackPort();
    const root = resolve("../..");
    const morrow = await MorrowRuntime.connect(connectorConfig(directory, port), { statePath: join(directory, "gateway.sqlite3") });
    const runtime = morrow.gateway;
    const extensionId = "a".repeat(32);
    let sourceBindingId = connectionCase === "legacy" ? "canvas:write-outcome-account"
      : `canvas:057e6e2c0017998759e2:g1:${connectionCase.endsWith("legacy-to-nonce") ? "" : "11111111-1111-4111-8111-111111111111:"}c42`;
    const wrongCourseBindingId = "canvas:057e6e2c0017998759e2:g1:33333333-3333-4333-8333-333333333333:c43";
    const wrongConnectionBindingId = "canvas:eeeeeeeeeeeeeeeeeeee:g1:44444444-4444-4444-8444-444444444444:c42";
    const browserCatalogDigest = bridgeCatalogDigestForTests(root);
    const editPermission = {
      schema: "morrow.bridge.edit-permission.v1" as const,
      revision: 1,
      scopeDigest: "d".repeat(64),
      catalogDigest: browserCatalogDigest,
      sourceBindingId,
      enabledCategories: ["canvas_page_content"],
      rules: [{
        operationKey: "PUT /v1/courses/{course_id}/pages/{url_or_id}#update_create_page_courses",
        toolName: "canvas_update_create_page_courses",
        allowedChangedFields: [],
        requiresCanvasContentGuard: true,
        canvasContentGuardKind: "page_text",
      }],
    };
    let bridge: BridgeTestClient | undefined;
    const lesson = {
      page_id: "91", url: "lesson", title: "Cell structure",
      body: "<h2>Cell structure</h2><p>Cells have membranes.</p>",
      published: true, front_page: false, editing_roles: "teachers", publish_at: null,
    };
    let revision = 1;
    // The exact ending the Bridge reports for the next write. The extension
    // chooses the problem code with the one status-class rule in
    // connector/extension/src/canvas-write-outcome.js, which
    // scripts/test/canvas-write-outcome-class.test.mjs executes for every
    // status: HTTP 422 is a refusal Canvas never saved, HTTP 502 may already be
    // saved.
    let nextWrite: "saved" | "hold_unknown" | 422 | 502 = "saved";
    let heldUnknownWrite: BridgeCommand | null = null;
    let failNextPageRead = false;
    let writeCommands = 0;

    try {
      await assertPortListening(port);
      bridge = await connectBridgeTestClient({
        port,
        token: "gateway-connector-secret-".repeat(3),
        extensionId,
        catalogDigest: browserCatalogDigest,
        bindings: [{
          sourceBindingId,
          provider: "canvas" as const,
          origin: "https://school.instructure.com",
          courseId: "42",
          principalFingerprint: "c".repeat(64),
          sessionGeneration: 1,
          catalogDigest: browserCatalogDigest,
          runtimeVerified: true,
          editPolicyRevision: editPermission.revision,
          editOptionsAvailable: true,
          // A binding carries the permission summary; the rules arrive with the
          // edit options below, exactly as the extension sends them.
          editPermission: {
            schema: editPermission.schema,
            revision: editPermission.revision,
            scopeDigest: editPermission.scopeDigest,
            catalogDigest: editPermission.catalogDigest,
            sourceBindingId: editPermission.sourceBindingId,
          },
        }, {
          sourceBindingId: wrongCourseBindingId,
          provider: "canvas" as const,
          origin: "https://school.instructure.com",
          courseId: "43",
          principalFingerprint: "e".repeat(64),
          sessionGeneration: 1,
          catalogDigest: browserCatalogDigest,
          runtimeVerified: true,
          editPolicyRevision: 0,
        }, {
          sourceBindingId: wrongConnectionBindingId,
          provider: "canvas" as const,
          origin: "https://school.instructure.com",
          courseId: "42",
          principalFingerprint: "f".repeat(64),
          sessionGeneration: 2,
          catalogDigest: browserCatalogDigest,
          runtimeVerified: true,
          editPolicyRevision: 0,
        }],
      });

      bridge.onCommand((command) => {
        if (command.kind === "ui_state") {
          bridge?.respond(command, {});
          return;
        }
        if (command.kind === "edit_policy_options_get") {
          bridge?.respond(command, {
            schema: "morrow.bridge.edit-options.v1",
            sourceBindingId,
            provider: "canvas",
            catalogDigest: browserCatalogDigest,
            policyRevision: 1,
            runtimeVerified: true,
            options: [],
            editPermission,
          });
          return;
        }
        if (command.kind === "invoke_write") {
          writeCommands += 1;
          if (nextWrite === "hold_unknown") {
            nextWrite = "saved";
            heldUnknownWrite = command;
            return;
          }
          if (nextWrite !== "saved") {
            const refused = nextWrite === 422;
            nextWrite = "saved";
            bridge?.respondProblem(command, {
              schema: "morrow.bridge.problem.v1",
              code: refused ? "canvas_request_not_sent" : "write_outcome_unknown",
              message: refused
                ? "Canvas did not accept this change, so nothing was saved."
                : "Canvas did not answer this change, so it may have been saved.",
              recoverable: refused,
            });
            return;
          }
          revision += 1;
          lesson.body = "<h2>Cell structure</h2><p>Cells have protective membranes.</p>";
        }
        if (command.kind === "invoke_read" && command.toolName === "canvas_show_page_courses" && failNextPageRead) {
          failNextPageRead = false;
          bridge?.respondProblem(command, {
            schema: "morrow.bridge.problem.v1",
            code: "canvas_read_failed",
            message: "Canvas did not return this page.",
            recoverable: true,
          });
          return;
        }
        // Only `lesson` exists in this fixture. Item #3 reads a page's identity
        // before an Edit create-guard, so a page the read itself reports absent
        // must answer 404 rather than borrow `lesson`'s id.
        if (command.kind === "invoke_read" && command.toolName === "canvas_show_page_courses"
            && String(command.arguments?.url_or_id) !== lesson.url) {
          bridge?.respondProblem(command, {
            schema: "morrow.bridge.problem.v1",
            code: "canvas_request_failed",
            message: "Canvas returned HTTP 404",
            recoverable: true,
          }, { schema: "morrow.canvas-browser-failure.v1", provider: "canvas", sent: true, status: 404 });
          return;
        }
        bridge?.respond(command, {
          schema: "morrow.canvas-browser-result.v1",
          ok: true,
          sent: true,
          status: 200,
          truncated: false,
          ...(command.toolName === "canvas_show_page_courses" ? { pageBodySha256: sha256Text(lesson.body) } : {}),
          data: command.toolName === "canvas_show_revision_courses_latest"
            ? { revision_id: String(revision), latest: true, url: lesson.url, title: lesson.title, body: lesson.body }
            : command.toolName === "canvas_show_page_courses"
              ? lesson
              // The public read path establishes its learner privacy boundary
              // from the roster before it returns anything.
              : command.toolName === "canvas_list_users_in_course_users"
                ? [{ id: "9001", name: "Jane Doe", email: "jane.doe@example.edu", login_id: "jdoe" }]
                : { id: "42", name: "Biology" },
          ...(command.kind === "invoke_write" ? {
            verification: {
              schema: "morrow.browser-verification.v1",
              status: "verified",
              strategy: "page-text",
              readTool: "canvas_show_page_courses",
              evidence: "fresh_readback_matches_requested_postcondition",
            },
          } : {}),
        });
      });

      const correction = async (findText: string, replaceText: string) => {
        const planned = await planPageCorrection(runtime, {
          source_binding_id: sourceBindingId, course_id: "42", page_url: "lesson",
          find_text: findText, replace_text: replaceText,
        });
        expect(planned.isError, JSON.stringify(planned)).not.toBe(true);
        return operationId(planned as unknown as JsonObject);
      };

      // A caller-supplied comparator is refused before any operation exists;
      // the connector-owned policy is the only readback a plan carries.
      // Existing saved operations from before this invariant also remain
      // unresolved instead of running their unrelated comparator.
      const suppliedReadback = {
        tool: "canvas_show_page_courses",
        arguments: { course_id: "999", url_or_id: "unrelated" },
        expected_digest: "a".repeat(64),
      };
      const beforeSupplied = writeCommands;
      const refusedSupplied = await runtime.planOperationWithCurrentEditPermission("canvas_update_create_page_courses", {
        course_id: "42",
        url_or_id: "legacy-lesson",
        wiki_page_title: "Legacy cell structure",
        _morrow: { source_binding_id: sourceBindingId, readback: suppliedReadback },
      });
      expect(refusedSupplied.isError).toBe(true);
      expect(refusedSupplied.structuredContent).toMatchObject({ phase: "rejected", data: { code: "caller_readback_refused" } });
      expect(writeCommands).toBe(beforeSupplied);
      const guardedPlan = await runtime.planOperationWithCurrentEditPermission("canvas_update_create_page_courses", {
        course_id: "42",
        url_or_id: "legacy-lesson",
        wiki_page_title: "Legacy cell structure",
        _morrow: { source_binding_id: sourceBindingId },
      });
      const guardedId = operationId(guardedPlan);
      const guarded = runtime.effects.get(guardedId);
      expect(guarded.readback).toMatchObject({
        tool: "morrow_connector_embedded_readback",
        arguments: {
          schema: "morrow.connector-readback-policy.v1",
          source: guarded.sourceId,
          tool: guarded.publicToolName,
          sourceTool: guarded.sourceToolName,
        },
      });
      expect(guarded.readback?.arguments).not.toEqual(suppliedReadback.arguments);
      runtime.cancelOperation(guardedId);

      const historical = runtime.effects.create({
        publicToolName: guarded.publicToolName,
        sourceId: guarded.sourceId,
        sourceToolName: guarded.sourceToolName,
        catalogDigest: guarded.catalogDigest,
        request: guarded.plan.arguments as JsonObject,
        forwardedRequest: guarded.forwardedRequest,
        ...(guarded.sourceBindingId ? { sourceBindingId: guarded.sourceBindingId } : {}),
        readback: {
          tool: suppliedReadback.tool,
          arguments: suppliedReadback.arguments,
          expectedDigest: suppliedReadback.expected_digest,
        },
        authority: guarded.plan.authority as never,
      });
      runtime.effects.approve(historical.operationId);
      runtime.effects.reserveDispatch(historical.operationId);
      runtime.effects.settleFailure(historical.operationId, { code: "lost_response" }, true);
      const refusedHistoricalReadback = await runtime.verifyOperation(historical.operationId);
      expect(refusedHistoricalReadback.structuredContent).toMatchObject({
        phase: "verification_unsupported",
        effectState: "applied_or_unknown",
      });
      expect(runtime.effects.get(historical.operationId)).toMatchObject({
        state: "applied_or_unknown",
        verificationStatus: "unconfirmed",
      });
      expect(writeCommands).toBe(0);

      // Canvas refused the change: the record is failed, and the page is not
      // locked by a change that never happened.
      nextWrite = 422;
      const refusedId = await correction("Cells have membranes.", "Cells have protective membranes.");
      const refused = await runtime.dispatchOperation(refusedId);
      expect(refused.isError).toBe(true);
      expect(refused.structuredContent).toMatchObject({ effectState: "failed" });
      expect(runtime.effects.get(refusedId)).toMatchObject({ state: "failed", dispatchAttempt: 1 });
      expect(writeCommands).toBe(1);

      const savedId = await correction("Cells have membranes.", "Cells have protective membranes.");
      const saved = await runtime.dispatchOperation(savedId);
      expect(saved.isError, JSON.stringify(saved)).not.toBe(true);
      expect(saved.structuredContent).toMatchObject({ effectState: "verified", verification: { status: "verified" } });
      expect(writeCommands).toBe(2);

      // Canvas may have saved the change: the record stays unresolved and the
      // page is locked until that record is settled.
      nextWrite = "hold_unknown";
      const uncertainId = await correction("Cells have protective membranes.", "Cells have cell membranes.");
      const uncertainDispatch = runtime.dispatchOperation(uncertainId);
      await expect.poll(() => heldUnknownWrite).not.toBeNull();

      // This exact read finishes while the write is still in flight. Its value
      // can be stale even though its wall-clock timestamp follows reservation.
      const duringDispatchRead = await runtime.call("canvas_show_page_courses", {
        course_id: "42",
        url_or_id: "lesson",
        _morrow: { source_binding_id: sourceBindingId },
      });
      expect(duringDispatchRead.isError, JSON.stringify(duringDispatchRead)).not.toBe(true);
      const duringDispatchState = String(
        ((duringDispatchRead._meta as JsonObject)["io.morrow/gateway"] as JsonObject).upstreamResultSha256,
      );
      expect(duringDispatchState).toMatch(/^[0-9a-f]{64}$/);

      bridge.respondProblem(heldUnknownWrite!, {
        schema: "morrow.bridge.problem.v1",
        code: "write_outcome_unknown",
        message: "Canvas did not answer this change, so it may have been saved.",
        recoverable: false,
      });
      heldUnknownWrite = null;
      const uncertain = await uncertainDispatch;
      expect(uncertain.isError).toBe(true);
      expect(uncertain.structuredContent).toMatchObject({ effectState: "applied_or_unknown" });
      expect(runtime.effects.get(uncertainId)).toMatchObject({ state: "applied_or_unknown", dispatchAttempt: 1 });
      expect(writeCommands).toBe(3);

      const historicalHolder = connectionCase === "historical-legacy-to-nonce";
      if (historicalHolder) {
        const journal = new DatabaseSync(join(directory, "gateway.sqlite3"));
        try {
          journal.prepare("UPDATE provider_effect_operations SET target_identity_version='morrow.effect-target.v4', target_identity_digest=? WHERE operation_id=?")
            .run("4".repeat(64), uncertainId);
        } finally { journal.close(); }
      }

      // The refusal names the request that holds the page, so the person knows
      // exactly which saved request to resolve.
      const blockedId = await correction("Cells have protective membranes.", "Cells have thin membranes.");
      const blocked = await runtime.dispatchOperation(blockedId);
      expect(blocked.isError).toBe(true);
      expect(blocked.structuredContent).toMatchObject({
        data: { reason: "provider_effect_target_conflict", blockingOperationId: uncertainId },
      });
      expect(JSON.stringify(blocked.content)).not.toContain(uncertainId);
      expect(JSON.stringify(blocked.content)).not.toContain("op:");
      expect(JSON.stringify(blocked.content)).toContain("Open the earlier change to check it");
      expect(runtime.effects.get(blockedId)).toMatchObject({ state: "approved", dispatchAttempt: 0 });
      expect(writeCommands).toBe(3);

      // The 502 left no read-only comparator, so Morrow cannot check this change
      // for itself.
      const unresolvable = await runtime.reconcileOperation(uncertainId);
      expect(unresolvable.structuredContent).toMatchObject({
        phase: "reconciliation_requires_provider_evidence",
        effectState: "applied_or_unknown",
      });

      // A close-out needs the exact digest of a fresh Morrow read and the person's own click on
      // the change's page. The assistant's request alone closes nothing.
      const withoutRead = await runtime.requestPersonClose(uncertainId, "b".repeat(64));
      expect(withoutRead.isError).toBe(true);
      expect(withoutRead.structuredContent).toMatchObject({ data: { code: "observed_state_not_from_fresh_read" } });
      const noDigest = await runtime.requestPersonClose(uncertainId, undefined);
      expect(noDigest.structuredContent).toMatchObject({ data: { code: "observed_state_not_from_fresh_read" } });
      expect(runtime.personCloseAvailable(uncertainId)).toBe(false);
      expect((await runtime.confirmPersonClose(uncertainId)).structuredContent).toMatchObject({
        data: { code: "observed_state_not_from_fresh_read" },
      });
      expect(runtime.effects.get(uncertainId).state).toBe("applied_or_unknown");

      const duringDispatchClose = await runtime.requestPersonClose(uncertainId, duringDispatchState);
      expect(duringDispatchClose.isError).toBe(true);
      expect(duringDispatchClose.structuredContent).toMatchObject({
        data: { code: "observed_state_not_from_fresh_read" },
      });
      expect(runtime.effects.get(uncertainId).state).toBe("applied_or_unknown");
      const stillBlocked = await runtime.dispatchOperation(blockedId);
      expect(stillBlocked.isError).toBe(true);
      expect(stillBlocked.structuredContent).toMatchObject({
        data: { reason: "provider_effect_target_conflict", blockingOperationId: uncertainId },
      });
      expect(runtime.effects.get(blockedId)).toMatchObject({ state: "approved", dispatchAttempt: 0 });
      expect(writeCommands).toBe(3);

      const wrongCourseRead = await runtime.call("canvas_show_page_courses", {
        course_id: "43",
        url_or_id: "lesson",
        _morrow: { source_binding_id: wrongCourseBindingId },
      });
      expect(wrongCourseRead.isError, JSON.stringify(wrongCourseRead)).not.toBe(true);
      const wrongCourseState = ((wrongCourseRead._meta as JsonObject)["io.morrow/gateway"] as JsonObject).upstreamResultSha256;
      const wrongCourseClose = await runtime.requestPersonClose(uncertainId, String(wrongCourseState));
      expect(wrongCourseClose.isError).toBe(true);
      expect(wrongCourseClose.structuredContent).toMatchObject({ data: { code: "observed_state_not_from_fresh_read" } });

      const wrongConnectionRead = await runtime.call("canvas_show_page_courses", {
        course_id: "42",
        url_or_id: "lesson",
        _morrow: { source_binding_id: wrongConnectionBindingId },
      });
      expect(wrongConnectionRead.isError, JSON.stringify(wrongConnectionRead)).not.toBe(true);
      const wrongConnectionState = ((wrongConnectionRead._meta as JsonObject)["io.morrow/gateway"] as JsonObject).upstreamResultSha256;
      const wrongConnectionClose = await runtime.requestPersonClose(uncertainId, String(wrongConnectionState));
      expect(wrongConnectionClose.isError).toBe(true);
      expect(wrongConnectionClose.structuredContent).toMatchObject({ data: { code: "observed_state_not_from_fresh_read" } });
      expect(runtime.effects.get(uncertainId).state).toBe("applied_or_unknown");

      failNextPageRead = true;
      const failedExactRead = await runtime.call("canvas_show_page_courses", {
        course_id: "42",
        url_or_id: "lesson",
        _morrow: { source_binding_id: sourceBindingId },
      });
      expect(failedExactRead.isError).toBe(true);
      const failedExactState = ((failedExactRead._meta as JsonObject)["io.morrow/gateway"] as JsonObject).upstreamResultSha256;
      const failedExactClose = await runtime.requestPersonClose(uncertainId, String(failedExactState));
      expect(failedExactClose.isError).toBe(true);
      expect(failedExactClose.structuredContent).toMatchObject({ data: { code: "observed_state_not_from_fresh_read" } });
      expect(runtime.effects.get(uncertainId).state).toBe("applied_or_unknown");

      if (connectionCase !== "legacy") {
        const generation = connectionCase === "nonce-same-generation" ? 1 : 2;
        sourceBindingId = `canvas:057e6e2c0017998759e2:g${generation}:22222222-2222-4222-8222-222222222222:c42`;
        editPermission.sourceBindingId = sourceBindingId;
        bridge.updateBindings([{
          sourceBindingId, provider: "canvas", origin: "https://school.instructure.com",
          courseId: "42", principalFingerprint: "c".repeat(64), sessionGeneration: generation,
          catalogDigest: browserCatalogDigest, runtimeVerified: true,
          editPolicyRevision: editPermission.revision, editOptionsAvailable: true,
          editPermission: { schema: editPermission.schema, revision: editPermission.revision, scopeDigest: editPermission.scopeDigest, catalogDigest: editPermission.catalogDigest, sourceBindingId },
        }]);
        await new Promise((wake) => setTimeout(wake, 30));
      }

      if (historicalHolder) {
        for (const [foreignId, foreignCourse, principal] of [
          [wrongCourseBindingId, "43", "c".repeat(64)],
          [wrongConnectionBindingId, "42", "f".repeat(64)],
        ]) {
          bridge.updateBindings([{
            sourceBindingId: foreignId!, provider: "canvas", origin: "https://school.instructure.com",
            courseId: foreignCourse!, principalFingerprint: principal!, sessionGeneration: 1,
            catalogDigest: browserCatalogDigest, runtimeVerified: true, editPolicyRevision: 0,
          }]);
          await new Promise((wake) => setTimeout(wake, 30));
          const foreign = await runtime.call("canvas_update_course_settings", {
            course_id: foreignCourse!, hide_final_grades: true,
            _morrow: { source_binding_id: foreignId! },
          });
          const foreignOperationId = operationId(foreign);
          runtime.approveOperation(foreignOperationId);
          const foreignDispatch = await runtime.dispatchOperation(foreignOperationId);
          expect(foreignDispatch.structuredContent).toMatchObject({ data: {
            reason: "provider_effect_target_scope_unknown", blockingOperationId: uncertainId,
          } });
          expect(runtime.effects.get(foreignOperationId)).toMatchObject({ state: "approved", dispatchAttempt: 0 });
          expect(writeCommands).toBe(3);
        }
        bridge.updateBindings([{
          sourceBindingId, provider: "canvas", origin: "https://school.instructure.com",
          courseId: "42", principalFingerprint: "c".repeat(64), sessionGeneration: 2,
          catalogDigest: browserCatalogDigest, runtimeVerified: true,
          editPolicyRevision: editPermission.revision, editOptionsAvailable: true,
          editPermission: { schema: editPermission.schema, revision: editPermission.revision,
            scopeDigest: editPermission.scopeDigest, catalogDigest: editPermission.catalogDigest, sourceBindingId },
        }]);
        await new Promise((wake) => setTimeout(wake, 30));
        // Naming an older-rule holder after a nonce reconnect preserves its exact target.
        const sameTargetId = await correction("Cells have protective membranes.", "Cells have thin membranes.");
        const sameTarget = await runtime.dispatchOperation(sameTargetId);
        expect(sameTarget.structuredContent).toMatchObject({ data: {
          reason: "provider_effect_target_conflict", blockingOperationId: uncertainId,
        } });
        expect(runtime.effects.get(sameTargetId)).toMatchObject({ state: "approved", dispatchAttempt: 0 });
        const differentTarget = await runtime.call("canvas_update_course_settings", {
          course_id: "42", hide_final_grades: true,
          _morrow: { source_binding_id: sourceBindingId },
        });
        const differentTargetId = operationId(differentTarget);
        runtime.approveOperation(differentTargetId);
        await runtime.dispatchOperation(differentTargetId);
        expect(runtime.effects.get(differentTargetId).dispatchAttempt).toBe(1);
        expect(writeCommands).toBe(4);
      }
      const writesBeforeClose = historicalHolder ? 4 : 3;

      const freshRead = await runtime.call("canvas_show_page_courses", {
        course_id: "42",
        url_or_id: "lesson",
        _morrow: { source_binding_id: sourceBindingId },
      });
      expect(freshRead.isError, JSON.stringify(freshRead)).not.toBe(true);
      const observedState = ((freshRead._meta as JsonObject)["io.morrow/gateway"] as JsonObject).upstreamResultSha256;
      expect(observedState).toMatch(/^[0-9a-f]{64}$/);

      const requested = await runtime.requestPersonClose(uncertainId, String(observedState));
      expect(requested.isError, JSON.stringify(requested)).not.toBe(true);
      expect(requested.structuredContent).toMatchObject({
        phase: "person_close_requested",
        effectState: "applied_or_unknown",
        data: { schema: "morrow.operation-person-close-request.v1", readTool: "canvas_show_page_courses" },
      });
      expect(runtime.effects.get(uncertainId).state).toBe("applied_or_unknown");
      expect(runtime.personCloseAvailable(uncertainId)).toBe(true);

      // The person's own click on the change's page, signed by Morrow Bridge, closes it.
      const closed = await runtime.confirmPersonClose(uncertainId);
      expect(closed.isError, JSON.stringify(closed)).not.toBe(true);
      expect(closed.structuredContent).toMatchObject({
        effectState: "closed_by_person",
        verification: { status: "unconfirmed" },
        attention: ["closed_after_person_checked_saved_state"],
        limitations: expect.arrayContaining([
          "Morrow did not check this change itself. It is closed because a person read the item and confirmed the saved state.",
        ]),
        data: { schema: "morrow.operation-person-close.v1", readTool: "canvas_show_page_courses", resentWrite: false },
      });
      expect(runtime.effects.get(uncertainId)).toMatchObject({
        state: "closed_by_person",
        verificationStatus: "unconfirmed",
        personObservedStateDigest: observedState,
      });
      // Closing sends nothing.
      expect(writeCommands).toBe(writesBeforeClose);

      // A settled record is not described as one Morrow failed to check.
      const afterClose = await runtime.reconcileOperation(uncertainId);
      expect(afterClose.structuredContent).toMatchObject({
        phase: "closed_by_person",
        effectState: "closed_by_person",
        limitations: [
          "Morrow did not check this change itself. It is closed because a person read the item and confirmed the saved state.",
        ],
      });

      // With the page no longer held, the refused change can be sent.
      const released = await runtime.dispatchOperation(blockedId);
      if (connectionCase === "legacy") {
        expect(released.isError, JSON.stringify(released)).not.toBe(true);
        expect(released.structuredContent).toMatchObject({ effectState: "verified" });
      } else {
        // Fresh read evidence can close an old uncertainty; old write authority cannot return.
        expect(released.isError).toBe(true);
        expect((released.structuredContent as JsonObject)?.data).not.toMatchObject({ reason: "provider_effect_target_conflict" });
        expect(runtime.effects.get(blockedId)).toMatchObject({ state: "approved", dispatchAttempt: 0 });
        expect(writeCommands).toBe(writesBeforeClose);
        const freshPlanId = await correction("Cells have protective membranes.", "Cells have thin membranes.");
        const freshDispatch = await runtime.dispatchOperation(freshPlanId);
        expect(freshDispatch.isError, JSON.stringify(freshDispatch)).not.toBe(true);
        expect(freshDispatch.structuredContent).toMatchObject({ effectState: "verified" });
      }
      expect(writeCommands).toBe(writesBeforeClose + 1);
    } finally {
      await bridge?.close();
      await morrow.close();
      rmSync(directory, { recursive: true, force: true });
    }
  }, CASE_TIMEOUT_MS);
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { BridgeCommand } from "@morrow/bridge-protocol";
import { sha256Text, type JsonObject } from "@morrow/contracts";
import { stableText } from "@morrow/canvas-api-catalog";
import { parseGatewayConfig } from "../../src/config.js";
import { MorrowRuntime } from "../../src/morrow-runtime.js";
import type { GatewayRuntime } from "../../src/runtime.js";
import { bridgeCatalogDigestForTests } from "./bridge-catalog-digest.js";
import { connectBridgeTestClient, type BridgeTestClient } from "./bridge-client.js";
import { assertPortListening, reserveLoopbackPort } from "./loopback-port.js";

export const COURSE_ID = "42";
export const SOURCE_BINDING_ID = "canvas:stage2";

export interface Stage2State {
  /** The live page Canvas holds for a page read. */
  page: { url: string; title: string; body: string; published: boolean; pageId: string };
  /** The live assignment Canvas holds. */
  assignment: JsonObject;
  /** The assignment the next `canvas_get_single_assignment` returns. */
  assignmentRead: JsonObject;
  /** The course's modules with their items. */
  modules: JsonObject[];
  /** Other page bodies the copy scan reads. */
  otherPages: JsonObject[];
  /** When true, the course confirmation read fails so the copy scan reports it did not run. */
  copyScanFails: boolean;
  /** When true, the pages list read fails while the course confirmation read succeeds. */
  copyPagesReadFails: boolean;
  /** Verification status returned for subsequent invoke_write responses. */
  writeVerificationStatus: "verified" | "unconfirmed" | "mismatch";
  /** Rubric returned by canvas_get_single_rubric_courses. */
  rubricRead?: JsonObject;
  /** Every write command the Bridge received since the harness opened. */
  writes: BridgeCommand[];
  /** Every read command the Bridge received since the harness opened. */
  reads: BridgeCommand[];
}

export interface Stage2Harness {
  readonly morrow: MorrowRuntime;
  readonly runtime: GatewayRuntime;
  readonly bridge: BridgeTestClient;
  readonly state: Stage2State;
  close(): Promise<void>;
}

function pageBodyDigest(body: string): string {
  return sha256Text(stableText(body));
}

export { pageBodyDigest };

/**
 * One real connector process, one loopback bridge and one signed-in course
 * connection. Reads answer from `state`; a write answers verified and leaves the
 * state alone, so a case can decide what the next fresh read shows.
 */
export async function createStage2Harness(): Promise<Stage2Harness> {
  const root = resolve("../..");
  const directory = mkdtempSync(join(tmpdir(), "morrow-stage2-"));
  const databasePath = join(directory, "gateway.sqlite3");
  const port = await reserveLoopbackPort();
  const browserCatalogDigest = bridgeCatalogDigestForTests(root);
  const sourceBindingId = SOURCE_BINDING_ID;
  const binding = {
    provider: "canvas" as const,
    origin: "https://school.instructure.com",
    courseId: COURSE_ID,
    courseName: "Biology",
    principalFingerprint: "c".repeat(64),
    sessionGeneration: 1,
    catalogDigest: browserCatalogDigest,
    runtimeVerified: true,
    sourceBindingId,
  };

  const state: Stage2State = {
    page: { url: "guarded-page", title: "Guarded", body: "<p>Live page.</p>", published: true, pageId: "900" },
    assignment: {
      id: "301",
      name: "Lab",
      description: "<p>Live assignment.</p>",
      published: true,
      points_possible: 40,
      grading_type: "points",
      use_rubric_for_grading: false,
    },
    assignmentRead: {
      id: "301",
      name: "Lab",
      description: "<p>Live assignment.</p>",
      published: true,
      points_possible: 40,
      grading_type: "points",
      use_rubric_for_grading: false,
    },
    modules: [],
    otherPages: [],
    copyScanFails: false,
    copyPagesReadFails: false,
    writeVerificationStatus: "verified",
    writes: [],
    reads: [],
  };

  const morrow = await MorrowRuntime.connect(parseGatewayConfig({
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
        MORROW_CANVAS_CATALOG_PATH: resolve(root, "artifacts/canvas-api/canvas-api-catalog.json"),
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
    operationJournal: { path: databasePath },
    privacy: { canvasOrigin: "browser-session", account: "local", principal: "local", learnerVaultPath: join(directory, "vault.json") },
    maxCatalogTools: 2_000,
  }), { statePath: databasePath });
  const runtime = morrow.gateway;
  await assertPortListening(port);

  const bridge = await connectBridgeTestClient({
    port,
    token: "gateway-connector-secret-".repeat(3),
    extensionId: "a".repeat(32),
    catalogDigest: browserCatalogDigest,
    bindings: [binding],
  });

  function readData(toolName: string, args: JsonObject): unknown {
    switch (toolName) {
      case "canvas_show_page_courses":
        return { page_id: state.page.pageId, url: state.page.url, title: state.page.title, body: state.page.body, published: state.page.published, front_page: false, editing_roles: "teachers", publish_at: null };
      case "canvas_show_front_page_courses":
        return { page_id: state.page.pageId, url: state.page.url, title: state.page.title, body: state.page.body, published: state.page.published, front_page: true, editing_roles: "teachers", publish_at: null };
      case "canvas_get_single_assignment":
        return state.assignmentRead;
      case "canvas_list_modules":
        return state.modules;
      case "canvas_list_pages_courses":
        if (state.copyPagesReadFails) throw new Error("pages scan failed");
        return [{ url: state.page.url, title: state.page.title, body: state.page.body }, ...state.otherPages];
      case "canvas_get_single_rubric_courses":
        return state.rubricRead ?? { id: args.id, points_possible: 40, associations: [] };
      case "canvas_list_assignments_assignments":
        return [];
      case "canvas_list_discussion_topics_courses":
        return [];
      case "canvas_list_quizzes_in_course":
        return [];
      case "canvas_get_single_course_courses":
        if (state.copyScanFails) throw new Error("copy scan refused");
        return { id: COURSE_ID, name: "Biology", syllabus_body: "<p>Syllabus.</p>" };
      case "canvas_get_single_quiz":
        return { id: args.id, title: "Quiz", description: "<p>Quiz body.</p>", published: true };
      case "canvas_get_single_topic_courses":
        return { id: args.topic_id, title: "Talk", message: "<p>Topic.</p>", published: true };
      case "canvas_show_module":
        return state.modules.find((entry) => String(entry.id) === String(args.id)) ?? { id: args.id, name: "Module" };
      case "canvas_show_module_item":
        return { id: args.id, module_id: args.module_id, title: "Item", published: true };
      default:
        return {};
    }
  }

  bridge.onCommand((command) => {
    if (command.kind === "ui_state") {
      bridge.respond(command, {});
      return;
    }
    if (command.kind === "edit_policy_options_get") {
      bridge.respond(command, {
        schema: "morrow.bridge.edit-options.v1",
        sourceBindingId,
        provider: "canvas",
        catalogDigest: browserCatalogDigest,
        policyRevision: 1,
        runtimeVerified: true,
        options: [],
      });
      return;
    }
    if (command.kind === "invoke_write") {
      state.writes.push(command);
      const status = state.writeVerificationStatus;
      bridge.respond(command, {
        schema: "morrow.canvas-browser-result.v1",
        ok: true,
        sent: true,
        status: 200,
        truncated: false,
        data: command.toolName === "canvas_update_rubricassociation"
          ? {
              id: Number(command.arguments?.id ?? 777),
              rubric_id: Number(command.arguments?.rubric_association_rubric_id ?? 55),
              association_id: Number(command.arguments?.rubric_association_association_id ?? 301),
              association_type: "Assignment",
              use_for_grading: Boolean(command.arguments?.rubric_association_use_for_grading ?? false),
              ...(typeof command.arguments?.rubric_association_hide_score_total === "boolean"
                ? { hide_score_total: command.arguments.rubric_association_hide_score_total }
                : {}),
            }
          : state.page,
        verification: {
          schema: "morrow.browser-verification.v1",
          status,
          ...(status === "unconfirmed" ? { reason: "no_safe_readback_route" } : {}),
          strategy: "updated-resource",
        },
      });
      return;
    }
    state.reads.push(command);
    try {
      bridge.respond(command, {
        schema: "morrow.canvas-browser-result.v1",
        ok: true,
        sent: true,
        status: 200,
        truncated: false,
        data: readData(command.toolName, command.arguments),
      });
    } catch {
      bridge.respondProblem(command, {
        schema: "morrow.bridge.problem.v1",
        code: "canvas_request_failed",
        message: "Canvas returned HTTP 500",
        recoverable: true,
      }, { schema: "morrow.canvas-browser-failure.v1", provider: "canvas", sent: true, status: 500 });
    }
  });

  return {
    morrow,
    runtime,
    bridge,
    state,
    async close() {
      await bridge.close();
      await morrow.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

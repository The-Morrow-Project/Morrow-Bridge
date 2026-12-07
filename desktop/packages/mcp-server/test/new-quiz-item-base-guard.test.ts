import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { JsonObject } from "@morrow/contracts";
import { isJsonObject, sha256Json } from "@morrow/contracts";
import { parseGatewayConfig } from "../src/config.js";
import { MorrowRuntime } from "../src/morrow-runtime.js";
import { newQuizItemBaseCannotBeFenced, type GatewayRuntime } from "../src/runtime.js";
import { bridgeCatalogDigestForTests } from "./fixtures/bridge-catalog-digest.js";
import { connectBridgeTestClient, type BridgeTestClient } from "./fixtures/bridge-client.js";
import { assertPortListening, reserveLoopbackPort } from "./fixtures/loopback-port.js";

const CASE_TIMEOUT_MS = 30_000;
const itemRoute = "PATCH /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items/{item_id}#update_quiz_item";
const COURSE_ID = "42";
const QUIZ_ID = "77";
const ITEM_ID = "88";

function operationId(result: JsonObject): string {
  const value = isJsonObject(result.structuredContent) ? result.structuredContent.operationId : undefined;
  if (typeof value !== "string") throw new Error("operation id missing");
  return value;
}

/** The digest the gateway and connector take over the item body the patch replaces. */
function itemBodyDigest(item: JsonObject): string {
  const entry = isJsonObject(item.entry) ? item.entry : {};
  return sha256Json({ item_body: entry.item_body === undefined ? null : entry.item_body });
}

function quizItem(itemBody: string): JsonObject {
  return {
    id: ITEM_ID,
    entry_type: "Item",
    status: "mutable",
    position: 1,
    points_possible: 1,
    entry: {
      item_body: itemBody,
      interaction_type_slug: "essay",
      interaction_data: { rce: true, essay: null, word_count: true, file_upload: false, spell_check: true, word_limit_enabled: false },
      scoring_data: { value: "" },
      scoring_algorithm: "None",
    },
  };
}

describe("Canvas New Quiz item base freshness auto-fence", () => {
  const root = resolve("../..");
  const sourceBindingId = "canvas:item-base";
  const reviewBindingId = "canvas:item-base-review";
  const browserCatalogDigest = bridgeCatalogDigestForTests(root);
  const editPermission = {
    schema: "morrow.bridge.edit-permission.v1" as const,
    revision: 1,
    scopeDigest: "d".repeat(64),
    catalogDigest: browserCatalogDigest,
    sourceBindingId,
    enabledCategories: ["canvas_new_quiz_items"],
    rules: [
      { operationKey: itemRoute, toolName: "canvas_update_quiz_item", allowedChangedFields: ["item_entry_item_body", "item_entry_title"] },
    ],
  };
  const baseBinding = {
    provider: "canvas" as const,
    origin: "https://school.instructure.com",
    courseId: COURSE_ID,
    courseName: "Biology",
    principalFingerprint: "c".repeat(64),
    sessionGeneration: 1,
    catalogDigest: browserCatalogDigest,
    runtimeVerified: true,
  };
  const editBinding = {
    ...baseBinding,
    sourceBindingId,
    editPolicyRevision: 1,
    editOptionsAvailable: true as const,
    editPermission: {
      schema: editPermission.schema,
      revision: editPermission.revision,
      scopeDigest: editPermission.scopeDigest,
      catalogDigest: editPermission.catalogDigest,
      sourceBindingId,
    },
  };
  const reviewBinding = { ...baseBinding, sourceBindingId: reviewBindingId };

  let directory = "";
  let databasePath = "";
  let morrow: MorrowRuntime;
  let runtime: GatewayRuntime;
  let bridge: BridgeTestClient | undefined;
  let itemReadMode: "normal" | "unread" = "normal";
  let currentItem: JsonObject = quizItem("<p>Explain how a cell makes ATP.</p>");
  let writeStaleCheck = false;
  const itemReads: string[] = [];
  const writes: string[] = [];

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "morrow-item-base-guard-"));
    databasePath = join(directory, "gateway.sqlite3");
    const port = await reserveLoopbackPort();
    morrow = await MorrowRuntime.connect(parseGatewayConfig({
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
    runtime = morrow.gateway;
    await assertPortListening(port);
    bridge = await connectBridgeTestClient({
      port,
      token: "gateway-connector-secret-".repeat(3),
      extensionId: "a".repeat(32),
      catalogDigest: browserCatalogDigest,
      bindings: [editBinding, reviewBinding],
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
        writes.push(command.toolName);
        const guard = isJsonObject(command.arguments.morrow_new_quiz_item_base_guard)
          ? command.arguments.morrow_new_quiz_item_base_guard
          : null;
        if (writeStaleCheck && guard && guard.changed_fields_sha256 !== itemBodyDigest(currentItem)) {
          bridge?.respondProblem(command, {
            schema: "morrow.bridge.problem.v1",
            code: "new_quiz_item_base_stale",
            message: "This New Quiz question changed in Canvas after it was read.",
            recoverable: true,
          }, { schema: "morrow.canvas-browser-failure.v1", provider: "canvas", sent: false, status: 409 });
          return;
        }
        bridge?.respond(command, {
          schema: "morrow.canvas-browser-result.v1",
          ok: true,
          sent: true,
          status: 200,
          truncated: false,
          data: currentItem,
          verification: { schema: "morrow.browser-verification.v1", status: "verified", strategy: "updated-resource" },
        });
        return;
      }
      const itemRead = command.kind === "invoke_read" && command.toolName === "canvas_get_quiz_item";
      if (itemRead) {
        itemReads.push(String(command.arguments.item_id));
        if (itemReadMode === "unread") {
          bridge?.respondProblem(command, {
            schema: "morrow.bridge.problem.v1",
            code: "canvas_request_failed",
            message: "Canvas returned HTTP 500",
            recoverable: true,
          }, { schema: "morrow.canvas-browser-failure.v1", provider: "canvas", sent: true, status: 500 });
          return;
        }
        bridge?.respond(command, {
          schema: "morrow.canvas-browser-result.v1",
          ok: true,
          sent: true,
          status: 200,
          truncated: false,
          data: currentItem,
        });
        return;
      }
      bridge?.respond(command, {
        schema: "morrow.canvas-browser-result.v1",
        ok: true,
        sent: true,
        status: 200,
        truncated: false,
        data: ["canvas_list_enrollments_courses"].includes(command.toolName) ? [] : { id: COURSE_ID, name: "Biology" },
      });
    });
  }, CASE_TIMEOUT_MS);

  beforeEach(() => {
    itemReadMode = "normal";
    currentItem = quizItem("<p>Explain how a cell makes ATP.</p>");
    writeStaleCheck = false;
    itemReads.length = 0;
    writes.length = 0;
  });

  afterAll(async () => {
    await bridge?.close();
    await morrow?.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  const updateRequest = (bindingId: string, extra: Record<string, unknown> = {}) => ({
    course_id: COURSE_ID,
    assignment_id: QUIZ_ID,
    item_id: ITEM_ID,
    item_entry_item_body: "<p>Explain how a cell makes ATP. Use one example.</p>",
    ...extra,
    _morrow: { source_binding_id: bindingId },
  });

  it("case 9: an Edit-mode update with no guard reads once, freezes the guard, and stays edit_scope", async () => {
    const planned = await runtime.planOperationWithCurrentEditPermission("canvas_update_quiz_item", updateRequest(sourceBindingId));
    expect(planned.isError).not.toBe(true);
    const record = runtime.effects.get(operationId(planned));
    expect(record.plan.authorization).toMatchObject({ kind: "edit_scope" });
    const argumentsValue = record.plan.arguments as JsonObject;
    expect(argumentsValue.morrow_new_quiz_item_base_guard).toEqual({
      kind: "new_quiz_item_base",
      changed_fields_sha256: itemBodyDigest(currentItem),
    });
    expect(itemReads).toEqual([ITEM_ID]);
  }, CASE_TIMEOUT_MS);

  it("case 10: an Ask-first update freezes the guard for review and the approval-time send refuses stale", async () => {
    const planned = await runtime.planOperationWithCurrentEditPermission("canvas_update_quiz_item", updateRequest(reviewBindingId));
    expect(planned.isError).not.toBe(true);
    const id = operationId(planned);
    const record = runtime.effects.get(id);
    expect(record.plan.authorization).toMatchObject({ kind: "review" });
    const argumentsValue = record.plan.arguments as JsonObject;
    expect(argumentsValue.morrow_new_quiz_item_base_guard).toMatchObject({ kind: "new_quiz_item_base" });
    expect(itemReads).toEqual([ITEM_ID]);

    // A co-teacher edits the question while the change waits for approval.
    currentItem = quizItem("<p>Co-teacher edit.</p>");
    writeStaleCheck = true;
    itemReads.length = 0;
    runtime.approveOperation(id);
    const dispatched = await runtime.dispatchOperation(id);
    expect(dispatched.isError).toBe(true);
    expect(JSON.stringify(dispatched)).toContain("new_quiz_item_base_stale");
    // The frozen guard means dispatch reads nothing new; the connector compares at send.
    expect(itemReads).toEqual([]);
    expect(writes).toEqual(["canvas_update_quiz_item"]);
  }, CASE_TIMEOUT_MS);

  it("case 11: a failed item read refuses the plan and sends nothing in either mode", async () => {
    const database = new DatabaseSync(databasePath);
    const before = (database.prepare("SELECT COUNT(*) AS count FROM provider_effect_operations").get() as { count: number }).count;
    database.close();
    itemReadMode = "unread";
    for (const bindingId of [sourceBindingId, reviewBindingId]) {
      const planned = await runtime.planOperationWithCurrentEditPermission("canvas_update_quiz_item", updateRequest(bindingId));
      expect(planned.isError).toBe(true);
      const content = planned.content as { type: string; text: string }[];
      expect(content[0]?.text).toBe("Morrow could not read this quiz question first. Nothing was sent. Try again.");
      const problem = isJsonObject(planned.structuredContent) && isJsonObject(planned.structuredContent.data)
        ? planned.structuredContent.data
        : {};
      expect(problem.code).toBe("new_quiz_item_base_unread");
      expect(isJsonObject(planned.structuredContent) ? planned.structuredContent.operationId : undefined).toBeUndefined();
    }
    // The read was attempted, and no write reached the connection.
    expect(itemReads).toEqual([ITEM_ID, ITEM_ID]);
    expect(writes).toEqual([]);
    const afterDatabase = new DatabaseSync(databasePath);
    try {
      const after = (afterDatabase.prepare("SELECT COUNT(*) AS count FROM provider_effect_operations").get() as { count: number }).count;
      expect(after).toBe(before);
    } finally {
      afterDatabase.close();
    }
  }, CASE_TIMEOUT_MS);

  it("carries the frozen base guard into a batch-planned canvas_update_quiz_item", async () => {
    const created = await morrow.batchCreate({
      name: "Update one New Quiz question",
      mode: "stage_writes",
      concurrency: 1,
      operations: [{
        childId: "item:88",
        courseId: COURSE_ID,
        tool: "canvas_update_quiz_item",
        sourceBindingId,
        arguments: {
          course_id: COURSE_ID,
          assignment_id: QUIZ_ID,
          item_id: ITEM_ID,
          item_entry_item_body: "<p>Explain how a cell makes ATP. Use one example.</p>",
        },
      }],
    });
    const child = (created.children as JsonObject[])[0]!;
    expect(typeof child.gatewayOperationId).toBe("string");
    const record = runtime.effects.get(String(child.gatewayOperationId));
    expect(record.plan.authorization).toMatchObject({ kind: "edit_scope" });
    expect(record.plan.arguments as JsonObject).toMatchObject({
      morrow_new_quiz_item_base_guard: {
        kind: "new_quiz_item_base",
        changed_fields_sha256: itemBodyDigest(currentItem),
      },
    });
    // The guard was frozen while the batch planned, so the operation already
    // carries it and nothing reads the item again.
    expect(itemReads).toEqual([ITEM_ID]);
  }, CASE_TIMEOUT_MS);
});

describe("New Quiz item base fence when the catalog cannot name entry fields", () => {
  it("names the uncertainty for a request that carries an item_entry_* key", () => {
    const request = {
      item_entry_title: "A new title",
      item_entry_interaction_data: { choices: [] },
    };
    expect(newQuizItemBaseCannotBeFenced(request, new Map())).toBe(true);
  });

  it("stays quiet when the request carries no item_entry_* key", () => {
    expect(newQuizItemBaseCannotBeFenced({ item_position: 2 }, new Map())).toBe(false);
  });

  it("stays quiet when the catalog named at least one field", () => {
    const request = { item_entry_title: "A new title" };
    expect(newQuizItemBaseCannotBeFenced(request, new Map([["item_entry_title", "title"]]))).toBe(false);
  });
});

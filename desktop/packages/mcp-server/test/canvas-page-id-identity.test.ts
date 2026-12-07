import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CatalogTool, JsonObject } from "@morrow/contracts";
import { isJsonObject } from "@morrow/contracts";
import { ProviderEffectTargetConflictError } from "@morrow/operation-journal";
import { parseGatewayConfig } from "../src/config.js";
import { MorrowRuntime } from "../src/morrow-runtime.js";
import {
  stableEffectTargetIdentity,
  type EffectTargetProviderScope,
  type GatewayRuntime,
} from "../src/runtime.js";
import { bridgeCatalogDigestForTests } from "./fixtures/bridge-catalog-digest.js";
import { connectBridgeTestClient, type BridgeTestClient } from "./fixtures/bridge-client.js";
import { assertPortListening, reserveLoopbackPort } from "./fixtures/loopback-port.js";

const CASE_TIMEOUT_MS = 30_000;
const pageRoute = "PUT /v1/courses/{course_id}/pages/{url_or_id}#update_create_page_courses";
const frontPageRoute = "PUT /v1/courses/{course_id}/front_page#update_create_front_page_courses";
const canvasSchool: EffectTargetProviderScope = {
  provider: "canvas",
  origin: "https://school.instructure.com",
};

function canvasTool(name: string, operationKey: string): CatalogTool {
  return {
    publicName: name,
    upstreamId: "canvas-session",
    upstreamLabel: "Canvas",
    upstreamName: name,
    inputSchema: {},
    capability: {
      provider: "canvas",
      route: { backend: "canvas-connector" },
      sourceImplementations: [{ toolName: name, sourceExport: operationKey }],
    },
  } as unknown as CatalogTool;
}

function target(
  mapping: CatalogTool,
  request: Record<string, unknown>,
  canvasPageId?: string,
): string {
  return stableEffectTargetIdentity(mapping, request, undefined, canvasSchool, undefined, canvasPageId);
}

function operationId(result: JsonObject): string {
  const value = isJsonObject(result.structuredContent) ? result.structuredContent.operationId : undefined;
  if (typeof value !== "string") throw new Error("operation id missing");
  return value;
}

describe("canonical Canvas page_id target identity", () => {
  const mapping = canvasTool("canvas_update_create_page_courses", pageRoute);

  it("keeps the digest byte-identical when no canvasPageId is given", () => {
    const request = { course_id: "42", url_or_id: "welcome" };
    expect(target(mapping, request)).toBe(target(mapping, request, undefined));
  });

  it("gives one digest to two slugs that resolve to the same page id", () => {
    expect(target(mapping, { course_id: "42", url_or_id: "welcome" }, "42"))
      .toBe(target(mapping, { course_id: "42", url_or_id: "welcome-to-math" }, "42"));
  });

  it("keeps numeric slug 42 distinct from page id 42", () => {
    expect(target(mapping, { course_id: "42", url_or_id: "42" }))
      .not.toBe(target(mapping, { course_id: "42", url_or_id: "42" }, "42"));
  });
});

describe("Canvas page identity while planning", () => {
  const root = resolve("../..");
  const sourceBindingId = "canvas:page-identity";
  const reviewBindingId = "canvas:page-identity-review";
  const browserCatalogDigest = bridgeCatalogDigestForTests(root);
  const editPermission = {
    schema: "morrow.bridge.edit-permission.v1" as const,
    revision: 1,
    scopeDigest: "d".repeat(64),
    catalogDigest: browserCatalogDigest,
    sourceBindingId,
    enabledCategories: ["canvas_pages_text"],
    rules: [
      { operationKey: pageRoute, toolName: "canvas_update_create_page_courses", allowedChangedFields: ["wiki_page_title"] },
      { operationKey: frontPageRoute, toolName: "canvas_update_create_front_page_courses", allowedChangedFields: ["wiki_page_title"] },
    ],
  };
  const baseBinding = {
    provider: "canvas" as const,
    origin: "https://school.instructure.com",
    courseId: "42",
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
  let pageReadMode: "normal" | "unread" = "normal";
  let bareDecimalPageId: string | null = null;
  const pageReads: string[] = [];
  const writes: string[] = [];

  const page = (url: string): JsonObject => ({
    page_id: "42",
    url,
    title: "Welcome",
    body: "<p>Welcome.</p>",
    published: true,
    front_page: false,
  });

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "morrow-page-id-identity-"));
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
        bridge?.respond(command, {
          schema: "morrow.canvas-browser-result.v1",
          ok: true,
          sent: true,
          status: 200,
          truncated: false,
          data: page(String(command.arguments.url_or_id || "welcome")),
          verification: { schema: "morrow.browser-verification.v1", status: "verified", strategy: "updated-resource" },
        });
        return;
      }
      const pageRead = command.kind === "invoke_read" && command.toolName === "canvas_show_page_courses";
      if (pageRead) pageReads.push(String(command.arguments.url_or_id));
      if (pageRead && pageReadMode === "unread") {
        bridge?.respondProblem(command, {
          schema: "morrow.bridge.problem.v1",
          code: "canvas_request_failed",
          message: "Canvas returned HTTP 500",
          recoverable: true,
        }, { schema: "morrow.canvas-browser-failure.v1", provider: "canvas", sent: true, status: 500 });
        return;
      }
      const url = pageRead ? String(command.arguments.url_or_id) : "";
      const known = url === "welcome" || url === "welcome-to-math" || (url === "42" && bareDecimalPageId !== null);
      if (pageRead && !known) {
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
        data: pageRead
          ? (url === "42" && bareDecimalPageId !== null ? { ...page(url), page_id: bareDecimalPageId } : page(url))
          : (["canvas_list_users_in_course_users", "canvas_list_enrollments_courses"].includes(command.toolName)
            ? []
            : { id: "42", name: "Biology" }),
      });
    });
  }, CASE_TIMEOUT_MS);

  beforeEach(() => {
    pageReadMode = "normal";
    bareDecimalPageId = null;
    pageReads.length = 0;
    writes.length = 0;
  });

  afterAll(async () => {
    await bridge?.close();
    await morrow?.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  const plan = (bindingId: string, request: Record<string, unknown>) => runtime.call("canvas_update_create_page_courses", {
    course_id: "42",
    ...request,
    _morrow: { source_binding_id: bindingId },
  });

  it("locks two plans for one page resolved from two slugs", async () => {
    const first = operationId(await plan(reviewBindingId, { url_or_id: "welcome", wiki_page_title: "One" }));
    const second = operationId(await plan(reviewBindingId, { url_or_id: "welcome-to-math", wiki_page_title: "Two" }));
    expect(runtime.effects.get(first).plan.authority).toMatchObject({ aliasTargetDigests: [expect.stringMatching(/^[0-9a-f]{64}$/)] });
    runtime.effects.approve(first);
    runtime.effects.approve(second);
    expect(runtime.effects.reserveDispatch(first)).toMatchObject({ state: "dispatching" });
    expect(() => runtime.effects.reserveDispatch(second)).toThrow(ProviderEffectTargetConflictError);
  }, CASE_TIMEOUT_MS);

  it("finds a held slug digest through aliasTargetDigests", async () => {
    pageReadMode = "unread";
    const held = operationId(await plan(reviewBindingId, { url_or_id: "welcome", wiki_page_title: "Held" }));
    const heldPageId = held;
    runtime.effects.approve(heldPageId);
    pageReadMode = "normal";
    const resolved = operationId(await plan(reviewBindingId, { url_or_id: "welcome", wiki_page_title: "Resolved" }));
    runtime.effects.approve(resolved);
    expect(runtime.effects.get(resolved).plan.authority).toMatchObject({ aliasTargetDigests: [expect.stringMatching(/^[0-9a-f]{64}$/)] });
    expect(runtime.effects.reserveDispatch(heldPageId)).toMatchObject({ state: "dispatching" });
    expect(() => runtime.effects.reserveDispatch(resolved)).toThrow(ProviderEffectTargetConflictError);
  }, CASE_TIMEOUT_MS);

  it("plans an unread page mutation on its slug digest with named attention, without throwing", async () => {
    pageReadMode = "unread";
    const planned = await plan(reviewBindingId, { url_or_id: "welcome", wiki_page_title: "Unread" });
    const id = operationId(planned);
    const record = runtime.effects.get(id);
    expect(record).toMatchObject({ state: "awaiting_approval", plan: { authorization: { kind: "review" } } });
    expect(record.plan.authority).toMatchObject({
      targetSetDigest: target(canvasTool("canvas_update_create_page_courses", pageRoute), { course_id: "42", url_or_id: "welcome" }),
    });
    expect(record.plan.authority).not.toHaveProperty("aliasTargetDigests");
    const database = new DatabaseSync(databasePath);
    try {
      const row = database.prepare("SELECT attention_json FROM provider_effect_operations WHERE operation_id=?")
        .get(id) as { attention_json: string };
      expect(JSON.parse(row.attention_json)).toContainEqual({ code: "target_identity_unresolved" });
    } finally {
      database.close();
    }
  }, CASE_TIMEOUT_MS);

  it("sends an Edit change to a page Canvas does not hold to review", async () => {
    const planned = await plan(sourceBindingId, { url_or_id: "new-unit-7", wiki_page_title: "Unit 7" });
    const record = runtime.effects.get(operationId(planned));
    expect(record).toMatchObject({ state: "awaiting_approval", plan: { authorization: { kind: "review" } } });
    expect(pageReads).toContain("new-unit-7");
    expect(writes).toEqual([]);
  }, CASE_TIMEOUT_MS);

  it("reads the page exactly once per prepare on the upsert route under Edit", async () => {
    const planned = await runtime.planOperationWithCurrentEditPermission("canvas_update_create_page_courses", {
      course_id: "42", url_or_id: "welcome", wiki_page_title: "Once",
      _morrow: { source_binding_id: sourceBindingId },
    });
    expect(runtime.effects.get(operationId(planned)).plan.authorization).toMatchObject({ kind: "edit_scope" });
    expect(pageReads).toEqual(["welcome"]);
  }, CASE_TIMEOUT_MS);

  it("takes page_id:42 without a read and names the same target as the resolved slug", async () => {
    const resolved = operationId(await plan(reviewBindingId, { url_or_id: "welcome", wiki_page_title: "Slug" }));
    const resolvedDigest = runtime.effects.get(resolved).plan.authority;
    pageReads.length = 0;
    const direct = operationId(await plan(reviewBindingId, { url_or_id: "page_id:42", wiki_page_title: "Direct" }));
    const directAuthority = runtime.effects.get(direct).plan.authority;
    expect(pageReads).toEqual([]);
    expect(directAuthority).toMatchObject({ targetSetDigest: (resolvedDigest as JsonObject).targetSetDigest });
    expect(directAuthority).not.toHaveProperty("aliasTargetDigests");
  }, CASE_TIMEOUT_MS);

  it("reads a bare decimal url_or_id under the Edit create-guard and sends a 404 to review", async () => {
    const planned = await plan(sourceBindingId, { url_or_id: "42", wiki_page_title: "Create 42" });
    const record = runtime.effects.get(operationId(planned));
    expect(record).toMatchObject({ state: "awaiting_approval", plan: { authorization: { kind: "review" } } });
    expect(pageReads).toEqual(["42"]);
    expect(writes).toEqual([]);
  }, CASE_TIMEOUT_MS);

  it("resolves a bare decimal url_or_id to the page id the read names", async () => {
    bareDecimalPageId = "99";
    const planned = await plan(reviewBindingId, { url_or_id: "42", wiki_page_title: "Page 99" });
    const authority = runtime.effects.get(operationId(planned)).plan.authority;
    expect(pageReads).toEqual(["42"]);
    expect(authority).toMatchObject({
      targetSetDigest: target(canvasTool("canvas_update_create_page_courses", pageRoute), { course_id: "42", url_or_id: "42" }, "99"),
    });
  }, CASE_TIMEOUT_MS);
});

describe("Canvas front page identity", () => {
  it("reads the front page once for the Edit create-guard and never for identity", async () => {
    // The front page route names no path id, so its identity stays the route target even when the
    // page read finds one. This case guards that the shared read did not change that digest.
    const mapping = canvasTool("canvas_update_create_front_page_courses", frontPageRoute);
    const request = { course_id: "42" };
    expect(stableEffectTargetIdentity(mapping, request, undefined, canvasSchool, undefined, "92"))
      .toBe(stableEffectTargetIdentity(mapping, request, undefined, canvasSchool));
  });
});

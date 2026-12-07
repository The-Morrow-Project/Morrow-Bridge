import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { WebSocket } from "ws";
import { describe, expect, it } from "vitest";
import type { BridgeCommand } from "@morrow/bridge-protocol";
import { sha256Json, type JsonObject } from "@morrow/contracts";
import { encryptCanvasRestorePreimage } from "@morrow/batch-engine";
import { parseGatewayConfig } from "../src/config.js";
import { boundedCanvasRestorePoint, connectorRestorePoint, CorrectionPreconditionError, fieldRestorePoint, GatewayRuntime } from "../src/runtime.js";
import { bridgeCatalogDigestForTests } from "./fixtures/bridge-catalog-digest.js";
import { connectBridgeTestClient } from "./fixtures/bridge-client.js";
import { assertPortListening, reserveLoopbackPort } from "./fixtures/loopback-port.js";

const desktopRoot = fileURLToPath(new URL("../../..", import.meta.url));

const fixturePath = fileURLToPath(new URL("./fixtures/fake-upstream.mjs", import.meta.url));
const KEY = randomBytes(32);

function config() {
  return parseGatewayConfig({
    schema: "morrow.upstreams.v1",
    profile: "private-full",
    upstreams: [
      {
        id: "morrow-legacy",
        label: "Morrow legacy fixture",
        kind: "mcp-stdio",
        command: process.execPath,
        args: [fixturePath],
        env: { FAKE_SOURCE: "morrow-legacy" },
        priority: 50,
        required: true,
        enabled: true,
        outputPrivacy: {
          canvas_page_get: {
            allowedFields: ["source", "course_id", "value", "page_id"],
            dataClass: "course",
            maxRecords: 10,
            maxBytes: 2_000,
            freeText: "deny",
            learnerTokens: false,
            artifactInspection: "deny",
          },
          morrow_legacy_only: {
            allowedFields: ["source", "tool", "value", "operation_id"],
            dataClass: "course",
            maxRecords: 10,
            maxBytes: 2_000,
            freeText: "deny",
            learnerTokens: false,
            artifactInspection: "deny",
          },
        },
      },
    ],
    filters: { excludePrefixes: [], excludeNames: [] },
    operationJournal: { path: ":memory:" },
    maxCatalogTools: 20,
  });
}

interface RestoreHarness {
  readonly runtime: GatewayRuntime;
  readonly broker: any;
  readonly planCalls: JsonObject[];
  readonly reads: { tool: string; args: JsonObject }[];
}

async function harness(options: {
  readonly request?: JsonObject;
  readonly restorePoint?: JsonObject;
  readonly fieldPreimage?: readonly { inputName: string; values: readonly JsonObject[] }[];
  readonly readResult?: (tool: string, args: JsonObject) => JsonObject | null;
  readonly tool?: string;
}): Promise<RestoreHarness> {
  const runtime = await GatewayRuntime.connect(config(), {
    journalPath: ":memory:",
    resultBindingEncryptionKey: KEY,
  });
  const internals = runtime as unknown as Record<string, any>;
  for (const tool of ["canvas_delete_page_courses", "canvas_revert_to_revision_courses", "canvas_update_create_page_courses", "canvas_edit_assignment"]) {
    internals.toolByPublicName.set(tool, { publicName: tool, upstreamName: tool, annotations: {} });
  }
  const request = options.request ?? { course_id: "42", url_or_id: "lesson", wiki_page_title: "Written title" };
  const broker = internals.effects;
  const record = broker.create({
    publicToolName: options.tool ?? "canvas_update_create_page_courses",
    sourceId: "canvas-connector",
    sourceToolName: "canvas_update_create_page_courses",
    catalogDigest: "a".repeat(64),
    request,
    forwardedRequest: { ...request, _morrow: { operation_id: "operation:restore-test" } },
    sourceOperationId: "operation:restore-test",
    authority: {
      profileDigest: "1".repeat(64),
      actorDigest: "2".repeat(64),
      providerPrincipalDigest: "3".repeat(64),
      connectionGeneration: 1,
      catalogDigest: "a".repeat(64),
      approvalClass: "standard",
      targetSetDigest: "4".repeat(64),
    },
  });
  broker.approve(record.operationId);
  broker.reserveDispatch(record.operationId);
  broker.settleResponse(record.operationId, { upstreamResultDigest: "a".repeat(64) });
  const readbackDigest = "b".repeat(64);
  let envelope: JsonObject | undefined;
  if (options.fieldPreimage) {
    broker.recordConnectorReadDescriptor(record.operationId, {
      readTool: "canvas_show_page_courses",
      arguments: { course_id: "42", url_or_id: "lesson" },
    });
    const settled = broker.get(record.operationId);
    envelope = encryptCanvasRestorePreimage(KEY, {
      operationId: settled.operationId,
      publicToolName: settled.publicToolName,
      sourceId: settled.sourceId,
      sourceToolName: settled.sourceToolName,
      sourceOperationId: settled.sourceOperationId,
      sourceBindingId: settled.sourceBindingId,
      targetIdentityDigest: settled.targetIdentityDigest,
      upstreamResultDigest: settled.upstreamResultDigest ?? "",
      readbackDigest,
    }, options.fieldPreimage) as unknown as JsonObject;
  }
  broker.recordReadback(record.operationId, readbackDigest, "verified", undefined, "changed", options.restorePoint, envelope);
  const planCalls: JsonObject[] = [];
  const reads: { tool: string; args: JsonObject }[] = [];
  internals.restoreSourceRead = async (tool: string, args: JsonObject) => {
    reads.push({ tool, args });
    return options.readResult ? options.readResult(tool, args) : null;
  };
  internals.prepareEffectAuthority = async () => ({ authorization: { kind: "review" }, bindingScope: undefined });
  internals.planOperationWithControls = async (
    tool: string,
    _mapping: unknown,
    supplied: { request: JsonObject },
    authorization: { kind: string },
    _scope: unknown,
    correctionOf: string,
  ) => {
    planCalls.push({ tool, request: supplied.request, authorization: authorization.kind, correctionOf });
    return { structuredContent: { operationId: "op:restored-1234", effectState: "awaiting_approval" } };
  };
  return { runtime, broker, planCalls, reads };
}

const pagePoint = {
  kind: "canvas_page_revision",
  courseId: "42",
  pageId: "lesson",
  priorRevisionId: "3",
  createdRevisionId: "4",
};

describe("restoreOperation", () => {
  it("plans a page revert under review when the latest revision is still Morrow's", async () => {
    const h = await harness({ restorePoint: pagePoint, readResult: () => ({ revision_id: "4", body: "same" }) });
    try {
      const id = h.broker.listPage({ limit: 1 }).operations[0]!.operationId;
      const planned = await h.runtime.restoreOperation(id);
      expect((planned.structuredContent as JsonObject).operationId).toBe("op:restored-1234");
      expect(h.planCalls).toHaveLength(1);
      expect(h.planCalls[0]).toMatchObject({
        tool: "canvas_revert_to_revision_courses",
        authorization: "review",
        correctionOf: id,
        request: { course_id: "42", url_or_id: "lesson", revision_id: "3" },
      });
    } finally {
      await h.runtime.close();
    }
  });

  it("refuses a page whose latest revision is not the one Morrow created", async () => {
    const h = await harness({ restorePoint: pagePoint, readResult: () => ({ revision_id: "9" }) });
    try {
      const id = h.broker.listPage({ limit: 1 }).operations[0]!.operationId;
      await expect(h.runtime.restoreOperation(id)).rejects.toMatchObject({ code: "restore_refused" });
      expect(h.planCalls).toHaveLength(0);
    } finally {
      await h.runtime.close();
    }
  });

  it("refuses a page that no longer exists in Canvas", async () => {
    const h = await harness({ restorePoint: pagePoint, readResult: () => null });
    try {
      const id = h.broker.listPage({ limit: 1 }).operations[0]!.operationId;
      await expect(h.runtime.restoreOperation(id)).rejects.toBeInstanceOf(CorrectionPreconditionError);
      expect(h.planCalls).toHaveLength(0);
    } finally {
      await h.runtime.close();
    }
  });

  it("plans the verified delete for a created object under review", async () => {
    const h = await harness({
      request: { course_id: "42", wiki_page_title: "New page" },
      restorePoint: { kind: "created_object", tool: "canvas_delete_page_courses", target: "new-page-url" },
    });
    try {
      const id = h.broker.listPage({ limit: 1 }).operations[0]!.operationId;
      const planned = await h.runtime.restoreOperation(id);
      expect((planned.structuredContent as JsonObject).operationId).toBe("op:restored-1234");
      expect(h.planCalls[0]).toMatchObject({
        tool: "canvas_delete_page_courses",
        authorization: "review",
        request: { course_id: "42", url_or_id: "new-page-url" },
      });
    } finally {
      await h.runtime.close();
    }
  });

  it("restores a field write from the saved pre-image when the item still holds Morrow's value", async () => {
    const h = await harness({
      request: { course_id: "42", url_or_id: "lesson", wiki_page_title: "Written title" },
      restorePoint: {
        kind: "fields",
        tool: "canvas_update_create_page_courses",
        target: { course_id: "42", url_or_id: "lesson" },
        fields: { wiki_page_title: sha256Json("Original title") },
      },
      fieldPreimage: [{ inputName: "wiki_page_title", values: ["Original title"] }],
      readResult: () => ({ title: "Written title", body: "<p>Current body</p>" }),
    });
    try {
      const id = h.broker.listPage({ limit: 1 }).operations[0]!.operationId;
      await h.runtime.restoreOperation(id);
      expect(h.planCalls[0]).toMatchObject({
        tool: "canvas_update_create_page_courses",
        authorization: "review",
        request: { course_id: "42", url_or_id: "lesson", wiki_page_title: "Original title" },
      });
    } finally {
      await h.runtime.close();
    }
  });

  it("refuses a field restore when a person changed the item after Morrow", async () => {
    const h = await harness({
      request: { course_id: "42", url_or_id: "lesson", wiki_page_title: "Written title" },
      restorePoint: {
        kind: "fields",
        tool: "canvas_update_create_page_courses",
        target: { course_id: "42", url_or_id: "lesson" },
        fields: { wiki_page_title: sha256Json("Original title") },
      },
      fieldPreimage: [{ inputName: "wiki_page_title", values: ["Original title"] }],
      readResult: () => ({ title: "Someone else's title", body: "<p>Current body</p>" }),
    });
    try {
      const id = h.broker.listPage({ limit: 1 }).operations[0]!.operationId;
      await expect(h.runtime.restoreOperation(id)).rejects.toMatchObject({ code: "restore_refused" });
      expect(h.planCalls).toHaveLength(0);
    } finally {
      await h.runtime.close();
    }
  });

  it("refuses a change with no restore point, such as a block editor page or one settled later by the sweep", async () => {
    const h = await harness({});
    try {
      const id = h.broker.listPage({ limit: 1 }).operations[0]!.operationId;
      expect(h.broker.get(id).restorePoint).toBeNull();
      await expect(h.runtime.restoreOperation(id)).rejects.toMatchObject({ code: "restore_not_available" });
    } finally {
      await h.runtime.close();
    }
  });

  it("judges an assignment due date at Canvas's own `due_at` field", async () => {
    const h = await harness({
      request: { course_id: "42", id: "88", assignment_due_at: "2026-09-08T17:00:00Z" },
      tool: "canvas_edit_assignment",
      restorePoint: {
        kind: "fields",
        tool: "canvas_edit_assignment",
        target: { course_id: "42", id: "88" },
        fields: { assignment_due_at: sha256Json("2026-09-01T17:00:00Z") },
      },
      fieldPreimage: [{ inputName: "assignment_due_at", values: ["2026-09-01T17:00:00Z"] }],
      readResult: () => ({ id: "88", due_at: "2026-09-08T17:00:00Z" }),
    });
    try {
      const id = h.broker.listPage({ limit: 1 }).operations[0]!.operationId;
      await h.runtime.restoreOperation(id);
      expect(h.planCalls[0]).toMatchObject({
        request: { course_id: "42", id: "88", assignment_due_at: "2026-09-01T17:00:00Z" },
      });
    } finally {
      await h.runtime.close();
    }
  });

  it("never keeps written page text in the plain restore point", async () => {
    const h = await harness({
      request: { course_id: "42", url_or_id: "lesson", wiki_page_title: "Written title", wiki_page_body: "<p>Morrow wrote this page text.</p>" },
      restorePoint: {
        kind: "fields",
        tool: "canvas_update_create_page_courses",
        target: { course_id: "42", url_or_id: "lesson" },
        fields: { wiki_page_title: sha256Json("Original title") },
      },
      fieldPreimage: [{ inputName: "wiki_page_title", values: ["Original title"] }],
      readResult: () => ({ title: "Written title", body: "<p>Morrow wrote this page text.</p>" }),
    });
    try {
      const id = h.broker.listPage({ limit: 1 }).operations[0]!.operationId;
      const point = h.broker.get(id).restorePoint as JsonObject;
      expect(JSON.stringify(point)).not.toContain("Morrow wrote this page text");
      expect((point.target as JsonObject).wiki_page_body).toBeUndefined();
    } finally {
      await h.runtime.close();
    }
  });
});

describe("bounded restore points", () => {
  it("drops a restore point larger than 8 KB instead of throwing during settle", () => {
    const point = {
      kind: "fields" as const,
      tool: "canvas_update_create_page_courses",
      target: { course_id: "42", url_or_id: "lesson" },
      fields: { wiki_page_title: "a".repeat(9000) },
    };
    expect(boundedCanvasRestorePoint(point, { ciphertext: "x" })).toEqual({});
  });

  it("keeps a small restore point and its envelope", () => {
    const point = {
      kind: "fields" as const,
      tool: "canvas_update_create_page_courses",
      target: { course_id: "42", url_or_id: "lesson" },
      fields: { wiki_page_title: sha256Json("Original title") },
    };
    expect(boundedCanvasRestorePoint(point, { ciphertext: "x" })).toEqual({
      restorePoint: point,
      restoreBindingEnvelope: { ciphertext: "x" },
    });
  });

  it("settles a route write with an oversize pre-image and stores no restore point", async () => {
    const runtime = await GatewayRuntime.connect(config(), {
      journalPath: ":memory:",
      resultBindingEncryptionKey: KEY,
    });
    const internals = runtime as unknown as Record<string, any>;
    const request = { course_id: "42", name: "Written name", big_text: "x".repeat(9000) };
    const mapping = {
      publicName: "route_write_tool",
      upstreamId: "route-source",
      upstreamName: "route_write_tool",
      annotations: { readOnlyHint: false },
    };
    internals.toolByPublicName.set(mapping.publicName, mapping);
    const reviewTool = {
      publicName: "review_tool",
      upstreamName: "review_tool",
      annotations: { readOnlyHint: true },
      inputSchema: { properties: { course_id: {} } },
    };
    const policy = {
      schema: "morrow.route-readback-policy.v1",
      source: mapping.upstreamId,
      tool: mapping.publicName,
      sourceTool: mapping.upstreamName,
      reviewTool: reviewTool.publicName,
      reviewSourceTool: reviewTool.upstreamName,
      comparator: "exact-requested-fields",
      requestDigest: sha256Json(request),
    };
    const broker = internals.effects;
    const record = broker.create({
      publicToolName: mapping.publicName,
      sourceId: "route-source",
      sourceToolName: mapping.upstreamName,
      catalogDigest: "a".repeat(64),
      request,
      forwardedRequest: { ...request, _morrow: { operation_id: "operation:route-oversize" } },
      sourceOperationId: "operation:route-oversize",
      readback: { tool: "morrow_route_embedded_readback", arguments: policy, expectedDigest: sha256Json(policy) },
      authority: {
        profileDigest: "1".repeat(64),
        actorDigest: "2".repeat(64),
        providerPrincipalDigest: "3".repeat(64),
        connectionGeneration: 1,
        catalogDigest: "a".repeat(64),
        approvalClass: "standard",
        targetSetDigest: "4".repeat(64),
      },
    });
    broker.approve(record.operationId);
    broker.reserveDispatch(record.operationId);
    broker.settleResponse(record.operationId, { upstreamResultDigest: "a".repeat(64) });
    internals.routeReviewTool = () => reviewTool;
    internals.resolveResultArtifact = (value: unknown) => value;
    internals.callSourceOwned = async () => ({
      isError: false,
      structuredContent: { course_id: "42", name: "Written name", big_text: "x".repeat(9000) },
    });
    internals.dispatchPreImages.set(record.operationId, { big_text: ["y".repeat(9000)] });
    try {
      await internals.routeReadbackVerification(broker.get(record.operationId));
      const settled = broker.get(record.operationId);
      expect(settled.verificationStatus).toBe("verified");
      expect(settled.restorePoint).toBeNull();
    } finally {
      await runtime.close();
    }
  });
});

describe("connectorRestorePoint", () => {
  const mapping = (publicName: string) => ({ publicName, upstreamName: publicName, annotations: {} }) as never;
  const artifact = (data: JsonObject): JsonObject => ({
    structuredContent: { schema: "morrow.canvas-connector.result.v1", ok: true, result: { ok: true, data } },
  });
  const revisionVerification = {
    schema: "morrow.browser-verification.v1",
    status: "verified",
    strategy: "lossless-page-revision",
    priorRevisionId: "3",
    createdRevisionId: "4",
  };

  it("keeps a page revision point from the request identity", () => {
    expect(connectorRestorePoint(
      mapping("canvas_update_create_page_courses"),
      { course_id: "42", url_or_id: "lesson" },
      artifact({}),
      revisionVerification,
    )).toEqual({ kind: "canvas_page_revision", courseId: "42", pageId: "lesson", priorRevisionId: "3", createdRevisionId: "4" });
  });

  it("names the front page by its returned url, then by Canvas's front-page slug", () => {
    expect(connectorRestorePoint(
      mapping("canvas_update_create_front_page_courses"),
      { course_id: "42" },
      artifact({ url: "welcome" }),
      revisionVerification,
    )).toMatchObject({ kind: "canvas_page_revision", pageId: "welcome" });
    expect(connectorRestorePoint(
      mapping("canvas_update_create_front_page_courses"),
      { course_id: "42" },
      artifact({}),
      revisionVerification,
    )).toMatchObject({ kind: "canvas_page_revision", pageId: "front-page" });
  });

  it("keeps a created-object point from the verified result", () => {
    expect(connectorRestorePoint(
      mapping("canvas_create_page_courses"),
      { course_id: "42" },
      artifact({ url: "new-page" }),
      { status: "verified", strategy: "created-resource" },
    )).toEqual({ kind: "created_object", tool: "canvas_delete_page_courses", target: "new-page" });
  });
});

describe("fieldRestorePoint", () => {
  it("strips _morrow controls and written text fields from restore_point_json target", () => {
    const built = fieldRestorePoint(
      "canvas_update_create_page_courses",
      {
        course_id: "42",
        url_or_id: "lesson",
        wiki_page_title: "Updated title",
        wiki_page_body: "<p>Private page prose must never be stored in target.</p>",
        morrow_canvas_content_guard: { kind: "page_text" },
        expected_digest: "deadbeef",
        _morrow: { source_binding_id: "canvas:live-42", operation_id: "operation:orig-1" },
      },
      [{ inputName: "wiki_page_title", values: ["Original title"] }],
    );
    expect(built).toBeDefined();
    expect(built!.restorePoint).toEqual({
      kind: "fields",
      tool: "canvas_update_create_page_courses",
      target: { course_id: "42", url_or_id: "lesson" },
      fields: { wiki_page_title: sha256Json("Original title") },
    });
    expect((built!.restorePoint as { target: JsonObject }).target).toEqual({ course_id: "42", url_or_id: "lesson" });
    expect(JSON.stringify(built!.restorePoint)).not.toContain("_morrow");
    expect(JSON.stringify(built!.restorePoint)).not.toContain("operation:orig-1");
    expect(JSON.stringify(built!.restorePoint)).not.toContain("Private page prose");
    expect(JSON.stringify(built!.restorePoint)).not.toContain("morrow_canvas_content_guard");
    expect(JSON.stringify(built!.restorePoint)).not.toContain("expected_digest");
  });
});

describe("live restore planning without stubs", () => {
  it("plans real page revision (and restore of a restore), field restore, created-object delete, and drops >8 KB connector pre-images", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-live-restore-"));
    const port = await reserveLoopbackPort();
    const token = "gateway-restore-secret-".repeat(3);
    const extensionId = "a".repeat(32);
    const sourceBindingId = "canvas:live-restore-42";
    const runtimeConfig = parseGatewayConfig({
      schema: "morrow.upstreams.v1",
      profile: "private-full",
      upstreams: [{
        id: "canvas-session",
        label: "Morrow Canvas Connector",
        kind: "mcp-stdio",
        command: process.execPath,
        args: [resolve(desktopRoot, "packages/canvas-connector-mcp/dist/index.js")],
        cwd: desktopRoot,
        env: {
          MORROW_CANVAS_CATALOG_PATH: resolve(desktopRoot, "artifacts/canvas-api/canvas-api-catalog.json"),
          MORROW_CANVAS_CONNECTOR_STATE: join(directory, "connector.json"),
          MORROW_CANVAS_CONNECTOR_PORT: String(port),
          MORROW_CANVAS_CONNECTOR_TOKEN: token,
          MORROW_CANVAS_CONNECTOR_EXTENSION_IDS: extensionId,
        },
        sourceDisposition: "adapted_owned",
        outputPrivacy: {},
        outputPrivacyDefault: {
          allowedFields: [],
          fieldPolicy: "scrub-sensitive",
          dataClass: "learner",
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
      privacy: {
        canvasOrigin: "browser-session",
        account: "local",
        principal: "local",
        learnerVaultPath: join(directory, "vault.json"),
      },
      maxCatalogTools: 2_000,
    });

    let runtime: GatewayRuntime | undefined;
    let socket: WebSocket | undefined;
    let latestRevision: JsonObject = { revision_id: 4, body: "<p>Morrow edit</p>" };
    let preimageMode: "assignment" | "assignment_table" | "oversize" | "none" = "none";
    let liveTableDescription = "<table><tr><td>Before</td></tr></table>";
    const preimageRequests: string[] = [];

    try {
      runtime = await GatewayRuntime.connect(runtimeConfig, {
        journalPath: join(directory, "gateway.sqlite3"),
        resultBindingEncryptionKey: KEY,
      });
      await assertPortListening(port);
      const catalogDigest = bridgeCatalogDigestForTests(desktopRoot);
      const bridge = await connectBridgeTestClient({
        port,
        token,
        extensionId,
        catalogDigest,
        restorePreimage: false,
        bindings: [{
          sourceBindingId,
          provider: "canvas",
          courseId: "42",
          origin: "https://school.instructure.com",
          principalFingerprint: "c".repeat(64),
          sessionGeneration: 1,
          catalogDigest,
          runtimeVerified: true,
        }],
      });
      bridge.onCommand((command: BridgeCommand) => {
          if (command.kind === "edit_policy_options_get") {
            bridge.respond(command, {
              schema: "morrow.bridge.edit-options.v1",
              sourceBindingId: command.sourceBindingId,
              provider: "canvas",
              catalogDigest,
              policyRevision: 1,
              runtimeVerified: true,
              options: [],
              editPermission: {
                schema: "morrow.bridge.edit-permission.v1",
                revision: 1,
                scopeDigest: "d".repeat(64),
                catalogDigest,
                sourceBindingId: command.sourceBindingId,
                enabledCategories: [],
                rules: [],
              },
            });
            return;
          }
          if (command.kind === "ui_state") {
            bridge.respond(command, {});
            return;
          }
          if (command.kind === "restore_preimage_get") {
            preimageRequests.push(command.operationId || "");
            if (command.arguments?.clear === true) {
              bridge.respond(command, { schema: "morrow.bridge.restore-preimage.v1", found: false });
              return;
            }
            if (preimageMode === "assignment") {
              bridge.respond(command, {
                schema: "morrow.bridge.restore-preimage.v1",
                found: true,
                entries: [{ inputName: "assignment_due_at", values: ["2026-09-01T17:00:00Z"] }],
              });
              return;
            }
            if (preimageMode === "assignment_table") {
              bridge.respond(command, {
                schema: "morrow.bridge.restore-preimage.v1",
                found: true,
                entries: [{ inputName: "assignment_description", values: ["<table><tr><td>Before</td></tr></table>"] }],
              });
              return;
            }
            if (preimageMode === "oversize") {
              bridge.respond(command, {
                schema: "morrow.bridge.restore-preimage.v1",
                found: true,
                entries: [{ inputName: "assignment_description", values: ["x".repeat(9_000)] }],
              });
              return;
            }
            bridge.respond(command, { schema: "morrow.bridge.restore-preimage.v1", found: false });
            return;
          }
          if (command.kind === "invoke_read") {
            if (command.toolName === "canvas_list_users_in_course_users") {
              bridge.respond(command, {
                schema: "morrow.canvas-browser-result.v1",
                ok: true,
                sent: true,
                status: 200,
                data: [{ id: "student-42", name: "Jane Doe", email: "jane@example.edu" }],
              });
              return;
            }
            if (command.toolName === "canvas_show_revision_courses_latest") {
              bridge.respond(command, {
                schema: "morrow.canvas-browser-result.v1",
                ok: true,
                sent: true,
                status: 200,
                data: latestRevision,
              });
              return;
            }
            if (command.toolName === "canvas_get_single_assignment") {
              bridge.respond(command, {
                schema: "morrow.canvas-browser-result.v1",
                ok: true,
                sent: true,
                status: 200,
                data: preimageMode === "assignment_table"
                  ? { id: 88, description: liveTableDescription, name: "Updated assignment name" }
                  : { id: 88, due_at: "2026-09-08T17:00:00Z", name: "Updated assignment name" },
              });
              return;
            }
            if (command.toolName === "canvas_show_page_courses") {
              const isNewLivePage = command.arguments?.url_or_id === "new-live-page";
              bridge.respond(command, {
                schema: "morrow.canvas-browser-result.v1",
                ok: true,
                sent: true,
                status: 200,
                data: isNewLivePage
                  ? { page_id: "99", url: "new-live-page", title: "New live page", body: "" }
                  : { page_id: "5", url: "lesson", title: "Original", body: "<p>Original</p>" },
              });
              return;
            }
            bridge.respond(command, {
              schema: "morrow.canvas-browser-result.v1",
              ok: true,
              sent: true,
              status: 200,
              data: [],
            });
            return;
          }
          if (command.kind === "invoke_write") {
            if (command.toolName === "canvas_update_create_page_courses") {
              bridge.respond(command, {
                schema: "morrow.canvas-browser-result.v1",
                ok: true,
                sent: true,
                status: 200,
                data: { page_id: "5", url: "lesson" },
                verification: {
                  schema: "morrow.browser-verification.v1",
                  status: "verified",
                  strategy: "lossless-page-revision",
                  priorRevisionId: "3",
                  createdRevisionId: "4",
                },
              });
              return;
            }
            if (command.toolName === "canvas_revert_to_revision_courses") {
              latestRevision = { revision_id: 5, body: "<p>Original</p>" };
              bridge.respond(command, {
                schema: "morrow.canvas-browser-result.v1",
                ok: true,
                sent: true,
                status: 200,
                data: { revision_id: 5, body: "<p>Original</p>" },
                verification: {
                  schema: "morrow.browser-verification.v1",
                  status: "verified",
                  strategy: "lossless-page-revision",
                  priorRevisionId: "4",
                  createdRevisionId: "5",
                },
              });
              return;
            }
            if (command.toolName === "canvas_create_page_courses") {
              bridge.respond(command, {
                schema: "morrow.canvas-browser-result.v1",
                ok: true,
                sent: true,
                status: 200,
                data: { page_id: "99", url: "new-live-page" },
                verification: {
                  schema: "morrow.browser-verification.v1",
                  status: "verified",
                  strategy: "created-resource",
                },
              });
              return;
            }
            if (preimageMode === "assignment_table") {
              liveTableDescription = "<p>After</p>";
              bridge.respond(command, {
                schema: "morrow.canvas-browser-result.v1",
                ok: true,
                sent: true,
                status: 200,
                data: { id: 88, description: "<p>After</p>" },
                verification: {
                  schema: "morrow.browser-verification.v1",
                  status: "verified",
                  strategy: "updated-resource",
                },
              });
              return;
            }
            bridge.respond(command, {
              schema: "morrow.canvas-browser-result.v1",
              ok: true,
              sent: true,
              status: 200,
              data: { id: 88, due_at: "2026-09-08T17:00:00Z" },
              verification: {
                schema: "morrow.browser-verification.v1",
                status: "verified",
                strategy: "updated-resource",
              },
            });
            return;
          }
          bridge.respond(command, {});
      });
      socket = bridge.socket;

      const internals = runtime as unknown as Record<string, any>;

      // 1. Page revision restore and restore of a restore through real planOperationWithControls.
      const pagePlan = await runtime.planOperationWithCurrentEditPermission("canvas_update_create_page_courses", {
        course_id: "42",
        url_or_id: "lesson",
        wiki_page_title: "Updated title",
        _morrow: { source_binding_id: sourceBindingId },
      });
      const pageWriteId = String((pagePlan.structuredContent as { operationId: string }).operationId);
      runtime.approveOperation(pageWriteId);
      await runtime.dispatchOperation(pageWriteId);
      const originalWrite = internals.effects.get(pageWriteId);
      expect(originalWrite.restorePoint).toEqual({
        kind: "canvas_page_revision",
        courseId: "42",
        pageId: "lesson",
        priorRevisionId: "3",
        createdRevisionId: "4",
      });

      const firstRestore = await runtime.restoreOperation(pageWriteId);
      const firstRestoreId = String((firstRestore.structuredContent as JsonObject).operationId);
      const firstRestoreRecord = internals.effects.get(firstRestoreId);
      expect(firstRestoreRecord.state).toBe("awaiting_approval");
      expect(firstRestoreRecord.correctionOf).toBe(pageWriteId);
      expect(firstRestoreRecord.sourceOperationId).not.toBe(originalWrite.sourceOperationId);
      expect(firstRestoreRecord.plan.arguments).toMatchObject({
        course_id: "42",
        url_or_id: "lesson",
        revision_id: "3",
        _morrow: { source_binding_id: sourceBindingId },
      });

      // Dispatching that restore records rev 4 as priorRevisionId so a second restore returns to rev 4.
      runtime.approveOperation(firstRestoreId);
      await runtime.dispatchOperation(firstRestoreId);
      expect(internals.effects.get(firstRestoreId).restorePoint).toEqual({
        kind: "canvas_page_revision",
        courseId: "42",
        pageId: "lesson",
        priorRevisionId: "4",
        createdRevisionId: "5",
      });
      const secondRestore = await runtime.restoreOperation(firstRestoreId);
      const secondRestoreId = String((secondRestore.structuredContent as JsonObject).operationId);
      expect(internals.effects.get(secondRestoreId).plan.arguments).toMatchObject({
        course_id: "42",
        url_or_id: "lesson",
        revision_id: "4",
        _morrow: { source_binding_id: sourceBindingId },
      });

      // 2. Field restore with real fetchConnectorRestorePreimage and Canvas API response shape.
      preimageMode = "assignment";
      const assignPlan = await runtime.planOperationWithCurrentEditPermission("canvas_edit_assignment", {
        course_id: "42",
        id: "88",
        assignment_due_at: "2026-09-08T17:00:00Z",
        assignment_name: "Updated assignment name",
        _morrow: { source_binding_id: sourceBindingId },
      });
      const assignWriteId = String((assignPlan.structuredContent as { operationId: string }).operationId);
      runtime.approveOperation(assignWriteId);
      await runtime.dispatchOperation(assignWriteId);
      const assignWrite = internals.effects.get(assignWriteId);
      expect(preimageRequests.length).toBeGreaterThanOrEqual(1);
      expect(assignWrite.restorePoint).toEqual({
        kind: "fields",
        tool: "canvas_edit_assignment",
        target: { course_id: "42", id: "88" },
        fields: { assignment_due_at: sha256Json("2026-09-01T17:00:00Z") },
      });
      expect(JSON.stringify(assignWrite.restorePoint)).not.toContain("_morrow");
      expect(JSON.stringify(assignWrite.restorePoint)).not.toContain("Updated assignment name");

      const assignRestore = await runtime.restoreOperation(assignWriteId);
      const assignRestoreId = String((assignRestore.structuredContent as JsonObject).operationId);
      const assignRestoreRecord = internals.effects.get(assignRestoreId);
      expect(assignRestoreRecord.state).toBe("awaiting_approval");
      expect(assignRestoreRecord.sourceOperationId).not.toBe(assignWrite.sourceOperationId);
      expect(assignRestoreRecord.plan.arguments).toMatchObject({
        course_id: "42",
        id: "88",
        assignment_due_at: "2026-09-01T17:00:00Z",
        _morrow: { source_binding_id: sourceBindingId },
      });

      // 3. Created object delete through real planOperationWithControls.
      preimageMode = "none";
      const createPlan = await runtime.planOperationWithCurrentEditPermission("canvas_create_page_courses", {
        course_id: "42",
        wiki_page_title: "New live page",
        _morrow: { source_binding_id: sourceBindingId },
      });
      const createWriteId = String((createPlan.structuredContent as { operationId: string }).operationId);
      runtime.approveOperation(createWriteId);
      await runtime.dispatchOperation(createWriteId);
      const createWrite = internals.effects.get(createWriteId);
      expect(createWrite.restorePoint).toEqual({
        kind: "created_object",
        tool: "canvas_delete_page_courses",
        target: "new-live-page",
      });
      const createRestore = await runtime.restoreOperation(createWriteId);
      const createRestoreId = String((createRestore.structuredContent as JsonObject).operationId);
      const createRestoreRecord = internals.effects.get(createRestoreId);
      expect(createRestoreRecord.state).toBe("awaiting_approval");
      expect(createRestoreRecord.sourceOperationId).not.toBe(createWrite.sourceOperationId);
      expect(createRestoreRecord.plan.arguments).toMatchObject({
        course_id: "42",
        url_or_id: "new-live-page",
        _morrow: { source_binding_id: sourceBindingId },
      });

      // 4. Oversize connector pre-image settles verified without throwing or storing a restore point.
      preimageMode = "oversize";
      const oversizePlan = await runtime.planOperationWithCurrentEditPermission("canvas_edit_assignment", {
        course_id: "42",
        id: "88",
        assignment_name: "Updated large title",
        _morrow: { source_binding_id: sourceBindingId },
      });
      const oversizeId = String((oversizePlan.structuredContent as { operationId: string }).operationId);
      runtime.approveOperation(oversizeId);
      await runtime.dispatchOperation(oversizeId);
      const oversizeRecord = internals.effects.get(oversizeId);
      expect(oversizeRecord.state).toBe("verified");
      expect(oversizeRecord.restorePoint).toBeNull();

      // 5. Field restore of a body with an uncaptioned table never adds captions.
      preimageMode = "assignment_table";
      liveTableDescription = "<table><tr><td>Before</td></tr></table>";
      const tablePlan = await runtime.planOperationWithCurrentEditPermission("canvas_edit_assignment", {
        course_id: "42",
        id: "88",
        assignment_description: "<p>After</p>",
        _morrow: { source_binding_id: sourceBindingId },
      });
      const tableWriteId = String((tablePlan.structuredContent as { operationId: string }).operationId);
      runtime.approveOperation(tableWriteId);
      await runtime.dispatchOperation(tableWriteId);
      const tableRestore = await runtime.restoreOperation(tableWriteId);
      const tableRestoreId = String((tableRestore.structuredContent as JsonObject).operationId);
      const tableRestoreRecord = internals.effects.get(tableRestoreId);
      expect(tableRestoreRecord.plan.arguments).toMatchObject({
        course_id: "42",
        id: "88",
        assignment_description: "<table><tr><td>Before</td></tr></table>",
        _morrow: { source_binding_id: sourceBindingId },
      });
      expect(String(tableRestoreRecord.plan.arguments.assignment_description)).not.toContain("<caption");
      expect(typeof (tableRestoreRecord.plan.arguments._morrow as JsonObject).expected_body_sha256).toBe("string");
    } finally {
      socket?.close();
      await runtime?.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 25_000);
});

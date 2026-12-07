import { once } from "node:events";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { WebSocket } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { fromJsonSchema } from "@modelcontextprotocol/server";
import { augmentBridgeInputSchema, BRIDGE_PROTOCOL_VERSION, BRIDGE_SCHEMAS, bridgeAuthenticationProofPayload, parseBridgeJson, serializeBridgeMessage, type BridgeBinding, type BridgeCommand } from "@morrow/bridge-protocol";
import { BridgeRequestCancelledError } from "@morrow/bridge-loopback";
import type { CanvasConnectorConfig } from "../src/config.js";
import {
  CanvasConnectorRuntime,
  ITEM_BANK_GUARD_FIELDS,
  PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION,
  PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL,
} from "../src/runtime.js";
// The guard field list the connector checks at its boundary is the extension's list. A change to
// one without the other would let a differently shaped guard through here and be refused later.
import { ITEM_BANK_GUARD_FIELDS as EXTENSION_ITEM_BANK_GUARD_FIELDS } from "../../../connector/extension/src/item-bank-guard.js";

const token = "connector-secret-".repeat(4);
const extensionId = "a".repeat(32);
const runtimes: CanvasConnectorRuntime[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.close();
  for (const runtime of runtimes.splice(0)) await runtime.close();
});

async function start(bindings: readonly BridgeBinding[] = [{
  sourceBindingId: "canvas:test-account",
  provider: "canvas",
  origin: "https://school.instructure.com",
  principalFingerprint: "b".repeat(64),
  courseId: "42",
  sessionGeneration: 1,
  runtimeVerified: true,
}], runtimeRevision = "1.0.0-rc.0"): Promise<CanvasConnectorRuntime> {
  const config: CanvasConnectorConfig = {
    statePath: ":memory:",
    catalogPath: resolve("../../artifacts/canvas-api/canvas-api-catalog.json"),
    token,
    port: 0,
    runtimeRevision,
    extensionVersion: null,
    allowedExtensionIds: [extensionId],
    approveExtensionId: async () => undefined,
  };
  const runtime = await CanvasConnectorRuntime.start(config);
  runtimes.push(runtime);
  const address = runtime.bridge.health();
  const socket = new WebSocket(`ws://${address.host}:${address.port}${address.path}`, { origin: `chrome-extension://${extensionId}` });
  sockets.push(socket);
  await once(socket, "open");
  const authentication = {
    schema: BRIDGE_SCHEMAS.authenticate,
    protocolVersion: BRIDGE_PROTOCOL_VERSION,
    clientNonce: randomBytes(32).toString("hex"),
    extensionId,
    runtimeRevision,
    catalogDigest: runtime.catalogDigest,
    sentAt: Date.now(),
  } as const;
  socket.send(serializeBridgeMessage(authentication));
  const [challengeRaw] = await once(socket, "message");
  const challenge = parseBridgeJson(challengeRaw.toString()) as { serverNonce: string };
  socket.send(serializeBridgeMessage({
    schema: BRIDGE_SCHEMAS.hello,
    protocolVersion: BRIDGE_PROTOCOL_VERSION,
    clientNonce: authentication.clientNonce,
    serverNonce: challenge.serverNonce,
    clientProof: createHmac("sha256", token)
      .update(bridgeAuthenticationProofPayload("client", authentication, challenge.serverNonce), "utf8")
      .digest("hex"),
    extensionId,
    runtimeRevision,
    catalogDigest: runtime.catalogDigest,
    bindings,
    sentAt: Date.now(),
  }));
  await once(socket, "message");
  return runtime;
}

function respond(socket: WebSocket, onCommand: (command: BridgeCommand) => void): void {
  socket.on("message", (raw) => {
    const value = parseBridgeJson(raw.toString()) as { schema?: string };
    if (value.schema !== BRIDGE_SCHEMAS.command) return;
    const command = value as BridgeCommand;
    onCommand(command);
    socket.send(serializeBridgeMessage({
      schema: BRIDGE_SCHEMAS.result,
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      requestId: command.requestId,
      operationId: command.operationId,
      generation: command.generation,
      ok: true,
      result: { ok: true, status: 200, data: { id: "42" } },
      completedAt: Date.now(),
    }));
  });
}

it("returns a structured not-sent result for an unavailable operation without contacting the Bridge", async () => {
  const runtime = await start();
  let commands = 0;
  respond(sockets.at(-1)!, () => { commands += 1; });
  for (const name of ["canvas_no_such_operation", "untrusted\noperation"]) {
    const result = await runtime.call(name, {});
    expect(result).toMatchObject({ ok: false, resultState: "not_sent", problem: { code: "operation_unavailable" } });
    expect(JSON.stringify(result)).not.toContain(name);
  }
  expect(commands).toBe(0);
});

function privateAttachment() {
  const bytes = Buffer.from("private Moodle resource\n", "utf8");
  return {
    schema: "morrow.private-file-attachment.v1",
    handle: "file:resource-attachment-42",
    manifest: {
      filename: "week-1.txt",
      size_bytes: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    },
    bytes_base64: bytes.toString("base64"),
  };
}

function canvasPrivateAttachment() {
  const bytes = Buffer.from("private Canvas course material\n", "utf8");
  return {
    schema: "morrow.private-file-attachment.v1" as const,
    handle: "file:canvas-course-material-42",
    manifest: {
      filename: "week-1.txt",
      size_bytes: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    },
    content_type: "text/plain",
    bytes_base64: bytes.toString("base64"),
  };
}

describe("CanvasConnectorRuntime", () => {
  it("relays only the strict protected Private chat result over a local Bridge command", async () => {
    const runtime = await start();
    const socket = sockets.at(-1)!;
    socket.on("message", (raw) => {
      const value = parseBridgeJson(raw.toString()) as { schema?: string };
      if (value.schema !== BRIDGE_SCHEMAS.command) return;
      const command = value as BridgeCommand;
      expect(command.kind).toBe("private_chat_exchange");
      expect(command.toolName).toBeUndefined();
      expect(command.arguments).toEqual({
        schema: "morrow.private-chat.exchange.v1",
        action: "listen",
        sessionId: "session:private-chat-1",
        assistantName: "Codex",
      });
      socket.send(serializeBridgeMessage({
        schema: BRIDGE_SCHEMAS.result,
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        requestId: command.requestId,
        operationId: command.operationId,
        generation: command.generation,
        ok: true,
        result: {
          schema: "morrow.private-chat.exchange.v1",
          status: "message",
          sessionId: "session:private-chat-1",
          sourceBindingId: "canvas:test-account",
          courseId: "42",
          protectedText: "Review Student A1.",
        },
        completedAt: Date.now(),
      }));
    });
    await expect(runtime.privateChatExchange({
      schema: "morrow.private-chat.exchange.v1",
      action: "listen",
      sessionId: "session:private-chat-1",
      assistantName: "Codex",
    })).resolves.toMatchObject({ status: "message", protectedText: "Review Student A1." });
  });

  it("cancels the exact Private Chat Bridge wait when the MCP request aborts", async () => {
    const runtime = await start([]);
    const socket = sockets.at(-1)!;
    const controller = new AbortController();
    let command: BridgeCommand | undefined;
    let resolveCancellation!: (value: Record<string, unknown>) => void;
    const cancellation = new Promise<Record<string, unknown>>((resolve) => {
      resolveCancellation = resolve;
    });
    socket.on("message", (raw) => {
      const message = parseBridgeJson(raw.toString()) as Record<string, unknown>;
      if (message.schema === BRIDGE_SCHEMAS.command) command = message as unknown as BridgeCommand;
      if (message.schema === BRIDGE_SCHEMAS.cancel) resolveCancellation(message);
    });
    const result = runtime.privateChatExchange({
      schema: "morrow.private-chat.exchange.v1",
      action: "listen",
      sessionId: "session:private-chat-cancel",
      assistantName: "Codex",
    }, controller.signal);
    while (!command) await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();

    await expect(result).resolves.toMatchObject({
      status: "error",
      problem: { code: "bridge_request_cancelled" },
    });
    await expect(cancellation).resolves.toMatchObject({
      requestId: command.requestId,
      operationId: command.operationId,
      generation: command.generation,
    });
    expect(runtime.bridge.health().pendingCount).toBe(0);
  });

  it("routes private Bridge maintenance outside the course catalog", async () => {
    const runtime = await start([]);
    const socket = sockets.at(-1)!;
    socket.on("message", (raw) => {
      const value = parseBridgeJson(raw.toString()) as { schema?: string };
      if (value.schema !== BRIDGE_SCHEMAS.command) return;
      const command = value as BridgeCommand;
      expect(command.kind).toBe("bridge_maintenance");
      expect(command.maintenance).toEqual({ action: "readback" });
      expect(command.toolName).toBeUndefined();
      socket.send(serializeBridgeMessage({
        schema: BRIDGE_SCHEMAS.result,
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        requestId: command.requestId,
        operationId: command.operationId,
        generation: command.generation,
        ok: true,
        result: {
          schema: "morrow.bridge.update-readback.v1",
          extensionId,
          manifestVersion: "1.0.2",
          installType: "development",
          activeFolderProof: { schema: "morrow.bridge.active-folder-proof.v1" },
        },
        completedAt: Date.now(),
      }));
    });
    await expect(runtime.bridgeMaintenance({ action: "readback" })).resolves.toMatchObject({
      schema: "morrow.bridge.update-readback.v1",
      installType: "development",
    });
    await expect(runtime.bridgeMaintenance({ action: "resume", quiesceEpoch: "short", fileLayerRestored: true } as never))
      .resolves.toMatchObject({ ok: false, problem: { code: "bridge_maintenance_control_invalid" } });
  });

  it("sends the present review list to the Bridge popup with no course binding (D1b)", async () => {
    const runtime = await start([]);
    const socket = sockets.at(-1)!;
    socket.on("message", (raw) => {
      const value = parseBridgeJson(raw.toString()) as { schema?: string };
      if (value.schema !== BRIDGE_SCHEMAS.command) return;
      const command = value as BridgeCommand;
      expect(command.kind).toBe("ui_state");
      expect(command.toolName).toBeUndefined();
      expect(command.sourceBindingId).toBeUndefined();
      expect(command.uiState).toEqual({
        reviews: [{ url: "http://127.0.0.1:44200/operations/operation-42", label: "Review: Update syllabus in Intro to Biology" }],
      });
      socket.send(serializeBridgeMessage({
        schema: BRIDGE_SCHEMAS.result,
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        requestId: command.requestId,
        operationId: command.operationId,
        generation: command.generation,
        ok: true,
        result: { schema: "morrow.bridge.ui-state-set.v1" },
        completedAt: Date.now(),
      }));
    });
    await expect(runtime.uiState({
      reviews: [{ url: "http://127.0.0.1:44200/operations/operation-42", label: "Review: Update syllabus in Intro to Biology" }],
    })).resolves.toMatchObject({
      schema: "morrow.browser-ui-state.v1",
      ok: true,
      reviews: [{ url: "http://127.0.0.1:44200/operations/operation-42", label: "Review: Update syllabus in Intro to Biology" }],
      result: { schema: "morrow.bridge.ui-state-set.v1" },
    });
    await expect(runtime.uiState({ reviews: [{ url: "not-a-url", label: "Review" }] } as never))
      .resolves.toMatchObject({ ok: false, problem: { code: "ui_state_invalid" } });
  });

  it("hands the approval key to the Bridge and never echoes it back to the caller", async () => {
    const runtime = await start([]);
    const socket = sockets.at(-1)!;
    const presence = { origin: "http://127.0.0.1:44200", key: "p".repeat(43) };
    const sent: unknown[] = [];
    socket.on("message", (raw) => {
      const value = parseBridgeJson(raw.toString()) as { schema?: string };
      if (value.schema !== BRIDGE_SCHEMAS.command) return;
      const command = value as BridgeCommand;
      sent.push(command.uiState);
      socket.send(serializeBridgeMessage({
        schema: BRIDGE_SCHEMAS.result,
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        requestId: command.requestId,
        operationId: command.operationId,
        generation: command.generation,
        ok: true,
        result: { schema: "morrow.bridge.ui-state-set.v1" },
        completedAt: Date.now(),
      }));
    });
    const result = await runtime.uiState({ reviews: [], presence });
    expect(sent).toEqual([{ reviews: [], presence }]);
    expect(result).toMatchObject({ ok: true, reviews: [] });
    expect(JSON.stringify(result)).not.toContain(presence.key);
  });

  it("reads individual Edit options only for one exact current browser binding", async () => {
    const runtime = await start();
    const socket = sockets.at(-1)!;
    socket.on("message", (raw) => {
      const value = parseBridgeJson(raw.toString()) as { schema?: string };
      if (value.schema !== BRIDGE_SCHEMAS.command) return;
      const command = value as BridgeCommand;
      expect(command.kind).toBe("edit_policy_options_get");
      expect(command.sourceBindingId).toBe("canvas:test-account");
      socket.send(serializeBridgeMessage({
        schema: BRIDGE_SCHEMAS.result,
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        requestId: command.requestId,
        operationId: command.operationId,
        generation: command.generation,
        ok: true,
        result: {
          schema: "morrow.bridge.edit-options.v1",
          sourceBindingId: "canvas:test-account",
          provider: "canvas",
          catalogDigest: runtime.catalogDigest,
          policyRevision: 0,
          runtimeVerified: true,
          options: [{ id: "canvas_assignment_due_date", group: "Focused Canvas repairs", label: "Change Canvas Assignment due date only", description: "Change one due date.", availability: "edit" }],
        },
        completedAt: Date.now(),
      }));
    });
    await expect(runtime.editOptions("canvas:test-account")).resolves.toMatchObject({
      schema: "morrow.bridge.edit-options.v1",
      sourceBindingId: "canvas:test-account",
      options: [{ id: "canvas_assignment_due_date", availability: "edit" }],
    });
    await expect(runtime.editOptions("missing-binding")).rejects.toThrow("course connection");
  });

  it("routes and privacy-projects one private Moodle enrolment candidate read outside every catalog", async () => {
    const courseId = "9007199254740993";
    const adjacentCourseId = "9007199254740992";
    const sourceBindingId = `moodle:course-${courseId}`;
    const runtime = await start([{
      sourceBindingId,
      provider: "moodle",
      origin: "https://school.example.edu",
      siteUrl: "https://school.example.edu/moodle",
      courseId,
      principalFingerprint: "b".repeat(64),
      sessionGeneration: 1,
      runtimeVerified: true,
    }]);
    expect(runtime.operations.has(PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL)).toBe(false);
    expect(runtime.moodleCatalog.operations.some((entry) => entry.toolName === PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL)).toBe(false);
    const socket = sockets.at(-1)!;
    let commands = 0;
    let invalidResult = false;
    let resultCourseId = courseId;
    socket.on("message", (raw) => {
      const value = parseBridgeJson(raw.toString()) as { schema?: string };
      if (value.schema !== BRIDGE_SCHEMAS.command) return;
      const command = value as BridgeCommand;
      commands += 1;
      expect(command.kind).toBe("invoke_read");
      expect(command.toolName).toBe(PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL);
      expect(command.operationKey).toBe(PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION);
      expect(command.sourceBindingId).toBe(sourceBindingId);
      expect(command.arguments).toEqual({ course_id: courseId, query: "Mary Jackson" });
      expect(command.outerGrant).toBeUndefined();
      socket.send(serializeBridgeMessage({
        schema: BRIDGE_SCHEMAS.result,
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        requestId: command.requestId,
        operationId: command.operationId,
        generation: command.generation,
        ok: true,
        result: {
          schema: "morrow.canvas-browser-result.v1",
          ok: true,
          sent: false,
          status: 200,
          complete: true,
          provider: "moodle",
          privateUnexpectedName: "Mary Jackson",
          data: {
            schema: "morrow.moodle-enrolment-candidate.private.v1",
            provider: "moodle",
            course_id: resultCourseId,
            candidate: invalidResult ? { user_id: "not-an-id", email: "mary@example.edu" } : { user_id: "21", email: "mary@example.edu" },
            match: { kind: "exact_native_query", candidate_count: 1, query: "Mary Jackson" },
            proof: {
              method: "native_manual_enrolment_candidate_search",
              route: "/enrol/manual/manage.php",
              complete: true,
              dispatch_count: 0,
              read_request_count: 2,
              candidate_limit: 100,
            },
          },
        },
        completedAt: Date.now(),
      }));
    });
    const input = {
      course_id: courseId,
      query: "Mary Jackson",
      _morrow: { source_binding_id: sourceBindingId, operation_id: "operation:moodle-candidate-exact-id" },
    };
    const resolved = await runtime.call(PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL, input);
    expect(resolved).toMatchObject({
      schema: "morrow.canvas-connector.result.v1",
      ok: true,
      provider: "moodle",
      toolName: PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL,
      operationKey: PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION,
      commandKind: "invoke_read",
      result: {
        schema: "morrow.canvas-browser-result.v1",
        ok: true,
        sent: false,
        complete: true,
        provider: "moodle",
        data: {
          schema: "morrow.moodle-enrolment-candidate.private.v1",
          course_id: courseId,
          candidate: { user_id: "21" },
          match: { kind: "exact_native_query", candidate_count: 1 },
          proof: { dispatch_count: 0, read_request_count: 2, candidate_limit: 100 },
        },
      },
    });
    for (const privateValue of ["Mary Jackson", "mary@example.edu"]) expect(JSON.stringify(resolved)).not.toContain(privateValue);

    const beforeRefusals = commands;
    await expect(runtime.call(PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL, { ...input, query: " Mary Jackson" }))
      .resolves.toMatchObject({ ok: false, resultState: "not_sent", problem: { code: "moodle_enrolment_candidate_arguments_invalid" } });
    await expect(runtime.call(PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL, { ...input, course_id: adjacentCourseId }))
      .resolves.toMatchObject({ ok: false, resultState: "not_sent", problem: { code: "moodle_binding_course_mismatch" } });
    await expect(runtime.call(PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL, { ...input, course_id: Number(courseId) }))
      .resolves.toMatchObject({ ok: false, resultState: "not_sent", problem: { code: "moodle_enrolment_candidate_arguments_invalid" } });
    await expect(runtime.call(PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL, { course_id: courseId, query: "Mary Jackson" }))
      .resolves.toMatchObject({ ok: false, resultState: "not_sent", problem: { code: "moodle_binding_required" } });
    await expect(runtime.call(PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL, {
      ...input,
      _morrow: { ...input._morrow, outer_grant: {
        plan_digest: "a".repeat(64), approval_grant_digest: "b".repeat(64), effect_receipt_id: "effect:moodle-candidate-42",
        dispatch_attempt: 1, gateway_process_id: "gateway:connector-test", authorization: { kind: "review" },
      } },
    })).resolves.toMatchObject({ ok: false, resultState: "not_sent", problem: { code: "moodle_enrolment_candidate_arguments_invalid" } });
    expect(commands).toBe(beforeRefusals);

    invalidResult = true;
    await expect(runtime.call(PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL, {
      ...input,
      _morrow: { ...input._morrow, operation_id: "operation:moodle-candidate-invalid-result" },
    })).resolves.toMatchObject({ ok: false, problem: { code: "moodle_enrolment_candidate_result_invalid" } });
    invalidResult = false;
    resultCourseId = adjacentCourseId;
    await expect(runtime.call(PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL, {
      ...input,
      _morrow: { ...input._morrow, operation_id: "operation:moodle-candidate-cross-course-result" },
    })).resolves.toMatchObject({ ok: false, problem: { code: "moodle_enrolment_candidate_result_invalid" } });
    expect(commands).toBe(beforeRefusals + 2);
  });

  it("refuses unsafe public Moodle integer identifiers before Bridge dispatch", async () => {
    const runtime = await start([{
      sourceBindingId: "moodle:course-42",
      provider: "moodle",
      origin: "https://school.example.edu",
      siteUrl: "https://school.example.edu/moodle",
      courseId: "42",
      principalFingerprint: "b".repeat(64),
      sessionGeneration: 1,
      runtimeVerified: true,
    }]);
    const socket = sockets.at(-1)!;
    let commands = 0;
    respond(socket, () => { commands += 1; });
    const base = {
      course_id: 42,
      module_id: 7,
      _morrow: { source_binding_id: "moodle:course-42" },
    };
    await expect(runtime.call("moodle_get_assignment_submission_summary", {
      ...base,
      module_id: Number.MAX_SAFE_INTEGER + 1,
    })).resolves.toMatchObject({
      ok: false,
      resultState: "not_sent",
      problem: { code: "moodle_integer_out_of_range" },
    });
    await expect(runtime.call("moodle_get_assignment_submission_summary", {
      ...base,
      module_id: "9007199254740993",
    })).resolves.toMatchObject({
      ok: false,
      resultState: "not_sent",
      problem: { code: "moodle_integer_out_of_range" },
    });
    expect(commands).toBe(0);
  });

  it("forwards one verified private file attachment only to its exact Moodle Resource write", async () => {
    const runtime = await start([{
      sourceBindingId: "moodle:course-42",
      provider: "moodle",
      origin: "https://school.example.edu",
      siteUrl: "https://school.example.edu/moodle",
      courseId: "42",
      principalFingerprint: "b".repeat(64),
      sessionGeneration: 1,
      runtimeVerified: true,
    }]);
    const socket = sockets.at(-1)!;
    const attachment = privateAttachment();
    let commands = 0;
    respond(socket, (command) => {
      commands += 1;
      expect(command.toolName).toBe("moodle_create_resource_file");
      expect(command.privateAttachment).toEqual(attachment);
      expect(command.arguments).toEqual({
        course_id: 42,
        section_id: 7,
        name: "Week 1 resource",
        filename: attachment.manifest.filename,
        size_bytes: attachment.manifest.size_bytes,
        sha256: attachment.manifest.sha256,
        expected_digest: "d".repeat(64),
      });
      expect(JSON.stringify(command.arguments)).not.toContain(attachment.bytes_base64);
    });
    const input = {
      course_id: 42,
      section_id: 7,
      name: "Week 1 resource",
      filename: attachment.manifest.filename,
      size_bytes: attachment.manifest.size_bytes,
      sha256: attachment.manifest.sha256,
      expected_digest: "d".repeat(64),
      privateAttachment: attachment,
      _morrow: {
        source_binding_id: "moodle:course-42",
        operation_id: "operation:resource-file-42",
        outer_grant: {
          plan_digest: "a".repeat(64),
          approval_grant_digest: "b".repeat(64),
          effect_receipt_id: "effect:resource-file-42",
          dispatch_attempt: 1,
          gateway_process_id: "gateway:connector-test",
          authorization: { kind: "review" },
        },
      },
    };
    expect(await runtime.call("moodle_create_resource_file", input)).toMatchObject({ ok: true });
    expect(await runtime.call("moodle_create_resource_file", {
      ...input,
      privateAttachment: { ...attachment, manifest: { ...attachment.manifest, sha256: "f".repeat(64) } },
    })).toMatchObject({ ok: false, problem: { code: "moodle_private_attachment_invalid" } });
    expect(await runtime.call("moodle_update_page", {
      course_id: 42,
      privateAttachment: attachment,
      _morrow: input._morrow,
    })).toMatchObject({ ok: false, problem: { code: "moodle_private_attachment_refused" } });
    expect(commands).toBe(1);
  });


  it("refuses direct Canvas file calls and forwards one exact reserved private Canvas file transfer", async () => {
    const runtime = await start();
    const socket = sockets.at(-1)!;
    const attachment = canvasPrivateAttachment();
    let commands = 0;
    respond(socket, (command) => {
      commands += 1;
      expect(command.toolName).toBe("canvas_transfer_course_file");
      expect(command.operationKey).toBe("canvas.private.course_file.transfer.v1");
      expect(command.sourceBindingId).toBe("canvas:test-account");
      expect(command.privateAttachment).toEqual(attachment);
      expect(command.arguments).toEqual({
        course_id: 42,
        upload_tool: "canvas_upload_file_v1_folders_folder_id_files_post",
        upload_arguments: { folder_id: "81" },
        filename: attachment.manifest.filename,
        size_bytes: attachment.manifest.size_bytes,
        sha256: attachment.manifest.sha256,
        content_type: attachment.content_type,
      });
      expect(JSON.stringify(command.arguments)).not.toContain(attachment.bytes_base64);
    });
    const base = {
      course_id: 42,
      upload_tool: "canvas_upload_file_v1_folders_folder_id_files_post",
      upload_arguments: { folder_id: "81" },
      filename: attachment.manifest.filename,
      size_bytes: attachment.manifest.size_bytes,
      sha256: attachment.manifest.sha256,
      content_type: attachment.content_type,
      privateAttachment: attachment,
    };
    expect(await runtime.call("canvas_transfer_course_file", base)).toMatchObject({
      ok: false,
      resultState: "not_sent",
      problem: { code: "canvas_private_file_reservation_required" },
    });
    expect(await runtime.call("canvas_transfer_course_file", {
      ...base,
      privateAttachments: [attachment],
      _morrow: {
        source_binding_id: "canvas:test-account",
        operation_id: "operation:canvas-file-mixed-42",
        outer_grant: {
          plan_digest: "a".repeat(64),
          approval_grant_digest: "b".repeat(64),
          effect_receipt_id: "effect:canvas-file-mixed-42",
          dispatch_attempt: 1,
          gateway_process_id: "gateway:connector-test",
          authorization: { kind: "review" },
        },
      },
    })).toMatchObject({
      ok: false,
      resultState: "not_sent",
      problem: { code: "canvas_private_attachment_refused" },
    });
    const dispatched = await runtime.call("canvas_transfer_course_file", {
      ...base,
      _morrow: {
        source_binding_id: "canvas:test-account",
        operation_id: "operation:canvas-file-42",
        outer_grant: {
          plan_digest: "a".repeat(64),
          approval_grant_digest: "b".repeat(64),
          effect_receipt_id: "effect:canvas-file-42",
          dispatch_attempt: 1,
          gateway_process_id: "gateway:connector-test",
          authorization: { kind: "review" },
        },
      },
    });
    expect(dispatched).toMatchObject({ ok: true });
    expect(commands).toBe(1);
    // A route the reviewed transfer does not carry, ids that do not name its path, and a course the
    // route names that is not the selected one are all refused before anything is sent.
    const grant = (id: string) => ({
      source_binding_id: "canvas:test-account",
      operation_id: `operation:${id}`,
      outer_grant: {
        plan_digest: "a".repeat(64), approval_grant_digest: "b".repeat(64), effect_receipt_id: `effect:${id}`,
        dispatch_attempt: 1, gateway_process_id: "gateway:connector-test", authorization: { kind: "review" },
      },
    });
    for (const [id, target] of [
      ["route", { upload_tool: "canvas_create_assignment", upload_arguments: { course_id: "42" } }],
      ["ids", { upload_tool: "canvas_upload_file_v1_groups_group_id_files_post", upload_arguments: { folder_id: "81" } }],
      ["course", { upload_tool: "canvas_upload_file_v1_courses_course_id_files_post", upload_arguments: { course_id: "43" } }],
    ] as const) {
      expect(await runtime.call("canvas_transfer_course_file", { ...base, ...target, _morrow: grant(`canvas-file-${id}`) }), id)
        .toMatchObject({ ok: false, resultState: "not_sent", problem: { code: "canvas_file_upload_target_invalid" } });
    }
    expect(commands).toBe(1);
  });

  it("refuses private file payloads on public Canvas routes before dispatch", async () => {
    const runtime = await start();
    const attachment = canvasPrivateAttachment();
    expect(await runtime.call("canvas_create_assignment", {
      course_id: "42",
      assignment_name: "Connector outcome fixture",
      privateAttachment: {},
    })).toMatchObject({
      ok: false,
      provider: "canvas",
      resultState: "not_sent",
      problem: { code: "canvas_private_attachment_invalid" },
    });
    expect(await runtime.call("canvas_create_assignment", {
      course_id: "42",
      assignment_name: "Connector outcome fixture",
      privateAttachment: attachment,
    })).toMatchObject({
      ok: false,
      provider: "canvas",
      resultState: "not_sent",
      problem: { code: "canvas_private_attachment_refused" },
    });
  });

  it("forwards one exact private Canvas Inbox command with no public recipients", async () => {
    const runtime = await start();
    const socket = sockets.at(-1)!;
    const conversation = {
      schema: "morrow.canvas-conversation.private.v1" as const,
      action: "create" as const,
      courseId: "42",
      recipients: ["201", "group_9_students"],
      subject: "Week 3",
      body: "Please review the lab notes.",
      groupConversation: true,
    };
    let commands = 0;
    respond(socket, (command) => {
      commands += 1;
      expect(command.kind).toBe("invoke_write");
      if (command.toolName === "canvas_create_conversation") {
        // The raw Inbox route is its own site action. It carries its own public arguments and never
        // the private payload.
        expect(command.arguments).toEqual({ body: "Raw public message", recipients: ["201"] });
        expect(command.privateConversation).toBeUndefined();
        return;
      }
      expect(command.toolName).toBe("canvas_send_private_conversation");
      expect(command.operationKey).toBe("canvas.private.conversation.send.v1");
      expect(command.arguments).toEqual({});
      expect(command.privateConversation).toEqual(conversation);
      expect(JSON.stringify(command.arguments)).not.toContain("201");
    });
    const grant = {
      plan_digest: "a".repeat(64),
      approval_grant_digest: "b".repeat(64),
      effect_receipt_id: "effect:canvas-conversation-42",
      dispatch_attempt: 1,
      gateway_process_id: "gateway:connector-test",
      authorization: { kind: "review" as const },
    };
    expect(await runtime.call("canvas_send_private_conversation", {
      course_id: "42",
      privateConversation: conversation,
      _morrow: {
        source_binding_id: "canvas:test-account",
        operation_id: "operation:canvas-conversation-42",
        outer_grant: grant,
      },
    })).toMatchObject({ ok: true, result: { status: 200 } });
    expect(await runtime.call("canvas_send_private_conversation", {
      course_id: "42",
      _morrow: {
        source_binding_id: "canvas:test-account",
        operation_id: "operation:canvas-conversation-wrong-action",
        outer_grant: { ...grant, effect_receipt_id: "effect:canvas-conversation-wrong-action" },
      },
    })).toMatchObject({ ok: false, resultState: "not_sent", problem: { code: "canvas_private_conversation_required" } });
    expect(await runtime.call("canvas_send_private_conversation", {
      course_id: "42",
      privateConversation: conversation,
      privateAttachments: [canvasPrivateAttachment()],
      _morrow: {
        source_binding_id: "canvas:test-account",
        operation_id: "operation:canvas-conversation-mixed-payload",
        outer_grant: { ...grant, effect_receipt_id: "effect:canvas-conversation-mixed-payload" },
      },
    })).toMatchObject({ ok: false, resultState: "not_sent", problem: { code: "canvas_private_conversation_refused" } });
    expect(await runtime.call("canvas_create_conversation", {
      body: "Raw public message",
      recipients: ["201"],
      _morrow: {
        source_binding_id: "canvas:test-account",
        operation_id: "operation:canvas-conversation-raw-public",
        outer_grant: { ...grant, effect_receipt_id: "effect:canvas-conversation-raw-public" },
      },
    })).toMatchObject({ ok: true, result: { status: 200 } });
    expect(await runtime.call("canvas_create_conversation", {
      body: "Forged private payload",
      recipients: ["201"],
      privateConversation: conversation,
      _morrow: {
        source_binding_id: "canvas:test-account",
        operation_id: "operation:canvas-conversation-forged-public",
        outer_grant: { ...grant, effect_receipt_id: "effect:canvas-conversation-forged-public" },
      },
    })).toMatchObject({ ok: false, resultState: "not_sent", problem: { code: "canvas_private_conversation_refused" } });
    expect(commands).toBe(2);
  });

  it("routes an exact Canvas courses/{id} read through its selected course binding", async () => {
    const runtime = await start();
    const socket = sockets.at(-1)!;
    let commands = 0;
    respond(socket, (command) => {
      commands += 1;
      expect(command.kind).toBe("invoke_read");
      expect(command.operationKey).toBe(runtime.operations.get("canvas_get_single_course_courses")?.key);
      expect(command.sourceBindingId).toBe("canvas:test-account");
    });
    const result = await runtime.call("canvas_get_single_course_courses", {
      id: "42",
      _morrow: { source_binding_id: "canvas:test-account" },
    });
    expect(result).toMatchObject({ ok: true, result: { status: 200 } });
    expect(await runtime.call("canvas_get_single_course_courses", {
      id: "7",
      _morrow: { source_binding_id: "canvas:test-account" },
    })).toMatchObject({ ok: false, problem: { code: "course_binding_course_mismatch" } });
    const cancelled = new AbortController();
    cancelled.abort();
    expect(await runtime.call("canvas_get_single_course_courses", {
      id: "42",
      _morrow: { source_binding_id: "canvas:test-account" },
    }, cancelled.signal)).toMatchObject({
      ok: false,
      resultState: "not_sent",
      problem: { code: "request_cancelled_before_dispatch" },
    });
    expect(commands).toBe(1);
  });

  it("retains only the bounded provider outcome for a failed Canvas read", async () => {
    const runtime = await start();
    const socket = sockets.at(-1)!;
    socket.on("message", (raw) => {
      const value = parseBridgeJson(raw.toString()) as { schema?: string };
      if (value.schema !== BRIDGE_SCHEMAS.command) return;
      const command = value as BridgeCommand;
      socket.send(serializeBridgeMessage({
        schema: BRIDGE_SCHEMAS.result,
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        requestId: command.requestId,
        operationId: command.operationId,
        generation: command.generation,
        ok: false,
        result: {
          schema: "morrow.canvas-browser-failure.v1",
          provider: "canvas",
          sent: true,
          status: 404,
        },
        problem: {
          schema: "morrow.bridge.problem.v1",
          code: "canvas_request_failed",
          message: "Canvas returned HTTP 404",
          recoverable: true,
        },
        completedAt: Date.now(),
      }));
    });
    await expect(runtime.call("canvas_get_single_course_courses", {
      id: "42",
      _morrow: { source_binding_id: "canvas:test-account" },
    })).resolves.toMatchObject({
      ok: false,
      providerFailure: {
        schema: "morrow.canvas-browser-failure.v1",
        provider: "canvas",
        sent: true,
        status: 404,
      },
      problem: { code: "canvas_request_failed" },
    });
  });

  it("classifies a cancellation during bridge preflight as not_sent before dispatch", async () => {
    const runtime = await start();
    const stub = runtime.bridge as unknown as { invoke: (invocation: unknown) => Promise<never> };
    // The bridge's pre-dispatch checkpoints throw the signal's own AbortError
    // when the abort lands mid-preflight (for example while the edit-permission
    // detail round trip is in flight). Nothing was sent.
    stub.invoke = async () => { throw new DOMException("The operation was aborted.", "AbortError"); };
    expect(await runtime.call("canvas_get_single_course_courses", {
      id: "42",
      _morrow: { source_binding_id: "canvas:test-account" },
    })).toMatchObject({
      ok: false,
      resultState: "not_sent",
      problem: { code: "request_cancelled_before_dispatch" },
    });
    // A queued write whose bridge command never left rejects with
    // BridgeRequestCancelledError. For a write that is still "not sent".
    stub.invoke = async () => {
      throw new BridgeRequestCancelledError({ requestId: "bridge:test", operationId: "operation:test" } as never);
    };
    const grant = {
      plan_digest: "a".repeat(64),
      approval_grant_digest: "b".repeat(64),
      effect_receipt_id: "effect:abort-preflight-test",
      dispatch_attempt: 1,
      gateway_process_id: "gateway:connector-test",
    };
    expect(await runtime.call("canvas_edit_assignment", {
      course_id: "42",
      id: "9",
      assignment: { due_at: "2026-10-01T00:00:00Z" },
      _morrow: {
        source_binding_id: "canvas:test-account",
        operation_id: "operation:abort-preflight-test",
        outer_grant: grant,
      },
    })).toMatchObject({
      ok: false,
      resultState: "not_sent",
      problem: { code: "request_cancelled_before_dispatch" },
    });
  });

  it("preserves extension before-send and unknown write outcomes", async () => {
    const runtime = await start();
    const socket = sockets.at(-1)!;
    let responseIndex = 0;
    socket.on("message", (raw) => {
      const value = parseBridgeJson(raw.toString()) as { schema?: string };
      if (value.schema !== BRIDGE_SCHEMAS.command) return;
      const command = value as BridgeCommand;
      const unknown = responseIndex++ === 1;
      socket.send(serializeBridgeMessage({
        schema: BRIDGE_SCHEMAS.result,
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        requestId: command.requestId,
        operationId: command.operationId,
        generation: command.generation,
        ok: false,
        ...(unknown ? {
          result: {
            readDescriptor: {
              schema: "morrow.canvas-recovery-descriptor.v1",
              strategy: "canvas-operation-readback",
            },
          },
        } : {}),
        problem: {
          schema: "morrow.bridge.problem.v1",
          code: unknown ? "write_outcome_unknown" : "edit_policy_stale",
          message: unknown ? "The write outcome is unknown." : "The Edit permission changed before dispatch.",
          recoverable: !unknown,
        },
        completedAt: Date.now(),
      }));
    });
    const outerGrant = (suffix: string) => ({
      plan_digest: "a".repeat(64),
      approval_grant_digest: "b".repeat(64),
      effect_receipt_id: `effect:outcome-${suffix}`,
      dispatch_attempt: 1,
      gateway_process_id: "gateway:connector-test",
      authorization: { kind: "review" as const },
    });

    expect(await runtime.call("canvas_create_assignment", {
      course_id: "42",
      assignment_name: "Connector outcome fixture",
      _morrow: {
        source_binding_id: "canvas:test-account",
        operation_id: "operation:outcome-before-send",
        outer_grant: outerGrant("before-send"),
      },
    })).toMatchObject({
      ok: false,
      resultState: "not_sent",
      problem: { code: "edit_policy_stale" },
    });
    expect(await runtime.call("canvas_create_assignment", {
      course_id: "42",
      assignment_name: "Connector outcome fixture",
      _morrow: {
        source_binding_id: "canvas:test-account",
        operation_id: "operation:outcome-unknown",
        outer_grant: outerGrant("unknown"),
      },
    })).toMatchObject({
      ok: false,
      resultState: "unknown",
      readDescriptor: { schema: "morrow.canvas-recovery-descriptor.v1" },
      problem: { code: "write_outcome_unknown" },
    });
    expect(responseIndex).toBe(2);
  });

  it("uses the shared course admission contract for direct and held Canvas writes", async () => {
    const runtime = await start();
    const socket = sockets.at(-1)!;
    let commands = 0;
    const sent: BridgeCommand[] = [];
    respond(socket, (command) => {
      commands += 1;
      sent.push(command);
    });
    const grant = {
      plan_digest: "a".repeat(64),
      approval_grant_digest: "b".repeat(64),
      effect_receipt_id: "effect:course-admission",
      dispatch_attempt: 1,
      gateway_process_id: "gateway:connector-test",
    };
    expect(await runtime.call("canvas_create_assignment", {
      course_id: "42",
      assignment_name: "Connector admission fixture",
      _morrow: { source_binding_id: "canvas:test-account", outer_grant: grant },
    })).toMatchObject({ ok: true });
    // A person's own nickname is a site request: it is sent through the connection even for a course
    // other than the selected one, and Canvas decides it with the person's own roles.
    expect(await runtime.call("canvas_set_course_nickname", {
      course_id: "7",
      nickname: "Renamed course",
      _morrow: { source_binding_id: "canvas:test-account", outer_grant: { ...grant, effect_receipt_id: "effect:course-nickname" } },
    })).toMatchObject({ ok: true });
    // A held write carries the sentence for its own class, not one generic line for every held route.
    expect(await runtime.call("canvas_upload_file_v1_courses_course_id_files_post", {
      course_id: "42",
      _morrow: { source_binding_id: "canvas:test-account", outer_grant: grant },
    })).toMatchObject({
      ok: false,
      resultState: "not_sent",
      problem: {
        code: "course_scope_required",
        message: "Canvas takes a file's bytes in a later request that this route cannot carry, so Morrow sends every file through its reviewed file transfer, which checks the saved file and its bytes. Ask Morrow to prepare the file upload for this same target.",
      },
    });
    // The single-nickname read stays bound to the selected course.
    expect(await runtime.call("canvas_get_course_nickname", {
      course_id: "7",
      _morrow: { source_binding_id: "canvas:test-account" },
    })).toMatchObject({ ok: false, resultState: "not_sent", problem: { code: "course_binding_course_mismatch" } });
    expect(sent.map((command) => [command.toolName, command.arguments])).toEqual([
      ["canvas_create_assignment", { course_id: "42", assignment_name: "Connector admission fixture" }],
      ["canvas_set_course_nickname", { course_id: "7", nickname: "Renamed course" }],
    ]);
    expect(commands).toBe(2);
  });

  it("sends no Bridge command for any Canvas write that mints, returns, or carries a credential", async () => {
    const runtime = await start();
    const socket = sockets.at(-1)!;
    let commands = 0;
    respond(socket, () => { commands += 1; });
    const grant = {
      plan_digest: "a".repeat(64),
      approval_grant_digest: "b".repeat(64),
      effect_receipt_id: "effect:credential-hold",
      dispatch_attempt: 1,
      gateway_process_id: "gateway:connector-test",
    };
    const minting: Record<string, Record<string, string>> = {
      canvas_create_access_token: { user_id: "self" },
      canvas_update_access_token: { user_id: "self", id: "9" },
      canvas_create_jwt: {},
      canvas_refresh_jwt: {},
      canvas_deprecated_create_instaccess_token: {},
      canvas_create_platform_token: {},
      canvas_get_pandata_events_jwt_token_and_its_expiration_date: {},
      canvas_start_kaltura_session: {},
      canvas_create_observer_pairing_code: { user_id: "self" },
      canvas_regenerate_developer_key_secret: { id: "9" },
      canvas_create_developer_key: { account_id: "1" },
      canvas_create_lti_registration_lti_registrations: { account_id: "1" },
      canvas_create_lti_registration_apps: { account_id: "1" },
    };
    for (const [toolName, args] of Object.entries(minting)) {
      expect(await runtime.call(toolName, {
        ...args,
        _morrow: { source_binding_id: "canvas:test-account", outer_grant: grant },
      }), toolName).toMatchObject({ ok: false, resultState: "not_sent", problem: { message: expect.stringContaining("does not create or receive credentials") } });
    }
    const receiving: Record<string, Record<string, string>> = {
      canvas_add_observee_with_credentials: { user_id: "self", observee_unique_id: "student", observee_password: "FAKE-PASSWORD-123" },
      canvas_create_user: { account_id: "1", pseudonym_unique_id: "new.user", pseudonym_password: "FAKE-PASSWORD-123" },
      canvas_create_user_login: { account_id: "1", user_id: "7", login_unique_id: "new.login", login_password: "FAKE-PASSWORD-123" },
      canvas_edit_user_login: { account_id: "1", id: "9", login_password: "FAKE-PASSWORD-123" },
      canvas_create_external_tool_accounts: { account_id: "1", consumer_key: "FAKE-KEY", shared_secret: "FAKE-SECRET" },
      canvas_create_external_tool_courses: { course_id: "42", consumer_key: "FAKE-KEY", shared_secret: "FAKE-SECRET" },
    };
    for (const [toolName, args] of Object.entries(receiving)) {
      const result = await runtime.call(toolName, {
        ...args,
        _morrow: { source_binding_id: "canvas:test-account", outer_grant: grant },
      });
      expect(result, toolName).toMatchObject({ ok: false, resultState: "not_sent", problem: { message: expect.stringContaining("does not yet keep typed credentials") } });
      expect(JSON.stringify(result), toolName).not.toMatch(/FAKE-(?:PASSWORD|KEY|SECRET)/);
    }
    expect(commands).toBe(0);
  });

  it("forwards one exact guarded Assignment image repair only through the current extension", async () => {
    const runtime = await start(undefined, "1.0.0-rc.2");
    const socket = sockets.at(-1)!;
    let calls = 0;
    const guard = {
      kind: "assignment_image_alt",
      course_id: "42",
      assignment_id: "9",
      body_sha256: "a".repeat(64),
      protected_state_sha256: "b".repeat(64),
      image_index: 1,
      image_start: 3,
      image_end: 21,
      image_tag_sha256: "c".repeat(64),
      image_src_sha256: "d".repeat(64),
      alt_text: "Cell membrane diagram",
      decorative: false,
    };
    respond(socket, (command) => {
      calls += 1;
      expect(command.toolName).toBe("canvas_edit_assignment");
      expect(command.arguments).toEqual({ course_id: "42", id: "9", morrow_canvas_content_guard: guard });
    });
    expect(await runtime.call("canvas_edit_assignment", {
      course_id: "42",
      id: "9",
      _morrow: {
        source_binding_id: "canvas:test-account",
        canvas_content_guard: guard,
        outer_grant: {
          plan_digest: "a".repeat(64),
          approval_grant_digest: "b".repeat(64),
          effect_receipt_id: "effect:assignment-image-alt",
          dispatch_attempt: 1,
          gateway_process_id: "gateway:connector-test",
        },
      },
    })).toMatchObject({ ok: true });
    expect(calls).toBe(1);
    expect(await runtime.call("canvas_edit_assignment", {
      course_id: "42",
      id: "9",
      _morrow: {
        source_binding_id: "canvas:test-account",
        canvas_content_guard: guard,
      },
    })).toMatchObject({ ok: false });
    expect(calls).toBe(1);
  });

  it("admits a guarded repair through the configured revision, not a hardcoded one", async () => {
    const runtime = await start();
    expect(runtime.expectedRuntimeRevision).toBe("1.0.0-rc.0");
    const socket = sockets.at(-1)!;
    const guard = {
      kind: "assignment_image_alt",
      course_id: "42",
      assignment_id: "9",
      body_sha256: "a".repeat(64),
      protected_state_sha256: "b".repeat(64),
      image_index: 1,
      image_start: 3,
      image_end: 21,
      image_tag_sha256: "c".repeat(64),
      image_src_sha256: "d".repeat(64),
      alt_text: "Cell membrane diagram",
      decorative: false,
    };
    let calls = 0;
    respond(socket, (command) => {
      calls += 1;
      expect(command.toolName).toBe("canvas_edit_assignment");
    });
    expect(await runtime.call("canvas_edit_assignment", {
      course_id: "42",
      id: "9",
      _morrow: {
        source_binding_id: "canvas:test-account",
        canvas_content_guard: guard,
        outer_grant: {
          plan_digest: "a".repeat(64),
          approval_grant_digest: "b".repeat(64),
          effect_receipt_id: "effect:assignment-image-alt-configured",
          dispatch_attempt: 1,
          gateway_process_id: "gateway:connector-test",
        },
      },
    })).toMatchObject({ ok: true });
    expect(calls).toBe(1);
  });

  it("forwards only the three exact guarded New Quiz nested image repairs", async () => {
    const runtime = await start(undefined, "1.0.0-rc.2");
    const socket = sockets.at(-1)!;
    const guards = [
      { kind: "new_quiz_choice_image_alt", choice_id: "choice:1" },
      { kind: "new_quiz_answer_feedback_image_alt", choice_id: "choice-2" },
      { kind: "new_quiz_feedback_image_alt", feedback_type: "incorrect" },
    ].map((selector) => ({
      ...selector,
      course_id: "42",
      assignment_id: "77",
      item_id: "145",
      body_sha256: "a".repeat(64),
      protected_state_sha256: "b".repeat(64),
      image_index: 1,
      image_start: 3,
      image_end: 21,
      image_tag_sha256: "c".repeat(64),
      image_src_sha256: "d".repeat(64),
      alt_text: "Cell membrane diagram",
      decorative: false,
    }));
    let calls = 0;
    respond(socket, (command) => {
      calls += 1;
      expect(command.toolName).toBe("canvas_update_quiz_item");
      expect(command.arguments).toEqual({
        course_id: "42",
        assignment_id: "77",
        item_id: "145",
        morrow_canvas_content_guard: guards[calls - 1],
      });
    });
    for (const [index, guard] of guards.entries()) {
      expect(await runtime.call("canvas_update_quiz_item", {
        course_id: "42",
        assignment_id: "77",
        item_id: "145",
        _morrow: {
          source_binding_id: "canvas:test-account",
          canvas_content_guard: guard,
          outer_grant: {
            plan_digest: "a".repeat(64),
            approval_grant_digest: "b".repeat(64),
            effect_receipt_id: `effect:new-quiz-nested-image-alt-${index}`,
            dispatch_attempt: 1,
            gateway_process_id: "gateway:connector-test",
          },
        },
      })).toMatchObject({ ok: true });
    }
    expect(calls).toBe(3);
  });

  it("forwards only one exact guarded Classic Quiz description image repair", async () => {
    const runtime = await start(undefined, "1.0.0-rc.2");
    const socket = sockets.at(-1)!;
    const guard = {
      kind: "classic_quiz_description_image_alt",
      course_id: "42",
      quiz_id: "77",
      body_sha256: "a".repeat(64),
      protected_state_sha256: "b".repeat(64),
      image_index: 1,
      image_start: 3,
      image_end: 21,
      image_tag_sha256: "c".repeat(64),
      image_src_sha256: "d".repeat(64),
      alt_text: "Cell membrane diagram",
      decorative: false,
    };
    let calls = 0;
    respond(socket, (command) => {
      calls += 1;
      expect(command.toolName).toBe("canvas_edit_quiz");
      expect(command.arguments).toEqual({ course_id: "42", id: "77", morrow_canvas_content_guard: guard });
    });
    expect(await runtime.call("canvas_edit_quiz", {
      course_id: "42",
      id: "77",
      _morrow: {
        source_binding_id: "canvas:test-account",
        canvas_content_guard: guard,
        outer_grant: {
          plan_digest: "a".repeat(64),
          approval_grant_digest: "b".repeat(64),
          effect_receipt_id: "effect:classic-quiz-description-image-alt",
          dispatch_attempt: 1,
          gateway_process_id: "gateway:connector-test",
        },
      },
    })).toMatchObject({ ok: true });
    expect(calls).toBe(1);
    expect(await runtime.call("canvas_edit_quiz", {
      course_id: "42",
      id: "77",
      _morrow: { source_binding_id: "canvas:test-account", canvas_content_guard: guard },
    })).toMatchObject({ ok: false });
    expect(calls).toBe(1);
  });

  it("holds legacy Item Bank guard calls before provider I/O", async () => {
    const runtime = await start();
    const socket = sockets.at(-1)!;
    const guard = {
      kind: "item_bank_entry_image_alt",
      course_id: "42",
      bank_id: "91",
      bank_entry_id: "701",
      item_id: "501",
      entry_type: "Item",
      item_sha256: "a".repeat(64),
      protected_state_sha256: "b".repeat(64),
      image_index: 1,
      image_src_sha256: "c".repeat(64),
      alt_text: "Diagram of the heart",
      fan_out: { schema: "morrow.canvas.item-bank.fan-out.v1" },
      acknowledged_course_ids: ["77"],
    };
    expect([...ITEM_BANK_GUARD_FIELDS].sort()).toEqual([...EXTENSION_ITEM_BANK_GUARD_FIELDS].sort());
    expect(Object.keys(guard).sort()).toEqual([...ITEM_BANK_GUARD_FIELDS].sort());
    let calls = 0;
    respond(socket, (command) => {
      calls += 1;
      expect(command.toolName).toBe("canvas_item_bank_update_item");
      expect(command.arguments).toEqual({ bank_id: "91", item_id: "501", morrow_item_bank_guard: guard });
    });
    const outerGrant = {
      plan_digest: "a".repeat(64),
      approval_grant_digest: "b".repeat(64),
      effect_receipt_id: "effect:item-bank-question-image-alt",
      dispatch_attempt: 1,
      gateway_process_id: "gateway:connector-test",
    };
    expect(await runtime.call("canvas_item_bank_update_item", {
      bank_id: "91",
      item_id: "501",
      morrow_item_bank_guard: guard,
      _morrow: { source_binding_id: "canvas:test-account", outer_grant: outerGrant },
    })).toMatchObject({ ok: false, resultState: "not_sent", problem: { code: "course_binding_course_mismatch" } });
    expect(calls).toBe(0);
    expect(await runtime.call("canvas_item_bank_update_item", {
      bank_id: "91",
      item_id: "501",
      _morrow: { source_binding_id: "canvas:test-account", outer_grant: outerGrant },
    })).toMatchObject({ ok: false, resultState: "not_sent", problem: { code: "course_binding_course_mismatch" } });
    expect(await runtime.call("canvas_item_bank_update_item", {
      bank_id: "91",
      item_id: "501",
      morrow_item_bank_guard: { ...guard, course_id: "77" },
      _morrow: { source_binding_id: "canvas:test-account", outer_grant: outerGrant },
    })).toMatchObject({ ok: false, resultState: "not_sent", problem: { code: "course_binding_course_mismatch" } });
    expect(await runtime.call("canvas_item_bank_archive_bank", {
      bank_id: "91",
      morrow_item_bank_guard: guard,
      _morrow: { source_binding_id: "canvas:test-account", outer_grant: outerGrant },
    })).toMatchObject({ ok: false, resultState: "not_sent", problem: { code: "course_binding_course_mismatch" } });
    expect(calls).toBe(0);
  });

  it("refuses writes without an outer grant and dispatches one granted write", async () => {
    const runtime = await start();
    const write = runtime.operations.get("canvas_create_assignment")!;
    const refused = await runtime.call(write.toolName, {
      course_id: "42",
      _morrow: { source_binding_id: "canvas:test-account" },
    });
    expect(refused).toMatchObject({ ok: false });
    const socket = sockets.at(-1)!;
    let calls = 0;
    respond(socket, (command) => {
      calls += 1;
      expect(command.kind).toBe("invoke_write");
      expect(command.outerGrant?.effectReceiptId).toBe(calls === 1 ? "effect:connector-test" : "effect:connector-site");
    });
    const granted = await runtime.call(write.toolName, {
      course_id: "42",
      _morrow: {
        source_binding_id: "canvas:test-account",
        operation_id: "operation:connector-test",
        outer_grant: {
          plan_digest: "a".repeat(64),
          approval_grant_digest: "b".repeat(64),
          effect_receipt_id: "effect:connector-test",
          dispatch_attempt: 1,
          gateway_process_id: "gateway:connector-test",
        },
      },
    });
    expect(granted).toMatchObject({ ok: true });
    expect(calls).toBe(1);
    // A write that names no course is a site request and is sent once granted, through the named
    // connection only.
    const siteWrite = { _morrow: {
      source_binding_id: "canvas:test-account",
      operation_id: "operation:connector-site",
      outer_grant: {
        plan_digest: "a".repeat(64),
        approval_grant_digest: "b".repeat(64),
        effect_receipt_id: "effect:connector-site",
        dispatch_attempt: 1,
        gateway_process_id: "gateway:connector-test",
      },
    } };
    expect(await runtime.call("canvas_create_planner_note", { title: "Grade labs", ...siteWrite })).toMatchObject({ ok: true });
    expect(calls).toBe(2);
    expect(await runtime.call("canvas_create_planner_note", {
      title: "Grade labs",
      _morrow: { ...siteWrite._morrow, source_binding_id: undefined },
    })).toMatchObject({ ok: false, problem: { code: "course_binding_required" } });
    expect(calls).toBe(2);
    const held = runtime.catalog.operations.find((operation) => operation.service === "item_bank" && operation.nickname === "update_item")!;
    expect(await runtime.call(held.toolName, { bank_id: "91", item_id: "501", item: { title: "Updated" } }))
      .toMatchObject({ ok: false, problem: { code: "course_binding_required" } });
    const attach = runtime.catalog.operations.find((operation) => operation.service === "item_bank" && operation.nickname === "attach_item")!;
    expect(await runtime.call(attach.toolName, { bank_id: "91", entry_id: "501" }))
      .toMatchObject({ ok: false, problem: { code: "course_binding_required" } });
    expect(calls).toBe(2);
  });

  it("sends a Canvas site read through the named connection without a course", async () => {
    const runtime = await start();
    const socket = sockets.at(-1)!;
    let commands = 0;
    respond(socket, () => { commands += 1; });
    const unscopedRead = runtime.catalog.operations.find((operation) => operation.readOnly
      && operation.path === "/v1/accounts/{account_id}/courses")!;
    expect(unscopedRead.toolName).toBe("canvas_list_active_courses_in_account");

    await expect(runtime.call(unscopedRead.toolName, {
      account_id: "99",
      _morrow: { source_binding_id: "canvas:test-account" },
    })).resolves.toMatchObject({ ok: true, commandKind: "invoke_read" });
    expect(commands).toBe(1);
  });

  it("carries a bounded list resume to the page as a routing control and refuses one on a write", async () => {
    const runtime = await start();
    const socket = sockets.at(-1)!;
    const commands: BridgeCommand[] = [];
    socket.on("message", (raw) => {
      const value = parseBridgeJson(raw.toString()) as { schema?: string };
      if (value.schema !== BRIDGE_SCHEMAS.command) return;
      const command = value as BridgeCommand;
      commands.push(command);
      socket.send(serializeBridgeMessage({
        schema: BRIDGE_SCHEMAS.result,
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        requestId: command.requestId,
        operationId: command.operationId,
        generation: command.generation,
        ok: true,
        result: {
          ok: true,
          sent: true,
          status: 200,
          data: [{ page_id: "11", url: "welcome" }],
          truncated: true,
          pageCount: 1,
          morrow_pages_read: 1,
          morrow_unread_pages: 2,
          morrow_next_page: "bW9ycm93LW5leHQtcGFnZQ",
        },
        completedAt: Date.now(),
      }));
    });

    const first = await runtime.call("canvas_list_pages_courses", {
      course_id: "42",
      morrow_max_pages: 1,
      _morrow: { source_binding_id: "canvas:test-account", list_resume: {} },
    });
    expect(commands.at(-1)?.arguments).toMatchObject({ course_id: "42", morrow_list_resume: {} });
    expect(first).toMatchObject({
      ok: true,
      commandKind: "invoke_read",
      result: { truncated: true, morrow_unread_pages: 2, morrow_next_page: "bW9ycm93LW5leHQtcGFnZQ" },
    });

    const resumed = await runtime.call("canvas_list_pages_courses", {
      course_id: "42",
      morrow_max_pages: 1,
      _morrow: { source_binding_id: "canvas:test-account", list_resume: { next_page: "bW9ycm93LW5leHQtcGFnZQ" } },
    });
    expect(commands.at(-1)?.arguments).toMatchObject({ morrow_list_resume: { next_page: "bW9ycm93LW5leHQtcGFnZQ" } });
    expect(resumed).toMatchObject({ ok: true });

    // The resume control is gateway routing, never a model-settable argument on
    // the operation itself, and the published schema still refuses new arguments.
    const pages = runtime.catalog.operations.find((operation) => operation.toolName === "canvas_list_pages_courses")!;
    const published = augmentBridgeInputSchema(pages.inputSchema, false, false);
    expect(published.additionalProperties).toBe(false);
    expect(Object.keys(published.properties as Record<string, unknown>)).not.toContain("morrow_list_resume");
    const validate = fromJsonSchema(published)["~standard"].validate;
    expect((await validate({ course_id: "42", _morrow: { list_resume: { next_page: "bW9ycm93LW5leHQtcGFnZQ" } } })).issues).toBeUndefined();
    expect((await validate({ course_id: "42", morrow_list_resume: {} })).issues).toBeTruthy();

    await expect(runtime.call("canvas_update_create_page_courses", {
      course_id: "42",
      url_or_id: "welcome",
      wiki_page_title: "Welcome",
      _morrow: {
        source_binding_id: "canvas:test-account",
        list_resume: {},
        outer_grant: {
          plan_digest: "a".repeat(64),
          approval_grant_digest: "b".repeat(64),
          effect_receipt_id: "effect:connector-list-resume",
          dispatch_attempt: 1,
          gateway_process_id: "gateway:connector-test",
        },
      },
    })).resolves.toMatchObject({
      ok: false,
      resultState: "not_sent",
      problem: { code: "bounded_list_resume_write_refused" },
    });
  });

  it("refuses a whole-body digest passed as a raw argument before Bridge dispatch", async () => {
    const runtime = await start();
    const write = runtime.operations.get("canvas_update_create_page_courses")!;
    const socket = sockets.at(-1)!;
    let commands = 0;
    respond(socket, () => { commands += 1; });
    expect(await runtime.call(write.toolName, {
      course_id: "42",
      url_or_id: "welcome",
      wiki_page_body: "<p>Body.</p>",
      morrow_expected_body_sha256: "a".repeat(64),
    })).toMatchObject({
      ok: false,
      resultState: "not_sent",
      problem: { code: "canvas_whole_body_digest_transport_refused" },
    });
    expect(commands).toBe(0);
  });

  it("carries live axe and test student controls only to one Canvas Page read", async () => {
    const runtime = await start();
    const socket = sockets.at(-1)!;
    const commands: BridgeCommand[] = [];
    socket.on("message", (raw) => {
      const value = parseBridgeJson(raw.toString()) as { schema?: string };
      if (value.schema !== BRIDGE_SCHEMAS.command) return;
      const command = value as BridgeCommand;
      commands.push(command);
      socket.send(serializeBridgeMessage({
        schema: BRIDGE_SCHEMAS.result,
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        requestId: command.requestId,
        operationId: command.operationId,
        generation: command.generation,
        ok: true,
        result: { ok: true, sent: true, status: 200, data: { page_id: "11", url: "welcome", body: "<p>Hi</p>" }, truncated: false },
        completedAt: Date.now(),
      }));
    });

    // A raw transport argument is refused, never forwarded as a Canvas parameter.
    expect(await runtime.call("canvas_show_page_courses", {
      course_id: "42", url_or_id: "welcome", morrow_live_axe: true,
    })).toMatchObject({ ok: false, resultState: "not_sent", problem: { code: "canvas_live_axe_transport_refused" } });
    expect(await runtime.call("canvas_show_page_courses", {
      course_id: "42", url_or_id: "welcome", morrow_as_user_id: "7",
    })).toMatchObject({ ok: false, resultState: "not_sent", problem: { code: "canvas_as_user_id_transport_refused" } });
    expect(commands).toHaveLength(0);

    // A write never carries either control.
    expect(await runtime.call("canvas_update_create_page_courses", {
      course_id: "42", url_or_id: "welcome", wiki_page_title: "Welcome",
      _morrow: { source_binding_id: "canvas:test-account", live_axe: true },
    })).toMatchObject({ ok: false, resultState: "not_sent", problem: { code: "canvas_live_axe_refused" } });
    expect(await runtime.call("canvas_update_create_page_courses", {
      course_id: "42", url_or_id: "welcome", wiki_page_title: "Welcome",
      _morrow: { source_binding_id: "canvas:test-account", as_user_id: "7" },
    })).toMatchObject({ ok: false, resultState: "not_sent", problem: { code: "canvas_as_user_id_refused" } });

    // A read that is not the one Page route is refused too.
    expect(await runtime.call("canvas_list_pages_courses", {
      course_id: "42",
      _morrow: { source_binding_id: "canvas:test-account", live_axe: true },
    })).toMatchObject({ ok: false, resultState: "not_sent", problem: { code: "canvas_live_axe_refused" } });
    expect(await runtime.call("canvas_list_pages_courses", {
      course_id: "42",
      _morrow: { source_binding_id: "canvas:test-account", as_user_id: "7" },
    })).toMatchObject({ ok: false, resultState: "not_sent", problem: { code: "canvas_as_user_id_refused" } });
    expect(commands).toHaveLength(0);

    // The one allowed route forwards both controls into the Bridge command.
    expect(await runtime.call("canvas_show_page_courses", {
      course_id: "42", url_or_id: "welcome",
      _morrow: { source_binding_id: "canvas:test-account", live_axe: true, as_user_id: "7" },
    })).toMatchObject({ ok: true, commandKind: "invoke_read" });
    expect(commands.at(-1)?.arguments).toMatchObject({ morrow_live_axe: true, morrow_as_user_id: "7" });
  });

  it("refuses a whole-body digest control on a read or a non-Canvas operation", async () => {
    const runtime = await start();
    const read = runtime.catalog.operations.find((operation) => operation.readOnly && operation.path === "/v1/courses/{course_id}/pages")!;
    const socket = sockets.at(-1)!;
    let commands = 0;
    respond(socket, () => { commands += 1; });
    expect(await runtime.call(read.toolName, {
      course_id: "42",
      _morrow: { source_binding_id: "canvas:test-account", expected_body_sha256: "a".repeat(64) },
    })).toMatchObject({
      ok: false,
      resultState: "not_sent",
      problem: { code: "canvas_whole_body_digest_refused" },
    });
    expect(commands).toBe(0);
  });
});

describe("internal image OCR and scrub", () => {
  const handle = "123e4567-e89b-12d3-a456-426614174000";

  it("round-trips one OCR read and refuses malformed arguments", async () => {
    const runtime = await start();
    const socket = sockets.at(-1)!;
    socket.on("message", (raw) => {
      const value = parseBridgeJson(raw.toString()) as { schema?: string };
      if (value.schema !== BRIDGE_SCHEMAS.command) return;
      const command = value as BridgeCommand;
      expect(command.kind).toBe("image_ocr");
      expect(command.arguments).toEqual({
        sourceBindingId: "canvas:test-account",
        courseId: "42",
        url: "https://school.instructure.com/courses/42/files/9/preview",
      });
      socket.send(serializeBridgeMessage({
        schema: BRIDGE_SCHEMAS.result,
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        requestId: command.requestId,
        operationId: command.operationId,
        generation: command.generation,
        ok: true,
        result: {
          schema: "morrow.bridge.image-ocr.v1",
          ok: true,
          handle,
          words: [{ text: "1234567", start: 0, end: 7, box: [1, 2, 3, 4] }],
          width: 100,
          height: 50,
          ocr_status: "text_found",
        },
        completedAt: Date.now(),
      }));
    });
    await expect(runtime.imageOcr({
      sourceBindingId: "canvas:test-account",
      courseId: "42",
      url: "https://school.instructure.com/courses/42/files/9/preview",
    })).resolves.toMatchObject({ ok: true, handle, ocr_status: "text_found", words: [{ text: "1234567" }] });
    await expect(runtime.imageOcr({ sourceBindingId: "canvas:test-account", courseId: "42" } as never))
      .resolves.toMatchObject({ ok: false, problem: { code: "image_ocr_args_invalid" } });
  });

  it("round-trips one paint and one clear and refuses malformed arguments", async () => {
    const runtime = await start();
    const socket = sockets.at(-1)!;
    const kinds: string[] = [];
    socket.on("message", (raw) => {
      const value = parseBridgeJson(raw.toString()) as { schema?: string };
      if (value.schema !== BRIDGE_SCHEMAS.command) return;
      const command = value as BridgeCommand;
      kinds.push(command.kind);
      const clear = !!command.arguments && typeof command.arguments === "object"
        && (command.arguments as Record<string, unknown>).clear === true;
      socket.send(serializeBridgeMessage({
        schema: BRIDGE_SCHEMAS.result,
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        requestId: command.requestId,
        operationId: command.operationId,
        generation: command.generation,
        ok: true,
        result: clear
          ? { schema: "morrow.bridge.image-scrub.v1", ok: true }
          : {
            schema: "morrow.bridge.image-scrub.v1",
            ok: true,
            image: "iVBORw0KGgo=",
            width: 100,
            height: 50,
            masked_word_count: 1,
            ocr_status: "text_found",
            digest: "a".repeat(64),
          },
        completedAt: Date.now(),
      }));
    });
    await expect(runtime.imageScrub({ handle, mask_indexes: [0] }))
      .resolves.toMatchObject({ ok: true, masked_word_count: 1, digest: "a".repeat(64) });
    await expect(runtime.imageScrub({ handle, clear: true })).resolves.toMatchObject({ ok: true });
    expect(kinds).toEqual(["image_scrub", "image_scrub"]);
    await expect(runtime.imageScrub({ handle: "not-a-handle", mask_indexes: [0] } as never))
      .resolves.toMatchObject({ ok: false, problem: { code: "image_scrub_args_invalid" } });
    await expect(runtime.imageScrub({ handle, mask_indexes: [-1] } as never))
      .resolves.toMatchObject({ ok: false, problem: { code: "image_scrub_args_invalid" } });
  });
});

import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import type { JsonObject } from "@morrow/contracts";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseGatewayConfig } from "../src/config.js";
import { registerOperationTools } from "../src/operation-tools.js";
import { GatewayRuntime } from "../src/runtime.js";

const fixturePath = fileURLToPath(new URL("./fixtures/fake-upstream.mjs", import.meta.url));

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

function operationId(result: JsonObject): string {
  const structured = result.structuredContent as { operationId?: unknown };
  if (typeof structured?.operationId !== "string") throw new Error("operation id missing");
  return structured.operationId;
}

type UndoHandler = (
  args: Record<string, unknown>,
  context: { readonly mcpReq: { readonly signal: AbortSignal } },
) => Promise<CallToolResult>;

function registerUndoHandler(runtime: GatewayRuntime): UndoHandler {
  let handler: UndoHandler | undefined;
  const fakeServer = {
    registerTool: (name: string, _definition: unknown, callback: UndoHandler) => {
      if (name === "morrow_operation_correct") handler = callback;
    },
  } as unknown as McpServer;
  registerOperationTools(fakeServer, runtime);
  if (!handler) throw new Error("morrow_operation_correct was not registered");
  return handler;
}

function undo(handler: UndoHandler, operationIdValue: string, correctionTool: string, correctionArguments: Record<string, unknown>): Promise<CallToolResult> {
  return handler(
    { operation_id: operationIdValue, correction_tool: correctionTool, correction_arguments: correctionArguments },
    { mcpReq: { signal: new AbortController().signal } },
  );
}

function problemCode(result: CallToolResult): unknown {
  const structured = result.structuredContent as JsonObject | undefined;
  const data = structured?.data as JsonObject | undefined;
  return data?.code;
}

/** Plans and dispatches one source write so the saved request reached the provider (verified). */
async function verifiedOperationId(runtime: GatewayRuntime, value: string, courseId: string): Promise<string> {
  const planned = await runtime.call("morrow_legacy_only", { value, course_id: courseId });
  const id = operationId(planned);
  runtime.approveOperation(id);
  const dispatched = await runtime.dispatchOperation(id);
  expect(dispatched.isError).not.toBe(true);
  return id;
}

describe("morrow_operation_undo correction precondition codes", () => {
  it("names an unknown operation as correction_not_applicable", async () => {
    const runtime = await GatewayRuntime.connect(config(), { journalPath: ":memory:" });
    try {
      const handler = registerUndoHandler(runtime);
      const result = await undo(handler, "00000000-0000-0000-0000-000000000000", "morrow_legacy_only", {});
      expect(result.isError).toBe(true);
      expect(problemCode(result)).toBe("correction_not_applicable");
      expect((result.structuredContent as JsonObject).phase).toBe("rejected");
      expect((result.structuredContent as JsonObject).verification).toMatchObject({ status: "not_requested" });
      expect((result.content as Array<{ text: string }>)[0]?.text).toMatch(/could not find/i);
    } finally {
      await runtime.close();
    }
  }, 20_000);

  it("names an unsent request as correction_not_applicable", async () => {
    const runtime = await GatewayRuntime.connect(config(), { journalPath: ":memory:" });
    try {
      const handler = registerUndoHandler(runtime);
      const planned = await runtime.call("morrow_legacy_only", { value: "unsent", course_id: "101" });
      const result = await undo(handler, operationId(planned), "morrow_legacy_only", { value: "x", course_id: "101" });
      expect(result.isError).toBe(true);
      expect(problemCode(result)).toBe("correction_not_applicable");
      expect((result.content as Array<{ text: string }>)[0]?.text).toMatch(/nothing changed|may have/i);
      expect((result.structuredContent as JsonObject).data).toMatchObject({ recoverable: false });
    } finally {
      await runtime.close();
    }
  }, 20_000);

  it("names a failed request with no verification mismatch as correction_not_applicable", async () => {
    const runtime = await GatewayRuntime.connect(config(), { journalPath: ":memory:" });
    try {
      const handler = registerUndoHandler(runtime);
      const planned = await runtime.call("morrow_legacy_only", { value: "failed", course_id: "103" });
      const id = operationId(planned);
      runtime.approveOperation(id);
      runtime.effects.reserveDispatch(id);
      runtime.effects.settleFailure(id, "definite_provider_refusal", false);
      expect(runtime.effects.get(id)).toMatchObject({ state: "failed", verificationStatus: "unconfirmed" });
      const result = await undo(handler, id, "morrow_legacy_only", { value: "x", course_id: "103" });
      expect(result.isError).toBe(true);
      expect(problemCode(result)).toBe("correction_not_applicable");
      expect((result.content as Array<{ text: string }>)[0]?.text).toMatch(/Nothing changed/);
    } finally {
      await runtime.close();
    }
  }, 20_000);

  it("surfaces a closed runtime as operation_unavailable", async () => {
    const runtime = await GatewayRuntime.connect(config(), { journalPath: ":memory:" });
    const handler = registerUndoHandler(runtime);
    await runtime.close();
    const result = await undo(handler, "00000000-0000-0000-0000-000000000000", "morrow_legacy_only", {});
    expect(result.isError).toBe(true);
    expect(problemCode(result)).toBe("operation_unavailable");
    expect((result.structuredContent as JsonObject).data).toMatchObject({
      schema: "morrow.problem.v1",
      code: "operation_unavailable",
    });
    expect(typeof ((result.structuredContent as JsonObject).data as JsonObject).detailDigest).toBe("string");
  }, 20_000);

  it("names a cancelled request as correction_not_applicable", async () => {
    const runtime = await GatewayRuntime.connect(config(), { journalPath: ":memory:" });
    try {
      const handler = registerUndoHandler(runtime);
      const planned = await runtime.call("morrow_legacy_only", { value: "cancelled", course_id: "102" });
      const id = operationId(planned);
      runtime.cancelOperation(id);
      const result = await undo(handler, id, "morrow_legacy_only", { value: "x", course_id: "102" });
      expect(result.isError).toBe(true);
      expect(problemCode(result)).toBe("correction_not_applicable");
    } finally {
      await runtime.close();
    }
  }, 20_000);

  it("names a read-only correction tool as correction_tool_invalid", async () => {
    const runtime = await GatewayRuntime.connect(config(), { journalPath: ":memory:" });
    try {
      const handler = registerUndoHandler(runtime);
      const id = await verifiedOperationId(runtime, "read only tool", "201");
      const result = await undo(handler, id, "canvas_page_get", { course_id: "201", value: "x" });
      expect(result.isError).toBe(true);
      expect(problemCode(result)).toBe("correction_tool_invalid");
      expect((result.content as Array<{ text: string }>)[0]?.text).toMatch(/mutating/i);
    } finally {
      await runtime.close();
    }
  }, 20_000);

  it("names an unknown correction tool as correction_tool_invalid", async () => {
    const runtime = await GatewayRuntime.connect(config(), { journalPath: ":memory:" });
    try {
      const handler = registerUndoHandler(runtime);
      const id = await verifiedOperationId(runtime, "unknown tool", "202");
      const result = await undo(handler, id, "not_a_morrow_tool", { course_id: "202", value: "x" });
      expect(result.isError).toBe(true);
      expect(problemCode(result)).toBe("correction_tool_invalid");
    } finally {
      await runtime.close();
    }
  }, 20_000);

  it("still creates a review-gated correction from a sent request and a mutating tool", async () => {
    const runtime = await GatewayRuntime.connect(config(), { journalPath: ":memory:" });
    try {
      const handler = registerUndoHandler(runtime);
      const id = await verifiedOperationId(runtime, "correct me", "301");
      const result = await undo(handler, id, "morrow_legacy_only", { value: "corrected", course_id: "301" });
      expect(result.isError).not.toBe(true);
      expect((result.structuredContent as JsonObject).phase).toBe("correction_planned");
      expect((result.structuredContent as JsonObject).effectState).toBe("awaiting_approval");
      const correctionId = operationId(result);
      expect(correctionId).not.toBe(id);
      expect(runtime.operationGet(correctionId)).toMatchObject({
        plan: { correctionOf: id, authorization: { kind: "review" } },
      });
    } finally {
      await runtime.close();
    }
  }, 20_000);
});

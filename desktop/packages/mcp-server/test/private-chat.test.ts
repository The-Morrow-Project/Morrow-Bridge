import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import type { JsonObject } from "@morrow/contracts";
import { describe, expect, it } from "vitest";
import { createMorrowServer } from "../src/server.js";
import { PrivateChatBridgeProblemError, PrivateChatWaitEndedError, type GatewayRuntime } from "../src/runtime.js";

function fixture({ closeImmediately = false, waitEnds = 0, protectedText = "Review Student A1's latest work." } = {}) {
  const calls: JsonObject[] = [];
  let waits = waitEnds;
  const runtime = {
    catalog: { tools: [] },
    config: { upstreams: [] },
    redactMcpEgress: async (value: JsonObject) => value,
    privateChatExchange: async (input: JsonObject) => {
      calls.push(structuredClone(input));
      if (waits > 0) {
        waits -= 1;
        throw new PrivateChatWaitEndedError();
      }
      if (closeImmediately) return { schema: "morrow.private-chat.exchange.v1", status: "closed" };
      if (input.action !== "listen") throw new Error("unexpected Private Chat action");
      return {
        schema: "morrow.private-chat.exchange.v1",
        status: "message",
        sessionId: input.sessionId,
        sourceBindingId: "canvas:course-42",
        courseId: "42",
        protectedText,
      };
    },
  } as unknown as GatewayRuntime;
  return { runtime, calls };
}

async function withClient(runtime: GatewayRuntime, run: (client: Client) => Promise<void>) {
  const client = new Client({ name: "ChatGPT", version: "1" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = serveStdio(() => createMorrowServer(runtime), { transport: b });
  await client.connect(a);
  try {
    await run(client);
  } finally { await client.close(); await server.close(); }
}

describe("Morrow Private Chat", () => {
  it("returns the protected question as the tool result on a client that declares no sampling capability", async () => {
    const { runtime, calls } = fixture();
    await withClient(runtime, async (client) => {
      const result = await client.callTool({ name: "morrow_private_chat", arguments: {} });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        schema: "morrow.private-chat.v1",
        status: "sent",
        sourceBindingId: "canvas:course-42",
        courseId: "42",
        protectedText: "Review Student A1's latest work.",
        turns: 1,
      });
      const text = (result.content as { text: string }[])[0]!.text;
      expect(text).toContain("Review Student A1's latest work.");
      expect(text).toContain("ordinary Morrow tools");
      expect(calls).toEqual([{
        schema: "morrow.private-chat.exchange.v1",
        action: "listen",
        sessionId: expect.any(String),
        assistantName: "ChatGPT",
      }]);
    });
  });

  it("returns only course labels, never a raw roster student name", async () => {
    const { runtime } = fixture({ protectedText: "Compare Student A1 with Student A2 on the missing lab." });
    await withClient(runtime, async (client) => {
      const result = await client.callTool({ name: "morrow_private_chat", arguments: {} });
      const visible = JSON.stringify(result);
      expect(visible).toContain("Student A1");
      expect(visible).toContain("Student A2");
      expect(visible).not.toMatch(/Michaela|Brook|Morgan|example\.edu|school_id/iu);
    });
  });

  it("keeps waiting after a Bridge wait ends, with progress and no elapsed-time cutoff", async () => {
    const { runtime, calls } = fixture({ waitEnds: 2 });
    await withClient(runtime, async (client) => {
      const updates: { progress: number; message?: string }[] = [];
      const result = await client.callTool(
        { name: "morrow_private_chat", arguments: {} },
        { onprogress: (update) => updates.push(update as { progress: number; message?: string }) },
      );
      expect(result.isError).not.toBe(true);
      expect((result.structuredContent as JsonObject).status).toBe("sent");
      expect(calls).toHaveLength(3);
      expect(updates.map((update) => update.progress)).toEqual([1, 2, 3]);
      expect(updates.map((update) => update.message)).toEqual([
        "Morrow Private Chat is open. Type your question in the drawer.",
        "Still waiting for your question. The drawer stays open.",
        "Still waiting for your question. The drawer stays open.",
      ]);
    });
  });

  it("returns a closed result when the drawer closes before a question", async () => {
    const { runtime, calls } = fixture({ closeImmediately: true });
    await withClient(runtime, async (client) => {
      const result = await client.callTool({ name: "morrow_private_chat", arguments: {} });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({ schema: "morrow.private-chat.v1", status: "closed", turns: 0 });
      expect(calls).toHaveLength(1);
    });
  });

  it.each([
    ["bridge_unavailable", "Morrow Bridge is not connected to Morrow. Open Chrome and open the Morrow Bridge popup, which shows the step that connects it. Then ask the assistant to start Private Chat again.", "bridge_unavailable"],
    ["bridge_port_in_use", "Another Morrow is already connected to Morrow Bridge, so this Morrow cannot open Private Chat. Close the other Morrow, or use one Morrow for all your assistants.", "bridge_port_in_use"],
    ["bridge_outcome_unknown", "Morrow Bridge stopped answering, so Morrow ended Private Chat. Close the Private Chat drawer if it is still open, then ask the assistant to start Private Chat again.", "bridge_outcome_unknown"],
    ["bridge_request_capacity", "Morrow Bridge is busy with its current requests. Ask the assistant to start Private Chat again after they finish.", "bridge_request_capacity"],
    ["private_chat_busy", "Another Private Chat is already open in Morrow Bridge. Close that Private Chat drawer, then ask the assistant to start Private Chat again.", "private_chat_busy"],
    ["private_chat_scope_changed", "Morrow Bridge could not continue this Private Chat. Close the Private Chat drawer if it is still open, then ask the assistant to start Private Chat again.", undefined],
    ["", "Morrow Bridge could not continue this Private Chat. Close the Private Chat drawer if it is still open, then ask the assistant to start Private Chat again.", undefined],
  ])("names the Bridge's %j reason instead of a validation failure", async (code, text, sourceCode) => {
    const runtime = {
      catalog: { tools: [] },
      config: { upstreams: [] },
      redactMcpEgress: async (value: JsonObject) => value,
      privateChatExchange: async () => { throw new PrivateChatBridgeProblemError(code); },
    } as unknown as GatewayRuntime;
    await withClient(runtime, async (client) => {
      const result = await client.callTool({ name: "morrow_private_chat", arguments: {} });
      expect(result.isError).toBe(true);
      expect((result.content as { text: string }[])[0]!.text).toBe(`Private Chat unavailable. ${text}`);
      expect(result.structuredContent).toEqual({ schema: "morrow.problem.v1", code: "private_chat_unavailable", ...(sourceCode ? { sourceCode } : {}) });
    });
  });

  it("keeps the validation sentence for a relay result Morrow could not validate", async () => {
    const runtime = {
      catalog: { tools: [] },
      config: { upstreams: [] },
      redactMcpEgress: async (value: JsonObject) => value,
      privateChatExchange: async () => { throw new Error("The Private Chat relay returned an invalid protected message."); },
    } as unknown as GatewayRuntime;
    await withClient(runtime, async (client) => {
      const result = await client.callTool({ name: "morrow_private_chat", arguments: {} });
      expect(result.isError).toBe(true);
      expect((result.content as { text: string }[])[0]!.text).toBe("Private Chat unavailable. Morrow could not validate the local relay or protected question.");
      expect(result.structuredContent).toEqual({ schema: "morrow.problem.v1", code: "private_chat_unavailable" });
    });
  });
});

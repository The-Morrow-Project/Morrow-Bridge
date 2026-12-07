import { randomUUID } from "node:crypto";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import type { JsonObject } from "@morrow/contracts";
import { maskStructuredIdentifiers } from "@morrow/gateway-core";
import * as z from "zod/v4";
import { PrivateChatBridgeProblemError, PrivateChatWaitEndedError, type GatewayRuntime } from "./runtime.js";

const inputSchema = z.strictObject({});

class PrivateChatError extends Error {}

/** The step for each Morrow Bridge reason an educator can act on. */
const BRIDGE_PROBLEM_TEXT: Readonly<Record<string, string>> = Object.freeze({
  bridge_unavailable: "Morrow Bridge is not connected to Morrow. Open Chrome and open the Morrow Bridge popup, which shows the step that connects it. Then ask the assistant to start Private Chat again.",
  bridge_port_in_use: "Another Morrow is already connected to Morrow Bridge, so this Morrow cannot open Private Chat. Close the other Morrow, or use one Morrow for all your assistants.",
  bridge_outcome_unknown: "Morrow Bridge stopped answering, so Morrow ended Private Chat. Close the Private Chat drawer if it is still open, then ask the assistant to start Private Chat again.",
  bridge_request_capacity: "Morrow Bridge is busy with its current requests. Ask the assistant to start Private Chat again after they finish.",
  private_chat_busy: "Another Private Chat is already open in Morrow Bridge. Close that Private Chat drawer, then ask the assistant to start Private Chat again.",
});
const BRIDGE_PROBLEM_OTHER_TEXT = "Morrow Bridge could not continue this Private Chat. Close the Private Chat drawer if it is still open, then ask the assistant to start Private Chat again.";

function requireChat(value: unknown, message: string): asserts value {
  if (!value) throw new PrivateChatError(message);
}

function resultClosed(sessionId: string): CallToolResult {
  return {
    content: [{ type: "text", text: "Morrow Private Chat closed. The local conversation was cleared." }],
    structuredContent: {
      schema: "morrow.private-chat.v1",
      status: "closed",
      sessionId,
      turns: 0,
    },
  };
}

/**
 * The educator's protected question. The assistant reads it in this tool result and answers with
 * its ordinary Morrow tools, whose results carry the same course labels.
 */
function resultSent(state: {
  readonly sessionId: string;
  readonly sourceBindingId: string;
  readonly courseId: string;
  readonly protectedText: string;
}): CallToolResult {
  return {
    content: [{
      type: "text",
      text: "Your protected question is below. Answer it with your ordinary Morrow tools. Student A labels are stable pseudonyms for this course connection, the same labels those tools use, so never infer or reveal the name behind a label.\n\n" + state.protectedText,
    }],
    structuredContent: {
      schema: "morrow.private-chat.v1",
      status: "sent",
      sessionId: state.sessionId,
      sourceBindingId: state.sourceBindingId,
      courseId: state.courseId,
      protectedText: state.protectedText,
      turns: 1,
    },
  };
}

export function registerPrivateChatTool(server: McpServer, runtime: GatewayRuntime): void {
  server.registerTool("morrow_private_chat", {
    title: "Start Morrow Private Chat",
    description: "Open the Morrow Bridge Private Chat drawer and wait for the educator's question about one connected course. Before the question reaches you, the Bridge checks it against a fresh, complete course roster and replaces each student name, email, login, and platform id it matches with that student's course label, the same label Morrow tool results use. Capitalized name-like words that match no student are sent only after the person confirms them; a name that matches no student in a script with no capital letters, such as Chinese or Korean, is sent as written. The person sees student names in the drawer; you receive labels only. This tool ends by returning the protected question as its result. Answer it with your ordinary Morrow tools. The person can also copy the protected question and paste it into the chat without this tool.",
    inputSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, async (_input, context): Promise<CallToolResult> => {
    try {
      const reported = server.server.getClientVersion();
      const assistantName = typeof reported?.name === "string" && reported.name.trim()
        ? reported.name.trim().slice(0, 200)
        : "Connected assistant";
      const sessionId = randomUUID();
      const progressToken = context.mcpReq._meta?.progressToken;
      let progress = 0;
      const notify = progressToken === undefined ? undefined : async (message: string) => {
        progress += 1;
        await context.mcpReq.notify({
          method: "notifications/progress",
          params: { progressToken, progress, message },
        }).catch(() => undefined);
      };
      await notify?.("Morrow Private Chat is open. Type your question in the drawer.");
      // The Bridge ends one wait after several minutes and clears its waiting marker. That is not
      // the educator giving up, so the tool asks again and keeps the drawer open with no
      // elapsed-time cutoff; only the person closing the drawer or cancelling this call ends it.
      for (;;) {
        let exchange: JsonObject;
        try {
          exchange = await runtime.privateChatExchange({
            schema: "morrow.private-chat.exchange.v1",
            action: "listen",
            sessionId,
            assistantName,
          }, context.mcpReq.signal);
        } catch (error) {
          if (error instanceof PrivateChatWaitEndedError) {
            await notify?.("Still waiting for your question. The drawer stays open.");
            continue;
          }
          throw error;
        }
        requireChat(exchange.status === "closed" || exchange.status === "message", "The local Private Chat returned an invalid message.");
        if (exchange.status === "closed") return resultClosed(sessionId);
        const sourceBindingId = exchange.sourceBindingId;
        const courseId = exchange.courseId;
        const protectedText = exchange.protectedText;
        requireChat(exchange.status === "message"
          && exchange.sessionId === sessionId
          && typeof sourceBindingId === "string"
          && typeof courseId === "string"
          && typeof protectedText === "string"
          && protectedText.trim().length > 0, "The local Private Chat did not return a protected question.");
        return resultSent({
          sessionId,
          sourceBindingId: sourceBindingId as string,
          courseId: courseId as string,
          protectedText: maskStructuredIdentifiers(protectedText as string),
        });
      }
    } catch (error) {
      const bridgeCode = error instanceof PrivateChatBridgeProblemError && Object.hasOwn(BRIDGE_PROBLEM_TEXT, error.code) ? error.code : undefined;
      return {
        isError: true,
        content: [{ type: "text", text: `Private Chat unavailable. ${error instanceof PrivateChatError ? error.message
          : error instanceof PrivateChatBridgeProblemError ? (bridgeCode ? BRIDGE_PROBLEM_TEXT[bridgeCode] : BRIDGE_PROBLEM_OTHER_TEXT)
            : "Morrow could not validate the local relay or protected question."}` }],
        structuredContent: { schema: "morrow.problem.v1", code: "private_chat_unavailable", ...(bridgeCode ? { sourceCode: bridgeCode } : {}) },
      };
    }
  });
}

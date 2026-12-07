import { readFileSync } from "node:fs";
import { augmentBridgeInputSchema } from "@morrow/bridge-protocol";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { type JsonObject } from "@morrow/contracts";
import { describe, expect, it } from "vitest";
import type { GatewayRuntime } from "../src/runtime.js";
import {
  MODULE_ITEM_MOVE_PLAN_SCHEMA,
  MODULE_ITEM_MOVE_PLAN_TOOL,
  moduleItemMoveInputSchema,
  moduleItemMovePlan,
  moduleItemMoveSentence,
  planModuleItemMove,
  registerModuleItemMoveTool,
  type ModuleItemMoveRuntime,
} from "../src/module-item-move.js";

const catalog = JSON.parse(readFileSync(new URL("../../../artifacts/canvas-api/canvas-api-catalog.json", import.meta.url), "utf8"));
const base = { course_id: "42", module_id: "7", item_id: "104" };
const gappedItems: JsonObject[] = [
  { id: "101", module_id: "7", position: 1, title: "Syllabus overview" },
  { id: "102", module_id: "7", position: 2, title: "Week 3 Reading" },
  { id: "103", module_id: "7", position: 6, title: "Practice discussion" },
  { id: "104", module_id: "7", position: 8, title: "Quiz 2" },
];

function moveFixture(overrides: {
  readonly module?: JsonObject | null;
  readonly rows?: JsonObject[] | null;
  readonly missingWrite?: boolean;
} = {}) {
  const plans: { tool: string; args: JsonObject }[] = [];
  const writeEntry = catalog.operations.find((entry: { toolName: string }) => entry.toolName === "canvas_update_module_item");
  const tools = overrides.missingWrite
    ? []
    : [{
      publicName: "canvas_update_module_item",
      upstreamName: "canvas_update_module_item",
      upstreamId: "canvas-session",
      annotations: { readOnlyHint: false },
      inputSchema: augmentBridgeInputSchema(writeEntry.inputSchema),
    }];
  const readNames = new Set(["canvas_show_module", "canvas_list_module_items"]);
  const runtime = {
    catalog: { tools },
    searchCatalog: ({ query }: { query: string }) => ({
      tools: tools.length === 0 && query === "canvas_update_module_item" ? [] : [{
        publicName: query,
        upstreamName: query,
        upstreamId: "canvas-session",
        annotations: { readOnlyHint: readNames.has(query) },
      }],
    }),
    capabilityGet: () => ({ descriptor: { route: { backend: "canvas-connector" } } }),
    callSourceOwned: async (tool: string) => {
      const data = tool === "canvas_show_module"
        ? (overrides.module === undefined ? { id: "7", name: "Week 3" } : overrides.module)
        : (overrides.rows === undefined ? gappedItems : overrides.rows);
      if (data === null) {
        return { structuredContent: { schema: "morrow.canvas-connector.result.v1", ok: false, result: { ok: false, error: "missing_fixture" } } };
      }
      return {
        structuredContent: {
          schema: "morrow.canvas-connector.result.v1",
          ok: true,
          commandKind: "invoke_read",
          result: { ok: true, sent: true, truncated: false, data },
        },
      };
    },
    resultPage: () => { throw new Error("unexpected artifact"); },
    planOperationWithCurrentEditPermission: async (tool: string, args: JsonObject) => {
      plans.push({ tool, args });
      return {
        content: [{ type: "text", text: "Queued for approval." }],
        structuredContent: { schema: "morrow.operation.v1", operationId: `op:move-${plans.length}`, effectState: "awaiting_approval" },
      };
    },
  } as unknown as GatewayRuntime & ModuleItemMoveRuntime;
  return { runtime, plans };
}

describe("morrow_plan_module_item_move contract", () => {
  it("states an after move in the exact plan sentence", () => {
    expect(moduleItemMoveSentence({ after_item_id: "9" }, {
      itemTitle: "Quiz 2", moduleName: "Week 3", neighbourTitle: "Week 3 Reading",
    })).toBe("Move 'Quiz 2' after 'Week 3 Reading' in Week 3.");
  });

  it("states before, start and end without inventing a neighbour", () => {
    expect(moduleItemMoveSentence({ before_item_id: "9" }, {
      itemTitle: "Quiz 2", moduleName: "Week 3", neighbourTitle: "Week 3 Reading",
    })).toBe("Move 'Quiz 2' before 'Week 3 Reading' in Week 3.");
    expect(moduleItemMoveSentence({ at: "start" }, { itemTitle: "Quiz 2", moduleName: "Week 3" }))
      .toBe("Move 'Quiz 2' to the start of Week 3.");
    expect(moduleItemMoveSentence({ at: "end" }, { itemTitle: "Quiz 2", moduleName: "Week 3" }))
      .toBe("Move 'Quiz 2' to the end of Week 3.");
  });

  it("accepts the four intents and refuses a raw position", () => {
    expect(moduleItemMoveInputSchema.safeParse({ ...base, intent: { after_item_id: "102" } }).success).toBe(true);
    expect(moduleItemMoveInputSchema.safeParse({ ...base, intent: { before_item_id: "102" } }).success).toBe(true);
    expect(moduleItemMoveInputSchema.safeParse({ ...base, intent: { at: "start" } }).success).toBe(true);
    expect(moduleItemMoveInputSchema.safeParse({ ...base, intent: { at: "end" } }).success).toBe(true);
    expect(moduleItemMoveInputSchema.safeParse({ ...base, intent: { module_item_position: 3 } }).success).toBe(false);
    expect(moduleItemMoveInputSchema.safeParse({ ...base, module_item_position: 3 }).success).toBe(false);
  });

  it("returns the plan body with the contract names", () => {
    const plan = moduleItemMovePlan(
      { ...base, intent: { at: "end" } },
      { itemTitle: "Quiz 2", moduleName: "Week 3" },
    );
    expect(plan.schema).toBe(MODULE_ITEM_MOVE_PLAN_SCHEMA);
    expect(plan.tool).toBe(MODULE_ITEM_MOVE_PLAN_TOOL);
    expect(plan.plan_sentence).toBe("Move 'Quiz 2' to the end of Week 3.");
  });
});

describe("morrow_plan_module_item_move planner wiring", () => {
  it("resolves all four intents on gapped positions to exact Canvas positions and human plan sentences", async () => {
    const cases: Array<{ itemId: string; intent: Parameters<typeof moduleItemMovePlan>[0]["intent"]; expectedPos: number; sentence: string }> = [
      { itemId: "104", intent: { after_item_id: "102" }, expectedPos: 6, sentence: "Move 'Quiz 2' after 'Week 3 Reading' in Week 3." },
      { itemId: "104", intent: { before_item_id: "103" }, expectedPos: 6, sentence: "Move 'Quiz 2' before 'Practice discussion' in Week 3." },
      { itemId: "104", intent: { at: "start" }, expectedPos: 1, sentence: "Move 'Quiz 2' to the start of Week 3." },
      { itemId: "101", intent: { at: "end" }, expectedPos: 8, sentence: "Move 'Syllabus overview' to the end of Week 3." },
    ];
    for (const testCase of cases) {
      const { runtime, plans } = moveFixture();
      const result = await planModuleItemMove(runtime, {
        source_binding_id: "canvas:bio",
        course_id: "42",
        module_id: "7",
        item_id: testCase.itemId,
        intent: testCase.intent,
      });
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
      expect(plans).toHaveLength(1);
      expect(plans[0]).toMatchObject({
        tool: "canvas_update_module_item",
        args: {
          course_id: "42",
          module_id: "7",
          id: testCase.itemId,
          module_item_position: testCase.expectedPos,
          _morrow: { source_binding_id: "canvas:bio" },
        },
      });
      expect((result.content[0] as { text: string }).text).toContain(testCase.sentence);
      expect((result.structuredContent as JsonObject).module_item_move_plan).toMatchObject({
        schema: MODULE_ITEM_MOVE_PLAN_SCHEMA,
        tool: MODULE_ITEM_MOVE_PLAN_TOOL,
        resolved_position: testCase.expectedPos,
        plan_sentence: testCase.sentence,
      });
    }
  });

  it("refuses missing moving item, missing neighbour, self placement, and incomplete module item lists", async () => {
    const missingItem = moveFixture();
    const res1 = await planModuleItemMove(missingItem.runtime, { ...base, item_id: "999", intent: { at: "start" } });
    expect(res1.isError).toBe(true);
    expect(missingItem.plans).toHaveLength(0);

    const missingNeighbour = moveFixture();
    const res2 = await planModuleItemMove(missingNeighbour.runtime, { ...base, intent: { after_item_id: "999" } });
    expect(res2.isError).toBe(true);
    expect(missingNeighbour.plans).toHaveLength(0);

    const selfRelative = moveFixture();
    const res3 = await planModuleItemMove(selfRelative.runtime, { ...base, intent: { before_item_id: "104" } });
    expect(res3.isError).toBe(true);
    expect(selfRelative.plans).toHaveLength(0);

    const truncated = moveFixture({ rows: null });
    const res4 = await planModuleItemMove(truncated.runtime, { ...base, intent: { at: "end" } });
    expect(res4.isError).toBe(true);
    expect(truncated.plans).toHaveLength(0);
  });

  it("registers morrow_plan_module_item_move and serves valid MCP calls while rejecting raw position inputs", async () => {
    const { runtime } = moveFixture();
    const client = new Client({ name: "move-test", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const server = serveStdio(() => {
      const mcp = new McpServer({ name: "move-test", version: "1" });
      registerModuleItemMoveTool(mcp, runtime);
      return mcp;
    }, { transport: b });
    await client.connect(a);
    try {
      const ok = await client.callTool({ name: MODULE_ITEM_MOVE_PLAN_TOOL, arguments: { ...base, intent: { after_item_id: "102" } } });
      expect(ok.isError).not.toBe(true);
      expect((ok.content[0] as { text: string }).text).toContain("Move 'Quiz 2' after 'Week 3 Reading' in Week 3.");
      const rejected = await client.callTool({ name: MODULE_ITEM_MOVE_PLAN_TOOL, arguments: { ...base, module_item_position: 2, intent: { at: "end" } } });
      expect(rejected.isError).toBe(true);
    } finally {
      await client.close();
      await server.close();
    }
  });
});

import { fromJsonSchema, type CallToolResult, type McpServer } from "@modelcontextprotocol/server";
import { resolvePlacement } from "@morrow/canvas-api-catalog";
import { isJsonObject, sha256Json, type JsonObject } from "@morrow/contracts";
import * as z from "zod/v4";
import { canvasReadResult } from "./canvas-read.js";
import type { CatalogSearchTool, GatewayRuntime } from "./runtime.js";

/**
 * The planner contract for a module item move (Phase 3 wave M, A1-3).
 *
 * A caller names where the item belongs, never a raw Canvas position: after an
 * item, before an item, or at the start or end of its module. Stage 4 reads the
 * fresh full-module order, resolves the intent to the absolute position with
 * `resolvePlacement` from `@morrow/canvas-api-catalog`, and sends one
 * `canvas_update_module_item`.
 */
export const MODULE_ITEM_MOVE_PLAN_TOOL = "morrow_plan_module_item_move";
export const MODULE_ITEM_MOVE_PLAN_SCHEMA = "morrow.module-item-move.plan.v1";

const MODULE_TOOL = "canvas_show_module";
const MODULE_ITEMS_TOOL = "canvas_list_module_items";
const UPDATE_MODULE_ITEM_TOOL = "canvas_update_module_item";
const MAX_MODULE_ITEMS = 5_000;

const id = z.string().regex(/^[1-9][0-9]{0,18}$/);
const binding = z.string().regex(/^[A-Za-z0-9_.:@-]{1,160}$/);

/** The tool input exactly as the build spec states it, plus an optional explicit binding. */
export const moduleItemMoveInputSchema = z.strictObject({
  source_binding_id: binding.optional().describe("Exact Canvas course connection when more than one course is connected."),
  course_id: id.describe("The Canvas course that holds the module."),
  module_id: id.describe("The Canvas module the item is in."),
  item_id: id.describe("The Canvas module item to move."),
  intent: z.union([
    z.strictObject({ after_item_id: id }),
    z.strictObject({ before_item_id: id }),
    z.strictObject({ at: z.enum(["start", "end"]) }),
  ]).describe("Placement stated by a neighbour or an end, never a raw position."),
});

export type ModuleItemMoveInput = z.infer<typeof moduleItemMoveInputSchema>;

/** The names a plan sentence needs, read fresh from the module before the move. */
export interface ModuleItemMoveNaming {
  readonly itemTitle: string;
  readonly moduleName: string;
  /** The neighbour's title, required for an after or before intent. */
  readonly neighbourTitle?: string;
}

export type ModuleItemMoveRuntime = Pick<GatewayRuntime,
  "catalog" | "searchCatalog" | "capabilityGet" | "callSourceOwned" | "resultPage" | "planOperationWithCurrentEditPermission">;

class ModuleItemMoveError extends Error {}

function refuse(message: string): never {
  throw new ModuleItemMoveError(message);
}

function exactId(value: unknown): string {
  return typeof value === "string" && /^[1-9][0-9]{0,18}$/.test(value) ? value
    : typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? String(value) : "";
}

function nonEmptyTitle(row: JsonObject, fallback: string): string {
  return typeof row.title === "string" && row.title.trim() ? row.title.trim().slice(0, 300)
    : typeof row.name === "string" && row.name.trim() ? row.name.trim().slice(0, 300)
    : fallback;
}

function quoted(value: string): string {
  return `'${value.trim()}'`;
}

/**
 * The one human sentence for a move, e.g.
 * "Move 'Quiz 2' after 'Week 3 Reading' in Week 3."
 */
export function moduleItemMoveSentence(intent: ModuleItemMoveInput["intent"], naming: ModuleItemMoveNaming): string {
  const item = quoted(naming.itemTitle);
  const module = naming.moduleName.trim();
  if ("at" in intent) {
    return intent.at === "start"
      ? `Move ${item} to the start of ${module}.`
      : `Move ${item} to the end of ${module}.`;
  }
  const neighbour = quoted(naming.neighbourTitle || "");
  if ("after_item_id" in intent) return `Move ${item} after ${neighbour} in ${module}.`;
  return `Move ${item} before ${neighbour} in ${module}.`;
}

/** The plan body Stage 4 returns beside the operation it plans. */
export function moduleItemMovePlan(input: ModuleItemMoveInput, naming: ModuleItemMoveNaming) {
  return {
    schema: MODULE_ITEM_MOVE_PLAN_SCHEMA,
    tool: MODULE_ITEM_MOVE_PLAN_TOOL,
    course_id: input.course_id,
    module_id: input.module_id,
    item_id: input.item_id,
    intent: input.intent,
    plan_sentence: moduleItemMoveSentence(input.intent, naming),
  } as const;
}

function moveTools(runtime: ModuleItemMoveRuntime, sourceBindingId?: string) {
  let source: string | undefined;
  const find = (name: string, readOnly: boolean): CatalogSearchTool => {
    const matches = runtime.searchCatalog({ query: name, limit: 100 }).tools.filter((candidate) => {
      const descriptor = runtime.capabilityGet(candidate.publicName).descriptor;
      return candidate.upstreamName === name && candidate.annotations?.readOnlyHint === readOnly
        && (!source || candidate.upstreamId === source) && isJsonObject(descriptor)
        && isJsonObject(descriptor.route) && descriptor.route.backend === "canvas-connector";
    });
    if (matches.length !== 1) refuse(`This Canvas connection does not provide one ${name} tool.`);
    source = matches[0]!.upstreamId;
    return matches[0]!;
  };
  const routing: JsonObject | undefined = sourceBindingId ? { source_binding_id: sourceBindingId } : undefined;
  const read = async (tool: CatalogSearchTool, args: JsonObject, signal: AbortSignal): Promise<unknown> => {
    signal.throwIfAborted();
    const answer = await runtime.callSourceOwned(tool.publicName, {
      ...args,
      ...(routing ? { _morrow: routing } : {}),
    }, { signal });
    try {
      return canvasReadResult(runtime, answer).data;
    } catch {
      throw new ModuleItemMoveError(`Canvas did not return a complete readable result from ${tool.publicName}.`);
    }
  };
  return { find, read, routing };
}

function orderedModuleRows(rows: unknown): JsonObject[] {
  if (!Array.isArray(rows) || rows.length > MAX_MODULE_ITEMS) {
    refuse("Canvas did not return a complete bounded module item list.");
  }
  const copied = rows.map((row) => {
    if (!isJsonObject(row) || !exactId(row.id)) {
      refuse("Canvas returned a module item with no exact id.");
    }
    return structuredClone(row);
  });
  return copied.sort((left, right) => {
    const leftPos = typeof left.position === "number" && Number.isFinite(left.position) ? left.position : Number.MAX_SAFE_INTEGER;
    const rightPos = typeof right.position === "number" && Number.isFinite(right.position) ? right.position : Number.MAX_SAFE_INTEGER;
    return leftPos - rightPos;
  });
}

function problemResult(error: unknown): CallToolResult {
  const message = error instanceof ModuleItemMoveError
    ? error.message
    : "Morrow could not read this module or plan the move.";
  return {
    isError: true,
    content: [{ type: "text", text: `No module item move was planned. ${message}` }],
    structuredContent: {
      schema: "morrow.problem.v1",
      code: "module_item_move_not_planned",
    },
  };
}

export async function planModuleItemMove(
  runtime: ModuleItemMoveRuntime,
  value: ModuleItemMoveInput,
  callerSignal?: AbortSignal,
): Promise<CallToolResult> {
  try {
    const input = moduleItemMoveInputSchema.parse(value);
    const timeout = AbortSignal.timeout(60_000);
    const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
    const context = moveTools(runtime, input.source_binding_id);
    const write = context.find(UPDATE_MODULE_ITEM_TOOL, false);
    const moduleRead = context.find(MODULE_TOOL, true);
    const itemsRead = context.find(MODULE_ITEMS_TOOL, true);
    const [module, rawRows] = await Promise.all([
      context.read(moduleRead, { course_id: input.course_id, id: input.module_id }, signal),
      context.read(itemsRead, { course_id: input.course_id, module_id: input.module_id }, signal),
    ]);
    if (!isJsonObject(module) || exactId(module.id) !== input.module_id) {
      refuse("Morrow could not confirm the selected Canvas module.");
    }
    const orderedSnapshot = orderedModuleRows(rawRows);
    const movingRow = orderedSnapshot.find((row) => exactId(row.id) === input.item_id);
    if (!movingRow) {
      refuse("The selected module item is not in the complete current item list for this module.");
    }
    let neighbourTitle: string | undefined;
    if ("after_item_id" in input.intent || "before_item_id" in input.intent) {
      const neighbourId = "after_item_id" in input.intent ? input.intent.after_item_id : input.intent.before_item_id;
      if (neighbourId === input.item_id) {
        refuse("A module item cannot be placed relative to itself.");
      }
      const neighbourRow = orderedSnapshot.find((row) => exactId(row.id) === neighbourId);
      if (!neighbourRow) {
        refuse("The named neighbour item is not in this module.");
      }
      neighbourTitle = nonEmptyTitle(neighbourRow, `Item ${neighbourId}`);
    }
    const resolvedPosition = resolvePlacement(orderedSnapshot, input.intent, input.item_id);
    if (resolvedPosition === null) {
      refuse("Morrow could not resolve a safe position in this module.");
    }
    const plan = moduleItemMovePlan(input, {
      itemTitle: nonEmptyTitle(movingRow, `Item ${input.item_id}`),
      moduleName: nonEmptyTitle(module, `Module ${input.module_id}`),
      ...(neighbourTitle ? { neighbourTitle } : {}),
    });
    const args: JsonObject = {
      course_id: input.course_id,
      module_id: input.module_id,
      id: input.item_id,
      module_item_position: resolvedPosition,
      ...(context.routing ? { _morrow: context.routing } : {}),
    };
    const schema = runtime.catalog.tools.find((candidate) => candidate.publicName === write.publicName)?.inputSchema;
    if (!schema || (await fromJsonSchema(schema)["~standard"].validate(args)).issues) {
      refuse("The connected Canvas route does not accept this reviewed module item move.");
    }
    const planned = await runtime.planOperationWithCurrentEditPermission(write.publicName, args);
    if (planned.isError === true) return planned as CallToolResult;
    const planDetails = {
      ...plan,
      resolved_position: resolvedPosition,
      before_module_items_sha256: sha256Json(orderedSnapshot),
    };
    return {
      ...planned,
      content: [{ type: "text", text: `${plan.plan_sentence} No Canvas change has been made or scheduled.` }],
      structuredContent: isJsonObject(planned.structuredContent)
        ? { ...planned.structuredContent, module_item_move_plan: planDetails }
        : planDetails,
    } as CallToolResult;
  } catch (error) {
    return problemResult(error);
  }
}

export function registerModuleItemMoveTool(server: McpServer, runtime: ModuleItemMoveRuntime): void {
  server.registerTool("morrow_plan_module_item_move", {
    title: "Plan a module item move by neighbour or end",
    description: "Read the selected Canvas module and its full item list, resolve an after, before, start, or end placement intent to an exact position, and return one reviewed module item update. Never accepts a raw module item position.",
    inputSchema: moduleItemMoveInputSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, (input, context) => planModuleItemMove(runtime, input, context.mcpReq.signal));
}

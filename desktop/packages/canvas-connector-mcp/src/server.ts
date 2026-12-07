import { McpServer, fromJsonSchema as validateJsonSchema } from "@modelcontextprotocol/server";
import { augmentBridgeInputSchema, BRIDGE_BINDING_ID_PATTERN } from "@morrow/bridge-protocol";
import { canvasCatalogTools } from "@morrow/canvas-api-catalog";
import { isJsonObject, type JsonObject, type JsonSchema } from "@morrow/contracts";
import * as z from "zod/v4";
import { SourceMcpPrivacyBoundary, sourceLearnerIdentifierFields, sourcePrivacyInputSchema } from "@morrow/gateway-core";
import { canvasBrowserCatalogTools, moodleCatalogTools } from "./browser-catalog.js";
import {
  PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION,
  PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL,
  type CanvasConnectorRuntime,
} from "./runtime.js";
type JsonInputSchema = ReturnType<typeof validateJsonSchema>;

// Every connection builds this server again, and the catalog names more than a
// thousand tools, so compiling every input validator up front held the first
// connection for seconds. A tool's validator is compiled when its input is first
// checked; the published schema is the same object either way.
const fromJsonSchema = (schema: JsonObject, additionalLearnerIdentifierFields: readonly string[] = []): JsonInputSchema => {
  const exact = sourcePrivacyInputSchema(schema, additionalLearnerIdentifierFields);
  let compiled: JsonInputSchema | null = null;
  const standard = () => (compiled ??= validateJsonSchema(exact))["~standard"];
  return {
    "~standard": {
      version: 1,
      vendor: "mcp",
      jsonSchema: { input: () => exact, output: () => exact },
      validate: (data: unknown) => standard().validate(data),
    },
  } as JsonInputSchema;
};


export function canvasConnectorSummary(value: JsonObject): string {
  const platform = value.provider === "moodle" ? "Moodle" : "Canvas";
  if (value.ok === false) return `Morrow could not complete the ${platform} request.`;
  if (value.schema === "morrow.canvas-connector.health.v1") {
    const bridge = isJsonObject(value.bridge) ? value.bridge : null;
    const problem = bridge && isJsonObject(bridge.problem) ? bridge.problem : null;
    if (typeof problem?.message === "string") return `Morrow checked the connection. ${problem.message}`;
    return value.ready === true
      ? "Morrow checked the connection. The extension is connected to Morrow."
      : "Morrow checked the connection. The extension is not connected to Morrow.";
  }
  if (value.schema === "morrow.canvas-bindings.v1") {
    return "Morrow checked the available Canvas connections.";
  }
  if (value.schema === "morrow.browser-bindings.v1") {
    return "Morrow checked the available learning-platform connections.";
  }
  if (value.schema === "morrow.bridge.edit-options.v1") {
    return "Morrow read the available Edit actions for this exact course connection.";
  }
  if (value.schema !== "morrow.canvas-connector.result.v1") {
    return "Morrow checked the Canvas connection.";
  }
  if (value.commandKind === "invoke_read") return `Morrow read ${platform} data.`;
  if (value.commandKind !== "invoke_write") return "Morrow checked the Canvas connection.";

  const browser = isJsonObject(value.result) ? value.result : null;
  const verification = browser && isJsonObject(browser.verification)
    && browser.verification.schema === "morrow.browser-verification.v1"
    ? browser.verification
    : null;
  if (verification?.status === "verified") {
    return `Morrow confirmed the ${platform} change with a fresh ${platform} check.`;
  }
  if (verification?.status === "mismatch") {
    return `Morrow read ${platform} again after this change, and ${platform} does not hold the approved result. The change failed. Do not repeat this change.`;
  }
  return "Morrow could not confirm this change. Ask your assistant to check the existing request. Do not repeat this change.";
}

// Canvas documents these counts as positive and the IP list as non-empty, but it saves a cleared
// value as 0 or [] (every new quiz starts that way) and accepts those values back, so the settings
// route takes them: a person can turn a setting off in the same form Canvas keeps it.
const NEW_QUIZ_CLEARED_COUNT_SETTINGS = [
  "quiz_quiz_settings_session_time_limit_in_seconds",
  "quiz_quiz_settings_multiple_attempts_max_attempts",
  "quiz_quiz_settings_multiple_attempts_cooling_period_seconds",
];

function withCanvasClearedSettings(properties: JsonObject): JsonObject {
  const next = { ...properties };
  for (const name of NEW_QUIZ_CLEARED_COUNT_SETTINGS) {
    const property = next[name];
    if (!isJsonObject(property)) continue;
    const { exclusiveMinimum: _exclusiveMinimum, ...rest } = property;
    next[name] = { ...rest, minimum: 0 };
  }
  const ips = next.quiz_quiz_settings_filters_ips;
  if (isJsonObject(ips)) {
    const { minItems: _minItems, ...rest } = ips;
    next.quiz_quiz_settings_filters_ips = rest;
  }
  return next;
}

export function newQuizSettingsWriteSchema(inputSchema: JsonSchema): JsonObject {
  const schema = augmentBridgeInputSchema(inputSchema);
  return {
    ...schema,
    properties: {
      ...withCanvasClearedSettings(isJsonObject(schema.properties) ? schema.properties : {}),
      morrow_new_quiz_settings_guard: {
        type: "object",
        description: "Fresh complete quiz_settings digest from morrow_plan_new_quiz_settings. Required when this request changes a New Quiz setting.",
        properties: { current_quiz_settings_sha256: { type: "string", pattern: "^[0-9a-f]{64}$" } },
        required: ["current_quiz_settings_sha256"],
        additionalProperties: false,
      },
    },
  };
}

export function newQuizItemWriteSchema(inputSchema: JsonSchema): JsonObject {
  const schema = augmentBridgeInputSchema(inputSchema, true);
  return {
    ...schema,
    properties: {
      ...(isJsonObject(schema.properties) ? schema.properties : {}),
      morrow_new_quiz_item_position_guard: {
        type: "object",
        description: "Complete current and expected New Quiz item order from the reviewed reorder planner. Required when this request changes item_position.",
        properties: {
          kind: { const: "new_quiz_item_position" },
          before_item_ids_sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
          expected_item_ids: {
            type: "array", minItems: 1, maxItems: 10_000, uniqueItems: true,
            items: { type: "string", pattern: "^[1-9][0-9]{0,18}$" },
          },
          expected_item_ids_sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
        },
        required: ["kind", "before_item_ids_sha256", "expected_item_ids", "expected_item_ids_sha256"],
        additionalProperties: false,
      },
      morrow_new_quiz_item_base_guard: {
        type: "object",
        description: "Freshness fence over the item entry fields this request replaces. Optional; when present the connector refuses the change if those fields moved in Canvas after the read.",
        properties: {
          kind: { const: "new_quiz_item_base" },
          changed_fields_sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
        },
        required: ["kind", "changed_fields_sha256"],
        additionalProperties: false,
      },
    },
  };
}

export function newQuizItemLifecycleWriteSchema(inputSchema: JsonSchema): JsonObject {
  const schema = augmentBridgeInputSchema(inputSchema);
  const digest = { type: "string", pattern: "^[0-9a-f]{64}$" };
  return {
    ...schema,
    properties: {
      ...(isJsonObject(schema.properties) ? schema.properties : {}),
      morrow_new_quiz_item_lifecycle_guard: {
        description: "Fresh complete item-list state from a New Quiz lifecycle planner. Required for item create and delete.",
        oneOf: [
          {
            type: "object",
            properties: {
              kind: { const: "create" },
              before_items_sha256: digest,
              payload_sha256: digest,
            },
            required: ["kind", "before_items_sha256", "payload_sha256"],
            additionalProperties: false,
          },
          {
            type: "object",
            properties: {
              kind: { const: "delete" },
              before_items_sha256: digest,
              target_item_sha256: digest,
              item_id: { type: "string", pattern: "^[1-9][0-9]{0,18}$" },
              entry_type: { const: "Item" },
            },
            required: ["kind", "before_items_sha256", "target_item_sha256", "item_id", "entry_type"],
            additionalProperties: false,
          },
        ],
      },
    },
  };
}

export function newQuizLifecycleWriteSchema(inputSchema: JsonSchema): JsonObject {
  const schema = augmentBridgeInputSchema(inputSchema);
  const digest = { type: "string", pattern: "^[0-9a-f]{64}$" };
  return {
    ...schema,
    properties: {
      ...(isJsonObject(schema.properties) ? schema.properties : {}),
      morrow_new_quiz_lifecycle_guard: {
        description: "Fresh complete course quiz membership from a reviewed New Quiz lifecycle plan.",
        oneOf: [
          {
            type: "object",
            properties: {
              kind: { const: "create" },
              before_quiz_ids: { type: "array", maxItems: 10_000, uniqueItems: true, items: { type: "string", pattern: "^[1-9][0-9]{0,18}$" } },
              before_quiz_ids_sha256: digest, payload_sha256: digest,
            },
            required: ["kind", "before_quiz_ids", "before_quiz_ids_sha256", "payload_sha256"],
            additionalProperties: false,
          },
          {
            type: "object",
            properties: {
              kind: { const: "delete" }, before_quiz_ids_sha256: digest, target_quiz_sha256: digest,
              before_quiz_ids: { type: "array", maxItems: 10_000, uniqueItems: true, items: { type: "string", pattern: "^[1-9][0-9]{0,18}$" } },
              target_items_sha256: digest, target_assignment_sha256: digest,
              quiz_id: { type: "string", pattern: "^[1-9][0-9]{0,18}$" },
            },
            required: ["kind", "before_quiz_ids", "before_quiz_ids_sha256", "target_quiz_sha256", "target_items_sha256", "target_assignment_sha256", "quiz_id"],
            additionalProperties: false,
          },
        ],
      },
    },
  };
}

export function newQuizEffectWriteSchema(inputSchema: JsonSchema): JsonObject {
  const schema = augmentBridgeInputSchema(inputSchema);
  return {
    ...schema,
    properties: {
      ...(isJsonObject(schema.properties) ? schema.properties : {}),
      morrow_new_quiz_effect_guard: {
        type: "object",
        properties: {
          kind: { enum: ["accommodation", "report"] },
          payload_sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
        },
        required: ["kind", "payload_sha256"],
        additionalProperties: false,
      },
    },
  };
}

function boundedCanvasRateNumber(value: unknown): number | undefined {
  const number = typeof value === "string" && value.length <= 64
    && /^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/u.test(value.trim())
    ? Number(value)
    : value;
  return typeof number === "number" && Number.isFinite(number) && number >= 0 && number <= 1_000_000
    ? number : undefined;
}

function canvasResponseRate(value: JsonObject): JsonObject | undefined {
  if (value.schema !== "morrow.canvas-connector.result.v1" || value.provider !== "canvas"
    || !["invoke_read", "invoke_write"].includes(String(value.commandKind)) || !isJsonObject(value.result)
    || value.result.schema !== "morrow.canvas-browser-result.v1") return undefined;
  const requestCost = boundedCanvasRateNumber(value.result.requestCost);
  const rateLimitRemaining = boundedCanvasRateNumber(value.result.rateLimitRemaining);
  if (requestCost === undefined && rateLimitRemaining === undefined) return undefined;
  return {
    schema: "morrow.canvas-rate.v1",
    ...(requestCost === undefined ? {} : { requestCost }),
    ...(rateLimitRemaining === undefined ? {} : { rateLimitRemaining }),
  };
}

function toolResult(value: JsonObject) {
  const ok = value.ok !== false;
  const rate = canvasResponseRate(value);
  return {
    content: [{ type: "text" as const, text: canvasConnectorSummary(value) }],
    structuredContent: value,
    ...(rate ? { _meta: { "io.morrow/canvas-rate": rate } } : {}),
    ...(!ok ? { isError: true } : {}),
  };
}

function canvasIdInputSchema(): JsonObject {
  return {
    anyOf: [
      { type: "string", pattern: "^[1-9][0-9]{0,18}$" },
      { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    ],
  };
}

export function privateMoodleEnrolmentCandidateInputSchema(): JsonObject {
  return augmentBridgeInputSchema({
    type: "object",
    properties: {
      course_id: canvasIdInputSchema(),
      query: {
        type: "string",
        minLength: 1,
        maxLength: 200,
        description: "Exact full name as Moodle renders it in the native manual-enrolment candidate selector.",
      },
    },
    required: ["course_id", "query"],
    additionalProperties: false,
  }, false, false);
}

export function createCanvasConnectorMcpServer(runtime: CanvasConnectorRuntime, options: { readonly internalSourceCapability?: string; readonly learnerVaultPath?: string } = {}): McpServer {
  const server = new McpServer({ name: "morrow-canvas-connector", version: "1.0.0" });
  const privacy = new SourceMcpPrivacyBoundary({
    source: "canvas-connector-mcp",
    internalSourceCapability: options.internalSourceCapability,
    learnerVaultPath: options.learnerVaultPath,
    bindings: () => runtime.bindings(),
    acceptsCourseRequest: (name, args, binding) => runtime.acceptsPublicPrivacyScope(name, args, binding),
    loadRoster: (binding) => runtime.privacyRoster(binding),
  });
  const registerTool: typeof server.registerTool = ((...registration: Parameters<typeof server.registerTool>) => {
    const [name, config, callback] = registration;
    return server.registerTool(name, config, async (args, ctx) => await privacy.invoke(name,
      isJsonObject(args) ? args : {}, ctx.mcpReq._meta,
      async (resolved) => callback(resolved, ctx)) as Awaited<ReturnType<typeof callback>>);
  }) as typeof server.registerTool;

  const privateChatBase = {
    schema: z.literal("morrow.private-chat.exchange.v1"),
    sessionId: z.string().min(8).max(160).regex(/^[A-Za-z0-9_.:@-]+$/),
    assistantName: z.string().min(1).max(200),
  };
  registerTool("morrow_private_chat_exchange", {
    title: "Relay one local Private Chat exchange",
    description: "Internal Morrow control that waits on the authenticated local Bridge drawer. This tool is not a catalog capability.",
    inputSchema: z.discriminatedUnion("action", [
      z.strictObject({ ...privateChatBase, action: z.literal("listen") }),
      z.strictObject({
        ...privateChatBase,
        action: z.literal("reply_and_listen"),
        assistantReply: z.string().min(1).max(100_000),
        sourceBindingId: z.string().min(1).max(160).regex(/^[A-Za-z0-9_.:@-]+$/),
        courseId: z.string().regex(/^[1-9][0-9]{0,18}$/),
      }),
      z.strictObject({
        ...privateChatBase,
        action: z.literal("reply_at_limit"),
        assistantReply: z.string().min(1).max(100_000),
        sourceBindingId: z.string().min(1).max(160).regex(/^[A-Za-z0-9_.:@-]+$/),
        courseId: z.string().regex(/^[1-9][0-9]{0,18}$/),
      }),
      z.strictObject({
        ...privateChatBase,
        action: z.literal("labels"),
        sourceBindingId: z.string().min(1).max(160).regex(/^[A-Za-z0-9_.:@-]+$/),
        courseId: z.string().regex(/^[1-9][0-9]{0,18}$/),
        labelsById: z.record(z.string().regex(/^[A-Za-z0-9_.:@-]{1,160}$/), z.string().regex(/^Student A[1-9][0-9]{0,6}$/))
          .refine((labels) => Object.keys(labels).length >= 1 && Object.keys(labels).length <= 500),
      }),
    ]),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async (input, context) => toolResult(await runtime.privateChatExchange(input as unknown as JsonObject, context.mcpReq.signal)));

  registerTool("morrow_canvas_connector_health", {
    title: "Check the Chrome connection",
    description: "Report the local Morrow Canvas connector, full Canvas catalog, and signed-in browser-session state.",
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async () => toolResult(runtime.health()));
  registerTool("morrow_canvas_bindings", {
    title: "Show saved Canvas connections",
    description: "List the runtime-verified Canvas accounts available through the local Chrome connector.",
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async () => toolResult({ schema: "morrow.canvas-bindings.v1", ok: true, bindings: runtime.canvasBindings(), count: runtime.canvasBindings().length }));
  registerTool("morrow_browser_bindings", {
    title: "Show saved learning-platform connections",
    description: "List the runtime-verified Canvas and Moodle accounts available through the local Chrome connector.",
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async () => toolResult({ schema: "morrow.browser-bindings.v1", ok: true, bindings: runtime.bindings(), count: runtime.bindings().length }));
  registerTool("morrow_browser_edit_options", {
    title: "Show course Edit actions",
    description: "Read the current individual Edit and Review-only actions for one exact saved browser course connection.",
    inputSchema: z.strictObject({ source_binding_id: z.string().regex(BRIDGE_BINDING_ID_PATTERN) }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (input) => toolResult(await runtime.editOptions(input.source_binding_id)));
  registerTool("morrow_browser_edit_policy_set", {
    title: "Set selected course Edit access",
    description: "Internal Morrow control for one current set of exact browser course bindings. This tool is not a catalog capability.",
    inputSchema: z.discriminatedUnion("mode", [
      z.strictObject({
        mode: z.literal("edit"),
        selections: z.array(z.strictObject({
          sourceBindingId: z.string().min(1).max(160),
          expectedPolicyRevision: z.number().int().min(0),
          enabledCategories: z.array(z.string().min(1).max(160)).min(1).max(500),
        })).min(1).max(500),
        merge: z.literal(true).optional(),
      }),
      z.strictObject({
        mode: z.literal("plan"),
        selections: z.array(z.strictObject({
          sourceBindingId: z.string().min(1).max(160),
          expectedPolicyRevision: z.number().int().min(0),
        })).min(1).max(500),
      }),
    ]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async (input) => toolResult(await runtime.editPolicySet(input)));
  registerTool("morrow_browser_ui_state", {
    title: "Show reviews waiting in the Bridge popup",
    description: "Internal Morrow control that pushes the present list of reviews waiting for the person to the Bridge popup (D1b), the key the Bridge uses to sign a person's approval click, and who each learner label in a review is, for the review tab only. The Bridge never opens one of these by itself. This tool is not a catalog capability.",
    inputSchema: z.strictObject({
      reviews: z.array(z.strictObject({
        url: z.string().min(1).max(300),
        label: z.string().min(1).max(120),
      })).max(20),
      unresolved: z.array(z.strictObject({
        url: z.string().min(1).max(300),
        label: z.string().min(1).max(120),
      })).max(20).optional(),
      presence: z.strictObject({
        origin: z.string().min(1).max(40),
        key: z.string().length(43),
      }).optional(),
      learnerNames: z.array(z.strictObject({
        path: z.string().min(1).max(200),
        names: z.record(z.string().min(1).max(20), z.string().min(1).max(120)),
      })).max(20).optional(),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async (input) => toolResult(await runtime.uiState(input)));
  registerTool("morrow_bridge_maintenance", {
    title: "Maintain paired Morrow Bridge",
    description: "Internal Morrow control for authenticated paired-Bridge status, quiescence, recovery, and reload readback. This tool is not a catalog capability.",
    inputSchema: z.discriminatedUnion("action", [
      z.strictObject({ action: z.literal("status") }),
      z.strictObject({ action: z.literal("quiesce") }),
      z.strictObject({ action: z.literal("readback") }),
      z.strictObject({
        action: z.literal("commit"),
        previousManifestVersion: z.string().min(1).max(64).regex(/^(0|[1-9][0-9]*)(?:\.(0|[1-9][0-9]*)){0,3}$/),
        quiesceEpoch: z.string().min(16).max(256).regex(/^[A-Za-z0-9._-]+$/),
      }),
      z.strictObject({
        action: z.literal("resume"),
        quiesceEpoch: z.string().min(16).max(256).regex(/^[A-Za-z0-9._-]+$/),
        fileLayerRestored: z.literal(true),
      }),
      z.strictObject({
        action: z.literal("reload"),
        quiesceEpoch: z.string().min(16).max(256).regex(/^[A-Za-z0-9._-]+$/),
      }),
    ]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async (input) => toolResult(await runtime.bridgeMaintenance(input)));
  registerTool("morrow_bridge_restore_preimage", {
    title: "Fetch a private restore pre-image",
    description: "Internal Morrow control that reads the short-lived, unguarded field pre-image the Bridge kept for one guarded write, and can ask it to forget that entry. The values travel only to the local gateway, which encrypts them into the operation journal. This tool is not a catalog capability.",
    inputSchema: z.strictObject({
      operation_id: z.string().min(8).max(160),
      clear: z.boolean().optional(),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async (input) => toolResult(await runtime.restorePreimageGet(input)));
  registerTool("morrow_canvas_image_ocr", {
    title: "Read the words in one course image",
    description: "Internal Morrow read that OCRs one same-origin course image in the signed-in browser session and returns word text, span, and box only. It never returns pixels and is not a catalog capability.",
    inputSchema: z.strictObject({
      sourceBindingId: z.string().min(1).max(160).regex(BRIDGE_BINDING_ID_PATTERN),
      courseId: z.string().regex(/^[1-9][0-9]{0,18}$/),
      url: z.string().min(1).max(2_000),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async (input) => toolResult(await runtime.imageOcr(input as never)));
  registerTool("morrow_canvas_image_scrub", {
    title: "Paint the masked boxes over one course image",
    description: "Internal Morrow control that paints the exact masked word boxes in opaque black over one OCR handle, or clears the handle, and returns the scrubbed PNG with its digest. The words never come back and it is not a catalog capability.",
    inputSchema: z.union([
      z.strictObject({
        handle: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
        mask_indexes: z.array(z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)).max(2_000_000),
      }),
      z.strictObject({
        handle: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
        clear: z.literal(true),
      }),
    ]),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async (input) => toolResult(await runtime.imageScrub(input as never)));
  registerTool(PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL, {
    title: "Find one private Moodle enrolment candidate",
    description: "Internal Morrow read that resolves one exact full name through this course's native manual-enrolment candidate selector. Only the numeric Moodle user ID leaves the signed-in browser session.",
    inputSchema: fromJsonSchema(privateMoodleEnrolmentCandidateInputSchema()),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: {
      "io.morrow/capability": {
        family: "learner-data",
        provider: "moodle",
        sourcePath: "connector/extension/src/moodle-enrolment-executor.js",
        sourceExport: PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION,
        behavior: {
          readOnly: true, mutating: false, destructive: false, irreversible: false,
          supportsDryRun: false, supportsReadback: true, supportsUndo: false, supportsBatch: false,
          requiresBrowser: true, requiresLiveCanvas: false,
        },
        authority: { scopeClass: "course", approvalClass: "none", dataClass: "learner" },
        route: { backend: "canvas-connector", dispatchBackend: "chrome-session-connector", readbackBackend: "chrome-session-connector", comparator: "native-exact-query" },
        profiles: {
          "private-full": { state: "supported" },
          "public-canvas": { state: "profile_limited", reason: "This private source read is available only to Morrow's internal Moodle planning path." },
          sandbox: { state: "profile_limited", reason: "This read requires a signed-in Moodle session." },
          "read-only": { state: "supported" },
        },
        evidence: { transport: { state: "known" }, credentialBoundary: { state: "known" } },
      },
    },
  }, async (argumentsValue, context) => toolResult(await runtime.call(
    PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL,
    isJsonObject(argumentsValue) ? argumentsValue : {},
    context.mcpReq.signal,
  )));
  registerTool("canvas_send_private_conversation", {
    title: "Send reviewed Canvas Inbox message",
    description: "Internal Morrow route for one reviewed Canvas Inbox conversation or reply. Recipient identities and message content are private transport data and cannot be supplied through public Morrow capability arguments.",
    inputSchema: fromJsonSchema(augmentBridgeInputSchema({
      type: "object",
      properties: {
        course_id: canvasIdInputSchema(),
        privateConversation: {
          type: "object",
          properties: {
            schema: { const: "morrow.canvas-conversation.private.v1" },
            action: { enum: ["create", "reply"] },
            courseId: { type: "string", pattern: "^[1-9][0-9]{0,18}$" },
            recipients: {
              type: "array",
              minItems: 0,
              maxItems: 500,
              items: { type: "string", pattern: "^(?:[1-9][0-9]{0,18}|(?:course|section|group)_[1-9][0-9]{0,18}(?:_(?:students|teachers|tas|observers|designers))?)$" },
            },
            subject: { type: "string", maxLength: 255 },
            body: { type: "string", minLength: 1, maxLength: 1_000_000 },
            groupConversation: { type: "boolean" },
            forceNew: { type: "boolean" },
            conversationId: { type: "string", pattern: "^[1-9][0-9]{0,18}$" },
          },
          required: ["schema", "action", "courseId", "body"],
          additionalProperties: false,
        },
      },
      required: ["course_id", "privateConversation"],
      additionalProperties: false,
    })),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    _meta: {
      "io.morrow/capability": {
        family: "inbox",
        provider: "canvas",
        sourcePath: "connector/extension/src/canvas-conversations.js",
        sourceExport: "canvas.private.conversation.send.v1",
        behavior: {
          readOnly: false, mutating: true, destructive: false, irreversible: false,
          supportsDryRun: false, supportsReadback: true, supportsUndo: false, supportsBatch: false,
          requiresBrowser: true, requiresLiveCanvas: true,
        },
        authority: { scopeClass: "course", approvalClass: "standard", dataClass: "course" },
        route: { backend: "canvas-connector", dispatchBackend: "chrome-session-connector", readbackBackend: "chrome-session-connector", comparator: "conversation-message-id" },
        profiles: {
          "private-full": { state: "supported" },
          "public-canvas": { state: "profile_limited", reason: "This action requires a signed-in Canvas session." },
          sandbox: { state: "profile_limited", reason: "This action requires a signed-in Canvas session." },
          "read-only": { state: "profile_limited", reason: "This action changes a Canvas course." },
        },
        evidence: { transport: { state: "known" }, credentialBoundary: { state: "known" } },
      },
    },
  }, async (argumentsValue, context) => toolResult(await runtime.call("canvas_send_private_conversation", isJsonObject(argumentsValue) ? argumentsValue : {}, context.mcpReq.signal)));
  registerTool("canvas_transfer_course_file", {
    title: "Transfer reviewed Canvas file",
    description: "Internal Morrow route that transfers one staged, reviewed material through one Canvas upload route: a course, folder, group, person, assignment or quiz submission, submission comment, or a rubric CSV import. File bytes are private transport data and cannot be supplied in public tool arguments.",
    inputSchema: fromJsonSchema(augmentBridgeInputSchema({
      type: "object",
      properties: {
        course_id: canvasIdInputSchema(),
        upload_tool: { type: "string", pattern: "^canvas_[a-z0-9_]{1,160}$" },
        upload_arguments: {
          type: "object",
          additionalProperties: { type: "string", pattern: "^(?:[1-9][0-9]{0,18}|self)$" },
          maxProperties: 4,
        },
        filename: { type: "string", minLength: 1, maxLength: 255 },
        size_bytes: { type: "integer", minimum: 1, maximum: 1024 * 1024 },
        sha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
        content_type: { type: "string", pattern: "^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$" },
      },
      required: ["course_id", "upload_tool", "upload_arguments", "filename", "size_bytes", "sha256", "content_type"],
      additionalProperties: false,
    }, false, true)),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    _meta: {
      "io.morrow/capability": {
        family: "course-files",
        provider: "canvas",
        sourcePath: "connector/extension/src/canvas-file-transfer.js",
        sourceExport: "canvas.private.course_file.transfer.v1",
        behavior: {
          readOnly: false, mutating: true, destructive: false, irreversible: false,
          supportsDryRun: false, supportsReadback: true, supportsUndo: false, supportsBatch: false,
          requiresBrowser: true, requiresLiveCanvas: true,
        },
        authority: { scopeClass: "course-folder", approvalClass: "standard", dataClass: "course" },
        route: { backend: "canvas-connector", dispatchBackend: "chrome-session-connector", readbackBackend: "chrome-session-connector", comparator: "saved-file-bytes" },
        profiles: {
          "private-full": { state: "supported" },
          "public-canvas": { state: "profile_limited", reason: "This action requires a signed-in Canvas session." },
          sandbox: { state: "profile_limited", reason: "This action requires a signed-in Canvas session." },
          "read-only": { state: "profile_limited", reason: "This action changes a Canvas course." },
        },
        evidence: { transport: { state: "known" }, credentialBoundary: { state: "known" } },
      },
    },
  }, async (argumentsValue, context) => toolResult(await runtime.call("canvas_transfer_course_file", isJsonObject(argumentsValue) ? argumentsValue : {}, context.mcpReq.signal)));
  registerTool("canvas_create_new_quiz_hot_spot", {
    title: "Create reviewed New Quiz Hot Spot question",
    description: "Internal Morrow route that creates one reviewed New Quizzes Hot Spot question with its reviewed image. Canvas requires a signed media upload URL, one PUT of the exact image bytes, and a create that carries that URL without its query string. Image bytes are private transport data and cannot be supplied in public tool arguments.",
    inputSchema: fromJsonSchema(augmentBridgeInputSchema({
      type: "object",
      properties: {
        course_id: { type: "string", pattern: "^[1-9][0-9]{0,18}$" },
        assignment_id: { type: "string", pattern: "^[1-9][0-9]{0,18}$" },
        item: { type: "object" },
        before_items_sha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
        payload_sha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
        filename: { type: "string", minLength: 1, maxLength: 255 },
        size_bytes: { type: "integer", minimum: 1, maximum: 1024 * 1024 },
        sha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
        content_type: { type: "string", enum: ["image/png", "image/jpeg", "image/gif"] },
      },
      required: ["course_id", "assignment_id", "item", "before_items_sha256", "payload_sha256", "filename", "size_bytes", "sha256", "content_type"],
      additionalProperties: false,
    }, false, true)),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    _meta: {
      "io.morrow/capability": {
        family: "new-quizzes",
        provider: "canvas",
        sourcePath: "connector/extension/src/canvas-new-quiz-hot-spot.js",
        sourceExport: "canvas.private.new_quiz.hot_spot.create.v1",
        behavior: {
          readOnly: false, mutating: true, destructive: false, irreversible: false,
          supportsDryRun: false, supportsReadback: true, supportsUndo: false, supportsBatch: false,
          requiresBrowser: true, requiresLiveCanvas: true,
        },
        authority: { scopeClass: "course-quiz", approvalClass: "standard", dataClass: "course" },
        route: { backend: "canvas-connector", dispatchBackend: "chrome-session-connector", readbackBackend: "chrome-session-connector", comparator: "new-quiz-item-membership" },
        profiles: {
          "private-full": { state: "supported" },
          "public-canvas": { state: "profile_limited", reason: "This action requires a signed-in Canvas session." },
          sandbox: { state: "profile_limited", reason: "This action requires a signed-in Canvas session." },
          "read-only": { state: "profile_limited", reason: "This action changes a Canvas course." },
        },
        evidence: { transport: { state: "known" }, credentialBoundary: { state: "known" } },
      },
    },
  }, async (argumentsValue, context) => toolResult(await runtime.call("canvas_create_new_quiz_hot_spot", isJsonObject(argumentsValue) ? argumentsValue : {}, context.mcpReq.signal)));

  for (const tool of canvasCatalogTools(runtime.catalog)) {
    registerTool(tool.name, {
      ...(tool.title ? { title: tool.title } : {}),
      ...(tool.description ? { description: tool.description } : {}),
      inputSchema: fromJsonSchema(tool.name === "canvas_update_single_quiz" ? newQuizSettingsWriteSchema(tool.inputSchema)
        : tool.name === "canvas_update_quiz_item" ? newQuizItemWriteSchema(tool.inputSchema)
        : ["canvas_create_quiz_item", "canvas_delete_quiz_item"].includes(tool.name) ? newQuizItemLifecycleWriteSchema(tool.inputSchema)
        : ["canvas_create_new_quiz", "canvas_delete_new_quiz"].includes(tool.name) ? newQuizLifecycleWriteSchema(tool.inputSchema)
        : ["canvas_set_course_level_accommodations", "canvas_set_quiz_level_accommodations", "canvas_create_quiz_report_course_id_quizzes_assignment_id_reports_post"].includes(tool.name) ? newQuizEffectWriteSchema(tool.inputSchema)
        : augmentBridgeInputSchema(tool.inputSchema, [
          "canvas_update_create_page_courses",
          "canvas_edit_assignment",
          "canvas_update_topic_courses",
        ].includes(tool.name), false, tool.name === "canvas_update_create_page_courses", false, tool.name === "canvas_show_page_courses"),
      sourceLearnerIdentifierFields(tool.name)),
      ...(tool.annotations ? { annotations: tool.annotations } : {}),
      _meta: { "io.morrow/capability": tool.capability },
    }, async (argumentsValue, context) => toolResult(await runtime.call(tool.name, isJsonObject(argumentsValue) ? argumentsValue : {}, context.mcpReq.signal)));
  }
  for (const tool of canvasBrowserCatalogTools(runtime.canvasBrowserCatalog)) {
    registerTool(tool.name, {
      ...(tool.title ? { title: tool.title } : {}),
      ...(tool.description ? { description: tool.description } : {}),
      inputSchema: fromJsonSchema(augmentBridgeInputSchema(tool.inputSchema, false, false)),
      ...(tool.annotations ? { annotations: tool.annotations } : {}),
      _meta: { "io.morrow/capability": tool.capability },
    }, async (argumentsValue, context) => toolResult(await runtime.call(tool.name, isJsonObject(argumentsValue) ? argumentsValue : {}, context.mcpReq.signal)));
  }
  for (const tool of moodleCatalogTools(runtime.moodleCatalog)) {
    registerTool(tool.name, {
      ...(tool.title ? { title: tool.title } : {}),
      ...(tool.description ? { description: tool.description } : {}),
      inputSchema: fromJsonSchema(augmentBridgeInputSchema(
        tool.inputSchema,
        false,
        tool.name === "moodle_create_resource_file" || tool.name === "moodle_create_folder_file" || tool.name === "moodle_create_imscp_package" || tool.name === "moodle_create_scorm_package" || tool.name === "moodle_replace_resource_file" || tool.name === "moodle_replace_scorm_package" || tool.name === "moodle_create_h5pactivity" || tool.name === "moodle_replace_h5pactivity_package",
        false,
        tool.name === "moodle_add_folder_files",
      )),
      ...(tool.annotations ? { annotations: tool.annotations } : {}),
      _meta: { "io.morrow/capability": tool.capability },
    }, async (argumentsValue, context) => toolResult(await runtime.call(tool.name, isJsonObject(argumentsValue) ? argumentsValue : {}, context.mcpReq.signal)));
  }
  return server;
}

import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  BRIDGE_PROTOCOL_VERSION,
  BRIDGE_SCHEMAS,
  MAX_BRIDGE_MESSAGE_BYTES,
  augmentBridgeInputSchema,
  matchesBridgeEditPermission,
  normalizeBridgeMaintenanceControl,
  normalizeBridgeRestorePreimageGetArgs,
  normalizeBridgeRestorePreimageGetReply,
  normalizeBridgeEditOptionsResult,
  normalizeBridgeEditPolicySet,
  normalizeBridgeUiState,
  normalizeBridgePrivateAttachment,
  normalizeBridgePrivateConversation,
  normalizeBridgeBindings,
  parseBridgeClientMessage,
  parseBridgeHello,
  parseBridgeResult,
  serializeBridgeMessage,
  splitBridgeCallArguments,
} from "../src/index.js";
// The five "do not ask again" durations (D3) are kept by hand in this package and in the
// extension's own settings list. A test below proves the two lists still agree.

const digest = "a".repeat(64);
const assignmentOperationKey = "PUT /v1/courses/{course_id}/assignments/{id}#edit_assignment";
const pageOperationKey = "PUT /v1/courses/{course_id}/pages/{url_or_id}#update_create_page_courses";
const newQuizItemOperationKey = "PATCH /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items/{item_id}#update_quiz_item";
const classicQuizOperationKey = "PUT /v1/courses/{course_id}/quizzes/{id}#edit_quiz";
const classicQuizQuestionOperationKey = "PUT /v1/courses/{course_id}/quizzes/{quiz_id}/questions/{id}#update_existing_quiz_question";
const assignmentImageAltGuard = {
  kind: "assignment_image_alt",
  course_id: "42",
  assignment_id: "9",
  body_sha256: "c".repeat(64),
  protected_state_sha256: "d".repeat(64),
  image_index: 1,
  image_start: 3,
  image_end: 21,
  image_tag_sha256: "e".repeat(64),
  image_src_sha256: "f".repeat(64),
  alt_text: "Cell membrane diagram",
  decorative: false,
};

function assignmentBinding(expiresAt?: number) {
  return {
    sourceBindingId: "canvas-assignment-42",
    provider: "canvas" as const,
    courseId: "42",
    runtimeVerified: true,
    editPermission: {
      schema: "morrow.bridge.edit-permission.v1" as const,
      revision: 1,
      scopeDigest: "b".repeat(64),
      catalogDigest: digest,
      sourceBindingId: "canvas-assignment-42",
      ...(expiresAt === undefined ? {} : { expiresAt }),
      enabledCategories: ["canvas_assignment_due_date"],
      rules: [{
        operationKey: assignmentOperationKey,
        toolName: "canvas_edit_assignment",
        allowedChangedFields: ["assignment_due_at"],
      }],
    },
  };
}

function assignmentImageAltBinding() {
  return {
    sourceBindingId: "canvas-assignment-42",
    provider: "canvas" as const,
    courseId: "42",
    runtimeVerified: true,
    editPermission: {
      schema: "morrow.bridge.edit-permission.v1" as const,
      revision: 1,
      scopeDigest: "b".repeat(64),
      catalogDigest: digest,
      sourceBindingId: "canvas-assignment-42",
      enabledCategories: ["canvas_assignment_image_alt"],
      rules: [{
        operationKey: assignmentOperationKey,
        toolName: "canvas_edit_assignment",
        allowedChangedFields: [],
        requiresCanvasContentGuard: true,
        canvasContentGuardKind: "assignment_image_alt" as const,
      }],
    },
  };
}

const legacyPageTextGuard = {
  kind: "text",
  page_id: "91",
  revision_id: "2",
  body_sha256: "a".repeat(64),
  fields: { url: "lesson", title: "Cells", published: true, front_page: false, editing_roles: "teachers", publish_at: null },
  find_text: "Cells", replace_text: "Cell",
};

const pageTextGuard = { ...legacyPageTextGuard, kind: "page_text", course_id: "42" };

function legacyPageTextBinding() {
  return {
    sourceBindingId: "canvas-page-42",
    provider: "canvas" as const,
    courseId: "42",
    runtimeVerified: true,
    editPermission: {
      schema: "morrow.bridge.edit-permission.v1" as const,
      revision: 1,
      scopeDigest: "b".repeat(64),
      catalogDigest: digest,
      sourceBindingId: "canvas-page-42",
      enabledCategories: ["canvas_page_content"],
      rules: [{ operationKey: pageOperationKey, toolName: "canvas_update_create_page_courses", allowedChangedFields: [], requiresPageGuard: true, pageGuardKind: "text" as const }],
    },
  };
}

function canonicalPageTextBinding() {
  return {
    ...legacyPageTextBinding(),
    editPermission: {
      ...legacyPageTextBinding().editPermission,
      rules: [{ operationKey: pageOperationKey, toolName: "canvas_update_create_page_courses", allowedChangedFields: [], requiresCanvasContentGuard: true, canvasContentGuardKind: "page_text" as const }],
    },
  };
}

describe("bridge protocol", () => {
  it("rejects ambiguous or extended client envelopes", () => {
    const result = {
      schema: BRIDGE_SCHEMAS.result,
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      requestId: "request:strict-result-1",
      operationId: "operation:strict-result-1",
      generation: 1,
      ok: true,
      result: { ok: true },
      completedAt: 1,
    };
    expect(parseBridgeResult(result)).toMatchObject({ ok: true, result: { ok: true } });
    expect(() => parseBridgeResult({
      ...result,
      problem: { schema: "morrow.bridge.problem.v1", code: "unexpected", message: "Unexpected", recoverable: false },
    })).toThrow("cannot include a problem");
    expect(() => parseBridgeResult({ ...result, trusted: true })).toThrow("invalid schema");
    expect(() => parseBridgeResult({
      ...result,
      ok: false,
      result: undefined,
      problem: { schema: "morrow.bridge.problem.v1", code: "failed", message: "Failed", recoverable: false, trusted: true },
    })).toThrow("invalid schema");
    expect(() => parseBridgeHello({
      schema: BRIDGE_SCHEMAS.hello,
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      clientNonce: "b".repeat(64),
      serverNonce: "c".repeat(64),
      clientProof: "d".repeat(64),
      extensionId: "a".repeat(32),
      runtimeRevision: "revision-1",
      catalogDigest: digest,
      bindings: [],
      sentAt: 1,
      trusted: true,
    })).toThrow("invalid schema");
    expect(() => parseBridgeClientMessage({
      schema: BRIDGE_SCHEMAS.pong,
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      generation: 1,
      sentAt: 1,
      trusted: true,
    })).toThrow("unsupported fields");
  });

  it("admits only exact private Bridge maintenance controls", () => {
    expect(normalizeBridgeMaintenanceControl({ action: "quiesce" })).toEqual({ action: "quiesce" });
    expect(normalizeBridgeMaintenanceControl({
      action: "commit",
      previousManifestVersion: "1.0.1",
      quiesceEpoch: "quiesce-12345678-1234-1234-1234-123456789abc",
    })).toEqual({
      action: "commit",
      previousManifestVersion: "1.0.1",
      quiesceEpoch: "quiesce-12345678-1234-1234-1234-123456789abc",
    });
    expect(normalizeBridgeMaintenanceControl({
      action: "resume",
      quiesceEpoch: "quiesce-12345678-1234-1234-1234-123456789abc",
      fileLayerRestored: true,
    })).toEqual({
      action: "resume",
      quiesceEpoch: "quiesce-12345678-1234-1234-1234-123456789abc",
      fileLayerRestored: true,
    });
    expect(() => normalizeBridgeMaintenanceControl({ action: "resume", quiesceEpoch: "quiesce-12345678-1234", fileLayerRestored: false }))
      .toThrow("bridge maintenance control");
    expect(() => normalizeBridgeMaintenanceControl({ action: "status", path: "/tmp/bridge" }))
      .toThrow("unsupported fields");
    expect(() => normalizeBridgeMaintenanceControl({ action: "commit", previousManifestVersion: "latest", quiesceEpoch: "quiesce-12345678-1234-1234" }))
      .toThrow("commit is invalid");
  });

  it("admits one exact private Moodle file attachment without placing bytes in public arguments", () => {
    const bytes = Buffer.from("Morrow private file\n", "utf8");
    const attachment = {
      schema: "morrow.private-file-attachment.v1",
      handle: "file:resource-42",
      manifest: {
        filename: "week-1.txt",
        size_bytes: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
      bytes_base64: bytes.toString("base64"),
    };
    expect(normalizeBridgePrivateAttachment(attachment)).toEqual(attachment);
    const canvasAttachment = { ...attachment, content_type: "text/plain" };
    expect(normalizeBridgePrivateAttachment(canvasAttachment)).toEqual(canvasAttachment);
    expect(() => normalizeBridgePrivateAttachment({ ...attachment, content_type: "Text/Plain" }))
      .toThrow("privateAttachment.content_type is invalid");
    const zeroBytes = Buffer.alloc(3);
    const binaryAttachment = {
      ...attachment,
      manifest: { filename: "binary.bin", size_bytes: zeroBytes.byteLength, sha256: createHash("sha256").update(zeroBytes).digest("hex") },
      bytes_base64: zeroBytes.toString("base64"),
    };
    expect(normalizeBridgePrivateAttachment(binaryAttachment)).toEqual(binaryAttachment);
    expect(() => normalizeBridgePrivateAttachment({
      ...attachment,
      manifest: { ...attachment.manifest, sha256: "f".repeat(64) },
    })).toThrow("privateAttachment bytes do not match the manifest");
    expect(() => normalizeBridgePrivateAttachment({
      ...attachment,
      handle: ` ${attachment.handle}`,
    })).toThrow("privateAttachment.handle is invalid");
    const schema = augmentBridgeInputSchema({ type: "object", properties: {}, additionalProperties: false }, false, true);
    expect((schema.properties as Record<string, unknown>).privateAttachment).toBeTruthy();
  });

  it("admits only resolved Canvas Inbox payloads", () => {
    const exactBody = "\n  Preserve this indentation.  \n";
    const create = {
      schema: "morrow.canvas-conversation.private.v1",
      action: "create",
      courseId: "42",
      recipients: ["27", "group_9_students", "section_4_tas", "course_42_teachers"],
      subject: "Week 3",
      body: exactBody,
      groupConversation: true,
    } as const;
    expect(normalizeBridgePrivateConversation(create)).toEqual(create);
    expect(normalizeBridgePrivateConversation(create).body).toBe(exactBody);
    expect(normalizeBridgePrivateConversation({
      schema: "morrow.canvas-conversation.private.v1",
      action: "reply",
      courseId: 42,
      conversationId: "91",
      body: "Thanks for the update.",
    })).toEqual({
      schema: "morrow.canvas-conversation.private.v1",
      action: "reply",
      courseId: "42",
      conversationId: "91",
      recipients: [],
      body: "Thanks for the update.",
    });
    expect(() => normalizeBridgePrivateConversation({ ...create, recipients: ["Student_A1"] }))
      .toThrow("privateConversation.recipients");
    expect(() => normalizeBridgePrivateConversation({ ...create, recipients: ["27", "27"] }))
      .toThrow("must be unique");
    expect(() => normalizeBridgePrivateConversation({ ...create, rawRecipientId: "27" }))
      .toThrow("unsupported fields");
    expect(() => normalizeBridgePrivateConversation({ ...create, body: " \n\t " }))
      .toThrow("privateConversation.body");
    expect(() => normalizeBridgePrivateConversation({ ...create, body: "é".repeat((MAX_BRIDGE_MESSAGE_BYTES / 2) + 1) }))
      .toThrow("UTF-8 bytes");
  });

  it("accepts one profile instance and an explicit takeover in a hello, and nothing looser", () => {
    const hello = {
      schema: BRIDGE_SCHEMAS.hello,
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      clientNonce: "b".repeat(64),
      serverNonce: "c".repeat(64),
      clientProof: "d".repeat(64),
      extensionId: "a".repeat(32),
      runtimeRevision: "revision-1",
      catalogDigest: digest,
      bindings: [],
      sentAt: 1,
    };
    expect(parseBridgeHello({ ...hello, instanceId: "profile-owner-0001", takeover: true })).toMatchObject({ instanceId: "profile-owner-0001", takeover: true });
    expect(parseBridgeHello(hello)).not.toHaveProperty("instanceId");
    expect(parseBridgeHello(hello)).not.toHaveProperty("takeover");
    expect(() => parseBridgeHello({ ...hello, takeover: false })).toThrow("takeover");
    expect(() => parseBridgeHello({ ...hello, takeover: "yes" })).toThrow("takeover");
    expect(() => parseBridgeHello({ ...hello, instanceId: "short" })).toThrow("instanceId");
    expect(() => parseBridgeHello({ ...hello, instanceId: "profile owner with spaces" })).toThrow("instanceId");
  });

  it("normalizes and sorts binding snapshots", () => {
    expect(normalizeBridgeBindings([
      { sourceBindingId: "canvas:22", provider: "canvas", courseId: "42", runtimeVerified: true },
      { sourceBindingId: "a-binding", provider: "canvas", runtimeVerified: false },
    ]).map((binding) => binding.sourceBindingId)).toEqual(["a-binding", "canvas:22"]);
  });

  it("rejects unknown binding fields while admitting declared edit categories", () => {
    expect(() => normalizeBridgeBindings([
      { sourceBindingId: "canvas:22", provider: "canvas", runtimeVerified: true, tenantId: "t-1" },
    ])).toThrow("bridge binding has unsupported fields");
    expect(normalizeBridgeBindings([
      {
        sourceBindingId: "canvas:22",
        provider: "canvas",
        courseId: "42",
        runtimeVerified: true,
        editCategories: [{ id: "pages", label: "Pages", description: "Page content." }],
      },
    ])).toEqual([
      expect.objectContaining({
        sourceBindingId: "canvas:22",
        editCategories: [{ id: "pages", label: "Pages", description: "Page content." }],
      }),
    ]);
  });

  it("keeps 500 ordinary binding summaries below the bridge limit and reads full options on demand", () => {
    const bindings = Array.from({ length: 500 }, (_, index) => {
      const sourceBindingId = `canvas:course-${index + 1}`;
      return {
        sourceBindingId,
        provider: "canvas" as const,
        courseId: String(index + 1),
        catalogDigest: digest,
        editPolicyRevision: 1,
        editOptionsAvailable: true as const,
        editPermission: {
          schema: "morrow.bridge.edit-permission.v1" as const,
          revision: 1,
          scopeDigest: "b".repeat(64),
          catalogDigest: digest,
          sourceBindingId,
        },
        runtimeVerified: true,
      };
    });
    const serialized = serializeBridgeMessage({
      schema: BRIDGE_SCHEMAS.hello,
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      clientNonce: "b".repeat(64),
      serverNonce: "c".repeat(64),
      clientProof: "d".repeat(64),
      extensionId: "a".repeat(32),
      runtimeRevision: "revision-1",
      catalogDigest: digest,
      bindings,
      sentAt: 1,
    });
    expect(Buffer.byteLength(serialized)).toBeLessThan(MAX_BRIDGE_MESSAGE_BYTES);
    const sourceBindingId = bindings[0]!.sourceBindingId;
    const details = normalizeBridgeEditOptionsResult({
      schema: "morrow.bridge.edit-options.v1",
      sourceBindingId,
      provider: "canvas",
      catalogDigest: digest,
      policyRevision: 1,
      runtimeVerified: true,
      options: Array.from({ length: 500 }, (_, index) => ({
        id: `action:canvas:operation${index + 1}`,
        group: "Canvas course actions",
        label: `Operation ${index + 1}`,
        description: "A bounded course-scoped action.",
        availability: "edit",
      })),
      editPermission: {
        schema: "morrow.bridge.edit-permission.v1",
        revision: 1,
        scopeDigest: "b".repeat(64),
        catalogDigest: digest,
        sourceBindingId,
        enabledCategories: ["action:canvas:operation1"],
        rules: [{ operationKey: "PUT /v1/courses/{course_id}/items/{id}#edit", toolName: "canvas_edit_item", allowedChangedFields: ["title"] }],
      },
    }, sourceBindingId);
    expect(details.options).toHaveLength(500);
    expect(details.editPermission?.rules).toHaveLength(1);
  });

  it("accepts the six option facts and refuses an unknown value for each", () => {
    const baseOption = {
      id: "action:canvas:operation1",
      group: "Canvas course actions",
      label: "Operation 1",
      description: "A bounded course-scoped action.",
      availability: "edit" as const,
    };
    const withFacts = {
      ...baseOption,
      area: "assignments" as const,
      kind: "edit" as const,
      reach: "course" as const,
      learnerVisible: false,
      routine: true,
      rememberable: true,
    };
    const details = normalizeBridgeEditOptionsResult({
      schema: "morrow.bridge.edit-options.v1",
      sourceBindingId: "canvas:22",
      provider: "canvas",
      catalogDigest: digest,
      policyRevision: 1,
      runtimeVerified: true,
      options: [withFacts],
    }, "canvas:22");
    expect(details.options[0]).toMatchObject({
      area: "assignments",
      kind: "edit",
      reach: "course",
      learnerVisible: false,
      routine: true,
      rememberable: true,
    });
    const resultWith = (option: Record<string, unknown>) => normalizeBridgeEditOptionsResult({
      schema: "morrow.bridge.edit-options.v1",
      sourceBindingId: "canvas:22",
      provider: "canvas",
      catalogDigest: digest,
      policyRevision: 1,
      runtimeVerified: true,
      options: [option],
    }, "canvas:22");
    expect(() => resultWith({ ...baseOption, area: "modules" })).toThrow(/area is invalid/);
    expect(() => resultWith({ ...baseOption, kind: "delete" })).toThrow(/kind is invalid/);
    expect(() => resultWith({ ...baseOption, reach: "site" })).toThrow(/reach is invalid/);
    expect(() => resultWith({ ...baseOption, learnerVisible: "yes" })).toThrow(/learnerVisible is invalid/);
    expect(() => resultWith({ ...baseOption, routine: "yes" })).toThrow(/routine is invalid/);
    expect(() => resultWith({ ...baseOption, rememberable: "yes" })).toThrow(/rememberable is invalid/);
  });

  it("accepts one exact Moodle binding without accepting a cross-site course", () => {
    expect(normalizeBridgeBindings([{
      sourceBindingId: "moodle:course:42",
      provider: "moodle",
      courseId: "42",
      origin: "https://school.example",
      siteUrl: "https://school.example/moodle",
      runtimeVerified: true,
    }])).toMatchObject([{ provider: "moodle", courseId: "42", siteUrl: "https://school.example/moodle" }]);
    expect(() => normalizeBridgeBindings([{
      sourceBindingId: "moodle:course:42",
      provider: "moodle",
      courseId: "42",
      origin: "https://school.example",
      siteUrl: "https://other.example/moodle",
      runtimeVerified: true,
    }])).toThrow("siteUrl");
  });

  it("validates an authenticated hello", () => {
    const hello = parseBridgeHello({
      schema: BRIDGE_SCHEMAS.hello,
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      clientNonce: "b".repeat(64),
      serverNonce: "c".repeat(64),
      clientProof: "d".repeat(64),
      extensionId: "a".repeat(32),
      runtimeRevision: "revision-1",
      catalogDigest: digest,
      bindings: [],
      sentAt: 1,
    });
    expect(hello.catalogDigest).toBe(digest);
  });

  it("adds routing controls without weakening an additionalProperties false schema", () => {
    const schema = augmentBridgeInputSchema({
      type: "object",
      properties: { course_id: { type: "string" } },
      required: ["course_id"],
      additionalProperties: false,
    });
    expect((schema.properties as Record<string, unknown>)._morrow).toBeTruthy();
    expect(schema.additionalProperties).toBe(false);
  });

  it("strips local routing controls before donor execution", () => {
    const split = splitBridgeCallArguments({
      course_id: "42",
      _morrow: {
        source_binding_id: "binding-42",
        operation_id: "operation:12345678",
        outer_grant: {
          plan_digest: digest,
          approval_grant_digest: "b".repeat(64),
          effect_receipt_id: "effect:12345678",
          dispatch_attempt: 1,
          gateway_process_id: "gateway:12345678",
          authorization: {
            kind: "edit_scope",
            policy_digest: "c".repeat(64),
            policy_revision: 3,
          },
        },
      },
    });
    expect(split.arguments).toEqual({ course_id: "42" });
    expect(split.options).toEqual({
      sourceBindingId: "binding-42",
      operationId: "operation:12345678",
      outerGrant: {
        planDigest: digest,
        approvalGrantDigest: "b".repeat(64),
        effectReceiptId: "effect:12345678",
        dispatchAttempt: 1,
        gatewayProcessId: "gateway:12345678",
        authorization: {
          kind: "edit_scope",
          policyDigest: "c".repeat(64),
          policyRevision: 3,
        },
      },
    });
  });

  it("admits one guarded Assignment image repair and refuses an ambiguous legacy guard", () => {
    const input = {
      course_id: "42",
      id: "9",
      _morrow: {
        source_binding_id: "canvas-assignment-42",
        canvas_content_guard: assignmentImageAltGuard,
      },
    };
    const split = splitBridgeCallArguments(input);
    expect(split.arguments).toEqual({ course_id: "42", id: "9" });
    expect(split.options.canvasContentGuard).toEqual(assignmentImageAltGuard);
    expect(matchesBridgeEditPermission(assignmentImageAltBinding(), {
      provider: "canvas",
      catalogDigest: digest,
      operationKey: assignmentOperationKey,
      toolName: "canvas_edit_assignment",
      arguments: { course_id: "42", id: "9", morrow_canvas_content_guard: assignmentImageAltGuard },
    })).toBe(true);
    expect(matchesBridgeEditPermission(assignmentBinding(), {
      provider: "canvas",
      catalogDigest: digest,
      operationKey: assignmentOperationKey,
      toolName: "canvas_edit_assignment",
      arguments: { course_id: "42", id: "9", morrow_canvas_content_guard: assignmentImageAltGuard },
    })).toBe(false);
    expect(() => splitBridgeCallArguments({
      ...input,
      _morrow: {
        ...input._morrow,
        page_guard: {
          kind: "text", page_id: "91", revision_id: "1", body_sha256: "a".repeat(64),
          fields: { url: "lesson", title: "Cells", published: true, front_page: false, editing_roles: "teachers", publish_at: null },
          find_text: "Cells", replace_text: "Cell",
        },
      },
    })).toThrow("either a Canvas content guard or a legacy Page guard");
  });

  it("carries the plan-time body digest of a whole-body Assignment description update", () => {
    const expected = "c".repeat(64);
    const split = splitBridgeCallArguments({
      course_id: "42",
      id: "88",
      assignment_description: "<p>Explain active transport in two steps.</p>",
      _morrow: { source_binding_id: "canvas-assignment-42", operation_id: "operation:12345678", expected_body_sha256: expected },
    });
    expect(split.arguments).toEqual({ course_id: "42", id: "88", assignment_description: "<p>Explain active transport in two steps.</p>" });
    expect(split.options).toEqual({ sourceBindingId: "canvas-assignment-42", operationId: "operation:12345678", expectedBodySha256: expected });
    for (const invalid of ["C".repeat(64), "c".repeat(63), "c".repeat(65), ` ${"c".repeat(63)}`, "g".repeat(64), 42, null, ["c".repeat(64)]]) {
      expect(() => splitBridgeCallArguments({
        course_id: "42", id: "88", _morrow: { expected_body_sha256: invalid },
      }), JSON.stringify(invalid)).toThrow("_morrow.expected_body_sha256 must be 64 lowercase hexadecimal characters");
    }
    const schema = augmentBridgeInputSchema({ type: "object", properties: {}, additionalProperties: false });
    const properties = schema.properties as Record<string, { properties: Record<string, unknown>; additionalProperties?: boolean }>;
    expect(properties._morrow!.properties.expected_body_sha256).toMatchObject({ type: "string", pattern: "^[0-9a-f]{64}$" });
    expect(properties._morrow!.properties).not.toHaveProperty("live_axe");
    expect(properties._morrow!.properties).not.toHaveProperty("as_user_id");

    const pageSchema = augmentBridgeInputSchema({ type: "object", properties: {}, additionalProperties: false }, false, false, false, false, true);
    const pageMorrow = (pageSchema.properties as Record<string, { properties: Record<string, unknown>; additionalProperties?: boolean }>)._morrow!;
    expect(pageMorrow.additionalProperties).toBe(false);
    expect(pageMorrow.properties.live_axe).toMatchObject({ type: "boolean", const: true });
    expect(pageMorrow.properties.as_user_id).toMatchObject({ type: "string", pattern: "^[1-9][0-9]{0,18}$" });
  });

  it("admits one exact guarded New Quiz item image repair", () => {
    const guard = { ...assignmentImageAltGuard, kind: "new_quiz_item_image_alt", item_id: "12" };
    const binding = {
      ...assignmentImageAltBinding(),
      editPermission: {
        ...assignmentImageAltBinding().editPermission,
        enabledCategories: ["canvas_new_quiz_item_image_alt"],
        rules: [{
          operationKey: newQuizItemOperationKey,
          toolName: "canvas_update_quiz_item",
          allowedChangedFields: [],
          requiresCanvasContentGuard: true,
          canvasContentGuardKind: "new_quiz_item_image_alt" as const,
        }],
      },
    };
    const input = {
      provider: "canvas" as const,
      catalogDigest: digest,
      operationKey: newQuizItemOperationKey,
      toolName: "canvas_update_quiz_item",
      arguments: { course_id: "42", assignment_id: "9", item_id: "12", morrow_canvas_content_guard: guard },
    };
    expect(matchesBridgeEditPermission(binding, input)).toBe(true);
    expect(matchesBridgeEditPermission(binding, {
      ...input,
      arguments: { ...input.arguments, morrow_canvas_content_guard: { ...guard, unreviewed_field: "refused" } },
    })).toBe(false);
  });

  it("admits one exact guarded Classic Quiz description image repair", () => {
    const { assignment_id: _assignmentId, ...guardBase } = assignmentImageAltGuard;
    const guard = { ...guardBase, kind: "classic_quiz_description_image_alt", quiz_id: "77" };
    const binding = {
      ...assignmentImageAltBinding(),
      editPermission: {
        ...assignmentImageAltBinding().editPermission,
        enabledCategories: ["canvas_classic_quiz_description_image_alt"],
        rules: [{
          operationKey: classicQuizOperationKey,
          toolName: "canvas_edit_quiz",
          allowedChangedFields: [],
          requiresCanvasContentGuard: true,
          canvasContentGuardKind: "classic_quiz_description_image_alt" as const,
        }],
      },
    };
    const input = {
      provider: "canvas" as const,
      catalogDigest: digest,
      operationKey: classicQuizOperationKey,
      toolName: "canvas_edit_quiz",
      arguments: { course_id: "42", id: "77", morrow_canvas_content_guard: guard },
    };
    expect(matchesBridgeEditPermission(binding, input)).toBe(true);
    expect(matchesBridgeEditPermission(binding, {
      ...input,
      arguments: { ...input.arguments, quiz_description: "unreviewed" },
    })).toBe(false);
  });

  it("admits the exact provider answer field on a guarded Classic Quiz question repair", () => {
    const { assignment_id: _assignmentId, ...guardBase } = assignmentImageAltGuard;
    const guard = {
      ...guardBase,
      kind: "classic_quiz_question_image_alt",
      quiz_id: "77",
      question_id: "301",
      answer_id: "6656",
      answer_field: "html",
    };
    const binding = {
      ...assignmentImageAltBinding(),
      editPermission: {
        ...assignmentImageAltBinding().editPermission,
        enabledCategories: ["canvas_classic_quiz_question_image_alt"],
        rules: [{
          operationKey: classicQuizQuestionOperationKey,
          toolName: "canvas_update_existing_quiz_question",
          allowedChangedFields: [],
          requiresCanvasContentGuard: true,
          canvasContentGuardKind: "classic_quiz_question_image_alt" as const,
        }],
      },
    };
    const input = {
      provider: "canvas" as const,
      catalogDigest: digest,
      operationKey: classicQuizQuestionOperationKey,
      toolName: "canvas_update_existing_quiz_question",
      arguments: { course_id: "42", quiz_id: "77", id: "301", morrow_canvas_content_guard: guard },
    };
    expect(matchesBridgeEditPermission(binding, input)).toBe(true);
    expect(splitBridgeCallArguments({
      course_id: "42",
      quiz_id: "77",
      id: "301",
      _morrow: { source_binding_id: "canvas-assignment-42", canvas_content_guard: guard },
    }).options.canvasContentGuard).toEqual(guard);
  });

  it("admits only one exact guarded New Quiz choice or feedback image repair", () => {
    const guards = [
      { ...assignmentImageAltGuard, kind: "new_quiz_choice_image_alt", item_id: "12", choice_id: "choice:1" },
      { ...assignmentImageAltGuard, kind: "new_quiz_answer_feedback_image_alt", item_id: "12", choice_id: "choice-2" },
      { ...assignmentImageAltGuard, kind: "new_quiz_feedback_image_alt", item_id: "12", feedback_type: "incorrect" },
    ] as const;
    const binding = {
      ...assignmentImageAltBinding(),
      editPermission: {
        ...assignmentImageAltBinding().editPermission,
        enabledCategories: ["canvas_new_quiz_nested_image_alt"],
        rules: guards.map((guard) => ({
          operationKey: newQuizItemOperationKey,
          toolName: "canvas_update_quiz_item",
          allowedChangedFields: [],
          requiresCanvasContentGuard: true,
          canvasContentGuardKind: guard.kind,
        })),
      },
    };
    for (const guard of guards) {
      const input = {
        provider: "canvas" as const,
        catalogDigest: digest,
        operationKey: newQuizItemOperationKey,
        toolName: "canvas_update_quiz_item",
        arguments: { course_id: "42", assignment_id: "9", item_id: "12", morrow_canvas_content_guard: guard },
      };
      expect(matchesBridgeEditPermission(binding, input)).toBe(true);
      expect(splitBridgeCallArguments({
        course_id: "42",
        assignment_id: "9",
        item_id: "12",
        _morrow: { source_binding_id: "canvas-assignment-42", canvas_content_guard: guard },
      }).options.canvasContentGuard).toEqual(guard);
    }
    expect(matchesBridgeEditPermission({
      ...assignmentImageAltBinding(),
      editPermission: {
        ...assignmentImageAltBinding().editPermission,
        rules: [{ operationKey: newQuizItemOperationKey, toolName: "canvas_update_quiz_item", allowedChangedFields: [], requiresCanvasContentGuard: true, canvasContentGuardKind: "new_quiz_choice_image_alt" as const }],
      },
    }, {
      provider: "canvas",
      catalogDigest: digest,
      operationKey: newQuizItemOperationKey,
      toolName: "canvas_update_quiz_item",
      arguments: { course_id: "42", assignment_id: "9", item_id: "12", morrow_canvas_content_guard: { ...guards[0], choice_id: "" } },
    })).toBe(false);
    expect(matchesBridgeEditPermission({
      ...assignmentImageAltBinding(),
      editPermission: {
        ...assignmentImageAltBinding().editPermission,
        rules: [{ operationKey: newQuizItemOperationKey, toolName: "canvas_update_quiz_item", allowedChangedFields: [], requiresCanvasContentGuard: true, canvasContentGuardKind: "new_quiz_feedback_image_alt" as const }],
      },
    }, {
      provider: "canvas",
      catalogDigest: digest,
      operationKey: newQuizItemOperationKey,
      toolName: "canvas_update_quiz_item",
      arguments: { course_id: "42", assignment_id: "9", item_id: "12", morrow_canvas_content_guard: { ...guards[2], feedback_type: "other" } },
    })).toBe(false);
  });

  it("keeps legacy and canonical Page guards compatible with their matching Page-only policy rules", () => {
    const input = { provider: "canvas" as const, catalogDigest: digest, operationKey: pageOperationKey, toolName: "canvas_update_create_page_courses" };
    expect(matchesBridgeEditPermission(legacyPageTextBinding(), {
      ...input,
      arguments: { course_id: "42", url_or_id: "lesson", morrow_page_guard: legacyPageTextGuard },
    })).toBe(true);
    expect(matchesBridgeEditPermission(legacyPageTextBinding(), {
      ...input,
      arguments: { course_id: "42", url_or_id: "lesson", morrow_canvas_content_guard: pageTextGuard },
    })).toBe(true);
    expect(matchesBridgeEditPermission(canonicalPageTextBinding(), {
      ...input,
      arguments: { course_id: "42", url_or_id: "lesson", morrow_page_guard: legacyPageTextGuard },
    })).toBe(true);
    expect(matchesBridgeEditPermission(canonicalPageTextBinding(), {
      ...input,
      arguments: { course_id: "42", url_or_id: "lesson", morrow_canvas_content_guard: pageTextGuard },
    })).toBe(true);
  });

  it("requires exactly one ISO assignment due-date field for Edit scope", () => {
    const binding = assignmentBinding();
    const base = {
      provider: "canvas" as const,
      catalogDigest: digest,
      operationKey: assignmentOperationKey,
      toolName: "canvas_edit_assignment",
    };
    expect(matchesBridgeEditPermission(binding, {
      ...base,
      arguments: { course_id: "42", id: "9" },
    })).toBe(false);
    expect(matchesBridgeEditPermission(binding, {
      ...base,
      arguments: { course_id: "42", id: "9", assignment_due_at: "2026-10-15T17:00:00Z" },
    })).toBe(true);
    expect(matchesBridgeEditPermission(binding, {
      ...base,
      arguments: { course_id: "42", id: "9", assignment_due_at: "2026-10-15T17:00:00Z", published: true },
    })).toBe(false);
  });

  it("rejects an expired conversational Edit permission", () => {
    expect(matchesBridgeEditPermission(assignmentBinding(Date.now() - 1), {
      provider: "canvas",
      catalogDigest: digest,
      operationKey: assignmentOperationKey,
      toolName: "canvas_edit_assignment",
      arguments: { course_id: "42", id: "9", assignment_due_at: "2026-10-15T17:00:00Z" },
    })).toBe(false);
  });

  it("admits only loopback operations and batches addresses in the reviews-waiting list", () => {
    expect(normalizeBridgeUiState({ reviews: [] })).toEqual({ reviews: [] });
    const review = { url: "http://127.0.0.1:44300/operations/op-12345678", label: "Update the syllabus page in BIO 201" };
    expect(normalizeBridgeUiState({ reviews: [review] })).toEqual({ reviews: [review] });
    const batchReview = { url: "http://127.0.0.1:44300/batches/batch-12345678", label: "3 changes in BIO 201" };
    expect(normalizeBridgeUiState({ reviews: [review, batchReview] })).toEqual({ reviews: [review, batchReview] });

    expect(() => normalizeBridgeUiState({ reviews: [], path: "/tmp" })).toThrow("unsupported fields");
    expect(() => normalizeBridgeUiState({ reviews: Array.from({ length: 21 }, () => review) })).toThrow("exceeds the bridge limit");
    expect(() => normalizeBridgeUiState({ reviews: [{ ...review, extra: true }] })).toThrow("unsupported fields");
    expect(() => normalizeBridgeUiState({ reviews: [{ ...review, label: "" }] })).toThrow("label must contain");
    expect(() => normalizeBridgeUiState({ reviews: [{ ...review, label: "x".repeat(121) }] })).toThrow("label must contain");
    expect(() => normalizeBridgeUiState({ reviews: [{ ...review, url: "https://127.0.0.1:44300/operations/op-12345678" }] }))
      .toThrow("loopback operations or batches address");
    expect(() => normalizeBridgeUiState({ reviews: [{ ...review, url: "http://localhost:44300/operations/op-12345678" }] }))
      .toThrow("loopback operations or batches address");
    expect(() => normalizeBridgeUiState({ reviews: [{ ...review, url: "http://127.1:44300/operations/op-12345678" }] }))
      .toThrow("loopback operations or batches address");
    expect(() => normalizeBridgeUiState({ reviews: [{ ...review, url: "http://127.0.0.1/operations/op-12345678" }] }))
      .toThrow("loopback operations or batches address");
    expect(() => normalizeBridgeUiState({ reviews: [{ ...review, url: "http://127.0.0.1:44300/operations/op-12345678?x=1" }] }))
      .toThrow("loopback operations or batches address");
    expect(() => normalizeBridgeUiState({ reviews: [{ ...review, url: "http://127.0.0.1:44300/operations/op-12345678#top" }] }))
      .toThrow("loopback operations or batches address");
    expect(() => normalizeBridgeUiState({ reviews: [{ ...review, url: "http://user:pass@127.0.0.1:44300/operations/op-12345678" }] }))
      .toThrow("loopback operations or batches address");
    expect(() => normalizeBridgeUiState({ reviews: [{ ...review, url: "http://127.0.0.1:44300/tasks/op-12345678" }] }))
      .toThrow("loopback operations or batches address");
    expect(() => normalizeBridgeUiState({ reviews: [{ ...review, url: "http://127.0.0.1:44300/operations/short" }] }))
      .toThrow("loopback operations or batches address");
  });

  it("validates unresolved changes with the same address, label, and cap rules as reviews", () => {
    const review = { url: "http://127.0.0.1:44300/operations/op-12345678", label: "Update the syllabus page in BIO 201" };
    const unresolved = { url: "http://127.0.0.1:44300/operations/op-87654321", label: "Not confirmed: Update the page in course 42" };
    expect(normalizeBridgeUiState({ reviews: [], unresolved: [unresolved] }))
      .toEqual({ reviews: [], unresolved: [unresolved] });
    expect(normalizeBridgeUiState({ reviews: [review], unresolved: [unresolved] }))
      .toEqual({ reviews: [review], unresolved: [unresolved] });
    // An empty list is left out entirely.
    expect(normalizeBridgeUiState({ reviews: [], unresolved: [] })).toEqual({ reviews: [] });

    expect(() => normalizeBridgeUiState({ reviews: [], unresolved: Array.from({ length: 21 }, () => unresolved) }))
      .toThrow("uiState.unresolved exceeds the bridge limit");
    expect(() => normalizeBridgeUiState({ reviews: [], unresolved: [{ ...unresolved, extra: true }] }))
      .toThrow("uiState.unresolved[0] has unsupported fields");
    expect(() => normalizeBridgeUiState({ reviews: [], unresolved: [{ ...unresolved, label: "x".repeat(121) }] }))
      .toThrow("uiState.unresolved[0].label must contain");
    expect(() => normalizeBridgeUiState({ reviews: [], unresolved: [{ ...unresolved, url: "https://127.0.0.1:44300/operations/op-12345678" }] }))
      .toThrow("uiState.unresolved[0].url must be a loopback operations or batches address");
  });

  it("accepts an untimed editPolicySet grant and merge (WI-4.1)", () => {
    const selection = { sourceBindingId: "canvas-101", expectedPolicyRevision: 3, enabledCategories: ["canvas_edit_page_content"] };
    expect(normalizeBridgeEditPolicySet({ mode: "edit", selections: [selection], merge: true }))
      .toEqual({ mode: "edit", selections: [selection], merge: true });
    expect(normalizeBridgeEditPolicySet({ mode: "edit", selections: [selection] }))
      .toEqual({ mode: "edit", selections: [selection] });
  });

  it("refuses any editPolicySet duration, because Edit stays on until the person turns it off", () => {
    const selection = { sourceBindingId: "canvas-101", expectedPolicyRevision: 3, enabledCategories: ["canvas_edit_page_content"] };
    for (const expiresInMs of [4 * 60 * 60 * 1_000, 90 * 60 * 1_000, "4h"]) {
      expect(() => normalizeBridgeEditPolicySet({ mode: "edit", selections: [selection], merge: true, expiresInMs }))
        .toThrow("unsupported fields");
    }
  });

  it("carries the approval key for Morrow Bridge only for the review origin it names", () => {
    const presence = { origin: "http://127.0.0.1:44300", key: "k".repeat(43) };
    expect(normalizeBridgeUiState({ reviews: [], presence })).toEqual({ reviews: [], presence });
    for (const bad of [
      { ...presence, origin: "http://127.0.0.1" },
      { ...presence, origin: "https://127.0.0.1:44300" },
      { ...presence, origin: "http://localhost:44300" },
      { ...presence, origin: "http://127.0.0.1:44300/operations" },
      { ...presence, key: "short" },
      { ...presence, key: "k".repeat(42) + "=" },
      { ...presence, extra: true },
    ]) {
      expect(() => normalizeBridgeUiState({ reviews: [], presence: bad })).toThrow("uiState.presence");
    }
  });

  it("carries the label-to-name map for a review only in an exact, bounded shape", () => {
    const entry = { path: "/operations/op:learner-1234", names: { "Student A1": "Jane Doe", "Student A12": "Ana Rivera" } };
    expect(normalizeBridgeUiState({ reviews: [], learnerNames: [entry] })).toEqual({ reviews: [], learnerNames: [entry] });
    expect(normalizeBridgeUiState({ reviews: [], learnerNames: [] })).toEqual({ reviews: [] });
    for (const bad of [
      [{ ...entry, extra: true }],
      [{ ...entry, path: "/recent" }],
      [{ ...entry, path: "/operations/op%3Alearner-1234" }],
      [{ ...entry, path: "http://127.0.0.1:44300/operations/op:learner-1234" }],
      [{ ...entry, names: {} }],
      [{ ...entry, names: { "Student B1": "Jane Doe" } }],
      [{ ...entry, names: { "Student A0": "Jane Doe" } }],
      [{ ...entry, names: { "Student A1": "" } }],
      [{ ...entry, names: { "Student A1": "x".repeat(121) } }],
      [{ ...entry, names: { "Student A1": 7 } }],
      [{ ...entry, names: Object.fromEntries(Array.from({ length: 301 }, (_, index) => [`Student A${index + 1}`, "Jane Doe"])) }],
      [entry, entry],
      Array.from({ length: 21 }, (_, index) => ({ ...entry, path: `/operations/op:learner-${1000 + index}` })),
      entry,
    ]) {
      expect(() => normalizeBridgeUiState({ reviews: [], learnerNames: bad }), JSON.stringify(bad).slice(0, 80)).toThrow("uiState.learnerNames");
    }
  });

  it("refuses an editPolicySet merge with mode Plan", () => {
    const planSelection = { sourceBindingId: "canvas-101", expectedPolicyRevision: 3 };
    expect(() => normalizeBridgeEditPolicySet({ mode: "plan", selections: [planSelection], merge: true }))
      .toThrow("merge is invalid for Plan");
  });
});


describe("restore_preimage_get", () => {
  it("round trips strict arguments and a found reply", () => {
    expect(normalizeBridgeRestorePreimageGetArgs({ operation_id: "op:restore-1234" })).toEqual({
      operation_id: "op:restore-1234",
    });
    expect(normalizeBridgeRestorePreimageGetArgs({ operation_id: "op:restore-1234", clear: true })).toEqual({
      operation_id: "op:restore-1234",
      clear: true,
    });
    const reply = normalizeBridgeRestorePreimageGetReply({
      schema: "morrow.bridge.restore-preimage.v1",
      found: true,
      entries: [{ inputName: "title", values: ["Before"] }],
    });
    expect(reply.found).toBe(true);
    expect(reply.entries).toEqual([{ inputName: "title", values: ["Before"] }]);
    expect(normalizeBridgeRestorePreimageGetReply({ schema: "morrow.bridge.restore-preimage.v1", found: false }))
      .toEqual({ schema: "morrow.bridge.restore-preimage.v1", found: false });
  });

  it("refuses malformed arguments and replies", () => {
    expect(() => normalizeBridgeRestorePreimageGetArgs({ operation_id: "short" })).toThrow();
    expect(() => normalizeBridgeRestorePreimageGetArgs({ operation_id: "op:restore-1234", extra: true })).toThrow();
    expect(() => normalizeBridgeRestorePreimageGetReply({
      schema: "morrow.bridge.restore-preimage.v1",
      found: true,
      entries: [{ inputName: "title" }],
    })).toThrow();
    expect(() => normalizeBridgeRestorePreimageGetReply({ found: false })).toThrow();
  });
});

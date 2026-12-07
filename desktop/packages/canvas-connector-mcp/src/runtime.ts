import { randomUUID } from "node:crypto";
import { BridgeOutcomeUnknownError, BridgePortInUseError, BridgeRequestCancelledError, BridgeUnavailableError, LoopbackBridgeServer, bridgeFailureResult } from "@morrow/bridge-loopback";
import {
  BRIDGE_BINDING_ID_PATTERN,
  normalizeBridgeEditOptionsResult,
  normalizeBridgeEditPolicySet,
  normalizeBridgeMaintenanceControl,
  normalizeBridgeImageOcrArgs,
  normalizeBridgeImageOcrReply,
  normalizeBridgeImageScrubArgs,
  normalizeBridgeImageScrubReply,
  normalizeBridgeRestorePreimageGetArgs,
  normalizeBridgeRestorePreimageGetReply,
  normalizeBridgePrivateAttachment,
  normalizeBridgePrivateAttachments,
  normalizeBridgePrivateConversation,
  normalizeBridgeUiState,
  splitBridgeCallArguments,
  type BridgeBinding,
  type BridgeEditPolicySet,
  type BridgeImageOcrArgs,
  type BridgeImageOcrReply,
  type BridgeImageScrubArgs,
  type BridgeImageScrubReply,
  type BridgeMaintenanceControl,
  type BridgeRestorePreimageGetArgs,
  type BridgeRestorePreimageGetReply,
  type BridgePrivateAttachment,
  type BridgePrivateConversation,
  type BridgeProblem,
  type BridgeProvider,
  type BridgeUiState,
} from "@morrow/bridge-protocol";
import { canvasAdmissionReason, canvasContextCodeCourseId, canvasOperationAdmission, canvasOperationMap, canvasReviewedUploadPath, loadCanvasApiCatalog, type CanvasApiCatalog, type CanvasApiOperation, type CanvasSemanticCourseTarget } from "@morrow/canvas-api-catalog";
import { isJsonObject, type JsonObject } from "@morrow/contracts";
import {
  PRIVATE_BRIDGE_OPERATION_CONTRACTS,
  bridgeCatalogDigest,
  loadCanvasBrowserCatalog,
  loadMoodleBrowserCatalog,
  moodleArgumentsUseExactIntegers,
  type CanvasBrowserCatalog,
  type CanvasBrowserOperation,
  type MoodleBrowserCatalog,
  type MoodleBrowserOperation,
} from "./browser-catalog.js";
import { canvasPrivacyRoster, collectCanvasPrivacyCollection, moodleSourceHistoryAvailable, sourcePrivacyRoster, type SourcePrivacyBinding, type LearnerIdentity } from "@morrow/gateway-core";
import type { CanvasConnectorConfig } from "./config.js";

function resultObject(value: unknown): JsonObject {
  return isJsonObject(value) ? structuredClone(value) : { value: value ?? null };
}

type ConnectorOperation = CanvasApiOperation | CanvasBrowserOperation | MoodleBrowserOperation;
const PRIVATE_MOODLE_STAGED_FILE_OPERATIONS = PRIVATE_BRIDGE_OPERATION_CONTRACTS
  .filter((operation) => operation.kind === "moodle_staged_file");
const PRIVATE_CANVAS_COURSE_FILE = PRIVATE_BRIDGE_OPERATION_CONTRACTS.find((operation) => operation.toolName === "canvas_transfer_course_file")!;
const PRIVATE_CANVAS_COURSE_FILE_TOOL = PRIVATE_CANVAS_COURSE_FILE.toolName;
const PRIVATE_CANVAS_COURSE_FILE_OPERATION = PRIVATE_CANVAS_COURSE_FILE.key;
const PRIVATE_CANVAS_COURSE_FILE_ARGUMENTS = PRIVATE_CANVAS_COURSE_FILE.argumentNames;
const PRIVATE_CANVAS_HOT_SPOT = PRIVATE_BRIDGE_OPERATION_CONTRACTS.find((operation) => operation.toolName === "canvas_create_new_quiz_hot_spot")!;
const PRIVATE_CANVAS_HOT_SPOT_TOOL = PRIVATE_CANVAS_HOT_SPOT.toolName;
const PRIVATE_CANVAS_HOT_SPOT_OPERATION = PRIVATE_CANVAS_HOT_SPOT.key;
const PRIVATE_CANVAS_HOT_SPOT_ARGUMENTS = PRIVATE_CANVAS_HOT_SPOT.argumentNames;
const PRIVATE_CANVAS_HOT_SPOT_CONTENT_TYPES: readonly string[] = "contentTypes" in PRIVATE_CANVAS_HOT_SPOT ? PRIVATE_CANVAS_HOT_SPOT.contentTypes : [];
const PRIVATE_CANVAS_CONVERSATION = PRIVATE_BRIDGE_OPERATION_CONTRACTS.find((operation) => operation.toolName === "canvas_send_private_conversation")!;
const PRIVATE_CANVAS_CONVERSATION_TOOL = PRIVATE_CANVAS_CONVERSATION.toolName;
const PRIVATE_CANVAS_CONVERSATION_OPERATION = PRIVATE_CANVAS_CONVERSATION.key;
const PRIVATE_CANVAS_CONVERSATION_ARGUMENTS = PRIVATE_CANVAS_CONVERSATION.argumentNames;
const PRIVATE_MOODLE_ENROLMENT_CANDIDATE = PRIVATE_BRIDGE_OPERATION_CONTRACTS.find((operation) => operation.toolName === "morrow_private_moodle_find_enrolment_candidate")!;
export const PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL = PRIVATE_MOODLE_ENROLMENT_CANDIDATE.toolName;
export const PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION = PRIVATE_MOODLE_ENROLMENT_CANDIDATE.key;
const PRIVATE_MOODLE_ENROLMENT_CANDIDATE_SCHEMA = "resultSchema" in PRIVATE_MOODLE_ENROLMENT_CANDIDATE ? PRIVATE_MOODLE_ENROLMENT_CANDIDATE.resultSchema : "";
const PRIVATE_MOODLE_ENROLMENT_CANDIDATE_ARGUMENTS = PRIVATE_MOODLE_ENROLMENT_CANDIDATE.argumentNames;
const CANVAS_CONTENT_GUARD_OPERATIONS = [
  { kind: "page_text", toolName: "canvas_update_create_page_courses", key: "PUT /v1/courses/{course_id}/pages/{url_or_id}#update_create_page_courses" },
  { kind: "page_image_alt", toolName: "canvas_update_create_page_courses", key: "PUT /v1/courses/{course_id}/pages/{url_or_id}#update_create_page_courses" },
  { kind: "assignment_image_alt", toolName: "canvas_edit_assignment", key: "PUT /v1/courses/{course_id}/assignments/{id}#edit_assignment" },
  { kind: "discussion_image_alt", toolName: "canvas_update_topic_courses", key: "PUT /v1/courses/{course_id}/discussion_topics/{topic_id}#update_topic_courses" },
  { kind: "classic_quiz_description_image_alt", toolName: "canvas_edit_quiz", key: "PUT /v1/courses/{course_id}/quizzes/{id}#edit_quiz" },
  { kind: "classic_quiz_question_image_alt", toolName: "canvas_update_existing_quiz_question", key: "PUT /v1/courses/{course_id}/quizzes/{quiz_id}/questions/{id}#update_existing_quiz_question" },
  { kind: "new_quiz_item_image_alt", toolName: "canvas_update_quiz_item", key: "PATCH /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items/{item_id}#update_quiz_item" },
  { kind: "new_quiz_choice_image_alt", toolName: "canvas_update_quiz_item", key: "PATCH /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items/{item_id}#update_quiz_item" },
  { kind: "new_quiz_answer_feedback_image_alt", toolName: "canvas_update_quiz_item", key: "PATCH /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items/{item_id}#update_quiz_item" },
  { kind: "new_quiz_feedback_image_alt", toolName: "canvas_update_quiz_item", key: "PATCH /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items/{item_id}#update_quiz_item" },
] as const;

function operationProvider(operation: ConnectorOperation): BridgeProvider {
  return "provider" in operation ? operation.provider : "canvas";
}

function isCanvasOperation(operation: ConnectorOperation): operation is CanvasApiOperation {
  return !("provider" in operation);
}

function supportedCanvasContentGuardOperation(operation: ConnectorOperation, guard: JsonObject): boolean {
  if (!isCanvasOperation(operation)) return false;
  return CANVAS_CONTENT_GUARD_OPERATIONS.some((candidate) => candidate.kind === guard.kind
    && candidate.toolName === operation.toolName && candidate.key === operation.key);
}

// Kept for decoding durable operations created by an earlier build. Current
// Item Bank writes use course_id plus operation-specific expected snapshots.
const ITEM_BANK_GUARD_KIND = "item_bank_entry_image_alt";
export const ITEM_BANK_GUARD_FIELDS: readonly string[] = [
  "kind", "course_id", "bank_id", "bank_entry_id", "item_id", "entry_type",
  "item_sha256", "protected_state_sha256", "image_index", "image_src_sha256",
  "alt_text", "fan_out", "acknowledged_course_ids",
];

function guardedItemBankUpdate(_operation: ConnectorOperation, _argumentsValue: Readonly<Record<string, unknown>>): boolean {
  return false;
}

function exactCourseId(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && /^[1-9][0-9]{0,18}$/.test(value)) return value;
  return undefined;
}

function courseScope(operation: ConnectorOperation, argumentsValue: JsonObject): {
  readonly scoped: boolean;
  /** A site request: bound to the connection's site and person, and not narrowed to its course. */
  readonly site?: true;
  readonly courseId?: string;
  readonly semanticTarget?: CanvasSemanticCourseTarget;
  readonly objectId?: string;
} {
  if (!isCanvasOperation(operation)) {
    return operation.toolName === "moodle_list_my_courses"
      ? { scoped: false }
      : { scoped: true, ...(exactCourseId(argumentsValue.course_id) ? { courseId: exactCourseId(argumentsValue.course_id) } : {}) };
  }
  // Durable guarded operations from an earlier build are still decoded, but
  // guardedItemBankUpdate now returns false and the write is held before this.
  if (guardedItemBankUpdate(operation, argumentsValue)) {
    const courseId = exactCourseId((argumentsValue.morrow_item_bank_guard as JsonObject).course_id);
    return { scoped: true, ...(courseId ? { courseId } : {}) };
  }
  const admission = canvasOperationAdmission(operation);
  if (admission.authority === "site") return { scoped: true, site: true };
  const target = admission.courseTarget;
  // The route names one object instead of a course. The course that owns it is proved by the
  // connector, which reads the object in the bound tab immediately before it sends the change, so
  // the only thing this layer can require is one exact object id and one selected course.
  if (target.kind === "semantic_course_object") {
    // A route that creates the object names no object. The write input that names the calendar it
    // lands in is what binds it to one course, so this layer reads the course out of that input and
    // compares it with the selected binding like any other course-scoped change.
    if (target.target.createsObject) {
      const courseId = canvasContextCodeCourseId(argumentsValue[String(target.target.courseCodeParameter)]);
      return { scoped: true, ...(courseId ? { courseId } : {}) };
    }
    const objectId = exactCourseId(argumentsValue[String(target.target.objectParameter)]);
    return { scoped: true, semanticTarget: target.target, ...(objectId ? { objectId } : {}) };
  }
  const field = target.kind === "course_path" || target.kind === "self_path" ? target.argument : undefined;
  return field
    ? { scoped: true, ...(exactCourseId(argumentsValue[field]) ? { courseId: exactCourseId(argumentsValue[field]) } : {}) }
    : { scoped: false };
}

function privateMoodleStagedFileOperation(operation: ConnectorOperation): { toolName: string; key: string; argumentNames: readonly string[]; attachmentMode: "single" | "multiple" } | undefined {
  if (!("provider" in operation) || operation.provider !== "moodle") return undefined;
  return PRIVATE_MOODLE_STAGED_FILE_OPERATIONS
    .find((entry) => entry.toolName === operation.toolName && entry.key === operation.key);
}

function isPrivateMoodleStagedFileOperation(operation: ConnectorOperation): operation is MoodleBrowserOperation {
  return privateMoodleStagedFileOperation(operation) !== undefined;
}

function moodleStagedFileAttachmentMatches(argumentsValue: JsonObject, attachment: BridgePrivateAttachment, argumentNames: readonly string[]): boolean {
  if (Object.keys(argumentsValue).length !== argumentNames.length
    || argumentNames.some((field) => !Object.hasOwn(argumentsValue, field))) return false;
  return argumentsValue.filename === attachment.manifest.filename
    && argumentsValue.size_bytes === attachment.manifest.size_bytes
    && argumentsValue.sha256 === attachment.manifest.sha256;
}

function moodleStagedFileAttachmentsMatch(argumentsValue: JsonObject, attachments: readonly BridgePrivateAttachment[], argumentNames: readonly string[]): boolean {
  if (Object.keys(argumentsValue).length !== argumentNames.length
    || argumentNames.some((field) => !Object.hasOwn(argumentsValue, field))
    || !Array.isArray(argumentsValue.files) || argumentsValue.files.length !== attachments.length
    || typeof argumentsValue.folder_path !== "string" || !/^\/(?:[^\\/]+\/)*$/.test(argumentsValue.folder_path)) return false;
  return argumentsValue.files.every((file, index) => isJsonObject(file)
    && Object.keys(file).length === 3
    && file.filename === attachments[index]?.manifest.filename
    && file.size_bytes === attachments[index]?.manifest.size_bytes
    && file.sha256 === attachments[index]?.manifest.sha256);
}

function canvasFileAttachmentMatches(argumentsValue: JsonObject, attachment: BridgePrivateAttachment): boolean {
  if (Object.keys(argumentsValue).length !== PRIVATE_CANVAS_COURSE_FILE_ARGUMENTS.length
    || PRIVATE_CANVAS_COURSE_FILE_ARGUMENTS.some((field) => !Object.hasOwn(argumentsValue, field))) return false;
  return exactCourseId(argumentsValue.course_id) !== undefined
    && typeof argumentsValue.upload_tool === "string" && isJsonObject(argumentsValue.upload_arguments)
    && typeof argumentsValue.filename === "string" && argumentsValue.filename === attachment.manifest.filename
    && argumentsValue.size_bytes === attachment.manifest.size_bytes
    && argumentsValue.sha256 === attachment.manifest.sha256
    && typeof argumentsValue.content_type === "string"
    && argumentsValue.content_type === attachment.content_type
    && /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/.test(argumentsValue.content_type);
}

/**
 * The reviewed Hot Spot arguments and the staged image must be one thing. The
 * question itself must still be the reviewed template, with no image URL of its
 * own: Morrow puts the unsigned Canvas URL in only after the confirmed upload.
 */
function canvasHotSpotAttachmentMatches(argumentsValue: JsonObject, attachment: BridgePrivateAttachment): boolean {
  if (Object.keys(argumentsValue).length !== PRIVATE_CANVAS_HOT_SPOT_ARGUMENTS.length
    || PRIVATE_CANVAS_HOT_SPOT_ARGUMENTS.some((field) => !Object.hasOwn(argumentsValue, field))) return false;
  const item = isJsonObject(argumentsValue.item) ? argumentsValue.item : undefined;
  const entry = item && isJsonObject(item.entry) ? item.entry : undefined;
  const interaction = entry && isJsonObject(entry.interaction_data) ? entry.interaction_data : undefined;
  return exactCourseId(argumentsValue.course_id) !== undefined
    && exactCourseId(argumentsValue.assignment_id) !== undefined
    && item?.entry_type === "Item" && entry?.interaction_type_slug === "hot-spot"
    && interaction !== undefined && !Object.hasOwn(interaction, "image_url")
    && typeof argumentsValue.before_items_sha256 === "string" && /^[a-f0-9]{64}$/.test(argumentsValue.before_items_sha256)
    && typeof argumentsValue.payload_sha256 === "string" && /^[a-f0-9]{64}$/.test(argumentsValue.payload_sha256)
    && typeof argumentsValue.filename === "string" && argumentsValue.filename === attachment.manifest.filename
    && argumentsValue.size_bytes === attachment.manifest.size_bytes
    && argumentsValue.sha256 === attachment.manifest.sha256
    && typeof argumentsValue.content_type === "string"
    && argumentsValue.content_type === attachment.content_type
    && PRIVATE_CANVAS_HOT_SPOT_CONTENT_TYPES.includes(argumentsValue.content_type);
}

function canvasConversationArgumentsMatch(argumentsValue: JsonObject, conversation: BridgePrivateConversation): boolean {
  return Object.keys(argumentsValue).length === PRIVATE_CANVAS_CONVERSATION_ARGUMENTS.length
    && PRIVATE_CANVAS_CONVERSATION_ARGUMENTS.every((field) => Object.hasOwn(argumentsValue, field))
    && exactCourseId(argumentsValue.course_id) === conversation.courseId;
}

function privateMoodleEnrolmentCandidateArguments(value: JsonObject): { readonly courseId: string; readonly query: string } | undefined {
  if (Object.keys(value).length !== PRIVATE_MOODLE_ENROLMENT_CANDIDATE_ARGUMENTS.length
    || PRIVATE_MOODLE_ENROLMENT_CANDIDATE_ARGUMENTS.some((field) => !Object.hasOwn(value, field))) return undefined;
  const courseId = exactCourseId(value.course_id);
  const query = typeof value.query === "string" ? value.query : "";
  return courseId && query.length >= 1 && query.length <= 200 && query === query.trim()
    && !/[\u0000-\u001f\u007f]/.test(query)
    ? { courseId, query }
    : undefined;
}

/**
 * The page result is treated as private input too. Project only the numeric ID
 * and fixed proof fields so a changed or compromised page executor cannot pass
 * a name, email address, query, or profile link through this connector.
 */
function privateMoodleEnrolmentCandidateResult(value: unknown, courseId: string): JsonObject | undefined {
  if (!isJsonObject(value) || value.schema !== "morrow.canvas-browser-result.v1" || value.ok !== true
    || value.sent !== false || value.complete !== true || value.provider !== "moodle" || !isJsonObject(value.data)) return undefined;
  const data = value.data;
  const candidate = isJsonObject(data.candidate) ? data.candidate : undefined;
  const match = isJsonObject(data.match) ? data.match : undefined;
  const proof = isJsonObject(data.proof) ? data.proof : undefined;
  const userId = candidate ? exactCourseId(candidate.user_id) : undefined;
  if (data.schema !== PRIVATE_MOODLE_ENROLMENT_CANDIDATE_SCHEMA || data.provider !== "moodle"
    || exactCourseId(data.course_id) !== courseId || !userId
    || match?.kind !== "exact_native_query" || match.candidate_count !== 1
    || proof?.method !== "native_manual_enrolment_candidate_search"
    || proof.route !== "/enrol/manual/manage.php" || proof.complete !== true || proof.dispatch_count !== 0
    || proof.read_request_count !== 2 || proof.candidate_limit !== 100) return undefined;
  return {
    schema: "morrow.canvas-browser-result.v1",
    ok: true,
    sent: false,
    complete: true,
    provider: "moodle",
    ...(Number.isInteger(value.status) ? { status: value.status } : {}),
    data: {
      schema: PRIVATE_MOODLE_ENROLMENT_CANDIDATE_SCHEMA,
      provider: "moodle",
      course_id: courseId,
      candidate: { user_id: userId },
      match: { kind: "exact_native_query", candidate_count: 1 },
      proof: {
        method: "native_manual_enrolment_candidate_search",
        route: "/enrol/manual/manage.php",
        complete: true,
        dispatch_count: 0,
        read_request_count: 2,
        candidate_limit: 100,
      },
    },
  };
}

function splitPrivateAttachment(value: Readonly<Record<string, unknown>>): {
  readonly publicInput: JsonObject;
  readonly privateAttachment?: BridgePrivateAttachment;
  readonly privateAttachments?: readonly BridgePrivateAttachment[];
  readonly privateConversation?: BridgePrivateConversation;
} {
  const input = { ...value };
  const rawPrivateAttachment = input.privateAttachment;
  const rawPrivateAttachments = input.privateAttachments;
  const rawPrivateConversation = input.privateConversation;
  delete input.privateAttachment;
  delete input.privateAttachments;
  delete input.privateConversation;
  if (rawPrivateAttachment === undefined && rawPrivateAttachments === undefined && rawPrivateConversation === undefined) return { publicInput: input as JsonObject };
  return {
    publicInput: input as JsonObject,
    ...(rawPrivateAttachment === undefined ? {} : { privateAttachment: normalizeBridgePrivateAttachment(rawPrivateAttachment) }),
    ...(rawPrivateAttachments === undefined ? {} : { privateAttachments: normalizeBridgePrivateAttachments(rawPrivateAttachments) }),
    ...(rawPrivateConversation === undefined ? {} : { privateConversation: normalizeBridgePrivateConversation(rawPrivateConversation) }),
  };
}

function readDescriptorOf(value: unknown): JsonObject | undefined {
  const result = isJsonObject(value) ? value.readDescriptor : undefined;
  return isJsonObject(result) && result.schema === "morrow.canvas-recovery-descriptor.v1"
    ? structuredClone(result)
    : undefined;
}

function providerReadFailureOf(value: unknown): JsonObject | undefined {
  if (!isJsonObject(value) || value.schema !== "morrow.canvas-browser-failure.v1"
    || !["canvas", "moodle"].includes(String(value.provider)) || typeof value.sent !== "boolean"
    || (value.status !== undefined && (!Number.isInteger(value.status) || Number(value.status) < 100 || Number(value.status) > 599))
    || Object.keys(value).some((key) => !["provider", "schema", "sent", "status"].includes(key))) return undefined;
  return {
    schema: value.schema,
    provider: value.provider,
    sent: value.sent,
    ...(value.status === undefined ? {} : { status: value.status }),
  };
}

function failedProblem(
  problem: BridgeProblem | undefined,
  provider: BridgeProvider = "canvas",
  readDescriptor?: JsonObject,
  resultState?: "not_sent" | "unknown",
  providerFailure?: JsonObject,
): JsonObject {
  // A read the extension refused before sending names its own reason, so the
  // state comes from what the provider was told, not from a list of codes.
  const classifiedState = resultState
    || (problem?.code === "write_outcome_unknown" ? "unknown" : undefined)
    || (providerFailure?.sent === false ? "not_sent" as const : undefined)
    || (["canvas_request_not_sent", "canvas_binding_required", "canvas_content_guard_unavailable", "moodle_binding_required", "moodle_expected_digest_required", "moodle_binding_course_mismatch", "course_binding_required", "course_binding_course_mismatch", "course_binding_mismatch", "course_scope_required",
      "canvas_semantic_target_course_mismatch", "canvas_semantic_target_input_refused", "canvas_semantic_target_resolution_stale",
      "multi_context_object_not_supported", "stale_bridge_command", "operation_catalog_mismatch", "course_access_account_required",
      "edit_policy_authorization_invalid", "edit_policy_stale", "edit_policy_guard_ambiguous", "edit_policy_rule_refused", "edit_policy_page_missing",
      "edit_policy_canvas_content_guard_required", "edit_policy_canvas_content_guard_refused", "edit_policy_page_guard_required",
      "edit_policy_item_bank_guard_required", "edit_policy_fields_refused", "new_quiz_settings_review_required", "new_quiz_lifecycle_review_required", "new_quiz_effect_review_required",
      "private_attachment_refused", "request_cancelled_before_dispatch",
      "canvas_conversation_private_payload_refused", "canvas_private_attachment_required", "canvas_private_attachment_invalid",
      "canvas_private_attachment_mismatch", "moodle_private_attachment_required", "moodle_private_attachment_invalid",
      "moodle_private_attachment_mismatch"].includes(problem?.code || "") ? "not_sent" : undefined);
  return {
    schema: "morrow.canvas-connector.result.v1",
    ok: false,
    provider,
    // A write whose outcome is unknown still returns its read-only comparator so
    // Morrow can check the saved result later instead of sending the change again.
    ...(readDescriptor ? { readDescriptor } : {}),
    ...(providerFailure ? { providerFailure } : {}),
    // These endings changed nothing at the provider, so the gateway settles
    // the record as failed and keeps the target unlocked. A local preflight
    // passes `not_sent` directly. The named codes are refusals the extension
    // can return before its provider executor runs.
    // canvas_request_not_sent now also carries a Canvas write the provider
    // refused with a definite-no-effect status, by the one rule in
    // connector/extension/src/canvas-write-outcome.js: a 4xx other than 408 and
    // 429 saved nothing; every other ending stays uncertain and arrives as
    // write_outcome_unknown instead.
    // canvas_binding_required is raised only by connector/extension/src/service-worker.js
    // commandContext, which runs before the change is dispatched, so a course site tab that closes
    // mid-batch fails every request in flight without sending any of them.
    ...(classifiedState ? { resultState: classifiedState } : {}),
    problem: problem || {
      schema: "morrow.bridge.problem.v1",
      code: "bridge_result_missing",
      message: "The Canvas connector returned no result.",
      recoverable: false,
    },
  };
}

function failedBeforeSend(problem: BridgeProblem, provider: BridgeProvider = "canvas"): JsonObject {
  return failedProblem(problem, provider, undefined, "not_sent");
}

function bridgeErrorResultState(error: unknown): { readonly resultState?: "not_sent" | "unknown" } {
  if (error instanceof BridgeOutcomeUnknownError) return { resultState: "unknown" };
  if (error instanceof BridgeRequestCancelledError || error instanceof BridgeUnavailableError || error instanceof TypeError) return { resultState: "not_sent" };
  return {};
}

export class CanvasConnectorRuntime {
  readonly catalog: CanvasApiCatalog;
  readonly canvasBrowserCatalog: CanvasBrowserCatalog;
  readonly moodleCatalog: MoodleBrowserCatalog;
  readonly catalogDigest: string;
  readonly bridge: LoopbackBridgeServer;
  readonly expectedRuntimeRevision: string;
  readonly operations: ReadonlyMap<string, ConnectorOperation>;

  private constructor(
    catalog: CanvasApiCatalog,
    canvasBrowserCatalog: CanvasBrowserCatalog,
    moodleCatalog: MoodleBrowserCatalog,
    bridge: LoopbackBridgeServer,
    expectedRuntimeRevision: string,
  ) {
    this.catalog = catalog;
    this.canvasBrowserCatalog = canvasBrowserCatalog;
    this.moodleCatalog = moodleCatalog;
    this.catalogDigest = bridgeCatalogDigest(catalog, canvasBrowserCatalog, moodleCatalog);
    this.bridge = bridge;
    this.expectedRuntimeRevision = expectedRuntimeRevision;
    this.operations = new Map<string, ConnectorOperation>([
      ...[...canvasOperationMap(catalog)].map(([toolName, operation]) => [toolName, operation] as const),
      ...canvasBrowserCatalog.operations.map((operation) => [operation.toolName, operation] as const),
      ...moodleCatalog.operations.map((operation) => [operation.toolName, operation] as const),
    ]);
    if (this.operations.size !== catalog.operations.length + canvasBrowserCatalog.operations.length + moodleCatalog.operations.length) {
      throw new Error("Canvas and Moodle browser catalogs contain duplicate tool names.");
    }
  }

  static async start(config: CanvasConnectorConfig): Promise<CanvasConnectorRuntime> {
    const catalog = loadCanvasApiCatalog(config.catalogPath);
    const canvasBrowserCatalog = loadCanvasBrowserCatalog();
    const moodleCatalog = loadMoodleBrowserCatalog();
    const catalogDigest = bridgeCatalogDigest(catalog, canvasBrowserCatalog, moodleCatalog);
    let runtime: CanvasConnectorRuntime | undefined;
    const bridge = new LoopbackBridgeServer({
      token: config.token,
      expectedRuntimeRevision: config.runtimeRevision,
      expectedExtensionVersion: config.extensionVersion ?? undefined,
      expectedCatalogDigest: catalogDigest,
      allowedExtensionIds: config.allowedExtensionIds,
      port: config.port,
      pairingEnabled: true,
      pairingSecret: config.pairingSecret,
      onPairApproved: config.approveExtensionId,
      onActivated: () => runtime?.resendUiState(),
    });
    try {
      await bridge.start();
    } catch (error) {
      // Another Morrow already holds the Bridge port. This connector keeps
      // running so the assistant still starts and `health()` names the state.
      // The Morrow that holds the port is not touched.
      if (!(error instanceof BridgePortInUseError)) throw error;
    }
    runtime = new CanvasConnectorRuntime(catalog, canvasBrowserCatalog, moodleCatalog, bridge, config.runtimeRevision);
    return runtime;
  }

  health(): JsonObject {
    return {
      schema: "morrow.canvas-connector.health.v1",
      ready: this.bridge.health().connected,
      catalogDigest: this.catalogDigest,
      operationCount: this.operations.size,
      newQuizzesOperationCount: this.catalog.counts.newQuizzesOperations,
      itemBankOperationCount: this.catalog.counts.itemBankOperations,
      courseFileContentOperationCount: this.catalog.counts.courseFileContentOperations,
      bridge: this.bridge.health(),
    };
  }

  /**
   * The binding a reviewed private route checks before it sends anything. A saved course whose tab
   * is closed is proved again once first, the way every other command is, so these routes admit
   * only a binding the Bridge has just published as runtime-verified.
   */
  private async currentBinding(sourceBindingId: string | undefined, signal?: AbortSignal): Promise<BridgeBinding | undefined> {
    if (sourceBindingId) await this.bridge.recoverBinding(sourceBindingId, signal ? { signal } : {});
    return this.bindings().find((entry) => entry.sourceBindingId === sourceBindingId);
  }

  bindings(): readonly BridgeBinding[] {
    return this.bridge.listBindings();
  }

  canvasBindings(): readonly BridgeBinding[] {
    return this.bindings().filter((binding) => binding.provider === "canvas");
  }

  async editOptions(sourceBindingId: string): Promise<JsonObject> {
    if (typeof sourceBindingId !== "string" || !BRIDGE_BINDING_ID_PATTERN.test(sourceBindingId)) {
      throw new TypeError("source_binding_id must identify one saved browser binding");
    }
    const response = await this.bridge.invoke({
      kind: "edit_policy_options_get",
      sourceBindingId,
      operationId: `edit-options:${randomUUID()}`,
    });
    if (!response.ok || !response.result) {
      const message = response.problem?.message || "Morrow did not receive the current course Edit actions.";
      throw new BridgeUnavailableError(message);
    }
    return normalizeBridgeEditOptionsResult(response.result, sourceBindingId) as unknown as JsonObject;
  }

  async editPolicySet(input: BridgeEditPolicySet): Promise<JsonObject> {
    let editPolicySet: BridgeEditPolicySet;
    try {
      editPolicySet = normalizeBridgeEditPolicySet(input);
    } catch (error) {
      return {
        schema: "morrow.browser-edit-policy-set.v1",
        ok: false,
        problem: {
          schema: "morrow.bridge.problem.v1",
          code: "edit_policy_set_invalid",
          message: "Morrow could not validate the selected course Edit policy.",
          recoverable: false,
        },
      };
    }
    try {
      const response = await this.bridge.invoke({
        kind: "edit_policy_set",
        editPolicySet,
        operationId: `edit-policy:${randomUUID()}`,
      });
      if (!response.ok || !isJsonObject(response.result)) {
        return {
          schema: "morrow.browser-edit-policy-set.v1",
          ok: false,
          problem: response.problem || {
            schema: "morrow.bridge.problem.v1",
            code: "edit_policy_set_result_missing",
            message: "Morrow did not receive the selected course Edit policy result.",
            recoverable: false,
          },
        };
      }
      return {
        schema: "morrow.browser-edit-policy-set.v1",
        ok: true,
        mode: editPolicySet.mode,
        selections: editPolicySet.selections,
        result: response.result,
      };
    } catch (error) {
      return {
        schema: "morrow.browser-edit-policy-set.v1",
        ok: false,
        problem: bridgeFailureResult(error),
        ...(error instanceof BridgeOutcomeUnknownError ? { resultState: "unknown" } : {}),
        ...(error instanceof BridgeUnavailableError ? { resultState: "not_sent" } : {}),
      };
    }
  }

  /**
   * Pushes the present list of reviews waiting for the person to the Bridge
   * popup (D1b). The Bridge never opens one of these by itself.
   */
  /**
   * The newest review list and approval key Morrow asked this connector to
   * show. It is kept even when no Bridge is connected, so the next connection
   * receives the present state rather than none. Learner names are not kept:
   * a Bridge forgets them when it disconnects, and Morrow sends them again
   * only when a review page shows them again.
   */
  private latestUiState: BridgeUiState | null = null;

  resendUiState(): void {
    const uiState = this.latestUiState;
    if (!uiState) return;
    void this.bridge.invoke({ kind: "ui_state", uiState, operationId: `ui-state:${randomUUID()}` }).catch(() => undefined);
  }

  async uiState(input: BridgeUiState): Promise<JsonObject> {
    let uiState: BridgeUiState;
    try {
      uiState = normalizeBridgeUiState(input);
      const { learnerNames: _learnerNames, ...withoutNames } = uiState;
      this.latestUiState = withoutNames;
    } catch {
      return {
        schema: "morrow.browser-ui-state.v1",
        ok: false,
        problem: {
          schema: "morrow.bridge.problem.v1",
          code: "ui_state_invalid",
          message: "Morrow could not validate the current list of reviews waiting for the person.",
          recoverable: false,
        },
      };
    }
    try {
      const response = await this.bridge.invoke({
        kind: "ui_state",
        uiState,
        operationId: `ui-state:${randomUUID()}`,
      });
      if (!response.ok || !isJsonObject(response.result)) {
        return {
          schema: "morrow.browser-ui-state.v1",
          ok: false,
          problem: response.problem || {
            schema: "morrow.bridge.problem.v1",
            code: "ui_state_result_missing",
            message: "Morrow did not receive the current review-list result.",
            recoverable: false,
          },
        };
      }
      return {
        schema: "morrow.browser-ui-state.v1",
        ok: true,
        reviews: uiState.reviews,
        result: response.result,
      };
    } catch (error) {
      return {
        schema: "morrow.browser-ui-state.v1",
        ok: false,
        problem: bridgeFailureResult(error),
        ...(error instanceof BridgeOutcomeUnknownError ? { resultState: "unknown" } : {}),
        ...(error instanceof BridgeUnavailableError ? { resultState: "not_sent" } : {}),
      };
    }
  }

  async bridgeMaintenance(input: BridgeMaintenanceControl): Promise<JsonObject> {
    let maintenance: BridgeMaintenanceControl;
    try {
      maintenance = normalizeBridgeMaintenanceControl(input);
    } catch {
      return {
        schema: "morrow.bridge-maintenance-result.v1",
        ok: false,
        problem: {
          schema: "morrow.bridge.problem.v1",
          code: "bridge_maintenance_control_invalid",
          message: "Morrow could not validate the private Bridge update control.",
          recoverable: false,
        },
      };
    }
    try {
      const response = await this.bridge.invoke({
        kind: "bridge_maintenance",
        maintenance,
        operationId: `bridge-maintenance:${randomUUID()}`,
      });
      if (!response.ok || !isJsonObject(response.result)) {
        return {
          schema: "morrow.bridge-maintenance-result.v1",
          ok: false,
          problem: response.problem || {
            schema: "morrow.bridge.problem.v1",
            code: "bridge_maintenance_result_missing",
            message: "Morrow did not receive the private Bridge update result.",
            recoverable: false,
          },
        };
      }
      return structuredClone(response.result);
    } catch (error) {
      return {
        schema: "morrow.bridge-maintenance-result.v1",
        ok: false,
        problem: bridgeFailureResult(error),
        ...(error instanceof BridgeOutcomeUnknownError ? { resultState: "unknown" } : {}),
        ...(error instanceof BridgeUnavailableError ? { resultState: "not_sent" } : {}),
      };
    }
  }

  /**
   * Fetches the short-lived, unguarded field pre-image the extension kept for one guarded write.
   * The values travel only to the local gateway, which encrypts them into the journal. A second
   * call with `clear: true` asks the extension to forget the entry.
   */
  async restorePreimageGet(input: BridgeRestorePreimageGetArgs): Promise<JsonObject> {
    let args: BridgeRestorePreimageGetArgs;
    try {
      args = normalizeBridgeRestorePreimageGetArgs(input);
    } catch {
      return {
        schema: "morrow.bridge.restore-preimage.v1",
        found: false,
        problem: {
          schema: "morrow.bridge.problem.v1",
          code: "restore_preimage_args_invalid",
          message: "Morrow could not validate the private restore pre-image request.",
          recoverable: false,
        },
      };
    }
    try {
      const response = await this.bridge.invoke({
        kind: "restore_preimage_get",
        arguments: { ...args },
        operationId: `restore-preimage:${randomUUID()}`,
      });
      if (!response.ok || !isJsonObject(response.result)) {
        return {
          schema: "morrow.bridge.restore-preimage.v1",
          found: false,
          problem: response.problem || {
            schema: "morrow.bridge.problem.v1",
            code: "restore_preimage_result_missing",
            message: "Morrow did not receive the private restore pre-image result.",
            recoverable: false,
          },
        };
      }
      const reply: BridgeRestorePreimageGetReply = normalizeBridgeRestorePreimageGetReply(response.result);
      return structuredClone(reply) as unknown as JsonObject;
    } catch (error) {
      return {
        schema: "morrow.bridge.restore-preimage.v1",
        found: false,
        problem: bridgeFailureResult(error),
        ...(error instanceof BridgeOutcomeUnknownError ? { resultState: "unknown" } : {}),
        ...(error instanceof BridgeUnavailableError ? { resultState: "not_sent" } : {}),
      };
    }
  }

  /**
   * Runs the private OCR read over one bound course image. It returns word text
   * and boxes only, never pixels. A malformed request or reply becomes a
   * structured refusal the same way the other internal connectors do.
   */
  async imageOcr(input: BridgeImageOcrArgs, signal?: AbortSignal): Promise<JsonObject> {
    let args: BridgeImageOcrArgs;
    try {
      args = normalizeBridgeImageOcrArgs(input);
    } catch {
      return {
        schema: "morrow.bridge.image-ocr.v1",
        ok: false,
        status: "image_unavailable",
        problem: {
          schema: "morrow.bridge.problem.v1",
          code: "image_ocr_args_invalid",
          message: "Morrow could not validate the private image OCR request.",
          recoverable: false,
        },
      };
    }
    try {
      const response = await this.bridge.invoke({
        kind: "image_ocr",
        arguments: { ...args },
        operationId: `image-ocr:${randomUUID()}`,
        ...(signal ? { signal } : {}),
      });
      if (!response.ok || !isJsonObject(response.result)) {
        return {
          schema: "morrow.bridge.image-ocr.v1",
          ok: false,
          status: "image_unavailable",
          problem: response.problem || {
            schema: "morrow.bridge.problem.v1",
            code: "image_ocr_result_missing",
            message: "Morrow did not receive the private image OCR result.",
            recoverable: false,
          },
        };
      }
      const reply: BridgeImageOcrReply = normalizeBridgeImageOcrReply(response.result);
      return structuredClone(reply) as unknown as JsonObject;
    } catch (error) {
      return {
        schema: "morrow.bridge.image-ocr.v1",
        ok: false,
        status: "image_unavailable",
        problem: bridgeFailureResult(error),
        ...(error instanceof BridgeOutcomeUnknownError ? { resultState: "unknown" } : {}),
        ...(error instanceof BridgeUnavailableError ? { resultState: "not_sent" } : {}),
      };
    }
  }

  /**
   * Paints the exact masked word boxes over one OCR handle, or clears the
   * handle. The reply carries the scrubbed PNG and its digest, never the words.
   */
  async imageScrub(input: BridgeImageScrubArgs, signal?: AbortSignal): Promise<JsonObject> {
    let args: BridgeImageScrubArgs;
    try {
      args = normalizeBridgeImageScrubArgs(input);
    } catch {
      return {
        schema: "morrow.bridge.image-scrub.v1",
        ok: false,
        status: "image_withheld",
        problem: {
          schema: "morrow.bridge.problem.v1",
          code: "image_scrub_args_invalid",
          message: "Morrow could not validate the private image scrub request.",
          recoverable: false,
        },
      };
    }
    try {
      const response = await this.bridge.invoke({
        kind: "image_scrub",
        arguments: { ...args },
        operationId: `image-scrub:${randomUUID()}`,
        ...(signal ? { signal } : {}),
      });
      if (!response.ok || !isJsonObject(response.result)) {
        return {
          schema: "morrow.bridge.image-scrub.v1",
          ok: false,
          status: "image_withheld",
          problem: response.problem || {
            schema: "morrow.bridge.problem.v1",
            code: "image_scrub_result_missing",
            message: "Morrow did not receive the private image scrub result.",
            recoverable: false,
          },
        };
      }
      const reply: BridgeImageScrubReply = normalizeBridgeImageScrubReply(response.result);
      return structuredClone(reply) as unknown as JsonObject;
    } catch (error) {
      return {
        schema: "morrow.bridge.image-scrub.v1",
        ok: false,
        status: "image_withheld",
        problem: bridgeFailureResult(error),
        ...(error instanceof BridgeOutcomeUnknownError ? { resultState: "unknown" } : {}),
        ...(error instanceof BridgeUnavailableError ? { resultState: "not_sent" } : {}),
      };
    }
  }

  async privateChatExchange(input: JsonObject, signal?: AbortSignal): Promise<JsonObject> {
    try {
      const response = await this.bridge.invoke({
        kind: "private_chat_exchange",
        arguments: input,
        operationId: `private-chat:${randomUUID()}`,
        timeoutMs: 9 * 60_000,
        ...(signal ? { signal } : {}),
      });
      if (!response.ok || !isJsonObject(response.result)
        || response.result.schema !== "morrow.private-chat.exchange.v1"
        || !["message", "closed", "labels_required"].includes(String(response.result.status))) {
        return {
          schema: "morrow.private-chat.exchange.v1",
          ok: false,
          status: "error",
          problem: response.problem || { code: "private_chat_result_invalid" },
        };
      }
      return structuredClone(response.result);
    } catch (error) {
      return {
        schema: "morrow.private-chat.exchange.v1",
        ok: false,
        status: "error",
        problem: bridgeFailureResult(error),
      };
    }
  }

  private async callPrivateCanvasCourseFileTransfer(
    rawArguments: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<JsonObject> {
    let separated: ReturnType<typeof splitPrivateAttachment>;
    try {
      separated = splitPrivateAttachment(rawArguments);
    } catch {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_private_attachment_invalid",
        message: "The staged private Canvas file attachment could not be verified.",
        recoverable: false,
      });
    }
    if (separated.privateConversation || separated.privateAttachments) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: separated.privateConversation ? "canvas_private_conversation_refused" : "canvas_private_attachment_refused",
        message: separated.privateConversation
          ? "A private Canvas Inbox payload is not valid for a course-file transfer."
          : "A private file bundle is not valid for one Canvas course-file transfer.",
        recoverable: false,
      });
    }
    if (!separated.privateAttachment) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_private_attachment_required",
        message: "This reviewed Canvas course file needs its staged private attachment.",
        recoverable: true,
      });
    }
    const split = splitBridgeCallArguments(separated.publicInput);
    if (!split.options.sourceBindingId || !split.options.operationId || !split.options.outerGrant) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_private_file_reservation_required",
        message: "This private Canvas course-file route requires a current reviewed operation reservation.",
        recoverable: false,
      });
    }
    if (!canvasFileAttachmentMatches(split.arguments, separated.privateAttachment)) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_private_attachment_mismatch",
        message: "The staged private file does not match this exact Canvas upload.",
        recoverable: false,
      });
    }
    // The upload route comes from the Canvas catalog and must be one Morrow's reviewed transfer
    // carries, with ids that name exactly that route's path. A course it names must be the selected one.
    const uploadOperation = this.operations.get(String(split.arguments.upload_tool));
    const uploadPath = uploadOperation && isCanvasOperation(uploadOperation)
      ? canvasReviewedUploadPath(uploadOperation, split.arguments.upload_arguments)
      : "";
    const namedCourse = isJsonObject(split.arguments.upload_arguments) ? split.arguments.upload_arguments.course_id : undefined;
    if (!uploadPath || (namedCourse !== undefined && exactCourseId(namedCourse) !== exactCourseId(split.arguments.course_id))) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_file_upload_target_invalid",
        message: "Morrow needs one Canvas upload route and the exact ids that name its target before it can send this file.",
        recoverable: true,
      });
    }
    const courseId = exactCourseId(split.arguments.course_id);
    const binding = await this.currentBinding(split.options.sourceBindingId, signal);
    if (!courseId || binding?.provider !== "canvas" || binding.courseId !== courseId || binding.runtimeVerified !== true) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "course_binding_course_mismatch",
        message: "The selected Canvas binding is for a different or changed course.",
        recoverable: true,
      });
    }
    try {
      const response = await this.bridge.invoke({
        kind: "invoke_write",
        toolName: PRIVATE_CANVAS_COURSE_FILE_TOOL,
        operationKey: PRIVATE_CANVAS_COURSE_FILE_OPERATION,
        arguments: split.arguments,
        privateAttachment: separated.privateAttachment,
        sourceBindingId: split.options.sourceBindingId,
        operationId: split.options.operationId,
        outerGrant: split.options.outerGrant,
        ...(signal ? { signal } : {}),
      });
      if (!response.ok) return failedProblem(response.problem);
      return {
        schema: "morrow.canvas-connector.result.v1",
        ok: true,
        provider: "canvas",
        toolName: PRIVATE_CANVAS_COURSE_FILE_TOOL,
        operationKey: PRIVATE_CANVAS_COURSE_FILE_OPERATION,
        commandKind: "invoke_write",
        result: resultObject(response.result),
      };
    } catch (error) {
      return {
        schema: "morrow.canvas-connector.result.v1",
        ok: false,
        provider: "canvas",
        toolName: PRIVATE_CANVAS_COURSE_FILE_TOOL,
        operationKey: PRIVATE_CANVAS_COURSE_FILE_OPERATION,
        commandKind: "invoke_write",
        problem: bridgeFailureResult(error),
        ...bridgeErrorResultState(error),
      };
    }
  }

  private async callPrivateCanvasNewQuizHotSpot(
    rawArguments: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<JsonObject> {
    let separated: ReturnType<typeof splitPrivateAttachment>;
    try {
      separated = splitPrivateAttachment(rawArguments);
    } catch {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_private_attachment_invalid",
        message: "The staged private Hot Spot image could not be verified.",
        recoverable: false,
      });
    }
    if (separated.privateConversation || separated.privateAttachments) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: separated.privateConversation ? "canvas_private_conversation_refused" : "canvas_private_attachment_refused",
        message: separated.privateConversation
          ? "A private Canvas Inbox payload is not valid for a Hot Spot question."
          : "A private file bundle is not valid for one Hot Spot question.",
        recoverable: false,
      });
    }
    if (!separated.privateAttachment) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_private_attachment_required",
        message: "This reviewed Hot Spot question needs its staged private image.",
        recoverable: true,
      });
    }
    const split = splitBridgeCallArguments(separated.publicInput);
    if (!split.options.sourceBindingId || !split.options.operationId || !split.options.outerGrant) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_private_file_reservation_required",
        message: "This private Canvas Hot Spot route requires a current reviewed operation reservation.",
        recoverable: false,
      });
    }
    if (!canvasHotSpotAttachmentMatches(split.arguments, separated.privateAttachment)) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_private_attachment_mismatch",
        message: "The staged private image does not match this exact reviewed Hot Spot question.",
        recoverable: false,
      });
    }
    const courseId = exactCourseId(split.arguments.course_id);
    const binding = await this.currentBinding(split.options.sourceBindingId, signal);
    if (!courseId || binding?.provider !== "canvas" || binding.courseId !== courseId || binding.runtimeVerified !== true) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "course_binding_course_mismatch",
        message: "The selected Canvas binding is for a different or changed course.",
        recoverable: true,
      });
    }
    try {
      const response = await this.bridge.invoke({
        kind: "invoke_write",
        toolName: PRIVATE_CANVAS_HOT_SPOT_TOOL,
        operationKey: PRIVATE_CANVAS_HOT_SPOT_OPERATION,
        arguments: split.arguments,
        privateAttachment: separated.privateAttachment,
        sourceBindingId: split.options.sourceBindingId,
        operationId: split.options.operationId,
        outerGrant: split.options.outerGrant,
        ...(signal ? { signal } : {}),
      });
      if (!response.ok) return failedProblem(response.problem);
      return {
        schema: "morrow.canvas-connector.result.v1",
        ok: true,
        provider: "canvas",
        toolName: PRIVATE_CANVAS_HOT_SPOT_TOOL,
        operationKey: PRIVATE_CANVAS_HOT_SPOT_OPERATION,
        commandKind: "invoke_write",
        result: resultObject(response.result),
      };
    } catch (error) {
      return {
        schema: "morrow.canvas-connector.result.v1",
        ok: false,
        provider: "canvas",
        toolName: PRIVATE_CANVAS_HOT_SPOT_TOOL,
        operationKey: PRIVATE_CANVAS_HOT_SPOT_OPERATION,
        commandKind: "invoke_write",
        problem: bridgeFailureResult(error),
        ...bridgeErrorResultState(error),
      };
    }
  }

  private async callPrivateCanvasConversation(
    rawArguments: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<JsonObject> {
    let separated: ReturnType<typeof splitPrivateAttachment>;
    try {
      separated = splitPrivateAttachment(rawArguments);
    } catch {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_private_conversation_invalid",
        message: "The private Canvas Inbox payload could not be verified.",
        recoverable: false,
      });
    }
    if (separated.privateAttachment || separated.privateAttachments) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_private_conversation_refused",
        message: "A private file payload is not valid for a Canvas Inbox change.",
        recoverable: false,
      });
    }
    if (!separated.privateConversation) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_private_conversation_required",
        message: "This private Canvas Inbox route needs its sealed reviewed payload.",
        recoverable: false,
      });
    }
    const split = splitBridgeCallArguments(separated.publicInput);
    if (!canvasConversationArgumentsMatch(split.arguments, separated.privateConversation)) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_private_conversation_mismatch",
        message: "The reviewed Canvas Inbox payload does not match one exact current course.",
        recoverable: false,
      });
    }
    if (!split.options.sourceBindingId || !split.options.operationId || !split.options.outerGrant) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_private_conversation_reservation_required",
        message: "This private Canvas Inbox route requires one current reviewed operation reservation.",
        recoverable: false,
      });
    }
    const binding = await this.currentBinding(split.options.sourceBindingId, signal);
    if (binding?.provider !== "canvas" || binding.courseId !== separated.privateConversation.courseId || binding.runtimeVerified !== true) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "course_binding_course_mismatch",
        message: "The selected Canvas binding is for a different or changed course.",
        recoverable: true,
      });
    }
    try {
      const response = await this.bridge.invoke({
        kind: "invoke_write",
        toolName: PRIVATE_CANVAS_CONVERSATION_TOOL,
        operationKey: PRIVATE_CANVAS_CONVERSATION_OPERATION,
        arguments: {},
        privateConversation: separated.privateConversation,
        sourceBindingId: split.options.sourceBindingId,
        operationId: split.options.operationId,
        outerGrant: split.options.outerGrant,
        ...(signal ? { signal } : {}),
      });
      if (!response.ok) return failedProblem(response.problem);
      return {
        schema: "morrow.canvas-connector.result.v1",
        ok: true,
        provider: "canvas",
        toolName: PRIVATE_CANVAS_CONVERSATION_TOOL,
        operationKey: PRIVATE_CANVAS_CONVERSATION_OPERATION,
        commandKind: "invoke_write",
        result: resultObject(response.result),
      };
    } catch (error) {
      return {
        schema: "morrow.canvas-connector.result.v1",
        ok: false,
        provider: "canvas",
        toolName: PRIVATE_CANVAS_CONVERSATION_TOOL,
        operationKey: PRIVATE_CANVAS_CONVERSATION_OPERATION,
        commandKind: "invoke_write",
        problem: bridgeFailureResult(error),
        ...bridgeErrorResultState(error),
      };
    }
  }

  private async callPrivateMoodleEnrolmentCandidate(
    rawArguments: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<JsonObject> {
    let separated: ReturnType<typeof splitPrivateAttachment>;
    let split: ReturnType<typeof splitBridgeCallArguments>;
    try {
      separated = splitPrivateAttachment(rawArguments);
      split = splitBridgeCallArguments(separated.publicInput);
    } catch {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "moodle_enrolment_candidate_arguments_invalid",
        message: "This private Moodle candidate lookup needs one exact course and one exact full name.",
        recoverable: false,
      }, "moodle");
    }
    const parsed = privateMoodleEnrolmentCandidateArguments(split.arguments);
    if (!parsed || separated.privateAttachment || separated.privateAttachments || separated.privateConversation
      || split.options.outerGrant || split.options.canvasContentGuard || split.options.pageGuard || split.options.listResume
      || split.options.expectedBodySha256) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "moodle_enrolment_candidate_arguments_invalid",
        message: "This private Moodle candidate lookup accepts only one exact course and one exact full name.",
        recoverable: false,
      }, "moodle");
    }
    if (!split.options.sourceBindingId) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "moodle_binding_required",
        message: "This private Moodle candidate lookup needs one exact current Moodle binding.",
        recoverable: true,
      }, "moodle");
    }
    const binding = await this.currentBinding(split.options.sourceBindingId, signal);
    if (binding?.provider !== "moodle" || binding.courseId !== parsed.courseId || binding.runtimeVerified !== true) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "moodle_binding_course_mismatch",
        message: "The selected Moodle binding is for a different or changed course.",
        recoverable: true,
      }, "moodle");
    }
    try {
      const response = await this.bridge.invoke({
        kind: "invoke_read",
        toolName: PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL,
        operationKey: PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION,
        arguments: { course_id: parsed.courseId, query: parsed.query },
        sourceBindingId: split.options.sourceBindingId,
        operationId: split.options.operationId || `private-moodle-enrolment-candidate:${randomUUID()}`,
        ...(signal ? { signal } : {}),
      });
      if (!response.ok) return failedProblem(response.problem, "moodle");
      const result = privateMoodleEnrolmentCandidateResult(response.result, parsed.courseId);
      if (!result) {
        return failedProblem({
          schema: "morrow.bridge.problem.v1",
          code: "moodle_enrolment_candidate_result_invalid",
          message: "Morrow refused an invalid private Moodle candidate result.",
          recoverable: false,
        }, "moodle");
      }
      return {
        schema: "morrow.canvas-connector.result.v1",
        ok: true,
        provider: "moodle",
        toolName: PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL,
        operationKey: PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION,
        commandKind: "invoke_read",
        result,
      };
    } catch (error) {
      return {
        schema: "morrow.canvas-connector.result.v1",
        ok: false,
        provider: "moodle",
        toolName: PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL,
        operationKey: PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION,
        commandKind: "invoke_read",
        problem: bridgeFailureResult(error),
        ...bridgeErrorResultState(error),
      };
    }
  }

  async call(
    toolName: string,
    rawArguments: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<JsonObject> {
    if (signal?.aborted) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "request_cancelled_before_dispatch",
        message: "Morrow cancelled this request before the provider operation started.",
        recoverable: true,
      });
    }
    if (toolName === PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL) {
      return await this.callPrivateMoodleEnrolmentCandidate(rawArguments, signal);
    }
    if (toolName === PRIVATE_CANVAS_COURSE_FILE_TOOL) {
      return await this.callPrivateCanvasCourseFileTransfer(rawArguments, signal);
    }
    if (toolName === PRIVATE_CANVAS_HOT_SPOT_TOOL) {
      return await this.callPrivateCanvasNewQuizHotSpot(rawArguments, signal);
    }
    if (toolName === PRIVATE_CANVAS_CONVERSATION_TOOL) {
      return await this.callPrivateCanvasConversation(rawArguments, signal);
    }
    const operation = this.operations.get(toolName);
    if (!operation) return failedBeforeSend({
      schema: "morrow.bridge.problem.v1",
      code: "operation_unavailable",
      message: "This operation is not available in the installed Morrow connector. Refresh the tool list and select an available operation.",
      recoverable: true,
    });
    const provider = operationProvider(operation);
    let separated: ReturnType<typeof splitPrivateAttachment>;
    try {
      separated = splitPrivateAttachment(rawArguments);
    } catch {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: provider === "canvas" ? "canvas_private_attachment_invalid" : "moodle_private_attachment_invalid",
        message: provider === "canvas"
          ? "The staged private Canvas file attachment could not be verified."
          : "The staged private file attachment could not be verified.",
        recoverable: false,
      }, provider);
    }
    if (separated.privateConversation) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_private_conversation_refused",
        message: "A private Canvas Inbox payload is only accepted by Morrow's internal reviewed Inbox route.",
        recoverable: false,
      }, provider);
    }
    const privateMoodleStagedFile = privateMoodleStagedFileOperation(operation);
    if ((separated.privateAttachment || separated.privateAttachments) && !privateMoodleStagedFile) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: provider === "canvas" ? "canvas_private_attachment_refused" : "moodle_private_attachment_refused",
        message: provider === "canvas"
          ? "A private file attachment is only accepted by Morrow's internal reviewed Canvas course-file route."
          : "A private file attachment is only accepted for one exact Moodle staged-file change.",
        recoverable: false,
      }, provider);
    }
    if (privateMoodleStagedFile && ((privateMoodleStagedFile.attachmentMode === "single" && !separated.privateAttachment)
      || (privateMoodleStagedFile.attachmentMode === "multiple" && !separated.privateAttachments)
      || (separated.privateAttachment && separated.privateAttachments))) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "moodle_private_attachment_required",
        message: "This Moodle staged-file change needs its staged private file attachment.",
        recoverable: true,
      }, provider);
    }
    const split = splitBridgeCallArguments(separated.publicInput);
    if (provider === "moodle" && !moodleArgumentsUseExactIntegers(operation.inputSchema, split.arguments)) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "moodle_integer_out_of_range",
        message: "This Moodle action needs integer identifiers within JavaScript's exact integer range.",
        recoverable: false,
      }, provider);
    }
    if (privateMoodleStagedFile && ((privateMoodleStagedFile.attachmentMode === "single"
      && (!separated.privateAttachment || !moodleStagedFileAttachmentMatches(split.arguments, separated.privateAttachment, privateMoodleStagedFile.argumentNames)))
      || (privateMoodleStagedFile.attachmentMode === "multiple"
        && (!separated.privateAttachments || !moodleStagedFileAttachmentsMatch(split.arguments, separated.privateAttachments, privateMoodleStagedFile.argumentNames))))) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "moodle_private_attachment_mismatch",
        message: "The staged private file does not match this exact Moodle staged-file change.",
        recoverable: false,
      }, provider);
    }
    if ("morrow_canvas_content_guard" in split.arguments || "morrow_page_guard" in split.arguments) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_content_guard_transport_refused",
        message: "Canvas content guards must use Morrow's local controls.",
        recoverable: false,
      }, provider);
    }
    if ("morrow_list_resume" in split.arguments) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "bounded_list_resume_transport_refused",
        message: "A bounded list resume must use Morrow's local controls.",
        recoverable: false,
      }, provider);
    }
    if ("morrow_expected_body_sha256" in split.arguments) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_whole_body_digest_transport_refused",
        message: "A whole-body digest must use Morrow's local controls.",
        recoverable: false,
      }, provider);
    }
    if ("morrow_live_axe" in split.arguments) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_live_axe_transport_refused",
        message: "A live accessibility check must use Morrow's local controls.",
        recoverable: false,
      }, provider);
    }
    if ("morrow_as_user_id" in split.arguments) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_as_user_id_transport_refused",
        message: "A student view read must use Morrow's local controls.",
        recoverable: false,
      }, provider);
    }
    if (split.options.expectedBodySha256 && (operation.readOnly || provider !== "canvas")) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_whole_body_digest_refused",
        message: "A whole-body digest belongs to a Canvas update.",
        recoverable: false,
      }, provider);
    }
    if (split.options.listResume && !operation.readOnly) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "bounded_list_resume_write_refused",
        message: "A bounded list resume belongs to a read.",
        recoverable: false,
      }, provider);
    }
    if (split.options.liveAxe && !(operation.readOnly && provider === "canvas" && toolName === "canvas_show_page_courses")) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_live_axe_refused",
        message: "A live accessibility check belongs to one Canvas Page read.",
        recoverable: false,
      }, provider);
    }
    if (split.options.asUserId && !(operation.readOnly && provider === "canvas" && toolName === "canvas_show_page_courses"
      && /^[1-9][0-9]{0,18}$/.test(split.options.asUserId))) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_as_user_id_refused",
        message: "A student view read belongs to one Canvas Page read and a decimal test student id.",
        recoverable: false,
      }, provider);
    }
    if (split.options.canvasContentGuard && split.options.pageGuard) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "canvas_content_guard_ambiguous",
        message: "Canvas content guard controls are ambiguous.",
        recoverable: false,
      }, provider);
    }
    if (split.options.canvasContentGuard) {
      if (!supportedCanvasContentGuardOperation(operation, split.options.canvasContentGuard)
        || this.bridge.health().runtimeRevision !== this.expectedRuntimeRevision) {
        return failedBeforeSend({ schema: "morrow.bridge.problem.v1", code: "canvas_content_guard_unavailable", message: "This Canvas content repair needs the current Morrow extension and a connected course.", recoverable: true }, provider);
      }
    }
    if (split.options.pageGuard && (toolName !== "canvas_update_create_page_courses" || this.bridge.health().runtimeRevision !== this.expectedRuntimeRevision)) {
      return failedBeforeSend({ schema: "morrow.bridge.problem.v1", code: "canvas_content_guard_unavailable", message: "This legacy Page correction needs the current Morrow extension and a connected course.", recoverable: true }, provider);
    }
    const canvasHold = isCanvasOperation(operation) && !operation.readOnly
      ? canvasOperationAdmission(operation).write
      : undefined;
    if (canvasHold?.state === "held" && !guardedItemBankUpdate(operation, split.arguments)) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "course_scope_required",
        // The sentence for this exact hold class, the same one the published capability and the
        // extension Edit list show, so the person reads one plain reason wherever the hold appears.
        message: canvasAdmissionReason(canvasHold) || "Morrow holds this Canvas change before it is sent.",
        recoverable: true,
      }, provider);
    }
    const scopedCourse = courseScope(operation, split.arguments);
    if (provider === "canvas" && !scopedCourse.scoped) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "course_scope_required",
        message: "This Canvas action remains held because Morrow cannot prove that it belongs to the selected course.",
        recoverable: true,
      }, provider);
    }
    if ((provider === "moodle" || scopedCourse.scoped) && !split.options.sourceBindingId) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: provider === "moodle" ? "moodle_binding_required" : "course_binding_required",
        message: provider === "moodle"
          ? "This Moodle action needs one exact current Moodle binding."
          : "This Canvas course action needs one exact current course binding.",
        recoverable: true,
      }, provider);
    }
    if (scopedCourse.semanticTarget) {
      const binding = this.bindings().find((entry) => entry.sourceBindingId === split.options.sourceBindingId);
      if (!scopedCourse.objectId || binding?.provider !== provider || !exactCourseId(binding.courseId)) {
        return failedBeforeSend({
          schema: "morrow.bridge.problem.v1",
          code: "canvas_semantic_target_course_mismatch",
          message: `Morrow needs one exact Canvas ${scopedCourse.semanticTarget.object} and one selected course before it can change it.`,
          recoverable: true,
        }, provider);
      }
    } else if (scopedCourse.site) {
      const binding = this.bindings().find((entry) => entry.sourceBindingId === split.options.sourceBindingId);
      if (binding?.provider !== provider) {
        return failedBeforeSend({
          schema: "morrow.bridge.problem.v1",
          code: "course_binding_required",
          message: "This Canvas site action needs one exact current Canvas connection.",
          recoverable: true,
        }, provider);
      }
    } else if (scopedCourse.scoped) {
      const binding = this.bindings().find((entry) => entry.sourceBindingId === split.options.sourceBindingId);
      if (!scopedCourse.courseId || binding?.provider !== provider || binding.courseId !== scopedCourse.courseId) {
        return failedBeforeSend({
          schema: "morrow.bridge.problem.v1",
          code: provider === "moodle" ? "moodle_binding_course_mismatch" : "course_binding_course_mismatch",
          message: provider === "moodle"
            ? "The selected Moodle binding is for a different course."
            : "The selected Canvas binding is for a different course.",
          recoverable: true,
        }, provider);
      }
    }
    if (provider === "moodle" && !operation.readOnly && !/^[0-9a-f]{64}$/.test(String(split.arguments.expected_digest || ""))) {
      return failedBeforeSend({
        schema: "morrow.bridge.problem.v1",
        code: "moodle_expected_digest_required",
        message: "This Moodle change needs the snapshot digest from its exact preceding read.",
        recoverable: true,
      }, provider);
    }
    const kind = operation.readOnly ? "invoke_read" : "invoke_write";
    try {
      const response = await this.bridge.invoke({
        kind,
        toolName,
        operationKey: operation.key,
        arguments: {
          ...split.arguments,
          ...(split.options.canvasContentGuard ? { morrow_canvas_content_guard: split.options.canvasContentGuard } : {}),
          ...(split.options.pageGuard ? { morrow_page_guard: split.options.pageGuard } : {}),
          ...(split.options.expectedBodySha256 ? { morrow_expected_body_sha256: split.options.expectedBodySha256 } : {}),
          ...(split.options.listResume ? {
            morrow_list_resume: split.options.listResume.nextPage === undefined
              ? {}
              : { next_page: split.options.listResume.nextPage },
          } : {}),
          ...(split.options.liveAxe ? { morrow_live_axe: true } : {}),
          ...(split.options.asUserId ? { morrow_as_user_id: split.options.asUserId } : {}),
        },
        ...(separated.privateAttachment ? { privateAttachment: separated.privateAttachment } : {}),
        ...(separated.privateAttachments ? { privateAttachments: separated.privateAttachments } : {}),
        sourceBindingId: split.options.sourceBindingId,
        operationId: split.options.operationId || `operation:${randomUUID()}`,
        ...(split.options.outerGrant ? { outerGrant: split.options.outerGrant } : {}),
        ...(signal ? { signal } : {}),
      });
      if (!response.ok) return failedProblem(
        response.problem,
        provider,
        readDescriptorOf(response.result),
        undefined,
        providerReadFailureOf(response.result),
      );
      return {
        schema: "morrow.canvas-connector.result.v1",
        ok: true,
        provider,
        toolName,
        operationKey: operation.key,
        commandKind: kind,
        result: resultObject(response.result),
      };
    } catch (error) {
      // A cancellation that lands before the provider operation is dispatched
      // must read as "not sent", never as an unclassified bridge failure.
      // The bridge's pre-dispatch checkpoints throw the signal's own
      // AbortError (for example when the edit-permission detail round trip
      // resolves after the abort), and a queued bridge command rejects with
      // BridgeRequestCancelledError. For a write, both mean the provider
      // never saw the change.
      const cancelledBeforeDispatch = error instanceof DOMException && error.name === "AbortError"
        || (error instanceof BridgeRequestCancelledError && kind !== "invoke_read");
      if (cancelledBeforeDispatch) {
        return failedBeforeSend({
          schema: "morrow.bridge.problem.v1",
          code: "request_cancelled_before_dispatch",
          message: "Morrow cancelled this request before the provider operation started.",
          recoverable: true,
        }, provider);
      }
      return {
        schema: "morrow.canvas-connector.result.v1",
        ok: false,
        provider,
        toolName,
        operationKey: operation.key,
        commandKind: kind,
        problem: bridgeFailureResult(error),
        ...bridgeErrorResultState(error),
      };
    }
  }

  acceptsPublicPrivacyScope(toolName: string, args: Readonly<Record<string, unknown>>, binding: SourcePrivacyBinding): boolean {
    if (toolName === "morrow_browser_edit_options") return args.source_binding_id === binding.sourceBindingId;
    const operation = this.operations.get(toolName);
    if (!operation || operationProvider(operation) !== binding.provider) return false;
    if (!isCanvasOperation(operation) && operation.provider === "moodle" && operation.readOnly
      && !moodleSourceHistoryAvailable(toolName, operation.dataClass)) return false;
    const scope = courseScope(operation, args);
    return scope.site === true || (scope.scoped && scope.courseId === binding.courseId);
  }

  async privacyRoster(binding: SourcePrivacyBinding): Promise<readonly LearnerIdentity[]> {
    if (binding.provider === "canvas") {
      const collect = async (tool: string, args: JsonObject, failure: string) => collectCanvasPrivacyCollection(async (nextPage) => {
        const result = await this.call(tool, { ...args, course_id: binding.courseId, morrow_max_pages: 50,
          _morrow: { source_binding_id: binding.sourceBindingId, list_resume: nextPage ? { next_page: nextPage } : {} } });
        if (result.ok !== true || result.commandKind !== "invoke_read" || !isJsonObject(result.result)) throw new Error(failure);
        return result.result;
      }, failure);
      const current = await collect("canvas_list_users_in_course_users", {
        include: ["enrollments", "uuid"], enrollment_type: ["student"],
        enrollment_state: ["active", "invited", "rejected", "completed", "inactive"],
      }, "privacy_roster_incomplete");
      const deleted = await collect("canvas_list_enrollments_courses", {
        type: ["StudentEnrollment"], state: ["deleted"], include: ["uuid"],
      }, "privacy_roster_history_incomplete");
      return canvasPrivacyRoster(current, deleted, String(binding.courseId));
    }
    const result = await this.call(binding.provider === "moodle" ? "moodle_get_course_participant_roster" : "canvas_list_users_in_course_users", {
      course_id: binding.courseId,
      ...(binding.provider === "moodle" ? {} : {
        include: ["enrollments", "uuid"], enrollment_type: ["student"],
        enrollment_state: ["active", "invited", "rejected", "completed", "inactive"], morrow_max_pages: 50,
      }),
      _morrow: { source_binding_id: binding.sourceBindingId },
    });
    const browser = isJsonObject(result.result) ? result.result : undefined;
    if (result.ok !== true || result.commandKind !== "invoke_read" || !browser || browser.ok !== true
      || browser.sent !== true || browser.truncated !== false) throw new Error("privacy_roster_incomplete");
    if (binding.provider === "moodle") {
      const roster = isJsonObject(browser.data) ? browser.data : undefined;
      if (!roster || roster.schema !== "morrow.moodle-course-roster.v1" || roster.status !== "complete" || roster.complete !== true
        || ["sourceBindingId", "courseId", "origin", "siteUrl", "principalFingerprint", "sessionGeneration", "catalogDigest"]
          .some((field) => roster[field] !== (binding as unknown as JsonObject)[field])) throw new Error("privacy_roster_mismatch");
      return sourcePrivacyRoster(roster.identities);
    }
    throw new Error("privacy_roster_provider_unavailable");
  }

  async close(): Promise<void> {
    await this.bridge.close();
  }
}

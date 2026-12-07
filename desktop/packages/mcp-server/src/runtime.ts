import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SdkError, SdkErrorCode } from "@modelcontextprotocol/client";
import { sanitizeCourseHtml, textHasCredentialQuery } from "./approval-preview.js";
import {
  MAX_BRIDGE_UI_LEARNER_NAME_REVIEWS,
  MAX_BRIDGE_UI_REVIEWS,
  STRUCTURAL_EDIT_FIELDS,
  normalizeBridgeBindings,
  normalizeBridgeEditOptionsResult,
  normalizeBridgeImageOcrReply,
  normalizeBridgeImageScrubReply,
  normalizeBridgePrivateConversation,
  normalizeBridgeUiState,
  type BridgeBinding,
  type BridgeEditOption,
  type BridgeEditPermissionRule,
  type BridgeImageOcrArgs,
  type BridgeImageOcrReply,
  type BridgeImageScrubArgs,
  type BridgeImageScrubReply,
  type BridgePrivateAttachment,
  type BridgePrivateConversation,
  type BridgeUiReview,
  type BridgeUiApprovalPresence,
  type BridgeUiLearnerNames,
  type BridgeUiState,
} from "@morrow/bridge-protocol";
import {
  isJsonObject,
  sha256Json,
  sha256Text,
  upstreamCatalogDigest,
  type CatalogSnapshot,
  type CatalogSource,
  type CatalogTool,
  type GatewayCallMeta,
  type GatewayHealth,
  type JsonObject,
  type McpRuntimeHealth,
  type PublicationPolicyHealth,
  type RequestedByIdentity,
  type RuntimeProfile,
  type SourceAttestationHealth,
  type ToolAnnotations,
} from "@morrow/contracts";
import {
  canvasResultBindingArtifactFromVerifiedConnector,
  decryptCanvasRestorePreimage,
  encryptCanvasResultBindingArtifact,
  encryptCanvasRestorePreimage,
  normalizeCanvasRestorePreimage,
  type CanvasRestorePreimageArtifact,
} from "@morrow/batch-engine";
import {
  applyPublicationPolicy,
  ArtifactGenerationRegistry,
  BRIDGE_NOT_CONNECTED_TEXT,
  LearnerRoster,
  LearnerVault,
  canonicalMorrowResult,
  canvasPrivacyRoster,
  collectCanvasPrivacyCollection,
  decodeExactUtf8,
  moodleSourceHistoryAvailable,
  learnerLabelInClassReadableField,
  LEARNER_LABEL_IN_WRITE_REFUSAL,
  mergeCatalog,
  normalizeLearnerIdentity,
  normalizeUpstreamResult,
  redactLearnerEgress,
  redactLearnerEgressBatch,
  scrubSensitiveCourseText,
  resolveLearnerTokens,
  safeUpstreamFailure,
  sourceLearnerIdentifierFields,
  annotateNamesMayNotBeMasked,
  asGuardRefusal,
  egressPrivacyErrorType,
  isGuardRefusal,
  isTeachingContentRead,
  plainScrubEgress,
  plainScrubEgressResult,
  projectOutput,
  stagedEgressPrivacy,
  type LearnerIdentity,
  type LearnerScope,
  type LearnerTextRedactionContext,
  type OutputPrivacyContext,
  type OutputPrivacyDescriptor,
  type ProjectedOutput,
} from "@morrow/gateway-core";
import { wholeBodyEditRefusal } from "./canvas-write-integrity.js";
import { ensureTableCaptions } from "./table-captions.js";
import {
  changesNameOrTitle,
  effectiveName,
  effectivePublished,
  modulePrerequisiteRefusal,
  publishPlaceholderRefusals,
  publishRefusalMessage,
  type PublishState,
} from "./publish-integrity.js";
import { courseCopiesHint, findCourseCopies, type CourseCopiesResult } from "./course-find-copies.js";
import { gradingReport, gradingVerification } from "./grading-consistency.js";
import {
  canvasOperationMap,
  evaluateBrowserReadback,
  loadCanvasApiCatalog,
  matchesReadbackAssertions,
  planBrowserReadback,
  readbackFieldValue,
  type BrowserReadbackAssertion,
  type BrowserReadbackPlan,
  type BrowserReadbackResult,
  type CanvasReadbackOperation,
  type CanvasRecoveryDescriptor,
  type CanvasRecoveryRead,
  canvasReviewedUploadPath,
  canvasReviewedUploadRoute,
  canvasDeclaredReadback,
  canvasRecordListing,
  canvasUploadListingRead,
  stableText,
} from "@morrow/canvas-api-catalog";
import {
  GatewayOperationConflictError,
  GatewayOperationJournal,
  ProviderEffectBroker,
  ProviderEffectTargetConflictError,
  EFFECT_TARGET_IDENTITY_VERSION,
  isCorrectableEffectOperation,
  normalizeRestorePoint,
  ProviderEffectTargetIdentityVersionError,
  ProviderEffectTargetScopeUnknownError,
  classifySourceResult,
  effectOperationProjection,
  operationRecordProjection,
  type EffectOperationRecord,
  type EffectReadbackOutcome,
  type EffectRestorePoint,
  type EffectVerificationEffect,
  type DispatchReservationOptions,
  type EffectBatchRevocation,
  type EffectAuthoritySnapshot,
  type EffectAuthorization,
  type FrozenReadbackPlan,
  type GatewayOperationRecord,
  type GatewayOperationState,
} from "@morrow/operation-journal";
import { StdioMcpUpstream, UpstreamNotDispatchedError } from "@morrow/upstream-mcp";
import gatewayPackage from "../package.json" with { type: "json" };
import { FileStageStore, MAX_STAGED_FILE_BYTES, type FileStageBinding, type FileStageScope } from "./file-staging.js";
import { DESTRUCTIVE_EDIT_REFUSAL, EditAccessReviews, FIELD_SELECTION_EDIT_REFUSAL } from "./edit-access-review.js";
import { validItemBankFanOutReceipt } from "./item-bank-fan-out.js";
import { itemBankFanOutPlanRefusal } from "./item-bank-repair.js";
import { readExactTrustFile, readExactTrustJson } from "./exact-trust-file.js";

export const MAX_PUBLICATION_POLICY_BYTES = 8 * 1024 * 1024;
export const MAX_MCP_RUNTIME_MANIFEST_BYTES = 1024 * 1024;
const REVIEW_LEARNER_NAMES_LIFETIME_MS = 15 * 60_000;

const NEW_QUIZ_ACCOMMODATION_TOOLS = new Set([
  "canvas_set_course_level_accommodations",
  "canvas_set_quiz_level_accommodations",
]);

export function bindNewQuizAccommodationEffectGuard(
  upstreamName: string,
  input: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  if (!NEW_QUIZ_ACCOMMODATION_TOOLS.has(upstreamName)) return { ...input };
  const output = structuredClone(input) as Record<string, unknown>;
  const payload: JsonObject = {};
  for (const key of ["user_id", "extra_time", "extra_attempts", "apply_to_in_progress_quiz_sessions", "reduce_choices_enabled"] as const) {
    if (output[key] !== undefined) payload[key] = output[key];
  }
  if (typeof payload.user_id !== "string" || !/^[1-9][0-9]{0,18}$/.test(payload.user_id)) {
    throw new Error("learner_token_unavailable");
  }
  output.morrow_new_quiz_effect_guard = { kind: "accommodation", payload_sha256: sha256Json(payload) };
  return output;
}
import {
  CANVAS_COURSE_FILE_TRANSFER_TOOL,
  CANVAS_FOLDER_UPLOAD_TOOL,
  CANVAS_FILE_APPROVAL_TTL_MS,
  canvasCourseFileUploadInputSchema,
  canvasFileScope,
  contentTypeForCanvasFile,
  isCanvasCourseFileTransfer,
  readWorkspaceMaterial,
} from "./canvas-file-transfer.js";
import {
  assertHotSpotImageBytes,
  CANVAS_NEW_QUIZ_HOT_SPOT_APPROVAL_TTL_MS,
  CANVAS_NEW_QUIZ_HOT_SPOT_TOOL,
  canvasNewQuizHotSpotContentType,
  canvasNewQuizHotSpotRequestSchema,
  canvasNewQuizHotSpotScope,
  exactHotSpotTemplate,
  isCanvasNewQuizHotSpotTransfer,
} from "./canvas-new-quiz-hot-spot.js";
import { prepareNewQuizHotSpotCreate, type NewQuizItemCreateInput } from "./new-quiz-item-lifecycle.js";
import {
  assertNoPrivateAttachmentInput,
  isMoodleStagedFile,
  moodleStagedFileCapability,
  MOODLE_STAGED_FILE_CAPABILITIES,
  moodleStagedFileCapabilityForMapping,
  moodleStagedFileScope,
  moodleFolderFilesInputSchema,
  moodleResourceFileInputSchema,
  moodleResourceFileReplacementInputSchema,
  readWorkspaceFile,
  RESOURCE_FILE_APPROVAL_TTL_MS,
  type MoodleStagedFileKind,
} from "./moodle-resource-file.js";
import {
  MOODLE_ASSIGNMENT_SUBMISSION_SUMMARY_OPERATION,
  MOODLE_ASSIGNMENT_SUBMISSION_SUMMARY_TOOL,
  projectMoodleAssignmentSubmissionSummaryBrowserResult,
} from "./moodle-assignment-submissions.js";
import {
  MOODLE_ASSIGNMENT_FEEDBACK_OPERATION,
  MOODLE_ASSIGNMENT_FEEDBACK_TOOL,
  MOODLE_ASSIGNMENT_SUBMISSION_OPERATION,
  MOODLE_ASSIGNMENT_SUBMISSION_TOOL,
  projectMoodleAssignmentFeedbackBrowserResult,
  projectMoodleAssignmentSubmissionBrowserResult,
  projectPublicMoodleAssignmentFeedbackResult,
  projectPublicMoodleAssignmentSubmissionResult,
} from "./moodle-assignment-submission-detail.js";
import {
  CANVAS_CLASSIC_QUIZ_SUBMISSION_SUMMARY_OPERATION,
  CANVAS_CLASSIC_QUIZ_SUBMISSION_SUMMARY_TOOL,
  projectCanvasClassicQuizSubmissionSummaryBrowserResult,
} from "./canvas-classic-quiz-submissions.js";
import { canvasCourseSummaryRoute, type CanvasCourseSummaryRoute } from "./canvas-course-summaries.js";
import {
  MOODLE_QUIZ_ATTEMPT_SUMMARY_OPERATION,
  MOODLE_QUIZ_ATTEMPT_SUMMARY_TOOL,
  projectMoodleQuizAttemptSummaryBrowserResult,
} from "./moodle-quiz-attempt-summaries.js";
import {
  MOODLE_QUIZ_ATTEMPT_OPERATION,
  MOODLE_QUIZ_ATTEMPT_TOOL,
  MOODLE_QUIZ_MANUAL_GRADING_QUEUE_OPERATION,
  MOODLE_QUIZ_MANUAL_GRADING_QUEUE_TOOL,
  MOODLE_QUIZ_REGRADE_REPORT_OPERATION,
  MOODLE_QUIZ_REGRADE_REPORT_TOOL,
  projectMoodleQuizAttemptBrowserResult,
  projectMoodleQuizManualGradingQueueBrowserResult,
  projectMoodleQuizRegradeReportBrowserResult,
  projectPublicMoodleQuizAttemptResult,
} from "./moodle-quiz-attempt-detail.js";
import {
  MOODLE_FORUM_ACTIVITY_SUMMARY_OPERATION,
  MOODLE_FORUM_ACTIVITY_SUMMARY_TOOL,
  projectMoodleForumActivitySummaryBrowserResult,
  projectPublicMoodleForumActivitySummaryResult,
} from "./moodle-forum-activity-summaries.js";
import {
  moodleActivityContentReadByTool,
  projectMoodleActivityContentBrowserResult,
  type MoodleActivityContentRead,
} from "./moodle-activity-content.js";
import {
  MOODLE_SCORM_ATTEMPT_SUMMARY_OPERATION,
  MOODLE_SCORM_ATTEMPT_SUMMARY_TOOL,
  MOODLE_SCORM_LEARNER_REPORT_OPERATION,
  MOODLE_SCORM_LEARNER_REPORT_TOOL,
  projectMoodleScormAttemptSummaryBrowserResult,
  projectMoodleScormLearnerReportBrowserResult,
  projectPublicMoodleScormLearnerReportResult,
} from "./moodle-scorm-reports.js";
import {
  MOODLE_GRADE_REPORT_SUMMARY_OPERATION,
  MOODLE_GRADE_REPORT_SUMMARY_TOOL,
  MOODLE_LEARNER_GRADE_REPORT_OPERATION,
  MOODLE_LEARNER_GRADE_REPORT_TOOL,
  projectMoodleGradeReportSummaryBrowserResult,
  projectMoodleLearnerGradeReportBrowserResult,
  projectPublicMoodleLearnerGradeReportResult,
} from "./moodle-grade-reports.js";
import {
  MOODLE_COURSE_PARTICIPANTS_OPERATION,
  MOODLE_COURSE_PARTICIPANTS_TOOL,
  MOODLE_ENROLMENT_METHODS_OPERATION,
  MOODLE_ENROLMENT_METHODS_TOOL,
  MOODLE_PARTICIPANT_ENROLMENT_OPERATION,
  MOODLE_PARTICIPANT_ENROLMENT_TOOL,
  projectMoodleCourseParticipantsBrowserResult,
  projectMoodleEnrolmentMethodsBrowserResult,
  projectMoodleParticipantEnrolmentBrowserResult,
  projectPublicMoodleCourseParticipantsResult,
  projectPublicMoodleParticipantEnrolmentResult,
} from "./moodle-participants.js";
import {
  type MoodleCourseReportRead,
  moodleCourseReportReadByTool,
  projectMoodleCourseReportBrowserResult,
  projectPublicMoodleCourseReportResult,
} from "./moodle-reports.js";
import {
  type MoodleSiteAdministrationRead,
  moodleSiteAdministrationReadByTool,
  projectMoodleSiteAdministrationBrowserResult,
} from "./moodle-site-inventory.js";
import {
  MOODLE_COURSE_LIST_OPERATION,
  MOODLE_COURSE_LIST_TOOL,
  moodleCourseListRequest,
  projectMoodleCourseList,
} from "./moodle-course-list.js";
import {
  MOODLE_ENROL_CANDIDATE_INPUT_TOOL,
  MOODLE_ROSTER_LEARNER_INPUT_TOOLS,
  PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION,
  PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL,
  PUBLIC_MOODLE_ENROLMENT_CANDIDATE_TOOL,
  assertPublicMoodleLearnerInput,
  isMoodleLearnerToken,
} from "./moodle-learner-input.js";
import {
  MOODLE_QUESTION_BANK_IMPACT_SCOPE_OPERATION,
  MOODLE_QUESTION_BANK_IMPACT_SCOPE_TOOL,
  projectMoodleQuestionBankImpactScopeBrowserResult,
} from "./moodle-question-impact.js";
import {
  MOODLE_LESSON_PAGE_LIST_OPERATION,
  MOODLE_LESSON_PAGE_LIST_TOOL,
  MOODLE_LESSON_PAGE_OPERATION,
  MOODLE_LESSON_PAGE_TOOL,
  projectMoodleLessonPageBrowserResult,
  projectMoodleLessonPageListBrowserResult,
} from "./moodle-lesson-pages.js";
import {
  CANVAS_CONVERSATION_PLAN_SCHEMA,
  CANVAS_CONVERSATION_TRANSFER_OPERATION,
  canvasConversationInputSchema,
  canvasConversationPlan,
  isCanvasConversationTransfer,
  type CanvasConversationInput,
} from "./canvas-conversations.js";
import { assertUniqueCanonicalUpstreamIds, type GatewayConfig } from "./config.js";

// Blocker 1: a submission comment may name only the submission's own student. These four routes
// carry `comment_text_comment`; every other write keeps names refused. The two anonymous routes
// name no `user_id`, so their comment text never restores a label.
const SUBMISSION_COMMENT_TOOLS: ReadonlySet<string> = new Set([
  "canvas_grade_or_comment_on_submission_courses",
  "canvas_grade_or_comment_on_submission_sections",
  "canvas_grade_or_comment_on_submission_by_anonymous_id_courses",
  "canvas_grade_or_comment_on_submission_by_anonymous_id_sections",
]);
const LEARNER_LABEL_TOKEN = /^(?:Student A[1-9][0-9]*|learner_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/u;
import { BLACKBOARD_EFFECT_GRANT_MAX_LIFETIME_MS, signBlackboardEffectGrant } from "@morrow/blackboard-learn-api";
import {
  BLACKBOARD_CONTENT_PATCH_APPLY_TOOL,
  BLACKBOARD_CONTENT_PATCH_PLAN_NATIVE_TOOL,
  BLACKBOARD_CONTENT_PATCH_PLAN_TOOL,
  BLACKBOARD_CONTENT_PATCH_VERIFY_TOOL,
  blackboardContentPatchInputSchema,
  type BlackboardContentPatchInput,
} from "./blackboard-content-patch.js";
import { BLACKBOARD_ACTIONS, BLACKBOARD_ATTACHMENT_APPLY_TOOL } from "./blackboard-actions.js";
import { resolveResultArtifact, ResultArtifactStore } from "./result-artifacts.js";
import {
  verifyLocalGitSourceAttestation,
  verifyLocalGitStdioLaunch,
} from "./source-attestation.js";
import {
  resolveApprovalReviewContext,
  type ApprovalReviewReadCache,
  type ApprovalReviewContext,
} from "./approval-context.js";
import { MORROW_NATIVE_TOOL_NAMES } from "./native-tool-manifest.js";
export { MORROW_NATIVE_TOOL_NAMES } from "./native-tool-manifest.js";

const INTERNAL_SOURCE_TOOL_NAMES = Object.freeze([
  "morrow_browser_edit_policy_set",
  "morrow_bridge_maintenance",
  "morrow_bridge_restore_preimage",
  "morrow_canvas_image_ocr",
  "morrow_canvas_image_scrub",
  "morrow_private_chat_exchange",
] as const);

/**
 * These helpers stay in the merged catalog so Morrow can make source-owned
 * privacy calls. They are never capabilities an MCP client can discover or
 * invoke. This list is what hides them. A private browser-catalog entry also
 * carries `morrowPrivate: true`, and
 * `packages/mcp-server/test/moodle-private-tools.test.ts` holds the Moodle side
 * of the two to the same set.
 */
export const PRIVATE_SOURCE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "moodle_get_course_participant_roster",
  PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL,
  "canvas_get_all_quiz_submissions",
  "canvas_transfer_course_file",
  CANVAS_NEW_QUIZ_HOT_SPOT_TOOL,
  "canvas_send_private_conversation",
  "blackboard_plan_course_group",
  "blackboard_apply_reviewed_course_group",
  "blackboard_verify_course_group",
  "blackboard_plan_course_group_patch",
  "blackboard_apply_reviewed_course_group_patch",
  "blackboard_verify_course_group_patch",
  "blackboard_plan_group_membership",
  "blackboard_apply_reviewed_group_membership",
  "blackboard_verify_group_membership",
  "blackboard_plan_group_membership_removal",
  "blackboard_apply_reviewed_group_membership_removal",
  "blackboard_verify_group_membership_removal",
  "blackboard_plan_content_patch",
  "blackboard_apply_reviewed_content_patch",
  "blackboard_verify_content_patch",
  "blackboard_plan_content_attachment",
  "blackboard_apply_reviewed_content_attachment",
  "blackboard_verify_content_attachment",
  "blackboard_plan_membership_patch",
  "blackboard_apply_reviewed_membership_patch",
  "blackboard_verify_membership_patch",
  "blackboard_plan_gradebook_column_patch",
  "blackboard_apply_reviewed_gradebook_column_patch",
  "blackboard_verify_gradebook_column_patch",
  "blackboard_plan_gradebook_grade_patch",
  "blackboard_apply_reviewed_gradebook_grade_patch",
  "blackboard_verify_gradebook_grade_patch",
  "blackboard_plan_ultra_assignment",
  "blackboard_apply_reviewed_ultra_assignment",
  "blackboard_verify_ultra_assignment",
  "blackboard_plan_course_announcement",
  "blackboard_apply_reviewed_course_announcement",
  "blackboard_verify_course_announcement",
  "blackboard_plan_course_announcement_patch",
  "blackboard_apply_reviewed_course_announcement_patch",
  "blackboard_verify_course_announcement_patch",
  "blackboard_plan_course_availability",
  "blackboard_apply_reviewed_course_availability",
  "blackboard_verify_course_availability",
  "blackboard_plan_content_dated_visibility",
  "blackboard_apply_reviewed_content_dated_visibility",
  "blackboard_verify_content_dated_visibility",
  "blackboard_plan_course_copy",
  "blackboard_apply_reviewed_course_copy",
  "blackboard_verify_course_copy",
]);

const BLACKBOARD_CREATE_READBACK_CONTRACTS: Readonly<Record<string, Readonly<{ schema: string; readback: string }>>> = Object.freeze({
  blackboard_verify_ultra_assignment: Object.freeze({
    schema: "morrow.blackboard.ultra-assignment.comparator.v2",
    readback: "content_and_gradebook_column",
  }),
  blackboard_verify_course_announcement: Object.freeze({
    schema: "morrow.blackboard.course-announcement.comparator.v2",
    readback: "reviewed_fields",
  }),
  blackboard_verify_course_group: Object.freeze({
    schema: "morrow.blackboard.course-group.comparator.v2",
    readback: "reviewed_fields",
  }),
});

function blackboardCreateReadbackContract(mapping: CatalogTool): Readonly<{ schema: string; readback: string }> | null {
  return BLACKBOARD_CREATE_READBACK_CONTRACTS[mapping.upstreamName] || null;
}

let canvasPlainLabels: ReadonlyMap<string, string> | undefined;

/**
 * The generated Canvas readback catalog, loaded once. A field restore replans from the same
 * entries the extension used to build the pre-image, so it compares fresh values at the
 * assertion paths Canvas actually returns instead of at the catalog input names.
 */
let canvasReadbackCatalog: readonly CanvasReadbackOperation[] | undefined;

function loadCanvasReadbackCatalog(): readonly CanvasReadbackOperation[] {
  if (canvasReadbackCatalog) return canvasReadbackCatalog;
  try {
    const path = resolve(dirname(fileURLToPath(import.meta.url)), "../../../artifacts/canvas-api/canvas-api-catalog.json");
    if (!existsSync(path)) return (canvasReadbackCatalog = []);
    return (canvasReadbackCatalog = [...canvasOperationMap(loadCanvasApiCatalog(path)).values()]);
  } catch {
    return (canvasReadbackCatalog = []);
  }
}

/**
 * Every Canvas write operation's curated plain label (WI-3.5), read from the generated
 * catalog once and cached for the process. A missing catalog (an isolated test, a
 * packaging layout without the artifact) leaves the map empty; the caller's own
 * fallback still names the change.
 */
function loadCanvasPlainLabels(): ReadonlyMap<string, string> {
  try {
    const path = resolve(dirname(fileURLToPath(import.meta.url)), "../../../artifacts/canvas-api/canvas-api-catalog.json");
    if (!existsSync(path)) return new Map();
    const labels = new Map<string, string>();
    for (const operation of canvasOperationMap(loadCanvasApiCatalog(path)).values()) {
      if (operation.plainLabel) labels.set(operation.toolName, operation.plainLabel);
    }
    return labels;
  } catch {
    return new Map();
  }
}

/**
 * The Bridge waits up to 9 minutes for the educator's next Private Chat message
 * (canvas-connector-mcp privateChatExchange). The gateway's call to the connector
 * outlasts that wait, so the Bridge, not the MCP SDK's 60-second request default,
 * decides when a wait ends.
 */
const PRIVATE_CHAT_EXCHANGE_TIMEOUT_MS = 10 * 60_000;

/** No Private Chat message arrived before the wait ended, and the drawer was cleared. */
export class PrivateChatWaitEndedError extends Error {
  constructor() {
    super("private_chat_wait_ended");
  }
}

/**
 * The connector answered a Private Chat exchange with Morrow Bridge's reason instead of a message,
 * for example no Bridge connected. `code` is that reason's code, or "" when it named none.
 */
export class PrivateChatBridgeProblemError extends Error {
  constructor(readonly code: string) {
    super("private_chat_bridge_problem");
  }
}

/** A selected Edit category names an action this gateway cannot invoke. */
export class EditCategoryUnavailableError extends Error {
  constructor(readonly categoryId: string, readonly reason: string) {
    super("edit_access_category_unavailable");
  }
}

/** The distinct reasons a correction request cannot be planned. Each names one problem the
 * person can act on, instead of one opaque "operation unavailable" for every refusal. */
export type CorrectionPreconditionCode = "correction_not_applicable" | "correction_tool_invalid" | "restore_not_available" | "restore_refused";

/**
 * A correction request that failed a precondition before any correction could be planned: the saved
 * request cannot take a correction, or the named correction tool is not a current mutating Morrow
 * editing tool. `code` is the stable reason the calling tool turns into a `morrow.problem.v1`; the
 * message is plain text a person reads.
 */
export class CorrectionPreconditionError extends Error {
  override readonly name = "CorrectionPreconditionError";
  constructor(readonly code: CorrectionPreconditionCode, message: string) {
    super(message);
  }
}

const LEARNER_PRIVACY_REFUSAL_TEXT = "Morrow did not return this result because its learner privacy boundary could not be established.";

/** The fixed person-facing sentence for a privacy-boundary refusal. */
export function privacyProblemText(code: string): string {
  if (code === "morrow_result_processing_failed") {
    return "Morrow could not prepare this result. Check the operation status before another change.";
  }
  if (code === "privacy_browser_binding_unverified") {
    return "Open this course in Chrome and sign in, then select Connect this course in Morrow Bridge. Its signed-in Canvas or Moodle tab is closed, has changed, or is signed out, so Morrow cannot confirm the course connection.";
  }
  // Closing Chrome or disconnecting a course is a step the person can take, not a privacy fault.
  if (code === "privacy_browser_bridge_not_connected") return BRIDGE_NOT_CONNECTED_TEXT;
  if (code === "privacy_browser_bridge_port_in_use") {
    return "Another Morrow is already connected to Morrow Bridge, so this Morrow could not reach the course. Close the other Morrow, or use one Morrow for all your assistants.";
  }
  if (code === "privacy_browser_binding_missing") {
    return "This course is not connected in Morrow Bridge, so Morrow could not reach it. Open the course in Chrome and sign in, then select Connect this course in the Morrow Bridge popup. Then ask again.";
  }
  // The connection is working and carries another course, so this names what is
  // true instead of pointing at the privacy boundary.
  if (code === "canvas_course_not_connected") {
    return "This request names a course that is not the one this Morrow connection carries. Connect that course in Morrow Bridge, or ask for this change in the connected course.";
  }
  return LEARNER_PRIVACY_REFUSAL_TEXT;
}

/** Published input names a refusal may carry, in Morrow's own vocabulary. */
export function refusedCapabilityInputs(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 8) return [];
  const names = value.filter((name): name is string => typeof name === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(name));
  return names.length === value.length ? [...new Set(names)].sort() : [];
}

/** The refusal sentence, naming the inputs it refused when it knows them. */
export function capabilityInputRefusalText(code: string, inputs: readonly string[]): string {
  const text = capabilityProblemText(code);
  return inputs.length === 0
    ? text
    : `${text} Check ${inputs.length === 1 ? "this input" : "these inputs"}: ${inputs.join(", ")}.`;
}

/** The fixed person-facing sentence for each capability refusal Morrow raises. */
export function capabilityProblemText(code: string): string {
  switch (code) {
    case "capability_not_found":
      return "Morrow has no capability with that name. Search the catalog for the tool to use.";
    case "capability_unavailable":
      return "This capability exists but is not available in this Morrow profile.";
    case "capability_mode_mismatch":
      return "Use morrow_capability_read for a read-only capability and morrow_capability_change for a change.";
    case "capability_input_invalid":
      return "Morrow rejected this request because its input is invalid.";
    default:
      return "Morrow could not invoke the selected capability.";
  }
}

/**
 * Morrow's own name for a request the source refused before sending. It is one
 * of Morrow's tokens, never provider output, so it is kept with the operation
 * and told to the person who has to correct the request.
 */
function sourceRefusalOf(result: unknown): string | undefined {
  const structured = isJsonObject(result) && isJsonObject(result.structuredContent) ? result.structuredContent : undefined;
  // The source answers with its own result, and a public answer carries that
  // same result under `data`. The reason the source named sits in one of those
  // two places, and reading only the outer one loses it: a change refused before
  // it was sent then reports that nothing was sent and never says why.
  const held = isJsonObject(structured?.data) ? structured.data : undefined;
  for (const carrier of [structured, held]) {
    const problem = isJsonObject(carrier?.problem) ? carrier.problem : undefined;
    for (const candidate of [carrier?.sourceRefusal, problem?.refusal, carrier?.sourceCode, problem?.code, carrier?.code]) {
      if (typeof candidate === "string" && /^[a-z][a-z0-9_]{0,99}$/u.test(candidate)) return candidate;
    }
  }
  return undefined;
}

/**
 * What the provider answered, as Morrow's own closed code. A change Canvas
 * rejected and one Canvas refused are different things to a person, and the
 * status is the only part of that answer Morrow keeps.
 */
function providerStatusCode(result: unknown): string | undefined {
  const structured = isJsonObject(result) && isJsonObject(result.structuredContent) ? result.structuredContent : undefined;
  const failure = isJsonObject(structured?.providerFailure) ? structured.providerFailure : undefined;
  const status = failure?.status ?? (isJsonObject(structured?.data) ? (structured.data as JsonObject).status : undefined);
  return Number.isInteger(status) && Number(status) >= 100 && Number(status) <= 599 ? `provider_status_${status}` : undefined;
}

export function isPrivateSourceTool(tool: Pick<CatalogTool, "upstreamName">): boolean {
  return PRIVATE_SOURCE_TOOL_NAMES.has(tool.upstreamName);
}

const PRIVATE_EGRESS_FIELD_KEYS = new Set(["privateattachment", "bytesbase64"]);
const MAX_INVENTORY_EGRESS_CONTEXTS = 4;
const MAX_BROWSER_BINDING_EGRESS_CONTEXTS = 4;
const CANVAS_COURSE_PUBLIC_FIELDS = new Set([
  "access_restricted_by_date",
  "account_id",
  "apply_assignment_group_weights",
  "banner_image",
  "blueprint",
  "concluded",
  "course_code",
  "course_color",
  "course_format",
  "created_at",
  "default_view",
  "end_at",
  "enrollment_term_id",
  "friendly_name",
  "grade_passback_setting",
  "grading_standard_id",
  "hide_final_grades",
  "homeroom_course",
  "id",
  "image_download_url",
  "integration_id",
  "is_public",
  "is_public_to_auth_users",
  "license",
  "lti_context_id",
  "name",
  "needs_grading_count",
  "overridden_course_visibility",
  "permissions",
  "post_manually",
  "public_description",
  "public_syllabus",
  "public_syllabus_to_auth",
  "restrict_enrollments_to_course_dates",
  "root_account_id",
  "sections",
  "sis_course_id",
  "sis_import_id",
  "start_at",
  "storage_quota_mb",
  "storage_quota_used_mb",
  "syllabus_body",
  "template",
  "term",
  "time_zone",
  "total_students",
  "uuid",
  "workflow_state",
]);

const CANVAS_PAGE_HTML_READS = new Set([
  "canvas_show_page_courses",
  "canvas_show_front_page_courses",
  "canvas_show_revision_courses_latest",
  "canvas_show_revision_courses_revision_id",
]);

function sanitizeCanvasPageHtml(value: string): string {
  return sanitizeCourseHtml(value);
}

function scrubProjectedText(value: unknown): unknown {
  if (typeof value === "string") return scrubSensitiveCourseText(value);
  if (Array.isArray(value)) return value.map((entry) => scrubProjectedText(entry));
  if (!isJsonObject(value)) return value;
  const output: JsonObject = {};
  for (const [key, child] of Object.entries(value)) output[key] = scrubProjectedText(child) as JsonObject[string];
  return output;
}

/** A participation payload that names people is not returned unless the caller asked for them. */
function withoutUnrequestedParticipantIds(value: JsonObject): JsonObject {
  if (!Array.isArray(value.participants)) return value;
  if (!value.participants.some((entry) => isJsonObject(entry) && typeof entry.user_id === "string")) return value;
  return { ...value, includes_participants: false, participants: [] };
}

function projectCanvasCourseValue(key: string, value: unknown): unknown {
  if ((key === "syllabus_body" || key === "public_description") && typeof value === "string") return sanitizeCourseHtml(value);
  if (typeof value === "string") return textHasCredentialQuery(value) ? undefined : value;
  if (Array.isArray(value)) return value.map((entry) => projectCanvasCourseValue(key, entry)).filter((entry) => entry !== undefined);
  if (!isJsonObject(value)) return value;
  const output: JsonObject = {};
  for (const [childKey, child] of Object.entries(value)) {
    const projected = projectCanvasCourseValue(childKey, child);
    if (projected !== undefined) output[childKey] = projected as JsonObject[string];
  }
  return output;
}
const MCP_RUNTIME_HEALTH_SCHEMA = "morrow.mcp-runtime.health.v1";
const MCP_RUNTIME_MANIFEST_SCHEMA = "morrow.mcp-runtime-manifest.v2";
const MCP_RUNTIME_PACKAGE_NAME = "@morrow-lms/gateway";
const SHA256 = /^[0-9a-f]{64}$/;
const VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function normalizeMcpRuntimeHealth(value: unknown): McpRuntimeHealth | undefined {
  if (!isJsonObject(value)
    || Object.keys(value).length !== 3
    || value.schema !== MCP_RUNTIME_HEALTH_SCHEMA
    || typeof value.packageVersion !== "string" || !VERSION.test(value.packageVersion)
    || typeof value.manifestSha256 !== "string" || !SHA256.test(value.manifestSha256)) return undefined;
  return {
    schema: MCP_RUNTIME_HEALTH_SCHEMA,
    packageVersion: value.packageVersion,
    manifestSha256: value.manifestSha256,
  };
}

const MCP_RUNTIME_ERROR_SCHEMA = "morrow.mcp-runtime.error.v1";

/**
 * A packaged payload whose sealed MCP runtime manifest is present but unusable. Unlike a source
 * checkout, which has no manifest and claims no identity, this is a corrupt install that must
 * say so in gateway health instead of silently looking like a checkout.
 */
export interface McpRuntimeManifestError {
  readonly schema: typeof MCP_RUNTIME_ERROR_SCHEMA;
  readonly code: "mcp_runtime_manifest_invalid";
}

export function normalizeMcpRuntimeManifestError(value: unknown): McpRuntimeManifestError | undefined {
  if (!isJsonObject(value)
    || Object.keys(value).length !== 2
    || value.schema !== MCP_RUNTIME_ERROR_SCHEMA
    || value.code !== "mcp_runtime_manifest_invalid") return undefined;
  return { schema: MCP_RUNTIME_ERROR_SCHEMA, code: "mcp_runtime_manifest_invalid" };
}

function mcpRuntimeManifestPath(entrypointDirectory: string): string {
  return resolve(entrypointDirectory, "../../../mcp-runtime-manifest.json");
}

function readMcpRuntimeManifest(entrypointDirectory: string): {
  readonly health?: McpRuntimeHealth;
  readonly error?: McpRuntimeManifestError;
} {
  const path = mcpRuntimeManifestPath(entrypointDirectory);
  if (!existsSync(path)) return {};
  let bytes: Buffer;
  let manifest: unknown;
  try {
    bytes = readExactTrustFile(path, {
      label: "MCP runtime manifest",
      maxBytes: MAX_MCP_RUNTIME_MANIFEST_BYTES,
    });
    manifest = JSON.parse(decodeExactUtf8(bytes, "MCP runtime manifest"));
  } catch {
    return { error: { schema: MCP_RUNTIME_ERROR_SCHEMA, code: "mcp_runtime_manifest_invalid" } };
  }
  if (!isJsonObject(manifest) || manifest.schema !== MCP_RUNTIME_MANIFEST_SCHEMA) {
    return { error: { schema: MCP_RUNTIME_ERROR_SCHEMA, code: "mcp_runtime_manifest_invalid" } };
  }
  const packaged = manifest.package;
  if (!isJsonObject(packaged) || packaged.name !== MCP_RUNTIME_PACKAGE_NAME) {
    return { error: { schema: MCP_RUNTIME_ERROR_SCHEMA, code: "mcp_runtime_manifest_invalid" } };
  }
  const health = normalizeMcpRuntimeHealth({
    schema: MCP_RUNTIME_HEALTH_SCHEMA,
    packageVersion: packaged.version,
    manifestSha256: createHash("sha256").update(bytes).digest("hex"),
  });
  if (!health) return { error: { schema: MCP_RUNTIME_ERROR_SCHEMA, code: "mcp_runtime_manifest_invalid" } };
  return { health };
}

/**
 * Reads the sealed MCP runtime manifest of the payload this process is running
 * from. A packaged install keeps it at `app/mcp-runtime-manifest.json`, three
 * directories above `app/packages/mcp-server/dist`, and the digest reported
 * here is computed from that file's own bytes. The caller supplies nothing, so
 * the value in gateway health states which payload actually started rather
 * than repeating what the parent process asked for. A source checkout has no
 * such manifest and reports no MCP runtime identity.
 */
export function mcpRuntimeHealthFromPayload(
  entrypointDirectory: string = dirname(fileURLToPath(import.meta.url)),
): McpRuntimeHealth | undefined {
  return readMcpRuntimeManifest(entrypointDirectory).health;
}

/**
 * The manifest read the gateway itself uses at startup. A corrupt manifest is logged loudly and
 * reported as an error for gateway health, so a damaged install never looks like a dev checkout.
 */
export function mcpRuntimeHealthOrErrorFromPayload(
  entrypointDirectory: string = dirname(fileURLToPath(import.meta.url)),
): { readonly health?: McpRuntimeHealth; readonly error?: McpRuntimeManifestError } {
  const result = readMcpRuntimeManifest(entrypointDirectory);
  if (result.error) {
    console.error(
      `MCP runtime manifest at ${mcpRuntimeManifestPath(entrypointDirectory)} is present but invalid; `
      + "the installed payload is corrupt. Gateway health reports mcp_runtime_manifest_invalid.",
    );
  }
  return result;
}

async function mapBounded<T, R>(
  values: readonly T[],
  concurrency: number,
  mapper: (value: T) => Promise<R>,
): Promise<R[]> {
  const output = new Array<R>(values.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(Math.max(1, concurrency), values.length) },
    async () => {
      for (;;) {
        const index = next;
        next += 1;
        if (index >= values.length) return;
        output[index] = await mapper(values[index]!);
      }
    },
  );
  await Promise.all(workers);
  return output;
}

export interface CatalogSearchInput {
  readonly query?: string;
  readonly source?: string;
  readonly offset?: number;
  readonly limit?: number;
}

export interface CatalogSearchTool {
  readonly publicName: string;
  readonly upstreamId: string;
  readonly upstreamName: string;
  readonly title?: string;
  readonly description?: string;
  readonly descriptionSha256?: string;
  readonly inputSchemaSha256: string;
  readonly outputSchemaSha256?: string;
  readonly annotations?: ToolAnnotations;
}

export interface CatalogSearchResult {
  readonly schema: "morrow.catalog.search.v1";
  readonly catalogDigest: string;
  readonly totalMatches: number;
  readonly offset: number;
  readonly returned: number;
  readonly nextOffset: number | null;
  readonly tools: readonly CatalogSearchTool[];
  readonly collisionCount: number;
  readonly collisions: CatalogSnapshot["collisions"];
  readonly excludedCount: number;
}

export interface RecentOperationsInput {
  readonly source?: string;
  readonly tool?: string;
  readonly state?: GatewayOperationState;
  readonly limit?: number;
}

export interface BrowserEditAccessSelectionInput {
  readonly sourceBindingId: string;
  readonly enabledCategories?: readonly string[];
}

export interface BrowserEditAccessSelection {
  readonly sourceBindingId: string;
  readonly provider: "canvas" | "moodle";
  readonly courseId: string;
  readonly courseName: string;
  readonly site: string;
  readonly principalFingerprint: string;
  readonly sessionGeneration: number;
  readonly catalogDigest: string;
  readonly expectedPolicyRevision: number;
  readonly enabledCategories: readonly BrowserEditAccessCategory[];
  /**
   * The end time of the course's current grant, when it is one saved while Edit was timed. The
   * reviewed kinds join that grant and end with it.
   */
  readonly grantEndsAt?: number;
}

export interface BrowserEditAccessCategory {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly destructive: boolean;
  readonly unchecked: boolean;
  readonly area?: BridgeEditOption["area"];
  readonly kind?: BridgeEditOption["kind"];
  readonly reach?: BridgeEditOption["reach"];
  readonly learnerVisible?: boolean;
  readonly routine?: boolean;
  readonly rememberable?: boolean;
  /** The Bridge grants no field of this action on its own, so Edit on it changes nothing. */
  readonly requiresFieldSelection?: true;
}

export interface BrowserEditAccessPrepared {
  readonly mode: "edit" | "plan";
  readonly selections: readonly BrowserEditAccessSelection[];
}

export interface BrowserEditAccessResult {
  readonly mode: "edit" | "plan";
  readonly command: JsonObject | null;
  readonly bindings: readonly JsonObject[];
  readonly outcome: "received" | "unknown" | "not_sent";
}

const BROWSER_EDIT_ACCESS_AREAS = new Set<string>(["pages", "assignments", "quizzes", "discussions", "files", "calendar", "people", "accessibility", "beyond_course", "other"]);
const BROWSER_EDIT_ACCESS_KINDS = new Set<string>(["edit", "publish", "remove"]);
const BROWSER_EDIT_ACCESS_REACH = new Set<string>(["course", "beyond"]);

export interface RememberOfferResult {
  readonly categoryId: string;
  readonly label: string;
  /** The course already holds an Edit grant saved with an end time; the bundle ends with it. */
  readonly joinsTimedGrant?: true;
}

export interface RememberableEditCategory {
  readonly id: string;
  readonly provider: "canvas" | "moodle";
  readonly rules: readonly BridgeEditPermissionRule[];
}

/**
 * WI-4.3: `rememberOffer` has to know which exact operation each "do not ask again" bundle
 * covers, but a category's rules never cross the Bridge wire: `BridgeEditOption` (what
 * `browserEditOptions` reads back for a connection) carries no `rules` field, and
 * `connector/extension/src/edit-policy.js`'s own wire parser refuses any option field it does not
 * name. So this mirrors, by hand, the `rules` of every `rememberable: true` entry in
 * `CURATED_CATEGORY_SPECS` there (a generated, non-curated option is never rememberable, so no
 * other entry needs a place here). `test/remember-kind.test.ts` reads that live export and checks
 * this table against it, the same hand-sync discipline WI-4.1 used for the five Edit durations
 * (`edit-policy.js:15`). A category id, its `rememberable` flag, its `learnerVisible` flag and its
 * `reach` are still read live from the connection's own options in `rememberOffer`, never from
 * here: this table exists only for the rule shape the wire cannot carry.
 */
export const REMEMBERABLE_EDIT_CATEGORIES: readonly RememberableEditCategory[] = [
  {
    id: "dates",
    provider: "moodle",
    rules: [
      { operationKey: "moodle.form.course.modedit.assign.write.v1", toolName: "moodle_update_assignment", allowedChangedFields: ["due_date"] },
      { operationKey: "moodle.form.course.modedit.quiz.write.v1", toolName: "moodle_update_quiz", allowedChangedFields: ["close_at", "open_at"] },
    ],
  },
  {
    id: "content",
    provider: "moodle",
    rules: [
      { operationKey: "moodle.form.course.modedit.page.write.v1", toolName: "moodle_update_page", allowedChangedFields: ["content", "name"] },
      { operationKey: "moodle.form.course.modedit.label.write.v1", toolName: "moodle_update_label", allowedChangedFields: ["content"] },
      { operationKey: "moodle.form.course.modedit.assign.write.v1", toolName: "moodle_update_assignment", allowedChangedFields: ["instructions", "name"] },
      { operationKey: "moodle.form.course.modedit.quiz.write.v1", toolName: "moodle_update_quiz", allowedChangedFields: ["instructions", "name"] },
    ],
  },
  {
    id: "canvas_pages_text",
    provider: "canvas",
    rules: [
      { operationKey: "PUT /v1/courses/{course_id}/pages/{url_or_id}#update_create_page_courses", toolName: "canvas_update_create_page_courses", allowedChangedFields: [], requiresCanvasContentGuard: true, canvasContentGuardKind: "page_text" },
      { operationKey: "PUT /v1/courses/{course_id}/pages/{url_or_id}#update_create_page_courses", toolName: "canvas_update_create_page_courses", allowedChangedFields: ["wiki_page_title"] },
      { operationKey: "PUT /v1/courses/{course_id}/front_page#update_create_front_page_courses", toolName: "canvas_update_create_front_page_courses", allowedChangedFields: ["wiki_page_title"] },
    ],
  },
  {
    id: "canvas_modules_structure",
    provider: "canvas",
    rules: [
      { operationKey: "PUT /v1/courses/{course_id}/modules/{id}#update_module", toolName: "canvas_update_module", allowedChangedFields: ["module_name"] },
      { operationKey: "PUT /v1/courses/{course_id}/modules/{module_id}/items/{id}#update_module_item", toolName: "canvas_update_module_item", allowedChangedFields: ["module_item_external_url", "module_item_indent", "module_item_module_id", "module_item_new_tab", "module_item_title"] },
    ],
  },
  {
    id: "canvas_assignment_text",
    provider: "canvas",
    rules: [
      { operationKey: "PUT /v1/courses/{course_id}/assignments/{id}#edit_assignment", toolName: "canvas_edit_assignment", allowedChangedFields: [], requiresCanvasContentGuard: true, canvasContentGuardKind: "assignment_text" },
      { operationKey: "PUT /v1/courses/{course_id}/assignments/{id}#edit_assignment", toolName: "canvas_edit_assignment", allowedChangedFields: ["assignment_name"] },
    ],
  },
  {
    id: "canvas_discussion_text",
    provider: "canvas",
    rules: [
      { operationKey: "PUT /v1/courses/{course_id}/discussion_topics/{topic_id}#update_topic_courses", toolName: "canvas_update_topic_courses", allowedChangedFields: [], requiresCanvasContentGuard: true, canvasContentGuardKind: "discussion_text" },
      { operationKey: "PUT /v1/courses/{course_id}/discussion_topics/{topic_id}#update_topic_courses", toolName: "canvas_update_topic_courses", allowedChangedFields: ["title"] },
    ],
  },
  {
    id: "canvas_classic_quiz_text",
    provider: "canvas",
    rules: [
      { operationKey: "PUT /v1/courses/{course_id}/quizzes/{id}#edit_quiz", toolName: "canvas_edit_quiz", allowedChangedFields: [], requiresCanvasContentGuard: true, canvasContentGuardKind: "classic_quiz_description_text" },
      { operationKey: "PUT /v1/courses/{course_id}/quizzes/{id}#edit_quiz", toolName: "canvas_edit_quiz", allowedChangedFields: ["quiz_title"] },
    ],
  },
  {
    id: "canvas_files_organize",
    provider: "canvas",
    rules: [
      { operationKey: "PUT /v1/files/{id}#update_file", toolName: "canvas_update_file", allowedChangedFields: ["name", "parent_folder_id"] },
      { operationKey: "POST /v1/courses/{course_id}/folders#create_folder_courses", toolName: "canvas_create_folder_courses", allowedChangedFields: ["name", "parent_folder_id", "parent_folder_path"] },
    ],
  },
  {
    id: "canvas_alt_text",
    provider: "canvas",
    rules: [
      { operationKey: "PUT /v1/courses/{course_id}/pages/{url_or_id}#update_create_page_courses", toolName: "canvas_update_create_page_courses", allowedChangedFields: [], requiresCanvasContentGuard: true, canvasContentGuardKind: "page_image_alt" },
      { operationKey: "PUT /v1/courses/{course_id}/assignments/{id}#edit_assignment", toolName: "canvas_edit_assignment", allowedChangedFields: [], requiresCanvasContentGuard: true, canvasContentGuardKind: "assignment_image_alt" },
      { operationKey: "PUT /v1/courses/{course_id}/discussion_topics/{topic_id}#update_topic_courses", toolName: "canvas_update_topic_courses", allowedChangedFields: [], requiresCanvasContentGuard: true, canvasContentGuardKind: "discussion_image_alt" },
      { operationKey: "PUT /v1/courses/{course_id}/quizzes/{id}#edit_quiz", toolName: "canvas_edit_quiz", allowedChangedFields: [], requiresCanvasContentGuard: true, canvasContentGuardKind: "classic_quiz_description_image_alt" },
      { operationKey: "PUT /v1/courses/{course_id}/quizzes/{quiz_id}/questions/{id}#update_existing_quiz_question", toolName: "canvas_update_existing_quiz_question", allowedChangedFields: [], requiresCanvasContentGuard: true, canvasContentGuardKind: "classic_quiz_question_image_alt" },
      { operationKey: "PATCH /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items/{item_id}#update_quiz_item", toolName: "canvas_update_quiz_item", allowedChangedFields: [], requiresCanvasContentGuard: true, canvasContentGuardKind: "new_quiz_item_image_alt" },
      { operationKey: "PATCH /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items/{item_id}#update_quiz_item", toolName: "canvas_update_quiz_item", allowedChangedFields: [], requiresCanvasContentGuard: true, canvasContentGuardKind: "new_quiz_choice_image_alt" },
      { operationKey: "PATCH /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items/{item_id}#update_quiz_item", toolName: "canvas_update_quiz_item", allowedChangedFields: [], requiresCanvasContentGuard: true, canvasContentGuardKind: "new_quiz_answer_feedback_image_alt" },
      { operationKey: "PATCH /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items/{item_id}#update_quiz_item", toolName: "canvas_update_quiz_item", allowedChangedFields: [], requiresCanvasContentGuard: true, canvasContentGuardKind: "new_quiz_feedback_image_alt" },
    ],
  },
  {
    id: "canvas_dates",
    provider: "canvas",
    rules: [
      { operationKey: "PUT /v1/courses/{course_id}/assignments/{id}#edit_assignment", toolName: "canvas_edit_assignment", allowedChangedFields: ["assignment_due_at", "assignment_lock_at", "assignment_unlock_at"] },
      { operationKey: "PUT /v1/courses/{course_id}/assignments/bulk_update#bulk_update_assignment_dates", toolName: "canvas_bulk_update_assignment_dates", allowedChangedFields: ["assignment_dates"] },
      { operationKey: "PUT /v1/courses/{course_id}/assignments/{assignment_id}/date_details#update_learning_object_s_date_information_assignments", toolName: "canvas_update_learning_object_s_date_information_assignments", allowedChangedFields: ["due_at", "lock_at", "unlock_at"] },
      { operationKey: "PUT /v1/courses/{course_id}/discussion_topics/{discussion_topic_id}/date_details#update_learning_object_s_date_information_discussion_topics", toolName: "canvas_update_learning_object_s_date_information_discussion_topics", allowedChangedFields: ["due_at", "lock_at", "unlock_at"] },
      { operationKey: "PUT /v1/courses/{course_id}/files/{attachment_id}/date_details#update_learning_object_s_date_information_files", toolName: "canvas_update_learning_object_s_date_information_files", allowedChangedFields: ["due_at", "lock_at", "unlock_at"] },
      { operationKey: "PUT /v1/courses/{course_id}/pages/{url_or_id}/date_details#update_learning_object_s_date_information_pages", toolName: "canvas_update_learning_object_s_date_information_pages", allowedChangedFields: ["due_at", "lock_at", "unlock_at"] },
      { operationKey: "PUT /v1/courses/{course_id}/quizzes/{quiz_id}/date_details#update_learning_object_s_date_information_quizzes", toolName: "canvas_update_learning_object_s_date_information_quizzes", allowedChangedFields: ["due_at", "lock_at", "unlock_at"] },
      { operationKey: "PUT /v1/courses/{course_id}/quizzes/{id}#edit_quiz", toolName: "canvas_edit_quiz", allowedChangedFields: ["quiz_due_at", "quiz_lock_at", "quiz_unlock_at"] },
      { operationKey: "PUT /v1/courses/{course_id}/assignments/{assignment_id}/overrides/{id}#update_assignment_override", toolName: "canvas_update_assignment_override", allowedChangedFields: ["assignment_override_due_at", "assignment_override_lock_at", "assignment_override_unlock_at"] },
    ],
  },
];

function compareAscii(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function truncateText(value: string | undefined, maximum: number): string | undefined {
  if (!value) return undefined;
  return value.length <= maximum ? value : `${value.slice(0, maximum - 1)}…`;
}

function projectCatalogTool(tool: CatalogTool): CatalogSearchTool {
  const description = truncateText(tool.description, 800);
  const title = truncateText(tool.title, 200);
  return {
    publicName: tool.publicName,
    upstreamId: tool.upstreamId,
    upstreamName: tool.upstreamName,
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(tool.description ? { descriptionSha256: sha256Text(tool.description) } : {}),
    inputSchemaSha256: sha256Json(tool.inputSchema),
    ...(tool.outputSchema ? { outputSchemaSha256: sha256Json(tool.outputSchema) } : {}),
    ...(tool.annotations ? { annotations: tool.annotations } : {}),
  };
}

function legacyRouting(args: Readonly<Record<string, unknown>>): {
  readonly suppliedOperationId?: string;
  readonly sourceBindingId?: string;
} {
  if (!isJsonObject(args._morrow)) return {};
  const suppliedOperationId = typeof args._morrow.operation_id === "string"
    ? args._morrow.operation_id.trim()
    : "";
  const sourceBindingId = typeof args._morrow.source_binding_id === "string"
    ? args._morrow.source_binding_id.trim()
    : "";
  return {
    ...(suppliedOperationId ? { suppliedOperationId } : {}),
    ...(sourceBindingId ? { sourceBindingId } : {}),
  };
}

function withSourceOperationId(
  mapping: CatalogTool,
  args: Readonly<Record<string, unknown>>,
): {
  readonly forwarded: Readonly<Record<string, unknown>>;
  readonly sourceOperationId?: string;
  readonly idempotencyKey?: string;
} {
  const forwarded = structuredClone(args) as Record<string, unknown>;
  const bridgeControlled = mapping.upstreamId === "morrow-legacy"
    || usesEmbeddedReadback(mapping);
  if (!bridgeControlled) {
    // Blackboard is the only REST source that accepts a Gateway-private
    // dispatch envelope. It still cannot be called without an outer effect
    // reservation, and the child verifies this exact signed envelope.
    if (isBlackboardApply(mapping)
      && isJsonObject(forwarded._morrow)
      && isJsonObject(forwarded._morrow.outer_grant)) {
      forwarded._morrow = { outer_grant: forwarded._morrow.outer_grant };
      return { forwarded };
    }
    delete forwarded._morrow;
    return { forwarded };
  }

  if (mapping.annotations?.readOnlyHint === true) {
    if (isJsonObject(forwarded._morrow)) {
      const routing = { ...forwarded._morrow };
      delete routing.operation_id;
      delete routing.readback;
      delete routing.approval_ttl_ms;
      delete routing.outer_grant;
      if (Object.keys(routing).length > 0) forwarded._morrow = routing;
      else delete forwarded._morrow;
    }
    return { forwarded };
  }

  const routing = legacyRouting(args);
  const sourceOperationId = routing.suppliedOperationId || `operation:${randomUUID()}`;
  forwarded._morrow = {
    ...(isJsonObject(forwarded._morrow) ? forwarded._morrow : {}),
    operation_id: sourceOperationId,
  };
  return {
    forwarded,
    sourceOperationId,
    ...(routing.suppliedOperationId ? { idempotencyKey: routing.suppliedOperationId } : {}),
  };
}

interface OuterOperationControls {
  readonly request: JsonObject;
  readonly readback?: FrozenReadbackPlan;
  readonly approvalTtlMs?: number;
}

/** The caller named a readback comparator. Morrow never accepts one: every readback is derived from the route. */
export class CallerReadbackRefusedError extends TypeError {
  override readonly name = "CallerReadbackRefusedError";
  constructor() {
    super("_morrow.readback is not accepted: Morrow derives every readback from the write's own route.");
  }
}

function outerOperationControls(args: Readonly<Record<string, unknown>>): OuterOperationControls {
  assertNoPrivateAttachmentInput(args);
  const request = structuredClone(args) as JsonObject;
  if (!isJsonObject(request._morrow)) return { request };
  const routing = { ...request._morrow };
  if (routing.readback !== undefined) throw new CallerReadbackRefusedError();
  const rawTtl = routing.approval_ttl_ms;
  delete routing.approval_ttl_ms;
  delete routing.outer_grant;
  // Only Morrow's own plan-time read sets the whole-body digest. A caller's value is dropped, so a
  // plan whose read failed cannot carry a digest nobody checked against the live body.
  delete routing.expected_body_sha256;
  // The live accessibility check and the test student read belong to Morrow's own audit and
  // student view modules. A caller's value is dropped here and refused on the public read path.
  delete routing.live_axe;
  delete routing.as_user_id;
  if (Object.keys(routing).length > 0) request._morrow = routing;
  else delete request._morrow;

  const approvalTtlMs = rawTtl === undefined
    ? undefined
    : typeof rawTtl === "number" && Number.isInteger(rawTtl) && rawTtl >= 60_000 && rawTtl <= 24 * 60 * 60_000
      ? rawTtl
      : (() => { throw new TypeError("_morrow.approval_ttl_ms must be 60000 through 86400000"); })();
  return { request, ...(approvalTtlMs ? { approvalTtlMs } : {}) };
}

function resultComparable(value: JsonObject): JsonObject {
  if (isJsonObject(value.structuredContent)) return structuredClone(value.structuredContent);
  return {
    content: Array.isArray(value.content) ? structuredClone(value.content) : [],
    isError: value.isError === true,
  };
}

function isCanvasConnector(mapping: CatalogTool): boolean {
  return mapping.capability?.route?.backend === "canvas-connector";
}

/**
 * A Canvas request that names no course of its own. A site request acts on the connected Canvas site
 * as the signed-in person, and a course object names an object whose course the Bridge proves before
 * the change is sent. Neither carries a course to compare with the selected connection here.
 */
/**
 * Canvas accepted a change whose saved result it offers no read for. Morrow says so instead of
 * implying it checked anything, and names the one next step.
 */
const CANVAS_UNCHECKABLE_CHANGE_LIMITATION = "Canvas has no read that shows the saved result of this change, so Morrow did not check it. Open it in Canvas to confirm the change, then close this request on its review page. Do not send the change again.";

function canvasCourseFreeScope(mapping: CatalogTool): boolean {
  const scopeClass = mapping.capability?.authority?.scopeClass;
  return isCanvasConnector(mapping) && (scopeClass === "site" || scopeClass === "course-object");
}

function isLmsApiRoute(mapping: CatalogTool): boolean {
  return mapping.capability?.route?.backend === "lms-api";
}

function isBlackboardContentPatchApply(mapping: CatalogTool): boolean {
  return mapping.upstreamId === "blackboard-rest"
    && mapping.upstreamName === BLACKBOARD_CONTENT_PATCH_APPLY_TOOL
    && mapping.annotations?.readOnlyHint === false
    && mapping.capability?.provider === "blackboard"
    && mapping.capability.route.backend === "lms-api";
}

function isBlackboardApply(mapping: CatalogTool): boolean {
  return isBlackboardContentPatchApply(mapping) || (mapping.upstreamId === "blackboard-rest"
    && mapping.annotations?.readOnlyHint === false
    && mapping.capability?.provider === "blackboard"
    && mapping.capability.route.backend === "lms-api"
    && BLACKBOARD_ACTIONS.some((action) => action.apply.name === mapping.upstreamName));
}

/** Whether a saved readback names the exact verify tool Morrow pairs with this Blackboard apply tool. */
function isBlackboardDerivedReadback(effectMapping: CatalogTool, readbackMapping: CatalogTool): boolean {
  if (!isBlackboardApply(effectMapping) || readbackMapping.upstreamId !== effectMapping.upstreamId) return false;
  if (isBlackboardContentPatchApply(effectMapping)) return readbackMapping.upstreamName === BLACKBOARD_CONTENT_PATCH_VERIFY_TOOL;
  return BLACKBOARD_ACTIONS.some((action) => action.apply.name === effectMapping.upstreamName
    && action.verify.name === readbackMapping.upstreamName);
}

function isBlackboardAttachment(mapping: CatalogTool): boolean {
  return isBlackboardApply(mapping) && mapping.upstreamName === BLACKBOARD_ATTACHMENT_APPLY_TOOL;
}

function isBlackboardCourseCopyVerify(mapping: CatalogTool): boolean {
  return mapping.upstreamId === "blackboard-rest"
    && mapping.upstreamName === "blackboard_verify_course_copy"
    && mapping.annotations?.readOnlyHint === true
    && mapping.capability?.provider === "blackboard"
    && mapping.capability.route.backend === "lms-api";
}

function isBlackboardContentPatchPlan(mapping: CatalogTool): boolean {
  return mapping.upstreamId === "blackboard-rest"
    && mapping.upstreamName === BLACKBOARD_CONTENT_PATCH_PLAN_TOOL
    && mapping.annotations?.readOnlyHint === true
    && mapping.capability?.provider === "blackboard"
    && mapping.capability.route.backend === "lms-api";
}

function isBlackboardContentPatchVerify(mapping: CatalogTool): boolean {
  return mapping.upstreamId === "blackboard-rest"
    && mapping.upstreamName === BLACKBOARD_CONTENT_PATCH_VERIFY_TOOL
    && mapping.annotations?.readOnlyHint === true
    && mapping.capability?.provider === "blackboard"
    && mapping.capability.route.backend === "lms-api";
}

const REVIEW_AUTHORIZATION: EffectAuthorization = { kind: "review" };

/**
 * The only Canvas creates this release can restore. Each names the delete route that removes the
 * exact object Morrow created. Any other create writes no restore point and gets no Restore action.
 */
const CANVAS_CREATE_DELETE_ROUTES: ReadonlyMap<string, string> = new Map([
  ["canvas_create_page_courses", "canvas_delete_page_courses"],
  ["canvas_create_assignment", "canvas_delete_assignment"],
  ["canvas_create_quiz", "canvas_delete_quiz"],
  ["canvas_create_module", "canvas_delete_module"],
  ["canvas_create_module_item", "canvas_delete_module_item"],
  ["canvas_create_new_discussion_topic_courses", "canvas_delete_topic_courses"],
]);

/** The strategies whose verification object names the prior and created page revisions. */
const PAGE_REVISION_STRATEGIES = new Set(["lossless-page-revision", "lossless-canvas-content"]);

// Canvas's two "Update/create page" routes create the page when it does not exist: a page route
// whose url_or_id names no page creates that page, and the front page route creates a published
// page and sets it as the front page when the course has none. Edit access changes only what
// exists, so an Edit change on either route is sent with no review only after a fresh read of its
// page finds it. A guarded content repair reads its page in Canvas before it sends anything.
const CANVAS_PAGE_UPSERT_READS: ReadonlyMap<string, { readonly read: string; readonly target: readonly string[] }> = new Map([
  ["canvas_update_create_page_courses", { read: "canvas_show_page_courses", target: ["course_id", "url_or_id"] }],
  ["canvas_update_create_front_page_courses", { read: "canvas_show_front_page_courses", target: ["course_id"] }],
]);

/** A write that sets a module published, which needs its prerequisites checked first. */
function modulePublishRequested(upstreamName: string, request: JsonObject): boolean {
  if (upstreamName !== "canvas_create_module" && upstreamName !== "canvas_update_module") return false;
  if (upstreamName === "canvas_update_module") {
    return request.module_published === true || request.published === true;
  }
  return request.module_published === true;
}

/** A caption that would repeat or reveal a learner label is skipped. */
function captionMatchesLearnerLabel(text: string): boolean {
  return /\bStudent A[1-9][0-9]*\b/u.test(text)
    || /\blearner_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/u.test(text);
}

/** The edited item a course copy scan must not list back to the person who fixed it. */
function courseCopyExcludeForGuard(
  guard: Readonly<Record<string, unknown>>,
  request: JsonObject,
): { readonly kind: string; readonly id: string } | undefined {
  const kind = typeof guard.kind === "string" ? guard.kind : "";
  const pick = (value: unknown): string | undefined => {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
    return undefined;
  };
  if (kind === "page_text") {
    const id = pick(request.url_or_id) ?? pick(guard.page_id);
    return id ? { kind: "page", id } : undefined;
  }
  if (kind === "assignment_text") {
    const id = pick(guard.assignment_id) ?? pick(request.id) ?? pick(request.assignment_id);
    return id ? { kind: "assignment", id } : undefined;
  }
  if (kind === "discussion_text") {
    const id = pick(guard.topic_id) ?? pick(request.topic_id);
    return id ? { kind: "discussion", id } : undefined;
  }
  if (kind === "classic_quiz_description_text") {
    const id = pick(guard.quiz_id) ?? pick(request.id) ?? pick(request.quiz_id);
    return id ? { kind: "quiz", id } : undefined;
  }
  if (kind === "syllabus_text") {
    const id = pick(guard.course_id) ?? pick(request.course_id);
    return id ? { kind: "syllabus", id } : undefined;
  }
  return undefined;
}

// The rich body a whole-body update replaces, read once at plan time to freeze its stable digest.
// Creates are absent: there is no pre-image, and no stale check applies.
const CANVAS_WHOLE_BODY_READS: ReadonlyMap<string, {
  readonly readTool: string;
  readonly requestField: string;
  readonly bodyField: string;
  readonly arguments: (request: JsonObject) => JsonObject | null;
}> = new Map([
  ["canvas_edit_assignment", {
    readTool: "canvas_get_single_assignment",
    requestField: "assignment_description",
    bodyField: "description",
    arguments: (request) => {
      const courseId = exactDecimalId(request.course_id);
      const id = exactDecimalId(request.id ?? request.assignment_id);
      return courseId && id ? { course_id: courseId, id } : null;
    },
  }],
  ["canvas_update_topic_courses", {
    readTool: "canvas_get_single_topic_courses",
    requestField: "message",
    bodyField: "message",
    arguments: (request) => {
      const courseId = exactDecimalId(request.course_id);
      const topicId = exactDecimalId(request.topic_id);
      return courseId && topicId ? { course_id: courseId, topic_id: topicId } : null;
    },
  }],
  ["canvas_edit_quiz", {
    readTool: "canvas_get_single_quiz",
    requestField: "quiz_description",
    bodyField: "description",
    arguments: (request) => {
      const courseId = exactDecimalId(request.course_id);
      const id = exactDecimalId(request.id ?? request.quiz_id);
      return courseId && id ? { course_id: courseId, id } : null;
    },
  }],
  ["canvas_update_calendar_event", {
    readTool: "canvas_get_single_calendar_event_or_assignment",
    requestField: "calendar_event_description",
    bodyField: "description",
    arguments: (request) => {
      const id = exactDecimalId(request.id ?? request.event_id);
      return id ? { id } : null;
    },
  }],
  ["canvas_update_course", {
    readTool: "canvas_get_single_course_courses",
    requestField: "course_syllabus_body",
    bodyField: "syllabus_body",
    arguments: (request) => {
      const id = exactDecimalId(request.id ?? request.course_id);
      return id ? { id } : null;
    },
  }],
]);

type CanvasPageRead =
  | { readonly status: "found"; readonly pageId: string; readonly body?: string; readonly published?: boolean }
  | { readonly status: "not_found" }
  | { readonly status: "unread" };

function canvasPageReadOutcome(result: JsonObject): CanvasPageRead {
  if (!isJsonObject(result.structuredContent)) return { status: "unread" };
  const content = result.structuredContent;
  if (content.schema !== "morrow.canvas-connector.result.v1") return { status: "unread" };
  if (content.ok !== true) {
    // A page Canvas reports absent is a successful read with no page. Any other
    // failure, including a refused or lost connection, leaves identity unread.
    const failure = isJsonObject(content.providerFailure) ? content.providerFailure : null;
    return failure?.sent === true && failure.status === 404 ? { status: "not_found" } : { status: "unread" };
  }
  const browser = content.commandKind === "invoke_read" && isJsonObject(content.result) ? content.result : null;
  if (!browser || browser.ok !== true || browser.sent !== true || !isJsonObject(browser.data)) {
    return { status: "unread" };
  }
  const pageId = exactDecimalId(browser.data.page_id);
  return pageId
    ? {
        status: "found",
        pageId,
        ...(typeof browser.data.body === "string" ? { body: browser.data.body } : {}),
        ...(typeof browser.data.published === "boolean" ? { published: browser.data.published } : {}),
      }
    : { status: "unread" };
}

function canvasPageIdShortcut(request: JsonObject): string | null {
  const value = typeof request.url_or_id === "string" ? request.url_or_id.trim() : "";
  const prefixed = /^page_id:([1-9][0-9]{0,18})$/.exec(value);
  if (prefixed) return prefixed[1]!;
  const routing = isJsonObject(request._morrow) ? request._morrow : null;
  const guard = routing && isJsonObject(routing.page_guard) ? routing.page_guard : null;
  return guard ? exactDecimalId(guard.page_id) : null;
}

// The entry fields that move together: an answer key and the answer structure
// it scores must be fenced as one state, so a patch that touches any of them
// binds all four.
const NEW_QUIZ_ITEM_BASE_COUPLED_FIELDS: ReadonlySet<string> = new Set([
  "interaction_data", "scoring_data", "interaction_type_slug", "properties",
]);

type CanvasNewQuizItemRead =
  | { readonly status: "found"; readonly item: JsonObject }
  | { readonly status: "unread" };

function canvasNewQuizItemReadOutcome(result: JsonObject): CanvasNewQuizItemRead {
  if (!isJsonObject(result.structuredContent)) return { status: "unread" };
  const content = result.structuredContent;
  if (content.schema !== "morrow.canvas-connector.result.v1" || content.ok !== true) return { status: "unread" };
  const browser = content.commandKind === "invoke_read" && isJsonObject(content.result) ? content.result : null;
  if (!browser || browser.ok !== true || browser.sent !== true || !isJsonObject(browser.data)) {
    return { status: "unread" };
  }
  return { status: "found", item: browser.data };
}

let canvasNewQuizItemEntryFieldNames: ReadonlyMap<string, string> | undefined;

/**
 * Maps `canvas_update_quiz_item`'s request field names to the item entry keys
 * they write, from the generated catalog's wire names. `item_entry_feedback_correct`
 * writes `item[entry][feedback][correct]` and so binds `feedback`; `item_entry_type`
 * writes `item[entry_type]` and binds no entry field. The connector builds its
 * entry patch from the same wire names, so both copies hash the same fields.
 */
function loadCanvasNewQuizItemEntryFieldNames(): ReadonlyMap<string, string> {
  const fields = new Map<string, string>();
  try {
    const path = resolve(dirname(fileURLToPath(import.meta.url)), "../../../artifacts/canvas-api/canvas-api-catalog.json");
    if (!existsSync(path)) return fields;
    for (const operation of canvasOperationMap(loadCanvasApiCatalog(path)).values()) {
      if (operation.toolName !== "canvas_update_quiz_item") continue;
      for (const parameter of operation.parameters) {
        if (parameter.location !== "form") continue;
        const match = /^item\[entry\]\[([A-Za-z0-9_]+)\]/.exec(String(parameter.wireName || ""));
        if (match) fields.set(parameter.inputName, match[1]!);
      }
    }
  } catch {}
  return fields;
}

function canvasNewQuizItemEntryFieldNamesOrUnreadable(): ReadonlyMap<string, string> {
  canvasNewQuizItemEntryFieldNames ??= loadCanvasNewQuizItemEntryFieldNames();
  return canvasNewQuizItemEntryFieldNames;
}

function newQuizItemChangedEntryFields(
  request: JsonObject,
  fieldNames: ReadonlyMap<string, string> = canvasNewQuizItemEntryFieldNamesOrUnreadable(),
): readonly string[] {
  const changed = new Set<string>();
  for (const key of Object.keys(request)) {
    const field = fieldNames.get(key);
    if (field) changed.add(field);
  }
  return [...changed];
}

/**
 * True when the generated catalog named no `item_entry_*` field at all (it is
 * missing or unreadable) and the request still carries one. The plan is then
 * refused, because no pre-read can fence the fields the request writes.
 */
export function newQuizItemBaseCannotBeFenced(
  request: JsonObject,
  fieldNames: ReadonlyMap<string, string>,
): boolean {
  return fieldNames.size === 0 && Object.keys(request).some((key) => key.startsWith("item_entry_"));
}

/**
 * The digest the connector takes over the same fields at send. Coupled fields
 * expand to the whole coupled set first, then each field's pre-read value is
 * hashed, with a missing value kept as null.
 */
function newQuizItemBaseDigest(item: JsonObject, changedEntryFields: readonly string[]): string {
  const entry = isJsonObject(item.entry) ? item.entry : {};
  const names = new Set(changedEntryFields);
  if ([...names].some((field) => NEW_QUIZ_ITEM_BASE_COUPLED_FIELDS.has(field))) {
    for (const field of NEW_QUIZ_ITEM_BASE_COUPLED_FIELDS) names.add(field);
  }
  const fields: JsonObject = {};
  for (const field of names) {
    fields[field] = (entry[field] === undefined ? null : entry[field]) as JsonObject[string];
  }
  return sha256Json(fields);
}

function browserEditFields(mapping: CatalogTool, request: JsonObject): readonly string[] {
  const pathFields = new Set([...(mappingOperationKey(mapping) || "").matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)]
    .map((match) => match[1]!));
  return Object.keys(request)
    .filter((field) => !STRUCTURAL_EDIT_FIELDS.has(field) && !pathFields.has(field))
    .sort();
}

function exactDecimalId(value: unknown): string | null {
  if (typeof value === "string" && /^[1-9][0-9]{0,18}$/.test(value)) return value;
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  return null;
}

function requestCourseId(request: JsonObject): string | null {
  // Every current Item Bank route carries the selected course directly. The
  // legacy guarded repair also carries it inside the guard, so both forms lock,
  // bind, and approve the same course.
  const guard = request.morrow_item_bank_guard;
  const value = isJsonObject(guard) && guard.course_id !== undefined ? guard.course_id : request.course_id;
  const decimal = exactDecimalId(value);
  if (decimal) return decimal;
  if (typeof value === "string" && /^_[1-9][0-9]{0,18}_[1-9][0-9]{0,18}$/.test(value)) return value;
  return null;
}

function browserBindingContent(result: JsonObject): readonly JsonObject[] {
  if (result.isError === true || !isJsonObject(result.structuredContent)) return [];
  const content = result.structuredContent;
  if (content.schema !== "morrow.browser-bindings.v1" || !Array.isArray(content.bindings)) return [];
  return content.bindings.filter(isJsonObject);
}

function mappingOperationKey(mapping: CatalogTool): string | null {
  const keys = new Set((mapping.capability?.sourceImplementations || [])
    .filter((entry) => entry.toolName === mapping.upstreamName)
    .map((entry) => entry.sourceExport)
    .filter((entry) => typeof entry === "string" && entry.length > 0));
  return keys.size === 1 ? [...keys][0]! : null;
}

function canvasConversationInputFromFrozenRequest(
  mapping: CatalogTool,
  request: JsonObject,
): CanvasConversationInput {
  const routing = isJsonObject(request._morrow) ? request._morrow : null;
  const control = routing && isJsonObject(routing.canvas_conversation) ? routing.canvas_conversation : null;
  if (!isCanvasConversationTransfer(mapping) || mappingOperationKey(mapping) !== CANVAS_CONVERSATION_TRANSFER_OPERATION
    || !control || control.schema !== CANVAS_CONVERSATION_PLAN_SCHEMA) {
    throw new TypeError("canvas_conversation_plan_invalid");
  }
  const action = control.action;
  const allowed = action === "create"
    ? ["schema", "action", "recipient_tokens", "recipient_contexts", "body", "subject", "group_conversation", "force_new"]
    : ["schema", "action", "recipient_tokens", "recipient_contexts", "body", "conversation_id"];
  if ((action !== "create" && action !== "reply") || Object.keys(control).some((field) => !allowed.includes(field))) {
    throw new TypeError("canvas_conversation_plan_invalid");
  }
  const sourceBindingId = legacyRouting(request).sourceBindingId;
  if (!sourceBindingId) throw new TypeError("canvas_conversation_plan_invalid");
  return canvasConversationInputSchema.parse({
    action,
    source_binding_id: sourceBindingId,
    course_id: request.course_id,
    recipient_tokens: control.recipient_tokens,
    recipient_contexts: control.recipient_contexts,
    body: control.body,
    ...(action === "create"
      ? {
          ...(control.subject === undefined ? {} : { subject: control.subject }),
          ...(control.group_conversation === undefined ? {} : { group_conversation: control.group_conversation }),
          ...(control.force_new === undefined ? {} : { force_new: control.force_new }),
        }
      : { conversation_id: control.conversation_id }),
  });
}

function withoutCanvasConversationControl(value: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const forwarded = structuredClone(value) as Record<string, unknown>;
  if (!isJsonObject(forwarded._morrow)) throw new TypeError("canvas_conversation_plan_invalid");
  const routing = { ...forwarded._morrow };
  delete routing.canvas_conversation;
  if (Object.keys(routing).length > 0) forwarded._morrow = routing;
  else delete forwarded._morrow;
  return forwarded;
}

function targetIdentityValue(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === "string") {
    const normalized = value.trim();
    if (normalized && normalized.length <= 500) return normalized;
  }
  return null;
}

const FALLBACK_PROVIDER_OBJECT_FIELDS: readonly (readonly [string, string])[] = [
  ["page_id", "pages"],
  ["url_or_id", "pages"],
  ["module_id", "modules"],
  ["section_id", "sections"],
  ["assignment_id", "assignments"],
  ["topic_id", "discussion_topics"],
  ["discussion_id", "discussion_topics"],
  ["quiz_id", "quizzes"],
  ["question_id", "questions"],
  ["item_id", "items"],
  ["resource_id", "resources"],
  ["file_id", "files"],
  ["content_id", "content"],
  ["activity_id", "activities"],
] as const;

function canonicalProviderTarget(
  mapping: CatalogTool,
  request: JsonObject,
  readbackArguments?: JsonObject,
): {
  readonly courseId?: string;
  readonly path: readonly { readonly resource: string; readonly id: string }[];
} {
  const operationKey = mappingOperationKey(mapping);
  const operationPath = operationKey && /^[A-Z]+ ([^#\s]+)(?:#|$)/.exec(operationKey)?.[1];
  if (!operationPath) {
    for (const [field, resource] of FALLBACK_PROVIDER_OBJECT_FIELDS) {
      const id = targetIdentityValue(request[field])
        || (readbackArguments ? targetIdentityValue(readbackArguments[field]) : null);
      if (id) return { path: [{ resource, id }] };
    }
    return { path: [] };
  }
  const segments = operationPath.split("/").filter(Boolean);
  const path: { resource: string; id: string }[] = [];
  let courseId: string | undefined;
  for (let index = 1; index < segments.length; index += 1) {
    const placeholder = /^\{([A-Za-z][A-Za-z0-9_]*)\}$/.exec(segments[index]!);
    if (!placeholder) continue;
    const resource = segments[index - 1]!;
    const id = targetIdentityValue(request[placeholder[1]!])
      || (readbackArguments ? targetIdentityValue(readbackArguments[placeholder[1]!]) : null);
    if (!id) continue;
    if (placeholder[1] === "course_id" || resource === "courses") {
      courseId ||= id;
      continue;
    }
    path.push({ resource, id });
  }
  return { ...(courseId ? { courseId } : {}), path };
}

function courseIdFromCourseTarget(mapping: CatalogTool, request: JsonObject): string | null {
  const target = canonicalProviderTarget(mapping, request);
  return target.courseId || target.path.find((entry) => entry.resource === "courses")?.id || null;
}

export interface EffectTargetProviderScope {
  readonly provider: "canvas" | "moodle" | "blackboard" | "local" | "mindtap" | "connect" | "unknown";
  readonly origin: string;
  readonly siteUrl?: string;
}

export interface EffectBindingScope extends EffectTargetProviderScope {
  readonly sourceBindingId: string;
  readonly principalFingerprint: string;
  readonly sessionGeneration: number;
}

interface ReadAuthorityScope {
  readonly bindingScope: EffectBindingScope;
  readonly courseId: string;
}

interface BoundLearnerTextRedactionContext extends LearnerTextRedactionContext {
  readonly readAuthorityScope: ReadAuthorityScope;
}

export interface PreparedNewQuizItemBaseGuard {
  readonly kind: "new_quiz_item_base";
  readonly changed_fields_sha256: string;
}

export interface PreparedEffectAuthority {
  readonly authorization: EffectAuthorization;
  readonly bindingScope?: EffectBindingScope;
  readonly canvasPageId?: string;
  readonly targetIdentityUnresolved?: boolean;
  readonly newQuizItemBaseGuard?: PreparedNewQuizItemBaseGuard;
  /** The base read failed or the catalog named no field to fence: the plan is refused. */
  readonly newQuizItemBaseUnread?: boolean;
  /** A frozen stable digest of the live rich body this whole-body update replaces. */
  readonly expectedBodySha256?: string;
  /** The live rich body itself, so a whole-body write can caption before it is frozen. */
  readonly previousBody?: string;
  /** The effective published state after the write, read once when a name or title changes. */
  readonly publishedState?: PublishState;
  /** One sentence refusing a module publish whose prerequisite is unpublished. */
  readonly modulePrerequisiteRefusalMessage?: string;
}

/**
 * The collection a change with no object of its own acts on, read from its own
 * route: `POST /v1/courses/{course_id}/pages` is the course's pages. Without it
 * every such change in a course would share one lock, and one unresolved change
 * would hold every other one back.
 */
function routeCollectionEntity(mapping: CatalogTool): readonly { readonly resource: string; readonly id: string }[] {
  const operationKey = mappingOperationKey(mapping);
  const operationPath = operationKey && /^[A-Z]+ ([^#\s]+)(?:#|$)/.exec(operationKey)?.[1];
  if (!operationPath) return [];
  const tail: string[] = [];
  for (const segment of operationPath.split("/").filter(Boolean).slice(1).reverse()) {
    if (/^\{[A-Za-z][A-Za-z0-9_]*\}$/.test(segment) || segment.startsWith("*")) break;
    tail.unshift(segment);
  }
  return tail.map((resource) => ({ resource, id: "" }));
}

export function stableEffectTargetIdentity(
  mapping: CatalogTool,
  request: JsonObject,
  readback: FrozenReadbackPlan | undefined,
  providerScope: EffectTargetProviderScope,
  legacyTargetNamespace?: string,
  canvasPageId?: string,
): string {
  const readbackArguments = readback?.arguments;
  const canonicalTarget = canonicalProviderTarget(mapping, request, readbackArguments);
  // The page a Canvas mutation names by its slug changes identity when Canvas
  // changes the slug. A resolved page id names the same page under every slug,
  // and the prefix keeps numeric slug "42" distinct from page id 42.
  const targetPath = canvasPageId && canonicalTarget.path.at(-1)?.resource === "pages"
    ? [...canonicalTarget.path.slice(0, -1), { resource: "pages", id: `page_id:${canvasPageId}` }]
    : canonicalTarget.path;
  const courseId = requestCourseId(request)
    || (readbackArguments ? requestCourseId(readbackArguments) : null)
    || canonicalTarget.courseId
    // Browser course favorites names the course as `{id}` instead of `course_id`.
    || canonicalTarget.path.find((entry) => entry.resource === "courses")?.id;
  if (!courseId && canvasCourseFreeScope(mapping)) {
    // The object, or for a request that names no object the route itself, on this Canvas site. Two
    // changes to the same object lock each other whichever connection plans them.
    return sha256Json({
      schema: "morrow.effect-target.v5",
      provider: providerScope.provider,
      origin: providerScope.origin,
      ...(providerScope.siteUrl ? { siteUrl: providerScope.siteUrl } : {}),
      scope: "site",
      // The object this route names and the collection under it that the route
      // acts on, so a change that creates an object and the read that lists that
      // collection name the same target, while two changes to different
      // collections of the same object do not. Naming only the object made every
      // change to an account one target: creating a folder held the account
      // against creating a role. Only a route that names neither falls back to
      // itself.
      entity: canonicalTarget.path.length > 0 || routeCollectionEntity(mapping).length > 0
        ? [...targetPath, ...routeCollectionEntity(mapping)]
        : [{ resource: "operation", id: mappingOperationKey(mapping) || mapping.upstreamName }],
    });
  }
  if (!courseId) throw new TypeError("Morrow needs an exact course identity before it can plan a provider effect.");
  // A configured API tenant names the site, so the lock is the tenant, the
  // course, and the object: `{tenantId, courseId, contentId}`, which is the key
  // the Blackboard source keys its own record of an unconfirmed change on
  // (packages/blackboard-learn-api/src/runtime.ts). The connection, account
  // fingerprint, and credential session stay out of it, so a rotated secret or
  // a second assistant's course connection cannot release an item that an
  // earlier change may already have reached.
  const tenantId = isLmsApiRoute(mapping)
    ? targetIdentityValue(request.tenant_id)
      || (readbackArguments ? targetIdentityValue(readbackArguments.tenant_id) : null)
    : null;
  if (isLmsApiRoute(mapping) && !tenantId) {
    throw new TypeError("Morrow needs an exact tenant identity before it can plan a provider effect.");
  }
  return sha256Json({
    schema: "morrow.effect-target.v5",
    ...(isCanvasConnector(mapping)
      ? {
          provider: providerScope.provider,
          origin: providerScope.origin,
          ...(providerScope.siteUrl ? { siteUrl: providerScope.siteUrl } : {}),
        }
      : tenantId
      ? { provider: providerScope.provider, tenantId }
      : {
          legacyTargetNamespace: legacyTargetNamespace || sha256Json({
            sourceId: mapping.upstreamId,
            provider: providerScope.provider,
            origin: providerScope.origin,
            ...(providerScope.siteUrl ? { siteUrl: providerScope.siteUrl } : {}),
          }),
        }),
    courseId,
    // The path omits method and action names. Thus update and delete lock the
    // same provider object while independent sibling objects remain concurrent.
    // A change that names no object yet, such as creating a page, locks the
    // collection it creates into rather than the whole course: two new pages are
    // one at a time, a new page and a new assignment are not each other's
    // business.
    entity: canonicalTarget.path.length > 0
      ? targetPath
      : [{ resource: "courses", id: courseId }, ...routeCollectionEntity(mapping)],
  });
}

function currentEditAuthorization(
  mapping: CatalogTool,
  request: JsonObject,
  binding: JsonObject,
): EffectAuthorization {
  if (Object.hasOwn(request, "morrow_new_quiz_settings_guard") || Object.hasOwn(request, "morrow_new_quiz_lifecycle_guard")
    || Object.hasOwn(request, "morrow_new_quiz_effect_guard") || Object.hasOwn(request, "morrow_new_quiz_item_position_guard")) return REVIEW_AUTHORIZATION;
  const routing = legacyRouting(request);
  if (!routing.sourceBindingId
    || binding.sourceBindingId !== routing.sourceBindingId
    || binding.runtimeVerified !== true
    || binding.provider !== mapping.capability?.provider
    || (!canvasCourseFreeScope(mapping)
      && binding.courseId !== (requestCourseId(request) || canonicalProviderTarget(mapping, request).courseId))) return REVIEW_AUTHORIZATION;
  const permission = isJsonObject(binding.editPermission) ? binding.editPermission : null;
  const operationKey = mappingOperationKey(mapping);
  if (!permission
    || permission.schema !== "morrow.bridge.edit-permission.v1"
    || permission.sourceBindingId !== routing.sourceBindingId
    || typeof permission.scopeDigest !== "string"
    || !/^[0-9a-f]{64}$/.test(permission.scopeDigest)
    || !Number.isSafeInteger(permission.revision)
    || Number(permission.revision) < 1
    || (permission.expiresAt !== undefined && (!Number.isSafeInteger(permission.expiresAt) || Number(permission.expiresAt) <= Date.now()))
    || !Array.isArray(permission.rules)
    || !operationKey) return REVIEW_AUTHORIZATION;
  const control = isJsonObject(request._morrow) ? request._morrow : {};
  if (control.page_guard !== undefined && control.canvas_content_guard !== undefined) return REVIEW_AUTHORIZATION;
  const guard = control.canvas_content_guard ?? control.page_guard;
  const legacyGuard = control.page_guard !== undefined;
  if (guard !== undefined && !isJsonObject(guard)) return REVIEW_AUTHORIZATION;
  const guardKind = isJsonObject(guard)
    ? legacyGuard ? guard.kind === "text" ? "page_text" : guard.kind === "image_alt" ? "page_image_alt" : null : guard.kind
    : undefined;
  const quizKinds = new Set(["new_quiz_item_image_alt", "new_quiz_choice_image_alt", "new_quiz_answer_feedback_image_alt", "new_quiz_feedback_image_alt"]);
  const kinds = new Set(["page_text", "page_image_alt", "assignment_text", "assignment_image_alt", "discussion_text", "discussion_image_alt", "classic_quiz_description_text", "calendar_text", "syllabus_text", ...quizKinds]);
  if (guardKind !== undefined && (typeof guardKind !== "string" || !kinds.has(guardKind))) return REVIEW_AUTHORIZATION;
  const ruleKind = (candidate: JsonObject): unknown => candidate.canvasContentGuardKind
    ?? (candidate.pageGuardKind === "text" ? "page_text" : candidate.pageGuardKind === "image_alt" ? "page_image_alt" : candidate.pageGuardKind);
  const rules = permission.rules.filter((candidate) => (
    isJsonObject(candidate)
    && candidate.operationKey === operationKey
    && candidate.toolName === mapping.upstreamName
    && ruleKind(candidate) === guardKind
  ));
  if (rules.length !== 1) return REVIEW_AUTHORIZATION;
  const rule = rules[0]!;
  if (typeof rule.operationKey !== "string" || !rule.operationKey
    || !Array.isArray(rule.allowedChangedFields)
    || rule.allowedChangedFields.some((field: unknown) => typeof field !== "string")
    || (rule.requiresPageGuard !== undefined && rule.requiresPageGuard !== true && rule.requiresPageGuard !== false)
    || (rule.pageGuardKind !== undefined && rule.pageGuardKind !== "text" && rule.pageGuardKind !== "image_alt")
    || (rule.requiresCanvasContentGuard !== undefined && rule.requiresCanvasContentGuard !== true && rule.requiresCanvasContentGuard !== false)
    || (rule.canvasContentGuardKind !== undefined && (typeof rule.canvasContentGuardKind !== "string" || !kinds.has(rule.canvasContentGuardKind)))
    || (rule.pageGuardKind !== undefined && rule.canvasContentGuardKind !== undefined)) {
    return REVIEW_AUTHORIZATION;
  }
  const requiresGuard = rule.requiresCanvasContentGuard === true || rule.requiresPageGuard === true;
  if (requiresGuard !== (guardKind !== undefined)) return REVIEW_AUTHORIZATION;
  if (requiresGuard && (guardKind === "assignment_text" || guardKind === "assignment_image_alt" ? mapping.upstreamName !== "canvas_edit_assignment"
    : guardKind === "discussion_text" || guardKind === "discussion_image_alt" ? mapping.upstreamName !== "canvas_update_topic_courses"
      : guardKind === "classic_quiz_description_text" ? mapping.upstreamName !== "canvas_edit_quiz"
        : guardKind === "calendar_text" ? mapping.upstreamName !== "canvas_update_calendar_event"
          : guardKind === "syllabus_text" ? mapping.upstreamName !== "canvas_update_course"
            : quizKinds.has(String(guardKind)) ? mapping.upstreamName !== "canvas_update_quiz_item"
              : mapping.upstreamName !== "canvas_update_create_page_courses")) return REVIEW_AUTHORIZATION;
  const fields = browserEditFields(mapping, request);
  const allowed = new Set(rule.allowedChangedFields as string[]);
  if (allowed.size > 0 && fields.length === 0 && !requiresGuard) return REVIEW_AUTHORIZATION;
  if (!fields.every((field) => allowed.has(field))) return REVIEW_AUTHORIZATION;
  return {
    kind: "edit_scope",
    policyDigest: permission.scopeDigest,
    policyRevision: Number(permission.revision),
  };
}

function frozenEffectAuthorization(plan: JsonObject): EffectAuthorization {
  if (plan.authorization === undefined) return REVIEW_AUTHORIZATION;
  if (!isJsonObject(plan.authorization)) throw new TypeError("frozen effect authorization is invalid");
  if (plan.authorization.kind === "review") return REVIEW_AUTHORIZATION;
  if (plan.authorization.kind !== "edit_scope"
    || typeof plan.authorization.policyDigest !== "string"
    || !/^[0-9a-f]{64}$/.test(plan.authorization.policyDigest)
    || !Number.isSafeInteger(plan.authorization.policyRevision)
    || Number(plan.authorization.policyRevision) < 1) {
    throw new TypeError("frozen effect authorization is invalid");
  }
  return {
    kind: "edit_scope",
    policyDigest: plan.authorization.policyDigest,
    policyRevision: Number(plan.authorization.policyRevision),
  };
}

function usesEmbeddedReadback(mapping: CatalogTool): boolean {
  return isCanvasConnector(mapping);
}

function connectorReadback(mapping: CatalogTool, request: JsonObject): FrozenReadbackPlan {
  const policy = {
    schema: "morrow.connector-readback-policy.v1",
    source: mapping.upstreamId,
    tool: mapping.publicName,
    sourceTool: mapping.upstreamName,
    requestDigest: sha256Json(request),
  };
  return {
    tool: "morrow_connector_embedded_readback",
    arguments: policy,
    expectedDigest: sha256Json(policy),
  };
}

function isConnectorReadbackPolicy(readback: FrozenReadbackPlan | null | undefined): boolean {
  return readback?.tool === "morrow_connector_embedded_readback";
}

const ROUTE_READBACK_TOOL = "morrow_route_embedded_readback";
const ROUTE_READBACK_SCHEMA = "morrow.route-readback-policy.v1";
/** The one comparator a non-connector route may declare: the review read must return every requested field. */
const EXACT_REQUESTED_FIELDS_COMPARATOR = "exact-requested-fields";

/**
 * A route declares its own authoritative read through `route.planBackend`
 * (the read-only source tool that reviews the written object) and
 * `route.comparator`. Morrow freezes that declaration with the request digest
 * so verification can only read what the route names, never what a caller
 * chose.
 */
function routeReadback(mapping: CatalogTool, reviewTool: CatalogTool, request: JsonObject): FrozenReadbackPlan {
  const policy = {
    schema: ROUTE_READBACK_SCHEMA,
    source: mapping.upstreamId,
    tool: mapping.publicName,
    sourceTool: mapping.upstreamName,
    reviewTool: reviewTool.publicName,
    reviewSourceTool: reviewTool.upstreamName,
    comparator: EXACT_REQUESTED_FIELDS_COMPARATOR,
    requestDigest: sha256Json(request),
  };
  return { tool: ROUTE_READBACK_TOOL, arguments: policy, expectedDigest: sha256Json(policy) };
}

function isRouteReadbackPolicy(readback: FrozenReadbackPlan | null | undefined): boolean {
  return readback?.tool === ROUTE_READBACK_TOOL;
}

/** Requested fields are every request field except identity, routing, and `expected_*` preconditions. */
function requestedReadbackFields(request: JsonObject, identityKeys: ReadonlySet<string>): readonly (readonly [string, unknown])[] {
  return Object.entries(request).filter(([key]) => key !== "_morrow" && !key.startsWith("expected_") && !identityKeys.has(key));
}

/** A saved connector operation may use only the policy Morrow derives from its frozen request. */
function hasExactConnectorReadbackPolicy(operation: EffectOperationRecord, mapping: CatalogTool): boolean {
  if (!isCanvasConnector(mapping) || !isJsonObject(operation.plan.arguments)) return false;
  const expected = connectorReadback(mapping, operation.plan.arguments);
  return operation.readback !== null && sha256Json(operation.readback) === sha256Json(expected);
}

const CONNECTOR_READBACK_RECOVERY_LIMITATION = "Morrow did not keep a read-only check for this change, so it cannot check the result for you. Open the item in Canvas and see whether the change is there. If it is missing, ask Morrow for a new review; Morrow will not send this change again.";
const VERIFIED_CONNECTOR_READBACK_LIMITATION = "This change is already confirmed. Morrow does not repeat a confirmed check.";
const CONNECTOR_RECOVERY_BINDING_CHANGED_LIMITATION = "Morrow did not check this change because the connected Canvas course, sign-in or session is not the one the change was sent from. Open that course in Chrome, connect it again, then ask Morrow to check this saved request.";
const CONNECTOR_RECOVERY_UNRESOLVED_LIMITATION = "The Canvas read did not prove this change. The saved request stays open and Morrow will not send it again. Open the item in Canvas and check it yourself, then ask Morrow for a new review if it still needs the change.";
const CONNECTOR_RECOVERY_DUPLICATE_LIMITATION = "Canvas holds more than one record that matches this request from the time it was sent, so the change may have been created twice. Open the course in Canvas and delete the copies you do not want. Morrow will not send or remove anything for you.";
const CONNECTOR_RECOVERY_READ_ONLY_NOTE = "This check only reads Canvas. It never sends the change again.";
const CONNECTOR_READBACK_NOT_SENT_LIMITATION = "Morrow has not sent this change to Canvas, so there is no saved result to check.";
const PERSON_CLOSED_LIMITATION = "Morrow did not check this change itself. It is closed because a person read the item and confirmed the saved state.";
const READBACK_MISMATCH_LIMITATION = "Morrow read Canvas again after this change, and Canvas does not hold the approved result. The request is closed as failed and Morrow will not send it again. Open the item in Canvas, then ask Morrow for a new review if it still needs the change.";

/** A read verdict as the effect journal records it. Anything but a proof either way is unconfirmed. */
function readbackOutcome(status: unknown): EffectReadbackOutcome {
  return status === "verified" || status === "mismatch" ? status : "unconfirmed";
}

/** The connector's write effect, accepted only when it agrees with the readback verdict. */
function connectorVerificationEffect(value: unknown): EffectVerificationEffect | undefined {
  return value === "changed" || value === "already_matched" || value === "not_applied" || value === "diverged"
    ? value
    : undefined;
}
const PERSON_CLOSE_READ_REQUIRED_LIMITATION = "Read the item with Morrow first, then close this request with the digest that read returns. Morrow closes nothing on a description of the result.";

function requestedNewQuizFromArguments(args: JsonObject): JsonObject {
  const quiz: JsonObject = {};
  const top: Readonly<Record<string, string>> = {
    quiz_title: "title", quiz_assignment_group_id: "assignment_group_id", quiz_points_possible: "points_possible",
    quiz_due_at: "due_at", quiz_lock_at: "lock_at", quiz_unlock_at: "unlock_at",
    quiz_grading_type: "grading_type", quiz_instructions: "instructions",
  };
  for (const [argument, field] of Object.entries(top)) if (Object.hasOwn(args, argument)) quiz[field] = args[argument];
  const settings: JsonObject = {};
  const groups = ["result_view_settings", "multiple_attempts", "filters"];
  for (const [argument, value] of Object.entries(args)) {
    if (!argument.startsWith("quiz_quiz_settings_")) continue;
    const suffix = argument.slice("quiz_quiz_settings_".length);
    const group = groups.find((candidate) => suffix.startsWith(`${candidate}_`));
    if (group) {
      const current = isJsonObject(settings[group]) ? settings[group] as JsonObject : {};
      current[suffix.slice(group.length + 1)] = value;
      settings[group] = current;
    } else settings[suffix] = value;
  }
  if (Object.keys(settings).length > 0) quiz.quiz_settings = settings;
  return quiz;
}

function plannedNewQuizLifecycleDescriptor(
  mapping: CatalogTool,
  args: JsonObject,
  mappings: Iterable<CatalogTool>,
): CanvasRecoveryDescriptor | null {
  const guard = isJsonObject(args.morrow_new_quiz_lifecycle_guard) ? args.morrow_new_quiz_lifecycle_guard : null;
  if (!guard || (guard.kind !== "create" && guard.kind !== "delete") || !Array.isArray(guard.before_quiz_ids)
    || guard.before_quiz_ids.length > 10_000 || guard.before_quiz_ids.some((id) => typeof id !== "string" || !/^[1-9][0-9]{0,18}$/.test(id))
    || new Set(guard.before_quiz_ids).size !== guard.before_quiz_ids.length
    || sha256Json(guard.before_quiz_ids) !== guard.before_quiz_ids_sha256) return null;
  const courseId = typeof args.course_id === "string" && /^[1-9][0-9]{0,18}$/.test(args.course_id) ? args.course_id : null;
  if (!courseId) return null;
  const candidates = [...mappings];
  const list = candidates.find((candidate) => candidate.upstreamId === mapping.upstreamId
    && candidate.upstreamName === "canvas_list_new_quizzes" && candidate.annotations?.readOnlyHint === true);
  if (!list) return null;
  const base: CanvasRecoveryDescriptor = {
    schema: "morrow.canvas-recovery-descriptor.v1",
    strategy: `new-quiz-lifecycle-${guard.kind}`,
    writeMethod: guard.kind === "create" ? "POST" : "DELETE",
    assertions: [],
    collection: { readTool: list.publicName, arguments: { course_id: courseId } },
  };
  if (guard.kind === "create") {
    const requestedQuiz = requestedNewQuizFromArguments(args);
    const get = candidates.find((candidate) => candidate.upstreamId === mapping.upstreamId
      && candidate.upstreamName === "canvas_get_new_quiz" && candidate.annotations?.readOnlyHint === true);
    if (!get || sha256Json(requestedQuiz) !== guard.payload_sha256) return null;
    return { ...base, newQuizLifecycle: { kind: "create", beforeIds: guard.before_quiz_ids as string[], requestedQuiz, getTool: get.publicName } };
  }
  const targetId = typeof guard.quiz_id === "string" && guard.quiz_id === args.assignment_id ? guard.quiz_id : null;
  return targetId ? { ...base, newQuizLifecycle: { kind: "delete", beforeIds: guard.before_quiz_ids as string[], targetId } } : null;
}

function requestedJsonShapeMatches(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(expected)) return Array.isArray(actual) && actual.length === expected.length
    && expected.every((entry, index) => requestedJsonShapeMatches(actual[index], entry));
  if (isJsonObject(expected)) return isJsonObject(actual) && Object.entries(expected)
    .every(([key, entry]) => Object.hasOwn(actual, key) && requestedJsonShapeMatches(actual[key], entry));
  if ((typeof expected === "string" || typeof expected === "number")
    && (typeof actual === "string" || typeof actual === "number")) return String(actual) === String(expected);
  return actual === expected;
}

/**
 * What one complete fresh course New Quiz list proves about an unresolved New
 * Quiz create or delete. Only a list that lacks the approved result proves a
 * mismatch. A list that holds it and also changed in another way, such as a
 * second copy Chrome sent on its own or a colleague's change at the same
 * moment, cannot single this change out, so it stays unconfirmed.
 * `readQuiz` answers null when the created quiz could not be read.
 */
export async function newQuizLifecycleRecoveryVerification(
  lifecycle: NonNullable<CanvasRecoveryDescriptor["newQuizLifecycle"]>,
  strategy: string,
  afterIds: readonly string[],
  readQuiz: (quizId: string) => Promise<unknown>,
): Promise<JsonObject> {
  const base = { schema: "morrow.browser-verification.v1", strategy };
  const additions = afterIds.filter((id) => !lifecycle.beforeIds.includes(id));
  const removals = lifecycle.beforeIds.filter((id) => !afterIds.includes(id));
  if (lifecycle.kind === "delete") {
    if (lifecycle.targetId && afterIds.includes(lifecycle.targetId)) {
      return { ...base, status: "mismatch", reason: "new_quiz_delete_readback_mismatch" };
    }
    return additions.length === 0 && removals.length === 1 && removals[0] === lifecycle.targetId
      ? { ...base, status: "verified", evidence: "complete_course_new_quiz_list_reread_after_restart" }
      : { ...base, status: "unconfirmed", reason: "new_quiz_list_changed_concurrently" };
  }
  if (additions.length === 0) return { ...base, status: "mismatch", reason: "new_quiz_create_membership_mismatch" };
  if (additions.length > 1) return { ...base, status: "unconfirmed", reason: "new_quiz_duplicate_effect_suspected" };
  const quizId = additions[0]!;
  const requested = lifecycle.requestedQuiz;
  const created = requested ? await readQuiz(quizId) : null;
  if (!requested || created === null || created === undefined) {
    return { ...base, status: "unconfirmed", reason: "new_quiz_created_read_unavailable" };
  }
  if (!isJsonObject(created) || targetIdentityValue(created.id) !== quizId || !requestedJsonShapeMatches(created, requested)) {
    return { ...base, status: "mismatch", reason: "new_quiz_create_readback_mismatch" };
  }
  return removals.length > 0
    ? { ...base, status: "unconfirmed", reason: "new_quiz_list_changed_concurrently" }
    : { ...base, status: "verified", evidence: "complete_course_quiz_list_and_created_quiz_reread_after_restart" };
}

function canvasRecoveryReadDescriptor(value: unknown): CanvasRecoveryRead | null {
  if (!isJsonObject(value) || typeof value.readTool !== "string" || !isJsonObject(value.arguments)) return null;
  const argumentsValue: Record<string, string | readonly string[]> = {};
  for (const [name, entry] of Object.entries(value.arguments)) {
    if (typeof entry === "string") argumentsValue[name] = entry;
    else if (Array.isArray(entry) && entry.every((item) => typeof item === "string")) argumentsValue[name] = entry as string[];
    else return null;
  }
  return {
    readTool: value.readTool,
    ...(typeof value.readOperationKey === "string" ? { readOperationKey: value.readOperationKey } : {}),
    arguments: argumentsValue,
  };
}

function canvasRecoveryAssertions(value: unknown): readonly BrowserReadbackAssertion[] | null {
  if (!Array.isArray(value)) return null;
  const assertions: BrowserReadbackAssertion[] = [];
  for (const entry of value) {
    if (!isJsonObject(entry) || typeof entry.inputName !== "string" || !Array.isArray(entry.paths)) return null;
    const paths = entry.paths.map((path) => (
      Array.isArray(path) && path.every((part) => typeof part === "string") ? path as string[] : null
    ));
    if (paths.some((path) => path === null)) return null;
    assertions.push({ inputName: entry.inputName, paths: paths as string[][], expected: entry.expected });
  }
  return assertions;
}

const MOODLE_ACTIVITY_CREATE_MODULES: Readonly<Record<string, string>> = Object.freeze({
  moodle_create_assignment: "assign",
  moodle_create_bigbluebuttonbn: "bigbluebuttonbn",
  moodle_create_book: "book",
  moodle_create_choice: "choice",
  moodle_create_database: "data",
  moodle_create_feedback: "feedback",
  moodle_create_folder_file: "folder",
  moodle_create_forum: "forum",
  moodle_create_glossary: "glossary",
  moodle_create_h5pactivity: "h5pactivity",
  moodle_create_imscp_package: "imscp",
  moodle_create_label: "label",
  moodle_create_lesson: "lesson",
  moodle_create_lti: "lti",
  moodle_create_page: "page",
  moodle_create_qbank_activity: "qbank",
  moodle_create_quiz: "quiz",
  moodle_create_resource_file: "resource",
  moodle_create_scorm_package: "scorm",
  moodle_create_subsection: "subsection",
  moodle_create_url: "url",
  moodle_create_wiki: "wiki",
  moodle_create_workshop: "workshop",
});

/** A failed Moodle create can still be settled by the bound course contents. */
export function moodleActivityCreateRecoveryDescriptor(
  operation: Pick<EffectOperationRecord, "sourceToolName" | "forwardedRequest">,
): CanvasRecoveryDescriptor | null {
  const module = MOODLE_ACTIVITY_CREATE_MODULES[operation.sourceToolName];
  const request = operation.forwardedRequest;
  const course = request.course_id;
  const courseId = typeof course === "number" && Number.isSafeInteger(course) && course > 0
    ? course
    : typeof course === "string" && /^[1-9][0-9]*$/u.test(course) && Number.isSafeInteger(Number(course))
      ? Number(course)
      : null;
  const name = typeof request.name === "string" && request.name.trim() && request.name.length <= 1_333
    ? request.name : "";
  if (!module || courseId === null || !name) return null;
  return {
    schema: "morrow.canvas-recovery-descriptor.v1",
    strategy: "collection-contains-target",
    writeMethod: "POST",
    assertions: [{ inputName: "module", paths: [["module"]], expected: module }],
    read: {
      readTool: "moodle_get_contents",
      arguments: { course_id: courseId },
      targetId: name,
      targetField: "name",
      targetPath: ["activities"],
    },
  };
}

/** A failed Moodle section move can be settled by its exact saved position. */
export function moodleSectionMoveRecoveryDescriptor(
  operation: Pick<EffectOperationRecord, "sourceToolName" | "forwardedRequest">,
): CanvasRecoveryDescriptor | null {
  if (operation.sourceToolName !== "moodle_move_section") return null;
  const request = operation.forwardedRequest;
  const positiveInteger = (value: unknown): number | null => {
    const parsed = typeof value === "number" && Number.isSafeInteger(value)
      ? value
      : typeof value === "string" && /^[1-9][0-9]*$/u.test(value) && Number.isSafeInteger(Number(value))
        ? Number(value)
        : null;
    return parsed !== null && parsed > 0 ? parsed : null;
  };
  const courseId = positiveInteger(request.course_id);
  const sectionId = positiveInteger(request.section_id);
  const position = positiveInteger(request.position);
  if (courseId === null || sectionId === null || position === null) return null;
  return {
    schema: "morrow.canvas-recovery-descriptor.v1",
    strategy: "updated-resource",
    writeMethod: "POST",
    assertions: [{ inputName: "position", paths: [["section"]], expected: position }],
    read: {
      readTool: "moodle_get_contents",
      arguments: { course_id: courseId },
      targetId: String(sectionId),
      targetField: "id",
      targetPath: ["sections"],
    },
  };
}

/**
 * Reads the retained read-only comparator back off an operation record. Anything
 * that does not parse exactly leaves the record unresolved; nothing is guessed.
 */
/**
 * The comparator for one reviewed file transfer, rebuilt from the request a
 * person approved. The transfer proves its own upload when it can; when it
 * cannot, this reads the target's listing for the exact file that was sent, so
 * an upload Canvas may have saved is settled by a read instead of staying
 * unresolved and holding every later change to that target.
 */
function canvasTransferRecoveryDescriptor(operation: EffectOperationRecord): CanvasRecoveryDescriptor | null {
  const request = operation.forwardedRequest;
  const uploadTool = typeof request.upload_tool === "string" ? request.upload_tool : "";
  const uploadArguments = isJsonObject(request.upload_arguments) ? request.upload_arguments : null;
  const filename = typeof request.filename === "string" ? request.filename : "";
  const size = typeof request.size_bytes === "number" && Number.isSafeInteger(request.size_bytes) ? request.size_bytes : null;
  if (!uploadTool || !uploadArguments || !filename || size === null) return null;
  const structural = Object.fromEntries(Object.entries(uploadArguments).map(([name, value]) => [name, String(value)]));
  const listing = canvasUploadListingRead(canvasReviewedUploadPath(canvasReviewedUploadRoute(uploadTool), structural));
  if (!listing) return null;
  return canvasRecoveryDescriptorOf({
    schema: "morrow.canvas-recovery-descriptor.v1",
    strategy: "collection-contains-target",
    writeMethod: "POST",
    assertions: [
      { inputName: "filename", paths: [["display_name"], ["filename"]], expected: filename },
      { inputName: "size", paths: [["size"]], expected: size },
    ],
    collection: { readTool: listing.readTool, arguments: { ...listing.arguments } },
  });
}

function canvasRecoveryDescriptorOf(value: unknown): CanvasRecoveryDescriptor | null {
  if (!isJsonObject(value) || value.schema !== "morrow.canvas-recovery-descriptor.v1"
    || typeof value.strategy !== "string" || typeof value.writeMethod !== "string") return null;
  const assertions = canvasRecoveryAssertions(value.assertions);
  if (!assertions) return null;
  const read = value.read === undefined ? null : canvasRecoveryReadDescriptor(value.read);
  if (value.read !== undefined && !read) return null;
  const collection = value.collection === undefined ? null : canvasRecoveryReadDescriptor(value.collection);
  if (value.collection !== undefined && !collection) return null;
  if (!read && !collection) return null;
  const targetPath = isJsonObject(value.read) && Array.isArray(value.read.targetPath)
    && value.read.targetPath.every((part) => typeof part === "string")
    ? value.read.targetPath as string[]
    : undefined;
  const preconditionSnapshotSha256 = typeof value.preconditionSnapshotSha256 === "string"
    && /^[0-9a-f]{64}$/.test(value.preconditionSnapshotSha256) ? value.preconditionSnapshotSha256 : undefined;
  if (value.preconditionSnapshotSha256 !== undefined && !preconditionSnapshotSha256) return null;
  const hashedAssertions = value.hashedAssertions === undefined ? undefined : Array.isArray(value.hashedAssertions)
    ? value.hashedAssertions.flatMap((entry) => {
      if (!isJsonObject(entry) || typeof entry.expectedSha256 !== "string" || !/^[0-9a-f]{64}$/.test(entry.expectedSha256)
        || !Array.isArray(entry.paths) || !entry.paths.every((path) => Array.isArray(path) && path.every((part) => typeof part === "string"))) return [];
      return [{ paths: entry.paths as string[][], expectedSha256: entry.expectedSha256 }];
    }) : undefined;
  if (Array.isArray(value.hashedAssertions) && (!hashedAssertions || hashedAssertions.length !== value.hashedAssertions.length)) return null;
  const rawLifecycle = isJsonObject(value.newQuizLifecycle) ? value.newQuizLifecycle : null;
  let newQuizLifecycle: CanvasRecoveryDescriptor["newQuizLifecycle"] | undefined;
  if (rawLifecycle) {
    const beforeIds = Array.isArray(rawLifecycle.beforeIds)
      && rawLifecycle.beforeIds.length <= 10_000
      && rawLifecycle.beforeIds.every((id) => typeof id === "string" && /^[1-9][0-9]{0,18}$/.test(id))
      && new Set(rawLifecycle.beforeIds).size === rawLifecycle.beforeIds.length
      ? rawLifecycle.beforeIds as string[] : null;
    const kind = rawLifecycle.kind === "create" || rawLifecycle.kind === "delete" ? rawLifecycle.kind : null;
    const targetId = typeof rawLifecycle.targetId === "string" && /^[1-9][0-9]{0,18}$/.test(rawLifecycle.targetId)
      ? rawLifecycle.targetId : undefined;
    const requestedQuiz = isJsonObject(rawLifecycle.requestedQuiz) && JSON.stringify(rawLifecycle.requestedQuiz).length <= 128 * 1024
      ? rawLifecycle.requestedQuiz : undefined;
    const getTool = typeof rawLifecycle.getTool === "string" && rawLifecycle.getTool.length <= 256 ? rawLifecycle.getTool : undefined;
    if (!beforeIds || !kind || (kind === "create" && (!requestedQuiz || !getTool)) || (kind === "delete" && !targetId)) return null;
    newQuizLifecycle = { kind, beforeIds, ...(targetId ? { targetId } : {}), ...(requestedQuiz ? { requestedQuiz } : {}), ...(getTool ? { getTool } : {}) };
  }
  return {
    schema: "morrow.canvas-recovery-descriptor.v1",
    strategy: value.strategy,
    writeMethod: value.writeMethod,
    assertions,
    ...(preconditionSnapshotSha256 ? { preconditionSnapshotSha256 } : {}),
    ...(hashedAssertions ? { hashedAssertions } : {}),
    ...(read ? {
      read: {
        ...read,
        ...(isJsonObject(value.read) && typeof value.read.targetId === "string" ? { targetId: value.read.targetId } : {}),
        ...(isJsonObject(value.read) && typeof value.read.targetField === "string" ? { targetField: value.read.targetField } : {}),
        ...(targetPath ? { targetPath } : {}),
      },
    } : {}),
    ...(collection ? { collection } : {}),
    ...(newQuizLifecycle ? { newQuizLifecycle } : {}),
  };
}

/**
 * Pulls the connector's retained comparator out of one dispatch result. It is
 * present on a confirmed write and on a write whose outcome is unknown, which is
 * the case a later check has to resolve.
 */
function connectorReadDescriptor(mapping: CatalogTool, value: JsonObject): CanvasRecoveryDescriptor | null {
  const connector = isJsonObject(value.structuredContent) ? value.structuredContent : null;
  if (!connector || connector.schema !== "morrow.canvas-connector.result.v1"
    || connector.provider !== mapping.capability?.provider) return null;
  const browser = isJsonObject(connector.result) ? connector.result : null;
  return canvasRecoveryDescriptorOf(browser?.readDescriptor ?? connector.readDescriptor);
}

function connectorVerification(mapping: CatalogTool, value: JsonObject): JsonObject | null {
  const connector = isJsonObject(value.structuredContent) ? value.structuredContent : null;
  if (!connector || connector.schema !== "morrow.canvas-connector.result.v1" || connector.ok !== true
    || connector.provider !== mapping.capability?.provider) return null;
  const browser = isJsonObject(connector.result) ? connector.result : null;
  const verification = browser && isJsonObject(browser.verification) ? browser.verification : null;
  if (!verification || verification.schema !== "morrow.browser-verification.v1") return null;
  if (!new Set(["verified", "mismatch", "unconfirmed"]).has(String(verification.status))) return null;
  return structuredClone(verification);
}

const CANVAS_RESTORE_POINT_MAX_BYTES = 8 * 1024;

/**
 * Drops an oversize or unrepresentable restore point instead of failing the settle. Canvas has
 * already accepted the write, so a restore point that cannot be stored only means no one-click
 * restore; it must never leave the change unresolved.
 */
export function boundedCanvasRestorePoint(
  point: EffectRestorePoint | undefined,
  envelope: JsonObject | undefined,
): { readonly restorePoint?: EffectRestorePoint; readonly restoreBindingEnvelope?: JsonObject } {
  if (!point) return {};
  try {
    const normalized = normalizeRestorePoint(point);
    if (Buffer.byteLength(JSON.stringify(normalized), "utf8") > CANVAS_RESTORE_POINT_MAX_BYTES) return {};
    return { restorePoint: normalized, ...(envelope ? { restoreBindingEnvelope: envelope } : {}) };
  } catch {
    return {};
  }
}

/**
 * The restore point a verified connector write leaves behind, for a page revision and for a create
 * this release can delete. A field restore point is built separately, from the retained pre-image.
 * A create whose result names no id or url, or a create with no delete route, writes nothing.
 */
export function connectorRestorePoint(
  mapping: CatalogTool,
  request: JsonObject,
  artifact: JsonObject,
  verification: JsonObject | null,
): EffectRestorePoint | undefined {
  if (verification && PAGE_REVISION_STRATEGIES.has(String(verification.strategy))) {
    const courseId = typeof request.course_id === "string" ? request.course_id : "";
    const connector = isJsonObject(artifact.structuredContent) ? artifact.structuredContent : null;
    const browser = connector && isJsonObject(connector.result) ? connector.result : null;
    const data = browser && isJsonObject(browser.data) ? browser.data : null;
    // The front-page route names no page, so it falls back to the page's own url from the
    // verified result and then to Canvas's front-page slug, using the same revision restore.
    const frontPageId = mapping.publicName === "canvas_update_create_front_page_courses"
      ? (typeof data?.url === "string" && data.url ? data.url : "front-page")
      : "";
    const pageId = typeof request.url_or_id === "string" ? request.url_or_id
      : typeof request.page_id === "string" ? request.page_id : frontPageId;
    const priorRevisionId = typeof verification.priorRevisionId === "string" ? verification.priorRevisionId : "";
    const createdRevisionId = typeof verification.createdRevisionId === "string" ? verification.createdRevisionId : "";
    if (courseId && pageId && priorRevisionId && createdRevisionId) {
      return { kind: "canvas_page_revision", courseId, pageId, priorRevisionId, createdRevisionId };
    }
    return undefined;
  }
  const deleteTool = CANVAS_CREATE_DELETE_ROUTES.get(mapping.publicName);
  if (!deleteTool) return undefined;
  const connector = isJsonObject(artifact.structuredContent) ? artifact.structuredContent : null;
  const browser = connector && isJsonObject(connector.result) ? connector.result : null;
  const data = browser && isJsonObject(browser.data) ? browser.data : null;
  if (!data) return undefined;
  const target = mapping.publicName === "canvas_create_page_courses"
    ? (typeof data.url === "string" ? data.url : "")
    : (typeof data.id === "string" || typeof data.id === "number" ? String(data.id) : "");
  return target ? { kind: "created_object", tool: deleteTool, target } : undefined;
}

function restoreArtifactContext(operation: EffectOperationRecord, readbackDigest: string): Parameters<typeof encryptCanvasRestorePreimage>[1] {
  return {
    operationId: operation.operationId,
    publicToolName: operation.publicToolName,
    sourceId: operation.sourceId,
    sourceToolName: operation.sourceToolName,
    sourceOperationId: operation.sourceOperationId,
    sourceBindingId: operation.sourceBindingId,
    targetIdentityDigest: operation.targetIdentityDigest,
    upstreamResultDigest: operation.upstreamResultDigest ?? "",
    readbackDigest,
  };
}

/**
 * The structural part of a write only: the course and the identity of the item the restore
 * addresses. Written text and other content fields are never copied here, so the plain
 * `restore_point_json` column never retains page or assignment text.
 */
function fieldRestoreTarget(request: JsonObject): JsonObject {
  const target: JsonObject = {};
  for (const [key, value] of Object.entries(request)) {
    if (
      key === "_morrow"
      || key.startsWith("morrow_")
      || key.startsWith("expected_")
      || key === "fan_out"
      || key === "fan_out_receipt"
      || key === "acknowledged_course_ids"
      || !STRUCTURAL_EDIT_FIELDS.has(key)
    ) continue;
    target[key] = structuredClone(value) as JsonObject[string];
  }
  return target;
}

/** Build the field restore point and its encrypted pre-image from one retained pre-image. */
export function fieldRestorePoint(
  tool: string,
  request: JsonObject,
  entries: CanvasRestorePreimageArtifact,
): { readonly restorePoint: EffectRestorePoint; readonly binding: CanvasRestorePreimageArtifact } | undefined {
  const fields: Record<string, string> = {};
  for (const entry of entries) {
    const value = entry.values[0];
    if (value === undefined) continue;
    fields[entry.inputName] = sha256Json(value);
  }
  if (Object.keys(fields).length === 0) return undefined;
  return {
    restorePoint: { kind: "fields", tool, target: fieldRestoreTarget(request), fields },
    binding: entries,
  };
}

function attachOperationMeta(
  result: JsonObject,
  mapping: CatalogTool,
  catalogDigest: string,
  operation: GatewayOperationRecord,
  profile: RuntimeProfile,
): JsonObject {
  const output = structuredClone(result);
  const existingMeta = isJsonObject(output._meta) ? output._meta : {};
  const existingGatewayValue = existingMeta["io.morrow/gateway"];
  const upstreamResultSha256 = isJsonObject(existingGatewayValue)
    && typeof existingGatewayValue.upstreamResultSha256 === "string"
    ? existingGatewayValue.upstreamResultSha256
    : null;
  output._meta = {
    ...existingMeta,
    "io.morrow/gateway": {
      schema: "morrow.gateway.call.v1",
      publicToolName: mapping.publicName,
      upstreamId: mapping.upstreamId,
      upstreamToolName: mapping.upstreamName,
      catalogDigest,
      upstreamResultSha256: upstreamResultSha256
        || operation.upstreamResultDigest
        || operation.errorDigest
        || sha256Json(result),
      gatewayOperationId: operation.operationId,
      gatewayOperationState: operation.state,
      ...(operation.sourceOperationId ? { sourceOperationId: operation.sourceOperationId } : {}),
      ...(operation.sourceResultState ? { sourceResultState: operation.sourceResultState } : {}),
      ...(operation.sourceTaskId ? { sourceTaskId: operation.sourceTaskId } : {}),
      profile,
      authorityDigest: sha256Json({
        profile,
        publicToolName: mapping.publicName,
        upstreamId: mapping.upstreamId,
        upstreamToolName: mapping.upstreamName,
        catalogDigest,
      }),
    } satisfies GatewayCallMeta,
  };
  return output;
}

function replayResult(
  mapping: CatalogTool,
  catalogDigest: string,
  operation: GatewayOperationRecord,
  profile: RuntimeProfile,
): JsonObject {
  return attachOperationMeta({
    content: [{
      type: "text",
      text: `Morrow did not resend ${mapping.publicName}; the supplied operation identity already has a gateway record.`,
    }],
    isError: true,
    structuredContent: {
      schema: "morrow.problem.v1",
      code: "operation_already_recorded",
      recoverable: operation.state === "failed_before_send",
      operation: operationRecordProjection(operation),
    },
  }, mapping, catalogDigest, operation, profile);
}

function verifyConfiguredSources(
  config: GatewayConfig,
): ReadonlyMap<string, SourceAttestationHealth> {
  const evidence = new Map<string, SourceAttestationHealth>();
  for (const source of config.upstreams) {
    if (!source.attestation) continue;
    const verified = verifyLocalGitSourceAttestation(
      source.id,
      source.repository,
      source.attestation,
    );
    evidence.set(source.id, verified);
  }
  return evidence;
}

function readPublicationManifest(path: string): unknown {
  try {
    return readExactTrustJson(path, {
      label: "Publication policy",
      maxBytes: MAX_PUBLICATION_POLICY_BYTES,
    });
  } catch (error) {
    const detail = error instanceof Error ? `: ${error.message}` : "";
    throw new Error(`Morrow could not read publication policy ${path}${detail}`, { cause: error });
  }
}

function applyProfileAvailability(catalog: CatalogSnapshot, profile: RuntimeProfile): CatalogSnapshot {
  const unavailable = catalog.tools
    .filter((tool) => tool.capability?.profiles[profile]?.state !== "supported")
    .map((tool) => ({
      upstreamId: tool.upstreamId,
      upstreamName: tool.upstreamName,
      reason: "profile_unavailable" as const,
      detail:
        tool.capability?.profiles[profile]?.reason ??
        `Unavailable in the ${profile} profile.`,
    }));
  if (unavailable.length === 0) return catalog;
  const tools = catalog.tools.filter((tool) => tool.capability?.profiles[profile]?.state === "supported");
  return {
    ...catalog,
    tools,
    excluded: [...catalog.excluded, ...unavailable].sort((left, right) => (
      compareAscii(left.upstreamId, right.upstreamId)
      || compareAscii(left.upstreamName, right.upstreamName)
      || compareAscii(left.reason, right.reason)
    )),
    countsBySource: Object.fromEntries(
      Object.keys(catalog.countsBySource).map((sourceId) => [
        sourceId,
        tools.filter((tool) => tool.upstreamId === sourceId).length,
      ]),
    ),
  };
}

async function closeStartupResources(
  upstreams: ReadonlyMap<string, StdioMcpUpstream>,
  journal: GatewayOperationJournal,
  effects: ProviderEffectBroker,
): Promise<void> {
  await Promise.allSettled([...upstreams.values()].map((candidate) => candidate.close()));
  journal.close();
  effects.close();
}

export class GatewayRuntime {
  readonly config: GatewayConfig;
  readonly catalog: CatalogSnapshot;

  private readonly upstreams: ReadonlyMap<string, StdioMcpUpstream>;
  private readonly responseLearnerContexts = new AsyncLocalStorage<Map<string, BoundLearnerTextRedactionContext>>();
  private readonly toolByPublicName: ReadonlyMap<string, CatalogTool>;
  private readonly journal: GatewayOperationJournal;
  private readonly effects: ProviderEffectBroker;
  private readonly resultArtifacts = new ResultArtifactStore();
  private readonly operationFileStages = new Map<string, readonly FileStageBinding[]>();
  /** The asserted fields read before a route-owned write, keyed by its operation id. */
  private readonly dispatchPreImages = new Map<string, Readonly<Record<string, readonly unknown[]>>>();
  /** One unresolved-change sweep at a time; a trigger during a sweep asks for another run. */
  private settleSweep: Promise<{ checked: number; settled_verified: number; settled_failed: number; still_unresolved: number }> | null = null;
  private settleAgain = false;
  private settleNextOptions: { readonly trigger: string; readonly options: { readonly connectionGeneration?: number; readonly limit?: number } } | null = null;
  /** What the last sweep saw for each operation, so an unchanged reading is not checked twice. */
  private readonly settleProgress = new Map<string, { connectionGeneration: number; readbackDigest: string | null }>();
  private readonly fileStages = new FileStageStore({
    onExpire: (_handle, operationId) => {
      if (operationId) this.operationFileStages.delete(operationId);
    },
  });
  private readonly publicationPolicy: PublicationPolicyHealth | undefined;
  private readonly learnerVault: LearnerVault;
  private readonly mcpRuntime: McpRuntimeHealth | undefined;
  private readonly mcpRuntimeError: McpRuntimeManifestError | undefined;
  private readonly artifacts: ArtifactGenerationRegistry;
  private approvalBaseUrl: string | null = null;
  private approvalPresence: BridgeUiApprovalPresence | null = null;
  /**
   * Edit asked for in a conversation, waiting for the person's click on Morrow's review page. The
   * review server turns one on only with Morrow Bridge's signature over that click.
   */
  readonly editAccessReviews = new EditAccessReviews((prepared, options) => this.applyBrowserEditAccess(prepared, options));
  /**
   * Who each learner label on an open review is, keyed by review path, for Morrow Bridge only.
   * An entry ends with its review: when the change is cancelled, or 15 minutes after the review
   * page last showed it, the same lifetime as the page's approval cookie.
   */
  private readonly bridgeReviewLearnerNames = new Map<string, { readonly entry: BridgeUiLearnerNames; readonly expiresAt: number }>();
  private learnerNamesExpiryTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * The requesting assistant for the tool call running on this async stack. One
   * runtime serves every connected assistant, so the identity travels with the
   * call rather than with the runtime.
   */
  private readonly requester = new AsyncLocalStorage<RequestedByIdentity>();
  private readonly gatewayProcessId = `gateway:${randomUUID()}`;
  private readonly blackboardEffectDispatchSecret: string;
  private readonly resultBindingEncryptionKey: Uint8Array | null;

  private constructor(
    config: GatewayConfig,
    upstreams: ReadonlyMap<string, StdioMcpUpstream>,
    catalog: CatalogSnapshot,
    journal: GatewayOperationJournal,
    effects: ProviderEffectBroker,
    publicationPolicy?: PublicationPolicyHealth,
    learnerVault = new LearnerVault(":memory:"),
    artifacts = new ArtifactGenerationRegistry(),
    mcpRuntime?: McpRuntimeHealth,
    blackboardEffectDispatchSecret = randomBytes(32).toString("base64url"),
    resultBindingEncryptionKey?: Uint8Array,
    mcpRuntimeError?: McpRuntimeManifestError,
  ) {
    this.config = config;
    this.upstreams = upstreams;
    this.catalog = catalog;
    this.journal = journal;
    this.effects = effects;
    this.publicationPolicy = publicationPolicy;
    this.learnerVault = learnerVault;
    this.artifacts = artifacts;
    this.mcpRuntime = mcpRuntime;
    this.mcpRuntimeError = mcpRuntimeError;
    this.blackboardEffectDispatchSecret = blackboardEffectDispatchSecret;
    if (resultBindingEncryptionKey && resultBindingEncryptionKey.byteLength !== 32) {
      throw new TypeError("result binding encryption key must contain exactly 32 bytes");
    }
    this.resultBindingEncryptionKey = resultBindingEncryptionKey
      ? Uint8Array.from(resultBindingEncryptionKey) : null;
    this.toolByPublicName = new Map(catalog.tools.map((tool) => [tool.publicName, tool]));
  }

  static async connect(
    config: GatewayConfig,
    options: {
      readonly journalPath?: string;
      readonly mcpRuntime?: McpRuntimeHealth;
      readonly mcpRuntimeError?: McpRuntimeManifestError;
      readonly resultBindingEncryptionKey?: Uint8Array;
      readonly signal?: AbortSignal;
    } = {},
  ): Promise<GatewayRuntime> {
    options.signal?.throwIfAborted();
    assertUniqueCanonicalUpstreamIds(config.upstreams);
    const sourceAttestations = verifyConfiguredSources(config);
    const journalPath = options.journalPath || config.operationJournal.path;
    let memoryCausalSequence = 0;
    const nextCausalSequence = journalPath === ":memory:" ? () => ++memoryCausalSequence : undefined;
    const journal = new GatewayOperationJournal({
      path: journalPath,
      ...(nextCausalSequence ? { nextCausalSequence } : {}),
    });
    let learnerVault: LearnerVault;
    let effects: ProviderEffectBroker;
    try {
      learnerVault = new LearnerVault(
        (options.journalPath || config.operationJournal.path) === ":memory:"
          ? ":memory:"
          : config.privacy.learnerVaultPath,
      );
      effects = new ProviderEffectBroker({
        path: journalPath,
        ...(nextCausalSequence ? { nextCausalSequence } : {}),
      });
    } catch (error) {
      journal.close();
      throw error;
    }
    const upstreams = new Map<string, StdioMcpUpstream>();
    const sources: CatalogSource[] = [];
    const excludedSourceNames = new Set([...config.filters.excludeNames, ...INTERNAL_SOURCE_TOOL_NAMES]);
    const blackboardEffectDispatchSecret = randomBytes(32).toString("base64url");

    try {
      for (const upstreamConfig of [...config.upstreams].sort((left, right) => (
        right.priority - left.priority || compareAscii(left.id, right.id)
      ))) {
        options.signal?.throwIfAborted();
        const attestation = sourceAttestations.get(upstreamConfig.id);
        const upstreamEnvironment = upstreamConfig.kind === "mcp-stdio"
          ? {
              ...upstreamConfig.env,
              ...(upstreamConfig.id === "blackboard-rest" ? {
                MORROW_BLACKBOARD_GATEWAY_INTERNAL: "1",
                MORROW_BLACKBOARD_EFFECT_DISPATCH_SECRET: blackboardEffectDispatchSecret,
              } : {}),
            }
          : undefined;
        const launch = {
          command: upstreamConfig.command,
          args: upstreamConfig.args,
          ...(upstreamConfig.cwd ? { cwd: upstreamConfig.cwd } : {}),
          env: upstreamEnvironment,
        };
        // Windows paths carry backslashes, so the capability matcher compares on
        // one normalized slash direction.
        const internalSourceCapability = upstreamConfig.kind === "mcp-stdio"
          && upstreamConfig.args.some((arg) => /packages\/(?:canvas-connector-mcp|legacy-bridge-mcp)\/dist\/index\.js$/u.test(String(arg).replaceAll("\\", "/")))
          ? randomBytes(32).toString("hex") : undefined;
        const upstream = new StdioMcpUpstream({
          ...(internalSourceCapability ? { internalSourceCapability } : {}),
          id: upstreamConfig.id,
          label: upstreamConfig.label,
          command: launch.command,
          args: launch.args,
          ...(upstreamConfig.kind === "mcp-stdio" && upstreamConfig.cwd
            ? { cwd: upstreamConfig.cwd }
            : {}),
          ...(upstreamConfig.kind === "mcp-stdio" ? { env: upstreamEnvironment } : {}),
          priority: upstreamConfig.priority,
          required: upstreamConfig.required,
          ...(upstreamConfig.attestation?.kind === "local-git"
            && upstreamConfig.attestation.expectedToolCount !== undefined
            ? { expectedToolCount: upstreamConfig.attestation.expectedToolCount }
            : {}),
          ...(upstreamConfig.attestation?.kind === "local-git"
            && upstreamConfig.attestation.expectedCatalogDigest
            ? { expectedCatalogDigest: upstreamConfig.attestation.expectedCatalogDigest }
            : {}),
          ...(attestation ? { sourceAttestation: attestation } : {}),
          ...(upstreamConfig.kind === "mcp-stdio" && upstreamConfig.attestation?.kind === "local-git"
            ? {
                prepareLaunch: (stdioLaunch) => verifyLocalGitStdioLaunch(
                  upstreamConfig.id,
                  upstreamConfig.repository,
                  upstreamConfig.attestation!,
                  stdioLaunch,
                ),
              }
            : {}),
        });
        upstreams.set(upstream.id, upstream);

        try {
          const tools = await upstream.connect({ signal: options.signal });
          sources.push({
            id: upstream.id,
            label: upstream.label,
            priority: upstream.priority,
            ...(upstreamConfig.revision ? { revision: upstreamConfig.revision } : {}),
            tools,
          });
        } catch (error) {
          options.signal?.throwIfAborted();
          if (upstream.required) {
            throw new Error(
              `Required upstream ${upstream.id} failed to connect`,
              { cause: error },
            );
          }
        }
      }
      options.signal?.throwIfAborted();
      const mergedCatalog = mergeCatalog(sources, {
        excludePrefixes: config.filters.excludePrefixes,
        excludeNames: [...excludedSourceNames],
        reservedNames: MORROW_NATIVE_TOOL_NAMES,
      });
      let catalog = mergedCatalog;
      let publicationPolicy: PublicationPolicyHealth | undefined;

      if (config.profile === "public-canvas") {
        const policyPath = config.publicationPolicy.path;
        if (!policyPath) throw new Error("public-canvas profile has no publication policy path");
        const sourceEvidence = [...upstreams.values()].map((upstream) => {
          const health = upstream.health();
          if (!health.connected || !health.catalogDigest) {
            throw new Error(`Publication source ${health.id} lacks a normalized catalog digest`);
          }
          return {
            sourceId: health.id,
            catalogDigest: health.catalogDigest,
            toolCount: health.toolCount,
          };
        });
        const applied = applyPublicationPolicy(
          mergedCatalog,
          readPublicationManifest(policyPath),
          sourceEvidence,
          {
            reservedNames: MORROW_NATIVE_TOOL_NAMES,
            deniedPrefixes: config.filters.excludePrefixes,
          },
        );
        catalog = applied.catalog;
        publicationPolicy = applied.receipt;
      }
      catalog = applyProfileAvailability(catalog, config.profile);

      if (catalog.tools.length > config.maxCatalogTools) {
        throw new Error(
          `Catalog contains ${catalog.tools.length} tools, above maxCatalogTools=${config.maxCatalogTools}`,
        );
      }

      const fromPayload = options.mcpRuntime === undefined && options.mcpRuntimeError === undefined
        ? mcpRuntimeHealthOrErrorFromPayload()
        : {};
      const mcpRuntime = options.mcpRuntime === undefined
        ? fromPayload.health
        : normalizeMcpRuntimeHealth(options.mcpRuntime);
      if (options.mcpRuntime !== undefined && !mcpRuntime) throw new TypeError("MCP runtime health binding is invalid");
      const mcpRuntimeError = options.mcpRuntimeError === undefined
        ? fromPayload.error
        : normalizeMcpRuntimeManifestError(options.mcpRuntimeError);
      if (options.mcpRuntimeError !== undefined && !mcpRuntimeError) throw new TypeError("MCP runtime error binding is invalid");
      options.signal?.throwIfAborted();
      return new GatewayRuntime(
        config,
        upstreams,
        catalog,
        journal,
        effects,
        publicationPolicy,
        learnerVault,
        undefined,
        mcpRuntime,
        blackboardEffectDispatchSecret,
        options.resultBindingEncryptionKey,
        mcpRuntimeError,
      );
    } catch (error) {
      await closeStartupResources(upstreams, journal, effects);
      throw error;
    }
  }

  health(): GatewayHealth {
    const sources = [...this.upstreams.values()].map((upstream) => upstream.health());
    return {
      schema: "morrow.health.v1",
      version: gatewayPackage.version,
      ready: sources.every((source) => (
        !source.required
        || (
          source.connected
          && source.catalogAttested !== false
        )
      )),
      profile: this.config.profile,
      catalogDigest: this.catalog.digest,
      publicToolCount: this.catalog.tools.filter((tool) => !isPrivateSourceTool(tool)).length,
      collisionCount: this.catalog.collisions.length,
      excludedToolCount: this.catalog.excluded.length,
      sources,
      operationJournal: this.journal.health(),
      ...(this.mcpRuntime ? { mcpRuntime: this.mcpRuntime } : {}),
      ...(this.mcpRuntimeError ? { mcpRuntimeError: this.mcpRuntimeError } : {}),
      ...(this.publicationPolicy ? { publicationPolicy: this.publicationPolicy } : {}),
      ...(this.config.runtimeLimitations?.length ? { limitations: [...this.config.runtimeLimitations] } : {}),
    };
  }

  effectHealth(): JsonObject {
    const counts = this.effects.stats();
    return {
      schema: "morrow.effect-broker.health.v1",
      open: true,
      totalOperationCount: counts.totalOperationCount,
      recentOperationCount: Math.min(counts.totalOperationCount, 200),
      recentCoverageComplete: counts.totalOperationCount <= 200,
      unresolvedOperationCount: counts.unresolvedOperationCount,
      appliedOrUnknownCount: counts.appliedOrUnknownCount,
      dispatchingCount: counts.dispatchingCount,
      needsCheckingCount: counts.needsCheckingCount,
    };
  }

  hasActiveWork(): boolean {
    const journal = this.journal.health();
    return journal.unresolvedOperations > 0
      || this.effects.hasActiveOperations();
  }

  searchCatalog(input: CatalogSearchInput = {}): CatalogSearchResult {
    const query = input.query?.trim().toLowerCase() ?? "";
    const source = input.source?.trim().toLowerCase() ?? "";
    const offset = Math.max(0, input.offset ?? 0);
    const limit = Math.max(1, Math.min(input.limit ?? 50, 100));
    const matches = this.catalog.tools.filter((tool) => {
      if (isPrivateSourceTool(tool)) return false;
      if (source && tool.upstreamId !== source) return false;
      if (!query) return true;
      return [tool.publicName, tool.upstreamName, tool.title, tool.description]
        .filter((value): value is string => typeof value === "string")
        .some((value) => value.toLowerCase().includes(query));
    });
    const page = matches.slice(offset, offset + limit);
    const nextOffset = offset + page.length < matches.length
      ? offset + page.length
      : null;

    return {
      schema: "morrow.catalog.search.v1",
      catalogDigest: this.catalog.digest,
      totalMatches: matches.length,
      offset,
      returned: page.length,
      nextOffset,
      tools: page.map(projectCatalogTool),
      collisionCount: this.catalog.collisions.length,
      collisions: this.catalog.collisions.slice(0, 50),
      excludedCount: this.catalog.excluded.length,
    };
  }

  capabilityGet(name: string): JsonObject {
    const mapping = this.toolByPublicName.get(name.trim());
    const capability = mapping?.capability;
    if (!capability || (mapping && isPrivateSourceTool(mapping))) {
      const unavailableReason = mapping ? null : this.capabilityUnavailableReason(name);
      return unavailableReason === null
        ? {
          schema: "morrow.problem.v1",
          code: "capability_not_found",
          profile: this.config.profile,
        }
        : {
          schema: "morrow.problem.v1",
          code: "capability_unavailable",
          profile: this.config.profile,
          capability: name.trim(),
          reason: unavailableReason,
        };
    }
    return {
      schema: "morrow.capability-get.v1",
      profile: this.config.profile,
      descriptor: capability,
    };
  }

  /**
   * A source tool this profile holds is a known capability with a fixed
   * reason, not an unknown name. The reason is read from the sealed catalog,
   * never from a caller, so it is safe to return.
   */
  capabilityUnavailableReason(name: string): string | null {
    const requested = name.trim();
    if (PRIVATE_SOURCE_TOOL_NAMES.has(requested)) return null;
    const held = this.catalog.excluded.filter((tool) => (
      tool.reason === "profile_unavailable" && tool.upstreamName === requested
    ));
    if (held.length !== 1) return null;
    return typeof held[0]!.detail === "string" && held[0]!.detail.length > 0
      ? held[0]!.detail.slice(0, 500)
      : `Unavailable in the ${this.config.profile} profile.`;
  }

  /**
   * A Bridge build can offer an Edit action this gateway does not run: an older
   * Bridge that predates a hold, or a newer one that names an action missing
   * from this catalog. The gateway is the side that must invoke a granted
   * action, so its catalog decides whether that action can be granted.
   * Curated categories carry their own rules and are not named here.
   */
  browserEditCategoryUnavailableReason(provider: unknown, categoryId: string): string | null {
    const match = /^action:(canvas|moodle):([A-Za-z0-9_.-]{1,128})$/u.exec(categoryId);
    if (!match) return null;
    if (match[1] !== provider) return "This Edit action belongs to a different course provider.";
    const toolName = match[2]!;
    if (PRIVATE_SOURCE_TOOL_NAMES.has(toolName)) return null;
    const mapping = this.toolByPublicName.get(toolName);
    if (mapping && !isPrivateSourceTool(mapping) && mapping.capability?.provider === provider) return null;
    return this.capabilityUnavailableReason(toolName)
      ?? "This Morrow runtime has no capability for this Edit action.";
  }

  profileStatus(): JsonObject {
    const profile = this.config.profile;
    const supported = this.catalog.tools.filter((tool) => (
      !isPrivateSourceTool(tool) && tool.capability?.profiles[profile]?.state === "supported"
    ));
    const unavailable = this.catalog.excluded.filter((tool) => tool.reason === "profile_unavailable");
    return {
      schema: "morrow.profile-status.v1",
      profile,
      authorityDigest: sha256Json({
        profile,
        catalogDigest: this.catalog.digest,
        supported: supported.map((tool) => tool.publicName),
      }),
      supportedToolCount: supported.length,
      unavailableToolCount: unavailable.length,
      unavailable,
    };
  }

  operationGet(operationId: string): JsonObject {
    if (operationId.startsWith("op:")) {
      return effectOperationProjection(this.effects.get(operationId));
    }
    return operationRecordProjection(this.journal.get(operationId));
  }

  async operationReviewContext(
    operationId: string,
    cache?: ApprovalReviewReadCache,
  ): Promise<ApprovalReviewContext> {
    try {
      const operation = this.effects.get(operationId);
      const context = await resolveApprovalReviewContext({
        operation,
        tools: this.catalog.tools,
        ...(cache ? { cache } : {}),
        read: async (publicName, args, signal) => {
          const raw = await this.callSourceOwned(publicName, args, { signal });
          const mapping = this.toolByPublicName.get(publicName);
          // The private submission read carries a Canvas user id; the review names its learner token.
          const result = publicName === "canvas_get_single_submission_courses" && mapping
            ? await this.publicSourceResult(mapping, args, raw, { signal })
            : raw;
          return this.resolveResultArtifact(result);
        },
      });
      const learnerNames = await this.reviewLearnerNames(operation, context).catch(() => null);
      return learnerNames ? { ...context, learnerNames } : context;
    } catch {
      // A review that could not be resolved names nothing, and a page that names
      // nothing approves nothing.
      return { targets: [], unnamed: true };
    }
  }

  /**
   * The student behind each learner label a reviewed change names, read from the
   * learner vault in the change's current course scope. The review server hands
   * it on only to Morrow Bridge, which shows it in the educator's review tab; the
   * server itself shows labels only. A label that does not resolve leaves the
   * whole change without names, so the Bridge never shows a partial guess.
   */
  private async reviewLearnerNames(
    operation: EffectOperationRecord,
    context: ApprovalReviewContext,
  ): Promise<Record<string, string> | null> {
    const labels = [...new Set(JSON.stringify([operation.plan, context]).match(/\bStudent A[1-9][0-9]*\b/gu) ?? [])];
    const mapping = this.toolByPublicName.get(operation.publicToolName);
    if (!labels.length || !operation.sourceBindingId || !mapping || !isCanvasConnector(mapping)) return null;
    const args = isJsonObject(operation.plan.arguments) ? operation.plan.arguments : {};
    const request = { ...args, _morrow: { source_binding_id: operation.sourceBindingId } };
    const binding = await this.verifiedBrowserBindingBySource(mapping, request);
    const courseId = this.requestCourseId(args) ?? this.exactString(binding.courseId, 160);
    if (!courseId || binding.courseId !== courseId) return null;
    const scope = binding.provider === "moodle"
      ? this.moodleBindingScope(binding, operation.sourceBindingId, courseId)
      : this.canvasBindingScope(binding, operation.sourceBindingId, courseId);
    if (!scope) return null;
    const names: Record<string, string> = {};
    for (const label of labels) {
      const name = this.learnerVault.resolve(scope, label).name;
      if (!name) return null;
      names[label] = name;
    }
    return names;
  }

  operationsRecent(input: RecentOperationsInput = {}): JsonObject {
    const operations = this.journal.list({
      ...(input.source ? { sourceId: input.source } : {}),
      ...(input.tool ? { publicToolName: input.tool } : {}),
      ...(input.state ? { state: input.state } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
    }).map(operationRecordProjection);
    return {
      schema: "morrow.gateway-operations.list.v1",
      returned: operations.length,
      operations,
    };
  }

  /** Runs one tool call with the identity of the assistant that asked for it. */
  runAsRequester<T>(identity: RequestedByIdentity | undefined, body: () => T): T {
    return identity ? this.requester.run(identity, body) : body();
  }

  /** The assistant that asked for the call now running, when one is known. */
  get requestedBy(): RequestedByIdentity | undefined {
    return this.requester.getStore();
  }

  operationList(limit = 50, cursor?: string): JsonObject {
    const page = this.effects.listPage({ limit, ...(cursor !== undefined ? { cursor } : {}) });
    const counts = this.effects.stats();
    const operations = page.operations.map(effectOperationProjection);
    return {
      schema: "morrow.operations.list.v1",
      returned: operations.length,
      total: counts.totalOperationCount,
      unresolved: counts.unresolvedOperationCount,
      hasMore: page.hasMore,
      nextCursor: page.nextCursor,
      operations,
    };
  }

  approvalUrl(operationId: string): string | null {
    return this.approvalBaseUrl ? `${this.approvalBaseUrl}/operations/${encodeURIComponent(operationId)}` : null;
  }

  setApprovalBaseUrl(baseUrl: string): void {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1") {
      throw new TypeError("approval service must use the loopback address");
    }
    this.approvalBaseUrl = parsed.origin;
  }

  /**
   * The key Morrow Bridge uses to sign a person's approval click. It travels only inside
   * `morrow_browser_ui_state` to the paired Bridge, never in a tool result or review URL.
   */
  setApprovalPresence(presence: BridgeUiApprovalPresence): void {
    if (!this.approvalBaseUrl || presence.origin !== this.approvalBaseUrl) {
      throw new TypeError("approval key must belong to the approval service");
    }
    this.approvalPresence = normalizeBridgeUiState({ reviews: [], presence }).presence ?? null;
  }

  /** A review page opened: send the approval key to Morrow Bridge again, with the current reviews. */
  announceApprovalPresence(): void {
    this.pushBrowserUiState();
  }

  /**
   * Keeps who each learner label on one review is and sends it to the paired Morrow Bridge, the
   * only place it goes. Null forgets the review. A path or map the Bridge would refuse is dropped.
   */
  setReviewLearnerNames(reviewPath: string, names: Readonly<Record<string, string>> | null): void {
    if (!names) {
      if (this.bridgeReviewLearnerNames.delete(reviewPath)) this.pushBrowserUiState();
      return;
    }
    let entry: BridgeUiLearnerNames | undefined;
    try {
      entry = normalizeBridgeUiState({ reviews: [], learnerNames: [{ path: reviewPath, names }] }).learnerNames?.[0];
    } catch {
      return;
    }
    if (!entry) return;
    this.bridgeReviewLearnerNames.delete(reviewPath);
    this.bridgeReviewLearnerNames.set(reviewPath, { entry, expiresAt: Date.now() + REVIEW_LEARNER_NAMES_LIFETIME_MS });
    for (const path of this.bridgeReviewLearnerNames.keys()) {
      if (this.bridgeReviewLearnerNames.size <= MAX_BRIDGE_UI_LEARNER_NAME_REVIEWS) break;
      this.bridgeReviewLearnerNames.delete(path);
    }
    this.pushBrowserUiState();
    this.scheduleLearnerNamesExpiry();
  }

  /**
   * Tells the Bridge when a review's names end, even when nothing else would push a new state
   * then. Each push leaves out the names that have ended.
   */
  private scheduleLearnerNamesExpiry(): void {
    if (this.learnerNamesExpiryTimer) clearTimeout(this.learnerNamesExpiryTimer);
    this.learnerNamesExpiryTimer = null;
    const next = Math.min(...[...this.bridgeReviewLearnerNames.values()].map(({ expiresAt }) => expiresAt));
    if (!Number.isFinite(next)) return;
    this.learnerNamesExpiryTimer = setTimeout(() => {
      this.learnerNamesExpiryTimer = null;
      this.pushBrowserUiState();
      this.scheduleLearnerNamesExpiry();
    }, Math.max(0, next - Date.now()));
    this.learnerNamesExpiryTimer.unref?.();
  }

  private currentReviewLearnerNames(): readonly BridgeUiLearnerNames[] {
    const now = Date.now();
    for (const [path, { expiresAt }] of this.bridgeReviewLearnerNames) {
      if (expiresAt <= now) this.bridgeReviewLearnerNames.delete(path);
    }
    return [...this.bridgeReviewLearnerNames.values()].map(({ entry }) => entry);
  }

  approveOperation(operationId: string): JsonObject {
    const approved = this.effects.approve(operationId);
    this.noteEffectState(approved);
    return effectOperationProjection(approved);
  }

  approveOperations(operationIds: readonly string[]): readonly JsonObject[] {
    const approved = this.effects.approveAll(operationIds);
    for (const operation of approved) this.noteEffectState(operation);
    return approved.map(effectOperationProjection);
  }

  cancelOperation(operationId: string): JsonObject {
    const cancelled = this.effects.cancel(operationId);
    this.noteEffectState(cancelled);
    this.discardOperationFileStages(operationId);
    return effectOperationProjection(cancelled);
  }

  private discardOperationFileStages(operationId: string): void {
    const stages = this.operationFileStages.get(operationId);
    for (const stage of stages || []) this.fileStages.discard(stage.handle);
    this.operationFileStages.delete(operationId);
  }

  private settleCancelledDispatch(operationId: string): JsonObject {
    this.discardOperationFileStages(operationId);
    return this.effectResult(this.effects.settleCancelledBeforeSend(operationId), "cancelled_before_dispatch");
  }

  registerEffectBatch(batchId: string): "active" | "revoked" {
    return this.effects.registerBatch(batchId);
  }

  bindEffectBatchOperation(batchId: string, childId: string, operationId: string): EffectOperationRecord {
    return this.effects.bindBatchOperation(batchId, childId, operationId).operation;
  }

  revokeEffectBatch(batchId: string, reason: string): EffectBatchRevocation {
    return this.effects.revokeBatch(batchId, reason);
  }

  private async currentMoodleStagedFileScope(
    mapping: CatalogTool,
    sourceBindingId: string,
    courseId: number,
    signal?: AbortSignal,
  ): Promise<FileStageScope> {
    const capability = moodleStagedFileCapabilityForMapping(mapping);
    if (!capability) throw new Error("The Moodle staged-file capability is unavailable or ambiguous.");
    const source = this.browserBindingsTool(mapping);
    if (!source) throw new Error("The Moodle browser connection is unavailable or ambiguous.");
    const response = await this.callSourceOwned(source.publicName, {}, { signal });
    const bindings = browserBindingContent(response).filter((entry) => entry.sourceBindingId === sourceBindingId);
    if (bindings.length !== 1) throw new Error("The selected Moodle course connection is unavailable or ambiguous.");
    return moodleStagedFileScope(bindings[0]!, sourceBindingId, courseId, capability);
  }

  private async currentCanvasFileScope(
    mapping: CatalogTool,
    sourceBindingId: string,
    courseId: string,
    contentType: string,
    signal?: AbortSignal,
  ): Promise<FileStageScope> {
    const source = this.browserBindingsTool(mapping);
    if (!source) throw new Error("The Canvas browser connection is unavailable or ambiguous.");
    const response = await this.callSourceOwned(source.publicName, {}, { signal });
    const bindings = browserBindingContent(response).filter((entry) => entry.sourceBindingId === sourceBindingId);
    if (bindings.length !== 1) throw new Error("The selected Canvas course connection is unavailable or ambiguous.");
    return canvasFileScope(bindings[0]!, sourceBindingId, courseId, contentType);
  }

  private async currentCanvasBindingCourseId(mapping: CatalogTool, sourceBindingId: string, signal?: AbortSignal): Promise<string> {
    const source = this.browserBindingsTool(mapping);
    if (!source) throw new Error("The Canvas browser connection is unavailable or ambiguous.");
    const response = await this.callSourceOwned(source.publicName, {}, { signal });
    const bindings = browserBindingContent(response).filter((entry) => entry.sourceBindingId === sourceBindingId);
    const courseId = bindings.length === 1 ? exactDecimalId(bindings[0]!.courseId) : null;
    if (!courseId) throw new Error("The selected Canvas course connection is unavailable or ambiguous.");
    return courseId;
  }

  /**
   * The upload route must be one Morrow's reviewed transfer carries, and the ids must name exactly
   * its path. A learner label stands in for a person's id and
   * is resolved at dispatch.
   */
  private assertCanvasReviewedUploadRoute(uploadTool: string, uploadArguments: Readonly<Record<string, string>>): void {
    const structural = Object.fromEntries(Object.entries(uploadArguments).map(([name, value]) => [name, /^Student /.test(value) ? "1" : value]));
    if (!canvasReviewedUploadPath(canvasReviewedUploadRoute(uploadTool), structural)) {
      throw new Error("Name one Canvas upload route and the exact ids its path needs.");
    }
  }

  private async currentCanvasNewQuizHotSpotScope(
    mapping: CatalogTool,
    sourceBindingId: string,
    courseId: string,
    contentType: string,
    signal?: AbortSignal,
  ): Promise<FileStageScope> {
    const source = this.browserBindingsTool(mapping);
    if (!source) throw new Error("The Canvas browser connection is unavailable or ambiguous.");
    const response = await this.callSourceOwned(source.publicName, {}, { signal });
    const bindings = browserBindingContent(response).filter((entry) => entry.sourceBindingId === sourceBindingId);
    if (bindings.length !== 1) throw new Error("The selected Canvas course connection is unavailable or ambiguous.");
    return canvasNewQuizHotSpotScope(bindings[0]!, sourceBindingId, courseId, contentType);
  }

  private resourceFileEffectScope(scope: FileStageScope): EffectBindingScope {
    return {
      provider: scope.provider,
      sourceBindingId: scope.sourceBindingId,
      origin: scope.origin,
      siteUrl: scope.siteUrl,
      principalFingerprint: scope.principalFingerprint,
      sessionGeneration: scope.sessionGeneration,
    };
  }

  async planMoodleStagedFile(
    value: unknown,
    kind: MoodleStagedFileKind,
    options: { readonly signal?: AbortSignal; readonly workspaceRoot?: string } = {},
  ): Promise<JsonObject> {
    const capability = moodleStagedFileCapability(kind);
    const stageHandles: string[] = [];
    let operation: EffectOperationRecord | undefined;
    try {
      const parsed = capability.planMode === "create"
        ? moodleResourceFileInputSchema.parse(value)
        : capability.planMode === "folder_add"
          ? moodleFolderFilesInputSchema.parse(value)
          : moodleResourceFileReplacementInputSchema.parse(value);
      const input = parsed as {
        source_binding_id: string; course_id: number; section_id?: number; module_id?: number; name?: string;
        file_path?: string; file_paths?: string[]; folder_path?: string;
      };
      options.signal?.throwIfAborted();
      const matches = this.catalog.tools.filter((entry) => moodleStagedFileCapabilityForMapping(entry)?.kind === kind);
      if (matches.length !== 1) throw new Error(`The Moodle ${capability.noun} file capability is unavailable or ambiguous.`);
      const mapping = matches[0]!;
      const reads = this.catalog.tools.filter((entry) => entry.upstreamId === mapping.upstreamId
        && entry.upstreamName === capability.preparationReadToolName && entry.annotations?.readOnlyHint === true);
      if (reads.length !== 1) throw new Error(`The Moodle ${capability.noun} preparation read is unavailable or ambiguous.`);
      const scope = await this.currentMoodleStagedFileScope(mapping, input.source_binding_id, input.course_id, options.signal);
      const preparationArguments: JsonObject = capability.planMode === "create"
        ? { course_id: input.course_id, section_id: input.section_id, _morrow: { source_binding_id: input.source_binding_id } }
        : { course_id: input.course_id, module_id: input.module_id, _morrow: { source_binding_id: input.source_binding_id } };
      const preparation = this.resolveResultArtifact(await this.callSourceOwned(reads[0]!.publicName, preparationArguments, options));
      const envelope = isJsonObject(preparation.structuredContent) ? preparation.structuredContent : {};
      const result = isJsonObject(envelope.result) ? envelope.result : {};
      const data = isJsonObject(result.data) ? result.data : {};
      const exactTarget = capability.planMode === "create"
        ? data.course_id === input.course_id && data.section_id === input.section_id
        : data.course_id === input.course_id && data.module_id === input.module_id;
      if (preparation.isError === true || envelope.schema !== "morrow.canvas-connector.result.v1" || envelope.provider !== "moodle"
        || envelope.ok !== true || result.ok !== true || result.sent !== true || !exactTarget
        || typeof result.snapshot_digest !== "string" || !/^[a-f0-9]{64}$/.test(result.snapshot_digest)) {
        throw new Error(`Moodle did not return the exact current ${capability.noun} state.`);
      }
      const freshScope = await this.currentMoodleStagedFileScope(mapping, input.source_binding_id, input.course_id, options.signal);
      if (sha256Json(scope) !== sha256Json(freshScope)) throw new Error("The Moodle course connection changed during preparation.");
      if (typeof options.workspaceRoot !== "string" || !options.workspaceRoot) {
        throw new Error("A trusted assistant workspace is unavailable for this session.");
      }
      const paths = capability.planMode === "folder_add" ? input.file_paths! : [input.file_path!];
      const locals: Array<{ filename: string; bytes: Buffer }> = [];
      let stages: Array<{ handle: string; manifest: { filename: string; sizeBytes: number; sha256: string } }> = [];
      try {
        for (const path of paths) locals.push(await readWorkspaceFile(path, options.workspaceRoot));
        if (new Set(locals.map((local) => local.filename)).size !== locals.length) {
          throw new Error("Each reviewed Moodle Folder file must have a different file name.");
        }
        if (locals.reduce((total, local) => total + local.bytes.byteLength, 0) > MAX_STAGED_FILE_BYTES) {
          throw new Error("The reviewed Moodle Folder files together must be at most 1 MiB.");
        }
        if ((kind === "scorm" || kind === "scorm_replacement") && !/\.zip$/i.test(locals[0]!.filename)) {
          throw new Error("A SCORM package file name must end in .zip.");
        }
        if ((kind === "h5p" || kind === "h5p_replacement") && !/\.h5p$/i.test(locals[0]!.filename)) {
          throw new Error("An H5P package file name must end in .h5p.");
        }
        options.signal?.throwIfAborted();
        for (const local of locals) {
          const stage = this.fileStages.stage({
            ...local,
            scope,
            expiresAt: Date.now() + RESOURCE_FILE_APPROVAL_TTL_MS + 1_000,
          });
          stages.push(stage);
          stageHandles.push(stage.handle);
        }
      } finally {
        for (const local of locals) local.bytes.fill(0);
      }
      const request: JsonObject = capability.planMode === "create"
        ? {
            course_id: input.course_id, section_id: input.section_id, name: input.name,
            filename: stages[0]!.manifest.filename, size_bytes: stages[0]!.manifest.sizeBytes, sha256: stages[0]!.manifest.sha256,
            expected_digest: result.snapshot_digest, _morrow: { source_binding_id: input.source_binding_id },
          }
        : capability.planMode === "folder_add"
          ? {
              course_id: input.course_id, module_id: input.module_id, folder_path: input.folder_path,
              files: stages.map((stage) => ({ filename: stage.manifest.filename, size_bytes: stage.manifest.sizeBytes, sha256: stage.manifest.sha256 })),
              expected_digest: result.snapshot_digest, _morrow: { source_binding_id: input.source_binding_id },
            }
          : {
              course_id: input.course_id, module_id: input.module_id,
              filename: stages[0]!.manifest.filename, size_bytes: stages[0]!.manifest.sizeBytes, sha256: stages[0]!.manifest.sha256,
              expected_digest: result.snapshot_digest, _morrow: { source_binding_id: input.source_binding_id },
            };
      operation = this.planEffect(mapping, {
        request,
        readback: connectorReadback(mapping, request),
        approvalTtlMs: RESOURCE_FILE_APPROVAL_TTL_MS,
      }, REVIEW_AUTHORIZATION, undefined, this.resourceFileEffectScope(scope));
      const bound = stages.map((stage): FileStageBinding => ({ handle: stage.handle, manifest: stage.manifest, scope, operationId: operation!.operationId }));
      for (const entry of bound) this.fileStages.bind(entry);
      this.operationFileStages.set(operation.operationId, bound);
      return this.effectResult(operation, "planned");
    } catch (error) {
      for (const handle of stageHandles) this.fileStages.discard(handle);
      if (operation) {
        this.operationFileStages.delete(operation.operationId);
        this.effects.cancel(operation.operationId);
      }
      return this.planOperationRejected(capability.publicPlanToolName, error);
    }
  }

  async planMoodleResourceFile(
    value: unknown,
    options: { readonly signal?: AbortSignal; readonly workspaceRoot?: string } = {},
  ): Promise<JsonObject> {
    return await this.planMoodleStagedFile(value, "resource", options);
  }

  async planMoodleFolderFile(
    value: unknown,
    options: { readonly signal?: AbortSignal; readonly workspaceRoot?: string } = {},
  ): Promise<JsonObject> {
    return await this.planMoodleStagedFile(value, "folder", options);
  }

  async planMoodleImscpPackage(
    value: unknown,
    options: { readonly signal?: AbortSignal; readonly workspaceRoot?: string } = {},
  ): Promise<JsonObject> {
    return await this.planMoodleStagedFile(value, "imscp", options);
  }

  async planMoodleScormPackage(
    value: unknown,
    options: { readonly signal?: AbortSignal; readonly workspaceRoot?: string } = {},
  ): Promise<JsonObject> {
    return await this.planMoodleStagedFile(value, "scorm", options);
  }

  async planCanvasCourseFileUpload(
    value: unknown,
    options: { readonly signal?: AbortSignal; readonly workspaceRoot?: string } = {},
  ): Promise<JsonObject> {
    let stageHandle: string | undefined;
    let operation: EffectOperationRecord | undefined;
    try {
      const input = canvasCourseFileUploadInputSchema.parse(value);
      options.signal?.throwIfAborted();
      const matches = this.catalog.tools.filter(isCanvasCourseFileTransfer);
      if (matches.length !== 1) throw new Error("The Canvas file-transfer capability is unavailable or ambiguous.");
      const mapping = matches[0]!;
      if (typeof options.workspaceRoot !== "string" || !options.workspaceRoot) {
        throw new Error("A trusted assistant workspace is unavailable for this session.");
      }
      const local = await readWorkspaceMaterial(input.material_path, options.workspaceRoot);
      const contentType = contentTypeForCanvasFile(local.filename);
      const uploadTool = input.upload_tool ?? CANVAS_FOLDER_UPLOAD_TOOL;
      const uploadArguments: Record<string, string> = input.upload_arguments ?? { folder_id: input.folder_id! };
      this.assertCanvasReviewedUploadRoute(uploadTool, uploadArguments);
      // The transfer is made through one connection, and a course the route names must be its course.
      const courseId = input.course_id ?? await this.currentCanvasBindingCourseId(mapping, input.source_binding_id, options.signal);
      if (uploadArguments.course_id !== undefined && uploadArguments.course_id !== courseId) {
        throw new Error("This Canvas upload names a course other than the selected course connection.");
      }
      const scope = await this.currentCanvasFileScope(mapping, input.source_binding_id, courseId, contentType, options.signal);
      let stage;
      try {
        options.signal?.throwIfAborted();
        stage = this.fileStages.stage({
          ...local,
          scope,
          expiresAt: Date.now() + CANVAS_FILE_APPROVAL_TTL_MS + 1_000,
        });
      } finally {
        local.bytes.fill(0);
      }
      stageHandle = stage.handle;
      const freshScope = await this.currentCanvasFileScope(mapping, input.source_binding_id, courseId, contentType, options.signal);
      if (sha256Json(scope) !== sha256Json(freshScope)) throw new Error("The Canvas course connection changed during preparation.");
      const request: JsonObject = {
        course_id: courseId,
        upload_tool: uploadTool,
        upload_arguments: uploadArguments,
        filename: stage.manifest.filename,
        size_bytes: stage.manifest.sizeBytes,
        sha256: stage.manifest.sha256,
        content_type: contentType,
        _morrow: { source_binding_id: input.source_binding_id },
      };
      operation = this.planEffect(mapping, {
        request,
        readback: connectorReadback(mapping, request),
        approvalTtlMs: CANVAS_FILE_APPROVAL_TTL_MS,
      }, REVIEW_AUTHORIZATION, undefined, this.resourceFileEffectScope(scope));
      const bound: FileStageBinding = { handle: stage.handle, manifest: stage.manifest, scope, operationId: operation.operationId };
      this.fileStages.bind(bound);
      this.operationFileStages.set(operation.operationId, [bound]);
      return this.effectResult(operation, "planned");
    } catch (error) {
      if (stageHandle) this.fileStages.discard(stageHandle);
      if (operation) this.effects.cancel(operation.operationId);
      return this.planOperationRejected("morrow_plan_canvas_file_upload", error);
    }
  }

  /**
   * One reviewed New Quizzes Hot Spot question, with its image.
   *
   * Canvas documents the create as three requests that only work in order: read
   * one signed media upload URL, PUT the exact image bytes to it, then create
   * the item with that same URL with its query string removed. Nothing here
   * sends any of them. This plan reads the course, the quiz, and the complete
   * saved question list, checks the question the same way every other create is
   * checked, stages the image bytes privately, and freezes the whole target: the
   * course, the assignment, the signed-in principal, the session generation, the
   * catalog digest, the saved question list, and the exact reviewed question.
   * The bytes stay in the local stage, out of the plan and out of the operation
   * record, until one person approves this exact operation.
   */
  async planCanvasNewQuizHotSpotCreate(
    value: NewQuizItemCreateInput,
    options: { readonly signal?: AbortSignal; readonly workspaceRoot?: string } = {},
  ): Promise<JsonObject> {
    let stageHandle: string | undefined;
    let operation: EffectOperationRecord | undefined;
    try {
      const matches = this.catalog.tools.filter(isCanvasNewQuizHotSpotTransfer);
      if (matches.length !== 1) throw new Error("The Canvas Hot Spot capability is unavailable or ambiguous.");
      const mapping = matches[0]!;
      if (typeof options.workspaceRoot !== "string" || !options.workspaceRoot) {
        throw new Error("A trusted assistant workspace is unavailable for this session.");
      }
      options.signal?.throwIfAborted();
      const prepared = await prepareNewQuizHotSpotCreate(this, value, options.signal || AbortSignal.timeout(60_000));
      const item = exactHotSpotTemplate(prepared.item);
      if (!item) throw new Error("A reviewed Hot Spot question must not carry its own image URL.");
      const contentType = canvasNewQuizHotSpotContentType(prepared.input.material_path);
      const local = await readWorkspaceMaterial(prepared.input.material_path, options.workspaceRoot);
      const scope = await this.currentCanvasNewQuizHotSpotScope(
        mapping, prepared.input.source_binding_id, prepared.input.course_id, contentType, options.signal,
      );
      let stage;
      try {
        assertHotSpotImageBytes(local.bytes, contentType);
        options.signal?.throwIfAborted();
        stage = this.fileStages.stage({
          ...local,
          scope,
          expiresAt: Date.now() + CANVAS_NEW_QUIZ_HOT_SPOT_APPROVAL_TTL_MS + 1_000,
        });
      } finally {
        local.bytes.fill(0);
      }
      stageHandle = stage.handle;
      const freshScope = await this.currentCanvasNewQuizHotSpotScope(
        mapping, prepared.input.source_binding_id, prepared.input.course_id, contentType, options.signal,
      );
      if (sha256Json(scope) !== sha256Json(freshScope)) throw new Error("The Canvas course connection changed during preparation.");
      const request: JsonObject = {
        course_id: prepared.input.course_id,
        assignment_id: prepared.input.quiz_id,
        item,
        before_items_sha256: prepared.beforeItemsSha256,
        payload_sha256: sha256Json(item),
        filename: stage.manifest.filename,
        size_bytes: stage.manifest.sizeBytes,
        sha256: stage.manifest.sha256,
        content_type: contentType,
        _morrow: { source_binding_id: prepared.input.source_binding_id },
      };
      const { _morrow: _routing, ...frozen } = request;
      canvasNewQuizHotSpotRequestSchema.parse(frozen);
      operation = this.planEffect(mapping, {
        request,
        readback: connectorReadback(mapping, request),
        approvalTtlMs: CANVAS_NEW_QUIZ_HOT_SPOT_APPROVAL_TTL_MS,
      }, REVIEW_AUTHORIZATION, undefined, this.resourceFileEffectScope(scope));
      const bound: FileStageBinding = { handle: stage.handle, manifest: stage.manifest, scope, operationId: operation.operationId };
      this.fileStages.bind(bound);
      this.operationFileStages.set(operation.operationId, [bound]);
      return this.effectResult(operation, "planned");
    } catch (error) {
      if (stageHandle) this.fileStages.discard(stageHandle);
      if (operation) this.effects.cancel(operation.operationId);
      return this.planOperationRejected("morrow_plan_new_quiz_item_create", error);
    }
  }

  async planCanvasConversation(
    value: unknown,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    try {
      const input = canvasConversationInputSchema.parse(value);
      options.signal?.throwIfAborted();
      const matches = this.catalog.tools.filter(isCanvasConversationTransfer);
      if (matches.length !== 1) throw new Error("The Canvas Inbox capability is unavailable or ambiguous.");
      const mapping = matches[0]!;
      const request: JsonObject = {
        course_id: input.course_id,
        _morrow: {
          source_binding_id: input.source_binding_id,
          canvas_conversation: canvasConversationPlan(input),
        },
      };
      const current = await this.currentEffectAuthority(mapping, request);
      return this.effectResult(this.planEffect(mapping, {
        request,
        readback: connectorReadback(mapping, request),
      }, current.authorization, undefined, current.bindingScope, current.canvasPageId, current.targetIdentityUnresolved), "planned");
    } catch (error) {
      return this.planOperationRejected("morrow_plan_canvas_conversation", error);
    }
  }

  /**
   * The Blackboard effect binding scope, held to the same shape as a browser
   * course connection: one exact site, connection, account fingerprint, and a
   * session generation of 1 or more. The Blackboard source counts that
   * generation from its own durable record of the account and credential it
   * acts as, so a rotated secret or a repointed integration account raises it.
   * The generation frozen here travels with the reserved change and the source
   * refuses to dispatch it under any other session.
   */
  private blackboardEffectScope(value: unknown, input: { source_binding_id: string }): EffectBindingScope {
    const sessionGeneration = isJsonObject(value) ? value.sessionGeneration : undefined;
    if (!isJsonObject(value)
      || value.provider !== "blackboard"
      || value.sourceBindingId !== input.source_binding_id
      || typeof value.origin !== "string"
      || typeof value.principalFingerprint !== "string"
      || !/^[0-9a-f]{64}$/.test(value.principalFingerprint)
      || !Number.isSafeInteger(sessionGeneration) || Number(sessionGeneration) < 1) {
      throw new Error("Blackboard did not return the exact selected effect scope.");
    }
    let origin: URL;
    try { origin = new URL(value.origin); } catch { throw new Error("Blackboard did not return the exact selected effect scope."); }
    if (origin.protocol !== "https:" || origin.origin !== value.origin || origin.username || origin.password || origin.search || origin.hash) {
      throw new Error("Blackboard did not return the exact selected effect scope.");
    }
    return {
      provider: "blackboard",
      sourceBindingId: input.source_binding_id,
      origin: value.origin,
      principalFingerprint: value.principalFingerprint,
      sessionGeneration: Number(sessionGeneration),
    };
  }

  async planBlackboardContentPatch(
    value: unknown,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    try {
      const input = blackboardContentPatchInputSchema.parse(value);
      options.signal?.throwIfAborted();
      const planMappings = this.catalog.tools.filter(isBlackboardContentPatchPlan);
      const applyMappings = this.catalog.tools.filter(isBlackboardContentPatchApply);
      const verifyMappings = this.catalog.tools.filter(isBlackboardContentPatchVerify);
      if (planMappings.length !== 1 || applyMappings.length !== 1 || verifyMappings.length !== 1
        || planMappings[0]!.upstreamId !== applyMappings[0]!.upstreamId
        || planMappings[0]!.upstreamId !== verifyMappings[0]!.upstreamId) {
        throw new Error("The configured Blackboard content-update route is unavailable or ambiguous.");
      }
      const sourcePlanResult = this.resolveResultArtifact(await this.callSourceOwned(planMappings[0]!.publicName, input, options));
      const sourcePlan = isJsonObject(sourcePlanResult.structuredContent) ? sourcePlanResult.structuredContent : null;
      if (sourcePlanResult.isError === true || !sourcePlan
        || sourcePlan.schema !== "morrow.blackboard.content-patch.plan.v1"
        || sourcePlan.ok !== true
        || sourcePlan.tenantId !== input.tenant_id
        || sourcePlan.sourceBindingId !== input.source_binding_id
        || sourcePlan.courseId !== input.course_id
        || sourcePlan.contentId !== input.content_id
        || typeof sourcePlan.planDigest !== "string" || !/^[0-9a-f]{64}$/.test(sourcePlan.planDigest)
        || typeof sourcePlan.beforeDigest !== "string" || !/^[0-9a-f]{64}$/.test(sourcePlan.beforeDigest)
        || !isJsonObject(sourcePlan.patch)
        || sha256Json(sourcePlan.patch) !== sha256Json(input.patch)
        || !isJsonObject(sourcePlan.effect_scope)) {
        throw new Error("Blackboard did not return the exact reviewed content-update plan.");
      }
      const bindingScope = this.blackboardEffectScope(sourcePlan.effect_scope, input);
      const request: JsonObject = {
        tenant_id: input.tenant_id,
        source_binding_id: input.source_binding_id,
        course_id: input.course_id,
        content_id: input.content_id,
        patch: sourcePlan.patch,
        expected_plan_digest: sourcePlan.planDigest,
        // The reviewed Blackboard connection, frozen into the durable operation.
        // The source compares it against the account and credential it acts as
        // when this change is dispatched, and refuses to send under another one.
        expected_connection: {
          principal_fingerprint: bindingScope.principalFingerprint,
          session_generation: bindingScope.sessionGeneration,
        },
        _morrow: { source_binding_id: input.source_binding_id },
      };
      const readback: FrozenReadbackPlan = {
        tool: verifyMappings[0]!.publicName,
        arguments: {
          tenant_id: input.tenant_id,
          source_binding_id: input.source_binding_id,
          course_id: input.course_id,
          content_id: input.content_id,
          patch: sourcePlan.patch,
        },
        expectedDigest: sha256Json({
          schema: "morrow.blackboard.content-patch.comparator.v1",
          ok: true,
          tenantId: input.tenant_id,
          sourceBindingId: input.source_binding_id,
          courseId: input.course_id,
          contentId: input.content_id,
          verified: true,
          status: "api_configured_live_untested",
        }),
      };
      const operation = this.planEffect(applyMappings[0]!, { request, readback }, REVIEW_AUTHORIZATION, undefined, bindingScope);
      return this.effectResult(operation, "planned", undefined, [
        "Blackboard REST configuration is present, but this integration has not received a live Blackboard validation claim.",
      ]);
    } catch (error) {
      return this.planOperationRejected("morrow_plan_blackboard_content_patch", error);
    }
  }

  async planBlackboardAction(
    publicName: string,
    value: unknown,
    options: { readonly signal?: AbortSignal; readonly workspaceRoot?: string } = {},
  ): Promise<JsonObject> {
    let stageHandle: string | undefined;
    let operation: EffectOperationRecord | undefined;
    let local: Awaited<ReturnType<typeof readWorkspaceFile>> | undefined;
    try {
      const action = BLACKBOARD_ACTIONS.find((entry) => entry.publicName === publicName);
      if (!action) throw new Error("The Blackboard action is unavailable.");
      const publicInput = action.inputSchema.parse(value) as JsonObject;
      const prepared = { ...publicInput };
      if (action.attachment) {
        if (!options.workspaceRoot || typeof publicInput.file_path !== "string") throw new Error("A trusted assistant workspace is unavailable.");
        local = await readWorkspaceFile(publicInput.file_path, options.workspaceRoot);
        delete prepared.file_path;
        Object.assign(prepared, { filename: local.filename, size_bytes: local.bytes.byteLength, sha256: createHash("sha256").update(local.bytes).digest("hex") });
      }
      const input = action.plan.inputSchema.parse(prepared) as JsonObject;
      const route = (name: string, readOnly: boolean): CatalogTool => {
        const matches = this.catalog.tools.filter((entry) => entry.upstreamId === "blackboard-rest"
          && entry.upstreamName === name && entry.annotations?.readOnlyHint === readOnly
          && entry.capability?.provider === "blackboard" && entry.capability.route.backend === "lms-api");
        if (matches.length !== 1) throw new Error("The configured Blackboard action is unavailable or ambiguous.");
        return matches[0]!;
      };
      const planMapping = route(action.plan.name, true);
      const applyMapping = route(action.apply.name, false);
      const verifyMapping = route(action.verify.name, true);
      const planned = this.resolveResultArtifact(await this.callSourceOwned(planMapping.publicName, input, options));
      const sourcePlan = isJsonObject(planned.structuredContent) ? planned.structuredContent : null;
      const exactScope = (result: JsonObject | null): result is JsonObject => Boolean(result && result.ok === true
        && result.tenantId === input.tenant_id && result.sourceBindingId === input.source_binding_id && result.courseId === input.course_id);
      if (planned.isError === true || !exactScope(sourcePlan)
        || typeof sourcePlan.schema !== "string" || !sourcePlan.schema.endsWith(".plan.v1")
        || typeof sourcePlan.planDigest !== "string" || !/^[0-9a-f]{64}$/.test(sourcePlan.planDigest)) {
        throw new Error("Blackboard did not return the selected action's reviewed plan.");
      }
      const bindingScope = this.blackboardEffectScope(sourcePlan.effect_scope, { source_binding_id: String(input.source_binding_id) });
      const createReadback = blackboardCreateReadbackContract(verifyMapping);
      let comparator: JsonObject;
      if (createReadback) {
        comparator = {
          schema: createReadback.schema,
          ok: true,
          tenantId: input.tenant_id!,
          sourceBindingId: input.source_binding_id!,
          courseId: input.course_id!,
          verified: false,
          readback: createReadback.readback,
          status: "api_configured_live_untested",
        };
      } else {
        const comparison = this.resolveResultArtifact(await this.callSourceOwned(verifyMapping.publicName, input, options));
        const sourceComparator = isJsonObject(comparison.structuredContent) ? comparison.structuredContent : null;
        if (comparison.isError === true || !exactScope(sourceComparator)
          || typeof sourceComparator.schema !== "string" || !sourceComparator.schema.endsWith(".comparator.v1")
          || typeof sourceComparator.verified !== "boolean") throw new Error("Blackboard did not return the selected action's readback contract.");
        comparator = sourceComparator;
      }
      const request: JsonObject = {
        ...input,
        expected_plan_digest: sourcePlan.planDigest,
        expected_connection: { principal_fingerprint: bindingScope.principalFingerprint, session_generation: bindingScope.sessionGeneration },
        _morrow: { source_binding_id: input.source_binding_id! },
      };
      let staged: FileStageBinding | undefined;
      if (local) {
        const scope: FileStageScope = {
          provider: "blackboard", sourceBindingId: bindingScope.sourceBindingId, origin: bindingScope.origin,
          siteUrl: `${bindingScope.origin}/`, principalFingerprint: bindingScope.principalFingerprint,
          sessionGeneration: bindingScope.sessionGeneration, catalogDigest: this.catalog.digest,
          courseId: String(input.course_id), toolName: applyMapping.upstreamName, operationKey: applyMapping.upstreamName,
          contentType: String(input.content_type),
        };
        const stage = this.fileStages.stage({ ...local, scope, expiresAt: Date.now() + RESOURCE_FILE_APPROVAL_TTL_MS + 1_000 });
        stageHandle = stage.handle;
        staged = { handle: stage.handle, scope, manifest: stage.manifest, operationId: "pending" };
      }
      operation = this.planEffect(applyMapping, {
        request,
        readback: { tool: verifyMapping.publicName, arguments: input, expectedDigest: sha256Json({ ...comparator, verified: true }) },
        ...(staged ? { approvalTtlMs: RESOURCE_FILE_APPROVAL_TTL_MS } : {}),
      }, REVIEW_AUTHORIZATION, undefined, bindingScope);
      if (staged) {
        const bound = { ...staged, operationId: operation.operationId };
        this.fileStages.bind(bound);
        this.operationFileStages.set(operation.operationId, [bound]);
      }
      return this.effectResult(operation, "planned", undefined, [
        "Blackboard API behavior is fixture-tested. Live Blackboard tenant validation is not available.",
        ...(typeof sourcePlan.recallLimit === "string" ? [sourcePlan.recallLimit] : []),
      ]);
    } catch (error) {
      if (stageHandle) this.fileStages.discard(stageHandle);
      if (operation) this.effects.cancel(operation.operationId);
      return this.planOperationRejected(publicName, error);
    } finally {
      local?.bytes.fill(0);
    }
  }

  private effectResult(
    record: EffectOperationRecord,
    phase: string,
    result?: JsonObject,
    additionalLimitations: readonly string[] = [],
  ): JsonObject {
    this.noteEffectState(record);
    const verificationStatus = record.verificationStatus === "verified" || record.verificationStatus === "mismatch"
      ? record.verificationStatus
      : record.readback ? "unconfirmed" : "not_requested";
    const mapping = this.toolByPublicName.get(record.publicToolName);
    const provider = mapping?.capability?.provider;
    const stateLimitations = record.state === "failed" && record.verificationStatus === "mismatch"
      ? [READBACK_MISMATCH_LIMITATION.replaceAll("Canvas", provider ? `${provider.slice(0, 1).toUpperCase()}${provider.slice(1)}` : "Canvas")]
      : record.state === "awaiting_inner_approval"
        ? ["The source still requires its own human approval. Morrow did not infer provider completion."]
        : record.state === "awaiting_verification"
          ? ["A fresh, frozen readback comparator is required before Morrow can report verified."]
          : record.state === "applied_or_unknown"
            ? ["Morrow will not replay this operation because the provider effect may have occurred."]
            : record.state === "closed_by_person"
              ? [PERSON_CLOSED_LIMITATION]
              : [];
    const reviewAttention = record.state === "awaiting_approval"
      ? [
          `Review and approve: ${this.plainOperationLabel(record, mapping)} in ${this.operationCourseName(record)}`,
          `Call morrow_operation_wait with operation_id "${record.operationId}".`,
        ]
      : [];
    return canonicalMorrowResult({
      ...(result ? { result } : {}),
      operationId: record.operationId,
      tool: record.publicToolName,
      backend: record.sourceId,
      provider: mapping?.capability?.provider,
      phase,
      effectState: record.state,
      verificationStatus,
      attention: [...reviewAttention, ...record.attention.filter((entry): entry is string => typeof entry === "string")],
      limitations: [...stateLimitations, ...additionalLimitations].length
        ? [...stateLimitations, ...additionalLimitations]
        : undefined,
      receipts: {
        planDigest: record.planDigest,
        ...(record.approvalGrantDigest ? { approvalGrantDigest: record.approvalGrantDigest } : {}),
        ...(record.effectReceiptId ? { effectReceiptId: record.effectReceiptId } : {}),
        dispatchAttempt: record.dispatchAttempt,
        ...(record.readbackDigest ? { readbackDigest: record.readbackDigest } : {}),
        ...(this.approvalUrl(record.operationId) && record.state === "awaiting_approval"
          ? { approvalUrl: this.approvalUrl(record.operationId) }
          : {}),
        ...(frozenEffectAuthorization(record.plan).kind === "edit_scope" && this.approvalUrl(record.operationId)
          ? { statusUrl: this.approvalUrl(record.operationId) }
          : {}),
      },
    });
  }

  // WI-3.5's curated plainLabel, the same label the review page and the confirm
  // form use. The catalog title, then the tool name itself, cover a tool the
  // generated catalog does not name (a non-Canvas source, or an isolated test).
  /** The provider's name as a person reads it, never a hardcoded platform. */
  private operationPlatform(record: EffectOperationRecord): string {
    const provider = this.toolByPublicName.get(record.publicToolName)?.capability?.provider;
    return provider ? `${provider.slice(0, 1).toUpperCase()}${provider.slice(1)}` : "Canvas";
  }

  private plainOperationLabel(record: EffectOperationRecord, mapping: CatalogTool | undefined): string {
    canvasPlainLabels ??= loadCanvasPlainLabels();
    return canvasPlainLabels.get(record.publicToolName) || mapping?.title || record.publicToolName;
  }

  // No operation record carries a course name (only a course id, when the tool's
  // own arguments have one). Name it the way item-bank-fan-out.ts and
  // item-bank-repair.ts already do when only the id is known.
  private operationCourseName(record: EffectOperationRecord): string {
    const planArguments = isJsonObject(record.plan.arguments) ? record.plan.arguments : {};
    const courseId = this.requestCourseId(planArguments);
    return courseId ? `course ${courseId}` : "this course";
  }

  private planEffect(
    mapping: CatalogTool,
    controls: OuterOperationControls,
    authorization: EffectAuthorization = REVIEW_AUTHORIZATION,
    correctionOf?: string,
    bindingScope?: EffectBindingScope,
    canvasPageId?: string,
    targetIdentityUnresolved?: boolean,
  ): EffectOperationRecord {
    const routed = withSourceOperationId(mapping, controls.request);
    const routing = legacyRouting(controls.request);
    const attention = [
      ...(targetIdentityUnresolved ? [{ code: "target_identity_unresolved" }] : []),
    ];
    return this.effects.create({
      publicToolName: mapping.publicName,
      sourceId: mapping.upstreamId,
      sourceToolName: mapping.upstreamName,
      catalogDigest: this.catalog.digest,
      authority: this.effectAuthority(mapping, controls.request, authorization, controls.readback, bindingScope, canvasPageId),
      authorization,
      ...(this.requestedBy ? { requestedBy: this.requestedBy } : {}),
      request: controls.request,
      forwardedRequest: routed.forwarded as JsonObject,
      ...(routed.sourceOperationId ? { sourceOperationId: routed.sourceOperationId } : {}),
      ...(routing.sourceBindingId ? { sourceBindingId: routing.sourceBindingId } : {}),
      ...(controls.readback ? { readback: controls.readback } : {}),
      ...(controls.approvalTtlMs ? { approvalTtlMs: controls.approvalTtlMs } : {}),
      ...(correctionOf ? { correctionOf } : {}),
      ...(attention.length ? { attention } : {}),
    });
  }

  private effectAuthority(
    mapping: CatalogTool,
    request: JsonObject,
    authorization: EffectAuthorization = REVIEW_AUTHORIZATION,
    readback?: FrozenReadbackPlan,
    bindingScope?: EffectBindingScope,
    canvasPageId?: string,
  ): EffectAuthoritySnapshot {
    const source = this.upstreams.get(mapping.upstreamId)?.health();
    const approvalClass = mapping.capability?.authority.approvalClass
      || (mapping.annotations?.destructiveHint ? "destructive" : "standard");
    const providerScope: EffectTargetProviderScope = bindingScope || {
      provider: mapping.capability?.provider || "unknown",
      origin: this.config.privacy.canvasOrigin,
    };
    const legacyTargetNamespace = isCanvasConnector(mapping)
      ? undefined
      : sha256Json({
          sourceId: mapping.upstreamId,
          provider: providerScope.provider,
          origin: providerScope.origin,
          ...(providerScope.siteUrl ? { siteUrl: providerScope.siteUrl } : {}),
          ...(bindingScope
            ? {
                sourceBindingId: bindingScope.sourceBindingId,
                principalFingerprint: bindingScope.principalFingerprint,
                sessionGeneration: bindingScope.sessionGeneration,
              }
            : {
                account: this.config.privacy.account,
                principal: this.config.privacy.principal,
              }),
        });
    const targetSetDigest = stableEffectTargetIdentity(
      mapping,
      request,
      readback,
      providerScope,
      legacyTargetNamespace,
      canvasPageId,
    );
    // A change held before this page identity rule still holds its slug digest.
    // Keeping that digest beside the resolved one lets the conflict lock find it
    // without bumping the identity version or refusing an older operation.
    const aliasTargetDigests = canvasPageId
      ? (() => {
          const slugDigest = stableEffectTargetIdentity(
            mapping,
            request,
            readback,
            providerScope,
            legacyTargetNamespace,
          );
          return slugDigest === targetSetDigest ? undefined : [slugDigest];
        })()
      : undefined;
    return {
      profileDigest: sha256Json({
        profile: this.config.profile,
        filters: this.config.filters,
        sources: this.config.upstreams.map((entry) => ({ id: entry.id, revision: entry.revision || null })),
      }),
      actorDigest: sha256Json({
        account: this.config.privacy.account,
        principal: this.config.privacy.principal,
        ...(bindingScope ? { bindingScope } : {}),
      }),
      // This binds the frozen provider site. Target conflict serialization uses
      // targetSetDigest, so different principals can still lock one object.
      providerPrincipalDigest: sha256Json(providerScope),
      connectionGeneration: source?.connectionGeneration || 0,
      catalogDigest: this.catalog.digest,
      approvalClass,
      targetSetDigest,
      ...(aliasTargetDigests ? { aliasTargetDigests } : {}),
      ...(authorization.kind === "edit_scope" ? {
        editPolicyDigest: authorization.policyDigest,
        editPolicyRevision: authorization.policyRevision,
      } : {}),
    };
  }

  private browserBindingsTool(mapping: CatalogTool): CatalogTool | null {
    const matches = this.catalog.tools.filter((candidate) => (
      candidate.upstreamId === mapping.upstreamId
      && candidate.upstreamName === "morrow_browser_bindings"
      && candidate.annotations?.readOnlyHint === true
    ));
    return matches.length === 1 ? matches[0]! : null;
  }

  private effectBindingScope(
    mapping: CatalogTool,
    request: JsonObject,
    binding: JsonObject,
  ): EffectBindingScope {
    const routing = legacyRouting(request);
    const sourceBindingId = routing.sourceBindingId;
    const provider = binding.provider;
    const origin = this.exactString(binding.origin, 500);
    const expectedCourseId = requestCourseId(request) || canonicalProviderTarget(mapping, request).courseId;
    const principalFingerprint = typeof binding.principalFingerprint === "string" ? binding.principalFingerprint : "";
    const sessionGeneration = binding.sessionGeneration;
    if (!sourceBindingId || (provider !== "canvas" && provider !== "moodle" && provider !== "blackboard")
      || mapping.capability?.provider !== provider || binding.sourceBindingId !== sourceBindingId
      || binding.runtimeVerified !== true || !origin
      || (!canvasCourseFreeScope(mapping) && (!expectedCourseId || binding.courseId !== expectedCourseId))
      || !/^[0-9a-f]{64}$/.test(principalFingerprint)
      || !Number.isSafeInteger(sessionGeneration) || Number(sessionGeneration) < 1) {
      throw new Error("The selected browser course connection changed. Read current course connections and try again.");
    }
    let parsedOrigin: URL;
    try {
      parsedOrigin = new URL(origin);
    } catch {
      throw new Error("The selected browser course connection changed. Read current course connections and try again.");
    }
    if (parsedOrigin.protocol !== "https:" || parsedOrigin.origin !== origin) {
      throw new Error("The selected browser course connection changed. Read current course connections and try again.");
    }
    const siteUrl = provider === "moodle" ? this.exactString(binding.siteUrl, 500) : undefined;
    if (provider === "moodle") {
      try {
        if (!siteUrl || new URL(siteUrl).origin !== origin) throw new Error("site mismatch");
      } catch {
        throw new Error("The selected browser course connection changed. Read current course connections and try again.");
      }
    }
    return {
      provider,
      sourceBindingId,
      origin,
      ...(siteUrl ? { siteUrl } : {}),
      principalFingerprint,
      sessionGeneration: Number(sessionGeneration),
    };
  }

  private async currentBrowserEffectAuthority(
    mapping: CatalogTool,
    request: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<PreparedEffectAuthority> {
    const bindingsTool = this.browserBindingsTool(mapping);
    if (!bindingsTool) {
      throw new Error("The current browser connection is unavailable or ambiguous.");
    }
    const sourceBindingId = legacyRouting(request).sourceBindingId;
    if (!sourceBindingId) {
      throw new Error("Browser connector writes require one exact source_binding_id from morrow_browser_bindings");
    }
    const result = await this.callSourceOwned(bindingsTool.publicName, {}, options);
    if (result.isError === true) {
      throw new Error("The current browser connection could not be read.");
    }
    const matches = browserBindingContent(result).filter((binding) => binding.sourceBindingId === sourceBindingId);
    if (matches.length !== 1) {
      throw new Error("The selected browser course connection changed. Read current course connections and try again.");
    }
    const binding = matches[0]!;
    const permission = isJsonObject(binding.editPermission) ? binding.editPermission : null;
    const current = permission && !Array.isArray(permission.rules)
      ? await this.browserEditOptions(bindingsTool, binding, options)
      : binding;
    const authorization = currentEditAuthorization(mapping, request, current);
    const control = isJsonObject(request._morrow) ? request._morrow : {};
    const guarded = control.canvas_content_guard !== undefined || control.page_guard !== undefined;
    const upsert = CANVAS_PAGE_UPSERT_READS.get(mapping.upstreamName);
    const pageTarget = typeof request.url_or_id === "string"
      && canonicalProviderTarget(mapping, request).path.at(-1)?.resource === "pages";
    const createGuardApplies = authorization.kind === "edit_scope" && upsert !== undefined && !guarded;
    const pageBodyWanted = upsert !== undefined && typeof request.wiki_page_body === "string" && !guarded;
    let canvasPageId: string | undefined;
    let pageBody: string | undefined;
    let pagePublished: boolean | undefined;
    let targetIdentityUnresolved = false;
    if (pageTarget || createGuardApplies || pageBodyWanted) {
      // Under the Edit create-guard or a frozen whole-body digest, always read: a bare decimal
      // `url_or_id` can be a slug or an id, and Canvas creates the page on PUT, so a shortcut here
      // would let an Edit-only grant create a page without review or skip the digest. The
      // shortcuts stay for review and non-guarded Edit plans with no whole body.
      const shortcut = createGuardApplies || pageBodyWanted ? null : canvasPageIdShortcut(request);
      if (shortcut) {
        canvasPageId = shortcut;
      } else {
        const read = await this.readCanvasPage(mapping, request, options);
        if (read.status === "found") {
          canvasPageId = read.pageId;
          pageBody = read.body;
          pagePublished = read.published;
        } else if (read.status === "unread") targetIdentityUnresolved = true;
      }
    }
    // Blocker 2: a whole-body update freezes the stable digest of the live body at plan time, so a
    // co-teacher's change is refused as stale at send. A create has no pre-image and gets none.
    // The body itself travels so a caption can be added to the new body before the plan freezes.
    let expectedBodySha256: string | undefined;
    let previousBody: string | undefined;
    let wholeBodyPublished: boolean | undefined;
    if (!guarded) {
      const bodyTarget = CANVAS_WHOLE_BODY_READS.get(mapping.upstreamName);
      if (bodyTarget && typeof request[bodyTarget.requestField] === "string") {
        const wholeBody = await this.readCanvasWholeBody(mapping, request, options);
        expectedBodySha256 = wholeBody?.digest;
        previousBody = wholeBody?.body;
        wholeBodyPublished = wholeBody?.published;
      } else if (pageBodyWanted && typeof pageBody === "string") {
        expectedBodySha256 = sha256Text(stableText(pageBody));
        previousBody = pageBody;
      }
    }
    // The effective published state after the write. A name or title change on an
    // object that is already published must be checked for placeholders, so the
    // live published flag is read once when the write itself does not set it.
    let publishedState: PublishState = "unknown";
    if (!guarded) {
      publishedState = effectivePublished(request);
      if (publishedState === "unknown" && changesNameOrTitle(request)) {
        const objectPublished = pagePublished ?? wholeBodyPublished
          ?? await this.readCanvasTargetPublished(mapping, request, options);
        publishedState = effectivePublished(request, objectPublished ?? null);
      }
    }
    // Publishing a module whose prerequisite is unpublished locks students out of
    // it. Read the course modules once when the write sets the module published.
    let modulePrerequisiteRefusalMessage: string | undefined;
    if (!guarded && modulePublishRequested(mapping.upstreamName, request)) {
      const courseId = exactDecimalId(request.course_id);
      const moduleId = exactDecimalId(request.module_id) ?? (mapping.upstreamName === "canvas_update_module" ? exactDecimalId(request.id) : null);
      if (courseId && moduleId) {
        const modules = await this.readCanvasModules(mapping, courseId, request, options);
        if (modules) {
          const refusal = modulePrerequisiteRefusal(modules, moduleId);
          if (refusal) modulePrerequisiteRefusalMessage = refusal.message;
        }
      }
    }
    // A New Quiz question update carries no pre-image of the fields it
    // overwrites. Read the item once here and freeze the fields' digest into the
    // request, so a co-teacher's change is refused at send in either mode. A
    // failed read refuses the plan: an update with no fence would overwrite
    // fields nobody read first.
    let newQuizItemBaseGuard: PreparedNewQuizItemBaseGuard | undefined;
    let newQuizItemBaseUnread = false;
    if (mapping.upstreamName === "canvas_update_quiz_item") {
      const control = isJsonObject(request._morrow) ? request._morrow : {};
      const hasGuard = request.morrow_new_quiz_item_base_guard !== undefined
        || control.morrow_new_quiz_item_base_guard !== undefined;
      const entryFieldNames = canvasNewQuizItemEntryFieldNamesOrUnreadable();
      const changedEntryFields = newQuizItemChangedEntryFields(request, entryFieldNames);
      if (changedEntryFields.length > 0 && !hasGuard) {
        const read = await this.readCanvasNewQuizItem(mapping, request, options);
        if (read.status === "found") {
          newQuizItemBaseGuard = {
            kind: "new_quiz_item_base",
            changed_fields_sha256: newQuizItemBaseDigest(read.item, changedEntryFields),
          };
        } else {
          newQuizItemBaseUnread = true;
        }
      } else if (!hasGuard && newQuizItemBaseCannotBeFenced(request, entryFieldNames)) {
        // The catalog could not name the fields this request writes, so no
        // pre-read can be fenced. Refuse rather than send an unfenced update.
        newQuizItemBaseUnread = true;
      }
    }
    return {
      authorization: createGuardApplies && !canvasPageId ? REVIEW_AUTHORIZATION : authorization,
      bindingScope: this.effectBindingScope(mapping, request, current),
      ...(canvasPageId ? { canvasPageId } : {}),
      ...(targetIdentityUnresolved ? { targetIdentityUnresolved } : {}),
      ...(newQuizItemBaseGuard ? { newQuizItemBaseGuard } : {}),
      ...(newQuizItemBaseUnread ? { newQuizItemBaseUnread } : {}),
      ...(expectedBodySha256 ? { expectedBodySha256 } : {}),
      ...(previousBody !== undefined ? { previousBody } : {}),
      ...(publishedState !== "unknown" ? { publishedState } : {}),
      ...(modulePrerequisiteRefusalMessage ? { modulePrerequisiteRefusalMessage } : {}),
    };
  }

  /**
   * The rich-body read for a whole-body update, keyed by the write tool. A create has no pre-image
   * and is not listed. The digest is computed over `stableText(body)` so a rotating signed file
   * token cannot make an unchanged body look stale. The live body itself is returned so a
   * caption can be added to the new body without changing this digest.
   */
  private async readCanvasWholeBody(
    mapping: CatalogTool,
    request: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<{ readonly body: string; readonly digest: string; readonly published?: boolean } | undefined> {
    const target = CANVAS_WHOLE_BODY_READS.get(mapping.upstreamName);
    if (!target) return undefined;
    const readArgs = target.arguments(request);
    const sourceBindingId = legacyRouting(request).sourceBindingId;
    if (!readArgs || !sourceBindingId) return undefined;
    const reads = this.catalog.tools.filter((candidate) => candidate.upstreamId === mapping.upstreamId
      && candidate.upstreamName === target.readTool && candidate.annotations?.readOnlyHint === true
      && candidate.capability?.route.backend === "canvas-connector");
    if (reads.length !== 1) return undefined;
    try {
      const result = this.resolveResultArtifact(await this.callSourceOwned(reads[0]!.publicName, {
        ...readArgs,
        _morrow: { source_binding_id: sourceBindingId },
      }, options));
      if (!isJsonObject(result.structuredContent)) return undefined;
      const content = result.structuredContent;
      if (content.schema !== "morrow.canvas-connector.result.v1" || content.ok !== true) return undefined;
      const browser = content.commandKind === "invoke_read" && isJsonObject(content.result) ? content.result : null;
      const data = browser?.ok === true && isJsonObject(browser.data) ? browser.data : null;
      const body = data?.[target.bodyField];
      return typeof body === "string"
        ? {
            body,
            digest: sha256Text(stableText(body)),
            ...(typeof data?.published === "boolean" ? { published: data.published } : {}),
          }
        : undefined;
    } catch {
      options.signal?.throwIfAborted();
      return undefined;
    }
  }

  /**
   * The published flag of the object a name or title change addresses, read
   * once. Any object with no single-object read, or a failed read, stays
   * unread so the check runs rather than skips. The object's own words never
   * travel with the flag.
   */
  private async readCanvasTargetPublished(
    mapping: CatalogTool,
    request: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<boolean | undefined> {
    const sourceBindingId = legacyRouting(request).sourceBindingId;
    if (!sourceBindingId) return undefined;
    const courseId = exactDecimalId(request.course_id);
    let readTool: string | null = null;
    let readArguments: JsonObject | null = null;
    if (mapping.upstreamName === "canvas_edit_assignment" && courseId) {
      const id = exactDecimalId(request.id) ?? exactDecimalId(request.assignment_id);
      if (id) { readTool = "canvas_get_single_assignment"; readArguments = { course_id: courseId, id }; }
    } else if (mapping.upstreamName === "canvas_edit_quiz" && courseId) {
      const id = exactDecimalId(request.id) ?? exactDecimalId(request.quiz_id);
      if (id) { readTool = "canvas_get_single_quiz"; readArguments = { course_id: courseId, id }; }
    } else if (mapping.upstreamName === "canvas_update_topic_courses" && courseId) {
      const topicId = exactDecimalId(request.topic_id);
      if (topicId) { readTool = "canvas_get_single_topic_courses"; readArguments = { course_id: courseId, topic_id: topicId }; }
    } else if (mapping.upstreamName === "canvas_update_module" && courseId) {
      const id = exactDecimalId(request.module_id) ?? exactDecimalId(request.id);
      if (id) { readTool = "canvas_show_module"; readArguments = { course_id: courseId, id }; }
    } else if (mapping.upstreamName === "canvas_update_module_item" && courseId) {
      const moduleId = exactDecimalId(request.module_id);
      const id = exactDecimalId(request.id);
      if (moduleId && id) { readTool = "canvas_show_module_item"; readArguments = { course_id: courseId, module_id: moduleId, id }; }
    }
    if (!readTool || !readArguments) return undefined;
    const data = await this.readConnectorData(mapping, readTool, readArguments, sourceBindingId, options);
    return isJsonObject(data) && typeof data.published === "boolean" ? data.published : undefined;
  }

  /** The course's modules with their items, or undefined when the read fails. */
  private async readCanvasModules(
    mapping: CatalogTool,
    courseId: string,
    request: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly unknown[] | undefined> {
    const sourceBindingId = legacyRouting(request).sourceBindingId;
    if (!sourceBindingId) return undefined;
    const data = await this.readConnectorData(mapping, "canvas_list_modules", {
      course_id: courseId,
      include: ["items"],
    }, sourceBindingId, options);
    return Array.isArray(data) ? data : undefined;
  }

  private async readConnectorData(
    mapping: CatalogTool,
    readTool: string,
    readArguments: JsonObject,
    sourceBindingId: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<unknown> {
    const reads = this.catalog.tools.filter((candidate) => candidate.upstreamId === mapping.upstreamId
      && candidate.upstreamName === readTool && candidate.annotations?.readOnlyHint === true
      && candidate.capability?.route.backend === "canvas-connector");
    if (reads.length !== 1) return undefined;
    try {
      const result = this.resolveResultArtifact(await this.callSourceOwned(reads[0]!.publicName, {
        ...readArguments,
        _morrow: { source_binding_id: sourceBindingId },
      }, options));
      if (!isJsonObject(result.structuredContent)) return undefined;
      const content = result.structuredContent;
      if (content.schema !== "morrow.canvas-connector.result.v1" || content.ok !== true) return undefined;
      const browser = content.commandKind === "invoke_read" && isJsonObject(content.result) ? content.result : null;
      return browser?.ok === true && (Array.isArray(browser.data) || isJsonObject(browser.data))
        ? browser.data
        : undefined;
    } catch {
      options.signal?.throwIfAborted();
      return undefined;
    }
  }

  /**
   * Reads the page a Canvas mutation names, one read shared by the effect target identity and the
   * "Update/create page" Edit create-guard. A page the read itself reports absent is `not_found`; a
   * failed read is `unread`, so identity falls back to the slug while the create-guard still sends
   * an unguarded Edit change to review.
   */
  private async readCanvasPage(
    mapping: CatalogTool,
    request: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<CanvasPageRead> {
    const pageTarget = typeof request.url_or_id === "string"
      && canonicalProviderTarget(mapping, request).path.at(-1)?.resource === "pages";
    const read = pageTarget
      ? { read: "canvas_show_page_courses", target: ["course_id", "url_or_id"] as const }
      : CANVAS_PAGE_UPSERT_READS.get(mapping.upstreamName);
    if (!read) return { status: "not_found" };
    const reads = this.catalog.tools.filter((candidate) => candidate.upstreamId === mapping.upstreamId
      && candidate.upstreamName === read.read && candidate.annotations?.readOnlyHint === true
      && candidate.capability?.route.backend === "canvas-connector");
    const sourceBindingId = legacyRouting(request).sourceBindingId;
    if (reads.length !== 1 || !sourceBindingId) return { status: "unread" };
    const readArguments: JsonObject = { _morrow: { source_binding_id: sourceBindingId } };
    for (const field of read.target) {
      const value = request[field];
      if (typeof value !== "string" || !value) return { status: "unread" };
      readArguments[field] = value;
    }
    try {
      return canvasPageReadOutcome(this.resolveResultArtifact(await this.callSourceOwned(reads[0]!.publicName, readArguments, options)));
    } catch {
      options.signal?.throwIfAborted();
      return { status: "unread" };
    }
  }

  /**
   * Reads one New Quiz question for the item base fence. A failed read is
   * `unread`: the plan still proceeds without a guard and records an attention
   * note, so a broken read never turns into a refusal.
   */
  private async readCanvasNewQuizItem(
    mapping: CatalogTool,
    request: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<CanvasNewQuizItemRead> {
    const reads = this.catalog.tools.filter((candidate) => candidate.upstreamId === mapping.upstreamId
      && candidate.upstreamName === "canvas_get_quiz_item" && candidate.annotations?.readOnlyHint === true
      && candidate.capability?.route.backend === "canvas-connector");
    const sourceBindingId = legacyRouting(request).sourceBindingId;
    const courseId = exactDecimalId(request.course_id);
    const assignmentId = exactDecimalId(request.assignment_id);
    const itemId = exactDecimalId(request.item_id);
    if (reads.length !== 1 || !sourceBindingId || !courseId || !assignmentId || !itemId) {
      return { status: "unread" };
    }
    const readArguments: JsonObject = {
      _morrow: { source_binding_id: sourceBindingId },
      course_id: courseId,
      assignment_id: assignmentId,
      item_id: itemId,
    };
    try {
      return canvasNewQuizItemReadOutcome(this.resolveResultArtifact(await this.callSourceOwned(reads[0]!.publicName, readArguments, options)));
    } catch {
      options.signal?.throwIfAborted();
      return { status: "unread" };
    }
  }

  private async currentEffectAuthority(
    mapping: CatalogTool,
    request: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<PreparedEffectAuthority> {
    return isCanvasConnector(mapping)
      ? this.currentBrowserEffectAuthority(mapping, request, options)
      : { authorization: REVIEW_AUTHORIZATION };
  }

  async prepareEffectAuthority(
    publicName: string,
    args: Readonly<Record<string, unknown>>,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<PreparedEffectAuthority> {
    const mapping = this.toolByPublicName.get(publicName);
    if (!mapping || mapping.annotations?.readOnlyHint === true) {
      throw new Error("Morrow can only prepare one current mutating capability.");
    }
    options.signal?.throwIfAborted();
    return this.currentEffectAuthority(mapping, outerOperationControls(args).request, options);
  }

  private editAccessBindingsTool(): CatalogTool | null {
    const matches = this.catalog.tools.filter((candidate) => (
      candidate.upstreamName === "morrow_browser_bindings"
      && candidate.annotations?.readOnlyHint === true
    ));
    return matches.length === 1 ? matches[0]! : null;
  }

  /**
   * WI-2.4 (D1b): the operations for a browser course this runtime last told
   * the Bridge popup were waiting for the person's review.
   */
  private readonly browserReviewWaiting = new Set<string>();
  /**
   * The operations this runtime last told the Bridge were sent but not
   * confirmed. A record entering or leaving this set pushes the list again.
   */
  private readonly browserUnresolvedChecking = new Set<string>();
  /**
   * The close-outs the assistant prepared, each waiting for the person's own click on the
   * change's status page. Kept in memory only: after a restart the assistant prepares it again.
   */
  private readonly personCloseRequests = new Map<string, string | null>();

  /**
   * Tracks whether one operation just entered or left `awaiting_approval`. On
   * a change, it pushes the present list to the Bridge popup so a person who
   * lost the assistant's link can still find the review. A push that cannot
   * be sent, or fails, never reaches the caller: the Bridge only ever shows a
   * review it already has another way to open, and a failed push must never
   * fail the plan that triggered it.
   */
  private noteEffectState(record: EffectOperationRecord): void {
    const mapping = this.toolByPublicName.get(record.publicToolName);
    if (!mapping || !isCanvasConnector(mapping)) return;
    const waiting = record.state === "awaiting_approval";
    const known = this.browserReviewWaiting.has(record.operationId);
    const checking = (record.state === "awaiting_verification" || record.state === "applied_or_unknown")
      && record.dispatchAttempt > 0;
    const knownChecking = this.browserUnresolvedChecking.has(record.operationId);
    const ended = (record.state === "cancelled" || record.state === "closed_by_person")
      && this.bridgeReviewLearnerNames.delete(`/operations/${record.operationId}`);
    if (waiting !== known) {
      if (waiting) this.browserReviewWaiting.add(record.operationId);
      else this.browserReviewWaiting.delete(record.operationId);
    }
    if (checking !== knownChecking) {
      if (checking) this.browserUnresolvedChecking.add(record.operationId);
      else this.browserUnresolvedChecking.delete(record.operationId);
    }
    if (waiting !== known || checking !== knownChecking || ended) this.pushBrowserUiState();
  }

  private pushBrowserUiState(): void {
    // Every step, including the call itself, is inside this one try: a source
    // that rejects late and one that throws before returning a promise both
    // land here, so a broken push can never reach the caller and fail the
    // plan that triggered it (WI-2.4).
    try {
      const source = this.editAccessBindingsTool();
      const upstream = source ? this.upstreams.get(source.upstreamId) : undefined;
      if (!source || !upstream) return;
      const presence = this.approvalPresence && this.approvalPresence.origin === this.approvalBaseUrl ? this.approvalPresence : null;
      const learnerNames = this.currentReviewLearnerNames();
      const unresolved = this.currentBrowserUnresolved();
      const command: BridgeUiState = normalizeBridgeUiState({
        reviews: this.currentBrowserReviews(),
        ...(unresolved.length ? { unresolved } : {}),
        ...(presence ? { presence } : {}),
        ...(learnerNames.length ? { learnerNames } : {}),
      });
      Promise.resolve(upstream.callTool("morrow_browser_ui_state", command as unknown as JsonObject, { safeToRetry: false }))
        .catch(() => {});
    } catch {
      // Not supported, or unavailable: the runtime treats a refusal the same
      // as silence and continues (WI-2.4, "Skew").
    }
  }

  /** The present list of reviews waiting, newest first, one entry per browser-course operation. */
  private currentBrowserReviews(): readonly BridgeUiReview[] {
    if (!this.approvalBaseUrl) return [];
    const reviews: BridgeUiReview[] = [];
    for (const operationId of this.browserReviewWaiting) {
      if (reviews.length >= MAX_BRIDGE_UI_REVIEWS) break;
      let record: EffectOperationRecord;
      try {
        record = this.effects.get(operationId);
      } catch {
        continue;
      }
      if (record.state !== "awaiting_approval") continue;
      const mapping = this.toolByPublicName.get(record.publicToolName);
      if (!mapping) continue;
      const label = `${this.plainOperationLabel(record, mapping)} in ${this.operationCourseName(record)}`;
      reviews.push({
        url: `${this.approvalBaseUrl}/operations/${record.operationId}`,
        label: label.length > 120 ? label.slice(0, 120) : label,
      });
    }
    return reviews;
  }

  /**
   * The sent changes Morrow could not confirm, newest first, one per
   * browser-course operation. Each label names the target the change holds so
   * the person can recognize it in the Bridge popup.
   */
  private currentBrowserUnresolved(): readonly BridgeUiReview[] {
    if (!this.approvalBaseUrl) return [];
    const unresolved: BridgeUiReview[] = [];
    for (const record of this.effects.listNeedsChecking(MAX_BRIDGE_UI_REVIEWS)) {
      if (unresolved.length >= MAX_BRIDGE_UI_REVIEWS) break;
      const mapping = this.toolByPublicName.get(record.publicToolName);
      if (!mapping || !isCanvasConnector(mapping)) continue;
      const label = `Not confirmed: ${this.plainOperationLabel(record, mapping)} in ${this.operationCourseName(record)}`;
      unresolved.push({
        url: `${this.approvalBaseUrl}/operations/${record.operationId}`,
        label: label.length > 120 ? label.slice(0, 120) : label,
      });
    }
    return unresolved;
  }

  private async browserEditOptions(
    source: CatalogTool,
    binding: JsonObject,
    callOptions: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const candidates = this.catalog.tools.filter((candidate) => candidate.upstreamId === source.upstreamId
      && candidate.upstreamName === "morrow_browser_edit_options" && candidate.annotations?.readOnlyHint === true);
    if (candidates.length === 0 && binding.editOptionsAvailable !== true) return binding;
    if (candidates.length !== 1) throw new Error("The selected course Edit options are unavailable or ambiguous.");
    const result = await this.callSourceOwned(candidates[0]!.publicName, { source_binding_id: binding.sourceBindingId! }, callOptions);
    const options = isJsonObject(result.structuredContent) ? result.structuredContent : null;
    if (result.isError === true || !options || options.schema !== "morrow.bridge.edit-options.v1"
      || options.sourceBindingId !== binding.sourceBindingId || options.provider !== binding.provider
      || options.catalogDigest !== binding.catalogDigest || options.policyRevision !== binding.editPolicyRevision
      || options.runtimeVerified !== binding.runtimeVerified || !Array.isArray(options.options)) {
      throw new Error("The selected course Edit options changed. Read the current course connection and try again.");
    }
    const currentPermission = isJsonObject(binding.editPermission) ? binding.editPermission : null;
    const fullPermission = isJsonObject(options.editPermission) ? options.editPermission : null;
    if (Boolean(currentPermission) !== Boolean(fullPermission)
      || (currentPermission && fullPermission && (currentPermission.scopeDigest !== fullPermission.scopeDigest
        || currentPermission.revision !== fullPermission.revision
        || currentPermission.catalogDigest !== fullPermission.catalogDigest
        || currentPermission.sourceBindingId !== fullPermission.sourceBindingId
        || currentPermission.expiresAt !== fullPermission.expiresAt))) {
      throw new Error("The selected course Edit permission changed. Read the current course connection and try again.");
    }
    const hydrated: JsonObject = { ...binding, editCategories: options.options };
    if (fullPermission) hydrated.editPermission = fullPermission;
    return hydrated;
  }

  private async currentEditAccessBindings(includePolicyForIds: readonly string[] = []): Promise<{
    readonly source: CatalogTool;
    readonly bindings: readonly JsonObject[];
  }> {
    const source = this.editAccessBindingsTool();
    if (!source) throw new Error("The current browser connection is unavailable or ambiguous.");
    const result = await this.callSourceOwned(source.publicName, {});
    if (result.isError === true) throw new Error("The current browser connection could not be read.");
    const bindings = [...browserBindingContent(result)];
    const selected = new Set(includePolicyForIds);
    const pending = bindings.map((binding, index) => ({ binding, index })).filter(({ binding }) => selected.has(String(binding.sourceBindingId)));
    for (let offset = 0; offset < pending.length; offset += 4) {
      const group = pending.slice(offset, offset + 4);
      const detailed = await Promise.all(group.map(({ binding }) => this.browserEditOptions(source, binding)));
      group.forEach(({ index }, item) => { bindings[index] = detailed[item]!; });
    }
    return { source, bindings };
  }

  private browserEditAccessSelection(
    binding: JsonObject,
    input: BrowserEditAccessSelectionInput,
    mode: BrowserEditAccessPrepared["mode"],
  ): BrowserEditAccessSelection {
    const sourceBindingId = typeof binding.sourceBindingId === "string" ? binding.sourceBindingId : "";
    const provider = binding.provider;
    const courseId = typeof binding.courseId === "string" ? binding.courseId : "";
    const courseName = typeof binding.courseName === "string" ? binding.courseName : "";
    const site = provider === "canvas"
      ? typeof binding.origin === "string" ? binding.origin : ""
      : typeof binding.siteUrl === "string" ? binding.siteUrl : "";
    const principalFingerprint = typeof binding.principalFingerprint === "string" ? binding.principalFingerprint : "";
    const sessionGeneration = typeof binding.sessionGeneration === "number" ? binding.sessionGeneration : -1;
    const catalogDigest = typeof binding.catalogDigest === "string" ? binding.catalogDigest : "";
    const expectedPolicyRevision = typeof binding.editPolicyRevision === "number" ? binding.editPolicyRevision : -1;
    if (input.sourceBindingId !== sourceBindingId || (provider !== "canvas" && provider !== "moodle")
      || !/^[1-9][0-9]{0,18}$/.test(courseId) || !courseName || courseName.length > 300
      || !/^https:\/\//.test(site) || site.length > 500
      || !/^[0-9a-f]{64}$/.test(principalFingerprint)
      || !Number.isSafeInteger(sessionGeneration) || sessionGeneration < 1
      || !/^[0-9a-f]{64}$/.test(catalogDigest)
      || !Number.isSafeInteger(expectedPolicyRevision) || expectedPolicyRevision < 0) {
      throw new Error("The selected browser course connection changed. Read current course connections and try again.");
    }
    const categories = Array.isArray(binding.editCategories) ? binding.editCategories : [];
    const available = new Map<string, BrowserEditAccessCategory>();
    for (const category of categories) {
      if (!isJsonObject(category) || typeof category.id !== "string" || typeof category.label !== "string"
        || typeof category.description !== "string" || !category.id || !category.label || !category.description
        || category.id.length > 160 || category.label.length > 300 || category.description.length > 1_000
        || (category.availability !== undefined && category.availability !== "edit" && category.availability !== "review")
        || (category.destructive !== undefined && typeof category.destructive !== "boolean")
        || (category.verification !== undefined && typeof category.verification !== "string")
        || (category.area !== undefined && (typeof category.area !== "string" || !BROWSER_EDIT_ACCESS_AREAS.has(category.area)))
        || (category.kind !== undefined && (typeof category.kind !== "string" || !BROWSER_EDIT_ACCESS_KINDS.has(category.kind)))
        || (category.reach !== undefined && (typeof category.reach !== "string" || !BROWSER_EDIT_ACCESS_REACH.has(category.reach)))
        || (category.learnerVisible !== undefined && typeof category.learnerVisible !== "boolean")
        || (category.routine !== undefined && typeof category.routine !== "boolean")
        || (category.rememberable !== undefined && typeof category.rememberable !== "boolean")
        || (category.requiresFieldSelection !== undefined && category.requiresFieldSelection !== true)
        || available.has(category.id)) {
        throw new Error("The selected browser course categories changed. Read current course connections and try again.");
      }
      // The Edit access review a person answers has to name what the settings page names, so the
      // two flags its confirmation stage reads travel with the label instead of being dropped here.
      // The six WI-3.1 option facts (area, kind, reach, learnerVisible, routine, rememberable)
      // pass through the same way, for later work items that read a category's facts here.
      if (category.availability !== "review") {
        available.set(category.id, {
          id: category.id,
          label: category.label,
          description: category.description,
          destructive: category.destructive === true || category.tier === "destructive",
          unchecked: category.verification === "unchecked",
          ...(category.area !== undefined ? { area: category.area as BridgeEditOption["area"] } : {}),
          ...(category.kind !== undefined ? { kind: category.kind as BridgeEditOption["kind"] } : {}),
          ...(category.reach !== undefined ? { reach: category.reach as BridgeEditOption["reach"] } : {}),
          ...(category.learnerVisible !== undefined ? { learnerVisible: category.learnerVisible as boolean } : {}),
          ...(category.routine !== undefined ? { routine: category.routine as boolean } : {}),
          ...(category.rememberable !== undefined ? { rememberable: category.rememberable as boolean } : {}),
          ...(category.requiresFieldSelection === true ? { requiresFieldSelection: true as const } : {}),
        });
      }
    }
    if (mode === "edit") {
      for (const id of input.enabledCategories ?? []) {
        const reason = this.browserEditCategoryUnavailableReason(provider, id);
        if (reason !== null) throw new EditCategoryUnavailableError(id, reason);
        // A removal is turned on only by the person in Morrow Bridge settings, never from a conversation.
        if (available.get(id)?.destructive === true) throw new EditCategoryUnavailableError(id, DESTRUCTIVE_EDIT_REFUSAL);
        if (available.get(id)?.requiresFieldSelection === true) throw new EditCategoryUnavailableError(id, FIELD_SELECTION_EDIT_REFUSAL);
      }
    }
    const selectedIds = input.enabledCategories ? [...input.enabledCategories] : [];
    if (new Set(selectedIds).size !== selectedIds.length || selectedIds.some((id) => !/^[A-Za-z0-9_.:@-]{1,160}$/.test(id))) {
      throw new Error("The selected Edit categories are invalid.");
    }
    const enabledCategories = selectedIds.sort(compareAscii).map((id) => available.get(id));
    if (mode === "edit" && (binding.runtimeVerified !== true || enabledCategories.length === 0 || enabledCategories.some((category) => !category))) {
      throw new Error("The selected browser course cannot receive Edit access. Read current course connections and try again.");
    }
    if (mode === "plan" && input.enabledCategories !== undefined) {
      throw new Error("Plan access does not accept Edit categories.");
    }
    const currentGrant = mode === "edit" && isJsonObject(binding.editPermission) ? binding.editPermission : null;
    const grantEndsAt = typeof currentGrant?.expiresAt === "number" && Number.isSafeInteger(currentGrant.expiresAt) ? currentGrant.expiresAt : undefined;
    return {
      sourceBindingId,
      provider,
      courseId,
      courseName,
      site,
      principalFingerprint,
      sessionGeneration,
      catalogDigest,
      expectedPolicyRevision,
      enabledCategories: enabledCategories.filter((category): category is BrowserEditAccessCategory => Boolean(category)),
      ...(grantEndsAt !== undefined ? { grantEndsAt } : {}),
    };
  }

  async prepareBrowserEditAccess(
    mode: BrowserEditAccessPrepared["mode"],
    inputs: readonly BrowserEditAccessSelectionInput[],
  ): Promise<BrowserEditAccessPrepared> {
    if ((mode !== "edit" && mode !== "plan") || inputs.length === 0) {
      throw new Error("Select at least one exact browser course connection.");
    }
    const ids = inputs.map((input) => input.sourceBindingId);
    if (ids.some((id) => !/^[A-Za-z0-9_.:@-]{1,160}$/.test(id)) || new Set(ids).size !== ids.length) {
      throw new Error("Each selected browser course connection must be unique.");
    }
    const { bindings } = await this.currentEditAccessBindings(mode === "edit" ? ids : []);
    const byId = new Map(bindings.map((binding) => [binding.sourceBindingId, binding]));
    const selections = inputs.map((input) => {
      const binding = byId.get(input.sourceBindingId);
      if (!binding) throw new Error("A selected browser course connection is unavailable. Read current course connections and try again.");
      return this.browserEditAccessSelection(binding, input, mode);
    }).sort((left, right) => compareAscii(left.sourceBindingId, right.sourceBindingId));
    return { mode, selections };
  }

  /**
   * Opens Morrow's Edit access review for a scope `prepareBrowserEditAccess` already checked. It
   * saves nothing: only the person's signed click on that review page does.
   */
  createEditAccessReview(prepared: BrowserEditAccessPrepared): JsonObject {
    return this.editAccessReviews.create(prepared, this.approvalBaseUrl);
  }

  editAccessReviewResult(editAccessId: string): JsonObject {
    return this.editAccessReviews.result(editAccessId);
  }

  async applyBrowserEditAccess(
    prepared: BrowserEditAccessPrepared,
    options: { readonly merge?: true } = {},
  ): Promise<BrowserEditAccessResult> {
    const refreshed = await this.prepareBrowserEditAccess(prepared.mode, prepared.selections.map((selection) => ({
      sourceBindingId: selection.sourceBindingId,
      ...(prepared.mode === "edit" ? { enabledCategories: selection.enabledCategories.map((category) => category.id) } : {}),
    })));
    if (sha256Json(refreshed) !== sha256Json(prepared)) {
      throw new Error("The selected browser course connection changed before confirmation. Read current course connections and try again.");
    }
    const source = this.editAccessBindingsTool();
    const upstream = source ? this.upstreams.get(source.upstreamId) : undefined;
    if (!source || !upstream) throw new Error("The current browser connection is unavailable.");
    const command = {
      mode: prepared.mode,
      // `merge` adds the sent kinds to the course's current grant, so nothing the person turned on
      // ends. rememberKind (WI-4.3) and the Edit access review send it; without it the Bridge
      // replaces the category list (F6).
      ...(prepared.mode === "edit" && options.merge ? { merge: true as const } : {}),
      selections: prepared.selections.map((selection) => ({
        sourceBindingId: selection.sourceBindingId,
        expectedPolicyRevision: selection.expectedPolicyRevision,
        ...(prepared.mode === "edit" ? { enabledCategories: selection.enabledCategories.map((category) => category.id) } : {}),
      })),
    };
    let result: unknown;
    let outcome: BrowserEditAccessResult["outcome"] = "received";
    const selectedIds = prepared.selections.map((selection) => selection.sourceBindingId);
    try {
      result = await upstream.callTool("morrow_browser_edit_policy_set", command, { safeToRetry: false });
    } catch (error) {
      outcome = error instanceof UpstreamNotDispatchedError ? "not_sent" : "unknown";
      const latest = await this.currentEditAccessBindings(selectedIds).catch(() => ({ bindings: [] as readonly JsonObject[] }));
      return { mode: prepared.mode, command: null, bindings: latest.bindings, outcome };
    }
    const raw = isJsonObject(result) && isJsonObject(result.structuredContent) ? result.structuredContent : null;
    if (!raw || raw.schema !== "morrow.browser-edit-policy-set.v1") {
      const latest = await this.currentEditAccessBindings(selectedIds).catch(() => ({ bindings: [] as readonly JsonObject[] }));
      return { mode: prepared.mode, command: raw, bindings: latest.bindings, outcome: "unknown" };
    }
    if (raw.resultState === "unknown") outcome = "unknown";
    if (raw.resultState === "not_sent") outcome = "not_sent";
    const latest = await this.currentEditAccessBindings(selectedIds).catch(() => ({ bindings: [] as readonly JsonObject[] }));
    return { mode: prepared.mode, command: raw, bindings: latest.bindings, outcome };
  }

  /**
   * WI-4.3 (D2b, D3): whether the review page may offer "do not ask again" for the exact change
   * one operation record already made, and if so which bundle. Never called for an
   * MCP tool: only `rememberKind`, called only from the review page (approval-server.ts), reads
   * this. A failure anywhere here is an absent offer, never a thrown error, because an offer is
   * decoration on a review the person can already approve without it.
   */
  async rememberOffer(operationId: string): Promise<RememberOfferResult | null> {
    try {
      const record = this.effects.get(operationId);
      const sourceBindingId = record.sourceBindingId;
      if (!sourceBindingId) return null;
      const mapping = this.toolByPublicName.get(record.publicToolName);
      // A removal, and every non-browser-connector tool (an LMS API route, a private source
      // tool), is never rememberable: D2a keeps "do not ask again" to edits of things that
      // already exist, and only a Canvas or Moodle course connection carries an Edit grant at all.
      if (!mapping || !isCanvasConnector(mapping) || mapping.annotations?.destructiveHint === true) return null;
      const provider = mapping.capability?.provider;
      // Blackboard shares the browser-connector route today but has no curated rememberable
      // bundle (F, D2a): excluded by name, not only by an empty candidate list, so a future
      // Blackboard bundle added to REMEMBERABLE_EDIT_CATEGORIES without a matching wire fact
      // still cannot be offered by accident.
      if (provider !== "canvas" && provider !== "moodle") return null;
      const operationKey = mappingOperationKey(mapping);
      if (!operationKey) return null;
      const requestArguments = isJsonObject(record.plan.arguments) ? record.plan.arguments : {};
      // Step 2: read the Edit options for this one connection, the same private method the
      // Edit-mode authorization path uses.
      const { bindings } = await this.currentEditAccessBindings([sourceBindingId]);
      const binding = bindings.find((candidate) => candidate.sourceBindingId === sourceBindingId);
      if (!binding || binding.runtimeVerified !== true || binding.provider !== provider) return null;
      const catalogDigest = typeof binding.catalogDigest === "string" ? binding.catalogDigest : "";
      const liveOptions = Array.isArray(binding.editCategories) ? binding.editCategories.filter(isJsonObject) : [];
      // Step 3 and 4: a rememberable category whose rule matches this exact operation key, tool
      // and guard, and whose allowedChangedFields holds every changed field of the plan. The rule
      // match reuses currentEditAuthorization, the same private function the Edit-mode dispatch
      // path above (currentBrowserEffectAuthority) uses to check a real grant, against a
      // synthetic one-category permission on the connection's own live binding: it already refuses
      // a removal's guard shape and an unmatched changed field, and reads request._morrow's guard
      // fields the way a plan's own arguments actually carry them (bridge-protocol's
      // matchesBridgeEditPermission instead reads the flat morrow_canvas_content_guard key the
      // Bridge wire uses once canvas-connector-mcp forwards the command, so it does not apply to a
      // plan's own gateway-side arguments here). The New Quiz guard check (F9) is
      // currentEditAuthorization's own first line. A category still needs its own live option to
      // say it is `rememberable`, available `edit` today, not `learnerVisible`, and not
      // `reach: "beyond"` (step 4): none of that crosses in the synthetic permission below.
      const matches = REMEMBERABLE_EDIT_CATEGORIES.filter((category) => {
        if (category.provider !== provider) return false;
        const option = liveOptions.find((candidate) => candidate.id === category.id);
        if (!option || option.availability !== "edit" || option.rememberable !== true
          || option.learnerVisible === true || option.reach === "beyond") return false;
        const syntheticBinding: JsonObject = {
          ...binding,
          editPermission: {
            schema: "morrow.bridge.edit-permission.v1",
            revision: 1,
            scopeDigest: "0".repeat(64),
            catalogDigest,
            sourceBindingId,
            enabledCategories: [category.id],
            rules: category.rules,
          },
        };
        return currentEditAuthorization(mapping, requestArguments, syntheticBinding).kind === "edit_scope";
      });
      // A batch whose plans do not all map to one category reads as no match, or more than one:
      // either way, no offer (step 4, last clause).
      if (matches.length !== 1) return null;
      const category = matches[0]!;
      const option = liveOptions.find((candidate) => candidate.id === category.id)!;
      const label = typeof option.label === "string" && option.label ? option.label : category.id;
      // Step 5: Edit is not timed. A grant stays until the person returns the course to Plan. Only
      // a grant saved before that rule carries an end time, and a merge keeps it, so the offer
      // says when the bundle joins such a grant.
      const permission = isJsonObject(binding.editPermission) ? binding.editPermission : null;
      const joinsTimedGrant = Boolean(permission && typeof permission.expiresAt === "number" && permission.expiresAt > Date.now());
      return { categoryId: category.id, label, ...(joinsTimedGrant ? { joinsTimedGrant: true as const } : {}) };
    } catch {
      return null;
    }
  }

  /**
   * WI-4.3: grants the bundle `rememberOffer` offered for this operation, merged into any active
   * grant for the same course, with no end time. Called only from the review page, after
   * `approveOperation` already succeeded (approval-server.ts, WI-4.4): a failed or refused grant
   * here must never fail or undo that approval, so every path returns `"failed"` rather than
   * throwing. No MCP tool exposes this method; the server instruction "Never enable or broaden
   * Edit authority yourself" stays true because only Morrow's own review page, not the assistant,
   * calls it.
   */
  async rememberKind(operationId: string): Promise<"saved" | "failed"> {
    try {
      const record = this.effects.get(operationId);
      const sourceBindingId = record.sourceBindingId;
      if (!sourceBindingId) return "failed";
      const offer = await this.rememberOffer(operationId);
      if (!offer) return "failed";
      const prepared = await this.prepareBrowserEditAccess("edit", [
        { sourceBindingId, enabledCategories: [offer.categoryId] },
      ]);
      const result = await this.applyBrowserEditAccess(prepared, { merge: true });
      return result.outcome === "received" ? "saved" : "failed";
    } catch {
      return "failed";
    }
  }

  async privateChatExchange(input: JsonObject, signal?: AbortSignal): Promise<JsonObject> {
    const source = this.editAccessBindingsTool();
    const upstream = source ? this.upstreams.get(source.upstreamId) : undefined;
    if (!source || !upstream) throw new Error("The current browser connection is unavailable or ambiguous.");
    let request = input;
    // The Bridge asks once per message for the labels of the students it names,
    // then answers the labels exchange with the protected message.
    for (let round = 0; round < 2; round += 1) {
      let raw: unknown;
      try {
        raw = await upstream.callTool("morrow_private_chat_exchange", request, { safeToRetry: false, signal, timeoutMs: PRIVATE_CHAT_EXCHANGE_TIMEOUT_MS });
      } catch (error) {
        // The SDK reports a cancelled request with the timeout code too, so a cancel is not a wait that ended.
        if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout && !signal?.aborted) {
          throw new PrivateChatWaitEndedError();
        }
        throw error;
      }
      const result = isJsonObject(raw) && isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
      if (!result || result.schema !== "morrow.private-chat.exchange.v1") throw new Error("The Private Chat relay returned an invalid result.");
      if (result.status === "error" && isJsonObject(result.problem) && result.problem.code === "private_chat_wait_expired") {
        throw new PrivateChatWaitEndedError();
      }
      if (result.status === "error") {
        throw new PrivateChatBridgeProblemError(isJsonObject(result.problem) && typeof result.problem.code === "string" ? result.problem.code : "");
      }
      if (result.status === "closed" && Object.keys(result).every((key) => ["schema", "status"].includes(key))) return result;
      if (result.status === "labels_required" && round === 0) {
        const learnerIds = result.learnerIds;
        if (Object.keys(result).some((key) => !["schema", "status", "sessionId", "sourceBindingId", "courseId", "learnerIds"].includes(key))
          || result.sessionId !== input.sessionId
          || typeof result.sourceBindingId !== "string" || !/^[A-Za-z0-9_.:@-]{1,160}$/.test(result.sourceBindingId)
          || typeof result.courseId !== "string" || !/^[1-9][0-9]{0,18}$/.test(result.courseId)
          || !Array.isArray(learnerIds) || learnerIds.length < 1 || learnerIds.length > 500
          || learnerIds.some((id) => typeof id !== "string" || !/^[A-Za-z0-9_.:@-]{1,160}$/.test(id))
          || new Set(learnerIds).size !== learnerIds.length) {
          throw new Error("The Private Chat relay returned an invalid label request.");
        }
        if (input.action === "reply_and_listen"
          && (result.sourceBindingId !== input.sourceBindingId || result.courseId !== input.courseId)) {
          throw new Error("The Private Chat course changed during the exchange.");
        }
        request = {
          schema: "morrow.private-chat.exchange.v1",
          action: "labels",
          sessionId: input.sessionId as string,
          assistantName: input.assistantName as string,
          sourceBindingId: result.sourceBindingId,
          courseId: result.courseId,
          labelsById: await this.privateChatLearnerLabels(result.sourceBindingId, result.courseId, learnerIds as string[], signal),
        };
        continue;
      }
      if (result.status !== "message"
        || Object.keys(result).some((key) => !["schema", "status", "sessionId", "sourceBindingId", "courseId", "protectedText"].includes(key))
        || result.sessionId !== input.sessionId
        || typeof result.sourceBindingId !== "string" || !/^[A-Za-z0-9_.:@-]{1,160}$/.test(result.sourceBindingId)
        || typeof result.courseId !== "string" || !/^[1-9][0-9]{0,18}$/.test(result.courseId)
        || typeof result.protectedText !== "string" || !result.protectedText.trim() || result.protectedText.length > 100_000) {
        throw new Error("The Private Chat relay returned an invalid protected message.");
      }
      if ((input.action === "reply_and_listen" || request.action === "labels")
        && (result.sourceBindingId !== request.sourceBindingId || result.courseId !== request.courseId)) {
        throw new Error("The Private Chat course changed during the exchange.");
      }
      return result;
    }
    throw new Error("The Private Chat relay asked for course labels more than once.");
  }

  /**
   * The labels the learner vault holds for these students in the exact course
   * scope every tool result uses, so Private Chat and tool results give one
   * student one label. The whole roster is published first, in roster order, so
   * a label never depends on which surface asked first.
   */
  private async privateChatLearnerLabels(
    sourceBindingId: string,
    courseId: string,
    learnerIds: readonly string[],
    signal?: AbortSignal,
  ): Promise<Record<string, string>> {
    const source = this.editAccessBindingsTool();
    const rosterTool = (name: string): CatalogTool | undefined => this.catalog.tools.find((candidate) => (
      candidate.upstreamId === source?.upstreamId && candidate.upstreamName === name
      && candidate.annotations?.readOnlyHint === true && isCanvasConnector(candidate)
    ));
    const canvas = rosterTool("canvas_list_users_in_course_users");
    const moodle = rosterTool("moodle_get_course_participant_roster");
    const mapping = canvas ?? moodle;
    if (!source || !mapping) throw new Error("The course roster is unavailable for Private Chat.");
    const request = { course_id: courseId, _morrow: { source_binding_id: sourceBindingId } };
    const binding = await this.verifiedBrowserBinding(mapping, request, { signal });
    const context = binding.provider === "moodle" && moodle
      ? await this.moodleLearnerContextForBinding(moodle, sourceBindingId, courseId, binding, { signal })
      : binding.provider === "canvas" && canvas
        ? await this.canvasLearnerContextForBinding(canvas, sourceBindingId, courseId, binding, { signal })
        : null;
    if (!context) throw new Error("The course roster is unavailable for Private Chat.");
    const identities = context.learnerRoster.identities(context.learnerScope);
    const { labels } = this.learnerVault.prepareTextReferences(context.learnerScope, identities);
    const byId = new Map(identities.map((identity, index) => [identity.id, labels[index]!]));
    return Object.fromEntries(learnerIds.map((id) => {
      const label = byId.get(id);
      if (!label) throw new Error("A student in this Private Chat message is not on the current course roster.");
      return [id, label];
    }));
  }

  private async resolveCurrentEditAuthorization(
    mapping: CatalogTool,
    request: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<EffectAuthorization> {
    try {
      return (await this.currentEffectAuthority(mapping, request, options)).authorization;
    } catch {
      options.signal?.throwIfAborted();
      return REVIEW_AUTHORIZATION;
    }
  }

  resultPage(handle: string, offset?: number, limit?: number, audience?: string): JsonObject {
    return this.resultArtifacts.page(handle, offset, limit, audience) as unknown as JsonObject;
  }

  bindResultArtifactAudience(value: JsonObject, audience: string): JsonObject {
    this.resultArtifacts.bindAudience(value, audience);
    return value;
  }

  private resolveResultArtifact(result: JsonObject): JsonObject {
    return resolveResultArtifact(result, (handle, offset) => this.resultArtifacts.page(handle, offset));
  }

  private outputPrivacy(mapping: CatalogTool) {
    const upstream = this.config.upstreams.find((candidate) => candidate.id === mapping.upstreamId);
    return upstream?.outputPrivacy[mapping.upstreamName] || upstream?.outputPrivacyDefault;
  }

  /**
   * A browser list read stops at its own page bound and says so on the source
   * result. Morrow's internal readers already refuse a truncated list, so the
   * public result must not present the same rows as the complete set.
   */
  private sourceListLimitations(raw: JsonObject): readonly string[] {
    const connector = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = connector && isJsonObject(connector.result) ? connector.result : null;
    if (raw.isError === true
      || connector?.schema !== "morrow.canvas-connector.result.v1"
      || connector.commandKind !== "invoke_read"
      || browser?.schema !== "morrow.canvas-browser-result.v1"
      || browser.ok !== true
      || browser.truncated !== true) return [];
    const unread = Number.isSafeInteger(browser.morrow_unread_pages) && Number(browser.morrow_unread_pages) >= 1
      ? Number(browser.morrow_unread_pages)
      : null;
    const bound = unread === null
      ? "This list stops at the page bound for this read."
      : `This list stops at the page bound for this read and leaves ${unread} more provider page${unread === 1 ? "" : "s"} unread.`;
    const next = typeof browser.morrow_next_page === "string" && browser.morrow_next_page.length > 0
      ? "Repeat this read with _morrow.list_resume.next_page set to the returned morrow_next_page to read the remaining pages."
      : "Repeat this read with _morrow.list_resume set to {} to receive a continuation for the remaining pages.";
    return [`${bound} ${next} Do not treat these entries as the complete set until every page is read.`];
  }

  private allowUnrosteredCanvasIdentities(mapping: CatalogTool): boolean {
    // A site request can return people from any course on the site, and only the selected course's
    // roster can give them tokens, so everyone else is removed from the result.
    return mapping.capability?.provider === "canvas"
      && (mapping.annotations?.readOnlyHint === true
        || mapping.capability.authority.dataClass === "course"
        || mapping.capability.authority.scopeClass === "site");
  }

  private exactString(value: unknown, maximum = 500): string | null {
    if (typeof value !== "string") return null;
    const normalized = value.trim();
    return normalized && normalized.length <= maximum ? normalized : null;
  }

  private requestCourseId(value: Readonly<Record<string, unknown>>): string | null {
    const direct = value.course_id ?? value.courseId;
    const guard = direct == null && isJsonObject(value.morrow_item_bank_guard)
      && value.morrow_item_bank_guard.kind === "item_bank_entry_image_alt"
      ? value.morrow_item_bank_guard
      : null;
    // A legacy guarded Item Bank request has no generic top-level course
    // argument. Keep reading its frozen course only when projecting a saved
    // historical record. Current Item Bank writes are held before dispatch.
    const candidate = direct ?? guard?.course_id;
    if (typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate > 0) return String(candidate);
    const normalized = this.exactString(candidate, 30);
    return normalized && (/^[1-9][0-9]{0,18}$/u.test(normalized) || /^_[1-9][0-9]{0,18}_[1-9][0-9]{0,18}$/u.test(normalized)) ? normalized : null;
  }

  private requestSourceBindingId(value: Readonly<Record<string, unknown>>): string | null {
    const direct = this.exactString(value.source_binding_id ?? value.sourceBindingId, 160);
    if (direct) return direct;
    const routing = isJsonObject(value._morrow) ? value._morrow : null;
    return routing ? this.exactString(routing.source_binding_id ?? routing.sourceBindingId, 160) : null;
  }

  private canvasRosterTool(mapping: CatalogTool): CatalogTool | null {
    const matches = this.catalog.tools.filter((candidate) => (
      candidate.upstreamId === mapping.upstreamId
      && candidate.upstreamName === "canvas_list_users_in_course_users"
      && candidate.annotations?.readOnlyHint === true
      && candidate.capability?.route.backend === "canvas-connector"
    ));
    return matches.length === 1 ? matches[0]! : null;
  }

  private moodleRosterTool(mapping: CatalogTool): CatalogTool | null {
    const matches = this.catalog.tools.filter((candidate) => (
      candidate.upstreamId === mapping.upstreamId
      && candidate.upstreamName === "moodle_get_course_participant_roster"
      && candidate.annotations?.readOnlyHint === true
      && candidate.capability?.provider === "moodle"
      && candidate.capability?.route.backend === "canvas-connector"
    ));
    return matches.length === 1 ? matches[0]! : null;
  }

  private moodleEnrolmentCandidateTool(mapping: CatalogTool): CatalogTool | null {
    const matches = this.catalog.tools.filter((candidate) => (
      candidate.upstreamId === mapping.upstreamId
      && candidate.upstreamName === PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL
      && candidate.annotations?.readOnlyHint === true
      && candidate.capability?.provider === "moodle"
      && candidate.capability?.route.backend === "canvas-connector"
    ));
    return matches.length === 1 ? matches[0]! : null;
  }

  private privateMoodleEnrolmentCandidate(
    value: JsonObject,
    expectedCourseId: string,
  ): Readonly<{ userId: string; proof: JsonObject }> {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const browser = structured && isJsonObject(structured.result) ? structured.result : null;
    const data = browser && isJsonObject(browser.data) ? browser.data : null;
    const candidate = data && isJsonObject(data.candidate) ? data.candidate : null;
    const match = data && isJsonObject(data.match) ? data.match : null;
    const proof = data && isJsonObject(data.proof) ? data.proof : null;
    const userId = candidate && typeof candidate.user_id === "string" ? candidate.user_id : "";
    if (value.isError === true || structured?.schema !== "morrow.canvas-connector.result.v1"
      || structured.ok !== true || structured.provider !== "moodle"
      || structured.toolName !== PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL
      || structured.operationKey !== PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION
      || structured.commandKind !== "invoke_read"
      || browser?.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.complete !== true || browser.provider !== "moodle"
      || data?.schema !== "morrow.moodle-enrolment-candidate.private.v1" || data.provider !== "moodle"
      || String(data.course_id) !== expectedCourseId || !/^[1-9][0-9]{0,18}$/u.test(userId)
      || match?.kind !== "exact_native_query" || match.candidate_count !== 1
      || proof?.method !== "native_manual_enrolment_candidate_search"
      || proof.route !== "/enrol/manual/manage.php" || proof.complete !== true
      || proof.dispatch_count !== 0 || proof.read_request_count !== 2 || proof.candidate_limit !== 100) {
      throw new Error("moodle_enrolment_candidate_result_invalid");
    }
    return {
      userId,
      proof: {
        method: "native_manual_enrolment_candidate_search",
        route: "/enrol/manual/manage.php",
        complete: true,
        dispatch_count: 0,
        read_request_count: 2,
        candidate_limit: 100,
      },
    };
  }

  async findMoodleEnrolmentCandidate(
    value: unknown,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    try {
      if (!isJsonObject(value)) throw new TypeError("moodle_enrolment_candidate_request_invalid");
      const courseId = this.requestCourseId(value);
      const sourceBindingId = this.requestSourceBindingId(value);
      const query = typeof value.query === "string" ? value.query : "";
      if (!courseId || !sourceBindingId || !/^[A-Za-z0-9_.:@-]{1,160}$/u.test(sourceBindingId)
        || query.length < 1 || query.length > 200 || query !== query.trim()
        || /[\u0000-\u001f\u007f]/u.test(query)) {
        throw new TypeError("moodle_enrolment_candidate_request_invalid");
      }
      options.signal?.throwIfAborted();
      const candidates = this.catalog.tools.filter((candidate) => (
        candidate.upstreamName === PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL
        && candidate.annotations?.readOnlyHint === true
        && candidate.capability?.provider === "moodle"
        && candidate.capability?.route.backend === "canvas-connector"
      ));
      if (candidates.length !== 1) throw new Error("moodle_enrolment_candidate_source_unavailable");
      const mapping = candidates[0]!;
      const binding = await this.verifiedBrowserBinding(mapping, value, options, "moodle");
      const scope = this.moodleBindingScope(binding, sourceBindingId, courseId);
      if (!scope) throw new Error("moodle_enrolment_candidate_binding_unavailable");
      const source = await this.callSourceOwned(mapping.publicName, {
        course_id: Number(courseId),
        query,
        _morrow: { source_binding_id: sourceBindingId },
      }, options);
      const candidate = this.privateMoodleEnrolmentCandidate(source, courseId);
      const candidateToken = this.learnerVault.tokenize(scope, { id: candidate.userId, name: query });
      return canonicalMorrowResult({
        result: {
          content: [{ type: "text", text: "Morrow found one exact enrolment candidate for this course." }],
          structuredContent: {
            schema: "morrow.moodle-enrolment-candidate.v1",
            course_id: Number(courseId),
            candidate_token: candidateToken,
            match: { kind: "exact_native_query", candidate_count: 1 },
            proof: candidate.proof,
          },
        },
        tool: PUBLIC_MOODLE_ENROLMENT_CANDIDATE_TOOL,
        backend: mapping.upstreamId,
        phase: "read",
        verificationStatus: "not_applicable",
      });
    } catch (error) {
      return canonicalMorrowResult({
        result: {
          content: [{ type: "text", text: "Morrow could not find one exact enrolment candidate for this course." }],
          isError: true,
          structuredContent: {
            schema: "morrow.problem.v1",
            code: "moodle_enrolment_candidate_unavailable",
            detailDigest: sha256Text(error instanceof Error ? `${error.name}:${error.message}` : String(error)),
          },
        },
        tool: PUBLIC_MOODLE_ENROLMENT_CANDIDATE_TOOL,
        phase: "read",
        verificationStatus: "not_applicable",
      });
    }
  }

  private isCanvasClassicQuizSubmissionSummary(mapping: CatalogTool): boolean {
    return mapping.upstreamName === CANVAS_CLASSIC_QUIZ_SUBMISSION_SUMMARY_TOOL
      && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "canvas"
      && isCanvasConnector(mapping);
  }

  private canvasClassicQuizSubmissionSummaryRequest(
    request: Readonly<Record<string, unknown>>,
  ): Readonly<{ courseId: string; quizId: string }> | null {
    const courseId = this.requestCourseId(request);
    const quizId = request.quiz_id;
    return courseId && typeof quizId === "string" && /^[1-9][0-9]{0,18}$/u.test(quizId)
      ? { courseId, quizId }
      : null;
  }

  private async publicCanvasClassicQuizSubmissionSummary(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const target = this.canvasClassicQuizSubmissionSummaryRequest(request);
    if (!target) throw new Error("canvas_classic_quiz_submission_summary_invalid");
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "canvas");
    if (binding.courseId !== target.courseId) throw new Error("canvas_classic_quiz_submission_summary_invalid");
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "canvas" || source.toolName !== CANVAS_CLASSIC_QUIZ_SUBMISSION_SUMMARY_TOOL
      || source.operationKey !== CANVAS_CLASSIC_QUIZ_SUBMISSION_SUMMARY_OPERATION || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "canvas" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error("canvas_classic_quiz_submission_summary_invalid");
    }
    const summary = projectCanvasClassicQuizSubmissionSummaryBrowserResult(browser.data, {
      courseId: target.courseId,
      quizId: target.quizId,
    });
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current aggregate Canvas Classic Quiz submission summary." }],
        structuredContent: summary,
      },
    });
  }

  private isCanvasClassicQuizSubmissionSummaryEgress(value: JsonObject): boolean {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    return structured?.schema === "morrow.result.v1"
      && structured.tool === CANVAS_CLASSIC_QUIZ_SUBMISSION_SUMMARY_TOOL
      && result?.schema === "morrow.result.v1"
      && result.tool === CANVAS_CLASSIC_QUIZ_SUBMISSION_SUMMARY_TOOL
      && isJsonObject(result.data);
  }

  private publicCanvasClassicQuizSubmissionSummaryEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
  ): JsonObject {
    const target = this.canvasClassicQuizSubmissionSummaryRequest(request);
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (!target) throw new Error("canvas_classic_quiz_submission_summary_request_invalid");
    if (!structured || structured.schema !== "morrow.result.v1" || structured.tool !== CANVAS_CLASSIC_QUIZ_SUBMISSION_SUMMARY_TOOL
      || !result || result.schema !== "morrow.result.v1" || result.tool !== CANVAS_CLASSIC_QUIZ_SUBMISSION_SUMMARY_TOOL
      || !isJsonObject(result.data)) throw new Error("canvas_classic_quiz_submission_summary_result_invalid");
    const summary = projectCanvasClassicQuizSubmissionSummaryBrowserResult(result.data, {
      courseId: target.courseId,
      quizId: target.quizId,
    });
    const output = canonicalMorrowResult({
      tool: CANVAS_CLASSIC_QUIZ_SUBMISSION_SUMMARY_TOOL,
      backend: typeof structured.backend === "string" ? structured.backend : "gateway",
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current aggregate Canvas Classic Quiz submission summary." }],
        structuredContent: summary,
      },
    });
    const meta = isJsonObject(value._meta) && isJsonObject(value._meta["io.morrow/gateway"])
      ? value._meta["io.morrow/gateway"]
      : null;
    if (meta) output._meta = { "io.morrow/gateway": structuredClone(meta) };
    return output;
  }

  /**
   * The three aggregate-only Canvas course reads share one dispatch. Each one
   * returns counts that the page produced before anything crossed the bridge,
   * and the projection below rebuilds the aggregate from fixed fields, so a
   * browser result that still carried a learner row could not publish it.
   */
  private canvasCourseSummaryRouteFor(mapping: CatalogTool): CanvasCourseSummaryRoute | null {
    return mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "canvas"
      && isCanvasConnector(mapping)
      ? canvasCourseSummaryRoute(mapping.upstreamName)
      : null;
  }

  private canvasCourseSummaryTarget(
    route: CanvasCourseSummaryRoute,
    request: Readonly<Record<string, unknown>>,
  ): Readonly<{ courseId: string; expected: ReturnType<CanvasCourseSummaryRoute["expectation"]> }> | null {
    const courseId = this.requestCourseId(request);
    if (!courseId || !/^[1-9][0-9]{0,18}$/u.test(courseId)) return null;
    const expected = route.expectation(courseId, request);
    return expected ? { courseId, expected } : null;
  }

  private async publicCanvasCourseSummary(
    route: CanvasCourseSummaryRoute,
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const target = this.canvasCourseSummaryTarget(route, request);
    if (!target?.expected) throw new Error(`${route.tool}_invalid`);
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "canvas");
    if (binding.courseId !== target.courseId) throw new Error(`${route.tool}_invalid`);
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "canvas" || source.toolName !== route.tool
      || source.operationKey !== route.operation || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "canvas" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error(`${route.tool}_invalid`);
    }
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: route.text }],
        structuredContent: route.project(browser.data, target.expected),
      },
    });
  }

  private canvasCourseSummaryEgressRoute(value: JsonObject): CanvasCourseSummaryRoute | null {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    const route = structured ? canvasCourseSummaryRoute(structured.tool) : null;
    return route && structured?.schema === "morrow.result.v1" && result?.schema === "morrow.result.v1"
      && result.tool === route.tool && isJsonObject(result.data)
      ? route
      : null;
  }

  private publicCanvasCourseSummaryEgress(
    route: CanvasCourseSummaryRoute,
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
  ): JsonObject {
    const target = this.canvasCourseSummaryTarget(route, request);
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (!target?.expected) throw new Error(`${route.tool}_request_invalid`);
    if (!structured || structured.schema !== "morrow.result.v1" || structured.tool !== route.tool
      || !result || result.schema !== "morrow.result.v1" || result.tool !== route.tool
      || !isJsonObject(result.data)) throw new Error(`${route.tool}_result_invalid`);
    const output = canonicalMorrowResult({
      tool: route.tool,
      backend: typeof structured.backend === "string" ? structured.backend : "gateway",
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: route.text }],
        structuredContent: route.project(result.data, target.expected),
      },
    });
    const meta = isJsonObject(value._meta) && isJsonObject(value._meta["io.morrow/gateway"])
      ? value._meta["io.morrow/gateway"]
      : null;
    if (meta) output._meta = { "io.morrow/gateway": structuredClone(meta) };
    return output;
  }

  private isMoodleAssignmentSubmissionSummary(mapping: CatalogTool): boolean {
    return mapping.upstreamName === MOODLE_ASSIGNMENT_SUBMISSION_SUMMARY_TOOL
      && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "moodle"
      && isCanvasConnector(mapping);
  }

  private async publicMoodleAssignmentSubmissionSummary(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const courseId = this.requestCourseId(request);
    const requestedModuleId = request.module_id;
    const moduleId = typeof requestedModuleId === "number" && Number.isSafeInteger(requestedModuleId)
      ? requestedModuleId
      : null;
    if (!courseId || moduleId === null || moduleId < 1 || !Number.isSafeInteger(Number(courseId))) {
      throw new Error("moodle_assignment_submission_summary_invalid");
    }
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    if (binding.courseId !== courseId) throw new Error("moodle_assignment_submission_summary_invalid");
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "moodle" || source.toolName !== MOODLE_ASSIGNMENT_SUBMISSION_SUMMARY_TOOL
      || source.operationKey !== MOODLE_ASSIGNMENT_SUBMISSION_SUMMARY_OPERATION || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "moodle" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error("moodle_assignment_submission_summary_invalid");
    }
    const summary = projectMoodleAssignmentSubmissionSummaryBrowserResult(browser.data, {
      courseId: Number(courseId),
      moduleId,
    });
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current aggregate Moodle Assignment submission summary." }],
        structuredContent: summary,
      },
    });
  }

  private isMoodleAssignmentSubmissionSummaryEgress(value: JsonObject): boolean {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    return structured?.schema === "morrow.result.v1"
      && structured.tool === MOODLE_ASSIGNMENT_SUBMISSION_SUMMARY_TOOL
      && result?.schema === "morrow.result.v1"
      && result.tool === MOODLE_ASSIGNMENT_SUBMISSION_SUMMARY_TOOL
      && isJsonObject(result.data);
  }

  private publicMoodleAssignmentSubmissionSummaryEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
  ): JsonObject {
    const courseId = this.requestCourseId(request);
    const requestedModuleId = request.module_id;
    const moduleId = typeof requestedModuleId === "number" && Number.isSafeInteger(requestedModuleId)
      ? requestedModuleId
      : null;
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (!courseId || moduleId === null || moduleId < 1 || !Number.isSafeInteger(Number(courseId))) {
      throw new Error("moodle_assignment_submission_summary_request_invalid");
    }
    if (!structured || structured.schema !== "morrow.result.v1" || structured.tool !== MOODLE_ASSIGNMENT_SUBMISSION_SUMMARY_TOOL
      || !result || result.schema !== "morrow.result.v1" || result.tool !== MOODLE_ASSIGNMENT_SUBMISSION_SUMMARY_TOOL
      || !isJsonObject(result.data)) throw new Error("moodle_assignment_submission_summary_result_invalid");
    const summary = projectMoodleAssignmentSubmissionSummaryBrowserResult(result.data, {
      courseId: Number(courseId),
      moduleId,
    });
    const output = canonicalMorrowResult({
      tool: MOODLE_ASSIGNMENT_SUBMISSION_SUMMARY_TOOL,
      backend: typeof structured.backend === "string" ? structured.backend : "gateway",
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current aggregate Moodle Assignment submission summary." }],
        structuredContent: summary,
      },
    });
    const meta = isJsonObject(value._meta) && isJsonObject(value._meta["io.morrow/gateway"])
      ? value._meta["io.morrow/gateway"]
      : null;
    if (meta) output._meta = { "io.morrow/gateway": structuredClone(meta) };
    return output;
  }

  private isMoodleQuizAttemptSummary(mapping: CatalogTool): boolean {
    return mapping.upstreamName === MOODLE_QUIZ_ATTEMPT_SUMMARY_TOOL
      && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "moodle"
      && isCanvasConnector(mapping);
  }

  private async publicMoodleQuizAttemptSummary(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const courseId = this.requestCourseId(request);
    const requestedModuleId = request.module_id;
    const moduleId = typeof requestedModuleId === "number" && Number.isSafeInteger(requestedModuleId)
      ? requestedModuleId
      : null;
    if (!courseId || moduleId === null || moduleId < 1 || !Number.isSafeInteger(Number(courseId))) {
      throw new Error("moodle_quiz_attempt_summary_invalid");
    }
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    if (binding.courseId !== courseId) throw new Error("moodle_quiz_attempt_summary_invalid");
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "moodle" || source.toolName !== MOODLE_QUIZ_ATTEMPT_SUMMARY_TOOL
      || source.operationKey !== MOODLE_QUIZ_ATTEMPT_SUMMARY_OPERATION || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "moodle" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error("moodle_quiz_attempt_summary_invalid");
    }
    const summary = projectMoodleQuizAttemptSummaryBrowserResult(browser.data, {
      courseId: Number(courseId),
      moduleId,
    });
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current aggregate Moodle Quiz attempt summary." }],
        structuredContent: summary,
      },
    });
  }

  private isMoodleQuizAttemptSummaryEgress(value: JsonObject): boolean {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    return structured?.schema === "morrow.result.v1"
      && structured.tool === MOODLE_QUIZ_ATTEMPT_SUMMARY_TOOL
      && result?.schema === "morrow.result.v1"
      && result.tool === MOODLE_QUIZ_ATTEMPT_SUMMARY_TOOL
      && isJsonObject(result.data);
  }

  private publicMoodleQuizAttemptSummaryEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
  ): JsonObject {
    const courseId = this.requestCourseId(request);
    const requestedModuleId = request.module_id;
    const moduleId = typeof requestedModuleId === "number" && Number.isSafeInteger(requestedModuleId)
      ? requestedModuleId
      : null;
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (!courseId || moduleId === null || moduleId < 1 || !Number.isSafeInteger(Number(courseId))) {
      throw new Error("moodle_quiz_attempt_summary_request_invalid");
    }
    if (!structured || structured.schema !== "morrow.result.v1" || structured.tool !== MOODLE_QUIZ_ATTEMPT_SUMMARY_TOOL
      || !result || result.schema !== "morrow.result.v1" || result.tool !== MOODLE_QUIZ_ATTEMPT_SUMMARY_TOOL
      || !isJsonObject(result.data)) throw new Error("moodle_quiz_attempt_summary_result_invalid");
    const summary = projectMoodleQuizAttemptSummaryBrowserResult(result.data, {
      courseId: Number(courseId),
      moduleId,
    });
    const output = canonicalMorrowResult({
      tool: MOODLE_QUIZ_ATTEMPT_SUMMARY_TOOL,
      backend: typeof structured.backend === "string" ? structured.backend : "gateway",
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current aggregate Moodle Quiz attempt summary." }],
        structuredContent: summary,
      },
    });
    const meta = isJsonObject(value._meta) && isJsonObject(value._meta["io.morrow/gateway"])
      ? value._meta["io.morrow/gateway"]
      : null;
    if (meta) output._meta = { "io.morrow/gateway": structuredClone(meta) };
    return output;
  }

  private moodleQuizModuleTarget(
    request: Readonly<Record<string, unknown>>,
  ): Readonly<{ courseId: string; moduleId: number }> | null {
    const courseId = this.requestCourseId(request);
    const requestedModuleId = request.module_id;
    const moduleId = typeof requestedModuleId === "number" && Number.isSafeInteger(requestedModuleId)
      ? requestedModuleId
      : null;
    return courseId && moduleId !== null && moduleId > 0 && Number.isSafeInteger(Number(courseId))
      ? { courseId, moduleId }
      : null;
  }

  private moodleQuizAttemptTarget(
    request: Readonly<Record<string, unknown>>,
  ): Readonly<{ courseId: string; moduleId: number; attemptId: number }> | null {
    const target = this.moodleQuizModuleTarget(request);
    const requestedAttemptId = request.attempt_id;
    const attemptId = typeof requestedAttemptId === "number" && Number.isSafeInteger(requestedAttemptId)
      ? requestedAttemptId
      : null;
    return target && attemptId !== null && attemptId > 0 ? { ...target, attemptId } : null;
  }

  private isMoodleQuizAttempt(mapping: CatalogTool): boolean {
    return mapping.upstreamName === MOODLE_QUIZ_ATTEMPT_TOOL
      && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "moodle"
      && isCanvasConnector(mapping);
  }

  /**
   * The only Moodle Quiz read that names one attempt, and so one learner. The
   * browser result keeps the Moodle user ID inside `learner`; this dispatch
   * registers the complete course roster first, then projects that identity to
   * a vault token. An identity that is not on the roster fails closed in the
   * roster boundary, so no attempt record is returned for a user Morrow cannot
   * place in this course.
   */
  private async publicMoodleQuizAttempt(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const target = this.moodleQuizAttemptTarget(request);
    if (!target) throw new Error("moodle_quiz_attempt_invalid");
    const sourceBindingId = this.requestSourceBindingId(request);
    if (!sourceBindingId) throw new Error("learner_roster_binding_unavailable");
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    if (binding.courseId !== target.courseId) throw new Error("moodle_quiz_attempt_invalid");
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "moodle" || source.toolName !== MOODLE_QUIZ_ATTEMPT_TOOL
      || source.operationKey !== MOODLE_QUIZ_ATTEMPT_OPERATION || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "moodle" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error("moodle_quiz_attempt_invalid");
    }
    const expected = { courseId: Number(target.courseId), moduleId: target.moduleId, attemptId: target.attemptId };
    const bound = projectMoodleQuizAttemptBrowserResult(browser.data, expected);
    const learner = await this.moodleLearnerContextForBinding(mapping, sourceBindingId, target.courseId, binding, options);
    const record = projectPublicMoodleQuizAttemptResult(redactLearnerEgress(bound, learner) as JsonObject, expected);
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read one exact Moodle Quiz attempt from the Quiz report route." }],
        structuredContent: record,
      },
    });
  }

  private isMoodleQuizAttemptEgress(value: JsonObject): boolean {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    return structured?.schema === "morrow.result.v1"
      && structured.tool === MOODLE_QUIZ_ATTEMPT_TOOL
      && result?.schema === "morrow.result.v1"
      && result.tool === MOODLE_QUIZ_ATTEMPT_TOOL
      && isJsonObject(result.data);
  }

  private publicMoodleQuizAttemptEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
  ): JsonObject {
    const target = this.moodleQuizAttemptTarget(request);
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (!target) throw new Error("moodle_quiz_attempt_request_invalid");
    if (!structured || structured.schema !== "morrow.result.v1" || structured.tool !== MOODLE_QUIZ_ATTEMPT_TOOL
      || !result || result.schema !== "morrow.result.v1" || result.tool !== MOODLE_QUIZ_ATTEMPT_TOOL
      || !isJsonObject(result.data)) throw new Error("moodle_quiz_attempt_result_invalid");
    // The public record carries a vault token and no Moodle user ID, so egress
    // proves the bounded record and the token shape, not the requested user.
    const record = projectPublicMoodleQuizAttemptResult(result.data, {
      courseId: Number(target.courseId),
      moduleId: target.moduleId,
      attemptId: target.attemptId,
    });
    const output = canonicalMorrowResult({
      tool: MOODLE_QUIZ_ATTEMPT_TOOL,
      backend: typeof structured.backend === "string" ? structured.backend : "gateway",
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read one exact Moodle Quiz attempt from the Quiz report route." }],
        structuredContent: record,
      },
    });
    const meta = isJsonObject(value._meta) && isJsonObject(value._meta["io.morrow/gateway"])
      ? value._meta["io.morrow/gateway"]
      : null;
    if (meta) output._meta = { "io.morrow/gateway": structuredClone(meta) };
    return output;
  }

  private isMoodleQuizManualGradingQueue(mapping: CatalogTool): boolean {
    return mapping.upstreamName === MOODLE_QUIZ_MANUAL_GRADING_QUEUE_TOOL
      && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "moodle"
      && isCanvasConnector(mapping);
  }

  /**
   * The manual grading index names no learner, so this read stays aggregate:
   * the projection rebuilds every count from the listed question rows and
   * carries no other source field.
   */
  private async publicMoodleQuizManualGradingQueue(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const target = this.moodleQuizModuleTarget(request);
    if (!target) throw new Error("moodle_quiz_manual_grading_queue_invalid");
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    if (binding.courseId !== target.courseId) throw new Error("moodle_quiz_manual_grading_queue_invalid");
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "moodle" || source.toolName !== MOODLE_QUIZ_MANUAL_GRADING_QUEUE_TOOL
      || source.operationKey !== MOODLE_QUIZ_MANUAL_GRADING_QUEUE_OPERATION || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "moodle" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error("moodle_quiz_manual_grading_queue_invalid");
    }
    const queue = projectMoodleQuizManualGradingQueueBrowserResult(browser.data, {
      courseId: Number(target.courseId),
      moduleId: target.moduleId,
    });
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current Moodle Quiz manual grading queue." }],
        structuredContent: queue,
      },
    });
  }

  private isMoodleQuizManualGradingQueueEgress(value: JsonObject): boolean {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    return structured?.schema === "morrow.result.v1"
      && structured.tool === MOODLE_QUIZ_MANUAL_GRADING_QUEUE_TOOL
      && result?.schema === "morrow.result.v1"
      && result.tool === MOODLE_QUIZ_MANUAL_GRADING_QUEUE_TOOL
      && isJsonObject(result.data);
  }

  private publicMoodleQuizManualGradingQueueEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
  ): JsonObject {
    const target = this.moodleQuizModuleTarget(request);
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (!target) throw new Error("moodle_quiz_manual_grading_queue_request_invalid");
    if (!structured || structured.schema !== "morrow.result.v1" || structured.tool !== MOODLE_QUIZ_MANUAL_GRADING_QUEUE_TOOL
      || !result || result.schema !== "morrow.result.v1" || result.tool !== MOODLE_QUIZ_MANUAL_GRADING_QUEUE_TOOL
      || !isJsonObject(result.data)) throw new Error("moodle_quiz_manual_grading_queue_result_invalid");
    const queue = projectMoodleQuizManualGradingQueueBrowserResult(result.data, {
      courseId: Number(target.courseId),
      moduleId: target.moduleId,
    });
    const output = canonicalMorrowResult({
      tool: MOODLE_QUIZ_MANUAL_GRADING_QUEUE_TOOL,
      backend: typeof structured.backend === "string" ? structured.backend : "gateway",
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current Moodle Quiz manual grading queue." }],
        structuredContent: queue,
      },
    });
    const meta = isJsonObject(value._meta) && isJsonObject(value._meta["io.morrow/gateway"])
      ? value._meta["io.morrow/gateway"]
      : null;
    if (meta) output._meta = { "io.morrow/gateway": structuredClone(meta) };
    return output;
  }

  private isMoodleQuizRegradeReport(mapping: CatalogTool): boolean {
    return mapping.upstreamName === MOODLE_QUIZ_REGRADE_REPORT_TOOL
      && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "moodle"
      && isCanvasConnector(mapping);
  }

  /**
   * The regrade read names no learner and no attempt. The projection requires
   * the browser to state that it sent no session key and no regrade parameter,
   * which is what keeps this route a read.
   */
  private async publicMoodleQuizRegradeReport(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const target = this.moodleQuizModuleTarget(request);
    if (!target) throw new Error("moodle_quiz_regrade_report_invalid");
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    if (binding.courseId !== target.courseId) throw new Error("moodle_quiz_regrade_report_invalid");
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "moodle" || source.toolName !== MOODLE_QUIZ_REGRADE_REPORT_TOOL
      || source.operationKey !== MOODLE_QUIZ_REGRADE_REPORT_OPERATION || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "moodle" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error("moodle_quiz_regrade_report_invalid");
    }
    const report = projectMoodleQuizRegradeReportBrowserResult(browser.data, {
      courseId: Number(target.courseId),
      moduleId: target.moduleId,
    });
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current Moodle Quiz regrade state. It started no regrade." }],
        structuredContent: report,
      },
    });
  }

  private isMoodleQuizRegradeReportEgress(value: JsonObject): boolean {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    return structured?.schema === "morrow.result.v1"
      && structured.tool === MOODLE_QUIZ_REGRADE_REPORT_TOOL
      && result?.schema === "morrow.result.v1"
      && result.tool === MOODLE_QUIZ_REGRADE_REPORT_TOOL
      && isJsonObject(result.data);
  }

  private publicMoodleQuizRegradeReportEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
  ): JsonObject {
    const target = this.moodleQuizModuleTarget(request);
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (!target) throw new Error("moodle_quiz_regrade_report_request_invalid");
    if (!structured || structured.schema !== "morrow.result.v1" || structured.tool !== MOODLE_QUIZ_REGRADE_REPORT_TOOL
      || !result || result.schema !== "morrow.result.v1" || result.tool !== MOODLE_QUIZ_REGRADE_REPORT_TOOL
      || !isJsonObject(result.data)) throw new Error("moodle_quiz_regrade_report_result_invalid");
    const report = projectMoodleQuizRegradeReportBrowserResult(result.data, {
      courseId: Number(target.courseId),
      moduleId: target.moduleId,
    });
    const output = canonicalMorrowResult({
      tool: MOODLE_QUIZ_REGRADE_REPORT_TOOL,
      backend: typeof structured.backend === "string" ? structured.backend : "gateway",
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current Moodle Quiz regrade state. It started no regrade." }],
        structuredContent: report,
      },
    });
    const meta = isJsonObject(value._meta) && isJsonObject(value._meta["io.morrow/gateway"])
      ? value._meta["io.morrow/gateway"]
      : null;
    if (meta) output._meta = { "io.morrow/gateway": structuredClone(meta) };
    return output;
  }

  private isMoodleForumActivitySummary(mapping: CatalogTool): boolean {
    return mapping.upstreamName === MOODLE_FORUM_ACTIVITY_SUMMARY_TOOL
      && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "moodle"
      && isCanvasConnector(mapping);
  }

  private async publicMoodleForumActivitySummary(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const courseId = this.requestCourseId(request);
    const requestedModuleId = request.module_id;
    const moduleId = typeof requestedModuleId === "number" && Number.isSafeInteger(requestedModuleId)
      ? requestedModuleId
      : null;
    if (!courseId || moduleId === null || moduleId < 1 || !Number.isSafeInteger(Number(courseId))) {
      throw new Error("moodle_forum_activity_summary_invalid");
    }
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    if (binding.courseId !== courseId) throw new Error("moodle_forum_activity_summary_invalid");
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "moodle" || source.toolName !== MOODLE_FORUM_ACTIVITY_SUMMARY_TOOL
      || source.operationKey !== MOODLE_FORUM_ACTIVITY_SUMMARY_OPERATION || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "moodle" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error("moodle_forum_activity_summary_invalid");
    }
    const summary = projectMoodleForumActivitySummaryBrowserResult(browser.data, {
      courseId: Number(courseId),
      moduleId,
    });
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current aggregate Moodle Forum activity summary." }],
        structuredContent: summary,
      },
    });
  }

  private isMoodleForumActivitySummaryEgress(value: JsonObject): boolean {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    return structured?.schema === "morrow.result.v1"
      && structured.tool === MOODLE_FORUM_ACTIVITY_SUMMARY_TOOL
      && result?.schema === "morrow.result.v1"
      && result.tool === MOODLE_FORUM_ACTIVITY_SUMMARY_TOOL
      && isJsonObject(result.data);
  }

  private publicMoodleForumActivitySummaryEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
  ): JsonObject {
    const courseId = this.requestCourseId(request);
    const requestedModuleId = request.module_id;
    const moduleId = typeof requestedModuleId === "number" && Number.isSafeInteger(requestedModuleId)
      ? requestedModuleId
      : null;
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (!courseId || moduleId === null || moduleId < 1 || !Number.isSafeInteger(Number(courseId))) {
      throw new Error("moodle_forum_activity_summary_request_invalid");
    }
    if (!structured || structured.schema !== "morrow.result.v1" || structured.tool !== MOODLE_FORUM_ACTIVITY_SUMMARY_TOOL
      || !result || result.schema !== "morrow.result.v1" || result.tool !== MOODLE_FORUM_ACTIVITY_SUMMARY_TOOL
      || !isJsonObject(result.data)) throw new Error("moodle_forum_activity_summary_result_invalid");
    // The public summary carries no course, module, or Forum identifier, so the request
    // target is checked for shape here and compared against the source only at dispatch.
    const summary = projectPublicMoodleForumActivitySummaryResult(result.data);
    const output = canonicalMorrowResult({
      tool: MOODLE_FORUM_ACTIVITY_SUMMARY_TOOL,
      backend: typeof structured.backend === "string" ? structured.backend : "gateway",
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current aggregate Moodle Forum activity summary." }],
        structuredContent: summary,
      },
    });
    const meta = isJsonObject(value._meta) && isJsonObject(value._meta["io.morrow/gateway"])
      ? value._meta["io.morrow/gateway"]
      : null;
    if (meta) output._meta = { "io.morrow/gateway": structuredClone(meta) };
    return output;
  }

  private isMoodleQuestionBankImpactScope(mapping: CatalogTool): boolean {
    return mapping.upstreamName === MOODLE_QUESTION_BANK_IMPACT_SCOPE_TOOL
      && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "moodle"
      && isCanvasConnector(mapping);
  }

  /**
   * Re-validates the enumerated Question Bank impact scope before it leaves the
   * runtime. The projection recomputes the incomplete verdict from the slots
   * themselves, so a browser result cannot report a complete scope that its own
   * stored references contradict. A complete scope authorizes no write; every
   * Question Bank creation and update stays held in the connector.
   */
  private async publicMoodleQuestionBankImpactScope(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const courseId = this.requestCourseId(request);
    if (!courseId || !Number.isSafeInteger(Number(courseId))) throw new Error("moodle_question_bank_impact_scope_invalid");
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    if (binding.courseId !== courseId) throw new Error("moodle_question_bank_impact_scope_invalid");
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "moodle" || source.toolName !== MOODLE_QUESTION_BANK_IMPACT_SCOPE_TOOL
      || source.operationKey !== MOODLE_QUESTION_BANK_IMPACT_SCOPE_OPERATION || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "moodle" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error("moodle_question_bank_impact_scope_invalid");
    }
    const scope = projectMoodleQuestionBankImpactScopeBrowserResult(browser.data, { courseId: Number(courseId) });
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{
          type: "text",
          text: scope.status === "complete"
            ? "Morrow enumerated every stored Moodle Question Bank reference it could read in this course. Question Bank writes stay held."
            : "Morrow could not enumerate every stored Moodle Question Bank reference in this course. The result names each gap. Question Bank writes stay held.",
        }],
        structuredContent: scope,
      },
    });
  }

  /**
   * The Moodle Choice, Feedback, and Database child-record reads. Each one
   * returns course content or aggregate counts, so one projection covers them
   * all; the projection rebuilds every field and refuses a per-learner
   * projection of an anonymous Feedback by name.
   */
  private moodleActivityContentRead(mapping: CatalogTool): MoodleActivityContentRead | null {
    const read = moodleActivityContentReadByTool(mapping.upstreamName);
    return read && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "moodle" && isCanvasConnector(mapping)
      ? read
      : null;
  }

  private async publicMoodleActivityContentRead(
    read: MoodleActivityContentRead,
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const invalid = `${read.tool.replace(/^moodle_get_/u, "moodle_")}_invalid`;
    // These reads take the same {course_id, module_id} target as the SCORM reads.
    const target = this.moodleScormModuleTarget(request);
    if (!target) throw new Error(invalid);
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    if (binding.courseId !== target.courseId) throw new Error(invalid);
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "moodle" || source.toolName !== read.tool
      || source.operationKey !== read.operation || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "moodle" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error(invalid);
    }
    const projected = projectMoodleActivityContentBrowserResult(read, browser.data, {
      courseId: Number(target.courseId),
      moduleId: target.moduleId,
    });
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: read.summary }],
        structuredContent: projected,
      },
    });
  }

  private moodleActivityContentReadEgress(value: JsonObject): MoodleActivityContentRead | null {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (structured?.schema !== "morrow.result.v1" || result?.schema !== "morrow.result.v1"
      || !isJsonObject(result.data) || structured.tool !== result.tool) return null;
    const read = moodleActivityContentReadByTool(structured.tool);
    return read && read.learnerAggregate ? read : null;
  }

  private publicMoodleActivityContentReadEgress(
    read: MoodleActivityContentRead,
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
  ): JsonObject {
    const prefix = read.tool.replace(/^moodle_get_/u, "moodle_");
    const target = this.moodleScormModuleTarget(request);
    if (!target) throw new Error(`${prefix}_request_invalid`);
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (!structured || !result || !isJsonObject(result.data)) throw new Error(`${prefix}_result_invalid`);
    const projected = projectMoodleActivityContentBrowserResult(read, result.data, {
      courseId: Number(target.courseId),
      moduleId: target.moduleId,
    });
    const output = canonicalMorrowResult({
      tool: read.tool,
      backend: typeof structured.backend === "string" ? structured.backend : "gateway",
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: read.summary }],
        structuredContent: projected,
      },
    });
    const meta = isJsonObject(value._meta) && isJsonObject(value._meta["io.morrow/gateway"])
      ? value._meta["io.morrow/gateway"]
      : null;
    if (meta) output._meta = { "io.morrow/gateway": structuredClone(meta) };
    return output;
  }

  private moodleCourseReportRead(mapping: CatalogTool): MoodleCourseReportRead | null {
    const read = moodleCourseReportReadByTool(mapping.upstreamName);
    return read && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "moodle" && isCanvasConnector(mapping)
      ? read
      : null;
  }

  private moodleCourseReportTarget(
    request: Readonly<Record<string, unknown>>,
  ): Readonly<{ courseId: string }> | null {
    const courseId = this.requestCourseId(request);
    return courseId && Number.isSafeInteger(Number(courseId)) ? { courseId } : null;
  }

  /**
   * One of Moodle's own course reports. Four of the five are aggregate and name
   * nobody. The participation report can list the people it counted, and only
   * when the request asked for it; that request registers the complete course
   * roster first and projects every identity to a vault token, so a person the
   * roster cannot place in this course fails the whole report closed.
   */
  private async publicMoodleCourseReportRead(
    read: MoodleCourseReportRead,
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const invalid = `${read.prefix}_invalid`;
    const target = this.moodleCourseReportTarget(request);
    if (!target) throw new Error(invalid);
    const namesLearners = read.learnerRows && request.include_participants === true;
    const sourceBindingId = namesLearners ? this.requestSourceBindingId(request) : null;
    if (namesLearners && !sourceBindingId) throw new Error("learner_roster_binding_unavailable");
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    if (binding.courseId !== target.courseId) throw new Error(invalid);
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "moodle" || source.toolName !== read.tool
      || source.operationKey !== read.operation || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "moodle" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error(this.moodleReadFailureCode(raw, `${read.prefix}_`, invalid));
    }
    const expected = { courseId: Number(target.courseId) };
    const bound = projectMoodleCourseReportBrowserResult(read, browser.data, expected);
    if (!namesLearners) {
      return canonicalMorrowResult({
        tool: mapping.publicName,
        backend: mapping.upstreamId,
        phase: "read",
        verificationStatus: "not_applicable",
        result: {
          content: [{ type: "text", text: read.summary }],
          structuredContent: scrubProjectedText(withoutUnrequestedParticipantIds(bound)) as JsonObject,
        },
      });
    }
    const learner = await this.moodleLearnerContextForBinding(mapping, sourceBindingId!, target.courseId, binding, options);
    const projected = projectPublicMoodleCourseReportResult(read, redactLearnerEgress(bound, learner) as JsonObject, expected);
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: { content: [{ type: "text", text: read.summary }], structuredContent: projected },
    });
  }

  private moodleCourseReportReadEgress(value: JsonObject): MoodleCourseReportRead | null {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (structured?.schema !== "morrow.result.v1" || result?.schema !== "morrow.result.v1"
      || !isJsonObject(result.data) || structured.tool !== result.tool) return null;
    return moodleCourseReportReadByTool(structured.tool);
  }

  private publicMoodleCourseReportReadEgress(
    read: MoodleCourseReportRead,
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
  ): JsonObject {
    const target = this.moodleCourseReportTarget(request);
    if (!target) throw new Error(`${read.prefix}_request_invalid`);
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (!structured || !result || !isJsonObject(result.data)) throw new Error(`${read.prefix}_result_invalid`);
    // A participation report that names people carries vault tokens by the time
    // MCP egress sees it, so egress proves the bounded report and the token
    // shape, never a Moodle user ID.
    const projected = read.learnerRows && request.include_participants === true
      ? projectPublicMoodleCourseReportResult(read, result.data, { courseId: Number(target.courseId) })
      : scrubProjectedText(withoutUnrequestedParticipantIds(projectMoodleCourseReportBrowserResult(read, result.data, { courseId: Number(target.courseId) }))) as JsonObject;
    const output = canonicalMorrowResult({
      tool: read.tool,
      backend: typeof structured.backend === "string" ? structured.backend : "gateway",
      phase: "read",
      verificationStatus: "not_applicable",
      result: { content: [{ type: "text", text: read.summary }], structuredContent: projected },
    });
    const meta = isJsonObject(value._meta) && isJsonObject(value._meta["io.morrow/gateway"])
      ? value._meta["io.morrow/gateway"]
      : null;
    if (meta) output._meta = { "io.morrow/gateway": structuredClone(meta) };
    return output;
  }

  private moodleSiteAdministrationRead(mapping: CatalogTool): MoodleSiteAdministrationRead | null {
    const read = moodleSiteAdministrationReadByTool(mapping.upstreamName);
    return read && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "moodle" && isCanvasConnector(mapping)
      ? read
      : null;
  }

  private isMoodleCourseList(mapping: CatalogTool): boolean {
    return mapping.upstreamName === MOODLE_COURSE_LIST_TOOL
      && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "moodle"
      && isCanvasConnector(mapping);
  }

  /** A site-level course page has no learner rows and needs no course roster. */
  private publicMoodleCourseList(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
  ): JsonObject {
    const expected = moodleCourseListRequest(request);
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!expected || !source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "moodle" || source.toolName !== MOODLE_COURSE_LIST_TOOL
      || source.operationKey !== MOODLE_COURSE_LIST_OPERATION || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== true || browser.provider !== "moodle" || browser.status !== 200
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error(this.moodleReadFailureCode(raw, "moodle_courses_", "moodle_courses_invalid"));
    }
    const projected = scrubProjectedText(projectMoodleCourseList(browser.data, expected)) as JsonObject;
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow listed this signed-in Moodle person's courses." }],
        structuredContent: projected,
      },
    });
  }

  private publicMoodleCourseListEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
  ): JsonObject {
    const expected = moodleCourseListRequest(request);
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (!expected || structured?.schema !== "morrow.result.v1" || structured.tool !== MOODLE_COURSE_LIST_TOOL
      || result?.schema !== "morrow.result.v1" || result.tool !== MOODLE_COURSE_LIST_TOOL || !isJsonObject(result.data)) {
      throw new Error("moodle_courses_invalid");
    }
    const projected = scrubProjectedText(projectMoodleCourseList(result.data, expected)) as JsonObject;
    const output = canonicalMorrowResult({
      tool: MOODLE_COURSE_LIST_TOOL,
      backend: typeof structured.backend === "string" ? structured.backend : "gateway",
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow listed this signed-in Moodle person's courses." }],
        structuredContent: projected,
      },
    });
    const meta = isJsonObject(value._meta) && isJsonObject(value._meta["io.morrow/gateway"])
      ? value._meta["io.morrow/gateway"]
      : null;
    if (meta) output._meta = { "io.morrow/gateway": structuredClone(meta) };
    return output;
  }

  private moodleSiteAdministrationTarget(
    request: Readonly<Record<string, unknown>>,
  ): Readonly<{ courseId: string; roleId: number | null }> | null {
    const courseId = this.requestCourseId(request);
    if (!courseId || !Number.isSafeInteger(Number(courseId))) return null;
    if (request.role_id === undefined) return { courseId, roleId: null };
    const roleId = typeof request.role_id === "number" && Number.isSafeInteger(request.role_id) ? request.role_id : null;
    return roleId !== null && roleId > 0 ? { courseId, roleId } : null;
  }

  /**
   * One of Moodle's two read-only system administration reads. Neither carries
   * a learner identity, so neither needs the roster boundary; both fail closed
   * in the page when Moodle does not serve the administration page, and this
   * projection rebuilds every field from a fixed vocabulary.
   */
  private async publicMoodleSiteAdministrationRead(
    read: MoodleSiteAdministrationRead,
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const invalid = `${read.prefix}_invalid`;
    const target = this.moodleSiteAdministrationTarget(request);
    if (!target) throw new Error(invalid);
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    if (binding.courseId !== target.courseId) throw new Error(invalid);
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "moodle" || source.toolName !== read.tool
      || source.operationKey !== read.operation || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "moodle" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error(this.moodleReadFailureCode(raw, `${read.prefix}_`, invalid));
    }
    const projected = projectMoodleSiteAdministrationBrowserResult(read, browser.data, {
      courseId: Number(target.courseId),
      roleId: target.roleId,
    });
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: { content: [{ type: "text", text: read.summary }], structuredContent: projected },
    });
  }

  private moodleSiteAdministrationReadEgress(value: JsonObject): MoodleSiteAdministrationRead | null {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (structured?.schema !== "morrow.result.v1" || result?.schema !== "morrow.result.v1"
      || !isJsonObject(result.data) || structured.tool !== result.tool) return null;
    return moodleSiteAdministrationReadByTool(structured.tool);
  }

  private publicMoodleSiteAdministrationReadEgress(
    read: MoodleSiteAdministrationRead,
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
  ): JsonObject {
    const target = this.moodleSiteAdministrationTarget(request);
    if (!target) throw new Error(`${read.prefix}_request_invalid`);
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (!structured || !result || !isJsonObject(result.data)) throw new Error(`${read.prefix}_result_invalid`);
    const projected = projectMoodleSiteAdministrationBrowserResult(read, result.data, {
      courseId: Number(target.courseId),
      roleId: target.roleId,
    });
    const output = canonicalMorrowResult({
      tool: read.tool,
      backend: typeof structured.backend === "string" ? structured.backend : "gateway",
      phase: "read",
      verificationStatus: "not_applicable",
      result: { content: [{ type: "text", text: read.summary }], structuredContent: projected },
    });
    const meta = isJsonObject(value._meta) && isJsonObject(value._meta["io.morrow/gateway"])
      ? value._meta["io.morrow/gateway"]
      : null;
    if (meta) output._meta = { "io.morrow/gateway": structuredClone(meta) };
    return output;
  }

  private isMoodleLessonPageList(mapping: CatalogTool): boolean {
    return mapping.upstreamName === MOODLE_LESSON_PAGE_LIST_TOOL
      && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "moodle"
      && isCanvasConnector(mapping);
  }

  private moodleLessonModuleTarget(
    request: Readonly<Record<string, unknown>>,
  ): { courseId: string; moduleId: number } | null {
    const courseId = this.requestCourseId(request);
    const moduleId = request.module_id;
    if (!courseId || !Number.isSafeInteger(Number(courseId))
      || typeof moduleId !== "number" || !Number.isSafeInteger(moduleId) || moduleId < 1) return null;
    return { courseId, moduleId };
  }

  /**
   * Re-validates the complete Lesson page graph before it leaves the runtime.
   * The projection recomputes every position, jump and branch target from the
   * pages themselves, so a browser result cannot report a graph its own pages
   * contradict. The list carries no page content.
   */
  private async publicMoodleLessonPageList(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const target = this.moodleLessonModuleTarget(request);
    if (!target) throw new Error("moodle_lesson_pages_invalid");
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    if (binding.courseId !== target.courseId) throw new Error("moodle_lesson_pages_invalid");
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "moodle" || source.toolName !== MOODLE_LESSON_PAGE_LIST_TOOL
      || source.operationKey !== MOODLE_LESSON_PAGE_LIST_OPERATION || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "moodle" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error("moodle_lesson_pages_invalid");
    }
    const pages = projectMoodleLessonPageListBrowserResult(browser.data, {
      courseId: Number(target.courseId),
      moduleId: target.moduleId,
    });
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{
          type: "text",
          text: "Morrow read the complete Moodle Lesson page order with every jump resolved. It returned no page content.",
        }],
        structuredContent: pages,
      },
    });
  }

  private isMoodleLessonPage(mapping: CatalogTool): boolean {
    return mapping.upstreamName === MOODLE_LESSON_PAGE_TOOL
      && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "moodle"
      && isCanvasConnector(mapping);
  }

  /**
   * Re-validates one exact Lesson page before it leaves the runtime, including
   * the draft-file and embedded-media refusal the browser reader applies, so a
   * page that carries a file reference is refused here as well.
   */
  private async publicMoodleLessonPage(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const target = this.moodleLessonModuleTarget(request);
    const pageId = request.page_id;
    if (!target || typeof pageId !== "number" || !Number.isSafeInteger(pageId) || pageId < 1) {
      throw new Error("moodle_lesson_page_invalid");
    }
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    if (binding.courseId !== target.courseId) throw new Error("moodle_lesson_page_invalid");
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "moodle" || source.toolName !== MOODLE_LESSON_PAGE_TOOL
      || source.operationKey !== MOODLE_LESSON_PAGE_OPERATION || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "moodle" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error("moodle_lesson_page_invalid");
    }
    const page = projectMoodleLessonPageBrowserResult(browser.data, {
      courseId: Number(target.courseId),
      moduleId: target.moduleId,
      pageId,
    });
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read one Moodle Lesson page with its answers, responses, scores and jumps." }],
        structuredContent: page,
      },
    });
  }

  private isMoodleScormAttemptSummary(mapping: CatalogTool): boolean {
    return mapping.upstreamName === MOODLE_SCORM_ATTEMPT_SUMMARY_TOOL
      && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "moodle"
      && isCanvasConnector(mapping);
  }

  private moodleScormModuleTarget(
    request: Readonly<Record<string, unknown>>,
  ): Readonly<{ courseId: string; moduleId: number }> | null {
    const courseId = this.requestCourseId(request);
    const requestedModuleId = request.module_id;
    const moduleId = typeof requestedModuleId === "number" && Number.isSafeInteger(requestedModuleId)
      ? requestedModuleId
      : null;
    return courseId && moduleId !== null && moduleId > 0 && Number.isSafeInteger(Number(courseId))
      ? { courseId, moduleId }
      : null;
  }

  private moodleScormLearnerTarget(
    request: Readonly<Record<string, unknown>>,
  ): Readonly<{ courseId: string; moduleId: number; learnerToken: string }> | null {
    const target = this.moodleScormModuleTarget(request);
    return target && isMoodleLearnerToken(request.learner_token)
      ? { ...target, learnerToken: request.learner_token }
      : null;
  }

  private async publicMoodleScormAttemptSummary(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const target = this.moodleScormModuleTarget(request);
    if (!target) throw new Error("moodle_scorm_attempt_summary_invalid");
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    if (binding.courseId !== target.courseId) throw new Error("moodle_scorm_attempt_summary_invalid");
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "moodle" || source.toolName !== MOODLE_SCORM_ATTEMPT_SUMMARY_TOOL
      || source.operationKey !== MOODLE_SCORM_ATTEMPT_SUMMARY_OPERATION || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "moodle" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error("moodle_scorm_attempt_summary_invalid");
    }
    const summary = projectMoodleScormAttemptSummaryBrowserResult(browser.data, {
      courseId: Number(target.courseId),
      moduleId: target.moduleId,
    });
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current aggregate Moodle SCORM attempt summary." }],
        structuredContent: summary,
      },
    });
  }

  private isMoodleScormAttemptSummaryEgress(value: JsonObject): boolean {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    return structured?.schema === "morrow.result.v1"
      && structured.tool === MOODLE_SCORM_ATTEMPT_SUMMARY_TOOL
      && result?.schema === "morrow.result.v1"
      && result.tool === MOODLE_SCORM_ATTEMPT_SUMMARY_TOOL
      && isJsonObject(result.data);
  }

  private publicMoodleScormAttemptSummaryEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
  ): JsonObject {
    const target = this.moodleScormModuleTarget(request);
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (!target) throw new Error("moodle_scorm_attempt_summary_request_invalid");
    if (!structured || structured.schema !== "morrow.result.v1" || structured.tool !== MOODLE_SCORM_ATTEMPT_SUMMARY_TOOL
      || !result || result.schema !== "morrow.result.v1" || result.tool !== MOODLE_SCORM_ATTEMPT_SUMMARY_TOOL
      || !isJsonObject(result.data)) throw new Error("moodle_scorm_attempt_summary_result_invalid");
    const summary = projectMoodleScormAttemptSummaryBrowserResult(result.data, {
      courseId: Number(target.courseId),
      moduleId: target.moduleId,
    });
    const output = canonicalMorrowResult({
      tool: MOODLE_SCORM_ATTEMPT_SUMMARY_TOOL,
      backend: typeof structured.backend === "string" ? structured.backend : "gateway",
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current aggregate Moodle SCORM attempt summary." }],
        structuredContent: summary,
      },
    });
    const meta = isJsonObject(value._meta) && isJsonObject(value._meta["io.morrow/gateway"])
      ? value._meta["io.morrow/gateway"]
      : null;
    if (meta) output._meta = { "io.morrow/gateway": structuredClone(meta) };
    return output;
  }

  private isMoodleScormLearnerReport(mapping: CatalogTool): boolean {
    return mapping.upstreamName === MOODLE_SCORM_LEARNER_REPORT_TOOL
      && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "moodle"
      && isCanvasConnector(mapping);
  }

  /**
   * The only Moodle SCORM read that names one learner. The browser result keeps
   * the Moodle user ID inside `learner`; this dispatch registers the complete
   * course roster first, then projects that identity to a vault token. An
   * identity that is not on the roster fails closed in the roster boundary, so
   * no report is returned for a user Morrow cannot place in this course.
   */
  private async publicMoodleScormLearnerReport(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const target = this.moodleScormLearnerTarget(request);
    if (!target) throw new Error("moodle_scorm_learner_report_invalid");
    const sourceBindingId = this.requestSourceBindingId(request);
    if (!sourceBindingId) throw new Error("learner_roster_binding_unavailable");
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    if (binding.courseId !== target.courseId) throw new Error("moodle_scorm_learner_report_invalid");
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "moodle" || source.toolName !== MOODLE_SCORM_LEARNER_REPORT_TOOL
      || source.operationKey !== MOODLE_SCORM_LEARNER_REPORT_OPERATION || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "moodle" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error("moodle_scorm_learner_report_invalid");
    }
    const learner = await this.moodleLearnerContextForBinding(mapping, sourceBindingId, target.courseId, binding, options);
    const userId = this.moodleUserIdForToken(target.learnerToken, learner);
    const bound = projectMoodleScormLearnerReportBrowserResult(browser.data, {
      courseId: Number(target.courseId),
      moduleId: target.moduleId,
      userId,
    });
    const report = projectPublicMoodleScormLearnerReportResult(redactLearnerEgress(bound, learner) as JsonObject, {
      courseId: Number(target.courseId),
      moduleId: target.moduleId,
    });
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current Moodle SCORM tracking for one exact learner." }],
        structuredContent: report,
      },
    });
  }

  private isMoodleScormLearnerReportEgress(value: JsonObject): boolean {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    return structured?.schema === "morrow.result.v1"
      && structured.tool === MOODLE_SCORM_LEARNER_REPORT_TOOL
      && result?.schema === "morrow.result.v1"
      && result.tool === MOODLE_SCORM_LEARNER_REPORT_TOOL
      && isJsonObject(result.data);
  }

  private publicMoodleScormLearnerReportEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
  ): JsonObject {
    const target = this.moodleScormLearnerTarget(request);
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (!target) throw new Error("moodle_scorm_learner_report_request_invalid");
    if (!structured || structured.schema !== "morrow.result.v1" || structured.tool !== MOODLE_SCORM_LEARNER_REPORT_TOOL
      || !result || result.schema !== "morrow.result.v1" || result.tool !== MOODLE_SCORM_LEARNER_REPORT_TOOL
      || !isJsonObject(result.data)) throw new Error("moodle_scorm_learner_report_result_invalid");
    // The public report carries a vault token and no Moodle user ID, so egress
    // proves the bounded report and the token shape, not the requested user.
    const report = projectPublicMoodleScormLearnerReportResult(result.data, {
      courseId: Number(target.courseId),
      moduleId: target.moduleId,
    });
    const output = canonicalMorrowResult({
      tool: MOODLE_SCORM_LEARNER_REPORT_TOOL,
      backend: typeof structured.backend === "string" ? structured.backend : "gateway",
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current Moodle SCORM tracking for one exact learner." }],
        structuredContent: report,
      },
    });
    const meta = isJsonObject(value._meta) && isJsonObject(value._meta["io.morrow/gateway"])
      ? value._meta["io.morrow/gateway"]
      : null;
    if (meta) output._meta = { "io.morrow/gateway": structuredClone(meta) };
    return output;
  }

  private isMoodleGradeReportSummary(mapping: CatalogTool): boolean {
    return mapping.upstreamName === MOODLE_GRADE_REPORT_SUMMARY_TOOL
      && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "moodle"
      && isCanvasConnector(mapping);
  }

  private moodleGradeReportCourseTarget(
    request: Readonly<Record<string, unknown>>,
  ): Readonly<{ courseId: string }> | null {
    const courseId = this.requestCourseId(request);
    return courseId && Number.isSafeInteger(Number(courseId)) ? { courseId } : null;
  }

  private moodleLearnerGradeReportTarget(
    request: Readonly<Record<string, unknown>>,
  ): Readonly<{ courseId: string; learnerToken: string }> | null {
    const target = this.moodleGradeReportCourseTarget(request);
    return target && isMoodleLearnerToken(request.learner_token)
      ? { ...target, learnerToken: request.learner_token }
      : null;
  }

  private async publicMoodleGradeReportSummary(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const target = this.moodleGradeReportCourseTarget(request);
    if (!target) throw new Error("moodle_grade_report_summary_invalid");
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    if (binding.courseId !== target.courseId) throw new Error("moodle_grade_report_summary_invalid");
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "moodle" || source.toolName !== MOODLE_GRADE_REPORT_SUMMARY_TOOL
      || source.operationKey !== MOODLE_GRADE_REPORT_SUMMARY_OPERATION || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "moodle" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error("moodle_grade_report_summary_invalid");
    }
    const summary = projectMoodleGradeReportSummaryBrowserResult(browser.data, { courseId: Number(target.courseId) });
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current aggregate Moodle grader report for this course." }],
        structuredContent: summary,
      },
    });
  }

  private isMoodleGradeReportSummaryEgress(value: JsonObject): boolean {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    return structured?.schema === "morrow.result.v1"
      && structured.tool === MOODLE_GRADE_REPORT_SUMMARY_TOOL
      && result?.schema === "morrow.result.v1"
      && result.tool === MOODLE_GRADE_REPORT_SUMMARY_TOOL
      && isJsonObject(result.data);
  }

  private publicMoodleGradeReportSummaryEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
  ): JsonObject {
    const target = this.moodleGradeReportCourseTarget(request);
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (!target) throw new Error("moodle_grade_report_summary_request_invalid");
    if (!structured || structured.schema !== "morrow.result.v1" || structured.tool !== MOODLE_GRADE_REPORT_SUMMARY_TOOL
      || !result || result.schema !== "morrow.result.v1" || result.tool !== MOODLE_GRADE_REPORT_SUMMARY_TOOL
      || !isJsonObject(result.data)) throw new Error("moodle_grade_report_summary_result_invalid");
    const summary = projectMoodleGradeReportSummaryBrowserResult(result.data, { courseId: Number(target.courseId) });
    const output = canonicalMorrowResult({
      tool: MOODLE_GRADE_REPORT_SUMMARY_TOOL,
      backend: typeof structured.backend === "string" ? structured.backend : "gateway",
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current aggregate Moodle grader report for this course." }],
        structuredContent: summary,
      },
    });
    const meta = isJsonObject(value._meta) && isJsonObject(value._meta["io.morrow/gateway"])
      ? value._meta["io.morrow/gateway"]
      : null;
    if (meta) output._meta = { "io.morrow/gateway": structuredClone(meta) };
    return output;
  }

  private isMoodleLearnerGradeReport(mapping: CatalogTool): boolean {
    return mapping.upstreamName === MOODLE_LEARNER_GRADE_REPORT_TOOL
      && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "moodle"
      && isCanvasConnector(mapping);
  }

  /**
   * The only Moodle gradebook read that names one learner and returns grade
   * values. The browser result keeps the Moodle user ID inside `learner`; this
   * dispatch registers the complete course roster first, then projects that
   * identity to a vault token. An identity that is not on the roster fails
   * closed in the roster boundary, so no grades are returned for a user Morrow
   * cannot place in this course.
   */
  private async publicMoodleLearnerGradeReport(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const target = this.moodleLearnerGradeReportTarget(request);
    if (!target) throw new Error("moodle_learner_grade_report_invalid");
    const sourceBindingId = this.requestSourceBindingId(request);
    if (!sourceBindingId) throw new Error("learner_roster_binding_unavailable");
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    if (binding.courseId !== target.courseId) throw new Error("moodle_learner_grade_report_invalid");
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "moodle" || source.toolName !== MOODLE_LEARNER_GRADE_REPORT_TOOL
      || source.operationKey !== MOODLE_LEARNER_GRADE_REPORT_OPERATION || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "moodle" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error("moodle_learner_grade_report_invalid");
    }
    const learner = await this.moodleLearnerContextForBinding(mapping, sourceBindingId, target.courseId, binding, options);
    const userId = this.moodleUserIdForToken(target.learnerToken, learner);
    const bound = projectMoodleLearnerGradeReportBrowserResult(browser.data, {
      courseId: Number(target.courseId),
      userId,
    });
    const report = projectPublicMoodleLearnerGradeReportResult(redactLearnerEgress(bound, learner) as JsonObject, {
      courseId: Number(target.courseId),
    });
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current Moodle grader-report row for one exact learner." }],
        structuredContent: report,
      },
    });
  }

  private isMoodleLearnerGradeReportEgress(value: JsonObject): boolean {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    return structured?.schema === "morrow.result.v1"
      && structured.tool === MOODLE_LEARNER_GRADE_REPORT_TOOL
      && result?.schema === "morrow.result.v1"
      && result.tool === MOODLE_LEARNER_GRADE_REPORT_TOOL
      && isJsonObject(result.data);
  }

  private publicMoodleLearnerGradeReportEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
  ): JsonObject {
    const target = this.moodleLearnerGradeReportTarget(request);
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (!target) throw new Error("moodle_learner_grade_report_request_invalid");
    if (!structured || structured.schema !== "morrow.result.v1" || structured.tool !== MOODLE_LEARNER_GRADE_REPORT_TOOL
      || !result || result.schema !== "morrow.result.v1" || result.tool !== MOODLE_LEARNER_GRADE_REPORT_TOOL
      || !isJsonObject(result.data)) throw new Error("moodle_learner_grade_report_result_invalid");
    // The public report carries a vault token and no Moodle user ID, so egress
    // proves the bounded report and the token shape, not the requested user.
    const report = projectPublicMoodleLearnerGradeReportResult(result.data, { courseId: Number(target.courseId) });
    const output = canonicalMorrowResult({
      tool: MOODLE_LEARNER_GRADE_REPORT_TOOL,
      backend: typeof structured.backend === "string" ? structured.backend : "gateway",
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current Moodle grader-report row for one exact learner." }],
        structuredContent: report,
      },
    });
    const meta = isJsonObject(value._meta) && isJsonObject(value._meta["io.morrow/gateway"])
      ? value._meta["io.morrow/gateway"]
      : null;
    if (meta) output._meta = { "io.morrow/gateway": structuredClone(meta) };
    return output;
  }

  private moodleParticipantCourseTarget(
    request: Readonly<Record<string, unknown>>,
  ): Readonly<{ courseId: string }> | null {
    const courseId = this.requestCourseId(request);
    return courseId && Number.isSafeInteger(Number(courseId)) ? { courseId } : null;
  }

  private moodleParticipantLearnerTarget(
    request: Readonly<Record<string, unknown>>,
  ): Readonly<{ courseId: string; learnerToken: string }> | null {
    const target = this.moodleParticipantCourseTarget(request);
    return target && isMoodleLearnerToken(request.learner_token)
      ? { ...target, learnerToken: request.learner_token }
      : null;
  }

  /**
   * The page world states its own reason when a participant read stops at a
   * bound or cannot see the enrolment column. That reason is the useful one, so
   * a connector problem carrying one of the operation's own codes is raised
   * unchanged. Anything else stays the generic refusal, and the codes here are
   * a fixed set the connector writes, never source text.
   */
  private moodleReadFailureCode(raw: JsonObject, prefix: string, fallback: string): string {
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const problem = source && isJsonObject(source.problem) ? source.problem : null;
    const message = problem && typeof problem.message === "string" ? problem.message : "";
    return message.startsWith(prefix) && /^[a-z0-9_]{1,120}$/u.test(message) ? message : fallback;
  }

  private isMoodleCourseParticipants(mapping: CatalogTool): boolean {
    return mapping.upstreamName === MOODLE_COURSE_PARTICIPANTS_TOOL
      && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "moodle"
      && isCanvasConnector(mapping);
  }

  /**
   * The bounded participant list of one course. The browser result keeps a
   * Moodle user ID for every row; this dispatch registers the complete course
   * roster first, then projects each of those identities to a vault token. One
   * row Morrow cannot place in this course fails the whole list closed, so a
   * participant list can never carry an identity the roster does not hold.
   */
  private async publicMoodleCourseParticipants(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const target = this.moodleParticipantCourseTarget(request);
    if (!target) throw new Error("moodle_course_participants_invalid");
    const sourceBindingId = this.requestSourceBindingId(request);
    if (!sourceBindingId) throw new Error("learner_roster_binding_unavailable");
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    if (binding.courseId !== target.courseId) throw new Error("moodle_course_participants_invalid");
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "moodle" || source.toolName !== MOODLE_COURSE_PARTICIPANTS_TOOL
      || source.operationKey !== MOODLE_COURSE_PARTICIPANTS_OPERATION || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "moodle" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error(this.moodleReadFailureCode(raw, "moodle_course_participants_", "moodle_course_participants_invalid"));
    }
    const bound = projectMoodleCourseParticipantsBrowserResult(browser.data, { courseId: Number(target.courseId) });
    const learner = await this.moodleLearnerContextForBinding(mapping, sourceBindingId, target.courseId, binding, options);
    const participants = projectPublicMoodleCourseParticipantsResult(redactLearnerEgress(bound, learner) as JsonObject, {
      courseId: Number(target.courseId),
    });
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current Moodle participant list for this course." }],
        structuredContent: participants,
      },
    });
  }

  private isMoodleCourseParticipantsEgress(value: JsonObject): boolean {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    return structured?.schema === "morrow.result.v1"
      && structured.tool === MOODLE_COURSE_PARTICIPANTS_TOOL
      && result?.schema === "morrow.result.v1"
      && result.tool === MOODLE_COURSE_PARTICIPANTS_TOOL
      && isJsonObject(result.data);
  }

  private publicMoodleCourseParticipantsEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
  ): JsonObject {
    const target = this.moodleParticipantCourseTarget(request);
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (!target) throw new Error("moodle_course_participants_request_invalid");
    if (!structured || structured.schema !== "morrow.result.v1" || structured.tool !== MOODLE_COURSE_PARTICIPANTS_TOOL
      || !result || result.schema !== "morrow.result.v1" || result.tool !== MOODLE_COURSE_PARTICIPANTS_TOOL
      || !isJsonObject(result.data)) throw new Error("moodle_course_participants_result_invalid");
    // The public list carries a vault token per row and no Moodle user ID, so
    // egress proves the bounded list and the token shape, not the identities.
    const participants = projectPublicMoodleCourseParticipantsResult(result.data, { courseId: Number(target.courseId) });
    const output = canonicalMorrowResult({
      tool: MOODLE_COURSE_PARTICIPANTS_TOOL,
      backend: typeof structured.backend === "string" ? structured.backend : "gateway",
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current Moodle participant list for this course." }],
        structuredContent: participants,
      },
    });
    const meta = isJsonObject(value._meta) && isJsonObject(value._meta["io.morrow/gateway"])
      ? value._meta["io.morrow/gateway"]
      : null;
    if (meta) output._meta = { "io.morrow/gateway": structuredClone(meta) };
    return output;
  }

  private isMoodleEnrolmentMethods(mapping: CatalogTool): boolean {
    return mapping.upstreamName === MOODLE_ENROLMENT_METHODS_TOOL
      && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "moodle"
      && isCanvasConnector(mapping);
  }

  private async publicMoodleEnrolmentMethods(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const target = this.moodleParticipantCourseTarget(request);
    if (!target) throw new Error("moodle_enrolment_methods_invalid");
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    if (binding.courseId !== target.courseId) throw new Error("moodle_enrolment_methods_invalid");
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "moodle" || source.toolName !== MOODLE_ENROLMENT_METHODS_TOOL
      || source.operationKey !== MOODLE_ENROLMENT_METHODS_OPERATION || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "moodle" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error(this.moodleReadFailureCode(raw, "moodle_enrolment_methods_", "moodle_enrolment_methods_invalid"));
    }
    const methods = scrubProjectedText(projectMoodleEnrolmentMethodsBrowserResult(browser.data, { courseId: Number(target.courseId) })) as JsonObject;
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current Moodle enrolment methods for this course." }],
        structuredContent: methods,
      },
    });
  }

  private isMoodleEnrolmentMethodsEgress(value: JsonObject): boolean {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    return structured?.schema === "morrow.result.v1"
      && structured.tool === MOODLE_ENROLMENT_METHODS_TOOL
      && result?.schema === "morrow.result.v1"
      && result.tool === MOODLE_ENROLMENT_METHODS_TOOL
      && isJsonObject(result.data);
  }

  private publicMoodleEnrolmentMethodsEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
  ): JsonObject {
    const target = this.moodleParticipantCourseTarget(request);
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (!target) throw new Error("moodle_enrolment_methods_request_invalid");
    if (!structured || structured.schema !== "morrow.result.v1" || structured.tool !== MOODLE_ENROLMENT_METHODS_TOOL
      || !result || result.schema !== "morrow.result.v1" || result.tool !== MOODLE_ENROLMENT_METHODS_TOOL
      || !isJsonObject(result.data)) throw new Error("moodle_enrolment_methods_result_invalid");
    const methods = scrubProjectedText(projectMoodleEnrolmentMethodsBrowserResult(result.data, { courseId: Number(target.courseId) })) as JsonObject;
    const output = canonicalMorrowResult({
      tool: MOODLE_ENROLMENT_METHODS_TOOL,
      backend: typeof structured.backend === "string" ? structured.backend : "gateway",
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current Moodle enrolment methods for this course." }],
        structuredContent: methods,
      },
    });
    const meta = isJsonObject(value._meta) && isJsonObject(value._meta["io.morrow/gateway"])
      ? value._meta["io.morrow/gateway"]
      : null;
    if (meta) output._meta = { "io.morrow/gateway": structuredClone(meta) };
    return output;
  }

  private isMoodleParticipantEnrolment(mapping: CatalogTool): boolean {
    return mapping.upstreamName === MOODLE_PARTICIPANT_ENROLMENT_TOOL
      && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "moodle"
      && isCanvasConnector(mapping);
  }

  private async publicMoodleParticipantEnrolment(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const target = this.moodleParticipantLearnerTarget(request);
    if (!target) throw new Error("moodle_participant_enrolment_invalid");
    const sourceBindingId = this.requestSourceBindingId(request);
    if (!sourceBindingId) throw new Error("learner_roster_binding_unavailable");
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    if (binding.courseId !== target.courseId) throw new Error("moodle_participant_enrolment_invalid");
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "moodle" || source.toolName !== MOODLE_PARTICIPANT_ENROLMENT_TOOL
      || source.operationKey !== MOODLE_PARTICIPANT_ENROLMENT_OPERATION || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "moodle" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error(this.moodleReadFailureCode(raw, "moodle_participant_enrolment_", "moodle_participant_enrolment_invalid"));
    }
    const learner = await this.moodleLearnerContextForBinding(mapping, sourceBindingId, target.courseId, binding, options);
    const userId = this.moodleUserIdForToken(target.learnerToken, learner);
    const bound = projectMoodleParticipantEnrolmentBrowserResult(browser.data, {
      courseId: Number(target.courseId),
      userId,
    });
    const record = projectPublicMoodleParticipantEnrolmentResult(redactLearnerEgress(bound, learner) as JsonObject, {
      courseId: Number(target.courseId),
    });
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current Moodle enrolment record for one exact learner." }],
        structuredContent: record,
      },
    });
  }

  private isMoodleParticipantEnrolmentEgress(value: JsonObject): boolean {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    return structured?.schema === "morrow.result.v1"
      && structured.tool === MOODLE_PARTICIPANT_ENROLMENT_TOOL
      && result?.schema === "morrow.result.v1"
      && result.tool === MOODLE_PARTICIPANT_ENROLMENT_TOOL
      && isJsonObject(result.data);
  }

  private publicMoodleParticipantEnrolmentEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
  ): JsonObject {
    const target = this.moodleParticipantLearnerTarget(request);
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (!target) throw new Error("moodle_participant_enrolment_request_invalid");
    if (!structured || structured.schema !== "morrow.result.v1" || structured.tool !== MOODLE_PARTICIPANT_ENROLMENT_TOOL
      || !result || result.schema !== "morrow.result.v1" || result.tool !== MOODLE_PARTICIPANT_ENROLMENT_TOOL
      || !isJsonObject(result.data)) throw new Error("moodle_participant_enrolment_result_invalid");
    const record = projectPublicMoodleParticipantEnrolmentResult(result.data, { courseId: Number(target.courseId) });
    const output = canonicalMorrowResult({
      tool: MOODLE_PARTICIPANT_ENROLMENT_TOOL,
      backend: typeof structured.backend === "string" ? structured.backend : "gateway",
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current Moodle enrolment record for one exact learner." }],
        structuredContent: record,
      },
    });
    const meta = isJsonObject(value._meta) && isJsonObject(value._meta["io.morrow/gateway"])
      ? value._meta["io.morrow/gateway"]
      : null;
    if (meta) output._meta = { "io.morrow/gateway": structuredClone(meta) };
    return output;
  }

  private moodleAssignmentLearnerTarget(
    request: Readonly<Record<string, unknown>>,
  ): Readonly<{ courseId: string; moduleId: number; learnerToken: string }> | null {
    const courseId = this.requestCourseId(request);
    const moduleId = typeof request.module_id === "number" && Number.isSafeInteger(request.module_id) ? request.module_id : null;
    return courseId && Number.isSafeInteger(Number(courseId)) && moduleId !== null && moduleId > 0
      && isMoodleLearnerToken(request.learner_token)
      ? { courseId, moduleId, learnerToken: request.learner_token }
      : null;
  }

  private isMoodleAssignmentSubmission(mapping: CatalogTool): boolean {
    return mapping.upstreamName === MOODLE_ASSIGNMENT_SUBMISSION_TOOL
      && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "moodle"
      && isCanvasConnector(mapping);
  }

  /**
   * The Moodle Assignment read that names one learner. The browser result keeps
   * the Moodle user ID inside `learner`; this dispatch registers the complete
   * course roster first, then projects that identity to a vault token. An
   * identity that is not on the roster fails closed in the roster boundary, so
   * no submission record is returned for a user Morrow cannot place in this
   * course.
   */
  private async publicMoodleAssignmentSubmission(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const target = this.moodleAssignmentLearnerTarget(request);
    if (!target) throw new Error("moodle_assignment_submission_invalid");
    const sourceBindingId = this.requestSourceBindingId(request);
    if (!sourceBindingId) throw new Error("learner_roster_binding_unavailable");
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    if (binding.courseId !== target.courseId) throw new Error("moodle_assignment_submission_invalid");
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "moodle" || source.toolName !== MOODLE_ASSIGNMENT_SUBMISSION_TOOL
      || source.operationKey !== MOODLE_ASSIGNMENT_SUBMISSION_OPERATION || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "moodle" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error("moodle_assignment_submission_invalid");
    }
    const learner = await this.moodleLearnerContextForBinding(mapping, sourceBindingId, target.courseId, binding, options);
    const userId = this.moodleUserIdForToken(target.learnerToken, learner);
    const bound = projectMoodleAssignmentSubmissionBrowserResult(browser.data, {
      courseId: Number(target.courseId),
      moduleId: target.moduleId,
      userId,
    });
    const record = projectPublicMoodleAssignmentSubmissionResult(redactLearnerEgress(bound, learner) as JsonObject, {
      courseId: Number(target.courseId),
      moduleId: target.moduleId,
    });
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current Moodle Assignment submission record for one exact learner." }],
        structuredContent: record,
      },
    });
  }

  private isMoodleAssignmentSubmissionEgress(value: JsonObject): boolean {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    return structured?.schema === "morrow.result.v1"
      && structured.tool === MOODLE_ASSIGNMENT_SUBMISSION_TOOL
      && result?.schema === "morrow.result.v1"
      && result.tool === MOODLE_ASSIGNMENT_SUBMISSION_TOOL
      && isJsonObject(result.data);
  }

  private publicMoodleAssignmentSubmissionEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
  ): JsonObject {
    const target = this.moodleAssignmentLearnerTarget(request);
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (!target) throw new Error("moodle_assignment_submission_request_invalid");
    if (!structured || structured.schema !== "morrow.result.v1" || structured.tool !== MOODLE_ASSIGNMENT_SUBMISSION_TOOL
      || !result || result.schema !== "morrow.result.v1" || result.tool !== MOODLE_ASSIGNMENT_SUBMISSION_TOOL
      || !isJsonObject(result.data)) throw new Error("moodle_assignment_submission_result_invalid");
    // The public record carries a vault token and no Moodle user ID, so egress
    // proves the bounded record and the token shape, not the requested user.
    const record = projectPublicMoodleAssignmentSubmissionResult(result.data, {
      courseId: Number(target.courseId),
      moduleId: target.moduleId,
    });
    const output = canonicalMorrowResult({
      tool: MOODLE_ASSIGNMENT_SUBMISSION_TOOL,
      backend: typeof structured.backend === "string" ? structured.backend : "gateway",
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current Moodle Assignment submission record for one exact learner." }],
        structuredContent: record,
      },
    });
    const meta = isJsonObject(value._meta) && isJsonObject(value._meta["io.morrow/gateway"])
      ? value._meta["io.morrow/gateway"]
      : null;
    if (meta) output._meta = { "io.morrow/gateway": structuredClone(meta) };
    return output;
  }

  private isMoodleAssignmentFeedback(mapping: CatalogTool): boolean {
    return mapping.upstreamName === MOODLE_ASSIGNMENT_FEEDBACK_TOOL
      && mapping.annotations?.readOnlyHint === true
      && mapping.capability?.provider === "moodle"
      && isCanvasConnector(mapping);
  }

  /** The grading half of the same learner boundary as the submission read above. */
  private async publicMoodleAssignmentFeedback(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const target = this.moodleAssignmentLearnerTarget(request);
    if (!target) throw new Error("moodle_assignment_feedback_invalid");
    const sourceBindingId = this.requestSourceBindingId(request);
    if (!sourceBindingId) throw new Error("learner_roster_binding_unavailable");
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    if (binding.courseId !== target.courseId) throw new Error("moodle_assignment_feedback_invalid");
    const source = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const browser = source && isJsonObject(source.result) ? source.result : null;
    if (!source || source.schema !== "morrow.canvas-connector.result.v1" || source.ok !== true
      || source.provider !== "moodle" || source.toolName !== MOODLE_ASSIGNMENT_FEEDBACK_TOOL
      || source.operationKey !== MOODLE_ASSIGNMENT_FEEDBACK_OPERATION || source.commandKind !== "invoke_read"
      || !browser || browser.schema !== "morrow.canvas-browser-result.v1" || browser.ok !== true
      || browser.sent !== false || browser.provider !== "moodle" || browser.complete !== true
      || !isJsonObject(browser.data) || typeof browser.snapshot_digest !== "string"
      || !/^[0-9a-f]{64}$/u.test(browser.snapshot_digest)) {
      throw new Error("moodle_assignment_feedback_invalid");
    }
    const learner = await this.moodleLearnerContextForBinding(mapping, sourceBindingId, target.courseId, binding, options);
    const userId = this.moodleUserIdForToken(target.learnerToken, learner);
    const bound = projectMoodleAssignmentFeedbackBrowserResult(browser.data, {
      courseId: Number(target.courseId),
      moduleId: target.moduleId,
      userId,
    });
    const record = projectPublicMoodleAssignmentFeedbackResult(redactLearnerEgress(bound, learner) as JsonObject, {
      courseId: Number(target.courseId),
      moduleId: target.moduleId,
    });
    return canonicalMorrowResult({
      tool: mapping.publicName,
      backend: mapping.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current Moodle Assignment grading and feedback record for one exact learner." }],
        structuredContent: record,
      },
    });
  }

  private isMoodleAssignmentFeedbackEgress(value: JsonObject): boolean {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    return structured?.schema === "morrow.result.v1"
      && structured.tool === MOODLE_ASSIGNMENT_FEEDBACK_TOOL
      && result?.schema === "morrow.result.v1"
      && result.tool === MOODLE_ASSIGNMENT_FEEDBACK_TOOL
      && isJsonObject(result.data);
  }

  private publicMoodleAssignmentFeedbackEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
  ): JsonObject {
    const target = this.moodleAssignmentLearnerTarget(request);
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const result = structured && isJsonObject(structured.data) ? structured.data : null;
    if (!target) throw new Error("moodle_assignment_feedback_request_invalid");
    if (!structured || structured.schema !== "morrow.result.v1" || structured.tool !== MOODLE_ASSIGNMENT_FEEDBACK_TOOL
      || !result || result.schema !== "morrow.result.v1" || result.tool !== MOODLE_ASSIGNMENT_FEEDBACK_TOOL
      || !isJsonObject(result.data)) throw new Error("moodle_assignment_feedback_result_invalid");
    const record = projectPublicMoodleAssignmentFeedbackResult(result.data, {
      courseId: Number(target.courseId),
      moduleId: target.moduleId,
    });
    const output = canonicalMorrowResult({
      tool: MOODLE_ASSIGNMENT_FEEDBACK_TOOL,
      backend: typeof structured.backend === "string" ? structured.backend : "gateway",
      phase: "read",
      verificationStatus: "not_applicable",
      result: {
        content: [{ type: "text", text: "Morrow read the current Moodle Assignment grading and feedback record for one exact learner." }],
        structuredContent: record,
      },
    });
    const meta = isJsonObject(value._meta) && isJsonObject(value._meta["io.morrow/gateway"])
      ? value._meta["io.morrow/gateway"]
      : null;
    if (meta) output._meta = { "io.morrow/gateway": structuredClone(meta) };
    return output;
  }

  private isBrowserEditOptions(mapping: CatalogTool): boolean {
    return mapping.upstreamName === "morrow_browser_edit_options"
      && mapping.annotations?.readOnlyHint === true
      // The connector exposes this source-owned metadata tool without a
      // catalog capability annotation, so its merged route is generic.
      && this.catalog.tools.some((candidate) => candidate.upstreamId === mapping.upstreamId && isCanvasConnector(candidate));
  }

  private isBrowserBindings(mapping: CatalogTool): boolean {
    return (mapping.upstreamName === "morrow_browser_bindings" || mapping.upstreamName === "morrow_canvas_bindings")
      && this.catalog.tools.some((candidate) => candidate.upstreamId === mapping.upstreamId && isCanvasConnector(candidate));
  }

  private isBrowserConnectorHealth(mapping: CatalogTool): boolean {
    return mapping.upstreamName === "morrow_canvas_connector_health"
      && mapping.annotations?.readOnlyHint === true
      && this.catalog.tools.some((candidate) => candidate.upstreamId === mapping.upstreamId && isCanvasConnector(candidate));
  }

  /**
   * Connector health is fixed local control state. It has no course selector
   * and no learner records, so rebuilding its exact schema is both safer and
   * more accurate than forcing it through a selected-course roster lookup.
   */
  private publicBrowserConnectorHealth(raw: JsonObject): JsonObject {
    const health = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const bridge = health && isJsonObject(health.bridge) ? health.bridge : null;
    const integer = (value: unknown, minimum = 0): value is number => (
      Number.isSafeInteger(value) && Number(value) >= minimum
    );
    const nullableTimestamp = (value: unknown): value is number | null => value === null || integer(value, 1);
    const exactKeys = (value: JsonObject, allowed: readonly string[]): boolean => (
      Object.keys(value).every((key) => allowed.includes(key))
    );
    const problem = bridge && isJsonObject(bridge.problem) ? bridge.problem : null;
    const validProblem = !problem || (
      exactKeys(problem, ["code", "port", "message"])
      && problem.code === "bridge_port_in_use"
      && integer(problem.port, 1) && Number(problem.port) <= 65_535
      && problem.message === `Another Morrow is already connected to Morrow Bridge on port ${problem.port}. Close the other Morrow, or use one Morrow for all your assistants.`
    );
    const boundedText = (value: unknown, maximum: number): value is string => (
      typeof value === "string" && value.length >= 1 && value.length <= maximum
    );
    const mismatch = bridge && bridge.lastMismatch !== undefined
      ? (isJsonObject(bridge.lastMismatch) ? bridge.lastMismatch : null)
      : null;
    const mismatchAbsent = !bridge || bridge.lastMismatch === undefined;
    const validMismatch = mismatchAbsent || (!!mismatch
      && exactKeys(mismatch, ["schema", "reason", "receivedRuntimeRevision", "receivedCatalogDigest", "receivedExtensionVersion", "receivedProtocolVersion", "expectedRuntimeRevision", "expectedCatalogDigest", "expectedExtensionVersion", "expectedProtocolVersion", "at"])
      && mismatch.schema === "morrow.bridge.version-mismatch.v1"
      && ["bridge_version_mismatch", "bridge_protocol_mismatch", "bridge_bindings_digest_mismatch", "version_mismatch"].includes(mismatch.reason as string)
      && (mismatch.receivedRuntimeRevision === null || boundedText(mismatch.receivedRuntimeRevision, 160))
      && (mismatch.receivedCatalogDigest === null || boundedText(mismatch.receivedCatalogDigest, 160))
      && (mismatch.receivedExtensionVersion === null || boundedText(mismatch.receivedExtensionVersion, 32))
      && (mismatch.receivedProtocolVersion === null || integer(mismatch.receivedProtocolVersion))
      && boundedText(mismatch.expectedRuntimeRevision, 160)
      && typeof mismatch.expectedCatalogDigest === "string" && /^[a-f0-9]{64}$/u.test(mismatch.expectedCatalogDigest)
      && (mismatch.expectedExtensionVersion === null || (typeof mismatch.expectedExtensionVersion === "string" && /^\d{1,5}(\.\d{1,5}){0,3}$/u.test(mismatch.expectedExtensionVersion)))
      && integer(mismatch.expectedProtocolVersion) && integer(mismatch.at, 1));
    if (raw.isError === true || !health || health.schema !== "morrow.canvas-connector.health.v1"
      || !exactKeys(health, ["schema", "ready", "catalogDigest", "operationCount", "newQuizzesOperationCount", "itemBankOperationCount", "courseFileContentOperationCount", "bridge"])
      || typeof health.ready !== "boolean" || typeof health.catalogDigest !== "string" || !/^[a-f0-9]{64}$/u.test(health.catalogDigest)
      || !integer(health.operationCount) || !integer(health.newQuizzesOperationCount)
      || !integer(health.itemBankOperationCount) || !integer(health.courseFileContentOperationCount)
      || !bridge || bridge.schema !== "morrow.bridge.health.v1"
      || !exactKeys(bridge, ["schema", "listening", "problem", "host", "port", "path", "connected", "generation", "extensionId", "runtimeRevision", "catalogDigest", "expectedRuntimeRevision", "expectedExtensionVersion", "lastMismatch", "bindingCount", "pendingCount", "connectedAt", "lastSeenAt"])
      || typeof bridge.listening !== "boolean" || bridge.host !== "127.0.0.1" || bridge.path !== "/morrow-bridge/v1"
      || (bridge.port !== null && (!integer(bridge.port, 1) || Number(bridge.port) > 65_535))
      || typeof bridge.connected !== "boolean" || !integer(bridge.generation)
      || (bridge.extensionId !== null && (typeof bridge.extensionId !== "string" || !/^[a-p]{32}$/u.test(bridge.extensionId)))
      || (bridge.runtimeRevision !== null && (typeof bridge.runtimeRevision !== "string" || !/^[A-Za-z0-9._-]{1,100}$/u.test(bridge.runtimeRevision)))
      || bridge.catalogDigest !== health.catalogDigest || !integer(bridge.bindingCount) || !integer(bridge.pendingCount)
      || !nullableTimestamp(bridge.connectedAt) || !nullableTimestamp(bridge.lastSeenAt)
      || !boundedText(bridge.expectedRuntimeRevision, 160)
      || (bridge.expectedExtensionVersion !== null && (typeof bridge.expectedExtensionVersion !== "string" || !/^\d{1,5}(\.\d{1,5}){0,3}$/u.test(bridge.expectedExtensionVersion)))
      || health.ready !== bridge.connected || !validProblem || !validMismatch) {
      throw new Error("privacy_browser_connector_health_invalid");
    }
    const publicBridge: JsonObject = {
      schema: bridge.schema,
      listening: bridge.listening,
      ...(problem ? { problem: structuredClone(problem) } : {}),
      host: bridge.host,
      port: bridge.port,
      path: bridge.path,
      connected: bridge.connected,
      generation: bridge.generation,
      extensionId: bridge.extensionId,
      runtimeRevision: bridge.runtimeRevision,
      catalogDigest: bridge.catalogDigest,
      expectedRuntimeRevision: bridge.expectedRuntimeRevision,
      expectedExtensionVersion: bridge.expectedExtensionVersion,
      ...(mismatch ? { lastMismatch: structuredClone(mismatch) } : {}),
      bindingCount: bridge.bindingCount,
      pendingCount: bridge.pendingCount,
      connectedAt: bridge.connectedAt,
      lastSeenAt: bridge.lastSeenAt,
    };
    return {
      content: [{ type: "text", text: "Morrow checked the current Chrome and Bridge connection." }],
      structuredContent: {
        schema: health.schema,
        ready: health.ready,
        catalogDigest: health.catalogDigest,
        operationCount: health.operationCount,
        newQuizzesOperationCount: health.newQuizzesOperationCount,
        itemBankOperationCount: health.itemBankOperationCount,
        courseFileContentOperationCount: health.courseFileContentOperationCount,
        bridge: publicBridge,
      },
    };
  }

  private publicBrowserBindingIdentity(binding: BridgeBinding): JsonObject {
    return {
      sourceBindingId: binding.sourceBindingId,
      provider: binding.provider,
      ...(binding.courseId ? { courseId: binding.courseId } : {}),
      ...(binding.origin ? { origin: binding.origin } : {}),
      ...(binding.siteUrl ? { siteUrl: binding.siteUrl } : {}),
      ...(binding.principalFingerprint ? { principalFingerprint: binding.principalFingerprint } : {}),
      ...(binding.sessionGeneration !== undefined ? { sessionGeneration: binding.sessionGeneration } : {}),
      ...(binding.catalogDigest ? { catalogDigest: binding.catalogDigest } : {}),
      ...(binding.editPolicyRevision !== undefined ? { editPolicyRevision: binding.editPolicyRevision } : {}),
      ...(binding.editOptionsAvailable ? { editOptionsAvailable: true } : {}),
      ...(binding.firstReadCompleted ? { firstReadCompleted: true } : {}),
      runtimeVerified: binding.runtimeVerified,
    };
  }

  private browserProviderMapping(
    mapping: CatalogTool,
    binding: Readonly<{ provider?: unknown }>,
  ): CatalogTool {
    const provider = this.exactString(binding.provider, 30);
    if (provider !== "canvas" && provider !== "moodle") throw new Error("learner_roster_source_unavailable");
    if (mapping.upstreamId && mapping.capability?.provider === provider && isCanvasConnector(mapping)) return mapping;
    const candidate = this.catalog.tools.find((entry) => entry.upstreamId === mapping.upstreamId
      && entry.capability?.provider === provider && isCanvasConnector(entry));
    if (!candidate) throw new Error("learner_roster_source_unavailable");
    return candidate;
  }

  /** The course names the course list already projected for its connections, oldest dropped past this bound. */
  private projectedCourseNames = new Map<string, string>();

  private noteProjectedCourseName(sourceBindingId: string, courseName: string): void {
    this.projectedCourseNames.delete(sourceBindingId);
    this.projectedCourseNames.set(sourceBindingId, courseName);
    while (this.projectedCourseNames.size > 500) {
      this.projectedCourseNames.delete(this.projectedCourseNames.keys().next().value!);
    }
  }

  /**
   * The projected course name the course list tool already computed for one
   * connection, keyed by its `sourceBindingId`. A miss names nothing: the
   * caller shows the connection without a course name rather than serving the
   * Bridge's raw courseName.
   */
  connectionCourseName(sourceBindingId: string | null): string | null {
    if (!sourceBindingId) return null;
    return this.projectedCourseNames.get(sourceBindingId) ?? null;
  }

  private async publicBrowserBindingMetadata(
    mapping: CatalogTool,
    binding: BridgeBinding,
    options: { readonly signal?: AbortSignal },
  ): Promise<JsonObject> {
    const output = this.publicBrowserBindingIdentity(binding);
    if (!binding.courseName || !binding.courseId || binding.runtimeVerified !== true) return output;
    const sourceBindingId = binding.sourceBindingId;
    const bindingObject = binding as unknown as JsonObject;
    try {
      const providerMapping = this.browserProviderMapping(mapping, binding);
      const context = binding.provider === "canvas"
        ? await this.canvasLearnerContextForBinding(providerMapping, sourceBindingId, binding.courseId, bindingObject, options)
        : binding.provider === "moodle"
          ? await this.moodleLearnerContextForBinding(providerMapping, sourceBindingId, binding.courseId, bindingObject, options)
          : undefined;
      if (!context) return output;
      const courseName = redactLearnerEgress(binding.courseName, context);
      if (typeof courseName !== "string") throw new Error("privacy_browser_bindings_invalid");
      output.courseName = courseName;
      // A course name the course list already projected is what the review
      // server's pages may name this connection by: a cheap, already-known
      // lookup of the connections a person has open now, never a fresh read.
      if (sourceBindingId) this.noteProjectedCourseName(sourceBindingId, courseName);
    } catch (error) {
      if (options.signal?.aborted) throw error;
      // A connection id remains usable without free-text metadata. Do not
      // combine rosters or surface an unredacted name from another scope.
    }
    return output;
  }

  private async publicBrowserBindings(
    mapping: CatalogTool,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const schema = mapping.upstreamName === "morrow_canvas_bindings"
      ? "morrow.canvas-bindings.v1"
      : "morrow.browser-bindings.v1";
    const content = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    if (raw.isError === true || !content || content.schema !== schema
      || content.ok !== true || !Array.isArray(content.bindings)
      || !Number.isSafeInteger(content.count) || Number(content.count) !== content.bindings.length) {
      throw new Error("privacy_browser_bindings_invalid");
    }
    let bindings: readonly BridgeBinding[];
    try {
      bindings = normalizeBridgeBindings(content.bindings);
    } catch {
      throw new Error("privacy_browser_bindings_invalid");
    }
    if (mapping.upstreamName === "morrow_canvas_bindings" && bindings.some((binding) => binding.provider !== "canvas")) {
      throw new Error("privacy_browser_bindings_invalid");
    }
    const projected = await mapBounded(bindings, MAX_BROWSER_BINDING_EGRESS_CONTEXTS, async (binding) => (
      this.publicBrowserBindingMetadata(mapping, binding, options)
    ));
    return this.resultArtifacts.bound({
      content: [{ type: "text", text: "Morrow read the current browser course connections." }],
      structuredContent: {
        schema,
        ok: true,
        count: projected.length,
        bindings: projected,
      },
    });
  }

  /**
   * The Edit-options source call addresses a binding directly. It cannot use
   * verifiedBrowserBinding because it intentionally has no course_id input.
   */
  private async verifiedBrowserBindingBySource(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    if (!this.catalog.tools.some((candidate) => candidate.upstreamId === mapping.upstreamId && isCanvasConnector(candidate))) {
      throw new Error("learner_roster_source_unavailable");
    }
    const sourceBindingId = this.requestSourceBindingId(request);
    if (!sourceBindingId) throw new Error("learner_roster_binding_unavailable");
    const bindingTool = this.browserBindingsTool(mapping);
    if (!bindingTool) throw new Error("learner_roster_source_unavailable");
    const bindings = await this.callSourceOwned(bindingTool.publicName, {}, options);
    if (bindings.isError === true) throw new Error("privacy_edit_options_bindings_source_failed");
    const listed = browserBindingContent(bindings);
    const matches = listed.filter((binding) => {
      const provider = this.exactString(binding.provider, 30);
      return binding.runtimeVerified === true
        && binding.sourceBindingId === sourceBindingId
        && (provider === "canvas" || provider === "moodle" || provider === "blackboard")
        && this.exactString(binding.courseId, 160) !== null
        && typeof binding.origin === "string"
        && /^https:\/\//u.test(binding.origin)
        && typeof binding.principalFingerprint === "string"
        && /^[a-f0-9]{64}$/u.test(binding.principalFingerprint)
        && Number.isSafeInteger(binding.sessionGeneration)
        && Number(binding.sessionGeneration) >= 1
        && typeof binding.catalogDigest === "string"
        && /^[a-f0-9]{64}$/u.test(binding.catalogDigest)
        && Number.isSafeInteger(binding.editPolicyRevision)
        && Number(binding.editPolicyRevision) >= 0;
    });
    if (matches.length !== 1) {
      const named = listed.filter((binding) => binding.sourceBindingId === sourceBindingId);
      throw this.bindingMatchRefusal(await this.missingBrowserBindingReason(mapping, listed, new Error(named.length === 0
        ? "privacy_browser_binding_missing"
        : named.length === 1 && named[0]!.runtimeVerified !== true
          ? "privacy_browser_binding_unverified"
          : "privacy_edit_options_binding_mismatch"), options));
    }
    return matches[0]!;
  }

  /**
   * Morrow Bridge lists no connection while it is not connected to this Morrow, so a connection
   * that is missing for that reason is named as the Bridge: connecting the course cannot help yet.
   * The connector's health is read only on this failure path.
   */
  private async missingBrowserBindingReason(
    mapping: CatalogTool,
    listed: readonly JsonObject[],
    error: unknown,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<unknown> {
    if (!(error instanceof Error) || error.message !== "privacy_browser_binding_missing" || listed.length > 0) return error;
    const healthTools = this.catalog.tools.filter((candidate) => (
      candidate.upstreamId === mapping.upstreamId && this.isBrowserConnectorHealth(candidate)
    ));
    if (healthTools.length !== 1) return error;
    try {
      const raw = await this.callSourceOwned(healthTools[0]!.publicName, {}, options);
      const health = raw.isError !== true && isJsonObject(raw.structuredContent)
        && raw.structuredContent.schema === "morrow.canvas-connector.health.v1" ? raw.structuredContent : null;
      const bridge = health && isJsonObject(health.bridge) && health.bridge.schema === "morrow.bridge.health.v1" ? health.bridge : null;
      if (bridge?.connected !== false) return error;
      return new Error(isJsonObject(bridge.problem) && bridge.problem.code === "bridge_port_in_use"
        ? "privacy_browser_bridge_port_in_use"
        : "privacy_browser_bridge_not_connected");
    } catch {
      return error;
    }
  }

  private canonicalBrowserEditOptions(
    binding: JsonObject,
    value: unknown,
    expectedSourceBindingId: string,
  ): JsonObject {
    let options: ReturnType<typeof normalizeBridgeEditOptionsResult>;
    try {
      options = normalizeBridgeEditOptionsResult(value, expectedSourceBindingId);
    } catch {
      throw new Error("privacy_edit_options_shape_invalid");
    }
    const bindingPermission = isJsonObject(binding.editPermission) ? binding.editPermission : null;
    const detailPermission = options.editPermission as unknown as JsonObject | undefined;
    if (options.runtimeVerified !== true
      || options.provider !== binding.provider
      || options.catalogDigest !== binding.catalogDigest
      || options.policyRevision !== binding.editPolicyRevision
      || Boolean(bindingPermission) !== Boolean(detailPermission)) {
      throw new Error("privacy_edit_options_binding_changed");
    }
    if (bindingPermission && detailPermission) {
      const fields = ["schema", "revision", "scopeDigest", "catalogDigest", "sourceBindingId", "expiresAt"] as const;
      if (fields.some((field) => bindingPermission[field] !== detailPermission[field])
        || detailPermission.catalogDigest !== options.catalogDigest) {
        throw new Error("privacy_edit_options_permission_changed");
      }
    }
    return {
      ...options,
      options: options.options.map((option) => {
        if (option.availability !== "edit") return option;
        const reason = this.browserEditCategoryUnavailableReason(options.provider, option.id);
        return reason === null ? option : { ...option, availability: "review" as const, reviewReason: reason };
      }),
    } as unknown as JsonObject;
  }

  private async publicBrowserEditOptions(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const sourceBindingId = this.requestSourceBindingId(request);
    const structured = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    if (raw.isError === true || !sourceBindingId || !structured) {
      throw new Error("privacy_edit_options_source_failed");
    }
    const binding = await this.verifiedBrowserBindingBySource(mapping, request, options);
    const publicOptions = this.canonicalBrowserEditOptions(binding, structured, sourceBindingId);
    // The final MCP egress pass must inspect the complete canonical catalog
    // before it may replace a large result with an artifact handle.
    return {
      content: [{ type: "text", text: "Morrow read the available Edit actions for this saved browser connection." }],
      structuredContent: publicOptions,
    };
  }

  private async verifiedBrowserBinding(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    options: { readonly signal?: AbortSignal } = {},
    expectedProvider?: "canvas" | "moodle",
  ): Promise<JsonObject> {
    if (!isCanvasConnector(mapping)) throw new Error("learner_roster_source_unavailable");
    const bindingTool = this.browserBindingsTool(mapping);
    if (!bindingTool) throw new Error("learner_roster_source_unavailable");
    const bindings = await this.callSourceOwned(bindingTool.publicName, {}, options);
    if (bindings.isError === true) throw new Error("learner_roster_binding_unavailable");
    const listed = browserBindingContent(bindings);
    try {
      return this.matchVerifiedBrowserBinding(listed, request, expectedProvider);
    } catch (error) {
      throw this.bindingMatchRefusal(await this.missingBrowserBindingReason(mapping, listed, error, options));
    }
  }

  /**
   * Morrow Bridge listed its connections and none proves this one: it is missing, unverified,
   * changed, or for another course. That is a binding refusal, which the teaching-content fallback
   * never turns into a plain-scrubbed result. A bridge that is not connected, or whose port is
   * taken, cannot ground the roster for content it already returned, so there it stays an ordinary
   * roster failure (provenSourceBinding refuses it when the read itself failed).
   */
  private bindingMatchRefusal(error: unknown): unknown {
    if (error instanceof Error && /^privacy_browser_bridge_(?:not_connected|port_in_use)$/u.test(error.message)) return error;
    return asGuardRefusal(error);
  }

  private matchVerifiedBrowserBinding(
    bindings: readonly JsonObject[],
    request: Readonly<Record<string, unknown>>,
    expectedProvider?: "canvas" | "moodle",
  ): JsonObject {
    const sourceBindingId = this.requestSourceBindingId(request);
    const courseId = this.requestCourseId(request);
    if (!sourceBindingId || !courseId) throw new Error("learner_roster_binding_unavailable");
    const matches = bindings.filter((binding) => {
      const provider = this.exactString(binding.provider, 30);
      return binding.runtimeVerified === true
        && binding.sourceBindingId === sourceBindingId
        && binding.courseId === courseId
        && (provider === "canvas" || provider === "moodle")
        && (!expectedProvider || provider === expectedProvider)
        && typeof binding.origin === "string"
        && /^https:\/\//u.test(binding.origin)
        && typeof binding.principalFingerprint === "string"
        && /^[a-f0-9]{64}$/u.test(binding.principalFingerprint)
        && Number.isSafeInteger(binding.sessionGeneration)
        && Number(binding.sessionGeneration) >= 1
        && typeof binding.catalogDigest === "string"
        && /^[a-f0-9]{64}$/u.test(binding.catalogDigest);
    });
    if (matches.length !== 1) {
      // The named connection exists but its signed-in Canvas tab no longer proves it, which is the
      // state after Chrome restarts or the tab closes. That is a reconnect step, not a roster fault.
      const named = bindings.filter((binding) => binding.sourceBindingId === sourceBindingId && binding.courseId === courseId);
      // The connection is working and is for another course. Saying anything
      // about a privacy boundary here sends the person to the wrong thing: the
      // request names a course this connection does not carry.
      const connection = bindings.filter((binding) => binding.sourceBindingId === sourceBindingId);
      if (named.length === 0 && connection.length === 1 && connection[0]!.runtimeVerified === true) {
        throw new Error("canvas_course_not_connected");
      }
      // Morrow Bridge holds no connection by this name: the course was never connected here, was
      // disconnected, or Morrow Bridge itself is not connected and so lists none.
      if (connection.length === 0) throw new Error("privacy_browser_binding_missing");
      throw new Error(named.length === 1 && named[0]!.runtimeVerified !== true
        ? "privacy_browser_binding_unverified"
        : "learner_roster_binding_unavailable");
    }
    return matches[0]!;
  }

  private canvasBindingScope(binding: JsonObject, sourceBindingId: string, courseId: string): LearnerScope | null {
    const provider = this.exactString(binding.provider, 30);
    const bindingId = this.exactString(binding.sourceBindingId, 160);
    const boundCourse = this.exactString(binding.courseId, 30);
    const origin = this.exactString(binding.origin, 500);
    const principalFingerprint = this.exactString(binding.principalFingerprint, 500);
    const sessionGeneration = binding.sessionGeneration;
    if (provider !== "canvas" || binding.runtimeVerified !== true || bindingId !== sourceBindingId
      || boundCourse !== courseId || !origin || !principalFingerprint
      || !Number.isSafeInteger(sessionGeneration) || Number(sessionGeneration) < 0) return null;
    return {
      canvasOrigin: origin,
      account: sourceBindingId,
      course: courseId,
      principal: `${principalFingerprint}:${sessionGeneration}`,
      profile: this.config.profile,
    };
  }

  private moodleBindingScope(binding: JsonObject, sourceBindingId: string, courseId: string): LearnerScope | null {
    const provider = this.exactString(binding.provider, 30);
    const bindingId = this.exactString(binding.sourceBindingId, 160);
    const boundCourse = this.exactString(binding.courseId, 30);
    const origin = this.exactString(binding.origin, 500);
    const siteUrl = this.exactString(binding.siteUrl, 500);
    const principalFingerprint = this.exactString(binding.principalFingerprint, 500);
    const sessionGeneration = binding.sessionGeneration;
    if (provider !== "moodle" || binding.runtimeVerified !== true || bindingId !== sourceBindingId
      || boundCourse !== courseId || !origin || !siteUrl || !principalFingerprint
      || !Number.isSafeInteger(sessionGeneration) || Number(sessionGeneration) < 0) return null;
    try {
      const site = new URL(siteUrl);
      if (site.protocol !== "https:" || site.origin !== origin || site.search || site.hash || site.username || site.password) return null;
    } catch {
      return null;
    }
    return {
      canvasOrigin: siteUrl,
      account: sourceBindingId,
      course: courseId,
      principal: `${principalFingerprint}:${sessionGeneration}`,
      profile: this.config.profile,
    };
  }

  /** A class-readable field still carrying a learner label is refused before any operation is created. */
  private learnerLabelWriteRefusal(publicName: string, mapping: CatalogTool | undefined, args: Readonly<Record<string, unknown>>): JsonObject | null {
    if (mapping && isCanvasConversationTransfer(mapping)) return null;
    const field = learnerLabelInClassReadableField(args);
    if (!field) return null;
    return canonicalMorrowResult({
      tool: publicName,
      phase: "rejected",
      verificationStatus: "not_requested",
      result: {
        content: [{ type: "text", text: LEARNER_LABEL_IN_WRITE_REFUSAL }],
        isError: true,
        structuredContent: { schema: "morrow.problem.v1", code: "learner_label_in_write", field, resultState: "not_sent", recoverable: true },
      },
    });
  }

  private hasLearnerToken(value: unknown): boolean {
    if (typeof value === "string") return /\b(?:Student A[1-9][0-9]*|learner_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/u.test(value);
    if (Array.isArray(value)) return value.some((candidate) => this.hasLearnerToken(candidate));
    if (!isJsonObject(value)) return false;
    return Object.entries(value).some(([key, candidate]) => (
      key === "learner_token" || key === "learnerToken"
      || key === "candidate_token" || key === "candidateToken"
      || this.hasLearnerToken(candidate)
    ));
  }

  private rosterIdentities(value: unknown): readonly LearnerIdentity[] {
    if (!Array.isArray(value)) throw new Error("learner_roster_result_invalid");
    return value.map((candidate) => {
      if (!isJsonObject(candidate)) throw new Error("learner_roster_result_invalid");
      const id = candidate.id;
      if ((typeof id !== "string" && typeof id !== "number") || !String(id).trim()) {
        throw new Error("learner_roster_result_invalid");
      }
      const text = (field: string): string | undefined => {
        const raw = candidate[field];
        return typeof raw === "string" && raw.trim() && raw.trim().length <= 500 ? raw.trim() : undefined;
      };
      const aliasFields = ["sortable_name", "short_name", "display_name", "full_name", "fullname", "username", "integration_id", "uuid", "sis_login_id", "idnumber", "first_name", "last_name", "firstname", "lastname"];
      for (const field of ["name", "email", "login_id", "sis_user_id", ...aliasFields]) {
        if (candidate[field] != null && candidate[field] !== "" && !text(field)) throw new Error("learner_roster_result_invalid");
      }
      if (!text("name") && !text("fullname")) throw new Error("learner_roster_result_invalid");
      if (candidate.aliases != null && (!Array.isArray(candidate.aliases) || candidate.aliases.some((alias) => typeof alias !== "string" || !alias.trim() || alias.length > 500))) throw new Error("learner_roster_result_invalid");
      return normalizeLearnerIdentity({
        id: String(id),
        aliases: [...aliasFields.flatMap((field) => text(field) ? [text(field)!] : []), ...(Array.isArray(candidate.aliases) ? candidate.aliases as string[] : [])],
        name: text("name") ?? text("fullname"),
        ...(text("email") ? { email: text("email") } : {}),
        ...(text("login_id") ? { loginId: text("login_id") } : {}),
        ...(text("sis_user_id") ? { sisUserId: text("sis_user_id") } : {}),
      });
    });
  }

  private canvasPrivacyCollection(
    tool: CatalogTool,
    args: JsonObject,
    sourceBindingId: string,
    options: { readonly signal?: AbortSignal },
  ): Promise<readonly unknown[]> {
    // Pages a connected Canvas could not complete hide learners Morrow cannot
    // mask, so every failure here refuses instead of taking a fallback.
    return collectCanvasPrivacyCollection(async (nextPage) => {
      const result = await this.callSourceOwned(tool.publicName, {
        ...args,
        morrow_max_pages: 50,
        _morrow: { source_binding_id: sourceBindingId, list_resume: nextPage ? { next_page: nextPage } : {} },
      }, options);
      const content = isJsonObject(result.structuredContent) ? result.structuredContent : null;
      if (result.isError === true || !content || content.schema !== "morrow.canvas-connector.result.v1"
        || content.ok !== true || content.commandKind !== "invoke_read" || !isJsonObject(content.result)) {
        throw new Error("learner_roster_result_incomplete");
      }
      return content.result;
    }, "learner_roster_result_incomplete").catch((error: unknown) => {
      throw asGuardRefusal(error);
    });
  }

  // A connected Moodle that answers the roster read without a complete, matching
  // roster has students Morrow cannot mask, so the read refuses instead of
  // taking the teaching-content fallback.
  private provenMoodleRoster(result: JsonObject, binding: JsonObject): readonly LearnerIdentity[] {
    try {
      return this.completeMoodleRoster(result, binding);
    } catch (error) {
      throw asGuardRefusal(error);
    }
  }

  private completeMoodleRoster(result: JsonObject, binding: JsonObject): readonly LearnerIdentity[] {
    const content = isJsonObject(result.structuredContent) ? result.structuredContent : null;
    const browser = content && content.schema === "morrow.canvas-connector.result.v1" && isJsonObject(content.result)
      ? content.result
      : null;
    if (!browser || content!.ok !== true || content!.commandKind !== "invoke_read"
      || browser.schema !== "morrow.moodle-browser-result.v1" || browser.ok !== true
      || browser.sent !== true || !isJsonObject(browser.data)
      || browser.data.schema !== "morrow.moodle-course-roster.v1") {
      throw new Error("learner_roster_source_unavailable");
    }
    if (browser.truncated !== false) {
      throw new Error("learner_roster_result_incomplete");
    }
    const roster = browser.data;
    const expected = ["sourceBindingId", "courseId", "origin", "siteUrl", "principalFingerprint", "sessionGeneration", "catalogDigest"] as const;
    if (roster.schema !== "morrow.moodle-course-roster.v1" || roster.status !== "complete" || roster.complete !== true
      || expected.some((field) => roster[field] !== binding[field])) {
      throw new Error("learner_roster_result_mismatch");
    }
    const proof = isJsonObject(roster.proof) ? roster.proof : null;
    if (!Array.isArray(roster.identities) || !proof || proof.rowCount !== roster.identities.length
      || proof.identityCount !== roster.identities.length || !Number.isSafeInteger(proof.pageCount) || Number(proof.pageCount) < 1
      || Number(proof.pageCount) > 100 || !Number.isSafeInteger(proof.requestCount) || Number(proof.requestCount) < Number(proof.pageCount)
      || (proof.totalRows !== undefined && proof.totalRows !== roster.identities.length)) {
      throw new Error("learner_roster_result_incomplete");
    }
    return this.rosterIdentities(roster.identities);
  }

  private async canvasLearnerContext(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<BoundLearnerTextRedactionContext | undefined> {
    if (!isCanvasConnector(mapping) || mapping.capability?.provider !== "canvas") return undefined;
    const sourceBindingId = this.requestSourceBindingId(request);
    const requestedCourseId = this.requestCourseId(request)
      ?? courseIdFromCourseTarget(mapping, request as JsonObject)
      ?? (sourceBindingId && canvasCourseFreeScope(mapping) ? await this.boundCourseId(mapping, request, options) : null);
    if (!sourceBindingId || !requestedCourseId) return undefined;
    const binding = await this.verifiedBrowserBinding(mapping, {
      ...request,
      course_id: requestedCourseId,
    }, options, "canvas");
    return this.canvasLearnerContextForBinding(
      mapping,
      sourceBindingId,
      requestedCourseId,
      binding,
      options,
    );
  }

  /**
   * Proves the named course connection the way the learner context does, without reading a roster,
   * for a read the source could not make. That result carries no course content to fall back to, so
   * every reason the connection is not proven, a closed Morrow Bridge included, is a binding refusal
   * the person can act on. Returns when the request names no connection to prove.
   */
  private async provenSourceBinding(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<void> {
    try {
      await this.provenSourceBindingUnchecked(mapping, request, options);
    } catch (error) {
      throw asGuardRefusal(error);
    }
  }

  private async provenSourceBindingUnchecked(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<void> {
    if (!isCanvasConnector(mapping)) return;
    const sourceBindingId = this.requestSourceBindingId(request);
    if (!sourceBindingId) return;
    if (mapping.capability?.provider === "moodle") {
      if (this.requestCourseId(request)) await this.verifiedBrowserBinding(mapping, request, options, "moodle");
      return;
    }
    if (mapping.capability?.provider !== "canvas") return;
    const courseId = this.requestCourseId(request)
      ?? courseIdFromCourseTarget(mapping, request as JsonObject)
      ?? (canvasCourseFreeScope(mapping) ? await this.boundCourseId(mapping, request, options) : null);
    if (!courseId) return;
    await this.verifiedBrowserBinding(mapping, { ...request, course_id: courseId }, options, "canvas");
  }

  /**
   * The selected course of the named connection. A request that names no course is still made through
   * one connection, and learner tokens belong to that connection's course roster.
   */
  private async boundCourseId(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<string | null> {
    const binding = await this.verifiedBrowserBindingBySource(mapping, request, options);
    return this.exactString(binding.courseId, 160);
  }

  private async canvasLearnerContextForBinding(
    mapping: CatalogTool,
    sourceBindingId: string,
    requestedCourseId: string,
    binding: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<BoundLearnerTextRedactionContext> {
    const rosterTool = this.canvasRosterTool(mapping);
    if (!rosterTool) throw new Error("learner_roster_source_unavailable");
    const scope = this.canvasBindingScope(binding, sourceBindingId, requestedCourseId);
    if (!scope) throw new Error("learner_roster_binding_unavailable");
    const contexts = this.responseLearnerContexts.getStore();
    const scopeKey = JSON.stringify(scope);
    const existing = contexts?.get(scopeKey);
    if (existing) {
      if (!existing.learnerRoster.isReady(scope)) throw new Error("learner_roster_scope_unavailable");
      return existing;
    }
    const roster = await this.canvasPrivacyCollection(rosterTool, {
      course_id: scope.course,
      include: ["enrollments", "uuid"],
      enrollment_type: ["student"],
      enrollment_state: ["active", "invited", "rejected", "completed", "inactive"],
    }, sourceBindingId, options);
    const historyTools = this.catalog.tools.filter((candidate) => candidate.upstreamId === mapping.upstreamId
      && candidate.upstreamName === "canvas_list_enrollments_courses" && candidate.annotations?.readOnlyHint === true
      && candidate.capability?.route.backend === "canvas-connector");
    if (historyTools.length !== 1) throw new Error("learner_roster_source_unavailable");
    const history = await this.canvasPrivacyCollection(historyTools[0]!, {
      course_id: scope.course, type: ["StudentEnrollment"], state: ["deleted"], include: ["uuid"],
    }, sourceBindingId, options);
    const currentBinding = await this.verifiedBrowserBinding(mapping, { course_id: scope.course, _morrow: { source_binding_id: sourceBindingId } }, options, "canvas");
    if (JSON.stringify(this.canvasBindingScope(currentBinding, sourceBindingId, scope.course)) !== JSON.stringify(scope)) {
      throw asGuardRefusal(new Error("learner_roster_binding_unavailable"));
    }
    const learnerRoster = new LearnerRoster();
    learnerRoster.register(scope, canvasPrivacyRoster(roster, history, scope.course));
    const context = {
      learnerRoster,
      learnerVault: this.learnerVault,
      learnerScope: scope,
      readAuthorityScope: {
        bindingScope: this.effectBindingScope(mapping, {
          course_id: requestedCourseId,
          _morrow: { source_binding_id: sourceBindingId },
        }, binding),
        courseId: requestedCourseId,
      },
    };
    contexts?.set(scopeKey, context);
    return context;
  }

  private async moodleLearnerContext(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<BoundLearnerTextRedactionContext | undefined> {
    if (!isCanvasConnector(mapping)) return undefined;
    const sourceBindingId = this.requestSourceBindingId(request);
    const requestedCourseId = this.requestCourseId(request);
    if (!sourceBindingId || !requestedCourseId) return undefined;
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    return this.moodleLearnerContextForBinding(mapping, sourceBindingId, requestedCourseId, binding, options);
  }

  private async moodleLearnerContextForBinding(
    mapping: CatalogTool,
    sourceBindingId: string,
    requestedCourseId: string,
    binding: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<BoundLearnerTextRedactionContext> {
    const rosterTool = this.moodleRosterTool(mapping);
    if (!rosterTool) throw new Error("learner_roster_source_unavailable");
    const scope = this.moodleBindingScope(binding, sourceBindingId, requestedCourseId);
    if (!scope) throw new Error("learner_roster_binding_unavailable");
    const contexts = this.responseLearnerContexts.getStore();
    const scopeKey = JSON.stringify(scope);
    const existing = contexts?.get(scopeKey);
    if (existing) {
      if (!existing.learnerRoster.isReady(scope)) throw new Error("learner_roster_scope_unavailable");
      return existing;
    }
    const roster = await this.callSourceOwned(rosterTool.publicName, {
      course_id: Number(scope.course),
      _morrow: { source_binding_id: sourceBindingId },
    }, options);
    if (roster.isError === true) throw asGuardRefusal(new Error("learner_roster_result_incomplete"));
    const learnerRoster = new LearnerRoster();
    learnerRoster.register(scope, this.provenMoodleRoster(roster, binding));
    const context = {
      learnerRoster,
      learnerVault: this.learnerVault,
      learnerScope: scope,
      readAuthorityScope: {
        bindingScope: this.effectBindingScope(mapping, {
          course_id: requestedCourseId,
          _morrow: { source_binding_id: sourceBindingId },
        }, binding),
        courseId: requestedCourseId,
      },
    };
    contexts?.set(scopeKey, context);
    return context;
  }

  private moodleUserIdForToken(token: string, context: LearnerTextRedactionContext): number {
    const identity = context.learnerVault.resolve(context.learnerScope, token);
    context.learnerRoster.observe(context.learnerScope, [identity]);
    if (!/^[1-9][0-9]{0,18}$/.test(identity.id)) throw new Error("learner_token_unavailable");
    const userId = Number(identity.id);
    if (!Number.isSafeInteger(userId) || userId < 1) throw new Error("learner_token_unavailable");
    return userId;
  }

  private async moodleEnrolmentCandidateUserId(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<number> {
    const sourceBindingId = this.requestSourceBindingId(request);
    const courseId = this.requestCourseId(request);
    const token = request.candidate_token;
    if (!sourceBindingId || !courseId || !isMoodleLearnerToken(token)) {
      throw new Error("learner_token_unavailable");
    }
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "moodle");
    const scope = this.moodleBindingScope(binding, sourceBindingId, courseId);
    if (!scope) throw new Error("learner_token_unavailable");
    const identity = this.learnerVault.resolve(scope, token);
    if (!/^[1-9][0-9]{0,18}$/u.test(identity.id) || typeof identity.name !== "string"
      || identity.name.length < 1 || identity.name.length > 200 || identity.name !== identity.name.trim()
      || /[\u0000-\u001f\u007f]/u.test(identity.name)) {
      throw new Error("learner_token_unavailable");
    }
    const candidateTool = this.moodleEnrolmentCandidateTool(mapping);
    if (!candidateTool) throw new Error("learner_token_unavailable");
    options.signal?.throwIfAborted();
    const fresh = await this.callSourceOwned(candidateTool.publicName, {
      course_id: Number(courseId),
      query: identity.name,
      _morrow: { source_binding_id: sourceBindingId },
    }, options);
    const candidate = this.privateMoodleEnrolmentCandidate(fresh, courseId);
    if (candidate.userId !== identity.id) throw new Error("learner_token_unavailable");
    const userId = Number(candidate.userId);
    if (!Number.isSafeInteger(userId) || userId < 1) throw new Error("learner_token_unavailable");
    return userId;
  }

  private privacyContext(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    learner: LearnerTextRedactionContext | undefined,
  ) {
    const course = this.requestCourseId(request);
    return {
      descriptor: this.outputPrivacy(mapping),
      allowUnrosteredCanvasIdentities: this.allowUnrosteredCanvasIdentities(mapping),
      learnerVault: this.learnerVault,
      // The Blackboard Learn REST source holds its course roster inside its own
      // process and returns learner tokens, never learner identities. Morrow's
      // roster boundary is a browser-session one: it has no binding for this
      // source and can register no roster for it, so requiring one here would
      // refuse every Blackboard result instead of protecting one.
      // `scopedNativeEgress` states the same for the MCP boundary.
      ...(mapping.upstreamId === "blackboard-rest" ? { learnerBoundary: "source" as const } : {}),
      ...(learner ? { learnerRoster: learner.learnerRoster, learnerScope: learner.learnerScope } : {
        learnerScope: {
          canvasOrigin: this.config.privacy.canvasOrigin,
          account: this.config.privacy.account,
          course: course || "unbound",
          principal: this.config.privacy.principal,
          profile: this.config.profile,
        },
      }),
      artifacts: this.artifacts,
    };
  }

  private privacyFailure(error: unknown): JsonObject {
    const code = error instanceof Error && /^[a-z0-9_]{1,160}$/u.test(error.message) && (
      canvasCourseSummaryRoute(error.message.replace(/_(?:request_invalid|result_invalid|invalid)$/u, "")) !== null || /^canvas_course_not_connected$|^learner_roster_|^learner_token_|^privacy_|^moodle_assignment_submission_summary_|^moodle_quiz_attempt_summary_|^moodle_quiz_attempt_|^moodle_quiz_manual_grading_queue_|^moodle_quiz_regrade_report_|^moodle_forum_activity_summary_|^moodle_scorm_attempt_summary_|^moodle_scorm_learner_report_|^moodle_grade_report_summary_|^moodle_learner_grade_report_|^moodle_course_participants_|^moodle_enrolment_methods_|^moodle_participant_enrolment_|^moodle_question_bank_impact_scope_|^moodle_course_activity_report_|^moodle_course_participation_report_|^moodle_course_completion_report_|^moodle_course_log_summary_|^moodle_course_dates_report_|^moodle_site_inventory_|^moodle_role_definitions_|^moodle_courses_/u.test(error.message))
      ? error.message
      : "morrow_result_processing_failed";
    return {
      content: [{ type: "text", text: privacyProblemText(code) }],
      isError: true,
      structuredContent: { schema: "morrow.problem.v1", code },
    };
  }

  /**
   * Canvas includes the current person's enrollment and can include teacher
   * records inside a Course response. Those records are not part of the
   * selected-course read contract and cannot be resolved through its student
   * roster. Rebuild the provider Course from its identity-free documented
   * fields before the generic exact-roster boundary inspects its text.
   */
  private publicCanvasCourseRaw(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
  ): JsonObject {
    if (mapping.upstreamName !== "canvas_get_single_course_courses"
      || mapping.annotations?.readOnlyHint !== true
      || mapping.capability?.provider !== "canvas"
      || !isCanvasConnector(mapping)) return raw;
    // A read the source could not make carries no Course. It crosses as the source's own sanitized
    // reason, the same as every other read, so the person is told what to do next.
    if (raw.isError === true) return raw;
    const courseId = this.exactString(request.id, 19);
    const structured = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const result = structured && isJsonObject(structured.result) ? structured.result : null;
    const course = result && isJsonObject(result.data) ? result.data : null;
    if (!courseId || !/^[1-9][0-9]{0,18}$/u.test(courseId)
      || !structured || structured.schema !== "morrow.canvas-connector.result.v1"
      || structured.ok !== true || structured.provider !== "canvas" || structured.commandKind !== "invoke_read"
      || !result || result.ok !== true || result.sent !== true || result.truncated !== false
      || !course || exactDecimalId(course.id) !== courseId) {
      throw new Error("privacy_canvas_course_result_invalid");
    }
    const projectedCourse: JsonObject = {};
    for (const [key, value] of Object.entries(course)) {
      if (!CANVAS_COURSE_PUBLIC_FIELDS.has(key)) continue;
      const projected = projectCanvasCourseValue(key, value);
      if (projected !== undefined) projectedCourse[key] = projected as JsonObject[string];
    }
    const projected = structuredClone(raw);
    const projectedStructured = projected.structuredContent as JsonObject;
    const projectedResult = projectedStructured.result as JsonObject;
    projectedResult.data = projectedCourse;
    return projected;
  }

  /** Remove browser-only hidden markup and credential URLs before course data reaches the AI boundary. */
  private publicCanvasCourseContentRaw(mapping: CatalogTool, raw: JsonObject): JsonObject {
    if (mapping.annotations?.readOnlyHint !== true || mapping.capability?.provider !== "canvas"
      || !isCanvasConnector(mapping) || raw.isError === true) return raw;
    const structured = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    const result = structured && isJsonObject(structured.result) ? structured.result : null;
    if (structured?.schema !== "morrow.canvas-connector.result.v1" || structured.ok !== true
      || structured.commandKind !== "invoke_read" || !result || result.ok !== true || result.sent !== true) return raw;
    const projected = structuredClone(raw);
    const projectedResult = (projected.structuredContent as JsonObject).result as JsonObject;
    if (mapping.upstreamName === "canvas_get_course_settings" && isJsonObject(projectedResult.data)) {
      delete projectedResult.data.image;
    }
    if (CANVAS_PAGE_HTML_READS.has(mapping.upstreamName)) {
      const sanitizeBodies = (value: unknown, depth = 0): void => {
        if (depth > 12 || value === null || typeof value !== "object") return;
        if (Array.isArray(value)) { value.forEach((entry) => sanitizeBodies(entry, depth + 1)); return; }
        const object = value as JsonObject;
        for (const [key, child] of Object.entries(object)) {
          if (key === "body" && typeof child === "string") object[key] = sanitizeCanvasPageHtml(child);
          else sanitizeBodies(child, depth + 1);
        }
      };
      sanitizeBodies(projectedResult.data);
    }
    return projected;
  }

  /**
   * The plain stage-1 fallback for a teaching-content read whose roster could
   * not answer. The descriptor becomes course data because the plain scrub,
   * not a roster projection, is what protects this value.
   */
  private plainTeachingFallback(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    value: unknown,
    error: unknown,
  ): JsonObject {
    const descriptor = this.outputPrivacy(mapping) ?? {
      allowedFields: [],
      fieldPolicy: "scrub-sensitive" as const,
      dataClass: "course" as const,
      maxRecords: 10_000,
      maxBytes: 2_000_000,
      freeText: "allow" as const,
      learnerTokens: false,
      artifactInspection: "deny" as const,
      aiClientAdmission: "allow" as const,
    };
    const normalized = normalizeUpstreamResult(plainScrubEgress(value), {
      mapping,
      catalogDigest: this.catalog.digest,
      privacy: {
        ...this.privacyContext(mapping, request, undefined),
        descriptor: { ...descriptor, dataClass: "course" as const },
      },
    });
    return annotateNamesMayNotBeMasked(normalized, egressPrivacyErrorType(error));
  }

  /** The exact catalog route key a capability row names, when it carries one. */
  private capabilityRouteKey(mapping: CatalogTool): string | undefined {
    const capability = mapping.capability as { readonly sourceExport?: unknown } | undefined;
    return typeof capability?.sourceExport === "string" ? capability.sourceExport : undefined;
  }

  private async publicSourceResult(
    mapping: CatalogTool,
    request: Readonly<Record<string, unknown>>,
    raw: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const rawMeta = isJsonObject(raw._meta) ? raw._meta : null;
    const operationMeta = rawMeta && isJsonObject(rawMeta["io.morrow/gateway"])
      ? rawMeta["io.morrow/gateway"]
      : null;
    const rawProblem = isJsonObject(raw.structuredContent) ? raw.structuredContent : null;
    // This result is generated before any source call. Rebuild it from the
    // gateway's fixed fields so ordinary cancellation retains its safe state.
    if (options.signal?.aborted && raw.isError === true
      && rawProblem?.schema === "morrow.problem.v1"
      && rawProblem.code === "request_cancelled_before_dispatch") {
      return {
        content: [{ type: "text", text: `Morrow cancelled ${mapping.publicName} before source dispatch.` }],
        isError: true,
        structuredContent: {
          schema: "morrow.problem.v1",
          code: "request_cancelled_before_dispatch",
          recoverable: true,
        },
        ...(operationMeta ? { _meta: { "io.morrow/gateway": structuredClone(operationMeta) } } : {}),
      };
    }
    // A failure while binding the finished result (a privacy refusal there, or a processing failure)
    // is final. Only a projection step that failed before it may take the teaching-content fallback.
    let bindFailed = false;
    const bindResult = (...args: Parameters<ResultArtifactStore["bound"]>): JsonObject => {
      try {
        return this.resultArtifacts.bound(...args);
      } catch (error) {
        bindFailed = true;
        throw error;
      }
    };
    try {
      if (mapping.annotations?.readOnlyHint === true && mapping.capability?.provider === "moodle" && !moodleSourceHistoryAvailable(mapping.upstreamName, mapping.capability.authority.dataClass)) {
        throw new Error("privacy_moodle_history_dictionary_unavailable");
      }
      if (this.isBrowserBindings(mapping)) {
        return await this.publicBrowserBindings(mapping, raw, options);
      }
      if (this.isBrowserConnectorHealth(mapping)) {
        return this.publicBrowserConnectorHealth(raw);
      }
      if (this.isBrowserEditOptions(mapping)) {
        return await this.publicBrowserEditOptions(mapping, request, raw, options);
      }
      if (this.isCanvasClassicQuizSubmissionSummary(mapping)) {
        const projected = await this.publicCanvasClassicQuizSubmissionSummary(mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return projected;
      }
      const courseSummaryRoute = this.canvasCourseSummaryRouteFor(mapping);
      if (courseSummaryRoute) {
        const projected = await this.publicCanvasCourseSummary(courseSummaryRoute, mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      if (this.isMoodleAssignmentSubmissionSummary(mapping)) {
        const projected = await this.publicMoodleAssignmentSubmissionSummary(mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      if (this.isMoodleAssignmentSubmission(mapping)) {
        const projected = await this.publicMoodleAssignmentSubmission(mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      if (this.isMoodleAssignmentFeedback(mapping)) {
        const projected = await this.publicMoodleAssignmentFeedback(mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      if (this.isMoodleQuizAttemptSummary(mapping)) {
        const projected = await this.publicMoodleQuizAttemptSummary(mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      if (this.isMoodleQuizAttempt(mapping)) {
        const projected = await this.publicMoodleQuizAttempt(mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      if (this.isMoodleQuizManualGradingQueue(mapping)) {
        const projected = await this.publicMoodleQuizManualGradingQueue(mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      if (this.isMoodleQuizRegradeReport(mapping)) {
        const projected = await this.publicMoodleQuizRegradeReport(mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      if (this.isMoodleQuestionBankImpactScope(mapping)) {
        const projected = await this.publicMoodleQuestionBankImpactScope(mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      if (this.isMoodleLessonPageList(mapping)) {
        const projected = await this.publicMoodleLessonPageList(mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      if (this.isMoodleLessonPage(mapping)) {
        const projected = await this.publicMoodleLessonPage(mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      const activityContentRead = this.moodleActivityContentRead(mapping);
      if (activityContentRead) {
        const projected = await this.publicMoodleActivityContentRead(activityContentRead, mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      if (this.isMoodleScormAttemptSummary(mapping)) {
        const projected = await this.publicMoodleScormAttemptSummary(mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      if (this.isMoodleScormLearnerReport(mapping)) {
        const projected = await this.publicMoodleScormLearnerReport(mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      if (this.isMoodleGradeReportSummary(mapping)) {
        const projected = await this.publicMoodleGradeReportSummary(mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      if (this.isMoodleLearnerGradeReport(mapping)) {
        const projected = await this.publicMoodleLearnerGradeReport(mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      if (this.isMoodleCourseParticipants(mapping)) {
        const projected = await this.publicMoodleCourseParticipants(mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      if (this.isMoodleEnrolmentMethods(mapping)) {
        const projected = await this.publicMoodleEnrolmentMethods(mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      if (this.isMoodleParticipantEnrolment(mapping)) {
        const projected = await this.publicMoodleParticipantEnrolment(mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      if (this.isMoodleCourseList(mapping)) {
        const projected = this.publicMoodleCourseList(mapping, request, raw);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      const courseReportRead = this.moodleCourseReportRead(mapping);
      if (courseReportRead) {
        const projected = await this.publicMoodleCourseReportRead(courseReportRead, mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      const siteAdministrationRead = this.moodleSiteAdministrationRead(mapping);
      if (siteAdministrationRead) {
        const projected = await this.publicMoodleSiteAdministrationRead(siteAdministrationRead, mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      if (this.isMoodleForumActivitySummary(mapping)) {
        const projected = await this.publicMoodleForumActivitySummary(mapping, request, raw, options);
        if (operationMeta) {
          projected._meta = {
            ...(isJsonObject(projected._meta) ? projected._meta : {}),
            "io.morrow/gateway": structuredClone(operationMeta),
          };
        }
        return bindResult(projected);
      }
      const projectedRaw = this.publicCanvasCourseRaw(mapping, request, this.publicCanvasCourseContentRaw(mapping, raw));
      let learner: BoundLearnerTextRedactionContext | undefined;
      const outcome = await stagedEgressPrivacy<JsonObject>({
        toolName: mapping.upstreamName,
        dataClass: mapping.capability?.authority.dataClass,
        routeKey: this.capabilityRouteKey(mapping),
        request,
        load: () => projectedRaw,
        ground: async (value) => {
          // A read the source could not make carries no course content. It
          // crosses as the source's own sanitized reason without a roster.
          if (value.isError === true) {
            // The course connection is still proven first, so an unproven or changed connection is
            // refused with its own reconnect step rather than the source's generic failure.
            await this.provenSourceBinding(mapping, request, options);
            return normalizeUpstreamResult(value, {
              mapping,
              catalogDigest: this.catalog.digest,
              privacy: this.privacyContext(mapping, request, undefined),
            });
          }
          const grounded = mapping.capability?.provider === "moodle"
            ? await this.moodleLearnerContext(mapping, request, options)
            : await this.canvasLearnerContext(mapping, request, options);
          if (isCanvasConnector(mapping) && !grounded) throw new Error("learner_roster_binding_unavailable");
          const normalized = normalizeUpstreamResult(value, {
            mapping,
            catalogDigest: this.catalog.digest,
            privacy: this.privacyContext(mapping, request, grounded),
          });
          learner = grounded;
          return normalized;
        },
        fallback: (value, error) => {
          learner = undefined;
          return this.plainTeachingFallback(mapping, request, value, error);
        },
      });
      const normalized = outcome.value;
      if (operationMeta) {
        normalized._meta = {
          ...(isJsonObject(normalized._meta) ? normalized._meta : {}),
          "io.morrow/gateway": structuredClone(operationMeta),
        };
      }
      const groundedLearner = learner;
      return bindResult(normalized, groundedLearner
        ? (value) => redactLearnerEgress(value, {
            ...groundedLearner,
            allowUnrosteredCanvasIdentities: this.allowUnrosteredCanvasIdentities(mapping),
          }) as JsonObject
        : undefined);
    } catch (error) {
      // A special-case projection can fail before the staged function sees it.
      // A teaching-content read still returns its text through the plain scrub;
      // every other read keeps the named refusal.
      if (!bindFailed && raw.isError !== true && !isGuardRefusal(error) && isTeachingContentRead(mapping.upstreamName, mapping.capability?.authority.dataClass, {
        routeKey: this.capabilityRouteKey(mapping),
        request,
      })) {
        return this.resultArtifacts.bound(this.plainTeachingFallback(mapping, request, raw, error));
      }
      return this.privacyFailure(error);
    }
  }

  /** The frozen source tool one saved operation was planned for, while that record exists. */
  private frozenOperationToolName(operationId: string | null): string | null {
    if (!operationId?.startsWith("op:")) return null;
    try {
      return this.effects.get(operationId).publicToolName;
    } catch {
      return null;
    }
  }

  /**
   * Final native-tool boundary. Native handlers can keep raw Canvas evidence
   * while they validate it, but must use this method before MCP serializes it.
   */
  private egressRequest(request: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
    if (this.requestSourceBindingId(request)) return request;
    const operationId = this.exactString(request.operation_id ?? request.operationId, 160);
    if (!operationId?.startsWith("op:")) return request;
    try {
      const operation = this.effects.get(operationId);
      return isJsonObject(operation.plan.arguments) ? operation.plan.arguments : request;
    } catch {
      return request;
    }
  }

  private strictNativeEgress(value: unknown, depth = 0, allowBlackboardReferences = false): unknown {
    if (depth > 12) return "[redacted]";
    if (typeof value === "string") {
      return /(?:bearer\s+|cookie=|csrf|token=|(?<![\w.+-])[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|<[^>]+(?:hidden|display\s*:\s*none))/iu.test(value)
        ? "[redacted]"
        : value;
    }
    if (Array.isArray(value)) return value.map((entry) => this.strictNativeEgress(entry, depth + 1, allowBlackboardReferences));
    if (!isJsonObject(value)) return value;
    const normalizedKeys = new Set(Object.keys(value).map((key) => key.normalize("NFKC").replace(/[\s_-]/gu, "").toLocaleLowerCase("en-US")));
    const identityLike = (
      ["email", "primaryemail", "loginid", "sisuserid", "sispersonid", "pseudonymid", "avatarimageurl"].some((key) => normalizedKeys.has(key))
      && ["id", "userid", "learnerid", "studentid", "canvasuserid", "name", "displayname", "fullname", "studentname"].some((key) => normalizedKeys.has(key))
    );
    if (identityLike) return "[redacted]";
    const output: JsonObject = {};
    for (const [key, child] of Object.entries(value)) {
      const normalized = key.normalize("NFKC").replace(/[\s_-]/gu, "").toLocaleLowerCase("en-US");
      if (/^(?:authorization|bearer|accesstoken|refreshtoken|csrf|cookie|secret|credential|jwt)$/u.test(normalized)
        || PRIVATE_EGRESS_FIELD_KEYS.has(normalized)
        || ["email", "primaryemail", "loginid", "sisuserid", "sispersonid", "pseudonymid"].includes(normalized)) continue;
      if (normalized === "blob" && typeof child === "string") {
        throw new Error("privacy_resource_blob_refused");
      }
      if (["learner", "learners", "student", "students", "user", "users", "person", "people", "enrollment", "enrollments", "submission", "submissions", "gradebook", "recipients", "members"].includes(normalized)) {
        if (allowBlackboardReferences && ["learners", "members"].includes(normalized) && Array.isArray(child)
          && child.every((entry) => isJsonObject(entry)
            && typeof entry.learnerToken === "string" && /^Student A[1-9][0-9]*$/.test(entry.learnerToken)
            && Object.keys(entry).every((field) => ["learnerToken", "courseRoleId", "availability"].includes(field))
            && [entry.courseRoleId, entry.availability].every((field) => field === undefined || (typeof field === "string" && /^[A-Za-z0-9_.:-]{1,100}$/.test(field))))) {
          output[key] = child;
          continue;
        }
        output[key] = "[redacted]";
        continue;
      }
      output[key] = this.strictNativeEgress(child, depth + 1, allowBlackboardReferences);
    }
    return output;
  }

  private isMoodleStagedFileMetadata(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
    toolName?: string,
  ): boolean {
    const sourceBindingId = this.requestSourceBindingId(request);
    const courseId = this.requestCourseId(request);
    if (!sourceBindingId || !courseId) return false;
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const plan = isJsonObject(value.plan)
      ? value.plan
      : structured && isJsonObject(structured.plan)
        ? structured.plan
        : null;
    const planTool = this.exactString(plan?.tool, 160);
    const stagedTools = new Set(Object.values(MOODLE_STAGED_FILE_CAPABILITIES).map((capability) => capability.toolName));
    const planTools = new Set(Object.values(MOODLE_STAGED_FILE_CAPABILITIES).map((capability) => capability.publicPlanToolName));
    return (typeof toolName === "string" && planTools.has(toolName))
      || (typeof structured?.tool === "string" && planTools.has(structured.tool))
      || (typeof value.publicToolName === "string" && stagedTools.has(value.publicToolName))
      || (typeof structured?.publicToolName === "string" && stagedTools.has(structured.publicToolName))
      || (planTool !== null && stagedTools.has(planTool));
  }

  private browserEditOptionsResult(value: JsonObject): JsonObject | null {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const data = structured && isJsonObject(structured.data) ? structured.data : null;
    const candidates = this.catalog.tools.filter((candidate) => this.isBrowserEditOptions(candidate));
    if (!structured || candidates.length !== 1
      || structured.schema !== "morrow.result.v1"
      || structured.tool !== candidates[0]!.publicName
      || structured.backend !== candidates[0]!.upstreamId
      || !data || data.schema !== "morrow.bridge.edit-options.v1") return null;
    return data;
  }

  private async redactBrowserEditOptionsEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const sourceBindingId = this.requestSourceBindingId(request);
    const candidates = this.catalog.tools.filter((candidate) => this.isBrowserEditOptions(candidate));
    if (!sourceBindingId || candidates.length !== 1) throw new Error("learner_roster_binding_unavailable");
    const data = this.browserEditOptionsResult(value);
    if (!data) throw new Error("learner_roster_binding_unavailable");
    const binding = await this.verifiedBrowserBindingBySource(candidates[0]!, request, options);
    const publicOptions = this.canonicalBrowserEditOptions(binding, data, sourceBindingId);
    return canonicalMorrowResult({
      result: {
        content: [{ type: "text", text: "Morrow read the available Edit actions for this saved browser connection." }],
        structuredContent: publicOptions,
      },
      tool: candidates[0]!.publicName,
      backend: candidates[0]!.upstreamId,
      phase: "read",
      verificationStatus: "not_applicable",
    });
  }

  private async scopedNativeEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
    options: { readonly signal?: AbortSignal; readonly toolName?: string },
  ): Promise<JsonObject> {
    const sourceBindingId = this.requestSourceBindingId(request);
    if (!sourceBindingId) return this.strictNativeEgress(value) as JsonObject;
    if (options.toolName === PUBLIC_MOODLE_ENROLMENT_CANDIDATE_TOOL) {
      return this.strictNativeEgress(value) as JsonObject;
    }
    // Blackboard Learn's local API source creates learner tokens and removes
    // learner identifiers before returning its bounded result. It has no
    // Chrome binding or browser roster route, so applying the Canvas/Moodle
    // roster lookup below would reject a safe Blackboard plan at MCP egress.
    // The exemption is now bound to the source that produced this value, not
    // to the request: `source_binding_id` is caller-supplied, so a `blackboard:`
    // prefix on a Canvas call must not skip the roster lookup. `options.toolName`
    // is the tool the MCP boundary invoked. A tool that names an operation
    // rather than a capability, such as morrow_operation_dispatch, is resolved
    // through the capability Morrow stamped on its own canonical result.
    const blackboardRestSource = (candidate: CatalogTool): boolean => (
      candidate.upstreamId === "blackboard-rest"
      && candidate.capability?.provider === "blackboard"
      && candidate.capability.route.backend === "lms-api"
    );
    const invokedBlackboardSource = (name: string | null | undefined): boolean => {
      if (!name) return false;
      const invoked = this.toolByPublicName.get(name);
      // Morrow's own Blackboard plan tool has no catalog entry of its own. It
      // reaches the Blackboard source and no other, including when it refuses.
      // morrow_audit_course routes on its own validated `provider` field, so a
      // `blackboard` audit reads the Blackboard source and no other; a Canvas or
      // Moodle audit keeps the roster lookup below whatever binding it was given.
      if (!invoked) {
        const nativeBlackboardTool = name === BLACKBOARD_CONTENT_PATCH_PLAN_NATIVE_TOOL
          || BLACKBOARD_ACTIONS.some((action) => action.publicName === name)
          || (name === "morrow_audit_course" && request.provider === "blackboard");
        return nativeBlackboardTool && this.catalog.tools.some(blackboardRestSource);
      }
      return blackboardRestSource(invoked);
    };
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const stampedTool = structured?.schema === "morrow.result.v1"
      ? this.exactString(structured.tool, 128)
      : null;
    // A refusal Morrow raises before it reserves a dispatch, such as the target
    // an unresolved change still holds, stamps the tool the assistant called
    // rather than the frozen source tool. The saved operation that result names
    // resolves the source the change was frozen for, so that refusal reaches the
    // person with its own words instead of a privacy-boundary message.
    const frozenOperationTool = structured?.schema === "morrow.result.v1"
      ? this.frozenOperationToolName(this.exactString(structured.operationId, 160))
      : null;
    if (invokedBlackboardSource(options.toolName) || invokedBlackboardSource(stampedTool)
      || invokedBlackboardSource(frozenOperationTool)) {
      return this.strictNativeEgress(value, 0, true) as JsonObject;
    }
    const candidates = this.catalog.tools.filter((candidate) => isCanvasConnector(candidate));
    const sourceIds = [...new Set(candidates.map((candidate) => candidate.upstreamId))];
    if (sourceIds.length !== 1) throw new Error("learner_roster_source_unavailable");
    // Use the capability Morrow stamped on its own canonical result when the
    // compact MCP wrapper invoked it. A Canvas route can name its course with a
    // tool-specific path field such as `id`; an arbitrary connector mapping
    // cannot interpret that field without confusing it with resource IDs.
    const exactMapping = [
      stampedTool ? this.toolByPublicName.get(stampedTool) : undefined,
      options.toolName ? this.toolByPublicName.get(options.toolName) : undefined,
    ].find((candidate) => candidate && isCanvasConnector(candidate));
    const mapping = exactMapping || candidates.find((candidate) => candidate.upstreamId === sourceIds[0])!;
    const teaching = isTeachingContentRead(mapping.upstreamName, mapping.capability?.authority.dataClass, {
      routeKey: this.capabilityRouteKey(mapping),
      request,
    });
    try {
      // A request made through one connection that names no course of its own is scoped to that
      // connection's course roster.
      const derivedCourseId = this.requestCourseId(request)
        ?? courseIdFromCourseTarget(mapping, request as JsonObject)
        ?? await this.boundCourseId(mapping, request, options);
      const bindingRequest = derivedCourseId ? { ...request, course_id: derivedCourseId } : request;
      const binding = await this.verifiedBrowserBinding(mapping, bindingRequest, options);
      const scopedMapping = this.browserProviderMapping(mapping, binding);
      if (binding.provider === "moodle") {
        if (this.isMoodleStagedFileMetadata(value, request, options.toolName)) {
          return this.strictNativeEgress(value) as JsonObject;
        }
        const context = await this.moodleLearnerContext(scopedMapping, request, options);
        if (!context) throw new Error("learner_roster_binding_unavailable");
        return redactLearnerEgress(value, context) as JsonObject;
      }
      const context = await this.canvasLearnerContext(scopedMapping, bindingRequest, options);
      if (!context) throw new Error("learner_roster_binding_unavailable");
      return redactLearnerEgress(value, {
        ...context,
        allowUnrosteredCanvasIdentities: this.allowUnrosteredCanvasIdentities(mapping),
      }) as JsonObject;
    } catch (error) {
      if (!teaching || isGuardRefusal(error)) throw error;
      // The roster could not answer. The native result is already bounded and
      // sanitized by its route; stage 1 plus documented identity-field removal
      // returns the teaching content and says names may not be masked.
      return annotateNamesMayNotBeMasked(plainScrubEgressResult(value), egressPrivacyErrorType(error));
    }
  }

  private operationVerificationStatus(record: EffectOperationRecord): "not_requested" | "unconfirmed" | "verified" | "mismatch" {
    return record.verificationStatus === "verified" || record.verificationStatus === "unconfirmed"
      || record.verificationStatus === "mismatch"
      ? record.verificationStatus
      : "not_requested";
  }

  /**
   * A persisted browser operation may outlive its authenticated learner scope.
   * This recovery shape intentionally contains only durable control state.
   */
  /**
   * True when Morrow has a reading it can require of a person closing this
   * capability's change. A route that states no readable result has none. So
   * does a route whose readings Morrow cannot journal as read authority: only a
   * Canvas connector read carries that evidence, so no reading of any other
   * route could ever settle a close. Either way the person's own check is the
   * only evidence a close can carry.
   */
  private capabilityCloseReadsBack(name: string): boolean {
    const mapping = this.toolByPublicName.get(name);
    return mapping !== undefined && isCanvasConnector(mapping)
      && mapping.capability?.behavior?.supportsReadback !== false;
  }

  /** True when this capability is one an MCP client can discover and call. */
  private publicCapabilityName(name: string): boolean {
    const mapping = this.toolByPublicName.get(name);
    return Boolean(mapping) && !isPrivateSourceTool(mapping!);
  }

  /**
   * The reading that settles one unresolved change. Morrow tells a person to
   * read the item again and close the change with what that reading returns, and
   * a person cannot do that unless Morrow names the reading and the item. The
   * change's own retained comparator already names both: the collection the
   * change went into, or the object it addressed. The arguments are the ids of
   * the course objects the change named, which every reading of that course
   * already carries; anything that is not a plain identifier is not published
   * here, and neither is a capability Morrow keeps for its own use.
   */
  private settleReadFor(record: EffectOperationRecord): JsonObject | null {
    const descriptor = record.connectorReadDescriptor;
    if (!descriptor) return null;
    const plainIdentifier = (value: unknown): boolean => (
      (typeof value === "string" && /^[A-Za-z0-9_.:@%\/+-]{1,200}$/u.test(value))
      || (typeof value === "number" && Number.isSafeInteger(value))
    );
    for (const key of ["collection", "read"] as const) {
      const read = isJsonObject(descriptor[key]) ? descriptor[key] : null;
      const tool = read && typeof read.readTool === "string" ? read.readTool : null;
      const args = read && isJsonObject(read.arguments) ? read.arguments : null;
      if (!tool || !args || !this.publicCapabilityName(tool)) continue;
      const values = Object.values(args);
      if (!values.every((value) => plainIdentifier(value)
        || (Array.isArray(value) && value.every((entry) => plainIdentifier(entry))))) continue;
      return { tool, arguments: { ...args } };
    }
    return null;
  }

  private historicalOperationControl(record: EffectOperationRecord): JsonObject {
    const attention = record.attention.filter((entry): entry is string => typeof entry === "string");
    return {
      schema: "morrow.operation-control.v1",
      operationId: record.operationId,
      // The capability this change used, when it is one a person can call. It is
      // a name from Morrow's own catalog and carries no course or learner
      // content, and without it a person cannot tell which item to read before
      // settling the change themselves. A capability Morrow keeps for its own
      // use is not named here, because naming it would publish it.
      ...(this.publicCapabilityName(record.publicToolName) ? { tool: record.publicToolName } : {}),
      state: record.state,
      dispatchAttempt: record.dispatchAttempt,
      verification: { status: this.operationVerificationStatus(record) },
      // Morrow's own account of what happened is Morrow's, not the provider's:
      // these are its closed codes and they carry no course or learner content.
      // Without them a person is told a change failed and never told why.
      ...(attention.length ? { attention } : {}),
      ...(["awaiting_verification", "applied_or_unknown"].includes(record.state)
        ? (() => {
          const settleRead = this.settleReadFor(record);
          return settleRead ? { settleRead } : {};
        })()
        : {}),
      contentOmittedReason: "historical_learner_scope_unavailable",
    };
  }

  private historicalOperationControlResult(record: EffectOperationRecord, toolName: string): JsonObject {
    const control = this.historicalOperationControl(record);
    if (toolName !== "morrow_operation_cancel") {
      return {
        content: [{ type: "text", text: "Morrow retained only local operation control status because historical learner content is unavailable." }],
        structuredContent: control,
      };
    }
    return canonicalMorrowResult({
      operationId: record.operationId,
      tool: "morrow_operation_cancel",
      phase: "cancelled",
      effectState: record.state,
      verificationStatus: this.operationVerificationStatus(record),
      result: {
        content: [{ type: "text", text: `Cancelled Morrow operation ${record.operationId} before dispatch.` }],
        structuredContent: control,
      },
    });
  }

  private historicalConnectorRecord(record: EffectOperationRecord): {
    readonly mapping: CatalogTool;
    readonly request: JsonObject;
    readonly frozenActorDigest: string;
  } | "unavailable" | null {
    const mapping = this.toolByPublicName.get(record.publicToolName);
    // An unavailable frozen mapping cannot prove that this persisted operation
    // has no connector learner scope. Keep its content closed.
    if (!mapping) return "unavailable";
    if (!isCanvasConnector(mapping)) return null;
    const request = isJsonObject(record.plan.arguments) ? record.plan.arguments : null;
    const sourceBindingId = request ? this.requestSourceBindingId(request) : null;
    const authority = isJsonObject(record.plan.authority) ? record.plan.authority : null;
    const frozenActorDigest = authority ? this.exactString(authority.actorDigest, 64) : null;
    if (!record.sourceBindingId || !request || !sourceBindingId
      || record.sourceBindingId !== sourceBindingId
      || !frozenActorDigest || !/^[0-9a-f]{64}$/u.test(frozenActorDigest)) {
      return "unavailable";
    }
    return { mapping, request, frozenActorDigest };
  }

  /**
   * Operation status is a local journal read. Browser-backed records expose
   * only durable control state because reconstructing their learner scope
   * would require a new Bridge and provider read. Non-browser records retain
   * their existing bounded local projection.
   */
  private localEffectOperationEgress(
    value: JsonObject,
    record: EffectOperationRecord,
    toolName?: "morrow_operation_get" | "morrow_operation_cancel",
  ): JsonObject {
    const historical = this.historicalConnectorRecord(record);
    if (historical === null) return this.strictNativeEgress(value) as JsonObject;
    return toolName
      ? this.historicalOperationControlResult(record, toolName)
      : this.historicalOperationControl(record);
  }

  private historicalOperationPrivacyFailure(): JsonObject {
    return this.privacyFailure(new Error("privacy_historical_operation_egress_unavailable"));
  }

  /** Rebuild the one fixed local cancellation failure without its input payload. */
  private boundedOperationUnavailable(value: JsonObject, toolName: string): JsonObject | null {
    const structured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const data = structured && isJsonObject(structured.data) ? structured.data : null;
    if (value.isError !== true || structured?.schema !== "morrow.result.v1" || structured.phase !== "rejected"
      || data?.schema !== "morrow.problem.v1" || data.code !== "operation_unavailable") return null;
    return canonicalMorrowResult({
      tool: toolName,
      phase: "rejected",
      verificationStatus: "not_requested",
      result: {
        content: [{ type: "text", text: "Morrow could not cancel this request. Check the saved request before trying again." }],
        isError: true,
        structuredContent: { schema: "morrow.problem.v1", code: "operation_unavailable" },
      },
    });
  }

  private async redactHistoricalOperationGetEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
    _options: { readonly signal?: AbortSignal; readonly toolName?: string },
  ): Promise<JsonObject> {
    if (value.isError === true) return this.boundedOperationUnavailable(value, "morrow_operation_get")
      || this.historicalOperationPrivacyFailure();
    const operationId = this.exactString(request.operation_id ?? request.operationId, 160);
    if (!operationId?.startsWith("op:")) return this.strictNativeEgress(value) as JsonObject;
    try {
      const record = this.effects.get(operationId);
      return this.localEffectOperationEgress(value, record, "morrow_operation_get");
    } catch {
      return this.historicalOperationPrivacyFailure();
    }
  }

  /**
   * A settlement answer for a change whose course connection is gone. The record
   * itself is local, so the person is still told its state; nothing from the
   * course is returned, because none can be read for that connection.
   */
  private async redactHistoricalOperationSettlementEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
    options: { readonly signal?: AbortSignal; readonly toolName?: string },
  ): Promise<JsonObject> {
    const operationId = this.exactString(request.operation_id ?? request.operationId, 160);
    if (!operationId?.startsWith("op:")) return this.scopedNativeEgress(value, this.egressRequest(request), options);
    let record: EffectOperationRecord;
    try {
      record = this.effects.get(operationId);
    } catch {
      return this.historicalOperationPrivacyFailure();
    }
    // The full answer whenever Morrow can still project it. Control state is the
    // fallback for a change whose course connection is gone, so settling it stays
    // possible instead of failing outright.
    try {
      return await this.scopedNativeEgress(value, this.egressRequest(request), options);
    } catch {
      // A prepared close-out still names the change's status page, which is local and holds no
      // course content, so the person can be sent there.
      if (options.toolName === "morrow_operation_close_unresolved" && value.isError !== true
        && this.personCloseRequests.has(record.operationId)) {
        return canonicalMorrowResult({
          operationId: record.operationId,
          tool: "morrow_operation_close_unresolved",
          phase: "person_close_requested",
          effectState: record.state,
          verificationStatus: this.operationVerificationStatus(record),
          result: this.personCloseRequestAnswer(record, null),
        });
      }
      return this.historicalOperationControlResult(record, options.toolName || "morrow_operation_get");
    }
  }

  private async redactHistoricalOperationCancelEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
    _options: { readonly signal?: AbortSignal; readonly toolName?: string },
  ): Promise<JsonObject> {
    if (value.isError === true) return this.boundedOperationUnavailable(value, "morrow_operation_cancel")
      || this.historicalOperationPrivacyFailure();
    const operationId = this.exactString(request.operation_id ?? request.operationId, 160);
    if (!operationId?.startsWith("op:")) return this.strictNativeEgress(value) as JsonObject;
    try {
      const record = this.effects.get(operationId);
      if (record.state !== "cancelled") return this.historicalOperationPrivacyFailure();
      return this.localEffectOperationEgress(value, record, "morrow_operation_cancel");
    } catch {
      return this.historicalOperationPrivacyFailure();
    }
  }

  private inventorySelections(value: Readonly<Record<string, unknown>>): ReadonlyMap<string, JsonObject> {
    const provider = value.provider === "canvas" || value.provider === "moodle" ? value.provider : null;
    if (!provider) return new Map();
    const courses = Array.isArray(value.courses) ? value.courses : [];
    const selections = new Map<string, JsonObject>();
    for (const course of courses) {
      if (!isJsonObject(course)) continue;
      const courseId = this.requestCourseId(course);
      const sourceBindingId = this.requestSourceBindingId(course);
      if (!courseId || !sourceBindingId) continue;
      selections.set(this.inventorySelectionKey(provider, sourceBindingId, courseId), {
        provider,
        course_id: courseId,
        source_binding_id: sourceBindingId,
      });
    }
    return selections;
  }

  private inventorySelectionKey(provider: "canvas" | "moodle", sourceBindingId: string, courseId: string): string {
    return sha256Json({ provider, sourceBindingId, courseId });
  }

  private inventoryContextKey(
    mapping: CatalogTool,
    provider: "canvas" | "moodle",
    binding: JsonObject,
    sourceBindingId: string,
    courseId: string,
  ): string {
    const scope = provider === "canvas"
      ? this.canvasBindingScope(binding, sourceBindingId, courseId)
      : this.moodleBindingScope(binding, sourceBindingId, courseId);
    const catalogDigest = this.exactString(binding.catalogDigest, 64);
    const sessionGeneration = binding.sessionGeneration;
    if (!scope || !catalogDigest || !Number.isSafeInteger(sessionGeneration) || Number(sessionGeneration) < 1) {
      throw new Error("learner_roster_binding_unavailable");
    }
    return sha256Json({
      schema: "morrow.inventory-learner-context.v1",
      provider,
      source: mapping.upstreamId,
      origin: scope.canvasOrigin,
      account: scope.account,
      course: scope.course,
      profile: scope.profile,
      binding: sourceBindingId,
      principal: scope.principal,
      sessionGeneration,
      catalogDigest,
    });
  }

  private async redactInventoryEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>>,
    options: { readonly signal?: AbortSignal },
  ): Promise<JsonObject> {
    const selections = this.inventorySelections(request);
    const provider = request.provider === "canvas" || request.provider === "moodle" ? request.provider : null;
    if (!provider || selections.size === 0) throw new Error("learner_roster_binding_unavailable");
    const strict = this.strictNativeEgress(value) as JsonObject;
    const rawStructured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const structured = isJsonObject(strict.structuredContent) ? strict.structuredContent : null;
    if (!rawStructured || !structured || rawStructured.provider !== provider || !Array.isArray(rawStructured.courses)) {
      throw new Error("privacy_inventory_shape_unavailable");
    }
    const sourceIds = [...new Set(this.catalog.tools.filter(isCanvasConnector).map((candidate) => candidate.upstreamId))];
    if (sourceIds.length !== 1) throw new Error("learner_roster_source_unavailable");
    const mapping = this.catalog.tools.find((candidate) => (
      candidate.upstreamId === sourceIds[0] && candidate.capability?.provider === provider && isCanvasConnector(candidate)
    ));
    if (!mapping) throw new Error("learner_roster_source_unavailable");

    const matchEntries = (entries: readonly unknown[], auditEntries = false) => entries.map((entry) => {
      if (!isJsonObject(entry)) throw new Error("privacy_inventory_shape_unavailable");
      const courseId = this.requestCourseId(entry);
      const sourceBindingId = this.requestSourceBindingId(entry);
      const selection = courseId && sourceBindingId
        ? selections.get(this.inventorySelectionKey(provider, sourceBindingId, courseId))
        : undefined;
      if (!selection) throw new Error("learner_roster_binding_unavailable");
      if (auditEntries) {
        const argumentsValue = isJsonObject(entry.arguments) ? entry.arguments : null;
        if (!argumentsValue || argumentsValue.provider !== provider) throw new Error("privacy_inventory_shape_unavailable");
      }
      return {
        entry,
        selection,
        selectionKey: this.inventorySelectionKey(provider, sourceBindingId!, courseId!),
      };
    });
    const courseEntries = matchEntries(rawStructured.courses);
    const auditEntries = Array.isArray(rawStructured.audit_children)
      ? matchEntries(rawStructured.audit_children, true)
      : [];
    const scopeRequests = new Map<string, JsonObject>();
    for (const matched of [...courseEntries, ...auditEntries]) {
      scopeRequests.set(matched.selectionKey, matched.selection);
    }

    const bindingsTool = this.browserBindingsTool(mapping);
    if (!bindingsTool) throw new Error("learner_roster_source_unavailable");
    const bindingsResult = await this.callSourceOwned(bindingsTool.publicName, {}, options);
    if (bindingsResult.isError === true) throw new Error("learner_roster_binding_unavailable");
    const bindings = browserBindingContent(bindingsResult);
    const pendingContexts = new Map<string, {
      readonly binding: JsonObject;
      readonly sourceBindingId: string;
      readonly courseId: string;
      selectionKeys: string[];
    }>();
    for (const [selectionKey, selection] of scopeRequests) {
      const sourceBindingId = this.requestSourceBindingId(selection);
      const courseId = this.requestCourseId(selection);
      if (!sourceBindingId || !courseId) throw new Error("learner_roster_binding_unavailable");
      let binding: JsonObject;
      try {
        binding = this.matchVerifiedBrowserBinding(bindings, selection, provider);
      } catch (error) {
        throw await this.missingBrowserBindingReason(mapping, bindings, error, options);
      }
      const contextKey = this.inventoryContextKey(mapping, provider, binding, sourceBindingId, courseId);
      const pending = pendingContexts.get(contextKey);
      if (pending) pending.selectionKeys.push(selectionKey);
      else pendingContexts.set(contextKey, { binding, sourceBindingId, courseId, selectionKeys: [selectionKey] });
    }
    const contextsByScope = new Map<string, LearnerTextRedactionContext>();
    const resolved = await mapBounded([...pendingContexts.values()], MAX_INVENTORY_EGRESS_CONTEXTS, async (pending) => {
      const context = provider === "canvas"
        ? await this.canvasLearnerContextForBinding(mapping, pending.sourceBindingId, pending.courseId, pending.binding, options)
        : await this.moodleLearnerContextForBinding(mapping, pending.sourceBindingId, pending.courseId, pending.binding, options);
      return { selectionKeys: pending.selectionKeys, context };
    });
    for (const item of resolved) {
      for (const selectionKey of item.selectionKeys) contextsByScope.set(selectionKey, item.context);
    }
    // One inventory can carry thousands of targets for one learner scope. A
    // single projection must share one exact vault snapshot for that complete
    // scope instead of reopening and flushing the durable transaction once per
    // target record.
    const entrySets = [courseEntries, auditEntries] as const;
    const redactedEntrySets: JsonObject[][] = entrySets.map(() => []);
    const entriesByScope = new Map<string, Array<{
      readonly entry: JsonObject;
      readonly entryIndex: number;
      readonly setIndex: number;
    }>>();
    for (const [setIndex, entries] of entrySets.entries()) {
      for (const [entryIndex, matched] of entries.entries()) {
        const grouped = entriesByScope.get(matched.selectionKey) ?? [];
        grouped.push({ entry: matched.entry, entryIndex, setIndex });
        entriesByScope.set(matched.selectionKey, grouped);
      }
    }
    const projectionGroups = [...entriesByScope].map(([selectionKey, entries]) => {
      const context = contextsByScope.get(selectionKey);
      if (!context) throw new Error("learner_roster_binding_unavailable");
      return { entries, context };
    });
    const redactedGroups = redactLearnerEgressBatch(projectionGroups.map(({ entries, context }) => ({
      value: entries.map(({ entry }) => entry),
      context,
    })));
    for (const [groupIndex, group] of projectionGroups.entries()) {
      const { entries } = group;
      const redacted = redactedGroups[groupIndex];
      if (!Array.isArray(redacted) || redacted.length !== entries.length || !redacted.every(isJsonObject)) {
        throw new Error("privacy_inventory_shape_unavailable");
      }
      for (const [index, entry] of entries.entries()) {
        redactedEntrySets[entry.setIndex]![entry.entryIndex] = redacted[index]!;
      }
    }
    const redactedCourses = redactedEntrySets[0]!;
    const redactedAudits = redactedEntrySets[1]!;
    const targetKey = (courseId: string, sourceBindingId: string, target: JsonObject): string => (
      sha256Json({ schema: "morrow.inventory-target.v1", provider, courseId, sourceBindingId, target })
    );
    const rawTargetKey = (entry: JsonObject): string => {
      const courseId = this.requestCourseId(entry);
      const sourceBindingId = this.requestSourceBindingId(entry);
      const argumentsValue = isJsonObject(entry.arguments) ? entry.arguments : null;
      const target = argumentsValue && isJsonObject(argumentsValue.target) ? argumentsValue.target : null;
      if (!courseId || !sourceBindingId || !target || argumentsValue?.provider !== provider) throw new Error("privacy_inventory_shape_unavailable");
      return targetKey(courseId, sourceBindingId, target);
    };
    const rawCourseTargetKey = (course: JsonObject, target: JsonObject): string => {
      const courseId = this.requestCourseId(course);
      const sourceBindingId = this.requestSourceBindingId(course);
      const targetValue = isJsonObject(target.target) ? target.target : null;
      if (!courseId || !sourceBindingId || !targetValue) throw new Error("privacy_inventory_shape_unavailable");
      return targetKey(courseId, sourceBindingId, targetValue);
    };
    const knownTargets = new Set<string>();
    for (const matched of courseEntries) {
      const targets = matched.entry.targets;
      if (!Array.isArray(targets)) throw new Error("privacy_inventory_shape_unavailable");
      for (const target of targets) {
        if (!isJsonObject(target)) throw new Error("privacy_inventory_shape_unavailable");
        const key = rawCourseTargetKey(matched.entry, target);
        if (knownTargets.has(key)) throw new Error("privacy_inventory_shape_unavailable");
        knownTargets.add(key);
      }
    }
    const blockedTargets = new Set<string>();
    const safeAudits: JsonObject[] = [];
    for (const [index, raw] of auditEntries.entries()) {
      const rawArguments = isJsonObject(raw.entry.arguments) ? raw.entry.arguments : null;
      const redactedArguments = isJsonObject(redactedAudits[index]?.arguments) ? redactedAudits[index]!.arguments : null;
      if (!rawArguments || !redactedArguments) throw new Error("privacy_inventory_shape_unavailable");
      if (sha256Json(rawArguments) !== sha256Json(redactedArguments)) {
        const key = rawTargetKey(raw.entry);
        if (!knownTargets.has(key)) throw new Error("privacy_inventory_shape_unavailable");
        blockedTargets.add(key);
      } else {
        safeAudits.push(redactedAudits[index]!);
      }
    }
    for (const [courseIndex, raw] of courseEntries.entries()) {
      const redacted = redactedCourses[courseIndex]!;
      const rawTargets = raw.entry.targets;
      const redactedTargets = redacted.targets;
      if (!Array.isArray(rawTargets) || !Array.isArray(redactedTargets) || rawTargets.length !== redactedTargets.length) {
        throw new Error("privacy_inventory_shape_unavailable");
      }
      const safeTargets: JsonObject[] = [];
      let blockedCount = 0;
      for (const [targetIndex, rawTarget] of rawTargets.entries()) {
        if (!isJsonObject(rawTarget) || !isJsonObject(redactedTargets[targetIndex])) {
          throw new Error("privacy_inventory_shape_unavailable");
        }
        if (blockedTargets.has(rawCourseTargetKey(raw.entry, rawTarget))) {
          blockedCount += 1;
          continue;
        }
        safeTargets.push(redactedTargets[targetIndex]!);
      }
      if (blockedCount > 0) {
        if (!Array.isArray(redacted.coverage_gaps)) throw new Error("privacy_inventory_shape_unavailable");
        redacted.coverage_gaps.push({
          code: "target_identifier_redacted",
          list: "privacy",
          reason: "An exact audit target identifier matched learner text and could not be retained safely.",
          blocking: true,
          affected_record_count: blockedCount,
          sample_record_ids: [],
        });
        redacted.status = "inventory_incomplete";
      }
      redacted.targets = safeTargets;
    }
    if (blockedTargets.size > 0) {
      if (!isJsonObject(structured.coverage)) throw new Error("privacy_inventory_shape_unavailable");
      structured.coverage.status = "inventory_incomplete";
      structured.coverage.complete = false;
      structured.coverage.audit_child_count = safeAudits.length;
    }
    structured.courses = redactedCourses;
    if (Array.isArray(rawStructured.audit_children)) structured.audit_children = safeAudits;
    return strict;
  }

  private async redactOperationCollectionEgress(
    value: JsonObject,
    _options: { readonly signal?: AbortSignal },
  ): Promise<JsonObject> {
    const strict = this.strictNativeEgress(value) as JsonObject;
    const rawStructured = isJsonObject(value.structuredContent) ? value.structuredContent : null;
    const structured = isJsonObject(strict.structuredContent) ? strict.structuredContent : null;
    if (!rawStructured || !structured || !Array.isArray(rawStructured.operations)) return strict;
    structured.operations = rawStructured.operations.map((entry) => {
      if (!isJsonObject(entry)) return this.strictNativeEgress(entry) as JsonObject;
      const operationId = this.exactString(entry.operationId, 160);
      if (!operationId?.startsWith("op:")) return this.strictNativeEgress(entry) as JsonObject;
      try {
        const operation = this.effects.get(operationId);
        return this.localEffectOperationEgress(entry, operation);
      } catch {
        return this.historicalOperationPrivacyFailure();
      }
    });
    return strict;
  }

  async redactMcpEgress(
    value: JsonObject,
    request: Readonly<Record<string, unknown>> = {},
    options: { readonly signal?: AbortSignal; readonly bound?: boolean; readonly toolName?: string } = {},
  ): Promise<JsonObject> {
    const finish = (result: JsonObject): JsonObject => options.bound === false
      ? structuredClone(result)
      : this.resultArtifacts.bound(result);
    try {
      // A refusal Morrow raised for itself carries no provider payload. It
      // arrives bare, and inside its own canonical envelope once the read path
      // has already named the tool it refused. Both forms keep the exact code
      // here. An enveloped refusal that continues past this point reaches the
      // course-roster contract instead, which has no course to resolve for a
      // browser control read, so every distinct cause would be reported as a
      // learner-privacy failure.
      const envelopedProblem = value.isError === true && isJsonObject(value.structuredContent)
        && value.structuredContent.schema === "morrow.result.v1"
        && isJsonObject(value.structuredContent.data)
        && value.structuredContent.data.schema === "morrow.problem.v1"
        ? value.structuredContent
        : null;
      const problem = value.isError === true && isJsonObject(value.structuredContent)
        && value.structuredContent.schema === "morrow.problem.v1"
        ? value.structuredContent
        : envelopedProblem && isJsonObject(envelopedProblem.data)
          ? envelopedProblem.data
          : null;
      const problemCode = problem && typeof problem.code === "string"
        && /^[a-z0-9_]{1,160}$/u.test(problem.code)
        && /^(?:privacy_|capability_)/u.test(problem.code)
        ? problem.code
        : null;
      if (problemCode) {
        const resultState = problem && ["not_sent", "sent", "unknown"].includes(String(problem.resultState))
          ? String(problem.resultState)
          : null;
        // An unavailable capability keeps its reason, re-read from the sealed
        // catalog by name so no caller-supplied text reaches the person.
        const unavailableCapability = problemCode === "capability_unavailable" && problem && typeof problem.capability === "string"
          ? problem.capability
          : null;
        const unavailableReason = unavailableCapability === null ? null : this.capabilityUnavailableReason(unavailableCapability);
        // The names of the inputs a validation refused are Morrow's own, taken
        // from the published schema for that capability before they reach here.
        // They are checked again for shape, so nothing a caller sent can pass.
        const refusedInputs = problemCode === "capability_input_invalid" && problem
          ? refusedCapabilityInputs(problem.inputs)
          : [];
        const refusal: JsonObject = {
          content: [{
            type: "text",
            text: problemCode.startsWith("privacy_")
              ? privacyProblemText(problemCode)
              : problemCode === "capability_unavailable" && unavailableReason !== null
                ? `${capabilityProblemText(problemCode)} ${unavailableReason}`
                : capabilityInputRefusalText(problemCode, refusedInputs),
          }],
          isError: true,
          structuredContent: {
            schema: "morrow.problem.v1",
            code: problemCode,
            ...(resultState ? { resultState } : {}),
            ...(refusedInputs.length ? { inputs: refusedInputs } : {}),
            ...(unavailableReason !== null ? { capability: unavailableCapability, reason: unavailableReason } : {}),
          },
        };
        if (!envelopedProblem) return finish(refusal);
        // Rebuild the envelope from its own fixed identity fields so the
        // refusal keeps the shape the caller was answered in.
        const refusedOperationId = this.exactString(envelopedProblem.operationId, 160);
        const refusedEffectState = this.exactString(envelopedProblem.effectState, 40);
        return finish(canonicalMorrowResult({
          result: refusal,
          tool: this.exactString(envelopedProblem.tool, 128) || options.toolName || "morrow",
          backend: this.exactString(envelopedProblem.backend, 128) || "gateway",
          phase: this.exactString(envelopedProblem.phase, 40) || "read",
          ...(refusedOperationId ? { operationId: refusedOperationId } : {}),
          ...(refusedEffectState ? { effectState: refusedEffectState } : {}),
          verificationStatus: "not_applicable",
        }));
      }
      const assertHistoryDictionary = (entry: unknown): void => {
        if (Array.isArray(entry)) { entry.forEach(assertHistoryDictionary); return; }
        if (!isJsonObject(entry)) return;
        if (entry.schema === "morrow.result.v1" && typeof entry.tool === "string" && entry.tool.startsWith("moodle_")) {
          const mapping = this.toolByPublicName.get(entry.tool);
          if ((!mapping || mapping.annotations?.readOnlyHint === true) && !moodleSourceHistoryAvailable(mapping?.upstreamName ?? entry.tool, mapping?.capability?.authority.dataClass)) {
            throw new Error("privacy_moodle_history_dictionary_unavailable");
          }
        }
        Object.values(entry).forEach(assertHistoryDictionary);
      };
      assertHistoryDictionary(value);
      const canonicalTool = isJsonObject(value.structuredContent)
        && value.structuredContent.schema === "morrow.result.v1"
        && typeof value.structuredContent.tool === "string"
        ? value.structuredContent.tool
        : null;
      if (options.toolName === MOODLE_COURSE_LIST_TOOL || canonicalTool === MOODLE_COURSE_LIST_TOOL) {
        const capabilityRequest = isJsonObject(request.arguments)
          ? request.arguments
          : this.egressRequest(request);
        return finish(this.publicMoodleCourseListEgress(value, capabilityRequest));
      }
      if (this.isMoodleQuizAttemptSummaryEgress(value)) {
        const capabilityRequest = isJsonObject(request.arguments)
          ? request.arguments
          : this.egressRequest(request);
        return finish(this.publicMoodleQuizAttemptSummaryEgress(value, capabilityRequest));
      }
      if (this.isMoodleQuizAttemptEgress(value)) {
        const capabilityRequest = isJsonObject(request.arguments)
          ? request.arguments
          : this.egressRequest(request);
        return finish(this.publicMoodleQuizAttemptEgress(value, capabilityRequest));
      }
      if (this.isMoodleQuizManualGradingQueueEgress(value)) {
        const capabilityRequest = isJsonObject(request.arguments)
          ? request.arguments
          : this.egressRequest(request);
        return finish(this.publicMoodleQuizManualGradingQueueEgress(value, capabilityRequest));
      }
      if (this.isMoodleQuizRegradeReportEgress(value)) {
        const capabilityRequest = isJsonObject(request.arguments)
          ? request.arguments
          : this.egressRequest(request);
        return finish(this.publicMoodleQuizRegradeReportEgress(value, capabilityRequest));
      }
      if (this.isCanvasClassicQuizSubmissionSummaryEgress(value)) {
        const capabilityRequest = isJsonObject(request.arguments)
          ? request.arguments
          : this.egressRequest(request);
        return finish(this.publicCanvasClassicQuizSubmissionSummaryEgress(value, capabilityRequest));
      }
      const courseSummaryEgressRoute = this.canvasCourseSummaryEgressRoute(value);
      if (courseSummaryEgressRoute) {
        const capabilityRequest = isJsonObject(request.arguments)
          ? request.arguments
          : this.egressRequest(request);
        return finish(this.publicCanvasCourseSummaryEgress(courseSummaryEgressRoute, value, capabilityRequest));
      }
      if (this.isMoodleAssignmentSubmissionSummaryEgress(value)) {
        const capabilityRequest = isJsonObject(request.arguments)
          ? request.arguments
          : this.egressRequest(request);
        return finish(this.publicMoodleAssignmentSubmissionSummaryEgress(value, capabilityRequest));
      }
      if (this.isMoodleAssignmentSubmissionEgress(value)) {
        const capabilityRequest = isJsonObject(request.arguments)
          ? request.arguments
          : this.egressRequest(request);
        return finish(this.publicMoodleAssignmentSubmissionEgress(value, capabilityRequest));
      }
      if (this.isMoodleAssignmentFeedbackEgress(value)) {
        const capabilityRequest = isJsonObject(request.arguments)
          ? request.arguments
          : this.egressRequest(request);
        return finish(this.publicMoodleAssignmentFeedbackEgress(value, capabilityRequest));
      }
      if (this.isMoodleForumActivitySummaryEgress(value)) {
        const capabilityRequest = isJsonObject(request.arguments)
          ? request.arguments
          : this.egressRequest(request);
        return finish(this.publicMoodleForumActivitySummaryEgress(value, capabilityRequest));
      }
      const activityContentReadEgress = this.moodleActivityContentReadEgress(value);
      if (activityContentReadEgress) {
        const capabilityRequest = isJsonObject(request.arguments)
          ? request.arguments
          : this.egressRequest(request);
        return finish(this.publicMoodleActivityContentReadEgress(activityContentReadEgress, value, capabilityRequest));
      }
      if (this.isMoodleScormAttemptSummaryEgress(value)) {
        const capabilityRequest = isJsonObject(request.arguments)
          ? request.arguments
          : this.egressRequest(request);
        return finish(this.publicMoodleScormAttemptSummaryEgress(value, capabilityRequest));
      }
      if (this.isMoodleScormLearnerReportEgress(value)) {
        const capabilityRequest = isJsonObject(request.arguments)
          ? request.arguments
          : this.egressRequest(request);
        return finish(this.publicMoodleScormLearnerReportEgress(value, capabilityRequest));
      }
      if (this.isMoodleGradeReportSummaryEgress(value)) {
        const capabilityRequest = isJsonObject(request.arguments)
          ? request.arguments
          : this.egressRequest(request);
        return finish(this.publicMoodleGradeReportSummaryEgress(value, capabilityRequest));
      }
      if (this.isMoodleLearnerGradeReportEgress(value)) {
        const capabilityRequest = isJsonObject(request.arguments)
          ? request.arguments
          : this.egressRequest(request);
        return finish(this.publicMoodleLearnerGradeReportEgress(value, capabilityRequest));
      }
      if (this.isMoodleCourseParticipantsEgress(value)) {
        const capabilityRequest = isJsonObject(request.arguments)
          ? request.arguments
          : this.egressRequest(request);
        return finish(this.publicMoodleCourseParticipantsEgress(value, capabilityRequest));
      }
      if (this.isMoodleEnrolmentMethodsEgress(value)) {
        const capabilityRequest = isJsonObject(request.arguments)
          ? request.arguments
          : this.egressRequest(request);
        return finish(this.publicMoodleEnrolmentMethodsEgress(value, capabilityRequest));
      }
      if (this.isMoodleParticipantEnrolmentEgress(value)) {
        const capabilityRequest = isJsonObject(request.arguments)
          ? request.arguments
          : this.egressRequest(request);
        return finish(this.publicMoodleParticipantEnrolmentEgress(value, capabilityRequest));
      }
      const courseReportEgress = this.moodleCourseReportReadEgress(value);
      if (courseReportEgress) {
        const capabilityRequest = isJsonObject(request.arguments)
          ? request.arguments
          : this.egressRequest(request);
        return finish(this.publicMoodleCourseReportReadEgress(courseReportEgress, value, capabilityRequest));
      }
      const siteAdministrationEgress = this.moodleSiteAdministrationReadEgress(value);
      if (siteAdministrationEgress) {
        const capabilityRequest = isJsonObject(request.arguments)
          ? request.arguments
          : this.egressRequest(request);
        return finish(this.publicMoodleSiteAdministrationReadEgress(siteAdministrationEgress, value, capabilityRequest));
      }
      if (this.browserEditOptionsResult(value)) {
        return finish(await this.redactBrowserEditOptionsEgress(value, this.egressRequest(request), options));
      }
      if (options.toolName === "morrow_inventory_courses") {
        if (value.isError === true) return finish(this.strictNativeEgress(value) as JsonObject);
        return finish(await this.redactInventoryEgress(value, request, options));
      }
      if (options.toolName === "morrow_operation_get") {
        return finish(await this.redactHistoricalOperationGetEgress(value, request, options));
      }
      if (options.toolName === "morrow_operation_cancel") {
        return finish(await this.redactHistoricalOperationCancelEgress(value, request, options));
      }
      if (["morrow_operation_list", "morrow_operations_recent"].includes(options.toolName || "")) {
        return finish(await this.redactOperationCollectionEgress(value, options));
      }
      // Settling a saved change is a local journal action. A change made through
      // a course connection that has since been made again has no learner scope
      // to rebuild, and rebuilding one is not needed to say what happened to it:
      // these answers carry operation control state and nothing from the course.
      if (["morrow_operation_close_unresolved", "morrow_operation_verify", "morrow_operation_reconcile"].includes(options.toolName || "")) {
        return finish(await this.redactHistoricalOperationSettlementEgress(value, request, options));
      }
      return finish(await this.scopedNativeEgress(value, this.egressRequest(request), options));
    } catch (error) {
      return this.privacyFailure(error);
    }
  }

  async call(
    publicName: string,
    args: Readonly<Record<string, unknown>>,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    return this.responseLearnerContexts.run(new Map(), () => this.callWithLearnerContext(publicName, args, options));
  }

  private async callWithLearnerContext(
    publicName: string,
    args: Readonly<Record<string, unknown>>,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    // Only Morrow's own modules may set these read controls. They travel through
    // callSourceOwned, never through this public path.
    if (isJsonObject(args._morrow) && (Object.hasOwn(args._morrow, "live_axe") || Object.hasOwn(args._morrow, "as_user_id"))) {
      return canonicalMorrowResult({
        tool: publicName,
        phase: "rejected",
        verificationStatus: "not_applicable",
        result: {
          content: [{ type: "text", text: "Morrow refused an internal read control supplied by a caller." }],
          isError: true,
          structuredContent: { schema: "morrow.problem.v1", code: "internal_read_control_refused" },
        },
      });
    }
    const mapping = this.toolByPublicName.get(publicName);
    if (!mapping) {
      return canonicalMorrowResult({
        tool: publicName,
        phase: "rejected",
        verificationStatus: "not_applicable",
        result: {
        content: [{ type: "text", text: `Unknown Morrow tool ${publicName}.` }],
        isError: true,
        structuredContent: {
          schema: "morrow.problem.v1",
          code: "tool_not_found",
        },
        },
      });
    }
    try {
      assertPublicMoodleLearnerInput(mapping.publicName, args);
    } catch {
      return canonicalMorrowResult({
        tool: publicName,
        phase: "rejected",
        verificationStatus: "not_applicable",
        result: {
          content: [{ type: "text", text: "Use the learner or enrolment-candidate label returned for this exact Moodle course connection." }],
          isError: true,
          structuredContent: {
            schema: "morrow.problem.v1",
            code: "learner_token_required",
            resultState: "not_sent",
          },
        },
      });
    }
    if (mapping.annotations?.readOnlyHint === true) {
      let readAuthorityScope: ReadAuthorityScope | undefined;
      if (mapping.capability?.provider === "moodle" && !moodleSourceHistoryAvailable(mapping.upstreamName, mapping.capability.authority.dataClass)) {
        return this.privacyFailure(new Error("privacy_moodle_history_dictionary_unavailable"));
      }
      const scopedCourseId = this.requestCourseId(args)
        ?? courseIdFromCourseTarget(mapping, args as JsonObject);
      // A Canvas route that names no course is still read through one course
      // connection, and a change to the same site-scoped collection names that
      // connection's course as its target. Without this, no reading of such a
      // collection could ever settle a change to it, and each unresolved change
      // held the collection against the next one for good.
      if (isCanvasConnector(mapping) && (scopedCourseId || canvasCourseFreeScope(mapping))) {
        try {
          const context = mapping.capability?.provider === "moodle"
            ? await this.moodleLearnerContext(mapping, args, options)
            : await this.canvasLearnerContext(mapping, args, options);
          readAuthorityScope = context?.readAuthorityScope;
        } catch (error) {
          // A teaching-content read continues without read authority; the
          // source result still takes the plain scrub and says so. Any other
          // read keeps the whole-result refusal, and so does a course connection that is not proven.
          if (isGuardRefusal(error) || !isTeachingContentRead(mapping.upstreamName, mapping.capability?.authority.dataClass, {
            routeKey: this.capabilityRouteKey(mapping),
            request: args,
          })) return this.privacyFailure(error);
          readAuthorityScope = undefined;
        }
      }
      const raw = await this.callSourceOwned(publicName, args, {
        ...options,
        ...(readAuthorityScope ? { readAuthorityScope } : {}),
      });
      const result = await this.publicSourceResult(mapping, args, raw, options);
      if (readAuthorityScope && result.isError !== true) {
        const gateway = isJsonObject(raw._meta) && isJsonObject(raw._meta["io.morrow/gateway"])
          ? raw._meta["io.morrow/gateway"] : null;
        const gatewayOperationId = gateway && typeof gateway.gatewayOperationId === "string"
          ? gateway.gatewayOperationId : null;
        if (!gatewayOperationId) throw new Error("gateway read delivery evidence is unavailable");
        this.journal.recordPublicReadDelivered(gatewayOperationId);
      }
      const sourceListLimitations = this.sourceListLimitations(raw);
      return canonicalMorrowResult({
        result,
        tool: publicName,
        backend: mapping.upstreamId,
        phase: "read",
        ...(sourceListLimitations.length
          ? { completeness: "limited" as const, limitations: sourceListLimitations }
          : {}),
        verificationStatus: "not_applicable",
      });
    }
    const learnerLabel = this.learnerLabelWriteRefusal(publicName, mapping, args);
    if (learnerLabel) return learnerLabel;
    const planned = await this.planOperationWithCurrentEditPermission(publicName, args, options);
    const content = isJsonObject(planned.structuredContent) ? planned.structuredContent : {};
    if (planned.isError === true || content.effectState !== "approved" || typeof content.operationId !== "string") {
      return planned;
    }
    const dispatched = await this.dispatchOperation(content.operationId, options);
    return this.redactMcpEgress(dispatched, args, options);
  }

  planOperation(
    publicName: string,
    args: Readonly<Record<string, unknown>>,
  ): JsonObject {
    return this.planOperationWithAuthorization(publicName, args, REVIEW_AUTHORIZATION);
  }

  async planOperationWithCurrentEditPermission(
    publicName: string,
    args: Readonly<Record<string, unknown>>,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const mapping = this.toolByPublicName.get(publicName);
    if (!mapping || mapping.annotations?.readOnlyHint === true) {
      return canonicalMorrowResult({
        tool: publicName,
        phase: "rejected",
        verificationStatus: "not_requested",
        result: {
          content: [{ type: "text", text: "Morrow can only plan one current mutating capability." }],
          isError: true,
          structuredContent: { schema: "morrow.problem.v1", code: "write_plan_unavailable" },
        },
      });
    }
    if (options.signal?.aborted) {
      return canonicalMorrowResult({
        tool: publicName,
        phase: "rejected",
        verificationStatus: "not_requested",
        result: {
          content: [{ type: "text", text: `Morrow cancelled ${publicName} before it created a change request.` }],
          isError: true,
          structuredContent: { schema: "morrow.problem.v1", code: "request_cancelled_before_dispatch", recoverable: true },
        },
      });
    }
    try {
      const learnerLabel = this.learnerLabelWriteRefusal(publicName, mapping, args);
      if (learnerLabel) return learnerLabel;
      const supplied = outerOperationControls(args);
      const prepared = await this.prepareEffectAuthority(publicName, supplied.request, options);
      options.signal?.throwIfAborted();
      const wholeBodyReason = prepared.authorization.kind === "edit_scope"
        ? wholeBodyEditRefusal(mappingOperationKey(mapping) ?? undefined, supplied.request) : null;
      if (wholeBodyReason) {
        return canonicalMorrowResult({
          tool: publicName,
          phase: "rejected",
          verificationStatus: "not_requested",
          result: {
            content: [{ type: "text", text: wholeBodyReason }],
            isError: true,
            structuredContent: { schema: "morrow.problem.v1", code: "canvas_whole_body_edit_refused", resultState: "not_sent", recoverable: true },
          },
        });
      }
      return this.planOperationWithControls(publicName, mapping, supplied, prepared.authorization, prepared.bindingScope, undefined, prepared.canvasPageId, prepared.targetIdentityUnresolved, prepared.newQuizItemBaseGuard, prepared.newQuizItemBaseUnread, prepared.expectedBodySha256, prepared.previousBody, prepared.publishedState, prepared.modulePrerequisiteRefusalMessage);
    } catch (error) {
      if (options.signal?.aborted) {
        return canonicalMorrowResult({
          tool: publicName,
          phase: "rejected",
          verificationStatus: "not_requested",
          result: {
            content: [{ type: "text", text: `Morrow cancelled ${publicName} before it created a change request.` }],
            isError: true,
            structuredContent: { schema: "morrow.problem.v1", code: "request_cancelled_before_dispatch", recoverable: true },
          },
        });
      }
      return this.planOperationRejected(publicName, error);
    }
  }

  async editAuthorizationFor(
    publicName: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<EffectAuthorization> {
    const mapping = this.toolByPublicName.get(publicName);
    if (!mapping || mapping.annotations?.readOnlyHint === true) return REVIEW_AUTHORIZATION;
    try {
      return (await this.prepareEffectAuthority(publicName, args)).authorization;
    } catch {
      return REVIEW_AUTHORIZATION;
    }
  }

  planOperationWithExtensionAuthorization(
    publicName: string,
    args: Readonly<Record<string, unknown>>,
    authorization: EffectAuthorization,
    bindingScope?: EffectBindingScope,
    canvasPageId?: string,
    targetIdentityUnresolved?: boolean,
    newQuizItemBaseGuard?: PreparedNewQuizItemBaseGuard,
    newQuizItemBaseUnread?: boolean,
    expectedBodySha256?: string,
    previousBody?: string,
    publishedState?: PublishState,
    modulePrerequisiteRefusalMessage?: string,
  ): JsonObject {
    return this.planOperationWithAuthorization(
      publicName, args, authorization, bindingScope, canvasPageId, targetIdentityUnresolved,
      newQuizItemBaseGuard, newQuizItemBaseUnread,
      expectedBodySha256, previousBody, publishedState, modulePrerequisiteRefusalMessage,
    );
  }

  private planOperationWithAuthorization(
    publicName: string,
    args: Readonly<Record<string, unknown>>,
    authorization: EffectAuthorization,
    bindingScope?: EffectBindingScope,
    canvasPageId?: string,
    targetIdentityUnresolved?: boolean,
    newQuizItemBaseGuard?: PreparedNewQuizItemBaseGuard,
    newQuizItemBaseUnread?: boolean,
    expectedBodySha256?: string,
    previousBody?: string,
    publishedState?: PublishState,
    modulePrerequisiteRefusalMessage?: string,
  ): JsonObject {
    const mapping = this.toolByPublicName.get(publicName);
    if (!mapping || mapping.annotations?.readOnlyHint === true) {
      return canonicalMorrowResult({
        tool: publicName,
        phase: "rejected",
        verificationStatus: "not_requested",
        result: {
          content: [{ type: "text", text: "Morrow can only plan one current mutating capability." }],
          isError: true,
          structuredContent: { schema: "morrow.problem.v1", code: "write_plan_unavailable" },
        },
      });
    }
    try {
      assertPublicMoodleLearnerInput(mapping.publicName, args);
      return this.planOperationWithControls(
        publicName, mapping, outerOperationControls(args), authorization, bindingScope, undefined,
        canvasPageId, targetIdentityUnresolved, newQuizItemBaseGuard, newQuizItemBaseUnread,
        expectedBodySha256, previousBody, publishedState, modulePrerequisiteRefusalMessage,
      );
    } catch (error) {
      return this.planOperationRejected(publicName, error);
    }
  }

  private planOperationWithControls(
    publicName: string,
    mapping: CatalogTool,
    supplied: OuterOperationControls,
    authorization: EffectAuthorization,
    bindingScope?: EffectBindingScope,
    correctionOf?: string,
    canvasPageId?: string,
    targetIdentityUnresolved?: boolean,
    newQuizItemBaseGuard?: PreparedNewQuizItemBaseGuard,
    newQuizItemBaseUnread?: boolean,
    expectedBodySha256?: string,
    previousBody?: string,
    publishedState?: PublishState,
    modulePrerequisiteRefusalMessage?: string,
    skipAutoCaptions?: boolean,
  ): JsonObject {
      if (isMoodleStagedFile(mapping) || isCanvasCourseFileTransfer(mapping)) {
        throw new TypeError("Prepare the local file with its exact Morrow file planner before review.");
      }
      if (isCanvasNewQuizHotSpotTransfer(mapping)) {
        throw new TypeError("Prepare a Hot Spot question with morrow_plan_new_quiz_item_create before review.");
      }
      if (isCanvasConversationTransfer(mapping)) {
        throw new TypeError("Prepare Canvas Inbox messages with morrow_plan_canvas_conversation before review.");
      }
      if (isCanvasConnector(mapping) && !legacyRouting(supplied.request).sourceBindingId) {
        throw new TypeError("Browser connector writes require one exact source_binding_id from morrow_browser_bindings");
      }
      if (isCanvasConnector(mapping) && !bindingScope) {
        throw new TypeError("Browser connector writes require a freshly prepared course connection.");
      }
      // The base read failed (or the catalog could not name the fields to fence),
      // so this update has no frozen pre-image. Fail closed: an unfenced send
      // could overwrite a co-teacher's change that nobody read first.
      if (newQuizItemBaseUnread) {
        return canonicalMorrowResult({
          tool: publicName,
          phase: "rejected",
          verificationStatus: "not_requested",
          result: {
            content: [{ type: "text", text: "Morrow could not read this quiz question first. Nothing was sent. Try again." }],
            isError: true,
            structuredContent: { schema: "morrow.problem.v1", code: "new_quiz_item_base_unread" },
          },
        });
      }
      if (mapping.capability?.family === "new-quizzes-item-banks"
        && mapping.upstreamName !== "canvas_item_bank_create_bank") {
        const sourceBindingId = legacyRouting(supplied.request).sourceBindingId;
        if (!validItemBankFanOutReceipt(
          supplied.request.fan_out,
          supplied.request.fan_out_receipt,
          sourceBindingId,
        )) throw new TypeError("Item Bank writes require the unmodified receipt from a fresh morrow_read_item_bank_fan_out result.");
        // The receipt proves the record is unmodified; it does not prove the
        // plan honours it. The snapshot-bound shape carries the record and the
        // acknowledgement at the top level, so the exact-acknowledgement rule
        // the Bridge enforces at dispatch is held here too, for every plan
        // surface and not only the repair planner. The legacy guarded shape
        // keeps its record inside the guard and stays with dispatch.
        if (supplied.request.fan_out !== undefined && typeof supplied.request.course_id === "string"
          && supplied.request.bank_id !== undefined) {
          const fanOutRefusal = itemBankFanOutPlanRefusal(supplied.request.fan_out, {
            bankId: String(supplied.request.bank_id),
            courseId: supplied.request.course_id,
            acknowledgedCourseIds: Array.isArray(supplied.request.acknowledged_course_ids)
              ? supplied.request.acknowledged_course_ids.map((value) => String(value)) : [],
            now: Date.now(),
          });
          if (fanOutRefusal !== null) {
            return canonicalMorrowResult({
              tool: publicName,
              phase: "rejected",
              verificationStatus: "not_requested",
              result: {
                content: [{ type: "text", text: `No change was planned. ${fanOutRefusal.message}` }],
                isError: true,
                structuredContent: { schema: "morrow.problem.v1", code: fanOutRefusal.code },
              },
            });
          }
        }
      }
      if (mapping.capability?.provider === "moodle" && !/^[0-9a-f]{64}$/.test(String(supplied.request.expected_digest || ""))) {
        throw new TypeError("Moodle browser writes require expected_digest from the exact preceding read");
      }
      // Freeze the item base guard into the request before the plan is written,
      // so the approval digest covers it and dispatch cannot drop it.
      const request: JsonObject = newQuizItemBaseGuard
        ? {
            ...supplied.request,
            morrow_new_quiz_item_base_guard: {
              kind: newQuizItemBaseGuard.kind,
              changed_fields_sha256: newQuizItemBaseGuard.changed_fields_sha256,
            },
          }
        : supplied.request;
      // A-3 publish integrity runs before the plan freezes. Only a write that is
      // published after it, or that renames an already published object, is
      // checked; a draft is free. The refusal names the marker class, never the
      // title or name.
      if (!isJsonObject(request._morrow)
        || (request._morrow.canvas_content_guard === undefined && request._morrow.page_guard === undefined)) {
        if (publishedState !== "explicit_false") {
          const named = effectiveName(request);
          if (named) {
            const refusals = publishPlaceholderRefusals(request, named.name, publishedState === "explicit_true" ? true : undefined, named.field);
            if (refusals.length > 0) {
              return canonicalMorrowResult({
                tool: publicName,
                phase: "rejected",
                verificationStatus: "not_requested",
                result: {
                  content: [{ type: "text", text: publishRefusalMessage(refusals) }],
                  isError: true,
                  structuredContent: { schema: "morrow.problem.v1", code: "publish_placeholder_refused" },
                },
              });
            }
          }
        }
      }
      if (modulePrerequisiteRefusalMessage) {
        return canonicalMorrowResult({
          tool: publicName,
          phase: "rejected",
          verificationStatus: "not_requested",
          result: {
            content: [{ type: "text", text: modulePrerequisiteRefusalMessage }],
            isError: true,
            structuredContent: { schema: "morrow.problem.v1", code: "module_prerequisite_unpublished" },
          },
        });
      }
      // A-1 table captions run on the new whole body before the plan freezes, so
      // the reviewed body and the sent body are the same. The frozen digest stays
      // the digest of the unmodified live body, taken at prepare time.
      const guardedRequest = isJsonObject(request._morrow)
        && (request._morrow.canvas_content_guard !== undefined || request._morrow.page_guard !== undefined);
      if (!guardedRequest && !skipAutoCaptions) {
        const bodyField = CANVAS_WHOLE_BODY_READS.get(mapping.upstreamName)?.requestField
          ?? (CANVAS_PAGE_UPSERT_READS.has(mapping.upstreamName) ? "wiki_page_body" : undefined);
        const body = bodyField ? request[bodyField] : undefined;
        if (bodyField && typeof body === "string" && /<table/iu.test(body)) {
          const captioned = ensureTableCaptions(body, previousBody, { skipCaption: captionMatchesLearnerLabel });
          if (captioned.added > 0) request[bodyField] = captioned.body;
        }
      }
      if (expectedBodySha256) {
        const control = isJsonObject(request._morrow) ? request._morrow : {};
        request._morrow = { ...control, expected_body_sha256: expectedBodySha256 };
      }
      const readback = this.derivedReadback(mapping, request);
      if (!readback) {
        return canonicalMorrowResult({
          tool: publicName,
          phase: "rejected",
          verificationStatus: "not_requested",
          result: {
            content: [{ type: "text", text: "Morrow refused a write whose route declares no read-only review tool for fresh readback." }],
            isError: true,
            structuredContent: { schema: "morrow.problem.v1", code: "write_readback_required" },
          },
        });
      }
      const controls: OuterOperationControls = { ...supplied, request, readback };
      const operation = this.planEffect(mapping, controls, authorization, correctionOf, bindingScope, canvasPageId, targetIdentityUnresolved);
      return this.effectResult(operation, correctionOf ? "correction_planned" : "planned");
  }

  private planOperationRejected(publicName: string, error: unknown): JsonObject {
    const detail = error instanceof Error ? `${error.name}:${error.message}` : String(error);
    const callerReadback = error instanceof CallerReadbackRefusedError;
    return canonicalMorrowResult({
      tool: publicName,
      phase: "rejected",
      verificationStatus: "not_requested",
      result: {
        content: [{ type: "text", text: callerReadback ? error.message : "Morrow could not freeze this operation plan." }],
        isError: true,
        structuredContent: {
          schema: "morrow.problem.v1",
          code: callerReadback ? "caller_readback_refused" : "operation_plan_invalid",
          // Why Morrow could not freeze the plan, in its own words. The digest
          // identifies one exact refusal; it does not tell the person what to
          // correct, and without the reason a request that Morrow rejected
          // cannot be fixed by the person or their assistant.
          ...(error instanceof Error && typeof error.message === "string" && error.message.trim()
            ? { reason: error.message.trim().slice(0, 200) }
            : {}),
          detailDigest: sha256Text(detail),
        },
      },
    });
  }

  async dispatchOperation(
    operationId: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    if (options.signal?.aborted) {
      const current = this.effects.get(operationId);
      if (["awaiting_approval", "approved"].includes(current.state)) this.cancelOperation(operationId);
      return this.effectResult(this.effects.get(operationId), "cancelled_before_dispatch");
    }
    let reserved: EffectOperationRecord;
    let fileStages: readonly FileStageBinding[] | undefined;
    let checkingFileStage = false;
    try {
      const pending = this.effects.get(operationId);
      const pendingMapping = this.toolByPublicName.get(pending.publicToolName);
      if (!pendingMapping) throw new Error("frozen tool mapping is unavailable");
      const authorization = frozenEffectAuthorization(pending.plan);
      const request = pending.plan.arguments as JsonObject;
      let bindingScope: EffectBindingScope | undefined;
      let canvasPageId: string | undefined;
      let currentAuthorization = REVIEW_AUTHORIZATION;
      checkingFileStage = isBlackboardAttachment(pendingMapping) || isMoodleStagedFile(pendingMapping)
        || isCanvasCourseFileTransfer(pendingMapping) || isCanvasNewQuizHotSpotTransfer(pendingMapping);
      if (isBlackboardAttachment(pendingMapping)) {
        const staged = this.operationFileStages.get(operationId)?.[0];
        if (!staged || this.operationFileStages.get(operationId)?.length !== 1 || authorization.kind !== "review" || request.course_id !== staged.scope.courseId
          || request.source_binding_id !== staged.scope.sourceBindingId
          || request.filename !== staged.manifest.filename || request.size_bytes !== staged.manifest.sizeBytes
          || request.sha256 !== staged.manifest.sha256 || request.content_type !== staged.scope.contentType) {
          throw new Error("The reviewed Blackboard file is unavailable. Prepare and approve a new file plan.");
        }
        this.fileStages.verify(staged);
        fileStages = [staged];
      } else if (isCanvasNewQuizHotSpotTransfer(pendingMapping)) {
        // Every part of the reviewed Hot Spot is checked again here: the staged
        // image, the exact question a person approved, and the course
        // connection it was approved against. The saved question list is
        // checked in the page immediately before the create, because only a
        // reading taken there proves what the quiz holds now.
        const staged = this.operationFileStages.get(operationId);
        const stage = staged?.[0];
        const item = exactHotSpotTemplate(request.item);
        if (!staged || staged.length !== 1 || !stage || !item || authorization.kind !== "review"
          || typeof request.course_id !== "string" || typeof request.assignment_id !== "string"
          || typeof request.content_type !== "string" || request.content_type !== stage.scope.contentType
          || request.course_id !== stage.scope.courseId
          || request.filename !== stage.manifest.filename || request.size_bytes !== stage.manifest.sizeBytes
          || request.sha256 !== stage.manifest.sha256
          || typeof request.before_items_sha256 !== "string" || !SHA256.test(request.before_items_sha256)
          || request.payload_sha256 !== sha256Json(item)
          || legacyRouting(request).sourceBindingId !== stage.scope.sourceBindingId) {
          throw new Error("The reviewed Hot Spot image is unavailable. Prepare and approve a new Hot Spot plan.");
        }
        const scope = await this.currentCanvasNewQuizHotSpotScope(
          pendingMapping, stage.scope.sourceBindingId, request.course_id, request.content_type, options.signal,
        );
        fileStages = [{ ...stage, scope }];
        for (const entry of fileStages) this.fileStages.verify(entry);
        bindingScope = this.resourceFileEffectScope(scope);
      } else if (isMoodleStagedFile(pendingMapping) || isCanvasCourseFileTransfer(pendingMapping)) {
        const staged = this.operationFileStages.get(operationId);
        const capability = moodleStagedFileCapabilityForMapping(pendingMapping);
        const multiple = capability?.planMode === "folder_add";
        const sourceBindingId = staged?.[0]?.scope.sourceBindingId;
        const canvasFile = isCanvasCourseFileTransfer(pendingMapping);
        const canvasCourseId = canvasFile ? exactDecimalId(request.course_id) : null;
        const canvasUploadTarget = canvasFile && typeof request.upload_tool === "string" && isJsonObject(request.upload_arguments);
        const moodleCourseId = !canvasFile && typeof request.course_id === "number"
          && Number.isSafeInteger(request.course_id) && request.course_id > 0
          ? request.course_id
          : null;
        const exactSingle = staged?.length === 1 && request.filename === staged[0]!.manifest.filename
          && request.size_bytes === staged[0]!.manifest.sizeBytes && request.sha256 === staged[0]!.manifest.sha256;
        const exactMultiple = staged !== undefined && Array.isArray(request.files) && request.files.length === staged.length
          && request.files.every((file, index) => isJsonObject(file)
            && file.filename === staged[index]?.manifest.filename && file.size_bytes === staged[index]?.manifest.sizeBytes
            && file.sha256 === staged[index]?.manifest.sha256);
        if (!staged || !sourceBindingId || authorization.kind !== "review" || (canvasFile ? !canvasCourseId : !moodleCourseId)
          || !(multiple ? exactMultiple && typeof request.folder_path === "string" : exactSingle)
          || legacyRouting(request).sourceBindingId !== sourceBindingId) {
          throw new Error("The reviewed local file is unavailable. Prepare and approve a new file plan.");
        }
        const scope = canvasFile
          ? await this.currentCanvasFileScope(
            pendingMapping,
            sourceBindingId,
            canvasCourseId!,
            typeof request.content_type === "string" ? request.content_type : "",
            options.signal,
          )
          : await this.currentMoodleStagedFileScope(pendingMapping, sourceBindingId, moodleCourseId!, options.signal);
        if (canvasFile && (!canvasUploadTarget || request.content_type !== staged[0]!.scope.contentType)) {
          throw new Error("The reviewed Canvas file target is unavailable. Prepare and approve a new file plan.");
        }
        fileStages = staged.map((entry) => ({ ...entry, scope }));
        for (const stage of fileStages) this.fileStages.verify(stage);
        bindingScope = this.resourceFileEffectScope(scope);
      } else if (isCanvasConnector(pendingMapping)) {
        const current = await this.currentEffectAuthority(pendingMapping, request, options);
        bindingScope = current.bindingScope;
        canvasPageId = current.canvasPageId;
        if (authorization.kind === "edit_scope") currentAuthorization = current.authorization;
      } else if (authorization.kind === "edit_scope") {
        currentAuthorization = await this.resolveCurrentEditAuthorization(pendingMapping, request, options);
      }
      const historicalTargetIdentities = await this.historicalTargetIdentities(options);
      options.signal?.throwIfAborted();
      checkingFileStage = false;
      // The fields the route's own read tool answers before the write, so a
      // verified or mismatched readback can say what the write itself did. A
      // target another change already holds is refused at once below, so the
      // read never delays that refusal past the moment it was asked.
      if (this.effects.targetHolder(operationId) === null) {
        const routePreImage = await this.routeDispatchPreImage(pendingMapping, request, options);
        if (routePreImage) this.dispatchPreImages.set(operationId, routePreImage);
      }
      reserved = await this.reserveEffectDispatch(
        operationId,
        // Blackboard's signed child grant binds the reserved outer digest and
        // its fresh source plan performs the account, course, roster, and
        // content checks before PATCH. Its original scope is not a browser
        // binding and therefore cannot be reconstructed from the Gateway's
        // Canvas/Moodle privacy configuration here.
        isBlackboardApply(pendingMapping)
          ? undefined
          : this.effectAuthority(pendingMapping, request, currentAuthorization, pending.readback || undefined, bindingScope, canvasPageId),
        {
          enforceHistoricalTargetScopeBarrier: isCanvasConnector(pendingMapping),
          historicalTargetIdentities,
        },
      );
    } catch (error) {
      if (options.signal?.aborted) {
        const current = this.effects.get(operationId);
        if (["awaiting_approval", "approved"].includes(current.state)) this.cancelOperation(operationId);
        return this.effectResult(this.effects.get(operationId), "cancelled_before_dispatch");
      }
      let filePlanCancelled = false;
      if (checkingFileStage) {
        const current = this.effects.get(operationId);
        if (current.dispatchAttempt === 0 && ["awaiting_approval", "approved"].includes(current.state)) {
          this.cancelOperation(operationId);
          filePlanCancelled = true;
        }
      }
      this.dispatchPreImages.delete(operationId);
      const detail = error instanceof Error ? `${error.name}:${error.message}` : String(error);
      const targetConflict = error instanceof ProviderEffectTargetConflictError;
      const historicalTargetScopeUnknown = error instanceof ProviderEffectTargetScopeUnknownError;
      const targetIdentityReplanRequired = error instanceof ProviderEffectTargetIdentityVersionError;
      // The person cannot resolve a block they cannot name, so the record that
      // holds the target travels with the refusal.
      const blockingOperationId = targetConflict || historicalTargetScopeUnknown
        ? (error as ProviderEffectTargetConflictError | ProviderEffectTargetScopeUnknownError).operationId
        : null;
      if (targetConflict || historicalTargetScopeUnknown) {
        this.effects.recordTargetConflict(operationId, historicalTargetScopeUnknown
          ? "provider_effect_target_scope_unknown"
          : "provider_effect_target_conflict");
      }
      return canonicalMorrowResult({
        operationId,
        tool: "morrow_operation_dispatch",
        phase: "rejected",
        verificationStatus: "not_requested",
        result: {
          content: [{ type: "text", text: targetConflict
            ? `Morrow did not send this change because an earlier change to the same target is still unresolved. Open the earlier change to check it, then try again.`
            : historicalTargetScopeUnknown
              ? `Morrow did not send this change because an earlier connector change from an older Morrow version has an unverified target scope. Open the earlier change and check it yourself, then ask Morrow for a new review.`
            : targetIdentityReplanRequired
              ? "Morrow did not send this saved change because it needs a new review before it can use the current target protection."
            : filePlanCancelled
              ? "Morrow cancelled this file plan before sending it because the reviewed file or connection is no longer available. Prepare and approve a new file plan."
            : "Morrow did not dispatch this operation." }],
          isError: true,
          structuredContent: {
            schema: "morrow.problem.v1", code: "operation_dispatch_refused", detailDigest: sha256Text(detail),
            ...(filePlanCancelled ? { reason: "reviewed_file_unavailable", recoverable: true } : {}),
            ...(targetConflict || historicalTargetScopeUnknown ? {
              reason: historicalTargetScopeUnknown
                ? "provider_effect_target_scope_unknown"
                : "provider_effect_target_conflict",
              blockingOperationId,
              recoverable: true,
            } : targetIdentityReplanRequired ? {
              reason: "provider_effect_target_identity_replan_required",
              recoverable: true,
            } : {}),
          },
        },
      });
    }
    if (reserved.state !== "dispatching") return this.effectResult(reserved, "dispatch_refused");
    if (options.signal?.aborted) return this.settleCancelledDispatch(reserved.operationId);
    const mapping = this.toolByPublicName.get(reserved.publicToolName);
    if (!mapping) {
      const settled = this.effects.settleFailure(reserved.operationId, "frozen_tool_mapping_missing", false);
      return this.effectResult(settled, "dispatch_failed");
    }
    let forwarded = structuredClone(reserved.forwardedRequest) as Record<string, unknown>;
    const authorization = frozenEffectAuthorization(reserved.plan);
    if (isBlackboardApply(mapping)) {
      const sourcePlanDigest = typeof forwarded.expected_plan_digest === "string" && /^[0-9a-f]{64}$/.test(forwarded.expected_plan_digest)
        ? forwarded.expected_plan_digest
        : null;
      if (!sourcePlanDigest || !reserved.approvalGrantDigest || !reserved.effectReceiptId || reserved.dispatchAttempt < 1) {
        const settled = this.effects.settleFailure(reserved.operationId, "blackboard_effect_grant_unavailable", false);
        return this.effectResult(settled, "dispatch_failed");
      }
      const issuedAt = Date.now();
      const unsignedGrant = {
        schema: "morrow.blackboard.effect-grant.v2" as const,
        operationId: reserved.operationId,
        // The source checks this exact source-plan digest before its fresh precondition read or PATCH.
        planDigest: sourcePlanDigest,
        // The HMAC also binds the unique durable outer operation plan that was approved and reserved.
        outerPlanDigest: reserved.planDigest,
        approvalGrantDigest: reserved.approvalGrantDigest,
        effectReceiptId: reserved.effectReceiptId,
        dispatchAttempt: reserved.dispatchAttempt,
        gatewayProcessId: this.gatewayProcessId,
        issuedAt,
        notAfter: issuedAt + BLACKBOARD_EFFECT_GRANT_MAX_LIFETIME_MS,
      };
      forwarded._morrow = {
        outer_grant: {
          schema: unsignedGrant.schema,
          operation_id: unsignedGrant.operationId,
          plan_digest: unsignedGrant.planDigest,
          outer_plan_digest: unsignedGrant.outerPlanDigest,
          approval_grant_digest: unsignedGrant.approvalGrantDigest,
          effect_receipt_id: unsignedGrant.effectReceiptId,
          dispatch_attempt: unsignedGrant.dispatchAttempt,
          gateway_process_id: unsignedGrant.gatewayProcessId,
          issued_at: unsignedGrant.issuedAt,
          not_after: unsignedGrant.notAfter,
          dispatch_token: signBlackboardEffectGrant(this.blackboardEffectDispatchSecret, unsignedGrant),
        },
      };
    } else if (mapping.upstreamId === "morrow-legacy" || usesEmbeddedReadback(mapping)) {
      forwarded._morrow = {
        ...(isJsonObject(forwarded._morrow) ? forwarded._morrow : {}),
        operation_id: reserved.sourceOperationId || reserved.operationId,
        outer_grant: {
          plan_digest: reserved.planDigest,
          approval_grant_digest: reserved.approvalGrantDigest,
          effect_receipt_id: reserved.effectReceiptId,
          dispatch_attempt: reserved.dispatchAttempt,
          gateway_process_id: this.gatewayProcessId,
          authorization: authorization.kind === "review"
            ? { kind: "review" }
            : {
                kind: "edit_scope",
                policy_digest: authorization.policyDigest,
                policy_revision: authorization.policyRevision,
              },
        },
      };
    }
    // The grading baseline is a plan-time comparison value, not a connector
    // control. It stays in the frozen plan so the plan digest covers it, and it
    // is stripped here so the bridge's argument split never sees it.
    if (isJsonObject(forwarded._morrow) && forwarded._morrow.grading_baseline !== undefined) {
      const control = { ...forwarded._morrow };
      delete control.grading_baseline;
      if (Object.keys(control).length > 0) forwarded._morrow = control;
      else delete forwarded._morrow;
    }
    let operationUpstream: StdioMcpUpstream | undefined;
    if (options.signal?.aborted) {
      await operationUpstream?.close();
      return this.settleCancelledDispatch(reserved.operationId);
    }
    let result: JsonObject;
    let privateAttachment: BridgePrivateAttachment | undefined;
    let privateAttachments: readonly BridgePrivateAttachment[] | undefined;
    let privateConversation: BridgePrivateConversation | undefined;
    if (fileStages) {
      try {
        const attachments: BridgePrivateAttachment[] = [];
        try {
          for (const fileStage of fileStages) {
            const staged = this.fileStages.consume(fileStage);
            try {
              attachments.push({
                schema: "morrow.private-file-attachment.v1",
                handle: fileStage.handle,
                manifest: { filename: staged.manifest.filename, size_bytes: staged.manifest.sizeBytes, sha256: staged.manifest.sha256 },
                ...(fileStage.scope.provider !== "moodle" ? { content_type: fileStage.scope.contentType } : {}),
                bytes_base64: Buffer.from(staged.bytes).toString("base64"),
              });
            } finally {
              staged.bytes.fill(0);
            }
          }
          if (attachments.length === 1) privateAttachment = attachments[0];
          else privateAttachments = attachments;
        } finally {
          this.operationFileStages.delete(reserved.operationId);
        }
      } catch (error) {
        const settled = this.effects.settleFailure(reserved.operationId, error, false);
        return this.effectResult(settled, "dispatch_failed");
      }
    }
    try {
      if (isCanvasConversationTransfer(mapping)) {
        const input = canvasConversationInputFromFrozenRequest(mapping, reserved.plan.arguments as JsonObject);
        const context = await this.canvasLearnerContext(mapping, reserved.plan.arguments as JsonObject, options);
        if (!context) throw new Error("learner_roster_source_unavailable");
        const resolved = resolveLearnerTokens({
          recipients: (input.recipient_tokens || []).map((learner_token) => ({ learner_token })),
        }, context.learnerVault, context.learnerScope, context.learnerRoster);
        const recipientIds = Array.isArray(resolved.recipients)
          ? resolved.recipients.map((entry) => isJsonObject(entry) && typeof entry.learner_id === "string" ? entry.learner_id : "")
          : [];
        if (recipientIds.length !== (input.recipient_tokens || []).length || recipientIds.some((entry) => !entry)) {
          throw new Error("learner_token_unavailable");
        }
        privateConversation = normalizeBridgePrivateConversation({
          schema: "morrow.canvas-conversation.private.v1",
          action: input.action,
          courseId: String(input.course_id),
          recipients: [...recipientIds, ...(input.recipient_contexts || [])],
          body: String(resolveLearnerTokens({ body: input.body }, context.learnerVault, context.learnerScope, context.learnerRoster, undefined, { nameRestoreFields: ["body"], restoreTokens: input.recipient_tokens || [] }).body),
          ...(input.action === "create"
            ? {
                ...(input.subject === undefined ? {} : { subject: input.subject }),
                ...(input.group_conversation === undefined ? {} : { groupConversation: input.group_conversation }),
                ...(input.force_new === undefined ? {} : { forceNew: input.force_new }),
              }
            : { conversationId: input.conversation_id }),
        });
        forwarded = withoutCanvasConversationControl(forwarded);
      }
    } catch (error) {
      privateAttachment = undefined;
      privateAttachments = undefined;
      await operationUpstream?.close();
      if (options.signal?.aborted) return this.settleCancelledDispatch(reserved.operationId);
      const settled = this.effects.settleFailure(reserved.operationId, error, false);
      return this.effectResult(settled, "dispatch_failed");
    }
    const plannedConnectorDescriptor = usesEmbeddedReadback(mapping)
      ? plannedNewQuizLifecycleDescriptor(mapping, forwarded as JsonObject, this.toolByPublicName.values())
      : null;
    if (plannedConnectorDescriptor) this.effects.recordConnectorReadDescriptor(reserved.operationId, plannedConnectorDescriptor);
    if (options.signal?.aborted) {
      privateAttachment = undefined;
      privateAttachments = undefined;
      privateConversation = undefined;
      await operationUpstream?.close();
      return this.settleCancelledDispatch(reserved.operationId);
    }
    try {
      result = await this.callSourceOwned(mapping.publicName, forwarded, {
        signal: options.signal,
        authorizedEffectOperationId: reserved.operationId,
        ...(privateAttachment ? { privateAttachment } : {}),
        ...(privateAttachments ? { privateAttachments } : {}),
        ...(privateConversation ? { privateConversation } : {}),
        ...(operationUpstream ? { sourceOverride: operationUpstream } : {}),
      });
    } finally {
      privateAttachment = undefined;
      privateAttachments = undefined;
      privateConversation = undefined;
      await operationUpstream?.close();
    }
    const source = classifySourceResult(result);
    if (result.isError === true) {
      const meta = isJsonObject(result._meta) && isJsonObject(result._meta["io.morrow/gateway"])
        ? result._meta["io.morrow/gateway"] : {};
      const innerOperationId = typeof meta.gatewayOperationId === "string"
        ? meta.gatewayOperationId
        : "";
      const innerOperation = innerOperationId
        ? this.journal.get(innerOperationId)
        : undefined;
      const definitelyNotSent = meta.gatewayOperationState === "failed_before_send"
        || source.state === "not_sent"
        || innerOperation?.sourceResultState === "not_sent";
      const settled = options.signal?.aborted && definitelyNotSent
        ? this.effects.settleCancelledBeforeSend(reserved.operationId)
        : this.effects.settleFailure(
          reserved.operationId,
          result,
          !definitelyNotSent,
          sourceRefusalOf(result),
          providerStatusCode(result),
        );
      const unresolved = settled.state === "applied_or_unknown" && usesEmbeddedReadback(mapping)
        ? connectorReadDescriptor(mapping, this.resolveResultArtifact(result))
        : null;
      return this.effectResult(
        unresolved ? this.effects.recordConnectorReadDescriptor(settled.operationId, unresolved) : settled,
        "dispatch_failed",
        result,
      );
    }
    const innerApprovalRequired = /awaiting.*approval|pending.*approval|staged/i.test(source.state || "")
      || (mapping.upstreamId === "morrow-legacy" && Boolean(source.taskId));
    const settled = this.effects.settleResponse(reserved.operationId, {
      upstreamResultDigest: sha256Json(result),
      ...(source.state ? { sourceResultState: source.state } : {}),
      ...(source.taskId ? { sourceTaskId: source.taskId } : {}),
      innerApprovalRequired,
    });
    if (settled.state === "awaiting_verification") {
      if (usesEmbeddedReadback(mapping)) {
        const artifact = this.resolveResultArtifact(result);
        const verification = connectorVerification(mapping, artifact) || {
          schema: "morrow.browser-verification.v1",
          status: "unconfirmed",
          reason: "connector_verification_missing",
        };
        const verified = verification.status === "verified";
        // The connector's own read comparator is kept with the record so an
        // unresolved change can be checked later without being sent again.
        const descriptor = connectorReadDescriptor(mapping, artifact);
        if (descriptor) this.effects.recordConnectorReadDescriptor(settled.operationId, descriptor);
        const readbackDigest = sha256Json(verification);
        let restorePoint: EffectRestorePoint | undefined;
        let restoreBindingEnvelope: JsonObject | undefined;
        if (verified) {
          // A pre-image that is too large, or one the journal cannot validate, writes no restore
          // point. The write already reached Canvas, so the settle must still complete cleanly.
          try {
            restorePoint = connectorRestorePoint(mapping, settled.forwardedRequest, artifact, verification);
            if (!restorePoint && this.resultBindingEncryptionKey && settled.sourceOperationId) {
              const entries = await this.fetchConnectorRestorePreimage(settled.sourceOperationId);
              const built = entries ? fieldRestorePoint(mapping.publicName, settled.forwardedRequest, entries) : undefined;
              if (built) {
                restorePoint = built.restorePoint;
                restoreBindingEnvelope = encryptCanvasRestorePreimage(
                  this.resultBindingEncryptionKey,
                  restoreArtifactContext(settled, readbackDigest),
                  built.binding,
                ) as unknown as JsonObject;
              }
            }
          } catch {
            restorePoint = undefined;
            restoreBindingEnvelope = undefined;
          }
          const bounded = boundedCanvasRestorePoint(restorePoint, restoreBindingEnvelope);
          restorePoint = bounded.restorePoint;
          restoreBindingEnvelope = bounded.restoreBindingEnvelope;
        }
        // A-4: a verified grading write is read fresh and compared with the plan's
        // grading baseline before the verdict is recorded. A divergence is a
        // mismatch, so the write never reports verified over an unplanned change.
        const gradingVerdict = verified
          ? await this.gradingReadbackVerdict(mapping, settled.forwardedRequest)
          : null;
        const finalOutcome = gradingVerdict ? "mismatch" : readbackOutcome(verification.status);
        const finalEffect = gradingVerdict ? "diverged" : connectorVerificationEffect(verification.effect);
        const resultBindingArtifact = verified
          ? canvasResultBindingArtifactFromVerifiedConnector(mapping.publicName, artifact)
          : null;
        const resultBindingEnvelope = resultBindingArtifact && !gradingVerdict && this.resultBindingEncryptionKey
          && settled.upstreamResultDigest
          ? encryptCanvasResultBindingArtifact(
              this.resultBindingEncryptionKey,
              {
                operationId: settled.operationId,
                publicToolName: settled.publicToolName,
                sourceId: settled.sourceId,
                sourceToolName: settled.sourceToolName,
                sourceOperationId: settled.sourceOperationId,
                sourceBindingId: settled.sourceBindingId,
                targetIdentityDigest: settled.targetIdentityDigest,
                upstreamResultDigest: settled.upstreamResultDigest,
                readbackDigest,
              },
              resultBindingArtifact,
            )
          : undefined;
        const readbackSettled = this.effects.recordReadback(
          settled.operationId,
          readbackDigest,
          finalOutcome,
          resultBindingEnvelope ? { ...resultBindingEnvelope } : undefined,
          finalEffect,
          restorePoint,
          restoreBindingEnvelope,
        );
        const divergedResult: JsonObject = {
          content: [{ type: "text", text: "Canvas changed a grading setting Morrow did not plan. Open the assignment and review its points, grading type, and rubric before trying again." }],
          structuredContent: {
            schema: "morrow.operation-outcome.v1",
            effect: "diverged",
            reason: gradingVerdict?.reason ?? "",
          },
        };
        const settledResult = this.readbackResult(
          readbackSettled,
          result,
          gradingVerdict ? divergedResult : result,
          verification.reason === "no_safe_readback_route" ? [CANVAS_UNCHECKABLE_CHANGE_LIMITATION] : [],
        );
        return await this.withSiblingHint(readbackSettled, settledResult, settled.forwardedRequest);
      }
      return this.verifyOperation(settled.operationId);
    }
    return this.effectResult(settled, "dispatched", result);
  }

  async verifyOperation(operationId: string): Promise<JsonObject> {
    const operation = this.effects.get(operationId);
    if (operation.state === "verified" && operation.verificationStatus === "verified"
      && !isConnectorReadbackPolicy(operation.readback)) {
      return this.effectResult(operation, "verified_readback");
    }
    // A read already proved this change did not save as approved. It is settled and not read again.
    if (operation.state === "failed" && operation.verificationStatus === "mismatch") {
      return this.effectResult(operation, "readback_mismatch");
    }
    if (!operation.readback) {
      return this.effectResult(operation, "verification_unsupported");
    }
    const effectMapping = this.toolByPublicName.get(operation.publicToolName);
    if (effectMapping && isCanvasConnector(effectMapping) && !hasExactConnectorReadbackPolicy(operation, effectMapping)) {
      return this.effectResult(operation, "verification_unsupported");
    }
    if (isConnectorReadbackPolicy(operation.readback)) {
      return await this.connectorReadbackReconciliationResult(operation);
    }
    if (operation.state === "awaiting_inner_approval") {
      return this.effectResult(operation, "verification_requires_inner_approval");
    }
    if (isRouteReadbackPolicy(operation.readback)) {
      return await this.routeReadbackVerification(operation);
    }
    const mapping = this.toolByPublicName.get(operation.readback.tool);
    // The digest comparator remains only for plans Morrow itself froze from a
    // Blackboard review contract. A saved readback naming any other read is
    // caller content from before route-owned readback and never verifies.
    if (!mapping || mapping.annotations?.readOnlyHint !== true
      || !effectMapping || !isBlackboardDerivedReadback(effectMapping, mapping)) {
      return this.effectResult(operation, "verification_unsupported");
    }
    const createReadback = blackboardCreateReadbackContract(mapping);
    const readbackArguments = createReadback
      ? operation.effectReceiptId
        ? {
          ...operation.readback.arguments,
          _morrow_receipt: {
            gateway_process_id: this.gatewayProcessId,
            effect_receipt_id: operation.effectReceiptId,
            operation_id: operation.operationId,
          },
        }
        : null
      : isBlackboardCourseCopyVerify(mapping) && operation.sourceTaskId?.startsWith("bbcopy:")
        ? { ...operation.readback.arguments, task_reference: operation.sourceTaskId }
        : operation.readback.arguments;
    if (readbackArguments === null) return this.effectResult(operation, "verification_failed");
    const fresh = this.resolveResultArtifact(await this.callSourceOwned(mapping.publicName, readbackArguments));
    if (fresh.isError === true) return this.effectResult(operation, "verification_failed", fresh);
    const readbackDigest = sha256Json(resultComparable(fresh));
    // A Blackboard comparator answers only whether it found the reviewed result. It says false
    // for a copy still running and for a create it cannot tell from an older item, so a false
    // answer proves nothing either way.
    const settled = this.effects.recordReadback(
      operation.operationId,
      readbackDigest,
      readbackDigest === operation.readback.expectedDigest ? "verified" : "unconfirmed",
    );
    return this.readbackResult(settled, fresh, fresh, []);
  }

  async settleInnerOperation(
    operationId: string,
    outcome: "ready_for_readback" | "failed_no_effect" | "effect_unknown",
  ): Promise<JsonObject> {
    const settled = this.effects.settleInnerApproval(operationId, outcome);
    return settled.state === "awaiting_verification"
      ? this.verifyOperation(operationId)
      : this.effectResult(settled, "inner_operation_settled");
  }

  /**
   * Checks every unresolved change once from a fresh read. A sweep never sends a
   * write: it calls `reconcileOperation`, which only reads and records. One sweep
   * runs at a time; a trigger during a sweep asks for another run. An operation
   * whose last check saw the same connection and the same reading is skipped,
   * because nothing changed that could settle it.
   */
  async settleUnresolved(
    trigger: string,
    options: { readonly connectionGeneration?: number; readonly limit?: number } = {},
  ): Promise<{ checked: number; settled_verified: number; settled_failed: number; still_unresolved: number }> {
    if (this.settleSweep) {
      this.settleAgain = true;
      this.settleNextOptions = { trigger, options };
      return await this.settleSweep;
    }
    const run = this.runSettleUnresolved(trigger, options).finally(() => {
      this.settleSweep = null;
      const next = this.settleAgain ? this.settleNextOptions : null;
      this.settleAgain = false;
      this.settleNextOptions = null;
      if (next) void this.settleUnresolved(next.trigger, next.options).catch(() => undefined);
    });
    this.settleSweep = run;
    return await run;
  }

  private async runSettleUnresolved(
    trigger: string,
    options: { readonly connectionGeneration?: number; readonly limit?: number },
  ): Promise<{ checked: number; settled_verified: number; settled_failed: number; still_unresolved: number }> {
    void trigger;
    const generation = Number.isSafeInteger(options.connectionGeneration) ? Number(options.connectionGeneration) : 0;
    const limit = Math.max(1, Math.min(Math.trunc(options.limit ?? 100), 200));
    const counts = { checked: 0, settled_verified: 0, settled_failed: 0, still_unresolved: 0 };
    let cursor: string | undefined;
    do {
      const page = this.effects.listNeedsCheckingPage({ limit, ...(cursor ? { cursor } : {}) });
      for (const operation of page.operations) {
        // A change with no readable result has only the person's own check as
        // evidence, so a sweep never claims it.
        if (!this.capabilityCloseReadsBack(operation.publicToolName)) {
          counts.still_unresolved += 1;
          continue;
        }
        const seen = this.settleProgress.get(operation.operationId);
        if (seen && seen.connectionGeneration === generation && seen.readbackDigest === operation.readbackDigest) {
          counts.still_unresolved += 1;
          continue;
        }
        counts.checked += 1;
        try {
          await this.reconcileOperation(operation.operationId);
        } catch {
          // Another Morrow may have settled it first, or the read may have
          // failed; the stored state below decides what to count.
        }
        let current: EffectOperationRecord | null = null;
        try {
          current = this.effects.get(operation.operationId);
        } catch {
          current = null;
        }
        if (current) {
          this.settleProgress.set(operation.operationId, {
            connectionGeneration: generation,
            readbackDigest: current.readbackDigest,
          });
        }
        if (current?.state === "verified") counts.settled_verified += 1;
        else if (current?.state === "failed") counts.settled_failed += 1;
        else counts.still_unresolved += 1;
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return counts;
  }

  async reconcileOperation(operationId: string): Promise<JsonObject> {
    const operation = this.effects.get(operationId);
    if (operation.state === "failed" && operation.verificationStatus === "mismatch") {
      return this.effectResult(operation, "readback_mismatch");
    }
    const effectMapping = this.toolByPublicName.get(operation.publicToolName);
    if (effectMapping && isCanvasConnector(effectMapping) && !hasExactConnectorReadbackPolicy(operation, effectMapping)) {
      return this.effectResult(operation, "reconciliation_requires_provider_evidence");
    }
    if (isConnectorReadbackPolicy(operation.readback)) {
      return await this.connectorReadbackReconciliationResult(operation);
    }
    if (["awaiting_verification", "applied_or_unknown"].includes(operation.state) && operation.readback) {
      return this.verifyOperation(operationId);
    }
    return this.effectResult(operation, "reconciliation_requires_provider_evidence");
  }

  /**
   * Finds the Morrow read the person actually looked at: a read-only call to the
   * same connection that started after this change became unresolved, was then
   * delivered, and whose exact result digest is the one supplied. A failed read,
   * a read started before the unresolved transition,
   * from another item, course, connection, sign-in, or one Morrow never made is
   * not evidence. The journal performs one exact indexed lookup.
   */
  /**
   * The target this saved change names under the target rule in force now. A
   * change saved by an earlier Morrow carries the name that Morrow gave it, and
   * no read made today can carry that name, so without this the person could
   * never close it.
   */
  private currentTargetIdentityDigest(
    operation: EffectOperationRecord,
    providerScope?: EffectTargetProviderScope,
  ): string | null {
    const mapping = this.toolByPublicName.get(operation.publicToolName);
    if (!mapping) return null;
    try {
      // The target a change holds names the provider and the site. A browser
      // connection has no configured origin, so only the live connection can say
      // what site the change was made on. Without it the recomputed target names
      // a site no reading ever comes from, and a change saved under an earlier
      // rule could never be settled or release what it holds.
      if (providerScope) {
        return stableEffectTargetIdentity(
          mapping,
          operation.forwardedRequest ?? {},
          operation.readback ?? undefined,
          providerScope,
        );
      }
      return this.effectAuthority(
        mapping,
        operation.forwardedRequest ?? {},
        REVIEW_AUTHORIZATION,
        operation.readback ?? undefined,
      ).targetSetDigest;
    } catch {
      return null;
    }
  }

  /**
   * The site one saved change was made on, read from the connection it was made
   * through. A course connected again carries a new generation and connection nonce.
   * Those ephemeral values are not part of the person, site and course match.
   */
  private async historicalProviderScope(
    operation: EffectOperationRecord,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<EffectTargetProviderScope | null> {
    const mapping = this.toolByPublicName.get(operation.publicToolName);
    if (!mapping || !operation.sourceBindingId || !isCanvasConnector(mapping)) return null;
    const bindingTool = this.browserBindingsTool(mapping);
    if (!bindingTool) return null;
    const connection = (id: string): string => id.replace(/:g[0-9]+(?::[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?:/u, ":g:");
    try {
      const bindings = await this.callSourceOwned(bindingTool.publicName, {}, options);
      if (bindings.isError === true) return null;
      const matches = browserBindingContent(bindings).filter((binding) => (
        binding.runtimeVerified === true
        && typeof binding.sourceBindingId === "string"
        && connection(binding.sourceBindingId) === connection(operation.sourceBindingId!)
        && this.exactString(binding.provider, 30) === mapping.capability?.provider
        && typeof binding.origin === "string" && /^https:\/\//u.test(binding.origin)
      ));
      if (matches.length !== 1) return null;
      const binding = matches[0]!;
      const origin = this.exactString(binding.origin, 500);
      const siteUrl = this.exactString(binding.siteUrl, 500);
      if (!origin) return null;
      return {
        provider: this.exactString(binding.provider, 30) as EffectTargetProviderScope["provider"],
        origin,
        ...(siteUrl ? { siteUrl } : {}),
      };
    } catch {
      return null;
    }
  }

  /**
   * What each saved change still holding a target under an earlier rule targets
   * under the rule in force now. A change Morrow can still name this way holds
   * back only that target.
   */
  private async historicalTargetIdentities(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ReadonlyMap<string, string | null>> {
    const named = new Map<string, string | null>();
    for (const record of this.effects.historicalTargetHolders()) {
      const mapping = this.toolByPublicName.get(record.publicToolName);
      if (mapping && isCanvasConnector(mapping)) {
        // A connector change has no configured site, so only the live
        // connection can say what site it was made on. A change Morrow cannot
        // ask about keeps its hold.
        const scope = await this.historicalProviderScope(record, options);
        named.set(record.operationId, scope ? this.currentTargetIdentityDigest(record, scope) : null);
        continue;
      }
      named.set(record.operationId, this.currentTargetIdentityDigest(record));
    }
    return named;
  }

  private freshReadEvidence(
    operation: EffectOperationRecord,
    observedState: string,
    providerScope?: EffectTargetProviderScope,
  ): GatewayOperationRecord | null {
    const authority = isJsonObject(operation.plan.authority) ? operation.plan.authority : null;
    const actorDigest = authority && typeof authority.actorDigest === "string" && /^[0-9a-f]{64}$/u.test(authority.actorDigest)
      ? authority.actorDigest : null;
    if (!operation.personCloseCausalSequence || !operation.sourceBindingId || !operation.targetIdentityDigest || !actorDigest) return null;
    const descriptor = canvasRecoveryDescriptorOf(operation.connectorReadDescriptor);
    const exactReadMapping = descriptor?.read
      ? this.toolByPublicName.get(descriptor.read.readTool)
      : undefined;
    let exactReadTargetIdentity: string | null = null;
    if (providerScope && descriptor?.read && exactReadMapping && isCanvasConnector(exactReadMapping)) {
      try {
        exactReadTargetIdentity = stableEffectTargetIdentity(
          exactReadMapping,
          descriptor.read.arguments as JsonObject,
          undefined,
          providerScope,
        );
      } catch {
        exactReadTargetIdentity = null;
      }
    }
    const names = [...new Set([
      operation.targetIdentityDigest,
      // A page read names the page by its slug, so its evidence carries the slug
      // digest. A resolved page-id operation stores that slug beside its primary
      // digest, and a person reading the same page by slug is reading this target.
      ...(authority && Array.isArray(authority.aliasTargetDigests)
        ? authority.aliasTargetDigests.filter((entry): entry is string => typeof entry === "string" && /^[0-9a-f]{64}$/u.test(entry))
        : []),
      ...(operation.targetIdentityVersion === EFFECT_TARGET_IDENTITY_VERSION
        ? []
        : [this.currentTargetIdentityDigest(operation, providerScope)]),
      exactReadTargetIdentity,
    ])];
    // The same person, site and course, connected again: a course connection made
    // again carries a new generation and nonce, and a reading through it is still that
    // person's reading of that course. The strict match runs first.
    const pattern = operation.sourceBindingId.replace(/:g[0-9]+(?::[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?:/u, ":g%:");
    for (const matchActorDigest of [true, false]) {
      for (const targetIdentityDigest of names) {
        if (!targetIdentityDigest) continue;
        const evidence = this.journal.findSuccessfulReadEvidence({
          sourceId: operation.sourceId,
          sourceBindingId: operation.sourceBindingId,
          ...(matchActorDigest ? {} : { sourceBindingPattern: pattern }),
          targetIdentityDigest,
          actorDigest,
          upstreamResultDigest: observedState,
          afterCausalSequence: operation.personCloseCausalSequence,
          matchActorDigest,
        });
        if (evidence) return evidence;
      }
    }
    return null;
  }

  /**
   * Prepares the close-out of one unresolved change a person checked themselves. It closes
   * nothing: the assistant cannot say for a person that they checked the item. The change's
   * status page then offers the person the close-out, and only their own click there, signed by
   * Morrow Bridge, closes it (`confirmPersonClose`). A change Morrow can read back must first be
   * read with Morrow, and the close-out carries the exact digest of that fresh read.
   */
  async requestPersonClose(
    operationId: string,
    observedState: string | undefined,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const operation = this.effects.get(operationId);
    const checked = await this.personCloseEvidence(operation, observedState, "morrow_operation_close_unresolved", options);
    if ("refused" in checked) return checked.refused;
    this.personCloseRequests.set(operation.operationId, checked.observedState ?? null);
    return this.effectResult(operation, "person_close_requested", this.personCloseRequestAnswer(operation, checked.evidence?.publicToolName ?? null));
  }

  private personCloseRequestAnswer(operation: EffectOperationRecord, readTool: string | null): JsonObject {
    const statusUrl = this.approvalUrl(operation.operationId);
    const provider = this.toolByPublicName.get(operation.publicToolName)?.capability?.provider;
    const platform = provider ? `${provider.slice(0, 1).toUpperCase()}${provider.slice(1)}` : "Canvas";
    return {
      content: [{
        type: "text",
        text: `Morrow has not closed this request. Give the person the link in statusUrl. On that page they confirm with their own click that they checked the item in ${platform}, and only that closes the request. Morrow sends nothing.`,
      }],
      structuredContent: {
        schema: "morrow.operation-person-close-request.v1",
        ...(statusUrl ? { statusUrl } : {}),
        readTool,
      },
    };
  }

  /** Whether the status page of this change offers the person its close-out now. */
  personCloseAvailable(operationId: string): boolean {
    let operation: EffectOperationRecord;
    try {
      operation = this.effects.get(operationId);
    } catch {
      return false;
    }
    if (!["awaiting_verification", "applied_or_unknown"].includes(operation.state)) return false;
    // A change with no reading of its own has only the person's check as evidence, so the page
    // offers it. A change Morrow can read back waits until the assistant brings a fresh read.
    return !this.capabilityCloseReadsBack(operation.publicToolName) || this.personCloseRequests.has(operation.operationId);
  }

  /**
   * Closes one unresolved change after a person's own click on its status page, which the
   * review server accepts only with Morrow Bridge's signature. Morrow sends nothing and confirms
   * nothing here: the record keeps its unconfirmed verification status.
   */
  async confirmPersonClose(
    operationId: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const operation = this.effects.get(operationId);
    const requested = this.personCloseRequests.get(operation.operationId);
    const checked = await this.personCloseEvidence(operation, requested ?? undefined, "morrow_person_close", options);
    if ("refused" in checked) return checked.refused;
    this.personCloseRequests.delete(operation.operationId);
    if (!checked.evidence) {
      // The person's own check is the only evidence, so the close records what they confirmed.
      const confirmed = checked.observedState
        ?? sha256Json({ schema: "morrow.person-close-confirmation.v1", operationId: operation.operationId, confirmedAt: new Date().toISOString() });
      const closedWithoutRead = this.effects.closeWithoutReadableResult(operation.operationId, confirmed);
      return this.effectResult(closedWithoutRead, "closed_by_person", {
        content: [{
          type: "text",
          text: "Morrow closed this request because the person checked the saved state themselves. Morrow has no reading of its own that could settle this change, so Morrow confirmed nothing, and it will not send it again.",
        }],
        structuredContent: {
          schema: "morrow.operation-person-close.v1",
          observedState: confirmed,
          readTool: null,
          resentWrite: false,
        },
      });
    }
    const closed = this.effects.closeAfterPersonCheck(operation.operationId, checked.observedState!, checked.evidence.preparedCausalSequence!);
    return this.effectResult(closed, "closed_by_person", {
      content: [{
        type: "text",
        text: "Morrow closed this request because the person checked the saved state themselves. Morrow did not confirm the change, and it will not send it again.",
      }],
      structuredContent: {
        schema: "morrow.operation-person-close.v1",
        observedState: checked.observedState!,
        readTool: checked.evidence.publicToolName,
        readAt: checked.evidence.createdAt,
        resentWrite: false,
      },
    });
  }

  /**
   * What a close-out of this change may rest on: nothing but the person's check for a change
   * Morrow cannot read back, or the exact digest of a successful Morrow read of this item, course,
   * browser connection and sign-in made after the change was sent.
   */
  private async personCloseEvidence(
    operation: EffectOperationRecord,
    observedState: string | undefined,
    tool: string,
    options: { readonly signal?: AbortSignal },
  ): Promise<
    | { readonly refused: JsonObject }
    | { readonly observedState: string | undefined; readonly evidence: GatewayOperationRecord | null }
  > {
    const refused = (
      code: string,
      text: string,
      detail: JsonObject = {},
      limitations: readonly string[] = [],
    ) => ({
      refused: canonicalMorrowResult({
        operationId: operation.operationId,
        tool,
        phase: "rejected",
        verificationStatus: "not_requested",
        ...(limitations.length ? { limitations: [...limitations] } : {}),
        result: {
          content: [{ type: "text", text }],
          isError: true,
          structuredContent: { schema: "morrow.problem.v1", code, recoverable: true, ...detail },
        },
      }),
    });
    if (!["awaiting_verification", "applied_or_unknown"].includes(operation.state)) {
      return refused(
        "operation_not_unresolved",
        "This request is already settled, so there is nothing to close.",
        { effectState: operation.state },
      );
    }
    if (observedState !== undefined && !/^[0-9a-f]{64}$/u.test(observedState)) {
      return refused("observed_state_invalid", "observed_state must be the SHA-256 digest a fresh Morrow read returned.");
    }
    // A change whose route offers no reading Morrow could accept has only the person's own
    // check as evidence. Every change Morrow can read back still needs that reading.
    if (!this.capabilityCloseReadsBack(operation.publicToolName)) return { observedState, evidence: null };
    const readRequired = [
      "observed_state_not_from_fresh_read",
      "That digest does not match a successful Morrow read of this exact item, course, browser connection and sign-in made after the change was sent. Read the item with Morrow again and close this request with the digest that read returns.",
      {},
      [PERSON_CLOSE_READ_REQUIRED_LIMITATION],
    ] as const;
    if (observedState === undefined) return refused(...readRequired);
    const evidence = this.freshReadEvidence(operation, observedState)
      ?? this.freshReadEvidence(
        operation,
        observedState,
        await this.historicalProviderScope(operation, options) ?? undefined,
      );
    if (!evidence?.preparedCausalSequence) return refused(...readRequired);
    return { observedState, evidence };
  }

  /** The read-only source tool a non-connector route declares as its review read, or null. */
  private routeReviewTool(mapping: CatalogTool): CatalogTool | null {
    const route = mapping.capability?.route;
    if (!route?.planBackend || route.comparator !== EXACT_REQUESTED_FIELDS_COMPARATOR || isCanvasConnector(mapping)) return null;
    const matches = this.catalog.tools.filter((candidate) => candidate.upstreamId === mapping.upstreamId
      && candidate.upstreamName === route.planBackend
      && candidate.annotations?.readOnlyHint === true
      && !isCanvasConnector(candidate));
    return matches.length === 1 ? matches[0]! : null;
  }

  /**
   * Reserves dispatch, and when an unresolved earlier change holds the target,
   * checks that earlier change once from a fresh read. A check that settles it
   * releases the target, so the reservation is retried once. Otherwise the
   * original conflict refusal stands.
   */
  private async reserveEffectDispatch(
    operationId: string,
    authority: EffectAuthoritySnapshot | undefined,
    options: DispatchReservationOptions,
  ): Promise<EffectOperationRecord> {
    try {
      return this.effects.reserveDispatch(operationId, authority, options);
    } catch (error) {
      if (!(error instanceof ProviderEffectTargetConflictError)) throw error;
      const settled = await this.trySettleBlockingOperation(error.operationId);
      if (!settled) throw error;
      return this.effects.reserveDispatch(operationId, authority, options);
    }
  }

  /**
   * Checks one earlier change that holds a target and says whether it left the
   * unresolved set. A failed read, or a check another process already settled,
   * never throws to the person: it only decides whether to retry the send.
   */
  private async trySettleBlockingOperation(blockingOperationId: string): Promise<boolean> {
    // The same rule as the sweep: only a change whose capability reads back its
    // own result is checked without the person. Any other read (a Blackboard
    // comparator, for one) is the person's own check, and running it here
    // would let the source release the item on an answer that proves nothing.
    let blocking: EffectOperationRecord;
    try {
      blocking = this.effects.get(blockingOperationId);
    } catch {
      return false;
    }
    if (!this.capabilityCloseReadsBack(blocking.publicToolName)) return false;
    try {
      await this.reconcileOperation(blockingOperationId);
    } catch {
      // A concurrent check may have settled it first; the state read below decides.
    }
    try {
      return !["awaiting_verification", "applied_or_unknown"].includes(this.effects.get(blockingOperationId).state);
    } catch {
      return false;
    }
  }

  /**
   * Reads the reviewed fields once before a route-owned write. A read failure
   * leaves no pre-image and never blocks the write.
   */
  private async routeDispatchPreImage(
    mapping: CatalogTool,
    request: JsonObject,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<Readonly<Record<string, readonly unknown[]>> | undefined> {
    if (usesEmbeddedReadback(mapping) || isCanvasConnector(mapping)) return undefined;
    const reviewTool = this.routeReviewTool(mapping);
    if (!reviewTool) return undefined;
    try {
      const properties = isJsonObject(reviewTool.inputSchema.properties) ? reviewTool.inputSchema.properties : {};
      const identityKeys = new Set(Object.keys(request).filter((key) => key !== "_morrow" && key in properties));
      const requested = requestedReadbackFields(request, identityKeys);
      if (requested.length === 0) return undefined;
      const sourceBindingId = legacyRouting(request).sourceBindingId;
      const readArguments: JsonObject = {
        ...Object.fromEntries([...identityKeys].map((key) => [key, structuredClone(request[key])])),
        ...(sourceBindingId ? { _morrow: { source_binding_id: sourceBindingId } } : {}),
      };
      const fresh = this.resolveResultArtifact(await this.callSourceOwned(reviewTool.publicName, readArguments, options));
      if (fresh.isError === true) return undefined;
      const observed = isJsonObject(fresh.structuredContent) ? fresh.structuredContent : null;
      if (!observed) return undefined;
      const preImage: Record<string, readonly unknown[]> = {};
      for (const [key] of requested) {
        if (Object.hasOwn(observed, key)) preImage[key] = [observed[key]];
      }
      return Object.keys(preImage).length > 0 ? preImage : undefined;
    } catch {
      return undefined;
    }
  }

  /** Morrow's own readback plan for a write, or null when the route owns none. */
  private derivedReadback(mapping: CatalogTool, request: JsonObject): FrozenReadbackPlan | null {
    if (usesEmbeddedReadback(mapping)) return connectorReadback(mapping, request);
    const reviewTool = this.routeReviewTool(mapping);
    return reviewTool ? routeReadback(mapping, reviewTool, request) : null;
  }

  /**
   * Reads the written object back through the route's declared review tool
   * and reports verified only when that fresh read carries every requested
   * field with the requested value. The saved policy must recompute from the
   * frozen request, so a historical record with another policy never verifies.
   */
  private async routeReadbackVerification(operation: EffectOperationRecord): Promise<JsonObject> {
    const effectMapping = this.toolByPublicName.get(operation.publicToolName);
    const request = isJsonObject(operation.plan.arguments) ? operation.plan.arguments : null;
    const reviewTool = effectMapping ? this.routeReviewTool(effectMapping) : null;
    if (!effectMapping || !request || !reviewTool || !operation.readback
      || sha256Json(routeReadback(effectMapping, reviewTool, request)) !== sha256Json(operation.readback)) {
      return this.effectResult(operation, "verification_unsupported");
    }
    const properties = isJsonObject(reviewTool.inputSchema.properties) ? reviewTool.inputSchema.properties : {};
    const identityKeys = new Set(Object.keys(request).filter((key) => key !== "_morrow" && key in properties));
    const sourceBindingId = legacyRouting(request).sourceBindingId;
    const readArguments: JsonObject = {
      ...Object.fromEntries([...identityKeys].map((key) => [key, structuredClone(request[key])])),
      ...(sourceBindingId ? { _morrow: { source_binding_id: sourceBindingId } } : {}),
    };
    const fresh = this.resolveResultArtifact(await this.callSourceOwned(reviewTool.publicName, readArguments));
    if (fresh.isError === true) return this.effectResult(operation, "verification_failed", fresh);
    const observed = isJsonObject(fresh.structuredContent) ? fresh.structuredContent : null;
    const requested = requestedReadbackFields(request, identityKeys);
    // Only a read that holds every requested field can prove anything; one that lacks a field
    // proves neither the change nor its absence.
    const complete = observed !== null && requested.length > 0 && requested.every(([key]) => Object.hasOwn(observed, key));
    const outcome: EffectReadbackOutcome = !complete
      ? "unconfirmed"
      : requested.every(([key, value]) => sha256Json(observed![key]) === sha256Json(value)) ? "verified" : "mismatch";
    const preImage = this.dispatchPreImages.get(operation.operationId);
    this.dispatchPreImages.delete(operation.operationId);
    const baseEffect = preImage && outcome !== "unconfirmed" ? this.routeReadbackEffect(outcome, requested, preImage) : undefined;
    // A-4: a verified grading write is checked against the plan's grading baseline.
    const gradingVerdict = effectMapping && outcome === "verified"
      ? await this.gradingReadbackVerdict(effectMapping, request)
      : null;
    const finalOutcome: EffectReadbackOutcome = gradingVerdict ? "mismatch" : outcome;
    const effect = gradingVerdict ? "diverged" : baseEffect;
    const readbackDigest = sha256Json(resultComparable(fresh));
    // A route-settled write keeps no field restore point until a route can read the item back for
    // a restore. Its pre-image only judges what the write did and is never retained as a point.
    const settled = this.effects.recordReadback(
      operation.operationId,
      readbackDigest,
      finalOutcome,
      undefined,
      effect,
    );
    const divergedResult: JsonObject = {
      content: [{ type: "text", text: "Canvas changed a grading setting Morrow did not plan. Open the assignment and review its points, grading type, and rubric before trying again." }],
      structuredContent: {
        schema: "morrow.operation-outcome.v1",
        effect: "diverged",
        reason: gradingVerdict?.reason ?? "",
      },
    };
    const result = this.readbackResult(settled, fresh, gradingVerdict ? divergedResult : fresh, []);
    return await this.withSiblingHint(settled, result, request);
  }

  /** What the route's write did, judged against the fields read before it. */
  private routeReadbackEffect(
    outcome: EffectReadbackOutcome,
    requested: readonly (readonly [string, unknown])[],
    preImage: Readonly<Record<string, readonly unknown[]>>,
  ): EffectVerificationEffect | undefined {
    const carried = requested.filter(([key]) => (preImage[key] || []).length > 0);
    if (carried.length === 0) return undefined;
    const alreadyMatched = carried.every(([key, value]) => (
      (preImage[key] || []).some((before) => sha256Json(before) === sha256Json(value))
    ));
    return outcome === "verified"
      ? (alreadyMatched ? "already_matched" : "changed")
      : (alreadyMatched ? "not_applied" : "diverged");
  }

  private async connectorReadbackReconciliationResult(operation: EffectOperationRecord): Promise<JsonObject> {
    if (operation.state === "verified" && operation.verificationStatus === "verified") {
      return this.effectResult(operation, "verified_readback", undefined, [
        VERIFIED_CONNECTOR_READBACK_LIMITATION,
      ]);
    }
    if (["awaiting_verification", "applied_or_unknown"].includes(operation.state)) {
      return await this.recoverCanvasConnectorOperation(operation);
    }
    // A person already settled this record. Morrow does not check it again and
    // does not describe it as a record it failed to check.
    if (operation.state === "closed_by_person") {
      return this.effectResult(operation, "closed_by_person");
    }
    return this.effectResult(operation, "reconciliation_requires_provider_evidence", undefined, [
      operation.dispatchAttempt < 1 ? CONNECTOR_READBACK_NOT_SENT_LIMITATION : CONNECTOR_READBACK_RECOVERY_LIMITATION,
    ]);
  }

  /**
   * The provider clock is not this machine's clock. Five minutes of slack keeps
   * an honest match inside the window without widening it enough to pick up
   * unrelated course work.
   */
  private canvasRecoveryWindow(operation: EffectOperationRecord): { readonly start: number; readonly end: number } {
    const skew = 5 * 60_000;
    const started = Date.parse(operation.approvalConsumedAt || operation.createdAt);
    return {
      start: (Number.isFinite(started) ? started : Date.now()) - skew,
      end: Date.now() + skew,
    };
  }

  /** The current connection scope for one reviewed transfer, in the shape it froze. */
  private async currentCanvasTransferScope(
    mapping: CatalogTool,
    operation: EffectOperationRecord,
  ): Promise<EffectBindingScope | null> {
    const request = operation.forwardedRequest;
    const courseId = typeof request.course_id === "string" ? request.course_id : "";
    const contentType = typeof request.content_type === "string" ? request.content_type : "";
    if (!courseId || !contentType || !operation.sourceBindingId) return null;
    return this.resourceFileEffectScope(
      await this.currentCanvasFileScope(mapping, operation.sourceBindingId, courseId, contentType),
    );
  }

  private async canvasRecoveryBindingMatches(mapping: CatalogTool, operation: EffectOperationRecord): Promise<boolean> {
    const frozen = isJsonObject(operation.plan.authority) ? operation.plan.authority : null;
    if (!frozen) return false;
    try {
      // effectBindingScope refuses a binding for another course, so this one
      // comparison covers course, sign-in principal and session generation. A
      // reviewed file transfer froze the scope its own staged file was bound to,
      // so its check is rebuilt the same way rather than from the generic shape.
      const bindingScope = isCanvasCourseFileTransfer(mapping)
        ? await this.currentCanvasTransferScope(mapping, operation)
        : (await this.currentBrowserEffectAuthority(mapping, operation.plan.arguments as JsonObject)).bindingScope;
      if (!bindingScope) return false;
      const prepared = { bindingScope };
      return sha256Json(prepared.bindingScope) === frozen.providerPrincipalDigest
        && sha256Json({
          account: this.config.privacy.account,
          principal: this.config.privacy.principal,
          bindingScope: prepared.bindingScope,
        }) === frozen.actorDigest;
    } catch {
      return false;
    }
  }

  private async canvasRecoveryRead(
    read: CanvasRecoveryRead,
    sourceBindingId: string | null,
  ): Promise<BrowserReadbackResult | null> {
    const mapping = this.toolByPublicName.get(read.readTool);
    // A recovery check reads and nothing else. A retained tool name that is not
    // one current read-only Canvas connector route is refused before any call.
    if (!mapping || mapping.annotations?.readOnlyHint !== true || !isCanvasConnector(mapping)) return null;
    const response = this.resolveResultArtifact(await this.callSourceOwned(mapping.publicName, {
      ...read.arguments,
      ...(sourceBindingId ? { _morrow: { source_binding_id: sourceBindingId } } : {}),
    }));
    const content = isJsonObject(response.structuredContent) ? response.structuredContent : null;
    const browser = content && isJsonObject(content.result) ? content.result : null;
    if (response.isError === true || !content || content.schema !== "morrow.canvas-connector.result.v1"
      || content.ok !== true || content.commandKind !== "invoke_read" || !browser) return null;
    return browser as BrowserReadbackResult;
  }

  /**
   * Settles one Canvas deletion the record's own route cannot answer. Canvas
   * keeps some deleted records readable by id and shows the deletion only by
   * leaving them out of the collection that held them, so that collection is
   * read here. It is also the only check an operation frozen by an older build
   * can still be settled by, because it is derived from the request itself
   * rather than from whatever comparator that build retained.
   */
  private async canvasDeletionListingVerdict(
    operation: EffectOperationRecord,
  ): Promise<{ readonly readTool: string; readonly verification: JsonObject } | null> {
    const listing = canvasRecordListing(operation.sourceToolName);
    if (!listing) return null;
    const request = operation.forwardedRequest;
    const target = targetIdentityValue(request[listing.targetField])
      ?? (typeof request[listing.targetField] === "string" ? String(request[listing.targetField]) : null);
    if (!target) return null;
    const argumentsValue: Record<string, string> = {};
    for (const [name, field] of Object.entries(listing.arguments)) {
      const value = targetIdentityValue(request[field]);
      if (!value) return null;
      argumentsValue[name] = value;
    }
    const read = await this.canvasRecoveryRead({ readTool: listing.read, arguments: argumentsValue }, operation.sourceBindingId);
    const verification = (status: "verified" | "mismatch" | "unconfirmed", evidence: string): JsonObject => ({
      schema: "morrow.browser-verification.v1",
      status,
      strategy: "collection-omits-target",
      readTool: listing.read,
      ...(status === "verified" ? { evidence } : { reason: evidence }),
    });
    if (!read || read.ok !== true) return { readTool: listing.read, verification: verification("unconfirmed", "collection_readback_unavailable") };
    if (read.truncated === true) return { readTool: listing.read, verification: verification("unconfirmed", "collection_readback_incomplete") };
    if (!Array.isArray(read.data)) return { readTool: listing.read, verification: verification("unconfirmed", "collection_readback_shape_invalid") };
    // Canvas names a record by its id, and a page by the URL its route uses, so
    // the record this change named is matched on either.
    const holds = read.data.some((record) => isJsonObject(record)
      && [record.id, record.page_id, record.url].some((value) => value !== undefined && value !== null && String(value) === target));
    return {
      readTool: listing.read,
      verification: holds
        ? verification("mismatch", "collection_still_holds_target")
        : verification("verified", "fresh_collection_omits_target"),
    };
  }

  /**
   * One deletion settled by the collection that held the record, with the same
   * binding check and the same read-only promise every recovery makes.
   */
  private async canvasDeletionByListing(
    operation: EffectOperationRecord,
    mapping: CatalogTool,
  ): Promise<JsonObject | null> {
    if (!canvasRecordListing(operation.sourceToolName)) return null;
    if (!await this.canvasRecoveryBindingMatches(mapping, operation)) {
      return this.effectResult(operation, "reconciliation_refused_binding_changed", undefined, [
        CONNECTOR_RECOVERY_BINDING_CHANGED_LIMITATION,
        CONNECTOR_RECOVERY_READ_ONLY_NOTE,
      ]);
    }
    const verdict = await this.canvasDeletionListingVerdict(operation);
    if (!verdict) return null;
    const evidence: JsonObject = {
      schema: "morrow.canvas-operation-recovery.v1",
      strategy: "collection-omits-target",
      writeMethod: "DELETE",
      resentWrite: false,
      verification: structuredClone(verdict.verification),
    };
    const settled = this.effects.recordReadback(
      operation.operationId,
      sha256Json(verdict.verification),
      readbackOutcome(verdict.verification.status),
    );
    return this.recoveryReadbackResult(settled, evidence);
  }

  /**
   * One change settled by the comparator its own contract declares. It needs
   * nothing from the request, so a change whose comparator was never retained,
   * or was retained by a build that had none, is still settled by reading.
   */
  private async canvasDeclaredRecovery(
    operation: EffectOperationRecord,
    mapping: CatalogTool,
  ): Promise<JsonObject | null> {
    const declared = canvasDeclaredReadback(operation.sourceToolName);
    if (!declared) return null;
    if (!await this.canvasRecoveryBindingMatches(mapping, operation)) {
      return this.effectResult(operation, "reconciliation_refused_binding_changed", undefined, [
        CONNECTOR_RECOVERY_BINDING_CHANGED_LIMITATION,
        CONNECTOR_RECOVERY_READ_ONLY_NOTE,
      ]);
    }
    const read = await this.canvasRecoveryRead(
      { readTool: declared.read, arguments: { ...declared.arguments } },
      operation.sourceBindingId,
    );
    const verification = evaluateBrowserReadback({
      schema: "morrow.browser-readback-plan.v1",
      strategy: declared.strategy,
      readOperation: { toolName: declared.read } as unknown as BrowserReadbackPlan["readOperation"],
      arguments: { ...declared.arguments },
      assertions: [],
    }, read) as unknown as JsonObject;
    const evidence: JsonObject = {
      schema: "morrow.canvas-operation-recovery.v1",
      strategy: declared.strategy,
      writeMethod: "POST",
      resentWrite: false,
      verification: structuredClone(verification),
    };
    const settled = this.effects.recordReadback(
      operation.operationId,
      sha256Json(verification),
      readbackOutcome(verification.status),
    );
    return this.recoveryReadbackResult(settled, evidence);
  }

  /**
   * A-4: read the assignment fresh after a verified grading write and compare it
   * with the grading baseline frozen in the plan. An unplanned grading field, an
   * unmet plan, or an inconsistent setup is a divergence; the reason names fields
   * only and never a person or a learner.
   */
  private async gradingReadbackVerdict(
    mapping: CatalogTool,
    request: JsonObject,
  ): Promise<{ readonly effect: "diverged"; readonly reason: string } | null> {
    const control = isJsonObject(request._morrow) ? request._morrow : {};
    if (!isJsonObject(control.grading_baseline)) return null;
    const courseId = exactDecimalId(request.course_id);
    const isAssociationWrite = mapping.upstreamName === "canvas_update_rubricassociation"
      || request.rubric_association_association_id !== undefined;
    const assignmentId = isAssociationWrite
      ? exactDecimalId(request.rubric_association_association_id)
      : exactDecimalId(request.id) ?? exactDecimalId(request.assignment_id);
    const sourceBindingId = legacyRouting(request).sourceBindingId;
    if (!courseId || !assignmentId || !sourceBindingId) return null;
    const data = await this.readConnectorData(mapping, "canvas_get_single_assignment", {
      course_id: courseId,
      id: assignmentId,
    }, sourceBindingId);
    if (!isJsonObject(data)) return null;
    const planned: { field: string; to: unknown }[] = [];
    if (typeof request.assignment_points_possible === "number") {
      planned.push({ field: "points_possible", to: request.assignment_points_possible });
    }
    if (typeof request.assignment_grading_type === "string") {
      planned.push({ field: "grading_type", to: request.assignment_grading_type });
    }
    if (typeof request.rubric_association_use_for_grading === "boolean") {
      planned.push({ field: "use_rubric_for_grading", to: request.rubric_association_use_for_grading });
    }
    if (typeof request.rubric_association_hide_points === "boolean") {
      planned.push({ field: "hide_points", to: request.rubric_association_hide_points });
    }
    if (typeof request.rubric_association_hide_score_total === "boolean") {
      planned.push({ field: "hide_score_total", to: request.rubric_association_hide_score_total });
    }
    return gradingVerification(gradingReport(planned, control.grading_baseline, data));
  }

  /**
   * V-5: after a verified guarded text patch, scan for other copies of the same
   * link or short phrase. A scan failure reports that it did not run and never
   * fails the write. The hint carries a count and a digest, never body text.
   */
  private async siblingHintForPatch(request: JsonObject): Promise<JsonObject | undefined> {
    const control = isJsonObject(request._morrow) ? request._morrow : {};
    const guard = [control.canvas_content_guard, control.page_guard].find(isJsonObject);
    if (!guard || typeof guard.find_text !== "string" || !guard.find_text || guard.find_text.length > 200) return undefined;
    const sourceBindingId = legacyRouting(request).sourceBindingId;
    const courseId = exactDecimalId(request.course_id) ?? exactDecimalId(guard.course_id);
    if (!sourceBindingId || !courseId) return undefined;
    const needleKind = /^(?:https?:\/\/|\/)/u.test(guard.find_text) ? "url" as const : "text" as const;
    const exclude = courseCopyExcludeForGuard(guard, request);
    const timeoutMs = 8_000;
    const signal = AbortSignal.timeout(timeoutMs);
    const deadlineAt = Date.now() + timeoutMs;
    try {
      const result: CourseCopiesResult = await findCourseCopies(this, {
        source_binding_id: sourceBindingId,
        course_id: courseId,
        needle_kind: needleKind,
        needle: guard.find_text,
      }, {
        signal,
        deadlineAt,
        ...(exclude ? { exclude } : {}),
      });
      return courseCopiesHint(result);
    } catch {
      return signal.aborted
        ? { searched: false, reason: "deadline_reached", complete: false }
        : { searched: false, reason: "scan_failed" };
    }
  }

  /** Attach a sibling hint to a verified write result without ever failing the write. */
  private async withSiblingHint(
    record: EffectOperationRecord,
    result: JsonObject,
    request: JsonObject,
  ): Promise<JsonObject> {
    if (record.state !== "verified" || record.verificationStatus !== "verified" || record.verificationEffect === "diverged") {
      return result;
    }
    const siblings = await this.siblingHintForPatch(request);
    if (!siblings) return result;
    if (isJsonObject(result.structuredContent)) result.structuredContent.siblings = siblings;
    return result;
  }

  /**
   * The answer to a recorded readback, named by what the read showed: the approved result, a
   * different saved result, or nothing Morrow could compare. The three are never reported as one.
   */
  private readbackResult(
    record: EffectOperationRecord,
    verifiedResult: JsonObject | undefined,
    unsettledResult: JsonObject | undefined,
    unconfirmedLimitations: readonly string[],
    notes: readonly string[] = [],
  ): JsonObject {
    // What the write did decides the words, not only the verdict. A change that
    // was already there never says it was updated, and a change that was not
    // applied says it is safe to send again, from a new review of the same plan.
    const platform = this.operationPlatform(record);
    if (record.verificationStatus === "verified" && record.verificationEffect === "already_matched") {
      return this.effectResult(record, "verified_readback", {
        content: [{ type: "text", text: `No change was needed. ${platform} already had this.` }],
      }, notes);
    }
    if (record.verificationStatus === "mismatch" && record.verificationEffect === "not_applied") {
      return this.effectResult(record, "readback_mismatch", {
        content: [{ type: "text", text: `${platform} did not save this change. Nothing changed, so it is safe to try again.` }],
        structuredContent: {
          schema: "morrow.operation-outcome.v1",
          effect: "not_applied",
          actions: [{
            action: "send_again",
            label: "Send again",
            tool: record.publicToolName,
            arguments: structuredClone(record.plan.arguments),
          }],
        },
      }, notes);
    }
    if (record.verificationStatus === "verified") return this.effectResult(record, "verified_readback", verifiedResult, notes);
    if (record.verificationStatus === "mismatch") return this.effectResult(record, "readback_mismatch", unsettledResult, notes);
    return this.effectResult(record, "readback_unconfirmed", unsettledResult, [...unconfirmedLimitations, ...notes]);
  }

  private recoveryReadbackResult(record: EffectOperationRecord, evidence: JsonObject): JsonObject {
    return this.readbackResult(
      record,
      this.canvasRecoveryOutcome(evidence),
      { structuredContent: evidence },
      [CONNECTOR_RECOVERY_UNRESOLVED_LIMITATION],
      [CONNECTOR_RECOVERY_READ_ONLY_NOTE],
    );
  }

  private canvasRecoveryOutcome(evidence: JsonObject): JsonObject {
    return {
      content: [{ type: "text", text: "Morrow read Canvas again and confirmed the requested result." }],
      structuredContent: evidence,
    };
  }

  private canvasRecoveryPlan(descriptor: CanvasRecoveryDescriptor): BrowserReadbackPlan {
    const read = descriptor.read!;
    return {
      schema: "morrow.browser-readback-plan.v1",
      strategy: descriptor.strategy,
      readOperation: {
        toolName: read.readTool,
        ...(read.readOperationKey ? { key: read.readOperationKey } : {}),
        nickname: "",
        service: "canvas",
        method: "GET",
        path: "",
        readOnly: true,
      },
      arguments: read.arguments,
      assertions: descriptor.assertions,
      ...(read.targetId === undefined ? {} : { targetId: read.targetId }),
      ...(read.targetField === undefined ? {} : { targetField: read.targetField }),
      ...(read.targetPath === undefined ? {} : { targetPath: read.targetPath }),
    };
  }

  /**
   * A browser POST can land more than once, so a create is judged on the parent
   * collection: how many records carry the requested field set and were created
   * inside this operation's window.
   */
  private canvasDuplicateScan(
    descriptor: CanvasRecoveryDescriptor,
    browser: BrowserReadbackResult,
    window: { readonly start: number; readonly end: number },
  ): { readonly outcome: "duplicate" | "single" | "none" | "unavailable"; readonly reason: string; readonly matched: number } {
    if (descriptor.assertions.length === 0) return { outcome: "unavailable", reason: "no_requested_field_set", matched: 0 };
    if (!Array.isArray(browser.data)) return { outcome: "unavailable", reason: "collection_readback_shape_invalid", matched: 0 };
    const matched = browser.data.filter((record) => matchesReadbackAssertions(record, descriptor.assertions));
    if (browser.truncated === true) {
      if (descriptor.strategy !== "observed-collection-contains-target") {
        return { outcome: "unavailable", reason: "collection_readback_incomplete", matched: matched.length };
      }
      if (matched.length > 1) return { outcome: "duplicate", reason: "multiple_matching_records_in_observed_collection", matched: matched.length };
      return matched.length === 1
        ? { outcome: "single", reason: "one_matching_record_in_observed_collection", matched: 1 }
        : { outcome: "unavailable", reason: "target_not_observed_in_incomplete_collection", matched: 0 };
    }
    const created = matched.map((record) => Date.parse(String(readbackFieldValue(record, "created_at") ?? "")));
    if (created.some((value) => !Number.isFinite(value))) {
      // Without a creation time the window cannot separate this change from a
      // record that was already there, so a second match is reported as a
      // suspected duplicate and a single match proves nothing.
      if (matched.length === 1 && descriptor.preconditionSnapshotSha256) {
        return { outcome: "single", reason: "one_record_after_exact_precondition_snapshot", matched: 1 };
      }
      return matched.length > 1
        ? { outcome: "duplicate", reason: "multiple_matching_records_without_creation_time", matched: matched.length }
        : { outcome: "unavailable", reason: "record_created_at_unavailable", matched: matched.length };
    }
    const inWindow = created.filter((value) => value >= window.start && value <= window.end).length;
    if (inWindow > 1) return { outcome: "duplicate", reason: "multiple_records_created_in_operation_window", matched: matched.length };
    if (inWindow === 1) return { outcome: "single", reason: "one_record_created_in_operation_window", matched: matched.length };
    return { outcome: "none", reason: "no_record_created_in_operation_window", matched: matched.length };
  }

  /**
   * Checks one unresolved Canvas change by running only its retained read-only
   * comparator against the current course connection. It never sends the change
   * again. A resolved verified result releases the target through the ordinary
   * terminal-state rule; anything else leaves the record unresolved and locked.
   */
  private async recoverCanvasConnectorOperation(operation: EffectOperationRecord): Promise<JsonObject> {
    const mapping = this.toolByPublicName.get(operation.publicToolName);
    const descriptor = canvasRecoveryDescriptorOf(operation.connectorReadDescriptor)
      ?? moodleActivityCreateRecoveryDescriptor(operation)
      ?? moodleSectionMoveRecoveryDescriptor(operation)
      ?? (mapping && isCanvasCourseFileTransfer(mapping) ? canvasTransferRecoveryDescriptor(operation) : null);
    if (!mapping || !isCanvasConnector(mapping)) {
      return this.effectResult(operation, "reconciliation_requires_provider_evidence", undefined, [
        CONNECTOR_READBACK_RECOVERY_LIMITATION,
      ]);
    }
    if (!descriptor) {
      // A change with no retained comparator is still settled by the contract it
      // has now: the collection that held a deleted record, or the reading the
      // write's own contract declares.
      const settled = await this.canvasDeletionByListing(operation, mapping)
        ?? await this.canvasDeclaredRecovery(operation, mapping);
      return settled ?? this.effectResult(operation, "reconciliation_requires_provider_evidence", undefined, [
        CONNECTOR_READBACK_RECOVERY_LIMITATION,
      ]);
    }
    if (!await this.canvasRecoveryBindingMatches(mapping, operation)) {
      return this.effectResult(operation, "reconciliation_refused_binding_changed", undefined, [
        CONNECTOR_RECOVERY_BINDING_CHANGED_LIMITATION,
        CONNECTOR_RECOVERY_READ_ONLY_NOTE,
      ]);
    }
    const window = this.canvasRecoveryWindow(operation);
    const evidence: JsonObject = {
      schema: "morrow.canvas-operation-recovery.v1",
      strategy: descriptor.strategy,
      writeMethod: descriptor.writeMethod,
      resentWrite: false,
    };
    let collection: BrowserReadbackResult | null = null;
    let scan: ReturnType<GatewayRuntime["canvasDuplicateScan"]> | null = null;
    if (descriptor.collection && ((descriptor.writeMethod === "POST"
      && ["created-resource", "collection-contains-target", "observed-collection-contains-target"].includes(descriptor.strategy))
      || descriptor.newQuizLifecycle)) {
      collection = await this.canvasRecoveryRead(descriptor.collection, operation.sourceBindingId);
      if (descriptor.newQuizLifecycle) {
        const lifecycle = descriptor.newQuizLifecycle;
        const rows = collection?.truncated !== true && Array.isArray(collection?.data) ? collection.data : null;
        const afterIds = rows ? rows.map((row) => isJsonObject(row) && targetIdentityValue(row.id)).filter((id): id is string => Boolean(id)) : [];
        let verification: JsonObject = { schema: "morrow.browser-verification.v1", status: "unconfirmed", strategy: descriptor.strategy, reason: "complete_new_quiz_list_unavailable" };
        if (rows && afterIds.length === rows.length && new Set(afterIds).size === afterIds.length) {
          const courseId = String(descriptor.collection.arguments.course_id);
          const getTool = lifecycle.getTool;
          verification = await newQuizLifecycleRecoveryVerification(lifecycle, descriptor.strategy, afterIds, async (quizId) => {
            const created = getTool ? await this.canvasRecoveryRead({ readTool: getTool, arguments: {
              course_id: courseId, assignment_id: quizId,
            } }, operation.sourceBindingId) : null;
            return created ? created.data : null;
          });
        }
        evidence.verification = verification;
        const settled = this.effects.recordReadback(operation.operationId, sha256Json(verification), readbackOutcome(verification.status));
        return this.recoveryReadbackResult(settled, evidence);
      }
      scan = collection
        ? this.canvasDuplicateScan(descriptor, collection, window)
        : { outcome: "unavailable", reason: "collection_read_unavailable", matched: 0 };
      evidence.duplicateScan = {
        readTool: descriptor.collection.readTool,
        outcome: scan.outcome,
        reason: scan.reason,
        matchedRecords: scan.matched,
      };
      if (scan.outcome === "duplicate") {
        return this.effectResult(operation, "duplicate_effect_suspected", { structuredContent: evidence }, [
          CONNECTOR_RECOVERY_DUPLICATE_LIMITATION,
          CONNECTOR_RECOVERY_READ_ONLY_NOTE,
        ]);
      }
    }
    if (descriptor.read) {
      const reuse = collection && descriptor.collection
        && descriptor.collection.readTool === descriptor.read.readTool
        && sha256Json(descriptor.collection.arguments) === sha256Json(descriptor.read.arguments);
      const fresh = reuse ? collection : await this.canvasRecoveryRead(descriptor.read, operation.sourceBindingId);
      const pathValue = (root: unknown, path: readonly string[]): unknown => {
        let current = root;
        for (const part of path) {
          if ((!isJsonObject(current) && !Array.isArray(current)) || !(part in current)) return undefined;
          current = (current as Record<string, unknown>)[part];
        }
        return current;
      };
      const hashedMatches = fresh && descriptor.hashedAssertions?.length
        ? descriptor.hashedAssertions.every((assertion) => assertion.paths.some((path) => {
          const value = pathValue(fresh.data, path);
          return value !== undefined && sha256Json(value) === assertion.expectedSha256;
        }))
        : undefined;
      const verification = fresh && hashedMatches !== undefined
        ? {
          schema: "morrow.browser-verification.v1" as const,
          status: hashedMatches ? "verified" as const : "mismatch" as const,
          strategy: descriptor.strategy,
          readTool: descriptor.read.readTool,
          evidence: hashedMatches ? "fresh_readback_matches_hashed_postcondition" : "fresh_readback_hashed_postcondition_mismatch",
        }
        : fresh
        ? evaluateBrowserReadback(this.canvasRecoveryPlan(descriptor), fresh)
        : { schema: "morrow.browser-verification.v1" as const, status: "unconfirmed" as const, reason: "fresh_readback_unavailable" };
      // Canvas keeps some deleted records readable by id, so a comparator that
      // reads the record alone cannot settle those deletions, and a comparator an
      // older build retained cannot either. The collection that held the record
      // answers both, and it is read only when the retained check did not.
      const settledByListing = verification.status !== "verified" && descriptor.writeMethod === "DELETE"
        ? await this.canvasDeletionListingVerdict(operation)
        : null;
      const outcome = settledByListing && settledByListing.verification.status === "verified"
        ? settledByListing.verification as unknown as typeof verification
        : verification;
      if (settledByListing) evidence.collectionCheck = structuredClone(settledByListing.verification);
      evidence.verification = structuredClone(outcome) as unknown as JsonObject;
      const settled = this.effects.recordReadback(
        operation.operationId,
        sha256Json(outcome),
        readbackOutcome(outcome.status),
      );
      return this.recoveryReadbackResult(settled, evidence);
    }
    if (scan?.outcome === "single" && descriptor.collection) {
      const verification = {
        schema: "morrow.browser-verification.v1" as const,
        status: "verified" as const,
        strategy: descriptor.strategy,
        readTool: descriptor.collection.readTool,
        evidence: "fresh_collection_holds_one_record_created_in_operation_window",
      };
      evidence.verification = structuredClone(verification) as unknown as JsonObject;
      const settled = this.effects.recordReadback(operation.operationId, sha256Json(verification), "verified");
      return this.effectResult(settled, "verified_readback", this.canvasRecoveryOutcome(evidence), [CONNECTOR_RECOVERY_READ_ONLY_NOTE]);
    }
    return this.effectResult(operation, "readback_unconfirmed", { structuredContent: evidence }, [
      CONNECTOR_RECOVERY_UNRESOLVED_LIMITATION,
      CONNECTOR_RECOVERY_READ_ONLY_NOTE,
    ]);
  }

  /**
   * The alias the public `morrow_operation_undo` tool keeps for one release. A change that carries
   * a restore point restores from it; any other change requires the caller's correction tool and
   * arguments and follows the correction path unchanged.
   */
  async undoOperation(
    operationId: string,
    correctionTool?: string,
    correctionArguments?: Readonly<Record<string, unknown>>,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    let original: EffectOperationRecord | null = null;
    try {
      original = this.effects.get(operationId);
    } catch {
      // The correction path reports a missing or malformed request with its own plain code.
      original = null;
    }
    if (original?.restorePoint) return await this.restoreOperation(operationId, options);
    if (!correctionTool || !correctionArguments) {
      throw new CorrectionPreconditionError(
        "correction_tool_invalid",
        "This change has no saved restore point. A correction needs the editing tool and arguments to use.",
      );
    }
    return await this.correctOperation(operationId, correctionTool, correctionArguments, options);
  }

  async correctOperation(
    operationId: string,
    correctionTool: string,
    correctionArguments: Readonly<Record<string, unknown>>,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    let original: EffectOperationRecord;
    try {
      original = this.effects.get(operationId);
    } catch (error) {
      // Only a missing row and a malformed id mean "that request is not here".
      // A closed, busy, or locked journal is Morrow's own fault and must reach
      // the generic operation_unavailable path with its detail digest, not be
      // relabelled as a request the person can retype.
      const missing = error instanceof Error
        && error.message === "provider effect operation does not exist";
      if (error instanceof TypeError || missing) {
        throw new CorrectionPreconditionError(
          "correction_not_applicable",
          "Morrow could not find that saved request, so no correction applies.",
        );
      }
      throw error;
    }
    if (!isCorrectableEffectOperation(original)) {
      throw new CorrectionPreconditionError(
        "correction_not_applicable",
        "Only a change Morrow may have made can take a correction. Nothing changed on the learning platform for this one, so no correction applies.",
      );
    }
    const mapping = this.toolByPublicName.get(correctionTool);
    if (!mapping || mapping.annotations?.readOnlyHint === true) {
      throw new CorrectionPreconditionError(
        "correction_tool_invalid",
        "A correction must use one current mutating Morrow editing tool. Choose a Morrow tool that edits the item, not one that only reads it.",
      );
    }
    assertPublicMoodleLearnerInput(mapping.publicName, correctionArguments);
    const supplied = outerOperationControls(correctionArguments);
    const prepared = await this.prepareEffectAuthority(correctionTool, supplied.request, options);
    options.signal?.throwIfAborted();
    return this.planOperationWithControls(
      correctionTool, mapping, supplied, REVIEW_AUTHORIZATION, prepared.bindingScope, original.operationId,
      prepared.canvasPageId, prepared.targetIdentityUnresolved, prepared.newQuizItemBaseGuard, prepared.newQuizItemBaseUnread,
      prepared.expectedBodySha256, prepared.previousBody, prepared.publishedState, prepared.modulePrerequisiteRefusalMessage,
    );
  }

  /** Delete-route arguments for one created object, named by the verified restore point. */
  private restoreDeleteArguments(deleteTool: string, request: JsonObject, target: string): JsonObject {
    const courseId = typeof request.course_id === "string" ? request.course_id : undefined;
    const moduleId = typeof request.module_id === "string" ? request.module_id : undefined;
    if (!courseId) return {};
    const targetField: Record<string, string> = {
      canvas_delete_page_courses: "url_or_id",
      canvas_delete_assignment: "id",
      canvas_delete_quiz: "id",
      canvas_delete_module: "id",
      canvas_delete_module_item: "id",
      canvas_delete_topic_courses: "topic_id",
    };
    const field = targetField[deleteTool];
    if (!field) return {};
    const argument: JsonObject = { course_id: courseId, [field]: target };
    if (deleteTool === "canvas_delete_module_item" && moduleId) argument.module_id = moduleId;
    return argument;
  }

  /** One read through the connector, returning its `data` object only when the read succeeded. */
  private async restoreSourceRead(
    readTool: string,
    args: JsonObject,
    sourceBindingId: string | null,
    options: { readonly signal?: AbortSignal },
  ): Promise<JsonObject | null> {
    const mapping = this.toolByPublicName.get(readTool);
    if (!mapping || mapping.annotations?.readOnlyHint !== true) return null;
    try {
      const result = this.resolveResultArtifact(await this.callSourceOwned(readTool, {
        ...args,
        ...(sourceBindingId ? { _morrow: { source_binding_id: sourceBindingId } } : {}),
      }, options));
      const content = isJsonObject(result.structuredContent) ? result.structuredContent : null;
      const browser = content && isJsonObject(content.result) ? content.result : null;
      if (result.isError === true || !content || content.schema !== "morrow.canvas-connector.result.v1"
        || content.ok !== true || !browser || browser.ok !== true || !isJsonObject(browser.data)) return null;
      return browser.data;
    } catch {
      return null;
    }
  }

  /**
   * One-click restore of a verified change from the restore point saved at settle. A page restores
   * only when its latest revision is still the one Morrow created. A field restores only when every
   * asserted field still holds what Morrow wrote. A created object plans its verified delete. Every
   * restore is a new operation with `correctionOf`, reviewed even in an Edit course because it
   * overwrites. A failed read is a refusal, never a plan from a stale value.
   */
  async restoreOperation(
    operationId: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    let original: EffectOperationRecord;
    try {
      original = this.effects.get(operationId);
    } catch (error) {
      const missing = error instanceof Error && error.message === "provider effect operation does not exist";
      if (error instanceof TypeError || missing) {
        throw new CorrectionPreconditionError(
          "restore_not_available",
          "Morrow could not find that saved request, so there is nothing to restore.",
        );
      }
      throw error;
    }
    if (!isCorrectableEffectOperation(original)) {
      throw new CorrectionPreconditionError(
        "correction_not_applicable",
        "Only a change Morrow may have made can be restored. Nothing changed on the learning platform for this one.",
      );
    }
    const restorePoint = original.restorePoint;
    if (!restorePoint) {
      throw new CorrectionPreconditionError(
        "restore_not_available",
        "This change has no saved restore point, so Morrow cannot restore it in one click. Ask your assistant for a correction request instead.",
      );
    }
    const request = original.plan.arguments as JsonObject;
    if (restorePoint.kind === "created_object") {
      const deleteArguments = this.restoreDeleteArguments(restorePoint.tool, request, restorePoint.target);
      if (Object.keys(deleteArguments).length === 0) {
        throw new CorrectionPreconditionError("restore_refused", "Morrow cannot plan the delete for this change.");
      }
      return await this.planRestoreTool(restorePoint.tool, deleteArguments, original, options);
    }
    if (restorePoint.kind === "canvas_page_revision") {
      const latest = await this.restoreSourceRead(
        "canvas_show_revision_courses_latest",
        { course_id: restorePoint.courseId, url_or_id: restorePoint.pageId },
        original.sourceBindingId,
        options,
      );
      if (!latest) {
        throw new CorrectionPreconditionError("restore_refused", "This page no longer exists in Canvas, so there is nothing to restore.");
      }
      if (String(latest.revision_id ?? "") !== restorePoint.createdRevisionId) {
        throw new CorrectionPreconditionError(
          "restore_refused",
          "This page changed after Morrow's edit, so restoring it would undo those later edits too.",
        );
      }
      return await this.planRestoreTool(
        "canvas_revert_to_revision_courses",
        { course_id: restorePoint.courseId, url_or_id: restorePoint.pageId, revision_id: restorePoint.priorRevisionId },
        original,
        options,
      );
    }
    // Field restore: replan the same readback the extension used to build the pre-image, read
    // fresh, and judge it at the assertion paths Canvas returns. The catalog input name is never a
    // Canvas response field (`wiki_page_title` is `title`, `assignment_due_at` is `due_at`).
    const mapping = this.toolByPublicName.get(restorePoint.tool);
    const operationsForPlan = loadCanvasReadbackCatalog();
    const writeOperation = mapping
      ? operationsForPlan.find((candidate) => candidate.toolName === (mapping.upstreamName || mapping.publicName))
      : undefined;
    const plan = writeOperation ? planBrowserReadback(operationsForPlan, writeOperation, request, undefined) : null;
    if (!plan) {
      throw new CorrectionPreconditionError("restore_refused", "Morrow has no safe way to read this item before restoring it.");
    }
    const fresh = await this.restoreSourceRead(plan.readOperation.toolName, { ...plan.arguments }, original.sourceBindingId, options);
    if (!fresh) {
      throw new CorrectionPreconditionError("restore_refused", "Morrow could not read this item, so it did not plan a restore.");
    }
    const stillAsWritten = evaluateBrowserReadback(plan, { ok: true, status: 200, data: fresh });
    if (stillAsWritten.status !== "verified") {
      throw new CorrectionPreconditionError(
        "restore_refused",
        "This item changed after Morrow's edit, so restoring it would undo those later edits too.",
      );
    }
    const bindingEnvelope = this.effects.getRestoreBinding(original.operationId);
    if (!bindingEnvelope || !this.resultBindingEncryptionKey) {
      throw new CorrectionPreconditionError("restore_not_available", "This change's saved pre-image is no longer available, so Morrow cannot restore it in one click.");
    }
    let preimage: CanvasRestorePreimageArtifact;
    try {
      preimage = decryptCanvasRestorePreimage(
        this.resultBindingEncryptionKey,
        restoreArtifactContext(original, original.readbackDigest || sha256Json(restorePoint)),
        bindingEnvelope,
      );
    } catch {
      throw new CorrectionPreconditionError("restore_not_available", "This change's saved pre-image could not be opened, so Morrow cannot restore it.");
    }
    const restored: JsonObject = structuredClone(restorePoint.target);
    for (const entry of preimage) {
      if (entry.values[0] !== undefined) restored[entry.inputName] = structuredClone(entry.values[0]) as JsonObject[string];
    }
    return await this.planRestoreTool(restorePoint.tool, restored, original, options);
  }

  private async planRestoreTool(
    tool: string,
    request: JsonObject,
    original: EffectOperationRecord,
    options: { readonly signal?: AbortSignal },
  ): Promise<JsonObject> {
    const mapping = this.toolByPublicName.get(tool);
    if (!mapping || mapping.annotations?.readOnlyHint === true) {
      throw new CorrectionPreconditionError("restore_refused", "Morrow cannot plan the restore for this change.");
    }
    const cleanRequest = structuredClone(request);
    delete cleanRequest._morrow;
    const withBinding: JsonObject = original.sourceBindingId
      ? { ...cleanRequest, _morrow: { source_binding_id: original.sourceBindingId } }
      : cleanRequest;
    assertPublicMoodleLearnerInput(mapping.publicName, withBinding);
    const supplied = outerOperationControls(withBinding);
    const prepared = await this.prepareEffectAuthority(tool, supplied.request, options);
    options.signal?.throwIfAborted();
    return this.planOperationWithControls(
      tool, mapping, supplied, REVIEW_AUTHORIZATION, prepared.bindingScope, original.operationId,
      prepared.canvasPageId, prepared.targetIdentityUnresolved, prepared.newQuizItemBaseGuard, prepared.newQuizItemBaseUnread,
      prepared.expectedBodySha256, prepared.previousBody, prepared.publishedState, prepared.modulePrerequisiteRefusalMessage,
      true,
    );
  }

  async callSourceOwned(
    publicName: string,
    args: Readonly<Record<string, unknown>>,
    options: {
      readonly signal?: AbortSignal;
      readonly authorizedEffectOperationId?: string;
      readonly sourceOverride?: StdioMcpUpstream;
      readonly privateAttachment?: BridgePrivateAttachment;
      readonly privateAttachments?: readonly BridgePrivateAttachment[];
      readonly privateConversation?: BridgePrivateConversation;
      readonly readAuthorityScope?: ReadAuthorityScope;
      readonly upstreamTimeoutMs?: number;
    } = {},
  ): Promise<JsonObject> {
    const mapping = this.toolByPublicName.get(publicName);
    if (!mapping) {
      return {
        content: [{ type: "text", text: `Unknown Morrow tool ${publicName}.` }],
        isError: true,
        structuredContent: { schema: "morrow.problem.v1", code: "tool_not_found" },
      };
    }
    try {
      assertNoPrivateAttachmentInput(args);
      if (options.privateAttachment && (!(isMoodleStagedFile(mapping) || isCanvasCourseFileTransfer(mapping)
        || isCanvasNewQuizHotSpotTransfer(mapping) || isBlackboardAttachment(mapping)) || !options.authorizedEffectOperationId)) {
        throw new TypeError("private_attachment_target_invalid");
      }
      if (options.privateAttachments && (!isMoodleStagedFile(mapping) || moodleStagedFileCapabilityForMapping(mapping)?.planMode !== "folder_add" || !options.authorizedEffectOperationId)) {
        throw new TypeError("private_attachments_target_invalid");
      }
      if (options.privateAttachment && options.privateAttachments) throw new TypeError("private_attachment_target_invalid");
      if (options.privateConversation && (!isCanvasConversationTransfer(mapping) || !options.authorizedEffectOperationId)) {
        throw new TypeError("private_conversation_target_invalid");
      }
    } catch {
      return {
        content: [{ type: "text", text: "Prepare a local file for review before sending it to the learning platform." }],
        isError: true,
        structuredContent: { schema: "morrow.problem.v1", code: "private_file_input_refused", resultState: "not_sent" },
      };
    }
    if (mapping.annotations?.readOnlyHint !== true && !options.authorizedEffectOperationId?.startsWith("op:")) {
      return {
        content: [{ type: "text", text: "Morrow refused a provider write without an outer effect reservation." }],
        isError: true,
        structuredContent: {
          schema: "morrow.problem.v1",
          code: "provider_effect_reservation_required",
          recoverable: false,
        },
      };
    }

    if (options.signal?.aborted) {
      return {
        content: [{ type: "text", text: `Morrow cancelled ${publicName} before source dispatch.` }],
        isError: true,
        structuredContent: {
          schema: "morrow.problem.v1",
          code: "request_cancelled_before_dispatch",
          recoverable: true,
        },
      };
    }

    const routed = withSourceOperationId(mapping, args);
    const requestDigest = sha256Json(args);
    const forwardedRequestDigest = sha256Json(routed.forwarded);
    let readAuthorityEvidence: {
      readonly sourceBindingId: string;
      readonly targetIdentityDigest: string;
      readonly actorDigest: string;
    } | undefined;
    if (options.readAuthorityScope) {
      const { bindingScope, courseId } = options.readAuthorityScope;
      const routedBindingId = legacyRouting(args).sourceBindingId;
      const routedCourseId = requestCourseId(args) || courseIdFromCourseTarget(mapping, args as JsonObject);
      // A course-free route names no course of its own, so the connection's own
      // course is the exact course of the request.
      const courseMatches = routedCourseId === null || routedCourseId === undefined
        ? canvasCourseFreeScope(mapping)
        : routedCourseId === courseId;
      if (mapping.annotations?.readOnlyHint !== true || !isCanvasConnector(mapping)
        || mapping.capability?.provider !== bindingScope.provider
        || routedBindingId !== bindingScope.sourceBindingId || !courseMatches) {
        throw new Error("gateway read authority evidence does not match the exact request");
      }
      readAuthorityEvidence = {
        sourceBindingId: bindingScope.sourceBindingId,
        targetIdentityDigest: stableEffectTargetIdentity(mapping, args as JsonObject, undefined, bindingScope),
        actorDigest: sha256Json({
          account: this.config.privacy.account,
          principal: this.config.privacy.principal,
          bindingScope,
        }),
      };
    }
    let prepared;
    try {
      prepared = this.journal.prepare({
        publicToolName: mapping.publicName,
        sourceId: mapping.upstreamId,
        sourceToolName: mapping.upstreamName,
        catalogDigest: this.catalog.digest,
        requestDigest,
        forwardedRequestDigest,
        ...(routed.sourceOperationId ? { sourceOperationId: routed.sourceOperationId } : {}),
        ...(routed.idempotencyKey ? { idempotencyKey: routed.idempotencyKey } : {}),
        readOnly: mapping.annotations?.readOnlyHint === true,
        ...(readAuthorityEvidence || {}),
      });
    } catch (error) {
      if (error instanceof GatewayOperationConflictError) {
        return {
          content: [{ type: "text", text: "The operation identity is already bound to a different exact request." }],
          isError: true,
          structuredContent: {
            schema: "morrow.problem.v1",
            code: error.code,
            recoverable: false,
            detailDigest: sha256Text(error.message),
          },
        };
      }
      throw error;
    }

    if (!prepared.created) {
      return replayResult(mapping, this.catalog.digest, prepared.record, this.config.profile);
    }

    if (options.signal?.aborted) {
      const cancelled = this.journal.recordFailedBeforeSend(
        prepared.record.operationId,
        new Error("request cancelled before source dispatch"),
      );
      return attachOperationMeta({
        content: [{ type: "text", text: `Morrow cancelled ${publicName} before source dispatch.` }],
        isError: true,
        structuredContent: {
          schema: "morrow.problem.v1",
          code: "request_cancelled_before_dispatch",
          recoverable: true,
        },
      }, mapping, this.catalog.digest, cancelled, this.config.profile);
    }

    const upstream = options.sourceOverride || this.upstreams.get(mapping.upstreamId);
    if (!upstream) {
      const failed = this.journal.recordFailedBeforeSend(
        prepared.record.operationId,
        new Error("upstream unavailable"),
      );
      return attachOperationMeta({
        content: [{ type: "text", text: `The source for ${publicName} is unavailable.` }],
        isError: true,
        structuredContent: {
          schema: "morrow.problem.v1",
          code: "upstream_unavailable",
          source: mapping.upstreamId,
        },
      }, mapping, this.catalog.digest, failed, this.config.profile);
    }

    const baseContext = { mapping, catalogDigest: this.catalog.digest };
    let dispatchedArguments: Record<string, unknown>;
    try {
      // A source-owned read stays private. Resolve a learner token only when
      // the request actually carries one, using the fresh binding scope.
      if (mapping.upstreamId === "blackboard-rest" || !this.hasLearnerToken(routed.forwarded)) {
        dispatchedArguments = structuredClone(routed.forwarded) as Record<string, unknown>;
      } else if (mapping.capability?.provider === "moodle"
        && mapping.publicName === MOODLE_ENROL_CANDIDATE_INPUT_TOOL) {
        const userId = await this.moodleEnrolmentCandidateUserId(mapping, routed.forwarded, { signal: options.signal });
        dispatchedArguments = structuredClone(routed.forwarded) as Record<string, unknown>;
        delete dispatchedArguments.candidate_token;
        delete dispatchedArguments.candidateToken;
        dispatchedArguments.user_id = userId;
      } else {
        const learner = mapping.capability?.provider === "moodle"
          ? await this.moodleLearnerContext(mapping, routed.forwarded, { signal: options.signal })
          : await this.canvasLearnerContext(mapping, routed.forwarded, { signal: options.signal });
        // A submission comment may restore only its own student's label. The path `user_id` is
        // the only label permitted, so a comment that names a classmate is refused, not restored.
        const submissionOwnToken = SUBMISSION_COMMENT_TOOLS.has(mapping.publicName)
          && typeof routed.forwarded.user_id === "string" && LEARNER_LABEL_TOKEN.test(routed.forwarded.user_id)
          ? routed.forwarded.user_id : null;
        const resolutionOptions = SUBMISSION_COMMENT_TOOLS.has(mapping.publicName)
          ? { nameRestoreFields: ["comment_text_comment"], restoreTokens: submissionOwnToken ? [submissionOwnToken] : [] }
          : undefined;
        const resolved = learner
          ? resolveLearnerTokens(routed.forwarded, this.learnerVault, learner.learnerScope, learner.learnerRoster,
              sourceLearnerIdentifierFields(mapping.upstreamName), resolutionOptions)
          : resolveLearnerTokens(routed.forwarded, this.learnerVault, {
              canvasOrigin: this.config.privacy.canvasOrigin,
              account: this.config.privacy.account,
              course: this.requestCourseId(routed.forwarded) || "unbound",
              principal: this.config.privacy.principal,
              profile: this.config.profile,
            }, undefined, sourceLearnerIdentifierFields(mapping.upstreamName), resolutionOptions);
        if (mapping.capability?.provider === "moodle"
          && MOODLE_ROSTER_LEARNER_INPUT_TOOLS.has(mapping.publicName as never)) {
          const learnerId = resolved.learner_id;
          if (typeof learnerId !== "string" || !/^[1-9][0-9]{0,18}$/.test(learnerId)) {
            throw new Error("learner_token_unavailable");
          }
          const userId = Number(learnerId);
          if (!Number.isSafeInteger(userId) || userId < 1) throw new Error("learner_token_unavailable");
          dispatchedArguments = { ...resolved, user_id: userId };
          delete dispatchedArguments.learner_id;
        } else {
          dispatchedArguments = resolved;
        }
        if (mapping.capability?.provider === "canvas") {
          dispatchedArguments = bindNewQuizAccommodationEffectGuard(mapping.upstreamName, dispatchedArguments);
        }
      }
    } catch (error) {
      const failed = this.journal.recordFailedBeforeSend(prepared.record.operationId, error);
      return attachOperationMeta({
        content: [{ type: "text", text: "Morrow could not resolve the supplied learner token." }],
        isError: true,
        structuredContent: {
          schema: "morrow.problem.v1",
          code: "learner_token_unavailable",
          recoverable: false,
        },
      }, mapping, this.catalog.digest, failed, this.config.profile);
    }
    // A source that closed while this call prepared is refused here, before the operation is marked
    // dispatched, because callTool would refuse it without sending. Nothing awaits between this
    // check and callTool, so the connection cannot close in between.
    if (!upstream.health().connected) {
      const failed = this.journal.recordFailedBeforeSend(prepared.record.operationId, new UpstreamNotDispatchedError(upstream.id));
      return attachOperationMeta({
        content: [{ type: "text", text: `The source for ${publicName} is not connected right now. Morrow did not send this request.` }],
        isError: true,
        structuredContent: {
          schema: "morrow.problem.v1",
          code: "upstream_unavailable",
          recoverable: true,
          source: mapping.upstreamId,
        },
      }, mapping, this.catalog.digest, failed, this.config.profile);
    }
    const dispatched = this.journal.markDispatched(prepared.record.operationId);
    try {
      if (options.privateAttachment) dispatchedArguments.privateAttachment = options.privateAttachment;
      if (options.privateAttachments) dispatchedArguments.privateAttachments = options.privateAttachments;
      if (options.privateConversation) dispatchedArguments.privateConversation = options.privateConversation;
      const result = await upstream.callTool(mapping.upstreamName, dispatchedArguments, {
        signal: options.signal,
        ...(options.upstreamTimeoutMs === undefined ? {} : { timeoutMs: options.upstreamTimeoutMs }),
        safeToRetry: false,
      });
      if (!isJsonObject(result)) throw new Error("upstream_result_invalid");
      const source = classifySourceResult(result);
      const complete = this.journal.recordResponse(dispatched.operationId, {
        upstreamResultDigest: sha256Json(result),
        normalizedResultDigest: sha256Json(result),
        responseSucceeded: result.isError !== true && (mapping.annotations?.readOnlyHint !== true || !isCanvasConnector(mapping) || (() => {
          const connector = isJsonObject(result.structuredContent) ? result.structuredContent : null;
          const browser = connector && isJsonObject(connector.result) ? connector.result : null;
          return connector?.schema === "morrow.canvas-connector.result.v1"
            && connector.ok === true
            && connector.commandKind === "invoke_read"
            && browser?.ok === true;
        })()),
        ...(source.state ? { sourceResultState: source.state } : {}),
        ...(source.taskId ? { sourceTaskId: source.taskId } : {}),
      });
      // Internal callers receive the raw source envelope. Public callers pass
      // through publicSourceResult or redactMcpEgress before MCP serialization.
      return attachOperationMeta(result, mapping, this.catalog.digest, complete, this.config.profile);
    } catch (error) {
      const unknown = this.journal.recordSourceUnknown(dispatched.operationId, error);
      const failure = safeUpstreamFailure(error, baseContext);
      if (options.signal?.aborted) {
        failure.structuredContent = {
          schema: "morrow.problem.v1",
          code: "request_cancelled_after_dispatch",
          recoverable: false,
          source: mapping.upstreamId,
          detailDigest: sha256Text(error instanceof Error ? `${error.name}:${error.message}` : String(error)),
        };
      }
      return attachOperationMeta(failure, mapping, this.catalog.digest, unknown, this.config.profile);
    } finally {
      delete dispatchedArguments.privateAttachment;
      delete dispatchedArguments.privateAttachments;
      delete dispatchedArguments.privateConversation;
    }
  }

  /**
   * Runs the one fixed Bridge-maintenance source command for the authenticated
   * desktop owner. It deliberately has no public catalog mapping, operation
   * record, caller-selected tool name, or caller-selected upstream.
   */
  async callInternalBridgeMaintenance(
    command: Readonly<Record<string, unknown>>,
  ): Promise<JsonObject> {
    const connectorSources = new Set(this.catalog.tools
      .filter((tool) => tool.capability?.route.backend === "canvas-connector")
      .map((tool) => tool.upstreamId));
    if (connectorSources.size !== 1) {
      throw new Error("The private Bridge maintenance source is unavailable.");
    }
    const sourceId = [...connectorSources][0]!;
    const upstream = this.upstreams.get(sourceId);
    if (!upstream) throw new Error("The private Bridge maintenance source is unavailable.");
    const result = await upstream.callTool("morrow_bridge_maintenance", command, { safeToRetry: false });
    if (!isJsonObject(result)) throw new Error("The private Bridge maintenance result is invalid.");
    return structuredClone(result);
  }

  /**
   * Reads, and then clears, the short-lived pre-image the extension kept for one guarded write.
   * This is the same private connector path as `morrow_bridge_maintenance`: no catalog mapping, no
   * operation record, no caller-selected tool. A missing entry returns null and writes no restore
   * point. The values are handed straight to the journal's encryption step.
   */
  private async fetchConnectorRestorePreimage(sourceOperationId: string): Promise<CanvasRestorePreimageArtifact | null> {
    const fetch = async (clear: boolean): Promise<JsonObject | null> => {
      const connectorSources = new Set(this.catalog.tools
        .filter((tool) => tool.capability?.route.backend === "canvas-connector")
        .map((tool) => tool.upstreamId));
      if (connectorSources.size !== 1) return null;
      const upstream = this.upstreams.get([...connectorSources][0]!);
      if (!upstream) return null;
      try {
        const result = await upstream.callTool("morrow_bridge_restore_preimage", {
          operation_id: sourceOperationId,
          ...(clear ? { clear: true } : {}),
        }, { safeToRetry: false });
        const payload = isJsonObject(result) && isJsonObject(result.structuredContent)
          ? result.structuredContent
          : isJsonObject(result) ? result : null;
        return payload ? structuredClone(payload) : null;
      } catch {
        return null;
      }
    };
    const reply = await fetch(false);
    // Ask the extension to forget the entry whatever the reply held: it is either consumed here or
    // already gone. A failure to clear only shortens the entry's own lifetime.
    await fetch(true);
    if (!reply || reply.schema !== "morrow.bridge.restore-preimage.v1" || reply.found !== true
      || !Array.isArray(reply.entries)) return null;
    try {
      return normalizeCanvasRestorePreimage(reply.entries);
    } catch {
      return null;
    }
  }

  /**
   * The exact course privacy context for one verified Canvas binding. The roster
   * is loaded through the same reader every learner projection uses, so a course
   * whose roster or vault is unavailable fails closed before any image is read.
   */
  async loadCanvasCoursePrivacyContext(
    sourceBindingId: string,
    courseId: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<OutputPrivacyContext> {
    const mapping = this.editAccessBindingsTool();
    if (!mapping || !isCanvasConnector(mapping)) throw new Error("learner_roster_source_unavailable");
    const request = { course_id: courseId, _morrow: { source_binding_id: sourceBindingId } };
    const binding = await this.verifiedBrowserBinding(mapping, request, options, "canvas");
    if (binding.provider !== "canvas") throw new Error("learner_roster_binding_unavailable");
    const learner = await this.canvasLearnerContextForBinding(mapping, sourceBindingId, courseId, binding, options);
    if (!learner.learnerRoster.isReady(learner.learnerScope)) throw new Error("learner_roster_scope_unavailable");
    return {
      learnerRoster: learner.learnerRoster,
      learnerVault: learner.learnerVault,
      learnerScope: learner.learnerScope,
      allowUnrosteredCanvasIdentities: true,
    };
  }

  /** Projects the scrubbed image result with the internal artifact registry kept on this runtime. */
  projectCourseImageResult(
    value: JsonObject,
    context: OutputPrivacyContext,
    descriptor: OutputPrivacyDescriptor,
  ): ProjectedOutput | JsonObject {
    return projectOutput(value, { ...context, descriptor, artifacts: this.artifacts });
  }

  /** Runs the private connector OCR read through the one canvas-connector upstream. */
  async callConnectorImageOcr(args: BridgeImageOcrArgs, signal?: AbortSignal): Promise<BridgeImageOcrReply> {
    return await this.callConnectorImageCommand<BridgeImageOcrReply>(
      "morrow_canvas_image_ocr",
      { ...args },
      (reply) => normalizeBridgeImageOcrReply(reply),
      signal,
    );
  }

  /** Runs the private connector scrub through the one canvas-connector upstream. */
  async callConnectorImageScrub(args: BridgeImageScrubArgs, signal?: AbortSignal): Promise<BridgeImageScrubReply> {
    return await this.callConnectorImageCommand<BridgeImageScrubReply>(
      "morrow_canvas_image_scrub",
      { ...args },
      (reply) => normalizeBridgeImageScrubReply(reply),
      signal,
    );
  }

  private async callConnectorImageCommand<T>(
    toolName: string,
    args: JsonObject,
    normalize: (value: unknown) => T,
    signal: AbortSignal | undefined,
  ): Promise<T> {
    const connectorSources = new Set(this.catalog.tools
      .filter((tool) => tool.capability?.route.backend === "canvas-connector")
      .map((tool) => tool.upstreamId));
    if (connectorSources.size !== 1) throw new Error("image_connector_source_unavailable");
    const upstream = this.upstreams.get([...connectorSources][0]!);
    if (!upstream) throw new Error("image_connector_source_unavailable");
    const result = await upstream.callTool(toolName, args, { safeToRetry: false, ...(signal ? { signal } : {}) });
    const payload = isJsonObject(result) && isJsonObject(result.structuredContent)
      ? result.structuredContent
      : isJsonObject(result) ? result : null;
    if (!payload) throw new Error("image_connector_result_invalid");
    return normalize(payload);
  }

  async close(): Promise<void> {
    if (this.learnerNamesExpiryTimer) clearTimeout(this.learnerNamesExpiryTimer);
    this.learnerNamesExpiryTimer = null;
    this.fileStages.clear();
    this.operationFileStages.clear();
    await Promise.allSettled([...this.upstreams.values()].map((upstream) => upstream.close()));
    this.journal.close();
    this.effects.close();
  }

  recordGeneratedArtifact(bytes: Uint8Array): string {
    return this.artifacts.record(bytes);
  }
}
